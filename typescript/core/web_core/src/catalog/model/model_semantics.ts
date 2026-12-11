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

import {isAtLeastVersion} from '../../common/semver.js';
import type {
  CatalogModel,
  ComponentDefinition,
  DataTypeDefinition,
  FunctionDefinition,
  ObjectTypeDefinition,
  TypeDefinition,
} from './catalog_model.js';
import {getSpecEmissionHint} from './json_schema_codec.js';

/** Runtime behavior node consumed by `GenericBinder` and `NodeResolver`. */
export type ModelBehaviorNode =
  | {type: 'DYNAMIC'; isBoolean?: boolean; opaqueFormats?: readonly string[]}
  | {type: 'ACTION'}
  | {type: 'STRUCTURAL'}
  | {type: 'CHECKABLE'}
  | {type: 'STATIC'}
  | {type: 'OBJECT'; shape: Record<string, ModelBehaviorNode>; catchall?: ModelBehaviorNode}
  | {type: 'ARRAY'; element: ModelBehaviorNode; templateFallback?: boolean};

/** Child-reference classification for a single component property. */
export type ModelRefKind =
  | {readonly kind: 'single'}
  | {readonly kind: 'list'}
  | {readonly kind: 'nested'; readonly keys: ReadonlySet<string>};
/** Map of component property names to their child-reference kinds. */
export type ModelRefFields = ReadonlyMap<string, ModelRefKind>;
/** Options influencing unannotated child-property fallback recognition. */
export interface ModelRefAnalysisOptions {
  readonly childPropertyNames?: ReadonlySet<string>;
  readonly openEmptyStub?: boolean;
}
/** Child-reference summary for one component in a `ComponentRefMap`. */
export interface ModelComponentChildRefs {
  readonly singleRefs: ReadonlySet<string>;
  readonly listRefs: ReadonlySet<string>;
  readonly nestedRefs?: Readonly<Record<string, ReadonlySet<string>>>;
}
/** Map of component type names to child-reference summaries. */
export type ModelComponentRefMap = Record<string, ModelComponentChildRefs>;
/** Bare names of the four protocol component envelope mixins. */
export type ModelEnvelopeMixinKey = 'metadata' | 'catalogId' | 'accessibility' | 'checks';
/** Envelope mixin layout derived directly from a canonical {@link ComponentDefinition}. */
export interface ModelEnvelopeLayout {
  readonly customKeys: ReadonlySet<ModelEnvelopeMixinKey>;
  readonly schemaKeys: ReadonlyMap<ModelEnvelopeMixinKey, string>;
}

type TD = TypeDefinition;
type Node = ModelBehaviorNode;
type ObjB = Extract<Node, {type: 'OBJECT'}>;
type ArrB = Extract<Node, {type: 'ARRAY'}>;
type Types = Readonly<Record<string, DataTypeDefinition>> | undefined;
type Vis = ReadonlySet<string>;
type Dereferenced = {readonly resolved: TD; readonly nextVisited: Vis};
type RefCtx = {readonly types: Types; readonly opts?: ModelRefAnalysisOptions};

const MIXIN_KEYS: readonly ModelEnvelopeMixinKey[] = [
  'metadata',
  'catalogId',
  'accessibility',
  'checks',
];
const EMPTY: Vis = new Set();
const STATIC: Node = Object.freeze({type: 'STATIC'});
const DYN: Node = Object.freeze({type: 'DYNAMIC'});
const DYN_BOOL: Node = Object.freeze({type: 'DYNAMIC', isBoolean: true});
const A11Y_B: Node = Object.freeze({
  type: 'OBJECT',
  shape: Object.freeze({label: DYN, description: DYN, live: STATIC, hidden: DYN_BOOL}),
});
const PROTO_PROPS: Readonly<Record<string, Readonly<Record<string, TD>>>> = {
  checkRule: {condition: {type: 'boolean', dynamic: true}},
  accessibility: {
    label: {type: 'string', dynamic: true},
    description: {type: 'string', dynamic: true},
    hidden: {type: 'boolean', dynamic: true},
  },
};

const rootObj = (def: ComponentDefinition): ObjectTypeDefinition => ({
  type: 'object',
  properties: def.parameters,
  additionalProperties: getSpecEmissionHint(def)?.openAdditionalProperties ?? false,
});
const isClosed = (o: ObjectTypeDefinition) => !o.additionalProperties;
const isOpenAny = (t: TD) => t.type === 'any' && (t.nullable === true || !t.dynamic);
const hasDyn = (v: TD) => (v as {dynamic?: boolean}).dynamic === true;
const mkObj = (shape: Record<string, Node>, catchall?: Node): ObjB =>
  catchall && catchall.type !== 'STATIC'
    ? {type: 'OBJECT', shape, catchall}
    : {type: 'OBJECT', shape};

/** Returns true if `v` directly admits a runtime dynamic binding or call. */
export const isDynamicTypeDef = (v: TD): boolean =>
  v.type === 'dataBinding' || v.type === 'functionCall' || hasDyn(v);

function deref(td: TD | undefined, types: Types, vis: Vis): Dereferenced | undefined {
  if (!td) return undefined;
  let cur = td;
  let nextVisited = vis;
  while (cur.type === 'ref') {
    if (nextVisited.has(cur.ref)) return undefined;
    const target = types?.[cur.ref];
    if (!target) return {resolved: {type: 'any'}, nextVisited};
    if (nextVisited === vis) nextVisited = new Set(vis);
    (nextVisited as Set<string>).add(cur.ref);
    cur = target;
  }
  return {resolved: cur, nextVisited};
}

/** Returns true when a {@link ModelBehaviorNode} subtree requires runtime resolution. */
export function hasActiveBehavior(n: Node): boolean {
  if (n.type === 'STATIC') return false;
  if (n.type === 'ARRAY') return Boolean(n.templateFallback) || hasActiveBehavior(n.element);
  if (n.type === 'OBJECT')
    return (
      Boolean(n.catchall && hasActiveBehavior(n.catchall)) ||
      Object.values(n.shape).some(hasActiveBehavior)
    );
  return true;
}

function mergeBehavior(l: Node, r: Node): Node {
  if (l.type === r.type) {
    if (l.type === 'OBJECT') return mergeObjs([l, r as ObjB]);
    if (l.type === 'ARRAY') {
      const ra = r as ArrB;
      const element = mergeBehavior(l.element, ra.element);
      return l.templateFallback || ra.templateFallback
        ? {type: 'ARRAY', element, templateFallback: true}
        : {type: 'ARRAY', element};
    }
    if (l.type === 'DYNAMIC') {
      const rd = r as Extract<Node, {type: 'DYNAMIC'}>;
      if (l.isBoolean && rd.isBoolean) return DYN_BOOL;
      if (l.opaqueFormats && rd.opaqueFormats) {
        const merged = [...l.opaqueFormats];
        for (const f of rd.opaqueFormats) {
          if (!merged.includes(f)) merged.push(f);
        }
        return {type: 'DYNAMIC', opaqueFormats: merged};
      }
      return DYN;
    }
    return l;
  }
  const [a, b] = l.type === 'ARRAY' ? [l, r] : [r, l];
  if (a.type === 'ARRAY' && b.type === 'STRUCTURAL') {
    return hasActiveBehavior(a.element)
      ? {type: 'ARRAY', element: a.element, templateFallback: true}
      : {type: 'STRUCTURAL'};
  }
  if (l.type === 'STATIC' || r.type === 'STATIC') {
    const other = l.type === 'STATIC' ? r : l;
    return other.type === 'DYNAMIC' ? DYN : other;
  }
  return STATIC;
}

function mergeObjs(objs: readonly ObjB[]): ObjB {
  const shape: Record<string, Node> = {};
  const hasCatch = objs.some(o => o.catchall !== undefined);
  let catchall: Node | undefined;
  for (const o of objs) {
    for (const [k, v] of Object.entries(o.shape))
      shape[k] = Object.hasOwn(shape, k) ? mergeBehavior(shape[k], v) : v;
    if (hasCatch)
      catchall = catchall ? mergeBehavior(catchall, o.catchall ?? STATIC) : (o.catchall ?? STATIC);
  }
  return mkObj(shape, catchall);
}

const isBoolLit = (v: TD, all: boolean): boolean =>
  v.type === 'boolean' ||
  (v.type === 'const' && typeof v.value === 'boolean') ||
  (v.type === 'enum' &&
    (all
      ? v.values.every(x => typeof x === 'boolean')
      : v.values.some(x => typeof x === 'boolean')));

const isTplObj = (def: ObjectTypeDefinition): boolean => {
  const names = new Set((def.properties ?? []).map(p => p.name));
  return (
    (names.has('componentId') && (names.has('path') || names.has('dataBinding'))) ||
    names.has('explicitList') ||
    names.has('template')
  );
};

function isActionObj(v: TD, types: Types, vis: Vis): boolean {
  if (v.type !== 'object' || v.properties?.length !== 1) return false;
  const only = v.properties[0];
  if (only.name !== 'event' && only.name !== 'functionCall') return false;
  const t = deref(only, types, vis)?.resolved;
  return t?.type === 'object' || t?.type === 'functionCall';
}

function extractStringFormats(
  format: string | readonly string[] | undefined,
): readonly string[] | undefined {
  if (format === undefined) return undefined;
  const list = Array.isArray(format) ? format : [format];
  const nonEmpty = list.filter((f): f is string => typeof f === 'string' && f.length > 0);
  return nonEmpty.length > 0 ? nonEmpty : undefined;
}

function extractUnionOpaqueFormats(
  variants: readonly TypeDefinition[],
): readonly string[] | undefined {
  const literalVariants = variants.filter(
    v => v.type !== 'dataBinding' && v.type !== 'functionCall',
  );
  if (literalVariants.length === 0) return undefined;
  const formats: string[] = [];
  for (const variant of literalVariants) {
    if (variant.type !== 'string') return undefined;
    const f = extractStringFormats(variant.format);
    if (!f) return undefined;
    for (const entry of f) {
      if (!formats.includes(entry)) {
        formats.push(entry);
      }
    }
  }
  return formats.length > 0 ? formats : undefined;
}

function toBehavior(td: TD, types: Types, vis: Vis, inArr: boolean): Node {
  const d = deref(td, types, vis);
  if (!d) return STATIC;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'childList') return {type: 'STRUCTURAL'};
  if (r.type === 'action') return {type: 'ACTION'};
  if (r.type === 'accessibility') return A11Y_B;
  if (r.type === 'dataBinding' || r.type === 'functionCall') return DYN;
  if (r.type === 'boolean') return r.dynamic ? DYN_BOOL : STATIC;
  if (r.type === 'string') {
    if (!r.dynamic) return STATIC;
    const formats = extractStringFormats(r.format);
    return formats ? {type: 'DYNAMIC', opaqueFormats: formats} : DYN;
  }
  if (r.type === 'array') {
    if (r.dynamic) return DYN;
    const item = deref(r.items, types, nv);
    if (!item) return {type: 'ARRAY', element: STATIC};
    if (item.resolved.type === 'child') return {type: 'STRUCTURAL'};
    if (item.resolved.type === 'checkRule') return {type: 'CHECKABLE'};
    return {type: 'ARRAY', element: toBehavior(item.resolved, types, item.nextVisited, true)};
  }
  if (r.type === 'object') {
    if (r.dynamic) return DYN;
    if (!inArr && isTplObj(r)) return {type: 'STRUCTURAL'};
    const shape: Record<string, Node> = {};
    for (const p of r.properties ?? []) shape[p.name] = toBehavior(p, types, nv, false);
    const catchall =
      typeof r.additionalProperties === 'object'
        ? toBehavior(r.additionalProperties, types, nv, false)
        : undefined;
    return mkObj(shape, catchall);
  }
  if (r.type === 'union') {
    const vRefs = r.variants
      .map(v => deref(v, types, nv))
      .filter((x): x is Dereferenced => Boolean(x));
    const vs = vRefs.map(x => x.resolved);
    if (r.dynamic) {
      const opaqueFormats = extractUnionOpaqueFormats(vs);
      return opaqueFormats ? {type: 'DYNAMIC', opaqueFormats} : DYN;
    }
    if (!vs.length) return STATIC;
    if (vs.some(v => v.type === 'action' || isActionObj(v, types, nv))) return {type: 'ACTION'};
    if (vs.some(isDynamicTypeDef)) {
      const onlyBool =
        vs.some(v => isBoolLit(v, false)) &&
        vs.every(v => v.type === 'dataBinding' || v.type === 'functionCall' || isBoolLit(v, true));
      if (onlyBool) return DYN_BOOL;
      const opaqueFormats = extractUnionOpaqueFormats(vs);
      return opaqueFormats ? {type: 'DYNAMIC', opaqueFormats} : DYN;
    }
    const bs = vRefs.map(x => toBehavior(x.resolved, types, x.nextVisited, inArr));
    if (bs.some(b => b.type === 'CHECKABLE')) return {type: 'CHECKABLE'};
    const hasChildObj = (v: TD) =>
      v.type === 'object' &&
      (v.properties ?? []).some(p => deref(p, types, nv)?.resolved.type === 'child');
    const arrs = bs.filter((b): b is ArrB => b.type === 'ARRAY');
    if (
      (vs.some(v => v.type === 'array') && vs.some(hasChildObj)) ||
      vs.some(v => v.type === 'childList') ||
      bs.some(b => b.type === 'STRUCTURAL')
    ) {
      const elem = arrs.reduce<Node | undefined>(
        (a, b) => (a ? mergeBehavior(a, b.element) : b.element),
        undefined,
      );
      return elem && hasActiveBehavior(elem)
        ? {type: 'ARRAY', element: elem, templateFallback: true}
        : {type: 'STRUCTURAL'};
    }
    const objs = bs.filter((b): b is ObjB => b.type === 'OBJECT');
    if (objs.length && bs.every(b => b.type === 'OBJECT' || b.type === 'STATIC')) {
      const merged = mergeObjs(objs);
      return objs.length === bs.length || hasActiveBehavior(merged) ? merged : STATIC;
    }
    if (arrs.length && bs.every(b => b.type === 'ARRAY' || b.type === 'STATIC')) {
      const merged = arrs.slice(1).reduce<Node>(mergeBehavior, arrs[0]);
      return hasActiveBehavior(merged) ? merged : STATIC;
    }
    return STATIC;
  }
  return hasDyn(r) ? DYN : STATIC;
}

function rootBehavior(
  td: TD,
  types: Types,
  opts: ModelRefAnalysisOptions | undefined,
  compRoot: boolean,
  checkable: boolean,
): Node {
  const b = toBehavior(td, types, EMPTY, false);
  if (!compRoot && b.type !== 'OBJECT') return b;
  const shape: Record<string, Node> = b.type === 'OBJECT' ? {...b.shape} : {};
  for (const [key, rk] of extractTypeRefFields(td, types, opts)) {
    const cur = shape[key];
    if (rk.kind === 'single') {
      if (cur?.type === 'DYNAMIC') shape[key] = STATIC;
    } else if (rk.kind === 'list' && cur?.type !== 'STRUCTURAL') {
      shape[key] =
        cur?.type === 'ARRAY' && hasActiveBehavior(cur.element)
          ? {type: 'ARRAY', element: cur.element, templateFallback: true}
          : {type: 'STRUCTURAL'};
    } else if (rk.kind === 'nested' && (!Object.hasOwn(shape, key) || cur?.type === 'STATIC'))
      shape[key] = {type: 'STRUCTURAL'};
  }
  shape['accessibility'] ??= A11Y_B;
  shape['@accessibility'] ??= A11Y_B;
  shape['@checks'] ??= {type: 'CHECKABLE'};
  if (checkable) shape['checks'] ??= {type: 'CHECKABLE'};
  return mkObj(shape, b.type === 'OBJECT' ? b.catchall : undefined);
}

/** Maps a {@link TypeDefinition} directly to a {@link ModelBehaviorNode}. */
export const typeToBehavior = (t: TD, types?: Types) => toBehavior(t, types, EMPTY, false);
/** Maps a schema-derived {@link TypeDefinition} to a {@link ModelBehaviorNode}, augmenting root objects. */
export const schemaTypeToBehavior = (t: TD, types?: Types, opts?: ModelRefAnalysisOptions) =>
  rootBehavior(t, types, opts, false, false);
/** Maps a component-root {@link TypeDefinition} to a root `OBJECT` {@link ModelBehaviorNode}. */
export const componentTypeToBehavior = (
  t: TD,
  types?: Types,
  opts?: ModelRefAnalysisOptions,
  checkable = false,
) => rootBehavior(t, types, opts, true, checkable);
/** Directly maps a canonical {@link ComponentDefinition} to a `GenericBinder` {@link ModelBehaviorNode}. */
export const definitionToBehavior = (def: ComponentDefinition, types?: Types) =>
  rootBehavior(rootObj(def), types, undefined, true, Boolean(def.checkable));

// --- Child-Reference Extraction & Ref Map ---

function mergeRef(target: Map<string, ModelRefKind>, key: string, kind: ModelRefKind): void {
  const prev = target.get(key);
  if (!prev)
    target.set(key, kind.kind === 'nested' ? {kind: 'nested', keys: new Set(kind.keys)} : kind);
  else if (prev.kind === 'nested' && kind.kind === 'nested')
    target.set(key, {kind: 'nested', keys: new Set([...prev.keys, ...kind.keys])});
  else if (prev.kind !== 'nested') {
    if (kind.kind === 'nested') target.set(key, {kind: 'nested', keys: new Set(kind.keys)});
    else if (prev.kind === 'list' || kind.kind === 'list') target.set(key, {kind: 'list'});
  }
}

function hasDynBranch(variants: readonly TD[], types: Types, vis: Vis): boolean {
  let dyn = false;
  const stack: Array<[readonly TD[], Vis]> = [[variants, vis]];
  while (stack.length) {
    const [list, vs] = stack.pop()!;
    for (const item of list) {
      const d = deref(item, types, vs);
      if (!d) continue;
      if (d.resolved.type === 'child' || d.resolved.type === 'childList') return false;
      if (isDynamicTypeDef(d.resolved)) dyn = true;
      else if (d.resolved.type === 'union') stack.push([d.resolved.variants, d.nextVisited]);
    }
  }
  return dyn;
}

function canHoldRef(kind: 'single' | 'list', td: TD, types: Types, vis: Vis): boolean {
  const d = deref(td, types, vis);
  if (!d) return false;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'any') return isOpenAny(r);
  if (r.type === 'union')
    return (
      !r.dynamic &&
      !hasDynBranch(r.variants, types, nv) &&
      r.variants.some(v => canHoldRef(kind, v, types, nv))
    );
  if (kind === 'single') return r.type === 'child' || (r.type === 'string' && !r.dynamic);
  if (r.type === 'childList') return true;
  if (r.type === 'array')
    return !r.dynamic && (!r.items || canHoldRef('single', r.items, types, nv));
  return r.type === 'object' && !r.dynamic && isTplObj(r);
}

function collectNested(item: TD, ctx: RefCtx, vis: Vis, out: Set<string>): void {
  const d = deref(item, ctx.types, vis);
  if (!d) return;
  if (d.resolved.type === 'object') {
    for (const p of d.resolved.properties ?? []) {
      const k = classifyProp(p.name, p, ctx, d.nextVisited);
      if (k && k.kind !== 'nested') out.add(p.name);
    }
  } else if (d.resolved.type === 'union')
    for (const v of d.resolved.variants) collectNested(v, ctx, d.nextVisited, out);
}

function classifyInner(td: TD, ctx: RefCtx, vis: Vis): ModelRefKind | undefined {
  const d = deref(td, ctx.types, vis);
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'child') return {kind: 'single'};
  if (r.type === 'childList') return {kind: 'list'};
  if (r.type === 'object') return isTplObj(r) ? {kind: 'list'} : undefined;
  if (r.type === 'array') {
    const item = deref(r.items, ctx.types, nv);
    if (!item) return undefined;
    const nested = new Set<string>();
    collectNested(item.resolved, ctx, item.nextVisited, nested);
    if (nested.size) return {kind: 'nested', keys: nested};
    const elem = classifyInner(item.resolved, ctx, item.nextVisited);
    return elem && elem.kind !== 'nested' ? {kind: 'list'} : undefined;
  }
  if (r.type === 'union') {
    let sawSingle = false;
    let sawList = false;
    const nested = new Set<string>();
    for (const v of r.variants) {
      const k = classifyInner(v, ctx, nv);
      if (k?.kind === 'nested') for (const sub of k.keys) nested.add(sub);
      else if (k?.kind === 'list') sawList = true;
      else if (k?.kind === 'single') sawSingle = true;
    }
    if (nested.size) return {kind: 'nested', keys: nested};
    return sawList ? {kind: 'list'} : sawSingle ? {kind: 'single'} : undefined;
  }
  return undefined;
}

function classifyProp(key: string, prop: TD, ctx: RefCtx, vis: Vis): ModelRefKind | undefined {
  const explicit = classifyInner(prop, ctx, vis);
  if (explicit) return explicit;
  if (
    (key === 'child' || ctx.opts?.childPropertyNames?.has(key)) &&
    canHoldRef('single', prop, ctx.types, vis)
  )
    return {kind: 'single'};
  return key === 'children' && canHoldRef('list', prop, ctx.types, vis)
    ? {kind: 'list'}
    : undefined;
}

/** Classifies a {@link TypeDefinition} as `single`, `list`, `nested`, or `undefined`. */
export const classifyTypeRefKind = (
  td: TD,
  types?: Types,
  opts?: ModelRefAnalysisOptions,
): ModelRefKind | undefined => classifyInner(td, {types, opts}, EMPTY);

function collectRootRefs(td: TD, ctx: RefCtx, vis: Vis, refs: Map<string, ModelRefKind>): void {
  const d = deref(td, ctx.types, vis);
  if (!d) return;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'any') {
    if (isOpenAny(r)) {
      mergeRef(refs, 'child', {kind: 'single'});
      mergeRef(refs, 'children', {kind: 'list'});
    }
    return;
  }
  if (r.type === 'union') return void r.variants.forEach(v => collectRootRefs(v, ctx, nv, refs));
  if (r.type !== 'object') return;
  const declared = new Set<string>();
  for (const p of r.properties ?? []) {
    declared.add(p.name);
    const k = classifyProp(p.name, p, ctx, nv);
    if (k) mergeRef(refs, p.name, k);
  }
  const addl = r.additionalProperties;
  const openAny = addl === true || (ctx.opts?.openEmptyStub === true && !declared.size);
  const canOpen = (key: string, kind: 'single' | 'list') =>
    !declared.has(key) &&
    (openAny || (typeof addl === 'object' && canHoldRef(kind, addl, ctx.types, nv)));
  if (canOpen('child', 'single')) mergeRef(refs, 'child', {kind: 'single'});
  if (canOpen('children', 'list')) mergeRef(refs, 'children', {kind: 'list'});
}

/** Extracts child-component reference fields from any component-root {@link TypeDefinition}. */
export function extractTypeRefFields(
  t: TD,
  types?: Types,
  opts?: ModelRefAnalysisOptions,
): ModelRefFields {
  const refs = new Map<string, ModelRefKind>();
  collectRootRefs(t, {types, opts}, EMPTY, refs);
  return refs;
}

/** Extracts child-component reference fields directly from a canonical {@link ComponentDefinition}. */
export const extractDefinitionRefFields = (
  def: ComponentDefinition,
  types?: Types,
  opts?: ModelRefAnalysisOptions,
): ModelRefFields => extractTypeRefFields(rootObj(def), types, opts);

/** Converts a {@link ModelRefFields} map into a {@link ModelComponentChildRefs} summary. */
export function refFieldsToChildRefs(fields: ModelRefFields): ModelComponentChildRefs {
  const [singleRefs, listRefs, nestedRefs] = [
    new Set<string>(),
    new Set<string>(),
    {} as Record<string, Set<string>>,
  ];
  for (const [key, rk] of fields) {
    if (rk.kind === 'single') singleRefs.add(key);
    else {
      listRefs.add(key);
      if (rk.kind === 'nested') nestedRefs[key] = new Set(rk.keys);
    }
  }
  return {singleRefs, listRefs, nestedRefs};
}

/** Builds a {@link ModelComponentRefMap} directly from a {@link CatalogModel} or definition list. */
export function buildModelReferenceMap(
  modelOrDefs: CatalogModel | readonly ComponentDefinition[],
  types?: Types,
  opts?: ModelRefAnalysisOptions,
): ModelComponentRefMap {
  const defs = Array.isArray(modelOrDefs)
    ? modelOrDefs
    : ((modelOrDefs as CatalogModel).components ?? []);
  const tMap = Array.isArray(modelOrDefs) ? types : (types ?? (modelOrDefs as CatalogModel).types);
  return Object.fromEntries(
    defs.map(d => [d.name, refFieldsToChildRefs(extractDefinitionRefFields(d, tMap, opts))]),
  );
}

// --- Envelope Layout, Validation Coercion, Return Types, & Structural Queries ---

/** Computes a component's envelope mixin layout directly from a canonical {@link ComponentDefinition}. */
export function definitionEnvelopeLayout(
  def: ComponentDefinition,
  protocolVersion = '1.0',
): ModelEnvelopeLayout {
  const byName = new Map((def.parameters ?? []).map(p => [p.name, p]));
  const [customKeys, schemaKeys] = [
    new Set<ModelEnvelopeMixinKey>(),
    new Map<ModelEnvelopeMixinKey, string>(),
  ];
  for (const key of MIXIN_KEYS) {
    const p = byName.get(key);
    if (!p) continue;
    const isStd =
      (key === 'accessibility' && p.type === 'accessibility') ||
      (key === 'checks' && p.type === 'array' && p.items?.type === 'checkRule');
    if (isStd) schemaKeys.set(key, key);
    else customKeys.add(key);
  }
  if (def.checkable) {
    const bare = getSpecEmissionHint(def)?.bareChecksKey;
    schemaKeys.set(
      'checks',
      bare ? 'checks' : isAtLeastVersion(protocolVersion, '1.0') ? '@checks' : 'checks',
    );
  }
  return {customKeys, schemaKeys};
}

function containsDynBool(td: TD, types: Types, vis: Vis): boolean {
  const d = deref(td, types, vis);
  if (!d) return false;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'boolean' && r.dynamic) return true;
  if (r.type === 'array') return Boolean(r.items && containsDynBool(r.items, types, nv));
  if (r.type === 'object') {
    const a = r.additionalProperties;
    return (
      Boolean(r.properties?.some(p => containsDynBool(p, types, nv))) ||
      (typeof a === 'object' && containsDynBool(a, types, nv))
    );
  }
  return r.type === 'union' && r.variants.some(v => containsDynBool(v, types, nv));
}

/** Returns parameter names of a {@link FunctionDefinition} whose type contains a dynamic boolean. */
export const findDynamicBooleanParamNames = (
  def: FunctionDefinition,
  types?: Types,
): ReadonlySet<string> =>
  new Set((def.parameters ?? []).filter(p => containsDynBool(p, types, EMPTY)).map(p => p.name));

/** Returns allowed pre-1.0 `FunctionCall.returnType` values for a {@link TypeDefinition} slot. */
export function allowedReturnTypesForDefinition(
  td: TD | undefined,
  types?: Types,
  vis: Vis = EMPTY,
): ReadonlySet<string> | undefined {
  const d = deref(td, types, vis);
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'union') {
    const out = new Set<string>();
    for (const v of r.variants) {
      const sub = deref(v, types, nv);
      if (!sub) continue;
      if (sub.resolved.type === 'any') return undefined;
      for (const t of allowedReturnTypesForDefinition(sub.resolved, types, sub.nextVisited) ?? [])
        out.add(t);
    }
    return out.size ? out : undefined;
  }
  if (!hasDyn(r)) return undefined;
  if (r.type === 'number' || r.type === 'integer') return new Set(['number']);
  if (r.type === 'enum') {
    if (r.valueType) return new Set([r.valueType]);
    const inferred = new Set(r.values.map(v => typeof v));
    return inferred.size ? inferred : new Set(['string']);
  }
  return r.type === 'any' ? undefined : new Set([r.type]);
}

function variantMatches(
  variant: TD,
  record: Readonly<Record<string, unknown>>,
  types: Types,
  vis: Vis,
): boolean {
  const d = deref(variant, types, vis);
  if (!d) return true;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'union') return r.variants.some(v => variantMatches(v, record, types, nv));
  if (r.type !== 'object') return false;
  const props = r.properties ?? [];
  if (isClosed(r)) {
    const names = new Set(props.map(p => p.name));
    if (Object.keys(record).some(k => record[k] !== undefined && !names.has(k))) return false;
  }
  for (const p of props) {
    const val = Object.hasOwn(record, p.name) ? record[p.name] : undefined;
    if (val === undefined) {
      if (p.required) return false;
      continue;
    }
    const pt = deref(p, types, nv)?.resolved;
    if (pt?.type === 'const' && pt.value !== val) return false;
    if (pt?.type === 'enum' && !pt.dynamic && !pt.values.includes(val as string | number | boolean))
      return false;
  }
  return true;
}

function mapUnionTypes(r: TD, fn: (v: TD) => TD | undefined): TD | undefined {
  if (r.type !== 'union' || r.dynamic) return undefined;
  const items = r.variants.map(fn).filter((v): v is TD => v !== undefined);
  return items.length === 1
    ? items[0]
    : items.length > 1
      ? {type: 'union', variants: items, exclusive: false}
      : undefined;
}

/** Narrows a union-of-objects {@link TypeDefinition} to variants consistent with `record`. */
export function modelNarrowRecordType(
  td: TD | undefined,
  record: Readonly<Record<string, unknown>>,
  types?: Types,
  vis: Vis = EMPTY,
): TD | undefined {
  const d = deref(td, types, vis);
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type !== 'union' || r.dynamic) return r;
  const matched = r.variants.filter(v => variantMatches(v, record, types, nv));
  if (!matched.length || matched.length === r.variants.length) return r;
  return matched.length === 1
    ? matched[0]
    : {type: 'union', variants: matched, exclusive: r.exclusive};
}

/** Resolves the element {@link TypeDefinition} of an array or union-of-arrays type. */
export function modelElementType(
  td: TD | undefined,
  types?: Types,
  vis: Vis = EMPTY,
): TD | undefined {
  const d = deref(td, types, vis);
  if (!d) return undefined;
  return d.resolved.type === 'array'
    ? d.resolved.items
    : mapUnionTypes(d.resolved, v => modelElementType(v, types, d.nextVisited));
}

/** Resolves the property {@link TypeDefinition} for `key` on an object, protocol struct, or union. */
export function modelPropertyType(
  td: TD | undefined,
  key: string,
  types?: Types,
  record?: Readonly<Record<string, unknown>>,
  vis: Vis = EMPTY,
): TD | undefined {
  const d = deref(record ? modelNarrowRecordType(td, record, types, vis) : td, types, vis);
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (PROTO_PROPS[r.type]) return PROTO_PROPS[r.type][key];
  if (r.type === 'object') {
    const addl = typeof r.additionalProperties === 'object' ? r.additionalProperties : undefined;
    return r.properties?.find(p => p.name === key) ?? addl;
  }
  return mapUnionTypes(r, v => modelPropertyType(v, key, types, record, nv));
}

/** Returns declared property keys of a closed object (or union of closed objects), or `null`. */
export function getTypeKnownKeys(
  td: TD | undefined,
  types?: Types,
  vis: Vis = EMPTY,
): Set<string> | null {
  const d = deref(td, types, vis);
  if (!d) return null;
  if (d.resolved.type === 'object')
    return isClosed(d.resolved) ? new Set((d.resolved.properties ?? []).map(p => p.name)) : null;
  if (d.resolved.type !== 'union') return null;
  const all = new Set<string>();
  for (const v of d.resolved.variants) {
    const k = getTypeKnownKeys(v, types, d.nextVisited);
    if (!k) return null;
    for (const name of k) all.add(name);
  }
  return all;
}

/** Returns declared parameter names of a {@link FunctionDefinition}, or `null` when open. */
export const getFunctionDefinitionParameterNames = (def: FunctionDefinition): Set<string> | null =>
  def.additionalParameters !== undefined && def.additionalParameters !== false
    ? null
    : new Set((def.parameters ?? []).map(p => p.name));
