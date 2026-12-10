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

/** Unified `CatalogModel`-backed schema helper for the A2UI Express inference format. */

import {A2uiCatalogError} from '../../errors.js';
import {
  definitionEnvelopeLayout,
  jsonSchemaToModel,
  jsonSchemaToTypeDef,
  modelElementType,
  modelPropertyType,
  typeDefinitionToJsonSchema,
  V09_STANDARD_DEFS,
  V10_STANDARD_DEFS,
  type AnyCatalogApi,
  type CatalogModel,
  type ComponentDefinition,
  type DataTypeDefinition,
  type FunctionDefinition,
  type TypeDefinition,
} from '../../internal/web-core.js';
import {toWireProtocolVersion} from '../../utils/protocol-version.js';

type TD = TypeDefinition;
type Types = Readonly<Record<string, DataTypeDefinition>> | undefined;
type Rec = Record<string, unknown>;
type CompEntry = {
  readonly def: ComponentDefinition;
  readonly properties: string[];
  readonly required: string[];
  readonly checkRuleProp?: string;
  readonly customEnvelope: ReadonlySet<string>;
  readonly enums: Map<string, string[]>;
};
type FnEntry = {
  readonly def: FunctionDefinition;
  readonly properties: string[];
  readonly required: string[];
};

const COMMON_DEF_RE = /(?:^|\/)common_types\.json#\/(?:\$defs|definitions)\/(\w+)$/;
const LOCAL_DEF_RE = /^#\/(?:\$defs|definitions)\/(\w+)$/;
const COMMON_DEF_NAMES: ReadonlySet<string> = new Set([
  'ComponentCommon',
  'ComponentCommonMetadata',
  'Checkable',
  ...Object.keys(V09_STANDARD_DEFS),
  ...Object.keys(V10_STANDARD_DEFS),
]);
const CHECK_RULE_ARRAY: TD = Object.freeze({
  type: 'array',
  items: Object.freeze({type: 'checkRule'}),
});
const EMPTY_SET: ReadonlySet<string> = new Set();
const schemaToTD = new WeakMap<object, TD>();

/** The four envelope mixin names added by `ComponentCommon` and `Checkable`. */
export const ENVELOPE_MIXIN_NAMES = ['catalogId', 'metadata', 'accessibility', 'checks'] as const;
/** The `@`-prefixed v1.0 wire keys for component envelope mixins. */
export const AT_ENVELOPE_MIXIN_KEYS: ReadonlySet<string> = new Set(
  ENVELOPE_MIXIN_NAMES.map(n => `@${n}`),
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

const isObj = (v: unknown): v is Rec => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Recognizes protocol common types via `common_types.json` `$ref` or standard local `#/$defs/<Name>`. */
export function commonDefName(ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = COMMON_DEF_RE.exec(ref);
  if (m) return m[1];
  const lm = LOCAL_DEF_RE.exec(ref);
  return lm && COMMON_DEF_NAMES.has(lm[1]) ? lm[1] : undefined;
}

/** Returns the wire key to write for an envelope mixin on a component object. */
export const envelopeKey = (name: string, atLeastV10: boolean): string =>
  atLeastV10 ? `@${name}` : name;

/** Returns the key under which `component` holds envelope mixin `name`, or undefined. */
export function envelopeReadKey(
  component: Readonly<Rec>,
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
export const getEnvelopeValue = (
  component: Readonly<Rec>,
  name: string,
  atLeastV10: boolean,
  customProperties?: ReadonlySet<string>,
): unknown => {
  const k = envelopeReadKey(component, name, atLeastV10, customProperties);
  return k !== undefined ? component[k] : undefined;
};

function standardDefsFor(ver: string): Rec {
  const v = toWireProtocolVersion(ver);
  if (v === 'v0.9' || v === 'v0.9.1') return V09_STANDARD_DEFS;
  if (v === '1.0') return V10_STANDARD_DEFS;
  throw new A2uiCatalogError(`No common types for protocol version '${ver}'.`);
}

const reservedKeysFor = (ver: string): ReservedKeys => {
  const v = toWireProtocolVersion(ver);
  return v === 'v0.9' || v === 'v0.9.1'
    ? {path: 'path', call: 'call'}
    : {path: '@path', call: '@call'};
};

/** Returns system functions defined by a protocol version's common types (`@index`, etc.). */
export function systemFunctionSchemas(defs: Rec | undefined): Map<string, Rec> {
  const found = new Map<string, Rec>();
  for (const s of Object.values(defs ?? {})) {
    if (!isObj(s) || !isObj(s.properties)) continue;
    const call = s.properties['@call'];
    const name = isObj(call) ? call.const : undefined;
    if (typeof name === 'string' && name.startsWith('@')) found.set(name, s);
  }
  return found;
}

const tdFromSchema = (schema: unknown, helper?: CatalogSchemaHelper): TD | undefined =>
  !isObj(schema)
    ? undefined
    : (schemaToTD.get(schema) ??
      jsonSchemaToTypeDef(schema, helper?.rawDefs ? {localDefs: helper.rawDefs} : undefined).type);

function deref(td: TD, types: Types, visited: Set<string>): TD | undefined {
  let cur: TD = td;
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
  t: TD,
  types: Types,
  visit: (r: TD, vis: Set<string>) => R | undefined,
  skipDyn = false,
  vis = new Set<string>(),
  seen = new WeakSet<object>(),
): R | undefined {
  if (seen.has(t)) return undefined;
  seen.add(t);
  const r = deref(t, types, vis);
  if (!r || (r !== t && seen.has(r))) return undefined;
  seen.add(r);
  const hit = visit(r, vis);
  if (hit !== undefined) return hit;
  if (r.type === 'union' && !(skipDyn && r.dynamic)) {
    for (const v of r.variants) {
      const sub = findVariant(v, types, visit, skipDyn, new Set(vis), seen);
      if (sub !== undefined) return sub;
    }
  }
  return undefined;
}

const someVariant = (t: TD, types: Types, pred: (r: TD, v: Set<string>) => boolean) =>
  Boolean(findVariant(t, types, (r, v) => (pred(r, v) ? true : undefined)));

function isFlatAction(t: TD, types: Types, vis: Set<string>): boolean {
  if (t.type !== 'object' || t.properties?.length !== 1) return false;
  const only = t.properties[0];
  if ((only.name !== 'event' && only.name !== 'functionCall') || !only.required) return false;
  const r = deref(only, types, new Set(vis));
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
  const td = tdFromSchema(schema, helper);
  const ts = helper?.modelTypes;
  return Boolean(
    td && someVariant(td, ts, (r, v) => r.type === 'action' || isFlatAction(r, ts, v)),
  );
}

/** Checks if a property's schema expects a list of `{label, value}` option objects. */
export function expectsOptionObjects(schema: unknown, helper?: CatalogSchemaHelper): boolean {
  const td = tdFromSchema(schema, helper);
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

function isWireObj(
  t: Extract<TD, {type: 'object'}>,
  keys: ReservedKeys,
  types: Types,
  vis: Set<string>,
): boolean {
  const props = t.properties ?? [];
  if (props.length === 1)
    return (
      (props[0].name === keys.path && Boolean(props[0].required)) || isFlatAction(t, types, vis)
    );
  const [names, req] = [
    new Set(props.map(p => p.name)),
    new Set(props.filter(p => p.required).map(p => p.name)),
  ];
  if (keys.call === '@call' && req.has('@call')) return true;
  if (keys.call === 'call' && req.has('call') && (names.has('args') || names.has('returnType')))
    return true;
  return props.length === 2 && req.has('componentId') && req.has('path');
}

const extractObjProps = (t: TD, keys: ReservedKeys, types: Types, vis = new Set<string>()) =>
  findVariant(
    t,
    types,
    (r, v) =>
      r.type === 'object' && !isWireObj(r, keys, types, v) && r.properties?.length
        ? r.properties.map(p => ({
            name: p.name,
            description: p.description ?? deref(p, types, new Set(v))?.description,
          }))
        : undefined,
    true,
    vis,
  );

const extractStructured = (
  t: TD,
  keys: ReservedKeys,
  types: Types,
): StructuredPropertySummary | undefined =>
  findVariant(
    t,
    types,
    (r, v) => {
      if (r.type === 'object') {
        const props = extractObjProps(r, keys, types, v);
        return props ? {kind: 'object', properties: props} : undefined;
      }
      if (r.type === 'array' && !r.dynamic && r.items) {
        const props = extractObjProps(r.items, keys, types, v);
        return props ? {kind: 'array', properties: props} : undefined;
      }
      return undefined;
    },
    true,
  );

const findModelEnum = (t: TD, types: Types) =>
  findVariant(t, types, r => (r.type === 'enum' ? r.values.map(String) : undefined));

export class CatalogSchemaHelper {
  readonly catalog: Rec;
  readonly commonTypes: Rec;
  readonly commonTypesLoaded: boolean;
  readonly keys: ReservedKeys;
  readonly components: ReadonlyMap<string, Rec>;
  readonly functions: ReadonlyMap<string, Rec>;
  readonly systemFunctions: ReadonlyMap<string, Rec>;
  readonly model: CatalogModel;
  readonly modelTypes?: Readonly<Record<string, DataTypeDefinition>>;
  readonly rawDefs?: Readonly<Rec>;

  private readonly protocolVersion: string;
  private readonly compEntries = new Map<string, CompEntry>();
  private readonly fnEntries = new Map<string, FnEntry>();
  private readonly sysEntries = new Map<string, FnEntry>();
  private readonly emittedSchemas = new Map<string, Rec>();
  private readonly checkRuleArraySchema: Rec;

  constructor(catalog: AnyCatalogApi, protocolVersion: string) {
    this.protocolVersion = protocolVersion;
    this.catalog = catalog.toJson();
    const rawDefs = this.catalog.$defs ?? this.catalog.definitions;
    this.rawDefs = isObj(rawDefs) ? rawDefs : undefined;
    try {
      this.commonTypes = {$defs: standardDefsFor(protocolVersion)};
      this.commonTypesLoaded = true;
    } catch {
      this.commonTypes = {$defs: {}};
      this.commonTypesLoaded = false;
    }
    this.keys = reservedKeysFor(protocolVersion);
    this.systemFunctions = systemFunctionSchemas(this.commonTypes.$defs as Rec | undefined);
    this.checkRuleArraySchema = {
      type: 'array',
      items: {$ref: 'common_types.json#/$defs/CheckRule'},
    };
    schemaToTD.set(this.checkRuleArraySchema, CHECK_RULE_ARRAY);

    this.model =
      typeof (catalog as {toModel?: unknown}).toModel === 'function'
        ? (catalog as {toModel(): CatalogModel}).toModel()
        : jsonSchemaToModel(this.catalog, {protocolVersion, catalogId: catalog.id});
    this.modelTypes = this.model.types;

    const rawComps = isObj(this.catalog.components) ? this.catalog.components : {};
    const compsMap = new Map<string, Rec>();
    for (const def of this.model.components ?? []) {
      if (!catalog.components.has(def.name)) continue;
      this.compEntries.set(def.name, this.buildCompEntry(def));
      compsMap.set(def.name, isObj(rawComps[def.name]) ? (rawComps[def.name] as Rec) : {});
    }
    this.components = compsMap;

    const rawFns = isObj(this.catalog.functions) ? this.catalog.functions : {};
    const fnsMap = new Map<string, Rec>();
    for (const def of this.model.functions ?? []) {
      if (def.name.startsWith('@') || !catalog.functions.has(def.name)) continue;
      this.fnEntries.set(def.name, this.buildFnEntry(def));
      fnsMap.set(def.name, isObj(rawFns[def.name]) ? (rawFns[def.name] as Rec) : {});
    }
    this.functions = fnsMap;

    if (this.systemFunctions.size) {
      const sysDoc = {
        catalogId: '__system__',
        protocolVersion,
        functions: Object.fromEntries(this.systemFunctions),
      };
      for (const def of jsonSchemaToModel(sysDoc, {protocolVersion}).functions ?? [])
        this.sysEntries.set(def.name, this.buildFnEntry(def));
    }
  }

  private buildCompEntry(def: ComponentDefinition): CompEntry {
    const customEnvelope = new Set<string>(
      definitionEnvelopeLayout(def, this.protocolVersion).customKeys,
    );
    const params = def.parameters ?? [];
    const ownCheck = params.find(p => p.type === 'array' && p.items?.type === 'checkRule')?.name;
    if (ownCheck === 'checks') customEnvelope.delete('checks');
    const checkRuleProp = ownCheck ?? (def.checkable ? 'checks' : undefined);
    const [properties, required, enums]: [string[], string[], Map<string, string[]>] = [
      [],
      [],
      new Map(),
    ];
    for (const p of params) {
      if (p.name === 'id' || p.name === 'component' || AT_ENVELOPE_MIXIN_KEYS.has(p.name)) continue;
      if ((p.name === 'checks' || p.name === 'accessibility') && !customEnvelope.has(p.name))
        continue;
      properties.push(p.name);
      if (p.required) required.push(p.name);
      const ev = findModelEnum(p, this.modelTypes);
      if (ev) enums.set(p.name, ev);
    }
    if (checkRuleProp && !customEnvelope.has(checkRuleProp) && !properties.includes(checkRuleProp))
      properties.push(checkRuleProp);
    return {def, properties, required, checkRuleProp, customEnvelope, enums};
  }

  private buildFnEntry(def: FunctionDefinition): FnEntry {
    const params = def.parameters ?? [];
    return {
      def,
      properties: params.map(p => p.name),
      required: params.filter(p => p.required).map(p => p.name),
    };
  }

  private emitTypeSchema(td: TD, cacheKey?: string): Rec {
    if (cacheKey && this.emittedSchemas.has(cacheKey)) return this.emittedSchemas.get(cacheKey)!;
    const localAlias =
      td.type === 'ref' && COMMON_DEF_NAMES.has(td.ref) ? `#/$defs/${td.ref}` : undefined;
    const resolved = deref(td, this.modelTypes, new Set());
    const target: TD =
      resolved && resolved !== td
        ? ({
            ...resolved,
            ...(td.description !== undefined ? {description: td.description} : {}),
          } as TD)
        : td;
    const emitted = typeDefinitionToJsonSchema(target, {protocolVersion: this.protocolVersion});
    if (localAlias && emitted.$ref === undefined) emitted.$ref = localAlias;
    schemaToTD.set(emitted, target);
    if (cacheKey) this.emittedSchemas.set(cacheKey, emitted);
    return emitted;
  }

  private rawCommonRef(compName: string, propName: string): string | undefined {
    const rawComp = this.components.get(compName);
    let cur: unknown =
      rawComp && isObj(rawComp.properties) ? rawComp.properties[propName] : undefined;
    const seen = new Set<string>();
    while (isObj(cur) && typeof cur.$ref === 'string') {
      const cName = commonDefName(cur.$ref);
      if (cName) return cName;
      const m = LOCAL_DEF_RE.exec(cur.$ref);
      if (!m || seen.has(m[1]) || !this.rawDefs || !Object.hasOwn(this.rawDefs, m[1])) break;
      seen.add(m[1]);
      cur = this.rawDefs[m[1]];
    }
    return undefined;
  }

  private fnEntry = (n: string) => this.fnEntries.get(n) ?? this.sysEntries.get(n);
  getComponentProperties = (n: string): string[] => this.compEntries.get(n)?.properties ?? [];
  getComponentRequired = (n: string): string[] => this.compEntries.get(n)?.required ?? [];
  getCustomEnvelopeProperties = (n: string): ReadonlySet<string> =>
    this.compEntries.get(n)?.customEnvelope ?? EMPTY_SET;
  getCheckRuleProperty = (n: string): string | undefined => this.compEntries.get(n)?.checkRuleProp;
  isCheckable = (n: string): boolean => this.compEntries.get(n)?.checkRuleProp !== undefined;
  getComponentDescription = (n: string): string | undefined =>
    this.compEntries.get(n)?.def.description;
  getPropertyEnum = (c: string, p: string): string[] | undefined =>
    this.compEntries.get(c)?.enums.get(p);
  getFunctionProperties = (n: string): string[] => this.fnEntry(n)?.properties ?? [];
  getFunctionRequired = (n: string): string[] => this.fnEntry(n)?.required ?? [];
  getFunctionDescription = (n: string): string | undefined => this.fnEntry(n)?.def.description;

  getFunctionPropertySchema(fnName: string, propName: string): Rec | undefined {
    const param = this.fnEntry(fnName)?.def.parameters?.find(p => p.name === propName);
    return param ? this.emitTypeSchema(param, `fn:${fnName}.${propName}`) : undefined;
  }

  getPropertySchema(compName: string, propName: string): Rec | undefined {
    const def = this.compEntries.get(compName)?.def;
    if (!def) return undefined;
    const param = def.parameters?.find(p => p.name === propName);
    if (param) {
      const emitted = this.emitTypeSchema(param, `comp:${compName}.${propName}`);
      if (param.type === 'child' && this.rawCommonRef(compName, propName) === 'ComponentId') {
        emitted.$ref = 'common_types.json#/$defs/ComponentId';
      }
      return emitted;
    }
    return propName === 'checks' && def.checkable ? this.checkRuleArraySchema : undefined;
  }

  getStructuredProperty(compName: string, propName: string): StructuredPropertySummary | undefined {
    const param = this.compEntries.get(compName)?.def.parameters?.find(p => p.name === propName);
    return param ? extractStructured(param, this.keys, this.modelTypes) : undefined;
  }

  dereferenceLocalSchema(schema: unknown): Rec | undefined {
    if (!isObj(schema)) return undefined;
    const td = schemaToTD.get(schema);
    if (td?.type === 'ref') return this.emitTypeSchema(td);
    const m = typeof schema.$ref === 'string' ? LOCAL_DEF_RE.exec(schema.$ref) : null;
    if (m && this.rawDefs && Object.hasOwn(this.rawDefs, m[1]) && isObj(this.rawDefs[m[1]])) {
      const {$ref: consumed, ...overrides} = schema;
      const merged: Rec = {...(this.rawDefs[m[1]] as Rec), ...overrides};
      if (merged.$ref === undefined && commonDefName(consumed) !== undefined)
        merged.$ref = consumed;
      return merged;
    }
    return schema;
  }

  getCheckRulePropertySchema(compName: string): Rec | undefined {
    const entry = this.compEntries.get(compName);
    if (!entry?.checkRuleProp) return undefined;
    if (!entry.customEnvelope.has(entry.checkRuleProp)) {
      const own = this.getPropertySchema(compName, entry.checkRuleProp);
      if (own) return own;
    }
    return entry.def.checkable ? this.checkRuleArraySchema : undefined;
  }

  admitsPath(schema: unknown): boolean {
    const td = tdFromSchema(schema, this);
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
    const td = tdFromSchema(schema, this);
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

  resolveItemSchema(schema: unknown): Rec | undefined {
    const td = tdFromSchema(schema, this);
    const item = td ? modelElementType(td, this.modelTypes) : undefined;
    return item ? this.emitTypeSchema(item) : undefined;
  }

  resolvePropertySchema(schema: unknown, name: string): Rec | undefined {
    const td = tdFromSchema(schema, this);
    const prop = td ? modelPropertyType(td, name, this.modelTypes) : undefined;
    return prop ? this.emitTypeSchema(prop) : undefined;
  }
}
