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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import 'models.dart';
import 'runtime.dart';

/// ID-free specification for one question passed to [ask].
@experimental
@immutable
final class QuestionSpec {
  QuestionSpec({
    required this.kind,
    required this.prompt,
    List<String> options = const [],
    List<String> optionTexts = const [],
    Map<String, Object?> context = const {},
    this.allowNone = true,
  }) : options = List<String>.unmodifiable(options),
       optionTexts = List<String>.unmodifiable(optionTexts),
       context = Map<String, Object?>.unmodifiable(context) {
    if (prompt.trim().isEmpty) {
      throw A2uiValidationError(
        'QuestionSpec.prompt must be a non-empty string.',
      );
    }
    validateQuestionFields(
      label: 'QuestionSpec',
      kind: kind,
      options: this.options,
      optionTexts: this.optionTexts,
      allowNone: allowNone,
    );
  }

  final QuestionKind kind;
  final String prompt;
  final List<String> options;
  final List<String> optionTexts;
  final Map<String, Object?> context;
  final bool allowNone;

  /// Materializes this specification into a [DecisionQuestion].
  DecisionQuestion toQuestion(String questionId) => DecisionQuestion(
    id: questionId,
    kind: kind,
    prompt: prompt,
    options: options,
    optionTexts: optionTexts,
    context: context,
    allowNone: allowNone,
  );
}

/// Builds a boolean (`yes`/`no`) [QuestionSpec] for [ask].
@experimental
QuestionSpec yesNo(
  String prompt, {
  String? yesText,
  String? noText,
  Map<String, Object?>? context,
}) {
  final ctx = <String, Object?>{...?context};
  if (yesText != null) ctx['yes'] = yesText;
  if (noText != null) ctx['no'] = noText;
  return QuestionSpec(
    kind: QuestionKind.boolean,
    prompt: prompt,
    context: ctx,
    allowNone: false,
  );
}

/// Builds a multiple-choice [QuestionSpec] for [ask].
@experimental
QuestionSpec choice(
  String prompt,
  List<String> options, {
  List<String> optionTexts = const [],
  bool allowNone = true,
  Map<String, Object?>? context,
}) => QuestionSpec(
  kind: QuestionKind.choice,
  prompt: prompt,
  options: options,
  optionTexts: optionTexts,
  context: context ?? const {},
  allowNone: allowNone,
);

/// Builds an ordinal rubric-scoring [QuestionSpec] for [ask].
@experimental
QuestionSpec score(
  String prompt,
  List<String> levels, {
  List<String> optionTexts = const [],
  Map<String, Object?>? context,
}) => QuestionSpec(
  kind: QuestionKind.score,
  prompt: prompt,
  options: levels,
  optionTexts: optionTexts,
  context: context ?? const {},
  allowNone: false,
);

/// Immutable named-answer container returned by [ask].
@experimental
@immutable
final class DecisionAnswers {
  DecisionAnswers(Map<String, DecisionAnswer> answers)
    : _answers = Map<String, DecisionAnswer>.unmodifiable(answers);

  final Map<String, DecisionAnswer> _answers;

  /// Returns the answer for [name], or `null` if absent.
  DecisionAnswer? operator [](String name) => _answers[name];

  /// Returns the answer for [name], throwing [ArgumentError] if absent.
  DecisionAnswer require(String name) {
    final DecisionAnswer? ans = _answers[name];
    if (ans == null) {
      throw ArgumentError("No decision answer found for '$name'.");
    }
    return ans;
  }

  /// All question names in order.
  Iterable<String> get keys => _answers.keys;

  /// All answers in order.
  Iterable<DecisionAnswer> get values => _answers.values;

  /// All entries in order.
  Iterable<MapEntry<String, DecisionAnswer>> get entries => _answers.entries;

  /// Number of answers.
  int get length => _answers.length;

  /// Whether [name] is present.
  bool containsKey(String name) => _answers.containsKey(name);

  /// Unmodifiable map view of all answers.
  Map<String, DecisionAnswer> toMap() => _answers;
}

/// Asks one or more named decision questions in a single model call.
@experimental
Future<DecisionAnswers> ask(
  DecisionModel model, {
  required Map<String, QuestionSpec> questions,
  String? state,
  Map<String, Object?> sharedContext = const {},
  String? instructions,
  List<ConversationTurn> conversation = const [],
  List<InputPart> inputParts = const [],
  double? timeoutSeconds,
}) async {
  if (questions.isEmpty) {
    throw A2uiValidationError('ask() requires at least one question.');
  }
  final builtQuestions = <DecisionQuestion>[
    for (final MapEntry<String, QuestionSpec> entry in questions.entries)
      entry.value.toQuestion(entry.key),
  ];
  final batch = DecisionBatch(
    sharedContext: sharedContext,
    questions: builtQuestions,
    state: state,
    instructions: instructions,
    conversation: conversation,
    inputParts: inputParts,
  );
  final List<DecisionAnswer> answers = await invokeDecisionModel(
    model,
    batch,
    timeoutSeconds: timeoutSeconds,
  );
  return DecisionAnswers({
    for (final DecisionAnswer ans in answers) ans.questionId: ans,
  });
}
