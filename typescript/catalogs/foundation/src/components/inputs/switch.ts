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

/** Native `<a2ui-foundation-switch>` custom element rendering the Foundation `Switch` toggle input with an optional thumb icon. */
export class A2uiFoundationSwitchElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-switch';
  protected readonly api = SwitchComponentApi;

  private wrapperEl?: HTMLDivElement;
  private labelWrap?: HTMLLabelElement;
  private controlEl?: HTMLSpanElement;
  private inputEl?: HTMLInputElement;
  private thumbEl?: HTMLSpanElement;
  private labelSpan?: HTMLSpanElement;
  private errorEl?: HTMLDivElement;
  private renderedIconName?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    if (
      !this.wrapperEl ||
      !this.labelWrap ||
      !this.controlEl ||
      !this.inputEl ||
      !this.thumbEl ||
      !this.labelSpan ||
      !this.errorEl
    ) {
      this.wrapperEl = this.ownerDocument.createElement('div');
      this.wrapperEl.className = 'a2ui-f-field';

      this.labelWrap = this.ownerDocument.createElement('label');
      this.labelWrap.className = 'a2ui-f-check-row';

      this.controlEl = this.ownerDocument.createElement('span');
      this.controlEl.className = 'a2ui-f-switch-control';

      this.inputEl = this.ownerDocument.createElement('input');
      this.inputEl.type = 'checkbox';
      this.inputEl.setAttribute('role', 'switch');
      this.inputEl.id = `${this.domId}-switch`;
      this.inputEl.addEventListener('change', () => {
        const checked = this.inputEl!.checked;
        this.inputEl!.setAttribute('aria-checked', String(checked));
        this.setProp('checked', checked);
        this.dispatchAction(this.currentProps['action']);
      });

      this.thumbEl = this.ownerDocument.createElement('span');
      this.thumbEl.className = 'a2ui-f-switch-thumb';
      this.thumbEl.setAttribute('aria-hidden', 'true');

      this.labelSpan = this.ownerDocument.createElement('span');
      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.controlEl.appendChild(this.inputEl);
      this.controlEl.appendChild(this.thumbEl);
      this.labelWrap.appendChild(this.controlEl);
      this.labelWrap.appendChild(this.labelSpan);
      this.wrapperEl.appendChild(this.labelWrap);
      this.wrapperEl.appendChild(this.errorEl);
      this.replaceChildren(this.wrapperEl);
      this.setAccessibilityTarget(this.inputEl);
    }

    const checked = props['checked'] === true;
    const disabled = props['disabled'] === true;
    const labelText = typeof props['label'] === 'string' ? props['label'] : '';
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;

    this.inputEl.checked = checked;
    this.inputEl.disabled = disabled;
    this.inputEl.setAttribute('aria-checked', String(checked));
    this.labelWrap.setAttribute('data-disabled', String(disabled));

    const {bg: accent} = this.applyColorVars(
      this.controlEl,
      '--a2ui-selection-color',
      props['selectionColor'],
      '--a2ui-selection-fg',
    );
    this.inputEl.style.accentColor = accent ?? '';

    if (iconName !== this.renderedIconName) {
      this.renderedIconName = iconName;
      if (iconName) {
        this.thumbEl.replaceChildren(renderIconElement(this.ownerDocument, iconName, 12));
      } else {
        this.thumbEl.replaceChildren();
      }
    }

    this.labelSpan.textContent = labelText;
    this.labelSpan.hidden = labelText === '';

    this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link SwitchComponentApi} to {@link A2uiFoundationSwitchElement}. */
export const A2uiFoundationSwitch = defineFoundationComponent({
  api: SwitchComponentApi,
  tagName: A2uiFoundationSwitchElement.tagName,
  element: A2uiFoundationSwitchElement,
});
