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

import 'package:shared_ui/shared_ui.dart';

void main() {
  Future<void> pumpLayout(WidgetTester tester, List<Widget> messages) =>
      tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ChatLayout(messages: messages, input: const Text('input')),
          ),
        ),
      );

  testWidgets('shows the messages oldest first, above the input', (
    tester,
  ) async {
    await pumpLayout(tester, const [Text('first'), Text('second')]);

    final double first = tester.getTopLeft(find.text('first')).dy;
    final double second = tester.getTopLeft(find.text('second')).dy;
    final double input = tester.getTopLeft(find.text('input')).dy;
    expect(first, lessThan(second));
    expect(second, lessThan(input));
  });

  testWidgets('keeps the newest message in view as the list grows', (
    tester,
  ) async {
    await pumpLayout(tester, [
      for (var i = 0; i < 100; i++) SizedBox(height: 50, child: Text('m$i')),
    ]);

    expect(find.text('m99'), findsOneWidget);
    expect(find.text('m0'), findsNothing);
  });

  testWidgets('caps the width of the column', (tester) async {
    tester.view.physicalSize = const Size(2000, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await pumpLayout(tester, const []);

    expect(tester.getSize(find.byType(ListView)).width, 800);
  });
}
