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

import {afterEach, describe, expect, it} from 'vitest';

import {createStableDocsRenderer, type StorybookDocsRenderer} from './stable-docs-renderer.js';

describe('createStableDocsRenderer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('skips redundant re-renders for the same mounted Docs context, parameter, and element', async () => {
    let renderCalls = 0;
    let unmountCalls = 0;
    const inner: StorybookDocsRenderer = {
      render(_context, _docsParameter, element) {
        renderCalls += 1;
        element.innerHTML = `<div class="docs-root">render-${renderCalls}</div>`;
      },
      unmount(element) {
        unmountCalls += 1;
        element.innerHTML = '';
      },
    };

    const factory = createStableDocsRenderer(async () => inner);
    const renderer = await factory();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const context = {id: 'actions-button--docs'};
    const docsParameter = {page: 'Autodocs'};

    // Initial render mounts Docs content.
    await renderer.render(context, docsParameter, host);
    expect(renderCalls).toBe(1);
    const firstChild = host.firstElementChild;

    // Repeated rerender (as triggered by onUpdateGlobals) is skipped in place.
    await renderer.render(context, docsParameter, host);
    await renderer.render(context, docsParameter, host);
    expect(renderCalls).toBe(1);
    expect(host.firstElementChild).toBe(firstChild);

    // Navigating to a new Docs context renders again.
    const nextContext = {id: 'inputs-checkbox--docs'};
    await renderer.render(nextContext, docsParameter, host);
    expect(renderCalls).toBe(2);

    // Unmounting clears cached tuple so returning to the same context renders fresh.
    renderer.unmount(host);
    expect(unmountCalls).toBe(1);
    await renderer.render(nextContext, docsParameter, host);
    expect(renderCalls).toBe(3);
  });

  it('re-renders if the host element was emptied or a previous render failed', async () => {
    let shouldFail = true;
    let renderCalls = 0;
    const factory = createStableDocsRenderer(() => ({
      render(_context, _docsParameter, element) {
        renderCalls += 1;
        if (shouldFail) {
          throw new Error('transient failure');
        }
        element.innerHTML = '<div>ok</div>';
      },
      unmount() {},
    }));

    const renderer = await factory();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const context = {};
    const docsParameter = {};

    await expect(renderer.render(context, docsParameter, host)).rejects.toThrow(
      'transient failure',
    );
    expect(renderCalls).toBe(1);

    // Retry succeeds because failed attempt was not cached.
    shouldFail = false;
    await renderer.render(context, docsParameter, host);
    expect(renderCalls).toBe(2);

    // If DOM was cleared externally, re-renders rather than leaving an empty host.
    host.innerHTML = '';
    await renderer.render(context, docsParameter, host);
    expect(renderCalls).toBe(3);
  });

  it('deduplicates concurrent in-flight renders for the same tuple', async () => {
    let resolveRender: (() => void) | undefined;
    let renderCalls = 0;
    const factory = createStableDocsRenderer(() => ({
      render(_context, _docsParameter, element) {
        renderCalls += 1;
        return new Promise<void>(resolve => {
          resolveRender = () => {
            element.innerHTML = '<div>mounted</div>';
            resolve();
          };
        });
      },
      unmount() {},
    }));

    const renderer = await factory();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const context = {};
    const docsParameter = {};

    const first = renderer.render(context, docsParameter, host);
    const second = renderer.render(context, docsParameter, host);
    resolveRender?.();
    await Promise.all([first, second]);

    expect(renderCalls).toBe(1);
  });

  it('does not cache an in-flight render that was unmounted before resolving', async () => {
    let resolveFirst: (() => void) | undefined;
    let renderCalls = 0;
    const factory = createStableDocsRenderer(() => ({
      render(_context, _docsParameter, element) {
        renderCalls += 1;
        if (renderCalls === 1) {
          return new Promise<void>(resolve => {
            resolveFirst = () => {
              element.innerHTML = '<div>stale</div>';
              resolve();
            };
          });
        }
        element.innerHTML = '<div>fresh</div>';
        return;
      },
      unmount(element) {
        element.innerHTML = '';
      },
    }));

    const renderer = await factory();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const context = {};
    const docsParameter = {};

    const first = renderer.render(context, docsParameter, host);
    renderer.unmount(host);
    resolveFirst?.();
    await first;

    // Returning to the same tuple after aborting via unmount must render again.
    await renderer.render(context, docsParameter, host);
    expect(renderCalls).toBe(2);
    expect(host.innerHTML).toBe('<div>fresh</div>');
  });

  it('re-renders the previous page after navigating to another Docs page whose render writes DOM and rejects', async () => {
    let renderCalls = 0;
    const ctxA = {id: 'page-a--docs'};
    const ctxB = {id: 'page-b--docs'};
    const docsParameter = {page: 'Autodocs'};

    const factory = createStableDocsRenderer(() => ({
      render(context, _docsParameter, element) {
        renderCalls += 1;
        if (context === ctxB) {
          element.innerHTML = '<div class="error-view">failed</div>';
          return Promise.reject(new Error('page B render failed'));
        }
        element.innerHTML = `<div class="page-a">render-${renderCalls}</div>`;
        return;
      },
      unmount() {},
    }));

    const renderer = await factory();
    const host = document.createElement('div');
    document.body.appendChild(host);

    await renderer.render(ctxA, docsParameter, host);
    expect(host.innerHTML).toBe('<div class="page-a">render-1</div>');

    await expect(renderer.render(ctxB, docsParameter, host)).rejects.toThrow(
      'page B render failed',
    );
    expect(host.innerHTML).toBe('<div class="error-view">failed</div>');

    // Navigating back to ctxA must not treat stale cached tupleA as still mounted.
    await renderer.render(ctxA, docsParameter, host);
    expect(renderCalls).toBe(3);
    expect(host.innerHTML).toBe('<div class="page-a">render-3</div>');
  });
});
