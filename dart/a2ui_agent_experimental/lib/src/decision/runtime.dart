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
import 'dart:math' as math;

import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import 'internal.dart';
import 'models.dart';

/// Filters candidate probabilities and normalizes weights when sum > 1.0.
Map<String, double> normalizeProbabilities(
  Map<String, Object?> rawProbs,
  List<String> candidates,
) {
  if (candidates.isEmpty) return const {};
  final filtered = <String, double>{};
  var total = 0.0;
  for (final candidate in candidates) {
    final double val = _safeNonnegDouble(rawProbs[candidate]);
    filtered[candidate] = val;
    total += val;
  }
  if (total <= 0.0) {
    return {for (final String c in candidates) c: 0.0};
  }
  if (total <= 1.0 + 1e-6) return filtered;
  return {
    for (final MapEntry<String, double> e in filtered.entries)
      e.key: e.value / total,
  };
}

double _safeNonnegDouble(Object? value) {
  if (value is num) {
    final double parsed = value.toDouble();
    if (parsed.isFinite && parsed > 0.0) return parsed;
  }
  return 0.0;
}

double _requireValidWeight(double value, {required String label}) {
  if (!value.isFinite || value < 0.0) {
    throw A2uiValidationError(
      '$label: probability weight must be finite and >= 0.0, got $value.',
    );
  }
  return value;
}

/// Per-model temperature scaling for answer distributions.
@experimental
@immutable
final class Calibration {
  Calibration({this.temperature = 1.0}) {
    if (!temperature.isFinite || temperature <= 0.0) {
      throw A2uiValidationError(
        'Calibration temperature must be a finite positive number, '
        'got $temperature.',
      );
    }
  }

  final double temperature;

  /// Returns [probabilities] scaled by this calibration's [temperature].
  Map<String, double> apply(Map<String, double> probabilities) {
    final (double mass, double maxP) = _positiveMassAndMax(probabilities);
    if (mass <= 0.0) return Map<String, double>.from(probabilities);
    final double targetMass = math.min(mass, 1.0);
    if (temperature == 1.0 && mass <= 1.0) {
      return Map<String, double>.from(probabilities);
    }
    final double invTemp = 1.0 / temperature;
    final scaled = <String, double>{
      for (final MapEntry<String, double> entry in probabilities.entries)
        entry.key: (entry.value.isFinite && entry.value > 0.0)
            ? math.pow(entry.value / maxP, invTemp).toDouble()
            : 0.0,
    };
    final double total = scaled.values.fold(
      0.0,
      (double sum, double v) => sum + v,
    );
    if (total <= 0.0) return Map<String, double>.from(probabilities);
    return {
      for (final MapEntry<String, double> e in scaled.entries)
        e.key: e.value / total * targetMass,
    };
  }

  static (double, double) _positiveMassAndMax(
    Map<String, double> probabilities,
  ) {
    var mass = 0.0;
    var maxP = 0.0;
    for (final double p in probabilities.values) {
      if (p.isFinite && p > 0.0) {
        mass += p;
        if (p > maxP) maxP = p;
      }
    }
    return (mass, maxP);
  }
}

/// Converts a candidate distribution into the [DecisionAnswer] for [question].
@experimental
DecisionAnswer answerFromDistribution(
  DecisionQuestion question,
  DecisionDistribution dist,
) {
  if (question.kind == QuestionKind.boolean) {
    return _booleanAnswer(question, dist);
  }
  if (question.kind == QuestionKind.score) {
    return _scoreAnswer(question, dist);
  }
  return DecisionAnswer(questionId: question.id, distribution: dist);
}

DecisionAnswer _booleanAnswer(
  DecisionQuestion question,
  DecisionDistribution dist,
) {
  final Map<String, double> raw = dist.probabilities;
  final bool hasYes = raw.containsKey('yes');
  final bool hasNo = raw.containsKey('no');
  if (!hasYes && !hasNo) {
    throw A2uiValidationError(
      "Question '${question.id}': boolean distribution must include "
      "'yes' or 'no'.",
    );
  }
  final double yes = hasYes
      ? _requireValidWeight(raw['yes']!, label: "Question '${question.id}'")
      : 0.0;
  final double no = hasNo
      ? _requireValidWeight(raw['no']!, label: "Question '${question.id}'")
      : 0.0;
  final double pYes;
  if (hasYes && !hasNo && yes <= 1.0) {
    pYes = yes;
  } else if (hasNo && !hasYes && no <= 1.0) {
    pYes = 1.0 - no;
  } else {
    final double total = yes + no;
    if (!total.isFinite || total <= 0.0) {
      throw A2uiValidationError(
        "Question '${question.id}': boolean distribution has zero total mass.",
      );
    }
    pYes = yes / total;
  }
  return DecisionAnswer(
    questionId: question.id,
    distribution: DecisionDistribution(
      {'yes': pYes, 'no': 1.0 - pYes},
      calibrated: dist.calibrated,
      topLogitMargin: dist.topLogitMargin,
    ),
  );
}

DecisionAnswer _scoreAnswer(
  DecisionQuestion question,
  DecisionDistribution dist,
) {
  final weights = <double>[];
  var total = 0.0;
  for (final String level in question.options) {
    final double w = _requireValidWeight(
      dist.probabilities[level] ?? 0.0,
      label: "Question '${question.id}'",
    );
    weights.add(w);
    total += w;
  }
  if (!total.isFinite || total <= 0.0) {
    throw A2uiValidationError(
      "Question '${question.id}': score distribution has zero total mass.",
    );
  }
  final probs = <String, double>{};
  var expected = 0.0;
  for (var i = 0; i < question.options.length; i++) {
    final double p = weights[i] / total;
    probs[question.options[i]] = p;
    expected += p * i;
  }
  return DecisionAnswer(
    questionId: question.id,
    distribution: DecisionDistribution(
      probs,
      calibrated: dist.calibrated,
      topLogitMargin: dist.topLogitMargin,
    ),
    expected: expected,
  );
}

DecisionAnswer _validateAndNormalizeAnswer(
  DecisionQuestion question,
  DecisionAnswer answer,
) {
  DecisionDistribution dist = answer.distribution;
  final Set<String> allowed = question.candidates().toSet();
  var total = 0.0;
  for (final MapEntry<String, double> entry in dist.probabilities.entries) {
    if (!allowed.contains(entry.key)) {
      throw DecisionModelError(
        "Question '${question.id}': unknown candidate '${entry.key}'; "
        'expected one of ${question.candidates()}.',
        errorCode: DecisionErrorCode.decisionInvalidOption,
      );
    }
    final double prob = entry.value;
    if (!prob.isFinite || prob < 0.0 || prob > 1.0) {
      throw DecisionModelError(
        "Question '${question.id}': probability for '${entry.key}' must be "
        'a finite number in [0.0, 1.0], got $prob.',
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    total += prob;
  }
  if (!total.isFinite) {
    throw DecisionModelError(
      "Question '${question.id}': probability sum $total is not finite.",
      errorCode: DecisionErrorCode.decisionContractError,
    );
  }
  if (total > 1.0) {
    dist = DecisionDistribution(
      {
        for (final MapEntry<String, double> e in dist.probabilities.entries)
          e.key: e.value / total,
      },
      calibrated: dist.calibrated,
      topLogitMargin: dist.topLogitMargin,
    );
  }
  try {
    return answerFromDistribution(question, dist);
  } on A2uiValidationError catch (e) {
    throw DecisionModelError(
      e.message,
      errorCode: DecisionErrorCode.decisionContractError,
      cause: e,
    );
  }
}

Future<List<DecisionAnswer>> _callModelWithErrors(
  DecisionModel decisionModel,
  DecisionBatch batch,
  Duration? timeout,
) async {
  try {
    final Future<List<DecisionAnswer>> future = decisionModel(batch);
    return timeout != null ? await future.timeout(timeout) : await future;
  } on TimeoutException catch (e) {
    throw DecisionModelError(
      timeout != null
          ? 'Decision model timed out after ${formatSeconds(timeout)}.'
          : 'Decision model timed out.',
      errorCode: DecisionErrorCode.decisionTimeout,
      cause: e,
    );
  } on DecisionModelError {
    rethrow;
  } on A2uiValidationError catch (e) {
    throw DecisionModelError(
      'Decision model returned invalid data: ${e.message}',
      errorCode: DecisionErrorCode.decisionContractError,
      cause: e,
    );
  } catch (e) {
    throw DecisionModelError(
      'Decision model invocation failed: $e',
      errorCode: DecisionErrorCode.decisionBackendError,
      cause: e,
    );
  }
}

/// Invokes a [DecisionModel] callable with optional [timeout] and validation.
///
/// Throws [A2uiValidationError] if [timeout] is not positive, and
/// [DecisionModelError] with [DecisionErrorCode.decisionTimeout] when the
/// model does not answer within [timeout].
@experimental
Future<List<DecisionAnswer>> invokeDecisionModel(
  DecisionModel decisionModel,
  DecisionBatch batch, {
  Duration? timeout,
}) async {
  if (timeout != null && timeout <= Duration.zero) {
    throw A2uiValidationError(
      'timeout must be a positive Duration, got $timeout.',
    );
  }
  final List<DecisionAnswer> items = await _callModelWithErrors(
    decisionModel,
    batch,
    timeout,
  );

  final questionsById = <String, DecisionQuestion>{
    for (final DecisionQuestion q in batch.questions) q.id: q,
  };
  final byId = <String, DecisionAnswer>{};
  for (final item in items) {
    final DecisionQuestion? question = questionsById[item.questionId];
    if (question == null) {
      throw DecisionModelError(
        "Decision model returned unexpected questionId '${item.questionId}'.",
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    if (byId.containsKey(item.questionId)) {
      throw DecisionModelError(
        "Decision model returned duplicate answer for '${item.questionId}'.",
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    byId[item.questionId] = _validateAndNormalizeAnswer(question, item);
  }

  final List<String> missing = [
    for (final String id in questionsById.keys)
      if (!byId.containsKey(id)) id,
  ]..sort();
  if (missing.isNotEmpty) {
    throw DecisionModelError(
      'Decision model omitted answers for questions: $missing.',
      errorCode: DecisionErrorCode.decisionContractError,
    );
  }
  return List<DecisionAnswer>.unmodifiable([
    for (final DecisionQuestion q in batch.questions) byId[q.id]!,
  ]);
}
