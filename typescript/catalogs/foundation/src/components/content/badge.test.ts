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

import {type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('Badge (a2ui-foundation-badge)', () => {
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

  it('renders small variant with role="status" and default aria-label, clearing them on variant switch', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Badge', variant: 'small', text: '99'},
    ]);

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.ok(badge);
    assert.equal(badge.getAttribute('data-variant'), 'small');
    assert.equal(badge.getAttribute('role'), 'status');
    assert.equal(badge.getAttribute('aria-label'), 'Notification indicator');
    assert.equal(badge.textContent, '');

    updateComponents([{id: 'root', component: 'Badge', variant: 'large', text: '99'}]);
    assert.equal(badge.getAttribute('data-variant'), 'large');
    assert.equal(badge.hasAttribute('role'), false);
    assert.equal(badge.hasAttribute('aria-label'), false);
    assert.equal(badge.textContent, '99');
  });

  it('defaults to large variant, truncates text to 4 chars, and updates reactively', () => {
    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'Badge', text: {'@path': '/count'}}],
      {count: '12345'},
    );

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.equal(badge.getAttribute('data-variant'), 'large');
    assert.equal(badge.textContent, '1234');

    updateData('/count', '42');
    assert.equal(badge.textContent, '42');

    updateData('/count', '');
    assert.equal(badge.children.length, 0);
  });

  it('renders label variant with untruncated text and optional 12px icon', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Badge',
        variant: 'label',
        text: 'New Release',
        icon: 'sys-icon-sparkles',
      },
    ]);

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.equal(badge.getAttribute('data-variant'), 'label');
    const iconSvg = badge.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
    assert.ok(iconSvg);
    assert.equal(iconSvg.getAttribute('data-icon-name'), 'sys-icon-sparkles');
    assert.equal(iconSvg.getAttribute('width'), '12');
    assert.equal(iconSvg.getAttribute('height'), '12');
    assert.equal(badge.querySelector('span')?.textContent, 'New Release');

    updateComponents([{id: 'root', component: 'Badge', variant: 'label', text: 'Beta'}]);
    assert.equal(badge.querySelector('svg'), null);
    assert.equal(badge.querySelector('span')?.textContent, 'Beta');
  });

  it('composes anchored child with .a2ui-f-badge-anchor, preserves child DOM, and clears when removed', () => {
    const {rootEl, updateData, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Badge',
          variant: 'large',
          text: {'@path': '/count'},
          child: 'ico1',
        },
        {id: 'ico1', component: 'Icon', icon: 'sys-icon-bell'},
      ],
      {count: '3'},
    );

    const wrapper = rootEl.firstElementChild as HTMLSpanElement;
    const childSlot = wrapper.children[0] as HTMLSpanElement;
    assert.equal(wrapper.className, 'a2ui-f-badge-anchor');
    assert.equal(childSlot.hidden, false);

    const iconEl = childSlot.querySelector('a2ui-foundation-icon');
    assert.ok(iconEl);
    assert.ok(iconEl.querySelector('svg[data-icon-name="sys-icon-bell"]'));

    // Updating badge text preserves the exact anchored child element instance.
    updateData('/count', '12');
    assert.equal(childSlot.querySelector('a2ui-foundation-icon'), iconEl);
    assert.equal(rootEl.querySelector('.a2ui-f-badge')?.textContent, '12');

    // Removing `child` clears the anchor class and child slot.
    updateComponents([{id: 'root', component: 'Badge', variant: 'large', text: '12'}]);
    assert.equal(wrapper.className, '');
    assert.equal(childSlot.hidden, true);
    assert.equal(childSlot.children.length, 0);
  });

  it('sets paired foreground and background CSS variables for containerColor tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Badge',
        variant: 'label',
        text: 'Error',
        containerColor: 'sys-color-danger',
      },
    ]);

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.equal(badge.style.getPropertyValue('--a2ui-badge-bg'), 'var(--a2ui-sys-color-danger)');
    assert.equal(
      badge.style.getPropertyValue('--a2ui-badge-fg'),
      'var(--a2ui-sys-color-danger-foreground)',
    );

    // Token without a paired foreground falls back to primary-foreground.
    updateComponents([
      {
        id: 'root',
        component: 'Badge',
        variant: 'label',
        text: 'Outlined',
        containerColor: 'sys-color-outline',
      },
    ]);
    assert.equal(badge.style.getPropertyValue('--a2ui-badge-bg'), 'var(--a2ui-sys-color-outline)');
    assert.equal(
      badge.style.getPropertyValue('--a2ui-badge-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Badge',
        variant: 'label',
        text: 'Custom',
        containerColor: {lightMode: '#10b981', darkMode: '#34d399'},
      },
    ]);
    assert.equal(badge.style.getPropertyValue('--a2ui-badge-bg'), 'light-dark(#10b981, #34d399)');
    assert.equal(
      badge.style.getPropertyValue('--a2ui-badge-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );

    updateComponents([{id: 'root', component: 'Badge', variant: 'label', text: 'Reset'}]);
    assert.equal(badge.style.getPropertyValue('--a2ui-badge-bg'), '');
    assert.equal(badge.style.getPropertyValue('--a2ui-badge-fg'), '');
  });

  it('applies @accessibility.label directly to .a2ui-f-badge without double-labeling and preserves fallback on small badges', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Badge',
        variant: 'small',
        '@accessibility': {label: 'Unread messages'},
      },
    ]);

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(rootEl.hasAttribute('aria-label'), false);
    assert.equal(badge.getAttribute('role'), 'status');
    assert.equal(badge.getAttribute('aria-label'), 'Unread messages');

    // Switching variant keeps @accessibility.label owned by HostAccessibility.
    updateComponents([
      {
        id: 'root',
        component: 'Badge',
        variant: 'large',
        text: '5',
        '@accessibility': {label: '5 unread messages'},
      },
    ]);
    assert.equal(badge.hasAttribute('role'), false);
    assert.equal(badge.getAttribute('aria-label'), '5 unread messages');

    // Removing @accessibility.label on small badge restores default fallback label.
    updateComponents([{id: 'root', component: 'Badge', variant: 'small'}]);
    assert.equal(badge.getAttribute('role'), 'status');
    assert.equal(badge.getAttribute('aria-label'), 'Notification indicator');
  });

  it('clears fallback aria-label when transitioning small -> @accessibility.label -> large without label', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Badge', variant: 'small'},
    ]);

    const badge = rootEl.querySelector('.a2ui-f-badge') as HTMLSpanElement;
    assert.equal(badge.getAttribute('aria-label'), 'Notification indicator');

    updateComponents([
      {
        id: 'root',
        component: 'Badge',
        variant: 'small',
        '@accessibility': {label: 'Custom alert'},
      },
    ]);
    assert.equal(badge.getAttribute('aria-label'), 'Custom alert');

    // Switching to large while dropping @accessibility.label must clear aria-label
    // even if HostAccessibility restores the previously observed fallback string.
    updateComponents([{id: 'root', component: 'Badge', variant: 'large', text: '7'}]);
    assert.equal(badge.hasAttribute('role'), false);
    assert.equal(badge.hasAttribute('aria-label'), false);
    assert.equal(badge.textContent, '7');
  });
});
