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
import {humanizeIconName, renderIconElement, resolveIconSizePx} from '../../icons/icons.js';
import {IconButtonComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

export {IconButtonComponentApi};

/** Native Web Component rendering the Foundation `IconButton` icon-only action and toggle button. */
export class A2uiFoundationIconButtonElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-icon-button';
  protected readonly api = IconButtonComponentApi;
  private btnEl?: HTMLButtonElement;

  protected override renderProps(props: Record<string, unknown>): void {
    if (!this.btnEl) {
      this.btnEl = this.ownerDocument.createElement('button');
      this.btnEl.type = 'button';
      this.btnEl.className = 'a2ui-f-btn a2ui-f-icon-btn';
      this.btnEl.addEventListener('click', () => {
        const p = this.currentProps;
        if (p['disabled'] === true) return;
        if (this.hasProp('selected')) {
          this.setProp('selected', !(p['selected'] === true));
        }
        this.dispatchAction(p['action']);
      });
      this.replaceChildren(this.btnEl);
      this.setAccessibilityTarget(this.btnEl);
    }

    const btn = this.btnEl;
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : '';
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'standard';
    const size = typeof props['size'] === 'string' ? props['size'] : 'medium';
    const width = typeof props['width'] === 'string' ? props['width'] : 'default';
    const isToggle = this.hasProp('selected');
    const selected = props['selected'] === true;
    const disabled = props['disabled'] === true;

    btn.disabled = disabled;
    btn.setAttribute('data-variant', variant);
    btn.setAttribute('data-f-size', size);
    btn.setAttribute('data-width', width);

    if (isToggle) {
      btn.setAttribute('aria-pressed', String(selected));
      btn.setAttribute('data-selected', String(selected));
    } else {
      btn.removeAttribute('aria-pressed');
      btn.removeAttribute('data-selected');
    }

    const tooltip = typeof props['tooltip'] === 'string' ? props['tooltip'] : undefined;
    if (tooltip) {
      btn.title = tooltip;
    } else {
      btn.removeAttribute('title');
    }

    const a11yLabel = this.resolveAccessibility(props)?.label;
    if (!a11yLabel) {
      const fallbackLabel = tooltip ?? humanizeIconName(iconName);
      if (fallbackLabel) {
        btn.setAttribute('aria-label', fallbackLabel);
      } else {
        btn.removeAttribute('aria-label');
      }
    }

    this.applyColorVars(btn, '--a2ui-btn-color', props['color'], '--a2ui-btn-fg');
    this.applyShapeVar(btn, '--a2ui-btn-radius', props['containerShape']);

    const iconPx = Math.max(14, resolveIconSizePx(size) - 4);
    btn.replaceChildren(renderIconElement(this.ownerDocument, iconName, iconPx));
  }
}

/** Catalog implementation entry binding {@link IconButtonComponentApi} to {@link A2uiFoundationIconButtonElement}. */
export const A2uiFoundationIconButton = defineFoundationComponent({
  api: IconButtonComponentApi,
  tagName: A2uiFoundationIconButtonElement.tagName,
  element: A2uiFoundationIconButtonElement,
});
