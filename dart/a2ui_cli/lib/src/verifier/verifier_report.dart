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
import 'dart:io';

import 'package:path/path.dart' as p;

import 'verifier_case.dart';

/// Formats a concise human-readable terminal summary of [report].
String formatVerifierReportSummary(VerifierReport report) {
  final VerifierSummary s = report.summary;
  final buffer = StringBuffer()
    ..writeln(
      'A2UI v${report.protocolVersion} verification summary: '
      '${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped, '
      '${s.pending} pending, ${s.unrun} unrun.',
    )
    ..writeln(
      'Handshake checks: ${s.handshakePassed} passed, '
      '${s.handshakeFailed} failed, ${s.handshakeUnrun} unrun.',
    );

  for (final HandshakeCheckResult check in report.handshake) {
    if (check.status == HandshakeCheckStatus.failed) {
      buffer.writeln('  FAIL ${check.id}: ${check.details.join('; ')}');
    }
  }
  for (final VerifierCaseResult result in report.cases) {
    if (result.status == VerifierCaseStatus.failed) {
      final tag = result.strictMode ? ' [strictMode]' : '';
      buffer.writeln(
        '  FAIL ${result.name}$tag: ${result.failures.join('; ')}',
      );
    }
  }
  for (final UnexpectedEnvelopeRecord record in report.unexpectedEnvelopes) {
    buffer.writeln('  UNEXPECTED (${record.contextId}): ${record.reason}');
  }
  for (final String warning in report.warnings) {
    buffer.writeln('  WARN: $warning');
  }
  return buffer.toString();
}

/// Writes [report] as pretty-printed JSON to [filePath], creating parent
/// directories when absent.
void writeVerifierReportJson(String filePath, VerifierReport report) {
  final file = File(filePath);
  file.parent.createSync(recursive: true);
  const encoder = JsonEncoder.withIndent('  ');
  file.writeAsStringSync('${encoder.convert(report.toJson())}\n');
}

/// Writes executed-case manifest JSONL records matching
/// `conformance/executed_case_manifest.schema.json` to
/// `<manifestDir>/<harness>.jsonl`, overwriting any prior file.
///
/// Only conformance-backed cases with status `passed`, `failed`, or `skipped`
/// are written; untouched `unrun` cases and built-in handshake checks are
/// omitted.
File writeVerifierManifestJsonl({
  required String manifestDir,
  required String harness,
  required VerifierReport report,
}) {
  final dir = Directory(manifestDir)..createSync(recursive: true);
  final file = File(p.join(dir.path, '$harness.jsonl'));
  final seen = <(String, String)>{};
  final buffer = StringBuffer();
  for (final VerifierCaseResult result in report.cases) {
    if (!result.status.isManifestRecordable) continue;
    if (!seen.add((result.suite, result.name))) continue;
    final record = <String, Object?>{
      'harness': harness,
      'suite': result.suite,
      'case': result.name,
      'status': result.status.name,
      if (result.status == VerifierCaseStatus.skipped) 'reason': ?result.reason,
    };
    buffer.writeln(jsonEncode(record));
  }
  file.writeAsStringSync(buffer.toString());
  return file;
}
