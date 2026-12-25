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

import {
  AddFunctionApi,
  AggregateFunctionApi,
  ClampFunctionApi,
  DivideFunctionApi,
  MultiplyFunctionApi,
  RoundFunctionApi,
  SubtractFunctionApi,
} from '../v1/generated_apis.js';
import {parseNumericValue} from './validation.js';

/**
 * Traverses a dot- or slash-delimited `fieldPath` across own properties of `item`,
 * returning `item` itself when `fieldPath` is omitted or `undefined` if any segment is missing.
 */
function extractFieldValue(item: unknown, fieldPath?: string): unknown {
  if (!fieldPath) {
    return item;
  }
  if (typeof item !== 'object' || item === null) {
    return undefined;
  }
  const segments = fieldPath.replace(/^\//, '').split(/[./]/).filter(Boolean);
  let cur: unknown = item;
  for (const seg of segments) {
    if (typeof cur !== 'object' || cur === null || !Object.hasOwn(cur, seg)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * Converts an aggregation item value (finite number, boolean as `1`/`0`, or numeric string)
 * into a finite number, returning `undefined` for non-numeric values so they are skipped.
 */
function toAggregationNumber(val: unknown): number | undefined {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : undefined;
  }
  if (typeof val === 'boolean') {
    return val ? 1 : 0;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * Returns the sum of `a` and `b` coerced to numbers.
 */
export const AddImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(
    AddFunctionApi,
    (args: Record<string, unknown>) => parseNumericValue(args['a']) + parseNumericValue(args['b']),
  ),
  ['a', 'b'],
);

/**
 * Returns the difference `a - b` coerced to numbers.
 */
export const SubtractImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(
    SubtractFunctionApi,
    (args: Record<string, unknown>) => parseNumericValue(args['a']) - parseNumericValue(args['b']),
  ),
  ['a', 'b'],
);

/**
 * Returns the product of `a` and `b` coerced to numbers.
 */
export const MultiplyImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(
    MultiplyFunctionApi,
    (args: Record<string, unknown>) => parseNumericValue(args['a']) * parseNumericValue(args['b']),
  ),
  ['a', 'b'],
);

/**
 * Divides `a` by `b`, returning `0` when the divisor is `0` or non-finite.
 */
export const DivideImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(DivideFunctionApi, (args: Record<string, unknown>) => {
    const divisor = parseNumericValue(args['b']);
    if (divisor === 0 || !Number.isFinite(divisor)) {
      return 0;
    }
    return parseNumericValue(args['a']) / divisor;
  }),
  ['a', 'b'],
);

/**
 * Rounds `value` to `decimals` decimal places (clamped to `0`–`15`, default `0`), returning `0`
 * for non-finite inputs.
 */
export const RoundImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(RoundFunctionApi, (args: Record<string, unknown>) => {
    const val = parseNumericValue(args['value']);
    if (!Number.isFinite(val)) return 0;
    const rawDecimals = args['decimals'] != null ? parseNumericValue(args['decimals']) : 0;
    const decimals = Number.isFinite(rawDecimals)
      ? Math.min(15, Math.max(0, Math.trunc(rawDecimals)))
      : 0;
    const factor = 10 ** decimals;
    return Math.round(val * factor) / factor;
  }),
  ['value', 'decimals'],
);

/**
 * Clamps `value` within optional `min` and `max` bounds, returning `0` if `value` is not finite.
 */
export const ClampImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(ClampFunctionApi, (args: Record<string, unknown>) => {
    let val = parseNumericValue(args['value']);
    if (!Number.isFinite(val)) {
      return 0;
    }
    const min = args['min'] != null ? parseNumericValue(args['min']) : undefined;
    const max = args['max'] != null ? parseNumericValue(args['max']) : undefined;
    if (min !== undefined && Number.isFinite(min)) {
      val = Math.max(min, val);
    }
    if (max !== undefined && Number.isFinite(max)) {
      val = Math.min(max, val);
    }
    return val;
  }),
  ['value', 'min', 'max'],
);

/**
 * Aggregates `items` using `count`, `sum`, `avg`, `min`, or `max` over an optional `field` and
 * `weightField`.
 */
export const AggregateImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(AggregateFunctionApi, (args: Record<string, unknown>) => {
    const rawItems = args['items'];
    const items = Array.isArray(rawItems) ? rawItems : [];
    const op = args['op'];
    const field = typeof args['field'] === 'string' ? args['field'] : undefined;
    const weightField = typeof args['weightField'] === 'string' ? args['weightField'] : undefined;

    if (op === 'count') {
      if (!field && !weightField) {
        return items.length;
      }
      let count = 0;
      for (const item of items) {
        const fieldOk = field ? Boolean(extractFieldValue(item, field)) : true;
        const weightOk = weightField ? Boolean(extractFieldValue(item, weightField)) : true;
        if (fieldOk && weightOk) {
          count += 1;
        }
      }
      return count;
    }

    let totalWeight = 0;
    const nums: number[] = [];
    for (const item of items) {
      const baseNum = toAggregationNumber(extractFieldValue(item, field));
      if (baseNum === undefined) continue;
      if (weightField) {
        const w = toAggregationNumber(extractFieldValue(item, weightField)) ?? 0;
        if (w === 0 && (op === 'min' || op === 'max')) {
          continue;
        }
        nums.push(baseNum * w);
        totalWeight += w;
      } else {
        nums.push(baseNum);
      }
    }

    if (nums.length === 0) {
      return 0;
    }

    switch (op) {
      case 'sum':
        return nums.reduce((acc, n) => acc + n, 0);
      case 'avg': {
        const sum = nums.reduce((acc, n) => acc + n, 0);
        if (weightField) {
          return totalWeight === 0 ? 0 : sum / totalWeight;
        }
        return sum / nums.length;
      }
      case 'min': {
        let result = nums[0];
        for (let i = 1; i < nums.length; i++) {
          if (nums[i] < result) result = nums[i];
        }
        return result;
      }
      case 'max': {
        let result = nums[0];
        for (let i = 1; i < nums.length; i++) {
          if (nums[i] > result) result = nums[i];
        }
        return result;
      }
      default:
        return 0;
    }
  }),
  ['items'],
);
