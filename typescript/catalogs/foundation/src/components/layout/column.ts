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
import {ColumnComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

const VALID_JUSTIFY: ReadonlySet<string> = new Set([
  'start',
  'center',
  'end',
  'spaceBetween',
  'spaceAround',
  'spaceEvenly',
]);

const VALID_ALIGN: ReadonlySet<string> = new Set(['start', 'center', 'end', 'stretch']);

/** Native Web Component rendering the Foundation `Column` vertical flex layout container. */
export class A2uiFoundationColumnElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-column';

  protected override renderProps(props: Record<string, unknown>): void {
    const rawJustify = typeof props['justify'] === 'string' ? props['justify'] : 'start';
    const rawAlign = typeof props['align'] === 'string' ? props['align'] : 'stretch';

    this.setAttribute('data-justify', VALID_JUSTIFY.has(rawJustify) ? rawJustify : 'start');
    this.setAttribute('data-align', VALID_ALIGN.has(rawAlign) ? rawAlign : 'stretch');
    this.style.setProperty('--a2ui-column-gap', resolveSpacingCss(props['spacing'], 'small'));
    this.style.setProperty('--a2ui-column-padding', resolvePaddingCss(props['padding'], 'none'));
    this.reconcileChildList(this, props['children']);
  }
}

/** Catalog implementation entry binding {@link ColumnComponentApi} to {@link A2uiFoundationColumnElement}. */
export const A2uiFoundationColumn = defineFoundationComponent({
  api: ColumnComponentApi,
  tagName: A2uiFoundationColumnElement.tagName,
  element: A2uiFoundationColumnElement,
});
