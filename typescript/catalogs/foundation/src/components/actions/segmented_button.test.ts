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

describe('A2uiFoundationSegmentedButtonElement', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders role="group", options with labelText/fallback/icon/tooltip, and selected checkmarks', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          selectedValues: {'@path': '/view'},
          options: [
            {value: 'day', labelText: 'Day', tooltip: 'Day view'},
            {value: 'week', icon: 'sys-icon-calendar'},
            {value: 'month'},
          ],
        },
      ],
      {view: ['day']},
    );

    const group = rootEl.querySelector('.a2ui-f-segmented') as HTMLDivElement;
    assert.ok(group);
    assert.equal(group.getAttribute('role'), 'group');

    const btns = Array.from(group.querySelectorAll('.a2ui-f-segment-btn')) as HTMLButtonElement[];
    assert.equal(btns.length, 3);

    // Selected option without explicit icon shows check icon at 14px.
    assert.equal(btns[0].getAttribute('data-value'), 'day');
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[0].title, 'Day view');
    assert.equal(btns[0].querySelector('span')?.textContent, 'Day');
    const checkSvg = btns[0].querySelector('svg[data-icon-name="sys-icon-check"]');
    assert.ok(checkSvg);
    assert.equal(checkSvg.getAttribute('width'), '14');

    // Icon-only option renders icon at 16px without text span and sets humanized aria-label.
    assert.equal(btns[1].getAttribute('data-value'), 'week');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].hasAttribute('title'), false);
    assert.equal(btns[1].querySelector('span'), null);
    assert.equal(btns[1].getAttribute('aria-label'), 'calendar');
    const calSvg = btns[1].querySelector('svg[data-icon-name="sys-icon-calendar"]');
    assert.ok(calSvg);
    assert.equal(calSvg.getAttribute('width'), '16');

    // Unselected option without icon renders only its label span.
    assert.equal(btns[2].getAttribute('data-value'), 'month');
    assert.equal(btns[2].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[2].querySelector('svg'), null);
    assert.equal(btns[2].querySelector('span')?.textContent, 'month');
  });

  it('handles single-select two-way binding and action dispatch', async () => {
    const {rootEl, surfaceId, processor, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          selectedValues: {'@path': '/sort'},
          action: {event: {name: 'sort_changed'}},
          options: [
            {value: 'name', labelText: 'Name'},
            {value: 'date', labelText: 'Date'},
          ],
        },
      ],
      {sort: ['name']},
    );

    const btns = Array.from(rootEl.querySelectorAll('.a2ui-f-segment-btn')) as HTMLButtonElement[];
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');

    btns[1].click();
    await flushTick();

    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/sort'), ['date']);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'sort_changed');

    // Clicking already-selected option in single-select keeps [val].
    btns[1].click();
    await flushTick();
    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/sort'), ['date']);
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
    assert.equal(actions.length, 2);

    // External data model update reflects in aria-pressed and checkmark.
    updateData('/sort', ['name']);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.ok(btns[0].querySelector('svg[data-icon-name="sys-icon-check"]'));
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].querySelector('svg[data-icon-name="sys-icon-check"]'), null);
  });

  it('handles multiSelect toggling in two-way selectedValues binding', async () => {
    const {rootEl, surfaceId, processor, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          multiSelect: true,
          selectedValues: {'@path': '/formats'},
          action: {event: {name: 'formats_changed'}},
          options: [
            {value: 'bold', labelText: 'Bold'},
            {value: 'italic', labelText: 'Italic'},
            {value: 'underline', labelText: 'Underline'},
          ],
        },
      ],
      {formats: ['bold']},
    );

    const btns = Array.from(rootEl.querySelectorAll('.a2ui-f-segment-btn')) as HTMLButtonElement[];
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');

    btns[1].click();
    await flushTick();
    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/formats'), [
      'bold',
      'italic',
    ]);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
    assert.equal(actions.length, 1);

    btns[0].click();
    await flushTick();
    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/formats'), ['italic']);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
    assert.equal(actions.length, 2);
  });

  it('preserves <button> DOM elements in place across selection and option updates', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          selectedValues: {'@path': '/tab'},
          options: [
            {value: 'a', labelText: 'Alpha'},
            {value: 'b', labelText: 'Beta'},
            {value: 'c', labelText: 'Gamma'},
          ],
        },
      ],
      {tab: ['a']},
    );

    const group = rootEl.querySelector('.a2ui-f-segmented') as HTMLDivElement;
    const initialBtns = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    const btnA = initialBtns[0];
    const btnB = initialBtns[1];
    const btnC = initialBtns[2];

    // Selection update keeps exact button references.
    updateData('/tab', ['b']);
    const afterSelect = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    assert.strictEqual(afterSelect[0], btnA);
    assert.strictEqual(afterSelect[1], btnB);
    assert.strictEqual(afterSelect[2], btnC);

    // Reordering, updating labels, removing 'a', and adding 'd' preserves 'b' and 'c'.
    updateComponents([
      {
        id: 'root',
        component: 'SegmentedButton',
        selectedValues: {'@path': '/tab'},
        options: [
          {value: 'c', labelText: 'Gamma Updated'},
          {value: 'b', labelText: 'Beta Updated', tooltip: 'Beta tip'},
          {value: 'd', labelText: 'Delta'},
        ],
      },
    ]);

    const afterReconcile = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    assert.equal(afterReconcile.length, 3);
    assert.strictEqual(afterReconcile[0], btnC);
    assert.strictEqual(afterReconcile[1], btnB);
    assert.equal(afterReconcile[0].querySelector('span')?.textContent, 'Gamma Updated');
    assert.equal(afterReconcile[1].title, 'Beta tip');
    assert.equal(afterReconcile[2].getAttribute('data-value'), 'd');
    assert.equal(btnA.isConnected, false);
  });

  it('applies selectionColor token and clears stale --a2ui-selection-fg when switching to CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'SegmentedButton',
        selectionColor: 'sys-color-primary',
        options: [{value: 'one', labelText: 'One'}],
      },
    ]);

    const group = rootEl.querySelector('.a2ui-f-segmented') as HTMLDivElement;
    assert.equal(
      group.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(
      group.style.getPropertyValue('--a2ui-selection-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'SegmentedButton',
        selectionColor: {lightMode: '#0055aa', darkMode: '#55aaff'},
        options: [{value: 'one', labelText: 'One'}],
      },
    ]);
    assert.equal(
      group.style.getPropertyValue('--a2ui-selection-color'),
      'light-dark(#0055aa, #55aaff)',
    );
    assert.equal(group.style.getPropertyValue('--a2ui-selection-fg'), '');

    updateComponents([
      {
        id: 'root',
        component: 'SegmentedButton',
        options: [{value: 'one', labelText: 'One'}],
      },
    ]);
    assert.equal(group.style.getPropertyValue('--a2ui-selection-color'), '');
    assert.equal(group.style.getPropertyValue('--a2ui-selection-fg'), '');
  });

  it('disables all buttons when disabled is true and applies @accessibility to role="group"', async () => {
    const {rootEl, surfaceId, processor, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          disabled: true,
          selectedValues: {'@path': '/mode'},
          action: {event: {name: 'mode_changed'}},
          '@accessibility': {label: 'View mode', description: 'Select calendar granularity'},
          options: [
            {value: 'day', labelText: 'Day'},
            {value: 'week', labelText: 'Week'},
          ],
        },
      ],
      {mode: ['day']},
    );

    const group = rootEl.querySelector('.a2ui-f-segmented') as HTMLDivElement;
    assert.equal(group.getAttribute('aria-label'), 'View mode');
    assert.equal(group.getAttribute('aria-description'), 'Select calendar granularity');

    const btns = Array.from(group.querySelectorAll('button')) as HTMLButtonElement[];
    assert.equal(btns[0].disabled, true);
    assert.equal(btns[1].disabled, true);

    btns[1].dispatchEvent(new env.dom.window.MouseEvent('click', {bubbles: true}));
    await flushTick();

    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/mode'), ['day']);
    assert.equal(actions.length, 0);
  });

  it('supports icon-only segments with tooltip aria-label, skips null entries, and preserves duplicate values', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          options: {'@path': '/opts'},
        },
      ],
      {
        opts: [
          {value: 'grid', icon: 'sys-icon-grid', tooltip: 'Grid view'},
          null,
          {value: 'dup', labelText: 'First'},
          {value: 'dup', labelText: 'Second'},
        ],
      },
    );

    const btns = Array.from(rootEl.querySelectorAll('.a2ui-f-segment-btn')) as HTMLButtonElement[];
    assert.equal(btns.length, 3);

    // Icon-only segment uses tooltip as aria-label and renders no text span.
    assert.equal(btns[0].querySelector('span'), null);
    assert.equal(btns[0].getAttribute('aria-label'), 'Grid view');
    assert.equal(btns[0].title, 'Grid view');

    // Duplicate values render distinct buttons without dropping either entry.
    assert.equal(btns[1].getAttribute('data-value'), 'dup');
    assert.equal(btns[1].querySelector('span')?.textContent, 'First');
    assert.equal(btns[2].getAttribute('data-value'), 'dup');
    assert.equal(btns[2].querySelector('span')?.textContent, 'Second');
  });

  it('updates data-value and dispatches the new value when a disambiguated button is reused for a literal key', async () => {
    const {rootEl, surfaceId, processor, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'SegmentedButton',
          selectedValues: {'@path': '/selected'},
          options: {'@path': '/opts'},
        },
      ],
      {
        selected: [],
        opts: [
          {value: 'a', labelText: 'First A'},
          {value: 'a', labelText: 'Second A'},
        ],
      },
    );

    const initialBtns = Array.from(
      rootEl.querySelectorAll('.a2ui-f-segment-btn'),
    ) as HTMLButtonElement[];
    assert.equal(initialBtns.length, 2);
    const secondBtn = initialBtns[1];
    assert.equal(secondBtn.getAttribute('data-value'), 'a');

    // Second option's disambiguated key was 'a#1'; now update options to ['a', 'a#1']
    // so the second button is reused under key 'a#1' with value 'a#1'.
    updateData('/opts', [
      {value: 'a', labelText: 'First A'},
      {value: 'a#1', labelText: 'Literal A#1'},
    ]);

    const updatedBtns = Array.from(
      rootEl.querySelectorAll('.a2ui-f-segment-btn'),
    ) as HTMLButtonElement[];
    assert.strictEqual(updatedBtns[1], secondBtn);
    assert.equal(secondBtn.getAttribute('data-value'), 'a#1');

    secondBtn.click();
    await flushTick();
    assert.deepEqual(processor.model.getSurface(surfaceId)!.dataModel.get('/selected'), ['a#1']);
  });
});
