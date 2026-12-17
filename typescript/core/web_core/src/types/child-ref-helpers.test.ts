/*
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {describe, it} from 'node:test';
import * as assert from 'node:assert';
import {z} from 'zod/v4';
import {z as z3} from 'zod/v3';
import {unwrapZodSchemaOnce, type AnyZodSchema} from '../common/zod_compat.js';
import {type ChildRefKind, childRefKindOf, markChildRef} from './child-ref-helpers.js';

/** The kind found on `schema` or, failing that, on the nodes it wraps (zod 3 refinements wrap). */
function childRefKindThroughWrappers(schema: AnyZodSchema): ChildRefKind | undefined {
  for (let node: AnyZodSchema | undefined = schema; node; node = unwrapZodSchemaOnce(node)) {
    const kind = childRefKindOf(node);
    if (kind) return kind;
  }
  return undefined;
}

const builders: Array<[string, () => AnyZodSchema]> = [
  ['zod 4', () => z.string()],
  ['zod 3', () => z3.string()],
];

for (const [label, make] of builders) {
  describe(`child ref marks on a ${label} schema`, () => {
    it('are read back from the marked schema', () => {
      assert.strictEqual(childRefKindOf(make()), undefined);
      assert.strictEqual(childRefKindOf(markChildRef(make(), 'component-id')), 'component-id');
      assert.strictEqual(childRefKindOf(markChildRef(make(), 'child-list')), 'child-list');
    });

    it('survive .describe()', () => {
      const marked = markChildRef(make(), 'component-id');
      const described = marked.describe('x');
      assert.notStrictEqual(described, marked);
      assert.strictEqual(described.description, 'x');
      assert.strictEqual(childRefKindOf(described), 'component-id');
    });

    it('survive .refine()', () => {
      const marked = markChildRef(make(), 'child-list');
      const refined = (marked as z.ZodString).refine(() => true);
      assert.strictEqual(childRefKindThroughWrappers(refined), 'child-list');
      assert.strictEqual(refined.safeParse('a').success, true);
    });

    it('are reachable through .optional() by unwrapping', () => {
      const optional = markChildRef(make(), 'component-id').optional();
      assert.strictEqual(childRefKindOf(optional), undefined);
      const inner = unwrapZodSchemaOnce(optional);
      assert.ok(inner);
      assert.strictEqual(childRefKindOf(inner), 'component-id');
    });
  });
}
