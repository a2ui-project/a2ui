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

interface DatepickerDom {
  fieldEl: HTMLDivElement;
  labelEl: HTMLLabelElement;
  startInput: HTMLInputElement;
  endInput: HTMLInputElement;
  separatorEl: HTMLSpanElement;
  errorEl: HTMLDivElement;
}

interface DatepickerInputOptions {
  id: string;
  propName: 'value' | 'endDate';
  ariaLabel?: string;
}

interface DatepickerInputSyncState {
  type: string;
  placeholder: string;
  disabled: boolean;
  min: string;
  max: string;
  value: string;
}

interface DatepickerRenderState {
  isRange: boolean;
  isTextMode: boolean;
  labelText: string;
  value: string;
  endDate: string;
  placeholder: string;
  disabled: boolean;
  inputType: string;
  normMinDate: string;
  normMaxDate: string;
  normStartValue: string;
  normEndValue: string;
  effectiveStartMax: string;
  effectiveEndMin: string;
}

function normalizeNativeDate(val: string): string {
  const match = ISO_DATETIME_PREFIX_RE.exec(val);
  return match ? match[1] : val;
}

/**
 * Resolves the maximum selectable start date, clamping to `endDate` when in range mode
 * without allowing `max` to fall below `normMinDate`.
 *
 * @return The effective `max` attribute value for the range start input.
 */
function getEffectiveStartMax(
  isRange: boolean,
  endDate: string,
  normMinDate: string,
  normMaxDate: string,
): string {
  if (isRange) {
    const normEnd = normalizeNativeDate(endDate);
    if (ISO_DATE_RE.test(normEnd)) {
      if (ISO_DATE_RE.test(normMaxDate) && normMaxDate < normEnd) {
        return normMaxDate;
      }
      if (ISO_DATE_RE.test(normMinDate) && normEnd < normMinDate) {
        return normMinDate;
      }
      return normEnd;
    }
  }
  return normMaxDate;
}

/**
 * Resolves the minimum selectable end date, clamping to `value` when in range mode.
 *
 * @return The effective `min` attribute value for the range end input.
 */
function getEffectiveEndMin(isRange: boolean, value: string, normMinDate: string): string {
  if (isRange) {
    const normValue = normalizeNativeDate(value);
    if (ISO_DATE_RE.test(normValue)) {
      if (ISO_DATE_RE.test(normMinDate) && normMinDate > normValue) {
        return normMinDate;
      }
      return normValue;
    }
  }
  return normMinDate;
}

/**
 * Normalizes resolved datepicker component properties into typed rendering state.
 *
 * @return Parsed and normalized datepicker rendering state.
 */
function parseDatepickerState(props: Record<string, unknown>): DatepickerRenderState {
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

  const normMinDate = normalizeNativeDate(minDate);
  const normMaxDate = normalizeNativeDate(maxDate);
  return {
    isRange,
    isTextMode,
    labelText,
    value,
    endDate,
    placeholder,
    disabled,
    inputType: isTextMode ? 'text' : 'date',
    normMinDate,
    normMaxDate,
    normStartValue: isTextMode ? value : normalizeNativeDate(value),
    normEndValue: isTextMode ? endDate : normalizeNativeDate(endDate),
    effectiveStartMax: getEffectiveStartMax(isRange, endDate, normMinDate, normMaxDate),
    effectiveEndMin: getEffectiveEndMin(isRange, value, normMinDate),
  };
}

/**
 * Checks whether an ISO date string violates configured minimum or maximum bounds.
 *
 * @return An error message if out of bounds, or `undefined` when valid or non-ISO.
 */
function checkDateBounds(
  dateStr: string,
  normMinDate: string,
  normMaxDate: string,
): string | undefined {
  if (!ISO_DATE_RE.test(dateStr)) return undefined;
  if (ISO_DATE_RE.test(normMinDate) && dateStr < normMinDate) {
    return `Date must be on or after ${normMinDate}.`;
  }
  if (ISO_DATE_RE.test(normMaxDate) && dateStr > normMaxDate) {
    return `Date must be on or before ${normMaxDate}.`;
  }
  return undefined;
}

/**
 * Computes bounds and range-order validation errors for text-input and range-picker modes.
 *
 * @return A validation error message, or `undefined` when valid.
 */
function getDatepickerRangeError(state: DatepickerRenderState): string | undefined {
  if (!state.isTextMode && !state.isRange) return undefined;
  const boundError =
    checkDateBounds(state.normStartValue, state.normMinDate, state.normMaxDate) ??
    (state.isRange
      ? checkDateBounds(state.normEndValue, state.normMinDate, state.normMaxDate)
      : undefined);
  if (boundError) return boundError;
  if (
    state.isRange &&
    ISO_DATE_RE.test(state.normStartValue) &&
    ISO_DATE_RE.test(state.normEndValue) &&
    state.normEndValue < state.normStartValue
  ) {
    return 'End date must be on or after start date.';
  }
  return undefined;
}

/** Native `<a2ui-foundation-datepicker>` custom element rendering the Foundation `Datepicker` input for single-date and date-range selection. */
export class A2uiFoundationDatepickerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-datepicker';

  private dom?: DatepickerDom;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const state = parseDatepickerState(props);

    dom.labelEl.textContent = state.labelText;
    dom.labelEl.hidden = state.labelText === '';

    this.syncStartInput(dom.startInput, state);
    this.syncEndInput(dom, state);
    this.applyColorVars(dom.fieldEl, '--a2ui-focus-color', props['selectionColor']);

    const rangeError = getDatepickerRangeError(state);
    const isInvalid = this.syncValidationErrors(
      dom.errorEl,
      props as CheckableResolvedProps,
      rangeError,
    );
    this.syncEndValidationAria(dom.endInput, dom.errorEl.id, state.isRange && isInvalid);
  }

  /**
   * Creates a date `<input>` bound to `value` or `endDate` with live text-mode syncing and `change` dispatch.
   *
   * @return The configured date input element.
   */
  private createDateInput(options: DatepickerInputOptions): HTMLInputElement {
    const input = this.ownerDocument.createElement('input');
    input.id = options.id;
    input.className = 'a2ui-f-input-wrap';
    if (options.ariaLabel) {
      input.setAttribute('aria-label', options.ariaLabel);
    }
    input.addEventListener('input', () => {
      if (input.type === 'text') {
        this.setProp(options.propName, input.value);
      }
    });
    input.addEventListener('change', () => {
      this.setProp(options.propName, input.value);
      this.dispatchAction(this.currentProps['action']);
    });
    return input;
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for single-date and range datepickers.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): DatepickerDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const labelEl = this.ownerDocument.createElement('label');
    labelEl.className = 'a2ui-f-label';
    labelEl.htmlFor = `${this.domId}-date`;

    const row = this.ownerDocument.createElement('div');
    row.className = 'a2ui-f-range-row';

    const startInput = this.createDateInput({
      id: `${this.domId}-date`,
      propName: 'value',
    });

    const separatorEl = this.ownerDocument.createElement('span');
    separatorEl.className = 'a2ui-f-affix';
    separatorEl.textContent = 'to';

    const endInput = this.createDateInput({
      id: `${this.domId}-end-date`,
      propName: 'endDate',
      ariaLabel: 'End date',
    });

    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    row.appendChild(startInput);
    row.appendChild(separatorEl);
    row.appendChild(endInput);
    fieldEl.appendChild(labelEl);
    fieldEl.appendChild(row);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);
    this.setAccessibilityTarget(startInput);

    this.dom = {fieldEl, labelEl, startInput, endInput, separatorEl, errorEl};
    return this.dom;
  }

  /** Applies shared type, bounds, placeholder, disabled state, and value to a date input. */
  private syncDateInput(input: HTMLInputElement, syncState: DatepickerInputSyncState): void {
    input.type = syncState.type;
    input.placeholder = syncState.placeholder;
    input.disabled = syncState.disabled;
    if (syncState.max) input.max = syncState.max;
    else input.removeAttribute('max');
    if (syncState.min) input.min = syncState.min;
    else input.removeAttribute('min');
    if (input.value !== syncState.value) {
      input.value = syncState.value;
    }
  }

  /** Synchronizes the primary start-date input attributes and value. */
  private syncStartInput(input: HTMLInputElement, state: DatepickerRenderState): void {
    this.syncDateInput(input, {
      type: state.inputType,
      placeholder: state.placeholder,
      disabled: state.disabled,
      min: state.normMinDate,
      max: state.effectiveStartMax,
      value: state.normStartValue,
    });
  }

  /** Synchronizes the range end-date input and separator visibility. */
  private syncEndInput(dom: DatepickerDom, state: DatepickerRenderState): void {
    this.syncDateInput(dom.endInput, {
      type: state.inputType,
      placeholder: state.placeholder,
      disabled: state.disabled,
      min: state.effectiveEndMin,
      max: state.normMaxDate,
      value: state.normEndValue,
    });
    dom.separatorEl.hidden = !state.isRange;
    dom.endInput.hidden = !state.isRange;
  }

  /** Mirrors validation ARIA attributes onto the range end-date input when invalid. */
  private syncEndValidationAria(
    endInput: HTMLInputElement,
    errorId: string,
    showInvalid: boolean,
  ): void {
    if (showInvalid) {
      endInput.setAttribute('aria-invalid', 'true');
      endInput.setAttribute('aria-describedby', errorId);
    } else {
      endInput.removeAttribute('aria-invalid');
      endInput.removeAttribute('aria-describedby');
    }
  }
}

/** Catalog implementation entry binding {@link DatepickerComponentApi} to {@link A2uiFoundationDatepickerElement}. */
export const A2uiFoundationDatepicker = defineFoundationComponent({
  api: DatepickerComponentApi,
  tagName: A2uiFoundationDatepickerElement.tagName,
  element: A2uiFoundationDatepickerElement,
});
