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

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

void main() {
  group('CatalogSchemaInspector', () {
    test('retains custom accessibility property on v0.9 catalogs', () {
      final CatalogApi catalog = const InMemoryCatalogProvider({
        'catalogId': 'https://example.com/cat/v09-custom-a11y',
        'protocolVersion': '0.9',
        'components': {
          'VenueCard': {
            'type': 'object',
            'properties': {
              'id': {'type': 'string'},
              'component': {'const': 'VenueCard'},
              'title': {'type': 'string'},
              'accessibility': {
                'type': 'string',
                'description': 'Custom accessibility tier',
              },
            },
            'required': ['id', 'component', 'title', 'accessibility'],
          },
        },
      }).load();

      final inspector = CatalogSchemaInspector(catalog);

      expect(
        inspector.customEnvelopeProperties('VenueCard'),
        contains('accessibility'),
      );
      expect(
        inspector.componentProperties('VenueCard'),
        containsAll(['title', 'accessibility']),
      );
      final PropertyInfo info = inspector.propertyInfo(
        'VenueCard',
        'accessibility',
      );
      expect(info.name, 'accessibility');
      expect(info.required, isTrue);
      expect(info.kind, PropertyKind.literal);
      expect(info.valueType, PropertyValueType.string);
      expect(info.description, 'Custom accessibility tier');
    });

    test('preserves custom catalogId from a local \$defs mixin via allOf', () {
      final CatalogApi catalog = const InMemoryCatalogProvider({
        'catalogId': 'https://example.com/cat/custom-catid-mixin',
        'protocolVersion': '1.0',
        r'$defs': {
          'CatalogScopedMixin': {
            'type': 'object',
            'properties': {
              'catalogId': {
                'type': 'string',
                'description': 'Custom product catalog SKU identifier',
              },
              'label': {'type': 'string'},
            },
            'required': ['catalogId'],
          },
        },
        'components': {
          'ProductCard': {
            'allOf': [
              {
                'type': 'object',
                'properties': {
                  'id': {'type': 'string'},
                  'component': {'const': 'ProductCard'},
                },
                'required': ['id', 'component'],
              },
              {r'$ref': r'#/$defs/CatalogScopedMixin'},
            ],
          },
        },
      }).load();

      final inspector = CatalogSchemaInspector(catalog);

      expect(
        inspector.customEnvelopeProperties('ProductCard'),
        contains('catalogId'),
      );
      expect(
        inspector.componentProperties('ProductCard'),
        containsAll(['catalogId', 'label']),
      );
      expect(inspector.componentRequired('ProductCard'), contains('catalogId'));
      final PropertyInfo info = inspector.propertyInfo(
        'ProductCard',
        'catalogId',
      );
      expect(info.name, 'catalogId');
      expect(info.required, isTrue);
      expect(info.kind, PropertyKind.literal);
      expect(info.valueType, PropertyValueType.string);
      expect(info.description, 'Custom product catalog SKU identifier');
    });

    test('classifies inline child lists, named-child label fallbacks, and '
        'mixed enum unions', () {
      final CatalogApi catalog = const InMemoryCatalogProvider({
        'catalogId': 'https://example.com/cat/inspector-branches',
        'protocolVersion': '1.0',
        'components': {
          'Layout': {
            'type': 'object',
            'properties': {
              'id': {'type': 'string'},
              'component': {'const': 'Layout'},
              'items': {
                'oneOf': [
                  {
                    'type': 'array',
                    'items': {'type': 'string'},
                  },
                  {
                    'type': 'object',
                    'properties': {
                      'componentId': {'type': 'string'},
                      'path': {'type': 'string'},
                    },
                    'required': ['componentId', 'path'],
                  },
                ],
              },
              'tabsWithOptionalLabel': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'properties': {
                    'child': {r'$ref': 'common_types.json#/\$defs/ComponentId'},
                    'rank': {'type': 'integer'},
                    'title': {'type': 'string'},
                  },
                  'required': ['child'],
                },
              },
              'tabsWithNumericFallback': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'properties': {
                    'child': {r'$ref': 'common_types.json#/\$defs/ComponentId'},
                    'rank': {'type': 'integer'},
                  },
                  'required': ['child'],
                },
              },
              'hybridMode': {
                'anyOf': [
                  {
                    'enum': ['auto', 'manual'],
                  },
                  {'type': 'string'},
                ],
              },
            },
            'required': ['id', 'component'],
          },
        },
      }).load();

      final inspector = CatalogSchemaInspector(catalog);

      expect(
        inspector.propertyInfo('Layout', 'items').kind,
        PropertyKind.childList,
      );

      final PropertyInfo optionalLabel = inspector.propertyInfo(
        'Layout',
        'tabsWithOptionalLabel',
      );
      expect(optionalLabel.kind, PropertyKind.namedChildArray);
      expect(optionalLabel.childIdKey, 'child');
      expect(optionalLabel.labelKey, 'title');

      final PropertyInfo numericFallback = inspector.propertyInfo(
        'Layout',
        'tabsWithNumericFallback',
      );
      expect(numericFallback.kind, PropertyKind.namedChildArray);
      expect(numericFallback.childIdKey, 'child');
      expect(numericFallback.labelKey, 'rank');

      final PropertyInfo hybrid = inspector.propertyInfo(
        'Layout',
        'hybridMode',
      );
      expect(hybrid.kind, PropertyKind.structured);
      expect(hybrid.enumValues, equals(['auto', 'manual']));
    });

    test('PropertyInfo implements value equality, hashCode, and toString', () {
      final a = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
        enumValues: ['start', 'end'],
      );
      final sameFields = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
        enumValues: ['start', 'end'],
      );
      final diffEnumOrder = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
        enumValues: ['end', 'start'],
      );
      final diffEnumLength = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
        enumValues: ['start'],
      );
      final noEnum = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
      );
      final sameNoEnum = PropertyInfo(
        name: 'align',
        required: true,
        kind: PropertyKind.enumValue,
        valueType: PropertyValueType.string,
        description: 'Alignment',
      );

      expect(a, equals(a));
      expect(a, equals(sameFields));
      expect(a.hashCode, equals(sameFields.hashCode));
      expect(a, isNot(equals(diffEnumOrder)));
      expect(a, isNot(equals(diffEnumLength)));
      expect(a, isNot(equals(noEnum)));
      expect(noEnum, equals(sameNoEnum));
      expect(noEnum.hashCode, equals(sameNoEnum.hashCode));
      expect(a, isNot(equals('align')));
      expect(
        a.toString(),
        allOf(
          contains('PropertyInfo(name: align'),
          contains('enumValues: [start, end]'),
        ),
      );
    });
  });
}
