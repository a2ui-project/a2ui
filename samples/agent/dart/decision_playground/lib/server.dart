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

import 'agent.dart';

/// A2UI v1.0 A2A extension URI advertised on the AgentCard.
const String a2uiExtensionUri = 'https://a2ui.org/a2a-extension/a2ui/v1.0';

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
    required this.textQuery,
    this.pastedPayload,
  });

  final List<Map<String, Object?>> rpcMessages;
  final String textQuery;
  final Object? pastedPayload;
}

Object? _classifyIncomingDataPart(
  Object? data,
  List<Map<String, Object?>> rpcMessages,
) {
  if (data is Map && data.containsKey('callAgentFunction')) {
    rpcMessages.add(data.cast<String, Object?>());
    return null;
  }
  if (data is Map && data.containsKey('useStreaming')) return null;
  return data;
}

_ExtractedIncoming _extractIncomingParts(List<Object?> parts) {
  final rpcMessages = <Map<String, Object?>>[];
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
      );
      if (candidate != null) pastedPayload = candidate;
    }
  }
  return _ExtractedIncoming(
    rpcMessages: rpcMessages,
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
  PlaygroundServer(this.agent);

  final PlaygroundAgent agent;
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
    return 'http://${s.address.host}:${s.port}';
  }

  /// Binds and starts listening on [host]:[port]. Pass `port: 0` for an
  /// ephemeral loopback port in tests.
  Future<void> start({String host = 'localhost', int port = 10010}) async {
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

  void _applyCors(HttpRequest request, HttpResponse response) {
    final String? origin = request.headers.value('origin');
    if (origin != null) {
      response.headers
        ..set('access-control-allow-origin', origin)
        ..set('access-control-allow-credentials', 'true')
        ..set('access-control-allow-methods', 'GET, POST, OPTIONS')
        ..set(
          'access-control-allow-headers',
          'content-type, authorization, x-a2a-extensions',
        );
    }
  }

  Future<void> _handleRequest(HttpRequest request) async {
    final HttpResponse response = request.response;
    try {
      _applyCors(request, response);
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
    } catch (e) {
      await _writeFallbackInternalError(response, e);
    }
  }

  Future<void> _writeFallbackInternalError(
    HttpResponse response,
    Object error,
  ) async {
    try {
      await _writeJson(response, HttpStatus.internalServerError, {
        'jsonrpc': '2.0',
        'id': null,
        'error': {'code': -32603, 'message': 'Internal error: $error'},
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
      final String body = await utf8.decoder.bind(request).join();
      final Object? decoded = jsonDecode(body);
      if (decoded is! Map) throw const FormatException('Expected JSON object');
      rpc = decoded.cast<String, Object?>();
    } catch (e) {
      await _writeJson(response, HttpStatus.badRequest, {
        'jsonrpc': '2.0',
        'id': null,
        'error': {'code': -32700, 'message': 'Parse error: $e'},
      });
      return;
    }

    final Object? rpcId = rpc['id'];
    final Object? method = rpc['method'];
    if (method != 'message/send' && method != 'message/stream') {
      await _writeJson(response, HttpStatus.ok, {
        'jsonrpc': '2.0',
        'id': rpcId,
        'error': {'code': -32601, 'message': 'Method not found: $method'},
      });
      return;
    }
    final Map<String, Object?> params = rpc['params'] is Map
        ? (rpc['params']! as Map).cast<String, Object?>()
        : const {};
    final Map<String, Object?> message = params['message'] is Map
        ? (params['message']! as Map).cast<String, Object?>()
        : const {};
    final String contextId =
        (message['contextId'] as String?) ?? 'ctx-${++_idCounter}';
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
    } catch (e) {
      await _writeJson(response, HttpStatus.ok, {
        'jsonrpc': '2.0',
        'id': rpcId,
        'error': {'code': -32603, 'message': 'Internal error: $e'},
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
