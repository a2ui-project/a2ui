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

import {render, screen, waitFor} from '@testing-library/react';
import {expect, test} from 'vitest';

import {MessageBubble} from '../src/index.js';

test('shows the text of a user message as typed', () => {
  render(<MessageBubble text="I **rent**" isUser />);

  expect(screen.getByText('I **rent**')).toBeInTheDocument();
});

test('renders a model message as Markdown', async () => {
  const {container} = render(<MessageBubble text="Pick the **Slim**." isUser={false} />);

  await waitFor(() => expect(container.querySelector('strong')).toHaveTextContent('Slim'));
  expect(container.textContent?.trim()).toBe('Pick the Slim.');
});

test('marks an interrupted answer as paused or stopped', () => {
  const {rerender} = render(<MessageBubble text="Partial" isUser={false} interrupted isPaused />);
  expect(screen.getByText('Paused')).toBeInTheDocument();

  rerender(<MessageBubble text="Partial" isUser={false} interrupted />);
  expect(screen.getByText('Stopped')).toBeInTheDocument();
});

test('renders an image with its alt text', async () => {
  const {container} = render(
    <MessageBubble text="![Just Shining Eco](https://example.com/eco.png)" isUser={false} />,
  );

  await waitFor(() => expect(container.querySelector('img')).not.toBeNull());
  expect(container.querySelector('img')).toHaveAttribute('alt', 'Just Shining Eco');
});
