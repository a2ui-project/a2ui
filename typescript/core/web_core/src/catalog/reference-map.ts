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
  /** Whether the schema represents a single child ComponentId reference. */
  isChild: boolean;
  /** Whether the schema represents a list of child references or a dynamic child template (ChildList). */
  isChildList: boolean;
}

/**
 * Inspects a legacy schema or raw JSON Schema node to classify whether it represents
 * a single child reference or a child list reference.
 */
export function analyzeChildRefSchema(
  schema: unknown,
  options: ChildRefAnalysisOptions,
): ChildRefAnalysis {
  if (!schema || typeof schema !== 'object') return {isChild: false, isChildList: false};
  const adapter = getLegacySchemaAdapter();
  const converted = adapter?.isLegacySchema(schema)
    ? adapter.toTypeDefinition(schema, options)
    : jsonSchemaToTypeDef(schema, {childRefOptions: options, defaultClosedObjects: true});
  const kind = classifyTypeRefKind(converted.type, converted.types, {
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
export function isChildOrChildListSchema(
  schema: unknown,
  options: ChildRefAnalysisOptions,
): boolean {
  const res = analyzeChildRefSchema(schema, options);
  return res.isChild || res.isChildList;
}

/**
 * Builds a {@link ComponentRefMap} by inspecting canonical definitions, legacy schemas,
 * or raw JSON Schema objects through the unified `CatalogModel` ref-extraction pipeline.
 */
export function buildComponentRefMap<
  T extends ComponentApiLike = ComponentApi,
  F extends FunctionApiLike = FunctionApi,
>(
  catalogOrComponents: Catalog<T, F> | ReadonlyArray<T> | ReadonlyMap<string, T>,
  options: ChildRefAnalysisOptions,
): ComponentRefMap {
  const refMap: ComponentRefMap = {};
  const maybeCatalog = catalogOrComponents as {components?: ReadonlyMap<string, T>};
  const componentApis: ReadonlyArray<ComponentApiLike> =
    typeof maybeCatalog?.components?.values === 'function'
      ? Array.from(maybeCatalog.components.values())
      : Array.isArray(catalogOrComponents)
        ? catalogOrComponents
        : Array.from((catalogOrComponents as ReadonlyMap<string, T>).values());

  const catalogTypes = (catalogOrComponents as {types?: Catalog<T, F>['types']})?.types;
  const adapter = getLegacySchemaAdapter();
  for (const compApi of componentApis) {
    let fields: ModelRefFields;
    if (compApi.definition) {
      fields = extractDefinitionRefFields(compApi.definition, catalogTypes, {
        childPropertyNames: options.childPropertyNames,
      });
    } else if (compApi.schema && adapter?.isLegacySchema(compApi.schema)) {
      fields = extractRefFields(compApi.schema, options);
    } else if (compApi.schema && typeof compApi.schema === 'object') {
      const converted = jsonSchemaToTypeDef(compApi.schema, {
        childRefOptions: options,
        defaultClosedObjects: true,
      });
      fields = extractTypeRefFields(converted.type, converted.types, {
        childPropertyNames: options.childPropertyNames,
      });
    } else {
      fields = new Map();
    }
    refMap[compApi.name] = refFieldsToChildRefs(fields);
  }
  return refMap;
}
