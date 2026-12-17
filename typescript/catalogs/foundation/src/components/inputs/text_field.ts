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

import {analyzeRegex} from '@a2ui/web_core';
import type {CheckableResolvedProps} from '@a2ui/web_core/universal/host';

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {TextFieldComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

/** Native `<a2ui-foundation-text-field>` custom element rendering the Foundation `TextField` single-line or multiline input with affixes, helper text, and validation. */
export class A2uiFoundationTextFieldElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-text-field';
  protected readonly api = TextFieldComponentApi;

  private fieldEl?: HTMLDivElement;
  private labelEl?: HTMLLabelElement;
  private labelTextSpan?: HTMLSpanElement;
  private requiredSpan?: HTMLSpanElement;
  private inputWrap?: HTMLDivElement;
  private leadingSlot?: HTMLSpanElement;
  private prefixSpan?: HTMLSpanElement;
  private controlEl?: HTMLInputElement | HTMLTextAreaElement;
  private suffixSpan?: HTMLSpanElement;
  private trailingSlot?: HTMLSpanElement;
  private helperEl?: HTMLDivElement;
  private errorEl?: HTMLDivElement;
  private lastEnterDispatchedValue?: string;
  private renderedLeadingIcon?: string;
  private renderedTrailingIcon?: string;
  private compiledRegex?: {pattern: string; regex: RegExp | null};

  private createControl(isMultiline: boolean): HTMLInputElement | HTMLTextAreaElement {
    const el = isMultiline
      ? this.ownerDocument.createElement('textarea')
      : this.ownerDocument.createElement('input');
    el.id = `${this.domId}-input`;
    el.className = 'a2ui-f-control';
    el.addEventListener('input', () => {
      this.lastEnterDispatchedValue = undefined;
      this.setProp('value', el.value);
    });
    el.addEventListener('change', () => {
      if (
        this.lastEnterDispatchedValue !== undefined &&
        el.value === this.lastEnterDispatchedValue
      ) {
        this.lastEnterDispatchedValue = undefined;
        return;
      }
      this.lastEnterDispatchedValue = undefined;
      this.dispatchAction(this.currentProps['action']);
    });
    if (!isMultiline) {
      el.addEventListener('keydown', (e: Event) => {
        const ke = e as KeyboardEvent;
        if (ke.isComposing || ke.keyCode === 229) return;
        if (this.currentProps['readOnly'] === true) return;
        if (ke.key === 'Enter') {
          this.lastEnterDispatchedValue = el.value;
          this.dispatchAction(this.currentProps['action']);
        }
      });
    }
    return el;
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const rawRows = typeof props['rows'] === 'number' ? Math.trunc(props['rows']) : undefined;
    const isMultiline = props['multiline'] === true || (rawRows !== undefined && rawRows > 1);

    if (!this.fieldEl) {
      this.fieldEl = this.ownerDocument.createElement('div');
      this.fieldEl.className = 'a2ui-f-field';

      this.labelEl = this.ownerDocument.createElement('label');
      this.labelEl.className = 'a2ui-f-label';
      this.labelEl.htmlFor = `${this.domId}-input`;

      this.labelTextSpan = this.ownerDocument.createElement('span');
      this.requiredSpan = this.ownerDocument.createElement('span');
      this.requiredSpan.className = 'a2ui-f-required';
      this.requiredSpan.textContent = '*';
      this.requiredSpan.setAttribute('aria-hidden', 'true');
      this.labelEl.appendChild(this.labelTextSpan);
      this.labelEl.appendChild(this.requiredSpan);

      this.inputWrap = this.ownerDocument.createElement('div');
      this.inputWrap.className = 'a2ui-f-input-wrap';

      this.leadingSlot = this.ownerDocument.createElement('span');
      this.leadingSlot.className = 'a2ui-f-affix a2ui-f-affix-icon';
      this.leadingSlot.hidden = true;
      this.prefixSpan = this.ownerDocument.createElement('span');
      this.prefixSpan.className = 'a2ui-f-affix a2ui-f-affix-text';
      this.controlEl = this.createControl(isMultiline);
      this.suffixSpan = this.ownerDocument.createElement('span');
      this.suffixSpan.className = 'a2ui-f-affix a2ui-f-affix-text';
      this.trailingSlot = this.ownerDocument.createElement('span');
      this.trailingSlot.className = 'a2ui-f-affix a2ui-f-affix-icon';
      this.trailingSlot.hidden = true;

      this.inputWrap.appendChild(this.leadingSlot);
      this.inputWrap.appendChild(this.prefixSpan);
      this.inputWrap.appendChild(this.controlEl);
      this.inputWrap.appendChild(this.suffixSpan);
      this.inputWrap.appendChild(this.trailingSlot);

      this.helperEl = this.ownerDocument.createElement('div');
      this.helperEl.className = 'a2ui-f-helper';
      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.fieldEl.appendChild(this.labelEl);
      this.fieldEl.appendChild(this.inputWrap);
      this.fieldEl.appendChild(this.helperEl);
      this.fieldEl.appendChild(this.errorEl);
      this.replaceChildren(this.fieldEl);
      this.setAccessibilityTarget(this.controlEl);
    }

    const wantTag = isMultiline ? 'TEXTAREA' : 'INPUT';
    if (this.controlEl!.tagName !== wantTag) {
      this.lastEnterDispatchedValue = undefined;
      const nextControl = this.createControl(isMultiline);
      this.controlEl!.replaceWith(nextControl);
      this.controlEl = nextControl;
      this.setAccessibilityTarget(nextControl);
    }

    const control = this.controlEl!;
    const value = typeof props['value'] === 'string' ? props['value'] : '';
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const showRequired = props['showRequiredIndicator'] === true;
    const placeholder = typeof props['placeholder'] === 'string' ? props['placeholder'] : '';
    const variant = props['variant'] === 'filled' ? 'filled' : 'outlined';
    const inputType = typeof props['type'] === 'string' ? props['type'] : 'text';
    const disabled = props['disabled'] === true;
    const readOnly = props['readOnly'] === true;
    const maxLength =
      typeof props['maxLength'] === 'number' && Number.isFinite(props['maxLength'])
        ? Math.max(0, Math.trunc(props['maxLength']))
        : undefined;

    this.labelEl!.hidden = labelText === '';
    this.labelTextSpan!.textContent = labelText;
    this.requiredSpan!.hidden = !showRequired;

    this.inputWrap!.setAttribute('data-variant', variant);
    this.inputWrap!.setAttribute('data-multiline', String(isMultiline));

    this.applyColorVars(this.fieldEl, '--a2ui-focus-color', props['focusColor']);
    this.applyShapeVar(this.fieldEl, '--a2ui-field-radius', props['containerShape']);

    if (control.tagName === 'INPUT') {
      (control as HTMLInputElement).type = inputType;
    } else if (control.tagName === 'TEXTAREA') {
      const rows = rawRows !== undefined ? Math.min(20, Math.max(1, rawRows)) : 3;
      (control as HTMLTextAreaElement).rows = rows;
    }

    if (control.value !== value) {
      control.value = value;
    }
    control.placeholder = placeholder;
    control.disabled = disabled;
    control.readOnly = readOnly;
    control.required = showRequired;
    if (maxLength !== undefined) {
      control.maxLength = maxLength;
    } else {
      control.removeAttribute('maxlength');
    }

    const leadingIcon =
      typeof props['leadingIcon'] === 'string' && props['leadingIcon']
        ? props['leadingIcon']
        : undefined;
    if (leadingIcon !== this.renderedLeadingIcon) {
      this.renderedLeadingIcon = leadingIcon;
      this.leadingSlot!.hidden = !leadingIcon;
      if (leadingIcon) {
        this.leadingSlot!.replaceChildren(renderIconElement(this.ownerDocument, leadingIcon, 16));
      } else {
        this.leadingSlot!.replaceChildren();
      }
    }

    const trailingIcon =
      typeof props['trailingIcon'] === 'string' && props['trailingIcon']
        ? props['trailingIcon']
        : undefined;
    if (trailingIcon !== this.renderedTrailingIcon) {
      this.renderedTrailingIcon = trailingIcon;
      this.trailingSlot!.hidden = !trailingIcon;
      if (trailingIcon) {
        this.trailingSlot!.replaceChildren(renderIconElement(this.ownerDocument, trailingIcon, 16));
      } else {
        this.trailingSlot!.replaceChildren();
      }
    }

    const prefix = typeof props['prefixText'] === 'string' ? props['prefixText'] : '';
    this.prefixSpan!.textContent = prefix;
    this.prefixSpan!.hidden = prefix === '';

    const suffix = typeof props['suffixText'] === 'string' ? props['suffixText'] : '';
    this.suffixSpan!.textContent = suffix;
    this.suffixSpan!.hidden = suffix === '';

    let regexError: string | undefined;
    const pattern =
      typeof props['validationRegexp'] === 'string' && props['validationRegexp']
        ? props['validationRegexp']
        : undefined;
    if (pattern !== this.compiledRegex?.pattern) {
      if (!pattern) {
        this.compiledRegex = undefined;
      } else if (analyzeRegex(pattern).ok) {
        try {
          this.compiledRegex = {pattern, regex: new RegExp(pattern, 'u')};
        } catch {
          this.compiledRegex = {pattern, regex: null};
        }
      } else {
        this.compiledRegex = {pattern, regex: null};
      }
    }
    if (this.compiledRegex?.regex && value.length > 0 && !this.compiledRegex.regex.test(value)) {
      regexError = 'Value does not match expected format.';
    }

    const explicitError =
      typeof props['errorText'] === 'string' && props['errorText'] ? props['errorText'] : undefined;
    const extraError = explicitError ?? regexError;
    const isInvalid = this.syncValidationErrors(
      this.errorEl!,
      props as CheckableResolvedProps,
      extraError,
    );
    this.inputWrap!.setAttribute('data-invalid', String(isInvalid));

    const helperText = typeof props['helperText'] === 'string' ? props['helperText'] : '';
    const helperId = `${this.domId}-helper`;
    this.helperEl!.id = helperId;
    this.helperEl!.textContent = helperText;
    const showHelper = helperText !== '' && !isInvalid;
    this.helperEl!.hidden = !showHelper;

    const tokens = (control.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(id => id && id !== helperId);
    if (showHelper) {
      tokens.push(helperId);
    }
    if (tokens.length > 0) {
      control.setAttribute('aria-describedby', tokens.join(' '));
    } else {
      control.removeAttribute('aria-describedby');
    }
  }
}

/** Catalog implementation entry binding {@link TextFieldComponentApi} to {@link A2uiFoundationTextFieldElement}. */
export const A2uiFoundationTextField = defineFoundationComponent({
  api: TextFieldComponentApi,
  tagName: A2uiFoundationTextFieldElement.tagName,
  element: A2uiFoundationTextFieldElement,
});
