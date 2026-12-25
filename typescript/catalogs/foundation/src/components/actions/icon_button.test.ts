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

describe('A2uiFoundationIconButtonElement', () => {
  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders default variant, size, width, icon SVG, and humanized icon fallback aria-label', () => {
    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-settings',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.ok(btn);
    assert.equal(btn.type, 'button');
    assert.equal(btn.className, 'a2ui-f-btn a2ui-f-icon-btn');
    assert.equal(btn.disabled, false);
    assert.equal(btn.getAttribute('data-variant'), 'standard');
    assert.equal(btn.getAttribute('data-f-size'), 'medium');
    assert.equal(btn.getAttribute('data-width'), 'default');
    assert.equal(btn.hasAttribute('aria-pressed'), false);
    assert.equal(btn.hasAttribute('data-selected'), false);
    assert.equal(btn.hasAttribute('title'), false);
    assert.equal(btn.getAttribute('aria-label'), 'settings');

    const svg = btn.querySelector('svg[data-icon-name="sys-icon-settings"]');
    assert.ok(svg);
    assert.equal(svg.getAttribute('width'), '20');
    assert.equal(svg.getAttribute('height'), '20');
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
  });

  it('maps variants, size presets, icon pixel dimensions, and width options', () => {
    for (const variant of ['standard', 'filled', 'tonal', 'outlined']) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'IconButton',
          icon: 'sys-icon-star',
          variant,
        },
      ]);
      const btn = rootEl.querySelector('button') as HTMLButtonElement;
      assert.equal(btn.getAttribute('data-variant'), variant);
      cleanup();
    }

    const sizes: Array<[string, string]> = [
      ['extra-small', '14'],
      ['small', '14'],
      ['medium', '20'],
      ['large', '32'],
      ['extra-large', '44'],
    ];
    for (const [size, expectedPx] of sizes) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'IconButton',
          icon: 'sys-icon-star',
          size,
        },
      ]);
      const btn = rootEl.querySelector('button') as HTMLButtonElement;
      assert.equal(btn.getAttribute('data-f-size'), size);
      const svg = btn.querySelector('svg');
      assert.equal(svg?.getAttribute('width'), expectedPx);
      assert.equal(svg?.getAttribute('height'), expectedPx);
      cleanup();
    }

    for (const width of ['default', 'narrow', 'wide']) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'IconButton',
          icon: 'sys-icon-star',
          width,
        },
      ]);
      const btn = rootEl.querySelector('button') as HTMLButtonElement;
      assert.equal(btn.getAttribute('data-width'), width);
      cleanup();
    }
  });

  it('uses tooltip as fallback aria-label and preserves v1.0 @accessibility label without clobbering', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-star',
        tooltip: 'Favorite item',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.title, 'Favorite item');
    assert.equal(btn.getAttribute('aria-label'), 'Favorite item');

    // v1.0 @accessibility takes precedence over tooltip and survives re-renders.
    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-star',
        tooltip: 'Fallback tooltip',
        '@accessibility': {label: 'Bookmark item', description: 'Adds to bookmarks'},
      },
    ]);
    assert.equal(btn.title, 'Fallback tooltip');
    assert.equal(btn.getAttribute('aria-label'), 'Bookmark item');
    assert.equal(btn.getAttribute('aria-description'), 'Adds to bookmarks');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-bookmark',
        tooltip: 'Updated tooltip',
        '@accessibility': {label: 'Bookmark item'},
      },
    ]);
    assert.equal(btn.title, 'Updated tooltip');
    assert.equal(btn.getAttribute('aria-label'), 'Bookmark item');

    // Removing @accessibility and tooltip falls back cleanly to humanized icon name.
    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-bookmark',
      },
    ]);
    assert.equal(btn.hasAttribute('title'), false);
    assert.equal(btn.getAttribute('aria-label'), 'bookmark');

    // Empty and whitespace-only tooltips are ignored and fall back to humanized icon name.
    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-bookmark',
        tooltip: '',
      },
    ]);
    assert.equal(btn.hasAttribute('title'), false);
    assert.equal(btn.getAttribute('aria-label'), 'bookmark');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-bookmark',
        tooltip: '   ',
      },
    ]);
    assert.equal(btn.hasAttribute('title'), false);
    assert.equal(btn.getAttribute('aria-label'), 'bookmark');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-bookmark',
        tooltip: '  Save bookmark  ',
      },
    ]);
    assert.equal(btn.title, 'Save bookmark');
    assert.equal(btn.getAttribute('aria-label'), 'Save bookmark');
  });

  it('applies containerShape and clears stale --a2ui-btn-fg when switching color from token to CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-heart',
        containerShape: 'sys-shape-medium',
        color: 'sys-color-brand',
      },
    ]);

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-radius'), 'var(--a2ui-sys-shape-medium)');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), 'var(--a2ui-sys-color-brand)');
    assert.equal(
      btn.style.getPropertyValue('--a2ui-btn-fg'),
      'var(--a2ui-sys-color-brand-foreground)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-heart',
        color: {lightMode: '#ff0055'},
      },
    ]);
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-radius'), '');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), '#ff0055');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-fg'), '');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-heart',
      },
    ]);
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-color'), '');
    assert.equal(btn.style.getPropertyValue('--a2ui-btn-fg'), '');
  });

  it('handles toggle selected two-way binding, aria-pressed, data-selected, and action dispatch', async () => {
    const {rootEl, surfaceId, processor, actions, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'IconButton',
          icon: 'sys-icon-star',
          variant: 'outlined',
          selected: {'@path': '/starred'},
          action: {event: {name: 'star_toggled'}},
        },
      ],
      {starred: false},
    );

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('data-selected'), 'false');

    btn.click();
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/starred'), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(btn.getAttribute('data-selected'), 'true');
    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'star_toggled');

    updateData('/starred', false);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.getAttribute('data-selected'), 'false');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-star',
        variant: 'outlined',
        selected: {'@path': '/uninitializedStar'},
      },
    ]);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    btn.click();
    await flushTick();
    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/uninitializedStar'), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-star',
        variant: 'outlined',
      },
    ]);
    assert.equal(btn.hasAttribute('aria-pressed'), false);
    assert.equal(btn.hasAttribute('data-selected'), false);
  });

  it('dispatches action on standard click and blocks clicks when disabled', async () => {
    const {rootEl, surfaceId, processor, actions, updateComponents} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'IconButton',
          icon: 'sys-icon-close',
          variant: 'tonal',
          disabled: true,
          selected: {'@path': '/open'},
          action: {event: {name: 'dismiss'}},
        },
      ],
      {open: true},
    );

    const btn = rootEl.querySelector('button') as HTMLButtonElement;
    assert.equal(btn.disabled, true);
    btn.dispatchEvent(new env.dom.window.MouseEvent('click', {bubbles: true}));
    await flushTick();

    assert.equal(processor.model.getSurface(surfaceId)!.dataModel.get('/open'), true);
    assert.equal(actions.length, 0);

    updateComponents([
      {
        id: 'root',
        component: 'IconButton',
        icon: 'sys-icon-close',
        variant: 'standard',
        disabled: false,
        action: {event: {name: 'dismiss'}},
      },
    ]);
    assert.equal(btn.disabled, false);
    btn.click();
    await flushTick();

    assert.equal(actions.length, 1);
    assert.equal(actions[0]?.name, 'dismiss');
    assert.strictEqual(rootEl.querySelector('button'), btn);
  });
});
