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

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {resolvePaddingCss, resolveSpacingCss} from '../../styles/tokens.js';
import {CardComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

/** Native Web Component rendering the Foundation `Card` surface container. */
export class A2uiFoundationCardElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-card';
  protected readonly api = CardComponentApi;

  private cardEl?: HTMLElement;
  private headerEl?: HTMLElement;
  private titleEl?: HTMLHeadingElement;
  private subtitleEl?: HTMLParagraphElement;
  private bodyEl?: HTMLDivElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.cardEl || !this.headerEl || !this.titleEl || !this.subtitleEl || !this.bodyEl) {
      this.cardEl = this.ownerDocument.createElement('section');
      this.headerEl = this.ownerDocument.createElement('header');
      this.titleEl = this.ownerDocument.createElement('h3');
      this.subtitleEl = this.ownerDocument.createElement('p');
      this.bodyEl = this.ownerDocument.createElement('div');

      this.cardEl.className = 'a2ui-f-card';
      this.headerEl.className = 'a2ui-f-card-header';
      this.titleEl.className = 'a2ui-f-card-title';
      this.subtitleEl.className = 'a2ui-f-card-subtitle';
      this.bodyEl.className = 'a2ui-f-card-body';

      this.headerEl.appendChild(this.titleEl);
      this.headerEl.appendChild(this.subtitleEl);
      this.cardEl.appendChild(this.headerEl);
      this.cardEl.appendChild(this.bodyEl);

      this.cardEl.addEventListener('click', (e: MouseEvent) => {
        const p = this.currentProps;
        if (p['disabled'] === true || typeof p['action'] !== 'function') return;
        const target = e.target as Element | null;
        const interactive = target?.closest(
          'button, a, input, select, textarea, label, [role="button"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="combobox"]',
        );
        if (interactive && interactive !== this.cardEl) {
          return;
        }
        this.dispatchAction(p['action']);
      });
      this.cardEl.addEventListener('keydown', (e: KeyboardEvent) => {
        const p = this.currentProps;
        if (
          e.target === this.cardEl &&
          (e.key === 'Enter' || e.key === ' ') &&
          p['disabled'] !== true &&
          typeof p['action'] === 'function'
        ) {
          e.preventDefault();
          this.dispatchAction(p['action']);
        }
      });

      this.replaceChildren(this.cardEl);
      this.setAccessibilityTarget(this.cardEl);
    }

    const card = this.cardEl;
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'elevated';
    const disabled = props['disabled'] === true;
    const clickable = typeof props['action'] === 'function';
    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    const subtitle = typeof props['subtitle'] === 'string' ? props['subtitle'] : undefined;

    card.setAttribute('data-variant', variant);
    card.setAttribute('data-clickable', String(clickable && !disabled));
    if (clickable) {
      card.setAttribute('role', 'button');
      if (disabled) {
        card.setAttribute('aria-disabled', 'true');
        card.removeAttribute('tabindex');
      } else {
        card.removeAttribute('aria-disabled');
        card.tabIndex = 0;
      }
    } else {
      card.setAttribute('role', 'region');
      card.removeAttribute('aria-disabled');
      card.removeAttribute('tabindex');
    }

    this.applyColorVars(card, '--a2ui-card-bg', props['containerColor'], '--a2ui-card-fg');
    this.applyShapeVar(card, '--a2ui-card-radius', props['containerShape']);
    card.style.setProperty('--a2ui-card-gap', resolveSpacingCss(props['spacing'], 'small'));
    card.style.setProperty('--a2ui-card-padding', resolvePaddingCss(props['padding'], 'compact'));

    this.titleEl.textContent = title ?? '';
    this.titleEl.hidden = !title;
    this.subtitleEl.textContent = subtitle ?? '';
    this.subtitleEl.hidden = !subtitle;
    this.headerEl.hidden = !title && !subtitle;
    const headingId = `${this.domId}-title`;
    if (title) {
      this.titleEl.id = headingId;
    }
    this.applyAriaLabelledBy(card, headingId, Boolean(title), props);

    const hasChildren = Array.isArray(props['children']) && props['children'].length > 0;
    this.bodyEl.hidden = !hasChildren;
    this.reconcileChildList(this.bodyEl, props['children']);
  }
}

/** Catalog implementation entry binding {@link CardComponentApi} to {@link A2uiFoundationCardElement}. */
export const A2uiFoundationCard = defineFoundationComponent({
  api: CardComponentApi,
  tagName: A2uiFoundationCardElement.tagName,
  element: A2uiFoundationCardElement,
});
