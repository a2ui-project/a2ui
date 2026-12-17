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
import {renderIconElement, resolveIconSizePx} from '../../icons/icons.js';
import {IconComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

export {IconComponentApi};

/** Native Web Component rendering the Foundation `Icon` vector glyph. */
export class A2uiFoundationIconElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-icon';
  protected readonly api = IconComponentApi;

  protected override renderProps(props: Record<string, unknown>): void {
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : '';
    const size = typeof props['size'] === 'string' ? props['size'] : 'medium';
    const sizePx = resolveIconSizePx(size);
    const a11yLabel = this.resolveAccessibility(props)?.label;
    const hasLabel = Boolean(a11yLabel?.trim());

    const iconEl = renderIconElement(this.ownerDocument, iconName, sizePx, a11yLabel);
    this.applyColorVars(this, '--a2ui-icon-color', props['iconColor']);
    this.replaceChildren(iconEl);
    this.setAccessibilityTarget(hasLabel ? iconEl : null);
  }
}

/** Catalog implementation entry binding {@link IconComponentApi} to {@link A2uiFoundationIconElement}. */
export const A2uiFoundationIcon = defineFoundationComponent({
  api: IconComponentApi,
  tagName: A2uiFoundationIconElement.tagName,
  element: A2uiFoundationIconElement,
});
