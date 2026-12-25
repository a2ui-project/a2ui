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

import {A2uiFoundationElement, sanitizeImageUrl} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {BannerComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface BannerDom {
  containerEl: HTMLDivElement;
  contentEl: HTMLDivElement;
  titleEl: HTMLDivElement;
  textEl: HTMLDivElement;
  actionBarEl: HTMLDivElement;
  closeBtnEl: HTMLButtonElement;
}

/** Native Web Component rendering the Foundation `Banner` inline status or alert message. */
export class A2uiFoundationBannerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-banner';

  private dismissed = false;
  private lastNode?: unknown;
  private dom?: BannerDom;
  private leadingEl?: Element;
  private leadingKey = '';
  private readonly actionBtns: HTMLButtonElement[] = [];
  private readonly actionCallbacks: unknown[] = [];

  override disconnectedCallback(): void {
    this.dismissed = false;
    this.hidden = false;
    super.disconnectedCallback();
  }

  protected override onVisibilityChange(visible: boolean): void {
    if (visible && this.dismissed) {
      this.dismissed = false;
    }
  }

  protected override renderProps(props: Record<string, unknown>): void {
    if (this.node !== this.lastNode) {
      this.lastNode = this.node;
      this.dismissed = false;
    }
    if (this.dismissed) {
      this.hideDismissed();
      return;
    }

    const dom = this.ensureDom();
    if (dom.containerEl.parentNode !== this) {
      this.replaceChildren(dom.containerEl);
      this.setAccessibilityTarget(dom.containerEl);
    }

    const rawActions = Array.isArray(props['actions']) ? props['actions'] : [];
    const actions: Array<Record<string, unknown>> = [];
    for (const entry of rawActions) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        actions.push(entry as Record<string, unknown>);
      }
    }

    this.syncContainerStyle(dom.containerEl, props);
    this.syncLeadingMedia(dom, props);
    this.syncTextContent(dom, props);
    this.syncActions(dom, actions);
    this.syncCloseButton(dom, props['closeButton'] === true);
  }

  /** Hides the host element and detaches rendered DOM while the banner is dismissed. */
  private hideDismissed(): void {
    this.hidden = true;
    this.setAccessibilityTarget(null);
    this.replaceChildren();
  }

  /**
   * Lazily initializes the persistent Light DOM elements for the banner.
   *
   * @return The initialized banner DOM element references.
   */
  private ensureDom(): BannerDom {
    if (this.dom) {
      return this.dom;
    }

    const containerEl = this.ownerDocument.createElement('div');
    containerEl.className = 'a2ui-f-banner';

    const contentEl = this.ownerDocument.createElement('div');
    contentEl.className = 'a2ui-f-banner-content';

    const titleEl = this.ownerDocument.createElement('div');
    titleEl.className = 'a2ui-f-banner-title';

    const textEl = this.ownerDocument.createElement('div');
    textEl.className = 'a2ui-f-banner-text';
    contentEl.appendChild(textEl);

    const actionBarEl = this.ownerDocument.createElement('div');
    actionBarEl.className = 'a2ui-f-banner-actions';

    const closeBtnEl = this.createCloseButton();
    containerEl.appendChild(contentEl);

    this.dom = {containerEl, contentEl, titleEl, textEl, actionBarEl, closeBtnEl};
    return this.dom;
  }

  /**
   * Creates the dismiss icon button wired to hide and clear the banner.
   *
   * @return The configured dismiss button element.
   */
  private createCloseButton(): HTMLButtonElement {
    const closeBtn = this.ownerDocument.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'a2ui-f-btn a2ui-f-icon-btn';
    closeBtn.setAttribute('data-variant', 'text');
    closeBtn.setAttribute('data-f-size', 'small');
    closeBtn.setAttribute('aria-label', 'Dismiss banner');
    closeBtn.appendChild(renderIconElement(this.ownerDocument, 'sys-icon-close', 16));
    closeBtn.addEventListener('click', () => {
      this.dismissed = true;
      this.hideDismissed();
    });
    return closeBtn;
  }

  /**
   * Creates a pooled banner action button bound to callback slot `idx`.
   *
   * @return The configured action button element.
   */
  private createActionButton(idx: number): HTMLButtonElement {
    const btn = this.ownerDocument.createElement('button');
    btn.type = 'button';
    btn.className = 'a2ui-f-btn';
    btn.setAttribute('data-variant', 'text');
    btn.setAttribute('data-f-size', 'small');
    btn.addEventListener('click', () => this.dispatchAction(this.actionCallbacks[idx]));
    return btn;
  }

  /** Updates container ARIA role, color custom properties, and corner shape variables. */
  private syncContainerStyle(containerEl: HTMLDivElement, props: Record<string, unknown>): void {
    containerEl.setAttribute(
      'role',
      props['containerColor'] === 'sys-color-danger' ? 'alert' : 'status',
    );

    const {bg, fg} = this.applyColorVars(
      containerEl,
      '--a2ui-banner-bg',
      props['containerColor'],
      '--a2ui-banner-fg',
      props['contentColor'],
    );
    if (bg) {
      containerEl.setAttribute('data-has-color', 'true');
    } else {
      containerEl.removeAttribute('data-has-color');
    }
    if (fg) {
      containerEl.setAttribute('data-has-fg', 'true');
    } else {
      containerEl.removeAttribute('data-has-fg');
    }
    this.applyShapeVar(containerEl, '--a2ui-banner-radius', props['containerShape']);
  }

  /** Synchronizes the optional leading image or icon before the banner content. */
  private syncLeadingMedia(dom: BannerDom, props: Record<string, unknown>): void {
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;
    const rawImage = typeof props['image'] === 'string' ? props['image'].trim() : '';
    const safeImageUrl = rawImage ? sanitizeImageUrl(rawImage) : undefined;
    const nextLeadingKey = safeImageUrl
      ? `img:${safeImageUrl}`
      : !rawImage && iconName
        ? `icon:${iconName}`
        : '';

    if (nextLeadingKey === this.leadingKey) {
      return;
    }

    this.leadingEl?.remove();
    this.leadingEl = undefined;
    this.leadingKey = nextLeadingKey;

    if (safeImageUrl) {
      const img = this.ownerDocument.createElement('img');
      img.className = 'a2ui-f-banner-image';
      img.src = safeImageUrl;
      img.alt = '';
      this.leadingEl = img;
      dom.containerEl.insertBefore(img, dom.contentEl);
    } else if (!rawImage && iconName) {
      const icon = renderIconElement(this.ownerDocument, iconName, 20);
      this.leadingEl = icon;
      dom.containerEl.insertBefore(icon, dom.contentEl);
    }
  }

  /** Updates optional title visibility and body text inside the banner content container. */
  private syncTextContent(dom: BannerDom, props: Record<string, unknown>): void {
    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    const text = typeof props['text'] === 'string' ? props['text'] : '';

    if (title) {
      dom.titleEl.textContent = title;
      if (dom.titleEl.parentNode !== dom.contentEl) {
        dom.contentEl.insertBefore(dom.titleEl, dom.textEl);
      }
    } else if (dom.titleEl.parentNode === dom.contentEl) {
      dom.titleEl.remove();
    }

    dom.textEl.textContent = text;
  }

  /** Reconciles pooled action buttons and visibility of the banner action bar. */
  private syncActions(dom: BannerDom, actions: ReadonlyArray<Record<string, unknown>>): void {
    while (this.actionBtns.length > actions.length) {
      this.actionBtns.pop()!.remove();
      this.actionCallbacks.pop();
    }

    if (actions.length === 0) {
      if (dom.actionBarEl.parentNode === dom.contentEl) {
        dom.actionBarEl.remove();
      }
      return;
    }

    for (let i = 0; i < actions.length; i++) {
      const item = actions[i];
      this.actionCallbacks[i] = item['action'];
      let btn = this.actionBtns[i];
      if (!btn) {
        btn = this.createActionButton(i);
        this.actionBtns.push(btn);
        dom.actionBarEl.appendChild(btn);
      }
      const label = item['label'];
      btn.textContent = typeof label === 'string' ? label : '';
    }

    if (dom.actionBarEl.parentNode !== dom.contentEl) {
      dom.contentEl.appendChild(dom.actionBarEl);
    }
  }

  /** Mounts or detaches the dismiss button on the banner container. */
  private syncCloseButton(dom: BannerDom, showClose: boolean): void {
    if (showClose) {
      if (dom.closeBtnEl.parentNode !== dom.containerEl) {
        dom.containerEl.appendChild(dom.closeBtnEl);
      }
    } else if (dom.closeBtnEl.parentNode === dom.containerEl) {
      dom.closeBtnEl.remove();
    }
  }
}

/** Catalog implementation entry binding {@link BannerComponentApi} to {@link A2uiFoundationBannerElement}. */
export const A2uiFoundationBanner = defineFoundationComponent({
  api: BannerComponentApi,
  tagName: A2uiFoundationBannerElement.tagName,
  element: A2uiFoundationBannerElement,
});
