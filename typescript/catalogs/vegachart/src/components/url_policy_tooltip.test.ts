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

import * as assert from 'node:assert';
import {describe, it} from 'node:test';

import {AllowlistUrlSecurityPolicy, PermissiveUrlSecurityPolicy} from '@a2ui/web_core';
import {escapeHTML, formatValue} from 'vega-tooltip';

import {
  createUrlPolicyTooltipFormatter,
  escapeTooltipHtml,
  type VegaTooltipFormatter,
} from './url_policy_tooltip.js';

const realFormatValue = formatValue as unknown as VegaTooltipFormatter;

describe('url_policy_tooltip', () => {
  it('escapes quotes in data: image URLs so vega-tooltip cannot break out of <img src>', () => {
    const policy = new AllowlistUrlSecurityPolicy({media: []});
    const format = createUrlPolicyTooltipFormatter(realFormatValue, (url, ctx) =>
      policy.sanitizeUrl(url, ctx),
    );

    const payload = 'data:image/png,x"onerror="alert(1)';
    const html = format({image: payload, label: 'ok'}, escapeHTML, 2, 'https://host.example/');

    assert.ok(!html.includes('"onerror='), `attribute breakout escaped: ${html}`);
    assert.ok(html.includes('&quot;'), `double quotes escaped: ${html}`);
  });

  it('escapes quotes in non-image tooltip fields as well', () => {
    const policy = new PermissiveUrlSecurityPolicy();
    const format = createUrlPolicyTooltipFormatter(realFormatValue, (url, ctx) =>
      policy.sanitizeUrl(url, ctx),
    );

    const html = format({text: 'a"b>c'}, escapeHTML, 2, 'https://host.example/');
    assert.ok(html.includes('a&quot;b&gt;c'));
    assert.strictEqual(escapeTooltipHtml('<img "x">'), '&lt;img &quot;x&quot;&gt;');
  });

  it('re-checks relative image URLs resolved against baseURL', () => {
    const checks: string[] = [];
    const policy = new AllowlistUrlSecurityPolicy({
      media: ['cdn.example.com'],
      allowRelative: ['media'],
    });
    const format = createUrlPolicyTooltipFormatter(realFormatValue, (url, ctx) => {
      checks.push(url);
      return policy.sanitizeUrl(url, ctx);
    });

    const blockedHtml = format(
      {image: 'pixel.png', label: 'x'},
      escapeHTML,
      2,
      'https://evil.example/charts/',
    );
    assert.ok(!blockedHtml.includes('<img'), 'relative URL resolving to evil.example is dropped');
    assert.deepStrictEqual(checks, ['pixel.png', 'https://evil.example/charts/pixel.png']);

    checks.length = 0;
    const allowedHtml = format(
      {image: 'pixel.png', label: 'x'},
      escapeHTML,
      2,
      'https://cdn.example.com/charts/',
    );
    assert.ok(allowedHtml.includes('<img src="https://cdn.example.com/charts/pixel.png">'));
    assert.deepStrictEqual(checks, ['pixel.png', 'https://cdn.example.com/charts/pixel.png']);
  });

  it('does not re-check a policy-rewritten relative proxy image URL against baseURL', () => {
    const checks: string[] = [];
    const format = createUrlPolicyTooltipFormatter(realFormatValue, url => {
      checks.push(url);
      return url === 'https://cdn.example.com/a.png' ? '/api/proxy?u=a.png' : undefined;
    });

    const html = format(
      {image: 'https://cdn.example.com/a.png'},
      escapeHTML,
      2,
      'https://host.example/',
    );
    assert.ok(html.includes('<img src="https://host.example/api/proxy?u=a.png">'));
    assert.deepStrictEqual(checks, ['https://cdn.example.com/a.png']);
  });

  it('handles empty/non-string image fields and does not mutate the input object', () => {
    const policy = new AllowlistUrlSecurityPolicy({media: ['cdn.example.com']});
    const format = createUrlPolicyTooltipFormatter(realFormatValue, (url, ctx) =>
      policy.sanitizeUrl(url, ctx),
    );

    const input = {image: 'https://evil.example/x.png', value: 42};
    const html = format(input, escapeHTML, 2, 'https://host.example/');
    assert.strictEqual(input.image, 'https://evil.example/x.png', 'input not mutated');
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('42'));

    const emptyImg = format({image: '', value: 7}, escapeHTML, 2, 'https://host.example/');
    assert.ok(!emptyImg.includes('<img'));
    assert.ok(emptyImg.includes('7'));

    const imageOnlyBlocked = format(
      {image: 'https://evil.example/x.png'},
      escapeHTML,
      2,
      'https://host.example/',
    );
    assert.ok(!imageOnlyBlocked.includes('<img'));
  });
});
