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

describe('A2uiFoundationDividerElement', () => {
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

  it('renders an hr separator with default full-width horizontal attributes', () => {
    const {rootEl} = env.mountSurface([{id: 'root', component: 'Divider'}]);

    assert.equal(rootEl.tagName.toLowerCase(), 'a2ui-foundation-divider');
    const hr = rootEl.querySelector('hr.a2ui-f-divider');
    assert.ok(hr);
    assert.equal(hr.getAttribute('role'), 'separator');
    assert.equal(hr.getAttribute('data-variant'), 'full-width');
    assert.equal(hr.getAttribute('data-vertical'), 'false');
    assert.equal(hr.getAttribute('aria-orientation'), 'horizontal');
    assert.equal((hr as HTMLElement).style.getPropertyValue('--a2ui-divider-color'), '');
  });

  it('supports full-width, inset, and middle-inset variants while reusing the hr element', () => {
    const surface = env.mountSurface([{id: 'root', component: 'Divider', variant: 'inset'}]);
    const hr = surface.rootEl.querySelector('hr.a2ui-f-divider')!;
    assert.equal(hr.getAttribute('data-variant'), 'inset');

    surface.updateComponents([{id: 'root', component: 'Divider', variant: 'middle-inset'}]);
    assert.equal(surface.rootEl.querySelector('hr.a2ui-f-divider'), hr);
    assert.equal(hr.getAttribute('data-variant'), 'middle-inset');

    surface.updateComponents([{id: 'root', component: 'Divider', variant: 'full-width'}]);
    assert.equal(hr.getAttribute('data-variant'), 'full-width');
  });

  it('supports vertical orientation and reactive DynamicBoolean updates with ARIA orientation', () => {
    const surface = env.mountSurface(
      [{id: 'root', component: 'Divider', vertical: {'@path': '/isVertical'}}],
      {isVertical: true},
    );

    const hr = surface.rootEl.querySelector('hr.a2ui-f-divider')!;
    assert.equal(hr.getAttribute('data-vertical'), 'true');
    assert.equal(hr.getAttribute('aria-orientation'), 'vertical');

    surface.updateData('/isVertical', false);
    assert.equal(hr.getAttribute('data-vertical'), 'false');
    assert.equal(hr.getAttribute('aria-orientation'), 'horizontal');
  });

  it('resolves dividerColor semantic tokens and CustomColor values and clears when omitted', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Divider', dividerColor: 'sys-color-outline'},
    ]);

    const hr = surface.rootEl.querySelector('hr.a2ui-f-divider') as HTMLHRElement;
    assert.equal(
      hr.style.getPropertyValue('--a2ui-divider-color'),
      'var(--a2ui-sys-color-outline)',
    );

    // Light-only CustomColor.
    surface.updateComponents([
      {id: 'root', component: 'Divider', dividerColor: {lightMode: '#123456'}},
    ]);
    assert.equal(hr.style.getPropertyValue('--a2ui-divider-color'), '#123456');

    // Light + dark CustomColor with high-contrast overrides emits reactive color-mix().
    surface.updateComponents([
      {
        id: 'root',
        component: 'Divider',
        dividerColor: {
          lightMode: '#123456',
          darkMode: '#abcdef',
          highContrastLightMode: '#000000',
          highContrastDarkMode: '#ffffff',
        },
      },
    ]);
    assert.equal(
      hr.style.getPropertyValue('--a2ui-divider-color'),
      'color-mix(in srgb, light-dark(#000000, #ffffff) calc(var(--a2ui-contrast-high, 0) * 100%), light-dark(#123456, #abcdef))',
    );

    // Light + dark CustomColor without contrast overrides emits light-dark().
    surface.updateComponents([
      {
        id: 'root',
        component: 'Divider',
        variant: 'inset',
        dividerColor: {
          lightMode: '#123456',
          darkMode: '#abcdef',
        },
      },
    ]);
    assert.equal(hr.style.getPropertyValue('--a2ui-divider-color'), 'light-dark(#123456, #abcdef)');

    // Clearing dividerColor removes the custom property.
    surface.updateComponents([{id: 'root', component: 'Divider'}]);
    assert.equal(hr.style.getPropertyValue('--a2ui-divider-color'), '');
  });

  it('applies weight and visible toggles inherited from A2uiFoundationElement', () => {
    const surface = env.mountSurface([
      {id: 'root', component: 'Row', children: ['div']},
      {id: 'div', component: 'Divider', weight: 1, visible: true},
    ]);

    const divEl = surface.rootEl.children[0] as HTMLElement;
    assert.equal(divEl.style.flexGrow, '1');
    assert.equal(divEl.hidden, false);

    surface.updateComponents([{id: 'div', component: 'Divider', visible: false}]);
    assert.equal(divEl.hidden, true);
  });
});
