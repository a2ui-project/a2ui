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
import 'package:a2ui_core/a2ui_core.dart' show A2uiReturnType;
import 'package:test/test.dart';

void main() {
  group('CodegenCatalog.fromJson & CatalogAnalyzer', () {
    test('parses components and functions from catalog schema', () {
      final json = <String, Object?>{
        'catalogId': 'test_catalog',
        'protocolVersion': 'v0.9.1',
        'components': {
          'Heading': {
            'description': 'A simple heading',
            'properties': {
              'text': {'type': 'string'},
              'level': {'type': 'integer', 'default': 1},
            },
            'required': ['text'],
          },
          'ComplexCard': {
            'allOf': [
              {
                'description': 'Card description from allOf',
                'properties': {
                  'child': {'type': 'string'},
                },
                'required': ['child'],
              },
              {
                'properties': {
                  'elevation': {'type': 'number'},
                },
              },
            ],
          },
        },
        'functions': {
          'openUrl': {
            'description': 'Opens a URL',
            'returnType': 'boolean',
            'properties': {
              'call': {'const': 'openUrl'},
              'args': {
                'type': 'object',
                'properties': {
                  'url': {'type': 'string'},
                  'target': {'type': 'string'},
                },
                'required': ['url'],
              },
            },
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);

      expect(catalog.id, equals('test_catalog'));
      expect(catalog.version, equals('v0.9.1'));
      expect(catalog.components.keys, containsAll(['Heading', 'ComplexCard']));

      final CatalogComponentDefinition heading = catalog.components['Heading']!;
      expect(heading.name, equals('Heading'));
      expect(heading.description, equals('A simple heading'));
      expect(heading.properties.keys, containsAll(['text', 'level']));
      expect(heading.requiredProperties, contains('text'));

      final CatalogComponentDefinition card =
          catalog.components['ComplexCard']!;
      expect(card.name, equals('ComplexCard'));
      expect(card.description, equals('Card description from allOf'));
      expect(card.properties.keys, containsAll(['child', 'elevation']));
      expect(card.requiredProperties, contains('child'));

      expect(catalog.functions.keys, contains('openUrl'));
      final CatalogFunctionDefinition fn = catalog.functions['openUrl']!;
      expect(fn.name, equals('openUrl'));
      expect(fn.description, equals('Opens a URL'));
      expect(fn.returnType, equals(A2uiReturnType.boolean));
      expect(fn.parameters.keys, containsAll(['url', 'target']));
      expect(fn.requiredParameters, contains('url'));
    });

    test('resolves local JSON pointer with ~01 and ~1 RFC 6901 escapes', () {
      final json = <String, Object?>{
        'catalogId': 'pointer_catalog',
        'components': {
          'Custom': {
            'allOf': [
              {r'$ref': r'#/$defs/special~01key~1slash'},
            ],
          },
        },
        r'$defs': {
          'special~1key/slash': {
            'description': 'Resolved definition',
            'properties': {
              'foo': {'type': 'string'},
            },
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);
      final CatalogComponentDefinition custom = catalog.components['Custom']!;
      expect(custom.description, equals('Resolved definition'));
      expect(custom.properties.keys, contains('foo'));
    });

    test('handles schema with nullable type list', () {
      final json = <String, Object?>{
        'catalogId': 'nullable_catalog',
        'components': {
          'NullableBox': {
            'properties': {
              'label': {
                'type': ['string', 'null'],
              },
            },
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final AnalysedComponentApi box = analysed.components['NullableBox']!;
      final PropertyDescriptor labelProp = box.properties['label']!;
      expect(labelProp.type, isA<PrimitiveType>());
      expect(
        (labelProp.type as PrimitiveType).primitive,
        equals(PrimitiveKind.string),
      );
    });

    test('falls back to default v0.9.1 when protocolVersion is omitted', () {
      final json = <String, Object?>{
        'catalogId': 'fallback_catalog',
        'components': {},
      };
      final catalog = CodegenCatalog.fromJson(json);
      expect(catalog.version, equals('v0.9.1'));
    });

    test(
      'resolves binding-only union without base types to DynamicType(any)',
      () {
        final json = <String, Object?>{
          'catalogId': 'binding_only_catalog',
          'components': {
            'RuleBox': {
              'properties': {
                'condition': {
                  'oneOf': [
                    {r'$ref': r'#/$defs/DataBinding'},
                    {r'$ref': r'#/$defs/FunctionCall'},
                  ],
                },
              },
            },
          },
        };

        final catalog = CodegenCatalog.fromJson(json);
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          catalog,
        );
        final AnalysedComponentApi box = analysed.components['RuleBox']!;
        final PropertyDescriptor conditionProp = box.properties['condition']!;
        expect(conditionProp.type, isA<DynamicType>());
        final dynType = conditionProp.type as DynamicType;
        expect(dynType.inner, isA<PrimitiveType>());
        expect(
          (dynType.inner as PrimitiveType).primitive,
          equals(PrimitiveKind.any),
        );
      },
    );

    test('skips @-prefixed component envelope mixins while preserving custom '
        'metadata, catalogId, accessibility, and checks properties', () {
      final json = <String, Object?>{
        'catalogId': 'envelope_props_catalog',
        'protocolVersion': '1.0',
        'components': {
          'CustomBox': {
            'properties': {
              'component': {'const': 'CustomBox'},
              '@catalogId': {'type': 'string'},
              '@metadata': {'type': 'object'},
              '@accessibility': {
                'type': 'object',
                'properties': {
                  'label': {'type': 'string'},
                },
              },
              '@checks': {
                'type': 'array',
                'items': {'type': 'object'},
              },
              'metadata': {'type': 'string'},
              'catalogId': {'type': 'string'},
              'accessibility': {'type': 'string'},
              'checks': {'type': 'integer'},
            },
            'required': ['component', 'metadata'],
          },
          'ScalarChecksOnly': {
            'properties': {
              'component': {'const': 'ScalarChecksOnly'},
              'checks': {'type': 'integer'},
            },
            'required': ['component'],
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final AnalysedComponentApi box = analysed.components['CustomBox']!;
      expect(box.isCheckable, isTrue);
      expect(
        box.properties.keys,
        unorderedEquals([
          '@checks',
          'metadata',
          'catalogId',
          'accessibility',
          'checks',
        ]),
      );
      final AnalysedComponentApi scalarChecks =
          analysed.components['ScalarChecksOnly']!;
      expect(scalarChecks.isCheckable, isFalse);
      expect(scalarChecks.properties.keys, equals(['checks']));
    });

    test('deduplicates identical nested object shapes and disambiguates collisions', () {
      Map<String, Object?> richObjectSchema({
        String? extraKey,
        int? minVal,
        int? maxItemsVal,
        bool requiredLabel = true,
        bool nullableLabel = false,
        String labelType = 'string',
        List<String> kindValues = const ['a', 'b'],
        String titleRef = r'common_types.json#/$defs/DynamicString',
        String nestedKey = 'flag',
        String tagItemType = 'string',
        String mixedSecondType = 'integer',
      }) => <String, Object?>{
        'type': 'object',
        'properties': {
          'label': {
            'type': nullableLabel ? [labelType, 'null'] : labelType,
          },
          'count': {'type': 'integer', 'minimum': minVal ?? 1, 'maximum': 10},
          'kind': {'type': 'string', 'enum': kindValues},
          'child': {r'$ref': r'common_types.json#/$defs/Child'},
          'children': {r'$ref': r'common_types.json#/$defs/ChildList'},
          'title': {r'$ref': titleRef},
          'nested': {
            'type': 'object',
            'properties': {
              nestedKey: {'type': 'boolean'},
            },
          },
          'tags': {
            'type': 'array',
            'items': {'type': tagItemType},
            'minItems': 1,
            'maxItems': maxItemsVal ?? 5,
          },
          'attrs': {'type': 'object'},
          'mixed': {
            'oneOf': [
              {'type': 'string'},
              {'type': mixedSecondType},
            ],
          },
          ?extraKey: {'type': 'boolean'},
        },
        'required': [if (requiredLabel) 'label'],
      };

      final json = <String, Object?>{
        'catalogId': 'dedup_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Widget': {
            'properties': {
              'item': {
                'oneOf': [
                  richObjectSchema(),
                  richObjectSchema(),
                  richObjectSchema(extraKey: 'extra'),
                  richObjectSchema(requiredLabel: false),
                  richObjectSchema(nullableLabel: true),
                  richObjectSchema(minVal: 2),
                  richObjectSchema(maxItemsVal: 8),
                  richObjectSchema(labelType: 'integer'),
                  richObjectSchema(kindValues: const ['a', 'c']),
                  richObjectSchema(
                    titleRef: r'common_types.json#/$defs/DynamicNumber',
                  ),
                  richObjectSchema(nestedKey: 'enabled'),
                  richObjectSchema(tagItemType: 'integer'),
                  richObjectSchema(mixedSecondType: 'boolean'),
                ],
              },
            },
          },
        },
      };

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
        CodegenCatalog.fromJson(json),
      );
      final PropertyDescriptor itemProp =
          analysed.components['Widget']!.properties['item']!;
      final union = itemProp.type as UnionType;
      final List<String> modelNames = union.options
          .cast<ObjectModelType>()
          .map((ObjectModelType m) => m.name)
          .toList();

      // First two branches share identical shape and deduplicate to WidgetItem.
      expect(modelNames[0], equals('WidgetItem'));
      expect(modelNames[1], equals('WidgetItem'));
      // Third branch disambiguates using first property name; later ones use numeric suffixes.
      expect(modelNames[2], equals('WidgetItemLabel'));
      expect(modelNames[3], equals('WidgetItem3'));
      // Every distinguishing variant produces its own distinct model.
      expect(modelNames.toSet().length, equals(12));
      expect(analysed.objectModels.keys, containsAll(modelNames.toSet()));
    });

    test('disambiguates colliding enum names with different values', () {
      final json = <String, Object?>{
        'catalogId': 'enum_collision_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Row': {
            'properties': {
              'justify': {
                'type': 'string',
                'enum': ['start', 'end'],
              },
            },
          },
          'Column': {
            'properties': {
              'justify': {
                'type': 'string',
                'enum': ['start', 'center', 'end'],
              },
            },
          },
        },
      };

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
        CodegenCatalog.fromJson(json),
      );
      final rowEnum =
          analysed.components['Row']!.properties['justify']!.type as EnumType;
      final colEnum =
          analysed.components['Column']!.properties['justify']!.type
              as EnumType;
      expect(rowEnum.name, equals('FlexJustify'));
      expect(colEnum.name, equals('FlexJustify2'));
      expect(analysed.enums.keys, containsAll(['FlexJustify', 'FlexJustify2']));
    });

    test('resolves standalone DataBinding, FunctionCall, REF descriptions, '
        'and v1.0 Child arrays', () {
      final json = <String, Object?>{
        'catalogId': 'types_edge_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Panel': {
            'properties': {
              'directBinding': {
                'description':
                    r'REF:common_types.json#/$defs/DataBinding|Bound path',
              },
              'bindingUnion': {
                'oneOf': [
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                ],
              },
              'callUnion': {
                'oneOf': [
                  {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                ],
              },
              'basePlusCall': {
                'oneOf': [
                  {'type': 'string'},
                  {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                ],
              },
              'childArray': {
                'type': 'array',
                'items': {r'$ref': r'common_types.json#/$defs/Child'},
              },
            },
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);
      expect(
        catalog.components['Panel']!.rawSchema,
        containsPair('properties', contains('directBinding')),
      );

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final Map<String, PropertyDescriptor> props =
          analysed.components['Panel']!.properties;

      expect(props['directBinding']!.type, isA<DataBindingType>());
      expect(props['directBinding']!.description, equals('Bound path'));
      expect(props['bindingUnion']!.type, isA<DataBindingType>());
      expect(props['callUnion']!.type, isA<FunctionCallType>());
      expect(props['basePlusCall']!.type, isA<UnionType>());
      expect(
        (props['basePlusCall']!.type as UnionType).options,
        containsAll([
          isA<PrimitiveType>().having(
            (PrimitiveType t) => t.primitive,
            'primitive',
            PrimitiveKind.string,
          ),
          isA<FunctionCallType>(),
        ]),
      );
      expect(props['childArray']!.type, isA<ComponentListType>());
    });

    test('tightens minItems and maxItems across allOf branches', () {
      final json = <String, Object?>{
        'catalogId': 'allof_list_bounds_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Panel': {
            'properties': {
              'boundedList': {
                'allOf': [
                  {
                    'type': 'array',
                    'items': {'type': 'string'},
                    'minItems': 1,
                    'maxItems': 10,
                  },
                  {'minItems': 3, 'maxItems': 6},
                ],
              },
            },
          },
        },
      };

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
        CodegenCatalog.fromJson(json),
      );
      final PropertyDescriptor boundedList =
          analysed.components['Panel']!.properties['boundedList']!;
      expect(boundedList.minItems, equals(3));
      expect(boundedList.maxItems, equals(6));
    });

    test('singularizes -ches array property names for item models', () {
      final json = <String, Object?>{
        'catalogId': 'singularize_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Panel': {
            'properties': {
              'matches': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'properties': {
                    'score': {'type': 'number'},
                  },
                },
              },
            },
          },
        },
      };

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
        CodegenCatalog.fromJson(json),
      );
      final matchesList =
          analysed.components['Panel']!.properties['matches']!.type as ListType;
      expect(
        (matchesList.elementType as ObjectModelType).name,
        equals('PanelMatch'),
      );
    });

    test('falls back to PrimitiveKind.any for non-map property and parameter '
        'schemas', () {
      final json = <String, Object?>{
        'catalogId': 'non_map_schemas_catalog',
        'protocolVersion': '1.0',
        'components': {
          'Panel': {
            'properties': {
              'badProp': 'not-a-map',
              'items': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'properties': {'badNested': 'not-a-map'},
                },
              },
            },
          },
        },
        'functions': {
          'compute': {
            'returnType': 'string',
            'properties': {
              '@call': {'const': 'compute'},
              'args': {
                'type': 'object',
                'properties': {'badParam': 'not-a-map'},
              },
            },
          },
        },
      };

      final catalog = CodegenCatalog.fromJson(json);
      expect(
        catalog.functions['compute']!.rawSchema,
        containsPair('properties', contains('badParam')),
      );

      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      expect(
        analysed.components['Panel']!.properties['badProp']!.type,
        isA<PrimitiveType>().having(
          (PrimitiveType t) => t.primitive,
          'primitive',
          PrimitiveKind.any,
        ),
      );
      expect(
        analysed.objectModels['PanelItem']!.properties['badNested']!.type,
        isA<PrimitiveType>().having(
          (PrimitiveType t) => t.primitive,
          'primitive',
          PrimitiveKind.any,
        ),
      );
      expect(
        analysed.functions['compute']!.parameters['badParam']!.type,
        isA<PrimitiveType>().having(
          (PrimitiveType t) => t.primitive,
          'primitive',
          PrimitiveKind.any,
        ),
      );
    });
  });
}
