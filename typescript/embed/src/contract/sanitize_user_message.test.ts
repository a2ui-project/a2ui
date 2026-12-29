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

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  DEFAULT_MAX_USER_MESSAGE_BYTES,
  sanitizeUserMessage,
  validateMaxUserMessageBytes,
} from './sanitize_user_message.js';

describe('sanitizeUserMessage', () => {
  it('preserves normal multi-line text and normalizes line separators', () => {
    assert.deepEqual(
      sanitizeUserMessage('  Line 1\r\nLine 2\u2028Line 3\t(ok)  ', DEFAULT_MAX_USER_MESSAGE_BYTES),
      {ok: true, text: 'Line 1\nLine 2\nLine 3\t(ok)'},
    );
  });

  it('strips ASCII control characters and bidirectional overrides', () => {
    assert.deepEqual(sanitizeUserMessage('Hello\u0000\u001b[31m \u202eworld\u2066!\u007f', 4096), {
      ok: true,
      text: 'Hello[31m world!',
    });
  });

  it('rejects empty or control-only strings', () => {
    assert.equal(sanitizeUserMessage('   \u0000\u202e\n  ', 4096).ok, false);
  });

  it('enforces maxBytes using UTF-8 byte length', () => {
    // 4-byte emoji × 3 = 12 bytes.
    assert.deepEqual(sanitizeUserMessage('🚀🚀🚀', 12), {ok: true, text: '🚀🚀🚀'});
    const tooLarge = sanitizeUserMessage('🚀🚀🚀', 11);
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) {
      assert.match(tooLarge.message, /12 bytes, above the 11-byte limit/);
      assert.match(tooLarge.message, /maxUserMessageBytes: null/);
    }
  });

  it('allows arbitrarily long messages when maxBytes is null', () => {
    const longText = 'a'.repeat(DEFAULT_MAX_USER_MESSAGE_BYTES * 3);
    assert.deepEqual(sanitizeUserMessage(longText, null), {ok: true, text: longText});
  });
});

describe('validateMaxUserMessageBytes', () => {
  it('accepts undefined, null, and positive integers', () => {
    validateMaxUserMessageBytes(undefined, 'cap');
    validateMaxUserMessageBytes(null, 'cap');
    validateMaxUserMessageBytes(1, 'cap');
    validateMaxUserMessageBytes(4096, 'cap');
  });

  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`rejects ${String(bad)}`, () => {
      assert.throws(() => validateMaxUserMessageBytes(bad, 'cap'), /positive integer or null/);
    });
  }
});
