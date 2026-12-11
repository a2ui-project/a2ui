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

import {
  getLegacySchemaAdapter,
  type LegacyChildRefOptions,
} from '../catalog/legacy_schema_adapter.js';
import {refFragmentName} from '../catalog/model/json_schema_codec.js';
import {
  extractTypeRefFields,
  type ModelRefFields,
  type ModelRefKind,
} from '../catalog/model/model_semantics.js';

/** Options for configuring child reference analysis. */
export interface ChildRefAnalysisOptions {
  childRefNames: ReadonlySet<string>;
  childListRefNames: ReadonlySet<string>;
  childPropertyNames?: ReadonlySet<string>;
}

/** Extracts the target definition name from a JSON Schema `$ref` pointer or URI. */
export const extractRefDefName = (ref: string): string => refFragmentName(ref);

/** Describes how a component schema property references child components. */
export type RefKind = ModelRefKind;

/** Child-referencing properties of a component schema, keyed by property name. */
export type RefFields = ModelRefFields;

const EMPTY_REF_FIELDS: RefFields = new Map();
const DEFAULT_LENIENT: LegacyChildRefOptions = {lenientIntersection: true};
const lenientCache = new WeakMap<ChildRefAnalysisOptions, LegacyChildRefOptions>();
const refFieldsCache = new WeakMap<object, WeakMap<object, RefFields>>();

function toLenient(options?: ChildRefAnalysisOptions): LegacyChildRefOptions {
  if (!options) return DEFAULT_LENIENT;
  let cached = lenientCache.get(options);
  if (!cached) {
    cached = {...options, lenientIntersection: true};
    lenientCache.set(options, cached);
  }
  return cached;
}

/** Extracts child-component reference fields from a legacy schema via {@link LegacySchemaAdapter}. */
export function extractRefFields(schema: unknown, options?: ChildRefAnalysisOptions): RefFields {
  if (!schema || typeof schema !== 'object') return EMPTY_REF_FIELDS;
  const adapter = getLegacySchemaAdapter();
  if (!adapter?.isLegacySchema(schema)) return EMPTY_REF_FIELDS;
  const opts = toLenient(options);
  let cache = refFieldsCache.get(opts);
  if (!cache) {
    cache = new WeakMap();
    refFieldsCache.set(opts, cache);
  }
  const hit = cache.get(schema);
  if (hit) return hit;
  const conv = adapter.toTypeDefinition(schema, opts);
  const fields = extractTypeRefFields(conv.type, conv.types, {
    childPropertyNames: options?.childPropertyNames,
    openEmptyStub: conv.openEmptyStub,
  });
  const res = fields.size === 0 ? EMPTY_REF_FIELDS : fields;
  cache.set(schema, res);
  return res;
}
