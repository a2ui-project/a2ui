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

import 'package:test/test.dart';
import 'package:yaml/yaml.dart';

Directory _packageRoot() {
  Directory dir = Directory.current.absolute;
  if (File('${dir.path}/pubspec.yaml').existsSync() &&
      Directory('${dir.path}/lib').existsSync()) {
    return dir;
  }
  final nested = Directory('${dir.path}/dart/a2ui_agent_experimental');
  if (nested.existsSync()) return nested;
  throw StateError('Could not locate dart/a2ui_agent_experimental');
}

void main() {
  final Directory root = _packageRoot();

  test('imports only public facades of a2ui_core and a2ui_agent', () {
    final forbidden = RegExp(
      r'''import\s+['"]package:(?:a2ui_core|a2ui_agent)/src/''',
    );
    final violations = <String>[];
    for (final subDirName in const ['lib', 'test']) {
      final subDir = Directory('${root.path}/$subDirName');
      for (final FileSystemEntity entity in subDir.listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        final String content = entity.readAsStringSync();
        if (forbidden.hasMatch(content)) {
          violations.add(entity.path);
        }
      }
    }
    expect(
      violations,
      isEmpty,
      reason: 'Deep imports from a2ui_core/src or a2ui_agent/src are forbidden',
    );
  });

  test('tests import only the public facade of this package', () {
    final forbidden = RegExp(
      r'''import\s+['"]package:a2ui_agent_experimental/src/''',
    );
    final violations = <String>[
      for (final FileSystemEntity entity in Directory(
        '${root.path}/test',
      ).listSync(recursive: true))
        if (entity is File &&
            entity.path.endsWith('.dart') &&
            forbidden.hasMatch(entity.readAsStringSync()))
          entity.path,
    ];
    expect(
      violations,
      isEmpty,
      reason: 'Tests must not deep-import a2ui_agent_experimental/src',
    );
  });

  test('pubspec.yaml has zero HTTP or framework dependencies', () {
    final pubspec = loadYaml(
      File('${root.path}/pubspec.yaml').readAsStringSync(),
    ) as YamlMap;
    expect(pubspec['publish_to'], 'none');
    final Set<String> deps = (pubspec['dependencies'] as YamlMap).keys
        .map((Object? k) => k.toString())
        .toSet();
    expect(deps, equals({'a2ui_core', 'a2ui_agent', 'meta'}));
  });
}
