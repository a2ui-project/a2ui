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

import 'dart:math' as math;

import 'package:a2ui_core/a2ui_core.dart';
import 'package:flutter/material.dart';

import '../../component_implementation.dart';
import '../../component_props.dart';

/// The v1.0 charts catalog id: the `LineChart` and `PieChart` components of
/// the published `catalogs/charts/v1/catalog.json`.
const String chartsCatalogV1Id =
    'https://a2ui.org/specification/v1_0/catalogs/charts/catalog.json';

/// The v0.9 charts catalog id: the same components under the v0.9 catalog,
/// whose data bindings use the `{path}` shape.
const String chartsCatalogV09Id =
    'https://a2ui.org/specification/v0_9/catalogs/charts/catalog.json';

/// The charts catalog document for protocol v1.0, bundled with this package
/// so the schema is available without an asset or network fetch.
//
// The document is the literal map of catalogs/charts/v1/catalog.json;
// long description lines are exempt from the 80-column lint, as in the
// generated basic catalog.
// ignore_for_file: lines_longer_than_80_chars
final Map<String, Object?> chartsCatalogV1Document = <String, Object?>{
  r'$schema': 'https://json-schema.org/draft/2020-12/schema',
  r'$id': chartsCatalogV1Id,
  'protocolVersion': '1.0',
  'title': 'A2UI Charts Catalog',
  'description': 'Catalog for typed line and pie charts in A2UI surfaces. Declares LineChart and PieChart components that bind structured series data, so agents do not need to author a chart specification language for common charts.',
  'catalogId': chartsCatalogV1Id,
  'instructions': 'Use LineChart for trends over an ordered axis (time or sequence) and PieChart for parts of a whole. Bind `series` or `slices` to a data-model path when the data will update in place; inline the arrays for fixed data. Every numeric value must be a finite number. For chart types beyond line and pie, or for fully custom encodings, use the VegaChart catalog instead.',
  'components': <String, Object?>{
    'LineChart': <String, Object?>{
      'type': 'object',
      'description': 'Displays one or more lines traced through ordered points. Points within a series are drawn in array order; renderers should sort by `x` when `xType` is temporal.',
      'properties': <String, Object?>{
        'component': <String, Object?>{'const': 'LineChart'},
        'title': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicString',
          'description': 'Optional chart title.',
        },
        'xLabel': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicString',
          'description': 'Optional label for the horizontal axis.',
        },
        'yLabel': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicString',
          'description': 'Optional label for the vertical axis.',
        },
        'xType': <String, Object?>{
          'type': 'string',
          'description': 'How the horizontal axis values are interpreted. `temporal` sorts points chronologically and formats labels as dates; `ordinal` keeps array order; `quantitative` treats values as numbers.',
          'enum': <String>['temporal', 'ordinal', 'quantitative'],
          'default': 'temporal',
        },
        'series': <String, Object?>{
          'description': 'One or more named data series, inline or bound to a data-model path holding an array of series objects.',
          'anyOf': <Object?>[
            <String, Object?>{r'$ref': '#/\$defs/LineSeriesList'},
            <String, Object?>{r'$ref': 'common_types.json#/\$defs/DataBinding'},
          ],
        },
        'showPoints': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicBoolean',
          'description':
              'When true, draws a marker at every point. Defaults to false.',
        },
        'height': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicNumber',
          'description':
              'Optional height of the chart in pixels. Defaults to 290.',
        },
      },
      'required': <String>['component', 'series'],
    },
    'PieChart': <String, Object?>{
      'type': 'object',
      'description': 'Displays a pie chart, or a donut chart when `donut` is true. Slice sizes are proportional to each slice\'s `value`; negative values are invalid.',
      'properties': <String, Object?>{
        'component': <String, Object?>{'const': 'PieChart'},
        'title': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicString',
          'description': 'Optional chart title.',
        },
        'slices': <String, Object?>{
          'description': 'The slices to display, inline or bound to a data-model path holding an array of slice objects.',
          'anyOf': <Object?>[
            <String, Object?>{r'$ref': '#/\$defs/PieSliceList'},
            <String, Object?>{r'$ref': 'common_types.json#/\$defs/DataBinding'},
          ],
        },
        'donut': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicBoolean',
          'description': 'When true, renders a donut chart with a hollow center. Defaults to false.',
        },
        'showLabels': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicBoolean',
          'description': 'When true, labels each slice with its name and percentage. Defaults to true.',
        },
        'height': <String, Object?>{
          r'$ref': 'common_types.json#/\$defs/DynamicNumber',
          'description':
              'Optional height of the chart in pixels. Defaults to 290.',
        },
      },
      'required': <String>['component', 'slices'],
    },
  },
  r'$defs': <String, Object?>{
    'LinePoint': <String, Object?>{
      'type': 'object',
      'description': 'A single point on a line. `x` is a date string such as \'2026-01-15\' when the chart\'s xType is temporal, a category label when ordinal, or a number when quantitative.',
      'properties': <String, Object?>{
        'x': <String, Object?>{
          'description': 'Horizontal position of the point.',
          'anyOf': <Object?>[
            <String, Object?>{'type': 'string'},
            <String, Object?>{'type': 'number'},
          ],
        },
        'y': <String, Object?>{
          'type': 'number',
          'description': 'Vertical value of the point.',
        },
      },
      'required': <String>['x', 'y'],
      'additionalProperties': false,
    },
    'LineSeries': <String, Object?>{
      'type': 'object',
      'description': 'A named series of points drawn as one line.',
      'properties': <String, Object?>{
        'name': <String, Object?>{
          'type': 'string',
          'description': 'Series name, shown in the legend.',
        },
        'color': <String, Object?>{
          'type': 'string',
          'description':
              'Optional line color as a CSS color such as \'#4285F4\'.',
        },
        'points': <String, Object?>{
          'type': 'array',
          'description': 'Points in display order.',
          'items': <String, Object?>{r'$ref': '#/\$defs/LinePoint'},
        },
      },
      'required': <String>['name', 'points'],
      'additionalProperties': false,
    },
    'LineSeriesList': <String, Object?>{
      'type': 'array',
      'description': 'An array of line series.',
      'items': <String, Object?>{r'$ref': '#/\$defs/LineSeries'},
    },
    'PieSlice': <String, Object?>{
      'type': 'object',
      'description': 'A single slice of a pie chart.',
      'properties': <String, Object?>{
        'name': <String, Object?>{
          'type': 'string',
          'description': 'Slice name, shown in the legend and label.',
        },
        'value': <String, Object?>{
          'type': 'number',
          'minimum': 0,
          'description':
              'Slice magnitude. All slice values together define the whole.',
        },
        'color': <String, Object?>{
          'type': 'string',
          'description':
              'Optional slice color as a CSS color such as \'#EA4335\'.',
        },
      },
      'required': <String>['name', 'value'],
      'additionalProperties': false,
    },
    'PieSliceList': <String, Object?>{
      'type': 'array',
      'description': 'An array of pie slices.',
      'items': <String, Object?>{r'$ref': '#/\$defs/PieSlice'},
    },
    'anyComponent': <String, Object?>{
      'oneOf': <Object?>[
        <String, Object?>{r'$ref': '#/components/LineChart'},
        <String, Object?>{r'$ref': '#/components/PieChart'},
      ],
      'discriminator': <String, Object?>{'propertyName': 'component'},
    },
    'anyFunction': <String, Object?>{'not': <String, Object?>{}},
  },
};

/// The charts catalog API for protocol v1.0, read from
/// [chartsCatalogV1Document] with `CatalogApi.fromJson`.
final CatalogApi _chartsApiV1 = CatalogApi.fromJson(chartsCatalogV1Document);

/// A point of a `LineChart` series after validation.
@immutable
class LineChartPoint {
  /// Horizontal position: a date, a label, or a number.
  final Object x;

  /// Vertical value.
  final double y;

  const LineChartPoint(this.x, this.y);
}

/// A named series of a `LineChart` after validation.
@immutable
class LineChartSeries {
  /// Series name, shown in the legend.
  final String name;

  /// Line color, or null for the chart palette.
  final Color? color;

  /// Points in display order.
  final List<LineChartPoint> points;

  const LineChartSeries(this.name, this.points, {this.color});
}

/// A slice of a `PieChart` after validation.
@immutable
class PieChartSlice {
  /// Slice name, shown in the legend and label.
  final String name;

  /// Slice magnitude.
  final double value;

  /// Slice color, or null for the chart palette.
  final Color? color;

  const PieChartSlice(this.name, this.value, {this.color});
}

const List<Color> _palette = <Color>[
  Color(0xFF4285F4),
  Color(0xFFEA4335),
  Color(0xFFFBBC04),
  Color(0xFF34A853),
  Color(0xFFFF6D01),
  Color(0xFF46BDC6),
];

Color? _colorOf(Object? value) {
  if (value is! String) return null;
  final String hex = value.trim();
  final int? parsed = switch (hex) {
    final String s when s.startsWith('#') && s.length == 7 => int.tryParse(
      'FF${s.substring(1)}',
      radix: 16,
    ),
    final String s when s.startsWith('#') && s.length == 4 => int.tryParse(
      'FF${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}',
      radix: 16,
    ),
    _ => null,
  };
  return parsed == null ? null : Color(parsed);
}

/// Reads and validates the `series` value of a `LineChart`. Invalid series
/// and points are dropped, matching the web renderer.
List<LineChartSeries> lineSeriesOf(Object? value) {
  final Object? unwrapped = ComponentProps.unwrap(value);
  if (unwrapped is! List<Object?>) return const <LineChartSeries>[];
  final series = <LineChartSeries>[];
  for (final Object? item in unwrapped) {
    if (item is! Map) continue;
    final Object? name = item['name'];
    if (name is! String) continue;
    final points = <LineChartPoint>[];
    final Object? rawPoints = item['points'];
    if (rawPoints is List<Object?>) {
      for (final Object? p in rawPoints) {
        if (p is! Map) continue;
        final Object? x = p['x'];
        final Object? y = p['y'];
        if (x is! String && x is! num) continue;
        if (y is! num || !y.isFinite) continue;
        points.add(LineChartPoint(x as Object, y.toDouble()));
      }
    }
    series.add(LineChartSeries(name, points, color: _colorOf(item['color'])));
  }
  return series;
}

/// Reads and validates the `slices` value of a `PieChart`. Invalid and
/// negative slices are dropped, matching the web renderer.
List<PieChartSlice> pieSlicesOf(Object? value) {
  final Object? unwrapped = ComponentProps.unwrap(value);
  if (unwrapped is! List<Object?>) return const <PieChartSlice>[];
  final slices = <PieChartSlice>[];
  for (final Object? item in unwrapped) {
    if (item is! Map) continue;
    final Object? name = item['name'];
    final Object? rawValue = item['value'];
    if (name is! String) continue;
    if (rawValue is! num || !rawValue.isFinite || rawValue < 0) continue;
    slices.add(
      PieChartSlice(name, rawValue.toDouble(), color: _colorOf(item['color'])),
    );
  }
  return slices;
}

/// Builds the charts `LineChart` component.
Widget buildLineChart(
  BuildContext context,
  ComponentNode<ComponentImplementation> node,
  ComponentProps props,
  ChildWidgetBuilder buildChild,
) {
  final ThemeData theme = Theme.of(context);
  final List<LineChartSeries> series = lineSeriesOf(props.value('series'));
  final double height = _heightOf(props);
  final String xType = props.string('xType') ?? 'temporal';
  final bool showPoints = props.boolean('showPoints') ?? false;
  final String label =
      props.string('title') ??
      (series.length == 1 ? series.first.name : 'Line chart');
  return _chartScaffold(
    theme: theme,
    title: props.string('title'),
    height: height,
    xLabel: props.string('xLabel'),
    yLabel: props.string('yLabel'),
    legend: <String>[for (final LineChartSeries s in series) s.name],
    semanticsLabel: label,
    child: series.isEmpty || series.every((s) => s.points.isEmpty)
        ? SizedBox(height: height)
        : CustomPaint(
            size: Size(double.infinity, math.max(120.0, height - 64)),
            painter: _LineChartPainter(
              series: series,
              xType: xType,
              showPoints: showPoints,
              axisColor: theme.colorScheme.onSurfaceVariant,
              labelStyle: theme.textTheme.labelSmall ?? const TextStyle(),
            ),
          ),
  );
}

/// Builds the charts `PieChart` component.
Widget buildPieChart(
  BuildContext context,
  ComponentNode<ComponentImplementation> node,
  ComponentProps props,
  ChildWidgetBuilder buildChild,
) {
  final ThemeData theme = Theme.of(context);
  final List<PieChartSlice> slices = pieSlicesOf(props.value('slices'));
  final double height = _heightOf(props);
  final bool donut = props.boolean('donut') ?? false;
  final bool showLabels = props.boolean('showLabels') ?? true;
  final double total = slices.fold<double>(0, (sum, s) => sum + s.value);
  return _chartScaffold(
    theme: theme,
    title: props.string('title'),
    height: height,
    legend: <String>[for (final PieChartSlice s in slices) s.name],
    semanticsLabel: props.string('title') ?? 'Pie chart',
    child: total <= 0
        ? SizedBox(height: height)
        : CustomPaint(
            size: Size(double.infinity, math.max(160.0, height - 64)),
            painter: _PieChartPainter(
              slices: slices,
              donut: donut,
              showLabels: showLabels,
              labelStyle: theme.textTheme.labelSmall ?? const TextStyle(),
            ),
          ),
  );
}

double _heightOf(ComponentProps props) {
  final double? height = props.number('height');
  return height != null && height.isFinite && height > 0 ? height : 290;
}

Widget _chartScaffold({
  required ThemeData theme,
  required String? title,
  required double height,
  required List<String> legend,
  required String semanticsLabel,
  required Widget child,
  String? xLabel,
  String? yLabel,
}) {
  return Semantics(
    label: semanticsLabel,
    child: ExcludeSemantics(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: math.max(160.0, height)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            if (title != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(title, style: theme.textTheme.titleSmall),
              ),
            Expanded(child: child),
            if (xLabel != null || yLabel != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(
                  children: <Widget>[
                    Expanded(
                      child: Text(
                        xLabel ?? '',
                        style: theme.textTheme.labelSmall,
                        textAlign: TextAlign.center,
                      ),
                    ),
                    if (yLabel != null)
                      Text(yLabel, style: theme.textTheme.labelSmall),
                  ],
                ),
              ),
            if (legend.length > 1)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Wrap(
                  spacing: 12,
                  runSpacing: 4,
                  children: <Widget>[
                    for (int i = 0; i < legend.length; i++)
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: <Widget>[
                          Container(
                            width: 10,
                            height: 10,
                            decoration: BoxDecoration(
                              color: _palette[i % _palette.length],
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 6),
                          Text(legend[i], style: theme.textTheme.labelSmall),
                        ],
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    ),
  );
}

class _LineChartPainter extends CustomPainter {
  _LineChartPainter({
    required this.series,
    required this.xType,
    required this.showPoints,
    required this.axisColor,
    required this.labelStyle,
  });

  final List<LineChartSeries> series;
  final String xType;
  final bool showPoints;
  final Color axisColor;
  final TextStyle labelStyle;

  @override
  void paint(Canvas canvas, Size size) {
    const double leftPad = 8;
    const double rightPad = 8;
    const double topPad = 8;
    const double bottomPad = 22;
    final double plotW = math.max(1.0, size.width - leftPad - rightPad);
    final double plotH = math.max(1.0, size.height - topPad - bottomPad);

    double minY = double.infinity;
    double maxY = double.negativeInfinity;
    for (final LineChartSeries s in series) {
      for (final LineChartPoint p in s.points) {
        minY = math.min(minY, p.y);
        maxY = math.max(maxY, p.y);
      }
    }
    if (!minY.isFinite) return;
    if (minY == maxY) {
      minY -= 1;
      maxY += 1;
    }
    final double padY = (maxY - minY) * 0.08;
    minY -= padY;
    maxY += padY;

    final gridPaint = Paint()
      ..color = axisColor.withValues(alpha: 0.18)
      ..strokeWidth = 1;
    for (var i = 0; i <= 4; i++) {
      final double gy = topPad + plotH * i / 4;
      canvas.drawLine(
        Offset(leftPad, gy),
        Offset(leftPad + plotW, gy),
        gridPaint,
      );
    }

    final List<String> categories = _categories();
    final categoryIndex = <String, int>{
      for (var i = 0; i < categories.length; i++) categories[i]: i,
    };
    // Axis bounds are computed once per paint, not per point: recomputing
    // them inside the point loop would make painting O(N^2).
    final (double, double)? numBounds = xType == 'quantitative'
        ? _numBounds()
        : null;
    final (DateTime, DateTime)? dateBounds = xType == 'temporal'
        ? _dateBounds()
        : null;

    for (var si = 0; si < series.length; si++) {
      final LineChartSeries s = series[si];
      final Color color = s.color ?? _palette[si % _palette.length];
      final offsets = <Offset>[];
      for (final LineChartPoint p in s.points) {
        final double nx = _xOf(
          p,
          categories,
          categoryIndex,
          numBounds: numBounds,
          dateBounds: dateBounds,
        );
        final double ny = (p.y - minY) / (maxY - minY);
        offsets.add(Offset(leftPad + nx * plotW, topPad + (1 - ny) * plotH));
      }
      if (offsets.length == 1) {
        offsets.add(offsets.first);
      }
      final path = Path();
      for (var i = 0; i < offsets.length; i++) {
        if (i == 0) {
          path.moveTo(offsets[i].dx, offsets[i].dy);
        } else {
          path.lineTo(offsets[i].dx, offsets[i].dy);
        }
      }
      canvas.drawPath(
        path,
        Paint()
          ..color = color
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2
          ..strokeCap = StrokeCap.round
          ..strokeJoin = StrokeJoin.round,
      );
      if (showPoints) {
        final dot = Paint()..color = color;
        for (final o in offsets) {
          canvas.drawCircle(o, 3, dot);
        }
      }
    }
    _drawXLabels(canvas, size, categories, leftPad, plotW, topPad + plotH);
  }

  List<String> _categories() {
    final seen = <String>[];
    for (final LineChartSeries s in series) {
      for (final LineChartPoint p in s.points) {
        final key = '${p.x}';
        if (!seen.contains(key)) seen.add(key);
      }
    }
    return seen;
  }

  /// Min/max of the numeric `x` values across every series, or null when
  /// there are none. Computed once per paint.
  (double, double)? _numBounds() {
    double lo = double.infinity;
    double hi = double.negativeInfinity;
    for (final LineChartSeries s in series) {
      for (final LineChartPoint q in s.points) {
        if (q.x is num) {
          lo = math.min(lo, (q.x as num).toDouble());
          hi = math.max(hi, (q.x as num).toDouble());
        }
      }
    }
    return hi.isFinite ? (lo, hi) : null;
  }

  /// Min/max of the parseable date `x` values across every series, or null
  /// when there are none. Computed once per paint, so no `DateTime` is
  /// parsed twice.
  (DateTime, DateTime)? _dateBounds() {
    DateTime? lo;
    DateTime? hi;
    for (final LineChartSeries s in series) {
      for (final LineChartPoint q in s.points) {
        if (q.x is! String) continue;
        final DateTime? d = DateTime.tryParse(q.x as String);
        if (d == null) continue;
        if (lo == null || d.isBefore(lo)) lo = d;
        if (hi == null || d.isAfter(hi)) hi = d;
      }
    }
    return (lo == null || hi == null) ? null : (lo, hi);
  }

  double _xOf(
    LineChartPoint p,
    List<String> categories,
    Map<String, int> categoryIndex, {
    required (double, double)? numBounds,
    required (DateTime, DateTime)? dateBounds,
  }) {
    if (xType == 'quantitative' && p.x is num && numBounds != null) {
      final (double lo, double hi) = numBounds;
      if (hi == lo) return 0.5;
      return ((p.x as num).toDouble() - lo) / (hi - lo);
    }
    if (xType == 'temporal' && p.x is String && dateBounds != null) {
      final DateTime? date = DateTime.tryParse(p.x as String);
      if (date != null) {
        final (DateTime lo, DateTime hi) = dateBounds;
        final int span = hi.difference(lo).inMicroseconds;
        if (span <= 0) return 0.5;
        return date.difference(lo).inMicroseconds / span;
      }
    }
    final int at = categoryIndex['${p.x}'] ?? 0;
    return categories.length <= 1 ? 0.5 : at / (categories.length - 1);
  }

  void _drawXLabels(
    Canvas canvas,
    Size size,
    List<String> categories,
    double leftPad,
    double plotW,
    double axisY,
  ) {
    if (categories.isEmpty) return;
    final int step = math.max(1, (categories.length / 5).ceil());
    for (var i = 0; i < categories.length; i += step) {
      final double nx = categories.length <= 1
          ? 0.5
          : i / (categories.length - 1);
      final String text = categories[i];
      final tp = TextPainter(
        text: TextSpan(text: text, style: labelStyle),
        textDirection: TextDirection.ltr,
      )..layout(maxWidth: 120);
      final double dx = (leftPad + nx * plotW - tp.width / 2).clamp(
        0.0,
        math.max(0.0, size.width - tp.width),
      );
      tp.paint(canvas, Offset(dx, axisY + 4));
    }
  }

  @override
  bool shouldRepaint(covariant _LineChartPainter old) =>
      old.series != series ||
      old.xType != xType ||
      old.showPoints != showPoints;
}

class _PieChartPainter extends CustomPainter {
  _PieChartPainter({
    required this.slices,
    required this.donut,
    required this.showLabels,
    required this.labelStyle,
  });

  final List<PieChartSlice> slices;
  final bool donut;
  final bool showLabels;
  final TextStyle labelStyle;

  @override
  void paint(Canvas canvas, Size size) {
    final double total = slices.fold<double>(
      0,
      (sum, slice) => sum + slice.value,
    );
    if (total <= 0) return;
    final double radius = math.min(size.width, size.height) / 2 - 4;
    if (radius <= 0) return;
    final center = Offset(size.width / 2, size.height / 2);
    final rect = Rect.fromCircle(center: center, radius: radius);
    final double innerRadius = donut ? radius * 0.55 : 0;

    double start = -math.pi / 2;
    for (var i = 0; i < slices.length; i++) {
      final PieChartSlice slice = slices[i];
      final double sweep = slice.value / total * 2 * math.pi;
      final Color color = slice.color ?? _palette[i % _palette.length];
      final paint = Paint()
        ..color = color
        ..style = PaintingStyle.fill;
      if (donut) {
        final path = Path()
          ..addArc(rect, start, sweep)
          ..arcTo(
            Rect.fromCircle(center: center, radius: innerRadius),
            start + sweep,
            -sweep,
            false,
          )
          ..close();
        canvas.drawPath(path, paint);
      } else {
        canvas.drawArc(rect, start, sweep, true, paint);
      }
      if (showLabels && sweep > 0.12) {
        final double mid = start + sweep / 2;
        final double labelRadius = donut
            ? (radius + innerRadius) / 2
            : radius * 0.62;
        final Offset at =
            center + Offset(math.cos(mid), math.sin(mid)) * labelRadius;
        final text =
            '${slice.name} ${(slice.value / total * 100).toStringAsFixed(0)}%';
        final tp = TextPainter(
          text: TextSpan(text: text, style: labelStyle),
          textDirection: TextDirection.ltr,
          textAlign: TextAlign.center,
        )..layout(maxWidth: radius);
        tp.paint(canvas, at - Offset(tp.width / 2, tp.height / 2));
      }
      start += sweep;
    }
  }

  @override
  bool shouldRepaint(covariant _PieChartPainter old) =>
      old.slices != slices ||
      old.donut != donut ||
      old.showLabels != showLabels;
}

/// The charts `LineChart` and `PieChart` component implementations.
abstract final class ChartsComponents {
  /// The charts catalog API for protocol v1.0.
  static final CatalogApi api = _chartsApiV1;

  /// The charts `LineChart` component.
  static final ComponentImplementation lineChart = _implement(
    'LineChart',
    buildLineChart,
  );

  /// The charts `PieChart` component.
  static final ComponentImplementation pieChart = _implement(
    'PieChart',
    buildPieChart,
  );

  /// Every charts component.
  static List<ComponentImplementation> get all => <ComponentImplementation>[
    lineChart,
    pieChart,
  ];

  static ComponentImplementation _implement(
    String name,
    ComponentWidgetBuilder builder,
  ) {
    final ComponentApi definition = api.components[name]!;
    return ComponentImplementation(
      name: name,
      schema: definition.schema,
      allowedParents: definition.allowedParents,
      allowedChildren: definition.allowedChildren,
      builder: builder,
    );
  }
}

/// The v1.0 charts catalog with Flutter implementations of `LineChart` and
/// `PieChart`, under the charts catalog id.
///
/// Register it alongside the basic catalog:
///
/// ```dart
/// final surface = A2uiSurface(
///   catalogs: [basicCatalog(), chartsCatalog()],
///   ...
/// );
/// ```
CatalogImplementation chartsCatalog() => CatalogImplementation(
  id: chartsCatalogV1Id,
  components: ChartsComponents.all,
  functions: const <FunctionImplementation>[],
  schemaId: _chartsApiV1.schemaId,
  title: _chartsApiV1.title,
  description: _chartsApiV1.description,
  protocolVersion: _chartsApiV1.protocolVersion,
  instructions: _chartsApiV1.instructions,
  definitions: _chartsApiV1.definitions,
);
