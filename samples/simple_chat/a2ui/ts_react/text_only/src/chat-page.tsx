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
  AnimatedEllipsis,
  ChatInputPane,
  ChatLayout,
  MessageBubble,
  ThinkingBox,
  useListenable,
} from '@a2ui/simple-chat-react-shared';
import {Fragment, useEffect, useState} from 'react';

import {type Assistant, ChatController} from './chat-controller.js';

export const FIRST_PROMPT =
  "Hi, I am looking for a dishwasher. I am overwhelmed with choices and don't know where to start.";

export function ChatPage({assistant}: {assistant: Assistant}) {
  const [chat] = useState(() => new ChatController(assistant));
  useEffect(() => () => chat.dispose(), [chat]);
  useListenable(chat);

  const status = chat.status;
  const current = chat.currentAnswer;
  const error = chat.error;

  return (
    <ChatLayout
      messages={
        <>
          {chat.messages.map((message, i) => (
            <Fragment key={i}>
              {message.text.length > 0 && (
                <MessageBubble
                  text={message.text}
                  isUser={message.role === 'user'}
                  // A resumed answer is being written again, so it is marked
                  // only while paused.
                  interrupted={
                    message.interrupted && !(status === 'streaming' && message === current)
                  }
                  // Only the current answer can still be resumed; an earlier
                  // one was stopped for good.
                  isPaused={status === 'paused' && message === current}
                />
              )}
              {/* Kept with the current answer, above any context the user
                  sends meanwhile. */}
              {message === current && (
                <>
                  <ThinkingBox controller={chat.thinking} />
                  {/* Once the answer is streaming the thinking box is gone, so
                      the dots carry on under the answer instead. */}
                  {status === 'streaming' && !chat.thinking.isVisible && (
                    <div className="streaming-ellipsis">
                      <AnimatedEllipsis />
                    </div>
                  )}
                </>
              )}
            </Fragment>
          ))}
          {error !== undefined && (
            <div className="chat-error">
              Could not get an answer: {error}
              {'\n'}Resume to try again, or cancel.
            </div>
          )}
        </>
      }
      input={
        <ChatInputPane
          status={status}
          initialText={FIRST_PROMPT}
          onSend={text => chat.send(text)}
          onPause={() => chat.pause()}
          onResume={() => chat.resume()}
          onCancel={() => chat.cancel()}
        />
      }
    />
  );
}
