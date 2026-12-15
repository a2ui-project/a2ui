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
 * HTTP decision-model adapters (`JevDecisionAdapter`, `GeminiDecisionAdapter`,
 * `StepZeroLogprobAdapter`), `RecordingBackend`, `PlaygroundMockBackend`, and
 * `createPlaygroundModel` factory using native `fetch`.
 */

import {readFileSync} from 'fs';
import {dirname, resolve} from 'path';
import {fileURLToPath} from 'url';

import {
  answerFromDistribution,
  Calibration,
  type DecisionAnswer,
  type DecisionBatch,
  DecisionDistribution,
  type DecisionModel,
  DecisionModelError,
  type DecisionQuestion,
  QuestionKind,
} from '@a2ui/agent-experimental';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_GEMINI_DECISIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const DEFAULT_GEMINI_MODEL = 'gemini-decision-1';
const DEFAULT_JEV_MODEL = 'jev-1.14.0';
const DEFAULT_TIMEOUT_MS = 30_000;

function validateEndpointUrl(endpointUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw new RangeError(`Invalid endpointUrl '${endpointUrl}': must be a valid http(s) URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError(
      `Invalid endpointUrl '${endpointUrl}': only http: and https: protocols are allowed.`,
    );
  }
  return endpointUrl;
}

function validateTimeoutMs(timeoutMs: number | undefined): number {
  const resolved = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(resolved) || resolved <= 0) {
    throw new RangeError(`timeoutMs must be a positive finite number, got ${String(resolved)}.`);
  }
  return resolved;
}

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError';
}

async function postJsonObject(params: {
  fetchImpl: FetchLike;
  endpointUrl: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  timeoutMs: number;
  backendKind: BackendKind;
}): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await params.fetchImpl(params.endpointUrl, {
      method: 'POST',
      headers: params.headers,
      body: JSON.stringify(params.body),
      signal: AbortSignal.timeout(params.timeoutMs),
    });
  } catch (err) {
    if (err instanceof DecisionModelError) throw err;
    const isTimeout = isTimeoutError(err);
    const detail = err instanceof Error ? err.message : String(err);
    throw new DecisionModelError(
      isTimeout
        ? `${params.backendKind} request timed out after ${params.timeoutMs}ms.`
        : `${params.backendKind} request failed: ${detail}`,
      {
        code: isTimeout ? 'DECISION_TIMEOUT' : 'DECISION_BACKEND_ERROR',
        cause: err,
      },
    );
  }
  if (!response.ok) {
    throw new DecisionModelError(
      `${params.backendKind} request failed with HTTP ${response.status}.`,
      {code: 'DECISION_BACKEND_ERROR'},
    );
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new DecisionModelError(`${params.backendKind} returned invalid JSON: ${detail}`, {
      code: 'DECISION_CONTRACT_ERROR',
      cause: err,
    });
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DecisionModelError(`${params.backendKind} response body must be a JSON object.`, {
      code: 'DECISION_CONTRACT_ERROR',
    });
  }
  return parsed as Record<string, unknown>;
}

export type DecisionWireFormat = 'native' | 'gemini_decisions' | 'systemone';
export type BackendKind = 'mock' | 'gemini' | 'jev' | 'step0';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

let cachedProfiles: Readonly<Record<string, {temperature?: number}>> | null = null;

export function loadCalibrationProfile(profileKey: string): Calibration {
  if (cachedProfiles === null) {
    try {
      // Works both from `src/` (vitest) and `dist/src/` (compiled JS).
      const candidates = [
        resolve(THIS_DIR, '../calibration_profiles.json'),
        resolve(THIS_DIR, '../../calibration_profiles.json'),
      ];
      let raw: string | null = null;
      for (const path of candidates) {
        try {
          raw = readFileSync(path, 'utf8');
          break;
        } catch {
          // Try next candidate path.
        }
      }
      cachedProfiles = raw ? (JSON.parse(raw) as Record<string, {temperature?: number}>) : {};
    } catch {
      cachedProfiles = {};
    }
  }
  const entry = cachedProfiles[profileKey];
  if (entry && typeof entry.temperature === 'number' && entry.temperature > 0) {
    return new Calibration(entry.temperature);
  }
  return new Calibration(1.0);
}

function formatBatchState(batch: DecisionBatch): string {
  const sections: string[] = [];
  if (batch.instructions) sections.push(`Instructions: ${batch.instructions}`);
  if (batch.conversation.length > 0) {
    sections.push(
      `Conversation:\n${batch.conversation.map(t => `${t.role}: ${t.content}`).join('\n')}`,
    );
  }
  if (batch.state !== null) sections.push(batch.state);
  if (Object.keys(batch.sharedContext).length > 0) {
    sections.push(
      Object.entries(batch.sharedContext)
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join('. '),
    );
  }
  return sections.filter(Boolean).join('\n\n') || '(no context)';
}

function serializeNativeQuestion(question: DecisionQuestion): Record<string, unknown> {
  const entry: Record<string, unknown> = {
    id: question.id,
    kind: question.kind,
    task: question.task,
    prompt: question.prompt,
    candidates: [...question.candidates()],
  };
  if (question.options.length > 0) entry.options = [...question.options];
  if (question.optionTexts.length > 0) entry.option_texts = [...question.optionTexts];
  if (Object.keys(question.context).length > 0) entry.context = {...question.context};
  if (question.kind === QuestionKind.CHOICE) entry.allow_none = question.allowNone;
  return entry;
}

function serializeSystemoneChoiceCriteria(question: DecisionQuestion): Record<string, string> {
  const descMap = new Map<string, string>();
  for (let i = 0; i < question.options.length; i++) {
    const txt = question.optionTexts[i];
    if (txt) descMap.set(question.options[i], txt);
  }
  const candDescs = question.context.candidate_descriptions;
  if (candDescs && typeof candDescs === 'object' && !Array.isArray(candDescs)) {
    for (const [k, v] of Object.entries(candDescs as Record<string, unknown>)) {
      if (v) descMap.set(k, String(v));
    }
  }
  const criteria: Record<string, string> = {};
  for (const c of question.candidates()) {
    criteria[c] = descMap.get(c) ?? (c === 'none' ? 'None of the above' : `Candidate option: ${c}`);
  }
  return criteria;
}

function serializeSystemoneScoreCriteria(question: DecisionQuestion): string[] {
  if (question.optionTexts.length > 0 && question.optionTexts.length === question.options.length) {
    return question.options.map((lvl, i) =>
      question.optionTexts[i] ? `${lvl}: ${question.optionTexts[i]}` : String(lvl),
    );
  }
  return question.options.map(String);
}

function serializeGeminiQuestion(
  question: DecisionQuestion,
  geminiDecisions = true,
): Record<string, unknown> {
  if (question.kind === QuestionKind.BOOLEAN) {
    const spec: Record<string, unknown> = {
      type: 'noul',
      instructions: question.prompt,
    };
    const trueKey = geminiDecisions ? 'true_description' : 'true';
    const falseKey = geminiDecisions ? 'false_description' : 'false';
    const criteria: Record<string, string> = {};
    if (question.context.yes) criteria[trueKey] = String(question.context.yes);
    if (question.context.no) criteria[falseKey] = String(question.context.no);
    if (Object.keys(criteria).length > 0) {
      spec.criteria = criteria;
    }
    return spec;
  }
  if (question.kind === QuestionKind.SCORE) {
    return {
      type: 'score',
      instructions: question.prompt,
      criteria: serializeSystemoneScoreCriteria(question),
    };
  }
  return {
    type: 'choice',
    instructions: question.prompt,
    criteria: serializeSystemoneChoiceCriteria(question),
  };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function positiveMass(value: unknown): number {
  const num = finiteNumber(value);
  return num !== null && num > 0 ? num : 0;
}

function hasPositiveMass(raw: Record<string, unknown>, candidates: readonly string[]): boolean {
  return candidates.some(c => positiveMass(raw[c]) > 0);
}

/**
 * Normalizes `raw` over `candidates`, throwing when no candidate carries positive mass.
 *
 * Fabricating a uniform distribution here would silently pass `0.5` boolean gates, so an
 * empty or zero-sum response is a contract violation rather than an uninformative answer.
 */
function normalizeCandidateProbs(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): Record<string, number> {
  const probs: Record<string, number> = {};
  let total = 0;
  for (const c of candidates) {
    const num = positiveMass(raw[c]);
    probs[c] = num;
    total += num;
  }
  if (total === 0 && candidates.length > 0) {
    throw new DecisionModelError(
      'Decision response contained no usable positive candidate probabilities.',
      {code: 'DECISION_CONTRACT_ERROR'},
    );
  }
  for (const c of candidates) {
    probs[c] = probs[c] / total;
  }
  return probs;
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractAnswerEntry(
  rawAnswers: unknown,
  questionId: string,
  index: number,
  options: {wireId?: string; allowFallbackQ?: boolean} = {},
): Record<string, unknown> | null {
  if (isRecordObject(rawAnswers)) {
    if (options.wireId && isRecordObject(rawAnswers[options.wireId])) {
      return rawAnswers[options.wireId] as Record<string, unknown>;
    }
    if (isRecordObject(rawAnswers[questionId])) {
      return rawAnswers[questionId] as Record<string, unknown>;
    }
    if (options.allowFallbackQ && isRecordObject(rawAnswers.q)) {
      return rawAnswers.q as Record<string, unknown>;
    }
    return null;
  }
  if (!Array.isArray(rawAnswers)) return null;
  for (const elem of rawAnswers) {
    if (
      isRecordObject(elem) &&
      (elem.id === questionId ||
        elem.question_id === questionId ||
        (options.wireId !== undefined &&
          (elem.id === options.wireId || elem.question_id === options.wireId)))
    ) {
      return elem;
    }
  }
  const indexed = rawAnswers[index];
  if (isRecordObject(indexed) && indexed.id == null && indexed.question_id == null) {
    return indexed;
  }
  return null;
}

function booleanProbsFromYes(pYes: number): Record<string, number> {
  const clamped = clampUnit(pYes);
  return {yes: clamped, no: 1 - clamped};
}

/**
 * Reads a boolean `probabilities` map, deriving the complement when only one side is present.
 */
function booleanProbsFromMap(probabilities: Record<string, unknown>): Record<string, unknown> {
  const pYes = finiteNumber(probabilities.yes ?? probabilities.true);
  const pNo = finiteNumber(probabilities.no ?? probabilities.false);
  if (pYes !== null && pNo === null) return booleanProbsFromYes(pYes);
  if (pNo !== null && pYes === null) return booleanProbsFromYes(1 - pNo);
  return {yes: pYes ?? 0, no: pNo ?? 0};
}

function booleanRawProbs(entry: Record<string, unknown>): Record<string, unknown> {
  for (const key of ['noul', 'probability', 'yes'] as const) {
    const val = finiteNumber(entry[key]);
    if (val !== null) return booleanProbsFromYes(val);
  }
  return isRecordObject(entry.probabilities) ? booleanProbsFromMap(entry.probabilities) : {};
}

function scoreRawProbs(
  question: DecisionQuestion,
  probabilities: unknown,
): Record<string, unknown> {
  const rawProbs: Record<string, unknown> = {};
  if (Array.isArray(probabilities)) {
    question.options.forEach((level, i) => {
      if (i < probabilities.length) rawProbs[level] = probabilities[i];
    });
  } else if (isRecordObject(probabilities)) {
    question.options.forEach((level, i) => {
      const val = level in probabilities ? probabilities[level] : probabilities[String(i)];
      if (val !== undefined) rawProbs[level] = val;
    });
  }
  return rawProbs;
}

/**
 * Builds a `SCORE` distribution whose expected level index equals the scalar `score` or
 * `expected` field, splitting mass linearly between the two nearest levels.
 *
 * The runtime recomputes `expected` from the distribution, so the scalar has to be encoded in
 * the distribution itself to survive validation.
 */
function scoreProbsFromScalar(
  question: DecisionQuestion,
  entry: Record<string, unknown>,
): Record<string, number> | null {
  const scalar = finiteNumber(entry.score) ?? finiteNumber(entry.expected);
  const levels = question.options;
  if (scalar === null || levels.length === 0) return null;
  const position = Math.min(levels.length - 1, Math.max(0, scalar));
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const probs: Record<string, number> = Object.fromEntries(levels.map(level => [level, 0]));
  if (lower === upper) {
    probs[levels[lower]] = 1;
  } else {
    probs[levels[lower]] = upper - position;
    probs[levels[upper]] = position - lower;
  }
  return probs;
}

function rawProbsForQuestion(
  question: DecisionQuestion,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  if (question.kind === QuestionKind.BOOLEAN) return booleanRawProbs(entry);
  if (question.kind === QuestionKind.SCORE) return scoreRawProbs(question, entry.probabilities);
  return isRecordObject(entry.probabilities) ? entry.probabilities : {};
}

function parseAnswerEntry(
  question: DecisionQuestion,
  entry: Record<string, unknown>,
  calibration: Calibration,
): DecisionAnswer {
  const candidates = question.candidates();
  const rawProbs = rawProbsForQuestion(question, entry);
  const scalarProbs =
    question.kind === QuestionKind.SCORE && !hasPositiveMass(rawProbs, candidates)
      ? scoreProbsFromScalar(question, entry)
      : null;
  const probs = scalarProbs ?? calibration.apply(normalizeCandidateProbs(rawProbs, candidates));
  return answerFromDistribution(
    question,
    new DecisionDistribution(probs, {
      calibrated: true,
      topLogitMargin: finiteNumber(entry.top_logit_margin),
    }),
  );
}

function singleCandidateAnswer(question: DecisionQuestion): DecisionAnswer {
  const cands = question.candidates();
  const probs: Record<string, number> = cands.length > 0 ? {[cands[0]]: 1.0} : {};
  return answerFromDistribution(
    question,
    new DecisionDistribution(probs, {calibrated: true, topLogitMargin: cands.length > 0 ? 10 : 0}),
  );
}

function extractServerLatencyMs(envelope: Record<string, unknown>): number | null {
  const raw = envelope.ms ?? envelope.model_ms;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return null;
}

export interface DecisionCallResult {
  readonly answers: readonly DecisionAnswer[];
  readonly latencyMs: number;
  readonly wireRequest: Record<string, unknown> | null;
}

export interface JevDecisionAdapterOptions {
  readonly endpointUrl: string;
  readonly model?: string;
  readonly wireFormat?: DecisionWireFormat;
  readonly apiKey?: string;
  readonly calibration?: Calibration;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}

/**
 * HTTP DecisionModel adapter targeting Jev (`/v1/decisions` or `/v1/systemone`).
 */
export class JevDecisionAdapter {
  readonly backendKind: BackendKind;
  readonly endpointUrl: string;
  readonly modelId: string;
  readonly wireFormat: DecisionWireFormat;
  readonly calibration: Calibration;
  readonly timeoutMs: number;
  protected readonly apiKey?: string;
  protected readonly fetchImpl: FetchLike;

  constructor(options: JevDecisionAdapterOptions) {
    this.wireFormat = options.wireFormat ?? 'native';
    this.backendKind = this.wireFormat === 'gemini_decisions' ? 'gemini' : 'jev';
    this.endpointUrl = validateEndpointUrl(options.endpointUrl);
    this.modelId = options.model ?? DEFAULT_JEV_MODEL;
    this.apiKey = options.apiKey;
    this.calibration =
      options.calibration ?? loadCalibrationProfile(`${this.backendKind}/${this.modelId}`);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = validateTimeoutMs(options.timeoutMs);
  }

  serializeBatch(batch: DecisionBatch): Record<string, unknown> {
    if (this.wireFormat === 'gemini_decisions' || this.wireFormat === 'systemone') {
      const isGemini = this.wireFormat === 'gemini_decisions';
      const wireQuestions: Record<string, Record<string, unknown>> = {};
      for (let idx = 0; idx < batch.questions.length; idx++) {
        const q = batch.questions[idx];
        if (q.kind === QuestionKind.CHOICE && q.candidates().length < 2) {
          continue;
        }
        const wireId = isGemini ? `q_${idx}` : q.id;
        wireQuestions[wireId] = serializeGeminiQuestion(q, isGemini);
      }
      const contextKey = isGemini ? 'input' : 'state';
      return {
        model: this.modelId,
        [contextKey]: formatBatchState(batch),
        questions: wireQuestions,
      };
    }
    return {
      model: this.modelId,
      state: formatBatchState(batch),
      shared_context: {...batch.sharedContext},
      questions: batch.questions.map(serializeNativeQuestion),
    };
  }

  protected buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (this.apiKey) {
      if (this.wireFormat === 'gemini_decisions') {
        headers['x-goog-api-key'] = this.apiKey;
      } else {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }
    }
    return headers;
  }

  async answerWithMetadata(batch: DecisionBatch): Promise<DecisionCallResult> {
    const start = performance.now();
    const isGeminiOrSystemone =
      this.wireFormat === 'gemini_decisions' || this.wireFormat === 'systemone';
    const isGemini = this.wireFormat === 'gemini_decisions';
    const payload = this.serializeBatch(batch);

    if (
      isGeminiOrSystemone &&
      isRecordObject(payload.questions) &&
      Object.keys(payload.questions).length === 0
    ) {
      return {
        answers: batch.questions.map(singleCandidateAnswer),
        latencyMs: performance.now() - start,
        wireRequest: payload,
      };
    }

    const envelope = await postJsonObject({
      fetchImpl: this.fetchImpl,
      endpointUrl: this.endpointUrl,
      headers: this.buildHeaders(),
      body: payload,
      timeoutMs: this.timeoutMs,
      backendKind: this.backendKind,
    });
    const elapsedMs = performance.now() - start;
    const latencyMs = extractServerLatencyMs(envelope) ?? elapsedMs;
    const rawAnswers = envelope.answers ?? envelope.results ?? envelope;
    const allowFallbackQ = isGeminiOrSystemone && batch.questions.length === 1;

    const answers = batch.questions.map((q, idx) => {
      if (isGeminiOrSystemone && q.kind === QuestionKind.CHOICE && q.candidates().length < 2) {
        return singleCandidateAnswer(q);
      }
      const wireId = isGemini ? `q_${idx}` : undefined;
      const entry = extractAnswerEntry(rawAnswers, q.id, idx, {wireId, allowFallbackQ});
      if (!entry) {
        throw new DecisionModelError(
          `Missing answer for question '${q.id}' in ${this.backendKind} response.`,
          {code: 'DECISION_CONTRACT_ERROR'},
        );
      }
      return parseAnswerEntry(q, entry, this.calibration);
    });
    return {answers, latencyMs, wireRequest: payload};
  }

  async answer(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    const result = await this.answerWithMetadata(batch);
    return [...result.answers];
  }

  asModel(): DecisionModel {
    return batch => this.answer(batch);
  }
}

export interface GeminiDecisionAdapterOptions {
  readonly endpointUrl?: string;
  readonly model?: string;
  readonly apiKey?: string;
  readonly calibration?: Calibration;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}

/**
 * HTTP DecisionModel adapter targeting Google Gemini `/v1beta/decisions`.
 */
export class GeminiDecisionAdapter extends JevDecisionAdapter {
  constructor(options: GeminiDecisionAdapterOptions = {}) {
    super({
      endpointUrl: options.endpointUrl ?? DEFAULT_GEMINI_DECISIONS_URL,
      model: options.model ?? DEFAULT_GEMINI_MODEL,
      wireFormat: 'gemini_decisions',
      apiKey: options.apiKey,
      calibration: options.calibration,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
  }
}

const STEP_ZERO_LETTERS = 'ABCDEFGHIJ';

function recordMaxLogprob(
  result: Record<string, number>,
  rawToken: string,
  logprob: unknown,
): void {
  if (typeof logprob !== 'number' || !Number.isFinite(logprob)) return;
  const key = rawToken.trim().toUpperCase();
  const prev = result[key];
  if (prev === undefined || logprob > prev) {
    result[key] = logprob;
  }
}

function extractStepZeroLogprobs(data: Record<string, unknown>): Record<string, number> {
  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  const first = choices?.[0];
  if (!first) return {};
  const logprobs = first.logprobs as Record<string, unknown> | undefined;
  if (!logprobs) return {};
  const result: Record<string, number> = {};
  // Chat completions shape: logprobs.content[0].top_logprobs
  const content = logprobs.content as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(content) && content[0] && Array.isArray(content[0].top_logprobs)) {
    for (const item of content[0].top_logprobs as Array<Record<string, unknown>>) {
      if (typeof item.token === 'string') {
        recordMaxLogprob(result, item.token, item.logprob);
      }
    }
    return result;
  }
  // Legacy completions shape: logprobs.top_logprobs[0]
  const topList = logprobs.top_logprobs as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(topList) && isRecordObject(topList[0])) {
    for (const [tok, lp] of Object.entries(topList[0])) {
      recordMaxLogprob(result, tok, lp);
    }
  }
  return result;
}

function softmaxLogprobs(logits: Record<string, number>): {
  probs: Record<string, number>;
  margin: number | null;
} {
  const entries = Object.entries(logits);
  if (entries.length === 0) return {probs: {}, margin: null};
  const sorted = [...entries].sort((a, b) => b[1] - a[1]);
  const maxLogit = sorted[0][1];
  const margin = sorted.length >= 2 ? sorted[0][1] - sorted[1][1] : null;
  let sumExp = 0;
  const exps: Record<string, number> = {};
  for (const [k, v] of entries) {
    const e = Math.exp(v - maxLogit);
    exps[k] = e;
    sumExp += e;
  }
  const probs: Record<string, number> = {};
  for (const [k, e] of Object.entries(exps)) {
    probs[k] = e / sumExp;
  }
  return {probs, margin};
}

const STEP_ZERO_MISSING_LOGIT = -20.0;

/**
 * Maps each candidate to the logprob of its `A`-`J` letter, throwing when none of the letters
 * appear in `topLogprobs` so a missing `logprobs` block is never scored as a uniform answer.
 */
function candidateLogits(
  questionId: string,
  candidates: readonly string[],
  topLogprobs: Record<string, number>,
): Record<string, number> {
  const logits: Record<string, number> = {};
  let matchedCount = 0;
  candidates.forEach((candidate, i) => {
    const logprob = topLogprobs[STEP_ZERO_LETTERS[i]];
    if (logprob !== undefined) matchedCount++;
    logits[candidate] = logprob ?? STEP_ZERO_MISSING_LOGIT;
  });
  if (candidates.length > 0 && matchedCount === 0) {
    throw new DecisionModelError(
      `step0 response contained no logprobs for any candidate letter of question '${questionId}'.`,
      {code: 'DECISION_CONTRACT_ERROR'},
    );
  }
  return logits;
}

export interface StepZeroLogprobAdapterOptions {
  readonly endpointUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly maxLogprobs?: number;
  readonly calibration?: Calibration;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
}

/**
 * OpenAI-compatible step-0 top-logprob decision backend (`/v1/completions` or `/v1/chat/completions`).
 */
export class StepZeroLogprobAdapter {
  readonly backendKind: BackendKind = 'step0';
  readonly endpointUrl: string;
  readonly modelId: string;
  readonly calibration: Calibration;
  readonly timeoutMs: number;
  private readonly _apiKey?: string;
  private readonly _maxLogprobs: number;
  private readonly _fetchImpl: FetchLike;

  constructor(options: StepZeroLogprobAdapterOptions) {
    const maxLogprobs = options.maxLogprobs ?? 20;
    if (!Number.isInteger(maxLogprobs) || maxLogprobs < 1 || maxLogprobs > 20) {
      throw new RangeError(`maxLogprobs must be in [1, 20], got ${maxLogprobs}.`);
    }
    this.endpointUrl = validateEndpointUrl(options.endpointUrl);
    this.modelId = options.model;
    this._apiKey = options.apiKey;
    this._maxLogprobs = maxLogprobs;
    this.calibration = options.calibration ?? loadCalibrationProfile(`step0/${options.model}`);
    this._fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = validateTimeoutMs(options.timeoutMs);
  }

  buildCompletionPayload(prompt: string, numLogprobs: number): Record<string, unknown> {
    const isChat = this.endpointUrl.toLowerCase().replace(/\/+$/, '').endsWith('/chat/completions');
    if (!isChat) {
      return {
        model: this.modelId,
        prompt,
        max_tokens: 1,
        temperature: 0.0,
        logprobs: numLogprobs,
      };
    }
    return {
      model: this.modelId,
      messages: [
        {
          role: 'system',
          content: 'Reply with ONLY the single uppercase letter (A-J) of the best candidate.',
        },
        {role: 'user', content: prompt},
      ],
      max_tokens: 1,
      temperature: 0.0,
      logprobs: true,
      top_logprobs: numLogprobs,
    };
  }

  async answerWithMetadata(batch: DecisionBatch): Promise<DecisionCallResult> {
    const start = performance.now();
    const stateText = formatBatchState(batch);
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (this._apiKey) headers.Authorization = `Bearer ${this._apiKey}`;

    const answers: DecisionAnswer[] = [];
    let lastPayload: Record<string, unknown> | null = null;
    for (const q of batch.questions) {
      const candidates = q.candidates();
      if (candidates.length > STEP_ZERO_LETTERS.length) {
        throw new DecisionModelError(
          `StepZeroLogprobAdapter supports at most ${STEP_ZERO_LETTERS.length} candidates.`,
          {code: 'DECISION_CONTRACT_ERROR'},
        );
      }
      const optionLines = candidates.map((c, i) => `${STEP_ZERO_LETTERS[i]}. ${c}`).join('\n');
      const prompt = `Context:\n${stateText}\n\nQuestion: ${q.prompt}\nOptions:\n${optionLines}\nAnswer:`;
      const payload = this.buildCompletionPayload(prompt, this._maxLogprobs);
      lastPayload = payload;
      const data = await postJsonObject({
        fetchImpl: this._fetchImpl,
        endpointUrl: this.endpointUrl,
        headers,
        body: payload,
        timeoutMs: this.timeoutMs,
        backendKind: this.backendKind,
      });
      const candLogits = candidateLogits(q.id, candidates, extractStepZeroLogprobs(data));
      const {probs, margin} = softmaxLogprobs(candLogits);
      const calibrated = this.calibration.apply(probs);
      answers.push(
        answerFromDistribution(
          q,
          new DecisionDistribution(calibrated, {calibrated: true, topLogitMargin: margin}),
        ),
      );
    }
    return {answers, latencyMs: performance.now() - start, wireRequest: lastPayload};
  }

  async answer(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    const result = await this.answerWithMetadata(batch);
    return [...result.answers];
  }

  asModel(): DecisionModel {
    return batch => this.answer(batch);
  }
}

const FACTUAL_TEXT_ONLY_CUES = ['capital of', 'what is 2', 'who wrote', 'define '] as const;
const VAGUE_COMPLAINT_CUES = ['broken', 'bad', 'sucks', "doesn't work", 'fix it'] as const;

function scoreBooleanOffline(stateLow: string, question: DecisionQuestion): number {
  if (question.id === 'gate:needs_ui') {
    return FACTUAL_TEXT_ONLY_CUES.some(cue => stateLow.includes(cue)) ? 0.15 : 0.88;
  }
  if (question.id === 'gate:has_structured_content') {
    const cues = ['ord-', 'prod-', 'snowbird', 'elevation', 'cpu', 'courier'];
    return cues.some(cue => stateLow.includes(cue)) ? 0.91 : 0.1;
  }
  if (question.id.startsWith('gate:')) {
    const target = `${question.id} ${question.prompt}`.toLowerCase();
    if (target.includes('rollback')) {
      return stateLow.includes('degraded') || stateLow.includes('critical') ? 0.9 : 0.12;
    }
    if (target.includes('delay') || target.includes('refund')) {
      return stateLow.includes('delayed') || stateLow.includes('damaged') ? 0.89 : 0.11;
    }
    return 0.72;
  }
  if (question.id.startsWith('prune:')) {
    const compName = question.id.split(':').pop()?.toLowerCase() ?? '';
    if (['text', 'card', 'column', 'row', 'button'].includes(compName)) return 0.8;
    return stateLow.includes(compName) ? 0.85 : 0.1;
  }
  if (question.id.startsWith('predicate:')) {
    const vague =
      stateLow.trim().length < 16 || VAGUE_COMPLAINT_CUES.some(cue => stateLow.includes(cue));
    return vague ? 0.18 : 0.86;
  }
  return 0.65;
}

function scoreChoiceOffline(stateLow: string, question: DecisionQuestion): Record<string, number> {
  const candidates = question.candidates();
  if (candidates.length === 0) return {};
  if (candidates.length === 1) return {[candidates[0]]: 1.0};
  let best = candidates[0];
  let bestHits = -1;
  for (const cand of candidates) {
    if (cand === 'none') continue;
    const trimmed = cand.split(':').pop() ?? cand;
    const tokens = trimmed
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[\s_/]+/)
      .filter(t => t.length > 2);
    const hits = tokens.filter(t => stateLow.includes(t)).length;
    if (hits > bestHits) {
      bestHits = hits;
      best = cand;
    }
  }
  let chosen: string;
  if (question.id === 'route:tier') {
    chosen =
      bestHits > 0 && candidates.includes('template')
        ? 'template'
        : candidates.includes('pruned_catalog')
          ? 'pruned_catalog'
          : candidates[0];
  } else if (bestHits <= 0 && candidates.includes('none')) {
    chosen = 'none';
  } else {
    chosen = best;
  }
  const others = candidates.filter(c => c !== chosen);
  const rest = others.length > 0 ? 0.12 / others.length : 0;
  const probs: Record<string, number> = {};
  for (const c of candidates) probs[c] = c === chosen ? 0.88 : rest;
  return probs;
}

/**
 * Offline callable `DecisionModel` with realistic pass/fail heuristics for playground demos.
 */
export class PlaygroundMockBackend {
  readonly backendKind: BackendKind = 'mock';
  readonly modelId = 'playground-mock';
  readonly endpointUrl: string | null = null;

  async answer(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    const stateLow = (batch.state ?? '').toLowerCase();
    return batch.questions.map(question => {
      const probs =
        question.kind === QuestionKind.BOOLEAN
          ? (() => {
              const pYes = scoreBooleanOffline(stateLow, question);
              return {yes: pYes, no: Number((1 - pYes).toFixed(6))};
            })()
          : scoreChoiceOffline(stateLow, question);
      return answerFromDistribution(
        question,
        new DecisionDistribution(probs, {calibrated: true, topLogitMargin: 2.0}),
      );
    });
  }

  asModel(): DecisionModel {
    return batch => this.answer(batch);
  }
}

export interface RecordedBatchCall {
  readonly batch: DecisionBatch;
  readonly answers: readonly DecisionAnswer[];
  readonly latencyMs: number;
  readonly wireRequest: Record<string, unknown> | null;
}

export interface PlaygroundBackendLike {
  readonly backendKind: BackendKind;
  readonly modelId: string;
  readonly endpointUrl?: string | null;
  asModel(): DecisionModel;
  answerWithMetadata?(batch: DecisionBatch): Promise<DecisionCallResult>;
}

/**
 * Proxy recording every `DecisionBatch` call, answer list, and latency.
 */
export class RecordingBackend {
  readonly backendKind: BackendKind;
  readonly modelId: string;
  readonly endpointUrl: string | null;
  readonly calls: RecordedBatchCall[] = [];
  readonly inner: PlaygroundBackendLike | DecisionModel;
  private readonly _innerModel: DecisionModel;
  private readonly _innerRef?: PlaygroundBackendLike;

  constructor(inner: PlaygroundBackendLike | DecisionModel) {
    if (typeof inner === 'function') {
      this.inner = inner;
      this._innerModel = inner;
      this.backendKind = 'mock';
      this.modelId = 'custom';
      this.endpointUrl = null;
    } else {
      const unwrapped = inner instanceof RecordingBackend ? inner.inner : inner;
      this.inner = unwrapped;
      if (typeof unwrapped === 'function') {
        this._innerModel = unwrapped;
      } else {
        this._innerRef = unwrapped;
        this._innerModel = unwrapped.asModel();
      }
      this.backendKind = inner.backendKind;
      this.modelId = inner.modelId;
      this.endpointUrl = inner.endpointUrl ?? null;
    }
  }

  async answer(batch: DecisionBatch): Promise<readonly DecisionAnswer[]> {
    if (this._innerRef?.answerWithMetadata) {
      const res = await this._innerRef.answerWithMetadata(batch);
      this.calls.push(
        Object.freeze({
          batch,
          answers: Object.freeze([...res.answers]),
          latencyMs: res.latencyMs,
          wireRequest: res.wireRequest,
        }),
      );
      return res.answers;
    }
    const start = performance.now();
    const answers = await this._innerModel(batch);
    const latencyMs = performance.now() - start;
    this.calls.push(
      Object.freeze({
        batch,
        answers: Object.freeze([...answers]),
        latencyMs,
        wireRequest: null,
      }),
    );
    return answers;
  }

  asModel(): DecisionModel {
    return batch => this.answer(batch);
  }

  clearCalls(): void {
    this.calls.length = 0;
  }
}

/**
 * Infers the Jev wire format from the endpoint path (`/v1/systemone`, `/v1beta/decisions`).
 */
export function detectJevWireFormat(endpointUrl: string): DecisionWireFormat {
  let path: string;
  try {
    path = new URL(endpointUrl).pathname;
  } catch {
    return 'native';
  }
  const normalized = path.toLowerCase().replace(/\/+$/, '');
  if (normalized.endsWith('/v1/systemone')) return 'systemone';
  if (normalized.endsWith('/v1beta/decisions')) return 'gemini_decisions';
  return 'native';
}

export interface CreatePlaygroundModelOptions {
  readonly backend?: BackendKind;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: FetchLike;
}

/**
 * Factory creating a `RecordingBackend` for `mock`, `gemini`, `jev`, or `step0`.
 */
export function createPlaygroundModel(
  options: CreatePlaygroundModelOptions = {},
): RecordingBackend {
  const env = options.env ?? process.env;
  const kind =
    options.backend ?? (env.DECISION_BACKEND?.toLowerCase() as BackendKind | undefined) ?? 'mock';
  if (kind === 'mock') {
    return new RecordingBackend(new PlaygroundMockBackend());
  }
  if (kind === 'gemini') {
    return new RecordingBackend(
      new GeminiDecisionAdapter({
        endpointUrl: env.GEMINI_DECISIONS_URL ?? DEFAULT_GEMINI_DECISIONS_URL,
        model: env.GEMINI_DECISION_MODEL ?? DEFAULT_GEMINI_MODEL,
        apiKey: env.GEMINI_API_KEY,
        fetchImpl: options.fetchImpl,
      }),
    );
  }
  if (kind === 'jev') {
    const url = env.JEV_ENDPOINT_URL;
    if (!url) {
      throw new Error('JEV_ENDPOINT_URL is required for backend "jev".');
    }
    return new RecordingBackend(
      new JevDecisionAdapter({
        endpointUrl: url,
        wireFormat: detectJevWireFormat(url),
        model: env.JEV_MODEL ?? DEFAULT_JEV_MODEL,
        apiKey: env.JEV_API_KEY,
        fetchImpl: options.fetchImpl,
      }),
    );
  }
  if (kind === 'step0') {
    const url = env.STEP0_ENDPOINT_URL;
    const model = env.STEP0_MODEL;
    if (!url || !model) {
      throw new Error('STEP0_ENDPOINT_URL and STEP0_MODEL are required for backend "step0".');
    }
    return new RecordingBackend(
      new StepZeroLogprobAdapter({
        endpointUrl: url,
        model,
        apiKey: env.STEP0_API_KEY,
        fetchImpl: options.fetchImpl,
      }),
    );
  }
  throw new Error(`Unknown decision backend '${String(kind)}'.`);
}
