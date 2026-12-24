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

import 'dart:collection';

import 'envelope_matcher.dart';
import 'inbound_schema_validator.dart';
import 'verifier_case.dart';
import 'verifier_loader.dart';

const String _singleObjectEncodingWarning =
    'DataPart.data used single-object encoding (A2A 0.3.0); '
    'specification/v1_0/extensions/a2a/docs/a2ui_extension_specification.md '
    'specifies an array.';

const String _acceptedOutputModesWarning =
    'Request included "a2ui" in configuration.acceptedOutputModes; '
    'negotiate A2UI via a2uiRendererCapabilities instead '
    '(a2ui_extension_specification.md).';

/// A single A2A `DataPart` classified as carrying (or attempting to carry) A2UI
/// renderer-to-agent data.
final class InboundA2uiPart {
  /// Value of `DataPart.metadata["mimeType"]`, if present and a string.
  final String? mimeType;

  /// Normalized value of `DataPart.data`.
  final Object? rawData;

  /// Creates an [InboundA2uiPart].
  const InboundA2uiPart({required this.mimeType, required this.rawData});
}

/// Transport-normalized inbound A2A message handed to [VerifierEngine].
final class InboundA2aMessage {
  /// Session identifier from `params.message.contextId`.
  final String contextId;

  /// Plain-text segments from `TextPart`s in order.
  final List<String> texts;

  /// Classified A2UI `DataPart`s in order.
  final List<InboundA2uiPart> a2uiParts;

  /// Whether `a2uiRendererCapabilities` was present in message or part metadata.
  final bool hasCapabilities;

  /// Normalized value of `a2uiRendererCapabilities`, when present.
  final Object? capabilities;

  /// Whether `a2uiRendererDataModel` was present in message metadata.
  final bool hasDataModel;

  /// Normalized value of `a2uiRendererDataModel`, when present.
  final Object? dataModel;

  /// Values of `params.configuration.acceptedOutputModes`, when supplied.
  final List<String> acceptedOutputModes;

  /// Creates an [InboundA2aMessage].
  const InboundA2aMessage({
    required this.contextId,
    this.texts = const <String>[],
    this.a2uiParts = const <InboundA2uiPart>[],
    this.hasCapabilities = false,
    this.capabilities,
    this.hasDataModel = false,
    this.dataModel,
    this.acceptedOutputModes = const <String>[],
  });
}

/// Reply returned by [VerifierEngine.handleMessage].
final class VerifierReply {
  /// Ordered text and raw A2UI wire parts to emit back to the client.
  final List<VerifierWirePart> parts;

  /// Creates a [VerifierReply].
  const VerifierReply(this.parts);
}

final class _PendingExpectation {
  final VerifierCase verifierCase;
  final int turnIndex;
  final DateTime startedAt;
  final DateTime turnSentAt;
  final List<String> failures = <String>[];

  _PendingExpectation({
    required this.verifierCase,
    required this.turnIndex,
    required this.startedAt,
    required this.turnSentAt,
  });

  VerifierTurn get turn => verifierCase.turns[turnIndex];
}

final class _SessionState {
  _PendingExpectation? pending;
  final Queue<VerifierCase> autoQueue = Queue<VerifierCase>();
  final LinkedHashSet<String> liveSurfaces = LinkedHashSet<String>();
  String? lastCompletedCaseName;
  DateTime? lastCompletedAt;
}

/// Stateful per-`contextId` coordinator executing A2UI v1.0 wire checks.
///
/// Uses last-write-wins semantics when the same case is explicitly re-run
/// across turns or sessions, and lazily expires pending `auto` expectations
/// using `probeTimeout` against an injectable clock so tests require no timers.
final class VerifierEngine {
  final List<VerifierCase> _allCases;
  final List<VerifierCase> _selectedCases;
  final Map<String, VerifierCase> _allByName;
  final Set<String> _selectedNames;
  final Map<String, VerifierCase> _byOpenerText;
  final InboundSchemaValidator _validator;
  final String _verifierVersion;
  final Duration _probeTimeout;
  final DateTime Function() _clock;
  final void Function(String line)? _onLog;

  final Map<String, _SessionState> _sessions = <String, _SessionState>{};
  final Map<String, VerifierCaseResult> _outcomes =
      <String, VerifierCaseResult>{};
  final List<UnexpectedEnvelopeRecord> _unexpectedEnvelopes =
      <UnexpectedEnvelopeRecord>[];
  final LinkedHashSet<String> _observedEncodings = LinkedHashSet<String>();
  final LinkedHashSet<String> _warnings = LinkedHashSet<String>();

  var _messageCount = 0;
  var _finalized = false;
  var _capabilitiesSeenV1WithBasic = false;
  final List<String> _capabilitiesFailures = <String>[];
  var _inlineCatalogChecked = false;
  final List<String> _inlineCatalogFailures = <String>[];
  var _mimeChecked = false;
  final List<String> _mimeFailures = <String>[];
  var _schemaChecked = false;
  final LinkedHashSet<String> _schemaFailures = LinkedHashSet<String>();

  /// Creates a [VerifierEngine].
  VerifierEngine({
    required List<VerifierCase> allCases,
    required List<VerifierCase> selectedCases,
    required this._validator,
    required this._verifierVersion,
    this._probeTimeout = const Duration(seconds: 5),
    DateTime Function()? clock,
    this._onLog,
  }) : _allCases = List<VerifierCase>.unmodifiable(allCases),
       _selectedCases = List<VerifierCase>.unmodifiable(selectedCases),
       _allByName = <String, VerifierCase>{
         for (final VerifierCase c in allCases) c.name: c,
       },
       _selectedNames = <String>{
         for (final VerifierCase c in selectedCases) c.name,
       },
       _byOpenerText = _indexOpeners(allCases),
       _clock = clock ?? DateTime.now {
    _initSkippedOutcomes();
  }

  static Map<String, VerifierCase> _indexOpeners(List<VerifierCase> cases) {
    final map = <String, VerifierCase>{};
    for (final c in cases) {
      if (c.isSkipped) continue;
      final String? opener = c.openingText;
      if (opener != null && opener.trim().isNotEmpty) {
        map.putIfAbsent(normalizeWhitespace(opener), () => c);
      }
    }
    return map;
  }

  void _initSkippedOutcomes() {
    for (final VerifierCase c in _selectedCases) {
      if (c.isSkipped) {
        _outcomes[c.name] = VerifierCaseResult(
          name: c.name,
          suite: c.suite,
          mode: c.mode,
          strictMode: c.strictMode,
          status: VerifierCaseStatus.skipped,
          reason: c.skipReason,
        );
      }
    }
  }

  /// Metadata for all loaded cases for `GET /verify/scenarios`.
  List<Map<String, Object?>> scenarioMetadata() => <Map<String, Object?>>[
    for (final VerifierCase c in _allCases)
      c.toMetadataJson(selected: _selectedNames.contains(c.name)),
  ];

  /// Clears all sessions, handshake observations, and recorded case results.
  void reset() {
    _sessions.clear();
    _outcomes.clear();
    _unexpectedEnvelopes.clear();
    _observedEncodings.clear();
    _warnings.clear();
    _messageCount = 0;
    _finalized = false;
    _capabilitiesSeenV1WithBasic = false;
    _capabilitiesFailures.clear();
    _inlineCatalogChecked = false;
    _inlineCatalogFailures.clear();
    _mimeChecked = false;
    _mimeFailures.clear();
    _schemaChecked = false;
    _schemaFailures.clear();
    _initSkippedOutcomes();
  }

  /// Processes one inbound A2A message and returns the ordered wire reply.
  ///
  /// When a message carries both text and A2UI `DataPart`s (for example a
  /// piggybacked envelope or echoed `action.userMessage`), attached A2UI
  /// envelopes are validated and evaluated against any pending expectation
  /// before dispatching the user text.
  VerifierReply handleMessage(InboundA2aMessage message) {
    final DateTime now = _clock();
    _expirePending(now);
    _messageCount++;

    final _SessionState session = _sessions.putIfAbsent(
      message.contextId,
      _SessionState.new,
    );
    final messageProtocolErrors = <String>[];
    final String? activeCaseName = session.pending?.verifierCase.name;
    final bool hasV1BasicCatalog = _inspectMetadata(
      message,
      messageProtocolErrors,
      caseName: activeCaseName,
    );
    final List<Map<String, Object?>> envelopes = _inspectA2uiParts(
      message.a2uiParts,
      messageProtocolErrors,
      caseName: activeCaseName,
    );

    final String normalizedText = normalizeWhitespace(message.texts.join('\n'));
    final _ParsedCommand? command = normalizedText.isEmpty
        ? null
        : _parseCommand(normalizedText);

    final reply = <VerifierWirePart>[];
    var consumedPending = false;
    if (message.a2uiParts.isNotEmpty) {
      consumedPending = _handleInboundEnvelopes(
        session: session,
        contextId: message.contextId,
        envelopes: envelopes,
        rawParts: message.a2uiParts,
        dataModel: message.hasDataModel ? message.dataModel : null,
        protocolErrors: messageProtocolErrors,
        hasV1BasicCatalog: hasV1BasicCatalog,
        allowAutoChain: command == null,
        now: now,
        reply: reply,
      );
    }

    if (normalizedText.isNotEmpty) {
      if (command != null) {
        _handleCommand(
          command: command,
          session: session,
          hasV1BasicCatalog: hasV1BasicCatalog,
          now: now,
          reply: reply,
        );
      } else if (!consumedPending) {
        reply.add(
          const VerifierWirePart.text(
            'A2UI Client Verifier. Commands: "list", "run auto", '
            '"run <name>", "next", "status", or send a scenario opener.',
          ),
        );
      }
    }

    return VerifierReply(reply);
  }

  /// Returns a report snapshot after expiring any overdue `auto` expectations.
  VerifierReport getReport() {
    _expirePending(_clock());
    return _buildReport();
  }

  /// Finalizes the run on shutdown, failing any still-pending cases and
  /// marking `handshake.capabilities_valid` failed if messages arrived without
  /// valid v1.0 basic-catalog capabilities.
  VerifierReport finalize() {
    final DateTime now = _clock();
    _expirePending(now);
    for (final _SessionState session in _sessions.values) {
      final _PendingExpectation? pending = session.pending;
      if (pending == null) continue;
      pending.failures.add(
        'verification ended while waiting for expected outbound envelope(s)',
      );
      _recordOutcome(
        pending.verifierCase,
        status: VerifierCaseStatus.failed,
        durationMs: now.difference(pending.startedAt).inMilliseconds,
        failures: pending.failures,
      );
      session.pending = null;
      session.autoQueue.clear();
    }
    _finalized = true;
    return _buildReport();
  }

  bool _inspectMetadata(
    InboundA2aMessage message,
    List<String> messageProtocolErrors, {
    String? caseName,
  }) {
    if (message.acceptedOutputModes.contains('a2ui')) {
      _warnings.add(_acceptedOutputModesWarning);
    }

    if (message.hasDataModel) {
      _schemaChecked = true;
      final List<String> dmErrors = _validator.validateRendererDataModel(
        message.dataModel,
      );
      final dmPrefix = caseName == null
          ? 'a2uiRendererDataModel'
          : 'a2uiRendererDataModel ($caseName)';
      for (final err in dmErrors) {
        final formatted = '$dmPrefix: $err';
        _schemaFailures.add(formatted);
        messageProtocolErrors.add(formatted);
      }
    }

    if (!message.hasCapabilities) return false;
    final Object? caps = message.capabilities;
    if (caps is! Map<String, Object?>) {
      final err =
          'a2uiRendererCapabilities must be a JSON object, got '
          '${caps.runtimeType}.';
      _capabilitiesFailures.add(err);
      messageProtocolErrors.add(err);
      return false;
    }
    // Per a2ui_extension_specification.md, an entry keyed only for another
    // protocol version is ignored and offers no v1.0 capabilities for the turn.
    if (!caps.containsKey(verifierProtocolVersion)) {
      return false;
    }
    final List<String> capErrors = _validator.validateRendererCapabilities(
      caps,
    );
    if (capErrors.isNotEmpty) {
      for (final err in capErrors) {
        final formatted = 'a2uiRendererCapabilities: $err';
        _capabilitiesFailures.add(formatted);
        messageProtocolErrors.add(formatted);
      }
      return false;
    }

    final Object? v1 = caps[verifierProtocolVersion];
    if (v1 is! Map<String, Object?>) {
      return false;
    }
    _inlineCatalogChecked = true;
    if (v1.containsKey('inlineCatalogs')) {
      const err =
          'a2uiRendererCapabilities.1.0.inlineCatalogs is prohibited when the '
          'agent card advertises acceptsInlineCatalogs: false.';
      _inlineCatalogFailures.add(err);
      messageProtocolErrors.add(err);
    }
    final Object? supported = v1['supportedCatalogIds'];
    if (supported is! List<Object?>) {
      return false;
    }
    final bool hasBasic = supported.contains(a2uiV1BasicCatalogId);
    if (hasBasic) {
      _capabilitiesSeenV1WithBasic = true;
    }
    return hasBasic;
  }

  List<Map<String, Object?>> _inspectA2uiParts(
    List<InboundA2uiPart> parts,
    List<String> messageProtocolErrors, {
    String? caseName,
  }) {
    final envelopes = <Map<String, Object?>>[];
    for (final part in parts) {
      _mimeChecked = true;
      _schemaChecked = true;
      if (part.mimeType != a2uiMimeType) {
        final err =
            'DataPart.metadata.mimeType was '
            '${part.mimeType == null ? 'missing' : '"${part.mimeType}"'} '
            'instead of "$a2uiMimeType".';
        _mimeFailures.add(err);
        messageProtocolErrors.add(err);
      }

      _inspectA2uiData(
        part.rawData,
        envelopes,
        messageProtocolErrors,
        caseName: caseName,
      );
    }
    return envelopes;
  }

  void _inspectA2uiData(
    Object? data,
    List<Map<String, Object?>> envelopes,
    List<String> messageProtocolErrors, {
    String? caseName,
  }) {
    if (data is Map<String, Object?>) {
      if (_observedEncodings.add('object')) {
        _warnings.add(_singleObjectEncodingWarning);
      }
      envelopes.add(data);
      _validateEnvelope(data, messageProtocolErrors, caseName: caseName);
      return;
    }
    if (data is List<Object?>) {
      _observedEncodings.add('array');
      if (data.isEmpty) {
        final err = caseName == null
            ? 'A2UI DataPart.data array must not be empty.'
            : '($caseName) A2UI DataPart.data array must not be empty.';
        _schemaFailures.add(err);
        messageProtocolErrors.add(err);
        return;
      }
      for (final Object? item in data) {
        if (item is Map<String, Object?>) envelopes.add(item);
        _validateEnvelope(item, messageProtocolErrors, caseName: caseName);
      }
      return;
    }
    final err = caseName == null
        ? 'A2UI DataPart.data must be a JSON object or array, got '
              '${data.runtimeType}.'
        : '($caseName) A2UI DataPart.data must be a JSON object or array, got '
              '${data.runtimeType}.';
    _schemaFailures.add(err);
    messageProtocolErrors.add(err);
  }

  void _validateEnvelope(
    Object? envelope,
    List<String> messageProtocolErrors, {
    String? caseName,
  }) {
    final List<String> errors = _validator.validateRendererToAgent(envelope);
    if (errors.isEmpty) return;
    final String? errorCode = switch (envelope) {
      {'error': {'code': final String code}} => code,
      _ => null,
    };
    final contextParts = <String>[
      ?caseName,
      if (errorCode != null) 'error.code=$errorCode',
    ];
    final prefix = contextParts.isEmpty
        ? 'renderer_to_agent schema'
        : 'renderer_to_agent schema (${contextParts.join(', ')})';
    for (final err in errors) {
      final formatted = '$prefix: $err';
      _schemaFailures.add(formatted);
      messageProtocolErrors.add(formatted);
    }
  }

  bool _handleInboundEnvelopes({
    required _SessionState session,
    required String contextId,
    required List<Map<String, Object?>> envelopes,
    required List<InboundA2uiPart> rawParts,
    required Object? dataModel,
    required List<String> protocolErrors,
    required bool hasV1BasicCatalog,
    required bool allowAutoChain,
    required DateTime now,
    required List<VerifierWirePart> reply,
  }) {
    final _PendingExpectation? pending = session.pending;
    if (pending == null) {
      if (envelopes.isEmpty) {
        for (final part in rawParts) {
          _recordUnexpected(session, contextId, part.rawData, now);
        }
      } else {
        for (final env in envelopes) {
          _recordUnexpected(session, contextId, env, now);
        }
      }
      return false;
    }

    pending.failures.addAll(protocolErrors);
    final VerifierCase verifierCase = pending.verifierCase;

    if (verifierCase.kind == VerifierCaseKind.errorProbe) {
      final VerifierErrorExpectation expectation =
          verifierCase.errorExpectation!;
      final String? diff = matchRendererError(envelopes, expectation);
      if (diff != null) pending.failures.add(diff);
      final VerifierCaseStatus status = pending.failures.isEmpty
          ? VerifierCaseStatus.passed
          : VerifierCaseStatus.failed;
      _completeCase(
        session: session,
        pending: pending,
        status: status,
        now: now,
      );
      if (allowAutoChain && session.autoQueue.isNotEmpty) {
        _maybeDrainAutoQueue(
          session,
          hasV1BasicCatalog: hasV1BasicCatalog,
          now: now,
          reply: reply,
        );
      } else if (session.autoQueue.isEmpty && allowAutoChain) {
        reply.add(
          VerifierWirePart.text(
            '[${status.name.toUpperCase()}] ${verifierCase.name}',
          ),
        );
      }
      return true;
    }

    // e2e_scenario turn evaluation.
    final VerifierTurn turn = pending.turn;
    final String? outDiff = matchOutboundEnvelopes(
      envelopes,
      turn.expectOutbound,
    );
    if (outDiff != null) pending.failures.add(outDiff);
    if (turn.expectDataModel != null) {
      final String? dmDiff = matchRendererDataModel(
        dataModel,
        turn.expectDataModel!,
      );
      if (dmDiff != null) pending.failures.add(dmDiff);
    }

    final int nextIndex = pending.turnIndex + 1;
    if (nextIndex < verifierCase.turns.length &&
        verifierCase.turns[nextIndex].userText == null) {
      final VerifierTurn nextTurn = verifierCase.turns[nextIndex];
      final bool nextHasA2ui = nextTurn.expectWire.any(
        (p) => p.a2uiMessages != null,
      );
      if (nextHasA2ui && !hasV1BasicCatalog) {
        // Per a2ui_extension_specification.md, never emit A2UI DataParts on a
        // turn that omitted v1.0 capabilities.
        for (final VerifierWirePart part in nextTurn.expectWire) {
          if (part.text != null) reply.add(part);
        }
        if (nextTurn.expectsInbound) {
          pending.failures.add(
            'Cannot emit follow-up A2UI turn ${nextTurn.index}: client omitted '
            'a2uiRendererCapabilities["1.0"] including $a2uiV1BasicCatalogId.',
          );
        } else {
          _warnings.add(
            'Omitted A2UI parts on final turn of ${verifierCase.name} because '
            'the reply message omitted v1.0 basic-catalog capabilities.',
          );
        }
      } else {
        _emitScenarioTurn(session, nextTurn, reply);
        if (nextTurn.expectsInbound) {
          session.pending = _PendingExpectation(
            verifierCase: verifierCase,
            turnIndex: nextIndex,
            startedAt: pending.startedAt,
            turnSentAt: now,
          )..failures.addAll(pending.failures);
          return true;
        }
      }
    }

    final VerifierCaseStatus status = pending.failures.isEmpty
        ? VerifierCaseStatus.passed
        : VerifierCaseStatus.failed;
    _completeCase(session: session, pending: pending, status: status, now: now);
    if (allowAutoChain && session.autoQueue.isNotEmpty) {
      _maybeDrainAutoQueue(
        session,
        hasV1BasicCatalog: hasV1BasicCatalog,
        now: now,
        reply: reply,
      );
    }
    return true;
  }

  void _recordUnexpected(
    _SessionState session,
    String contextId,
    Object? envelope,
    DateTime now,
  ) {
    const reason = 'Received A2UI envelope with no pending expectation.';
    _unexpectedEnvelopes.add(
      UnexpectedEnvelopeRecord(
        contextId: contextId,
        envelope: envelope,
        reason: reason,
      ),
    );
    _log('[UNEXPECTED] $contextId: $reason');
    final String? recentCase = session.lastCompletedCaseName;
    final DateTime? completedAt = session.lastCompletedAt;
    if (recentCase != null &&
        completedAt != null &&
        now.difference(completedAt) <= _probeTimeout) {
      final VerifierCaseResult? existing = _outcomes[recentCase];
      if (existing != null && existing.status != VerifierCaseStatus.skipped) {
        _outcomes[recentCase] = VerifierCaseResult(
          name: existing.name,
          suite: existing.suite,
          mode: existing.mode,
          strictMode: existing.strictMode,
          status: VerifierCaseStatus.failed,
          durationMs: existing.durationMs,
          failures: <String>[...existing.failures, reason],
        );
      }
    }
  }

  void _completeCase({
    required _SessionState session,
    required _PendingExpectation pending,
    required VerifierCaseStatus status,
    required DateTime now,
  }) {
    final int durationMs = now.difference(pending.startedAt).inMilliseconds;
    _recordOutcome(
      pending.verifierCase,
      status: status,
      durationMs: durationMs < 0 ? 0 : durationMs,
      failures: pending.failures,
    );
    session.pending = null;
    session.lastCompletedCaseName = pending.verifierCase.name;
    session.lastCompletedAt = now;
  }

  void _recordOutcome(
    VerifierCase verifierCase, {
    required VerifierCaseStatus status,
    int? durationMs,
    List<String> failures = const <String>[],
  }) {
    _outcomes[verifierCase.name] = VerifierCaseResult(
      name: verifierCase.name,
      suite: verifierCase.suite,
      mode: verifierCase.mode,
      strictMode: verifierCase.strictMode,
      status: status,
      durationMs: durationMs,
      failures: List<String>.unmodifiable(failures),
    );
    final suffix = failures.isEmpty ? '' : ' (${failures.first})';
    _log('[${status.name.toUpperCase()}] ${verifierCase.name}$suffix');
  }

  void _handleCommand({
    required _ParsedCommand command,
    required _SessionState session,
    required bool hasV1BasicCatalog,
    required DateTime now,
    required List<VerifierWirePart> reply,
  }) {
    switch (command.kind) {
      case _CommandKind.list:
        reply.add(VerifierWirePart.text(_formatChecklist()));
      case _CommandKind.status:
        reply.add(VerifierWirePart.text(_formatShortStatus()));
      case _CommandKind.runAuto:
        if (!hasV1BasicCatalog) {
          reply.add(const VerifierWirePart.text(_missingCapabilitiesMessage));
          return;
        }
        _settlePendingBeforeAdvance(session, now);
        session.autoQueue.clear();
        final List<VerifierCase> autoCases =
            _selectedCases
                .where(
                  (c) =>
                      !c.isSkipped &&
                      c.mode == VerifierMode.auto &&
                      _outcomes[c.name]?.status != VerifierCaseStatus.passed,
                )
                .toList()
              ..sort(_compareAutoOrder);
        if (autoCases.isEmpty) {
          reply.add(
            const VerifierWirePart.text(
              'All selected auto cases have already passed. '
              'POST /verify/reset to re-run.',
            ),
          );
          return;
        }
        session.autoQueue.addAll(autoCases);
        _drainAutoQueue(session, now, reply);
      case _CommandKind.runNamed:
        final String targetName = command.argument!;
        final VerifierCase? target = _allByName[targetName];
        if (target == null) {
          reply.add(
            VerifierWirePart.text(
              'Unknown case "$targetName". Send "list" to view available cases.',
            ),
          );
          return;
        }
        _tryStartCase(target, session, hasV1BasicCatalog, now, reply);
      case _CommandKind.opener:
        final VerifierCase target = _byOpenerText[command.argument!]!;
        _tryStartCase(target, session, hasV1BasicCatalog, now, reply);
      case _CommandKind.next:
        if (!hasV1BasicCatalog) {
          reply.add(const VerifierWirePart.text(_missingCapabilitiesMessage));
          return;
        }
        _settlePendingBeforeAdvance(session, now);
        if (session.autoQueue.isNotEmpty) {
          _drainAutoQueue(session, now, reply);
          return;
        }
        final VerifierCase? nextCase = _selectedCases
            .where((c) => !c.isSkipped && !_outcomes.containsKey(c.name))
            .firstOrNull;
        if (nextCase == null) {
          reply.add(
            VerifierWirePart.text(
              'No unrun selected cases remain. ${_formatShortStatus()}',
            ),
          );
          return;
        }
        _startCase(nextCase, session, now, reply);
    }
  }

  void _tryStartCase(
    VerifierCase target,
    _SessionState session,
    bool hasV1BasicCatalog,
    DateTime now,
    List<VerifierWirePart> reply,
  ) {
    if (!hasV1BasicCatalog) {
      reply.add(const VerifierWirePart.text(_missingCapabilitiesMessage));
      return;
    }
    if (!_selectedNames.contains(target.name)) {
      reply.add(
        VerifierWirePart.text(
          'Case "${target.name}" is excluded by the active --mode/--scenario '
          'filter.',
        ),
      );
      return;
    }
    if (target.isSkipped) {
      reply.add(
        VerifierWirePart.text(
          'Case "${target.name}" is skipped: ${target.skipReason}',
        ),
      );
      return;
    }
    _settlePendingBeforeAdvance(session, now);
    session.autoQueue.clear();
    _startCase(target, session, now, reply);
  }

  void _maybeDrainAutoQueue(
    _SessionState session, {
    required bool hasV1BasicCatalog,
    required DateTime now,
    required List<VerifierWirePart> reply,
  }) {
    if (session.autoQueue.isEmpty) return;
    if (!hasV1BasicCatalog) {
      reply.add(
        const VerifierWirePart.text(
          'Paused run auto: $_missingCapabilitiesMessage '
          'Send "next" with v1.0 capabilities to continue.',
        ),
      );
      return;
    }
    _drainAutoQueue(session, now, reply);
  }

  void _drainAutoQueue(
    _SessionState session,
    DateTime now,
    List<VerifierWirePart> reply,
  ) {
    while (session.pending == null && session.autoQueue.isNotEmpty) {
      final VerifierCase next = session.autoQueue.removeFirst();
      _startCase(next, session, now, reply);
    }
  }

  void _startCase(
    VerifierCase verifierCase,
    _SessionState session,
    DateTime now,
    List<VerifierWirePart> reply,
  ) {
    _emitSurfaceCleanup(session, reply);
    session.lastCompletedCaseName = null;
    session.lastCompletedAt = null;
    _outcomes[verifierCase.name] = VerifierCaseResult(
      name: verifierCase.name,
      suite: verifierCase.suite,
      mode: verifierCase.mode,
      strictMode: verifierCase.strictMode,
      status: VerifierCaseStatus.pending,
    );

    if (verifierCase.kind == VerifierCaseKind.errorProbe) {
      reply.add(VerifierWirePart.a2ui(verifierCase.probePayload));
      session.liveSurfaces.addAll(verifierCase.probeCleanupSurfaceIds);
      session.pending = _PendingExpectation(
        verifierCase: verifierCase,
        turnIndex: 0,
        startedAt: now,
        turnSentAt: now,
      );
      return;
    }

    final VerifierTurn turn0 = verifierCase.turns.first;
    _emitScenarioTurn(session, turn0, reply);
    if (turn0.expectsInbound) {
      session.pending = _PendingExpectation(
        verifierCase: verifierCase,
        turnIndex: 0,
        startedAt: now,
        turnSentAt: now,
      );
      return;
    }
    _completeCase(
      session: session,
      pending: _PendingExpectation(
        verifierCase: verifierCase,
        turnIndex: 0,
        startedAt: now,
        turnSentAt: now,
      ),
      status: VerifierCaseStatus.passed,
      now: now,
    );
  }

  void _emitSurfaceCleanup(
    _SessionState session,
    List<VerifierWirePart> reply,
  ) {
    if (session.liveSurfaces.isEmpty) return;
    final deletions = <Map<String, Object?>>[
      for (final String id in session.liveSurfaces)
        <String, Object?>{
          'version': verifierProtocolVersion,
          'deleteSurface': <String, Object?>{'surfaceId': id},
        },
    ];
    reply.add(VerifierWirePart.a2ui(deletions));
    session.liveSurfaces.clear();
  }

  void _emitScenarioTurn(
    _SessionState session,
    VerifierTurn turn,
    List<VerifierWirePart> reply,
  ) {
    for (final VerifierWirePart part in turn.expectWire) {
      reply.add(part);
      final List<Map<String, Object?>>? messages = part.a2uiMessages;
      if (messages == null) continue;
      for (final Map<String, Object?> msg in messages) {
        if (msg['createSurface'] case {'surfaceId': final String id}) {
          session.liveSurfaces.add(id);
        } else if (msg['deleteSurface'] case {'surfaceId': final String id}) {
          session.liveSurfaces.remove(id);
        }
      }
    }
    if (turn.uiOps.isNotEmpty) {
      final String steps = turn.uiOps
          .map((o) => o.describeForUser())
          .join(', ');
      reply.add(VerifierWirePart.text('Next: $steps.'));
    }
  }

  void _settlePendingBeforeAdvance(_SessionState session, DateTime now) {
    final _PendingExpectation? pending = session.pending;
    if (pending == null) return;
    final reason = pending.verifierCase.mode == VerifierMode.auto
        ? 'no expected outbound envelope received before advancing'
        : 'interrupted before completion';
    pending.failures.add(reason);
    _recordOutcome(
      pending.verifierCase,
      status: VerifierCaseStatus.failed,
      durationMs: now.difference(pending.startedAt).inMilliseconds,
      failures: pending.failures,
    );
    session.pending = null;
  }

  void _expirePending(DateTime now) {
    for (final _SessionState session in _sessions.values) {
      final _PendingExpectation? pending = session.pending;
      if (pending == null) continue;
      if (pending.verifierCase.mode != VerifierMode.auto) continue;
      if (now.difference(pending.turnSentAt) < _probeTimeout) continue;
      pending.failures.add(
        'timed out after ${_probeTimeout.inMilliseconds}ms waiting for '
        'expected outbound envelope(s)',
      );
      _recordOutcome(
        pending.verifierCase,
        status: VerifierCaseStatus.failed,
        durationMs: now.difference(pending.startedAt).inMilliseconds,
        failures: pending.failures,
      );
      session.pending = null;
    }
  }

  _ParsedCommand? _parseCommand(String normalizedText) {
    final String lower = normalizedText.toLowerCase();
    if (lower == 'list' || lower == 'help') {
      return const _ParsedCommand(_CommandKind.list);
    }
    if (lower == 'status') {
      return const _ParsedCommand(_CommandKind.status);
    }
    if (lower == 'next') {
      return const _ParsedCommand(_CommandKind.next);
    }
    if (lower == 'run auto') {
      return const _ParsedCommand(_CommandKind.runAuto);
    }
    if (lower.startsWith('run ')) {
      final String name = normalizedText.substring(4).trim();
      if (name.isNotEmpty) {
        return _ParsedCommand(_CommandKind.runNamed, name);
      }
    }
    if (_byOpenerText.containsKey(normalizedText)) {
      return _ParsedCommand(_CommandKind.opener, normalizedText);
    }
    return null;
  }

  int _compareAutoOrder(VerifierCase a, VerifierCase b) {
    final int kindCmp = a.kind.index.compareTo(b.kind.index);
    if (kindCmp != 0) return kindCmp;
    return _selectedCases.indexOf(a).compareTo(_selectedCases.indexOf(b));
  }

  String _formatChecklist() {
    final buffer = StringBuffer('Selected cases:\n');
    for (final VerifierCase c in _selectedCases) {
      final VerifierCaseStatus status =
          _outcomes[c.name]?.status ?? VerifierCaseStatus.unrun;
      buffer.writeln('- [${status.name}] ${c.name} (${c.mode.name})');
    }
    buffer.write('Commands: "run auto", "run <name>", "next", "status".');
    return buffer.toString();
  }

  String _formatShortStatus() {
    final VerifierSummary s = _buildReport().summary;
    return 'Status: ${s.passed} passed, ${s.failed} failed, '
        '${s.skipped} skipped, ${s.pending} pending, ${s.unrun} unrun.';
  }

  List<HandshakeCheckResult> _buildHandshakeResults() {
    final HandshakeCheckStatus capStatus;
    final capDetails = <String>[..._capabilitiesFailures];
    if (_capabilitiesFailures.isNotEmpty) {
      capStatus = HandshakeCheckStatus.failed;
    } else if (_capabilitiesSeenV1WithBasic) {
      capStatus = HandshakeCheckStatus.passed;
    } else if (_finalized && _messageCount > 0) {
      capStatus = HandshakeCheckStatus.failed;
      capDetails.add(
        'No inbound message advertised valid a2uiRendererCapabilities["1.0"] '
        'including $a2uiV1BasicCatalogId.',
      );
    } else {
      capStatus = HandshakeCheckStatus.unrun;
    }

    return <HandshakeCheckResult>[
      HandshakeCheckResult(
        id: 'handshake.capabilities_valid',
        status: capStatus,
        details: capDetails,
      ),
      HandshakeCheckResult(
        id: 'handshake.no_unsolicited_inline_catalogs',
        status: _statusFrom(_inlineCatalogChecked, _inlineCatalogFailures),
        details: List<String>.unmodifiable(_inlineCatalogFailures),
      ),
      HandshakeCheckResult(
        id: 'handshake.inbound_mime_type',
        status: _statusFrom(_mimeChecked, _mimeFailures),
        details: List<String>.unmodifiable(_mimeFailures),
      ),
      HandshakeCheckResult(
        id: 'handshake.inbound_envelope_schema',
        status: _statusFrom(_schemaChecked, _schemaFailures),
        details: List<String>.unmodifiable(_schemaFailures),
      ),
    ];
  }

  HandshakeCheckStatus _statusFrom(bool checked, Iterable<String> failures) {
    if (failures.isNotEmpty) return HandshakeCheckStatus.failed;
    return checked ? HandshakeCheckStatus.passed : HandshakeCheckStatus.unrun;
  }

  VerifierReport _buildReport() {
    final caseResults = <VerifierCaseResult>[
      for (final VerifierCase c in _selectedCases)
        _outcomes[c.name] ??
            VerifierCaseResult(
              name: c.name,
              suite: c.suite,
              mode: c.mode,
              strictMode: c.strictMode,
              status: VerifierCaseStatus.unrun,
            ),
    ];
    final List<HandshakeCheckResult> handshake = _buildHandshakeResults();

    var passed = 0;
    var failed = 0;
    var skipped = 0;
    var pending = 0;
    var unrun = 0;
    for (final r in caseResults) {
      switch (r.status) {
        case VerifierCaseStatus.passed:
          passed++;
        case VerifierCaseStatus.failed:
          failed++;
        case VerifierCaseStatus.skipped:
          skipped++;
        case VerifierCaseStatus.pending:
          pending++;
        case VerifierCaseStatus.unrun:
          unrun++;
      }
    }

    var hsPassed = 0;
    var hsFailed = 0;
    var hsUnrun = 0;
    for (final h in handshake) {
      switch (h.status) {
        case HandshakeCheckStatus.passed:
          hsPassed++;
        case HandshakeCheckStatus.failed:
          hsFailed++;
        case HandshakeCheckStatus.unrun:
          hsUnrun++;
      }
    }

    return VerifierReport(
      verifierVersion: _verifierVersion,
      protocolVersion: verifierProtocolVersion,
      observedDataPartEncodings: _observedEncodings.toList(),
      warnings: _warnings.toList(),
      summary: VerifierSummary(
        passed: passed,
        failed: failed,
        skipped: skipped,
        pending: pending,
        unrun: unrun,
        handshakePassed: hsPassed,
        handshakeFailed: hsFailed,
        handshakeUnrun: hsUnrun,
      ),
      handshake: handshake,
      cases: caseResults,
      unexpectedEnvelopes: List<UnexpectedEnvelopeRecord>.unmodifiable(
        _unexpectedEnvelopes,
      ),
    );
  }

  void _log(String line) => _onLog?.call(line);

  static const String _missingCapabilitiesMessage =
      'No A2UI v1.0 basic-catalog capabilities advertised on this turn. '
      'Attach message.metadata["a2uiRendererCapabilities"]["1.0"] including '
      '"$a2uiV1BasicCatalogId" to run a case.';
}

enum _CommandKind { list, status, runAuto, runNamed, opener, next }

final class _ParsedCommand {
  final _CommandKind kind;
  final String? argument;

  const _ParsedCommand(this.kind, [this.argument]);
}
