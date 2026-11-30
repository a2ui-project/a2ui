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
  type LegacyChildRefOptions,
  type LegacySchemaAdapter,
} from '../../catalog/legacy_schema_adapter.js';
import type {ValidationIssue, ValidationOutcome} from '../../catalog/model/model_validator.js';
import {isZodSchema} from '../../catalog/schema_loader.js';
import {
  hasCustomZodEffects,
  zodComponentToDefinition,
  zodFunctionToDefinition,
  zodThemeToSurfaceProperties,
  zodToComponentEnvelopeLayout,
  zodToTypeDef,
} from './zod_to_model.js';

/**
 * Zod implementation of {@link LegacySchemaAdapter}, isolating all runtime
 * Zod compatibility behind the single direct `zod_to_model` spoke.
 */
export const zodSchemaAdapter: LegacySchemaAdapter = {
  isLegacySchema(value: unknown): boolean {
    return isZodSchema(value);
  },

  validate(schema: unknown, value: unknown): ValidationOutcome {
    const res = (schema as z.ZodTypeAny).safeParse(value);
    if (res.success) {
      return {success: true, data: res.data};
    }
    return {
      success: false,
      issues: res.error.issues as unknown as readonly ValidationIssue[],
    };
  },

  hasCustomValidation(schema: unknown): boolean {
    return hasCustomZodEffects(schema as z.ZodTypeAny);
  },

  toTypeDefinition(schema: unknown, options?: LegacyChildRefOptions) {
    return zodToTypeDef(schema as z.ZodTypeAny, options);
  },

  toComponentEnvelopeLayout(schema: unknown) {
    return zodToComponentEnvelopeLayout(schema as z.ZodTypeAny);
  },

  componentSchemaToDefinition(name, schema, meta, options) {
    return zodComponentToDefinition(name, schema as z.ZodTypeAny, meta, options);
  },

  functionSchemaToDefinition(name, returnType, schema, meta) {
    return zodFunctionToDefinition(name, returnType, schema as z.ZodTypeAny, meta);
  },

  themeSchemaToSurfaceProperties(schema) {
    return zodThemeToSurfaceProperties(schema as z.ZodTypeAny);
  },
};

let registered = false;

/**
 * Registers the Zod {@link LegacySchemaAdapter} with core (idempotent).
 */
export function registerZodSchemaAdapter(): void {
  if (registered) return;
  registered = true;
  registerLegacySchemaAdapter(zodSchemaAdapter);
}
