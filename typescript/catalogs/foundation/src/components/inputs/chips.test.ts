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

import {peekValue, signal} from '@a2ui/web_core/reactivity';
import type {ComponentNode} from '@a2ui/web_core/resolution';

import {flushTick, type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationChipsElement', () => {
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

  it('supports filter-single with value two-way binding, check icon, DOM preservation, and deselection', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Chips',
          variant: 'filter-single',
          containerShape: 'sys-shape-full',
          selectionColor: 'sys-color-primary',
          value: {'@path': '/filter'},
          '@accessibility': {label: 'Category filter'},
          options: [
            {
              label: 'All',
              value: 'all',
              action: {event: {name: 'filter_changed', context: {v: 'all'}}},
            },
            {
              label: 'News',
              value: 'news',
              action: {event: {name: 'filter_changed', context: {v: 'news'}}},
            },
          ],
        },
      ],
      {filter: 'all'},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const container = rootEl.querySelector('.a2ui-f-chips[role="group"]') as HTMLDivElement;
    assert.ok(container);
    assert.equal(container.getAttribute('aria-label'), 'Category filter');
    assert.equal(
      container.style.getPropertyValue('--a2ui-selection-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-selection-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-chip-radius'),
      'var(--a2ui-sys-shape-full)',
    );

    const chipsBefore = Array.from(
      container.querySelectorAll('button.a2ui-f-chip'),
    ) as HTMLButtonElement[];
    assert.equal(chipsBefore.length, 2);
    assert.equal(chipsBefore[0].getAttribute('data-variant'), 'filter-single');
    assert.equal(chipsBefore[0].getAttribute('aria-pressed'), 'true');
    assert.equal(chipsBefore[1].getAttribute('aria-pressed'), 'false');
    assert.ok(chipsBefore[0].querySelector('svg[data-icon-name="sys-icon-check"]'));
    assert.equal(chipsBefore[1].querySelector('svg[data-icon-name="sys-icon-check"]'), null);

    // Click second chip -> updates bound value, preserves button elements, dispatches action with context
    chipsBefore[1].click();
    await flushTick();

    assert.equal(dm.get('/filter'), 'news');
    const chipsAfter = Array.from(container.querySelectorAll('button.a2ui-f-chip'));
    assert.equal(chipsAfter[0], chipsBefore[0]);
    assert.equal(chipsAfter[1], chipsBefore[1]);
    assert.equal(chipsBefore[0].getAttribute('aria-pressed'), 'false');
    assert.equal(chipsBefore[1].getAttribute('aria-pressed'), 'true');
    assert.ok(chipsBefore[1].querySelector('svg[data-icon-name="sys-icon-check"]'));
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'filter_changed');
    assert.deepEqual(actions[0]?.context, {v: 'news'});

    // Clicking already-selected filter-single chip clears value to ''
    chipsBefore[1].click();
    assert.equal(dm.get('/filter'), '');
    assert.equal(chipsBefore[1].getAttribute('aria-pressed'), 'false');
  });

  it('supports filter-single with opt.selected bindings when value prop is omitted', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Chips',
          variant: 'filter-single',
          options: [
            {label: 'Small', value: 'sm', selected: {'@path': '/selSm'}},
            {label: 'Large', value: 'lg', selected: {'@path': '/selLg'}},
          ],
        },
      ],
      {selSm: true, selLg: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const btns = rootEl.querySelectorAll('button.a2ui-f-chip');
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');

    (btns[1] as HTMLButtonElement).click();
    assert.equal(dm.get('/selSm'), false);
    assert.equal(dm.get('/selLg'), true);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
  });

  it('supports filter-multiple toggling independent opt.selected bindings', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Chips',
          variant: 'filter-multiple',
          options: [
            {label: 'Vegan', value: 'vegan', selected: {'@path': '/vegan'}},
            {label: 'GF', value: 'gf', selected: {'@path': '/gf'}},
            {label: 'Spicy', value: 'spicy', selected: {'@path': '/spicy'}, disabled: true},
          ],
        },
      ],
      {vegan: true, gf: false, spicy: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const btns = rootEl.querySelectorAll('button.a2ui-f-chip') as NodeListOf<HTMLButtonElement>;

    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[2].disabled, true);

    btns[1].click();
    assert.equal(dm.get('/vegan'), true);
    assert.equal(dm.get('/gf'), true);
    assert.equal(btns[0].getAttribute('aria-pressed'), 'true');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');

    // Disabled chip ignores clicks
    btns[2].click();
    assert.equal(dm.get('/spicy'), false);
  });

  it('renders input variant with close trailing icon, omits aria-pressed, and removes stale chips on update', async () => {
    const {rootEl, actions, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Chips',
        variant: 'input',
        options: [
          {label: 'Alpha', value: 'a', action: {event: {name: 'remove_chip', context: {id: 'a'}}}},
          {label: 'Beta', value: 'b', action: {event: {name: 'remove_chip', context: {id: 'b'}}}},
        ],
      },
    ]);

    const btns = rootEl.querySelectorAll('button.a2ui-f-chip') as NodeListOf<HTMLButtonElement>;
    assert.equal(btns.length, 2);
    assert.equal(btns[0].hasAttribute('aria-pressed'), false);
    assert.ok(btns[0].querySelector('svg[data-icon-name="sys-icon-close"]'));

    btns[0].click();
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'remove_chip');
    assert.deepEqual(actions[0]?.context, {id: 'a'});

    // When host removes chip from options, DOM removes stale button cleanly and preserves surviving chip
    const betaBefore = btns[1];
    updateComponents([
      {
        id: 'root',
        component: 'Chips',
        variant: 'input',
        options: [{label: 'Beta', value: 'b'}],
      },
    ]);
    const remaining = rootEl.querySelectorAll('button.a2ui-f-chip');
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0], betaBefore);
    assert.equal(remaining[0].textContent, 'Beta');
  });

  it('supports filter-single bound to an initially unset @path', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Chips',
          variant: 'filter-single',
          value: {'@path': '/selectedFilter'},
          options: [
            {label: 'Open', value: 'open'},
            {label: 'Closed', value: 'closed'},
          ],
        },
      ],
      {},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const btns = rootEl.querySelectorAll('button.a2ui-f-chip') as NodeListOf<HTMLButtonElement>;
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'false');

    btns[1].click();
    assert.equal(dm.get('/selectedFilter'), 'closed');
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');
    assert.equal(btns[1].getAttribute('aria-pressed'), 'true');
  });

  it('supports assist and suggestion variants updating bound value and dispatching actions', async () => {
    const {rootEl, processor, surfaceId, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Column',
          children: ['assist_chips', 'suggestion_chips'],
        },
        {
          id: 'assist_chips',
          component: 'Chips',
          variant: 'assist',
          containerShape: 'sys-shape-small',
          selectionColor: {lightMode: '#336699'},
          value: {'@path': '/assistVal'},
          options: [
            {
              label: 'Add to calendar',
              value: 'add_cal',
              icon: 'sys-icon-calendar',
              action: {event: {name: 'assist_clicked'}},
            },
          ],
        },
        {
          id: 'suggestion_chips',
          component: 'Chips',
          variant: 'suggestion',
          value: {'@path': '/suggestVal'},
          options: [
            {
              label: 'Summarize',
              trailingIcon: 'sys-icon-sparkles',
              action: {event: {name: 'suggest_clicked'}},
            },
          ],
        },
      ],
      {assistVal: '', suggestVal: ''},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const assistContainer = rootEl.querySelectorAll('.a2ui-f-chips')[0] as HTMLDivElement;
    assert.equal(assistContainer.style.getPropertyValue('--a2ui-selection-color'), '#336699');
    assert.equal(assistContainer.style.getPropertyValue('--a2ui-selection-fg'), '');
    assert.equal(
      assistContainer.style.getPropertyValue('--a2ui-chip-radius'),
      'var(--a2ui-sys-shape-small)',
    );

    const assistBtn = assistContainer.querySelector('button.a2ui-f-chip') as HTMLButtonElement;
    assert.equal(assistBtn.getAttribute('data-variant'), 'assist');
    assert.equal(assistBtn.hasAttribute('aria-pressed'), false);
    assert.ok(assistBtn.querySelector('svg[data-icon-name="sys-icon-calendar"]'));
    assistBtn.click();

    const suggestContainer = rootEl.querySelectorAll('.a2ui-f-chips')[1] as HTMLDivElement;
    const suggestBtn = suggestContainer.querySelector('button.a2ui-f-chip') as HTMLButtonElement;
    assert.equal(suggestBtn.getAttribute('data-variant'), 'suggestion');
    assert.equal(suggestBtn.hasAttribute('aria-pressed'), false);
    assert.ok(suggestBtn.querySelector('svg[data-icon-name="sys-icon-sparkles"]'));
    suggestBtn.click();

    await flushTick();
    assert.equal(dm.get('/assistVal'), 'add_cal');
    assert.equal(dm.get('/suggestVal'), 'Summarize');
    assert.deepEqual(
      actions.map(a => a.name),
      ['assist_clicked', 'suggest_clicked'],
    );

    // Clearing selectionColor and containerShape removes CSS custom properties
    updateComponents([
      {
        id: 'root',
        component: 'Column',
        children: ['assist_chips', 'suggestion_chips'],
      },
      {
        id: 'assist_chips',
        component: 'Chips',
        variant: 'assist',
        options: [{label: 'Plain', value: 'plain'}],
      },
      {
        id: 'suggestion_chips',
        component: 'Chips',
        variant: 'suggestion',
        options: [{label: 'Summarize'}],
      },
    ]);
    assert.equal(assistContainer.style.getPropertyValue('--a2ui-selection-color'), '');
    assert.equal(assistContainer.style.getPropertyValue('--a2ui-chip-radius'), '');
  });

  it('skips null and array entries in options without shifting option indices', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Chips',
          variant: 'filter-multiple',
          options: [{label: 'Valid', value: 'valid', selected: {'@path': '/validSelected'}}],
        },
      ],
      {validSelected: false},
    );

    const baseNode = rootEl.node!;
    const baseProps = peekValue(baseNode.props);
    const validRawOpt = (baseProps['options'] as unknown[])[0];
    rootEl.node = Object.assign(Object.create(baseNode) as ComponentNode, {
      props: signal({
        ...baseProps,
        options: [null, ['invalid'], validRawOpt],
      }),
    });

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const btns = rootEl.querySelectorAll('button.a2ui-f-chip') as NodeListOf<HTMLButtonElement>;
    assert.equal(btns.length, 1);
    assert.equal(btns[0].textContent, 'Valid');
    assert.equal(btns[0].getAttribute('aria-pressed'), 'false');

    btns[0].click();
    assert.equal(dm.get('/validSelected'), true);
  });
});
