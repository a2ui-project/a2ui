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

import type {z} from 'zod';

import {
  atMixinKey,
  COMPONENT_MIXIN_KEYS,
  isStandardMixinSchema,
  markStandardMixinSchema,
  type ComponentMixinKey,
} from '../../catalog/component_envelope.js';
import {isExclusiveUnion, isExclusiveUnionGuard} from '../../catalog/exclusive_union.js';
import type {LegacyChildRefOptions} from '../../catalog/legacy_schema_adapter.js';
import {
  FORBIDDEN_COMPONENT_PARAM_NAMES,
  FUNCTION_RETURN_SHORTHANDS,
  type ArrayTypeDefinition,
  type ComponentDefinition,
  type ComponentParameterDefinition,
  type DataParameterDefinition,
  type DataTypeDefinition,
  type FunctionDefinition,
  type FunctionReturnDefinition,
  type ObjectTypeDefinition,
  type SurfacePropertiesDefinition,
  type TypeDefinition,
  type TypeMeta,
  type UnionTypeDefinition,
} from '../../catalog/model/catalog_model.js';
import {
  cloneJson,
  convertCommonRef,
  extractConditionalFormats,
  extractSingleAtLeastOneOfGroup,
  getSpecEmissionHint,
  inferEnumValueType,
  isEnumPrimitive,
  pickDefined,
  refFragmentName,
  setSpecEmissionHint,
  standardDefsForVersion,
  typeDefinitionToJsonSchema,
  type SpecEmissionHint,
} from '../../catalog/model/json_schema_codec.js';
import type {ModelEnvelopeLayout} from '../../catalog/model/model_semantics.js';
import {getSpecAnnotation, type SpecAnnotation} from '../../catalog/spec_annotations.js';
import {childRefKindOf} from '../../types/child-ref-helpers.js';
import {
  AccessibilityAttributesSchema,
  CheckableSchema,
  CheckRuleSchema,
  ComponentCommonSchema,
} from '../../types/common-types.js';
import {
  AccessibilityAttributesSchema as V09A11y,
  CheckableSchema as V09Checkable,
  CheckRuleSchema as V09CheckRule,
  ComponentCommonSchema as V09Common,
} from '../../v0_9/schema/common-types.js';
import {
  AccessibilityAttributesSchema as V10A11y,
  CheckableSchema as V10Checkable,
  CheckRuleSchema as V10CheckRule,
  ComponentCommonSchema as V10Common,
} from '../../v1_0/schema/common-types.js';

for (const [common, checkable, checkRule, a11y] of [
  [ComponentCommonSchema, CheckableSchema, CheckRuleSchema, AccessibilityAttributesSchema],
  [V09Common, V09Checkable, V09CheckRule, V09A11y],
  [V10Common, V10Checkable, V10CheckRule, V10A11y],
] as const) {
  for (const [k, p] of Object.entries(common.shape)) if (k !== 'id') markStandardMixinSchema(p);
  for (const p of Object.values(checkable.shape)) markStandardMixinSchema(p);
  markStandardMixinSchema(checkRule);
  markStandardMixinSchema(a11y);
}

/** Result of converting a Zod schema directly to canonical {@link TypeDefinition} IR. */
export interface ConvertedTypeModel {
  readonly type: TypeDefinition;
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
  readonly openEmptyStub?: boolean;
  readonly stripUnknown?: boolean;
}

type Zod = z.ZodTypeAny;
type TD = TypeDefinition;
type Obj = Record<string, unknown>;
type Types = Readonly<Record<string, DataTypeDefinition>>;
type Param = ComponentParameterDefinition;
type ClosureMode = 'strip' | 'strict' | 'passthrough';
type WalkResult = {type: TD; mode?: ClosureMode; emptyNonStrict?: boolean; never?: boolean};
type ZCheck = {kind?: string; value?: unknown; inclusive?: boolean; regex?: RegExp};
type ZDef = {
  typeName?: string;
  description?: string;
  innerType?: Zod;
  schema?: Zod;
  type?: Zod;
  getter?: () => Zod;
  left?: Zod;
  right?: Zod;
  options?: readonly Zod[];
  in?: Zod;
  out?: Zod;
  effect?: {type?: string};
  shape?: (() => Record<string, Zod>) | Record<string, Zod>;
  unknownKeys?: string;
  catchall?: Zod;
  valueType?: Zod;
  value?: unknown;
  values?: readonly unknown[] | Obj;
  checks?: readonly ZCheck[];
  defaultValue?: () => unknown;
  minLength?: {value: number} | null;
  maxLength?: {value: number} | null;
  exactLength?: {value: number} | null;
  items?: readonly Zod[];
  rest?: Zod | null;
};
type WalkContext = {
  options?: LegacyChildRefOptions;
  specShaped?: boolean;
  namedDefs?: ReadonlyMap<object, string>;
  active: Map<object, string>;
  activeSpecDefs: Map<object, string>;
  cycleHit: Set<string>;
  defs: Record<string, DataTypeDefinition>;
  activeRefs: Set<string>;
  strictObjects: WeakSet<object>;
  hasStripObject: boolean;
  lazyCounter: number;
};

const wset = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const SINGLE_REFS = wset('ComponentId Child ChildComponentId');
const LIST_REFS = wset('ChildList TemplateChildList ChildrenItem TemplateItem');
const COMBINATORS = wset('ZodUnion ZodDiscriminatedUnion ZodIntersection ZodPipeline');
const DYNAMIC_BASES = wset('string number integer boolean enum array object');
const TRANSLATED_STR = wset('min max length regex email url datetime date time');
const UNSUPPORTED = wset('ZodDate ZodBigInt ZodSet ZodMap ZodSymbol ZodFunction ZodPromise ZodNaN');
const SPEC_WRAPPERS = wset('ZodOptional ZodDefault ZodCatch ZodReadonly ZodEffects ZodBranded');
const INNER_WRAPPERS = wset('ZodOptional ZodNullable ZodDefault ZodCatch ZodReadonly');
const STR_FMTS: Readonly<Record<string, string>> = {
  email: 'email',
  url: 'uri',
  datetime: 'date-time',
  date: 'date',
  time: 'time',
};
const MAX_VARIANTS = 64;
const NEVER: WalkResult = {type: {type: 'any'}, never: true};
const DEFAULT_KEY = {};
const typeDefCache = new WeakMap<object, WeakMap<object, ConvertedTypeModel>>();
const canonicalSchemas = new WeakSet<object>();
const customEffectsCache = new WeakMap<object, boolean>();
const envelopeCache = new WeakMap<object, ModelEnvelopeLayout>();

/** Registers a reverse cache entry from a `model_to_zod` schema back to its canonical IR. */
export function registerConvertedTypeModel(
  schema: Zod,
  converted: ConvertedTypeModel,
  pureCanonical = true,
): void {
  let cache = typeDefCache.get(DEFAULT_KEY);
  if (!cache) {
    cache = new WeakMap();
    typeDefCache.set(DEFAULT_KEY, cache);
  }
  cache.set(schema, converted);
  if (pureCanonical) canonicalSchemas.add(schema);
}

const getDef = (s: unknown): ZDef | undefined =>
  s && typeof s === 'object' ? (s as {_def?: ZDef})._def : undefined;
const rawDefDesc = (s?: Zod): string | undefined => {
  const d = getDef(s)?.description;
  return typeof d === 'string' ? d : undefined;
};
const ownDesc = (s?: Zod): string | undefined =>
  s && typeof s === 'object' && Object.hasOwn(s, 'description') && typeof s.description === 'string'
    ? s.description
    : rawDefDesc(s);
const getDesc = (s?: Zod): string | undefined => {
  const d = s?.description ?? getDef(s)?.description;
  return typeof d === 'string' ? d : undefined;
};
const maxOpt = (a?: number, b?: number) =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b);
const minOpt = (a?: number, b?: number) =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);
const ok = (type: TD): WalkResult => ({type});
const isDyn = (t: TD) => (t as {dynamic?: boolean}).dynamic === true;
const closureModeOf = (uk?: string): ClosureMode =>
  uk === 'strict' ? 'strict' : uk === 'passthrough' ? 'passthrough' : 'strip';

function mergeHint<T extends object>(node: T, patch: SpecEmissionHint): T {
  const prev = getSpecEmissionHint(node);
  return setSpecEmissionHint(node, prev ? {...prev, ...patch} : patch);
}

function copyHint<T extends object>(src: object, copy: T, extra?: SpecEmissionHint): T {
  const prev = getSpecEmissionHint(src);
  if (prev || extra)
    setSpecEmissionHint(copy, prev && extra ? {...prev, ...extra} : (extra ?? prev)!);
  return copy;
}

function getShape(s: Zod): Record<string, Zod> {
  const raw = (s as {shape?: unknown}).shape ?? getDef(s)?.shape;
  if (typeof raw === 'function') return (raw as () => Record<string, Zod>)();
  return raw && typeof raw === 'object' ? (raw as Record<string, Zod>) : {};
}

function unwrapLayer(def?: ZDef): Zod | undefined {
  const tn = def?.typeName;
  if (!tn) return undefined;
  if (INNER_WRAPPERS.has(tn)) return def.innerType;
  if (tn === 'ZodEffects') return def.schema;
  if (tn === 'ZodBranded') return def.type;
  return tn === 'ZodLazy' ? def.getter?.() : undefined;
}

function combinatorChildren(def: ZDef): readonly (Zod | undefined)[] | undefined {
  if (def.typeName === 'ZodIntersection') return [def.left, def.right];
  if (def.typeName === 'ZodPipeline') return [def.in, def.out];
  if (def.typeName === 'ZodUnion' || def.typeName === 'ZodDiscriminatedUnion')
    return def.options ?? [];
  return undefined;
}

function specChain(schema?: Zod, stopAt?: Zod): Zod[] {
  const nodes: Zod[] = [];
  const seen = new Set<object>();
  const stopAnn = stopAt ? getSpecAnnotation(stopAt) : undefined;
  for (let n = schema; n && typeof n === 'object' && !seen.has(n); ) {
    seen.add(n);
    const ann = getSpecAnnotation(n);
    if (stopAt !== undefined && (n === stopAt || (ann && ann === stopAnn))) break;
    nodes.push(n);
    const d = getDef(n);
    n = d?.typeName && SPEC_WRAPPERS.has(d.typeName) ? unwrapLayer(d) : undefined;
  }
  return nodes;
}

function collectSpec(schema?: Zod, stopAt?: Zod): SpecAnnotation {
  let out: SpecAnnotation = {};
  const chain = specChain(schema, stopAt);
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = getSpecAnnotation(chain[i]);
    if (a) out = {...out, ...a};
  }
  return out;
}

const coreZod = (s: Zod) => specChain(s).at(-1) ?? s;
const readDefVal = (def?: ZDef) => {
  try {
    return typeof def?.defaultValue === 'function' ? def.defaultValue() : undefined;
  } catch {
    return undefined;
  }
};
const chainRawDesc = (s: Zod) =>
  specChain(s)
    .map(rawDefDesc)
    .find(d => d !== undefined);
const chainDefVal = (s: Zod) => {
  for (const n of specChain(s))
    if (getDef(n)?.typeName === 'ZodDefault') return readDefVal(getDef(n));
  return undefined;
};

function walkChain<R>(s: Zod, step: (n: Zod, d: ZDef) => R | 'next', fb: R): R {
  const seen = new Set<object>();
  for (let cur: Zod | undefined = s; cur && !seen.has(cur); ) {
    seen.add(cur);
    const def = getDef(cur);
    if (!def) break;
    const out = step(cur, def);
    if (out !== 'next') return out;
    cur = unwrapLayer(def);
  }
  return fb;
}

const xformStep = (_: Zod, d: ZDef): boolean | 'next' =>
  d.typeName === 'ZodEffects' && (d.effect?.type === 'transform' || d.effect?.type === 'preprocess')
    ? true
    : 'next';
const nullStep = (_: Zod, d: ZDef): boolean | 'next' =>
  d.typeName === 'ZodNull' || d.typeName === 'ZodUndefined' ? true : 'next';
const optStep = (_: Zod, d: ZDef): boolean | 'next' =>
  d.typeName === 'ZodOptional' || d.typeName === 'ZodDefault'
    ? true
    : d.typeName === 'ZodNullable'
      ? false
      : 'next';
const hasXform = (s: Zod) => walkChain(s, xformStep, false);
const isNullish = (s: Zod) => walkChain(s, nullStep, false);
const isOptZod = (s: Zod) => walkChain(s, optStep, false);
const isInheritedDesc = (s: Zod, desc: string) =>
  walkChain(
    s,
    (_, d) => {
      if (d.typeName === 'ZodUnion' && d.options?.length) return getDesc(d.options[0]) === desc;
      if (d.typeName === 'ZodIntersection' && d.left) return getDesc(d.left) === desc;
      const inner = unwrapLayer(d);
      return inner && getDesc(inner) === desc ? 'next' : false;
    },
    false,
  );

function parseRefDesc(schema: Zod, desc?: string): {defName?: string; prose?: string} {
  if (!desc || isInheritedDesc(schema, desc)) return {};
  if (!desc.startsWith('REF:')) return {prose: desc};
  const body = desc.slice(4);
  const pipe = body.indexOf('|');
  const rawRef = pipe === -1 ? body : body.slice(0, pipe);
  const prose = pipe === -1 ? undefined : body.slice(pipe + 1).trim() || undefined;
  return {defName: refFragmentName(rawRef) || undefined, prose};
}

function resolveRef(
  s: Zod,
  defName: string | undefined,
  prose: string | undefined,
  meta: TypeMeta,
  opts?: LegacyChildRefOptions,
): TD | undefined {
  const marked = childRefKindOf(s);
  if (marked === 'component-id') return {type: 'child', ...meta};
  if (marked === 'child-list') return {type: 'childList', ...meta};
  const listSet = opts?.childListRefNames ?? LIST_REFS;
  const singleSet = opts?.childRefNames ?? SINGLE_REFS;
  if (defName) {
    if (listSet.has(defName)) return {type: 'childList', ...meta};
    if (singleSet.has(defName)) return {type: 'child', ...meta};
    const mapped = convertCommonRef(defName, meta);
    if (mapped && mapped.type !== 'child' && mapped.type !== 'childList') return mapped;
  }
  if (prose && listSet.has(prose)) return {type: 'childList'};
  return prose && singleSet.has(prose) ? {type: 'child'} : undefined;
}

function isBindObj(def: TD): boolean {
  if (def.type !== 'object') return false;
  const props = def.properties ?? [];
  const names = new Set(props.map(p => p.name));
  if (names.has('componentId') && (names.has('path') || names.has('dataBinding'))) return false;
  const isPath = props.length === 1 && (names.has('@path') || names.has('path'));
  return isPath || names.has('@call') || names.has('call');
}

function flattenU(vs: readonly TD[], out: TD[] = []): TD[] {
  for (const v of vs) {
    if (v.type === 'union' && !v.dynamic) flattenU(v.variants, out);
    else out.push(v);
  }
  return out;
}

function collapseDynamicUnion(
  vs: readonly TD[],
  meta: TypeMeta,
  active?: ReadonlySet<string>,
  reqBoth = false,
): TD | undefined {
  let hasBind = false;
  let hasCall = false;
  let hasUnmarked = false;
  const bases: TD[] = [];
  for (const v of flattenU(vs)) {
    if (v.type === 'ref' && active?.has(v.ref)) continue;
    if (v.type === 'dataBinding') hasBind = true;
    else if (v.type === 'functionCall') hasCall = true;
    else if (isBindObj(v)) hasUnmarked = true;
    else bases.push(v);
  }
  if (bases.length !== 1) return undefined;
  const b = bases[0];
  const scalarOk =
    !reqBoth && (hasBind || hasCall || hasUnmarked) && b.type !== 'object' && b.type !== 'any';
  return ((hasBind && hasCall) || scalarOk) && DYNAMIC_BASES.has(b.type)
    ? ({...b, dynamic: true, ...meta} as TD)
    : undefined;
}

// --- Intersection & Pipeline Algebra ---

function resolveAlg(t: TD, ctx: WalkContext, seen = new Set<string>()): {type: TD; cyc: boolean} {
  let cur = t;
  while (cur.type === 'ref') {
    if (ctx.activeRefs.has(cur.ref) || seen.has(cur.ref)) return {type: cur, cyc: true};
    const target = ctx.defs[cur.ref];
    if (!target) return {type: cur, cyc: false};
    seen.add(cur.ref);
    cur = target;
  }
  return {type: cur, cyc: false};
}

const isClosed = (t: ObjectTypeDefinition, m?: ClosureMode) =>
  m === 'strict' ? true : m === 'passthrough' ? false : !t.additionalProperties;
const propsMap = (o: ObjectTypeDefinition) => new Map((o.properties ?? []).map(p => [p.name, p]));
const mergeRng = (loA?: number, loB?: number, hiA?: number, hiB?: number) => {
  const lo = maxOpt(loA, loB);
  const hi = minOpt(hiA, hiB);
  return lo !== undefined && hi !== undefined && lo > hi ? 'never' : {lo, hi};
};
const mkParam = (name: string, req: boolean, type: TD): Param =>
  copyHint(type, {name, ...(req ? {required: true as const} : {}), ...type});
const mkObj = (
  props: Param[],
  additionalProperties: boolean | TD,
  meta?: TypeMeta,
): ObjectTypeDefinition => ({
  type: 'object',
  ...(props.length ? {properties: props} : {}),
  additionalProperties,
  ...meta,
});

function withDyn(merged: TD, dyn: boolean, extra?: Obj): WalkResult {
  const base = extra ? ({...merged, ...pickDefined(extra)} as TD) : merged;
  if (dyn) return {type: {...base, dynamic: true} as TD};
  if (!isDyn(base)) return {type: base};
  const {dynamic: _d, ...rest} = base as TD & {dynamic?: boolean};
  return {type: rest as TD};
}

function mapUnion(u: UnionTypeDefinition, fn: (v: TD) => WalkResult, ctx: WalkContext): WalkResult {
  const out: TD[] = [];
  let mode: ClosureMode | undefined;
  for (const v of u.variants) {
    if (resolveAlg(v, ctx).cyc) continue;
    const r = fn(v);
    if (r.never) continue;
    if (r.type.type === 'union' && !r.type.dynamic) out.push(...r.type.variants);
    else out.push(r.type);
    mode ??= r.mode;
    if (out.length > MAX_VARIANTS) return ok({type: 'any'});
  }
  if (!out.length) return NEVER;
  const type: TD =
    out.length === 1 ? out[0] : {type: 'union', variants: out, exclusive: u.exclusive};
  return {type, mode};
}

type ObjTD = ObjectTypeDefinition;

function intersectObjs(
  lR: WalkResult,
  rR: WalkResult,
  l: ObjTD,
  r: ObjTD,
  ctx: WalkContext,
): WalkResult {
  const lMap = propsMap(l);
  const rMap = propsMap(r);
  const lStrict = lR.mode === 'strict' || ctx.strictObjects.has(l);
  const rStrict = rR.mode === 'strict' || ctx.strictObjects.has(r);
  const lenient = Boolean(ctx.options?.lenientIntersection);
  const props: Param[] = [];
  for (const key of new Set([...lMap.keys(), ...rMap.keys()])) {
    const lp = lMap.get(key);
    const rp = rMap.get(key);
    const req = Boolean(lp?.required || rp?.required);
    let sub: WalkResult;
    if (lp && rp) sub = intersectTypeDefs(ok(lp), ok(rp), ctx);
    else {
      const prop = (lp ?? rp)!;
      if (lp ? rStrict : lStrict) {
        if (req && !lenient) return NEVER;
        continue;
      }
      const oa = lp ? r.additionalProperties : l.additionalProperties;
      if (typeof oa === 'object' && prop.type !== 'action') {
        sub = intersectTypeDefs(ok(lp ? prop : oa), ok(lp ? oa : prop), ctx);
        const notChild = prop.type !== 'child' && prop.type !== 'childList';
        if (
          ctx.options?.catchallDynamic &&
          !sub.never &&
          notChild &&
          isDyn(oa) &&
          DYNAMIC_BASES.has(sub.type.type)
        )
          sub = withDyn(sub.type, true);
      } else sub = ok(prop);
    }
    if (sub.never) {
      if (req && !lenient) return NEVER;
      continue;
    }
    props.push(mkParam(key, req, sub.type));
  }
  let mode: ClosureMode = 'strip';
  if (lStrict || rStrict) mode = 'strict';
  else if (lR.mode === 'passthrough' && rR.mode === 'passthrough') mode = 'passthrough';
  const la = l.additionalProperties;
  const ra = r.additionalProperties;
  let addl: boolean | TD = false;
  if (!lStrict && !rStrict) {
    if (typeof la === 'object' && typeof ra === 'object') {
      const s = intersectTypeDefs(ok(la), ok(ra), ctx);
      addl = s.never ? false : s.type;
    } else if (typeof la === 'object' || typeof ra === 'object')
      addl = typeof la === 'object' ? la : (ra as TD);
    else if (la === true || ra === true) addl = true;
  }
  const emptyNonStrict = Boolean(lR.emptyNonStrict && rR.emptyNonStrict);
  return {type: mkObj(props, addl), mode, emptyNonStrict};
}

function intersectTypeDefs(lRes: WalkResult, rRes: WalkResult, ctx: WalkContext): WalkResult {
  if (lRes.never || rRes.never) return NEVER;
  const lR = resolveAlg(lRes.type, ctx);
  const rR = resolveAlg(rRes.type, ctx);
  if (lR.cyc) return rRes;
  if (rR.cyc) return lRes;
  const l = lR.type;
  const r = rR.type;
  if (l.type === 'union') return mapUnion(l, v => intersectTypeDefs(ok(v), rRes, ctx), ctx);
  if (r.type === 'union') return mapUnion(r, v => intersectTypeDefs(lRes, ok(v), ctx), ctx);
  if (l.type === 'any') return rRes;
  if (r.type === 'any') return lRes;
  if (l.type === 'object' && r.type === 'object') return intersectObjs(lRes, rRes, l, r, ctx);
  if (l.type === 'child' || r.type === 'child') {
    const [node, other] = l.type === 'child' ? [l, r] : [r, l];
    return other.type === 'child' || other.type === 'string' ? ok(node) : NEVER;
  }
  if (l.type === 'childList' || r.type === 'childList') {
    const [node, other] = l.type === 'childList' ? [l, r] : [r, l];
    if (other.type === 'childList' || other.type === 'object') return ok(node);
    if (other.type !== 'array') return NEVER;
    const itemOk =
      !other.items || !intersectTypeDefs(ok({type: 'child'}), ok(other.items), ctx).never;
    return itemOk ? ok(node) : NEVER;
  }
  const isWire = (t: TD) =>
    t.type === 'action' || t.type === 'dataBinding' || t.type === 'functionCall';
  if (isWire(l) && r.type === 'object') return lRes;
  if (isWire(r) && l.type === 'object') return rRes;
  const dyn = isDyn(l) && isDyn(r);
  if (l.type === 'array' && r.type === 'array') {
    const rng = mergeRng(l.minItems, r.minItems, l.maxItems, r.maxItems);
    const ir = l.items && r.items ? intersectTypeDefs(ok(l.items), ok(r.items), ctx) : undefined;
    if (rng === 'never' || ir?.never) return NEVER;
    const items = ir ? ir.type : (l.items ?? r.items);
    const b = {minItems: rng.lo, maxItems: rng.hi};
    return withDyn({...l, ...r, type: 'array', ...pickDefined({items})}, dyn, b);
  }
  if (l.type === 'const' && r.type === 'const') return l.value === r.value ? ok(l) : NEVER;
  if ((l.type === 'const' && r.type === 'enum') || (l.type === 'enum' && r.type === 'const')) {
    const [cN, eN] = l.type === 'const' ? [l, r] : [r, l];
    const hit =
      eN.type === 'enum' &&
      cN.type === 'const' &&
      cN.value !== null &&
      eN.values.includes(cN.value);
    return hit ? ok(cN) : NEVER;
  }
  if (l.type === 'enum' && r.type === 'enum') {
    const values = l.values.filter(v => r.values.includes(v));
    return values.length ? withDyn({...l, ...r, values}, dyn) : NEVER;
  }
  if (l.type === 'string' && r.type === 'string') {
    const rng = mergeRng(l.minLength, r.minLength, l.maxLength, r.maxLength);
    if (rng === 'never') return NEVER;
    return withDyn({...l, ...r, type: 'string'}, dyn, {minLength: rng.lo, maxLength: rng.hi});
  }
  const isNum = (t: TD) => t.type === 'number' || t.type === 'integer';
  if (isNum(l) && isNum(r)) {
    const ln = l as {min?: number; max?: number};
    const rn = r as {min?: number; max?: number};
    const rng = mergeRng(ln.min, rn.min, ln.max, rn.max);
    if (rng === 'never') return NEVER;
    const type = l.type === 'integer' || r.type === 'integer' ? 'integer' : 'number';
    return withDyn({...l, ...r, type} as TD, dyn, {min: rng.lo, max: rng.hi});
  }
  return l.type === r.type ? withDyn({...l, ...r} as TD, dyn) : NEVER;
}

function pipeTypeDefs(
  inRes: WalkResult,
  outRes: WalkResult,
  isXform: boolean,
  ctx: WalkContext,
): WalkResult {
  if (inRes.never || outRes.never) return NEVER;
  const inR = resolveAlg(inRes.type, ctx);
  const outR = resolveAlg(outRes.type, ctx);
  if (inR.cyc) return outRes;
  if (outR.cyc) return inRes;
  const inT = inR.type;
  const outT = outR.type;
  if (inT.type === 'union')
    return mapUnion(inT, v => pipeTypeDefs(ok(v), outRes, isXform, ctx), ctx);
  if (outT.type === 'array' && inT.type === 'array') {
    if (!outT.items) return inRes;
    if (!inT.items) return outRes;
    const elem = pipeTypeDefs(ok(inT.items), ok(outT.items), isXform, ctx);
    return elem.never ? NEVER : ok({...outT, items: elem.type});
  }
  if (outT.type === 'object') {
    const outClosed = isClosed(outT, outRes.mode);
    const outMap = propsMap(outT);
    const inObj = inT.type === 'object' ? inT : undefined;
    const inClosed = Boolean(inObj && isClosed(inObj, inRes.mode) && !inRes.emptyNonStrict);
    const inMap = inObj ? propsMap(inObj) : undefined;
    const inCatch =
      inObj && typeof inObj.additionalProperties === 'object'
        ? inObj.additionalProperties
        : undefined;
    const keys = outClosed ? outMap.keys() : new Set([...(inMap?.keys() ?? []), ...outMap.keys()]);
    const props: Param[] = [];
    for (const key of keys) {
      const ip = inMap?.get(key);
      const op = outMap.get(key);
      if (inClosed && !ip) continue;
      if (op && (ip || inCatch)) {
        const sub = pipeTypeDefs(ok(ip ?? inCatch!), ok(op), isXform, ctx);
        if (!sub.never) props.push(mkParam(key, Boolean(op.required), sub.type));
      } else if (op) props.push(op);
      else if (ip && !outClosed) props.push(ip);
    }
    let addl: boolean | TD = false;
    if (!outClosed) {
      if (typeof outT.additionalProperties === 'object') addl = outT.additionalProperties;
      else
        addl = inObj ? (inObj.additionalProperties ?? false) : outT.additionalProperties === true;
    }
    const mode = outClosed ? 'strict' : outRes.mode;
    return {type: mkObj(props, addl), mode, emptyNonStrict: false};
  }
  return isXform && inT.type === 'any' ? outRes : intersectTypeDefs(inRes, outRes, ctx);
}

// --- Direct Zod AST Walker ---

function applySpecKw(t: TD, ann: SpecAnnotation): TD {
  const kw = ann.keywords;
  const s = (k: string) => (typeof kw?.[k] === 'string' ? (kw[k] as string) : undefined);
  const n = (k: string) => (typeof kw?.[k] === 'number' ? (kw[k] as number) : undefined);
  let out: TD = t;
  if (t.type === 'string') {
    let format = s('format') ?? t.format;
    if (t.dynamic && ann.allOf) {
      for (const b of ann.allOf) {
        const fmts = extractConditionalFormats(b);
        if (fmts?.length) format = fmts.length === 1 ? fmts[0] : fmts;
      }
    }
    const patch = pickDefined({
      format,
      pattern: s('pattern'),
      minLength: n('minLength'),
      maxLength: n('maxLength'),
    });
    out = {...t, ...patch};
  } else if (t.type === 'number' || t.type === 'integer') {
    out = {...t, ...pickDefined({min: n('minimum'), max: n('maximum')})};
  } else if (t.type === 'object') {
    const group = extractSingleAtLeastOneOfGroup(kw?.['anyOf']);
    if (group) out = {...t, atLeastOneOf: [group]};
  }
  const hint = pickDefined({
    specShaped: true as const,
    closure: ann.closure,
    requiredOrder: ann.required,
    extraKeywords: kw,
    extraAllOf: ann.allOf,
  });
  return copyHint(t, out, hint);
}

const withMeta = (res: WalkResult, meta: TypeMeta): WalkResult =>
  meta.description && !res.never ? {...res, type: copyHint(res.type, {...res.type, ...meta})} : res;

function buildUnion(
  opts: readonly Zod[],
  exclusive: boolean,
  ctx: WalkContext,
  meta: TypeMeta,
  outer?: {schema: Zod; defName?: string},
): WalkResult {
  const hadNull = opts.some(o => getDef(o)?.typeName === 'ZodNull');
  const variants: TD[] = [];
  for (const o of opts) {
    if (isNullish(o)) continue;
    const r = walkZod(o, ctx);
    if (!r.never) variants.push(r.type);
  }
  if (outer) {
    const ref = resolveRef(outer.schema, outer.defName, undefined, meta, ctx.options);
    if (ref && ref.type !== 'child' && ref.type !== 'childList') return ok(ref);
    const hasArr = variants.some(
      v => v.type === 'array' && (v.items?.type === 'object' || v.items?.type === 'union'),
    );
    if (ref?.type === 'childList') {
      if (!hasArr) return ok(ref);
      if (!variants.some(v => v.type === 'childList')) variants.push({type: 'childList'});
    } else if (ref?.type === 'child') {
      if (!hasArr && !variants.some(v => v.type === 'childList')) return ok(ref);
      if (!variants.some(v => v.type === 'child')) variants.push({type: 'child'});
    }
  }
  const collapsed = collapseDynamicUnion(variants, meta, ctx.activeRefs, Boolean(ctx.specShaped));
  if (collapsed) return ok(collapsed);
  if (!variants.length) return ok({type: 'any', nullable: true, ...meta});
  if (variants.length === 1) {
    const s = variants[0];
    if (hadNull && s.type === 'any') return ok(copyHint(s, {...s, nullable: true, ...meta}));
    return ok(meta.description ? copyHint(s, {...s, ...meta}) : s);
  }
  const u: TD = {type: 'union', variants, exclusive, ...meta};
  if (ctx.specShaped) mergeHint(u, {specShaped: true});
  return ok(u);
}

function walkNamed(
  activeMap: Map<object, string>,
  key: object,
  name: string,
  target: Zod | undefined,
  meta: TypeMeta,
  ctx: WalkContext,
  onlyCyclic = false,
): WalkResult {
  const active = activeMap.get(key);
  if (active) {
    ctx.cycleHit.add(active);
    return ok({type: 'ref', ref: active, ...meta});
  }
  if (!onlyCyclic && Object.hasOwn(ctx.defs, name)) return ok({type: 'ref', ref: name, ...meta});
  activeMap.set(key, name);
  ctx.activeRefs.add(name);
  const inner = target ? walkZod(target, ctx, !onlyCyclic) : ok({type: 'any'});
  activeMap.delete(key);
  ctx.activeRefs.delete(name);
  if (!onlyCyclic || ctx.cycleHit.has(name)) {
    ctx.defs[name] = inner.type as DataTypeDefinition;
    return {type: {type: 'ref', ref: name, ...meta}, mode: inner.mode};
  }
  return withMeta(inner, meta);
}

function walkBase(
  schema: Zod,
  def: ZDef,
  defName: string | undefined,
  meta: TypeMeta,
  ctx: WalkContext,
): WalkResult {
  switch (def.typeName) {
    case 'ZodString': {
      let minLength: number | undefined;
      let maxLength: number | undefined;
      let pattern: string | undefined;
      let format: string | undefined;
      let uuidFmt = false;
      for (const c of def.checks ?? []) {
        const n = typeof c.value === 'number' ? c.value : undefined;
        if (c.kind === 'min' && n !== undefined) minLength = maxOpt(minLength, n);
        else if (c.kind === 'max' && n !== undefined) maxLength = minOpt(maxLength, n);
        else if (c.kind === 'length' && n !== undefined) {
          minLength = maxOpt(minLength, n);
          maxLength = minOpt(maxLength, n);
        } else if (c.kind === 'regex' && c.regex instanceof RegExp) pattern = c.regex.source;
        else if (c.kind && STR_FMTS[c.kind]) format = STR_FMTS[c.kind];
        else if (c.kind === 'uuid') uuidFmt = true;
      }
      const node: TD = {
        type: 'string',
        ...pickDefined({minLength, maxLength, pattern, format}),
        ...meta,
      };
      if (uuidFmt) mergeHint(node, {extraKeywords: {'format': 'uuid'}});
      return ok(node);
    }
    case 'ZodNumber': {
      let isInt = false;
      let min: number | undefined;
      let max: number | undefined;
      const extraKw: Obj = {};
      for (const c of def.checks ?? []) {
        if (c.kind === 'int') isInt = true;
        else if (typeof c.value === 'number') {
          if (c.kind === 'min') {
            if (c.inclusive !== false) min = maxOpt(min, c.value);
            else extraKw['exclusiveMinimum'] = c.value;
          } else if (c.kind === 'max') {
            if (c.inclusive !== false) max = minOpt(max, c.value);
            else extraKw['exclusiveMaximum'] = c.value;
          } else if (c.kind === 'multipleOf') extraKw['multipleOf'] = c.value;
        }
      }
      const node: TD = {type: isInt ? 'integer' : 'number', ...pickDefined({min, max}), ...meta};
      if (Object.keys(extraKw).length) mergeHint(node, {extraKeywords: extraKw});
      return ok(node);
    }
    case 'ZodBoolean':
      return ok({type: 'boolean', ...meta});
    case 'ZodNull':
      return ok(mergeHint({type: 'any', nullable: true, ...meta}, {rawType: 'null'}));
    case 'ZodLiteral':
      return ok(
        def.value === null || isEnumPrimitive(def.value)
          ? {type: 'const', value: def.value, ...meta}
          : {type: 'any', ...meta},
      );
    case 'ZodEnum':
    case 'ZodNativeEnum': {
      const raw = !def.values
        ? []
        : Array.isArray(def.values)
          ? def.values
          : Object.values(def.values);
      const values = raw.filter(isEnumPrimitive);
      if (!values.length) return ok({type: 'any', ...meta});
      return ok({
        type: 'enum',
        values,
        ...pickDefined({valueType: inferEnumValueType(values)}),
        ...meta,
      });
    }
    case 'ZodArray': {
      const item = def.type ? walkZod(def.type, ctx) : undefined;
      const fields = pickDefined({
        items: item && !item.never ? item.type : undefined,
        minItems: def.exactLength?.value ?? def.minLength?.value,
        maxItems: def.exactLength?.value ?? def.maxLength?.value,
      });
      return ok({type: 'array', ...fields, ...meta} as ArrayTypeDefinition);
    }
    case 'ZodTuple': {
      const all = [
        ...(def.items ?? []).map(i => walkZod(i, ctx).type),
        ...(def.rest ? [walkZod(def.rest, ctx).type] : []),
      ];
      const items: TD | undefined =
        all.length <= 1 ? all[0] : {type: 'union', variants: all, exclusive: false};
      return ok({type: 'array', ...pickDefined({items}), ...meta} as ArrayTypeDefinition);
    }
    case 'ZodRecord': {
      const val = def.valueType ? walkZod(def.valueType, ctx) : undefined;
      return {
        type: {type: 'object', additionalProperties: val && !val.never ? val.type : true, ...meta},
        mode: 'passthrough',
      };
    }
    case 'ZodObject': {
      const entries = Object.entries(getShape(schema));
      const properties: Param[] = [];
      for (const [key, ps] of entries) {
        const pr = walkZod(ps, ctx);
        if (!pr.never) properties.push(mkParam(key, !isOptZod(ps), pr.type));
      }
      const mode = closureModeOf(def.unknownKeys);
      const hasCatch = Boolean(def.catchall && getDef(def.catchall)?.typeName !== 'ZodNever');
      if (mode === 'strip' && !hasCatch) ctx.hasStripObject = true;
      const cRes = hasCatch && def.catchall ? walkZod(def.catchall, ctx) : undefined;
      const obj = mkObj(
        properties,
        cRes ? (cRes.never ? false : cRes.type) : mode === 'passthrough',
        meta,
      );
      if (mode === 'strict' && !hasCatch) ctx.strictObjects.add(obj);
      if (ctx.specShaped)
        mergeHint(obj, {
          specShaped: true,
          closure: mode === 'strict' ? 'additionalProperties' : 'none',
        });
      return {
        type: obj,
        mode: hasCatch ? 'passthrough' : mode,
        emptyNonStrict: !entries.length && mode === 'strip' && !hasCatch,
      };
    }
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      return buildUnion(def.options ?? [], def.typeName === 'ZodDiscriminatedUnion', ctx, meta, {
        schema,
        defName,
      });
    case 'ZodIntersection': {
      if (!def.left || !def.right) return ok({type: 'any', ...meta});
      const merged = intersectTypeDefs(walkZod(def.left, ctx), walkZod(def.right, ctx), ctx);
      if (merged.never) return merged;
      const override = resolveRef(schema, defName, undefined, meta, ctx.options);
      return override ? intersectTypeDefs(ok(override), merged, ctx) : withMeta(merged, meta);
    }
    case 'ZodPipeline': {
      if (!def.in || !def.out) return ok({type: 'any', ...meta});
      if (isExclusiveUnion(schema))
        return buildUnion(getDef(def.out)?.options ?? [], true, ctx, meta);
      return withMeta(
        pipeTypeDefs(walkZod(def.in, ctx), walkZod(def.out, ctx), hasXform(def.in), ctx),
        meta,
      );
    }
    case 'ZodNever':
      return NEVER;
    default:
      return ok({type: 'any', nullable: true, ...meta});
  }
}

function walkZod(schema: Zod, ctx: WalkContext, skipSpecDef = false): WalkResult {
  const def = getDef(schema);
  if (!def) return ok({type: 'any'});
  if (!skipSpecDef && ctx.namedDefs?.has(schema)) {
    return walkNamed(ctx.activeSpecDefs, schema, ctx.namedDefs.get(schema)!, schema, {}, ctx);
  }
  if (
    !ctx.specShaped &&
    !skipSpecDef &&
    !ctx.options?.childRefNames &&
    !ctx.options?.childListRefNames &&
    canonicalSchemas.has(schema)
  ) {
    const rev = typeDefCache.get(DEFAULT_KEY)?.get(schema);
    if (rev) {
      if (rev.types) {
        for (const [k, v] of Object.entries(rev.types)) {
          if (!Object.hasOwn(ctx.defs, k)) ctx.defs[k] = v;
        }
      }
      const mode: ClosureMode | undefined =
        rev.type.type === 'object'
          ? rev.type.additionalProperties === false
            ? 'strict'
            : 'passthrough'
          : undefined;
      return {type: rev.type, ...(mode ? {mode} : {})};
    }
  }
  const {defName, prose} = parseRefDesc(schema, getDesc(schema));
  const rawD = rawDefDesc(schema);
  const rawRef = rawD?.startsWith('REF:') ? rawD.slice(4).split('|')[0] : undefined;
  const meta: TypeMeta = prose ? {description: prose} : {};
  const specAnn = getSpecAnnotation(schema);
  if (!skipSpecDef && ctx.specShaped) {
    const full = collectSpec(schema);
    if (full.defName && (full.defModel || specAnn?.defName)) {
      const target = full.defModel ?? schema;
      const outer = full.defModel ? collectSpec(schema, target) : {};
      const uDesc = chainRawDesc(schema);
      const dDesc = chainRawDesc(target);
      const uDef = chainDefVal(schema);
      const dDef = chainDefVal(target);
      const ownD = uDesc !== dDesc ? uDesc : undefined;
      const refMeta: TypeMeta = full.defModel
        ? ownD && !ownD.startsWith('REF:')
          ? {description: ownD}
          : {}
        : meta;
      const res = walkNamed(ctx.activeSpecDefs, target, full.defName, target, refMeta, ctx);
      let refNode = res.type;
      if (uDef !== dDef && uDef !== undefined)
        refNode = copyHint(refNode, {...refNode, default: uDef} as TD);
      if (Object.keys(outer).length) refNode = applySpecKw(refNode, outer);
      return {...res, type: refNode};
    }
  }
  const applySpec = (r: WalkResult) => {
    if (r.never) return r;
    let t = specAnn ? applySpecKw(r.type, specAnn) : r.type;
    if (rawRef && (!def.typeName || !COMBINATORS.has(def.typeName) || t.type !== 'union'))
      t = copyHint(t, {...t}, {rawRef});
    return {...r, type: t};
  };
  const wrapped = unwrapLayer(def);
  const diffOwnDesc = Boolean(
    wrapped && ownDesc(schema) !== undefined && ownDesc(schema) !== ownDesc(wrapped),
  );
  const canAnn =
    (!def.typeName || !COMBINATORS.has(def.typeName)) &&
    (!wrapped ||
      childRefKindOf(schema) !== undefined ||
      (diffOwnDesc && !Object.keys(collectSpec(wrapped)).length));
  if (canAnn) {
    const ref = resolveRef(schema, defName, prose, meta, ctx.options);
    if (ref) return applySpec(ok(ref));
  }
  if (def.typeName === 'ZodLazy') {
    return applySpec(
      walkNamed(ctx.active, schema, `__lazy_${ctx.lazyCounter++}`, def.getter?.(), meta, ctx, true),
    );
  }
  if (wrapped) {
    const inner = walkZod(wrapped, ctx);
    if (inner.never) return inner;
    if (def.typeName === 'ZodNullable' && inner.type.type === 'any') {
      return applySpec({
        ...inner,
        type: copyHint(inner.type, {...inner.type, nullable: true, ...meta}),
      });
    }
    if (def.typeName === 'ZodDefault') {
      const d = readDefVal(def);
      const patched = {...inner.type, ...(d !== undefined ? {default: d} : {}), ...meta} as TD;
      return applySpec({...inner, type: copyHint(inner.type, patched)});
    }
    return applySpec(withMeta(inner, meta));
  }
  return applySpec(walkBase(schema, def, defName, meta, ctx));
}

function walkRoot(
  schema: Zod,
  opts?: {
    childRef?: LegacyChildRefOptions;
    specShaped?: boolean;
    skipSpecDef?: boolean;
    namedDefs?: ReadonlyMap<object, string>;
  },
): ConvertedTypeModel {
  const ctx: WalkContext = {
    options: opts?.childRef,
    specShaped: opts?.specShaped,
    namedDefs: opts?.namedDefs,
    active: new Map(),
    activeSpecDefs: new Map(),
    cycleHit: new Set(),
    defs: {},
    activeRefs: new Set(),
    strictObjects: new WeakSet(),
    hasStripObject: false,
    lazyCounter: 0,
  };
  const w = walkZod(schema, ctx, Boolean(opts?.skipSpecDef));
  return Object.freeze<ConvertedTypeModel>({
    type: w.never ? {type: 'union', variants: []} : w.type,
    ...(Object.keys(ctx.defs).length ? {types: Object.freeze(ctx.defs)} : {}),
    ...(w.emptyNonStrict ? {openEmptyStub: true} : {}),
    ...(w.mode === 'strip' || ctx.hasStripObject ? {stripUnknown: true} : {}),
  });
}

/** Directly converts any Zod schema into a frozen canonical {@link TypeDefinition}, cached per options. */
export function zodToTypeDef(schema: Zod, options?: LegacyChildRefOptions): ConvertedTypeModel {
  const key = options ?? DEFAULT_KEY;
  let cache = typeDefCache.get(key);
  if (!cache) {
    cache = new WeakMap();
    typeDefCache.set(key, cache);
  }
  let hit = cache.get(schema);
  if (!hit) {
    hit = walkRoot(schema, {childRef: options});
    cache.set(schema, hit);
  }
  return hit;
}

/** Returns whether `schema` contains custom Zod runtime effects or untranslated built-in checks. */
export function hasCustomZodEffects(schema: Zod): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const cached = customEffectsCache.get(schema);
  if (cached !== undefined) return cached;
  const visited = new Set<object>();
  const walk = (node?: Zod): boolean => {
    if (!node || typeof node !== 'object' || visited.has(node)) return false;
    visited.add(node);
    if (canonicalSchemas.has(node)) return false;
    if (node === V09CheckRule || node === CheckRuleSchema) return true;
    const def = getDef(node);
    const tn = def?.typeName;
    if (!tn) return false;
    if (tn === 'ZodEffects') return !isExclusiveUnionGuard(node);
    if (UNSUPPORTED.has(tn)) return true;
    if (tn === 'ZodString')
      return (def.checks ?? []).some(c => !c.kind || !TRANSLATED_STR.has(c.kind));
    if (tn === 'ZodNumber') {
      return (def.checks ?? []).some(
        c => c.kind !== 'int' && !((c.kind === 'min' || c.kind === 'max') && c.inclusive !== false),
      );
    }
    if (tn === 'ZodPipeline' && isExclusiveUnion(node))
      return (getDef(def.out)?.options ?? []).some(walk);
    const wrapped = unwrapLayer(def);
    if (wrapped) return walk(wrapped);
    const comb = combinatorChildren(def);
    if (comb) return comb.some(walk);
    if (tn === 'ZodArray' || tn === 'ZodRecord')
      return walk(tn === 'ZodArray' ? def.type : def.valueType);
    if (tn === 'ZodTuple') return (def.items ?? []).some(walk) || walk(def.rest ?? undefined);
    if (tn === 'ZodObject') {
      const catchall = getDef(def.catchall)?.typeName !== 'ZodNever' ? def.catchall : undefined;
      return Object.values(getShape(node)).some(walk) || walk(catchall);
    }
    return false;
  };
  const result = walk(schema);
  customEffectsCache.set(schema, result);
  return result;
}

// --- Envelope Mixin Layout (Zod AST -> ModelEnvelopeLayout) ---

type PropDecl = {schema: Zod; siblings: Readonly<Record<string, Zod>>};

function collectDeclared(
  schema?: Zod,
  declared = new Map<string, PropDecl[]>(),
  visited = new Set<object>(),
): Map<string, PropDecl[]> {
  for (let cur = schema; cur && !visited.has(cur); ) {
    visited.add(cur);
    const def = getDef(cur);
    if (!def) break;
    if (def.typeName === 'ZodObject') {
      const siblings = getShape(cur);
      for (const [k, prop] of Object.entries(siblings)) {
        let list = declared.get(k);
        if (!list) {
          list = [];
          declared.set(k, list);
        }
        list.push({schema: prop, siblings});
      }
      return declared;
    }
    const comb = combinatorChildren(def);
    if (comb) {
      for (const c of comb) collectDeclared(c, declared, visited);
      return declared;
    }
    cur = unwrapLayer(def);
  }
  return declared;
}

const unwrapStd = (s: Zod) =>
  walkChain(s, (n, d) => (isStandardMixinSchema(n) || !unwrapLayer(d) ? n : 'next'), s);

function isStdMixinProp(key: ComponentMixinKey, {schema: prop, siblings}: PropDecl): boolean {
  const inner = unwrapStd(prop);
  if (isStandardMixinSchema(prop) || isStandardMixinSchema(inner)) return true;
  const d = getDef(inner);
  if (key === 'checks') {
    const elem = d?.typeName === 'ZodArray' && d.type ? unwrapStd(d.type) : undefined;
    return Boolean(
      elem &&
      (isStandardMixinSchema(elem) || parseRefDesc(elem, getDesc(elem)).defName === 'CheckRule'),
    );
  }
  if (key === 'accessibility')
    return parseRefDesc(inner, getDesc(inner)).defName === 'AccessibilityAttributes';
  if (!Object.hasOwn(siblings, 'id')) return false;
  if (key === 'catalogId') return d?.typeName === 'ZodString';
  if (d?.typeName !== 'ZodObject') return false;
  const keys = Object.keys(getShape(inner));
  return keys.length === 1 && keys[0] === 'extensions';
}

/** Collects every object property key a Zod schema declares across wrappers and combinators. */
export const getDeclaredZodKeys = (schema: Zod): Set<string> =>
  new Set(collectDeclared(schema).keys());

/** Computes the envelope mixin layout of a legacy Zod component schema. */
export function zodToComponentEnvelopeLayout(schema: Zod): ModelEnvelopeLayout {
  if (!schema || typeof schema !== 'object') return {customKeys: new Set(), schemaKeys: new Map()};
  const cached = envelopeCache.get(schema);
  if (cached) return cached;
  const declared = collectDeclared(schema);
  const [customKeys, schemaKeys] = [
    new Set<ComponentMixinKey>(),
    new Map<ComponentMixinKey, string>(),
  ];
  for (const key of COMPONENT_MIXIN_KEYS) {
    const [atKey, bare] = [atMixinKey(key), declared.get(key)];
    const bareStd = bare?.every(d => isStdMixinProp(key, d)) ?? false;
    if (declared.has(atKey)) {
      schemaKeys.set(key, atKey);
      if (bare && !bareStd) customKeys.add(key);
    } else if (bare) {
      if (bareStd) schemaKeys.set(key, key);
      else customKeys.add(key);
    }
  }
  const layout: ModelEnvelopeLayout = {customKeys, schemaKeys};
  envelopeCache.set(schema, layout);
  return layout;
}

// --- Component / Function / Theme / JSON Schema Outbound Helpers ---

type ZodCompMeta = Pick<ComponentDefinition, 'allowedParents' | 'allowedChildren' | 'metadata'>;
type ZodFnMeta = Pick<
  FunctionDefinition,
  'description' | 'allowedCallers' | 'requiresUserActivation'
>;

function attachSpecHint(
  node: object,
  schema: Zod,
  ann: SpecAnnotation,
  specShaped: boolean,
  extra?: SpecEmissionHint,
): void {
  const coreDef = getDef(coreZod(schema));
  const mode = coreDef?.typeName === 'ZodObject' ? closureModeOf(coreDef.unknownKeys) : undefined;
  const closure = specShaped
    ? (ann.closure ?? (mode === 'strict' ? 'additionalProperties' : 'none'))
    : undefined;
  const patch = pickDefined({
    specShaped: specShaped ? (true as const) : undefined,
    closure,
    requiredOrder: specShaped ? ann.required : undefined,
    extraKeywords: specShaped ? ann.keywords : undefined,
    ...extra,
  });
  if (Object.keys(patch).length) mergeHint(node, patch);
}

const resolveRootObj = (type: TD, types?: Types): ObjectTypeDefinition | undefined => {
  const root =
    type.type === 'ref' && types && Object.hasOwn(types, type.ref) ? types[type.ref] : type;
  return root.type === 'object' ? root : undefined;
};

function collectStdMixinProps(
  name: string,
  stdDefs: Readonly<Obj>,
  out: Set<string>,
  seen = new Set<unknown>(),
): void {
  const def = stdDefs[name];
  if (!def || typeof def !== 'object' || seen.has(def)) return;
  seen.add(def);
  const obj = def as Obj;
  if (obj['properties'] && typeof obj['properties'] === 'object')
    for (const k of Object.keys(obj['properties'])) out.add(k);
  for (const sub of Array.isArray(obj['allOf']) ? obj['allOf'] : []) {
    if (!sub || typeof sub !== 'object') continue;
    const s = sub as Obj;
    if (typeof s['$ref'] === 'string' && s['$ref'].startsWith('#/$defs/')) {
      collectStdMixinProps(s['$ref'].slice('#/$defs/'.length), stdDefs, out, seen);
    } else if (s['properties'] && typeof s['properties'] === 'object') {
      for (const k of Object.keys(s['properties'])) out.add(k);
    }
  }
}

type DefOpts = {
  readonly name?: string;
  readonly definitions?: Readonly<Record<string, Zod>>;
  readonly protocolVersion?: string;
};
type CompOpts = LegacyChildRefOptions & {readonly protocolVersion?: string};
type CompRes = {
  readonly definition: ComponentDefinition;
  readonly types?: Types;
  readonly mixinTypes?: Types;
};
type FnRes = {readonly definition: FunctionDefinition; readonly types?: Types};
type CompApiIn = {readonly name: string; readonly schema: Zod} & ZodCompMeta;
type FnApiIn = {
  readonly name: string;
  readonly returnType: string;
  readonly schema: Zod;
} & ZodFnMeta;

const writeDefs = (defs: Obj, types: Types | undefined, opts: {protocolVersion: string}) => {
  for (const [k, v] of Object.entries(types ?? {}))
    if (!Object.hasOwn(defs, k)) defs[k] = typeDefinitionToJsonSchema(v, opts);
};

/** Converts a legacy Zod schema to a JSON Schema fragment via `zodToTypeDef`. */
export function legacyZodToJsonSchema(
  schema: Zod,
  options?: {readonly protocolVersion?: string},
): Obj {
  const codecOpts = {protocolVersion: options?.protocolVersion ?? '1.0'};
  const {type, types} = zodToTypeDef(schema);
  const json = typeDefinitionToJsonSchema(type, codecOpts);
  if (types && Object.keys(types).length) {
    const defs: Obj = {};
    writeDefs(defs, types, codecOpts);
    json['$defs'] = defs;
  }
  return json;
}

/** Converts a Zod schema to JSON Schema with optional named `$defs`. */
export function zodToJsonSchemaWithDefs(schema: Zod, options?: DefOpts): Obj {
  const codecOpts = {protocolVersion: options?.protocolVersion ?? '0.9'};
  const defEntries = Object.entries(options?.definitions ?? {});
  const namedDefs = new Map<object, string>(defEntries.map(([k, s]) => [s, k]));
  const result = walkRoot(schema, {namedDefs});
  const defs: Obj = {};
  writeDefs(defs, result.types, codecOpts);
  for (const [k, s] of defEntries) {
    if (Object.hasOwn(defs, k)) continue;
    const w = walkRoot(s, {namedDefs, skipSpecDef: true});
    defs[k] = typeDefinitionToJsonSchema(w.type, codecOpts);
    writeDefs(defs, w.types, codecOpts);
  }
  const inlineLazy = (node: unknown, done: Set<string>): unknown => {
    if (Array.isArray(node)) return node.map(x => inlineLazy(x, done));
    if (!node || typeof node !== 'object') return node;
    const obj = node as Obj;
    const r = obj['$ref'];
    if (typeof r === 'string' && r.startsWith('#/$defs/__lazy_')) {
      const dn = r.slice('#/$defs/'.length);
      if (!done.has(dn) && Object.hasOwn(defs, dn)) {
        done.add(dn);
        return cloneJson(defs[dn]);
      }
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, inlineLazy(v, done)]));
  };
  const root = inlineLazy(typeDefinitionToJsonSchema(result.type, codecOpts), new Set()) as Obj;
  if (options?.name) {
    defs[options.name] = root;
    return {'$ref': `#/$defs/${options.name}`, '$defs': defs};
  }
  return Object.keys(defs).length ? {...root, '$defs': defs} : root;
}

/** Converts a `specDef()`-annotated Zod model into a named canonical {@link DataTypeDefinition}. */
export function zodDefModelToTypeDef(defModel: Zod): {
  readonly name: string;
  readonly type: DataTypeDefinition;
  readonly types?: Types;
} {
  const name = collectSpec(defModel).defName;
  if (name === undefined)
    throw new Error('A catalog definition model must be named with specDef().');
  const res = walkRoot(defModel, {specShaped: true, skipSpecDef: true});
  return {name, type: res.type as DataTypeDefinition, types: res.types};
}

/** Converts a legacy Zod component schema into a {@link ComponentDefinition} plus `specDef()` types. */
export function zodComponentToDefinitionWithTypes(
  name: string,
  schema: Zod,
  meta?: ZodCompMeta,
  options?: CompOpts,
): CompRes {
  const specAnn = collectSpec(schema);
  const specShaped = specAnn.mixins !== undefined;
  const walked = specShaped
    ? walkRoot(schema, {childRef: options, specShaped: true})
    : zodToTypeDef(schema, options);
  const {type, types: walkedTypes} = walked;
  const layout = zodToComponentEnvelopeLayout(schema);
  const checkable =
    specAnn.mixins?.includes('Checkable') || layout.schemaKeys.has('checks') ? true : undefined;
  const obj = resolveRootObj(type, walkedTypes);
  const allProps = obj?.properties ?? [];
  const rawParams = allProps.filter(p => {
    const mk = p.name as ComponentMixinKey;
    return (
      !FORBIDDEN_COMPONENT_PARAM_NAMES.has(p.name) &&
      !(layout.schemaKeys.has(mk) && !layout.customKeys.has(mk))
    );
  });
  const plainZodMixins = !specShaped
    ? allProps.filter(p => p.name !== 'id' && p.name !== 'component' && !rawParams.includes(p))
    : undefined;
  const mixinTypes: Record<string, DataTypeDefinition> = {};
  const addl = obj?.additionalProperties;
  const openAddl = addl !== false && addl !== undefined ? addl : undefined;
  let inheritedProps: Set<string> | undefined;
  let mixinRefs: string[] | undefined;
  if (specShaped) {
    const stdDefs = standardDefsForVersion(options?.protocolVersion ?? '1.0');
    [mixinRefs, inheritedProps] = [[], new Set(['id', 'component'])];
    for (const mixin of specAnn.mixins ?? []) {
      if (typeof mixin === 'string') {
        mixinRefs.push(mixin);
        collectStdMixinProps(mixin, stdDefs, inheritedProps);
      } else {
        const mName = collectSpec(mixin).defName;
        if (mName === undefined)
          throw new Error('A component mixin model must be named with specDef().');
        mixinRefs.push(`#/$defs/${mName}`);
        const core = coreZod(mixin);
        if (getDef(core)?.typeName === 'ZodObject')
          for (const k of Object.keys(getShape(core))) inheritedProps.add(k);
        const mWalked = walkRoot(mixin, {specShaped: true, skipSpecDef: true});
        mixinTypes[mName] = mWalked.type as DataTypeDefinition;
        Object.assign(mixinTypes, mWalked.types);
      }
    }
  }
  const parameters = inheritedProps
    ? [
        ...rawParams.filter(p => !inheritedProps!.has(p.name)),
        ...rawParams.filter(p => inheritedProps!.has(p.name)),
      ]
    : rawParams;
  const compFields = pickDefined({
    description: type.description,
    checkable,
    parameters: parameters.length ? parameters : undefined,
    atLeastOneOf: obj?.atLeastOneOf,
    allowedParents: meta?.allowedParents ? [...meta.allowedParents] : undefined,
    allowedChildren: meta?.allowedChildren ? [...meta.allowedChildren] : undefined,
    metadata: meta?.metadata,
  });
  const definition: ComponentDefinition = {name, ...compFields};
  const extraHint: SpecEmissionHint = {
    plainZod: !specShaped || undefined,
    plainZodMixins: plainZodMixins?.length ? plainZodMixins : undefined,
    mixinRefs,
    inheritedProps,
    openAdditionalProperties: openAddl,
  };
  attachSpecHint(definition, schema, specAnn, specShaped, extraHint);
  const out: CompRes = {
    definition,
    ...(walkedTypes && Object.keys(walkedTypes).length ? {types: {...walkedTypes}} : {}),
    ...(Object.keys(mixinTypes).length ? {mixinTypes} : {}),
  };
  return out;
}

/** Converts a legacy Zod component schema directly into a canonical {@link ComponentDefinition}. */
export const zodComponentToDefinition = (
  name: string,
  schema: Zod,
  meta?: ZodCompMeta,
  options?: CompOpts,
) => zodComponentToDefinitionWithTypes(name, schema, meta, options).definition;

/** Converts a legacy Zod function schema into a {@link FunctionDefinition} plus `specDef()` types. */
export function zodFunctionToDefinitionWithTypes(
  name: string,
  returnType: string,
  schema: Zod,
  meta?: ZodFnMeta,
): FnRes {
  const specAnn = collectSpec(schema);
  const specShaped = Object.keys(specAnn).length > 0;
  const {type, types} = specShaped ? walkRoot(schema, {specShaped: true}) : zodToTypeDef(schema);
  const obj = resolveRootObj(type, types);
  const parameters = obj?.properties as readonly DataParameterDefinition[] | undefined;
  const addl = obj?.additionalProperties;
  const additionalParameters =
    addl === true || typeof addl === 'object' ? (addl as boolean | DataTypeDefinition) : undefined;
  const rt = (
    FUNCTION_RETURN_SHORTHANDS.has(returnType) ? returnType : 'any'
  ) as FunctionReturnDefinition;
  const fnFields = pickDefined({
    description: meta?.description ?? type.description,
    allowedCallers: meta?.allowedCallers,
    requiresUserActivation: meta?.requiresUserActivation,
    parameters: parameters?.length ? parameters : undefined,
    atLeastOneOf: obj?.atLeastOneOf,
    additionalParameters,
  });
  const definition: FunctionDefinition = {name, returnType: rt, ...fnFields};
  attachSpecHint(definition, schema, specAnn, specShaped, {
    rawNonObjectType: type.type !== 'object' ? type : undefined,
  });
  return {definition, ...(types ? {types} : {})};
}

/** Converts a legacy Zod function schema directly into a canonical {@link FunctionDefinition}. */
export const zodFunctionToDefinition = (
  name: string,
  returnType: string,
  schema: Zod,
  meta?: ZodFnMeta,
) => zodFunctionToDefinitionWithTypes(name, returnType, schema, meta).definition;

/** Converts a legacy Zod theme schema directly into a canonical {@link SurfacePropertiesDefinition}. */
export function zodThemeToSurfaceProperties(schema: Zod): SurfacePropertiesDefinition | undefined {
  const specAnn = collectSpec(schema);
  const specShaped = Object.keys(specAnn).length > 0;
  const {type} = specShaped ? walkRoot(schema, {specShaped: true}) : zodToTypeDef(schema);
  if (type.type !== 'object') return undefined;
  const props = type.properties as readonly DataParameterDefinition[] | undefined;
  const addl = type.additionalProperties as boolean | DataTypeDefinition | undefined;
  const sp: SurfacePropertiesDefinition = pickDefined({
    description: type.description,
    properties: props?.length ? props : undefined,
    additionalProperties: addl,
  });
  attachSpecHint(sp, schema, specAnn, specShaped);
  return sp;
}

/** Wraps a legacy Zod component API with a derived canonical `definition`. */
export const fromZodComponent = <T extends CompApiIn>(
  api: T,
): T & {readonly definition: ComponentDefinition} => ({
  ...api,
  definition: zodComponentToDefinition(api.name, api.schema, api),
});

/** Wraps a legacy Zod function API with a derived canonical `definition`. */
export const fromZodFunction = <T extends FnApiIn>(
  api: T,
): T & {readonly definition: FunctionDefinition} => ({
  ...api,
  definition: zodFunctionToDefinition(api.name, api.returnType, api.schema, api),
});
