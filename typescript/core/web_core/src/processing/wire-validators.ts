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

/** Hand-written, zero-dependency, Closure-Compiler-safe protocol wire validators. */

import {
  describeValueType,
  isPlainRecord,
  isValidRfc3339DateTime,
} from '../catalog/model/format_validators.js';
import {
  checkStrictKeys,
  pushIssue,
  pushTypeIssue,
  validateCatalogValue,
  type ValidationIssue,
  type ValidationOutcome,
} from '../catalog/model/model_validator.js';
import {normalizeVersionString} from '../common/semver.js';
import {isValidUax31Identifier} from '../common/uax31.js';

type Path = readonly (string | number)[];
type Rec = Record<string, unknown>;
type Issue = ValidationIssue;
type FieldSpec = {
  strict?: ReadonlySet<string>;
  req?: readonly string[];
  optStr?: readonly string[];
  optBool?: readonly string[];
};

const wset = (s: string) => new Set(s.split(' '));
const V10_VAL_ERR_CODES = wset('VALIDATION_FAILED UNALLOWED_PARENT UNALLOWED_CHILD');
const V09_ACTIONS = 'createSurface updateComponents updateDataModel deleteSurface'.split(' ');
const V10_ACTIONS = [...V09_ACTIONS, 'callRendererFunction', 'agentFunctionResponse'];
const K_EXT = wset('extensions');
const K_FN_RESP = wset('functionCallId value error');
const K_FN_ERR = wset('code message');
const K_SURFACE = wset('surfaceId');
const K_UPD_COMPS = wset('surfaceId components');
const K_UPD_DM = wset('surfaceId path value');
const K_V09_CREATE = wset('surfaceId catalogId theme sendDataModel');
const K_V10_CREATE = wset('surfaceId catalogId sendDataModel components dataModel metadata');
const K_CALL_FN = wset('surfaceId functionCallId callFunction');
const K_VAL_ERR = wset('code surfaceId path message');

const outcome = <T>(issues: Issue[], data: T): ValidationOutcome<T> =>
  issues.length ? {success: false, issues} : {success: true, data};

function checkFields(o: Rec, p: Path, issues: Issue[], spec: FieldSpec): void {
  if (spec.strict) checkStrictKeys(o, spec.strict, p, issues);
  for (const k of spec.req ?? [])
    if (typeof o[k] !== 'string') pushTypeIssue(issues, [...p, k], 'string', o[k]);
  for (const k of spec.optStr ?? [])
    if (o[k] !== undefined && typeof o[k] !== 'string')
      pushTypeIssue(issues, [...p, k], 'string', o[k]);
  for (const k of spec.optBool ?? [])
    if (o[k] !== undefined && typeof o[k] !== 'boolean')
      pushTypeIssue(issues, [...p, k], 'boolean', o[k]);
}

function checkV10Version(raw: Rec, issues: Issue[]): void {
  const v = raw['version'];
  if (v === '1.0') return;
  const code = v === undefined ? 'invalid_type' : 'invalid_literal';
  const received = v === undefined ? 'undefined' : describeValueType(v);
  const message = v === undefined ? 'Required' : 'Invalid literal value, expected "1.0"';
  issues.push({path: ['version'], code, expected: "'1.0'", received, message});
}

function checkMetadata(val: unknown, path: Path, issues: Issue[]): void {
  if (!isPlainRecord(val)) return pushTypeIssue(issues, path, 'object', val);
  checkStrictKeys(val, K_EXT, path, issues);
  const ext = val['extensions'];
  if (ext === undefined) return;
  if (!isPlainRecord(ext)) return pushTypeIssue(issues, [...path, 'extensions'], 'object', ext);
  for (const key of Object.keys(ext)) {
    if (!isValidUax31Identifier(key)) {
      const msg = `Invalid extension key "${key}": Keys MUST be Unicode identifiers (UAX #31).`;
      pushIssue(issues, [...path, 'extensions', key], msg);
    }
  }
}

function checkComponentsList(val: unknown, path: Path, isV10: boolean, issues: Issue[]): void {
  if (!Array.isArray(val)) return pushTypeIssue(issues, path, 'array', val);
  if (!val.length)
    return pushIssue(issues, path, 'Array must contain at least 1 element(s)', 'too_small');
  val.forEach((item, i) => {
    const p = [...path, i];
    if (!isPlainRecord(item)) return pushTypeIssue(issues, p, 'object', item);
    if (!isV10) return;
    checkFields(item, p, issues, {req: ['id', 'component']});
    if (item['component'] === 'Surface') {
      const msg =
        'Component type cannot be "Surface". "Surface" is a top-level protocol container defined in createSurface, not a child component.';
      pushIssue(issues, p, msg);
    }
  });
}

function checkV10FnCall(val: unknown, path: Path, reqCatId: boolean, issues: Issue[]): void {
  if (!isPlainRecord(val)) return pushTypeIssue(issues, path, 'object', val);
  const [hasAt, hasBare] = [val['@call'] !== undefined, val['call'] !== undefined];
  const optStr = ['@call', 'call', ...(reqCatId ? [] : ['catalogId'])];
  checkFields(val, path, issues, {optStr, req: reqCatId ? ['catalogId'] : []});
  if (!hasAt && !hasBare) pushIssue(issues, path, "Either '@call' or 'call' must be provided.");
  else if (hasAt && hasBare) pushIssue(issues, path, "Cannot specify both '@call' and 'call'.");
  if (val['args'] !== undefined && !isPlainRecord(val['args'])) {
    const msg = `Function call must pass an object for 'args', received ${describeValueType(val['args'])}`;
    pushTypeIssue(issues, [...path, 'args'], 'object', val['args'], msg);
  }
}

function checkFnResp(val: unknown, path: Path, issues: Issue[]): void {
  if (!isPlainRecord(val)) return pushTypeIssue(issues, path, 'object', val);
  checkFields(val, path, issues, {strict: K_FN_RESP, req: ['functionCallId']});
  const [hasVal, hasErr] = [Object.hasOwn(val, 'value'), Object.hasOwn(val, 'error')];
  if (hasErr) {
    const [e, ep] = [val['error'], [...path, 'error']];
    if (!isPlainRecord(e)) pushTypeIssue(issues, ep, 'object', e);
    else checkFields(e, ep, issues, {strict: K_FN_ERR, req: ['code', 'message']});
  }
  if (hasVal === hasErr)
    pushIssue(
      issues,
      path,
      'FunctionResponse must have either "value" or "error", but not both or neither.',
    );
}

function validateEnvelope(
  raw: unknown,
  knownActions: readonly string[],
  label: string,
  checkVer: (o: Rec, issues: Issue[]) => void,
  checkBody: (key: string, body: Rec, issues: Issue[]) => void,
): ValidationOutcome<Rec> {
  const issues: Issue[] = [];
  if (!isPlainRecord(raw)) {
    pushTypeIssue(issues, [], 'object', raw);
    return {success: false, issues};
  }
  checkVer(raw, issues);
  const actions = knownActions.filter(k => Object.hasOwn(raw, k));
  if (actions.length !== 1) {
    pushIssue(issues, [], `Message must contain exactly one ${label} action key.`);
    return {success: false, issues};
  }
  const key = actions[0];
  checkStrictKeys(raw, new Set(['version', key]), [], issues);
  const body = raw[key];
  if (!isPlainRecord(body)) {
    pushTypeIssue(issues, [key], 'object', body);
    return {success: false, issues};
  }
  checkBody(key, body, issues);
  return outcome(issues, raw);
}

const checkV09Ver = (o: Rec, issues: Issue[]): void => {
  const v = o['version'];
  if (v === 'v0.9' || v === 'v0.9.1') return;
  const code = v === undefined ? 'invalid_type' : 'invalid_enum_value';
  const message =
    v === undefined
      ? 'Required'
      : `Invalid enum value. Expected 'v0.9' | 'v0.9.1', received '${String(v)}'`;
  const options = ['v0.9', 'v0.9.1'];
  issues.push({
    path: ['version'],
    code,
    expected: "'v0.9' | 'v0.9.1'",
    received: String(v),
    options,
    message,
  });
};

/** Validates a v0.9 / v0.9.1 server-to-client message envelope without Zod. */
export const validateV09AgentToRendererMessage = (raw: unknown): ValidationOutcome<Rec> =>
  validateEnvelope(raw, V09_ACTIONS, 'v0.9', checkV09Ver, (key, body, issues) => {
    const p = [key];
    if (key === 'createSurface')
      checkFields(body, p, issues, {
        strict: K_V09_CREATE,
        req: ['surfaceId', 'catalogId'],
        optBool: ['sendDataModel'],
      });
    else if (key === 'updateComponents') {
      checkFields(body, p, issues, {strict: K_UPD_COMPS, req: ['surfaceId']});
      checkComponentsList(body['components'], [key, 'components'], false, issues);
    } else if (key === 'updateDataModel')
      checkFields(body, p, issues, {strict: K_UPD_DM, req: ['surfaceId'], optStr: ['path']});
    else checkFields(body, p, issues, {strict: K_SURFACE, req: ['surfaceId']});
  });

/** Validates a v1.0 agent-to-renderer message envelope without Zod. */
export const validateV10AgentToRendererMessage = (raw: unknown): ValidationOutcome<Rec> =>
  validateEnvelope(raw, V10_ACTIONS, 'v1.0', checkV10Version, (key, body, issues) => {
    const p = [key];
    if (key === 'createSurface') {
      const spec = {
        strict: K_V10_CREATE,
        req: ['surfaceId'],
        optStr: ['catalogId'],
        optBool: ['sendDataModel'],
      };
      checkFields(body, p, issues, spec);
      if (body['components'] !== undefined)
        checkComponentsList(body['components'], [key, 'components'], true, issues);
      if (body['dataModel'] !== undefined && !isPlainRecord(body['dataModel']))
        pushTypeIssue(issues, [key, 'dataModel'], 'object', body['dataModel']);
      if (body['metadata'] !== undefined)
        checkMetadata(body['metadata'], [key, 'metadata'], issues);
    } else if (key === 'updateComponents') {
      checkFields(body, p, issues, {strict: K_UPD_COMPS, req: ['surfaceId']});
      checkComponentsList(body['components'], [key, 'components'], true, issues);
    } else if (key === 'updateDataModel') {
      checkFields(body, p, issues, {strict: K_UPD_DM, req: ['surfaceId'], optStr: ['path']});
      if (!Object.hasOwn(body, 'value')) pushTypeIssue(issues, [key, 'value'], 'any', undefined);
    } else if (key === 'deleteSurface')
      checkFields(body, p, issues, {strict: K_SURFACE, req: ['surfaceId']});
    else if (key === 'callRendererFunction') {
      checkFields(body, p, issues, {
        strict: K_CALL_FN,
        req: ['functionCallId'],
        optStr: ['surfaceId'],
      });
      checkV10FnCall(body['callFunction'], [key, 'callFunction'], true, issues);
    } else if (key === 'agentFunctionResponse') checkFnResp(body, p, issues);
  });

function validateV10Single(
  raw: unknown,
  field: string,
  check: (val: unknown, issues: Issue[]) => void,
): ValidationOutcome<Rec> {
  const issues: Issue[] = [];
  if (!isPlainRecord(raw)) {
    pushTypeIssue(issues, [], 'object', raw);
    return {success: false, issues};
  }
  checkV10Version(raw, issues);
  checkStrictKeys(raw, new Set(['version', field]), [], issues);
  check(raw[field], issues);
  return outcome(issues, raw);
}

/** Validates a v1.0 `action` renderer-to-agent message without Zod. */
export const validateV10ActionMessage = (raw: unknown): ValidationOutcome<Rec> =>
  validateV10Single(raw, 'action', (a, issues) => {
    if (!isPlainRecord(a)) return pushTypeIssue(issues, ['action'], 'object', a);
    const spec = {
      req: ['name', 'surfaceId', 'sourceComponentId', 'timestamp'],
      optStr: ['userMessage'],
    };
    checkFields(a, ['action'], issues, spec);
    if (typeof a['timestamp'] === 'string' && !isValidRfc3339DateTime(a['timestamp']))
      pushIssue(issues, ['action', 'timestamp'], 'Invalid datetime', 'invalid_string');
    if (!isPlainRecord(a['context']))
      pushTypeIssue(issues, ['action', 'context'], 'object', a['context']);
    if (a['metadata'] !== undefined) checkMetadata(a['metadata'], ['action', 'metadata'], issues);
  });

/** Validates a v1.0 `error` renderer-to-agent message without Zod. */
export const validateV10ErrorMessage = (raw: unknown): ValidationOutcome<Rec> =>
  validateV10Single(raw, 'error', (err, issues) => {
    if (!isPlainRecord(err)) return pushTypeIssue(issues, ['error'], 'object', err);
    const code = err['code'];
    if (typeof code === 'string' && V10_VAL_ERR_CODES.has(code)) {
      return checkFields(err, ['error'], issues, {
        strict: K_VAL_ERR,
        req: ['surfaceId', 'path', 'message'],
      });
    }
    checkFields(err, ['error'], issues, {
      req: ['code', 'message'],
      optStr: ['surfaceId', 'functionCallId'],
    });
    if ((err['surfaceId'] !== undefined) === (err['functionCallId'] !== undefined)) {
      const msg =
        'Generic error must specify either surfaceId or functionCallId, not both or neither.';
      pushIssue(issues, ['error'], msg);
    }
  });

/** Validates a v1.0 `rendererFunctionResponse` renderer-to-agent message without Zod. */
export const validateV10RendererFunctionResponseMessage = (raw: unknown): ValidationOutcome<Rec> =>
  validateV10Single(raw, 'rendererFunctionResponse', (v, issues) =>
    checkFnResp(v, ['rendererFunctionResponse'], issues),
  );

/** Validates an inbound agent-to-renderer wire envelope for the given protocol version. */
export function validateAgentToRendererEnvelope(
  raw: unknown,
  protocolVersion: string,
): ValidationOutcome<Rec> | null {
  const n = normalizeVersionString(protocolVersion);
  if (n === '0.9' || n.startsWith('0.9.')) return validateV09AgentToRendererMessage(raw);
  return n === '1.0' ? validateV10AgentToRendererMessage(raw) : null;
}

/** Validates a component `@metadata` envelope object (`{ extensions?: Extensions }`) without Zod. */
export function validateComponentMetadata(raw: unknown): ValidationOutcome<Rec | undefined> {
  if (raw === undefined) return {success: true, data: undefined};
  const issues: Issue[] = [];
  checkMetadata(raw, [], issues);
  return outcome(issues, raw as Rec);
}

/** Validates a component `@accessibility` / legacy `accessibility` attributes object without Zod. */
export const validateAccessibilityAttributes = (
  raw: unknown,
  protocolVersion?: string,
): ValidationOutcome<Rec | undefined> =>
  raw === undefined
    ? {success: true, data: undefined}
    : (validateCatalogValue({type: 'accessibility'}, raw, {protocolVersion}) as ValidationOutcome<
        Rec | undefined
      >);
