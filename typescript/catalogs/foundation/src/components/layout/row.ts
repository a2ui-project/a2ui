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

const VALID_JUSTIFY: ReadonlySet<string> = new Set([
  'start',
  'center',
  'end',
  'spaceBetween',
  'spaceAround',
  'spaceEvenly',
]);

const VALID_ALIGN: ReadonlySet<string> = new Set(['start', 'center', 'end', 'stretch', 'baseline']);

const VALID_OVERFLOW: ReadonlySet<string> = new Set(['none', 'wrap', 'stack', 'scroll']);

/** Native Web Component rendering the Foundation `Row` horizontal flex layout container. */
export class A2uiFoundationRowElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-row';

  protected override renderProps(props: Record<string, unknown>): void {
    const rawJustify = typeof props['justify'] === 'string' ? props['justify'] : 'start';
    const rawAlign = typeof props['align'] === 'string' ? props['align'] : 'stretch';
    const rawOverflow = typeof props['overflow'] === 'string' ? props['overflow'] : 'none';

    this.setAttribute('data-justify', VALID_JUSTIFY.has(rawJustify) ? rawJustify : 'start');
    this.setAttribute('data-align', VALID_ALIGN.has(rawAlign) ? rawAlign : 'stretch');
    this.setAttribute('data-overflow', VALID_OVERFLOW.has(rawOverflow) ? rawOverflow : 'none');
    this.style.setProperty('--a2ui-row-gap', resolveSpacingCss(props['spacing'], 'extra-small'));
    this.style.setProperty('--a2ui-row-padding', resolvePaddingCss(props['padding'], 'none'));

    this.reconcileChildList(this, props['children']);
  }
}

/** Catalog implementation entry binding {@link RowComponentApi} to {@link A2uiFoundationRowElement}. */
export const A2uiFoundationRow = defineFoundationComponent({
  api: RowComponentApi,
  tagName: A2uiFoundationRowElement.tagName,
  element: A2uiFoundationRowElement,
});
