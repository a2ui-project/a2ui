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

interface CheckboxDom {
  wrapperEl: HTMLDivElement;
  labelWrap: HTMLLabelElement;
  controlEl: HTMLSpanElement;
  inputEl: HTMLInputElement;
  markEl: HTMLSpanElement;
  labelSpan: HTMLSpanElement;
  errorEl: HTMLDivElement;
}

/** Native `<a2ui-foundation-checkbox>` custom element rendering the Foundation `Checkbox` input with checked and indeterminate states. */
export class A2uiFoundationCheckboxElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-checkbox';
  protected readonly api = CheckboxComponentApi;

  private dom?: CheckboxDom;
  private renderedMarkIcon?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const disabled = props['disabled'] === true;
    const checked = props['checked'] === true;
    const indeterminate = props['indeterminate'] === true;
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';

    dom.inputEl.checked = checked;
    dom.inputEl.indeterminate = indeterminate;
    dom.inputEl.disabled = disabled;
    dom.labelWrap.setAttribute('data-disabled', String(disabled));
    dom.labelSpan.textContent = labelText;
    dom.labelSpan.hidden = labelText === '';

    this.syncMarkIcon(dom.markEl, indeterminate);
    this.syncSelectionColor(dom.controlEl, dom.inputEl, props['selectionColor']);
    this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
  }

  /**
   * Lazily initializes the persistent Light DOM structure for the checkbox.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): CheckboxDom {
    if (this.dom) {
      return this.dom;
    }

    const wrapperEl = this.ownerDocument.createElement('div');
    wrapperEl.className = 'a2ui-f-field';

    const labelWrap = this.ownerDocument.createElement('label');
    labelWrap.className = 'a2ui-f-check-row';

    const controlEl = this.ownerDocument.createElement('span');
    controlEl.className = 'a2ui-f-checkbox-control';

    const inputEl = this.createCheckboxInput();

    const markEl = this.ownerDocument.createElement('span');
    markEl.className = 'a2ui-f-checkbox-mark';
    markEl.setAttribute('aria-hidden', 'true');

    const labelSpan = this.ownerDocument.createElement('span');
    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    controlEl.appendChild(inputEl);
    controlEl.appendChild(markEl);
    labelWrap.appendChild(controlEl);
    labelWrap.appendChild(labelSpan);
    wrapperEl.appendChild(labelWrap);
    wrapperEl.appendChild(errorEl);
    this.replaceChildren(wrapperEl);
    this.setAccessibilityTarget(inputEl);

    this.dom = {wrapperEl, labelWrap, controlEl, inputEl, markEl, labelSpan, errorEl};
    return this.dom;
  }

  /**
   * Creates the native checkbox `<input>` and binds its two-way change listener.
   *
   * @return The configured checkbox input element.
   */
  private createCheckboxInput(): HTMLInputElement {
    const inputEl = this.ownerDocument.createElement('input');
    inputEl.type = 'checkbox';
    inputEl.id = `${this.domId}-checkbox`;
    inputEl.addEventListener('change', () => {
      this.setProp('checked', inputEl.checked);
      if (this.currentProps['indeterminate'] === true) {
        this.setProp('indeterminate', false);
      }
      this.dispatchAction(this.currentProps['action']);
    });
    return inputEl;
  }

  /** Updates the SVG check or minus mark only when the effective icon state changes. */
  private syncMarkIcon(markEl: HTMLSpanElement, indeterminate: boolean): void {
    const markIcon = indeterminate ? 'sys-icon-minus' : 'sys-icon-check';
    if (markIcon !== this.renderedMarkIcon) {
      this.renderedMarkIcon = markIcon;
      markEl.replaceChildren(renderIconElement(this.ownerDocument, markIcon, 12));
    }
  }

  /** Applies selection color custom properties and native `accentColor` styling. */
  private syncSelectionColor(
    controlEl: HTMLSpanElement,
    inputEl: HTMLInputElement,
    selectionColor: unknown,
  ): void {
    const {bg: accent} = this.applyColorVars(
      controlEl,
      '--a2ui-selection-color',
      selectionColor,
      '--a2ui-selection-fg',
    );
    inputEl.style.accentColor = accent ?? '';
  }
}

/** Catalog implementation entry binding {@link CheckboxComponentApi} to {@link A2uiFoundationCheckboxElement}. */
export const A2uiFoundationCheckbox = defineFoundationComponent({
  api: CheckboxComponentApi,
  tagName: A2uiFoundationCheckboxElement.tagName,
  element: A2uiFoundationCheckboxElement,
});
