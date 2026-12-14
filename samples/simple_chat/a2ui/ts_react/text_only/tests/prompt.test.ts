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

import {expect, test} from 'vitest';

import {loadSystemPrompt} from '../src/prompt.js';

test('starts with how to converse, then the domain, then the products', () => {
  const documents = loadSystemPrompt().split('\n\n---\n\n');

  expect(documents[0]).toContain('# Chat assistant in general');
  expect(documents[1]).toContain('Just Shining');
  // Six landing pages and six product cards, without the folder READMEs.
  expect(documents).toHaveLength(2 + 6 + 6);
  expect(documents.join('\n')).not.toContain('# Landing pages');
});
