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

import {act, fireEvent, render, screen} from '@testing-library/react';
import {beforeEach, expect, test} from 'vitest';

import {ChatA2ui} from '../src/a2ui.js';
import {ChatPage, FIRST_PROMPT} from '../src/chat-page.js';
import {FakeAssistant, settle} from './fake-assistant.js';

let assistant: FakeAssistant;

/** Built once: the catalog and the prompt do not change between tests. */
const a2ui = new ChatA2ui();

beforeEach(() => {
  assistant = new FakeAssistant();
});

const button = (name: string) => screen.getByRole('button', {name});
const noButton = (name: string) => screen.queryByRole('button', {name});
const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const ellipsis = () => screen.queryAllByRole('img', {name: 'Thinking'});

/** Writes `text` into the answer and lets the page show it. */
const write = (text: string) => act(() => (assistant.write(text), settle()));
const think = (text: string) => act(() => (assistant.think(text), settle()));
const finish = () => act(() => assistant.finish());

function renderPage() {
  render(<ChatPage assistant={assistant} a2ui={a2ui} />);
}

async function renderAnswerAndPause() {
  renderPage();
  fireEvent.click(button('Send'));
  await write('Partial');
  fireEvent.click(button('Pause'));
}

test('starts with the first prompt ready to send', () => {
  renderPage();

  expect(field().value).toBe(FIRST_PROMPT);
  expect(button('Send')).toBeEnabled();
});

test('renders the answer as Markdown', async () => {
  renderPage();
  fireEvent.click(button('Send'));

  await write('Pick the **Slim**.');

  const strong = await screen.findByText('Slim', {selector: 'strong'});
  expect(strong.parentElement?.textContent).toBe('Pick the Slim.');
});

test('dots stay under the answer while it streams', async () => {
  renderPage();
  fireEvent.click(button('Send'));

  await write('Partial');
  expect(ellipsis()).toHaveLength(1);

  await finish();
  expect(ellipsis()).toHaveLength(0);
});

test('context can be sent while the answer streams', async () => {
  renderPage();
  fireEvent.click(button('Send'));
  await write('Partial');

  expect(button('Pause')).toBeInTheDocument();
  expect(button('Send')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Add context, or pause')).toBeInTheDocument();

  fireEvent.change(field(), {target: {value: 'I rent'}});
  fireEvent.click(button('Send'));
  // The message was sent.
  expect(field().value).toBe('');
  expect(screen.getByText('I rent')).toBeInTheDocument();
  expect(assistant.requests).toHaveLength(1);

  await finish();
  expect(assistant.requests).toHaveLength(2);
});

test('paused shows resume and cancel, and explains them', async () => {
  await renderAnswerAndPause();

  expect(screen.getByText('Paused')).toBeInTheDocument();
  expect(button('Resume')).toBeInTheDocument();
  expect(button('Cancel')).toBeInTheDocument();
  expect(noButton('Pause')).toBeNull();
  expect(
    screen.getByPlaceholderText('Add context and resume, just resume, or cancel'),
  ).toBeInTheDocument();
});

test('typing while paused turns resume into send and resume', async () => {
  await renderAnswerAndPause();

  fireEvent.change(field(), {target: {value: 'I rent'}});
  expect(button('Send and resume')).toBeInTheDocument();
  expect(noButton('Resume')).toBeNull();

  fireEvent.change(field(), {target: {value: '  '}});
  expect(button('Resume')).toBeInTheDocument();
});

test('send is disabled for whitespace only', () => {
  renderPage();
  expect(button('Send')).toBeEnabled();

  fireEvent.change(field(), {target: {value: '   '}});
  expect(button('Send')).toBeDisabled();
});

test('pausing while thinking keeps the thinking box, without dots', async () => {
  renderPage();
  fireEvent.click(button('Send'));
  await think('Weighing the options');

  fireEvent.click(button('Pause'));

  expect(document.querySelector('.thinking-box')).not.toBeNull();
  await screen.findByText('Weighing the options');
  expect(ellipsis()).toHaveLength(0);
});

test('sending context while paused resumes', async () => {
  await renderAnswerAndPause();

  fireEvent.change(field(), {target: {value: 'I rent'}});
  fireEvent.click(button('Send and resume'));

  expect(screen.getByText('I rent')).toBeInTheDocument();
  expect(assistant.requests).toHaveLength(2);
  expect(assistant.requests.at(-1)!.at(-1)!.text).toBe('I rent');
  expect(button('Pause')).toBeInTheDocument();
});

test('resume with the field empty continues the answer', async () => {
  await renderAnswerAndPause();

  fireEvent.click(button('Resume'));

  expect(assistant.requests).toHaveLength(2);
  expect(assistant.requests.at(-1)!.at(-1)!.text).toBe('Partial');
  expect(button('Pause')).toBeInTheDocument();
  // The answer is being written again, so it is not marked.
  expect(screen.queryByText('Paused')).toBeNull();
  expect(screen.queryByText('Stopped')).toBeNull();
});

test('cancel stops the answer for good', async () => {
  await renderAnswerAndPause();

  fireEvent.click(button('Cancel'));

  expect(screen.getByText('Stopped')).toBeInTheDocument();
  expect(noButton('Cancel')).toBeNull();
  expect(screen.getByPlaceholderText('Message')).toBeInTheDocument();
  expect(assistant.requests).toHaveLength(1);
});

test('shows the error of a failed answer', async () => {
  renderPage();
  fireEvent.click(button('Send'));

  await act(() => (assistant.fail(new Error('Gemini returned 503.')), settle()));

  expect(screen.getByText(/Could not get an answer: Gemini returned 503\./)).toBeInTheDocument();
  expect(button('Resume')).toBeInTheDocument();
});
