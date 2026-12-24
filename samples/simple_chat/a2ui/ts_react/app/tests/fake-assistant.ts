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

import type {AnswerChunk, Assistant, ChatMessage} from '../src/chat-controller.js';

type Event = {chunk: AnswerChunk} | {error: unknown} | {done: true};

/** An assistant whose answers the test writes chunk by chunk. */
export class FakeAssistant implements Assistant {
  /** The history passed with each request, oldest request first. */
  readonly requests: (readonly ChatMessage[])[] = [];

  /** Whether the current answer has been cancelled, such as by a pause. */
  cancelled = false;

  private queue: Event[] = [];
  private wake: (() => void) | undefined;

  answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerChunk> {
    this.requests.push(history);
    this.cancelled = false;
    const queue: Event[] = (this.queue = []);
    signal.addEventListener('abort', () => {
      this.cancelled = true;
      // As a fetch does: the read that waits for the answer fails.
      queue.push({error: new DOMException('The answer was paused.', 'AbortError')});
      this.wake?.();
    });
    return this.read(queue);
  }

  think(text: string): void {
    this.push({chunk: {text, isThought: true}});
  }

  write(text: string): void {
    this.push({chunk: {text, isThought: false}});
  }

  fail(error: unknown): void {
    this.push({error});
  }

  /** Ends the answer. Resolves once the controller has read everything. */
  async finish(): Promise<void> {
    this.push({done: true});
    await settle();
  }

  private push(event: Event): void {
    this.queue.push(event);
    this.wake?.();
  }

  private async *read(queue: Event[]): AsyncIterable<AnswerChunk> {
    for (;;) {
      // A wake can be meant for another answer's queue.
      while (queue.length === 0) {
        await new Promise<void>(resolve => {
          this.wake = resolve;
        });
        this.wake = undefined;
      }
      const event = queue.shift()!;
      if ('done' in event) return;
      if ('error' in event) throw event.error;
      yield event.chunk;
    }
  }
}

/** Lets the controller read what the assistant has written. */
export function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve));
}
