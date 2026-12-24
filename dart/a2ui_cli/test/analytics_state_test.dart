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
import 'dart:math';

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:a2ui_cli/src/analytics/analytics_client.dart';
import 'package:a2ui_cli/src/analytics/analytics_environment.dart';
import 'package:a2ui_cli/src/analytics/analytics_state.dart';
import 'package:a2ui_cli/src/analytics/analytics_transport.dart';
import 'package:a2ui_cli/src/cli.dart' show runCliWithAnalytics;
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

void main() {
  group('resolveAnalyticsStateDirectory', () {
    test('uses ~/.a2ui on Unix when HOME exists', () {
      final Directory tmpHome = Directory.systemTemp.createTempSync(
        'a2ui-home-',
      );
      try {
        final Directory? resolved = resolveAnalyticsStateDirectory(
          environment: <String, String>{'HOME': tmpHome.path},
          isWindows: false,
        );
        expect(resolved?.path, equals(p.join(tmpHome.path, '.a2ui')));
      } finally {
        tmpHome.deleteSync(recursive: true);
      }
    });

    test('uses APPDATA/a2ui on Windows when APPDATA exists', () {
      final Directory tmpAppData = Directory.systemTemp.createTempSync(
        'a2ui-appdata-',
      );
      try {
        final Directory? resolved = resolveAnalyticsStateDirectory(
          environment: <String, String>{'APPDATA': tmpAppData.path},
          isWindows: true,
        );
        expect(resolved?.path, equals(p.join(tmpAppData.path, 'a2ui')));
      } finally {
        tmpAppData.deleteSync(recursive: true);
      }
    });

    test('returns null when home variable is missing or does not exist', () {
      expect(
        resolveAnalyticsStateDirectory(
          environment: const <String, String>{},
          isWindows: false,
        ),
        isNull,
      );
      expect(
        resolveAnalyticsStateDirectory(
          environment: const <String, String>{'HOME': ''},
          isWindows: false,
        ),
        isNull,
      );
      expect(
        resolveAnalyticsStateDirectory(
          environment: const <String, String>{
            'HOME': '/nonexistent/a2ui/home/path',
          },
          isWindows: false,
        ),
        isNull,
      );
    });
  });

  group('generateClientId', () {
    final uuidV4Pattern = RegExp(
      r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    );

    test('generates valid version 4 UUIDs', () {
      final ids = <String>{};
      for (var i = 0; i < 20; i++) {
        final String id = generateClientId(Random(i + 1));
        expect(uuidV4Pattern.hasMatch(id), isTrue, reason: 'id=$id');
        ids.add(id);
      }
      expect(ids.length, equals(20));
    });
  });

  group('AnalyticsStateStore', () {
    late Directory tmpDir;
    late Directory stateDir;
    late AnalyticsStateStore store;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('a2ui-analytics-state-');
      stateDir = Directory(p.join(tmpDir.path, '.a2ui'));
      store = AnalyticsStateStore(stateDir, random: Random(42));
    });

    tearDown(() {
      if (tmpDir.existsSync()) {
        tmpDir.deleteSync(recursive: true);
      }
    });

    test('returns initial state without creating files on read', () {
      expect(store.stateFile.existsSync(), isFalse);
      final AnalyticsState? state = store.read();
      expect(state, isNotNull);
      expect(state!.enabled, isTrue);
      expect(state.noticeVersion, equals(0));
      expect(store.readSession(), isNull);
      expect(state.shouldShowNotice, isTrue);
      expect(store.stateFile.existsSync(), isFalse);
      expect(store.sessionFile.existsSync(), isFalse);
    });

    test('markNoticeShown persists notice version without client id', () {
      expect(store.markNoticeShown(), isTrue);
      expect(store.stateFile.existsSync(), isTrue);
      expect(store.sessionFile.existsSync(), isFalse);

      final AnalyticsState? state = store.read();
      expect(state, isNotNull);
      expect(state!.enabled, isTrue);
      expect(state.noticeVersion, equals(currentAnalyticsNoticeVersion));
      expect(store.readSession(), isNull);
      expect(state.shouldShowNotice, isFalse);
    });

    test('ensureClientIdAndSession creates id and rolls session at 30 min', () {
      expect(store.markNoticeShown(), isTrue);

      final t0 = DateTime.utc(2026, 12, 7, 10);
      final ({String clientId, int sessionId})? first = store
          .ensureClientIdAndSession(t0);
      expect(first, isNotNull);
      expect(first!.sessionId, equals(t0.millisecondsSinceEpoch));

      final DateTime t1 = t0.add(const Duration(minutes: 29, seconds: 59));
      final ({String clientId, int sessionId})? second = store
          .ensureClientIdAndSession(t1);
      expect(second, isNotNull);
      expect(second!.clientId, equals(first.clientId));
      expect(second.sessionId, equals(first.sessionId));

      final DateTime t2 = t1.add(const Duration(minutes: 30));
      final ({String clientId, int sessionId})? third = store
          .ensureClientIdAndSession(t2);
      expect(third, isNotNull);
      expect(third!.clientId, equals(first.clientId));
      expect(third.sessionId, equals(t2.millisecondsSinceEpoch));
    });

    test('setEnabled(false) deletes session file and never re-enables on '
        'subsequent ensureClientIdAndSession', () {
      final t0 = DateTime.utc(2026, 12, 7, 10);
      expect(store.markNoticeShown(), isTrue);
      final ({String clientId, int sessionId})? first = store
          .ensureClientIdAndSession(t0);
      expect(first, isNotNull);
      expect(store.sessionFile.existsSync(), isTrue);

      final stateJsonBefore = jsonDecode(
        store.stateFile.readAsStringSync(),
      ) as Map<String, Object?>;
      expect(
        stateJsonBefore.keys,
        unorderedEquals(<String>['enabled', 'notice_version']),
      );

      final AnalyticsPreferenceUpdate disabled = store.setEnabled(false);
      expect(disabled.persisted, isTrue);
      expect(disabled.previousSession?.clientId, equals(first!.clientId));
      expect(disabled.nextState.enabled, isFalse);
      expect(store.sessionFile.existsSync(), isFalse);
      expect(store.readSession(), isNull);

      final rawJson = jsonDecode(
        store.stateFile.readAsStringSync(),
      ) as Map<String, Object?>;
      expect(rawJson['enabled'], isFalse);
      expect(rawJson.containsKey('client_id'), isFalse);
      expect(rawJson.containsKey('session_id'), isFalse);
      expect(rawJson.containsKey('last_ping_ms'), isFalse);

      expect(store.ensureClientIdAndSession(t0), isNull);
      expect(store.read()!.enabled, isFalse);
      expect(store.sessionFile.existsSync(), isFalse);
    });

    test('setEnabled(true) after opt-out preserves notice version and defers '
        'client id creation to the first send', () {
      final t0 = DateTime.utc(2026, 12, 7, 10);
      expect(store.markNoticeShown(), isTrue);
      final String oldId = store.ensureClientIdAndSession(t0)!.clientId;

      expect(store.setEnabled(false).persisted, isTrue);
      final AnalyticsPreferenceUpdate reEnabled = store.setEnabled(true);
      expect(reEnabled.persisted, isTrue);
      expect(reEnabled.nextState.enabled, isTrue);
      expect(
        reEnabled.nextState.noticeVersion,
        equals(currentAnalyticsNoticeVersion),
      );
      expect(store.sessionFile.existsSync(), isFalse);
      expect(store.readSession(), isNull);

      final ({String clientId, int sessionId})? nextIdentity = store
          .ensureClientIdAndSession(t0.add(const Duration(minutes: 1)));
      expect(nextIdentity, isNotNull);
      expect(nextIdentity!.clientId, isNot(equals(oldId)));
    });

    test('ignores extra keys in analytics.json and recovers from malformed '
        'analytics_session.json without changing enabled', () {
      stateDir.createSync(recursive: true);
      store.stateFile.writeAsStringSync(
        jsonEncode(<String, Object?>{
          'enabled': true,
          'notice_version': currentAnalyticsNoticeVersion,
          'legacy_extra_key': 'ignored',
        }),
      );
      store.sessionFile.writeAsStringSync('{not valid session json');

      final AnalyticsState? state = store.read();
      expect(state, isNotNull);
      expect(state!.isCorrupted, isFalse);
      expect(state.enabled, isTrue);
      expect(store.readSession(), isNull);

      final t0 = DateTime.utc(2026, 12, 7, 10);
      final ({String clientId, int sessionId})? identity = store
          .ensureClientIdAndSession(t0);
      expect(identity, isNotNull);
      expect(identity!.sessionId, equals(t0.millisecondsSinceEpoch));
      expect(store.readSession()?.clientId, equals(identity.clientId));

      // A malformed session file never re-enables a disabled state.
      expect(store.setEnabled(false).persisted, isTrue);
      store.sessionFile.writeAsStringSync(
        '{"client_id": "x", "session_id": 0}',
      );
      expect(store.ensureClientIdAndSession(t0), isNull);
      expect(store.read()!.enabled, isFalse);
    });

    test('corrupted state file fails closed', () {
      stateDir.createSync(recursive: true);
      store.stateFile.writeAsStringSync('{not valid json');

      final AnalyticsState? state = store.read();
      expect(state, isNotNull);
      expect(state!.isCorrupted, isTrue);
      expect(state.enabled, isFalse);
      expect(state.shouldShowNotice, isFalse);
      expect(store.markNoticeShown(), isFalse);
      expect(store.ensureClientIdAndSession(DateTime.now()), isNull);

      // Explicit user toggle recovers by writing a clean state file with
      // notice_version: 0.
      final AnalyticsPreferenceUpdate disabled = store.setEnabled(false);
      expect(disabled.persisted, isTrue);
      expect(store.read()!.isCorrupted, isFalse);
      expect(store.read()!.enabled, isFalse);
      expect(store.read()!.noticeVersion, equals(0));
    });

    test('returns false when state path cannot be created', () {
      final blockingFile = File(p.join(tmpDir.path, 'not-a-dir'))
        ..writeAsStringSync('x');
      final blockedStore = AnalyticsStateStore(
        Directory(p.join(blockingFile.path, '.a2ui')),
      );
      expect(blockedStore.markNoticeShown(), isFalse);
      expect(blockedStore.setEnabled(false).persisted, isFalse);
    });
  });

  group('analyticsFirstRunNotice', () {
    test('names the opt-out command and links the privacy policy', () {
      expect(analyticsFirstRunNotice, contains('Google Analytics'));
      expect(
        analyticsFirstRunNotice,
        contains('Telemetry is not sent on the very first run'),
      );
      expect(analyticsFirstRunNotice, contains('a2ui --disable-analytics'));
      expect(
        analyticsFirstRunNotice,
        contains('an opt-out event will be sent'),
      );
      expect(
        analyticsFirstRunNotice,
        contains('https://policies.google.com/privacy'),
      );
      expect(
        analyticsFirstRunNotice.codeUnits.every((int unit) => unit < 128),
        isTrue,
      );
    });
  });

  group('Off switches and environment detection', () {
    test('detects A2UI_DISABLE_ANALYTICS and DO_NOT_TRACK', () {
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{}),
        isFalse,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'A2UI_DISABLE_ANALYTICS': '1',
        }),
        isTrue,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'A2UI_DISABLE_ANALYTICS': 'true',
        }),
        isTrue,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'A2UI_DISABLE_ANALYTICS': '0',
        }),
        isFalse,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'A2UI_DISABLE_ANALYTICS': 'false',
        }),
        isFalse,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'DO_NOT_TRACK': '1',
        }),
        isTrue,
      );
      expect(
        isAnalyticsDisabledByEnvironment(const <String, String>{
          'DO_NOT_TRACK': '0',
        }),
        isFalse,
      );
    });

    test('detects --suppress-analytics before -- separator only', () {
      expect(
        hasSuppressAnalyticsFlag(const <String>[
          '--suppress-analytics',
          'lint',
        ]),
        isTrue,
      );
      expect(
        hasSuppressAnalyticsFlag(const <String>[
          '--suppress-analytics=true',
          'lint',
        ]),
        isTrue,
      );
      expect(hasSuppressAnalyticsFlag(const <String>['lint']), isFalse);
      expect(
        hasSuppressAnalyticsFlag(const <String>[
          'lint',
          '--',
          '--suppress-analytics',
        ]),
        isFalse,
      );
      expect(
        hasSuppressAnalyticsFlag(const <String>[
          'lint',
          '--',
          '--suppress-analytics=true',
        ]),
        isFalse,
      );
    });

    test('detects CI environments', () {
      expect(isCiEnvironment(const <String, String>{}), isFalse);
      expect(isCiEnvironment(const <String, String>{'CI': 'true'}), isTrue);
      expect(isCiEnvironment(const <String, String>{'CI': '1'}), isTrue);
      expect(isCiEnvironment(const <String, String>{'CI': 'false'}), isFalse);
      expect(isCiEnvironment(const <String, String>{'CI': '0'}), isFalse);
      expect(
        isCiEnvironment(const <String, String>{'GITHUB_ACTIONS': 'true'}),
        isTrue,
      );
      expect(
        isCiEnvironment(const <String, String>{'JENKINS_URL': 'http://ci'}),
        isTrue,
      );
      expect(
        isCiEnvironment(const <String, String>{
          'AWS_REGION': 'us-east-1',
          'CODEBUILD_INITIATOR': 'codepipeline',
        }),
        isTrue,
      );
      expect(
        isCiEnvironment(const <String, String>{'AWS_REGION': 'us-east-1'}),
        isFalse,
      );
      expect(isCiEnvironment(const <String, String>{'BOT': 'true'}), isTrue);
      expect(isCiEnvironment(const <String, String>{'BOT': 'false'}), isFalse);
      expect(isCiEnvironment(const <String, String>{'BOT': '0'}), isFalse);
      expect(
        isCiEnvironment(const <String, String>{'BOT': 'false', 'CI': 'true'}),
        isTrue,
      );
      expect(
        isCiEnvironment(const <String, String>{
          'BOT': '0',
          'GITHUB_ACTIONS': 'true',
        }),
        isTrue,
      );
    });

    test('detects allowlisted AI agents and maps free-text vars to other', () {
      expect(AiAgent.detect(const <String, String>{}), equals(AiAgent.none));
      expect(
        AiAgent.detect(const <String, String>{'CLAUDECODE': '1'}),
        equals(AiAgent.claudeCode),
      );
      expect(
        AiAgent.detect(const <String, String>{'ANTIGRAVITY_AGENT': '1'}),
        equals(AiAgent.antigravity),
      );
      expect(
        AiAgent.detect(const <String, String>{'GEMINI_CLI': '1'}),
        equals(AiAgent.gemini),
      );
      expect(
        AiAgent.detect(const <String, String>{'CURSOR_AGENT': '1'}),
        equals(AiAgent.cursor),
      );
      expect(
        AiAgent.detect(const <String, String>{'CURSOR_AGENT': '0'}),
        equals(AiAgent.none),
      );
      expect(
        AiAgent.detect(const <String, String>{
          'CURSOR_EXTENSION_HOST_ROLE': 'agent-exec',
        }),
        equals(AiAgent.cursor),
      );
      expect(
        AiAgent.detect(const <String, String>{'COPILOT_TRACE_ID': 'abc'}),
        equals(AiAgent.copilot),
      );
      expect(
        AiAgent.detect(const <String, String>{'AIDER_MODEL': 'x'}),
        equals(AiAgent.aider),
      );
      expect(
        AiAgent.detect(const <String, String>{'DEVIN': '1'}),
        equals(AiAgent.devin),
      );
      expect(
        AiAgent.detect(const <String, String>{'AMP_CURRENT_THREAD_ID': 't1'}),
        equals(AiAgent.amp),
      );
      expect(
        AiAgent.detect(const <String, String>{'AUGMENT_AGENT': '1'}),
        equals(AiAgent.augment),
      );
      expect(
        AiAgent.detect(const <String, String>{'CODEX_THREAD_ID': '1'}),
        equals(AiAgent.codex),
      );
      expect(
        AiAgent.detect(const <String, String>{'OPENCODE': '1'}),
        equals(AiAgent.openCode),
      );
      expect(
        AiAgent.detect(const <String, String>{'PI_CODING_AGENT': '1'}),
        equals(AiAgent.pi),
      );
      expect(
        AiAgent.detect(const <String, String>{'REPL_ID': '1'}),
        equals(AiAgent.replit),
      );
      expect(
        AiAgent.detect(const <String, String>{'AGENT': 'secret-internal-tool'}),
        equals(AiAgent.other),
      );
      expect(
        AiAgent.detect(const <String, String>{'AI_AGENT': 'my-private-agent'}),
        equals(AiAgent.other),
      );
      expect(
        AiAgent.detect(const <String, String>{'SWE_AGENT': '1'}),
        equals(AiAgent.other),
      );
    });
  });

  group('Analytics flags', () {
    late Directory tmpDir;
    late AnalyticsStateStore store;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('a2ui-analytics-cmd-');
      store = AnalyticsStateStore(Directory(p.join(tmpDir.path, '.a2ui')));
    });

    tearDown(() {
      if (tmpDir.existsSync()) {
        tmpDir.deleteSync(recursive: true);
      }
    });

    Future<({int exitCode, String stdout, String stderr})> runAnalyticsCmd(
      List<String> args, {
      Map<String, String> environment = const <String, String>{},
    }) async {
      final out = StringBuffer();
      final err = StringBuffer();
      final Analytics analytics = createCliAnalytics(
        args: args,
        environment: environment,
        measurementId: 'test-measurement-id',
        apiSecret: 'test-api-secret',
        stderrHasTerminal: true,
        stateDirectory: store.stateDirectory,
        transport: _DiscardingTransport(),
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

    test('disable and enable toggle persisted state', () async {
      // The first run shows the notice.
      await runAnalyticsCmd(const <String>['--help']);
      expect(store.read()!.noticeVersion, greaterThan(0));

      final ({int exitCode, String stderr, String stdout}) disableRes =
          await runAnalyticsCmd(const <String>['--disable-analytics']);
      expect(disableRes.exitCode, equals(0));
      expect(
        disableRes.stdout.trim(),
        equals('A2UI CLI usage analytics disabled.'),
      );
      expect(store.read()!.enabled, isFalse);
      expect(store.readSession(), isNull);

      final ({int exitCode, String stderr, String stdout}) enableRes =
          await runAnalyticsCmd(const <String>['--enable-analytics']);
      expect(enableRes.exitCode, equals(0));
      expect(enableRes.stdout, contains('enabled'));
      expect(store.read()!.enabled, isTrue);
      expect(store.readSession()?.clientId, isNotNull);
    });

    test('rejects a toggle flag combined with a command or other arguments '
        'without changing state', () async {
      await runAnalyticsCmd(const <String>['--help']);
      expect(store.read()!.enabled, isTrue);

      for (final args in const <List<String>>[
        <String>['lint', '--disable-analytics'],
        <String>['--disable-analytics', 'lint'],
        <String>['--disable-analytics', 'extra'],
        <String>['--disable-analytics', '--version'],
      ]) {
        final ({int exitCode, String stderr, String stdout}) res =
            await runAnalyticsCmd(args);
        expect(res.exitCode, equals(64), reason: args.join(' '));
        expect(res.stdout, isEmpty, reason: args.join(' '));
        expect(
          res.stderr,
          contains('--suppress-analytics'),
          reason: args.join(' '),
        );
        expect(store.read()!.enabled, isTrue, reason: args.join(' '));
      }

      await runAnalyticsCmd(const <String>['--disable-analytics']);
      expect(store.read()!.enabled, isFalse);

      final ({int exitCode, String stderr, String stdout}) enableRes =
          await runAnalyticsCmd(const <String>['lint', '--enable-analytics']);
      expect(enableRes.exitCode, equals(64));
      expect(enableRes.stdout, isEmpty);
      expect(enableRes.stderr, contains('--suppress-analytics'));
      expect(store.read()!.enabled, isFalse);
    });

    test('--help takes precedence over toggle flags without changing '
        'state', () async {
      await runAnalyticsCmd(const <String>['--help']);
      expect(store.read()!.enabled, isTrue);

      final ({int exitCode, String stderr, String stdout}) res =
          await runAnalyticsCmd(const <String>[
            '--disable-analytics',
            '--help',
          ]);
      expect(res.exitCode, equals(0));
      expect(res.stdout, contains('Usage: a2ui'));
      expect(store.read()!.enabled, isTrue);
    });

    test('--disable-analytics wins over --enable-analytics', () async {
      final ({int exitCode, String stderr, String stdout}) res =
          await runAnalyticsCmd(const <String>[
            '--enable-analytics',
            '--disable-analytics',
          ]);
      expect(res.exitCode, equals(0));
      expect(res.stdout.trim(), equals('A2UI CLI usage analytics disabled.'));
      expect(store.read()!.enabled, isFalse);
    });

    test(
      'top-level CLI registers the analytics flags and no analytics command',
      () async {
        final runner = A2uiCommandRunner();
        expect(runner.commands.containsKey('analytics'), isFalse);
        expect(
          runner.argParser.options.keys,
          containsAll(const <String>[
            'suppress-analytics',
            'disable-analytics',
            'enable-analytics',
          ]),
        );

        final out = StringBuffer();
        final err = StringBuffer();
        final int code = await runCli(
          const <String>['--help'],
          stdout: out,
          stderr: err,
        );
        expect(code, equals(0));
        expect(out.toString(), contains('--suppress-analytics'));
        expect(out.toString(), contains('--disable-analytics'));
        expect(out.toString(), contains('--enable-analytics'));
      },
    );
  });
}

final class _DiscardingTransport implements AnalyticsTransport {
  @override
  Future<void> send(Map<String, Object?> payload) async {}

  @override
  void close() {}
}
