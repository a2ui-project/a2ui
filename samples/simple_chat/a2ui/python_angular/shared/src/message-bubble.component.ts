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

import {ChangeDetectionStrategy, Component, input} from '@angular/core';

import {MarkdownComponent} from './markdown.component';

/**
 * One message of a chat, in a rounded bubble.
 *
 * A message from the user sits on the right and shows its text as typed. A
 * message from the model sits on the left and renders its text as Markdown,
 * with links and images. An answer the user interrupted is marked 'Paused'
 * while it can still be resumed, and 'Stopped' after that.
 */
@Component({
  selector: 'app-message-bubble',
  imports: [MarkdownComponent],
  template: `
    <div class="bubble" [class.user]="isUser()">
      @if (isUser()) {
        <span class="plain">{{ text() }}</span>
      } @else {
        <app-markdown [text]="text()" />
      }
      @if (interrupted()) {
        <div class="mark">{{ isPaused() ? 'Paused' : 'Stopped' }}</div>
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      justify-content: flex-start;
    }
    :host:has(.user) {
      justify-content: flex-end;
    }
    .bubble {
      max-width: min(600px, 100%);
      margin: 4px 0;
      padding: 12px;
      border-radius: 12px;
      background: var(--surface-container-low, #f3f3f3);
      overflow-wrap: anywhere;
    }
    .bubble.user {
      background: var(--primary-container, #cfe9e5);
    }
    .plain {
      white-space: pre-wrap;
    }
    .mark {
      padding-top: 4px;
      font-size: 0.75em;
      color: var(--on-surface-variant, #555);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MessageBubbleComponent {
  readonly text = input.required<string>();

  /** Whether the user wrote this message, rather than the model. */
  readonly isUser = input(false);

  /** Whether the user paused this answer before it was finished. */
  readonly interrupted = input(false);

  /** Whether this interrupted answer can still be resumed. */
  readonly isPaused = input(false);
}
