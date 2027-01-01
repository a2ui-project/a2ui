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

void main() {
  group('default bundled verifier cases', () {
    final List<VerifierCase> cases = loadVerifierCases(defaultVerifierBundle());

    test('loads exact expected counts across e2e and error_responses', () {
      final List<VerifierCase> e2e = cases
          .where((c) => c.kind == VerifierCaseKind.e2eScenario)
          .toList();
      final List<VerifierCase> probes = cases
          .where((c) => c.kind == VerifierCaseKind.errorProbe)
          .toList();
      final List<VerifierCase> runnableProbes = probes
          .where((c) => !c.isSkipped)
          .toList();
      final List<VerifierCase> skippedProbes = probes
          .where((c) => c.isSkipped)
          .toList();

      expect(cases.length, equals(28));
      expect(e2e.length, equals(4));
      expect(e2e.where((c) => c.isSkipped), isEmpty);
      expect(e2e.where((c) => c.mode == VerifierMode.auto).map((c) => c.name), [
        'missing_surface_error',
      ]);
      expect(
        e2e.where((c) => c.mode == VerifierMode.interactive).length,
        equals(3),
      );
      expect(probes.length, equals(24));
      expect(runnableProbes.length, equals(18));
      expect(skippedProbes.length, equals(6));
      for (final skipped in skippedProbes) {
        expect(skipped.skipReason?.trim(), isNotEmpty, reason: skipped.name);
      }
      expect(runnableProbes.where((c) => c.strictMode).length, equals(5));
    });

    test('computes probe cleanup surfaces only for pre-failure creates', () {
      final byName = <String, VerifierCase>{
        for (final VerifierCase c in cases) c.name: c,
      };
      expect(
        byName['test_error_response_create_surface_unknown_catalog_id']!
            .probeCleanupSurfaceIds,
        isEmpty,
      );
      expect(
        byName['test_error_response_create_surface_duplicate_surface_id']!
            .probeCleanupSurfaceIds,
        equals(const <String>['main']),
      );
      expect(
        byName['test_error_response_update_components_invalid_property_type']!
            .probeCleanupSurfaceIds,
        equals(const <String>['main']),
      );
      expect(
        byName['test_error_response_call_renderer_function_missing_call_function']!
            .probeCleanupSurfaceIds,
        isEmpty,
      );
    });

    test(
      'selectVerifierCases filters by mode and scenario and rejects unknown',
      () {
        expect(
          selectVerifierCases(cases, mode: VerifierMode.interactive).length,
          equals(3),
        );
        expect(
          selectVerifierCases(
            cases,
            scenarioNames: const <String>['login_form_action'],
          ).map((c) => c.name),
          equals(const <String>['login_form_action']),
        );
        expect(
          () => selectVerifierCases(
            cases,
            scenarioNames: const <String>['does_not_exist'],
          ),
          throwsArgumentError,
        );
      },
    );
  });

  group('loadVerifierBundleFromDirectory and YAML edge cases', () {
    late Directory tmpDir;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('verifier-loader-test-');
    });

    tearDown(() {
      if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
    });

    test('throws FileSystemException when directory does not exist', () {
      expect(
        () => loadVerifierBundleFromDirectory(p.join(tmpDir.path, 'missing')),
        throwsA(isA<FileSystemException>()),
      );
    });

    test('scans recursively, keeps YAML 1.2 strings, and skips v0.9 and multi-prompt scenarios', () {
      Directory(p.join(tmpDir.path, 'v0_9_1')).createSync();
      File(p.join(tmpDir.path, 's1.yaml')).writeAsStringSync('''
- name: single_prompt
  action: e2e_scenario
  protocolVersion: "1.0"
  turns:
    - userText: yes
      expectWire:
        - text: hi
- name: multi_prompt
  action: e2e_scenario
  protocolVersion: "1.0"
  turns:
    - userText: first
      expectWire:
        - text: hi
    - userText: follow up
      expectWire:
        - text: bye
''');
      File(p.join(tmpDir.path, 'v0_9_1', 's1.yaml')).writeAsStringSync('''
- name: single_prompt_v0_9_1
  action: e2e_scenario
  protocolVersion: "v0.9"
  turns:
    - userText: yes
      expectWire:
        - text: old
''');
      final VerifierBundle bundle = loadVerifierBundleFromDirectory(
        tmpDir.path,
      );
      final List<VerifierCase> loaded = loadVerifierCases(bundle);
      final byName = <String, VerifierCase>{
        for (final VerifierCase c in loaded) c.name: c,
      };
      // YAML 1.2 keeps unquoted `yes` as a String rather than a boolean.
      expect(byName['single_prompt']!.openingText, equals('yes'));
      expect(byName['single_prompt']!.isSkipped, isFalse);
      expect(byName['multi_prompt']!.isSkipped, isTrue);
      expect(byName['multi_prompt']!.skipReason, contains('Multi-prompt'));
      expect(byName['single_prompt_v0_9_1']!.suite, equals('v0_9_1/s1.yaml'));
      expect(byName['single_prompt_v0_9_1']!.isSkipped, isTrue);
    });

    test('rejects duplicate case names and non-string map keys', () {
      File(p.join(tmpDir.path, 'a.yaml')).writeAsStringSync('''
- name: dup
  action: e2e_scenario
  protocolVersion: "1.0"
  turns:
    - userText: hi
      expectWire: []
''');
      File(p.join(tmpDir.path, 'b.yaml')).writeAsStringSync('''
- name: dup
  action: e2e_scenario
  protocolVersion: "1.0"
  turns:
    - userText: hi2
      expectWire: []
''');
      expect(
        () => loadVerifierCases(loadVerifierBundleFromDirectory(tmpDir.path)),
        throwsFormatException,
      );

      final Directory keyDir = Directory.systemTemp.createTempSync(
        'verifier-key-test-',
      );
      try {
        File(p.join(keyDir.path, 'bad.yaml')).writeAsStringSync('''
- name: bad
  action: e2e_scenario
  protocolVersion: "1.0"
  123: nope
''');
        expect(
          () => loadVerifierCases(loadVerifierBundleFromDirectory(keyDir.path)),
          throwsFormatException,
        );
      } finally {
        keyDir.deleteSync(recursive: true);
      }
    });
  });
}
