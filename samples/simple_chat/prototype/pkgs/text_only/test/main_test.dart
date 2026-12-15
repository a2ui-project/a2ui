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
import 'package:material_ui/material_ui.dart';
import 'package:text_only/chat_page.dart';
import 'package:text_only/main.dart';

void main() {
  testWidgets('without an API key, asks for it instead of the chat', (
    tester,
  ) async {
    await tester.pumpWidget(const TextOnlyApp(apiKey: '', systemPrompt: ''));

    expect(find.text('Set GEMINI_API_KEY to start a chat.'), findsOneWidget);
    expect(find.byType(ChatPage), findsNothing);
    expect(find.byType(IconButton), findsNothing);
    expect(find.byType(TextField), findsNothing);
  });

  testWidgets('with an API key, shows the chat', (tester) async {
    await tester.pumpWidget(
      const TextOnlyApp(apiKey: 'a-key', systemPrompt: ''),
    );

    expect(find.byType(ChatPage), findsOneWidget);
    expect(find.text(ChatPage.firstPrompt), findsOneWidget);
  });
}
