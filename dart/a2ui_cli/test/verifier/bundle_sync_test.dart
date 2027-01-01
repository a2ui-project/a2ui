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

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

String _findRepoRoot() {
  Directory dir = Directory.current.absolute;
  while (true) {
    if (File(p.join(dir.path, 'pubspec.yaml')).existsSync() &&
        Directory(p.join(dir.path, 'specification')).existsSync() &&
        Directory(p.join(dir.path, 'conformance')).existsSync()) {
      return dir.path;
    }
    final Directory parent = dir.parent;
    if (parent.path == dir.path) {
      throw StateError(
        'Could not locate repository root above ${Directory.current.path}.',
      );
    }
    dir = parent;
  }
}

/// Resolves the `dart` executable even when running under `flutter_tester`.
String _dartExecutable() {
  final String exe = Platform.resolvedExecutable;
  final String name = p.basename(exe);
  if (name == 'dart' || name == 'dart.exe') return exe;
  final dartBin = Platform.isWindows ? 'dart.exe' : 'dart';
  for (
    Directory dir = File(exe).parent;
    dir.parent.path != dir.path;
    dir = dir.parent
  ) {
    final candidate = File(p.join(dir.path, 'dart-sdk', 'bin', dartBin));
    if (candidate.existsSync()) return candidate.path;
  }
  return dartBin;
}

void main() {
  final String repoRoot = _findRepoRoot();
  final VerifierBundle bundle = defaultVerifierBundle();
  final Map<String, String> sourcePaths = verifierBundleSourcePaths();

  group('embedded verifier bundle', () {
    for (final MapEntry<String, String> entry in sourcePaths.entries) {
      test('matches ${entry.value} verbatim', () {
        final String? embedded =
            bundle.schemas[entry.key] ?? bundle.suites[entry.key];
        expect(embedded, isNotNull, reason: 'Missing key ${entry.key}');
        final String onDisk = File(p.join(repoRoot, entry.value))
            .readAsStringSync()
            .replaceAll('\r\n', '\n');
        expect(
          embedded,
          equals(onDisk),
          reason:
              'verifier_bundle.g.dart drifted from ${entry.value}. '
              'Run `dart run tool/generate_verifier_bundle.dart` in '
              'dart/a2ui_cli/.',
        );
      });
    }

    test('includes every top-level v1.0 conformance/e2e YAML file', () {
      final e2eDir = Directory(p.join(repoRoot, 'conformance', 'e2e'));
      final List<String> diskFiles =
          e2eDir
              .listSync()
              .whereType<File>()
              .where((f) => f.path.endsWith('.yaml'))
              .map((f) => 'e2e/${p.basename(f.path)}')
              .toList()
            ..sort();
      for (final rel in diskFiles) {
        expect(bundle.suites.containsKey(rel), isTrue, reason: 'Missing $rel');
      }
    });

    test('generate_verifier_bundle.dart --check exits 0', () {
      final ProcessResult result = Process.runSync(
        _dartExecutable(),
        const <String>['run', 'tool/generate_verifier_bundle.dart', '--check'],
        workingDirectory: p.join(repoRoot, 'dart', 'a2ui_cli'),
      );
      expect(result.exitCode, equals(0), reason: result.stderr.toString());
    });
  });
}
