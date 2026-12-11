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

import {canonicalJsonKey} from '../common/canonical_json.js';
import {validateMetadata} from '../common/metadata.js';
import {isAtLeastVersion} from '../common/semver.js';
import {assertUax31Identifier} from '../common/uax31.js';
import {A2uiCatalogError} from '../errors.js';
import {AT_COMPONENT_MIXIN_KEYS} from './component_envelope.js';
import {JsonComponentApi, JsonFunctionApi} from './json_entries.js';
import {getLegacySchemaAdapter} from './legacy_schema_adapter.js';
import type {
  CatalogMetadata,
  DataTypeDefinition,
  SurfacePropertiesDefinition,
} from './model/catalog_model.js';
import {isPlainRecord} from './model/format_validators.js';
import {
  cloneJson,
  deepFreeze,
  extractFunctionArgsRaw,
  isShorthandParameterMap,
  jsonSchemaToModel,
  resolveJsonPointer,
} from './model/json_schema_codec.js';
import {buildComponentUnion, buildFunctionUnion} from './schema_serializer.js';
import type {CatalogDocumentOptions, CatalogOptions, ComponentApi, FunctionApi} from './types.js';

export {isShorthandParameterMap};

/** Parsed catalog document: ID, version, entries, and document-level round-trip metadata. */
export interface ParsedCatalogSchema extends CatalogDocumentOptions {
  id: string;
  protocolVersion: string;
  components: ComponentApi[];
  functions: FunctionApi[];
  themeSchema?: CatalogOptions['themeSchema'];
  types?: Readonly<Record<string, DataTypeDefinition>>;
  surfaceProperties?: SurfacePropertiesDefinition;
}

/** Protocol version assumed for a catalog schema that does not declare one. */
export const DEFAULT_PROTOCOL_VERSION = '0.9';

type LegacyZod = NonNullable<ComponentApi['schema']>;
type Obj = Record<string, unknown>;

function requireAdapter() {
  const adapter = getLegacySchemaAdapter();
  if (!adapter) {
    throw new A2uiCatalogError(
      'Deriving a legacy Zod schema requires `@a2ui/web_core/zod` to be registered.',
    );
  }
  return adapter;
}

/** Structural check for Zod schemas without importing `zod`. */
export const isZodSchema = (v: unknown): v is LegacyZod =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as {safeParse?: unknown}).safeParse === 'function';

/** Collects every object property key a legacy Zod schema declares. */
export const getDeclaredSchemaKeys = (schema: LegacyZod): Set<string> =>
  getLegacySchemaAdapter()?.getDeclaredKeys(schema) ?? new Set();

/** Converts a function argument JSON Schema into a runtime Zod schema via the active adapter. */
export const convertFunctionArgsJsonSchemaToZod = (rawSchema: Obj, rootDoc?: Obj): LegacyZod =>
  requireAdapter().rawJsonSchemaToLegacySchema(rawSchema, rootDoc, {
    defaultClosed: true,
  }) as LegacyZod;

/** Extracts declared parameter names from a function's argument schema (including combinators & `$ref`). */
export function functionParameterNames(schema: unknown, rootDoc?: Obj): string[] {
  if (!isPlainRecord(schema)) return [];
  const names: string[] = [];
  const visited = new Set<string>();
  const walk = (node: unknown): void => {
    if (!isPlainRecord(node)) return;
    const ref = node['$ref'];
    if (typeof ref === 'string' && rootDoc && ref.startsWith('#/') && !visited.has(ref)) {
      visited.add(ref);
      walk(resolveJsonPointer(rootDoc, ref));
    }
    if (isPlainRecord(node['properties'])) names.push(...Object.keys(node['properties']));
    for (const c of [node['allOf'], node['anyOf'], node['oneOf']])
      if (Array.isArray(c)) c.forEach(walk);
  };
  if (['properties', 'allOf', 'anyOf', 'oneOf', '$ref'].some(k => schema[k] !== undefined)) {
    walk(schema);
    return names;
  }
  return isShorthandParameterMap(schema) ? Object.keys(schema) : [];
}

function extractPermittedNames(oneOf: unknown, prefix: string): Set<string> | undefined {
  if (!Array.isArray(oneOf)) return undefined;
  const out = new Set<string>();
  for (const item of oneOf) {
    const ref = isPlainRecord(item) ? item['$ref'] : undefined;
    if (typeof ref === 'string' && ref.startsWith(prefix))
      out.add(ref.slice(prefix.length).replace(/~([01])/g, (_, p1) => (p1 === '1' ? '/' : '~')));
  }
  return out;
}

function assertSupportedV10Refs(node: unknown, ptr: string): void {
  if (Array.isArray(node))
    return void node.forEach((x, i) => assertSupportedV10Refs(x, `${ptr}/${i}`));
  if (!isPlainRecord(node)) return;
  for (const [k, v] of Object.entries(node)) {
    const childPtr = `${ptr}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`;
    if (k === '$ref' && typeof v === 'string' && !v.startsWith('#')) {
      const docPart = v.includes('#') ? v.slice(0, v.indexOf('#')) : v;
      if (docPart !== 'catalog.json' && docPart.split('/').pop() !== 'common_types.json') {
        throw new A2uiCatalogError(
          `Unsupported external $ref '${v}' at ${childPtr}: a v1.0 catalog may only reference its own components and functions (#/...) or common_types.json.`,
        );
      }
    }
    assertSupportedV10Refs(v, childPtr);
  }
}

const DOC_STRUCT_FIELDS = new Set(['protocolVersion', 'catalogId', 'components']);

function readDocumentFields(
  doc: Readonly<Obj>,
  comps: readonly ComponentApi[],
  fns: readonly FunctionApi[],
): CatalogDocumentOptions {
  const fields: CatalogDocumentOptions = {};
  const ext: Obj = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === '$schema' && typeof value === 'string') fields.schemaUri = value;
    else if (key === '$id' && typeof value === 'string') fields.schemaId = value;
    else if (key === 'title' && typeof value === 'string') fields.title = value;
    else if (key === 'description' && typeof value === 'string') fields.description = value;
    else if (key === 'instructions' && typeof value === 'string') fields.instructions = value;
    else if (key === 'protocolVersion' && typeof value === 'string')
      fields.declaredProtocolVersion = value;
    else if (key === 'metadata' && isPlainRecord(value)) fields.metadata = value as CatalogMetadata;
    else if (key === 'functions' && (Array.isArray(value) || isPlainRecord(value)))
      fields.functionsLayout = Array.isArray(value) ? 'list' : 'map';
    else if (key === '$defs' && isPlainRecord(value)) {
      const anyComp =
        canonicalJsonKey(value['anyComponent']) ===
        canonicalJsonKey(buildComponentUnion(comps.map(c => c.name)));
      const anyFn =
        canonicalJsonKey(value['anyFunction']) ===
        canonicalJsonKey(buildFunctionUnion(fns.map(f => f.name)));
      fields.unions = {anyComponent: anyComp, anyFunction: anyFn};
      const defs: Obj = {};
      for (const [n, d] of Object.entries(value)) {
        if (!((n === 'anyComponent' && anyComp) || (n === 'anyFunction' && anyFn))) defs[n] = d;
      }
      fields.defs = Object.freeze(defs);
    } else if (!DOC_STRUCT_FIELDS.has(key) || (key === 'components' && !isPlainRecord(value)))
      ext[key] = value;
  }
  fields.declaredProtocolVersion ??= null;
  fields.declaresCatalogId = typeof doc['catalogId'] === 'string';
  fields.declaresComponents = isPlainRecord(doc['components']);
  fields.unions ??= {anyComponent: false, anyFunction: false};
  if (Object.keys(ext).length) fields.extensionFields = Object.freeze(ext);
  return fields;
}

/** Parses a raw A2UI JSON Schema catalog document into its canonical model and lazy entries. */
export function parseCatalogSchema(
  inputSchema: Obj,
  protocolVersion?: string,
  catalogIdOverride?: string,
): ParsedCatalogSchema {
  const catalogSchema = cloneJson(inputSchema);
  const catalogId =
    catalogIdOverride ?? catalogSchema['catalogId'] ?? catalogSchema['$id'] ?? catalogSchema['id'];
  if (!catalogId || typeof catalogId !== 'string') {
    throw new Error("Catalog ID must be specified via catalog metadata ('catalogId' or '$id').");
  }
  const resolvedVersion =
    protocolVersion ??
    (catalogSchema['protocolVersion'] as string | undefined) ??
    DEFAULT_PROTOCOL_VERSION;
  const atLeastV10 = isAtLeastVersion(resolvedVersion, '1.0');
  if (atLeastV10) assertSupportedV10Refs(catalogSchema, '');

  const defs = isPlainRecord(catalogSchema['$defs']) ? catalogSchema['$defs'] : undefined;
  const oneOfFor = (k: string) => (isPlainRecord(defs?.[k]) ? defs[k]['oneOf'] : undefined);
  const permittedComps = extractPermittedNames(oneOfFor('anyComponent'), '#/components/');
  const permittedFns = extractPermittedNames(oneOfFor('anyFunction'), '#/functions/');
  const model = jsonSchemaToModel(catalogSchema, {catalogId, protocolVersion: resolvedVersion});
  const compDefByName = new Map((model.components ?? []).map(c => [c.name, c]));
  const fnDefByName = new Map((model.functions ?? []).map(f => [f.name, f]));
  const schemaOpts = {protocolVersion: resolvedVersion, rootDoc: catalogSchema};

  const components: ComponentApi[] = [];
  const rawComps = isPlainRecord(catalogSchema['components']) ? catalogSchema['components'] : {};
  for (const [name, rawVal] of Object.entries(rawComps)) {
    const rawComp = isPlainRecord(rawVal) ? rawVal : {};
    if (atLeastV10) {
      assertUax31Identifier(name, `component identifier: '${name}'`);
      if (isPlainRecord(rawComp['properties'])) {
        for (const p of Object.keys(rawComp['properties'])) {
          // A flattened validation schema declares the envelope mixins as
          // properties under their wire names, which are not UAX #31
          // identifiers.
          if (AT_COMPONENT_MIXIN_KEYS.has(p)) continue;
          assertUax31Identifier(p, `property identifier: '${p}' in component '${name}'`);
        }
      }
      if (rawComp['metadata'] !== undefined) {
        try {
          validateMetadata(rawComp['metadata']);
        } catch (err) {
          throw new A2uiCatalogError(err instanceof Error ? err.message : String(err));
        }
      }
    }
    if (permittedComps && !permittedComps.has(name)) continue;
    const compDef = compDefByName.get(name);
    const buildComp = (def: Obj) => {
      const a = requireAdapter();
      return (
        compDef
          ? a.componentDefinitionToLegacySchema(compDef, model.types, schemaOpts)
          : a.rawJsonSchemaToLegacySchema(def, catalogSchema, {
              protocolVersion: resolvedVersion,
              defaultClosed: true,
            })
      ) as LegacyZod;
    };
    components.push(new JsonComponentApi(name, rawComp, buildComp, compDef));
  }

  const functions: FunctionApi[] = [];
  const rawFns = catalogSchema['functions'];
  const fnPairs: Array<[string, Obj, boolean]> = Array.isArray(rawFns)
    ? rawFns
        .filter((f): f is Obj => isPlainRecord(f) && typeof f['name'] === 'string')
        .map(f => [f['name'] as string, f, true])
    : isPlainRecord(rawFns)
      ? Object.entries(rawFns).map(([n, d]) => [n, isPlainRecord(d) ? d : {}, false])
      : [];

  for (const [name, rawFn, isList] of fnPairs) {
    const argsOf = (d: Obj) =>
      isList
        ? isPlainRecord(d['parameters'])
          ? d['parameters']
          : undefined
        : extractFunctionArgsRaw(d);
    if (atLeastV10) {
      assertUax31Identifier(name, `function identifier: '${name}'`);
      for (const a of functionParameterNames(argsOf(rawFn), catalogSchema))
        assertUax31Identifier(a, `argument identifier: '${a}' in function '${name}'`);
    }
    if (!isList && !isPlainRecord((rawFns as Obj)[name])) continue;
    const fnDef = fnDefByName.get(name);
    const buildFn = (def: Obj) => {
      const a = requireAdapter();
      if (fnDef)
        return a.functionDefinitionToLegacySchema(fnDef, model.types, schemaOpts) as LegacyZod;
      const args = argsOf(def);
      return (
        args
          ? convertFunctionArgsJsonSchemaToZod(args, catalogSchema)
          : a.rawJsonSchemaToLegacySchema(
              {'type': 'object', 'additionalProperties': true},
              catalogSchema,
              {defaultClosed: false},
            )
      ) as LegacyZod;
    };
    const entry = new JsonFunctionApi(name, rawFn, buildFn, fnDef);
    if (
      atLeastV10 &&
      entry.requiresUserActivation &&
      entry.allowedCallers &&
      entry.allowedCallers !== 'rendererOnly'
    ) {
      throw new A2uiCatalogError(
        `Function '${entry.name}' declares requiresUserActivation=true with allowedCallers='${entry.allowedCallers}'; requiresUserActivation=true requires allowedCallers='rendererOnly'.`,
      );
    }
    if (permittedFns && !permittedFns.has(name)) continue;
    functions.push(entry);
  }

  const adapter = getLegacySchemaAdapter();
  const themeSchema =
    model.surfaceProperties && adapter
      ? (adapter.surfacePropertiesToLegacySchema(
          model.surfaceProperties,
          model.types,
          schemaOpts,
        ) as CatalogOptions['themeSchema'])
      : undefined;

  deepFreeze(catalogSchema);
  return {
    id: catalogId,
    protocolVersion: resolvedVersion,
    components,
    functions,
    themeSchema,
    types: model.types,
    surfaceProperties: model.surfaceProperties,
    ...readDocumentFields(catalogSchema, components, functions),
  };
}
