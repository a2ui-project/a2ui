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

/** Runtime behavior node consumed by `GenericBinder` and `NodeResolver`. */
export type ModelBehaviorNode =
  | {type: 'DYNAMIC'; isBoolean?: boolean}
  | {type: 'ACTION'}
  | {type: 'STRUCTURAL'}
  | {type: 'CHECKABLE'}
  | {type: 'STATIC'}
  | {type: 'OBJECT'; shape: Record<string, ModelBehaviorNode>; catchall?: ModelBehaviorNode}
  | {type: 'ARRAY'; element: ModelBehaviorNode; templateFallback?: boolean};

type ObjectBehavior = Extract<ModelBehaviorNode, {type: 'OBJECT'}>;
type ArrayBehavior = Extract<ModelBehaviorNode, {type: 'ARRAY'}>;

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

const MIXIN_KEYS: readonly ModelEnvelopeMixinKey[] = [
  'metadata',
  'catalogId',
  'accessibility',
  'checks',
];
const EMPTY_VISITED: ReadonlySet<string> = new Set();
const STATIC_NODE: ModelBehaviorNode = Object.freeze({type: 'STATIC'});
const DYN_NODE: ModelBehaviorNode = Object.freeze({type: 'DYNAMIC'});
const DYN_BOOL_NODE: ModelBehaviorNode = Object.freeze({type: 'DYNAMIC', isBoolean: true});
const A11Y_BEHAVIOR: ModelBehaviorNode = Object.freeze({
  type: 'OBJECT',
  shape: Object.freeze({
    label: DYN_NODE,
    description: DYN_NODE,
    live: STATIC_NODE,
    hidden: DYN_BOOL_NODE,
  }),
});

type TypesMap = Readonly<Record<string, DataTypeDefinition>> | undefined;
type Deref = {readonly resolved: TypeDefinition; readonly nextVisited: ReadonlySet<string>};
type RefCtx = {readonly types: TypesMap; readonly opts?: ModelRefAnalysisOptions};

const rootObj = (def: ComponentDefinition): ObjectTypeDefinition => ({
  type: 'object',
  properties: def.parameters,
  additionalProperties: false,
});
const isClosedObj = (o: ObjectTypeDefinition): boolean =>
  o.additionalProperties === false || o.additionalProperties === undefined;
const isUnconstrainedAny = (t: TypeDefinition): boolean =>
  t.type === 'any' && (t.nullable === true || !t.dynamic);

const hasDynamicFlag = (v: TypeDefinition): boolean => (v as {dynamic?: boolean}).dynamic === true;

/** Returns true if `v` directly admits a runtime dynamic binding or call. */
export const isDynamicTypeDef = (v: TypeDefinition): boolean =>
  v.type === 'dataBinding' || v.type === 'functionCall' || hasDynamicFlag(v);

function deref(
  typeDef: TypeDefinition | undefined,
  types: TypesMap,
  visited: ReadonlySet<string>,
): Deref | undefined {
  if (!typeDef) return undefined;
  let cur = typeDef;
  let next = visited;
  while (cur.type === 'ref') {
    if (next.has(cur.ref)) return undefined;
    const target = types?.[cur.ref];
    if (!target) return {resolved: {type: 'any'}, nextVisited: next};
    if (next === visited) next = new Set(visited);
    (next as Set<string>).add(cur.ref);
    cur = target;
  }
  return {resolved: cur, nextVisited: next};
}

const makeObj = (
  shape: Record<string, ModelBehaviorNode>,
  catchall?: ModelBehaviorNode,
): ObjectBehavior =>
  catchall && catchall.type !== 'STATIC'
    ? {type: 'OBJECT', shape, catchall}
    : {type: 'OBJECT', shape};

/** Returns true when a {@link ModelBehaviorNode} subtree requires runtime resolution. */
export function hasActiveBehavior(node: ModelBehaviorNode): boolean {
  if (node.type === 'STATIC') return false;
  if (node.type === 'ARRAY')
    return Boolean(node.templateFallback) || hasActiveBehavior(node.element);
  if (node.type === 'OBJECT') {
    return (
      Boolean(node.catchall && hasActiveBehavior(node.catchall)) ||
      Object.values(node.shape).some(hasActiveBehavior)
    );
  }
  return true;
}

function mergeBehaviorNodes(left: ModelBehaviorNode, right: ModelBehaviorNode): ModelBehaviorNode {
  if (left.type === right.type) {
    if (left.type === 'OBJECT') return mergeObjectBehaviors([left, right as ObjectBehavior]);
    if (left.type === 'ARRAY') {
      const r = right as ArrayBehavior;
      const element = mergeBehaviorNodes(left.element, r.element);
      const fb = left.templateFallback || r.templateFallback;
      return fb ? {type: 'ARRAY', element, templateFallback: true} : {type: 'ARRAY', element};
    }
    if (left.type === 'DYNAMIC') {
      return left.isBoolean && (right as {isBoolean?: boolean}).isBoolean
        ? DYN_BOOL_NODE
        : DYN_NODE;
    }
    return left;
  }
  const [a, b] = left.type === 'ARRAY' ? [left, right] : [right, left];
  if (a.type === 'ARRAY' && b.type === 'STRUCTURAL') {
    return hasActiveBehavior(a.element)
      ? {type: 'ARRAY', element: a.element, templateFallback: true}
      : {type: 'STRUCTURAL'};
  }
  if (left.type === 'STATIC' || right.type === 'STATIC') {
    const other = left.type === 'STATIC' ? right : left;
    return other.type === 'DYNAMIC' ? DYN_NODE : other;
  }
  return STATIC_NODE;
}

function mergeObjectBehaviors(objects: readonly ObjectBehavior[]): ObjectBehavior {
  const shape: Record<string, ModelBehaviorNode> = {};
  const hasCatch = objects.some(o => o.catchall !== undefined);
  let catchall: ModelBehaviorNode | undefined;
  for (const obj of objects) {
    for (const [k, v] of Object.entries(obj.shape)) {
      shape[k] = Object.hasOwn(shape, k) ? mergeBehaviorNodes(shape[k], v) : v;
    }
    if (hasCatch) {
      const c = obj.catchall ?? STATIC_NODE;
      catchall = catchall ? mergeBehaviorNodes(catchall, c) : c;
    }
  }
  return makeObj(shape, catchall);
}

const isBoolLiteral = (v: TypeDefinition, all: boolean): boolean =>
  v.type === 'boolean' ||
  (v.type === 'const' && typeof v.value === 'boolean') ||
  (v.type === 'enum' &&
    (all
      ? v.values.every(x => typeof x === 'boolean')
      : v.values.some(x => typeof x === 'boolean')));

const isTemplateObj = (def: ObjectTypeDefinition): boolean => {
  const names = new Set((def.properties ?? []).map(p => p.name));
  return (
    (names.has('componentId') && (names.has('path') || names.has('dataBinding'))) ||
    names.has('explicitList') ||
    names.has('template')
  );
};

function isActionObj(v: TypeDefinition, types: TypesMap, visited: ReadonlySet<string>): boolean {
  if (v.type !== 'object' || v.properties?.length !== 1) return false;
  const only = v.properties[0];
  if (only.name !== 'event' && only.name !== 'functionCall') return false;
  const target = deref(only, types, visited)?.resolved;
  return target?.type === 'object' || target?.type === 'functionCall';
}

function toBehavior(
  typeDef: TypeDefinition,
  types: TypesMap,
  visited: ReadonlySet<string>,
  inArray: boolean,
): ModelBehaviorNode {
  const d = deref(typeDef, types, visited);
  if (!d) return STATIC_NODE;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'childList') return {type: 'STRUCTURAL'};
  if (r.type === 'action') return {type: 'ACTION'};
  if (r.type === 'accessibility') return A11Y_BEHAVIOR;
  if (r.type === 'dataBinding' || r.type === 'functionCall') return DYN_NODE;
  if (r.type === 'boolean') return r.dynamic ? DYN_BOOL_NODE : STATIC_NODE;
  if (r.type === 'array') {
    if (r.dynamic) return DYN_NODE;
    const item = deref(r.items, types, nv);
    if (!item) return {type: 'ARRAY', element: STATIC_NODE};
    if (item.resolved.type === 'child') return {type: 'STRUCTURAL'};
    if (item.resolved.type === 'checkRule') return {type: 'CHECKABLE'};
    return {type: 'ARRAY', element: toBehavior(item.resolved, types, item.nextVisited, true)};
  }
  if (r.type === 'object') {
    if (r.dynamic) return DYN_NODE;
    if (!inArray && isTemplateObj(r)) return {type: 'STRUCTURAL'};
    const shape: Record<string, ModelBehaviorNode> = {};
    for (const p of r.properties ?? []) shape[p.name] = toBehavior(p, types, nv, false);
    const catchall =
      typeof r.additionalProperties === 'object'
        ? toBehavior(r.additionalProperties, types, nv, false)
        : undefined;
    return makeObj(shape, catchall);
  }
  if (r.type === 'union') {
    if (r.dynamic) return DYN_NODE;
    const vRefs = r.variants.map(v => deref(v, types, nv)).filter((x): x is Deref => Boolean(x));
    const vs = vRefs.map(x => x.resolved);
    if (!vs.length) return STATIC_NODE;
    if (vs.some(v => v.type === 'action' || isActionObj(v, types, nv))) return {type: 'ACTION'};
    if (vs.some(isDynamicTypeDef)) {
      const onlyBool =
        vs.some(v => isBoolLiteral(v, false)) &&
        vs.every(
          v => v.type === 'dataBinding' || v.type === 'functionCall' || isBoolLiteral(v, true),
        );
      return onlyBool ? DYN_BOOL_NODE : DYN_NODE;
    }
    const bs = vRefs.map(x => toBehavior(x.resolved, types, x.nextVisited, inArray));
    if (bs.some(b => b.type === 'CHECKABLE')) return {type: 'CHECKABLE'};
    const hasChildObj = (v: TypeDefinition) =>
      v.type === 'object' &&
      (v.properties ?? []).some(p => deref(p, types, nv)?.resolved.type === 'child');
    const arrs = bs.filter((b): b is ArrayBehavior => b.type === 'ARRAY');
    if (
      (vs.some(v => v.type === 'array') && vs.some(hasChildObj)) ||
      vs.some(v => v.type === 'childList') ||
      bs.some(b => b.type === 'STRUCTURAL')
    ) {
      const elem = arrs.reduce<ModelBehaviorNode | undefined>(
        (a, b) => (a ? mergeBehaviorNodes(a, b.element) : b.element),
        undefined,
      );
      return elem && hasActiveBehavior(elem)
        ? {type: 'ARRAY', element: elem, templateFallback: true}
        : {type: 'STRUCTURAL'};
    }
    const objs = bs.filter((b): b is ObjectBehavior => b.type === 'OBJECT');
    if (objs.length && bs.every(b => b.type === 'OBJECT' || b.type === 'STATIC')) {
      const merged = mergeObjectBehaviors(objs);
      return objs.length === bs.length || hasActiveBehavior(merged) ? merged : STATIC_NODE;
    }
    if (arrs.length && bs.every(b => b.type === 'ARRAY' || b.type === 'STATIC')) {
      const merged = arrs.slice(1).reduce<ModelBehaviorNode>(mergeBehaviorNodes, arrs[0]);
      return hasActiveBehavior(merged) ? merged : STATIC_NODE;
    }
    return STATIC_NODE;
  }
  return hasDynamicFlag(r) ? DYN_NODE : STATIC_NODE;
}

function rootBehavior(
  typeDef: TypeDefinition,
  types: TypesMap,
  options: ModelRefAnalysisOptions | undefined,
  componentRoot: boolean,
  checkable: boolean,
): ModelBehaviorNode {
  const b = toBehavior(typeDef, types, EMPTY_VISITED, false);
  if (!componentRoot && b.type !== 'OBJECT') return b;
  const shape: Record<string, ModelBehaviorNode> = b.type === 'OBJECT' ? {...b.shape} : {};
  for (const [key, refKind] of extractTypeRefFields(typeDef, types, options)) {
    const cur = shape[key];
    if (refKind.kind === 'single') {
      if (cur?.type === 'DYNAMIC') shape[key] = STATIC_NODE;
    } else if (refKind.kind === 'list' && cur?.type !== 'STRUCTURAL') {
      shape[key] =
        cur?.type === 'ARRAY' && hasActiveBehavior(cur.element)
          ? {type: 'ARRAY', element: cur.element, templateFallback: true}
          : {type: 'STRUCTURAL'};
    } else if (
      refKind.kind === 'nested' &&
      (!Object.hasOwn(shape, key) || cur?.type === 'STATIC')
    ) {
      shape[key] = {type: 'STRUCTURAL'};
    }
  }
  shape['accessibility'] ??= A11Y_BEHAVIOR;
  shape['@accessibility'] ??= A11Y_BEHAVIOR;
  shape['@checks'] ??= {type: 'CHECKABLE'};
  if (checkable) shape['checks'] ??= {type: 'CHECKABLE'};
  return makeObj(shape, b.type === 'OBJECT' ? b.catchall : undefined);
}

/** Maps a {@link TypeDefinition} directly to a {@link ModelBehaviorNode}. */
export const typeToBehavior = (t: TypeDefinition, types?: TypesMap) =>
  toBehavior(t, types, EMPTY_VISITED, false);

/** Maps a schema-derived {@link TypeDefinition} to a {@link ModelBehaviorNode}, augmenting root objects. */
export const schemaTypeToBehavior = (
  t: TypeDefinition,
  types?: TypesMap,
  opts?: ModelRefAnalysisOptions,
) => rootBehavior(t, types, opts, false, false);

/** Maps a component-root {@link TypeDefinition} to a root `OBJECT` {@link ModelBehaviorNode}. */
export const componentTypeToBehavior = (
  t: TypeDefinition,
  types?: TypesMap,
  opts?: ModelRefAnalysisOptions,
  checkable = false,
) => rootBehavior(t, types, opts, true, checkable);

/** Directly maps a canonical {@link ComponentDefinition} to a `GenericBinder` {@link ModelBehaviorNode}. */
export const definitionToBehavior = (def: ComponentDefinition, types?: TypesMap) =>
  rootBehavior(rootObj(def), types, undefined, true, Boolean(def.checkable));

// --- Child-Reference Extraction & Ref Map ---

function mergeRefKind(target: Map<string, ModelRefKind>, key: string, kind: ModelRefKind): void {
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

function hasDynUnionBranch(
  variants: readonly TypeDefinition[],
  types: TypesMap,
  visited: ReadonlySet<string>,
): boolean {
  let hasDyn = false;
  const stack: Array<[readonly TypeDefinition[], ReadonlySet<string>]> = [[variants, visited]];
  while (stack.length) {
    const [list, vSet] = stack.pop()!;
    for (const item of list) {
      const d = deref(item, types, vSet);
      if (!d) continue;
      if (d.resolved.type === 'child' || d.resolved.type === 'childList') return false;
      if (isDynamicTypeDef(d.resolved)) hasDyn = true;
      else if (d.resolved.type === 'union') stack.push([d.resolved.variants, d.nextVisited]);
    }
  }
  return hasDyn;
}

function canHoldRef(
  kind: 'single' | 'list',
  typeDef: TypeDefinition,
  types: TypesMap,
  visited: ReadonlySet<string>,
): boolean {
  const d = deref(typeDef, types, visited);
  if (!d) return false;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'any') return isUnconstrainedAny(r);
  if (r.type === 'union') {
    return (
      !r.dynamic &&
      !hasDynUnionBranch(r.variants, types, nv) &&
      r.variants.some(v => canHoldRef(kind, v, types, nv))
    );
  }
  if (kind === 'single') return r.type === 'child' || (r.type === 'string' && !r.dynamic);
  if (r.type === 'childList') return true;
  if (r.type === 'array')
    return !r.dynamic && (!r.items || canHoldRef('single', r.items, types, nv));
  return r.type === 'object' && !r.dynamic && isTemplateObj(r);
}

function collectNestedKeys(
  itemType: TypeDefinition,
  ctx: RefCtx,
  visited: ReadonlySet<string>,
  out: Set<string>,
): void {
  const d = deref(itemType, ctx.types, visited);
  if (!d) return;
  if (d.resolved.type === 'object') {
    for (const p of d.resolved.properties ?? []) {
      const k = classifyPropRef(p.name, p, ctx, d.nextVisited);
      if (k && k.kind !== 'nested') out.add(p.name);
    }
  } else if (d.resolved.type === 'union') {
    for (const v of d.resolved.variants) collectNestedKeys(v, ctx, d.nextVisited, out);
  }
}

function classifyRefInner(
  typeDef: TypeDefinition,
  ctx: RefCtx,
  visited: ReadonlySet<string>,
): ModelRefKind | undefined {
  const d = deref(typeDef, ctx.types, visited);
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'child') return {kind: 'single'};
  if (r.type === 'childList') return {kind: 'list'};
  if (r.type === 'object') return isTemplateObj(r) ? {kind: 'list'} : undefined;
  if (r.type === 'array') {
    const item = deref(r.items, ctx.types, nv);
    if (!item) return undefined;
    const nested = new Set<string>();
    collectNestedKeys(item.resolved, ctx, item.nextVisited, nested);
    if (nested.size) return {kind: 'nested', keys: nested};
    const elem = classifyRefInner(item.resolved, ctx, item.nextVisited);
    return elem && elem.kind !== 'nested' ? {kind: 'list'} : undefined;
  }
  if (r.type === 'union') {
    let [sawSingle, sawList] = [false, false];
    const nested = new Set<string>();
    for (const v of r.variants) {
      const k = classifyRefInner(v, ctx, nv);
      if (k?.kind === 'nested') for (const sub of k.keys) nested.add(sub);
      else if (k?.kind === 'list') sawList = true;
      else if (k?.kind === 'single') sawSingle = true;
    }
    if (nested.size) return {kind: 'nested', keys: nested};
    return sawList ? {kind: 'list'} : sawSingle ? {kind: 'single'} : undefined;
  }
  return undefined;
}

function classifyPropRef(
  key: string,
  prop: TypeDefinition,
  ctx: RefCtx,
  visited: ReadonlySet<string>,
): ModelRefKind | undefined {
  const explicit = classifyRefInner(prop, ctx, visited);
  if (explicit) return explicit;
  if (
    (key === 'child' || ctx.opts?.childPropertyNames?.has(key)) &&
    canHoldRef('single', prop, ctx.types, visited)
  ) {
    return {kind: 'single'};
  }
  return key === 'children' && canHoldRef('list', prop, ctx.types, visited)
    ? {kind: 'list'}
    : undefined;
}

/** Classifies a {@link TypeDefinition} as `single`, `list`, `nested`, or `undefined`. */
export const classifyTypeRefKind = (
  typeDef: TypeDefinition,
  types?: TypesMap,
  opts?: ModelRefAnalysisOptions,
): ModelRefKind | undefined => classifyRefInner(typeDef, {types, opts}, EMPTY_VISITED);

function collectRootRefs(
  typeDef: TypeDefinition,
  ctx: RefCtx,
  visited: ReadonlySet<string>,
  refs: Map<string, ModelRefKind>,
): void {
  const d = deref(typeDef, ctx.types, visited);
  if (!d) return;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'any') {
    if (isUnconstrainedAny(r)) {
      mergeRefKind(refs, 'child', {kind: 'single'});
      mergeRefKind(refs, 'children', {kind: 'list'});
    }
    return;
  }
  if (r.type === 'union') {
    for (const v of r.variants) collectRootRefs(v, ctx, nv, refs);
    return;
  }
  if (r.type !== 'object') return;
  const declared = new Set<string>();
  for (const p of r.properties ?? []) {
    declared.add(p.name);
    const kind = classifyPropRef(p.name, p, ctx, nv);
    if (kind) mergeRefKind(refs, p.name, kind);
  }
  const addl = r.additionalProperties;
  const openAny = addl === true || (ctx.opts?.openEmptyStub === true && !declared.size);
  const canOpen = (key: string, kind: 'single' | 'list') =>
    !declared.has(key) &&
    (openAny || (typeof addl === 'object' && canHoldRef(kind, addl, ctx.types, nv)));
  if (canOpen('child', 'single')) mergeRefKind(refs, 'child', {kind: 'single'});
  if (canOpen('children', 'list')) mergeRefKind(refs, 'children', {kind: 'list'});
}

/** Extracts child-component reference fields from any component-root {@link TypeDefinition}. */
export function extractTypeRefFields(
  t: TypeDefinition,
  types?: TypesMap,
  opts?: ModelRefAnalysisOptions,
): ModelRefFields {
  const refs = new Map<string, ModelRefKind>();
  collectRootRefs(t, {types, opts}, EMPTY_VISITED, refs);
  return refs;
}

/** Extracts child-component reference fields directly from a canonical {@link ComponentDefinition}. */
export const extractDefinitionRefFields = (
  def: ComponentDefinition,
  types?: TypesMap,
  opts?: ModelRefAnalysisOptions,
): ModelRefFields => extractTypeRefFields(rootObj(def), types, opts);

/** Converts a {@link ModelRefFields} map into a {@link ModelComponentChildRefs} summary. */
export function refFieldsToChildRefs(fields: ModelRefFields): ModelComponentChildRefs {
  const [singleRefs, listRefs] = [new Set<string>(), new Set<string>()];
  const nestedRefs: Record<string, Set<string>> = {};
  for (const [key, refKind] of fields) {
    if (refKind.kind === 'single') singleRefs.add(key);
    else {
      listRefs.add(key);
      if (refKind.kind === 'nested') nestedRefs[key] = new Set(refKind.keys);
    }
  }
  return {singleRefs, listRefs, nestedRefs};
}

/** Builds a {@link ModelComponentRefMap} directly from a {@link CatalogModel} or definition list. */
export function buildModelReferenceMap(
  modelOrDefs: CatalogModel | readonly ComponentDefinition[],
  types?: TypesMap,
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
  const customKeys = new Set<ModelEnvelopeMixinKey>();
  const schemaKeys = new Map<ModelEnvelopeMixinKey, string>();
  for (const key of MIXIN_KEYS) {
    const p = byName.get(key);
    if (!p) continue;
    if (key === 'accessibility' && p.type === 'accessibility') schemaKeys.set(key, key);
    else if (key === 'checks' && p.type === 'array' && p.items?.type === 'checkRule')
      schemaKeys.set(key, key);
    else customKeys.add(key);
  }
  if (def.checkable)
    schemaKeys.set('checks', isAtLeastVersion(protocolVersion, '1.0') ? '@checks' : 'checks');
  return {customKeys, schemaKeys};
}

function containsDynBool(
  typeDef: TypeDefinition,
  types: TypesMap,
  visited: ReadonlySet<string>,
): boolean {
  const d = deref(typeDef, types, visited);
  if (!d) return false;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'boolean' && r.dynamic) return true;
  if (r.type === 'array') return Boolean(r.items && containsDynBool(r.items, types, nv));
  if (r.type === 'object') {
    const addl = r.additionalProperties;
    return (
      Boolean(r.properties?.some(p => containsDynBool(p, types, nv))) ||
      (typeof addl === 'object' && containsDynBool(addl, types, nv))
    );
  }
  return r.type === 'union' && r.variants.some(v => containsDynBool(v, types, nv));
}

/** Returns parameter names of a {@link FunctionDefinition} whose type contains a dynamic boolean. */
export const findDynamicBooleanParamNames = (
  def: FunctionDefinition,
  types?: TypesMap,
): ReadonlySet<string> =>
  new Set(
    (def.parameters ?? []).filter(p => containsDynBool(p, types, EMPTY_VISITED)).map(p => p.name),
  );

/** Returns allowed pre-1.0 `FunctionCall.returnType` values for a {@link TypeDefinition} slot. */
export function allowedReturnTypesForDefinition(
  typeDef: TypeDefinition | undefined,
  types?: TypesMap,
  visited: ReadonlySet<string> = EMPTY_VISITED,
): ReadonlySet<string> | undefined {
  const d = deref(typeDef, types, visited);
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
  if (!hasDynamicFlag(r)) return undefined;
  if (r.type === 'number' || r.type === 'integer') return new Set(['number']);
  if (r.type === 'enum') {
    if (r.valueType) return new Set([r.valueType]);
    const inferred = new Set(r.values.map(v => typeof v));
    return inferred.size ? inferred : new Set(['string']);
  }
  return r.type === 'any' ? undefined : new Set([r.type]);
}

function variantMatches(
  variant: TypeDefinition,
  record: Readonly<Record<string, unknown>>,
  types: TypesMap,
  visited: ReadonlySet<string>,
): boolean {
  const d = deref(variant, types, visited);
  if (!d) return true;
  const {resolved: r, nextVisited: nv} = d;
  if (r.type === 'union') return r.variants.some(v => variantMatches(v, record, types, nv));
  if (r.type !== 'object') return false;
  const props = r.properties ?? [];
  if (isClosedObj(r)) {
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

function mapNonDynUnion(
  resolved: TypeDefinition,
  fn: (v: TypeDefinition) => TypeDefinition | undefined,
): TypeDefinition | undefined {
  if (resolved.type !== 'union' || resolved.dynamic) return undefined;
  const items = resolved.variants.map(fn).filter((v): v is TypeDefinition => v !== undefined);
  return items.length === 1
    ? items[0]
    : items.length > 1
      ? {type: 'union', variants: items, exclusive: false}
      : undefined;
}

/** Narrows a union-of-objects {@link TypeDefinition} to variants consistent with `record`. */
export function modelNarrowRecordType(
  typeDef: TypeDefinition | undefined,
  record: Readonly<Record<string, unknown>>,
  types?: TypesMap,
  visited: ReadonlySet<string> = EMPTY_VISITED,
): TypeDefinition | undefined {
  const d = deref(typeDef, types, visited);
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
  typeDef: TypeDefinition | undefined,
  types?: TypesMap,
  visited: ReadonlySet<string> = EMPTY_VISITED,
): TypeDefinition | undefined {
  const d = deref(typeDef, types, visited);
  if (!d) return undefined;
  return d.resolved.type === 'array'
    ? d.resolved.items
    : mapNonDynUnion(d.resolved, v => modelElementType(v, types, d.nextVisited));
}

const PROTO_PROP_TYPES: Readonly<Record<string, Readonly<Record<string, TypeDefinition>>>> = {
  checkRule: {condition: {type: 'boolean', dynamic: true}},
  accessibility: {
    label: {type: 'string', dynamic: true},
    description: {type: 'string', dynamic: true},
    hidden: {type: 'boolean', dynamic: true},
  },
};

/** Resolves the property {@link TypeDefinition} for `key` on an object, protocol struct, or union. */
export function modelPropertyType(
  typeDef: TypeDefinition | undefined,
  key: string,
  types?: TypesMap,
  record?: Readonly<Record<string, unknown>>,
  visited: ReadonlySet<string> = EMPTY_VISITED,
): TypeDefinition | undefined {
  const d = deref(
    record ? modelNarrowRecordType(typeDef, record, types, visited) : typeDef,
    types,
    visited,
  );
  if (!d) return undefined;
  const {resolved: r, nextVisited: nv} = d;
  if (PROTO_PROP_TYPES[r.type]) return PROTO_PROP_TYPES[r.type][key];
  if (r.type === 'object') {
    const addl = typeof r.additionalProperties === 'object' ? r.additionalProperties : undefined;
    return r.properties?.find(p => p.name === key) ?? addl;
  }
  return mapNonDynUnion(r, v => modelPropertyType(v, key, types, record, nv));
}

/** Returns declared property keys of a closed object (or union of closed objects), or `null`. */
export function getTypeKnownKeys(
  typeDef: TypeDefinition | undefined,
  types?: TypesMap,
  visited: ReadonlySet<string> = EMPTY_VISITED,
): Set<string> | null {
  const d = deref(typeDef, types, visited);
  if (!d) return null;
  if (d.resolved.type === 'object')
    return isClosedObj(d.resolved) ? new Set((d.resolved.properties ?? []).map(p => p.name)) : null;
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
