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

import {reconcileKeyedChildren} from '../../base/dom.js';
import {A2uiFoundationElement, disambiguateKey} from '../../base/foundation-element.js';
import {RadioButtonComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';
import {syncSelectionColor} from './selection_helpers.js';

interface RadioRowEntry {
  row: HTMLLabelElement;
  input: HTMLInputElement;
  span: HTMLSpanElement;
  value: string;
}

interface RadioDom {
  fieldEl: HTMLDivElement;
  labelEl: HTMLDivElement;
  groupEl: HTMLDivElement;
  errorEl: HTMLDivElement;
}

/** Native `<a2ui-foundation-radio-button>` custom element rendering the Foundation `RadioButton` single-choice radio group. */
export class A2uiFoundationRadioButtonElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-radio-button';

  private dom?: RadioDom;
  private readonly rowByValue = new Map<string, RadioRowEntry>();

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';

    dom.labelEl.textContent = labelText;
    dom.labelEl.hidden = labelText === '';
    this.applyAriaLabelledBy(dom.groupEl, dom.labelEl.id, labelText !== '', props);

    this.reconcileOptions(dom.groupEl, props);
    this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for the radio group.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): RadioDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const labelEl = this.ownerDocument.createElement('div');
    labelEl.id = `${this.domId}-label`;
    labelEl.className = 'a2ui-f-label';

    const groupEl = this.ownerDocument.createElement('div');
    groupEl.className = 'a2ui-f-radio-list';
    groupEl.setAttribute('role', 'radiogroup');

    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    fieldEl.appendChild(labelEl);
    fieldEl.appendChild(groupEl);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);
    this.setAccessibilityTarget(groupEl);

    this.dom = {fieldEl, labelEl, groupEl, errorEl};
    return this.dom;
  }

  /** Reconciles option rows in place and updates selection, disabled, and accent state. */
  private reconcileOptions(groupEl: HTMLDivElement, props: Record<string, unknown>): void {
    const rawOptions = Array.isArray(props['options']) ? props['options'] : [];
    const currentValue = typeof props['value'] === 'string' ? props['value'] : undefined;
    const disabled = props['disabled'] === true;
    const radioName = `${this.domId}-radio`;
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredRows: HTMLLabelElement[] = [];

    syncSelectionColor(groupEl, props['selectionColor'], groupEl, false);

    for (const rawOpt of rawOptions) {
      if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) {
        continue;
      }
      const opt = rawOpt as Record<string, unknown>;
      const val = typeof opt['value'] === 'string' ? opt['value'] : '';
      const optLabel = typeof opt['label'] === 'string' ? opt['label'] : val;
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);

      const entry = this.getOrCreateRow(key, val, radioName);
      entry.value = val;
      entry.row.setAttribute('data-disabled', String(disabled));
      entry.input.name = radioName;
      entry.input.value = val;
      entry.input.checked = currentValue === val;
      entry.input.disabled = disabled;
      entry.span.textContent = optLabel;
      desiredRows.push(entry.row);
    }

    reconcileKeyedChildren(groupEl, this.rowByValue, activeKeys, desiredRows, entry => entry.row);
  }

  /**
   * Returns an existing option row entry for `key`, or creates and caches a new one.
   *
   * @return The cached or newly created row entry.
   */
  private getOrCreateRow(key: string, val: string, radioName: string): RadioRowEntry {
    const existing = this.rowByValue.get(key);
    if (existing) {
      return existing;
    }

    const row = this.ownerDocument.createElement('label');
    row.className = 'a2ui-f-check-row';

    const input = this.ownerDocument.createElement('input');
    input.type = 'radio';
    input.name = radioName;
    input.value = val;

    const span = this.ownerDocument.createElement('span');
    row.appendChild(input);
    row.appendChild(span);

    const entry: RadioRowEntry = {row, input, span, value: val};
    input.addEventListener('change', () => {
      if (input.checked) {
        this.setProp('value', entry.value);
        this.dispatchAction(this.currentProps['action']);
      }
    });

    this.rowByValue.set(key, entry);
    return entry;
  }
}

/** Catalog implementation entry binding {@link RadioButtonComponentApi} to {@link A2uiFoundationRadioButtonElement}. */
export const A2uiFoundationRadioButton = defineFoundationComponent({
  api: RadioButtonComponentApi,
  tagName: A2uiFoundationRadioButtonElement.tagName,
  element: A2uiFoundationRadioButtonElement,
});
