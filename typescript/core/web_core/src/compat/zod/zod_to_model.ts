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
  convertCommonRef,
  extractConditionalFormats,
  extractSingleAtLeastOneOfGroup,
  inferEnumValueType,
  isEnumPrimitive,
  pickDefined,
  refFragmentName,
  typeDefinitionToJsonSchema,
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

// Register standard protocol mixin Zod schemas so component_envelope.ts stays zero-Zod.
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
}

type ClosureMode = 'strip' | 'strict' | 'passthrough';
type WalkResult = {
  type: TypeDefinition;
  mode?: ClosureMode;
  emptyNonStrict?: boolean;
  never?: boolean;
};

interface ZodDefLike {
  typeName?: string;
  description?: string;
  innerType?: z.ZodTypeAny;
  schema?: z.ZodTypeAny;
  type?: z.ZodTypeAny;
  getter?: () => z.ZodTypeAny;
  left?: z.ZodTypeAny;
  right?: z.ZodTypeAny;
  options?: readonly z.ZodTypeAny[];
  in?: z.ZodTypeAny;
  out?: z.ZodTypeAny;
  effect?: {type?: string};
  shape?: (() => Record<string, z.ZodTypeAny>) | Record<string, z.ZodTypeAny>;
  unknownKeys?: string;
  catchall?: z.ZodTypeAny;
  valueType?: z.ZodTypeAny;
  value?: unknown;
  values?: readonly unknown[] | Record<string, unknown>;
  checks?: readonly {kind?: string; value?: unknown; inclusive?: boolean; regex?: RegExp}[];
  defaultValue?: () => unknown;
  minLength?: {value: number} | null;
  maxLength?: {value: number} | null;
  exactLength?: {value: number} | null;
  items?: readonly z.ZodTypeAny[];
  rest?: z.ZodTypeAny | null;
}

interface WalkContext {
  options?: LegacyChildRefOptions;
  active: Map<object, string>;
  activeSpecDefs: Map<object, string>;
  cycleHit: Set<string>;
  defs: Record<string, DataTypeDefinition>;
  activeRefs: Set<string>;
  strictObjects: WeakSet<object>;
  lazyCounter: number;
}

const wordSet = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const SINGLE_REFS = wordSet('ComponentId Child ChildComponentId');
const LIST_REFS = wordSet('ChildList TemplateChildList ChildrenItem TemplateItem');
const COMBINATORS = wordSet('ZodUnion ZodDiscriminatedUnion ZodIntersection ZodPipeline');
const DYNAMIC_BASES = wordSet('string number integer boolean enum array object');
const TRANSLATED_STR = wordSet('min max length regex email url datetime date time');
const UNSUPPORTED_TYPES = wordSet(
  'ZodDate ZodBigInt ZodSet ZodMap ZodSymbol ZodFunction ZodPromise ZodNaN',
);
const RETURN_SHORTHANDS: ReadonlySet<string> = new Set(FUNCTION_RETURN_SHORTHANDS);
const STRING_FORMATS: Readonly<Record<string, string>> = {
  email: 'email',
  url: 'uri',
  datetime: 'date-time',
  date: 'date',
  time: 'time',
};
const MAX_DISTRIBUTED_VARIANTS = 64;
const NEVER_RESULT: WalkResult = {type: {type: 'any'}, never: true};
const DEFAULT_OPTS_KEY = {};
const typeDefCache = new WeakMap<object, WeakMap<object, ConvertedTypeModel>>();
const customEffectsCache = new WeakMap<object, boolean>();
const envelopeLayoutCache = new WeakMap<object, ModelEnvelopeLayout>();

const maxOpt = (a?: number, b?: number) =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b);
const minOpt = (a?: number, b?: number) =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);
const getDef = (s: unknown): ZodDefLike | undefined =>
  s && typeof s === 'object' ? (s as {_def?: ZodDefLike})._def : undefined;
const getDesc = (s: z.ZodTypeAny): string | undefined => {
  const d = s.description ?? getDef(s)?.description;
  return typeof d === 'string' ? d : undefined;
};
function getObjectShape(s: z.ZodTypeAny): Record<string, z.ZodTypeAny> {
  const raw = (s as {shape?: unknown}).shape ?? getDef(s)?.shape;
  if (typeof raw === 'function') return (raw as () => Record<string, z.ZodTypeAny>)();
  return raw && typeof raw === 'object' ? (raw as Record<string, z.ZodTypeAny>) : {};
}

const INNER_WRAPPERS = wordSet('ZodOptional ZodNullable ZodDefault ZodCatch ZodReadonly');

function unwrapSingleLayer(def: ZodDefLike | undefined): z.ZodTypeAny | undefined {
  const tn = def?.typeName;
  if (!tn) return undefined;
  if (INNER_WRAPPERS.has(tn)) return def.innerType;
  return tn === 'ZodEffects'
    ? def.schema
    : tn === 'ZodBranded'
      ? def.type
      : tn === 'ZodLazy'
        ? def.getter?.()
        : undefined;
}

function walkChain<R>(
  s: z.ZodTypeAny,
  step: (n: z.ZodTypeAny, d: ZodDefLike) => R | 'next',
  fb: R,
): R {
  let cur: z.ZodTypeAny | undefined = s;
  const seen = new Set<object>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const def = getDef(cur);
    if (!def) break;
    const out = step(cur, def);
    if (out !== 'next') return out;
    cur = unwrapSingleLayer(def);
  }
  return fb;
}

const hasTransform = (s: z.ZodTypeAny) =>
  walkChain(
    s,
    (_, d) =>
      d.typeName === 'ZodEffects' &&
      (d.effect?.type === 'transform' || d.effect?.type === 'preprocess')
        ? true
        : 'next',
    false,
  );
const isNullishZod = (s: z.ZodTypeAny) =>
  walkChain(
    s,
    (_, d) => (d.typeName === 'ZodNull' || d.typeName === 'ZodUndefined' ? true : 'next'),
    false,
  );
const isOptionalZod = (s: z.ZodTypeAny) =>
  walkChain(
    s,
    (_, d) =>
      d.typeName === 'ZodOptional' || d.typeName === 'ZodDefault'
        ? true
        : d.typeName === 'ZodNullable'
          ? false
          : 'next',
    false,
  );
const isInheritedDesc = (s: z.ZodTypeAny, desc: string) =>
  walkChain(
    s,
    (_, d) => {
      if (d.typeName === 'ZodUnion' && d.options?.length) return getDesc(d.options[0]) === desc;
      if (d.typeName === 'ZodIntersection' && d.left) return getDesc(d.left) === desc;
      const inner = unwrapSingleLayer(d);
      return inner && getDesc(inner) === desc ? 'next' : false;
    },
    false,
  );

function parseRefDesc(schema: z.ZodTypeAny, desc?: string): {defName?: string; prose?: string} {
  if (!desc || isInheritedDesc(schema, desc)) return {};
  if (!desc.startsWith('REF:')) return {prose: desc};
  const body = desc.slice(4);
  const pipe = body.indexOf('|');
  const defName = refFragmentName(pipe === -1 ? body : body.slice(0, pipe)) || undefined;
  return {defName, prose: pipe === -1 ? undefined : body.slice(pipe + 1).trim() || undefined};
}

function resolveAnnotatedRef(
  schema: z.ZodTypeAny,
  defName: string | undefined,
  prose: string | undefined,
  meta: TypeMeta,
  opts?: LegacyChildRefOptions,
): TypeDefinition | undefined {
  const marked = childRefKindOf(schema);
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
  if (prose && singleSet.has(prose)) return {type: 'child'};
  return undefined;
}

function isUnmarkedBindObj(def: TypeDefinition): boolean {
  if (def.type !== 'object') return false;
  const props = def.properties ?? [];
  const names = new Set(props.map(p => p.name));
  if (names.has('componentId') && (names.has('path') || names.has('dataBinding'))) return false;
  const singlePath = props.length === 1 && (names.has('@path') || names.has('path'));
  return singlePath || names.has('@call') || names.has('call');
}

function flattenUnion(
  variants: readonly TypeDefinition[],
  out: TypeDefinition[] = [],
): TypeDefinition[] {
  for (const v of variants) {
    if (v.type === 'union' && !v.dynamic) flattenUnion(v.variants, out);
    else out.push(v);
  }
  return out;
}

function collapseDynamic(
  variants: readonly TypeDefinition[],
  meta: TypeMeta,
  activeRefs?: ReadonlySet<string>,
): TypeDefinition | undefined {
  let [hasBind, hasCall, hasUnmarked] = [false, false, false];
  const bases: TypeDefinition[] = [];
  for (const v of flattenUnion(variants)) {
    if (v.type === 'ref' && activeRefs?.has(v.ref)) continue;
    if (v.type === 'dataBinding') hasBind = true;
    else if (v.type === 'functionCall') hasCall = true;
    else if (isUnmarkedBindObj(v)) hasUnmarked = true;
    else bases.push(v);
  }
  if (bases.length !== 1) return undefined;
  const base = bases[0];
  const scalarOk =
    (hasBind || hasCall || hasUnmarked) && base.type !== 'object' && base.type !== 'any';
  const ok = (hasBind && hasCall) || scalarOk;
  return ok && DYNAMIC_BASES.has(base.type)
    ? ({...base, dynamic: true, ...meta} as TypeDefinition)
    : undefined;
}

// --- Intersection & Pipeline Algebra ---

function resolveAlg(
  t: TypeDefinition,
  ctx: WalkContext,
): {type: TypeDefinition; activeCycle: boolean} {
  let cur = t;
  const seen = new Set<string>();
  while (cur.type === 'ref') {
    if (ctx.activeRefs.has(cur.ref) || seen.has(cur.ref)) return {type: cur, activeCycle: true};
    const target = ctx.defs[cur.ref];
    if (!target) return {type: cur, activeCycle: false};
    seen.add(cur.ref);
    cur = target;
  }
  return {type: cur, activeCycle: false};
}

const isObjClosed = (t: ObjectTypeDefinition, m?: ClosureMode) =>
  m === 'strict'
    ? true
    : m === 'passthrough'
      ? false
      : t.additionalProperties === false || t.additionalProperties === undefined;
const propsMap = (o: ObjectTypeDefinition) => new Map((o.properties ?? []).map(p => [p.name, p]));

function mergeRange(loA?: number, loB?: number, hiA?: number, hiB?: number) {
  const [lo, hi] = [maxOpt(loA, loB), minOpt(hiA, hiB)];
  return lo !== undefined && hi !== undefined && lo > hi ? 'never' : {lo, hi};
}

const hasDynFlag = (t: TypeDefinition): boolean => (t as {dynamic?: boolean}).dynamic === true;

function withDyn(
  merged: TypeDefinition,
  dyn: boolean,
  extra?: Record<string, unknown>,
): WalkResult {
  const base = extra ? ({...merged, ...pickDefined(extra)} as TypeDefinition) : merged;
  if (dyn) return {type: {...base, dynamic: true} as TypeDefinition};
  if (!hasDynFlag(base)) return {type: base};
  const {dynamic: _d, ...rest} = base as TypeDefinition & {dynamic?: boolean};
  return {type: rest as TypeDefinition};
}

function mapUnion(
  u: UnionTypeDefinition,
  fn: (v: TypeDefinition) => WalkResult,
  ctx: WalkContext,
): WalkResult {
  const out: TypeDefinition[] = [];
  let mode: ClosureMode | undefined;
  for (const v of u.variants) {
    if (resolveAlg(v, ctx).activeCycle) continue;
    const r = fn(v);
    if (r.never) continue;
    if (r.type.type === 'union' && !r.type.dynamic) out.push(...r.type.variants);
    else out.push(r.type);
    mode ??= r.mode;
    if (out.length > MAX_DISTRIBUTED_VARIANTS) return {type: {type: 'any'}};
  }
  if (!out.length) return NEVER_RESULT;
  return {
    type: out.length === 1 ? out[0] : {type: 'union', variants: out, exclusive: u.exclusive},
    mode,
  };
}

const makeObjType = (
  props: ComponentParameterDefinition[],
  additionalProperties: boolean | TypeDefinition,
  meta?: TypeMeta,
): ObjectTypeDefinition => ({
  type: 'object',
  ...(props.length ? {properties: props} : {}),
  additionalProperties,
  ...meta,
});

function intersectObjects(
  lRes: WalkResult,
  rRes: WalkResult,
  left: ObjectTypeDefinition,
  right: ObjectTypeDefinition,
  ctx: WalkContext,
): WalkResult {
  const [lMap, rMap] = [propsMap(left), propsMap(right)];
  const lStrict = lRes.mode === 'strict' || ctx.strictObjects.has(left);
  const rStrict = rRes.mode === 'strict' || ctx.strictObjects.has(right);
  const lenient = Boolean(ctx.options?.lenientIntersection);
  const props: ComponentParameterDefinition[] = [];
  for (const key of new Set([...lMap.keys(), ...rMap.keys()])) {
    const [lp, rp] = [lMap.get(key), rMap.get(key)];
    const req = Boolean(lp?.required || rp?.required);
    let sub: WalkResult;
    if (lp && rp) sub = intersectTypeDefs({type: lp}, {type: rp}, ctx);
    else {
      const prop = (lp ?? rp)!;
      if (lp ? rStrict : lStrict) {
        if (req && !lenient) return NEVER_RESULT;
        continue;
      }
      const oa = lp ? right.additionalProperties : left.additionalProperties;
      if (typeof oa === 'object' && prop.type !== 'action') {
        sub = intersectTypeDefs({type: lp ? prop : oa}, {type: lp ? oa : prop}, ctx);
        if (
          ctx.options?.catchallDynamic &&
          !sub.never &&
          prop.type !== 'child' &&
          prop.type !== 'childList' &&
          hasDynFlag(oa) &&
          DYNAMIC_BASES.has(sub.type.type)
        ) {
          sub = withDyn(sub.type, true);
        }
      } else {
        sub = {type: prop};
      }
    }
    if (sub.never) {
      if (req && !lenient) return NEVER_RESULT;
      continue;
    }
    props.push(makeParam(key, req, sub.type));
  }
  const bothPass = lRes.mode === 'passthrough' && rRes.mode === 'passthrough';
  const mode: ClosureMode = lStrict || rStrict ? 'strict' : bothPass ? 'passthrough' : 'strip';
  const [la, ra] = [left.additionalProperties, right.additionalProperties];
  let addl: boolean | TypeDefinition = false;
  if (!lStrict && !rStrict) {
    if (typeof la === 'object' && typeof ra === 'object') {
      const sub = intersectTypeDefs(ok(la), ok(ra), ctx);
      addl = sub.never ? false : sub.type;
    } else if (typeof la === 'object' || typeof ra === 'object')
      addl = typeof la === 'object' ? la : (ra as TypeDefinition);
    else if (la === true || ra === true) addl = true;
  }
  return {
    type: makeObjType(props, addl),
    mode,
    emptyNonStrict: Boolean(lRes.emptyNonStrict && rRes.emptyNonStrict),
  };
}

function intersectTypeDefs(lRes: WalkResult, rRes: WalkResult, ctx: WalkContext): WalkResult {
  if (lRes.never || rRes.never) return NEVER_RESULT;
  const [lR, rR] = [resolveAlg(lRes.type, ctx), resolveAlg(rRes.type, ctx)];
  if (lR.activeCycle) return rRes;
  if (rR.activeCycle) return lRes;
  const [left, right] = [lR.type, rR.type];

  if (left.type === 'union')
    return mapUnion(left, v => intersectTypeDefs({type: v}, rRes, ctx), ctx);
  if (right.type === 'union')
    return mapUnion(right, v => intersectTypeDefs(lRes, {type: v}, ctx), ctx);
  if (left.type === 'any') return rRes;
  if (right.type === 'any') return lRes;
  if (left.type === 'object' && right.type === 'object')
    return intersectObjects(lRes, rRes, left, right, ctx);
  if (left.type === 'child' || right.type === 'child') {
    const [node, other] = left.type === 'child' ? [left, right] : [right, left];
    return other.type === 'child' || other.type === 'string' ? ok(node) : NEVER_RESULT;
  }
  if (left.type === 'childList' || right.type === 'childList') {
    const [node, other] = left.type === 'childList' ? [left, right] : [right, left];
    if (other.type === 'childList' || other.type === 'object') return ok(node);
    const okArr =
      other.type === 'array' &&
      (!other.items || !intersectTypeDefs(ok({type: 'child'}), ok(other.items), ctx).never);
    return okArr ? ok(node) : NEVER_RESULT;
  }
  const isWire = (t: TypeDefinition) =>
    t.type === 'action' || t.type === 'dataBinding' || t.type === 'functionCall';
  if (isWire(left) && right.type === 'object') return lRes;
  if (isWire(right) && left.type === 'object') return rRes;

  const dyn = hasDynFlag(left) && hasDynFlag(right);
  if (left.type === 'array' && right.type === 'array') {
    const rng = mergeRange(left.minItems, right.minItems, left.maxItems, right.maxItems);
    const ir =
      left.items && right.items
        ? intersectTypeDefs(ok(left.items), ok(right.items), ctx)
        : undefined;
    if (rng === 'never' || ir?.never) return NEVER_RESULT;
    const items = ir ? ir.type : (left.items ?? right.items);
    return withDyn({...left, ...right, type: 'array', ...pickDefined({items})}, dyn, {
      minItems: rng.lo,
      maxItems: rng.hi,
    });
  }
  if (left.type === 'const' && right.type === 'const')
    return left.value === right.value ? ok(left) : NEVER_RESULT;
  if (
    (left.type === 'const' && right.type === 'enum') ||
    (left.type === 'enum' && right.type === 'const')
  ) {
    const [cN, eN] = left.type === 'const' ? [left, right] : [right, left];
    return eN.type === 'enum' &&
      cN.type === 'const' &&
      cN.value !== null &&
      eN.values.includes(cN.value)
      ? ok(cN)
      : NEVER_RESULT;
  }
  if (left.type === 'enum' && right.type === 'enum') {
    const values = left.values.filter(v => right.values.includes(v));
    return values.length ? withDyn({...left, ...right, values}, dyn) : NEVER_RESULT;
  }
  if (left.type === 'string' && right.type === 'string') {
    const rng = mergeRange(left.minLength, right.minLength, left.maxLength, right.maxLength);
    return rng === 'never'
      ? NEVER_RESULT
      : withDyn({...left, ...right, type: 'string'}, dyn, {minLength: rng.lo, maxLength: rng.hi});
  }
  if (
    (left.type === 'number' || left.type === 'integer') &&
    (right.type === 'number' || right.type === 'integer')
  ) {
    const rng = mergeRange(left.min, right.min, left.max, right.max);
    const type = left.type === 'integer' || right.type === 'integer' ? 'integer' : 'number';
    return rng === 'never'
      ? NEVER_RESULT
      : withDyn({...left, ...right, type}, dyn, {min: rng.lo, max: rng.hi});
  }
  return left.type === right.type
    ? withDyn({...left, ...right} as TypeDefinition, dyn)
    : NEVER_RESULT;
}

function pipeTypeDefs(
  inRes: WalkResult,
  outRes: WalkResult,
  isXform: boolean,
  ctx: WalkContext,
): WalkResult {
  if (inRes.never || outRes.never) return NEVER_RESULT;
  const [inR, outR] = [resolveAlg(inRes.type, ctx), resolveAlg(outRes.type, ctx)];
  if (inR.activeCycle) return outRes;
  if (outR.activeCycle) return inRes;
  const [inT, outT] = [inR.type, outR.type];
  if (inT.type === 'union')
    return mapUnion(inT, v => pipeTypeDefs({type: v}, outRes, isXform, ctx), ctx);
  if (outT.type === 'array' && inT.type === 'array') {
    if (!outT.items) return inRes;
    if (!inT.items) return outRes;
    const elem = pipeTypeDefs({type: inT.items}, {type: outT.items}, isXform, ctx);
    return elem.never ? NEVER_RESULT : {type: {...outT, items: elem.type}};
  }
  if (outT.type === 'object') {
    const outClosed = isObjClosed(outT, outRes.mode);
    const outMap = propsMap(outT);
    const inObj = inT.type === 'object' ? inT : undefined;
    const inClosed = Boolean(inObj && isObjClosed(inObj, inRes.mode) && !inRes.emptyNonStrict);
    const inMap = inObj ? propsMap(inObj) : undefined;
    const inCatch =
      inObj && typeof inObj.additionalProperties === 'object'
        ? inObj.additionalProperties
        : undefined;
    const props: ComponentParameterDefinition[] = [];
    const keys = outClosed ? outMap.keys() : new Set([...(inMap?.keys() ?? []), ...outMap.keys()]);
    for (const key of keys) {
      const [ip, op] = [inMap?.get(key), outMap.get(key)];
      if (inClosed && !ip) continue;
      if (op && (ip || inCatch)) {
        const sub = pipeTypeDefs({type: ip ?? inCatch!}, {type: op}, isXform, ctx);
        if (!sub.never) props.push(makeParam(key, Boolean(op.required), sub.type));
      } else if (op) props.push(op);
      else if (ip && !outClosed) props.push(ip);
    }
    const addl: boolean | TypeDefinition = outClosed
      ? false
      : typeof outT.additionalProperties === 'object'
        ? outT.additionalProperties
        : inObj
          ? (inObj.additionalProperties ?? false)
          : outT.additionalProperties === true;
    return {
      type: makeObjType(props, addl),
      mode: outClosed ? 'strict' : outRes.mode,
      emptyNonStrict: false,
    };
  }
  return isXform && inT.type === 'any' ? outRes : intersectTypeDefs(inRes, outRes, ctx);
}

// --- Direct Zod AST Walker ---

function applySpecKeywords(t: TypeDefinition, ann: SpecAnnotation): TypeDefinition {
  const kw = ann.keywords;
  const s = (k: string) => (typeof kw?.[k] === 'string' ? (kw[k] as string) : undefined);
  const n = (k: string) => (typeof kw?.[k] === 'number' ? (kw[k] as number) : undefined);
  if (t.type === 'string') {
    let format = s('format') ?? t.format;
    if (t.dynamic && ann.allOf) {
      for (const b of ann.allOf) {
        const fmts = extractConditionalFormats(b);
        if (fmts?.length) format = fmts.length === 1 ? fmts[0] : fmts;
      }
    }
    return {
      ...t,
      ...pickDefined({
        format,
        pattern: s('pattern'),
        minLength: n('minLength'),
        maxLength: n('maxLength'),
      }),
    };
  }
  if (t.type === 'number' || t.type === 'integer')
    return {...t, ...pickDefined({min: n('minimum'), max: n('maximum')})};
  if (t.type === 'object') {
    const group = extractSingleAtLeastOneOfGroup(kw?.['anyOf']);
    if (group) return {...t, atLeastOneOf: [group]};
  }
  return t;
}

const withMeta = (res: WalkResult, meta: TypeMeta): WalkResult =>
  meta.description && !res.never ? {...res, type: {...res.type, ...meta}} : res;

function buildUnionResult(
  rawOptions: readonly z.ZodTypeAny[],
  exclusive: boolean,
  ctx: WalkContext,
  meta: TypeMeta,
  outer?: {schema: z.ZodTypeAny; defName?: string},
): WalkResult {
  const hadNull = rawOptions.some(o => getDef(o)?.typeName === 'ZodNull');
  const variants = rawOptions
    .filter(o => !isNullishZod(o))
    .map(o => walkZod(o, ctx))
    .filter(r => !r.never)
    .map(r => r.type);
  if (outer) {
    const ref = resolveAnnotatedRef(outer.schema, outer.defName, undefined, meta, ctx.options);
    if (ref && ref.type !== 'child' && ref.type !== 'childList') return {type: ref};
    const hasArr = variants.some(
      v => v.type === 'array' && (v.items?.type === 'object' || v.items?.type === 'union'),
    );
    if (ref?.type === 'childList') {
      if (!hasArr) return {type: ref};
      if (!variants.some(v => v.type === 'childList')) variants.push({type: 'childList'});
    } else if (ref?.type === 'child') {
      if (!hasArr && !variants.some(v => v.type === 'childList')) return {type: ref};
      if (!variants.some(v => v.type === 'child')) variants.push({type: 'child'});
    }
  }
  const collapsed = collapseDynamic(variants, meta, ctx.activeRefs);
  if (collapsed) return {type: collapsed};
  if (!variants.length) return {type: {type: 'any', nullable: true, ...meta}};
  if (variants.length === 1) {
    const s = variants[0];
    return {
      type:
        hadNull && s.type === 'any'
          ? {...s, nullable: true, ...meta}
          : meta.description
            ? {...s, ...meta}
            : s,
    };
  }
  return {type: {type: 'union', variants, exclusive, ...meta}};
}

function walkNamedDef(
  activeMap: Map<object, string>,
  key: object,
  name: string,
  target: z.ZodTypeAny | undefined,
  meta: TypeMeta,
  ctx: WalkContext,
  onlyIfCyclic = false,
): WalkResult {
  const active = activeMap.get(key);
  if (active) {
    ctx.cycleHit.add(active);
    return {type: {type: 'ref', ref: active, ...meta}};
  }
  if (!onlyIfCyclic && Object.hasOwn(ctx.defs, name))
    return {type: {type: 'ref', ref: name, ...meta}};
  activeMap.set(key, name);
  ctx.activeRefs.add(name);
  const inner = target
    ? walkZod(target, ctx, !onlyIfCyclic)
    : {type: {type: 'any'} as TypeDefinition};
  activeMap.delete(key);
  ctx.activeRefs.delete(name);
  if (!onlyIfCyclic || ctx.cycleHit.has(name)) {
    ctx.defs[name] = inner.type as DataTypeDefinition;
    return {type: {type: 'ref', ref: name, ...meta}, mode: inner.mode};
  }
  return withMeta(inner, meta);
}

const ok = (type: TypeDefinition): WalkResult => ({type});
const makeParam = (
  name: string,
  req: boolean,
  type: TypeDefinition,
): ComponentParameterDefinition => ({name, ...(req ? {required: true as const} : {}), ...type});
const closureMode = (uk?: string): ClosureMode =>
  uk === 'strict' ? 'strict' : uk === 'passthrough' ? 'passthrough' : 'strip';

function walkBaseZod(
  schema: z.ZodTypeAny,
  def: ZodDefLike,
  defName: string | undefined,
  meta: TypeMeta,
  ctx: WalkContext,
): WalkResult {
  switch (def.typeName) {
    case 'ZodString': {
      let [minLength, maxLength, pattern, format]: [number?, number?, string?, string?] = [];
      for (const c of def.checks ?? []) {
        const n = typeof c.value === 'number' ? c.value : undefined;
        if (c.kind === 'min' && n !== undefined) minLength = maxOpt(minLength, n);
        else if (c.kind === 'max' && n !== undefined) maxLength = minOpt(maxLength, n);
        else if (c.kind === 'length' && n !== undefined)
          [minLength, maxLength] = [maxOpt(minLength, n), minOpt(maxLength, n)];
        else if (c.kind === 'regex' && c.regex instanceof RegExp) pattern = c.regex.source;
        else if (c.kind && STRING_FORMATS[c.kind]) format = STRING_FORMATS[c.kind];
      }
      return ok({type: 'string', ...pickDefined({minLength, maxLength, pattern, format}), ...meta});
    }
    case 'ZodNumber': {
      let isInt = false;
      let [min, max]: [number?, number?] = [];
      for (const c of def.checks ?? []) {
        if (c.kind === 'int') isInt = true;
        else if (c.inclusive !== false && typeof c.value === 'number') {
          if (c.kind === 'min') min = maxOpt(min, c.value);
          else if (c.kind === 'max') max = minOpt(max, c.value);
        }
      }
      return ok({type: isInt ? 'integer' : 'number', ...pickDefined({min, max}), ...meta});
    }
    case 'ZodBoolean':
      return ok({type: 'boolean', ...meta});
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
      const vt = values.length ? inferEnumValueType(values) : undefined;
      return ok(
        values.length
          ? {type: 'enum', values, ...pickDefined({valueType: vt}), ...meta}
          : {type: 'any', ...meta},
      );
    }
    case 'ZodArray': {
      const item = def.type ? walkZod(def.type, ctx) : undefined;
      const [minItems, maxItems] = [
        def.exactLength?.value ?? def.minLength?.value,
        def.exactLength?.value ?? def.maxLength?.value,
      ];
      return ok({
        type: 'array',
        ...pickDefined({items: item && !item.never ? item.type : undefined, minItems, maxItems}),
        ...meta,
      } as ArrayTypeDefinition);
    }
    case 'ZodTuple': {
      const all = [
        ...(def.items ?? []).map(i => walkZod(i, ctx).type),
        ...(def.rest ? [walkZod(def.rest, ctx).type] : []),
      ];
      const items: TypeDefinition | undefined =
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
      const entries = Object.entries(getObjectShape(schema));
      const properties: ComponentParameterDefinition[] = [];
      for (const [key, ps] of entries) {
        const pr = walkZod(ps, ctx);
        if (!pr.never) properties.push(makeParam(key, !isOptionalZod(ps), pr.type));
      }
      const mode = closureMode(def.unknownKeys);
      const hasCatch = Boolean(def.catchall && getDef(def.catchall)?.typeName !== 'ZodNever');
      const cRes = hasCatch && def.catchall ? walkZod(def.catchall, ctx) : undefined;
      const addl = cRes ? (cRes.never ? false : cRes.type) : mode === 'passthrough';
      const obj = makeObjType(properties, addl, meta);
      if (mode === 'strict' && !hasCatch) ctx.strictObjects.add(obj);
      return {
        type: obj,
        mode: hasCatch ? 'passthrough' : mode,
        emptyNonStrict: !entries.length && mode === 'strip' && !hasCatch,
      };
    }
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      return buildUnionResult(
        def.options ?? [],
        def.typeName === 'ZodDiscriminatedUnion',
        ctx,
        meta,
        {schema, defName},
      );
    case 'ZodIntersection': {
      if (!def.left || !def.right) return ok({type: 'any', ...meta});
      const merged = intersectTypeDefs(walkZod(def.left, ctx), walkZod(def.right, ctx), ctx);
      if (merged.never) return merged;
      const override = resolveAnnotatedRef(schema, defName, undefined, meta, ctx.options);
      return override ? intersectTypeDefs(ok(override), merged, ctx) : withMeta(merged, meta);
    }
    case 'ZodPipeline': {
      if (!def.in || !def.out) return ok({type: 'any', ...meta});
      if (isExclusiveUnion(schema))
        return buildUnionResult(getDef(def.out)?.options ?? [], true, ctx, meta);
      return withMeta(
        pipeTypeDefs(walkZod(def.in, ctx), walkZod(def.out, ctx), hasTransform(def.in), ctx),
        meta,
      );
    }
    case 'ZodNever':
      return NEVER_RESULT;
    default:
      return ok({type: 'any', nullable: true, ...meta});
  }
}

function readDefault(def: ZodDefLike): unknown {
  try {
    return typeof def.defaultValue === 'function' ? def.defaultValue() : undefined;
  } catch {
    return undefined;
  }
}

function walkZod(schema: z.ZodTypeAny, ctx: WalkContext, skipSpecDef = false): WalkResult {
  const def = getDef(schema);
  if (!def) return ok({type: 'any'});
  const {defName, prose} = parseRefDesc(schema, getDesc(schema));
  const meta: TypeMeta = prose ? {description: prose} : {};
  const specAnn = getSpecAnnotation(schema);
  if (!skipSpecDef && specAnn?.defName) {
    const target = specAnn.defModel ?? schema;
    return walkNamedDef(ctx.activeSpecDefs, target, specAnn.defName, target, meta, ctx);
  }
  const applySpec = (r: WalkResult) =>
    specAnn && !r.never ? {...r, type: applySpecKeywords(r.type, specAnn)} : r;
  if (!def.typeName || !COMBINATORS.has(def.typeName)) {
    const ref = resolveAnnotatedRef(schema, defName, prose, meta, ctx.options);
    if (ref) return applySpec(ok(ref));
  }
  if (def.typeName === 'ZodLazy') {
    const name = `__lazy_${ctx.lazyCounter++}`;
    return applySpec(walkNamedDef(ctx.active, schema, name, def.getter?.(), meta, ctx, true));
  }
  const wrapped = unwrapSingleLayer(def);
  if (wrapped) {
    const inner = walkZod(wrapped, ctx);
    if (inner.never) return inner;
    if (def.typeName === 'ZodNullable' && inner.type.type === 'any')
      return applySpec({...inner, type: {...inner.type, nullable: true, ...meta}});
    if (def.typeName === 'ZodDefault') {
      const d = readDefault(def);
      const extra = d !== undefined ? {default: d} : {};
      return applySpec({...inner, type: {...inner.type, ...extra, ...meta} as TypeDefinition});
    }
    return applySpec(withMeta(inner, meta));
  }
  return applySpec(walkBaseZod(schema, def, defName, meta, ctx));
}

/**
 * Directly converts any Zod schema into a frozen canonical {@link TypeDefinition} (plus any
 * synthetic/local `types`), memoized per {@link LegacyChildRefOptions} via `WeakMap`.
 */
export function zodToTypeDef(
  schema: z.ZodTypeAny,
  options?: LegacyChildRefOptions,
): ConvertedTypeModel {
  const key = options ?? DEFAULT_OPTS_KEY;
  let cache = typeDefCache.get(key);
  if (!cache) typeDefCache.set(key, (cache = new WeakMap()));
  const cached = cache.get(schema);
  if (cached) return cached;
  const ctx: WalkContext = {
    options,
    active: new Map(),
    activeSpecDefs: new Map(),
    cycleHit: new Set(),
    defs: {},
    activeRefs: new Set(),
    strictObjects: new WeakSet(),
    lazyCounter: 0,
  };
  const walked = walkZod(schema, ctx);
  const result = Object.freeze<ConvertedTypeModel>({
    type: walked.never ? {type: 'union', variants: []} : walked.type,
    ...(Object.keys(ctx.defs).length ? {types: Object.freeze(ctx.defs)} : {}),
    ...(walked.emptyNonStrict ? {openEmptyStub: true} : {}),
  });
  cache.set(schema, result);
  return result;
}

function combinatorChildren(def: ZodDefLike): readonly (z.ZodTypeAny | undefined)[] | undefined {
  if (def.typeName === 'ZodIntersection') return [def.left, def.right];
  if (def.typeName === 'ZodPipeline') return [def.in, def.out];
  if (def.typeName === 'ZodUnion' || def.typeName === 'ZodDiscriminatedUnion')
    return def.options ?? [];
  return undefined;
}

/**
 * Returns whether `schema` contains custom Zod runtime effects or untranslated built-in
 * checks (`.refine()`, `.superRefine()`, `.transform()`, `.gt()`, `.lt()`, `.multipleOf()`,
 * `.uuid()`, `.startsWith()`, etc.), excluding `exclusiveUnion`'s guard.
 */
export function hasCustomZodEffects(schema: z.ZodTypeAny): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const cached = customEffectsCache.get(schema);
  if (cached !== undefined) return cached;
  const visited = new Set<object>();
  const walk = (node: z.ZodTypeAny | undefined): boolean => {
    if (!node || typeof node !== 'object' || visited.has(node)) return false;
    visited.add(node);
    const def = getDef(node);
    const tn = def?.typeName;
    if (!tn) return false;
    if (tn === 'ZodEffects') return !isExclusiveUnionGuard(node);
    if (UNSUPPORTED_TYPES.has(tn)) return true;
    if (tn === 'ZodString')
      return (def.checks ?? []).some(c => !c.kind || !TRANSLATED_STR.has(c.kind));
    if (tn === 'ZodNumber')
      return (def.checks ?? []).some(
        c => c.kind !== 'int' && !((c.kind === 'min' || c.kind === 'max') && c.inclusive !== false),
      );
    if (tn === 'ZodPipeline' && isExclusiveUnion(node))
      return (getDef(def.out)?.options ?? []).some(walk);
    const wrapped = unwrapSingleLayer(def);
    if (wrapped) return walk(wrapped);
    const comb = combinatorChildren(def);
    if (comb) return comb.some(walk);
    if (tn === 'ZodArray' || tn === 'ZodRecord')
      return walk(tn === 'ZodArray' ? def.type : def.valueType);
    if (tn === 'ZodTuple') return (def.items ?? []).some(walk) || walk(def.rest ?? undefined);
    if (tn === 'ZodObject') {
      const catchall = getDef(def.catchall)?.typeName !== 'ZodNever' ? def.catchall : undefined;
      return Object.values(getObjectShape(node)).some(walk) || walk(catchall);
    }
    return false;
  };
  const result = walk(schema);
  customEffectsCache.set(schema, result);
  return result;
}

// --- Envelope Mixin Layout (Zod AST -> ModelEnvelopeLayout) ---

type PropDecl = {schema: z.ZodTypeAny; siblings: Readonly<Record<string, z.ZodTypeAny>>};

function collectDeclared(
  schema: z.ZodTypeAny | undefined,
  declared = new Map<string, PropDecl[]>(),
  visited = new Set<object>(),
): Map<string, PropDecl[]> {
  let cur = schema;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const def = getDef(cur);
    if (!def) break;
    if (def.typeName === 'ZodObject') {
      const siblings = getObjectShape(cur);
      for (const [k, prop] of Object.entries(siblings)) {
        let list = declared.get(k);
        if (!list) declared.set(k, (list = []));
        list.push({schema: prop, siblings});
      }
      return declared;
    }
    const comb = combinatorChildren(def);
    if (comb) {
      for (const c of comb) collectDeclared(c, declared, visited);
      return declared;
    }
    cur = unwrapSingleLayer(def);
  }
  return declared;
}

const unwrapToStandard = (s: z.ZodTypeAny): z.ZodTypeAny =>
  walkChain(s, (n, d) => (isStandardMixinSchema(n) || !unwrapSingleLayer(d) ? n : 'next'), s);

function isStdZodMixinProp(key: ComponentMixinKey, {schema: prop, siblings}: PropDecl): boolean {
  const inner = unwrapToStandard(prop);
  if (isStandardMixinSchema(prop) || isStandardMixinSchema(inner)) return true;
  const d = getDef(inner);
  if (key === 'checks') {
    const elem = d?.typeName === 'ZodArray' && d.type ? unwrapToStandard(d.type) : undefined;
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
  const keys = Object.keys(getObjectShape(inner));
  return keys.length === 1 && keys[0] === 'extensions';
}

/** Computes the envelope mixin layout of a legacy Zod component schema. */
export function zodToComponentEnvelopeLayout(schema: z.ZodTypeAny): ModelEnvelopeLayout {
  if (!schema || typeof schema !== 'object') return {customKeys: new Set(), schemaKeys: new Map()};
  const cached = envelopeLayoutCache.get(schema);
  if (cached) return cached;
  const declared = collectDeclared(schema);
  const customKeys = new Set<ComponentMixinKey>();
  const schemaKeys = new Map<ComponentMixinKey, string>();
  for (const key of COMPONENT_MIXIN_KEYS) {
    const [atKey, bare] = [atMixinKey(key), declared.get(key)];
    const bareStd = bare?.every(d => isStdZodMixinProp(key, d)) ?? false;
    if (declared.has(atKey)) {
      schemaKeys.set(key, atKey);
      if (bare && !bareStd) customKeys.add(key);
    } else if (bare) {
      if (bareStd) schemaKeys.set(key, key);
      else customKeys.add(key);
    }
  }
  const layout: ModelEnvelopeLayout = {customKeys, schemaKeys};
  envelopeLayoutCache.set(schema, layout);
  return layout;
}

// --- Component / Function / Theme / JSON Schema Outbound Helpers ---

type ZodCompMeta = Pick<ComponentDefinition, 'allowedParents' | 'allowedChildren' | 'metadata'>;
type ZodFnMeta = Pick<
  FunctionDefinition,
  'description' | 'allowedCallers' | 'requiresUserActivation'
>;

/** Converts a legacy Zod schema to a JSON Schema fragment via `zodToTypeDef`. */
export function legacyZodToJsonSchema(
  schema: z.ZodTypeAny,
  options?: {readonly protocolVersion?: string},
): Record<string, unknown> {
  const codecOpts = {protocolVersion: options?.protocolVersion ?? '1.0'};
  const {type, types} = zodToTypeDef(schema);
  const json = typeDefinitionToJsonSchema(type, codecOpts);
  if (types && Object.keys(types).length) {
    json['$defs'] = Object.fromEntries(
      Object.entries(types).map(([k, v]) => [k, typeDefinitionToJsonSchema(v, codecOpts)]),
    );
  }
  return json;
}

/** Converts a legacy Zod component schema directly into a canonical {@link ComponentDefinition}. */
export function zodComponentToDefinition(
  name: string,
  schema: z.ZodTypeAny,
  meta?: ZodCompMeta,
  options?: LegacyChildRefOptions,
): ComponentDefinition {
  const {type} = zodToTypeDef(schema, options);
  const layout = zodToComponentEnvelopeLayout(schema);
  const checkable =
    getSpecAnnotation(schema)?.mixins?.includes('Checkable') || layout.schemaKeys.has('checks')
      ? true
      : undefined;
  const obj = type.type === 'object' ? type : undefined;
  const parameters = (obj?.properties ?? []).filter(
    p =>
      !FORBIDDEN_COMPONENT_PARAM_NAMES.has(p.name) &&
      !(
        layout.schemaKeys.has(p.name as ComponentMixinKey) &&
        !layout.customKeys.has(p.name as ComponentMixinKey)
      ),
  );
  return {
    name,
    ...pickDefined({
      description: type.description,
      checkable,
      parameters: parameters.length ? parameters : undefined,
      atLeastOneOf: obj?.atLeastOneOf,
      allowedParents: meta?.allowedParents ? [...meta.allowedParents] : undefined,
      allowedChildren: meta?.allowedChildren ? [...meta.allowedChildren] : undefined,
      metadata: meta?.metadata,
    }),
  };
}

/** Converts a legacy Zod function schema directly into a canonical {@link FunctionDefinition}. */
export function zodFunctionToDefinition(
  name: string,
  returnType: string,
  schema: z.ZodTypeAny,
  meta?: ZodFnMeta,
): FunctionDefinition {
  const {type} = zodToTypeDef(schema);
  const obj = type.type === 'object' ? type : undefined;
  const parameters = obj?.properties as readonly DataParameterDefinition[] | undefined;
  const addl = obj?.additionalProperties;
  return {
    name,
    returnType: (RETURN_SHORTHANDS.has(returnType)
      ? returnType
      : 'any') as FunctionReturnDefinition,
    ...pickDefined({
      description: meta?.description ?? type.description,
      allowedCallers: meta?.allowedCallers,
      requiresUserActivation: meta?.requiresUserActivation,
      parameters: parameters?.length ? parameters : undefined,
      atLeastOneOf: obj?.atLeastOneOf,
      additionalParameters:
        addl === true ? true : typeof addl === 'object' ? (addl as DataTypeDefinition) : undefined,
    }),
  };
}

/** Converts a legacy Zod theme schema directly into a canonical {@link SurfacePropertiesDefinition}. */
export function zodThemeToSurfaceProperties(
  schema: z.ZodTypeAny,
): SurfacePropertiesDefinition | undefined {
  const {type} = zodToTypeDef(schema);
  if (type.type !== 'object') return undefined;
  const properties = type.properties as readonly DataParameterDefinition[] | undefined;
  return pickDefined({
    description: type.description,
    properties: properties?.length ? properties : undefined,
    additionalProperties:
      typeof type.additionalProperties === 'boolean'
        ? type.additionalProperties
        : (type.additionalProperties as DataTypeDefinition | undefined),
  });
}

/** Wraps a legacy Zod component API with a derived canonical `definition`. */
export const fromZodComponent = <
  T extends {readonly name: string; readonly schema: z.ZodTypeAny} & ZodCompMeta,
>(
  api: T,
): T & {readonly definition: ComponentDefinition} => ({
  ...api,
  definition: zodComponentToDefinition(api.name, api.schema, api),
});

/** Wraps a legacy Zod function API with a derived canonical `definition`. */
export const fromZodFunction = <
  T extends {
    readonly name: string;
    readonly returnType: string;
    readonly schema: z.ZodTypeAny;
  } & ZodFnMeta,
>(
  api: T,
): T & {readonly definition: FunctionDefinition} => ({
  ...api,
  definition: zodFunctionToDefinition(api.name, api.returnType, api.schema, api),
});
