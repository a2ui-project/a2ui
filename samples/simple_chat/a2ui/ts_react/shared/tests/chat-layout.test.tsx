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

import {fireEvent, render} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';

import {ChatLayout} from '../src/index.js';

afterEach(() => vi.restoreAllMocks());

test('shows the messages oldest first, above the input', () => {
  const {container} = render(
    <ChatLayout messages={[<p key="1">first</p>, <p key="2">second</p>]} input={<p>input</p>} />,
  );

  const texts = [...container.querySelectorAll('p')].map(p => p.textContent);
  expect(texts).toEqual(['first', 'second', 'input']);
});

test('caps the width of the column', () => {
  const {container} = render(<ChatLayout messages={[]} input={null} />);

  expect(container.firstElementChild).toHaveStyle({maxWidth: '800px'});
});

test('opens a link in a new tab', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(window);
  const {getByText} = render(
    <ChatLayout
      messages={
        <p>
          <a href="https://example.com/eco">Eco</a>
        </p>
      }
      input={null}
    />,
  );

  fireEvent.click(getByText('Eco'));

  expect(open).toHaveBeenCalledOnce();
  expect(String(open.mock.calls[0][0])).toBe('https://example.com/eco');
  expect(open.mock.calls[0][1]).toBe('_blank');
});
