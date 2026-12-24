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
import 'dart:math';
import 'dart:typed_data';

import 'verifier_case.dart';
import 'verifier_engine.dart';
import 'verifier_loader.dart';

const String _a2aProtocolVersion = '0.3.0';
const String _deprecatedA2uiMimeType = 'application/json+a2ui';
const String _extensionsHeader = 'x-a2a-extensions';
const int _maxBodyBytes = 10 * 1024 * 1024;
const int _maxTrackedTasks = 1000;

const Set<String> _rendererEnvelopeKeys = <String>{
  'action',
  'userAction',
  'error',
  'callAgentFunction',
  'rendererFunctionResponse',
};

final RegExp _localhostOrigin = RegExp(
  r'^http://(localhost|127\.0\.0\.1|\[::1\]):\d+$',
);

/// Standalone `dart:io` HTTP server exposing the A2A `0.3.0` JSON-RPC/SSE
/// verifier endpoint and `/verify/*` control/report routes.
final class A2aVerifierServer {
  final VerifierEngine _engine;
  final String _host;
  final int _port;
  final Duration _chunkDelay;
  final String _verifierVersion;
  final void Function(String line)? _onError;
  final Random _random = Random.secure();
  final Map<String, Map<String, Object?>> _tasks =
      <String, Map<String, Object?>>{};

  HttpServer? _server;
  Uri? _baseUrl;

  /// Creates an [A2aVerifierServer].
  A2aVerifierServer({
    required this._engine,
    required this._verifierVersion,
    this._host = '127.0.0.1',
    this._port = 10020,
    this._chunkDelay = Duration.zero,
    this._onError,
  });

  /// Bound base URL once [start] completes, or `null` before start / after
  /// close.
  Uri? get baseUrl => _baseUrl;

  /// Starts listening and returns the bound base URL (with IPv6 brackets when
  /// needed).
  Future<Uri> start() async {
    if (_server != null) return _baseUrl!;
    final HttpServer server = await HttpServer.bind(_host, _port);
    _server = server;
    final uri = Uri(scheme: 'http', host: _host, port: server.port, path: '/');
    _baseUrl = uri;
    unawaited(
      server.forEach((HttpRequest request) async {
        try {
          await _handleRequest(request);
        } on Object catch (error) {
          _onError?.call('Unhandled request error: $error');
          try {
            request.response.statusCode = HttpStatus.internalServerError;
          } on Object catch (_) {
            // Headers were already flushed (for example mid-SSE stream).
          }
          try {
            await request.response.close();
          } on Object catch (_) {
            // Ignore secondary close errors when the peer already disconnected.
          }
        }
      }),
    );
    return uri;
  }

  /// Stops listening and closes active sockets when [force] is `true`.
  Future<void> close({bool force = false}) async {
    final HttpServer? server = _server;
    _server = null;
    _baseUrl = null;
    if (server != null) {
      await server.close(force: force);
    }
  }

  Future<void> _handleRequest(HttpRequest request) async {
    _applyCors(request);
    if (request.method == 'OPTIONS') {
      request.response.statusCode = HttpStatus.noContent;
      await request.response.close();
      return;
    }

    final String path = request.uri.path;
    if (request.method == 'GET' && path == '/.well-known/agent-card.json') {
      await _sendJson(request.response, HttpStatus.ok, _buildAgentCard());
      return;
    }
    if (request.method == 'GET' && path == '/verify/scenarios') {
      await _sendJson(
        request.response,
        HttpStatus.ok,
        _engine.scenarioMetadata(),
      );
      return;
    }
    if (request.method == 'GET' && path == '/verify/report') {
      await _sendJson(
        request.response,
        HttpStatus.ok,
        _engine.getReport().toJson(),
      );
      return;
    }
    if (request.method == 'POST' && path == '/verify/reset') {
      _engine.reset();
      _tasks.clear();
      await _sendJson(request.response, HttpStatus.ok, <String, Object?>{
        'reset': true,
      });
      return;
    }
    if (request.method == 'POST' && (path == '/' || path.isEmpty)) {
      await _handleJsonRpc(request);
      return;
    }

    await _sendJson(request.response, HttpStatus.notFound, <String, Object?>{
      'error': 'Not found',
    });
  }

  Future<void> _handleJsonRpc(HttpRequest request) async {
    final String? rawBody;
    try {
      rawBody = await _readBody(request);
    } on _PayloadTooLargeException {
      await _sendJson(
        request.response,
        HttpStatus.requestEntityTooLarge,
        <String, Object?>{'error': 'Request body exceeds $_maxBodyBytes bytes'},
      );
      return;
    }
    if (rawBody == null) {
      await _sendJsonRpcError(request.response, null, -32700, 'Invalid UTF-8');
      return;
    }

    final Object? decoded;
    try {
      decoded = normalizeJsonValue(jsonDecode(rawBody));
    } on FormatException catch (e) {
      await _sendJsonRpcError(
        request.response,
        null,
        -32700,
        'Parse error: ${e.message}',
      );
      return;
    }

    if (decoded is! Map<String, Object?> ||
        decoded['jsonrpc'] != '2.0' ||
        decoded['method'] is! String) {
      await _sendJsonRpcError(
        request.response,
        decoded is Map<String, Object?> ? decoded['id'] : null,
        -32600,
        'Invalid Request',
      );
      return;
    }

    final Object? id = decoded['id'];
    final method = decoded['method']! as String;
    final Object? params = decoded['params'];

    if (_requestsA2uiV1Extension(request.headers)) {
      request.response.headers.set(_extensionsHeader, a2uiV1ExtensionUri);
    }

    switch (method) {
      case 'message/stream':
        await _handleMessageMethod(
          response: request.response,
          id: id,
          params: params,
          stream: true,
        );
      case 'message/send':
        await _handleMessageMethod(
          response: request.response,
          id: id,
          params: params,
          stream: false,
        );
      case 'tasks/cancel':
        await _handleCancelTask(request.response, id, params);
      default:
        await _sendJsonRpcError(
          request.response,
          id,
          -32601,
          'Method not found: $method',
        );
    }
  }

  Future<void> _handleMessageMethod({
    required HttpResponse response,
    required Object? id,
    required Object? params,
    required bool stream,
  }) async {
    if (params is! Map<String, Object?> ||
        params['message'] is! Map<String, Object?>) {
      await _sendJsonRpcError(
        response,
        id,
        -32600,
        'Invalid Request: expected params.message object',
      );
      return;
    }
    final rawMessage = params['message']! as Map<String, Object?>;
    final String contextId = switch (rawMessage['contextId']) {
      final String cid when cid.isNotEmpty => cid,
      _ => _newUuidV4(),
    };
    final String taskId = switch (rawMessage['taskId']) {
      final String tid when tid.isNotEmpty => tid,
      _ => _newUuidV4(),
    };

    final InboundA2aMessage inbound = _parseInboundMessage(
      contextId: contextId,
      rawMessage: rawMessage,
      params: params,
    );
    final VerifierReply reply = _engine.handleMessage(inbound);
    final List<List<Map<String, Object?>>> partGroups = _toA2aPartGroups(
      reply.parts,
    );
    final allParts = <Map<String, Object?>>[
      for (final List<Map<String, Object?>> group in partGroups) ...group,
    ];

    final Map<String, Object?> completedTask = _buildTask(
      taskId: taskId,
      contextId: contextId,
      state: 'completed',
      history: <Map<String, Object?>>[rawMessage],
      agentParts: allParts,
    );
    _rememberTask(taskId, completedTask);

    if (!stream) {
      await _sendJson(response, HttpStatus.ok, <String, Object?>{
        'jsonrpc': '2.0',
        'id': id,
        'result': completedTask,
      });
      return;
    }

    response.statusCode = HttpStatus.ok;
    response.headers.set(
      HttpHeaders.contentTypeHeader,
      'text/event-stream; charset=utf-8',
    );
    response.headers.set(HttpHeaders.cacheControlHeader, 'no-cache');

    final Map<String, Object?> initialTask = _buildTask(
      taskId: taskId,
      contextId: contextId,
      state: 'submitted',
      history: <Map<String, Object?>>[rawMessage],
    );
    await _writeSse(response, id, initialTask);
    await _writeSse(
      response,
      id,
      _buildStatusUpdate(
        taskId: taskId,
        contextId: contextId,
        state: 'working',
        isFinal: false,
      ),
    );
    for (final group in partGroups) {
      if (group.isEmpty) continue;
      if (_chunkDelay > Duration.zero) {
        await Future<void>.delayed(_chunkDelay);
      }
      await _writeSse(
        response,
        id,
        _buildStatusUpdate(
          taskId: taskId,
          contextId: contextId,
          state: 'working',
          isFinal: false,
          parts: group,
        ),
      );
    }
    await _writeSse(
      response,
      id,
      _buildStatusUpdate(
        taskId: taskId,
        contextId: contextId,
        state: 'completed',
        isFinal: true,
      ),
    );
    await response.close();
  }

  Future<void> _handleCancelTask(
    HttpResponse response,
    Object? id,
    Object? params,
  ) async {
    final String? taskId = switch (params) {
      {'id': final String tid} => tid,
      _ => null,
    };
    final Map<String, Object?>? existing = taskId == null
        ? null
        : _tasks[taskId];
    if (taskId == null || existing == null) {
      await _sendJsonRpcError(
        response,
        id,
        -32001,
        'Task not found${taskId == null ? '' : ': $taskId'}',
      );
      return;
    }
    final Map<String, Object?>? existingStatus = switch (existing['status']) {
      final Map<String, Object?> status => status,
      _ => null,
    };
    final canceled = <String, Object?>{
      ...existing,
      'status': <String, Object?>{
        ...?existingStatus,
        'state': 'canceled',
        'timestamp': DateTime.now().toUtc().toIso8601String(),
      },
    };
    _tasks[taskId] = canceled;
    await _sendJson(response, HttpStatus.ok, <String, Object?>{
      'jsonrpc': '2.0',
      'id': id,
      'result': canceled,
    });
  }

  InboundA2aMessage _parseInboundMessage({
    required String contextId,
    required Map<String, Object?> rawMessage,
    required Map<String, Object?> params,
  }) {
    final texts = <String>[];
    final a2uiParts = <InboundA2uiPart>[];
    var hasCapabilities = false;
    Object? capabilities;
    var hasDataModel = false;
    Object? dataModel;

    if (rawMessage['metadata'] case final Map<String, Object?> metadata) {
      if (metadata.containsKey('a2uiRendererCapabilities')) {
        hasCapabilities = true;
        capabilities = metadata['a2uiRendererCapabilities'];
      }
      if (metadata.containsKey('a2uiRendererDataModel')) {
        hasDataModel = true;
        dataModel = metadata['a2uiRendererDataModel'];
      }
    }

    if (rawMessage['parts'] case final List<Object?> parts) {
      for (final rawPart in parts) {
        if (rawPart is! Map<String, Object?>) continue;
        final Object? kind = rawPart['kind'];
        if (kind == 'text' && rawPart['text'] is String) {
          texts.add(rawPart['text']! as String);
          continue;
        }
        if (kind != 'data') continue;
        final ({bool foundCaps, Object? caps, InboundA2uiPart? a2uiPart})
        parsedPart = _parseDataPart(
          rawPart,
          readCapabilities: !hasCapabilities,
        );
        if (parsedPart.foundCaps) {
          hasCapabilities = true;
          capabilities = parsedPart.caps;
        }
        if (parsedPart.a2uiPart case final a2uiPart?) {
          a2uiParts.add(a2uiPart);
        }
      }
    }

    final acceptedOutputModes = <String>[];
    if (params['configuration'] case {
      'acceptedOutputModes': final List<Object?> modes,
    }) {
      for (final mode in modes) {
        if (mode is String) acceptedOutputModes.add(mode);
      }
    }

    return InboundA2aMessage(
      contextId: contextId,
      texts: texts,
      a2uiParts: a2uiParts,
      hasCapabilities: hasCapabilities,
      capabilities: capabilities,
      hasDataModel: hasDataModel,
      dataModel: dataModel,
      acceptedOutputModes: acceptedOutputModes,
    );
  }

  static ({bool foundCaps, Object? caps, InboundA2uiPart? a2uiPart})
  _parseDataPart(
    Map<String, Object?> rawPart, {
    required bool readCapabilities,
  }) {
    final Map<String, Object?>? partMeta =
        rawPart['metadata'] is Map<String, Object?>
        ? rawPart['metadata']! as Map<String, Object?>
        : null;
    final bool foundCaps =
        readCapabilities &&
        partMeta != null &&
        partMeta.containsKey('a2uiRendererCapabilities');
    final String? mime = partMeta?['mimeType'] is String
        ? partMeta!['mimeType']! as String
        : null;
    final Object? data = rawPart['data'];
    final InboundA2uiPart? a2uiPart =
        mime == a2uiMimeType ||
            mime == _deprecatedA2uiMimeType ||
            _looksLikeRendererPayload(data)
        ? InboundA2uiPart(mimeType: mime, rawData: data)
        : null;
    return (
      foundCaps: foundCaps,
      caps: foundCaps ? partMeta['a2uiRendererCapabilities'] : null,
      a2uiPart: a2uiPart,
    );
  }

  static bool _looksLikeRendererPayload(Object? data) {
    if (data is Map<String, Object?>) {
      return _rendererEnvelopeKeys.any(data.containsKey);
    }
    if (data is List<Object?>) {
      return data.any(
        (item) =>
            item is Map<String, Object?> &&
            _rendererEnvelopeKeys.any(item.containsKey),
      );
    }
    return false;
  }

  static List<List<Map<String, Object?>>> _toA2aPartGroups(
    List<VerifierWirePart> parts,
  ) {
    final groups = <List<Map<String, Object?>>>[];
    for (final part in parts) {
      if (part.text case final String text) {
        groups.add(<Map<String, Object?>>[
          <String, Object?>{'kind': 'text', 'text': text},
        ]);
      } else if (part.a2uiMessages case final List<Map<String, Object?>> msgs) {
        // Emit one message object per DataPart to match A2A 0.3.0 clients.
        groups.add(<Map<String, Object?>>[
          for (final Map<String, Object?> msg in msgs)
            <String, Object?>{
              'kind': 'data',
              'data': msg,
              'metadata': <String, Object?>{'mimeType': a2uiMimeType},
            },
        ]);
      }
    }
    return groups;
  }

  Map<String, Object?> _buildAgentCard() => <String, Object?>{
    'name': 'A2UI Client Verifier',
    'description':
        'Standalone wire-level A2A verifier checking A2UI v1.0 clients against '
        'conformance scenarios and canonical renderer-to-agent schemas.',
    'protocolVersion': _a2aProtocolVersion,
    'version': _verifierVersion,
    'url': _baseUrl?.toString() ?? '',
    'defaultInputModes': <String>['text/plain'],
    'defaultOutputModes': <String>['text/plain'],
    'skills': <Map<String, Object?>>[
      <String, Object?>{
        'id': 'verify_a2ui_client',
        'name': 'Verify A2UI client',
        'description':
            'Replays raw A2UI v1.0 conformance scenarios and error probes and '
            'reports pass/fail results.',
        'tags': <String>['a2ui', 'conformance', 'verifier'],
      },
    ],
    'capabilities': <String, Object?>{
      'streaming': true,
      'extensions': <Map<String, Object?>>[
        <String, Object?>{
          'uri': a2uiV1ExtensionUri,
          'description': 'A2UI v1.0',
          'required': false,
          'params': <String, Object?>{
            'supportedCatalogIds': <String>[a2uiV1BasicCatalogId],
            'acceptsInlineCatalogs': false,
          },
        },
      ],
    },
  };

  Map<String, Object?> _buildTask({
    required String taskId,
    required String contextId,
    required String state,
    required List<Map<String, Object?>> history,
    List<Map<String, Object?>> agentParts = const <Map<String, Object?>>[],
  }) {
    final Map<String, Object?>? message = agentParts.isEmpty
        ? null
        : <String, Object?>{
            'kind': 'message',
            'role': 'agent',
            'messageId': _newUuidV4(),
            'taskId': taskId,
            'contextId': contextId,
            'parts': agentParts,
          };
    return <String, Object?>{
      'kind': 'task',
      'id': taskId,
      'contextId': contextId,
      'status': <String, Object?>{
        'state': state,
        'timestamp': DateTime.now().toUtc().toIso8601String(),
        'message': ?message,
      },
      'history': history,
    };
  }

  Map<String, Object?> _buildStatusUpdate({
    required String taskId,
    required String contextId,
    required String state,
    required bool isFinal,
    List<Map<String, Object?>> parts = const <Map<String, Object?>>[],
  }) {
    final Map<String, Object?>? message = parts.isEmpty
        ? null
        : <String, Object?>{
            'kind': 'message',
            'role': 'agent',
            'messageId': _newUuidV4(),
            'taskId': taskId,
            'contextId': contextId,
            'parts': parts,
          };
    return <String, Object?>{
      'kind': 'status-update',
      'taskId': taskId,
      'contextId': contextId,
      'status': <String, Object?>{
        'state': state,
        'timestamp': DateTime.now().toUtc().toIso8601String(),
        'message': ?message,
      },
      'final': isFinal,
    };
  }

  void _rememberTask(String taskId, Map<String, Object?> task) {
    if (_tasks.length >= _maxTrackedTasks && !_tasks.containsKey(taskId)) {
      _tasks.remove(_tasks.keys.first);
    }
    _tasks[taskId] = task;
  }

  static bool _requestsA2uiV1Extension(HttpHeaders headers) {
    final List<String>? values = headers[_extensionsHeader];
    if (values == null) return false;
    for (final String headerValue in values) {
      for (final String token in headerValue.split(',')) {
        if (token.trim() == a2uiV1ExtensionUri) return true;
      }
    }
    return false;
  }

  static void _applyCors(HttpRequest request) {
    final String? origin = request.headers.value('origin');
    if (origin == null || !_localhostOrigin.hasMatch(origin)) return;
    final HttpHeaders res = request.response.headers;
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    final String? requestHeaders = request.headers.value(
      'access-control-request-headers',
    );
    if (requestHeaders != null) {
      res.set('Access-Control-Allow-Headers', requestHeaders);
    }
    res.set('Access-Control-Expose-Headers', 'X-A2A-Extensions, Content-Type');
  }

  static Future<String?> _readBody(HttpRequest request) async {
    final builder = BytesBuilder(copy: false);
    await for (final List<int> chunk in request) {
      if (builder.length + chunk.length > _maxBodyBytes) {
        throw const _PayloadTooLargeException();
      }
      builder.add(chunk);
    }
    try {
      return utf8.decode(builder.takeBytes());
    } on FormatException {
      return null;
    }
  }

  static Future<void> _writeSse(
    HttpResponse response,
    Object? id,
    Map<String, Object?> result,
  ) async {
    final String payload = jsonEncode(<String, Object?>{
      'jsonrpc': '2.0',
      'id': id,
      'result': result,
    });
    response.write('data: $payload\n\n');
    await response.flush();
  }

  static Future<void> _sendJson(
    HttpResponse response,
    int statusCode,
    Object? body,
  ) async {
    response.statusCode = statusCode;
    response.headers.contentType = ContentType.json;
    response.write(jsonEncode(body));
    await response.close();
  }

  static Future<void> _sendJsonRpcError(
    HttpResponse response,
    Object? id,
    int code,
    String message,
  ) => _sendJson(response, HttpStatus.ok, <String, Object?>{
    'jsonrpc': '2.0',
    'id': id,
    'error': <String, Object?>{'code': code, 'message': message},
  });

  String _newUuidV4() {
    final bytes = List<int>.generate(16, (_) => _random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    String hex(int i) => bytes[i].toRadixString(16).padLeft(2, '0');
    return '${hex(0)}${hex(1)}${hex(2)}${hex(3)}-'
        '${hex(4)}${hex(5)}-'
        '${hex(6)}${hex(7)}-'
        '${hex(8)}${hex(9)}-'
        '${hex(10)}${hex(11)}${hex(12)}${hex(13)}${hex(14)}${hex(15)}';
  }
}

final class _PayloadTooLargeException implements Exception {
  const _PayloadTooLargeException();
}
