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
import 'package:flutter_test/flutter_test.dart';
import 'package:plugin_platform_interface/plugin_platform_interface.dart';
import 'package:url_launcher_platform_interface/link.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';

import 'package:shared_ui/shared_ui.dart';

void main() {
  Future<void> pumpBubble(WidgetTester tester, MessageBubble bubble) =>
      tester.pumpWidget(MaterialApp(home: Scaffold(body: bubble)));

  testWidgets('shows the text of a user message as typed', (tester) async {
    await pumpBubble(
      tester,
      const MessageBubble(text: 'I **rent**', isUser: true),
    );

    expect(find.text('I **rent**'), findsOneWidget);
  });

  testWidgets('renders a model message as Markdown', (tester) async {
    await pumpBubble(
      tester,
      const MessageBubble(text: 'Pick the **Slim**.', isUser: false),
    );

    expect(find.textContaining('**'), findsNothing);
    expect(
      find.textContaining('Pick the Slim.', findRichText: true),
      findsOneWidget,
    );
  });

  testWidgets('opens a link that is tapped in a model message', (tester) async {
    final launcher = _FakeUrlLauncher();
    UrlLauncherPlatform.instance = launcher;
    await pumpBubble(
      tester,
      const MessageBubble(
        text: 'See [the Slim](https://example.com/slim).',
        isUser: false,
      ),
    );

    await tester.tapOnText(find.textRange.ofSubstring('the Slim'));
    await tester.pumpAndSettle();

    expect(launcher.launched, ['https://example.com/slim']);
  });

  testWidgets('marks an interrupted answer as paused or stopped', (
    tester,
  ) async {
    await pumpBubble(
      tester,
      const MessageBubble(
        text: 'Partial',
        isUser: false,
        interrupted: true,
        isPaused: true,
      ),
    );
    expect(find.text('Paused'), findsOneWidget);

    await pumpBubble(
      tester,
      const MessageBubble(text: 'Partial', isUser: false, interrupted: true),
    );
    expect(find.text('Stopped'), findsOneWidget);
  });

  testWidgets('shows the alt text when an image cannot load', (tester) async {
    await pumpBubble(
      tester,
      const MessageBubble(
        text: '![Just Shining Eco](https://example.com/eco.png)',
        isUser: false,
      ),
    );
    // Network requests fail in tests, so the image falls back to its alt text.
    await tester.pumpAndSettle();

    expect(find.text('Just Shining Eco'), findsOneWidget);
  });
}

/// Records the URLs that `url_launcher` is asked to open.
class _FakeUrlLauncher extends UrlLauncherPlatform
    with MockPlatformInterfaceMixin {
  final List<String> launched = [];

  @override
  LinkDelegate? get linkDelegate => null;

  @override
  Future<bool> canLaunch(String url) async => true;

  @override
  Future<bool> launchUrl(String url, LaunchOptions options) async {
    launched.add(url);
    return true;
  }
}
