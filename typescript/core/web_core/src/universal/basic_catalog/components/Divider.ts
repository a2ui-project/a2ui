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
import {getAccessibilityDescription, getAccessibilityLabel} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {DividerSupportedApis} from './supported_apis.js';

export class A2uiDividerElement extends BasicCatalogA2uiLitElement<DividerSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-divider';
  /**
   * The styles of the divider can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-divider-border`: Border shorthand for the divider line. Defaults to `var(--a2ui-border-width) solid var(--a2ui-color-border)`.
   * - `--a2ui-divider-spacing`: Block or inline margin around the divider. Defaults to `--a2ui-spacing-m`.
   *
   * Global theme variables read by this component:
   *
   * - `--a2ui-border-width`: Width of vertical dividers and fallback border width.
   * - `--a2ui-color-border`: Fallback border color of the divider.
   * - `--a2ui-spacing-m`: Fallback spacing around the divider.
   *
   * @nocollapse
   */
  static override styles = css`
    .a2ui-divider {
      border: 0;
      border-top: var(
        --a2ui-divider-border,
        var(--a2ui-border-width, 1px) solid var(--a2ui-color-border, #ccc)
      );
      margin: var(--a2ui-divider-spacing, var(--a2ui-spacing-m, 16px)) 0;
      width: 100%;
    }
    .a2ui-divider.a2ui-divider-vertical {
      width: var(--a2ui-border-width, 1px);
      height: 100%;
      margin: 0 var(--a2ui-divider-spacing, var(--a2ui-spacing-m, 16px));
      border-top: 0;
      border-left: var(
        --a2ui-divider-border,
        var(--a2ui-border-width, 1px) solid var(--a2ui-color-border, #ccc)
      );
    }
  `;

  override render() {
    const props = this.controller.props;
    if (!props) return nothing;

    const axis = props['axis'] ?? 'horizontal';
    const classes = {
      'a2ui-divider': true,
      ['a2ui-divider-' + axis]: true,
    };

    return html`<hr
      class=${classMap(classes)}
      aria-orientation=${axis === 'vertical' ? 'vertical' : nothing}
      aria-label=${getAccessibilityLabel(props['accessibility'])}
      aria-description=${getAccessibilityDescription(props['accessibility'])}
    />`;
  }
}
