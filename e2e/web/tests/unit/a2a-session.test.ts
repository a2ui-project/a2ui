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

import {type DataPart, type Message} from '@a2a-js/sdk';
import {type Client, ClientFactory} from '@a2a-js/sdk/client';
import {type ComponentApi} from '@a2ui/web_core';
import {RendererToAgentMessageSchema} from '@a2ui/web_core/v1_0';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {A2aSession} from '../../src/a2a-session.js';
import {rendererCatalogs} from '../../src/shell-common.js';

describe('A2aSession', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('forwards rejected automatic outbound turns to onFailure without unhandled rejections', async () => {
    const failure = new Error('agent offline');
    vi.spyOn(ClientFactory.prototype, 'createFromUrl').mockRejectedValue(failure);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onFailure = vi.fn();

    const session = new A2aSession<ComponentApi>({
      agentUrl: 'http://127.0.0.1:10201/',
      version: '1.0',
      capabilities: 'v1_0',
      catalogs: rendererCatalogs<ComponentApi>('1.0'),
      onText: () => {},
      onSurfaces: () => {},
      onProgress: () => {},
      onFailure,
    });

    session.processor.processMessagesWithErrors([
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: 'missing-surface',
          path: '/value',
          value: 1,
        },
      },
    ]);

    await expect.poll(() => onFailure.mock.calls.length).toBe(1);
    expect(onFailure).toHaveBeenCalledWith(failure);
    expect(consoleError).toHaveBeenCalledWith('Automatic A2A turn failed:', failure);
  });

  it('emits schema-valid VALIDATION_FAILED and INVALID_FUNCTION_CALL error envelopes', async () => {
    const sentMessages: Message[] = [];
    const fakeClient = {
      sendMessageStream({message}: {message: Message}) {
        sentMessages.push(message);
        return (async function* () {})();
      },
    } as unknown as Client;
    vi.spyOn(ClientFactory.prototype, 'createFromUrl').mockResolvedValue(fakeClient);

    const session = new A2aSession<ComponentApi>({
      agentUrl: 'http://127.0.0.1:10201/',
      version: '1.0',
      capabilities: 'v1_0',
      catalogs: rendererCatalogs<ComponentApi>('1.0'),
      onText: () => {},
      onSurfaces: () => {},
      onProgress: () => {},
    });

    // Invalid property type on an existing surface triggers VALIDATION_FAILED with path.
    session.processor.processMessagesWithErrors([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'main',
          catalogId: 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'main',
          components: [{id: 'root', component: 'Text', text: 123}],
        },
      },
    ]);
    await expect.poll(() => sentMessages.length).toBe(1);

    const validationPart = sentMessages[0].parts.find(
      (part): part is DataPart => part.kind === 'data',
    );
    expect(validationPart).toBeDefined();
    const validationResult = RendererToAgentMessageSchema.safeParse(validationPart!.data);
    expect(validationResult.success ? null : validationResult.error).toBeNull();
    expect(validationPart!.data).toMatchObject({
      version: '1.0',
      error: {
        code: 'VALIDATION_FAILED',
        surfaceId: 'main',
        path: '/components/0/text',
      },
    });

    // Malformed callRendererFunction triggers INVALID_FUNCTION_CALL with functionCallId and no surfaceId.
    session.processor.processMessagesWithErrors([
      {
        version: '1.0',
        callRendererFunction: {functionCallId: 'call-1'},
      },
    ]);
    await expect.poll(() => sentMessages.length).toBe(2);

    const rpcPart = sentMessages[1].parts.find((part): part is DataPart => part.kind === 'data');
    expect(rpcPart).toBeDefined();
    const rpcResult = RendererToAgentMessageSchema.safeParse(rpcPart!.data);
    expect(rpcResult.success ? null : rpcResult.error).toBeNull();
    expect(rpcPart!.data).toMatchObject({
      version: '1.0',
      error: {
        code: 'INVALID_FUNCTION_CALL',
        functionCallId: 'call-1',
      },
    });
    expect((rpcPart!.data as {error: Record<string, unknown>}).error).not.toHaveProperty(
      'surfaceId',
    );
  });
});
