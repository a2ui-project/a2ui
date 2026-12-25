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

import type {ReactNode} from 'react';

import {openLinksInNewTab} from './open-link.js';

export interface ChatLayoutProps {
  /** What the conversation shows, oldest first. */
  messages: ReactNode;
  /** Shown under the messages, such as a `ChatInputPane`. */
  input: ReactNode;
  maxWidth?: number;
}

/**
 * The frame of a chat page: the messages, with the input under them.
 *
 * The column is centered and capped in width, so that lines stay readable on
 * a wide window. The message list is laid out bottom-up, so it stays pinned
 * to the newest message as it grows. Links anywhere in the chat open in a
 * new tab.
 */
export function ChatLayout({messages, input, maxWidth = 800}: ChatLayoutProps) {
  return (
    <div className="chat-layout" style={{maxWidth}} onClick={openLinksInNewTab}>
      <div className="chat-messages">
        <div className="chat-messages-list">{messages}</div>
      </div>
      {input}
    </div>
  );
}
