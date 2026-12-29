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
 * Shared JSDOM + MessageProcessor test harness for Foundation Catalog
 * component unit tests.
 */

import assert from 'node:assert/strict';

import {JSDOM} from 'jsdom';

import {type ActionPayload} from '@a2ui/web_core';
import {MessageProcessor} from '@a2ui/web_core/processing';
import {getValue} from '@a2ui/web_core/reactivity';
import {NodeResolver} from '@a2ui/web_core/resolution';
import {
  type A2uiWebComponentElement,
  isWebComponentImplementation,
  registerUniversalElement,
} from '@a2ui/web_core/universal/host';

type FoundationModule = typeof import('../../v1/index.js');

const DOM_GLOBAL_KEYS = [
  'window',
  'document',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'HTMLDialogElement',
  'customElements',
  'Node',
  'Element',
  'Event',
  'CustomEvent',
  'KeyboardEvent',
  'MouseEvent',
] as const;

export interface MountedSurface {
  surfaceId: string;
  rootEl: A2uiWebComponentElement;
  processor: MessageProcessor;
  resolver: NodeResolver;
  actions: ActionPayload[];
  updateComponents: (components: unknown[]) => void;
  updateData: (path: string, value: unknown) => void;
  cleanup: () => void;
}

export interface FoundationTestEnv {
  dom: JSDOM;
  mountSurface: (
    components: unknown[],
    data?: Record<string, unknown>,
    options?: {surfaceId?: string; container?: ParentNode},
  ) => MountedSurface;
  cleanupAll: () => void;
  teardown: () => void;
}

let cachedDom: JSDOM | undefined;
let cachedMod: FoundationModule | undefined;
let origGlobals: Record<string, unknown> | undefined;
let surfaceSeq = 0;

/**
 * Installs JSDOM globals, imports the Foundation catalog, registers all 26
 * custom elements, and returns isolated per-test mount/cleanup helpers.
 */
export async function setupFoundationTestEnv(): Promise<FoundationTestEnv> {
  if (!cachedDom) {
    cachedDom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
    origGlobals = {};
    for (const k of DOM_GLOBAL_KEYS) {
      origGlobals[k] = (globalThis as Record<string, unknown>)[k];
      (globalThis as Record<string, unknown>)[k] = cachedDom.window[k];
    }
  }
  if (!cachedMod) {
    cachedMod = await import('../../v1/index.js');
    for (const comp of cachedMod.FOUNDATION_COMPONENTS) {
      registerUniversalElement(comp);
    }
  }

  const dom = cachedDom;
  const mod = cachedMod;
  const activeCleanups: Array<() => void> = [];

  const mountSurface = (
    components: unknown[],
    data: Record<string, unknown> = {},
    options?: {surfaceId?: string; container?: ParentNode},
  ): MountedSurface => {
    const surfaceId = options?.surfaceId ?? `comp-test-${++surfaceSeq}`;
    const processor = new MessageProcessor([mod.foundationV1Catalog]);
    const actions: ActionPayload[] = [];
    processor.processMessages([
      {
        version: '1.0',
        createSurface: {surfaceId, catalogId: mod.FOUNDATION_V1_CATALOG_ID},
      },
      {
        version: '1.0',
        updateComponents: {surfaceId, components: components as never},
      },
      {
        version: '1.0',
        updateDataModel: {surfaceId, path: '/', value: data},
      },
    ]);

    const surface = processor.model.getSurface(surfaceId)!;
    surface.onAction.subscribe(a => {
      actions.push(a);
    });

    const resolver = new NodeResolver(surface, mod.foundationV1Catalog);
    const rootNode = getValue(resolver.rootNode)!;
    assert.ok(rootNode, 'Expected rootNode to resolve');
    assert.ok(rootNode.impl && isWebComponentImplementation(rootNode.impl));

    registerUniversalElement(rootNode.impl);
    const rootEl = document.createElement(rootNode.impl.tagName) as A2uiWebComponentElement;
    rootEl.node = rootNode;
    (options?.container ?? document.body).appendChild(rootEl);

    let disposed = false;
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      rootEl.remove();
      resolver.dispose();
      processor.dispose();
    };
    activeCleanups.push(cleanup);

    const updateComponents = (nextComponents: unknown[]) => {
      processor.processMessages([
        {
          version: '1.0',
          updateComponents: {surfaceId, components: nextComponents as never},
        },
      ]);
    };

    const updateData = (path: string, value: unknown) => {
      processor.processMessages([
        {
          version: '1.0',
          updateDataModel: {surfaceId, path, value},
        },
      ]);
    };

    return {
      surfaceId,
      rootEl,
      processor,
      resolver,
      actions,
      updateComponents,
      updateData,
      cleanup,
    };
  };

  const cleanupAll = () => {
    while (activeCleanups.length > 0) {
      activeCleanups.pop()!();
    }
    document.body.innerHTML = '';
    document.documentElement.className = '';
  };

  const teardown = () => {
    cleanupAll();
    if (cachedDom && origGlobals) {
      for (const [k, v] of Object.entries(origGlobals)) {
        (globalThis as Record<string, unknown>)[k] = v;
      }
      cachedDom.window.close();
      cachedDom = undefined;
      cachedMod = undefined;
      origGlobals = undefined;
    }
  };

  return {dom, mountSurface, cleanupAll, teardown};
}

/** Flushes a macrotask tick for async action dispatch or markdown promises. */
export async function flushTick(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}
