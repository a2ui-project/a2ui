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
import {execFileSync} from 'node:child_process';
import {afterEach, describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

import type {MarkdownRenderer} from '../common/markdown.js';
import {
  getMarkdownRenderer as getDirectiveMarkdownRenderer,
  setMarkdownRenderer as setDirectiveMarkdownRenderer,
} from './basic_catalog/directives/directives.js';
import {
  getMarkdownRenderer as getHostMarkdownRenderer,
  setMarkdownRenderer as setHostMarkdownRenderer,
} from './host.js';
import {
  getMarkdownRenderer as getUniversalMarkdownRenderer,
  setMarkdownRenderer as setUniversalMarkdownRenderer,
} from './index.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

describe('@a2ui/web_core/universal/host', () => {
  afterEach(() => {
    setHostMarkdownRenderer(undefined);
  });

  it('loads without evaluating Lit in a fresh Node process', () => {
    const probe = `
      import module from 'node:module';
      const litRe = /^(?:lit|lit-html|lit-element|@lit)(?:\\/|$)/;
      const litSpecifiers = [];
      if (typeof module.registerHooks === 'function') {
        module.registerHooks({
          resolve(spec, context, nextResolve) {
            if (litRe.test(spec)) {
              litSpecifiers.push(spec);
            }
            return nextResolve(spec, context);
          },
        });
      }
      const mod = await import('@a2ui/web_core/universal/host');
      console.log(JSON.stringify({
        exports: Object.keys(mod).sort(),
        litSpecifiers: [...new Set(litSpecifiers)].sort(),
        litHtmlVersions: globalThis.litHtmlVersions ?? null,
        litElementVersions: globalThis.litElementVersions ?? null,
        reactiveElementVersions: globalThis.reactiveElementVersions ?? null,
      }));
    `;

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: PACKAGE_ROOT,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'inherit'],
      timeout: 30_000,
    });

    const lastLine = stdout.trim().split('\n').at(-1) ?? '';
    const result = JSON.parse(lastLine) as {
      exports: string[];
      litSpecifiers: string[];
      litHtmlVersions: unknown;
      litElementVersions: unknown;
      reactiveElementVersions: unknown;
    };

    assert.deepStrictEqual(result.litSpecifiers, []);
    assert.strictEqual(result.litHtmlVersions, null);
    assert.strictEqual(result.litElementVersions, null);
    assert.strictEqual(result.reactiveElementVersions, null);
    assert.deepStrictEqual(result.exports, [
      'A2UI_ELEMENT_CONNECTED_EVENT',
      'bindHostAccessibility',
      'createAccessibilityTargets',
      'dispatchA2uiElementConnected',
      'getMarkdownRenderer',
      'isWebComponentImplementation',
      'notifyFallbacksChanged',
      'onFallbacksChanged',
      'registerFallbackRenderer',
      'registerUniversalElement',
      'renderFallback',
      'renderFallbackInto',
      'setMarkdownRenderer',
    ]);
  });

  it('shares Markdown renderer registry identity with universal and directive exports', () => {
    assert.strictEqual(setHostMarkdownRenderer, setUniversalMarkdownRenderer);
    assert.strictEqual(getHostMarkdownRenderer, getUniversalMarkdownRenderer);
    assert.strictEqual(setHostMarkdownRenderer, setDirectiveMarkdownRenderer);
    assert.strictEqual(getHostMarkdownRenderer, getDirectiveMarkdownRenderer);

    const renderer: MarkdownRenderer = async text => `<strong>${text}</strong>`;
    setHostMarkdownRenderer(renderer);
    assert.strictEqual(getUniversalMarkdownRenderer(), renderer);
    assert.strictEqual(getDirectiveMarkdownRenderer(), renderer);
  });
});
