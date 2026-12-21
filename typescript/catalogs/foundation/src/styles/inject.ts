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

const STYLE_ATTR = 'data-a2ui-foundation-styles';
const SENTINEL_PROP = '--a2ui-foundation-styles-loaded';

const sheetsByWindow = new WeakMap<Window, CSSStyleSheet>();
const externalLoadedStyleCount = new WeakMap<Document, number>();
const pendingRoots = new WeakSet<Document | ShadowRoot>();

let cachedCss: string | undefined;
let cssLoadPromise: Promise<string> | undefined;

function loadFoundationCss(): Promise<string> {
  if (cachedCss !== undefined) {
    return Promise.resolve(cachedCss);
  }
  cssLoadPromise ??= import('./foundation_css.js')
    .then(({FOUNDATION_CSS}) => {
      cachedCss = FOUNDATION_CSS;
      return FOUNDATION_CSS;
    })
    .catch((err: unknown) => {
      cssLoadPromise = undefined;
      throw err;
    });
  return cssLoadPromise;
}

function isShadowRoot(node: Node): node is ShadowRoot {
  // Cross-realm safe check (iframes, JSDOM) without relying on `instanceof ShadowRoot`.
  return node.nodeType === 11 && 'host' in node;
}

function isDocument(node: Node): node is Document {
  return node.nodeType === 9 && 'head' in node;
}

function getOrCreateSheet(doc: Document, css: string): CSSStyleSheet | null {
  const win = doc.defaultView;
  if (!win || typeof win.CSSStyleSheet !== 'function') {
    return null;
  }
  const cached = sheetsByWindow.get(win);
  if (cached) {
    return cached;
  }
  try {
    const sheet = new win.CSSStyleSheet();
    if (typeof sheet.replaceSync !== 'function') {
      return null;
    }
    sheet.replaceSync(css);
    sheetsByWindow.set(win, sheet);
    return sheet;
  } catch {
    return null;
  }
}

function hasDocumentStylesLoaded(doc: Document): boolean {
  const win = doc.defaultView;
  if (win) {
    const cachedSheet = sheetsByWindow.get(win);
    if (
      cachedSheet &&
      'adoptedStyleSheets' in doc &&
      Array.isArray(doc.adoptedStyleSheets) &&
      doc.adoptedStyleSheets.includes(cachedSheet)
    ) {
      return true;
    }
  }
  if (doc.head?.querySelector(`style[${STYLE_ATTR}]`)) {
    return true;
  }
  if (!doc.documentElement || !win || typeof win.getComputedStyle !== 'function') {
    return false;
  }
  const styleCount = doc.styleSheets?.length ?? 0;
  if (styleCount > 0 && externalLoadedStyleCount.get(doc) === styleCount) {
    return true;
  }
  try {
    const computedStyle = win.getComputedStyle(doc.documentElement);
    const loaded = computedStyle?.getPropertyValue(SENTINEL_PROP)?.trim() === '1';
    if (loaded && styleCount > 0) {
      externalLoadedStyleCount.set(doc, styleCount);
    } else {
      externalLoadedStyleCount.delete(doc);
    }
    return loaded;
  } catch {
    return false;
  }
}

function adoptOrPrepend(root: Document | ShadowRoot, doc: Document, css: string): void {
  if ('adoptedStyleSheets' in root && Array.isArray(root.adoptedStyleSheets)) {
    const sheet = getOrCreateSheet(doc, css);
    if (sheet) {
      if (root.adoptedStyleSheets.includes(sheet)) {
        return;
      }
      try {
        // Prepend within adoptedStyleSheets; all rules live inside `@layer a2ui-foundation`
        // so unlayered host stylesheets always take precedence regardless of cascade order.
        root.adoptedStyleSheets = [sheet, ...root.adoptedStyleSheets];
        return;
      } catch {
        // Fall through to `<style>` injection if `adoptedStyleSheets` is read-only
        // or rejects cross-document sheets.
      }
    }
  }

  // Fallback for environments lacking Constructable Stylesheets (e.g. JSDOM).
  const hostContainer = isShadowRoot(root) ? root : doc.head;
  if (!hostContainer || hostContainer.querySelector(`style[${STYLE_ATTR}]`)) {
    return;
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, 'true');
  style.textContent = css;
  hostContainer.prepend(style);
}

function scheduleInject(root: Document | ShadowRoot, doc: Document): Promise<void> {
  if (cachedCss !== undefined) {
    adoptOrPrepend(root, doc, cachedCss);
    return Promise.resolve();
  }
  if (pendingRoots.has(root)) {
    return cssLoadPromise ? cssLoadPromise.then(() => undefined) : Promise.resolve();
  }
  pendingRoots.add(root);
  return loadFoundationCss()
    .then(css => {
      if (isShadowRoot(root) || !hasDocumentStylesLoaded(doc)) {
        adoptOrPrepend(root, doc, css);
      }
    })
    .finally(() => {
      pendingRoots.delete(root);
    });
}

/**
 * Idempotently injects the Foundation Catalog stylesheet (wrapped in
 * `@layer a2ui-foundation` so unlayered host styles always win) into `document`
 * or the enclosing `ShadowRoot`, preferring Constructable Stylesheets
 * (`adoptedStyleSheets`) so styles work under strict `style-src` CSP and
 * share a single parsed sheet across ShadowRoots.
 *
 * When the host document already loads `@a2ui/catalog-foundation/styles.css`
 * (detected via `--a2ui-foundation-styles-loaded`), Light DOM injection is
 * skipped and the fallback CSS module is never loaded.
 */
export function injectFoundationStyles(
  target: Document | ShadowRoot | Node | undefined = globalThis.document,
): Promise<void> {
  if (!target) {
    return Promise.resolve();
  }

  const root =
    isShadowRoot(target) || isDocument(target)
      ? target
      : typeof target.getRootNode === 'function'
        ? target.getRootNode()
        : target;

  if (isShadowRoot(root)) {
    const doc = root.ownerDocument ?? globalThis.document;
    if (!doc) {
      return Promise.resolve();
    }
    // Ensure :root tokens and document-level contrast/theme rules exist on the owner
    // document so they inherit cleanly into the ShadowRoot without :host shadowing them.
    return Promise.all([scheduleInject(root, doc), injectFoundationStyles(doc)]).then(
      () => undefined,
    );
  }

  const doc = isDocument(root) ? root : (root.ownerDocument ?? globalThis.document);
  if (!doc || !doc.head) {
    return Promise.resolve();
  }
  if (pendingRoots.has(doc)) {
    return cssLoadPromise ? cssLoadPromise.then(() => undefined) : Promise.resolve();
  }
  if (hasDocumentStylesLoaded(doc)) {
    return Promise.resolve();
  }
  return scheduleInject(doc, doc);
}
