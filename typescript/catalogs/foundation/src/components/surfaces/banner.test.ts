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

import {getValue, peekValue, signal} from '@a2ui/web_core/reactivity';
import type {ComponentNode} from '@a2ui/web_core/resolution';

import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationBannerElement', () => {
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

  it('renders optional title, text, icon, and prioritizes leading image over icon', () => {
    const simple = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        text: 'Connection restored',
      },
    ]);

    const simpleContainer = simple.rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.ok(simpleContainer);
    assert.equal(simpleContainer.getAttribute('role'), 'status');
    assert.equal(simpleContainer.querySelector('.a2ui-f-banner-title'), null);
    assert.equal(
      simpleContainer.querySelector('.a2ui-f-banner-text')?.textContent,
      'Connection restored',
    );
    assert.equal(simpleContainer.querySelector('button[aria-label="Dismiss banner"]'), null);

    const withIcon = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        title: 'Maintenance window',
        text: 'Services restart at midnight.',
        icon: 'sys-icon-info',
      },
    ]);

    const iconContainer = withIcon.rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.ok(iconContainer.querySelector('svg[data-icon-name="sys-icon-info"]'));
    assert.equal(iconContainer.querySelector('img.a2ui-f-banner-image'), null);
    assert.equal(
      iconContainer.querySelector('.a2ui-f-banner-title')?.textContent,
      'Maintenance window',
    );
    assert.equal(
      iconContainer.querySelector('.a2ui-f-banner-text')?.textContent,
      'Services restart at midnight.',
    );

    // Leading image takes precedence over icon when both are provided.
    const withImage = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        title: 'Release available',
        text: 'Version 2.0 is ready.',
        icon: 'sys-icon-sparkles',
        image: 'https://example.com/thumb.png',
      },
    ]);

    const imgContainer = withImage.rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    const img = imgContainer.querySelector('img.a2ui-f-banner-image') as HTMLImageElement;
    assert.ok(img);
    assert.equal(img.src, 'https://example.com/thumb.png');
    assert.equal(imgContainer.querySelector('svg[data-icon-name="sys-icon-sparkles"]'), null);

    // Unsafe image URL is rejected without rendering an image or falling back to icon.
    const unsafeImage = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        text: 'Blocked image',
        icon: 'sys-icon-warning',
        image: 'javascript:alert(1)',
      },
    ]);
    assert.equal(unsafeImage.rootEl.querySelector('img'), null);
    assert.equal(unsafeImage.rootEl.querySelector('svg'), null);
  });

  it('dispatches action events and reactively updates title, text, and dynamic action labels', async () => {
    const {rootEl, actions, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Banner',
          title: {'@path': '/title'},
          text: {'@path': '/text'},
          actions: [
            {
              label: {'@path': '/retryLabel'},
              action: {event: {name: 'retry_sync', context: {attempt: 2}}},
            },
            {label: 'Details', action: {event: {name: 'open_details'}}},
          ],
        },
      ],
      {title: 'Sync paused', text: 'Offline mode active', retryLabel: 'Retry'},
    );

    const buttons = rootEl.querySelectorAll(
      '.a2ui-f-banner-actions button',
    ) as NodeListOf<HTMLButtonElement>;
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].textContent, 'Retry');
    assert.equal(buttons[0].getAttribute('data-variant'), 'text');
    assert.equal(buttons[0].getAttribute('data-f-size'), 'small');
    assert.equal(buttons[1].textContent, 'Details');

    buttons[0].click();
    buttons[1].click();
    await flushTick();

    assert.equal(actions.length, 2);
    assert.equal(actions[0].name, 'retry_sync');
    assert.deepEqual(actions[0].context, {attempt: 2});
    assert.equal(actions[1].name, 'open_details');

    const initialContainer = rootEl.querySelector('div.a2ui-f-banner');
    const initialTitle = rootEl.querySelector('.a2ui-f-banner-title');
    const initialText = rootEl.querySelector('.a2ui-f-banner-text');
    const initialActionBtn = buttons[0];
    initialActionBtn.focus();

    updateData('/title', 'Sync resumed');
    updateData('/text', 'All changes saved');
    updateData('/retryLabel', 'Sync now');
    assert.strictEqual(rootEl.querySelector('div.a2ui-f-banner'), initialContainer);
    assert.strictEqual(rootEl.querySelector('.a2ui-f-banner-title'), initialTitle);
    assert.strictEqual(rootEl.querySelector('.a2ui-f-banner-text'), initialText);
    assert.strictEqual(rootEl.querySelector('.a2ui-f-banner-actions button'), initialActionBtn);
    assert.strictEqual(document.activeElement, initialActionBtn);
    assert.equal(rootEl.querySelector('.a2ui-f-banner-title')?.textContent, 'Sync resumed');
    assert.equal(rootEl.querySelector('.a2ui-f-banner-text')?.textContent, 'All changes saved');
    assert.equal(rootEl.querySelector('.a2ui-f-banner-actions button')?.textContent, 'Sync now');
  });

  it('dismisses via closeButton, ignores updates while dismissed, and resets on reconnect or new node', () => {
    const first = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Banner',
          text: {'@path': '/msg'},
          closeButton: true,
          '@accessibility': {label: 'Status banner'},
        },
      ],
      {msg: 'First banner'},
    );

    const closeBtn = first.rootEl.querySelector(
      'button[aria-label="Dismiss banner"]',
    ) as HTMLButtonElement;
    assert.ok(closeBtn);
    assert.ok(closeBtn.querySelector('svg[data-icon-name="sys-icon-close"]'));
    assert.equal(
      first.rootEl.querySelector('.a2ui-f-banner')?.getAttribute('aria-label'),
      'Status banner',
    );

    closeBtn.click();
    assert.equal(first.rootEl.hidden, true);
    assert.equal(first.rootEl.children.length, 0);

    // Reactive updates on the same node do not resurrect a dismissed banner.
    first.updateData('/msg', 'Updated while dismissed');
    assert.equal(first.rootEl.hidden, true);
    assert.equal(first.rootEl.children.length, 0);

    // Disconnecting resets dismissed state so reconnecting renders again.
    first.rootEl.remove();
    document.body.appendChild(first.rootEl);
    assert.equal(first.rootEl.hidden, false);
    assert.equal(first.rootEl.children.length, 1);
    assert.equal(
      first.rootEl.querySelector('.a2ui-f-banner-text')?.textContent,
      'Updated while dismissed',
    );

    // Dismiss again, then assign a new ComponentNode to verify node change resets dismissed.
    (
      first.rootEl.querySelector('button[aria-label="Dismiss banner"]') as HTMLButtonElement
    ).click();
    assert.equal(first.rootEl.hidden, true);
    assert.equal(first.rootEl.children.length, 0);

    const second = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        text: 'Replacement node banner',
      },
    ]);
    const replacementNode = getValue(second.resolver.rootNode)!;
    first.rootEl.node = replacementNode;
    assert.equal(first.rootEl.hidden, false);
    assert.equal(first.rootEl.children.length, 1);
    assert.equal(
      first.rootEl.querySelector('.a2ui-f-banner-text')?.textContent,
      'Replacement node banner',
    );

    // Toggling visible: false -> true resets dismissed state and re-renders.
    const visControlled = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Banner',
          text: 'Re-showable banner',
          closeButton: true,
          visible: {'@path': '/vis'},
        },
      ],
      {vis: true},
    );
    (
      visControlled.rootEl.querySelector('button[aria-label="Dismiss banner"]') as HTMLButtonElement
    ).click();
    assert.equal(visControlled.rootEl.hidden, true);
    visControlled.updateData('/vis', false);
    assert.equal(visControlled.rootEl.hidden, true);
    visControlled.updateData('/vis', true);
    assert.equal(visControlled.rootEl.hidden, false);
    assert.equal(
      visControlled.rootEl.querySelector('.a2ui-f-banner-text')?.textContent,
      'Re-showable banner',
    );
  });

  it('applies containerColor, contentColor override, CustomColor, containerShape, @accessibility, and visible=false', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Banner',
          text: 'Critical failure',
          containerColor: 'sys-color-danger',
          containerShape: 'sys-shape-large',
          visible: {'@path': '/visible'},
          '@accessibility': {label: 'Failure notice'},
        },
      ],
      {visible: true},
    );

    let container = rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.equal(container.getAttribute('role'), 'alert');
    assert.equal(container.getAttribute('data-has-color'), 'true');
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-bg'),
      'var(--a2ui-sys-color-danger)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-fg'),
      'var(--a2ui-sys-color-danger-foreground)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-radius'),
      'var(--a2ui-sys-shape-large)',
    );
    assert.equal(container.getAttribute('aria-label'), 'Failure notice');

    // Explicit contentColor overrides paired foreground on CustomColor or token containerColor.
    updateComponents([
      {
        id: 'root',
        component: 'Banner',
        text: 'Custom notice',
        containerColor: {lightMode: '#112233', darkMode: '#445566'},
        contentColor: {lightMode: '#ffffff', darkMode: '#eeeeee'},
        containerShape: 'sys-shape-small',
        visible: {'@path': '/visible'},
      },
    ]);

    container = rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.equal(container.getAttribute('role'), 'status');
    assert.equal(container.getAttribute('data-has-color'), 'true');
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-bg'),
      'light-dark(#112233, #445566)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-fg'),
      'light-dark(#ffffff, #eeeeee)',
    );
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-radius'),
      'var(--a2ui-sys-shape-small)',
    );

    // contentColor without containerColor sets data-has-fg without stripping the default border.
    updateComponents([
      {
        id: 'root',
        component: 'Banner',
        text: 'Foreground only',
        contentColor: 'sys-color-primary',
        visible: {'@path': '/visible'},
      },
    ]);
    container = rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.equal(container.hasAttribute('data-has-color'), false);
    assert.equal(container.getAttribute('data-has-fg'), 'true');
    assert.equal(
      container.style.getPropertyValue('--a2ui-banner-fg'),
      'var(--a2ui-sys-color-primary)',
    );

    // Omitting contentColor on CustomColor clears --a2ui-banner-fg.
    updateComponents([
      {
        id: 'root',
        component: 'Banner',
        text: 'Custom bg only',
        containerColor: {lightMode: '#112233', darkMode: '#445566'},
        visible: {'@path': '/visible'},
      },
    ]);
    container = rootEl.querySelector('div.a2ui-f-banner') as HTMLElement;
    assert.equal(container.style.getPropertyValue('--a2ui-banner-fg'), '');
    assert.equal(container.hasAttribute('data-has-fg'), false);

    updateData('/visible', false);
    assert.equal(rootEl.hidden, true);
  });

  it('skips null or non-object entries in actions without throwing', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'Banner',
        text: 'Resilient banner',
        actions: [{label: 'Retry', action: {event: {name: 'retry_ok'}}}],
      },
    ]);

    const baseNode = rootEl.node!;
    const baseProps = peekValue(baseNode.props);
    const validRawAction = (baseProps['actions'] as unknown[])[0];
    rootEl.node = Object.assign(Object.create(baseNode) as ComponentNode, {
      props: signal({
        ...baseProps,
        actions: [null, ['bad-action'], validRawAction],
      }),
    });

    const btns = rootEl.querySelectorAll('.a2ui-f-banner-actions button');
    assert.equal(btns.length, 1);
    assert.equal(btns[0].textContent, 'Retry');
    (btns[0] as HTMLButtonElement).click();
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'retry_ok');
  });
});
