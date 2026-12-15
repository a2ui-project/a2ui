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

import {type KeyboardEvent, useState} from 'react';

/** Where the current answer is: none in progress, being written, or paused. */
export type ChatStatus = 'idle' | 'streaming' | 'paused';

export interface ChatInputPaneProps {
  status: ChatStatus;
  /** Called with the trimmed text, after which the field is cleared. */
  onSend: (text: string) => void;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  /** Text in the field when the pane first appears. */
  initialText?: string;
}

const HINTS: Record<ChatStatus, string> = {
  idle: 'Message',
  streaming: 'Add context, or pause',
  paused: 'Add context and resume, just resume, or cancel',
};

/** Material icon paths, on a 24 by 24 grid. */
const ICONS = {
  send: 'M2.01 21 23 12 2.01 3 2 10l15 2-15 2z',
  pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
  play: 'M8 5v14l11-7z',
  close:
    'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
};

/**
 * The text field for the next message, with the buttons that send it and
 * control the current answer.
 *
 * While an answer streams, the user can add context or pause. While it is
 * paused, the user can add context and resume, just resume, or cancel.
 */
export function ChatInputPane({
  status,
  onSend,
  onPause,
  onResume,
  onCancel,
  initialText = '',
}: ChatInputPaneProps) {
  const [text, setText] = useState(initialText);
  const hasText = text.trim().length > 0;

  /**
   * Sends the message, or, while paused with nothing typed, resumes.
   *
   * Enter in the text field lands here, so it does what the main button
   * does.
   */
  function send() {
    const trimmed = text.trim();
    if (trimmed.length > 0) {
      onSend(trimmed);
      setText('');
    } else if (status === 'paused') {
      onResume();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }

  // The main button depends on whether there is anything to send.
  const main =
    status === 'paused' && !hasText
      ? {label: 'Resume', icon: ICONS.play, onClick: onResume, disabled: false}
      : {
          label: status === 'paused' ? 'Send and resume' : 'Send',
          icon: ICONS.send,
          onClick: send,
          disabled: !hasText,
        };

  return (
    <div className="chat-input-pane">
      <textarea
        className="chat-input"
        rows={Math.min(5, text.split('\n').length)}
        value={text}
        placeholder={HINTS[status]}
        onChange={event => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {status === 'streaming' && (
        <IconButton label="Pause" icon={ICONS.pause} tonal onClick={onPause} />
      )}
      {status === 'paused' && (
        <IconButton label="Cancel" icon={ICONS.close} tonal onClick={onCancel} />
      )}
      <IconButton
        label={main.label}
        icon={main.icon}
        onClick={main.onClick}
        disabled={main.disabled}
      />
    </div>
  );
}

/** A round button with an icon, named for assistive technology by `label`. */
function IconButton({
  label,
  icon,
  onClick,
  disabled = false,
  tonal = false,
}: {
  label: string;
  icon: string;
  onClick: () => void;
  disabled?: boolean;
  tonal?: boolean;
}) {
  return (
    <button
      type="button"
      className={tonal ? 'icon-button tonal' : 'icon-button filled'}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <path d={icon} fill="currentColor" />
      </svg>
    </button>
  );
}
