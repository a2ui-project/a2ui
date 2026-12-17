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

import {z} from 'zod/v4';
import {toJsonSchemaAny, type JsonSchemaOverride} from '../common/zod_compat.js';

/**
 * The branches of each exclusive union, keyed by its guard schema. A JSON
 * Schema `oneOf` loads as `guard.pipe(union)`; with `io: 'input'` the JSON
 * Schema converter visits the pipe's input, the guard, so the guard marks it.
 */
const exclusiveOptions = new WeakMap<z.ZodType, readonly z.ZodType[]>();

/**
 * Returns a schema that accepts a value only when exactly one of `branches`
 * accepts it, the semantics of a JSON Schema `oneOf`. A plain `z.union` has
 * the semantics of `anyOf`.
 *
 * @param branches The union's branches, at least two.
 */
export function exclusiveUnion(
  branches: readonly [z.ZodType, z.ZodType, ...z.ZodType[]],
): z.ZodType {
  const guard = z.any().superRefine((val, ctx) => {
    let matches = 0;
    for (const b of branches) {
      if (b.safeParse(val).success && ++matches > 1) {
        ctx.addIssue({
          code: 'custom',
          message: 'Value matched more than one schema in oneOf',
          // Stops the pipe: zod 4.0 (the `zod/v4` of zod 3.25) would otherwise
          // go on to parse the union and report success.
          fatal: true,
        });
        return;
      }
    }
  });
  exclusiveOptions.set(guard, branches);
  return guard.pipe(z.union(branches));
}

/**
 * A JSON Schema override that writes a union made with {@link exclusiveUnion}
 * as `oneOf`, so that it keeps its semantics. Every other schema, including a
 * plain `z.union`, which is written as `anyOf`, is converted as usual.
 */
export function exclusiveUnionOverride(ctx: Parameters<JsonSchemaOverride>[0]): void {
  const options = exclusiveOptions.get(ctx.zodSchema as z.ZodType);
  if (!options) return;
  for (const key of Object.keys(ctx.jsonSchema)) delete ctx.jsonSchema[key];
  ctx.jsonSchema.oneOf = options.map(o => toJsonSchemaAny(o, exclusiveUnionOverride));
}
