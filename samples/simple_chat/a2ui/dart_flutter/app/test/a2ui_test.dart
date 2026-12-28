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
    show AnswerErrorPart, AnswerSurfacePart, AnswerTextPart;
import 'package:a2ui_chat/a2ui.dart';
import 'package:a2ui_chat/chat_controller.dart';
import 'package:a2ui_chat/chat_page.dart';
import 'package:a2ui_chat/main.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_ui/shared_ui.dart';

import 'fake_assistant.dart';

/// Built once: the catalog and the prompt do not change between tests.
final ChatA2ui a2ui = ChatA2ui();

/// A question with its options as buttons, as the model writes it.
const String question = '''
Is the dishwasher for a kitchen you own, or one you rent?
<a2ui>
surface("q1")
root = Row([
  Button(Text("I own it"), action=Event("answer", userMessage="I own it")),
  Button(Text("I rent"), action=Event("answer", userMessage="I rent")),
])
</a2ui>''';

/// A recommendation with a carousel, as the model writes it.
const String recommendation = r'''
Two of our dishwashers fit a 45 cm gap.
<a2ui>
surface("products")
root = MdCarousel(
  [
    {title: "Slim", markdown: "**\$549**\n\n45 cm wide, 9 place settings."},
    {title: "Mini", markdown: "**\$399**\n\nSits on the counter."},
  ],
  selected=$/selected,
  onSelect=Event("select", {product: $/selected}, userMessage=$/selected),
)
</a2ui>
Both are quiet.''';

void main() {
  group('prompt', () {
    test('describes the chat catalog in Express, for protocol 1.0', () {
      final String prompt = a2ui.promptSnippet;
      expect(prompt, contains('MdCarousel'));
      expect(prompt, contains('onSelect (action)'));
      expect(prompt, contains('Button'));
      expect(prompt, isNot(contains('Slider')), reason: 'pruned');
      expect(prompt, isNot(contains('TextField')), reason: 'pruned');
      expect(prompt, contains('<a2ui>'), reason: 'Express blocks');
    });
  });

  group('AnswerUi', () {
    late FakeAssistant assistant;
    late ChatController chat;

    setUp(() {
      assistant = FakeAssistant();
      chat = ChatController(assistant: assistant, a2ui: a2ui);
      addTearDown(chat.dispose);
    });

    test('splits an answer into text and surfaces as it streams', () async {
      chat.send('hi');
      assistant.write(question.substring(0, 60));
      await pumpEventQueue();
      final AnswerUi ui = chat.messages.last.ui!;
      expect(ui.parts, [isA<AnswerTextPart>()]);

      assistant.write(question.substring(60));
      await assistant.finish();
      await pumpEventQueue();

      expect(ui.parts, [isA<AnswerTextPart>(), isA<AnswerSurfacePart>()]);
      final text = ui.parts.first as AnswerTextPart;
      expect(
        text.text,
        'Is the dishwasher for a kitchen you own, or one you rent?',
      );
      final surface = ui.parts.last as AnswerSurfacePart;
      expect(surface.surface.id, 'q1');
      expect(chat.messages.last.text, question, reason: 'kept for the model');
    });

    test('keeps text after a surface as a part of its own', () async {
      chat.send('45 cm');
      assistant.write(recommendation);
      await assistant.finish();
      await pumpEventQueue();

      final AnswerUi ui = chat.messages.last.ui!;
      expect(ui.parts, hasLength(3));
      expect((ui.parts.last as AnswerTextPart).text, 'Both are quiet.');
    });

    test('reports a block that cannot be shown and goes on', () async {
      chat.send('hi');
      assistant.write('Sorry.\n<a2ui>\nroot = Slider(1)\n</a2ui>\nAgain?');
      await assistant.finish();
      await pumpEventQueue();

      final AnswerUi ui = chat.messages.last.ui!;
      expect(ui.parts, [
        isA<AnswerTextPart>(),
        isA<AnswerErrorPart>(),
        isA<AnswerTextPart>(),
      ]);
    });

    test('a pause inside a block shows the surface once the resumed answer '
        'closes it', () async {
      chat.send('hi');
      final int cut = question.indexOf('Button(Text("I rent")');
      assistant.write(question.substring(0, cut));
      await pumpEventQueue();
      chat.pause();

      chat.resume();
      expect(assistant.requests.last.last.text, question.substring(0, cut));
      assistant.write(question.substring(cut));
      await assistant.finish();
      await pumpEventQueue();

      expect(chat.messages.last.text, question);
      final AnswerUi ui = chat.messages.last.ui!;
      expect(ui.parts, [isA<AnswerTextPart>(), isA<AnswerSurfacePart>()]);
      expect((ui.parts.last as AnswerSurfacePart).surface.id, 'q1');
    });

    test('reads the answer again when the text does not extend it', () {
      final AnswerUi ui = a2ui.newAnswer(onAction: (_) {});
      addTearDown(ui.dispose);
      ui.sync('Hello');
      expect((ui.parts.single as AnswerTextPart).text, 'Hello');

      ui.sync(question);
      ui.close();

      expect(ui.parts, [isA<AnswerTextPart>(), isA<AnswerSurfacePart>()]);
      expect((ui.parts.first as AnswerTextPart).text, startsWith('Is the'));
    });
  });

  group('ChatPage', () {
    late FakeAssistant assistant;

    setUp(() => assistant = FakeAssistant());

    Future<void> pumpAnswer(WidgetTester tester, String answer) async {
      await tester.pumpWidget(ChatApp(assistant: assistant, a2ui: a2ui));
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();
      assistant.write(answer);
      await assistant.finish();
      await tester.pumpAndSettle();
    }

    testWidgets('renders the surface after the text', (tester) async {
      await pumpAnswer(tester, question);

      expect(find.byType(MessageBubble), findsNWidgets(2));
      expect(find.text('I own it'), findsOneWidget);
      expect(find.text('I rent'), findsOneWidget);
      expect(find.textContaining('<a2ui>'), findsNothing);
    });

    testWidgets('a button sends its message for the user', (tester) async {
      await pumpAnswer(tester, question);

      await tester.tap(find.text('I rent'));
      // The tap starts the next answer, whose dots animate until it is done.
      await tester.pump();

      expect(assistant.requests, hasLength(2));
      expect(assistant.requests.last.last.role, Role.user);
      expect(assistant.requests.last.last.text, 'I rent');
      expect(find.byTooltip('Pause'), findsOneWidget);
    });

    testWidgets('an action without a message sends its name and context', (
      tester,
    ) async {
      await pumpAnswer(tester, '''
Which one?
<a2ui>
surface("q2")
root = Row([
  Button(Text("Rent"), action=Event("answer", {choice: "rent"})),
  Button(Text("Skip"), action=Event("skip")),
])
</a2ui>''');

      await tester.tap(find.text('Rent'));
      await tester.pump();
      expect(assistant.requests.last.last.text, 'answer: {"choice":"rent"}');

      await assistant.finish();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Skip'));
      await tester.pump();
      expect(assistant.requests.last.last.text, 'skip');
    });

    testWidgets('selecting a card sends the product name', (tester) async {
      await pumpAnswer(tester, recommendation);

      expect(find.byType(MdCarouselView), findsOneWidget);
      expect(find.text('Slim'), findsOneWidget);
      expect(find.text('Both are quiet.', findRichText: true), findsOneWidget);

      await tester.tap(find.text('Select').first);
      await tester.pump();

      expect(assistant.requests.last.last.text, 'Slim');
    });

    testWidgets('the first prompt is still the start', (tester) async {
      await tester.pumpWidget(ChatApp(assistant: assistant, a2ui: a2ui));
      expect(find.text(ChatPage.firstPrompt), findsOneWidget);
    });
  });
}
