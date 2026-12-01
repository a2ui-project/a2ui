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

/// <reference types="node" />

import {InMemoryCatalogProvider, type CatalogApi} from '@a2ui/agent';

import type {CatalogSchemaFile} from '../../contract/index.js';
import {loadCatalogSchemaFile} from './load_catalog_schema_file.js';

/**
 * Loads all catalogs from an `@a2ui/embed` catalog schema file (a file path, `file:` URL, or
 * parsed {@link CatalogSchemaFile}) for use with `@a2ui/agent`.
 */
export function loadCatalogsFromSchemaFile(
  catalogSchema: string | URL | CatalogSchemaFile,
): CatalogApi[] {
  const parsed = loadCatalogSchemaFile(catalogSchema);
  return Object.entries(parsed.catalogs).map(([catalogId, rawSchema]) => {
    const protocolVersion =
      typeof rawSchema['protocolVersion'] === 'string' ? rawSchema['protocolVersion'] : '1.0';
    return new InMemoryCatalogProvider(rawSchema, protocolVersion, catalogId).load();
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
