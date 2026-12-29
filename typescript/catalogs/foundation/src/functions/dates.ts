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
  DateEqualsFunctionApi,
  DateIsBeforeFunctionApi,
  DateIsBeforeOrEqualFunctionApi,
} from '../v1/generated_apis.js';

const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;

/**
 * Extracts and validates the leading `YYYY-MM-DD` calendar date from an ISO date or timestamp
 * string, rejecting invalid calendar rollovers (such as `2026-02-30`) by verifying UTC fields.
 */
function parseIsoDateKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = ISO_DATE_PREFIX.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    return undefined;
  }
  return datePart;
}

/**
 * Returns `true` when `a` and `b` represent the same valid ISO calendar date (`YYYY-MM-DD`).
 */
export const DateEqualsImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(DateEqualsFunctionApi, (args: Record<string, unknown>) => {
    const a = parseIsoDateKey(args['a']);
    const b = parseIsoDateKey(args['b']);
    return Boolean(a && b && a === b);
  }),
  ['a', 'b'],
);

/**
 * Returns `true` when valid ISO calendar date `a` precedes valid ISO calendar date `b`.
 */
export const DateIsBeforeImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(DateIsBeforeFunctionApi, (args: Record<string, unknown>) => {
    const a = parseIsoDateKey(args['a']);
    const b = parseIsoDateKey(args['b']);
    return Boolean(a && b && a < b);
  }),
  ['a', 'b'],
);

/**
 * Returns `true` when valid ISO calendar date `a` is the same as or precedes valid ISO calendar
 * date `b`.
 */
export const DateIsBeforeOrEqualImplementation: FunctionImplementation = withStringValue(
  createFunctionImplementation(DateIsBeforeOrEqualFunctionApi, (args: Record<string, unknown>) => {
    const a = parseIsoDateKey(args['a']);
    const b = parseIsoDateKey(args['b']);
    return Boolean(a && b && a <= b);
  }),
  ['a', 'b'],
);
