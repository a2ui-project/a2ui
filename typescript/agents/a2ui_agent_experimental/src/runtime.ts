/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Production runtime helpers for invoking and calibrating `DecisionModel` callables.
 */

import {A2uiValidationError} from '@a2ui/agent';

import {
  DecisionAnswer,
  type DecisionBatch,
  DecisionDistribution,
  type DecisionModel,
  DecisionModelError,
  type DecisionQuestion,
  QuestionKind,
} from './models.js';

function safeNonnegFloat(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0.0) {
    return 0.0;
  }
  return value;
}

export function normalizeProbabilities(
  rawProbs: Readonly<Record<string, unknown>>,
  candidates: readonly string[],
): Record<string, number> {
  if (candidates.length === 0) {
    return {};
  }
  const filtered: Record<string, number> = {};
  let total = 0.0;
  for (const c of candidates) {
    const val = safeNonnegFloat(rawProbs[c]);
    filtered[c] = val;
    total += val;
  }
  if (total <= 0.0) {
    return filtered;
  }
  if (total <= 1.0 + 1e-6) {
    return filtered;
  }
  const out: Record<string, number> = {};
  for (const [c, val] of Object.entries(filtered)) {
    out[c] = val / total;
  }
  return out;
}

function requireValidWeight(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.0) {
    throw new A2uiValidationError(
      `${label}: probability weight must be finite and >= 0.0, got ${String(value)}.`,
    );
  }
  return value;
}

/**
 * Per-model temperature scaling for answer distributions.
 */
export class Calibration {
  readonly temperature: number;

  constructor(temperature = 1.0) {
    if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature <= 0.0) {
      throw new A2uiValidationError(
        `Calibration temperature must be a finite positive number, got ${String(temperature)}.`,
      );
    }
    this.temperature = temperature;
    Object.freeze(this);
  }

  apply(probabilities: Readonly<Record<string, number>>): Record<string, number> {
    let mass = 0.0;
    let maxP = 0.0;
    for (const p of Object.values(probabilities)) {
      if (Number.isFinite(p) && p > 0.0) {
        mass += p;
        if (p > maxP) maxP = p;
      }
    }
    if (mass <= 0.0) {
      return {...probabilities};
    }
    const targetMass = Math.min(mass, 1.0);
    if (this.temperature === 1.0 && mass <= 1.0) {
      return {...probabilities};
    }
    const invTemp = 1.0 / this.temperature;
    const scaled: Record<string, number> = {};
    let total = 0.0;
    for (const [option, p] of Object.entries(probabilities)) {
      const val = Number.isFinite(p) && p > 0.0 ? Math.pow(p / maxP, invTemp) : 0.0;
      scaled[option] = val;
      total += val;
    }
    if (total <= 0.0) {
      return {...probabilities};
    }
    const out: Record<string, number> = {};
    for (const [option, value] of Object.entries(scaled)) {
      out[option] = (value / total) * targetMass;
    }
    return out;
  }
}

export function booleanAnswer(
  question: DecisionQuestion,
  dist: DecisionDistribution,
): DecisionAnswer {
  const raw = dist.probabilities;
  const hasYes = Object.hasOwn(raw, 'yes');
  const hasNo = Object.hasOwn(raw, 'no');
  if (!hasYes && !hasNo) {
    throw new A2uiValidationError(
      `Question '${question.id}': boolean distribution must include 'yes' or 'no'.`,
    );
  }
  const yes = hasYes ? requireValidWeight(raw.yes, `Question '${question.id}'`) : 0.0;
  const no = hasNo ? requireValidWeight(raw.no, `Question '${question.id}'`) : 0.0;
  let pYes: number;
  if (hasYes && !hasNo && yes <= 1.0) {
    pYes = yes;
  } else if (hasNo && !hasYes && no <= 1.0) {
    pYes = 1.0 - no;
  } else {
    const total = yes + no;
    if (!Number.isFinite(total) || total <= 0.0) {
      throw new A2uiValidationError(
        `Question '${question.id}': boolean distribution has zero total mass.`,
      );
    }
    pYes = yes / total;
  }
  return new DecisionAnswer({
    questionId: question.id,
    distribution: new DecisionDistribution(
      {yes: pYes, no: 1.0 - pYes},
      {calibrated: dist.calibrated, topLogitMargin: dist.topLogitMargin},
    ),
  });
}

export function scoreAnswer(
  question: DecisionQuestion,
  dist: DecisionDistribution,
): DecisionAnswer {
  const weights = question.options.map(level =>
    requireValidWeight(dist.probabilities[level] ?? 0.0, `Question '${question.id}'`),
  );
  const total = weights.reduce((acc, w) => acc + w, 0.0);
  if (!Number.isFinite(total) || total <= 0.0) {
    throw new A2uiValidationError(
      `Question '${question.id}': score distribution has zero total mass.`,
    );
  }
  const probs: Record<string, number> = {};
  let expected = 0.0;
  for (let idx = 0; idx < question.options.length; idx++) {
    const p = weights[idx] / total;
    probs[question.options[idx]] = p;
    expected += p * idx;
  }
  return new DecisionAnswer({
    questionId: question.id,
    distribution: new DecisionDistribution(probs, {
      calibrated: dist.calibrated,
      topLogitMargin: dist.topLogitMargin,
    }),
    expected,
  });
}

/**
 * Converts a candidate distribution into the `DecisionAnswer` for `question`.
 */
export function answerFromDistribution(
  question: DecisionQuestion,
  dist: DecisionDistribution,
): DecisionAnswer {
  if (question.kind === QuestionKind.BOOLEAN) {
    return booleanAnswer(question, dist);
  }
  if (question.kind === QuestionKind.SCORE) {
    return scoreAnswer(question, dist);
  }
  return new DecisionAnswer({questionId: question.id, distribution: dist});
}

function validateTimeout(timeoutSeconds?: number | null): number | null {
  if (timeoutSeconds === undefined || timeoutSeconds === null) {
    return null;
  }
  if (
    typeof timeoutSeconds !== 'number' ||
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0.0
  ) {
    throw new A2uiValidationError(
      `timeoutSeconds must be a finite positive number, got ${String(timeoutSeconds)}.`,
    );
  }
  return timeoutSeconds;
}

function validateAndNormalizeAnswer(
  question: DecisionQuestion,
  answer: DecisionAnswer,
): DecisionAnswer {
  let dist = answer.distribution;
  if (!(dist instanceof DecisionDistribution)) {
    throw new DecisionModelError(
      `Question '${question.id}': answer.distribution must be a DecisionDistribution.`,
      {code: 'DECISION_CONTRACT_ERROR'},
    );
  }
  const allowed = new Set(question.candidates());
  let total = 0.0;
  for (const [label, prob] of Object.entries(dist.probabilities)) {
    if (!allowed.has(label)) {
      throw new DecisionModelError(
        `Question '${question.id}': unknown candidate '${label}'; expected one of ${JSON.stringify(question.candidates())}.`,
        {code: 'DECISION_INVALID_OPTION'},
      );
    }
    if (typeof prob !== 'number' || !Number.isFinite(prob) || prob < 0.0 || prob > 1.0) {
      throw new DecisionModelError(
        `Question '${question.id}': probability for '${label}' must be in [0.0, 1.0], got ${String(prob)}.`,
        {code: 'DECISION_CONTRACT_ERROR'},
      );
    }
    total += prob;
  }
  if (total > 1.0) {
    const normalized: Record<string, number> = {};
    for (const [label, prob] of Object.entries(dist.probabilities)) {
      normalized[label] = prob / total;
    }
    dist = new DecisionDistribution(normalized, {
      calibrated: dist.calibrated,
      topLogitMargin: dist.topLogitMargin,
    });
  }
  try {
    return answerFromDistribution(question, dist);
  } catch (err) {
    if (err instanceof A2uiValidationError) {
      throw new DecisionModelError(err.message, {code: 'DECISION_CONTRACT_ERROR', cause: err});
    }
    throw err;
  }
}

async function awaitWithOptionalTimeout<T>(
  promise: Promise<T>,
  timeoutSeconds: number | null,
): Promise<T> {
  if (timeoutSeconds === null) {
    return await promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new DecisionModelError(`Decision model timed out after ${timeoutSeconds}s.`, {
              code: 'DECISION_TIMEOUT',
            }),
          );
        }, timeoutSeconds * 1000);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Invokes a `DecisionModel` callable with optional timeout and contract validation.
 */
export async function invokeDecisionModel(
  decisionModel: DecisionModel,
  batch: DecisionBatch,
  options: {timeoutSeconds?: number | null} = {},
): Promise<readonly DecisionAnswer[]> {
  const effectiveTimeout = validateTimeout(options.timeoutSeconds);
  let rawAnswers: readonly DecisionAnswer[];
  try {
    rawAnswers = await awaitWithOptionalTimeout(
      Promise.resolve(decisionModel(batch)),
      effectiveTimeout,
    );
  } catch (err) {
    if (err instanceof DecisionModelError) {
      throw err;
    }
    if (err instanceof A2uiValidationError) {
      throw new DecisionModelError(`Decision model returned invalid data: ${err.message}`, {
        code: 'DECISION_CONTRACT_ERROR',
        cause: err,
      });
    }
    throw new DecisionModelError(`Decision model invocation failed: ${String(err)}`, {
      code: 'DECISION_BACKEND_ERROR',
      cause: err,
    });
  }

  if (!Array.isArray(rawAnswers)) {
    throw new DecisionModelError('Decision model must return an array of DecisionAnswer objects.', {
      code: 'DECISION_CONTRACT_ERROR',
    });
  }

  const questionsById = new Map(batch.questions.map(q => [q.id, q]));
  const byId = new Map<string, DecisionAnswer>();
  for (const item of rawAnswers) {
    if (!(item instanceof DecisionAnswer)) {
      throw new DecisionModelError('Decision model returned non-DecisionAnswer item.', {
        code: 'DECISION_CONTRACT_ERROR',
      });
    }
    const question = questionsById.get(item.questionId);
    if (!question) {
      throw new DecisionModelError(
        `Decision model returned unexpected questionId '${item.questionId}'.`,
        {code: 'DECISION_CONTRACT_ERROR'},
      );
    }
    if (byId.has(item.questionId)) {
      throw new DecisionModelError(
        `Decision model returned duplicate answer for '${item.questionId}'.`,
        {code: 'DECISION_CONTRACT_ERROR'},
      );
    }
    byId.set(item.questionId, validateAndNormalizeAnswer(question, item));
  }

  const missing = [...questionsById.keys()].filter(id => !byId.has(id)).sort();
  if (missing.length > 0) {
    throw new DecisionModelError(
      `Decision model omitted answers for questions: ${JSON.stringify(missing)}.`,
      {code: 'DECISION_CONTRACT_ERROR'},
    );
  }
  return Object.freeze(batch.questions.map(q => byId.get(q.id)!));
}
