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

import {isAtLeastVersion, normalizeVersionString, toCanonicalVersion} from '../../common/semver.js';
import {isValidUax31Identifier} from '../../common/uax31.js';
import {A2uiCatalogError} from '../../errors.js';
import {V08_CHILD_REF_OPTIONS, V08_STANDARD_DEFS} from '../../v0_8/standard_defs.js';
import {V09_CHILD_REF_OPTIONS, V09_STANDARD_DEFS} from '../../v0_9/standard_defs.js';
import {V10_CHILD_REF_OPTIONS, V10_STANDARD_DEFS} from '../../v1_0/standard_defs.js';
import {
  CATALOG_DOCUMENT_FORMAT_VERSION,
  COMPONENT_ONLY_TYPE_KINDS,
  FORBIDDEN_COMPONENT_PARAM_NAMES,
  FUNCTION_RETURN_SHORTHANDS,
  type AllowedCallers,
  type CatalogMetadata,
  type CatalogModel,
  type ComponentDefinition,
  type ComponentParameterDefinition,
  type DataParameterDefinition,
  type DataTypeDefinition,
  type EnumPrimitiveValue,
  type EnumValueType,
  type FunctionDefinition,
  type FunctionReturnDefinition,
  type FunctionReturnShorthand,
  type ParameterDefinition,
  type SurfacePropertiesDefinition,
  type TypeDefinition,
  type TypeMeta,
} from './catalog_model.js';
import {isPlainRecord} from './format_validators.js';

type Obj = Record<string, unknown>;
type TD = TypeDefinition;
type Param = ComponentParameterDefinition;
type Opts = ModelToJsonSchemaOptions;
type RefResolver = (ref: string) => Obj | undefined;

const wset = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const DEFAULT_SCHEMA_URI = 'https://json-schema.org/draft/2020-12/schema';
/** Default relative URI for `common_types.json` `$ref`s. */
export const DEFAULT_COMMON_TYPES_URI = 'common_types.json';
const COMMON_REF_RE =
  /(?:^|\/)common_types\.json#\/(?:\$defs|definitions)\/([A-Za-z_][A-Za-z0-9_]*)$/;
const LOCAL_DEF_RE = /^#\/(?:\$defs|definitions)\/([A-Za-z_][A-Za-z0-9_]*)$/;
const STD_DEFS: Readonly<Record<string, Obj>> = {
  '0.8': V08_STANDARD_DEFS,
  '0.9': V09_STANDARD_DEFS,
  '0.9.1': V09_STANDARD_DEFS,
  '1.0': V10_STANDARD_DEFS,
};
const SKIPPED_LOCAL_DEFS = wset('anyComponent anyFunction theme ComponentCommon Checkable');
const DYNAMIC_BASES = wset('string number integer boolean enum array object');
const NON_SHORTHAND = wset(
  'type properties $ref allOf oneOf anyOf not enum const items patternProperties additionalProperties unevaluatedProperties if then else $defs definitions',
);
const UNTRANSLATABLE_KW =
  'patternProperties not dependentRequired dependentSchemas propertyNames exclusiveMinimum exclusiveMaximum multipleOf'.split(
    ' ',
  );
const COMMON_REF_KINDS: Readonly<Record<string, string>> = {
  dataBinding: 'DataBinding',
  functionCall: 'FunctionCall',
  childList: 'ChildList',
  action: 'Action',
  checkRule: 'CheckRule',
  accessibility: 'AccessibilityAttributes',
};
const COMMON_REF_TO_TYPE: Readonly<Record<string, TD>> = {
  DynamicString: {type: 'string', dynamic: true},
  DynamicNumber: {type: 'number', dynamic: true},
  DynamicBoolean: {type: 'boolean', dynamic: true},
  DynamicStringList: {type: 'array', items: {type: 'string'}, dynamic: true},
  DynamicValue: {type: 'any', dynamic: true, nullable: false},
  DataBinding: {type: 'dataBinding'},
  FunctionCall: {type: 'functionCall'},
  Child: {type: 'child'},
  ComponentId: {type: 'child'},
  ChildList: {type: 'childList'},
  TemplateChildList: {type: 'childList'},
  Action: {type: 'action'},
  CheckRule: {type: 'checkRule'},
  AccessibilityAttributes: {type: 'accessibility'},
};

/** Returns the common types definitions for a protocol version. */
export function standardDefsForVersion(version: string | undefined): Obj {
  if (version) {
    const key = toCanonicalVersion(version) ?? normalizeVersionString(version);
    if (key in STD_DEFS) return STD_DEFS[key];
    if (isAtLeastVersion(version, '1.0')) return V10_STANDARD_DEFS;
  }
  return V09_STANDARD_DEFS;
}

/** Returns the child-reference analysis options for a protocol version. @internal */
export const childRefOptionsForVersion = (version: string | undefined) =>
  isAtLeastVersion(version, '1.0')
    ? V10_CHILD_REF_OPTIONS
    : isAtLeastVersion(version, '0.9')
      ? V09_CHILD_REF_OPTIONS
      : V08_CHILD_REF_OPTIONS;

/** Builds a JSON Schema `oneOf` reference union (or `{not: {}}` when empty). @internal */
export function buildRefUnion(prefix: string, names: Iterable<string>, disc?: string): Obj {
  const esc = (t: string) => t.replace(/~/g, '~0').replace(/\//g, '~1');
  const oneOf = [...names].map(n => ({'$ref': `${prefix}${esc(n)}`}));
  if (!oneOf.length) return {'not': {}};
  return disc ? {'oneOf': oneOf, 'discriminator': {'propertyName': disc}} : {'oneOf': oneOf};
}

/** Zero-Zod, non-serialized JSON Schema layout hints attached in memory to model nodes. */
export interface SpecEmissionHint {
  readonly specShaped?: boolean;
  readonly plainZod?: boolean;
  readonly plainZodMixins?: readonly Param[];
  readonly closure?: 'additionalProperties' | 'unevaluatedProperties' | 'none';
  readonly requiredOrder?: readonly string[];
  readonly mixinRefs?: readonly string[];
  readonly inheritedProps?: ReadonlySet<string>;
  readonly extraKeywords?: Readonly<Obj>;
  readonly extraAllOf?: readonly Readonly<Obj>[];
  readonly rawRef?: string;
  readonly rawType?: 'null';
  readonly openAdditionalProperties?: boolean | TD;
  readonly hasComponentCommon?: boolean;
  readonly bareChecksKey?: boolean;
  readonly inlineStdMixins?: readonly ('catalogId' | 'metadata')[];
  readonly rawArgsSchema?: Readonly<Obj>;
  readonly rawNonObjectType?: TD;
}

const specHints = new WeakMap<object, SpecEmissionHint>();
/** Attaches internal JSON-Schema emission hints to a model node (in memory only). */
export const setSpecEmissionHint = <T extends object>(node: T, hint: SpecEmissionHint): T => {
  specHints.set(node, hint);
  return node;
};
/** Reads internal JSON-Schema emission hints attached to a model node, if any. */
export const getSpecEmissionHint = (node: unknown): SpecEmissionHint | undefined =>
  typeof node === 'object' && node !== null ? specHints.get(node) : undefined;

/** Deep-clones a JSON value. @internal */
export const cloneJson = <T>(v: T): T =>
  v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);

/** Deeply freezes a JSON value in place. @internal */
export function deepFreeze<V>(v: V): V {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const c of Object.values(v)) deepFreeze(c);
  }
  return v;
}

/** Internal helper returning a shallow copy omitting `undefined` entries. */
export function pickDefined<T extends Obj>(obj: T): Partial<T> {
  const out: Obj = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const strList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined;
const commonRefName = (ref: unknown) =>
  typeof ref === 'string' ? COMMON_REF_RE.exec(ref)?.[1] : undefined;
const localDefName = (ref: unknown) =>
  typeof ref === 'string' ? LOCAL_DEF_RE.exec(ref)?.[1] : undefined;
const readMeta = (s: Obj): TypeMeta =>
  pickDefined({
    description: str(s['description']),
    deprecated: bool(s['deprecated']),
    deprecatedReason: str(s['deprecatedReason']),
  });
const emitMeta = (t: TypeMeta): Obj =>
  pickDefined({
    'description': t.description,
    'deprecated': t.deprecated,
    'deprecatedReason': t.deprecatedReason,
  });
const hasUntranslatable = (s: Obj) =>
  s['type'] === 'null' || UNTRANSLATABLE_KW.some(k => Object.hasOwn(s, k) && s[k] !== undefined);
const subCtx = (ctx: ConvCtx): ConvCtx =>
  ctx.defaultClosedObjects ? {...ctx, defaultClosedObjects: false} : ctx;

/** Resolves an internal JSON Pointer (`#/...`) against `rootDoc`. @internal */
export function resolveJsonPointer(
  rootDoc: Readonly<Obj> | undefined,
  pointer: string,
): Obj | undefined {
  if (!rootDoc || !pointer.startsWith('#/')) return undefined;
  let cur: unknown = rootDoc;
  for (const raw of pointer.slice(2).split('/')) {
    const seg = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (isPlainRecord(cur) && Object.hasOwn(cur, seg)) cur = cur[seg];
    else return undefined;
  }
  return isPlainRecord(cur) ? cur : undefined;
}

/** Returns whether an object is a shorthand map of parameter names to subschemas. */
export function isShorthandParameterMap(s: unknown): boolean {
  if (!isPlainRecord(s)) return false;
  const entries = Object.entries(s);
  if (!entries.length || entries.some(([k]) => NON_SHORTHAND.has(k))) return false;
  return entries.every(([, v]) => isPlainRecord(v) || typeof v === 'boolean');
}

/** Extracts the raw argument schema from any function JSON Schema form (map, list, or shorthand). */
export function extractFunctionArgsRaw(rawFn: Readonly<Obj>): Obj | undefined {
  let props = isPlainRecord(rawFn['properties']) ? rawFn['properties'] : undefined;
  if (Array.isArray(rawFn['allOf'])) {
    for (const m of rawFn['allOf']) {
      if (isPlainRecord(m) && isPlainRecord(m['properties']))
        props = {...props, ...m['properties']};
    }
  }
  let args = props?.['args'] ?? rawFn['args'] ?? rawFn['parameters'];
  if (!args && props && !['call', '@call', 'function'].some(k => Object.hasOwn(props!, k)))
    args = rawFn;
  else if (isShorthandParameterMap(args)) {
    const extra = pickDefined({
      'required': rawFn['required'],
      'additionalProperties': rawFn['additionalProperties'],
    });
    args = {'type': 'object', 'properties': args, ...extra};
  }
  return isPlainRecord(args) ? args : undefined;
}

/** Returns whether a JSON Schema for function `args` requires at least one argument key. */
export function jsonSchemaRequiresArgs(
  schema: unknown,
  defs?: Readonly<Obj>,
  seen = new Set<string>(),
): boolean {
  if (!isPlainRecord(schema)) return false;
  if (Array.isArray(schema['required']) && schema['required'].length > 0) return true;
  if (typeof schema['minProperties'] === 'number' && schema['minProperties'] > 0) return true;
  const ref = schema['$ref'];
  if (typeof ref === 'string' && defs && ref.startsWith('#/$defs/') && !seen.has(ref)) {
    const t = resolveJsonPointer({'$defs': defs}, ref);
    if (t && jsonSchemaRequiresArgs(t, defs, new Set(seen).add(ref))) return true;
  }
  if (
    Array.isArray(schema['allOf']) &&
    schema['allOf'].some(x => jsonSchemaRequiresArgs(x, defs, seen))
  )
    return true;
  return ['oneOf', 'anyOf'].some(k => {
    const a = schema[k];
    return Array.isArray(a) && a.length > 0 && a.every(x => jsonSchemaRequiresArgs(x, defs, seen));
  });
}

const MAX_DISJOINT = 8;
const jtype = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function resolveDisjoint(s: unknown, resolve: RefResolver, depth: number): Obj | undefined {
  let node = s;
  for (let hops = 0; isPlainRecord(node) && typeof node['$ref'] === 'string'; hops++) {
    if (hops + depth > MAX_DISJOINT) return undefined;
    node = resolve(node['$ref']);
  }
  return isPlainRecord(node) ? node : undefined;
}

function reqKeysOf(s: Obj, resolve: RefResolver, depth: number): Set<string> {
  const keys = new Set(Array.isArray(s['required']) ? s['required'].map(String) : []);
  if (depth < MAX_DISJOINT && Array.isArray(s['allOf'])) {
    for (const m of s['allOf']) {
      const r = resolveDisjoint(m, resolve, depth + 1);
      if (r) for (const k of reqKeysOf(r, resolve, depth + 1)) keys.add(k);
    }
  }
  return keys;
}

/** Returns true when no JSON value can match both `a` and `b`. */
export function provablyDisjoint(a: unknown, b: unknown, resolve: RefResolver, depth = 0): boolean {
  if (depth > MAX_DISJOINT) return false;
  const [l, r] = [resolveDisjoint(a, resolve, depth), resolveDisjoint(b, resolve, depth)];
  if (!l || !r) return false;
  const typesOf = (s: Obj) => {
    const tp = s['type'];
    if (typeof tp === 'string' || Array.isArray(tp))
      return new Set(
        ([] as unknown[]).concat(tp).map(x => (x === 'integer' ? 'number' : String(x))),
      );
    if (Object.hasOwn(s, 'const')) return new Set([jtype(s['const'])]);
    return Array.isArray(s['enum']) ? new Set(s['enum'].map(jtype)) : undefined;
  };
  const valsOf = (s: Obj) => {
    const v = Object.hasOwn(s, 'const')
      ? [s['const']]
      : Array.isArray(s['enum'])
        ? s['enum']
        : undefined;
    return v && !v.some(x => typeof x === 'object' && x !== null)
      ? v.map(x => JSON.stringify(x))
      : undefined;
  };
  const [lt, rt] = [typesOf(l), typesOf(r)];
  if (lt && rt && ![...lt].some(x => rt.has(x))) return true;
  const [lv, rv] = [valsOf(l), valsOf(r)];
  if (lv && rv && !lv.some(v => rv.includes(v))) return true;
  if (lt?.size !== 1 || !lt.has('object') || rt?.size !== 1 || !rt.has('object')) return false;
  const [lr, rr] = [reqKeysOf(l, resolve, depth), reqKeysOf(r, resolve, depth)];
  const closed = (s: Obj) =>
    s['additionalProperties'] === false && !Object.hasOwn(s, 'patternProperties')
      ? new Set(isPlainRecord(s['properties']) ? Object.keys(s['properties']) : [])
      : undefined;
  const [lc, rc] = [closed(l), closed(r)];
  if ((lc && [...rr].some(k => !lc.has(k))) || (rc && [...lr].some(k => !rc.has(k)))) return true;
  const prop = (s: Obj, k: string) =>
    isPlainRecord(s['properties']) ? s['properties'][k] : undefined;
  return [...lr].some(
    k => rr.has(k) && provablyDisjoint(prop(l, k), prop(r, k), resolve, depth + 1),
  );
}

/** Returns true if `v` is a finite primitive valid in a canonical enum. */
export const isEnumPrimitive = (v: unknown): v is EnumPrimitiveValue =>
  typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';

/** Infers a uniform primitive enum value type, if all entries share one JS type. */
export function inferEnumValueType(
  values: readonly EnumPrimitiveValue[],
): EnumValueType | undefined {
  const f = values.length ? typeof values[0] : undefined;
  return (f === 'string' || f === 'number' || f === 'boolean') && values.every(v => typeof v === f)
    ? f
    : undefined;
}

function hasCompOnly(t: TD): boolean {
  if (COMPONENT_ONLY_TYPE_KINDS.has(t.type)) return true;
  if (t.type === 'array') return Boolean(t.items && hasCompOnly(t.items));
  if (t.type === 'object') {
    const a = t.additionalProperties;
    return Boolean(t.properties?.some(hasCompOnly)) || (typeof a === 'object' && hasCompOnly(a));
  }
  return t.type === 'union' && t.variants.some(hasCompOnly);
}

/** Child-ref naming options accepted by {@link jsonSchemaToTypeDef}. */
export interface JsonSchemaChildRefOptions {
  readonly childRefNames: ReadonlySet<string>;
  readonly childListRefNames: ReadonlySet<string>;
}

/** Options for {@link jsonSchemaToTypeDef}. */
export interface JsonSchemaToTypeDefOptions {
  readonly childRefOptions?: JsonSchemaChildRefOptions;
  readonly localDefs?: Readonly<Obj>;
  readonly rootDoc?: Readonly<Obj>;
  readonly defaultClosedObjects?: boolean;
}

/** Extracts the trailing segment of a `$ref` fragment. */
export function refFragmentName(ref: unknown): string {
  if (typeof ref !== 'string' || !ref) return '';
  const h = ref.lastIndexOf('#');
  return (h !== -1 ? ref.slice(h + 1) : ref).split('/').filter(Boolean).pop() ?? '';
}

type ConvCtx = {
  readonly rawDefs: Readonly<Obj>;
  readonly rootDoc?: Readonly<Obj>;
  readonly localTypes: Map<string, DataTypeDefinition>;
  readonly convertingDefs: Set<string>;
  readonly childRefOptions?: JsonSchemaChildRefOptions;
  readonly defaultClosedObjects?: boolean;
};

/** Maps a standard `common_types.json` definition name to its canonical {@link TypeDefinition}. */
export const convertCommonRef = (defName: string, meta: TypeMeta): TD | undefined =>
  COMMON_REF_TO_TYPE[defName] ? ({...COMMON_REF_TO_TYPE[defName], ...meta} as TD) : undefined;

const convertAddl = (raw: unknown, allowComp: boolean, ctx: ConvCtx): boolean | TD | undefined =>
  typeof raw === 'boolean'
    ? raw
    : isPlainRecord(raw)
      ? convertNode(raw, allowComp, ctx)
      : undefined;

function extractFormatList(rawList: unknown): string[] | undefined {
  if (!Array.isArray(rawList) || !rawList.length) return undefined;
  const fmts: string[] = [];
  for (const item of rawList) {
    if (!isPlainRecord(item) || typeof item['format'] !== 'string') return undefined;
    if (Object.keys(item).some(k => k !== 'format' && !(k === 'type' && item['type'] === 'string')))
      return undefined;
    fmts.push(item['format']);
  }
  return fmts;
}

/** Extracts conditional `if: {type: 'string'} / then: {format | oneOf}` formats. */
export function extractConditionalFormats(b: Obj): string[] | undefined {
  const [ifO, thenO] = [b['if'], b['then']];
  if (!isPlainRecord(ifO) || ifO['type'] !== 'string' || !isPlainRecord(thenO)) return undefined;
  return typeof thenO['format'] === 'string'
    ? [thenO['format']]
    : extractFormatList(thenO['oneOf'] ?? thenO['anyOf']);
}

/** Extracts a single `anyOf: [{required: [k]}...]` at-least-one-of property group. */
export function extractSingleAtLeastOneOfGroup(anyOf: unknown): string[] | undefined {
  if (!Array.isArray(anyOf) || !anyOf.length) return undefined;
  const group: string[] = [];
  for (const b of anyOf) {
    if (!isPlainRecord(b) || Object.keys(b).length !== 1) return undefined;
    const req = b['required'];
    if (!Array.isArray(req) || req.length !== 1 || typeof req[0] !== 'string') return undefined;
    group.push(req[0]);
  }
  return group;
}

function extractAtLeastOneOf(s: Obj): string[][] | undefined {
  const groups: string[][] = [];
  const direct = extractSingleAtLeastOneOfGroup(s['anyOf']);
  if (direct) groups.push(direct);
  for (const b of Array.isArray(s['allOf']) ? s['allOf'] : []) {
    if (isPlainRecord(b) && Object.keys(b).length === 1 && Object.hasOwn(b, 'anyOf')) {
      const g = extractSingleAtLeastOneOfGroup(b['anyOf']);
      if (g) groups.push(g);
    }
  }
  return groups.length ? groups : undefined;
}

const isBindingObj = (t: TD): boolean =>
  t.type === 'object' &&
  t.properties?.length === 1 &&
  Boolean(t.properties[0].required) &&
  (t.properties[0].name === 'path' || t.properties[0].name === '@path');
const isCallObj = (t: TD): boolean =>
  t.type === 'object' &&
  Boolean(t.properties?.some(p => (p.name === 'call' || p.name === '@call') && p.required));

function collapseDynamicUnion(
  variants: TD[],
  meta: TypeMeta,
  localTypes: ReadonlyMap<string, DataTypeDefinition>,
): TD | undefined {
  let [hasBind, hasCall] = [false, false];
  const nonBind: TD[] = [];
  const inspect = (t: TD, seen: Set<string>): boolean => {
    if (t.type === 'dataBinding' || isBindingObj(t)) return (hasBind = true);
    if (t.type === 'functionCall' || isCallObj(t)) return (hasCall = true);
    if (t.type === 'ref' && !seen.has(t.ref) && localTypes.has(t.ref)) {
      seen.add(t.ref);
      const ok = inspect(localTypes.get(t.ref)!, seen);
      seen.delete(t.ref);
      return ok;
    }
    if (t.type === 'union') {
      const saved = nonBind.length;
      if (t.variants.every(v => inspect(v, seen))) return true;
      nonBind.length = saved;
    }
    return false;
  };
  for (const v of variants) if (!inspect(v, new Set())) nonBind.push(v);
  if (hasBind && hasCall && nonBind.length === 1 && DYNAMIC_BASES.has(nonBind[0].type)) {
    return {...nonBind[0], dynamic: true, ...meta} as TD;
  }
  return undefined;
}

function convertProps<T extends Param>(
  entries: Iterable<[string, unknown]>,
  reqSet: ReadonlySet<string>,
  allowComp: boolean,
  ctx: ConvCtx,
): T[] {
  const child = subCtx(ctx);
  const out: T[] = [];
  for (const [name, propRaw] of entries) {
    const req = reqSet.has(name) ? {required: true} : {};
    out.push({name, ...req, ...convertNode(propRaw, allowComp, child)} as T);
  }
  return out;
}

function convertAllOf(raw: Obj, allowComp: boolean, ctx: ConvCtx, meta: TypeMeta): TD | undefined {
  const branches = (raw['allOf'] as unknown[]).filter(isPlainRecord);
  if (branches.length === 2) {
    for (const [a, b] of [
      [branches[0], branches[1]],
      [branches[1], branches[0]],
    ] as const) {
      const rName = commonRefName(a['$ref']);
      const fmts = rName === 'DynamicString' ? extractConditionalFormats(b) : undefined;
      if (fmts)
        return {type: 'string', dynamic: true, format: fmts.length === 1 ? fmts[0] : fmts, ...meta};
      const ret = isPlainRecord(b['properties']) ? b['properties']['returnType'] : undefined;
      if (rName === 'FunctionCall' && isPlainRecord(ret) && typeof ret['const'] === 'string')
        return {type: 'functionCall', ...meta};
    }
  }
  if (branches.length === 1 && raw['type'] !== 'object' && !isPlainRecord(raw['properties'])) {
    return {...convertNode(branches[0], allowComp, ctx), ...meta};
  }
  if (!branches.length || extractAtLeastOneOf(raw)) return undefined;
  const resolveLocal = (t: TD, seen = new Set<string>()): TD | undefined => {
    let cur = t;
    while (cur.type === 'ref' || (cur.type === 'union' && cur.variants.length === 1)) {
      if (cur.type === 'union') {
        cur = cur.variants[0];
        continue;
      }
      if (ctx.convertingDefs.has(cur.ref) || seen.has(cur.ref)) return undefined;
      seen.add(cur.ref);
      const target = ctx.localTypes.get(cur.ref);
      if (!target) return cur;
      cur = target;
    }
    return cur;
  };
  const resolved: TD[] = [];
  for (const b of branches) {
    const c = resolveLocal(convertNode(b, allowComp, ctx));
    if (c?.type === 'rawJsonSchema')
      return {type: 'rawJsonSchema', schema: cloneJson(raw), ...meta};
    if (c) resolved.push(c);
  }
  let [direct, rank]: [TD | undefined, number] = [undefined, 0];
  for (const c of resolved) {
    const p0 = c.type === 'object' && c.properties?.length === 1 ? c.properties[0] : undefined;
    const isPath = Boolean(p0?.name === '@path' && p0.required);
    let r = 0;
    if (c.type === 'childList') r = 3;
    else if (c.type === 'child') r = 2;
    else if (c.type === 'dataBinding' || c.type === 'functionCall' || c.type === 'action' || isPath)
      r = 1;
    if (r > rank) [direct, rank] = [isPath ? {type: 'dataBinding'} : c, r];
  }
  if (direct) return {...direct, ...meta};
  if (isPlainRecord(raw['properties']))
    resolved.push(convertNode({...raw, allOf: undefined}, allowComp, ctx));
  const [merged, groups] = [new Map<string, Param>(), [] as string[][]];
  let addl: boolean | TD | undefined;
  let anyClosed = raw['additionalProperties'] === false || raw['unevaluatedProperties'] === false;
  for (const c of resolved) {
    if (c.type !== 'object') continue;
    for (const p of c.properties ?? []) merged.set(p.name, p);
    for (const g of c.atLeastOneOf ?? []) groups.push([...g]);
    if (c.additionalProperties === false) anyClosed = true;
    else if (c.additionalProperties === true) addl = true;
    else if (typeof c.additionalProperties === 'object' && addl !== true)
      addl = c.additionalProperties;
  }
  if (merged.size || addl !== undefined || anyClosed) {
    const props = merged.size ? {properties: [...merged.values()]} : {};
    const al = groups.length ? {atLeastOneOf: groups} : {};
    return {
      type: 'object',
      ...props,
      ...al,
      additionalProperties: anyClosed ? false : (addl ?? !ctx.defaultClosedObjects),
      ...meta,
    };
  }
  const first = resolved.find(c => c.type !== 'any');
  return first ? {...first, ...meta} : undefined;
}

function convertNode(raw: unknown, allowComp: boolean, ctx: ConvCtx): TD {
  if (!isPlainRecord(raw)) return {type: 'any', dynamic: true, nullable: true};
  if (isShorthandParameterMap(raw))
    return convertNode({'type': 'object', 'properties': raw}, allowComp, ctx);
  const meta = readMeta(raw);
  const rawRef = str(raw['$ref']);

  if (ctx.childRefOptions && rawRef) {
    const frag = refFragmentName(rawRef);
    if (frag && ctx.childRefOptions.childListRefNames.has(frag))
      return {type: 'childList', ...meta};
    if (frag && ctx.childRefOptions.childRefNames.has(frag)) return {type: 'child', ...meta};
  }
  const cRef = commonRefName(rawRef);
  const cMapped = cRef ? convertCommonRef(cRef, meta) : undefined;
  if (cMapped) return cMapped;

  const lRef = localDefName(rawRef);
  if (lRef && Object.hasOwn(ctx.rawDefs, lRef)) {
    if (!SKIPPED_LOCAL_DEFS.has(lRef) && isValidUax31Identifier(lRef)) {
      const def = Object.hasOwn(raw, 'default') ? {default: raw['default']} : {};
      const refNode: TD = {type: 'ref', ref: lRef, ...def, ...meta};
      if (ctx.convertingDefs.has(lRef)) return refNode;
      if (!ctx.localTypes.has(lRef)) {
        ctx.convertingDefs.add(lRef);
        const conv = convertNode(ctx.rawDefs[lRef], true, ctx);
        ctx.convertingDefs.delete(lRef);
        if (!hasCompOnly(conv) && conv.type !== 'rawJsonSchema')
          ctx.localTypes.set(lRef, conv as DataTypeDefinition);
      }
      if (ctx.localTypes.has(lRef)) return refNode;
    }
    if (!ctx.convertingDefs.has(lRef)) {
      ctx.convertingDefs.add(lRef);
      const inline = convertNode(ctx.rawDefs[lRef], allowComp, ctx);
      ctx.convertingDefs.delete(lRef);
      return {...inline, ...meta};
    }
  } else if (rawRef?.startsWith('#/')) {
    const ptrTarget = ctx.rootDoc ? resolveJsonPointer(ctx.rootDoc, rawRef) : undefined;
    if (ptrTarget && !ctx.convertingDefs.has(rawRef)) {
      ctx.convertingDefs.add(rawRef);
      const inline = convertNode(ptrTarget, allowComp, ctx);
      ctx.convertingDefs.delete(rawRef);
      return {...inline, ...meta};
    }
    const common = lRef ? convertCommonRef(lRef, meta) : undefined;
    return common ?? {type: 'rawJsonSchema', schema: cloneJson(raw), ...meta};
  }

  if (Array.isArray(raw['allOf'])) {
    const merged = convertAllOf(raw, allowComp, ctx, meta);
    if (merged) return merged;
  }
  if (hasUntranslatable(raw)) return {type: 'rawJsonSchema', schema: cloneJson(raw), ...meta};
  if (Object.hasOwn(raw, 'const') && (raw['const'] === null || isEnumPrimitive(raw['const']))) {
    return {type: 'const', value: raw['const'], ...meta};
  }
  if (Array.isArray(raw['enum']) && raw['enum'].length) {
    const values = raw['enum'].filter(isEnumPrimitive);
    if (values.length === raw['enum'].length) {
      const rt = raw['type'];
      const vt =
        rt === 'string' || rt === 'number' || rt === 'boolean' ? rt : inferEnumValueType(values);
      const def = isEnumPrimitive(raw['default']) ? raw['default'] : undefined;
      return {type: 'enum', values, ...pickDefined({valueType: vt, default: def}), ...meta};
    }
  }

  const multiFmts =
    raw['type'] === 'string' ? extractFormatList(raw['oneOf'] ?? raw['anyOf']) : undefined;
  const isObjAny = raw['type'] === 'object' || isPlainRecord(raw['properties']);
  let unionKey: 'oneOf' | 'anyOf' | undefined;
  if (!multiFmts) {
    if (Array.isArray(raw['oneOf']) && !isPlainRecord(raw['properties'])) unionKey = 'oneOf';
    else if (Array.isArray(raw['anyOf']) && !isObjAny) unionKey = 'anyOf';
  }
  if (unionKey) {
    const variants = (raw[unionKey] as unknown[]).map(x => convertNode(x, allowComp, ctx));
    const dyn = collapseDynamicUnion(variants, meta, ctx.localTypes);
    if (dyn) return dyn;
    const def = Object.hasOwn(raw, 'default') ? {default: raw['default']} : {};
    return {type: 'union', variants, exclusive: unionKey === 'oneOf', ...def, ...meta} as TD;
  }

  if (Array.isArray(raw['type'])) {
    const nonNull = (strList(raw['type']) ?? []).filter(x => x !== 'null');
    if (nonNull.length > 1) {
      const {'description': _d, ...rest} = raw;
      const variants = nonNull.map(t => convertNode({...rest, 'type': t}, allowComp, ctx));
      return {type: 'union', variants, exclusive: true, ...meta} as TD;
    }
    if (nonNull.length === 1) return convertNode({...raw, 'type': nonNull[0]}, allowComp, ctx);
  }

  let schemaType = str(raw['type']);
  if (!schemaType) {
    if (isPlainRecord(raw['properties']) || Object.hasOwn(raw, 'additionalProperties'))
      schemaType = 'object';
    else if (Object.hasOwn(raw, 'items')) schemaType = 'array';
  }
  const child = subCtx(ctx);

  switch (schemaType) {
    case 'string': {
      const format = multiFmts
        ? multiFmts.length === 1
          ? multiFmts[0]
          : multiFmts
        : str(raw['format']);
      const extra = pickDefined({
        format,
        pattern: str(raw['pattern']),
        minLength: num(raw['minLength']),
        maxLength: num(raw['maxLength']),
        default: str(raw['default']),
      });
      return {type: 'string', ...extra, ...meta};
    }
    case 'number':
    case 'integer': {
      const extra = pickDefined({
        min: num(raw['minimum']),
        max: num(raw['maximum']),
        default: num(raw['default']),
      });
      return {type: schemaType, ...extra, ...meta};
    }
    case 'boolean':
      return {type: 'boolean', ...pickDefined({default: bool(raw['default'])}), ...meta};
    case 'array': {
      const items =
        raw['items'] !== undefined ? convertNode(raw['items'], allowComp, child) : undefined;
      const def = Array.isArray(raw['default']) ? [...raw['default']] : undefined;
      const extra = pickDefined({
        items,
        minItems: num(raw['minItems']),
        maxItems: num(raw['maxItems']),
        uniqueItems: bool(raw['uniqueItems']),
        default: def,
      });
      return {type: 'array', ...extra, ...meta} as TD;
    }
    case 'object': {
      const reqSet = new Set(strList(raw['required']) ?? []);
      const properties = isPlainRecord(raw['properties'])
        ? convertProps(Object.entries(raw['properties']), reqSet, allowComp, ctx)
        : undefined;
      const extraRule = Object.hasOwn(raw, 'additionalProperties')
        ? raw['additionalProperties']
        : raw['unevaluatedProperties'];
      const additionalProperties =
        convertAddl(extraRule, allowComp, child) ?? !ctx.defaultClosedObjects;
      const def = isPlainRecord(raw['default']) ? raw['default'] : undefined;
      const extra = pickDefined({
        properties,
        additionalProperties,
        atLeastOneOf: extractAtLeastOneOf(raw),
        default: def,
      });
      return {type: 'object', ...extra, ...meta} as TD;
    }
    default: {
      const def = Object.hasOwn(raw, 'default') ? {default: raw['default']} : {};
      return {type: 'any', nullable: true, ...def, ...meta};
    }
  }
}

/** Converts a standalone raw JSON Schema fragment into a canonical {@link TypeDefinition}. */
export function jsonSchemaToTypeDef(
  raw: unknown,
  options: JsonSchemaToTypeDefOptions = {},
): {readonly type: TD; readonly types?: Readonly<Record<string, DataTypeDefinition>>} {
  const rootDefs = isPlainRecord(options.rootDoc?.['$defs'])
    ? (options.rootDoc['$defs'] as Obj)
    : {};
  const ctx: ConvCtx = {
    rawDefs: options.localDefs ?? rootDefs,
    rootDoc: options.rootDoc,
    localTypes: new Map(),
    convertingDefs: new Set(),
    childRefOptions: options.childRefOptions,
    defaultClosedObjects: options.defaultClosedObjects,
  };
  const type = convertNode(raw, true, ctx);
  return ctx.localTypes.size ? {type, types: Object.fromEntries(ctx.localTypes)} : {type};
}

function collectComponentParts(schema: Obj, rawDefs: Readonly<Obj>) {
  let checkable = false;
  let bareChecksKey = false;
  let hasComponentCommon = false;
  const inlineStdMixins = new Set<'catalogId' | 'metadata'>();
  let description = str(schema['description']);
  const properties = new Map<string, Obj>();
  const required = new Set<string>();
  const atLeastOneOf: string[][] = [];
  const visited = new Set<unknown>();
  const refKind = (r: unknown) => commonRefName(r) ?? localDefName(r);
  const addProps = (propsObj: Obj, overwrite: boolean): void => {
    const hasId = Object.hasOwn(propsObj, 'id');
    for (const [key, ps] of Object.entries(propsObj)) {
      if (FORBIDDEN_COMPONENT_PARAM_NAMES.has(key)) {
        if (key === '@checks') checkable = true;
        continue;
      }
      if (!isPlainRecord(ps)) continue;
      if (
        hasId &&
        key === 'catalogId' &&
        ps['type'] === 'string' &&
        (!Object.hasOwn(propsObj, 'component') ||
          ps['description'] ===
            'The catalog ID for this component, overriding any surface-level default catalogId.')
      ) {
        inlineStdMixins.add('catalogId');
        continue;
      }
      const pProps = isPlainRecord(ps['properties']) ? ps['properties'] : undefined;
      if (hasId && key === 'metadata' && ps['type'] === 'object' && pProps) {
        const mk = Object.keys(pProps);
        if (mk.length === 1 && mk[0] === 'extensions') {
          inlineStdMixins.add('metadata');
          continue;
        }
      }
      const itemRef = isPlainRecord(ps['items']) ? refKind(ps['items']['$ref']) : undefined;
      if (key === 'checks' && ps['type'] === 'array' && itemRef === 'CheckRule') {
        [checkable, bareChecksKey] = [true, true];
        continue;
      }
      if (key === 'accessibility' && refKind(ps['$ref']) === 'AccessibilityAttributes') continue;
      if (overwrite || !properties.has(key)) properties.set(key, ps);
    }
  };
  const visit = (node: unknown): void => {
    if (!isPlainRecord(node) || visited.has(node)) return;
    visited.add(node);
    const rk = refKind(node['$ref']);
    if (rk === 'Checkable') return void (checkable = true);
    if (rk === 'ComponentCommon') return void (hasComponentCommon = true);
    const lRef = localDefName(node['$ref']);
    if (lRef && Object.hasOwn(rawDefs, lRef)) return visit(rawDefs[lRef]);
    description ??= str(node['description']);
    const allOf = Array.isArray(node['allOf']) ? node['allOf'].filter(isPlainRecord) : [];
    const hasComp = (s: Obj) =>
      isPlainRecord(s['properties']) && Object.hasOwn(s['properties'], 'component');
    const withComp = allOf.filter(hasComp);
    const otherInline = allOf.filter(s => typeof s['$ref'] !== 'string' && !withComp.includes(s));
    const refs = allOf.filter(s => typeof s['$ref'] === 'string');
    const own = isPlainRecord(node['properties']) ? node['properties'] : undefined;
    const deferOwn = Boolean(
      own && !Object.hasOwn(own, 'component') && (withComp.length || otherInline.length),
    );
    if (own && !deferOwn) addProps(own, false);
    for (const s of [...withComp, ...otherInline]) visit(s);
    if (own && deferOwn) addProps(own, true);
    for (const s of refs) visit(s);
    for (const r of strList(node['required']) ?? [])
      if (!FORBIDDEN_COMPONENT_PARAM_NAMES.has(r)) required.add(r);
    const g = extractSingleAtLeastOneOfGroup(node['anyOf']);
    if (g) atLeastOneOf.push(g);
  };
  visit(schema);
  return {
    checkable,
    bareChecksKey,
    hasComponentCommon,
    inlineStdMixins: [...inlineStdMixins],
    description,
    properties,
    required,
    atLeastOneOf,
  };
}

function convertComponentSchema(name: string, schema: Obj, ctx: ConvCtx): ComponentDefinition {
  const p = collectComponentParts(schema, ctx.rawDefs);
  const parameters = convertProps(p.properties, p.required, true, ctx);
  const metadata = isPlainRecord(schema['metadata'])
    ? (schema['metadata'] as CatalogMetadata)
    : undefined;
  const fields = pickDefined({
    description: p.description,
    checkable: p.checkable || undefined,
    parameters: parameters.length ? parameters : undefined,
    atLeastOneOf: p.atLeastOneOf.length ? p.atLeastOneOf : undefined,
    allowedParents: strList(schema['allowedParents']),
    allowedChildren: strList(schema['allowedChildren']),
    metadata,
    deprecated: bool(schema['deprecated']),
    deprecatedReason: str(schema['deprecatedReason']),
  });
  const comp: ComponentDefinition = {name, ...fields};
  const openRule = schema['unevaluatedProperties'] ?? schema['additionalProperties'];
  const openAddl = openRule === false ? undefined : convertAddl(openRule, true, ctx);
  const hint = pickDefined({
    openAdditionalProperties: openAddl,
    hasComponentCommon: p.hasComponentCommon || undefined,
    bareChecksKey: p.bareChecksKey || undefined,
    inlineStdMixins: p.inlineStdMixins.length ? p.inlineStdMixins : undefined,
  });
  if (Object.keys(hint).length) setSpecEmissionHint(comp, hint);
  return comp;
}

function convertFunctionSchema(name: string, rawFn: Obj, ctx: ConvCtx): FunctionDefinition {
  const fnProps = isPlainRecord(rawFn['properties']) ? rawFn['properties'] : undefined;
  const field = (k: string) =>
    rawFn[k] ?? (isPlainRecord(fnProps?.[k]) ? fnProps[k]['const'] : undefined);
  const rawRet = field('returnType');
  let returnType: FunctionReturnDefinition = 'any';
  if (typeof rawRet === 'string' && FUNCTION_RETURN_SHORTHANDS.has(rawRet))
    returnType = rawRet as FunctionReturnShorthand;
  else if (isPlainRecord(rawRet))
    returnType = convertNode(rawRet, false, ctx) as DataTypeDefinition;
  const rc = field('allowedCallers');
  const callers =
    rc === 'rendererOnly' || rc === 'agentOnly' || rc === 'rendererOrAgent'
      ? (rc as AllowedCallers)
      : undefined;
  const argsSchema = extractFunctionArgsRaw(rawFn);
  let parameters: DataParameterDefinition[] | undefined;
  let atLeastOneOf: string[][] | undefined;
  let additionalParameters: boolean | DataTypeDefinition | undefined;
  let needsRaw = false;
  if (argsSchema) {
    let conv = convertNode(argsSchema, false, {...ctx, defaultClosedObjects: true});
    const seen = new Set<string>();
    while (conv.type === 'ref' && !seen.has(conv.ref) && ctx.localTypes.has(conv.ref)) {
      seen.add(conv.ref);
      conv = ctx.localTypes.get(conv.ref)!;
    }
    if (conv.type === 'object') {
      parameters = conv.properties as DataParameterDefinition[] | undefined;
      atLeastOneOf = conv.atLeastOneOf as string[][] | undefined;
      const a = conv.additionalProperties;
      if (a === true || typeof a === 'object')
        additionalParameters = a as boolean | DataTypeDefinition;
    } else needsRaw = true;
    const rawAddl = argsSchema['unevaluatedProperties'] ?? argsSchema['additionalProperties'];
    if (additionalParameters === undefined && rawAddl !== false) {
      additionalParameters = convertAddl(rawAddl, false, ctx) as
        | boolean
        | DataTypeDefinition
        | undefined;
    }
  }
  const fields = pickDefined({
    allowedCallers: callers,
    requiresUserActivation: field('requiresUserActivation') === true || undefined,
    parameters: parameters?.length ? parameters : undefined,
    atLeastOneOf: atLeastOneOf?.length ? atLeastOneOf : undefined,
    additionalParameters,
  });
  const fnDef: FunctionDefinition = {name, returnType, ...readMeta(rawFn), ...fields};
  if (argsSchema && (needsRaw || hasUntranslatable(argsSchema)))
    setSpecEmissionHint(fnDef, {rawArgsSchema: cloneJson(argsSchema)});
  return fnDef;
}

function convertTheme(rawTheme: unknown, ctx: ConvCtx): SurfacePropertiesDefinition | undefined {
  if (!isPlainRecord(rawTheme)) return undefined;
  const isWrap = rawTheme['type'] === 'object' || isPlainRecord(rawTheme['properties']);
  const propsObj = isWrap
    ? isPlainRecord(rawTheme['properties'])
      ? rawTheme['properties']
      : {}
    : rawTheme;
  const entries = Object.entries(propsObj).filter(([n]) => isValidUax31Identifier(n));
  const reqSet = new Set(isWrap ? (strList(rawTheme['required']) ?? []) : []);
  const properties = convertProps<DataParameterDefinition>(entries, reqSet, false, ctx);
  const rawAddl = isWrap ? convertAddl(rawTheme['additionalProperties'], false, ctx) : undefined;
  const addl = rawAddl as boolean | DataTypeDefinition | undefined;
  const out = pickDefined({
    description: str(rawTheme['description']),
    properties: properties.length ? properties : undefined,
    additionalProperties: addl,
  });
  return Object.keys(out).length ? out : undefined;
}

/** Options for {@link jsonSchemaToModel}. */
export interface JsonSchemaToModelOptions {
  readonly protocolVersion?: string;
  readonly catalogId?: string;
}

/** Converts a legacy A2UI JSON Schema catalog document into a canonical {@link CatalogModel}. */
export function jsonSchemaToModel(rawDoc: Obj, options?: JsonSchemaToModelOptions): CatalogModel {
  if (!isPlainRecord(rawDoc))
    throw new A2uiCatalogError('Catalog JSON Schema document must be an object.');
  const catalogId =
    options?.catalogId ?? (str(rawDoc['catalogId']) || str(rawDoc['$id']) || undefined);
  if (!catalogId) throw new A2uiCatalogError('Catalog JSON Schema document is missing catalogId.');
  const protocolVersion = options?.protocolVersion ?? str(rawDoc['protocolVersion']) ?? '0.9';
  const rawDefs = isPlainRecord(rawDoc['$defs'])
    ? rawDoc['$defs']
    : isPlainRecord(rawDoc['definitions'])
      ? rawDoc['definitions']
      : {};
  const ctx: ConvCtx = {rawDefs, rootDoc: rawDoc, localTypes: new Map(), convertingDefs: new Set()};
  const components = isPlainRecord(rawDoc['components'])
    ? Object.entries(rawDoc['components'])
        .filter(([n, r]) => n !== 'Surface' && isPlainRecord(r))
        .map(([n, r]) => convertComponentSchema(n, r as Obj, ctx))
    : [];
  const fnsRaw = rawDoc['functions'];
  const rawFns: Array<[string, Obj]> = Array.isArray(fnsRaw)
    ? fnsRaw
        .filter((r): r is Obj => isPlainRecord(r) && typeof r['name'] === 'string')
        .map(r => [r['name'] as string, r])
    : isPlainRecord(fnsRaw)
      ? Object.entries(fnsRaw).filter((e): e is [string, Obj] => isPlainRecord(e[1]))
      : [];
  const functions = rawFns.map(([n, r]) => convertFunctionSchema(n, r, ctx));
  const rawTheme = rawDoc['theme'] ?? rawDoc['themeSchema'] ?? rawDoc['styles'] ?? rawDefs['theme'];
  const metadata = isPlainRecord(rawDoc['metadata'])
    ? (rawDoc['metadata'] as CatalogMetadata)
    : undefined;
  const fields = pickDefined({
    title: str(rawDoc['title']),
    description: str(rawDoc['description']),
    instructions: str(rawDoc['instructions']),
    metadata,
    types: ctx.localTypes.size ? Object.fromEntries(ctx.localTypes) : undefined,
    surfaceProperties: convertTheme(rawTheme, ctx),
    components: components.length ? components : undefined,
    functions: functions.length ? functions : undefined,
  });
  return {formatVersion: CATALOG_DOCUMENT_FORMAT_VERSION, catalogId, protocolVersion, ...fields};
}

/** Options controlling {@link modelToJsonSchema} output layout. */
export interface ModelToJsonSchemaOptions {
  readonly protocolVersion?: string;
  readonly commonTypesUri?: string;
  readonly schemaUri?: string;
  readonly schemaId?: string;
  readonly functionsLayout?: 'map' | 'list';
  readonly localDefs?: Readonly<Obj>;
}

const rewriteRefs = (v: unknown, uri: string): unknown => {
  if (Array.isArray(v)) return v.map(x => rewriteRefs(x, uri));
  if (!isPlainRecord(v)) return v;
  const out: Obj = {};
  for (const [k, val] of Object.entries(v)) {
    out[k] =
      k === '$ref' && typeof val === 'string' && val.startsWith('#/$defs/')
        ? `${uri}${val}`
        : rewriteRefs(val, uri);
  }
  return out;
};

function makeDisjointResolver(options: Opts, commonUri: string): RefResolver {
  const stdDefs = standardDefsForVersion(options.protocolVersion ?? '1.0');
  const [cache, prefix] = [new Map<string, Obj>(), `${commonUri}#/$defs/`];
  return (ref: string) => {
    if (ref.startsWith('#/$defs/')) {
      const local = options.localDefs?.[ref.slice('#/$defs/'.length)];
      return isPlainRecord(local) ? local : undefined;
    }
    if (!ref.startsWith(prefix)) return undefined;
    const name = ref.slice(prefix.length);
    if (name.includes('/') || !Object.hasOwn(stdDefs, name)) return undefined;
    let hit = cache.get(name);
    if (!hit && isPlainRecord(stdDefs[name]))
      cache.set(name, (hit = rewriteRefs(stdDefs[name], commonUri) as Obj));
    return hit;
  };
}

type ObjBodyOpts = {
  initialProps?: Obj;
  initialRequired?: string[];
  emitEmptyProps?: boolean;
  additionalRule?: boolean | TD;
  defaultClosed?: boolean;
  closedKeyword?: 'additionalProperties' | 'unevaluatedProperties' | 'none';
  requiredOrder?: readonly string[];
  omitKeys?: ReadonlySet<string>;
};

function buildObjectSchemaBody(
  properties: readonly ParameterDefinition[] | undefined,
  atLeastOneOf: readonly (readonly string[])[] | undefined,
  options: Opts,
  opts: ObjBodyOpts = {},
): Obj {
  const [props, ownReq]: [Obj, string[]] = [{...opts.initialProps}, []];
  for (const p of properties ?? []) {
    if (opts.omitKeys?.has(p.name)) continue;
    props[p.name] = typeDefinitionToJsonSchema(p, options);
    if (p.required) ownReq.push(p.name);
  }
  const order = opts.requiredOrder;
  const ordered = order
    ? [...order.filter(k => ownReq.includes(k)), ...ownReq.filter(k => !order.includes(k))]
    : ownReq;
  const required = [...(opts.initialRequired ?? []), ...ordered];
  const hasProps = opts.emitEmptyProps || Object.keys(props).length > 0;
  const obj: Obj = {'type': 'object'};
  if (hasProps) obj['properties'] = props;
  if (required.length) obj['required'] = required;
  if (atLeastOneOf?.length === 1) obj['anyOf'] = atLeastOneOf[0].map(k => ({'required': [k]}));
  else if (atLeastOneOf && atLeastOneOf.length > 1) {
    obj['allOf'] = atLeastOneOf.map(g => ({'anyOf': g.map(k => ({'required': [k]}))}));
  }
  const closedKey = opts.closedKeyword ?? 'additionalProperties';
  if (typeof opts.additionalRule === 'object') {
    const k = closedKey === 'none' ? 'additionalProperties' : closedKey;
    obj[k] = typeDefinitionToJsonSchema(opts.additionalRule, options);
  } else if (closedKey !== 'none') {
    if (opts.additionalRule === false || (opts.additionalRule === undefined && opts.defaultClosed))
      obj[closedKey] = false;
    else if (opts.additionalRule === true && hasProps) obj['additionalProperties'] = true;
  }
  return obj;
}

/** Serializes a canonical {@link SurfacePropertiesDefinition} into a JSON Schema object. */
export function surfacePropertiesToJsonSchema(
  sp: SurfacePropertiesDefinition,
  options: Opts = {},
): Obj {
  const hint = getSpecEmissionHint(sp);
  const schema = buildObjectSchemaBody(sp.properties, undefined, options, {
    additionalRule: sp.additionalProperties,
    defaultClosed: false,
    emitEmptyProps: Boolean(hint?.specShaped),
    closedKeyword: hint?.closure ?? (hint?.specShaped ? 'none' : 'additionalProperties'),
    requiredOrder: hint?.requiredOrder,
  });
  if (hint?.extraKeywords) Object.assign(schema, cloneJson(hint.extraKeywords));
  if (sp.description !== undefined) schema['description'] = sp.description;
  return schema;
}

function resolveHintRef(rawRef: string, commonUri: string, localDefs?: Readonly<Obj>): string {
  if (rawRef.startsWith('#/$defs/')) {
    const first = rawRef.slice('#/$defs/'.length).split('/')[0];
    return localDefs && Object.hasOwn(localDefs, first) ? rawRef : `${commonUri}${rawRef}`;
  }
  const ptr = rawRef.split(/#\/(?:\$defs|definitions)\//)[1];
  return ptr !== undefined ? `${commonUri}#/$defs/${ptr}` : rawRef;
}

/** Serializes a single canonical {@link TypeDefinition} into a JSON Schema Draft 2020-12 object. */
export function typeDefinitionToJsonSchema(t: TD, options: Opts = {}): Obj {
  if (t.type === 'rawJsonSchema') return cloneJson(t.schema);
  const hint = getSpecEmissionHint(t);
  const commonUri = options.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI;
  const cRef = (name: string): Obj => ({'$ref': `${commonUri}#/$defs/${name}`});
  const finalize = (core: Obj, defVal?: unknown): Obj => {
    if (hint?.extraKeywords) Object.assign(core, cloneJson(hint.extraKeywords));
    const out: Obj = hint?.extraAllOf?.length
      ? {'allOf': [core, ...hint.extraAllOf.map(cloneJson)]}
      : core;
    Object.assign(out, emitMeta(t));
    if (defVal !== undefined && !Object.hasOwn(out, 'default')) out['default'] = defVal;
    return out;
  };
  const emit = (lit: Obj, dynamic?: boolean, defVal?: unknown) =>
    finalize(dynamic ? {'oneOf': [lit, cRef('DataBinding'), cRef('FunctionCall')]} : lit, defVal);

  const defVal = (t as {default?: unknown}).default;
  if (hint?.rawRef)
    return finalize({'$ref': resolveHintRef(hint.rawRef, commonUri, options.localDefs)}, defVal);
  if (hint?.rawType === 'null') return finalize({'type': 'null'}, defVal);
  if (COMMON_REF_KINDS[t.type]) return finalize(cRef(COMMON_REF_KINDS[t.type]));
  if (t.type === 'child')
    return finalize(
      cRef(isAtLeastVersion(options.protocolVersion ?? '1.0', '1.0') ? 'Child' : 'ComponentId'),
    );

  switch (t.type) {
    case 'string': {
      const bare =
        !t.pattern &&
        t.minLength === undefined &&
        t.maxLength === undefined &&
        t.default === undefined;
      if (t.dynamic && bare) {
        if (hint?.extraKeywords || hint?.extraAllOf)
          return finalize(cRef('DynamicString'), t.default);
        if (Array.isArray(t.format)) {
          const cond = {
            'if': {'type': 'string'},
            'then': {'oneOf': t.format.map(f => ({'format': f}))},
          };
          return finalize({'allOf': [cRef('DynamicString'), cond]});
        }
        return t.format !== undefined
          ? emit({'type': 'string', 'format': t.format}, true)
          : finalize(cRef('DynamicString'));
      }
      const fmts = Array.isArray(t.format) ? {'oneOf': t.format.map(f => ({'format': f}))} : {};
      const extra = pickDefined({
        'format': typeof t.format === 'string' ? t.format : undefined,
        'pattern': t.pattern,
        'minLength': t.minLength,
        'maxLength': t.maxLength,
        'default': t.default,
      });
      return emit({'type': 'string', ...fmts, ...extra}, t.dynamic);
    }
    case 'number':
    case 'integer': {
      const bareDyn =
        t.dynamic && t.type === 'number' && t.min === undefined && t.max === undefined;
      if (bareDyn && (t.default === undefined || hint?.specShaped))
        return finalize(cRef('DynamicNumber'), t.default);
      const extra = pickDefined({'minimum': t.min, 'maximum': t.max, 'default': t.default});
      return emit({'type': t.type, ...extra}, t.dynamic);
    }
    case 'boolean':
      if (t.dynamic && (t.default === undefined || hint?.specShaped))
        return finalize(cRef('DynamicBoolean'), t.default);
      return emit({'type': 'boolean', ...pickDefined({'default': t.default})}, t.dynamic);
    case 'enum': {
      const vt = t.valueType ?? inferEnumValueType(t.values);
      return emit(
        {
          ...pickDefined({'type': vt}),
          'enum': [...t.values],
          ...pickDefined({'default': t.default}),
        },
        t.dynamic,
      );
    }
    case 'const':
      return finalize({'const': t.value});
    case 'any': {
      const kw = hint?.extraKeywords;
      const replaces = Boolean(kw && ['anyOf', 'oneOf', '$ref'].some(k => Object.hasOwn(kw, k)));
      if (t.dynamic && t.nullable === false && !replaces)
        return finalize(cRef('DynamicValue'), t.default);
      return finalize(pickDefined({'default': t.default}));
    }
    case 'object': {
      const closedKw =
        hint?.closure ??
        (hint?.specShaped && t.additionalProperties !== false ? 'none' : 'additionalProperties');
      const obj = buildObjectSchemaBody(t.properties, t.atLeastOneOf, options, {
        additionalRule: t.additionalProperties,
        defaultClosed: !hint?.specShaped,
        closedKeyword: closedKw,
        emitEmptyProps: Boolean(hint?.specShaped && t.properties !== undefined),
        requiredOrder: hint?.requiredOrder,
      });
      if (t.default !== undefined) obj['default'] = t.default;
      return emit(obj, t.dynamic);
    }
    case 'array': {
      const it = t.items;
      const bare =
        t.minItems === undefined &&
        t.maxItems === undefined &&
        t.uniqueItems === undefined &&
        t.default === undefined;
      const plainStr =
        it?.type === 'string' &&
        !it.dynamic &&
        !it.format &&
        !it.pattern &&
        it.minLength === undefined &&
        it.maxLength === undefined &&
        it.default === undefined;
      if (t.dynamic && bare && plainStr) return finalize(cRef('DynamicStringList'));
      const extra = pickDefined({
        'items': it !== undefined ? typeDefinitionToJsonSchema(it, options) : undefined,
        'minItems': t.minItems,
        'maxItems': t.maxItems,
        'uniqueItems': t.uniqueItems,
        'default': t.default,
      });
      return emit({'type': 'array', ...extra}, t.dynamic);
    }
    case 'union': {
      const variants = t.variants.map(v => typeDefinitionToJsonSchema(v, options));
      if (t.dynamic) variants.push(cRef('DataBinding'), cRef('FunctionCall'));
      let useOneOf = t.exclusive !== false;
      if (!useOneOf && hint?.specShaped && variants.length) {
        const res = makeDisjointResolver(options, commonUri);
        useOneOf = variants.every((b, i) =>
          variants.slice(i + 1).every(o => provablyDisjoint(b, o, res)),
        );
      }
      if (!variants.length) return finalize({'not': {}});
      return finalize({
        [useOneOf ? 'oneOf' : 'anyOf']: variants,
        ...pickDefined({'default': t.default}),
      });
    }
    case 'ref':
      return finalize({'$ref': `#/$defs/${t.ref}`}, t.default);
    default:
      return finalize({});
  }
}

/** Serializes a canonical {@link ComponentDefinition} to a JSON Schema component entry. */
export function componentDefinitionToJsonSchema(
  comp: ComponentDefinition,
  options: Opts = {},
): Obj {
  const hint = getSpecEmissionHint(comp);
  const commonUri = options.commonTypesUri ?? DEFAULT_COMMON_TYPES_URI;
  const ver = options.protocolVersion ?? '1.0';
  const [atLeastV09, atLeastV10, spec] = [
    isAtLeastVersion(ver, '0.9'),
    isAtLeastVersion(ver, '1.0'),
    Boolean(hint?.specShaped),
  ];
  const metaTail = pickDefined({
    'allowedParents': comp.allowedParents?.length ? [...comp.allowedParents] : undefined,
    'allowedChildren': comp.allowedChildren?.length ? [...comp.allowedChildren] : undefined,
    'metadata': comp.metadata ? cloneJson(comp.metadata) : undefined,
    'deprecated': comp.deprecated,
    'deprecatedReason': comp.deprecatedReason,
  });
  if (spec && !atLeastV09) {
    const v08 = buildObjectSchemaBody(comp.parameters, comp.atLeastOneOf, options, {
      emitEmptyProps: true,
      additionalRule: hint!.openAdditionalProperties ?? false,
      closedKeyword: hint!.closure ?? 'none',
      requiredOrder: hint!.requiredOrder,
    });
    if (hint!.extraKeywords) Object.assign(v08, cloneJson(hint!.extraKeywords));
    if (comp.description !== undefined) v08['description'] = comp.description;
    return Object.assign(v08, metaTail);
  }
  const compParams =
    hint?.plainZod && hint.plainZodMixins?.length
      ? [...(comp.parameters ?? []), ...hint.plainZodMixins]
      : comp.parameters;
  const body = buildObjectSchemaBody(compParams, comp.atLeastOneOf, options, {
    initialProps: {'component': {'const': comp.name}},
    initialRequired: ['component'],
    emitEmptyProps: true,
    additionalRule: spec ? undefined : hint?.openAdditionalProperties,
    defaultClosed: false,
    closedKeyword: spec ? 'none' : 'unevaluatedProperties',
    requiredOrder: hint?.requiredOrder,
    omitKeys: spec ? hint?.inheritedProps : undefined,
  });
  if (spec && hint?.extraKeywords) Object.assign(body, cloneJson(hint.extraKeywords));
  let refs: Obj[] = [];
  if (spec)
    refs = (hint!.mixinRefs ?? []).map(r => ({
      '$ref': r.startsWith('#/') ? r : `${commonUri}#/$defs/${r}`,
    }));
  else if (!hint?.plainZod) {
    if (!atLeastV10) refs.push({'$ref': `${commonUri}#/$defs/ComponentCommon`});
    if (comp.checkable) refs.push({'$ref': `${commonUri}#/$defs/Checkable`});
  }
  let out: Obj;
  if (spec) {
    const inner: Obj = {'type': 'object'};
    if (comp.description !== undefined && !atLeastV10) inner['description'] = comp.description;
    for (const [k, v] of Object.entries(body)) if (k !== 'type') inner[k] = v;
    out = {'type': 'object'};
    if (atLeastV10) {
      if (comp.description !== undefined) out['description'] = comp.description;
      if (refs.length) out['allOf'] = [...refs, inner];
      else for (const [k, v] of Object.entries(inner)) if (k !== 'type') out[k] = v;
    } else {
      out['allOf'] = [...refs, inner];
      out['unevaluatedProperties'] = false;
    }
  } else {
    out = refs.length ? {'type': 'object', 'allOf': [...refs, body]} : body;
    if (hint?.openAdditionalProperties === true) {
      delete out['additionalProperties'];
      out['unevaluatedProperties'] = true;
    }
    if (!atLeastV10 && out['unevaluatedProperties'] === undefined)
      out['unevaluatedProperties'] = false;
    if (atLeastV10 && hint?.openAdditionalProperties !== true) delete out['unevaluatedProperties'];
    if (comp.description !== undefined) out['description'] = comp.description;
  }
  return Object.assign(out, metaTail);
}

/** Serializes a canonical {@link FunctionDefinition} to a JSON Schema function entry. */
export function functionDefinitionToJsonSchema(fn: FunctionDefinition, options: Opts = {}): Obj {
  const hint = getSpecEmissionHint(fn);
  const atLeastV10 = isAtLeastVersion(options.protocolVersion ?? '1.0', '1.0');
  const callKey = atLeastV10 ? '@call' : 'call';
  let argsObj: Obj;
  if (hint?.rawNonObjectType) argsObj = typeDefinitionToJsonSchema(hint.rawNonObjectType, options);
  else if (hint?.rawArgsSchema) argsObj = cloneJson(hint.rawArgsSchema);
  else {
    argsObj = buildObjectSchemaBody(fn.parameters, fn.atLeastOneOf, options, {
      emitEmptyProps: true,
      additionalRule: fn.additionalParameters ?? false,
      defaultClosed: !hint?.specShaped,
      closedKeyword: hint?.closure ?? (hint?.specShaped ? 'none' : 'unevaluatedProperties'),
      requiredOrder: hint?.requiredOrder,
    });
    if (hint?.extraKeywords) Object.assign(argsObj, cloneJson(hint.extraKeywords));
  }
  const retVal =
    typeof fn.returnType === 'string'
      ? fn.returnType
      : fn.returnType.type === 'void' || fn.returnType.type === 'validationResult'
        ? fn.returnType.type
        : typeDefinitionToJsonSchema(fn.returnType, options);
  const meta = pickDefined({
    'description': fn.description,
    'allowedCallers': fn.allowedCallers,
    'requiresUserActivation': fn.requiresUserActivation,
  });
  if (options.functionsLayout === 'list')
    return {'name': fn.name, ...meta, 'returnType': retVal, 'parameters': argsObj};
  const props: Obj = {[callKey]: {'const': fn.name}, 'args': argsObj};
  if (!atLeastV10) props['returnType'] = {'const': retVal};
  const req = jsonSchemaRequiresArgs(argsObj, options.localDefs) ? [callKey, 'args'] : [callKey];
  const header = atLeastV10 ? {...meta, 'returnType': retVal} : meta;
  const dep = pickDefined({'deprecated': fn.deprecated, 'deprecatedReason': fn.deprecatedReason});
  const close = !atLeastV10 ? {'unevaluatedProperties': false} : {};
  return {'type': 'object', ...header, 'properties': props, 'required': req, ...close, ...dep};
}

/** Generates a JSON Schema Draft 2020-12 A2UI catalog document from a canonical {@link CatalogModel}. */
export function modelToJsonSchema(model: CatalogModel, options: Opts = {}): Obj {
  const ver = model.protocolVersion;
  const protocolVersion =
    options.protocolVersion ?? (ver ? (toCanonicalVersion(ver) ?? ver) : '1.0');
  const opts: Opts = {...options, protocolVersion};
  const [comps, fns] = [model.components ?? [], model.functions ?? []];
  const compMap = Object.fromEntries(
    comps.map(c => [c.name, componentDefinitionToJsonSchema(c, opts)]),
  );
  const header = pickDefined({
    'title': model.title,
    'description': model.description,
    'catalogId': model.catalogId,
    'instructions': model.instructions,
    'metadata': model.metadata ? cloneJson(model.metadata) : undefined,
  });
  const out: Obj = {
    '$schema': options.schemaUri ?? DEFAULT_SCHEMA_URI,
    ...pickDefined({'$id': options.schemaId}),
    'protocolVersion': protocolVersion,
    ...header,
    'components': compMap,
  };
  if (fns.length) {
    const ser = (f: FunctionDefinition) => functionDefinitionToJsonSchema(f, opts);
    out['functions'] =
      options.functionsLayout === 'list'
        ? fns.map(ser)
        : Object.fromEntries(fns.map(f => [f.name, ser(f)]));
  }
  const typeDefs = Object.fromEntries(
    Object.entries(model.types ?? {}).map(([k, v]) => [k, typeDefinitionToJsonSchema(v, opts)]),
  );
  const [cNames, fNames] = [comps.map(c => c.name), fns.map(f => f.name)];
  const anyFn =
    options.functionsLayout === 'list' ? {'not': {}} : buildRefUnion('#/functions/', fNames);
  const defs: Obj = {
    'anyComponent': buildRefUnion('#/components/', cNames, 'component'),
    'anyFunction': anyFn,
    ...typeDefs,
  };
  if (model.surfaceProperties)
    defs['theme'] = surfacePropertiesToJsonSchema(model.surfaceProperties, opts);
  out['$defs'] = defs;
  return out;
}
