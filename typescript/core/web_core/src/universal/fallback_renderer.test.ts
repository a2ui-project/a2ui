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

import * as assert from 'node:assert';
import {describe, it, after} from 'node:test';
import {setupTestDom, teardownTestDom} from '../test/dom-setup.js';
import {nothing} from 'lit';
import {z} from 'zod';
import {Catalog} from '../catalog/types.js';
import {ComponentModel} from '../state/component-model.js';
import {SurfaceModel} from '../state/surface-model.js';
import {ComponentIdSchema} from '../v0_9/schema/common-types.js';
import {getValue, peekValue} from '../reactivity/signals.js';
import type {ComponentNode} from '../resolution/component-node.js';
import {NodeResolver} from '../resolution/node-resolver.js';
import {rootPendingRequest} from '../resolution/fallbacks.js';
import {
  notifyFallbacksChanged,
  onFallbacksChanged,
  registerFallbackRenderer,
  renderFallback,
  renderFallbackInto,
} from './fallback_renderer.js';

setupTestDom();

after(teardownTestDom);

describe('fallback renderer registry', () => {
  const request = rootPendingRequest('root');

  it('renders null for a surface without a renderer', () => {
    assert.strictEqual(renderFallback({}, request), null);
  });

  it('passes the request to the surface renderer and returns its view', () => {
    const surface = {};
    const seen: unknown[] = [];
    const unregister = registerFallbackRenderer(surface, r => {
      seen.push(r);
      return 'view';
    });
    assert.strictEqual(renderFallback(surface, request), 'view');
    assert.deepStrictEqual(seen, [request]);
    assert.strictEqual(renderFallback({}, request), null, 'other surfaces are unaffected');
    unregister();
    assert.strictEqual(renderFallback(surface, request), null);
  });

  it('treats undefined as nothing and passes Lit values through', () => {
    // The registry is Lit-free: renderA2uiNode is what treats Lit's `nothing` as nothing.
    const surface = {};
    registerFallbackRenderer(surface, () => undefined);
    assert.strictEqual(renderFallback(surface, request), null);
    registerFallbackRenderer(surface, () => nothing);
    assert.strictEqual(renderFallback(surface, request), nothing);
  });

  it('leaves a newer renderer registered when an older one unregisters', () => {
    const surface = {};
    const unregisterOld = registerFallbackRenderer(surface, () => 'old');
    registerFallbackRenderer(surface, () => 'new');
    unregisterOld();
    assert.strictEqual(renderFallback(surface, request), 'new');
  });

  it('notifies listeners of a surface when its renderer or fallbacks change', () => {
    const surface = {};
    let calls = 0;
    const stop = onFallbacksChanged(surface, () => void calls++);
    const unregisterRenderer = registerFallbackRenderer(surface, () => 'view');
    assert.strictEqual(calls, 1);
    notifyFallbacksChanged(surface);
    assert.strictEqual(calls, 2);
    notifyFallbacksChanged({});
    assert.strictEqual(calls, 2, 'other surfaces are unaffected');
    unregisterRenderer();
    assert.strictEqual(calls, 3);
    stop();
    notifyFallbacksChanged(surface);
    assert.strictEqual(calls, 3);
  });

  it('logs a renderer that throws and renders nothing', () => {
    const surface = {};
    registerFallbackRenderer(surface, () => {
      throw new Error('boom');
    });
    const originalError = console.error;
    let logged = 0;
    console.error = () => void logged++;
    try {
      assert.strictEqual(renderFallback(surface, request), null);
    } finally {
      console.error = originalError;
    }
    assert.strictEqual(logged, 1);
  });
});

describe('renderFallbackInto', () => {
  /** A resolved Card whose `child` has not arrived, and that pending child. */
  function cardWithPendingChild() {
    const catalog = new Catalog('test', '0.9', [
      {name: 'Card', schema: z.object({child: ComponentIdSchema.optional()})},
    ]);
    const surface = new SurfaceModel('s', catalog);
    surface.componentsModel.addComponent(new ComponentModel('root', 'Card', {child: 'c'}, catalog));
    const resolver = new NodeResolver(surface, catalog);
    const parent = getValue(resolver.rootNode)!;
    const child = peekValue(parent.props)['child'] as ComponentNode;
    return {surface, parent, child, resolver};
  }

  it('mounts the view through the registered mount, with the parent type in the request', () => {
    const {surface, parent, child, resolver} = cardWithPendingChild();
    const mounted: unknown[] = [];
    const host = document.createElement('div');
    const unregister = registerFallbackRenderer(
      surface,
      request =>
        `${request.category} ${request.info.componentId} in ${request.info.parentComponentType}`,
      (view, into) => mounted.push([view, into]),
    );
    assert.strictEqual(renderFallbackInto(child, parent, host), true);
    assert.deepStrictEqual(mounted, [['pending c in Card', host]]);
    assert.strictEqual(renderFallbackInto(parent, parent, host), false, 'a resolved node');
    unregister();
    resolver.dispose();
  });

  it('without a mount, inserts a DOM node view and refuses other views', () => {
    const {surface, parent, child, resolver} = cardWithPendingChild();
    const host = document.createElement('div');
    const spinner = document.createElement('my-spinner');
    let unregister = registerFallbackRenderer(surface, () => spinner);
    assert.strictEqual(renderFallbackInto(child, parent, host), true);
    assert.strictEqual(host.firstChild, spinner);
    unregister();

    unregister = registerFallbackRenderer(surface, () => ({template: 'not a node'}));
    const originalWarn = console.warn;
    let warned = 0;
    console.warn = () => void warned++;
    try {
      assert.strictEqual(renderFallbackInto(child, parent, document.createElement('div')), false);
    } finally {
      console.warn = originalWarn;
    }
    assert.strictEqual(warned, 1);
    unregister();
    unregister = registerFallbackRenderer(surface, () => null);
    assert.strictEqual(renderFallbackInto(child, parent, host), false, 'no view');
    unregister();
    resolver.dispose();
  });
});
