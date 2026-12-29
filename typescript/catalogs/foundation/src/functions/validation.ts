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

import {analyzeRegex, MAX_REGEX_VALUE_CODE_POINTS} from '@a2ui/web_core';
import {
  createFunctionImplementation,
  type FunctionImplementation,
  withStringValue,
} from '@a2ui/web_core/catalog';
import {A2uiExpressionError} from '@a2ui/web_core/errors';
import {computed, getValue, type Signal} from '@a2ui/web_core/reactivity';
import {DataContext} from '@a2ui/web_core/resolution';

import {
  AreComponentsValidFunctionApi,
  EmailFunctionApi,
  LengthFunctionApi,
  NumericFunctionApi,
  RegexFunctionApi,
  RequiredFunctionApi,
} from '../v1/generated_apis.js';

/**
 * Structured outcome returned by validation functions, indicating validity and optional error
 * metadata.
 */
export interface ValidationResult {
  valid: boolean;
  message?: string;
  code?: string;
  severity?: 'error' | 'warning' | 'info';
}

const DECIMAL_NUMBER_REGEX = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const MAX_REGEX_CACHE_ENTRIES = 256;
const compiledRegexCache = new Map<string, RegExp>();

/**
 * Parses a numeric value from numbers, booleans, or strict decimal strings.
 */
export function parseNumericValue(val: unknown): number {
  if (typeof val === 'number') {
    return val;
  }
  if (typeof val === 'boolean') {
    return val ? 1 : 0;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return DECIMAL_NUMBER_REGEX.test(trimmed) ? Number(trimmed) : Number.NaN;
  }
  return Number.NaN;
}

/**
 * Extracts `valid` and `severity` from a `ValidationResult` object. Reads typed
 * unquoted properties first (so Closure `ADVANCED_OPTIMIZATIONS` matches the
 * unquoted `ValidationResult` objects returned by validation functions) with a
 * quoted-key fallback for raw JSON objects stored in the data model.
 */
function readValidationState(value: unknown): {valid: boolean; severity: unknown} | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const typed = value as Partial<ValidationResult>;
  const raw = value as Record<string, unknown>;
  if (typed.valid === undefined && !Object.hasOwn(raw, 'valid')) {
    return undefined;
  }
  const valid = (typed.valid !== undefined ? typed.valid : raw['valid']) === true;
  const severity = typed.severity !== undefined ? typed.severity : raw['severity'];
  return {valid, severity};
}

/**
 * Coerces a dynamic boolean or `ValidationResult` object to a plain boolean.
 */
export function coerceBooleanOrValid(value: unknown): boolean {
  const state = readValidationState(value);
  if (state !== undefined) {
    return state.valid;
  }
  return Boolean(value);
}

/**
 * Returns `true` when `value` exceeds `MAX_REGEX_VALUE_CODE_POINTS` Unicode code points,
 * avoiding intermediate array allocations.
 */
export function exceedsMaxRegexValueLength(value: string): boolean {
  if (value.length <= MAX_REGEX_VALUE_CODE_POINTS) {
    return false;
  }
  if (value.length > MAX_REGEX_VALUE_CODE_POINTS * 2) {
    return true;
  }
  let codePoints = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    codePoints++;
    if (codePoints > MAX_REGEX_VALUE_CODE_POINTS) {
      return true;
    }
  }
  return false;
}

/**
 * Validates `pattern` against ReDoS via `analyzeRegex`, compiles it with the Unicode (`u`) flag,
 * and stores the result in a bounded LRU cache (`compiledRegexCache`).
 */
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
  } catch (err) {
    throw new A2uiExpressionError(
      `Invalid regex pattern (UNSUPPORTED_SYNTAX): ${pattern}`,
      'regex',
      err,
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

/**
 * Safely compiles `pattern` using the shared ReDoS-checked LRU regex cache, returning `undefined`
 * if the pattern is unsafe or syntactically invalid.
 */
export function tryCompileSafeRegex(pattern: string): RegExp | undefined {
  try {
    return getCompiledRegex(pattern);
  } catch {
    return undefined;
  }
}

/**
 * Evaluates whether a check outcome passes validation in `areComponentsValid`.
 * `ValidationResult` objects with `severity: 'warning'` or `'info'` pass; those with
 * `valid === false` and `severity: 'error'` (or omitted) fail.
 */
function isCheckPassing(value: unknown): boolean {
  const state = readValidationState(value);
  if (state !== undefined) {
    if (state.valid) {
      return true;
    }
    return state.severity === 'warning' || state.severity === 'info';
  }
  return Boolean(value);
}

/**
 * Validates that `value` is not `null`, `undefined`, an empty string, or an empty array.
 */
export const RequiredImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(RequiredFunctionApi, (args: Record<string, unknown>) => {
    const val = args['value'];
    let isValid = true;
    if (val === null || val === undefined) isValid = false;
    else if (typeof val === 'string' && val === '') isValid = false;
    else if (Array.isArray(val) && val.length === 0) isValid = false;
    return {
      valid: isValid,
      ...(isValid ? {} : {message: 'This field is required.'}),
    } satisfies ValidationResult;
  }),
  ['value'],
);

/**
 * Validates that `value` matches the ReDoS-checked `pattern` within the maximum code-point
 * length limit.
 */
export const RegexImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(RegexFunctionApi, (args: Record<string, unknown>) => {
    const pattern = args['pattern'];
    if (typeof pattern !== 'string') {
      throw new A2uiExpressionError('Regex pattern must be a string.', 'regex');
    }
    const compiled = getCompiledRegex(pattern);
    const strVal = String(args['value'] ?? '');
    if (exceedsMaxRegexValueLength(strVal)) {
      return {
        valid: false,
        message: 'Value exceeds the maximum length for pattern matching.',
      } satisfies ValidationResult;
    }
    const isValid = compiled.test(strVal);
    return {
      valid: isValid,
      ...(isValid ? {} : {message: 'Value does not match required pattern.'}),
    } satisfies ValidationResult;
  }),
  ['value'],
);

/**
 * Validates that a string's code-point count or an array's element count falls within optional
 * `min` and `max` bounds.
 */
export const LengthImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(LengthFunctionApi, (args: Record<string, unknown>) => {
    const val = args['value'];
    const min = typeof args['min'] === 'number' ? args['min'] : undefined;
    const max = typeof args['max'] === 'number' ? args['max'] : undefined;
    const len = typeof val === 'string' ? [...val].length : Array.isArray(val) ? val.length : 0;
    if (min !== undefined && !Number.isNaN(min) && len < min) {
      return {valid: false, message: `Minimum length is ${min}.`} satisfies ValidationResult;
    }
    if (max !== undefined && !Number.isNaN(max) && len > max) {
      return {valid: false, message: `Maximum length is ${max}.`} satisfies ValidationResult;
    }
    return {valid: true} satisfies ValidationResult;
  }),
  ['value'],
);

/**
 * Validates that `value` parses to a finite number within optional `min` and `max` bounds.
 */
export const NumericImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(NumericFunctionApi, (args: Record<string, unknown>) => {
    const num = parseNumericValue(args['value']);
    const min = typeof args['min'] === 'number' ? args['min'] : undefined;
    const max = typeof args['max'] === 'number' ? args['max'] : undefined;
    if (!Number.isFinite(num)) {
      return {valid: false, message: 'Value must be a valid number.'} satisfies ValidationResult;
    }
    if (min !== undefined && !Number.isNaN(min) && num < min) {
      return {valid: false, message: `Minimum value is ${min}.`} satisfies ValidationResult;
    }
    if (max !== undefined && !Number.isNaN(max) && num > max) {
      return {valid: false, message: `Maximum value is ${max}.`} satisfies ValidationResult;
    }
    return {valid: true} satisfies ValidationResult;
  }),
  ['value'],
);

/**
 * Validates that `value` is a string matching a basic email format, returning an `INVALID_EMAIL`
 * error result when invalid.
 */
export const EmailImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(EmailFunctionApi, (args: Record<string, unknown>) => {
    const val = args['value'];
    const isValid = typeof val === 'string' && EMAIL_REGEX.test(val);
    return {
      valid: isValid,
      ...(isValid
        ? {}
        : {
            code: 'INVALID_EMAIL',
            severity: 'error' as const,
            message: 'Please enter a valid email address (e.g. user@example.com).',
          }),
    } satisfies ValidationResult;
  }),
  ['value'],
);

const activeValidations = new Set<string>();

/**
 * Evaluates `@checks` rules across `componentIds` on the current surface, returning
 * `false` on the first failing error check or cycle.
 */
export const AreComponentsValidImplementation: FunctionImplementation =
  createFunctionImplementation(
    AreComponentsValidFunctionApi,
    (args: Record<string, unknown>, context) => {
      const surface = context.surface;
      if (!surface) {
        return true;
      }
      const evalContext = context.path ? context : new DataContext(surface, '/');
      const componentIds = Array.isArray(args['componentIds']) ? args['componentIds'] : [];
      const ruleSignals: Signal<unknown>[] = [];

      const disposeRuleSignals = () => {
        for (const sig of ruleSignals) {
          sig.unsubscribe?.();
        }
      };

      for (const rawId of componentIds) {
        const id = String(rawId);
        const visitKey = `${surface.id}:${id}`;
        if (activeValidations.has(visitKey)) {
          disposeRuleSignals();
          return false;
        }
        const comp = surface.componentsModel.get(id);
        if (!comp) {
          continue;
        }
        const rules = comp.properties['@checks'];
        if (!Array.isArray(rules)) {
          continue;
        }
        activeValidations.add(visitKey);
        try {
          for (const rule of rules) {
            const condition =
              rule && typeof rule === 'object' && !Array.isArray(rule) && 'condition' in rule
                ? (rule as Record<string, unknown>)['condition']
                : rule;
            ruleSignals.push(evalContext.resolveSignal(condition));
          }
        } catch (err) {
          disposeRuleSignals();
          throw err;
        } finally {
          activeValidations.delete(visitKey);
        }
      }

      if (ruleSignals.length === 0) {
        return true;
      }

      const resultSig = computed(() => ruleSignals.every(sig => isCheckPassing(getValue(sig))));
      resultSig.unsubscribe = disposeRuleSignals;
      return resultSig;
    },
  );
