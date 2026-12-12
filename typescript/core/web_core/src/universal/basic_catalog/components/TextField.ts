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

import {html, nothing, css} from 'lit';
import {classMap} from 'lit/directives/class-map.js';
import {
  getAccessibilityDescription,
  getAccessibilityLabel,
  getValidationMessageId,
  renderValidationMessages,
} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {TextFieldSupportedApis} from './supported_apis.js';

export class A2uiBasicTextFieldElement extends BasicCatalogA2uiLitElement<TextFieldSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-basic-textfield';
  /**
   * The styles of the text field can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-textfield-width`: Width of the component. Defaults to `100%`.
   * - `--a2ui-textfield-border`: Border of the input or textarea. Defaults to `--a2ui-border`.
   * - `--a2ui-textfield-border-radius`: Border radius of the input or textarea. Defaults to `--a2ui-spacing-m`.
   * - `--a2ui-textfield-padding`: Padding of the input or textarea. Defaults to `--a2ui-spacing-m`.
   * - `--a2ui-textfield-color-border-focus`: Border color on focus. Defaults to `--a2ui-color-primary`.
   * - `--a2ui-textfield-color-error`: Border and message color in the invalid state. Defaults to `red`.
   * - `--a2ui-textfield-color-warning`: Text color of warning hint messages. Defaults to `light-dark(#8a5300, #f0b44c)`.
   * - `--a2ui-textfield-label-font-size`: Font size of the label. Defaults to `--a2ui-label-font-size`, then `--a2ui-font-size-s`.
   * - `--a2ui-textfield-label-font-weight`: Font weight of the label. Defaults to `--a2ui-label-font-weight`, then `bold`.
   *
   * Global theme variables read by this component:
   *
   * - `--a2ui-color-input`: Background color of the input or textarea.
   * - `--a2ui-color-on-input`: Text color of the input or textarea.
   * - `--a2ui-border`: Fallback border shorthand of the input or textarea.
   * - `--a2ui-color-primary`: Fallback border color on focus.
   * - `--a2ui-spacing-xs`: Gap between the label, input, and validation errors.
   * - `--a2ui-spacing-m`: Fallback border radius and padding of the input or textarea.
   * - `--a2ui-label-font-size`: Fallback font size of the label. Defaults to `--a2ui-font-size-s`.
   * - `--a2ui-label-font-weight`: Fallback font weight of the label. Defaults to `bold`.
   * - `--a2ui-font-size-s`: Fallback label font size when `--a2ui-label-font-size` is unset.
   * - `--a2ui-font-size-xs`: Font size of validation error and hint messages.
   *
   * @nocollapse
   */
  static override styles = css`
    :host,
    a2ui-basic-textfield {
      display: flex;
      flex-direction: column;
      width: var(--a2ui-textfield-width, 100%);
      gap: var(--a2ui-spacing-xs, 0.25rem);
    }
    .a2ui-textfield {
      box-sizing: border-box;
      width: 100%;
      background-color: var(--a2ui-color-input, #fff);
      color: var(--a2ui-color-on-input, #333);
      border: var(--a2ui-textfield-border, var(--a2ui-border));
      border-radius: var(--a2ui-textfield-border-radius, var(--a2ui-spacing-m));
      padding: var(--a2ui-textfield-padding, var(--a2ui-spacing-m));
      font-family: inherit;
    }
    .a2ui-textfield:focus {
      outline: none;
      border-color: var(--a2ui-textfield-color-border-focus, var(--a2ui-color-primary, #17e));
    }
    .a2ui-textfield.a2ui-invalid {
      border-color: var(--a2ui-textfield-color-error, red);
    }
    label {
      font-size: var(
        --a2ui-textfield-label-font-size,
        var(--a2ui-label-font-size, var(--a2ui-font-size-s))
      );
      font-weight: var(--a2ui-textfield-label-font-weight, var(--a2ui-label-font-weight, bold));
    }
    .a2ui-error-message {
      color: var(--a2ui-textfield-color-error, red);
      font-size: var(--a2ui-font-size-xs, 0.75rem);
    }
    .a2ui-hint-message {
      font-size: var(--a2ui-font-size-xs, 0.75rem);
    }
    .a2ui-hint-warning {
      color: var(--a2ui-textfield-color-warning, light-dark(#8a5300, #f0b44c));
    }
  `;

  override render() {
    const props = this.controller.props;
    if (!props) return nothing;

    const isInvalid = props.isValid === false;
    const onInput = (e: Event) => props.setValue?.((e.target as HTMLInputElement).value);
    let type: 'text' | 'number' | 'password' = 'text';
    if (props.variant === 'number') type = 'number';
    if (props.variant === 'obscured') type = 'password';

    const classes = {'a2ui-textfield': true, 'a2ui-invalid': isInvalid};

    // `placeholder` is new in v1.0.
    const placeholder = ('placeholder' in props && props.placeholder) || nothing;

    const inputId = `${this.domId}-input`;
    const a11yLabel = getAccessibilityLabel(props.accessibility);
    const a11yDescription = getAccessibilityDescription(props.accessibility);
    const messageId = getValidationMessageId(this.domId, props);

    return html`
      ${props.label ? html`<label for=${inputId}>${props.label}</label>` : nothing}
      ${props.variant === 'longText'
        ? html`<textarea
            id=${inputId}
            class=${classMap(classes)}
            placeholder=${placeholder}
            aria-label=${a11yLabel}
            aria-description=${a11yDescription}
            aria-invalid=${isInvalid ? 'true' : nothing}
            aria-describedby=${messageId}
            .value=${props.value || ''}
            @input=${onInput}
          ></textarea>`
        : html`<input
            id=${inputId}
            type=${type}
            class=${classMap(classes)}
            placeholder=${placeholder}
            aria-label=${a11yLabel}
            aria-description=${a11yDescription}
            aria-invalid=${isInvalid ? 'true' : nothing}
            aria-describedby=${messageId}
            .value=${props.value || ''}
            @input=${onInput}
          />`}
      ${renderValidationMessages(this.domId, props)}
    `;
  }
}
