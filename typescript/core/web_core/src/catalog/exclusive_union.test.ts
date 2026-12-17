/*
 * @license
 * Copyright 2024 Google LLC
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
import {zodToJsonSchema} from 'zod-to-json-schema';
import {toJsonSchemaAny} from '../common/zod_compat.js';
import {exclusiveUnion, exclusiveUnionOverride} from './exclusive_union.js';

describe('exclusiveUnion', () => {
  const a = z.object({a: z.string()});
  const b = z.object({b: z.number()});

  it('accepts a value matching exactly one branch and rejects one matching several', () => {
    const schema = exclusiveUnion([z.string(), z.number(), z.any()]);
    assert.strictEqual(schema.safeParse('x').success, false);
    const ok = exclusiveUnion([a.strict(), b.strict()]);
    assert.strictEqual(ok.safeParse({a: 'x'}).success, true);
    const res = schema.safeParse(1);
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.error?.issues[0].code, 'custom');
  });

  it('is written as oneOf with the override', () => {
    const json = toJsonSchemaAny(exclusiveUnion([a, b]), exclusiveUnionOverride);
    assert.deepStrictEqual(Object.keys(json), ['oneOf']);
    const oneOf = json['oneOf'] as Record<string, unknown>[];
    assert.strictEqual(oneOf.length, 2);
    assert.deepStrictEqual((oneOf[0]['properties'] as Record<string, unknown>)['a'], {
      type: 'string',
    });
  });

  it('is written as oneOf when nested in an object property', () => {
    const json = toJsonSchemaAny(z.object({p: exclusiveUnion([a, b])}), exclusiveUnionOverride) as {
      properties: {p: Record<string, unknown>};
    };
    assert.ok(Array.isArray(json.properties.p['oneOf']));
  });

  it('a plain union stays anyOf', () => {
    const json = toJsonSchemaAny(z.union([a, b]), exclusiveUnionOverride);
    assert.ok(Array.isArray(json['anyOf']));
    assert.strictEqual(json['oneOf'], undefined);
  });
});

describe('toJsonSchemaAny with zod 3 author schemas', () => {
  it('equals zod-to-json-schema 2019-09 output', () => {
    const s = z3.object({
      t: z3.string().describe('REF:x'),
      u: z3.union([z3.literal('a'), z3.number()]).optional(),
      l: z3.array(z3.object({k: z3.string()})),
    });
    const expected = zodToJsonSchema(s, {target: 'jsonSchema2019-09', $refStrategy: 'none'});
    assert.strictEqual(
      JSON.stringify(toJsonSchemaAny(s, exclusiveUnionOverride)),
      JSON.stringify(expected),
    );
  });
});
