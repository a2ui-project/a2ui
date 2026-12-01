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

import {z} from 'zod';

/** WeakSet tracking internal `superRefine` guards created by {@link exclusiveUnion}. */
const exclusiveGuards = new WeakSet<z.ZodTypeDef>();

/** Returns a schema matching only when exactly one branch matches (JSON Schema `oneOf`). */
export function exclusiveUnion(
  branches: readonly [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]],
): z.ZodTypeAny {
  const guard = z.any().superRefine((val, ctx) => {
    let matches = 0;
    for (const b of branches) {
      if (b.safeParse(val).success && ++matches > 1) {
        const message = 'Value matched more than one schema in oneOf';
        ctx.addIssue({code: z.ZodIssueCode.custom, message});
        return;
      }
    }
  });
  exclusiveGuards.add(guard._def);
  return guard.pipe(z.union(branches));
}

/** Returns whether `schema` (a `ZodPipeline`) was constructed by {@link exclusiveUnion}. */
export function isExclusiveUnion(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const def = (schema as {_def?: Partial<z.ZodPipelineDef<z.ZodTypeAny, z.ZodTypeAny>>})._def;
  return Boolean(def?.in && def?.out && exclusiveGuards.has(def.in._def));
}

/** Returns whether `schema` is the internal `superRefine` guard of an {@link exclusiveUnion}. */
export function isExclusiveUnionGuard(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const def = (schema as {_def?: z.ZodTypeDef})._def;
  return Boolean(def && exclusiveGuards.has(def));
}
