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

interface BannerActionItem {
  label?: unknown;
  action?: unknown;
}

/** Native Web Component rendering the Foundation `Banner` inline status or alert message. */
export class A2uiFoundationBannerElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-banner';
  protected readonly api = BannerComponentApi;
  private dismissed = false;
  private lastNode?: unknown;

  private containerEl?: HTMLDivElement;
  private leadingEl?: Element;
  private leadingKey = '';
  private contentEl?: HTMLDivElement;
  private titleEl?: HTMLDivElement;
  private textEl?: HTMLDivElement;
  private actionBarEl?: HTMLDivElement;
  private readonly actionBtns: HTMLButtonElement[] = [];
  private readonly actionCallbacks: unknown[] = [];
  private closeBtnEl?: HTMLButtonElement;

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

  private ensureDom(): void {
    if (this.containerEl) return;

    const container = this.ownerDocument.createElement('div');
    container.className = 'a2ui-f-banner';

    const content = this.ownerDocument.createElement('div');
    content.className = 'a2ui-f-banner-content';

    const titleEl = this.ownerDocument.createElement('div');
    titleEl.className = 'a2ui-f-banner-title';

    const textEl = this.ownerDocument.createElement('div');
    textEl.className = 'a2ui-f-banner-text';
    content.appendChild(textEl);

    const actionBar = this.ownerDocument.createElement('div');
    actionBar.className = 'a2ui-f-banner-actions';

    const closeBtn = this.ownerDocument.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'a2ui-f-btn a2ui-f-icon-btn';
    closeBtn.setAttribute('data-variant', 'text');
    closeBtn.setAttribute('data-f-size', 'small');
    closeBtn.setAttribute('aria-label', 'Dismiss banner');
    closeBtn.appendChild(renderIconElement(this.ownerDocument, 'sys-icon-close', 16));
    closeBtn.addEventListener('click', () => {
      this.dismissed = true;
      this.hidden = true;
      this.setAccessibilityTarget(null);
      this.replaceChildren();
    });

    container.appendChild(content);

    this.containerEl = container;
    this.contentEl = content;
    this.titleEl = titleEl;
    this.textEl = textEl;
    this.actionBarEl = actionBar;
    this.closeBtnEl = closeBtn;
  }

  protected override renderProps(props: Record<string, unknown>): void {
    if (this.node !== this.lastNode) {
      this.lastNode = this.node;
      this.dismissed = false;
    }
    if (this.dismissed) {
      this.hidden = true;
      this.setAccessibilityTarget(null);
      this.replaceChildren();
      return;
    }

    this.ensureDom();
    const container = this.containerEl!;
    const content = this.contentEl!;
    const titleEl = this.titleEl!;
    const textEl = this.textEl!;
    const actionBar = this.actionBarEl!;
    const closeBtn = this.closeBtnEl!;

    if (container.parentNode !== this) {
      this.replaceChildren(container);
      this.setAccessibilityTarget(container);
    }

    const title = typeof props['title'] === 'string' ? props['title'] : undefined;
    const text = typeof props['text'] === 'string' ? props['text'] : '';
    const iconName = typeof props['icon'] === 'string' ? props['icon'] : undefined;
    const rawImage = typeof props['image'] === 'string' ? props['image'].trim() : '';
    const safeImageUrl = rawImage ? sanitizeImageUrl(rawImage) : undefined;
    const showClose = props['closeButton'] === true;
    const actions = Array.isArray(props['actions']) ? (props['actions'] as BannerActionItem[]) : [];

    container.setAttribute(
      'role',
      props['containerColor'] === 'sys-color-danger' ? 'alert' : 'status',
    );

    const {bg, fg} = this.applyColorVars(
      container,
      '--a2ui-banner-bg',
      props['containerColor'],
      '--a2ui-banner-fg',
      props['contentColor'],
    );
    if (bg) {
      container.setAttribute('data-has-color', 'true');
    } else {
      container.removeAttribute('data-has-color');
    }
    if (fg) {
      container.setAttribute('data-has-fg', 'true');
    } else {
      container.removeAttribute('data-has-fg');
    }
    this.applyShapeVar(container, '--a2ui-banner-radius', props['containerShape']);

    const nextLeadingKey = safeImageUrl
      ? `img:${safeImageUrl}`
      : !rawImage && iconName
        ? `icon:${iconName}`
        : '';
    if (nextLeadingKey !== this.leadingKey) {
      this.leadingEl?.remove();
      this.leadingEl = undefined;
      this.leadingKey = nextLeadingKey;
      if (safeImageUrl) {
        const img = this.ownerDocument.createElement('img');
        img.className = 'a2ui-f-banner-image';
        img.src = safeImageUrl;
        img.alt = '';
        this.leadingEl = img;
        container.insertBefore(img, content);
      } else if (!rawImage && iconName) {
        const icon = renderIconElement(this.ownerDocument, iconName, 20);
        this.leadingEl = icon;
        container.insertBefore(icon, content);
      }
    }

    if (title) {
      titleEl.textContent = title;
      if (titleEl.parentNode !== content) {
        content.insertBefore(titleEl, textEl);
      }
    } else if (titleEl.parentNode === content) {
      titleEl.remove();
    }

    textEl.textContent = text;

    if (actions.length > 0) {
      while (this.actionBtns.length > actions.length) {
        this.actionBtns.pop()!.remove();
        this.actionCallbacks.pop();
      }
      for (let i = 0; i < actions.length; i++) {
        const item = actions[i];
        this.actionCallbacks[i] = item.action;
        let btn = this.actionBtns[i];
        if (!btn) {
          btn = this.ownerDocument.createElement('button');
          btn.type = 'button';
          btn.className = 'a2ui-f-btn';
          btn.setAttribute('data-variant', 'text');
          btn.setAttribute('data-f-size', 'small');
          const idx = i;
          btn.addEventListener('click', () => this.dispatchAction(this.actionCallbacks[idx]));
          this.actionBtns.push(btn);
          actionBar.appendChild(btn);
        }
        btn.textContent = typeof item.label === 'string' ? item.label : '';
      }
      if (actionBar.parentNode !== content) {
        content.appendChild(actionBar);
      }
    } else {
      while (this.actionBtns.length > 0) {
        this.actionBtns.pop()!.remove();
        this.actionCallbacks.pop();
      }
      if (actionBar.parentNode === content) {
        actionBar.remove();
      }
    }

    if (showClose) {
      if (closeBtn.parentNode !== container) {
        container.appendChild(closeBtn);
      }
    } else if (closeBtn.parentNode === container) {
      closeBtn.remove();
    }
  }
}

/** Catalog implementation entry binding {@link BannerComponentApi} to {@link A2uiFoundationBannerElement}. */
export const A2uiFoundationBanner = defineFoundationComponent({
  api: BannerComponentApi,
  tagName: A2uiFoundationBannerElement.tagName,
  element: A2uiFoundationBannerElement,
});
