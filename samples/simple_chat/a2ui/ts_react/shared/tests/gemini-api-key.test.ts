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

import {loadGeminiApiKey} from '../src/index.js';

test('prefers GEMINI_API_KEY, then the VITE_ name', () => {
  expect(loadGeminiApiKey({GEMINI_API_KEY: 'a', VITE_GEMINI_API_KEY: 'b'})).toBe('a');
  expect(loadGeminiApiKey({VITE_GEMINI_API_KEY: 'b'})).toBe('b');
});

test('is empty when neither is set', () => {
  expect(loadGeminiApiKey({})).toBe('');
  expect(loadGeminiApiKey({GEMINI_API_KEY: ''})).toBe('');
  expect(loadGeminiApiKey({GEMINI_API_KEY: undefined})).toBe('');
});
