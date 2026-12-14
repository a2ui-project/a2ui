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

import 'dart:io';

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_core/src/validation/common_types.g.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:test/test.dart';

import 'conformance/conformance_harness.dart';

void main() {
  group('published common_types.json', () {
    test('is identical to the specification', () {
      final String specification = File(
        resolveConformancePath('../specification/v0_9/json/common_types.json'),
      ).readAsStringSync();

      expect(
        commonTypesV0_9Json,
        specification,
        reason:
            'lib/src/validation/common_types.g.dart has drifted from the '
            'specification. Run `dart run tool/generate_protocol_schemas.dart`.',
      );
    });

    test('v0.9.1 publishes the same document as v0.9', () {
      final String specification = File(
        resolveConformancePath(
          '../specification/v0_9_1/json/common_types.json',
        ),
      ).readAsStringSync();

      expect(
        commonTypesV0_9Json,
        specification,
        reason:
            'specification/v0_9_1/json/common_types.json no longer matches '
            'v0.9. Embed it in tool/generate_protocol_schemas.dart and return '
            'it from PayloadValidator.commonTypesFor.',
      );
    });

    test('embeds the v1.0 document verbatim', () {
      final String specification = File(
        resolveConformancePath('../specification/v1_0/json/common_types.json'),
      ).readAsStringSync();

      expect(
        commonTypesV1_0Json,
        specification,
        reason:
            'lib/src/validation/common_types.g.dart has drifted from the '
            'specification. Run `dart run tool/generate_protocol_schemas.dart`.',
      );
    });

    test('picks the document by catalog protocol version', () {
      for (final A2uiProtocolVersion version in [
        A2uiProtocolVersion.v0_9,
        A2uiProtocolVersion.v0_9_1,
      ]) {
        expect(
          PayloadValidator.commonTypesFor(version)[r'$id'],
          'https://a2ui.org/specification/v0_9/common_types.json',
          reason: version.jsonValue,
        );
      }
      expect(
        PayloadValidator.commonTypesFor(A2uiProtocolVersion.v1_0)[r'$id'],
        'https://a2ui.org/specification/v1_0/common_types.json',
      );
    });

    test('a catalog declaring no version resolves against v0.9', () {
      final catalog = Catalog<ComponentApi, FunctionApi>(
        id: 'unversioned',
        components: const [],
      );
      expect(
        catalog.commonTypesSchema[r'$id'],
        'https://a2ui.org/specification/v0_9/common_types.json',
      );
    });

    test('parses to the v0.9 document', () {
      final Map<String, Object?> document = PayloadValidator.commonTypesFor(
        A2uiProtocolVersion.v0_9,
      );

      expect(
        document[r'$id'],
        'https://a2ui.org/specification/v0_9/common_types.json',
      );
      expect(document[r'$defs'], contains('ChildList'));
      expect(document[r'$defs'], contains('DynamicString'));
    });

    test('parses to the v1.0 document for v1.0', () {
      final Map<String, Object?> document = PayloadValidator.commonTypesFor(
        A2uiProtocolVersion.v1_0,
      );

      expect(
        document[r'$id'],
        'https://a2ui.org/specification/v1_0/common_types.json',
      );
      expect(document[r'$defs'], contains('Child'));
    });

    test('hands out a fresh document each call', () {
      final Map<String, Object?> first = PayloadValidator.commonTypesFor(
        A2uiProtocolVersion.v0_9,
      );
      first.remove(r'$defs');

      expect(
        PayloadValidator.commonTypesFor(A2uiProtocolVersion.v0_9),
        contains(r'$defs'),
      );
    });

    test('is what a catalog resolves against by default', () {
      final Catalog<ComponentApi, FunctionImplementation> catalog =
          BasicCatalog.v0_9();
      expect(
        catalog.commonTypesSchema,
        PayloadValidator.commonTypesFor(A2uiProtocolVersion.v0_9),
      );
      final processor = MessageProcessor<ComponentApi>(catalogs: [catalog]);
      expect(processor.validatorFor(catalog).catalog, same(catalog));
    });
  });

  group('CommonSchemas', () {
    test('carries the v0.9 definitions', () {
      for (final Schema schema in [
        CommonSchemas.dynamicNumber,
        CommonSchemas.dynamicStringList,
        CommonSchemas.dynamicValue,
        CommonSchemas.accessibilityAttributes,
        CommonSchemas.checkRule,
        CommonSchemas.componentCommon,
      ]) {
        expect(schema.value, isNotEmpty);
      }
      expect(CommonSchemas.dynamicNumber.validateSync(3), isEmpty);
      expect(CommonSchemas.dynamicNumber.validateSync({'path': '/n'}), isEmpty);
      expect(
        CommonSchemas.componentCommon.validateSync(<String, Object?>{}),
        isNotEmpty,
      );
    });

    test('carries the v1.0 definitions keyed on @path and @call', () {
      expect(
        CommonSchemasV1.dataBinding.validateSync({'@path': '/a'}),
        isEmpty,
      );
      expect(
        CommonSchemasV1.dataBinding.validateSync({'path': '/a'}),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.functionCall.validateSync({'@call': 'f'}),
        isEmpty,
      );
      expect(
        CommonSchemasV1.functionCall.validateSync({'call': 'f'}),
        isNotEmpty,
      );
      for (final Schema schema in [
        CommonSchemasV1.dynamicString,
        CommonSchemasV1.dynamicNumber,
        CommonSchemasV1.dynamicBoolean,
        CommonSchemasV1.dynamicStringList,
        CommonSchemasV1.accessibilityAttributes,
        CommonSchemasV1.checkRule,
        CommonSchemasV1.componentId,
        CommonSchemasV1.childList,
        CommonSchemasV1.action,
        CommonSchemasV1.componentCommon,
      ]) {
        expect(schema.value, isNotEmpty);
      }
    });

    test('v1.0 ComponentId, ChildList, and Action validate v1.0 shapes', () {
      expect(CommonSchemasV1.componentId.validateSync('btn_1'), isEmpty);
      expect(CommonSchemasV1.componentId.validateSync(42), isNotEmpty);

      expect(CommonSchemasV1.childList.validateSync(['a', 'b']), isEmpty);
      expect(CommonSchemasV1.childList.validateSync(<String>[]), isEmpty);
      expect(
        CommonSchemasV1.childList.validateSync({
          'componentId': 'item_card',
          'path': '/items',
        }),
        isEmpty,
      );
      expect(CommonSchemasV1.childList.validateSync([1]), isNotEmpty);
      expect(CommonSchemasV1.childList.validateSync('a'), isNotEmpty);
      expect(
        CommonSchemasV1.childList.validateSync({'componentId': 'item_card'}),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.childList.validateSync({
          'componentId': 'item_card',
          'path': '/items',
          'extra': true,
        }),
        isNotEmpty,
      );

      expect(
        CommonSchemasV1.action.validateSync({
          'event': {'name': 'submit'},
        }),
        isEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'event': {
            'name': 'rate',
            'userMessage': {'@path': '/label'},
            'context': {
              'stars': {'@path': '/stars'},
              'tag': 'review',
              'computed': {'@call': 'formatString'},
            },
          },
        }),
        isEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'functionCall': {
            '@call': 'openUrl',
            'args': {'url': 'https://example.com'},
            'catalogId': BasicCatalog.v1_0Id,
          },
        }),
        isEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'functionCall': {'call': 'openUrl'},
        }),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'event': {'name': 'submit', 'unknown': true},
        }),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'event': {
            'name': 'submit',
            'context': {
              'bad': {'@if': true},
            },
          },
        }),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync({
          'event': {'name': 'submit'},
          'functionCall': {'@call': 'openUrl'},
        }),
        isNotEmpty,
      );
      expect(
        CommonSchemasV1.action.validateSync(<String, Object?>{}),
        isNotEmpty,
      );
    });

    test(
      'v1.0 custom catalog serializes and resolves CommonSchemasV1 refs',
      () {
        final catalog = Catalog<ComponentApi, FunctionImplementation>(
          id: 'https://example.com/custom/v1/catalog.json',
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: [
            ComponentApi(
              name: 'CustomCard',
              schema: Schema.object(
                properties: {
                  'header': CommonSchemasV1.componentId,
                  'items': CommonSchemasV1.childList,
                  'onSelect': CommonSchemasV1.action,
                },
                required: ['onSelect'],
              ),
            ),
            ComponentApi(
              name: 'Leaf',
              schema: Schema.object(
                properties: {'text': CommonSchemasV1.dynamicString},
              ),
            ),
          ],
          functions: [BasicCatalog.v1_0().functions['openUrl']!],
        );

        final Map<String, Object?> doc = catalog.toJson();
        final components = doc['components']! as Map<String, Object?>;
        final card = components['CustomCard']! as Map<String, Object?>;
        final props = card['properties']! as Map<String, Object?>;

        expect(
          (props['header']! as Map<String, Object?>)[r'$ref'],
          r'common_types.json#/$defs/ComponentId',
        );
        expect(
          (props['items']! as Map<String, Object?>)[r'$ref'],
          r'common_types.json#/$defs/ChildList',
        );
        expect(
          (props['onSelect']! as Map<String, Object?>)[r'$ref'],
          r'common_types.json#/$defs/Action',
        );

        final RefFields refs = catalog.refMap.fieldsFor('CustomCard');
        expect(refs['header'], isA<SingleRef>());
        expect(
          refs['items'],
          isA<ListRef>().having((r) => r.inferred, 'inferred', isFalse),
        );

        final processor = MessageProcessor<ComponentApi>(
          catalogs: [catalog],
          defaultVersion: A2uiProtocolVersion.v1_0,
        );
        addTearDown(processor.dispose);
        processor.processMessages([
          {
            'version': '1.0',
            'createSurface': {
              'surfaceId': 's1',
              'catalogId': catalog.id,
              'components': [
                {
                  'id': 'root',
                  'component': 'CustomCard',
                  'header': 'hdr',
                  'items': ['child_1'],
                  'onSelect': {
                    'event': {'name': 'picked', 'userMessage': 'Picked'},
                  },
                },
                {'id': 'hdr', 'component': 'Leaf', 'text': 'Header'},
                {'id': 'child_1', 'component': 'Leaf', 'text': 'Item 1'},
              ],
            },
          },
        ]);
        expect(processor.model.getSurface('s1'), isNotNull);

        processor.processMessages([
          {
            'version': '1.0',
            'createSurface': {
              'surfaceId': 's2',
              'catalogId': catalog.id,
              'components': [
                {
                  'id': 'root',
                  'component': 'CustomCard',
                  'onSelect': {
                    'functionCall': {
                      '@call': 'openUrl',
                      'args': {'url': 'https://example.com'},
                    },
                  },
                },
              ],
            },
          },
        ]);
        expect(processor.model.getSurface('s2'), isNotNull);

        expect(
          () => processor.processMessages([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 's3',
                'catalogId': catalog.id,
                'components': [
                  {
                    'id': 'root',
                    'component': 'CustomCard',
                    'onSelect': {
                      'functionCall': {
                        'call': 'openUrl',
                        'args': {'url': 'https://example.com'},
                      },
                    },
                  },
                ],
              },
            },
          ]),
          throwsA(isA<A2uiValidationError>()),
        );

        expect(
          () => processor.processMessages([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 's4',
                'catalogId': catalog.id,
                'components': [
                  {
                    'id': 'root',
                    'component': 'CustomCard',
                    'header': 'bad-id',
                    'onSelect': {
                      'event': {'name': 'picked'},
                    },
                  },
                ],
              },
            },
          ]),
          throwsA(
            isA<A2uiValidationError>().having(
              (e) => e.message,
              'message',
              contains('UAX #31'),
            ),
          ),
        );

        expect(
          () => processor.processMessages([
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 's5',
                'catalogId': catalog.id,
                'components': [
                  {
                    'id': 'root',
                    'component': 'CustomCard',
                    'items': ['bad-id'],
                    'onSelect': {
                      'event': {'name': 'picked'},
                    },
                  },
                ],
              },
            },
          ]),
          throwsA(
            isA<A2uiValidationError>().having(
              (e) => e.message,
              'message',
              contains('UAX #31'),
            ),
          ),
        );
      },
    );

    test('v1.0 DynamicValue rejects unknown single-@ keys', () {
      final Schema schema = CommonSchemasV1.dynamicValue;

      expect(schema.value.toString(), contains('propertyNames'));
      expect(schema.value.toString(), contains(r'^@([^@]|$)'));
      expect(schema.validateSync({'@if': true}), isNotEmpty);
      expect(schema.validateSync({'@': 'x'}), isNotEmpty);
      expect(schema.validateSync({'@@path': '/x'}), isEmpty);
      expect(schema.validateSync({'path': 'a', 'call': 'b'}), isEmpty);
      expect(schema.validateSync({'@path': '/a'}), isEmpty);
      expect(schema.validateSync({'@call': 'f'}), isEmpty);
      expect(schema.validateSync('text'), isEmpty);
    });

    test('every builder names its common type in commonTypesRef', () {
      final named = <String, Schema>{
        'DynamicNumber': CommonSchemas.dynamicNumber,
        'DynamicStringList': CommonSchemas.dynamicStringList,
        'DynamicValue': CommonSchemas.dynamicValue,
        'AccessibilityAttributes': CommonSchemas.accessibilityAttributes,
        'CheckRule': CommonSchemas.checkRule,
        'ComponentCommon': CommonSchemas.componentCommon,
        'DataBinding': CommonSchemasV1.dataBinding,
        'FunctionCall': CommonSchemasV1.functionCall,
        'DynamicString': CommonSchemasV1.dynamicString,
        'DynamicBoolean': CommonSchemasV1.dynamicBoolean,
        'ComponentId': CommonSchemasV1.componentId,
        'ChildList': CommonSchemasV1.childList,
        'Action': CommonSchemasV1.action,
      };
      for (final MapEntry<String, Schema> entry in named.entries) {
        expect(
          entry.value.value['commonTypesRef'],
          'common_types.json#/\$defs/${entry.key}',
          reason: entry.key,
        );
        expect(
          entry.value.value['description'],
          isNot(startsWith('REF:')),
          reason: entry.key,
        );
      }
      for (final Schema schema in [
        CommonSchemasV1.dynamicNumber,
        CommonSchemasV1.dynamicStringList,
        CommonSchemasV1.dynamicValue,
        CommonSchemasV1.accessibilityAttributes,
        CommonSchemasV1.checkRule,
        CommonSchemasV1.componentCommon,
      ]) {
        expect(schema.value['commonTypesRef'], startsWith('common_types.json'));
        expect(schema.value['description'], isNot(startsWith('REF:')));
      }
      expect(
        CommonSchemasV1.dataBinding.value['description'],
        'A JSON Pointer path to a value in the data model.',
      );
    });
  });

  group('CommonSchemas.functionCall', () {
    test('returnType enum matches the v0.9 specification document', () {
      final Map<String, Object?> document = PayloadValidator.commonTypesFor(
        A2uiProtocolVersion.v0_9,
      );
      final specEnum =
          (((document[r'$defs']! as Map)['FunctionCall'] as Map)['properties']
                  as Map)['returnType']
              as Map;
      final dartEnum =
          (CommonSchemas.functionCall.value['properties']! as Map)['returnType']
              as Map;

      expect(
        dartEnum['enum'],
        specEnum['enum'],
        reason:
            'CommonSchemas is the v0.9 wire shape; its returnType enum '
            'must stay identical to the v0.9 common_types.json document.',
      );
    });

    test('A2uiReturnType.validationResult round-trips at the API level', () {
      expect(
        A2uiReturnType.fromJson('validationResult'),
        A2uiReturnType.validationResult,
      );
      expect(A2uiReturnType.validationResult.jsonValue, 'validationResult');
    });

    test('the v1.0 wire FunctionCall carries no returnType', () {
      final Map<String, Object?> properties =
          (CommonSchemasV1.functionCall.value['properties']! as Map)
              .cast<String, Object?>();
      expect(properties, isNot(contains('returnType')));
      expect(properties.keys, containsAll(['@call', 'args']));
    });
  });
}
