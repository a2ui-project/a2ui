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
import 'package:a2ui_core/src/validation/component_graph.dart';
import 'package:a2ui_core/src/validation/component_refs.dart';
import 'package:test/test.dart';

void main() {
  group('checkPathsAndRecursion', () {
    test('skips binding path checks inside updateDataModel.value', () {
      Map<String, Object?> deepCallValue = {'leaf': true};
      for (var i = 0; i < 8; i++) {
        deepCallValue = {
          'call': 'fn_$i',
          '@call': 'fn_$i',
          'path': 'invalid~tilde~path',
          '@path': 'invalid~tilde~path',
          'args': deepCallValue,
        };
      }

      final messageJson = <String, Object?>{
        'version': 'v0.9',
        'updateDataModel': {
          'surfaceId': 's1',
          'path': '/valid/path',
          'value': deepCallValue,
        },
      };

      expect(() => checkPathsAndRecursion(messageJson), returnsNormally);
      expect(
        () => checkPathsAndRecursion(
          messageJson,
          version: A2uiProtocolVersion.v1_0,
        ),
        returnsNormally,
      );

      final typedMessage = UpdateDataModelMessage(
        version: 'v0.9',
        surfaceId: 's1',
        path: '/valid/path',
        value: deepCallValue,
      );
      expect(() => checkPathsAndRecursion(typedMessage), returnsNormally);
    });

    test('validates updateDataModel.path syntax', () {
      final invalidJson = <String, Object?>{
        'version': 'v0.9',
        'updateDataModel': {
          'surfaceId': 's1',
          'path': '/invalid~path',
          'value': {'ok': true},
        },
      };

      expect(
        () => checkPathsAndRecursion(invalidJson),
        throwsA(isA<A2uiValidationError>()),
      );

      final typedInvalid = UpdateDataModelMessage(
        version: 'v0.9',
        surfaceId: 's1',
        path: '/invalid~path',
        value: const {'ok': true},
      );
      expect(
        () => checkPathsAndRecursion(typedInvalid),
        throwsA(isA<A2uiValidationError>()),
      );
    });

    test('still enforces global recursion limit on updateDataModel.value', () {
      Map<String, Object?> deepData = {'leaf': 1};
      for (var i = 0; i < maxComponentDepth + 5; i++) {
        deepData = {'nested': deepData};
      }

      final messageJson = <String, Object?>{
        'version': 'v0.9',
        'updateDataModel': {'surfaceId': 's1', 'path': '/', 'value': deepData},
      };

      expect(
        () => checkPathsAndRecursion(messageJson),
        throwsA(isA<A2uiRecursionError>()),
      );
    });

    test('handles non-String map keys in updateDataModel.value', () {
      final messageJson = <String, Object?>{
        'version': 'v0.9',
        'updateDataModel': {
          'surfaceId': 's1',
          'path': '/items',
          'value': <Object?, Object?>{
            1: 'one',
            2: <Object?, Object?>{true: 'nested'},
          },
        },
      };

      expect(() => checkPathsAndRecursion(messageJson), returnsNormally);
    });

    test('v0.9 mode validates path bindings, templates, and call depth', () {
      expect(
        () => checkPathsAndRecursion({
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Text',
                'text': {'path': '/bad~path'},
              },
            ],
          },
        }, version: A2uiProtocolVersion.v0_9),
        throwsA(isA<A2uiValidationError>()),
      );

      expect(
        () => checkPathsAndRecursion({
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Column',
                'children': {'path': '/bad~path', 'componentId': 'item'},
              },
            ],
          },
        }, version: A2uiProtocolVersion.v0_9),
        throwsA(isA<A2uiValidationError>()),
      );

      // @path is literal in v0.9 and should not be validated as a data binding.
      expect(
        () => checkPathsAndRecursion({
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Text',
                'meta': {'@path': 'not~a~pointer'},
              },
            ],
          },
        }, version: A2uiProtocolVersion.v0_9),
        returnsNormally,
      );

      Map<String, Object?> nestedCall = {
        'call': 'leaf',
        'args': <String, Object?>{},
      };
      for (var i = 0; i < 10; i++) {
        nestedCall = {
          'call': 'fn_$i',
          'args': {'inner': nestedCall},
        };
      }
      // Nested function calls are bounded only by the global depth limit.
      expect(
        () => checkPathsAndRecursion(
          nestedCall,
          version: A2uiProtocolVersion.v0_9,
        ),
        returnsNormally,
      );
      for (var i = 0; i < maxComponentDepth; i++) {
        nestedCall = {
          'call': 'fn_$i',
          'args': {'inner': nestedCall},
        };
      }
      expect(
        () => checkPathsAndRecursion(
          nestedCall,
          version: A2uiProtocolVersion.v0_9,
        ),
        throwsA(isA<A2uiRecursionError>()),
      );
    });

    test('v1.0 mode validates @path, templates, and @call while ignoring path/call', () {
      expect(
        () => checkPathsAndRecursion({
          'version': '1.0',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Text',
                'text': {'@path': '/bad~path'},
              },
            ],
          },
        }),
        throwsA(isA<A2uiValidationError>()),
      );

      // ChildListTemplate still uses {path, componentId} in v1.0.
      expect(
        () => checkPathsAndRecursion({
          'version': '1.0',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Column',
                'children': {'path': '/bad~path', 'componentId': 'item'},
              },
            ],
          },
        }),
        throwsA(isA<A2uiValidationError>()),
      );

      // Plain {'path': 'not~a~pointer'} without componentId is literal in v1.0.
      expect(
        () => checkPathsAndRecursion({
          'version': '1.0',
          'updateComponents': {
            'surfaceId': 's1',
            'components': [
              {
                'id': 'root',
                'component': 'Button',
                'action': {
                  'event': {
                    'name': 'open',
                    'context': {'path': 'not~a~pointer'},
                  },
                },
              },
            ],
          },
        }),
        returnsNormally,
      );

      Map<String, Object?> nestedAtCall = {
        '@call': 'leaf',
        'args': <String, Object?>{},
      };
      for (var i = 0; i < 10; i++) {
        nestedAtCall = {
          '@call': 'fn_$i',
          'args': {'inner': nestedAtCall},
        };
      }
      // Nested function calls are bounded only by the global depth limit.
      expect(
        () => checkPathsAndRecursion(
          nestedAtCall,
          version: A2uiProtocolVersion.v1_0,
        ),
        returnsNormally,
      );
      for (var i = 0; i < maxComponentDepth; i++) {
        nestedAtCall = {
          '@call': 'fn_$i',
          'args': {'inner': nestedAtCall},
        };
      }
      expect(
        () => checkPathsAndRecursion(
          nestedAtCall,
          version: A2uiProtocolVersion.v1_0,
        ),
        throwsA(isA<A2uiRecursionError>()),
      );
    });

    group('with grownFrom', () {
      /// A list nested past the depth limit, which fails the check wherever
      /// it is.
      List<Object?> tooDeep() {
        var value = <Object?>[];
        for (var i = 0; i < maxComponentDepth; i++) {
          value = [value];
        }
        return value;
      }

      UpdateDataModelMessage items(List<Object?> value) =>
          UpdateDataModelMessage(
            version: '1.0',
            surfaceId: 's1',
            path: '/items',
            value: value,
          );

      test('skips a list identical to the one at its place', () {
        final List<Object?> deep = tooDeep();
        expect(
          () => checkPathsAndRecursion(items([deep, 1])),
          throwsA(isA<A2uiRecursionError>()),
        );
        // grownFrom would not pass either, which shows that the list it
        // shares is not read again.
        expect(
          () => checkPathsAndRecursion(
            items([deep, 1]),
            grownFrom: items([deep]),
          ),
          returnsNormally,
        );
      });

      test('skips the same way in a message written as JSON', () {
        final List<Object?> deep = tooDeep();
        Map<String, Object?> json(List<Object?> value) => {
          'version': '1.0',
          'updateDataModel': {
            'surfaceId': 's1',
            'path': '/items',
            'value': value,
          },
        };
        expect(
          () =>
              checkPathsAndRecursion(json([deep, 1]), grownFrom: json([deep])),
          returnsNormally,
        );
      });

      test('checks what the message gained', () {
        expect(
          () => checkPathsAndRecursion(
            items([1, tooDeep()]),
            grownFrom: items([1]),
          ),
          throwsA(isA<A2uiRecursionError>()),
        );
      });

      test('checks a list that grownFrom holds at another place', () {
        final List<Object?> deep = tooDeep();
        expect(
          () => checkPathsAndRecursion(
            items([1, deep]),
            grownFrom: items([deep]),
          ),
          throwsA(isA<A2uiRecursionError>()),
        );
      });
    });
  });

  group('checkComponentGraph', () {
    test('rejects invalid maxExpandedNodes even on an empty surface', () {
      for (final bad in [0, -1]) {
        expect(
          () => checkComponentGraph(
            const <String>{},
            (_) => const [],
            ValidationConfig(maxExpandedNodes: bad),
          ),
          throwsRangeError,
        );
      }
    });

    test('counts a deep 5,000-node leaf-first chain iteratively without '
        'StackOverflowError', () {
      const length = 5000;
      // Leaf is n0000, n0001 -> n0000, ..., n4999 -> n4998. Sorted order
      // visits n0000 first so detectComponentCycles finishes at depth 0 under
      // allowMissingRoot: true, exercising the iterative expanded-node walk.
      final ids = <String>{
        for (var i = length - 1; i >= 0; i--)
          'n${i.toString().padLeft(4, '0')}',
      };
      final refs = <String, List<ComponentReference>>{
        'n0000': const [],
        for (var i = 1; i < length; i++)
          'n${i.toString().padLeft(4, '0')}': [
            ComponentReference(
              'n${(i - 1).toString().padLeft(4, '0')}',
              'child',
            ),
          ],
      };

      expect(
        () => checkComponentGraph(
          ids,
          (id) => refs[id] ?? const [],
          const ValidationConfig(allowMissingRoot: true, maxExpandedNodes: 100),
        ),
        throwsA(
          isA<A2uiRecursionError>().having(
            (e) => e.message,
            'message',
            contains('Expanded component tree limit exceeded'),
          ),
        ),
      );

      expect(
        () => checkComponentGraph(
          ids,
          (id) => refs[id] ?? const [],
          const ValidationConfig(
            allowMissingRoot: true,
            maxExpandedNodes: 6000,
          ),
        ),
        returnsNormally,
      );
    });

    test('visits rootId first under allowMissingRoot when root is present', () {
      final ids = <String>{'child1', 'root'};
      final refs = <String, List<ComponentReference>>{
        'root': const [ComponentReference('child1', 'children')],
        'child1': const [ComponentReference('root', 'children')],
      };

      expect(
        () => detectComponentCycles(
          ids,
          (id) => refs[id] ?? const [],
          rootId: 'root',
          allowMissingRoot: true,
        ),
        throwsA(
          isA<A2uiIntegrityError>().having(
            (e) => e.message,
            'message',
            contains("'root'"),
          ),
        ),
      );

      final absentRootIds = <String>{'b', 'a'};
      final absentRootRefs = <String, List<ComponentReference>>{
        'a': const [ComponentReference('b', 'children')],
        'b': const [ComponentReference('a', 'children')],
      };

      expect(
        () => detectComponentCycles(
          absentRootIds,
          (id) => absentRootRefs[id] ?? const [],
          rootId: 'root',
          allowMissingRoot: true,
        ),
        throwsA(
          isA<A2uiIntegrityError>().having(
            (e) => e.message,
            'message',
            contains("'a'"),
          ),
        ),
      );
    });
  });
}
