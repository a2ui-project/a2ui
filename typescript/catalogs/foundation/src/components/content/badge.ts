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
import {renderIconElement} from '../../icons/icons.js';
import {BadgeComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

export {BadgeComponentApi};

/** Native Web Component rendering the Foundation `Badge` notification dot or count indicator. */
export class A2uiFoundationBadgeElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-badge';
  protected readonly api = BadgeComponentApi;
  private wrapperEl?: HTMLSpanElement;
  private childSlot?: HTMLSpanElement;
  private badgeEl?: HTMLSpanElement;
  private hasFallbackAriaLabel = false;

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'large';
    const hasChild = props['child'] !== undefined && props['child'] !== null;

    if (!this.wrapperEl || !this.badgeEl || !this.childSlot) {
      this.wrapperEl = this.ownerDocument.createElement('span');
      this.childSlot = this.ownerDocument.createElement('span');
      this.badgeEl = this.ownerDocument.createElement('span');
      this.wrapperEl.appendChild(this.childSlot);
      this.wrapperEl.appendChild(this.badgeEl);
      this.replaceChildren(this.wrapperEl);
      this.setAccessibilityTarget(this.badgeEl);
    }

    this.wrapperEl.className = hasChild ? 'a2ui-f-badge-anchor' : '';
    this.childSlot.hidden = !hasChild;
    if (hasChild) {
      this.reconcileChildSlot(this.childSlot, props['child']);
    } else {
      this.childSlot.replaceChildren();
    }

    const badge = this.badgeEl;
    badge.className = 'a2ui-f-badge';
    badge.setAttribute('data-variant', variant);

    const {bg, fg} = this.applyColorVars(
      badge,
      '--a2ui-badge-bg',
      props['containerColor'],
      '--a2ui-badge-fg',
    );
    if (bg && !fg) {
      badge.style.setProperty('--a2ui-badge-fg', 'var(--a2ui-sys-color-primary-foreground)');
    }

    const hasExplicitLabel = Boolean(this.resolveAccessibility(props)?.label);
    badge.replaceChildren();
    if (variant === 'small') {
      badge.setAttribute('role', 'status');
      if (!hasExplicitLabel) {
        badge.setAttribute('aria-label', 'Notification indicator');
        this.hasFallbackAriaLabel = true;
      } else {
        this.hasFallbackAriaLabel = false;
      }
      return;
    }

    badge.removeAttribute('role');
    if (this.hasFallbackAriaLabel) {
      if (!hasExplicitLabel) {
        badge.removeAttribute('aria-label');
      }
      this.hasFallbackAriaLabel = false;
    }
    if (variant === 'label' && typeof props['icon'] === 'string' && props['icon']) {
      badge.appendChild(renderIconElement(this.ownerDocument, props['icon'], 12));
    }

    const rawText = typeof props['text'] === 'string' ? props['text'] : '';
    const displayText = variant === 'large' ? rawText.slice(0, 4) : rawText;
    if (displayText) {
      const span = this.ownerDocument.createElement('span');
      span.textContent = displayText;
      badge.appendChild(span);
    }
  }
}

/** Catalog implementation entry binding {@link BadgeComponentApi} to {@link A2uiFoundationBadgeElement}. */
export const A2uiFoundationBadge = defineFoundationComponent({
  api: BadgeComponentApi,
  tagName: A2uiFoundationBadgeElement.tagName,
  element: A2uiFoundationBadgeElement,
});
