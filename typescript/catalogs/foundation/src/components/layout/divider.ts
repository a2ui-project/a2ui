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
import {DividerComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

export {DividerComponentApi};

/** Native Web Component rendering the Foundation `Divider` horizontal or vertical separator. */
export class A2uiFoundationDividerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-divider';
  protected readonly api = DividerComponentApi;
  private hrEl?: HTMLHRElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.hrEl) {
      this.hrEl = this.ownerDocument.createElement('hr');
      this.hrEl.className = 'a2ui-f-divider';
      this.replaceChildren(this.hrEl);
    }
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'full-width';
    const vertical = props['vertical'] === true;
    this.hrEl.setAttribute('role', 'separator');
    this.hrEl.setAttribute('data-variant', variant);
    this.hrEl.setAttribute('data-vertical', String(vertical));
    this.hrEl.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');

    this.applyColorVars(this.hrEl, '--a2ui-divider-color', props['dividerColor']);
  }
}

/** Catalog implementation entry binding {@link DividerComponentApi} to {@link A2uiFoundationDividerElement}. */
export const A2uiFoundationDivider = defineFoundationComponent({
  api: DividerComponentApi,
  tagName: A2uiFoundationDividerElement.tagName,
  element: A2uiFoundationDividerElement,
});
