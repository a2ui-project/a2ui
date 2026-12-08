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

import 'dart:convert';

import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_decision_playground/adapters.dart';
import 'package:a2ui_decision_playground/agent.dart';
import 'package:a2ui_decision_playground/server.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:test/test.dart';

void main() {
  group('HTTP Decision Adapters', () {
    test('GeminiDecisionAdapter serializes /v1beta/decisions wire format and '
        'parses answers', () async {
      Map<String, Object?>? capturedBody;
      Map<String, String>? capturedHeaders;
      final mockClient = MockClient((http.Request req) async {
        capturedBody = (jsonDecode(req.body) as Map).cast<String, Object?>();
        capturedHeaders = req.headers;
        return http.Response(
          jsonEncode({
            'latency_ms': 12.5,
            'answers': {
              'q_bool': {'noul': 0.91},
              'q_choice': {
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

      final List<DecisionAnswer> answers = await adapter(batch);
      expect(capturedHeaders?['x-goog-api-key'], 'test-gemini-key');
      expect(capturedBody?['model'], defaultGeminiDecisionModel);
      expect(capturedBody?['input'], 'Show host health');
      final Map<String, Object?> wireQs = (capturedBody!['questions']! as Map)
          .cast<String, Object?>();
      final Map<String, Object?> boolQ = (wireQs['q_bool']! as Map)
          .cast<String, Object?>();
      expect(boolQ['type'], 'noul');
      expect(
        (boolQ['criteria']! as Map)['true_description'],
        'Visual UI helps',
      );
      expect(answers.length, 2);
      expect(answers[0].yes, closeTo(0.91, 1e-6));
      expect(answers[1].top().$1, 'host_health');
      expect(adapter.lastCallLatencyMs, 12.5);
    });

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

    test('serves /.well-known/agent-card.json and CORS headers', () async {
      final http.Response res = await http.get(
        Uri.parse('${server.baseUrl}/.well-known/agent-card.json'),
        headers: {'origin': 'http://localhost:5173'},
      );
      expect(res.statusCode, 200);
      expect(
        res.headers['access-control-allow-origin'],
        'http://localhost:5173',
      );
      final Map<String, Object?> card = (jsonDecode(res.body) as Map)
          .cast<String, Object?>();
      expect(card['name'], 'A2UI Decision Playground');
      expect((card['capabilities']! as Map)['streaming'], isTrue);
      expect(jsonEncode(card), contains(a2uiExtensionUri));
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
}
