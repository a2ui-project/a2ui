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

import {readSse} from '@simple-chat/shared';

import {AnswerEvent, Assistant, ChatMessage} from './chat-controller';

/**
 * Streams answers from the chat server, which calls Gemini.
 *
 * The server keeps no state: every request carries the whole conversation,
 * and the dev server proxies `/chat` to it.
 */
export class ChatServerAssistant implements Assistant {
  constructor(private readonly url = '/chat') {}

  /** Whether the server is running and has a Gemini API key. */
  async isReady(): Promise<boolean> {
    const response = await fetch(this.url);
    if (!response.ok) throw new Error(`The chat server returned ${response.status}.`);
    return ((await response.json()) as {ready: boolean}).ready;
  }

  async *answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerEvent> {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({history}),
      signal,
    });
    if (!response.ok) throw new Error(`The chat server returned ${response.status}.`);
    for await (const event of readSse(response)) yield event as AnswerEvent;
  }
}
