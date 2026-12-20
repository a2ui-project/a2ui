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

import 'package:a2ui_agent/a2ui_agent.dart'
    show AnswerErrorPart, AnswerPart, AnswerSurfacePart, AnswerTextPart;
import 'package:a2ui_core/a2ui_core.dart' show A2uiError, SurfaceModel;
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/basic_catalog.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_ui/shared_ui.dart';

import 'a2ui.dart';
import 'chat_controller.dart';

class ChatPage extends StatefulWidget {
  const ChatPage({super.key, required this.assistant, required this.a2ui});

  final Assistant assistant;
  final ChatA2ui a2ui;

  static const String firstPrompt =
      'Hi, I am looking for a dishwasher. I am overwhelmed with choices and '
      "don't know where to start.";

  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  late final ChatController _chat = ChatController(
    assistant: widget.assistant,
    a2ui: widget.a2ui,
  );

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
        ..._buildMessage(message, _interruptionOf(message, status, current)),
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

  /// A user message is one bubble. A model answer is its parts in order: a
  /// bubble per run of text, a surface per A2UI block, and a note where a
  /// block could not be shown. The last part carries the answer's marks.
  List<Widget> _buildMessage(ChatMessage message, Interruption interruption) {
    final AnswerUi? ui = message.ui;
    if (ui == null) {
      return [
        if (message.text.isNotEmpty)
          MessageBubble(
            text: message.text,
            isUser: message.role == Role.user,
            interruption: interruption,
          ),
      ];
    }
    final List<AnswerPart<ComponentImplementation>> parts = ui.parts;
    return [
      for (final (int i, AnswerPart<ComponentImplementation> part)
          in parts.indexed)
        switch (part) {
          AnswerTextPart(:final String text) => MessageBubble(
            text: text,
            isUser: false,
            interruption: i == parts.length - 1
                ? interruption
                : Interruption.none,
          ),
          AnswerSurfacePart(
            :final SurfaceModel<ComponentImplementation> surface,
          ) =>
            Padding(
              key: ObjectKey(surface),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
              child: A2uiMarkdown(
                builder: _markdown,
                child: A2uiSurface(surface: surface),
              ),
            ),
          AnswerErrorPart(:final A2uiError error) => Padding(
            padding: const EdgeInsets.all(8),
            child: Text(
              'Could not show a part of this answer: $error',
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
        },
    ];
  }
}

/// Renders the Markdown of a surface's Text with [style] as its paragraph
/// style, with links that open like the ones in a bubble.
Widget _markdown(BuildContext context, String markdown, TextStyle style) =>
    // TODO(flutter_markdown_plus#144): Remove MaterialUiCompatibilityBridge
    // once flutter_markdown_plus migrates to package:material_ui.
    // ignore: deprecated_member_use
    MaterialUiCompatibilityBridge(
      child: MarkdownBody(
        data: markdown,
        styleSheet: MarkdownStyleSheet(p: style),
        onTapLink: (text, href, title) => openLink(href),
      ),
    );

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
