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

/** Default maximum UTF-8 byte length of an action's `userMessage` (4 KiB). */
export const DEFAULT_MAX_USER_MESSAGE_BYTES = 4 * 1024;

/**
 * Control characters (excluding `\t`, `\n`, `\r`) and bidirectional formatting characters that
 * can spoof displayed text in host chat UIs.
 */
/* eslint-disable no-control-regex -- Stripping control characters is the point. */
const UNSAFE_CONTROL_AND_BIDI =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
/* eslint-enable no-control-regex */

const LINE_SEPARATORS = /\r\n|\r|[\u2028\u2029]/g;

const textEncoder = new TextEncoder();

/** Outcome of {@link sanitizeUserMessage}. */
export type SanitizeUserMessageResult = {ok: true; text: string} | {ok: false; message: string};

/** Validates an optional `maxUserMessageBytes` setting (`null` disables the cap). */
export function validateMaxUserMessageBytes(value: number | null | undefined, label: string): void {
  if (value === undefined || value === null) return;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer or null, got ${value}.`);
  }
}

/**
 * Normalizes line breaks, strips unsafe control and bidirectional formatting characters, and
 * enforces `maxBytes` (UTF-8) when non-null.
 */
export function sanitizeUserMessage(
  raw: string,
  maxBytes: number | null,
): SanitizeUserMessageResult {
  const text = raw.replace(LINE_SEPARATORS, '\n').replace(UNSAFE_CONTROL_AND_BIDI, '').trim();
  if (text.length === 0) {
    return {ok: false, message: 'The user message is empty.'};
  }
  if (maxBytes !== null) {
    const bytes = textEncoder.encode(text).length;
    if (bytes > maxBytes) {
      return {
        ok: false,
        message:
          `User message is ${bytes} bytes, above the ${maxBytes}-byte limit. ` +
          'Raise maxUserMessageBytes or pass maxUserMessageBytes: null to disable the cap.',
      };
    }
  }
  return {ok: true, text};
}
