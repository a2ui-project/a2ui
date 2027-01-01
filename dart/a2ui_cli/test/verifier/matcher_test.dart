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
  group('matchOutboundEnvelopes', () {
    test('matches ignoring object key order and honors wildcards', () {
      final actual = <Map<String, Object?>>[
        <String, Object?>{
          'b': 'hello',
          'a': null,
          'ts': '2026-05-15T19:30:00Z',
          'n': 1,
        },
      ];
      final expected = <Map<String, Object?>>[
        <String, Object?>{
          'a': <String, Object?>{r'$match': 'any'},
          'b': <String, Object?>{r'$match': 'string'},
          'ts': <String, Object?>{r'$match': 'iso8601'},
          'n': 1,
        },
      ];
      expect(matchOutboundEnvelopes(actual, expected), isNull);
    });

    test('rejects missing key even when expected wildcard is any', () {
      final String? diff = matchOutboundEnvelopes(
        <Map<String, Object?>>[<String, Object?>{}],
        <Map<String, Object?>>[
          <String, Object?>{
            'a': <String, Object?>{r'$match': 'any'},
          },
        ],
      );
      expect(diff, contains('expected keys'));
    });

    test('does not confuse keys containing commas', () {
      final String? diff = matchOutboundEnvelopes(
        <Map<String, Object?>>[
          <String, Object?>{'a,b': 1},
        ],
        <Map<String, Object?>>[
          <String, Object?>{'a': 1, 'b': 1},
        ],
      );
      expect(diff, contains('expected keys'));
    });

    test('rejects invalid string, iso8601, and unknown wildcards', () {
      expect(
        matchJson(123, <String, Object?>{r'$match': 'string'}),
        contains('expected a string'),
      );
      expect(
        matchJson('2026-02-31T00:00:00Z', <String, Object?>{
          r'$match': 'iso8601',
        }),
        contains('ISO 8601'),
      );
      expect(
        matchJson('x', <String, Object?>{r'$match': 'bogus'}),
        contains('unknown wildcard'),
      );
    });

    test('rejects array length and scalar mismatches', () {
      expect(matchJson(<Object?>[1], <Object?>[1, 2]), contains('2 items'));
      expect(matchJson('a', 'b'), contains('expected "b"'));
    });
  });

  group('matchRendererDataModel', () {
    test('matches exact surfaces and ignores wildcard syntax in user data', () {
      final metadata = <String, Object?>{
        'version': '1.0',
        'surfaces': <String, Object?>{
          'login': <String, Object?>{
            'note': <String, Object?>{r'$match': 'any'},
          },
        },
      };
      expect(
        matchRendererDataModel(metadata, <String, Object?>{
          'login': <String, Object?>{
            'note': <String, Object?>{r'$match': 'any'},
          },
        }),
        isNull,
      );
      expect(
        matchRendererDataModel(
          <String, Object?>{
            'version': '1.0',
            'surfaces': <String, Object?>{
              'login': <String, Object?>{'note': 5},
            },
          },
          <String, Object?>{
            'login': <String, Object?>{
              'note': <String, Object?>{r'$match': 'any'},
            },
          },
        ),
        isNotNull,
      );
    });

    test('rejects missing metadata or wrong version', () {
      expect(
        matchRendererDataModel(null, const <String, Object?>{}),
        isNotNull,
      );
      expect(
        matchRendererDataModel(<String, Object?>{
          'version': 'v0.9',
          'surfaces': <String, Object?>{},
        }, const <String, Object?>{}),
        contains('version'),
      );
    });
  });

  group('matchRendererError', () {
    const expectation = VerifierErrorExpectation(
      version: '1.0',
      code: 'VALIDATION_FAILED',
      surfaceId: 'main',
      hasSurfaceId: true,
      path: '/components/0/text',
      hasPath: true,
      message: 'Text',
    );

    test('matches single error envelope with case-insensitive substring', () {
      expect(
        matchRendererError(<Map<String, Object?>>[
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'VALIDATION_FAILED',
              'surfaceId': 'main',
              'path': '/components/0/text',
              'message': 'Field text must be a string',
            },
          },
        ], expectation),
        isNull,
      );
    });

    test('rejects empty, non-error, and multiple error envelopes', () {
      expect(
        matchRendererError(const <Map<String, Object?>>[], expectation),
        isNotNull,
      );
      expect(
        matchRendererError(<Map<String, Object?>>[
          <String, Object?>{'version': '1.0', 'action': <String, Object?>{}},
        ], expectation),
        contains('only error'),
      );
      final valid = <String, Object?>{
        'version': '1.0',
        'error': <String, Object?>{
          'code': 'VALIDATION_FAILED',
          'surfaceId': 'main',
          'path': '/components/0/text',
          'message': 'bad text',
        },
      };
      expect(
        matchRendererError(<Map<String, Object?>>[valid, valid], expectation),
        contains('expected 1'),
      );
    });

    test('enforces functionCallId without surfaceId', () {
      const rpcExpect = VerifierErrorExpectation(
        version: '1.0',
        code: 'INVALID_FUNCTION_CALL',
        functionCallId: 'call-1',
        hasFunctionCallId: true,
        message: 'callFunction',
      );
      expect(
        matchRendererError(<Map<String, Object?>>[
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'INVALID_FUNCTION_CALL',
              'functionCallId': 'call-1',
              'message': 'missing callFunction',
            },
          },
        ], rpcExpect),
        isNull,
      );
      expect(
        matchRendererError(<Map<String, Object?>>[
          <String, Object?>{
            'version': '1.0',
            'error': <String, Object?>{
              'code': 'INVALID_FUNCTION_CALL',
              'functionCallId': 'call-1',
              'surfaceId': 'main',
              'message': 'missing callFunction',
            },
          },
        ], rpcExpect),
        contains('absent/null'),
      );
    });
  });
}
