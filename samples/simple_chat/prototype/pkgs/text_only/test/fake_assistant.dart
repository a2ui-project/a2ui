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

import 'package:text_only/chat_controller.dart';

/// An assistant whose answers the test writes chunk by chunk.
class FakeAssistant implements Assistant {
  /// The history passed with each request, oldest request first.
  final List<List<ChatMessage>> requests = [];

  StreamController<AnswerChunk>? _answer;

  /// Whether the current answer has been cancelled, such as by a pause.
  bool cancelled = false;

  @override
  Stream<AnswerChunk> answer(List<ChatMessage> history) {
    requests.add(history);
    cancelled = false;
    _answer = StreamController<AnswerChunk>(onCancel: () => cancelled = true);
    return _answer!.stream;
  }

  void think(String text) => _answer!.add((text: text, isThought: true));

  void write(String text) => _answer!.add((text: text, isThought: false));

  void fail(Object error) => _answer!.addError(error);

  Future<void> finish() => _answer!.close();
}
