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

export {ImageComponentApi};

/** Native Web Component rendering the Foundation `Image` media element. */
export class A2uiFoundationImageElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-image';
  protected readonly api = ImageComponentApi;
  private imgEl?: HTMLImageElement;
  private currentSizePx?: number;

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
    if (!this.imgEl) {
      this.imgEl = this.ownerDocument.createElement('img');
      this.imgEl.className = 'a2ui-f-image';
      this.imgEl.addEventListener('load', () => this.applySizeScale());
      this.replaceChildren(this.imgEl);
      this.setAccessibilityTarget(this.imgEl);
    }

    const rawUrl = typeof props['url'] === 'string' ? props['url'] : '';
    const safeUrl = sanitizeImageUrl(rawUrl);
    let urlChanged = false;
    if (safeUrl) {
      if (this.imgEl.getAttribute('src') !== safeUrl) {
        urlChanged = true;
        this.imgEl.style.width = '';
        this.imgEl.style.height = '';
        this.imgEl.src = safeUrl;
      }
    } else {
      if (this.imgEl.hasAttribute('src')) {
        urlChanged = true;
      }
      this.imgEl.style.width = '';
      this.imgEl.style.height = '';
      this.imgEl.removeAttribute('src');
    }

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
      this.imgEl.alt = effectiveAlt;
    } else {
      this.imgEl.removeAttribute('alt');
    }

    this.applyShapeVar(this.imgEl, '--a2ui-image-radius', props['containerShape']);

    const sizeKey = typeof props['size'] === 'string' ? props['size'] : undefined;
    this.currentSizePx = sizeKey ? IMAGE_SIZE_PX[sizeKey] : undefined;
    if (!urlChanged || (this.imgEl.complete && this.imgEl.naturalWidth > 0)) {
      this.applySizeScale();
    } else if (this.currentSizePx) {
      this.imgEl.style.maxWidth = `${this.currentSizePx}px`;
      this.imgEl.style.maxHeight = `${this.currentSizePx}px`;
    } else {
      this.imgEl.style.maxWidth = '';
      this.imgEl.style.maxHeight = '';
    }
  }
}

/** Catalog implementation entry binding {@link ImageComponentApi} to {@link A2uiFoundationImageElement}. */
export const A2uiFoundationImage = defineFoundationComponent({
  api: ImageComponentApi,
  tagName: A2uiFoundationImageElement.tagName,
  element: A2uiFoundationImageElement,
});
