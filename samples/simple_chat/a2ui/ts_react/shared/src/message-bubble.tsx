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

import {Markdown} from './markdown.js';

export interface MessageBubbleProps {
  text: string;
  /** Whether the user wrote this message, rather than the model. */
  isUser: boolean;
  /** Whether the user paused this answer before it was finished. */
  interrupted?: boolean;
  /** Whether this interrupted answer can still be resumed. */
  isPaused?: boolean;
}

/**
 * One message of a chat, in a rounded bubble.
 *
 * A message from the user sits on the right and shows its text as typed. A
 * message from the model sits on the left and renders its text as Markdown,
 * with links and images. An answer the user interrupted is marked 'Paused'
 * while it can still be resumed, and 'Stopped' after that.
 */
export function MessageBubble({
  text,
  isUser,
  interrupted = false,
  isPaused = false,
}: MessageBubbleProps) {
  return (
    <div className={isUser ? 'message-bubble user' : 'message-bubble model'}>
      {isUser ? <div className="message-text">{text}</div> : <Markdown text={text} />}
      {interrupted && <div className="message-mark">{isPaused ? 'Paused' : 'Stopped'}</div>}
    </div>
  );
}
