/*
 * Copyright 2026 Google LLC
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

import * as assert from 'node:assert';
import {describe, it, before, after, beforeEach, afterEach} from 'node:test';
import {setupTestDom, teardownTestDom} from '../../../test/dom-setup.js';
import type {CssomStyleProperties} from './cssom_style.js';

describe('cssomStyle', () => {
  let html: typeof import('lit').html;
  let render: typeof import('lit').render;
  let cssomStyle: typeof import('./cssom_style.js').cssomStyle;

  before(async () => {
    setupTestDom();
    // `lit-html` reads DOM globals on module evaluation: import it after JSDOM is set up.
    const lit = await import('lit');
    html = lit.html;
    render = lit.render;
    cssomStyle = (await import('./cssom_style.js')).cssomStyle;
  });

  after(teardownTestDom);

  let container: HTMLDivElement;
  let originalSetAttribute: typeof Element.prototype.setAttribute;
  let styleAttributeWrites: number;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    styleAttributeWrites = 0;
    originalSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (name === 'style') styleAttributeWrites++;
      originalSetAttribute.call(this, name, value);
    };
  });

  afterEach(() => {
    Element.prototype.setAttribute = originalSetAttribute;
    container.remove();
  });

  const draw = (properties: CssomStyleProperties) =>
    render(html`<span ${cssomStyle(properties)}></span>`, container);

  it('sets the properties through the CSSOM, never through the style attribute', () => {
    draw({'flex-grow': 3, 'align-items': 'center'});

    const span = container.querySelector('span')!;
    assert.strictEqual(span.style.getPropertyValue('flex-grow'), '3');
    assert.strictEqual(span.style.getPropertyValue('align-items'), 'center');
    assert.strictEqual(styleAttributeWrites, 0);
  });

  it('skips absent values', () => {
    draw({'flex-grow': undefined, 'object-fit': null});

    const span = container.querySelector('span')!;
    assert.strictEqual(span.style.length, 0);
  });

  it('updates a changed value and removes a property no longer given', () => {
    draw({'flex-grow': 3, 'align-items': 'center'});
    draw({'flex-grow': 1, 'align-items': undefined});

    const span = container.querySelector('span')!;
    assert.strictEqual(span.style.getPropertyValue('flex-grow'), '1');
    assert.strictEqual(span.style.getPropertyValue('align-items'), '');
    assert.strictEqual(styleAttributeWrites, 0);
  });

  it('refuses an attribute binding', () => {
    assert.throws(
      () => render(html`<span style=${cssomStyle({'flex-grow': 1})}></span>`, container),
      /element binding/,
    );
  });
});
