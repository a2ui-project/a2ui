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

import {isJsonPrimitive, isPlainObject} from './internal.js';
import {coerceDecisionPayload, SemanticType} from './models.js';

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

/**
 * Returns how many leading `pathSegments` an allowlist entry covers, or -1
 * when it does not cover a prefix of the path.
 *
 * Array indices follow the column rules of `isMutableArrayColumn`: an index
 * segment in the path matches the same index, a `0` segment in the allowlist
 * entry, or no segment at all, so `/items/password` and `/items/0/password`
 * both cover `/items/3/password`.
 */
function allowlistMatchLength(
  pathSegments: readonly string[],
  allowSegments: readonly string[],
  i = 0,
  j = 0,
): number {
  if (j === allowSegments.length) return i;
  if (i === pathSegments.length) return -1;
  const seg = pathSegments[i];
  if (!/^\d+$/.test(seg)) {
    return seg === allowSegments[j]
      ? allowlistMatchLength(pathSegments, allowSegments, i + 1, j + 1)
      : -1;
  }
  let best = -1;
  if (allowSegments[j] === seg || allowSegments[j] === '0') {
    best = allowlistMatchLength(pathSegments, allowSegments, i + 1, j + 1);
  }
  return Math.max(best, allowlistMatchLength(pathSegments, allowSegments, i + 1, j));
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
      const rawSegments = normPath.replace(/^\/+/, '').split('/').filter(Boolean);
      let start = 0;
      for (const allowPath of this._allowlistPaths) {
        const allowSegments = allowPath.replace(/^\/+/, '').split('/').filter(Boolean);
        const consumed = allowlistMatchLength(rawSegments, allowSegments);
        if (consumed === rawSegments.length) return false;
        if (consumed > start) start = consumed;
      }
      return rawSegments
        .slice(start)
        .map(unescapePointerSegment)
        .some(seg => this.segmentIsSecret(seg));
    }
    return this.segmentIsSecret(ptr.key);
  }

  asPredicate(): (ptr: PointerSummary) => boolean {
    return ptr => this.isSecret(ptr);
  }
}

/**
 * A secret predicate accepted by `inspectPointers`, `redactPayload`, and the tracks.
 *
 * A `DefaultSecretFilter` is used as-is, so its allowlist can expose fields
 * that `isSecretPointer` would hide. Any other function adds to
 * `isSecretPointer` and never replaces it: a pointer is secret when either
 * reports it, or when the function reports one of the pointer's ancestors.
 */
export type SecretPredicate = DefaultSecretFilter | ((ptr: PointerSummary) => boolean);

/**
 * Resolves an optional `SecretPredicate` into the predicate the inspector and
 * redactor apply.
 */
export function composeSecretFilter(isSecret?: SecretPredicate): (ptr: PointerSummary) => boolean {
  if (isSecret === undefined) return isSecretPointer;
  if (isSecret instanceof DefaultSecretFilter) return ptr => isSecret.isSecret(ptr);
  return ptr => {
    if (isSecretPointer(ptr) || isSecret(ptr)) return true;
    let [parent] = splitPointer(ptr.path);
    while (parent) {
      const [grandparent, key] = splitPointer(parent);
      const probe = new PointerSummary({
        path: parent,
        valueType: 'object',
        semanticType: SemanticType.OBJECT,
        key,
      });
      if (isSecret(probe)) return true;
      parent = grandparent;
    }
    return false;
  };
}

function classifyValueType(value: unknown): PointerValueType | null {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  return null;
}

function isJsonValue(value: unknown): boolean {
  return isJsonPrimitive(value) || Array.isArray(value) || isPlainObject(value);
}

function containerSemanticType(value: object): SemanticType {
  if (Array.isArray(value)) {
    return value.length > 0 ? SemanticType.ARRAY : SemanticType.EMPTY;
  }
  return Object.keys(value).length > 0 ? SemanticType.OBJECT : SemanticType.EMPTY;
}

/**
 * Returns whether `exclude` names `elementKey` as a column of `arrayPath`.
 *
 * A column is named as `<array>/<key>` or through its first element,
 * `<array>/0/<key>`. Excluding the first element itself (`<array>/0`) names
 * no column: the other elements keep their fields.
 */
function isExcludedArrayColumn(
  arrayPath: string,
  elementKey: string,
  exclude: ReadonlySet<string>,
): boolean {
  if (isExcludedPath(`${arrayPath}/${elementKey}`, exclude)) return true;
  const firstElement = `${arrayPath}/0/`;
  const scoped = new Set([...exclude].filter(ex => ex.startsWith(firstElement)));
  return scoped.size > 0 && isExcludedPath(`${firstElement}${elementKey}`, scoped);
}

function isMutableArrayColumn(
  arrayPath: string,
  elementKey: string,
  mutable: ReadonlySet<string>,
): boolean {
  return mutable.has(`${arrayPath}/${elementKey}`) || mutable.has(`${arrayPath}/0/${elementKey}`);
}

export interface InspectPointersOptions {
  readonly exclude?: readonly string[];
  readonly mutablePaths?: readonly string[];
  readonly labels?: Readonly<Record<string, string>>;
  readonly classifier?: PointerTypeClassifier;
  readonly isSecret?: SecretPredicate;
}

interface ArrayColumnMeta {
  readonly valueTypes: ReadonlyMap<string, PointerValueType>;
  readonly semanticTypes: ReadonlyMap<string, SemanticType | string>;
}

interface WalkContext {
  readonly out: PointerSummary[];
  readonly seen: Set<unknown>;
  readonly classifier: PointerTypeClassifier;
  readonly arrayMeta: Map<string, ArrayColumnMeta>;
}

interface ArrayColumns {
  readonly elementKeys: string[];
  readonly valuesByKey: Map<string, unknown[]>;
  readonly valueTypes: Map<string, PointerValueType>;
}

function collectArrayColumns(items: readonly unknown[]): ArrayColumns {
  const columns: ArrayColumns = {elementKeys: [], valuesByKey: new Map(), valueTypes: new Map()};
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    for (const [rawKey, rawVal] of Object.entries(item)) {
      if (rawKey && !FORBIDDEN_POINTER_KEYS.has(rawKey)) {
        addArrayColumnValue(columns, escapePointerSegment(rawKey), rawVal);
      }
    }
  }
  return columns;
}

function addArrayColumnValue(columns: ArrayColumns, esc: string, value: unknown): void {
  let list = columns.valuesByKey.get(esc);
  if (!list) {
    list = [];
    columns.valuesByKey.set(esc, list);
    columns.elementKeys.push(esc);
  }
  list.push(value);
  const vt = classifyValueType(value);
  if (vt !== null && !columns.valueTypes.has(esc)) columns.valueTypes.set(esc, vt);
}

function summarizeArray(path: string, items: readonly unknown[], ctx: WalkContext): PointerSummary {
  const {elementKeys, valuesByKey, valueTypes} = collectArrayColumns(items);
  const samplePointers: string[] = [];
  const semanticTypes = new Map<string, SemanticType | string>();
  for (const key of elementKeys) {
    const rawField = unescapePointerSegment(key);
    const sem = ctx.classifier.classifyArrayField(valuesByKey.get(key) ?? [], rawField);
    semanticTypes.set(key, sem);
    if (sem === SemanticType.IMAGE_URL) {
      samplePointers.push(`${path}/0/${key}`);
    }
  }
  ctx.arrayMeta.set(path, {valueTypes, semanticTypes});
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
  ctx: WalkContext,
): void {
  const {out, seen} = ctx;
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
          semanticType: containerSemanticType(childObj),
        }),
      );
      walkPayload(childObj, childPath, depth + 1, ctx);
    } else if (valueType === 'array') {
      out.push(summarizeArray(childPath, value as unknown[], ctx));
    } else {
      out.push(
        new PointerSummary({
          path: childPath,
          valueType,
          semanticType: ctx.classifier.classifyScalar(value, key, obj),
        }),
      );
    }
  }
  seen.delete(obj);
}

interface PointerFilterRules {
  readonly exclude: ReadonlySet<string>;
  readonly mutable: ReadonlySet<string>;
  readonly checkSecret: (ptr: PointerSummary) => boolean;
}

function sampleColumnKey(arrayPath: string, samplePointer: string): string | null {
  const prefix = `${arrayPath}/`;
  if (!samplePointer.startsWith(prefix)) return null;
  const rest = samplePointer.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || !/^\d+$/.test(rest.slice(0, slash)) || slash === rest.length - 1) {
    return null;
  }
  return rest.slice(slash + 1);
}

function isSecretArrayColumn(
  arrayPath: string,
  elementKey: string,
  rules: PointerFilterRules,
  meta: ArrayColumnMeta | undefined,
): boolean {
  if (isMutableArrayColumn(arrayPath, elementKey, rules.mutable)) return false;
  const probe = new PointerSummary({
    path: `${arrayPath}/0/${elementKey}`,
    valueType: meta?.valueTypes.get(elementKey) ?? 'string',
    semanticType: meta?.semanticTypes.get(elementKey) ?? SemanticType.STRING,
    key: unescapePointerSegment(elementKey),
  });
  return rules.checkSecret(probe);
}

/**
 * Drops excluded and secret columns from an array pointer's `elementKeys` and
 * `samplePointers`.
 */
function filterArrayColumns(
  ptr: PointerSummary,
  rules: PointerFilterRules,
  meta: ArrayColumnMeta | undefined,
): PointerSummary {
  if (ptr.elementKeys.length === 0 && ptr.samplePointers.length === 0) return ptr;
  const keptKeys = ptr.elementKeys.filter(
    key =>
      !isExcludedArrayColumn(ptr.path, key, rules.exclude) &&
      !isSecretArrayColumn(ptr.path, key, rules, meta),
  );
  const keptKeySet = new Set(keptKeys);
  const keptSamples = ptr.samplePointers.filter(sp => {
    if (isExcludedPath(sp, rules.exclude)) return false;
    const col = sampleColumnKey(ptr.path, sp);
    if (col !== null) return keptKeySet.has(col);
    return (
      rules.mutable.has(sp) ||
      !rules.checkSecret(new PointerSummary({path: sp, valueType: 'string'}))
    );
  });
  if (
    keptKeys.length === ptr.elementKeys.length &&
    keptSamples.length === ptr.samplePointers.length
  ) {
    return ptr;
  }
  return new PointerSummary({
    path: ptr.path,
    valueType: ptr.valueType,
    elementKeys: keptKeys,
    semanticType: ptr.semanticType,
    key: ptr.key,
    label: ptr.label,
    samplePointers: keptSamples,
  });
}

function withLabel(ptr: PointerSummary, label: string | undefined): PointerSummary {
  if (label === undefined) return ptr;
  return new PointerSummary({
    path: ptr.path,
    valueType: ptr.valueType,
    elementKeys: ptr.elementKeys,
    semanticType: ptr.semanticType,
    key: ptr.key,
    label,
    samplePointers: ptr.samplePointers,
  });
}

/**
 * Inspects `data` into filtered, labeled, secret-redacted `PointerSummary` entries.
 *
 * Excluded and secret paths are dropped, and so are excluded and secret
 * columns of array pointers (from `elementKeys` and `samplePointers`).
 */
export function inspectPointers(
  data: Readonly<Record<string, unknown>>,
  options: InspectPointersOptions = {},
): readonly PointerSummary[] {
  if (!isPlainObject(data)) {
    throw new A2uiValidationError('data must be a plain object.');
  }
  const rules: PointerFilterRules = {
    exclude: new Set(options.exclude ?? []),
    mutable: new Set(options.mutablePaths ?? []),
    checkSecret: composeSecretFilter(options.isSecret),
  };
  const labels = options.labels ?? {};
  const ctx: WalkContext = {
    out: [],
    seen: new Set(),
    classifier: options.classifier ?? DEFAULT_CLASSIFIER,
    arrayMeta: new Map(),
  };
  walkPayload(data as Record<string, unknown>, '', 0, ctx);

  const result: PointerSummary[] = [];
  for (const ptr of ctx.out) {
    if (isExcludedPath(ptr.path, rules.exclude)) continue;
    if (!rules.mutable.has(ptr.path) && rules.checkSecret(ptr)) continue;
    const filtered =
      ptr.valueType === 'array' ? filterArrayColumns(ptr, rules, ctx.arrayMeta.get(ptr.path)) : ptr;
    result.push(withLabel(filtered, labels[ptr.path]));
  }
  return Object.freeze(result);
}

export interface RedactPayloadOptions {
  readonly exclude?: readonly string[];
  readonly mutablePaths?: readonly string[];
  readonly isSecret?: SecretPredicate;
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

interface RedactionRules extends PointerFilterRules {
  readonly classifier: PointerTypeClassifier;
}

interface RedactionContext {
  readonly rules: RedactionRules;
  readonly budget: RedactionBudget;
  readonly seen: Set<unknown>;
}

/**
 * Charges one visit of `value` to the shared-reference budget. Returns false,
 * and marks the budget truncated, when a repeated reference finds it spent.
 */
function chargeBudget(value: object, budget: RedactionBudget): boolean {
  if (!budget.everSeen.has(value)) {
    budget.everSeen.add(value);
    return true;
  }
  if (budget.sharedBudget <= 0) {
    budget.truncated = true;
    return false;
  }
  budget.sharedBudget -= 1;
  return true;
}

function dropsField(
  childPath: string,
  key: string,
  child: unknown,
  arrayPath: string | undefined,
  rules: RedactionRules,
): boolean {
  if (!key || FORBIDDEN_POINTER_KEYS.has(key) || !isJsonValue(child)) return true;
  if (isExcludedPath(childPath, rules.exclude)) return true;
  return (
    arrayPath !== undefined &&
    isExcludedArrayColumn(arrayPath, escapePointerSegment(key), rules.exclude)
  );
}

function isSecretField(
  childPath: string,
  key: string,
  child: unknown,
  siblings: Readonly<Record<string, unknown>>,
  arrayPath: string | undefined,
  rules: RedactionRules,
): boolean {
  if (rules.mutable.has(childPath)) return false;
  if (
    arrayPath !== undefined &&
    isMutableArrayColumn(arrayPath, escapePointerSegment(key), rules.mutable)
  ) {
    return false;
  }
  const valueType = classifyValueType(child);
  const semanticType =
    valueType === 'object' || valueType === 'array'
      ? containerSemanticType(child as object)
      : rules.classifier.classifyScalar(child, key, siblings);
  const probe = new PointerSummary({
    path: childPath,
    valueType: valueType ?? 'string',
    semanticType,
    key,
  });
  return rules.checkSecret(probe);
}

function redactObject(
  value: Readonly<Record<string, unknown>>,
  path: string,
  depth: number,
  seqDepth: number,
  ctx: RedactionContext,
  arrayPath?: string,
): Record<string, unknown> {
  if (depth >= MAX_INSPECT_DEPTH || ctx.seen.has(value) || !chargeBudget(value, ctx.budget)) {
    return {};
  }
  ctx.seen.add(value);
  const kept: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}/${escapePointerSegment(key)}`;
    if (dropsField(childPath, key, child, arrayPath, ctx.rules)) continue;
    const secret = isSecretField(childPath, key, child, value, arrayPath, ctx.rules);
    if (!isPlainObject(child)) {
      if (!secret) kept[key] = redactNode(child, childPath, depth + 1, seqDepth, ctx);
      continue;
    }
    // A secret object keeps only the descendants `mutablePaths` exposes; an
    // object emptied by redaction is dropped unless it was empty to begin with.
    const nested = redactObject(child, childPath, depth + 1, seqDepth, ctx);
    const keepEmpty = !secret && Object.keys(child).length === 0;
    if (Object.keys(nested).length > 0 || keepEmpty) kept[key] = nested;
  }
  ctx.seen.delete(value);
  return kept;
}

function redactArray(
  value: readonly unknown[],
  path: string,
  depth: number,
  seqDepth: number,
  ctx: RedactionContext,
): unknown[] {
  if (
    depth >= MAX_INSPECT_DEPTH ||
    seqDepth >= MAX_REDACT_SEQUENCE_DEPTH ||
    ctx.seen.has(value) ||
    !chargeBudget(value, ctx.budget)
  ) {
    return [];
  }
  ctx.seen.add(value);
  // An excluded or non-JSON element becomes null rather than being removed,
  // so the indices of the elements after it stay the same.
  const out = Array.from(value, (item, idx) => {
    const itemPath = `${path}/${idx}`;
    if (isExcludedPath(itemPath, ctx.rules.exclude) || !isJsonValue(item)) return null;
    return redactNode(item, itemPath, depth, seqDepth + 1, ctx, path);
  });
  ctx.seen.delete(value);
  return out;
}

function redactNode(
  value: unknown,
  path: string,
  depth: number,
  seqDepth: number,
  ctx: RedactionContext,
  arrayPath?: string,
): unknown {
  if (isPlainObject(value)) return redactObject(value, path, depth, seqDepth, ctx, arrayPath);
  if (Array.isArray(value)) return redactArray(value, path, depth, seqDepth, ctx);
  return isJsonPrimitive(value) ? value : null;
}

/**
 * Returns the redacted copy of `data` and whether the shared-reference budget
 * ran out (in which case repeated references were truncated).
 */
export function redactPayloadWithStatus(
  data: Readonly<Record<string, unknown>>,
  options: Omit<RedactPayloadOptions, 'onBudgetExhausted'> = {},
): {readonly redacted: Record<string, unknown>; readonly truncated: boolean} {
  if (!isPlainObject(data)) {
    throw new A2uiValidationError('data must be a plain object.');
  }
  const ctx: RedactionContext = {
    rules: {
      exclude: new Set(options.exclude ?? []),
      mutable: new Set(options.mutablePaths ?? []),
      checkSecret: composeSecretFilter(options.isSecret),
      classifier: options.classifier ?? DEFAULT_CLASSIFIER,
    },
    budget: {everSeen: new Set<unknown>(), sharedBudget: MAX_REDACT_CONTAINERS, truncated: false},
    seen: new Set(),
  };
  const redacted = redactObject(data, '', 0, 0, ctx);
  return {redacted, truncated: ctx.budget.truncated};
}

/**
 * Coerces `payload` into a root object (wrapping a root array as `{items}`)
 * and redacts it, or returns the reason a track should abstain: a payload
 * that is not structured JSON, or a shared-reference budget that ran out.
 */
export function coerceAndRedactPayload(
  payload: unknown,
  options: Omit<RedactPayloadOptions, 'onBudgetExhausted'> = {},
):
  | {readonly ok: true; readonly data: Record<string, unknown>}
  | {readonly ok: false; readonly reason: string} {
  let coerced: Record<string, unknown> | unknown[];
  try {
    coerced = coerceDecisionPayload(payload);
  } catch (err) {
    if (err instanceof A2uiValidationError) {
      return {ok: false, reason: `Empty or non-structured payload: ${err.message}`};
    }
    throw err;
  }
  const root: Record<string, unknown> = Array.isArray(coerced) ? {items: coerced} : coerced;
  const {redacted, truncated} = redactPayloadWithStatus(root, options);
  if (truncated) {
    return {ok: false, reason: 'Payload shared-reference redaction budget exhausted.'};
  }
  return {ok: true, data: redacted};
}

/**
 * Returns a redacted deep copy of `data` omitting excluded, secret, and non-JSON fields.
 *
 * An excluded column of an array (`/items/email` or `/items/0/email`) is
 * removed from every element. Values that are not JSON scalars, arrays, or
 * plain objects are dropped from objects and become `null` in arrays.
 */
export function redactPayload(
  data: Readonly<Record<string, unknown>>,
  options: RedactPayloadOptions = {},
): Record<string, unknown> {
  const onBudget = options.onBudgetExhausted ?? 'truncate';
  if (onBudget !== 'truncate' && onBudget !== 'raise') {
    throw new A2uiValidationError(`onBudgetExhausted must be 'truncate' or 'raise'.`);
  }
  const {redacted, truncated} = redactPayloadWithStatus(data, options);
  if (truncated && onBudget === 'raise') {
    throw new A2uiValidationError('Payload shared-reference redaction budget exhausted.');
  }
  return redacted;
}
