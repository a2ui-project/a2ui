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
import {DatepickerComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})T/;

function normalizeNativeDate(val: string): string {
  const match = ISO_DATETIME_PREFIX_RE.exec(val);
  return match ? match[1] : val;
}

/** Native `<a2ui-foundation-datepicker>` custom element rendering the Foundation `Datepicker` input for single-date and date-range selection. */
export class A2uiFoundationDatepickerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-datepicker';
  protected readonly api = DatepickerComponentApi;

  private fieldEl?: HTMLDivElement;
  private labelEl?: HTMLLabelElement;
  private startInput?: HTMLInputElement;
  private endInput?: HTMLInputElement;
  private separatorEl?: HTMLSpanElement;
  private errorEl?: HTMLDivElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (
      !this.fieldEl ||
      !this.labelEl ||
      !this.startInput ||
      !this.endInput ||
      !this.separatorEl ||
      !this.errorEl
    ) {
      this.fieldEl = this.ownerDocument.createElement('div');
      this.fieldEl.className = 'a2ui-f-field';

      this.labelEl = this.ownerDocument.createElement('label');
      this.labelEl.className = 'a2ui-f-label';
      this.labelEl.htmlFor = `${this.domId}-date`;

      const row = this.ownerDocument.createElement('div');
      row.className = 'a2ui-f-range-row';

      this.startInput = this.ownerDocument.createElement('input');
      this.startInput.id = `${this.domId}-date`;
      this.startInput.className = 'a2ui-f-input-wrap';
      this.startInput.addEventListener('input', () => {
        if (this.startInput!.type === 'text') {
          this.setProp('value', this.startInput!.value);
        }
      });
      this.startInput.addEventListener('change', () => {
        this.setProp('value', this.startInput!.value);
        this.dispatchAction(this.currentProps['action']);
      });

      this.separatorEl = this.ownerDocument.createElement('span');
      this.separatorEl.className = 'a2ui-f-affix';
      this.separatorEl.textContent = 'to';

      this.endInput = this.ownerDocument.createElement('input');
      this.endInput.id = `${this.domId}-end-date`;
      this.endInput.className = 'a2ui-f-input-wrap';
      this.endInput.setAttribute('aria-label', 'End date');
      this.endInput.addEventListener('input', () => {
        if (this.endInput!.type === 'text') {
          this.setProp('endDate', this.endInput!.value);
        }
      });
      this.endInput.addEventListener('change', () => {
        this.setProp('endDate', this.endInput!.value);
        this.dispatchAction(this.currentProps['action']);
      });

      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      row.appendChild(this.startInput);
      row.appendChild(this.separatorEl);
      row.appendChild(this.endInput);
      this.fieldEl.appendChild(this.labelEl);
      this.fieldEl.appendChild(row);
      this.fieldEl.appendChild(this.errorEl);
      this.replaceChildren(this.fieldEl);
      this.setAccessibilityTarget(this.startInput);
    }

    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'picker';
    const isRange = variant === 'range-picker' || variant === 'range-input';
    const isTextMode = variant === 'input' || variant === 'range-input';
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const value = typeof props['value'] === 'string' ? props['value'] : '';
    const endDate = typeof props['endDate'] === 'string' ? props['endDate'] : '';
    const placeholder =
      typeof props['placeholder'] === 'string' ? props['placeholder'] : 'YYYY-MM-DD';
    const minDate = typeof props['minDate'] === 'string' ? props['minDate'] : '';
    const maxDate = typeof props['maxDate'] === 'string' ? props['maxDate'] : '';
    const disabled = props['disabled'] === true;

    this.labelEl.textContent = labelText;
    this.labelEl.hidden = labelText === '';

    const inputType = isTextMode ? 'text' : 'date';
    const normMinDate = normalizeNativeDate(minDate);
    const normMaxDate = normalizeNativeDate(maxDate);
    const normStartValue = isTextMode ? value : normalizeNativeDate(value);
    const normEndValue = isTextMode ? endDate : normalizeNativeDate(endDate);
    const effectiveEndMin =
      isRange && ISO_DATE_RE.test(normalizeNativeDate(value))
        ? ISO_DATE_RE.test(normMinDate) && normMinDate > normalizeNativeDate(value)
          ? normMinDate
          : normalizeNativeDate(value)
        : normMinDate;

    for (const input of [this.startInput, this.endInput]) {
      input.type = inputType;
      input.placeholder = placeholder;
      input.disabled = disabled;
      if (normMaxDate) input.max = normMaxDate;
      else input.removeAttribute('max');
    }
    if (normMinDate) this.startInput.min = normMinDate;
    else this.startInput.removeAttribute('min');
    if (effectiveEndMin) this.endInput.min = effectiveEndMin;
    else this.endInput.removeAttribute('min');

    if (this.startInput.value !== normStartValue) {
      this.startInput.value = normStartValue;
    }
    if (this.endInput.value !== normEndValue) {
      this.endInput.value = normEndValue;
    }

    this.separatorEl.hidden = !isRange;
    this.endInput.hidden = !isRange;

    this.applyColorVars(this.fieldEl, '--a2ui-focus-color', props['selectionColor']);

    let rangeError: string | undefined;
    if (isTextMode) {
      const checkBound = (dateStr: string): string | undefined => {
        if (!ISO_DATE_RE.test(dateStr)) return undefined;
        if (ISO_DATE_RE.test(normMinDate) && dateStr < normMinDate) {
          return `Date must be on or after ${normMinDate}.`;
        }
        if (ISO_DATE_RE.test(normMaxDate) && dateStr > normMaxDate) {
          return `Date must be on or before ${normMaxDate}.`;
        }
        return undefined;
      };
      rangeError = checkBound(value) ?? (isRange ? checkBound(endDate) : undefined);
      if (
        !rangeError &&
        isRange &&
        ISO_DATE_RE.test(value) &&
        ISO_DATE_RE.test(endDate) &&
        endDate < value
      ) {
        rangeError = 'End date must be on or after start date.';
      }
    }

    const isInvalid = this.syncValidationErrors(
      this.errorEl,
      props as CheckableResolvedProps,
      rangeError,
    );
    if (isRange && isInvalid) {
      this.endInput.setAttribute('aria-invalid', 'true');
      this.endInput.setAttribute('aria-describedby', this.errorEl.id);
    } else {
      this.endInput.removeAttribute('aria-invalid');
      this.endInput.removeAttribute('aria-describedby');
    }
  }
}

/** Catalog implementation entry binding {@link DatepickerComponentApi} to {@link A2uiFoundationDatepickerElement}. */
export const A2uiFoundationDatepicker = defineFoundationComponent({
  api: DatepickerComponentApi,
  tagName: A2uiFoundationDatepickerElement.tagName,
  element: A2uiFoundationDatepickerElement,
});
