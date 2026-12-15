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
import 'dart:convert';
import 'dart:io';

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

import 'test_helpers.dart';

/// Helper that runs [runCli] while capturing [stdout] and [stderr].
Future<({int exitCode, String stdout, String stderr})> _captureCli(
  List<String> args,
) async {
  final stdoutBuf = StringBuffer();
  final stderrBuf = StringBuffer();

  final int exitCode = await runCli(args, stdout: stdoutBuf, stderr: stderrBuf);

  return (
    exitCode: exitCode,
    stdout: stdoutBuf.toString(),
    stderr: stderrBuf.toString(),
  );
}

void main() {
  final String repoRoot = findRepoRoot();
  final String minimalCatalogPath = p.join(
    repoRoot,
    'dart/a2ui_cli/test/fixtures/catalogs/minimal.json',
  );

  group('A2UI CLI Command & Option Parsing (cli_test.dart)', () {
    test('displays top-level help with --help and -h', () async {
      for (final flag in ['--help', '-h']) {
        final ({int exitCode, String stdout, String stderr}) result =
            await _captureCli([flag]);
        expect(result.exitCode, equals(0));
        expect(result.stdout, contains('codegen'));
        expect(result.stdout, contains('A2UI CLI'));
      }
    });

    test('displays codegen command help with codegen --help', () async {
      final ({int exitCode, String stdout, String stderr}) result =
          await _captureCli(['codegen', '--help']);
      expect(result.exitCode, equals(0));
      expect(result.stdout, contains('--catalog'));
      expect(result.stdout, contains('--out'));
    });

    test('outputs current version with --version and -v', () async {
      for (final flag in ['--version', '-v']) {
        final ({int exitCode, String stdout, String stderr}) result =
            await _captureCli([flag]);
        expect(result.exitCode, equals(0));
        expect(result.stdout.trim(), equals('0.6.0'));
      }
    });

    test('honors -DCLI_VERSION compile-time override', () {
      final ProcessResult result = Process.runSync(dartExecutable, [
        'run',
        '-DCLI_VERSION=9.9.9-test',
        'bin/a2ui.dart',
        '--version',
      ], workingDirectory: p.join(repoRoot, 'dart', 'a2ui_cli'));
      expect(result.exitCode, equals(0), reason: result.stderr.toString());
      expect(result.stdout.toString().trim(), equals('9.9.9-test'));
    });

    test(
      'succeeds with exit code 0 on supported v1.0 catalog versions',
      () async {
        final Directory tmpDir = Directory.systemTemp.createTempSync(
          'cli-test-v1-',
        );
        try {
          for (final (int i, String version) in [
            '1.0',
            'v1.0',
            '1.0.0',
            '1.0.0-rc.1',
          ].indexed) {
            final catalogId = 'test_v1_$i';
            final v1File = File(p.join(tmpDir.path, '$catalogId.json'))
              ..writeAsStringSync(
                jsonEncode(<String, Object?>{
                  'catalogId': catalogId,
                  'protocolVersion': version,
                  'components': <String, Object?>{},
                }),
              );
            final ({int exitCode, String stdout, String stderr}) result =
                await _captureCli([
                  'codegen',
                  '-c',
                  v1File.path,
                  '-o',
                  tmpDir.path,
                ]);
            expect(result.exitCode, equals(0), reason: 'version=$version');
            expect(result.stdout, contains('Successfully generated'));
            expect(
              File(p.join(tmpDir.path, '$catalogId.py')).readAsStringSync(),
              contains('from a2ui.builder.v1_0 import ('),
            );
          }
        } finally {
          tmpDir.deleteSync(recursive: true);
        }
      },
    );

    test(
      'fails with exit code 1 on unsupported catalog versions (v0.8, 1.1, 2.0)',
      () async {
        final Directory tmpDir = Directory.systemTemp.createTempSync(
          'cli-test-unsupported-',
        );
        try {
          for (final version in ['v0.8', '1.1', '2.0']) {
            final badFile = File(p.join(tmpDir.path, 'bad_catalog.json'))
              ..writeAsStringSync(
                jsonEncode(<String, Object?>{
                  'catalogId': 'test_unsupported',
                  'protocolVersion': version,
                  'components': <String, Object?>{},
                }),
              );
            final ({int exitCode, String stdout, String stderr}) result =
                await _captureCli([
                  'codegen',
                  '-c',
                  badFile.path,
                  '-o',
                  tmpDir.path,
                ]);
            expect(result.exitCode, equals(1), reason: 'version=$version');
            expect(
              result.stderr,
              contains('Unsupported catalog protocol version'),
              reason: 'version=$version',
            );
          }
        } finally {
          tmpDir.deleteSync(recursive: true);
        }
      },
    );

    test('generates code successfully using long flags', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-long-',
      );
      try {
        final int exitCode = await runCli([
          'codegen',
          '--catalog',
          minimalCatalogPath,
          '--out',
          tmpDir.path,
        ]);
        expect(exitCode, equals(0));
        expect(
          File(p.join(tmpDir.path, 'minimal_catalog.py')).existsSync(),
          isTrue,
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('generates code successfully using short flags (-c and -o)', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-short-',
      );
      try {
        final int exitCode = await runCli([
          'codegen',
          '-c',
          minimalCatalogPath,
          '-o',
          tmpDir.path,
        ]);
        expect(exitCode, equals(0));
        expect(
          File(p.join(tmpDir.path, 'minimal_catalog.py')).existsSync(),
          isTrue,
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('supports GNU-style --option=value syntax', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-gnu-',
      );
      try {
        final int exitCode = await runCli([
          'codegen',
          '--catalog=$minimalCatalogPath',
          '--out=${tmpDir.path}',
          '--lang=python',
        ]);
        expect(exitCode, equals(0));
        expect(
          File(p.join(tmpDir.path, 'minimal_catalog.py')).existsSync(),
          isTrue,
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('supports writing directly to an output file', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-file-',
      );
      try {
        final outFile = File(p.join(tmpDir.path, 'custom_output.py'));
        final int exitCode = await runCli([
          'codegen',
          '-c',
          minimalCatalogPath,
          '-o',
          outFile.path,
        ]);
        expect(exitCode, equals(0));
        expect(outFile.existsSync(), isTrue);
        expect(
          outFile.readAsStringSync(),
          contains('class Heading(ComponentBuilderNode):'),
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test(
      'fails with exit code 64 when required --catalog is missing',
      () async {
        final Directory tmpDir = Directory.systemTemp.createTempSync(
          'cli-test-nocat-',
        );
        try {
          final ({int exitCode, String stderr, String stdout}) result =
              await _captureCli(['codegen', '--out', tmpDir.path]);
          expect(result.exitCode, equals(64));
          expect(result.stderr, contains('Option catalog is mandatory.'));
        } finally {
          tmpDir.deleteSync(recursive: true);
        }
      },
    );

    test('fails with exit code 64 when required --out is missing', () async {
      final ({int exitCode, String stderr, String stdout}) result =
          await _captureCli(['codegen', '--catalog', minimalCatalogPath]);
      expect(result.exitCode, equals(64));
      expect(result.stderr, contains('Option out is mandatory.'));
    });

    test(
      'fails with exit code 64 when lint required --catalog is missing',
      () async {
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli(['lint']);
        expect(result.exitCode, equals(64));
        expect(result.stderr, contains('Option catalog is mandatory.'));
      },
    );

    test('fails with exit code 1 when catalog file does not exist', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-nonexist-',
      );
      try {
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              'nonexistent_file_path.json',
              '-o',
              tmpDir.path,
            ]);
        expect(result.exitCode, equals(1));
        expect(result.stderr, contains('Catalog file not found at'));
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('fails with exit code 1 on malformed JSON catalog', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-badjson-',
      );
      try {
        final badJsonFile = File(p.join(tmpDir.path, 'malformed.json'))
          ..writeAsStringSync('{ invalid_json: [');
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              badJsonFile.path,
              '-o',
              tmpDir.path,
            ]);
        expect(result.exitCode, equals(1));
        expect(
          result.stderr,
          contains('Error reading or parsing catalog JSON'),
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('fails with exit code 1 on unsupported target language', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-lang-',
      );
      try {
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              minimalCatalogPath,
              '-o',
              tmpDir.path,
              '--lang',
              'dart',
            ]);
        expect(result.exitCode, equals(1));
        expect(result.stderr, contains('Unsupported target language: dart'));
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('fails with exit code 64 on unknown option', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-unknown-',
      );
      try {
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              minimalCatalogPath,
              '-o',
              tmpDir.path,
              '--unknown-flag',
            ]);
        expect(result.exitCode, equals(64));
        expect(
          result.stderr,
          contains("error: unknown option '--unknown-flag'"),
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('prints the stack trace and where to report an unexpected '
        'exception', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-unexpected-',
      );
      try {
        final stderrBuf = StringBuffer();
        final int exitCode = await runCli(
          ['codegen', '-c', minimalCatalogPath, '-o', tmpDir.path],
          stdout: ThrowingSink(),
          stderr: stderrBuf,
        );
        final stderr = stderrBuf.toString();
        expect(exitCode, equals(1));
        expect(stderr, startsWith('Error: Bad state: sink is broken\n#0 '));
        expect(
          stderr,
          contains('package:a2ui_cli/src/commands/codegen_command.dart'),
        );
        expect(
          stderr,
          endsWith(
            'This is a bug in the A2UI CLI ($packageVersion). Please report '
            'it, with the output above, at:\n'
            'https://github.com/a2ui-project/a2ui/issues/new/choose\n',
          ),
        );
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test(
      'treats RangeError inside a command as an unexpected exception',
      () async {
        final Directory tmpDir = Directory.systemTemp.createTempSync(
          'cli-test-range-error-',
        );
        try {
          final stderrBuf = StringBuffer();
          final int exitCode = await runCli(
            ['codegen', '-c', minimalCatalogPath, '-o', tmpDir.path],
            stdout: ThrowingSink(RangeError.index(5, const <int>[])),
            stderr: stderrBuf,
          );
          final stderr = stderrBuf.toString();
          expect(exitCode, equals(1));
          expect(stderr, contains('RangeError'));
          expect(stderr, contains('This is a bug in the A2UI CLI'));
        } finally {
          tmpDir.deleteSync(recursive: true);
        }
      },
    );

    test('prints only the message for a catalog that fails to load', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-invalid-catalog-',
      );
      try {
        final catalogFile = File(p.join(tmpDir.path, 'no_id.json'))
          ..writeAsStringSync(
            jsonEncode(<String, Object?>{
              'protocolVersion': 'v0.9.1',
              'components': <String, Object?>{},
            }),
          );
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              catalogFile.path,
              '-o',
              tmpDir.path,
            ]);
        expect(result.exitCode, equals(1));
        expect(result.stderr, startsWith('Error: A2uiCatalogError'));
        expect(result.stderr.trimRight().split('\n'), hasLength(1));
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('prints only the message when a catalog property has the wrong value '
        'type', () async {
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'cli-test-bad-type-catalog-',
      );
      try {
        final catalog = jsonDecode(
          File(minimalCatalogPath).readAsStringSync(),
        ) as Map<String, Object?>;
        final components = catalog['components']! as Map<String, Object?>;
        final firstComponent = components.values.first! as Map<String, Object?>;
        final properties =
            firstComponent['properties']! as Map<String, Object?>;
        final firstProp = properties.values.first! as Map<String, Object?>;
        firstProp['description'] = 5;
        final catalogFile = File(p.join(tmpDir.path, 'bad_type.json'))
          ..writeAsStringSync(jsonEncode(catalog));
        final ({int exitCode, String stderr, String stdout}) result =
            await _captureCli([
              'codegen',
              '-c',
              catalogFile.path,
              '-o',
              tmpDir.path,
            ]);
        expect(result.exitCode, equals(1));
        expect(result.stderr, startsWith('Error: Invalid catalog schema:'));
        expect(result.stderr, isNot(contains('This is a bug')));
        expect(result.stderr.trimRight().split('\n'), hasLength(1));
      } finally {
        tmpDir.deleteSync(recursive: true);
      }
    });
  });

  group('Compile Tool (tool/compile.dart)', () {
    test('displays usage information with --help and -h', () {
      final String compileScript = p.join(
        repoRoot,
        'dart',
        'a2ui_cli',
        'tool',
        'compile.dart',
      );
      for (final flag in ['--help', '-h']) {
        final ProcessResult result = Process.runSync(dartExecutable, [
          compileScript,
          flag,
        ]);
        expect(result.exitCode, equals(0));
        expect(result.stdout, contains('Usage: dart tool/compile.dart'));
        expect(result.stdout, contains('--target'));
        expect(result.stdout, contains('--version'));
        expect(result.stdout, contains('--output'));
      }
    });

    test('exits with code 64 on unknown flag', () {
      final String compileScript = p.join(
        repoRoot,
        'dart',
        'a2ui_cli',
        'tool',
        'compile.dart',
      );
      final ProcessResult result = Process.runSync(dartExecutable, [
        compileScript,
        '--invalid-option',
      ]);
      expect(result.exitCode, equals(64));
      expect(
        result.stderr,
        contains('Could not find an option named "--invalid-option"'),
      );
    });

    test('exits with code 64 on target mismatch', () {
      final String compileScript = p.join(
        repoRoot,
        'dart',
        'a2ui_cli',
        'tool',
        'compile.dart',
      );
      final ProcessResult result = Process.runSync(dartExecutable, [
        compileScript,
        '--target',
        'nonexistent-arch',
      ]);
      expect(result.exitCode, equals(64));
      expect(result.stderr, contains('does not match host'));
    });
  });
}
