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

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:test/test.dart';

void main() {
  final validator = InboundSchemaValidator.fromSchemaTexts(
    defaultVerifierBundle().schemas,
  );

  group('isValidIso8601Timestamp', () {
    test(
      'accepts valid RFC 3339 timestamps including offsets and leap days',
      () {
        for (final valid in const <String>[
          '2026-01-01T00:00:00Z',
          '2026-01-01t00:00:00z',
          '2026-01-01T12:30:00z',
          '2026-01-01t00:30:00+05:30',
          '2026-01-01T23:59:59.123456789Z',
          '2026-01-01T00:30:00+05:30',
          '2026-12-31T23:30:00-08:00',
          '2024-02-29T12:00:00Z',
        ]) {
          expect(isValidIso8601Timestamp(valid), isTrue, reason: valid);
        }
      },
    );

    test('rejects malformed, missing-timezone, and overflow timestamps', () {
      for (final invalid in const <String>[
        '',
        'not-a-date',
        '2026-01-01 00:00:00Z',
        '2026-01-01T00:00:00',
        '2026-02-29T00:00:00Z',
        '2026-02-31T00:00:00Z',
        '2026-13-01T00:00:00Z',
        '2026-00-10T00:00:00Z',
        '2026-01-00T00:00:00Z',
        '2026-01-01T24:00:00Z',
        '2026-01-01T00:60:00Z',
        '2026-01-01T00:00:60Z',
        '2026-01-01T00:00:00+24:00',
        '2026-01-01T00:00:00-05:60',
      ]) {
        expect(isValidIso8601Timestamp(invalid), isFalse, reason: invalid);
      }
    });
  });

  group('InboundSchemaValidator.validateRendererToAgent', () {
    test('accepts valid action, error, callAgentFunction, and response', () {
      final validEnvelopes = <Map<String, Object?>>[
        <String, Object?>{
          'version': '1.0',
          'action': <String, Object?>{
            'name': 'sign_in',
            'surfaceId': 'login',
            'sourceComponentId': 'btn',
            'timestamp': '2026-01-01T00:30:00+05:30',
            'context': <String, Object?>{'email': 'ada@example.com'},
            'metadata': <String, Object?>{
              'extensions': <String, Object?>{'trace_id': '1', 'café': true},
            },
          },
        },
        <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'surfaceId': 'main',
            'message': 'unknown surface',
          },
        },
        <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'VALIDATION_FAILED',
            'surfaceId': 'main',
            'path': '/components/0/text',
            'message': 'expected string',
          },
        },
        <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INVALID_FUNCTION_CALL',
            'functionCallId': 'call-1',
            'message': 'missing catalogId',
          },
        },
        <String, Object?>{
          'version': '1.0',
          'callAgentFunction': <String, Object?>{
            'surfaceId': 'main',
            'functionCallId': 'call-2',
            'callFunction': <String, Object?>{
              '@call': 'lookupPrice',
              'catalogId': a2uiV1BasicCatalogId,
              'args': <String, Object?>{'sku': 'abc'},
            },
          },
        },
        <String, Object?>{
          'version': '1.0',
          'rendererFunctionResponse': <String, Object?>{
            'functionCallId': 'call-3',
            'value': 42,
          },
        },
      ];
      for (final envelope in validEnvelopes) {
        expect(
          validator.validateRendererToAgent(envelope),
          isEmpty,
          reason: '$envelope',
        );
      }
    });

    test('rejects invalid action timestamp and invalid extension keys', () {
      final List<String> errors = validator.validateRendererToAgent(
        <String, Object?>{
          'version': '1.0',
          'action': <String, Object?>{
            'name': 'go',
            'surfaceId': 's',
            'sourceComponentId': 'b',
            'timestamp': '2026-02-31T00:00:00Z',
            'context': <String, Object?>{},
            'metadata': <String, Object?>{
              'extensions': <String, Object?>{'123-invalid': 1},
            },
          },
        },
      );
      expect(errors, anyElement(contains('action.timestamp')));
      expect(errors, anyElement(contains('123-invalid')));
    });

    test('rejects malformed error envelopes and envelope-level violations', () {
      final invalid = <String, Map<String, Object?>>{
        'both ids': <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'surfaceId': 's',
            'functionCallId': 'c',
            'message': 'bad',
          },
        },
        'neither id': <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'message': 'bad',
          },
        },
        'validation missing path': <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'VALIDATION_FAILED',
            'surfaceId': 's',
            'message': 'bad',
          },
        },
        'extra top key': <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'surfaceId': 's',
            'message': 'bad',
          },
          'extra': true,
        },
        'two message kinds': <String, Object?>{
          'version': '1.0',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'surfaceId': 's',
            'message': 'bad',
          },
          'action': <String, Object?>{
            'name': 'x',
            'surfaceId': 's',
            'sourceComponentId': 'b',
            'timestamp': '2026-01-01T00:00:00Z',
            'context': <String, Object?>{},
          },
        },
        'wrong version': <String, Object?>{
          'version': 'v0.9',
          'error': <String, Object?>{
            'code': 'INTEGRITY_ERROR',
            'surfaceId': 's',
            'message': 'bad',
          },
        },
        'reserved @call prefix': <String, Object?>{
          'version': '1.0',
          'callAgentFunction': <String, Object?>{
            'surfaceId': 's',
            'functionCallId': 'c',
            'callFunction': <String, Object?>{
              '@call': '@index',
              'catalogId': a2uiV1BasicCatalogId,
            },
          },
        },
      };
      for (final MapEntry<String, Map<String, Object?>> e in invalid.entries) {
        expect(
          validator.validateRendererToAgent(e.value),
          isNotEmpty,
          reason: e.key,
        );
      }
    });

    test(
      'reports actionable diagnostics for malformed error oneOf payloads',
      () {
        final List<String> missingPath = validator.validateRendererToAgent(
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'VALIDATION_FAILED',
              'surfaceId': 'main',
              'message': 'bad',
            },
          },
        );
        expect(missingPath, anyElement(contains('error.path')));
        expect(missingPath, isNot(anyElement(contains('oneOfNotMet'))));

        final List<String> extraValidationKey = validator
            .validateRendererToAgent(<String, Object?>{
              'version': '1.0',
              'error': <String, Object?>{
                'code': 'UNALLOWED_PARENT',
                'surfaceId': 'main',
                'path': '/components/0',
                'message': 'bad',
                'details': const <Object?>[],
              },
            });
        expect(extraValidationKey, anyElement(contains('error.details')));
        expect(extraValidationKey, isNot(anyElement(contains('oneOfNotMet'))));

        final List<String> missingFunctionCallId = validator
            .validateRendererToAgent(<String, Object?>{
              'version': '1.0',
              'error': <String, Object?>{
                'code': 'INVALID_FUNCTION_CALL',
                'message': 'missing callFunction',
              },
            });
        expect(
          missingFunctionCallId,
          anyElement(contains('error.functionCallId')),
        );
        expect(
          missingFunctionCallId,
          isNot(anyElement(contains('oneOfNotMet'))),
        );

        final List<String> bothIds = validator.validateRendererToAgent(
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'INTEGRITY_ERROR',
              'surfaceId': 'main',
              'functionCallId': 'call-1',
              'message': 'bad',
            },
          },
        );
        expect(bothIds, anyElement(contains('not both')));
        expect(bothIds, isNot(anyElement(contains('oneOfNotMet'))));

        final List<String> nonStringCallId = validator.validateRendererToAgent(
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'INVALID_FUNCTION_CALL',
              'functionCallId': 42,
              'message': 'bad',
            },
          },
        );
        expect(nonStringCallId, anyElement(contains('error.functionCallId')));
      },
    );

    test('normalizes untyped maps without throwing TypeError', () {
      final untyped = <Object?, Object?>{
        'version': '1.0',
        'surfaces': <Object?, Object?>{'s': <Object?, Object?>{}},
      };
      expect(validator.validateRendererDataModel(untyped), isEmpty);
    });
  });

  group('capabilities and data model schemas', () {
    test('validates renderer_capabilities.json', () {
      expect(
        validator.validateRendererCapabilities(<String, Object?>{
          '1.0': <String, Object?>{
            'supportedCatalogIds': <String>[a2uiV1BasicCatalogId],
          },
        }),
        isEmpty,
      );
      expect(
        validator.validateRendererCapabilities(<String, Object?>{
          '1.0': <String, Object?>{'extra': true},
        }),
        isNotEmpty,
      );
    });

    test('validates renderer_data_model.json', () {
      expect(
        validator.validateRendererDataModel(<String, Object?>{
          'version': '1.0',
          'surfaces': <String, Object?>{
            'login': <String, Object?>{'a': 1},
          },
        }),
        isEmpty,
      );
      expect(
        validator.validateRendererDataModel(<String, Object?>{
          'version': '1.0',
          'surfaces': <String, Object?>{'login': <Object?>[]},
        }),
        isNotEmpty,
      );
    });

    test('throws StateError when a required schema is missing', () {
      expect(
        () => InboundSchemaValidator.fromSchemaTexts(const <String, String>{}),
        throwsStateError,
      );
    });
  });
}
