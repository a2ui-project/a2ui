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

import {flushTick, type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

let env: FoundationTestEnv;

describe('A2uiFoundationButtonGroupElement', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders role="group", default standard variant, and medium data-f-size', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'ButtonGroup',
        children: ['b1'],
      },
      {
        id: 'b1',
        component: 'Button',
        labelText: 'One',
      },
    ]);

    const group = rootEl.querySelector('.a2ui-f-btn-group') as HTMLDivElement;
    assert.ok(group);
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(group.getAttribute('data-variant'), 'standard');
    assert.equal(group.getAttribute('data-f-size'), 'medium');
  });

  it('supports connected variant and propagates size presets via data-f-size', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'ButtonGroup',
        variant: 'connected',
        size: 'small',
        children: ['b1'],
      },
      {id: 'b1', component: 'Button', labelText: 'A'},
    ]);

    const group = rootEl.querySelector('.a2ui-f-btn-group') as HTMLDivElement;
    assert.equal(group.getAttribute('data-variant'), 'connected');
    assert.equal(group.getAttribute('data-f-size'), 'small');

    for (const size of ['extra-small', 'medium', 'large', 'extra-large']) {
      updateComponents([
        {
          id: 'root',
          component: 'ButtonGroup',
          variant: 'standard',
          size,
          children: ['b1'],
        },
        {id: 'b1', component: 'Button', labelText: 'A'},
      ]);
      assert.equal(group.getAttribute('data-variant'), 'standard');
      assert.equal(group.getAttribute('data-f-size'), size);
    }
  });

  it('mounts child Button and IconButton components and dispatches their actions', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'ButtonGroup',
        variant: 'connected',
        children: ['b1', 'ib1'],
      },
      {
        id: 'b1',
        component: 'Button',
        labelText: 'Edit',
        action: {event: {name: 'edit_item'}},
      },
      {
        id: 'ib1',
        component: 'IconButton',
        icon: 'sys-icon-delete',
        tooltip: 'Delete',
        action: {event: {name: 'delete_item'}},
      },
    ]);

    const group = rootEl.querySelector('.a2ui-f-btn-group') as HTMLDivElement;
    assert.equal(group.children.length, 2);
    assert.equal(group.children[0].tagName.toLowerCase(), 'a2ui-foundation-button');
    assert.equal(group.children[1].tagName.toLowerCase(), 'a2ui-foundation-icon-button');

    (group.children[0].querySelector('button') as HTMLButtonElement).click();
    (group.children[1].querySelector('button') as HTMLButtonElement).click();
    await flushTick();

    assert.deepEqual(
      actions.map(a => a.name),
      ['edit_item', 'delete_item'],
    );
  });

  it('reconciles children in place across additions, removals, and reordering', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'ButtonGroup',
        children: ['b1', 'b2'],
      },
      {id: 'b1', component: 'Button', labelText: 'First'},
      {id: 'b2', component: 'Button', labelText: 'Second'},
      {id: 'b3', component: 'Button', labelText: 'Third'},
    ]);

    const group = rootEl.querySelector('.a2ui-f-btn-group') as HTMLDivElement;
    const firstEl = group.children[0];
    const secondEl = group.children[1];

    updateComponents([
      {
        id: 'root',
        component: 'ButtonGroup',
        children: ['b2', 'b3'],
      },
      {id: 'b2', component: 'Button', labelText: 'Second'},
      {id: 'b3', component: 'Button', labelText: 'Third'},
    ]);

    assert.equal(group.children.length, 2);
    assert.strictEqual(group.children[0], secondEl);
    assert.equal(firstEl.isConnected, false);
    assert.equal(group.children[1].querySelector('button')?.textContent, 'Third');
  });

  it('applies v1.0 @accessibility label and description to the role="group" element', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'ButtonGroup',
        children: ['b1'],
        '@accessibility': {label: 'Formatting controls', description: 'Text style actions'},
      },
      {id: 'b1', component: 'Button', labelText: 'Bold'},
    ]);

    const group = rootEl.querySelector('.a2ui-f-btn-group') as HTMLDivElement;
    assert.equal(group.getAttribute('aria-label'), 'Formatting controls');
    assert.equal(group.getAttribute('aria-description'), 'Text style actions');

    updateComponents([
      {
        id: 'root',
        component: 'ButtonGroup',
        children: ['b1'],
        visible: false,
      },
      {id: 'b1', component: 'Button', labelText: 'Bold'},
    ]);
    assert.equal(rootEl.hidden, true);
  });
});
