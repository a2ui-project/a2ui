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

void main() {
  group('validateMetadata', () {
    test('accepts null, empty map, and valid UAX #31 extension keys', () {
      expect(() => validateMetadata(null), returnsNormally);
      expect(() => validateMetadata(<String, Object?>{}), returnsNormally);
      expect(
        () => validateMetadata(<String, Object?>{
          'extensions': <String, Object?>{'trace_id': 'abc', 'a2ui_v1': 42},
        }),
        returnsNormally,
      );
    });

    test('rejects non-map metadata and non-string or unexpected keys', () {
      expect(
        () => validateMetadata('not-a-map'),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains('expected a JSON object'),
          ),
        ),
      );
      expect(
        () => validateMetadata(<Object?, Object?>{1: 'bad'}),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains('expected string keys'),
          ),
        ),
      );
      expect(
        () => validateMetadata(<String, Object?>{'extra': true}),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains("Unexpected property 'extra'"),
          ),
        ),
      );
    });

    test('rejects non-map extensions and invalid UAX #31 extension keys', () {
      expect(
        () => validateMetadata(<String, Object?>{'extensions': <Object?>[]}),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains('Invalid metadata.extensions'),
          ),
        ),
      );
      expect(
        () => validateMetadata(<String, Object?>{
          'extensions': <Object?, Object?>{1: 'bad'},
        }),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains('UAX #31 identifier'),
          ),
        ),
      );
      expect(
        () => validateMetadata(<String, Object?>{
          'extensions': <String, Object?>{'bad-key': 1},
        }),
        throwsA(
          isA<A2uiValidationError>().having(
            (A2uiValidationError e) => e.message,
            'message',
            contains('UAX #31 identifier'),
          ),
        ),
      );
    });
  });

  group('cloneMetadata and sameMetadata', () {
    test(
      'returns null for null, non-maps, empty maps, or empty extensions',
      () {
        expect(cloneMetadata(null), isNull);
        expect(cloneMetadata('not-a-map'), isNull);
        expect(cloneMetadata(<String, Object?>{}), isNull);
        expect(cloneMetadata(<String, Object?>{'extensions': null}), isNull);
        expect(
          cloneMetadata(<String, Object?>{'extensions': <String, Object?>{}}),
          isNull,
        );
      },
    );

    test('deeply freezes nested maps, non-string maps, and lists', () {
      final original = <String, Object?>{
        'extensions': <String, Object?>{
          'nested': <String, Object?>{'a': 1},
          'items': <Object?>[
            1,
            <Object?, Object?>{2: 'two'},
          ],
        },
      };
      final A2uiMetadata? cloned = cloneMetadata(original);
      expect(cloned, isNotNull);
      expect(sameMetadata(cloned, original), isTrue);

      final extensions = cloned!['extensions']! as Map<String, Object?>;
      expect(() => extensions['newKey'] = 1, throwsUnsupportedError);

      final nested = extensions['nested']! as Map<String, Object?>;
      expect(() => nested['a'] = 9, throwsUnsupportedError);

      final items = extensions['items']! as List<Object?>;
      expect(() => items.add(3), throwsUnsupportedError);

      final nonStringMap = items[1]! as Map<Object?, Object?>;
      expect(nonStringMap[2], equals('two'));
      expect(() => nonStringMap[3] = 'three', throwsUnsupportedError);
    });

    test('compares nested metadata values deeply in sameMetadata', () {
      const a = <String, Object?>{
        'extensions': <String, Object?>{
          'nested': <String, Object?>{'k': 1},
          'list': <Object?>[1, 2],
        },
      };
      const sameAsA = <String, Object?>{
        'extensions': <String, Object?>{
          'nested': <String, Object?>{'k': 1},
          'list': <Object?>[1, 2],
        },
      };
      const differentValue = <String, Object?>{
        'extensions': <String, Object?>{
          'nested': <String, Object?>{'k': 2},
          'list': <Object?>[1, 2],
        },
      };
      const differentList = <String, Object?>{
        'extensions': <String, Object?>{
          'nested': <String, Object?>{'k': 1},
          'list': <Object?>[1],
        },
      };

      expect(sameMetadata(null, null), isTrue);
      expect(sameMetadata(a, sameAsA), isTrue);
      expect(sameMetadata(a, null), isFalse);
      expect(sameMetadata(a, differentValue), isFalse);
      expect(sameMetadata(a, differentList), isFalse);
    });
  });

  group('action metadata merging via SurfaceModel.dispatchAction', () {
    test('preserves payload-only and call-site-only metadata', () async {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: BasicCatalog.v1_0(),
        protocolVersion: '1.0',
      );
      addTearDown(surface.dispose);

      final emitted = <A2uiRendererAction>[];
      surface.onAction.subscribe(emitted.add);

      await surface.dispatchAction({
        'event': {
          'name': 'fromPayload',
          'metadata': {
            'extensions': {'source': 'payload'},
          },
        },
      }, 'btn1');

      await surface.dispatchAction(
        {
          'event': {'name': 'fromCallSite'},
        },
        'btn2',
        metadata: {
          'extensions': {'source': 'callSite'},
        },
      );

      expect(emitted, hasLength(2));
      expect(emitted[0].metadata, {
        'extensions': {'source': 'payload'},
      });
      expect(emitted[1].metadata, {
        'extensions': {'source': 'callSite'},
      });
    });

    test('merges payload and call-site extensions with call-site precedence '
        'and drops empty merged extensions', () async {
      final surface = SurfaceModel<ComponentApi>(
        's2',
        defaultCatalog: BasicCatalog.v1_0(),
        protocolVersion: '1.0',
      );
      addTearDown(surface.dispose);

      final emitted = <A2uiRendererAction>[];
      surface.onAction.subscribe(emitted.add);

      await surface.dispatchAction(
        {
          'event': {
            'name': 'merged',
            'metadata': {
              'extensions': {'shared': 'fromPayload', 'onlyPayload': 1},
            },
          },
        },
        'btn1',
        metadata: {
          'extensions': {'shared': 'fromCallSite', 'onlyCallSite': 2},
        },
      );

      await surface.dispatchAction(
        {
          'event': {
            'name': 'emptyBoth',
            'metadata': {'extensions': <String, Object?>{}},
          },
        },
        'btn2',
        metadata: {'extensions': <String, Object?>{}},
      );

      expect(emitted, hasLength(2));
      expect(emitted[0].metadata, {
        'extensions': {
          'shared': 'fromCallSite',
          'onlyPayload': 1,
          'onlyCallSite': 2,
        },
      });
      expect(emitted[1].metadata, isNull);
    });
  });
}
