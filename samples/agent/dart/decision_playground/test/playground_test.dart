// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// ignore_for_file: experimental_member_use

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_decision_playground/adapters.dart';
import 'package:a2ui_decision_playground/agent.dart';
import 'package:a2ui_decision_playground/server.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

final class _DelayedTrackingBackend implements PlaygroundBackend {
  _DelayedTrackingBackend(
    this.backendKind, {
    required this.modelId,
    required this.gate,
  });

  @override
  final String backendKind;

  @override
  final String modelId;

  @override
  String? get endpointUrl => null;

  final Completer<void> gate;
  final PlaygroundMockBackend _delegate = PlaygroundMockBackend();
  int activeCalls = 0;
  int totalCalls = 0;
  bool closed = false;
  bool closedWhileInFlight = false;

  @override
  Future<BackendCallResult> callWithMetadata(DecisionBatch batch) async {
    activeCalls++;
    totalCalls++;
    try {
      await gate.future;
      if (closed) closedWhileInFlight = true;
      return await _delegate.callWithMetadata(batch);
    } finally {
      activeCalls--;
    }
  }

  @override
  Future<List<DecisionAnswer>> call(DecisionBatch batch) async =>
      (await callWithMetadata(batch)).answers;

  @override
  void close() {
    if (activeCalls > 0) closedWhileInFlight = true;
    closed = true;
  }
}

void main() {
  group('HTTP Decision Adapters', () {
    test('GeminiDecisionAdapter serializes /v1beta/decisions wire format with '
        'q_\$idx IDs and parses answers with per-call latency', () async {
      Map<String, Object?>? capturedBody;
      Map<String, String>? capturedHeaders;
      final mockClient = MockClient((http.Request req) async {
        capturedBody = (jsonDecode(req.body) as Map).cast<String, Object?>();
        capturedHeaders = req.headers;
        return http.Response(
          jsonEncode({
            'latency_ms': 12.5,
            'answers': {
              'q_0': {'noul': 0.91},
              'q_1': {
                'probabilities': {'host_health': 0.85, 'none': 0.15},
              },
            },
          }),
          200,
        );
      });

      final adapter = GeminiDecisionAdapter(
        apiKey: 'test-gemini-key',
        client: mockClient,
      );
      final batch = DecisionBatch(
        state: 'Show host health',
        questions: [
          DecisionQuestion(
            id: 'q_bool',
            kind: QuestionKind.boolean,
            prompt: 'Needs UI?',
            context: const {'yes': 'Visual UI helps', 'no': 'Plain text'},
            allowNone: false,
          ),
          DecisionQuestion(
            id: 'q_choice',
            kind: QuestionKind.choice,
            prompt: 'Pick template',
            options: const ['host_health'],
            optionTexts: const ['Host health dashboard'],
            allowNone: true,
          ),
        ],
      );

      final BackendCallResult callResult = await adapter.callWithMetadata(
        batch,
      );
      final List<DecisionAnswer> answers = callResult.answers;
      expect(capturedHeaders?['x-goog-api-key'], 'test-gemini-key');
      expect(capturedBody?['model'], defaultGeminiDecisionModel);
      expect(capturedBody?['input'], 'Show host health');
      final Map<String, Object?> wireQs = (capturedBody!['questions']! as Map)
          .cast<String, Object?>();
      expect(wireQs.keys, containsAll(['q_0', 'q_1']));
      final Map<String, Object?> boolQ = (wireQs['q_0']! as Map)
          .cast<String, Object?>();
      expect(boolQ['type'], 'noul');
      expect(
        (boolQ['criteria']! as Map)['true_description'],
        'Visual UI helps',
      );
      expect(answers.length, 2);
      expect(answers[0].questionId, 'q_bool');
      expect(answers[0].yes, closeTo(0.91, 1e-6));
      expect(answers[1].questionId, 'q_choice');
      expect(answers[1].top().$1, 'host_health');
      expect(callResult.serverLatencyMs, 12.5);
    });

    test('GeminiDecisionAdapter and SystemOne short-circuit HTTP when '
        'wireQuestions is empty', () async {
      var httpCalls = 0;
      final mockClient = MockClient((http.Request req) async {
        httpCalls++;
        return http.Response('{}', 500);
      });
      final singleChoiceBatch = DecisionBatch(
        state: 'Single option',
        questions: [
          DecisionQuestion(
            id: 'only_one',
            kind: QuestionKind.choice,
            prompt: 'Pick one',
            options: const ['host_health'],
            allowNone: false,
          ),
        ],
      );

      final gemini = GeminiDecisionAdapter(client: mockClient);
      final List<DecisionAnswer> geminiAnswers = await gemini(
        singleChoiceBatch,
      );
      expect(httpCalls, 0);
      expect(geminiAnswers.single.top().$1, 'host_health');
      expect(geminiAnswers.single.top().$2, 1.0);

      final sysOne = JevDecisionAdapter(
        'https://sysone.example/v1/systemone',
        modelId: 'sys-1',
        wireFormat: DecisionWireFormat.systemOne,
        client: mockClient,
      );
      final List<DecisionAnswer> sysAnswers = await sysOne(singleChoiceBatch);
      expect(httpCalls, 0);
      expect(sysAnswers.single.top().$1, 'host_health');
    });

    test(
      'adapters validate endpoint URLs, maxLogprobs, and timeoutSeconds',
      () {
        for (final badUrl in [
          '',
          'not-a-url',
          'ftp://example.com/v1',
          'https:///missing-host',
        ]) {
          expect(
            () => JevDecisionAdapter(badUrl, modelId: 'm'),
            throwsArgumentError,
          );
          expect(
            () => StepZeroLogprobAdapter(badUrl, modelId: 'm'),
            throwsArgumentError,
          );
        }
        expect(
          () => JevDecisionAdapter(
            'https://jev.example/v1',
            modelId: 'm',
            timeoutSeconds: 0,
          ),
          throwsArgumentError,
        );
        expect(
          () => StepZeroLogprobAdapter(
            'https://llm.example/v1/completions',
            modelId: 'm',
            maxLogprobs: 0,
          ),
          throwsArgumentError,
        );
        expect(
          () => StepZeroLogprobAdapter(
            'https://llm.example/v1/completions',
            modelId: 'm',
            maxLogprobs: 21,
          ),
          throwsArgumentError,
        );
        for (final double badTimeout in [
          0.0,
          -1.0,
          double.nan,
          double.infinity,
        ]) {
          expect(
            () => StepZeroLogprobAdapter(
              'https://llm.example/v1/completions',
              modelId: 'm',
              timeoutSeconds: badTimeout,
            ),
            throwsArgumentError,
          );
        }
      },
    );

    test('adapters wrap HTTP, timeout, transport, and invalid JSON errors in '
        'DecisionModelError', () async {
      final batch = DecisionBatch(
        state: 'Check cpu',
        questions: [
          DecisionQuestion(
            id: 'q1',
            kind: QuestionKind.boolean,
            prompt: 'Needs UI?',
            allowNone: false,
          ),
        ],
      );

      final httpErrClient = MockClient(
        (_) async => http.Response('server error', 502),
      );
      final invalidJsonClient = MockClient(
        (_) async => http.Response('not-json', 200),
      );
      final transportErrClient = MockClient(
        (_) async => throw const SocketException('connection refused'),
      );
      final timeoutClient = MockClient((_) async {
        await Future<void>.delayed(const Duration(milliseconds: 200));
        return http.Response('{}', 200);
      });

      for (final PlaygroundBackend adapter in [
        JevDecisionAdapter(
          'https://jev.example/v1',
          modelId: 'jev',
          client: httpErrClient,
        ),
        StepZeroLogprobAdapter(
          'https://llm.example/v1/completions',
          modelId: 'gpt',
          client: httpErrClient,
        ),
      ]) {
        await expectLater(
          adapter(batch),
          throwsA(
            isA<DecisionModelError>().having(
              (DecisionModelError e) => e.errorCode,
              'errorCode',
              DecisionErrorCode.decisionBackendError,
            ),
          ),
        );
      }

      for (final PlaygroundBackend adapter in [
        JevDecisionAdapter(
          'https://jev.example/v1',
          modelId: 'jev',
          client: invalidJsonClient,
        ),
        StepZeroLogprobAdapter(
          'https://llm.example/v1/completions',
          modelId: 'gpt',
          client: invalidJsonClient,
        ),
      ]) {
        await expectLater(
          adapter(batch),
          throwsA(
            isA<DecisionModelError>().having(
              (DecisionModelError e) => e.errorCode,
              'errorCode',
              DecisionErrorCode.decisionContractError,
            ),
          ),
        );
      }

      for (final PlaygroundBackend adapter in [
        JevDecisionAdapter(
          'https://jev.example/v1',
          modelId: 'jev',
          client: transportErrClient,
        ),
        StepZeroLogprobAdapter(
          'https://llm.example/v1/completions',
          modelId: 'gpt',
          client: transportErrClient,
        ),
      ]) {
        await expectLater(
          adapter(batch),
          throwsA(
            isA<DecisionModelError>().having(
              (DecisionModelError e) => e.errorCode,
              'errorCode',
              DecisionErrorCode.decisionBackendError,
            ),
          ),
        );
      }

      for (final PlaygroundBackend adapter in [
        JevDecisionAdapter(
          'https://jev.example/v1',
          modelId: 'jev',
          timeoutSeconds: 0.02,
          client: timeoutClient,
        ),
        StepZeroLogprobAdapter(
          'https://llm.example/v1/completions',
          modelId: 'gpt',
          timeoutSeconds: 0.02,
          client: timeoutClient,
        ),
      ]) {
        await expectLater(
          adapter(batch),
          throwsA(
            isA<DecisionModelError>().having(
              (DecisionModelError e) => e.errorCode,
              'errorCode',
              DecisionErrorCode.decisionTimeout,
            ),
          ),
        );
      }
    });

    test(
      'StepZeroLogprobAdapter normalizes lowercase and whitespace tokens',
      () async {
        final chatClient = MockClient((http.Request req) async {
          return http.Response(
            jsonEncode({
              'choices': [
                {
                  'logprobs': {
                    'content': [
                      {
                        'top_logprobs': [
                          {'token': ' a ', 'logprob': -0.05},
                          {'token': ' b', 'logprob': -3.0},
                        ],
                      },
                    ],
                  },
                },
              ],
            }),
            200,
          );
        });
        final adapter = StepZeroLogprobAdapter(
          'https://llm.example/v1/chat/completions',
          modelId: 'gpt-4o-mini',
          client: chatClient,
        );
        final batch = DecisionBatch(
          state: 'Show metrics',
          questions: [
            DecisionQuestion(
              id: 'gate:needs_ui',
              kind: QuestionKind.boolean,
              prompt: 'Needs UI?',
              allowNone: false,
            ),
          ],
        );
        final List<DecisionAnswer> answers = await adapter(batch);
        expect(answers.single.yes, greaterThan(0.9));
      },
    );

    test(
      'JevDecisionAdapter serializes native and systemOne wire formats',
      () async {
        Map<String, Object?>? nativeBody;
        final nativeClient = MockClient((http.Request req) async {
          nativeBody = (jsonDecode(req.body) as Map).cast<String, Object?>();
          return http.Response(
            jsonEncode({
              'answers': [
                {
                  'id': 'q1',
                  'probabilities': {'yes': 0.8, 'no': 0.2},
                  'top_logit_margin': 1.4,
                },
              ],
            }),
            200,
          );
        });

        final nativeAdapter = JevDecisionAdapter(
          'https://jev.example/v1/decide',
          modelId: 'jev-v1',
          bearerToken: 'secret-token',
          client: nativeClient,
        );
        final batch = DecisionBatch(
          state: 'Check cpu',
          questions: [
            DecisionQuestion(
              id: 'q1',
              kind: QuestionKind.boolean,
              prompt: 'Show chart?',
              context: const {'yes': 'Yes', 'no': 'No'},
              allowNone: false,
            ),
          ],
        );
        final List<DecisionAnswer> nativeAnswers = await nativeAdapter(batch);
        expect((nativeBody!['shared_context']! as Map)['state'], 'Check cpu');
        expect(nativeAnswers.single.yes, closeTo(0.8, 1e-6));
        expect(nativeAnswers.single.distribution.topLogitMargin, 1.4);

        final sysOneAdapter = JevDecisionAdapter(
          'https://sysone.example/v1/systemone',
          modelId: 'sys-1',
          wireFormat: DecisionWireFormat.systemOne,
          client: nativeClient,
        );
        final Map<String, Object?> sysOnePayload = sysOneAdapter
            .buildWirePayload(batch);
        expect(sysOnePayload['state'], 'Check cpu');
        final Map<String, Object?> sysOneQ =
            ((sysOnePayload['questions']! as Map)['q1']! as Map)
                .cast<String, Object?>();
        expect((sysOneQ['criteria']! as Map)['true'], 'Yes');
      },
    );

    test(
      'StepZeroLogprobAdapter scores /v1/completions and /v1/chat/completions',
      () async {
        final completionsClient = MockClient((http.Request req) async {
          final Map<String, Object?> body = (jsonDecode(req.body) as Map)
              .cast<String, Object?>();
          expect(body['max_tokens'], 1);
          expect(body.containsKey('prompt'), isTrue);
          return http.Response(
            jsonEncode({
              'choices': [
                {
                  'logprobs': {
                    'top_logprobs': [
                      {'A': -0.1, 'B': -2.5},
                    ],
                  },
                },
              ],
            }),
            200,
          );
        });

        final compAdapter = StepZeroLogprobAdapter(
          'https://llm.example/v1/completions',
          modelId: 'gpt-4o-mini',
          client: completionsClient,
        );
        final batch = DecisionBatch(
          state: 'Show metrics',
          questions: [
            DecisionQuestion(
              id: 'gate:needs_ui',
              kind: QuestionKind.boolean,
              prompt: 'Needs UI?',
              allowNone: false,
            ),
          ],
        );
        final List<DecisionAnswer> compAnswers = await compAdapter(batch);
        expect(compAnswers.single.yes, greaterThan(0.85));

        final chatClient = MockClient((http.Request req) async {
          final Map<String, Object?> body = (jsonDecode(req.body) as Map)
              .cast<String, Object?>();
          expect(body['logprobs'], isTrue);
          expect(body['messages'], isA<List<Object?>>());
          return http.Response(
            jsonEncode({
              'choices': [
                {
                  'logprobs': {
                    'content': [
                      {
                        'top_logprobs': [
                          {'token': 'A', 'logprob': -2.2},
                          {'token': 'B', 'logprob': -0.05},
                        ],
                      },
                    ],
                  },
                },
              ],
            }),
            200,
          );
        });

        final chatAdapter = StepZeroLogprobAdapter(
          'https://llm.example/v1/chat/completions',
          modelId: 'gpt-4o-mini',
          client: chatClient,
        );
        final List<DecisionAnswer> chatAnswers = await chatAdapter(batch);
        expect(chatAnswers.single.yes, lessThan(0.2));
      },
    );

    test(
      'RecordingBackend records calls and createPlaygroundModel works',
      () async {
        final PlaygroundBackend mock = createPlaygroundModel(
          backendKind: 'mock',
        );
        final recorder = RecordingBackend(mock);
        final batch = DecisionBatch(
          state: 'What is the capital of France?',
          questions: [
            DecisionQuestion(
              id: 'gate:needs_ui',
              kind: QuestionKind.boolean,
              prompt: 'Needs UI?',
              allowNone: false,
            ),
          ],
        );
        final List<DecisionAnswer> answers = await recorder(batch);
        expect(answers.single.yes, lessThan(0.5));
        expect(recorder.calls.length, 1);
        expect(recorder.calls.single.batch.state, batch.state);
        expect(recorder.backendKind, 'mock');
        recorder.close();
      },
    );
  });

  group('PlaygroundAgent modes and slash commands', () {
    late PlaygroundAgent agent;

    setUp(() {
      agent = PlaygroundAgent();
    });

    tearDown(() {
      agent.close();
    });

    test(
      'handles /mode, /backend, /budget, /help, and /trace commands',
      () async {
        final PlaygroundTurnResult modeRes = await agent.handleTextTurn(
          '/mode binder',
          contextId: 'ctx-1',
        );
        expect(modeRes.mode, PlaygroundMode.binder);
        expect(modeRes.text, contains('binder'));

        final PlaygroundTurnResult backendRes = await agent.handleTextTurn(
          '/backend mock',
          contextId: 'ctx-1',
        );
        expect(backendRes.backendKind, 'mock');
        expect(backendRes.text, contains('playground-mock'));

        final PlaygroundTurnResult budgetRes = await agent.handleTextTurn(
          '/budget 250',
          contextId: 'ctx-1',
        );
        expect(budgetRes.text, contains('250 ms'));

        final PlaygroundTurnResult helpRes = await agent.handleTextTurn(
          '/help',
          contextId: 'ctx-1',
        );
        expect(helpRes.text, contains('Active mode: `binder`'));
        expect(helpRes.text, contains('Latency budget: `250 ms`'));
      },
    );

    test(
      'cascade mode routes factual queries to text_only and dashboards to UI',
      () async {
        final PlaygroundTurnResult textRes = await agent.handleTextTurn(
          'What is the capital of France?',
          contextId: 'ctx-cascade',
          includeTrace: true,
        );
        expect(textRes.trace?['schemaVersion'], 1);
        expect(textRes.text, 'needs_ui_below_threshold');

        final PlaygroundTurnResult uiRes = await agent.handleTextTurn(
          'Show host_health dashboard for prod-1',
          contextId: 'ctx-cascade',
          includeTrace: true,
        );
        expect(uiRes.messages, isNotEmpty);
        expect(uiRes.trace?['activeMode'], 'cascade');
      },
    );

    test('binder mode binds /tool host and redacts secret apiKey', () async {
      final PlaygroundTurnResult res = await agent.handleTextTurn(
        '/tool host',
        contextId: 'ctx-binder',
        includeTrace: true,
      );
      expect(res.messages, isNotEmpty);
      final String encoded = jsonEncode(res.messages);
      expect(encoded, contains('prod-1'));
      expect(encoded, isNot(contains('sk_demo_')));
      expect(res.trace?['activeMode'], 'binder');
    });

    test('rpc mode renders form and evaluates callAgentFunction '
        'predicate', () async {
      await agent.handleTextTurn('/mode rpc', contextId: 'ctx-rpc');
      final PlaygroundTurnResult formRes = await agent.handleTextTurn(
        'App crashes on checkout',
        contextId: 'ctx-rpc',
      );
      expect(
        jsonEncode(formRes.messages),
        contains('is_actionable_bug_report'),
      );

      final PlaygroundTurnResult rpcPass = await agent.handleRpcMessages(
        [
          {
            'version': '1.0',
            'callAgentFunction': {
              'surfaceId': 'rpc_form_1',
              'functionCallId': 'call-1',
              'callFunction': {
                '@call': 'is_actionable_bug_report',
                'args': {
                  'value':
                      'Steps to reproduce: open checkout, submit cart, '
                      '503 error',
                },
              },
            },
          },
        ],
        contextId: 'ctx-rpc',
        includeTrace: true,
      );
      final Map<String, Object?> resp =
          (rpcPass.messages.single['agentFunctionResponse']! as Map)
              .cast<String, Object?>();
      expect(resp['functionCallId'], 'call-1');
      expect(resp['value'], isTrue);
      expect(rpcPass.trace?['activeMode'], 'rpc');
    });

    test('gated mode evaluates boolean gate and variant selection', () async {
      await agent.handleTextTurn('/mode gated', contextId: 'ctx-gated');
      final PlaygroundTurnResult res = await agent.handleTextTurn(
        'Show degraded critical host status',
        contextId: 'ctx-gated',
        includeTrace: true,
      );
      expect(res.messages, isNotEmpty);
      expect(res.text, contains('rollback_banner'));
      expect(res.text, contains('badge_critical'));
      expect(res.text, isNot(contains('badge_healthy')));
      expect(res.trace?['activeMode'], 'gated');
    });

    test(
      'prose mode upgrades grounded record and abstains on generic advice',
      () async {
        await agent.handleTextTurn('/mode prose', contextId: 'ctx-prose');
        final PlaygroundTurnResult upgraded = await agent.handleTextTurn(
          'Order ORD-8492 via Courier Express is Out for delivery.',
          contextId: 'ctx-prose',
          includeTrace: true,
        );
        expect(upgraded.text, 'Upgraded prose');
        expect(jsonEncode(upgraded.messages), contains('ORD-8492'));

        final PlaygroundTurnResult abstained = await agent.handleTextTurn(
          'Always write clear unit tests for your software.',
          contextId: 'ctx-prose',
          includeTrace: true,
        );
        expect(abstained.text, contains('gate'));
      },
    );

    test(
      'handles /backend, /mode, /budget, and /tool error paths cleanly',
      () async {
        final PlaygroundTurnResult badMode = await agent.handleTextTurn(
          '/mode nonexistent',
          contextId: 'ctx-err',
        );
        expect(badMode.text, contains("Unknown mode 'nonexistent'"));

        final PlaygroundTurnResult badBackend = await agent.handleTextTurn(
          '/backend nonexistent',
          contextId: 'ctx-err',
        );
        expect(badBackend.text, contains("Unknown backend 'nonexistent'"));

        final PlaygroundTurnResult badBudgetNeg = await agent.handleTextTurn(
          '/budget -50',
          contextId: 'ctx-err',
        );
        expect(badBudgetNeg.text, contains('Expected positive milliseconds'));

        final PlaygroundTurnResult badBudgetText = await agent.handleTextTurn(
          '/budget abc',
          contextId: 'ctx-err',
        );
        expect(badBudgetText.text, contains('Expected positive milliseconds'));

        final PlaygroundTurnResult badTool = await agent.handleTextTurn(
          '/tool unknown_tool',
          contextId: 'ctx-err',
        );
        expect(badTool.text, contains("Unknown tool 'unknown_tool'"));

        final failingAgent = PlaygroundAgent(
          backendFactory: (String kind) =>
              throw ArgumentError('missing credentials for $kind'),
        );
        addTearDown(failingAgent.close);
        final PlaygroundTurnResult switchFail = await failingAgent
            .handleTextTurn('/backend jev', contextId: 'ctx-fail');
        expect(switchFail.text, contains('Could not switch backend'));

        final misconfiguredAgent = PlaygroundAgent(
          backendFactory: (String kind) => createPlaygroundModel(
            backendKind: kind,
            endpointUrl: 'ftp://jev.example/v1/decide?key=SECRET',
          ),
        );
        addTearDown(misconfiguredAgent.close);
        final PlaygroundTurnResult secretFail = await misconfiguredAgent
            .handleTextTurn('/backend jev', contextId: 'ctx-secret-fail');
        expect(secretFail.text, contains('Could not switch backend to `jev`:'));
        expect(
          secretFail.text,
          contains('requires an http or https URL with a non-empty host'),
        );
        expect(secretFail.text, isNot(contains('SECRET')));
        expect(secretFail.text, isNot(contains('ftp://jev.example')));
      },
    );

    test('trace rawAnswers includes boolean/categorical kind matching '
        'inspector schema', () async {
      final PlaygroundTurnResult res = await agent.handleTextTurn(
        'Show host_health dashboard for prod-1',
        contextId: 'ctx-raw-answers',
        includeTrace: true,
      );
      final List<Object?> candidates = res.trace!['candidates']! as List;
      final Map<String, Object?> firstCandidate = (candidates.first! as Map)
          .cast<String, Object?>();
      final Map<String, Object?> decisionOutput =
          (firstCandidate['decisionOutput']! as Map).cast<String, Object?>();
      final List<Object?> rawAnswers = decisionOutput['rawAnswers']! as List;
      expect(rawAnswers, isNotEmpty);
      for (final entry in rawAnswers) {
        final Map<String, Object?> map = (entry! as Map)
            .cast<String, Object?>();
        expect(map['kind'], anyOf('boolean', 'categorical'));
      }
    });

    test('concurrent turns do not overwrite each other\'s recorded calls and '
        'backend switch is isolated per session without closing in-flight '
        'backends', () async {
      final gate1 = Completer<void>();
      final gate2 = Completer<void>();
      final initialBackend = _DelayedTrackingBackend(
        'mock',
        modelId: 'initial-mock',
        gate: gate1,
      );
      final replacementBackend = _DelayedTrackingBackend(
        'jev',
        modelId: 'replacement-jev',
        gate: gate2,
      );
      final concurrentAgent = PlaygroundAgent(
        backend: initialBackend,
        backendFactory: (_) => replacementBackend,
      );
      addTearDown(concurrentAgent.close);

      // Start two overlapping turns on different sessions.
      final Future<PlaygroundTurnResult> turnA = concurrentAgent.handleTextTurn(
        'What is the capital of France?',
        contextId: 'sess-a',
        includeTrace: true,
      );
      final Future<PlaygroundTurnResult> turnB = concurrentAgent.handleTextTurn(
        '/tool host',
        contextId: 'sess-b',
        includeTrace: true,
      );

      // Yield so both turns enter the backend.
      await Future<void>.delayed(Duration.zero);
      expect(initialBackend.activeCalls, 2);

      // Switch backend for sess-a only while turns are in flight.
      final PlaygroundTurnResult switched = await concurrentAgent
          .handleTextTurn('/backend jev', contextId: 'sess-a');
      expect(switched.backendKind, 'jev');
      // Default backend is still in use and must not be closed.
      expect(initialBackend.closed, isFalse);

      // Switch global backend while turns are still in flight: old backend
      // must wait until in-flight turns finish before closing.
      concurrentAgent.switchBackend('jev');
      expect(initialBackend.closed, isFalse);
      expect(initialBackend.closedWhileInFlight, isFalse);

      gate1.complete();
      gate2.complete();
      final List<PlaygroundTurnResult> results = await Future.wait([
        turnA,
        turnB,
      ]);

      expect(initialBackend.closed, isTrue);
      expect(initialBackend.closedWhileInFlight, isFalse);

      // Both turns kept their own non-empty recorded calls.
      for (final r in results) {
        final Map<String, Object?> candidate =
            ((r.trace!['candidates']! as List).first! as Map)
                .cast<String, Object?>();
        final Map<String, Object?> metrics = (candidate['metrics']! as Map)
            .cast<String, Object?>();
        expect(metrics['decisionCalls'], greaterThan(0));
      }

      // Session isolation: sess-b still uses the default backend, while
      // switching sess-a does not mutate another session's custom backend.
      final isoAgent = PlaygroundAgent(
        backendFactory: (String kind) => _DelayedTrackingBackend(
          kind,
          modelId: 'model-$kind',
          gate: Completer<void>()..complete(),
        ),
      );
      addTearDown(isoAgent.close);
      await isoAgent.handleTextTurn('/backend jev', contextId: 'iso-1');
      final PlaygroundTurnResult help1 = await isoAgent.handleTextTurn(
        '/help',
        contextId: 'iso-1',
      );
      final PlaygroundTurnResult help2 = await isoAgent.handleTextTurn(
        '/help',
        contextId: 'iso-2',
      );
      expect(help1.backendKind, 'jev');
      expect(help2.backendKind, 'mock');
    });

    test('RPC predicate rate limiting is isolated per contextId', () async {
      final limitedAgent = PlaygroundAgent(
        rateLimiter: SessionRateLimiter(
          maxCalls: 1,
          window: const Duration(seconds: 60),
        ),
      );
      addTearDown(limitedAgent.close);

      Map<String, Object?> rpcCall(String callId) => {
        'version': '1.0',
        'callAgentFunction': {
          'surfaceId': 'rpc_form_1',
          'functionCallId': callId,
          'callFunction': {
            '@call': 'is_actionable_bug_report',
            'args': {
              'value':
                  'Steps to reproduce: open checkout, click submit, 503 error',
            },
          },
        },
      };

      // First call on session A succeeds.
      final PlaygroundTurnResult a1 = await limitedAgent.handleRpcMessages([
        rpcCall('a-1'),
      ], contextId: 'rate-sess-a');
      final Map<String, Object?> respA1 =
          (a1.messages.single['agentFunctionResponse']! as Map)
              .cast<String, Object?>();
      expect(respA1['value'], isTrue);

      // Second call on session A is rate-limited (returns error or false).
      final PlaygroundTurnResult a2 = await limitedAgent.handleRpcMessages([
        rpcCall('a-2'),
      ], contextId: 'rate-sess-a');
      final Map<String, Object?> respA2 =
          (a2.messages.single['agentFunctionResponse']! as Map)
              .cast<String, Object?>();
      expect((respA2['error'] as Map?)?['code'], rateLimitedErrorCode);

      // Session B still has its own fresh quota and succeeds.
      final PlaygroundTurnResult b1 = await limitedAgent.handleRpcMessages([
        rpcCall('b-1'),
      ], contextId: 'rate-sess-b');
      final Map<String, Object?> respB1 =
          (b1.messages.single['agentFunctionResponse']! as Map)
              .cast<String, Object?>();
      expect(respB1['value'], isTrue);
      expect(respB1['error'], isNull);
    });

    test('evicts least-recently-used sessions beyond maxSessions', () async {
      final cappedAgent = PlaygroundAgent(maxSessions: 2);
      addTearDown(cappedAgent.close);

      await cappedAgent.handleTextTurn('/mode binder', contextId: 'lru-1');
      await cappedAgent.handleTextTurn('/mode gated', contextId: 'lru-2');
      // Touch lru-1 so lru-2 becomes the oldest.
      await cappedAgent.handleTextTurn('/help', contextId: 'lru-1');
      // Adding lru-3 evicts lru-2.
      await cappedAgent.handleTextTurn('/mode prose', contextId: 'lru-3');

      final PlaygroundTurnResult h1 = await cappedAgent.handleTextTurn(
        '/help',
        contextId: 'lru-1',
      );
      expect(h1.mode, PlaygroundMode.binder);

      // lru-2 was evicted, so it resets to the initial cascade mode.
      final PlaygroundTurnResult h2 = await cappedAgent.handleTextTurn(
        '/help',
        contextId: 'lru-2',
      );
      expect(h2.mode, PlaygroundMode.cascade);
    });
  });

  group('PlaygroundServer A2A JSON-RPC + SSE over loopback HttpServer', () {
    late PlaygroundServer server;

    setUp(() async {
      server = PlaygroundServer(PlaygroundAgent());
      await server.start(host: '127.0.0.1', port: 0);
    });

    tearDown(() async {
      await server.close(force: true);
    });

    test('serves /.well-known/agent-card.json and restricts CORS to localhost '
        'origins', () async {
      final http.Response res = await http.get(
        Uri.parse('${server.baseUrl}/.well-known/agent-card.json'),
        headers: {'origin': 'http://localhost:5173'},
      );
      expect(res.statusCode, 200);
      expect(
        res.headers['access-control-allow-origin'],
        'http://localhost:5173',
      );
      expect(res.headers['access-control-allow-credentials'], isNull);
      final Map<String, Object?> card = (jsonDecode(res.body) as Map)
          .cast<String, Object?>();
      expect(card['name'], 'A2UI Decision Playground');
      expect((card['capabilities']! as Map)['streaming'], isTrue);
      expect(jsonEncode(card), contains(a2uiExtensionUri));

      // 127.0.0.1 with port is also allowed.
      final http.Response loopbackRes = await http.get(
        Uri.parse('${server.baseUrl}/.well-known/agent-card.json'),
        headers: {'origin': 'http://127.0.0.1:8080'},
      );
      expect(
        loopbackRes.headers['access-control-allow-origin'],
        'http://127.0.0.1:8080',
      );

      // Untrusted origins are rejected outright and never reflected.
      for (final untrusted in [
        'https://evil.example',
        'http://localhost.evil.com:5173',
        'http://localhost:5173/extra',
        'https://localhost:5173',
      ]) {
        final http.Response untrustedRes = await http.get(
          Uri.parse('${server.baseUrl}/.well-known/agent-card.json'),
          headers: {'origin': untrusted},
        );
        expect(untrustedRes.statusCode, 403);
        expect(untrustedRes.headers['access-control-allow-origin'], isNull);
        expect(
          untrustedRes.headers['access-control-allow-credentials'],
          isNull,
        );
      }
    });

    test('rejects simple cross-origin POSTs from disallowed origins with 403 '
        'before dispatch', () async {
      final http.Response res = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {
          'content-type': 'text/plain',
          'origin': 'https://evil.example',
        },
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 1,
          'method': 'message/send',
          'params': {
            'message': {
              'role': 'user',
              'messageId': 'm-evil',
              'contextId': 'ctx-evil',
              'parts': [
                {'kind': 'text', 'text': '/backend gemini'},
              ],
            },
          },
        }),
      );
      expect(res.statusCode, 403);
      expect(res.headers['access-control-allow-origin'], isNull);
      expect(res.body, isNot(contains('Backend Updated')));
      expect(server.agent.backendKind, 'mock');
    });

    test('handles OPTIONS preflight and 404 for unknown routes', () async {
      final client = http.Client();
      addTearDown(client.close);
      final req = http.Request('OPTIONS', Uri.parse('${server.baseUrl}/'))
        ..headers['origin'] = 'http://localhost:5173';
      final http.StreamedResponse preflight = await client.send(req);
      expect(preflight.statusCode, 204);
      expect(
        preflight.headers['access-control-allow-origin'],
        'http://localhost:5173',
      );
      await preflight.stream.drain<void>();

      final http.Response notFound = await http.get(
        Uri.parse('${server.baseUrl}/unknown'),
      );
      expect(notFound.statusCode, 404);
    });

    test('rejects oversized request bodies with HTTP 413', () async {
      final cappedServer = PlaygroundServer(
        PlaygroundAgent(),
        maxRequestBodyBytes: 128,
      );
      await cappedServer.start(host: '127.0.0.1', port: 0);
      addTearDown(() => cappedServer.close(force: true));

      final http.Response res = await http.post(
        Uri.parse('${cappedServer.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({'padding': 'x' * 512}),
      );
      expect(res.statusCode, 413);
    });

    test('dispatches A2UI v1.0 client actions to handleClientAction', () async {
      final http.Response res = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'act-1',
          'method': 'message/send',
          'params': {
            'message': {
              'kind': 'message',
              'messageId': 'm-act',
              'role': 'user',
              'contextId': 'ctx-action',
              'parts': [
                {
                  'kind': 'data',
                  'data': {
                    'version': '1.0',
                    'action': {
                      'name': 'restart_host',
                      'context': {'host': 'prod-1'},
                    },
                  },
                },
              ],
              'metadata': {'a2uiPlaygroundInspector': true},
            },
          },
        }),
      );
      expect(res.statusCode, 200);
      final Map<String, Object?> body = (jsonDecode(res.body) as Map)
          .cast<String, Object?>();
      expect(body['error'], isNull);
      expect(jsonEncode(body['result']), contains('restart_host'));
      expect(jsonEncode(body['result']), contains('prod-1'));
    });

    test('returns JSON-RPC -32700, -32601, and -32602 with sanitized error '
        'messages', () async {
      final loggedErrors = <Object>[];
      final quietServer = PlaygroundServer(
        PlaygroundAgent(),
        onError: (Object e, StackTrace _) => loggedErrors.add(e),
      );
      await quietServer.start(host: '127.0.0.1', port: 0);
      addTearDown(() => quietServer.close(force: true));

      // -32700 Parse error
      final http.Response parseRes = await http.post(
        Uri.parse('${quietServer.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: '{invalid json',
      );
      expect(parseRes.statusCode, 400);
      final Map<String, Object?> parseErr =
          ((jsonDecode(parseRes.body) as Map)['error']! as Map)
              .cast<String, Object?>();
      expect(parseErr['code'], -32700);
      expect(parseErr['message'], 'Parse error');
      expect(loggedErrors, isNotEmpty);

      // -32601 Method not found
      final http.Response methodRes = await http.post(
        Uri.parse('${quietServer.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'm-nf',
          'method': 'tasks/unknown',
        }),
      );
      expect(methodRes.statusCode, 200);
      final Map<String, Object?> methodErr =
          ((jsonDecode(methodRes.body) as Map)['error']! as Map)
              .cast<String, Object?>();
      expect(methodErr['code'], -32601);

      // -32602 Invalid params when contextId is not a string
      final http.Response invalidCtxRes = await http.post(
        Uri.parse('${quietServer.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'bad-ctx',
          'method': 'message/send',
          'params': {
            'message': {
              'kind': 'message',
              'contextId': 12345,
              'parts': [
                {'kind': 'text', 'text': '/help'},
              ],
            },
          },
        }),
      );
      expect(invalidCtxRes.statusCode, 200);
      final Map<String, Object?> ctxErr =
          ((jsonDecode(invalidCtxRes.body) as Map)['error']! as Map)
              .cast<String, Object?>();
      expect(ctxErr['code'], -32602);
    });

    test('treats blank or empty contextId as absent on RPC turns', () async {
      for (final blankCtx in ['', '   ']) {
        final http.Response res = await http.post(
          Uri.parse('${server.baseUrl}/'),
          headers: {'content-type': 'application/json'},
          body: jsonEncode({
            'jsonrpc': '2.0',
            'id': 'blank-ctx',
            'method': 'message/send',
            'params': {
              'message': {
                'kind': 'message',
                'messageId': 'm-blank',
                'role': 'user',
                'contextId': blankCtx,
                'parts': [
                  {'kind': 'text', 'text': '/help'},
                ],
              },
            },
          }),
        );
        expect(res.statusCode, 200);
        final Map<String, Object?> body = (jsonDecode(res.body) as Map)
            .cast<String, Object?>();
        expect(body['error'], isNull);
        final Map<String, Object?> task = (body['result']! as Map)
            .cast<String, Object?>();
        expect(task['contextId'], startsWith('ctx-'));
      }
    });

    test('rejects double start() and brackets IPv6 hosts in baseUrl', () async {
      await expectLater(
        server.start(host: '127.0.0.1', port: 0),
        throwsStateError,
      );

      final ipv6Server = PlaygroundServer(PlaygroundAgent());
      try {
        await ipv6Server.start(host: '::1', port: 0);
      } on SocketException {
        // IPv6 loopback may be disabled in some container environments.
        return;
      }
      addTearDown(() => ipv6Server.close(force: true));
      expect(ipv6Server.baseUrl, startsWith('http://[::1]:'));
      expect(Uri.tryParse(ipv6Server.baseUrl), isNotNull);
    });

    test('handles message/send with inspector trace metadata', () async {
      final http.Response res = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 1,
          'method': 'message/send',
          'params': {
            'message': {
              'kind': 'message',
              'messageId': 'm-1',
              'role': 'user',
              'contextId': 'ctx-http',
              'parts': [
                {'kind': 'text', 'text': '/tool host'},
              ],
              'metadata': {'a2uiPlaygroundInspector': true},
            },
          },
        }),
      );
      expect(res.statusCode, 200);
      final Map<String, Object?> body = (jsonDecode(res.body) as Map)
          .cast<String, Object?>();
      final Map<String, Object?> task = (body['result']! as Map)
          .cast<String, Object?>();
      expect(task['kind'], 'task');
      expect(task['contextId'], 'ctx-http');
      final List<Object?> parts =
          ((task['status']! as Map)['message']! as Map)['parts']! as List;
      expect(
        parts.any(
          (Object? p) =>
              p is Map &&
              (p['metadata'] as Map?)?['mimeType'] == a2uiDataMimeType,
        ),
        isTrue,
      );
      expect(
        parts.any(
          (Object? p) =>
              p is Map &&
              (p['metadata'] as Map?)?['mimeType'] == playgroundTraceMimeType,
        ),
        isTrue,
      );
    });

    test('handles message/stream SSE response', () async {
      final http.Response res = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'stream-1',
          'method': 'message/stream',
          'params': {
            'message': {
              'kind': 'message',
              'messageId': 'm-2',
              'role': 'user',
              'parts': [
                {'kind': 'text', 'text': '/help'},
              ],
            },
          },
        }),
      );
      expect(res.statusCode, 200);
      expect(res.headers['content-type'], contains('text/event-stream'));
      expect(res.body, startsWith('data: '));
      final String jsonLine = res.body.trim().substring('data: '.length);
      final Map<String, Object?> event = (jsonDecode(jsonLine) as Map)
          .cast<String, Object?>();
      expect(event['id'], 'stream-1');
      final Map<String, Object?> result = (event['result']! as Map)
          .cast<String, Object?>();
      expect(result['kind'], 'status-update');
      expect(result['final'], isTrue);
    });

    test('returns JSON-RPC -32603 when a turn throws and stays alive for '
        'subsequent requests', () async {
      // Send a malformed callAgentFunction payload that triggers an
      // exception during dispatch.
      final http.Response errRes = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'err-1',
          'method': 'message/send',
          'params': {
            'message': {
              'kind': 'message',
              'messageId': 'm-err',
              'role': 'user',
              'parts': [
                {
                  'kind': 'data',
                  'data': {
                    'version': '1.0',
                    'callAgentFunction': {'invalidField': true},
                  },
                },
              ],
            },
          },
        }),
      );
      expect(errRes.statusCode, 200);
      final Map<String, Object?> errBody = (jsonDecode(errRes.body) as Map)
          .cast<String, Object?>();
      expect(errBody['id'], 'err-1');
      final Map<String, Object?> rpcErr = (errBody['error']! as Map)
          .cast<String, Object?>();
      expect(rpcErr['code'], -32603);

      // Verify the server is still alive and serves the next request cleanly.
      final http.Response okRes = await http.post(
        Uri.parse('${server.baseUrl}/'),
        headers: {'content-type': 'application/json'},
        body: jsonEncode({
          'jsonrpc': '2.0',
          'id': 'ok-after-err',
          'method': 'message/send',
          'params': {
            'message': {
              'kind': 'message',
              'messageId': 'm-ok',
              'role': 'user',
              'parts': [
                {'kind': 'text', 'text': '/help'},
              ],
            },
          },
        }),
      );
      expect(okRes.statusCode, 200);
      final Map<String, Object?> okBody = (jsonDecode(okRes.body) as Map)
          .cast<String, Object?>();
      expect(okBody['id'], 'ok-after-err');
      expect(okBody['error'], isNull);
      expect((okBody['result']! as Map)['kind'], 'task');
    });
  });

  group('Adapter wire handling', () {
    DecisionQuestion scoreQuestion(String id) => DecisionQuestion(
      id: id,
      kind: QuestionKind.score,
      prompt: 'How urgent is it?',
      options: const ['low', 'mid', 'high'],
      optionTexts: const ['Barely', '', 'Very'],
      allowNone: false,
    );

    test('SystemOne serializes score optionTexts and parses list, '
        'index-keyed, and scalar score answers', () async {
      Map<String, Object?>? capturedBody;
      final client = MockClient((http.Request req) async {
        capturedBody = (jsonDecode(req.body) as Map).cast<String, Object?>();
        return http.Response(
          jsonEncode({
            'answers': {
              's_list': {
                'probabilities': [0.1, 0.2, 0.7],
              },
              's_index': {
                'probabilities': {'0': 0.6, '1': 0.3, '2': 0.1},
              },
              's_scalar': {'score': 1.5},
            },
          }),
          200,
        );
      });
      final adapter = JevDecisionAdapter(
        'https://sysone.example/v1/systemone',
        modelId: 'sys-1',
        wireFormat: DecisionWireFormat.systemOne,
        client: client,
      );
      final List<DecisionAnswer> answers = await adapter(
        DecisionBatch(
          state: 'Pager went off',
          questions: [
            scoreQuestion('s_list'),
            scoreQuestion('s_index'),
            scoreQuestion('s_scalar'),
          ],
        ),
      );

      final Map<String, Object?> wireQs = (capturedBody!['questions']! as Map)
          .cast<String, Object?>();
      expect((wireQs['s_list']! as Map)['criteria'], [
        'low: Barely',
        'mid',
        'high: Very',
      ]);
      expect(answers[0].top().$1, 'high');
      expect(answers[0].distribution.probabilities['high'], closeTo(0.7, 1e-9));
      expect(answers[1].top().$1, 'low');
      expect(answers[1].distribution.probabilities['low'], closeTo(0.6, 1e-9));
      expect(answers[2].expected, closeTo(1.5, 1e-9));
      expect(answers[2].distribution.probabilities, {
        'low': 0.0,
        'mid': 0.5,
        'high': 0.5,
      });
    });

    test('native format uses a scalar expected score', () async {
      final client = MockClient(
        (_) async => http.Response(
          jsonEncode({
            'answers': [
              {'id': 's', 'expected': 2.0},
            ],
          }),
          200,
        ),
      );
      final adapter = JevDecisionAdapter(
        'https://jev.example/v1',
        modelId: 'jev',
        client: client,
      );
      final List<DecisionAnswer> answers = await adapter(
        DecisionBatch(state: 'ctx', questions: [scoreQuestion('s')]),
      );
      expect(answers.single.expected, 2.0);
      expect(answers.single.top().$1, 'high');
    });

    final boolQuestion = DecisionQuestion(
      id: 'q1',
      kind: QuestionKind.boolean,
      prompt: 'Needs UI?',
      allowNone: false,
    );

    test(
      'Gemini serializes text and media inputParts as Content parts',
      () async {
        Map<String, Object?>? capturedBody;
        final client = MockClient((http.Request req) async {
          capturedBody = (jsonDecode(req.body) as Map).cast<String, Object?>();
          return http.Response(
            jsonEncode({
              'answers': {
                'q_0': {'noul': 0.8},
              },
            }),
            200,
          );
        });
        final adapter = GeminiDecisionAdapter(client: client);
        await adapter(
          DecisionBatch(
            state: 'Base state',
            questions: [boolQuestion],
            inputParts: [
              const TextInputPart('Extra text'),
              MediaInputPart(
                modality: MediaModality.image,
                mimeType: 'image/png',
                uri: 'https://cdn.example/shot.png',
                resolution: MediaResolution.ultraHigh,
              ),
            ],
          ),
        );
        expect(capturedBody!['input'], [
          {'type': 'text', 'text': 'Base state'},
          {'type': 'text', 'text': 'Extra text'},
          {
            'type': 'image',
            'mime_type': 'image/png',
            'uri': 'https://cdn.example/shot.png',
            'resolution': 'ultra_high',
          },
        ]);
      },
    );

    test('SystemOne and native fold text inputParts into state and reject '
        'MediaInputPart without an HTTP call', () async {
      final bodies = <Map<String, Object?>>[];
      final client = MockClient((http.Request req) async {
        bodies.add((jsonDecode(req.body) as Map).cast<String, Object?>());
        return http.Response(
          jsonEncode({
            'answers': {
              'q1': {'noul': 0.8},
            },
          }),
          200,
        );
      });
      final sysOne = JevDecisionAdapter(
        'https://sysone.example/v1/systemone',
        modelId: 'sys-1',
        wireFormat: DecisionWireFormat.systemOne,
        client: client,
      );
      final native = JevDecisionAdapter(
        'https://jev.example/v1',
        modelId: 'jev',
        client: client,
      );
      final textBatch = DecisionBatch(
        state: 'Base state',
        questions: [boolQuestion],
        inputParts: const [TextInputPart('Extra text')],
      );
      await sysOne(textBatch);
      expect(bodies.single['state'], 'Base state\nExtra text');
      expect(
        (native.buildWirePayload(textBatch)['shared_context']! as Map)['state'],
        'Base state\nExtra text',
      );

      final mediaBatch = DecisionBatch(
        state: 'Base state',
        questions: [boolQuestion],
        inputParts: [
          MediaInputPart(
            modality: MediaModality.image,
            mimeType: 'image/png',
            uri: 'https://cdn.example/shot.png',
          ),
        ],
      );
      for (final adapter in [sysOne, native]) {
        await expectLater(
          adapter(mediaBatch),
          throwsA(
            isA<DecisionModelError>().having(
              (DecisionModelError e) => e.message,
              'message',
              contains('MediaInputPart'),
            ),
          ),
        );
      }
      expect(bodies, hasLength(1));
    });

    test('server latency reads ms and model_ms before latency_ms', () async {
      for (final (String key, double value) in [
        ('ms', 7.0),
        ('model_ms', 9.0),
      ]) {
        final client = MockClient(
          (_) async => http.Response(
            jsonEncode({
              key: value,
              'latency_ms': 99.0,
              'answers': [
                {'id': 'q1', 'yes': 0.8},
              ],
            }),
            200,
          ),
        );
        final adapter = JevDecisionAdapter(
          'https://jev.example/v1',
          modelId: 'jev',
          client: client,
        );
        final BackendCallResult result = await adapter.callWithMetadata(
          DecisionBatch(state: 'ctx', questions: [boolQuestion]),
        );
        expect(result.serverLatencyMs, value, reason: key);
      }
    });

    test('endpointUrl strips userinfo, query, and fragment while requests '
        'still use the full URL', () async {
      const rawUrl =
          'https://user:pass@jev.example:8443/v1/decide?key=secret#frag';
      Uri? requested;
      final client = MockClient((http.Request req) async {
        requested = req.url;
        return http.Response(
          jsonEncode({
            'answers': [
              {'id': 'q1', 'yes': 0.8},
            ],
          }),
          200,
        );
      });
      final adapter = JevDecisionAdapter(
        rawUrl,
        modelId: 'jev',
        client: client,
      );
      expect(adapter.endpointUrl, 'https://jev.example:8443/v1/decide');
      expect(
        RecordingBackend(adapter).endpointUrl,
        'https://jev.example:8443/v1/decide',
      );
      expect(
        StepZeroLogprobAdapter(rawUrl, modelId: 'gpt').endpointUrl,
        'https://jev.example:8443/v1/decide',
      );
      await adapter(DecisionBatch(state: 'ctx', questions: [boolQuestion]));
      expect(requested?.queryParameters['key'], 'secret');

      final failing = JevDecisionAdapter(
        rawUrl,
        modelId: 'jev',
        client: MockClient(
          (http.Request req) async =>
              throw http.ClientException('connection reset', req.url),
        ),
      );
      await expectLater(
        failing(DecisionBatch(state: 'ctx', questions: [boolQuestion])),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.message,
            'message',
            allOf(
              contains('connection reset'),
              isNot(contains('secret')),
              isNot(contains('user:pass')),
            ),
          ),
        ),
      );
    });

    test('StepZeroLogprobAdapter caps concurrent requests and preserves '
        'answer order', () async {
      var inFlight = 0;
      var maxInFlight = 0;
      var requestCount = 0;
      final client = MockClient((http.Request req) async {
        final int order = requestCount++;
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        // Later requests finish first to scramble completion order.
        await Future<void>.delayed(Duration(milliseconds: 40 - order % 40));
        inFlight--;
        return http.Response(
          jsonEncode({
            'choices': [
              {
                'logprobs': {
                  'top_logprobs': [
                    {'A': -0.1, 'B': -2.5},
                  ],
                },
              },
            ],
          }),
          200,
        );
      });
      final adapter = StepZeroLogprobAdapter(
        'https://llm.example/v1/completions',
        modelId: 'gpt',
        client: client,
      );
      final List<DecisionQuestion> questions = [
        for (var i = 0; i < 40; i++)
          DecisionQuestion(
            id: 'q$i',
            kind: QuestionKind.boolean,
            prompt: 'Question $i?',
            allowNone: false,
          ),
      ];
      final List<DecisionAnswer> answers = await adapter(
        DecisionBatch(state: 'ctx', questions: questions),
      );
      expect(requestCount, 40);
      expect(maxInFlight, stepZeroMaxConcurrency);
      expect(
        [for (final a in answers) a.questionId],
        [for (final q in questions) q.id],
      );
    });

    test('RecordingBackend.close does not close the shared inner backend', () {
      final inner = _DelayedTrackingBackend(
        'mock',
        modelId: 'inner',
        gate: Completer<void>()..complete(),
      );
      RecordingBackend(inner).close();
      expect(inner.closed, isFalse);
    });
  });

  group('PlaygroundAgent trace hygiene', () {
    late PlaygroundAgent agent;

    setUp(() {
      agent = PlaygroundAgent();
    });

    tearDown(() {
      agent.close();
    });

    Map<String, Object?> candidateOf(PlaygroundTurnResult res) =>
        ((res.trace!['candidates']! as List).single! as Map)
            .cast<String, Object?>();

    String? stage1Source(PlaygroundTurnResult res) =>
        (res.trace!['stage1']! as Map)['source'] as String?;

    String? decisionStage(PlaygroundTurnResult res) =>
        (candidateOf(res)['decisionOutput'] as Map?)?['stage'] as String?;

    final secret = 'sk_demo_${'1' * 64}';

    test(
      'cascade host_health template redacts apiKey from the data model',
      () async {
        final PlaygroundTurnResult res = await agent.handleTextTurn(
          'Show host_health dashboard for prod-1',
          contextId: 'ctx-cascade-redact',
          includeTrace: true,
        );
        final String encoded = jsonEncode(res.messages);
        expect(encoded, contains('updateDataModel'));
        expect(encoded, contains('prod-1'));
        expect(encoded, isNot(contains('sk_demo_')));
        expect(jsonEncode(res.trace), isNot(contains('sk_demo_')));
      },
    );

    test('binder and gated traces redact tool and pasted secrets', () async {
      final PlaygroundTurnResult tool = await agent.handleTextTurn(
        '/tool host',
        contextId: 'ctx-trace-redact',
        includeTrace: true,
      );
      expect(jsonEncode(tool.trace), isNot(contains('sk_demo_')));

      await agent.handleTextTurn('/mode binder', contextId: 'ctx-pasted');
      final PlaygroundTurnResult pastedMap = await agent.handleTextTurn(
        'render this host',
        contextId: 'ctx-pasted',
        pastedPayload: {'host': 'prod-9', 'status': 'ok', 'apiKey': secret},
        includeTrace: true,
      );
      expect(jsonEncode(pastedMap.trace), isNot(contains('sk_demo_')));
      expect(jsonEncode(pastedMap.trace), contains('prod-9'));

      final PlaygroundTurnResult pastedList = await agent.handleTextTurn(
        'render this host',
        contextId: 'ctx-pasted',
        pastedPayload: [
          {'host': 'prod-9', 'apiKey': secret},
        ],
        includeTrace: true,
      );
      expect(jsonEncode(pastedList.trace), isNot(contains('sk_demo_')));

      await agent.handleTextTurn('/mode gated', contextId: 'ctx-gated-paste');
      final PlaygroundTurnResult gated = await agent.handleTextTurn(
        'Show degraded host',
        contextId: 'ctx-gated-paste',
        pastedPayload: {
          'host': 'prod-9',
          'status': 'degraded',
          'token': secret,
        },
        includeTrace: true,
      );
      expect(jsonEncode(gated.trace), isNot(contains('sk_demo_')));
    });

    test('rpc form uses v1.0 @checks with a catalogId on @call', () async {
      final PlaygroundTurnResult res = await agent.handleTextTurn(
        '/form App crashes on checkout',
        contextId: 'ctx-form',
      );
      final Map<String, Object?> update =
          (res.messages[1]['updateComponents']! as Map).cast<String, Object?>();
      final Map<String, Object?> field = (update['components']! as List)
          .cast<Map<String, Object?>>()
          .singleWhere((Map<String, Object?> c) => c['id'] == 'desc_input');
      expect(field.containsKey('checks'), isFalse);
      final Map<String, Object?> condition =
          (((field['@checks']! as List).single! as Map)['condition']! as Map)
              .cast<String, Object?>();
      expect(condition['@call'], 'is_actionable_bug_report');
      expect(condition['catalogId'], agent.catalog.id);
    });

    test(
      'traces emit schema stage1.source and decisionOutput.stage values',
      () async {
        final PlaygroundTurnResult textOnly = await agent.handleTextTurn(
          'What is the capital of France?',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(textOnly), 'llm');
        expect(decisionStage(textOnly), 'abstain_fallback');

        final PlaygroundTurnResult template = await agent.handleTextTurn(
          'Show host_health dashboard for prod-1',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(template), 'llm');
        expect(decisionStage(template), 'template_select');

        final PlaygroundTurnResult tool = await agent.handleTextTurn(
          '/tool host',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(tool), 'direct_tool');
        expect(
          decisionStage(tool),
          anyOf('template_select', 'abstain_fallback'),
        );

        await agent.handleTextTurn('/mode binder', contextId: 'ctx-schema');
        final PlaygroundTurnResult binder = await agent.handleTextTurn(
          'show the order',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(binder), 'tool_call');

        final PlaygroundTurnResult gated = await agent.handleTextTurn(
          '/gated Show degraded critical host status',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(gated), 'direct_tool');
        expect(decisionStage(gated), 'template_select');

        final PlaygroundTurnResult form = await agent.handleTextTurn(
          '/form crash',
          contextId: 'ctx-schema',
          includeTrace: true,
        );
        expect(stage1Source(form), 'direct_tool');
      },
    );
  });
}
