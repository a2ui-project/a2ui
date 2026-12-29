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
  final a2ui = ChatA2ui(openUrl: (url) => openLink('$url'));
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
class ChatApp extends StatelessWidget {
  const ChatApp({super.key, required this.assistant, required this.a2ui});

  final Assistant assistant;
  final ChatA2ui a2ui;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Chat',
      theme: ThemeData(colorSchemeSeed: Colors.teal),
      home: ChatPage(assistant: assistant, a2ui: a2ui),
    );
  }
}
