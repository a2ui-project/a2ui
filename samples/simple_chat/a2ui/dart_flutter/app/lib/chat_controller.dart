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

import 'package:a2ui_core/a2ui_core.dart' show A2uiRendererAction;
import 'package:flutter/foundation.dart';

import 'package:shared_ui/shared_ui.dart';

import 'a2ui.dart';

export 'package:shared_ui/shared_ui.dart' show ChatStatus;

enum Role { user, model }

class ChatMessage {
  ChatMessage.user(this.text) : role = Role.user, ui = null;

  ChatMessage.model({this.ui}) : role = Role.model, text = '';

  final Role role;

  /// Grows while a model answer streams in. A model answer is Markdown with
  /// A2UI blocks, and is kept as written so the model sees its own UI in the
  /// history.
  String text;

  /// The text and surfaces of a model answer as the user sees them.
  final AnswerUi? ui;

  /// Whether the user paused this answer before it was finished.
  bool interrupted = false;
}

/// A piece of a streamed answer: either text of the answer itself, or a
/// thought the model had on the way to it.
typedef AnswerChunk = ({String text, bool isThought});

abstract interface class Assistant {
  /// Streams the answer to [history].
  ///
  /// Cancelling the subscription stops the answer.
  Stream<AnswerChunk> answer(List<ChatMessage> history);
}

/// The conversation, and the answer currently being written.
class ChatController extends ChangeNotifier {
  ChatController({required this.assistant, required this.a2ui});

  final Assistant assistant;

  /// Reads the UI out of each answer, and renders it.
  final ChatA2ui a2ui;

  /// Shows the model's thinking while the user waits for an answer.
  final ThinkingBoxController thinking = ThinkingBoxController();

  final List<ChatMessage> _messages = [];
  List<ChatMessage> get messages => List.unmodifiable(_messages);

  ChatStatus _status = ChatStatus.idle;
  ChatStatus get status => _status;

  /// Why the last answer stopped, if it failed.
  String? _error;
  String? get error => _error;

  StreamSubscription<AnswerChunk>? _answer;

  /// The answer being written, or the paused one.
  ChatMessage? _current;
  ChatMessage? get currentAnswer => _current;

  /// Adds a user message, and starts an answer that takes it into account.
  ///
  /// While an answer is streaming, the message waits for that answer to
  /// finish. While paused, it starts a new answer straight away.
  void send(String text) {
    _messages.add(ChatMessage.user(text));
    if (_status == ChatStatus.streaming) {
      notifyListeners();
    } else {
      _startAnswer();
    }
  }

  // The buttons that call these go away only at the next frame, so a late or
  // repeated tap can arrive in another state, and is ignored.

  void pause() {
    if (_status != ChatStatus.streaming) return;
    _interrupt();
    notifyListeners();
  }

  /// Continues the paused answer in the same message, or writes a new one
  /// when the user added context after it.
  void resume() {
    if (_status != ChatStatus.paused) return;
    _startAnswer();
  }

  /// Gives up on the paused answer, keeping what was written of it.
  void cancel() {
    if (_status != ChatStatus.paused) return;
    final ChatMessage? answer = _current;
    if (answer != null && answer.text.isEmpty) _drop(answer);
    _current = null;
    _status = ChatStatus.idle;
    _error = null;
    thinking
      ..isPaused = false
      ..isVisible = false;
    notifyListeners();
  }

  void _startAnswer() {
    // An answer paused before any text has nothing to keep once the user adds
    // context after it; the new answer takes its place.
    final ChatMessage? paused = _current;
    if (paused != null &&
        paused.text.isEmpty &&
        !identical(paused, _messages.last)) {
      _drop(paused);
    }

    // The assistant sees the conversation as it is now: the last message is
    // either the user's, or the partial answer to continue.
    final List<ChatMessage> history = List.of(_messages);
    final ChatMessage answer;
    if (_messages.last.role == Role.model) {
      answer = _messages.last;
    } else {
      answer = ChatMessage.model(ui: a2ui.newAnswer(onAction: _onAction));
      _messages.add(answer);
    }
    _current = answer;

    _status = ChatStatus.streaming;
    _error = null;
    thinking
      ..clear()
      ..isPaused = false
      ..isVisible = true;
    notifyListeners();

    // Set when this stream continues a paused answer, until its first text.
    bool isContinuation = answer.text.isNotEmpty;

    _answer = assistant
        .answer(history)
        .listen(
          (chunk) {
            if (chunk.isThought) {
              thinking.addChunk(chunk.text);
              return;
            }
            thinking.isVisible = false;
            answer.text = isContinuation
                ? joinContinuation(answer.text, chunk.text)
                : answer.text + chunk.text;
            isContinuation = false;
            answer.ui?.sync(answer.text);
            notifyListeners();
          },
          onError: (Object error) {
            // Failing works like pausing, so resuming is how to try again.
            _interrupt();
            _error = '$error';
            notifyListeners();
          },
          onDone: () {
            answer.interrupted = false;
            answer.ui?.close();
            _answer = null;
            _current = null;
            thinking.isVisible = false;
            // Context the user sent while this answer was streaming gets an
            // answer of its own.
            if (_messages.last.role == Role.user) {
              _startAnswer();
            } else {
              _status = ChatStatus.idle;
              notifyListeners();
            }
          },
        );
  }

  /// Sends what the user did on an answer's UI as their next message: the
  /// message the model gave the action, or else its name and context.
  void _onAction(A2uiRendererAction action) {
    final String? userMessage = action.userMessage;
    send(
      userMessage != null && userMessage.isNotEmpty
          ? userMessage
          : action.context.isEmpty
          ? action.name
          : '${action.name}: ${jsonEncode(action.context)}',
    );
  }

  /// Removes an answer nothing was written to.
  void _drop(ChatMessage answer) {
    _messages.remove(answer);
    answer.ui?.dispose();
  }

  /// Stops the answer and keeps what has been written of it.
  void _interrupt() {
    // The answer can still fail before it stops, and nothing waits for it.
    _answer?.cancel().ignore();
    _answer = null;
    _status = ChatStatus.paused;
    // A thinking box still on screen stays there, with its dots stopped.
    thinking.isPaused = true;
    _current!.interrupted = true;
  }

  @override
  void dispose() {
    _answer?.cancel().ignore();
    for (final ChatMessage message in _messages) {
      message.ui?.dispose();
    }
    thinking.dispose();
    super.dispose();
  }
}
