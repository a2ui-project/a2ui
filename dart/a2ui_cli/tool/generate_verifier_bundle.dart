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

/// Copies the canonical v1.0 protocol schemas and conformance YAML suites into
/// `lib/src/verifier/verifier_bundle.g.dart` so compiled `a2ui` binaries run
/// without a repository checkout.
///
/// Run from `dart/a2ui_cli/`:
///
/// ```sh
/// dart run tool/generate_verifier_bundle.dart
/// ```
///
/// Pass `--check` to exit with code 1 when the checked-in output differs from
/// the source files.
library;

import 'dart:io';

import 'package:path/path.dart' as p;

/// Output file relative to `dart/a2ui_cli/`.
const String outputPath = 'lib/src/verifier/verifier_bundle.g.dart';

/// Repository-relative JSON Schema files embedded for inbound validation.
const Map<String, String> schemaSources = <String, String>{
  'common_types.json': 'specification/v1_0/json/common_types.json',
  'renderer_capabilities.json':
      'specification/v1_0/json/renderer_capabilities.json',
  'renderer_data_model.json':
      'specification/v1_0/json/renderer_data_model.json',
  'renderer_to_agent.json': 'specification/v1_0/json/renderer_to_agent.json',
};

/// Repository-relative conformance YAML files embedded as the default suite,
/// keyed by path relative to `conformance/`.
const Map<String, String> suiteSources = <String, String>{
  'core/error_responses.yaml': 'conformance/core/error_responses.yaml',
  'e2e/login_form_action.yaml': 'conformance/e2e/login_form_action.yaml',
  'e2e/missing_surface_error.yaml':
      'conformance/e2e/missing_surface_error.yaml',
  'e2e/newsletter_signup.yaml': 'conformance/e2e/newsletter_signup.yaml',
  'e2e/restaurant_list_booking.yaml':
      'conformance/e2e/restaurant_list_booking.yaml',
};

void main(List<String> args) {
  final bool checkOnly = args.contains('--check');
  final List<String> unknown = args.where((a) => a != '--check').toList();
  if (unknown.isNotEmpty) {
    stderr.writeln('Error: unknown argument(s): ${unknown.join(', ')}');
    exit(64);
  }

  final String repoRoot = _findRepoRoot();
  final String rendered = renderBundle(
    schemas: _readAll(repoRoot, schemaSources),
    suites: _readAll(repoRoot, suiteSources),
  );
  final outFile = File(p.join(repoRoot, 'dart', 'a2ui_cli', outputPath));

  if (checkOnly) {
    final String? existing = outFile.existsSync()
        ? outFile.readAsStringSync()
        : null;
    if (existing != rendered) {
      stderr.writeln(
        '$outputPath is out of date. Run '
        '`dart run tool/generate_verifier_bundle.dart` from dart/a2ui_cli/.',
      );
      exit(1);
    }
    stdout.writeln('$outputPath is up to date.');
    return;
  }

  outFile.parent.createSync(recursive: true);
  outFile.writeAsStringSync(rendered);
  stdout.writeln(
    'Wrote $outputPath (${schemaSources.length} schemas, '
    '${suiteSources.length} suites).',
  );
}

String _findRepoRoot() {
  Directory dir = Directory.current.absolute;
  while (true) {
    final bool hasSpec = File(p.join(dir.path, schemaSources.values.first))
        .existsSync();
    final bool hasCli = File(
      p.join(dir.path, 'dart', 'a2ui_cli', 'pubspec.yaml'),
    ).existsSync();
    if (hasSpec && hasCli) return dir.path;
    final Directory parent = dir.parent;
    if (parent.path == dir.path) {
      throw StateError(
        'Could not locate A2UI repository root above ${Directory.current.path}.',
      );
    }
    dir = parent;
  }
}

Map<String, String> _readAll(String repoRoot, Map<String, String> sources) {
  final result = <String, String>{};
  for (final MapEntry<String, String> entry in sources.entries) {
    final String relPath = entry.value;
    final file = File(p.join(repoRoot, relPath));
    if (!file.existsSync()) {
      throw StateError('Missing source file: $relPath');
    }
    final String content = file.readAsStringSync().replaceAll('\r\n', '\n');
    _assertRawEmbeddable(relPath, content);
    result[entry.key] = content;
  }
  return result;
}

void _assertRawEmbeddable(String source, String content) {
  if (content.contains("'''")) {
    throw StateError("$source contains ''', which breaks raw triple quotes.");
  }
  if (content.endsWith("'")) {
    throw StateError("$source ends with ', which extends the delimiter.");
  }
  if (content.contains('\r')) {
    throw StateError('$source contains CR line endings.');
  }
}

/// Renders the Dart source for `verifier_bundle.g.dart`.
String renderBundle({
  required Map<String, String> schemas,
  required Map<String, String> suites,
}) {
  final allSources = <String>[...schemaSources.values, ...suiteSources.values];
  final buffer = StringBuffer('''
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

// Generated by tool/generate_verifier_bundle.dart. Do not edit by hand.
//
// Verbatim copies of:
${allSources.map((s) => '// - $s').join('\n')}

// dart format off

/// Bundled v1.0 protocol JSON Schemas, keyed by filename.
const Map<String, String> bundledVerifierSchemas = <String, String>{
''');
  _writeRawMapEntries(buffer, schemas);
  buffer.writeln('};');
  buffer.writeln();
  buffer.writeln(
    '/// Bundled conformance YAML suites, keyed by path relative to '
    '`conformance/`.',
  );
  buffer.writeln(
    'const Map<String, String> bundledVerifierSuites = <String, String>{',
  );
  _writeRawMapEntries(buffer, suites);
  buffer.writeln('};');
  buffer.writeln();
  buffer.writeln(
    '/// Maps bundled keys to their repository-relative source paths for '
    'drift tests.',
  );
  buffer.writeln(
    'const Map<String, String> bundledVerifierSourcePaths = <String, String>{',
  );
  for (final entry in <MapEntry<String, String>>[
    ...schemaSources.entries,
    ...suiteSources.entries,
  ]) {
    buffer.writeln("  '${entry.key}': '${entry.value}',");
  }
  buffer.writeln('};');
  buffer.writeln();
  buffer.writeln('// dart format on');
  return buffer.toString();
}

void _writeRawMapEntries(StringBuffer buffer, Map<String, String> entries) {
  for (final MapEntry<String, String> entry in entries.entries) {
    buffer.write("  '${entry.key}': r'''\n${entry.value}''',\n");
  }
}
