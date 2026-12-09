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
 * Deterministic offline `MockDecisionModel` for tests and local evaluation.
 */

import {A2uiValidationError} from '@a2ui/agent';

import {isPlainObject} from './internal.js';
import {
  DecisionAnswer,
  type DecisionBatch,
  DecisionDistribution,
  type DecisionModel,
  type DecisionQuestion,
  QuestionKind,
} from './models.js';
import {
  answerFromDistribution,
  booleanAnswer,
  normalizeProbabilities,
  scoreAnswer,
} from './runtime.js';

const TOKEN_RE = /[a-z0-9]+/g;
const CAMEL_BOUNDARY_RE = /([a-z0-9])([A-Z])/g;
const BOOLEAN_COMPLEMENT: Readonly<Record<string, string>> = {yes: 'no', no: 'yes'};

export type ScriptedAnswerSpec =
  | DecisionAnswer
  | number
  | string
  | readonly [string, number]
  | Readonly<Record<string, number>>;

function tokenize(text: string): Set<string> {
  const expanded = text.replace(CAMEL_BOUNDARY_RE, '$1 $2').toLowerCase();
  return new Set(expanded.match(TOKEN_RE) ?? []);
}

function extractContextTokens(context: Readonly<Record<string, unknown>>): Set<string> {
  const tokens = new Set<string>();
  const addTokens = (text: string) => {
    for (const tok of tokenize(text)) tokens.add(tok);
  };
  for (const [key, value] of Object.entries(context)) {
    addTokens(key);
    if (typeof value === 'string') {
      addTokens(value);
    } else if (Array.isArray(value)) {
      for (const item of value) addTokens(String(item));
    } else if (isPlainObject(value)) {
      for (const [subK, subV] of Object.entries(value)) {
        addTokens(subK);
        addTokens(String(subV));
      }
    }
  }
  return tokens;
}

function scoreCandidate(
  candidate: string,
  promptLower: string,
  promptTokens: ReadonlySet<string>,
  contextTokens: ReadonlySet<string>,
): number {
  const candLower = candidate.toLowerCase();
  const candTokens = tokenize(candidate);
  let total = candLower && promptLower.includes(candLower) ? 4.0 : 0.0;
  for (const tok of candTokens) {
    if (promptTokens.has(tok)) {
      total += 2.0;
    } else if (
      tok.length >= 4 &&
      [...promptTokens].some(pt => pt.length >= 4 && (pt.startsWith(tok) || tok.startsWith(pt)))
    ) {
      total += 1.5;
    }
    if (contextTokens.has(tok)) {
      total += 1.0;
    }
  }
  return total;
}

function mappingProbabilities(
  question: DecisionQuestion,
  rawProbs: Readonly<Record<string, unknown>>,
): Record<string, number> {
  const entries = Object.entries(rawProbs);
  if (question.kind === QuestionKind.BOOLEAN && entries.length === 1) {
    const [label, value] = entries[0];
    const other = BOOLEAN_COMPLEMENT[label];
    if (other !== undefined && typeof value === 'number' && Number.isFinite(value)) {
      const pLabel = Math.min(Math.max(value, 0.0), 1.0);
      return {[label]: pLabel, [other]: 1.0 - pLabel};
    }
  }
  return normalizeProbabilities(rawProbs, question.candidates());
}

function choiceOptionProbabilities(
  chosen: string,
  probability: number,
  candidates: readonly string[],
): Record<string, number> {
  if (!candidates.includes(chosen)) {
    throw new A2uiValidationError(
      `Scripted option '${chosen}' is not among ${JSON.stringify(candidates)}.`,
    );
  }
  if (!Number.isFinite(probability) || probability < 0.0 || probability > 1.0) {
    throw new A2uiValidationError(
      `Scripted option probability must be in [0.0, 1.0], got ${probability}.`,
    );
  }
  const others = candidates.filter(c => c !== chosen);
  if (others.length === 0) {
    return {[chosen]: 1.0};
  }
  const rest = (1.0 - probability) / others.length;
  const out: Record<string, number> = {};
  for (const c of candidates) {
    out[c] = c === chosen ? probability : rest;
  }
  return out;
}

function scoreExpectedProbabilities(
  expected: number,
  levels: readonly string[],
): Record<string, number> {
  if (!Number.isFinite(expected)) {
    throw new A2uiValidationError(`Scripted score expected value must be finite, got ${expected}.`);
  }
  const top = levels.length - 1;
  const clamped = Math.min(Math.max(expected, 0.0), top);
  const low = Math.min(Math.floor(clamped), top);
  const high = Math.min(low + 1, top);
  const weightHigh = clamped - low;
  const probs: Record<string, number> = {};
  for (const level of levels) probs[level] = 0.0;
  probs[levels[low]] += 1.0 - weightHigh;
  probs[levels[high]] += weightHigh;
  return probs;
}

export interface MockDecisionModelOptions {
  readonly scripted?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly scriptedAnswers?: Readonly<Record<string, ScriptedAnswerSpec>>;
  readonly scorer?: (question: DecisionQuestion) => DecisionDistribution;
  readonly calibrated?: boolean;
  readonly defaultLogitMargin?: number;
  readonly modelId?: string;
  /** Whether `call` appends each batch to `batches`. Defaults to true. */
  readonly recordBatches?: boolean;
}

/**
 * Deterministic offline `DecisionModel` for tests and local evaluation.
 */
export class MockDecisionModel {
  private readonly _scripted: Readonly<Record<string, Readonly<Record<string, number>>>>;
  private readonly _scriptedAnswers: Readonly<Record<string, ScriptedAnswerSpec>>;
  private readonly _scorer?: (question: DecisionQuestion) => DecisionDistribution;
  private readonly _calibrated: boolean;
  private readonly _defaultLogitMargin: number;
  readonly modelId: string;
  readonly batches: DecisionBatch[] = [];
  private readonly _recordBatches: boolean;

  constructor(options: MockDecisionModelOptions = {}) {
    this._scripted = options.scripted ?? {};
    this._scriptedAnswers = options.scriptedAnswers ?? {};
    this._scorer = options.scorer;
    this._calibrated = options.calibrated ?? true;
    this._defaultLogitMargin = options.defaultLogitMargin ?? 2.5;
    this.modelId = options.modelId ?? 'mock';
    this._recordBatches = options.recordBatches ?? true;
  }

  /** Returns a `DecisionModel` callable bound to this mock instance. */
  asModel(): DecisionModel {
    return batch => this.call(batch);
  }

  async call(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    if (this._recordBatches) this.batches.push(batch);
    const effectiveContext: Record<string, unknown> = {...batch.sharedContext};
    if (batch.state !== null) effectiveContext.state = batch.state;
    if (batch.instructions !== null) effectiveContext.instructions = batch.instructions;
    if (batch.conversation.length > 0) {
      effectiveContext.conversation = batch.conversation.map(t => `${t.role}: ${t.content}`);
    }
    return batch.questions.map(q => this.answerQuestion(q, effectiveContext));
  }

  private distribution(probabilities: Readonly<Record<string, number>>): DecisionDistribution {
    return new DecisionDistribution(probabilities, {
      calibrated: this._calibrated,
      topLogitMargin: this._defaultLogitMargin,
    });
  }

  private lookupScriptedEntry(
    question: DecisionQuestion,
  ): Readonly<Record<string, number>> | undefined {
    const task = question.task;
    return (
      this._scripted[question.id] ??
      this._scripted[`${task}:${question.prompt}`] ??
      this._scripted[task]
    );
  }

  private scriptedProbabilities(
    question: DecisionQuestion,
    spec: Exclude<ScriptedAnswerSpec, DecisionAnswer>,
  ): Record<string, number> {
    const candidates = question.candidates();
    if (Array.isArray(spec)) {
      return choiceOptionProbabilities(String(spec[0]), Number(spec[1]), candidates);
    }
    if (isPlainObject(spec)) {
      return mappingProbabilities(question, spec);
    }
    if (typeof spec === 'string') {
      return choiceOptionProbabilities(spec, 0.9, candidates);
    }
    if (typeof spec === 'number') {
      if (question.kind === QuestionKind.BOOLEAN) {
        const pYes = Math.min(Math.max(spec, 0.0), 1.0);
        return {yes: pYes, no: 1.0 - pYes};
      }
      if (question.kind === QuestionKind.SCORE) {
        return scoreExpectedProbabilities(spec, question.options);
      }
      throw new A2uiValidationError(
        `Numeric scriptedAnswers value ${spec} requires boolean or score question, got ${question.kind}.`,
      );
    }
    throw new A2uiValidationError(`Unsupported scriptedAnswers spec for '${question.id}'.`);
  }

  private answerQuestion(
    question: DecisionQuestion,
    sharedContext: Readonly<Record<string, unknown>>,
  ): DecisionAnswer {
    const spec = this._scriptedAnswers[question.id];
    if (spec instanceof DecisionAnswer) {
      if (spec.questionId !== question.id) {
        throw new A2uiValidationError(
          `Scripted DecisionAnswer.questionId '${spec.questionId}' does not match '${question.id}'.`,
        );
      }
      return spec;
    }
    if (spec !== undefined) {
      return answerFromDistribution(
        question,
        this.distribution(this.scriptedProbabilities(question, spec)),
      );
    }
    if (this._scorer) {
      const scored = this._scorer(question);
      const normalized = normalizeProbabilities(scored.probabilities, question.candidates());
      return answerFromDistribution(
        question,
        new DecisionDistribution(normalized, {
          calibrated: scored.calibrated,
          topLogitMargin: scored.topLogitMargin,
        }),
      );
    }
    const entry = this.lookupScriptedEntry(question);
    if (entry !== undefined) {
      return answerFromDistribution(
        question,
        this.distribution(mappingProbabilities(question, entry)),
      );
    }
    return this.heuristicAnswer(question, sharedContext);
  }

  private heuristicAnswer(
    question: DecisionQuestion,
    sharedContext: Readonly<Record<string, unknown>>,
  ): DecisionAnswer {
    if (question.kind === QuestionKind.BOOLEAN) {
      return booleanAnswer(question, this.distribution({yes: 0.5, no: 0.5}));
    }
    if (question.kind === QuestionKind.SCORE) {
      const midpoint = (question.options.length - 1) / 2.0;
      return scoreAnswer(
        question,
        this.distribution(scoreExpectedProbabilities(midpoint, question.options)),
      );
    }
    const candidates = question.candidates();
    const probs = this.heuristicProbabilities(question.prompt, candidates, {
      ...sharedContext,
      ...question.context,
    });
    return answerFromDistribution(question, this.distribution(probs));
  }

  private heuristicProbabilities(
    prompt: string,
    candidates: readonly string[],
    context: Readonly<Record<string, unknown>>,
  ): Record<string, number> {
    if (candidates.length <= 1) {
      return candidates.length === 1 ? {[candidates[0]]: 1.0} : {};
    }
    const promptLower = prompt.toLowerCase();
    const promptTokens = tokenize(prompt);
    const contextTokens = extractContextTokens(context);
    const n = candidates.length;
    const rawScores = candidates.map(
      (candidate, idx) =>
        [
          candidate,
          scoreCandidate(candidate, promptLower, promptTokens, contextTokens) + (n - idx) * 0.01,
        ] as const,
    );
    let bestCandidate = rawScores[0][0];
    let bestScore = rawScores[0][1];
    for (const [cand, s] of rawScores) {
      if (s > bestScore) {
        bestScore = s;
        bestCandidate = cand;
      }
    }
    const weights: Record<string, number> = {};
    for (const [candidate, s] of rawScores) {
      weights[candidate] =
        candidate === bestCandidate ? 9.0 * (1.0 + s) : (1.0 + s * 0.1) / (n - 1);
    }
    return normalizeProbabilities(weights, candidates);
  }
}
