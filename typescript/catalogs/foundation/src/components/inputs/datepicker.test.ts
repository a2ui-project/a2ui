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

describe('A2uiFoundationDatepickerElement', () => {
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

  it('renders single picker and input variants with label, placeholder, minDate, maxDate, and disabled', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Datepicker',
        variant: 'picker',
        label: 'Departure',
        value: '2026-06-15',
        minDate: '2026-06-01',
        maxDate: '2026-06-30',
        disabled: true,
      },
    ]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-datepicker');
    const labelEl = rootEl.querySelector('label.a2ui-f-label') as HTMLLabelElement;
    const inputs = rootEl.querySelectorAll('input') as NodeListOf<HTMLInputElement>;
    const startInput = inputs[0];
    const endInput = inputs[1];
    const separator = rootEl.querySelector('.a2ui-f-affix') as HTMLSpanElement;

    assert.equal(labelEl.textContent, 'Departure');
    assert.equal(labelEl.hidden, false);
    assert.equal(labelEl.htmlFor, startInput.id);
    assert.equal(startInput.type, 'date');
    assert.equal(startInput.value, '2026-06-15');
    assert.equal(startInput.placeholder, 'YYYY-MM-DD');
    assert.equal(startInput.min, '2026-06-01');
    assert.equal(startInput.max, '2026-06-30');
    assert.equal(startInput.disabled, true);
    assert.equal(endInput.hidden, true);
    assert.equal(separator.hidden, true);

    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        variant: 'input',
        placeholder: 'MM/DD/YYYY',
        value: '06/15/2026',
        disabled: false,
      },
    ]);

    assert.equal(labelEl.hidden, true);
    assert.equal(startInput.type, 'text');
    assert.equal(startInput.placeholder, 'MM/DD/YYYY');
    assert.equal(startInput.value, '06/15/2026');
    assert.equal(startInput.disabled, false);
    assert.equal(startInput.hasAttribute('min'), false);
    assert.equal(startInput.hasAttribute('max'), false);
    assert.equal(endInput.hidden, true);
    assert.equal(separator.hidden, true);
  });

  it('supports range-picker and range-input variants with two-way value & endDate bindings and action dispatch', async () => {
    const {rootEl, processor, surfaceId, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Datepicker',
          variant: 'range-picker',
          label: 'Trip dates',
          value: {'@path': '/start'},
          endDate: {'@path': '/end'},
          minDate: '2026-01-01',
          maxDate: '2026-12-31',
          action: {event: {name: 'dates_changed', context: {flow: 'booking'}}},
        },
      ],
      {start: '2026-05-01', end: '2026-05-10'},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const inputs = rootEl.querySelectorAll('input') as NodeListOf<HTMLInputElement>;
    const startInput = inputs[0];
    const endInput = inputs[1];
    const separator = rootEl.querySelector('.a2ui-f-affix') as HTMLSpanElement;

    assert.equal(startInput.type, 'date');
    assert.equal(endInput.type, 'date');
    assert.equal(endInput.hidden, false);
    assert.equal(separator.hidden, false);
    assert.equal(separator.textContent, 'to');
    assert.equal(endInput.getAttribute('aria-label'), 'End date');
    assert.equal(endInput.min, '2026-05-01');
    assert.equal(endInput.max, '2026-12-31');
    assert.equal(startInput.value, '2026-05-01');
    assert.equal(endInput.value, '2026-05-10');

    startInput.value = '2026-05-02';
    startInput.dispatchEvent(new env.dom.window.Event('change'));
    assert.equal(endInput.min, '2026-05-02');
    endInput.value = '2026-05-14';
    endInput.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(dm.get('/start'), '2026-05-02');
    assert.equal(dm.get('/end'), '2026-05-14');
    assert.equal(actions.length, 2);
    assert.equal(actions[0]?.name, 'dates_changed');
    assert.deepEqual(actions[1]?.context, {flow: 'booking'});

    // Switch to range-input preserves exact input nodes
    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        variant: 'range-input',
        label: 'Trip dates',
        value: {'@path': '/start'},
        endDate: {'@path': '/end'},
      },
    ]);

    const updatedInputs = rootEl.querySelectorAll('input');
    assert.equal(updatedInputs[0], startInput);
    assert.equal(updatedInputs[1], endInput);
    assert.equal(startInput.type, 'text');
    assert.equal(endInput.type, 'text');
    assert.equal(endInput.hidden, false);
  });

  it('applies and clears selectionColor for tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Datepicker',
        label: 'Due date',
        selectionColor: 'sys-color-brand',
      },
    ]);

    const fieldEl = rootEl.querySelector('.a2ui-f-field') as HTMLDivElement;
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'var(--a2ui-sys-color-brand)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        label: 'Due date',
        selectionColor: {lightMode: '#0055aa', darkMode: '#66aaff'},
      },
    ]);
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'light-dark(#0055aa, #66aaff)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        label: 'Due date',
      },
    ]);
    assert.equal(fieldEl.style.getPropertyValue('--a2ui-focus-color'), '');
  });

  it('renders @checks validation errors and clears them when value becomes valid', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Datepicker',
          label: 'Birth date',
          value: {'@path': '/dob'},
          '@accessibility': {label: 'Birth date input'},
          '@checks': [
            {
              condition: {'@call': 'required', args: {value: {'@path': '/dob'}}},
            },
          ],
        },
      ],
      {dob: ''},
    );

    const startInput = rootEl.querySelector('input') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(startInput.getAttribute('aria-label'), 'Birth date input');
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'This field is required.');
    assert.ok(startInput.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/dob', '1990-01-01');
    assert.equal(startInput.value, '1990-01-01');
    assert.equal(startInput.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');
  });

  it('normalizes ISO datetime values in native picker mode and supports live input binding + minDate/maxDate validation in text mode', () => {
    const {rootEl, processor, surfaceId, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Datepicker',
          variant: 'picker',
          label: 'Event date',
          value: {'@path': '/dt'},
        },
      ],
      {dt: '2026-07-04T15:30:00Z'},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const startInput = rootEl.querySelector('input') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(startInput.type, 'date');
    assert.equal(startInput.value, '2026-07-04');

    // Text mode updates live on input events and validates minDate/maxDate bounds
    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        variant: 'input',
        label: 'Event date',
        value: {'@path': '/dt'},
        minDate: '2026-06-01',
        maxDate: '2026-06-30',
      },
    ]);

    startInput.value = '2026-05-15';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(dm.get('/dt'), '2026-05-15');
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Date must be on or after 2026-06-01.');

    startInput.value = '2026-07-01';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(errorEl.textContent, 'Date must be on or before 2026-06-30.');

    startInput.value = '2026-06-15';
    startInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(startInput.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
  });

  it('validates inverted range-input dates and mirrors aria-invalid and aria-describedby onto endInput', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Datepicker',
          variant: 'range-input',
          label: 'Trip dates',
          value: {'@path': '/start'},
          endDate: {'@path': '/end'},
        },
      ],
      {start: '2026-06-20', end: '2026-06-10'},
    );

    const inputs = rootEl.querySelectorAll('input') as NodeListOf<HTMLInputElement>;
    const startInput = inputs[0];
    const endInput = inputs[1];
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'End date must be on or after start date.');
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-describedby'), errorEl.id);

    // Fixing endDate clears error and ARIA attributes on both inputs.
    endInput.value = '2026-06-25';
    endInput.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');
    assert.equal(startInput.hasAttribute('aria-invalid'), false);
    assert.equal(endInput.hasAttribute('aria-invalid'), false);
    assert.equal(endInput.hasAttribute('aria-describedby'), false);
  });

  it('caps startInput.max to min(maxDate, endDate), preserves endInput.min >= minDate, and validates range-picker bounds and order', () => {
    const {rootEl, updateData, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Datepicker',
          variant: 'range-picker',
          label: 'Stay',
          value: {'@path': '/start'},
          endDate: {'@path': '/end'},
          minDate: '2026-06-01',
          maxDate: '2026-06-30',
        },
      ],
      {start: '2026-06-10', end: '2026-06-20'},
    );

    const inputs = rootEl.querySelectorAll('input') as NodeListOf<HTMLInputElement>;
    const startInput = inputs[0];
    const endInput = inputs[1];
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    // startInput.max is capped to endDate when endDate <= maxDate
    assert.equal(startInput.max, '2026-06-20');
    assert.equal(endInput.min, '2026-06-10');
    assert.equal(errorEl.hidden, true);
    assert.equal(rootEl.hasAttribute('data-invalid'), false);

    // endDate > maxDate caps startInput.max to min(maxDate, endDate) = maxDate and reports bound error
    updateData('/end', '2026-07-05');
    assert.equal(startInput.max, '2026-06-30');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Date must be on or before 2026-06-30.');
    assert.equal(rootEl.hasAttribute('data-invalid'), true);
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-invalid'), 'true');

    // Inverted range-picker dates (value > endDate) report range-order error and ARIA invalid
    updateData('/start', '2026-06-22');
    updateData('/end', '2026-06-15');
    assert.equal(startInput.max, '2026-06-15');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'End date must be on or after start date.');
    assert.equal(rootEl.hasAttribute('data-invalid'), true);
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-describedby'), errorEl.id);

    // value < minDate keeps endInput.min = minDate and reports lower-bound error
    updateData('/start', '2026-05-15');
    updateData('/end', '2026-06-20');
    assert.equal(endInput.min, '2026-06-01');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Date must be on or after 2026-06-01.');

    // endDate < minDate keeps startInput.max >= minDate (does not set max < min)
    updateData('/start', '2026-06-10');
    updateData('/end', '2026-05-10');
    assert.equal(startInput.max, '2026-06-01');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Date must be on or after 2026-06-01.');

    // endDate > maxDate in range-input mode reports upper-bound error
    updateComponents([
      {
        id: 'root',
        component: 'Datepicker',
        variant: 'range-input',
        label: 'Stay',
        value: {'@path': '/start'},
        endDate: {'@path': '/end'},
        minDate: '2026-06-01',
        maxDate: '2026-06-30',
      },
    ]);
    updateData('/end', '2026-07-10');
    assert.equal(startInput.max, '2026-06-30');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Date must be on or before 2026-06-30.');
    assert.equal(startInput.getAttribute('aria-invalid'), 'true');
    assert.equal(endInput.getAttribute('aria-invalid'), 'true');
  });
});
