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

import {SearchComponentApi} from '../../v1/generated_apis.js';
import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

let env: FoundationTestEnv;

describe('Search component', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders defaults with search role, placeholder, leading search icon, and hidden trailing button', () => {
    const {rootEl} = env.mountSurface([{id: 'root', component: 'Search'}]);

    const wrap = rootEl.querySelector('.a2ui-f-search-wrap') as HTMLElement;
    const input = rootEl.querySelector('input[type="search"].a2ui-f-control') as HTMLInputElement;
    const leadingSlot = rootEl.querySelector('.a2ui-f-affix') as HTMLElement;
    const leadingIcon = leadingSlot.querySelector('svg[data-icon-name="sys-icon-search"]');
    const trailingBtn = rootEl.querySelector('button.a2ui-f-icon-btn') as HTMLButtonElement;

    assert.equal(wrap.getAttribute('role'), 'search');
    assert.equal(input.placeholder, 'Search...');
    assert.equal(input.getAttribute('aria-label'), 'Search');
    assert.equal(leadingSlot.hidden, false);
    assert.ok(leadingIcon);
    assert.equal(trailingBtn.hidden, true);
  });

  it('applies supportingText placeholder, leadingIcon, trailingIcon, containerColor, and containerShape', () => {
    const {rootEl, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Search',
          supportingText: 'Filter widgets...',
          leadingIcon: 'sys-icon-sliders',
          trailingIcon: 'sys-icon-arrow-right',
          containerColor: 'sys-color-surface-muted',
          containerShape: 'sys-shape-full',
        },
      ],
      {emptyIcon: ''},
    );

    const wrap = rootEl.querySelector('.a2ui-f-search-wrap') as HTMLElement;
    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const leadingSlot = rootEl.querySelector('.a2ui-f-affix') as HTMLElement;
    const trailingBtn = rootEl.querySelector('button.a2ui-f-icon-btn') as HTMLButtonElement;

    assert.equal(input.placeholder, 'Filter widgets...');
    assert.ok(leadingSlot.querySelector('svg[data-icon-name="sys-icon-sliders"]'));
    assert.equal(trailingBtn.hidden, false);
    assert.equal(trailingBtn.getAttribute('aria-label'), 'Submit search');
    assert.ok(trailingBtn.querySelector('svg[data-icon-name="sys-icon-arrow-right"]'));
    assert.equal(
      wrap.style.getPropertyValue('--a2ui-search-bg'),
      'var(--a2ui-sys-color-surface-muted)',
    );
    assert.equal(
      wrap.style.getPropertyValue('--a2ui-search-fg'),
      'var(--a2ui-sys-color-foreground)',
    );
    assert.equal(wrap.style.getPropertyValue('--a2ui-search-radius'), 'var(--a2ui-sys-shape-full)');

    // Semantic dark containerColor sets paired --a2ui-search-fg for readable contrast
    updateComponents([
      {
        id: 'root',
        component: 'Search',
        containerColor: 'sys-color-primary',
      },
    ]);
    assert.equal(wrap.style.getPropertyValue('--a2ui-search-bg'), 'var(--a2ui-sys-color-primary)');
    assert.equal(
      wrap.style.getPropertyValue('--a2ui-search-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    // CustomColor light/dark mode and hiding leadingIcon when bound value resolves to empty string
    updateComponents([
      {
        id: 'root',
        component: 'Search',
        leadingIcon: {'@path': '/emptyIcon'},
        containerColor: {lightMode: '#ffffff', darkMode: '#121212'},
      },
    ]);

    assert.equal(leadingSlot.hidden, true);
    assert.equal(leadingSlot.children.length, 0);
    assert.equal(trailingBtn.hidden, true);
    assert.equal(wrap.style.getPropertyValue('--a2ui-search-bg'), 'light-dark(#ffffff, #121212)');
    assert.equal(wrap.style.getPropertyValue('--a2ui-search-fg'), '');
    assert.equal(wrap.style.getPropertyValue('--a2ui-search-radius'), '');
  });

  it('updates inputText via two-way binding and preserves input element and focus on reactive updates', () => {
    const {rootEl, processor, surfaceId, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Search',
          inputText: {'@path': '/query'},
          action: {event: {name: 'search_submitted'}},
        },
      ],
      {query: 'init'},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    assert.equal(input.value, 'init');

    input.focus();
    assert.equal(env.dom.window.document.activeElement, input);

    input.value = 'buttons';
    input.dispatchEvent(new env.dom.window.Event('input'));

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    assert.equal(dm.get('/query'), 'buttons');
    assert.equal(actions.length, 0);
    assert.equal(rootEl.querySelector('input.a2ui-f-control'), input);
    assert.equal(env.dom.window.document.activeElement, input);

    updateData('/query', 'sliders');
    assert.equal(input.value, 'sliders');
    assert.equal(rootEl.querySelector('input.a2ui-f-control'), input);
  });

  it('dispatches action on Enter key and ignores non-Enter keys', async () => {
    const {rootEl, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Search',
          inputText: {'@path': '/query'},
          action: {event: {name: 'run_search', context: {term: {'@path': '/query'}}}},
        },
      ],
      {query: 'dialog'},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const leadingSvgBefore = rootEl.querySelector('svg[data-icon-name="sys-icon-search"]');
    input.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'a'}));
    input.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', isComposing: true}),
    );
    await flushTick();
    assert.equal(actions.length, 0);

    input.value = 'dialog2';
    input.dispatchEvent(new env.dom.window.Event('input'));
    assert.equal(rootEl.querySelector('svg[data-icon-name="sys-icon-search"]'), leadingSvgBefore);

    input.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter'}));
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'run_search');
    assert.deepEqual(actions[0].context, {term: 'dialog2'});
  });

  it('clears inputText to "" and focuses input WITHOUT dispatching action when trailingIcon is sys-icon-close', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Search',
          inputText: {'@path': '/query'},
          trailingIcon: 'sys-icon-close',
          action: {event: {name: 'run_search'}},
        },
      ],
      {query: 'chips'},
    );

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    const clearBtn = rootEl.querySelector('button.a2ui-f-icon-btn') as HTMLButtonElement;
    assert.equal(clearBtn.hidden, false);
    assert.equal(clearBtn.getAttribute('aria-label'), 'Clear search');
    assert.ok(clearBtn.querySelector('svg[data-icon-name="sys-icon-close"]'));

    clearBtn.click();
    await flushTick();

    assert.equal(input.value, '');
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/query'), '');
    assert.equal(env.dom.window.document.activeElement, input);
    assert.equal(actions.length, 0);
  });

  it('dispatches action when clicking a non-close trailingIcon button', async () => {
    const {rootEl, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Search',
          inputText: {'@path': '/query'},
          trailingIcon: 'sys-icon-arrow-right',
          action: {event: {name: 'submit_search'}},
        },
      ],
      {query: 'chips'},
    );

    const submitBtn = rootEl.querySelector('button.a2ui-f-icon-btn') as HTMLButtonElement;
    submitBtn.click();
    await flushTick();

    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'submit_search');
  });

  it('applies @accessibility, visible, weight, and rejects unsupported disabled prop in strict schema', () => {
    assert.equal(SearchComponentApi.schema.safeParse({disabled: true}).success, false);

    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Search',
        weight: 2,
        '@accessibility': {label: 'Search catalog', description: 'Enter component name'},
      },
    ]);

    const input = rootEl.querySelector('input.a2ui-f-control') as HTMLInputElement;
    assert.equal(input.getAttribute('aria-label'), 'Search catalog');
    assert.equal(input.getAttribute('aria-description'), 'Enter component name');
    assert.equal(rootEl.style.flexGrow, '2');
    assert.equal(rootEl.hidden, false);

    updateComponents([{id: 'root', component: 'Search', visible: false}]);
    assert.equal(rootEl.hidden, true);
  });
});
