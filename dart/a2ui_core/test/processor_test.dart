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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:test/test.dart';

import 'support/test_catalog.dart';

void main() {
  group('MessageProcessor catalog scope', () {
    Catalog<ComponentApi, FunctionImplementation> namedCatalog(
      String id,
      String component,
    ) => Catalog<ComponentApi, FunctionImplementation>(
      id: id,
      protocolVersion: A2uiProtocolVersion.v0_9,
      components: [
        ComponentApi(
          name: component,
          schema: Schema.object(
            properties: {
              'id': Schema.string(),
              'component': Schema.string(),
              'a': Schema.string(),
            },
            required: ['component', 'a'],
            additionalProperties: false,
          ),
        ),
      ],
    );

    late MessageProcessor<ComponentApi> processor;

    setUp(() {
      processor = MessageProcessor<ComponentApi>(
        catalogs: [namedCatalog('cat1', 'Alpha'), namedCatalog('cat2', 'Beta')],
        defaultVersion: A2uiProtocolVersion.v0_9,
        // Strict, so that a type outside the surface's catalog is rejected.
        validationConfig: ValidationConfig.strict,
      );
      processor.processMessages(
        AgentToRendererMessagePayload([
          CreateSurfaceMessage(
            version: 'v0.9',
            surfaceId: 's1',
            catalogId: 'cat1',
          ),
          CreateSurfaceMessage(
            version: 'v0.9',
            surfaceId: 's2',
            catalogId: 'cat2',
          ),
        ]),
      );
    });

    void update(String surfaceId, String component) =>
        processor.processMessages(
          AgentToRendererMessagePayload([
            UpdateComponentsMessage(
              version: 'v0.9',
              surfaceId: surfaceId,
              components: [
                {'id': 'root', 'component': component, 'a': 'x'},
              ],
            ),
          ]),
        );

    test('checks each surface against the catalog it was created with', () {
      // A processor supports several catalogs at once, but a component belongs
      // to exactly one. Each surface is checked against its own catalog, not
      // against the union of everything the processor supports.
      expect(() => update('s1', 'Alpha'), returnsNormally);
      expect(() => update('s2', 'Beta'), returnsNormally);
    });

    test('rejects a component from another surface\'s catalog', () {
      expect(() => update('s1', 'Beta'), throwsA(isA<A2uiValidationError>()));
      expect(() => update('s2', 'Alpha'), throwsA(isA<A2uiValidationError>()));
    });

    test('builds one validator per catalog and reuses it', () {
      final Catalog<ComponentApi, FunctionImplementation> cat1 =
          processor.catalogs.first;
      expect(processor.validatorFor(cat1).catalog.id, 'cat1');
      expect(
        processor.validatorFor(cat1),
        same(processor.validatorFor(cat1)),
        reason: 'resolved component schemas are cached on the validator',
      );
      expect(
        processor.validatorFor(processor.catalogs.last).catalog.id,
        'cat2',
      );
    });
  });

  group('MessageProcessor available catalogs', () {
    Catalog<ComponentApi, FunctionImplementation> catalogNamed(
      String id, {
      A2uiProtocolVersion? protocolVersion,
    }) => Catalog<ComponentApi, FunctionImplementation>(
      id: id,
      components: const [],
      protocolVersion: protocolVersion,
    );

    Map<String, Catalog<ComponentApi, FunctionImplementation>> availableFor(
      A2uiProtocolVersion version, {
      required String catalogId,
    }) {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [
          catalogNamed('modern', protocolVersion: A2uiProtocolVersion.v1_0),
          catalogNamed('v09'),
        ],
        defaultVersion: version,
      );
      processor.processMessages(
        AgentToRendererMessagePayload([
          CreateSurfaceMessage(
            version: version.jsonValue,
            surfaceId: 's1',
            catalogId: catalogId,
          ),
        ]),
      );
      return processor.model.getSurface('s1')!.availableCatalogs;
    }

    test('a v1.0 surface excludes unversioned catalogs', () {
      expect(availableFor(A2uiProtocolVersion.v1_0, catalogId: 'modern').keys, [
        'modern',
      ]);
    });

    test('a v0.9 surface includes unversioned catalogs', () {
      expect(availableFor(A2uiProtocolVersion.v0_9, catalogId: 'v09').keys, [
        'v09',
      ]);
    });
  });

  group('MessageProcessor.addCatalog', () {
    Catalog<ComponentApi, FunctionImplementation> catalogNamed(String id) =>
        Catalog<ComponentApi, FunctionImplementation>(
          id: id,
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: const [],
        );

    late MessageProcessor<ComponentApi> processor;

    setUp(() {
      processor = MessageProcessor<ComponentApi>(
        catalogs: [catalogNamed('cat1')],
      );
      addTearDown(processor.dispose);
    });

    void createSurface(String catalogId) => processor.processMessages(
      AgentToRendererMessagePayload([
        CreateSurfaceMessage(
          version: '1.0',
          surfaceId: 's1',
          catalogId: catalogId,
        ),
      ]),
    );

    test('resolves a later createSurface naming the added catalog', () {
      expect(() => createSurface('late'), throwsA(isA<A2uiCatalogError>()));

      processor.addCatalog(catalogNamed('late'));
      createSurface('late');

      expect(processor.model.getSurface('s1')!.defaultCatalog!.id, 'late');
    });

    test('rejects a catalog whose id the processor already holds', () {
      expect(
        () => processor.addCatalog(catalogNamed('cat1')),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test('lists the added catalog in the renderer capabilities', () {
      processor.addCatalog(catalogNamed('late'));

      final Map<String, Object?> json = processor
          .getRendererCapabilities(
            const CapabilitiesOptions(versions: [A2uiProtocolVersion.v1_0]),
          )
          .toJson();

      expect((json['1.0']! as Map<String, Object?>)['supportedCatalogIds'], [
        'cat1',
        'late',
      ]);
    });

    test('propagates a version-compatible catalog to active surfaces '
        'and skips incompatible ones', () {
      createSurface('cat1');
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;

      final lateV10 = Catalog<ComponentApi, FunctionImplementation>(
        id: 'late',
        protocolVersion: A2uiProtocolVersion.v1_0,
        components: const [],
      );
      final oldV09 = Catalog<ComponentApi, FunctionImplementation>(
        id: 'old_v09',
        protocolVersion: A2uiProtocolVersion.v0_9,
        components: const [],
      );

      processor.addCatalog(lateV10);
      processor.addCatalog(oldV09);

      expect(surface.availableCatalogs.containsKey('late'), isTrue);
      expect(surface.availableCatalogs.containsKey('old_v09'), isFalse);
    });
  });

  group('MessageProcessor', () {
    late TestCatalog catalog;
    late MessageProcessor processor;

    setUp(() {
      catalog = TestCatalog();
      processor = MessageProcessor(
        catalogs: [catalog],
        defaultVersion: A2uiProtocolVersion.v0_9,
      );
    });

    group('component graph checks', () {
      /// A processor for a surface that arrives across several payloads.
      ///
      /// The root and the reachable set answer for the surface one payload
      /// leaves behind, so an instalment of a render fails the strict default.
      /// These cases are about what a later batch is checked against, so they
      /// relax the checks that span payloads; see [ValidationConfig].
      MessageProcessor streaming() => MessageProcessor(
        catalogs: [catalog],
        defaultVersion: A2uiProtocolVersion.v0_9,
        validationConfig: ValidationConfig.relaxed,
      );

      List<Map<String, Object?>> update(
        List<Map<String, Object?>> components,
      ) => [
        {
          'version': 'v0.9',
          'createSurface': {'surfaceId': 's1', 'catalogId': catalog.id},
        },
        {
          'version': 'v0.9',
          'updateComponents': {'surfaceId': 's1', 'components': components},
        },
      ];

      test('accepts a reference to a component the surface already holds', () {
        final MessageProcessor processor = streaming();
        // The payload-scoped validator cannot make this call: it waves the
        //second batch through because it cannot see the first.
        processor.processMessages(
          AgentToRendererMessage.parseAll(
            update([
              {'id': 'a', 'component': 'Text', 'text': 'held'},
            ]),
            protocolVersion: A2uiProtocolVersion.v0_9,
          ),
        );

        expect(
          () => processor.processMessages(
            AgentToRendererMessagePayload([
              UpdateComponentsMessage(
                version: 'v0.9',
                surfaceId: 's1',
                components: [
                  {
                    'id': 'root',
                    'component': 'Column',
                    'children': ['a'],
                  },
                ],
              ),
            ]),
          ),
          returnsNormally,
        );
      });

      test('rejects a cycle closed through an existing component', () {
        final MessageProcessor processor = streaming();
        processor.processMessages(
          AgentToRendererMessage.parseAll(
            update([
              {
                'id': 'a',
                'component': 'Column',
                'children': ['b'],
              },
              {'id': 'b', 'component': 'Text', 'text': 'leaf'},
            ]),
            protocolVersion: A2uiProtocolVersion.v0_9,
          ),
        );

        // Retyping `b` as a Column pointing back at `a` closes the loop only
        // when the existing components are taken into account.
        expect(
          () => processor.processMessages(
            AgentToRendererMessagePayload([
              UpdateComponentsMessage(
                version: 'v0.9',
                surfaceId: 's1',
                components: [
                  {
                    'id': 'b',
                    'component': 'Column',
                    'children': ['a'],
                  },
                ],
              ),
            ]),
          ),
          throwsA(isA<A2uiIntegrityError>()),
        );
      });

      test('leaves the surface unchanged when the graph check fails', () {
        final MessageProcessor processor = streaming();
        processor.processMessages(
          AgentToRendererMessage.parseAll(
            update([
              {'id': 'a', 'component': 'Text', 'text': 'held'},
            ]),
            protocolVersion: A2uiProtocolVersion.v0_9,
          ),
        );

        // A duplicate id is settled by the batch alone, so it is rejected as
        // the batch arrives and nothing in it is applied.
        expect(
          () => processor.processMessages(
            AgentToRendererMessagePayload([
              UpdateComponentsMessage(
                version: 'v0.9',
                surfaceId: 's1',
                components: [
                  {'id': 'b', 'component': 'Text', 'text': 'new'},
                  {'id': 'b', 'component': 'Text', 'text': 'again'},
                ],
              ),
            ]),
          ),
          throwsA(isA<A2uiIntegrityError>()),
        );
        final SurfaceModel surface = processor.model.getSurface('s1')!;
        expect(surface.componentsModel.get('b'), isNull);
        expect(surface.componentsModel.get('a'), isNotNull);
      });
    });

    test('processMessages applies a payload built from raw JSON', () {
      // What a transport hands over: decoded JSON in the wrapper shape, not
      // messages that have been through the models yet. Parsing it is the
      // payload type's job, so a transport normalizes nothing itself.
      processor.processMessages(
        AgentToRendererMessagePayload.fromJson({
          'messages': [
            {
              'version': 'v0.9',
              'createSurface': {'surfaceId': 's1', 'catalogId': catalog.id},
            },
            {
              'version': 'v0.9',
              'updateDataModel': {
                'surfaceId': 's1',
                'path': '/greeting',
                'value': 'hello',
              },
            },
          ],
        }, protocolVersion: A2uiProtocolVersion.v0_9),
      );

      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;
      expect(surface.dataModel.get('/greeting'), 'hello');
    });

    test('processMessages applies a lone message', () {
      processor.processMessages(
        AgentToRendererMessagePayload.of(
          CreateSurfaceMessage(
            version: 'v0.9',
            surfaceId: 's1',
            catalogId: catalog.id,
          ),
        ),
      );

      expect(processor.model.getSurface('s1'), isNotNull);
    });

    test('processMessages applies a parsed payload', () {
      final AgentToRendererMessagePayload payload =
          AgentToRendererMessage.parseAll([
            {
              'version': 'v0.9',
              'createSurface': {'surfaceId': 's1', 'catalogId': catalog.id},
            },
          ], protocolVersion: A2uiProtocolVersion.v0_9);
      expect(payload.messages, hasLength(1));

      processor.processMessages(payload);

      expect(processor.model.getSurface('s1'), isNotNull);
    });

    test('getRendererCapabilities emits both inline catalog shapes', () {
      final Object? descBefore =
          CommonSchemas.dynamicString.value['description'];

      final Map<String, Object?> json = processor
          .getRendererCapabilities(
            const CapabilitiesOptions(
              versions: [A2uiProtocolVersion.v0_9, A2uiProtocolVersion.v1_0],
              includeInlineCatalogs: true,
            ),
          )
          .toJson();

      Map<String, Object?> firstInline(String version) =>
          ((json[version]! as Map)['inlineCatalogs'] as List).first
              as Map<String, Object?>;

      // Below v1.0: the v0.9 shape, with components wrapped in the
      // ComponentCommon envelope and no `$schema`. Button's schema is an
      // allOf of CommonSchemas.checkable and an object; the body carries the
      // properties the catalog document serializes for it, minus `id`.
      final Map<String, Object?> v09Inline = firstInline('v0.9');
      expect(v09Inline.containsKey(r'$schema'), isFalse);
      final button = (v09Inline['components']! as Map)['Button'] as Map;
      final buttonMembers = button['allOf'] as List;
      expect(buttonMembers.first, {
        r'$ref': r'common_types.json#/$defs/ComponentCommon',
      });
      final buttonBody = buttonMembers[1] as Map;
      final documentButton =
          (catalog.validationSchema['components']! as Map)['Button'] as Map;
      expect(buttonBody.keys, ['properties', 'required']);
      expect((buttonBody['properties'] as Map).keys, [
        'component',
        for (final Object? key in (documentButton['properties'] as Map).keys)
          if (key != 'id' && key != 'component') key,
      ]);
      expect((buttonBody['properties'] as Map)['component'], {
        'const': 'Button',
      });
      expect(buttonBody['required'], [
        'component',
        for (final Object? key in documentButton['required'] as List)
          if (key != 'id' && key != 'component') key,
      ]);

      // At v1.0: the catalog document.
      final Map<String, Object?> current = firstInline('1.0');
      expect(current[r'$schema'], Catalog.jsonSchemaDialect);
      expect(current['catalogId'], catalog.id);
      expect(
        ((current[r'$defs']! as Map)['anyComponent'] as Map)['oneOf'],
        contains(equals({r'$ref': '#/components/Button'})),
      );

      // The emitter must work on copies rather than on the shared
      // CommonSchemas statics or the memoized catalog document.
      expect(
        CommonSchemas.dynamicString.value['description'],
        equals(descBefore),
      );
    });

    group('getRendererDataModel', () {
      late MessageProcessor<ComponentApi> dataProcessor;
      final v09Catalog = Catalog<ComponentApi, FunctionImplementation>(
        id: 'cat-v09',
        protocolVersion: A2uiProtocolVersion.v0_9,
        components: [ComponentApi(name: 'Alpha', schema: Schema.object())],
      );
      final v10Catalog = Catalog<ComponentApi, FunctionImplementation>(
        id: 'cat-v10',
        protocolVersion: A2uiProtocolVersion.v1_0,
        components: [ComponentApi(name: 'Alpha', schema: Schema.object())],
      );

      void addSurface(String id, String? version, {bool send = true}) {
        final catalog = (version == '1.0' || version == '1.0')
            ? v10Catalog
            : v09Catalog;
        final surface = SurfaceModel<ComponentApi>(
          id,
          defaultCatalog: catalog,
          sendDataModel: send,
          protocolVersion: version,
        );
        surface.dataModel.set('/', {'id': id});
        dataProcessor.model.addSurface(surface);
      }

      setUp(() {
        dataProcessor = MessageProcessor<ComponentApi>(
          catalogs: [v09Catalog, v10Catalog],
          defaultVersion: A2uiProtocolVersion.v0_9,
        );
      });

      test('returns null when no surface sends its data model', () {
        addSurface('s1', 'v0.9', send: false);
        expect(dataProcessor.getRendererDataModel(), isNull);
      });

      test('derives the version from the surfaces', () {
        addSurface('s1', 'v0.9');
        addSurface('s2', 'v0.9', send: false);
        expect(dataProcessor.getRendererDataModel(), {
          'version': 'v0.9',
          'surfaces': {
            's1': {'id': 's1'},
          },
        });
      });

      test('defaults to v1.0 when no surface declares a version', () {
        addSurface('s1', null);
        expect(dataProcessor.getRendererDataModel(), {
          'version': '1.0',
          'surfaces': {
            's1': {'id': 's1'},
          },
        });
      });

      test('raises when surfaces carry different versions', () {
        addSurface('s1', 'v0.9');
        addSurface('s2', '1.0');
        expect(
          () => dataProcessor.getRendererDataModel(),
          throwsA(
            isA<A2uiValidationError>().having(
              (e) => e.message,
              'message',
              allOf(contains('1.0, v0.9'), contains('getRendererDataModel')),
            ),
          ),
        );
      });

      test('filters surfaces by the requested version', () {
        addSurface('s1', 'v0.9');
        addSurface('s2', '1.0');
        addSurface('s3', 'v0.9.1');
        addSurface('s4', null);

        expect(
          dataProcessor.getRendererDataModel(version: A2uiProtocolVersion.v1_0),
          {
            'version': '1.0',
            'surfaces': {
              's2': {'id': 's2'},
              's4': {'id': 's4'},
            },
          },
        );
        expect(
          dataProcessor.getRendererDataModel(version: A2uiProtocolVersion.v0_9),
          {
            'version': 'v0.9',
            'surfaces': {
              's1': {'id': 's1'},
              's3': {'id': 's3'},
              's4': {'id': 's4'},
            },
          },
        );
      });

      test('returns null when no surface matches the requested version', () {
        addSurface('s1', 'v0.9');
        expect(
          dataProcessor.getRendererDataModel(version: A2uiProtocolVersion.v1_0),
          isNull,
        );
      });
    });

    test('applies a fully valid batch of components', () {
      // `Text` takes no children, so `second` can only ever be unreachable.
      // The subject here is that both components land on the surface, so the
      // reachability check is relaxed rather than the batch reshaped.
      final MessageProcessor processor = MessageProcessor(
        catalogs: [catalog],
        defaultVersion: A2uiProtocolVersion.v0_9,
        validationConfig: const ValidationConfig(allowOrphanComponents: true),
      );
      processor.processMessages(
        AgentToRendererMessagePayload([
          CreateSurfaceMessage(
            version: 'v0.9',
            surfaceId: 's1',
            catalogId: catalog.id,
          ),
          UpdateComponentsMessage(
            version: 'v0.9',
            surfaceId: 's1',
            components: [
              {'id': 'root', 'component': 'Text', 'text': 'first'},
              {'id': 'second', 'component': 'Text', 'text': 'second'},
            ],
          ),
        ]),
      );

      final SurfaceModel<ComponentApi>? surface = processor.model.getSurface(
        's1',
      );
      expect(surface?.componentsModel.get('root'), isNotNull);
      expect(surface?.componentsModel.get('second'), isNotNull);
    });
  });

  group('MessageProcessor per-update integrity', () {
    late TestCatalog catalog;

    setUp(() => catalog = TestCatalog());

    MessageProcessor processorWith([
      ValidationConfig config = ValidationConfig.strict,
    ]) => MessageProcessor(
      catalogs: [catalog],
      defaultVersion: A2uiProtocolVersion.v0_9,
      validationConfig: config,
    );

    void send(MessageProcessor processor, List<AgentToRendererMessage> m) =>
        processor.processMessages(AgentToRendererMessagePayload(m));

    CreateSurfaceMessage create() => CreateSurfaceMessage(
      version: 'v0.9',
      surfaceId: 's1',
      catalogId: catalog.id,
    );

    UpdateComponentsMessage update(List<Map<String, Object?>> components) =>
        UpdateComponentsMessage(
          version: 'v0.9',
          surfaceId: 's1',
          components: components,
        );

    SurfaceComponentsModel componentsOf(MessageProcessor processor) =>
        processor.model.getSurface('s1')!.componentsModel;

    test('checks completeness on each update, not once per payload', () {
      final MessageProcessor processor = processorWith();
      send(processor, [create()]);

      expect(
        () => send(processor, [
          update([
            {
              'id': 'root',
              'component': 'Column',
              'children': ['missing'],
            },
          ]),
        ]),
        throwsA(isA<A2uiIntegrityError>()),
      );
      expect(componentsOf(processor).get('root'), isNull);
    });

    test('rejects an update that orphans a component', () {
      List<AgentToRendererMessage> initial() => [
        create(),
        update([
          {
            'id': 'root',
            'component': 'Column',
            'children': ['a'],
          },
          {'id': 'a', 'component': 'Text', 'text': 'x'},
        ]),
      ];
      final UpdateComponentsMessage orphaning = update([
        {'id': 'root', 'component': 'Column', 'children': <String>[]},
      ]);

      final MessageProcessor strict = processorWith();
      send(strict, initial());
      expect(
        () => send(strict, [orphaning]),
        throwsA(isA<A2uiIntegrityError>()),
      );

      final MessageProcessor lenient = processorWith(
        const ValidationConfig(allowOrphanComponents: true),
      );
      send(lenient, initial());
      expect(() => send(lenient, [orphaning]), returnsNormally);
    });

    test('validates a partial update against the existing type', () {
      final MessageProcessor processor = processorWith();
      send(processor, [
        create(),
        update([
          {'id': 'root', 'component': 'Text', 'text': 'x'},
        ]),
      ]);

      expect(
        () => send(processor, [
          update([
            {'id': 'root', 'text': 42},
          ]),
        ]),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(componentsOf(processor).get('root')!.properties, {'text': 'x'});

      send(processor, [
        update([
          {'id': 'root', 'text': 'y'},
        ]),
      ]);
      final ComponentModel root = componentsOf(processor).get('root')!;
      expect(root.type, 'Text');
      expect(root.properties, {'text': 'y'});
    });

    test('deleteSurface for an unknown surface is a no-op', () {
      final MessageProcessor<ComponentApi> processor = processorWith();
      send(processor, [
        DeleteSurfaceMessage(version: 'v0.9', surfaceId: 'nope'),
      ]);
      expect(processor.model.getSurface('nope'), isNull);
    });

    test('checks path syntax before looking up the surface', () {
      // The payload names a surface nobody created, and the malformed path is
      // what is reported.
      expect(
        () => send(processorWith(), [
          UpdateDataModelMessage(
            version: 'v0.9',
            surfaceId: 's1',
            path: '/a~2',
            value: 'x',
          ),
        ]),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains('Invalid path syntax'),
          ),
        ),
      );
    });

    test('an update to a missing surface is an integrity error', () {
      // The payload of conformance `test_v10_invalid_json_pointer_path_error`.
      // Its path is a valid relative path under v0.9's pattern, so the missing
      // surface is what is reported. `A2uiIntegrityError` is still in the
      // `ValidationError` category the case expects.
      expect(
        () => send(processorWith(), [
          UpdateDataModelMessage(
            version: 'v0.9',
            surfaceId: 's1',
            path: 'invalid path [0]',
            value: 'data',
          ),
        ]),
        throwsA(isA<A2uiIntegrityError>()),
      );
    });

    group('without a ValidationConfig', () {
      // The default. Passing no config is the opt-out from the graph checks;
      // what is settled by the batch alone is still checked.
      MessageProcessor unchecked() => MessageProcessor(
        catalogs: [catalog],
        defaultVersion: A2uiProtocolVersion.v0_9,
      );

      test('is the default', () {
        expect(unchecked().validationConfig, isNull);
      });

      test('accepts a parent whose child arrives in a later message', () {
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            update([
              {
                'id': 'root',
                'component': 'Column',
                'children': ['later'],
              },
            ]),
          ]),
          returnsNormally,
        );
        expect(
          () => send(processor, [
            update([
              {'id': 'later', 'component': 'Text', 'text': 'x'},
            ]),
          ]),
          returnsNormally,
        );
        expect(componentsOf(processor).size, 2);
      });

      test('accepts a parent re-sent with fewer children', () {
        final MessageProcessor processor = unchecked();
        send(processor, [
          create(),
          update([
            {
              'id': 'root',
              'component': 'Column',
              'children': ['a', 'b'],
            },
            {'id': 'a', 'component': 'Text', 'text': 'a'},
            {'id': 'b', 'component': 'Text', 'text': 'b'},
          ]),
        ]);
        expect(
          () => send(processor, [
            update([
              {
                'id': 'root',
                'component': 'Column',
                'children': ['a'],
              },
            ]),
          ]),
          returnsNormally,
        );
        expect(componentsOf(processor).get('root')!.properties['children'], [
          'a',
        ]);
        expect(componentsOf(processor).get('b'), isNotNull);
      });

      test('accepts a cycle', () {
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            update([
              {
                'id': 'root',
                'component': 'Column',
                'children': ['a'],
              },
              {
                'id': 'a',
                'component': 'Column',
                'children': ['root'],
              },
            ]),
          ]),
          returnsNormally,
        );
      });

      test('still rejects a duplicate id within a batch', () {
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            update([
              {'id': 'root', 'component': 'Text', 'text': 'x'},
              {'id': 'root', 'component': 'Text', 'text': 'y'},
            ]),
          ]),
          throwsA(isA<A2uiIntegrityError>()),
        );
        expect(componentsOf(processor).get('root'), isNull);
      });

      test('still checks a known type against its schema', () {
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            update([
              {'id': 'root', 'component': 'Text', 'text': 42},
            ]),
          ]),
          throwsA(isA<A2uiValidationError>()),
        );
      });

      test('accepts an undeclared type', () {
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            update([
              {'id': 'root', 'component': 'NoSuchType'},
            ]),
          ]),
          returnsNormally,
        );
      });

      test('accepts a malformed data-model path', () {
        // The path check belongs to the validation phase a config turns on;
        // see the strict case above.
        final MessageProcessor processor = unchecked();
        send(processor, [create()]);
        expect(
          () => send(processor, [
            UpdateDataModelMessage(
              version: 'v0.9',
              surfaceId: 's1',
              path: 'invalid path [0]',
              value: 'data',
            ),
          ]),
          returnsNormally,
        );
      });
    });

    group('ValidationConfig', () {
      test('allowUnknownElements accepts an undeclared type', () {
        final UpdateComponentsMessage unknown = update([
          {'id': 'root', 'component': 'NoSuchType'},
        ]);

        final MessageProcessor strict = processorWith();
        send(strict, [create()]);
        expect(
          () => send(strict, [unknown]),
          throwsA(isA<A2uiValidationError>()),
        );

        final MessageProcessor lenient = processorWith(
          const ValidationConfig(allowUnknownElements: true),
        );
        send(lenient, [create()]);
        expect(() => send(lenient, [unknown]), returnsNormally);
      });

      test('allowedMessages rejects an unlisted message', () {
        final MessageProcessor processor = processorWith(
          const ValidationConfig(allowedMessages: ['createSurface']),
        );
        send(processor, [create()]);
        expect(
          () => send(processor, [
            UpdateDataModelMessage(
              version: 'v0.9',
              surfaceId: 's1',
              path: '/a',
              value: 1,
            ),
          ]),
          throwsA(isA<A2uiValidationError>()),
        );
      });

      test('rootId names the component the surface is rooted at', () {
        const config = ValidationConfig(rootId: 'main');

        final MessageProcessor accepted = processorWith(config);
        send(accepted, [
          create(),
          update([
            {'id': 'main', 'component': 'Text', 'text': 'hi'},
          ]),
        ]);
        expect(accepted.model.getSurface('s1')!.rootId, 'main');

        final MessageProcessor rejected = processorWith(config);
        send(rejected, [create()]);
        expect(
          () => send(rejected, [
            update([
              {'id': 'root', 'component': 'Text', 'text': 'hi'},
            ]),
          ]),
          throwsA(isA<A2uiIntegrityError>()),
        );
      });
    });

    test('NodeResolver roots the tree at the surface rootId', () {
      final surface = SurfaceModel<ComponentApi>(
        's1',
        defaultCatalog: catalog,
        rootId: 'main',
      );
      final resolver = NodeResolver<ComponentApi>(surface);
      addTearDown(() {
        resolver.dispose();
        surface.dispose();
      });

      surface.componentsModel.addComponent(
        ComponentModel('root', 'Text', {'text': 'not the root'}),
      );
      expect(resolver.rootNode.value, isNull);

      surface.componentsModel.addComponent(
        ComponentModel('main', 'Text', {'text': 'hi'}),
      );
      expect(resolver.rootNode.value?.componentId, 'main');
    });
  });

  group('MessageProcessor component envelope', () {
    Catalog<ComponentApi, FunctionImplementation> alphaCatalog(
      String id, {
      A2uiProtocolVersion version = A2uiProtocolVersion.v1_0,
    }) => Catalog<ComponentApi, FunctionImplementation>(
      id: id,
      protocolVersion: version,
      components: [
        ComponentApi(
          name: 'Alpha',
          schema: Schema.object(
            properties: {'a': Schema.string()},
            required: ['a'],
          ),
        ),
      ],
    );

    late MessageProcessor<ComponentApi> processor;

    setUp(() {
      processor = MessageProcessor<ComponentApi>(
        catalogs: [alphaCatalog('cat1'), alphaCatalog('cat2')],
        defaultVersion: A2uiProtocolVersion.v1_0,
      );
      processor.processMessages(
        AgentToRendererMessagePayload([
          CreateSurfaceMessage(
            version: '1.0',
            surfaceId: 's1',
            catalogId: 'cat1',
          ),
        ]),
      );
    });

    void update(Map<String, Object?> component) => processor.processMessages(
      AgentToRendererMessagePayload([
        UpdateComponentsMessage(
          version: '1.0',
          surfaceId: 's1',
          components: [component],
        ),
      ]),
    );

    SurfaceComponentsModel components() =>
        processor.model.getSurface('s1')!.componentsModel;

    test('keeps v1.0 @catalogId/@metadata and legacy catalogId/metadata out of properties', () {
      update({
        'id': 'root',
        'component': 'Alpha',
        'a': 'x',
        '@catalogId': 'cat2',
        '@metadata': {
          'extensions': {'k': 'v'},
        },
      });

      final ComponentModel root = components().get('root')!;
      expect(root.properties, {'a': 'x'});
      expect(root.catalog, 'cat2');
      expect(root.metadata, {
        'extensions': {'k': 'v'},
      });
      expect(root.toJson(), {
        'id': 'root',
        'component': 'Alpha',
        '@catalogId': 'cat2',
        '@metadata': {
          'extensions': {'k': 'v'},
        },
        'a': 'x',
      });

      update({
        'id': 'root',
        'component': 'Alpha',
        'a': 'y',
        'catalogId': 'cat2',
        'metadata': {
          'extensions': {'k': 'v2'},
        },
      });
      expect(root.properties, {'a': 'y'});
      expect(root.catalog, 'cat2');
      expect(root.metadata, {
        'extensions': {'k': 'v2'},
      });
    });

    test('recreates a component whose catalogId changes on v1.0', () {
      update({'id': 'root', 'component': 'Alpha', 'a': 'x'});
      final events = <String>[];
      components().onDeleted.subscribe((id) => events.add('deleted:$id'));
      components().onCreated.subscribe((c) => events.add('created:${c.id}'));

      update({
        'id': 'root',
        'component': 'Alpha',
        'a': 'y',
        '@catalogId': 'cat2',
      });
      expect(events, ['deleted:root', 'created:root']);
      expect(components().get('root')!.catalog, 'cat2');
    });

    test('toJson output reads back when a v1.0 schema declares an optional '
        'catalogId and metadata that the payload omits', () {
      Catalog<ComponentApi, FunctionImplementation> tableCatalog(String id) =>
          Catalog<ComponentApi, FunctionImplementation>(
            id: id,
            protocolVersion: A2uiProtocolVersion.v1_0,
            components: [
              ComponentApi(
                name: 'Table',
                schema: Schema.object(
                  properties: {
                    'a': Schema.string(),
                    'catalogId': Schema.integer(),
                    'metadata': Schema.string(),
                  },
                  required: ['a'],
                ),
              ),
            ],
          );
      ComponentModel render(Map<String, Object?> component) {
        final tableProcessor = MessageProcessor<ComponentApi>(
          catalogs: [tableCatalog('main'), tableCatalog('other')],
          defaultVersion: A2uiProtocolVersion.v1_0,
        );
        tableProcessor.processMessages(
          AgentToRendererMessagePayload([
            CreateSurfaceMessage(
              version: '1.0',
              surfaceId: 's',
              catalogId: 'main',
            ),
            UpdateComponentsMessage(
              version: '1.0',
              surfaceId: 's',
              components: [component],
            ),
          ]),
        );
        return tableProcessor.model
            .getSurface('s')!
            .componentsModel
            .get('root')!;
      }

      final ComponentModel first = render({
        'id': 'root',
        'component': 'Table',
        'a': 'x',
        '@catalogId': 'other',
        '@metadata': {
          'extensions': {'k': 'v'},
        },
      });
      final Map<String, dynamic> json = first.toJson();
      expect(json, {
        'id': 'root',
        'component': 'Table',
        'a': 'x',
        '@catalogId': 'other',
        '@metadata': {
          'extensions': {'k': 'v'},
        },
      });

      // A bare `catalogId` or `metadata` here would be read as the declared
      // integer and string properties, and fail their schemas.
      final ComponentModel second = render(json);
      expect(second.properties, {'a': 'x'});
      expect(second.catalog, 'other');
      expect(second.metadata, {
        'extensions': {'k': 'v'},
      });
    });

    test('rejects a null @catalogId or legacy bare catalogId on v1.0', () {
      expect(
        () => update({
          'id': 'root',
          'component': 'Alpha',
          'a': 'x',
          'catalogId': null,
        }),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains("non-string 'catalogId'"),
          ),
        ),
      );
      expect(
        () => update({
          'id': 'root',
          'component': 'Alpha',
          'a': 'x',
          '@catalogId': null,
        }),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains("invalid '@catalogId'"),
          ),
        ),
      );
      expect(components().get('root'), isNull);
    });

    test('routes a legacy bare catalogId by the default catalog schema and '
        'drops it from properties', () {
      final routing = MessageProcessor<ComponentApi>(
        catalogs: [
          alphaCatalog('main'),
          Catalog<ComponentApi, FunctionImplementation>(
            id: 'other',
            protocolVersion: A2uiProtocolVersion.v1_0,
            components: [
              ComponentApi(
                name: 'Alpha',
                schema: Schema.object(
                  properties: {
                    'a': Schema.string(),
                    'catalogId': Schema.string(),
                  },
                  required: ['a'],
                ),
              ),
            ],
          ),
        ],
        defaultVersion: A2uiProtocolVersion.v1_0,
      );
      routing.processMessages(
        AgentToRendererMessagePayload([
          CreateSurfaceMessage(
            version: '1.0',
            surfaceId: 's',
            catalogId: 'main',
          ),
          UpdateComponentsMessage(
            version: '1.0',
            surfaceId: 's',
            components: [
              {
                'id': 'root',
                'component': 'Alpha',
                'a': 'x',
                'catalogId': 'other',
              },
            ],
          ),
        ]),
      );
      final ComponentModel root = routing.model
          .getSurface('s')!
          .componentsModel
          .get('root')!;
      expect(root.catalog, 'other');
      expect(root.properties, {'a': 'x'});
    });

    test('treats bare metadata and catalogId as custom properties on v0.9', () {
      final v09Processor = MessageProcessor<ComponentApi>(
        catalogs: [
          Catalog<ComponentApi, FunctionImplementation>(
            id: 'v09-table',
            protocolVersion: A2uiProtocolVersion.v0_9,
            components: [
              ComponentApi(
                name: 'GcbpTable',
                schema: Schema.object(
                  properties: {
                    'a': Schema.string(),
                    'catalogId': Schema.string(),
                    'metadata': Schema.object(
                      properties: {'pageNumber': Schema.number()},
                    ),
                  },
                ),
              ),
            ],
          ),
        ],
        defaultVersion: A2uiProtocolVersion.v0_9,
      );
      v09Processor.processMessages([
        {
          'version': 'v0.9',
          'createSurface': {'surfaceId': 's09', 'catalogId': 'v09-table'},
        },
        {
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 's09',
            'components': [
              {
                'id': 'root',
                'component': 'GcbpTable',
                'a': 'initial',
                'catalogId': 'custom-source',
                'metadata': {'pageNumber': 1},
              },
            ],
          },
        },
      ]);

      final ComponentModel root = v09Processor.model
          .getSurface('s09')!
          .componentsModel
          .get('root')!;
      expect(root.catalog, isNull);
      expect(root.metadata, isNull);
      expect(root.properties, {
        'a': 'initial',
        'catalogId': 'custom-source',
        'metadata': {'pageNumber': 1},
      });

      // Partial update on v0.9 keeps custom metadata/catalogId in properties.
      v09Processor.processMessages([
        {
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 's09',
            'components': [
              {
                'id': 'root',
                'a': 'updated',
                'catalogId': 'custom-source-2',
                'metadata': {'pageNumber': 2},
              },
            ],
          },
        },
      ]);
      expect(root.catalog, isNull);
      expect(root.metadata, isNull);
      expect(root.properties, {
        'a': 'updated',
        'catalogId': 'custom-source-2',
        'metadata': {'pageNumber': 2},
      });
    });
  });

  group('MessageProcessor envelope error paths', () {
    final Catalog<ComponentApi, FunctionImplementation> catalog =
        BasicCatalog.v1_0();
    late MessageProcessor<ComponentApi> processor;
    late Map<String, Object?> body;

    setUp(() {
      processor = MessageProcessor<ComponentApi>(catalogs: [catalog]);
      body = {'surfaceId': 's', 'catalogId': catalog.id};
      addTearDown(processor.dispose);
    });

    test('reports an unknown envelope key at the key', () {
      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        {'version': '1.0', 'createSurface': body, 'extra': 1},
      ]);

      expect(errors, hasLength(1));
      expect(errors.single.error.code, 'VALIDATION_FAILED');
      expect(errors.single.error.path, '/extra');
    });

    test('reports a misspelled message type at the key', () {
      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        {'version': '1.0', 'createSurfac': body},
      ]);

      expect(errors, hasLength(1));
      expect(errors.single.error.code, 'VALIDATION_FAILED');
      expect(errors.single.error.path, '/createSurfac');
    });

    test('escapes an unknown key as a JSON Pointer segment', () {
      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        {'version': '1.0', 'createSurface': body, 'a/b~c': 1},
      ]);

      expect(errors.single.error.path, '/a~1b~0c');
    });

    test('does not infer version from an unknown key containing version', () {
      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        {'version': '1.0', 'createSurface': body, 'versionExtra': 1},
      ]);

      expect(errors.single.error.path, '/versionExtra');
    });

    test('keeps dot paths and the message index in error details', () {
      expect(
        () => processor.processMessages([
          {'version': '1.0', 'createSurface': body},
          {'version': '1.0', 'createSurface': body, 'extra': 1},
        ]),
        throwsA(
          isA<A2uiValidationError>()
              .having((e) => e.path, 'path', '/extra')
              .having(
                (e) => e.errors.single.path,
                'detail path',
                'messages.1.extra',
              )
              .having(
                (e) => e.errors.single.code,
                'detail code',
                'invalid_value',
              )
              .having((e) => e.errors.single.surfaceId, 'surfaceId', 's'),
        ),
      );
    });

    test('preserves body-relative paths and existing component details', () {
      processor.processMessages([
        {'version': '1.0', 'createSurface': body},
      ]);
      final Map<String, Object?> update = {
        'version': '1.0',
        'updateComponents': {
          'surfaceId': 's',
          'components': [
            {'component': 'Text', 'text': 'Missing id'},
          ],
        },
      };

      expect(
        () => processor.processMessages([update]),
        throwsA(
          isA<A2uiValidationError>()
              .having((e) => e.path, 'path', '/components/0/id')
              .having((e) => e.errors, 'details', [
                const A2uiErrorDetail(
                  path: '/id',
                  code: 'invalid_value',
                  message: "Component missing an 'id'.",
                  surfaceId: 's',
                ),
              ]),
        ),
      );

      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        update,
      ]);
      expect(errors, hasLength(1));
      expect(errors.single.error.code, 'VALIDATION_FAILED');
      expect(errors.single.error.path, '/components/0/id');
    });

    test('keeps an unsupported version error at version', () {
      final List<ErrorMessage> errors = processor.processMessagesWithErrors([
        {'version': 'v7', 'createSurface': body},
      ]);

      expect(errors, hasLength(1));
      expect(errors.single.error.code, 'VALIDATION_FAILED');
      expect(errors.single.error.path, '/version');
    });

    test('accepts a valid envelope without errors', () {
      expect(
        processor.processMessagesWithErrors([
          {'version': '1.0', 'createSurface': body},
        ]),
        isEmpty,
      );
      expect(processor.model.getSurface('s'), isNotNull);
    });
  });

  group('MessageProcessor version routing', () {
    /// A v1.0 catalog whose components take any properties.
    Catalog<ComponentApi, FunctionImplementation> v10Catalog([
      String id = 'v10',
    ]) => Catalog<ComponentApi, FunctionImplementation>(
      id: id,
      protocolVersion: A2uiProtocolVersion.v1_0,
      components: [
        ComponentApi(name: 'Text', schema: Schema.fromMap({})),
        ComponentApi(
          name: 'Column',
          schema: Schema.fromMap({
            'type': 'object',
            'properties': {
              'children': {
                'type': 'array',
                'items': {r'$ref': r'common_types.json#/$defs/ComponentId'},
              },
            },
          }),
        ),
      ],
    );

    final String minimalId = TestCatalog().id;

    test('holds v0.9 and v1.0 surfaces side by side', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog(), v10Catalog()],
      );
      processor.processMessages([
        {
          'version': 'v0.9',
          'createSurface': {'surfaceId': 'old', 'catalogId': minimalId},
        },
        {
          'version': '1.0',
          'createSurface': {'surfaceId': 'new', 'catalogId': 'v10'},
        },
      ]);

      final SurfaceModel<ComponentApi> old = processor.model.getSurface('old')!;
      final SurfaceModel<ComponentApi> fresh = processor.model.getSurface(
        'new',
      )!;
      expect(old.protocolVersion, 'v0.9');
      expect(fresh.protocolVersion, '1.0');
      bool atLeastV10(SurfaceModel<ComponentApi> s) => DataContext(
        s.dataModel,
        (_, _, _) => null,
        '/',
        protocolVersion: A2uiProtocolVersion.tryParseSemVer(s.protocolVersion!),
      ).atLeastV10;
      expect(atLeastV10(old), isFalse);
      expect(atLeastV10(fresh), isTrue);
    });

    test('accepts a lone raw envelope, a raw list and the wrapper', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      );
      processor.processMessages({
        'version': 'v0.9',
        'createSurface': {'surfaceId': 'a', 'catalogId': minimalId},
      });
      processor.processMessages([
        {
          'version': 'v0.9',
          'createSurface': {'surfaceId': 'b', 'catalogId': minimalId},
        },
      ]);
      processor.processMessages({
        'messages': [
          {
            'version': 'v0.9.1',
            'createSurface': {'surfaceId': 'c', 'catalogId': minimalId},
          },
        ],
      });
      processor.processMessages([
        DeleteSurfaceMessage(version: 'v0.9', surfaceId: 'a'),
        {
          'version': 'v0.9',
          'deleteSurface': {'surfaceId': 'b'},
        },
      ]);
      processor.processMessages(null);

      expect(processor.model.allSurfaces.map((s) => s.id), ['c']);
      expect(processor.model.getSurface('c')!.protocolVersion, 'v0.9.1');
    });

    test('rejects a malformed payload before applying any of it', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      );
      expect(
        () => processor.processMessages([
          {
            'version': 'v0.9',
            'createSurface': {'surfaceId': 'a', 'catalogId': minimalId},
          },
          {
            'version': 'v0.9',
            'callRendererFunction': {'functionCallId': 'f'},
          },
        ]),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(processor.model.getSurface('a'), isNull);
      expect(
        () => processor.processMessages('not a payload'),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(
        () => processor.processMessages([42]),
        throwsA(isA<A2uiValidationError>()),
      );
    });

    test('processMessagesAsync applies the payload', () async {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      );
      await processor.processMessagesAsync({
        'version': 'v0.9',
        'createSurface': {'surfaceId': 'a', 'catalogId': minimalId},
      });
      expect(processor.model.getSurface('a'), isNotNull);
    });

    test('an inline createSurface carries its metadata and writes the data '
        'model, then components', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog()],
        validationConfig: ValidationConfig.strict,
      );
      final events = <String>[];
      final rootValues = <Object?>[];
      processor.model.onSurfaceCreated.subscribe((surface) {
        events.add(
          'created: data=${surface.dataModel.get('/')} '
          'components=${surface.componentsModel.all.length} '
          'metadata=${surface.metadata}',
        );
        final ReadonlySignal<Object?> root = surface.dataModel.watch<Object?>(
          '/',
        );
        var initial = true;
        root.subscribe((value) {
          // The subscription reports the current value once on attach.
          if (initial) {
            initial = false;
            return;
          }
          rootValues.add(
            Map<String, Object?>.of(value! as Map<String, Object?>),
          );
          events.add('data: components=${surface.componentsModel.all.length}');
        });
        surface.componentsModel.onCreated.subscribe(
          (c) => events.add('component ${c.id}'),
        );
      });

      processor.processMessages({
        'version': '1.0',
        'createSurface': {
          'surfaceId': 's1',
          'catalogId': 'v10',
          'components': [
            {
              'id': 'root',
              'component': 'Column',
              'children': ['t'],
            },
            {'id': 't', 'component': 'Text', 'text': 'Hi'},
          ],
          'dataModel': {
            'user': {'name': 'Ada'},
            'count': 2,
          },
          'metadata': {
            'extensions': {'trace': true},
          },
        },
      });

      expect(events, [
        'created: data={} components=0 metadata={extensions: {trace: true}}',
        'data: components=0',
        'data: components=0',
        'component root',
        'component t',
      ]);
      expect(rootValues, [
        {
          'user': {'name': 'Ada'},
        },
        {
          'user': {'name': 'Ada'},
          'count': 2,
        },
      ]);
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;
      expect(surface.defaultCatalog!.id, 'v10');
      expect(surface.metadata, {
        'extensions': {'trace': true},
      });
    });

    test('an inline createSurface whose components fail creates nothing', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog()],
        validationConfig: ValidationConfig.strict,
      );
      expect(
        () => processor.processMessages({
          'version': '1.0',
          'createSurface': {
            'surfaceId': 's1',
            'catalogId': 'v10',
            'components': [
              {'id': 'other', 'component': 'Text'},
            ],
          },
        }),
        throwsA(isA<A2uiIntegrityError>()),
      );
      expect(processor.model.getSurface('s1'), isNull);
    });

    test('a v1.0 createSurface without catalogId has no default catalog', () {
      // No fallback to the processor's catalogs, even when it supports
      // exactly one: an item on such a surface must name its catalog.
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog()],
      );
      processor.processMessages({
        'version': '1.0',
        'createSurface': {'surfaceId': 's1'},
      });
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;
      expect(surface.defaultCatalog, isNull);
      expect(surface.availableCatalogs.keys, ['v10']);

      Map<String, Object?> update(Map<String, Object?> component) => {
        'version': '1.0',
        'updateComponents': {
          'surfaceId': 's1',
          'components': [component],
        },
      };
      expect(
        () => processor.processMessages(
          update({'id': 'root', 'component': 'Text'}),
        ),
        throwsA(isA<A2uiCatalogError>()),
      );
      expect(
        () => processor.processMessages(
          update({'id': 'root', 'component': 'Text', 'catalogId': 'v10'}),
        ),
        returnsNormally,
      );
      expect(surface.componentsModel.all.map((c) => c.id), ['root']);
    });

    test('BasicCatalog.v1_0 backs a v1.0 surface', () {
      final Catalog<ComponentApi, FunctionImplementation> basic =
          BasicCatalog.v1_0();
      expect(basic.protocolVersion, A2uiProtocolVersion.v1_0);
      final processor = MessageProcessor<ComponentApi>(catalogs: [basic]);
      processor.processMessages({
        'version': '1.0',
        'createSurface': {'surfaceId': 's1', 'catalogId': basic.id},
      });
      expect(processor.model.getSurface('s1')!.defaultCatalog, same(basic));
    });

    test('an unversioned catalog is pre-v1.0', () {
      final unversioned = Catalog<ComponentApi, FunctionImplementation>(
        id: 'plain',
        components: const [],
      );
      final processor = MessageProcessor<ComponentApi>(catalogs: [unversioned]);
      // Accepted below v1.0.
      for (final version in ['v0.9', 'v0.9.1']) {
        processor.processMessages({
          'version': version,
          'createSurface': {'surfaceId': 's_$version', 'catalogId': 'plain'},
        });
        expect(
          processor.model.getSurface('s_$version')!.defaultCatalog,
          same(unversioned),
          reason: version,
        );
      }
      // Rejected from v1.0 on.
      expect(
        () => processor.processMessages({
          'version': '1.0',
          'createSurface': {'surfaceId': 's_v1', 'catalogId': 'plain'},
        }),
        throwsA(
          isA<A2uiCatalogError>().having(
            (e) => e.message,
            'message',
            allOf(
              contains('declares no protocolVersion'),
              contains('incompatible'),
            ),
          ),
        ),
      );
      expect(processor.model.getSurface('s_v1'), isNull);
    });

    test('rejects a catalog with an incompatible version', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog(), v10Catalog()],
      );
      expect(
        () => processor.processMessages({
          'version': '1.0',
          'createSurface': {'surfaceId': 's1', 'catalogId': minimalId},
        }),
        throwsA(
          isA<A2uiCatalogError>().having(
            (e) => e.message,
            'message',
            contains('incompatible'),
          ),
        ),
      );
      expect(
        () => processor.processMessages({
          'version': 'v0.9',
          'createSurface': {'surfaceId': 's2', 'catalogId': 'v10'},
        }),
        throwsA(isA<A2uiCatalogError>()),
      );
      expect(processor.model.allSurfaces, isEmpty);
    });

    group('v1.0 createSurface theme', () {
      Map<String, Object?> withTheme(String surfaceId) => {
        'version': '1.0',
        'createSurface': {
          'surfaceId': surfaceId,
          'catalogId': 'v10',
          'theme': {'primaryColor': '#FF00AA'},
        },
      };

      test('is rejected under strict validation', () {
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [v10Catalog()],
          validationConfig: ValidationConfig.strict,
        );
        addTearDown(processor.dispose);
        expect(
          () => processor.processMessages(withTheme('s')),
          throwsA(isA<A2uiValidationError>()),
        );
        expect(processor.model.getSurface('s'), isNull);
      });

      test('is dropped under relaxed validation and without a config', () {
        for (final ValidationConfig? config in [
          ValidationConfig.relaxed,
          null,
        ]) {
          final processor = MessageProcessor<ComponentApi>(
            catalogs: [v10Catalog()],
            validationConfig: config,
          );
          addTearDown(processor.dispose);
          processor.processMessages(withTheme('s'));
          expect(
            processor.model.getSurface('s')!.theme,
            isEmpty,
            reason: '$config',
          );
        }
      });

      test('is dropped under a per-call relaxed config', () {
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [v10Catalog()],
          validationConfig: ValidationConfig.strict,
        );
        addTearDown(processor.dispose);
        processor.processMessages(
          withTheme('s'),
          validationConfig: ValidationConfig.relaxed,
        );
        expect(processor.model.getSurface('s')!.theme, isEmpty);
      });
    });
  });

  group('MessageProcessor per-call validation config', () {
    final String catalogId = TestCatalog().id;
    final create = CreateSurfaceMessage(
      version: 'v0.9',
      surfaceId: 's',
      catalogId: catalogId,
    );
    final danglingChild = UpdateComponentsMessage(
      version: 'v0.9',
      surfaceId: 's',
      components: [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['later'],
        },
      ],
    );
    final unknownComponent = UpdateComponentsMessage(
      version: 'v0.9',
      surfaceId: 's',
      components: [
        {'id': 'root', 'component': 'Unknown'},
      ],
    );

    test("replaces the processor's own config for the call", () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
        validationConfig: ValidationConfig.strict,
      )..processMessages([create]);
      expect(
        () => processor.processMessages([danglingChild]),
        throwsA(isA<A2uiValidationError>()),
      );

      processor.processMessages(
        [danglingChild],
        validationConfig: const ValidationConfig(
          allowDanglingReferences: true,
          allowMissingRoot: true,
          allowOrphanComponents: true,
        ),
      );

      expect(
        processor.model.getSurface('s')!.componentsModel.get('root')!.type,
        'Column',
      );
    });

    test('validates for a processor that has no config of its own', () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      )..processMessages([create]);

      expect(
        () => processor.processMessages([
          unknownComponent,
        ], validationConfig: const ValidationConfig()),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(processor.model.getSurface('s')!.componentsModel.size, 0);
    });

    test("restores the processor's own config after the call", () {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      )..processMessages([create]);
      expect(
        () => processor.processMessages([
          unknownComponent,
        ], validationConfig: const ValidationConfig()),
        throwsA(isA<A2uiValidationError>()),
      );

      processor.processMessages([unknownComponent]);

      expect(
        processor.model.getSurface('s')!.componentsModel.get('root')!.type,
        'Unknown',
      );
    });

    test('applies to each message of an asynchronous call', () async {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      )..processMessages([create]);

      await expectLater(
        processor.processMessagesAsync([
          unknownComponent,
        ], validationConfig: const ValidationConfig()),
        throwsA(isA<A2uiValidationError>()),
      );
    });

    test('rejects updateDataModel path without leading slash under '
        'per-call config', () async {
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [TestCatalog()],
      )..processMessages([create]);
      final relativePathUpdate = UpdateDataModelMessage(
        version: 'v0.9',
        surfaceId: 's',
        path: 'user/name',
        value: 'Ada',
      );

      expect(
        () => processor.processMessages([
          relativePathUpdate,
        ], validationConfig: ValidationConfig.strict),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains("Invalid path syntax: 'user/name'"),
          ),
        ),
      );
      await expectLater(
        processor.processMessagesAsync([
          relativePathUpdate,
        ], validationConfig: ValidationConfig.strict),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(
        processor.model.getSurface('s')!.dataModel.get('/user/name'),
        isNull,
      );

      // Next call without per-call config restores permissive behavior.
      processor.processMessages([relativePathUpdate]);
      expect(
        processor.model.getSurface('s')!.dataModel.get('/user/name'),
        'Ada',
      );
    });

    test('pre-checks callRendererFunction under per-call config', () async {
      final v1Catalog = Catalog<ComponentApi, FunctionImplementation>(
        id: 'https://example.com/v1_catalog.json',
        protocolVersion: A2uiProtocolVersion.v1_0,
        components: const [],
      );
      final sent = <RendererToAgentMessage>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v1Catalog],
        outboundListener: sent.add,
      );
      final callOnMissingSurface = CallRendererFunctionMessage(
        version: '1.0',
        functionCallId: 'call-1',
        surfaceId: 'missing',
        callFunction: {'@call': 'ping', 'catalogId': v1Catalog.id},
      );

      expect(
        () => processor.processMessages([
          callOnMissingSurface,
        ], validationConfig: ValidationConfig.strict),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains("names surface 'missing', which does not exist"),
          ),
        ),
      );
      await expectLater(
        processor.processMessagesAsync([
          callOnMissingSurface,
        ], validationConfig: ValidationConfig.strict),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(sent.whereType<RendererFunctionResponseMessage>(), isEmpty);

      // Next call without per-call config restores permissive RPC handling.
      await processor.processMessagesAsync([callOnMissingSurface]);
      expect(sent.whereType<RendererFunctionResponseMessage>(), hasLength(1));
    });

    test(
      'uses per-call targetVersion for fallback error wire version',
      () async {
        const perCallV091 = ValidationConfig(
          targetVersion: A2uiProtocolVersion.v0_9_1,
        );
        final sent = <RendererToAgentMessage>[];
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [TestCatalog()],
          outboundListener: sent.add,
        );

        // Top-level shape error exercises _unwrapItems inside _withConfig.
        expect(
          () => processor.processMessages(42, validationConfig: perCallV091),
          throwsA(isA<A2uiValidationError>()),
        );
        await expectLater(
          processor.processMessagesAsync(42, validationConfig: perCallV091),
          throwsA(isA<A2uiValidationError>()),
        );
        final List<ErrorMessage> withErrors = processor
            .processMessagesWithErrors(42, validationConfig: perCallV091);

        // Versionless invalid envelope exercises _route inside _withConfig.
        final List<ErrorMessage> envelopeErrors = processor
            .processMessagesWithErrors({
              'updateComponents': <String, Object?>{},
            }, validationConfig: perCallV091);

        final List<ErrorMessage> emitted = sent
            .whereType<ErrorMessage>()
            .toList();
        expect(emitted, hasLength(4));
        for (final error in emitted) {
          expect(error.version, 'v0.9.1');
        }
        expect(withErrors.single.version, 'v0.9.1');
        expect(envelopeErrors.single.version, 'v0.9.1');
      },
    );

    test(
      'does not leak processor targetVersion when per-call config omits it',
      () {
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [TestCatalog()],
          validationConfig: const ValidationConfig(
            targetVersion: A2uiProtocolVersion.v0_9_1,
          ),
        );

        final List<ErrorMessage> perCallErrors = processor
            .processMessagesWithErrors(
              42,
              validationConfig: ValidationConfig.strict,
            );
        expect(perCallErrors.single.version, 'v0.9');

        final List<ErrorMessage> restoredErrors = processor
            .processMessagesWithErrors(42);
        expect(restoredErrors.single.version, 'v0.9.1');
      },
    );
  });

  group('MessageProcessor.catalogs', () {
    test('holds the catalogs the processor was created with, unmodifiable', () {
      final catalog = TestCatalog();
      final processor = MessageProcessor<ComponentApi>(catalogs: [catalog]);

      expect(processor.catalogs, [catalog]);
      expect(() => processor.catalogs.add(catalog), throwsUnsupportedError);
    });
  });

  group('createSurface inline dataModel per-key writes', () {
    test('notifies root subscriber once per key, escapes RFC 6901 keys, '
        'and emits no missing-binding warning', () async {
      final Catalog<ComponentApi, FunctionImplementation> catalog =
          Catalog.fromJson({
            'catalogId': 'https://a2ui.org/test-inline-data',
            'protocolVersion': '1.0',
            'components': {
              'Counter': {
                'type': 'object',
                'properties': {
                  'count': {r'$ref': r'common_types.json#/$defs/DynamicNumber'},
                },
                'required': ['count'],
              },
            },
          }).withFunctions(const []);
      final processor = MessageProcessor<ComponentApi>(catalogs: [catalog]);

      var rootNotifications = 0;
      final warnings = <A2uiWarning>[];
      final errors = <A2uiRendererError>[];
      NodeResolver<ComponentApi>? resolver;

      processor.model.onSurfaceCreated.subscribe((surface) {
        surface.dataModel.subscribe<Object?>('/', (_) {
          rootNotifications++;
        });
        surface.onWarning.subscribe(warnings.add);
        surface.onError.subscribe(errors.add);
        resolver = NodeResolver<ComponentApi>(surface, catalog: catalog);
      });

      processor.processMessages([
        {
          'version': '1.0',
          'createSurface': {
            'surfaceId': 's1',
            'catalogId': catalog.id,
            'dataModel': {
              'a': 1,
              'x/y~z': {'c': 2},
            },
            'components': [
              {
                'id': 'root',
                'component': 'Counter',
                'count': {'@path': '/x~1y~0z/c'},
              },
            ],
          },
        },
      ]);

      await Future<void>.delayed(Duration.zero);

      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;
      expect(rootNotifications, 2);
      expect(surface.dataModel.get('/x~1y~0z/c'), 2);
      expect(warnings, isEmpty);
      expect(errors, isEmpty);
      final countBinding =
          resolver?.rootNode.value?.props.value['count']
              as ResolvedBinding<Object?>?;
      expect(countBinding?.value, 2);
      resolver?.dispose();
    });
  });

  group('MessageProcessor unifiedOutbound', () {
    final Catalog<ComponentApi, FunctionImplementation> v09Catalog =
        TestCatalog();
    final Catalog<ComponentApi, FunctionImplementation> v10Catalog =
        BasicCatalog.v1_0();

    test(
      'defaults to false and does not forward actions to outboundListener',
      () async {
        final outbound = <RendererToAgentMessage>[];
        final actions = <A2uiRendererAction>[];
        final processor = MessageProcessor<ComponentApi>(
          catalogs: [v09Catalog, v10Catalog],
          onAction: actions.add,
          outboundListener: outbound.add,
        );
        addTearDown(processor.dispose);
        expect(processor.unifiedOutbound, isFalse);

        processor.processMessages({
          'version': '1.0',
          'createSurface': {'surfaceId': 's1', 'catalogId': v10Catalog.id},
        });
        final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
          's1',
        )!;
        await surface.dispatchAction({
          'event': {
            'name': 'submit',
            'context': {'k': 'v'},
          },
        }, 'btn-1');

        expect(actions, hasLength(1));
        expect(actions.single.name, 'submit');
        expect(outbound, isEmpty);

        // Processing ErrorMessages still reach outboundListener as before.
        processor.processMessagesWithErrors('not a valid payload');
        expect(outbound, [isA<ErrorMessage>()]);
      },
    );

    test(
      'throws ArgumentError when unifiedOutbound is true without listener',
      () {
        expect(
          () => MessageProcessor<ComponentApi>(
            catalogs: [v09Catalog],
            unifiedOutbound: true,
          ),
          throwsA(
            isA<ArgumentError>().having(
              (e) => e.name,
              'name',
              'unifiedOutbound',
            ),
          ),
        );
      },
    );

    test('forwards one ActionMessage per action on 1.0, v0.9, and v0.9.1 '
        'surfaces while onAction still fires', () async {
      final outbound = <RendererToAgentMessage>[];
      final onActionCalls = <A2uiRendererAction>[];
      final modelActionCalls = <A2uiRendererAction>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v09Catalog, v10Catalog],
        onAction: onActionCalls.add,
        outboundListener: outbound.add,
        unifiedOutbound: true,
      );
      addTearDown(processor.dispose);
      processor.model.onAction.subscribe(modelActionCalls.add);

      processor.processMessages([
        {
          'version': '1.0',
          'createSurface': {'surfaceId': 's-10', 'catalogId': v10Catalog.id},
        },
        {
          'version': 'v0.9',
          'createSurface': {'surfaceId': 's-09', 'catalogId': v09Catalog.id},
        },
        {
          'version': 'v0.9.1',
          'createSurface': {'surfaceId': 's-091', 'catalogId': v09Catalog.id},
        },
      ]);

      await processor.model
          .getSurface('s-10')!
          .dispatchAction(
            {
              'event': {
                'name': 'submit',
                'context': {'count': 1},
                'userMessage': 'Submitted form',
              },
            },
            'btn-10',
            metadata: {
              'extensions': {'traceId': 't-1'},
            },
            sourceCatalogId: 'cat-v10-other',
          );
      await processor.model.getSurface('s-09')!.dispatchAction({
        'event': {'name': 'cancel', 'context': <String, Object?>{}},
      }, 'btn-09');
      await processor.model
          .getSurface('s-091')!
          .dispatchAction(
            {
              'event': {
                'name': 'retry',
                'context': {'attempt': 2},
              },
            },
            'btn-091',
            sourceCatalogId: 'cat-v09-other',
          );

      expect(onActionCalls, hasLength(3));
      expect(modelActionCalls, hasLength(3));
      expect(outbound, hasLength(3));

      final first = outbound[0] as ActionMessage;
      expect(first.version, '1.0');
      expect(first.action, same(onActionCalls[0]));
      expect(first.toJson(), {
        'version': '1.0',
        'action': {
          'name': 'submit',
          'surfaceId': 's-10',
          'sourceComponentId': 'btn-10',
          'timestamp': first.action.timestamp.toUtc().toIso8601String(),
          'context': {'count': 1},
          'userMessage': 'Submitted form',
          'catalogId': 'cat-v10-other',
          'metadata': {
            'extensions': {'traceId': 't-1'},
          },
        },
      });

      final second = outbound[1] as ActionMessage;
      expect(second.version, 'v0.9');
      expect(second.action, same(onActionCalls[1]));
      expect(second.toJson(), {
        'version': 'v0.9',
        'action': {
          'name': 'cancel',
          'surfaceId': 's-09',
          'sourceComponentId': 'btn-09',
          'timestamp': second.action.timestamp.toUtc().toIso8601String(),
          'context': <String, Object?>{},
        },
      });

      final third = outbound[2] as ActionMessage;
      expect(third.version, 'v0.9.1');
      expect(third.action, same(onActionCalls[2]));
      expect(third.toJson(), {
        'version': 'v0.9.1',
        'action': {
          'name': 'retry',
          'surfaceId': 's-091',
          'sourceComponentId': 'btn-091',
          'timestamp': third.action.timestamp.toUtc().toIso8601String(),
          'context': {'attempt': 2},
          'catalogId': 'cat-v09-other',
        },
      });
    });

    test('falls back to 1.0 when all catalogs are 1.0+ and v0.9 otherwise when '
        'surface has no version or is no longer in model', () async {
      final v10Outbound = <RendererToAgentMessage>[];
      final v10Processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog],
        outboundListener: v10Outbound.add,
        unifiedOutbound: true,
      );
      addTearDown(v10Processor.dispose);

      final unversionedV10 = SurfaceModel<ComponentApi>('unversioned-v10');
      v10Processor.model.addSurface(unversionedV10);
      await unversionedV10.dispatchAction({
        'name': 'ping',
        'context': <String, Object?>{},
      }, 'c1');
      expect((v10Outbound.single as ActionMessage).version, '1.0');

      final v09Outbound = <RendererToAgentMessage>[];
      late final MessageProcessor<ComponentApi> mixedProcessor;
      mixedProcessor = MessageProcessor<ComponentApi>(
        catalogs: [v09Catalog, v10Catalog],
        onAction: (action) {
          if (action.surfaceId == 'deleted-on-action') {
            mixedProcessor.model.deleteSurface(action.surfaceId);
          }
        },
        outboundListener: v09Outbound.add,
        unifiedOutbound: true,
      );
      addTearDown(mixedProcessor.dispose);

      final unversionedMixed = SurfaceModel<ComponentApi>('unversioned-mixed');
      mixedProcessor.model.addSurface(unversionedMixed);
      await unversionedMixed.dispatchAction({
        'name': 'ping',
        'context': <String, Object?>{},
      }, 'c1');
      expect((v09Outbound.single as ActionMessage).version, 'v0.9');

      // _forwardAction is subscribed before onAction, so when onAction removes
      // the surface, _forwardAction still resolves the surface protocolVersion.
      mixedProcessor.processMessages({
        'version': '1.0',
        'createSurface': {
          'surfaceId': 'deleted-on-action',
          'catalogId': v10Catalog.id,
        },
      });
      final SurfaceModel<ComponentApi> transient = mixedProcessor.model
          .getSurface('deleted-on-action')!;
      await transient.dispatchAction({
        'name': 'close',
        'context': <String, Object?>{},
      }, 'c2');
      expect(mixedProcessor.model.getSurface('deleted-on-action'), isNull);
      expect(v09Outbound, hasLength(2));
      expect((v09Outbound.last as ActionMessage).version, '1.0');
    });

    test('swallows synchronous throws and rejected futures from '
        'outboundListener without breaking onAction subscribers', () async {
      var mode = 'throw';
      var listenerCalls = 0;
      final onActionCalls = <A2uiRendererAction>[];
      final laterSubscriberCalls = <A2uiRendererAction>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog],
        onAction: onActionCalls.add,
        outboundListener: (_) {
          listenerCalls++;
          if (mode == 'throw') {
            throw StateError('sync listener failure');
          }
          if (mode == 'reject_object') {
            return Future<Object?>.error(StateError('non-void future failure'));
          }
          return Future<void>.error(StateError('async listener failure'));
        },
        unifiedOutbound: true,
      );
      addTearDown(processor.dispose);
      processor.model.onAction.subscribe(laterSubscriberCalls.add);

      processor.processMessages({
        'version': '1.0',
        'createSurface': {'surfaceId': 's1', 'catalogId': v10Catalog.id},
      });
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;

      await surface.dispatchAction({
        'name': 'first',
        'context': <String, Object?>{},
      }, 'btn');
      mode = 'reject';
      await surface.dispatchAction({
        'name': 'second',
        'context': <String, Object?>{},
      }, 'btn');
      mode = 'reject_object';
      await surface.dispatchAction({
        'name': 'third',
        'context': <String, Object?>{},
      }, 'btn');
      await Future<void>.delayed(Duration.zero);

      expect(listenerCalls, 3);
      expect(onActionCalls.map((a) => a.name), ['first', 'second', 'third']);
      expect(laterSubscriberCalls.map((a) => a.name), [
        'first',
        'second',
        'third',
      ]);
    });

    test('normalizes semver surface protocolVersion formats '
        'with tryParseSemVer', () async {
      final outbound = <RendererToAgentMessage>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v09Catalog, v10Catalog],
        outboundListener: outbound.add,
        unifiedOutbound: true,
      );
      addTearDown(processor.dispose);

      final semverSurface = SurfaceModel<ComponentApi>(
        's-semver',
        protocolVersion: '0.9.1',
      );
      processor.model.addSurface(semverSurface);
      await semverSurface.dispatchAction({
        'name': 'ping',
        'context': <String, Object?>{},
      }, 'btn');

      expect((outbound.single as ActionMessage).version, 'v0.9.1');
    });

    test('forwards no ActionMessage or ErrorMessage after dispose', () async {
      final outbound = <RendererToAgentMessage>[];
      final processor = MessageProcessor<ComponentApi>(
        catalogs: [v10Catalog],
        outboundListener: outbound.add,
        unifiedOutbound: true,
      );
      processor.processMessages({
        'version': '1.0',
        'createSurface': {'surfaceId': 's1', 'catalogId': v10Catalog.id},
      });
      final SurfaceModel<ComponentApi> surface = processor.model.getSurface(
        's1',
      )!;

      processor.dispose();
      await surface.dispatchAction({
        'name': 'after-dispose',
        'context': <String, Object?>{},
      }, 'btn');
      processor.processMessagesWithErrors({
        'version': '1.0',
        'updateComponents': {
          'surfaceId': 'missing-after-dispose',
          'components': <Object?>[],
        },
      });

      expect(outbound, isEmpty);
    });
  });
}
