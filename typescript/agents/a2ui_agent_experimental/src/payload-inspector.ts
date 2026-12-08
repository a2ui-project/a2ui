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
 * JSON Pointer payload inspector, semantic type classifier, and secret redactor.
 */

import {A2uiValidationError} from '@a2ui/agent';

import {isPlainObject} from './internal.js';
import {SemanticType} from './models.js';

export type PointerValueType = 'string' | 'number' | 'boolean' | 'array' | 'object';

const FORBIDDEN_POINTER_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const MAX_INSPECT_DEPTH = 16;
const MAX_INSPECT_POINTERS = 500;

const CAMEL_SPLIT_RE = /([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g;
const KEY_SEP_RE = /[\s_\-/~.:]+/;
const LETTER_DIGIT_SPLIT_RE = /([A-Za-z])([0-9])|([0-9])([A-Za-z])/g;

const EMAIL_RE = /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/;
const PHONE_RE =
  /^(?:\+\d[\d\s().-]{6,18}\d|\(\d{3}\)\s*\d{3}[-\s]\d{4}|\d{3}[-\s]\d{3}[-\s]\d{4})$/;
const HTTP_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLASH_DATE_RE = /^\d{1,2}\/\d{1,2}\/\d{4}$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const TIME_RE = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[APap][Mm])?$/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const CURRENCY_STR_RE =
  /^(?:[$€£¥₹]\s*-?\d[\d,]*(?:\.\d+)?|(?:USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR)\s+-?\d[\d,]*(?:\.\d+)?|-?\d[\d,]*(?:\.\d+)?\s+(?:USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR))$/i;
const PERCENT_STR_RE = /^[+-]?\d+(?:\.\d+)?\s*%$/;
const RATING_STR_RE = /^(?:\d+(?:\.\d+)?\s*(?:\/|out of)\s*(?:5|10)|[★☆]{3,10})$/i;

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.avif',
  '.bmp',
  '.ico',
]);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.m3u8']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac', '.opus']);
const DOCUMENT_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.csv',
  '.rtf',
]);

const IMAGE_KEY_HINTS = new Set([
  'logo',
  'icon',
  'avatar',
  'portrait',
  'cover',
  'poster',
  'thumbnail',
  'banner',
  'hero',
  'image',
  'img',
  'photo',
  'picture',
  'thumb',
]);
const VIDEO_KEY_HINTS = new Set(['video', 'clip', 'trailer', 'stream', 'movie']);
const AUDIO_KEY_HINTS = new Set(['audio', 'track', 'song', 'podcast', 'voice', 'sound']);
const DOCUMENT_KEY_HINTS = new Set([
  'document',
  'doc',
  'pdf',
  'invoice',
  'receipt',
  'report',
  'contract',
  'attachment',
]);
const COUNT_KEY_HINTS = new Set([
  'count',
  'total',
  'num',
  'number',
  'qty',
  'quantity',
  'items',
  'size',
  'length',
]);
const CURRENCY_KEY_HINTS = new Set([
  'price',
  'cost',
  'amount',
  'fee',
  'total',
  'subtotal',
  'tax',
  'salary',
  'budget',
  'balance',
  'fare',
  'revenue',
  'currency',
]);
const PERCENT_KEY_HINTS = new Set([
  'percent',
  'percentage',
  'pct',
  'progress',
  'completion',
  'discount',
  'rate',
]);
const RATING_KEY_HINTS = new Set(['rating', 'stars', 'score']);
const STATUS_KEY_HINTS = new Set(['status', 'state', 'phase', 'severity', 'priority', 'level']);
const TITLE_KEY_HINTS = new Set(['title', 'headline', 'heading', 'subject', 'summary']);
const NAME_KEY_HINTS = new Set(['name', 'fullname', 'username', 'author', 'owner', 'creator']);
const ID_KEY_HINTS = new Set(['id', 'uuid', 'guid', 'code', 'sku', 'slug', 'ref']);

const SECRET_EXACT_TOKENS = new Set([
  'secret',
  'secrets',
  'passwd',
  'pwd',
  'passphrase',
  'apikey',
  'apitoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'bearertoken',
  'privatekey',
  'clientsecret',
  'credential',
  'credentials',
  'jwt',
  'oauth',
  'cookie',
  'cookies',
  'cvv',
  'cvc',
  'pin',
]);
const SECRET_STANDALONE_TOKENS = new Set([
  'auth',
  'authorization',
  'bearer',
  'signature',
  'sig',
  'key',
]);
const SECRET_SUFFIX_TOKENS = new Set([
  'secret',
  'key',
  'hash',
  'salt',
  'signature',
  'credential',
  'credentials',
]);
const BENIGN_TOKEN_PREFIXES = new Set([
  'max',
  'input',
  'output',
  'prompt',
  'completion',
  'total',
  'context',
  'budget',
  'limit',
]);
const SECRET_TOKEN_PAIRS = new Set([
  'api:key',
  'access:key',
  'private:key',
  'signing:key',
  'encryption:key',
  'session:id',
  'bearer:token',
  'access:token',
  'refresh:token',
  'auth:token',
  'client:secret',
  'credit:card',
  'card:number',
]);
const BOOLEAN_FLAG_PREFIXES = new Set([
  'has',
  'is',
  'require',
  'requires',
  'enable',
  'enabled',
  'allow',
  'allows',
]);
const PASSWORD_METADATA_TOKENS = new Set([
  'hash',
  'updated',
  'changed',
  'expires',
  'expiry',
  'policy',
  'length',
  'min',
  'max',
  'strength',
  'hint',
  'reset',
]);

export function escapePointerSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function unescapePointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Splits a JSON Pointer into its `[parentPointer, unescapedLastKey]`.
 */
export function splitPointer(path: string): readonly [string, string] {
  const idx = path.lastIndexOf('/');
  if (idx === -1) {
    return ['', unescapePointerSegment(path)];
  }
  return [path.slice(0, idx), unescapePointerSegment(path.slice(idx + 1))];
}

function splitKeyTokens(key: string): string[] {
  const expanded = key.replace(CAMEL_SPLIT_RE, '$1$3 $2$4');
  return expanded
    .toLowerCase()
    .split(KEY_SEP_RE)
    .filter(tok => tok.length > 0);
}

/**
 * Turns a snake_case or camelCase field key into a human-readable title-case label.
 */
export function humanizeKey(key: string): string {
  const tokens = splitKeyTokens(key);
  if (tokens.length === 0) {
    return key;
  }
  return tokens.map(tok => tok.charAt(0).toUpperCase() + tok.slice(1)).join(' ');
}

export interface PointerSummaryInit {
  readonly path: string;
  readonly valueType: PointerValueType;
  readonly elementKeys?: readonly string[];
  readonly semanticType?: SemanticType | string;
  readonly key?: string;
  readonly label?: string;
  readonly samplePointers?: readonly string[];
}

export class PointerSummary {
  readonly path: string;
  readonly valueType: PointerValueType;
  readonly elementKeys: readonly string[];
  readonly semanticType: SemanticType | string;
  readonly key: string;
  readonly label: string;
  readonly samplePointers: readonly string[];

  constructor(init: PointerSummaryInit) {
    const [, derivedKey] = splitPointer(init.path);
    const key = init.key || derivedKey;
    this.path = init.path;
    this.valueType = init.valueType;
    this.elementKeys = Object.freeze([...(init.elementKeys ?? [])]);
    this.semanticType = init.semanticType ?? SemanticType.STRING;
    this.key = key;
    this.label = init.label || humanizeKey(key);
    this.samplePointers = Object.freeze([...(init.samplePointers ?? [])]);
    Object.freeze(this);
  }
}

export interface PointerTypeClassifier {
  classifyScalar(
    value: unknown,
    key: string,
    siblings?: Readonly<Record<string, unknown>>,
  ): SemanticType | string;
  classifyArrayField(
    values: readonly unknown[],
    key: string,
    siblingsPerItem?: readonly Readonly<Record<string, unknown>>[],
  ): SemanticType | string;
}

function urlExtension(raw: string): string {
  try {
    const pathname = new URL(raw.startsWith('www.') ? `https://${raw}` : raw).pathname;
    const dot = pathname.lastIndexOf('.');
    return dot === -1 ? '' : pathname.slice(dot).toLowerCase();
  } catch {
    return '';
  }
}

function classifyUrl(text: string, tokens: readonly string[]): SemanticType {
  const ext = urlExtension(text);
  const tokenSet = new Set(tokens);
  if (IMAGE_EXTENSIONS.has(ext) || tokens.some(t => IMAGE_KEY_HINTS.has(t))) {
    return SemanticType.IMAGE_URL;
  }
  if (VIDEO_EXTENSIONS.has(ext) || tokens.some(t => VIDEO_KEY_HINTS.has(t))) {
    return SemanticType.VIDEO_URL;
  }
  if (AUDIO_EXTENSIONS.has(ext) || tokens.some(t => AUDIO_KEY_HINTS.has(t))) {
    return SemanticType.AUDIO_URL;
  }
  if (DOCUMENT_EXTENSIONS.has(ext) || tokens.some(t => DOCUMENT_KEY_HINTS.has(t))) {
    return SemanticType.DOCUMENT_URL;
  }
  if (tokenSet.has('image')) {
    return SemanticType.IMAGE_URL;
  }
  return SemanticType.URL;
}

function classifyStringByValue(text: string, tokens: readonly string[]): SemanticType | null {
  if (EMAIL_RE.test(text)) return SemanticType.EMAIL;
  if (HTTP_URL_RE.test(text)) return classifyUrl(text, tokens);
  if (ISO_DATETIME_RE.test(text)) return SemanticType.DATETIME;
  if (ISO_DATE_RE.test(text) || SLASH_DATE_RE.test(text)) return SemanticType.DATE;
  if (TIME_RE.test(text)) return SemanticType.TIME;
  if (CURRENCY_STR_RE.test(text)) return SemanticType.CURRENCY;
  if (PERCENT_STR_RE.test(text)) return SemanticType.PERCENT;
  if (RATING_STR_RE.test(text)) return SemanticType.RATING;
  if (HEX_COLOR_RE.test(text)) return SemanticType.COLOR;
  if (PHONE_RE.test(text)) return SemanticType.PHONE;
  if (UUID_RE.test(text)) return SemanticType.IDENTIFIER;
  return null;
}

function classifyStringByKey(text: string, tokens: readonly string[]): SemanticType {
  if (tokens.some(t => STATUS_KEY_HINTS.has(t))) return SemanticType.STATUS;
  if (tokens.some(t => TITLE_KEY_HINTS.has(t))) return SemanticType.TITLE;
  if (tokens.some(t => NAME_KEY_HINTS.has(t))) return SemanticType.NAME;
  if (tokens.some(t => ID_KEY_HINTS.has(t))) return SemanticType.IDENTIFIER;
  if (text.length > 160) return SemanticType.LONG_TEXT;
  return SemanticType.STRING;
}

function classifyNumber(value: number, tokens: readonly string[]): SemanticType {
  if (tokens.some(t => CURRENCY_KEY_HINTS.has(t))) return SemanticType.CURRENCY;
  if (tokens.some(t => PERCENT_KEY_HINTS.has(t))) return SemanticType.PERCENT;
  if (tokens.some(t => RATING_KEY_HINTS.has(t))) return SemanticType.RATING;
  if (Number.isInteger(value)) {
    if (tokens.some(t => COUNT_KEY_HINTS.has(t))) return SemanticType.COUNT;
    return SemanticType.INTEGER;
  }
  return SemanticType.NUMBER;
}

/**
 * Classifies a scalar value and key into a `SemanticType`.
 */
export function classifyScalar(
  value: unknown,
  key: string,
  _siblings?: Readonly<Record<string, unknown>>,
): SemanticType {
  if (value === null || value === undefined) return SemanticType.EMPTY;
  if (typeof value === 'boolean') return SemanticType.BOOLEAN;
  const tokens = splitKeyTokens(key);
  if (typeof value === 'number') {
    return classifyNumber(value, tokens);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return SemanticType.EMPTY;
    return classifyStringByValue(trimmed, tokens) ?? classifyStringByKey(trimmed, tokens);
  }
  return SemanticType.STRING;
}

/**
 * Classifies an array column by majority vote across non-null samples.
 */
export function classifyArrayField(
  values: readonly unknown[],
  key: string,
  siblingsPerItem?: readonly Readonly<Record<string, unknown>>[],
): SemanticType {
  const counts = new Map<SemanticType, number>();
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    if (val === null || val === undefined) continue;
    const sem = classifyScalar(val, key, siblingsPerItem?.[i]);
    counts.set(sem, (counts.get(sem) ?? 0) + 1);
  }
  let best: SemanticType = SemanticType.STRING;
  let bestCount = 0;
  for (const [sem, count] of counts.entries()) {
    if (count > bestCount) {
      best = sem;
      bestCount = count;
    }
  }
  return best;
}

export class BasicEnglishTypeClassifier implements PointerTypeClassifier {
  classifyScalar(
    value: unknown,
    key: string,
    siblings?: Readonly<Record<string, unknown>>,
  ): SemanticType {
    return classifyScalar(value, key, siblings);
  }

  classifyArrayField(
    values: readonly unknown[],
    key: string,
    siblingsPerItem?: readonly Readonly<Record<string, unknown>>[],
  ): SemanticType {
    return classifyArrayField(values, key, siblingsPerItem);
  }
}

const DEFAULT_CLASSIFIER = new BasicEnglishTypeClassifier();

function secretKeyTokens(key: string): string[] {
  const tokens: string[] = [];
  for (const base of splitKeyTokens(key)) {
    const spaced = base.replace(LETTER_DIGIT_SPLIT_RE, '$1$3 $2$4');
    for (const part of spaced.split(/\s+/)) {
      if (part && !/^\d+$/.test(part)) {
        tokens.push(part);
      }
    }
  }
  return tokens;
}

function isPasswordSecret(tokens: readonly string[]): boolean {
  if (!tokens.some(t => t === 'password' || t === 'passwords')) return false;
  if (tokens.length === 2 && BOOLEAN_FLAG_PREFIXES.has(tokens[0])) return false;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === 'password' || tokens[i] === 'passwords') {
      const next = tokens[i + 1];
      if (!next || !PASSWORD_METADATA_TOKENS.has(next)) {
        return true;
      }
    }
  }
  return false;
}

function isSecretKeyName(key: string): boolean {
  const tokens = secretKeyTokens(key);
  if (tokens.length === 0) return false;
  if (tokens.length === 1 && SECRET_STANDALONE_TOKENS.has(tokens[0])) return true;
  if (tokens.some(tok => SECRET_EXACT_TOKENS.has(tok))) return true;
  if (isPasswordSecret(tokens)) return true;
  const last = tokens[tokens.length - 1];
  if (last === 'token') {
    if (tokens.length === 1 || !BENIGN_TOKEN_PREFIXES.has(tokens[tokens.length - 2])) {
      return true;
    }
  } else if (SECRET_SUFFIX_TOKENS.has(last)) {
    if (!(tokens.length === 2 && BOOLEAN_FLAG_PREFIXES.has(tokens[0]))) {
      return true;
    }
  }
  for (let i = 0; i < tokens.length - 1; i++) {
    if (SECRET_TOKEN_PAIRS.has(`${tokens[i]}:${tokens[i + 1]}`)) {
      return true;
    }
  }
  return false;
}

function hasTokenSubsequence(tokens: readonly string[], seq: readonly string[]): boolean {
  if (seq.length === 0 || seq.length > tokens.length) return false;
  for (let i = 0; i <= tokens.length - seq.length; i++) {
    if (seq.every((s, j) => tokens[i + j] === s)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns whether `ptr` names a credential or sensitive identifier.
 */
export function isSecretPointer(ptr: PointerSummary): boolean {
  if (isSecretKeyName(ptr.key)) return true;
  if (!ptr.path || ptr.path === '/') return false;
  return ptr.path
    .slice(1)
    .split('/')
    .some(seg => isSecretKeyName(unescapePointerSegment(seg)));
}

function normalizePointerPath(path: string): string {
  if (path.startsWith('/')) {
    const trimmed = path.replace(/\/+$/, '');
    return trimmed || '/';
  }
  return path;
}

function isExcludedPath(path: string, exclude: ReadonlySet<string>): boolean {
  const norm = normalizePointerPath(path);
  for (const rawEx of exclude) {
    const ex = normalizePointerPath(rawEx);
    if (ex === '/' || norm === ex || norm.startsWith(`${ex}/`)) {
      return true;
    }
  }
  return false;
}

export interface DefaultSecretFilterOptions {
  readonly extraKeys?: readonly string[];
  readonly allowlist?: readonly string[];
}

/**
 * Token-based secret pointer filter with optional extra keys and path/key allowlist.
 */
export class DefaultSecretFilter {
  private readonly _extraTokenSeqs: readonly (readonly string[])[];
  private readonly _allowlistPaths: ReadonlySet<string>;
  private readonly _allowlistKeys: ReadonlySet<string>;

  constructor(options: DefaultSecretFilterOptions = {}) {
    this._extraTokenSeqs = (options.extraKeys ?? [])
      .map(key => splitKeyTokens(key))
      .filter(toks => toks.length > 0);
    const allowPaths = new Set<string>();
    const allowKeys = new Set<string>();
    for (const entry of options.allowlist ?? []) {
      if (entry.startsWith('/')) {
        allowPaths.add(normalizePointerPath(entry));
      } else {
        allowKeys.add(entry);
      }
    }
    this._allowlistPaths = allowPaths;
    this._allowlistKeys = allowKeys;
  }

  private segmentIsSecret(segment: string): boolean {
    if (this._allowlistKeys.has(segment)) return false;
    if (isSecretKeyName(segment)) return true;
    if (this._extraTokenSeqs.length > 0) {
      const segTokens = splitKeyTokens(segment);
      return this._extraTokenSeqs.some(seq => hasTokenSubsequence(segTokens, seq));
    }
    return false;
  }

  isSecret(ptr: PointerSummary): boolean {
    const normPath = normalizePointerPath(ptr.path);
    if (this._allowlistPaths.has(normPath)) {
      return false;
    }
    if (normPath && normPath !== '/') {
      const segments = normPath.slice(1).split('/').filter(Boolean).map(unescapePointerSegment);
      let start = 0;
      for (const allowPath of this._allowlistPaths) {
        if (normPath.startsWith(`${allowPath}/`)) {
          const allowSegCount = allowPath.slice(1).split('/').filter(Boolean).length;
          if (allowSegCount > start) start = allowSegCount;
        }
      }
      return segments.slice(start).some(seg => this.segmentIsSecret(seg));
    }
    return this.segmentIsSecret(ptr.key);
  }

  asPredicate(): (ptr: PointerSummary) => boolean {
    return ptr => this.isSecret(ptr);
  }
}

function classifyValueType(value: unknown): PointerValueType | null {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  return null;
}

export interface InspectPointersOptions {
  readonly exclude?: readonly string[];
  readonly mutablePaths?: readonly string[];
  readonly labels?: Readonly<Record<string, string>>;
  readonly classifier?: PointerTypeClassifier;
  readonly isSecret?: (ptr: PointerSummary) => boolean;
}

function summarizeArray(
  path: string,
  items: readonly unknown[],
  classifier: PointerTypeClassifier,
): PointerSummary {
  const seenKeys = new Set<string>();
  const elementKeys: string[] = [];
  const valuesByKey = new Map<string, unknown[]>();
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    for (const [rawKey, rawVal] of Object.entries(item)) {
      if (!rawKey || FORBIDDEN_POINTER_KEYS.has(rawKey)) continue;
      const esc = escapePointerSegment(rawKey);
      if (!seenKeys.has(esc)) {
        seenKeys.add(esc);
        elementKeys.push(esc);
      }
      const list = valuesByKey.get(esc) ?? [];
      list.push(rawVal);
      valuesByKey.set(esc, list);
    }
  }
  const samplePointers: string[] = [];
  for (const key of elementKeys) {
    const rawField = unescapePointerSegment(key);
    const sem = classifier.classifyArrayField(valuesByKey.get(key) ?? [], rawField);
    if (sem === SemanticType.IMAGE_URL) {
      samplePointers.push(`${path}/0/${key}`);
    }
  }
  return new PointerSummary({
    path,
    valueType: 'array',
    elementKeys,
    semanticType: items.length > 0 ? SemanticType.ARRAY : SemanticType.EMPTY,
    samplePointers,
  });
}

function walkPayload(
  obj: Record<string, unknown>,
  prefix: string,
  depth: number,
  out: PointerSummary[],
  seen: Set<unknown>,
  classifier: PointerTypeClassifier,
): void {
  if (depth >= MAX_INSPECT_DEPTH || seen.has(obj) || out.length >= MAX_INSPECT_POINTERS) {
    return;
  }
  seen.add(obj);
  for (const [key, value] of Object.entries(obj)) {
    if (out.length >= MAX_INSPECT_POINTERS) break;
    if (!key || FORBIDDEN_POINTER_KEYS.has(key)) continue;
    const childPath = `${prefix}/${escapePointerSegment(key)}`;
    const valueType = classifyValueType(value);
    if (valueType === null) continue;
    if (valueType === 'object') {
      const childObj = value as Record<string, unknown>;
      out.push(
        new PointerSummary({
          path: childPath,
          valueType: 'object',
          semanticType: Object.keys(childObj).length > 0 ? SemanticType.OBJECT : SemanticType.EMPTY,
        }),
      );
      walkPayload(childObj, childPath, depth + 1, out, seen, classifier);
    } else if (valueType === 'array') {
      out.push(summarizeArray(childPath, value as unknown[], classifier));
    } else {
      out.push(
        new PointerSummary({
          path: childPath,
          valueType,
          semanticType: classifier.classifyScalar(value, key, obj),
        }),
      );
    }
  }
  seen.delete(obj);
}

/**
 * Inspects `data` into filtered, labeled, secret-redacted `PointerSummary` entries.
 */
export function inspectPointers(
  data: Readonly<Record<string, unknown>>,
  options: InspectPointersOptions = {},
): readonly PointerSummary[] {
  if (!isPlainObject(data)) {
    throw new TypeError('data must be a plain object.');
  }
  const excludeSet = new Set(options.exclude ?? []);
  const mutableSet = new Set(options.mutablePaths ?? []);
  const classifier = options.classifier ?? DEFAULT_CLASSIFIER;
  const checkSecret = options.isSecret ?? isSecretPointer;
  const labels = options.labels ?? {};

  const raw: PointerSummary[] = [];
  walkPayload(data as Record<string, unknown>, '', 0, raw, new Set(), classifier);

  const result: PointerSummary[] = [];
  for (const ptr of raw) {
    if (isExcludedPath(ptr.path, excludeSet)) continue;
    if (!mutableSet.has(ptr.path) && checkSecret(ptr)) continue;
    const label = labels[ptr.path];
    result.push(
      label !== undefined
        ? new PointerSummary({
            path: ptr.path,
            valueType: ptr.valueType,
            elementKeys: ptr.elementKeys,
            semanticType: ptr.semanticType,
            key: ptr.key,
            label,
            samplePointers: ptr.samplePointers,
          })
        : ptr,
    );
  }
  return Object.freeze(result);
}

export interface RedactPayloadOptions {
  readonly exclude?: readonly string[];
  readonly mutablePaths?: readonly string[];
  readonly isSecret?: (ptr: PointerSummary) => boolean;
  readonly classifier?: PointerTypeClassifier;
  readonly onBudgetExhausted?: 'truncate' | 'raise';
}

const MAX_REDACT_CONTAINERS = MAX_INSPECT_POINTERS;
const MAX_REDACT_SEQUENCE_DEPTH = MAX_INSPECT_DEPTH;

interface RedactionBudget {
  readonly everSeen: Set<unknown>;
  sharedBudget: number;
  truncated: boolean;
}

function redactNode(
  value: unknown,
  path: string,
  depth: number,
  seqDepth: number,
  seen: Set<unknown>,
  budget: RedactionBudget,
  rules: {
    exclude: ReadonlySet<string>;
    mutable: ReadonlySet<string>;
    checkSecret: (ptr: PointerSummary) => boolean;
    classifier: PointerTypeClassifier;
  },
): unknown {
  if (isPlainObject(value)) {
    if (depth >= MAX_INSPECT_DEPTH || seen.has(value)) return {};
    if (budget.everSeen.has(value)) {
      if (budget.sharedBudget <= 0) {
        budget.truncated = true;
        return {};
      }
      budget.sharedBudget -= 1;
    } else {
      budget.everSeen.add(value);
    }
    seen.add(value);
    const kept: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (!key || FORBIDDEN_POINTER_KEYS.has(key)) continue;
      const childPath = `${path}/${escapePointerSegment(key)}`;
      if (isExcludedPath(childPath, rules.exclude)) continue;
      const vt = classifyValueType(child);
      const probe = new PointerSummary({
        path: childPath,
        valueType: vt ?? 'string',
        semanticType:
          vt === 'object'
            ? SemanticType.OBJECT
            : vt === 'array'
              ? SemanticType.ARRAY
              : rules.classifier.classifyScalar(child, key, value),
        key,
      });
      if (!rules.mutable.has(childPath) && rules.checkSecret(probe)) {
        if (isPlainObject(child)) {
          const nested = redactNode(
            child,
            childPath,
            depth + 1,
            seqDepth,
            seen,
            budget,
            rules,
          ) as Record<string, unknown>;
          if (Object.keys(nested).length > 0) kept[key] = nested;
        }
        continue;
      }
      if (isPlainObject(child)) {
        const nested = redactNode(
          child,
          childPath,
          depth + 1,
          seqDepth,
          seen,
          budget,
          rules,
        ) as Record<string, unknown>;
        if (Object.keys(nested).length > 0 || Object.keys(child).length === 0) {
          kept[key] = nested;
        }
      } else {
        kept[key] = redactNode(child, childPath, depth + 1, seqDepth, seen, budget, rules);
      }
    }
    seen.delete(value);
    return kept;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_INSPECT_DEPTH || seqDepth >= MAX_REDACT_SEQUENCE_DEPTH || seen.has(value)) {
      return [];
    }
    if (budget.everSeen.has(value)) {
      if (budget.sharedBudget <= 0) {
        budget.truncated = true;
        return [];
      }
      budget.sharedBudget -= 1;
    } else {
      budget.everSeen.add(value);
    }
    seen.add(value);
    const out = value.map((item, idx) => {
      const itemPath = `${path}/${idx}`;
      if (isExcludedPath(itemPath, rules.exclude)) return null;
      return redactNode(item, itemPath, depth, seqDepth + 1, seen, budget, rules);
    });
    seen.delete(value);
    return out;
  }
  return value;
}

/**
 * Returns a redacted deep copy of `data` omitting excluded and secret fields.
 */
export function redactPayload(
  data: Readonly<Record<string, unknown>>,
  options: RedactPayloadOptions = {},
): Record<string, unknown> {
  if (!isPlainObject(data)) {
    throw new TypeError('data must be a plain object.');
  }
  const onBudget = options.onBudgetExhausted ?? 'truncate';
  if (onBudget !== 'truncate' && onBudget !== 'raise') {
    throw new A2uiValidationError(`onBudgetExhausted must be 'truncate' or 'raise'.`);
  }
  const budget: RedactionBudget = {
    everSeen: new Set<unknown>(),
    sharedBudget: MAX_REDACT_CONTAINERS,
    truncated: false,
  };
  const redacted = redactNode(data, '', 0, 0, new Set(), budget, {
    exclude: new Set(options.exclude ?? []),
    mutable: new Set(options.mutablePaths ?? []),
    checkSecret: options.isSecret ?? isSecretPointer,
    classifier: options.classifier ?? DEFAULT_CLASSIFIER,
  }) as Record<string, unknown>;
  if (budget.truncated && onBudget === 'raise') {
    throw new A2uiValidationError('Payload shared-reference redaction budget exhausted.');
  }
  return redacted;
}
