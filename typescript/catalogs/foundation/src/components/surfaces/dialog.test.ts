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

import {type FoundationTestEnv, flushTick, setupFoundationTestEnv} from '../testing/harness.js';

describe('A2uiFoundationDialogElement', () => {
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

  it('opens modal from trigger, updates two-way open binding, and renders header, icon, body, and actions', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Delete item?',
          icon: 'sys-icon-warning',
          supportingText: 'This action cannot be undone.',
          open: {'@path': '/dialogOpen'},
          trigger: 'open_btn',
          children: ['body_txt'],
          actions: ['cancel_btn', 'confirm_btn'],
        },
        {id: 'open_btn', component: 'Button', labelText: 'Delete'},
        {id: 'body_txt', component: 'Text', text: 'All associated records will be removed.'},
        {
          id: 'cancel_btn',
          component: 'Button',
          labelText: 'Cancel',
          action: {event: {name: 'dialog_cancel'}},
        },
        {
          id: 'confirm_btn',
          component: 'Button',
          labelText: 'Confirm',
          action: {event: {name: 'dialog_confirm'}},
        },
      ],
      {dialogOpen: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;

    const triggerSlot = rootEl.querySelector('.a2ui-f-dialog-trigger') as HTMLDivElement;
    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    assert.equal(triggerSlot.hidden, false);
    assert.equal(dialogEl.getAttribute('data-variant'), 'basic');
    assert.equal(dialogEl.hasAttribute('open'), false);

    // Verify icon, title + aria-labelledby, supportingText + aria-describedby, children, and actions.
    assert.ok(
      dialogEl.querySelector('.a2ui-f-dialog-title-row svg[data-icon-name="sys-icon-warning"]'),
    );
    const titleEl = dialogEl.querySelector('h2.a2ui-f-dialog-title') as HTMLHeadingElement;
    const supportingEl = dialogEl.querySelector(
      'p.a2ui-f-dialog-supporting',
    ) as HTMLParagraphElement;
    assert.equal(titleEl.textContent, 'Delete item?');
    assert.equal(supportingEl.textContent, 'This action cannot be undone.');
    assert.ok(titleEl.id);
    assert.ok(supportingEl.id);
    assert.equal(dialogEl.getAttribute('aria-labelledby'), titleEl.id);
    assert.equal(dialogEl.getAttribute('aria-describedby'), supportingEl.id);
    assert.equal(
      dialogEl.querySelector('.a2ui-f-dialog-body .a2ui-f-text')?.textContent,
      'All associated records will be removed.',
    );
    const footerBtns = dialogEl.querySelectorAll('.a2ui-f-dialog-footer button');
    assert.equal(footerBtns.length, 2);
    assert.equal(footerBtns[0].textContent, 'Cancel');
    assert.equal(footerBtns[1].textContent, 'Confirm');

    // Clicking trigger sets two-way /dialogOpen binding to true and opens the dialog.
    const triggerBtn = triggerSlot.querySelector('button') as HTMLButtonElement;
    triggerBtn.click();
    assert.equal(dm.get('/dialogOpen'), true);
    assert.equal(dialogEl.hasAttribute('open'), true);

    // Clicking an action inside footer dispatches action without closing via backdrop click.
    (footerBtns[1] as HTMLButtonElement).click();
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'dialog_confirm');
    assert.equal(dialogEl.hasAttribute('open'), true);
  });

  it('supports variant="full-screen", hides optional trigger/title/icon/supportingText when omitted, and clears ARIA links', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          variant: 'full-screen',
          title: {'@path': '/title'},
          supportingText: {'@path': '/supporting'},
          icon: {'@path': '/icon'},
          open: true,
        },
      ],
      {title: 'Full Screen Editor', supporting: 'Step 1 of 2', icon: 'sys-icon-edit'},
    );

    const triggerSlot = rootEl.querySelector('.a2ui-f-dialog-trigger') as HTMLDivElement;
    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    const titleEl = dialogEl.querySelector('h2.a2ui-f-dialog-title') as HTMLHeadingElement;
    const supportingEl = dialogEl.querySelector(
      'p.a2ui-f-dialog-supporting',
    ) as HTMLParagraphElement;

    const headerEl = dialogEl.querySelector('header.a2ui-f-dialog-header') as HTMLElement;
    const bodyEl = dialogEl.querySelector('section.a2ui-f-dialog-body') as HTMLElement;
    const footerEl = dialogEl.querySelector('footer.a2ui-f-dialog-footer') as HTMLElement;

    assert.equal(triggerSlot.hidden, true);
    assert.equal(headerEl.hidden, false);
    assert.equal(bodyEl.hidden, true);
    assert.equal(footerEl.hidden, true);
    assert.equal(dialogEl.getAttribute('data-variant'), 'full-screen');
    assert.equal(dialogEl.hasAttribute('open'), true);
    assert.ok(dialogEl.getAttribute('aria-labelledby'));
    assert.ok(dialogEl.getAttribute('aria-describedby'));

    updateData('/title', undefined);
    updateData('/supporting', undefined);
    updateData('/icon', undefined);

    assert.equal(headerEl.hidden, true);
    assert.equal(titleEl.hidden, true);
    assert.equal(supportingEl.hidden, true);
    assert.equal(dialogEl.hasAttribute('aria-labelledby'), false);
    assert.equal(dialogEl.hasAttribute('aria-describedby'), false);
    assert.equal(dialogEl.querySelector('svg'), null);
  });

  it('closes on backdrop click and native close event, updating two-way open binding', () => {
    const {rootEl, processor, surfaceId, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Dismiss test',
          open: {'@path': '/open'},
          children: ['content_txt'],
        },
        {id: 'content_txt', component: 'Text', text: 'Inside dialog'},
      ],
      {open: true},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    const innerEl = dialogEl.querySelector('.a2ui-f-dialog-inner') as HTMLElement;
    assert.equal(dialogEl.hasAttribute('open'), true);

    // Clicking inside dialog inner content does not dismiss the dialog.
    innerEl.click();
    assert.equal(dm.get('/open'), true);
    assert.equal(dialogEl.hasAttribute('open'), true);

    // Dragging selection from inside the dialog out onto the backdrop must not dismiss it.
    innerEl.dispatchEvent(new env.dom.window.Event('pointerdown', {bubbles: true}));
    dialogEl.click();
    assert.equal(dm.get('/open'), true);
    assert.equal(dialogEl.hasAttribute('open'), true);

    // Clicking directly on the <dialog> backdrop closes it and updates /open to false.
    dialogEl.dispatchEvent(new env.dom.window.Event('pointerdown', {bubbles: true}));
    dialogEl.click();
    assert.equal(dm.get('/open'), false);
    assert.equal(dialogEl.hasAttribute('open'), false);

    // Re-open via data model, then simulate native <dialog> close event (e.g., Escape cancel).
    updateData('/open', true);
    assert.equal(dialogEl.hasAttribute('open'), true);
    dialogEl.removeAttribute('open');
    dialogEl.dispatchEvent(new env.dom.window.Event('close'));
    assert.equal(dm.get('/open'), false);
  });

  it('closes modal when visible transitions to false and re-opens when visible returns to true', () => {
    const {rootEl, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Visibility controlled',
          open: true,
          visible: {'@path': '/visible'},
        },
      ],
      {visible: true},
    );

    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    assert.equal(rootEl.hidden, false);
    assert.equal(dialogEl.hasAttribute('open'), true);

    updateData('/visible', false);
    assert.equal(rootEl.hidden, true);
    assert.equal(dialogEl.hasAttribute('open'), false);

    updateData('/visible', true);
    assert.equal(rootEl.hidden, false);
    assert.equal(dialogEl.hasAttribute('open'), true);
  });

  it('clears stale --a2ui-dialog-fg when switching containerColor from token to CustomColor and applies shape and @accessibility', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Dialog',
        open: true,
        containerColor: 'sys-color-info',
        containerShape: 'sys-shape-large',
        '@accessibility': {label: 'Information modal'},
      },
    ]);

    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    assert.equal(dialogEl.style.getPropertyValue('--a2ui-dialog-bg'), 'var(--a2ui-sys-color-info)');
    assert.equal(
      dialogEl.style.getPropertyValue('--a2ui-dialog-fg'),
      'var(--a2ui-sys-color-info-foreground)',
    );
    assert.equal(
      dialogEl.style.getPropertyValue('--a2ui-dialog-radius'),
      'var(--a2ui-sys-shape-large)',
    );
    assert.equal(dialogEl.getAttribute('aria-label'), 'Information modal');

    // Switching from token to CustomColor must remove the stale --a2ui-dialog-fg.
    updateComponents([
      {
        id: 'root',
        component: 'Dialog',
        open: true,
        containerColor: {lightMode: '#fefefe', darkMode: '#121212'},
      },
    ]);
    assert.equal(
      dialogEl.style.getPropertyValue('--a2ui-dialog-bg'),
      'light-dark(#fefefe, #121212)',
    );
    assert.equal(dialogEl.style.getPropertyValue('--a2ui-dialog-fg'), '');
    assert.equal(dialogEl.style.getPropertyValue('--a2ui-dialog-radius'), '');

    // Removing containerColor clears --a2ui-dialog-bg as well.
    updateComponents([
      {
        id: 'root',
        component: 'Dialog',
        open: true,
      },
    ]);
    assert.equal(dialogEl.style.getPropertyValue('--a2ui-dialog-bg'), '');
    assert.equal(dialogEl.style.getPropertyValue('--a2ui-dialog-fg'), '');
  });

  it('omits aria-labelledby when both title and @accessibility.label are provided', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Dialog',
        open: true,
        title: 'Visible Dialog Title',
        '@accessibility': {label: 'Custom modal label'},
      },
    ]);

    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    assert.equal(dialogEl.getAttribute('aria-label'), 'Custom modal label');
    assert.equal(dialogEl.hasAttribute('aria-labelledby'), false);

    updateComponents([
      {
        id: 'root',
        component: 'Dialog',
        open: true,
        title: 'Visible Dialog Title',
      },
    ]);
    assert.equal(dialogEl.hasAttribute('aria-label'), false);
    assert.equal(
      dialogEl.getAttribute('aria-labelledby'),
      dialogEl.querySelector('h2.a2ui-f-dialog-title')?.id,
    );
  });

  it('ignores direct clicks on triggerSlot and clicks on disabled/aria-disabled triggers', () => {
    const {rootEl, processor, surfaceId} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Guarded Dialog',
          open: {'@path': '/dialogOpen'},
          trigger: 'disabled_card',
        },
        {
          id: 'disabled_card',
          component: 'Card',
          title: 'Disabled trigger card',
          disabled: true,
          action: {event: {name: 'noop'}},
        },
      ],
      {dialogOpen: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const triggerSlot = rootEl.querySelector('.a2ui-f-dialog-trigger') as HTMLDivElement;
    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    const disabledCard = triggerSlot.querySelector('section.a2ui-f-card') as HTMLElement;
    const cardTitle = disabledCard.querySelector('h3.a2ui-f-card-title') as HTMLElement;

    assert.equal(disabledCard.getAttribute('aria-disabled'), 'true');

    // Direct click on empty triggerSlot must not open the dialog.
    triggerSlot.click();
    assert.equal(dm.get('/dialogOpen'), false);
    assert.equal(dialogEl.hasAttribute('open'), false);

    // Click on an aria-disabled="true" trigger child must not open the dialog.
    cardTitle.click();
    assert.equal(dm.get('/dialogOpen'), false);
    assert.equal(dialogEl.hasAttribute('open'), false);
  });

  it('preserves bound open @path when visible toggles false -> true even if close() fires a native close event', () => {
    const {rootEl, processor, surfaceId, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Bound open + visible',
          open: {'@path': '/dialogOpen'},
          visible: {'@path': '/visible'},
        },
      ],
      {dialogOpen: true, visible: true},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    // Simulate browser native dialog.close() behavior (clears open attribute and dispatches close).
    dialogEl.close = () => {
      dialogEl.removeAttribute('open');
      dialogEl.dispatchEvent(new env.dom.window.Event('close'));
    };

    assert.equal(dialogEl.hasAttribute('open'), true);
    assert.equal(dm.get('/dialogOpen'), true);

    updateData('/visible', false);
    assert.equal(rootEl.hidden, true);
    assert.equal(dialogEl.hasAttribute('open'), false);
    assert.equal(dm.get('/dialogOpen'), true);

    updateData('/visible', true);
    assert.equal(rootEl.hidden, false);
    assert.equal(dialogEl.hasAttribute('open'), true);
    assert.equal(dm.get('/dialogOpen'), true);
  });

  it('closes dialogEl on disconnect and on node = undefined without mutating a bound open @path', () => {
    // Case 1: element removed from DOM (disconnectedCallback).
    const disconnected = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Disconnect test',
          open: {'@path': '/openOnDisconnect'},
        },
      ],
      {openOnDisconnect: true},
    );
    const dm1 = disconnected.processor.model.getSurface(disconnected.surfaceId)!.dataModel;
    const dialog1 = disconnected.rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    dialog1.close = () => {
      dialog1.removeAttribute('open');
      dialog1.dispatchEvent(new env.dom.window.Event('close'));
    };

    assert.equal(dialog1.hasAttribute('open'), true);
    disconnected.rootEl.remove();
    assert.equal(dialog1.hasAttribute('open'), false);
    assert.equal(dm1.get('/openOnDisconnect'), true);

    // Case 2: node cleared while still connected (el.node = undefined).
    const detachedNode = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Dialog',
          title: 'Node unset test',
          open: {'@path': '/openOnNodeUnset'},
        },
      ],
      {openOnNodeUnset: true},
    );
    const dm2 = detachedNode.processor.model.getSurface(detachedNode.surfaceId)!.dataModel;
    const dialog2 = detachedNode.rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    dialog2.close = () => {
      dialog2.removeAttribute('open');
      dialog2.dispatchEvent(new env.dom.window.Event('close'));
    };

    assert.equal(dialog2.hasAttribute('open'), true);
    detachedNode.rootEl.node = undefined;
    assert.equal(detachedNode.rootEl.isConnected, true);
    assert.equal(dialog2.hasAttribute('open'), false);
    assert.equal(dm2.get('/openOnNodeUnset'), true);
  });
});
