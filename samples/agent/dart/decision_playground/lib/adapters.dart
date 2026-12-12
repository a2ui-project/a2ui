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

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:http/http.dart' as http;

/// Wire format spoken by [JevDecisionAdapter] and [GeminiDecisionAdapter].
enum DecisionWireFormat {
  /// Native Jev batch JSON (`shared_context`, `questions`).
  native('jev'),

  /// SystemOne `/v1/systemone` wire format (`model`, `state`, `questions`).
  systemOne('systemone'),

  /// Google Gemini `/v1beta/decisions` wire format (`model`, `input`,
  /// `questions`).
  geminiDecisions('gemini_decisions');

  const DecisionWireFormat(this.wireValue);

  final String wireValue;
}

/// Default Gemini `/v1beta/decisions` endpoint URL.
const String defaultGeminiDecisionsUrl =
    'https://generativelanguage.googleapis.com/v1beta/decisions';

/// Default Gemini decision model identifier.
const String defaultGeminiDecisionModel = 'gemini-decision-2.5-flash-lite';

/// Default HTTP timeout in seconds for decision adapters.
const double defaultAdapterTimeoutSeconds = 30.0;

const List<String> _stepZeroLabels = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
];

const List<String> _factualTextOnlyCues = [
  'capital of',
  'what is 2',
  'who wrote',
  'define ',
];

const List<String> _vagueComplaintCues = [
  'broken',
  'bad',
  'sucks',
  "doesn't work",
  'fix it',
];

final RegExp _camelBoundaryRe = RegExp(r'(?<=[a-z0-9])(?=[A-Z])');

final RegExp _urlInTextRe = RegExp(r'''https?://[^\s'"<>]+''');

/// Maximum number of concurrent requests [StepZeroLogprobAdapter] issues for
/// one batch.
const int stepZeroMaxConcurrency = 16;

/// Returns [url] with userinfo, query parameters, and fragment removed,
/// keeping only the scheme, host, port, and path.
String sanitizeEndpointUrl(String url) {
  final Uri? uri = Uri.tryParse(url);
  if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
    return url.split('?').first.split('#').first;
  }
  return Uri(
    scheme: uri.scheme,
    host: uri.host,
    port: uri.hasPort ? uri.port : null,
    path: uri.path,
  ).toString();
}

String _sanitizeUrlsInText(String text) => text.replaceAllMapped(
  _urlInTextRe,
  (Match m) => sanitizeEndpointUrl(m[0]!),
);

/// Result of one [PlaygroundBackend.callWithMetadata] invocation.
final class BackendCallResult {
  const BackendCallResult({required this.answers, this.serverLatencyMs});

  final List<DecisionAnswer> answers;
  final double? serverLatencyMs;
}

/// Common interface implemented by all playground decision backends.
abstract interface class PlaygroundBackend {
  /// Short backend kind (`mock`, `gemini`, `jev`, `step0`).
  String get backendKind;

  /// Model identifier reported in traces.
  String get modelId;

  /// Remote endpoint URL, or `null` for in-process backends.
  String? get endpointUrl;

  /// Evaluates [batch] and returns one [DecisionAnswer] per question together
  /// with optional server-reported latency in milliseconds.
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch);

  /// Evaluates [batch] and returns one [DecisionAnswer] per question.
  Future<List<DecisionAnswer>> call(DecisionBatch batch);

  /// Releases any owned HTTP client resources.
  void close();
}

/// One captured [DecisionBatch] invocation recorded by [RecordingBackend].
final class RecordedBatchCall {
  const RecordedBatchCall({
    required this.batch,
    required this.answers,
    required this.latencyMs,
  });

  final DecisionBatch batch;
  final List<DecisionAnswer> answers;
  final double latencyMs;
}

/// Per-turn callable [PlaygroundBackend] proxy that records batches, answers,
/// and latencies for inspector trace assembly without mutating shared state.
class RecordingBackend implements PlaygroundBackend {
  RecordingBackend(this._inner);

  final PlaygroundBackend _inner;
  final List<RecordedBatchCall> _calls = [];

  /// Unmodifiable view of batch calls recorded by this proxy.
  List<RecordedBatchCall> get calls => List.unmodifiable(_calls);

  @override
  String get backendKind => _inner.backendKind;

  @override
  String get modelId => _inner.modelId;

  @override
  String? get endpointUrl => _inner.endpointUrl;

  @override
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch) async {
    final stopwatch = Stopwatch()..start();
    final BackendCallResult result = await _inner.callWithMetadata(batch);
    stopwatch.stop();
    final double latencyMs =
        result.serverLatencyMs ?? (stopwatch.elapsedMicroseconds / 1000.0);
    _calls.add(
      RecordedBatchCall(
        batch: batch,
        answers: result.answers,
        latencyMs: latencyMs,
      ),
    );
    return result;
  }

  @override
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async =>
      (await callWithMetadata(batch)).answers;

  /// Does nothing: the wrapped backend is shared across turns and owned by
  /// the caller that created this proxy.
  @override
  void close() {}
}

Uri _validateEndpointUri(String rawUrl, String adapterName) {
  final String trimmed = rawUrl.trim();
  final Uri? uri = Uri.tryParse(trimmed);
  if (uri == null ||
      (uri.scheme != 'http' && uri.scheme != 'https') ||
      uri.host.isEmpty) {
    throw ArgumentError.value(
      rawUrl,
      'endpointUrl',
      '$adapterName requires an http or https URL with a non-empty host.',
    );
  }
  return uri;
}

void _validateTimeoutSeconds(double timeoutSeconds) {
  if (!timeoutSeconds.isFinite || timeoutSeconds <= 0.0) {
    throw ArgumentError.value(
      timeoutSeconds,
      'timeoutSeconds',
      'Must be a finite positive number.',
    );
  }
}

double _safeNonnegDouble(Object? value) {
  if (value is num) {
    final double d = value.toDouble();
    return d.isFinite && d > 0.0 ? d : 0.0;
  }
  return 0.0;
}

double? _safeOptionalDouble(Object? value) {
  if (value is num) {
    final double d = value.toDouble();
    return d.isFinite ? d : null;
  }
  return null;
}

/// Posts [payload] as JSON to [uri] and decodes the JSON object response,
/// wrapping transport, HTTP status, and decoding failures in
/// [DecisionModelError]. [label] prefixes every error message.
Future<Map<String, Object?>> _postDecisionJson(
  http.Client client,
  Uri uri, {
  required Map<String, String> headers,
  required Map<String, Object?> payload,
  required double timeoutSeconds,
  required String label,
}) async {
  final http.Response response;
  try {
    response = await client
        .post(uri, headers: headers, body: jsonEncode(payload))
        .timeout(Duration(microseconds: (timeoutSeconds * 1e6).round()));
  } on TimeoutException catch (e) {
    throw DecisionModelError(
      '$label timed out after ${timeoutSeconds}s.',
      errorCode: DecisionErrorCode.decisionTimeout,
      cause: e,
    );
  } catch (e) {
    throw DecisionModelError(
      '$label request failed: ${_sanitizeUrlsInText('$e')}',
      errorCode: DecisionErrorCode.decisionBackendError,
    );
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw DecisionModelError(
      '$label returned HTTP ${response.statusCode}.',
      errorCode: DecisionErrorCode.decisionBackendError,
    );
  }
  final Object? decoded;
  try {
    decoded = jsonDecode(response.body);
  } on FormatException catch (e) {
    throw DecisionModelError(
      '$label returned invalid JSON: $e',
      errorCode: DecisionErrorCode.decisionContractError,
      cause: e,
    );
  }
  if (decoded is! Map) {
    throw DecisionModelError(
      '$label returned non-object JSON.',
      errorCode: DecisionErrorCode.decisionContractError,
    );
  }
  return decoded.cast<String, Object?>();
}

/// Joins the non-empty [TextInputPart] texts of [batch] with newlines.
String _inputPartsText(DecisionBatch batch) => [
  for (final InputPart part in batch.inputParts)
    if (part is TextInputPart && part.text.isNotEmpty) part.text,
].join('\n');

/// Appends [extra] to [base] on a new line, ignoring empty parts.
String _appendText(String base, String extra) =>
    extra.isEmpty ? base : '$base\n$extra'.trim();

String _mediaResolutionWireValue(MediaResolution resolution) =>
    switch (resolution) {
      MediaResolution.low => 'low',
      MediaResolution.medium => 'medium',
      MediaResolution.high => 'high',
      MediaResolution.ultraHigh => 'ultra_high',
    };

/// Serializes [stateText] and the [InputPart]s of a `/v1beta/decisions` batch
/// as Interactions `Content` JSON parts.
List<Map<String, Object?>> _serializeGeminiInputParts(
  String stateText,
  List<InputPart> parts,
) => [
  if (stateText.isNotEmpty) {'type': 'text', 'text': stateText},
  for (final InputPart part in parts)
    switch (part) {
      TextInputPart(:final String text) => {'type': 'text', 'text': text},
      MediaInputPart() => {
        'type': part.modality.name,
        'mime_type': part.mimeType,
        if (part.uri != null) 'uri': part.uri else 'data': part.dataB64,
        if (part.resolution != null &&
            (part.modality == MediaModality.image ||
                part.modality == MediaModality.video))
          'resolution': _mediaResolutionWireValue(part.resolution!),
      },
    },
];

Map<String, double> _normalizeCandidateProbs(
  Map<String, Object?> rawProbs,
  List<String> candidates,
) {
  final probs = <String, double>{
    for (final String c in candidates) c: _safeNonnegDouble(rawProbs[c]),
  };
  final double total = probs.values.fold(0.0, (double s, double v) => s + v);
  if (total <= 0.0) {
    if (candidates.isEmpty) return probs;
    final double uniform = 1.0 / candidates.length;
    return {for (final String c in candidates) c: uniform};
  }
  return {
    for (final MapEntry<String, double> e in probs.entries)
      e.key: e.value / total,
  };
}

String _formatBatchState(DecisionBatch batch) {
  final sections = <String>[];
  if (batch.instructions != null && batch.instructions!.isNotEmpty) {
    sections.add('Instructions: ${batch.instructions}');
  }
  if (batch.conversation.isNotEmpty) {
    final String history = batch.conversation
        .map((ConversationTurn t) => '${t.role}: ${t.content}')
        .join('\n');
    sections.add('Conversation:\n$history');
  }
  if (batch.state != null && batch.state!.isNotEmpty) {
    sections.add(batch.state!);
  }
  if (batch.sharedContext.isNotEmpty) {
    final String ctx = batch.sharedContext.entries
        .map((MapEntry<String, Object?> e) => '${e.key}: ${e.value}')
        .join('. ');
    sections.add(ctx);
  }
  return sections.isEmpty ? '(no context)' : sections.join('\n\n');
}

Map<String, Object?> _serializeNativeQuestion(DecisionQuestion question) {
  final entry = <String, Object?>{
    'id': question.id,
    'kind': question.kind.wireValue,
    'task': question.task,
    'prompt': question.prompt,
    'candidates': question.candidates(),
  };
  if (question.options.isNotEmpty) entry['options'] = question.options;
  if (question.optionTexts.isNotEmpty) {
    entry['option_texts'] = question.optionTexts;
  }
  if (question.context.isNotEmpty) entry['context'] = question.context;
  if (question.kind == QuestionKind.choice) {
    entry['allow_none'] = question.allowNone;
  }
  return entry;
}

Map<String, String> _serializeSystemOneChoiceCriteria(
  DecisionQuestion question,
) {
  final descMap = <String, String>{};
  for (
    var i = 0;
    i < question.options.length && i < question.optionTexts.length;
    i++
  ) {
    if (question.optionTexts[i].isNotEmpty) {
      descMap[question.options[i]] = question.optionTexts[i];
    }
  }
  return {
    for (final String c in question.candidates())
      c:
          descMap[c] ??
          (c == 'none' ? 'None of the above' : 'Candidate option: $c'),
  };
}

List<String> _serializeSystemOneScoreCriteria(DecisionQuestion question) {
  final List<String> levels = question.options;
  final List<String> texts = question.optionTexts;
  if (texts.isEmpty || texts.length != levels.length) return [...levels];
  return [
    for (var i = 0; i < levels.length; i++)
      texts[i].isNotEmpty ? '${levels[i]}: ${texts[i]}' : levels[i],
  ];
}

Map<String, Object?> _serializeSystemOneQuestion(
  DecisionQuestion question, {
  required bool geminiDecisions,
}) {
  if (question.kind == QuestionKind.boolean) {
    final trueKey = geminiDecisions ? 'true_description' : 'true';
    final falseKey = geminiDecisions ? 'false_description' : 'false';
    final criteria = <String, String>{
      if (question.context['yes'] != null)
        trueKey: question.context['yes'].toString(),
      if (question.context['no'] != null)
        falseKey: question.context['no'].toString(),
    };
    return <String, Object?>{
      'type': 'noul',
      'instructions': question.prompt,
      if (criteria.isNotEmpty) 'criteria': criteria,
    };
  }
  if (question.kind == QuestionKind.score) {
    return <String, Object?>{
      'type': 'score',
      'instructions': question.prompt,
      'criteria': _serializeSystemOneScoreCriteria(question),
    };
  }
  return <String, Object?>{
    'type': 'choice',
    'instructions': question.prompt,
    'criteria': _serializeSystemOneChoiceCriteria(question),
  };
}

Map<String, Object?>? _extractNativeAnswerEntry(
  Object? rawAnswers,
  String questionId,
  int index,
) {
  if (rawAnswers is Map) {
    final Object? item = rawAnswers[questionId];
    return item is Map ? item.cast<String, Object?>() : null;
  }
  if (rawAnswers is! List) return null;
  for (final Object? elem in rawAnswers) {
    if (elem is Map) {
      final Object? id = elem['id'] ?? elem['question_id'];
      if (id == questionId) return elem.cast<String, Object?>();
    }
  }
  if (index < rawAnswers.length && rawAnswers[index] is Map) {
    final Map<String, Object?> indexed = (rawAnswers[index]! as Map)
        .cast<String, Object?>();
    final Object? id = indexed['id'] ?? indexed['question_id'];
    if (id == null || id == questionId) return indexed;
  }
  return null;
}

DecisionAnswer _parseNativeAnswer(
  DecisionQuestion question,
  Map<String, Object?> entry,
  Map<String, Object?> envelope,
  Calibration calibration,
) {
  final bool calibrated =
      (entry['calibrated'] as bool?) ??
      (envelope['calibrated'] as bool?) ??
      false;
  final double? margin = _safeOptionalDouble(
    entry['top_logit_margin'] ?? envelope['top_logit_margin'],
  );
  if (question.kind == QuestionKind.score) {
    final double? expected = _safeOptionalDouble(entry['expected']);
    final DecisionAnswer answer = _buildScoreAnswer(
      question,
      _mapScoreProbs(question, entry['probabilities']),
      expected,
      calibration,
      calibrated: calibrated,
      topLogitMargin: margin,
    );
    if (expected == null) return answer;
    return DecisionAnswer(
      questionId: question.id,
      distribution: answer.distribution,
      expected: expected,
    );
  }
  Map<String, Object?> rawProbs = const {};
  if (entry['probabilities'] is Map) {
    rawProbs = (entry['probabilities']! as Map).cast<String, Object?>();
  } else if (entry.containsKey('yes')) {
    final double pYes = _safeNonnegDouble(entry['yes']);
    rawProbs = {'yes': pYes, 'no': math.max(0.0, 1.0 - pYes)};
  }
  final Map<String, double> probs = _normalizeCandidateProbs(
    rawProbs,
    question.candidates(),
  );
  final Map<String, double> scaled = calibration.apply(probs);
  return answerFromDistribution(
    question,
    DecisionDistribution(
      scaled,
      calibrated: calibrated || calibration.temperature != 1.0,
      topLogitMargin: margin,
    ),
  );
}

/// Maps score-level probabilities keyed by level name, by stringified level
/// index, or listed in level order onto the levels of [question].
Map<String, Object?> _mapScoreProbs(DecisionQuestion question, Object? raw) {
  final List<String> levels = question.options;
  final mapped = <String, Object?>{};
  if (raw is Map) {
    for (var i = 0; i < levels.length; i++) {
      final String level = levels[i];
      if (raw.containsKey(level)) {
        mapped[level] = raw[level];
      } else if (raw.containsKey('$i')) {
        mapped[level] = raw['$i'];
      } else if (raw.containsKey(i)) {
        mapped[level] = raw[i];
      }
    }
  } else if (raw is List) {
    for (var i = 0; i < levels.length && i < raw.length; i++) {
      mapped[levels[i]] = raw[i];
    }
  }
  return mapped;
}

/// Spreads a scalar level-index [score] across the two adjacent levels in
/// [levels] so that the expected level index equals the clamped score.
Map<String, double> _scalarScoreDistribution(
  List<String> levels,
  double score,
) {
  final double clamped = score.clamp(0.0, (levels.length - 1).toDouble());
  final int lower = clamped.floor();
  final double fraction = clamped - lower;
  if (fraction == 0.0) return {levels[lower]: 1.0};
  return {levels[lower]: 1.0 - fraction, levels[lower + 1]: fraction};
}

/// Builds a score [DecisionAnswer] from level probabilities in [mapped],
/// falling back to a distribution derived from the scalar [score] when the
/// probabilities carry no mass.
DecisionAnswer _buildScoreAnswer(
  DecisionQuestion question,
  Map<String, Object?> mapped,
  double? score,
  Calibration calibration, {
  required bool calibrated,
  double? topLogitMargin,
}) {
  final double mass = mapped.values.fold(
    0.0,
    (double sum, Object? v) => sum + _safeNonnegDouble(v),
  );
  final Map<String, double> probs;
  if (mass <= 0.0 && score != null && question.options.isNotEmpty) {
    probs = _scalarScoreDistribution(question.options, score);
  } else {
    probs = calibration.apply(
      _normalizeCandidateProbs(mapped, question.options),
    );
  }
  return answerFromDistribution(
    question,
    DecisionDistribution(
      probs,
      calibrated: calibrated || calibration.temperature != 1.0,
      topLogitMargin: topLogitMargin,
    ),
  );
}

Map<String, double> _parseSystemOneBooleanProbs(Map<String, Object?> entry) {
  for (final key in const ['noul', 'probability', 'yes']) {
    if (entry.containsKey(key)) {
      final double pYes = math.min(1.0, _safeNonnegDouble(entry[key]));
      return {'yes': pYes, 'no': math.max(0.0, 1.0 - pYes)};
    }
  }
  if (entry['probabilities'] is Map) {
    return _normalizeCandidateProbs(
      (entry['probabilities']! as Map).cast<String, Object?>(),
      const ['yes', 'no'],
    );
  }
  return const {'yes': 0.5, 'no': 0.5};
}

DecisionAnswer _parseSystemOneAnswer(
  DecisionQuestion question,
  Map<String, Object?> entry,
  Calibration calibration,
) {
  if (question.kind == QuestionKind.score) {
    final Object? rawProbs =
        entry['probabilities'] ?? entry['scores'] ?? entry['choice'];
    return _buildScoreAnswer(
      question,
      _mapScoreProbs(question, rawProbs),
      _safeOptionalDouble(entry['score'] ?? entry['expected']),
      calibration,
      calibrated: false,
    );
  }
  final Map<String, double> rawProbs;
  if (question.kind == QuestionKind.boolean) {
    rawProbs = _parseSystemOneBooleanProbs(entry);
  } else {
    final Object? probsObj =
        entry['probabilities'] ?? entry['choice'] ?? entry['scores'];
    final Map<String, Object?> probsMap = probsObj is Map
        ? probsObj.cast<String, Object?>()
        : const {};
    rawProbs = _normalizeCandidateProbs(probsMap, question.candidates());
  }
  final Map<String, double> scaled = calibration.apply(rawProbs);
  return answerFromDistribution(
    question,
    DecisionDistribution(scaled, calibrated: calibration.temperature != 1.0),
  );
}

/// HTTP decision adapter supporting Jev native, SystemOne, and Gemini
/// `/v1beta/decisions` wire formats over `package:http`.
class JevDecisionAdapter implements PlaygroundBackend {
  JevDecisionAdapter(
    String endpointUrl, {
    required this.modelId,
    this.wireFormat = DecisionWireFormat.native,
    this.apiKey,
    this.bearerToken,
    this.timeoutSeconds = defaultAdapterTimeoutSeconds,
    Calibration? calibration,
    http.Client? client,
  }) : _endpointUri = _validateEndpointUri(endpointUrl, 'JevDecisionAdapter'),
       endpointUrl = sanitizeEndpointUrl(endpointUrl.trim()),
       calibration = calibration ?? Calibration(),
       _client = client ?? http.Client(),
       _ownsClient = client == null {
    _validateTimeoutSeconds(timeoutSeconds);
  }

  final Uri _endpointUri;

  /// Endpoint URL without userinfo, query parameters, or fragment, safe to
  /// show in traces and error messages.
  @override
  final String endpointUrl;

  @override
  final String modelId;

  /// Wire format used for serialization and response parsing.
  final DecisionWireFormat wireFormat;

  /// Optional Gemini API key (`x-goog-api-key`).
  final String? apiKey;

  /// Optional Bearer token (`Authorization: Bearer ...`).
  final String? bearerToken;

  /// Request timeout in seconds.
  final double timeoutSeconds;

  /// Temperature calibration applied to returned distributions.
  final Calibration calibration;

  final http.Client _client;
  final bool _ownsClient;

  @override
  String get backendKind => switch (wireFormat) {
    DecisionWireFormat.geminiDecisions => 'gemini',
    DecisionWireFormat.systemOne => 'systemone',
    DecisionWireFormat.native => 'jev',
  };

  /// Builds the JSON wire payload for [batch] in this adapter's [wireFormat].
  Map<String, Object?> buildWirePayload(DecisionBatch batch) {
    if (wireFormat == DecisionWireFormat.native) {
      return _buildNativePayload(batch);
    }
    final isGemini = wireFormat == DecisionWireFormat.geminiDecisions;
    final wireQuestions = <String, Object?>{};
    for (var i = 0; i < batch.questions.length; i++) {
      final DecisionQuestion q = batch.questions[i];
      if (q.kind == QuestionKind.choice && q.candidates().length < 2) continue;
      final String wireId = isGemini ? 'q_$i' : q.id;
      wireQuestions[wireId] = _serializeSystemOneQuestion(
        q,
        geminiDecisions: isGemini,
      );
    }
    return <String, Object?>{
      'model': modelId,
      isGemini ? 'input' : 'state': _buildSystemOneInput(batch, isGemini),
      'questions': wireQuestions,
    };
  }

  Map<String, Object?> _buildNativePayload(DecisionBatch batch) {
    final sharedContext = <String, Object?>{
      if (batch.state != null) 'state': batch.state else ...batch.sharedContext,
    };
    final String extraText = _inputPartsText(batch);
    if (extraText.isNotEmpty) {
      sharedContext['state'] = _appendText(
        (sharedContext['state'] ?? '').toString(),
        extraText,
      );
    }
    return <String, Object?>{
      'shared_context': sharedContext,
      'questions': [
        for (final DecisionQuestion q in batch.questions)
          _serializeNativeQuestion(q),
      ],
    };
  }

  /// Builds the `input` (Gemini) or `state` (SystemOne) payload value,
  /// folding [DecisionBatch.inputParts] into it.
  Object _buildSystemOneInput(DecisionBatch batch, bool isGemini) {
    final String stateText = _formatBatchState(batch);
    if (batch.inputParts.isEmpty) return stateText;
    if (!isGemini) return _appendText(stateText, _inputPartsText(batch));
    return _serializeGeminiInputParts(stateText, batch.inputParts);
  }

  void _checkMediaSupport(DecisionBatch batch) {
    if (wireFormat == DecisionWireFormat.geminiDecisions) return;
    if (batch.inputParts.any((InputPart p) => p is MediaInputPart)) {
      throw DecisionModelError(
        "Decision adapter '$backendKind' (model '$modelId') does not support "
        'MediaInputPart inputs.',
      );
    }
  }

  Map<String, String> _buildHeaders() => <String, String>{
    'content-type': 'application/json',
    if (apiKey != null && apiKey!.isNotEmpty) 'x-goog-api-key': apiKey!,
    if (bearerToken != null && bearerToken!.isNotEmpty)
      'authorization': 'Bearer $bearerToken',
  };

  Future<Map<String, Object?>> _postJson(Map<String, Object?> payload) =>
      _postDecisionJson(
        _client,
        _endpointUri,
        headers: _buildHeaders(),
        payload: payload,
        timeoutSeconds: timeoutSeconds,
        label: 'Decision backend $backendKind',
      );

  List<DecisionAnswer> _parseSystemOneResponses(
    DecisionBatch batch,
    Map<String, Object?> data,
  ) {
    final isGemini = wireFormat == DecisionWireFormat.geminiDecisions;
    final Map<String, Object?> answersMap = data['answers'] is Map
        ? (data['answers']! as Map).cast<String, Object?>()
        : const {};
    final results = <DecisionAnswer>[];
    for (var i = 0; i < batch.questions.length; i++) {
      final DecisionQuestion q = batch.questions[i];
      final List<String> cands = q.candidates();
      if (q.kind == QuestionKind.choice && cands.length < 2) {
        results.add(
          answerFromDistribution(
            q,
            DecisionDistribution(
              cands.isEmpty ? const <String, double>{} : {cands.first: 1.0},
            ),
          ),
        );
        continue;
      }
      final String wireId = isGemini ? 'q_$i' : q.id;
      final Object? rawEntry =
          answersMap[wireId] ??
          answersMap[q.id] ??
          (batch.questions.length == 1 ? answersMap['q'] : null);
      if (rawEntry is! Map) {
        throw DecisionModelError(
          "Decision backend omitted answer for '${q.id}'.",
          errorCode: DecisionErrorCode.decisionContractError,
        );
      }
      results.add(
        _parseSystemOneAnswer(q, rawEntry.cast<String, Object?>(), calibration),
      );
    }
    return results;
  }

  List<DecisionAnswer> _parseNativeResponses(
    DecisionBatch batch,
    Map<String, Object?> data,
  ) {
    final Object? rawAnswers = data['answers'] ?? data['questions'];
    final results = <DecisionAnswer>[];
    for (var i = 0; i < batch.questions.length; i++) {
      final DecisionQuestion q = batch.questions[i];
      final Map<String, Object?>? entry = _extractNativeAnswerEntry(
        rawAnswers,
        q.id,
        i,
      );
      if (entry == null) {
        throw DecisionModelError(
          "Decision backend omitted answer for '${q.id}'.",
          errorCode: DecisionErrorCode.decisionContractError,
        );
      }
      results.add(_parseNativeAnswer(q, entry, data, calibration));
    }
    return results;
  }

  @override
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch) async {
    if (batch.questions.isEmpty) {
      return const BackendCallResult(answers: []);
    }
    _checkMediaSupport(batch);
    final Map<String, Object?> payload = buildWirePayload(batch);
    if (wireFormat != DecisionWireFormat.native) {
      final wireQuestions = payload['questions']! as Map<Object?, Object?>;
      if (wireQuestions.isEmpty) {
        return BackendCallResult(
          answers: _parseSystemOneResponses(batch, const {}),
        );
      }
    }
    final Map<String, Object?> data = await _postJson(payload);
    final double? serverLatencyMs = _safeOptionalDouble(
      data['ms'] ?? data['model_ms'] ?? data['latency_ms'],
    );
    final List<DecisionAnswer> answers = wireFormat == DecisionWireFormat.native
        ? _parseNativeResponses(batch, data)
        : _parseSystemOneResponses(batch, data);
    return BackendCallResult(
      answers: answers,
      serverLatencyMs: serverLatencyMs,
    );
  }

  @override
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async =>
      (await callWithMetadata(batch)).answers;

  @override
  void close() {
    if (_ownsClient) _client.close();
  }
}

/// Callable [PlaygroundBackend] targeting Google Gemini `/v1beta/decisions`.
class GeminiDecisionAdapter extends JevDecisionAdapter {
  GeminiDecisionAdapter({
    String endpointUrl = defaultGeminiDecisionsUrl,
    super.modelId = defaultGeminiDecisionModel,
    super.apiKey,
    super.bearerToken,
    super.timeoutSeconds,
    super.calibration,
    super.client,
  }) : super(endpointUrl, wireFormat: DecisionWireFormat.geminiDecisions);
}

Map<String, double>? _extractChatTopLogprobs(Map<String, Object?> logprobs) {
  final Object? content = logprobs['content'];
  if (content is! List || content.isEmpty) return null;
  final Object? firstTok = content.first;
  if (firstTok is! Map || firstTok['top_logprobs'] is! List) return null;
  final result = <String, double>{};
  for (final Object? entry in firstTok['top_logprobs']! as List) {
    if (entry is Map && entry['token'] is String && entry['logprob'] is num) {
      final String token = (entry['token']! as String).trim().toUpperCase();
      final double logprob = (entry['logprob']! as num).toDouble();
      final double? existing = result[token];
      if (existing == null || logprob > existing) {
        result[token] = logprob;
      }
    }
  }
  return result;
}

Map<String, double>? _extractStepZeroTopLogprobs(Map<String, Object?> data) {
  final Object? choicesObj = data['choices'];
  if (choicesObj is! List || choicesObj.isEmpty || choicesObj.first is! Map) {
    return null;
  }
  final Map<String, Object?> firstChoice = (choicesObj.first! as Map)
      .cast<String, Object?>();
  final Object? logprobsObj = firstChoice['logprobs'];
  if (logprobsObj is! Map) return null;
  final Map<String, Object?> logprobs = logprobsObj.cast<String, Object?>();
  final Map<String, double>? chatProbs = _extractChatTopLogprobs(logprobs);
  if (chatProbs != null) return chatProbs;
  final Object? topList = logprobs['top_logprobs'];
  if (topList is! List || topList.isEmpty || topList.first is! Map) return null;
  final Map<String, Object?> firstMap = (topList.first! as Map)
      .cast<String, Object?>();
  final result = <String, double>{};
  for (final MapEntry<String, Object?> e in firstMap.entries) {
    if (e.value is num) {
      final String token = e.key.trim().toUpperCase();
      final double logprob = (e.value! as num).toDouble();
      final double? existing = result[token];
      if (existing == null || logprob > existing) {
        result[token] = logprob;
      }
    }
  }
  return result;
}

(Map<String, double>, double) _softmaxFromLogprobs(
  Map<String, double> matched,
  List<String> candidates,
  double temperature,
) {
  final double minLogprob = matched.values.reduce(math.min) - 10.0;
  final safeTemp = temperature > 0.0 ? temperature : 1.0;
  final logits = <String, double>{
    for (final String c in candidates) c: (matched[c] ?? minLogprob) / safeTemp,
  };
  final double maxLogit = logits.values.reduce(math.max);
  final exps = <String, double>{
    for (final MapEntry<String, double> e in logits.entries)
      e.key: math.exp(e.value - maxLogit),
  };
  final double total = exps.values.fold(0.0, (double s, double v) => s + v);
  final probs = <String, double>{
    for (final MapEntry<String, double> e in exps.entries)
      e.key: total > 0.0 ? e.value / total : 0.0,
  };
  final List<double> sortedLogits = logits.values.toList()
    ..sort((double a, double b) => b.compareTo(a));
  final double margin = sortedLogits.length >= 2
      ? sortedLogits[0] - sortedLogits[1]
      : 0.0;
  return (probs, margin);
}

/// OpenAI-compatible step-0 top-logprob decision adapter over `package:http`.
class StepZeroLogprobAdapter implements PlaygroundBackend {
  StepZeroLogprobAdapter(
    String endpointUrl, {
    required this.modelId,
    this.maxLogprobs = 20,
    this.bearerToken,
    this.timeoutSeconds = defaultAdapterTimeoutSeconds,
    Calibration? calibration,
    http.Client? client,
  }) : _endpointUri = _validateEndpointUri(
         endpointUrl,
         'StepZeroLogprobAdapter',
       ),
       endpointUrl = sanitizeEndpointUrl(endpointUrl.trim()),
       calibration = calibration ?? Calibration(),
       _client = client ?? http.Client(),
       _ownsClient = client == null {
    if (maxLogprobs < 1 || maxLogprobs > 20) {
      throw ArgumentError.value(
        maxLogprobs,
        'maxLogprobs',
        'Must be between 1 and 20 inclusive.',
      );
    }
    _validateTimeoutSeconds(timeoutSeconds);
  }

  final Uri _endpointUri;

  /// Endpoint URL without userinfo, query parameters, or fragment, safe to
  /// show in traces and error messages.
  @override
  final String endpointUrl;

  @override
  final String modelId;

  final int maxLogprobs;
  final String? bearerToken;
  final double timeoutSeconds;
  final Calibration calibration;

  final http.Client _client;
  final bool _ownsClient;

  @override
  String get backendKind => 'step0';

  bool get _isChatEndpoint => _endpointUri.path.contains('/chat/completions');

  /// Builds the single-token completion payload for [question].
  Map<String, Object?> buildCompletionPayload(
    DecisionQuestion question,
    String stateText,
  ) {
    final List<String> candidates = question.candidates();
    final int numLogprobs = math.min(
      math.max(candidates.length, 5),
      maxLogprobs,
    );
    final lines = <String>[
      'Shared state: $stateText',
      'Question: ${question.prompt}',
      for (var i = 0; i < candidates.length; i++)
        '${_stepZeroLabels[i]}: ${candidates[i]}',
      'Answer with a single letter '
          '(${_stepZeroLabels.take(candidates.length).join(', ')}):',
    ];
    final String prompt = lines.join('\n');
    if (_isChatEndpoint) {
      return <String, Object?>{
        'model': modelId,
        'messages': [
          {'role': 'user', 'content': prompt},
        ],
        'max_tokens': 1,
        'temperature': 0.0,
        'logprobs': true,
        'top_logprobs': numLogprobs,
      };
    }
    return <String, Object?>{
      'model': modelId,
      'prompt': prompt,
      'max_tokens': 1,
      'temperature': 0.0,
      'logprobs': numLogprobs,
    };
  }

  Future<DecisionAnswer> _scoreQuestion(
    DecisionQuestion question,
    String stateText,
  ) async {
    final List<String> candidates = question.candidates();
    if (candidates.length > _stepZeroLabels.length) {
      throw A2uiValidationError(
        'StepZeroLogprobAdapter supports at most ${_stepZeroLabels.length} '
        'candidates, got ${candidates.length}.',
      );
    }
    final headers = <String, String>{
      'content-type': 'application/json',
      if (bearerToken != null && bearerToken!.isNotEmpty)
        'authorization': 'Bearer $bearerToken',
    };
    final Map<String, Object?> data = await _postDecisionJson(
      _client,
      _endpointUri,
      headers: headers,
      payload: buildCompletionPayload(question, stateText),
      timeoutSeconds: timeoutSeconds,
      label: 'StepZeroLogprobAdapter',
    );
    final Map<String, double>? topLogprobs = _extractStepZeroTopLogprobs(data);
    if (topLogprobs == null) {
      throw DecisionModelError(
        'StepZeroLogprobAdapter returned no logprobs.',
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    final matched = <String, double>{};
    for (var i = 0; i < candidates.length; i++) {
      final String label = _stepZeroLabels[i].trim().toUpperCase();
      if (topLogprobs.containsKey(label)) {
        matched[candidates[i]] = topLogprobs[label]!;
      }
    }
    if (matched.isEmpty) {
      throw DecisionModelError(
        'StepZeroLogprobAdapter matched no candidate logprobs.',
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    final (Map<String, double> probs, double margin) = _softmaxFromLogprobs(
      matched,
      candidates,
      calibration.temperature,
    );
    return answerFromDistribution(
      question,
      DecisionDistribution(
        probs,
        calibrated: calibration.temperature != 1.0,
        topLogitMargin: margin,
      ),
    );
  }

  @override
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch) async =>
      BackendCallResult(answers: await call(batch));

  @override
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async {
    if (batch.inputParts.any((InputPart p) => p is MediaInputPart)) {
      throw DecisionModelError(
        'StepZeroLogprobAdapter does not support MediaInputPart inputs.',
      );
    }
    if (batch.questions.isEmpty) return const [];
    final String stateText = _appendText(
      _formatBatchState(batch),
      _inputPartsText(batch),
    );
    final List<DecisionQuestion> questions = batch.questions;
    final results = List<DecisionAnswer?>.filled(questions.length, null);
    var next = 0;
    Future<void> worker() async {
      while (next < questions.length) {
        final int index = next++;
        results[index] = await _scoreQuestion(questions[index], stateText);
      }
    }

    await Future.wait([
      for (
        var i = 0;
        i < math.min(stepZeroMaxConcurrency, questions.length);
        i++
      )
        worker(),
    ]);
    return [for (final DecisionAnswer? a in results) a!];
  }

  @override
  void close() {
    if (_ownsClient) _client.close();
  }
}

bool _isVagueComplaint(String stateLow) =>
    stateLow.trim().length < 16 || _vagueComplaintCues.any(stateLow.contains);

double _scoreGateOffline(String stateLow, DecisionQuestion question) {
  final String target = '${question.id} ${question.prompt}'.toLowerCase();
  if (target.contains('rollback')) {
    return (stateLow.contains('degraded') || stateLow.contains('critical'))
        ? 0.90
        : 0.12;
  }
  if (target.contains('postmortem')) {
    return stateLow.contains('postmortem #') ? 0.88 : 0.14;
  }
  if (target.contains('delay') || target.contains('refund')) {
    return (stateLow.contains('delayed') || stateLow.contains('damaged'))
        ? 0.89
        : 0.11;
  }
  return 0.72;
}

double _scorePruneOffline(String stateLow, String questionId) {
  final String compName = questionId.split(':').last.toLowerCase();
  const coreComps = {'text', 'card', 'column', 'row', 'button'};
  if (coreComps.contains(compName)) return 0.80;
  return stateLow.contains(compName) ? 0.85 : 0.10;
}

double _scoreBooleanOffline(String stateLow, DecisionQuestion question) {
  final String id = question.id;
  if (id == 'gate:needs_ui') {
    return _factualTextOnlyCues.any(stateLow.contains) ? 0.15 : 0.88;
  }
  if (id == 'gate:has_structured_content') {
    const cues = ['ord-', 'prod-', 'snowbird', 'elevation', 'cpu', 'courier'];
    return cues.any(stateLow.contains) ? 0.91 : 0.10;
  }
  if (id.startsWith('gate:')) return _scoreGateOffline(stateLow, question);
  if (id.startsWith('bind:') && id.endsWith(':page_oncall')) {
    const urgent = ['critical', 'spike'];
    return urgent.any(stateLow.contains) ? 0.91 : 0.18;
  }
  if (id.startsWith('prune:')) return _scorePruneOffline(stateLow, id);
  if (id.startsWith('predicate:')) {
    return _isVagueComplaint(stateLow) ? 0.18 : 0.86;
  }
  return 0.65;
}

List<String> _candidateTokens(String cand) {
  final String trimmed = cand.split(':').last;
  final String splitCamel = trimmed.replaceAll(_camelBoundaryRe, ' ');
  return splitCamel
      .replaceAll('_', ' ')
      .replaceAll('/', ' ')
      .split(RegExp(r'\s+'))
      .map((String s) => s.toLowerCase())
      .where((String s) => s.length > 2)
      .toList();
}

(String, int) _bestKeywordCandidate(String stateLow, List<String> candidates) {
  String best = candidates.first;
  var bestHits = -1;
  for (final cand in candidates) {
    if (cand == 'none') continue;
    final int hits = _candidateTokens(cand).where(stateLow.contains).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = cand;
    }
  }
  return (best, bestHits);
}

Map<String, double> _scoreChoiceOffline(
  String stateLow,
  DecisionQuestion question,
) {
  final List<String> candidates = question.candidates();
  if (candidates.isEmpty) return const {};
  if (candidates.length == 1) return {candidates.first: 1.0};
  final (String best, int bestHits) = _bestKeywordCandidate(
    stateLow,
    candidates,
  );
  final String chosen;
  if (question.id == 'route:tier') {
    final desired = bestHits > 0 ? 'template' : 'pruned_catalog';
    chosen = candidates.contains(desired) ? desired : candidates.first;
  } else if (bestHits <= 0 && candidates.contains('none')) {
    chosen = 'none';
  } else {
    chosen = best;
  }
  final int otherCount = candidates.length - 1;
  final double rest = otherCount > 0 ? 0.12 / otherCount : 0.0;
  return {for (final String c in candidates) c: c == chosen ? 0.88 : rest};
}

/// Offline callable [PlaygroundBackend] with realistic pass/fail heuristics.
class PlaygroundMockBackend implements PlaygroundBackend {
  @override
  String get backendKind => 'mock';

  @override
  String get modelId => 'playground-mock';

  @override
  String? get endpointUrl => null;

  @override
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch) async =>
      BackendCallResult(answers: await call(batch));

  @override
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async {
    final String stateLow = (batch.state ?? '').toLowerCase();
    final results = <DecisionAnswer>[];
    for (final DecisionQuestion q in batch.questions) {
      final Map<String, double> probs;
      if (q.kind == QuestionKind.boolean) {
        final double yesP = _scoreBooleanOffline(stateLow, q);
        probs = {
          'yes': yesP,
          'no': double.parse((1.0 - yesP).toStringAsFixed(6)),
        };
      } else {
        probs = _scoreChoiceOffline(stateLow, q);
      }
      results.add(
        answerFromDistribution(
          q,
          DecisionDistribution(probs, calibrated: true, topLogitMargin: 2.0),
        ),
      );
    }
    return results;
  }

  @override
  void close() {}
}

/// Supported backend kinds accepted by [createPlaygroundModel].
const List<String> validPlaygroundBackends = ['mock', 'gemini', 'jev', 'step0'];

/// Creates a [PlaygroundBackend] for [backendKind] (`mock`, `gemini`, `jev`,
/// `step0`) using explicit parameters or environment variables.
PlaygroundBackend createPlaygroundModel({
  String backendKind = 'mock',
  String? endpointUrl,
  String? modelId,
  String? apiKey,
  String? bearerToken,
  DecisionWireFormat? wireFormat,
  Calibration? calibration,
  http.Client? client,
}) {
  final String normalized = backendKind.trim().toLowerCase();
  final Map<String, String> env = Platform.environment;
  return switch (normalized) {
    'mock' => PlaygroundMockBackend(),
    'gemini' => GeminiDecisionAdapter(
      endpointUrl:
          endpointUrl ??
          env['A2UI_GEMINI_DECISIONS_URL'] ??
          defaultGeminiDecisionsUrl,
      modelId:
          modelId ?? env['A2UI_DECISION_MODEL'] ?? defaultGeminiDecisionModel,
      apiKey: apiKey ?? env['GEMINI_API_KEY'] ?? env['GOOGLE_API_KEY'],
      bearerToken: bearerToken,
      calibration: calibration,
      client: client,
    ),
    'jev' => JevDecisionAdapter(
      endpointUrl ??
          env['A2UI_JEV_URL'] ??
          (throw ArgumentError('A2UI_JEV_URL or endpointUrl is required.')),
      modelId: modelId ?? env['A2UI_DECISION_MODEL'] ?? 'jev-default',
      wireFormat: wireFormat ?? DecisionWireFormat.native,
      apiKey: apiKey,
      bearerToken: bearerToken ?? env['A2UI_DECISION_BEARER_TOKEN'],
      calibration: calibration,
      client: client,
    ),
    'step0' => StepZeroLogprobAdapter(
      endpointUrl ??
          env['A2UI_STEP0_URL'] ??
          (throw ArgumentError('A2UI_STEP0_URL or endpointUrl is required.')),
      modelId: modelId ?? env['A2UI_DECISION_MODEL'] ?? 'gpt-4o-mini',
      bearerToken: bearerToken ?? env['OPENAI_API_KEY'],
      calibration: calibration,
      client: client,
    ),
    _ => throw ArgumentError(
      "Unknown decision backend '$backendKind'. "
      'Expected one of: ${validPlaygroundBackends.join(', ')}.',
    ),
  };
}
