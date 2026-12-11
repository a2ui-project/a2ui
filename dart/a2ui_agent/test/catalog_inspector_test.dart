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
  });
}
