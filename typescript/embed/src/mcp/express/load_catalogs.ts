/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {InMemoryCatalogProvider, type CatalogApi} from '@a2ui/agent';

import type {CatalogSchemaFile} from '../../contract/index.js';

const AT_MIXIN_KEYS: ReadonlySet<string> = new Set([
  '@accessibility',
  '@catalogId',
  '@checks',
  '@metadata',
]);

/**
 * Normalizes a flattened `validationSchema` catalog entry from `a2ui-embed build` so
 * `Catalog.fromJson()` / `InMemoryCatalogProvider` loads it cleanly.
 *
 * `catalog.validationSchema` flattens protocol mixins such as `Checkable` into `@`-prefixed keys
 * inside component `properties`, which v1.0 UAX #31 property validation rejects (tracked in
 * https://github.com/a2ui-project/a2ui/issues/4555). Moving those standard mixin keys back to
 * `allOf` protocol `$ref`s preserves validation and Express prompt semantics losslessly.
 *
 * Kept internal to `@a2ui/embed/mcp/express` so it can be removed once #4555 is fixed.
 */
export function normalizeCatalogSchemaForAgent(
  rawSchema: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const copy = structuredClone(rawSchema) as Record<string, unknown>;
  const components = copy['components'];
  if (!isPlainRecord(components)) {
    return copy;
  }

  for (const componentDef of Object.values(components)) {
    if (!isPlainRecord(componentDef)) continue;
    const properties = componentDef['properties'];
    if (!isPlainRecord(properties)) continue;

    const mixinKeysFound = Object.keys(properties).filter(key => AT_MIXIN_KEYS.has(key));
    if (mixinKeysFound.length === 0) continue;

    for (const key of mixinKeysFound) {
      delete properties[key];
    }

    if (Array.isArray(componentDef['required'])) {
      componentDef['required'] = componentDef['required'].filter(
        item => typeof item !== 'string' || !AT_MIXIN_KEYS.has(item),
      );
    }

    const allOf = Array.isArray(componentDef['allOf']) ? [...componentDef['allOf']] : [];
    const hasRef = (needle: string): boolean =>
      allOf.some(
        item =>
          isPlainRecord(item) && typeof item['$ref'] === 'string' && item['$ref'].includes(needle),
      );

    if (mixinKeysFound.includes('@checks') && !hasRef('Checkable')) {
      allOf.push({$ref: 'common_types.json#/$defs/Checkable'});
    }
    if (
      (mixinKeysFound.includes('@accessibility') || mixinKeysFound.includes('@metadata')) &&
      !hasRef('ComponentCommon')
    ) {
      allOf.push({$ref: 'common_types.json#/$defs/ComponentCommon'});
    }

    if (allOf.length > 0) {
      componentDef['allOf'] = allOf;
    }
  }

  return copy;
}

/** Loads all catalogs from an `@a2ui/embed` catalog schema file for use with `@a2ui/agent`. */
export function loadCatalogsFromSchemaFile(catalogSchema: CatalogSchemaFile): CatalogApi[] {
  return Object.entries(catalogSchema.catalogs).map(([catalogId, rawSchema]) => {
    const normalized = normalizeCatalogSchemaForAgent(rawSchema);
    const protocolVersion =
      typeof normalized['protocolVersion'] === 'string' ? normalized['protocolVersion'] : '1.0';
    return new InMemoryCatalogProvider(normalized, protocolVersion, catalogId).load();
  });
}

/**
 * Resolves a requested subset of catalog IDs against `allCatalogs`.
 *
 * When `requestedIds` is omitted or empty, returns all catalogs in registration order.
 *
 * @throws {Error} If any requested catalog ID is unknown.
 */
export function selectCatalogs(
  allCatalogs: readonly CatalogApi[],
  requestedIds?: readonly string[],
): CatalogApi[] {
  if (!requestedIds || requestedIds.length === 0) {
    return [...allCatalogs];
  }

  const byId = new Map(allCatalogs.map(catalog => [catalog.id, catalog]));
  const selected: CatalogApi[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];

  for (const id of requestedIds) {
    const catalog = byId.get(id);
    if (!catalog) {
      unknown.push(id);
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      selected.push(catalog);
    }
  }

  if (unknown.length > 0) {
    const available = allCatalogs.map(c => `"${c.id}"`).join(', ');
    throw new Error(
      `Unknown catalog ID(s): ${unknown.map(id => `"${id}"`).join(', ')}. Available catalogs: ${available}.`,
    );
  }

  return selected;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
