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

describe('TextField component', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders outlined and filled variants, label, required indicator, focusColor, and containerShape', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'TextField',
        label: 'Email',
        placeholder: 'you@example.com',
        showRequiredIndicator: true,
        focusColor: 'sys-color-primary',
        containerShape: 'sys-shape-medium',
      },
    ]);

    const fieldEl = rootEl.querySelector('.a2ui-f-field') as HTMLElement;
    const labelEl = rootEl.querySelector('label.a2ui-f-label') as HTMLLabelElement;
    const requiredSpan = rootEl.querySelector('.a2ui-f-required') as HTMLElement;
    const wrap = rootEl.querySelector('.a2ui-f-input-wrap') as HTMLElement;
    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;

    assert.equal(wrap.getAttribute('data-variant'), 'outlined');
    assert.equal(labelEl.hidden, false);
    assert.equal(labelEl.htmlFor, input.id);
    assert.equal(requiredSpan.hidden, false);
    assert.equal(requiredSpan.getAttribute('aria-hidden'), 'true');
    assert.equal(input.required, true);
    assert.equal(input.placeholder, 'you@example.com');
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-field-radius'),
      'var(--a2ui-sys-shape-medium)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        variant: 'filled',
        focusColor: {lightMode: '#111111', darkMode: '#eeeeee'},
      },
    ]);

    assert.equal(wrap.getAttribute('data-variant'), 'filled');
    assert.equal(labelEl.hidden, true);
    assert.equal(requiredSpan.hidden, true);
    assert.equal(input.required, false);
    assert.equal(
      fieldEl.style.getPropertyValue('--a2ui-focus-color'),
      'light-dark(#111111, #eeeeee)',
    );
    assert.equal(fieldEl.style.getPropertyValue('--a2ui-field-radius'), '');
  });

  it('switches cleanly between single-line input and multiline textarea with rows clamping', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          label: 'Bio',
          value: {'@path': '/bio'},
          '@accessibility': {label: 'Biography input'},
        },
      ],
      {bio: 'Hello world'},
    );

    const wrap = rootEl.querySelector('.a2ui-f-input-wrap') as HTMLElement;
    assert.equal(wrap.getAttribute('data-multiline'), 'false');
    const singleInput = wrap.querySelector('input.a2ui-f-control') as HTMLInputElement;
    assert.ok(singleInput);
    assert.equal(singleInput.getAttribute('aria-label'), 'Biography input');
    assert.equal(wrap.querySelector('textarea.a2ui-f-control'), null);

    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Bio',
        multiline: true,
        rows: 50,
        value: {'@path': '/bio'},
        '@accessibility': {label: 'Biography input'},
      },
    ]);

    assert.equal(wrap.getAttribute('data-multiline'), 'true');
    assert.equal(wrap.querySelector('input.a2ui-f-control'), null);
    const textarea = wrap.querySelector('textarea.a2ui-f-control') as HTMLTextAreaElement;
    assert.ok(textarea);
    assert.equal(textarea.value, 'Hello world');
    assert.equal(textarea.rows, 20);
    assert.equal(textarea.getAttribute('aria-label'), 'Biography input');

    // rows > 1 also activates multiline even without explicit multiline: true
    updateComponents([
      {id: 'root', component: 'TextField', label: 'Bio', rows: 4, value: {'@path': '/bio'}},
    ]);
    assert.equal(wrap.getAttribute('data-multiline'), 'true');
    assert.equal((wrap.querySelector('textarea.a2ui-f-control') as HTMLTextAreaElement).rows, 4);

    // Non-finite rows (NaN from data binding) falls back to default 3 rows
    updateData('/rows', Number.NaN);
    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Bio',
        multiline: true,
        rows: {'@path': '/rows'},
        value: {'@path': '/bio'},
      },
    ]);
    assert.equal(wrap.getAttribute('data-multiline'), 'true');
    assert.equal((wrap.querySelector('textarea.a2ui-f-control') as HTMLTextAreaElement).rows, 3);

    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Bio',
        multiline: false,
        value: {'@path': '/bio'},
      },
    ]);
    assert.equal(wrap.getAttribute('data-multiline'), 'false');
    assert.ok(wrap.querySelector('input.a2ui-f-control'));
    assert.equal(wrap.querySelector('textarea.a2ui-f-control'), null);
  });

  it('renders leadingIcon, trailingIcon, prefixText, and suffixText in distinct affix slots', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'TextField',
        leadingIcon: 'sys-icon-link',
        prefixText: 'https://',
        suffixText: '.dev',
        trailingIcon: 'sys-icon-check',
      },
    ]);

    const wrap = rootEl.querySelector('.a2ui-f-input-wrap') as HTMLElement;
    const iconAffixes = wrap.querySelectorAll('.a2ui-f-affix-icon');
    const textAffixes = wrap.querySelectorAll('.a2ui-f-affix-text');

    assert.equal(iconAffixes.length, 2);
    assert.equal((iconAffixes[0] as HTMLElement).hidden, false);
    assert.ok(iconAffixes[0].querySelector('svg[data-icon-name="sys-icon-link"]'));
    assert.equal((iconAffixes[1] as HTMLElement).hidden, false);
    assert.ok(iconAffixes[1].querySelector('svg[data-icon-name="sys-icon-check"]'));

    assert.equal(textAffixes.length, 2);
    assert.equal((textAffixes[0] as HTMLElement).hidden, false);
    assert.equal(textAffixes[0].textContent, 'https://');
    assert.equal((textAffixes[1] as HTMLElement).hidden, false);
    assert.equal(textAffixes[1].textContent, '.dev');

    updateComponents([{id: 'root', component: 'TextField'}]);
    assert.equal((iconAffixes[0] as HTMLElement).hidden, true);
    assert.equal((iconAffixes[1] as HTMLElement).hidden, true);
    assert.equal((textAffixes[0] as HTMLElement).hidden, true);
    assert.equal((textAffixes[1] as HTMLElement).hidden, true);
  });

  it('applies input type, maxLength, disabled, and readOnly attributes', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'TextField',
        type: 'email',
        maxLength: 32,
        disabled: true,
        readOnly: true,
      },
    ]);

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    assert.equal(input.type, 'email');
    assert.equal(input.maxLength, 32);
    assert.equal(input.disabled, true);
    assert.equal(input.readOnly, true);

    updateComponents([{id: 'root', component: 'TextField', type: 'url'}]);
    assert.equal(input.type, 'url');
    assert.equal(input.hasAttribute('maxlength'), false);
    assert.equal(input.disabled, false);
    assert.equal(input.readOnly, false);
  });

  it('preserves input DOM node and focus across typing and dispatches action on change or single-line Enter', async () => {
    const {rootEl, processor, surfaceId, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          value: {'@path': '/name'},
          action: {event: {name: 'submit_name', context: {value: {'@path': '/name'}}}},
        },
      ],
      {name: ''},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    input.focus();
    assert.equal(env.dom.window.document.activeElement, input);

    input.value = 'Ada';
    input.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/name'), 'Ada');
    assert.equal(rootEl.querySelector('input.a2ui-f-control'), input);
    assert.equal(env.dom.window.document.activeElement, input);
    await flushTick();
    assert.equal(actions.length, 0);

    input.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter'}));
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'submit_name');
    assert.deepEqual(actions[0].context, {value: 'Ada'});

    // Immediate blur/change with the same committed value does not double-dispatch
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.equal(actions.length, 1);

    // Subsequent edit + change dispatches normally
    input.value = 'Ada Lovelace';
    input.dispatchEvent(new env.dom.window.Event('input'));
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();
    assert.equal(actions.length, 2);

    // IME composing Enter does not dispatch
    input.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', isComposing: true}),
    );
    await flushTick();
    assert.equal(actions.length, 2);

    // readOnly Enter does not dispatch
    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        readOnly: true,
        value: {'@path': '/name'},
        action: {event: {name: 'submit_name'}},
      },
    ]);
    input.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter'}));
    await flushTick();
    assert.equal(actions.length, 2);

    // Enter inside multiline textarea does not submit action
    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        multiline: true,
        value: {'@path': '/name'},
        action: {event: {name: 'submit_name'}},
      },
    ]);
    const textarea = rootEl.querySelector('textarea.a2ui-f-control') as HTMLTextAreaElement;
    textarea.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter'}));
    await flushTick();
    assert.equal(actions.length, 2);
  });

  it('handles validationRegexp, errorText, @checks, aria-invalid, and aria-describedby recovery', () => {
    const {rootEl, updateData, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          label: 'Slug',
          helperText: 'Lowercase letters only',
          validationRegexp: '^[a-z]+$',
          value: {'@path': '/slug'},
        },
      ],
      {slug: ''},
    );

    const wrap = rootEl.querySelector('.a2ui-f-input-wrap') as HTMLElement;
    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const helperEl = rootEl.querySelector('.a2ui-f-helper') as HTMLElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;

    // Empty value does not trigger validationRegexp error; helper is linked
    assert.equal(wrap.getAttribute('data-invalid'), 'false');
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(helperEl.hidden, false);
    assert.equal(errorEl.hidden, true);
    assert.ok(input.getAttribute('aria-describedby')?.includes(helperEl.id));

    // Invalid regex match sets aria-invalid, hides helper, links errorEl
    updateData('/slug', 'BAD123');
    assert.equal(wrap.getAttribute('data-invalid'), 'true');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(helperEl.hidden, true);
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Value does not match expected format.');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));
    assert.equal(input.getAttribute('aria-describedby')?.includes(helperEl.id), false);

    // Recovery clears aria-invalid and restores helper aria-describedby
    updateData('/slug', 'valid');
    assert.equal(wrap.getAttribute('data-invalid'), 'false');
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(helperEl.hidden, false);
    assert.equal(errorEl.hidden, true);
    assert.ok(input.getAttribute('aria-describedby')?.includes(helperEl.id));
    assert.equal(input.getAttribute('aria-describedby')?.includes(errorEl.id), false);

    // Explicit errorText and @checks integration
    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Slug',
        errorText: 'Server rejected slug',
        value: {'@path': '/slug'},
      },
    ]);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.textContent, 'Server rejected slug');

    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Slug',
        value: {'@path': '/slug'},
        '@checks': [
          {
            condition: {'@call': 'required', args: {value: {'@path': '/slug'}}},
            message: 'Slug is required',
          },
        ],
      },
    ]);
    updateData('/slug', '');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.textContent, 'Slug is required');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/slug', 'ok');
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(input.hasAttribute('aria-describedby'), false);

    // When @checks transitions invalid -> valid while validationRegexp/errorText is still active,
    // aria-invalid="true" and aria-describedby containing errorEl.id remain intact.
    updateComponents([
      {
        id: 'root',
        component: 'TextField',
        label: 'Slug',
        validationRegexp: '^[a-z]+$',
        value: {'@path': '/slug'},
        '@checks': [
          {
            condition: {'@call': 'required', args: {value: {'@path': '/slug'}}},
            message: 'Slug is required',
          },
        ],
      },
    ]);
    updateData('/slug', '');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));

    updateData('/slug', 'BAD123');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.ok(input.getAttribute('aria-describedby')?.includes(errorEl.id));
    assert.equal(errorEl.textContent, 'Value does not match expected format.');
  });

  it('ignores unsafe ReDoS validationRegexp patterns via analyzeRegex guard', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          label: 'Pattern',
          validationRegexp: '(a+)+$',
          value: {'@path': '/val'},
        },
      ],
      {val: 'aaaaaaaaaaaaaaaaaaaaaaaa!'},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;
    assert.equal(input.hasAttribute('aria-invalid'), false);
    assert.equal(errorEl.hidden, true);
  });

  it('rejects values exceeding 4096 code points against validationRegexp safely', () => {
    const {rootEl} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          label: 'Notes',
          validationRegexp: '^[a-z]+$',
          value: {'@path': '/val'},
        },
      ],
      {val: 'a'.repeat(4097)},
    );

    const wrap = rootEl.querySelector('.a2ui-f-input-wrap') as HTMLElement;
    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const errorEl = rootEl.querySelector('.a2ui-f-error') as HTMLElement;
    assert.equal(wrap.getAttribute('data-invalid'), 'true');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, 'Value does not match expected format.');
  });

  it('syncs data model on programmatic change without a preceding input before dispatching action', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'TextField',
          value: {'@path': '/name'},
          action: {event: {name: 'save_name', context: {name: {'@path': '/name'}}}},
        },
      ],
      {name: 'Initial'},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    input.value = 'Grace Hopper';
    input.dispatchEvent(new env.dom.window.Event('change'));
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/name'), 'Grace Hopper');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'save_name');
    assert.deepEqual(actions[0].context, {name: 'Grace Hopper'});
  });
});
