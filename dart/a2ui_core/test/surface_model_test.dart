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
  group('SurfaceGroupModel', () {
    late TestCatalog catalog;

    setUp(() {
      catalog = TestCatalog();
    });

    test('removes action forwarder listener when surface is deleted', () {
      final group = SurfaceGroupModel<ComponentApi>();
      final surface = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      group.addSurface(surface);

      // Verify the forwarder works while surface is alive.
      var actionCount = 0;
      group.onAction.subscribe((_) => actionCount++);

      surface.dispatchAction({
        'event': {'name': 'test'},
      }, 'c1');
      expect(actionCount, 1);

      // Delete the surface — the forwarder should be removed before
      // the surface is disposed.
      group.deleteSurface('s1');

      // Create a new surface with the same ID and verify the group
      // only forwards from the new one (not a leaked old listener).
      final surface2 = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: catalog,
      );
      group.addSurface(surface2);

      actionCount = 0;
      surface2.dispatchAction({
        'event': {'name': 'test2'},
      }, 'c1');
      // Should be exactly 1 — if the old listener leaked, it would
      // have thrown (dispatching on a disposed surface) or
      // double-counted.
      expect(actionCount, 1);
    });

    test('detachSurface removes a surface without disposing of it, and '
        'addSurface puts the same object back', () {
      final group = SurfaceGroupModel<ComponentApi>();
      final surface = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog)
        ..componentsModel.addComponent(ComponentModel('root', 'Text', {}))
        ..dataModel.set('/k', 1);
      group.addSurface(surface);
      final events = <String>[];
      group.onSurfaceCreated.subscribe((s) => events.add('created ${s.id}'));
      group.onSurfaceDeleted.subscribe((id) => events.add('deleted $id'));
      var actionCount = 0;
      group.onAction.subscribe((_) => actionCount++);

      expect(group.detachSurface('s1'), same(surface));
      expect(group.getSurface('s1'), isNull);
      expect(group.detachSurface('s1'), isNull);
      surface.dispatchAction({
        'event': {'name': 'detached'},
      }, 'c1');
      expect(actionCount, 0);
      // Not disposed: the surface keeps its components and data.
      expect(surface.componentsModel.keys, ['root']);
      expect(surface.dataModel.get('/k'), 1);

      group.addSurface(surface);
      expect(group.getSurface('s1'), same(surface));
      surface.dispatchAction({
        'event': {'name': 'back'},
      }, 'c1');
      expect(actionCount, 1);
      expect(events, ['deleted s1', 'created s1']);

      group.dispose();
    });

    test('reports functionCall and call actions to onError', () async {
      final surface = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      var actionCount = 0;
      final errors = <A2uiRendererError>[];
      surface.onAction.subscribe((_) => actionCount++);
      surface.onError.subscribe(errors.add);

      await surface.dispatchAction({
        'functionCall': {'call': 'doTask', 'args': <String, dynamic>{}},
      }, 'c1');
      expect(actionCount, 0);
      expect(errors, hasLength(1));
      expect(errors.last.code, 'INVALID_ACTION');

      await surface.dispatchAction({
        'call': 'doTask',
        'args': <String, dynamic>{},
      }, 'c1');
      expect(actionCount, 0);
      expect(errors, hasLength(2));
      expect(errors.last.code, 'INVALID_ACTION');
    });

    test('dispatches direct name action with userMessage', () {
      final surface = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      A2uiRendererAction? dispatched;
      surface.onAction.subscribe((action) => dispatched = action);

      surface.dispatchAction({
        'name': 'submit_name',
        'userMessage': 'Action performed',
        'context': {'key': 'val'},
      }, 'c1');

      expect(dispatched, isNotNull);
      expect(dispatched!.name, 'submit_name');
      expect(dispatched!.userMessage, 'Action performed');
      expect(dispatched!.context, {'key': 'val'});
    });

    test('safely normalizes non-map context and non-string userMessage', () {
      final surface = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      A2uiRendererAction? dispatched;
      surface.onAction.subscribe((action) => dispatched = action);

      surface.dispatchAction({
        'name': 'test_action',
        'context': 'not_a_map',
        'userMessage': 12345,
      }, 'c1');

      expect(dispatched, isNotNull);
      expect(dispatched!.name, 'test_action');
      expect(dispatched!.context, isEmpty);
      expect(dispatched!.userMessage, isNull);
    });

    test(
      'reports an event whose name is missing, empty, or not a string',
      () async {
        final surface = SurfaceModel<ComponentApi>(
          's1',
          defaultCatalog: catalog,
        );
        A2uiRendererAction? dispatched;
        final errors = <A2uiRendererError>[];
        surface.onAction.subscribe((action) => dispatched = action);
        surface.onError.subscribe(errors.add);

        await surface.dispatchAction({
          'event': {'name': 42},
        }, 'c1');
        await surface.dispatchAction({'name': 42}, 'c1');
        await surface.dispatchAction({
          'event': {'name': ''},
        }, 'c1');
        await surface.dispatchAction({'foo': 'bar'}, 'c1');

        expect(dispatched, isNull);
        expect(errors, hasLength(4));
        expect(errors.every((e) => e.code == 'INVALID_ACTION'), isTrue);
      },
    );

    test('throws A2uiStateError when a surface id is added twice', () {
      final group = SurfaceGroupModel<ComponentApi>();
      addTearDown(group.dispose);
      final first = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      final second = SurfaceModel<ComponentApi>('s1', defaultCatalog: catalog);
      addTearDown(second.dispose);
      group.addSurface(first);

      expect(() => group.addSurface(second), throwsA(isA<A2uiStateError>()));
      expect(group.getSurface('s1'), same(first));
    });
  });

  group('SurfaceModel catalogs', () {
    Catalog<ComponentApi, FunctionImplementation> catalogNamed(
      String id, {
      A2uiProtocolVersion? protocolVersion,
    }) => Catalog<ComponentApi, FunctionImplementation>(
      id: id,
      components: const [],
      protocolVersion: protocolVersion,
    );

    Matcher catalogError(String message, {String? catalogId}) =>
        isA<A2uiCatalogError>()
            .having((e) => e.message, 'message', message)
            .having((e) => e.catalogId, 'catalogId', catalogId);

    test('resolves an explicit catalog id the surface supports', () {
      final Catalog<ComponentApi, FunctionImplementation> a = catalogNamed('a');
      final Catalog<ComponentApi, FunctionImplementation> b = catalogNamed('b');
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: a,
        availableCatalogs: [a, b],
      );

      expect(surface.resolveCatalog('b'), same(b));
      expect(surface.resolveCatalog('a'), same(a));
    });

    test('rejects an explicit catalog id the surface does not support', () {
      final Catalog<ComponentApi, FunctionImplementation> a = catalogNamed('a');
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: a,
        availableCatalogs: [a],
      );

      expect(
        () => surface.resolveCatalog('vendor'),
        throwsA(
          catalogError(
            "Catalog not found: vendor. Item names a catalog surface 's1' "
            'does not have. Available: a.',
            catalogId: 'vendor',
          ),
        ),
      );
    });

    test('resolves an item without a catalog id to the default catalog', () {
      final Catalog<ComponentApi, FunctionImplementation> a = catalogNamed('a');
      final Catalog<ComponentApi, FunctionImplementation> b = catalogNamed('b');
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: a,
        availableCatalogs: [b],
      );

      expect(surface.resolveCatalog(null), same(a));
      expect(surface.availableCatalogs.keys, unorderedEquals(['a', 'b']));
    });

    test('raises when there is neither a catalog id nor a default', () {
      // The surface supports exactly one catalog, and still does not fall
      // back to it: v1.0 forbids a fallback to the supported set.
      final Catalog<ComponentApi, FunctionImplementation> a = catalogNamed('a');
      final surface = SurfaceModel<ComponentApi>('s1', availableCatalogs: [a]);

      expect(surface.defaultCatalog, isNull);
      expect(
        () => surface.resolveCatalog(null),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test('rejects an available catalog of another protocol version', () {
      expect(
        () => SurfaceModel<ComponentApi>(
          's1',
          protocolVersion: '1.0',
          defaultCatalog: catalogNamed(
            'basic',
            protocolVersion: A2uiProtocolVersion.v1_0,
          ),
          availableCatalogs: [
            catalogNamed('old', protocolVersion: A2uiProtocolVersion.v0_9),
          ],
        ),
        throwsA(
          catalogError(
            "Protocol version mismatch: cannot mix catalog 'old' (v0.9) with "
            'surface version 1.0.',
            catalogId: 'old',
          ),
        ),
      );
    });

    test(
      'addCatalog enforces constructor duplicate-id and version invariants',
      () {
        final Catalog<ComponentApi, FunctionImplementation> basic =
            catalogNamed('basic', protocolVersion: A2uiProtocolVersion.v1_0);
        final Catalog<ComponentApi, FunctionImplementation> custom =
            catalogNamed('custom', protocolVersion: A2uiProtocolVersion.v1_0);
        final surface = SurfaceModel<ComponentApi>(
          's1',
          protocolVersion: '1.0',
          defaultCatalog: basic,
        );

        surface.addCatalog(custom);
        expect(surface.availableCatalogs['custom'], same(custom));

        // Re-adding the identical catalog instance is a no-op.
        surface.addCatalog(custom);

        // Adding a different instance with an existing id throws.
        expect(
          () => surface.addCatalog(
            catalogNamed('basic', protocolVersion: A2uiProtocolVersion.v1_0),
          ),
          throwsA(
            catalogError(
              "Surface 's1' was given two catalogs with id 'basic'.",
              catalogId: 'basic',
            ),
          ),
        );

        // Adding an incompatible protocol version throws.
        expect(
          () => surface.addCatalog(
            catalogNamed('old', protocolVersion: A2uiProtocolVersion.v0_9),
          ),
          throwsA(
            catalogError(
              "Protocol version mismatch: cannot mix catalog 'old' (v0.9) with "
              'surface version 1.0.',
              catalogId: 'old',
            ),
          ),
        );

        // Adding an unversioned catalog to a v1.0 surface throws.
        expect(
          () => surface.addCatalog(catalogNamed('unversioned')),
          throwsA(
            catalogError(
              'Protocol version mismatch: cannot mix unversioned catalog '
              "'unversioned' with surface version 1.0.",
              catalogId: 'unversioned',
            ),
          ),
        );
      },
    );

    test('accepts catalogs of compatible protocol versions', () {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        protocolVersion: 'v0.9',
        defaultCatalog: catalogNamed(
          'a',
          protocolVersion: A2uiProtocolVersion.v0_9_1,
        ),
        availableCatalogs: [
          catalogNamed('b', protocolVersion: A2uiProtocolVersion.v0_9),
          catalogNamed('c'),
        ],
      );

      expect(surface.availableCatalogs.keys, unorderedEquals(['a', 'b', 'c']));
    });

    test('accepts an unversioned catalog on a pre-v1.0 surface', () {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        protocolVersion: 'v0.9.1',
        defaultCatalog: catalogNamed('a'),
        availableCatalogs: [catalogNamed('b')],
      );

      expect(surface.availableCatalogs.keys, unorderedEquals(['a', 'b']));
    });

    test('rejects an unversioned catalog on a v1.0 surface', () {
      expect(
        () => SurfaceModel<ComponentApi>(
          's1',
          protocolVersion: '1.0',
          defaultCatalog: catalogNamed(
            'basic',
            protocolVersion: A2uiProtocolVersion.v1_0,
          ),
          availableCatalogs: [catalogNamed('v09')],
        ),
        throwsA(
          catalogError(
            'Protocol version mismatch: cannot mix unversioned catalog '
            "'v09' with surface version 1.0.",
            catalogId: 'v09',
          ),
        ),
      );
      expect(
        () => SurfaceModel<ComponentApi>(
          's1',
          protocolVersion: '1.0',
          defaultCatalog: catalogNamed('v09'),
        ),
        throwsA(
          catalogError(
            'Protocol version mismatch: cannot mix unversioned catalog '
            "'v09' with surface version 1.0.",
            catalogId: 'v09',
          ),
        ),
      );
    });

    test('rejects two different available catalogs with one id', () {
      expect(
        () => SurfaceModel<ComponentApi>(
          's1',
          availableCatalogs: [catalogNamed('a'), catalogNamed('a')],
        ),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test(
      'dispatchAction ignores explicit catalogId on the action payload',
      () async {
        final surface = SurfaceModel<ComponentApi>(
          's1',
          defaultCatalog: catalogNamed('a'),
        );
        final dispatched = <A2uiRendererAction>[];
        surface.onAction.subscribe(dispatched.add);

        await surface.dispatchAction({
          'event': {'name': 'wrapped', 'catalogId': 'b'},
        }, 'c1');
        await surface.dispatchAction({
          'name': 'direct',
          'catalogId': 'c',
        }, 'c1');
        await surface.dispatchAction({
          'event': {'name': 'plain'},
        }, 'c1');

        expect(dispatched.map((a) => a.catalogId), [null, null, null]);
      },
    );

    test('dispatchAction emits non-default component catalogId', () async {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: catalogNamed('a'),
        availableCatalogs: [catalogNamed('b')],
      );
      surface.componentsModel.addComponent(
        ComponentModel('implicit_btn', 'Button', const {}),
      );
      surface.componentsModel.addComponent(
        ComponentModel('default_btn', 'Button', const {}, catalog: 'a'),
      );
      surface.componentsModel.addComponent(
        ComponentModel('custom_btn', 'Button', const {}, catalog: 'b'),
      );
      final dispatched = <A2uiRendererAction>[];
      surface.onAction.subscribe(dispatched.add);

      await surface.dispatchAction({
        'event': {'name': 'tap_implicit'},
      }, 'implicit_btn');
      await surface.dispatchAction({
        'event': {'name': 'tap_default'},
      }, 'default_btn');
      await surface.dispatchAction({
        'event': {'name': 'tap_custom'},
      }, 'custom_btn');

      expect(dispatched.map((a) => a.catalogId), [null, null, 'b']);
    });

    test(
      'dispatchAction emits component catalogId on a defaultless surface',
      () async {
        final surface = SurfaceModel<ComponentApi>(
          's2',
          availableCatalogs: [catalogNamed('b')],
        );
        surface.componentsModel.addComponent(
          ComponentModel('b_btn', 'Button', const {}, catalog: 'b'),
        );
        final dispatched = <A2uiRendererAction>[];
        surface.onAction.subscribe(dispatched.add);

        await surface.dispatchAction({
          'event': {'name': 'tap_b'},
        }, 'b_btn');

        expect(dispatched.map((a) => a.catalogId), ['b']);
      },
    );

    test('ComponentContext.dispatchAction preserves firing component catalogId '
        'if the component is replaced before dispatch completes', () async {
      final surface = SurfaceModel<ComponentApi>(
        's3',
        defaultCatalog: catalogNamed('a'),
        availableCatalogs: [catalogNamed('b')],
      );
      final btn = ComponentModel('btn', 'Button', const {}, catalog: 'b');
      surface.componentsModel.addComponent(btn);
      final ctx = ComponentContext(surface, btn);
      final dispatched = <A2uiRendererAction>[];
      surface.onAction.subscribe(dispatched.add);

      // Replace `btn` with a default-catalog component before dispatching
      // (matching what happens while an async agent call in action context
      // is pending).
      surface.componentsModel.removeComponent('btn');
      surface.componentsModel.addComponent(
        ComponentModel('btn', 'Button', const {}, catalog: 'a'),
      );

      await ctx.dispatchAction({
        'event': {'name': 'checkout', 'catalogId': 'ignored-override'},
      });

      expect(dispatched.map((a) => a.catalogId), ['b']);
    });

    test('delivers warnings stamped with the surface id', () async {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: catalogNamed('a'),
      );
      final warnings = <A2uiWarning>[];
      surface.onWarning.subscribe(warnings.add);

      await surface.dispatchWarning(
        const A2uiWarning(
          code: 'MISSING_DATA_BINDING',
          message: 'No data at /name.',
          path: '/name',
        ),
      );

      expect(warnings, hasLength(1));
      expect(warnings.single.code, 'MISSING_DATA_BINDING');
      expect(warnings.single.message, 'No data at /name.');
      expect(warnings.single.path, '/name');
      expect(warnings.single.surfaceId, 's1');
    });

    test('holds surface metadata', () {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        metadata: const {
          'extensions': {'x': 1},
        },
      );

      expect(surface.metadata, {
        'extensions': {'x': 1},
      });
    });

    test(
      'supports metadata accessors, signals, events, and extension helpers',
      () async {
        final surface = SurfaceModel<ComponentApi>('s1');
        final changes = <Map<String, Object?>?>[];
        surface.onMetadataChanged.subscribe(changes.add);

        expect(surface.metadata, isNull);
        expect(surface.extensions, isNull);
        expect(surface.metadataSignal.value, isNull);

        surface.setExtension('ext_a', 1);
        await Future<void>.microtask(() {});
        expect(surface.metadata, {
          'extensions': {'ext_a': 1},
        });
        expect(surface.extensions, {'ext_a': 1});
        expect(surface.metadataSignal.value, {
          'extensions': {'ext_a': 1},
        });
        expect(changes, hasLength(1));

        // No-op when setting identical value
        surface.setExtension('ext_a', 1);
        await Future<void>.microtask(() {});
        expect(changes, hasLength(1));

        // setExtension with null stores null
        surface.setExtension('ext_a', null);
        await Future<void>.microtask(() {});
        expect(surface.extensions, {'ext_a': null});
        expect(changes, hasLength(2));

        // removeExtension deletes key and collapses empty metadata to null
        surface.removeExtension('ext_a');
        await Future<void>.microtask(() {});
        expect(surface.metadata, isNull);
        expect(surface.extensions, isNull);
        expect(surface.metadataSignal.value, isNull);
        expect(changes, hasLength(3));
        expect(changes.last, isNull);

        // Empty metadata envelopes normalize to null via setter
        surface.metadata = <String, Object?>{};
        expect(surface.metadata, isNull);
        surface.metadata = <String, Object?>{'extensions': <String, Object?>{}};
        expect(surface.metadata, isNull);

        expect(
          () => surface.setExtension('bad-key', 1),
          throwsA(isA<A2uiValidationError>()),
        );
      },
    );

    test(
      'dispatches action with UTC timestamp that serializes with trailing Z',
      () {
        final surface = SurfaceModel<ComponentApi>('s1');
        A2uiRendererAction? dispatched;
        surface.onAction.subscribe((action) => dispatched = action);

        surface.dispatchAction({
          'event': {'name': 'submit'},
        }, 'c1');

        expect(dispatched, isNotNull);
        expect(dispatched!.timestamp.isUtc, isTrue);
        expect(dispatched!.toJson()['timestamp'], endsWith('Z'));
      },
    );
  });
}
