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

/** Native `<a2ui-foundation-search>` custom element rendering the Foundation `Search` input bar with optional leading and trailing icon buttons. */
export class A2uiFoundationSearchElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-search';
  protected readonly api = SearchComponentApi;

  private wrapEl?: HTMLDivElement;
  private leadingSlot?: HTMLSpanElement;
  private inputEl?: HTMLInputElement;
  private trailingBtn?: HTMLButtonElement;
  private renderedLeadingIcon?: string;
  private renderedTrailingIcon?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.wrapEl || !this.leadingSlot || !this.inputEl || !this.trailingBtn) {
      this.wrapEl = this.ownerDocument.createElement('div');
      this.wrapEl.className = 'a2ui-f-input-wrap a2ui-f-search-wrap';
      this.wrapEl.setAttribute('role', 'search');

      this.leadingSlot = this.ownerDocument.createElement('span');
      this.leadingSlot.className = 'a2ui-f-affix';
      this.leadingSlot.hidden = true;

      this.inputEl = this.ownerDocument.createElement('input');
      this.inputEl.type = 'search';
      this.inputEl.className = 'a2ui-f-control';
      this.inputEl.setAttribute('aria-label', 'Search');

      this.inputEl.addEventListener('input', () => {
        this.setProp('inputText', this.inputEl!.value);
      });
      this.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          this.dispatchAction(this.currentProps['action']);
        }
      });

      this.trailingBtn = this.ownerDocument.createElement('button');
      this.trailingBtn.type = 'button';
      this.trailingBtn.className = 'a2ui-f-btn a2ui-f-icon-btn';
      this.trailingBtn.setAttribute('data-variant', 'text');
      this.trailingBtn.setAttribute('data-f-size', 'extra-small');
      this.trailingBtn.setAttribute('aria-label', 'Submit or clear search');
      this.trailingBtn.hidden = true;
      this.trailingBtn.addEventListener('click', () => {
        const trailing = this.currentProps['trailingIcon'];
        if (trailing === 'sys-icon-close') {
          this.inputEl!.value = '';
          this.setProp('inputText', '');
          this.inputEl!.focus();
          return;
        }
        this.dispatchAction(this.currentProps['action']);
      });

      this.wrapEl.appendChild(this.leadingSlot);
      this.wrapEl.appendChild(this.inputEl);
      this.wrapEl.appendChild(this.trailingBtn);
      this.replaceChildren(this.wrapEl);
      this.setAccessibilityTarget(this.inputEl);
    }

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

    if (this.inputEl.value !== inputText) {
      this.inputEl.value = inputText;
    }
    this.inputEl.placeholder = supportingText;

    if (leadingIcon !== this.renderedLeadingIcon) {
      this.renderedLeadingIcon = leadingIcon;
      if (leadingIcon) {
        this.leadingSlot.hidden = false;
        this.leadingSlot.replaceChildren(renderIconElement(this.ownerDocument, leadingIcon, 18));
      } else {
        this.leadingSlot.hidden = true;
        this.leadingSlot.replaceChildren();
      }
    }

    if (trailingIcon !== this.renderedTrailingIcon) {
      this.renderedTrailingIcon = trailingIcon;
      if (trailingIcon) {
        this.trailingBtn.hidden = false;
        this.trailingBtn.setAttribute(
          'aria-label',
          trailingIcon === 'sys-icon-close' ? 'Clear search' : 'Submit search',
        );
        this.trailingBtn.replaceChildren(renderIconElement(this.ownerDocument, trailingIcon, 16));
      } else {
        this.trailingBtn.hidden = true;
        this.trailingBtn.replaceChildren();
      }
    }

    this.applyColorVars(this.wrapEl, '--a2ui-search-bg', props['containerColor']);
    this.applyShapeVar(this.wrapEl, '--a2ui-search-radius', props['containerShape']);
  }
}

/** Catalog implementation entry binding {@link SearchComponentApi} to {@link A2uiFoundationSearchElement}. */
export const A2uiFoundationSearch = defineFoundationComponent({
  api: SearchComponentApi,
  tagName: A2uiFoundationSearchElement.tagName,
  element: A2uiFoundationSearchElement,
});
