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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:json_schema_builder/json_schema_builder.dart';

import 'verifier_loader.dart';

const String _extensionsDefKey = 'commonTypes_defs_Extensions';

const Set<String> _validationErrorCodes = <String>{
  'VALIDATION_FAILED',
  'UNALLOWED_PARENT',
  'UNALLOWED_CHILD',
};

const Set<String> _validationErrorKeys = <String>{
  'code',
  'surfaceId',
  'path',
  'message',
};

final RegExp _iso8601Regex = RegExp(
  r'^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$',
  caseSensitive: false,
);

/// Returns whether [value] is a valid RFC 3339 / ISO 8601 date-time string
/// with a real calendar date, time, and UTC offset.
///
/// Checked explicitly because `json_schema_builder` treats `format: date-time`
/// as an annotation and Dart's `DateTime.parse` normalizes overflow dates such
/// as `2026-02-31`.
bool isValidIso8601Timestamp(String value) {
  final RegExpMatch? match = _iso8601Regex.firstMatch(value);
  if (match == null) return false;
  final int year = int.parse(match.group(1)!);
  final int month = int.parse(match.group(2)!);
  final int day = int.parse(match.group(3)!);
  final int hour = int.parse(match.group(4)!);
  final int minute = int.parse(match.group(5)!);
  final int second = int.parse(match.group(6)!);
  if (month < 1 || month > 12) return false;
  final int maxDay = DateTime.utc(year, month + 1, 0).day;
  if (day < 1 || day > maxDay) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;
  final String tz = match.group(7)!;
  if (tz.toUpperCase() != 'Z') {
    final int tzHour = int.parse(match.group(9)!);
    final int tzMinute = int.parse(match.group(10)!);
    if (tzHour > 23 || tzMinute > 59) return false;
  }
  return true;
}

/// Validates inbound v1.0 client payloads against the canonical JSON Schemas.
final class InboundSchemaValidator {
  final Schema _rendererToAgentSchema;
  final Schema _rendererCapabilitiesSchema;
  final Schema _rendererDataModelSchema;

  InboundSchemaValidator._({
    required this._rendererToAgentSchema,
    required this._rendererCapabilitiesSchema,
    required this._rendererDataModelSchema,
  });

  /// Builds a validator from raw schema JSON strings keyed by filename.
  factory InboundSchemaValidator.fromSchemaTexts(Map<String, String> schemas) {
    final Map<String, Object?> common = _decodeSchema(
      schemas,
      'common_types.json',
    );
    final Map<String, Object?> r2a = _decodeSchema(
      schemas,
      'renderer_to_agent.json',
    );
    final Map<String, Object?> caps = _decodeSchema(
      schemas,
      'renderer_capabilities.json',
    );
    final Map<String, Object?> dataModel = _decodeSchema(
      schemas,
      'renderer_data_model.json',
    );

    final Map<String, Object?> resolvedR2a = resolveSchemaRefs(
      r2a,
      r2a,
      commonTypes: common,
    );
    _stripRootSchemaMeta(resolvedR2a);
    _stripUnicodeExtensionsPattern(resolvedR2a);
    _assertNoUnsupportedUnicodePatterns(resolvedR2a, 'renderer_to_agent.json');

    // `catalog_definition.json` is an external `$ref` dropped here because
    // the verifier's agent card sets `acceptsInlineCatalogs: false` and
    // rejects any `inlineCatalogs` entry directly.
    final Map<String, Object?> resolvedCaps = resolveSchemaRefs(
      caps,
      caps,
      commonTypes: common,
    );
    _stripRootSchemaMeta(resolvedCaps);
    _assertNoUnsupportedUnicodePatterns(
      resolvedCaps,
      'renderer_capabilities.json',
    );
    _stripRootSchemaMeta(dataModel);

    return InboundSchemaValidator._(
      rendererToAgentSchema: Schema.fromMap(resolvedR2a),
      rendererCapabilitiesSchema: Schema.fromMap(resolvedCaps),
      rendererDataModelSchema: Schema.fromMap(dataModel),
    );
  }

  /// Validates a single renderer-to-agent envelope, returning all errors.
  List<String> validateRendererToAgent(Object? value) {
    final Object? normalized = normalizeJsonValue(value);
    final List<ValidationError> rawErrors = _rendererToAgentSchema.validateSync(
      normalized,
    );
    final errorDiagnostics = <String>[];
    if (normalized case {'error': final Map<String, Object?> error}
        when rawErrors.any(
          (ValidationError e) => e.path.length == 1 && e.path.first == 'error',
        )) {
      errorDiagnostics.addAll(_diagnoseErrorPayload(error));
    }
    final errors = <String>[
      for (final ValidationError error in rawErrors)
        if (!(errorDiagnostics.isNotEmpty &&
            error.path.length == 1 &&
            error.path.first == 'error' &&
            error.error == ValidationErrorType.oneOfNotMet))
          _formatError(error),
      ...errorDiagnostics,
    ];
    if (normalized case {'action': final Map<String, Object?> action}) {
      if (action['timestamp'] case final String ts
          when !isValidIso8601Timestamp(ts)) {
        errors.add(
          'action.timestamp: "$ts" is not a valid RFC 3339 / ISO 8601 '
          'date-time string.',
        );
      }
      if (action['metadata'] case {
        'extensions': final Map<String, Object?> extensions,
      }) {
        for (final String key in extensions.keys) {
          if (!isValidUax31Identifier(key)) {
            errors.add(
              'action.metadata.extensions.$key: key is not a valid UAX #31 '
              'identifier.',
            );
          }
        }
      }
    }
    return errors;
  }

  /// Validates an `a2uiRendererCapabilities` metadata object.
  List<String> validateRendererCapabilities(Object? value) {
    final Object? normalized = normalizeJsonValue(value);
    return _formatErrors(_rendererCapabilitiesSchema.validateSync(normalized));
  }

  /// Validates an `a2uiRendererDataModel` metadata object.
  List<String> validateRendererDataModel(Object? value) {
    final Object? normalized = normalizeJsonValue(value);
    return _formatErrors(_rendererDataModelSchema.validateSync(normalized));
  }

  static Map<String, Object?> _decodeSchema(
    Map<String, String> schemas,
    String name,
  ) {
    final String? text = schemas[name];
    if (text == null) {
      throw StateError('Missing required schema "$name" in verifier bundle.');
    }
    final Object? decoded = normalizeJsonValue(jsonDecode(text), path: name);
    if (decoded is! Map<String, Object?>) {
      throw StateError('Schema "$name" must decode to a JSON object.');
    }
    return decoded;
  }

  /// Removes root `$schema` and `$id` because `resolveSchemaRefs` strips them
  /// only from hoisted `$defs` entries, and `json_schema_builder`'s
  /// `validateSync` rejects an unregistered root `$schema` URI.
  static void _stripRootSchemaMeta(Map<String, Object?> schema) {
    schema.remove(r'$schema');
    schema.remove(r'$id');
  }

  /// Replaces `commonTypes_defs_Extensions` because `json_schema_builder`
  /// compiles `\p{XID_Start}` without Unicode mode and rejects valid ASCII
  /// keys; [validateRendererToAgent] checks each key via
  /// [isValidUax31Identifier].
  static void _stripUnicodeExtensionsPattern(Map<String, Object?> resolved) {
    if (resolved[r'$defs'] case final Map<String, Object?> defs
        when defs.containsKey(_extensionsDefKey)) {
      defs[_extensionsDefKey] = <String, Object?>{'type': 'object'};
    }
  }

  static void _assertNoUnsupportedUnicodePatterns(
    Map<String, Object?> resolved,
    String schemaName,
  ) {
    if (jsonEncode(resolved).contains(r'\\p{')) {
      throw StateError(
        'Resolved schema "$schemaName" contains a Unicode property escape '
        '(\\p{...}) unsupported by json_schema_builder.',
      );
    }
  }

  static List<String> _diagnoseErrorPayload(Map<String, Object?> error) {
    final diagnostics = <String>[];
    final Object? code = error['code'];
    if (code is! String) {
      diagnostics.add('error.code: required string property.');
    } else if (_validationErrorCodes.contains(code)) {
      if (error['path'] is! String) {
        diagnostics.add(
          'error.path: required string property for $code error.',
        );
      }
      if (error['surfaceId'] is! String) {
        diagnostics.add(
          'error.surfaceId: required string property for $code error.',
        );
      }
      if (error['message'] is! String) {
        diagnostics.add(
          'error.message: required string property for $code error.',
        );
      }
      for (final String key in error.keys) {
        if (!_validationErrorKeys.contains(key)) {
          diagnostics.add(
            'error.$key: unexpected property for $code error '
            '(additionalProperties is false).',
          );
        }
      }
    } else {
      if (error['message'] is! String) {
        diagnostics.add('error.message: required string property.');
      }
      final bool hasSurfaceId = error.containsKey('surfaceId');
      final bool hasFunctionCallId = error.containsKey('functionCallId');
      if (hasSurfaceId && hasFunctionCallId) {
        diagnostics.add(
          'error: must specify either surfaceId or functionCallId, not both.',
        );
      } else if (!hasSurfaceId && !hasFunctionCallId) {
        if (code == 'INVALID_FUNCTION_CALL') {
          diagnostics.add(
            'error.functionCallId: missing required functionCallId '
            '(or surfaceId) for INVALID_FUNCTION_CALL error.',
          );
        } else {
          diagnostics.add(
            'error: must specify exactly one of surfaceId or functionCallId.',
          );
        }
      } else {
        if (hasSurfaceId && error['surfaceId'] is! String) {
          diagnostics.add('error.surfaceId: expected string.');
        }
        if (hasFunctionCallId && error['functionCallId'] is! String) {
          diagnostics.add('error.functionCallId: expected string.');
        }
      }
    }
    return diagnostics;
  }

  static String _formatError(ValidationError error) =>
      '${error.path.isEmpty ? r'$' : error.path.join('.')}: '
      '${error.details ?? error.error.name}';

  static List<String> _formatErrors(List<ValidationError> errors) => <String>[
    for (final ValidationError error in errors) _formatError(error),
  ];
}
