/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type {AddressInfo} from 'net';

import {afterEach, describe, expect, it} from 'vitest';

import {DecisionBatch, DecisionQuestion, QuestionKind} from '@a2ui/agent-experimental';

import {
  createApp,
  createPlaygroundModel,
  DecisionPlaygroundAgent,
  type FetchLike,
  GeminiDecisionAdapter,
  JevDecisionAdapter,
  PLAYGROUND_TRACE_MIME_TYPE,
  PlaygroundMockBackend,
  RecordingBackend,
  RenderMode,
  StepZeroLogprobAdapter,
} from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

describe('HTTP decision adapters and RecordingBackend', () => {
  it('GeminiDecisionAdapter serializes gemini_decisions wire format and applies calibration profile', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fakeFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        answers: [
          {id: 'gate:needs_ui', probabilities: {yes: 0.75, no: 0.25}, top_logit_margin: 1.5},
        ],
      });
    };

    const adapter = new GeminiDecisionAdapter({apiKey: 'test-key', fetchImpl: fakeFetch});
    expect(adapter.calibration.temperature).toBe(0.25);

    const batch = new DecisionBatch({
      state: 'Show flight itinerary',
      questions: [
        new DecisionQuestion({
          id: 'gate:needs_ui',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Render UI?',
        }),
      ],
    });
    const answers = await adapter.answer(batch);

    expect(capturedUrl).toContain('/v1beta/decisions');
    expect(capturedHeaders['x-goog-api-key']).toBe('test-key');
    expect(capturedBody.model).toBe('gemini-decision-1');
    expect(Array.isArray(capturedBody.questions)).toBe(true);
    expect(answers).toHaveLength(1);
    // Temperature 0.25 sharpens 0.75 vs 0.25 well above 0.95.
    expect(answers[0].yes).toBeGreaterThan(0.95);
  });

  it('JevDecisionAdapter serializes native batch wire format and parses answers', async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};

    const fakeFetch: FetchLike = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        answers: {
          'route:tier': {probabilities: {template: 0.85, pruned_catalog: 0.15}},
        },
      });
    };

    const adapter = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      apiKey: 'jev-token',
      fetchImpl: fakeFetch,
    });
    const batch = new DecisionBatch({
      state: 'Compare flights',
      questions: [
        new DecisionQuestion({
          id: 'route:tier',
          kind: QuestionKind.CHOICE,
          prompt: 'Which tier?',
          options: ['template', 'pruned_catalog'],
          allowNone: false,
        }),
      ],
    });
    const answers = await adapter.answer(batch);

    expect(capturedHeaders.Authorization).toBe('Bearer jev-token');
    expect(capturedBody.model).toBe('jev-1.14.0');
    expect(answers[0].top()[0]).toBe('template');
  });

  it('StepZeroLogprobAdapter builds chat completion logprobs payload and scores A-J candidates', async () => {
    let capturedBody: Record<string, unknown> = {};
    const fakeFetch: FetchLike = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        choices: [
          {
            logprobs: {
              content: [
                {
                  top_logprobs: [
                    {token: 'B', logprob: -0.1},
                    {token: 'A', logprob: -2.5},
                  ],
                },
              ],
            },
          },
        ],
      });
    };

    const adapter = new StepZeroLogprobAdapter({
      endpointUrl: 'https://llm.example.com/v1/chat/completions',
      model: 'qwen-test',
      fetchImpl: fakeFetch,
    });
    const batch = new DecisionBatch({
      state: 'User wants a table',
      questions: [
        new DecisionQuestion({
          id: 'layout',
          kind: QuestionKind.CHOICE,
          prompt: 'Pick layout',
          options: ['card', 'table'],
          allowNone: false,
        }),
      ],
    });
    const answers = await adapter.answer(batch);

    expect(capturedBody.logprobs).toBe(true);
    expect(capturedBody.max_tokens).toBe(1);
    expect(answers[0].top()[0]).toBe('table');
    expect(answers[0].top()[1]).toBeGreaterThan(0.85);
  });

  it('RecordingBackend records calls and createPlaygroundModel supports mock backend', async () => {
    const recorder = createPlaygroundModel({backend: 'mock'});
    expect(recorder).toBeInstanceOf(RecordingBackend);
    expect(recorder.backendKind).toBe('mock');

    const batch = new DecisionBatch({
      state: 'What is the capital of France?',
      questions: [
        new DecisionQuestion({
          id: 'gate:needs_ui',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Needs UI?',
        }),
      ],
    });
    const answers = await recorder.answer(batch);
    expect(answers[0].yes).toBeLessThan(0.5);
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0].latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe('DecisionPlaygroundAgent slash commands and all 5 modes', () => {
  it('handles /mode, /backend, /budget, /help, /trace and executes cascade, binder, gated, prose, rpc', async () => {
    const agent = new DecisionPlaygroundAgent({
      backend: new RecordingBackend(new PlaygroundMockBackend()),
      env: {GEMINI_API_KEY: 'dummy'},
    });
    const session = 'test-session-1';

    // /help
    const helpRes = await agent.handleTurn(session, '/help');
    expect(helpRes.text).toContain('A2UI Node Decision Playground');

    // Mode 1: cascade (default)
    const cascadeRes = await agent.handleTurn(session, 'Show weather forecast');
    expect(cascadeRes.mode).toBe(RenderMode.CASCADE);
    expect(cascadeRes.trace.schemaVersion).toBe(1);
    expect(cascadeRes.trace.activeMode).toBe('cascade');

    // Mode 2: binder
    const modeBinder = await agent.handleTurn(session, '/mode binder');
    expect(modeBinder.text).toContain('binder');
    const binderRes = await agent.handleTurn(session, 'Show weather for Seattle');
    expect(binderRes.mode).toBe(RenderMode.BINDER);
    expect(binderRes.messages.length).toBeGreaterThan(0);

    // Mode 3: gated
    await agent.handleTurn(session, '/mode gated');
    const gatedRes = await agent.handleTurn(session, 'Order ORD-100 is delayed');
    expect(gatedRes.mode).toBe(RenderMode.GATED);
    expect(gatedRes.messages.length).toBeGreaterThan(0);
    expect(gatedRes.text).toContain('delay_notice');

    // Mode 4: prose
    await agent.handleTurn(session, '/mode prose');
    const proseRes = await agent.handleTurn(session, 'Your order ORD-42 is confirmed.');
    expect(proseRes.mode).toBe(RenderMode.PROSE);
    expect(proseRes.messages.length).toBeGreaterThan(0);

    // Mode 5: rpc
    await agent.handleTurn(session, '/mode rpc');
    const rpcRes = await agent.handleTurn(
      session,
      'The checkout button returns HTTP 500 when applying coupon SAVE20.',
    );
    expect(rpcRes.mode).toBe(RenderMode.RPC);
    expect(rpcRes.text).toContain('is_actionable_report');
    expect(rpcRes.text).toContain('true');

    // /trace & /backend
    const traceRes = await agent.handleTurn(session, '/trace');
    expect(traceRes.text).toContain('"schemaVersion": 1');
    const backendRes = await agent.handleTurn(session, '/backend gemini');
    expect(backendRes.text).toContain('gemini');
    await agent.handleTurn(session, '/backend mock');
  });
});

describe('Node Decision Playground A2A HTTP + SSE server', () => {
  const servers: Array<{close: (cb?: () => void) => void}> = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>(resolve => s.close(() => resolve()));
    }
  });

  it('serves agent card, JSON-RPC message/send, and SSE message/stream', async () => {
    const {app} = createApp({port: 0});
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const {port} = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Agent card advertises streaming and A2UI v1.0 extension
    const cardResp = await fetch(`${baseUrl}/.well-known/agent-card.json`);
    expect(cardResp.status).toBe(200);
    const card = (await cardResp.json()) as {
      name: string;
      capabilities: {streaming: boolean; extensions?: Array<{uri: string}>};
    };
    expect(card.name).toContain('Decision Playground');
    expect(card.capabilities.streaming).toBe(true);
    expect(
      card.capabilities.extensions?.some(e => e.uri === 'https://a2ui.org/a2a-extension/a2ui/v1.0'),
    ).toBe(true);

    // 2. JSON-RPC message/send returns A2A Task with status.message.parts
    const sendResp = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '1',
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            messageId: 'm1',
            role: 'user',
            contextId: 'ctx-http',
            parts: [{kind: 'text', text: '/mode binder'}],
          },
        },
      }),
    });
    expect(sendResp.status).toBe(200);
    const sendJson = (await sendResp.json()) as {
      result: {
        kind: string;
        status: {
          state: string;
          message: {
            parts: Array<{
              kind: string;
              text?: string;
              data?: Record<string, unknown>;
              metadata?: {mimeType?: string};
            }>;
          };
        };
      };
    };
    expect(sendJson.result.kind).toBe('task');
    expect(sendJson.result.status.state).toBe('input-required');
    expect(sendJson.result.status.message.parts[0].text).toContain('binder');
    expect(
      sendJson.result.status.message.parts.some(
        p => p.metadata?.mimeType === PLAYGROUND_TRACE_MIME_TYPE,
      ),
    ).toBe(true);

    // 3. SSE message/stream emits status-update with final: true and Stage 2/3 trace fields
    const streamResp = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'text/event-stream'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '2',
        method: 'message/stream',
        params: {
          message: {
            kind: 'message',
            messageId: 'm2',
            role: 'user',
            contextId: 'ctx-http',
            metadata: {a2uiPlaygroundInspector: true},
            parts: [
              {kind: 'text', text: 'Show weather for Portland'},
              {kind: 'data', data: {city: 'Portland', summary: 'Sunny, 70°F'}},
            ],
          },
        },
      }),
    });
    expect(streamResp.status).toBe(200);
    expect(streamResp.headers.get('content-type')).toContain('text/event-stream');
    const sseBody = await streamResp.text();
    expect(sseBody).toContain('data:');
    expect(sseBody).toContain('"kind":"status-update"');
    expect(sseBody).toContain('"final":true');
    expect(sseBody).toContain(PLAYGROUND_TRACE_MIME_TYPE);
    expect(sseBody).toContain('Portland');
    expect(sseBody).toContain('"messageKinds"');
    expect(sseBody).toContain('"probabilities"');
    expect(sseBody).toContain('"outcome"');
    expect(sseBody).toContain('"options"');

    // 4. Incoming DataPart callAgentFunction + a2uiPlaygroundInspector: false
    const rpcResp = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '3',
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            messageId: 'm3',
            role: 'user',
            contextId: 'ctx-http',
            metadata: {a2uiPlaygroundInspector: false},
            parts: [
              {
                kind: 'data',
                data: {
                  version: '1.0',
                  callAgentFunction: {
                    surfaceId: 's1',
                    functionCallId: 'fc-1',
                    callFunction: {
                      '@call': 'is_actionable_report',
                      args: {
                        value: 'Checkout fails with HTTP 500 when submitting coupon SAVE20.',
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      }),
    });
    expect(rpcResp.status).toBe(200);
    const rpcJson = (await rpcResp.json()) as {
      result: {
        kind: string;
        status: {
          message: {
            parts: Array<{
              kind: string;
              data?: Record<string, unknown>;
              metadata?: {mimeType?: string};
            }>;
          };
        };
      };
    };
    expect(rpcJson.result.kind).toBe('task');
    const rpcParts = rpcJson.result.status.message.parts;
    expect(
      rpcParts.some(
        p =>
          p.kind === 'data' &&
          p.data &&
          'agentFunctionResponse' in p.data &&
          (p.data.agentFunctionResponse as {value?: boolean}).value === true,
      ),
    ).toBe(true);
    expect(rpcParts.some(p => p.metadata?.mimeType === PLAYGROUND_TRACE_MIME_TYPE)).toBe(false);
  });
});
