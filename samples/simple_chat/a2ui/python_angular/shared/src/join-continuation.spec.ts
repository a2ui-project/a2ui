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

import {joinContinuation} from './join-continuation';

describe('joinContinuation', () => {
  it('adds the space a resumed turn leaves out', () => {
    expect(joinContinuation('dedicated', 'water')).toBe('dedicated water');
    expect(joinContinuation('question:', 'where')).toBe('question: where');
    expect(joinContinuation('Ну', 'да')).toBe('Ну да');
  });

  it('keeps the space a resumed turn brings', () => {
    expect(joinContinuation('dedicated', ' water')).toBe('dedicated water');
    expect(joinContinuation('dedicated', '\n\nwater')).toBe('dedicated\n\nwater');
  });

  it('adds no space before punctuation or after a space', () => {
    expect(joinContinuation('dedicated', ', water')).toBe('dedicated, water');
    expect(joinContinuation('dedicated ', 'water')).toBe('dedicated water');
    expect(joinContinuation('(', 'like')).toBe('(like');
    expect(joinContinuation('**', 'Slim**')).toBe('**Slim**');
  });
});
