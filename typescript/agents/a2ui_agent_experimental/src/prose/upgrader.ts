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
 * Decision-model prose-to-surface upgrader with fail-closed typed field extraction and grounding.
 */

import {
  A2uiCatalogError,
  A2uiError,
  A2uiValidationError,
  type AgentToRendererMessage,
  type CatalogApi,
  ExpressCompiler,
  RendererState,
} from '@a2ui/agent';

import {type SurfaceTemplate} from '../binder/binder.js';
import {
  isPlainObject,
  quotePromptValue,
  raceWithAbortingTimeout,
  renderSingleSurfaceExpress,
  requireV10Catalogs,
  resolveJsonPointer,
  validateUnitInterval,
  withSurfaceReplacement,
} from '../internal.js';
import {
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  ExpressSurfaceSpec,
  QuestionKind,
} from '../models.js';
import {redactPayload, type SecretPredicate} from '../payload-inspector.js';
import {invokeDecisionModel} from '../runtime.js';

export const DEFAULT_GATE_THRESHOLD = 0.5;
export const DEFAULT_MIN_TEMPLATE_CONFIDENCE = 0.65;

const FLAT_POINTER_RE = /^\/[^/]+$/;
const NUMBER_TOKEN_RE =
  /(?<![\w.,-])(?:-(?=\d|\.\d))?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(?!\w|\.\d|,\d|-\d|:\d)/g;
const NEGATION_WORDS: ReadonlySet<string> = new Set([
  'not',
  'never',
  'neither',
  'nor',
  'nothing',
  'without',
  'cannot',
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "didn't",
  "doesn't",
  "don't",
  "can't",
  "won't",
  "hasn't",
  "haven't",
  "hadn't",
  "shouldn't",
  "wouldn't",
  "couldn't",
]);
const CLAUSE_SPLIT_RE = /[,;.!]/;
const CLAUSE_SPLIT_GLOBAL_RE = /[,;.!]/g;
const WORD_TOKEN_RE = /[A-Za-z]+(?:['\u2019]t)?|\d+/g;
const DURATION_JOINER_RE = /^(?:\s*,\s*|\s+and\s+|\s+)$/i;
const DISTANCE_CUE_RE =
  /\b(?:walk|walked|walking|drive|drove|driving|run|ran|running|distance|north|south|east|west|away|tall|high|wide|long|deep|elevation|altitude|meters?|metres?)\b/i;
const ISO_DURATION_TOTAL_RE =
  /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i;
const SPAN_DURATION_TOKEN_SOURCE =
  '(?<!\\w)(\\d+(?:\\.\\d+)?)(?:\\s*(weeks?|wks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)|([wdhms]))(?!\\w)';
const SPAN_DURATION_TOKEN_RE = new RegExp(SPAN_DURATION_TOKEN_SOURCE, 'gi');
const SPAN_DURATION_FULL_RE = new RegExp(`^${SPAN_DURATION_TOKEN_SOURCE}$`, 'i');
const UNIT_TO_SECONDS: Readonly<Record<string, number>> = {
  w: 604800.0,
  wk: 604800.0,
  wks: 604800.0,
  week: 604800.0,
  weeks: 604800.0,
  d: 86400.0,
  day: 86400.0,
  days: 86400.0,
  h: 3600.0,
  hr: 3600.0,
  hrs: 3600.0,
  hour: 3600.0,
  hours: 3600.0,
  m: 60.0,
  min: 60.0,
  mins: 60.0,
  minute: 60.0,
  minutes: 60.0,
  s: 1.0,
  sec: 1.0,
  secs: 1.0,
  second: 1.0,
  seconds: 1.0,
};
const BOOL_TRUE_RE =
  /\b(?:yes|true|enabled|active|confirmed|approved|available|paid|completed|verified)\b/i;
const BOOL_TRUE_GLOBAL_RE =
  /\b(?:yes|true|enabled|active|confirmed|approved|available|paid|completed|verified)\b/gi;
const BOOL_EXPLICIT_FALSE_GLOBAL_RE =
  /\b(?:false|disabled|inactive|denied|rejected|unavailable|unpaid|canceled|cancelled|unconfirmed|unverified|failed)\b/gi;
const BOOL_FALSE_RE =
  /\b(?:no|false|disabled|inactive|denied|rejected|unavailable|unpaid|canceled|cancelled|unconfirmed|unverified|failed|not|none|never|cannot|neither|nor|nothing|(?:isn|aren|wasn|weren|didn|doesn|don|can|won|hasn|haven|hadn|shouldn|wouldn|couldn)['\u2019]t)\b/i;
const BOOL_KV_OR_STANDALONE_NO_RE = /(?:^|[:?]\s*)\b(?:no|none|never)\b(?:\s*[.!?]?\s*$)/i;
const ISO_DATE_STRICT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_STRICT_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?$/;
const ISO_DATE_IN_SPAN_RE = /(?<!\w)(\d{4}-\d{2}-\d{2})(?:(?=[Tt]\d{2}:\d{2})|(?!\w))/g;
const SLASH_DATE_RE = /(?<!\w)(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\w)/g;
const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};
const NAMED_DATE_RE =
  /\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b|\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(\d{4})\b/g;
const TIME_TOKEN_SOURCE =
  '(?:(?<![\\w+-])|(?<=\\d{4}-\\d{2}-\\d{2}[Tt]))(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:\\s*([AaPp][Mm]))?(?:(?=[Zz](?!\\w)|[+-]\\d{2}:?\\d{2})|(?!\\w))';
const TIME_TOKEN_RE = new RegExp(TIME_TOKEN_SOURCE, 'g');
const TIME_TOKEN_FULL_RE = new RegExp(`^${TIME_TOKEN_SOURCE}$`);

export const FieldType = {
  TEXT: 'text',
  NUMBER: 'number',
  DATE: 'date',
  TIME: 'time',
  DATETIME: 'datetime',
  DURATION: 'duration',
  BOOLEAN: 'boolean',
  LIST_TEXT: 'list_text',
  LIST_DATE: 'list_date',
} as const;

export type FieldType = (typeof FieldType)[keyof typeof FieldType];

export class TypedFieldSpec {
  readonly path: string;
  readonly fieldType: FieldType;
  readonly description: string;
  readonly required: boolean;

  constructor(init: {path: string; fieldType: FieldType; description: string; required?: boolean}) {
    if (!FLAT_POINTER_RE.test(init.path)) {
      throw new A2uiValidationError(
        `TypedFieldSpec.path must be a single-segment JSON Pointer (e.g. '/field'), got '${init.path}'.`,
      );
    }
    if (!init.description.trim()) {
      throw new A2uiValidationError(
        `TypedFieldSpec '${init.path}' requires a non-empty description.`,
      );
    }
    this.path = init.path;
    this.fieldType = init.fieldType;
    this.description = init.description;
    this.required = init.required ?? true;
    Object.freeze(this);
  }

  get key(): string {
    return this.path.slice(1).replace(/~1/g, '/').replace(/~0/g, '~');
  }
}

export class ProseTemplateSpec {
  readonly id: string;
  readonly description: string;
  readonly surface: ExpressSurfaceSpec | SurfaceTemplate;
  readonly fields: readonly TypedFieldSpec[];

  constructor(init: {
    id: string;
    description: string;
    surface: ExpressSurfaceSpec | SurfaceTemplate;
    fields: readonly TypedFieldSpec[];
  }) {
    if (typeof init.id !== 'string' || !init.id.trim()) {
      throw new A2uiValidationError('ProseTemplateSpec.id must be non-empty.');
    }
    if (init.id.trim() === 'none') {
      throw new A2uiValidationError(
        "ProseTemplateSpec.id cannot be 'none' (reserved for abstention).",
      );
    }
    if (init.fields.length === 0) {
      throw new A2uiValidationError(
        `ProseTemplateSpec '${init.id}' must declare at least one field.`,
      );
    }
    const seen = new Set<string>();
    for (const f of init.fields) {
      if (seen.has(f.path)) {
        throw new A2uiValidationError(
          `Duplicate field path '${f.path}' in ProseTemplateSpec '${init.id}'.`,
        );
      }
      seen.add(f.path);
    }
    this.id = init.id;
    this.description = init.description;
    this.surface = init.surface;
    this.fields = Object.freeze([...init.fields]);
    Object.freeze(this);
  }
}

export interface ExtractedFieldInit {
  readonly path: string;
  readonly value?: unknown;
  readonly found?: boolean;
  readonly confidence?: number;
  readonly pNull?: number;
  readonly truncated?: boolean;
  readonly needsReview?: boolean;
  readonly sourceSpan?: string | null;
}

export class ExtractedField {
  readonly path: string;
  readonly value: unknown;
  readonly found: boolean;
  readonly confidence: number;
  readonly pNull: number;
  readonly truncated: boolean;
  readonly needsReview: boolean;
  readonly sourceSpan: string | null;

  constructor(init: ExtractedFieldInit) {
    this.path = init.path;
    this.value = init.value ?? null;
    this.found = init.found ?? true;
    this.confidence = init.confidence ?? 1.0;
    this.pNull = init.pNull ?? 0.0;
    this.truncated = init.truncated ?? false;
    this.needsReview = init.needsReview ?? false;
    this.sourceSpan = init.sourceSpan ?? null;
    Object.freeze(this);
  }
}

export interface ExtractionResult {
  readonly fields: Readonly<Record<string, ExtractedField>>;
  readonly latencyMs: number;
  readonly modelId: string;
}

export class ExtractionThresholds {
  readonly minFieldConfidence: number;
  readonly maxPNull: number;
  readonly rejectTruncated: boolean;
  readonly rejectNeedsReview: boolean;
  readonly requireGroundedSpan: boolean;

  constructor(
    init: {
      minFieldConfidence?: number;
      maxPNull?: number;
      rejectTruncated?: boolean;
      rejectNeedsReview?: boolean;
      requireGroundedSpan?: boolean;
    } = {},
  ) {
    this.minFieldConfidence = validateUnitInterval(
      init.minFieldConfidence ?? 0.7,
      'minFieldConfidence',
    );
    this.maxPNull = validateUnitInterval(init.maxPNull ?? 0.5, 'maxPNull');
    this.rejectTruncated = init.rejectTruncated ?? true;
    this.rejectNeedsReview = init.rejectNeedsReview ?? true;
    this.requireGroundedSpan = init.requireGroundedSpan ?? true;
    Object.freeze(this);
  }
}

export class FieldExtractionError extends A2uiError {
  static readonly DEFAULT_CODE = 'FIELD_EXTRACTION_ERROR';

  constructor(message: string, code: string = FieldExtractionError.DEFAULT_CODE) {
    super(message, code);
    this.name = 'FieldExtractionError';
  }
}

/**
 * Per-call options a `FieldExtractor` receives.
 */
export interface FieldExtractOptions {
  readonly userQuery?: string;
  /** Aborted when the upgrader stops waiting, for example on timeout. */
  readonly signal?: AbortSignal;
}

export interface FieldExtractor {
  extract(
    prose: string,
    fields: readonly TypedFieldSpec[],
    options?: FieldExtractOptions,
  ): Promise<ExtractionResult>;
}

export type StructuredJsonCaller = (
  prompt: string,
  jsonSchema: Readonly<Record<string, unknown>>,
  options?: {readonly signal?: AbortSignal},
) => Promise<Record<string, unknown>>;

function fieldJsonSchema(fieldType: FieldType): Record<string, unknown> {
  switch (fieldType) {
    case FieldType.NUMBER:
      return {type: ['number', 'null']};
    case FieldType.BOOLEAN:
      return {type: ['boolean', 'null']};
    case FieldType.LIST_TEXT:
    case FieldType.LIST_DATE:
      return {type: ['array', 'null'], items: {type: 'string'}};
    default:
      return {type: ['string', 'null']};
  }
}

export function buildExtractionJsonSchema(
  fields: readonly TypedFieldSpec[],
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    properties[field.path] = {
      type: 'object',
      description: field.description,
      properties: {
        value: fieldJsonSchema(field.fieldType),
        found: {type: 'boolean'},
        source_span: {type: ['string', 'null']},
        confidence: {type: 'number', minimum: 0, maximum: 1},
        p_null: {type: 'number', minimum: 0, maximum: 1},
        truncated: {type: 'boolean'},
        needs_review: {type: 'boolean'},
      },
      required: ['value', 'found', 'source_span'],
      additionalProperties: false,
    };
  }
  return {
    type: 'object',
    properties,
    required: fields.map(f => f.path),
    additionalProperties: false,
  };
}

export function buildExtractionPrompt(
  prose: string,
  fields: readonly TypedFieldSpec[],
  userQuery = '',
): string {
  const fieldLines = fields.map(
    f => `- ${f.path} (${f.fieldType}${f.required ? ', required' : ''}): ${f.description}`,
  );
  const queryLine = userQuery ? `User query: ${quotePromptValue(userQuery)}\n` : '';
  return (
    `Extract the requested typed fields strictly from the prose below. ` +
    `Quote the exact verbatim source_span from the prose for each found field.\n` +
    `${queryLine}Fields:\n${fieldLines.join('\n')}\n\nProse:\n${prose}`
  );
}

/**
 * Converts one raw structured-output entry into an `ExtractedField`, failing
 * closed: a missing `confidence` reads as 0.0, a missing `p_null` as 1.0,
 * only `found: true` counts as found, and any truthy `truncated` or
 * `needs_review` counts as set.
 */
function extractedFieldFromEntry(path: string, entry: unknown): ExtractedField {
  if (!isPlainObject(entry)) {
    return new ExtractedField({path, found: false, value: null});
  }
  return new ExtractedField({
    path,
    value: entry.value ?? null,
    found: entry.found === true,
    confidence: typeof entry.confidence === 'number' ? entry.confidence : 0.0,
    pNull: typeof entry.p_null === 'number' ? entry.p_null : 1.0,
    truncated: Boolean(entry.truncated),
    needsReview: Boolean(entry.needs_review),
    sourceSpan: typeof entry.source_span === 'string' ? entry.source_span : null,
  });
}

export class StructuredOutputExtractor implements FieldExtractor {
  private readonly _caller: StructuredJsonCaller;
  readonly modelId: string;

  constructor(caller: StructuredJsonCaller, options: {modelId?: string} = {}) {
    this._caller = caller;
    this.modelId = options.modelId ?? 'structured-json';
  }

  async extract(
    prose: string,
    fields: readonly TypedFieldSpec[],
    options: FieldExtractOptions = {},
  ): Promise<ExtractionResult> {
    const start = performance.now();
    const schema = buildExtractionJsonSchema(fields);
    const prompt = buildExtractionPrompt(prose, fields, options.userQuery ?? '');
    let raw: unknown;
    try {
      raw = await this._caller(prompt, schema, {signal: options.signal});
    } catch (err) {
      throw new FieldExtractionError(`Structured extractor call failed: ${String(err)}`);
    }
    if (!isPlainObject(raw)) {
      throw new FieldExtractionError(
        `Structured extractor must return a JSON object, got ${raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw}.`,
        'FIELD_EXTRACTION_CONTRACT_ERROR',
      );
    }
    const extracted: Record<string, ExtractedField> = {};
    for (const field of fields) {
      extracted[field.path] = extractedFieldFromEntry(field.path, raw[field.path]);
    }
    return Object.freeze({
      fields: Object.freeze(extracted),
      latencyMs: performance.now() - start,
      modelId: this.modelId,
    });
  }
}

export class DeterministicMockExtractor implements FieldExtractor {
  private readonly _fields: Readonly<Record<string, ExtractedField>>;
  readonly modelId: string;
  callCount = 0;

  constructor(fields: Readonly<Record<string, ExtractedField>>, options: {modelId?: string} = {}) {
    this._fields = {...fields};
    this.modelId = options.modelId ?? 'mock-extractor';
  }

  async extract(_prose: string, fields: readonly TypedFieldSpec[]): Promise<ExtractionResult> {
    this.callCount++;
    const out: Record<string, ExtractedField> = {};
    for (const spec of fields) {
      const scripted = this._fields[spec.path];
      out[spec.path] = scripted ?? new ExtractedField({path: spec.path, found: false, value: null});
    }
    return Object.freeze({
      fields: Object.freeze(out),
      latencyMs: 0.1,
      modelId: this.modelId,
    });
  }
}

export interface ProseUpgradeResult {
  readonly messages: readonly AgentToRendererMessage[];
  readonly templateId: string | null;
  readonly extractedData: Readonly<Record<string, unknown>>;
  readonly abstained: boolean;
  readonly reason: string;
  readonly gateProbability: number;
  readonly templateConfidence: number;
  readonly decisionCalls: number;
  readonly extractionLatencyMs: number;
}

function normalizeText(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenBoundarySearch(
  haystack: string,
  needle: string,
  ignoreCase = false,
): RegExpExecArray | null {
  if (!needle) return null;
  const prefix = /\w/.test(needle[0]) ? '(?<![\\w-])' : '';
  const suffix = /\w/.test(needle[needle.length - 1]) ? '(?![\\w-])' : '';
  const re = new RegExp(`${prefix}${escapeRegExp(needle)}${suffix}`, ignoreCase ? 'i' : '');
  return re.exec(haystack);
}

function hasPrecedingNegation(prefix: string, matchedText = '', window = 3): boolean {
  const parts = prefix.split(CLAUSE_SPLIT_RE);
  const clause = parts[parts.length - 1] ?? '';
  const matches = clause.match(WORD_TOKEN_RE) ?? [];
  const tokens = matches.map(tok => tok.replace(/\u2019/g, "'").toLowerCase()).slice(-window);
  if (tokens.length === 0) return false;
  if (tokens.some(tok => NEGATION_WORDS.has(tok))) return true;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === 'no' && tokens[i + 1] === 'longer') return true;
  }
  if (tokens[tokens.length - 1] === 'no') {
    const stripped = matchedText.trimStart();
    if (stripped && (stripped[0] === '#' || /\d/.test(stripped))) {
      return false;
    }
    return true;
  }
  return false;
}

function formatValidCalendarDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoDate(value: string): string | null {
  const match = ISO_DATE_STRICT_RE.exec(value);
  if (!match) return null;
  return formatValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

function extractDatesFromSpan(span: string): Set<string> {
  const found = new Set<string>();
  for (const match of span.matchAll(ISO_DATE_IN_SPAN_RE)) {
    const parsed = parseIsoDate(match[1]);
    if (parsed) found.add(parsed);
  }
  for (const match of span.matchAll(SLASH_DATE_RE)) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const year = Number(match[3]);
    const [month, day] = first > 12 ? [second, first] : [first, second];
    const parsed = formatValidCalendarDate(year, month, day);
    if (parsed) found.add(parsed);
  }
  for (const match of span.matchAll(NAMED_DATE_RE)) {
    let mon: number | undefined;
    let day: number;
    let year: number;
    if (match[1]) {
      mon = MONTH_NAMES[match[1].toLowerCase()];
      day = Number(match[2]);
      year = Number(match[3]);
    } else {
      mon = MONTH_NAMES[match[5].toLowerCase()];
      day = Number(match[4]);
      year = Number(match[6]);
    }
    if (mon !== undefined) {
      const parsed = formatValidCalendarDate(year, mon, day);
      if (parsed) found.add(parsed);
    }
  }
  return found;
}

function dateMatchesSpan(value: string, normSpan: string): boolean {
  const valNorm = normalizeText(value);
  const target = parseIsoDate(valNorm);
  if (target === null) return false;
  if (tokenBoundarySearch(normSpan, valNorm, true) !== null) return true;
  return extractDatesFromSpan(normSpan).has(target);
}

function parseTimeMatch(
  hStr: string,
  mStr: string,
  sStr: string | undefined,
  ampmStr: string | undefined,
): readonly [number, number, number | null] | null {
  let h = Number(hStr);
  const m = Number(mStr);
  const s = sStr !== undefined ? Number(sStr) : null;
  const ampm = (ampmStr ?? '').toLowerCase();
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === 'pm' && h < 12) h += 12;
    else if (ampm === 'am' && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return null;
  }
  if (m < 0 || m > 59) return null;
  if (s !== null && (s < 0 || s > 59)) return null;
  return [h, m, s];
}

/**
 * Returns the time tokens to compare: those overlapping the span inside the
 * prose when its bounds are known, or those inside the span text otherwise.
 */
function timeCandidates(
  normSpan: string,
  normProse?: string,
  spanBounds?: readonly [number, number],
): RegExpMatchArray[] {
  if (normProse === undefined || spanBounds === undefined) {
    return [...normSpan.matchAll(TIME_TOKEN_RE)];
  }
  const [start, end] = spanBounds;
  return [...normProse.matchAll(TIME_TOKEN_RE)].filter(m => {
    const mStart = m.index ?? 0;
    return mStart < end && mStart + m[0].length > start;
  });
}

/** Seconds match when both are equal, or when the one given is zero. */
function secondsCompatible(targetS: number | null, s: number | null): boolean {
  if (targetS !== null && s !== null) return s === targetS;
  if (targetS !== null) return targetS === 0;
  return s === null || s === 0;
}

function timeMatchesSpan(
  value: string,
  normSpan: string,
  normProse?: string,
  spanBounds?: readonly [number, number],
): boolean {
  const valMatch = TIME_TOKEN_FULL_RE.exec(normalizeText(value));
  if (!valMatch) return false;
  const target = parseTimeMatch(valMatch[1], valMatch[2], valMatch[3], valMatch[4]);
  if (!target) return false;
  const [targetH, targetM, targetS] = target;
  return timeCandidates(normSpan, normProse, spanBounds).some(m => {
    const parsed = parseTimeMatch(m[1], m[2], m[3], m[4]);
    return (
      parsed !== null &&
      parsed[0] === targetH &&
      parsed[1] === targetM &&
      secondsCompatible(targetS, parsed[2])
    );
  });
}

function clauseBoundsIn(text: string, start: number, end: number): readonly [number, number] {
  let clauseStart = 0;
  for (const punct of text.slice(0, start).matchAll(CLAUSE_SPLIT_GLOBAL_RE)) {
    clauseStart = (punct.index ?? 0) + punct[0].length;
  }
  const rest = text.slice(end);
  const nextPunct = CLAUSE_SPLIT_RE.exec(rest);
  const clauseEnd = nextPunct ? end + nextPunct.index : text.length;
  return [clauseStart, clauseEnd];
}

function datetimeMatchesSpan(
  value: string,
  normSpan: string,
  normProse?: string,
  spanBounds?: readonly [number, number],
): boolean {
  const valNorm = normalizeText(value);
  const dtMatch = ISO_DATETIME_STRICT_RE.exec(valNorm);
  if (!dtMatch) return false;
  const dateStr = formatValidCalendarDate(
    Number(dtMatch[1]),
    Number(dtMatch[2]),
    Number(dtMatch[3]),
  );
  if (!dateStr) return false;
  const hour = dtMatch[4] !== undefined ? Number(dtMatch[4]) : 0;
  const minute = dtMatch[5] !== undefined ? Number(dtMatch[5]) : 0;
  const second = dtMatch[6] !== undefined ? Number(dtMatch[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return false;

  if (!extractDatesFromSpan(normSpan).has(dateStr)) return false;

  let hasContextTime: boolean;
  if (normProse !== undefined && spanBounds !== undefined) {
    const [clauseStart, clauseEnd] = clauseBoundsIn(normProse, spanBounds[0], spanBounds[1]);
    const clauseText = normProse.slice(clauseStart, clauseEnd);
    hasContextTime = [...clauseText.matchAll(TIME_TOKEN_RE)].length > 0;
  } else {
    hasContextTime = [...normSpan.matchAll(TIME_TOKEN_RE)].length > 0;
  }
  if (hasContextTime || hour !== 0 || minute !== 0 || second !== 0) {
    const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
    return timeMatchesSpan(timeStr, normSpan, normProse, spanBounds);
  }
  return true;
}

function durationMatchesSpan(value: string, normSpan: string): boolean {
  const valNorm = normalizeText(value);
  const iso = ISO_DURATION_TOTAL_RE.exec(valNorm);
  const hasIsoPart = iso !== null && iso.slice(1).some(g => g !== undefined);
  const isDurationShaped = hasIsoPart || SPAN_DURATION_FULL_RE.test(valNorm);
  if (isDurationShaped && tokenBoundarySearch(normSpan, valNorm, true) !== null) {
    return true;
  }
  if (!iso || !hasIsoPart) return false;
  const isoSeconds =
    Number(iso[1] ?? 0) * 604800.0 +
    Number(iso[2] ?? 0) * 86400.0 +
    Number(iso[3] ?? 0) * 3600.0 +
    Number(iso[4] ?? 0) * 60.0 +
    Number(iso[5] ?? 0);

  const hasDistanceCue = DISTANCE_CUE_RE.test(normSpan);
  const spanTokens = [...normSpan.matchAll(SPAN_DURATION_TOKEN_RE)].filter(
    m => !(hasDistanceCue && m[3] !== undefined && m[3].toLowerCase() === 'm'),
  );
  if (spanTokens.length === 0) return false;

  const groups: RegExpMatchArray[][] = [[spanTokens[0]]];
  for (let i = 1; i < spanTokens.length; i++) {
    const match = spanTokens[i];
    const prevGroup = groups[groups.length - 1];
    const prev = prevGroup[prevGroup.length - 1];
    const prevEnd = (prev.index ?? 0) + prev[0].length;
    const gap = normSpan.slice(prevEnd, match.index ?? prevEnd);
    if (DURATION_JOINER_RE.test(gap)) {
      prevGroup.push(match);
    } else {
      groups.push([match]);
    }
  }

  for (const group of groups) {
    let phraseSeconds = 0.0;
    for (const m of group) {
      const unit = (m[2] ?? m[3] ?? '').toLowerCase();
      phraseSeconds += Number(m[1]) * (UNIT_TO_SECONDS[unit] ?? 0);
    }
    const tol = Math.max(1e-6 * Math.max(Math.abs(isoSeconds), Math.abs(phraseSeconds)), 1e-6);
    if (Math.abs(isoSeconds - phraseSeconds) <= tol) {
      return true;
    }
  }
  return false;
}

function textGroundedWithoutNegation(
  normProse: string,
  normSpan: string,
  normVal: string,
): boolean {
  if (!normVal) return false;
  const spanMatch = tokenBoundarySearch(normSpan, normVal);
  if (!spanMatch) return false;
  if (hasPrecedingNegation(normSpan.slice(0, spanMatch.index), normVal, 1)) {
    return false;
  }
  const proseSpanMatch = tokenBoundarySearch(normProse, normSpan);
  if (!proseSpanMatch) return false;
  const valStartInProse = proseSpanMatch.index + spanMatch.index;
  if (hasPrecedingNegation(normProse.slice(0, valStartInProse), normVal, 1)) {
    return false;
  }
  return true;
}

function booleanFalseGrounded(normSpan: string): boolean {
  for (const match of normSpan.matchAll(BOOL_EXPLICIT_FALSE_GLOBAL_RE)) {
    const start = match.index ?? 0;
    if (!hasPrecedingNegation(normSpan.slice(0, start), match[0], 3)) {
      return true;
    }
  }
  if (BOOL_KV_OR_STANDALONE_NO_RE.test(normSpan)) return true;
  for (const trueMatch of normSpan.matchAll(BOOL_TRUE_GLOBAL_RE)) {
    const start = trueMatch.index ?? 0;
    if (hasPrecedingNegation(normSpan.slice(0, start), trueMatch[0], 3)) {
      return true;
    }
  }
  return false;
}

interface GroundingContext {
  readonly normProse: string;
  readonly normSpan: string;
  /** Start and end of the span inside `normProse`. */
  readonly spanBounds: readonly [number, number];
}

function numberGrounded(value: number, ctx: GroundingContext): boolean {
  if (!Number.isFinite(value)) return false;
  for (const match of ctx.normProse.matchAll(NUMBER_TOKEN_RE)) {
    const mStart = match.index ?? 0;
    const mEnd = mStart + match[0].length;
    if (mStart < ctx.spanBounds[0] || mEnd > ctx.spanBounds[1]) continue;
    const parsed = Number(match[0].replace(/,/g, ''));
    const tol = Math.max(1e-6 * Math.max(Math.abs(parsed), Math.abs(value)), 1e-9);
    if (Number.isFinite(parsed) && Math.abs(parsed - value) <= tol) {
      return true;
    }
  }
  return false;
}

function booleanTrueGrounded(ctx: GroundingContext): boolean {
  const {normProse, normSpan} = ctx;
  const trueMatch = BOOL_TRUE_RE.exec(normSpan);
  if (!trueMatch) return false;
  const [clauseStart, clauseEnd] = clauseBoundsIn(
    normSpan,
    trueMatch.index,
    trueMatch.index + trueMatch[0].length,
  );
  if (BOOL_FALSE_RE.test(normSpan.slice(clauseStart, clauseEnd))) return false;
  if (hasPrecedingNegation(normSpan.slice(0, trueMatch.index), trueMatch[0], 3)) return false;
  const valStartInProse = ctx.spanBounds[0] + trueMatch.index;
  return !hasPrecedingNegation(normProse.slice(0, valStartInProse), trueMatch[0], 3);
}

function everyStringItem(value: unknown, check: (item: string) => boolean): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(item => typeof item === 'string' && check(item))
  );
}

/**
 * Per-type grounding checks. Each assumes `field.value` already has the
 * runtime type its `FieldType` requires (see `valueMatchesFieldType`).
 */
const GROUNDING_CHECKS: Readonly<
  Record<FieldType, (value: unknown, ctx: GroundingContext) => boolean>
> = {
  [FieldType.TEXT]: (value, ctx) =>
    textGroundedWithoutNegation(ctx.normProse, ctx.normSpan, normalizeText(value as string)),
  [FieldType.LIST_TEXT]: (value, ctx) =>
    everyStringItem(value, item =>
      textGroundedWithoutNegation(ctx.normProse, ctx.normSpan, normalizeText(item)),
    ),
  [FieldType.NUMBER]: (value, ctx) => numberGrounded(value as number, ctx),
  [FieldType.BOOLEAN]: (value, ctx) =>
    value ? booleanTrueGrounded(ctx) : booleanFalseGrounded(ctx.normSpan),
  [FieldType.DATE]: (value, ctx) => dateMatchesSpan(value as string, ctx.normSpan),
  [FieldType.LIST_DATE]: (value, ctx) =>
    everyStringItem(value, item => dateMatchesSpan(item, ctx.normSpan)),
  [FieldType.TIME]: (value, ctx) =>
    timeMatchesSpan(value as string, ctx.normSpan, ctx.normProse, ctx.spanBounds),
  [FieldType.DATETIME]: (value, ctx) =>
    datetimeMatchesSpan(value as string, ctx.normSpan, ctx.normProse, ctx.spanBounds),
  [FieldType.DURATION]: (value, ctx) => durationMatchesSpan(value as string, ctx.normSpan),
};

function isFieldValueGrounded(spec: TypedFieldSpec, field: ExtractedField, prose: string): boolean {
  const span = field.sourceSpan;
  if (!span || !span.trim()) return false;
  const normProse = normalizeText(prose);
  const normSpan = normalizeText(span);
  const proseSpanMatch = tokenBoundarySearch(normProse, normSpan);
  if (!proseSpanMatch) return false;
  const check = GROUNDING_CHECKS[spec.fieldType];
  if (!check || !valueMatchesFieldType(spec.fieldType, field.value)) return false;
  return check(field.value, {
    normProse,
    normSpan,
    spanBounds: [proseSpanMatch.index, proseSpanMatch.index + proseSpanMatch[0].length],
  });
}

/**
 * Returns whether `value` has the runtime type `fieldType` requires.
 */
function valueMatchesFieldType(fieldType: FieldType, value: unknown): boolean {
  switch (fieldType) {
    case FieldType.NUMBER:
      return typeof value === 'number' && Number.isFinite(value);
    case FieldType.BOOLEAN:
      return typeof value === 'boolean';
    case FieldType.LIST_TEXT:
    case FieldType.LIST_DATE:
      return Array.isArray(value) && value.every(item => typeof item === 'string');
    case FieldType.TEXT:
    case FieldType.DATE:
    case FieldType.TIME:
    case FieldType.DATETIME:
    case FieldType.DURATION:
      return typeof value === 'string';
    default:
      return false;
  }
}

async function awaitExtractorWithTimeout(
  run: (signal: AbortSignal) => Promise<ExtractionResult>,
  timeoutSeconds: number | null,
): Promise<ExtractionResult> {
  const controller = new AbortController();
  return await raceWithAbortingTimeout(
    Promise.resolve().then(() => run(controller.signal)),
    timeoutSeconds,
    controller,
    () =>
      new FieldExtractionError(
        `Field extractor timed out after ${timeoutSeconds}s.`,
        'FIELD_EXTRACTION_TIMEOUT',
      ),
  );
}

/**
 * Checks the extractor's flags and scores, treating a non-finite
 * `confidence` or `pNull` as a failure.
 */
function scoreFailure(
  spec: TypedFieldSpec,
  field: ExtractedField,
  thresholds: ExtractionThresholds,
): string | null {
  if (thresholds.rejectTruncated && field.truncated) {
    return `Field '${spec.path}' was truncated.`;
  }
  if (thresholds.rejectNeedsReview && field.needsReview) {
    return `Field '${spec.path}' flagged needs_review.`;
  }
  if (!Number.isFinite(field.confidence) || field.confidence < thresholds.minFieldConfidence) {
    return `Field '${spec.path}' confidence ${field.confidence} below threshold.`;
  }
  if (!Number.isFinite(field.pNull) || field.pNull >= thresholds.maxPNull) {
    return `Field '${spec.path}' p_null ${field.pNull} exceeds threshold.`;
  }
  return null;
}

function checkFieldGuardrails(
  spec: TypedFieldSpec,
  field: ExtractedField | undefined,
  prose: string,
  thresholds: ExtractionThresholds,
): string | null {
  if (!field || !field.found || field.value === null || field.value === undefined) {
    return spec.required ? `Missing required field '${spec.path}'.` : null;
  }
  if (!valueMatchesFieldType(spec.fieldType, field.value)) {
    return `Field '${spec.path}' value does not match field type '${spec.fieldType}'.`;
  }
  const failure = scoreFailure(spec, field, thresholds);
  if (failure !== null) return failure;
  if (thresholds.requireGroundedSpan && !isFieldValueGrounded(spec, field, prose)) {
    return `Field '${spec.path}' failed grounding check against prose.`;
  }
  return null;
}

export interface ProseSurfaceUpgraderOptions {
  readonly transportCatalogs: readonly CatalogApi[];
  readonly templates: readonly ProseTemplateSpec[];
  readonly gateThreshold?: number;
  readonly minTemplateConfidence?: number;
  readonly thresholds?: ExtractionThresholds;
  readonly timeoutSeconds?: number | null;
  /**
   * Optional secret predicate applied to the extracted data. A custom function
   * adds to the built-in secret filter; a `DefaultSecretFilter` replaces it.
   */
  readonly isSecret?: SecretPredicate;
}

export interface UpgradeProseOptions {
  readonly userQuery?: string;
  readonly surfaceId?: string;
  readonly rendererState?: RendererState;
  /** JSON Pointer paths to drop from the extracted data before rendering. */
  readonly exclude?: readonly string[];
}

export class ProseSurfaceUpgrader {
  private readonly _model: DecisionModel;
  private readonly _extractor: FieldExtractor;
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _compiler: ExpressCompiler;
  private readonly _templates: readonly ProseTemplateSpec[];
  private readonly _gateThreshold: number;
  private readonly _minTemplateConfidence: number;
  private readonly _thresholds: ExtractionThresholds;
  private readonly _timeoutSeconds: number | null;
  private readonly _isSecret?: SecretPredicate;

  constructor(
    decisionModel: DecisionModel,
    extractor: FieldExtractor,
    options: ProseSurfaceUpgraderOptions,
  ) {
    requireV10Catalogs(options.transportCatalogs, 'ProseSurfaceUpgrader');
    if (options.templates.length === 0) {
      throw new A2uiValidationError('ProseSurfaceUpgrader requires at least one template.');
    }
    const seenIds = new Set<string>();
    for (const tmpl of options.templates) {
      if (seenIds.has(tmpl.id)) {
        throw new A2uiCatalogError(`Duplicate ProseTemplateSpec id '${tmpl.id}'.`);
      }
      seenIds.add(tmpl.id);
    }
    this._model = decisionModel;
    this._extractor = extractor;
    this._catalogs = Object.freeze([...options.transportCatalogs]);
    this._compiler = new ExpressCompiler([...this._catalogs]);
    this._templates = Object.freeze([...options.templates]);
    this._gateThreshold = validateUnitInterval(
      options.gateThreshold ?? DEFAULT_GATE_THRESHOLD,
      'gateThreshold',
    );
    this._minTemplateConfidence = validateUnitInterval(
      options.minTemplateConfidence ?? DEFAULT_MIN_TEMPLATE_CONFIDENCE,
      'minTemplateConfidence',
    );
    this._thresholds = options.thresholds ?? new ExtractionThresholds();
    this._timeoutSeconds = options.timeoutSeconds ?? null;
    this._isSecret = options.isSecret;
  }

  async upgrade(prose: string, options: UpgradeProseOptions = {}): Promise<ProseUpgradeResult> {
    const userQuery = options.userQuery ?? '';
    const selection = await this.selectTemplate(prose, userQuery);
    if (typeof selection.outcome === 'string') {
      return proseResult({...selection.scores, reason: selection.outcome});
    }
    const template = selection.outcome;
    const scores = {...selection.scores, templateId: template.id};

    const extractStart = performance.now();
    let extraction: ExtractionResult;
    try {
      extraction = await awaitExtractorWithTimeout(
        signal => this._extractor.extract(prose, template.fields, {userQuery, signal}),
        this._timeoutSeconds,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return proseResult({
        ...scores,
        reason: `Extractor failed: ${message}`,
        extractionLatencyMs: performance.now() - extractStart,
      });
    }
    const extractionLatencyMs = extraction.latencyMs;
    const dataModel = this.validatedDataModel(template, extraction, prose, options.exclude ?? []);
    if (typeof dataModel === 'string') {
      return proseResult({...scores, reason: dataModel, extractionLatencyMs});
    }

    const surfaceId = options.surfaceId ?? `prose_${template.id}`;
    const rendered =
      template.surface instanceof ExpressSurfaceSpec
        ? renderSingleSurfaceExpress(this._compiler, template.surface.dsl, {
            surfaceId,
            dataModel,
            templateId: template.id,
            label: 'Prose surface template',
          })
        : template.surface.render(surfaceId, dataModel);
    const state = options.rendererState ?? new RendererState([...this._catalogs]);
    const messages = withSurfaceReplacement(state, surfaceId, rendered);
    state.commit(messages);

    return proseResult({
      ...scores,
      messages,
      extractedData: Object.freeze(dataModel),
      abstained: false,
      reason: 'upgraded',
      extractionLatencyMs,
    });
  }

  /**
   * Scores the prose gate and template selector, returning the chosen
   * template or the reason to abstain.
   */
  private async selectTemplate(
    prose: string,
    userQuery: string,
  ): Promise<{
    readonly outcome: ProseTemplateSpec | string;
    readonly scores: {gateProbability: number; templateConfidence: number};
  }> {
    const batch = new DecisionBatch({
      state: userQuery ? `Query: ${quotePromptValue(userQuery)}\nProse: ${prose}` : prose,
      questions: [
        new DecisionQuestion({
          id: 'gate:has_structured_content',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Does this prose contain structured factual content suitable for a UI surface?',
        }),
        new DecisionQuestion({
          id: 'select:template',
          kind: QuestionKind.CHOICE,
          prompt: 'Which registered prose upgrade template matches this content?',
          options: this._templates.map(t => t.id),
          optionTexts: this._templates.map(t => t.description),
          allowNone: true,
        }),
      ],
    });
    const answers = await invokeDecisionModel(this._model, batch, {
      timeoutSeconds: this._timeoutSeconds,
    });
    const byId = new Map(answers.map(a => [a.questionId, a]));
    const gateProbability = byId.get('gate:has_structured_content')?.yes ?? 0.0;
    const tmplAns = byId.get('select:template');
    const scores = {gateProbability, templateConfidence: tmplAns ? tmplAns.top()[1] : 0.0};
    if (gateProbability < this._gateThreshold) {
      return {
        outcome: `Prose gate rejected content (p=${gateProbability.toFixed(2)} < ${this._gateThreshold}).`,
        scores,
      };
    }
    const chosenId = tmplAns?.pick({minProbability: this._minTemplateConfidence}) ?? null;
    const template = chosenId ? this._templates.find(t => t.id === chosenId) : undefined;
    return {
      outcome: template ?? 'Template selector abstained or below confidence threshold.',
      scores,
    };
  }

  /**
   * Applies the field guardrails and secret redaction, returning the data
   * model or the first failure.
   *
   * A failing optional field is dropped; a failing required field, or a
   * required field or surface path missing after redaction, abstains.
   */
  private validatedDataModel(
    template: ProseTemplateSpec,
    extraction: ExtractionResult,
    prose: string,
    exclude: readonly string[],
  ): Record<string, unknown> | string {
    const extracted: Record<string, unknown> = {};
    for (const spec of template.fields) {
      const field = extraction.fields[spec.path];
      const failure = checkFieldGuardrails(spec, field, prose, this._thresholds);
      if (failure !== null) {
        if (spec.required) return failure;
        continue;
      }
      if (field && field.found && field.value !== null && field.value !== undefined) {
        extracted[spec.key] = field.value;
      }
    }
    const dataModel = redactPayload(extracted, {exclude, isSecret: this._isSecret});
    const requiredPaths = [
      ...template.fields.filter(spec => spec.required).map(spec => spec.path),
      ...(template.surface.requiredPaths ?? []),
    ];
    const missing = requiredPaths.find(path => !resolveJsonPointer(dataModel, path).found);
    if (missing !== undefined) {
      return `Required field redacted or missing: '${missing}'.`;
    }
    return dataModel;
  }
}

function proseResult(
  fields: Partial<ProseUpgradeResult> & {
    reason: string;
    gateProbability: number;
    templateConfidence: number;
  },
): ProseUpgradeResult {
  return Object.freeze({
    messages: fields.messages ?? [],
    templateId: fields.templateId ?? null,
    extractedData: fields.extractedData ?? {},
    abstained: fields.abstained ?? true,
    reason: fields.reason,
    gateProbability: fields.gateProbability,
    templateConfidence: fields.templateConfidence,
    decisionCalls: fields.decisionCalls ?? 1,
    extractionLatencyMs: fields.extractionLatencyMs ?? 0.0,
  });
}
