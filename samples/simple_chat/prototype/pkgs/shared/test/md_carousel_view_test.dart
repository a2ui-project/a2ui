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

import 'package:shared_ui/shared_ui.dart';

void main() {
  List<MdCarouselItem> cards(int count) => [
    for (int i = 0; i < count; i++)
      (title: 'Model $i', markdown: 'Card **$i**.'),
  ];

  Future<void> pumpCarousel(WidgetTester tester, int count) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 400,
              child: MdCarouselView(items: cards(count)),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  bool shown(WidgetTester tester, String tooltip) => !tester
      .widget<IgnorePointer>(
        find
            .ancestor(
              of: find.byTooltip(tooltip),
              matching: find.byType(IgnorePointer),
            )
            .first,
      )
      .ignoring;

  testWidgets('shows only the arrows that lead somewhere', (tester) async {
    await pumpCarousel(tester, 6);
    expect(shown(tester, 'Scroll left'), isFalse);
    expect(shown(tester, 'Scroll right'), isTrue);

    await tester.tap(find.byTooltip('Scroll right'));
    await tester.pumpAndSettle();
    expect(shown(tester, 'Scroll left'), isTrue);
  });

  testWidgets('hides both arrows when every card fits', (tester) async {
    await pumpCarousel(tester, 1);
    expect(shown(tester, 'Scroll left'), isFalse);
    expect(shown(tester, 'Scroll right'), isFalse);
  });

  testWidgets('shows the forward arrow once more cards arrive', (tester) async {
    await pumpCarousel(tester, 1);
    await pumpCarousel(tester, 6);
    expect(shown(tester, 'Scroll right'), isTrue);
  });

  testWidgets('keeps cards with the same title, in order', (tester) async {
    final List<MdCarouselItem> selected = [];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MdCarouselView(
            items: const [
              (title: 'Mini', markdown: 'First.'),
              (title: 'Mini', markdown: 'Second.'),
            ],
            onSelect: selected.add,
          ),
        ),
      ),
    );

    expect(find.text('Mini'), findsNWidgets(2));
    await tester.tap(find.text('Select').last);
    expect(selected, [(title: 'Mini', markdown: 'Second.')]);
  });
}
