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
 * Shared basic catalog function implementations and formatting helpers.
 *
 * Provides shared execution algorithms, caching layers, and implementation
 * factory functions consumed by all version-specific basic catalog definitions.
 */

import {z} from 'zod';
import {ExpressionParser} from '../expressions/expression_parser.js';
import {computed, isSignal, getValue, Signal} from '../reactivity/signals.js';
import {
  createFunctionImplementation,
  FunctionImplementation,
  registerRuntimeArgumentSchema,
} from '../catalog/types.js';
import {coerceDynamicBoolean} from '../catalog/validation_result_coercion.js';
import {A2uiExpressionError, A2uiUrlBlockedError} from '../errors.js';
import {DataContext} from '../resolution/data-context.js';
import {activeCallCatalogId, withoutAgentRouting} from '../resolution/data-context-internal.js';
import {
  applyUrlSecurityPolicy,
  DEFAULT_URL_SECURITY_POLICY,
} from '../security/url_security_policy.js';
import {isAtLeastVersion} from './semver.js';
import {MAX_REGEX_VALUE_CODE_POINTS, analyzeRegex, countCodePoints} from './regex_subset.js';

export {isSafeRegex, type SafeRegexOptions} from '../v0_9/basic_catalog/functions/safe_regex.js';

/**
 * Default BCP 47 locale used when a catalog is built without an explicit one.
 *
 * Pinned to en-US so formatting output is consistent across machines.
 */
export const DEFAULT_LOCALE = 'en-US';

/**
 * Resolves the locale tag a catalog was built with to one the formatters can use.
 *
 * Falls back to {@link DEFAULT_LOCALE} in three cases, each of which the Python
 * engine also falls back for:
 *
 * - No tag was supplied.
 * - The tag is malformed, such as `en_US`, which makes `Intl` throw a
 *   `RangeError` from every constructor it is handed to.
 * - The tag is well formed but no locale data matches it, such as `xx-YY`. Here
 *   `Intl` would silently format with the host's ambient locale, which this
 *   module promises never to depend on.
 *
 * @param locale Optional BCP 47 language tag.
 * @return A tag `Intl` both accepts and has data for.
 */
export function resolveLocale(locale?: string): string {
  if (!locale) return DEFAULT_LOCALE;
  try {
    return Intl.NumberFormat.supportedLocalesOf(locale).length > 0 ? locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** Standard validation result. */
export interface ValidationResult {
  /** Whether validation passed. */
  valid: boolean;
  /** Explanatory message when validation failed. */
  message?: string;
  /** Optional machine-readable validation code. */
  code?: string;
  /** Optional severity level. */
  severity?: 'error' | 'warning' | 'info';
}

/**
 * Coerces a value to a string following protocol type conversion rules.
 *
 * - Numbers and booleans: standard string representation.
 * - `null` and `undefined`: an empty string `""`.
 * - Objects and arrays: stringified as compact JSON.
 *
 * @param value The value to coerce.
 * @return The string representation.
 */
export function coerceToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

// ---------------------------------------------------------------------------
// Validation Execution Helpers
// ---------------------------------------------------------------------------

/** Validates that a value is present and non-empty. */
export function validateRequired(val: unknown): ValidationResult {
  let isValid = true;
  if (val === null || val === undefined) isValid = false;
  else if (typeof val === 'string' && val === '') isValid = false;
  else if (Array.isArray(val) && val.length === 0) isValid = false;
  return {
    valid: isValid,
    ...(isValid ? {} : {message: 'This field is required.'}),
  };
}

const MAX_REGEX_CACHE_ENTRIES = 256;
const compiledRegexCache = new Map<string, RegExp>();

function getCompiledRegex(pattern: string): RegExp {
  const cached = compiledRegexCache.get(pattern);
  if (cached !== undefined) {
    compiledRegexCache.delete(pattern);
    compiledRegexCache.set(pattern, cached);
    return cached;
  }
  const analysis = analyzeRegex(pattern);
  if (!analysis.ok) {
    throw new A2uiExpressionError(
      `Invalid or unsafe regex pattern (${analysis.reason}): ${pattern}`,
      'regex',
    );
  }
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, 'u');
  } catch (e) {
    throw new A2uiExpressionError(
      `Invalid regex pattern (UNSUPPORTED_SYNTAX): ${pattern}`,
      'regex',
      e,
    );
  }
  if (compiledRegexCache.size >= MAX_REGEX_CACHE_ENTRIES) {
    const oldestKey = compiledRegexCache.keys().next().value;
    if (oldestKey !== undefined) {
      compiledRegexCache.delete(oldestKey);
    }
  }
  compiledRegexCache.set(pattern, compiled);
  return compiled;
}

/** Validates that a string value matches a regular expression pattern. */
export function validateRegex(val: unknown, pattern: string): ValidationResult {
  const compiled = getCompiledRegex(pattern);
  const strVal = String(val ?? '');
  if (countCodePoints(strVal) > MAX_REGEX_VALUE_CODE_POINTS) {
    return {
      valid: false,
      message: 'Value exceeds the maximum length for pattern matching.',
    };
  }
  const isValid = compiled.test(strVal);
  return {
    valid: isValid,
    ...(isValid ? {} : {message: 'Value does not match required pattern.'}),
  };
}

/** Validates that string or array length falls within an optional range. */
export function validateLength(val: unknown, min?: number, max?: number): ValidationResult {
  let len = 0;
  if (typeof val === 'string' || Array.isArray(val)) {
    len = val.length;
  }
  let isValid = true;
  let message: string | undefined;

  if (min !== undefined && !isNaN(min) && len < min) {
    isValid = false;
    message = `Minimum length is ${min}.`;
  } else if (max !== undefined && !isNaN(max) && len > max) {
    isValid = false;
    message = `Maximum length is ${max}.`;
  }

  return {
    valid: isValid,
    ...(message ? {message} : {}),
  };
}

const DECIMAL_NUMBER_REGEX = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;

/**
 * Parses a numeric value from a number or decimal numeric string.
 *
 * Blank or whitespace-only strings, non-decimal numeric literals (such as
 * `0x10`, `0b10`, `0o10`, or `1_000`), `null`, `undefined`, and non-numeric
 * values return `NaN` rather than coercing to `0`.
 */
export function parseNumericValue(val: unknown): number {
  if (typeof val === 'number') return val;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return DECIMAL_NUMBER_REGEX.test(trimmed) ? Number(trimmed) : Number.NaN;
  }
  return Number.NaN;
}

/**
 * Attaches a runtime-only argument schema to `impl` whose `value` property
 * also accepts a `string`, `null`, or `undefined` (for values bound from
 * `TextField(variant: "number")` or unset/null data bindings), leaving
 * `impl.schema` unchanged for static wire validation and `Catalog.toJson()`.
 */
export function withStringValue(impl: FunctionImplementation): FunctionImplementation {
  const effects: z.ZodEffectsDef['effect'][] = [];
  let inner: z.ZodTypeAny = impl.schema;
  while (inner instanceof z.ZodEffects) {
    effects.push(inner._def.effect);
    inner = inner._def.schema;
  }
  if (!(inner instanceof z.ZodObject) || !('value' in inner.shape)) {
    return impl;
  }
  const valueSchema = inner.shape['value'] as z.ZodTypeAny;
  let widenedValue: z.ZodTypeAny = z.union([valueSchema, z.string(), z.null(), z.undefined()]);
  if (valueSchema.description !== undefined) {
    widenedValue = widenedValue.describe(valueSchema.description);
  }
  const baseObj = z.object({...inner.shape, value: widenedValue});
  let widened: z.ZodTypeAny =
    inner._def.unknownKeys === 'strict'
      ? baseObj.strict()
      : inner._def.unknownKeys === 'passthrough'
        ? baseObj.passthrough()
        : baseObj;
  if (inner.description !== undefined) {
    widened = widened.describe(inner.description);
  }
  if (!valueSchema.isOptional()) {
    widened = widened.superRefine((args, ctx) => {
      if (!Object.hasOwn(args as Record<string, unknown>, 'value')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['value'],
          message: 'Required',
        });
      }
    });
  }
  for (let i = effects.length - 1; i >= 0; i--) {
    widened = new z.ZodEffects({
      schema: widened,
      typeName: z.ZodFirstPartyTypeKind.ZodEffects,
      effect: effects[i],
    });
  }
  registerRuntimeArgumentSchema(impl, widened);
  return impl;
}

/** Validates that a numeric value falls within an optional range. */
export function validateNumeric(val: unknown, min?: number, max?: number): ValidationResult {
  const num = parseNumericValue(val);
  if (!Number.isFinite(num)) {
    return {valid: false, message: 'Value must be a valid number.'};
  }
  let isValid = true;
  let message: string | undefined;

  if (min !== undefined && !isNaN(min) && num < min) {
    isValid = false;
    message = `Minimum value is ${min}.`;
  } else if (max !== undefined && !isNaN(max) && num > max) {
    isValid = false;
    message = `Maximum value is ${max}.`;
  }

  return {
    valid: isValid,
    ...(message ? {message} : {}),
  };
}

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

/** Validates that a string matches basic email address syntax. */
export function validateEmail(val: unknown): ValidationResult {
  const isValid = typeof val === 'string' && EMAIL_REGEX.test(val);
  return {
    valid: isValid,
    ...(isValid
      ? {}
      : {
          code: 'INVALID_EMAIL',
          severity: 'error',
          message: 'Please enter a valid email address (e.g. user@example.com).',
        }),
  };
}

// ---------------------------------------------------------------------------
// Formatting Caching & Helpers
// ---------------------------------------------------------------------------

const numberFormatCache = new Map<string, Intl.NumberFormat>();

export function getNumberFormat(
  locale: string,
  decimals?: number,
  grouping?: boolean,
): Intl.NumberFormat {
  const key = `${locale}:${decimals ?? 'undef'}:${grouping ?? 'true'}`;
  let formatter = numberFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: grouping,
    });
    numberFormatCache.set(key, formatter);
  }
  return formatter;
}

const currencyFormatCache = new Map<string, Intl.NumberFormat>();

export function getCurrencyFormat(
  locale: string,
  currency: string,
  decimals?: number,
  grouping?: boolean,
): Intl.NumberFormat {
  const key = `${locale}:${currency}:${decimals ?? 'undef'}:${grouping ?? 'true'}`;
  let formatter = currencyFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: grouping,
    });
    currencyFormatCache.set(key, formatter);
  }
  return formatter;
}

/**
 * An assigned code, formatted only to discover where the locale places a
 * currency. Its own symbol is never shown.
 */
const PLACEHOLDER_CURRENCY = 'USD';

const currencyCodeFormatCache = new Map<string, Intl.NumberFormat>();

/**
 * Returns a formatter that renders the currency as its ISO code rather than as
 * a symbol, which makes the locale's placement and spacing observable through
 * `formatToParts`.
 */
export function getCurrencyCodeFormat(
  locale: string,
  decimals?: number,
  grouping?: boolean,
): Intl.NumberFormat {
  const key = `${locale}:${decimals ?? 'undef'}:${grouping ?? 'true'}`;
  let formatter = currencyCodeFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: PLACEHOLDER_CURRENCY,
      currencyDisplay: 'code',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: grouping,
    });
    currencyCodeFormatCache.set(key, formatter);
  }
  return formatter;
}

/** Month and weekday names for one locale, indexed for `formatDate`. */
export interface DateNames {
  /** Full month names, January first. */
  monthsLong: string[];
  /** Abbreviated month names, January first. */
  monthsShort: string[];
  /** Full weekday names, Monday first. */
  weekdaysLong: string[];
  /** Abbreviated weekday names, Monday first. */
  weekdaysShort: string[];
}

const dateNamesCache = new Map<string, DateNames>();

/** Builds month and weekday name tables for a locale using `Intl.DateTimeFormat`. */
export function getDateNames(locale: string): DateNames {
  let names = dateNamesCache.get(locale);
  if (!names) {
    const render = (options: Intl.DateTimeFormatOptions, dates: Date[]) => {
      const formatter = new Intl.DateTimeFormat(locale, {...options, timeZone: 'UTC'});
      return dates.map(d => formatter.format(d));
    };
    const months = Array.from({length: 12}, (_, i) => new Date(Date.UTC(2021, i, 15)));
    const weekdays = Array.from({length: 7}, (_, i) => new Date(Date.UTC(2021, 2, 1 + i)));
    names = {
      monthsLong: render({month: 'long'}, months),
      monthsShort: render({month: 'short'}, months),
      weekdaysLong: render({weekday: 'long'}, weekdays),
      weekdaysShort: render({weekday: 'short'}, weekdays),
    };
    dateNamesCache.set(locale, names);
  }
  return names;
}

export const DATE_TOKENS = /yyyy|yy|MMMM|MMM|MM|M|EEEE|E|dd|d|HH|H|hh|h|mm|ss|a/g;
export const ISO_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * The calendar fields as written at the start of an ISO 8601 timestamp:
 * year, month, day, and optionally hour, minute and second.
 */
const WRITTEN_FIELDS = /^([+-]?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2}))?)?)?/;

/**
 * Parses an ISO 8601 timestamp and shifts it so that UTC accessors report
 * the wall-clock fields the timestamp was written with.
 *
 * Returns null for a timestamp whose written fields do not survive the round
 * trip, such as `2026-02-30`, which `Date` would otherwise roll over into
 * the following month.
 */
export function parseTimestamp(value: string): {shifted: Date; instant: Date} | null {
  const hasOffset = ISO_OFFSET.test(value);
  const instant = new Date(hasOffset ? value : `${value}Z`);
  if (isNaN(instant.getTime())) return null;

  let offsetMinutes = 0;
  const match = /([+-])(\d{2}):?(\d{2})$/.exec(value);
  if (match) {
    const sign = match[1] === '-' ? -1 : 1;
    offsetMinutes = sign * (Number(match[2]) * 60 + Number(match[3]));
  }
  const shifted = new Date(instant.getTime() + offsetMinutes * 60_000);
  if (!fieldsRoundTrip(value, shifted)) return null;
  return {shifted, instant};
}

/**
 * Whether the year, month, day and (when written) time fields of `value`
 * equal the UTC fields of `shifted`.
 */
function fieldsRoundTrip(value: string, shifted: Date): boolean {
  const written = WRITTEN_FIELDS.exec(value);
  if (!written) return false;
  const field = (group: number): number | undefined =>
    written[group] === undefined ? undefined : Number(written[group]);
  return (
    field(1) === shifted.getUTCFullYear() &&
    field(2) === shifted.getUTCMonth() + 1 &&
    field(3) === shifted.getUTCDate() &&
    (field(4) ?? shifted.getUTCHours()) === shifted.getUTCHours() &&
    (field(5) ?? shifted.getUTCMinutes()) === shifted.getUTCMinutes() &&
    (field(6) ?? shifted.getUTCSeconds()) === shifted.getUTCSeconds()
  );
}

const pluralRulesCache = new Map<string, Intl.PluralRules>();

export function getPluralRules(locale: string): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

// ---------------------------------------------------------------------------
// Execution Functions
// ---------------------------------------------------------------------------

/** A truthiness rule for the logical functions. */
export type TruthyFn = (value: unknown) => boolean;

/** JavaScript truthiness: objects and arrays are truthy, even when empty. */
export const isTruthy: TruthyFn = value => !!value;

/**
 * Truthiness that coerces any value according to the `DynamicBoolean` rules.
 */
export const isTruthyOrValid: TruthyFn = coerceDynamicBoolean;

/** Evaluates logical AND across an array of values. */
export function executeAnd(values: unknown[], truthy: TruthyFn = coerceDynamicBoolean): boolean {
  if (!Array.isArray(values) || values.length < 2) {
    throw new A2uiExpressionError('and requires at least 2 values', 'and');
  }
  return values.every(truthy);
}

/** Evaluates logical OR across an array of values. */
export function executeOr(values: unknown[], truthy: TruthyFn = coerceDynamicBoolean): boolean {
  if (!Array.isArray(values) || values.length < 2) {
    throw new A2uiExpressionError('or requires at least 2 values', 'or');
  }
  return values.some(truthy);
}

/** Evaluates logical NOT on a single value. */
export function executeNot(value: unknown, truthy: TruthyFn = coerceDynamicBoolean): boolean {
  return !truthy(value);
}

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {value, enumerable: true, writable: true, configurable: true});
}

function adaptAstPartForV10(part: any, catalogId?: string): any {
  if (Array.isArray(part)) {
    return part.map(item => adaptAstPartForV10(item, catalogId));
  }
  if (typeof part !== 'object' || part === null) {
    return part;
  }
  if (
    typeof part.path === 'string' &&
    part.componentId === undefined &&
    part['@path'] === undefined
  ) {
    return {'@path': part.path};
  }
  const hasCall = typeof part.call === 'string';
  const hasAtCall = typeof part['@call'] === 'string';
  const callName: string | undefined =
    hasCall && !hasAtCall ? part.call : hasAtCall ? part['@call'] : undefined;
  if (callName !== undefined) {
    const args: Record<string, unknown> = {};
    if (part.args && typeof part.args === 'object' && !Array.isArray(part.args)) {
      for (const [k, v] of Object.entries(part.args)) {
        defineOwn(args, k, adaptAstPartForV10(v, catalogId));
      }
    }
    const resolvedCatalogId: unknown =
      part.catalogId !== undefined && part.catalogId !== null
        ? part.catalogId
        : catalogId !== undefined && !callName.startsWith('@')
          ? catalogId
          : undefined;
    return resolvedCatalogId !== undefined
      ? {'@call': callName, args, catalogId: resolvedCatalogId}
      : {'@call': callName, args};
  }
  const adaptedObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(part)) {
    defineOwn(adaptedObj, k, adaptAstPartForV10(v, catalogId));
  }
  return adaptedObj;
}

/** Formats a template string by resolving embedded expressions. */
export function executeFormatString(
  template: string,
  context: DataContext,
): Signal<string> | string {
  const parser = new ExpressionParser();
  const parts = parser.parse(template);

  if (parts.length === 0) return '';

  const atLeastV10 =
    typeof context.atLeastV10 === 'boolean'
      ? context.atLeastV10
      : isAtLeastVersion(
          context.surface?.protocolVersion ?? context.surface?.defaultCatalog?.protocolVersion,
          '1.0',
        );
  const catalogId = atLeastV10 ? activeCallCatalogId(context) : undefined;
  // A template part never waits for the agent: from v1.0, a part that calls
  // a function the renderer does not implement fails with an
  // `EXPRESSION_ERROR` naming it, sends nothing, and renders empty.
  const partContext = atLeastV10 ? withoutAgentRouting(context) : context;
  const dynamicParts = parts.map(part => {
    if (typeof part !== 'object' || part === null || Array.isArray(part)) {
      return part;
    }
    const adapted = atLeastV10 ? adaptAstPartForV10(part, catalogId) : part;
    return partContext.resolveSignal(adapted);
  });

  return computed(() => {
    return dynamicParts.map(p => coerceToString(isSignal(p) ? getValue(p) : p)).join('');
  });
}

/** Formats a number with configured precision and grouping. */
export function executeFormatNumber(
  value: unknown,
  decimals?: number,
  grouping?: boolean,
  locale: string = DEFAULT_LOCALE,
): string {
  const num = parseNumericValue(value);
  if (!Number.isFinite(num)) return '';
  return getNumberFormat(locale, decimals, grouping).format(num);
}

/** Formats a number as currency. */
export function executeFormatCurrency(
  value: unknown,
  currencyInput: string,
  decimals: number = 2,
  grouping?: boolean,
  locale: string = DEFAULT_LOCALE,
): string {
  const num = parseNumericValue(value);
  if (!Number.isFinite(num)) return '';
  const currency = String(currencyInput).toUpperCase();
  try {
    return getCurrencyFormat(locale, currency, decimals, grouping).format(num);
  } catch {
    // Intl throws only for a malformed code, meaning one that is not three
    // ASCII letters. A well-formed but unassigned code such as `XYZ` does
    // not reach here; Intl accepts it and uses it as its own symbol.
    //
    // Babel throws for nothing, so the Python engine lays a malformed code
    // out exactly as the locale's currency pattern dictates. Recover that
    // same layout by formatting a placeholder currency as a code and
    // substituting, which keeps the two engines byte-identical.
    return getCurrencyCodeFormat(locale, decimals, grouping)
      .formatToParts(num)
      .map(part => (part.type === 'currency' ? currency : part.value))
      .join('');
  }
}

/** Formats a timestamp using TR35 pattern tokens, or emits an ISO timestamp. */
export function executeFormatDate(
  value: unknown,
  formatPattern: string = 'yyyy-MM-dd',
  locale: string = DEFAULT_LOCALE,
): string {
  if (!value) return '';
  const parsed = parseTimestamp(String(value));
  if (!parsed) return '';

  const {shifted, instant} = parsed;
  const pattern = formatPattern || 'yyyy-MM-dd';
  if (pattern === 'ISO') return instant.toISOString();

  const names = getDateNames(locale);
  const weekdayIndex = (shifted.getUTCDay() + 6) % 7;
  const hours = shifted.getUTCHours();
  const hours12 = hours % 12 || 12;

  return pattern.replace(DATE_TOKENS, (token: string) => {
    switch (token) {
      case 'yyyy':
        return String(shifted.getUTCFullYear());
      case 'yy':
        return String(shifted.getUTCFullYear()).slice(-2);
      case 'MMMM':
        return names.monthsLong[shifted.getUTCMonth()];
      case 'MMM':
        return names.monthsShort[shifted.getUTCMonth()];
      case 'MM':
        return String(shifted.getUTCMonth() + 1).padStart(2, '0');
      case 'M':
        return String(shifted.getUTCMonth() + 1);
      case 'EEEE':
        return names.weekdaysLong[weekdayIndex];
      case 'E':
        return names.weekdaysShort[weekdayIndex];
      case 'dd':
        return String(shifted.getUTCDate()).padStart(2, '0');
      case 'd':
        return String(shifted.getUTCDate());
      case 'HH':
        return String(hours).padStart(2, '0');
      case 'H':
        return String(hours);
      case 'hh':
        return String(hours12).padStart(2, '0');
      case 'h':
        return String(hours12);
      case 'mm':
        return String(shifted.getUTCMinutes()).padStart(2, '0');
      case 'ss':
        return String(shifted.getUTCSeconds()).padStart(2, '0');
      case 'a':
        return hours < 12 ? 'AM' : 'PM';
      default:
        return token;
    }
  });
}

/** Selects the appropriate plural form for a quantity. */
export function executePluralize(
  value: unknown,
  forms: Record<string, unknown>,
  locale: string = DEFAULT_LOCALE,
): string {
  const num = parseNumericValue(value);
  let category: string;
  if (num === 0 && forms['zero'] !== undefined) category = 'zero';
  else if (num === 1 && forms['one'] !== undefined) category = 'one';
  else if (num === 2 && forms['two'] !== undefined) category = 'two';
  else if (!Number.isFinite(num)) category = 'other';
  else category = getPluralRules(locale).select(num);

  return String(forms[category] ?? forms['other'] ?? '');
}

/**
 * Opens a URL after the URL security policy allows it as `navigation`.
 *
 * The URL goes to the surface's `openUrlHandler` when the host set one, and
 * otherwise opens in a new browser tab.
 *
 * @param urlInput The URL to open.
 * @param context The context the function runs in, which supplies the
 *   surface's URL security policy and open-URL handler. Without one the
 *   default permissive policy applies and the URL opens in a new tab.
 * @throws {A2uiUrlBlockedError} If the policy blocks the URL.
 */
export function executeOpenUrl(urlInput: unknown, context?: DataContext): void {
  const target = typeof urlInput === 'string' ? urlInput : undefined;
  if (!target) return;

  const surfaceId = context?.surface?.id;
  const info = {functionName: 'openUrl', surfaceId};
  // A blocked URL is reported once, as the `URL_BLOCKED` error below, so this
  // applies the policy directly rather than through `sanitizeUrl`, which would
  // also report it as a warning.
  const allowed = applyUrlSecurityPolicy(
    context?.surface?.urlSecurityPolicy ?? DEFAULT_URL_SECURITY_POLICY,
    target,
    'navigation',
    info,
  );
  if (allowed === undefined) {
    throw new A2uiUrlBlockedError(
      'The URL security policy blocked the URL passed to openUrl.',
      'openUrl',
      {surfaceId},
    );
  }

  const handler = context?.surface?.openUrlHandler;
  if (handler) {
    void Promise.resolve(handler(resolveAgainstLocation(allowed), info)).catch(() => {});
    return;
  }

  if (typeof window === 'undefined' || typeof window['open'] !== 'function') return;
  const baseHref =
    typeof window.location !== 'undefined' && window.location.href
      ? window.location.href
      : undefined;
  let url: URL;
  try {
    url = baseHref ? new URL(allowed, baseHref) : new URL(allowed);
  } catch (e) {
    throw new A2uiExpressionError(`Invalid URL specified: ${allowed}`, 'openUrl', e);
  }
  window.open(url.href, '_blank', 'noopener,noreferrer');
}

/**
 * Resolves a URL against `globalThis.location` where it exists, as a browser
 * resolves a link, and returns it unchanged elsewhere or if it can't be
 * resolved.
 */
function resolveAgainstLocation(url: string): string {
  const base = (globalThis as {location?: {href?: unknown}}).location?.href;
  if (typeof base !== 'string' || !base) return url;
  try {
    return new URL(url, base).href;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Implementation Factory Functions
// ---------------------------------------------------------------------------

/** Options for the logical function implementations. */
export interface LogicalFunctionOptions {
  /**
   * The truthiness rule for operands. Defaults to `coerceDynamicBoolean`.
   */
  truthy?: TruthyFn;
}

export function createAndImplementation(
  api: any,
  {truthy = coerceDynamicBoolean}: LogicalFunctionOptions = {},
): FunctionImplementation {
  return createFunctionImplementation(api, args => executeAnd(args.values, truthy));
}

export function createOrImplementation(
  api: any,
  {truthy = coerceDynamicBoolean}: LogicalFunctionOptions = {},
): FunctionImplementation {
  return createFunctionImplementation(api, args => executeOr(args.values, truthy));
}

export function createNotImplementation(
  api: any,
  {truthy = coerceDynamicBoolean}: LogicalFunctionOptions = {},
): FunctionImplementation {
  return createFunctionImplementation(api, args => executeNot(args.value, truthy));
}

export function createFormatStringImplementation(api: any): FunctionImplementation {
  return createFunctionImplementation(api, (args, context) =>
    executeFormatString(args.value, context),
  );
}

export function createFormatNumberImplementation(
  api: any,
  locale?: string,
): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return withStringValue(
    createFunctionImplementation(api, args =>
      executeFormatNumber(args.value, args.decimals, args.grouping, resolvedLocale),
    ),
  );
}

export function createFormatCurrencyImplementation(
  api: any,
  locale?: string,
): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return withStringValue(
    createFunctionImplementation(api, args =>
      executeFormatCurrency(
        args.value,
        args.currency,
        args.decimals ?? 2,
        args.grouping,
        resolvedLocale,
      ),
    ),
  );
}

export function createFormatDateImplementation(api: any, locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return createFunctionImplementation(api, args =>
    executeFormatDate(args.value, args.format, resolvedLocale),
  );
}

export function createPluralizeImplementation(api: any, locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return withStringValue(
    createFunctionImplementation(api, args =>
      executePluralize(args.value, args as Record<string, unknown>, resolvedLocale),
    ),
  );
}

export function createOpenUrlImplementation(api: any): FunctionImplementation {
  return createFunctionImplementation(api, (args, context) => executeOpenUrl(args.url, context));
}
