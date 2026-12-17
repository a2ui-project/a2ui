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

import {
  createFunctionImplementation,
  type FunctionImplementation,
  withStringValue,
} from '@a2ui/web_core/catalog';
import {A2uiExpressionError} from '@a2ui/web_core/errors';

import {
  AndFunctionApi,
  CompareFunctionApi,
  EqualsFunctionApi,
  NotFunctionApi,
  OrFunctionApi,
  SelectFunctionApi,
} from '../v1/generated_apis.js';
import {coerceBooleanOrValid, parseNumericValue} from './validation.js';

/**
 * Recursively checks structural equality across primitives (including `NaN`), `Date`s, arrays,
 * and plain objects, tracking visited object pairs in `seen` to guard against cyclic graphs.
 */
function deepEqual(a: unknown, b: unknown, seen = new WeakMap<object, WeakSet<object>>()): boolean {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return false;
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date &&
      b instanceof Date &&
      (a.getTime() === b.getTime() || (Number.isNaN(a.getTime()) && Number.isNaN(b.getTime())))
    );
  }
  let peers = seen.get(a);
  if (peers?.has(b)) return true;
  if (!peers) {
    peers = new WeakSet<object>();
    seen.set(a, peers);
  }
  peers.add(b);

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx], seen));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => Object.hasOwn(objB, k) && deepEqual(objA[k], objB[k], seen));
}

/**
 * Evaluates logical conjunction over at least two dynamic boolean or `ValidationResult` values,
 * throwing `A2uiExpressionError` when fewer than two values are given.
 */
export const AndImplementation: FunctionImplementation = createFunctionImplementation(
  AndFunctionApi,
  (args: Record<string, unknown>) => {
    const values = args['values'];
    if (!Array.isArray(values) || values.length < 2) {
      throw new A2uiExpressionError('and requires at least 2 values', 'and');
    }
    return values.every(coerceBooleanOrValid);
  },
);

/**
 * Evaluates logical disjunction over at least two dynamic boolean or `ValidationResult` values,
 * throwing `A2uiExpressionError` when fewer than two values are given.
 */
export const OrImplementation: FunctionImplementation = createFunctionImplementation(
  OrFunctionApi,
  (args: Record<string, unknown>) => {
    const values = args['values'];
    if (!Array.isArray(values) || values.length < 2) {
      throw new A2uiExpressionError('or requires at least 2 values', 'or');
    }
    return values.some(coerceBooleanOrValid);
  },
);

/**
 * Returns the logical negation of a dynamic boolean or `ValidationResult` value.
 */
export const NotImplementation: FunctionImplementation = createFunctionImplementation(
  NotFunctionApi,
  (args: Record<string, unknown>) => !coerceBooleanOrValid(args['value']),
);

/**
 * Performs cycle-safe deep equality comparison between `a` and `b`, handling arrays, plain
 * objects, `Date` instances, and `NaN`.
 */
export const EqualsImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(EqualsFunctionApi, (args: Record<string, unknown>) =>
    deepEqual(args['a'], args['b']),
  ),
  ['a', 'b'],
);

/**
 * Compares two numeric values using `gt`, `gte`, `lt`, `lte`, `eq`, or `neq`, returning `false`
 * for non-finite inputs or unknown operators.
 */
export const CompareImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(CompareFunctionApi, (args: Record<string, unknown>) => {
    const a = parseNumericValue(args['a']);
    const b = parseNumericValue(args['b']);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      return false;
    }
    switch (args['op']) {
      case 'gt':
        return a > b;
      case 'gte':
        return a >= b;
      case 'lt':
        return a < b;
      case 'lte':
        return a <= b;
      case 'eq':
        return a === b;
      case 'neq':
        return a !== b;
      default:
        return false;
    }
  }),
  ['a', 'b'],
);

/**
 * Evaluates `condition` as a boolean or `ValidationResult` and returns `then` when truthy or
 * `else` otherwise.
 */
export const SelectImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(SelectFunctionApi, (args: Record<string, unknown>) =>
    coerceBooleanOrValid(args['condition']) ? args['then'] : args['else'],
  ),
  ['then', 'else'],
);
