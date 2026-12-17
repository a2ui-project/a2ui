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

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"], [role="combobox"]';

interface CardDom {
  cardEl: HTMLElement;
  headerEl: HTMLElement;
  titleEl: HTMLHeadingElement;
  subtitleEl: HTMLParagraphElement;
  bodyEl: HTMLDivElement;
}

/**
 * Checks whether a click event traversed any interactive element inside `cardEl`
 * (including across open Shadow DOM boundaries) before reaching `cardEl` itself.
 *
 * @return `true` if a nested interactive element was clicked.
 */
function isFromNestedInteractive(e: MouseEvent, cardEl: HTMLElement): boolean {
  for (const node of e.composedPath()) {
    if (node === cardEl) {
      break;
    }
    if (
      node != null &&
      typeof (node as Element).matches === 'function' &&
      (node as Element).matches(INTERACTIVE_SELECTOR)
    ) {
      return true;
    }
  }
  return false;
}

/** Native Web Component rendering the Foundation `Card` surface container. */
export class A2uiFoundationCardElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-card';
  protected readonly api = CardComponentApi;

  private dom?: CardDom;

  private ensureDom(): CardDom {
    if (this.dom) return this.dom;

    const cardEl = this.ownerDocument.createElement('section');
    const headerEl = this.ownerDocument.createElement('header');
    const titleEl = this.ownerDocument.createElement('h3');
    const subtitleEl = this.ownerDocument.createElement('p');
    const bodyEl = this.ownerDocument.createElement('div');

    cardEl.className = 'a2ui-f-card';
    headerEl.className = 'a2ui-f-card-header';
    titleEl.className = 'a2ui-f-card-title';
    subtitleEl.className = 'a2ui-f-card-subtitle';
    bodyEl.className = 'a2ui-f-card-body';

    headerEl.appendChild(titleEl);
    headerEl.appendChild(subtitleEl);
    cardEl.appendChild(headerEl);
    cardEl.appendChild(bodyEl);

    cardEl.addEventListener('click', (e: MouseEvent) => this.handleCardClick(e, cardEl));
    cardEl.addEventListener('keydown', (e: KeyboardEvent) => this.handleCardKeydown(e, cardEl));

    this.replaceChildren(cardEl);
    this.setAccessibilityTarget(cardEl);

    this.dom = {cardEl, headerEl, titleEl, subtitleEl, bodyEl};
    return this.dom;
  }

  private handleCardClick(e: MouseEvent, cardEl: HTMLElement): void {
    const p = this.currentProps;
    if (p['disabled'] === true || typeof p['action'] !== 'function') return;
    if (isFromNestedInteractive(e, cardEl)) {
      return;
    }
    this.dispatchAction(p['action']);
  }

  private handleCardKeydown(e: KeyboardEvent, cardEl: HTMLElement): void {
    const p = this.currentProps;
    if (
      e.target === cardEl &&
      (e.key === 'Enter' || e.key === ' ') &&
      p['disabled'] !== true &&
      typeof p['action'] === 'function'
    ) {
      e.preventDefault();
      this.dispatchAction(p['action']);
    }
  }

  private syncInteractivity(cardEl: HTMLElement, props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'elevated';
    const disabled = props['disabled'] === true;
    const clickable = typeof props['action'] === 'function';

    cardEl.setAttribute('data-variant', variant);
    cardEl.setAttribute('data-clickable', String(clickable && !disabled));
    if (clickable) {
      cardEl.setAttribute('role', 'button');
      if (disabled) {
        cardEl.setAttribute('aria-disabled', 'true');
        cardEl.removeAttribute('tabindex');
      } else {
        cardEl.removeAttribute('aria-disabled');
        cardEl.tabIndex = 0;
      }
    } else {
      cardEl.setAttribute('role', 'region');
      cardEl.removeAttribute('aria-disabled');
      cardEl.removeAttribute('tabindex');
    }
  }

  private syncAppearance(cardEl: HTMLElement, props: Record<string, unknown>): void {
    this.applyColorVars(cardEl, '--a2ui-card-bg', props['containerColor'], '--a2ui-card-fg');
    this.applyShapeVar(cardEl, '--a2ui-card-radius', props['containerShape']);
    cardEl.style.setProperty('--a2ui-card-gap', resolveSpacingCss(props['spacing'], 'small'));
    cardEl.style.setProperty('--a2ui-card-padding', resolvePaddingCss(props['padding'], 'compact'));
  }

  private syncHeader(dom: CardDom, props: Record<string, unknown>): void {
    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    const subtitle = typeof props['subtitle'] === 'string' ? props['subtitle'] : undefined;

    dom.titleEl.textContent = title ?? '';
    dom.titleEl.hidden = !title;
    dom.subtitleEl.textContent = subtitle ?? '';
    dom.subtitleEl.hidden = !subtitle;
    dom.headerEl.hidden = !title && !subtitle;
    const headingId = `${this.domId}-title`;
    if (title) {
      dom.titleEl.id = headingId;
    }
    this.applyAriaLabelledBy(dom.cardEl, headingId, Boolean(title), props);
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    this.syncInteractivity(dom.cardEl, props);
    this.syncAppearance(dom.cardEl, props);
    this.syncHeader(dom, props);

    const hasChildren = Array.isArray(props['children']) && props['children'].length > 0;
    dom.bodyEl.hidden = !hasChildren;
    this.reconcileChildList(dom.bodyEl, props['children']);
  }
}

/** Catalog implementation entry binding {@link CardComponentApi} to {@link A2uiFoundationCardElement}. */
export const A2uiFoundationCard = defineFoundationComponent({
  api: CardComponentApi,
  tagName: A2uiFoundationCardElement.tagName,
  element: A2uiFoundationCardElement,
});
