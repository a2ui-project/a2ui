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

import type {z} from 'zod';

import type {Signal} from '../reactivity/signals.js';
import type {DataContext} from '../resolution/data-context.js';
import {copyLoadedDefinition} from './json_entries.js';
import type {
  A2uiReturnType,
  FunctionImplementation,
  InferA2uiReturnType,
  ResolvedFunctionArgs,
} from './types.js';

const FUNCTION_API_KEYS = [
  'name',
  'returnType',
  'schema',
  'allowedCallers',
  'requiresUserActivation',
  'description',
] as const;

function findPropertyDescriptor(target: object, key: PropertyKey): PropertyDescriptor | undefined {
  let current: object | null = target;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) {
      return descriptor;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * Creates a typed FunctionImplementation from an API definition and an execution callback.
 *
 * Preserves lazy property getters (such as `JsonFunctionApi.schema`) and any
 * authored JSON Schema definition loaded by `Catalog.fromJson` so
 * `Catalog.toJson()` continues to serialize the original definition verbatim.
 *
 * @param api The function API definition containing name, schema, and metadata.
 * @param execute The execution handler callback.
 * @return A complete FunctionImplementation object.
 */
export function createFunctionImplementation<
  Schema extends z.ZodTypeAny = z.ZodTypeAny,
  TReturn extends A2uiReturnType = A2uiReturnType,
>(
  api: {
    name: string;
    returnType: TReturn;
    schema: Schema;
    allowedCallers?: 'rendererOnly' | 'agentOnly' | 'rendererOrAgent';
    requiresUserActivation?: boolean;
    description?: string;
  },
  execute: (
    args: ResolvedFunctionArgs<Schema>,
    context: DataContext,
    abortSignal?: AbortSignal,
  ) => InferA2uiReturnType<TReturn> | Signal<InferA2uiReturnType<TReturn>>,
): FunctionImplementation {
  const impl: Record<string, unknown> = {};
  for (const key of FUNCTION_API_KEYS) {
    const descriptor = findPropertyDescriptor(api, key);
    if (descriptor?.get) {
      Object.defineProperty(impl, key, {
        enumerable: true,
        configurable: true,
        get: () => api[key],
      });
    } else {
      impl[key] = api[key];
    }
  }
  impl['execute'] = execute as (
    args: Record<string, unknown>,
    ctx: DataContext,
    ab?: AbortSignal,
  ) => unknown;
  copyLoadedDefinition(api, impl);
  return impl as unknown as FunctionImplementation;
}
