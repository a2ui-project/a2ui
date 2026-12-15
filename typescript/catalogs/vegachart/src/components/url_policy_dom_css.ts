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
  'cursor',
] as const;

const FORM_ELEMENT_TAGS = new Set(['input', 'button', 'form', 'select']);
const FORM_URL_ATTRIBUTES = ['src', 'formaction', 'action'] as const;

const WATCHED_ATTRIBUTES = new Set<string>([
  'style',
  'type',
  ...FORM_URL_ATTRIBUTES,
  ...SVG_URL_ATTRIBUTES,
]);

const CSS_URL_FUNCTION_RE = /url\s*\(|image-set\s*\(|-webkit-image-set\s*\(/i;
const CSS_IMAGE_SET_RE = /image-set\s*\(|-webkit-image-set\s*\(/i;
const CSS_URL_TOKEN_RE = /url\s*\(\s*(?:'[^'";()]*'|"[^"';()]*"|[^)'"\s;]*)\s*\)/gi;
const SINGLE_CSS_URL_RE = /^\s*url\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"\s]+))\s*\)\s*$/i;
const SAFE_FRAGMENT_RE = /^#[^\s'"();\\]+$/;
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
  if (target.startsWith('#')) return SAFE_FRAGMENT_RE.test(target);
  const base = currentDocumentBase();
  return (
    Boolean(base) &&
    target.startsWith(`${base}#`) &&
    SAFE_FRAGMENT_RE.test(target.slice(base.length))
  );
}

function hasUnsafeCssUrl(value: string | null): boolean {
  return value !== null && (CSS_URL_FUNCTION_RE.test(value) || value.includes('\\'));
}

/**
 * Returns whether a raw `style` attribute text contains any `image-set()`, backslash escape,
 * or `url(...)` other than an allowed same-document `#id` reference.
 */
function hasDisallowedCssUrlInText(rawStyle: string | null): boolean {
  if (rawStyle === null) return false;
  if (rawStyle.includes('\\') || CSS_IMAGE_SET_RE.test(rawStyle)) return true;
  const remainder = rawStyle.replace(CSS_URL_TOKEN_RE, token =>
    isAllowedSameDocumentCssUrl(token) ? '' : token,
  );
  return CSS_URL_FUNCTION_RE.test(remainder);
}

function scrubStyleCursor(el: Element): void {
  const style = (el as HTMLElement).style;
  if (style && hasUnsafeCssUrl(style.cursor)) {
    style.cursor = 'default';
  }
}

function scrubInlineStyle(el: Element): void {
  const style = (el as HTMLElement).style;
  if (!style) return;
  scrubStyleCursor(el);
  const rawStyle = el.getAttribute('style');
  if (!hasDisallowedCssUrlInText(rawStyle)) return;
  for (const prop of STYLE_PROPERTIES_WITH_URLS) {
    const propValue = style.getPropertyValue(prop);
    if (!hasUnsafeCssUrl(propValue)) continue;
    if (prop === 'cursor') {
      style.cursor = 'default';
    } else if (!isAllowedSameDocumentCssUrl(propValue)) {
      style.removeProperty(prop);
    }
  }
  if (hasDisallowedCssUrlInText(el.getAttribute('style'))) {
    el.removeAttribute('style');
  }
}

function scrubSvgUrlAttributes(el: Element): void {
  for (const attr of SVG_URL_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value !== null && hasUnsafeCssUrl(value) && !isAllowedSameDocumentCssUrl(value)) {
      el.removeAttribute(attr);
    }
  }
}

function scrubFormElement(el: Element): void {
  const tag = el.tagName.toLowerCase();
  if (!FORM_ELEMENT_TAGS.has(tag)) return;
  // Event handler attributes would run script from the spec.
  for (const name of el.getAttributeNames()) {
    if (name.toLowerCase().startsWith('on')) el.removeAttribute(name);
  }
  for (const attr of FORM_URL_ATTRIBUTES) {
    if (el.hasAttribute(attr)) {
      el.removeAttribute(attr);
    }
  }
  if (tag === 'input' && el.getAttribute('type')?.toLowerCase() === 'image') {
    el.removeAttribute('type');
  }
}

/**
 * Removes CSS `url(...)` and `image-set(...)` references from `el` except
 * same-document SVG `#id` refs, and strips image/form URLs on Vega bindings.
 */
function scrubElementCssUrls(el: Element): void {
  scrubInlineStyle(el);
  scrubSvgUrlAttributes(el);
  scrubFormElement(el);
}

/** Scrubs CSS `url(...)` references from `root` and every descendant element. */
export function scrubCssUrls(root: Element): void {
  scrubElementCssUrls(root);
  for (const child of root.querySelectorAll('*')) {
    scrubElementCssUrls(child);
  }
}

/**
 * Watches `root` for Vega writing CSS `url(...)` / `image-set(...)` values or
 * form image inputs outside the loader. Same-document `#id` paint references
 * (used for Vega gradients and clip paths) are preserved.
 *
 * The observer runs in the microtask queue as best-effort defense in depth:
 * synchronous layout or style reads in the same turn (such as tooltip
 * positioning) can flush styles before the observer runs, so hosts should still
 * enforce an `img-src` Content Security Policy for a strict no-fetch guarantee.
 * Call `disconnect()` on cleanup to stop observing, and `flush()` after
 * synchronous embed steps.
 *
 * @param root The container element passed to `vega-embed`.
 * @return A handle with `flush()` (runs a synchronous pass) and `disconnect()`.
 */
export function observeCssUrls(root: Element): {flush: () => void; disconnect: () => void} {
  const scrubAll = () => {
    scrubCssUrls(root);
  };
  scrubAll();

  const Observer =
    typeof MutationObserver !== 'undefined'
      ? MutationObserver
      : root.ownerDocument?.defaultView?.MutationObserver;
  if (!Observer) {
    return {flush: scrubAll, disconnect: () => {}};
  }

  const rootObserver = new Observer(records => {
    for (const record of records) {
      if (record.type === 'attributes' && isElementNode(record.target)) {
        const attr = record.attributeName?.toLowerCase();
        if (!attr || attr.startsWith('on') || WATCHED_ATTRIBUTES.has(attr)) {
          scrubElementCssUrls(record.target);
        }
        continue;
      }
      for (const node of record.addedNodes) {
        if (isElementNode(node)) {
          scrubCssUrls(node);
        }
      }
    }
  });
  rootObserver.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
  });

  return {
    flush: scrubAll,
    disconnect: () => {
      rootObserver.disconnect();
    },
  };
}
