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

import 'dart:async';
import 'dart:math' as math;

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import '../binder/binder.dart';
import '../internal.dart';
import '../models.dart';
import '../payload_inspector.dart';
import '../runtime.dart';

/// Default gate threshold for `gate:has_structured_content`.
@experimental
const double defaultGateThreshold = 0.5;

/// Default minimum confidence for prose template selection.
@experimental
const double defaultMinTemplateConfidence = 0.65;

const String _fieldExtractionTimeoutCode = 'FIELD_EXTRACTION_TIMEOUT';

final RegExp _flatPointerRe = RegExp(r'^/[^/]+$');
final RegExp _numberTokenRe = RegExp(
  r'(?<![\w.,-])(?:-(?=\d|\.\d))?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)'
  r'(?!\w|\.\d|,\d|-\d|:\d)',
);
final RegExp _clauseSplitRe = RegExp(r'[,;.!]');
final RegExp _wordTokenRe = RegExp(r"[A-Za-z]+(?:['\u2019]t)?|\d+");
final RegExp _isoDateRe = RegExp(
  r'(?<!\w)(\d{4}-\d{2}-\d{2})(?:(?=[Tt]\d{2}:\d{2})|(?!\w))',
);
final RegExp _slashDateRe = RegExp(r'(?<!\w)(\d{1,2})/(\d{1,2})/(\d{4})(?!\w)');
final RegExp _namedDateRe = RegExp(
  r'\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b'
  r'|\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(\d{4})\b',
);
final RegExp _timeTokenRe = RegExp(
  r'(?:(?<![\w+-])|(?<=\d{4}-\d{2}-\d{2}[Tt]))'
  r'(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?'
  r'(?:(?=[Zz](?!\w)|[+-]\d{2}:?\d{2})|(?!\w))',
);
final RegExp _boolTrueRe = RegExp(
  r'\b(?:yes|true|enabled|active|confirmed|approved|available|paid|'
  r'completed|verified)\b',
  caseSensitive: false,
);
final RegExp _boolExplicitFalseRe = RegExp(
  r'\b(?:false|disabled|inactive|denied|rejected|unavailable|unpaid|'
  r'canceled|cancelled|unconfirmed|unverified|failed)\b',
  caseSensitive: false,
);
final RegExp _boolFalseRe = RegExp(
  r'\b(?:no|false|disabled|inactive|denied|rejected|unavailable|unpaid|'
  r'canceled|cancelled|unconfirmed|unverified|failed|not|none|never|cannot|'
  r'neither|nor|nothing|(?:isn|aren|wasn|weren|didn|doesn|don|can|won|hasn|'
  r"haven|hadn|shouldn|wouldn|couldn)['\u2019]t)\b",
  caseSensitive: false,
);
final RegExp _boolStandaloneNoRe = RegExp(
  r'(?:^|[:?]\s*)\b(?:no|none|never)\b(?:\s*[.!?]?\s*$)',
  caseSensitive: false,
);
final RegExp _strictIsoDateRe = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$');
final RegExp _strictIsoDateTimeRe = RegExp(
  r'^(\d{4})-(\d{2})-(\d{2})'
  r'(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?'
  r'(?:[Zz]|([+-])(\d{2}):?(\d{2}))?)?$',
);
final RegExp _durationJoinerRe = RegExp(
  r'^(?:\s*,\s*|\s+and\s+|\s+)$',
  caseSensitive: false,
);
final RegExp _distanceCueRe = RegExp(
  r'\b(?:walk|walked|walking|drive|drove|driving|run|ran|running|distance|'
  r'north|south|east|west|away|tall|high|wide|long|deep|elevation|altitude|'
  r'meters?|metres?)\b',
  caseSensitive: false,
);
final RegExp _isoDurationRe = RegExp(
  r'^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?'
  r'(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$',
  caseSensitive: false,
);
final RegExp _spanDurationRe = RegExp(
  r'(?<!\w)(\d+(?:\.\d+)?)(?:\s*(weeks?|wks?|days?|hours?|hrs?|minutes?|'
  r'mins?|seconds?|secs?)|([wdhms]))(?!\w)',
  caseSensitive: false,
);

const Map<String, double> _unitToSeconds = {
  'w': 604800.0,
  'wk': 604800.0,
  'wks': 604800.0,
  'week': 604800.0,
  'weeks': 604800.0,
  'd': 86400.0,
  'day': 86400.0,
  'days': 86400.0,
  'h': 3600.0,
  'hr': 3600.0,
  'hrs': 3600.0,
  'hour': 3600.0,
  'hours': 3600.0,
  'm': 60.0,
  'min': 60.0,
  'mins': 60.0,
  'minute': 60.0,
  'minutes': 60.0,
  's': 1.0,
  'sec': 1.0,
  'secs': 1.0,
  'second': 1.0,
  'seconds': 1.0,
};

const Set<String> _negationWords = {
  'not',
  'never',
  'neither',
  'nor',
  'nothing',
  'without',
  'cannot',
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "didn't",
  "doesn't",
  "don't",
  "can't",
  "won't",
  "hasn't",
  "haven't",
  "hadn't",
  "shouldn't",
  "wouldn't",
  "couldn't",
};

const Map<String, int> _monthNames = {
  'jan': 1,
  'january': 1,
  'feb': 2,
  'february': 2,
  'mar': 3,
  'march': 3,
  'apr': 4,
  'april': 4,
  'may': 5,
  'jun': 6,
  'june': 6,
  'jul': 7,
  'july': 7,
  'aug': 8,
  'august': 8,
  'sep': 9,
  'sept': 9,
  'september': 9,
  'oct': 10,
  'october': 10,
  'nov': 11,
  'november': 11,
  'dec': 12,
  'december': 12,
};

/// Flat field types supported by [FieldExtractor] and [ProseSurfaceUpgrader].
@experimental
enum FieldType {
  text('text'),
  number('number'),
  date('date'),
  time('time'),
  datetime('datetime'),
  duration('duration'),
  boolean('boolean'),
  listText('list_text'),
  listDate('list_date');

  const FieldType(this.wireValue);

  final String wireValue;

  static FieldType fromWireValue(String value) {
    for (final FieldType type in values) {
      if (type.wireValue == value) return type;
    }
    throw ArgumentError('Unknown FieldType: $value.');
  }
}

/// Typed flat field extracted from prose into a template's data model.
@experimental
@immutable
final class TypedFieldSpec {
  TypedFieldSpec({
    required this.path,
    required this.fieldType,
    required this.description,
    this.required = true,
  }) {
    if (!_flatPointerRe.hasMatch(path)) {
      throw ArgumentError(
        'TypedFieldSpec.path must be a single-segment JSON Pointer '
        "(e.g. '/field'), got '$path'.",
      );
    }
    if (description.trim().isEmpty) {
      throw ArgumentError(
        "TypedFieldSpec '$path' requires a non-empty description.",
      );
    }
  }

  final String path;
  final FieldType fieldType;
  final String description;
  final bool required;

  /// RFC 6901 unescaped top-level data model key.
  String get key =>
      path.substring(1).replaceAll('~1', '/').replaceAll('~0', '~');
}

/// Pairs a [SurfaceTemplate] with its flat typed extraction schema.
///
/// Wrap an [ExpressSurfaceSpec] in an [ExpressSurfaceTemplate] to use it
/// here.
@experimental
@immutable
final class ProseTemplateSpec {
  ProseTemplateSpec({
    required this.id,
    required this.description,
    required this.surface,
    required List<TypedFieldSpec> fields,
  }) : fields = List<TypedFieldSpec>.unmodifiable(fields) {
    if (id.trim().isEmpty) {
      throw ArgumentError('ProseTemplateSpec.id must be non-empty.');
    }
    if (id.trim() == 'none') {
      throw ArgumentError(
        "ProseTemplateSpec.id cannot be 'none' (reserved for abstention).",
      );
    }
    if (this.fields.isEmpty) {
      throw ArgumentError(
        "ProseTemplateSpec '$id' must declare at least one TypedFieldSpec.",
      );
    }
    final seen = <String>{};
    for (final TypedFieldSpec f in this.fields) {
      if (!seen.add(f.path)) {
        throw ArgumentError(
          "Duplicate field path '${f.path}' in ProseTemplateSpec '$id'.",
        );
      }
    }
  }

  final String id;
  final String description;
  final SurfaceTemplate surface;
  final List<TypedFieldSpec> fields;
}

/// One extracted field value with optional confidence and grounding metadata.
@experimental
@immutable
final class ExtractedField {
  const ExtractedField({
    required this.path,
    this.value,
    this.found = true,
    this.confidence = 1.0,
    this.pNull = 0.0,
    this.truncated = false,
    this.needsReview = false,
    this.sourceSpan,
  });

  final String path;
  final Object? value;
  final bool found;
  final double confidence;
  final double pNull;
  final bool truncated;
  final bool needsReview;
  final String? sourceSpan;
}

/// Output of a [FieldExtractor.extract] call.
@experimental
@immutable
final class ExtractionResult {
  ExtractionResult({
    Map<String, ExtractedField> fields = const {},
    this.latencyMs = 0.0,
    this.modelId = '',
  }) : fields = Map<String, ExtractedField>.unmodifiable(fields);

  final Map<String, ExtractedField> fields;
  final double latencyMs;
  final String modelId;
}

/// Guardrail thresholds preventing ungrounded or uncertain values from
/// rendering.
@experimental
@immutable
final class ExtractionThresholds {
  ExtractionThresholds({
    this.minFieldConfidence = 0.7,
    this.maxPNull = 0.5,
    this.rejectTruncated = true,
    this.rejectNeedsReview = true,
    this.requireGroundedSpan = true,
  }) {
    validateUnitInterval(minFieldConfidence, name: 'minFieldConfidence');
    validateUnitInterval(maxPNull, name: 'maxPNull');
  }

  final double minFieldConfidence;
  final double maxPNull;
  final bool rejectTruncated;
  final bool rejectNeedsReview;
  final bool requireGroundedSpan;
}

/// Raised when a [FieldExtractor] fails or returns malformed output.
///
/// [code] is `FIELD_EXTRACTION_TIMEOUT` when the extractor ran out of time.
@experimental
class FieldExtractionError extends A2uiError {
  FieldExtractionError(super.message, {super.code = 'FIELD_EXTRACTION_ERROR'});
}

/// What [ProseSurfaceUpgrader] does when its [FieldExtractor] fails.
@experimental
enum ExtractorErrorPolicy {
  /// Returns an abstaining [ProseUpgradeResult].
  abstain('abstain'),

  /// Throws the [FieldExtractionError].
  raise('raise');

  const ExtractorErrorPolicy(this.wireValue);

  final String wireValue;
}

/// Outcome of upgrading a plain prose response into a companion A2UI surface.
@experimental
@immutable
final class ProseUpgradeResult {
  ProseUpgradeResult({
    List<AgentToRendererMessage> messages = const [],
    this.templateId,
    Map<String, Object?> extractedData = const {},
    this.abstained = false,
    this.reason = '',
    this.gateProbability = 0.0,
    this.templateConfidence = 0.0,
    this.decisionCalls = 0,
    this.extractionLatencyMs = 0.0,
  }) : messages = List<AgentToRendererMessage>.unmodifiable(messages),
       extractedData = Map<String, Object?>.unmodifiable(extractedData);

  final List<AgentToRendererMessage> messages;
  final String? templateId;
  final Map<String, Object?> extractedData;
  final bool abstained;
  final String reason;
  final double gateProbability;
  final double templateConfidence;
  final int decisionCalls;
  final double extractionLatencyMs;
}

/// Provider-agnostic async JSON caller used by [StructuredOutputExtractor].
@experimental
typedef StructuredJsonCaller = Future<Map<String, Object?>> Function(
  String prompt,
  Map<String, Object?> responseSchema,
  Duration? timeout,
);

/// Interface for lifting flat typed field values out of plain prose.
@experimental
abstract interface class FieldExtractor {
  String get modelId;

  Future<ExtractionResult> extract(
    String text,
    List<TypedFieldSpec> fields, {
    Duration? timeout,
  });
}

/// Builds a JSON Schema object describing per-field extraction outputs.
@experimental
Map<String, Object?> buildExtractionJsonSchema(List<TypedFieldSpec> fields) {
  final props = <String, Object?>{};
  for (final spec in fields) {
    final Map<String, Object?> valSchema = switch (spec.fieldType) {
      FieldType.number => const {
        'type': ['number', 'null'],
      },
      FieldType.boolean => const {
        'type': ['boolean', 'null'],
      },
      FieldType.listText || FieldType.listDate => const {
        'type': ['array', 'null'],
        'items': {'type': 'string'},
      },
      _ => const {
        'type': ['string', 'null'],
      },
    };
    props[spec.key] = {
      'type': 'object',
      'properties': {
        'found': {'type': 'boolean'},
        'value': valSchema,
        'source_span': {
          'type': ['string', 'null'],
        },
        'confidence': {'type': 'number'},
        'p_null': {'type': 'number'},
      },
      'required': ['found', 'value', 'source_span', 'confidence', 'p_null'],
      'additionalProperties': false,
    };
  }
  return {
    'type': 'object',
    'properties': {
      'fields': {
        'type': 'object',
        'properties': props,
        'required': props.keys.toList(),
        'additionalProperties': false,
      },
    },
    'required': ['fields'],
    'additionalProperties': false,
  };
}

/// Formats a grounded extraction prompt for structured-JSON LLM callers.
@experimental
String buildExtractionPrompt(String text, List<TypedFieldSpec> fields) {
  final lines = <String>[
    'Extract ONLY values explicitly stated in the text below.',
    'Never guess or infer missing values.',
    'If a field is not explicitly stated, set found=false, value=null, '
        'source_span=null, p_null=1.0, confidence=0.0.',
    'When found=true, copy the exact verbatim substring from the text into '
        'source_span.',
    'Format date values as ISO-8601 YYYY-MM-DD, time values as HH:MM[:SS], '
        'and datetime values as ISO-8601.',
    '',
    'Fields:',
    for (final TypedFieldSpec spec in fields)
      '- ${spec.key} (${spec.fieldType.wireValue}, '
          '${spec.required ? 'required' : 'optional'}): ${spec.description}',
    '',
    'Text:',
    text,
  ];
  return lines.join('\n');
}

/// Offline mock [FieldExtractor] returning scripted or default field values.
@experimental
class DeterministicMockExtractor implements FieldExtractor {
  DeterministicMockExtractor([
    Map<String, Object?>? scriptedFields,
    this.modelId = 'mock-extractor',
  ]) : _scripted = {...?scriptedFields};

  final Map<String, Object?> _scripted;

  /// Number of [extract] calls made so far.
  int get calls => _calls;
  var _calls = 0;

  @override
  final String modelId;

  @override
  Future<ExtractionResult> extract(
    String text,
    List<TypedFieldSpec> fields, {
    Duration? timeout,
  }) async {
    _calls++;
    final out = <String, ExtractedField>{};
    for (final spec in fields) {
      final Object? raw = _scripted[spec.path] ?? _scripted[spec.key];
      if (raw is ExtractedField) {
        out[spec.path] = raw;
      } else if (raw != null) {
        out[spec.path] = ExtractedField(
          path: spec.path,
          value: raw,
          found: true,
          confidence: 0.95,
          pNull: 0.02,
          sourceSpan: raw.toString(),
        );
      } else {
        out[spec.path] = ExtractedField(
          path: spec.path,
          found: false,
          confidence: 0.0,
          pNull: 1.0,
        );
      }
    }
    return ExtractionResult(fields: out, latencyMs: 0.5, modelId: modelId);
  }
}

/// Provider-agnostic [FieldExtractor] backed by an async JSON caller.
@experimental
class StructuredOutputExtractor implements FieldExtractor {
  StructuredOutputExtractor(
    this._jsonCaller, {
    this.modelId = 'structured-output',
  });

  final StructuredJsonCaller _jsonCaller;

  @override
  final String modelId;

  @override
  Future<ExtractionResult> extract(
    String text,
    List<TypedFieldSpec> fields, {
    Duration? timeout,
  }) async {
    validateTimeout(timeout);
    final Map<String, Object?> schema = buildExtractionJsonSchema(fields);
    final String prompt = buildExtractionPrompt(text, fields);
    final sw = Stopwatch()..start();
    final Map<String, Object?> raw;
    try {
      final Future<Map<String, Object?>> future = _jsonCaller(
        prompt,
        schema,
        timeout,
      );
      raw = timeout != null ? await future.timeout(timeout) : await future;
    } on TimeoutException {
      throw FieldExtractionError(
        "StructuredOutputExtractor '$modelId' timed out after "
        '${formatSeconds(timeout!)}.',
        code: _fieldExtractionTimeoutCode,
      );
    } on FieldExtractionError {
      rethrow;
    } catch (e) {
      throw FieldExtractionError(
        "StructuredOutputExtractor '$modelId' failed: $e",
      );
    }
    sw.stop();
    final Object? rawFieldsObj = raw.containsKey('fields')
        ? raw['fields']
        : raw;
    if (rawFieldsObj is! Map) {
      throw FieldExtractionError(
        "StructuredOutputExtractor response 'fields' must be a JSON object.",
      );
    }
    final Map<String, Object?> rawFields = rawFieldsObj.cast<String, Object?>();
    return ExtractionResult(
      fields: {
        for (final TypedFieldSpec spec in fields)
          spec.path: _parseExtractedField(spec, rawFields[spec.key]),
      },
      latencyMs: sw.elapsedMicroseconds / 1000.0,
      modelId: modelId,
    );
  }
}

double _coerceScore(Object? raw, {required double fallback}) {
  if (raw is num) {
    final double val = raw.toDouble();
    if (val.isFinite && val >= 0.0 && val <= 1.0) return val;
  }
  return fallback;
}

ExtractedField _parseExtractedField(TypedFieldSpec spec, Object? entry) {
  if (entry is! Map) {
    return ExtractedField(
      path: spec.path,
      found: false,
      confidence: 0.0,
      pNull: 1.0,
    );
  }
  final Object? found = entry['found'];
  if (found is! bool) {
    return ExtractedField(
      path: spec.path,
      found: false,
      confidence: 0.0,
      pNull: 1.0,
    );
  }
  final Object? spanRaw = entry['source_span'];
  return ExtractedField(
    path: spec.path,
    value: entry['value'],
    found: found,
    confidence: _coerceScore(entry['confidence'], fallback: 0.0),
    pNull: _coerceScore(entry['p_null'], fallback: 1.0),
    truncated: entry['truncated'] == true,
    needsReview: entry['needs_review'] == true,
    sourceSpan: spanRaw is String ? spanRaw : null,
  );
}

String _normalizeText(String text) =>
    text.trim().replaceAll(RegExp(r'\s+'), ' ');

RegExpMatch? _tokenBoundarySearch(
  String haystack,
  String needle, {
  bool ignoreCase = false,
}) {
  if (needle.isEmpty) return null;
  final bool wordStart = RegExp(r'^\w').hasMatch(needle);
  final bool wordEnd = RegExp(r'\w$').hasMatch(needle);
  final prefix = wordStart ? r'(?<![\w-])' : '';
  final suffix = wordEnd ? r'(?![\w-])' : '';
  return RegExp(
    '$prefix${RegExp.escape(needle)}$suffix',
    caseSensitive: !ignoreCase,
  ).firstMatch(haystack);
}

bool _hasPrecedingNegation(
  String prefix, {
  String matchedText = '',
  int window = 3,
}) {
  final String clause = prefix.split(_clauseSplitRe).last;
  final List<String> allTokens = [
    for (final RegExpMatch m in _wordTokenRe.allMatches(clause))
      m.group(0)!.replaceAll('\u2019', "'").toLowerCase(),
  ];
  final List<String> tokens = allTokens.length > window
      ? allTokens.sublist(allTokens.length - window)
      : allTokens;
  if (tokens.isEmpty) return false;
  if (tokens.any(_negationWords.contains)) return true;
  for (var i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] == 'no' && tokens[i + 1] == 'longer') return true;
  }
  if (tokens.last == 'no') {
    final String stripped = matchedText.trimLeft();
    if (stripped.isNotEmpty &&
        (stripped.startsWith('#') || RegExp(r'\d').hasMatch(stripped))) {
      return false;
    }
    return true;
  }
  return false;
}

bool _textGroundedWithoutNegation(
  String normProse,
  String normSpan,
  String normVal,
) {
  if (normVal.isEmpty) return false;
  final RegExpMatch? spanMatch = _tokenBoundarySearch(normSpan, normVal);
  if (spanMatch == null) return false;
  if (_hasPrecedingNegation(
    normSpan.substring(0, spanMatch.start),
    matchedText: normVal,
    window: 1,
  )) {
    return false;
  }
  final RegExpMatch? proseMatch = _tokenBoundarySearch(normProse, normSpan);
  if (proseMatch == null) return false;
  if (_hasPrecedingNegation(
    normProse.substring(0, proseMatch.start + spanMatch.start),
    matchedText: normVal,
    window: 1,
  )) {
    return false;
  }
  return true;
}

(int, int, int)? _validatedDate(int year, int month, int day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  final dt = DateTime.utc(year, month, day);
  if (dt.year != year || dt.month != month || dt.day != day) return null;
  return (year, month, day);
}

(int, int, int)? _parseStrictIsoDate(String raw) {
  final RegExpMatch? m = _strictIsoDateRe.firstMatch(raw);
  if (m == null) return null;
  return _validatedDate(
    int.parse(m.group(1)!),
    int.parse(m.group(2)!),
    int.parse(m.group(3)!),
  );
}

(int, int, int, int, int, int)? _parseStrictIsoDateTime(String raw) {
  final RegExpMatch? m = _strictIsoDateTimeRe.firstMatch(raw);
  if (m == null) return null;
  final (int, int, int)? d = _validatedDate(
    int.parse(m.group(1)!),
    int.parse(m.group(2)!),
    int.parse(m.group(3)!),
  );
  if (d == null) return null;
  final int hour = m.group(4) != null ? int.parse(m.group(4)!) : 0;
  final int minute = m.group(5) != null ? int.parse(m.group(5)!) : 0;
  final int second = m.group(6) != null ? int.parse(m.group(6)!) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (m.group(8) != null) {
    final int tzHour = int.parse(m.group(8)!);
    final int tzMinute = int.parse(m.group(9)!);
    if (tzHour > 23 || tzMinute > 59) return null;
  }
  return (d.$1, d.$2, d.$3, hour, minute, second);
}

void _addSlashDates(String span, Set<(int, int, int)> found) {
  for (final RegExpMatch m in _slashDateRe.allMatches(span)) {
    final int first = int.parse(m.group(1)!);
    final int second = int.parse(m.group(2)!);
    final int y = int.parse(m.group(3)!);
    final (int month, int day) = first > 12 ? (second, first) : (first, second);
    final (int, int, int)? valid = _validatedDate(y, month, day);
    if (valid != null) found.add(valid);
  }
}

void _addNamedDates(String span, Set<(int, int, int)> found) {
  for (final RegExpMatch m in _namedDateRe.allMatches(span)) {
    final monthFirst = m.group(1) != null;
    final String monthName = (monthFirst ? m.group(1) : m.group(5))!;
    final int? mon = _monthNames[monthName.toLowerCase()];
    final int day = int.parse((monthFirst ? m.group(2) : m.group(4))!);
    final int year = int.parse((monthFirst ? m.group(3) : m.group(6))!);
    if (mon != null) {
      final (int, int, int)? valid = _validatedDate(year, mon, day);
      if (valid != null) found.add(valid);
    }
  }
}

Set<(int, int, int)> _extractDatesFromSpan(String span) {
  final found = <(int, int, int)>{};
  for (final RegExpMatch m in _isoDateRe.allMatches(span)) {
    final (int, int, int)? valid = _parseStrictIsoDate(m.group(1)!);
    if (valid != null) found.add(valid);
  }
  _addSlashDates(span, found);
  _addNamedDates(span, found);
  return found;
}

bool _dateMatchesSpan(String value, String normSpan) {
  final String valNorm = _normalizeText(value);
  final (int, int, int)? target = _parseStrictIsoDate(valNorm);
  if (target == null) return false;
  if (_tokenBoundarySearch(normSpan, valNorm, ignoreCase: true) != null) {
    return true;
  }
  return _extractDatesFromSpan(normSpan).contains(target);
}

int? _to24Hour(int hour, String ampm) {
  if (ampm.isEmpty) return hour <= 23 ? hour : null;
  if (hour < 1 || hour > 12) return null;
  if (ampm == 'pm') return hour == 12 ? 12 : hour + 12;
  return hour == 12 ? 0 : hour;
}

(int, int, int?)? _parseTimeMatch(RegExpMatch match) {
  final int? h = _to24Hour(
    int.parse(match.group(1)!),
    (match.group(4) ?? '').toLowerCase(),
  );
  final int m = int.parse(match.group(2)!);
  final int? s = match.group(3) != null ? int.parse(match.group(3)!) : null;
  if (h == null || m > 59 || (s != null && s > 59)) return null;
  return (h, m, s);
}

/// Parses [valNorm] as a time only when the whole string is one time token.
(int, int, int?)? _parseWholeTime(String valNorm) {
  final RegExpMatch? match = _timeTokenRe.firstMatch(valNorm);
  if (match == null || match.start != 0 || match.end != valNorm.length) {
    return null;
  }
  return _parseTimeMatch(match);
}

/// Whether optional seconds agree, treating a missing side as `:00`.
bool _secondsCompatible(int? target, int? actual) {
  if (target != null && actual != null) return target == actual;
  return (target ?? actual ?? 0) == 0;
}

Iterable<RegExpMatch> _timeCandidates(
  String normSpan,
  String? normProse,
  (int, int)? spanBounds,
) {
  if (normProse == null || spanBounds == null) {
    return _timeTokenRe.allMatches(normSpan);
  }
  final (int start, int end) = spanBounds;
  return _timeTokenRe
      .allMatches(normProse)
      .where((RegExpMatch m) => m.start < end && m.end > start);
}

bool _timeMatchesSpan(
  String value,
  String normSpan, {
  String? normProse,
  (int, int)? spanBounds,
}) {
  final (int, int, int?)? target = _parseWholeTime(_normalizeText(value));
  if (target == null) return false;
  final (int targetH, int targetM, int? targetS) = target;
  return _timeCandidates(normSpan, normProse, spanBounds).any((
    RegExpMatch match,
  ) {
    final (int, int, int?)? parsed = _parseTimeMatch(match);
    return parsed != null &&
        parsed.$1 == targetH &&
        parsed.$2 == targetM &&
        _secondsCompatible(targetS, parsed.$3);
  });
}

bool _datetimeMatchesSpan(
  String value,
  String normSpan, {
  String? normProse,
  (int, int)? spanBounds,
}) {
  final (int, int, int, int, int, int)? parsed = _parseStrictIsoDateTime(
    _normalizeText(value),
  );
  if (parsed == null) return false;
  final (int year, int month, int day, int hour, int minute, int second) =
      parsed;
  if (!_extractDatesFromSpan(normSpan).contains((year, month, day))) {
    return false;
  }
  final bool hasContextTime;
  if (normProse != null && spanBounds != null) {
    final (int start, int end) = spanBounds;
    var clauseStart = 0;
    for (final RegExpMatch punct in _clauseSplitRe.allMatches(
      normProse.substring(0, start),
    )) {
      clauseStart = punct.end;
    }
    final RegExpMatch? nextPunct = _clauseSplitRe.firstMatch(
      normProse.substring(end),
    );
    final int clauseEnd = nextPunct != null
        ? end + nextPunct.start
        : normProse.length;
    final String clauseText = normProse.substring(clauseStart, clauseEnd);
    hasContextTime = _timeTokenRe.hasMatch(clauseText);
  } else {
    hasContextTime = _timeTokenRe.hasMatch(normSpan);
  }
  if (hasContextTime || hour != 0 || minute != 0 || second != 0) {
    final String hh = hour.toString().padLeft(2, '0');
    final String mm = minute.toString().padLeft(2, '0');
    final String ss = second.toString().padLeft(2, '0');
    return _timeMatchesSpan(
      '$hh:$mm:$ss',
      normSpan,
      normProse: normProse,
      spanBounds: spanBounds,
    );
  }
  return true;
}

/// Total seconds of an ISO-8601 duration match, or `null` when [iso] is
/// absent or names no component (bare `P` or `PT`).
double? _isoDurationSeconds(RegExpMatch? iso) {
  if (iso == null) return null;
  const unitSeconds = <double>[604800.0, 86400.0, 3600.0, 60.0, 1.0];
  var total = 0.0;
  var hasComponent = false;
  for (var i = 0; i < unitSeconds.length; i++) {
    final String? raw = iso.group(i + 1);
    if (raw == null) continue;
    hasComponent = true;
    total += double.parse(raw) * unitSeconds[i];
  }
  return hasComponent ? total : null;
}

/// Groups the duration tokens of [normSpan] into joined phrases such as
/// `2 hours 30 minutes`, skipping a bare `m` when the span reads as distance.
List<List<RegExpMatch>> _durationPhrases(String normSpan) {
  final bool hasDistanceCue = _distanceCueRe.hasMatch(normSpan);
  final groups = <List<RegExpMatch>>[];
  for (final RegExpMatch match in _spanDurationRe.allMatches(normSpan)) {
    if (hasDistanceCue && match.group(3)?.toLowerCase() == 'm') continue;
    final bool joins =
        groups.isNotEmpty &&
        _durationJoinerRe.hasMatch(
          normSpan.substring(groups.last.last.end, match.start),
        );
    if (joins) {
      groups.last.add(match);
    } else {
      groups.add([match]);
    }
  }
  return groups;
}

double _phraseSeconds(List<RegExpMatch> phrase) => phrase.fold(
  0.0,
  (double sum, RegExpMatch m) =>
      sum +
      double.parse(m.group(1)!) *
          (_unitToSeconds[(m.group(2) ?? m.group(3))!.toLowerCase()] ?? 0),
);

bool _durationMatchesSpan(String value, String normSpan) {
  final String valNorm = _normalizeText(value);
  final double? isoSeconds = _isoDurationSeconds(
    _isoDurationRe.firstMatch(valNorm),
  );
  final RegExpMatch? spanFull = _spanDurationRe.firstMatch(valNorm);
  final bool isSpanFull =
      spanFull != null && spanFull.start == 0 && spanFull.end == valNorm.length;
  if ((isoSeconds != null || isSpanFull) &&
      _tokenBoundarySearch(normSpan, valNorm, ignoreCase: true) != null) {
    return true;
  }
  if (isoSeconds == null) return false;
  return _durationPhrases(normSpan).any((List<RegExpMatch> phrase) {
    final double phraseSeconds = _phraseSeconds(phrase);
    final double tol = math.max(
      1e-6 * math.max(isoSeconds.abs(), phraseSeconds.abs()),
      1e-6,
    );
    return (isoSeconds - phraseSeconds).abs() <= tol;
  });
}

bool _numberGroundedInMatch(String normProse, RegExpMatch match, num value) {
  final double target = value.toDouble();
  for (final RegExpMatch m in _numberTokenRe.allMatches(normProse)) {
    if (m.start < match.start || m.end > match.end) continue;
    final double? parsed = double.tryParse(m.group(0)!.replaceAll(',', ''));
    if (parsed != null && (parsed - target).abs() <= 1e-6) return true;
  }
  return false;
}

bool _isGroundedInProse(
  String prose,
  String? span, {
  required FieldType fieldType,
  required Object? value,
}) {
  if (span == null || span.trim().isEmpty) return false;
  final String normSpan = _normalizeText(span);
  final String normProse = _normalizeText(prose);
  final RegExpMatch? proseMatch = _tokenBoundarySearch(normProse, normSpan);
  if (proseMatch == null) return false;
  final (int, int) spanBounds = (proseMatch.start, proseMatch.end);

  return switch ((fieldType, value)) {
    (FieldType.text, final String v) => _textGroundedWithoutNegation(
      normProse,
      normSpan,
      _normalizeText(v),
    ),
    (FieldType.listText, final List<Object?> items) =>
      items.isNotEmpty &&
          items.every(
            (Object? item) =>
                item is String &&
                _textGroundedWithoutNegation(
                  normProse,
                  normSpan,
                  _normalizeText(item),
                ),
          ),
    (FieldType.number, final num v) => _numberGroundedInMatch(
      normProse,
      proseMatch,
      v,
    ),
    (FieldType.boolean, final bool v) => _booleanGrounded(
      normProse,
      normSpan,
      proseMatch.start,
      v,
    ),
    (FieldType.date, final String v) => _dateMatchesSpan(v, normSpan),
    (FieldType.listDate, final List<Object?> items) =>
      items.isNotEmpty &&
          items.every(
            (Object? item) =>
                item is String && _dateMatchesSpan(item, normSpan),
          ),
    (FieldType.time, final String v) => _timeMatchesSpan(
      v,
      normSpan,
      normProse: normProse,
      spanBounds: spanBounds,
    ),
    (FieldType.datetime, final String v) => _datetimeMatchesSpan(
      v,
      normSpan,
      normProse: normProse,
      spanBounds: spanBounds,
    ),
    (FieldType.duration, final String v) => _durationMatchesSpan(v, normSpan),
    _ => false,
  };
}

bool _booleanGrounded(
  String normProse,
  String normSpan,
  int spanStart,
  bool value,
) => value
    ? _booleanTrueGrounded(normProse, normSpan, spanStart)
    : _booleanFalseGrounded(normProse, normSpan, spanStart);

/// Whether the token [m] of [normSpan] is negated within the span or within
/// the prose that precedes it (the span starts at [spanStart]).
bool _negatedInSpanOrProse(
  String normProse,
  String normSpan,
  int spanStart,
  RegExpMatch m,
) =>
    _hasPrecedingNegation(
      normSpan.substring(0, m.start),
      matchedText: m.group(0)!,
    ) ||
    _hasPrecedingNegation(
      normProse.substring(0, spanStart + m.start),
      matchedText: m.group(0)!,
    );

/// The bounds of the clause of [text] that contains [m].
(int, int) _clauseAround(String text, RegExpMatch m) {
  var clauseStart = 0;
  for (final RegExpMatch punct in _clauseSplitRe.allMatches(
    text.substring(0, m.start),
  )) {
    clauseStart = punct.end;
  }
  final RegExpMatch? nextPunct = _clauseSplitRe.firstMatch(
    text.substring(m.end),
  );
  return (
    clauseStart,
    nextPunct != null ? m.end + nextPunct.start : text.length,
  );
}

bool _booleanTrueGrounded(String normProse, String normSpan, int spanStart) {
  final RegExpMatch? m = _boolTrueRe.firstMatch(normSpan);
  if (m == null) return false;
  final (int clauseStart, int clauseEnd) = _clauseAround(normSpan, m);
  if (_boolFalseRe.hasMatch(normSpan.substring(clauseStart, clauseEnd))) {
    return false;
  }
  return !_negatedInSpanOrProse(normProse, normSpan, spanStart, m);
}

bool _booleanFalseGrounded(String normProse, String normSpan, int spanStart) {
  bool negated(RegExpMatch m) =>
      _negatedInSpanOrProse(normProse, normSpan, spanStart, m);
  return _boolExplicitFalseRe
          .allMatches(normSpan)
          .any((RegExpMatch m) => !negated(m)) ||
      _boolStandaloneNoRe.hasMatch(normSpan) ||
      _boolTrueRe.allMatches(normSpan).any(negated);
}

bool _matchesFieldType(FieldType fieldType, Object? value) {
  if (value == null) return false;
  return switch (fieldType) {
    FieldType.number => value is num && value.isFinite,
    FieldType.boolean => value is bool,
    FieldType.listText || FieldType.listDate =>
      value is List && value.every((Object? item) => item is String),
    _ => value is String && value.trim().isNotEmpty,
  };
}

String? _fieldFailureReason(
  TypedFieldSpec spec,
  ExtractedField? extracted,
  String prose,
  ExtractionThresholds thresholds,
) {
  if (extracted == null || !extracted.found || extracted.value == null) {
    return "missing field '${spec.path}'";
  }
  if (thresholds.rejectTruncated && extracted.truncated) {
    return "field '${spec.path}' was truncated";
  }
  if (thresholds.rejectNeedsReview && extracted.needsReview) {
    return "field '${spec.path}' flagged needs_review";
  }
  if (!extracted.pNull.isFinite || extracted.pNull >= thresholds.maxPNull) {
    return "field '${spec.path}' p_null ${extracted.pNull.toStringAsFixed(3)} "
        '>= ${thresholds.maxPNull.toStringAsFixed(3)}';
  }
  if (!extracted.confidence.isFinite ||
      extracted.confidence < thresholds.minFieldConfidence) {
    return "field '${spec.path}' confidence "
        '${extracted.confidence.toStringAsFixed(3)} < '
        '${thresholds.minFieldConfidence.toStringAsFixed(3)}';
  }
  if (!_matchesFieldType(spec.fieldType, extracted.value)) {
    return "field '${spec.path}' value type mismatch for "
        "'${spec.fieldType.wireValue}'";
  }
  if (thresholds.requireGroundedSpan &&
      !_isGroundedInProse(
        prose,
        extracted.sourceSpan,
        fieldType: spec.fieldType,
        value: extracted.value,
      )) {
    return "field '${spec.path}' source_span is not grounded in prose";
  }
  return null;
}

/// Upgrades plain LLM prose into a validated companion A2UI v1.0 surface.
@experimental
class ProseSurfaceUpgrader {
  ProseSurfaceUpgrader(
    this._decisionModel,
    this._extractor, {
    required List<CatalogApi> transportCatalogs,
    required List<ProseTemplateSpec> templates,
    double gateThreshold = defaultGateThreshold,
    double minTemplateConfidence = defaultMinTemplateConfidence,
    ExtractionThresholds? extractionThresholds,
    this._onExtractorError = ExtractorErrorPolicy.raise,
    SecretFilter? isSecret,
  }) : _transportCatalogs = List<CatalogApi>.unmodifiable(transportCatalogs),
       _gateThreshold = validateUnitInterval(
         gateThreshold,
         name: 'gateThreshold',
       ),
       _minTemplateConfidence = validateUnitInterval(
         minTemplateConfidence,
         name: 'minTemplateConfidence',
       ),
       _thresholds = extractionThresholds ?? ExtractionThresholds(),
       _isSecret = composeSecretFilter(isSecret) {
    if (_transportCatalogs.isEmpty) {
      throw ArgumentError('transportCatalogs must be non-empty.');
    }
    if (templates.isEmpty) {
      throw ArgumentError('templates must be non-empty.');
    }
    requireV1Catalogs(_transportCatalogs, owner: 'ProseSurfaceUpgrader');
    final Set<String> transportIds = {
      for (final CatalogApi c in _transportCatalogs) c.id,
    };
    for (final tmpl in templates) {
      if (_templates.containsKey(tmpl.id)) {
        throw A2uiCatalogError("Duplicate ProseTemplateSpec id '${tmpl.id}'.");
      }
      if (tmpl.surface.catalogId case final String catalogId
          when !transportIds.contains(catalogId)) {
        throw A2uiCatalogError(
          "ProseTemplateSpec '${tmpl.id}' surface targets unknown catalogId "
          "'$catalogId'.",
        );
      }
      _templates[tmpl.id] = tmpl;
    }
  }

  final DecisionModel _decisionModel;
  final FieldExtractor _extractor;
  final List<CatalogApi> _transportCatalogs;
  final double _gateThreshold;
  final double _minTemplateConfidence;
  final ExtractionThresholds _thresholds;
  final ExtractorErrorPolicy _onExtractorError;
  final SecretFilter? _isSecret;
  final Map<String, ProseTemplateSpec> _templates = {};
  var _surfaceCounter = 0;

  /// Registered prose template IDs in registration order.
  List<String> templateIds() => List<String>.unmodifiable(_templates.keys);

  /// Evaluates [prose] and emits a validated A2UI v1.0 surface or abstains.
  ///
  /// [timeout] bounds the whole upgrade: the field extractor gets only what
  /// the decision model call left of it.
  Future<ProseUpgradeResult> upgrade(
    String prose, {
    String userQuery = '',
    String? surfaceId,
    Iterable<String> exclude = const [],
    RendererState? rendererState,
    Duration? timeout,
  }) async {
    final String cleanedProse = prose.trim();
    if (cleanedProse.isEmpty) {
      return ProseUpgradeResult(abstained: true, reason: 'empty prose input');
    }
    if (surfaceId != null && surfaceId.trim().isEmpty) {
      throw ArgumentError('surfaceId must be a non-empty string or null.');
    }
    final String resolvedSurfaceId =
        surfaceId?.trim() ?? 'prose_${++_surfaceCounter}';
    final budget = TimeoutBudget(timeout);

    final stateText = userQuery.trim().isNotEmpty
        ? 'User Query: ${userQuery.trim()}\nResponse:\n$cleanedProse'
        : cleanedProse;
    final List<ProseTemplateSpec> tmplList = _templates.values.toList();
    final List<DecisionAnswer> answers = await invokeDecisionModel(
      _decisionModel,
      DecisionBatch(
        state: stateText,
        questions: [
          DecisionQuestion(
            id: 'gate:has_structured_content',
            kind: QuestionKind.boolean,
            prompt:
                'Does this response contain specific, concrete structured '
                'record values rather than general advice, definitions, or '
                'conversation?',
            allowNone: false,
          ),
          DecisionQuestion(
            id: 'select:template',
            kind: QuestionKind.choice,
            prompt:
                'Select the matching UI template for the concrete record in '
                'this response, or none.',
            options: [for (final ProseTemplateSpec t in tmplList) t.id],
            optionTexts: [
              for (final ProseTemplateSpec t in tmplList)
                '${t.id}: ${t.description}',
            ],
            allowNone: true,
          ),
        ],
      ),
      timeout: timeout,
    );
    final answerMap = <String, DecisionAnswer>{
      for (final DecisionAnswer a in answers) a.questionId: a,
    };
    final double gateProb = answerMap['gate:has_structured_content']!.yes;
    final (String chosen, double tmplProb) = answerMap['select:template']!
        .top();
    final ProseUpgradeResult? gateAbstain = _checkGateAndChoice(
      gateProb,
      chosen,
      tmplProb,
    );
    if (gateAbstain != null) return gateAbstain;

    final ProseTemplateSpec template = _templates[chosen]!;
    final (
      ExtractionResult? extraction,
      ProseUpgradeResult? extractAbstain,
    ) = await _runExtractor(
      template,
      cleanedProse,
      gateProb: gateProb,
      tmplProb: tmplProb,
      budget: budget,
    );
    if (extractAbstain != null || extraction == null) {
      return extractAbstain!;
    }

    final (Map<String, Object?>? safeData, String? failure) =
        _validateAndRedactFields(template, extraction, cleanedProse, exclude);
    if (failure != null || safeData == null) {
      return ProseUpgradeResult(
        templateId: template.id,
        abstained: true,
        reason: failure ?? 'field validation failed',
        gateProbability: gateProb,
        templateConfidence: tmplProb,
        decisionCalls: 1,
        extractionLatencyMs: extraction.latencyMs,
      );
    }

    final List<AgentToRendererMessage> compiled = _compileAndCommitSurface(
      template,
      resolvedSurfaceId,
      safeData,
      rendererState,
    );
    return ProseUpgradeResult(
      messages: compiled,
      templateId: template.id,
      extractedData: safeData,
      abstained: false,
      gateProbability: gateProb,
      templateConfidence: tmplProb,
      decisionCalls: 1,
      extractionLatencyMs: extraction.latencyMs,
    );
  }

  Future<(ExtractionResult?, ProseUpgradeResult?)> _runExtractor(
    ProseTemplateSpec template,
    String cleanedProse, {
    required double gateProb,
    required double tmplProb,
    required TimeoutBudget budget,
  }) async {
    try {
      return (await _extractWithin(template, cleanedProse, budget), null);
    } catch (e) {
      final FieldExtractionError err = e is FieldExtractionError
          ? e
          : FieldExtractionError('Field extractor failed: $e');
      if (_onExtractorError == ExtractorErrorPolicy.abstain) {
        return (
          null,
          ProseUpgradeResult(
            templateId: template.id,
            abstained: true,
            reason: 'extractor failed: ${err.message}',
            gateProbability: gateProb,
            templateConfidence: tmplProb,
            decisionCalls: 1,
          ),
        );
      }
      throw err;
    }
  }

  /// Runs the extractor within what is left of [budget], mapping an overrun
  /// to a `FIELD_EXTRACTION_TIMEOUT` [FieldExtractionError].
  Future<ExtractionResult> _extractWithin(
    ProseTemplateSpec template,
    String cleanedProse,
    TimeoutBudget budget,
  ) async {
    final Duration? remaining = budget.remaining;
    if (remaining == null) {
      return _extractor.extract(cleanedProse, template.fields);
    }
    final String total = formatSeconds(budget.total!);
    if (remaining <= Duration.zero) {
      throw FieldExtractionError(
        'ProseSurfaceUpgrader timed out after $total before field '
        'extraction.',
        code: _fieldExtractionTimeoutCode,
      );
    }
    try {
      return await _extractor
          .extract(cleanedProse, template.fields, timeout: remaining)
          .timeout(remaining);
    } on TimeoutException {
      throw FieldExtractionError(
        'Field extractor timed out after $total.',
        code: _fieldExtractionTimeoutCode,
      );
    }
  }

  List<AgentToRendererMessage> _compileAndCommitSurface(
    ProseTemplateSpec template,
    String resolvedSurfaceId,
    Map<String, Object?> safeData,
    RendererState? rendererState,
  ) {
    var compiled = List<AgentToRendererMessage>.of(
      template.surface.render(resolvedSurfaceId, safeData),
    );
    checkRenderedSurfaceIds(template.surface.id, compiled, resolvedSurfaceId);
    if (rendererState != null &&
        rendererState.getSurface(resolvedSurfaceId) != null &&
        !compiled.any(
          (AgentToRendererMessage m) => m is DeleteSurfaceMessage,
        )) {
      compiled = [
        AgentToRendererMessage.fromJson({
          'version': '1.0',
          'deleteSurface': {'surfaceId': resolvedSurfaceId},
        }),
        ...compiled,
      ];
    }
    if (rendererState != null) {
      rendererState.commit(compiled);
    } else {
      validatePayload(_transportCatalogs, compiled);
    }
    return compiled;
  }

  ProseUpgradeResult? _checkGateAndChoice(
    double gateProb,
    String chosen,
    double tmplProb,
  ) {
    if (!gateProb.isFinite || gateProb < _gateThreshold) {
      return ProseUpgradeResult(
        abstained: true,
        reason:
            'structured-content gate ${gateProb.toStringAsFixed(3)} below '
            'gate_threshold ${_gateThreshold.toStringAsFixed(3)}',
        gateProbability: gateProb,
        templateConfidence: tmplProb,
        decisionCalls: 1,
      );
    }
    if (chosen.isEmpty || chosen == 'none') {
      return ProseUpgradeResult(
        abstained: true,
        reason: 'template selection chose none',
        gateProbability: gateProb,
        templateConfidence: tmplProb,
        decisionCalls: 1,
      );
    }
    if (!tmplProb.isFinite || tmplProb < _minTemplateConfidence) {
      return ProseUpgradeResult(
        templateId: chosen,
        abstained: true,
        reason:
            'template confidence ${tmplProb.toStringAsFixed(3)} below '
            'min_template_confidence '
            '${_minTemplateConfidence.toStringAsFixed(3)}',
        gateProbability: gateProb,
        templateConfidence: tmplProb,
        decisionCalls: 1,
      );
    }
    if (!_templates.containsKey(chosen)) {
      return ProseUpgradeResult(
        abstained: true,
        reason: "unknown template choice '$chosen'",
        gateProbability: gateProb,
        templateConfidence: tmplProb,
        decisionCalls: 1,
      );
    }
    return null;
  }

  (Map<String, Object?>?, String?) _validateAndRedactFields(
    ProseTemplateSpec template,
    ExtractionResult extraction,
    String cleanedProse,
    Iterable<String> exclude,
  ) {
    final extractedData = <String, Object?>{};
    for (final TypedFieldSpec spec in template.fields) {
      final ExtractedField? ef = extraction.fields[spec.path];
      final String? failure = _fieldFailureReason(
        spec,
        ef,
        cleanedProse,
        _thresholds,
      );
      if (failure != null) {
        if (spec.required) return (null, failure);
        continue;
      }
      extractedData[spec.key] = ef!.value;
    }
    final Map<String, Object?> safeData = redactPayload(
      extractedData,
      exclude: exclude,
      isSecret: _isSecret,
    );
    final Set<String> safePaths = {
      for (final String k in safeData.keys)
        '/${k.replaceAll('~', '~0').replaceAll('/', '~1')}',
    };
    for (final String path in [
      for (final TypedFieldSpec s in template.fields)
        if (s.required) s.path,
      ...template.surface.requiredPaths,
    ]) {
      if (!safePaths.contains(path)) {
        return (null, "required field redacted or missing: '$path'");
      }
    }
    return (safeData, null);
  }
}
