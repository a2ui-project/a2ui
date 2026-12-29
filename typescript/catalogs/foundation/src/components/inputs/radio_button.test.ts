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

describe('A2uiFoundationRadioButtonElement', () => {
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

  it('renders label, radiogroup ARIA linkage, and options', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Billing cycle',
        value: 'monthly',
        options: [
          {label: 'Monthly', value: 'monthly'},
          {label: 'Annual', value: 'annual'},
        ],
      },
    ]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-radio-button');
    const labelEl = rootEl.querySelector('.a2ui-f-label') as HTMLDivElement;
    const groupEl = rootEl.querySelector('[role="radiogroup"]') as HTMLDivElement;
    const inputs = rootEl.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    const spans = rootEl.querySelectorAll('label.a2ui-f-check-row span');

    assert.equal(labelEl.textContent, 'Billing cycle');
    assert.equal(labelEl.hidden, false);
    assert.equal(groupEl.getAttribute('aria-labelledby'), labelEl.id);
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].checked, true);
    assert.equal(inputs[1].checked, false);
    assert.equal(inputs[0].name, inputs[1].name);
    assert.equal(spans[0].textContent, 'Monthly');
    assert.equal(spans[1].textContent, 'Annual');

    // Empty label hides labelEl and removes aria-labelledby
    updateComponents([
      {
        id: 'root',
        component: 'RadioButton',
        value: 'annual',
        options: [
          {label: 'Monthly', value: 'monthly'},
          {label: 'Annual', value: 'annual'},
        ],
      },
    ]);
    assert.equal(labelEl.hidden, true);
    assert.equal(groupEl.hasAttribute('aria-labelledby'), false);
    assert.equal(inputs[0].checked, false);
    assert.equal(inputs[1].checked, true);
  });

  it('supports two-way value binding, preserves <input type="radio"> DOM nodes, and dispatches action', async () => {
    const {rootEl, processor, surfaceId, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'RadioButton',
          label: 'Size',
          value: {'@path': '/size'},
          options: [
            {label: 'Small', value: 'sm'},
            {label: 'Medium', value: 'md'},
            {label: 'Large', value: 'lg'},
          ],
          action: {event: {name: 'size_changed', context: {unit: 'us'}}},
        },
      ],
      {size: 'sm'},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const inputsBefore = Array.from(
      rootEl.querySelectorAll('input[type="radio"]'),
    ) as HTMLInputElement[];

    inputsBefore[2].checked = true;
    inputsBefore[2].dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(dm.get('/size'), 'lg');
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'size_changed');
    assert.deepEqual(actions[0]?.context, {unit: 'us'});

    const inputsAfter = Array.from(
      rootEl.querySelectorAll('input[type="radio"]'),
    ) as HTMLInputElement[];
    assert.equal(inputsAfter[0], inputsBefore[0]);
    assert.equal(inputsAfter[1], inputsBefore[1]);
    assert.equal(inputsAfter[2], inputsBefore[2]);
    assert.equal(inputsAfter[0].checked, false);
    assert.equal(inputsAfter[2].checked, true);

    // Updating options removes dropped options and preserves surviving ones
    updateComponents([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Size',
        value: {'@path': '/size'},
        options: [
          {label: 'Small (S)', value: 'sm'},
          {label: 'Large (L)', value: 'lg'},
        ],
      },
    ]);
    const pruned = Array.from(rootEl.querySelectorAll('input[type="radio"]'));
    assert.equal(pruned.length, 2);
    assert.equal(pruned[0], inputsBefore[0]);
    assert.equal(pruned[1], inputsBefore[2]);
  });

  it('supports disabled and selectionColor (token and CustomColor)', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Color',
        value: 'a',
        disabled: true,
        selectionColor: 'sys-color-primary',
        options: [
          {label: 'A', value: 'a'},
          {label: 'B', value: 'b'},
        ],
      },
    ]);

    const groupEl = rootEl.querySelector('[role="radiogroup"]') as HTMLDivElement;
    const rows = rootEl.querySelectorAll('label.a2ui-f-check-row');
    const inputs = rootEl.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    for (const row of rows) {
      assert.equal(row.getAttribute('data-disabled'), 'true');
    }
    for (const input of inputs) {
      assert.equal(input.disabled, true);
    }
    assert.equal(groupEl.style.accentColor, 'var(--a2ui-sys-color-primary)');
    assert.equal(
      groupEl.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-primary)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Color',
        value: 'a',
        disabled: false,
        selectionColor: {lightMode: '#aa2244'},
        options: [
          {label: 'A', value: 'a'},
          {label: 'B', value: 'b'},
        ],
      },
    ]);

    assert.equal(rows[0].getAttribute('data-disabled'), 'false');
    assert.equal(inputs[0].disabled, false);
    assert.equal(groupEl.style.accentColor, 'rgb(170, 34, 68)');
    assert.equal(groupEl.style.getPropertyValue('--a2ui-selection-color'), '#aa2244');

    updateComponents([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Color',
        value: 'a',
        options: [
          {label: 'A', value: 'a'},
          {label: 'B', value: 'b'},
        ],
      },
    ]);
    assert.equal(groupEl.style.accentColor, '');
    assert.equal(groupEl.style.getPropertyValue('--a2ui-selection-color'), '');
  });

  it('displays @checks validation errors on radiogroup and clears them when valid', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'RadioButton',
          label: 'Plan',
          value: {'@path': '/plan'},
          options: [
            {label: 'Free', value: 'free'},
            {label: 'Pro', value: 'pro'},
          ],
          '@accessibility': {label: 'Choose a plan'},
          '@checks': [
            {
              condition: {'@call': 'required', args: {value: {'@path': '/plan'}}},
            },
          ],
        },
      ],
      {plan: ''},
    );

    const groupEl = rootEl.querySelector('[role="radiogroup"]') as HTMLDivElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(groupEl.getAttribute('aria-label'), 'Choose a plan');
    assert.equal(groupEl.hasAttribute('aria-labelledby'), false);
    assert.equal(groupEl.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'This field is required.');
    assert.ok(groupEl.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/plan', 'pro');
    assert.equal(groupEl.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');
  });

  it('preserves all rows when options have duplicate values', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Duplicates',
        value: 'same',
        options: [
          {label: 'First', value: 'same'},
          {label: 'Second', value: 'same'},
        ],
      },
    ]);

    const inputs = rootEl.querySelectorAll('input[type="radio"]');
    const spans = rootEl.querySelectorAll('label.a2ui-f-check-row span');
    assert.equal(inputs.length, 2);
    assert.equal(spans[0].textContent, 'First');
    assert.equal(spans[1].textContent, 'Second');
  });

  it('skips null and array entries in bound options', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'RadioButton',
          label: 'Choice',
          value: 'ok',
          options: {'@path': '/opts'},
        },
      ],
      {
        opts: [null, ['bad'], {label: 'Valid', value: 'ok'}, undefined, 42],
      },
    );

    const inputs = rootEl.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    const spans = rootEl.querySelectorAll('label.a2ui-f-check-row span');
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].value, 'ok');
    assert.equal(inputs[0].checked, true);
    assert.equal(spans[0].textContent, 'Valid');
  });

  it('leaves an explicit empty-string option unchecked when value binding is unset', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'RadioButton',
          label: 'Filter',
          value: {'@path': '/filter'},
          options: [
            {label: 'None', value: ''},
            {label: 'Active', value: 'active'},
          ],
        },
      ],
      {},
    );

    const inputs = rootEl.querySelectorAll('input[type="radio"]') as NodeListOf<HTMLInputElement>;
    assert.equal(inputs[0].checked, false);
    assert.equal(inputs[1].checked, false);

    updateData('/filter', '');
    assert.equal(inputs[0].checked, true);
    assert.equal(inputs[1].checked, false);
  });

  it('refreshes submitted value when a disambiguated row key is reused for a new option value', () => {
    const {rootEl, processor, surfaceId, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'RadioButton',
          label: 'Items',
          value: {'@path': '/selected'},
          options: [
            {label: 'First A', value: 'a'},
            {label: 'Second A', value: 'a'},
          ],
        },
      ],
      {selected: ''},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const secondInputBefore = rootEl.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement;

    // Key 'a#1' was previously created for the duplicate value 'a'; now 'a#1' is an explicit value.
    updateComponents([
      {
        id: 'root',
        component: 'RadioButton',
        label: 'Items',
        value: {'@path': '/selected'},
        options: [
          {label: 'First A', value: 'a'},
          {label: 'Explicit Hash', value: 'a#1'},
        ],
      },
    ]);

    const secondInputAfter = rootEl.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement;
    assert.equal(secondInputAfter, secondInputBefore);
    assert.equal(secondInputAfter.value, 'a#1');

    secondInputAfter.checked = true;
    secondInputAfter.dispatchEvent(new env.dom.window.Event('change'));
    assert.equal(dm.get('/selected'), 'a#1');
  });
});
