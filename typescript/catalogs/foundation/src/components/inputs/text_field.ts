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

interface TextFieldIconSlot {
  el: HTMLSpanElement;
  renderedIcon?: string;
}

interface TextFieldLabelDom {
  labelEl: HTMLLabelElement;
  labelTextSpan: HTMLSpanElement;
  requiredSpan: HTMLSpanElement;
}

interface TextFieldInputWrapDom {
  inputWrap: HTMLDivElement;
  leading: TextFieldIconSlot;
  prefixSpan: HTMLSpanElement;
  controlEl: HTMLInputElement | HTMLTextAreaElement;
  suffixSpan: HTMLSpanElement;
  trailing: TextFieldIconSlot;
}

interface TextFieldDom extends TextFieldLabelDom, TextFieldInputWrapDom {
  fieldEl: HTMLDivElement;
  helperEl: HTMLDivElement;
  errorEl: HTMLDivElement;
}

interface CompiledRegex {
  pattern: string;
  regex: RegExp | null;
}

interface TextFieldRenderState {
  rawRows?: number;
  isMultiline: boolean;
  value: string;
  labelText: string;
  showRequired: boolean;
  placeholder: string;
  variant: 'filled' | 'outlined';
  inputType: string;
  disabled: boolean;
  readOnly: boolean;
  maxLength?: number;
}

/**
 * Extracts and normalizes core control, layout, and constraint props for rendering.
 *
 * @return The resolved text-field render state with defaults applied.
 */
function resolveTextFieldState(props: Record<string, unknown>): TextFieldRenderState {
  const rawRows = typeof props['rows'] === 'number' ? Math.trunc(props['rows']) : undefined;
  const isMultiline = props['multiline'] === true || (rawRows !== undefined && rawRows > 1);
  const maxLength =
    typeof props['maxLength'] === 'number' && Number.isFinite(props['maxLength'])
      ? Math.max(0, Math.trunc(props['maxLength']))
      : undefined;

  return {
    rawRows,
    isMultiline,
    value: typeof props['value'] === 'string' ? props['value'] : '',
    labelText: typeof props['label'] === 'string' ? props['label'] : '',
    showRequired: props['showRequiredIndicator'] === true,
    placeholder: typeof props['placeholder'] === 'string' ? props['placeholder'] : '',
    variant: props['variant'] === 'filled' ? 'filled' : 'outlined',
    inputType: typeof props['type'] === 'string' ? props['type'] : 'text',
    disabled: props['disabled'] === true,
    readOnly: props['readOnly'] === true,
    maxLength,
  };
}

/** Native `<a2ui-foundation-text-field>` custom element rendering the Foundation `TextField` single-line or multiline input with affixes, helper text, and validation. */
export class A2uiFoundationTextFieldElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-text-field';
  protected readonly api = TextFieldComponentApi;

  private dom?: TextFieldDom;
  private lastEnterDispatchedValue?: string;
  private compiledRegex?: CompiledRegex;

  protected override renderProps(props: Record<string, unknown>): void {
    const state = resolveTextFieldState(props);
    const dom = this.ensureDom(state.isMultiline);
    const control = this.ensureControlMode(dom, state.isMultiline);

    this.syncLabelAndContainer(dom, state, props);
    this.syncControlAttributes(control, state);
    this.syncAffixes(dom, props);

    const isInvalid = this.syncValidation(dom, props, state.value);
    this.syncHelperText(control, dom.helperEl, props['helperText'], isInvalid);
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for the text field.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(isMultiline: boolean): TextFieldDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const labelDom = this.createLabelDom();
    const inputWrapDom = this.createInputWrapDom(isMultiline);

    const helperEl = this.ownerDocument.createElement('div');
    helperEl.className = 'a2ui-f-helper';
    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    fieldEl.appendChild(labelDom.labelEl);
    fieldEl.appendChild(inputWrapDom.inputWrap);
    fieldEl.appendChild(helperEl);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);
    this.setAccessibilityTarget(inputWrapDom.controlEl);

    this.dom = {fieldEl, ...labelDom, ...inputWrapDom, helperEl, errorEl};
    return this.dom;
  }

  /**
   * Creates the `<label>` element containing the label text and required asterisk indicator.
   *
   * @return The label, text span, and required indicator element references.
   */
  private createLabelDom(): TextFieldLabelDom {
    const labelEl = this.ownerDocument.createElement('label');
    labelEl.className = 'a2ui-f-label';
    labelEl.htmlFor = `${this.domId}-input`;

    const labelTextSpan = this.ownerDocument.createElement('span');
    const requiredSpan = this.ownerDocument.createElement('span');
    requiredSpan.className = 'a2ui-f-required';
    requiredSpan.textContent = '*';
    requiredSpan.setAttribute('aria-hidden', 'true');
    labelEl.appendChild(labelTextSpan);
    labelEl.appendChild(requiredSpan);
    return {labelEl, labelTextSpan, requiredSpan};
  }

  /**
   * Creates an icon affix slot hidden by default until an icon is assigned.
   *
   * @return The icon slot container state.
   */
  private createIconSlot(): TextFieldIconSlot {
    const el = this.ownerDocument.createElement('span');
    el.className = 'a2ui-f-affix a2ui-f-affix-icon';
    el.hidden = true;
    return {el};
  }

  /**
   * Creates the input wrapper containing leading/trailing icons, prefix/suffix text, and the control.
   *
   * @return The input wrapper and child slot element references.
   */
  private createInputWrapDom(isMultiline: boolean): TextFieldInputWrapDom {
    const inputWrap = this.ownerDocument.createElement('div');
    inputWrap.className = 'a2ui-f-input-wrap';

    const leading = this.createIconSlot();
    const prefixSpan = this.ownerDocument.createElement('span');
    prefixSpan.className = 'a2ui-f-affix a2ui-f-affix-text';
    const controlEl = this.createControl(isMultiline);
    const suffixSpan = this.ownerDocument.createElement('span');
    suffixSpan.className = 'a2ui-f-affix a2ui-f-affix-text';
    const trailing = this.createIconSlot();

    inputWrap.appendChild(leading.el);
    inputWrap.appendChild(prefixSpan);
    inputWrap.appendChild(controlEl);
    inputWrap.appendChild(suffixSpan);
    inputWrap.appendChild(trailing.el);
    return {inputWrap, leading, prefixSpan, controlEl, suffixSpan, trailing};
  }

  /**
   * Creates the native `<input>` or `<textarea>` control with two-way value sync,
   * change deduplication, and IME-safe single-line Enter submission.
   *
   * @return The configured native text control element.
   */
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

  /**
   * Swaps between `<input>` and `<textarea>` when `isMultiline` toggles while
   * keeping the accessibility target synchronized.
   *
   * @return The active control element matching `isMultiline`.
   */
  private ensureControlMode(
    dom: TextFieldDom,
    isMultiline: boolean,
  ): HTMLInputElement | HTMLTextAreaElement {
    const wantTag = isMultiline ? 'TEXTAREA' : 'INPUT';
    if (dom.controlEl.tagName !== wantTag) {
      this.lastEnterDispatchedValue = undefined;
      const nextControl = this.createControl(isMultiline);
      dom.controlEl.replaceWith(nextControl);
      dom.controlEl = nextControl;
      this.setAccessibilityTarget(nextControl);
    }
    return dom.controlEl;
  }

  /** Updates label text, required indicator, wrapper variant attributes, and theme tokens. */
  private syncLabelAndContainer(
    dom: TextFieldDom,
    state: TextFieldRenderState,
    props: Record<string, unknown>,
  ): void {
    dom.labelEl.hidden = state.labelText === '';
    dom.labelTextSpan.textContent = state.labelText;
    dom.requiredSpan.hidden = !state.showRequired;

    dom.inputWrap.setAttribute('data-variant', state.variant);
    dom.inputWrap.setAttribute('data-multiline', String(state.isMultiline));

    this.applyColorVars(dom.fieldEl, '--a2ui-focus-color', props['focusColor']);
    this.applyShapeVar(dom.fieldEl, '--a2ui-field-radius', props['containerShape']);
  }

  /** Synchronizes native `<input>` or `<textarea>` value, type/rows, and constraint attributes. */
  private syncControlAttributes(
    control: HTMLInputElement | HTMLTextAreaElement,
    state: TextFieldRenderState,
  ): void {
    if (control.tagName === 'INPUT') {
      (control as HTMLInputElement).type = state.inputType;
    } else if (control.tagName === 'TEXTAREA') {
      const rows = state.rawRows !== undefined ? Math.min(20, Math.max(1, state.rawRows)) : 3;
      (control as HTMLTextAreaElement).rows = rows;
    }

    if (control.value !== state.value) {
      control.value = state.value;
    }
    control.placeholder = state.placeholder;
    control.disabled = state.disabled;
    control.readOnly = state.readOnly;
    control.required = state.showRequired;
    if (state.maxLength !== undefined) {
      control.maxLength = state.maxLength;
    } else {
      control.removeAttribute('maxlength');
    }
  }

  /** Updates an affix icon slot only when the icon name changes. */
  private syncIconSlot(slot: TextFieldIconSlot, iconProp: unknown): void {
    const icon = typeof iconProp === 'string' && iconProp ? iconProp : undefined;
    if (icon === slot.renderedIcon) {
      return;
    }
    slot.renderedIcon = icon;
    slot.el.hidden = !icon;
    if (icon) {
      slot.el.replaceChildren(renderIconElement(this.ownerDocument, icon, 16));
    } else {
      slot.el.replaceChildren();
    }
  }

  /** Updates leading/trailing icon slots and prefix/suffix text affixes. */
  private syncAffixes(dom: TextFieldDom, props: Record<string, unknown>): void {
    this.syncIconSlot(dom.leading, props['leadingIcon']);
    this.syncIconSlot(dom.trailing, props['trailingIcon']);

    const prefix = typeof props['prefixText'] === 'string' ? props['prefixText'] : '';
    dom.prefixSpan.textContent = prefix;
    dom.prefixSpan.hidden = prefix === '';

    const suffix = typeof props['suffixText'] === 'string' ? props['suffixText'] : '';
    dom.suffixSpan.textContent = suffix;
    dom.suffixSpan.hidden = suffix === '';
  }

  /**
   * Compiles and caches a safe `validationRegexp` pattern and checks `value` against it.
   *
   * @return A validation error message if the non-empty value fails to match, or `undefined`.
   */
  private evaluateValidationRegexp(patternProp: unknown, value: string): string | undefined {
    const pattern = typeof patternProp === 'string' && patternProp ? patternProp : undefined;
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
      return 'Value does not match expected format.';
    }
    return undefined;
  }

  /**
   * Evaluates regex and explicit errors alongside `@checks` validation and marks invalid state.
   *
   * @return Whether the field currently has any active validation error.
   */
  private syncValidation(
    dom: TextFieldDom,
    props: Record<string, unknown>,
    value: string,
  ): boolean {
    const regexError = this.evaluateValidationRegexp(props['validationRegexp'], value);
    const explicitError =
      typeof props['errorText'] === 'string' && props['errorText'] ? props['errorText'] : undefined;
    const isInvalid = this.syncValidationErrors(
      dom.errorEl,
      props as CheckableResolvedProps,
      explicitError ?? regexError,
    );
    dom.inputWrap.setAttribute('data-invalid', String(isInvalid));
    return isInvalid;
  }

  /** Updates helper text visibility and maintains its token in the control's `aria-describedby`. */
  private syncHelperText(
    control: HTMLInputElement | HTMLTextAreaElement,
    helperEl: HTMLDivElement,
    helperTextProp: unknown,
    isInvalid: boolean,
  ): void {
    const helperText = typeof helperTextProp === 'string' ? helperTextProp : '';
    const helperId = `${this.domId}-helper`;
    helperEl.id = helperId;
    helperEl.textContent = helperText;
    const showHelper = helperText !== '' && !isInvalid;
    helperEl.hidden = !showHelper;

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
