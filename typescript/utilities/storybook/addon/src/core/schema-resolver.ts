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

/** Minimal JSON Schema node shape inspected when deriving Storybook controls. */
export interface CatalogJsonSchemaNode {
  $ref?: string;
  type?: string | readonly string[];
  const?: unknown;
  enum?: readonly unknown[];
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  properties?: Readonly<Record<string, CatalogJsonSchemaNode>>;
  required?: readonly string[];
  items?: CatalogJsonSchemaNode;
  allOf?: readonly CatalogJsonSchemaNode[];
  oneOf?: readonly CatalogJsonSchemaNode[];
  anyOf?: readonly CatalogJsonSchemaNode[];
  [key: string]: unknown;
}

/** Minimal A2UI v1.0 `catalog.json` document shape. */
export interface A2uiCatalogSchema {
  catalogId?: string;
  protocolVersion?: string;
  title?: string;
  description?: string;
  components?: Readonly<Record<string, CatalogJsonSchemaNode>>;
  functions?: Readonly<Record<string, CatalogJsonSchemaNode>>;
  $defs?: Readonly<Record<string, CatalogJsonSchemaNode>>;
  [key: string]: unknown;
}

/** Flattened properties and required field set for a component schema. */
export interface MergedObjectSchema {
  properties: Record<string, CatalogJsonSchemaNode>;
  required: Set<string>;
}

const LOCAL_DEF_PREFIX = '#/$defs/';
const COMMON_TYPES_REF_PATTERN = /(?:^|\/)common_types\.json#\/\$defs\/([^/]+)$/;

/** Common-type references representing structural component-graph links rather than scalar props. */
export const STRUCTURAL_COMMON_DEFS: ReadonlySet<string> = new Set([
  'Child',
  'ChildList',
  'ComponentId',
]);

/** Returns the primary JSON Schema type for a node, resolving nullable or union type arrays. */
export function primarySchemaType(schema: CatalogJsonSchemaNode): string | undefined {
  if (typeof schema.type === 'string') {
    return schema.type;
  }
  if (Array.isArray(schema.type)) {
    if (schema.type.includes('object') || schema.type.includes('array')) {
      return 'object';
    }
    return schema.type.find(t => t !== 'null') ?? schema.type[0];
  }
  return undefined;
}

/** Extracts the definition name from a `common_types.json#/$defs/<Name>` ref. */
export function extractCommonTypesDefName(ref: string | undefined): string | undefined {
  if (!ref) {
    return undefined;
  }
  const match = COMMON_TYPES_REF_PATTERN.exec(ref);
  return match?.[1];
}

/** Extracts the definition name from a local `#/$defs/<Name>` ref. */
export function extractLocalDefName(ref: string | undefined): string | undefined {
  if (!ref || !ref.startsWith(LOCAL_DEF_PREFIX)) {
    return undefined;
  }
  return ref.slice(LOCAL_DEF_PREFIX.length);
}

/**
 * Resolves a local `#/$defs/<Name>` reference against a catalog's `$defs` map,
 * preserving Draft 2020-12 sibling keywords (such as `description` and `default`).
 */
export function resolveLocalRef(
  schema: CatalogJsonSchemaNode,
  defs: Readonly<Record<string, CatalogJsonSchemaNode>> | undefined,
  visited: ReadonlySet<string> = new Set(),
): CatalogJsonSchemaNode {
  const defName = extractLocalDefName(schema.$ref);
  if (!defName || !defs || visited.has(defName)) {
    return schema;
  }
  const target = defs[defName];
  if (!target) {
    return schema;
  }
  const nextVisited = new Set(visited);
  nextVisited.add(defName);
  const resolvedTarget = resolveLocalRef(target, defs, nextVisited);

  // Preserve Draft 2020-12 sibling annotations on the referencing node.
  const merged: CatalogJsonSchemaNode = {
    ...resolvedTarget,
    ...schema,
  };
  delete merged.$ref;
  if (schema.description === undefined && resolvedTarget.description !== undefined) {
    merged.description = resolvedTarget.description;
  }
  if (schema.default === undefined && resolvedTarget.default !== undefined) {
    merged.default = resolvedTarget.default;
  }
  return merged;
}

/**
 * Collects and merges `properties` and `required` across a schema node and all
 * of its `allOf` branches (resolving local `#/$defs/*` and known `Checkable` mixin).
 */
export function collectComponentProperties(
  schema: CatalogJsonSchemaNode,
  defs: Readonly<Record<string, CatalogJsonSchemaNode>> | undefined,
  visited: ReadonlySet<string> = new Set(),
): MergedObjectSchema {
  const properties: Record<string, CatalogJsonSchemaNode> = {};
  const required = new Set<string>();

  const visit = (node: CatalogJsonSchemaNode, seen: ReadonlySet<string>): void => {
    const commonDef = extractCommonTypesDefName(node.$ref);
    if (commonDef === 'Checkable') {
      properties['@checks'] = {
        type: 'array',
        description: 'Validation rules evaluated against the component value.',
      };
      return;
    }

    const defName = extractLocalDefName(node.$ref);
    const resolved = defName && !seen.has(defName) ? resolveLocalRef(node, defs, seen) : node;
    const nextSeen = defName ? new Set([...seen, defName]) : seen;

    if (Array.isArray(resolved.allOf)) {
      for (const branch of resolved.allOf) {
        visit(branch, nextSeen);
      }
    }
    if (resolved.properties) {
      for (const [key, propSchema] of Object.entries(resolved.properties)) {
        properties[key] = propSchema;
      }
    }
    if (Array.isArray(resolved.required)) {
      for (const reqKey of resolved.required) {
        required.add(reqKey);
      }
    }
  };

  visit(schema, visited);
  return {properties, required};
}

/**
 * Recursively extracts string enum values from a schema node,
 * including `oneOf`/`anyOf` unions that combine an enum `$def` with custom objects
 * or data bindings (e.g. `ColorValue`, `DynamicIconValue`, `Basic.Icon.name`).
 */
export function extractEnumValues(
  schema: CatalogJsonSchemaNode,
  defs: Readonly<Record<string, CatalogJsonSchemaNode>> | undefined,
  visited: ReadonlySet<string> = new Set(),
): readonly string[] | undefined {
  const defName = extractLocalDefName(schema.$ref);
  if (defName && visited.has(defName)) {
    return undefined;
  }
  const nextVisited = defName ? new Set([...visited, defName]) : visited;
  const resolved = defName ? resolveLocalRef(schema, defs, visited) : schema;

  if (Array.isArray(resolved.enum)) {
    const values = resolved.enum.filter((v): v is string => typeof v === 'string');
    if (values.length > 0) {
      return values;
    }
  }

  const branches = [...(resolved.oneOf ?? []), ...(resolved.anyOf ?? [])];
  for (const branch of branches) {
    if (extractCommonTypesDefName(branch.$ref)) {
      continue;
    }
    const nested = extractEnumValues(branch, defs, nextVisited);
    if (nested && nested.length > 0) {
      return nested;
    }
  }

  return undefined;
}

/**
 * Finds the first `common_types.json#/$defs/<Name>` reference directly on a node
 * or inside its `allOf` / local `$ref` chain.
 */
export function resolveCommonTypesRef(
  schema: CatalogJsonSchemaNode,
  defs: Readonly<Record<string, CatalogJsonSchemaNode>> | undefined,
  visited: ReadonlySet<string> = new Set(),
): string | undefined {
  const direct = extractCommonTypesDefName(schema.$ref);
  if (direct) {
    return direct;
  }

  const defName = extractLocalDefName(schema.$ref);
  if (defName) {
    if (visited.has(defName)) {
      return undefined;
    }
    const target = defs?.[defName];
    if (target) {
      const nextVisited = new Set(visited);
      nextVisited.add(defName);
      return resolveCommonTypesRef(target, defs, nextVisited);
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      const found = resolveCommonTypesRef(branch, defs, visited);
      if (found) {
        return found;
      }
    }
  }

  return undefined;
}
