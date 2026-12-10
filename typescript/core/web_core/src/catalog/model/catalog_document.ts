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

import {validateMetadata} from '../../common/metadata.js';
import {assertUax31Identifier, isValidUax31Identifier} from '../../common/uax31.js';
import {A2uiCatalogError, A2uiValidationError} from '../../errors.js';
import {
  CATALOG_DOCUMENT_FORMAT_VERSION,
  COMPONENT_ONLY_TYPE_KINDS,
  DATA_TYPE_KINDS,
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
  type FunctionDefinition,
  type FunctionReturnDefinition,
  type FunctionReturnShorthand,
  type ParameterDefinition,
  type SurfacePropertiesDefinition,
  type TypeDefinition,
} from './catalog_model.js';
import {isPlainRecord, isValidSemVer} from './format_validators.js';
import {cloneJson, deepFreeze, pickDefined} from './json_schema_codec.js';

type RefCheck = {ref: string; ctx: string};
type Obj = Record<string, unknown>;
type TD = TypeDefinition;
type Types = Readonly<Record<string, DataTypeDefinition>>;
type PC = {readonly allowComp: boolean; readonly refs: RefCheck[]};

const wset = (s: string): ReadonlySet<string> => new Set(s.split(' '));
const ALLOWED_CALLERS = wset('rendererOnly agentOnly rendererOrAgent');
const ENUM_VALUE_TYPES = wset('string number boolean');
const ROOT_KEYS = wset(
  '$schema formatVersion catalogId protocolVersion title description instructions metadata types surfaceProperties components functions',
);
const COMP_KEYS = wset(
  'name description checkable parameters atLeastOneOf allowedParents allowedChildren metadata deprecated deprecatedReason',
);
const FN_KEYS = wset(
  'name description returnType allowedCallers requiresUserActivation parameters atLeastOneOf additionalParameters deprecated deprecatedReason',
);
const SURFACE_KEYS = wset('description properties additionalProperties');
const RET_OBJ_KEYS = wset('type description');
const COMMON_KEYS = 'type description deprecated deprecatedReason'.split(' ');
const PARAM_EXTRA = ['name', 'required'] as const;
const kset = (extra = ''): ReadonlySet<string> =>
  new Set([...COMMON_KEYS, ...(extra ? extra.split(' ') : [])]);
const TYPE_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  string: kset('dynamic format pattern minLength maxLength default'),
  number: kset('dynamic min max default'),
  integer: kset('dynamic min max default'),
  boolean: kset('dynamic default'),
  enum: kset('values valueType dynamic default'),
  const: kset('value'),
  any: kset('dynamic nullable default'),
  object: kset('dynamic properties additionalProperties atLeastOneOf default'),
  array: kset('dynamic items minItems maxItems uniqueItems default'),
  union: kset('variants exclusive dynamic default'),
  ref: kset('ref default'),
  dataBinding: kset(),
  functionCall: kset(),
  child: kset(),
  childList: kset(),
  action: kset(),
  checkRule: kset(),
  accessibility: kset(),
};

function fail(msg: string): never {
  throw new A2uiCatalogError(msg);
}

function assertKeys(
  obj: Obj,
  allowed: ReadonlySet<string>,
  ctx: string,
  extra?: readonly string[],
) {
  const bad = Object.keys(obj).filter(k => !allowed.has(k) && !extra?.includes(k));
  if (bad.length) fail(`${ctx}: unrecognized key(s): ${bad.map(k => `'${k}'`).join(', ')}.`);
}

const optStr = (o: Obj, k: string, ctx: string): string | undefined => {
  if (o[k] === undefined) return undefined;
  return typeof o[k] === 'string' ? o[k] : fail(`${ctx}.${k} must be a string.`);
};
const optBool = (o: Obj, k: string, ctx: string): boolean | undefined => {
  if (o[k] === undefined) return undefined;
  return typeof o[k] === 'boolean' ? o[k] : fail(`${ctx}.${k} must be a boolean.`);
};
const reqNonNeg = (v: unknown, ctx: string): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0
    ? v
    : fail(`${ctx} must be a non-negative integer.`);
const reqFinite = (v: unknown, ctx: string): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fail(`${ctx} must be a finite number.`);

function parseBounds(
  o: Obj,
  loK: string,
  hiK: string,
  ctx: string,
  nonNeg: boolean,
  intOnly = false,
) {
  const chk = (k: string): number | undefined => {
    if (o[k] === undefined) return undefined;
    const n = nonNeg ? reqNonNeg(o[k], `${ctx}.${k}`) : reqFinite(o[k], `${ctx}.${k}`);
    if (intOnly && !Number.isInteger(n)) fail(`${ctx}.${k} must be an integer.`);
    return n;
  };
  const [lo, hi] = [chk(loK), chk(hiK)];
  if (lo !== undefined && hi !== undefined && lo > hi)
    fail(`${ctx}: ${loK} (${lo}) cannot be greater than ${hiK} (${hi}).`);
  return [lo, hi] as const;
}

function optMeta(o: Obj, ctx: string): CatalogMetadata | undefined {
  const raw = o['metadata'];
  if (raw === undefined) return undefined;
  try {
    validateMetadata(raw);
  } catch (err) {
    if (err instanceof A2uiValidationError) fail(`${ctx}.metadata is invalid: ${err.message}`);
    throw err;
  }
  return raw;
}

function parseUniqueStrs(o: Obj, k: string, ctx: string): readonly string[] | undefined {
  const raw = o[k];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail(`${ctx}.${k} must be an array of strings.`);
  const seen = new Set<string>();
  return raw.map(item => {
    if (typeof item !== 'string' || !item) fail(`${ctx}.${k} entries must be non-empty strings.`);
    if (seen.has(item)) fail(`${ctx}.${k} contains duplicate entry '${item}'.`);
    seen.add(item);
    return item;
  });
}

function parseAtLeast(
  raw: unknown,
  params: readonly ParameterDefinition[] | undefined,
  ctx: string,
) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail(`${ctx}.atLeastOneOf must be an array of parameter name groups.`);
  const decl = new Set((params ?? []).map(p => p.name));
  return raw.map((g, i) => {
    if (!Array.isArray(g) || !g.length)
      fail(`${ctx}.atLeastOneOf[${i}] must be a non-empty array of strings.`);
    return g.map(m =>
      typeof m === 'string' && decl.has(m)
        ? m
        : fail(`${ctx}.atLeastOneOf[${i}] references undeclared parameter '${String(m)}'.`),
    );
  });
}

const parseMeta = (o: Obj, ctx: string): Obj =>
  pickDefined({
    description: optStr(o, 'description', ctx),
    deprecated: optBool(o, 'deprecated', ctx),
    deprecatedReason: optStr(o, 'deprecatedReason', ctx),
  });
const parseAddl = (raw: unknown, ctx: string, pc: PC) =>
  raw === undefined || typeof raw === 'boolean' ? raw : parseType(raw, ctx, pc);

function parseOptParams<T extends ComponentParameterDefinition>(
  raw: Obj,
  key: string,
  forbidEnv: boolean,
  ctx: string,
  pc: PC,
): T[] | undefined {
  const list = raw[key];
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) fail(`${ctx}.${key} must be an array.`);
  const seen = new Set<string>();
  return list.map((item, i) => {
    const ic = `${ctx}.${key}[${i}]`;
    if (!isPlainRecord(item)) fail(`${ic} must be an object.`);
    const name = item['name'];
    if (typeof name !== 'string' || !name) fail(`${ic}.name must be a non-empty string.`);
    if (forbidEnv && FORBIDDEN_COMPONENT_PARAM_NAMES.has(name)) {
      fail(
        `${ic}: parameter name '${name}' is a reserved protocol envelope key and must not be declared.`,
      );
    }
    assertUax31Identifier(name, `parameter identifier '${name}' at ${ic}`);
    if (seen.has(name)) fail(`${ctx}.${key} contains duplicate parameter name '${name}'.`);
    seen.add(name);
    const req = pickDefined({required: optBool(item, 'required', ic)});
    return {name, ...req, ...parseType(item, ic, pc, true)} as T;
  });
}

function parseType(raw: unknown, ctx: string, pc: PC, isParam = false): TD {
  if (!isPlainRecord(raw)) fail(`${ctx} must be an object.`);
  const type = raw['type'];
  if (typeof type !== 'string') fail(`${ctx}.type must be a string.`);
  if (type === 'rawJsonSchema')
    fail(`${ctx}.type 'rawJsonSchema' is in-memory only and cannot appear in a Catalog Document.`);
  const allowed = TYPE_KEYS[type];
  if (!allowed) fail(`${ctx}: unsupported type '${type}'.`);
  assertKeys(raw, allowed, ctx, isParam ? PARAM_EXTRA : undefined);

  const meta = parseMeta(raw, ctx);
  if (COMPONENT_ONLY_TYPE_KINDS.has(type)) {
    if (!pc.allowComp)
      fail(`${ctx}: component-only type '${type}' is not allowed in a data-only context.`);
    return {type, ...meta} as TD;
  }
  if (!DATA_TYPE_KINDS.has(type)) fail(`${ctx}: unsupported type '${type}'.`);
  const s = (k: string) => optStr(raw, k, ctx);
  const b = (k: string) => optBool(raw, k, ctx);
  const dynamic = b('dynamic');
  const hasDef = Object.hasOwn(raw, 'default') && raw['default'] !== undefined;

  switch (type) {
    case 'string': {
      const f = raw['format'];
      const isArr =
        Array.isArray(f) && f.length && f.every((x): x is string => typeof x === 'string');
      let format: string | string[] | undefined;
      if (typeof f === 'string') format = f;
      else if (isArr) format = [...f];
      else if (f !== undefined) fail(`${ctx}.format must be a string or non-empty string array.`);
      const pattern = s('pattern');
      if (pattern !== undefined) {
        try {
          new RegExp(pattern, 'u');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          fail(`${ctx}.pattern '${pattern}' is not a valid regular expression: ${msg}`);
        }
      }
      const [minLength, maxLength] = parseBounds(raw, 'minLength', 'maxLength', ctx, true);
      const extra = pickDefined({
        dynamic,
        format,
        pattern,
        minLength,
        maxLength,
        default: s('default'),
      });
      return {type: 'string', ...extra, ...meta};
    }
    case 'number':
    case 'integer': {
      const isInt = type === 'integer';
      const [min, max] = parseBounds(raw, 'min', 'max', ctx, false, isInt);
      const def = hasDef ? reqFinite(raw['default'], `${ctx}.default`) : undefined;
      if (isInt && def !== undefined && !Number.isInteger(def))
        fail(`${ctx}.default must be an integer.`);
      return {type, ...pickDefined({dynamic, min, max, default: def}), ...meta};
    }
    case 'boolean':
      return {type: 'boolean', ...pickDefined({dynamic, default: b('default')}), ...meta};
    case 'enum': {
      const rawVals = raw['values'];
      if (!Array.isArray(rawVals) || !rawVals.length)
        fail(`${ctx}.values must be a non-empty array.`);
      const vt = raw['valueType'];
      let valueType: 'string' | 'number' | 'boolean' | undefined;
      if (vt !== undefined) {
        if (typeof vt !== 'string' || !ENUM_VALUE_TYPES.has(vt))
          fail(`${ctx}.valueType must be 'string', 'number', or 'boolean'.`);
        valueType = vt as 'string' | 'number' | 'boolean';
      }
      const eff = valueType ?? 'string';
      const seen = new Set<EnumPrimitiveValue>();
      const values = rawVals.map(item => {
        if (typeof item !== eff)
          fail(`${ctx}.values entries must all be '${eff}' (got ${typeof item}).`);
        if (typeof item === 'number' && !Number.isFinite(item))
          fail(`${ctx}.values entries must be finite numbers.`);
        if (seen.has(item as EnumPrimitiveValue))
          fail(`${ctx}.values contains duplicate entry '${String(item)}'.`);
        seen.add(item as EnumPrimitiveValue);
        return item as EnumPrimitiveValue;
      });
      let def: EnumPrimitiveValue | undefined;
      if (hasDef) {
        const d = raw['default'];
        if (typeof d !== eff) fail(`${ctx}.default must be '${eff}' to match enum valueType.`);
        if (typeof d === 'number' && !Number.isFinite(d))
          fail(`${ctx}.default must be a finite number.`);
        if (!seen.has(d as EnumPrimitiveValue))
          fail(`${ctx}.default '${String(d)}' must be one of the declared enum values.`);
        def = d as EnumPrimitiveValue;
      }
      return {type: 'enum', values, ...pickDefined({valueType, dynamic, default: def}), ...meta};
    }
    case 'const': {
      if (!Object.hasOwn(raw, 'value')) fail(`${ctx}.value is required for const type.`);
      const v = raw['value'];
      if (v !== null && typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')
        fail(`${ctx}.value must be a string, number, boolean, or null.`);
      if (typeof v === 'number' && !Number.isFinite(v))
        fail(`${ctx}.value must be a finite number.`);
      return {type: 'const', value: v, ...meta};
    }
    case 'any': {
      const nullable = b('nullable');
      if (nullable === false && hasDef && raw['default'] === null)
        fail(`${ctx}: default cannot be null when nullable is false.`);
      const d = hasDef ? {default: raw['default']} : {};
      return {type: 'any', ...pickDefined({dynamic, nullable}), ...d, ...meta};
    }
    case 'object': {
      const properties = parseOptParams(raw, 'properties', false, ctx, pc);
      let def: Obj | undefined;
      if (hasDef)
        def = isPlainRecord(raw['default'])
          ? raw['default']
          : fail(`${ctx}.default must be an object.`);
      const additionalProperties = parseAddl(
        raw['additionalProperties'],
        `${ctx}.additionalProperties`,
        pc,
      );
      const atLeastOneOf = parseAtLeast(raw['atLeastOneOf'], properties, ctx);
      const extra = pickDefined({
        dynamic,
        properties,
        additionalProperties,
        atLeastOneOf,
        default: def,
      });
      return {type: 'object', ...extra, ...meta} as TD;
    }
    case 'array': {
      const [minItems, maxItems] = parseBounds(raw, 'minItems', 'maxItems', ctx, true);
      let def: unknown[] | undefined;
      if (hasDef)
        def = Array.isArray(raw['default'])
          ? [...raw['default']]
          : fail(`${ctx}.default must be an array.`);
      const items =
        raw['items'] !== undefined ? parseType(raw['items'], `${ctx}.items`, pc) : undefined;
      const extra = pickDefined({
        dynamic,
        items,
        minItems,
        maxItems,
        uniqueItems: b('uniqueItems'),
        default: def,
      });
      return {type: 'array', ...extra, ...meta} as TD;
    }
    case 'union': {
      const rv = raw['variants'];
      if (!Array.isArray(rv) || !rv.length) fail(`${ctx}.variants must be a non-empty array.`);
      const variants = rv.map((v, i) => parseType(v, `${ctx}.variants[${i}]`, pc));
      const d = hasDef ? {default: raw['default']} : {};
      return {
        type: 'union',
        variants,
        ...pickDefined({exclusive: b('exclusive'), dynamic}),
        ...d,
        ...meta,
      } as TD;
    }
    case 'dataBinding':
    case 'functionCall':
      return {type, ...meta};
    case 'ref': {
      const refName = raw['ref'];
      if (typeof refName !== 'string' || !isValidUax31Identifier(refName))
        fail(`${ctx}.ref '${String(refName)}' must be a valid UAX #31 identifier.`);
      pc.refs.push({ref: refName, ctx});
      return {type: 'ref', ref: refName, ...(hasDef ? {default: raw['default']} : {}), ...meta};
    }
    default:
      return fail(`${ctx}: unsupported type '${type}'.`);
  }
}

function parseFnReturn(raw: unknown, ctx: string, refs: RefCheck[]): FunctionReturnDefinition {
  if (typeof raw === 'string') {
    return FUNCTION_RETURN_SHORTHANDS.has(raw)
      ? (raw as FunctionReturnShorthand)
      : fail(`${ctx}.returnType '${raw}' is not a valid return type shorthand.`);
  }
  if (!isPlainRecord(raw)) fail(`${ctx}.returnType must be a shorthand string or type object.`);
  if (raw['type'] === 'void' || raw['type'] === 'validationResult') {
    assertKeys(raw, RET_OBJ_KEYS, `${ctx}.returnType`);
    const desc = pickDefined({description: optStr(raw, 'description', `${ctx}.returnType`)});
    return {type: raw['type'], ...desc};
  }
  return parseType(raw, `${ctx}.returnType`, {allowComp: false, refs}) as DataTypeDefinition;
}

function parseNamedObj(raw: unknown, keys: ReadonlySet<string>, ctx: string): [Obj, string] {
  if (!isPlainRecord(raw)) fail(`${ctx} must be an object.`);
  assertKeys(raw, keys, ctx);
  const name = raw['name'];
  if (typeof name !== 'string' || !name) fail(`${ctx}.name must be a non-empty string.`);
  return [raw, name];
}

function parseCompDef(raw: unknown, ctx: string, refs: RefCheck[]): ComponentDefinition {
  const [obj, name] = parseNamedObj(raw, COMP_KEYS, ctx);
  if (name === 'Surface')
    fail(`${ctx}: component name 'Surface' is reserved and cannot be declared in a catalog.`);
  assertUax31Identifier(name, `component identifier '${name}' at ${ctx}`);
  const parameters = parseOptParams(obj, 'parameters', true, ctx, {allowComp: true, refs});
  const fields = pickDefined({
    checkable: optBool(obj, 'checkable', ctx),
    parameters,
    atLeastOneOf: parseAtLeast(obj['atLeastOneOf'], parameters, ctx),
    allowedParents: parseUniqueStrs(obj, 'allowedParents', ctx),
    allowedChildren: parseUniqueStrs(obj, 'allowedChildren', ctx),
    metadata: optMeta(obj, ctx),
  });
  return {name, ...parseMeta(obj, ctx), ...fields};
}

function parseFnDef(raw: unknown, ctx: string, refs: RefCheck[]): FunctionDefinition {
  const [obj, name] = parseNamedObj(raw, FN_KEYS, ctx);
  if (name.startsWith('@'))
    fail(`${ctx}: function name '${name}' cannot start with '@' (reserved for system functions).`);
  assertUax31Identifier(name, `function identifier '${name}' at ${ctx}`);
  if (!Object.hasOwn(obj, 'returnType') || obj['returnType'] === undefined)
    fail(`${ctx}.returnType is required.`);
  const ac = obj['allowedCallers'];
  let allowedCallers: AllowedCallers | undefined;
  if (ac !== undefined) {
    if (typeof ac !== 'string' || !ALLOWED_CALLERS.has(ac))
      fail(`${ctx}.allowedCallers must be 'rendererOnly', 'agentOnly', or 'rendererOrAgent'.`);
    allowedCallers = ac as AllowedCallers;
  }
  const requiresUserActivation = optBool(obj, 'requiresUserActivation', ctx);
  if (requiresUserActivation && allowedCallers && allowedCallers !== 'rendererOnly') {
    const msg = `${ctx}: requiresUserActivation=true requires allowedCallers to be 'rendererOnly', got '${allowedCallers}'.`;
    fail(msg);
  }
  const pc: PC = {allowComp: false, refs};
  const parameters = parseOptParams<DataParameterDefinition>(obj, 'parameters', false, ctx, pc);
  const addl = parseAddl(obj['additionalParameters'], `${ctx}.additionalParameters`, pc);
  const fields = pickDefined({
    allowedCallers,
    requiresUserActivation,
    parameters,
    atLeastOneOf: parseAtLeast(obj['atLeastOneOf'], parameters, ctx),
    additionalParameters: addl as boolean | DataTypeDefinition | undefined,
  });
  const returnType = parseFnReturn(obj['returnType'], ctx, refs);
  return {name, returnType, ...parseMeta(obj, ctx), ...fields};
}

function parseSurfaceProps(
  raw: unknown,
  ctx: string,
  refs: RefCheck[],
): SurfacePropertiesDefinition {
  if (!isPlainRecord(raw)) fail(`${ctx} must be an object.`);
  assertKeys(raw, SURFACE_KEYS, ctx);
  const pc: PC = {allowComp: false, refs};
  const properties = parseOptParams<DataParameterDefinition>(raw, 'properties', false, ctx, pc);
  const additionalProperties = parseAddl(
    raw['additionalProperties'],
    `${ctx}.additionalProperties`,
    pc,
  ) as boolean | DataTypeDefinition | undefined;
  return pickDefined({
    description: optStr(raw, 'description', ctx),
    properties,
    additionalProperties,
  });
}

function assertNoUnguardedCycles(types: Types): void {
  const walk = (td: TD, visiting: Set<string>, root: string): void => {
    if (td.type === 'ref') {
      if (visiting.has(td.ref)) {
        fail(
          `catalog.types.${root}: unguarded cyclic type reference '${td.ref}'. Recursive types must pass through an 'object' or 'array' container.`,
        );
      }
      if (!types[td.ref]) return;
      visiting.add(td.ref);
      try {
        walk(types[td.ref], visiting, root);
      } finally {
        visiting.delete(td.ref);
      }
    } else if (td.type === 'union') for (const v of td.variants) walk(v, visiting, root);
  };
  for (const [name, def] of Object.entries(types)) walk(def, new Set([name]), name);
}

const verifyRefs = (refs: readonly RefCheck[], types: Types | undefined, suffix: string) => {
  for (const {ref, ctx} of refs)
    if (!types || !Object.hasOwn(types, ref))
      fail(`${ctx}: local type reference '${ref}' ${suffix}`);
};

/** Returns `true` iff `raw` is a JSON object carrying a string `formatVersion` discriminator. */
export const isCatalogDocument = (raw: unknown): raw is Obj =>
  isPlainRecord(raw) && typeof raw['formatVersion'] === 'string';

/** Optional overrides applied when loading a Catalog Document. */
export interface ParseCatalogDocumentOptions {
  readonly protocolVersion?: string;
  readonly catalogId?: string;
}

/** Parses and validates a serialized Catalog Document (`formatVersion: "1.0"`) into an immutable {@link CatalogModel}. */
export function parseCatalogDocument(
  raw: unknown,
  options?: ParseCatalogDocumentOptions,
): CatalogModel {
  if (!isPlainRecord(raw)) fail('Catalog document must be a JSON object.');
  assertKeys(raw, ROOT_KEYS, 'catalog');
  if (raw['formatVersion'] !== CATALOG_DOCUMENT_FORMAT_VERSION) {
    fail(
      `Unsupported catalog document formatVersion '${String(raw['formatVersion'])}'; expected '${CATALOG_DOCUMENT_FORMAT_VERSION}'.`,
    );
  }
  const catalogId = options?.catalogId ?? raw['catalogId'];
  if (typeof catalogId !== 'string' || !catalogId)
    fail('Catalog document requires a non-empty string catalogId.');
  const protocolVersion =
    options?.protocolVersion ?? optStr(raw, 'protocolVersion', 'catalog') ?? '1.0';
  if (!isValidSemVer(protocolVersion))
    fail(`catalog.protocolVersion '${protocolVersion}' must be a valid SemVer string.`);
  const refs: RefCheck[] = [];

  let types: Record<string, DataTypeDefinition> | undefined;
  if (raw['types'] !== undefined) {
    if (!isPlainRecord(raw['types'])) fail('catalog.types must be an object.');
    types = {};
    const pc: PC = {allowComp: false, refs};
    for (const [n, tr] of Object.entries(raw['types'])) {
      assertUax31Identifier(n, `type identifier '${n}' in catalog.types`);
      types[n] = parseType(tr, `catalog.types.${n}`, pc) as DataTypeDefinition;
    }
  }
  const parseList = <T extends {name: string}>(
    key: 'components' | 'functions',
    label: string,
    one: (x: unknown, c: string, r: RefCheck[]) => T,
  ) => {
    const list = raw[key];
    if (list === undefined) return undefined;
    if (!Array.isArray(list)) fail(`catalog.${key} must be an array.`);
    const seen = new Set<string>();
    return list.map((item, i) => {
      const parsed = one(item, `catalog.${key}[${i}]`, refs);
      if (seen.has(parsed.name)) fail(`Duplicate ${label} name '${parsed.name}' in catalog.`);
      seen.add(parsed.name);
      return parsed;
    });
  };
  const sp =
    raw['surfaceProperties'] !== undefined
      ? parseSurfaceProps(raw['surfaceProperties'], 'catalog.surfaceProperties', refs)
      : undefined;
  const components = parseList('components', 'component', parseCompDef);
  const functions = parseList('functions', 'function', parseFnDef);
  verifyRefs(refs, types, 'does not match any entry in catalog.types.');
  if (types) assertNoUnguardedCycles(types);

  const rest = pickDefined({
    $schema: optStr(raw, '$schema', 'catalog'),
    title: optStr(raw, 'title', 'catalog'),
    description: optStr(raw, 'description', 'catalog'),
    instructions: optStr(raw, 'instructions', 'catalog'),
    metadata: optMeta(raw, 'catalog'),
    types,
    surfaceProperties: sp,
    components,
    functions,
  });
  return deepFreeze({
    formatVersion: CATALOG_DOCUMENT_FORMAT_VERSION,
    catalogId,
    protocolVersion,
    ...rest,
  });
}

function validateOne<T extends {readonly name: string}>(
  label: string,
  def: T,
  parse: (raw: unknown, ctx: string, refs: RefCheck[]) => T,
  types?: Types,
): T {
  const refs: RefCheck[] = [];
  const parsed = parse(def, `${label} '${def?.name ?? ''}'`, refs);
  if (types) verifyRefs(refs, types, 'not found in types.');
  return deepFreeze(parsed);
}

/** Validates a standalone {@link ComponentDefinition} for programmatic authoring. */
export const validateComponentDefinition = (def: ComponentDefinition, types?: Types) =>
  validateOne('component', def, parseCompDef, types);

/** Validates a standalone {@link FunctionDefinition} for programmatic authoring. */
export const validateFunctionDefinition = (def: FunctionDefinition, types?: Types) =>
  validateOne('function', def, parseFnDef, types);

// Quoted wire keys survive Closure Compiler ADVANCED property renaming.
const serAddl = (r: boolean | TD | undefined, ctx: string) =>
  r === undefined || typeof r === 'boolean' ? r : serType(r, ctx);
const serClone = <T>(v: T | undefined): T | undefined =>
  v !== undefined ? cloneJson(v) : undefined;
const serMeta = (m: {description?: string; deprecated?: boolean; deprecatedReason?: string}): Obj =>
  pickDefined({
    'description': m.description,
    'deprecated': m.deprecated,
    'deprecatedReason': m.deprecatedReason,
  });
const serParams = (
  list: readonly ParameterDefinition[] | undefined,
  ctx: string,
): Obj[] | undefined =>
  list?.length
    ? list.map((p, i) => ({
        'name': p.name,
        ...(p.required ? {'required': true} : {}),
        ...serType(p, `${ctx}[${i}]`),
      }))
    : undefined;

function serType(td: TD, ctx: string): Obj {
  if (td.type === 'rawJsonSchema')
    fail(`${ctx}: cannot serialize in-memory 'rawJsonSchema' escape hatch to a Catalog Document.`);
  const out: Obj = {'type': td.type, ...serMeta(td)};
  const add = (m: Obj) => Object.assign(out, pickDefined(m));
  const dyn = (td as {dynamic?: boolean}).dynamic || undefined;
  switch (td.type) {
    case 'string': {
      const fmt = Array.isArray(td.format) ? [...td.format] : td.format;
      add({'dynamic': dyn, 'format': fmt, 'pattern': td.pattern});
      add({'minLength': td.minLength, 'maxLength': td.maxLength, 'default': td.default});
      break;
    }
    case 'number':
    case 'integer':
      add({'dynamic': dyn, 'min': td.min, 'max': td.max, 'default': td.default});
      break;
    case 'boolean':
      add({'dynamic': dyn, 'default': td.default});
      break;
    case 'enum':
      out['values'] = [...td.values];
      add({'valueType': td.valueType, 'dynamic': dyn, 'default': td.default});
      break;
    case 'const':
      out['value'] = td.value;
      break;
    case 'any':
      add({'dynamic': td.dynamic, 'nullable': td.nullable, 'default': td.default});
      break;
    case 'object': {
      const props = td.properties
        ? (serParams(td.properties, `${ctx}.properties`) ?? [])
        : undefined;
      const addl = serAddl(td.additionalProperties, `${ctx}.additionalProperties`);
      add({'dynamic': dyn, 'properties': props, 'additionalProperties': addl});
      add({'atLeastOneOf': td.atLeastOneOf?.map(g => [...g]), 'default': serClone(td.default)});
      break;
    }
    case 'array': {
      const items = td.items ? serType(td.items, `${ctx}.items`) : undefined;
      add({'dynamic': dyn, 'items': items, 'minItems': td.minItems, 'maxItems': td.maxItems});
      add({'uniqueItems': td.uniqueItems, 'default': serClone(td.default)});
      break;
    }
    case 'union':
      out['variants'] = td.variants.map((v, i) => serType(v, `${ctx}.variants[${i}]`));
      add({'exclusive': td.exclusive, 'dynamic': dyn, 'default': serClone(td.default)});
      break;
    case 'ref':
      out['ref'] = td.ref;
      if (td.default !== undefined) out['default'] = cloneJson(td.default);
      break;
  }
  return out;
}

const serRet = (rt: FunctionReturnDefinition, ctx: string): string | Obj =>
  typeof rt === 'string'
    ? rt
    : rt.type === 'void' || rt.type === 'validationResult'
      ? {'type': rt.type, ...pickDefined({'description': rt.description})}
      : serType(rt, ctx);

/** Serializes a {@link CatalogModel} into a plain JSON Catalog Document object (`formatVersion: "1.0"`). */
export function serializeCatalogDocument(model: CatalogModel): Obj {
  const msp = model.surfaceProperties;
  const spProps = msp?.properties
    ? (serParams(msp.properties, 'surfaceProperties.properties') ?? [])
    : undefined;
  const spAddl = msp
    ? serAddl(msp.additionalProperties, 'surfaceProperties.additionalProperties')
    : undefined;
  const sp = msp
    ? pickDefined({
        'description': msp.description,
        'properties': spProps,
        'additionalProperties': spAddl,
      })
    : undefined;
  const tEntries = Object.entries(model.types ?? {});
  const types = tEntries.length
    ? Object.fromEntries(tEntries.map(([n, d]) => [n, serType(d, `types.${n}`)]))
    : undefined;
  const serAl = (g?: readonly (readonly string[])[]) =>
    g?.length ? g.map(x => [...x]) : undefined;
  const comps = model.components?.length
    ? model.components.map((c, i) => ({
        'name': c.name,
        ...serMeta(c),
        ...pickDefined({
          'checkable': c.checkable || undefined,
          'parameters': serParams(c.parameters, `components[${i}].parameters`),
          'atLeastOneOf': serAl(c.atLeastOneOf),
          'allowedParents': c.allowedParents ? [...c.allowedParents] : undefined,
          'allowedChildren': c.allowedChildren ? [...c.allowedChildren] : undefined,
          'metadata': serClone(c.metadata),
        }),
      }))
    : undefined;
  const fns = model.functions?.length
    ? model.functions.map((f, i) => ({
        'name': f.name,
        ...serMeta(f),
        'returnType': serRet(f.returnType, `functions[${i}].returnType`),
        ...pickDefined({
          'allowedCallers': f.allowedCallers,
          'requiresUserActivation': f.requiresUserActivation || undefined,
          'parameters': serParams(f.parameters, `functions[${i}].parameters`),
          'atLeastOneOf': serAl(f.atLeastOneOf),
          'additionalParameters': serAddl(
            f.additionalParameters,
            `functions[${i}].additionalParameters`,
          ),
        }),
      }))
    : undefined;
  const body = pickDefined({
    'protocolVersion': model.protocolVersion,
    'title': model.title,
    'description': model.description,
    'instructions': model.instructions,
    'metadata': serClone(model.metadata),
    'types': types,
    'surfaceProperties': sp,
    'components': comps,
    'functions': fns,
  });
  return {
    ...pickDefined({'$schema': model.$schema}),
    'formatVersion': model.formatVersion ?? CATALOG_DOCUMENT_FORMAT_VERSION,
    'catalogId': model.catalogId,
    ...body,
  };
}
