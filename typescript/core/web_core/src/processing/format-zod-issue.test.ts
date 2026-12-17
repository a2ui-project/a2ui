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

import * as assert from 'node:assert';
import {describe, it} from 'node:test';

import {z} from 'zod/v4';
import {z as z3} from 'zod/v3';

import {issuesOf, safeParseAny} from '../common/zod_compat.js';
import {formatZodIssue} from './format-zod-issue.js';

function format(schema: Parameters<typeof safeParseAny>[0], data: unknown): string {
  const result = safeParseAny(schema, data);
  assert.ok(!result.success);
  return issuesOf(result.error).map(formatZodIssue).join('; ');
}

describe('formatZodIssue', () => {
  it('normalizes a zod 3 union failure to invalid_union with branch errors', () => {
    const schema = z3.union([z3.object({a: z3.string()}), z3.object({b: z3.number()})]);
    const result = safeParseAny(schema, {});
    assert.ok(!result.success);
    const first = issuesOf(result.error)[0];
    assert.strictEqual(first.code, 'invalid_union');
    assert.ok(first.code === 'invalid_union' && first.errors.length > 0);
  });

  it('formats unions, strict keys and missing fields the same for zod 3 and zod 4', () => {
    const v4 = z.union([z.object({a: z.string()}).strict(), z.object({b: z.number()}).strict()]);
    const v3 = z3.union([
      z3.object({a: z3.string()}).strict(),
      z3.object({b: z3.number()}).strict(),
    ]);
    const payload = {a: 1, extra: true};
    assert.strictEqual(format(v3, payload), format(v4, payload));
    assert.match(format(v4, payload), /Unrecognized key\(s\) in object: 'extra'/);
    assert.match(format(v4, payload), /a: Expected string, received number/);
    assert.match(format(v4, {}), /received undefined/);
  });

  it('formats enum mismatches as the expected options for both majors', () => {
    const v4 = z.enum(['x', 'y']);
    const v3 = z3.enum(['x', 'y']);
    assert.match(format(v4, 'z'), /Invalid enum value\. Expected x \| y/);
    assert.match(format(v3, 'z'), /Invalid enum value\. Expected x \| y/);
  });
});
