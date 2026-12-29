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

import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

let env: FoundationTestEnv;

describe('Switch component', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders role="switch" input, label visibility, and aria-checked state', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Switch', label: 'Notifications', checked: false},
    ]);

    const labelWrap = rootEl.querySelector('label.a2ui-f-check-row') as HTMLLabelElement;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const labelSpan = labelWrap.querySelector(
      ':scope > span:not(.a2ui-f-switch-control)',
    ) as HTMLElement;

    assert.equal(input.getAttribute('role'), 'switch');
    assert.equal(input.getAttribute('aria-checked'), 'false');
    assert.equal(input.checked, false);
    assert.equal(labelWrap.getAttribute('data-disabled'), 'false');
    assert.equal(labelSpan.textContent, 'Notifications');
    assert.equal(labelSpan.hidden, false);

    updateComponents([{id: 'root', component: 'Switch', checked: true}]);
    assert.equal(input.checked, true);
    assert.equal(input.getAttribute('aria-checked'), 'true');
    assert.equal(labelSpan.hidden, true);
  });

  it('renders icon inside .a2ui-f-switch-thumb and preserves DOM icon node across toggles', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Switch',
          label: 'Dark mode',
          icon: 'sys-icon-moon',
          checked: {'@path': '/dark'},
        },
      ],
      {dark: false},
    );

    const thumb = rootEl.querySelector('.a2ui-f-switch-thumb') as HTMLElement;
    const input = rootEl.querySelector('input[role="switch"]') as HTMLInputElement;
    const iconSvg = thumb.querySelector('svg[data-icon-name="sys-icon-moon"]');

    assert.equal(thumb.getAttribute('aria-hidden'), 'true');
    assert.ok(iconSvg);

    // Toggle via user interaction
    input.checked = true;
    input.dispatchEvent(new env.dom.window.Event('change'));
    assert.equal(thumb.querySelector('svg'), iconSvg);
    assert.equal(rootEl.querySelector('input[role="switch"]'), input);

    // Toggle via reactive data update
    updateData('/dark', false);
    assert.equal(thumb.querySelector('svg'), iconSvg);

    // Changing icon replaces SVG; clearing icon empties thumb
    updateComponents([{id: 'root', component: 'Switch', label: 'Light', icon: 'sys-icon-sun'}]);
    assert.ok(thumb.querySelector('svg[data-icon-name="sys-icon-sun"]'));

    updateComponents([{id: 'root', component: 'Switch', label: 'Plain'}]);
    assert.equal(thumb.children.length, 0);
  });

  it('updates checked via two-way binding and dispatches action on change', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Switch',
          label: 'Auto-save',
          checked: {'@path': '/autoSave'},
          action: {event: {name: 'toggle_autosave', context: {enabled: {'@path': '/autoSave'}}}},
        },
      ],
      {autoSave: false},
    );

    const input = rootEl.querySelector('input[role="switch"]') as HTMLInputElement;
    input.checked = true;
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(input.getAttribute('aria-checked'), 'true');
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/autoSave'), true);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'toggle_autosave');
    assert.deepEqual(actions[0].context, {enabled: true});

    input.checked = false;
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(input.getAttribute('aria-checked'), 'false');
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/autoSave'), false);
    assert.equal(actions.length, 2);
  });

  it('applies disabled state and selectionColor tokens/CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Switch',
        label: 'Feature',
        disabled: true,
        selectionColor: 'sys-color-brand',
      },
    ]);

    const labelWrap = rootEl.querySelector('label.a2ui-f-check-row') as HTMLLabelElement;
    const control = rootEl.querySelector('.a2ui-f-switch-control') as HTMLElement;
    const input = rootEl.querySelector('input[role="switch"]') as HTMLInputElement;

    assert.equal(input.disabled, true);
    assert.equal(labelWrap.getAttribute('data-disabled'), 'true');
    assert.equal(input.style.accentColor, 'var(--a2ui-sys-color-brand)');
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-brand)',
    );
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-fg'),
      'var(--a2ui-sys-color-brand-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Switch',
        label: 'Feature',
        disabled: false,
        selectionColor: {lightMode: '#123456', darkMode: '#abcdef'},
      },
    ]);

    assert.equal(input.disabled, false);
    assert.equal(labelWrap.getAttribute('data-disabled'), 'false');
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-color'),
      'light-dark(#123456, #abcdef)',
    );
    assert.equal(control.style.getPropertyValue('--a2ui-selection-fg'), '');

    updateComponents([{id: 'root', component: 'Switch', label: 'Feature'}]);
    assert.equal(input.style.accentColor, '');
    assert.equal(control.style.getPropertyValue('--a2ui-selection-color'), '');
  });

  it('renders @checks validation errors and applies @accessibility attributes', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Switch',
          label: 'Accept terms',
          checked: {'@path': '/accepted'},
          '@accessibility': {label: 'Terms agreement switch', description: 'Required to proceed'},
          '@checks': [
            {
              condition: {'@path': '/accepted'},
              message: 'You must accept the terms',
            },
          ],
        },
      ],
      {accepted: false},
    );

    const input = rootEl.querySelector('input[role="switch"]') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;

    assert.equal(input.getAttribute('aria-label'), 'Terms agreement switch');
    assert.equal(input.getAttribute('aria-description'), 'Required to proceed');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'You must accept the terms');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/accepted', true);
    assert.equal(errorEl.hidden, true);
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(input.hasAttribute('aria-describedby'), false);
  });
});
