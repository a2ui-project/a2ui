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

interface BadgeElements {
  wrapper: HTMLSpanElement;
  childSlot: HTMLSpanElement;
  badge: HTMLSpanElement;
}

/** Native Web Component rendering the Foundation `Badge` notification dot or count indicator. */
export class A2uiFoundationBadgeElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-badge';
  private wrapperEl?: HTMLSpanElement;
  private childSlot?: HTMLSpanElement;
  private badgeEl?: HTMLSpanElement;
  private hasFallbackAriaLabel = false;

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'large';
    const {wrapper, childSlot, badge} = this.ensureBadgeElements();

    this.syncAnchoredChild(wrapper, childSlot, props['child']);
    badge.className = 'a2ui-f-badge';
    badge.setAttribute('data-variant', variant);
    this.applyBadgeColors(badge, props['containerColor']);

    const hasExplicitLabel = Boolean(this.resolveAccessibility(props)?.label);
    badge.replaceChildren();
    this.syncBadgeAccessibility(badge, variant, hasExplicitLabel);
    if (variant !== 'small') {
      this.renderBadgeContent(badge, props, variant);
    }
  }

  /**
   * Ensures the wrapper, anchored child slot, and badge span exist and are mounted.
   *
   * @return The cached wrapper, child slot, and badge elements.
   */
  private ensureBadgeElements(): BadgeElements {
    if (!this.wrapperEl || !this.badgeEl || !this.childSlot) {
      this.wrapperEl = this.ownerDocument.createElement('span');
      this.childSlot = this.ownerDocument.createElement('span');
      this.badgeEl = this.ownerDocument.createElement('span');
      this.wrapperEl.appendChild(this.childSlot);
      this.wrapperEl.appendChild(this.badgeEl);
      this.replaceChildren(this.wrapperEl);
      this.setAccessibilityTarget(this.badgeEl);
    }
    return {wrapper: this.wrapperEl, childSlot: this.childSlot, badge: this.badgeEl};
  }

  /** Reconciles or clears the optional anchored child wrapped by the badge. */
  private syncAnchoredChild(
    wrapper: HTMLSpanElement,
    childSlot: HTMLSpanElement,
    childProp: unknown,
  ): void {
    const hasChild = childProp !== undefined && childProp !== null;
    wrapper.className = hasChild ? 'a2ui-f-badge-anchor' : '';
    childSlot.hidden = !hasChild;
    if (hasChild) {
      this.reconcileChildSlot(childSlot, childProp);
    } else {
      childSlot.replaceChildren();
    }
  }

  /** Applies `--a2ui-badge-bg` and `--a2ui-badge-fg`, falling back to primary foreground when unpaired. */
  private applyBadgeColors(badge: HTMLSpanElement, containerColor: unknown): void {
    const {bg, fg} = this.applyColorVars(
      badge,
      '--a2ui-badge-bg',
      containerColor,
      '--a2ui-badge-fg',
    );
    if (bg && !fg) {
      badge.style.setProperty('--a2ui-badge-fg', 'var(--a2ui-sys-color-primary-foreground)');
    }
  }

  /** Updates `role="status"` and the fallback `aria-label` when switching to or from the `small` variant. */
  private syncBadgeAccessibility(
    badge: HTMLSpanElement,
    variant: string,
    hasExplicitLabel: boolean,
  ): void {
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
    if (
      !hasExplicitLabel &&
      (this.hasFallbackAriaLabel || badge.getAttribute('aria-label') === 'Notification indicator')
    ) {
      badge.removeAttribute('aria-label');
    }
    this.hasFallbackAriaLabel = false;
  }

  /** Renders the optional 12px icon and text span for `large` and `label` badge variants. */
  private renderBadgeContent(
    badge: HTMLSpanElement,
    props: Record<string, unknown>,
    variant: string,
  ): void {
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
