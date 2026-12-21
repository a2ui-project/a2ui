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

import {ExpressionParser} from '@a2ui/web_core';
import {
  createFunctionImplementation,
  type FunctionImplementation,
  withStringValue,
} from '@a2ui/web_core/catalog';
import {computed, getValue, isSignal} from '@a2ui/web_core/reactivity';
import {activeCallCatalogId, withoutAgentRouting} from '@a2ui/web_core/resolution';

import {
  FormatCurrencyFunctionApi,
  FormatDateFunctionApi,
  FormatNumberFunctionApi,
  FormatStringFunctionApi,
  PluralizeFunctionApi,
} from '../v1/generated_apis.js';
import {parseNumericValue} from './validation.js';

const DEFAULT_LOCALE = 'en-US';
// Match TR35 escaped/quoted literals ('...' and '') before date tokens so literal text is preserved.
const DATE_TOKENS = /'(?:''|[^'])*'|yyyy|yy|MMMM|MMM|MM|M|EEEE|EEE|E|dd|d|HH|H|hh|h|mm|m|ss|s|a/g;
const ISO_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const WRITTEN_FIELDS = /^([+-]?\d{4,6})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::(\d{2})(?::(\d{2}))?)?)?/;

/**
 * Parses and clamps a `decimals` argument into the valid `Intl.NumberFormat` fraction-digit
 * range (`0`–`20`), returning `undefined` when omitted or non-finite.
 */
function clampFractionDigits(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = parseNumericValue(raw);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(20, Math.max(0, Math.trunc(parsed)));
}

/**
 * Validates a BCP 47 locale tag against `Intl.NumberFormat`, falling back to `'en-US'`
 * when omitted or unsupported.
 */
function resolveLocale(locale?: string): string {
  if (!locale) return DEFAULT_LOCALE;
  try {
    return Intl.NumberFormat.supportedLocalesOf(locale).length > 0 ? locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/**
 * Converts a resolved interpolation part into display text (`''` for nullish values,
 * JSON for objects, and `String(...)` for primitives).
 */
function coerceToString(value: unknown): string {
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

function defineOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {value, enumerable: true, writable: true, configurable: true});
}

/**
 * Rewrites `ExpressionParser` AST nodes from bare `path`/`call` keys to v1.0 `@path`/`@call`
 * envelope keys so `DataContext.resolveSignal` evaluates interpolated expressions in v1.0 surfaces.
 */
function adaptAstPartForV10(part: unknown, catalogId?: string): unknown {
  if (Array.isArray(part)) {
    return part.map(item => adaptAstPartForV10(item, catalogId));
  }
  if (typeof part !== 'object' || part === null) {
    return part;
  }
  const rec = part as Record<string, unknown>;
  if (
    typeof rec['path'] === 'string' &&
    rec['componentId'] === undefined &&
    rec['@path'] === undefined
  ) {
    return {'@path': rec['path']};
  }
  const callName =
    typeof rec['@call'] === 'string'
      ? rec['@call']
      : typeof rec['call'] === 'string'
        ? rec['call']
        : undefined;
  if (callName !== undefined) {
    const args: Record<string, unknown> = {};
    const rawArgs = rec['args'];
    if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      for (const [k, v] of Object.entries(rawArgs as Record<string, unknown>)) {
        defineOwn(args, k, adaptAstPartForV10(v, catalogId));
      }
    }
    const resolvedCatalogId: unknown =
      rec['catalogId'] !== undefined && rec['catalogId'] !== null
        ? rec['catalogId']
        : catalogId !== undefined && !callName.startsWith('@')
          ? catalogId
          : undefined;
    return resolvedCatalogId !== undefined
      ? {'@call': callName, 'args': args, 'catalogId': resolvedCatalogId}
      : {'@call': callName, 'args': args};
  }
  const adapted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    defineOwn(adapted, k, adaptAstPartForV10(v, catalogId));
  }
  return adapted;
}

/**
 * Parses a `Date`, epoch millisecond timestamp, or ISO 8601 date/datetime string into both its
 * UTC `instant` and an offset-`shifted` `Date` whose UTC getters reflect the written wall-clock
 * fields, returning `null` on invalid syntax or calendar rollover.
 */
function parseTimestamp(rawValue: unknown): {shifted: Date; instant: Date} | null {
  if (rawValue instanceof Date) {
    if (Number.isNaN(rawValue.getTime())) return null;
    return {shifted: rawValue, instant: rawValue};
  }
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) return null;
    const instant = new Date(rawValue);
    if (Number.isNaN(instant.getTime())) return null;
    return {shifted: instant, instant};
  }
  const value = typeof rawValue === 'string' ? rawValue.trim() : String(rawValue).trim();
  if (!value) return null;
  const hasOffset = ISO_OFFSET.test(value);
  // RFC 3339 / Safari (JavaScriptCore) rejects `'YYYY-MM-DDZ'`, space separators, and
  // colonless offsets like `'+0200'`; normalize before `new Date(...)`.
  const isoBody = value
    .replace(/^(\d{4}-\d{2}-\d{2})(?=$|[Zz]|[+-])/, '$1T00:00:00')
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:)/, '$1T$2');
  const normalized = hasOffset
    ? isoBody.replace(/z$/, 'Z').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
    : `${isoBody}Z`;
  const instant = new Date(normalized);
  if (Number.isNaN(instant.getTime())) return null;

  let offsetMinutes = 0;
  const match = /([+-])(\d{2}):?(\d{2})$/.exec(value);
  if (match) {
    const sign = match[1] === '-' ? -1 : 1;
    offsetMinutes = sign * (Number(match[2]) * 60 + Number(match[3]));
  }
  const shifted = new Date(instant.getTime() + offsetMinutes * 60_000);
  const written = WRITTEN_FIELDS.exec(value);
  if (!written) return null;
  const field = (idx: number): number | undefined =>
    written[idx] === undefined ? undefined : Number(written[idx]);
  if (
    field(1) !== shifted.getUTCFullYear() ||
    field(2) !== shifted.getUTCMonth() + 1 ||
    field(3) !== shifted.getUTCDate() ||
    (field(4) ?? shifted.getUTCHours()) !== shifted.getUTCHours() ||
    (field(5) ?? shifted.getUTCMinutes()) !== shifted.getUTCMinutes() ||
    (field(6) ?? shifted.getUTCSeconds()) !== shifted.getUTCSeconds()
  ) {
    return null;
  }
  return {shifted, instant};
}

/**
 * Parses an expression template string and returns a reactive computed string combining literal
 * text and resolved bindings.
 */
export const FormatStringImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(
    FormatStringFunctionApi,
    (args: Record<string, unknown>, context) => {
      const parser = new ExpressionParser();
      const parts = parser.parse(String(args['value'] ?? ''));
      if (parts.length === 0) return '';
      const catalogId = activeCallCatalogId(context);
      const partContext = withoutAgentRouting(context);
      const dynamicParts: unknown[] = [];
      try {
        for (const part of parts) {
          if (typeof part !== 'object' || part === null || Array.isArray(part)) {
            dynamicParts.push(part);
          } else {
            dynamicParts.push(partContext.resolveSignal(adaptAstPartForV10(part, catalogId)));
          }
        }
      } catch (err) {
        for (const p of dynamicParts) {
          if (isSignal(p)) {
            p.unsubscribe?.();
          }
        }
        throw err;
      }
      const resultSig = computed(() =>
        dynamicParts.map(p => coerceToString(isSignal(p) ? getValue(p) : p)).join(''),
      );
      resultSig.unsubscribe = () => {
        for (const p of dynamicParts) {
          if (isSignal(p)) {
            p.unsubscribe?.();
          }
        }
      };
      return resultSig;
    },
  ),
  ['value'],
);

/**
 * Creates the `formatNumber` implementation with optional fraction digits and grouping.
 *
 * @param locale Optional BCP 47 locale tag (defaults to `'en-US'`).
 */
export function createFormatNumberImplementation(locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return withStringValue(
    createFunctionImplementation(FormatNumberFunctionApi, (args: Record<string, unknown>) => {
      const num = parseNumericValue(args['value']);
      if (!Number.isFinite(num)) return '';
      const decimals = clampFractionDigits(args['decimals']);
      const grouping = typeof args['grouping'] === 'boolean' ? args['grouping'] : undefined;
      return new Intl.NumberFormat(resolvedLocale, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
        useGrouping: grouping,
      }).format(num);
    }),
    ['value', 'decimals'],
  );
}

/**
 * Creates the `formatCurrency` implementation for an ISO currency code, falling back to code
 * display if the currency is unrecognized.
 *
 * @param locale Optional BCP 47 locale tag (defaults to `'en-US'`).
 */
export function createFormatCurrencyImplementation(locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  return withStringValue(
    createFunctionImplementation(FormatCurrencyFunctionApi, (args: Record<string, unknown>) => {
      const num = parseNumericValue(args['value']);
      if (!Number.isFinite(num)) return '';
      const rawCurrency = args['currency'];
      if (typeof rawCurrency !== 'string' || !rawCurrency.trim()) return '';
      const currency = rawCurrency.trim().toUpperCase();
      const decimals = clampFractionDigits(args['decimals']);
      const grouping = typeof args['grouping'] === 'boolean' ? args['grouping'] : undefined;
      const fractionOptions =
        decimals !== undefined
          ? {minimumFractionDigits: decimals, maximumFractionDigits: decimals}
          : {};
      try {
        return new Intl.NumberFormat(resolvedLocale, {
          style: 'currency',
          currency,
          ...fractionOptions,
          useGrouping: grouping,
        }).format(num);
      } catch {
        return new Intl.NumberFormat(resolvedLocale, {
          style: 'currency',
          currency: 'USD',
          currencyDisplay: 'code',
          ...fractionOptions,
          useGrouping: grouping,
        })
          .formatToParts(num)
          .map(part => (part.type === 'currency' ? currency : part.value))
          .join('');
      }
    }),
    ['value', 'decimals'],
  );
}

/**
 * Creates the `formatDate` implementation formatting timestamps with TR35 pattern tokens or
 * `'ISO'` output.
 *
 * @param locale Optional BCP 47 locale tag (defaults to `'en-US'`).
 */
export function createFormatDateImplementation(locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  const monthsLong = Array.from({length: 12}, (_, i) =>
    new Intl.DateTimeFormat(resolvedLocale, {month: 'long', timeZone: 'UTC'}).format(
      new Date(Date.UTC(2021, i, 15)),
    ),
  );
  const monthsShort = Array.from({length: 12}, (_, i) =>
    new Intl.DateTimeFormat(resolvedLocale, {month: 'short', timeZone: 'UTC'}).format(
      new Date(Date.UTC(2021, i, 15)),
    ),
  );
  const weekdaysLong = Array.from({length: 7}, (_, i) =>
    new Intl.DateTimeFormat(resolvedLocale, {weekday: 'long', timeZone: 'UTC'}).format(
      new Date(Date.UTC(2021, 2, 1 + i)),
    ),
  );
  const weekdaysShort = Array.from({length: 7}, (_, i) =>
    new Intl.DateTimeFormat(resolvedLocale, {weekday: 'short', timeZone: 'UTC'}).format(
      new Date(Date.UTC(2021, 2, 1 + i)),
    ),
  );

  return withStringValue(
    createFunctionImplementation(FormatDateFunctionApi, (args: Record<string, unknown>) => {
      const raw = args['value'];
      if (raw === null || raw === undefined || raw === '') return '';
      const parsed = parseTimestamp(raw);
      if (!parsed) return '';
      const pattern = String(args['format'] || 'yyyy-MM-dd');
      if (pattern === 'ISO') return parsed.instant.toISOString();

      const {shifted} = parsed;
      const weekdayIndex = (shifted.getUTCDay() + 6) % 7;
      const hours = shifted.getUTCHours();
      const hours12 = hours % 12 || 12;

      return pattern.replace(DATE_TOKENS, token => {
        if (token.startsWith("'")) {
          return token === "''" ? "'" : token.slice(1, -1).replace(/''/g, "'");
        }
        switch (token) {
          case 'yyyy':
            return String(shifted.getUTCFullYear());
          case 'yy':
            return String(shifted.getUTCFullYear()).slice(-2);
          case 'MMMM':
            return monthsLong[shifted.getUTCMonth()];
          case 'MMM':
            return monthsShort[shifted.getUTCMonth()];
          case 'MM':
            return String(shifted.getUTCMonth() + 1).padStart(2, '0');
          case 'M':
            return String(shifted.getUTCMonth() + 1);
          case 'EEEE':
            return weekdaysLong[weekdayIndex];
          case 'EEE':
          case 'E':
            return weekdaysShort[weekdayIndex];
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
          case 'm':
            return String(shifted.getUTCMinutes());
          case 'ss':
            return String(shifted.getUTCSeconds()).padStart(2, '0');
          case 's':
            return String(shifted.getUTCSeconds());
          case 'a':
            return hours < 12 ? 'AM' : 'PM';
          default:
            return token;
        }
      });
    }),
    ['value'],
  );
}

/**
 * Creates the `pluralize` implementation selecting a localized plural category via
 * `Intl.PluralRules`.
 *
 * @param locale Optional BCP 47 locale tag (defaults to `'en-US'`).
 */
export function createPluralizeImplementation(locale?: string): FunctionImplementation {
  const resolvedLocale = resolveLocale(locale);
  const rules = new Intl.PluralRules(resolvedLocale);
  return withStringValue(
    createFunctionImplementation(PluralizeFunctionApi, (args: Record<string, unknown>) => {
      const num = parseNumericValue(args['value']);
      let category: string;
      if (num === 0 && args['zero'] !== undefined) category = 'zero';
      else if (num === 1 && args['one'] !== undefined) category = 'one';
      else if (num === 2 && args['two'] !== undefined) category = 'two';
      else if (!Number.isFinite(num)) category = 'other';
      else category = rules.select(num);
      return String(args[category] ?? args['other'] ?? '');
    }),
    ['value'],
  );
}
