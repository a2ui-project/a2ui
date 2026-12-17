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
import {SwitchComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface SwitchDom {
  wrapperEl: HTMLDivElement;
  labelWrap: HTMLLabelElement;
  controlEl: HTMLSpanElement;
  inputEl: HTMLInputElement;
  thumbEl: HTMLSpanElement;
  labelSpan: HTMLSpanElement;
  errorEl: HTMLDivElement;
}

/** Native `<a2ui-foundation-switch>` custom element rendering the Foundation `Switch` toggle input with an optional thumb icon. */
export class A2uiFoundationSwitchElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-switch';
  protected readonly api = SwitchComponentApi;

  private dom?: SwitchDom;
  private renderedIconName?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const checked = props['checked'] === true;
    const disabled = props['disabled'] === true;
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;

    dom.inputEl.checked = checked;
    dom.inputEl.disabled = disabled;
    dom.inputEl.setAttribute('aria-checked', String(checked));
    dom.labelWrap.setAttribute('data-disabled', String(disabled));

    this.syncSelectionColor(dom.controlEl, dom.inputEl, props['selectionColor']);
    this.syncThumbIcon(dom.thumbEl, iconName);

    dom.labelSpan.textContent = labelText;
    dom.labelSpan.hidden = labelText === '';

    this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
  }

  /**
   * Lazily initializes the persistent Light DOM structure for the switch.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): SwitchDom {
    if (this.dom) {
      return this.dom;
    }

    const wrapperEl = this.ownerDocument.createElement('div');
    wrapperEl.className = 'a2ui-f-field';

    const labelWrap = this.ownerDocument.createElement('label');
    labelWrap.className = 'a2ui-f-check-row';

    const controlEl = this.ownerDocument.createElement('span');
    controlEl.className = 'a2ui-f-switch-control';

    const inputEl = this.createSwitchInput();

    const thumbEl = this.ownerDocument.createElement('span');
    thumbEl.className = 'a2ui-f-switch-thumb';
    thumbEl.setAttribute('aria-hidden', 'true');

    const labelSpan = this.ownerDocument.createElement('span');
    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    controlEl.appendChild(inputEl);
    controlEl.appendChild(thumbEl);
    labelWrap.appendChild(controlEl);
    labelWrap.appendChild(labelSpan);
    wrapperEl.appendChild(labelWrap);
    wrapperEl.appendChild(errorEl);
    this.replaceChildren(wrapperEl);
    this.setAccessibilityTarget(inputEl);

    this.dom = {wrapperEl, labelWrap, controlEl, inputEl, thumbEl, labelSpan, errorEl};
    return this.dom;
  }

  /**
   * Creates the native switch `<input>` and binds its two-way change listener.
   *
   * @return The configured switch input element.
   */
  private createSwitchInput(): HTMLInputElement {
    const inputEl = this.ownerDocument.createElement('input');
    inputEl.type = 'checkbox';
    inputEl.setAttribute('role', 'switch');
    inputEl.id = `${this.domId}-switch`;
    inputEl.addEventListener('change', () => {
      const checked = inputEl.checked;
      inputEl.setAttribute('aria-checked', String(checked));
      this.setProp('checked', checked);
      this.dispatchAction(this.currentProps['action']);
    });
    return inputEl;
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

  /** Renders or clears the thumb icon only when `iconName` changes. */
  private syncThumbIcon(thumbEl: HTMLSpanElement, iconName: string | undefined): void {
    if (iconName === this.renderedIconName) {
      return;
    }
    this.renderedIconName = iconName;
    if (iconName) {
      thumbEl.replaceChildren(renderIconElement(this.ownerDocument, iconName, 12));
    } else {
      thumbEl.replaceChildren();
    }
  }
}

/** Catalog implementation entry binding {@link SwitchComponentApi} to {@link A2uiFoundationSwitchElement}. */
export const A2uiFoundationSwitch = defineFoundationComponent({
  api: SwitchComponentApi,
  tagName: A2uiFoundationSwitchElement.tagName,
  element: A2uiFoundationSwitchElement,
});
