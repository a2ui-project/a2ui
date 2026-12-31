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

import {Catalog, type ComponentApi} from '@a2ui/web_core';
import {afterEach, describe, expect, it} from 'vitest';

import {A2uiSurfaceController} from '../core/surface-controller.js';
import {type A2uiTestableHostElement, waitForA2uiSurface} from './play-harness.js';

function createSampleCatalog(): Catalog<ComponentApi> {
  const schemaCatalog = Catalog.fromJson({
    catalogId: 'https://example.test/play-harness-catalog.json',
    protocolVersion: '1.0',
    components: {
      Button: {
        type: 'object',
        properties: {
          component: {const: 'Button'},
          label: {$ref: 'common_types.json#/$defs/DynamicString'},
        },
      },
    },
  });
  return schemaCatalog.withEntries([...schemaCatalog.components.values()], []);
}

describe('waitForA2uiSurface play() harness', () => {
  const controllers: A2uiSurfaceController<ComponentApi>[] = [];

  afterEach(() => {
    for (const ctrl of controllers.splice(0)) {
      ctrl.dispose();
    }
    document.body.innerHTML = '';
  });

  it('waits for host hydration, queries light and open shadow DOM, and awaits actions and DataModel updates', async () => {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);

    const host = document.createElement('div') as A2uiTestableHostElement;
    host.setAttribute('data-a2ui-story-host', '');
    canvas.appendChild(host);

    // Mount a light-DOM widget with an open shadow root child.
    const shadowWidget = document.createElement('div');
    const shadowRoot = shadowWidget.attachShadow({mode: 'open'});
    const innerBtn = document.createElement('button');
    innerBtn.className = 'shadow-submit';
    innerBtn.textContent = 'Submit';
    shadowRoot.appendChild(innerBtn);
    host.appendChild(shadowWidget);

    const catalog = createSampleCatalog();
    const controller = new A2uiSurfaceController<ComponentApi>({catalogs: [catalog]});
    controllers.push(controller);

    // Hydrate asynchronously to simulate custom-element mount timing.
    setTimeout(() => {
      controller.loadMessages([
        {version: '1.0', createSurface: {surfaceId: 'play-test', catalogId: catalog.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'play-test',
            components: [{id: 'root', component: 'Button', label: 'Submit'}],
          },
        },
        {
          version: '1.0',
          updateDataModel: {surfaceId: 'play-test', path: '/', value: {count: 1}},
        },
      ]);
      Object.defineProperty(host, 'controller', {value: controller, configurable: true});
    }, 10);

    const a2ui = await waitForA2uiSurface(canvas, {timeoutMs: 1000});
    expect(a2ui.host).toBe(host);
    expect(a2ui.controller).toBe(controller);
    expect(a2ui.dataModel<{count: number}>()).toEqual({count: 1});

    // Deep query locates elements inside open shadow roots.
    const foundBtn = a2ui.query<HTMLButtonElement>('button.shadow-submit');
    expect(foundBtn?.textContent).toBe('Submit');
    expect(a2ui.queryAll('button')).toHaveLength(1);

    // waitForElement resolves when an element is appended asynchronously.
    setTimeout(() => {
      const badge = document.createElement('span');
      badge.className = 'async-badge';
      shadowRoot.appendChild(badge);
    }, 10);
    const badge = await a2ui.waitForElement('.async-badge', {timeoutMs: 500});
    expect(badge.className).toBe('async-badge');

    // waitForData resolves when the DataModel changes.
    setTimeout(() => {
      controller.surface?.dataModel.set('/count', 2);
    }, 10);
    const updated = await a2ui.waitForData<{count: number}>(d => d.count === 2, {timeoutMs: 500});
    expect(updated.count).toBe(2);

    // waitForAction matches by name and supports afterActionId for sequential events.
    setTimeout(() => {
      void controller.surface?.dispatchAction({name: 'save', context: {step: 1}}, 'root');
    }, 10);
    const firstAction = await a2ui.waitForAction('save', {timeoutMs: 500});
    expect(firstAction.payload).toEqual({step: 1});

    setTimeout(() => {
      void controller.surface?.dispatchAction({name: 'save', context: {step: 2}}, 'root');
    }, 10);
    const secondAction = await a2ui.waitForAction('save', {
      afterActionId: firstAction.id,
      timeoutMs: 500,
    });
    expect(secondAction.payload).toEqual({step: 2});
  });

  it('rejects on surface errors unless allowError is true and surfaces informative timeout errors', async () => {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);

    await expect(waitForA2uiSurface(canvas, {timeoutMs: 40, pollIntervalMs: 10})).rejects.toThrow(
      /Timed out.*waiting for A2UI surface host/i,
    );

    const host = document.createElement('div') as A2uiTestableHostElement;
    host.setAttribute('data-a2ui-story-host', '');
    const catalog = createSampleCatalog();
    const controller = new A2uiSurfaceController<ComponentApi>({catalogs: [catalog]});
    controllers.push(controller);
    controller.applyWireJson('{invalid json');
    Object.defineProperty(host, 'controller', {value: controller, configurable: true});
    canvas.appendChild(host);

    await expect(waitForA2uiSurface(canvas, {timeoutMs: 100})).rejects.toThrow(
      /A2UI surface rendered with error/i,
    );

    const erroredHandle = await waitForA2uiSurface(canvas, {allowError: true, timeoutMs: 100});
    expect(erroredHandle.controller.state.error).toBeTruthy();

    await expect(
      erroredHandle.waitForAction('never_fired', {timeoutMs: 40, pollIntervalMs: 10}),
    ).rejects.toThrow(/waiting for A2UI action "never_fired"/i);
  });

  it('observes burst actions in oldest-to-newest dispatch order and traverses nested shadow roots once', async () => {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);

    const host = document.createElement('div') as A2uiTestableHostElement;
    host.setAttribute('data-a2ui-story-host', '');
    canvas.appendChild(host);

    // Build nested open shadow roots and spy on querySelectorAll call count.
    const outer = document.createElement('div');
    const outerShadow = outer.attachShadow({mode: 'open'});
    const inner = document.createElement('div');
    const innerShadow = inner.attachShadow({mode: 'open'});
    const leaf = document.createElement('button');
    leaf.className = 'deep-leaf';
    innerShadow.appendChild(leaf);
    outerShadow.appendChild(inner);
    host.appendChild(outer);

    const catalog = createSampleCatalog();
    const controller = new A2uiSurfaceController<ComponentApi>({catalogs: [catalog]});
    controllers.push(controller);
    controller.loadMessages([
      {version: '1.0', createSurface: {surfaceId: 'burst', catalogId: catalog.id}},
    ]);
    Object.defineProperty(host, 'controller', {value: controller, configurable: true});

    const a2ui = await waitForA2uiSurface(canvas, {timeoutMs: 500});

    let innerShadowQueries = 0;
    const origQueryAll = innerShadow.querySelectorAll.bind(innerShadow);
    innerShadow.querySelectorAll = ((sel: string) => {
      innerShadowQueries += 1;
      return origQueryAll(sel);
    }) as typeof innerShadow.querySelectorAll;

    expect(a2ui.queryAll('.deep-leaf')).toHaveLength(1);
    expect(innerShadowQueries).toBe(1);

    // Dispatch two matching actions back-to-back before awaiting either.
    await controller.surface!.dispatchAction({name: 'step', context: {seq: 1}}, 'root');
    await controller.surface!.dispatchAction({name: 'step', context: {seq: 2}}, 'root');

    const first = await a2ui.waitForAction('step', {timeoutMs: 500});
    expect(first.payload).toEqual({seq: 1});

    const second = await a2ui.waitForAction('step', {
      afterActionId: first.id,
      timeoutMs: 500,
    });
    expect(second.payload).toEqual({seq: 2});
  });
});
