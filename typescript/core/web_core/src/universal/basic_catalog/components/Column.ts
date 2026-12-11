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

import {html, nothing, css, PropertyValues} from 'lit';
import {repeat} from 'lit/directives/repeat.js';
import {setContainerAccessibilityAttributes} from './accessibility.js';
import {BasicCatalogA2uiLitElement} from './basic-catalog-a2ui-lit-element.js';
import type {ColumnSupportedApis} from './supported_apis.js';
import type {ResolvedChildList} from '../../index.js';

const JUSTIFY_MAP: Record<string, string> = {
  'start': 'flex-start',
  'center': 'center',
  'end': 'flex-end',
  'spaceBetween': 'space-between',
  'spaceAround': 'space-around',
  'spaceEvenly': 'space-evenly',
  'stretch': 'stretch',
};

const ALIGN_MAP: Record<string, string> = {
  'start': 'flex-start',
  'center': 'center',
  'end': 'flex-end',
  'stretch': 'stretch',
  'baseline': 'baseline',
};

function getChildKey(child: any): string {
  return typeof child === 'object' && child !== null
    ? `${child['basePath'] ?? ''}/${child['id']}`
    : String(child);
}

export class A2uiBasicColumnElement extends BasicCatalogA2uiLitElement<ColumnSupportedApis> {
  /** @nocollapse */
  static readonly tagName = 'a2ui-basic-column';

  /**
   * The styles of the column can be customized by redefining the following
   * CSS variables:
   *
   * - `--a2ui-column-gap`: Gap between items in the column. Defaults to `--a2ui-spacing-m`.
   * - `--a2ui-column-width`: Width of the column. Defaults to `100%`.
   *
   * Global theme variables read by this component:
   *
   * - `--a2ui-spacing-m`: Fallback gap between items in the column.
   *
   * @nocollapse
   */
  static override styles = css`
    :host,
    a2ui-basic-column {
      display: flex;
      flex-direction: column;
      width: var(--a2ui-column-width, 100%);
      gap: var(--a2ui-column-gap, var(--a2ui-spacing-m));
    }
  `;

  override updated(changedProperties: PropertyValues) {
    super.updated(changedProperties);
    const props = this.controller.props;
    if (props) {
      if (props['justify']) {
        this.style.justifyContent = JUSTIFY_MAP[props['justify']] ?? 'flex-start';
      } else {
        this.style.removeProperty('justify-content');
      }
      if (props['align']) {
        this.style.alignItems = ALIGN_MAP[props['align']] ?? 'stretch';
      } else {
        this.style.removeProperty('align-items');
      }
    }
    setContainerAccessibilityAttributes(this, props?.['accessibility']);
  }

  override render() {
    const props = this.controller.props;
    if (!props) return nothing;

    const children: ResolvedChildList = Array.isArray(props['children']) ? props['children'] : [];

    return html` ${repeat(children, getChildKey, child => html`${this.renderNode(child)}`)} `;
  }
}
