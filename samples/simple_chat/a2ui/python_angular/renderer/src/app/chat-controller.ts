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

import {ActionPayload} from '@a2ui/web_core';
import {signal} from '@angular/core';

import {ChatStatus, joinContinuation, ThinkingBoxController} from '@simple-chat/shared';

import {AnswerUi, UiEvent} from './a2ui';

export type Role = 'user' | 'model';

export class ChatMessage {
  /**
   * Grows while a model answer streams in. A model answer is Markdown with
   * A2UI blocks, and is kept as written so the model sees its own UI in the
   * history.
   */
  readonly text = signal('');

  /**
   * The text and surfaces of a model answer as the user sees them. A resumed
   * answer gets a new one, because the agent reads it again from its start.
   */
  readonly ui = signal<AnswerUi | null>(null);

  /** Whether the user paused this answer before it was finished. */
  readonly interrupted = signal(false);

  private constructor(
    readonly role: Role,
    text: string,
  ) {
    this.text.set(text);
  }

  static user(text: string): ChatMessage {
    return new ChatMessage('user', text);
  }

  static model(): ChatMessage {
    const message = new ChatMessage('model', '');
    message.ui.set(new AnswerUi());
    return message;
  }

  /** The message as the server reads it. */
  toJSON() {
    return {role: this.role, text: this.text(), interrupted: this.interrupted()};
  }
}

/**
 * An event of a streamed answer, as the agent sends it: a thought the model
 * had on the way to the answer, raw text of the answer itself, the failure of
 * the answer, or a part the agent read out of the answer.
 */
export type AnswerEvent =
  | {type: 'thought' | 'raw'; text: string}
  | {type: 'error'; message: string}
  | UiEvent;

export interface Assistant {
  /**
   * Streams the answer to `history`.
   *
   * Aborting `signal` stops the answer.
   */
  answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerEvent>;
}

/** The conversation, and the answer currently being written. */
export class ChatController {
  constructor(private readonly assistant: Assistant) {}

  /** Shows the model's thinking while the user waits for an answer. */
  readonly thinking = new ThinkingBoxController();

  readonly messages = signal<readonly ChatMessage[]>([]);

  readonly status = signal<ChatStatus>('idle');

  /** Why the last answer stopped, if it failed. */
  readonly error = signal<string | null>(null);

  /** The answer being written, or the paused one. */
  readonly currentAnswer = signal<ChatMessage | null>(null);

  /** Stops the answer being written. */
  private answer: AbortController | null = null;

  /**
   * Adds a user message, and starts an answer that takes it into account.
   *
   * While an answer is streaming, the message waits for that answer to
   * finish. While paused, it starts a new answer straight away.
   */
  send(text: string) {
    this.messages.update(messages => [...messages, ChatMessage.user(text)]);
    if (this.status() !== 'streaming') this.startAnswer();
  }

  // The buttons that call these go away only at the next render, so a late or
  // repeated click can arrive in another state, and is ignored.

  pause() {
    if (this.status() !== 'streaming') return;
    this.interrupt();
  }

  /**
   * Continues the paused answer in the same message, or writes a new one
   * when the user added context after it.
   */
  resume() {
    if (this.status() !== 'paused') return;
    this.startAnswer();
  }

  /** Gives up on the paused answer, keeping what was written of it. */
  cancel() {
    if (this.status() !== 'paused') return;
    const answer = this.currentAnswer();
    if (answer && !answer.text()) this.drop(answer);
    this.currentAnswer.set(null);
    this.status.set('idle');
    this.error.set(null);
    this.thinking.isPaused.set(false);
    this.thinking.isVisible.set(false);
  }

  private last(): ChatMessage {
    return this.messages().at(-1)!;
  }

  private startAnswer() {
    // An answer paused before any text has nothing to keep once the user adds
    // context after it; the new answer takes its place.
    const paused = this.currentAnswer();
    if (paused && !paused.text() && paused !== this.last()) this.drop(paused);

    // The assistant sees the conversation as it is now: the last message is
    // either the user's, or the partial answer to continue.
    const history = [...this.messages()];
    let answer = this.last();
    if (answer.role !== 'model') {
      answer = ChatMessage.model();
      this.messages.update(messages => [...messages, answer]);
    }
    this.currentAnswer.set(answer);

    this.status.set('streaming');
    this.error.set(null);
    this.thinking.clear();
    this.thinking.isPaused.set(false);
    this.thinking.isVisible.set(true);

    const control = new AbortController();
    this.answer = control;
    void this.stream(answer, history, control);
  }

  /** Reads the answer to `history` into `answer`, until it ends or `control` stops it. */
  private async stream(answer: ChatMessage, history: ChatMessage[], control: AbortController) {
    // Set when this stream continues a paused answer, until its first text.
    const isContinuation = answer.text() !== '';
    let joinNext = isContinuation;
    // The agent reads a resumed answer again from its start. The parts already
    // on screen stay there until the replay begins, so that a resume that
    // fails, or is paused before the agent answers, does not clear them.
    let resetUi = isContinuation;

    try {
      for await (const event of this.assistant.answer(history, control.signal)) {
        if (control.signal.aborted) return;
        switch (event.type) {
          case 'thought':
            this.thinking.addChunk(event.text);
            break;
          case 'raw':
            this.thinking.isVisible.set(false);
            answer.text.update(text =>
              joinNext ? joinContinuation(text, event.text) : text + event.text,
            );
            joinNext = false;
            break;
          case 'error':
            throw new Error(event.message);
          default:
            if (resetUi) {
              answer.ui.set(new AnswerUi());
              resetUi = false;
            }
            answer.ui()?.add(event);
        }
      }
    } catch (error) {
      // A paused answer ends with an abort, which is not a failure.
      if (control.signal.aborted) return;
      // Failing works like pausing, so resuming is how to try again.
      this.interrupt();
      this.error.set(error instanceof Error ? error.message : String(error));
      return;
    }
    // A pause or dispose() that came as the stream ended.
    if (control.signal.aborted) return;

    answer.interrupted.set(false);
    this.answer = null;
    this.currentAnswer.set(null);
    this.thinking.isVisible.set(false);
    // Context the user sent while this answer was streaming gets an answer of
    // its own.
    if (this.last().role === 'user') {
      this.startAnswer();
    } else {
      this.status.set('idle');
    }
  }

  /**
   * Sends what the user did on an answer's UI as their next message: the
   * message the model gave the action, or else its name and context.
   */
  onAction(action: ActionPayload) {
    this.send(
      action.userMessage ||
        (Object.keys(action.context).length === 0
          ? action.name
          : `${action.name}: ${JSON.stringify(action.context)}`),
    );
  }

  /** Removes an answer nothing was written to. */
  private drop(answer: ChatMessage) {
    this.messages.update(messages => messages.filter(m => m !== answer));
  }

  /** Stops the answer and keeps what has been written of it. */
  private interrupt() {
    this.answer?.abort();
    this.answer = null;
    this.status.set('paused');
    // A thinking box still on screen stays there, with its dots stopped.
    this.thinking.isPaused.set(true);
    this.currentAnswer()!.interrupted.set(true);
  }

  dispose() {
    this.answer?.abort();
  }
}
