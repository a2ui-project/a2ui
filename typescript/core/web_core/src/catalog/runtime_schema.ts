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

import {z} from 'zod';

import type {FunctionApi, FunctionImplementation} from './types.js';

const runtimeArgumentSchemas = new WeakMap<FunctionApi, z.ZodTypeAny | (() => z.ZodTypeAny)>();

/**
 * Package-internal helper that attaches a runtime-only argument schema (or a
 * lazy builder for one) to a `FunctionImplementation` (used by
 * `createCatalogInvoker`), leaving `fn.schema` untouched for static wire
 * validation and `Catalog.toJson()`.
 *
 * @internal
 */
export function registerRuntimeArgumentSchema(
  fn: FunctionApi,
  runtimeSchema: z.ZodTypeAny | (() => z.ZodTypeAny),
): void {
  runtimeArgumentSchemas.set(fn, runtimeSchema);
}

/**
 * Returns the runtime argument schema for `fn`, evaluating and caching any
 * lazy builder registered via {@link registerRuntimeArgumentSchema}.
 *
 * @internal
 */
export function getRuntimeArgumentSchema(fn: FunctionApi): z.ZodTypeAny {
  const entry = runtimeArgumentSchemas.get(fn);
  if (entry === undefined) {
    return fn.schema;
  }
  if (typeof entry === 'function') {
    const built = entry();
    runtimeArgumentSchemas.set(fn, built);
    return built;
  }
  return entry;
}

function buildWidenedSchema(schema: z.ZodTypeAny, keys: readonly string[]): z.ZodTypeAny {
  const effects: z.ZodEffectsDef['effect'][] = [];
  let inner: z.ZodTypeAny = schema;
  while (inner instanceof z.ZodEffects) {
    effects.push(inner._def.effect);
    inner = inner._def.schema;
  }
  if (!(inner instanceof z.ZodObject)) {
    return schema;
  }
  const shape = inner.shape as Record<string, z.ZodTypeAny>;
  const matchedKeys = keys.filter(key => Object.hasOwn(shape, key));
  if (matchedKeys.length === 0) {
    return schema;
  }

  const nextShape: Record<string, z.ZodTypeAny> = {...shape};
  const requiredKeys: string[] = [];
  for (const key of matchedKeys) {
    const fieldSchema = shape[key];
    let widenedField: z.ZodTypeAny = z.union([fieldSchema, z.string(), z.null(), z.undefined()]);
    if (fieldSchema.description !== undefined) {
      widenedField = widenedField.describe(fieldSchema.description);
    }
    nextShape[key] = widenedField;
    if (!fieldSchema.isOptional()) {
      requiredKeys.push(key);
    }
  }

  const baseObj = z.object(nextShape);
  let widened: z.ZodTypeAny =
    inner._def.unknownKeys === 'strict'
      ? baseObj.strict()
      : inner._def.unknownKeys === 'passthrough'
        ? baseObj.passthrough()
        : baseObj;
  if (inner.description !== undefined) {
    widened = widened.describe(inner.description);
  }
  if (requiredKeys.length > 0) {
    widened = widened.superRefine((args, ctx) => {
      const record = args as Record<string, unknown>;
      for (const key of requiredKeys) {
        if (!Object.hasOwn(record, key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: 'Required',
          });
        }
      }
    });
  }
  for (let i = effects.length - 1; i >= 0; i--) {
    widened = new z.ZodEffects({
      schema: widened,
      typeName: z.ZodFirstPartyTypeKind.ZodEffects,
      effect: effects[i],
    });
  }
  return widened;
}

/**
 * Attaches a lazy runtime-only argument schema to `impl` whose specified
 * argument `keys` (defaulting to `['value']`) also accept a `string`, `null`,
 * or `undefined` (for values bound from text inputs or unset/null data
 * bindings), while leaving `impl.schema` and `Catalog.toJson()` untouched.
 *
 * Deferring schema widening until first invocation preserves lazy Zod schema
 * derivation on `JsonFunctionApi` entries loaded via `Catalog.fromJson`.
 *
 * @param impl The function implementation to widen at runtime.
 * @param keys Argument property names to widen (defaults to `['value']`).
 * @return The same `impl` instance with its runtime argument schema registered.
 */
export function withStringValue(
  impl: FunctionImplementation,
  keys: readonly string[] = ['value'],
): FunctionImplementation {
  const keyList = [...keys];
  registerRuntimeArgumentSchema(impl, () => buildWidenedSchema(impl.schema, keyList));
  return impl;
}
