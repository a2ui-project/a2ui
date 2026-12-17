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
import {TimepickerComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface TimepickerDom {
  fieldEl: HTMLDivElement;
  labelEl: HTMLLabelElement;
  inputEl: HTMLInputElement;
  errorEl: HTMLDivElement;
}

/** Native `<a2ui-foundation-timepicker>` custom element rendering the Foundation `Timepicker` input in native time dial or text input mode. */
export class A2uiFoundationTimepickerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-timepicker';
  protected readonly api = TimepickerComponentApi;

  private dom?: TimepickerDom;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();

    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const value = typeof props['value'] === 'string' ? props['value'] : '';
    const placeholder = typeof props['placeholder'] === 'string' ? props['placeholder'] : 'HH:MM';
    const variant = props['variant'] === 'input' ? 'input' : 'dial';
    const disabled = props['disabled'] === true;

    dom.labelEl.textContent = labelText;
    dom.labelEl.hidden = labelText === '';

    dom.inputEl.type = variant === 'input' ? 'text' : 'time';
    dom.inputEl.placeholder = placeholder;
    dom.inputEl.disabled = disabled;
    if (props['is24Hour'] === true) {
      dom.inputEl.setAttribute('data-24hour', 'true');
    } else {
      dom.inputEl.removeAttribute('data-24hour');
    }

    if (dom.inputEl.value !== value) {
      dom.inputEl.value = value;
    }

    this.applyColorVars(dom.fieldEl, '--a2ui-focus-color', props['selectionColor']);

    this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for dial and text-input timepickers.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): TimepickerDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const labelEl = this.ownerDocument.createElement('label');
    labelEl.className = 'a2ui-f-label';
    labelEl.htmlFor = `${this.domId}-time`;

    const inputEl = this.ownerDocument.createElement('input');
    inputEl.id = `${this.domId}-time`;
    inputEl.className = 'a2ui-f-input-wrap';
    inputEl.addEventListener('input', () => {
      if (inputEl.type === 'text') {
        this.setProp('value', inputEl.value);
      }
    });
    inputEl.addEventListener('change', () => {
      this.setProp('value', inputEl.value);
      this.dispatchAction(this.currentProps['action']);
    });

    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    fieldEl.appendChild(labelEl);
    fieldEl.appendChild(inputEl);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);
    this.setAccessibilityTarget(inputEl);

    this.dom = {fieldEl, labelEl, inputEl, errorEl};
    return this.dom;
  }
}

/** Catalog implementation entry binding {@link TimepickerComponentApi} to {@link A2uiFoundationTimepickerElement}. */
export const A2uiFoundationTimepicker = defineFoundationComponent({
  api: TimepickerComponentApi,
  tagName: A2uiFoundationTimepickerElement.tagName,
  element: A2uiFoundationTimepickerElement,
});
