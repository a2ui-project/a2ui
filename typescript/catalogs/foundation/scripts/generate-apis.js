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

/**
 * Copies the canonical Foundation catalog schema from `catalogs/foundation/v1/`
 * into `src/v1/catalog.json` and generates `src/v1/generated_apis.ts` with typed
 * `<Name>ComponentApi` and `<Name>FunctionApi` constants derived via
 * `Catalog.fromJson(...)`.
 */

import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

function toExportName(rawName, suffix) {
  const pascal = rawName.charAt(0).toUpperCase() + rawName.slice(1);
  const symbol = `${pascal}${suffix}`;
  if (!/^[A-Z][A-Za-z0-9]*$/.test(symbol)) {
    throw new Error(
      `Invalid generated export identifier "${symbol}" for catalog entry "${rawName}".`,
    );
  }
  return symbol;
}

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogSrc = resolve(pkgRoot, '../../../catalogs/foundation/v1/catalog.json');
const catalogDest = resolve(pkgRoot, 'src/v1/catalog.json');
mkdirSync(dirname(catalogDest), {recursive: true});
copyFileSync(catalogSrc, catalogDest);

const catalogRaw = readFileSync(catalogSrc, 'utf8');
const catalogParsed = JSON.parse(catalogRaw);
const catalogTitle =
  typeof catalogParsed.title === 'string' && catalogParsed.title.trim()
    ? catalogParsed.title.trim().replaceAll('*/', '*\\/')
    : 'A2UI Foundation Catalog';

const SCHEMA_MAP_KEYS = new Set(['properties', 'components', 'functions', '$defs', 'definitions']);

function stripSchemaProse(node, parentKey, isRoot = true) {
  if (Array.isArray(node)) {
    return node.map(item => stripSchemaProse(item, undefined, false));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const isIdentifierMap = parentKey !== undefined && SCHEMA_MAP_KEYS.has(parentKey);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (
      !isIdentifierMap &&
      (k === 'examples' || (!isRoot && (k === 'description' || k === 'title')))
    ) {
      continue;
    }
    out[k] = stripSchemaProse(v, isIdentifierMap ? undefined : k, false);
  }
  return out;
}

const runtimeCatalogJson = stripSchemaProse(catalogParsed);

function extractSummary(entry, fallback) {
  let raw = typeof entry?.description === 'string' ? entry.description : undefined;
  if (!raw && Array.isArray(entry?.allOf)) {
    for (const branch of entry.allOf) {
      if (typeof branch?.description === 'string' && branch.description.trim()) {
        raw = branch.description;
        break;
      }
    }
  }
  const firstPara = (raw ?? fallback).split(/\n\n/)[0].replace(/\s+/g, ' ').trim();
  const safe = firstPara.replaceAll('*/', '*\\/');
  return /[.!?]$/.test(safe) ? safe : `${safe}.`;
}

const componentNames = Object.keys(catalogParsed.components ?? {}).sort();
const functionNames = Object.keys(catalogParsed.functions ?? {}).sort();

const seenSymbols = new Set();
const componentExports = componentNames.map(name => {
  const symbol = toExportName(name, 'ComponentApi');
  if (seenSymbols.has(symbol)) {
    throw new Error(`Duplicate generated export symbol "${symbol}" in catalog.json.`);
  }
  seenSymbols.add(symbol);
  const summary = extractSummary(
    catalogParsed.components[name],
    `Foundation \`${name}\` component`,
  );
  return `/** Component API for \`${name}\`: ${summary} */\nexport const ${symbol}: ComponentApi = /*#__PURE__*/ requireComponentApi(${JSON.stringify(name)});`;
});

const functionExports = functionNames.map(name => {
  const symbol = toExportName(name, 'FunctionApi');
  if (seenSymbols.has(symbol)) {
    throw new Error(`Duplicate generated export symbol "${symbol}" in catalog.json.`);
  }
  seenSymbols.add(symbol);
  const summary = extractSummary(catalogParsed.functions[name], `Foundation \`${name}\` function`);
  return `/** Function API for \`${name}\`: ${summary} */\nexport const ${symbol}: FunctionApi = /*#__PURE__*/ requireFunctionApi(${JSON.stringify(name)});`;
});

const componentNameUnion = componentNames.map(n => JSON.stringify(n)).join(' | ') || 'never';
const functionNameUnion = functionNames.map(n => JSON.stringify(n)).join(' | ') || 'never';

const generatedApisPath = resolve(pkgRoot, 'src/v1/generated_apis.ts');
const generatedApisContent = `/*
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

// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Generated by scripts/generate-apis.js from catalogs/foundation/v1/catalog.json

import {
  Catalog,
  type CatalogApi,
  type ComponentApi,
  type FunctionApi,
} from '@a2ui/web_core/catalog';

/** Runtime catalog schema derived from \`catalogs/foundation/v1/catalog.json\` with prose stripped. */
const FOUNDATION_V1_CATALOG_JSON: Readonly<Record<string, unknown>> = ${JSON.stringify(runtimeCatalogJson)};

/**
 * Schema-only Foundation v1 catalog derived from \`catalogs/foundation/v1/catalog.json\`.
 */
export const FOUNDATION_V1_SCHEMA_CATALOG: CatalogApi = /*#__PURE__*/ Catalog.fromJson(
  FOUNDATION_V1_CATALOG_JSON as Record<string, unknown>,
);

/** Catalog ID of the ${catalogTitle}. */
export const FOUNDATION_V1_CATALOG_ID: string = FOUNDATION_V1_SCHEMA_CATALOG.id;

/** Union of all canonical component names declared in Foundation Catalog v1. */
export type FoundationComponentName = ${componentNameUnion};

/** Union of all canonical function names declared in Foundation Catalog v1. */
export type FoundationFunctionName = ${functionNameUnion};

function requireComponentApi(name: FoundationComponentName): ComponentApi {
  const api = FOUNDATION_V1_SCHEMA_CATALOG.components.get(name);
  if (!api) {
    throw new Error(\`Foundation v1 catalog schema is missing component "\${name}".\`);
  }
  return api;
}

function requireFunctionApi(name: FoundationFunctionName): FunctionApi {
  const api = FOUNDATION_V1_SCHEMA_CATALOG.functions.get(name);
  if (!api) {
    throw new Error(\`Foundation v1 catalog schema is missing function "\${name}".\`);
  }
  return api;
}

${componentExports.join('\n')}

${functionExports.join('\n')}
`;
writeFileSync(generatedApisPath, generatedApisContent, 'utf8');
