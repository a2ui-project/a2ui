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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

import 'conformance_harness.dart';

const Set<String> _knownCaseKeys = {...caseMetadataKeys, 'expect', 'input'};

/// Runs the shared suite `conformance/core/thinking.yaml` against
/// [removeA2uiThinking].
void main() {
  final List<ConformanceTestCase> cases = loadConformanceSuite(
    'core/thinking.yaml',
  );

  group('conformance core/thinking.yaml', () {
    test('suite has cases', () => expect(cases, isNotEmpty));

    runConformanceSuite(cases, _runCase, suite: 'core/thinking.yaml');
  });
}

void _runCase(ConformanceTestCase testCase) {
  assertKnownKeys(testCase, _knownCaseKeys, 'case:remove_a2ui_thinking');
  expect(testCase['action'], 'remove_a2ui_thinking');
  expect(removeA2uiThinking(testCase['input']! as String), testCase['expect']);
}
