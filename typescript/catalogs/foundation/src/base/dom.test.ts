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

import assert from 'node:assert/strict';
import {after, before, describe, it} from 'node:test';

import {JSDOM} from 'jsdom';

import {reconcileKeyedChildren} from './dom.js';

describe('reconcileKeyedChildren', () => {
  let dom: JSDOM;
  let doc: Document;

  before(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>');
    doc = dom.window.document;
  });

  after(() => {
    dom.window.close();
  });

  it('prunes stale cached entries, reorders elements in place, and preserves focus', () => {
    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const a = doc.createElement('button');
    const b = doc.createElement('button');
    const c = doc.createElement('button');
    const d = doc.createElement('button');

    const cache = new Map<string, HTMLButtonElement>([
      ['a', a],
      ['b', b],
      ['c', c],
    ]);

    reconcileKeyedChildren(container, cache, new Set(['a', 'b', 'c']), [a, b, c]);
    assert.deepEqual(Array.from(container.children), [a, b, c]);

    b.focus();
    assert.strictEqual(doc.activeElement, b);

    // Prune 'a', keep 'b' at index 0, add 'd', move 'c' to end.
    cache.set('d', d);
    reconcileKeyedChildren(container, cache, new Set(['b', 'd', 'c']), [b, d, c]);

    assert.equal(cache.has('a'), false);
    assert.equal(a.isConnected, false);
    assert.deepEqual(Array.from(container.children), [b, d, c]);
    assert.strictEqual(doc.activeElement, b);

    container.remove();
  });

  it('supports wrapper-object cache entries via getElement', () => {
    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const a = {el: doc.createElement('span'), id: 'a'};
    const b = {el: doc.createElement('span'), id: 'b'};
    const c = {el: doc.createElement('span'), id: 'c'};
    const cache = new Map([
      ['a', a],
      ['b', b],
    ]);

    reconcileKeyedChildren(container, cache, new Set(['a', 'b']), [a.el, b.el], entry => entry.el);
    assert.deepEqual(Array.from(container.children), [a.el, b.el]);

    cache.set('c', c);
    reconcileKeyedChildren(container, cache, new Set(['b', 'c']), [c.el, b.el], entry => entry.el);
    assert.equal(cache.has('a'), false);
    assert.equal(a.el.isConnected, false);
    assert.deepEqual(Array.from(container.children), [c.el, b.el]);

    container.remove();
  });
});
