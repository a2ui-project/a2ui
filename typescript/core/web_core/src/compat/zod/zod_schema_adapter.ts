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

import {
  registerLegacySchemaAdapter,
  type LegacySchemaAdapter,
} from '../../catalog/legacy_schema_adapter.js';
import type {ValidationIssue, ValidationOutcome} from '../../catalog/model/model_validator.js';
import {
  componentDefinitionToZod,
  functionDefinitionToZod,
  rawJsonSchemaToZod,
  surfacePropertiesToZod,
} from './model_to_zod.js';
import {
  getDeclaredZodKeys,
  hasCustomZodEffects,
  zodComponentToDefinitionWithTypes,
  zodDefModelToTypeDef,
  zodFunctionToDefinitionWithTypes,
  zodThemeToSurfaceProperties,
  zodToComponentEnvelopeLayout,
  zodToTypeDef,
} from './zod_to_model.js';

const isZod = (value: unknown): value is z.ZodTypeAny =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as {safeParse?: unknown}).safeParse === 'function';

function validateWithZod(schema: unknown, value: unknown): ValidationOutcome {
  if (!isZod(schema)) return {success: true, data: value};
  const r = schema.safeParse(value);
  return r.success
    ? {success: true, data: r.data}
    : {success: false, issues: r.error.issues as ValidationIssue[]};
}

/** Zod-backed implementation of {@link LegacySchemaAdapter}. */
export const zodSchemaAdapter: LegacySchemaAdapter = Object.freeze<LegacySchemaAdapter>({
  isLegacySchema: isZod,
  validate: validateWithZod,
  hasCustomValidation: s => (isZod(s) ? hasCustomZodEffects(s) : false),
  toTypeDefinition: (s, opts) => zodToTypeDef(s as z.ZodTypeAny, opts),
  toComponentEnvelopeLayout: s => zodToComponentEnvelopeLayout(s as z.ZodTypeAny),
  themeSchemaToSurfaceProperties: s => zodThemeToSurfaceProperties(s as z.ZodTypeAny),
  getDeclaredKeys: s => getDeclaredZodKeys(s as z.ZodTypeAny),
  defModelToTypeDef: m => zodDefModelToTypeDef(m as z.ZodTypeAny),
  componentSchemaToDefinitionWithTypes: (n, s, m, o) =>
    zodComponentToDefinitionWithTypes(n, s as z.ZodTypeAny, m, o),
  functionSchemaToDefinitionWithTypes: (n, r, s, m) =>
    zodFunctionToDefinitionWithTypes(n, r, s as z.ZodTypeAny, m),
  componentDefinitionToLegacySchema: componentDefinitionToZod,
  functionDefinitionToLegacySchema: functionDefinitionToZod,
  surfacePropertiesToLegacySchema: surfacePropertiesToZod,
  rawJsonSchemaToLegacySchema: rawJsonSchemaToZod,
});

/** Registers {@link zodSchemaAdapter} as the active {@link LegacySchemaAdapter}. */
export function registerZodSchemaAdapter(): void {
  registerLegacySchemaAdapter(zodSchemaAdapter);
}
