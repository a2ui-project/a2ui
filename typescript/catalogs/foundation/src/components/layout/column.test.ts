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

describe('A2uiFoundationColumnElement', () => {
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

  it('applies default spacing, padding, justify, and align attributes without inline layout writes', () => {
    const {rootEl} = env.mountSurface([
      {id: 'root', component: 'Column', children: ['c1']},
      {id: 'c1', component: 'Text', text: 'Item 1'},
    ]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-column');
    assert.equal(rootEl.style.getPropertyValue('--a2ui-column-gap'), 'var(--a2ui-spacing-small)');
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-column-padding'),
      'var(--a2ui-padding-none)',
    );
    assert.equal(rootEl.getAttribute('data-justify'), 'start');
    assert.equal(rootEl.getAttribute('data-align'), 'stretch');
    assert.equal(rootEl.style.justifyContent, '');
    assert.equal(rootEl.style.alignItems, '');
    assert.equal(rootEl.style.gap, '');
    assert.equal(rootEl.style.padding, '');
  });

  it('maps spacing and padding tokens to Foundation CSS custom properties', () => {
    const spacings = [
      'none',
      'extra-extra-small',
      'extra-small',
      'small',
      'medium',
      'large',
      'extra-large',
      'extra-extra-large',
    ] as const;

    for (const spacing of spacings) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Column', spacing, padding: 'roomy', children: []},
      ]);
      assert.equal(
        rootEl.style.getPropertyValue('--a2ui-column-gap'),
        `var(--a2ui-spacing-${spacing})`,
      );
      assert.equal(
        rootEl.style.getPropertyValue('--a2ui-column-padding'),
        'var(--a2ui-padding-roomy)',
      );
      cleanup();
    }

    const {rootEl} = env.mountSurface([
      {id: 'root', component: 'Column', padding: 'compact', children: []},
    ]);
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-column-padding'),
      'var(--a2ui-padding-compact)',
    );
  });

  it('maps all justify and align values via data attributes', () => {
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
        {id: 'root', component: 'Column', justify, children: []},
      ]);
      assert.equal(rootEl.getAttribute('data-justify'), justify);
      assert.equal(rootEl.style.justifyContent, '');
      cleanup();
    }

    const alignCases = ['start', 'center', 'end', 'stretch'] as const;

    for (const align of alignCases) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Column', align, children: []},
      ]);
      assert.equal(rootEl.getAttribute('data-align'), align);
      assert.equal(rootEl.style.alignItems, '');
      cleanup();
    }
  });

  it('renders static children in order and preserves DOM identity across reactive updates', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Column', children: ['a', 'b']},
      {id: 'a', component: 'Button', labelText: 'Alpha'},
      {id: 'b', component: 'Text', text: 'Beta'},
      {id: 'c', component: 'Text', text: 'Gamma'},
    ]);

    const initialChildren = Array.from(surface.rootEl.children);
    assert.equal(initialChildren.length, 2);
    assert.equal(initialChildren[0]!.tagName.toLowerCase(), 'a2ui-foundation-button');
    assert.equal(initialChildren[1]!.tagName.toLowerCase(), 'a2ui-foundation-text');
    assert.equal(initialChildren[1]!.textContent, 'Beta');

    const buttonEl = initialChildren[0]!.querySelector('button') as HTMLButtonElement;
    assert.ok(buttonEl);
    buttonEl.focus();
    assert.equal(document.activeElement, buttonEl);

    // Reorder 'b' before 'a' and append 'c'.
    surface.updateComponents([
      {id: 'root', component: 'Column', children: ['b', 'a', 'c']},
      {id: 'a', component: 'Button', labelText: 'Alpha updated'},
      {id: 'b', component: 'Text', text: 'Beta updated'},
      {id: 'c', component: 'Text', text: 'Gamma'},
    ]);

    const reordered = Array.from(surface.rootEl.children);
    assert.equal(reordered.length, 3);
    assert.equal(reordered[0], initialChildren[1]);
    assert.equal(reordered[1], initialChildren[0]);
    assert.equal(reordered[0]!.textContent, 'Beta updated');
    assert.equal(reordered[2]!.textContent, 'Gamma');
    assert.equal(reordered[1]!.querySelector('button'), buttonEl);

    // Remove 'b' and verify stale DOM node is detached while 'a' and 'c' stay.
    surface.updateComponents([{id: 'root', component: 'Column', children: ['a', 'c']}]);
    const trimmed = Array.from(surface.rootEl.children);
    assert.equal(trimmed.length, 2);
    assert.equal(trimmed[0], initialChildren[0]);
    assert.equal(trimmed[1], reordered[2]);
    assert.equal(initialChildren[1]!.isConnected, false);
  });

  it('reactively updates template-generated child lists when data changes', () => {
    const surface = env.mountSurface(
      [
        {id: 'root', component: 'Column', children: {componentId: 'rowText', path: '/items'}},
        {id: 'rowText', component: 'Text', text: {'@path': 'title'}},
      ],
      {items: [{title: 'First'}, {title: 'Second'}]},
    );

    assert.equal(surface.rootEl.children.length, 2);
    assert.equal(surface.rootEl.children[0]!.textContent, 'First');
    assert.equal(surface.rootEl.children[1]!.textContent, 'Second');

    const firstEl = surface.rootEl.children[0]!;
    surface.updateData('/items', [{title: 'First'}, {title: 'Second'}, {title: 'Third'}]);

    assert.equal(surface.rootEl.children.length, 3);
    assert.equal(surface.rootEl.children[0], firstEl);
    assert.equal(surface.rootEl.children[2]!.textContent, 'Third');

    surface.updateData('/items', [{title: 'Only'}]);
    assert.equal(surface.rootEl.children.length, 1);
    assert.equal(surface.rootEl.children[0]!.textContent, 'Only');
  });

  it('applies and clears flex weight on Column', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Row', children: ['col1', 'col2']},
      {id: 'col1', component: 'Column', weight: 2, children: []},
      {id: 'col2', component: 'Column', children: []},
    ]);

    const col1 = surface.rootEl.children[0] as HTMLElement;
    const col2 = surface.rootEl.children[1] as HTMLElement;
    assert.equal(col1.style.flexGrow, '2');
    assert.equal(col2.style.flex, '');

    surface.updateComponents([
      {id: 'col1', component: 'Column', children: []},
      {id: 'col2', component: 'Column', weight: 3, children: []},
    ]);

    assert.equal(col1.style.flex, '');
    assert.equal(col2.style.flexGrow, '3');
  });
});
