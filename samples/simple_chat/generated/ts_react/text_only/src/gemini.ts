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

import type {AnswerChunk, Assistant, ChatMessage, Role} from './chat-controller.js';

/** Hidden turns that tell the model about a pause. */
const NOTE = {
  resume:
    '(The answer above was paused by the user and is now resumed. ' +
    'Continue it exactly where it stopped, without repeating anything.)',
  interrupted: '(The user stopped the answer above before it was finished.)',
};

/** One part of a Gemini content: text, which may be a thought. */
interface Part {
  text: string;
  thought?: boolean;
}

/** One turn of the conversation, in Gemini's format. */
export interface Content {
  role: 'user' | 'model';
  parts: Part[];
}

/** Streams answers from the Gemini API, called directly from the app. */
export class GeminiAssistant implements Assistant {
  constructor(
    private readonly apiKey: string,
    private readonly systemPrompt: string,
  ) {}

  static readonly model = 'gemini-flash-latest';

  private static readonly endpoint =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    `${GeminiAssistant.model}:streamGenerateContent?alt=sse`;

  async *answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerChunk> {
    const response = await fetch(GeminiAssistant.endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey},
      body: JSON.stringify({
        systemInstruction: {parts: [{text: this.systemPrompt}]},
        contents: GeminiAssistant.contentsOf(history),
        generationConfig: {thinkingConfig: {includeThoughts: true}},
      }),
      // Aborting the signal aborts this answer only.
      signal,
    });
    if (!response.ok || response.body === null) {
      throw new Error(`Gemini returned ${response.status}.`);
    }

    // Server-sent events: each 'data:' line holds one JSON response.
    for await (const line of lines(response.body)) {
      if (!line.startsWith('data:')) continue;
      const json = JSON.parse(line.slice(5)) as Record<string, unknown>;
      for (const part of partsOf(json)) {
        if (!part.text) continue;
        yield {text: part.text, isThought: part.thought === true};
      }
    }
  }

  /**
   * The conversation in Gemini's format, with notes about paused answers.
   *
   * Gemini expects the roles to alternate, so consecutive turns of one role,
   * such as context added during a pause, are merged into one.
   */
  static contentsOf(history: readonly ChatMessage[]): Content[] {
    const turns: [Role, string][] = [];
    for (const message of history) {
      if (message.text.length === 0) continue;
      turns.push([message.role, message.text]);
      if (message.interrupted) {
        const isLast = message === history.at(-1);
        turns.push(['user', isLast ? NOTE.resume : NOTE.interrupted]);
      }
    }

    const contents: Content[] = [];
    let previous: Role | undefined;
    for (const [role, text] of turns) {
      if (role === previous) {
        contents.at(-1)!.parts.push({text});
      } else {
        contents.push({role, parts: [{text}]});
      }
      previous = role;
    }
    return contents;
  }
}

/** The parts of the first candidate of a streamed response. */
function partsOf(json: Record<string, unknown>): Part[] {
  const candidates = json.candidates as {content?: {parts?: Part[]}}[] | undefined;
  return candidates?.[0]?.content?.parts ?? [];
}

/** The lines of a UTF-8 stream, without their line breaks. */
async function* lines(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      yield buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
    }
  }
  if (buffer.length > 0) yield buffer;
}
