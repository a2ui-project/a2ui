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

import {z} from 'zod';

import {markStandardMixinSchema} from '../../catalog/component_envelope.js';
import {exclusiveUnion} from '../../catalog/exclusive_union.js';
import type {
  ComponentDefinition,
  DataTypeDefinition,
  FunctionDefinition,
  ObjectTypeDefinition,
  ParameterDefinition,
  SurfacePropertiesDefinition,
  TypeDefinition,
} from '../../catalog/model/catalog_model.js';
import {isPlainRecord} from '../../catalog/model/format_validators.js';
import {getSpecEmissionHint, jsonSchemaToTypeDef} from '../../catalog/model/json_schema_codec.js';
import {
  checkStringConstraints,
  validateRawJsonSchema,
  type ValidationIssue,
} from '../../catalog/model/model_validator.js';
import {canonicalJsonKey} from '../../common/canonical_json.js';
import {isAtLeastVersion} from '../../common/semver.js';
import {markChildRef} from '../../types/child-ref-helpers.js';
import {CommonSchemas, ComponentCommonSchema} from '../../types/common-types.js';
import {CheckRuleSchema as V09CheckRule} from '../../v0_9/schema/common-types.js';
import {
  AccessibilityAttributesSchema as V10A11y,
  ActionSchema as V10Action,
  CheckRuleSchema as V10CheckRule,
  ChildListSchema as V10ChildList,
} from '../../v1_0/schema/common-types.js';
import {registerConvertedTypeModel} from './zod_to_model.js';

/** Options controlling {@link modelTypeToZod} and definition-to-Zod translation. */
export interface ModelToZodOptions {
  readonly protocolVersion?: string;
  readonly rootDoc?: Readonly<Record<string, unknown>>;
}

type Zod = z.ZodTypeAny;
type TD = TypeDefinition;
type Types = Readonly<Record<string, DataTypeDefinition>>;
type RawObj = Readonly<Record<string, unknown>>;
type Ctx = {
  readonly types?: Types;
  readonly isV10: boolean;
  readonly rootDoc?: RawObj;
  readonly defCache: Map<string, Zod>;
  readonly activeRefs: Set<string>;
};

const mkCtx = (types?: Types, opts?: ModelToZodOptions): Ctx => ({
  types,
  isV10: !opts?.protocolVersion || isAtLeastVersion(opts.protocolVersion, '1.0'),
  rootDoc: opts?.rootDoc,
  defCache: new Map(),
  activeRefs: new Set(),
});

const rejectMissing = (inner: Zod): Zod =>
  z.preprocess((val, ctx) => {
    if (val !== undefined) return val;
    const expected = 'defined' as z.ZodParsedType;
    ctx.addIssue({
      code: z.ZodIssueCode.invalid_type,
      expected,
      received: 'undefined',
      message: 'Required',
    });
    return z.NEVER;
  }, inner);

function fwdIssues(ctx: z.RefinementCtx, issues: readonly ValidationIssue[]): void {
  for (const iss of issues) {
    const code =
      iss.code === 'unrecognized_keys' ? z.ZodIssueCode.unrecognized_keys : z.ZodIssueCode.custom;
    const keys = iss.keys ? {keys: [...iss.keys]} : {};
    ctx.addIssue({code, ...keys, path: [...iss.path], message: iss.message} as z.IssueData);
  }
}

function applyAtLeast(schema: Zod, groups?: readonly (readonly string[])[]): Zod {
  if (!groups?.length) return schema;
  return schema.superRefine((val, ctx) => {
    if (!isPlainRecord(val)) return;
    for (const g of groups) {
      if (!g.some(k => val[k] !== undefined)) {
        const msg = `At least one of ${g.map(k => `'${k}'`).join(', ')} must be provided.`;
        ctx.addIssue({code: z.ZodIssueCode.custom, message: msg});
      }
    }
  });
}

const wrapDyn = (base: Zod, dyn?: boolean): Zod =>
  dyn ? z.union([base, CommonSchemas.DataBinding, CommonSchemas.FunctionCall]) : base;
const withDefDesc = (s: Zod, defVal: unknown, desc?: string): Zod => {
  const out = defVal !== undefined ? s.default(defVal) : s;
  return desc && !out.description?.startsWith('REF:') ? out.describe(desc) : out;
};
const refTag = (proto: Zod, defName: string, desc?: string, defVal?: unknown): Zod => {
  const s = desc ? proto.describe(`REF:common_types.json#/$defs/${defName}|${desc}`) : proto;
  return defVal !== undefined ? s.default(defVal) : s;
};

function buildEnum(values: readonly (string | number | boolean)[]): Zod {
  if (!values.length) return z.never();
  if (values.every((v): v is string => typeof v === 'string'))
    return z.enum(values as [string, ...string[]]);
  if (values.length === 1) return z.literal(values[0]);
  const [a, b, ...rest] = values.map(v => z.literal(v));
  return z.union([a, b, ...rest]);
}

function mayAcceptUndefined(td: TD, types?: Types, seen = new Set<string>()): boolean {
  if (td.type === 'any') return getSpecEmissionHint(td)?.rawType !== 'null';
  if (td.type === 'ref') {
    if (seen.has(td.ref)) return false;
    const target = types?.[td.ref];
    if (!target) return true;
    seen.add(td.ref);
    const result = mayAcceptUndefined(target, types, seen);
    seen.delete(td.ref);
    return result;
  }
  if (td.type === 'union') return td.variants.some(v => mayAcceptUndefined(v, types, seen));
  return false;
}

function buildObj(
  params: readonly ParameterDefinition[] | undefined,
  addl: boolean | TD | undefined,
  atLeast: readonly (readonly string[])[] | undefined,
  ctx: Ctx,
  extra?: Readonly<Record<string, Zod>>,
): Zod {
  const shape: Record<string, Zod> = {...extra};
  for (const p of params ?? []) {
    const pz = convertType(p, ctx);
    const hasDef = (p as {default?: unknown}).default !== undefined;
    shape[p.name] = p.required
      ? mayAcceptUndefined(p, ctx.types) || hasDef
        ? rejectMissing(pz)
        : pz
      : hasDef
        ? pz
        : pz.optional();
  }
  const base = z.object(shape);
  const obj =
    addl === true
      ? base.passthrough()
      : typeof addl === 'object'
        ? base.catchall(convertType(addl, ctx))
        : base.strict();
  return applyAtLeast(obj, atLeast);
}

function containsRaw(t: TD, types?: Types, seen = new Set<string>()): boolean {
  if (t.type === 'rawJsonSchema') return true;
  if (t.type === 'ref') {
    if (seen.has(t.ref) || !types?.[t.ref]) return false;
    seen.add(t.ref);
    return containsRaw(types[t.ref], types, seen);
  }
  if (t.type === 'array') return Boolean(t.items && containsRaw(t.items, types, seen));
  if (t.type === 'object') {
    const a = t.additionalProperties;
    return (
      Boolean(t.properties?.some(p => containsRaw(p, types, seen))) ||
      (typeof a === 'object' && containsRaw(a, types, seen))
    );
  }
  return t.type === 'union' && t.variants.some(v => containsRaw(v, types, seen));
}

function convertRaw(raw: RawObj, ctx: Ctx, defaultClosed: boolean): Zod {
  const isTopUnion =
    Array.isArray(raw['oneOf']) ||
    (Array.isArray(raw['anyOf']) && raw['type'] !== 'object' && !isPlainRecord(raw['properties']));
  if (defaultClosed && isTopUnion) return z.object({}).passthrough();
  if (!isPlainRecord(raw['not'])) {
    const conv = jsonSchemaToTypeDef(raw, {
      rootDoc: ctx.rootDoc,
      defaultClosedObjects: defaultClosed,
    });
    if (conv.type.type !== 'rawJsonSchema') {
      const subCtx = conv.types ? {...ctx, types: {...ctx.types, ...conv.types}} : ctx;
      return convertType(conv.type, subCtx);
    }
  }
  const opts = {
    types: ctx.types,
    protocolVersion: ctx.isV10 ? '1.0' : '0.9',
    applyDefaults: true,
    rootDoc: ctx.rootDoc,
  };
  const base = z.preprocess((val, c) => {
    const res = validateRawJsonSchema(raw, val, opts, defaultClosed);
    if (res.success) return res.data;
    fwdIssues(c, res.issues);
    return z.NEVER;
  }, z.unknown());
  const desc = typeof raw['description'] === 'string' ? raw['description'] : undefined;
  return withDefDesc(base, raw['default'], desc);
}

function convertType(t: TD, ctx: Ctx): Zod {
  if (t.type === 'rawJsonSchema') return convertRaw(t.schema, ctx, false);
  switch (t.type) {
    case 'dataBinding':
      return refTag(CommonSchemas.DataBinding, 'DataBinding', t.description);
    case 'functionCall':
      return refTag(CommonSchemas.FunctionCall, 'FunctionCall', t.description);
    case 'child': {
      if (!ctx.isV10) return CommonSchemas.ComponentId;
      const desc = t.description ?? 'A reference to a single child component ID.';
      return markChildRef(
        CommonSchemas.ComponentId.describe(`REF:common_types.json#/$defs/Child|${desc}`),
        'component-id',
      );
    }
    case 'childList':
      return ctx.isV10 ? V10ChildList : CommonSchemas.ChildList;
    case 'action':
      return ctx.isV10 ? V10Action : CommonSchemas.Action;
    case 'checkRule':
      return ctx.isV10 ? V10CheckRule : V09CheckRule;
    case 'accessibility':
      return ctx.isV10 ? V10A11y : CommonSchemas.AccessibilityAttributes;
    case 'string': {
      const bare =
        !t.format && !t.pattern && t.minLength === undefined && t.maxLength === undefined;
      if (t.dynamic && bare)
        return refTag(CommonSchemas.DynamicString, 'DynamicString', t.description, t.default);
      const checked = bare
        ? z.string()
        : z.string().superRefine((val, c) => {
            const issues: ValidationIssue[] = [];
            checkStringConstraints(val, t, [], issues);
            fwdIssues(c, issues);
          });
      return withDefDesc(wrapDyn(checked, t.dynamic), t.default, t.description);
    }
    case 'number':
    case 'integer': {
      if (t.dynamic && t.type === 'number' && t.min === undefined && t.max === undefined)
        return refTag(CommonSchemas.DynamicNumber, 'DynamicNumber', t.description, t.default);
      let num = t.type === 'integer' ? z.number().int() : z.number();
      if (t.min !== undefined) num = num.min(t.min);
      if (t.max !== undefined) num = num.max(t.max);
      return withDefDesc(wrapDyn(num, t.dynamic), t.default, t.description);
    }
    case 'boolean':
      return t.dynamic
        ? refTag(CommonSchemas.DynamicBoolean, 'DynamicBoolean', t.description, t.default)
        : withDefDesc(z.boolean(), t.default, t.description);
    case 'const':
      return t.description ? z.literal(t.value).describe(t.description) : z.literal(t.value);
    case 'enum':
      return withDefDesc(wrapDyn(buildEnum(t.values), t.dynamic), t.default, t.description);
    case 'any': {
      if (getSpecEmissionHint(t)?.rawType === 'null')
        return withDefDesc(z.null(), t.default, t.description);
      if (t.dynamic && t.nullable === false) {
        const dv = CommonSchemas.DynamicValue as Zod;
        return t.default !== undefined ? dv.default(t.default) : dv;
      }
      const base =
        t.nullable === false
          ? z.unknown().refine(v => v !== null, {message: 'Value cannot be null'})
          : z.unknown();
      return withDefDesc(base, t.default, t.description);
    }
    case 'array': {
      const it = t.items;
      const bare =
        t.minItems === undefined &&
        t.maxItems === undefined &&
        !t.uniqueItems &&
        t.default === undefined;
      const plainStr =
        it?.type === 'string' &&
        !it.dynamic &&
        !it.format &&
        !it.pattern &&
        it.minLength === undefined &&
        it.maxLength === undefined;
      if (t.dynamic && bare && plainStr) return CommonSchemas.DynamicStringList;
      let arr: Zod = z.array(it ? convertType(it, ctx) : z.unknown());
      if (t.minItems !== undefined) arr = (arr as z.ZodArray<Zod>).min(t.minItems);
      if (t.maxItems !== undefined) arr = (arr as z.ZodArray<Zod>).max(t.maxItems);
      if (t.uniqueItems) {
        arr = arr.superRefine((items, c) => {
          if (!Array.isArray(items)) return;
          const seen = new Set<string>();
          for (let i = 0; i < items.length; i++) {
            const key = canonicalJsonKey(items[i]) ?? JSON.stringify(items[i]);
            if (seen.has(key))
              return c.addIssue({
                code: z.ZodIssueCode.custom,
                path: [i],
                message: 'Array items must be unique',
              });
            seen.add(key);
          }
        });
      }
      return withDefDesc(wrapDyn(arr, t.dynamic), t.default, t.description);
    }
    case 'object': {
      const obj = buildObj(t.properties, t.additionalProperties, t.atLeastOneOf, ctx);
      return withDefDesc(wrapDyn(obj, t.dynamic), t.default, t.description);
    }
    case 'union': {
      const bs = t.variants.map(v => convertType(v, ctx));
      const u = !bs.length
        ? z.never()
        : bs.length === 1
          ? bs[0]
          : (t.exclusive === false ? z.union : exclusiveUnion)([bs[0], bs[1], ...bs.slice(2)]);
      return withDefDesc(wrapDyn(u, t.dynamic), t.default, t.description);
    }
    case 'ref': {
      const target = ctx.types?.[t.ref];
      if (!target) return withDefDesc(z.unknown(), t.default, t.description);
      let s = ctx.activeRefs.has(t.ref)
        ? z.lazy(() => ctx.defCache.get(t.ref) ?? convertType(target, ctx))
        : ctx.defCache.get(t.ref);
      if (!s) {
        ctx.activeRefs.add(t.ref);
        s = convertType(target, ctx);
        ctx.activeRefs.delete(t.ref);
        ctx.defCache.set(t.ref, s);
      }
      return withDefDesc(s, t.default, t.description);
    }
  }
}

function registerModel(zod: Zod, type: TD, types?: Types): Zod {
  const entry = Object.freeze({type, ...(types && Object.keys(types).length ? {types} : {})});
  registerConvertedTypeModel(zod, entry, !containsRaw(type, types));
  return zod;
}

const registerObj = (zod: Zod, obj: ObjectTypeDefinition, types?: Types): Zod =>
  registerModel(zod, obj, types);

/** Translates any canonical {@link TypeDefinition} directly into a Zod schema. */
export const modelTypeToZod = (typeDef: TD, types?: Types, options?: ModelToZodOptions): Zod =>
  registerModel(convertType(typeDef, mkCtx(types, options)), typeDef, types);

/** Translates a canonical {@link ComponentDefinition} directly into a Zod component schema. */
export function componentDefinitionToZod(
  def: ComponentDefinition,
  types?: Types,
  options?: ModelToZodOptions,
): Zod {
  const ctx = mkCtx(types, options);
  const hint = getSpecEmissionHint(def);
  const extra: Record<string, Zod> = {};
  if (def.checkable) {
    const checksArr = z.array(ctx.isV10 ? V10CheckRule : V09CheckRule).optional();
    extra['checks'] = markStandardMixinSchema(checksArr);
    if (ctx.isV10 && !hint?.bareChecksKey) extra['@checks'] = markStandardMixinSchema(checksArr);
  }
  if (hint?.hasComponentCommon) {
    for (const [k, s] of Object.entries(ComponentCommonSchema.shape)) {
      const bare = k.replace(/^@/, '');
      if (
        (!ctx.isV10 && k.startsWith('@')) ||
        bare === 'id' ||
        bare === 'catalogId' ||
        (bare === 'metadata' && !ctx.isV10)
      )
        continue;
      extra[k] = markStandardMixinSchema(s as Zod);
    }
  }
  for (const k of hint?.inlineStdMixins ?? []) {
    const s =
      k === 'catalogId'
        ? z.string().optional()
        : z.object({'extensions': z.record(z.unknown()).optional()}).optional();
    extra[k] = markStandardMixinSchema(s);
  }
  const addl = hint?.openAdditionalProperties ?? false;
  const al = def.atLeastOneOf?.length ? {atLeastOneOf: def.atLeastOneOf} : {};
  return registerObj(
    buildObj(def.parameters, addl, def.atLeastOneOf, ctx, extra),
    {type: 'object', properties: def.parameters, additionalProperties: addl, ...al},
    types,
  );
}

/** Translates a canonical {@link FunctionDefinition} directly into a Zod arguments schema. */
export function functionDefinitionToZod(
  def: FunctionDefinition,
  types?: Types,
  options?: ModelToZodOptions,
): Zod {
  const ctx = mkCtx(types, options);
  const hint = getSpecEmissionHint(def);
  if (hint?.rawArgsSchema) return convertRaw(hint.rawArgsSchema, ctx, true);
  const addl = def.additionalParameters ?? false;
  const al = def.atLeastOneOf?.length ? {atLeastOneOf: def.atLeastOneOf} : {};
  return registerObj(
    buildObj(def.parameters, addl, def.atLeastOneOf, ctx),
    {type: 'object', properties: def.parameters, additionalProperties: addl, ...al},
    types,
  );
}

/** Translates a canonical {@link SurfacePropertiesDefinition} into a Zod object schema. */
export function surfacePropertiesToZod(
  sp: SurfacePropertiesDefinition,
  types?: Types,
  options?: ModelToZodOptions,
): z.ZodObject<z.ZodRawShape> {
  const addl = sp.additionalProperties ?? true;
  const zod = buildObj(sp.properties, addl, undefined, mkCtx(types, options));
  const desc = sp.description !== undefined ? {description: sp.description} : {};
  return registerObj(
    zod,
    {type: 'object', ...desc, properties: sp.properties, additionalProperties: addl},
    types,
  ) as z.ZodObject<z.ZodRawShape>;
}

/** Converts a raw JSON Schema fragment (including function args) into a runtime Zod schema. */
export const rawJsonSchemaToZod = (
  raw: RawObj,
  rootDoc?: RawObj,
  options?: {readonly protocolVersion?: string; readonly defaultClosed?: boolean},
): Zod =>
  convertRaw(
    raw,
    mkCtx(undefined, {protocolVersion: options?.protocolVersion, rootDoc}),
    options?.defaultClosed ?? true,
  );
