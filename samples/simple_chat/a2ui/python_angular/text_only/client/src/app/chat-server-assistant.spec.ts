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

import {ChatMessage} from './chat-controller';
import {ChatServerAssistant} from './chat-server-assistant';

describe('ChatServerAssistant', () => {
  const assistant = new ChatServerAssistant('/chat');

  async function read(events: AsyncIterable<unknown>): Promise<unknown[]> {
    const read: unknown[] = [];
    for await (const event of events) read.push(event);
    return read;
  }

  it('tells whether the server has a key', async () => {
    spyOn(window, 'fetch').and.resolveTo(Response.json({ready: true}));

    expect(await assistant.isReady()).toBeTrue();
    expect(window.fetch).toHaveBeenCalledWith('/chat');
  });

  it('reports a server that does not answer the readiness check', async () => {
    spyOn(window, 'fetch').and.resolveTo(new Response('', {status: 502}));

    await expectAsync(assistant.isReady()).toBeRejectedWithError('The chat server returned 502.');
  });

  it('posts the conversation and streams the events of the answer', async () => {
    const fetch = spyOn(window, 'fetch').and.resolveTo(
      new Response(
        'data: {"type": "thought", "text": "Let me see"}\n\n' +
          'data: {"type": "text", "text": "Hello"}\n\n',
        {headers: {'Content-Type': 'text/event-stream'}},
      ),
    );
    const signal = new AbortController().signal;

    const events = await read(assistant.answer([ChatMessage.user('hi')], signal));

    expect(events).toEqual([
      {type: 'thought', text: 'Let me see'},
      {type: 'text', text: 'Hello'},
    ]);
    const [url, init] = fetch.calls.mostRecent().args;
    expect(url).toBe('/chat');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual({
      history: [{role: 'user', text: 'hi', interrupted: false}],
    });
    expect(init?.signal).toBe(signal);
  });

  it('fails with the status when the server refuses the answer', async () => {
    spyOn(window, 'fetch').and.resolveTo(
      Response.json({error: 'GEMINI_API_KEY is not set.'}, {status: 503}),
    );

    await expectAsync(
      read(assistant.answer([ChatMessage.user('hi')], new AbortController().signal)),
    ).toBeRejectedWithError('The chat server returned 503.');
  });
});
