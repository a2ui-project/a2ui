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
  A2UI_STRUCTURED_KEY,
  readEmbedPayload,
  toToolResult,
  type EmbedPayload,
} from './embed_payload.js';

const payload: EmbedPayload = {
  messages: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'main',
        catalogId: 'https://a2ui.org/specification/v1_0/basic_catalog.json',
      },
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'main',
        components: [{id: 'root', component: 'Text', text: 'Hello'}],
      },
    },
  ],
};

describe('toToolResult', () => {
  it('puts the text in content and the payload in structuredContent', () => {
    assert.deepEqual(toToolResult({text: '2 rows', payload}), {
      content: [{type: 'text', text: '2 rows'}],
      structuredContent: {a2ui: payload},
    });
  });

  it('keeps the user message', () => {
    const withUserMessage = {...payload, userMessage: {text: 'Break down revenue by country'}};
    const result = toToolResult({text: '', payload: withUserMessage});
    assert.deepEqual(
      result.structuredContent[A2UI_STRUCTURED_KEY].userMessage,
      withUserMessage.userMessage,
    );
  });
});

describe('readEmbedPayload', () => {
  it('reads the payload built by toToolResult', () => {
    assert.deepEqual(readEmbedPayload(toToolResult({text: 'summary', payload})), {
      ok: true,
      payload,
    });
  });

  it('reads a payload with a user message and no messages', () => {
    const userMessageOnly = {messages: [], userMessage: {text: 'Next'}};
    assert.deepEqual(readEmbedPayload({structuredContent: {a2ui: userMessageOnly}}), {
      ok: true,
      payload: userMessageOnly,
    });
  });

  it('keeps unknown message fields for the message processor to validate', () => {
    const message = {version: '1.0', futureMessage: {surfaceId: 'main'}};
    const result = readEmbedPayload({
      structuredContent: {a2ui: {messages: [message]}},
    });
    assert.deepEqual(result.ok && result.payload.messages, [message]);
  });

  for (const [label, toolResult] of [
    ['null', null],
    ['undefined', undefined],
    ['a result without structuredContent', {}],
    ['a structuredContent array', {structuredContent: [payload]}],
    ['a structuredContent without a2ui', {structuredContent: {other: payload}}],
  ] as const) {
    it(`reports ${label} as missing`, () => {
      const result = readEmbedPayload(toolResult);
      assert.equal(!result.ok && result.code, 'missing');
    });
  }

  for (const [label, a2ui, path] of [
    ['a non-object payload', 'hello', '(root)'],
    ['missing messages', {}, 'messages'],
    ['a message that is not an object', {messages: ['x']}, 'messages.0'],
    [
      'a message of another protocol version',
      {messages: [{version: 'v0.9', createSurface: {}}]},
      'messages.0.version',
    ],
    ['a user message without text', {messages: [], userMessage: {}}, 'userMessage.text'],
  ] as const) {
    it(`reports ${label} as invalid`, () => {
      const result = readEmbedPayload({structuredContent: {a2ui}});
      assert.equal(!result.ok && result.code, 'invalid');
      assert.match(
        !result.ok ? result.message : '',
        new RegExp(`${path.replace(/[.()]/g, '\\$&')}:`),
      );
    });
  }
});
