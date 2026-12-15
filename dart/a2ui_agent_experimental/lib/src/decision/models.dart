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

import 'dart:convert';

import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import 'internal.dart';

/// Answer shape of a [DecisionQuestion].
@experimental
enum QuestionKind {
  choice('choice'),
  boolean('boolean'),
  score('score');

  const QuestionKind(this.wireValue);

  /// Wire string value matching conformance suites.
  final String wireValue;

  /// Parses a [QuestionKind] from its wire string value.
  static QuestionKind fromWireValue(String value) => switch (value) {
    'choice' => QuestionKind.choice,
    'boolean' => QuestionKind.boolean,
    'score' => QuestionKind.score,
    _ => throw A2uiValidationError('Unknown QuestionKind: $value.'),
  };
}

/// Semantic classification of a payload pointer's value.
@experimental
enum SemanticType {
  // Text
  string('string'),
  longText('long_text'),
  markdown('markdown'),
  code('code'),
  name('name'),
  title('title'),
  identifier('identifier'),
  // Contact and links
  email('email'),
  phone('phone'),
  url('url'),
  imageUrl('image_url'),
  videoUrl('video_url'),
  audioUrl('audio_url'),
  documentUrl('document_url'),
  // Time
  date('date'),
  time('time'),
  datetime('datetime'),
  duration('duration'),
  relativeTime('relative_time'),
  dateRange('date_range'),
  // Quantity
  number('number'),
  integer('integer'),
  count('count'),
  currency('currency'),
  percent('percent'),
  ratio('ratio'),
  quantity('quantity'),
  rating('rating'),
  bounded('bounded'),
  // State
  enumValue('enum'),
  status('status'),
  boolean('boolean'),
  color('color'),
  // Structure
  array('array'),
  object('object'),
  empty('empty'),
  // Composite objects
  mediaObject('media_object'),
  moneyObject('money_object');

  const SemanticType(this.wireValue);

  /// Wire string value matching conformance suites.
  final String wireValue;

  /// Parses a [SemanticType] from its wire string value, or returns `null`.
  static SemanticType? tryParse(String value) {
    for (final SemanticType type in values) {
      if (type.wireValue == value) return type;
    }
    return null;
  }
}

/// Coerces a map, list, or JSON string into a structured decision payload.
@experimental
Object coerceDecisionPayload(Object? payload) {
  if (payload is String) {
    final Object? decoded;
    try {
      decoded = jsonDecode(payload);
    } on FormatException catch (e) {
      throw A2uiValidationError(
        'Payload string is not valid JSON: ${e.message}',
      );
    }
    if (decoded is String) {
      throw A2uiValidationError(
        'Payload must be a JSON object (Map) or array (List), '
        'got a JSON string.',
      );
    }
    return coerceDecisionPayload(decoded);
  }
  if (payload is Map) return payload.cast<String, Object?>();
  if (payload is List) return payload;
  throw A2uiValidationError(
    'Payload must be a JSON object (Map) or array (List), '
    'got ${payload.runtimeType}.',
  );
}

/// Qualified `(catalogId, componentName)` component key.
@experimental
typedef ComponentKey = (String, String);

/// Supported media modalities for [MediaInputPart].
@experimental
enum MediaModality { image, audio, video, document }

/// Supported media resolutions for [MediaInputPart].
@experimental
enum MediaResolution { low, medium, high, ultraHigh }

const int _defaultMaxInlineBytes = 20971520;

/// Base type for multimodal input parts in a [DecisionBatch].
@experimental
sealed class InputPart {
  const InputPart();
}

/// Plain text input part for multimodal decision batches.
@experimental
@immutable
final class TextInputPart extends InputPart {
  const TextInputPart(this.text);

  final String text;
}

/// Multimodal input part (image, audio, video, or document) for a decision
/// batch.
@experimental
@immutable
final class MediaInputPart extends InputPart {
  MediaInputPart({
    required this.modality,
    required this.mimeType,
    this.dataB64,
    this.uri,
    this.resolution,
    this.maxInlineBytes = _defaultMaxInlineBytes,
  }) {
    if (mimeType.trim().isEmpty) {
      throw A2uiValidationError('MediaInputPart.mimeType must be non-empty.');
    }
    if ((dataB64 == null) == (uri == null)) {
      throw A2uiValidationError(
        'MediaInputPart requires exactly one of dataB64 or uri.',
      );
    }
    if (uri != null &&
        !uri!.startsWith('https://') &&
        !uri!.startsWith('gs://')) {
      throw A2uiValidationError(
        'MediaInputPart.uri must use an https:// or gs:// scheme.',
      );
    }
    if (dataB64 != null) {
      if (maxInlineBytes <= 0) {
        throw A2uiValidationError(
          'MediaInputPart.maxInlineBytes must be positive.',
        );
      }
      final int maxB64Chars = ((maxInlineBytes + 2) ~/ 3) * 4;
      if (dataB64!.length > maxB64Chars) {
        throw A2uiValidationError(
          'MediaInputPart inline base64 length (${dataB64!.length} chars) '
          'exceeds maxInlineBytes ($maxInlineBytes).',
        );
      }
      final List<int> decoded;
      try {
        decoded = base64.decode(dataB64!);
      } on FormatException {
        throw A2uiValidationError(
          'MediaInputPart.dataB64 must be valid base64.',
        );
      }
      if (decoded.length > maxInlineBytes) {
        throw A2uiValidationError(
          'MediaInputPart inline payload (${decoded.length} bytes) exceeds '
          'maxInlineBytes ($maxInlineBytes).',
        );
      }
    }
  }

  final MediaModality modality;
  final String mimeType;
  final String? dataB64;
  final String? uri;
  final MediaResolution? resolution;
  final int maxInlineBytes;
}

/// Semantic classification of a component property slot in a catalog schema.
@experimental
enum SlotKind {
  child('child'),
  childList('child_list'),
  namedChildArray('named_child_array'),
  dataValue('data_value'),
  literalPrimitive('literal_primitive'),
  staticEnum('static_enum'),
  action('action'),
  structured('structured');

  const SlotKind(this.wireValue);

  /// Wire string value matching conformance suites.
  final String wireValue;
}

/// Metadata describing a single bindable or structural slot on a component.
@experimental
@immutable
final class ComponentSlot {
  ComponentSlot({
    required this.name,
    required this.kind,
    required this.required,
    this.valueType,
    this.isInteger = false,
    List<Object?> enumValues = const [],
    this.childIdKey,
    this.description = '',
  }) : enumValues = List<Object?>.unmodifiable(enumValues);

  final String name;
  final SlotKind kind;
  final bool required;
  final PropertyValueType? valueType;
  final bool isInteger;
  final List<Object?> enumValues;
  final String? childIdKey;
  final String description;
}

/// Catalog-derived structural specification for a single A2UI component.
@experimental
@immutable
final class ComponentNodeSpec {
  ComponentNodeSpec({
    required this.name,
    required this.catalogId,
    required this.description,
    required List<ComponentSlot> slots,
    this.isContainer = false,
    this.hasActionSlot = false,
    List<String> allowedParents = const [],
    List<String> allowedChildren = const [],
  }) : slots = List<ComponentSlot>.unmodifiable(slots),
       allowedParents = List<String>.unmodifiable(allowedParents),
       allowedChildren = List<String>.unmodifiable(allowedChildren);

  final String name;
  final String catalogId;
  final String description;
  final List<ComponentSlot> slots;
  final bool isContainer;
  final bool hasActionSlot;
  final List<String> allowedParents;
  final List<String> allowedChildren;
}

/// Probability distribution returned by a decision model.
@experimental
@immutable
final class DecisionDistribution {
  DecisionDistribution(
    Map<String, double> probabilities, {
    this.calibrated = true,
    this.topLogitMargin,
  }) : probabilities = _validateProbabilities(probabilities) {
    if (topLogitMargin != null && !topLogitMargin!.isFinite) {
      throw A2uiValidationError(
        'DecisionDistribution.topLogitMargin must be finite, '
        'got $topLogitMargin.',
      );
    }
  }

  final Map<String, double> probabilities;
  final bool calibrated;
  final double? topLogitMargin;

  static Map<String, double> _validateProbabilities(Map<String, double> raw) {
    final parsed = <String, double>{};
    for (final MapEntry<String, double> entry in raw.entries) {
      final double val = entry.value;
      if (!val.isFinite || val < 0.0) {
        throw A2uiValidationError(
          "Probability for '${entry.key}' must be finite and >= 0.0, "
          'got $val.',
        );
      }
      parsed[entry.key] = val;
    }
    return Map<String, double>.unmodifiable(parsed);
  }

  /// Returns the highest-probability candidate and its score, or `('', 0.0)`.
  (String, double) topChoice() {
    if (probabilities.isEmpty) return ('', 0.0);
    MapEntry<String, double>? best;
    for (final MapEntry<String, double> entry in probabilities.entries) {
      if (best == null || entry.value > best.value) {
        best = entry;
      }
    }
    return (best!.key, best.value);
  }
}

/// Shared validation for question fields used by [DecisionQuestion] and
/// `QuestionSpec`.
void validateQuestionFields({
  required String label,
  required QuestionKind kind,
  required List<String> options,
  required List<String> optionTexts,
  required bool allowNone,
}) {
  for (final opt in options) {
    if (opt.trim().isEmpty) {
      throw A2uiValidationError(
        '$label: every option must be a non-empty string, got "$opt".',
      );
    }
  }
  if (options.toSet().length != options.length) {
    throw A2uiValidationError('$label: options must not contain duplicates.');
  }
  if (kind == QuestionKind.choice && allowNone && options.contains('none')) {
    throw A2uiValidationError(
      "$label: option 'none' is reserved when allowNone is true.",
    );
  }
  if (optionTexts.isNotEmpty && optionTexts.length != options.length) {
    throw A2uiValidationError(
      '$label: optionTexts must be empty or match options in length.',
    );
  }
  if (kind == QuestionKind.boolean && options.isNotEmpty) {
    throw A2uiValidationError('$label: boolean questions take no options.');
  }
  if (kind == QuestionKind.choice && options.isEmpty) {
    throw A2uiValidationError('$label: choice questions need options.');
  }
  if (kind == QuestionKind.score && options.length < 2) {
    throw A2uiValidationError(
      '$label: score questions need at least two levels.',
    );
  }
}

/// One question in a [DecisionBatch].
@experimental
@immutable
final class DecisionQuestion {
  DecisionQuestion({
    required this.id,
    required this.kind,
    required this.prompt,
    List<String> options = const [],
    List<String> optionTexts = const [],
    Map<String, Object?> context = const {},
    this.allowNone = true,
  }) : options = List<String>.unmodifiable(options),
       optionTexts = List<String>.unmodifiable(optionTexts),
       context = Map<String, Object?>.unmodifiable(context) {
    if (id.isEmpty) {
      throw A2uiValidationError(
        'DecisionQuestion.id must be a non-empty string.',
      );
    }
    validateQuestionFields(
      label: "Question '$id'",
      kind: kind,
      options: this.options,
      optionTexts: this.optionTexts,
      allowNone: allowNone,
    );
  }

  final String id;
  final QuestionKind kind;
  final String prompt;
  final List<String> options;
  final List<String> optionTexts;
  final Map<String, Object?> context;
  final bool allowNone;

  /// The task prefix named by [id] (segment before the first `:`).
  String get task {
    final int colon = id.indexOf(':');
    return colon == -1 ? id : id.substring(0, colon);
  }

  /// The labels a decision model scores: options, `yes`/`no`, or levels.
  List<String> candidates() {
    if (kind == QuestionKind.boolean) return const ['yes', 'no'];
    if (kind == QuestionKind.choice && allowNone) {
      return [...options, 'none'];
    }
    return options;
  }
}

/// A decision model's answer to one [DecisionQuestion].
@experimental
@immutable
final class DecisionAnswer {
  DecisionAnswer({
    required this.questionId,
    required this.distribution,
    this.expected,
  }) {
    if (questionId.trim().isEmpty) {
      throw A2uiValidationError(
        'DecisionAnswer.questionId must be a non-empty string.',
      );
    }
    if (expected != null && !expected!.isFinite) {
      throw A2uiValidationError(
        'DecisionAnswer.expected must be finite, got $expected.',
      );
    }
  }

  final String questionId;
  final DecisionDistribution distribution;
  final double? expected;

  /// The `yes` probability of a boolean answer (`0.0` when absent).
  double get yes => distribution.probabilities['yes'] ?? 0.0;

  /// The highest-probability option and its probability.
  (String, double) top() => distribution.topChoice();

  /// Returns the chosen candidate label, or `null` when abstaining or below
  /// bounds.
  String? pick({
    double minProbability = 0.0,
    double minMargin = 0.0,
    double? minLogitMargin,
    String? abstainLabel = 'none',
  }) {
    _validatePickBound(minProbability, name: 'minProbability', upper: 1.0);
    _validatePickBound(minMargin, name: 'minMargin', upper: 1.0);
    if (minLogitMargin != null) {
      _validatePickBound(minLogitMargin, name: 'minLogitMargin');
    }
    final Map<String, double> rawProbs = distribution.probabilities;
    if (rawProbs.isEmpty ||
        rawProbs.values.any((double p) => !p.isFinite || p < 0.0)) {
      return null;
    }
    final (String topLabel, double topProb) = top();
    if (!_passesTopThreshold(topLabel, topProb, minProbability, abstainLabel)) {
      return null;
    }
    if (!_passesProbabilityMargin(rawProbs, minMargin)) return null;
    if (!_passesLogitMargin(minLogitMargin)) return null;
    return topLabel;
  }

  static bool _passesTopThreshold(
    String topLabel,
    double topProb,
    double minProbability,
    String? abstainLabel,
  ) {
    if (topLabel.isEmpty) return false;
    if (abstainLabel != null && topLabel == abstainLabel) return false;
    return topProb > 0.0 && topProb >= minProbability;
  }

  static bool _passesProbabilityMargin(
    Map<String, double> rawProbs,
    double minMargin,
  ) {
    if (minMargin <= 0.0) return true;
    final List<double> probs = rawProbs.values.toList()
      ..sort((double a, double b) => b.compareTo(a));
    final double margin = probs.length >= 2 ? probs[0] - probs[1] : probs[0];
    return margin.isFinite && margin >= minMargin;
  }

  bool _passesLogitMargin(double? minLogitMargin) {
    if (minLogitMargin == null) return true;
    final double? margin = distribution.topLogitMargin;
    return margin != null && margin.isFinite && margin >= minLogitMargin;
  }

  static void _validatePickBound(
    double value, {
    required String name,
    double? upper,
  }) {
    if (!value.isFinite || value < 0.0) {
      throw A2uiValidationError(
        '$name must be a finite number >= 0.0, got $value.',
      );
    }
    if (upper != null && value > upper) {
      throw A2uiValidationError('$name must be <= $upper, got $value.');
    }
  }
}

/// One turn in a multi-turn conversation supplied to a decision model.
@experimental
@immutable
final class ConversationTurn {
  ConversationTurn({required this.role, required this.content}) {
    if (role.trim().isEmpty) {
      throw A2uiValidationError(
        'ConversationTurn.role must be a non-empty string.',
      );
    }
  }

  final String role;
  final String content;
}

/// All speculative questions for one surface, answered in one call.
@experimental
@immutable
final class DecisionBatch {
  DecisionBatch({
    Map<String, Object?> sharedContext = const {},
    List<DecisionQuestion> questions = const [],
    this.state,
    this.instructions,
    List<ConversationTurn> conversation = const [],
    List<InputPart> inputParts = const [],
  }) : sharedContext = Map<String, Object?>.unmodifiable(sharedContext),
       questions = List<DecisionQuestion>.unmodifiable(questions),
       conversation = List<ConversationTurn>.unmodifiable(conversation),
       inputParts = List<InputPart>.unmodifiable(inputParts) {
    final seen = <String>{};
    for (final DecisionQuestion question in this.questions) {
      if (!seen.add(question.id)) {
        throw A2uiValidationError(
          "Duplicate question id '${question.id}' in batch.",
        );
      }
    }
  }

  final Map<String, Object?> sharedContext;
  final List<DecisionQuestion> questions;
  final String? state;
  final String? instructions;
  final List<ConversationTurn> conversation;
  final List<InputPart> inputParts;
}

/// Async callable mapping a [DecisionBatch] to answers.
@experimental
typedef DecisionModel = Future<List<DecisionAnswer>> Function(
  DecisionBatch batch,
);

/// One action button declared for a decision-bound surface.
@experimental
@immutable
final class ActionSpec {
  ActionSpec({
    required this.id,
    required this.label,
    Map<String, String> context = const {},
  }) : context = _validateContext(id, label, context);

  final String id;
  final String label;
  final Map<String, String> context;

  static Map<String, String> _validateContext(
    String id,
    String label,
    Map<String, String> context,
  ) {
    if (id.trim().isEmpty) {
      throw A2uiValidationError('Action id must be a non-empty string.');
    }
    if (label.trim().isEmpty) {
      throw A2uiValidationError(
        "Action '$id': label must be a non-empty string.",
      );
    }
    final cleaned = <String, String>{};
    for (final MapEntry<String, String> entry in context.entries) {
      if (entry.key.trim().isEmpty) {
        throw A2uiValidationError(
          "Action '$id': context key must be a non-empty string.",
        );
      }
      cleaned[entry.key] = validateRfc6901Pointer(
        entry.value,
        label: "Action '$id': context pointer for '${entry.key}'",
      );
    }
    return Map<String, String>.unmodifiable(cleaned);
  }
}

/// One registered Express template surface shared by cascade routing and
/// binding.
@experimental
@immutable
final class ExpressSurfaceSpec {
  ExpressSurfaceSpec({
    required this.id,
    required this.description,
    required this.dsl,
    this.catalogId,
    List<String> requiredPaths = const [],
  }) : requiredPaths = _validatePaths(id, requiredPaths) {
    if (id.trim().isEmpty) {
      throw A2uiValidationError(
        'ExpressSurfaceSpec.id must be a non-empty string.',
      );
    }
    if (description.trim().isEmpty) {
      throw A2uiValidationError(
        "ExpressSurfaceSpec '$id': description must be a non-empty string.",
      );
    }
    if (dsl.trim().isEmpty) {
      throw A2uiValidationError(
        "ExpressSurfaceSpec '$id': dsl must be a non-empty string.",
      );
    }
    if (catalogId != null && catalogId!.trim().isEmpty) {
      throw A2uiValidationError(
        "ExpressSurfaceSpec '$id': catalogId must be a non-empty string "
        'or null.',
      );
    }
  }

  final String id;
  final String description;
  final String dsl;
  final String? catalogId;
  final List<String> requiredPaths;

  static List<String> _validatePaths(String id, List<String> paths) =>
      List<String>.unmodifiable([
        for (final String ptr in paths)
          validateRfc6901Pointer(
            ptr,
            label: "ExpressSurfaceSpec '$id': requiredPaths entry",
          ),
      ]);
}

/// Machine-readable error codes for [DecisionModelError].
@experimental
enum DecisionErrorCode {
  decisionModelError('DECISION_MODEL_ERROR'),
  decisionTimeout('DECISION_TIMEOUT'),
  decisionBackendError('DECISION_BACKEND_ERROR'),
  decisionContractError('DECISION_CONTRACT_ERROR'),
  decisionInvalidOption('DECISION_INVALID_OPTION');

  const DecisionErrorCode(this.wireValue);

  /// Wire string value matching conformance suites.
  final String wireValue;
}

/// Raised when a decision model fails, times out, or returns invalid answers.
@experimental
class DecisionModelError extends A2uiError {
  DecisionModelError(
    super.message, {
    this.errorCode = DecisionErrorCode.decisionModelError,
    super.cause,
  }) : super(code: errorCode.wireValue);

  final DecisionErrorCode errorCode;
}
