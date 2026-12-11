/*
 * @license
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {isAtLeastVersion, toCanonicalVersion} from '../common/semver.js';
import {isAgentFunction} from './agent_function_brand.js';
import {loadedDefinition} from './json_entries.js';
import {getLegacySchemaAdapter} from './legacy_schema_adapter.js';
import type {
  ComponentDefinition,
  DataTypeDefinition,
  FunctionDefinition,
} from './model/catalog_model.js';
import {isPlainRecord} from './model/format_validators.js';
import {
  buildRefUnion,
  cloneJson,
  componentDefinitionToJsonSchema,
  DEFAULT_COMMON_TYPES_URI,
  deepFreeze,
  functionDefinitionToJsonSchema,
  getSpecEmissionHint,
  pickDefined,
  surfacePropertiesToJsonSchema,
  typeDefinitionToJsonSchema,
  type ModelToJsonSchemaOptions,
} from './model/json_schema_codec.js';
import type {JsonSchemaObject} from './spec_annotations.js';
import type {CatalogOptions, ComponentApiLike, FunctionApiLike} from './types.js';

export {cloneJson as deepCopyJson, deepFreeze};

/** Names of the union definitions a catalog computes from its entries. */
export const UNION_DEF_NAMES: ReadonlySet<string> = new Set(['anyComponent', 'anyFunction']);
/** Top-level keys under which a catalog document may declare its theme. */
export const THEME_DOCUMENT_KEYS = ['theme', 'themeSchema', 'styles'] as const;

/** Structural subset of `Catalog` consumed by `serializeCatalogDocument`. */
export interface SerializableCatalog extends Readonly<CatalogOptions> {
  readonly id: string;
  readonly protocolVersion: string;
  readonly components: ReadonlyMap<string, ComponentApiLike>;
  readonly functions: ReadonlyMap<string, FunctionApiLike>;
}

type JsonObject = Record<string, unknown>;

/** Recursively visits every plain object inside a JSON tree. @internal */
export function walkJson(
  node: unknown,
  onObj: (obj: JsonObject) => boolean | void,
  vis = new Set<unknown>(),
): void {
  if (typeof node !== 'object' || node === null || vis.has(node)) return;
  vis.add(node);
  if (Array.isArray(node)) return void node.forEach(x => walkJson(x, onObj, vis));
  const obj = node as JsonObject;
  if (onObj(obj) === false) return;
  for (const v of Object.values(obj)) walkJson(v, onObj, vis);
}

/** Returns true when `entry` carries an eager (non-getter) `schema` property. @internal */
export const hasEagerSchema = (entry: object): boolean => {
  const d = Object.getOwnPropertyDescriptor(entry, 'schema');
  return d !== undefined && d.get === undefined && d.value !== undefined;
};

/** Returns a deeply frozen copy of a JSON value, or the value itself when already frozen. */
export const frozenJson = <V>(v: V): V =>
  typeof v !== 'object' || v === null || Object.isFrozen(v) ? v : deepFreeze(cloneJson(v));

const collectLocalDefNames = (node: unknown, found: Set<string>): void =>
  walkJson(node, obj => {
    const ref = obj['$ref'];
    if (typeof ref === 'string' && ref.startsWith('#/$defs/')) {
      found.add(ref.slice('#/$defs/'.length).split('/')[0].replace(/~1/g, '/').replace(/~0/g, '~'));
    }
  });

function reachableDefs(roots: unknown[], defs: Readonly<JsonObject>): Set<string> {
  const [reached, pending] = [new Set<string>(), new Set<string>()];
  for (const r of roots) collectLocalDefNames(r, pending);
  while (pending.size) {
    const [name] = pending;
    pending.delete(name);
    if (reached.has(name)) continue;
    reached.add(name);
    if (Object.hasOwn(defs, name)) collectLocalDefNames(defs[name], pending);
  }
  return reached;
}

/** Returns the loaded JSON Schema definition of `entry` if its local `$defs` resolve. */
export function entryDefinition(
  entry: ComponentApiLike | FunctionApiLike,
  defs: Readonly<JsonObject> | undefined,
): JsonSchemaObject | undefined {
  const def = loadedDefinition(entry);
  if (!isPlainRecord(def)) return undefined;
  const avail = defs ?? {};
  for (const n of reachableDefs([def], avail)) {
    if (!Object.hasOwn(avail, n) && !UNION_DEF_NAMES.has(n)) return undefined;
  }
  return def;
}

/** Whether a function definition is a `functions` list item rather than a map entry. */
export const isFunctionListItem = (def: JsonSchemaObject): boolean =>
  typeof def['name'] === 'string' && !Object.hasOwn(def, 'properties');

/** Returns the subset of `defs` still reachable after deriving a catalog with `after` entries. */
export function retainedDefs(
  defs: Readonly<JsonObject> | undefined,
  before: ReadonlyArray<ComponentApiLike | FunctionApiLike>,
  after: ReadonlyArray<ComponentApiLike | FunctionApiLike>,
  extensionFields?: Readonly<JsonObject>,
): Readonly<JsonObject> | undefined {
  if (!defs) return defs;
  const getDefs = (list: ReadonlyArray<ComponentApiLike | FunctionApiLike>) =>
    list
      .map(e => entryDefinition(e, defs) ?? (isAgentFunction(e) ? e.jsonSchema : undefined))
      .filter(d => d !== undefined);
  const reachedBefore = reachableDefs(getDefs(before), defs);
  const uncond = Object.keys(defs).filter(n => !reachedBefore.has(n));
  const reachedAfter = reachableDefs(
    [...getDefs(after), extensionFields, ...uncond.map(n => defs[n])],
    defs,
  );
  const kept: JsonObject = {};
  let dropped = false;
  for (const [n, d] of Object.entries(defs)) {
    if (!reachedBefore.has(n) || reachedAfter.has(n)) kept[n] = d;
    else dropped = true;
  }
  return dropped ? kept : defs;
}

export const buildComponentUnion = (names: Iterable<string>): JsonObject =>
  buildRefUnion('#/components/', names, 'component');

export const buildFunctionUnion = (names: Iterable<string>): JsonObject =>
  buildRefUnion('#/functions/', names);

/** Serializes a legacy Zod theme schema into a JSON Schema object. @internal */
export function serializeThemeSchema(theme: unknown, opts: ModelToJsonSchemaOptions): JsonObject {
  const sp = getLegacySchemaAdapter()?.themeSchemaToSurfaceProperties(theme);
  if (!sp) return {'type': 'object', 'properties': {}, 'additionalProperties': true};
  const json = surfacePropertiesToJsonSchema(sp, opts);
  if (getSpecEmissionHint(sp)?.specShaped) return json;
  const req =
    Array.isArray(json['required']) && json['required'].length
      ? {'required': json['required']}
      : {};
  const addl = sp.additionalProperties !== undefined ? json['additionalProperties'] : true;
  return {
    'type': 'object',
    'properties': isPlainRecord(json['properties']) ? json['properties'] : {},
    ...req,
    'additionalProperties': addl,
  };
}

/** A catalog's document in model form, memoized per catalog. */
export interface CatalogDocumentModel {
  readonly components: ReadonlyMap<string, JsonSchemaObject | undefined>;
  readonly functions: ReadonlyMap<string, JsonSchemaObject | undefined>;
  readonly defs: Readonly<JsonObject>;
  readonly extensionFields: Readonly<JsonObject>;
}

const documentModels = new WeakMap<object, CatalogDocumentModel>();

/** Returns the deeply frozen document model of `catalog` (memoized). */
export function catalogDocumentModel(catalog: SerializableCatalog): CatalogDocumentModel {
  let m = documentModels.get(catalog);
  if (!m) {
    m = buildDocumentModel(catalog);
    documentModels.set(catalog, m);
  }
  return m;
}

const hasAuthoredTheme = (c: {
  readonly defs?: Readonly<JsonObject>;
  readonly extensionFields?: Readonly<JsonObject>;
}) =>
  isPlainRecord(c.defs?.['theme']) ||
  THEME_DOCUMENT_KEYS.some(k => c.extensionFields?.[k] !== undefined);

const fnMeta = (fn: FunctionApiLike) => ({
  description: fn.description || undefined,
  allowedCallers: isAgentFunction(fn) ? fn.explicitAllowedCallers : fn.allowedCallers,
  requiresUserActivation: isAgentFunction(fn)
    ? fn.explicitRequiresUserActivation
    : fn.requiresUserActivation,
});

function buildDocumentModel(catalog: SerializableCatalog): CatalogDocumentModel {
  const adapter = getLegacySchemaAdapter();
  const collected: Record<string, DataTypeDefinition> = {};
  const compDefs = new Map<string, ComponentDefinition>();
  const fnDefs = new Map<string, FunctionDefinition>();
  for (const [name, comp] of catalog.components) {
    if (loadedDefinition(comp)) continue;
    if (comp.definition && !hasEagerSchema(comp)) compDefs.set(name, comp.definition);
    else if (comp.schema && adapter?.isLegacySchema(comp.schema)) {
      const c = adapter.componentSchemaToDefinitionWithTypes(name, comp.schema, comp, {
        protocolVersion: catalog.protocolVersion,
      });
      compDefs.set(name, c.definition);
      Object.assign(collected, c.mixinTypes, c.types);
    } else if (comp.definition) compDefs.set(name, comp.definition);
  }
  for (const defModel of catalog.defModels ?? []) {
    if (!adapter) continue;
    const c = adapter.defModelToTypeDef(defModel);
    collected[c.name] = c.type;
    Object.assign(collected, c.types);
  }
  for (const [name, fn] of catalog.functions) {
    if (loadedDefinition(fn)) continue;
    if (fn.definition && !hasEagerSchema(fn)) fnDefs.set(name, fn.definition);
    else if (fn.schema && adapter?.isLegacySchema(fn.schema)) {
      const c = adapter.functionSchemaToDefinitionWithTypes(
        name,
        fn.returnType,
        fn.schema,
        fnMeta(fn),
      );
      fnDefs.set(name, c.definition);
      Object.assign(collected, c.types);
    } else if (fn.definition) fnDefs.set(name, fn.definition);
  }
  const defs: JsonObject = {...catalog.defs};
  const codecOpts: ModelToJsonSchemaOptions = {
    protocolVersion: catalog.protocolVersion,
    commonTypesUri: catalog.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI,
    functionsLayout: catalog.functionsLayout,
    localDefs: defs,
  };
  for (const [k, v] of Object.entries({...catalog.types, ...collected})) {
    if (!Object.hasOwn(defs, k)) defs[k] = typeDefinitionToJsonSchema(v, codecOpts);
  }
  if (catalog.surfaceProperties && !Object.hasOwn(defs, 'theme') && !catalog.themeSchema) {
    defs['theme'] = surfacePropertiesToJsonSchema(catalog.surfaceProperties, codecOpts);
  }
  const ext: JsonObject = {...catalog.extensionFields};
  if (catalog.themeLocation === 'styles' && catalog.themeSchema && !hasAuthoredTheme(catalog)) {
    const theme = serializeThemeSchema(catalog.themeSchema, codecOpts);
    ext['styles'] = isPlainRecord(theme['properties']) ? theme['properties'] : {};
  }
  const components = new Map<string, JsonSchemaObject | undefined>();
  for (const [name, comp] of catalog.components) {
    const def = compDefs.get(name);
    components.set(
      name,
      def
        ? deepFreeze(componentDefinitionToJsonSchema(def, codecOpts))
        : entryDefinition(comp, defs),
    );
  }
  const functions = new Map<string, JsonSchemaObject | undefined>();
  for (const [name, fn] of catalog.functions) {
    const def = fnDefs.get(name);
    const entry =
      entryDefinition(fn, defs) ??
      (def ? deepFreeze(functionDefinitionToJsonSchema(def, codecOpts)) : undefined);
    functions.set(name, entry);
  }
  return {components, functions, defs: deepFreeze(defs), extensionFields: deepFreeze(ext)};
}

/** Serializes a catalog into a fresh unbundled JSON Schema catalog document. */
export function serializeCatalogDocument(catalog: SerializableCatalog): JsonObject {
  const isV10 = isAtLeastVersion(catalog.protocolVersion, '1.0');
  const model = catalogDocumentModel(catalog);
  const defs: JsonObject = cloneJson({...model.defs});
  const codecOpts: ModelToJsonSchemaOptions = {
    protocolVersion: catalog.protocolVersion,
    commonTypesUri: catalog.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI,
    localDefs: defs,
  };
  const declared = catalog.declaredProtocolVersion;
  let protoVer: string | undefined;
  if (typeof declared === 'string') protoVer = declared;
  else if (declared === undefined)
    protoVer = toCanonicalVersion(catalog.protocolVersion) ?? catalog.protocolVersion;
  const doc: JsonObject = pickDefined({
    '$schema': catalog.schemaUri,
    '$id': catalog.schemaId,
    'protocolVersion': protoVer,
    'title': catalog.title,
    'description': catalog.description,
    'catalogId': catalog.declaresCatalogId !== false ? catalog.id : undefined,
    'instructions': catalog.instructions,
    'metadata': catalog.metadata !== undefined ? cloneJson(catalog.metadata) : undefined,
  });

  if (catalog.declaresComponents !== false || catalog.components.size > 0) {
    doc['components'] = Object.fromEntries(
      [...catalog.components].map(([name, comp]) => {
        const stashed = model.components.get(name);
        if (stashed) return [name, cloneJson(stashed)];
        const fallback = comp.definition
          ? componentDefinitionToJsonSchema(comp.definition, codecOpts)
          : {
              'type': 'object',
              'properties': {'component': {'const': name}},
              'required': ['component'],
            };
        return [name, fallback];
      }),
    );
  }

  const fnEntries = [...catalog.functions].filter(
    ([n, fn]) => loadedDefinition(fn) !== undefined || !n.startsWith('@'),
  );
  const fnNames = fnEntries.map(([n]) => n);
  const serFn = (name: string, fn: FunctionApiLike, asList: boolean): JsonObject => {
    const stashed = model.functions.get(name);
    if (stashed && isFunctionListItem(stashed) === asList) return cloneJson(stashed);
    const fnOpts = {...codecOpts, functionsLayout: asList ? ('list' as const) : ('map' as const)};
    const def =
      fn.definition ??
      (hasEagerSchema(fn)
        ? getLegacySchemaAdapter()?.functionSchemaToDefinitionWithTypes(
            name,
            fn.returnType,
            fn.schema,
            fnMeta(fn),
          ).definition
        : undefined);
    return functionDefinitionToJsonSchema(def ?? {name, returnType: 'any', ...fnMeta(fn)}, fnOpts);
  };
  if (catalog.functionsLayout === 'list')
    doc['functions'] = fnEntries.map(([n, fn]) => serFn(n, fn, true));
  else if (catalog.functionsLayout === 'map' || fnEntries.length > 0) {
    doc['functions'] = Object.fromEntries(fnEntries.map(([n, fn]) => [n, serFn(n, fn, false)]));
  }
  for (const [k, v] of Object.entries(model.extensionFields))
    if (!Object.hasOwn(doc, k)) doc[k] = cloneJson(v);

  const themeLoc = catalog.themeLocation ?? (isV10 ? undefined : 'defs');
  if (themeLoc === 'defs' && catalog.themeSchema && !hasAuthoredTheme(model)) {
    defs['theme'] = serializeThemeSchema(catalog.themeSchema, codecOpts);
  }
  const unions = catalog.unions ?? {
    anyComponent: isV10 || catalog.components.size > 0,
    anyFunction: isV10 || fnNames.length > 0,
  };
  if (unions.anyComponent && !Object.hasOwn(defs, 'anyComponent')) {
    const saved = defs['anyFunction'];
    if (saved !== undefined) delete defs['anyFunction'];
    defs['anyComponent'] = buildComponentUnion(catalog.components.keys());
    if (saved !== undefined) defs['anyFunction'] = saved;
  }
  if (unions.anyFunction && !Object.hasOwn(defs, 'anyFunction'))
    defs['anyFunction'] = buildFunctionUnion(fnNames);
  if (catalog.defs !== undefined || Object.keys(defs).length > 0) doc['$defs'] = defs;
  return doc;
}
