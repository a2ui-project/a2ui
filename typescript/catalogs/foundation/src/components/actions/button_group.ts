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
import {ButtonGroupComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

export {ButtonGroupComponentApi};

/** Native Web Component rendering the Foundation `ButtonGroup` container for grouping buttons. */
export class A2uiFoundationButtonGroupElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-button-group';
  protected readonly api = ButtonGroupComponentApi;
  private groupEl?: HTMLDivElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.groupEl) {
      this.groupEl = this.ownerDocument.createElement('div');
      this.groupEl.className = 'a2ui-f-btn-group';
      this.groupEl.setAttribute('role', 'group');
      this.replaceChildren(this.groupEl);
      this.setAccessibilityTarget(this.groupEl);
    }
    const variant = props['variant'] === 'connected' ? 'connected' : 'standard';
    const size = typeof props['size'] === 'string' ? props['size'] : 'medium';
    this.groupEl.setAttribute('data-variant', variant);
    this.groupEl.setAttribute('data-f-size', size);
    this.reconcileChildList(this.groupEl, props['children']);
  }
}

/** Catalog implementation entry binding {@link ButtonGroupComponentApi} to {@link A2uiFoundationButtonGroupElement}. */
export const A2uiFoundationButtonGroup = defineFoundationComponent({
  api: ButtonGroupComponentApi,
  tagName: A2uiFoundationButtonGroupElement.tagName,
  element: A2uiFoundationButtonGroupElement,
});
