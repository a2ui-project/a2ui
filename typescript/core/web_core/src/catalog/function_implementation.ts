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

/**
 * Creates a typed FunctionImplementation from an API definition and an execution callback.
 *
 * Uses unquoted ES6 property getters so Closure Compiler `ADVANCED` mode can
 * rename properties consistently while preserving lazy getters (such as
 * `JsonFunctionApi.schema`) and any authored JSON Schema definition loaded by
 * `Catalog.fromJson`.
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
  const impl: FunctionImplementation = {
    name: api.name,
    get returnType() {
      return api.returnType;
    },
    get schema() {
      return api.schema;
    },
    get allowedCallers() {
      return api.allowedCallers;
    },
    get requiresUserActivation() {
      return api.requiresUserActivation;
    },
    get description() {
      return api.description;
    },
    execute: execute as (
      args: Record<string, unknown>,
      ctx: DataContext,
      ab?: AbortSignal,
    ) => unknown,
  };
  copyLoadedDefinition(api, impl);
  return impl;
}
