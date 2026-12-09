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

// ignore_for_file: experimental_member_use

import 'dart:convert';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';

import 'adapters.dart';

/// MIME type for in-band inspector trace DataParts consumed by the Lit client.
const String playgroundTraceMimeType =
    'application/x-a2ui-playground-trace+json';

/// MIME type for A2UI v1.0 message DataParts.
const String a2uiDataMimeType = 'application/json+a2ui';

/// Interactive decision mode a playground turn executes in.
enum PlaygroundMode {
  cascade('cascade'),
  binder('binder'),
  rpc('rpc'),
  gated('gated'),
  prose('prose');

  const PlaygroundMode(this.wireValue);

  final String wireValue;

  /// Parses [raw] into a [PlaygroundMode], or returns `null` when unknown.
  static PlaygroundMode? tryParse(String raw) {
    final String lower = raw.trim().toLowerCase();
    for (final PlaygroundMode mode in values) {
      if (mode.wireValue == lower) return mode;
    }
    return null;
  }
}

/// Slash command kinds recognized by [parseSlashCommand].
enum SlashCommandKind {
  mode,
  backend,
  budget,
  tool,
  gated,
  prose,
  form,
  trace,
  help,
  unknown,
}

/// Structured result of parsing a `/command` prompt.
final class ParsedSlashCommand {
  const ParsedSlashCommand({required this.kind, this.arg = '', this.raw = ''});

  final SlashCommandKind kind;
  final String arg;
  final String raw;
}

const Map<String, SlashCommandKind> _commandMap = {
  '/mode': SlashCommandKind.mode,
  '/backend': SlashCommandKind.backend,
  '/budget': SlashCommandKind.budget,
  '/tool': SlashCommandKind.tool,
  '/gated': SlashCommandKind.gated,
  '/prose': SlashCommandKind.prose,
  '/form': SlashCommandKind.form,
  '/trace': SlashCommandKind.trace,
  '/help': SlashCommandKind.help,
};

/// Parses a slash command from [text], or returns `null` for normal prompts.
ParsedSlashCommand? parseSlashCommand(String text) {
  final String stripped = text.trim();
  if (!stripped.startsWith('/')) return null;
  final int spaceIdx = stripped.indexOf(RegExp(r'\s'));
  final String cmd =
      (spaceIdx == -1 ? stripped : stripped.substring(0, spaceIdx))
          .toLowerCase();
  final String arg = spaceIdx == -1 ? '' : stripped.substring(spaceIdx).trim();
  return ParsedSlashCommand(
    kind: _commandMap[cmd] ?? SlashCommandKind.unknown,
    arg: arg,
    raw: stripped,
  );
}

/// Metadata for one mock domain tool available in `binder` mode and `/tool`.
final class PlaygroundToolEntry {
  const PlaygroundToolEntry({
    required this.alias,
    required this.name,
    required this.intent,
    required this.run,
    this.actions = const [],
  });

  final String alias;
  final String name;
  final String intent;
  final Map<String, Object?> Function() run;
  final List<ActionSpec> actions;
}

/// Built-in mock domain tools matching Python's `decision_playground/tools.py`.
final List<PlaygroundToolEntry> samplePlaygroundTools = List.unmodifiable([
  PlaygroundToolEntry(
    alias: 'host',
    name: 'get_host_health',
    intent: 'Show production host health metrics',
    run: () => <String, Object?>{
      'host': 'prod-1',
      'cpu': '78%',
      'cpuDelta': '+12%',
      'status': 'degraded',
      'uptimeHours': 412,
      // Dummy credential to demonstrate automatic redaction from data model.
      'apiKey': 'sk_demo_${'0' * 64}',
    },
    actions: [ActionSpec(id: 'restart_host', label: 'Restart Host')],
  ),
  PlaygroundToolEntry(
    alias: 'resort',
    name: 'get_resort',
    intent: 'Show ski resort conditions and snow report',
    run: () => <String, Object?>{
      'name': 'Snowbird',
      'elevation': '11,000 ft',
      'openRuns': '85 / 140 open',
      'snowDepth': '114 in',
      'status': 'Open',
    },
  ),
  PlaygroundToolEntry(
    alias: 'transfer',
    name: 'get_transfer_quote',
    intent: 'Review and confirm wire transfer quote',
    run: () => <String, Object?>{
      'recipient': 'Acme Corp',
      'amount': r'$15,000.00',
      'fee': r'$25.00',
      'sourceAccount': 'Checking ...4821',
    },
    actions: [
      ActionSpec(id: 'confirm_transfer', label: 'Confirm Transfer'),
      ActionSpec(id: 'cancel_transfer', label: 'Cancel'),
    ],
  ),
  PlaygroundToolEntry(
    alias: 'settings',
    name: 'get_playback_settings',
    intent: 'Edit audio and playback settings',
    run: () => <String, Object?>{
      'volume': 80,
      'subtitles': true,
      'theme': 'dark',
    },
    actions: [ActionSpec(id: 'save_settings', label: 'Save Settings')],
  ),
  PlaygroundToolEntry(
    alias: 'order',
    name: 'get_order_details',
    intent: 'Inspect order delivery status and carrier',
    run: () => <String, Object?>{
      'orderId': 'ORD-8492',
      'status': 'Out for delivery',
      'carrier': 'Courier Express',
      'estimatedDelivery': 'Today by 5:00 PM',
      'totalUsd': r'$148.50',
    },
  ),
  PlaygroundToolEntry(
    alias: 'runbook',
    name: 'get_deploy_runbook',
    intent: 'Show production deployment runbook',
    run: () => <String, Object?>{
      'service': 'checkout-api',
      'environment': 'us-west-2 production',
      'version': 'v2.14.0',
      'checklist':
          '1. Run smoke tests  2. Shift 10% canary  3. Verify p99 latency',
    },
    actions: [ActionSpec(id: 'start_rollout', label: 'Start Canary Rollout')],
  ),
  PlaygroundToolEntry(
    alias: 'incident',
    name: 'get_incident_alert',
    intent: 'Show critical incident alert card for checkout-api',
    run: () => <String, Object?>{
      'title': 'Checkout 5xx Spike',
      'summary': 'Elevated 503 responses after canary rollout in us-west-2.',
      'service': 'checkout-api',
      'affectedHosts': 6,
      'severity': 'critical',
    },
    actions: [ActionSpec(id: 'ack_incident', label: 'Acknowledge Incident')],
  ),
]);

/// Result of one turn handled by [PlaygroundAgent].
final class PlaygroundTurnResult {
  const PlaygroundTurnResult({
    required this.messages,
    required this.mode,
    required this.backendKind,
    this.text = '',
    this.trace,
  });

  final List<Map<String, Object?>> messages;
  final PlaygroundMode mode;
  final String backendKind;
  final String text;
  final Map<String, Object?>? trace;
}

/// Default maximum number of concurrent context sessions retained in memory.
const int defaultMaxSessions = 128;

final class _ManagedBackend {
  _ManagedBackend(this.backend);

  final PlaygroundBackend backend;
  int _inFlight = 0;
  bool _retired = false;
  bool _closed = false;

  void acquire() {
    _inFlight++;
  }

  void release() {
    _inFlight--;
    if (_inFlight <= 0 && _retired && !_closed) {
      _closed = true;
      backend.close();
    }
  }

  void retire() {
    _retired = true;
    if (_inFlight <= 0 && !_closed) {
      _closed = true;
      backend.close();
    }
  }
}

final class _ContextSession {
  _ContextSession({
    required this.contextId,
    required this.mode,
    required this.backendKind,
  });

  final String contextId;
  PlaygroundMode mode;
  String backendKind;
  _ManagedBackend? customBackend;
  double? budgetMs;
  int turn = 0;
  Map<String, Object?>? lastTrace;
}

/// How the Stage 1 block of a turn was produced (inspector `stage1.source`).
enum _Stage1Source {
  llm('llm'),
  directTool('direct_tool'),
  toolCall('tool_call'),
  pastedJson('pasted_json');

  const _Stage1Source(this.wireValue);

  final String wireValue;
}

/// Terminal synthesis stage of a turn (inspector `decisionOutput.stage`).
enum _DecisionStage {
  templateSelect('template_select'),
  archetype('archetype'),
  abstainFallback('abstain_fallback');

  const _DecisionStage(this.wireValue);

  final String wireValue;
}

/// Applies [redactPayload] to a map or list trace payload so pasted or tool
/// secrets never reach inspector traces.
Object? _redactTracePayload(Object? payload) {
  if (payload is Map) {
    return redactPayload({
      for (final MapEntry<Object?, Object?> e in payload.entries)
        '${e.key}': e.value,
    });
  }
  if (payload is List) {
    return redactPayload({'items': payload})['items'];
  }
  return payload;
}

List<Map<String, Object?>> _textCardMessages(
  String surfaceId,
  String catalogId,
  String title,
  String body,
) => [
  <String, Object?>{
    'version': '1.0',
    'createSurface': {'surfaceId': surfaceId, 'catalogId': catalogId},
  },
  <String, Object?>{
    'version': '1.0',
    'updateComponents': {
      'surfaceId': surfaceId,
      'components': [
        {'id': 'root', 'component': 'Card', 'child': 'col'},
        {
          'id': 'col',
          'component': 'Column',
          'children': ['heading', 'body'],
        },
        {'id': 'heading', 'component': 'Text', 'text': title},
        {'id': 'body', 'component': 'Text', 'text': body},
      ],
    },
  },
];

String _wireFormatForBackend(String backendKind) => switch (backendKind) {
  'gemini' => 'gemini_decisions',
  'systemone' => 'systemone',
  'jev' => 'jev',
  'step0' => 'step0',
  _ => 'in_process',
};

Map<String, Object?> _serializeTraceQuestion(DecisionQuestion q) {
  final isBool = q.kind == QuestionKind.boolean;
  final optMap = <String, String>{
    for (var i = 0; i < q.options.length && i < q.optionTexts.length; i++)
      q.options[i]: q.optionTexts[i],
  };
  return <String, Object?>{
    'id': q.id,
    'kind': isBool ? 'boolean' : 'categorical',
    'prompt': q.prompt,
    'options': isBool
        ? const <Object?>[]
        : [
            for (final String opt in q.candidates())
              {'value': opt, 'description': optMap[opt] ?? ''},
          ],
    'trueDescription': (q.context['yes'] ?? '').toString(),
    'falseDescription': (q.context['no'] ?? '').toString(),
    'pruned': false,
  };
}

Map<String, Object?> _serializeTraceAnswer(
  DecisionQuestion q,
  DecisionAnswer answer,
) {
  final isBool = q.kind == QuestionKind.boolean;
  final (String winner, double winnerProb) = answer.top();
  final bool passed = !isBool || (winner == 'yes' && winnerProb >= 0.5);
  final List<MapEntry<String, double>> ranked =
      answer.distribution.probabilities.entries.toList()..sort(
        (MapEntry<String, double> a, MapEntry<String, double> b) =>
            b.value.compareTo(a.value),
      );
  return <String, Object?>{
    'questionId': q.id,
    'kind': isBool ? 'boolean' : 'categorical',
    'winner': winner,
    'winnerProb': double.parse(winnerProb.toStringAsFixed(4)),
    'threshold': isBool ? 0.5 : null,
    'outcome': isBool ? (passed ? 'pass' : 'fail') : 'selected',
    'pruned': false,
    'probabilities': [
      for (final MapEntry<String, double> e in ranked)
        {'option': e.key, 'prob': double.parse(e.value.toStringAsFixed(4))},
    ],
  };
}

List<String> _extractMessageKinds(List<Map<String, Object?>> messages) => [
  for (final Map<String, Object?> msg in messages)
    for (final String key in msg.keys)
      if (key != 'version') key,
];

Map<String, Object?> _buildDecisionInputStage(
  RecordingBackend backend,
  List<DecisionQuestion> questions,
  String stateText,
) {
  final String wireFormat = _wireFormatForBackend(backend.backendKind);
  return <String, Object?>{
    'backendKind': backend.backendKind,
    'modelId': backend.modelId,
    'endpointUrl': backend.endpointUrl,
    'wireFormat': wireFormat,
    'decisionCalls': backend.calls.length,
    'cacheHit': false,
    'shapeSignature': null,
    'contextJson': stateText,
    'questionCount': questions.length,
    'questions': [
      for (final DecisionQuestion q in questions) _serializeTraceQuestion(q),
    ],
    'wireRequest': {
      'backendKind': backend.backendKind,
      'wireFormat': wireFormat,
      'model': backend.modelId,
      'batches': [
        for (final RecordedBatchCall call in backend.calls)
          {
            'state': call.batch.state,
            'questionCount': call.batch.questions.length,
            'questions': [
              for (final DecisionQuestion q in call.batch.questions)
                _serializeTraceQuestion(q),
            ],
          },
      ],
    },
  };
}

(List<DecisionQuestion>, List<DecisionAnswer>, double, String)
_flattenRecordedBackend(RecordingBackend backend) {
  final questions = <DecisionQuestion>[];
  final answers = <DecisionAnswer>[];
  var decisionMs = 0.0;
  var lastState = '';
  for (final RecordedBatchCall call in backend.calls) {
    questions.addAll(call.batch.questions);
    answers.addAll(call.answers);
    decisionMs += call.latencyMs;
    if (call.batch.state != null && call.batch.state!.isNotEmpty) {
      lastState = call.batch.state!;
    }
  }
  return (questions, answers, decisionMs, lastState);
}

Map<String, Object?> _serializeRawAnswer(
  DecisionQuestion? question,
  DecisionAnswer answer,
) {
  final isBool = question?.kind == QuestionKind.boolean;
  final Map<String, double> probs = answer.distribution.probabilities;
  return <String, Object?>{
    'id': answer.questionId,
    'kind': isBool ? 'boolean' : 'categorical',
    if (isBool && probs['yes'] != null) 'yes': probs['yes'],
    if (isBool && probs['no'] != null) 'no': probs['no'],
    'probabilities': probs,
  };
}

Map<String, Object?> _buildDecisionOutputStage(
  List<DecisionQuestion> questions,
  List<DecisionAnswer> answers, {
  required _DecisionStage stage,
  required double confidence,
  required String? selectedTemplateId,
}) {
  final answerById = <String, DecisionAnswer>{
    for (final DecisionAnswer a in answers) a.questionId: a,
  };
  final questionById = <String, DecisionQuestion>{
    for (final DecisionQuestion q in questions) q.id: q,
  };
  return <String, Object?>{
    'stage': stage.wireValue,
    'confidence': double.parse(confidence.toStringAsFixed(4)),
    'fitScore': null,
    'selectedTemplateId': selectedTemplateId,
    'fallbackSource': null,
    'fallbackReason': null,
    'operation': 'create_surface',
    'records': [
      for (final DecisionQuestion q in questions)
        if (answerById[q.id] case final DecisionAnswer a)
          _serializeTraceAnswer(q, a),
    ],
    'layoutPlan': null,
    'rawAnswers': [
      for (final DecisionAnswer a in answers)
        _serializeRawAnswer(questionById[a.questionId], a),
    ],
  };
}

Map<String, Object?> _buildTurnTrace({
  required int turn,
  required String query,
  required PlaygroundMode mode,
  required String surfaceId,
  required _DecisionStage stage,
  required double confidence,
  required String? selectedTemplateId,
  required List<Map<String, Object?>> messages,
  required RecordingBackend backend,
  required double totalLatencyMs,
  required _Stage1Source stage1Source,
  String? toolName,
  Object? payload,
}) {
  final Object? safePayload = _redactTracePayload(payload);
  final (
    List<DecisionQuestion> questions,
    List<DecisionAnswer> answers,
    double decisionMs,
    String lastState,
  ) = _flattenRecordedBackend(
    backend,
  );
  final bool hasCalls = backend.calls.isNotEmpty;
  final Map<String, Object?>? decisionInput = hasCalls
      ? _buildDecisionInputStage(backend, questions, lastState)
      : null;
  final Map<String, Object?>? decisionOutput = hasCalls
      ? _buildDecisionOutputStage(
          questions,
          answers,
          stage: stage,
          confidence: confidence,
          selectedTemplateId: selectedTemplateId,
        )
      : null;

  final candidate = <String, Object?>{
    'mode': mode.wireValue,
    'surfaceId': surfaceId,
    'ok': true,
    'error': null,
    'metrics': {
      'backend': hasCalls ? backend.backendKind : 'llm',
      'modelId': hasCalls ? backend.modelId : null,
      'llmCalls': 0,
      'totalLatencyMs': double.parse(totalLatencyMs.toStringAsFixed(2)),
      'decisionLatencyMs': hasCalls
          ? double.parse(decisionMs.toStringAsFixed(2))
          : null,
      'decisionCalls': hasCalls ? backend.calls.length : null,
      'promptTokens': 0,
      'outputTokens': 0,
      'cacheHit': false,
    },
    'decisionInput': decisionInput,
    'decisionOutput': decisionOutput,
    'llmStage2': null,
    'wireOutput': {
      'surfaceId': surfaceId,
      'operation': 'create_surface',
      'messageCount': messages.length,
      'messageKinds': _extractMessageKinds(messages),
      'messages': messages,
      'decompiledExpress': '',
    },
  };

  return <String, Object?>{
    'schemaVersion': 1,
    'turn': turn,
    'query': query,
    'compare': false,
    'activeMode': mode.wireValue,
    'stage1': {
      'source': stage1Source.wireValue,
      'model': null,
      'llmCalls': 0,
      'latencyMs': 0.0,
      'promptTokens': 0,
      'outputTokens': 0,
      'rawText': safePayload != null ? jsonEncode(safePayload) : query,
      'toolName': toolName,
      'toolArgs': null,
      'block': {
        'intent': query,
        'payload': safePayload,
        'surfaceId': surfaceId,
        'title': null,
        'summary': null,
        'layout': null,
        'region': null,
        'operation': null,
        'mutablePaths': const <Object?>[],
        'actions': const <Object?>[],
      },
      'error': null,
    },
    'candidates': [candidate],
  };
}

/// Interactive A2UI Decision Playground agent supporting all five decision
/// tracks (`cascade`, `binder`, `rpc`, `gated`, `prose`), slash commands,
/// mock tools, and Lit-compatible inspector traces.
class PlaygroundAgent {
  PlaygroundAgent({
    PlaygroundBackend? backend,
    this.initialMode = PlaygroundMode.cascade,
    PlaygroundBackend Function(String backendKind)? backendFactory,
    SessionRateLimiter? rateLimiter,
    this.maxSessions = defaultMaxSessions,
  }) : _backendFactory =
           backendFactory ??
           ((String kind) => createPlaygroundModel(backendKind: kind)),
       _rateLimiter =
           rateLimiter ??
           SessionRateLimiter(
             maxCalls: 30,
             window: const Duration(seconds: 60),
           ),
       _catalog = Catalog.fromJson(BasicCatalog.v1_0().toJson()),
       _defaultBackend = _ManagedBackend(backend ?? createPlaygroundModel()) {
    if (maxSessions < 1) {
      throw ArgumentError.value(
        maxSessions,
        'maxSessions',
        'Must be at least 1.',
      );
    }
    _templates = _buildExpressTemplates(_catalog);
    _gatedTemplates = _buildGatedTemplates(_catalog);
    _proseTemplates = _buildProseTemplates(_catalog);
  }

  final PlaygroundMode initialMode;
  final int maxSessions;
  final PlaygroundBackend Function(String backendKind) _backendFactory;
  final SessionRateLimiter _rateLimiter;
  final CatalogApi _catalog;
  _ManagedBackend _defaultBackend;
  late final List<ExpressSurfaceTemplate> _templates;
  late final List<GatedTemplateSpec> _gatedTemplates;
  late final List<ProseTemplateSpec> _proseTemplates;
  final Map<String, _ContextSession> _sessions = {};

  /// The v1.0 catalog advertised by this agent.
  CatalogApi get catalog => _catalog;

  /// Currently active default backend kind (`mock`, `gemini`, `jev`, `step0`).
  String get backendKind => _defaultBackend.backend.backendKind;

  /// Currently active default backend model identifier.
  String get modelId => _defaultBackend.backend.modelId;

  /// Releases owned backend HTTP resources once any in-flight turns complete.
  void close() {
    _defaultBackend.retire();
    for (final _ContextSession session in _sessions.values) {
      session.customBackend?.retire();
    }
  }

  static List<ExpressSurfaceTemplate> _buildExpressTemplates(
    CatalogApi catalog,
  ) => [
    ExpressSurfaceTemplate(
      ExpressSurfaceSpec(
        id: 'host_health',
        description: 'Production host health metrics card (host, cpu, status)',
        catalogId: catalog.id,
        dsl:
            'root = Card(child=Column(children=['
            r'Text($/host), Text($/cpu), Text($/status)'
            ']))',
      ),
      catalogs: [catalog],
    ),
    ExpressSurfaceTemplate(
      ExpressSurfaceSpec(
        id: 'resort_report',
        description: 'Mountain ski resort snow report card (name, elevation)',
        catalogId: catalog.id,
        dsl:
            'root = Card(child=Column(children=['
            r'Text($/name), Text($/elevation), Text($/snowDepth)'
            ']))',
      ),
      catalogs: [catalog],
    ),
    ExpressSurfaceTemplate(
      ExpressSurfaceSpec(
        id: 'order_status',
        description: 'Order delivery status card (orderId, carrier, status)',
        catalogId: catalog.id,
        dsl:
            'root = Card(child=Column(children=['
            r'Text($/orderId), Text($/status), Text($/carrier)'
            ']))',
      ),
      catalogs: [catalog],
    ),
  ];

  static List<GatedTemplateSpec> _buildGatedTemplates(CatalogApi catalog) => [
    GatedTemplateSpec(
      id: 'host_ops',
      description: 'Host operations card with optional rollback and severity',
      catalogId: catalog.id,
      requiredPaths: const ['/host', '/status'],
      components: [
        {
          'id': 'root',
          'component': 'Column',
          'children': [
            'title',
            'rollback_banner',
            'badge_critical',
            'badge_healthy',
          ],
        },
        {
          'id': 'title',
          'component': 'Text',
          'text': {'@path': '/host'},
        },
        {
          'id': 'rollback_banner',
          'component': 'Text',
          'text': 'Rollback recommended immediately',
          '@metadata': {
            'extensions': {
              gateExtensionKey: {
                'condition':
                    'Should the rollback banner be shown for this host?',
                'threshold': 0.5,
              },
            },
          },
        },
        {
          'id': 'badge_critical',
          'component': 'Text',
          'text': 'Severity: Critical',
          '@metadata': {
            'extensions': {
              variantExtensionKey: {
                'group': 'severity',
                'name': 'critical',
                'description': 'Critical or degraded host state',
              },
            },
          },
        },
        {
          'id': 'badge_healthy',
          'component': 'Text',
          'text': 'Severity: Healthy',
          '@metadata': {
            'extensions': {
              variantExtensionKey: {
                'group': 'severity',
                'name': 'healthy',
                'description': 'Normal healthy host state',
              },
            },
          },
        },
      ],
    ),
  ];

  static List<ProseTemplateSpec> _buildProseTemplates(CatalogApi catalog) => [
    ProseTemplateSpec(
      id: 'order_summary',
      description: 'Concrete order status record (orderId, carrier, status)',
      surface: ExpressSurfaceTemplate(
        ExpressSurfaceSpec(
          id: 'order_summary',
          description: 'Order summary card',
          catalogId: catalog.id,
          dsl:
              'root = Card(child=Column(children=['
              r'Text($/orderId), Text($/carrier), Text($/status)'
              ']))',
        ),
        catalogs: [catalog],
      ),
      fields: [
        TypedFieldSpec(
          path: '/orderId',
          fieldType: FieldType.text,
          description: 'Order identifier such as ORD-8492',
        ),
        TypedFieldSpec(
          path: '/carrier',
          fieldType: FieldType.text,
          description: 'Shipping carrier name',
        ),
        TypedFieldSpec(
          path: '/status',
          fieldType: FieldType.text,
          description: 'Delivery status',
        ),
      ],
    ),
  ];

  _ManagedBackend _managedBackendFor(_ContextSession session) =>
      session.customBackend ?? _defaultBackend;

  Future<T> _withTurnBackend<T>(
    _ContextSession session,
    Future<T> Function(RecordingBackend turnBackend) action,
  ) async {
    final _ManagedBackend managed = _managedBackendFor(session);
    managed.acquire();
    final turnBackend = RecordingBackend(managed.backend);
    try {
      return await action(turnBackend);
    } finally {
      managed.release();
    }
  }

  _ContextSession _sessionFor(String contextId) {
    final _ContextSession? existing = _sessions.remove(contextId);
    if (existing != null) {
      _sessions[contextId] = existing;
      return existing;
    }
    while (_sessions.length >= maxSessions && _sessions.isNotEmpty) {
      final String oldestKey = _sessions.keys.first;
      final _ContextSession? evicted = _sessions.remove(oldestKey);
      evicted?.customBackend?.retire();
    }
    final session = _ContextSession(
      contextId: contextId,
      mode: initialMode,
      backendKind: _defaultBackend.backend.backendKind,
    );
    _sessions[contextId] = session;
    return session;
  }

  /// Switches the active decision backend to [newKind].
  ///
  /// When [contextId] is provided, the new backend is scoped to that session
  /// only; otherwise the agent-wide default backend is replaced. Any retired
  /// backend is closed only after all in-flight turns using it complete.
  void switchBackend(String newKind, {String? contextId}) {
    final next = _ManagedBackend(_backendFactory(newKind));
    if (contextId != null) {
      final _ContextSession session = _sessionFor(contextId);
      final _ManagedBackend? previous = session.customBackend;
      session.customBackend = next;
      session.backendKind = next.backend.backendKind;
      previous?.retire();
      return;
    }
    final _ManagedBackend previous = _defaultBackend;
    _defaultBackend = next;
    previous.retire();
  }

  /// Handles an inbound A2UI v1.0 client action
  /// (`{version: "1.0", action: ...}`).
  Future<PlaygroundTurnResult> handleClientAction(
    Map<String, Object?> action, {
    required String contextId,
    bool includeTrace = false,
  }) async {
    final _ContextSession session = _sessionFor(contextId);
    session.turn++;
    final Map<String, Object?> safeAction = redactPayload(action);
    final Object? rawName = safeAction['name'];
    final String actionName = rawName is String && rawName.isNotEmpty
        ? rawName
        : 'action';
    final Object? actionContext = safeAction['context'];
    final body = actionContext != null
        ? 'Action received: `$actionName`\n\n${jsonEncode(actionContext)}'
        : 'Action received: `$actionName`';
    final surfaceId = 'action_${session.turn}';
    final List<Map<String, Object?>> messages = _textCardMessages(
      surfaceId,
      _catalog.id,
      'Action: $actionName',
      body,
    );
    final PlaygroundBackend activeBackend = _managedBackendFor(session).backend;
    final Map<String, Object?>? trace = includeTrace
        ? _buildTurnTrace(
            turn: session.turn,
            query: 'action:$actionName',
            mode: session.mode,
            surfaceId: surfaceId,
            stage: _DecisionStage.templateSelect,
            confidence: 1.0,
            selectedTemplateId: null,
            messages: messages,
            backend: RecordingBackend(activeBackend),
            totalLatencyMs: 0.0,
            stage1Source: _Stage1Source.directTool,
            payload: {'action': safeAction},
          )
        : null;
    if (trace != null) session.lastTrace = trace;
    return PlaygroundTurnResult(
      messages: messages,
      mode: session.mode,
      backendKind: activeBackend.backendKind,
      text: body,
      trace: trace,
    );
  }

  /// Handles inbound A2UI `callAgentFunction` RPC messages.
  Future<PlaygroundTurnResult> handleRpcMessages(
    List<Map<String, Object?>> rpcMessages, {
    required String contextId,
    bool includeTrace = false,
  }) async {
    final _ContextSession session = _sessionFor(contextId);
    session.turn++;
    return _withTurnBackend(session, (RecordingBackend turnBackend) async {
      final stopwatch = Stopwatch()..start();
      final List<AgentFunction> predicateFunctions =
          buildPredicateAgentFunctions(
            turnBackend.call,
            [
              NamedPredicateSpec(
                name: 'is_actionable_bug_report',
                questionPrompt:
                    'Does this bug report contain actionable reproduction '
                    'details?',
              ),
            ],
            sessionId: contextId,
            rateLimiter: _rateLimiter,
          );
      final Catalog<ComponentApi, FunctionApi> rpcCatalog = _catalog.copyWith(
        agentFunctions: [
          for (final AgentFunction fn in predicateFunctions)
            AgentFunction(
              name: fn.name,
              argumentSchema: fn.argumentSchema,
              returnType: fn.returnType,
              description: fn.description,
              handler: fn.handler,
            ),
        ],
      );
      final processor = RendererToAgentMessageProcessor(catalogs: [rpcCatalog]);
      final outMessages = <Map<String, Object?>>[];
      for (final raw in rpcMessages) {
        final msg = RendererToAgentMessage.fromJson(raw);
        final ProcessResult res = await processor.processMessage(msg);
        for (final AgentToRendererMessage reply in res.replies) {
          outMessages.add(reply.toJson());
        }
      }
      stopwatch.stop();
      final Map<String, Object?>? trace = includeTrace
          ? _buildTurnTrace(
              turn: session.turn,
              query: 'callAgentFunction',
              mode: PlaygroundMode.rpc,
              surfaceId: 'rpc_form',
              stage: _DecisionStage.templateSelect,
              confidence: 1.0,
              selectedTemplateId: null,
              messages: outMessages,
              backend: turnBackend,
              totalLatencyMs: stopwatch.elapsedMicroseconds / 1000.0,
              stage1Source: _Stage1Source.directTool,
            )
          : null;
      session.lastTrace = trace;
      return PlaygroundTurnResult(
        messages: outMessages,
        mode: session.mode,
        backendKind: turnBackend.backendKind,
        trace: trace,
      );
    });
  }

  /// Handles a user text prompt or slash command.
  Future<PlaygroundTurnResult> handleTextTurn(
    String text, {
    required String contextId,
    Object? pastedPayload,
    bool includeTrace = false,
  }) async {
    final _ContextSession session = _sessionFor(contextId);
    final ParsedSlashCommand? cmd = parseSlashCommand(text);
    if (cmd != null) {
      return _handleSlashCommand(cmd, session, includeTrace: includeTrace);
    }
    session.turn++;
    return switch (session.mode) {
      PlaygroundMode.cascade => _runCascadeTurn(
        text,
        session,
        includeTrace: includeTrace,
      ),
      PlaygroundMode.binder => _runBinderTurn(
        text,
        session,
        pastedPayload: pastedPayload,
        includeTrace: includeTrace,
      ),
      PlaygroundMode.rpc => _runRpcFormTurn(
        text,
        session,
        includeTrace: includeTrace,
      ),
      PlaygroundMode.gated => _runGatedTurn(
        text,
        session,
        pastedPayload: pastedPayload,
        includeTrace: includeTrace,
      ),
      PlaygroundMode.prose => _runProseTurn(
        text,
        session,
        includeTrace: includeTrace,
      ),
    };
  }

  Future<PlaygroundTurnResult> _handleSlashCommand(
    ParsedSlashCommand cmd,
    _ContextSession session, {
    required bool includeTrace,
  }) async {
    switch (cmd.kind) {
      case SlashCommandKind.mode:
        return _handleModeCommand(cmd.arg, session);
      case SlashCommandKind.backend:
        return _handleBackendCommand(cmd.arg, session);
      case SlashCommandKind.budget:
        return _handleBudgetCommand(cmd.arg, session);
      case SlashCommandKind.tool:
        return _handleToolCommand(cmd.arg, session, includeTrace: includeTrace);
      case SlashCommandKind.gated:
        session.turn++;
        return _runGatedTurn(cmd.arg, session, includeTrace: includeTrace);
      case SlashCommandKind.prose:
        session.turn++;
        return _runProseTurn(cmd.arg, session, includeTrace: includeTrace);
      case SlashCommandKind.form:
        session.turn++;
        return _runRpcFormTurn(cmd.arg, session, includeTrace: includeTrace);
      case SlashCommandKind.trace:
        final String summary = session.lastTrace != null
            ? jsonEncode(session.lastTrace)
            : 'No decision trace recorded yet.';
        return _statusCard(session, 'Last Trace', summary);
      case SlashCommandKind.help:
        return _statusCard(
          session,
          'A2UI Decision Playground',
          _formatHelp(session),
        );
      case SlashCommandKind.unknown:
        return _statusCard(
          session,
          'Unknown Command',
          "Unknown command '${cmd.raw}'. Try /help.",
        );
    }
  }

  PlaygroundTurnResult _handleModeCommand(String arg, _ContextSession session) {
    final PlaygroundMode? parsed = PlaygroundMode.tryParse(arg);
    if (parsed == null) {
      final String valid = PlaygroundMode.values
          .map((PlaygroundMode m) => m.wireValue)
          .join(', ');
      return _statusCard(
        session,
        'Invalid Mode',
        "Unknown mode '$arg'. Valid modes: $valid.",
      );
    }
    session.mode = parsed;
    return _statusCard(
      session,
      'Mode Updated',
      'Switched active mode to `${parsed.wireValue}`.',
    );
  }

  PlaygroundTurnResult _handleBackendCommand(
    String arg,
    _ContextSession session,
  ) {
    final String normalized = arg.trim().toLowerCase();
    if (!validPlaygroundBackends.contains(normalized)) {
      return _statusCard(
        session,
        'Invalid Backend',
        "Unknown backend '$arg'. Valid backends: "
            '${validPlaygroundBackends.join(', ')}.',
      );
    }
    try {
      switchBackend(normalized, contextId: session.contextId);
      final PlaygroundBackend activeBackend = _managedBackendFor(session)
          .backend;
      return _statusCard(
        session,
        'Backend Updated',
        'Switched decision backend to `${activeBackend.backendKind}` '
            '(`${activeBackend.modelId}`).',
      );
    } catch (e) {
      return _statusCard(
        session,
        'Backend Switch Failed',
        'Could not switch backend to `$normalized`: $e',
      );
    }
  }

  PlaygroundTurnResult _handleBudgetCommand(
    String arg,
    _ContextSession session,
  ) {
    final String low = arg.trim().toLowerCase();
    if (low.isEmpty || low == 'off' || low == 'none' || low == 'clear') {
      session.budgetMs = null;
      return _statusCard(
        session,
        'Budget Cleared',
        'Latency budget set to off.',
      );
    }
    final double? parsed = double.tryParse(low);
    if (parsed == null || !parsed.isFinite || parsed <= 0.0) {
      return _statusCard(
        session,
        'Invalid Budget',
        "Expected positive milliseconds or 'off', got '$arg'.",
      );
    }
    session.budgetMs = parsed;
    return _statusCard(
      session,
      'Budget Updated',
      'Latency budget set to ${parsed.toStringAsFixed(0)} ms.',
    );
  }

  Future<PlaygroundTurnResult> _handleToolCommand(
    String arg,
    _ContextSession session, {
    required bool includeTrace,
  }) async {
    final String alias = arg.trim().toLowerCase();
    final PlaygroundToolEntry? tool = samplePlaygroundTools
        .where((PlaygroundToolEntry t) => t.alias == alias)
        .firstOrNull;
    if (tool == null) {
      final String aliases = samplePlaygroundTools
          .map((PlaygroundToolEntry t) => t.alias)
          .join(' | ');
      return _statusCard(
        session,
        'Unknown Tool',
        "Unknown tool '$arg'. Available: $aliases.",
      );
    }
    session.turn++;
    return _bindTool(
      tool,
      session,
      source: _Stage1Source.directTool,
      includeTrace: includeTrace,
    );
  }

  PlaygroundTurnResult _statusCard(
    _ContextSession session,
    String title,
    String body,
  ) {
    final PlaygroundBackend activeBackend = _managedBackendFor(session).backend;
    return PlaygroundTurnResult(
      messages: _textCardMessages('status', _catalog.id, title, body),
      mode: session.mode,
      backendKind: activeBackend.backendKind,
      text: body,
    );
  }

  String _formatHelp(_ContextSession session) {
    final PlaygroundBackend activeBackend = _managedBackendFor(session).backend;
    final budget = session.budgetMs != null
        ? '${session.budgetMs!.toStringAsFixed(0)} ms'
        : 'off';
    final String aliases = samplePlaygroundTools
        .map((PlaygroundToolEntry t) => t.alias)
        .join(' | ');
    return [
      '- Active mode: `${session.mode.wireValue}`',
      '- Decision backend: `${activeBackend.backendKind}` '
          '(`${activeBackend.modelId}`)',
      '- Latency budget: `$budget`',
      '- Commands: `/mode`, `/backend`, `/budget`, `/tool $aliases`, '
          '`/gated`, `/prose`, `/form`, `/trace`, `/help`',
    ].join('\n');
  }

  /// Records the inspector trace of a finished turn on [session] (when
  /// [includeTrace] is set) and wraps [messages] in a [PlaygroundTurnResult].
  PlaygroundTurnResult _finishTurn(
    _ContextSession session,
    RecordingBackend backend, {
    required PlaygroundMode mode,
    required String query,
    required String surfaceId,
    required List<Map<String, Object?>> messages,
    required _DecisionStage stage,
    required double confidence,
    required String? selectedTemplateId,
    required double totalLatencyMs,
    required bool includeTrace,
    required String text,
    _Stage1Source source = _Stage1Source.llm,
    String? toolName,
    Object? payload,
  }) {
    final Map<String, Object?>? trace = includeTrace
        ? _buildTurnTrace(
            turn: session.turn,
            query: query,
            mode: mode,
            surfaceId: surfaceId,
            stage: stage,
            confidence: confidence,
            selectedTemplateId: selectedTemplateId,
            messages: messages,
            backend: backend,
            totalLatencyMs: totalLatencyMs,
            stage1Source: source,
            toolName: toolName,
            payload: payload,
          )
        : null;
    session.lastTrace = trace;
    return PlaygroundTurnResult(
      messages: messages,
      mode: mode,
      backendKind: backend.backendKind,
      text: text,
      trace: trace,
    );
  }

  /// Returns a text card explaining [reason] when [abstained], otherwise the
  /// JSON form of [rendered].
  List<Map<String, Object?>> _renderedOrAbstainCard(
    String surfaceId, {
    required bool abstained,
    required String title,
    required String reason,
    required List<AgentToRendererMessage> rendered,
  }) => abstained
      ? _textCardMessages(surfaceId, _catalog.id, title, reason)
      : [for (final AgentToRendererMessage m in rendered) m.toJson()];

  static _DecisionStage _cascadeStage(CascadeTier tier) => switch (tier) {
    CascadeTier.template => _DecisionStage.templateSelect,
    CascadeTier.textOnly => _DecisionStage.abstainFallback,
    CascadeTier.prunedCatalog ||
    CascadeTier.fullCatalog ||
    CascadeTier.sandboxApp => _DecisionStage.archetype,
  };

  static double _elapsedMs(Stopwatch stopwatch) =>
      stopwatch.elapsedMicroseconds / 1000.0;

  Future<PlaygroundTurnResult> _runCascadeTurn(
    String prompt,
    _ContextSession session, {
    required bool includeTrace,
  }) => _withTurnBackend(session, (RecordingBackend turnBackend) async {
    final router = DecisionCascadeRouter<ExpressSurfaceTemplate>(
      turnBackend.call,
      templates: _templates,
    );
    final stopwatch = Stopwatch()..start();
    final RouteDecision<ExpressSurfaceTemplate> decision = await router.route(
      prompt,
      [_catalog],
      latencyBudgetMs: session.budgetMs,
    );
    stopwatch.stop();
    final surfaceId = 'cascade_${session.turn}';
    final ExpressSurfaceTemplate? template =
        decision.tier == CascadeTier.template ? decision.template : null;
    final List<Map<String, Object?>> messages;
    if (template != null) {
      final PlaygroundToolEntry? matchingTool = _matchToolForTemplate(
        template.id,
      );
      final Map<String, Object?> data = matchingTool != null
          ? redactPayload(matchingTool.run())
          : const {};
      messages = [
        for (final AgentToRendererMessage m in template.render(surfaceId, data))
          m.toJson(),
      ];
    } else {
      messages = _textCardMessages(
        surfaceId,
        _catalog.id,
        'Cascade: ${decision.tier.wireValue}',
        'Reason: ${decision.reason.wireValue} '
            '(needs_ui=${decision.needsUiProbability.toStringAsFixed(2)})',
      );
    }
    return _finishTurn(
      session,
      turnBackend,
      mode: PlaygroundMode.cascade,
      query: prompt,
      surfaceId: surfaceId,
      messages: messages,
      stage: _cascadeStage(decision.tier),
      confidence: decision.tierConfidence,
      selectedTemplateId: decision.template?.id,
      totalLatencyMs: _elapsedMs(stopwatch),
      includeTrace: includeTrace,
      text: decision.reason.wireValue,
    );
  });

  PlaygroundToolEntry? _matchToolForTemplate(String templateId) =>
      switch (templateId) {
        'host_health' => samplePlaygroundTools[0],
        'resort_report' => samplePlaygroundTools[1],
        'order_status' => samplePlaygroundTools[4],
        _ => null,
      };

  PlaygroundToolEntry _pickToolForPrompt(String prompt) {
    final String lower = prompt.toLowerCase();
    for (final PlaygroundToolEntry tool in samplePlaygroundTools) {
      if (lower.contains(tool.alias) || lower.contains(tool.name)) return tool;
    }
    return samplePlaygroundTools.first;
  }

  Future<PlaygroundTurnResult> _bindTool(
    PlaygroundToolEntry tool,
    _ContextSession session, {
    Object? payloadOverride,
    required _Stage1Source source,
    required bool includeTrace,
  }) => _withTurnBackend(session, (RecordingBackend turnBackend) async {
    final binder = ToolPointerBinder(
      turnBackend.call,
      transportCatalogs: [_catalog],
      surfaceTemplates: _templates,
    );
    final Object payload = payloadOverride ?? tool.run();
    final surfaceId = 'binder_${session.turn}';
    final stopwatch = Stopwatch()..start();
    final BindResult result = await binder.bindToolOutput(
      tool.intent,
      tool.name,
      payload,
      actions: tool.actions,
      surfaceId: surfaceId,
      rendererState: RendererState([_catalog]),
    );
    stopwatch.stop();
    return _finishTurn(
      session,
      turnBackend,
      mode: PlaygroundMode.binder,
      query: tool.intent,
      surfaceId: surfaceId,
      messages: _renderedOrAbstainCard(
        surfaceId,
        abstained: result.abstained,
        title: 'Binder Abstained',
        reason: result.reason.isNotEmpty
            ? result.reason
            : 'No eligible target.',
        rendered: result.messages,
      ),
      stage: result.abstained
          ? _DecisionStage.abstainFallback
          : _DecisionStage.templateSelect,
      confidence: result.confidence,
      selectedTemplateId: result.targetId,
      totalLatencyMs: _elapsedMs(stopwatch),
      includeTrace: includeTrace,
      text: result.reason.isNotEmpty
          ? result.reason
          : 'Bound ${result.targetId}',
      source: source,
      toolName: tool.name,
      payload: payload,
    );
  });

  Future<PlaygroundTurnResult> _runBinderTurn(
    String prompt,
    _ContextSession session, {
    Object? pastedPayload,
    required bool includeTrace,
  }) => _bindTool(
    _pickToolForPrompt(prompt),
    session,
    payloadOverride: pastedPayload,
    source: pastedPayload != null
        ? _Stage1Source.pastedJson
        : _Stage1Source.toolCall,
    includeTrace: includeTrace,
  );

  Future<PlaygroundTurnResult> _runRpcFormTurn(
    String prompt,
    _ContextSession session, {
    required bool includeTrace,
  }) async {
    final PlaygroundBackend activeBackend = _managedBackendFor(session).backend;
    final surfaceId = 'rpc_form_${session.turn}';
    final List<Map<String, Object?>> messages = [
      {
        'version': '1.0',
        'createSurface': {'surfaceId': surfaceId, 'catalogId': _catalog.id},
      },
      {
        'version': '1.0',
        'updateComponents': {
          'surfaceId': surfaceId,
          'components': [
            {
              'id': 'root',
              'component': 'Column',
              'children': ['heading', 'desc_input'],
            },
            {
              'id': 'heading',
              'component': 'Text',
              'text': 'Bug Report (RPC Predicate Validated)',
            },
            {
              'id': 'desc_input',
              'component': 'TextField',
              'label': 'Bug description',
              'value': {'@path': '/description'},
              '@checks': [
                {
                  'condition': {
                    '@call': 'is_actionable_bug_report',
                    'catalogId': _catalog.id,
                    'args': {
                      'value': {'@path': '/description'},
                    },
                  },
                  'message': 'Include concrete reproduction steps.',
                },
              ],
            },
          ],
        },
      },
      {
        'version': '1.0',
        'updateDataModel': {
          'surfaceId': surfaceId,
          'path': '/',
          'value': {'description': prompt},
        },
      },
    ];
    return _finishTurn(
      session,
      RecordingBackend(activeBackend),
      mode: PlaygroundMode.rpc,
      query: prompt,
      surfaceId: surfaceId,
      messages: messages,
      stage: _DecisionStage.templateSelect,
      confidence: 1.0,
      selectedTemplateId: 'bug_report_form',
      totalLatencyMs: 0.0,
      includeTrace: includeTrace,
      text: 'Rendered RPC predicate form.',
      source: _Stage1Source.directTool,
      toolName: 'is_actionable_bug_report',
    );
  }

  Future<PlaygroundTurnResult> _runGatedTurn(
    String prompt,
    _ContextSession session, {
    Object? pastedPayload,
    required bool includeTrace,
  }) => _withTurnBackend(session, (RecordingBackend turnBackend) async {
    final gatedEvaluator = GatedTemplateEvaluator(
      turnBackend.call,
      transportCatalogs: [_catalog],
      templates: _gatedTemplates,
    );
    final Object payload =
        pastedPayload ??
        <String, Object?>{
          'host': 'prod-1',
          'status': prompt.toLowerCase().contains('healthy')
              ? 'healthy'
              : 'degraded',
        };
    final surfaceId = 'gated_${session.turn}';
    final stopwatch = Stopwatch()..start();
    final GatedTemplateResult result = await gatedEvaluator.evaluate(
      'host_ops',
      prompt.isEmpty ? 'Show host status' : prompt,
      payload,
      surfaceId: surfaceId,
      rendererState: RendererState([_catalog]),
    );
    stopwatch.stop();
    return _finishTurn(
      session,
      turnBackend,
      mode: PlaygroundMode.gated,
      query: prompt,
      surfaceId: surfaceId,
      messages: _renderedOrAbstainCard(
        surfaceId,
        abstained: result.abstained,
        title: 'Gated Abstained',
        reason: result.reason.isNotEmpty ? result.reason : 'Abstained.',
        rendered: result.messages,
      ),
      stage: result.abstained
          ? _DecisionStage.abstainFallback
          : _DecisionStage.templateSelect,
      confidence: 1.0,
      selectedTemplateId: result.templateId,
      totalLatencyMs: _elapsedMs(stopwatch),
      includeTrace: includeTrace,
      text: 'Kept: ${result.keptComponentIds.join(', ')}',
      source: pastedPayload != null
          ? _Stage1Source.pastedJson
          : _Stage1Source.directTool,
      payload: payload,
    );
  });

  Future<PlaygroundTurnResult> _runProseTurn(
    String prompt,
    _ContextSession session, {
    required bool includeTrace,
  }) => _withTurnBackend(session, (RecordingBackend turnBackend) async {
    final proseUpgrader = ProseSurfaceUpgrader(
      turnBackend.call,
      DeterministicMockExtractor({
        'orderId': const ExtractedField(
          path: '/orderId',
          value: 'ORD-8492',
          confidence: 0.96,
          sourceSpan: 'ORD-8492',
        ),
        'carrier': const ExtractedField(
          path: '/carrier',
          value: 'Courier Express',
          confidence: 0.94,
          sourceSpan: 'Courier Express',
        ),
        'status': const ExtractedField(
          path: '/status',
          value: 'Out for delivery',
          confidence: 0.95,
          sourceSpan: 'Out for delivery',
        ),
      }),
      transportCatalogs: [_catalog],
      templates: _proseTemplates,
    );
    final prose = prompt.trim().isEmpty
        ? 'Order ORD-8492 via Courier Express is Out for delivery.'
        : prompt;
    final surfaceId = 'prose_${session.turn}';
    final stopwatch = Stopwatch()..start();
    final ProseUpgradeResult result = await proseUpgrader.upgrade(
      prose,
      surfaceId: surfaceId,
      rendererState: RendererState([_catalog]),
    );
    stopwatch.stop();
    return _finishTurn(
      session,
      turnBackend,
      mode: PlaygroundMode.prose,
      query: prose,
      surfaceId: surfaceId,
      messages: _renderedOrAbstainCard(
        surfaceId,
        abstained: result.abstained,
        title: 'Prose Abstained',
        reason: result.reason.isNotEmpty
            ? result.reason
            : 'No concrete record detected.',
        rendered: result.messages,
      ),
      stage: result.abstained
          ? _DecisionStage.abstainFallback
          : _DecisionStage.templateSelect,
      confidence: result.templateConfidence,
      selectedTemplateId: result.templateId,
      totalLatencyMs: _elapsedMs(stopwatch),
      includeTrace: includeTrace,
      text: result.abstained ? result.reason : 'Upgraded prose',
    );
  });
}
