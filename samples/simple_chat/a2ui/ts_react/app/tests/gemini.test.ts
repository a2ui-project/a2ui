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

import {afterEach, expect, test, vi} from 'vitest';

import {ChatMessage} from '../src/chat-controller.js';
import {type Content, GeminiAssistant} from '../src/gemini.js';

const roles = (contents: Content[]) => contents.map(c => c.role);
const textsOf = (content: Content) => content.parts.map(p => p.text);

function model(text: string, interrupted = false): ChatMessage {
  const message = ChatMessage.model();
  message.text = text;
  message.interrupted = interrupted;
  return message;
}

test('alternates user and model turns', () => {
  const contents = GeminiAssistant.contentsOf([
    ChatMessage.user('hi'),
    model('Hello'),
    ChatMessage.user('a dishwasher'),
  ]);

  expect(roles(contents)).toEqual(['user', 'model', 'user']);
});

test('asks to continue an answer paused with nothing added', () => {
  const contents = GeminiAssistant.contentsOf([ChatMessage.user('hi'), model('Hel', true)]);

  expect(roles(contents)).toEqual(['user', 'model', 'user']);
  expect(textsOf(contents.at(-1)!)).toHaveLength(1);
  expect(textsOf(contents.at(-1)!)[0]).toContain('Continue');
});

test('merges added context into one turn after a note', () => {
  const contents = GeminiAssistant.contentsOf([
    ChatMessage.user('hi'),
    model('Hel', true),
    ChatMessage.user('45 cm'),
    ChatMessage.user('two people'),
  ]);

  expect(roles(contents)).toEqual(['user', 'model', 'user']);
  const added = textsOf(contents.at(-1)!);
  expect(added).toHaveLength(3);
  expect(added[0]).toContain('stopped');
  expect(added.slice(1)).toEqual(['45 cm', 'two people']);
});

afterEach(() => vi.restoreAllMocks());

/** A streamed Gemini response of `parts`, as server-sent events. */
function sseResponse(...parts: {text: string; thought?: boolean}[]): Response {
  const body = parts
    .map(part => `data: ${JSON.stringify({candidates: [{content: {parts: [part]}}]})}\n\n`)
    .join('');
  return new Response(body, {status: 200});
}

test('reads thoughts and text from the stream, with thinking on', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(sseResponse({text: 'Let me see', thought: true}, {text: 'Hello'}));
  const assistant = new GeminiAssistant('key', 'Be brief.');

  const chunks = [];
  for await (const chunk of assistant.answer(
    [ChatMessage.user('hi')],
    new AbortController().signal,
  )) {
    chunks.push(chunk);
  }

  expect(chunks).toEqual([
    {text: 'Let me see', isThought: true},
    {text: 'Hello', isThought: false},
  ]);
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toContain('gemini-flash-latest:streamGenerateContent?alt=sse');
  expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe('key');
  const body = JSON.parse(init!.body as string);
  expect(body.systemInstruction.parts[0].text).toBe('Be brief.');
  expect(body.generationConfig.thinkingConfig.includeThoughts).toBe(true);
  expect(body.contents).toEqual([{role: 'user', parts: [{text: 'hi'}]}]);
});

test('fails with the status when Gemini does not answer', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', {status: 503}));
  const assistant = new GeminiAssistant('key', '');

  const read = async () => {
    for await (const _ of assistant.answer([], new AbortController().signal)) {
      // Nothing to read.
    }
  };

  await expect(read()).rejects.toThrow('Gemini returned 503.');
});

/** A streamed Gemini response of `events`, each a raw `data:` payload. */
function rawSseResponse(...events: string[]): Response {
  return new Response(events.map(event => `data: ${event}\n\n`).join(''), {status: 200});
}

async function answerOf(response: Response) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  const chunks = [];
  for await (const chunk of new GeminiAssistant('key', '').answer(
    [ChatMessage.user('hi')],
    new AbortController().signal,
  )) {
    chunks.push(chunk);
  }
  return chunks;
}

const textPart = (text: string) => JSON.stringify({candidates: [{content: {parts: [{text}]}}]});

test('skips empty events and the end marker', async () => {
  const chunks = await answerOf(rawSseResponse(textPart('Hel'), '', textPart('lo'), '[DONE]'));

  expect(chunks.map(c => c.text)).toEqual(['Hel', 'lo']);
});

test('fails on an error in the stream', async () => {
  const response = rawSseResponse(
    textPart('Hel'),
    JSON.stringify({error: {message: 'Quota exceeded'}}),
  );

  await expect(answerOf(response)).rejects.toThrow('Gemini failed: Quota exceeded');
});

test('fails on a blocked prompt', async () => {
  const response = rawSseResponse(JSON.stringify({promptFeedback: {blockReason: 'SAFETY'}}));

  await expect(answerOf(response)).rejects.toThrow('Gemini blocked the prompt: SAFETY.');
});

test('reads a last event that has no line break after it', async () => {
  const chunks = await answerOf(new Response(`data: ${textPart('Hello')}`, {status: 200}));

  expect(chunks.map(c => c.text)).toEqual(['Hello']);
});
