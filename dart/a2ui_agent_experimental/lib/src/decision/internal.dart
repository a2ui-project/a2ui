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

import 'dart:convert';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';

import 'models.dart';

final RegExp _rfc6901PointerRe = RegExp(r'^(/([^~/\r\n]|~[01])*)*$');
final RegExp _controlCharRe = RegExp(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]');
final RegExp _arrayIndexRe = RegExp(r'^(?:0|[1-9][0-9]*)$');

/// Validates that [ptr] is a non-empty RFC 6901 JSON Pointer starting with `/`.
String validateRfc6901Pointer(Object? ptr, {required String label}) {
  if (ptr is! String ||
      !ptr.startsWith('/') ||
      !_rfc6901PointerRe.hasMatch(ptr)) {
    throw A2uiValidationError(
      "$label must be a valid RFC 6901 JSON Pointer starting with '/', "
      'got $ptr.',
    );
  }
  return ptr;
}

/// Validates that [value] is a finite double in `[0.0, 1.0]`.
double validateUnitInterval(double value, {required String name}) {
  if (!value.isFinite || value < 0.0 || value > 1.0) {
    throw ArgumentError(
      '$name must be a finite number in [0.0, 1.0], got $value.',
    );
  }
  return value;
}

/// Escapes ASCII/C1 control characters and Unicode line separators.
String escapeControlChars(String text) => text.replaceAllMapped(
  _controlCharRe,
  (Match m) =>
      '\\u${m.group(0)!.codeUnitAt(0).toRadixString(16).padLeft(4, '0')}',
);

/// Quotes [value] as a single-line JSON string with control chars escaped.
String quotePromptValue(Object? value) =>
    escapeControlChars(jsonEncode(value.toString()));

/// Merges [data] over [defaults], recursing into nested maps.
Map<String, Object?> mergeOverDefaults(
  Map<String, Object?> defaults,
  Map<String, Object?> data,
) {
  final merged = <String, Object?>{...defaults};
  for (final MapEntry<String, Object?> entry in data.entries) {
    final Object? existing = merged[entry.key];
    final Object? value = entry.value;
    if (existing is Map && value is Map) {
      merged[entry.key] = mergeOverDefaults(
        existing.cast<String, Object?>(),
        value.cast<String, Object?>(),
      );
    } else {
      merged[entry.key] = value;
    }
  }
  return merged;
}

/// Formats [duration] as fractional seconds, such as `2.5s`.
String formatSeconds(Duration duration) =>
    '${duration.inMicroseconds / Duration.microsecondsPerSecond}s';

/// Validates that [timeout] is `null` or strictly positive.
///
/// Throws [A2uiValidationError] otherwise.
Duration? validateTimeout(Duration? timeout, {String name = 'timeout'}) {
  if (timeout != null && timeout <= Duration.zero) {
    throw A2uiValidationError(
      '$name must be a positive Duration, got $timeout.',
    );
  }
  return timeout;
}

/// Tracks what is left of one timeout budget across several awaited calls.
final class TimeoutBudget {
  /// Starts measuring against [total]; a `null` [total] is unbounded.
  TimeoutBudget(this.total)
    : _stopwatch = total == null ? null : (Stopwatch()..start());

  /// The whole budget, or `null` when unbounded.
  final Duration? total;
  final Stopwatch? _stopwatch;

  /// The unspent budget, or `null` when unbounded. May be zero or negative
  /// once the budget is spent.
  Duration? get remaining =>
      total == null ? null : total! - _stopwatch!.elapsed;

  /// Whether a bounded budget is fully spent.
  bool get isExhausted {
    final Duration? left = remaining;
    return left != null && left <= Duration.zero;
  }
}

/// Splits [questions] into batches of at most [maxPairs] question-candidate
/// pairs. A question with more candidates than [maxPairs] gets its own batch.
List<List<DecisionQuestion>> chunkByPairs(
  List<DecisionQuestion> questions,
  int maxPairs,
) {
  final chunks = <List<DecisionQuestion>>[];
  var current = <DecisionQuestion>[];
  var pairs = 0;
  for (final question in questions) {
    final int count = question.candidates().length;
    if (current.isNotEmpty && pairs + count > maxPairs) {
      chunks.add(current);
      current = <DecisionQuestion>[];
      pairs = 0;
    }
    current.add(question);
    pairs += count;
  }
  if (current.isNotEmpty) chunks.add(current);
  return chunks;
}

/// Checks that every operation in [messages] targets [surfaceId].
///
/// Throws [A2uiValidationError] naming [templateId] when a rendered message
/// targets another surface.
void checkRenderedSurfaceIds(
  String templateId,
  List<AgentToRendererMessage> messages,
  String surfaceId,
) {
  for (final msg in messages) {
    for (final Map<String, Object?> op in _surfaceOperations(msg.toJson())) {
      final Object? target = op['surfaceId'];
      if (target != surfaceId) {
        throw A2uiValidationError(
          "Surface template '$templateId' rendered a message for surface "
          "'$target' instead of '$surfaceId'.",
        );
      }
    }
  }
}

/// Ensures every catalog in [catalogs] targets A2UI v1.0.
void requireV1Catalogs(Iterable<CatalogApi> catalogs, {required String owner}) {
  for (final catalog in catalogs) {
    final A2uiProtocolVersion version =
        catalog.protocolVersion ?? A2uiProtocolVersion.v0_9;
    if (version != A2uiProtocolVersion.v1_0) {
      throw A2uiCatalogError(
        "$owner requires A2UI v1.0 catalogs, got '${catalog.id}' "
        '(${version.jsonValue}).',
        catalogId: catalog.id,
      );
    }
  }
}

/// Resolves an RFC 6901 JSON Pointer against [data], returning
/// `(found, value)`.
(bool, Object?) resolveJsonPointer(Object? data, String pointer) {
  if (pointer.isEmpty || pointer == '/') return (true, data);
  if (!pointer.startsWith('/')) return (false, null);
  var current = data;
  for (final String rawSeg in pointer.substring(1).split('/')) {
    final String seg = rawSeg.replaceAll('~1', '/').replaceAll('~0', '~');
    if (current is Map && current.containsKey(seg)) {
      current = current[seg];
    } else if (current is List && _arrayIndexRe.hasMatch(seg)) {
      final int index = int.parse(seg);
      if (index < current.length) {
        current = current[index];
      } else {
        return (false, null);
      }
    } else {
      return (false, null);
    }
  }
  return (true, current);
}

List<Map<String, Object?>> _surfaceOperations(Map<String, Object?> message) => [
  for (final Object? value in message.values)
    if (value is Map<String, Object?> && value.containsKey('surfaceId')) value,
];

Set<String> _declaredSurfaceIds(List<Map<String, Object?>> messages) => {
  for (final Map<String, Object?> msg in messages)
    for (final Map<String, Object?> op in _surfaceOperations(msg))
      if (op['surfaceId'] case final String sid) sid,
};

void _rewriteSurfaceIds(List<Map<String, Object?>> messages, String surfaceId) {
  for (final msg in messages) {
    for (final Map<String, Object?> op in _surfaceOperations(msg)) {
      op['surfaceId'] = surfaceId;
    }
  }
}

/// Compiles [dsl] into JSON message maps, enforcing a single surface targeting
/// [surfaceId].
List<Map<String, Object?>> compileSingleSurfaceExpress(
  ExpressCompiler compiler,
  String dsl, {
  required String surfaceId,
  required String templateId,
  String label = 'Express surface template',
}) {
  final List<Map<String, Object?>> messages = [
    for (final AgentToRendererMessage msg in compiler.compile(
      dsl,
      surfaceId: surfaceId,
    ))
      _deepCopyMap(msg.toJson()),
  ];
  final Set<String> declared = _declaredSurfaceIds(messages);
  if (declared.length > 1) {
    final List<String> sorted = declared.toList()..sort();
    throw A2uiCatalogError(
      "$label '$templateId' must define one surface, but defines $sorted.",
    );
  }
  final int createCount = messages
      .where((Map<String, Object?> m) => m['createSurface'] is Map)
      .length;
  final int deleteCount = messages
      .where((Map<String, Object?> m) => m['deleteSurface'] is Map)
      .length;
  if (createCount != 1 || deleteCount != 0) {
    throw A2uiCatalogError(
      "$label '$templateId' must emit exactly one createSurface and no "
      'deleteSurface operations (got createSurface=$createCount, '
      'deleteSurface=$deleteCount).',
    );
  }
  _rewriteSurfaceIds(messages, surfaceId);
  return messages;
}

/// Compiles [dsl] for [surfaceId] and appends an `updateDataModel` merged over
/// defaults.
List<AgentToRendererMessage> renderSingleSurfaceExpress(
  ExpressCompiler compiler,
  String dsl, {
  required String surfaceId,
  required Map<String, Object?> dataModel,
  required String templateId,
  String label = 'Express surface template',
}) {
  final List<Map<String, Object?>> messages = compileSingleSurfaceExpress(
    compiler,
    dsl,
    surfaceId: surfaceId,
    templateId: templateId,
    label: label,
  );
  Map<String, Object?> defaults = const {};
  for (final msg in messages) {
    final Object? create = msg['createSurface'];
    if (create is Map && create['dataModel'] is Map) {
      defaults = (create['dataModel']! as Map).cast<String, Object?>();
    }
  }
  messages.add({
    'version': '1.0',
    'updateDataModel': {
      'surfaceId': surfaceId,
      'path': '/',
      'value': mergeOverDefaults(defaults, dataModel),
    },
  });
  return [
    for (final Map<String, Object?> msg in messages)
      AgentToRendererMessage.fromJson(msg),
  ];
}

Map<String, Object?> _deepCopyMap(Map<Object?, Object?> input) => {
  for (final MapEntry<Object?, Object?> entry in input.entries)
    entry.key.toString(): deepCopyJson(entry.value),
};

/// Deep-copies JSON-compatible maps and lists.
Object? deepCopyJson(Object? value) {
  if (value is Map) return _deepCopyMap(value);
  if (value is List) {
    return [for (final Object? item in value) deepCopyJson(item)];
  }
  return value;
}
