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
import 'package:args/command_runner.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

const Map<String, Object?> _v1BasicCaps = <String, Object?>{
  '1.0': <String, Object?>{
    'supportedCatalogIds': <String>[a2uiV1BasicCatalogId],
  },
};

String _findRepoRoot() {
  Directory dir = Directory.current.absolute;
  while (true) {
    if (File(p.join(dir.path, 'pubspec.yaml')).existsSync() &&
        Directory(p.join(dir.path, 'conformance')).existsSync()) {
      return dir.path;
    }
    final Directory parent = dir.parent;
    if (parent.path == dir.path) {
      throw StateError('Could not locate repo root.');
    }
    dir = parent;
  }
}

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

VerifierEngine _makeEngine({
  List<String> scenarios = const <String>[],
  VerifierMode? mode,
  Duration probeTimeout = const Duration(seconds: 5),
}) {
  final VerifierBundle bundle = defaultVerifierBundle();
  final List<VerifierCase> all = loadVerifierCases(bundle);
  final List<VerifierCase> selected = selectVerifierCases(
    all,
    scenarioNames: scenarios,
    mode: mode,
  );
  return VerifierEngine(
    allCases: all,
    selectedCases: selected,
    validator: InboundSchemaValidator.fromSchemaTexts(bundle.schemas),
    verifierVersion: '0.7.0',
    probeTimeout: probeTimeout,
  );
}

Future<({int statusCode, HttpHeaders headers, String body})> _httpRequest(
  HttpClient client,
  String method,
  Uri url, {
  Map<String, String> headers = const <String, String>{},
  Object? jsonBody,
  String? rawBody,
}) async {
  final HttpClientRequest req = await client.openUrl(method, url);
  for (final MapEntry<String, String> e in headers.entries) {
    req.headers.set(e.key, e.value);
  }
  if (jsonBody != null) {
    req.headers.contentType = ContentType.json;
    req.write(jsonEncode(jsonBody));
  } else if (rawBody != null) {
    req.write(rawBody);
  }
  final HttpClientResponse res = await req.close();
  final String body = await utf8.decoder.bind(res).join();
  return (statusCode: res.statusCode, headers: res.headers, body: body);
}

void main() {
  group('A2aVerifierServer HTTP/SSE', () {
    late A2aVerifierServer server;
    late Uri baseUrl;
    late HttpClient client;

    setUp(() async {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['missing_surface_error'],
      );
      server = A2aVerifierServer(
        engine: engine,
        verifierVersion: '0.7.0',
        port: 0,
      );
      baseUrl = await server.start();
      client = HttpClient();
    });

    tearDown(() async {
      client.close(force: true);
      await server.close(force: true);
    });

    test(
      'serves A2A 0.3.0 agent card with description, skills, and extension',
      () async {
        final ({String body, HttpHeaders headers, int statusCode}) res =
            await _httpRequest(
              client,
              'GET',
              baseUrl.resolve('.well-known/agent-card.json'),
            );
        expect(res.statusCode, equals(200));
        final card = jsonDecode(res.body) as Map<String, Object?>;
        expect(card['protocolVersion'], equals('0.3.0'));
        expect(card['description'], isA<String>());
        expect(card['skills'], isA<List<Object?>>());
        expect(card['skills']! as List<Object?>, isNotEmpty);
        final ext =
            ((card['capabilities']! as Map<String, Object?>)['extensions']!
                        as List<Object?>)
                    .single!
                as Map<String, Object?>;
        expect(ext['uri'], equals(a2uiV1ExtensionUri));
        expect(ext['description'], isA<String>());
        expect(
          (ext['params']! as Map<String, Object?>)['acceptsInlineCatalogs'],
          isFalse,
        );
      },
    );

    test(
      'enforces localhost-only CORS and echoes only activated v1.0 URI',
      () async {
        final ({String body, HttpHeaders headers, int statusCode}) okCors =
            await _httpRequest(
              client,
              'OPTIONS',
              baseUrl,
              headers: const <String, String>{
                'Origin': 'http://localhost:5174',
              },
            );
        expect(okCors.statusCode, equals(204));
        expect(
          okCors.headers.value('access-control-allow-origin'),
          equals('http://localhost:5174'),
        );
        expect(okCors.headers.value('access-control-allow-headers'), isNull);

        final ({String body, HttpHeaders headers, int statusCode})
        preflightWithHeaders = await _httpRequest(
          client,
          'OPTIONS',
          baseUrl,
          headers: const <String, String>{
            'Origin': 'http://localhost:5174',
            'Access-Control-Request-Headers': 'content-type, x-a2a-extensions',
          },
        );
        expect(preflightWithHeaders.statusCode, equals(204));
        expect(
          preflightWithHeaders.headers.value('access-control-allow-headers'),
          equals('content-type, x-a2a-extensions'),
        );

        final ({String body, HttpHeaders headers, int statusCode}) badCors =
            await _httpRequest(
              client,
              'OPTIONS',
              baseUrl,
              headers: const <String, String>{'Origin': 'https://evil.example'},
            );
        expect(badCors.headers.value('access-control-allow-origin'), isNull);

        final ({String body, HttpHeaders headers, int statusCode}) send =
            await _httpRequest(
              client,
              'POST',
              baseUrl,
              headers: const <String, String>{
                'X-A2A-Extensions':
                    'https://example.com/other, $a2uiV1ExtensionUri ',
              },
              jsonBody: <String, Object?>{
                'jsonrpc': '2.0',
                'id': 1,
                'method': 'message/send',
                'params': <String, Object?>{
                  'message': <String, Object?>{
                    'contextId': 'ctx-1',
                    'taskId': 'task-1',
                    'parts': <Object?>[
                      <String, Object?>{'kind': 'text', 'text': 'status'},
                    ],
                  },
                },
              },
            );
        expect(send.statusCode, equals(200));
        expect(
          send.headers.value('x-a2a-extensions'),
          equals(a2uiV1ExtensionUri),
        );
      },
    );

    test(
      'streams SSE events, accepts array DataPart, cancels task, and resets',
      () async {
        final ({String body, HttpHeaders headers, int statusCode}) streamRes =
            await _httpRequest(
              client,
              'POST',
              baseUrl,
              jsonBody: <String, Object?>{
                'jsonrpc': '2.0',
                'id': 'req-1',
                'method': 'message/stream',
                'params': <String, Object?>{
                  'message': <String, Object?>{
                    'contextId': 'sse-1',
                    'taskId': 'task-sse',
                    'parts': <Object?>[
                      <String, Object?>{
                        'kind': 'data',
                        'data': <String, Object?>{'ignored': true},
                        'metadata': <String, Object?>{
                          'a2uiRendererCapabilities': _v1BasicCaps,
                        },
                      },
                      <String, Object?>{'kind': 'text', 'text': 'Show a card'},
                    ],
                  },
                },
              },
            );
        expect(streamRes.statusCode, equals(200));
        expect(
          streamRes.headers.value('content-type'),
          contains('text/event-stream'),
        );
        final List<Map<String, Object?>> events = streamRes.body
            .split('\n\n')
            .where((chunk) => chunk.startsWith('data: '))
            .map(
              (chunk) =>
                  (jsonDecode(chunk.substring(6))
                          as Map<String, Object?>)['result']!
                      as Map<String, Object?>,
            )
            .toList();
        expect(events.first['kind'], equals('task'));
        expect(events.last['final'], isTrue);
        expect(
          (events.last['status']! as Map<String, Object?>)['state'],
          equals('completed'),
        );

        // Reply using array DataPart.data encoding.
        await _httpRequest(
          client,
          'POST',
          baseUrl,
          jsonBody: <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'req-2',
            'method': 'message/send',
            'params': <String, Object?>{
              'message': <String, Object?>{
                'contextId': 'sse-1',
                'parts': <Object?>[
                  <String, Object?>{
                    'kind': 'data',
                    'metadata': <String, Object?>{'mimeType': a2uiMimeType},
                    'data': <Object?>[
                      <String, Object?>{
                        'version': '1.0',
                        'error': <String, Object?>{
                          'code': 'INTEGRITY_ERROR',
                          'surfaceId': 'missing',
                          'message': 'not found',
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        );

        final ({String body, HttpHeaders headers, int statusCode}) reportRes =
            await _httpRequest(client, 'GET', baseUrl.resolve('verify/report'));
        final reportJson = jsonDecode(reportRes.body) as Map<String, Object?>;
        expect(
          reportJson['observedDataPartEncodings'],
          equals(<String>['array']),
        );
        expect(reportJson['warnings'], isEmpty);
        expect(
          (reportJson['summary']! as Map<String, Object?>)['passed'],
          equals(1),
        );

        final ({String body, HttpHeaders headers, int statusCode}) cancelOk =
            await _httpRequest(
              client,
              'POST',
              baseUrl,
              jsonBody: const <String, Object?>{
                'jsonrpc': '2.0',
                'id': 3,
                'method': 'tasks/cancel',
                'params': <String, Object?>{'id': 'task-sse'},
              },
            );
        final Object? cancelResult =
            (jsonDecode(cancelOk.body) as Map<String, Object?>)['result'];
        final Object? cancelStatus = cancelResult is Map<String, Object?>
            ? cancelResult['status']
            : null;
        expect(cancelStatus, isA<Map<String, Object?>>());
        expect(cancelStatus, containsPair('state', 'canceled'));
        expect(
          cancelStatus is Map<String, Object?> ? cancelStatus['message'] : null,
          isA<Map<String, Object?>>(),
        );

        final ({String body, HttpHeaders headers, int statusCode}) resetRes =
            await _httpRequest(client, 'POST', baseUrl.resolve('verify/reset'));
        expect(resetRes.statusCode, equals(200));

        final ({String body, HttpHeaders headers, int statusCode})
        cancelMissing = await _httpRequest(
          client,
          'POST',
          baseUrl,
          jsonBody: const <String, Object?>{
            'jsonrpc': '2.0',
            'id': 4,
            'method': 'tasks/cancel',
            'params': <String, Object?>{'id': 'task-sse'},
          },
        );
        expect(
          ((jsonDecode(cancelMissing.body) as Map<String, Object?>)['error']!
              as Map<String, Object?>)['code'],
          equals(-32001),
        );
      },
    );

    test('returns JSON-RPC error codes and 404 for unknown routes', () async {
      final ({String body, HttpHeaders headers, int statusCode}) parseErr =
          await _httpRequest(client, 'POST', baseUrl, rawBody: '{bad');
      expect(
        ((jsonDecode(parseErr.body) as Map<String, Object?>)['error']!
            as Map<String, Object?>)['code'],
        equals(-32700),
      );

      final ({String body, HttpHeaders headers, int statusCode}) invalidReq =
          await _httpRequest(
            client,
            'POST',
            baseUrl,
            jsonBody: const <String, Object?>{'jsonrpc': '1.0', 'id': 1},
          );
      expect(
        ((jsonDecode(invalidReq.body) as Map<String, Object?>)['error']!
            as Map<String, Object?>)['code'],
        equals(-32600),
      );

      final ({String body, HttpHeaders headers, int statusCode}) noMethod =
          await _httpRequest(
            client,
            'POST',
            baseUrl,
            jsonBody: const <String, Object?>{
              'jsonrpc': '2.0',
              'id': 2,
              'method': 'nope',
            },
          );
      expect(
        ((jsonDecode(noMethod.body) as Map<String, Object?>)['error']!
            as Map<String, Object?>)['code'],
        equals(-32601),
      );

      final ({String body, HttpHeaders headers, int statusCode}) notFound =
          await _httpRequest(client, 'GET', baseUrl.resolve('unknown'));
      expect(notFound.statusCode, equals(404));
    });
  });

  group('VerifyClientCommand CLI', () {
    late Directory tmpDir;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('verify-cli-test-');
    });

    tearDown(() {
      if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
    });

    test('prints help and rejects invalid arguments with exit 64', () async {
      final out = StringBuffer();
      final err = StringBuffer();
      expect(
        await runCli(
          const <String>['verify', '--help'],
          stdout: out,
          stderr: err,
        ),
        equals(0),
      );
      expect(out.toString(), contains('client'));

      for (final badArgs in const <List<String>>[
        <String>['verify', 'client', '--cmd', ''],
        <String>['verify', 'client', '--cmd', '   '],
        <String>['verify', 'client', '--port', '99999'],
        <String>['verify', 'client', '--timeout', '0'],
        <String>['verify', 'client', '--probe-timeout', '-1'],
        <String>['verify', 'client', '--chunk-delay-ms', '-5'],
        <String>['verify', 'client', '--harness', '../bad'],
        <String>['verify', 'client', '--scenario', 'nope'],
        <String>[
          'verify',
          'client',
          '--scenario',
          'login_form_action',
          '--mode',
          'auto',
        ],
        <String>[
          'verify',
          'client',
          '--scenario',
          'test_error_response_create_surface_invalid_theme_property',
        ],
      ]) {
        expect(
          await runCli(badArgs, stdout: StringBuffer(), stderr: StringBuffer()),
          equals(64),
          reason: badArgs.join(' '),
        );
      }

      expect(
        await runCli(
          <String>['verify', 'client', '--suite', p.join(tmpDir.path, 'nope')],
          stdout: StringBuffer(),
          stderr: StringBuffer(),
        ),
        equals(1),
      );
    });

    test('runs --cmd driver, writes report and valid manifest JSONL, and overwrites', () async {
      final driver = File(p.join(tmpDir.path, 'driver.dart'))
        ..writeAsStringSync('''
import 'dart:convert';
import 'dart:io';

Future<void> main() async {
  final url = Uri.parse(Platform.environment['A2UI_VERIFIER_URL']!);
  final client = HttpClient();
  Future<void> post(Map<String, Object?> body) async {
    final req = await client.postUrl(url);
    req.headers.contentType = ContentType.json;
    req.write(jsonEncode(body));
    final res = await req.close();
    await res.drain<void>();
  }
  await post({
    'jsonrpc': '2.0',
    'id': 1,
    'method': 'message/send',
    'params': {
      'message': {
        'contextId': 'd1',
        'metadata': {
          'a2uiRendererCapabilities': {
            '1.0': {'supportedCatalogIds': ['$a2uiV1BasicCatalogId']},
          },
        },
        'parts': [{'kind': 'text', 'text': 'Show a card'}],
      },
    },
  });
  await post({
    'jsonrpc': '2.0',
    'id': 2,
    'method': 'message/send',
    'params': {
      'message': {
        'contextId': 'd1',
        'parts': [
          {
            'kind': 'data',
            'metadata': {'mimeType': '$a2uiMimeType'},
            'data': {
              'version': '1.0',
              'error': {
                'code': 'INTEGRITY_ERROR',
                'surfaceId': 'missing',
                'message': 'not found',
              },
            },
          },
        ],
      },
    },
  });
  client.close();
}
''');
      final String reportPath = p.join(tmpDir.path, 'out', 'report.json');
      final String manifestDir = p.join(tmpDir.path, 'manifests');
      Directory(manifestDir).createSync(recursive: true);
      // Pre-seed stale line to confirm overwrite/truncate (no duplicates).
      File(p.join(manifestDir, 'demo.jsonl'))
          .writeAsStringSync('{"stale":1}\n');

      final cmd = '"${_dartExecutable()}" run "${driver.path}"';
      final int code = await runCli(
        <String>[
          'verify',
          'client',
          '--scenario',
          'missing_surface_error',
          '--cmd',
          cmd,
          '--report-json',
          reportPath,
          '--manifest-dir',
          manifestDir,
          '--harness',
          'demo',
        ],
        stdout: StringBuffer(),
        stderr: StringBuffer(),
      );
      expect(code, equals(0));
      expect(File(reportPath).existsSync(), isTrue);

      final List<String> lines = File(p.join(manifestDir, 'demo.jsonl'))
          .readAsLinesSync();
      expect(lines, hasLength(1));
      final Object? record = normalizeJsonValue(jsonDecode(lines.single));
      final manifestSchemaMap =
          normalizeJsonValue(
                  jsonDecode(
                    File(
                      p.join(
                        _findRepoRoot(),
                        'conformance',
                        'executed_case_manifest.schema.json',
                      ),
                    ).readAsStringSync(),
                  ),
                )!
                as Map<String, Object?>
            ..remove(r'$schema')
            ..remove(r'$id');
      expect(Schema.fromMap(manifestSchemaMap).validateSync(record), isEmpty);
      expect(
        record,
        equals(const <String, Object?>{
          'harness': 'demo',
          'suite': 'e2e/missing_surface_error.yaml',
          'case': 'missing_surface_error',
          'status': 'passed',
        }),
      );
    });

    test('exits 1 and still writes report on unrun case, failing child, and timeout', () async {
      final String rUnrun = p.join(tmpDir.path, 'unrun.json');
      final String mUnrun = p.join(tmpDir.path, 'm_unrun');
      expect(
        await runCli(
          <String>[
            'verify',
            'client',
            '--scenario',
            'missing_surface_error',
            '--cmd',
            'exit 0',
            '--report-json',
            rUnrun,
            '--manifest-dir',
            mUnrun,
          ],
          stdout: StringBuffer(),
          stderr: StringBuffer(),
        ),
        equals(1),
      );
      expect(File(rUnrun).existsSync(), isTrue);
      // Untouched unrun case is omitted from manifest JSONL.
      expect(
        File(p.join(mUnrun, 'verify-client.jsonl')).readAsStringSync(),
        isEmpty,
      );

      final String rFail = p.join(tmpDir.path, 'fail.json');
      final errFail = StringBuffer();
      expect(
        await runCli(
          <String>[
            'verify',
            'client',
            '--scenario',
            'missing_surface_error',
            '--cmd',
            'exit 7',
            '--report-json',
            rFail,
          ],
          stdout: StringBuffer(),
          stderr: errFail,
        ),
        equals(1),
      );
      expect(errFail.toString(), contains('code 7'));
      expect(File(rFail).existsSync(), isTrue);

      final String rTimeout = p.join(tmpDir.path, 'timeout.json');
      final errTimeout = StringBuffer();
      final sleeper = File(p.join(tmpDir.path, 'sleep.dart'))
        ..writeAsStringSync(
          'import "dart:async"; '
          'void main() { Timer(const Duration(seconds: 30), () {}); }',
        );
      final sleepCmd = Platform.isWindows
          ? '"${_dartExecutable()}" run "${sleeper.path}"'
          : 'exec "${_dartExecutable()}" run "${sleeper.path}"';
      expect(
        await runCli(
          <String>[
            'verify',
            'client',
            '--scenario',
            'missing_surface_error',
            '--timeout',
            '1',
            '--cmd',
            sleepCmd,
            '--report-json',
            rTimeout,
          ],
          stdout: StringBuffer(),
          stderr: errTimeout,
        ),
        equals(1),
      );
      expect(errTimeout.toString(), contains('timed out'));
      expect(File(rTimeout).existsSync(), isTrue);
    });

    test(
      'interactive mode prints banner and exits 0 on shutdown signal',
      () async {
        final shutdown = Completer<void>();
        final started = Completer<Uri>();
        final out = StringBuffer();
        final runner = CommandRunner<int>('a2ui', 'test')
          ..addCommand(
            VerifyCommand(
              outSink: out,
              errSink: StringBuffer(),
              shutdownSignal: shutdown.future,
              onServerStarted: started.complete,
            ),
          );
        final String reportPath = p.join(tmpDir.path, 'interactive.json');
        final Future<int?> runFuture = runner.run(<String>[
          'verify',
          'client',
          '--port',
          '0',
          '--report-json',
          reportPath,
        ]);
        final Uri uri = await started.future;
        expect(uri.port, greaterThan(0));
        shutdown.complete();
        expect(await runFuture, equals(0));
        expect(out.toString(), contains('listening at $uri'));
        expect(File(reportPath).existsSync(), isTrue);
      },
    );

    test('exits 1 when --report-json target cannot be written', () async {
      final int code = await runCli(
        <String>[
          'verify',
          'client',
          '--scenario',
          'missing_surface_error',
          '--cmd',
          'exit 0',
          '--report-json',
          tmpDir.path,
        ],
        stdout: StringBuffer(),
        stderr: StringBuffer(),
      );
      expect(code, equals(1));
    });

    test(
      'writes valid manifest records for skipped cases and formats summary',
      () {
        const report = VerifierReport(
          verifierVersion: '0.7.0',
          protocolVersion: '1.0',
          observedDataPartEncodings: <String>['object'],
          warnings: <String>['single-object warning'],
          summary: VerifierSummary(
            passed: 0,
            failed: 1,
            skipped: 1,
            pending: 0,
            unrun: 0,
            handshakePassed: 3,
            handshakeFailed: 1,
            handshakeUnrun: 0,
          ),
          handshake: <HandshakeCheckResult>[
            HandshakeCheckResult(
              id: 'handshake.inbound_mime_type',
              status: HandshakeCheckStatus.failed,
              details: <String>['missing mimeType'],
            ),
          ],
          cases: <VerifierCaseResult>[
            VerifierCaseResult(
              name: 'strict_case',
              suite: 'core/error_responses.yaml',
              mode: VerifierMode.auto,
              strictMode: true,
              status: VerifierCaseStatus.failed,
              reason: 'should be omitted for failed',
              failures: <String>['timed out'],
            ),
            VerifierCaseResult(
              name: 'skipped_case',
              suite: 'core/error_responses.yaml',
              mode: VerifierMode.auto,
              strictMode: false,
              status: VerifierCaseStatus.skipped,
              reason: 'inline catalog unsupported',
            ),
          ],
          unexpectedEnvelopes: <UnexpectedEnvelopeRecord>[
            UnexpectedEnvelopeRecord(
              contextId: 'c1',
              envelope: <String, Object?>{},
              reason: 'stray envelope',
            ),
          ],
        );

        final String summary = formatVerifierReportSummary(report);
        expect(summary, contains('FAIL handshake.inbound_mime_type'));
        expect(summary, contains('FAIL strict_case [strictMode]'));
        expect(summary, contains('UNEXPECTED (c1)'));
        expect(summary, contains('WARN: single-object warning'));

        final File manifest = writeVerifierManifestJsonl(
          manifestDir: p.join(tmpDir.path, 'skip_m'),
          harness: 'h1',
          report: report,
        );
        final List<Object?> records = manifest
            .readAsLinesSync()
            .map((l) => normalizeJsonValue(jsonDecode(l)))
            .toList();
        final schemaMap =
            normalizeJsonValue(
                    jsonDecode(
                      File(
                        p.join(
                          _findRepoRoot(),
                          'conformance',
                          'executed_case_manifest.schema.json',
                        ),
                      ).readAsStringSync(),
                    ),
                  )!
                  as Map<String, Object?>
              ..remove(r'$schema')
              ..remove(r'$id');
        final schema = Schema.fromMap(schemaMap);
        for (final r in records) {
          expect(schema.validateSync(r), isEmpty, reason: '$r');
        }
        expect(
          (records[0]! as Map<String, Object?>).containsKey('reason'),
          isFalse,
        );
        expect(
          (records[1]! as Map<String, Object?>)['reason'],
          equals('inline catalog unsupported'),
        );
      },
    );
  });

  test(
    'A2aVerifierServer GET /verify/scenarios and single-object warning',
    () async {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['missing_surface_error'],
      );
      final server = A2aVerifierServer(
        engine: engine,
        verifierVersion: '0.7.0',
        port: 0,
      );
      final Uri baseUrl = await server.start();
      final client = HttpClient();
      try {
        final ({String body, HttpHeaders headers, int statusCode}) scRes =
            await _httpRequest(
              client,
              'GET',
              baseUrl.resolve('verify/scenarios'),
            );
        expect(scRes.statusCode, equals(200));
        final list = jsonDecode(scRes.body) as List<Object?>;
        expect(list, hasLength(30));
        expect(
          list.where((e) => (e! as Map<String, Object?>)['selected'] == true),
          hasLength(1),
        );

        await _httpRequest(
          client,
          'POST',
          baseUrl,
          jsonBody: <String, Object?>{
            'jsonrpc': '2.0',
            'id': 1,
            'method': 'message/send',
            'params': <String, Object?>{
              'message': <String, Object?>{
                'contextId': 'obj-1',
                'metadata': const <String, Object?>{
                  'a2uiRendererCapabilities': _v1BasicCaps,
                },
                'parts': const <Object?>[
                  <String, Object?>{'kind': 'text', 'text': 'Show a card'},
                ],
              },
            },
          },
        );
        await _httpRequest(
          client,
          'POST',
          baseUrl,
          jsonBody: const <String, Object?>{
            'jsonrpc': '2.0',
            'id': 2,
            'method': 'message/send',
            'params': <String, Object?>{
              'message': <String, Object?>{
                'contextId': 'obj-1',
                'parts': <Object?>[
                  <String, Object?>{
                    'kind': 'data',
                    'metadata': <String, Object?>{'mimeType': a2uiMimeType},
                    'data': <String, Object?>{
                      'version': '1.0',
                      'error': <String, Object?>{
                        'code': 'INTEGRITY_ERROR',
                        'surfaceId': 'missing',
                        'message': 'not found',
                      },
                    },
                  },
                ],
              },
            },
          },
        );
        final ({String body, HttpHeaders headers, int statusCode}) repRes =
            await _httpRequest(client, 'GET', baseUrl.resolve('verify/report'));
        final rep = jsonDecode(repRes.body) as Map<String, Object?>;
        expect(rep['observedDataPartEncodings'], equals(<String>['object']));
        expect(rep['warnings'], anyElement(contains('single-object encoding')));
      } finally {
        client.close(force: true);
        await server.close(force: true);
      }
    },
  );
}
