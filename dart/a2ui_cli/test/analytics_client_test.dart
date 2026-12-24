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
import 'dart:math';

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:a2ui_cli/src/analytics/analytics_client.dart';
import 'package:a2ui_cli/src/analytics/analytics_event.dart';
import 'package:a2ui_cli/src/analytics/analytics_state.dart';
import 'package:a2ui_cli/src/analytics/analytics_transport.dart';
import 'package:a2ui_cli/src/cli.dart' show runCliWithAnalytics;
import 'package:a2ui_cli/src/commands/lint_command.dart' show createLintCommand;
import 'package:args/command_runner.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

import 'analytics_payload_validator.dart';
import 'test_helpers.dart';

final class _RecordingTransport implements AnalyticsTransport {
  final List<Map<String, Object?>> payloads = <Map<String, Object?>>[];
  bool closed = false;
  Future<void> Function(Map<String, Object?> payload)? onSend;

  @override
  Future<void> send(Map<String, Object?> payload) async {
    payloads.add(payload);
    final Future<void> Function(Map<String, Object?>)? handler = onSend;
    if (handler != null) {
      await handler(payload);
    }
  }

  @override
  void close() {
    closed = true;
  }
}

bool _isRunningAsRoot() {
  if (Platform.isWindows) {
    return false;
  }
  try {
    final ProcessResult result = Process.runSync('id', const <String>['-u']);
    return result.exitCode == 0 && result.stdout.toString().trim() == '0';
  } on ProcessException {
    return false;
  }
}

Map<String, Object?> _firstEvent(Map<String, Object?> payload) {
  final events = payload['events']! as List<Object?>;
  return events.single! as Map<String, Object?>;
}

Map<String, Object?> _firstParams(Map<String, Object?> payload) {
  return _firstEvent(payload)['params']! as Map<String, Object?>;
}

void main() {
  final String repoRoot = findRepoRoot();
  final String minimalCatalogPath = p.join(
    repoRoot,
    'dart/a2ui_cli/test/fixtures/catalogs/minimal.json',
  );

  group('No-op cases', () {
    late Directory tmpHome;
    late _RecordingTransport transport;

    setUp(() {
      tmpHome = Directory.systemTemp.createTempSync('a2ui-analytics-noop-');
      transport = _RecordingTransport();
    });

    tearDown(() {
      if (tmpHome.existsSync()) {
        tmpHome.deleteSync(recursive: true);
      }
    });

    test('default build with empty credentials is a no-op', () async {
      final Analytics analytics = createCliAnalytics(
        environment: <String, String>{'HOME': tmpHome.path},
        isWindows: false,
        transport: transport,
      );
      expect(analytics, isA<NoOpAnalytics>());
      expect(analytics.okToSend, isFalse);
      expect(analytics.shouldShowNotice, isFalse);

      final out = StringBuffer();
      final err = StringBuffer();
      final int code = await runCliWithAnalytics(
        <String>['lint', '--catalog', minimalCatalogPath],
        stdout: out,
        stderr: err,
        analytics: analytics,
      );
      await analytics.close();

      expect(code, equals(0));
      expect(err.toString(), isEmpty);
      expect(transport.payloads, isEmpty);
      expect(Directory(p.join(tmpHome.path, '.a2ui')).existsSync(), isFalse);
    });

    test('enable and disable on unconfigured build save preference and note '
        'that this build never sends usage data', () async {
      final Analytics analytics = createCliAnalytics(
        environment: <String, String>{'HOME': tmpHome.path},
        isWindows: false,
        transport: transport,
      );
      final store = AnalyticsStateStore(
        Directory(p.join(tmpHome.path, '.a2ui')),
      );

      final disableOut = StringBuffer();
      final disableErr = StringBuffer();
      final int disableCode = await runCliWithAnalytics(
        const <String>['--disable-analytics'],
        stdout: disableOut,
        stderr: disableErr,
        analytics: analytics,
      );
      expect(disableCode, equals(0));
      expect(disableOut.toString(), contains('never sends usage data'));
      expect(disableOut.toString(), isNot(contains('deleted')));
      expect(disableErr.toString(), isEmpty);
      expect(store.read()!.enabled, isFalse);
      expect(store.readSession(), isNull);
      expect(transport.payloads, isEmpty);

      final enableOut = StringBuffer();
      final enableErr = StringBuffer();
      final int enableCode = await runCliWithAnalytics(
        const <String>['--enable-analytics'],
        stdout: enableOut,
        stderr: enableErr,
        analytics: analytics,
      );
      await analytics.close();

      expect(enableCode, equals(0));
      expect(enableOut.toString(), contains('never sends usage data'));
      expect(enableErr.toString(), isEmpty);
      expect(store.read()!.enabled, isTrue);
      expect(store.read()!.noticeVersion, equals(0));
      expect(store.readSession(), isNull);
      expect(transport.payloads, isEmpty);
    });

    test('partial credentials result in a no-op', () {
      final Analytics missingSecret = createCliAnalytics(
        environment: <String, String>{'HOME': tmpHome.path},
        isWindows: false,
        measurementId: 'test-id',
        apiSecret: '',
        transport: transport,
      );
      final Analytics missingId = createCliAnalytics(
        environment: <String, String>{'HOME': tmpHome.path},
        isWindows: false,
        measurementId: '',
        apiSecret: 'test-secret',
        transport: transport,
      );
      expect(missingSecret, isA<NoOpAnalytics>());
      expect(missingId, isA<NoOpAnalytics>());
    });

    test(
      'suppresses notice and sends on CI, env vars, and --suppress-analytics',
      () async {
        final cases =
            <({List<String> args, Map<String, String> env, String label})>[
              (
                args: <String>['lint', '--catalog', minimalCatalogPath],
                env: <String, String>{'HOME': tmpHome.path, 'CI': 'true'},
                label: 'CI=true',
              ),
              (
                args: <String>['lint', '--catalog', minimalCatalogPath],
                env: <String, String>{
                  'HOME': tmpHome.path,
                  'GITHUB_ACTIONS': 'true',
                  'CLAUDECODE': '1',
                },
                label: 'GITHUB_ACTIONS with AI agent',
              ),
              (
                args: <String>['lint', '--catalog', minimalCatalogPath],
                env: <String, String>{
                  'HOME': tmpHome.path,
                  'A2UI_DISABLE_ANALYTICS': '1',
                },
                label: 'A2UI_DISABLE_ANALYTICS=1',
              ),
              (
                args: <String>['lint', '--catalog', minimalCatalogPath],
                env: <String, String>{
                  'HOME': tmpHome.path,
                  'DO_NOT_TRACK': '1',
                },
                label: 'DO_NOT_TRACK=1',
              ),
              (
                args: <String>[
                  '--suppress-analytics',
                  'lint',
                  '--catalog',
                  minimalCatalogPath,
                ],
                env: <String, String>{'HOME': tmpHome.path},
                label: '--suppress-analytics before subcommand',
              ),
              (
                args: <String>[
                  'lint',
                  '--catalog',
                  minimalCatalogPath,
                  '--suppress-analytics',
                ],
                env: <String, String>{'HOME': tmpHome.path},
                label: '--suppress-analytics after subcommand',
              ),
            ];

        for (final testCase in cases) {
          final Analytics analytics = createCliAnalytics(
            args: testCase.args,
            environment: testCase.env,
            isWindows: false,
            measurementId: 'test-id',
            apiSecret: 'test-secret',
            transport: transport,
          );
          final out = StringBuffer();
          final err = StringBuffer();
          final int code = await runCliWithAnalytics(
            testCase.args,
            stdout: out,
            stderr: err,
            analytics: analytics,
          );
          await analytics.close();

          expect(code, equals(0), reason: testCase.label);
          expect(err.toString(), isEmpty, reason: testCase.label);
          expect(transport.payloads, isEmpty, reason: testCase.label);
          expect(
            Directory(p.join(tmpHome.path, '.a2ui')).existsSync(),
            isFalse,
            reason: testCase.label,
          );
        }
      },
    );

    test('suppresses notice and sends when home directory is missing or unwritable', () async {
      final Analytics missingHome = createCliAnalytics(
        environment: const <String, String>{},
        isWindows: false,
        measurementId: 'test-id',
        apiSecret: 'test-secret',
        transport: transport,
      );
      expect(missingHome, isA<NoOpAnalytics>());

      final blockingFile = File(p.join(tmpHome.path, 'file-as-home'))
        ..writeAsStringSync('x');
      final Analytics unwritable = createCliAnalytics(
        environment: const <String, String>{},
        isWindows: false,
        stderrHasTerminal: true,
        measurementId: 'test-id',
        apiSecret: 'test-secret',
        stateDirectory: Directory(p.join(blockingFile.path, '.a2ui')),
        transport: transport,
      );
      final out = StringBuffer();
      final err = StringBuffer();
      final int code = await runCliWithAnalytics(
        <String>['lint', '--catalog', minimalCatalogPath],
        stdout: out,
        stderr: err,
        analytics: unwritable,
      );
      await unwritable.close();

      expect(code, equals(0));
      expect(err.toString(), isEmpty);
      expect(transport.payloads, isEmpty);
    });

    test(
      'sends nothing and prints no notice when HOME is read-only',
      () async {
        final Directory roHome = Directory.systemTemp.createTempSync(
          'a2ui-ro-home-',
        );
        try {
          final ProcessResult chmod = Process.runSync('chmod', <String>[
            '555',
            roHome.path,
          ]);
          expect(chmod.exitCode, equals(0));

          final Analytics analytics = createCliAnalytics(
            environment: <String, String>{'HOME': roHome.path},
            isWindows: false,
            stderrHasTerminal: true,
            measurementId: 'test-measurement-id',
            apiSecret: 'test-api-secret',
            transport: transport,
          );
          final out = StringBuffer();
          final err = StringBuffer();
          final int code = await runCliWithAnalytics(
            <String>['lint', '--catalog', minimalCatalogPath],
            stdout: out,
            stderr: err,
            analytics: analytics,
          );
          await analytics.close();

          expect(code, equals(0));
          expect(err.toString(), isEmpty);
          expect(transport.payloads, isEmpty);
        } finally {
          Process.runSync('chmod', <String>['755', roHome.path]);
          if (roHome.existsSync()) {
            roHome.deleteSync(recursive: true);
          }
        }
      },
      skip: Platform.isWindows
          ? 'POSIX directory permissions are not supported on Windows'
          : _isRunningAsRoot()
          ? 'root bypasses read-only directory permissions'
          : false,
    );
  });

  group('AnalyticsClient end-to-end with fake transport', () {
    late Directory tmpDir;
    late Directory stateDir;
    late _RecordingTransport transport;
    late DateTime now;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('a2ui-analytics-e2e-');
      stateDir = Directory(p.join(tmpDir.path, '.a2ui'));
      transport = _RecordingTransport();
      now = DateTime.utc(2026, 12, 7, 12);
    });

    tearDown(() {
      if (tmpDir.existsSync()) {
        tmpDir.deleteSync(recursive: true);
      }
    });

    Analytics buildClient({
      List<String> args = const <String>[],
      Map<String, String> environment = const <String, String>{},
      bool interactive = false,
      bool stderrHasTerminal = true,
      int randomSeed = 7,
      AnalyticsTransport? overrideTransport,
    }) {
      return createCliAnalytics(
        args: args,
        environment: environment,
        measurementId: 'test-measurement-id',
        apiSecret: 'test-api-secret',
        cliVersion: '0.6.0',
        installChannel: 'release_binary',
        isInteractive: interactive,
        stderrHasTerminal: stderrHasTerminal,
        os: OperatingSystem.linux,
        arch: CpuArchitecture.x64,
        stateDirectory: stateDir,
        transport: overrideTransport ?? transport,
        clock: () => now,
        random: Random(randomSeed),
      );
    }

    Future<({int exitCode, String stdout, String stderr})> invoke(
      List<String> args, {
      Map<String, String> environment = const <String, String>{},
      bool interactive = false,
      bool stderrHasTerminal = true,
      int randomSeed = 7,
      AnalyticsTransport? overrideTransport,
    }) async {
      final out = StringBuffer();
      final err = StringBuffer();
      final Analytics analytics = buildClient(
        args: args,
        environment: environment,
        interactive: interactive,
        stderrHasTerminal: stderrHasTerminal,
        randomSeed: randomSeed,
        overrideTransport: overrideTransport,
      );
      try {
        final int code = await runCliWithAnalytics(
          args,
          stdout: out,
          stderr: err,
          analytics: analytics,
        );
        return (exitCode: code, stdout: out.toString(), stderr: err.toString());
      } finally {
        await analytics.close();
      }
    }

    test('first run shows notice on stderr and sends nothing; second run sends '
        'command_finished with all required fields', () async {
      final ({int exitCode, String stderr, String stdout}) run1 = await invoke(
        <String>['lint', '--catalog', minimalCatalogPath],
      );
      expect(run1.exitCode, equals(0));
      expect(run1.stdout, isEmpty);
      expect(
        run1.stderr,
        contains('Telemetry is not sent on the very first run'),
      );
      expect(run1.stderr, contains('a2ui --disable-analytics'));
      expect(transport.payloads, isEmpty);

      final store = AnalyticsStateStore(stateDir);
      final AnalyticsState afterRun1 = store.read()!;
      expect(afterRun1.enabled, isTrue);
      expect(afterRun1.noticeVersion, equals(currentAnalyticsNoticeVersion));
      expect(store.readSession(), isNull);

      now = now.add(const Duration(seconds: 5));
      final ({int exitCode, String stderr, String stdout}) run2 = await invoke(
        <String>['lint', '--fatal-warnings', '--catalog', minimalCatalogPath],
        environment: const <String, String>{'CLAUDECODE': '1'},
        interactive: true,
      );
      expect(run2.exitCode, equals(0));
      expect(run2.stderr, isEmpty);
      expect(transport.payloads, hasLength(1));

      final Map<String, Object?> payload = transport.payloads.single;
      validateAnalyticsPayload(payload);

      final AnalyticsSession? afterRun2 = store.readSession();
      expect(afterRun2, isNotNull);
      expect(payload['client_id'], equals(afterRun2!.clientId));

      final Map<String, Object?> event = _firstEvent(payload);
      expect(event['name'], equals('command_finished'));

      final Map<String, Object?> params = _firstParams(payload);
      expect(params['command'], equals('lint'));
      expect(params['outcome'], equals('success'));
      expect(params['duration_ms'], isA<int>());
      expect(params['fatal_warnings'], isTrue);
      expect(params.containsKey('lang'), isFalse);
      expect(params['cli_version'], equals('0.6.0'));
      expect(params['os'], equals('linux'));
      expect(params['arch'], equals('x64'));
      expect(params['install_channel'], equals('release_binary'));
      expect(params['interactive'], isTrue);
      expect(params['ai_agent'], equals('Claude Code'));
      expect(params['session_id'], equals(now.millisecondsSinceEpoch));
      expect(params['engagement_time_msec'], greaterThanOrEqualTo(1));
    });

    test(
      'defers first-run notice and sending until stderr is a terminal',
      () async {
        final ({int exitCode, String stderr, String stdout}) run1 =
            await invoke(<String>[
              'lint',
              '--catalog',
              minimalCatalogPath,
            ], stderrHasTerminal: false);
        expect(run1.exitCode, equals(0));
        expect(run1.stderr, isEmpty);
        expect(transport.payloads, isEmpty);
        expect(stateDir.existsSync(), isFalse);

        final ({int exitCode, String stderr, String stdout}) run2 =
            await invoke(<String>[
              'lint',
              '--catalog',
              minimalCatalogPath,
            ], stderrHasTerminal: false);
        expect(run2.exitCode, equals(0));
        expect(run2.stderr, isEmpty);
        expect(transport.payloads, isEmpty);
        expect(stateDir.existsSync(), isFalse);

        final ({int exitCode, String stderr, String stdout}) ttyRun =
            await invoke(<String>[
              'lint',
              '--catalog',
              minimalCatalogPath,
            ], stderrHasTerminal: true);
        expect(ttyRun.exitCode, equals(0));
        expect(
          ttyRun.stderr,
          contains('Telemetry is not sent on the very first run'),
        );
        expect(transport.payloads, isEmpty);
        expect(
          AnalyticsStateStore(stateDir).read()!.noticeVersion,
          equals(currentAnalyticsNoticeVersion),
        );

        final ({int exitCode, String stderr, String stdout}) afterTtyRun =
            await invoke(<String>[
              'lint',
              '--catalog',
              minimalCatalogPath,
            ], stderrHasTerminal: false);
        expect(afterTtyRun.exitCode, equals(0));
        expect(afterTtyRun.stderr, isEmpty);
        expect(transport.payloads, hasLength(1));
        expect(
          _firstEvent(transport.payloads.single)['name'],
          equals('command_finished'),
        );
      },
    );

    test('older notice version with non-terminal stderr sends nothing and does '
        'not record notice', () async {
      final store = AnalyticsStateStore(stateDir);
      expect(
        store.write(const AnalyticsState(enabled: true, noticeVersion: 0)),
        isTrue,
      );

      final ({int exitCode, String stderr, String stdout}) res = await invoke(
        <String>['lint', '--catalog', minimalCatalogPath],
        stderrHasTerminal: false,
      );
      expect(res.exitCode, equals(0));
      expect(res.stderr, isEmpty);
      expect(transport.payloads, isEmpty);
      expect(store.read()!.noticeVersion, equals(0));
    });

    test(
      'codegen reports lang python or other and never forwards free text',
      () async {
        // Complete first run to clear notice.
        await invoke(<String>['--help']);
        transport.payloads.clear();

        final outDir = Directory(p.join(tmpDir.path, 'out'))..createSync();
        final ({int exitCode, String stderr, String stdout}) pyRun =
            await invoke(<String>[
              'codegen',
              '--catalog',
              minimalCatalogPath,
              '--out',
              outDir.path,
              '--lang',
              'python',
            ]);
        expect(pyRun.exitCode, equals(0));
        expect(transport.payloads, hasLength(1));
        final Map<String, Object?> pyParams = _firstParams(
          transport.payloads.last,
        );
        expect(pyParams['command'], equals('codegen'));
        expect(pyParams['outcome'], equals('success'));
        expect(pyParams['lang'], equals('python'));
        expect(pyParams.containsKey('fatal_warnings'), isFalse);

        final ({int exitCode, String stderr, String stdout}) otherRun =
            await invoke(<String>[
              'codegen',
              '--catalog',
              minimalCatalogPath,
              '--out',
              outDir.path,
              '--lang',
              'secret-custom-lang',
            ]);
        expect(otherRun.exitCode, equals(1));
        expect(transport.payloads, hasLength(2));
        final Map<String, Object?> otherParams = _firstParams(
          transport.payloads.last,
        );
        expect(otherParams['command'], equals('codegen'));
        expect(otherParams['outcome'], equals('failure'));
        expect(otherParams['lang'], equals('other'));
        expect(
          jsonEncode(transport.payloads.last),
          isNot(contains('secret-custom-lang')),
        );
      },
    );

    test('maps lint exit paths to success, validation_failed, failure, and usage_error', () async {
      expect(CommandOutcome.fromExitCode(0), equals(CommandOutcome.success));
      expect(
        CommandOutcome.fromExitCode(64),
        equals(CommandOutcome.usageError),
      );
      expect(CommandOutcome.fromExitCode(1), equals(CommandOutcome.failure));
      expect(CommandOutcome.fromExitCode(2), equals(CommandOutcome.failure));
      expect(
        CommandOutcome.validationFailed.label,
        equals('validation_failed'),
      );

      final warningCatalog = File(p.join(tmpDir.path, 'warn.json'))
        ..writeAsStringSync(
          jsonEncode(<String, Object?>{
            'catalogId': 'https://a2ui.org/specification/v1_0/catalogs/test/catalog.json',
            'protocolVersion': '1.0',
            'components': <String, Object?>{
              'LegacyWrapped': <String, Object?>{
                'type': 'object',
                'allOf': <Object?>[
                  <String, Object?>{
                    r'$ref': r'common_types.json#/$defs/ComponentCommon',
                  },
                  <String, Object?>{
                    'type': 'object',
                    'properties': <String, Object?>{
                      'component': <String, Object?>{'const': 'LegacyWrapped'},
                    },
                    'required': <String>['component'],
                  },
                ],
              },
            },
          }),
        );
      final errorCatalog = File(p.join(tmpDir.path, 'error.json'))
        ..writeAsStringSync(
          jsonEncode(<String, Object?>{
            'catalogId': 'https://a2ui.org/specification/v1_0/catalogs/test/catalog.json',
            'protocolVersion': '1.0',
            'components': <String, Object?>{
              'Surface': <String, Object?>{'type': 'object'},
            },
          }),
        );
      final badJson = File(p.join(tmpDir.path, 'bad.json'))
        ..writeAsStringSync('{not valid json');
      final arrayJson = File(p.join(tmpDir.path, 'array.json'))
        ..writeAsStringSync('[]');
      final String missingPath = p.join(tmpDir.path, 'missing.json');

      // Record the first-run notice before checking emitted events.
      await invoke(<String>['--help']);
      transport.payloads.clear();

      Future<Map<String, Object?>> runLint(
        List<String> args, {
        required int expectedExitCode,
      }) async {
        transport.payloads.clear();
        final ({int exitCode, String stderr, String stdout}) result =
            await invoke(args);
        expect(
          result.exitCode,
          equals(expectedExitCode),
          reason: args.join(' '),
        );
        expect(transport.payloads, hasLength(1), reason: args.join(' '));
        validateAnalyticsPayload(transport.payloads.single);
        final Map<String, Object?> params = _firstParams(
          transport.payloads.single,
        );
        expect(params['command'], equals('lint'));
        return params;
      }

      expect(
        (await runLint(<String>[
          'lint',
          '--catalog',
          minimalCatalogPath,
        ], expectedExitCode: 0))['outcome'],
        equals('success'),
      );

      final Map<String, Object?> warnDefault = await runLint(<String>[
        'lint',
        '--catalog',
        warningCatalog.path,
      ], expectedExitCode: 0);
      expect(warnDefault['outcome'], equals('success'));
      expect(warnDefault['fatal_warnings'], isFalse);

      final Map<String, Object?> warnFatal = await runLint(<String>[
        'lint',
        '--fatal-warnings',
        '--catalog',
        warningCatalog.path,
      ], expectedExitCode: 1);
      expect(warnFatal['outcome'], equals('validation_failed'));
      expect(warnFatal['fatal_warnings'], isTrue);

      final Map<String, Object?> errorParams = await runLint(<String>[
        'lint',
        '--catalog',
        errorCatalog.path,
      ], expectedExitCode: 1);
      expect(errorParams['outcome'], equals('validation_failed'));
      expect(errorParams['fatal_warnings'], isFalse);

      for (final path in <String>[missingPath, badJson.path, arrayJson.path]) {
        expect(
          (await runLint(<String>[
            'lint',
            '--catalog',
            path,
          ], expectedExitCode: 1))['outcome'],
          equals('failure'),
          reason: path,
        );
      }

      expect(
        (await runLint(<String>['lint'], expectedExitCode: 64))['outcome'],
        equals('usage_error'),
      );
      expect(
        (await runLint(<String>[
          'lint',
          '--bogus-flag',
        ], expectedExitCode: 64))['outcome'],
        equals('usage_error'),
      );

      // An exception while writing findings stays `failure`.
      transport.payloads.clear();
      final throwOnceErr = _ThrowOnceSink();
      final args = <String>['lint', '--catalog', errorCatalog.path];
      final Analytics analytics = buildClient(args: args);
      try {
        final int code = await runCliWithAnalytics(
          args,
          stdout: StringBuffer(),
          stderr: throwOnceErr,
          analytics: analytics,
        );
        expect(code, equals(1));
      } finally {
        await analytics.close();
      }
      expect(transport.payloads, hasLength(1));
      expect(
        _firstParams(transport.payloads.single)['outcome'],
        equals('failure'),
      );

      // Reusing a LintCommand only invokes onValidationFailed on failing runs.
      var validationFailures = 0;
      final runner = CommandRunner<int>('a2ui', 'test')
        ..addCommand(
          createLintCommand(
            outSink: StringBuffer(),
            errSink: StringBuffer(),
            onValidationFailed: () => validationFailures++,
          ),
        );
      expect(
        await runner.run(<String>['lint', '--catalog', errorCatalog.path]),
        equals(1),
      );
      expect(validationFailures, equals(1));
      expect(
        await runner.run(<String>['lint', '--catalog', minimalCatalogPath]),
        equals(0),
      );
      expect(validationFailures, equals(1));
      expect(
        await runner.run(<String>['lint', '--catalog', missingPath]),
        equals(1),
      );
      expect(validationFailures, equals(1));
    });

    test(
      'maps usage errors and unknown commands without leaking text',
      () async {
        await invoke(<String>['--help']);
        transport.payloads.clear();

        final ({int exitCode, String stderr, String stdout}) unknownCmd =
            await invoke(<String>['my-secret-command']);
        expect(unknownCmd.exitCode, equals(64));
        expect(transport.payloads, hasLength(1));
        expect(
          _firstParams(transport.payloads.last)['command'],
          equals('unknown'),
        );
        expect(
          _firstParams(transport.payloads.last)['outcome'],
          equals('usage_error'),
        );
        expect(
          jsonEncode(transport.payloads.last),
          isNot(contains('my-secret-command')),
        );

        final ({int exitCode, String stderr, String stdout}) badCodegen =
            await invoke(<String>['codegen', '--secret-unknown-flag']);
        expect(badCodegen.exitCode, equals(64));
        expect(transport.payloads, hasLength(2));
        expect(
          _firstParams(transport.payloads.last)['command'],
          equals('codegen'),
        );
        expect(
          _firstParams(transport.payloads.last)['outcome'],
          equals('usage_error'),
        );
        expect(
          jsonEncode(transport.payloads.last),
          isNot(contains('secret-unknown-flag')),
        );
      },
    );

    test('--suppress-analytics=<value> exits 64, sends nothing, and prints no notice', () async {
      final ({int exitCode, String stderr, String stdout}) firstRun =
          await invoke(<String>[
            '--suppress-analytics=true',
            'lint',
            '--catalog',
            minimalCatalogPath,
          ]);
      expect(firstRun.exitCode, equals(64));
      expect(
        firstRun.stderr,
        isNot(contains('Telemetry is not sent on the very first run')),
      );
      expect(firstRun.stderr, isNot(contains('Google Analytics')));
      expect(transport.payloads, isEmpty);

      await invoke(<String>['--help']);
      transport.payloads.clear();

      final ({int exitCode, String stderr, String stdout}) secondRun =
          await invoke(<String>[
            '--suppress-analytics=true',
            'lint',
            '--catalog',
            minimalCatalogPath,
          ]);
      expect(secondRun.exitCode, equals(64));
      expect(
        secondRun.stderr,
        isNot(contains('Telemetry is not sent on the very first run')),
      );
      expect(transport.payloads, isEmpty);
    });

    test(
      'never leaks paths, catalog names, error text, or env values',
      () async {
        await invoke(<String>['--help']);
        transport.payloads.clear();

        final secretDir = Directory(p.join(tmpDir.path, 'secret_user_project'))
          ..createSync();
        final badCatalog = File(p.join(secretDir.path, 'confidential_cat.json'))
          ..writeAsStringSync('{ "SECRET_JSON_TOKEN_XYZ": [');

        final ({int exitCode, String stderr, String stdout}) res = await invoke(
          <String>[
            'codegen',
            '--catalog',
            badCatalog.path,
            '--out',
            p.join(secretDir.path, 'secret_out_dir'),
            '--base-import',
            'corp.secret.module',
            '--catalog-name',
            'secret_catalog_mod',
            '--lang',
            'secret_lang_value',
          ],
          environment: const <String, String>{
            'AGENT': 'secret_agent_value',
            'AI_AGENT': 'secret_ai_agent_value',
          },
        );
        expect(res.exitCode, equals(1));
        expect(transport.payloads, hasLength(1));

        final String serialized = jsonEncode(transport.payloads.single);
        validateAnalyticsPayload(transport.payloads.single);
        for (final forbidden in const <String>[
          'secret_user_project',
          'confidential_cat',
          'SECRET_JSON_TOKEN_XYZ',
          'secret_out_dir',
          'corp.secret.module',
          'secret_catalog_mod',
          'secret_lang_value',
          'secret_agent_value',
          'secret_ai_agent_value',
        ]) {
          expect(serialized, isNot(contains(forbidden)), reason: forbidden);
        }
        expect(
          _firstParams(transport.payloads.single)['ai_agent'],
          equals('other'),
        );
      },
    );

    test('disable sends one final opt-out event, deletes client id, and stops '
        'future sends; enable creates a new client id', () async {
      await invoke(<String>['--help']);
      await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(transport.payloads, hasLength(1));
      final originalClientId =
          transport.payloads.single['client_id']! as String;

      // Disable analytics.
      final ({int exitCode, String stderr, String stdout}) disableRes =
          await invoke(<String>['--disable-analytics']);
      expect(disableRes.exitCode, equals(0));
      expect(disableRes.stderr, isEmpty);
      expect(transport.payloads, hasLength(2));

      final Map<String, Object?> optOutPayload = transport.payloads.last;
      validateAnalyticsPayload(optOutPayload);
      expect(optOutPayload['client_id'], equals(originalClientId));
      expect(_firstEvent(optOutPayload)['name'], equals('analytics_enabled'));
      expect(_firstParams(optOutPayload)['enabled'], isFalse);

      // Client id is removed from disk.
      final store = AnalyticsStateStore(stateDir);
      expect(store.read()!.enabled, isFalse);
      expect(store.readSession(), isNull);
      expect(store.sessionFile.existsSync(), isFalse);

      // Subsequent command and second disable send nothing.
      await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      await invoke(<String>['--disable-analytics']);
      expect(transport.payloads, hasLength(2));

      // Re-enable creates a fresh client id and sends analytics_enabled=true.
      final ({int exitCode, String stderr, String stdout}) enableRes =
          await invoke(<String>['--enable-analytics'], randomSeed: 99);
      expect(enableRes.exitCode, equals(0));
      expect(transport.payloads, hasLength(3));

      final Map<String, Object?> optInPayload = transport.payloads.last;
      validateAnalyticsPayload(optInPayload);
      final newClientId = optInPayload['client_id']! as String;
      expect(newClientId, isNot(equals(originalClientId)));
      expect(_firstEvent(optInPayload)['name'], equals('analytics_enabled'));
      expect(_firstParams(optInPayload)['enabled'], isTrue);

      // Regular commands resume sending with the new client id.
      await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(transport.payloads, hasLength(4));
      expect(transport.payloads.last['client_id'], equals(newClientId));
      expect(
        _firstEvent(transport.payloads.last)['name'],
        equals('command_finished'),
      );
    });

    test('disable right after first run sends opt-out event without storing '
        'client id', () async {
      await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(transport.payloads, isEmpty);
      expect(AnalyticsStateStore(stateDir).readSession(), isNull);

      final ({int exitCode, String stderr, String stdout}) disableRes =
          await invoke(<String>['--disable-analytics']);
      expect(disableRes.exitCode, equals(0));
      expect(transport.payloads, hasLength(1));
      validateAnalyticsPayload(transport.payloads.single);
      expect(
        _firstEvent(transport.payloads.single)['name'],
        equals('analytics_enabled'),
      );
      expect(_firstParams(transport.payloads.single)['enabled'], isFalse);
      expect(AnalyticsStateStore(stateDir).readSession(), isNull);
    });

    test(
      'disable with no state directory sends nothing and persists disabled',
      () async {
        expect(stateDir.existsSync(), isFalse);

        final ({int exitCode, String stderr, String stdout}) disableRes =
            await invoke(const <String>['--disable-analytics']);
        expect(disableRes.exitCode, equals(0));
        expect(disableRes.stderr, isEmpty);
        expect(transport.payloads, isEmpty);

        final store = AnalyticsStateStore(stateDir);
        final AnalyticsState? saved = store.read();
        expect(saved, isNotNull);
        expect(saved!.isCorrupted, isFalse);
        expect(saved.enabled, isFalse);
        expect(saved.noticeVersion, equals(0));
        expect(store.readSession(), isNull);
      },
    );

    test('enable as first command prints notice at terminal and stays silent '
        'without terminal', () async {
      final ({int exitCode, String stderr, String stdout}) noTtyEnable =
          await invoke(const <String>[
            '--enable-analytics',
          ], stderrHasTerminal: false);
      expect(noTtyEnable.exitCode, equals(0));
      expect(noTtyEnable.stderr, isEmpty);
      expect(transport.payloads, isEmpty);

      final store = AnalyticsStateStore(stateDir);
      expect(store.read()!.enabled, isTrue);
      expect(store.read()!.noticeVersion, equals(0));
      expect(store.readSession(), isNull);

      // Later runs without a terminal still send nothing.
      final ({int exitCode, String stderr, String stdout}) laterNoTty =
          await invoke(<String>[
            'lint',
            '--catalog',
            minimalCatalogPath,
          ], stderrHasTerminal: false);
      expect(laterNoTty.exitCode, equals(0));
      expect(laterNoTty.stderr, isEmpty);
      expect(transport.payloads, isEmpty);
      expect(store.read()!.noticeVersion, equals(0));

      // First command at a terminal prints the notice and sends nothing.
      stateDir.deleteSync(recursive: true);
      final ({int exitCode, String stderr, String stdout}) ttyEnable =
          await invoke(const <String>[
            '--enable-analytics',
          ], stderrHasTerminal: true);
      expect(ttyEnable.exitCode, equals(0));
      expect(
        ttyEnable.stderr,
        contains('Telemetry is not sent on the very first run'),
      );
      expect(transport.payloads, isEmpty);
      expect(
        store.read()!.noticeVersion,
        equals(currentAnalyticsNoticeVersion),
      );
      expect(store.readSession(), isNull);
    });

    test(
      'disable on truncated JSON state file sends nothing and rewrites file',
      () async {
        stateDir.createSync(recursive: true);
        final stateFile = File(p.join(stateDir.path, analyticsStateFileName))
          ..writeAsStringSync('{"enabled": fal');

        final ({int exitCode, String stderr, String stdout}) disableRes =
            await invoke(const <String>['--disable-analytics']);
        expect(disableRes.exitCode, equals(0));
        expect(disableRes.stderr, isEmpty);
        expect(transport.payloads, isEmpty);

        final AnalyticsState? saved = AnalyticsStateStore(stateDir).read();
        expect(saved, isNotNull);
        expect(saved!.isCorrupted, isFalse);
        expect(saved.enabled, isFalse);
        expect(
          jsonDecode(stateFile.readAsStringSync()),
          isA<Map<String, Object?>>(),
        );
      },
    );

    test('opt-out reuses active session_id and starts a new session_id when expired', () async {
      final store = AnalyticsStateStore(stateDir);
      final int recentStartMs = now
          .subtract(const Duration(minutes: 10))
          .millisecondsSinceEpoch;
      expect(
        store.write(
          const AnalyticsState(
            enabled: true,
            noticeVersion: currentAnalyticsNoticeVersion,
          ),
        ),
        isTrue,
      );
      expect(
        store.writeSession(
          AnalyticsSession(
            clientId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
            sessionId: recentStartMs,
            lastPingMs: recentStartMs,
          ),
        ),
        isTrue,
      );

      final ({int exitCode, String stderr, String stdout}) recentDisable =
          await invoke(const <String>['--disable-analytics']);
      expect(recentDisable.exitCode, equals(0));
      expect(transport.payloads, hasLength(1));
      expect(
        _firstEvent(transport.payloads.last)['name'],
        equals('analytics_enabled'),
      );
      expect(_firstParams(transport.payloads.last)['enabled'], isFalse);
      expect(
        _firstParams(transport.payloads.last)['session_id'],
        equals(recentStartMs),
      );

      transport.payloads.clear();
      final int sixDaysAgoMs = now
          .subtract(const Duration(days: 6))
          .millisecondsSinceEpoch;
      expect(
        store.write(
          const AnalyticsState(
            enabled: true,
            noticeVersion: currentAnalyticsNoticeVersion,
          ),
        ),
        isTrue,
      );
      expect(
        store.writeSession(
          AnalyticsSession(
            clientId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
            sessionId: sixDaysAgoMs,
            lastPingMs: sixDaysAgoMs,
          ),
        ),
        isTrue,
      );

      final ({int exitCode, String stderr, String stdout}) staleDisable =
          await invoke(const <String>['--disable-analytics']);
      expect(staleDisable.exitCode, equals(0));
      expect(transport.payloads, hasLength(1));
      expect(
        _firstEvent(transport.payloads.last)['name'],
        equals('analytics_enabled'),
      );
      expect(_firstParams(transport.payloads.last)['enabled'], isFalse);
      expect(
        _firstParams(transport.payloads.last)['session_id'],
        equals(now.millisecondsSinceEpoch),
      );
      expect(
        _firstParams(transport.payloads.last)['session_id'],
        isNot(equals(sixDaysAgoMs)),
      );
    });

    test(
      'session_id persists within 30 minutes and rolls over after 30 minutes',
      () async {
        await invoke(<String>['--help']);
        transport.payloads.clear();

        await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
        final firstSession =
            _firstParams(transport.payloads.last)['session_id']! as int;

        now = now.add(const Duration(minutes: 20));
        await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
        final secondSession =
            _firstParams(transport.payloads.last)['session_id']! as int;
        expect(secondSession, equals(firstSession));

        now = now.add(const Duration(minutes: 30));
        await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
        final thirdSession =
            _firstParams(transport.payloads.last)['session_id']! as int;
        expect(thirdSession, equals(now.millisecondsSinceEpoch));
        expect(thirdSession, isNot(equals(firstSession)));
      },
    );

    test('a RangeError sends failure instead of usage_error', () async {
      await invoke(<String>['--help']);
      transport.payloads.clear();

      final Analytics analytics = buildClient();
      final err = StringBuffer();
      final int code = await runCliWithAnalytics(
        <String>['codegen', '-c', minimalCatalogPath, '-o', tmpDir.path],
        stdout: ThrowingSink(RangeError.index(5, const <int>[])),
        stderr: err,
        analytics: analytics,
      );
      await analytics.close();

      expect(code, equals(1));
      validateAnalyticsPayload(transport.payloads.single);
      final Map<String, Object?> params = _firstParams(
        transport.payloads.single,
      );
      expect(params['outcome'], equals('failure'));
      expect(params.containsKey('exception_type'), isFalse);
      expect(params.containsKey('exception_frame'), isFalse);
    });

    test('skips command_finished on --version, --help, subcommand --help, and '
        'empty args', () async {
      await invoke(<String>['--help']);
      transport.payloads.clear();

      await invoke(const <String>[]);
      await invoke(const <String>['--version']);
      await invoke(const <String>['--help']);
      await invoke(const <String>['help']);
      await invoke(const <String>['help', 'codegen']);
      await invoke(const <String>['help', 'lint']);
      await invoke(const <String>['codegen', '--help']);
      await invoke(const <String>['lint', '--help']);
      expect(transport.payloads, isEmpty);
    });

    test(
      'transport errors are swallowed and never change exit code or output',
      () async {
        await invoke(<String>['--help']);
        transport.payloads.clear();

        final failingTransport = _RecordingTransport()
          ..onSend = (_) async {
            throw const SocketException('offline');
          };

        final ({int exitCode, String stderr, String stdout}) res = await invoke(
          <String>['lint', '--catalog', minimalCatalogPath],
          overrideTransport: failingTransport,
        );
        expect(res.exitCode, equals(0));
        expect(res.stdout, isEmpty);
        expect(res.stderr, isEmpty);
        expect(failingTransport.payloads, hasLength(1));
        expect(failingTransport.closed, isTrue);
      },
    );

    test('close respects bounded timeout when transport hangs', () async {
      await invoke(<String>['--help']);

      final hangingTransport = _RecordingTransport()
        ..onSend = (_) => Completer<void>().future;
      final Analytics analytics = buildClient(
        overrideTransport: hangingTransport,
      );

      analytics.send(
        const CommandFinishedEvent(
          command: 'lint',
          outcome: CommandOutcome.success,
          durationMs: 12,
        ),
      );

      final stopwatch = Stopwatch()..start();
      await analytics.close(timeout: const Duration(milliseconds: 50));
      stopwatch.stop();

      expect(hangingTransport.closed, isTrue);
      expect(stopwatch.elapsedMilliseconds, lessThan(500));
    });

    test('enable and disable leave no pending send for close after a stalled toggle', () async {
      // Complete first run so analytics is enabled before disabling.
      await invoke(<String>['--help']);

      final disableTransport = _RecordingTransport()
        ..onSend = (_) => Completer<void>().future;
      final Analytics disableClient = buildClient(
        overrideTransport: disableTransport,
      );
      final int disableExit = await runCliWithAnalytics(
        const <String>['--disable-analytics'],
        stdout: StringBuffer(),
        stderr: StringBuffer(),
        analytics: disableClient,
      );

      var disableCloseDone = false;
      final Future<void> disableCloseFuture = disableClient
          .close(timeout: const Duration(seconds: 30))
          .then((_) => disableCloseDone = true);
      await Future<void>.delayed(Duration.zero);

      expect(disableExit, equals(0));
      expect(disableTransport.payloads, hasLength(1));
      expect(disableCloseDone, isTrue);
      expect(disableTransport.closed, isTrue);
      await disableCloseFuture;

      final enableTransport = _RecordingTransport()
        ..onSend = (_) => Completer<void>().future;
      final Analytics enableClient = buildClient(
        overrideTransport: enableTransport,
      );
      final int enableExit = await runCliWithAnalytics(
        const <String>['--enable-analytics'],
        stdout: StringBuffer(),
        stderr: StringBuffer(),
        analytics: enableClient,
      );

      var enableCloseDone = false;
      final Future<void> enableCloseFuture = enableClient
          .close(timeout: const Duration(seconds: 30))
          .then((_) => enableCloseDone = true);
      await Future<void>.delayed(Duration.zero);

      expect(enableExit, equals(0));
      expect(enableTransport.payloads, hasLength(1));
      expect(enableCloseDone, isTrue);
      expect(enableTransport.closed, isTrue);
      await enableCloseFuture;
    });

    test(
      'corrupted state file fails closed without breaking commands',
      () async {
        stateDir.createSync(recursive: true);
        File(p.join(stateDir.path, analyticsStateFileName))
            .writeAsStringSync('not json');

        final ({int exitCode, String stderr, String stdout}) res = await invoke(
          <String>['lint', '--catalog', minimalCatalogPath],
        );
        expect(res.exitCode, equals(0));
        expect(res.stderr, isEmpty);
        expect(transport.payloads, isEmpty);
      },
    );

    test(
      'unreadable state file suppresses sends and notices and fails disable',
      () async {
        stateDir.createSync(recursive: true);
        final stateFile = File(p.join(stateDir.path, analyticsStateFileName))
          ..writeAsStringSync('{"enabled": true, "notice_version": 1}');
        try {
          final ProcessResult chmod = Process.runSync('chmod', <String>[
            '000',
            stateFile.path,
          ]);
          expect(chmod.exitCode, equals(0));
          expect(AnalyticsStateStore(stateDir).read(), isNull);

          final ({int exitCode, String stderr, String stdout}) lintRes =
              await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
          expect(lintRes.exitCode, equals(0));
          expect(lintRes.stderr, isEmpty);
          expect(transport.payloads, isEmpty);

          final ({int exitCode, String stderr, String stdout}) disableRes =
              await invoke(const <String>['--disable-analytics']);
          expect(disableRes.exitCode, equals(1));
          expect(
            disableRes.stderr,
            contains('Could not update analytics preferences'),
          );
          expect(transport.payloads, isEmpty);
        } finally {
          Process.runSync('chmod', <String>['644', stateFile.path]);
        }
      },
      skip: Platform.isWindows
          ? 'POSIX file permissions are not supported on Windows'
          : _isRunningAsRoot()
          ? 'root bypasses unreadable file permissions'
          : false,
    );

    test('invalid UTF-8 state file fails closed on commands and recovers on disable', () async {
      stateDir.createSync(recursive: true);
      final stateFile = File(p.join(stateDir.path, analyticsStateFileName))
        ..writeAsBytesSync(const <int>[0xff, 0xfe, 0xfd]);

      final store = AnalyticsStateStore(stateDir);
      expect(store.read()?.isCorrupted, isTrue);

      final ({int exitCode, String stderr, String stdout}) lintRes =
          await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(lintRes.exitCode, equals(0));
      expect(lintRes.stderr, isEmpty);
      expect(transport.payloads, isEmpty);

      final ({int exitCode, String stderr, String stdout}) disableRes =
          await invoke(const <String>['--disable-analytics']);
      expect(disableRes.exitCode, equals(0));
      expect(disableRes.stderr, isEmpty);

      final AnalyticsState? recovered = store.read();
      expect(recovered, isNotNull);
      expect(recovered!.isCorrupted, isFalse);
      expect(recovered.enabled, isFalse);
      expect(
        jsonDecode(stateFile.readAsStringSync()),
        isA<Map<String, Object?>>(),
      );
    });

    test('session_id <= 0 in session file is treated as malformed and replaced '
        'on next send', () async {
      final store = AnalyticsStateStore(stateDir);
      expect(
        store.write(
          const AnalyticsState(
            enabled: true,
            noticeVersion: currentAnalyticsNoticeVersion,
          ),
        ),
        isTrue,
      );
      File(p.join(stateDir.path, analyticsSessionFileName)).writeAsStringSync(
        jsonEncode(<String, Object?>{
          'client_id': 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          'session_id': 0,
          'last_ping_ms': now.millisecondsSinceEpoch,
        }),
      );

      expect(store.readSession(), isNull);

      final ({int exitCode, String stderr, String stdout}) lintRes =
          await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(lintRes.exitCode, equals(0));
      expect(lintRes.stderr, isEmpty);
      expect(transport.payloads, hasLength(1));
      validateAnalyticsPayload(transport.payloads.single);
      expect(
        _firstParams(transport.payloads.single)['session_id'],
        equals(now.millisecondsSinceEpoch),
      );
    });

    test('free-text client_id in session file is treated as malformed and '
        'never sent', () async {
      final store = AnalyticsStateStore(stateDir);
      expect(
        store.write(
          const AnalyticsState(
            enabled: true,
            noticeVersion: currentAnalyticsNoticeVersion,
          ),
        ),
        isTrue,
      );
      File(p.join(stateDir.path, analyticsSessionFileName)).writeAsStringSync(
        jsonEncode(<String, Object?>{
          'client_id': 'secret-free-text-user-id',
          'session_id': now.millisecondsSinceEpoch,
          'last_ping_ms': now.millisecondsSinceEpoch,
        }),
      );

      expect(store.readSession(), isNull);

      final ({int exitCode, String stderr, String stdout}) lintRes =
          await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(lintRes.exitCode, equals(0));
      expect(lintRes.stderr, isEmpty);
      expect(transport.payloads, hasLength(1));
      validateAnalyticsPayload(transport.payloads.single);

      final sentClientId = transport.payloads.single['client_id']! as String;
      expect(sentClientId, isNot(equals('secret-free-text-user-id')));
      expect(
        RegExp(
          r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
        ).hasMatch(sentClientId),
        isTrue,
      );
      expect(
        jsonEncode(transport.payloads.single),
        isNot(contains('secret-free-text-user-id')),
      );
    });

    test('older notice version pauses sending and shows notice again unless '
        'disabled', () async {
      final store = AnalyticsStateStore(stateDir);
      expect(
        store.write(const AnalyticsState(enabled: true, noticeVersion: 0)),
        isTrue,
      );

      final ({int exitCode, String stderr, String stdout}) run1 = await invoke(
        <String>['lint', '--catalog', minimalCatalogPath],
      );
      expect(run1.exitCode, equals(0));
      expect(
        run1.stderr,
        contains('Telemetry is not sent on the very first run'),
      );
      expect(transport.payloads, isEmpty);
      expect(
        store.read()!.noticeVersion,
        equals(currentAnalyticsNoticeVersion),
      );

      // Opted-out user with an older notice version is never shown the notice.
      expect(
        store.write(const AnalyticsState(enabled: false, noticeVersion: 0)),
        isTrue,
      );
      final ({int exitCode, String stderr, String stdout}) optedOutRun =
          await invoke(<String>['lint', '--catalog', minimalCatalogPath]);
      expect(optedOutRun.exitCode, equals(0));
      expect(optedOutRun.stderr, isEmpty);
      expect(transport.payloads, isEmpty);
    });
    test('runner tolerates lint or codegen commands without expected analytics '
        'options', () async {
      final runner = _StubOptionlessRunner();

      expect(await runner.run(const <String>['lint']), equals(0));
      expect(await runner.run(const <String>['codegen']), equals(0));
    });
  });

  group('MeasurementProtocolTransport with fake HttpClient', () {
    test(
      'posts JSON to GA4 Measurement Protocol endpoint and closes forcefully',
      () async {
        final fakeClient = _FakeHttpClient();
        final transport = MeasurementProtocolTransport(
          measurementId: 'test-measurement-id',
          apiSecret: 'test-api-secret',
          httpClientFactory: () => fakeClient,
        );

        await transport.send(<String, Object?>{
          'client_id': 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          'events': <Map<String, Object?>>[
            <String, Object?>{
              'name': 'analytics_enabled',
              'params': <String, Object?>{
                'enabled': true,
                'session_id': 1733561389000,
                'engagement_time_msec': 1,
              },
            },
          ],
        });
        transport.close();

        expect(fakeClient.postedUris, hasLength(1));
        final Uri uri = fakeClient.postedUris.single;
        expect(uri.scheme, equals('https'));
        expect(uri.host, equals('www.google-analytics.com'));
        expect(uri.path, equals('/mp/collect'));
        expect(
          uri.queryParameters['measurement_id'],
          equals('test-measurement-id'),
        );
        expect(uri.queryParameters['api_secret'], equals('test-api-secret'));
        expect(
          fakeClient.lastRequest!.contentType,
          equals('application/json; charset=UTF-8'),
        );
        final decoded = jsonDecode(
          fakeClient.lastRequest!.bodyText,
        ) as Map<String, Object?>;
        expect(
          decoded['client_id'],
          equals('f47ac10b-58cc-4372-a567-0e02b2c3d479'),
        );
        expect(fakeClient.closedWithForce, isTrue);
      },
    );

    test('swallows HttpClient failures without throwing', () async {
      final failingClient = _FakeHttpClient(throwOnPost: true);
      final transport = MeasurementProtocolTransport(
        measurementId: 'test-measurement-id',
        apiSecret: 'test-api-secret',
        httpClientFactory: () => failingClient,
      );

      await expectLater(
        transport.send(const <String, Object?>{'client_id': 'x'}),
        completes,
      );
      transport.close();
      expect(failingClient.closedWithForce, isTrue);
    });

    test('send after close does not invoke httpClientFactory', () async {
      var factoryCalls = 0;
      final transport = MeasurementProtocolTransport(
        measurementId: 'test-measurement-id',
        apiSecret: 'test-api-secret',
        httpClientFactory: () {
          factoryCalls++;
          return _FakeHttpClient();
        },
      );

      transport.close();
      await transport.send(const <String, Object?>{'client_id': 'x'});
      expect(factoryCalls, equals(0));
    });
  });

  group('MeasurementProtocolTransport with loopback HttpServer', () {
    test('omits User-Agent header when posting to loopback server', () async {
      final HttpServer server = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        0,
      );
      final receivedHeaderNames = <String>[];
      String? receivedUserAgent;
      Uri? receivedUri;
      String? receivedBody;
      final requestHandled = Completer<void>();

      final StreamSubscription<HttpRequest> sub = server.listen((
        HttpRequest request,
      ) async {
        receivedUri = request.uri;
        receivedUserAgent = request.headers.value(HttpHeaders.userAgentHeader);
        request.headers.forEach((String name, List<String> _) {
          receivedHeaderNames.add(name.toLowerCase());
        });
        receivedBody = await utf8.decoder.bind(request).join();
        request.response.statusCode = HttpStatus.noContent;
        await request.response.close();
        if (!requestHandled.isCompleted) {
          requestHandled.complete();
        }
      });

      final transport = MeasurementProtocolTransport(
        measurementId: 'test-measurement-id',
        apiSecret: 'test-api-secret',
        endpoint: Uri.http('127.0.0.1:${server.port}', '/mp/collect'),
      );
      try {
        await transport.send(<String, Object?>{
          'client_id': 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
          'events': <Map<String, Object?>>[
            <String, Object?>{
              'name': 'analytics_enabled',
              'params': <String, Object?>{
                'enabled': true,
                'session_id': 1733561389000,
                'engagement_time_msec': 1,
              },
            },
          ],
        });
        await requestHandled.future.timeout(const Duration(seconds: 2));

        expect(receivedUserAgent, isNull);
        expect(receivedHeaderNames, isNot(contains('user-agent')));
        expect(receivedUri?.path, equals('/mp/collect'));
        expect(
          receivedUri?.queryParameters['measurement_id'],
          equals('test-measurement-id'),
        );
        expect(
          receivedUri?.queryParameters['api_secret'],
          equals('test-api-secret'),
        );
        final decoded = jsonDecode(receivedBody!) as Map<String, Object?>;
        expect(
          decoded['client_id'],
          equals('f47ac10b-58cc-4372-a567-0e02b2c3d479'),
        );
      } finally {
        transport.close();
        await sub.cancel();
        await server.close(force: true);
      }
    });

    test('close returns promptly with no unhandled error when loopback server '
        'never responds', () async {
      final HttpServer server = await HttpServer.bind(
        InternetAddress.loopbackIPv4,
        0,
      );
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'a2ui-analytics-loopback-',
      );
      final stateDir = Directory(p.join(tmpDir.path, '.a2ui'));
      final store = AnalyticsStateStore(stateDir);
      expect(
        store.write(
          const AnalyticsState(
            enabled: true,
            noticeVersion: currentAnalyticsNoticeVersion,
          ),
        ),
        isTrue,
      );

      final accepted = Completer<void>();
      final StreamSubscription<HttpRequest> sub = server.listen((
        HttpRequest request,
      ) {
        if (!accepted.isCompleted) {
          accepted.complete();
        }
        // Intentionally leave request.response open without answering.
      });

      // An error thrown in the guarded zone goes to the zone's handler and
      // never reaches a listener outside the zone, so the test waits on this
      // completer instead of on the body's future.
      final bodyDone = Completer<void>();
      Future<void> sendThenClose() async {
        try {
          final Analytics analytics = createCliAnalytics(
            measurementId: 'test-measurement-id',
            apiSecret: 'test-api-secret',
            // Without this, the CI variables of the machine running the test
            // turn sending off.
            environment: const <String, String>{},
            stateDirectory: stateDir,
            stderrHasTerminal: true,
            transport: MeasurementProtocolTransport(
              measurementId: 'test-measurement-id',
              apiSecret: 'test-api-secret',
              endpoint: Uri.http('127.0.0.1:${server.port}', '/mp/collect'),
            ),
          );

          analytics.send(
            const CommandFinishedEvent(
              command: 'lint',
              outcome: CommandOutcome.success,
              durationMs: 10,
            ),
          );
          await accepted.future.timeout(const Duration(seconds: 2));

          final stopwatch = Stopwatch()..start();
          await analytics.close();
          stopwatch.stop();

          expect(stopwatch.elapsedMilliseconds, lessThan(800));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        } finally {
          bodyDone.complete();
        }
      }

      final unhandledErrors = <Object>[];
      try {
        runZonedGuarded(() => unawaited(sendThenClose()), (
          Object error,
          StackTrace _,
        ) {
          unhandledErrors.add(error);
        });
        await bodyDone.future;
        expect(unhandledErrors, isEmpty);
      } finally {
        await sub.cancel();
        await server.close(force: true);
        if (tmpDir.existsSync()) {
          tmpDir.deleteSync(recursive: true);
        }
      }
    });
  });

  group('detectInstallChannel', () {
    test('detects pub-cache, checkout, and Windows-style script paths', () {
      expect(
        detectInstallChannel(
          Uri.file(
            '/home/user/.pub-cache/global_packages/a2ui_cli/bin/a2ui.dart-3.13.0.snapshot',
          ),
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(
          Uri.file('/home/user/a2ui/dart/a2ui_cli/bin/a2ui.dart'),
        ),
        equals(InstallChannel.other),
      );
      expect(
        detectInstallChannel(
          Uri.file(
            r'C:\Users\dev\AppData\Local\Pub\Cache\global_packages\a2ui_cli\bin\a2ui.dart-3.13.0.snapshot',
            windows: true,
          ),
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(
          Uri.file(
            r'C:\Users\dev\a2ui\dart\a2ui_cli\bin\a2ui.dart',
            windows: true,
          ),
        ),
        equals(InstallChannel.other),
      );
      expect(detectInstallChannel(null), equals(InstallChannel.other));
    });

    test('detects dart install bundles by the resolved executable', () {
      expect(
        detectInstallChannel(
          Uri.file('/home/user/.local/state/Dart/install/bin/a2ui'),
          resolvedExecutable: '/home/user/.local/state/Dart/install/app-bundles/a2ui_cli/hosted/0.6.0/bundle/bin/a2ui',
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(
          Uri.file('/home/user/.local/state/Dart/install/bin/a2ui'),
          resolvedExecutable: '/home/user/.local/state/Dart/install/app-bundles/a2ui_cli/local/bundle/bin/a2ui',
        ),
        equals(InstallChannel.other),
      );
      expect(
        detectInstallChannel(
          null,
          resolvedExecutable: r'C:\Users\dev\AppData\Local\Dart\install\app-bundles\a2ui_cli\hosted\0.6.0\bundle\bin\a2ui.exe',
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(null, resolvedExecutable: '/usr/local/bin/a2ui'),
        equals(InstallChannel.other),
      );
    });

    test('handles percent signs and spaces without decoding native paths', () {
      expect(
        detectInstallChannel(
          null,
          resolvedExecutable:
              '/tmp/100%dir/app-bundles/a2ui_cli/hosted/0.6.0/bundle/bin/a2ui',
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(null, resolvedExecutable: '/tmp/100%dir/a2ui'),
        equals(InstallChannel.other),
      );
      expect(
        detectInstallChannel(
          null,
          resolvedExecutable: r'C:\Users\100%dev\a2ui.exe',
        ),
        equals(InstallChannel.other),
      );
      expect(
        detectInstallChannel(null, resolvedExecutable: '/tmp/a%2Fb/a2ui'),
        equals(InstallChannel.other),
      );
      expect(
        detectInstallChannel(
          Uri.file(
            '/tmp/100%dir/my space/global_packages/a2ui_cli/bin/a2ui.dart-3.13.5.snapshot',
          ),
        ),
        equals(InstallChannel.pub),
      );
      expect(
        detectInstallChannel(
          Uri.file(
            r'C:\Users\100%dev\global_packages\a2ui_cli\bin\a2ui.dart-3.13.5.snapshot',
            windows: true,
          ),
        ),
        equals(InstallChannel.pub),
      );
    });
  });

  group('validateAnalyticsPayload', () {
    Map<String, Object?> validBody() => <String, Object?>{
      'client_id': 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
      'events': <Map<String, Object?>>[
        <String, Object?>{
          'name': 'command_finished',
          'params': <String, Object?>{
            'command': 'lint',
            'outcome': 'success',
            'duration_ms': 42,
            'session_id': 1733561389000,
            'engagement_time_msec': 42,
          },
        },
      ],
    };

    test('accepts valid payloads', () {
      expect(() => validateAnalyticsPayload(validBody()), returnsNormally);
    });

    test('rejects disallowed event names and bad parameter sizes', () {
      final Map<String, Object?> badEvent = validBody();
      ((badEvent['events']! as List<Object?>).single!
              as Map<String, Object?>)['name'] =
          'unexpected_event';
      expect(
        () => validateAnalyticsPayload(badEvent),
        throwsA(isA<AnalyticsPayloadException>()),
      );

      final Map<String, Object?> longValue = validBody();
      final params =
          ((longValue['events']! as List<Object?>).single!
                  as Map<String, Object?>)['params']!
              as Map<String, Object?>;
      params['cli_version'] = 'x' * 101;
      expect(
        () => validateAnalyticsPayload(longValue),
        throwsA(isA<AnalyticsPayloadException>()),
      );

      final Map<String, Object?> zeroEngagement = validBody();
      final zeroParams =
          ((zeroEngagement['events']! as List<Object?>).single!
                  as Map<String, Object?>)['params']!
              as Map<String, Object?>;
      zeroParams['engagement_time_msec'] = 0;
      expect(
        () => validateAnalyticsPayload(zeroEngagement),
        throwsA(isA<AnalyticsPayloadException>()),
      );

      final Map<String, Object?> extraTopKey = validBody()
        ..['user_id'] = 'nope';
      expect(
        () => validateAnalyticsPayload(extraTopKey),
        throwsA(isA<AnalyticsPayloadException>()),
      );
    });
  });

  group('tool/compile.dart analytics defines', () {
    test('exits with code 64 when only one analytics env var is set', () {
      final String compileScript = p.join(
        repoRoot,
        'dart',
        'a2ui_cli',
        'tool',
        'compile.dart',
      );
      final Directory tmpDir = Directory.systemTemp.createTempSync(
        'a2ui-compile-check-',
      );
      final outDir = Directory(p.join(tmpDir.path, 'out'));
      try {
        final ProcessResult result = Process.runSync(
          dartExecutable,
          <String>[compileScript, '--output', p.join(outDir.path, 'a2ui-test')],
          environment: <String, String>{
            ...Platform.environment,
            'A2UI_ANALYTICS_MEASUREMENT_ID': 'test-only-id',
            'A2UI_ANALYTICS_API_SECRET': '',
          },
        );
        expect(result.exitCode, equals(64));
        expect(
          result.stderr,
          contains(
            'Both A2UI_ANALYTICS_MEASUREMENT_ID and A2UI_ANALYTICS_API_SECRET',
          ),
        );
        expect(outDir.existsSync(), isFalse);
      } finally {
        if (tmpDir.existsSync()) {
          tmpDir.deleteSync(recursive: true);
        }
      }
    });
  });
}

final class _StubOptionlessRunner extends A2uiCommandRunner {
  @override
  void addCommand(Command<int> command) {
    if (command.name == 'lint' || command.name == 'codegen') {
      super.addCommand(_StubCommand(command.name, 0));
      return;
    }
    super.addCommand(command);
  }
}

final class _StubCommand extends Command<int> {
  @override
  final String name;

  @override
  String get description => 'Stub command.';

  final int _exitCode;

  _StubCommand(this.name, this._exitCode);

  @override
  int run() => _exitCode;
}

final class _FakeHttpClient implements HttpClient {
  final bool throwOnPost;
  final List<Uri> postedUris = <Uri>[];
  _FakeHttpClientRequest? lastRequest;
  bool? closedWithForce;

  _FakeHttpClient({this.throwOnPost = false});

  @override
  Future<HttpClientRequest> postUrl(Uri url) async {
    postedUris.add(url);
    if (throwOnPost) {
      throw const SocketException('simulated offline');
    }
    final request = _FakeHttpClientRequest();
    lastRequest = request;
    return request;
  }

  @override
  void close({bool force = false}) {
    closedWithForce = force;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final class _FakeHttpClientRequest implements HttpClientRequest {
  final _FakeHttpHeaders _headers = _FakeHttpHeaders();
  final List<int> _bytes = <int>[];

  @override
  int contentLength = -1;

  String? get contentType => _headers.values[HttpHeaders.contentTypeHeader];

  String get bodyText => utf8.decode(_bytes);

  @override
  HttpHeaders get headers => _headers;

  @override
  void add(List<int> data) {
    _bytes.addAll(data);
  }

  @override
  Future<HttpClientResponse> close() async => _FakeHttpClientResponse();

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final class _FakeHttpHeaders implements HttpHeaders {
  final Map<String, String> values = <String, String>{};

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    values[name] = value.toString();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final class _FakeHttpClientResponse extends Stream<List<int>>
    implements HttpClientResponse {
  @override
  int get statusCode => 204;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int> event)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) {
    return const Stream<List<int>>.empty().listen(
      onData,
      onError: onError,
      onDone: onDone,
      cancelOnError: cancelOnError,
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final class _ThrowOnceSink implements StringSink {
  final StringBuffer _buffer = StringBuffer();
  bool _threw = false;

  @override
  void write(Object? object) => _buffer.write(object);

  @override
  void writeAll(Iterable<Object?> objects, [String separator = '']) =>
      _buffer.writeAll(objects, separator);

  @override
  void writeCharCode(int charCode) => _buffer.writeCharCode(charCode);

  @override
  void writeln([Object? object = '']) {
    if (!_threw) {
      _threw = true;
      throw StateError('sink failed');
    }
    _buffer.writeln(object);
  }
}
