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
import {afterEach, describe, it} from 'node:test';

import type {MarkdownRenderer} from '../common/markdown.js';
import {getMarkdownRenderer, setMarkdownRenderer} from './markdown_renderer.js';

describe('markdown_renderer', () => {
  afterEach(() => {
    setMarkdownRenderer(undefined);
  });

  it('starts unset, stores a registered renderer, and clears on undefined', () => {
    assert.strictEqual(getMarkdownRenderer(), undefined);

    const renderer: MarkdownRenderer = async text => `<p>${text}</p>`;
    setMarkdownRenderer(renderer);
    assert.strictEqual(getMarkdownRenderer(), renderer);

    const replacement: MarkdownRenderer = async text => `<em>${text}</em>`;
    setMarkdownRenderer(replacement);
    assert.strictEqual(getMarkdownRenderer(), replacement);

    setMarkdownRenderer(undefined);
    assert.strictEqual(getMarkdownRenderer(), undefined);
  });
});
