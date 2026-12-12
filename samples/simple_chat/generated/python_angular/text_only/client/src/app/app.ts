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
