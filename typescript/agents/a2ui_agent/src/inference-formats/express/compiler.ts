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

/**
 * @fileoverview Compilation engine for A2UI Express DSL.
 *
 * Tokenizes, lexes, and parses A2UI Express plain-text statements into an AST,
 * compiling it directly into standard A2UI wire messages.
 *
 * Ported from origin/main's Python compiler.py.
 */

import {A2uiCatalogError} from '../../errors.js';
import {
  isValidUax31Identifier,
  normalizeVersionString,
  type AgentToRendererMessage,
  type CatalogApi,
} from '../../internal/web-core.js';
import {
  CatalogSchemaHelper,
  envelopeKey,
  expectsOptionObjects,
  isActionSlot,
  type ReservedKeys,
} from '../../utils/schema-helper.js';
import {
  buildSchemaHelpers,
  catalogsDefining,
  resolveExpressVersion,
  surfaceCatalogId,
  toCatalogList,
  unknownCatalogError,
  unknownSymbolError,
} from './catalogs.js';
import {
  ExpressDuplicateParamError,
  ExpressDuplicatePropertyError,
  ExpressForbiddenDatabindingError,
  ExpressIdCollisionError,
  ExpressInvalidParamError,
  ExpressMissingRequiredPropertyError,
  ExpressParseError,
  ExpressSyntaxError,
  ExpressUndefinedRootError,
  ExpressUnknownPropertyError,
  ExpressValidationError,
} from './errors.js';
import {
  isExpressNode,
  parseExpress,
  setOwnEntry,
  type ExpressCallNode,
  type ExpressCheckNode,
  type ExpressStatement,
  type ExpressValue,
} from './visitor.js';

/**
 * Standard A2UI surface operation envelope keys matching Python's SurfaceOperation.
 */
const SurfaceOperation = {
  CREATE: 'createSurface',
  UPDATE_COMPONENTS: 'updateComponents',
  DELETE: 'deleteSurface',
  UPDATE_DATA: 'updateDataModel',
  CALL_FUNC: 'callFunction',
  SURFACE: 'surface',
} as const;

const ARRAY_INDEX_RE = /^(?:0|[1-9][0-9]*)$/;
const MAX_ARRAY_INDEX = 10000;

function stripPathPrefix(pathStr: string): string {
  if (pathStr.startsWith('$/')) {
    return pathStr.slice(2);
  }
  if (pathStr.startsWith('$')) {
    return pathStr.slice(1);
  }
  return pathStr;
}

function toJsonPointer(pathStr: string): string {
  return '/' + stripPathPrefix(pathStr);
}

function parseArrayIndex(segment: string, pathStr: string): number {
  if (!ARRAY_INDEX_RE.test(segment)) {
    throw new ExpressValidationError(
      `Cannot use non-numeric segment '${segment}' on an array in path '${pathStr}'.`,
    );
  }
  const idx = parseInt(segment, 10);
  if (idx > MAX_ARRAY_INDEX) {
    throw new ExpressValidationError(
      `Cannot set path '${pathStr}': array index '${segment}' exceeds maximum supported index (${MAX_ARRAY_INDEX}).`,
    );
  }
  return idx;
}

function stepPathContainer(
  current: Record<string, unknown> | unknown[],
  segment: string,
  nextSegment: string,
  pathStr: string,
): Record<string, unknown> | unknown[] {
  const isNextIndex = ARRAY_INDEX_RE.test(nextSegment);
  if (!Array.isArray(current)) {
    const existing = current[segment];
    if (existing === undefined || existing === null) {
      const created: Record<string, unknown> | unknown[] = isNextIndex ? [] : {};
      current[segment] = created;
      return created;
    }
    if (typeof existing === 'object') {
      return existing as Record<string, unknown> | unknown[];
    }
    throw new ExpressValidationError(
      `Cannot set path '${pathStr}': segment '${segment}' is a primitive value.`,
    );
  }
  const idx = parseArrayIndex(segment, pathStr);
  while (current.length <= idx) {
    current.push(null);
  }
  const existing = current[idx];
  if (existing === undefined || existing === null) {
    const created: Record<string, unknown> | unknown[] = isNextIndex ? [] : {};
    current[idx] = created;
    return created;
  }
  if (typeof existing === 'object') {
    return existing as Record<string, unknown> | unknown[];
  }
  throw new ExpressValidationError(
    `Cannot set path '${pathStr}': segment '${segment}' is a primitive value.`,
  );
}

/** Keyword arguments accepted by the reserved `Event(...)` signature. */
const EVENT_KEYWORDS: readonly string[] = ['userMessage', 'context'];

/**
 * The catalog schema declared at a value's position, with the helper that owns it.
 */
interface ValueSlot {
  readonly schema: unknown;
  readonly helper: CatalogSchemaHelper;
}

/**
 * Descends a value slot into the items of an array.
 *
 * @return The item slot, or undefined when the schema is unknown at that position.
 */
function itemSlot(slot: ValueSlot | undefined): ValueSlot | undefined {
  const schema = slot?.schema ? slot.helper.resolveItemSchema(slot.schema) : undefined;
  return schema && slot ? {schema, helper: slot.helper} : undefined;
}

/**
 * Descends a value slot into a property of an object, whatever the property is named.
 *
 * @return The property's slot, or undefined when the schema is unknown at that position.
 */
function propertySlot(slot: ValueSlot | undefined, name: string): ValueSlot | undefined {
  const schema = slot?.schema ? slot.helper.resolvePropertySchema(slot.schema, name) : undefined;
  return schema && slot ? {schema, helper: slot.helper} : undefined;
}

/**
 * Populates a nested dictionary or list path from an Express data path.
 *
 * @param d The target dictionary to mutate.
 * @param pathStr The data path string (e.g. "$/user/name" or "$/items/0/state").
 * @param val The value to set at the specified path.
 */
export function setNestedPath(d: Record<string, unknown>, pathStr: string, val: unknown): void {
  const cleanPath = stripPathPrefix(pathStr);
  if (!cleanPath) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      throw new ExpressValidationError(
        `Cannot set root data model '${pathStr}' to a non-map value.`,
      );
    }
    for (const k of Object.keys(d)) {
      delete d[k];
    }
    Object.assign(d, val as Record<string, unknown>);
    return;
  }

  const keys = cleanPath.split('/');
  let current: Record<string, unknown> | unknown[] = d;
  for (let i = 0; i < keys.length - 1; i++) {
    current = stepPathContainer(current, keys[i], keys[i + 1], pathStr);
  }
  const lastKey = keys[keys.length - 1];
  if (!Array.isArray(current)) {
    current[lastKey] = val;
    return;
  }
  const idx = parseArrayIndex(lastKey, pathStr);
  while (current.length <= idx) {
    current.push(null);
  }
  current[idx] = val;
}

/**
 * Checks if a parsed AST value represents a validation check expression (compiler.py:154-160).
 */
export function isCheckExpression(val: unknown): boolean {
  if (isExpressNode(val, 'check')) {
    return true;
  }
  if (Array.isArray(val) && val.length > 0) {
    return val.every(isCheckExpression);
  }
  return false;
}

/**
 * Parses numeric major.minor.patch components from a version string.
 */
/**
 * Checks whether an AST value is a `$path`, directly or through variables.
 *
 * A map literal is data even when its compiled value looks like a data binding, so it is not a
 * path.
 */
function resolvesToPath(node: unknown, rawSymbols: Record<string, unknown>): boolean {
  const seen = new Set<string>();
  let current = node;
  while (isExpressNode(current, 'variable')) {
    if (seen.has(current.name) || !Object.hasOwn(rawSymbols, current.name)) {
      return false;
    }
    seen.add(current.name);
    current = rawSymbols[current.name];
  }
  return isExpressNode(current, 'path');
}

function parseVersionNumbers(v: string): number[] {
  const norm = normalizeVersionString(v);
  if (!norm) {
    return [0, 0, 0];
  }
  const core = norm.split('-')[0].split('+')[0];
  return core.split('.').map(n => parseInt(n, 10) || 0);
}

/**
 * Checks if a given version string is at least the target minimum version.
 */
function isAtLeastVersion(version: string, minVersion: string): boolean {
  const vNums = parseVersionNumbers(version);
  const minNums = parseVersionNumbers(minVersion);
  const len = Math.max(vNums.length, minNums.length);
  for (let i = 0; i < len; i++) {
    const a = vNums[i] ?? 0;
    const b = minNums[i] ?? 0;
    if (a !== b) {
      return a > b;
    }
  }
  return true;
}

/**
 * Formats an error for wrapping in another error's message. Syntax errors carry their
 * line number, which their own message leaves out.
 */
export function formatErrorMessage(e: unknown): string {
  if (e instanceof ExpressSyntaxError) {
    return `${e.message} (line ${e.line})`;
  }
  if (e instanceof Error) {
    return e.message;
  }
  return String(e);
}

/**
 * Formats a value for an error message: strings as they are, anything else as JSON.
 */
function formatValue(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/**
 * Names a parsed value for an error message in the terms the model wrote it in, rather than
 * as the AST's JSON.
 */
function describeExpressValue(val: unknown): string {
  if (isExpressNode(val, 'call')) return `a call to ${val.name}(...)`;
  if (isExpressNode(val, 'check')) return `a check (?${val.name})`;
  if (isExpressNode(val, 'variable')) return `the variable ${val.name}`;
  if (isExpressNode(val, 'path')) return `the data binding $${val.path}`;
  if (isExpressNode(val, 'map')) return 'a map literal';
  if (isExpressNode(val, 'skipped')) return "'_'";
  if (Array.isArray(val)) return 'a list';
  if (val === null) return 'null';
  return `the ${typeof val} ${JSON.stringify(val)}`;
}

/**
 * Casts raw compiler message envelopes to AgentToRendererMessage.
 * Python reproduces several behaviours that do not strictly match the standard TS message type
 * (such as standalone function calls emitting top-level functionCallId and callFunction).
 * Per spec Wave 2a line 37: "cast deliberately in ONE small helper with a comment citing this spec".
 */
function asAgentToRendererMessage(msg: Record<string, unknown>): AgentToRendererMessage {
  return msg as unknown as AgentToRendererMessage;
}

function classifySchemaRef(ref: unknown): 'Child' | 'ChildList' | 'Action' | undefined {
  if (typeof ref !== 'string') {
    return undefined;
  }
  if (ref.includes('ChildList')) {
    return 'ChildList';
  }
  if (ref.includes('Child') || ref.includes('ComponentId')) {
    return 'Child';
  }
  if (ref.includes('Action')) {
    return 'Action';
  }
  return undefined;
}

function crawlPropertyType(
  schema: unknown,
  helper?: CatalogSchemaHelper,
  visited: Set<unknown> = new Set(),
): 'Child' | 'ChildList' | 'Action' | undefined {
  if (!schema || typeof schema !== 'object' || visited.has(schema)) {
    return undefined;
  }
  visited.add(schema);
  const s = helper?.dereferenceLocalSchema(schema) ?? (schema as Record<string, unknown>);
  const direct = classifySchemaRef(s.$ref);
  if (direct) {
    return direct;
  }
  for (const k of ['oneOf', 'anyOf', 'allOf'] as const) {
    const subList = s[k];
    if (!Array.isArray(subList)) {
      continue;
    }
    for (const sub of subList) {
      const res = crawlPropertyType(sub, helper, visited);
      if (res) {
        return res;
      }
    }
  }
  return undefined;
}

function resolvePropertyType(
  compHelper: CatalogSchemaHelper,
  propName: string,
  propSchema: Record<string, unknown> | undefined,
): 'Child' | 'ChildList' | 'Action' | undefined {
  const fromSchema = crawlPropertyType(propSchema, compHelper);
  if (fromSchema) {
    return fromSchema;
  }
  if (!compHelper.commonTypesLoaded) {
    if (propName === 'child') {
      return 'Child';
    }
    if (propName === 'children') {
      return 'ChildList';
    }
  }
  return undefined;
}

const OPEN_SENTINEL_RE = /<a2ui(?:\s[^>]*)?>/iy;
const CLOSE_SENTINEL_RE = /<\/a2ui\s*>/iy;

function matchSentinelAt(
  dslText: string,
  pos: number,
): {kind: 'open' | 'close'; end: number} | undefined {
  if (dslText[pos] !== '<') {
    return undefined;
  }
  OPEN_SENTINEL_RE.lastIndex = pos;
  const openMatch = OPEN_SENTINEL_RE.exec(dslText);
  if (openMatch) {
    return {kind: 'open', end: OPEN_SENTINEL_RE.lastIndex};
  }
  CLOSE_SENTINEL_RE.lastIndex = pos;
  const closeMatch = CLOSE_SENTINEL_RE.exec(dslText);
  if (closeMatch) {
    return {kind: 'close', end: CLOSE_SENTINEL_RE.lastIndex};
  }
  return undefined;
}

function advanceCommentInSentinelScan(dslText: string, pos: number): number | undefined {
  const n = dslText.length;
  if (dslText.startsWith('//', pos) || dslText[pos] === '#' || dslText.startsWith('--', pos)) {
    const nl = dslText.indexOf('\n', pos);
    const end = nl < 0 ? n : nl;
    let j = pos + (dslText[pos] === '#' ? 1 : 2);
    while (j < end) {
      if (dslText[j] === '<' && matchSentinelAt(dslText, j)?.kind === 'close') {
        return j;
      }
      j += 1;
    }
    return end;
  }
  if (dslText.startsWith('/*', pos)) {
    const end = dslText.indexOf('*/', pos + 2);
    return end < 0 ? n : end + 2;
  }
  return undefined;
}

function advanceStringInSentinelScan(dslText: string, pos: number): number | undefined {
  const n = dslText.length;
  let isRaw = false;
  let qPos = pos;
  if (
    (dslText[pos] === 'r' || dslText[pos] === 'R') &&
    pos + 1 < n &&
    dslText[pos + 1] === '"' &&
    (pos === 0 || !/[a-zA-Z0-9_]/.test(dslText[pos - 1]))
  ) {
    isRaw = true;
    qPos = pos + 1;
  } else if (dslText[pos] !== '"') {
    return undefined;
  }
  const triple = dslText.startsWith('"""', qPos);
  let i = qPos + (triple ? 3 : 1);
  while (i < n) {
    if (!isRaw && dslText[i] === '\\') {
      i += 2;
      continue;
    }
    if (triple && dslText.startsWith('"""', i)) {
      return i + 3;
    }
    if (!triple && dslText[i] === '"') {
      return i + 1;
    }
    i += 1;
  }
  return n;
}

function stripSentinelTags(dslText: string): string {
  let hasOpenSentinel = false;
  let scanPos = 0;
  const n = dslText.length;
  while (scanPos < n) {
    const strEnd = advanceStringInSentinelScan(dslText, scanPos);
    if (strEnd !== undefined) {
      scanPos = strEnd;
      continue;
    }
    const cmtEnd = advanceCommentInSentinelScan(dslText, scanPos);
    if (cmtEnd !== undefined) {
      scanPos = cmtEnd;
      continue;
    }
    const m = matchSentinelAt(dslText, scanPos);
    if (m?.kind === 'open') {
      hasOpenSentinel = true;
      break;
    }
    scanPos += 1;
  }

  const out: string[] = [];
  let insideA2ui = !hasOpenSentinel;
  let i = 0;
  let segStart = insideA2ui ? 0 : -1;
  while (i < n) {
    const strEnd = advanceStringInSentinelScan(dslText, i);
    if (strEnd !== undefined) {
      i = strEnd;
      continue;
    }
    const cmtEnd = advanceCommentInSentinelScan(dslText, i);
    if (cmtEnd !== undefined) {
      i = cmtEnd;
      continue;
    }
    const m = matchSentinelAt(dslText, i);
    if (m) {
      if (m.kind === 'open') {
        if (insideA2ui && segStart >= 0) {
          out.push(dslText.slice(segStart, i));
        }
        insideA2ui = true;
        segStart = m.end;
      } else {
        if (insideA2ui && segStart >= 0) {
          out.push(dslText.slice(segStart, i));
        }
        insideA2ui = false;
        segStart = -1;
      }
      i = m.end;
      continue;
    }
    i += 1;
  }
  if (insideA2ui && segStart >= 0 && segStart < n) {
    out.push(dslText.slice(segStart));
  }
  return out.join('');
}

const CONTINUATION_OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '.',
  ',',
  ':',
]);

function isValidPrefixBoundary(dslText: string, prefixLen: number): boolean {
  if (prefixLen <= 0 || prefixLen >= dslText.length) {
    return true;
  }
  const rest = dslText.slice(prefixLen).trimStart();
  if (!rest) {
    return true;
  }
  if (rest.startsWith('//') || rest.startsWith('/*') || rest.startsWith('--')) {
    return true;
  }
  return !CONTINUATION_OPERATORS.has(rest[0]);
}

/**
 * Raised during streaming when an expression references an undefined value variable.
 */
export class PendingVariableError extends Error {
  constructor(readonly varName: string) {
    super(`Pending variable '${varName}'.`);
    this.name = 'PendingVariableError';
  }
}

/**
 * Holds mutable state for a single compiler execution pass (compiler.py:166-173).
 */
class CompileContext {
  extraComponents: Record<string, unknown>[] = [];
  generatedIds: Set<string> = new Set();
  inlineCounter = 0;
  callCounter = 0;
  /** Compiled data bindings of the component being compiled, by property name. */
  activeBoundPaths: Map<string, Record<string, unknown>> = new Map();
  /** The variables whose values are being compiled, to catch a variable whose value refers back to it. */
  readonly resolving: Set<string> = new Set();
  /** Variable names referenced while compiling a single node or data path. */
  readonly referencedVars: Set<string> = new Set();
  readonly keys: ReservedKeys;
  /** The protocol version being compiled to. */
  readonly version: string;
  readonly allowPending: boolean;

  constructor(keys: ReservedKeys, version: string, allowPending = false) {
    this.keys = keys;
    this.version = version;
    this.allowPending = allowPending;
  }
}

/**
 * Holds symbols and data path assignments for a target surface scope (compiler.py:175-183).
 */
class SurfaceScope {
  readonly surfaceId: string;
  readonly hasSurfaceDirective: boolean;
  readonly sendDataModel?: boolean;
  readonly update: boolean;
  readonly rawExtensions?: ExpressValue;
  readonly rawSymbols: Record<string, unknown> = {};
  readonly dataPathAssignments: Record<string, unknown> = {};

  constructor(
    surfaceId: string,
    sendDataModel?: boolean,
    update = false,
    hasSurfaceDirective = false,
    rawExtensions?: ExpressValue,
  ) {
    this.surfaceId = surfaceId;
    this.sendDataModel = sendDataModel;
    this.update = update;
    this.hasSurfaceDirective = hasSurfaceDirective;
    this.rawExtensions = rawExtensions;
  }
}

type CompilationUnit =
  | {kind: 'scope'; scope: SurfaceScope}
  | {kind: 'delete'; surfaceId: string}
  | {kind: 'call'; stmt: ExpressCallNode; scope: SurfaceScope | null};

interface CachedComponentEntry {
  ast: unknown;
  comps: Record<string, unknown>[];
  deps: Map<string, [unknown, string | undefined]>;
  startInline: number;
  inlineDelta: number;
  generatedIds: string[];
}

interface CachedDataEntry {
  ast: unknown;
  val: unknown;
  deps: Map<string, [unknown, string | undefined]>;
}

interface ScopeStreamState {
  surfaceId: string;
  surfaceCreated: boolean;
  emittedComponents: Map<string, string>;
  emittedDataPaths: Map<string, string>;
  varIds: Map<string, string>;
  compiledCache: Map<string, CachedComponentEntry>;
  dataCache: Map<string, CachedDataEntry>;
}

/**
 * Options for initializing an `ExpressScopeSession`.
 */
export interface ExpressScopeSessionOptions {
  surfaceId?: string;
  version?: string;
}

/**
 * Tracks incremental statement compilation across chunks of an `<a2ui>` block.
 */
export class ExpressScopeSession {
  readonly compiler: ExpressCompiler;
  readonly surfaceId: string;
  readonly version: string;
  hasEmitted = false;
  supersededComponents: Array<[string, string]> = [];
  private scopeStates = new Map<number, ScopeStreamState>();
  private emittedUnits = new Set<number>();
  private cachedPrefix = '';
  private cachedStatements: ExpressStatement[] = [];

  constructor(compiler: ExpressCompiler, options: ExpressScopeSessionOptions = {}) {
    this.compiler = compiler;
    this.surfaceId = options.surfaceId ?? 'default_surface';
    this.version = options.version
      ? resolveExpressVersion(compiler.catalogs, options.version)
      : compiler.version;
  }

  /**
   * Captures a copy of the session's emitted state so a speculative step can roll back.
   */
  snapshot(): {
    hasEmitted: boolean;
    supersededComponents: Array<[string, string]>;
    scopeStates: Map<number, ScopeStreamState>;
    emittedUnits: Set<number>;
    cachedPrefix: string;
    cachedStatements: ExpressStatement[];
  } {
    const scopeStates = new Map<number, ScopeStreamState>();
    for (const [k, st] of this.scopeStates.entries()) {
      scopeStates.set(k, {
        surfaceId: st.surfaceId,
        surfaceCreated: st.surfaceCreated,
        emittedComponents: new Map(st.emittedComponents),
        emittedDataPaths: new Map(st.emittedDataPaths),
        varIds: new Map(st.varIds),
        compiledCache: new Map(st.compiledCache),
        dataCache: new Map(st.dataCache),
      });
    }
    return {
      hasEmitted: this.hasEmitted,
      supersededComponents: [...this.supersededComponents],
      scopeStates,
      emittedUnits: new Set(this.emittedUnits),
      cachedPrefix: this.cachedPrefix,
      cachedStatements: [...this.cachedStatements],
    };
  }

  /**
   * Restores a snapshot captured by `snapshot()`.
   */
  restore(saved: ReturnType<ExpressScopeSession['snapshot']>): void {
    this.hasEmitted = saved.hasEmitted;
    this.supersededComponents = saved.supersededComponents;
    this.scopeStates = saved.scopeStates;
    this.emittedUnits = saved.emittedUnits;
    this.cachedPrefix = saved.cachedPrefix;
    this.cachedStatements = saved.cachedStatements;
  }

  /**
   * Compiles any newly ready statements from `dslText` into delta messages.
   */
  compileStep(
    dslText: string,
    options: {isFinal: boolean; existingSurfaces: ReadonlySet<string>; cachePrefix?: boolean},
  ): AgentToRendererMessage[] {
    this.supersededComponents = [];
    const vNums = parseVersionNumbers(this.version);
    const targetMajorMinor: [number, number] = [vNums[0] ?? 0, vNums[1] ?? 0];
    if (this.compiler.catalogs.length > 1 && targetMajorMinor[0] < 1) {
      throw new A2uiCatalogError(
        `Several catalogs need A2UI v1.0 or later, where components and function calls carry their own catalogId, but got '${this.version}'.`,
      );
    }
    const defaultKeys: ReservedKeys =
      targetMajorMinor[0] >= 1 ? {path: '@path', call: '@call'} : {path: 'path', call: 'call'};
    const ctx = new CompileContext(defaultKeys, this.version, !options.isFinal);
    const statements = this.parseIncrementalStatements(
      dslText,
      options.isFinal,
      options.cachePrefix ?? true,
    );
    const units = this.compiler.buildUnits(statements, this.surfaceId, targetMajorMinor);
    if (units.length === 0) {
      if (options.isFinal) {
        throw new ExpressUndefinedRootError('root');
      }
      return [];
    }

    const activeSurfaces = new Set(options.existingSurfaces);
    const resultMessages: AgentToRendererMessage[] = [];
    for (let idx = 0; idx < units.length; idx++) {
      resultMessages.push(
        ...this.compileUnit(
          idx,
          units[idx],
          ctx,
          targetMajorMinor,
          options.isFinal,
          activeSurfaces,
        ),
      );
    }
    return resultMessages;
  }

  private parseIncrementalStatements(
    dslText: string,
    _isFinal: boolean,
    cachePrefix: boolean,
  ): ExpressStatement[] {
    if (
      this.cachedPrefix &&
      dslText.startsWith(this.cachedPrefix) &&
      isValidPrefixBoundary(dslText, this.cachedPrefix.length)
    ) {
      const tail = dslText.slice(this.cachedPrefix.length);
      const tailStatements = tail.trim() ? this.compiler.parseStatements(tail, true, false) : [];
      const statements = [...this.cachedStatements, ...tailStatements];
      if (cachePrefix) {
        this.cachedPrefix = dslText;
        this.cachedStatements = statements;
      }
      return statements;
    }
    const statements = this.compiler.parseStatements(dslText, true, false);
    if (cachePrefix) {
      this.cachedPrefix = dslText;
      this.cachedStatements = statements;
    }
    return statements;
  }

  private compileUnit(
    idx: number,
    unit: CompilationUnit,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isFinal: boolean,
    activeSurfaces: Set<string>,
  ): AgentToRendererMessage[] {
    if (unit.kind === 'delete') {
      activeSurfaces.delete(unit.surfaceId);
      if (this.emittedUnits.has(idx)) {
        return [];
      }
      this.emittedUnits.add(idx);
      this.hasEmitted = true;
      return [
        asAgentToRendererMessage({
          version: this.version,
          [SurfaceOperation.DELETE]: {surfaceId: unit.surfaceId},
        }),
      ];
    }
    if (unit.kind === 'call') {
      return this.compileCallUnit(idx, unit.stmt, unit.scope, ctx, targetMajorMinor);
    }
    let state = this.scopeStates.get(idx);
    if (!state) {
      state = {
        surfaceId: unit.scope.surfaceId,
        surfaceCreated: false,
        emittedComponents: new Map(),
        emittedDataPaths: new Map(),
        varIds: new Map(),
        compiledCache: new Map(),
        dataCache: new Map(),
      };
      this.scopeStates.set(idx, state);
    } else {
      state.surfaceId = unit.scope.surfaceId;
    }
    const surfaceExists = activeSurfaces.has(unit.scope.surfaceId);
    const messages = this.compileScopeDelta(
      unit.scope,
      state,
      ctx,
      targetMajorMinor,
      isFinal,
      surfaceExists,
    );
    if (surfaceExists || state.surfaceCreated) {
      activeSurfaces.add(unit.scope.surfaceId);
    }
    return messages;
  }

  private compileCallUnit(
    idx: number,
    stmt: ExpressCallNode,
    scope: SurfaceScope | null,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): AgentToRendererMessage[] {
    if (this.emittedUnits.has(idx)) {
      return [];
    }
    try {
      const msg = this.compiler.compileStandaloneCall(
        stmt,
        scope,
        ctx,
        this.version,
        targetMajorMinor,
      );
      this.emittedUnits.add(idx);
      this.hasEmitted = true;
      return [msg];
    } catch (e) {
      if (e instanceof PendingVariableError) {
        return [];
      }
      throw e;
    }
  }

  private compileScopeDelta(
    scope: SurfaceScope,
    state: ScopeStreamState,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isFinal: boolean,
    surfaceExists: boolean,
  ): AgentToRendererMessage[] {
    const compIds = this.compiler.collectComponentIds(scope, targetMajorMinor);
    const {compiled: compiledComponents, hasPending} = this.collectReadyComponents(
      scope,
      state,
      compIds,
      ctx,
      targetMajorMinor,
    );
    const compiledData = this.collectReadyData(scope, state, compIds, ctx, targetMajorMinor);
    const hasRoot = compiledComponents.some(c => c.id === 'root');
    const needsCreate =
      !scope.update &&
      !state.surfaceCreated &&
      (!surfaceExists || hasRoot || scope.rawExtensions !== undefined);
    if (needsCreate) {
      return this.compileInitialCreate(
        scope,
        state,
        compiledComponents,
        compiledData,
        isFinal,
        compIds,
        ctx,
        targetMajorMinor,
      );
    }
    return this.compileIncrementalUpdates(
      scope,
      state,
      compiledComponents,
      compiledData,
      isFinal,
      hasPending,
      surfaceExists,
    );
  }

  private compileInitialCreate(
    scope: SurfaceScope,
    state: ScopeStreamState,
    compiledComponents: Record<string, unknown>[],
    compiledData: Map<string, unknown>,
    isFinal: boolean,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): AgentToRendererMessage[] {
    const hasRoot = compiledComponents.some(c => c.id === 'root');
    if (!hasRoot) {
      if (!isFinal) {
        return [];
      }
      if (scope.rawExtensions !== undefined) {
        throw new ExpressValidationError(
          'surface() extensions require a surface-creating scope with a root component.',
        );
      }
      if (compiledComponents.length > 0 || compiledData.size > 0) {
        return this.compileIncrementalUpdates(
          scope,
          state,
          compiledComponents,
          compiledData,
          true,
          false,
          false,
        );
      }
      throw new ExpressUndefinedRootError('root');
    }
    let metadata: Record<string, unknown> | undefined;
    try {
      metadata = this.compiler.compileSurfaceMetadata(scope, compIds, ctx, targetMajorMinor);
    } catch (e) {
      // Defer creation until the variables the extensions reference arrive.
      if (e instanceof PendingVariableError && !isFinal) {
        return [];
      }
      throw e;
    }
    const dataModel: Record<string, unknown> = {};
    for (const [pathName, val] of compiledData.entries()) {
      setNestedPath(dataModel, pathName, val);
      state.emittedDataPaths.set(pathName, JSON.stringify(val));
    }
    for (const comp of compiledComponents) {
      state.emittedComponents.set(String(comp.id), JSON.stringify(comp));
    }
    state.surfaceCreated = true;
    this.hasEmitted = true;
    return this.compiler.buildCreateMessages(
      scope,
      compiledComponents,
      dataModel,
      this.version,
      metadata,
    );
  }

  private compileIncrementalUpdates(
    scope: SurfaceScope,
    state: ScopeStreamState,
    compiledComponents: Record<string, unknown>[],
    compiledData: Map<string, unknown>,
    isFinal: boolean,
    hasPending: boolean,
    surfaceExists = false,
  ): AgentToRendererMessage[] {
    const deltaComponents = compiledComponents.filter(
      c => state.emittedComponents.get(String(c.id)) !== JSON.stringify(c),
    );
    for (const comp of deltaComponents) {
      state.emittedComponents.set(String(comp.id), JSON.stringify(comp));
    }
    const dataUpdates = this.buildDataUpdates(scope, state, compiledData);
    if (
      isFinal &&
      state.emittedComponents.size === 0 &&
      state.emittedDataPaths.size === 0 &&
      !hasPending
    ) {
      throw new ExpressUndefinedRootError('root');
    }

    const messages: AgentToRendererMessage[] = [];
    if (deltaComponents.length > 0) {
      if (!isFinal && !scope.hasSurfaceDirective && !state.surfaceCreated && !surfaceExists) {
        throw new ExpressUndefinedRootError('root');
      }
      messages.push(
        asAgentToRendererMessage({
          version: this.version,
          [SurfaceOperation.UPDATE_COMPONENTS]: {
            surfaceId: scope.surfaceId,
            components: deltaComponents,
          },
        }),
      );
    }
    messages.push(...dataUpdates);
    if (messages.length > 0) {
      this.hasEmitted = true;
    }
    return messages;
  }

  private earlierScopeComponent(
    currentState: ScopeStreamState,
    surfaceId: string,
    compId: string,
  ): Record<string, unknown> | undefined {
    let foundJson: string | undefined;
    for (const st of this.scopeStates.values()) {
      if (st === currentState) {
        break;
      }
      if (st.surfaceId === surfaceId && st.emittedComponents.has(compId)) {
        foundJson = st.emittedComponents.get(compId);
      }
    }
    return foundJson !== undefined ? (JSON.parse(foundJson) as Record<string, unknown>) : undefined;
  }

  private collectReadyComponents(
    scope: SurfaceScope,
    state: ScopeStreamState,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): {compiled: Record<string, unknown>[]; hasPending: boolean} {
    ctx.generatedIds.clear();
    const topLevelIds = new Set(compIds.values());
    const compiled: Record<string, unknown>[] = [];
    const extras: Record<string, unknown>[] = [];
    const superseded: string[] = [];
    let hasPending = false;
    for (const [varName, ast] of Object.entries(scope.rawSymbols)) {
      const cached = state.compiledCache.get(varName);
      if (cached && cached.ast === ast) {
        let depsUnchanged = true;
        for (const [dep, [depAst, depId]] of cached.deps.entries()) {
          if (scope.rawSymbols[dep] !== depAst || compIds.get(dep) !== depId) {
            depsUnchanged = false;
            break;
          }
        }
        if (
          depsUnchanged &&
          (cached.inlineDelta === 0 || cached.startInline === ctx.inlineCounter) &&
          cached.generatedIds.every(
            gid =>
              !ctx.generatedIds.has(gid) &&
              !topLevelIds.has(gid) &&
              !Object.hasOwn(scope.rawSymbols, gid),
          )
        ) {
          ctx.inlineCounter += cached.inlineDelta;
          for (const gid of cached.generatedIds) {
            ctx.generatedIds.add(gid);
          }
          if (cached.comps.length > 0) {
            const compDict = cached.comps[0];
            const compId = String(compDict.id);
            const prevId = state.varIds.get(varName);
            if (prevId !== undefined && prevId !== compId) {
              superseded.push(prevId);
            }
            state.varIds.set(varName, compId);
            compiled.push(compDict);
            extras.push(...cached.comps.slice(1));
          }
          continue;
        }
      }
      const prevInlineCounter = ctx.inlineCounter;
      const prevGeneratedIds = new Set(ctx.generatedIds);
      ctx.referencedVars.clear();
      try {
        const compDict = this.compiler.compileAstNodeForSession(
          varName,
          ast,
          scope.rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
        );
        const deps = new Map<string, [unknown, string | undefined]>();
        for (const dep of ctx.referencedVars) {
          deps.set(dep, [scope.rawSymbols[dep], compIds.get(dep)]);
        }
        const newGeneratedIds = [...ctx.generatedIds].filter(gid => !prevGeneratedIds.has(gid));
        const inlineDelta = ctx.inlineCounter - prevInlineCounter;
        if (compDict) {
          const compId = String(compDict.id);
          const prevId = state.varIds.get(varName);
          if (prevId !== undefined && prevId !== compId) {
            superseded.push(prevId);
          }
          state.varIds.set(varName, compId);
          const nodeExtras = [...ctx.extraComponents];
          ctx.extraComponents = [];
          state.compiledCache.set(varName, {
            ast,
            comps: [compDict, ...nodeExtras],
            deps,
            startInline: prevInlineCounter,
            inlineDelta,
            generatedIds: newGeneratedIds,
          });
          compiled.push(compDict);
          extras.push(...nodeExtras);
        } else {
          state.compiledCache.set(varName, {
            ast,
            comps: [],
            deps,
            startInline: prevInlineCounter,
            inlineDelta,
            generatedIds: newGeneratedIds,
          });
        }
      } catch (e) {
        if (e instanceof PendingVariableError) {
          ctx.extraComponents = [];
          ctx.inlineCounter = prevInlineCounter;
          ctx.generatedIds = prevGeneratedIds;
          hasPending = true;
          continue;
        }
        throw e;
      }
    }
    compiled.push(...extras);
    if (superseded.length > 0) {
      const activeIds = new Set(compiled.map(c => String(c.id)));
      for (const oldId of superseded) {
        if (!activeIds.has(oldId)) {
          state.emittedComponents.delete(oldId);
          const earlierComp = this.earlierScopeComponent(state, scope.surfaceId, oldId);
          if (earlierComp !== undefined) {
            compiled.push(earlierComp);
          } else {
            this.supersededComponents.push([scope.surfaceId, oldId]);
          }
        }
      }
    }
    return {compiled, hasPending};
  }

  private collectReadyData(
    scope: SurfaceScope,
    state: ScopeStreamState,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): Map<string, unknown> {
    const compiled = new Map<string, unknown>();
    for (const [pathName, astVal] of Object.entries(scope.dataPathAssignments)) {
      const cached = state.dataCache.get(pathName);
      if (cached && cached.ast === astVal) {
        let depsUnchanged = true;
        for (const [dep, [depAst, depId]] of cached.deps.entries()) {
          if (scope.rawSymbols[dep] !== depAst || compIds.get(dep) !== depId) {
            depsUnchanged = false;
            break;
          }
        }
        if (depsUnchanged) {
          compiled.set(pathName, cached.val);
          continue;
        }
      }
      ctx.referencedVars.clear();
      try {
        const val = this.compiler.compileDataValue(scope, astVal, compIds, ctx, targetMajorMinor);
        const deps = new Map<string, [unknown, string | undefined]>();
        for (const dep of ctx.referencedVars) {
          deps.set(dep, [scope.rawSymbols[dep], compIds.get(dep)]);
        }
        state.dataCache.set(pathName, {ast: astVal, val, deps});
        compiled.set(pathName, val);
      } catch (e) {
        if (e instanceof PendingVariableError) {
          continue;
        }
        throw e;
      }
    }
    return compiled;
  }

  private buildDataUpdates(
    scope: SurfaceScope,
    state: ScopeStreamState,
    compiledData: Map<string, unknown>,
  ): AgentToRendererMessage[] {
    const updates: AgentToRendererMessage[] = [];
    for (const [pathName, val] of compiledData.entries()) {
      const serialized = JSON.stringify(val);
      if (state.emittedDataPaths.get(pathName) === serialized) {
        continue;
      }
      const pointer = toJsonPointer(pathName);
      if (pointer === '/' && (!val || typeof val !== 'object' || Array.isArray(val))) {
        throw new ExpressValidationError(
          "Cannot assign a non-map value to the root data path '$/'.",
        );
      }
      state.emittedDataPaths.set(pathName, serialized);
      updates.push(
        asAgentToRendererMessage({
          version: this.version,
          [SurfaceOperation.UPDATE_DATA]: {
            surfaceId: scope.surfaceId,
            path: pointer,
            value: val,
          },
        }),
      );
    }
    return updates;
  }
}

/**
 * Compilation pipeline for A2UI Express.
 *
 * Resolves positional parameters dynamically, flattens variable references into
 * an adjacency list component tree, and constructs valid A2UI JSON payloads.
 */
export class ExpressCompiler {
  readonly helpers: Map<string, CatalogSchemaHelper>;
  readonly catalogs: CatalogApi[];
  readonly version: string;

  /**
   * @param catalogs The active catalog, or several.
   * @param version The protocol version to emit. Defaults to the catalogs' version.
   */
  constructor(catalogs: CatalogApi | CatalogApi[], version?: string) {
    this.catalogs = toCatalogList(catalogs);
    this.version = resolveExpressVersion(this.catalogs, version);
    this.helpers = buildSchemaHelpers(this.catalogs, this.version);
  }

  /** Helpers for the system functions of versions that `compile` overrides, by version. */
  private readonly systemFunctionHelpers = new Map<string, CatalogSchemaHelper>();

  /**
   * Checks whether a call names a component rather than a function across active catalogs.
   */
  private definesComponent(name: string, explicitCatalogId: unknown): boolean {
    if (typeof explicitCatalogId === 'string' && this.helpers.has(explicitCatalogId)) {
      return this.helpers.get(explicitCatalogId)!.components.has(name);
    }
    return catalogsDefining(this.helpers, 'component', name).length > 0;
  }

  /**
   * Checks whether a call names a function across active catalogs or in the named catalog.
   *
   * A name starting with `@` is always a function call: no component can have one, and a
   * call to a system function, which no catalog defines, is checked when it is compiled.
   */
  private definesFunction(name: string, explicitCatalogId: unknown): boolean {
    if (name.startsWith('@')) {
      return true;
    }
    if (explicitCatalogId !== undefined) {
      return (
        typeof explicitCatalogId === 'string' &&
        (this.helpers.get(explicitCatalogId)?.functions.has(name) ?? false)
      );
    }
    return catalogsDefining(this.helpers, 'function', name).length > 0;
  }

  /**
   * Resolves a component or function symbol against the active catalogs.
   */
  private resolveSymbol(
    kind: 'component' | 'function',
    name: string,
    explicitCatalogId: unknown,
    targetMajorMinor: [number, number],
  ): {helper: CatalogSchemaHelper; catalogId?: string} {
    const label = kind === 'component' ? 'Component' : 'Function';
    if (explicitCatalogId !== undefined) {
      if (targetMajorMinor[0] < 1) {
        throw new ExpressValidationError(
          'catalogId on a component or function call is only supported in A2UI v1.0 or later.',
        );
      }
      if (typeof explicitCatalogId !== 'string' || !explicitCatalogId) {
        throw new ExpressValidationError(
          `catalogId on ${kind} '${name}' must be a non-empty string.`,
        );
      }
      const helper = this.helpers.get(explicitCatalogId);
      if (!helper) {
        throw unknownCatalogError(`${label} '${name}'`, explicitCatalogId, this.catalogs);
      }
      const defs = kind === 'component' ? helper.components : helper.functions;
      if (!defs.has(name)) {
        throw unknownSymbolError(kind, name, explicitCatalogId, this.helpers);
      }
      return {helper, catalogId: explicitCatalogId};
    }

    const matches = catalogsDefining(this.helpers, kind, name);
    if (matches.length > 1) {
      const ids = matches.map(c => `'${c}'`).join(', ');
      throw new ExpressValidationError(
        `${label} '${name}' is defined in several catalogs: ${ids}. Name the catalog to use with a catalogId argument.`,
      );
    }
    if (matches.length === 0) {
      throw unknownSymbolError(kind, name, undefined, this.helpers);
    }
    const cid = matches[0];
    return {
      helper: this.helpers.get(cid)!,
      catalogId: this.catalogs.length > 1 ? cid : undefined,
    };
  }

  /**
   * Parses and validates a `surface(...)` statement.
   */
  private parseSurfaceCall(
    callVal: ExpressCallNode,
    targetMajorMinor: [number, number],
  ): {
    surfaceId: string;
    catalogId: string;
    sendDataModel?: boolean;
    update: boolean;
    rawExtensions?: ExpressValue;
  } {
    const args = callVal.args;
    const kwargs = callVal.kwargs;

    if (args.length === 0) {
      throw new ExpressValidationError(
        'surface() requires at least 1 argument: surface("surface_id").',
      );
    }
    if (args.length > 2) {
      throw new ExpressValidationError(
        'surface() takes at most 2 positional arguments: surface(id) or surface(id, catalogId).',
      );
    }
    const surfaceId = args[0];
    if (typeof surfaceId !== 'string') {
      throw new ExpressValidationError('The first argument to surface() must be a string literal.');
    }

    let catalogId = '';
    if (args.length === 2) {
      if ('catalogId' in kwargs) {
        throw new ExpressValidationError(
          'Duplicate catalogId in surface(): specified both positionally and as a keyword argument.',
        );
      }
      if (typeof args[1] !== 'string') {
        throw new ExpressValidationError(
          'The second argument to surface() must be a catalog ID string.',
        );
      }
      catalogId = args[1];
    }

    let sendDataModel: boolean | undefined;
    let update = false;
    let rawExtensions: ExpressValue | undefined;

    for (const [k, val] of Object.entries(kwargs)) {
      if (k === 'catalogId') {
        if (typeof val !== 'string') {
          throw new ExpressValidationError('The catalogId argument to surface() must be a string.');
        }
        catalogId = val;
      } else if (k === 'sendDataModel') {
        if (typeof val !== 'boolean') {
          throw new ExpressValidationError(
            'The sendDataModel argument to surface() must be a boolean.',
          );
        }
        sendDataModel = val;
      } else if (k === 'update') {
        if (typeof val !== 'boolean') {
          throw new ExpressValidationError('The update argument to surface() must be a boolean.');
        }
        update = val;
      } else if (k === 'extensions') {
        if (targetMajorMinor[0] < 1) {
          throw new ExpressValidationError(
            'extensions on surface() is only supported in A2UI v1.0 or later.',
          );
        }
        rawExtensions = val;
      } else {
        throw new ExpressValidationError(`Unknown keyword argument '${k}' in surface().`);
      }
    }

    if (update && rawExtensions !== undefined) {
      throw new ExpressValidationError('surface() with update=true does not accept extensions.');
    }

    if (catalogId) {
      if (this.catalogs.length > 1) {
        throw new ExpressValidationError(
          `surface() names catalog '${catalogId}', but a surface names no catalog when several catalogs are active. Component and function names resolve across the active catalogs, or take catalogId="..." when shared.`,
        );
      }
      if (catalogId !== this.catalogs[0].id) {
        throw unknownCatalogError(`Surface '${surfaceId}'`, catalogId, this.catalogs);
      }
    }

    return {surfaceId, catalogId, sendDataModel, update, rawExtensions};
  }

  private resolveAstVar(
    node: unknown,
    rawSymbols: Record<string, unknown>,
    ctx: CompileContext,
    seen: Set<string>,
  ): unknown {
    let cur = node;
    while (isExpressNode(cur, 'variable')) {
      const refName = cur.name;
      ctx.referencedVars.add(refName);
      if (seen.has(refName)) {
        throw new ExpressValidationError(
          `Variable '${refName}' refers to itself through its own value.`,
        );
      }
      if (!Object.hasOwn(rawSymbols, refName)) {
        if (ctx.allowPending) {
          throw new PendingVariableError(refName);
        }
        throw new ExpressValidationError(`Undefined variable '${refName}'.`);
      }
      seen.add(refName);
      cur = rawSymbols[refName];
    }
    return cur;
  }

  private checkExtensionsAst(
    node: unknown,
    rawSymbols: Record<string, unknown>,
    ctx: CompileContext,
    subject: string,
    seen: Set<string>,
  ): void {
    const resolved = this.resolveAstVar(node, rawSymbols, ctx, new Set(seen));
    if (isExpressNode(resolved, 'map')) {
      for (const v of Object.values(resolved.entries)) {
        this.checkExtensionsAst(v, rawSymbols, ctx, subject, seen);
      }
    } else if (Array.isArray(resolved)) {
      for (const item of resolved) {
        this.checkExtensionsAst(item, rawSymbols, ctx, subject, seen);
      }
    } else if (isExpressNode(resolved, 'call')) {
      const catId = resolved.kwargs.catalogId;
      if (this.definesComponent(resolved.name, catId)) {
        throw new ExpressValidationError(
          `extensions on ${subject} cannot contain component '${resolved.name}'.`,
        );
      }
      if (
        catId === undefined &&
        (resolved.name === 'Event' ||
          resolved.name === '_template' ||
          resolved.name === 'surface' ||
          resolved.name === 'deleteSurface')
      ) {
        throw new ExpressValidationError(
          `extensions on ${subject} cannot contain '${resolved.name}()'.`,
        );
      }
      for (const arg of resolved.args) {
        this.checkExtensionsAst(arg, rawSymbols, ctx, subject, seen);
      }
      for (const kwVal of Object.values(resolved.kwargs)) {
        this.checkExtensionsAst(kwVal, rawSymbols, ctx, subject, seen);
      }
    }
  }

  /**
   * Compiles an `accessibility=` keyword argument: a `label` and a `description`.
   */
  private compileAccessibilityMap(
    rawA11y: ExpressValue,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    subject: string,
  ): Record<string, unknown> {
    const compiled = this._compileValue(rawA11y, rawSymbols, compIds, ctx, targetMajorMinor, false);
    if (!compiled || typeof compiled !== 'object' || Array.isArray(compiled)) {
      throw new ExpressValidationError(`accessibility on ${subject} must be a map.`);
    }
    const record = compiled as Record<string, unknown>;
    // The fields of AccessibilityAttributes: v1.0 adds live and hidden.
    const fields =
      targetMajorMinor[0] >= 1
        ? ['label', 'description', 'live', 'hidden']
        : ['label', 'description'];
    const unknown = Object.keys(record)
      .filter(key => !fields.includes(key))
      .sort();
    if (unknown.length > 0) {
      const named = `${fields.slice(0, -1).join(', ')} and ${fields[fields.length - 1]}`;
      throw new ExpressValidationError(
        `accessibility on ${subject} takes only ${named} in A2UI ${targetMajorMinor.join('.')}, got: ${unknown.join(', ')}.`,
      );
    }
    return record;
  }

  /**
   * Compiles and validates an `extensions=` keyword argument into a UAX #31-keyed map.
   */
  private compileExtensionsMap(
    rawExt: ExpressValue,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    subject: string,
  ): Record<string, unknown> {
    const top = this.resolveAstVar(rawExt, rawSymbols, ctx, new Set());
    if (!isExpressNode(top, 'map')) {
      throw new ExpressValidationError(`extensions on ${subject} must be a map.`);
    }
    this.checkExtensionsAst(top, rawSymbols, ctx, subject, new Set());
    const compiled = this._compileValue(rawExt, rawSymbols, compIds, ctx, targetMajorMinor, false);
    if (!compiled || typeof compiled !== 'object' || Array.isArray(compiled)) {
      throw new ExpressValidationError(`extensions on ${subject} must be a map.`);
    }
    const record = compiled as Record<string, unknown>;
    for (const extKey of Object.keys(record)) {
      if (!isValidUax31Identifier(extKey)) {
        throw new ExpressValidationError(
          `Extension key '${extKey}' on ${subject} is not a valid UAX 31 identifier.`,
        );
      }
    }
    return record;
  }

  /**
   * Strips sentinel tags and parses the DSL body into statements.
   */
  parseStatements(dslText: string, isFinal: boolean, stripSentinels = true): ExpressStatement[] {
    const dslBody = stripSentinels ? stripSentinelTags(dslText) : dslText;
    try {
      const parsed = parseExpress(dslBody);
      if (isFinal && parsed.errors.length > 0) {
        const [line, col, msg, isLexer] = parsed.errors[0];
        throw new ExpressSyntaxError(
          `Syntax error at line ${line}:${col}: ${msg}`,
          line,
          col,
          isLexer,
        );
      }
      return parsed.statements;
    } catch (e: unknown) {
      if (!isFinal) {
        return [];
      }
      if (e instanceof ExpressSyntaxError && e.isLexer) {
        throw e;
      }
      const innerMsg = formatErrorMessage(e);
      const parseErr = new ExpressParseError(`Failed to parse expression: ${innerMsg}`);
      (parseErr as unknown as {cause?: unknown}).cause = e;
      throw parseErr;
    }
  }

  /**
   * Groups parsed AST statements into surface scopes, deletes, and standalone calls.
   */
  buildUnits(
    statements: ExpressStatement[],
    surfaceId: string,
    targetMajorMinor: [number, number],
  ): CompilationUnit[] {
    const units: CompilationUnit[] = [];
    let currentScope: SurfaceScope | null = null;

    for (const stmt of statements) {
      const [stmtType, ...stmtArgs] = stmt;
      if (stmtType === 'EXPR') {
        currentScope = this.appendExprUnit(stmtArgs[0], currentScope, units, targetMajorMinor);
      } else if (stmtType === 'ASSIGN') {
        const [varName, parsedVal] = stmtArgs as [string, ExpressValue];
        if (currentScope === null) {
          currentScope = new SurfaceScope(surfaceId);
          units.push({kind: 'scope', scope: currentScope});
        }
        this.assignToScope(currentScope, varName, parsedVal);
      }
    }
    return units;
  }

  private appendExprUnit(
    parsedVal: unknown,
    currentScope: SurfaceScope | null,
    units: CompilationUnit[],
    targetMajorMinor: [number, number],
  ): SurfaceScope | null {
    if (!isExpressNode(parsedVal, 'call')) {
      return currentScope;
    }
    if (parsedVal.name === 'surface') {
      const parsed = this.parseSurfaceCall(parsedVal, targetMajorMinor);
      const nextScope = new SurfaceScope(
        parsed.surfaceId,
        parsed.sendDataModel,
        parsed.update,
        true,
        parsed.rawExtensions,
      );
      units.push({kind: 'scope', scope: nextScope});
      return nextScope;
    }
    if (parsedVal.name === 'deleteSurface') {
      units.push({kind: 'delete', surfaceId: this.parseDeleteSurfaceId(parsedVal)});
      return currentScope;
    }
    units.push({kind: 'call', stmt: parsedVal, scope: currentScope});
    return currentScope;
  }

  private assignToScope(scope: SurfaceScope, varName: string, parsedVal: ExpressValue): void {
    if (varName.startsWith('$')) {
      delete scope.dataPathAssignments[varName];
      scope.dataPathAssignments[varName] = parsedVal;
    } else {
      setOwnEntry(scope.rawSymbols, varName, parsedVal);
    }
  }

  private parseDeleteSurfaceId(parsedVal: ExpressCallNode): string {
    const args = parsedVal.args;
    const kwargs = parsedVal.kwargs;
    if (args.length > 0 && typeof args[0] === 'string') {
      return args[0];
    }
    if (typeof kwargs.surfaceId === 'string') {
      return kwargs.surfaceId;
    }
    throw new ExpressValidationError('deleteSurface() requires the id of the surface to delete.');
  }

  /**
   * Compiles a standalone function call into a `callRendererFunction` message.
   */
  compileStandaloneCall(
    stmt: ExpressCallNode,
    scope: SurfaceScope | null,
    ctx: CompileContext,
    targetVersion: string,
    targetMajorMinor: [number, number],
  ): AgentToRendererMessage {
    if (targetMajorMinor[0] === 0 && targetMajorMinor[1] <= 9) {
      throw new ExpressValidationError('Standalone function calls are not supported in A2UI v0.9');
    }
    ctx.callCounter += 1;
    const rawSyms = scope ? scope.rawSymbols : {};
    const [compiledVal, explicitCallId] = this.compileFunctionCall(
      stmt,
      rawSyms,
      new Map(),
      ctx,
      targetMajorMinor,
      false,
      true,
    );
    const callFunction: Record<string, unknown> = {
      catalogId: (compiledVal.catalogId as string | undefined) ?? this.catalogs[0].id,
      ...compiledVal,
    };
    return asAgentToRendererMessage({
      version: targetVersion,
      callRendererFunction: {
        functionCallId: explicitCallId ?? `call_${ctx.callCounter}`,
        callFunction,
      },
    });
  }

  /**
   * Collects the resolved component ID for every component variable in `scope`.
   */
  collectComponentIds(
    scope: SurfaceScope,
    targetMajorMinor: [number, number],
  ): Map<string, string> {
    const compIds = new Map<string, string>();
    const seenIds = new Set<string>();
    for (const [varName, ast] of Object.entries(scope.rawSymbols)) {
      if (!isExpressNode(ast, 'call')) {
        continue;
      }
      const compName = ast.name;
      const explicitId = ast.kwargs.id;
      if (explicitId !== undefined) {
        if (typeof explicitId !== 'string' || explicitId.length === 0) {
          throw new ExpressValidationError(
            `id on component '${compName}' must be a non-empty string.`,
          );
        }
        if (targetMajorMinor[0] >= 1 && !isValidUax31Identifier(explicitId)) {
          throw new ExpressValidationError(
            `Component id '${explicitId}' on '${compName}' is not a valid UAX 31 identifier.`,
          );
        }
      }
      if (this.definesComponent(compName, ast.kwargs.catalogId)) {
        const resolvedId = (explicitId as string | undefined) ?? varName;
        if (seenIds.has(resolvedId)) {
          throw new ExpressIdCollisionError(resolvedId);
        }
        seenIds.add(resolvedId);
        compIds.set(varName, resolvedId);
      }
    }
    return compIds;
  }

  /**
   * Compiles the `surface(extensions=...)` argument of `scope` into
   * `createSurface.metadata`, or returns undefined when none was given.
   */
  compileSurfaceMetadata(
    scope: SurfaceScope,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): Record<string, unknown> | undefined {
    if (scope.rawExtensions === undefined) {
      return undefined;
    }
    const extensions = this.compileExtensionsMap(
      scope.rawExtensions,
      scope.rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      `surface '${scope.surfaceId}'`,
    );
    return {extensions};
  }

  /**
   * Builds the `createSurface` message(s) for a surface creation scope.
   */
  buildCreateMessages(
    scope: SurfaceScope,
    compiledComponents: Record<string, unknown>[],
    dataModel: Record<string, unknown>,
    targetVersion: string,
    metadata?: Record<string, unknown>,
  ): AgentToRendererMessage[] {
    const scopeSurfId = scope.surfaceId;
    const catalogId = surfaceCatalogId(this.catalogs);
    const createPayload: Record<string, unknown> = {
      surfaceId: scopeSurfId,
    };
    if (catalogId !== undefined) {
      createPayload.catalogId = catalogId;
    }
    if (scope.sendDataModel !== undefined) {
      createPayload.sendDataModel = scope.sendDataModel;
    }

    if (isAtLeastVersion(targetVersion, 'v1.0')) {
      createPayload.components = compiledComponents;
      if (Object.keys(dataModel).length > 0) {
        createPayload.dataModel = dataModel;
      }
      if (metadata !== undefined) {
        createPayload.metadata = metadata;
      }
      return [
        asAgentToRendererMessage({
          version: targetVersion,
          [SurfaceOperation.CREATE]: createPayload,
        }),
      ];
    }

    const resultMessages: AgentToRendererMessage[] = [
      asAgentToRendererMessage({
        version: targetVersion,
        [SurfaceOperation.CREATE]: createPayload,
      }),
      asAgentToRendererMessage({
        version: targetVersion,
        [SurfaceOperation.UPDATE_COMPONENTS]: {
          surfaceId: scopeSurfId,
          components: compiledComponents,
        },
      }),
    ];
    if (Object.keys(dataModel).length > 0) {
      resultMessages.push(
        asAgentToRendererMessage({
          version: targetVersion,
          [SurfaceOperation.UPDATE_DATA]: {
            surfaceId: scopeSurfId,
            path: '/',
            value: dataModel,
          },
        }),
      );
    }
    return resultMessages;
  }

  /**
   * Compiles a single variable's AST node for an incremental `ExpressScopeSession`.
   */
  compileAstNodeForSession(
    varName: string,
    ast: unknown,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): Record<string, unknown> | null {
    return this._compileAstNode(varName, ast, rawSymbols, compIds, ctx, targetMajorMinor);
  }

  /**
   * Compiles a data path value for an incremental `ExpressScopeSession`.
   */
  compileDataValue(
    scope: SurfaceScope,
    astVal: unknown,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): unknown {
    return this._compileValue(astVal, scope.rawSymbols, compIds, ctx, targetMajorMinor, false);
  }

  /**
   * Compiles plain A2UI Express DSL into standard A2UI wire messages.
   *
   * @param dslText The source A2UI Express DSL text block.
   * @param surfaceId The unique identifier for the compiled surface.
   * @param isFinal Whether this is the final compilation pass.
   * @param version Target version override ("v0.9", "v0.9.1", or "v1.0").
   * @return A list of standard A2UI wire JSON message dicts.
   */
  compile(
    dslText: string,
    surfaceId = 'default_surface',
    isFinal = true,
    version?: string,
  ): AgentToRendererMessage[] {
    const targetVersion = version ? resolveExpressVersion(this.catalogs, version) : this.version;
    const vNums = parseVersionNumbers(targetVersion);
    const targetMajorMinor: [number, number] = [vNums[0] ?? 0, vNums[1] ?? 0];
    if (this.catalogs.length > 1 && targetMajorMinor[0] < 1) {
      throw new A2uiCatalogError(
        `Several catalogs need A2UI v1.0 or later, where components and function calls carry their own catalogId, but got '${targetVersion}'.`,
      );
    }

    const defaultKeys: ReservedKeys =
      targetMajorMinor[0] >= 1 ? {path: '@path', call: '@call'} : {path: 'path', call: 'call'};
    const ctx = new CompileContext(defaultKeys, targetVersion);
    const statements = this.parseStatements(dslText, isFinal);
    const units = this.buildUnits(statements, surfaceId, targetMajorMinor);
    if (units.length === 0) {
      throw new ExpressUndefinedRootError('root');
    }

    const resultMessages: AgentToRendererMessage[] = [];
    for (const unit of units) {
      if (unit.kind === 'delete') {
        resultMessages.push(
          asAgentToRendererMessage({
            version: targetVersion,
            [SurfaceOperation.DELETE]: {surfaceId: unit.surfaceId},
          }),
        );
      } else if (unit.kind === 'call') {
        resultMessages.push(
          this.compileStandaloneCall(unit.stmt, unit.scope, ctx, targetVersion, targetMajorMinor),
        );
      } else {
        resultMessages.push(...this.compileScope(unit.scope, ctx, targetVersion, targetMajorMinor));
      }
    }

    return resultMessages;
  }

  /**
   * Compiles a single surface scope into createSurface, updateComponents, and/or updateDataModel messages.
   */
  private compileScope(
    scope: SurfaceScope,
    ctx: CompileContext,
    targetVersion: string,
    targetMajorMinor: [number, number],
  ): AgentToRendererMessage[] {
    ctx.generatedIds.clear();
    const compIds = this.collectComponentIds(scope, targetMajorMinor);

    const compiledComponents: Record<string, unknown>[] = [];
    for (const [varName, ast] of Object.entries(scope.rawSymbols)) {
      const compDict = this._compileAstNode(
        varName,
        ast,
        scope.rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
      );
      if (compDict) {
        compiledComponents.push(compDict);
      }
    }

    compiledComponents.push(...ctx.extraComponents);
    ctx.extraComponents = [];

    const hasRootComponent = compiledComponents.some(c => c.id === 'root');

    if (scope.update || !hasRootComponent) {
      if (scope.rawExtensions !== undefined) {
        throw new ExpressValidationError(
          'surface() extensions require a surface-creating scope with a root component.',
        );
      }
      return this.compileUpdateScope(
        scope,
        compiledComponents,
        compIds,
        ctx,
        targetVersion,
        targetMajorMinor,
      );
    }

    const dataModel: Record<string, unknown> = {};
    for (const [pathName, astVal] of Object.entries(scope.dataPathAssignments)) {
      const compiledVal = this._compileValue(
        astVal,
        scope.rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        false,
      );
      setNestedPath(dataModel, pathName, compiledVal);
    }

    const metadata = this.compileSurfaceMetadata(scope, compIds, ctx, targetMajorMinor);
    return this.buildCreateMessages(scope, compiledComponents, dataModel, targetVersion, metadata);
  }

  private compileUpdateScope(
    scope: SurfaceScope,
    compiledComponents: Record<string, unknown>[],
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetVersion: string,
    targetMajorMinor: [number, number],
  ): AgentToRendererMessage[] {
    const dataUpdates: AgentToRendererMessage[] = [];
    for (const [pathName, astVal] of Object.entries(scope.dataPathAssignments)) {
      const pointer = toJsonPointer(pathName);
      const compiledVal = this._compileValue(
        astVal,
        scope.rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        false,
      );
      if (
        pointer === '/' &&
        (!compiledVal || typeof compiledVal !== 'object' || Array.isArray(compiledVal))
      ) {
        throw new ExpressValidationError(
          "Cannot assign a non-map value to the root data path '$/'.",
        );
      }
      dataUpdates.push(
        asAgentToRendererMessage({
          version: targetVersion,
          [SurfaceOperation.UPDATE_DATA]: {
            surfaceId: scope.surfaceId,
            path: pointer,
            value: compiledVal,
          },
        }),
      );
    }
    if (compiledComponents.length === 0) {
      if (dataUpdates.length > 0) {
        return dataUpdates;
      }
      throw new ExpressUndefinedRootError('root');
    }
    return [
      asAgentToRendererMessage({
        version: targetVersion,
        [SurfaceOperation.UPDATE_COMPONENTS]: {
          surfaceId: scope.surfaceId,
          components: compiledComponents,
        },
      }),
      ...dataUpdates,
    ];
  }

  /**
   * Compiles a single variable's AST node into standard component format (compiler.py:471-643).
   *
   * @param varName The variable identifier (which becomes component ID unless `id=` is set).
   * @param ast The parsed expression AST node.
   * @param rawSymbols Parsed global variable symbol table.
   * @param compIds Mapping from variable names to resolved component IDs.
   * @param ctx Active compiler execution context.
   * @param targetMajorMinor Target major and minor protocol version numbers.
   * @return The compiled component JSON dictionary, or null if not a component.
   */
  private _compileAstNode(
    varName: string,
    ast: unknown,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): Record<string, unknown> | null {
    if (!isExpressNode(ast, 'call')) {
      return null;
    }

    if (ast.name.startsWith('@')) {
      // A variable holding a system function call is inlined wherever it is named, but the
      // call is checked here so that one nothing names is rejected too.
      this.systemFunctionHelper(ast.name, ast.kwargs, ctx.version);
      return null;
    }

    const compName = ast.name;
    const args = ast.args;
    const rawKwargs = {...ast.kwargs};

    const explicitCatalogId = rawKwargs.catalogId;
    delete rawKwargs.catalogId;

    const explicitId = rawKwargs.id;
    delete rawKwargs.id;

    if (explicitId !== undefined) {
      if (typeof explicitId !== 'string' || explicitId.length === 0) {
        throw new ExpressValidationError(
          `id on component '${compName}' must be a non-empty string.`,
        );
      }
      if (targetMajorMinor[0] >= 1 && !isValidUax31Identifier(explicitId)) {
        throw new ExpressValidationError(
          `Component id '${explicitId}' on '${compName}' is not a valid UAX 31 identifier.`,
        );
      }
    }

    if (
      !this.definesComponent(compName, explicitCatalogId) &&
      ((explicitCatalogId === undefined &&
        (compName === 'Event' ||
          compName === '_template' ||
          compName === 'surface' ||
          compName === 'deleteSurface')) ||
        this.definesFunction(compName, explicitCatalogId))
    ) {
      return null;
    }

    const {helper: compHelper, catalogId: resolvedCatalogId} = this.resolveSymbol(
      'component',
      compName,
      explicitCatalogId,
      targetMajorMinor,
    );

    const compId = (explicitId as string | undefined) ?? compIds.get(varName) ?? varName;
    const properties = compHelper.getComponentProperties(compName);
    const rawExtensions = !properties.includes('extensions') ? rawKwargs.extensions : undefined;
    if (!properties.includes('extensions')) {
      delete rawKwargs.extensions;
    }
    // The accessibility mixin is an envelope key, not a listed property:
    // `accessibility=` sets it on any component, unless the component
    // declares its own `accessibility` property.
    const rawAccessibility = !properties.includes('accessibility')
      ? rawKwargs.accessibility
      : undefined;
    if (!properties.includes('accessibility')) {
      delete rawKwargs.accessibility;
    }
    const atLeastV10 = targetMajorMinor[0] >= 1;
    const compDict: Record<string, unknown> = {
      id: compId,
      component: compName,
    };
    if (resolvedCatalogId !== undefined) {
      compDict[envelopeKey('catalogId', atLeastV10)] = resolvedCatalogId;
    }
    if (rawExtensions !== undefined) {
      if (!atLeastV10) {
        throw new ExpressValidationError(
          `extensions on component '${compName}' is only supported in A2UI v1.0 or later.`,
        );
      }
      const compiledExt = this.compileExtensionsMap(
        rawExtensions,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        `component '${compName}'`,
      );
      compDict[envelopeKey('metadata', atLeastV10)] = {extensions: compiledExt};
    }
    if (rawAccessibility !== undefined) {
      compDict[envelopeKey('accessibility', atLeastV10)] = this.compileAccessibilityMap(
        rawAccessibility as ExpressValue,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        `component '${compName}'`,
      );
    }

    // Sanctioned departure §5.2 item 4: check-rule property
    const checkPropName = compHelper.getCheckRuleProperty(compName);
    const customEnvelope = compHelper.getCustomEnvelopeProperties(compName);
    const nonCheckProperties =
      checkPropName && !customEnvelope.has(checkPropName)
        ? properties.filter(p => p !== checkPropName)
        : properties;

    const rawChecks: ExpressCheckNode[] = [];
    const propArgPairs: Array<[string, unknown]> = [];
    let propIdx = 0;

    const posArgs: ExpressValue[] = [];
    for (const arg of args) {
      if (isCheckExpression(arg)) {
        if (Array.isArray(arg)) {
          rawChecks.push(...(arg as ExpressCheckNode[]));
        } else {
          rawChecks.push(arg as ExpressCheckNode);
        }
        continue;
      }
      posArgs.push(arg);
    }

    const requiredProps = compHelper.getComponentRequired(compName);
    for (let argIdx = 0; argIdx < posArgs.length; argIdx++) {
      const arg = posArgs[argIdx];
      if (propIdx >= nonCheckProperties.length) {
        throw new ExpressValidationError(
          `${compName} takes at most ${nonCheckProperties.length} positional arguments (${nonCheckProperties.join(', ')}), but component '${compId}' passes ${posArgs.length}.`,
        );
      }
      if (
        typeof arg === 'number' &&
        !compHelper.acceptsNumber(
          compHelper.getPropertySchema(compName, nonCheckProperties[propIdx]),
        )
      ) {
        let moved = false;
        if (argIdx === posArgs.length - 1) {
          const numericLater: number[] = [];
          for (let laterIdx = propIdx + 1; laterIdx < nonCheckProperties.length; laterIdx++) {
            const laterProp = nonCheckProperties[laterIdx];
            if (
              !(laterProp in rawKwargs) &&
              compHelper.acceptsNumber(compHelper.getPropertySchema(compName, laterProp))
            ) {
              numericLater.push(laterIdx);
            }
          }
          if (numericLater.length === 1) {
            const targetIdx = numericLater[0];
            let allOptionalEnums = true;
            for (let idx = propIdx; idx < targetIdx; idx++) {
              const skippedProp = nonCheckProperties[idx];
              if (
                requiredProps.includes(skippedProp) ||
                !compHelper.getPropertyEnum(compName, skippedProp)?.length
              ) {
                allOptionalEnums = false;
                break;
              }
            }
            if (allOptionalEnums) {
              propIdx = targetIdx;
              moved = true;
            }
          }
        }
        if (
          !moved &&
          !requiredProps.includes(nonCheckProperties[propIdx]) &&
          compHelper.commonTypesLoaded
        ) {
          throw new ExpressValidationError(
            `Positional argument ${argIdx + 1} for component '${compName}' is a number, which is not valid for optional property '${nonCheckProperties[propIdx]}'.`,
          );
        }
      }
      propArgPairs.push([nonCheckProperties[propIdx], arg]);
      propIdx += 1;
    }

    for (const [k, v] of Object.entries(rawKwargs)) {
      if (isCheckExpression(v)) {
        if (Array.isArray(v)) {
          rawChecks.push(...(v as ExpressCheckNode[]));
        } else {
          rawChecks.push(v as ExpressCheckNode);
        }
        continue;
      }
      propArgPairs.push([k, v]);
    }

    const seenProperties = new Set<string>();
    const boundPaths = new Map<string, Record<string, unknown>>();

    for (const [propName, arg] of propArgPairs) {
      if (!properties.includes(propName)) {
        throw new ExpressUnknownPropertyError(compName, propName, properties);
      }
      if (seenProperties.has(propName)) {
        throw new ExpressDuplicatePropertyError(compName, propName);
      }
      seenProperties.add(propName);

      if (isExpressNode(arg, 'skipped')) {
        compDict[propName] = null;
        continue;
      }

      const propSchema = compHelper.getPropertySchema(compName, propName);
      const propType = resolvePropertyType(compHelper, propName, propSchema);
      // Sanctioned departure §5.2 item 1: action slot via isActionSlot
      const isAction = isActionSlot(propSchema, compHelper);

      let mappedVal = this._compileValue(
        arg,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
        {
          parentId: compId,
          property: propName,
        },
        propType === 'Child',
        propType === 'ChildList' && Array.isArray(arg),
        {schema: propSchema, helper: compHelper},
      );

      // Sanctioned departure §5.2 item 5: forbidden-binding check walking schema positionally.
      if (propSchema) {
        this._checkDataBindings(compName, propName, arg, propSchema, compHelper, rawSymbols);
      }

      // Sanctioned departure §5.2 item 2: option-object coercion
      if (propSchema && Array.isArray(mappedVal) && expectsOptionObjects(propSchema, compHelper)) {
        mappedVal = mappedVal.map(opt =>
          typeof opt === 'string' ? {label: opt, value: opt} : opt,
        );
      }

      // Enum validation (compiler.py:557-565)
      const enumVals = compHelper.getPropertyEnum(compName, propName);
      if (
        enumVals &&
        !(mappedVal && typeof mappedVal === 'object') &&
        !enumVals.includes(mappedVal as string)
      ) {
        const pyListStr = `[${enumVals.map(e => `'${e}'`).join(', ')}]`;
        throw new ExpressValidationError(
          `Value '${mappedVal}' is not a valid enum choice for property '${propName}' of component '${compName}'. Allowed values are: ${pyListStr}`,
        );
      }

      compDict[propName] = mappedVal;

      // Sanctioned departure §5.2 item 3: record the bound path of every property whose value
      // is a `$path`, directly or through variables. A map literal shaped like a data binding
      // is data, so it binds no check.
      if (resolvesToPath(arg, rawSymbols)) {
        boundPaths.set(propName, mappedVal as Record<string, unknown>);
      }
    }

    for (const reqProp of requiredProps) {
      if (
        reqProp === 'id' ||
        reqProp === 'component' ||
        (reqProp === 'checks' && !customEnvelope.has('checks')) ||
        reqProp === '@checks'
      ) {
        continue;
      }
      if (!seenProperties.has(reqProp)) {
        throw new ExpressMissingRequiredPropertyError(compName, reqProp);
      }
    }

    // Set active bound paths for nested check compile resolution (item 3)
    ctx.activeBoundPaths = boundPaths;

    // Second pass: compile checks with implicit path injection (compiler.py:578-640)
    if (rawChecks.length > 0) {
      // Sanctioned departure §5.2 item 4: reject checks if component has no check-rule property
      if (!checkPropName) {
        throw new ExpressValidationError(
          `Component '${compName}' does not accept checks.`,
          'Remove the check expressions, or use a component whose schema declares a list of CheckRule.',
        );
      }

      const compiledChecks: Record<string, unknown>[] = [];
      for (const rc of rawChecks) {
        if (isExpressNode(rc, 'check')) {
          compiledChecks.push(
            this.compileCheckCall(rc, rawSymbols, compIds, ctx, targetMajorMinor, false),
          );
        }
      }

      if (compiledChecks.length > 0) {
        const wireCheckKey =
          checkPropName === 'checks' ? envelopeKey('checks', atLeastV10) : checkPropName;
        compDict[wireCheckKey] = compiledChecks;
      }
    }

    ctx.activeBoundPaths = new Map();

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(compDict)) {
      if (v !== null && v !== undefined) {
        result[k] = v;
      }
    }
    return result;
  }

  /**
   * Compiles a `?check(...)` expression into a condition and failure message.
   */
  private compileCheckCall(
    rc: ExpressCheckNode,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction = false,
  ): {condition: Record<string, unknown>; message: string} {
    const checkName = rc.name;
    const rawArgs = rc.args;
    const remainingArgs: ExpressValue[] = [];
    let checkCatalogId: unknown = undefined;

    for (const arg of rawArgs) {
      if (isExpressNode(arg, 'map') && Object.hasOwn(arg.entries, 'catalogId')) {
        const otherKeys = Object.keys(arg.entries).filter(k => k !== 'catalogId');
        if (otherKeys.length > 0) {
          throw new ExpressValidationError(
            `Unsupported key(s) in check options for '?${checkName}': ${otherKeys.join(', ')}. Only 'catalogId' is allowed.`,
          );
        }
        if (checkCatalogId !== undefined && checkCatalogId !== arg.entries.catalogId) {
          throw new ExpressValidationError(
            `Check '?${checkName}' specifies conflicting catalogId values.`,
          );
        }
        checkCatalogId = arg.entries.catalogId;
        continue;
      }
      remainingArgs.push(arg);
    }

    const {helper: checkHelper} = this.resolveSymbol(
      'function',
      checkName,
      checkCatalogId,
      targetMajorMinor,
    );

    const checkProps = checkHelper.getFunctionProperties(checkName);
    let messageVal = `${checkName.charAt(0).toUpperCase() + checkName.slice(1)} check failed`;

    const callArgs: ExpressValue[] = [];
    let isValueInjected = false;

    // Sanctioned departure §5.2 item 3: implicit first argument injection
    if (checkProps.length > 0) {
      const first = checkProps[0];
      const firstIsPath = remainingArgs.length > 0 && isExpressNode(remainingArgs[0], 'path');

      if (!firstIsPath) {
        const bound = ctx.activeBoundPaths.get(first);
        if (bound) {
          const rawPath = String(bound[ctx.keys.path] ?? '');
          callArgs.push({kind: 'path', path: rawPath});
          isValueInjected = true;
        }
      }
    }

    const startPropIdx = isValueInjected ? 1 : 0;
    for (let cIdx = 0; cIdx < remainingArgs.length; cIdx++) {
      const cArg = remainingArgs[cIdx];
      const propTargetIdx = cIdx + startPropIdx;
      if (propTargetIdx < checkProps.length) {
        const propName = checkProps[propTargetIdx];
        const propSchema = checkHelper.getFunctionPropertySchema(checkName, propName);
        let isMessage = false;
        if (typeof cArg === 'string' && propSchema) {
          const expectedType = propSchema.type;
          if (
            expectedType === 'integer' ||
            expectedType === 'number' ||
            expectedType === 'boolean'
          ) {
            isMessage = true;
          }
        }

        if (isMessage) {
          messageVal = cArg as string;
          break;
        }

        callArgs.push(cArg);
      } else {
        if (typeof cArg === 'string') {
          messageVal = cArg;
        }
      }
    }

    const innerKwargs: Record<string, ExpressValue> = {};
    if (checkCatalogId !== undefined) {
      innerKwargs.catalogId = checkCatalogId as ExpressValue;
    }

    const conditionCall: ExpressCallNode = {
      kind: 'call',
      name: checkName,
      args: callArgs,
      kwargs: innerKwargs,
    };

    const [condition] = this.compileFunctionCall(
      conditionCall,
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      isAction,
      false,
    );

    return {condition, message: messageVal};
  }

  /**
   * Compiles a function call AST node into a wire function call object.
   */
  private compileFunctionCall(
    callVal: ExpressCallNode,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction = false,
    allowCallId = false,
  ): [Record<string, unknown>, string | undefined] {
    const fnName = callVal.name;
    const fnArgs = callVal.args;
    const fnKwargs = {...callVal.kwargs};

    if (fnName.startsWith('@')) {
      if (allowCallId) {
        throw new ExpressValidationError(
          `System function '${fnName}' cannot be called as a standalone statement, since a` +
            ' renderer function call names a catalog function.',
        );
      }
      return [
        this.compileSystemCall(
          fnName,
          fnArgs,
          fnKwargs,
          rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
          isAction,
        ),
        undefined,
      ];
    }

    const explicitCatalogId = fnKwargs.catalogId;
    delete fnKwargs.catalogId;

    let explicitCallId: string | undefined;
    if (allowCallId && 'functionCallId' in fnKwargs) {
      const rawCallId = fnKwargs.functionCallId;
      delete fnKwargs.functionCallId;
      if (typeof rawCallId !== 'string' || !rawCallId) {
        throw new ExpressValidationError(
          `functionCallId on function '${fnName}' must be a non-empty string.`,
        );
      }
      explicitCallId = rawCallId;
    }

    const {helper: fnHelper, catalogId: resolvedCatalogId} = this.resolveSymbol(
      'function',
      fnName,
      explicitCatalogId,
      targetMajorMinor,
    );

    const compiledArgs = this.compileCallArgs(
      fnHelper,
      fnName,
      fnArgs,
      fnKwargs,
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      isAction,
    );

    const res: Record<string, unknown> = {
      [fnHelper.keys.call]: fnName,
    };
    if (resolvedCatalogId !== undefined) {
      res.catalogId = resolvedCatalogId;
    }
    res.args = compiledArgs;

    return [res, explicitCallId];
  }

  /**
   * Compiles a call to a system function, such as `@index(offset=1)`.
   *
   * A system function is defined by the protocol, not a catalog, so it is looked
   * up in the protocol version's common types before any catalog, and the compiled
   * call never carries a `catalogId`. An empty argument list is left out, since a
   * system function's `args` are optional.
   *
   * @throws {ExpressValidationError} If the target version defines no system
   *   function of that name, or the call names a `catalogId`.
   */
  private compileSystemCall(
    fnName: string,
    fnArgs: ExpressValue[],
    fnKwargs: Record<string, ExpressValue>,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
  ): Record<string, unknown> {
    const helper = this.systemFunctionHelper(fnName, fnKwargs, ctx.version);
    const compiledArgs = this.compileCallArgs(
      helper,
      fnName,
      fnArgs,
      fnKwargs,
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      isAction,
    );
    const res: Record<string, unknown> = {[ctx.keys.call]: fnName};
    if (Object.keys(compiledArgs).length > 0) {
      res.args = compiledArgs;
    }
    return res;
  }

  /**
   * Checks a system function call and returns the helper that reads it.
   *
   * The helper reads the system functions of `version`, the compilation's target, which
   * `compile(dsl, surfaceId, version)` can set apart from the compiler's own version.
   *
   * @throws {ExpressValidationError} If `version` defines no system function of that
   *   name, or the call names a `catalogId`.
   */
  private systemFunctionHelper(
    fnName: string,
    fnKwargs: Record<string, unknown>,
    version: string,
  ): CatalogSchemaHelper {
    let helper: CatalogSchemaHelper | undefined;
    if (version === this.version) {
      helper = this.helpers.values().next().value!;
    } else {
      helper = this.systemFunctionHelpers.get(version);
      if (!helper) {
        helper = new CatalogSchemaHelper(this.catalogs[0], version);
        this.systemFunctionHelpers.set(version, helper);
      }
    }
    if (!helper.systemFunctions.has(fnName)) {
      const known = [...helper.systemFunctions.keys()].sort();
      throw new ExpressValidationError(
        `Unknown system function '${fnName}' in A2UI ${version}.` +
          ` System functions: ${known.length ? known.join(', ') : 'none'}.`,
      );
    }
    if ('catalogId' in fnKwargs) {
      throw new ExpressValidationError(
        `System function '${fnName}' is defined by the protocol, not a catalog, so it` +
          ' takes no catalogId.',
      );
    }
    return helper;
  }

  /**
   * Maps a function call's positional and keyword arguments to its parameters.
   */
  private compileCallArgs(
    fnHelper: CatalogSchemaHelper,
    fnName: string,
    fnArgs: ExpressValue[],
    fnKwargs: Record<string, ExpressValue>,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
  ): Record<string, unknown> {
    const fnProps = fnHelper.getFunctionProperties(fnName);
    const compiledArgs: Record<string, unknown> = {};
    for (let idx = 0; idx < fnArgs.length; idx++) {
      const arg = fnArgs[idx];
      if (idx < fnProps.length) {
        if (isExpressNode(arg, 'skipped')) {
          continue;
        }
        const valItem = this._compileValue(
          arg,
          rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
          isAction,
        );
        if (valItem !== undefined && valItem !== null) {
          compiledArgs[fnProps[idx]] = valItem;
        }
      }
    }

    for (const [k, v] of Object.entries(fnKwargs)) {
      if (!fnProps.includes(k)) {
        throw new ExpressInvalidParamError(fnName, k, fnProps);
      }
      if (k in compiledArgs) {
        throw new ExpressDuplicateParamError(fnName, k);
      }
      if (isExpressNode(v, 'skipped')) {
        continue;
      }
      const valItem = this._compileValue(v, rawSymbols, compIds, ctx, targetMajorMinor, isAction);
      if (valItem !== undefined && valItem !== null) {
        compiledArgs[k] = valItem;
      }
    }
    return compiledArgs;
  }

  /**
   * Compiles the reserved `Event(name, context?, userMessage=?, context=?)` signature.
   *
   * `userMessage` is a v1.0 Action field. It is rejected when targeting an earlier
   * protocol version, and so is any other keyword the signature does not define,
   * rather than being dropped from the compiled action.
   *
   * The event's name, message and context entries are `DynamicValue`s, not actions, so a
   * function call among them stays a plain call whatever slot the event itself sits in.
   */
  private compileEventCall(
    callVal: ExpressCallNode,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
  ): Record<string, unknown> {
    const fnArgs = callVal.args;
    const fnKwargs = callVal.kwargs;
    const compile = (node: unknown): unknown =>
      this._compileValue(node, rawSymbols, compIds, ctx, targetMajorMinor, false);

    if (fnArgs.length > 2) {
      throw new ExpressValidationError(
        `Event accepts at most 2 positional arguments (name, context), got ${fnArgs.length}.`,
      );
    }
    for (const key of Object.keys(fnKwargs)) {
      if (!EVENT_KEYWORDS.includes(key)) {
        throw new ExpressInvalidParamError('Event', key, [...EVENT_KEYWORDS]);
      }
    }
    if (fnArgs.length === 2 && Object.hasOwn(fnKwargs, 'context')) {
      throw new ExpressDuplicateParamError('Event', 'context');
    }

    const compiledEventName = fnArgs.length > 0 ? compile(fnArgs[0]) : '';
    const event: Record<string, unknown> = {name: compiledEventName};

    if (Object.hasOwn(fnKwargs, 'userMessage')) {
      if (targetMajorMinor[0] < 1) {
        throw new ExpressValidationError(
          `Event userMessage requires protocol v1.0 or later; the target version ` +
            `${targetMajorMinor[0]}.${targetMajorMinor[1]} has no userMessage field.`,
        );
      }
      // `userMessage` is a DynamicString: a string, a data binding or a function call.
      const userMessage = compile(fnKwargs.userMessage);
      const isBindingOrCall =
        userMessage !== null &&
        typeof userMessage === 'object' &&
        !Array.isArray(userMessage) &&
        (Object.hasOwn(userMessage, ctx.keys.path) || Object.hasOwn(userMessage, ctx.keys.call));
      if (typeof userMessage !== 'string' && !isBindingOrCall) {
        throw new ExpressValidationError(
          `Event userMessage must be a string, a $path data binding or a function call, ` +
            `got ${describeExpressValue(fnKwargs.userMessage)}.`,
        );
      }
      event.userMessage = userMessage;
    }

    const contextNode = fnArgs.length === 2 ? fnArgs[1] : fnKwargs.context;
    if (contextNode === undefined) {
      return {event};
    }

    const rawContext = compile(contextNode);
    // Entries are copied as own properties, so that a key such as `__proto__`
    // stays data rather than changing the context's prototype.
    const compiledContext: Record<string, unknown> = {};
    const mergeContext = (source: object): void => {
      for (const [k, v] of Object.entries(source)) {
        setOwnEntry(compiledContext, k, v);
      }
    };
    if (rawContext && typeof rawContext === 'object') {
      if (Array.isArray(rawContext)) {
        for (const item of rawContext) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            mergeContext(item);
          }
        }
      } else {
        mergeContext(rawContext);
      }
    }
    event.context = compiledContext;
    return {event};
  }

  /**
   * Compiles an individual AST node value into valid A2UI equivalents (compiler.py:644-838).
   *
   * @param val The parsed AST node value.
   * @param rawSymbols Parsed global variable symbol table.
   * @param compIds Mapping from variable names to resolved component IDs.
   * @param ctx Active compiler execution context.
   * @param targetMajorMinor Target major and minor protocol version numbers.
   * @param isAction Whether this value lies inside a component Action field.
   * @param inlineCtx Position used to derive deterministic ids for inline components.
   * @param allowComponentRef Whether an undefined variable in this slot is a forward component ID reference.
   * @param allowListComponentRefs Whether elements of a list in this slot are forward component ID references.
   * @param slot The catalog schema declared at this position, when known. Array items
   *   and map entries resolve their own sub-schema from it, so an `Action` slot nested
   *   inside a list item (e.g. `items: [{label, action}]`) is compiled as an action too.
   * @return The semantically correct A2UI JSON structure.
   */
  private _compileValue(
    val: unknown,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction = false,
    inlineCtx?: {parentId: string; property: string; index?: number},
    allowComponentRef = false,
    allowListComponentRefs = false,
    slot?: ValueSlot,
  ): unknown {
    if (Array.isArray(val)) {
      // Resolved once for the array, since every item shares the schema.
      const itemsSlot = itemSlot(slot);
      const itemIsAction = isAction || isActionSlot(itemsSlot?.schema, itemsSlot?.helper);
      const itemPropType = itemsSlot
        ? resolvePropertyType(
            itemsSlot.helper,
            '',
            itemsSlot.schema as Record<string, unknown> | undefined,
          )
        : undefined;
      return val.map((item, index) =>
        this._compileValue(
          item,
          rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
          itemIsAction,
          inlineCtx ? {...inlineCtx, index} : undefined,
          allowListComponentRefs || itemPropType === 'Child',
          itemPropType === 'ChildList' && Array.isArray(item),
          itemsSlot,
        ),
      );
    }

    if (isExpressNode(val, 'map')) {
      return this.compileMapLiteral(
        val.entries,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
        slot,
      );
    }

    if (isExpressNode(val, 'path')) {
      return {[ctx.keys.path]: val.path};
    }

    if (isExpressNode(val, 'variable')) {
      return this.compileVariableRef(
        val.name,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
        allowComponentRef,
        allowListComponentRefs,
        slot,
      );
    }

    if (isExpressNode(val, 'skipped')) {
      throw new ExpressValidationError("'_' can only stand in for an argument.");
    }

    if (isExpressNode(val, 'check')) {
      const {condition} = this.compileCheckCall(
        val,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
      );
      return condition;
    }

    if (isExpressNode(val, 'call')) {
      return this.compileCallValue(
        val,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
        inlineCtx,
      );
    }

    return val;
  }

  private compileMapLiteral(
    entries: Record<string, ExpressValue>,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
    slot?: ValueSlot,
  ): Record<string, unknown> {
    // A map literal is always data, whatever its keys are.
    const dictRes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entries)) {
      const entrySlot = propertySlot(slot, k);
      const entryIsAction = isAction || isActionSlot(entrySlot?.schema, entrySlot?.helper);
      const entryPropType = entrySlot
        ? resolvePropertyType(
            entrySlot.helper,
            k,
            entrySlot.schema as Record<string, unknown> | undefined,
          )
        : undefined;
      setOwnEntry(
        dictRes,
        k,
        this._compileValue(
          v,
          rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
          entryIsAction,
          undefined,
          entryPropType === 'Child',
          entryPropType === 'ChildList' && Array.isArray(v),
          entrySlot,
        ),
      );
    }
    return dictRes;
  }

  private compileVariableRef(
    refName: string,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
    allowComponentRef: boolean,
    allowListComponentRefs: boolean,
    slot?: ValueSlot,
  ): unknown {
    ctx.referencedVars.add(refName);
    if (compIds.has(refName)) {
      return compIds.get(refName)!;
    }
    if (Object.hasOwn(rawSymbols, refName)) {
      if (ctx.resolving.has(refName)) {
        throw new ExpressValidationError(
          `Variable '${refName}' refers to itself through its own value.`,
        );
      }
      ctx.resolving.add(refName);
      try {
        return this._compileValue(
          rawSymbols[refName],
          rawSymbols,
          compIds,
          ctx,
          targetMajorMinor,
          isAction,
          undefined,
          allowComponentRef,
          allowListComponentRefs,
          slot,
        );
      } finally {
        ctx.resolving.delete(refName);
      }
    }
    if (!allowComponentRef) {
      if (ctx.allowPending) {
        throw new PendingVariableError(refName);
      }
      throw new ExpressValidationError(`Variable '${refName}' is not assigned in surface.`);
    }
    return refName;
  }

  private compileCallValue(
    callVal: ExpressCallNode,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
    inlineCtx?: {parentId: string; property: string; index?: number},
  ): unknown {
    const fnName = callVal.name;
    const fnArgs = callVal.args;
    const fnKwargs = callVal.kwargs;

    if (fnName === '_template') {
      return this.compileTemplateHelper(
        fnArgs,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        isAction,
      );
    }

    if (fnName === 'Event') {
      return this.compileEventCall(callVal, rawSymbols, compIds, ctx, targetMajorMinor);
    }

    if (this.definesComponent(fnName, fnKwargs.catalogId)) {
      return this.compileInlineComponent(
        callVal,
        rawSymbols,
        compIds,
        ctx,
        targetMajorMinor,
        inlineCtx,
      );
    }

    const [compiledFn] = this.compileFunctionCall(
      callVal,
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      false,
      false,
    );
    if (isAction) {
      return {functionCall: compiledFn};
    }
    return compiledFn;
  }

  private compileTemplateHelper(
    fnArgs: ExpressValue[],
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    isAction: boolean,
  ): {path: unknown; componentId: unknown} {
    if (fnArgs.length < 2) {
      throw new ExpressParseError(
        '_template helper requires exactly 2 arguments: path and templateComponent.',
      );
    }
    const pathVal = this._compileValue(
      fnArgs[0],
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      isAction,
    );
    if (!pathVal || typeof pathVal !== 'object' || !(ctx.keys.path in pathVal)) {
      throw new ExpressParseError(
        `The first argument to _template must be a dynamic data binding path (prefixed by $), got: ${formatValue(fnArgs[0])}`,
      );
    }
    const compIdVal = this._compileValue(
      fnArgs[1],
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
      isAction,
      undefined,
      true,
      false,
    );
    return {
      path: (pathVal as Record<string, unknown>)[ctx.keys.path],
      componentId: compIdVal,
    };
  }

  private compileInlineComponent(
    callVal: ExpressCallNode,
    rawSymbols: Record<string, unknown>,
    compIds: Map<string, string>,
    ctx: CompileContext,
    targetMajorMinor: [number, number],
    inlineCtx?: {parentId: string; property: string; index?: number},
  ): string {
    ctx.inlineCounter += 1;
    const inlineId = inlineCtx
      ? inlineCtx.index !== undefined
        ? `${inlineCtx.parentId}_${inlineCtx.property}_${inlineCtx.index}`
        : `${inlineCtx.parentId}_${inlineCtx.property}`
      : `_inline_${ctx.inlineCounter}`;
    const actualId =
      typeof callVal.kwargs.id === 'string' && callVal.kwargs.id ? callVal.kwargs.id : inlineId;
    if (
      Object.hasOwn(rawSymbols, actualId) ||
      Array.from(compIds.values()).includes(actualId) ||
      ctx.generatedIds.has(actualId)
    ) {
      throw new ExpressIdCollisionError(actualId);
    }
    ctx.generatedIds.add(actualId);
    const extraStartIndex = ctx.extraComponents.length;
    const compiledInline = this._compileAstNode(
      inlineId,
      callVal,
      rawSymbols,
      compIds,
      ctx,
      targetMajorMinor,
    );
    if (compiledInline) {
      ctx.extraComponents.splice(extraStartIndex, 0, compiledInline);
      return compiledInline.id as string;
    }
    return inlineId;
  }

  /**
   * Validates dynamic databindings against the schema (sanctioned departure §5.2 item 5).
   *
   * Walks the AST value alongside the schema. At each node, a `$path` is allowed iff
   * `helper.admitsPath(schemaAtThisPosition)`. Descends into arrays via schema `items`,
   * into map literals via `properties[key]`, and into the value of a referenced
   * variable. Walking the AST rather than the compiled value means a map literal whose
   * keys are named like a call, an event or a function call is still searched. Calls,
   * checks, events and templates are not searched, since they resolve their own
   * arguments. If schema cannot be determined at a position, the binding is treated
   * as allowed.
   */
  private _checkDataBindings(
    compName: string,
    topLevelPropName: string,
    val: unknown,
    schema: unknown,
    helper: CatalogSchemaHelper,
    rawSymbols: Record<string, unknown>,
  ): void {
    const walk = (v: unknown, s: unknown, seen: ReadonlySet<string>): void => {
      if (isExpressNode(v, 'path')) {
        if (s && !helper.admitsPath(s)) {
          throw new ExpressForbiddenDatabindingError(compName, topLevelPropName);
        }
        return;
      }
      if (isExpressNode(v, 'variable')) {
        if (!seen.has(v.name) && Object.hasOwn(rawSymbols, v.name)) {
          walk(rawSymbols[v.name], s, new Set([...seen, v.name]));
        }
        return;
      }
      if (Array.isArray(v)) {
        const itemSchema = s ? helper.resolveItemSchema(s) : undefined;
        for (const item of v) {
          walk(item, itemSchema, seen);
        }
        return;
      }
      if (isExpressNode(v, 'map')) {
        for (const [k, subVal] of Object.entries(v.entries)) {
          const propSchema = s ? helper.resolvePropertySchema(s, k) : undefined;
          walk(subVal, propSchema, seen);
        }
      }
    };

    walk(val, schema, new Set());
  }
}
