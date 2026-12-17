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

interface RadioRowEntry {
  row: HTMLLabelElement;
  input: HTMLInputElement;
  span: HTMLSpanElement;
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
  protected readonly api = RadioButtonComponentApi;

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
    const options = Array.isArray(props['options']) ? (props['options'] as RadioOption[]) : [];
    const currentValue = typeof props['value'] === 'string' ? props['value'] : '';
    const disabled = props['disabled'] === true;
    const radioName = `${this.domId}-radio`;
    const keyCounts = new Map<string, number>();
    const activeKeys = new Set<string>();
    const desiredRows: HTMLLabelElement[] = [];

    for (const opt of options) {
      const val = typeof opt.value === 'string' ? opt.value : '';
      const optLabel = typeof opt.label === 'string' ? opt.label : val;
      const key = disambiguateKey(val, keyCounts);
      activeKeys.add(key);

      const entry = this.getOrCreateRow(key, val, radioName);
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

    this.syncRowDomOrder(groupEl, activeKeys, desiredRows);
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
    input.addEventListener('change', () => {
      if (input.checked) {
        this.setProp('value', val);
        this.dispatchAction(this.currentProps['action']);
      }
    });

    const span = this.ownerDocument.createElement('span');
    row.appendChild(input);
    row.appendChild(span);

    const entry: RadioRowEntry = {row, input, span};
    this.rowByValue.set(key, entry);
    return entry;
  }

  /** Removes dropped option rows and reorders surviving rows inside `groupEl` in place. */
  private syncRowDomOrder(
    groupEl: HTMLDivElement,
    activeKeys: Set<string>,
    desiredRows: HTMLLabelElement[],
  ): void {
    for (const [key, entry] of this.rowByValue) {
      if (!activeKeys.has(key)) {
        entry.row.remove();
        this.rowByValue.delete(key);
      }
    }

    for (let i = 0; i < desiredRows.length; i++) {
      const row = desiredRows[i];
      if (groupEl.children[i] !== row) {
        groupEl.insertBefore(row, groupEl.children[i] ?? null);
      }
    }
  }
}

/** Catalog implementation entry binding {@link RadioButtonComponentApi} to {@link A2uiFoundationRadioButtonElement}. */
export const A2uiFoundationRadioButton = defineFoundationComponent({
  api: RadioButtonComponentApi,
  tagName: A2uiFoundationRadioButtonElement.tagName,
  element: A2uiFoundationRadioButtonElement,
});
