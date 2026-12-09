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
