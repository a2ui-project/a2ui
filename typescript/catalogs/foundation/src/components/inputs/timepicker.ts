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

/** Native `<a2ui-foundation-timepicker>` custom element rendering the Foundation `Timepicker` input in native time dial or text input mode. */
export class A2uiFoundationTimepickerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-timepicker';
  protected readonly api = TimepickerComponentApi;

  private fieldEl?: HTMLDivElement;
  private labelEl?: HTMLLabelElement;
  private inputEl?: HTMLInputElement;
  private errorEl?: HTMLDivElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.fieldEl || !this.labelEl || !this.inputEl || !this.errorEl) {
      this.fieldEl = this.ownerDocument.createElement('div');
      this.fieldEl.className = 'a2ui-f-field';

      this.labelEl = this.ownerDocument.createElement('label');
      this.labelEl.className = 'a2ui-f-label';
      this.labelEl.htmlFor = `${this.domId}-time`;

      this.inputEl = this.ownerDocument.createElement('input');
      this.inputEl.id = `${this.domId}-time`;
      this.inputEl.className = 'a2ui-f-input-wrap';
      this.inputEl.addEventListener('input', () => {
        if (this.inputEl!.type === 'text') {
          this.setProp('value', this.inputEl!.value);
        }
      });
      this.inputEl.addEventListener('change', () => {
        this.setProp('value', this.inputEl!.value);
        this.dispatchAction(this.currentProps['action']);
      });

      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.fieldEl.appendChild(this.labelEl);
      this.fieldEl.appendChild(this.inputEl);
      this.fieldEl.appendChild(this.errorEl);
      this.replaceChildren(this.fieldEl);
      this.setAccessibilityTarget(this.inputEl);
    }

    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const value = typeof props['value'] === 'string' ? props['value'] : '';
    const placeholder = typeof props['placeholder'] === 'string' ? props['placeholder'] : 'HH:MM';
    const variant = props['variant'] === 'input' ? 'input' : 'dial';
    const disabled = props['disabled'] === true;

    this.labelEl.textContent = labelText;
    this.labelEl.hidden = labelText === '';

    this.inputEl.type = variant === 'input' ? 'text' : 'time';
    this.inputEl.placeholder = placeholder;
    this.inputEl.disabled = disabled;
    if (props['is24Hour'] === true) {
      this.inputEl.setAttribute('data-24hour', 'true');
    } else {
      this.inputEl.removeAttribute('data-24hour');
    }

    if (this.inputEl.value !== value) {
      this.inputEl.value = value;
    }

    this.applyColorVars(this.fieldEl, '--a2ui-focus-color', props['selectionColor']);

    this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link TimepickerComponentApi} to {@link A2uiFoundationTimepickerElement}. */
export const A2uiFoundationTimepicker = defineFoundationComponent({
  api: TimepickerComponentApi,
  tagName: A2uiFoundationTimepickerElement.tagName,
  element: A2uiFoundationTimepickerElement,
});
