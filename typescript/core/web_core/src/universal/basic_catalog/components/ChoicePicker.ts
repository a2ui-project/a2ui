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
import {state} from 'lit/decorators.js';
import {classMap} from 'lit/directives/class-map.js';
import {
  getAccessibilityDescription,
  getAccessibilityLabel,
  getValidationMessageId,
  hasAttributeValue,
  renderValidationMessages,
} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {ChoicePickerSupportedApis} from './supported_apis.js';

export class A2uiChoicePickerElement extends BasicCatalogA2uiLitElement<ChoicePickerSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-choicepicker';
  /**
   * The styles of the choice picker can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-choicepicker-gap`: Spacing between options, chips, and label items. Defaults to `--a2ui-spacing-xs`.
   * - `--a2ui-choicepicker-padding`: Padding of both the host element and the options container. Defaults to `0`.
   * - `--a2ui-choicepicker-label-color`: Fallback text color of labels when `--a2ui-text-color-text` is unset. Defaults to `inherit`.
   * - `--a2ui-choicepicker-label-font-size`: Font size of the host element, group label, and option labels. Defaults to `--a2ui-label-font-size`, then `--a2ui-font-size-s`.
   * - `--a2ui-choicepicker-label-font-weight`: Font weight of the host element and group label (inherited by option labels). Defaults to `--a2ui-label-font-weight`, then `bold`.
   * - `--a2ui-choicepicker-filter-padding`: Padding of the filter input. Defaults to `--a2ui-spacing-xs` vertically and `--a2ui-spacing-s` horizontally.
   * - `--a2ui-choicepicker-filter-margin-bottom`: Bottom margin of the filter input. Defaults to `--a2ui-spacing-s`.
   * - `--a2ui-choicepicker-checkbox-size`: Width and height of radio and checkbox inputs. Defaults to `1rem`.
   * - `--a2ui-choicepicker-chip-padding`: Padding of chip buttons. Defaults to `--a2ui-spacing-s` vertically and `--a2ui-spacing-m` horizontally.
   * - `--a2ui-choicepicker-chip-border-radius`: Border radius of chip buttons. Defaults to `999px`.
   * - `--a2ui-choicepicker-chip-border`: Border of unselected chip buttons. Defaults to `1px solid var(--a2ui-color-border)`.
   * - `--a2ui-choicepicker-chip-background`: Background color of unselected chip buttons. Defaults to `--a2ui-color-surface`.
   * - `--a2ui-choicepicker-chip-font-size`: Font size of chip buttons. Defaults to `--a2ui-font-size-xs`.
   * - `--a2ui-choicepicker-chip-font-weight`: Font weight of chip buttons. Defaults to `normal`.
   * - `--a2ui-choicepicker-chip-background-selected`: Background and border color of selected chip buttons. Defaults to `--a2ui-color-primary`.
   * - `--a2ui-choicepicker-color-error`: Text color of validation error messages. Defaults to `red`.
   * - `--a2ui-choicepicker-color-warning`: Text color of warning hint messages. Defaults to `light-dark(#8a5300, #f0b44c)`.
   *
   * Shared text-field and global theme variables read by this component:
   *
   * - `--a2ui-text-color-text`: Text color of labels (evaluated before `--a2ui-choicepicker-label-color`).
   * - `--a2ui-label-font-size`: Fallback font size of the host element, group label, and option labels. Defaults to `--a2ui-font-size-s`.
   * - `--a2ui-label-font-weight`: Fallback font weight of the host element and group label (inherited by option labels). Defaults to `bold`.
   * - `--a2ui-textfield-border`: Border of the filter input. Defaults to `--a2ui-border`.
   * - `--a2ui-textfield-border-radius`: Border radius of the filter input. Defaults to `--a2ui-spacing-m`.
   * - `--a2ui-textfield-color-border-focus`: Border color of the focused filter input. Defaults to `--a2ui-color-primary`.
   * - `--a2ui-color-input`: Background color of the filter input.
   * - `--a2ui-color-on-input`: Text color of the filter input.
   * - `--a2ui-border`: Fallback border shorthand of the filter input.
   * - `--a2ui-color-border`: Fallback border color of the filter input and unselected chips.
   * - `--a2ui-color-surface`: Fallback background color of unselected chips.
   * - `--a2ui-color-on-surface`: Text color of unselected chips.
   * - `--a2ui-color-primary`: Fallback focused filter border and selected chip background and border color.
   * - `--a2ui-color-on-primary`: Text color of selected chips.
   * - `--a2ui-spacing-xs`: Fallback option gap and vertical filter padding.
   * - `--a2ui-spacing-s`: Fallback horizontal filter padding, filter bottom margin, and vertical chip padding.
   * - `--a2ui-spacing-m`: Fallback filter border radius and horizontal chip padding.
   * - `--a2ui-font-size-s`: Fallback font size of the host element, group label, and option labels.
   * - `--a2ui-font-size-xs`: Fallback chip font size and validation error and hint message font size.
   *
   * @nocollapse
   */
  static override styles = css`
    :host,
    .a2ui-choice-picker {
      display: flex;
      flex-direction: column;
      width: 100%;
      gap: var(--a2ui-choicepicker-gap, var(--a2ui-spacing-xs, 0.25rem));
      padding: var(--a2ui-choicepicker-padding, 0);
    }
    .a2ui-options-group {
      display: flex;
      flex-direction: column;
      gap: var(--a2ui-choicepicker-gap, var(--a2ui-spacing-xs, 0.25rem));
    }
    label,
    .a2ui-option-label {
      display: flex;
      align-items: center;
      gap: var(--a2ui-choicepicker-gap, var(--a2ui-spacing-xs, 0.25rem));
      cursor: pointer;
      color: var(--a2ui-text-color-text, var(--a2ui-choicepicker-label-color, inherit));
      font-size: var(--a2ui-choicepicker-label-font-size, inherit);
    }
    :host,
    a2ui-choicepicker > label {
      font-size: var(
        --a2ui-choicepicker-label-font-size,
        var(--a2ui-label-font-size, var(--a2ui-font-size-s))
      );
      font-weight: var(--a2ui-choicepicker-label-font-weight, var(--a2ui-label-font-weight, bold));
    }
    .a2ui-filter-input {
      background-color: var(--a2ui-color-input, #fff);
      color: var(--a2ui-color-on-input, #333);
      border: var(
        --a2ui-textfield-border,
        var(--a2ui-border, 1px solid var(--a2ui-color-border, #ccc))
      );
      border-radius: var(--a2ui-textfield-border-radius, var(--a2ui-spacing-m, 4px));
      padding: var(
        --a2ui-choicepicker-filter-padding,
        var(--a2ui-spacing-xs, 4px) var(--a2ui-spacing-s, 8px)
      );
      margin-bottom: var(--a2ui-choicepicker-filter-margin-bottom, var(--a2ui-spacing-s, 0.25rem));
      font-family: inherit;
    }
    .a2ui-filter-input:focus {
      outline: none;
      border-color: var(--a2ui-textfield-color-border-focus, var(--a2ui-color-primary, #17e));
    }
    .a2ui-option-input {
      width: var(--a2ui-choicepicker-checkbox-size, 1rem);
      height: var(--a2ui-choicepicker-checkbox-size, 1rem);
    }
    .a2ui-chips-group {
      display: flex;
      flex-direction: row;
      flex-wrap: wrap;
      gap: var(--a2ui-choicepicker-gap, var(--a2ui-spacing-xs, 0.25rem));
    }
    .a2ui-chip {
      padding: var(
        --a2ui-choicepicker-chip-padding,
        var(--a2ui-spacing-s, 4px) var(--a2ui-spacing-m, 8px)
      );
      border-radius: var(--a2ui-choicepicker-chip-border-radius, 999px);
      border: var(--a2ui-choicepicker-chip-border, 1px solid var(--a2ui-color-border, #ccc));
      background-color: var(--a2ui-choicepicker-chip-background, var(--a2ui-color-surface, #fff));
      color: var(--a2ui-color-on-surface, inherit);
      cursor: pointer;
      font-size: var(--a2ui-choicepicker-chip-font-size, var(--a2ui-font-size-xs, 0.75rem));
      font-family: inherit;
      font-weight: var(--a2ui-choicepicker-chip-font-weight, normal);
      transition: all 0.2s;
    }
    .a2ui-chip.a2ui-chip-selected {
      background-color: var(
        --a2ui-choicepicker-chip-background-selected,
        var(--a2ui-color-primary, #007bff)
      );
      color: var(--a2ui-color-on-primary, #fff);
      border-color: var(
        --a2ui-choicepicker-chip-background-selected,
        var(--a2ui-color-primary, #007bff)
      );
    }
    .a2ui-error-message {
      color: var(--a2ui-choicepicker-color-error, red);
      font-size: var(--a2ui-font-size-xs, 0.75rem);
    }
    .a2ui-hint-message {
      font-size: var(--a2ui-font-size-xs, 0.75rem);
    }
    .a2ui-hint-warning {
      color: var(--a2ui-choicepicker-color-warning, light-dark(#8a5300, #f0b44c));
    }
  `;

  @state() filter = '';

  override render() {
    const props = this.controller?.props;
    if (!props) return nothing;

    const rawVal = props.value;
    const selected: string[] = Array.isArray(rawVal)
      ? (rawVal as string[])
      : typeof rawVal === 'string'
        ? [rawVal]
        : [];
    const isMulti = props.variant === 'multipleSelection';
    const isChips = props.displayStyle === 'chips';

    const toggle = (val: string) => {
      const setter = props.setValue;
      if (typeof setter !== 'function') return;
      if (isMulti) {
        if (selected.includes(val)) {
          setter(selected.filter((v: string) => v !== val));
        } else {
          setter([...selected, val]);
        }
      } else {
        setter([val]);
      }
    };

    const options = (props.options || []).filter(
      (opt: any) =>
        !props.filterable ||
        this.filter === '' ||
        String(opt.label).toLowerCase().includes(this.filter.toLowerCase()),
    );

    // Radio group names are document-scoped while component ids are only
    // surface-scoped, so the group name qualifies the component id with the
    // surface id and the data context path (which disambiguates instances
    // stamped from a list template within one surface).
    const surfaceId = this.context?.dataContext?.surface?.id || 'default';
    const componentId = this.context?.componentModel?.id || 'choice-picker';
    const dataPath = this.context?.dataContext?.path || '/';
    const sanitizedPath = dataPath.replace(/[^a-zA-Z0-9-]/g, '_');
    const groupName = this.context
      ? `a2ui-choice-${surfaceId}-${componentId}-${sanitizedPath}`
      : `${this.domId}-choices`;
    const labelId = `${this.domId}-label`;
    const hasVisibleLabel = hasAttributeValue(props.label);
    const a11yLabel = getAccessibilityLabel(props.accessibility);
    const a11yDescription = getAccessibilityDescription(props.accessibility);
    const isInvalid = props.isValid === false;
    const messageId = getValidationMessageId(this.domId, props);

    return html`
      ${hasVisibleLabel ? html`<label id=${labelId}>${props.label}</label>` : nothing}
      ${props.filterable
        ? html`
            <input
              type="text"
              class="a2ui-filter-input"
              placeholder="Filter options..."
              aria-label="Filter options"
              .value=${this.filter}
              @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
            />
          `
        : nothing}
      <div
        role=${!isChips && !isMulti ? 'radiogroup' : 'group'}
        aria-label=${a11yLabel}
        aria-labelledby=${a11yLabel === nothing && hasVisibleLabel ? labelId : nothing}
        aria-description=${a11yDescription}
        aria-invalid=${isInvalid ? 'true' : nothing}
        aria-describedby=${messageId}
        class=${classMap({
          'a2ui-choice-picker': true,
          'a2ui-options-group': !isChips,
          'a2ui-chips-group': isChips,
        })}
      >
        ${options.map((opt: any) =>
          isChips
            ? html`
                <button
                  type="button"
                  class=${classMap({
                    'a2ui-chip': true,
                    'a2ui-chip-selected': selected.includes(opt.value),
                  })}
                  aria-pressed=${selected.includes(opt.value)}
                  @click=${() => toggle(opt.value)}
                >
                  ${opt.label}
                </button>
              `
            : html`
                <label class="a2ui-option-label">
                  <input
                    type=${isMulti ? 'checkbox' : 'radio'}
                    name=${isMulti ? nothing : groupName}
                    value=${opt.value}
                    .checked=${selected.includes(opt.value)}
                    @change=${() => toggle(opt.value)}
                    class="a2ui-option-input"
                  />
                  <span class="a2ui-option-text">${opt.label}</span>
                </label>
              `,
        )}
      </div>
      ${renderValidationMessages(this.domId, props)}
    `;
  }
}
