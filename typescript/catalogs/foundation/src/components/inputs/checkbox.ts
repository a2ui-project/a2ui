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

import type {CheckableResolvedProps} from '@a2ui/web_core/universal/host';

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {CheckboxComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

/** Native `<a2ui-foundation-checkbox>` custom element rendering the Foundation `Checkbox` input with checked and indeterminate states. */
export class A2uiFoundationCheckboxElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-checkbox';
  protected readonly api = CheckboxComponentApi;

  private wrapperEl?: HTMLDivElement;
  private labelWrap?: HTMLLabelElement;
  private controlEl?: HTMLSpanElement;
  private inputEl?: HTMLInputElement;
  private markEl?: HTMLSpanElement;
  private labelSpan?: HTMLSpanElement;
  private errorEl?: HTMLDivElement;
  private renderedMarkIcon?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    if (
      !this.wrapperEl ||
      !this.labelWrap ||
      !this.controlEl ||
      !this.inputEl ||
      !this.markEl ||
      !this.labelSpan ||
      !this.errorEl
    ) {
      this.wrapperEl = this.ownerDocument.createElement('div');
      this.wrapperEl.className = 'a2ui-f-field';

      this.labelWrap = this.ownerDocument.createElement('label');
      this.labelWrap.className = 'a2ui-f-check-row';

      this.controlEl = this.ownerDocument.createElement('span');
      this.controlEl.className = 'a2ui-f-checkbox-control';

      this.inputEl = this.ownerDocument.createElement('input');
      this.inputEl.type = 'checkbox';
      this.inputEl.id = `${this.domId}-checkbox`;
      this.inputEl.addEventListener('change', () => {
        const checked = this.inputEl!.checked;
        this.setProp('checked', checked);
        if (this.currentProps['indeterminate'] === true) {
          this.setProp('indeterminate', false);
        }
        this.dispatchAction(this.currentProps['action']);
      });

      this.markEl = this.ownerDocument.createElement('span');
      this.markEl.className = 'a2ui-f-checkbox-mark';
      this.markEl.setAttribute('aria-hidden', 'true');

      this.labelSpan = this.ownerDocument.createElement('span');
      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.controlEl.appendChild(this.inputEl);
      this.controlEl.appendChild(this.markEl);
      this.labelWrap.appendChild(this.controlEl);
      this.labelWrap.appendChild(this.labelSpan);
      this.wrapperEl.appendChild(this.labelWrap);
      this.wrapperEl.appendChild(this.errorEl);
      this.replaceChildren(this.wrapperEl);
      this.setAccessibilityTarget(this.inputEl);
    }

    const disabled = props['disabled'] === true;
    const checked = props['checked'] === true;
    const indeterminate = props['indeterminate'] === true;
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';

    this.inputEl.checked = checked;
    this.inputEl.indeterminate = indeterminate;
    this.inputEl.disabled = disabled;
    this.labelWrap.setAttribute('data-disabled', String(disabled));
    this.labelSpan.textContent = labelText;
    this.labelSpan.hidden = labelText === '';

    const markIcon = indeterminate ? 'sys-icon-minus' : 'sys-icon-check';
    if (markIcon !== this.renderedMarkIcon) {
      this.renderedMarkIcon = markIcon;
      this.markEl.replaceChildren(renderIconElement(this.ownerDocument, markIcon, 12));
    }

    const {bg: accent} = this.applyColorVars(
      this.controlEl,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.inputEl.style.accentColor = accent ?? '';

    this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link CheckboxComponentApi} to {@link A2uiFoundationCheckboxElement}. */
export const A2uiFoundationCheckbox = defineFoundationComponent({
  api: CheckboxComponentApi,
  tagName: A2uiFoundationCheckboxElement.tagName,
  element: A2uiFoundationCheckboxElement,
});
