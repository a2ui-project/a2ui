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

import 'dart:math' as math;

import 'package:meta/meta.dart';

import 'models.dart';
import 'runtime.dart';

final RegExp _tokenRe = RegExp(r'[a-z0-9]+');
final RegExp _camelBoundaryRe = RegExp(r'([a-z0-9])([A-Z])');

Set<String> _tokenize(String text) {
  final String expanded = text.replaceAllMapped(
    _camelBoundaryRe,
    (Match m) => '${m.group(1)} ${m.group(2)}',
  );
  return {
    for (final RegExpMatch m in _tokenRe.allMatches(expanded.toLowerCase()))
      m.group(0)!,
  };
}

Set<String> _extractContextTokens(Map<String, Object?> context) {
  final tokens = <String>{};
  for (final MapEntry<String, Object?> entry in context.entries) {
    tokens.addAll(_tokenize(entry.key));
    final Object? value = entry.value;
    if (value is String) {
      tokens.addAll(_tokenize(value));
    } else if (value is Iterable) {
      for (final Object? item in value) {
        tokens.addAll(_tokenize(item.toString()));
      }
    } else if (value is Map) {
      for (final MapEntry<Object?, Object?> sub in value.entries) {
        tokens.addAll(_tokenize(sub.key.toString()));
        tokens.addAll(_tokenize(sub.value.toString()));
      }
    }
  }
  return tokens;
}

double _scoreCandidate(
  String candidate,
  String promptLower,
  Set<String> promptTokens,
  Set<String> contextTokens,
) {
  final String candLower = candidate.toLowerCase();
  final Set<String> candTokens = _tokenize(candidate);
  var score = 0.0;
  if (candLower.isNotEmpty && promptLower.contains(candLower)) {
    score += 4.0;
  }
  for (final tok in candTokens) {
    if (promptTokens.contains(tok)) {
      score += 2.0;
    } else if (tok.length >= 4 &&
        promptTokens.any(
          (String pt) =>
              pt.length >= 4 && (pt.startsWith(tok) || tok.startsWith(pt)),
        )) {
      score += 1.5;
    }
    if (contextTokens.contains(tok)) {
      score += 1.0;
    }
  }
  return score;
}

Map<String, Object?> _questionContext(
  DecisionQuestion question,
  Map<String, Object?> sharedContext,
) {
  final context = <String, Object?>{
    ...sharedContext,
    ...question.context,
    'question_id': question.id,
    'question_kind': question.kind.wireValue,
  };
  final descriptions = <String, String>{};
  if (question.optionTexts.isNotEmpty) {
    for (var i = 0; i < question.options.length; i++) {
      descriptions[question.options[i]] = question.optionTexts[i];
    }
  } else if (question.kind == QuestionKind.boolean) {
    for (final label in const ['yes', 'no']) {
      if (question.context.containsKey(label)) {
        descriptions[label] = question.context[label].toString();
      }
    }
  }
  if (descriptions.isNotEmpty) {
    context['candidate_descriptions'] = descriptions;
  }
  return context;
}

Map<String, double> _mappingProbabilities(
  DecisionQuestion question,
  Map<Object?, Object?> rawProbs,
) {
  final map = <String, Object?>{
    for (final MapEntry<Object?, Object?> e in rawProbs.entries)
      e.key.toString(): e.value,
  };
  if (question.kind == QuestionKind.boolean && map.length == 1) {
    final MapEntry<String, Object?> entry = map.entries.first;
    final String? other = switch (entry.key) {
      'yes' => 'no',
      'no' => 'yes',
      _ => null,
    };
    final Object? val = entry.value;
    if (other != null && val is num && val.isFinite) {
      final double p = val.toDouble().clamp(0.0, 1.0);
      return {entry.key: p, other: 1.0 - p};
    }
  }
  return normalizeProbabilities(map, question.candidates());
}

Map<String, double> _choiceOptionProbabilities(
  String chosen,
  double probability,
  List<String> candidates,
) {
  if (!candidates.contains(chosen)) {
    throw ArgumentError("Scripted option '$chosen' is not among $candidates.");
  }
  if (!probability.isFinite || probability < 0.0 || probability > 1.0) {
    throw ArgumentError(
      'Scripted option probability must be finite and in [0.0, 1.0], '
      'got $probability.',
    );
  }
  final List<String> others = [
    for (final String c in candidates)
      if (c != chosen) c,
  ];
  if (others.isEmpty) return {chosen: 1.0};
  final double rest = (1.0 - probability) / others.length;
  return {
    for (final String c in candidates) c: c == chosen ? probability : rest,
  };
}

Map<String, double> _scoreExpectedProbabilities(
  double expected,
  List<String> levels,
) {
  if (!expected.isFinite) {
    throw ArgumentError(
      'Scripted score expected value must be a finite number, got $expected.',
    );
  }
  final int top = levels.length - 1;
  final double clamped = expected.clamp(0.0, top.toDouble());
  final int low = math.min(clamped.floor(), top);
  final int high = math.min(low + 1, top);
  final double weightHigh = clamped - low;
  final probs = <String, double>{for (final String l in levels) l: 0.0};
  probs[levels[low]] = (probs[levels[low]] ?? 0.0) + (1.0 - weightHigh);
  probs[levels[high]] = (probs[levels[high]] ?? 0.0) + weightHigh;
  return probs;
}

/// Deterministic offline [DecisionModel] callable for tests and local
/// evaluation.
@experimental
class MockDecisionModel {
  MockDecisionModel({
    Map<String, Map<String, double>>? scripted,
    Map<String, Object?>? scriptedAnswers,
    this._scorer,
    this._calibrated = true,
    this._defaultLogitMargin = 2.5,
    this.modelId = 'mock',
  }) : _scripted = {
         if (scripted != null)
           for (final MapEntry<String, Map<String, double>> e
               in scripted.entries)
             e.key: Map<String, double>.from(e.value),
       },
       _scriptedAnswers = {...?scriptedAnswers};

  final Map<String, Map<String, double>> _scripted;
  final Map<String, Object?> _scriptedAnswers;
  final DecisionDistribution Function(DecisionQuestion question)? _scorer;
  final bool _calibrated;
  final double _defaultLogitMargin;

  final String modelId;
  final List<DecisionBatch> batches = [];

  DecisionDistribution _distribution(Map<String, double> probabilities) =>
      DecisionDistribution(
        probabilities,
        calibrated: _calibrated,
        topLogitMargin: _defaultLogitMargin,
      );

  Map<String, double>? _lookupScriptedEntry(DecisionQuestion question) {
    final String task = question.task;
    for (final String key in [question.id, '$task:${question.prompt}', task]) {
      if (_scripted.containsKey(key)) return _scripted[key];
    }
    return null;
  }

  Map<String, double> _scriptedProbabilities(
    DecisionQuestion question,
    Object spec,
  ) {
    final List<String> candidates = question.candidates();
    if (spec is Map) return _mappingProbabilities(question, spec);
    if (spec is (String, num)) {
      return _choiceOptionProbabilities(
        spec.$1,
        spec.$2.toDouble(),
        candidates,
      );
    }
    if (spec is String) {
      return _choiceOptionProbabilities(spec, 0.9, candidates);
    }
    if (spec is num) {
      final double val = spec.toDouble();
      if (question.kind == QuestionKind.boolean) {
        if (!val.isFinite) {
          throw ArgumentError(
            'Scripted boolean probability must be finite, got $spec.',
          );
        }
        final double pYes = val.clamp(0.0, 1.0);
        return {'yes': pYes, 'no': 1.0 - pYes};
      }
      if (question.kind == QuestionKind.score) {
        return _scoreExpectedProbabilities(val, question.options);
      }
    }
    throw ArgumentError(
      'Unsupported scripted answer spec $spec for question '
      "'${question.id}' (${question.kind.wireValue}).",
    );
  }

  DecisionAnswer _answerQuestion(
    DecisionQuestion question,
    Map<String, Object?> sharedContext,
  ) {
    final Object? spec = _scriptedAnswers[question.id];
    if (spec is DecisionAnswer) {
      if (spec.questionId != question.id) {
        throw ArgumentError(
          "Scripted DecisionAnswer.questionId '${spec.questionId}' "
          "does not match question '${question.id}'.",
        );
      }
      return spec;
    }
    if (spec != null) {
      return answerFromDistribution(
        question,
        _distribution(_scriptedProbabilities(question, spec)),
      );
    }
    if (_scorer != null) {
      final DecisionDistribution scored = _scorer(question);
      final Map<String, double> normalized = normalizeProbabilities(
        scored.probabilities,
        question.candidates(),
      );
      return answerFromDistribution(
        question,
        DecisionDistribution(
          normalized,
          calibrated: scored.calibrated,
          topLogitMargin: scored.topLogitMargin,
        ),
      );
    }
    final Map<String, double>? scriptedEntry = _lookupScriptedEntry(question);
    if (scriptedEntry != null) {
      return answerFromDistribution(
        question,
        _distribution(_mappingProbabilities(question, scriptedEntry)),
      );
    }
    return _heuristicAnswer(question, sharedContext);
  }

  DecisionAnswer _heuristicAnswer(
    DecisionQuestion question,
    Map<String, Object?> sharedContext,
  ) {
    if (question.kind == QuestionKind.boolean) {
      return answerFromDistribution(
        question,
        _distribution(const {'yes': 0.5, 'no': 0.5}),
      );
    }
    if (question.kind == QuestionKind.score) {
      final double midpoint = (question.options.length - 1) / 2.0;
      return answerFromDistribution(
        question,
        _distribution(_scoreExpectedProbabilities(midpoint, question.options)),
      );
    }
    final Map<String, Object?> context = _questionContext(
      question,
      sharedContext,
    );
    final Map<String, double> probs = _heuristicProbabilities(
      question.prompt,
      question.candidates(),
      context,
    );
    return answerFromDistribution(question, _distribution(probs));
  }

  Map<String, double> _heuristicProbabilities(
    String prompt,
    List<String> candidates,
    Map<String, Object?> context,
  ) {
    if (candidates.length <= 1) {
      return {for (final String c in candidates) c: 1.0};
    }
    final String promptLower = prompt.toLowerCase();
    final Set<String> promptTokens = _tokenize(prompt);
    final Set<String> contextTokens = _extractContextTokens(context);
    final int n = candidates.length;
    final rawScores = <(String, double)>[];
    String bestCandidate = candidates.first;
    double bestScore = double.negativeInfinity;
    for (var idx = 0; idx < n; idx++) {
      final String candidate = candidates[idx];
      final double score =
          _scoreCandidate(candidate, promptLower, promptTokens, contextTokens) +
          (n - idx) * 0.01;
      rawScores.add((candidate, score));
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = candidate;
      }
    }
    final weights = <String, Object?>{
      for (final (String candidate, double score) in rawScores)
        candidate: candidate == bestCandidate
            ? 9.0 * (1.0 + score)
            : (1.0 + score * 0.1) / (n - 1),
    };
    return normalizeProbabilities(weights, candidates);
  }

  /// Records [batch] on [batches] and answers every question in order.
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async {
    batches.add(batch);
    final effectiveContext = <String, Object?>{...batch.sharedContext};
    if (batch.state != null) effectiveContext['state'] = batch.state;
    if (batch.instructions != null) {
      effectiveContext['instructions'] = batch.instructions;
    }
    if (batch.conversation.isNotEmpty) {
      effectiveContext['conversation'] = [
        for (final ConversationTurn turn in batch.conversation)
          '${turn.role}: ${turn.content}',
      ];
    }
    return [
      for (final DecisionQuestion q in batch.questions)
        _answerQuestion(q, effectiveContext),
    ];
  }
}
