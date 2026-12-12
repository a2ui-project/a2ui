// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'agent.dart';

/// A2UI v1.0 A2A extension URI advertised on the AgentCard.
const String a2uiExtensionUri = 'https://a2ui.org/a2a-extension/a2ui/v1.0';

/// Default maximum HTTP request body size (1 MiB) accepted by
/// [PlaygroundServer].
const int defaultMaxRequestBodyBytes = 1024 * 1024;

final RegExp _allowedCorsOriginRe = RegExp(
  r'^http://(localhost|127\.0\.0\.1):\d+$',
);

final class _PayloadTooLargeException implements Exception {
  const _PayloadTooLargeException();
}

/// Builds the A2A `AgentCard` JSON served at `/.well-known/agent-card.json`.
Map<String, Object?> buildPlaygroundAgentCard(
  String baseUrl, {
  required String catalogId,
}) => <String, Object?>{
  'name': 'A2UI Decision Playground',
  'description':
      'Exercises the A2UI decision cascade, tool pointer binder, RPC '
      'predicates, gated templates, and prose upgrader with an interactive '
      'inspector trace.',
  'url': baseUrl,
  'version': '1.0.0',
  'defaultInputModes': const ['text', 'text/plain'],
  'defaultOutputModes': const ['text', 'text/plain'],
  'capabilities': {
    'streaming': true,
    'extensions': [
      {
        'uri': a2uiExtensionUri,
        'description': 'Ability to render A2UI v1.0 surfaces.',
        'params': {
          'supportedCatalogIds': [catalogId],
        },
      },
    ],
  },
  'skills': [
    {
      'id': 'decision_playground',
      'name': 'A2UI Decision Playground',
      'description':
          'Interactive sample for cascade, binder, rpc, gated, and prose '
          'modes. Commands: /mode, /backend, /budget, /tool, /gated, /prose, '
          '/form, /trace, /help.',
      'tags': const [
        'a2ui',
        'playground',
        'decision',
        'cascade',
        'binder',
        'rpc',
        'gated',
        'prose',
      ],
      'examples': const [
        '/tool host',
        '/form bug',
        'Show host health dashboard',
      ],
    },
  ],
};

final class _ExtractedIncoming {
  const _ExtractedIncoming({
    required this.rpcMessages,
    required this.clientActions,
    required this.textQuery,
    this.pastedPayload,
  });

  final List<Map<String, Object?>> rpcMessages;
  final List<Map<String, Object?>> clientActions;
  final String textQuery;
  final Object? pastedPayload;
}

bool _isClientAction(Map<Object?, Object?> data) {
  final Object? action = data['action'];
  return data['version'] == '1.0' && action is Map && action['name'] is String;
}

Object? _classifyIncomingDataPart(
  Object? data,
  List<Map<String, Object?>> rpcMessages,
  List<Map<String, Object?>> clientActions,
) {
  if (data is! Map) return data;
  if (data.containsKey('useStreaming')) return null;
  if (data.containsKey('callAgentFunction')) {
    rpcMessages.add(data.cast<String, Object?>());
    return null;
  }
  if (_isClientAction(data)) {
    clientActions.add((data['action']! as Map).cast<String, Object?>());
    return null;
  }
  return data;
}

_ExtractedIncoming _extractIncomingParts(List<Object?> parts) {
  final rpcMessages = <Map<String, Object?>>[];
  final clientActions = <Map<String, Object?>>[];
  final texts = <String>[];
  Object? pastedPayload;
  for (final raw in parts) {
    if (raw is! Map) continue;
    final Map<String, Object?> part = raw.cast<String, Object?>();
    final Object? kind = part['kind'] ?? part['type'];
    if (kind == 'text' && part['text'] is String) {
      final String trimmed = (part['text']! as String).trim();
      if (trimmed.isNotEmpty) texts.add(trimmed);
    } else if (kind == 'data' && part.containsKey('data')) {
      final Object? candidate = _classifyIncomingDataPart(
        part['data'],
        rpcMessages,
        clientActions,
      );
      if (candidate != null) pastedPayload = candidate;
    }
  }
  return _ExtractedIncoming(
    rpcMessages: rpcMessages,
    clientActions: clientActions,
    textQuery: texts.join('\n').trim(),
    pastedPayload: pastedPayload,
  );
}

List<Map<String, Object?>> _buildOutgoingParts(PlaygroundTurnResult result) => [
  for (final Map<String, Object?> msg in result.messages)
    {
      'kind': 'data',
      'data': msg,
      'metadata': {'mimeType': a2uiDataMimeType},
    },
  if (result.trace != null)
    {
      'kind': 'data',
      'data': result.trace,
      'metadata': {'mimeType': playgroundTraceMimeType},
    },
];

/// Minimal A2A JSON-RPC + SSE HTTP server over pure `dart:io` [HttpServer].
class PlaygroundServer {
  PlaygroundServer(
    this.agent, {
    this.maxRequestBodyBytes = defaultMaxRequestBodyBytes,
    this.onError,
  }) {
    if (maxRequestBodyBytes < 1) {
      throw ArgumentError.value(
        maxRequestBodyBytes,
        'maxRequestBodyBytes',
        'Must be at least 1 byte.',
      );
    }
  }

  final PlaygroundAgent agent;
  final int maxRequestBodyBytes;
  final void Function(Object error, StackTrace stackTrace)? onError;
  HttpServer? _server;
  int _idCounter = 0;

  /// Bound local port, or `null` if [start] has not been called.
  int? get port => _server?.port;

  /// Base HTTP URL of the bound server.
  String get baseUrl {
    final HttpServer? s = _server;
    if (s == null) {
      throw StateError('PlaygroundServer has not been started.');
    }
    final String rawHost = s.address.host;
    final host =
        (s.address.type == InternetAddressType.IPv6 || rawHost.contains(':')) &&
            !rawHost.startsWith('[')
        ? '[$rawHost]'
        : rawHost;
    return 'http://$host:${s.port}';
  }

  /// Binds and starts listening on [host]:[port]. Pass `port: 0` for an
  /// ephemeral loopback port in tests.
  Future<void> start({String host = 'localhost', int port = 10010}) async {
    if (_server != null) {
      throw StateError('PlaygroundServer is already started.');
    }
    final HttpServer server = await HttpServer.bind(host, port);
    _server = server;
    server.listen((HttpRequest req) => unawaited(_handleRequest(req)));
  }

  /// Stops the HTTP server and closes the underlying agent backend.
  Future<void> close({bool force = false}) async {
    await _server?.close(force: force);
    _server = null;
    agent.close();
  }

  void _logError(String context, Object error, StackTrace stackTrace) {
    final void Function(Object error, StackTrace stackTrace)? callback =
        onError;
    if (callback != null) {
      callback(error, stackTrace);
      return;
    }
    stderr.writeln('PlaygroundServer $context: $error\n$stackTrace');
  }

  void _applyCors(String? origin, HttpResponse response) {
    if (origin == null) return;
    response.headers
      ..set('access-control-allow-origin', origin)
      ..set('access-control-allow-methods', 'GET, POST, OPTIONS')
      ..set(
        'access-control-allow-headers',
        'content-type, authorization, x-a2a-extensions',
      )
      ..set('vary', 'Origin');
  }

  Future<String> _readRequestBody(HttpRequest request) async {
    if (request.contentLength > maxRequestBodyBytes) {
      throw const _PayloadTooLargeException();
    }
    final builder = BytesBuilder(copy: false);
    await for (final List<int> chunk in request) {
      if (builder.length + chunk.length > maxRequestBodyBytes) {
        throw const _PayloadTooLargeException();
      }
      builder.add(chunk);
    }
    return utf8.decode(builder.takeBytes());
  }

  Future<void> _handleRequest(HttpRequest request) async {
    final HttpResponse response = request.response;
    try {
      // Browsers send simple cross-origin POSTs without a preflight, so CORS
      // headers alone cannot stop a foreign page from driving the agent (and
      // spending the developer's API key). Reject disallowed origins outright.
      final String? origin = request.headers.value('origin');
      if (origin != null && !_allowedCorsOriginRe.hasMatch(origin)) {
        await _writeJson(response, HttpStatus.forbidden, {
          'error': 'Origin not allowed.',
        });
        return;
      }
      _applyCors(origin, response);
      if (request.method == 'OPTIONS') {
        response.statusCode = HttpStatus.noContent;
        await response.close();
        return;
      }
      final String path = request.uri.path;
      if (request.method == 'GET' && path == '/.well-known/agent-card.json') {
        final Map<String, Object?> card = buildPlaygroundAgentCard(
          baseUrl,
          catalogId: agent.catalog.id,
        );
        await _writeJson(response, HttpStatus.ok, card);
        return;
      }
      if (request.method == 'POST' && (path == '/' || path.isEmpty)) {
        await _handleJsonRpc(request, response);
        return;
      }
      await _writeJson(response, HttpStatus.notFound, {
        'error': 'Not found: ${request.method} $path',
      });
    } catch (e, st) {
      _logError('unhandled request error', e, st);
      await _writeFallbackInternalError(response);
    }
  }

  Future<void> _writeFallbackInternalError(HttpResponse response) async {
    try {
      await _writeJson(response, HttpStatus.internalServerError, {
        'jsonrpc': '2.0',
        'id': null,
        'error': {'code': -32603, 'message': 'Internal error'},
      });
    } catch (_) {
      try {
        await response.close();
      } catch (_) {}
    }
  }

  Future<void> _handleJsonRpc(
    HttpRequest request,
    HttpResponse response,
  ) async {
    final Map<String, Object?> rpc;
    try {
      final String body = await _readRequestBody(request);
      final Object? decoded = jsonDecode(body);
      if (decoded is! Map) throw const FormatException('Expected JSON object');
      rpc = decoded.cast<String, Object?>();
    } on _PayloadTooLargeException {
      await _writeJson(response, HttpStatus.requestEntityTooLarge, {
        'jsonrpc': '2.0',
        'id': null,
        'error': {
          'code': -32600,
          'message': 'Request body exceeds maximum allowed size.',
        },
      });
      return;
    } catch (e, st) {
      _logError('JSON-RPC parse error', e, st);
      await _writeJson(response, HttpStatus.badRequest, {
        'jsonrpc': '2.0',
        'id': null,
        'error': {'code': -32700, 'message': 'Parse error'},
      });
      return;
    }

    final Object? rpcId = rpc['id'];
    final Object? method = rpc['method'];
    if (method != 'message/send' && method != 'message/stream') {
      await _writeJson(response, HttpStatus.ok, {
        'jsonrpc': '2.0',
        'id': rpcId,
        'error': {'code': -32601, 'message': 'Method not found'},
      });
      return;
    }
    final Map<String, Object?> params = rpc['params'] is Map
        ? (rpc['params']! as Map).cast<String, Object?>()
        : const {};
    final Map<String, Object?> message = params['message'] is Map
        ? (params['message']! as Map).cast<String, Object?>()
        : const {};
    final Object? rawContextId = message['contextId'];
    if (rawContextId != null && rawContextId is! String) {
      await _writeJson(response, HttpStatus.ok, {
        'jsonrpc': '2.0',
        'id': rpcId,
        'error': {
          'code': -32602,
          'message': 'Invalid params: contextId must be a string.',
        },
      });
      return;
    }
    final String contextId =
        rawContextId is String && rawContextId.trim().isNotEmpty
        ? rawContextId
        : 'ctx-${++_idCounter}';
    final taskId = 'task-${++_idCounter}';
    final msgId = 'msg-${++_idCounter}';
    final Map<String, Object?> meta = message['metadata'] is Map
        ? (message['metadata']! as Map).cast<String, Object?>()
        : const {};
    final includeTrace = meta['a2uiPlaygroundInspector'] == true;
    final List<Object?> parts = message['parts'] is List
        ? (message['parts']! as List)
        : const [];

    final PlaygroundTurnResult result;
    try {
      result = await _dispatchTurn(
        parts,
        contextId: contextId,
        includeTrace: includeTrace,
      );
    } catch (e, st) {
      _logError('turn dispatch error', e, st);
      await _writeJson(response, HttpStatus.ok, {
        'jsonrpc': '2.0',
        'id': rpcId,
        'error': {'code': -32603, 'message': 'Internal error'},
      });
      return;
    }
    final agentMessage = <String, Object?>{
      'kind': 'message',
      'messageId': msgId,
      'role': 'agent',
      'contextId': contextId,
      'taskId': taskId,
      'parts': _buildOutgoingParts(result),
    };
    if (method == 'message/stream') {
      await _writeSseResult(
        response,
        rpcId: rpcId,
        taskId: taskId,
        contextId: contextId,
        agentMessage: agentMessage,
      );
      return;
    }
    await _writeJson(response, HttpStatus.ok, {
      'jsonrpc': '2.0',
      'id': rpcId,
      'result': {
        'kind': 'task',
        'id': taskId,
        'contextId': contextId,
        'status': {'state': 'input-required', 'message': agentMessage},
      },
    });
  }

  Future<PlaygroundTurnResult> _dispatchTurn(
    List<Object?> parts, {
    required String contextId,
    required bool includeTrace,
  }) {
    final _ExtractedIncoming incoming = _extractIncomingParts(parts);
    if (incoming.rpcMessages.isNotEmpty) {
      return agent.handleRpcMessages(
        incoming.rpcMessages,
        contextId: contextId,
        includeTrace: includeTrace,
      );
    }
    if (incoming.clientActions.isNotEmpty) {
      return agent.handleClientAction(
        incoming.clientActions.last,
        contextId: contextId,
        includeTrace: includeTrace,
      );
    }
    return agent.handleTextTurn(
      incoming.textQuery,
      contextId: contextId,
      pastedPayload: incoming.pastedPayload,
      includeTrace: includeTrace,
    );
  }

  Future<void> _writeSseResult(
    HttpResponse response, {
    required Object? rpcId,
    required String taskId,
    required String contextId,
    required Map<String, Object?> agentMessage,
  }) async {
    response.statusCode = HttpStatus.ok;
    response.headers
      ..set('content-type', 'text/event-stream; charset=utf-8')
      ..set('cache-control', 'no-cache');
    final event = <String, Object?>{
      'jsonrpc': '2.0',
      'id': rpcId,
      'result': {
        'kind': 'status-update',
        'taskId': taskId,
        'contextId': contextId,
        'status': {'state': 'input-required', 'message': agentMessage},
        'final': true,
      },
    };
    response.write('data: ${jsonEncode(event)}\n\n');
    await response.flush();
    await response.close();
  }

  Future<void> _writeJson(
    HttpResponse response,
    int statusCode,
    Object body,
  ) async {
    response.statusCode = statusCode;
    response.headers.contentType = ContentType.json;
    response.write(jsonEncode(body));
    await response.close();
  }
}
