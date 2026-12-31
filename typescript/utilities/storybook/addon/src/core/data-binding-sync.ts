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

/** Classification of how a new wire message batch relates to the active surface. */
export type MessageSyncPlan =
  | {kind: 'full-reload'}
  | {kind: 'noop-already-synced'}
  | {kind: 'data-model-only'; dataModelMessages: readonly unknown[]};

/** Returns `true` when `value` is a non-null, non-array object record. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ARRAY_INDEX_TOKEN = /^(?:0|[1-9][0-9]*)$/;

/** Key-order-independent structural equality check for JSON/arg values. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== typeof b || a === null || b === null) {
    return false;
  }
  if (typeof a !== 'object') {
    return false;
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, idx) => jsonEqual(item, b[idx]));
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter(k => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter(k => recB[k] !== undefined);
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every(
    k => Object.prototype.hasOwnProperty.call(recB, k) && jsonEqual(recA[k], recB[k]),
  );
}

/**
 * Reads a value from an A2UI DataModel snapshot using an A2UI data path
 * (JSON Pointer syntax where both `''` and `'/'` resolve to the root data
 * model, matching `updateDataModel.path: '/'` and `DataModel.get('/')`).
 */
export function readJsonPointer(rootData: unknown, pointer: string): unknown {
  if (pointer === '' || pointer === '/') {
    return rootData;
  }
  if (!pointer.startsWith('/')) {
    return undefined;
  }
  const segments = pointer
    .slice(1)
    .split('/')
    .map(segment => segment.replace(/~1/g, '/').replace(/~0/g, '~'));

  let current: unknown = rootData;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_TOKEN.test(segment)) {
        return undefined;
      }
      const idx = Number(segment);
      if (idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else if (isPlainRecord(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) {
        return undefined;
      }
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * Extracts `argName -> jsonPointer` bindings from `{"@path": "/..."}` properties
 * on the `'root'` component inside an A2UI message sequence.
 */
export function extractRootPathBindings(messages: readonly unknown[]): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const msg of messages) {
    if (!isPlainRecord(msg)) {
      continue;
    }
    const update = msg['updateComponents'];
    if (!isPlainRecord(update) || !Array.isArray(update['components'])) {
      continue;
    }
    for (const comp of update['components']) {
      if (!isPlainRecord(comp) || comp['id'] !== 'root') {
        continue;
      }
      for (const [propName, propValue] of Object.entries(comp)) {
        if (
          isPlainRecord(propValue) &&
          typeof propValue['@path'] === 'string' &&
          propValue['@path'].startsWith('/')
        ) {
          bindings.set(propName, propValue['@path']);
        }
      }
    }
  }
  return bindings;
}

/**
 * Computes Storybook arg updates when bound paths in the live A2UI DataModel
 * diverge from the story's current `args`.
 */
export function computeBoundArgUpdates(
  bindings: ReadonlyMap<string, string>,
  liveData: unknown,
  storyArgs: Readonly<Record<string, unknown>>,
  explicitArgKeys?: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  let updates: Record<string, unknown> | undefined;
  for (const [argKey, pointer] of bindings) {
    const isKnownArg =
      Object.prototype.hasOwnProperty.call(storyArgs, argKey) || explicitArgKeys?.has(argKey);
    if (!isKnownArg) {
      continue;
    }
    const nextValue = readJsonPointer(liveData, pointer);
    if (nextValue === undefined) {
      continue;
    }
    if (!jsonEqual(nextValue, storyArgs[argKey])) {
      updates ??= {};
      updates[argKey] = structuredClone(nextValue);
    }
  }
  return updates;
}

function isUpdateDataModelMessage(msg: unknown): msg is Record<string, unknown> {
  return isPlainRecord(msg) && isPlainRecord(msg['updateDataModel']);
}

/**
 * Determines whether incoming story messages require a full surface reload,
 * an in-place `updateDataModel` patch, or no processor work because the live
 * DataModel already matches the incoming data payload.
 */
export function classifyMessageUpdate(
  prevMessages: readonly unknown[],
  nextMessages: readonly unknown[],
  liveData: unknown,
): MessageSyncPlan {
  const prevStructural = prevMessages.filter(msg => !isUpdateDataModelMessage(msg));
  const nextStructural = nextMessages.filter(msg => !isUpdateDataModelMessage(msg));

  if (!jsonEqual(prevStructural, nextStructural)) {
    return {kind: 'full-reload'};
  }

  const prevDataMessages = prevMessages.filter(isUpdateDataModelMessage);
  const nextDataMessages = nextMessages.filter(isUpdateDataModelMessage);
  if (nextDataMessages.length === 0) {
    return prevDataMessages.length === 0 ? {kind: 'noop-already-synced'} : {kind: 'full-reload'};
  }

  const dataMessagePath = (msg: Record<string, unknown>): string => {
    const op = msg['updateDataModel'] as Record<string, unknown>;
    return typeof op['path'] === 'string' ? op['path'] : '/';
  };
  const nextPaths = new Set(nextDataMessages.map(dataMessagePath));
  if (prevDataMessages.some(msg => !nextPaths.has(dataMessagePath(msg)))) {
    return {kind: 'full-reload'};
  }

  let allMatchLive = true;
  for (const msg of nextDataMessages) {
    const op = msg['updateDataModel'] as Record<string, unknown>;
    const path = typeof op['path'] === 'string' ? op['path'] : '/';
    if (!Object.prototype.hasOwnProperty.call(op, 'value')) {
      allMatchLive = false;
      break;
    }
    const expectedValue = op['value'];
    const actualValue = readJsonPointer(liveData, path);
    if (!jsonEqual(expectedValue, actualValue)) {
      allMatchLive = false;
      break;
    }
  }

  if (allMatchLive) {
    return {kind: 'noop-already-synced'};
  }

  return {kind: 'data-model-only', dataModelMessages: nextDataMessages};
}
