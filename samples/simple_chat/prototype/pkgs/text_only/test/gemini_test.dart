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

import 'package:flutter_test/flutter_test.dart';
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
    final contents = GeminiAssistant.contentsOf([
      ChatMessage.user('hi'),
      ChatMessage.model()..text = 'Hello',
      ChatMessage.user('a dishwasher'),
    ]);

    expect(roles(contents), ['user', 'model', 'user']);
  });

  test('asks to continue an answer paused with nothing added', () {
    final contents = GeminiAssistant.contentsOf([
      ChatMessage.user('hi'),
      ChatMessage.model()
        ..text = 'Hel'
        ..interrupted = true,
    ]);

    expect(roles(contents), ['user', 'model', 'user']);
    expect(textsOf(contents.last).single, contains('Continue'));
  });

  test('merges added context into one turn after a note', () {
    final contents = GeminiAssistant.contentsOf([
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
}
