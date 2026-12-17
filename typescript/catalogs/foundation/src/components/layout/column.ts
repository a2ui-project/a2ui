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
};

export {ColumnComponentApi};

/** Native Web Component rendering the Foundation `Column` vertical flex layout container. */
export class A2uiFoundationColumnElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-column';
  protected readonly api = ColumnComponentApi;

  protected override renderProps(props: Record<string, unknown>): void {
    const justify = typeof props['justify'] === 'string' ? props['justify'] : 'start';
    const align = typeof props['align'] === 'string' ? props['align'] : 'stretch';
    this.style.justifyContent = JUSTIFY_MAP[justify] ?? 'flex-start';
    this.style.alignItems = ALIGN_MAP[align] ?? 'stretch';
    this.style.gap = resolveSpacingCss(props['spacing'], 'small');
    this.style.padding = resolvePaddingCss(props['padding'], 'none');
    this.reconcileChildList(this, props['children']);
  }
}

/** Catalog implementation entry binding {@link ColumnComponentApi} to {@link A2uiFoundationColumnElement}. */
export const A2uiFoundationColumn = defineFoundationComponent({
  api: ColumnComponentApi,
  tagName: A2uiFoundationColumnElement.tagName,
  element: A2uiFoundationColumnElement,
});
