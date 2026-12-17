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

import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {RadioButtonComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface RadioOption {
  label?: unknown;
  value?: unknown;
}

/** Native `<a2ui-foundation-radio-button>` custom element rendering the Foundation `RadioButton` single-choice radio group. */
export class A2uiFoundationRadioButtonElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-radio-button';
  protected readonly api = RadioButtonComponentApi;

  private fieldEl?: HTMLDivElement;
  private labelEl?: HTMLDivElement;
  private groupEl?: HTMLDivElement;
  private errorEl?: HTMLDivElement;
  private readonly rowByValue = new Map<
    string,
    {row: HTMLLabelElement; input: HTMLInputElement; span: HTMLSpanElement}
  >();

  protected override renderProps(props: Record<string, unknown>): void {
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const options = Array.isArray(props['options']) ? (props['options'] as RadioOption[]) : [];
    const currentValue = typeof props['value'] === 'string' ? props['value'] : '';
    const disabled = props['disabled'] === true;

    if (!this.fieldEl || !this.labelEl || !this.groupEl || !this.errorEl) {
      this.fieldEl = this.ownerDocument.createElement('div');
      this.fieldEl.className = 'a2ui-f-field';

      this.labelEl = this.ownerDocument.createElement('div');
      this.labelEl.id = `${this.domId}-label`;
      this.labelEl.className = 'a2ui-f-label';

      this.groupEl = this.ownerDocument.createElement('div');
      this.groupEl.className = 'a2ui-f-radio-list';
      this.groupEl.setAttribute('role', 'radiogroup');

      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.fieldEl.appendChild(this.labelEl);
      this.fieldEl.appendChild(this.groupEl);
      this.fieldEl.appendChild(this.errorEl);
      this.replaceChildren(this.fieldEl);
      this.setAccessibilityTarget(this.groupEl);
    }

    this.labelEl.textContent = labelText;
    this.labelEl.hidden = labelText === '';
    this.applyAriaLabelledBy(this.groupEl, this.labelEl.id, labelText !== '', props);

    const radioName = `${this.domId}-radio`;
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredRows: HTMLLabelElement[] = [];

    for (const opt of options) {
      const val = typeof opt.value === 'string' ? opt.value : '';
      const optLabel = typeof opt.label === 'string' ? opt.label : val;
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);

      let entry = this.rowByValue.get(key);
      if (!entry) {
        const row = this.ownerDocument.createElement('label');
        row.className = 'a2ui-f-check-row';

        const input = this.ownerDocument.createElement('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = val;
        input.addEventListener('change', () => {
          if (input.checked) {
            this.setProp('value', val);
            this.dispatchAction(this.currentProps['action']);
          }
        });

        const span = this.ownerDocument.createElement('span');
        row.appendChild(input);
        row.appendChild(span);
        entry = {row, input, span};
        this.rowByValue.set(key, entry);
      }

      entry.row.setAttribute('data-disabled', String(disabled));
      entry.input.name = radioName;
      entry.input.checked = currentValue === val;
      entry.input.disabled = disabled;
      const {bg: accent} = this.applyColorVars(
        entry.input,
        '--a2ui-selection-color',
        props['selectionColor'],
      );
      entry.input.style.accentColor = accent ?? '';
      entry.span.textContent = optLabel;
      desiredRows.push(entry.row);
    }

    for (const [key, entry] of this.rowByValue) {
      if (!activeKeys.has(key)) {
        entry.row.remove();
        this.rowByValue.delete(key);
      }
    }

    for (let i = 0; i < desiredRows.length; i++) {
      const row = desiredRows[i];
      if (this.groupEl.children[i] !== row) {
        this.groupEl.insertBefore(row, this.groupEl.children[i] ?? null);
      }
    }

    this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link RadioButtonComponentApi} to {@link A2uiFoundationRadioButtonElement}. */
export const A2uiFoundationRadioButton = defineFoundationComponent({
  api: RadioButtonComponentApi,
  tagName: A2uiFoundationRadioButtonElement.tagName,
  element: A2uiFoundationRadioButtonElement,
});
