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

import 'package:material_ui/material_ui.dart';

import 'package:shared_ui/shared_ui.dart';

import 'chat_controller.dart';

class ChatPage extends StatefulWidget {
  const ChatPage({super.key, required this.assistant});

  final Assistant assistant;

  static const String firstPrompt =
      'Hi, I am looking for a dishwasher. I am overwhelmed with choices and '
      "don't know where to start.";

  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  late final ChatController _chat = ChatController(assistant: widget.assistant);

  @override
  void dispose() {
    _chat.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: ListenableBuilder(
        listenable: _chat,
        builder: (context, _) => ChatLayout(
          messages: _buildMessages(),
          input: ChatInputPane(
            status: _chat.status,
            initialText: ChatPage.firstPrompt,
            onSend: _chat.send,
            onPause: _chat.pause,
            onResume: _chat.resume,
            onCancel: _chat.cancel,
          ),
        ),
      ),
    );
  }

  List<Widget> _buildMessages() {
    final ChatStatus status = _chat.status;
    final ChatMessage? current = _chat.currentAnswer;
    final String? error = _chat.error;
    return [
      for (final message in _chat.messages) ...[
        if (message.text.isNotEmpty)
          MessageBubble(
            text: message.text,
            isUser: message.role == Role.user,
            interruption: _interruptionOf(message, status, current),
          ),
        // Kept with the current answer, above any context the user sends
        // meanwhile.
        if (identical(message, current)) ...[
          ThinkingBox(controller: _chat.thinking),
          // Once the answer is streaming the thinking box is gone, so the
          // dots carry on under the answer instead.
          if (status == ChatStatus.streaming && !_chat.thinking.isVisible)
            const Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                child: AnimatedEllipsis(),
              ),
            ),
        ],
      ],
      if (error != null)
        Padding(
          padding: const EdgeInsets.all(8),
          child: Text(
            'Could not get an answer: $error\n'
            'Resume to try again, or cancel.',
            style: TextStyle(color: Theme.of(context).colorScheme.error),
          ),
        ),
    ];
  }
}

/// How [message] shows that the user interrupted it, given the chat's
/// [status] and its [current] answer.
Interruption _interruptionOf(
  ChatMessage message,
  ChatStatus status,
  ChatMessage? current,
) {
  if (!message.interrupted) return Interruption.none;
  final bool isCurrent = identical(message, current);
  // A resumed answer is being written again, so it is marked only while
  // paused.
  if (isCurrent && status == ChatStatus.streaming) return Interruption.none;
  // Only the current answer can still be resumed; an earlier one was stopped
  // for good.
  if (isCurrent && status == ChatStatus.paused) return Interruption.paused;
  return Interruption.stopped;
}
