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
 * Shared internal utilities for `@a2ui/agent-experimental`.
 */

import {
  A2uiCatalogError,
  A2uiValidationError,
  type AgentToRendererMessage,
  type CatalogApi,
  type ExpressCompiler,
  type RendererState,
} from '@a2ui/agent';

const RFC6901_POINTER_RE = /^(\/([^~/\r\n]|~[01])*)*$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

export function validateUnitInterval(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.0 || value > 1.0) {
    throw new A2uiValidationError(
      `${name} must be a finite number in [0.0, 1.0], got ${String(value)}.`,
    );
  }
  return value;
}

export function validateRfc6901Pointer(ptr: unknown, label: string): string {
  if (typeof ptr !== 'string' || !ptr.startsWith('/') || !RFC6901_POINTER_RE.test(ptr)) {
    throw new A2uiValidationError(
      `${label} must be a valid RFC 6901 JSON Pointer starting with '/', got ${JSON.stringify(ptr)}.`,
    );
  }
  return ptr;
}

/**
 * Rejects template IDs that are duplicated or equal the reserved `'none'` choice.
 */
export function validateTemplateIds(ids: readonly string[], owner: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (id === 'none') {
      throw new A2uiValidationError(
        `${owner}: template id 'none' is reserved for no-template selection.`,
      );
    }
    if (seen.has(id)) {
      throw new A2uiValidationError(`${owner}: duplicate template id ${JSON.stringify(id)}.`);
    }
    seen.add(id);
  }
}

export function requireV10Catalogs(catalogs: readonly CatalogApi[], owner: string): void {
  for (const catalog of catalogs) {
    const ver = (catalog.protocolVersion ?? '').replace(/^v/i, '');
    if (ver !== '1.0') {
      throw new A2uiCatalogError(
        `${owner} requires A2UI v1.0 catalogs, got '${catalog.id}' (${catalog.protocolVersion}).`,
      );
    }
  }
}

export function escapeControlChars(text: string): string {
  return text.replace(
    CONTROL_CHAR_RE,
    ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function quotePromptValue(value: unknown): string {
  return escapeControlChars(JSON.stringify(String(value)));
}

/**
 * Returns whether `value` is a JSON scalar: null, a boolean, a string, or a finite number.
 */
export function isJsonPrimitive(value: unknown): value is null | boolean | string | number {
  return (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function hasToJson(value: object): value is {toJSON: () => unknown} {
  return typeof (value as {toJSON?: unknown}).toJSON === 'function';
}

function normalizeViaToJson(value: {toJSON: () => unknown}, memo: Map<unknown, unknown>): unknown {
  memo.set(value, undefined);
  let result: unknown;
  try {
    result = value.toJSON();
  } catch {
    return undefined;
  }
  const normalized = result === value ? undefined : toJsonable(result, memo);
  memo.set(value, normalized);
  return normalized;
}

function normalizeList(
  items: Iterable<unknown>,
  memo: Map<unknown, unknown>,
  source: object,
): unknown[] {
  const out: unknown[] = [];
  memo.set(source, out);
  for (const item of items) {
    out.push(toJsonable(item, memo) ?? null);
  }
  return out;
}

function normalizeEntries(
  entries: Iterable<readonly [unknown, unknown]>,
  memo: Map<unknown, unknown>,
  source: object,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  memo.set(source, out);
  for (const [key, child] of entries) {
    const normalized = toJsonable(child, memo);
    if (normalized !== undefined) out[String(key)] = normalized;
  }
  return out;
}

/**
 * Copies `value` into JSON-compatible plain objects, arrays, and scalars.
 *
 * Class instances become plain objects of their own enumerable properties,
 * values with a `toJSON()` method are replaced by its result (a throwing
 * `toJSON()` drops the value), `Map`s become plain objects, and `Set`s become
 * arrays. Functions, symbols, `bigint`s, `undefined`, and non-finite numbers
 * are dropped from objects and become `null` in arrays. Shared references and
 * cycles are preserved, so the redactor's cycle and shared-reference budget
 * still applies to the copy.
 */
export function toJsonable(value: unknown, memo: Map<unknown, unknown> = new Map()): unknown {
  if (isJsonPrimitive(value)) return value;
  if (value === null || typeof value !== 'object') return undefined;
  if (memo.has(value)) return memo.get(value);
  if (Array.isArray(value) || value instanceof Set) return normalizeList(value, memo, value);
  if (value instanceof Map) return normalizeEntries(value.entries(), memo, value);
  if (!isPlainObject(value) && hasToJson(value)) return normalizeViaToJson(value, memo);
  return normalizeEntries(Object.entries(value), memo, value);
}

/**
 * Prepends a `deleteSurface` for `surfaceId` when `state` already has that
 * surface and `messages` would recreate it without deleting it first.
 */
export function withSurfaceReplacement(
  state: RendererState,
  surfaceId: string,
  messages: readonly AgentToRendererMessage[],
): AgentToRendererMessage[] {
  const list = [...messages];
  if (state.getSurface(surfaceId) === undefined) return list;
  const records = list as unknown as readonly Record<string, unknown>[];
  const creates = records.some(m => isPlainObject(m.createSurface));
  const deletes = records.some(m => isPlainObject(m.deleteSurface));
  if (!creates || deletes) return list;
  const deleteMessage = {version: '1.0', deleteSurface: {surfaceId}};
  return [deleteMessage as unknown as AgentToRendererMessage, ...list];
}

/**
 * Races `promise` against `timeoutSeconds`, aborting `controller` with the
 * timeout error when the timer fires.
 */
export async function raceWithAbortingTimeout<T>(
  promise: Promise<T>,
  timeoutSeconds: number | null,
  controller: AbortController,
  makeTimeoutError: () => Error,
): Promise<T> {
  if (timeoutSeconds === null) {
    return await promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = makeTimeoutError();
          controller.abort(error);
          reject(error);
        }, timeoutSeconds * 1000);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

const ARRAY_INDEX_RE = /^(?:0|[1-9][0-9]*)$/;

/**
 * Resolves an RFC 6901 JSON Pointer against plain objects and arrays.
 */
export function resolveJsonPointer(
  data: unknown,
  pointer: string,
): {readonly found: boolean; readonly value: unknown} {
  if (pointer === '') return {found: true, value: data};
  if (!pointer.startsWith('/')) return {found: false, value: undefined};
  let current: unknown = data;
  for (const rawSegment of pointer.slice(1).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current) && ARRAY_INDEX_RE.test(segment)) {
      const idx = Number(segment);
      if (idx >= current.length) return {found: false, value: undefined};
      current = current[idx];
    } else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment];
    } else {
      return {found: false, value: undefined};
    }
  }
  return {found: true, value: current};
}

export function mergeOverDefaults(
  defaults: Readonly<Record<string, unknown>>,
  data: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {...defaults};
  for (const [key, value] of Object.entries(data)) {
    const existing = merged[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      merged[key] = mergeOverDefaults(existing, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function surfaceOperations(message: Record<string, unknown>): Record<string, unknown>[] {
  const ops: Record<string, unknown>[] = [];
  for (const value of Object.values(message)) {
    if (isPlainObject(value) && 'surfaceId' in value) {
      ops.push(value);
    }
  }
  return ops;
}

export function compileSingleSurfaceExpress(
  compiler: ExpressCompiler,
  dsl: string,
  options: {surfaceId: string; templateId: string; label?: string},
): Record<string, unknown>[] {
  const label = options.label ?? 'Express surface template';
  const rawMessages = compiler.compile(dsl, options.surfaceId) as unknown as Record<
    string,
    unknown
  >[];
  const messages = rawMessages.map(m => structuredClone(m));
  const declared = new Set<string>();
  let createCount = 0;
  let deleteCount = 0;
  for (const msg of messages) {
    if (isPlainObject(msg.createSurface)) createCount++;
    if (isPlainObject(msg.deleteSurface)) deleteCount++;
    for (const op of surfaceOperations(msg)) {
      if (typeof op.surfaceId === 'string') {
        declared.add(op.surfaceId);
      }
    }
  }
  if (declared.size > 1) {
    throw new A2uiCatalogError(
      `${label} '${options.templateId}' must define one surface, but defines ${JSON.stringify([...declared].sort())}.`,
    );
  }
  if (createCount !== 1 || deleteCount !== 0) {
    throw new A2uiCatalogError(
      `${label} '${options.templateId}' must emit exactly one createSurface and no deleteSurface operations (got createSurface=${createCount}, deleteSurface=${deleteCount}).`,
    );
  }
  for (const msg of messages) {
    for (const op of surfaceOperations(msg)) {
      op.surfaceId = options.surfaceId;
    }
  }
  return messages;
}

export function renderSingleSurfaceExpress(
  compiler: ExpressCompiler,
  dsl: string,
  options: {
    surfaceId: string;
    dataModel: Readonly<Record<string, unknown>>;
    templateId: string;
    label?: string;
  },
): AgentToRendererMessage[] {
  const messages = compileSingleSurfaceExpress(compiler, dsl, options);
  let defaults: Record<string, unknown> = {};
  for (const msg of messages) {
    if (isPlainObject(msg.createSurface) && isPlainObject(msg.createSurface.dataModel)) {
      defaults = msg.createSurface.dataModel;
    }
  }
  messages.push({
    version: '1.0',
    updateDataModel: {
      surfaceId: options.surfaceId,
      path: '/',
      value: mergeOverDefaults(defaults, options.dataModel),
    },
  });
  return messages as unknown as AgentToRendererMessage[];
}
