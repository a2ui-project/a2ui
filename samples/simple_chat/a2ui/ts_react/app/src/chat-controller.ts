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

import {
  type ChatStatus,
  joinContinuation,
  Listenable,
  ThinkingBoxController,
} from '@a2ui/simple-chat-react-shared';
import type {ActionPayload} from '@a2ui/web_core';

import type {AnswerUi, ChatA2ui} from './a2ui.js';

export type {ChatStatus};

export type Role = 'user' | 'model';

export class ChatMessage {
  static user(text: string): ChatMessage {
    return new ChatMessage('user', text);
  }

  static model(ui?: AnswerUi): ChatMessage {
    return new ChatMessage('model', '', ui);
  }

  private constructor(
    readonly role: Role,
    /**
     * Grows while a model answer streams in. A model answer is Markdown with
     * A2UI blocks, and is kept as written so the model sees its own UI in the
     * history.
     */
    public text: string,
    /** The text and surfaces of a model answer as the user sees them. */
    readonly ui?: AnswerUi,
  ) {}

  /** Whether the user paused this answer before it was finished. */
  interrupted = false;
}

/**
 * A piece of a streamed answer: either text of the answer itself, or a
 * thought the model had on the way to it.
 */
export interface AnswerChunk {
  text: string;
  isThought: boolean;
}

export interface Assistant {
  /**
   * Streams the answer to `history`.
   *
   * Aborting `signal` stops the answer.
   */
  answer(history: readonly ChatMessage[], signal: AbortSignal): AsyncIterable<AnswerChunk>;
}

/** The conversation, and the answer currently being written. */
export class ChatController extends Listenable {
  constructor(
    readonly assistant: Assistant,
    /** Reads the UI out of each answer, and renders it. */
    readonly a2ui: ChatA2ui,
  ) {
    super();
  }

  /** Shows the model's thinking while the user waits for an answer. */
  readonly thinking = new ThinkingBoxController();

  private readonly _messages: ChatMessage[] = [];
  get messages(): readonly ChatMessage[] {
    return this._messages;
  }

  private _status: ChatStatus = 'idle';
  get status(): ChatStatus {
    return this._status;
  }

  /** Why the last answer stopped, if it failed. */
  private _error: string | undefined;
  get error(): string | undefined {
    return this._error;
  }

  /** Aborts the answer being streamed. */
  private _answer: AbortController | undefined;

  /** The answer being written, or the paused one. */
  private _current: ChatMessage | undefined;
  get currentAnswer(): ChatMessage | undefined {
    return this._current;
  }

  /**
   * Adds a user message, and starts an answer that takes it into account.
   *
   * While an answer is streaming, the message waits for that answer to
   * finish. While paused, it starts a new answer straight away.
   */
  send(text: string): void {
    this._messages.push(ChatMessage.user(text));
    if (this._status === 'streaming') {
      this.notifyListeners();
    } else {
      this.startAnswer();
    }
  }

  // The buttons that call these go away only at the next render, so a late or
  // repeated click can arrive in another state, and is ignored.

  pause(): void {
    if (this._status !== 'streaming') return;
    this.interrupt();
    this.notifyListeners();
  }

  /**
   * Continues the paused answer in the same message, or writes a new one
   * when the user added context after it.
   */
  resume(): void {
    if (this._status !== 'paused') return;
    this.startAnswer();
  }

  /** Gives up on the paused answer, keeping what was written of it. */
  cancel(): void {
    if (this._status !== 'paused') return;
    const answer = this._current;
    if (answer !== undefined && answer.text.length === 0) this.drop(answer);
    this._current = undefined;
    this._status = 'idle';
    this._error = undefined;
    this.thinking.isPaused = false;
    this.thinking.isVisible = false;
    this.notifyListeners();
  }

  private startAnswer(): void {
    // An answer paused before any text has nothing to keep once the user adds
    // context after it; the new answer takes its place.
    const paused = this._current;
    if (paused !== undefined && paused.text.length === 0 && paused !== this._messages.at(-1)) {
      this.drop(paused);
    }

    // The assistant sees the conversation as it is now: the last message is
    // either the user's, or the partial answer to continue.
    const history = [...this._messages];
    let answer = this._messages.at(-1)!;
    if (answer.role !== 'model') {
      answer = ChatMessage.model(this.a2ui.newAnswer(action => this.onAction(action)));
      this._messages.push(answer);
    }
    this._current = answer;

    this._status = 'streaming';
    this._error = undefined;
    this.thinking.clear();
    this.thinking.isPaused = false;
    this.thinking.isVisible = true;
    this.notifyListeners();

    const abort = new AbortController();
    this._answer = abort;
    void this.stream(answer, history, abort);
  }

  /** Reads the answer to `history` into `answer`, until it ends or `abort` stops it. */
  private async stream(answer: ChatMessage, history: ChatMessage[], abort: AbortController) {
    // Set when this stream continues a paused answer, until its first text.
    let isContinuation = answer.text.length > 0;
    try {
      for await (const chunk of this.assistant.answer(history, abort.signal)) {
        // A chunk that was already on its way when the answer was paused.
        if (abort.signal.aborted) return;
        if (chunk.isThought) {
          this.thinking.addChunk(chunk.text);
          continue;
        }
        this.thinking.isVisible = false;
        answer.text = isContinuation
          ? joinContinuation(answer.text, chunk.text)
          : answer.text + chunk.text;
        isContinuation = false;
        answer.ui?.sync(answer.text);
        this.notifyListeners();
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      // Failing works like pausing, so resuming is how to try again.
      this.interrupt();
      this._error = error instanceof Error ? error.message : String(error);
      this.notifyListeners();
      return;
    }
    if (abort.signal.aborted) return;

    answer.interrupted = false;
    answer.ui?.close();
    this._answer = undefined;
    this._current = undefined;
    this.thinking.isVisible = false;
    // Context the user sent while this answer was streaming gets an answer
    // of its own.
    if (this._messages.at(-1)!.role === 'user') {
      this.startAnswer();
    } else {
      this._status = 'idle';
      this.notifyListeners();
    }
  }

  /**
   * Sends what the user did on an answer's UI as their next message: the
   * message the model gave the action, or else its name and context.
   */
  private onAction(action: ActionPayload): void {
    const {userMessage, name, context} = action;
    this.send(
      userMessage
        ? userMessage
        : Object.keys(context).length === 0
          ? name
          : `${name}: ${JSON.stringify(context)}`,
    );
  }

  /** Removes an answer nothing was written to. */
  private drop(answer: ChatMessage): void {
    this._messages.splice(this._messages.indexOf(answer), 1);
    answer.ui?.dispose();
  }

  /** Stops the answer and keeps what has been written of it. */
  private interrupt(): void {
    this._answer?.abort();
    this._answer = undefined;
    this._status = 'paused';
    // A thinking box still on screen stays there, with its dots stopped.
    this.thinking.isPaused = true;
    this._current!.interrupted = true;
  }

  override dispose(): void {
    this._answer?.abort();
    for (const message of this._messages) message.ui?.dispose();
    this.thinking.dispose();
    super.dispose();
  }
}
