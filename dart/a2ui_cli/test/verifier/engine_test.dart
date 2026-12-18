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

import 'package:a2ui_cli/a2ui_cli.dart';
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

final class _FakeClock {
  DateTime now = DateTime.utc(2026, 1, 1, 12);

  DateTime call() => now;

  void advance(Duration delta) {
    now = now.add(delta);
  }
}

VerifierEngine _makeEngine({
  List<String> scenarios = const <String>[],
  VerifierMode? mode,
  _FakeClock? clock,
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
    clock: clock?.call,
  );
}

List<Map<String, Object?>> _a2uiMessages(VerifierReply reply) =>
    <Map<String, Object?>>[
      for (final VerifierWirePart part in reply.parts) ...?part.a2uiMessages,
    ];

String _allText(VerifierReply reply) =>
    reply.parts.map((p) => p.text).whereType<String>().join('\n');

Map<String, Object?> _matchingErrorFor(VerifierCase probe) {
  final VerifierErrorExpectation exp = probe.errorExpectation!;
  return <String, Object?>{
    'version': exp.version ?? '1.0',
    'error': <String, Object?>{
      'code': exp.code ?? 'ERROR',
      'message': 'Failure details: ${exp.message ?? 'generic'}',
      if (exp.hasSurfaceId) 'surfaceId': exp.surfaceId,
      if (exp.hasFunctionCallId) 'functionCallId': exp.functionCallId,
      if (exp.hasPath) 'path': exp.path,
    },
  };
}

void main() {
  group('VerifierEngine', () {
    test('starts with unrun handshake and fails capabilities on finalize when absent', () {
      final VerifierEngine engine = _makeEngine();
      final VerifierReport initial = engine.getReport();
      expect(initial.summary.handshakeUnrun, equals(4));
      expect(initial.allPassed, isFalse);

      // Non-1.0 capabilities entry is ignored per spec, not a schema failure.
      final VerifierReply r = engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['Show a card'],
          hasCapabilities: true,
          capabilities: <String, Object?>{
            '2.0': <String, Object?>{'supportedCatalogIds': <String>[]},
          },
        ),
      );
      expect(_a2uiMessages(r), isEmpty);
      expect(
        engine
            .getReport()
            .handshake
            .firstWhere((h) => h.id == 'handshake.capabilities_valid')
            .status,
        equals(HandshakeCheckStatus.unrun),
      );
      expect(
        engine
            .getReport()
            .cases
            .firstWhere((c) => c.name == 'missing_surface_error')
            .status,
        equals(VerifierCaseStatus.unrun),
      );

      final VerifierReport done = engine.finalize();
      expect(
        done.handshake
            .firstWhere((h) => h.id == 'handshake.capabilities_valid')
            .status,
        equals(HandshakeCheckStatus.failed),
      );
    });

    test('allows list/status without capabilities and rejects missing basic catalog', () {
      final VerifierEngine engine = _makeEngine();
      final VerifierReply listReply = engine.handleMessage(
        const InboundA2aMessage(contextId: 'c1', texts: <String>['list']),
      );
      expect(_allText(listReply), contains('missing_surface_error'));

      final VerifierReply noBasic = engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['run missing_surface_error'],
          hasCapabilities: true,
          capabilities: <String, Object?>{
            '1.0': <String, Object?>{
              'supportedCatalogIds': <String>['https://example.com/other.json'],
            },
          },
        ),
      );
      expect(_a2uiMessages(noBasic), isEmpty);
      expect(_allText(noBasic), contains(a2uiV1BasicCatalogId));
    });

    test('records inlineCatalogs failure and acceptedOutputModes warning', () {
      final VerifierEngine engine = _makeEngine();
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['status'],
          hasCapabilities: true,
          capabilities: <String, Object?>{
            '1.0': <String, Object?>{
              'supportedCatalogIds': <String>[a2uiV1BasicCatalogId],
              'inlineCatalogs': <Object?>[],
            },
          },
          acceptedOutputModes: <String>['text/plain', 'a2ui'],
        ),
      );
      final VerifierReport report = engine.getReport();
      expect(
        report.handshake
            .firstWhere(
              (h) => h.id == 'handshake.no_unsolicited_inline_catalogs',
            )
            .status,
        equals(HandshakeCheckStatus.failed),
      );
      expect(report.warnings, anyElement(contains('acceptedOutputModes')));
    });

    test('chains run auto across all 21 auto cases with cleanup deleteSurface', () {
      final VerifierBundle bundle = defaultVerifierBundle();
      final List<VerifierCase> all = loadVerifierCases(bundle);
      final List<VerifierCase> runnableProbes = all
          .where((c) => c.kind == VerifierCaseKind.errorProbe && !c.isSkipped)
          .toList();
      final VerifierEngine engine = _makeEngine(mode: VerifierMode.auto);

      // Kick off run auto -> starts missing_surface_error first.
      VerifierReply reply = engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['run auto'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      expect(_a2uiMessages(reply).length, equals(1));
      expect(
        _a2uiMessages(reply).first.containsKey('updateComponents'),
        isTrue,
      );

      // Answer missing_surface_error -> receives turn 1 text + probe 0 payload.
      reply = engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: a2uiMimeType,
              rawData: <String, Object?>{
                'version': '1.0',
                'error': <String, Object?>{
                  'code': 'INTEGRITY_ERROR',
                  'surfaceId': 'missing',
                  'message': 'Surface missing not found',
                },
              },
            ),
          ],
        ),
      );
      expect(_allText(reply), contains('Sorry about that.'));
      // missing_surface_error created no surface, so no deleteSurface precedes probe 0.
      expect(
        _a2uiMessages(reply).any((m) => m.containsKey('deleteSurface')),
        isFalse,
      );

      for (var i = 0; i < runnableProbes.length; i++) {
        final VerifierCase probe = runnableProbes[i];
        reply = engine.handleMessage(
          InboundA2aMessage(
            contextId: 'c1',
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: _matchingErrorFor(probe),
              ),
            ],
          ),
        );
        if (i + 1 < runnableProbes.length) {
          final VerifierCase nextProbe = runnableProbes[i + 1];
          final List<Map<String, Object?>> nextMsgs = _a2uiMessages(reply);
          final int prependedCount =
              nextMsgs.length - nextProbe.probePayload.length;
          final Object? deleteSurface =
              prependedCount > 0 &&
                  nextMsgs.first['version'] == verifierProtocolVersion
              ? nextMsgs.first['deleteSurface']
              : null;
          final bool hadDelete =
              deleteSurface is Map<String, Object?> &&
              deleteSurface['surfaceId'] == 'main';
          expect(
            hadDelete,
            equals(probe.probeCleanupSurfaceIds.contains('main')),
            reason: 'cleanup after ${probe.name}',
          );
        }
      }

      final VerifierReport report = engine.finalize();
      expect(report.summary.passed, equals(21));
      expect(report.summary.failed, equals(0));
      expect(report.summary.skipped, equals(6));
      expect(report.allPassed, isTrue);
    });

    test(
      'evaluates mixed text + envelope messages before dispatching text',
      () {
        final VerifierEngine engine = _makeEngine(
          scenarios: const <String>['login_form_action'],
        );
        final VerifierReply start = engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['run login_form_action'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        expect(_allText(start), contains('Next: enter "ada@example.com"'));

        // Piggyback echoed non-command userMessage alongside action envelope.
        final VerifierReply finish = engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['Signed in as ada@example.com'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
            hasDataModel: true,
            dataModel: <String, Object?>{
              'version': '1.0',
              'surfaces': <String, Object?>{
                'login': <String, Object?>{
                  'email': 'ada@example.com',
                  'password': 'correct-horse-battery',
                },
              },
            },
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'action': <String, Object?>{
                    'name': 'sign_in',
                    'surfaceId': 'login',
                    'sourceComponentId': 'signInButton',
                    'timestamp': '2026-01-01T12:00:01Z',
                    'context': <String, Object?>{'email': 'ada@example.com'},
                  },
                },
              ),
            ],
          ),
        );
        expect(_allText(finish), contains('You are now signed in.'));
        expect(_allText(finish), isNot(contains('Commands:')));
        expect(engine.finalize().allPassed, isTrue);
      },
    );

    test('fails probe on schema error, empty array, or wrong MIME type', () {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>[
          'test_error_response_update_components_unknown_surface',
        ],
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>[
            'run test_error_response_update_components_unknown_surface',
          ],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: 'application/json+a2ui',
              rawData: <String, Object?>{
                'version': '1.0',
                'error': <String, Object?>{
                  'code': 'INTEGRITY_ERROR',
                  'surfaceId': 'missing_surface',
                  'message': 'missing_surface not found',
                },
              },
            ),
          ],
        ),
      );
      final VerifierReport r1 = engine.getReport();
      expect(r1.cases.single.status, equals(VerifierCaseStatus.failed));
      expect(
        r1.handshake
            .firstWhere((h) => h.id == 'handshake.inbound_mime_type')
            .status,
        equals(HandshakeCheckStatus.failed),
      );

      // Re-run with empty array tagged application/a2ui+json.
      engine.reset();
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>[
            'run test_error_response_update_components_unknown_surface',
          ],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(mimeType: a2uiMimeType, rawData: <Object?>[]),
          ],
        ),
      );
      final VerifierReport r2 = engine.getReport();
      expect(r2.cases.single.status, equals(VerifierCaseStatus.failed));
      expect(
        r2.handshake
            .firstWhere((h) => h.id == 'handshake.inbound_envelope_schema')
            .status,
        equals(HandshakeCheckStatus.failed),
      );
    });

    test(
      'deduplicates and annotates handshake.inbound_envelope_schema details',
      () {
        final VerifierEngine engine = _makeEngine(
          scenarios: const <String>[
            'test_error_response_create_surface_unknown_catalog_id',
          ],
        );
        const malformedError = <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'VALIDATION_FAILED',
            'surfaceId': 'main',
            'message': 'missing path field',
          },
        };
        for (var i = 0; i < 2; i++) {
          engine.handleMessage(
            const InboundA2aMessage(
              contextId: 'c1',
              texts: <String>[
                'run test_error_response_create_surface_unknown_catalog_id',
              ],
              hasCapabilities: true,
              capabilities: _v1BasicCaps,
            ),
          );
          engine.handleMessage(
            const InboundA2aMessage(
              contextId: 'c1',
              a2uiParts: <InboundA2uiPart>[
                InboundA2uiPart(
                  mimeType: a2uiMimeType,
                  rawData: <Object?>[malformedError, malformedError],
                ),
              ],
            ),
          );
        }
        final HandshakeCheckResult schemaCheck = engine
            .getReport()
            .handshake
            .firstWhere((h) => h.id == 'handshake.inbound_envelope_schema');
        expect(schemaCheck.status, equals(HandshakeCheckStatus.failed));
        expect(schemaCheck.details, hasLength(1));
        expect(
          schemaCheck.details.single,
          allOf(
            contains('test_error_response_create_surface_unknown_catalog_id'),
            contains('error.code=VALIDATION_FAILED'),
            contains('error.path'),
          ),
        );
      },
    );

    test('expires pending auto cases via fake clock and tracks unexpected envelopes', () {
      final clock = _FakeClock();
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['missing_surface_error'],
        clock: clock,
        probeTimeout: const Duration(seconds: 5),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['Show a card'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      clock.advance(const Duration(seconds: 4));
      expect(
        engine.getReport().cases.single.status,
        VerifierCaseStatus.pending,
      );
      clock.advance(const Duration(seconds: 1));
      final VerifierReport expired = engine.getReport();
      expect(expired.cases.single.status, VerifierCaseStatus.failed);
      expect(expired.cases.single.failures.single, contains('timed out'));

      // Re-run and pass, then send unexpected envelope within probeTimeout.
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['Show a card'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: a2uiMimeType,
              rawData: <String, Object?>{
                'version': '1.0',
                'error': <String, Object?>{
                  'code': 'INTEGRITY_ERROR',
                  'surfaceId': 'missing',
                  'message': 'missing',
                },
              },
            ),
          ],
        ),
      );
      expect(engine.getReport().cases.single.status, VerifierCaseStatus.passed);

      clock.advance(const Duration(seconds: 2));
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: a2uiMimeType,
              rawData: <String, Object?>{
                'version': '1.0',
                'error': <String, Object?>{
                  'code': 'INTEGRITY_ERROR',
                  'surfaceId': 'stray',
                  'message': 'stray',
                },
              },
            ),
          ],
        ),
      );
      final VerifierReport afterStray = engine.getReport();
      expect(afterStray.unexpectedEnvelopes, hasLength(1));
      expect(afterStray.cases.single.status, VerifierCaseStatus.failed);
      expect(afterStray.allPassed, isFalse);
    });

    test('completes 3-turn restaurant_list_booking scenario', () {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['restaurant_list_booking'],
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'r1',
          texts: <String>['run restaurant_list_booking'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'r1',
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: a2uiMimeType,
              rawData: <String, Object?>{
                'version': '1.0',
                'action': <String, Object?>{
                  'name': 'book_restaurant',
                  'surfaceId': 'restaurants',
                  'sourceComponentId': 'bookButton',
                  'timestamp': '2026-01-01T12:00:01Z',
                  'context': <String, Object?>{
                    'restaurantName': 'Osteria Bella',
                  },
                },
              },
            ),
          ],
        ),
      );
      expect(
        engine.getReport().cases.single.status,
        VerifierCaseStatus.pending,
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'r1',
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(
              mimeType: a2uiMimeType,
              rawData: <String, Object?>{
                'version': '1.0',
                'action': <String, Object?>{
                  'name': 'submit_booking',
                  'surfaceId': 'restaurants',
                  'sourceComponentId': 'confirmBookingBtn',
                  'timestamp': '2026-01-01T12:00:02Z',
                  'context': <String, Object?>{
                    'restaurantName': 'Osteria Bella',
                    'date': '2026-05-15T19:30:00Z',
                    'partySize': '4',
                  },
                },
              },
            ),
          ],
        ),
      );
      expect(engine.finalize().allPassed, isTrue);
    });

    test('rejects starting a case excluded by the active filter', () {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['missing_surface_error'],
      );
      final VerifierReply reply = engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'c1',
          texts: <String>['run login_form_action'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      expect(_a2uiMessages(reply), isEmpty);
      expect(_allText(reply), contains('excluded'));
    });

    test(
      'never emits A2UI parts on envelope-only turns omitting capabilities',
      () {
        // 1. Pauses run auto chaining without sending the next probe.
        final VerifierEngine autoEngine = _makeEngine(mode: VerifierMode.auto);
        autoEngine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['run auto'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        final VerifierReply paused = autoEngine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'error': <String, Object?>{
                    'code': 'INTEGRITY_ERROR',
                    'surfaceId': 'missing',
                    'message': 'missing',
                  },
                },
              ),
            ],
          ),
        );
        expect(_a2uiMessages(paused), isEmpty);
        expect(_allText(paused), contains('Paused run auto'));
        expect(
          autoEngine
              .getReport()
              .cases
              .firstWhere((c) => c.name == 'missing_surface_error')
              .status,
          VerifierCaseStatus.passed,
        );

        // 2. Fails a multi-turn scenario when the next required A2UI turn
        //    cannot be sent without capabilities (no hang, zero A2UI emitted).
        final VerifierEngine multiEngine = _makeEngine(
          scenarios: const <String>['restaurant_list_booking'],
        );
        multiEngine.handleMessage(
          const InboundA2aMessage(
            contextId: 'r1',
            texts: <String>['run restaurant_list_booking'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        final VerifierReply noCapReply = multiEngine.handleMessage(
          const InboundA2aMessage(
            contextId: 'r1',
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'action': <String, Object?>{
                    'name': 'book_restaurant',
                    'surfaceId': 'restaurants',
                    'sourceComponentId': 'bookButton',
                    'timestamp': '2026-01-01T12:00:01Z',
                    'context': <String, Object?>{
                      'restaurantName': 'Osteria Bella',
                    },
                  },
                },
              ),
            ],
          ),
        );
        expect(_a2uiMessages(noCapReply), isEmpty);
        final VerifierCaseResult result = multiEngine.getReport().cases.single;
        expect(result.status, VerifierCaseStatus.failed);
        expect(result.failures.single, contains('Cannot emit follow-up A2UI'));
      },
    );
  });

  group('VerifierEngine edge guards', () {
    test('rejects non-object capabilities, bad data model, and malformed DataParts', () {
      final VerifierEngine engine = _makeEngine(
        scenarios: const <String>['missing_surface_error'],
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'e1',
          texts: <String>['Show a card'],
          hasCapabilities: true,
          capabilities: _v1BasicCaps,
        ),
      );
      engine.handleMessage(
        const InboundA2aMessage(
          contextId: 'e1',
          hasCapabilities: true,
          capabilities: 123,
          hasDataModel: true,
          dataModel: <String, Object?>{
            'version': '1.0',
            'surfaces': <String, Object?>{'s': <Object?>[]},
          },
          a2uiParts: <InboundA2uiPart>[
            InboundA2uiPart(mimeType: a2uiMimeType, rawData: <Object?>[123]),
            InboundA2uiPart(mimeType: a2uiMimeType, rawData: 'not-a-map'),
            InboundA2uiPart(
              mimeType: null,
              rawData: <String, Object?>{
                'version': '1.0',
                'error': <String, Object?>{
                  'code': 'WRONG_CODE',
                  'surfaceId': 'missing',
                  'message': 'nope',
                },
              },
            ),
          ],
        ),
      );
      final VerifierReport report = engine.getReport();
      expect(report.cases.single.status, VerifierCaseStatus.failed);
      expect(report.cases.single.failures, anyElement(contains('WRONG_CODE')));
      for (final id in const <String>[
        'handshake.capabilities_valid',
        'handshake.inbound_mime_type',
        'handshake.inbound_envelope_schema',
      ]) {
        expect(
          report.handshake.firstWhere((h) => h.id == id).status,
          HandshakeCheckStatus.failed,
          reason: id,
        );
      }
    });

    test(
      'fails handshake cleanly without crashing on {"1.0": null} capabilities',
      () {
        final VerifierEngine engine = _makeEngine(
          scenarios: const <String>['missing_surface_error'],
        );
        final VerifierReply reply = engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['Show a card'],
            hasCapabilities: true,
            capabilities: <String, Object?>{'1.0': null},
          ),
        );
        expect(_a2uiMessages(reply), isEmpty);
        expect(
          engine
              .getReport()
              .handshake
              .firstWhere((h) => h.id == 'handshake.capabilities_valid')
              .status,
          equals(HandshakeCheckStatus.failed),
        );
      },
    );

    test(
      'unexpected envelope after probeTimeout does not retroactively fail case',
      () {
        final clock = _FakeClock();
        final VerifierEngine engine = _makeEngine(
          scenarios: const <String>['missing_surface_error'],
          clock: clock,
          probeTimeout: const Duration(seconds: 5),
        );
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['Show a card'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'error': <String, Object?>{
                    'code': 'INTEGRITY_ERROR',
                    'surfaceId': 'missing',
                    'message': 'missing',
                  },
                },
              ),
            ],
          ),
        );
        clock.advance(const Duration(seconds: 6));
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'error': <String, Object?>{
                    'code': 'INTEGRITY_ERROR',
                    'surfaceId': 'late',
                    'message': 'late',
                  },
                },
              ),
            ],
          ),
        );
        final VerifierReport report = engine.getReport();
        expect(report.cases.single.status, VerifierCaseStatus.passed);
        expect(report.unexpectedEnvelopes, hasLength(1));
        expect(report.allPassed, isFalse);
      },
    );

    test(
      'piggybacked next command during run auto does not double-drain queue',
      () {
        final VerifierEngine engine = _makeEngine(mode: VerifierMode.auto);
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['run auto'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        final VerifierReply reply = engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['next'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'error': <String, Object?>{
                    'code': 'INTEGRITY_ERROR',
                    'surfaceId': 'missing',
                    'message': 'missing',
                  },
                },
              ),
            ],
          ),
        );
        final List<Map<String, Object?>> msgs = _a2uiMessages(reply);
        expect(msgs, hasLength(1));
        expect(
          (msgs.single['createSurface']! as Map<String, Object?>)['catalogId'],
          contains('unknown_catalog'),
        );
      },
    );
  });

  group('verifier_report', () {
    late Directory tmpDir;

    setUp(() {
      tmpDir = Directory.systemTemp.createTempSync('verifier-report-test-');
    });

    tearDown(() {
      if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
    });

    test(
      'formats summary and writes JSON report and schema-valid manifest JSONL',
      () {
        final String skippedName = loadVerifierCases(defaultVerifierBundle())
            .firstWhere((c) => c.isSkipped)
            .name;
        final VerifierEngine engine = _makeEngine(
          scenarios: <String>[
            'missing_surface_error',
            'login_form_action',
            skippedName,
          ],
        );
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            texts: <String>['run missing_surface_error'],
            hasCapabilities: true,
            capabilities: _v1BasicCaps,
          ),
        );
        engine.handleMessage(
          const InboundA2aMessage(
            contextId: 'c1',
            a2uiParts: <InboundA2uiPart>[
              InboundA2uiPart(
                mimeType: a2uiMimeType,
                rawData: <String, Object?>{
                  'version': '1.0',
                  'error': <String, Object?>{
                    'code': 'INTEGRITY_ERROR',
                    'surfaceId': 'missing',
                    'message': 'missing',
                  },
                },
              ),
            ],
          ),
        );
        final VerifierReport report = engine.finalize();

        final String summary = formatVerifierReportSummary(report);
        expect(summary, contains('1 passed, 0 failed, 1 skipped'));
        expect(summary, contains('1 unrun'));
        expect(summary, contains('WARN:'));

        final String reportPath = p.join(tmpDir.path, 'nested', 'report.json');
        writeVerifierReportJson(reportPath, report);
        final decoded = jsonDecode(
          File(reportPath).readAsStringSync(),
        ) as Map<String, Object?>;
        expect(decoded['protocolVersion'], equals('1.0'));
        expect(decoded['summary'], isA<Map<String, Object?>>());

        final File manifestFile = writeVerifierManifestJsonl(
          manifestDir: p.join(tmpDir.path, 'manifests'),
          harness: 'test_harness',
          report: report,
        );
        final List<String> lines = manifestFile
            .readAsLinesSync()
            .where((l) => l.trim().isNotEmpty)
            .toList();
        // Only passed + skipped cases are recorded; unrun login_form_action is omitted.
        expect(lines, hasLength(2));

        final String repoRoot = _findRepoRoot();
        final manifestSchemaMap =
            (jsonDecode(
                File(
                  p.join(
                    repoRoot,
                    'conformance',
                    'executed_case_manifest.schema.json',
                  ),
                ).readAsStringSync(),
              ) as Map<String, Object?>)
              ..remove(r'$schema')
              ..remove(r'$id');
        final manifestSchema = Schema.fromMap(manifestSchemaMap);
        for (final line in lines) {
          final Object? record = jsonDecode(line);
          expect(manifestSchema.validateSync(record), isEmpty, reason: line);
        }
      },
    );
  });
}
