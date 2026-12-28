/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {renderMarkdown} from '@a2ui/markdown-it';
import {getMarkdownRenderer, setMarkdownRenderer} from '@a2ui/web_core/universal/host';
import {afterEach, describe, expect, it} from 'vitest';

import {registerShellMarkdownRenderer} from '../../src/shell-common.js';

describe('shell-common', () => {
  afterEach(() => {
    setMarkdownRenderer(undefined);
  });

  it('registers @a2ui/markdown-it on the universal markdown host', () => {
    expect(getMarkdownRenderer()).toBeUndefined();
    registerShellMarkdownRenderer();
    expect(getMarkdownRenderer()).toBe(renderMarkdown);
  });

  it('declares an inline data-URI favicon in both shell HTML entrypoints', () => {
    for (const file of ['../../lit.html', '../../react.html']) {
      const html = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(html).toContain('<link rel="icon" href="data:," />');
    }
  });
});
