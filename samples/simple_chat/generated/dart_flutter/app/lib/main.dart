import 'package:material_ui/material_ui.dart';

import 'package:shared_ui/shared_ui.dart';

import 'a2ui.dart';
import 'chat_controller.dart';
import 'chat_page.dart';
import 'gemini.dart';
import 'prompt.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final String apiKey = loadGeminiApiKey();
  if (apiKey.isEmpty) {
    runApp(
      const MaterialApp(
        home: Scaffold(
          body: Center(child: Text('Set GEMINI_API_KEY to start a chat.')),
        ),
      ),
    );
    return;
  }
  final ChatA2ui a2ui = ChatA2ui(openUrl: (url) => openLink('$url'));
  // The prototype's prompt first: who the assistant is and what it knows.
  // Then how it uses UI, and the agent SDK's description of the catalog.
  final String systemPrompt = [
    await loadSystemPrompt(),
    uiInstructions,
    a2ui.promptSnippet,
  ].join('\n\n---\n\n');
  runApp(
    ChatApp(
      assistant: GeminiAssistant(apiKey: apiKey, systemPrompt: systemPrompt),
      a2ui: a2ui,
    ),
  );
}

/// The chat, themed for the A2UI components and the prototype's widgets.
///
/// A2UI's basic catalog is built on `package:material_ui`, and the widgets
/// shared with the prototype on `package:flutter/material.dart`, so the app
/// is a material_ui app with the bridge that gives the older widgets a theme.
class ChatApp extends StatelessWidget {
  const ChatApp({super.key, required this.assistant, required this.a2ui});

  final Assistant assistant;
  final ChatA2ui a2ui;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Chat',
      theme: ThemeData(colorSchemeSeed: Colors.teal),
      // TODO(flutter_markdown_plus#144): Remove MaterialUiCompatibilityBridge
      // once shared_ui and flutter_markdown_plus migrate to material_ui.
      // ignore: deprecated_member_use
      builder: (context, child) => MaterialUiCompatibilityBridge(child: child!),
      home: ChatPage(assistant: assistant, a2ui: a2ui),
    );
  }
}
