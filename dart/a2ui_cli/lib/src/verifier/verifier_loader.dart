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

import 'dart:io';

import 'package:path/path.dart' as p;
import 'package:yaml/yaml.dart';

import 'verifier_bundle.g.dart';
import 'verifier_case.dart';

const String _basicV1CatalogPath = 'catalogs/basic/v1/catalog.json';

/// Returns the default embedded [VerifierBundle] generated from the repository.
VerifierBundle defaultVerifierBundle() => const VerifierBundle(
  schemas: bundledVerifierSchemas,
  suites: bundledVerifierSuites,
);

/// Maps bundled keys to repository-relative source paths for drift tests.
Map<String, String> verifierBundleSourcePaths() => bundledVerifierSourcePaths;

/// Loads YAML suite files from [directoryPath] using embedded v1.0 schemas.
///
/// Scans recursively for `.yaml` and `.yml` files, keying each by its
/// forward-slash path relative to [directoryPath].
VerifierBundle loadVerifierBundleFromDirectory(String directoryPath) {
  final dir = Directory(p.canonicalize(directoryPath));
  if (!dir.existsSync()) {
    throw FileSystemException('Suite directory not found', dir.path);
  }
  final List<File> files =
      dir
          .listSync(recursive: true)
          .whereType<File>()
          .where((f) => _isYamlPath(f.path))
          .toList()
        ..sort((a, b) => a.path.compareTo(b.path));

  final suites = <String, String>{};
  for (final file in files) {
    final String rel = p.posix.joinAll(
      p.split(p.relative(file.path, from: dir.path)),
    );
    suites[rel] = file.readAsStringSync().replaceAll('\r\n', '\n');
  }
  return VerifierBundle(schemas: bundledVerifierSchemas, suites: suites);
}

bool _isYamlPath(String filePath) {
  final String lower = p.extension(filePath).toLowerCase();
  return lower == '.yaml' || lower == '.yml';
}

/// Recursively converts YAML or JSON containers into strictly typed
/// `Map<String, Object?>` and `List<Object?>` values.
///
/// `json_schema_builder` casts nested maps to `Map<String, Object?>` at
/// runtime, so untyped `Map<dynamic, dynamic>` and `YamlMap` inputs must be
/// normalized before validation.
Object? normalizeJsonValue(Object? value, {String path = r'$'}) {
  if (value == null || value is bool || value is num || value is String) {
    return value;
  }
  if (value is YamlScalar) {
    return normalizeJsonValue(value.value, path: path);
  }
  if (value is Map) {
    final result = <String, Object?>{};
    for (final MapEntry<Object?, Object?> entry in value.entries) {
      final Object? rawKey = entry.key is YamlScalar
          ? (entry.key! as YamlScalar).value
          : entry.key;
      if (rawKey is! String) {
        throw FormatException(
          'Expected string map key at $path, got ${rawKey.runtimeType}.',
        );
      }
      result[rawKey] = normalizeJsonValue(entry.value, path: '$path.$rawKey');
    }
    return result;
  }
  if (value is List) {
    return <Object?>[
      for (var i = 0; i < value.length; i++)
        normalizeJsonValue(value[i], path: '$path[$i]'),
    ];
  }
  throw FormatException(
    'Unsupported JSON/YAML value type ${value.runtimeType} at $path.',
  );
}

/// Parses all supported verifier cases from [bundle] in deterministic order.
List<VerifierCase> loadVerifierCases(VerifierBundle bundle) {
  final List<String> suitePaths = bundle.suites.keys.toList()..sort();
  final cases = <VerifierCase>[];
  final seenNames = <String, String>{};

  for (final suitePath in suitePaths) {
    final String rawYaml = bundle.suites[suitePath]!;
    final Object? loaded = loadYaml(rawYaml, sourceUrl: Uri.file(suitePath));
    final Object? normalized = normalizeJsonValue(loaded, path: suitePath);
    final List<Object?> documents = switch (normalized) {
      final List<Object?> list => list,
      final Map<String, Object?> map => <Object?>[map],
      _ => throw FormatException(
        'Suite $suitePath must be a YAML list or map, got '
        '${normalized.runtimeType}.',
      ),
    };

    for (var i = 0; i < documents.length; i++) {
      final Object? doc = documents[i];
      if (doc is! Map<String, Object?>) {
        throw FormatException(
          'Entry $i in $suitePath must be a YAML mapping, got '
          '${doc.runtimeType}.',
        );
      }
      final VerifierCase parsed = _parseCase(doc, suitePath, i);
      final String? previousSuite = seenNames[parsed.name];
      if (previousSuite != null) {
        throw FormatException(
          'Duplicate verifier case name "${parsed.name}" in $suitePath '
          '(already defined in $previousSuite).',
        );
      }
      seenNames[parsed.name] = suitePath;
      cases.add(parsed);
    }
  }
  return cases;
}

VerifierCase _parseCase(Map<String, Object?> doc, String suitePath, int index) {
  final String name = _requireString(doc, 'name', '$suitePath[$index]');
  final String description = switch (doc['description']) {
    final String value => value,
    _ => '',
  };
  final String action = _requireString(doc, 'action', '$suitePath[$index]');
  final String version = _readVersion(doc['protocolVersion']);

  if (action == 'e2e_scenario') {
    return _parseE2eScenario(
      doc: doc,
      name: name,
      description: description,
      version: version,
      suitePath: suitePath,
    );
  }
  if (action == 'validate') {
    return _parseErrorProbe(
      doc: doc,
      name: name,
      description: description,
      version: version,
      suitePath: suitePath,
    );
  }
  return VerifierCase(
    name: name,
    suite: suitePath,
    kind: VerifierCaseKind.errorProbe,
    mode: VerifierMode.auto,
    description: description,
    skipReason: 'Unsupported conformance action "$action" in v1 wire verifier.',
  );
}

VerifierCase _parseE2eScenario({
  required Map<String, Object?> doc,
  required String name,
  required String description,
  required String version,
  required String suitePath,
}) {
  if (version != verifierProtocolVersion) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.e2eScenario,
      mode: VerifierMode.auto,
      description: description,
      skipReason:
          'Protocol version "$version" is outside v1 verifier scope '
          '(v1.0 only).',
    );
  }

  final List<Object?> rawTurns = _requireList(doc, 'turns', '$suitePath:$name');
  if (rawTurns.isEmpty) {
    throw FormatException('Scenario "$name" in $suitePath has no turns.');
  }

  final turns = <VerifierTurn>[];
  for (var i = 0; i < rawTurns.length; i++) {
    final Object? rawTurn = rawTurns[i];
    if (rawTurn is! Map<String, Object?>) {
      throw FormatException(
        'Turn $i of "$name" in $suitePath must be a mapping.',
      );
    }
    turns.add(_parseTurn(rawTurn, i, '$suitePath:$name.turns[$i]'));
  }

  if (turns.skip(1).any((t) => t.userText != null)) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.e2eScenario,
      mode: VerifierMode.interactive,
      description: description,
      skipReason:
          'Multi-prompt e2e_scenario cases with follow-up userText turns are '
          'not supported in v1.',
    );
  }

  final bool interactive = turns.any((t) => t.uiOps.isNotEmpty);
  return VerifierCase(
    name: name,
    suite: suitePath,
    kind: VerifierCaseKind.e2eScenario,
    mode: interactive ? VerifierMode.interactive : VerifierMode.auto,
    description: description,
    turns: List<VerifierTurn>.unmodifiable(turns),
  );
}

VerifierTurn _parseTurn(Map<String, Object?> raw, int index, String loc) {
  final Object? rawUserText = raw['userText'];
  if (rawUserText != null && rawUserText is! String) {
    throw FormatException('Expected string or null userText at $loc.');
  }

  final List<Object?> rawWire = _requireList(raw, 'expectWire', loc);
  final wireParts = <VerifierWirePart>[];
  for (var i = 0; i < rawWire.length; i++) {
    final Object? entry = rawWire[i];
    if (entry is! Map<String, Object?>) {
      throw FormatException('expectWire[$i] at $loc must be a mapping.');
    }
    if (entry.containsKey('text') && entry.containsKey('a2ui')) {
      throw FormatException(
        'expectWire[$i] at $loc cannot contain both text and a2ui.',
      );
    }
    if (entry['text'] case final String text) {
      wireParts.add(VerifierWirePart.text(text));
    } else if (entry['a2ui'] case final List<Object?> messages) {
      wireParts.add(
        VerifierWirePart.a2ui(_requireMapList(messages, '$loc.expectWire[$i]')),
      );
    } else {
      throw FormatException(
        'expectWire[$i] at $loc must contain string "text" or list "a2ui".',
      );
    }
  }

  final uiOps = <VerifierUiOp>[];
  if (raw['uiOps'] != null) {
    final List<Object?> rawOps = _requireList(raw, 'uiOps', loc);
    for (var i = 0; i < rawOps.length; i++) {
      final Object? entry = rawOps[i];
      if (entry is! Map<String, Object?>) {
        throw FormatException('uiOps[$i] at $loc must be a mapping.');
      }
      final Object? inputVal = entry['inputValue'];
      if (inputVal != null && inputVal is! String) {
        throw FormatException('uiOps[$i].inputValue at $loc must be a string.');
      }
      uiOps.add(
        VerifierUiOp(
          op: _requireString(entry, 'op', '$loc.uiOps[$i]'),
          surfaceId: _requireString(entry, 'surfaceId', '$loc.uiOps[$i]'),
          targetNode: _requireString(entry, 'targetNode', '$loc.uiOps[$i]'),
          inputValue: inputVal as String?,
        ),
      );
    }
  }

  final List<Map<String, Object?>> expectOutbound =
      raw['expectOutbound'] == null
      ? const <Map<String, Object?>>[]
      : _requireMapList(
          _requireList(raw, 'expectOutbound', loc),
          '$loc.expectOutbound',
        );

  final Object? rawDataModel = raw['expectDataModel'];
  if (rawDataModel != null && rawDataModel is! Map<String, Object?>) {
    throw FormatException('expectDataModel at $loc must be a mapping.');
  }

  return VerifierTurn(
    index: index,
    userText: rawUserText as String?,
    expectWire: List<VerifierWirePart>.unmodifiable(wireParts),
    uiOps: List<VerifierUiOp>.unmodifiable(uiOps),
    expectOutbound: List<Map<String, Object?>>.unmodifiable(expectOutbound),
    expectDataModel: rawDataModel == null
        ? null
        : Map<String, Object?>.unmodifiable(
            rawDataModel as Map<String, Object?>,
          ),
  );
}

VerifierCase _parseErrorProbe({
  required Map<String, Object?> doc,
  required String name,
  required String description,
  required String version,
  required String suitePath,
}) {
  final strictMode = doc['strictMode'] == true;
  if (version != verifierProtocolVersion) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.errorProbe,
      mode: VerifierMode.auto,
      description: description,
      strictMode: strictMode,
      skipReason:
          'Protocol version "$version" is outside v1 verifier scope '
          '(v1.0 only).',
    );
  }
  if (doc.containsKey('catalog')) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.errorProbe,
      mode: VerifierMode.auto,
      description: description,
      strictMode: strictMode,
      skipReason:
          'Requires inline custom catalog registration, which an A2A server '
          'cannot install on an unmodified client.',
    );
  }
  final Object? rawExpectError = doc['expectError'];
  final Object? rawRendererError = rawExpectError is Map<String, Object?>
      ? rawExpectError['rendererError']
      : null;
  if (doc['payload'] == null || rawRendererError is! Map<String, Object?>) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.errorProbe,
      mode: VerifierMode.auto,
      description: description,
      strictMode: strictMode,
      skipReason:
          'Multi-step or non-rendererError validate cases are outside v1 '
          'wire verifier scope.',
    );
  }

  final List<String> catalogPaths = _readStringList(
    doc['catalogPaths'],
    '$suitePath:$name.catalogPaths',
  );
  if (catalogPaths.length != 1 || catalogPaths.first != _basicV1CatalogPath) {
    return VerifierCase(
      name: name,
      suite: suitePath,
      kind: VerifierCaseKind.errorProbe,
      mode: VerifierMode.auto,
      description: description,
      strictMode: strictMode,
      skipReason:
          'Requires catalog(s) [${catalogPaths.join(', ')}] instead of the '
          'v1.0 basic catalog, so a v1.0-only client cannot be tested for the '
          'intended mismatch over A2A.',
    );
  }

  final List<Map<String, Object?>> payload = _requireMapList(
    _requireList(doc, 'payload', '$suitePath:$name'),
    '$suitePath:$name.payload',
  );
  if (payload.isEmpty) {
    throw FormatException('Probe "$name" in $suitePath has an empty payload.');
  }

  final VerifierErrorExpectation expectation = _parseErrorExpectation(
    rawRendererError,
    '$suitePath:$name.expectError.rendererError',
  );
  return VerifierCase(
    name: name,
    suite: suitePath,
    kind: VerifierCaseKind.errorProbe,
    mode: VerifierMode.auto,
    description: description,
    strictMode: strictMode,
    probePayload: List<Map<String, Object?>>.unmodifiable(payload),
    errorExpectation: expectation,
    probeCleanupSurfaceIds: _computeProbeCleanupSurfaceIds(payload),
  );
}

VerifierErrorExpectation _parseErrorExpectation(
  Map<String, Object?> raw,
  String loc,
) {
  final Object? rawVersion = raw['version'];
  if (rawVersion != null && rawVersion is! String) {
    throw FormatException('$loc.version must be a string.');
  }
  final Object? rawErr = raw['error'];
  if (rawErr is! Map<String, Object?>) {
    throw FormatException('$loc.error must be a mapping.');
  }
  String? optionalString(String key) {
    final Object? value = rawErr[key];
    if (value != null && value is! String) {
      throw FormatException('$loc.error.$key must be a string or null.');
    }
    return value as String?;
  }

  return VerifierErrorExpectation(
    version: rawVersion as String?,
    code: optionalString('code'),
    surfaceId: optionalString('surfaceId'),
    hasSurfaceId: rawErr.containsKey('surfaceId'),
    functionCallId: optionalString('functionCallId'),
    hasFunctionCallId: rawErr.containsKey('functionCallId'),
    path: optionalString('path'),
    hasPath: rawErr.containsKey('path'),
    message: optionalString('message'),
  );
}

/// Tracks surfaces created before the final failing message of a multi-message
/// probe so single-message `createSurface` error probes do not emit spurious
/// `deleteSurface` messages for surfaces that were never created.
List<String> _computeProbeCleanupSurfaceIds(
  List<Map<String, Object?>> payload,
) {
  if (payload.length < 2) return const <String>[];
  final live = <String>{};
  for (var i = 0; i < payload.length - 1; i++) {
    final Map<String, Object?> message = payload[i];
    if (message['createSurface'] case {'surfaceId': final String id}) {
      live.add(id);
    } else if (message['deleteSurface'] case {'surfaceId': final String id}) {
      live.remove(id);
    }
  }
  return List<String>.unmodifiable(live);
}

/// Normalizes chat text for scenario opener and command matching by collapsing
/// whitespace runs and trimming outer whitespace.
String normalizeWhitespace(String text) =>
    text.trim().replaceAll(RegExp(r'\s+'), ' ');

/// Selects cases from [allCases] matching optional [scenarioNames] and [mode].
///
/// Throws [ArgumentError] if any name in [scenarioNames] does not exist in
/// [allCases].
List<VerifierCase> selectVerifierCases(
  List<VerifierCase> allCases, {
  List<String> scenarioNames = const <String>[],
  VerifierMode? mode,
}) {
  final byName = <String, VerifierCase>{
    for (final VerifierCase c in allCases) c.name: c,
  };
  for (final name in scenarioNames) {
    if (!byName.containsKey(name)) {
      throw ArgumentError.value(
        name,
        'scenario',
        'Unknown verifier case "$name". Run without --scenario to inspect '
            'available cases.',
      );
    }
  }
  final Set<String>? allowedNames = scenarioNames.isEmpty
      ? null
      : scenarioNames.toSet();
  return <VerifierCase>[
    for (final VerifierCase c in allCases)
      if ((allowedNames == null || allowedNames.contains(c.name)) &&
          (mode == null || c.mode == mode))
        c,
  ];
}

String _readVersion(Object? raw) => raw == null ? '' : raw.toString().trim();

String _requireString(Map<String, Object?> map, String key, String loc) {
  final Object? value = map[key];
  if (value is! String) {
    throw FormatException('Expected string "$key" at $loc.');
  }
  return value;
}

List<Object?> _requireList(Map<String, Object?> map, String key, String loc) {
  final Object? value = map[key];
  if (value is! List<Object?>) {
    throw FormatException('Expected list "$key" at $loc.');
  }
  return value;
}

List<Map<String, Object?>> _requireMapList(List<Object?> list, String loc) {
  final result = <Map<String, Object?>>[];
  for (var i = 0; i < list.length; i++) {
    final Object? item = list[i];
    if (item is! Map<String, Object?>) {
      throw FormatException('Expected mapping at $loc[$i].');
    }
    result.add(item);
  }
  return result;
}

List<String> _readStringList(Object? raw, String loc) {
  if (raw == null) return const <String>[];
  if (raw is! List<Object?>) {
    throw FormatException('Expected list of strings at $loc.');
  }
  return <String>[
    for (var i = 0; i < raw.length; i++)
      if (raw[i] case final String s)
        s
      else
        throw FormatException('Expected string at $loc[$i].'),
  ];
}
