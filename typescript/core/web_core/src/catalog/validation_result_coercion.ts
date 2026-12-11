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

import {getLegacySchemaAdapter} from './legacy_schema_adapter.js';
import {isPlainRecord} from './model/format_validators.js';
import {
  coerceModelDynamicBoolean,
  coerceModelTypeDynamicBooleans,
} from './model/model_validator.js';

/** The validity a v1.0 `ValidationResult` object carries, or `undefined`. */
export const validityOf = (value: unknown): boolean | undefined =>
  isPlainRecord(value) && typeof value['valid'] === 'boolean' ? value['valid'] : undefined;

/** Coerces a resolved `DynamicBoolean` value to a boolean. */
export const coerceDynamicBoolean = (value: unknown): boolean => coerceModelDynamicBoolean(value);

/** Whether `schema` is the common `DynamicBoolean` type, possibly wrapped. */
export function isDynamicBooleanSchema(schema: unknown): boolean {
  const adapter = getLegacySchemaAdapter();
  if (!schema || !adapter?.isLegacySchema(schema)) return false;
  const {type} = adapter.toTypeDefinition(schema);
  return type.type === 'boolean' && type.dynamic === true;
}

/** Coerces every value in `value` that `schema` types as `DynamicBoolean` to a boolean. */
export function coerceDynamicBooleans(schema: unknown, value: unknown): unknown {
  const adapter = getLegacySchemaAdapter();
  if (!schema || !adapter?.isLegacySchema(schema)) return value;
  const {type, types} = adapter.toTypeDefinition(schema);
  return coerceModelTypeDynamicBooleans(type, value, types);
}

/** Coerces every `DynamicBoolean` position in `value` according to `schema`. */
export const coerceValidationResults = (schema: unknown, value: unknown): unknown =>
  coerceDynamicBooleans(schema, value);
