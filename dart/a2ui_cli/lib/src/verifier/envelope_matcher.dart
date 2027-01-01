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

import 'inbound_schema_validator.dart';
import 'verifier_case.dart';

const String _wildcardKey = r'$match';

/// Compares [actual] against [expected] structurally, supporting `$match`
/// wildcards (`any`, `string`, `iso8601`) when [allowWildcards] is `true`.
///
/// Returns `null` when equal, or the first mismatch formatted as `path: reason`.
String? matchJson(
  Object? actual,
  Object? expected, {
  String path = r'$',
  bool allowWildcards = true,
}) {
  if (expected is Map<String, Object?>) {
    if (allowWildcards) {
      if (_wildcardKind(expected) case final String kind) {
        return _matchWildcard(actual, kind, path);
      }
    }
    if (actual is! Map<String, Object?>) {
      return '$path: expected an object, got ${_preview(actual)}';
    }
    final List<String> expectedKeys = expected.keys.toList()..sort();
    final List<String> actualKeys = actual.keys.toList()..sort();
    if (!_stringListsEqual(expectedKeys, actualKeys)) {
      return '$path: expected keys $expectedKeys, got $actualKeys';
    }
    for (final key in expectedKeys) {
      final String? diff = matchJson(
        actual[key],
        expected[key],
        path: '$path.$key',
        allowWildcards: allowWildcards,
      );
      if (diff != null) return diff;
    }
    return null;
  }

  if (expected is List<Object?>) {
    if (actual is! List<Object?>) {
      return '$path: expected an array, got ${_preview(actual)}';
    }
    if (actual.length != expected.length) {
      return '$path: expected ${expected.length} items, got ${actual.length}';
    }
    for (var i = 0; i < expected.length; i++) {
      final String? diff = matchJson(
        actual[i],
        expected[i],
        path: '$path[$i]',
        allowWildcards: allowWildcards,
      );
      if (diff != null) return diff;
    }
    return null;
  }

  if (actual == expected) return null;
  return '$path: expected ${_preview(expected)}, got ${_preview(actual)}';
}

/// Checks that [actualEnvelopes] match [expectedEnvelopes] in order with
/// `$match` wildcards enabled.
String? matchOutboundEnvelopes(
  List<Map<String, Object?>> actualEnvelopes,
  List<Map<String, Object?>> expectedEnvelopes,
) => matchJson(actualEnvelopes, expectedEnvelopes);

/// Checks that `a2uiRendererDataModel` metadata equals [expectedSurfaces]
/// without interpreting `$match` wildcards inside user data.
String? matchRendererDataModel(
  Object? actualMetadata,
  Map<String, Object?> expectedSurfaces,
) {
  if (actualMetadata == null) {
    return 'a2uiRendererDataModel: expected data model metadata, got none';
  }
  if (actualMetadata is! Map<String, Object?>) {
    return 'a2uiRendererDataModel: expected an object, got '
        '${_preview(actualMetadata)}';
  }
  if (actualMetadata['version'] != verifierProtocolVersion) {
    return 'a2uiRendererDataModel.version: expected '
        '"$verifierProtocolVersion", got ${_preview(actualMetadata['version'])}';
  }
  return matchJson(
    actualMetadata['surfaces'],
    expectedSurfaces,
    path: 'a2uiRendererDataModel.surfaces',
    allowWildcards: false,
  );
}

/// Checks that [actualEnvelopes] contains exactly one `error` envelope matching
/// [expected] (mirroring `_matchesRendererError` in `a2ui_core`).
String? matchRendererError(
  List<Map<String, Object?>> actualEnvelopes,
  VerifierErrorExpectation expected,
) {
  if (actualEnvelopes.isEmpty) {
    return 'expected an outbound error envelope, got none';
  }
  for (final envelope in actualEnvelopes) {
    if (!envelope.containsKey('error')) {
      return 'expected only error envelope, got ${_preview(envelope)}';
    }
  }
  if (actualEnvelopes.length != 1) {
    return 'expected 1 outbound error envelope, got ${actualEnvelopes.length}';
  }
  return _matchSingleRendererError(actualEnvelopes.first, expected);
}

String? _matchSingleRendererError(
  Map<String, Object?> envelope,
  VerifierErrorExpectation expected,
) {
  if (expected.version != null && envelope['version'] != expected.version) {
    return 'rendererError.version was ${_preview(envelope['version'])} '
        'instead of "${expected.version}"';
  }
  final Object? rawErr = envelope['error'];
  if (rawErr is! Map<String, Object?>) {
    return 'rendererError.error was not an object';
  }
  if (expected.hasSurfaceId && rawErr['surfaceId'] != expected.surfaceId) {
    return 'rendererError.error.surfaceId was ${_preview(rawErr['surfaceId'])} '
        'instead of ${_preview(expected.surfaceId)}';
  }
  if (!expected.hasSurfaceId &&
      expected.hasFunctionCallId &&
      rawErr['surfaceId'] != null) {
    return 'rendererError.error.surfaceId was ${_preview(rawErr['surfaceId'])} '
        'instead of absent/null';
  }
  if (expected.hasFunctionCallId &&
      rawErr['functionCallId'] != expected.functionCallId) {
    return 'rendererError.error.functionCallId was '
        '${_preview(rawErr['functionCallId'])} '
        'instead of ${_preview(expected.functionCallId)}';
  }
  if (expected.code != null && rawErr['code'] != expected.code) {
    return 'rendererError.error.code was ${_preview(rawErr['code'])} '
        'instead of "${expected.code}"';
  }
  if (expected.hasPath && rawErr['path'] != expected.path) {
    return 'rendererError.error.path was ${_preview(rawErr['path'])} '
        'instead of ${_preview(expected.path)}';
  }
  if (expected.message != null) {
    final Object? actualMessage = rawErr['message'];
    if (actualMessage is! String) {
      return 'rendererError.error.message was not a string';
    }
    if (!actualMessage.toLowerCase().contains(
      expected.message!.toLowerCase(),
    )) {
      return 'rendererError.error.message "$actualMessage" did not contain '
          '"${expected.message}"';
    }
  }
  return null;
}

String? _wildcardKind(Map<String, Object?> map) {
  if (map.length != 1 || !map.containsKey(_wildcardKey)) return null;
  final Object? raw = map[_wildcardKey];
  return raw is String ? raw : raw.toString();
}

String? _matchWildcard(Object? actual, String kind, String path) {
  return switch (kind) {
    // Key presence was already checked before recursing, matching hub.ts where
    // `null` passes `any` and only missing keys (`undefined`) fail.
    'any' => null,
    'string' =>
      actual is String
          ? null
          : '$path: expected a string, got ${actual.runtimeType}',
    'iso8601' =>
      actual is String && isValidIso8601Timestamp(actual)
          ? null
          : '$path: expected an ISO 8601 timestamp, got ${_preview(actual)}',
    _ => '$path: unknown wildcard "$kind"',
  };
}

bool _stringListsEqual(List<String> a, List<String> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

String _preview(Object? value) => jsonEncode(value);
