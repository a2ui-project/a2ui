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

import '../test/dom.js';

import * as assert from 'node:assert';
import {afterEach, describe, it} from 'node:test';

import {observeCssUrls, scrubCssUrls} from './url_policy_dom_css.js';

const EVIL_URL = 'https://evil.example/leak.png?secret=1';

describe('url_policy_dom_css', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    document.body.replaceChildren();
  });

  it('resets external cursor url() and image-set() while keeping layout styles', () => {
    const root = document.createElement('div');
    root.style.width = '100%';
    root.style.cursor = `url(${EVIL_URL}), auto`;
    const child = document.createElement('div');
    child.setAttribute('style', `color: red; cursor: image-set(url("${EVIL_URL}") 1x)`);
    root.appendChild(child);

    scrubCssUrls(root);

    assert.strictEqual(root.style.width, '100%');
    assert.strictEqual(root.style.cursor, 'default');
    assert.doesNotMatch(child.getAttribute('style') ?? '', /image-set|evil\.example/);
  });

  it('removes external url() from SVG paint attributes while keeping local #id refs', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const badRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    badRect.setAttribute('fill', `url(${EVIL_URL}#grad)`);
    badRect.setAttribute('stroke', `url("${EVIL_URL}")`);
    badRect.setAttribute('filter', `url(${EVIL_URL}#f)`);
    badRect.setAttribute('clip-path', `url(${EVIL_URL}#c)`);
    badRect.setAttribute('mask', `url(${EVIL_URL}#m)`);

    const escaped = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    escaped.setAttribute('fill', `\\75 rl(${EVIL_URL})`);

    const goodRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    goodRect.setAttribute('clip-path', 'url(#clip1)');
    goodRect.setAttribute('fill', 'url(#gradient_0)');

    svg.append(badRect, escaped, goodRect);
    scrubCssUrls(svg);

    for (const attr of ['fill', 'stroke', 'filter', 'clip-path', 'mask']) {
      assert.strictEqual(badRect.hasAttribute(attr), false, `${attr} removed`);
    }
    assert.strictEqual(escaped.hasAttribute('fill'), false);
    assert.strictEqual(goodRect.getAttribute('clip-path'), 'url(#clip1)');
    assert.strictEqual(goodRect.getAttribute('fill'), 'url(#gradient_0)');
  });

  it('keeps same-document gradient references that include location.href', () => {
    const prevLocation = (globalThis as Record<string, unknown>)['location'];
    Object.defineProperty(globalThis, 'location', {
      value: {href: 'https://host.example/charts?view=1#top'},
      configurable: true,
      writable: true,
    });
    try {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('fill', 'url(https://host.example/charts?view=1#gradient_0)');
      const otherDoc = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      otherDoc.setAttribute('fill', 'url(https://host.example/other#gradient_0)');

      scrubCssUrls(rect);
      scrubCssUrls(otherDoc);

      assert.strictEqual(
        rect.getAttribute('fill'),
        'url(https://host.example/charts?view=1#gradient_0)',
      );
      assert.strictEqual(otherDoc.hasAttribute('fill'), false);
    } finally {
      if (prevLocation === undefined) {
        delete (globalThis as Record<string, unknown>)['location'];
      } else {
        Object.defineProperty(globalThis, 'location', {
          value: prevLocation,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  it('keeps style attributes whose only url() is an allowed same-document ref', () => {
    const el = document.createElement('div');
    el.setAttribute('style', 'fill: url(#grad1); color: red');
    scrubCssUrls(el);
    assert.strictEqual(el.getAttribute('style'), 'fill: url(#grad1); color: red');
  });

  it('scrubs inline styles where a quoted string tries to swallow a disallowed url()', () => {
    const el = document.createElement('div');
    el.setAttribute('style', `content: "url('#x"; background: url(${EVIL_URL}); content: "')"`);
    scrubCssUrls(el);
    assert.doesNotMatch(el.getAttribute('style') ?? '', /evil\.example/);
  });

  it('strips src, formaction, and type=image from form elements', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.setAttribute('type', 'image');
    input.setAttribute('src', EVIL_URL);
    input.setAttribute('formaction', EVIL_URL);
    root.appendChild(input);

    scrubCssUrls(root);

    assert.strictEqual(input.hasAttribute('src'), false);
    assert.strictEqual(input.hasAttribute('formaction'), false);
    assert.strictEqual(input.getAttribute('type'), null);
  });

  it('strips event handler attributes from form elements', () => {
    const root = document.createElement('div');
    const input = document.createElement('input');
    input.setAttribute('type', 'text');
    input.setAttribute('onfocus', 'steal()');
    input.setAttribute('ONINPUT', 'steal()');
    const select = document.createElement('select');
    select.setAttribute('onchange', 'steal()');
    root.append(input, select);

    scrubCssUrls(root);

    assert.deepStrictEqual(input.getAttributeNames(), ['type']);
    assert.deepStrictEqual(select.getAttributeNames(), []);
  });

  it('scrubs dynamic DOM and style mutations via MutationObserver', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const guard = observeCssUrls(root);
    cleanups.push(guard.disconnect);

    root.style.cursor = `url(${EVIL_URL}), auto`;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('fill', `url(${EVIL_URL})`);
    root.appendChild(rect);

    await Promise.resolve();

    assert.strictEqual(root.style.cursor, 'default');
    assert.strictEqual(rect.hasAttribute('fill'), false);

    // Dynamic attribute mutations on existing form and SVG elements are scrubbed too.
    const input = document.createElement('input');
    const form = document.createElement('form');
    root.append(input, form);
    await Promise.resolve();

    input.setAttribute('onfocus', 'alert(1)');
    form.setAttribute('action', EVIL_URL);
    rect.setAttribute('cursor', `url(${EVIL_URL}), auto`);
    await Promise.resolve();

    assert.strictEqual(input.hasAttribute('onfocus'), false);
    assert.strictEqual(form.hasAttribute('action'), false);
    assert.strictEqual(rect.hasAttribute('cursor'), false);

    // Host document.body cursor is not mutated by the chart's observer.
    document.body.style.cursor = `url(${EVIL_URL}), auto`;
    await Promise.resolve();
    assert.strictEqual(document.body.style.cursor, `url(${EVIL_URL}), auto`);
    document.body.style.cursor = '';
  });
});
