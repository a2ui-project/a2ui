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
import {
  extractTypeRefFields,
  type ModelRefFields,
  type ModelRefKind,
} from '../catalog/model/model_semantics.js';

/** Options for configuring child reference analysis. */
export interface ChildRefAnalysisOptions {
  /** Set of definition names recognized as single child references. */
  childRefNames: ReadonlySet<string>;
  /** Set of definition names recognized as child list references. */
  childListRefNames: ReadonlySet<string>;
  /** Optional set of string property names recognized as single child references (e.g. v0.8). */
  childPropertyNames?: ReadonlySet<string>;
}

/** Extracts the target definition name from a JSON Schema `$ref` pointer or URI. */
export function extractRefDefName(ref: string): string {
  if (!ref) return '';
  const hashIdx = ref.lastIndexOf('#');
  const target = hashIdx !== -1 ? ref.slice(hashIdx + 1) : ref;
  const segments = target.split('/').filter(Boolean);
  return segments.pop() ?? '';
}

/** Describes how a component schema property references child components. */
export type RefKind = ModelRefKind;

/** Child-referencing properties of a component schema, keyed by property name. */
export type RefFields = ModelRefFields;

const EMPTY_REF_FIELDS: RefFields = new Map();
const DEFAULT_LENIENT_OPTIONS: LegacyChildRefOptions = {lenientIntersection: true};
const lenientOptsCache = new WeakMap<ChildRefAnalysisOptions, LegacyChildRefOptions>();
const refFieldsCache = new WeakMap<object, WeakMap<object, RefFields>>();

function toLenientOptions(options?: ChildRefAnalysisOptions): LegacyChildRefOptions {
  if (!options) return DEFAULT_LENIENT_OPTIONS;
  let cached = lenientOptsCache.get(options);
  if (!cached) {
    cached = {...options, lenientIntersection: true};
    lenientOptsCache.set(options, cached);
  }
  return cached;
}

/**
 * Extracts child-component reference fields from a legacy schema by routing
 * through {@link LegacySchemaAdapter} into `extractTypeRefFields`.
 */
export function extractRefFields(schema: unknown, options?: ChildRefAnalysisOptions): RefFields {
  if (!schema || typeof schema !== 'object') return EMPTY_REF_FIELDS;
  const adapter = getLegacySchemaAdapter();
  if (!adapter?.isLegacySchema(schema)) return EMPTY_REF_FIELDS;
  const opts = toLenientOptions(options);
  let cache = refFieldsCache.get(opts);
  if (cache) {
    const cached = cache.get(schema);
    if (cached) return cached;
  } else {
    cache = new WeakMap<object, RefFields>();
    refFieldsCache.set(opts, cache);
  }
  const converted = adapter.toTypeDefinition(schema, opts);
  const fields = extractTypeRefFields(converted.type, converted.types, {
    childPropertyNames: options?.childPropertyNames,
    openEmptyStub: converted.openEmptyStub,
  });
  const result = fields.size === 0 ? EMPTY_REF_FIELDS : fields;
  cache.set(schema, result);
  return result;
}
