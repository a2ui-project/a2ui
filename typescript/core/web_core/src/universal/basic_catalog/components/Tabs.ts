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
import {getAccessibilityDescription, getAccessibilityLabel} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {TabsSupportedApis} from './supported_apis.js';

export class A2uiLitTabs extends BasicCatalogA2uiLitElement<TabsSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-tabs';
  /**
   * The styles of the tabs can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-tabs-border`: Bottom border of the tab bar. Defaults to `2px solid var(--a2ui-color-border)`.
   * - `--a2ui-tabs-header-background`: Background of inactive tab buttons. Defaults to `transparent`.
   * - `--a2ui-tabs-header-color`: Text color of inactive tab buttons. Defaults to `--a2ui-text-caption-color` (`#666`).
   * - `--a2ui-tabs-header-background-active`: Background of the active tab button. Defaults to `transparent`.
   * - `--a2ui-tabs-header-color-active`: Text color of the active tab button. Defaults to `--a2ui-color-primary`.
   * - `--a2ui-tabs-content-padding`: Padding of the tab panel content. Defaults to `var(--a2ui-spacing-m) 0`.
   *
   * Global theme variables read by this component:
   *
   * - `--a2ui-color-border`: Fallback bottom border color of the tab bar.
   * - `--a2ui-color-primary`: Active tab bottom border color and fallback active tab text color.
   * - `--a2ui-text-caption-color`: Fallback text color of inactive tab buttons. Defaults to `#666`.
   * - `--a2ui-spacing-s`: Vertical padding of tab buttons.
   * - `--a2ui-spacing-m`: Gap between tab buttons, horizontal tab button padding, and fallback vertical tab panel padding.
   *
   * @nocollapse
   */
  static override styles = css`
    .a2ui-tabs {
      display: flex;
      flex-direction: column;
      width: 100%;
    }
    .a2ui-tab-bar {
      display: flex;
      border-bottom: var(--a2ui-tabs-border, 2px solid var(--a2ui-color-border, #eee));
      gap: var(--a2ui-spacing-m, 16px);
    }
    .a2ui-tab-button {
      padding: var(--a2ui-spacing-s, 8px) var(--a2ui-spacing-m, 16px);
      border: none;
      background: var(--a2ui-tabs-header-background, transparent);
      cursor: pointer;
      font-weight: 500;
      color: var(--a2ui-tabs-header-color, var(--a2ui-text-caption-color, #666));
      border-bottom: 2px solid transparent;
      margin-bottom: -2px;
    }
    .a2ui-tab-button.a2ui-tab-button-active {
      background: var(--a2ui-tabs-header-background-active, transparent);
      color: var(--a2ui-tabs-header-color-active, var(--a2ui-color-primary, #007bff));
      border-bottom: 2px solid var(--a2ui-color-primary, #007bff);
    }
    .a2ui-tab-content {
      padding: var(--a2ui-tabs-content-padding, var(--a2ui-spacing-m, 16px) 0);
    }
  `;

  @state() activeIndex = 0;

  override willUpdate(changedProperties: any) {
    super.willUpdate(changedProperties);
    const props = this.controller?.props;
    if (props?.['tabs'] && this.activeIndex >= props['tabs'].length) {
      this.activeIndex = 0;
    }
  }

  override render() {
    const props = this.controller?.props;
    if (!props || !props['tabs']) return nothing;

    const tabPanelId = `${this.domId}-tabpanel`;
    const activeTab = props['tabs'][this.activeIndex];

    return html`
      <div class="a2ui-tabs">
        <div
          class="a2ui-tab-bar"
          role="tablist"
          aria-label=${getAccessibilityLabel(props['accessibility'])}
          aria-description=${getAccessibilityDescription(props['accessibility'])}
        >
          ${props['tabs']?.map(
            (tab, i) => html`
              <button
                type="button"
                role="tab"
                id="${this.domId}-tab-${i}"
                aria-selected=${i === this.activeIndex ? 'true' : 'false'}
                aria-controls=${tabPanelId}
                class=${classMap({
                  'a2ui-tab-button': true,
                  'a2ui-tab-button-active': i === this.activeIndex,
                })}
                @click=${() => (this.activeIndex = i)}
              >
                ${tab['title']}
              </button>
            `,
          )}
        </div>
        <div
          class="a2ui-tab-content"
          role="tabpanel"
          id=${tabPanelId}
          aria-labelledby=${activeTab ? `${this.domId}-tab-${this.activeIndex}` : nothing}
        >
          ${activeTab ? html`${this.renderNode(activeTab['child'])}` : nothing}
        </div>
      </div>
    `;
  }
}

export {A2uiLitTabs as A2uiTabsElement};
