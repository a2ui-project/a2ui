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
import {afterEach, beforeEach, describe, it, mock} from 'node:test';

import type {LitComponentApi} from '@a2ui/lit';
import {
  A2uiValidationError,
  Catalog,
  MessageProcessor,
  createFunctionImplementation,
  type AgentToRendererMessage,
} from '@a2ui/web_core/v1_0';
import {z} from 'zod';

import {SurfaceSession} from './surface_session.js';

const CATALOG_ID = 'https://example.com/catalog.json';

describe('SurfaceSession envelope validation', () => {
  let calls: number;
  let session: SurfaceSession;

  beforeEach(() => {
    calls = 0;
    const ping = createFunctionImplementation(
      {
        name: 'ping',
        returnType: 'string',
        schema: z.object({}),
        allowedCallers: 'agentOnly',
      },
      () => {
        calls++;
        return 'pong';
      },
    );
    const catalog = new Catalog<LitComponentApi>(CATALOG_ID, '1.0', [], [ping]);
    session = new SurfaceSession([catalog], () => {});
  });

  afterEach(() => {
    session.dispose();
  });

  it('rejects callRendererFunction without invoking an agentOnly function', async () => {
    const message: AgentToRendererMessage = {
      version: '1.0',
      callRendererFunction: {
        functionCallId: 'call_1',
        callFunction: {'@call': 'ping', catalogId: CATALOG_ID, args: {}},
      },
    };

    assert.throws(
      () => session.apply([message]),
      error =>
        error instanceof A2uiValidationError && error.message.includes('callRendererFunction'),
    );

    // Subsequent batches must not replay the rejected message either.
    session.apply([]);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 0);
  });

  it('rejects a batch containing callRendererFunction before applying valid siblings', async () => {
    const messages: AgentToRendererMessage[] = [
      {version: '1.0', createSurface: {surfaceId: 's', catalogId: CATALOG_ID}},
      {
        version: '1.0',
        callRendererFunction: {
          functionCallId: 'call_1',
          callFunction: {'@call': 'ping', catalogId: CATALOG_ID, args: {}},
        },
      },
    ];

    assert.throws(() => session.apply(messages), A2uiValidationError);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(session.surfaces.length, 0);
    assert.equal(calls, 0);
  });

  it('rejects nested messages wrappers and internal operation objects', () => {
    const cases: Array<{label: string; message: unknown; expected: string}> = [
      {
        label: 'nested messages wrapper',
        message: {
          version: '1.0',
          messages: [{version: '1.0', createSurface: {surfaceId: 's', catalogId: CATALOG_ID}}],
        },
        expected: '"messages"',
      },
      {
        label: 'internal operation object',
        message: {version: '1.0', type: 'updateDataModel', surfaceId: 's', value: {x: 1}},
        expected: '"type"',
      },
      {
        label: 'agentFunctionResponse message',
        message: {version: '1.0', agentFunctionResponse: {functionCallId: 'call_1', value: 'ok'}},
        expected: '"agentFunctionResponse"',
      },
    ];

    for (const {label, message, expected} of cases) {
      assert.throws(
        () => session.apply([message as AgentToRendererMessage]),
        error => error instanceof A2uiValidationError && error.message.includes(expected),
        label,
      );
    }
    assert.equal(session.surfaces.length, 0);
  });

  it('rejects extra, duplicate, or missing envelope keys and non-object items', () => {
    const invalid: unknown[] = [
      {version: '1.0', createSurface: {surfaceId: 's', catalogId: CATALOG_ID}, extra: true},
      {
        version: '1.0',
        createSurface: {surfaceId: 's', catalogId: CATALOG_ID},
        updateDataModel: {surfaceId: 's', value: {}},
      },
      {version: '1.0'},
      {createSurface: {surfaceId: 's', catalogId: CATALOG_ID}},
      {version: '0.9', createSurface: {surfaceId: 's', catalogId: CATALOG_ID}},
      null,
      [],
      'createSurface',
    ];

    for (const message of invalid) {
      assert.throws(() => session.apply([message as AgentToRendererMessage]), A2uiValidationError);
    }
    assert.equal(session.surfaces.length, 0);
  });
});

describe('SurfaceSession structural snapshot compaction', () => {
  let session: SurfaceSession;

  beforeEach(() => {
    const label = {
      name: 'Label',
      schema: z.object({text: z.string(), child: z.string().optional()}),
    } as unknown as LitComponentApi;
    const catalog = new Catalog<LitComponentApi>(CATALOG_ID, '1.0', [label], []);
    session = new SurfaceSession([catalog], () => {});
  });

  afterEach(() => {
    mock.restoreAll();
    session.dispose();
  });

  it('replays only live surfaces and latest components after overwrites and deletions', () => {
    session.apply([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'live',
          catalogId: CATALOG_ID,
          components: [{id: 'root', component: 'Label', text: 'v0'}],
        },
      },
    ]);

    for (let i = 1; i <= 30; i++) {
      session.apply([
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'live',
            components: [{id: 'root', component: 'Label', text: `v${i}`}],
          },
        },
      ]);
    }
    for (let i = 0; i < 20; i++) {
      session.apply([
        {
          version: '1.0',
          createSurface: {
            surfaceId: `temp_${i}`,
            catalogId: CATALOG_ID,
            components: [{id: 'root', component: 'Label', text: 'tmp'}],
          },
        },
        {version: '1.0', deleteSurface: {surfaceId: `temp_${i}`}},
      ]);
    }

    // A rejected batch must not mutate the compacted snapshot either.
    assert.throws(() =>
      session.apply([
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'bad',
            catalogId: CATALOG_ID,
            components: [{id: 'root', component: 'Label', text: 123}],
          },
        } as unknown as AgentToRendererMessage,
      ]),
    );

    const spy = mock.method(MessageProcessor.prototype, 'processMessages');
    session.apply([]);

    // Call 0 is the compacted scratch replay; call 1 is the empty batch on scratch; call 2 is live.
    assert.equal(spy.mock.calls.length, 3);
    const replayed = spy.mock.calls[0].arguments[0] as unknown[];
    assert.deepEqual(replayed, [
      {version: '1.0', createSurface: {surfaceId: 'live', catalogId: CATALOG_ID}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'live',
          components: [{id: 'root', component: 'Label', text: 'v30'}],
        },
      },
    ]);
  });

  it('allows deleting and recreating a surface with the same ID in one batch', () => {
    session.apply([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'main',
          catalogId: CATALOG_ID,
          components: [{id: 'root', component: 'Label', text: 'first'}],
        },
      },
    ]);
    session.apply([
      {version: '1.0', deleteSurface: {surfaceId: 'main'}},
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'main',
          catalogId: CATALOG_ID,
          components: [{id: 'root', component: 'Label', text: 'second'}],
        },
      },
    ]);
    const spy = mock.method(MessageProcessor.prototype, 'processMessages');
    session.apply([]);
    const replayed = spy.mock.calls[0].arguments[0] as unknown[];
    assert.deepEqual(replayed, [
      {version: '1.0', createSurface: {surfaceId: 'main', catalogId: CATALOG_ID}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'main',
          components: [{id: 'root', component: 'Label', text: 'second'}],
        },
      },
    ]);
  });
});
