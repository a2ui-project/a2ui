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

import assert from 'node:assert/strict';
import {after, afterEach, before, describe, it} from 'node:test';

import {JSDOM} from 'jsdom';

import {
  getIconRenderer,
  humanizeIconName,
  ICON_SIZE_PX,
  ICON_TOKENS,
  renderIconElement,
  resolveIconSizePx,
  setIconRenderer,
} from './icons.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

describe('Foundation icon registry and SVG renderer', () => {
  let dom: JSDOM;
  let doc: Document;

  before(() => {
    dom = new JSDOM('<!doctype html><html><body></body></html>');
    doc = dom.window.document;
  });

  afterEach(() => {
    setIconRenderer(undefined);
  });

  after(() => {
    dom.window.close();
  });

  it('renders inline SVG elements for every canonical sys-icon-* token', () => {
    assert.equal(ICON_TOKENS.length, 82);
    for (const token of ICON_TOKENS) {
      const svg = renderIconElement(doc, token);
      assert.equal(svg.namespaceURI, SVG_NS, `Expected SVG namespace for ${token}`);
      assert.equal(svg.tagName.toLowerCase(), 'svg', `Expected <svg> for ${token}`);
      assert.equal(svg.getAttribute('data-icon-name'), token);
      assert.equal(svg.getAttribute('viewBox'), '0 0 24 24');
      assert.equal(svg.getAttribute('width'), String(ICON_SIZE_PX['medium']));
      assert.equal(svg.getAttribute('height'), String(ICON_SIZE_PX['medium']));
      assert.equal(svg.classList.contains('a2ui-f-icon'), true);
      assert.equal(svg.getAttribute('aria-hidden'), 'true');
      assert.equal(svg.getAttribute('role'), null);
      assert.ok(svg.children.length > 0, `Expected SVG shapes for ${token}`);
      for (const child of Array.from(svg.children)) {
        assert.equal(child.namespaceURI, SVG_NS);
      }
    }

    // Normalizes whitespace and casing while preserving hyphens and applying ARIA label.
    const labeled = renderIconElement(doc, '  SYS-ICON-SPARKLES  ', 36, 'Sparkles');
    assert.equal(labeled.namespaceURI, SVG_NS);
    assert.equal(labeled.getAttribute('data-icon-name'), 'sys-icon-sparkles');
    assert.equal(labeled.getAttribute('width'), '36');
    assert.equal(labeled.getAttribute('height'), '36');
    assert.equal(labeled.getAttribute('role'), 'img');
    assert.equal(labeled.getAttribute('aria-label'), 'Sparkles');
    assert.equal(labeled.getAttribute('aria-hidden'), null);
  });

  it('humanizes sys-icon-* and custom:* names for fallback labels', () => {
    assert.equal(humanizeIconName('sys-icon-settings'), 'settings');
    assert.equal(humanizeIconName('sys-icon-check-circle'), 'check circle');
    assert.equal(humanizeIconName('custom:company-logo'), 'company logo');
  });

  it('resolves known size presets and blocks Object.prototype keys via Object.hasOwn', () => {
    assert.equal(resolveIconSizePx('extra-small'), 16);
    assert.equal(resolveIconSizePx('small'), 18);
    assert.equal(resolveIconSizePx('medium'), 24);
    assert.equal(resolveIconSizePx('large'), 36);
    assert.equal(resolveIconSizePx('extra-large'), 48);
    assert.equal(resolveIconSizePx(undefined), 24);
    assert.equal(resolveIconSizePx('unknown-size'), 24);

    for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
      assert.equal(resolveIconSizePx(protoKey), 24);
      const el = renderIconElement(doc, protoKey);
      assert.equal(el.tagName.toLowerCase(), 'span');
      assert.equal(el.classList.contains('a2ui-f-icon-fallback'), true);
      assert.equal(el.getAttribute('data-icon-name'), protoKey.toLowerCase());
    }
  });

  it('renders a fallback span for unregistered custom:<name> icons with clamped fontSize and ARIA', () => {
    const unlabeled = renderIconElement(doc, 'custom:brand-mark', 12) as HTMLElement;
    assert.equal(unlabeled.tagName.toLowerCase(), 'span');
    assert.equal(unlabeled.className, 'a2ui-f-icon a2ui-f-icon-fallback');
    assert.equal(unlabeled.getAttribute('data-icon-name'), 'custom:brand-mark');
    assert.equal(unlabeled.textContent, 'custom:brand-mark');
    assert.equal(unlabeled.style.fontSize, '10px');
    assert.equal(unlabeled.getAttribute('aria-hidden'), 'true');
    assert.equal(unlabeled.getAttribute('role'), null);

    const labeled = renderIconElement(doc, 'custom:logo-badge', 32, 'Brand badge') as HTMLElement;
    assert.equal(labeled.tagName.toLowerCase(), 'span');
    assert.equal(labeled.style.fontSize, '16px');
    assert.equal(labeled.getAttribute('role'), 'img');
    assert.equal(labeled.getAttribute('aria-label'), 'Brand badge');
    assert.equal(labeled.getAttribute('aria-hidden'), null);
  });

  it('supports setIconRenderer for sys-icon-* and custom:* names, passes doc, stamps class/data-icon-name, applies ARIA without clobbering, and restores default', () => {
    assert.equal(getIconRenderer(), undefined);

    const calls: Array<{name: string; sizePx: number; doc: Document}> = [];
    const renderer = (name: string, sizePx: number, ownerDoc: Document): Element | null => {
      calls.push({name, sizePx, doc: ownerDoc});
      if (name === 'custom:fallback-to-builtin') {
        return null;
      }
      const el = ownerDoc.createElement('i');
      el.className = 'custom-icon-font';
      el.textContent = name;
      if (name === 'custom:preset-aria') {
        el.setAttribute('role', 'presentation');
        el.setAttribute('aria-label', 'Already labeled');
        el.setAttribute('data-icon-name', 'custom:explicit');
      }
      return el;
    };

    setIconRenderer(renderer);
    assert.equal(getIconRenderer(), renderer);

    // Custom renderer receives exact normalized custom:<name>, sizePx, and ownerDocument,
    // gets a2ui-f-icon + data-icon-name + default ARIA without clobbering existing classes.
    const decorative = renderIconElement(doc, 'custom:company-mark', 20);
    assert.equal(decorative.tagName.toLowerCase(), 'i');
    assert.equal(decorative.textContent, 'custom:company-mark');
    assert.equal(decorative.classList.contains('custom-icon-font'), true);
    assert.equal(decorative.classList.contains('a2ui-f-icon'), true);
    assert.equal(decorative.getAttribute('data-icon-name'), 'custom:company-mark');
    assert.equal(decorative.getAttribute('aria-hidden'), 'true');
    assert.deepEqual(calls[0], {name: 'custom:company-mark', sizePx: 20, doc});

    const labeled = renderIconElement(doc, 'sys-icon-home', 24, 'Go home');
    assert.equal(labeled.classList.contains('a2ui-f-icon'), true);
    assert.equal(labeled.getAttribute('data-icon-name'), 'sys-icon-home');
    assert.equal(labeled.getAttribute('role'), 'img');
    assert.equal(labeled.getAttribute('aria-label'), 'Go home');
    assert.equal(labeled.getAttribute('aria-hidden'), null);

    // Existing role / aria-label / data-icon-name on custom output are preserved.
    const preset = renderIconElement(doc, 'custom:preset-aria', 24, 'Override attempt');
    assert.equal(preset.getAttribute('role'), 'presentation');
    assert.equal(preset.getAttribute('aria-label'), 'Already labeled');
    assert.equal(preset.getAttribute('data-icon-name'), 'custom:explicit');

    // Returning null falls back to built-in SVG/span renderer.
    const fallback = renderIconElement(doc, 'custom:fallback-to-builtin', 18);
    assert.equal(fallback.tagName.toLowerCase(), 'span');

    // Restoring default renderer reverts to built-in SVG.
    setIconRenderer(undefined);
    assert.equal(getIconRenderer(), undefined);
    const builtin = renderIconElement(doc, 'sys-icon-home');
    assert.equal(builtin.namespaceURI, SVG_NS);
    assert.equal(builtin.tagName.toLowerCase(), 'svg');
  });

  it('preserves aria-labelledby on custom icon elements without setting aria-hidden', () => {
    setIconRenderer((_name, _sizePx, ownerDoc) => {
      const el = ownerDoc.createElement('span');
      el.setAttribute('aria-labelledby', 'external-icon-label');
      return el;
    });

    const icon = renderIconElement(doc, 'custom:labelled-icon', 24);
    assert.equal(icon.getAttribute('aria-labelledby'), 'external-icon-label');
    assert.equal(icon.getAttribute('aria-hidden'), null);
  });
});
