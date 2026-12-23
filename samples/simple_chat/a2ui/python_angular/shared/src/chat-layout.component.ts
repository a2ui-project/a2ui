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

import {ChangeDetectionStrategy, Component} from '@angular/core';

/**
 * The frame of a chat page: the messages, with the input under them.
 *
 * The column is centered and capped in width, so that lines stay readable on
 * a wide window. The messages are laid out from the bottom, so the list stays
 * pinned to the newest message as it grows.
 */
@Component({
  selector: 'app-chat-layout',
  template: `
    <div class="frame">
      <div class="messages">
        <div class="list"><ng-content select="[messages]" /></div>
      </div>
      <ng-content select="[input]" />
    </div>
  `,
  styles: `
    :host {
      display: flex;
      justify-content: center;
      height: 100%;
    }
    .frame {
      display: flex;
      flex-direction: column;
      width: 100%;
      max-width: 800px;
      height: 100%;
    }
    .messages {
      /* Reversed, so scrollTop 0 is the bottom and growth keeps the view
         there. The single child keeps the messages in their natural order. */
      display: flex;
      flex: 1;
      flex-direction: column-reverse;
      overflow-y: auto;
      padding: 16px;
    }
    .list {
      display: flex;
      flex-direction: column;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatLayoutComponent {}
