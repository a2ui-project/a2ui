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

import {ChangeDetectionStrategy, Component, signal} from '@angular/core';

import {ChatPageComponent} from './chat-page.component';
import {ChatServerAssistant} from './chat-server-assistant';

/** The chat, once the server says it has a Gemini API key. */
@Component({
  selector: 'app-root',
  imports: [ChatPageComponent],
  template: `
    @switch (server()) {
      @case ('ready') {
        <app-chat-page [assistant]="assistant" />
      }
      @case ('no key') {
        <p class="notice">Set GEMINI_API_KEY on the server to start a chat.</p>
      }
      @case ('unreachable') {
        <p class="notice">The chat server is not running. Start it, then reload.</p>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
    }
    .notice {
      display: flex;
      height: 100%;
      margin: 0;
      align-items: center;
      justify-content: center;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly assistant = new ChatServerAssistant();

  protected readonly server = signal<'checking' | 'ready' | 'no key' | 'unreachable'>('checking');

  constructor() {
    this.assistant.isReady().then(
      ready => this.server.set(ready ? 'ready' : 'no key'),
      () => this.server.set('unreachable'),
    );
  }
}
