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

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {resolvePaddingCss, resolveSpacingCss} from '../../styles/tokens.js';
import {RowComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

const JUSTIFY_MAP: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  spaceBetween: 'space-between',
  spaceAround: 'space-around',
  spaceEvenly: 'space-evenly',
};

const ALIGN_MAP: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
  baseline: 'baseline',
};

export {RowComponentApi};

/** Native Web Component rendering the Foundation `Row` horizontal flex layout container. */
export class A2uiFoundationRowElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-row';
  protected readonly api = RowComponentApi;

  protected override renderProps(props: Record<string, unknown>): void {
    const justify = typeof props['justify'] === 'string' ? props['justify'] : 'start';
    const align = typeof props['align'] === 'string' ? props['align'] : 'stretch';
    const overflow = typeof props['overflow'] === 'string' ? props['overflow'] : 'none';

    this.style.justifyContent = JUSTIFY_MAP[justify] ?? 'flex-start';
    this.style.alignItems = ALIGN_MAP[align] ?? 'stretch';
    this.style.gap = resolveSpacingCss(props['spacing'], 'extra-small');
    this.style.padding = resolvePaddingCss(props['padding'], 'none');
    this.setAttribute('data-overflow', overflow);

    this.style.flexWrap = overflow === 'wrap' || overflow === 'stack' ? 'wrap' : 'nowrap';
    this.style.overflowX = overflow === 'scroll' ? 'auto' : '';

    this.reconcileChildList(this, props['children']);
  }
}

/** Catalog implementation entry binding {@link RowComponentApi} to {@link A2uiFoundationRowElement}. */
export const A2uiFoundationRow = defineFoundationComponent({
  api: RowComponentApi,
  tagName: A2uiFoundationRowElement.tagName,
  element: A2uiFoundationRowElement,
});
