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

describe('A2uiFoundationCheckboxElement', () => {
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

  it('renders label, checked state, and hides empty label span', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Accept terms',
        checked: true,
      },
    ]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-checkbox');
    const labelWrap = rootEl.querySelector('label.a2ui-f-check-row') as HTMLLabelElement;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const labelSpan = labelWrap.querySelector(
      ':scope > span:not(.a2ui-f-checkbox-control)',
    ) as HTMLSpanElement;
    const mark = rootEl.querySelector('.a2ui-f-checkbox-mark') as HTMLSpanElement;
    assert.ok(input);
    assert.ok(mark);
    assert.equal(mark.getAttribute('aria-hidden'), 'true');
    assert.ok(mark.querySelector('svg[data-icon-name="sys-icon-check"]'));
    assert.equal(input.checked, true);
    assert.equal(input.indeterminate, false);
    assert.equal(input.disabled, false);
    assert.equal(labelSpan.textContent, 'Accept terms');
    assert.equal(labelSpan.hidden, false);

    updateComponents([{id: 'root', component: 'Checkbox', checked: false}]);
    assert.equal(input.checked, false);
    assert.equal(labelSpan.textContent, '');
    assert.equal(labelSpan.hidden, true);
  });

  it('supports two-way checked binding, preserves input DOM node, and dispatches action on change', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Checkbox',
          label: 'Subscribe',
          checked: {'@path': '/subscribed'},
          action: {event: {name: 'subscription_toggled', context: {source: 'settings'}}},
        },
      ],
      {subscribed: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    assert.equal(input.checked, false);

    input.checked = true;
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(dm.get('/subscribed'), true);
    assert.equal(rootEl.querySelector('input[type="checkbox"]'), input);
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'subscription_toggled');
    assert.deepEqual(actions[0]?.context, {source: 'settings'});

    // Reactive data model update reflects in DOM without replacing input element
    dm.set('/subscribed', false);
    assert.equal(input.checked, false);
    assert.equal(rootEl.querySelector('input[type="checkbox"]'), input);
  });

  it('supports indeterminate and disabled states', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Select all',
        indeterminate: true,
        disabled: true,
      },
    ]);

    const labelRow = rootEl.querySelector('label.a2ui-f-check-row') as HTMLLabelElement;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const mark = rootEl.querySelector('.a2ui-f-checkbox-mark') as HTMLSpanElement;

    assert.equal(input.indeterminate, true);
    assert.equal(input.disabled, true);
    assert.equal(labelRow.getAttribute('data-disabled'), 'true');
    assert.ok(mark.querySelector('svg[data-icon-name="sys-icon-minus"]'));

    updateComponents([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Select all',
        indeterminate: false,
        disabled: false,
      },
    ]);

    assert.equal(input.indeterminate, false);
    assert.equal(input.disabled, false);
    assert.equal(labelRow.getAttribute('data-disabled'), 'false');
    const checkIcon = mark.querySelector('svg[data-icon-name="sys-icon-check"]');
    assert.ok(checkIcon);

    // Toggling checked preserves the rendered SVG mark node
    updateComponents([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Select all',
        checked: true,
        indeterminate: false,
        disabled: false,
      },
    ]);
    assert.equal(mark.querySelector('svg[data-icon-name="sys-icon-check"]'), checkIcon);
  });

  it('clears bound indeterminate state on user change', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Checkbox',
          label: 'Select all',
          checked: {'@path': '/all'},
          indeterminate: {'@path': '/mixed'},
        },
      ],
      {all: false, mixed: true},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    assert.equal(input.indeterminate, true);

    input.checked = true;
    input.dispatchEvent(new env.dom.window.Event('change'));
    assert.equal(dm.get('/all'), true);
    assert.equal(dm.get('/mixed'), false);
    assert.equal(input.indeterminate, false);
  });

  it('updates SVG overlay from minus to check when clicking an unbound indeterminate checkbox', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Select all',
        indeterminate: true,
      },
    ]);

    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const mark = rootEl.querySelector('.a2ui-f-checkbox-mark') as HTMLSpanElement;
    assert.equal(input.indeterminate, true);
    assert.ok(mark.querySelector('svg[data-icon-name="sys-icon-minus"]'));

    input.click();
    assert.equal(input.indeterminate, false);
    assert.equal(input.checked, true);
    assert.ok(mark.querySelector('svg[data-icon-name="sys-icon-check"]'));
  });

  it('applies and clears selectionColor for tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Colored',
        selectionColor: 'sys-color-primary',
      },
    ]);

    const control = rootEl.querySelector('.a2ui-f-checkbox-control') as HTMLSpanElement;
    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    assert.equal(input.style.accentColor, 'var(--a2ui-sys-color-primary)');
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Checkbox',
        label: 'Colored',
        selectionColor: {lightMode: '#123456', darkMode: '#abcdef'},
      },
    ]);
    assert.equal(input.style.accentColor, 'light-dark(rgb(18, 52, 86), rgb(171, 205, 239))');
    assert.equal(
      control.style.getPropertyValue('--a2ui-selection-color'),
      'light-dark(#123456, #abcdef)',
    );
    assert.equal(control.style.getPropertyValue('--a2ui-selection-fg'), '');

    updateComponents([{id: 'root', component: 'Checkbox', label: 'Colored'}]);
    assert.equal(input.style.accentColor, '');
    assert.equal(control.style.getPropertyValue('--a2ui-selection-color'), '');
    assert.equal(control.style.getPropertyValue('--a2ui-selection-fg'), '');
  });

  it('displays @checks validation errors with ARIA attributes and clears when valid', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Checkbox',
          label: 'Terms',
          checked: {'@path': '/agreed'},
          '@accessibility': {label: 'Terms agreement'},
          '@checks': [
            {
              condition: {'@path': '/agreed'},
              message: 'You must accept the terms.',
            },
          ],
        },
      ],
      {agreed: false},
    );

    const input = rootEl.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(input.getAttribute('aria-label'), 'Terms agreement');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'You must accept the terms.');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/agreed', true);
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');
    assert.equal(input.getAttribute('aria-describedby')?.includes(errorEl.id) ?? false, false);
  });
});
