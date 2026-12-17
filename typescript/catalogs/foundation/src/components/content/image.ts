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
import {ImageComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

const IMAGE_SIZE_PX: Record<string, number> = {
  'extra-small': 40,
  'small': 80,
  'medium': 160,
  'large': 320,
  'extra-large': 480,
};

/** Native Web Component rendering the Foundation `Image` media element. */
export class A2uiFoundationImageElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-image';
  protected readonly api = ImageComponentApi;
  private imgEl?: HTMLImageElement;
  private currentSizePx?: number;

  /** Scales the image up to `currentSizePx` along its longer natural axis once loaded. */
  private applySizeScale(): void {
    const img = this.imgEl;
    if (!img) return;
    const sizePx = this.currentSizePx;
    if (!sizePx) {
      img.style.maxWidth = '';
      img.style.maxHeight = '';
      img.style.width = '';
      img.style.height = '';
      return;
    }

    img.style.maxWidth = `${sizePx}px`;
    img.style.maxHeight = `${sizePx}px`;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      if (img.naturalWidth >= img.naturalHeight) {
        img.style.width = `${sizePx}px`;
        img.style.height = 'auto';
      } else {
        img.style.height = `${sizePx}px`;
        img.style.width = 'auto';
      }
    } else {
      img.style.width = '';
      img.style.height = '';
    }
  }

  protected override renderProps(props: Record<string, unknown>): void {
    const img = this.ensureImgElement();
    const urlChanged = this.syncImageSrc(img, props['url']);
    this.syncAltText(img, props);
    this.applyShapeVar(img, '--a2ui-image-radius', props['containerShape']);
    this.syncSizing(img, props['size'], urlChanged);
  }

  /**
   * Ensures the inner `<img>` element is created, wired for load scaling, and mounted.
   *
   * @return The cached `<img>` element.
   */
  private ensureImgElement(): HTMLImageElement {
    if (!this.imgEl) {
      this.imgEl = this.ownerDocument.createElement('img');
      this.imgEl.className = 'a2ui-f-image';
      this.imgEl.addEventListener('load', () => this.applySizeScale());
      this.replaceChildren(this.imgEl);
      this.setAccessibilityTarget(this.imgEl);
    }
    return this.imgEl;
  }

  /**
   * Sanitizes and updates the `src` attribute on `img`, resetting explicit dimensions when changed or cleared.
   *
   * @return Whether the resolved `src` attribute changed or was stripped.
   */
  private syncImageSrc(img: HTMLImageElement, rawUrlProp: unknown): boolean {
    const rawUrl = typeof rawUrlProp === 'string' ? rawUrlProp : '';
    const safeUrl = sanitizeImageUrl(rawUrl);
    if (safeUrl) {
      if (img.getAttribute('src') === safeUrl) {
        return false;
      }
      img.style.width = '';
      img.style.height = '';
      img.src = safeUrl;
      return true;
    }

    const hadSrc = img.hasAttribute('src');
    img.style.width = '';
    img.style.height = '';
    img.removeAttribute('src');
    return hadSrc;
  }

  /** Synchronizes `img.alt`, omitting it when `@accessibility.label` or empty `altText` applies. */
  private syncAltText(img: HTMLImageElement, props: Record<string, unknown>): void {
    const a11y = this.resolveAccessibility(props);
    const a11yLabel =
      typeof a11y?.label === 'string' && a11y.label.length > 0 ? a11y.label : undefined;
    const altText =
      typeof props['altText'] === 'string' && props['altText'].length > 0
        ? props['altText']
        : undefined;

    // HostAccessibility sets `aria-label` on `imgEl` when `@accessibility.label` is present.
    // Omit `alt` in that case so `aria-label` takes precedence without double announcements,
    // and omit `alt` (rather than setting `alt=""`) when `altText` is empty so empty `altText`
    // never marks the image decorative.
    const effectiveAlt = a11yLabel ? undefined : altText;
    if (effectiveAlt !== undefined) {
      img.alt = effectiveAlt;
    } else {
      img.removeAttribute('alt');
    }
  }

  /** Updates `currentSizePx` and applies immediate or pre-load max dimension constraints. */
  private syncSizing(img: HTMLImageElement, sizeProp: unknown, urlChanged: boolean): void {
    const sizeKey = typeof sizeProp === 'string' ? sizeProp : undefined;
    this.currentSizePx = sizeKey ? IMAGE_SIZE_PX[sizeKey] : undefined;
    if (!urlChanged || (img.complete && img.naturalWidth > 0)) {
      this.applySizeScale();
    } else if (this.currentSizePx) {
      img.style.maxWidth = `${this.currentSizePx}px`;
      img.style.maxHeight = `${this.currentSizePx}px`;
    } else {
      img.style.maxWidth = '';
      img.style.maxHeight = '';
    }
  }
}

/** Catalog implementation entry binding {@link ImageComponentApi} to {@link A2uiFoundationImageElement}. */
export const A2uiFoundationImage = defineFoundationComponent({
  api: ImageComponentApi,
  tagName: A2uiFoundationImageElement.tagName,
  element: A2uiFoundationImageElement,
});
