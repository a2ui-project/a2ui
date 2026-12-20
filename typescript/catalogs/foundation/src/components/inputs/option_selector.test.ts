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

import type {A2uiFoundationOptionSelectorElement} from './option_selector.js';
import {flushTick, type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationOptionSelectorElement', () => {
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

  it('renders single-select native <select> with chevron-down icon, string & object options, two-way binding, and action dispatch', async () => {
    const {rootEl, processor, surfaceId, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Runtime',
          placeholder: 'Choose runtime',
          options: [
            {label: 'Node.js', value: 'node'},
            {label: 'Deno', value: 'deno'},
          ],
          selectedValues: {'@path': '/runtime'},
          action: {event: {name: 'runtime_selected', context: {panel: 'config'}}},
        },
      ],
      {runtime: []},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const labelEl = rootEl.querySelector('label.a2ui-f-label') as HTMLLabelElement;
    const selectWrap = rootEl.querySelector('.a2ui-f-select-wrap') as HTMLDivElement;
    const selectEl = rootEl.querySelector('select') as HTMLSelectElement;
    const multiWrap = rootEl.querySelector('.a2ui-f-select-multi') as HTMLDivElement;
    const chevron = selectWrap.querySelector('svg[data-icon-name="sys-icon-chevron-down"]');

    assert.ok(chevron);
    assert.equal(selectWrap.hidden, false);
    assert.equal(multiWrap.hidden, true);
    assert.equal(labelEl.textContent, 'Runtime');
    assert.equal(labelEl.htmlFor, selectEl.id);
    assert.equal(selectEl.options.length, 3);
    assert.equal(selectEl.options[0].textContent, 'Choose runtime');
    assert.equal(selectEl.options[0].disabled, false);

    // Select an option -> updates selectedValues, keeps placeholder enabled for clearing, dispatches action
    selectEl.value = 'deno';
    selectEl.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.deepEqual(dm.get('/runtime'), ['deno']);
    assert.equal(selectEl.options[0].disabled, false);
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'runtime_selected');
    assert.deepEqual(actions[0]?.context, {panel: 'config'});

    // Selecting placeholder clears back to []
    selectEl.value = '';
    selectEl.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.deepEqual(dm.get('/runtime'), []);

    // Updating to string options reuses existing <option> nodes in place
    const existingOpt1 = selectEl.options[1];
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Runtime',
        options: ['bun', 'node'],
        selectedValues: {'@path': '/runtime'},
      },
    ]);
    assert.equal(selectEl.options[1], existingOpt1);
    assert.equal(selectEl.options[1].value, 'bun');
    assert.equal(selectEl.options[2].value, 'node');
  });

  it('renders multiSelect custom listbox without nested checkbox inputs, toggles options in place, and dispatches action', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Tags',
          multiSelect: true,
          placeholder: 'Pick tags',
          options: [
            {label: 'Alpha', value: 'a'},
            {label: 'Beta', value: 'b'},
            {label: 'Gamma', value: 'g'},
          ],
          selectedValues: {'@path': '/tags'},
          action: {event: {name: 'tags_changed'}},
        },
      ],
      {tags: ['a']},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const selectWrap = rootEl.querySelector('.a2ui-f-select-wrap') as HTMLDivElement;
    const trigger = rootEl.querySelector('button.a2ui-f-select-trigger') as HTMLButtonElement;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;

    assert.equal(selectWrap.hidden, true);
    assert.equal(listbox.id, trigger.getAttribute('aria-controls'));
    assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.getAttribute('aria-multiselectable'), 'true');
    assert.equal(listbox.hidden, true);
    assert.equal(trigger.querySelector('span')?.textContent, 'Alpha');
    assert.ok(trigger.querySelector('svg[data-icon-name="sys-icon-chevron-down"]'));
    assert.equal(listbox.querySelector('input[type="checkbox"]'), null);

    // Open menu
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(listbox.hidden, false);

    const optBtns = Array.from(
      listbox.querySelectorAll('button[role="option"]'),
    ) as HTMLButtonElement[];
    assert.equal(optBtns.length, 3);
    assert.equal(optBtns[0].getAttribute('aria-selected'), 'true');
    assert.equal(optBtns[1].getAttribute('aria-selected'), 'false');
    assert.ok(
      optBtns[0].querySelector('.a2ui-f-option-check svg[data-icon-name="sys-icon-check"]'),
    );
    assert.equal(optBtns[1].querySelector('.a2ui-f-option-check svg'), null);

    // Toggle second option -> preserves option buttons in place and updates trigger text
    optBtns[1].click();
    await flushTick();

    assert.deepEqual(dm.get('/tags'), ['a', 'b']);
    assert.equal(listbox.querySelectorAll('button[role="option"]')[1], optBtns[1]);
    assert.equal(optBtns[1].getAttribute('aria-selected'), 'true');
    assert.equal(optBtns[1].getAttribute('data-selected'), 'true');
    assert.ok(
      optBtns[1].querySelector('.a2ui-f-option-check svg[data-icon-name="sys-icon-check"]'),
    );
    assert.equal(trigger.querySelector('span')?.textContent, 'Alpha, Beta');
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'tags_changed');

    // Toggle first option off -> reverts when empty to placeholder
    optBtns[0].click();
    optBtns[1].click();
    assert.deepEqual(dm.get('/tags'), []);
    assert.equal(trigger.querySelector('span')?.textContent, 'Pick tags');
  });

  it('supports keyboard navigation (ArrowDown, ArrowUp, Home, End), Escape dismissal, and outside-click dismissal', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Column',
          children: ['os', 'outside'],
        },
        {
          id: 'os',
          component: 'OptionSelector',
          multiSelect: true,
          options: [
            {label: 'One', value: '1'},
            {label: 'Two', value: '2'},
            {label: 'Three', value: '3'},
          ],
          selectedValues: {'@path': '/vals'},
        },
        {id: 'outside', component: 'Button', labelText: 'Outside'},
      ],
      {vals: []},
    );

    const trigger = rootEl.querySelector('button.a2ui-f-select-trigger') as HTMLButtonElement;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;
    const opts = Array.from(
      listbox.querySelectorAll('button[role="option"]'),
    ) as HTMLButtonElement[];
    const outsideBtn = rootEl.querySelector('a2ui-foundation-button button') as HTMLButtonElement;

    // ArrowDown on closed trigger opens menu and focuses first option
    trigger.focus();
    trigger.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'ArrowDown'}));
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(listbox.hidden, false);
    assert.equal(env.dom.window.document.activeElement, opts[0]);

    // ArrowDown moves to next option, wraps around from last to first
    listbox.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'ArrowDown'}));
    assert.equal(env.dom.window.document.activeElement, opts[1]);
    listbox.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'End'}));
    assert.equal(env.dom.window.document.activeElement, opts[2]);
    listbox.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'ArrowDown'}));
    assert.equal(env.dom.window.document.activeElement, opts[0]);

    // ArrowUp wraps to last, Home returns to first
    listbox.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'ArrowUp'}));
    assert.equal(env.dom.window.document.activeElement, opts[2]);
    listbox.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Home'}));
    assert.equal(env.dom.window.document.activeElement, opts[0]);

    // Escape closes menu and restores focus to trigger
    env.dom.window.document.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Escape'}),
    );
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);
    assert.equal(env.dom.window.document.activeElement, trigger);

    // Outside click dismisses open menu without restoring focus to trigger
    trigger.click();
    assert.equal(listbox.hidden, false);
    outsideBtn.dispatchEvent(new env.dom.window.MouseEvent('click', {bubbles: true}));
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);
  });

  it('enforces disabled state in single and multiSelect modes and applies selectionColor + @checks validation', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Region',
          multiSelect: true,
          disabled: false,
          selectionColor: 'sys-color-primary',
          options: [
            {label: 'US', value: 'us'},
            {label: 'EU', value: 'eu'},
          ],
          selectedValues: {'@path': '/regions'},
          '@accessibility': {label: 'Region selector'},
          '@checks': [
            {
              condition: {'@call': 'required', args: {value: {'@path': '/regions'}}},
              message: 'Select at least one region.',
            },
          ],
        },
      ],
      {regions: []},
    );

    const fieldEl = rootEl.querySelector('.a2ui-f-field') as HTMLDivElement;
    const trigger = rootEl.querySelector('button.a2ui-f-select-trigger') as HTMLButtonElement;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLDivElement;

    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-selection-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );
    assert.equal(trigger.getAttribute('aria-label'), 'Region selector');
    assert.equal(listbox.getAttribute('aria-label'), 'Region selector');
    assert.equal(listbox.hasAttribute('aria-labelledby'), false);
    assert.equal(trigger.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Select at least one region.');
    assert.ok(trigger.getAttribute('aria-describedby')?.includes(errorEl.id));

    // Open menu, then disable component -> closes open menu and disables trigger
    trigger.click();
    assert.equal(listbox.hidden, false);

    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Region',
        multiSelect: true,
        disabled: true,
        options: [
          {label: 'US', value: 'us'},
          {label: 'EU', value: 'eu'},
        ],
        selectedValues: {'@path': '/regions'},
        '@checks': [
          {
            condition: {'@call': 'required', args: {value: {'@path': '/regions'}}},
            message: 'Select at least one region.',
          },
        ],
      },
    ]);

    assert.equal(trigger.disabled, true);
    assert.equal(listbox.hidden, true);
    assert.equal(listbox.hasAttribute('aria-label'), false);
    assert.equal(fieldEl.style.getPropertyValue('--a2ui-selection-color'), '');

    // Satisfying validation clears errors
    updateData('/regions', ['us']);
    assert.equal(trigger.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, '');

    // Single-select disabled true/false toggles selectEl.disabled and selectWrap data-disabled
    const selectWrap = rootEl.querySelector('.a2ui-f-select-wrap') as HTMLDivElement;
    const selectEl = rootEl.querySelector('select') as HTMLSelectElement;
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Region',
        multiSelect: false,
        disabled: true,
        options: [
          {label: 'US', value: 'us'},
          {label: 'EU', value: 'eu'},
        ],
        selectedValues: {'@path': '/regions'},
      },
    ]);
    assert.equal(selectEl.disabled, true);
    assert.equal(selectWrap.getAttribute('data-disabled'), 'true');

    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Region',
        multiSelect: false,
        disabled: false,
        options: [
          {label: 'US', value: 'us'},
          {label: 'EU', value: 'eu'},
        ],
        selectedValues: {'@path': '/regions'},
      },
    ]);
    assert.equal(selectEl.disabled, false);
    assert.equal(selectWrap.getAttribute('data-disabled'), 'false');
  });

  it('supports Shadow DOM clicks, ArrowUp/Tab keyboard behavior, visibility cleanup, listbox aria-labelledby, duplicate values, and empty-string options', () => {
    const {rootEl, processor, surfaceId, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Tags',
          multiSelect: true,
          options: [
            {label: 'First A', value: 'a'},
            {label: 'Second A', value: 'a'},
            {label: 'Last', value: 'z'},
          ],
          selectedValues: {'@path': '/tags'},
        },
      ],
      {tags: []},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const labelEl = rootEl.querySelector('label.a2ui-f-label') as HTMLLabelElement;
    const trigger = rootEl.querySelector('button.a2ui-f-select-trigger') as HTMLButtonElement;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;

    // Listbox is labelled by labelEl when @accessibility.label is not set
    assert.equal(listbox.getAttribute('aria-labelledby'), labelEl.id);

    // Duplicate option values all render without overwriting
    const optBtns = Array.from(
      listbox.querySelectorAll('button[role="option"]'),
    ) as HTMLButtonElement[];
    assert.equal(optBtns.length, 3);
    assert.equal(optBtns[0].textContent, 'First A');
    assert.equal(optBtns[1].textContent, 'Second A');

    // ArrowUp when closed opens and focuses last enabled option
    trigger.focus();
    trigger.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'ArrowUp'}));
    assert.equal(listbox.hidden, false);
    assert.equal(env.dom.window.document.activeElement, optBtns[2]);

    // Tab closes menu, restores focus to trigger before hiding, and does not prevent default
    const tabEvent = new env.dom.window.KeyboardEvent('keydown', {key: 'Tab', cancelable: true});
    env.dom.window.document.dispatchEvent(tabEvent);
    assert.equal(env.dom.window.document.activeElement, trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);
    assert.equal(tabEvent.defaultPrevented, false);

    // Hiding via visible: false closes open menu cleanly
    trigger.click();
    assert.equal(listbox.hidden, false);
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Tags',
        multiSelect: true,
        visible: false,
        options: [
          {label: 'First A', value: 'a'},
          {label: 'Last', value: 'z'},
        ],
        selectedValues: {'@path': '/tags'},
      },
    ]);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);

    // Mount inside an open ShadowRoot: clicking an option selects it instead of closing prematurely
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Tags',
        multiSelect: true,
        visible: true,
        options: [
          {label: 'Alpha', value: 'a'},
          {label: 'Beta', value: 'b'},
        ],
        selectedValues: {'@path': '/tags'},
      },
    ]);
    const shadowHost = env.dom.window.document.createElement('div');
    env.dom.window.document.body.appendChild(shadowHost);
    const shadowRoot = shadowHost.attachShadow({mode: 'open'});
    shadowRoot.appendChild(rootEl);

    trigger.click();
    assert.equal(listbox.hidden, false);
    const shadowOpts = Array.from(
      listbox.querySelectorAll('button[role="option"]'),
    ) as HTMLButtonElement[];
    shadowOpts[1].dispatchEvent(
      new env.dom.window.MouseEvent('click', {bubbles: true, composed: true}),
    );
    assert.deepEqual(dm.get('/tags'), ['b']);
    assert.equal(listbox.hidden, false);

    // Single-select with explicit "" option does not collide with placeholder
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Choice',
        placeholder: 'Pick one',
        options: [
          {label: 'None (explicit empty)', value: ''},
          {label: 'One', value: '1'},
        ],
        selectedValues: {'@path': '/single'},
      },
    ]);
    const selectEl = rootEl.querySelector('select') as HTMLSelectElement;
    assert.equal(selectEl.options.length, 3);
    assert.notEqual(selectEl.options[0].value, '');
    assert.equal(selectEl.options[1].value, '');
    selectEl.value = '';
    selectEl.dispatchEvent(new env.dom.window.Event('change'));
    assert.deepEqual(dm.get('/single'), ['']);

    shadowHost.remove();
  });

  it('refreshes toggled value when a disambiguated multiSelect option key is reused', () => {
    const {rootEl, processor, surfaceId, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Tags',
          multiSelect: true,
          options: [
            {label: 'First A', value: 'a'},
            {label: 'Second A', value: 'a'},
          ],
          selectedValues: {'@path': '/tags'},
        },
      ],
      {tags: []},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;
    const secondBtnBefore = listbox.querySelectorAll(
      'button[role="option"]',
    )[1] as HTMLButtonElement;

    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Tags',
        multiSelect: true,
        options: [
          {label: 'First A', value: 'a'},
          {label: 'Explicit Hash', value: 'a#1'},
        ],
        selectedValues: {'@path': '/tags'},
      },
    ]);

    const secondBtnAfter = listbox.querySelectorAll(
      'button[role="option"]',
    )[1] as HTMLButtonElement;
    assert.equal(secondBtnAfter, secondBtnBefore);
    assert.equal(secondBtnAfter.getAttribute('data-value'), 'a#1');

    secondBtnAfter.click();
    assert.deepEqual(dm.get('/tags'), ['a#1']);
  });

  it('closes open menu and unregisters document listeners on node = undefined and single-select switch', () => {
    const {rootEl, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'OptionSelector',
          label: 'Tags',
          multiSelect: true,
          options: [
            {label: 'Alpha', value: 'a'},
            {label: 'Beta', value: 'b'},
          ],
          selectedValues: {'@path': '/tags'},
        },
      ],
      {tags: []},
    );

    const trigger = rootEl.querySelector('button.a2ui-f-select-trigger') as HTMLButtonElement;
    const listbox = rootEl.querySelector('[role="listbox"]') as HTMLDivElement;

    // Switching to single-select closes the open menu and resets aria-expanded
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(listbox.hidden, false);

    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Tags',
        multiSelect: false,
        options: [
          {label: 'Alpha', value: 'a'},
          {label: 'Beta', value: 'b'},
        ],
        selectedValues: {'@path': '/tags'},
      },
    ]);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);

    // Re-enable multiSelect, open menu, then clear el.node = undefined while connected
    updateComponents([
      {
        id: 'root',
        component: 'OptionSelector',
        label: 'Tags',
        multiSelect: true,
        options: [
          {label: 'Alpha', value: 'a'},
          {label: 'Beta', value: 'b'},
        ],
        selectedValues: {'@path': '/tags'},
      },
    ]);
    trigger.click();
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(listbox.hidden, false);

    const doc = env.dom.window.document;
    const removedTypes: string[] = [];
    const origRemove = doc.removeEventListener.bind(doc);
    doc.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      removedTypes.push(type);
      origRemove(type, listener, options);
    }) as typeof doc.removeEventListener;

    try {
      (rootEl as A2uiFoundationOptionSelectorElement).node = undefined;
    } finally {
      doc.removeEventListener = origRemove;
    }

    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);
    assert.ok(removedTypes.includes('click'));
    assert.ok(removedTypes.includes('keydown'));
  });
});
