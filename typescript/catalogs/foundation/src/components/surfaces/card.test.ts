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

describe('A2uiFoundationCardElement', () => {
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

  it('renders elevated, filled, and outlined variants with title, subtitle, children, and aria-labelledby', () => {
    const elevated = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Card',
          title: {'@path': '/title'},
          subtitle: {'@path': '/subtitle'},
          children: ['body_txt'],
        },
        {id: 'body_txt', component: 'Text', text: 'Card body content'},
      ],
      {title: 'Project Alpha', subtitle: 'Updated today'},
    );

    const card = elevated.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    const header = card.querySelector('header.a2ui-f-card-header') as HTMLElement;
    const titleEl = card.querySelector('h3.a2ui-f-card-title') as HTMLHeadingElement;
    const subtitleEl = card.querySelector('p.a2ui-f-card-subtitle') as HTMLParagraphElement;
    const bodyEl = card.querySelector('div.a2ui-f-card-body') as HTMLDivElement;

    assert.equal(card.getAttribute('data-variant'), 'elevated');
    assert.equal(header.hidden, false);
    assert.equal(titleEl.hidden, false);
    assert.equal(titleEl.textContent, 'Project Alpha');
    assert.equal(subtitleEl.hidden, false);
    assert.equal(subtitleEl.textContent, 'Updated today');
    assert.ok(titleEl.id);
    assert.equal(card.getAttribute('aria-labelledby'), titleEl.id);
    assert.equal(bodyEl.hidden, false);
    assert.equal(bodyEl.querySelector('.a2ui-f-text')?.textContent, 'Card body content');

    // Removing title/subtitle hides header and clears aria-labelledby while preserving section DOM node.
    elevated.updateData('/title', undefined);
    elevated.updateData('/subtitle', undefined);
    assert.equal(elevated.rootEl.querySelector('section.a2ui-f-card'), card);
    assert.equal(titleEl.hidden, true);
    assert.equal(subtitleEl.hidden, true);
    assert.equal(header.hidden, true);
    assert.equal(card.hasAttribute('aria-labelledby'), false);

    const filled = env.mountSurface([
      {id: 'root', component: 'Card', variant: 'filled', title: 'Filled'},
    ]);
    assert.equal(
      filled.rootEl.querySelector('section.a2ui-f-card')?.getAttribute('data-variant'),
      'filled',
    );
    assert.equal((filled.rootEl.querySelector('div.a2ui-f-card-body') as HTMLElement).hidden, true);

    const outlined = env.mountSurface([
      {id: 'root', component: 'Card', variant: 'outlined', title: 'Outlined'},
    ]);
    assert.equal(
      outlined.rootEl.querySelector('section.a2ui-f-card')?.getAttribute('data-variant'),
      'outlined',
    );
  });

  it('makes clickable card without interactive children a button with click and Enter/Space dispatch', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Interactive Card',
        action: {event: {name: 'card_open', context: {id: 'c1'}}},
        children: ['card_text'],
      },
      {id: 'card_text', component: 'Text', text: 'Tap anywhere on text'},
    ]);

    const card = rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(card.getAttribute('role'), 'button');
    assert.equal(card.getAttribute('tabindex'), '0');
    assert.equal(card.getAttribute('data-clickable'), 'true');
    assert.equal(card.hasAttribute('aria-disabled'), false);

    // Click on card, title, and non-interactive text plus Enter/Space on card dispatch card_open.
    card.click();
    (card.querySelector('h3.a2ui-f-card-title') as HTMLElement).click();
    (card.querySelector('.a2ui-f-text') as HTMLElement).click();
    card.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    card.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}));
    await flushTick();

    assert.equal(actions.length, 5);
    assert.deepEqual(
      actions.map(a => a.name),
      ['card_open', 'card_open', 'card_open', 'card_open', 'card_open'],
    );
    assert.deepEqual(actions[0].context, {id: 'c1'});
  });

  it('avoids role="button" on clickable cards with interactive children while preserving card click and child control dispatch', async () => {
    const named = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Card',
          title: 'Card With Controls',
          action: {event: {name: 'card_open', context: {id: 'c2'}}},
          children: ['card_text', 'card_btn', 'card_input'],
        },
        {id: 'card_text', component: 'Text', text: 'Tap anywhere on text'},
        {
          id: 'card_btn',
          component: 'Button',
          labelText: 'Nested Button',
          action: {event: {name: 'nested_btn'}},
        },
        {
          id: 'card_input',
          component: 'TextField',
          label: 'Notes',
          value: {'@path': '/notes'},
        },
      ],
      {notes: ''},
    );

    const card = named.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    // Named clickable card with interactive descendants keeps role="region" (never role="button").
    assert.equal(card.getAttribute('role'), 'region');
    assert.equal(card.hasAttribute('tabindex'), false);
    assert.equal(card.getAttribute('data-clickable'), 'true');

    // Clicking the card surface, title, or non-interactive text dispatches card_open.
    card.click();
    (card.querySelector('h3.a2ui-f-card-title') as HTMLElement).click();
    (card.querySelector('.a2ui-f-text') as HTMLElement).click();
    await flushTick();

    assert.equal(named.actions.length, 3);
    assert.deepEqual(
      named.actions.map(a => a.name),
      ['card_open', 'card_open', 'card_open'],
    );

    // Child <button> handles its own click and keyboard events without triggering the card.
    const nestedBtn = named.rootEl.querySelector(
      'a2ui-foundation-button button',
    ) as HTMLButtonElement;
    nestedBtn.click();
    nestedBtn.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}),
    );
    nestedBtn.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}));
    await flushTick();

    assert.equal(named.actions.length, 4);
    assert.equal(named.actions[3].name, 'nested_btn');

    // Child <input> click and Enter/Space must not trigger the card action.
    const nestedInput = named.rootEl.querySelector(
      'a2ui-foundation-text-field input',
    ) as HTMLInputElement;
    nestedInput.click();
    nestedInput.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}),
    );
    nestedInput.dispatchEvent(
      new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}),
    );
    await flushTick();

    assert.equal(named.actions.length, 4);

    // Unnamed clickable card with interactive children omits role completely.
    const unnamed = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        action: {event: {name: 'unnamed_card_open'}},
        children: ['nested_btn'],
      },
      {
        id: 'nested_btn',
        component: 'Button',
        labelText: 'Action',
        action: {event: {name: 'nested_btn_action'}},
      },
    ]);
    const unnamedCard = unnamed.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(unnamedCard.hasAttribute('role'), false);
    assert.equal(unnamedCard.hasAttribute('tabindex'), false);
    assert.equal(unnamedCard.getAttribute('data-clickable'), 'true');
  });

  it('sets aria-disabled and blocks actions when disabled, and omits button semantics when non-clickable', async () => {
    const clickable = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Card',
          title: 'Guarded Card',
          disabled: {'@path': '/disabled'},
          action: {event: {name: 'guard_open'}},
        },
      ],
      {disabled: true},
    );

    const card = clickable.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(card.getAttribute('role'), 'button');
    assert.equal(card.getAttribute('aria-disabled'), 'true');
    assert.equal(card.getAttribute('data-clickable'), 'false');
    assert.equal(card.hasAttribute('tabindex'), false);

    card.click();
    card.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    card.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', {key: ' ', bubbles: true}));
    await flushTick();
    assert.equal(clickable.actions.length, 0);

    // Re-enabling restores tabindex and allows dispatch.
    clickable.updateData('/disabled', false);
    assert.equal(card.hasAttribute('aria-disabled'), false);
    assert.equal(card.getAttribute('tabindex'), '0');
    assert.equal(card.getAttribute('data-clickable'), 'true');
    card.click();
    await flushTick();
    assert.equal(clickable.actions.length, 1);

    // Non-clickable card omits role="button", tabindex, and aria-disabled even if disabled=true.
    const staticCard = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Static Card',
        disabled: true,
      },
    ]);
    const staticSection = staticCard.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(staticSection.getAttribute('role'), 'region');
    assert.notEqual(staticSection.getAttribute('role'), 'button');
    assert.equal(staticSection.hasAttribute('aria-disabled'), false);
    assert.equal(staticSection.hasAttribute('tabindex'), false);
    assert.equal(staticSection.getAttribute('data-clickable'), 'false');
  });

  it('clears stale --a2ui-card-fg when switching containerColor from token to CustomColor and applies shape, @accessibility, and visible', () => {
    const {rootEl, updateComponents, updateData} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Card',
          containerColor: 'sys-color-primary',
          containerShape: 'sys-shape-medium',
          visible: {'@path': '/visible'},
          '@accessibility': {label: 'Featured offer'},
        },
      ],
      {visible: true},
    );

    const card = rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(card.style.getPropertyValue('--a2ui-card-bg'), 'var(--a2ui-sys-color-primary)');
    assert.equal(
      card.style.getPropertyValue('--a2ui-card-fg'),
      'var(--a2ui-sys-color-primary-foreground)',
    );
    assert.equal(card.style.getPropertyValue('--a2ui-card-radius'), 'var(--a2ui-sys-shape-medium)');
    assert.equal(card.getAttribute('aria-label'), 'Featured offer');

    // Switching from token to CustomColor must remove the stale --a2ui-card-fg.
    updateComponents([
      {
        id: 'root',
        component: 'Card',
        containerColor: {lightMode: '#102030'},
        visible: {'@path': '/visible'},
      },
    ]);
    assert.equal(card.style.getPropertyValue('--a2ui-card-bg'), '#102030');
    assert.equal(card.style.getPropertyValue('--a2ui-card-fg'), '');
    assert.equal(card.style.getPropertyValue('--a2ui-card-radius'), '');

    // Removing containerColor clears --a2ui-card-bg as well.
    updateComponents([
      {
        id: 'root',
        component: 'Card',
        visible: {'@path': '/visible'},
      },
    ]);
    assert.equal(card.style.getPropertyValue('--a2ui-card-bg'), '');
    assert.equal(card.style.getPropertyValue('--a2ui-card-fg'), '');

    updateData('/visible', false);
    assert.equal(rootEl.hidden, true);
  });

  it('omits aria-labelledby when both title and @accessibility.label are provided', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Visible Heading',
        '@accessibility': {label: 'Custom accessible name'},
      },
    ]);

    const card = rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(card.getAttribute('aria-label'), 'Custom accessible name');
    assert.equal(card.hasAttribute('aria-labelledby'), false);

    updateComponents([{id: 'root', component: 'Card', title: 'Visible Heading'}]);
    assert.equal(card.hasAttribute('aria-label'), false);
    assert.equal(
      card.getAttribute('aria-labelledby'),
      card.querySelector('h3.a2ui-f-card-title')?.id,
    );
  });

  it('does not dispatch card action when clicking a nested <label> inside a clickable Card', async () => {
    const {rootEl, processor, surfaceId, actions} = env.mountSurface(
      [
        {
          id: 'root',
          component: 'Card',
          title: 'Selectable Card',
          action: {event: {name: 'card_clicked'}},
          children: ['chk'],
        },
        {
          id: 'chk',
          component: 'Checkbox',
          label: 'Accept terms',
          checked: {'@path': '/accepted'},
        },
      ],
      {accepted: false},
    );

    const dm = processor.model.getSurface(surfaceId)!.dataModel;
    const checkboxLabel = rootEl.querySelector(
      'a2ui-foundation-checkbox label',
    ) as HTMLLabelElement;
    assert.ok(checkboxLabel);
    checkboxLabel.click();
    await flushTick();

    assert.equal(actions.length, 0);
    assert.equal(dm.get('/accepted'), true);
  });

  it('ignores clicks on interactive elements inside a nested ShadowRoot child', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Shadow Host Card',
        action: {event: {name: 'card_clicked'}},
        children: ['body_txt'],
      },
      {id: 'body_txt', component: 'Text', text: 'Body'},
    ]);

    const bodyEl = rootEl.querySelector('div.a2ui-f-card-body') as HTMLDivElement;
    const shadowHost = env.dom.window.document.createElement('div');
    const shadowRoot = shadowHost.attachShadow({mode: 'open'});
    const shadowSpan = env.dom.window.document.createElement('span');
    shadowSpan.textContent = 'Non-interactive shadow content';
    const shadowBtn = env.dom.window.document.createElement('button');
    shadowBtn.type = 'button';
    shadowBtn.textContent = 'Shadow Button';
    shadowRoot.appendChild(shadowSpan);
    shadowRoot.appendChild(shadowBtn);
    bodyEl.appendChild(shadowHost);

    // Non-interactive element inside Shadow DOM still bubbles to trigger the card action.
    shadowSpan.click();
    await flushTick();
    assert.equal(actions.length, 1);
    assert.equal(actions[0].name, 'card_clicked');

    // Interactive <button> inside Shadow DOM must not dispatch the card's click action.
    shadowBtn.click();
    await flushTick();
    assert.equal(actions.length, 1);
  });

  it('applies default and explicit spacing and padding CSS custom properties', () => {
    const {rootEl, updateComponents} = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Spaced Card',
        children: ['c1', 'c2'],
      },
      {id: 'c1', component: 'Text', text: 'First'},
      {id: 'c2', component: 'Text', text: 'Second'},
    ]);

    const card = rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(card.style.getPropertyValue('--a2ui-card-gap'), 'var(--a2ui-spacing-small)');
    assert.equal(card.style.getPropertyValue('--a2ui-card-padding'), 'var(--a2ui-padding-compact)');

    const spacingCases: Array<[string, string]> = [
      ['none', 'var(--a2ui-spacing-none)'],
      ['extra-small', 'var(--a2ui-spacing-extra-small)'],
      ['small', 'var(--a2ui-spacing-small)'],
      ['medium', 'var(--a2ui-spacing-medium)'],
      ['large', 'var(--a2ui-spacing-large)'],
      ['extra-large', 'var(--a2ui-spacing-extra-large)'],
    ];
    for (const [spacing, expected] of spacingCases) {
      updateComponents([
        {id: 'root', component: 'Card', title: 'Spaced Card', spacing, children: ['c1', 'c2']},
        {id: 'c1', component: 'Text', text: 'First'},
        {id: 'c2', component: 'Text', text: 'Second'},
      ]);
      assert.equal(card.style.getPropertyValue('--a2ui-card-gap'), expected);
    }

    const paddingCases: Array<[string, string]> = [
      ['none', 'var(--a2ui-padding-none)'],
      ['compact', 'var(--a2ui-padding-compact)'],
      ['roomy', 'var(--a2ui-padding-roomy)'],
    ];
    for (const [padding, expected] of paddingCases) {
      updateComponents([
        {id: 'root', component: 'Card', title: 'Spaced Card', padding, children: ['c1', 'c2']},
        {id: 'c1', component: 'Text', text: 'First'},
        {id: 'c2', component: 'Text', text: 'Second'},
      ]);
      assert.equal(card.style.getPropertyValue('--a2ui-card-padding'), expected);
    }

    // Clearing spacing/padding falls back to schema defaults, and invalid tokens are rejected.
    updateComponents([
      {
        id: 'root',
        component: 'Card',
        title: 'Spaced Card',
        children: ['c1'],
      },
      {id: 'c1', component: 'Text', text: 'First'},
    ]);
    assert.equal(card.style.getPropertyValue('--a2ui-card-gap'), 'var(--a2ui-spacing-small)');
    assert.equal(card.style.getPropertyValue('--a2ui-card-padding'), 'var(--a2ui-padding-compact)');

    assert.throws(() =>
      updateComponents([
        {
          id: 'root',
          component: 'Card',
          title: 'Spaced Card',
          spacing: 'invalid-token',
          padding: 'invalid-token',
          children: ['c1'],
        },
        {id: 'c1', component: 'Text', text: 'First'},
      ]),
    );
  });

  it('sets role="region" on non-clickable cards only when named via title or @accessibility.label', () => {
    const unnamed = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        children: ['body_txt'],
      },
      {id: 'body_txt', component: 'Text', text: 'Unnamed card body'},
    ]);
    const unnamedSection = unnamed.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(unnamedSection.hasAttribute('role'), false);

    const titled = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Named via title',
      },
    ]);
    const titledSection = titled.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(titledSection.getAttribute('role'), 'region');

    const labelled = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        '@accessibility': {label: 'Named via accessibility label'},
      },
    ]);
    const labelledSection = labelled.rootEl.querySelector('section.a2ui-f-card') as HTMLElement;
    assert.equal(labelledSection.getAttribute('role'), 'region');
  });

  it('does not dispatch card action when clicking inside a Light DOM <dialog> child', async () => {
    const {rootEl, actions} = env.mountSurface([
      {
        id: 'root',
        component: 'Card',
        title: 'Card With Dialog',
        action: {event: {name: 'card_clicked'}},
        children: ['nested_dialog'],
      },
      {
        id: 'nested_dialog',
        component: 'Dialog',
        title: 'Nested Dialog',
        open: true,
        children: ['dialog_txt'],
      },
      {id: 'dialog_txt', component: 'Text', text: 'Dialog body text'},
    ]);

    const dialogEl = rootEl.querySelector('dialog.a2ui-f-dialog') as HTMLDialogElement;
    const dialogBodyText = dialogEl.querySelector('.a2ui-f-text') as HTMLElement;
    assert.ok(dialogEl);
    assert.ok(dialogBodyText);

    dialogBodyText.click();
    dialogEl.click();
    await flushTick();

    assert.equal(actions.length, 0);
  });
});
