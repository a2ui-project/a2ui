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

import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationListElement', () => {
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

  it('renders standard and segmented variants, sizes, divider, item slots, and avatar URL sanitization', () => {
    const standard = env.mountSurface([
      {
        id: 'root',
        component: 'List',
        items: [
          {
            headline: 'Ada Lovelace',
            supportingText: 'Mathematician',
            trailingSupportingText: 'Online',
            badge: '99999',
            leadingAvatar: 'https://example.com/ada.png',
            trailingIcon: 'sys-icon-chevron-right',
          },
          {
            headline: 'Blocked Avatar',
            leadingAvatar: 'javascript:alert(1)',
          },
          {
            headline: 'Blocked Data Avatar',
            leadingAvatar: 'data:text/html,<script>alert(1)</script>',
          },
          {
            headline: 'Icon Avatar',
            leadingAvatar: 'sys-icon-user',
          },
          {
            headline: 'Icon Row',
            leadingIcon: 'sys-icon-mail',
          },
        ],
      },
    ]);

    const ul = standard.rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.getAttribute('data-variant'), 'standard');
    assert.equal(ul.getAttribute('data-size'), 'one-line');
    assert.equal(ul.getAttribute('data-divider'), 'false');
    assert.equal(ul.hasAttribute('role'), false);

    const rows = ul.querySelectorAll('li.a2ui-f-list-item');
    assert.equal(rows.length, 5);

    // Row 0: safe avatar, headline, supportingText, trailingSupportingText, truncated badge, trailingIcon.
    const avatarImg = rows[0].querySelector('img.a2ui-f-list-avatar') as HTMLImageElement;
    assert.ok(avatarImg);
    assert.equal(avatarImg.getAttribute('src'), 'https://example.com/ada.png');
    assert.equal(avatarImg.getAttribute('alt'), '');
    assert.equal(rows[0].querySelector('.a2ui-f-list-headline')?.textContent, 'Ada Lovelace');
    assert.equal(rows[0].querySelector('.a2ui-f-list-supporting')?.textContent, 'Mathematician');
    assert.equal(rows[0].querySelector('.a2ui-f-list-trailing span')?.textContent, 'Online');
    assert.equal(rows[0].querySelector('.a2ui-f-list-trailing .a2ui-f-badge')?.textContent, '9999');
    assert.ok(
      rows[0].querySelector('.a2ui-f-list-trailing svg[data-icon-name="sys-icon-chevron-right"]'),
    );

    // Row 1 & 2: unsafe avatar URLs render neither <img> nor .a2ui-f-icon-fallback.
    assert.equal(rows[1].querySelector('img'), null);
    assert.equal(rows[1].querySelector('.a2ui-f-icon-fallback'), null);
    assert.equal(rows[2].querySelector('img'), null);
    assert.equal(rows[2].querySelector('.a2ui-f-icon-fallback'), null);

    // Row 3: valid IconToken in leadingAvatar renders an <svg> (not <img>).
    assert.equal(rows[3].querySelector('img'), null);
    assert.ok(rows[3].querySelector('svg[data-icon-name="sys-icon-user"]'));

    // Row 4: leadingIcon renders SVG icon.
    assert.ok(rows[4].querySelector('svg[data-icon-name="sys-icon-mail"]'));

    // Test segmented variant, two-line and three-line sizes, divider=true, and paired containerColor.
    const segmented = env.mountSurface([
      {
        id: 'root',
        component: 'List',
        variant: 'segmented',
        size: 'three-line',
        divider: true,
        containerColor: 'sys-color-primary',
        '@accessibility': {label: 'Team directory'},
        items: [{headline: 'Grace Hopper'}],
      },
    ]);

    const segUl = segmented.rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(segUl.getAttribute('data-variant'), 'segmented');
    assert.equal(segUl.getAttribute('data-size'), 'three-line');
    assert.equal(segUl.getAttribute('data-divider'), 'true');
    assert.equal(segUl.style.getPropertyValue('--a2ui-list-bg'), 'var(--a2ui-sys-color-primary)');
    assert.equal(
      segUl.style.getPropertyValue('--a2ui-list-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );
    assert.equal(segUl.getAttribute('aria-label'), 'Team directory');

    const twoLine = env.mountSurface([
      {
        id: 'root',
        component: 'List',
        size: 'two-line',
        items: [{headline: 'Two line item', supportingText: 'Second line'}],
      },
    ]);
    assert.equal(
      twoLine.rootEl.querySelector('ul.a2ui-f-list')?.getAttribute('data-size'),
      'two-line',
    );
  });

  it('uses listbox/option ARIA, updates two-way selected binding, and preserves <li> DOM nodes on updates', () => {
    const {rootEl, processor, surfaceId, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [
            {headline: {'@path': '/label1'}, selected: {'@path': '/sel1'}},
            {headline: 'Option B', selected: {'@path': '/sel2'}},
            {headline: 'Option C', selected: {'@path': '/sel3'}},
          ],
        },
      ],
      {label1: 'Option A', sel1: false, sel2: true, sel3: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const ul = rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.getAttribute('role'), 'listbox');
    assert.equal(ul.getAttribute('aria-multiselectable'), 'true');

    const initialLis = Array.from(ul.querySelectorAll('li'));
    assert.equal(initialLis.length, 3);
    assert.equal(initialLis[0].getAttribute('role'), 'option');
    assert.equal(initialLis[0].getAttribute('aria-selected'), 'false');
    assert.equal(initialLis[0].getAttribute('tabindex'), '0');
    assert.equal(initialLis[1].getAttribute('aria-selected'), 'true');

    // Click toggles /sel1 and preserves exact <li> DOM node reference.
    initialLis[0].click();
    assert.equal(dm.get('/sel1'), true);
    assert.equal(ul.querySelectorAll('li')[0], initialLis[0]);
    assert.equal(initialLis[0].getAttribute('aria-selected'), 'true');
    assert.equal(initialLis[0].getAttribute('data-selected'), 'true');

    // Keyboard Enter and Space toggle selection as well.
    initialLis[1].dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}),
    );
    assert.equal(dm.get('/sel2'), false);
    assert.equal(initialLis[1].getAttribute('aria-selected'), 'false');

    initialLis[2].dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}),
    );
    assert.equal(dm.get('/sel3'), true);
    assert.equal(initialLis[2].getAttribute('aria-selected'), 'true');

    // Reactive text update keeps the same <li> instance.
    updateData('/label1', 'Option A (updated)');
    assert.equal(ul.querySelectorAll('li')[0], initialLis[0]);
    assert.equal(
      initialLis[0].querySelector('.a2ui-f-list-headline')?.textContent,
      'Option A (updated)',
    );

    // Shrinking items removes trailing <li> while preserving existing <li> nodes.
    updateComponents([
      {
        id: 'root',
        component: 'List',
        items: [{headline: {'@path': '/label1'}, selected: {'@path': '/sel1'}}],
      },
    ]);
    assert.equal(ul.querySelectorAll('li').length, 1);
    assert.equal(ul.querySelectorAll('li')[0], initialLis[0]);
  });

  it('renders actionable items with a semantic <button> inside <li> and dispatches action context', async () => {
    const {rootEl, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [
            {
              headline: 'Open profile',
              action: {event: {name: 'open_item', context: {itemId: {'@path': '/firstId'}}}},
            },
            {
              headline: 'Static informational row',
            },
          ],
        },
      ],
      {firstId: 'user-42'},
    );

    const ul = rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.hasAttribute('role'), false);

    const lis = ul.querySelectorAll('li');
    const actionLi = lis[0];
    const staticLi = lis[1];

    // <li> remains a semantic listitem (no role="button"); row content is wrapped in <button>.
    assert.equal(actionLi.hasAttribute('role'), false);
    assert.equal(actionLi.hasAttribute('tabindex'), false);
    assert.equal(actionLi.hasAttribute('aria-selected'), false);
    const actionBtn = actionLi.querySelector('button.a2ui-f-list-item-btn') as HTMLButtonElement;
    assert.ok(actionBtn);
    assert.equal(actionBtn.type, 'button');
    assert.equal(actionBtn.disabled, false);
    assert.equal(actionBtn.querySelector('.a2ui-f-list-headline')?.textContent, 'Open profile');

    assert.equal(staticLi.hasAttribute('role'), false);
    assert.equal(staticLi.hasAttribute('tabindex'), false);
    assert.equal(staticLi.querySelector('button.a2ui-f-list-item-btn'), null);

    actionBtn.click();
    staticLi.click();
    await flushTick();

    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'open_item');
    assert.deepEqual(actions[0].context, {itemId: 'user-42'});
  });

  it('marks disabled items with aria-disabled="true", omits tabindex, and blocks selection and action dispatch', async () => {
    const selectable = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [
            {
              headline: 'Disabled option',
              selected: {'@path': '/disabledSel'},
              disabled: true,
              action: {event: {name: 'should_not_fire_sel'}},
            },
          ],
        },
      ],
      {disabledSel: false},
    );

    const selDm = selectable.processor.model.getSurface(selectable.surfaceId)!.dataModel;
    const selLi = selectable.rootEl.querySelector('li') as HTMLLIElement;
    assert.equal(selLi.getAttribute('role'), 'option');
    assert.equal(selLi.getAttribute('aria-disabled'), 'true');
    assert.equal(selLi.getAttribute('data-clickable'), 'false');
    assert.equal(selLi.hasAttribute('tabindex'), false);

    selLi.click();
    selLi.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    selLi.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}));
    await flushTick();

    assert.equal(selDm.get('/disabledSel'), false);
    assert.equal(selectable.actions.length, 0);

    // Disabled actionable (non-selectable) item disables the inner <button> and blocks dispatch.
    const actionable = env.mountSurface([
      {
        id: 'root',
        component: 'List',
        items: [
          {
            headline: 'Disabled action row',
            disabled: true,
            action: {event: {name: 'should_not_fire_act'}},
          },
        ],
      },
    ]);

    const actLi = actionable.rootEl.querySelector('li') as HTMLLIElement;
    const actBtn = actLi.querySelector('button.a2ui-f-list-item-btn') as HTMLButtonElement;
    assert.equal(actLi.hasAttribute('role'), false);
    assert.ok(actBtn);
    assert.equal(actBtn.disabled, true);

    actBtn.click();
    await flushTick();
    assert.equal(actionable.actions.length, 0);
  });

  it('keeps plain list semantics on mixed selectable/action lists and renders toggle buttons with aria-pressed', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [
            {
              headline: 'Action row',
              action: {event: {name: 'row_action'}},
            },
            {
              headline: 'Selectable row',
              selected: {'@path': '/rowSel'},
              action: {event: {name: 'sel_action'}},
            },
          ],
        },
      ],
      {rowSel: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const ul = rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.hasAttribute('role'), false);
    assert.equal(ul.hasAttribute('aria-multiselectable'), false);

    const lis = ul.querySelectorAll('li');
    assert.equal(lis[0].hasAttribute('role'), false);
    assert.equal(lis[1].hasAttribute('role'), false);
    assert.equal(lis[1].hasAttribute('aria-selected'), false);

    const actionBtn = lis[0].querySelector('button.a2ui-f-list-item-btn') as HTMLButtonElement;
    const toggleBtn = lis[1].querySelector('button.a2ui-f-list-item-btn') as HTMLButtonElement;
    assert.ok(actionBtn);
    assert.ok(toggleBtn);
    assert.equal(actionBtn.hasAttribute('aria-pressed'), false);
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

    toggleBtn.click();
    await flushTick();
    assert.equal(dm.get('/rowSel'), true);
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(lis[1].getAttribute('data-selected'), 'true');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'sel_action');
  });

  it('toggles a bound selected @path from undefined to true on click', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [{headline: 'Unset binding', selected: {'@path': '/row0'}}],
        },
      ],
      {},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const ul = rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.getAttribute('role'), 'listbox');
    assert.equal(ul.getAttribute('aria-multiselectable'), 'true');

    const li = ul.querySelector('li') as HTMLLIElement;
    assert.equal(li.getAttribute('role'), 'option');
    assert.equal(li.getAttribute('aria-selected'), 'false');

    li.click();
    assert.equal(dm.get('/row0'), true);
    assert.equal(li.getAttribute('aria-selected'), 'true');
    assert.equal(li.getAttribute('data-selected'), 'true');
  });

  it('does not nest a <button> inside <li role="option"> when an enabled selectable row also defines action', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [
            {
              headline: 'Selectable with action',
              selected: {'@path': '/rowSel'},
              action: {event: {name: 'option_activated', context: {idx: 0}}},
            },
            {
              headline: 'Second selectable row',
              selected: {'@path': '/rowSel2'},
            },
          ],
        },
      ],
      {rowSel: false, rowSel2: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const ul = rootEl.querySelector('ul.a2ui-f-list') as HTMLUListElement;
    assert.equal(ul.getAttribute('role'), 'listbox');

    const li = ul.querySelectorAll('li')[0] as HTMLLIElement;
    assert.equal(li.getAttribute('role'), 'option');
    assert.equal(li.getAttribute('tabindex'), '0');
    assert.equal(li.querySelector('button'), null);

    // Click toggles selected once and dispatches action once.
    li.click();
    await flushTick();
    assert.equal(dm.get('/rowSel'), true);
    assert.equal(li.getAttribute('aria-selected'), 'true');
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'option_activated');

    // Enter keydown toggles selected once and dispatches action once.
    li.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    await flushTick();
    assert.equal(dm.get('/rowSel'), false);
    assert.equal(li.getAttribute('aria-selected'), 'false');
    assert.equal(actions.length, 2);

    // Space keydown toggles selected once and dispatches action once.
    li.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}));
    await flushTick();
    assert.equal(dm.get('/rowSel'), true);
    assert.equal(li.getAttribute('aria-selected'), 'true');
    assert.equal(actions.length, 3);
  });

  it('skips null or non-object items without throwing and preserves rawIndex selection write-back', async () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'List',
          items: [{headline: 'Valid row', selected: {'@path': '/sel'}}],
        },
      ],
      {sel: false},
    );

    const baseNode = rootEl.node!;
    const baseProps = peekValue(baseNode.props);
    const validRawItem = (baseProps['items'] as unknown[])[0];
    rootEl.node = Object.assign(Object.create(baseNode) as ComponentNode, {
      props: signal({
        ...baseProps,
        items: [null, ['bad-item'], validRawItem],
      }),
    });

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const lis = rootEl.querySelectorAll('ul.a2ui-f-list > li');
    assert.equal(lis.length, 1);
    assert.equal(lis[0].querySelector('.a2ui-f-list-headline')?.textContent, 'Valid row');

    (lis[0] as HTMLLIElement).click();
    await flushTick();
    assert.equal(dm.get('/sel'), true);
  });
});
