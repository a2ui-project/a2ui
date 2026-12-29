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
import {after, afterEach, before, describe, it} from 'node:test';

import {type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationRowElement', () => {
  let env: FoundationTestEnv;

  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('applies default spacing, padding, justify, align, and overflow attributes without inline layout writes', () => {
    const {rootEl} = env.mountSurface([
      {id: 'root', component: 'Row', children: ['t1']},
      {id: 't1', component: 'Text', text: 'One'},
    ]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-row');
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-row-gap'),
      'var(--a2ui-spacing-extra-small)',
    );
    assert.equal(rootEl.style.getPropertyValue('--a2ui-row-padding'), 'var(--a2ui-padding-none)');
    assert.equal(rootEl.getAttribute('data-justify'), 'start');
    assert.equal(rootEl.getAttribute('data-align'), 'stretch');
    assert.equal(rootEl.getAttribute('data-overflow'), 'none');
    assert.equal(rootEl.style.justifyContent, '');
    assert.equal(rootEl.style.alignItems, '');
    assert.equal(rootEl.style.gap, '');
    assert.equal(rootEl.style.padding, '');
    assert.equal(rootEl.style.flexWrap, '');
    assert.equal(rootEl.style.overflowX, '');
  });

  it('maps spacing and padding tokens to Foundation CSS custom properties', () => {
    const {rootEl} = env.mountSurface([
      {id: 'root', component: 'Row', spacing: 'large', padding: 'compact', children: []},
    ]);
    assert.equal(rootEl.style.getPropertyValue('--a2ui-row-gap'), 'var(--a2ui-spacing-large)');
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-row-padding'),
      'var(--a2ui-padding-compact)',
    );

    const roomy = env.mountSurface([
      {id: 'root', component: 'Row', spacing: 'none', padding: 'roomy', children: []},
    ]);
    assert.equal(roomy.rootEl.style.getPropertyValue('--a2ui-row-gap'), 'var(--a2ui-spacing-none)');
    assert.equal(
      roomy.rootEl.style.getPropertyValue('--a2ui-row-padding'),
      'var(--a2ui-padding-roomy)',
    );
  });

  it('maps justify and align options including baseline via data attributes', () => {
    const justifyCases = [
      'start',
      'center',
      'end',
      'spaceBetween',
      'spaceAround',
      'spaceEvenly',
    ] as const;
    for (const justify of justifyCases) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Row', justify, children: []},
      ]);
      assert.equal(rootEl.getAttribute('data-justify'), justify);
      assert.equal(rootEl.style.justifyContent, '');
      cleanup();
    }

    const alignCases = ['start', 'center', 'end', 'stretch', 'baseline'] as const;
    for (const align of alignCases) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Row', align, children: []},
      ]);
      assert.equal(rootEl.getAttribute('data-align'), align);
      assert.equal(rootEl.style.alignItems, '');
      cleanup();
    }
  });

  it('handles overflow modes none, wrap, stack, and scroll reactively via data-overflow', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Row', overflow: 'wrap', children: []},
    ]);
    assert.equal(surface.rootEl.getAttribute('data-overflow'), 'wrap');
    assert.equal(surface.rootEl.style.flexWrap, '');
    assert.equal(surface.rootEl.style.overflowX, '');

    surface.updateComponents([{id: 'root', component: 'Row', overflow: 'stack', children: []}]);
    assert.equal(surface.rootEl.getAttribute('data-overflow'), 'stack');
    assert.equal(surface.rootEl.style.flexWrap, '');
    assert.equal(surface.rootEl.style.overflowX, '');

    surface.updateComponents([{id: 'root', component: 'Row', overflow: 'scroll', children: []}]);
    assert.equal(surface.rootEl.getAttribute('data-overflow'), 'scroll');
    assert.equal(surface.rootEl.style.flexWrap, '');
    assert.equal(surface.rootEl.style.overflowX, '');

    surface.updateComponents([{id: 'root', component: 'Row', overflow: 'none', children: []}]);
    assert.equal(surface.rootEl.getAttribute('data-overflow'), 'none');
    assert.equal(surface.rootEl.style.flexWrap, '');
    assert.equal(surface.rootEl.style.overflowX, '');
  });

  it('renders child lists and updates children reactively while preserving DOM nodes', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Row', children: ['c1', 'c2']},
      {id: 'c1', component: 'Text', text: 'Left'},
      {id: 'c2', component: 'Text', text: 'Right'},
      {id: 'c3', component: 'Text', text: 'Extra'},
    ]);

    const first = surface.rootEl.children[0]!;
    const second = surface.rootEl.children[1]!;
    assert.equal(surface.rootEl.children.length, 2);
    assert.equal(first.textContent, 'Left');
    assert.equal(second.textContent, 'Right');

    surface.updateComponents([
      {id: 'root', component: 'Row', children: ['c2', 'c3']},
      {id: 'c2', component: 'Text', text: 'Right updated'},
    ]);
    assert.equal(surface.rootEl.children.length, 2);
    assert.equal(surface.rootEl.children[0], second);
    assert.equal(second.textContent, 'Right updated');
    assert.equal(surface.rootEl.children[1]!.textContent, 'Extra');
    assert.equal(first.isConnected, false);
  });

  it('applies and clears flex weight on Row and weighted children', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Column', children: ['row1', 'row2']},
      {id: 'row1', component: 'Row', weight: 1.5, children: ['txt']},
      {id: 'row2', component: 'Row', children: []},
      {id: 'txt', component: 'Text', text: 'Weighted', weight: 4},
    ]);

    const row1 = surface.rootEl.children[0] as HTMLElement;
    const row2 = surface.rootEl.children[1] as HTMLElement;
    const txt = row1.children[0] as HTMLElement;
    assert.equal(row1.style.flexGrow, '1.5');
    assert.equal(row2.style.flex, '');
    assert.equal(txt.style.flexGrow, '4');

    surface.updateComponents([{id: 'row1', component: 'Row', children: ['txt']}]);
    assert.equal(row1.style.flex, '');
  });
});
