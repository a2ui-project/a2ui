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

/**
 * Reads the Server-Sent Events of `response`, one parsed JSON `data` payload
 * at a time. Ends when the response ends, or throws when it was aborted.
 *
 * A reader that stops early, as on an error event, cancels the response
 * rather than leaving it open and locked.
 */
export async function* readSse(response: Response): AsyncGenerator<unknown> {
  if (!response.body) throw new Error('The response has no body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  try {
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      buffer += done ? decoder.decode() : decoder.decode(chunk.value, {stream: true});
      // An event ends with a blank line; the last piece may still be
      // unfinished, unless the response has ended.
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : (events.pop() ?? '');
      for (const event of events) yield* payloadsOf(event);
    }
  } finally {
    // Not awaited: the cancel takes effect at once, and the lock can go.
    if (!done) reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** The parsed JSON `data` payloads of one event. */
function* payloadsOf(event: string): Generator<unknown> {
  for (const line of event.split(/\r?\n/)) {
    const payload = line.startsWith('data:') ? line.slice(5).trim() : '';
    if (payload) yield JSON.parse(payload);
  }
}
