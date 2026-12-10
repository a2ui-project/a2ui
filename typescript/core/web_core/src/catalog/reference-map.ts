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
  extractRefDefName,
  extractRefFields,
  type ChildRefAnalysisOptions,
} from '../resolution/ref-fields.js';
import {getLegacySchemaAdapter} from './legacy_schema_adapter.js';
import {jsonSchemaToTypeDef} from './model/json_schema_codec.js';
import {
  classifyTypeRefKind,
  extractDefinitionRefFields,
  extractTypeRefFields,
  refFieldsToChildRefs,
  type ModelComponentChildRefs,
  type ModelRefFields,
} from './model/model_semantics.js';
import type {
  Catalog,
  ComponentApi,
  ComponentApiLike,
  FunctionApi,
  FunctionApiLike,
} from './types.js';

export {extractRefDefName, type ChildRefAnalysisOptions};

/** Child reference properties for a single component type. */
export type ComponentChildRefs = ModelComponentChildRefs;
/** Map of component type names to child reference properties. */
export type ComponentRefMap = Record<string, ComponentChildRefs>;
/** Result of checking whether a schema represents a component child reference or child list. */
export interface ChildRefAnalysis {
  isChild: boolean;
  isChildList: boolean;
}

/** Inspects a legacy schema or raw JSON Schema node for single or list child references. */
export function analyzeChildRefSchema(
  schema: unknown,
  options: ChildRefAnalysisOptions,
): ChildRefAnalysis {
  if (!schema || typeof schema !== 'object') return {isChild: false, isChildList: false};
  const adapter = getLegacySchemaAdapter();
  const conv = adapter?.isLegacySchema(schema)
    ? adapter.toTypeDefinition(schema, options)
    : jsonSchemaToTypeDef(schema, {childRefOptions: options, defaultClosedObjects: true});
  const kind = classifyTypeRefKind(conv.type, conv.types, {
    childPropertyNames: options.childPropertyNames,
  });
  return {isChild: kind?.kind === 'single', isChildList: kind?.kind === 'list'};
}

/** Returns true if `schema` represents a single child reference. */
export const isChildSchema = (schema: unknown, options: ChildRefAnalysisOptions): boolean =>
  analyzeChildRefSchema(schema, options).isChild;

/** Returns true if `schema` represents a child list reference. */
export const isChildListSchema = (schema: unknown, options: ChildRefAnalysisOptions): boolean =>
  analyzeChildRefSchema(schema, options).isChildList;

/** Returns true if `schema` represents either a single child or child list reference. */
export const isChildOrChildListSchema = (
  schema: unknown,
  options: ChildRefAnalysisOptions,
): boolean => {
  const res = analyzeChildRefSchema(schema, options);
  return res.isChild || res.isChildList;
};

/** Builds a {@link ComponentRefMap} through the unified `CatalogModel` ref-extraction pipeline. */
export function buildComponentRefMap<
  T extends ComponentApiLike = ComponentApi,
  F extends FunctionApiLike = FunctionApi,
>(
  catalogOrComponents: Catalog<T, F> | ReadonlyArray<T> | ReadonlyMap<string, T>,
  options: ChildRefAnalysisOptions,
): ComponentRefMap {
  const refMap: ComponentRefMap = {};
  const maybeCat = catalogOrComponents as {
    components?: ReadonlyMap<string, T>;
    types?: Catalog<T, F>['types'];
  };
  const apis: ReadonlyArray<ComponentApiLike> =
    typeof maybeCat?.components?.values === 'function'
      ? [...maybeCat.components.values()]
      : Array.isArray(catalogOrComponents)
        ? catalogOrComponents
        : [...(catalogOrComponents as ReadonlyMap<string, T>).values()];
  const adapter = getLegacySchemaAdapter();
  const refOpts = {childPropertyNames: options.childPropertyNames};
  for (const api of apis) {
    let fields: ModelRefFields;
    if (api.definition)
      fields = extractDefinitionRefFields(api.definition, maybeCat?.types, refOpts);
    else if (api.schema && adapter?.isLegacySchema(api.schema))
      fields = extractRefFields(api.schema, options);
    else if (api.schema && typeof api.schema === 'object') {
      const conv = jsonSchemaToTypeDef(api.schema, {
        childRefOptions: options,
        defaultClosedObjects: true,
      });
      fields = extractTypeRefFields(conv.type, conv.types, refOpts);
    } else fields = new Map();
    refMap[api.name] = refFieldsToChildRefs(fields);
  }
  return refMap;
}
