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

import {jsonValueEquals} from '../../common/metadata.js';
import {isAtLeastVersion} from '../../common/semver.js';
import type {
  ComponentDefinition,
  DataTypeDefinition,
  FunctionDefinition,
  ParameterDefinition,
  SurfacePropertiesDefinition,
  TypeDefinition,
} from './catalog_model.js';
import {describeValueType, isPlainRecord, STRING_FORMAT_VALIDATORS} from './format_validators.js';
import {getSpecEmissionHint, jsonSchemaToTypeDef, resolveJsonPointer} from './json_schema_codec.js';
import type {OpaqueTypeRegistry, OpaqueTypeSpec} from './opaque_types.js';

/** Structured validation issue structurally compatible with `z.ZodIssue`. */
export interface ValidationIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
  readonly code?: string;
  readonly expected?: string;
  readonly received?: string;
  readonly keys?: readonly string[];
  readonly options?: readonly unknown[];
  readonly unionErrors?: readonly {readonly issues: readonly ValidationIssue[]}[];
}

/** Result returned by native zero-dependency validators. */
export type ValidationOutcome<T = unknown> =
  | {readonly success: true; readonly data: T}
  | {readonly success: false; readonly issues: readonly ValidationIssue[]};

/** Options controlling runtime validation against a canonical {@link TypeDefinition}. */
export interface ValidateCatalogValueOptions {
  readonly types?: Readonly<Record<string, DataTypeDefinition>>;
  readonly protocolVersion?: string;
  readonly applyDefaults?: boolean;
  readonly coerceDynamicBoolean?: boolean;
  readonly rootDoc?: Readonly<Record<string, unknown>>;
  /**
   * Host-registered branded / opaque value types keyed by `StringTypeDefinition.format`
   * name (e.g. `'trusted-resource-url'`, `'safe-html'`). When a string parameter's
   * `format` matches a registered entry, values passing `isInstance` are accepted
   * and raw unbranded strings are rejected.
   */
  readonly opaqueTypes?: OpaqueTypeRegistry;
}

type Path = readonly (string | number)[];
type Obj = Record<string, unknown>;
type TD = TypeDefinition;
type Types = Readonly<Record<string, DataTypeDefinition>> | undefined;
type Issue = ValidationIssue;
type Opts = ValidateCatalogValueOptions;
type ValState = {readonly opts: Opts; readonly issues: Issue[]};
type Bounds = {min?: number; max?: number; exMin?: number; exMax?: number; multipleOf?: number};

const MAX_DEPTH = 128;
const A11Y_KEYS = new Set(['label', 'description', 'live', 'hidden']);
const A11Y_LIVE = ['off', 'polite', 'assertive'] as const;
const CHECK_KEYS = new Set(['condition', 'message']);
const CHILD_LIST_KEYS = new Set(['componentId', 'path']);
const V10_EVENT_KEYS = new Set(['name', 'userMessage', 'context']);
const V09_EVENT_KEYS = new Set(['name', 'context']);
const ONLY_EVENT = new Set(['event']);
const ONLY_FN = new Set(['functionCall']);

const isV10Ver = (ver?: string): boolean => !ver || isAtLeastVersion(ver, '1.0');
const toOutcome = <T>(issues: Issue[], data: T): ValidationOutcome<T> =>
  issues.length ? {success: false, issues} : {success: true, data};

/** Appends an `invalid_type` issue to `issues`. @internal */
export function pushTypeIssue(
  issues: Issue[],
  path: Path,
  expected: string,
  value: unknown,
  message?: string,
): void {
  const received = describeValueType(value);
  const msg =
    message ?? (value === undefined ? 'Required' : `Expected ${expected}, received ${received}`);
  issues.push({path, code: 'invalid_type', expected, received, message: msg});
}

/** Appends a simple coded issue to `issues`. @internal */
export function pushIssue(issues: Issue[], path: Path, message: string, code = 'custom'): void {
  issues.push({path, code, message});
}

const pushUnknownKeys = (issues: Issue[], path: Path, keys: string[]): void => {
  const message = `Unrecognized key(s) in object: ${keys.map(k => `'${k}'`).join(', ')}`;
  issues.push({path, code: 'unrecognized_keys', keys, message});
};

function pushEnumIssue(
  issues: Issue[],
  path: Path,
  options: readonly unknown[],
  value: unknown,
  quoted = false,
) {
  const opts = options.map(o => (quoted ? `'${String(o)}'` : String(o))).join(' | ');
  const isPrim =
    typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  const received = isPrim ? String(value) : describeValueType(value);
  const message = `Invalid enum value. Expected ${opts}, received '${String(value)}'`;
  issues.push({path, code: 'invalid_enum_value', options, received, message});
}

/** Reports any keys on `obj` absent from `allowed`. @internal */
export function checkStrictKeys(
  obj: Obj,
  allowed: ReadonlySet<string>,
  path: Path,
  issues: Issue[],
): void {
  const unknown = Object.keys(obj).filter(k => !allowed.has(k));
  if (unknown.length) pushUnknownKeys(issues, path, unknown);
}

/** Formats a {@link ValidationIssue} into a human-readable diagnostic string. */
export function formatValidationIssue(issue: Issue): string {
  const path = issue.path.join('.') || 'root';
  if (issue.code === 'invalid_union') {
    const flat = issue.unionErrors?.flatMap(u => u.issues);
    return flat?.length
      ? flat.map(formatValidationIssue).join('; ')
      : `${path}: ${issue.message || 'Invalid union'}`;
  }
  if (issue.code === 'unrecognized_keys') {
    return `${path}: Unrecognized key(s) in object: ${(issue.keys ?? []).map(k => `'${k}'`).join(', ')}`;
  }
  if (issue.code === 'invalid_enum_value') {
    const opts = (issue.options ?? []).map(String).join(' | ');
    return `${path}: Invalid enum value. Expected ${opts}, received '${String(issue.received)}'`;
  }
  if (
    issue.code === 'invalid_type' &&
    issue.expected !== undefined &&
    issue.received !== undefined
  ) {
    return `${path}: Expected ${issue.expected}, received ${issue.received}`;
  }
  return `${path}: ${issue.message || `Validation error (${issue.code ?? 'invalid'})`}`;
}

/** Coerces a resolved `DynamicBoolean` value (including `{valid: boolean}`) to boolean. */
export function coerceModelDynamicBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (isPlainRecord(value) && typeof value['valid'] === 'boolean') return value['valid'];
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  return typeof value === 'number' && value !== 0 && !Number.isNaN(value);
}

/** Returns whether `value` is a valid A2UI data binding (`{'@path': string}` or `{'path': string}`). */
export function isDataBindingValue(value: unknown, protocolVersion?: string): boolean {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  const okKey = keys[0] === 'path' || (isV10Ver(protocolVersion) && keys[0] === '@path');
  return keys.length === 1 && okKey && typeof value[keys[0]] === 'string';
}

/** Returns whether `value` is a valid A2UI function call object. */
export function isFunctionCallValue(value: unknown, protocolVersion?: string): boolean {
  if (!isPlainRecord(value)) return false;
  const isV10 = isV10Ver(protocolVersion);
  const hasAt = isV10 && Object.hasOwn(value, '@call');
  const hasBare = Object.hasOwn(value, 'call');
  if (hasAt === hasBare) return false;
  const callKey = hasAt ? '@call' : 'call';
  if (typeof value[callKey] !== 'string' || !value[callKey]) return false;
  const allowRet = !isV10 || (!protocolVersion && hasBare);
  for (const k of Object.keys(value)) {
    if (k !== callKey && k !== 'args' && k !== 'catalogId' && !(allowRet && k === 'returnType'))
      return false;
  }
  const okStr = (v: unknown) => v === undefined || typeof v === 'string';
  return (
    okStr(value['catalogId']) &&
    (value['args'] === undefined || isPlainRecord(value['args'])) &&
    okStr(value['returnType'])
  );
}

const isDynWrap = (v: unknown, ver?: string): boolean =>
  isDataBindingValue(v, ver) || isFunctionCallValue(v, ver);

type StrConstraints = {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string | readonly string[];
};

/** Validates string length (code points), regex pattern, and format constraints. @internal */
export function checkStringConstraints(
  value: string,
  t: StrConstraints,
  path: Path,
  issues: Issue[],
): void {
  if (t.minLength !== undefined || t.maxLength !== undefined) {
    const len = [...value].length;
    if (t.minLength !== undefined && len < t.minLength) {
      const msg = `String must contain at least ${t.minLength} character(s)`;
      pushIssue(issues, path, msg, 'too_small');
    }
    if (t.maxLength !== undefined && len > t.maxLength) {
      const msg = `String must contain at most ${t.maxLength} character(s)`;
      pushIssue(issues, path, msg, 'too_big');
    }
  }
  if (t.pattern !== undefined) {
    try {
      if (!new RegExp(t.pattern, 'u').test(value))
        pushIssue(issues, path, `String does not match pattern '${t.pattern}'`, 'invalid_string');
    } catch {
      pushIssue(issues, path, `Invalid regular expression pattern '${t.pattern}'`);
    }
  }
  if (t.format !== undefined) {
    const fmts = Array.isArray(t.format) ? t.format : [t.format];
    const ok = fmts.some(f => !STRING_FORMAT_VALIDATORS[f] || STRING_FORMAT_VALIDATORS[f](value));
    if (!ok) {
      const msg = `Invalid string format; expected ${fmts.join(' | ')}`;
      pushIssue(issues, path, msg, 'invalid_string');
    }
  }
}

const checkDynPrim = (
  v: unknown,
  kind: 'string' | 'boolean',
  label: string,
  p: Path,
  st: ValState,
) => {
  if (typeof v !== kind && !isDynWrap(v, st.opts.protocolVersion)) {
    pushTypeIssue(st.issues, p, kind, v, `Expected ${label}, received ${describeValueType(v)}`);
  }
};

function validateDynVal(val: unknown, nullable: boolean, path: Path, st: ValState): void {
  if (nullable) return;
  const ver = st.opts.protocolVersion;
  if (val === null || val === undefined) {
    const msg = `Expected non-null DynamicValue, received ${describeValueType(val)}`;
    return pushTypeIssue(st.issues, path, 'DynamicValue', val, msg);
  }
  if (isPlainRecord(val)) {
    const [pk, ck] = isAtLeastVersion(ver, '1.0') ? ['@path', '@call'] : ['path', 'call'];
    if ((Object.hasOwn(val, pk) || Object.hasOwn(val, ck)) && !isDynWrap(val, ver)) {
      pushIssue(st.issues, path, 'Invalid data binding or function call object.');
    }
  }
}

function validateA11y(val: unknown, path: Path, st: ValState): void {
  if (!isPlainRecord(val)) return pushTypeIssue(st.issues, path, 'object', val);
  checkStrictKeys(val, A11Y_KEYS, path, st.issues);
  if (val['label'] !== undefined)
    checkDynPrim(val['label'], 'string', 'DynamicString', [...path, 'label'], st);
  if (val['description'] !== undefined)
    checkDynPrim(val['description'], 'string', 'DynamicString', [...path, 'description'], st);
  const live = val['live'];
  if (live !== undefined && live !== 'off' && live !== 'polite' && live !== 'assertive') {
    pushEnumIssue(st.issues, [...path, 'live'], A11Y_LIVE, live, true);
  }
  if (val['hidden'] !== undefined)
    checkDynPrim(val['hidden'], 'boolean', 'DynamicBoolean', [...path, 'hidden'], st);
}

function validateCheckRule(val: unknown, path: Path, st: ValState): void {
  if (!isPlainRecord(val)) {
    const msg = `Expected CheckRule object, received ${describeValueType(val)}`;
    return pushTypeIssue(st.issues, path, 'object', val, msg);
  }
  const ver = st.opts.protocolVersion;
  const isV10 = isV10Ver(ver);
  checkStrictKeys(val, CHECK_KEYS, path, st.issues);
  const cond = val['condition'];
  const cp = [...path, 'condition'];
  if (!Object.hasOwn(val, 'condition') || cond === undefined) {
    const exp = isV10 ? 'DataBinding | FunctionCall' : 'DynamicBoolean';
    pushTypeIssue(st.issues, cp, exp, undefined);
  } else if (isV10 && !isDynWrap(cond, ver)) {
    pushIssue(st.issues, cp, 'CheckRule condition must be a DataBinding or FunctionCall.');
  } else if (!isV10 && typeof cond !== 'boolean' && !isDynWrap(cond, ver)) {
    pushIssue(st.issues, cp, 'CheckRule condition must be a DynamicBoolean.');
  }
  const msg = val['message'];
  const badMsg =
    (!isV10 && (!Object.hasOwn(val, 'message') || msg === undefined)) ||
    (msg !== undefined && typeof msg !== 'string');
  if (badMsg) pushTypeIssue(st.issues, [...path, 'message'], 'string', msg);
}

function validateChildList(val: unknown, path: Path, issues: Issue[]): void {
  if (Array.isArray(val)) {
    return val.forEach(
      (v, i) => typeof v !== 'string' && pushTypeIssue(issues, [...path, i], 'string', v),
    );
  }
  if (isPlainRecord(val)) {
    checkStrictKeys(val, CHILD_LIST_KEYS, path, issues);
    for (const k of ['componentId', 'path'])
      if (typeof val[k] !== 'string') pushTypeIssue(issues, [...path, k], 'string', val[k]);
    return;
  }
  const msg = `Expected ChildList, received ${describeValueType(val)}`;
  pushTypeIssue(issues, path, 'string[] | { componentId, path }', val, msg);
}

function validateAction(val: unknown, path: Path, st: ValState): void {
  if (!isPlainRecord(val)) {
    const msg = `Expected Action object, received ${describeValueType(val)}`;
    return pushTypeIssue(st.issues, path, 'object', val, msg);
  }
  const ver = st.opts.protocolVersion;
  const isV10 = isV10Ver(ver);
  const hasEv = val['event'] !== undefined;
  const hasFn = val['functionCall'] !== undefined;
  if (hasEv && !hasFn) {
    checkStrictKeys(val, ONLY_EVENT, path, st.issues);
    const ev = val['event'];
    const ep = [...path, 'event'];
    if (!isPlainRecord(ev)) return pushTypeIssue(st.issues, ep, 'object', ev);
    checkStrictKeys(ev, isV10 ? V10_EVENT_KEYS : V09_EVENT_KEYS, ep, st.issues);
    if (typeof ev['name'] !== 'string')
      pushTypeIssue(st.issues, [...ep, 'name'], 'string', ev['name']);
    if (isV10 && ev['userMessage'] !== undefined)
      checkDynPrim(ev['userMessage'], 'string', 'DynamicString', [...ep, 'userMessage'], st);
    const ctx = ev['context'];
    if (ctx !== undefined) {
      if (!isPlainRecord(ctx)) pushTypeIssue(st.issues, [...ep, 'context'], 'object', ctx);
      else
        for (const [k, v] of Object.entries(ctx))
          validateDynVal(v, false, [...ep, 'context', k], st);
    }
    return;
  }
  if (hasFn && !hasEv) {
    checkStrictKeys(val, ONLY_FN, path, st.issues);
    if (!isFunctionCallValue(val['functionCall'], ver))
      pushIssue(st.issues, [...path, 'functionCall'], 'Expected a valid FunctionCall object.');
    return;
  }
  pushIssue(st.issues, path, "Action must specify either 'event' or 'functionCall'.");
}

function materializeDefault(
  param: TD,
  rawDef: unknown,
  path: Path,
  opts: Opts,
  depth: number,
): unknown {
  const cloned = typeof rawDef === 'object' && rawDef !== null ? structuredClone(rawDef) : rawDef;
  if (typeof cloned === 'object' && cloned !== null) {
    const sub: Issue[] = [];
    const filled = validateNode(param, cloned, path, {opts, issues: sub}, new Set(), depth + 1);
    if (!sub.length) return filled;
  }
  return cloned;
}

function validateObjMembers(
  props: readonly ParameterDefinition[] | undefined,
  addl: boolean | TD | undefined,
  atLeast: readonly (readonly string[])[] | undefined,
  val: Obj,
  path: Path,
  st: ValState,
  depth: number,
): Obj {
  const byName = new Map((props ?? []).map(p => [p.name, p]));
  const out: Obj = {...val};
  const extraRule = addl ?? false;
  const unknown: string[] = [];
  const onMissing = (p: ParameterDefinition): void => {
    const defVal = (p as {default?: unknown}).default;
    if (p.required) pushTypeIssue(st.issues, [...path, p.name], p.type, undefined);
    else if (st.opts.applyDefaults && defVal !== undefined)
      out[p.name] = materializeDefault(p, defVal, [...path, p.name], st.opts, depth);
  };
  for (const [k, v] of Object.entries(val)) {
    const decl = byName.get(k);
    if (decl) {
      if (v === undefined) onMissing(decl);
      else out[k] = validateNode(decl, v, [...path, k], st, new Set(), depth + 1);
    } else if (extraRule === false) unknown.push(k);
    else if (extraRule !== true)
      out[k] = validateNode(extraRule, v, [...path, k], st, new Set(), depth + 1);
  }
  if (unknown.length) pushUnknownKeys(st.issues, path, unknown);
  for (const p of props ?? []) if (!Object.hasOwn(val, p.name)) onMissing(p);
  for (const g of atLeast ?? []) {
    if (!g.some(n => Object.hasOwn(out, n) && out[n] !== undefined)) {
      const msg = `At least one of ${g.map(n => `'${n}'`).join(', ')} must be provided.`;
      pushIssue(st.issues, path, msg);
    }
  }
  return out;
}

function validateNumBounds(
  val: unknown,
  kind: 'number' | 'integer',
  b: Bounds,
  path: Path,
  issues: Issue[],
) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    const msg = `Expected ${kind}, received ${describeValueType(val)}`;
    return pushTypeIssue(issues, path, kind, val, msg);
  }
  if (kind === 'integer' && !Number.isInteger(val)) {
    const msg = 'Expected integer, received float';
    issues.push({path, code: 'invalid_type', expected: 'integer', received: 'float', message: msg});
  }
  if (b.min !== undefined && val < b.min)
    pushIssue(issues, path, `Number must be greater than or equal to ${b.min}`, 'too_small');
  if (b.max !== undefined && val > b.max)
    pushIssue(issues, path, `Number must be less than or equal to ${b.max}`, 'too_big');
  if (b.exMin !== undefined && val <= b.exMin)
    pushIssue(issues, path, `Number must be > ${b.exMin}`, 'too_small');
  if (b.exMax !== undefined && val >= b.exMax)
    pushIssue(issues, path, `Number must be < ${b.exMax}`, 'too_big');
  if (b.multipleOf !== undefined && b.multipleOf > 0) {
    const q = val / b.multipleOf;
    if (Math.abs(q - Math.round(q)) > 1e-9)
      pushIssue(issues, path, `Number must be a multiple of ${b.multipleOf}`);
  }
}

function validateRawNode(
  raw: Readonly<Obj>,
  val: unknown,
  path: Path,
  st: ValState,
  depth: number,
  defClosed = false,
): unknown {
  if (depth > MAX_DEPTH) return val;
  const ref = raw['$ref'];
  if (
    typeof ref === 'string' &&
    ref.startsWith('#/') &&
    !resolveJsonPointer(st.opts.rootDoc, ref)
  ) {
    if (!defClosed) pushIssue(st.issues, path, `Unresolvable schema reference: '${ref}'`);
    return val;
  }
  const objCheck = () => {
    if (!isPlainRecord(val)) pushTypeIssue(st.issues, path, 'object', val);
    return val;
  };
  if (defClosed) {
    const isUnion =
      Array.isArray(raw['oneOf']) ||
      (Array.isArray(raw['anyOf']) &&
        raw['type'] !== 'object' &&
        !isPlainRecord(raw['properties']));
    if (isUnion) return objCheck();
  }
  if (isPlainRecord(raw['not'])) {
    const probe: Issue[] = [];
    validateRawNode(raw['not'], val, path, {opts: st.opts, issues: probe}, depth + 1);
    if (!probe.length) pushIssue(st.issues, path, 'Value matched prohibited "not" schema');
  }
  if (raw['type'] === 'null') {
    if (val !== null) pushTypeIssue(st.issues, path, 'null', val);
    return val;
  }
  if (raw['type'] === 'number' || raw['type'] === 'integer') {
    const n = (k: string) => (typeof raw[k] === 'number' ? (raw[k] as number) : undefined);
    const bounds: Bounds = {
      min: n('minimum'),
      max: n('maximum'),
      exMin: n('exclusiveMinimum'),
      exMax: n('exclusiveMaximum'),
      multipleOf: n('multipleOf'),
    };
    validateNumBounds(val, raw['type'], bounds, path, st.issues);
    return val;
  }
  if (isPlainRecord(raw['patternProperties'])) {
    if (!isPlainRecord(val)) {
      pushTypeIssue(st.issues, path, 'object', val);
      return val;
    }
    const {'patternProperties': rawPats, 'not': _n, ...rest} = raw;
    const base = jsonSchemaToTypeDef(
      {...rest, 'additionalProperties': true},
      {rootDoc: st.opts.rootDoc},
    ).type;
    const out = validateNode(base, val, path, st, new Set(), depth + 1) as Obj;
    const declared = new Set(
      isPlainRecord(raw['properties']) ? Object.keys(raw['properties']) : [],
    );
    const pats: Array<[RegExp, Obj]> = [];
    for (const [pat, ps] of Object.entries(rawPats)) {
      try {
        pats.push([new RegExp(pat, 'u'), isPlainRecord(ps) ? ps : {}]);
      } catch {
        // Ignore invalid regex.
      }
    }
    const addl = raw['unevaluatedProperties'] ?? raw['additionalProperties'];
    const forbidExtra = addl === false || (defClosed && addl === undefined);
    const addlSchema = isPlainRecord(addl) ? addl : undefined;
    const extra: string[] = [];
    for (const [k, v] of Object.entries(val)) {
      let matched = false;
      for (const [re, ps] of pats) {
        if (re.test(k)) {
          matched = true;
          validateRawNode(ps, v, [...path, k], st, depth + 1);
        }
      }
      if (!declared.has(k) && !matched) {
        if (addlSchema) validateRawNode(addlSchema, v, [...path, k], st, depth + 1);
        else if (forbidExtra) extra.push(k);
      }
    }
    if (extra.length) pushUnknownKeys(st.issues, path, extra);
    return out;
  }
  const {'not': _n, ...withoutNot} = raw;
  const conv = jsonSchemaToTypeDef(withoutNot, {
    rootDoc: st.opts.rootDoc,
    defaultClosedObjects: defClosed,
  });
  if (conv.type.type !== 'rawJsonSchema') {
    const subSt = conv.types
      ? {opts: {...st.opts, types: {...st.opts.types, ...conv.types}}, issues: st.issues}
      : st;
    return validateNode(conv.type, val, path, subSt, new Set(), depth + 1);
  }
  if (Array.isArray(raw['allOf']) && raw['allOf'].length) {
    const badRef = (m: unknown) =>
      isPlainRecord(m) &&
      typeof m['$ref'] === 'string' &&
      !resolveJsonPointer(st.opts.rootDoc, m['$ref']);
    if (defClosed && raw['allOf'].some(badRef)) return objCheck();
    let out = val;
    for (const m of raw['allOf'])
      if (isPlainRecord(m)) out = validateRawNode(m, out, path, st, depth + 1);
    return out;
  }
  return val;
}

/** Validates a value directly against a raw JSON Schema fragment. @internal */
export function validateRawJsonSchema(
  raw: Readonly<Obj>,
  value: unknown,
  opts: Opts = {},
  defaultClosed = false,
): ValidationOutcome {
  const issues: Issue[] = [];
  return toOutcome(issues, validateRawNode(raw, value, [], {opts, issues}, 0, defaultClosed));
}

function validateNode(
  td: TD,
  value: unknown,
  path: Path,
  st: ValState,
  activeRefs: Set<string>,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) {
    pushIssue(st.issues, path, `Maximum validation depth (${MAX_DEPTH}) exceeded.`);
    return value;
  }
  const ver = st.opts.protocolVersion;
  if (td.type === 'ref') {
    const target = st.opts.types?.[td.ref];
    if (!target) {
      pushIssue(st.issues, path, `Unresolved catalog type reference '${td.ref}'.`);
      return value;
    }
    if (activeRefs.has(td.ref)) {
      pushIssue(st.issues, path, `Cyclic catalog type reference '${td.ref}'.`);
      return value;
    }
    activeRefs.add(td.ref);
    try {
      return validateNode(target, value, path, st, activeRefs, depth);
    } finally {
      activeRefs.delete(td.ref);
    }
  }
  if (td.type === 'rawJsonSchema') return validateRawNode(td.schema, value, path, st, depth);

  switch (td.type) {
    case 'string': {
      if (td.dynamic && isDynWrap(value, ver)) return value;
      const formats =
        td.format === undefined ? [] : Array.isArray(td.format) ? td.format : [td.format];
      const opaqueSpecs: OpaqueTypeSpec[] = [];
      const stringFormats: string[] = [];
      if (st.opts.opaqueTypes && st.opts.opaqueTypes.size > 0 && formats.length > 0) {
        for (const fmt of formats) {
          const spec = st.opts.opaqueTypes.get(fmt);
          if (spec) {
            opaqueSpecs.push(spec);
          } else {
            stringFormats.push(fmt);
          }
        }
      } else {
        stringFormats.push(...formats);
      }
      if (opaqueSpecs.length > 0) {
        if (opaqueSpecs.some(spec => spec.isInstance(value))) {
          return value;
        }
        if (stringFormats.length === 0) {
          const expectedNames = opaqueSpecs.map(s => s.name).join(' | ');
          pushTypeIssue(
            st.issues,
            path,
            `opaque(${expectedNames})`,
            value,
            `Expected branded opaque value (${expectedNames}), received ${describeValueType(value)}`,
          );
          return value;
        }
      }
      if (typeof value !== 'string') {
        pushTypeIssue(st.issues, path, 'string', value);
        return value;
      }
      const constraints =
        opaqueSpecs.length > 0
          ? {...td, format: stringFormats.length > 0 ? stringFormats : undefined}
          : td;
      checkStringConstraints(value, constraints, path, st.issues);
      return value;
    }
    case 'number':
    case 'integer':
      if (!td.dynamic || !isDynWrap(value, ver))
        validateNumBounds(value, td.type, {min: td.min, max: td.max}, path, st.issues);
      return value;
    case 'boolean':
      if (td.dynamic) {
        if (st.opts.coerceDynamicBoolean && !isDynWrap(value, ver))
          return coerceModelDynamicBoolean(value);
        if (isDynWrap(value, ver)) return value;
      }
      if (typeof value !== 'boolean') pushTypeIssue(st.issues, path, 'boolean', value);
      return value;
    case 'enum':
      if (td.dynamic && isDynWrap(value, ver)) return value;
      if (!td.values.includes(value as string | number | boolean))
        pushEnumIssue(st.issues, path, td.values, value);
      return value;
    case 'const':
      if (!Object.is(value, td.value)) {
        const expected = JSON.stringify(td.value);
        const message = `Expected ${expected}, received ${JSON.stringify(value)}`;
        const received = describeValueType(value);
        st.issues.push({path, code: 'invalid_literal', expected, received, message});
      }
      return value;
    case 'any':
      if (getSpecEmissionHint(td)?.rawType === 'null') {
        if (value !== null) pushTypeIssue(st.issues, path, 'null', value);
        return value;
      }
      if (td.dynamic === true) validateDynVal(value, td.nullable !== false, path, st);
      else if (td.nullable === false && (value === null || value === undefined)) {
        const msg = `Expected non-null value, received ${describeValueType(value)}`;
        pushTypeIssue(st.issues, path, 'non-null value', value, msg);
      }
      return value;
    case 'object':
      if (td.dynamic && isDynWrap(value, ver)) return value;
      if (!isPlainRecord(value)) {
        pushTypeIssue(st.issues, path, 'object', value);
        return value;
      }
      return validateObjMembers(
        td.properties,
        td.additionalProperties,
        td.atLeastOneOf,
        value,
        path,
        st,
        depth,
      );
    case 'array': {
      if (td.dynamic && isDynWrap(value, ver)) return value;
      if (!Array.isArray(value)) {
        pushTypeIssue(st.issues, path, 'array', value);
        return value;
      }
      if (td.minItems !== undefined && value.length < td.minItems) {
        const msg = `Array must contain at least ${td.minItems} element(s)`;
        pushIssue(st.issues, path, msg, 'too_small');
      }
      if (td.maxItems !== undefined && value.length > td.maxItems) {
        const msg = `Array must contain at most ${td.maxItems} element(s)`;
        pushIssue(st.issues, path, msg, 'too_big');
      }
      const it = td.items;
      const out = it
        ? value.map((item, i) => validateNode(it, item, [...path, i], st, new Set(), depth + 1))
        : value;
      if (td.uniqueItems) {
        for (let i = 0; i < out.length; i++) {
          for (let j = i + 1; j < out.length; j++) {
            if (jsonValueEquals(out[i], out[j])) {
              pushIssue(st.issues, [...path, j], 'Array items must be unique.');
              break;
            }
          }
        }
      }
      return out;
    }
    case 'union': {
      if (td.dynamic && isDynWrap(value, ver)) return value;
      const exclusive = td.exclusive !== false;
      const matched: unknown[] = [];
      const unionErrors: Array<{readonly issues: readonly Issue[]}> = [];
      for (const variant of td.variants) {
        const sub: Issue[] = [];
        const subSt = {opts: st.opts, issues: sub};
        const res = validateNode(variant, value, path, subSt, new Set(activeRefs), depth);
        if (!sub.length) {
          if (!exclusive) return res;
          matched.push(res);
        } else unionErrors.push({issues: sub});
      }
      if (matched.length === 1) return matched[0];
      if (exclusive && matched.length > 1) {
        const msg = `Value matched ${matched.length} variants of an exclusive union; expected exactly 1.`;
        pushIssue(st.issues, path, msg);
      } else {
        const message = 'Value did not match any union variant.';
        st.issues.push({path, code: 'invalid_union', unionErrors, message});
      }
      return value;
    }
    case 'dataBinding':
      if (!isDataBindingValue(value, ver))
        pushIssue(st.issues, path, 'Expected a DataBinding object.');
      return value;
    case 'functionCall':
      if (!isFunctionCallValue(value, ver))
        pushIssue(st.issues, path, 'Expected a FunctionCall object.');
      return value;
    case 'child':
      if (typeof value !== 'string') {
        const msg = `Expected string child component ID, received ${describeValueType(value)}`;
        pushTypeIssue(st.issues, path, 'string', value, msg);
      }
      return value;
    case 'childList':
      validateChildList(value, path, st.issues);
      return value;
    case 'action':
      validateAction(value, path, st);
      return value;
    case 'checkRule':
      validateCheckRule(value, path, st);
      return value;
    case 'accessibility':
      validateA11y(value, path, st);
      return value;
  }
}

function validateRootObj(
  params: readonly ParameterDefinition[] | undefined,
  addl: boolean | TD | undefined,
  atLeast: readonly (readonly string[])[] | undefined,
  value: unknown,
  opts: Opts,
): ValidationOutcome<Obj> {
  const issues: Issue[] = [];
  if (!isPlainRecord(value)) {
    const msg = `Expected object, received ${describeValueType(value)}`;
    pushTypeIssue(issues, [], 'object', value, msg);
    return {success: false, issues};
  }
  return toOutcome(issues, validateObjMembers(params, addl, atLeast, value, [], {opts, issues}, 0));
}

/** Validates an arbitrary runtime value against a canonical {@link TypeDefinition}. */
export function validateCatalogValue(
  typeDef: TD,
  value: unknown,
  opts: Opts = {},
): ValidationOutcome {
  const issues: Issue[] = [];
  return toOutcome(issues, validateNode(typeDef, value, [], {opts, issues}, new Set(), 0));
}

/** Validates a component's property map against its canonical {@link ComponentDefinition}. */
export function validateComponentProperties(
  def: ComponentDefinition,
  properties: unknown,
  opts: Opts = {},
): ValidationOutcome<Obj> {
  const params: ParameterDefinition[] = [...(def.parameters ?? [])];
  if (def.checkable && isPlainRecord(properties)) {
    const declared = new Set(params.map(p => p.name));
    for (const k of isV10Ver(opts.protocolVersion) ? ['@checks', 'checks'] : ['checks']) {
      if (!declared.has(k) && Object.hasOwn(properties, k))
        params.push({name: k, type: 'array', items: {type: 'checkRule'}});
    }
  }
  const addl = getSpecEmissionHint(def)?.openAdditionalProperties ?? false;
  return validateRootObj(params, addl, def.atLeastOneOf, properties, opts);
}

/** Validates a function call's arguments object against its canonical {@link FunctionDefinition}. */
export function validateFunctionArguments(
  def: FunctionDefinition,
  args: unknown,
  opts: Opts = {},
): ValidationOutcome<Obj> {
  const rawArgs = getSpecEmissionHint(def)?.rawArgsSchema;
  const fullOpts: Opts = {applyDefaults: true, ...opts};
  if (rawArgs)
    return validateRawJsonSchema(rawArgs, args, fullOpts, true) as ValidationOutcome<Obj>;
  return validateRootObj(
    def.parameters,
    def.additionalParameters ?? false,
    def.atLeastOneOf,
    args,
    fullOpts,
  );
}

/** Validates surface-level properties (e.g. v0.9 `theme`) against a {@link SurfacePropertiesDefinition}. */
export const validateSurfaceProperties = (
  def: SurfacePropertiesDefinition,
  value: unknown,
  opts: Opts = {},
): ValidationOutcome<Obj> =>
  validateRootObj(def.properties, def.additionalProperties ?? false, undefined, value, {
    applyDefaults: true,
    ...opts,
  });

function coerceNode(
  td: TD,
  value: unknown,
  types: Types,
  activeRefs: Set<string>,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) return value;
  if (td.type === 'ref') {
    const target = types?.[td.ref];
    if (!target || activeRefs.has(td.ref)) return value;
    activeRefs.add(td.ref);
    try {
      return coerceNode(target, value, types, activeRefs, depth);
    } finally {
      activeRefs.delete(td.ref);
    }
  }
  if (td.type === 'boolean' && td.dynamic) return coerceModelDynamicBoolean(value);
  if (td.type === 'array' && Array.isArray(value) && td.items) {
    const mapped = value.map(item => coerceNode(td.items!, item, types, new Set(), depth + 1));
    return mapped.some((c, i) => c !== value[i]) ? mapped : value;
  }
  if (td.type === 'object' && isPlainRecord(value)) {
    const extraType =
      typeof td.additionalProperties === 'object' ? td.additionalProperties : undefined;
    if (!(td.properties?.length ?? 0) && !extraType) return value;
    const byName = new Map((td.properties ?? []).map(p => [p.name, p]));
    let changed = false;
    const out: Obj = {};
    for (const [k, v] of Object.entries(value)) {
      const prop = byName.get(k) ?? extraType;
      const c = prop ? coerceNode(prop, v, types, new Set(), depth + 1) : v;
      if (c !== v) changed = true;
      out[k] = c;
    }
    return changed ? out : value;
  }
  if (td.type === 'union') {
    if (td.variants.some(v => validateCatalogValue(v, value, {types}).success)) return value;
    for (const v of td.variants) {
      const c = coerceNode(v, value, types, new Set(activeRefs), depth);
      if (c !== value && validateCatalogValue(v, c, {types}).success) return c;
    }
  }
  return value;
}

/** Coerces every `boolean` + `dynamic: true` position in `value` according to `typeDef`. */
export const coerceModelTypeDynamicBooleans = (
  typeDef: TD,
  value: unknown,
  types?: Types,
): unknown => coerceNode(typeDef, value, types, new Set(), 0);

/** Coerces every `boolean` + `dynamic: true` position in a function's resolved arguments. */
export const coerceModelDynamicBooleans = (
  def: FunctionDefinition,
  args: unknown,
  types?: Types,
): unknown => {
  const root: TD = {
    type: 'object',
    properties: def.parameters,
    additionalProperties: def.additionalParameters,
  };
  return coerceNode(root, args, types, new Set(), 0);
};
