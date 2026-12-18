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

import 'package:a2ui_cli/src/update_check.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

typedef _SeenRequest = ({
  String method,
  Uri uri,
  Map<String, List<String>> headers,
});

/// The JSON body GitHub returns for a list of tag names.
String _tagList(List<String> tags) => jsonEncode([
  for (final String tag in tags)
    {
      'ref': 'refs/tags/$tag',
      'node_id': 'REF_$tag',
      'object': {'sha': '0' * 40, 'type': 'commit'},
    },
]);

Future<void> _reply(
  HttpRequest request, {
  int status = HttpStatus.ok,
  required String body,
}) async {
  request.response
    ..statusCode = status
    ..headers.contentType = ContentType.json
    ..write(body);
  await request.response.close();
}

void main() {
  group('detectInstallMethod', () {
    test('a binary compiled with a version define is a release binary', () {
      for (final executable in [
        '/home/me/.local/bin/a2ui',
        r'C:\Users\me\AppData\Local\Programs\a2ui\bin\a2ui.exe',
      ]) {
        expect(
          detectInstallMethod(
            hasVersionDefine: true,
            script: Uri.file('/home/me/.local/bin/a2ui'),
            resolvedExecutable: executable,
          ),
          InstallMethod.releaseBinary,
          reason: executable,
        );
      }
    });

    test('a binary not named a2ui is unknown even with a version define', () {
      for (final String? executable in [
        '/home/me/Downloads/a2ui-linux-x64',
        '/src/dist/a2ui-darwin-arm64',
        r'C:\Users\me\Downloads\a2ui-windows-x64.exe',
        null,
      ]) {
        expect(
          detectInstallMethod(
            hasVersionDefine: true,
            script: Uri.file('/home/me/Downloads/a2ui-linux-x64'),
            resolvedExecutable: executable,
          ),
          InstallMethod.unknown,
          reason: executable ?? 'null',
        );
      }
    });

    group('for a snapshot under global_packages', () {
      late Directory cache;

      /// Creates what `dart pub global activate` leaves for `a2ui_cli` and
      /// returns the snapshot's URI. [source] is the source the lockfile
      /// gives for `a2ui_cli`, and `null` leaves the lockfile out.
      Uri activate({required String? source}) {
        final String package = p.join(
          cache.path,
          'global_packages',
          'a2ui_cli',
        );
        final snapshot = File(
          p.join(package, 'bin', 'a2ui.dart-3.13.5.snapshot'),
        )..createSync(recursive: true);
        if (source != null) {
          File(p.join(package, 'pubspec.lock')).writeAsStringSync(
            'packages:\n'
            '  a2ui_cli:\n'
            '    dependency: "direct main"\n'
            '    description:\n'
            '      name: a2ui_cli\n'
            '    source: $source\n'
            '    version: "0.6.0"\n'
            '  args:\n'
            '    dependency: transitive\n'
            '    source: hosted\n',
          );
        }
        return snapshot.uri;
      }

      InstallMethod detect(Uri script) => detectInstallMethod(
        hasVersionDefine: false,
        script: script,
        resolvedExecutable: '/opt/dart-sdk/bin/dart',
      );

      setUp(() {
        cache = Directory.systemTemp.createTempSync('a2ui pub cache 100%');
      });

      tearDown(() => cache.deleteSync(recursive: true));

      test('a hosted package was activated from pub.dev', () {
        expect(
          detect(activate(source: 'hosted')),
          InstallMethod.pubGlobalActivate,
        );
      });

      test('a package from git or with no lockfile is unknown', () {
        expect(detect(activate(source: 'git')), InstallMethod.unknown);
        expect(detect(activate(source: null)), InstallMethod.unknown);
      });
    });

    test('a checkout below a directory named global_packages is unknown', () {
      expect(
        detectInstallMethod(
          hasVersionDefine: false,
          script: Uri.file(
            '/src/global_packages/a2ui/dart/a2ui_cli/bin/a2ui.dart',
          ),
          resolvedExecutable: '/opt/dart-sdk/bin/dart',
        ),
        InstallMethod.unknown,
      );
    });

    test('a source run with the version define is unknown', () {
      for (final executable in [
        '/opt/dart-sdk/bin/dart',
        r'C:\tools\dart-sdk\bin\dart.exe',
      ]) {
        expect(
          detectInstallMethod(
            hasVersionDefine: true,
            script: Uri.file('/src/a2ui/dart/a2ui_cli/bin/a2ui.dart'),
            resolvedExecutable: executable,
          ),
          InstallMethod.unknown,
          reason: executable,
        );
      }
    });

    test('a percent sign in the path of the executable is not decoded', () {
      expect(
        detectInstallMethod(
          hasVersionDefine: false,
          script: Uri.file('/unused'),
          resolvedExecutable:
              '/home/100%dir/app-bundles/a2ui_cli/hosted/0.6.0/bundle/bin/a2ui',
        ),
        InstallMethod.dartInstall,
      );
    });

    test('a hosted app bundle was installed with dart install', () {
      for (final executable in [
        '/home/me/.local/state/Dart/install/app-bundles/a2ui_cli/hosted/0.6.0/bundle/bin/a2ui',
        r'C:\Users\me\AppData\Local\Dart\install\app-bundles\a2ui_cli\hosted\0.6.0\bundle\bin\a2ui.exe',
      ]) {
        expect(
          detectInstallMethod(
            hasVersionDefine: false,
            script: Uri.file('/unused'),
            resolvedExecutable: executable,
          ),
          InstallMethod.dartInstall,
          reason: executable,
        );
      }
    });

    test('a source checkout is unknown', () {
      expect(
        detectInstallMethod(
          hasVersionDefine: false,
          script: Uri.file('/src/a2ui/dart/a2ui_cli/bin/a2ui.dart'),
          resolvedExecutable: '/opt/dart-sdk/bin/dart',
        ),
        InstallMethod.unknown,
      );
    });
  });

  test('updateCommandFor names the command for each install method', () {
    const scripts =
        'https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public';
    expect(
      updateCommandFor(InstallMethod.releaseBinary, isWindows: false),
      'curl -fsSL $scripts/install_cli.sh | sh',
    );
    expect(
      updateCommandFor(InstallMethod.releaseBinary, isWindows: true),
      'irm $scripts/install_cli.ps1 | iex',
    );
    expect(
      updateCommandFor(InstallMethod.dartInstall, isWindows: false),
      'dart install a2ui_cli',
    );
    expect(
      updateCommandFor(InstallMethod.pubGlobalActivate, isWindows: true),
      'dart pub global activate a2ui_cli',
    );
    expect(updateCommandFor(InstallMethod.unknown, isWindows: false), isNull);
  });

  test('updateCommandFor passes a custom install directory to the script', () {
    const scripts =
        'https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public';
    expect(
      updateCommandFor(
        InstallMethod.releaseBinary,
        isWindows: false,
        installDirectory: "/opt/it's here/bin",
      ),
      'curl -fsSL $scripts/install_cli.sh | '
      r"A2UI_INSTALL_DIR='/opt/it'\''s here/bin' sh",
    );
    expect(
      updateCommandFor(
        InstallMethod.releaseBinary,
        isWindows: true,
        installDirectory: r"D:\Dev Tools\o'brien",
      ),
      r"$env:A2UI_INSTALL_DIR = 'D:\Dev Tools\o''brien'; "
      'irm $scripts/install_cli.ps1 | iex',
    );
    expect(
      updateCommandFor(
        InstallMethod.dartInstall,
        isWindows: false,
        installDirectory: '/opt/bin',
      ),
      'dart install a2ui_cli',
    );
  });

  group('customInstallDirectory', () {
    test("is null in the install script's default directory", () {
      expect(
        customInstallDirectory('/home/me/.local/bin/a2ui', {
          'HOME': '/home/me',
        }, isWindows: false),
        isNull,
      );
      expect(
        customInstallDirectory('/home/me/bin/a2ui', {
          'HOME': '/home/me',
          'XDG_BIN_HOME': '/home/me/bin/',
        }, isWindows: false),
        isNull,
      );
      expect(
        customInstallDirectory(
          r'c:\users\me\appdata\local\programs\a2ui\bin\a2ui.exe',
          {'LOCALAPPDATA': r'C:\Users\Me\AppData\Local'},
          isWindows: true,
        ),
        isNull,
      );
    });

    test('is the directory of the executable anywhere else', () {
      expect(
        customInstallDirectory('/opt/tools/a2ui', {
          'HOME': '/home/me',
        }, isWindows: false),
        '/opt/tools',
      );
      expect(
        customInstallDirectory('/home/me/.local/bin/a2ui', {
          'HOME': '/home/me',
          'XDG_BIN_HOME': '/home/me/bin',
        }, isWindows: false),
        '/home/me/.local/bin',
      );
      expect(
        customInstallDirectory('/opt/tools/a2ui', {}, isWindows: false),
        '/opt/tools',
      );
      expect(
        customInstallDirectory(r'D:\tools\a2ui.exe', {
          'LOCALAPPDATA': r'C:\Users\Me\AppData\Local',
        }, isWindows: true),
        r'D:\tools',
      );
    });

    test('follows links in the default directory', () {
      final Directory temp = Directory.systemTemp.createTempSync(
        'a2ui_install_dir_test',
      );
      addTearDown(() => temp.deleteSync(recursive: true));
      final binDirectory = Directory(p.join(temp.path, 'real', '.local', 'bin'))
        ..createSync(recursive: true);
      final link = Link(p.join(temp.path, 'home'))
        ..createSync(p.join(temp.path, 'real'));

      expect(
        customInstallDirectory(
          p.join(binDirectory.resolveSymbolicLinksSync(), 'a2ui'),
          {'HOME': link.path},
          isWindows: false,
        ),
        isNull,
      );
    }, skip: Platform.isWindows ? 'needs symbolic links' : null);
  });

  group('UpdateCheck', () {
    late Directory home;
    late HttpServer server;
    late List<_SeenRequest> seen;
    late Future<void> Function(HttpRequest request) respond;
    late List<_SeenRequest> releasesSeen;
    late Future<void> Function(HttpRequest request) respondRelease;
    late DateTime now;

    File stateFile() =>
        File(p.join(home.path, '.a2ui', 'cache', 'update_check.json'));

    Map<String, Object?> readState() =>
        jsonDecode(stateFile().readAsStringSync()) as Map<String, Object?>;

    UpdateCheck newCheck({
      String currentVersion = '0.6.0',
      InstallMethod installMethod = InstallMethod.releaseBinary,
      String? installDirectory,
      Map<String, String>? environment,
      bool stderrHasTerminal = true,
      bool isWindows = false,
      Duration timeout = const Duration(seconds: 10),
    }) => UpdateCheck(
      currentVersion: currentVersion,
      installMethod: installMethod,
      installDirectory: installDirectory,
      environment: environment ?? {'HOME': home.path},
      stderrHasTerminal: stderrHasTerminal,
      isWindows: isWindows,
      repositoryApi: Uri.parse('http://127.0.0.1:${server.port}/repo'),
      timeout: timeout,
      clock: () => now,
    );

    Future<String?> run(UpdateCheck check) {
      check.start();
      return check.finish();
    }

    setUp(() async {
      home = Directory.systemTemp.createTempSync('a2ui_update_check_test');
      now = DateTime.utc(2026, 12, 10, 12);
      seen = [];
      respond = (request) =>
          _reply(request, body: _tagList(['cli-v0.6.0', 'cli-v0.7.0']));
      releasesSeen = [];
      respondRelease = (request) =>
          _reply(request, body: '{"draft":false,"prerelease":false}');
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((HttpRequest request) async {
        final headers = <String, List<String>>{};
        request.headers.forEach((String name, List<String> values) {
          headers[name] = values;
        });
        final _SeenRequest record = (
          method: request.method,
          uri: request.uri,
          headers: headers,
        );
        if (request.uri.path.contains('/releases/tags/')) {
          releasesSeen.add(record);
          await respondRelease(request);
        } else {
          seen.add(record);
          await respond(request);
        }
      });
    });

    tearDown(() async {
      await server.close(force: true);
      home.deleteSync(recursive: true);
    });

    test('returns a notice when a newer release exists', () async {
      expect(
        await run(newCheck()),
        '\n'
        'A2UI CLI update available: 0.6.0 \u2192 0.7.0\n'
        'To update, run:\n'
        '  curl -fsSL https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.sh | sh\n'
        'To turn off this check, set A2UI_NO_UPDATE_CHECK=1.',
      );
      expect(seen, hasLength(1));
      expect(readState(), {
        'last_checked': '2026-12-10T12:00:00.000Z',
        'latest_version': '0.7.0',
        'last_notified': '2026-12-10T12:00:00.000Z',
      });
    });

    test('the request names no version, platform or user', () async {
      await run(newCheck());

      final _SeenRequest request = seen.single;
      expect(request.method, 'GET');
      expect(request.uri.path, '/repo/git/matching-refs/tags/cli-v');
      expect(request.uri.query, isEmpty);
      expect(request.headers['user-agent'], ['a2ui-cli']);
      expect(request.headers['accept'], ['application/vnd.github+json']);
      expect(
        request.headers.keys.toSet().difference({
          'user-agent',
          'accept',
          'accept-encoding',
          'content-length',
          'host',
        }),
        isEmpty,
      );
    });

    test('names the Windows command and state directory on Windows', () async {
      final String? notice = await run(
        newCheck(environment: {'APPDATA': home.path}, isWindows: true),
      );

      expect(notice, contains('install_cli.ps1 | iex'));
      expect(
        File(p.join(home.path, 'a2ui', 'cache', 'update_check.json'))
            .existsSync(),
        isTrue,
      );
    });

    test('names the install directory of a binary outside the default '
        'directory', () async {
      expect(
        await run(newCheck(installDirectory: '/opt/tools')),
        contains("install_cli.sh | A2UI_INSTALL_DIR='/opt/tools' sh\n"),
      );
    });

    test('picks the highest release among the refs', () async {
      respond = (request) => _reply(
        request,
        body: jsonEncode([
          ...jsonDecode(
            _tagList([
              'cli-v0.9.0',
              'cli-v0.10.0',
              'cli-v0.11.0-rc.1',
              'cli-vnext',
              'v9.9.9',
            ]),
          ) as List<Object?>,
          'not an object',
          {'ref': 7},
        ]),
      );

      expect(await run(newCheck()), contains('0.6.0 \u2192 0.10.0\n'));
    });

    test('asks for the release of a newer tag', () async {
      await run(newCheck());

      final _SeenRequest request = releasesSeen.single;
      expect(request.method, 'GET');
      expect(request.uri.path, '/repo/releases/tags/cli-v0.7.0');
      expect(request.uri.query, isEmpty);
      expect(request.headers['user-agent'], ['a2ui-cli']);
      expect(request.headers['accept'], ['application/vnd.github+json']);
    });

    test('does not ask for a release when no tag is newer', () async {
      await run(newCheck(currentVersion: '0.7.0'));

      expect(seen, hasLength(1));
      expect(releasesSeen, isEmpty);
    });

    test('returns nothing while the newest tag has no published '
        'release', () async {
      final unpublished = <Future<void> Function(HttpRequest)>[
        (request) => _reply(request, status: HttpStatus.notFound, body: '{}'),
        (request) => _reply(request, body: '{"draft":true,"prerelease":false}'),
        (request) => _reply(request, body: '{"draft":false,"prerelease":true}'),
        (request) => _reply(request, body: '[]'),
      ];
      for (final response in unpublished) {
        respondRelease = response;
        expect(await run(newCheck()), isNull);
        expect(readState().containsKey('latest_version'), isFalse);
        now = now.add(const Duration(days: 1));
      }
      expect(releasesSeen, hasLength(4));
    });

    test('keeps naming the last published release while a newer tag has '
        'none', () async {
      expect(await run(newCheck()), contains('0.6.0 \u2192 0.7.0'));

      now = now.add(const Duration(days: 1));
      respond = (request) =>
          _reply(request, body: _tagList(['cli-v0.7.0', 'cli-v0.8.0']));
      respondRelease = (request) =>
          _reply(request, status: HttpStatus.notFound, body: '{}');
      expect(await run(newCheck()), contains('0.6.0 \u2192 0.7.0'));
    });

    test('returns nothing when no release is newer', () async {
      expect(await run(newCheck(currentVersion: '0.7.0')), isNull);
      expect(seen, hasLength(1));
      expect(readState(), {
        'last_checked': '2026-12-10T12:00:00.000Z',
        'latest_version': '0.7.0',
      });
    });

    test('asks and notifies at most once a day', () async {
      expect(await run(newCheck()), isNotNull);

      now = now.add(const Duration(hours: 23, minutes: 59));
      expect(await run(newCheck()), isNull);
      expect(seen, hasLength(1));

      now = now.add(const Duration(minutes: 1));
      expect(await run(newCheck()), isNotNull);
      expect(seen, hasLength(2));
    });

    test('repeats the notice from the saved release when a later request '
        'fails', () async {
      expect(await run(newCheck()), isNotNull);

      now = now.add(const Duration(days: 1));
      respond = (request) => _reply(
        request,
        status: HttpStatus.internalServerError,
        body: _tagList(['cli-v0.9.0']),
      );
      expect(await run(newCheck()), contains('0.6.0 \u2192 0.7.0\n'));
      expect(seen, hasLength(2));
    });

    test('does not repeat a failed request within a day', () async {
      respond = (request) => _reply(
        request,
        status: HttpStatus.forbidden,
        body: '{"message":"API rate limit exceeded"}',
      );
      expect(await run(newCheck()), isNull);

      now = now.add(const Duration(hours: 1));
      expect(await run(newCheck()), isNull);
      expect(seen, hasLength(1));
    });

    test('gives up when the server does not answer in time', () async {
      respond = (request) => Completer<void>().future;

      final Future<String?> result = run(
        newCheck(timeout: const Duration(milliseconds: 200)),
      );

      expect(await result.timeout(const Duration(seconds: 10)), isNull);
      expect(seen, hasLength(1));
    });

    test('ignores a response that is not a tag list', () async {
      for (final body in ['not json', '{"message":"nope"}', '[1, "x"]']) {
        respond = (request) => _reply(request, body: body);
        expect(await run(newCheck()), isNull, reason: body);
        now = now.add(const Duration(days: 1));
      }
      expect(seen, hasLength(3));
    });

    test('asks again when the saved time is in the future', () async {
      stateFile()
        ..parent.createSync(recursive: true)
        ..writeAsStringSync('{"last_checked":"2030-01-01T00:00:00.000Z"}');

      expect(await run(newCheck()), isNotNull);
      expect(seen, hasLength(1));
    });

    test('treats an unreadable state file as no state', () async {
      stateFile()
        ..parent.createSync(recursive: true)
        ..writeAsStringSync('{{{');

      expect(await run(newCheck()), isNotNull);
      expect(seen, hasLength(1));
    });

    test('sends nothing when the state file cannot be written', () async {
      // A file where the cache directory should be makes every write fail.
      File(p.join(home.path, '.a2ui', 'cache')).createSync(recursive: true);

      final UpdateCheck check = newCheck();
      expect(check.isEnabled, isTrue);
      expect(await run(check), isNull);
      expect(seen, isEmpty);
    });

    test('returns nothing when the time of the notice cannot be '
        'saved', () async {
      stateFile()
        ..parent.createSync(recursive: true)
        ..writeAsStringSync(
          '{"last_checked":"2026-12-01T00:00:00.000Z",'
          '"latest_version":"0.7.0"}',
        );
      Process.runSync('chmod', ['444', stateFile().path]);
      try {
        stateFile().openSync(mode: FileMode.append).closeSync();
        markTestSkipped('this user can write to a read-only file');
        return;
      } on FileSystemException {
        // The file is read-only for this user, as the test needs.
      }

      expect(await run(newCheck()), isNull);
      expect(await run(newCheck()), isNull);
      expect(seen, isEmpty);
    }, skip: Platform.isWindows ? 'needs chmod' : null);

    test('finish returns nothing when start was not called', () async {
      expect(await newCheck().finish(), isNull);
      expect(seen, isEmpty);
    });

    group('is off and sends nothing', () {
      Future<void> expectOff(UpdateCheck check) async {
        expect(check.isEnabled, isFalse);
        expect(await run(check), isNull);
        expect(seen, isEmpty);
        expect(Directory(p.join(home.path, '.a2ui')).existsSync(), isFalse);
      }

      test('when A2UI_NO_UPDATE_CHECK is set', () async {
        await expectOff(
          newCheck(
            environment: {'HOME': home.path, 'A2UI_NO_UPDATE_CHECK': '1'},
          ),
        );
      });

      test('when CI is set', () async {
        await expectOff(
          newCheck(environment: {'HOME': home.path, 'CI': 'true'}),
        );
      });

      test('when standard error is not a terminal', () async {
        await expectOff(newCheck(stderrHasTerminal: false));
      });

      test('when the install method is unknown', () async {
        await expectOff(newCheck(installMethod: InstallMethod.unknown));
      });

      test('when the running version is a pre-release', () async {
        await expectOff(newCheck(currentVersion: '0.7.0-dev.1'));
      });

      test('when the home directory is unset or missing', () async {
        await expectOff(newCheck(environment: {}));
        await expectOff(
          newCheck(environment: {'HOME': p.join(home.path, 'missing')}),
        );
      });
    });

    test('stays on when the variables are set to 0 or false', () {
      expect(
        newCheck(
          environment: {
            'HOME': home.path,
            'A2UI_NO_UPDATE_CHECK': '0',
            'CI': 'false',
          },
        ).isEnabled,
        isTrue,
      );
    });
  });
}
