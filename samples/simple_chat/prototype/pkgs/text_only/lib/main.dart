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

import 'chat_page.dart';
import 'gemini.dart';
import 'prompt.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final String systemPrompt = await loadSystemPrompt();
  runApp(TextOnlyApp(apiKey: loadGeminiApiKey(), systemPrompt: systemPrompt));
}

class TextOnlyApp extends StatelessWidget {
  const TextOnlyApp({
    super.key,
    required this.apiKey,
    required this.systemPrompt,
  });

  final String apiKey;
  final String systemPrompt;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Chat',
      theme: ThemeData(colorSchemeSeed: Colors.teal),
      home: apiKey.isEmpty
          ? const Scaffold(
              body: Center(child: Text('Set GEMINI_API_KEY to start a chat.')),
            )
          : ChatPage(
              assistant: GeminiAssistant(
                apiKey: apiKey,
                systemPrompt: systemPrompt,
              ),
            ),
    );
  }
}
