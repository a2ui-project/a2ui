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

import {readSse} from './sse';

function responseOf(...chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

describe('readSse', () => {
  it('yields the data of each event, however the chunks split them', async () => {
    const response = responseOf(
      'data: {"type": "thought", "text": "Let me see"}\n\ndata: {"type": "te',
      'xt", "text": "Hel"}\n\n',
      'data: {"type": "text", "text": "lo"}\n\n',
    );

    const events = [];
    for await (const event of readSse(response)) events.push(event);

    expect(events).toEqual([
      {type: 'thought', text: 'Let me see'},
      {type: 'text', text: 'Hel'},
      {type: 'text', text: 'lo'},
    ]);
  });

  it('reads events that end with CRLF, and a last one with no blank line', async () => {
    const response = responseOf('data: {"n": 1}\r\n\r\ndata: {"n": 2}');

    const events = [];
    for await (const event of readSse(response)) events.push(event);

    expect(events).toEqual([{n: 1}, {n: 2}]);
  });

  it('cancels and releases the response when the reader stops early', async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"n": 1}\n\n'));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );

    for await (const _ of readSse(response)) break;

    expect(cancelled).toBeTrue();
    expect(response.body!.locked).toBeFalse();
  });
});
