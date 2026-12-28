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

describe('Image (a2ui-foundation-image)', () => {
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

  it('renders a valid https URL and preserves the img element across updates', () => {
    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'Image', url: {'@path': '/src'}}],
      {src: 'https://example.com/a.png'},
    );

    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.ok(img);
    assert.equal(img.getAttribute('src'), 'https://example.com/a.png');

    updateData('/src', 'https://example.com/b.png');
    assert.equal(rootEl.querySelector('img.a2ui-f-image'), img);
    assert.equal(img.getAttribute('src'), 'https://example.com/b.png');
  });

  it('applies and clears size max-dimensions and containerShape radius token', () => {
    const sizeCases: Array<[string, string]> = [
      ['extra-small', '40px'],
      ['small', '80px'],
      ['medium', '160px'],
      ['large', '320px'],
      ['extra-large', '480px'],
    ];

    for (const [size, px] of sizeCases) {
      const {rootEl, cleanup} = env.mountSurface([
        {
          id: 'root',
          component: 'Image',
          url: 'https://example.com/pic.png',
          size,
          containerShape: 'sys-shape-large',
        },
      ]);
      const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
      assert.equal(img.style.maxWidth, `min(100%, ${px})`);
      assert.equal(img.style.maxHeight, px);
      assert.equal(
        img.style.getPropertyValue('--a2ui-image-radius'),
        'var(--a2ui-sys-shape-large)',
      );
      cleanup();
    }

    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/pic.png',
        size: 'small',
        containerShape: 'sys-shape-full',
      },
    ]);
    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.equal(img.style.maxWidth, 'min(100%, 80px)');
    assert.equal(img.style.getPropertyValue('--a2ui-image-radius'), 'var(--a2ui-sys-shape-full)');

    updateComponents([{id: 'root', component: 'Image', url: 'https://example.com/pic.png'}]);
    assert.equal(img.style.maxWidth, '');
    assert.equal(img.style.maxHeight, '');
    assert.equal(img.style.getPropertyValue('--a2ui-image-radius'), '');
  });

  it('scales smaller images up to size preset on load while clamping width and preserving aspect ratio', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [{id: 'root', component: 'Image', url: {'@path': '/src'}, size: 'large'}],
      {src: 'https://example.com/portrait.png'},
    );

    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.equal(img.style.maxWidth, 'min(100%, 320px)');
    assert.equal(img.style.maxHeight, '320px');
    assert.equal(img.style.width, '');
    assert.equal(img.style.height, '');

    // Portrait 50x100 scales height to 320px and width to auto.
    Object.defineProperty(img, 'naturalWidth', {configurable: true, value: 50});
    Object.defineProperty(img, 'naturalHeight', {configurable: true, value: 100});
    img.dispatchEvent(new env.dom.window.Event('load'));
    assert.equal(img.style.height, '320px');
    assert.equal(img.style.width, 'auto');

    // Landscape 100x50 scales width to 320px (clamped by maxWidth min(100%, 320px)) and height to auto.
    Object.defineProperty(img, 'naturalWidth', {configurable: true, value: 100});
    Object.defineProperty(img, 'naturalHeight', {configurable: true, value: 50});
    img.dispatchEvent(new env.dom.window.Event('load'));
    assert.equal(img.style.maxWidth, 'min(100%, 320px)');
    assert.equal(img.style.width, '320px');
    assert.equal(img.style.height, 'auto');

    // Changing URL clears explicit width/height until next load.
    updateData('/src', 'https://example.com/next.png');
    assert.equal(img.style.width, '');
    assert.equal(img.style.height, '');

    // Clearing size removes max and explicit dimensions.
    updateComponents([{id: 'root', component: 'Image', url: {'@path': '/src'}}]);
    assert.equal(img.style.maxWidth, '');
    assert.equal(img.style.maxHeight, '');
    assert.equal(img.style.width, '');
    assert.equal(img.style.height, '');
  });

  it('forwards v1.0 @accessibility to img without double-labeling host or duplicating alt', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/team.png',
        '@accessibility': {label: 'Team photo', description: 'Team standing outdoors'},
      },
    ]);

    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(rootEl.hasAttribute('aria-label'), false);
    assert.equal(img.getAttribute('aria-label'), 'Team photo');
    assert.equal(img.getAttribute('aria-description'), 'Team standing outdoors');
    assert.equal(img.hasAttribute('alt'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/team.png',
        '@accessibility': {description: 'Fallback description'},
      },
    ]);
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(img.hasAttribute('aria-label'), false);
    assert.equal(img.getAttribute('aria-description'), 'Fallback description');
    assert.equal(img.hasAttribute('alt'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/decorative.png',
        '@accessibility': {label: ''},
      },
    ]);
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(img.hasAttribute('aria-label'), false);
    assert.equal(img.hasAttribute('alt'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/plain.png',
      },
    ]);
    assert.equal(rootEl.hasAttribute('role'), false);
    assert.equal(img.hasAttribute('aria-label'), false);
    assert.equal(img.hasAttribute('alt'), false);
  });

  it('supports Image.altText with @accessibility.label precedence and non-decorative empty handling', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Image',
          url: 'https://example.com/landscape.png',
          altText: {'@path': '/alt'},
        },
      ],
      {alt: 'Mountain sunrise'},
    );

    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.equal(img.getAttribute('alt'), 'Mountain sunrise');
    assert.equal(img.hasAttribute('aria-label'), false);

    // Dynamic binding updates alt attribute reactively.
    updateData('/alt', 'Alpine valley at dusk');
    assert.equal(img.getAttribute('alt'), 'Alpine valley at dusk');

    // Empty altText removes the alt attribute rather than emitting alt="" (decorative).
    updateData('/alt', '');
    assert.equal(img.hasAttribute('alt'), false);

    // Restoring altText re-applies the attribute.
    updateData('/alt', 'Restored alt text');
    assert.equal(img.getAttribute('alt'), 'Restored alt text');

    // @accessibility.label takes precedence over altText without double announcements.
    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/landscape.png',
        altText: 'Secondary alt text',
        '@accessibility': {label: 'Primary accessible label'},
      },
    ]);
    assert.equal(img.getAttribute('aria-label'), 'Primary accessible label');
    assert.equal(img.hasAttribute('alt'), false);

    // Removing @accessibility.label falls back cleanly to altText.
    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/landscape.png',
        altText: 'Secondary alt text',
      },
    ]);
    assert.equal(img.hasAttribute('aria-label'), false);
    assert.equal(img.getAttribute('alt'), 'Secondary alt text');

    // Decorative hiding is controlled solely by @accessibility.hidden.
    updateComponents([
      {
        id: 'root',
        component: 'Image',
        url: 'https://example.com/landscape.png',
        altText: 'Hidden illustration',
        '@accessibility': {hidden: true},
      },
    ]);
    assert.equal(rootEl.getAttribute('aria-hidden'), 'true');
    assert.equal(rootEl.hasAttribute('inert'), true);
    assert.equal(img.getAttribute('alt'), 'Hidden illustration');
  });

  it('rejects unsafe URLs via removeAttribute(src) and strips src when switching from a valid URL', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      '//evil.example.com/x.png',
      '   ',
    ];

    for (const unsafeUrl of unsafeUrls) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Image', url: unsafeUrl},
      ]);
      const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
      assert.equal(img.hasAttribute('src'), false, `Expected ${unsafeUrl} to be stripped`);
      cleanup();
    }

    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'Image', url: {'@path': '/url'}}],
      {url: 'https://example.com/safe.png'},
    );

    const img = rootEl.querySelector('img.a2ui-f-image') as HTMLImageElement;
    assert.equal(img.getAttribute('src'), 'https://example.com/safe.png');

    updateData('/url', 'javascript:alert(1)');
    assert.equal(img.hasAttribute('src'), false);

    updateData('/url', 'data:image/png;base64,AAAA');
    assert.equal(img.getAttribute('src'), 'data:image/png;base64,AAAA');
  });
});
