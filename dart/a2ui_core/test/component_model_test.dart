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

import 'support/test_catalog.dart';

void main() {
  group('ComponentModel', () {
    test('onUpdated fires on every property update, not just the first', () {
      final comp = ComponentModel('c1', 'Text', {'text': 'hello'});
      var updateCount = 0;
      comp.onUpdated.subscribe((_) => updateCount++);

      comp.properties = {'text': 'world'};
      expect(updateCount, 1, reason: 'first update should notify');

      comp.properties = {'text': 'again'};
      expect(updateCount, 2, reason: 'second update should also notify');

      comp.properties = {'text': 'and again'};
      expect(updateCount, 3, reason: 'third update should also notify');
    });

    test('toJson emits @catalogId and @metadata only when set', () {
      expect(ComponentModel('c1', 'Text', {'text': 'a'}).toJson(), {
        'id': 'c1',
        'component': 'Text',
        'text': 'a',
      });

      final comp = ComponentModel(
        'c1',
        'Text',
        {'text': 'a'},
        catalog: 'cat',
        metadata: {
          'extensions': {'k': 'v'},
        },
      );
      expect(comp.catalog, 'cat');
      expect(comp.metadata, {
        'extensions': {'k': 'v'},
      });
      expect(comp.properties, {'text': 'a'});
      expect(comp.toJson(), {
        'id': 'c1',
        'component': 'Text',
        '@catalogId': 'cat',
        '@metadata': {
          'extensions': {'k': 'v'},
        },
        'text': 'a',
      });
    });

    test('toJson keeps its id and type over same-named properties', () {
      final comp = ComponentModel('c1', 'Text', {
        'text': 'hi',
        'id': 'other',
        'component': 'Bogus',
      });

      expect(comp.toJson(), {'text': 'hi', 'id': 'c1', 'component': 'Text'});
    });

    test(
      'toJson writes @catalogId and @metadata beside same-named properties',
      () {
        final comp = ComponentModel(
          'c1',
          'Table',
          {
            'catalogId': 'source-a',
            'metadata': {'pageNumber': 0},
          },
          catalog: 'cat',
          metadata: {
            'extensions': {'k': 'v'},
          },
        );

        expect(comp.toJson(), {
          'id': 'c1',
          'component': 'Table',
          'catalogId': 'source-a',
          'metadata': {'pageNumber': 0},
          '@catalogId': 'cat',
          '@metadata': {
            'extensions': {'k': 'v'},
          },
        });
      },
    );

    test(
      'supports metadata accessors, events, and extension helpers',
      () async {
        final comp = ComponentModel('c1', 'Text', {'text': 'hi'});
        final metadataChanges = <Map<String, Object?>?>[];
        var updateCount = 0;
        comp.onMetadataChanged.subscribe(metadataChanges.add);
        comp.onUpdated.subscribe((_) => updateCount++);

        expect(comp.metadata, isNull);
        expect(comp.extensions, isNull);

        comp.setExtension('theme_ext', {'mode': 'dark'});
        await Future<void>.microtask(() {});
        expect(comp.metadata, {
          'extensions': {
            'theme_ext': {'mode': 'dark'},
          },
        });
        expect(comp.extensions, {
          'theme_ext': {'mode': 'dark'},
        });
        expect(metadataChanges, hasLength(1));
        expect(updateCount, 0);

        // No-op on identical value
        comp.setExtension('theme_ext', {'mode': 'dark'});
        await Future<void>.microtask(() {});
        expect(metadataChanges, hasLength(1));

        // setExtension with null stores null
        comp.setExtension('theme_ext', null);
        await Future<void>.microtask(() {});
        expect(comp.extensions, {'theme_ext': null});
        expect(metadataChanges, hasLength(2));

        // removeExtension deletes key and collapses empty metadata to null
        comp.removeExtension('theme_ext');
        await Future<void>.microtask(() {});
        expect(comp.metadata, isNull);
        expect(comp.extensions, isNull);
        expect(metadataChanges, hasLength(3));
        expect(metadataChanges.last, isNull);

        // Empty metadata envelopes normalize to null via setter
        comp.metadata = <String, Object?>{};
        expect(comp.metadata, isNull);
        comp.metadata = <String, Object?>{'extensions': <String, Object?>{}};
        expect(comp.metadata, isNull);

        expect(
          () => comp.setExtension('bad-key', 1),
          throwsA(isA<A2uiValidationError>()),
        );
      },
    );
  });

  group('SurfaceComponentsModel', () {
    late SurfaceComponentsModel model;

    setUp(() {
      model = SurfaceComponentsModel(catalog: TestCatalog());
      model.addComponent(
        ComponentModel('root', 'Column', {
          'children': ['a', 'b'],
        }),
      );
      model.addComponent(ComponentModel('a', 'Text', {'text': 'x'}));
    });

    tearDown(() => model.dispose());

    test('exposes its components as a collection', () {
      expect(model.size, 2);
      expect(model.has('a'), isTrue);
      expect(model.has('b'), isFalse);
      expect(model.keys, ['root', 'a']);
      expect(model.values.map((c) => c.id), ['root', 'a']);
      expect(model.entries.map((e) => e.key), ['root', 'a']);
      expect(model.getAll().map((c) => c.id), ['root', 'a']);
    });

    test('insertComponent adds a component at a position', () {
      final created = <String>[];
      model.onCreated.subscribe((c) => created.add(c.id));
      expect(model.catalogIds, [null]);

      model.insertComponent(
        1,
        ComponentModel('b', 'Text', {'text': 'y'}, catalog: 'other'),
      );
      model.insertComponent(0, ComponentModel('c', 'Text', {'text': 'z'}));
      model.insertComponent(4, ComponentModel('d', 'Text', {'text': 'w'}));

      expect(model.keys, ['c', 'root', 'b', 'a', 'd']);
      expect(created, ['b', 'c', 'd']);
      expect(model.catalogIds, [null, 'other']);
      expect(
        () => model.insertComponent(0, ComponentModel('a', 'Text', {})),
        throwsA(isA<A2uiStateError>()),
      );
      expect(
        () => model.insertComponent(6, ComponentModel('e', 'Text', {})),
        throwsRangeError,
      );
      expect(model.keys, ['c', 'root', 'b', 'a', 'd']);
    });

    test('insertComponent puts catalogs in the order of the components', () {
      model.addComponent(
        ComponentModel('b', 'Text', {'text': 'y'}, catalog: 'later'),
      );
      expect(model.catalogIds, [null, 'later']);

      model.insertComponent(
        0,
        ComponentModel('c', 'Text', {'text': 'z'}, catalog: 'first'),
      );

      expect(model.catalogIds, ['first', null, 'later']);
    });

    test('restoreReferenceFields puts back the fields saveReferenceFields '
        'found', () {
      // Derived from the catalog on first use, so nothing is saved yet.
      final SavedReferenceFields derived = model.saveReferenceFields();
      model.refFields = const {};
      expect(model.getChildIds('root'), isEmpty);

      model.restoreReferenceFields(derived);
      expect(model.getChildIds('root'), ['a', 'b']);

      final Object fields = model.refFields;
      final SavedReferenceFields saved = model.saveReferenceFields();
      model.refFields = const {};
      model.restoreReferenceFields(saved);
      expect(model.refFields, same(fields));
      expect(model.getChildIds('root'), ['a', 'b']);
    });

    test('insertComponents adds components at their positions at once', () {
      // root, a, then b, c, d.
      for (final id in ['b', 'c', 'd']) {
        model.addComponent(ComponentModel(id, 'Text', {'text': id}));
      }
      final created = <String>[];
      model.onCreated.subscribe((c) => created.add(c.id));

      model.insertComponents([
        (0, ComponentModel('x', 'Text', {})),
        (2, ComponentModel('y', 'Text', {}, catalog: 'other')),
        (3, ComponentModel('z', 'Text', {})),
        (8, ComponentModel('w', 'Text', {})),
      ]);

      expect(model.keys, ['x', 'root', 'y', 'z', 'a', 'b', 'c', 'd', 'w']);
      expect(model.catalogIds, [null, 'other']);
      expect(created, ['x', 'y', 'z', 'w']);
      model.insertComponents([]);
      expect(model.size, 9);
    });

    test('insertComponents rejects a batch it cannot add whole', () {
      Matcher leavesModel = predicate<void Function()>((call) {
        try {
          call();
        } catch (_) {
          return model.keys.join(',') == 'root,a';
        }
        return false;
      }, 'throws and leaves the model as it was');

      expect(
        () => model.insertComponents([(0, ComponentModel('a', 'Text', {}))]),
        leavesModel,
      );
      expect(
        () => model.insertComponents([
          (0, ComponentModel('x', 'Text', {})),
          (1, ComponentModel('x', 'Text', {})),
        ]),
        leavesModel,
      );
      expect(
        () => model.insertComponents([
          (1, ComponentModel('x', 'Text', {})),
          (1, ComponentModel('y', 'Text', {})),
        ]),
        leavesModel,
      );
      expect(
        () => model.insertComponents([
          (0, ComponentModel('x', 'Text', {})),
          (4, ComponentModel('y', 'Text', {})),
        ]),
        leavesModel,
      );
      expect(
        () => model.insertComponents([(-1, ComponentModel('x', 'Text', {}))]),
        throwsRangeError,
      );
    });

    test('getChildIds lists referenced ids, including unresolved ones', () {
      expect(model.getChildIds('root'), ['a', 'b']);
      expect(model.getChildIds('a'), isEmpty);
      expect(model.getChildIds('missing'), isEmpty);
    });

    test('validateTopology applies the config flags', () {
      expect(
        () => model.validateTopology(),
        throwsA(isA<A2uiIntegrityError>()),
      );
      expect(
        () => model.validateTopology(
          const ValidationConfig(allowDanglingReferences: true),
        ),
        returnsNormally,
      );
      expect(
        () => model.validateTopology(
          const ValidationConfig(allowDanglingReferences: true, rootId: 'x'),
        ),
        throwsA(isA<A2uiIntegrityError>()),
      );
    });

    test('validateReferences reports instead of throwing', () {
      final List<A2uiValidationError> errors = model.validateReferences();
      expect(errors, hasLength(1));
      expect(errors.single, isA<A2uiIntegrityError>());
      expect(model.validateReferences(ValidationConfig.relaxed), isEmpty);
    });

    test('detectCycles returns what the root reaches', () {
      expect(model.detectCycles(), {'root', 'a'});
    });

    test('detectCycles throws A2uiRecursionError on self-references, cycles '
        'and over-deep chains', () {
      model.addComponent(
        ComponentModel('self', 'Column', {
          'children': ['self'],
        }),
      );
      expect(
        () => model.detectCycles(rootId: 'self'),
        throwsA(isA<A2uiRecursionError>()),
      );

      model.addComponent(
        ComponentModel('b', 'Column', {
          'children': ['root'],
        }),
      );
      expect(() => model.detectCycles(), throwsA(isA<A2uiRecursionError>()));

      model.removeComponent('self');
      model.removeComponent('b');
      expect(
        () => model.detectCycles(maxDepth: 0),
        throwsA(isA<A2uiRecursionError>()),
      );
    });

    test('detectCycles reports only the components of the cycle', () {
      // root -> b -> c -> d -> c: only c and d are in the cycle.
      model.addComponent(
        ComponentModel('b', 'Column', {
          'children': ['c'],
        }),
      );
      model.addComponent(
        ComponentModel('c', 'Column', {
          'children': ['d'],
        }),
      );
      model.addComponent(
        ComponentModel('d', 'Column', {
          'children': ['c'],
        }),
      );
      expect(
        () => model.detectCycles(),
        throwsA(
          isA<A2uiRecursionError>().having((e) => e.cycle, 'cycle', [
            'c',
            'd',
            'c',
          ]),
        ),
      );

      model.get('d')!.properties = {
        'children': ['d'],
      };
      expect(
        () => model.detectCycles(),
        throwsA(
          isA<A2uiRecursionError>().having((e) => e.cycle, 'cycle', ['d', 'd']),
        ),
      );
    });

    test('validateComponentsUpdate checks a candidate without mutating', () {
      expect(
        () => model.validateComponentsUpdate([
          {'id': 'b', 'component': 'Text', 'text': 'y'},
        ]),
        returnsNormally,
      );
      expect(model.has('b'), isFalse);

      expect(
        () => model.validateComponentsUpdate([
          {
            'id': 'a',
            'children': ['root'],
          },
          {
            'id': 'a2',
            'component': 'Column',
            'children': ['a2'],
          },
        ], ValidationConfig.relaxed),
        throwsA(isA<A2uiRecursionError>()),
      );
      expect(model.get('a')!.type, 'Text');
    });

    test('rejects a high-fanout acyclic DAG bomb within maxDepth', () {
      // Depth 12, fan-out 4 per level -> (4^13 - 1) / 3 = 22,369,621 expanded nodes
      final bombModel = SurfaceComponentsModel(catalog: TestCatalog());
      bombModel.addComponent(
        ComponentModel('root', 'Column', {
          'children': ['L11', 'L11', 'L11', 'L11'],
        }),
      );
      for (var i = 11; i >= 2; i--) {
        final next = 'L${(i - 1).toString().padLeft(2, '0')}';
        bombModel.addComponent(
          ComponentModel('L${i.toString().padLeft(2, '0')}', 'Column', {
            'children': [next, next, next, next],
          }),
        );
      }
      bombModel.addComponent(
        ComponentModel('L01', 'Column', {
          'children': ['leaf', 'leaf', 'leaf', 'leaf'],
        }),
      );
      bombModel.addComponent(ComponentModel('leaf', 'Text', {'text': 'x'}));

      expect(
        () => bombModel.validateTopology(const ValidationConfig(maxDepth: 12)),
        throwsA(
          isA<A2uiRecursionError>().having(
            (e) => e.message,
            'message',
            contains('Expanded component tree limit exceeded'),
          ),
        ),
      );
    });

    test('enforces exact maxExpandedNodes boundary', () {
      // root -> [c1, c1], c1 -> [leaf, leaf] => 1 + 2 * (1 + 2 * 1) = 7 nodes
      final dagModel = SurfaceComponentsModel(catalog: TestCatalog());
      dagModel.addComponent(
        ComponentModel('root', 'Column', {
          'children': ['c1', 'c1'],
        }),
      );
      dagModel.addComponent(
        ComponentModel('c1', 'Column', {
          'children': ['leaf', 'leaf'],
        }),
      );
      dagModel.addComponent(ComponentModel('leaf', 'Text', {'text': 'x'}));

      expect(
        () => dagModel.validateTopology(
          const ValidationConfig(maxExpandedNodes: 7),
        ),
        returnsNormally,
      );
      expect(
        () => dagModel.validateTopology(
          const ValidationConfig(maxExpandedNodes: 6),
        ),
        throwsA(
          isA<A2uiRecursionError>().having(
            (e) => e.message,
            'message',
            contains('Expanded component tree limit exceeded'),
          ),
        ),
      );
    });

    test('counts dangling placeholders and checks all subtrees when '
        'allowMissingRoot is true', () {
      // L2 -> [L1, L1], L1 -> [missing, missing] => 1 + 2 * (1 + 2 * 1) = 7
      final dagModel = SurfaceComponentsModel(catalog: TestCatalog());
      dagModel.addComponent(
        ComponentModel('L2', 'Column', {
          'children': ['L1', 'L1'],
        }),
      );
      dagModel.addComponent(
        ComponentModel('L1', 'Column', {
          'children': ['missing', 'missing'],
        }),
      );

      expect(
        () => dagModel.validateTopology(
          const ValidationConfig(
            allowMissingRoot: true,
            allowDanglingReferences: true,
            maxExpandedNodes: 7,
          ),
        ),
        returnsNormally,
      );
      expect(
        () => dagModel.validateTopology(
          const ValidationConfig(
            allowMissingRoot: true,
            allowDanglingReferences: true,
            maxExpandedNodes: 6,
          ),
        ),
        throwsA(
          isA<A2uiRecursionError>().having(
            (e) => e.message,
            'message',
            contains('Expanded component tree limit exceeded'),
          ),
        ),
      );
    });

    test('throws RangeError for invalid maxExpandedNodes values', () {
      final singleModel = SurfaceComponentsModel(catalog: TestCatalog());
      singleModel.addComponent(ComponentModel('root', 'Text', {'text': 'x'}));

      for (final bad in [0, -1]) {
        expect(
          () => singleModel.validateTopology(
            ValidationConfig(maxExpandedNodes: bad),
          ),
          throwsRangeError,
        );
      }
    });
  });
}
