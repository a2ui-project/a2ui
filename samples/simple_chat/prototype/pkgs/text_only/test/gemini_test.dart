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

import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:text_only/chat_controller.dart';
import 'package:text_only/gemini.dart';

void main() {
  List<String> roles(List<Map<String, Object?>> contents) => [
    for (final content in contents) content['role']! as String,
  ];

  List<String> textsOf(Map<String, Object?> content) => [
    for (final part in content['parts']! as List<Object?>)
      (part! as Map<String, Object?>)['text']! as String,
  ];

  test('fails on an error or a blocked prompt in the stream', () {
    expect(
      () => GeminiAssistant.checkFailure({
        'error': {'message': 'Quota exceeded'},
      }),
      throwsA(
        isA<Exception>().having(
          (e) => '$e',
          'message',
          contains('Quota exceeded'),
        ),
      ),
    );
    expect(
      () => GeminiAssistant.checkFailure({
        'promptFeedback': {'blockReason': 'SAFETY'},
      }),
      throwsA(isA<Exception>()),
    );
    GeminiAssistant.checkFailure({'candidates': []});
  });

  test('alternates user and model turns', () {
    final List<Map<String, Object?>> contents = GeminiAssistant.contentsOf([
      ChatMessage.user('hi'),
      ChatMessage.model()..text = 'Hello',
      ChatMessage.user('a dishwasher'),
    ]);

    expect(roles(contents), ['user', 'model', 'user']);
  });

  test('asks to continue an answer paused with nothing added', () {
    final List<Map<String, Object?>> contents = GeminiAssistant.contentsOf([
      ChatMessage.user('hi'),
      ChatMessage.model()
        ..text = 'Hel'
        ..interrupted = true,
    ]);

    expect(roles(contents), ['user', 'model', 'user']);
    expect(textsOf(contents.last).single, contains('Continue'));
  });

  test('merges added context into one turn after a note', () {
    final List<Map<String, Object?>> contents = GeminiAssistant.contentsOf([
      ChatMessage.user('hi'),
      ChatMessage.model()
        ..text = 'Hel'
        ..interrupted = true,
      ChatMessage.user('45 cm'),
      ChatMessage.user('two people'),
    ]);

    expect(roles(contents), ['user', 'model', 'user']);
    final List<String> added = textsOf(contents.last);
    expect(added, hasLength(3));
    expect(added.first, contains('stopped'));
    expect(added.skip(1), ['45 cm', 'two people']);
  });

  group('answer', () {
    final history = <ChatMessage>[ChatMessage.user('Hi')];

    GeminiAssistant withResponse(int status, String body) => GeminiAssistant(
      apiKey: 'key',
      systemPrompt: 'prompt',
      newClient: () => MockClient.streaming(
        (request, bodyStream) async =>
            http.StreamedResponse(Stream.value(utf8.encode(body)), status),
      ),
    );

    String event(Map<String, Object?> json) => 'data: ${jsonEncode(json)}\n\n';

    Map<String, Object?> part(String text, {bool thought = false}) => {
      'candidates': [
        {
          'content': {
            'parts': [
              {'text': text, 'thought': thought},
            ],
          },
        },
      ],
    };

    test('streams thoughts and text, skipping empty events', () async {
      final String body = [
        event(part('Hmm', thought: true)),
        'data: \n\n',
        event(part('Hello')),
        'data: [DONE]\n\n',
      ].join();

      expect(await withResponse(200, body).answer(history).toList(), [
        (text: 'Hmm', isThought: true),
        (text: 'Hello', isThought: false),
      ]);
    });

    test('fails on a status other than 200', () {
      expect(
        withResponse(429, '').answer(history).toList(),
        throwsA(isA<http.ClientException>()),
      );
    });

    test('fails on an error in the stream', () {
      final String body = event({
        'error': {'message': 'Quota exceeded'},
      });
      expect(
        withResponse(200, body).answer(history).toList(),
        throwsA(isA<http.ClientException>()),
      );
    });

    test('closes the client when the listener cancels', () async {
      final client = _PendingClient();
      final assistant = GeminiAssistant(
        apiKey: 'key',
        systemPrompt: 'prompt',
        newClient: () => client,
      );

      final StreamSubscription<AnswerChunk> subscription = assistant
          .answer(history)
          .listen((_) {});
      await Future<void>.delayed(Duration.zero);
      expect(client.isClosed, isFalse);

      await subscription.cancel();
      expect(client.isClosed, isTrue);
    });
  });
}

/// A client whose request never gets a response until it is closed.
class _PendingClient extends http.BaseClient {
  final Completer<http.StreamedResponse> _response = Completer();
  bool isClosed = false;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) =>
      _response.future;

  @override
  void close() {
    isClosed = true;
    if (!_response.isCompleted) {
      _response.completeError(http.ClientException('closed'));
    }
  }
}
