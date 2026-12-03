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

const SVG_URL_ATTRIBUTES = [
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
] as const;

const CSS_URL_FUNCTION_RE = /url\s*\(|image-set\s*\(|-webkit-image-set\s*\(/i;
const SINGLE_CSS_URL_RE = /^\s*url\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"\s]+))\s*\)\s*$/i;
const STYLE_PROPERTIES_WITH_URLS = [
  'cursor',
  'background',
  'background-image',
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'mask-image',
  '-webkit-mask-image',
  'list-style-image',
] as const;

function isElementNode(node: unknown): node is Element {
  return (
    typeof node === 'object' &&
    node !== null &&
    (node as Node).nodeType === 1 &&
    typeof (node as Element).getAttribute === 'function'
  );
}

function currentDocumentBase(): string {
  return typeof location !== 'undefined' && typeof location.href === 'string'
    ? location.href.split('#')[0]
    : '';
}

function isAllowedSameDocumentCssUrl(value: string): boolean {
  if (value.includes('\\')) return false;
  const match = SINGLE_CSS_URL_RE.exec(value);
  if (!match) return false;
  const target = (match[1] ?? match[2] ?? match[3] ?? '').trim();
  if (target.startsWith('#')) return target.length > 1;
  const base = currentDocumentBase();
  return Boolean(base) && target.startsWith(`${base}#`) && target.length > base.length + 1;
}

function hasUnsafeCssUrl(value: string | null): boolean {
  return value !== null && (CSS_URL_FUNCTION_RE.test(value) || value.includes('\\'));
}

/** Removes CSS `url(...)` and `image-set(...)` references from `el` except same-document SVG `#id` refs. */
function scrubElementCssUrls(el: Element): void {
  const style = (el as HTMLElement).style;
  if (style) {
    if (hasUnsafeCssUrl(style.cursor)) {
      style.cursor = 'default';
    }
    const rawStyle = el.getAttribute('style');
    if (hasUnsafeCssUrl(rawStyle)) {
      for (const prop of STYLE_PROPERTIES_WITH_URLS) {
        const propValue = style.getPropertyValue(prop);
        if (!hasUnsafeCssUrl(propValue)) continue;
        if (prop === 'cursor') {
          style.cursor = 'default';
        } else if (!isAllowedSameDocumentCssUrl(propValue)) {
          style.removeProperty(prop);
        }
      }
      if (hasUnsafeCssUrl(el.getAttribute('style'))) {
        el.removeAttribute('style');
      }
    }
  }

  for (const attr of SVG_URL_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value !== null && hasUnsafeCssUrl(value) && !isAllowedSameDocumentCssUrl(value)) {
      el.removeAttribute(attr);
    }
  }
}

/** Scrubs CSS `url(...)` references from `root` and every descendant element. */
export function scrubCssUrls(root: Element): void {
  scrubElementCssUrls(root);
  for (const child of root.querySelectorAll('*')) {
    scrubElementCssUrls(child);
  }
}

/**
 * Watches `root` for Vega writing CSS `url(...)` / `image-set(...)` values
 * outside the loader (for example `style.cursor` from a `cursor` signal or
 * SVG `fill`/`stroke` attributes from a mark). Same-document `#id` paint
 * references (used for Vega gradients and clip paths) are preserved.
 *
 * The observer runs in the microtask queue before style recalculation so the
 * browser never fetches a blocked URL. Call `disconnect()` on cleanup to stop
 * observing, and `flush()` after synchronous embed steps.
 *
 * @param root The container element passed to `vega-embed`.
 * @return A handle with `flush()` (runs a synchronous pass) and `disconnect()`.
 */
export function observeCssUrls(root: Element): {flush: () => void; disconnect: () => void} {
  scrubCssUrls(root);
  const Observer =
    typeof MutationObserver !== 'undefined'
      ? MutationObserver
      : root.ownerDocument?.defaultView?.MutationObserver;
  if (!Observer) {
    return {flush: () => scrubCssUrls(root), disconnect: () => {}};
  }
  const observer = new Observer(records => {
    for (const record of records) {
      if (record.type === 'attributes' && isElementNode(record.target)) {
        scrubElementCssUrls(record.target);
        continue;
      }
      for (const node of record.addedNodes) {
        if (isElementNode(node)) {
          scrubCssUrls(node);
        }
      }
    }
  });
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['style', ...SVG_URL_ATTRIBUTES],
  });
  return {
    flush: () => scrubCssUrls(root),
    disconnect: () => observer.disconnect(),
  };
}
