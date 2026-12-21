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

import {setIconRenderer} from '../../icons/icons.js';
import {type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('Icon (a2ui-foundation-icon)', () => {
  let env: FoundationTestEnv;

  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    setIconRenderer(undefined);
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders canonical sys-icon-* tokens reactively via DynamicIconValue data bindings', () => {
    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'Icon', icon: {'@path': '/icon'}}],
      {icon: 'sys-icon-arrow-right'},
    );

    let svg = rootEl.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
    assert.ok(svg);
    assert.equal(svg.getAttribute('data-icon-name'), 'sys-icon-arrow-right');
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(svg.getAttribute('width'), '24');
    assert.equal(svg.getAttribute('height'), '24');
    assert.ok(svg.children.length > 0);

    updateData('/icon', 'sys-icon-heart');
    svg = rootEl.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
    assert.equal(svg.getAttribute('data-icon-name'), 'sys-icon-heart');
  });

  it('maps all size presets to pixel dimensions and defaults to medium (24px)', () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, '24'],
      ['extra-small', '16'],
      ['small', '18'],
      ['medium', '24'],
      ['large', '36'],
      ['extra-large', '48'],
    ];

    for (const [size, expectedPx] of cases) {
      const {rootEl, cleanup} = env.mountSurface([
        size
          ? {id: 'root', component: 'Icon', icon: 'sys-icon-sparkles', size}
          : {id: 'root', component: 'Icon', icon: 'sys-icon-sparkles'},
      ]);
      const svg = rootEl.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
      assert.equal(svg.getAttribute('width'), expectedPx);
      assert.equal(svg.getAttribute('height'), expectedPx);
      cleanup();
    }
  });

  it('sets and clears --a2ui-icon-color for tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Icon', icon: 'sys-icon-star', iconColor: 'sys-color-warning'},
    ]);

    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-icon-color'),
      'var(--a2ui-sys-color-warning)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Icon',
        icon: 'sys-icon-star',
        iconColor: {lightMode: '#123456', darkMode: '#abcdef'},
      },
    ]);
    assert.equal(
      rootEl.style.getPropertyValue('--a2ui-icon-color'),
      'light-dark(#123456, #abcdef)',
    );

    updateComponents([{id: 'root', component: 'Icon', icon: 'sys-icon-star'}]);
    assert.equal(rootEl.style.getPropertyValue('--a2ui-icon-color'), '');
  });

  it('is decorative (aria-hidden="true") by default and uses role="img" + aria-label with v1.0 @accessibility', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Icon', icon: 'sys-icon-settings'},
    ]);

    let svg = rootEl.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
    assert.equal(svg.hasAttribute('role'), false);
    assert.equal(svg.hasAttribute('aria-label'), false);
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(rootEl.hasAttribute('aria-label'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Icon',
        icon: 'sys-icon-settings',
        '@accessibility': {label: 'Open settings'},
      },
    ]);

    svg = rootEl.querySelector('svg.a2ui-f-icon') as SVGSVGElement;
    assert.equal(svg.getAttribute('role'), 'img');
    assert.equal(svg.getAttribute('aria-label'), 'Open settings');
    assert.equal(svg.hasAttribute('aria-hidden'), false);
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(rootEl.hasAttribute('aria-label'), false);
  });

  it('renders a span fallback for unregistered custom:<name> icons and respects @accessibility', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Icon', icon: 'custom:brand-glyph', size: 'large'},
    ]);

    let fallback = rootEl.querySelector('.a2ui-f-icon-fallback') as HTMLSpanElement;
    assert.ok(fallback);
    assert.equal(fallback.tagName.toLowerCase(), 'span');
    assert.equal(fallback.getAttribute('data-icon-name'), 'custom:brand-glyph');
    assert.equal(fallback.textContent, 'custom:brand-glyph');
    assert.equal(fallback.style.fontSize, '18px');
    assert.equal(fallback.getAttribute('aria-hidden'), 'true');

    updateComponents([
      {
        id: 'root',
        component: 'Icon',
        icon: 'custom:brand-glyph',
        '@accessibility': {label: 'Custom status'},
      },
    ]);
    fallback = rootEl.querySelector('.a2ui-f-icon-fallback') as HTMLSpanElement;
    assert.equal(fallback.getAttribute('role'), 'img');
    assert.equal(fallback.getAttribute('aria-label'), 'Custom status');
    assert.equal(fallback.hasAttribute('aria-hidden'), false);
  });

  it('supports host custom icon renderer overrides', () => {
    setIconRenderer((name, sizePx, doc) => {
      const span = doc.createElement('span');
      span.className = 'material-symbols-outlined';
      span.dataset['size'] = String(sizePx);
      span.textContent = name;
      return span;
    });

    const {rootEl} = env.mountSurface([
      {
        id: 'root',
        component: 'Icon',
        icon: 'sys-icon-home',
        size: 'small',
        '@accessibility': {label: 'Home'},
      },
    ]);

    const custom = rootEl.querySelector('.material-symbols-outlined') as HTMLSpanElement;
    assert.ok(custom);
    assert.equal(custom.classList.contains('a2ui-f-icon'), true);
    assert.equal(custom.getAttribute('data-icon-name'), 'sys-icon-home');
    assert.equal(custom.textContent, 'sys-icon-home');
    assert.equal(custom.dataset['size'], '18');
    assert.equal(custom.getAttribute('role'), 'img');
    assert.equal(custom.getAttribute('aria-label'), 'Home');
  });
});
