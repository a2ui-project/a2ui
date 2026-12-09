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

import {fireEvent, render, screen} from '@testing-library/react';
import {beforeEach, expect, test} from 'vitest';

import {ChatInputPane, type ChatStatus} from '../src/index.js';

let calls: string[];

beforeEach(() => {
  calls = [];
});

function renderPane(status: ChatStatus, initialText = '') {
  return render(
    <ChatInputPane
      status={status}
      initialText={initialText}
      onSend={text => calls.push(`send ${text}`)}
      onPause={() => calls.push('pause')}
      onResume={() => calls.push('resume')}
      onCancel={() => calls.push('cancel')}
    />,
  );
}

const button = (name: string) => screen.getByRole('button', {name});
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;

test('sends the trimmed text and clears the field', () => {
  renderPane('idle', ' Hi ');

  fireEvent.click(button('Send'));

  expect(calls).toEqual(['send Hi']);
  expect(field().value).toBe('');
});

test('send is disabled for whitespace only', () => {
  renderPane('idle', '   ');

  expect(button('Send')).toBeDisabled();
});

test('streaming offers pause next to send', () => {
  renderPane('streaming');

  expect(screen.getByPlaceholderText('Add context, or pause')).toBeInTheDocument();
  fireEvent.click(button('Pause'));
  expect(calls).toEqual(['pause']);
  expect(button('Send')).toBeInTheDocument();
});

test('paused offers resume and cancel', () => {
  renderPane('paused');

  fireEvent.click(button('Resume'));
  fireEvent.click(button('Cancel'));
  expect(calls).toEqual(['resume', 'cancel']);
  expect(screen.queryByRole('button', {name: 'Pause'})).toBeNull();
});

test('typing while paused turns resume into send and resume', () => {
  renderPane('paused');

  fireEvent.change(field(), {target: {value: 'I rent'}});
  expect(screen.queryByRole('button', {name: 'Resume'})).toBeNull();

  fireEvent.click(button('Send and resume'));
  expect(calls).toEqual(['send I rent']);
});

test('enter with an empty field resumes while paused', () => {
  renderPane('paused');

  fireEvent.keyDown(field(), {key: 'Enter'});

  expect(calls).toEqual(['resume']);
});

test('enter sends, shift-enter does not', () => {
  renderPane('idle', 'Hi');

  fireEvent.keyDown(field(), {key: 'Enter', shiftKey: true});
  expect(calls).toEqual([]);

  fireEvent.keyDown(field(), {key: 'Enter'});
  expect(calls).toEqual(['send Hi']);
});
