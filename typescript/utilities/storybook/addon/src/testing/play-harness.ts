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

import type {ComponentApi} from '@a2ui/web_core';

import {DEFAULT_HOST_SELECTOR} from '../constants.js';
import type {A2uiActionLogEntry, A2uiSurfaceController} from '../core/surface-controller.js';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_POLL_INTERVAL_MS = 16;

/** Minimal host element shape recognized by {@link waitForA2uiSurface}. */
export interface A2uiTestableHostElement extends HTMLElement {
  readonly controller?: A2uiSurfaceController<ComponentApi>;
  readonly updateComplete?: Promise<unknown>;
}

/** Shared polling options for async A2UI story test helpers. */
export interface A2uiWaitOptions {
  /** Maximum time to wait in milliseconds. Defaults to `5000`. */
  timeoutMs?: number;
  /** Polling interval in milliseconds. Defaults to `16`. */
  pollIntervalMs?: number;
}

/** Options configuring {@link waitForA2uiSurface}. */
export interface WaitForA2uiSurfaceOptions extends A2uiWaitOptions {
  /** CSS selector used to locate the A2UI story host element. */
  hostSelector?: string;
  /**
   * When `true`, resolves even when the surface controller reports a wire/parse
   * error (useful for testing error banners). Defaults to `false`.
   */
  allowError?: boolean;
}

/** Options configuring {@link A2uiSurfaceTestHandle.waitForAction}. */
export interface WaitForA2uiActionOptions extends A2uiWaitOptions {
  /** Only consider actions whose monotonically increasing `id` is greater than this value. */
  afterActionId?: number;
}

/** Cohesive test handle returned by {@link waitForA2uiSurface} for Storybook `play()` tests. */
export interface A2uiSurfaceTestHandle {
  /** Mounted A2UI story host element (`<a2ui-story-host>` or framework host). */
  readonly host: A2uiTestableHostElement;
  /** Active {@link A2uiSurfaceController} managing the rendered surface. */
  readonly controller: A2uiSurfaceController<ComponentApi>;
  /** Waits for host, surface, and descendant custom-element updates to settle. */
  flush(): Promise<void>;
  /** Returns the current live Data Model parsed from controller state. */
  dataModel<T = Record<string, unknown>>(): T;
  /** Returns the recorded actions/errors log (newest first). */
  actions(): readonly A2uiActionLogEntry[];
  /** Queries the first matching element across light DOM and open shadow roots under `host`. */
  query<T extends Element = HTMLElement>(selector: string): T | null;
  /** Queries all matching elements across light DOM and open shadow roots under `host`. */
  queryAll<T extends Element = HTMLElement>(selector: string): T[];
  /** Waits until an element matching `selector` appears inside `host` (including open shadow DOM). */
  waitForElement<T extends Element = HTMLElement>(
    selector: string,
    options?: A2uiWaitOptions,
  ): Promise<T>;
  /** Waits until a matching A2UI action/error entry is recorded by the surface controller. */
  waitForAction(
    matcher?: string | ((entry: A2uiActionLogEntry) => boolean),
    options?: WaitForA2uiActionOptions,
  ): Promise<A2uiActionLogEntry>;
  /** Waits until the live Data Model satisfies `predicate`. */
  waitForData<T = Record<string, unknown>>(
    predicate: (data: T) => boolean,
    options?: A2uiWaitOptions,
  ): Promise<T>;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function queryDeepAll<T extends Element = HTMLElement>(root: ParentNode, selector: string): T[] {
  const results: T[] = [];
  const seen = new Set<Element>();

  const visit = (node: ParentNode): void => {
    for (const match of Array.from(node.querySelectorAll<T>(selector))) {
      if (!seen.has(match)) {
        seen.add(match);
        results.push(match);
      }
    }
    const children =
      node instanceof Element
        ? Array.from(node.children)
        : Array.from((node as DocumentFragment | Document).children ?? []);
    if (node instanceof Element && node.shadowRoot) {
      visit(node.shadowRoot);
    }
    for (const child of children) {
      visit(child);
    }
  };

  visit(root);
  return results;
}

function findHostElement(root: ParentNode, selector: string): A2uiTestableHostElement | null {
  if (root instanceof HTMLElement) {
    const candidate = root as A2uiTestableHostElement;
    if (candidate.controller || root.matches(selector)) {
      return candidate;
    }
  }
  const matches = queryDeepAll<A2uiTestableHostElement>(root, selector);
  return matches[0] ?? null;
}

async function settleCustomElements(host: A2uiTestableHostElement): Promise<void> {
  await Promise.resolve();
  if (host.updateComplete) {
    await host.updateComplete;
  }
  const pending: Promise<unknown>[] = [];
  for (const el of queryDeepAll<Element>(host, '*')) {
    const updateComplete = (el as {updateComplete?: unknown}).updateComplete;
    if (updateComplete && typeof (updateComplete as PromiseLike<unknown>).then === 'function') {
      pending.push(Promise.resolve(updateComplete));
    }
  }
  if (pending.length > 0) {
    await Promise.all(pending);
  }
  await Promise.resolve();
}

async function pollUntil<T>(
  check: () => T | undefined | Promise<T | undefined>,
  options: A2uiWaitOptions | undefined,
  describeTimeout: () => string,
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const result = await check();
    if (result !== undefined) {
      return result;
    }
    if (Date.now() >= deadline) {
      throw new Error(describeTimeout());
    }
    await sleep(pollIntervalMs);
  }
}

/**
 * Waits for an A2UI story host mounted inside `canvasElement` to initialize its
 * controller and surface, returning a cohesive {@link A2uiSurfaceTestHandle}
 * for Storybook `play()` functions and browser tests.
 */
export async function waitForA2uiSurface(
  canvasElement: ParentNode,
  options?: WaitForA2uiSurfaceOptions,
): Promise<A2uiSurfaceTestHandle> {
  const hostSelector = options?.hostSelector ?? DEFAULT_HOST_SELECTOR;
  const allowError = options?.allowError ?? false;

  const {host, controller} = await pollUntil(
    async () => {
      const candidate = findHostElement(canvasElement, hostSelector);
      if (!candidate) {
        return undefined;
      }
      await settleCustomElements(candidate);
      const ctrl = candidate.controller;
      if (!ctrl) {
        return undefined;
      }
      const err = ctrl.state.error;
      if (err && !allowError) {
        throw new Error(`A2UI surface rendered with error: ${err}`);
      }
      if (!ctrl.surface && !(allowError && err)) {
        return undefined;
      }
      return {host: candidate, controller: ctrl};
    },
    options,
    () =>
      `Timed out after ${options?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms waiting for A2UI surface host matching "${hostSelector}".`,
  );

  const flush = async (): Promise<void> => {
    await settleCustomElements(host);
    await sleep(0);
    await settleCustomElements(host);
  };

  const dataModel = <T = Record<string, unknown>>(): T => {
    try {
      return JSON.parse(controller.state.dataModelJson || '{}') as T;
    } catch {
      return {} as T;
    }
  };

  const actions = (): readonly A2uiActionLogEntry[] => controller.state.actions;

  const query = <T extends Element = HTMLElement>(selector: string): T | null =>
    queryDeepAll<T>(host, selector)[0] ?? null;

  const queryAll = <T extends Element = HTMLElement>(selector: string): T[] =>
    queryDeepAll<T>(host, selector);

  const waitForElement = async <T extends Element = HTMLElement>(
    selector: string,
    waitOptions?: A2uiWaitOptions,
  ): Promise<T> =>
    pollUntil(
      async () => {
        await settleCustomElements(host);
        return query<T>(selector) ?? undefined;
      },
      waitOptions,
      () =>
        `Timed out after ${waitOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms waiting for element "${selector}" inside A2UI surface.`,
    );

  const waitForAction = async (
    matcher?: string | ((entry: A2uiActionLogEntry) => boolean),
    waitOptions?: WaitForA2uiActionOptions,
  ): Promise<A2uiActionLogEntry> => {
    const afterId = waitOptions?.afterActionId;
    const predicate =
      typeof matcher === 'string'
        ? (entry: A2uiActionLogEntry) => entry.name === matcher
        : (matcher ?? (() => true));

    return pollUntil(
      async () => {
        await settleCustomElements(host);
        const entries = controller.state.actions;
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const entry = entries[i]!;
          if ((afterId === undefined || entry.id > afterId) && predicate(entry)) {
            return entry;
          }
        }
        return undefined;
      },
      waitOptions,
      () => {
        const expected = typeof matcher === 'string' ? `"${matcher}"` : 'matching predicate';
        const observed =
          controller.state.actions.map(a => `${a.name}#${a.id}`).join(', ') || 'none';
        return `Timed out after ${waitOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms waiting for A2UI action ${expected}. Observed actions: ${observed}.`;
      },
    );
  };

  const waitForData = async <T = Record<string, unknown>>(
    predicate: (data: T) => boolean,
    waitOptions?: A2uiWaitOptions,
  ): Promise<T> =>
    pollUntil(
      async () => {
        await settleCustomElements(host);
        const current = dataModel<T>();
        return predicate(current) ? current : undefined;
      },
      waitOptions,
      () =>
        `Timed out after ${waitOptions?.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms waiting for A2UI DataModel condition. Current DataModel: ${controller.state.dataModelJson}`,
    );

  await flush();

  return {
    host,
    controller,
    flush,
    dataModel,
    actions,
    query,
    queryAll,
    waitForElement,
    waitForAction,
    waitForData,
  };
}
