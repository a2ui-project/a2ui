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

import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  Calibration,
  DecisionBatch,
  DecisionModelError,
  DecisionQuestion,
  QuestionKind,
} from '@a2ui/agent-experimental';

import {
  A2UI_MIME_TYPE,
  BoundedTaskStore,
  createApp,
  createPlaygroundModel,
  DecisionPlaygroundAgent,
  DecisionPlaygroundExecutor,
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
  it('GeminiDecisionAdapter serializes /v1beta/decisions wire format and parses noul, choice, and score responses', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fakeFetch: FetchLike = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        ms: 12.5,
        answers: {
          q_0: {noul: 0.75},
          q_1: {probabilities: {card: 0.2, table: 0.8}},
          q_2: {probabilities: {'1': 0.1, '2': 0.9}},
        },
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
          context: {yes: 'Structured UI helps', no: 'Plain text suffices'},
        }),
        new DecisionQuestion({
          id: 'pick:layout',
          kind: QuestionKind.CHOICE,
          prompt: 'Pick layout',
          options: ['card', 'table'],
          optionTexts: ['Summary card', 'Data table'],
          allowNone: false,
        }),
        new DecisionQuestion({
          id: 'score:fit',
          kind: QuestionKind.SCORE,
          prompt: 'Rate fit',
          options: ['1', '2'],
          optionTexts: ['Low', 'High'],
        }),
      ],
    });
    const answers = await adapter.answer(batch);

    expect(capturedUrl).toContain('/v1beta/decisions');
    expect(capturedHeaders['x-goog-api-key']).toBe('test-key');
    expect(capturedBody.model).toBe('gemini-decision-1');
    expect(capturedBody.input).toBe('Show flight itinerary');
    expect(capturedBody.state).toBeUndefined();
    const questions = capturedBody.questions as Record<string, Record<string, unknown>>;
    expect(Array.isArray(questions)).toBe(false);
    expect(questions.q_0).toEqual({
      type: 'noul',
      instructions: 'Render UI?',
      criteria: {
        true_description: 'Structured UI helps',
        false_description: 'Plain text suffices',
      },
    });
    expect(questions.q_1).toEqual({
      type: 'choice',
      instructions: 'Pick layout',
      criteria: {card: 'Summary card', table: 'Data table'},
    });
    expect(questions.q_2).toEqual({
      type: 'score',
      instructions: 'Rate fit',
      criteria: ['1: Low', '2: High'],
    });
    expect(answers).toHaveLength(3);
    // Temperature 0.25 sharpens 0.75 vs 0.25 well above 0.95.
    expect(answers[0].yes).toBeGreaterThan(0.95);
    expect(answers[1].top()[0]).toBe('table');
    expect(answers[2].top()[0]).toBe('2');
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

  it('validates endpointUrl protocol and timeoutMs on HTTP adapters', () => {
    expect(() => new JevDecisionAdapter({endpointUrl: 'file:///etc/passwd'})).toThrow(RangeError);
    expect(() => new JevDecisionAdapter({endpointUrl: 'not-a-url'})).toThrow(RangeError);
    expect(
      () =>
        new JevDecisionAdapter({
          endpointUrl: 'https://jev.example.com/v1/decisions',
          timeoutMs: 0,
        }),
    ).toThrow(RangeError);
    expect(
      () => new StepZeroLogprobAdapter({endpointUrl: 'ftp://llm.example.com', model: 'qwen'}),
    ).toThrow(RangeError);
  });

  it('wraps HTTP, timeout, transport, invalid JSON, and null JSON errors in DecisionModelError', async () => {
    const batch = new DecisionBatch({
      state: 'Test error handling',
      questions: [
        new DecisionQuestion({
          id: 'q1',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Proceed?',
        }),
      ],
    });

    // Timeout error (AbortSignal.timeout)
    const slowFetch: FetchLike = async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const jevTimeout = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      timeoutMs: 15,
      fetchImpl: slowFetch,
    });
    await expect(jevTimeout.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_TIMEOUT',
    });

    const step0Timeout = new StepZeroLogprobAdapter({
      endpointUrl: 'https://llm.example.com/v1/chat/completions',
      model: 'qwen-test',
      timeoutMs: 15,
      fetchImpl: slowFetch,
    });
    await expect(step0Timeout.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_TIMEOUT',
    });

    // Transport error
    const networkFail: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    const jevNet = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: networkFail,
    });
    await expect(jevNet.answer(batch)).rejects.toThrow(DecisionModelError);

    // Invalid JSON
    const badJsonFetch: FetchLike = async () => new Response('not json {', {status: 200});
    const jevBadJson = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: badJsonFetch,
    });
    await expect(jevBadJson.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_CONTRACT_ERROR',
    });

    // Null JSON body
    const nullJsonFetch: FetchLike = async () => jsonResponse(null);
    const jevNull = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: nullJsonFetch,
    });
    await expect(jevNull.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_CONTRACT_ERROR',
    });

    const step0Null = new StepZeroLogprobAdapter({
      endpointUrl: 'https://llm.example.com/v1/chat/completions',
      model: 'qwen-test',
      fetchImpl: nullJsonFetch,
    });
    await expect(step0Null.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_CONTRACT_ERROR',
    });
  });

  it('guards positional fallback for reordered or missing answers in JevDecisionAdapter', async () => {
    const batch = new DecisionBatch({
      state: 'Test ordering',
      questions: [
        new DecisionQuestion({id: 'q1', kind: QuestionKind.BOOLEAN, prompt: 'First?'}),
        new DecisionQuestion({id: 'q2', kind: QuestionKind.BOOLEAN, prompt: 'Second?'}),
      ],
    });

    // Reordered answers with IDs match by ID.
    const reorderedAdapter = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: async () =>
        jsonResponse({
          answers: [
            {id: 'q2', probabilities: {yes: 0.9, no: 0.1}},
            {id: 'q1', probabilities: {yes: 0.2, no: 0.8}},
          ],
        }),
    });
    const reordered = await reorderedAdapter.answer(batch);
    expect(reordered[0].yes).toBeLessThan(0.5);
    expect(reordered[1].yes).toBeGreaterThan(0.5);

    // Missing q1 when array only contains q2 at index 0 must NOT misattribute q2 to q1.
    const missingAdapter = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: async () =>
        jsonResponse({
          answers: [{id: 'q2', probabilities: {yes: 0.9, no: 0.1}}],
        }),
    });
    await expect(missingAdapter.answer(batch)).rejects.toMatchObject({
      name: 'DecisionModelError',
      code: 'DECISION_CONTRACT_ERROR',
    });
  });

  it('returns per-call latency without mutating shared instance state', async () => {
    let callNum = 0;
    const adapter = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      fetchImpl: async () => {
        const myCall = ++callNum;
        const delayMs = myCall === 1 ? 30 : 5;
        await new Promise(resolve => setTimeout(resolve, delayMs));
        return jsonResponse({
          ms: myCall === 1 ? 100 : 10,
          answers: {q1: {probabilities: {yes: 0.8, no: 0.2}}},
        });
      },
    });
    const batch = new DecisionBatch({
      state: 'Concurrent test',
      questions: [new DecisionQuestion({id: 'q1', kind: QuestionKind.BOOLEAN, prompt: 'Q?'})],
    });
    const [r1, r2] = await Promise.all([
      adapter.answerWithMetadata(batch),
      adapter.answerWithMetadata(batch),
    ]);
    expect(r1.latencyMs).toBe(100);
    expect(r2.latencyMs).toBe(10);
  });

  const booleanBatch = new DecisionBatch({
    state: 'Contract test',
    questions: [new DecisionQuestion({id: 'q1', kind: QuestionKind.BOOLEAN, prompt: 'Q?'})],
  });

  function jevReturning(body: unknown, status = 200): JevDecisionAdapter {
    return new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/decisions',
      calibration: new Calibration(1.0),
      fetchImpl: async () => jsonResponse(body, status),
    });
  }

  it('maps HTTP 500 responses to DECISION_BACKEND_ERROR', async () => {
    await expect(
      jevReturning({error: 'overloaded'}, 500).answer(booleanBatch),
    ).rejects.toMatchObject({name: 'DecisionModelError', code: 'DECISION_BACKEND_ERROR'});
  });

  it('rejects zero-sum and empty probability answers instead of fabricating uniform probabilities', async () => {
    for (const entry of [{probabilities: {yes: 0, no: 0}}, {probabilities: {}}, {}]) {
      await expect(jevReturning({answers: {q1: entry}}).answer(booleanBatch)).rejects.toMatchObject(
        {
          name: 'DecisionModelError',
          code: 'DECISION_CONTRACT_ERROR',
        },
      );
    }
  });

  it('derives the complement for single-key boolean probability maps', async () => {
    const [fromYes] = await jevReturning({answers: {q1: {probabilities: {yes: 0.2}}}}).answer(
      booleanBatch,
    );
    expect(fromYes.yes).toBeCloseTo(0.2, 6);
    expect(fromYes.distribution.probabilities.no).toBeCloseTo(0.8, 6);

    const [fromNo] = await jevReturning({answers: {q1: {probabilities: {no: 0.7}}}}).answer(
      booleanBatch,
    );
    expect(fromNo.yes).toBeCloseTo(0.3, 6);
  });

  it('reads scalar score and expected fields for SCORE questions without probabilities', async () => {
    const scoreBatch = new DecisionBatch({
      state: 'Rate fit',
      questions: [
        new DecisionQuestion({
          id: 'fit',
          kind: QuestionKind.SCORE,
          prompt: 'Rate fit',
          options: ['low', 'mid', 'high'],
        }),
      ],
    });
    const [fromScore] = await jevReturning({answers: {fit: {score: 1.5}}}).answer(scoreBatch);
    expect(fromScore.expected).toBeCloseTo(1.5, 6);
    expect(fromScore.distribution.probabilities).toEqual({low: 0, mid: 0.5, high: 0.5});

    const [fromExpected] = await jevReturning({answers: {fit: {expected: 2}}}).answer(scoreBatch);
    expect(fromExpected.expected).toBe(2);
    expect(fromExpected.top()).toEqual(['high', 1]);

    // Usable probabilities take precedence over the scalar.
    const [fromProbs] = await jevReturning({
      answers: {fit: {probabilities: {low: 1, mid: 0, high: 0}, score: 2}},
    }).answer(scoreBatch);
    expect(fromProbs.top()[0]).toBe('low');
  });

  it('rejects step0 completions that lack logprobs for every candidate letter', async () => {
    const responses = [
      {choices: [{text: 'A'}]},
      {choices: [{logprobs: {content: [{top_logprobs: [{token: 'Z', logprob: -0.1}]}]}}]},
    ];
    for (const body of responses) {
      const adapter = new StepZeroLogprobAdapter({
        endpointUrl: 'https://llm.example.com/v1/chat/completions',
        model: 'qwen-test',
        fetchImpl: async () => jsonResponse(body),
      });
      await expect(adapter.answer(booleanBatch)).rejects.toMatchObject({
        name: 'DecisionModelError',
        code: 'DECISION_CONTRACT_ERROR',
      });
    }
  });

  it('auto-detects the Jev wire format from JEV_ENDPOINT_URL', () => {
    const cases = [
      ['https://jev.example.com/v1/systemone', 'systemone'],
      ['https://jev.example.com/v1/systemone/', 'systemone'],
      ['https://jev.example.com/v1beta/decisions', 'gemini_decisions'],
      ['https://jev.example.com/v1/decisions', 'native'],
    ] as const;
    for (const [url, wireFormat] of cases) {
      const recorder = createPlaygroundModel({backend: 'jev', env: {JEV_ENDPOINT_URL: url}});
      expect(recorder.inner).toBeInstanceOf(JevDecisionAdapter);
      expect((recorder.inner as JevDecisionAdapter).wireFormat).toBe(wireFormat);
    }
  });

  it('JevDecisionAdapter systemone format sends state, true/false criteria, and skips single-candidate choices', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fakeFetch: FetchLike = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({
        answers: {
          needs_ui: {noul: 0.9},
        },
      });
    };

    const adapter = new JevDecisionAdapter({
      endpointUrl: 'https://jev.example.com/v1/systemone',
      model: 'sysone-test',
      wireFormat: 'systemone',
      calibration: new Calibration(1.0),
      fetchImpl: fakeFetch,
    });

    const mixedBatch = new DecisionBatch({
      state: 'Show host metrics',
      questions: [
        new DecisionQuestion({
          id: 'needs_ui',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Render UI?',
          context: {yes: 'Metrics dashboard helps', no: 'Plain text suffices'},
        }),
        new DecisionQuestion({
          id: 'only_choice',
          kind: QuestionKind.CHOICE,
          prompt: 'Pick template',
          options: ['host_health'],
          allowNone: false,
        }),
      ],
    });
    const mixedAnswers = await adapter.answer(mixedBatch);

    expect(capturedBodies).toHaveLength(1);
    const body = capturedBodies[0];
    expect(body.state).toBe('Show host metrics');
    expect(body.input).toBeUndefined();
    const wireQuestions = body.questions as Record<string, Record<string, unknown>>;
    expect(Object.keys(wireQuestions)).toEqual(['needs_ui']);
    expect(wireQuestions.needs_ui).toEqual({
      type: 'noul',
      instructions: 'Render UI?',
      criteria: {
        true: 'Metrics dashboard helps',
        false: 'Plain text suffices',
      },
    });
    expect(mixedAnswers).toHaveLength(2);
    expect(mixedAnswers[0].yes).toBeCloseTo(0.9, 6);
    expect(mixedAnswers[1].top()).toEqual(['host_health', 1]);

    // When every question is a single-candidate choice, no HTTP request is sent at all.
    const singleOnlyBatch = new DecisionBatch({
      state: 'Single choice only',
      questions: [
        new DecisionQuestion({
          id: 'only_choice',
          kind: QuestionKind.CHOICE,
          prompt: 'Pick template',
          options: ['host_health'],
          allowNone: false,
        }),
      ],
    });
    const singleAnswers = await adapter.answer(singleOnlyBatch);
    expect(capturedBodies).toHaveLength(1);
    expect(singleAnswers[0].top()).toEqual(['host_health', 1]);
  });

  it('StepZeroLogprobAdapter scores legacy /v1/completions top_logprobs[0], retains max logprob across cases, and ignores non-finite values', async () => {
    let capturedBody: Record<string, unknown> = {};
    let responsePayload: Record<string, unknown> = {};
    const fakeFetch: FetchLike = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return {
        ok: true,
        status: 200,
        json: async () => responsePayload,
      } as Response;
    };

    const adapter = new StepZeroLogprobAdapter({
      endpointUrl: 'https://llm.example.com/v1/completions',
      model: 'qwen-base',
      calibration: new Calibration(1.0),
      fetchImpl: fakeFetch,
    });
    const batch = new DecisionBatch({
      state: 'Pick layout',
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

    // Lowercase 'a' following 'A' with a higher logprob must retain -0.05 rather than overwrite with -2.5 or vice versa.
    responsePayload = {
      choices: [
        {
          logprobs: {
            top_logprobs: [
              {
                A: -2.5,
                ' a ': -0.05,
                B: -1.5,
                C: Number.NaN,
              },
            ],
          },
        },
      ],
    };
    const answers = await adapter.answer(batch);
    expect(typeof capturedBody.prompt).toBe('string');
    expect(capturedBody.messages).toBeUndefined();
    expect(capturedBody.logprobs).toBe(20);
    expect(answers[0].top()[0]).toBe('card');
    expect(answers[0].top()[1]).toBeGreaterThan(0.8);

    // Non-finite logprobs in chat top_logprobs are ignored while finite max is kept.
    const chatAdapter = new StepZeroLogprobAdapter({
      endpointUrl: 'https://llm.example.com/v1/chat/completions',
      model: 'qwen-chat',
      calibration: new Calibration(1.0),
      fetchImpl: async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                logprobs: {
                  content: [
                    {
                      top_logprobs: [
                        {token: 'A', logprob: Number.POSITIVE_INFINITY},
                        {token: 'A', logprob: -0.1},
                        {token: 'a', logprob: -3.0},
                        {token: 'B', logprob: -2.0},
                      ],
                    },
                  ],
                },
              },
            ],
          }),
        }) as Response,
    });
    const chatAnswers = await chatAdapter.answer(batch);
    expect(chatAnswers[0].top()[0]).toBe('card');
    expect(chatAnswers[0].top()[1]).toBeGreaterThan(0.85);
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
    expect(gatedRes.text).toBe('Gated template kept [root, header, delay_notice] and pruned [].');
    const onTimeRes = await agent.handleTurn(session, 'Order ORD-100 is on time');
    expect(onTimeRes.text).toBe('Gated template kept [root, header] and pruned [delay_notice].');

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

  it('emits Lit PlaygroundTurnTrace-compliant trace fields with no undefined numeric values', async () => {
    const agent = new DecisionPlaygroundAgent({
      backend: new PlaygroundMockBackend(),
    });
    await agent.handleTurn('trace-session', '/mode binder');
    const res = await agent.handleTurn('trace-session', 'Show weather for Seattle', {
      pastedPayload: {city: 'Seattle', summary: 'Cloudy, 58°F'},
    });

    const trace = res.trace as Record<string, unknown>;
    expect(trace.schemaVersion).toBe(1);
    expect(trace.turn).toBe(1);
    expect(trace.compare).toBe(false);
    expect(trace.activeMode).toBe('binder');

    const stage1 = trace.stage1 as Record<string, unknown>;
    expect(stage1.source).toBe('pasted_json');
    expect(stage1.model).toBeNull();
    expect(typeof stage1.latencyMs).toBe('number');
    expect(Number.isFinite(stage1.latencyMs)).toBe(true);
    expect(typeof stage1.promptTokens).toBe('number');
    expect(typeof stage1.outputTokens).toBe('number');
    expect(stage1.block).not.toBeNull();
    const block = stage1.block as Record<string, unknown>;
    expect(block.payload).toEqual({city: 'Seattle', summary: 'Cloudy, 58°F'});
    expect(Array.isArray(block.mutablePaths)).toBe(true);
    expect(Array.isArray(block.actions)).toBe(true);

    const candidates = trace.candidates as Array<Record<string, unknown>>;
    expect(candidates).toHaveLength(1);
    const cand = candidates[0];
    expect(cand.llmStage2).toBeNull();

    const metrics = cand.metrics as Record<string, unknown>;
    expect(typeof metrics.totalLatencyMs).toBe('number');
    expect(Number.isFinite(metrics.totalLatencyMs)).toBe(true);
    expect(typeof metrics.decisionLatencyMs).toBe('number');
    expect(typeof metrics.promptTokens).toBe('number');
    expect(typeof metrics.outputTokens).toBe('number');
    expect(metrics.cacheHit).toBe(false);

    const decisionInput = cand.decisionInput as Record<string, unknown>;
    expect(decisionInput).not.toBeNull();
    expect('wireRequest' in decisionInput).toBe(true);
    expect(decisionInput.wireRequest).toBeNull();
    expect(decisionInput.cacheHit).toBe(false);
    expect(decisionInput.shapeSignature).toBeNull();
    expect(typeof decisionInput.contextJson).toBe('string');

    const decisionOutput = cand.decisionOutput as Record<string, unknown>;
    expect(decisionOutput).not.toBeNull();
    expect(typeof decisionOutput.confidence).toBe('number');
    expect(Number.isFinite(decisionOutput.confidence)).toBe(true);
    expect(decisionOutput.fitScore).toBeNull();
    expect(typeof decisionOutput.operation).toBe('string');
    expect(Array.isArray(decisionOutput.rawAnswers)).toBe(true);
    expect((decisionOutput.rawAnswers as unknown[]).length).toBeGreaterThan(0);

    const wireOutput = cand.wireOutput as Record<string, unknown>;
    expect(typeof wireOutput.operation).toBe('string');
    expect(typeof wireOutput.decompiledExpress).toBe('string');
  });

  it('isolates /backend switches per session, catches errors, prevents RecordingBackend leaks, and enforces LRU session cap', async () => {
    const passedRecorder = new RecordingBackend(new PlaygroundMockBackend());
    const agent = new DecisionPlaygroundAgent({
      backend: passedRecorder,
      env: {GEMINI_API_KEY: 'dummy'},
      maxSessions: 2,
    });

    // Running turns must NOT accumulate calls on the passed-in RecordingBackend.
    await agent.handleTurn('s1', 'Show weather forecast');
    await agent.handleTurn('s1', 'Show incident status');
    expect(passedRecorder.calls).toHaveLength(0);

    // /backend error handling: missing JEV_ENDPOINT_URL returns friendly message instead of throwing.
    const failedSwitch = await agent.handleTurn('s1', '/backend jev');
    expect(failedSwitch.text).toContain('Failed to switch');
    expect(failedSwitch.text).toContain('JEV_ENDPOINT_URL');

    // Session isolation: switching s1 to gemini leaves s2 on mock.
    const switched = await agent.handleTurn('s1', '/backend gemini');
    expect(switched.text).toContain('gemini');
    const helpS1 = await agent.handleTurn('s1', '/help');
    const helpS2 = await agent.handleTurn('s2', '/help');
    expect(helpS1.text).toContain('`gemini`');
    expect(helpS2.text).toContain('`mock`');
    expect(agent.sessionCount).toBe(2);

    // LRU eviction: touching s1 makes s2 oldest; adding s3 evicts s2.
    await agent.handleTurn('s1', '/help');
    await agent.handleTurn('s3', '/help');
    expect(agent.sessionCount).toBe(2);
    // s1 still retains its gemini backend; s2 was evicted and recreated with default mock.
    expect((await agent.handleTurn('s1', '/help')).text).toContain('`gemini`');
  });

  it('handles concurrent sessions without cross-session interference', async () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    await Promise.all([
      agent.handleTurn('conc-a', '/mode binder'),
      agent.handleTurn('conc-b', '/mode gated'),
    ]);
    const [resA, resB] = await Promise.all([
      agent.handleTurn('conc-a', 'Show weather for Seattle'),
      agent.handleTurn('conc-b', 'Order ORD-100 is delayed'),
    ]);
    expect(resA.mode).toBe(RenderMode.BINDER);
    expect(resB.mode).toBe(RenderMode.GATED);
  });

  it('handles /budget values, clearing, and invalid input', async () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    expect((await agent.handleTurn('budget', '/budget 250')).text).toBe(
      'Set latency budget to 250 ms.',
    );
    expect((await agent.handleTurn('budget', '/budget abc')).text).toContain(
      "Invalid budget 'abc'",
    );
    expect((await agent.handleTurn('budget', '/budget -5')).text).toContain('Invalid budget');
    expect((await agent.handleTurn('budget', '/budget off')).text).toBe('Cleared latency budget.');
    expect((await agent.handleTurn('budget', '/budget')).text).toBe('Cleared latency budget.');
  });

  it('redacts secret-looking fields from trace payloads', async () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    await agent.handleTurn('redact', '/mode binder');
    const res = await agent.handleTurn('redact', 'Show weather for Seattle');
    const stage1 = res.trace.stage1 as {source: string; block: {payload: Record<string, unknown>}};
    expect(stage1.source).toBe('direct_tool');
    expect(stage1.block.payload).toEqual({city: 'Seattle', summary: 'Light rain, 62°F'});
    expect(JSON.stringify(res.trace)).not.toContain('redacted-secret');

    const actionRes = agent.handleClientAction('redact', {
      name: 'refresh',
      context: {city: 'Seattle', access_token: 'tok-123'},
    });
    expect(JSON.stringify(actionRes.trace)).not.toContain('tok-123');
  });

  it('emits Lit DecisionOutputStage stage values', async () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    const stageOf = (res: {trace: Record<string, unknown>}) =>
      (res.trace.candidates as Array<{decisionOutput: {stage: string}}>)[0].decisionOutput.stage;

    await agent.handleTurn('stage', '/mode binder');
    expect(stageOf(await agent.handleTurn('stage', 'Show weather for Seattle'))).toBe(
      'template_select',
    );
    await agent.handleTurn('stage', '/mode rpc');
    expect(
      stageOf(
        await agent.handleTurn('stage', 'The checkout button returns HTTP 500 for coupon SAVE20.'),
      ),
    ).toBe('archetype');
    expect(stageOf(await agent.handleTurn('stage', 'broken'))).toBe('abstain_fallback');
  });

  it('returns structured error results with error traces for decision backend failures', async () => {
    const failingBackend = {
      backendKind: 'mock' as const,
      modelId: 'failing-mock',
      asModel: () => async () => {
        throw new DecisionModelError('backend unavailable', {code: 'DECISION_BACKEND_ERROR'});
      },
    };
    const agent = new DecisionPlaygroundAgent({backend: failingBackend});

    const cascadeRes = await agent.handleTurn('err', 'Show weather forecast');
    expect(cascadeRes.text).toContain('Decision turn failed in `cascade` mode');
    expect(cascadeRes.text).toContain('DECISION_BACKEND_ERROR');
    const [candidate] = cascadeRes.trace.candidates as Array<{ok: boolean; error: string | null}>;
    expect(candidate.ok).toBe(false);
    expect(candidate.error).toContain('backend unavailable');
    expect((await agent.handleTurn('err', '/trace')).text).toContain('"ok": false');

    // RPC predicates surface model failures as A2uiRpcError, which is also reported structurally.
    await agent.handleTurn('err', '/mode rpc');
    const rpcRes = await agent.handleTurn('err', 'The checkout button returns HTTP 500.');
    expect(rpcRes.text).toContain('Decision turn failed in `rpc` mode');
    expect(rpcRes.text).toContain('EXECUTION_ERROR');
  });

  it('validates RPC function names and args and keeps per-call answers in the trace', async () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    const rpcCall = (functionCallId: string, name: string, args: unknown) => ({
      version: '1.0',
      callAgentFunction: {
        surfaceId: 's1',
        functionCallId,
        callFunction: {'@call': name, args},
      },
    });
    const res = await agent.handleRpcMessages('rpc', [
      rpcCall('ok-1', 'is_actionable_report', {value: 'Checkout fails with HTTP 500 on SAVE20.'}),
      rpcCall('ok-2', 'is_actionable_report', {value: 'broken'}),
      rpcCall('bad-name', 'delete_everything', {value: 'x'}),
      rpcCall('bad-args', 'is_actionable_report', {value: 42}),
    ]);
    const responses = res.messages.map(
      m => (m as unknown as {agentFunctionResponse: Record<string, unknown>}).agentFunctionResponse,
    );
    expect(responses).toEqual([
      {surfaceId: 's1', functionCallId: 'ok-1', value: true},
      {surfaceId: 's1', functionCallId: 'ok-2', value: false},
      {
        surfaceId: 's1',
        functionCallId: 'bad-name',
        error: expect.objectContaining({code: 'UNKNOWN_FUNCTION'}),
      },
      {
        surfaceId: 's1',
        functionCallId: 'bad-args',
        error: expect.objectContaining({code: 'INVALID_FUNCTION_CALL'}),
      },
    ]);

    const [candidate] = res.trace.candidates as Array<{
      decisionOutput: {records: Array<{questionId: string; outcome: string}>};
    }>;
    expect(candidate.decisionOutput.records.map(r => r.outcome)).toEqual(['pass', 'fail']);
  });

  it('redacts secret keys in handleClientAction result.text as well as trace', () => {
    const agent = new DecisionPlaygroundAgent({backend: new PlaygroundMockBackend()});
    const res = agent.handleClientAction('action-redact', {
      name: 'save_settings',
      surfaceId: 'settings_card',
      context: {
        region: 'us-west-2',
        apiKey: 'sk_live_super_secret_12345',
        token: 'tok_secret_67890',
      },
    });
    expect(res.text).toContain('save_settings');
    expect(res.text).toContain('us-west-2');
    expect(res.text).not.toContain('sk_live_super_secret_12345');
    expect(res.text).not.toContain('tok_secret_67890');
    const serializedTrace = JSON.stringify(res.trace);
    expect(serializedTrace).not.toContain('sk_live_super_secret_12345');
    expect(serializedTrace).not.toContain('tok_secret_67890');
  });

  it('publishes a terminal failed status before eventBus.finished() when execution throws', async () => {
    class ExplodingAgent extends DecisionPlaygroundAgent {
      override async handleTurn(): Promise<never> {
        throw new Error('boom');
      }
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const executor = new DecisionPlaygroundExecutor(new ExplodingAgent());
    const events: Array<Record<string, unknown> | 'finished'> = [];
    const eventBus = {
      publish: (event: Record<string, unknown>) => events.push(event),
      finished: () => events.push('finished'),
    };
    await executor.execute(
      {
        taskId: 't1',
        contextId: 'c1',
        userMessage: {
          kind: 'message',
          messageId: 'm1',
          role: 'user',
          parts: [{kind: 'text', text: 'Trigger failure'}],
        },
      } as never,
      eventBus as never,
    );
    consoleError.mockRestore();

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({kind: 'task', id: 't1'});
    expect(events[1]).toMatchObject({
      kind: 'status-update',
      taskId: 't1',
      final: true,
      status: {
        state: 'failed',
        message: {parts: [{kind: 'text', text: 'Agent execution error: boom'}]},
      },
    });
    expect(events[2]).toBe('finished');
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
    // Without metadata.a2uiPlaygroundInspector, trace is omitted by default.
    expect(
      sendJson.result.status.message.parts.some(
        p => p.metadata?.mimeType === PLAYGROUND_TRACE_MIME_TYPE,
      ),
    ).toBe(false);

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
    expect(A2UI_MIME_TYPE).toBe('application/a2ui+json');
    expect(sseBody).toContain(A2UI_MIME_TYPE);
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

    // 5. v1.0 client action DataPart is handled explicitly
    const actionResp = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '4',
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            messageId: 'm4',
            role: 'user',
            contextId: 'ctx-http',
            metadata: {a2uiPlaygroundInspector: true},
            parts: [
              {
                kind: 'data',
                data: {
                  version: '1.0',
                  action: {
                    name: 'refresh_weather',
                    surfaceId: 'binder_1',
                    context: {city: 'Portland'},
                  },
                },
              },
            ],
          },
        },
      }),
    });
    expect(actionResp.status).toBe(200);
    const actionJson = (await actionResp.json()) as {
      result: {
        status: {
          message: {
            parts: Array<{kind: string; text?: string; metadata?: {mimeType?: string}}>;
          };
        };
      };
    };
    expect(actionJson.result.status.message.parts[0].text).toContain('refresh_weather');
    expect(
      actionJson.result.status.message.parts.some(
        p => p.metadata?.mimeType === PLAYGROUND_TRACE_MIME_TYPE,
      ),
    ).toBe(true);
  });

  it('enforces CORS allowlist and returns JSON-RPC -32700 on malformed JSON', async () => {
    const {app} = createApp({port: 0});
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const {port} = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Allowed localhost origin gets explicit methods & headers (no wildcard or reflected arbitrary header).
    const allowedPreflight = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Access-Control-Request-Headers': 'X-Evil-Header',
      },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe(
      'http://127.0.0.1:5173',
    );
    expect(allowedPreflight.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    expect(allowedPreflight.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Accept, Authorization, X-A2A-Extensions',
    );

    const a2aExtensionPreflight = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Headers': 'Content-Type, X-A2A-Extensions',
      },
    });
    expect(a2aExtensionPreflight.status).toBe(204);
    expect(a2aExtensionPreflight.headers.get('access-control-allow-headers')).toContain(
      'X-A2A-Extensions',
    );

    // Disallowed origin is rejected without CORS headers.
    const rejectedPreflight = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'OPTIONS',
      headers: {Origin: 'https://evil.example.com'},
    });
    expect(rejectedPreflight.status).toBe(403);
    expect(rejectedPreflight.headers.get('access-control-allow-origin')).toBeNull();

    // Malformed JSON returns JSON-RPC -32700 Parse error.
    const badJsonResp = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: '{"jsonrpc": "2.0", broken',
    });
    expect(badJsonResp.status).toBe(400);
    const badJson = (await badJsonResp.json()) as {
      jsonrpc: string;
      id: null;
      error: {code: number; message: string};
    };
    expect(badJson.jsonrpc).toBe('2.0');
    expect(badJson.id).toBeNull();
    expect(badJson.error.code).toBe(-32700);

    // Disallowed origins are rejected on every method, so POSTs never reach the agent.
    const rejectedPost = await fetch(`${baseUrl}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: 'https://evil.example.com'},
      body: JSON.stringify({jsonrpc: '2.0', id: '1', method: 'message/send', params: {}}),
    });
    expect(rejectedPost.status).toBe(403);
    expect(rejectedPost.headers.get('access-control-allow-origin')).toBeNull();

    const rejectedGet = await fetch(`${baseUrl}/.well-known/agent-card.json`, {
      headers: {Origin: 'https://evil.example.com'},
    });
    expect(rejectedGet.status).toBe(403);

    const allowedGet = await fetch(`${baseUrl}/.well-known/agent-card.json`, {
      headers: {Origin: 'http://localhost:5173'},
    });
    expect(allowedGet.status).toBe(200);
    expect(allowedGet.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(allowedGet.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('reports a failed task over HTTP when a turn throws unexpectedly', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const explodingBackend = {
      backendKind: 'mock' as const,
      modelId: 'exploding-mock',
      asModel: () => {
        throw new Error('boom');
      },
    };
    const {app} = createApp({port: 0, backend: explodingBackend});
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const {port} = server.address() as AddressInfo;

    const resp = await fetch(`http://127.0.0.1:${port}/a2a/json-rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'fail-1',
        method: 'message/send',
        params: {
          message: {
            kind: 'message',
            messageId: 'm-fail',
            role: 'user',
            contextId: 'ctx-fail',
            parts: [{kind: 'text', text: 'Show weather forecast'}],
          },
        },
      }),
    });
    consoleError.mockRestore();

    expect(resp.status).toBe(200);
    const json = (await resp.json()) as {
      result: {kind: string; status: {state: string; message: {parts: Array<{text?: string}>}}};
    };
    expect(json.result.kind).toBe('task');
    expect(json.result.status.state).toBe('failed');
    expect(json.result.status.message.parts[0].text).toBe('Agent execution error: boom');
  });
});

describe('BoundedTaskStore', () => {
  const task = (id: string) =>
    ({
      kind: 'task',
      id,
      contextId: 'ctx',
      status: {state: 'submitted'},
    }) as const;

  it('evicts the least recently used task once maxTasks is exceeded', async () => {
    const store = new BoundedTaskStore(2);
    await store.save(task('a'));
    await store.save(task('b'));
    // Loading `a` refreshes its recency, so `b` becomes the eviction candidate.
    expect(await store.load('a')).toMatchObject({id: 'a'});
    await store.save(task('c'));
    expect(store.size).toBe(2);
    expect(await store.load('b')).toBeUndefined();
    expect(await store.load('a')).toMatchObject({id: 'a'});
    expect(await store.load('c')).toMatchObject({id: 'c'});
  });

  it('defaults to 1000 tasks and rejects invalid caps', () => {
    expect(new BoundedTaskStore().maxTasks).toBe(1000);
    expect(() => new BoundedTaskStore(0)).toThrow(RangeError);
    expect(() => new BoundedTaskStore(1.5)).toThrow(RangeError);
  });
});
