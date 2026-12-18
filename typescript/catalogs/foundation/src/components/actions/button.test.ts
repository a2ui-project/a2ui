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

describe('A2uiFoundationButtonElement', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders default variant, size, labelText, leadingIcon, and tooltip', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Download',
        leadingIcon: 'sys-icon-download',
        tooltip: 'Download file',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.ok(btn);
    assert.equal(btn.type, 'button');
    assert.equal(btn.className, 'a2ui-f-btn');
    assert.equal(btn.disabled, false);
    assert.equal(btn.getAttribute('data-variant'), 'filled');
    assert.equal(btn.getAttribute('data-f-size'), 'medium');
    assert.equal(btn.hasAttribute('aria-pressed'), false);
    assert.equal(btn.hasAttribute('data-selected'), false);
    assert.equal(btn.title, 'Download file');

    const icon = btn.querySelector('svg[data-icon-name="sys-icon-download"]');
    assert.ok(icon);
    assert.equal(icon.getAttribute('width'), '16');
    assert.equal(icon.getAttribute('height'), '16');
    assert.equal(icon.getAttribute('aria-hidden'), 'true');

    const labelSpan = btn.querySelector('span');
    assert.equal(labelSpan?.textContent, 'Download');
  });

  it('maps all variants and sizes to expected data attributes', () => {
    for (const variant of ['filled', 'elevated', 'tonal', 'outlined', 'text']) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'Button',
          variant,
          labelText: variant,
        },
      ]);
      const btn = rootEl.querySelector('button') as HTMLButtonElement;
      assert.equal(btn.getAttribute('data-variant'), variant);
      cleanup();
    }

    for (const size of ['extra-small', 'small', 'medium', 'large', 'extra-large']) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'Button',
          size,
          labelText: size,
        },
      ]);
      const btn = rootEl.querySelector('button') as HTMLButtonElement;
      assert.equal(btn.getAttribute('data-f-size'), size);
      cleanup();
    }
  });

  it('applies and clears containerShape CSS custom property', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Pill',
        containerShape: 'sys-shape-full',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-radius'), 'var(--a2ui-sys-shape-full)');

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Pill',
      },
    ]);
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-radius'), '');
  });

  it('sets token color with foreground and clears stale --a2ui-btn-fg when switching to CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Action',
        color: 'sys-color-primary',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), 'var(--a2ui-sys-color-primary)');
    assert.equal(
      btn.style.getPropertyValue('--a2ui-btn-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Action',
        color: {lightMode: '#112233', darkMode: '#abcdef'},
      },
    ]);
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), 'light-dark(#112233, #abcdef)');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-fg'), '');

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Action',
      },
    ]);
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), '');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-fg'), '');
  });

  it('dispatches action on click for non-toggle button', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'Button',
        variant: 'filled',
        labelText: 'Submit',
        action: {event: {name: 'submit_form', context: {step: 2}}},
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    btn.click();
    await flushTick();

    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'submit_form');
    assert.equal(actions[0]?.sourceComponentId, 'root');
    assert.deepEqual(actions[0]?.context, {step: 2});
  });

  it('enables toggle behavior when selected is provided and disables it when omitted', async () => {
    const {rootEl, surfaceId, processor, actions, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Button',
          variant: 'outlined',
          labelText: 'Pin',
          selected: {'@path': '/pinned'},
          action: {event: {name: 'toggle_pin'}},
        },
      ],
      {pinned: false},
    );

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('data-selected'), 'false');

    btn.click();
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/pinned'), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(btn.getAttribute('data-selected'), 'true');
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'toggle_pin');

    updateData('/pinned', false);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('data-selected'), 'false');

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        variant: 'outlined',
        labelText: 'Pin',
        selected: {'@path': '/uninitializedToggle'},
      },
    ]);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    btn.click();
    await flushTick();
    assert.equal(
      processor.model.getSurface(surfaceId)!.dataModel.get('/uninitializedToggle'),
      true,
    );
    assert.equal(btn.getAttribute('aria-pressed'), 'true');

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        variant: 'outlined',
        labelText: 'Pin',
      },
    ]);
    assert.equal(btn.hasAttribute('aria-pressed'), false);
    assert.equal(btn.hasAttribute('data-selected'), false);
  });

  it('respects disabled state and suppresses click toggle and action dispatch', async () => {
    const {rootEl, surfaceId, processor, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Button',
          variant: 'tonal',
          labelText: 'Locked',
          disabled: true,
          selected: {'@path': '/locked'},
          action: {event: {name: 'should_not_fire'}},
        },
      ],
      {locked: false},
    );

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.disabled, true);

    btn.dispatchEvent(new env.dom.window.MouseEvent('click', {bubbles: true}));
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/locked'), false);
    assert.equal(actions.length, 0);

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        variant: 'tonal',
        labelText: 'Unlocked',
        disabled: false,
        selected: {'@path': '/locked'},
        action: {event: {name: 'should_fire'}},
      },
    ]);
    assert.equal(btn.disabled, false);
    btn.click();
    await flushTick();
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/locked'), true);
    assert.equal(actions[0]?.name, 'should_fire');
  });

  it('preserves button DOM node across reactive updates and applies @accessibility and visible', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Initial',
        tooltip: 'Tip',
        '@accessibility': {label: 'Accessible Save', description: 'Saves current document'},
      },
    ]);

    const initialBtn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(initialBtn.getAttribute('aria-label'), 'Accessible Save');
    assert.equal(initialBtn.getAttribute('aria-description'), 'Saves current document');

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Updated',
        '@accessibility': {label: 'Accessible Save'},
      },
    ]);
    const updatedBtn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.strictEqual(updatedBtn, initialBtn);
    assert.equal(updatedBtn.textContent, 'Updated');
    assert.equal(updatedBtn.hasAttribute('title'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Button',
        labelText: 'Hidden',
        visible: false,
      },
    ]);
    assert.equal(rootEl.hidden, true);
  });
});
