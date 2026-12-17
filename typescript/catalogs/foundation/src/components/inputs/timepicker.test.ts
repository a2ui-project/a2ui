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

describe('Timepicker component', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders dial and input variants, label, placeholder, and is24Hour attribute', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Timepicker', label: 'Start time'},
    ]);

    const labelEl = rootEl.querySelector('label.a2ui-f-label') as HTMLLabelElement;
    const input = rootEl.querySelector('input.a2ui-f-input-wrap') as HTMLInputElement;

    assert.equal(labelEl.hidden, false);
    assert.equal(labelEl.textContent, 'Start time');
    assert.equal(labelEl.htmlFor, input.id);
    assert.equal(input.type, 'time');
    assert.equal(input.placeholder, 'HH:MM');
    assert.equal(input.hasAttribute('data-24hour'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Timepicker',
        variant: 'input',
        placeholder: '14:30',
        is24Hour: true,
      },
    ]);

    assert.equal(labelEl.hidden, true);
    assert.equal(input.type, 'text');
    assert.equal(input.placeholder, '14:30');
    assert.equal(input.getAttribute('data-24hour'), 'true');
  });

  it('updates value via two-way binding, preserves DOM node, and dispatches action on change', async () => {
    const {rootEl, processor, surfaceId, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Timepicker',
          label: 'Alarm',
          value: {'@path': '/alarm'},
          action: {event: {name: 'alarm_set', context: {time: {'@path': '/alarm'}}}},
        },
      ],
      {alarm: '07:30'},
    );

    const input = rootEl.querySelector('input') as HTMLInputElement;
    assert.equal(input.value, '07:30');

    input.value = '08:15';
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/alarm'), '08:15');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'alarm_set');
    assert.deepEqual(actions[0].context, {time: '08:15'});

    updateData('/alarm', '21:00');
    assert.equal(input.value, '21:00');
    assert.equal(rootEl.querySelector('input'), input);
  });

  it('updates value live on input events in text input variant without dispatching action until change', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Timepicker',
          variant: 'input',
          label: 'Alarm',
          value: {'@path': '/alarm'},
          action: {event: {name: 'alarm_set'}},
        },
      ],
      {alarm: ''},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const input = rootEl.querySelector('input') as HTMLInputElement;
    assert.equal(input.type, 'text');

    input.value = '09:45';
    input.dispatchEvent(new env.dom.window.Event('input'));
    await flushTick();
    assert.equal(dm.get('/alarm'), '09:45');
    assert.equal(actions.length, 0);

    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.equal(actions.length, 1);
  });

  it('applies disabled state and selectionColor token/CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Timepicker',
        label: 'Shift',
        disabled: true,
        selectionColor: 'sys-color-primary',
      },
    ]);

    const fieldEl = rootEl.querySelector('.a2ui-f-field') as HTMLElement;
    const input = rootEl.querySelector('input') as HTMLInputElement;

    assert.equal(input.disabled, true);
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'var(--a2ui-sys-color-primary)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Timepicker',
        label: 'Shift',
        disabled: false,
        selectionColor: {lightMode: '#224466', darkMode: '#88aacc'},
      },
    ]);

    assert.equal(input.disabled, false);
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'light-dark(#224466, #88aacc)',
    );

    updateComponents([{id: 'root', component: 'Timepicker', label: 'Shift'}]);
    assert.equal(fieldEl.style.getPropertyValue('--a2ui-focus-color'), '');
  });

  it('displays @checks validation errors and honors @accessibility attributes', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Timepicker',
          label: 'Meeting time',
          value: {'@path': '/time'},
          '@accessibility': {label: 'Meeting start time', description: 'Select local time'},
          '@checks': [
            {
              condition: {'@call': 'required', args: {value: {'@path': '/time'}}},
              message: 'Time is required',
            },
          ],
        },
      ],
      {time: ''},
    );

    const input = rootEl.querySelector('input') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;

    assert.equal(input.getAttribute('aria-label'), 'Meeting start time');
    assert.equal(input.getAttribute('aria-description'), 'Select local time');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Time is required');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/time', '10:00');
    assert.equal(errorEl.hidden, true);
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(input.hasAttribute('aria-describedby'), false);
  });
});
