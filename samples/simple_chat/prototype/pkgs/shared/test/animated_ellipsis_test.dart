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
  Future<void> pumpDots(WidgetTester tester, {double dotSize = 10.0}) =>
      tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(child: AnimatedEllipsis(dotSize: dotSize)),
          ),
        ),
      );

  int visibleDots(WidgetTester tester) => tester
      .widgetList<Opacity>(find.byType(Opacity))
      .where((o) => o.opacity == 1.0)
      .length;

  testWidgets('cycles from one dot to three', (tester) async {
    await pumpDots(tester);

    final counts = <int>[];
    for (var i = 0; i < 12; i++) {
      counts.add(visibleDots(tester));
      await tester.pump(const Duration(milliseconds: 100));
    }

    expect(counts.toSet(), {1, 2, 3});
  });

  testWidgets('keeps its width as the count changes', (tester) async {
    await pumpDots(tester);
    final Size first = tester.getSize(find.byType(AnimatedEllipsis));

    await tester.pump(const Duration(milliseconds: 800));

    expect(tester.getSize(find.byType(AnimatedEllipsis)), first);
  });

  testWidgets('dots are as big as asked', (tester) async {
    await pumpDots(tester, dotSize: 14.0);

    expect(tester.getSize(find.byType(DecoratedBox).first), const Size(14, 14));
  });
}
