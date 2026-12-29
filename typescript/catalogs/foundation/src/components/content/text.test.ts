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

import {setMarkdownRenderer} from '@a2ui/web_core/universal/host';

import {flushTick, type FoundationTestEnv, setupFoundationTestEnv} from '../testing/harness.js';

describe('Text (a2ui-foundation-text)', () => {
  let env: FoundationTestEnv;

  before(async () => {
    env = await setupFoundationTestEnv();
  });

  afterEach(() => {
    setMarkdownRenderer(undefined);
    env.cleanupAll();
  });

  after(() => {
    env.teardown();
  });

  it('renders plain text with default body typography and updates reactively in place', () => {
    const {rootEl, updateData} = env.mountSurface(
      [{id: 'root', component: 'Text', text: {'@path': '/message'}}],
      {message: 'Hello Foundation'},
    );

    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    assert.ok(textEl);
    assert.equal(textEl.textContent, 'Hello Foundation');
    assert.ok(textEl.classList.contains('a2ui-f-sys-typescale-body'));

    updateData('/message', 'Updated message');
    assert.equal(rootEl.querySelector('.a2ui-f-text'), textEl);
    assert.equal(textEl.textContent, 'Updated message');
  });

  it('applies typography classes for all textStyle tokens', () => {
    const tokens = [
      'sys-typescale-headline',
      'sys-typescale-title',
      'sys-typescale-body',
      'sys-typescale-label',
      'sys-typescale-caption',
    ] as const;

    for (const token of tokens) {
      const {rootEl, cleanup} = env.mountSurface([
        {id: 'root', component: 'Text', text: token, textStyle: token},
      ]);
      const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
      assert.equal(textEl.className, `a2ui-f-text a2ui-f-${token}`);
      cleanup();
    }
  });

  it('sets and clears --a2ui-text-color for semantic tokens and CustomColor', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Text', text: 'Colored', textColor: 'sys-color-primary'},
    ]);

    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    assert.equal(
      textEl.style.getPropertyValue('--a2ui-text-color'),
      'var(--a2ui-sys-color-primary)',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Text',
        text: 'Custom',
        textColor: {
          lightMode: '#112233',
          darkMode: '#ddeeff',
          highContrastLightMode: '#000000',
          highContrastDarkMode: '#ffffff',
        },
      },
    ]);
    assert.equal(
      textEl.style.getPropertyValue('--a2ui-text-color'),
      'color-mix(in srgb, light-dark(#000000, #ffffff) calc(var(--a2ui-contrast-high, 0) * 100%), light-dark(#112233, #ddeeff))',
    );

    updateComponents([
      {
        id: 'root',
        component: 'Text',
        text: 'Plain custom',
        textColor: {
          lightMode: '#112233',
          darkMode: '#ddeeff',
        },
      },
    ]);
    assert.equal(
      textEl.style.getPropertyValue('--a2ui-text-color'),
      'light-dark(#112233, #ddeeff)',
    );

    updateComponents([{id: 'root', component: 'Text', text: 'Default'}]);
    assert.equal(textEl.style.getPropertyValue('--a2ui-text-color'), '');
  });

  it('handles visible and weight host properties', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Text',
          text: 'Weighted',
          weight: 2,
          visible: {'@path': '/show'},
        },
      ],
      {show: false},
    );

    assert.equal(rootEl.hidden, true);
    assert.equal(rootEl.style.flexGrow, '2');
    assert.equal(rootEl.querySelector('.a2ui-f-text'), null);

    updateData('/show', true);
    assert.equal(rootEl.hidden, false);
    assert.equal(rootEl.querySelector('.a2ui-f-text')?.textContent, 'Weighted');
  });

  it('renders Markdown asynchronously via setMarkdownRenderer with block renderMode', async () => {
    const calls: Array<{text: string; options: unknown}> = [];
    setMarkdownRenderer(async (text, options) => {
      calls.push({text, options});
      return `<p><strong>${text}</strong></p>`;
    });

    const {rootEl} = env.mountSurface([{id: 'root', component: 'Text', text: '**Bold**'}]);

    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    // Plain text is shown immediately while async markdown resolves.
    assert.equal(textEl.textContent, '**Bold**');

    await flushTick();
    assert.deepEqual(calls, [{text: '**Bold**', options: {renderMode: 'block'}}]);
    assert.equal(textEl.innerHTML, '<p><strong>**Bold**</strong></p>');
  });

  it('falls back to plain text without unhandled rejection when markdown renderer rejects', async () => {
    setMarkdownRenderer(async () => {
      throw new Error('Markdown failure');
    });

    const {rootEl} = env.mountSurface([{id: 'root', component: 'Text', text: 'Fallback text'}]);
    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    assert.equal(textEl.textContent, 'Fallback text');

    await flushTick();
    assert.equal(textEl.textContent, 'Fallback text');
    assert.equal(textEl.innerHTML, 'Fallback text');
  });

  it('ignores stale markdown responses and disconnected elements, and skips empty text', async () => {
    const resolvers: Array<(html: string) => void> = [];
    let callCount = 0;
    setMarkdownRenderer(
      () =>
        new Promise<string>(resolve => {
          callCount++;
          resolvers.push(resolve);
        }),
    );

    const {rootEl, updateData, cleanup} = env.mountSurface(
      [{id: 'root', component: 'Text', text: {'@path': '/content'}}],
      {content: 'First'},
    );
    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    assert.equal(callCount, 1);

    // Update before the first promise resolves; stale first response must not win.
    updateData('/content', 'Second');
    assert.equal(callCount, 2);
    resolvers[1]('<p>Second HTML</p>');
    await flushTick();
    assert.equal(textEl.innerHTML, '<p>Second HTML</p>');

    resolvers[0]('<p>Stale First HTML</p>');
    await flushTick();
    assert.equal(textEl.innerHTML, '<p>Second HTML</p>');

    // Empty text skips the markdown renderer.
    updateData('/content', '');
    assert.equal(callCount, 2);
    assert.equal(textEl.textContent, '');

    // Disconnected element ignores late markdown resolution.
    updateData('/content', 'Third');
    assert.equal(callCount, 3);
    cleanup();
    resolvers[2]('<p>Disconnected HTML</p>');
    await flushTick();
    assert.equal(textEl.textContent, 'Third');
  });

  it('does not re-invoke markdown renderer or clear rendered HTML on style-only updates', async () => {
    let callCount = 0;
    setMarkdownRenderer(async text => {
      callCount++;
      return `<p><em>${text}</em></p>`;
    });

    const {rootEl, updateComponents} = env.mountSurface([
      {id: 'root', component: 'Text', text: '*Styled*', textStyle: 'sys-typescale-body'},
    ]);
    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;

    await flushTick();
    assert.equal(callCount, 1);
    assert.equal(textEl.innerHTML, '<p><em>*Styled*</em></p>');

    // Updating textColor and textStyle without changing text must keep rendered HTML
    // and skip re-invoking the markdown renderer.
    updateComponents([
      {
        id: 'root',
        component: 'Text',
        text: '*Styled*',
        textStyle: 'sys-typescale-title',
        textColor: 'sys-color-primary',
      },
    ]);
    assert.equal(callCount, 1);
    assert.equal(textEl.className, 'a2ui-f-text a2ui-f-sys-typescale-title');
    assert.equal(
      textEl.style.getPropertyValue('--a2ui-text-color'),
      'var(--a2ui-sys-color-primary)',
    );
    assert.equal(textEl.innerHTML, '<p><em>*Styled*</em></p>');
  });

  it('falls back to plain text without throwing when markdown renderer throws synchronously', async () => {
    setMarkdownRenderer(() => {
      throw new Error('Synchronous markdown failure');
    });

    const {rootEl} = env.mountSurface([
      {id: 'root', component: 'Text', text: 'Sync fallback text'},
    ]);
    const textEl = rootEl.querySelector('.a2ui-f-text') as HTMLDivElement;
    assert.equal(textEl.textContent, 'Sync fallback text');

    await flushTick();
    assert.equal(textEl.textContent, 'Sync fallback text');
    assert.equal(textEl.innerHTML, 'Sync fallback text');
  });
});
