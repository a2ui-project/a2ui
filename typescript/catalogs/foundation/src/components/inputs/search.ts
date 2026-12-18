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
import {renderIconElement} from '../../icons/icons.js';
import {SearchComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface SearchDom {
  wrapEl: HTMLDivElement;
  leadingSlot: HTMLSpanElement;
  inputEl: HTMLInputElement;
  trailingBtn: HTMLButtonElement;
}

/** Native `<a2ui-foundation-search>` custom element rendering the Foundation `Search` input bar with optional leading and trailing icon buttons. */
export class A2uiFoundationSearchElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-search';

  private dom?: SearchDom;
  private renderedLeadingIcon?: string;
  private renderedTrailingIcon?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();

    const inputText = typeof props['inputText'] === 'string' ? props['inputText'] : '';
    const supportingText =
      typeof props['supportingText'] === 'string' ? props['supportingText'] : 'Search...';
    const leadingIcon =
      typeof props['leadingIcon'] === 'string'
        ? props['leadingIcon'] || undefined
        : 'sys-icon-search';
    const trailingIcon =
      typeof props['trailingIcon'] === 'string' && props['trailingIcon']
        ? props['trailingIcon']
        : undefined;

    if (dom.inputEl.value !== inputText) {
      dom.inputEl.value = inputText;
    }
    dom.inputEl.placeholder = supportingText;

    this.syncLeadingIcon(dom.leadingSlot, leadingIcon);
    this.syncTrailingControl(dom.trailingBtn, trailingIcon);

    this.applyColorVars(
      dom.wrapEl,
      '--a2ui-search-bg',
      props['containerColor'],
      '--a2ui-search-fg',
    );
    this.applyShapeVar(dom.wrapEl, '--a2ui-search-radius', props['containerShape']);
  }

  /**
   * Creates the search `<input>` element with live `inputText` syncing and IME-safe Enter submission.
   *
   * @return The configured search input element.
   */
  private createSearchInput(): HTMLInputElement {
    const inputEl = this.ownerDocument.createElement('input');
    inputEl.type = 'search';
    inputEl.className = 'a2ui-f-control';
    inputEl.setAttribute('aria-label', 'Search');

    inputEl.addEventListener('input', () => {
      this.setProp('inputText', inputEl.value);
    });
    inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        this.dispatchAction(this.currentProps['action']);
      }
    });
    return inputEl;
  }

  /**
   * Creates the trailing button that clears the query for close icons or dispatches `action`.
   *
   * @return The configured trailing button element.
   */
  private createTrailingButton(inputEl: HTMLInputElement): HTMLButtonElement {
    const trailingBtn = this.ownerDocument.createElement('button');
    trailingBtn.type = 'button';
    trailingBtn.className = 'a2ui-f-btn a2ui-f-icon-btn';
    trailingBtn.setAttribute('data-variant', 'text');
    trailingBtn.setAttribute('data-f-size', 'extra-small');
    trailingBtn.setAttribute('aria-label', 'Submit or clear search');
    trailingBtn.hidden = true;
    trailingBtn.addEventListener('click', () => {
      const trailing = this.currentProps['trailingIcon'];
      if (trailing === 'sys-icon-close') {
        inputEl.value = '';
        this.setProp('inputText', '');
        inputEl.focus();
        return;
      }
      this.dispatchAction(this.currentProps['action']);
    });
    return trailingBtn;
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for the search bar.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): SearchDom {
    if (this.dom) {
      return this.dom;
    }

    const wrapEl = this.ownerDocument.createElement('div');
    wrapEl.className = 'a2ui-f-input-wrap a2ui-f-search-wrap';
    wrapEl.setAttribute('role', 'search');

    const leadingSlot = this.ownerDocument.createElement('span');
    leadingSlot.className = 'a2ui-f-affix';
    leadingSlot.hidden = true;

    const inputEl = this.createSearchInput();
    const trailingBtn = this.createTrailingButton(inputEl);

    wrapEl.appendChild(leadingSlot);
    wrapEl.appendChild(inputEl);
    wrapEl.appendChild(trailingBtn);
    this.replaceChildren(wrapEl);
    this.setAccessibilityTarget(inputEl);

    this.dom = {wrapEl, leadingSlot, inputEl, trailingBtn};
    return this.dom;
  }

  /** Updates the leading icon slot when `leadingIcon` changes. */
  private syncLeadingIcon(leadingSlot: HTMLSpanElement, leadingIcon: string | undefined): void {
    if (leadingIcon === this.renderedLeadingIcon) return;
    this.renderedLeadingIcon = leadingIcon;
    if (leadingIcon) {
      leadingSlot.hidden = false;
      leadingSlot.replaceChildren(renderIconElement(this.ownerDocument, leadingIcon, 18));
    } else {
      leadingSlot.hidden = true;
      leadingSlot.replaceChildren();
    }
  }

  /** Updates the trailing button icon and accessible label when `trailingIcon` changes. */
  private syncTrailingControl(
    trailingBtn: HTMLButtonElement,
    trailingIcon: string | undefined,
  ): void {
    if (trailingIcon === this.renderedTrailingIcon) return;
    this.renderedTrailingIcon = trailingIcon;
    if (trailingIcon) {
      trailingBtn.hidden = false;
      trailingBtn.setAttribute(
        'aria-label',
        trailingIcon === 'sys-icon-close' ? 'Clear search' : 'Submit search',
      );
      trailingBtn.replaceChildren(renderIconElement(this.ownerDocument, trailingIcon, 16));
    } else {
      trailingBtn.hidden = true;
      trailingBtn.replaceChildren();
    }
  }
}

/** Catalog implementation entry binding {@link SearchComponentApi} to {@link A2uiFoundationSearchElement}. */
export const A2uiFoundationSearch = defineFoundationComponent({
  api: SearchComponentApi,
  tagName: A2uiFoundationSearchElement.tagName,
  element: A2uiFoundationSearchElement,
});
