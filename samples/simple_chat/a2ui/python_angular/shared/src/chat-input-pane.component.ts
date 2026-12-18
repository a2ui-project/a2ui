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
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
} from '@angular/core';

import {ChatStatus} from './chat-status';

/**
 * The text field for the next message, with the buttons that send it and
 * control the current answer.
 *
 * While an answer streams, the user can add context or pause. While it is
 * paused, the user can add context and resume, just resume, or cancel.
 */
@Component({
  selector: 'app-chat-input-pane',
  template: `
    <textarea
      #field
      rows="1"
      [placeholder]="hint()"
      [value]="text()"
      (input)="text.set(field.value)"
      (keydown.enter)="onEnter($event)"
    ></textarea>
    @if (status() === 'streaming') {
      <button type="button" class="tonal" aria-label="Pause" (click)="pause.emit()">
        <span class="material-symbols-outlined" aria-hidden="true">pause</span>
      </button>
    }
    @if (status() === 'paused') {
      <button type="button" class="tonal" aria-label="Cancel" (click)="cancel.emit()">
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    }
    @if (status() === 'paused' && !hasText()) {
      <button type="button" class="filled" aria-label="Resume" (click)="resume.emit()">
        <span class="material-symbols-outlined" aria-hidden="true">play_arrow</span>
      </button>
    } @else {
      <button
        type="button"
        class="filled"
        [attr.aria-label]="status() === 'paused' ? 'Send and resume' : 'Send'"
        [disabled]="!hasText()"
        (click)="submit()"
      >
        <span class="material-symbols-outlined" aria-hidden="true">send</span>
      </button>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      padding: 0 16px 16px;
    }
    textarea {
      flex: 1;
      box-sizing: border-box;
      min-height: 40px;
      max-height: 7.5em;
      field-sizing: content;
      padding: 8px 12px;
      border: 1px solid var(--outline, #777);
      border-radius: 8px;
      font: inherit;
      resize: none;
    }
    button {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .filled {
      background: var(--primary, #00695c);
      color: var(--on-primary, #fff);
    }
    .tonal {
      background: var(--secondary-container, #d0e6e2);
      color: var(--on-secondary-container, #000);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatInputPaneComponent {
  readonly status = input.required<ChatStatus>();

  /** Text in the field when the pane first appears. */
  readonly initialText = input('');

  /** Fires with the trimmed text, after which the field is cleared. */
  readonly send = output<string>();

  readonly pause = output<void>();
  readonly resume = output<void>();
  readonly cancel = output<void>();

  protected readonly text = linkedSignal(() => this.initialText());
  protected readonly hasText = computed(() => this.text().trim() !== '');

  protected readonly hint = computed(() => {
    switch (this.status()) {
      case 'idle':
        return 'Message';
      case 'streaming':
        return 'Add context, or pause';
      case 'paused':
        return 'Add context and resume, just resume, or cancel';
    }
  });

  /**
   * Sends the message, or, while paused with nothing typed, resumes.
   *
   * Enter in the text field lands here, so it does what the main button does.
   * Shift+Enter adds a line instead.
   */
  protected onEnter(event: Event) {
    if ((event as KeyboardEvent).shiftKey) return;
    event.preventDefault();
    if (this.hasText()) {
      this.submit();
    } else if (this.status() === 'paused') {
      this.resume.emit();
    }
  }

  protected submit() {
    const text = this.text().trim();
    if (!text) return;
    this.send.emit(text);
    this.text.set('');
  }
}
