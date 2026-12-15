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
 * Data models and configuration types for local decision-model A2UI synthesis.
 */

import {A2uiError, A2uiValidationError} from '@a2ui/agent';
import {type PropertyValueType} from '@a2ui/agent/experimental';

import {isPlainObject, toJsonable, validateRfc6901Pointer} from './internal.js';

export const QuestionKind = {
  CHOICE: 'choice',
  BOOLEAN: 'boolean',
  SCORE: 'score',
} as const;

export type QuestionKind = (typeof QuestionKind)[keyof typeof QuestionKind];

export const SemanticType = {
  STRING: 'string',
  LONG_TEXT: 'long_text',
  MARKDOWN: 'markdown',
  CODE: 'code',
  NAME: 'name',
  TITLE: 'title',
  IDENTIFIER: 'identifier',
  EMAIL: 'email',
  PHONE: 'phone',
  URL: 'url',
  IMAGE_URL: 'image_url',
  VIDEO_URL: 'video_url',
  AUDIO_URL: 'audio_url',
  DOCUMENT_URL: 'document_url',
  DATE: 'date',
  TIME: 'time',
  DATETIME: 'datetime',
  DURATION: 'duration',
  RELATIVE_TIME: 'relative_time',
  DATE_RANGE: 'date_range',
  NUMBER: 'number',
  INTEGER: 'integer',
  COUNT: 'count',
  CURRENCY: 'currency',
  PERCENT: 'percent',
  RATIO: 'ratio',
  QUANTITY: 'quantity',
  RATING: 'rating',
  BOUNDED: 'bounded',
  ENUM: 'enum',
  STATUS: 'status',
  BOOLEAN: 'boolean',
  COLOR: 'color',
  ARRAY: 'array',
  OBJECT: 'object',
  EMPTY: 'empty',
  MEDIA_OBJECT: 'media_object',
  MONEY_OBJECT: 'money_object',
} as const;

export type SemanticType = (typeof SemanticType)[keyof typeof SemanticType];

export const SlotKind = {
  CHILD: 'child',
  CHILD_LIST: 'child_list',
  NAMED_CHILD_ARRAY: 'named_child_array',
  DATA_VALUE: 'data_value',
  LITERAL_PRIMITIVE: 'literal_primitive',
  STATIC_ENUM: 'static_enum',
  ACTION: 'action',
  STRUCTURED: 'structured',
} as const;

export type SlotKind = (typeof SlotKind)[keyof typeof SlotKind];

export type ComponentKey = readonly [catalogId: string, componentName: string];
export type MediaModality = 'image' | 'audio' | 'video' | 'document';
export type MediaResolution = 'low' | 'medium' | 'high' | 'ultra_high';

const ALLOWED_MEDIA_URI_SCHEMES = ['https://', 'gs://'] as const;
const DEFAULT_MAX_INLINE_BYTES = 20_971_520;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Coerces a plain object, array, or JSON-encoded string into a structured decision payload.
 *
 * Nested values are copied into JSON-compatible plain data (see `toJsonable`),
 * so class instances, `Date`s, and other non-plain values cannot carry fields
 * past redaction.
 */
export function coerceDecisionPayload(payload: unknown): Record<string, unknown> | unknown[] {
  if (typeof payload === 'string') {
    let decoded: unknown;
    try {
      decoded = JSON.parse(payload);
    } catch (err) {
      throw new A2uiValidationError(`Payload string is not valid JSON: ${String(err)}`);
    }
    if (typeof decoded === 'string') {
      throw new A2uiValidationError('Payload must be a JSON object or array, got a JSON string.');
    }
    return coerceDecisionPayload(decoded);
  }
  if (Array.isArray(payload)) {
    return toJsonable(payload) as unknown[];
  }
  if (isPlainObject(payload)) {
    return toJsonable(payload) as Record<string, unknown>;
  }
  throw new A2uiValidationError(
    `Payload must be a JSON object or array, got ${payload === null ? 'null' : typeof payload}.`,
  );
}

export class TextInputPart {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
    Object.freeze(this);
  }
}

export interface MediaInputPartInit {
  readonly modality: MediaModality;
  readonly mimeType: string;
  readonly dataB64?: string | null;
  readonly uri?: string | null;
  readonly resolution?: MediaResolution | null;
  readonly maxInlineBytes?: number;
}

export class MediaInputPart {
  readonly modality: MediaModality;
  readonly mimeType: string;
  readonly dataB64: string | null;
  readonly uri: string | null;
  readonly resolution: MediaResolution | null;
  readonly maxInlineBytes: number;

  constructor(init: MediaInputPartInit) {
    const mimeType = init.mimeType;
    if (!mimeType || !mimeType.trim()) {
      throw new A2uiValidationError('MediaInputPart.mimeType must be non-empty.');
    }
    const dataB64 = init.dataB64 ?? null;
    const uri = init.uri ?? null;
    if ((dataB64 === null) === (uri === null)) {
      throw new A2uiValidationError('MediaInputPart requires exactly one of dataB64 or uri.');
    }
    if (uri !== null && !ALLOWED_MEDIA_URI_SCHEMES.some(scheme => uri.startsWith(scheme))) {
      throw new A2uiValidationError('MediaInputPart.uri must use an https:// or gs:// scheme.');
    }
    const maxInlineBytes = init.maxInlineBytes ?? DEFAULT_MAX_INLINE_BYTES;
    if (!Number.isInteger(maxInlineBytes) || maxInlineBytes <= 0) {
      throw new A2uiValidationError(
        `MediaInputPart.maxInlineBytes must be a positive integer, got ${String(maxInlineBytes)}.`,
      );
    }
    if (dataB64 !== null) {
      validateInlineBase64(dataB64, maxInlineBytes);
    }
    this.modality = init.modality;
    this.mimeType = mimeType;
    this.dataB64 = dataB64;
    this.uri = uri;
    this.resolution = init.resolution ?? null;
    this.maxInlineBytes = maxInlineBytes;
    Object.freeze(this);
  }
}

function validateInlineBase64(dataB64: string, maxInlineBytes: number): void {
  const maxB64Chars = Math.ceil(maxInlineBytes / 3) * 4;
  if (dataB64.length > maxB64Chars) {
    throw new A2uiValidationError(
      `MediaInputPart inline base64 length (${dataB64.length} chars) exceeds maxInlineBytes (${maxInlineBytes}).`,
    );
  }
  if (!BASE64_RE.test(dataB64)) {
    throw new A2uiValidationError('MediaInputPart.dataB64 must be valid base64.');
  }
  const len = dataB64.length;
  let padding = 0;
  if (dataB64.endsWith('==')) padding = 2;
  else if (dataB64.endsWith('=')) padding = 1;
  const decodedBytes = (len * 3) / 4 - padding;
  if (decodedBytes > maxInlineBytes) {
    throw new A2uiValidationError(
      `MediaInputPart inline payload (${decodedBytes} bytes) exceeds maxInlineBytes (${maxInlineBytes}).`,
    );
  }
}

export type InputPart = TextInputPart | MediaInputPart;

export interface ComponentSlot {
  readonly name: string;
  readonly kind: SlotKind;
  readonly required: boolean;
  readonly valueType: PropertyValueType | null;
  readonly isInteger: boolean;
  readonly enumValues: readonly unknown[];
  readonly childIdKey: string | null;
  readonly description: string;
}

export interface ComponentNodeSpec {
  readonly name: string;
  readonly catalogId: string;
  readonly description: string;
  readonly slots: readonly ComponentSlot[];
  readonly isContainer: boolean;
  readonly hasActionSlot: boolean;
  readonly allowedParents: readonly string[];
  readonly allowedChildren: readonly string[];
}

export class DecisionDistribution {
  readonly probabilities: Readonly<Record<string, number>>;
  readonly calibrated: boolean;
  readonly topLogitMargin: number | null;

  constructor(
    probabilities: Readonly<Record<string, number>>,
    options: {calibrated?: boolean; topLogitMargin?: number | null} = {},
  ) {
    if (!isPlainObject(probabilities)) {
      throw new A2uiValidationError('DecisionDistribution.probabilities must be an object.');
    }
    const parsed: Record<string, number> = {};
    for (const [key, value] of Object.entries(probabilities)) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.0) {
        throw new A2uiValidationError(
          `Probability for '${key}' must be finite and >= 0.0, got ${String(value)}.`,
        );
      }
      parsed[key] = value;
    }
    const margin = options.topLogitMargin ?? null;
    if (margin !== null && (typeof margin !== 'number' || !Number.isFinite(margin))) {
      throw new A2uiValidationError(
        `DecisionDistribution.topLogitMargin must be finite or null, got ${String(margin)}.`,
      );
    }
    this.probabilities = Object.freeze(parsed);
    this.calibrated = options.calibrated ?? true;
    this.topLogitMargin = margin;
    Object.freeze(this);
  }

  topChoice(): readonly [string, number] {
    const entries = Object.entries(this.probabilities);
    if (entries.length === 0) {
      return ['', 0.0];
    }
    let best = entries[0];
    for (let i = 1; i < entries.length; i++) {
      if (entries[i][1] > best[1]) {
        best = entries[i];
      }
    }
    return [best[0], best[1]];
  }
}

export function validateQuestionFields(params: {
  label: string;
  kind: QuestionKind;
  options: readonly string[];
  optionTexts: readonly string[];
  allowNone: boolean;
}): void {
  const {label, kind, options, optionTexts, allowNone} = params;
  for (const opt of options) {
    if (typeof opt !== 'string' || !opt.trim()) {
      throw new A2uiValidationError(
        `${label}: every option must be a non-empty string, got ${JSON.stringify(opt)}.`,
      );
    }
  }
  if (new Set(options).size !== options.length) {
    throw new A2uiValidationError(`${label}: options must not contain duplicates.`);
  }
  if (kind === QuestionKind.CHOICE && allowNone && options.includes('none')) {
    throw new A2uiValidationError(`${label}: option 'none' is reserved when allowNone=true.`);
  }
  if (optionTexts.length > 0 && optionTexts.length !== options.length) {
    throw new A2uiValidationError(
      `${label}: optionTexts must be empty or match options in length.`,
    );
  }
  if (kind === QuestionKind.BOOLEAN && options.length > 0) {
    throw new A2uiValidationError(`${label}: boolean questions take no options.`);
  }
  if (kind === QuestionKind.CHOICE && options.length === 0) {
    throw new A2uiValidationError(`${label}: choice questions need options.`);
  }
  if (kind === QuestionKind.SCORE && options.length < 2) {
    throw new A2uiValidationError(`${label}: score questions need at least two levels.`);
  }
}

function validatePickBound(value: number, name: string, upper?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.0) {
    throw new A2uiValidationError(`${name} must be a finite number >= 0.0, got ${String(value)}.`);
  }
  if (upper !== undefined && value > upper) {
    throw new A2uiValidationError(`${name} must be <= ${upper}, got ${String(value)}.`);
  }
  return value;
}

export interface DecisionQuestionInit {
  readonly id: string;
  readonly kind: QuestionKind;
  readonly prompt: string;
  readonly options?: readonly string[];
  readonly optionTexts?: readonly string[];
  readonly context?: Readonly<Record<string, unknown>>;
  readonly allowNone?: boolean;
}

export class DecisionQuestion {
  readonly id: string;
  readonly kind: QuestionKind;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly optionTexts: readonly string[];
  readonly context: Readonly<Record<string, unknown>>;
  readonly allowNone: boolean;

  constructor(init: DecisionQuestionInit) {
    if (typeof init.id !== 'string' || !init.id) {
      throw new A2uiValidationError('DecisionQuestion.id must be a non-empty string.');
    }
    const options = Object.freeze([...(init.options ?? [])]);
    const optionTexts = Object.freeze([...(init.optionTexts ?? [])]);
    const allowNone = init.allowNone ?? true;
    validateQuestionFields({
      label: `Question '${init.id}'`,
      kind: init.kind,
      options,
      optionTexts,
      allowNone,
    });
    this.id = init.id;
    this.kind = init.kind;
    this.prompt = init.prompt;
    this.options = options;
    this.optionTexts = optionTexts;
    this.context = Object.freeze({...init.context});
    this.allowNone = allowNone;
    Object.freeze(this);
  }

  get task(): string {
    const colonIndex = this.id.indexOf(':');
    return colonIndex === -1 ? this.id : this.id.slice(0, colonIndex);
  }

  candidates(): readonly string[] {
    if (this.kind === QuestionKind.BOOLEAN) {
      return ['yes', 'no'];
    }
    if (this.kind === QuestionKind.CHOICE && this.allowNone) {
      return [...this.options, 'none'];
    }
    return this.options;
  }
}

export interface DecisionPickOptions {
  readonly minProbability?: number;
  readonly minMargin?: number;
  readonly minLogitMargin?: number | null;
  readonly abstainLabel?: string | null;
}

export class DecisionAnswer {
  readonly questionId: string;
  readonly distribution: DecisionDistribution;
  readonly expected: number | null;

  constructor(init: {
    questionId: string;
    distribution: DecisionDistribution;
    expected?: number | null;
  }) {
    if (typeof init.questionId !== 'string' || !init.questionId.trim()) {
      throw new A2uiValidationError('DecisionAnswer.questionId must be a non-empty string.');
    }
    if (!(init.distribution instanceof DecisionDistribution)) {
      throw new A2uiValidationError('DecisionAnswer.distribution must be a DecisionDistribution.');
    }
    const expected = init.expected ?? null;
    if (expected !== null && (typeof expected !== 'number' || !Number.isFinite(expected))) {
      throw new A2uiValidationError(
        `DecisionAnswer.expected must be finite or null, got ${String(expected)}.`,
      );
    }
    this.questionId = init.questionId;
    this.distribution = init.distribution;
    this.expected = expected;
    Object.freeze(this);
  }

  get yes(): number {
    return this.distribution.probabilities.yes ?? 0.0;
  }

  top(): readonly [string, number] {
    return this.distribution.topChoice();
  }

  pick(options: DecisionPickOptions = {}): string | null {
    const minProb = validatePickBound(options.minProbability ?? 0.0, 'minProbability', 1.0);
    const minProbMargin = validatePickBound(options.minMargin ?? 0.0, 'minMargin', 1.0);
    const minLogit =
      options.minLogitMargin !== undefined && options.minLogitMargin !== null
        ? validatePickBound(options.minLogitMargin, 'minLogitMargin')
        : null;
    const abstainLabel = options.abstainLabel === undefined ? 'none' : options.abstainLabel;

    const rawProbs = this.distribution.probabilities;
    const values = Object.values(rawProbs);
    if (values.length === 0 || values.some(p => !Number.isFinite(p) || p < 0.0)) {
      return null;
    }
    const [topLabel, topProb] = this.top();
    if (
      !topLabel ||
      (abstainLabel !== null && topLabel === abstainLabel) ||
      topProb <= 0.0 ||
      topProb < minProb
    ) {
      return null;
    }
    if (minProbMargin > 0.0) {
      const sorted = [...values].sort((a, b) => b - a);
      const probMargin = sorted.length >= 2 ? sorted[0] - sorted[1] : sorted[0];
      if (!Number.isFinite(probMargin) || probMargin < minProbMargin) {
        return null;
      }
    }
    if (minLogit !== null) {
      const logitMargin = this.distribution.topLogitMargin;
      if (logitMargin === null || !Number.isFinite(logitMargin) || logitMargin < minLogit) {
        return null;
      }
    }
    return topLabel;
  }
}

export class ConversationTurn {
  readonly role: string;
  readonly content: string;

  constructor(role: string, content: string) {
    if (typeof role !== 'string' || !role.trim()) {
      throw new A2uiValidationError('ConversationTurn.role must be a non-empty string.');
    }
    if (typeof content !== 'string') {
      throw new A2uiValidationError('ConversationTurn.content must be a string.');
    }
    this.role = role;
    this.content = content;
    Object.freeze(this);
  }
}

export interface DecisionBatchInit {
  readonly sharedContext?: Readonly<Record<string, unknown>>;
  readonly questions?: readonly DecisionQuestion[];
  readonly state?: string | null;
  readonly instructions?: string | null;
  readonly conversation?: readonly ConversationTurn[];
  readonly inputParts?: readonly InputPart[];
}

export class DecisionBatch {
  readonly sharedContext: Readonly<Record<string, unknown>>;
  readonly questions: readonly DecisionQuestion[];
  readonly state: string | null;
  readonly instructions: string | null;
  readonly conversation: readonly ConversationTurn[];
  readonly inputParts: readonly InputPart[];

  constructor(init: DecisionBatchInit = {}) {
    const questions = Object.freeze([...(init.questions ?? [])]);
    const seen = new Set<string>();
    for (const q of questions) {
      if (seen.has(q.id)) {
        throw new A2uiValidationError(`Duplicate question id '${q.id}' in batch.`);
      }
      seen.add(q.id);
    }
    this.sharedContext = Object.freeze({...init.sharedContext});
    this.questions = questions;
    this.state = init.state ?? null;
    this.instructions = init.instructions ?? null;
    this.conversation = Object.freeze([...(init.conversation ?? [])]);
    this.inputParts = Object.freeze([...(init.inputParts ?? [])]);
    Object.freeze(this);
  }
}

/**
 * Per-call options a `DecisionModel` receives.
 */
export interface DecisionModelCallOptions {
  /** Aborted when the caller stops waiting, for example on timeout. */
  readonly signal?: AbortSignal;
}

/**
 * Scores every question in a batch. Implementations that ignore `options`
 * remain assignable.
 */
export type DecisionModel = (
  batch: DecisionBatch,
  options?: DecisionModelCallOptions,
) => Promise<readonly DecisionAnswer[]>;

export class ActionSpec {
  readonly id: string;
  readonly label: string;
  readonly context: Readonly<Record<string, string>>;

  constructor(init: {id: string; label: string; context?: Readonly<Record<string, string>>}) {
    if (typeof init.id !== 'string' || !init.id.trim()) {
      throw new A2uiValidationError('Action id must be a non-empty string.');
    }
    if (typeof init.label !== 'string' || !init.label.trim()) {
      throw new A2uiValidationError(`Action '${init.id}': label must be a non-empty string.`);
    }
    const cleaned: Record<string, string> = {};
    for (const [k, ptr] of Object.entries(init.context ?? {})) {
      if (!k.trim()) {
        throw new A2uiValidationError(`Action '${init.id}': context key must be non-empty.`);
      }
      cleaned[k] = validateRfc6901Pointer(ptr, `Action '${init.id}': context pointer for '${k}'`);
    }
    this.id = init.id;
    this.label = init.label;
    this.context = Object.freeze(cleaned);
    Object.freeze(this);
  }
}

export interface ExpressSurfaceSpecInit {
  readonly id: string;
  readonly description: string;
  readonly dsl: string;
  readonly catalogId?: string | null;
  readonly requiredPaths?: readonly string[];
}

export class ExpressSurfaceSpec {
  readonly id: string;
  readonly description: string;
  readonly dsl: string;
  readonly catalogId: string | null;
  readonly requiredPaths: readonly string[];

  constructor(init: ExpressSurfaceSpecInit) {
    if (typeof init.id !== 'string' || !init.id.trim()) {
      throw new A2uiValidationError('ExpressSurfaceSpec.id must be a non-empty string.');
    }
    if (typeof init.description !== 'string' || !init.description.trim()) {
      throw new A2uiValidationError(
        `ExpressSurfaceSpec '${init.id}': description must be a non-empty string.`,
      );
    }
    if (typeof init.dsl !== 'string' || !init.dsl.trim()) {
      throw new A2uiValidationError(
        `ExpressSurfaceSpec '${init.id}': dsl must be a non-empty string.`,
      );
    }
    const catalogId = init.catalogId ?? null;
    if (catalogId !== null && !catalogId.trim()) {
      throw new A2uiValidationError(
        `ExpressSurfaceSpec '${init.id}': catalogId must be non-empty or null.`,
      );
    }
    const requiredPaths = (init.requiredPaths ?? []).map(ptr =>
      validateRfc6901Pointer(ptr, `ExpressSurfaceSpec '${init.id}': requiredPaths entry`),
    );
    this.id = init.id;
    this.description = init.description;
    this.dsl = init.dsl;
    this.catalogId = catalogId;
    this.requiredPaths = Object.freeze(requiredPaths);
    Object.freeze(this);
  }
}

export type DecisionErrorCode =
  | 'DECISION_MODEL_ERROR'
  | 'DECISION_TIMEOUT'
  | 'DECISION_BACKEND_ERROR'
  | 'DECISION_CONTRACT_ERROR'
  | 'DECISION_INVALID_OPTION';

export class DecisionModelError extends A2uiError {
  readonly causeError: unknown;

  constructor(message: string, options: {code?: DecisionErrorCode; cause?: unknown} = {}) {
    super(message, options.code ?? 'DECISION_MODEL_ERROR');
    this.name = 'DecisionModelError';
    this.causeError = options.cause;
  }
}
