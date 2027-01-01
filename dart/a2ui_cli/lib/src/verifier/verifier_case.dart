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

/// Canonical v1.0 protocol constants shared across the client verifier.
const String verifierProtocolVersion = '1.0';

/// A2A extension URI for A2UI v1.0.
const String a2uiV1ExtensionUri = 'https://a2ui.org/a2a-extension/a2ui/v1.0';

/// Canonical catalog identifier for the A2UI v1.0 basic catalog.
const String a2uiV1BasicCatalogId =
    'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/// MIME type for A2UI payloads carried in A2A `DataPart.metadata`.
const String a2uiMimeType = 'application/a2ui+json';

/// Interaction mode of a verifier case.
enum VerifierMode {
  /// Completes without typing or clicking inside the client UI.
  auto,

  /// Requires user input or gesture operations to emit outbound actions.
  interactive,
}

/// Source format category of a loaded verifier case.
enum VerifierCaseKind {
  /// Multi-turn `e2e_scenario` loaded from `conformance/e2e/`.
  e2eScenario('e2e_scenario'),

  /// Single-payload `validate` error probe loaded from `error_responses.yaml`.
  errorProbe('error_probe');

  /// Wire/JSON identifier used in `GET /verify/scenarios`.
  final String jsonValue;

  const VerifierCaseKind(this.jsonValue);
}

/// Execution outcome of a single verifier case.
enum VerifierCaseStatus {
  passed,
  failed,
  skipped,
  pending,
  unrun;

  /// Whether this status is recorded in an executed-case manifest JSONL file.
  bool get isManifestRecordable =>
      this == passed || this == failed || this == skipped;
}

/// Outcome of a built-in protocol handshake or schema check.
enum HandshakeCheckStatus { passed, failed, unrun }

/// One part of a scripted turn's wire reply (`text` or `a2ui` messages).
final class VerifierWirePart {
  /// Plain-text reply segment, or `null` when this part carries A2UI messages.
  final String? text;

  /// Raw A2UI agent-to-renderer JSON envelopes, or `null` for text parts.
  final List<Map<String, Object?>>? a2uiMessages;

  /// Creates a plain-text wire part.
  const VerifierWirePart.text(String this.text) : a2uiMessages = null;

  /// Creates an A2UI wire part carrying raw [a2uiMessages].
  const VerifierWirePart.a2ui(List<Map<String, Object?>> this.a2uiMessages)
    : text = null;
}

/// One simulated or guided user interaction from an `e2e_scenario` turn.
final class VerifierUiOp {
  /// Operation name (`user_input` or `user_gesture`).
  final String op;

  /// Target surface identifier.
  final String surfaceId;

  /// Target component identifier.
  final String targetNode;

  /// Text value to enter for `user_input` operations.
  final String? inputValue;

  /// Creates a [VerifierUiOp].
  const VerifierUiOp({
    required this.op,
    required this.surfaceId,
    required this.targetNode,
    this.inputValue,
  });

  /// Formats a concise instruction phrase for interactive runs.
  String describeForUser() {
    if (op == 'user_input') {
      return 'enter "${inputValue ?? ''}" in "$targetNode"';
    }
    if (op == 'user_gesture') {
      return 'activate "$targetNode"';
    }
    return '$op on "$targetNode"';
  }
}

/// One turn of a multi-turn `e2e_scenario`.
final class VerifierTurn {
  /// Zero-based turn index.
  final int index;

  /// Opening user text that triggers this turn, or `null` when triggered by an
  /// inbound renderer envelope from the previous turn.
  final String? userText;

  /// Raw wire parts emitted for this turn.
  final List<VerifierWirePart> expectWire;

  /// User interactions expected after this turn renders.
  final List<VerifierUiOp> uiOps;

  /// Expected renderer-to-agent envelopes in order, allowing `$match` wildcards.
  final List<Map<String, Object?>> expectOutbound;

  /// Expected `a2uiRendererDataModel.surfaces` snapshot when `sendDataModel`
  /// is enabled, or `null` when not asserted.
  final Map<String, Object?>? expectDataModel;

  /// Creates a [VerifierTurn].
  const VerifierTurn({
    required this.index,
    required this.userText,
    required this.expectWire,
    required this.uiOps,
    required this.expectOutbound,
    this.expectDataModel,
  });

  /// Whether this turn waits for inbound envelopes before advancing.
  bool get expectsInbound => expectOutbound.isNotEmpty;
}

/// Expected outbound `error` envelope from `expectError.rendererError`.
final class VerifierErrorExpectation {
  /// Expected top-level `version` string, if asserted.
  final String? version;

  /// Expected `error.code`.
  final String? code;

  /// Expected `error.surfaceId` (only asserted when [hasSurfaceId] is `true`).
  final String? surfaceId;

  /// Whether `surfaceId` was explicitly specified in `rendererError.error`.
  final bool hasSurfaceId;

  /// Expected `error.functionCallId` (only asserted when [hasFunctionCallId]).
  final String? functionCallId;

  /// Whether `functionCallId` was explicitly specified in `rendererError.error`.
  final bool hasFunctionCallId;

  /// Expected `error.path` (only asserted when [hasPath] is `true`).
  final String? path;

  /// Whether `path` was explicitly specified in `rendererError.error`.
  final bool hasPath;

  /// Expected case-insensitive substring in `error.message`, if asserted.
  final String? message;

  /// Creates a [VerifierErrorExpectation].
  const VerifierErrorExpectation({
    this.version,
    this.code,
    this.surfaceId,
    this.hasSurfaceId = false,
    this.functionCallId,
    this.hasFunctionCallId = false,
    this.path,
    this.hasPath = false,
    this.message,
  });
}

/// A single conformance scenario or error probe loaded by the verifier.
final class VerifierCase {
  /// Case identifier from the conformance YAML `name` field.
  final String name;

  /// Forward-slash path relative to `conformance/` (or `--suite`).
  final String suite;

  /// Whether this case came from an `e2e_scenario` or an `error_responses` probe.
  final VerifierCaseKind kind;

  /// Whether the case runs automatically or requires user interaction.
  final VerifierMode mode;

  /// Human-readable description from the YAML file.
  final String description;

  /// Whether the case explicitly set `strictMode: true`.
  final bool strictMode;

  /// Non-null when this case is excluded by design in v1.
  final String? skipReason;

  /// Scripted turns for [VerifierCaseKind.e2eScenario].
  final List<VerifierTurn> turns;

  /// Raw agent-to-renderer payload for [VerifierCaseKind.errorProbe].
  final List<Map<String, Object?>> probePayload;

  /// Expected outbound error for [VerifierCaseKind.errorProbe].
  final VerifierErrorExpectation? errorExpectation;

  /// Surface IDs expected to remain live after sending [probePayload] so a
  /// later case on the same session can delete them first.
  final List<String> probeCleanupSurfaceIds;

  /// Creates a [VerifierCase].
  const VerifierCase({
    required this.name,
    required this.suite,
    required this.kind,
    required this.mode,
    required this.description,
    this.strictMode = false,
    this.skipReason,
    this.turns = const <VerifierTurn>[],
    this.probePayload = const <Map<String, Object?>>[],
    this.errorExpectation,
    this.probeCleanupSurfaceIds = const <String>[],
  });

  /// Whether this case can be executed in v1.
  bool get isSkipped => skipReason != null;

  /// Turn-0 opening text for `e2e_scenario` cases, or `null` otherwise.
  String? get openingText => turns.isEmpty ? null : turns.first.userText;

  /// Serializes summary metadata for `GET /verify/scenarios`.
  Map<String, Object?> toMetadataJson({required bool selected}) =>
      <String, Object?>{
        'name': name,
        'suite': suite,
        'kind': kind.jsonValue,
        'mode': mode.name,
        'description': description,
        'openingText': openingText,
        'strictMode': strictMode,
        'selected': selected,
        'skipReason': skipReason,
      };
}

/// Raw JSON Schema and conformance YAML documents consumed by the verifier.
final class VerifierBundle {
  /// JSON Schema texts keyed by filename (for example `renderer_to_agent.json`).
  final Map<String, String> schemas;

  /// Conformance YAML texts keyed by forward-slash path relative to
  /// `conformance/`.
  final Map<String, String> suites;

  /// Creates a [VerifierBundle].
  const VerifierBundle({required this.schemas, required this.suites});
}

/// Result of one built-in handshake or schema check.
final class HandshakeCheckResult {
  /// Stable check identifier (for example `handshake.capabilities_valid`).
  final String id;

  /// Current status of the check.
  final HandshakeCheckStatus status;

  /// Failure details when [status] is [HandshakeCheckStatus.failed].
  final List<String> details;

  /// Creates a [HandshakeCheckResult].
  const HandshakeCheckResult({
    required this.id,
    required this.status,
    required this.details,
  });

  /// Serializes this check result to JSON.
  Map<String, Object?> toJson() => <String, Object?>{
    'id': id,
    'status': status.name,
    'details': details,
  };
}

/// Result of one conformance case in a verifier report.
final class VerifierCaseResult {
  /// Case name.
  final String name;

  /// Forward-slash suite path relative to `conformance/`.
  final String suite;

  /// Interaction mode.
  final VerifierMode mode;

  /// Whether the case declared `strictMode: true`.
  final bool strictMode;

  /// Final or current status.
  final VerifierCaseStatus status;

  /// Elapsed duration in milliseconds when the case ran.
  final int? durationMs;

  /// Skip explanation when [status] is [VerifierCaseStatus.skipped].
  final String? reason;

  /// Diagnostic failure messages when [status] is [VerifierCaseStatus.failed].
  final List<String> failures;

  /// Creates a [VerifierCaseResult].
  const VerifierCaseResult({
    required this.name,
    required this.suite,
    required this.mode,
    required this.strictMode,
    required this.status,
    this.durationMs,
    this.reason,
    this.failures = const <String>[],
  });

  /// Serializes this case result to JSON.
  Map<String, Object?> toJson() => <String, Object?>{
    'name': name,
    'suite': suite,
    'mode': mode.name,
    'strictMode': strictMode,
    'status': status.name,
    'durationMs': ?durationMs,
    'reason': ?reason,
    'failures': failures,
  };
}

/// Record of an inbound A2UI envelope received when no turn expected one.
final class UnexpectedEnvelopeRecord {
  /// Session `contextId` on which the envelope arrived.
  final String contextId;

  /// Raw decoded envelope object.
  final Object? envelope;

  /// Diagnostic reason.
  final String reason;

  /// Creates an [UnexpectedEnvelopeRecord].
  const UnexpectedEnvelopeRecord({
    required this.contextId,
    required this.envelope,
    required this.reason,
  });

  /// Serializes this record to JSON.
  Map<String, Object?> toJson() => <String, Object?>{
    'contextId': contextId,
    'envelope': envelope,
    'reason': reason,
  };
}

/// Aggregate counters for a [VerifierReport].
final class VerifierSummary {
  final int passed;
  final int failed;
  final int skipped;
  final int pending;
  final int unrun;
  final int handshakePassed;
  final int handshakeFailed;
  final int handshakeUnrun;

  /// Creates a [VerifierSummary].
  const VerifierSummary({
    required this.passed,
    required this.failed,
    required this.skipped,
    required this.pending,
    required this.unrun,
    required this.handshakePassed,
    required this.handshakeFailed,
    required this.handshakeUnrun,
  });

  /// Serializes counters to JSON.
  Map<String, Object?> toJson() => <String, Object?>{
    'passed': passed,
    'failed': failed,
    'skipped': skipped,
    'pending': pending,
    'unrun': unrun,
    'handshakePassed': handshakePassed,
    'handshakeFailed': handshakeFailed,
    'handshakeUnrun': handshakeUnrun,
  };
}

/// Snapshot of a verification run returned by `GET /verify/report` and
/// `--report-json`.
final class VerifierReport {
  /// CLI version string.
  final String verifierVersion;

  /// Target A2UI protocol version.
  final String protocolVersion;

  /// Distinct inbound `DataPart.data` shapes seen (`object` and/or `array`).
  final List<String> observedDataPartEncodings;

  /// Non-fatal informational warnings observed during the run.
  final List<String> warnings;

  /// Aggregate counts across selected cases and handshake checks.
  final VerifierSummary summary;

  /// Built-in handshake check results.
  final List<HandshakeCheckResult> handshake;

  /// Per-case outcomes across selected cases (including skipped cases).
  final List<VerifierCaseResult> cases;

  /// Inbound A2UI envelopes received without a matching pending expectation.
  final List<UnexpectedEnvelopeRecord> unexpectedEnvelopes;

  /// Creates a [VerifierReport].
  const VerifierReport({
    required this.verifierVersion,
    required this.protocolVersion,
    required this.observedDataPartEncodings,
    required this.warnings,
    required this.summary,
    required this.handshake,
    required this.cases,
    required this.unexpectedEnvelopes,
  });

  /// Whether every runnable selected case and handshake check passed with no
  /// unexpected envelopes.
  bool get allPassed =>
      summary.failed == 0 &&
      summary.pending == 0 &&
      summary.unrun == 0 &&
      summary.handshakeFailed == 0 &&
      summary.handshakeUnrun == 0 &&
      unexpectedEnvelopes.isEmpty;

  /// Serializes this report to JSON.
  Map<String, Object?> toJson() => <String, Object?>{
    'verifierVersion': verifierVersion,
    'protocolVersion': protocolVersion,
    'observedDataPartEncodings': observedDataPartEncodings,
    'warnings': warnings,
    'summary': summary.toJson(),
    'handshake': <Map<String, Object?>>[
      for (final HandshakeCheckResult item in handshake) item.toJson(),
    ],
    'cases': <Map<String, Object?>>[
      for (final VerifierCaseResult item in cases) item.toJson(),
    ],
    'unexpectedEnvelopes': <Map<String, Object?>>[
      for (final UnexpectedEnvelopeRecord item in unexpectedEnvelopes)
        item.toJson(),
    ],
  };
}
