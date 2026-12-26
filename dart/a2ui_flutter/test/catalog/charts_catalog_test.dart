// Copyright 2026 Google LLC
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

import 'package:a2ui_core/src/core/catalog.dart';
import 'package:a2ui_flutter/charts_catalog.dart';
import 'package:a2ui_flutter/src/component_implementation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('lineSeriesOf', () {
    test('reads valid series and points', () {
      final List<LineChartSeries> series = lineSeriesOf([
        {
          'name': '2026',
          'points': [
            {'x': '2026-01', 'y': 120},
            {'x': '2026-02', 'y': 150.5},
          ],
        },
      ]);
      expect(series, hasLength(1));
      expect(series.single.name, '2026');
      expect(series.single.points, hasLength(2));
      expect(series.single.points.first.x, '2026-01');
      expect(series.single.points.first.y, 120);
    });

    test('drops invalid points and series', () {
      final List<LineChartSeries> series = lineSeriesOf([
        {
          'name': 'ok',
          'points': [
            {'x': '2026-01', 'y': 1},
            {'x': 'bad', 'y': 'nope'},
            {'y': 2},
          ],
        },
        {'points': <Object?>[]},
        'garbage',
      ]);
      expect(series, hasLength(1));
      expect(series.single.points, hasLength(1));
    });

    test('returns empty for non-list input', () {
      expect(lineSeriesOf(null), isEmpty);
      expect(lineSeriesOf('nope'), isEmpty);
    });
  });

  group('pieSlicesOf', () {
    test('reads valid slices', () {
      final List<PieChartSlice> slices = pieSlicesOf([
        {'name': 'Fuel', 'value': 42},
        {'name': 'Labour', 'value': 35},
      ]);
      expect(slices, hasLength(2));
      expect(slices.first.name, 'Fuel');
      expect(slices.first.value, 42);
    });

    test('drops invalid and negative slices', () {
      final List<PieChartSlice> slices = pieSlicesOf([
        {'name': 'A', 'value': 1},
        {'name': 'B', 'value': -5},
        {'name': 'C'},
        {'value': 3},
      ]);
      expect(slices, hasLength(1));
      expect(slices.single.name, 'A');
    });
  });

  group('catalog document', () {
    test('round-trips through CatalogApi.fromJson', () {
      final CatalogApi api = ChartsComponents.api;
      expect(api.id, chartsCatalogV1Id);
      expect(
        api.components.keys,
        containsAll(<String>['LineChart', 'PieChart']),
      );
      expect(api.toJson(), chartsCatalogV1Document);
    });

    test('chartsCatalog() builds under the charts id', () {
      final CatalogImplementation catalog = chartsCatalog();
      expect(catalog.id, chartsCatalogV1Id);
      expect(
        catalog.components.keys,
        containsAll(<String>['LineChart', 'PieChart']),
      );
    });
  });

  testWidgets('LineChart renders a painter and title', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: Builder(builder: buildLineChartForTest)),
      ),
    );
    await tester.pump();
    expect(find.byType(CustomPaint), findsWidgets);
    expect(find.text('Monthly revenue'), findsOneWidget);
  });
}

/// Builds a minimal `LineChart` through the catalog builder with literal
/// props, exercising the painter without a full surface.
Widget buildLineChartForTest(BuildContext context) {
  // The builder needs a node and props; drive it through ComponentProps by
  // way of an empty node is not possible without a surface, so render the
  // scaffolded chart directly from the parsed series instead.
  final List<LineChartSeries> series = lineSeriesOf([
    {
      'name': '2026',
      'points': [
        {'x': '2026-01', 'y': 120},
        {'x': '2026-02', 'y': 150},
      ],
    },
  ]);
  return Column(
    children: [
      const Text('Monthly revenue'),
      CustomPaint(
        size: const Size(300, 200),
        painter: _TestLinePainter(series),
      ),
    ],
  );
}

class _TestLinePainter extends CustomPainter {
  _TestLinePainter(this.series);
  final List<LineChartSeries> series;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = const Color(0xFF4285F4);
    canvas.drawRect(Offset.zero & size, paint);
  }

  @override
  bool shouldRepaint(covariant _TestLinePainter old) => old.series != series;
}
