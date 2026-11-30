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
 * Unified `CatalogModel`-backed schema helper for the A2UI Express inference format.
 */

import {A2uiCatalogError} from '../../errors.js';
import {
  type AnyCatalogApi,
  type CatalogModel,
  type ComponentDefinition,
  type DataTypeDefinition,
  definitionEnvelopeLayout,
  type FunctionDefinition,
  jsonSchemaToModel,
  jsonSchemaToTypeDef,
  modelElementType,
  modelPropertyType,
  type TypeDefinition,
  typeDefinitionToJsonSchema,
  V09_STANDARD_DEFS,
  V10_STANDARD_DEFS,
} from '../../internal/web-core.js';
import {toWireProtocolVersion} from '../../utils/protocol-version.js';

const COMMON_DEF_REGEX = /(?:^|\/)common_types\.json#\/(?:\$defs|definitions)\/(\w+)$/;
const LOCAL_DEF_REGEX = /^#\/(?:\$defs|definitions)\/(\w+)$/;
const COMMON_DEF_NAMES: ReadonlySet<string> = new Set([
  'ComponentCommon',
  'ComponentCommonMetadata',
  'Checkable',
  ...Object.keys(V09_STANDARD_DEFS),
  ...Object.keys(V10_STANDARD_DEFS),
]);
const CHECK_RULE_ARRAY_TYPE: TypeDefinition = Object.freeze({
  type: 'array',
  items: Object.freeze({type: 'checkRule'}),
});
const EMPTY_SET: ReadonlySet<string> = new Set();
const schemaToTypeDef = new WeakMap<object, TypeDefinition>();

/** The four envelope mixin names added by `ComponentCommon` and `Checkable`. */
export const ENVELOPE_MIXIN_NAMES = ['catalogId', 'metadata', 'accessibility', 'checks'] as const;

/** The `@`-prefixed v1.0 wire keys for component envelope mixins. */
export const AT_ENVELOPE_MIXIN_KEYS: ReadonlySet<string> = new Set(
  ENVELOPE_MIXIN_NAMES.map(name => `@${name}`),
);

/** Wire keys marking a data binding (`path`) and a function call (`call`). */
export interface ReservedKeys {
  readonly path: string;
  readonly call: string;
}

/** Structured sub-property summary for Express prompt generation. */
export interface StructuredPropertySummary {
  readonly kind: 'object' | 'array';
  readonly properties: ReadonlyArray<{readonly name: string; readonly description?: string}>;
}

interface ComponentEntry {
  readonly def: ComponentDefinition;
  readonly properties: string[];
  readonly required: string[];
  readonly checkRuleProp?: string;
  readonly customEnvelope: ReadonlySet<string>;
  readonly enums: Map<string, string[]>;
}

interface FunctionEntry {
  readonly def: FunctionDefinition;
  readonly properties: string[];
  readonly required: string[];
}

type TypesMap = Readonly<Record<string, DataTypeDefinition>> | undefined;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Recognizes protocol common types via `common_types.json` `$ref` or standard local `#/$defs/<Name>`. */
export function commonDefName(ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = COMMON_DEF_REGEX.exec(ref);
  if (m) return m[1];
  const lm = LOCAL_DEF_REGEX.exec(ref);
  return lm && COMMON_DEF_NAMES.has(lm[1]) ? lm[1] : undefined;
}

/** Returns the wire key to write for an envelope mixin on a component object. */
export function envelopeKey(name: string, atLeastV10: boolean): string {
  return atLeastV10 ? `@${name}` : name;
}

/** Returns the key under which `component` holds envelope mixin `name`, or undefined. */
export function envelopeReadKey(
  component: Readonly<Record<string, unknown>>,
  name: string,
  atLeastV10: boolean,
  customProperties?: ReadonlySet<string>,
): string | undefined {
  if (atLeastV10) {
    const atKey = `@${name}`;
    if (Object.hasOwn(component, atKey)) return atKey;
    if (customProperties?.has(name)) return undefined;
  }
  return Object.hasOwn(component, name) ? name : undefined;
}

/** Reads an envelope mixin value from a component object, or returns undefined. */
export function getEnvelopeValue(
  component: Readonly<Record<string, unknown>>,
  name: string,
  atLeastV10: boolean,
  customProperties?: ReadonlySet<string>,
): unknown {
  const key = envelopeReadKey(component, name, atLeastV10, customProperties);
  return key !== undefined ? component[key] : undefined;
}

function standardDefsFor(protocolVersion: string): Record<string, unknown> {
  switch (toWireProtocolVersion(protocolVersion)) {
    case 'v0.9':
    case 'v0.9.1':
      return V09_STANDARD_DEFS;
    case '1.0':
      return V10_STANDARD_DEFS;
    default:
      throw new A2uiCatalogError(`No common types for protocol version '${protocolVersion}'.`);
  }
}

function reservedKeysFor(protocolVersion: string): ReservedKeys {
  const v = toWireProtocolVersion(protocolVersion);
  return v === 'v0.9' || v === 'v0.9.1'
    ? {path: 'path', call: 'call'}
    : {path: '@path', call: '@call'};
}

/** Returns system functions defined by a protocol version's common types (`@index`, etc.). */
export function systemFunctionSchemas(
  defs: Record<string, unknown> | undefined,
): Map<string, Record<string, unknown>> {
  const found = new Map<string, Record<string, unknown>>();
  for (const schema of Object.values(defs ?? {})) {
    if (!isPlainObject(schema) || !isPlainObject(schema.properties)) continue;
    const call = schema.properties['@call'];
    const name = isPlainObject(call) ? call.const : undefined;
    if (typeof name === 'string' && name.startsWith('@')) found.set(name, schema);
  }
  return found;
}

function resolveTypeDefFromSchema(
  schema: unknown,
  helper?: CatalogSchemaHelper,
): TypeDefinition | undefined {
  if (!isPlainObject(schema)) return undefined;
  return (
    schemaToTypeDef.get(schema) ??
    jsonSchemaToTypeDef(schema, helper?.rawDefs ? {localDefs: helper.rawDefs} : undefined).type
  );
}

function resolveModelRef(
  typeDef: TypeDefinition,
  types: TypesMap,
  visited: Set<string>,
): TypeDefinition | undefined {
  let cur: TypeDefinition = typeDef;
  while (cur.type === 'ref') {
    if (visited.has(cur.ref)) return undefined;
    const target = types?.[cur.ref];
    if (!target) return cur;
    visited.add(cur.ref);
    cur = target;
  }
  return cur;
}

function findVariant<R>(
  t: TypeDefinition,
  types: TypesMap,
  visit: (r: TypeDefinition, visited: Set<string>) => R | undefined,
  skipDynUnion = false,
  visited = new Set<string>(),
): R | undefined {
  const r = resolveModelRef(t, types, visited);
  if (!r) return undefined;
  const hit = visit(r, visited);
  if (hit !== undefined) return hit;
  if (r.type === 'union' && !(skipDynUnion && r.dynamic)) {
    for (const v of r.variants) {
      const sub = findVariant(v, types, visit, skipDynUnion, new Set(visited));
      if (sub !== undefined) return sub;
    }
  }
  return undefined;
}

const someVariant = (
  t: TypeDefinition,
  types: TypesMap,
  pred: (r: TypeDefinition, visited: Set<string>) => boolean,
): boolean => Boolean(findVariant(t, types, (r, v) => (pred(r, v) ? true : undefined)));

function isFlattenedActionType(t: TypeDefinition, types: TypesMap, visited: Set<string>): boolean {
  if (t.type !== 'object' || t.properties?.length !== 1) return false;
  const only = t.properties[0];
  if ((only.name !== 'event' && only.name !== 'functionCall') || !only.required) return false;
  const r = resolveModelRef(only, types, new Set(visited));
  return Boolean(
    r &&
    (r.type === 'object' ||
      r.type === 'functionCall' ||
      r.type === 'union' ||
      r.type === 'ref' ||
      r.type === 'any'),
  );
}

/** Checks whether a property schema is an Action slot. */
export function isActionSlot(schema: unknown, helper?: CatalogSchemaHelper): boolean {
  const td = resolveTypeDefFromSchema(schema, helper);
  return Boolean(
    td &&
    someVariant(
      td,
      helper?.modelTypes,
      (r, v) => r.type === 'action' || isFlattenedActionType(r, helper?.modelTypes, v),
    ),
  );
}

/** Checks if a property's schema expects a list of `{label, value}` option objects. */
export function expectsOptionObjects(schema: unknown, helper?: CatalogSchemaHelper): boolean {
  const td = resolveTypeDefFromSchema(schema, helper);
  const elem = td ? modelElementType(td, helper?.modelTypes) : undefined;
  return Boolean(
    elem &&
    someVariant(elem, helper?.modelTypes, r => {
      if (r.type !== 'object') return false;
      const names = new Set((r.properties ?? []).map(p => p.name));
      return names.has('label') && names.has('value');
    }),
  );
}

function isProtocolWireObject(
  t: Extract<TypeDefinition, {type: 'object'}>,
  keys: ReservedKeys,
  types: TypesMap,
  visited: Set<string>,
): boolean {
  const props = t.properties ?? [];
  if (props.length === 1) {
    return (
      (props[0].name === keys.path && Boolean(props[0].required)) ||
      isFlattenedActionType(t, types, visited)
    );
  }
  const names = new Set(props.map(p => p.name));
  const req = new Set(props.filter(p => p.required).map(p => p.name));
  if (keys.call === '@call' && req.has('@call')) return true;
  if (keys.call === 'call' && req.has('call') && (names.has('args') || names.has('returnType'))) {
    return true;
  }
  return props.length === 2 && req.has('componentId') && req.has('path');
}

function extractObjectProperties(
  t: TypeDefinition,
  keys: ReservedKeys,
  types: TypesMap,
  visited = new Set<string>(),
): ReadonlyArray<{readonly name: string; readonly description?: string}> | undefined {
  return findVariant(
    t,
    types,
    (r, v) =>
      r.type === 'object' && !isProtocolWireObject(r, keys, types, v) && r.properties?.length
        ? r.properties.map(p => ({
            name: p.name,
            description: p.description ?? resolveModelRef(p, types, new Set(v))?.description,
          }))
        : undefined,
    true,
    visited,
  );
}

function extractStructuredProperty(
  t: TypeDefinition,
  keys: ReservedKeys,
  types: TypesMap,
): StructuredPropertySummary | undefined {
  return findVariant(
    t,
    types,
    (r, v) => {
      if (r.type === 'object') {
        const props = extractObjectProperties(r, keys, types, v);
        return props ? {kind: 'object', properties: props} : undefined;
      }
      if (r.type === 'array' && !r.dynamic && r.items) {
        const props = extractObjectProperties(r.items, keys, types, v);
        return props ? {kind: 'array', properties: props} : undefined;
      }
      return undefined;
    },
    true,
  );
}

const findModelEnum = (t: TypeDefinition, types: TypesMap): string[] | undefined =>
  findVariant(t, types, r => (r.type === 'enum' ? r.values.map(String) : undefined));

export class CatalogSchemaHelper {
  readonly catalog: Record<string, unknown>;
  readonly commonTypes: Record<string, unknown>;
  readonly commonTypesLoaded: boolean;
  readonly keys: ReservedKeys;
  readonly components: ReadonlyMap<string, Record<string, unknown>>;
  readonly functions: ReadonlyMap<string, Record<string, unknown>>;
  readonly systemFunctions: ReadonlyMap<string, Record<string, unknown>>;
  readonly model: CatalogModel;
  readonly modelTypes?: Readonly<Record<string, DataTypeDefinition>>;
  readonly rawDefs?: Readonly<Record<string, unknown>>;

  private readonly protocolVersion: string;
  private readonly compEntries = new Map<string, ComponentEntry>();
  private readonly fnEntries = new Map<string, FunctionEntry>();
  private readonly sysEntries = new Map<string, FunctionEntry>();
  private readonly emittedSchemas = new Map<string, Record<string, unknown>>();
  private readonly checkRuleArraySchema: Record<string, unknown>;

  constructor(catalog: AnyCatalogApi, protocolVersion: string) {
    this.protocolVersion = protocolVersion;
    this.catalog = catalog.toJson();
    const rawDefs = this.catalog.$defs ?? this.catalog.definitions;
    this.rawDefs = isPlainObject(rawDefs) ? rawDefs : undefined;
    try {
      this.commonTypes = {$defs: standardDefsFor(protocolVersion)};
      this.commonTypesLoaded = true;
    } catch {
      this.commonTypes = {$defs: {}};
      this.commonTypesLoaded = false;
    }
    this.keys = reservedKeysFor(protocolVersion);
    this.systemFunctions = systemFunctionSchemas(
      this.commonTypes.$defs as Record<string, unknown> | undefined,
    );
    this.checkRuleArraySchema = {
      type: 'array',
      items: {$ref: 'common_types.json#/$defs/CheckRule'},
    };
    schemaToTypeDef.set(this.checkRuleArraySchema, CHECK_RULE_ARRAY_TYPE);

    this.model =
      typeof (catalog as {toModel?: unknown}).toModel === 'function'
        ? (catalog as {toModel(): CatalogModel}).toModel()
        : jsonSchemaToModel(this.catalog, {protocolVersion, catalogId: catalog.id});
    this.modelTypes = this.model.types;

    const rawComps = isPlainObject(this.catalog.components) ? this.catalog.components : {};
    const compsMap = new Map<string, Record<string, unknown>>();
    for (const def of this.model.components ?? []) {
      if (!catalog.components.has(def.name)) continue;
      this.compEntries.set(def.name, this.buildComponentEntry(def));
      const rc = rawComps[def.name];
      compsMap.set(def.name, isPlainObject(rc) ? rc : {});
    }
    this.components = compsMap;

    const rawFns = isPlainObject(this.catalog.functions) ? this.catalog.functions : {};
    const fnsMap = new Map<string, Record<string, unknown>>();
    for (const def of this.model.functions ?? []) {
      if (def.name.startsWith('@') || !catalog.functions.has(def.name)) continue;
      this.fnEntries.set(def.name, this.buildFunctionEntry(def));
      const rf = rawFns[def.name];
      fnsMap.set(def.name, isPlainObject(rf) ? rf : {});
    }
    this.functions = fnsMap;

    if (this.systemFunctions.size > 0) {
      const sysModel = jsonSchemaToModel(
        {
          catalogId: '__system__',
          protocolVersion,
          functions: Object.fromEntries(this.systemFunctions),
        },
        {protocolVersion},
      );
      for (const def of sysModel.functions ?? []) {
        this.sysEntries.set(def.name, this.buildFunctionEntry(def));
      }
    }
  }

  private buildComponentEntry(def: ComponentDefinition): ComponentEntry {
    const customEnvelope = new Set<string>(
      definitionEnvelopeLayout(def, this.protocolVersion).customKeys,
    );
    const params = def.parameters ?? [];
    const ownCheckProp = params.find(
      p => p.type === 'array' && p.items?.type === 'checkRule',
    )?.name;
    if (ownCheckProp === 'checks') customEnvelope.delete('checks');
    const checkRuleProp = ownCheckProp ?? (def.checkable ? 'checks' : undefined);

    const properties: string[] = [];
    const required: string[] = [];
    const enums = new Map<string, string[]>();
    for (const p of params) {
      if (p.name === 'id' || p.name === 'component' || AT_ENVELOPE_MIXIN_KEYS.has(p.name)) continue;
      if ((p.name === 'checks' || p.name === 'accessibility') && !customEnvelope.has(p.name))
        continue;
      properties.push(p.name);
      if (p.required) required.push(p.name);
      const ev = findModelEnum(p, this.modelTypes);
      if (ev) enums.set(p.name, ev);
    }
    if (
      checkRuleProp &&
      !customEnvelope.has(checkRuleProp) &&
      !properties.includes(checkRuleProp)
    ) {
      properties.push(checkRuleProp);
    }
    return {def, properties, required, checkRuleProp, customEnvelope, enums};
  }

  private buildFunctionEntry(def: FunctionDefinition): FunctionEntry {
    const params = def.parameters ?? [];
    return {
      def,
      properties: params.map(p => p.name),
      required: params.filter(p => p.required).map(p => p.name),
    };
  }

  private emitTypeSchema(typeDef: TypeDefinition, cacheKey?: string): Record<string, unknown> {
    if (cacheKey) {
      const cached = this.emittedSchemas.get(cacheKey);
      if (cached) return cached;
    }
    const localAlias =
      typeDef.type === 'ref' && COMMON_DEF_NAMES.has(typeDef.ref)
        ? `#/$defs/${typeDef.ref}`
        : undefined;
    const resolved = resolveModelRef(typeDef, this.modelTypes, new Set());
    const target: TypeDefinition =
      resolved && resolved !== typeDef
        ? ({
            ...resolved,
            ...(typeDef.description !== undefined ? {description: typeDef.description} : {}),
          } as TypeDefinition)
        : typeDef;
    const emitted = typeDefinitionToJsonSchema(target, {protocolVersion: this.protocolVersion});
    if (localAlias && emitted.$ref === undefined) emitted.$ref = localAlias;
    schemaToTypeDef.set(emitted, target);
    if (cacheKey) this.emittedSchemas.set(cacheKey, emitted);
    return emitted;
  }

  private rawPropertyCommonRef(componentName: string, propertyName: string): string | undefined {
    const rawComp = this.components.get(componentName);
    let cur: unknown =
      rawComp && isPlainObject(rawComp.properties) ? rawComp.properties[propertyName] : undefined;
    const seen = new Set<string>();
    while (isPlainObject(cur) && typeof cur.$ref === 'string') {
      const cName = commonDefName(cur.$ref);
      if (cName) return cName;
      const m = LOCAL_DEF_REGEX.exec(cur.$ref);
      if (!m || seen.has(m[1]) || !this.rawDefs || !Object.hasOwn(this.rawDefs, m[1])) break;
      seen.add(m[1]);
      cur = this.rawDefs[m[1]];
    }
    return undefined;
  }

  private fnEntry(name: string): FunctionEntry | undefined {
    return this.fnEntries.get(name) ?? this.sysEntries.get(name);
  }
  getComponentProperties(name: string): string[] {
    return this.compEntries.get(name)?.properties ?? [];
  }
  getComponentRequired(name: string): string[] {
    return this.compEntries.get(name)?.required ?? [];
  }
  getCustomEnvelopeProperties(name: string): ReadonlySet<string> {
    return this.compEntries.get(name)?.customEnvelope ?? EMPTY_SET;
  }
  getCheckRuleProperty(name: string): string | undefined {
    return this.compEntries.get(name)?.checkRuleProp;
  }
  isCheckable(name: string): boolean {
    return this.compEntries.get(name)?.checkRuleProp !== undefined;
  }
  getComponentDescription(name: string): string | undefined {
    return this.compEntries.get(name)?.def.description;
  }
  getPropertyEnum(c: string, p: string): string[] | undefined {
    return this.compEntries.get(c)?.enums.get(p);
  }
  getFunctionProperties(name: string): string[] {
    return this.fnEntry(name)?.properties ?? [];
  }
  getFunctionRequired(name: string): string[] {
    return this.fnEntry(name)?.required ?? [];
  }
  getFunctionDescription(name: string): string | undefined {
    return this.fnEntry(name)?.def.description;
  }

  getFunctionPropertySchema(fnName: string, propName: string): Record<string, unknown> | undefined {
    const param = this.fnEntry(fnName)?.def.parameters?.find(p => p.name === propName);
    return param ? this.emitTypeSchema(param, `fn:${fnName}.${propName}`) : undefined;
  }

  getPropertySchema(
    componentName: string,
    propertyName: string,
  ): Record<string, unknown> | undefined {
    const def = this.compEntries.get(componentName)?.def;
    if (!def) return undefined;
    const param = def.parameters?.find(p => p.name === propertyName);
    if (param) {
      const emitted = this.emitTypeSchema(param, `comp:${componentName}.${propertyName}`);
      if (
        param.type === 'child' &&
        this.rawPropertyCommonRef(componentName, propertyName) === 'ComponentId'
      ) {
        emitted.$ref = 'common_types.json#/$defs/ComponentId';
      }
      return emitted;
    }
    return propertyName === 'checks' && def.checkable ? this.checkRuleArraySchema : undefined;
  }

  getStructuredProperty(
    componentName: string,
    propertyName: string,
  ): StructuredPropertySummary | undefined {
    const param = this.compEntries
      .get(componentName)
      ?.def.parameters?.find(p => p.name === propertyName);
    return param ? extractStructuredProperty(param, this.keys, this.modelTypes) : undefined;
  }

  dereferenceLocalSchema(schema: unknown): Record<string, unknown> | undefined {
    if (!isPlainObject(schema)) return undefined;
    const td = schemaToTypeDef.get(schema);
    if (td?.type === 'ref') return this.emitTypeSchema(td);
    const ref = typeof schema.$ref === 'string' ? schema.$ref : undefined;
    const m = ref ? LOCAL_DEF_REGEX.exec(ref) : null;
    if (
      m &&
      this.rawDefs &&
      Object.hasOwn(this.rawDefs, m[1]) &&
      isPlainObject(this.rawDefs[m[1]])
    ) {
      const {$ref: consumed, ...overrides} = schema;
      const merged: Record<string, unknown> = {
        ...(this.rawDefs[m[1]] as Record<string, unknown>),
        ...overrides,
      };
      if (merged.$ref === undefined && commonDefName(consumed) !== undefined)
        merged.$ref = consumed;
      return merged;
    }
    return schema;
  }

  getCheckRulePropertySchema(componentName: string): Record<string, unknown> | undefined {
    const entry = this.compEntries.get(componentName);
    if (!entry?.checkRuleProp) return undefined;
    if (!entry.customEnvelope.has(entry.checkRuleProp)) {
      const own = this.getPropertySchema(componentName, entry.checkRuleProp);
      if (own) return own;
    }
    return entry.def.checkable ? this.checkRuleArraySchema : undefined;
  }

  admitsPath(schema: unknown): boolean {
    const td = resolveTypeDefFromSchema(schema, this);
    return Boolean(
      td &&
      someVariant(
        td,
        this.modelTypes,
        r =>
          r.type === 'dataBinding' ||
          r.type === 'childList' ||
          (r as {dynamic?: boolean}).dynamic === true ||
          (r.type === 'object' &&
            r.properties?.length === 1 &&
            r.properties[0].name === this.keys.path &&
            Boolean(r.properties[0].required)),
      ),
    );
  }

  acceptsNumber(schema: unknown): boolean {
    const td = resolveTypeDefFromSchema(schema, this);
    return Boolean(
      td &&
      someVariant(
        td,
        this.modelTypes,
        r =>
          r.type === 'number' ||
          r.type === 'integer' ||
          r.type === 'any' ||
          r.type === 'ref' ||
          (r.type === 'const' && typeof r.value === 'number') ||
          (r.type === 'enum' && r.values.some(v => typeof v === 'number')),
      ),
    );
  }

  resolveItemSchema(schema: unknown): Record<string, unknown> | undefined {
    const td = resolveTypeDefFromSchema(schema, this);
    const item = td ? modelElementType(td, this.modelTypes) : undefined;
    return item ? this.emitTypeSchema(item) : undefined;
  }

  resolvePropertySchema(schema: unknown, name: string): Record<string, unknown> | undefined {
    const td = resolveTypeDefFromSchema(schema, this);
    const prop = td ? modelPropertyType(td, name, this.modelTypes) : undefined;
    return prop ? this.emitTypeSchema(prop) : undefined;
  }
}
