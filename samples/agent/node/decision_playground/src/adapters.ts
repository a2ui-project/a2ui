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

function serializeGeminiQuestion(question: DecisionQuestion): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: question.id,
    prompt: question.prompt,
  };
  if (question.kind === QuestionKind.BOOLEAN) {
    base.type = 'BOOLEAN';
    return base;
  }
  base.type = question.kind === QuestionKind.SCORE ? 'SCORE' : 'CHOICE';
  base.options = question.candidates().map((label, idx) => ({
    id: label,
    description: question.optionTexts[idx] ?? '',
  }));
  return base;
}

function normalizeCandidateProbs(
  raw: Record<string, unknown>,
  candidates: readonly string[],
): Record<string, number> {
  const probs: Record<string, number> = {};
  let total = 0;
  for (const c of candidates) {
    const val = raw[c];
    const num = typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
    probs[c] = num;
    total += num;
  }
  if (total === 0 && candidates.length > 0) {
    const uniform = 1.0 / candidates.length;
    for (const c of candidates) {
      probs[c] = uniform;
    }
  } else if (total > 0) {
    for (const c of candidates) {
      probs[c] = probs[c] / total;
    }
  }
  return probs;
}

function extractAnswerEntry(
  rawAnswers: unknown,
  questionId: string,
  index: number,
): Record<string, unknown> | null {
  if (rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers)) {
    const item = (rawAnswers as Record<string, unknown>)[questionId];
    return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
  }
  if (!Array.isArray(rawAnswers)) return null;
  for (const elem of rawAnswers) {
    if (
      elem &&
      typeof elem === 'object' &&
      ((elem as Record<string, unknown>).id === questionId ||
        (elem as Record<string, unknown>).question_id === questionId)
    ) {
      return elem as Record<string, unknown>;
    }
  }
  const indexed = rawAnswers[index];
  return indexed && typeof indexed === 'object' ? (indexed as Record<string, unknown>) : null;
}

function parseAnswerEntry(
  question: DecisionQuestion,
  entry: Record<string, unknown>,
  calibration: Calibration,
): DecisionAnswer {
  let rawProbs: Record<string, unknown> = {};
  if (entry.probabilities && typeof entry.probabilities === 'object') {
    rawProbs = entry.probabilities as Record<string, unknown>;
  } else if (typeof entry.yes === 'number') {
    rawProbs = {yes: entry.yes, no: Math.max(0, 1 - entry.yes)};
  }
  const normalized = normalizeCandidateProbs(rawProbs, question.candidates());
  const calibrated = calibration.apply(normalized);
  const margin =
    typeof entry.top_logit_margin === 'number' && Number.isFinite(entry.top_logit_margin)
      ? entry.top_logit_margin
      : null;
  return answerFromDistribution(
    question,
    new DecisionDistribution(calibrated, {calibrated: true, topLogitMargin: margin}),
  );
}

export interface JevDecisionAdapterOptions {
  readonly endpointUrl: string;
  readonly model?: string;
  readonly wireFormat?: DecisionWireFormat;
  readonly apiKey?: string;
  readonly calibration?: Calibration;
  readonly fetchImpl?: FetchLike;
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
  protected readonly apiKey?: string;
  protected readonly fetchImpl: FetchLike;
  lastCallLatencyMs: number | null = null;

  constructor(options: JevDecisionAdapterOptions) {
    this.wireFormat = options.wireFormat ?? 'native';
    this.backendKind = this.wireFormat === 'gemini_decisions' ? 'gemini' : 'jev';
    this.endpointUrl = options.endpointUrl;
    this.modelId = options.model ?? DEFAULT_JEV_MODEL;
    this.apiKey = options.apiKey;
    this.calibration =
      options.calibration ?? loadCalibrationProfile(`${this.backendKind}/${this.modelId}`);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  serializeBatch(batch: DecisionBatch): Record<string, unknown> {
    if (this.wireFormat === 'gemini_decisions') {
      return {
        model: this.modelId,
        state: formatBatchState(batch),
        questions: batch.questions.map(serializeGeminiQuestion),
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

  async answer(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    const start = performance.now();
    const payload = this.serializeBatch(batch);
    const response = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new DecisionModelError(
        `${this.backendKind} request failed with HTTP ${response.status}.`,
        {code: 'DECISION_BACKEND_ERROR'},
      );
    }
    const envelope = (await response.json()) as Record<string, unknown>;
    this.lastCallLatencyMs = performance.now() - start;
    const rawAnswers = envelope.answers ?? envelope.results ?? envelope;
    return batch.questions.map((q, idx) => {
      const entry = extractAnswerEntry(rawAnswers, q.id, idx);
      if (!entry) {
        throw new DecisionModelError(
          `Missing answer for question '${q.id}' in ${this.backendKind} response.`,
          {code: 'DECISION_CONTRACT_ERROR'},
        );
      }
      return parseAnswerEntry(q, entry, this.calibration);
    });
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
    });
  }
}

const STEP_ZERO_LETTERS = 'ABCDEFGHIJ';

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
      if (typeof item.token === 'string' && typeof item.logprob === 'number') {
        result[item.token.trim().toUpperCase()] = item.logprob;
      }
    }
    return result;
  }
  // Legacy completions shape: logprobs.top_logprobs[0]
  const topList = logprobs.top_logprobs as Array<Record<string, number>> | undefined;
  if (Array.isArray(topList) && topList[0]) {
    for (const [tok, lp] of Object.entries(topList[0])) {
      if (typeof lp === 'number') result[tok.trim().toUpperCase()] = lp;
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

export interface StepZeroLogprobAdapterOptions {
  readonly endpointUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly maxLogprobs?: number;
  readonly calibration?: Calibration;
  readonly fetchImpl?: FetchLike;
}

/**
 * OpenAI-compatible step-0 top-logprob decision backend (`/v1/completions` or `/v1/chat/completions`).
 */
export class StepZeroLogprobAdapter {
  readonly backendKind: BackendKind = 'step0';
  readonly endpointUrl: string;
  readonly modelId: string;
  readonly calibration: Calibration;
  private readonly _apiKey?: string;
  private readonly _maxLogprobs: number;
  private readonly _fetchImpl: FetchLike;
  lastCallLatencyMs: number | null = null;

  constructor(options: StepZeroLogprobAdapterOptions) {
    const maxLogprobs = options.maxLogprobs ?? 20;
    if (!Number.isInteger(maxLogprobs) || maxLogprobs < 1 || maxLogprobs > 20) {
      throw new RangeError(`maxLogprobs must be in [1, 20], got ${maxLogprobs}.`);
    }
    this.endpointUrl = options.endpointUrl;
    this.modelId = options.model;
    this._apiKey = options.apiKey;
    this._maxLogprobs = maxLogprobs;
    this.calibration = options.calibration ?? loadCalibrationProfile(`step0/${options.model}`);
    this._fetchImpl = options.fetchImpl ?? fetch;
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

  async answer(batch: DecisionBatch): Promise<DecisionAnswer[]> {
    const start = performance.now();
    const stateText = formatBatchState(batch);
    const headers: Record<string, string> = {'Content-Type': 'application/json'};
    if (this._apiKey) headers.Authorization = `Bearer ${this._apiKey}`;

    const answers: DecisionAnswer[] = [];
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
      const response = await this._fetchImpl(this.endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        throw new DecisionModelError(`step0 request failed with HTTP ${response.status}.`, {
          code: 'DECISION_BACKEND_ERROR',
        });
      }
      const data = (await response.json()) as Record<string, unknown>;
      const topLogprobs = extractStepZeroLogprobs(data);
      const candLogits: Record<string, number> = {};
      for (let i = 0; i < candidates.length; i++) {
        const letter = STEP_ZERO_LETTERS[i];
        candLogits[candidates[i]] = topLogprobs[letter] ?? -20.0;
      }
      const {probs, margin} = softmaxLogprobs(candLogits);
      const calibrated = this.calibration.apply(probs);
      answers.push(
        answerFromDistribution(
          q,
          new DecisionDistribution(calibrated, {calibrated: true, topLogitMargin: margin}),
        ),
      );
    }
    this.lastCallLatencyMs = performance.now() - start;
    return answers;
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
}

export interface PlaygroundBackendLike {
  readonly backendKind: BackendKind;
  readonly modelId: string;
  readonly endpointUrl?: string | null;
  readonly lastCallLatencyMs?: number | null;
  asModel(): DecisionModel;
}

/**
 * Proxy recording every `DecisionBatch` call, answer list, and latency.
 */
export class RecordingBackend {
  readonly backendKind: BackendKind;
  readonly modelId: string;
  readonly endpointUrl: string | null;
  readonly calls: RecordedBatchCall[] = [];
  private readonly _innerModel: DecisionModel;
  private readonly _innerRef?: PlaygroundBackendLike;

  constructor(inner: PlaygroundBackendLike | DecisionModel) {
    if (typeof inner === 'function') {
      this._innerModel = inner;
      this.backendKind = 'mock';
      this.modelId = 'custom';
      this.endpointUrl = null;
    } else {
      this._innerRef = inner;
      this._innerModel = inner.asModel();
      this.backendKind = inner.backendKind;
      this.modelId = inner.modelId;
      this.endpointUrl = inner.endpointUrl ?? null;
    }
  }

  async answer(batch: DecisionBatch): Promise<readonly DecisionAnswer[]> {
    const start = performance.now();
    const answers = await this._innerModel(batch);
    const elapsedMs = performance.now() - start;
    const serverMs = this._innerRef?.lastCallLatencyMs;
    const latencyMs = typeof serverMs === 'number' ? serverMs : elapsedMs;
    this.calls.push(Object.freeze({batch, answers: Object.freeze([...answers]), latencyMs}));
    return answers;
  }

  asModel(): DecisionModel {
    return batch => this.answer(batch);
  }

  clearCalls(): void {
    this.calls.length = 0;
  }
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
