import 'package:a2ui_agent/a2ui_agent.dart'
    show AnswerErrorPart, AnswerPart, AnswerSurfacePart, AnswerTextPart;
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/basic_catalog.dart';
import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:material_ui/material_ui.dart'
    as material_ui
    show Material, MaterialType;

import 'package:shared_ui/shared_ui.dart';

import 'a2ui.dart';
import 'chat_controller.dart';

class ChatPage extends StatefulWidget {
  const ChatPage({super.key, required this.assistant, required this.a2ui});

  final Assistant assistant;
  final ChatA2ui a2ui;

  static const String firstPrompt =
      "Hi, I am looking for a dishwasher. I am overwhelmed with choices and "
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
        ..._buildMessage(
          message,
          // A resumed answer is being written again, so it is marked only
          // while paused.
          interrupted:
              message.interrupted &&
              !(status == ChatStatus.streaming && identical(message, current)),
          // Only the current answer can still be resumed; an earlier one
          // was stopped for good.
          isPaused: status == ChatStatus.paused && identical(message, current),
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

  /// A user message is one bubble. A model answer is its parts in order: a
  /// bubble per run of text, a surface per A2UI block, and a note where a
  /// block could not be shown. The last part carries the answer's marks.
  List<Widget> _buildMessage(
    ChatMessage message, {
    required bool interrupted,
    required bool isPaused,
  }) {
    final AnswerUi? ui = message.ui;
    if (ui == null) {
      return [
        if (message.text.isNotEmpty)
          MessageBubble(
            text: message.text,
            isUser: message.role == Role.user,
            interrupted: interrupted,
            isPaused: isPaused,
          ),
      ];
    }
    final List<AnswerPart<ComponentImplementation>> parts = ui.parts;
    return [
      for (final (int i, AnswerPart<ComponentImplementation> part)
          in parts.indexed)
        switch (part) {
          AnswerTextPart(:final text) => MessageBubble(
            text: text,
            isUser: false,
            interrupted: interrupted && i == parts.length - 1,
            isPaused: isPaused && i == parts.length - 1,
          ),
          // The A2UI components are built on package:material_ui, and need
          // its Material above them, as the page's widgets need the older one.
          AnswerSurfacePart(:final surface) => Padding(
            key: ObjectKey(surface),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            child: material_ui.Material(
              type: material_ui.MaterialType.transparency,
              child: A2uiMarkdown(
                builder: _markdown,
                child: A2uiSurface(surface: surface),
              ),
            ),
          ),
          AnswerErrorPart(:final error) => Padding(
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
    MarkdownBody(
      data: markdown,
      styleSheet: MarkdownStyleSheet(p: style),
      onTapLink: (text, href, title) => openLink(href),
    );
