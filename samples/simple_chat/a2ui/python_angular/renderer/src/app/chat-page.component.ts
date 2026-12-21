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

import {ChangeDetectionStrategy, Component, computed, effect, input} from '@angular/core';

import {
  AnimatedEllipsisComponent,
  ChatInputPaneComponent,
  ChatLayoutComponent,
  MessageBubbleComponent,
  ThinkingBoxComponent,
} from '@simple-chat/shared';

import {Assistant, ChatController} from './chat-controller';
import {ModelAnswerComponent} from './model-answer.component';

@Component({
  selector: 'app-chat-page',
  imports: [
    AnimatedEllipsisComponent,
    ChatInputPaneComponent,
    ChatLayoutComponent,
    MessageBubbleComponent,
    ModelAnswerComponent,
    ThinkingBoxComponent,
  ],
  template: `
    @let chat = this.chat();
    <app-chat-layout>
      <div messages>
        @for (message of chat.messages(); track message) {
          @if (message.ui(); as ui) {
            <app-model-answer
              [answer]="ui"
              [interrupted]="
                message.interrupted() &&
                !(chat.status() === 'streaming' && message === chat.currentAnswer())
              "
              [isPaused]="chat.status() === 'paused' && message === chat.currentAnswer()"
              (action)="chat.onAction($event)"
            />
          } @else if (message.text()) {
            <app-message-bubble [text]="message.text()" [isUser]="true" />
          }
          @if (message === chat.currentAnswer()) {
            <app-thinking-box [controller]="chat.thinking" />
            @if (chat.status() === 'streaming' && !chat.thinking.isVisible()) {
              <app-animated-ellipsis class="dots" />
            }
          }
        }
        @if (chat.error(); as error) {
          <p class="error">
            Could not get an answer: {{ error }}<br />
            Resume to try again, or cancel.
          </p>
        }
      </div>
      <app-chat-input-pane
        input
        [status]="chat.status()"
        [initialText]="firstPrompt"
        (send)="chat.send($event)"
        (pause)="chat.pause()"
        (resume)="chat.resume()"
        (cancel)="chat.cancel()"
      />
    </app-chat-layout>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
    }
    .dots {
      margin: 4px 12px;
    }
    .error {
      padding: 8px;
      color: var(--error, #b00);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatPageComponent {
  readonly assistant = input.required<Assistant>();

  static readonly firstPrompt =
    'Hi, I am looking for a dishwasher. I am overwhelmed with choices and ' +
    "don't know where to start.";

  protected readonly firstPrompt = ChatPageComponent.firstPrompt;

  protected readonly chat = computed(() => new ChatController(this.assistant()));

  constructor() {
    // Stops the answer of a controller that is replaced or destroyed.
    effect(onCleanup => {
      const controller = this.chat();
      onCleanup(() => controller.dispose());
    });
  }
}
