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

import 'suites.dart';

const String _suitePath = 'agent/experimental/catalog_inspector.yaml';

const Set<String> _caseKeys = {
  ...caseMetadataKeys,
  'protocolVersion',
  'operation',
  'catalog',
  'catalogs',
  'component',
  'property',
  'method',
  'expect',
  'expectError',
  'expect_error',
};

const Set<String> _expectKeys = {
  'catalog_id',
  'protocol_version',
  'component_names',
  'catalog_ids',
  'default_catalog_id',
  'components',
};

const Set<String> _componentExpectKeys = {
  'description',
  'properties',
  'required',
  'is_checkable',
  'custom_envelope_properties',
  'allowed_parents',
  'allowed_children',
  'property_infos',
};

const Set<String> _propertyInfoKeys = {
  'name',
  'required',
  'kind',
  'value_type',
  'is_integer',
  'description',
  'enum_values',
  'child_id_key',
  'label_key',
};

String _kindWireName(PropertyKind kind) => switch (kind) {
  PropertyKind.child => 'child',
  PropertyKind.childList => 'child_list',
  PropertyKind.namedChildArray => 'named_child_array',
  PropertyKind.action => 'action',
  PropertyKind.enumValue => 'enum',
  PropertyKind.dataValue => 'data_value',
  PropertyKind.literal => 'literal',
  PropertyKind.structured => 'structured',
};

String? _valueTypeWireName(PropertyValueType? valueType) => switch (valueType) {
  PropertyValueType.string => 'string',
  PropertyValueType.number => 'number',
  PropertyValueType.boolean => 'boolean',
  PropertyValueType.array => 'array',
  PropertyValueType.object => 'object',
  PropertyValueType.any => 'any',
  null => null,
};

CatalogApi _loadCatalogDocument(Object? raw) {
  final doc = Map<String, Object?>.from(raw! as Map);
  return InMemoryCatalogProvider(doc).load();
}

void main() {
  group('conformance $_suitePath', () {
    final List<Map<String, Object?>> cases = loadSuite(_suitePath);
    test('suite is not empty', () => expect(cases, isNotEmpty));
    for (final testCase in cases) {
      final name = testCase['name']! as String;
      test(name, () => _runCase(testCase));
    }
  });
}

void _runCase(Map<String, Object?> testCase) {
  expect(testCase['action'], 'catalog_inspector');
  assertKnownKeys(testCase, _caseKeys, 'catalog_inspector case');

  final operation = testCase['operation']! as String;
  final Object? expectErr = testCase['expect_error'] ?? testCase['expectError'];

  switch (operation) {
    case 'inspect':
      _runInspect(testCase, expectErr);
    case 'for_catalogs':
      _runForCatalogs(testCase, expectErr);
    case 'resolve_default_catalog_id':
      _runResolveDefaultCatalogId(testCase, expectErr);
    case 'lookup_component':
      _runLookupComponent(testCase, expectErr);
    case 'lookup_property':
      _runLookupProperty(testCase, expectErr);
    default:
      fail('Unknown catalog_inspector operation: $operation');
  }
}

void _runInspect(Map<String, Object?> testCase, Object? expectErr) {
  if (expectErr != null) {
    expectThrowsCategory(() {
      final CatalogApi catalog = _loadCatalogDocument(testCase['catalog']);
      CatalogSchemaInspector(catalog);
    }, expectErr);
    return;
  }
  final CatalogApi catalog = _loadCatalogDocument(testCase['catalog']);
  final inspector = CatalogSchemaInspector(catalog);
  final expected = testCase['expect']! as Map<String, Object?>;
  assertKnownKeys(expected, _expectKeys, 'catalog_inspector expect');

  if (expected.containsKey('catalog_id')) {
    expect(inspector.catalogId, expected['catalog_id']);
  }
  if (expected.containsKey('protocol_version')) {
    expect(inspector.protocolVersion.jsonValue, expected['protocol_version']);
  }
  if (expected.containsKey('component_names')) {
    expect(inspector.componentNames(), expected['component_names']);
  }
  if (expected['components'] case final Map<String, Object?> components) {
    for (final MapEntry<String, Object?>(:String key, :Object? value)
        in components.entries) {
      _assertComponentExpectations(
        inspector,
        key,
        value! as Map<String, Object?>,
      );
    }
  }
}

void _runForCatalogs(Map<String, Object?> testCase, Object? expectErr) {
  final rawCatalogs = testCase['catalogs']! as List<Object?>;
  if (expectErr != null) {
    expectThrowsCategory(() {
      final List<CatalogApi> catalogs = [
        for (final Object? raw in rawCatalogs) _loadCatalogDocument(raw),
      ];
      CatalogSchemaInspector.forCatalogs(catalogs);
    }, expectErr);
    return;
  }
  final List<CatalogApi> catalogs = [
    for (final Object? raw in rawCatalogs) _loadCatalogDocument(raw),
  ];
  final Map<String, CatalogSchemaInspector> inspectors =
      CatalogSchemaInspector.forCatalogs(catalogs);
  final expected = testCase['expect']! as Map<String, Object?>;
  assertKnownKeys(expected, _expectKeys, 'catalog_inspector expect');
  expect(inspectors.keys.toList(), expected['catalog_ids']);
}

void _runResolveDefaultCatalogId(
  Map<String, Object?> testCase,
  Object? expectErr,
) {
  final rawCatalogs = testCase['catalogs']! as List<Object?>;
  if (expectErr != null) {
    expectThrowsCategory(() {
      final List<CatalogApi> catalogs = [
        for (final Object? raw in rawCatalogs) _loadCatalogDocument(raw),
      ];
      resolveDefaultCatalogId(catalogs);
    }, expectErr);
    return;
  }
  final List<CatalogApi> catalogs = [
    for (final Object? raw in rawCatalogs) _loadCatalogDocument(raw),
  ];
  final expected = testCase['expect']! as Map<String, Object?>;
  assertKnownKeys(expected, _expectKeys, 'catalog_inspector expect');
  expect(resolveDefaultCatalogId(catalogs), expected['default_catalog_id']);
}

void _runLookupComponent(Map<String, Object?> testCase, Object? expectErr) {
  final CatalogApi catalog = _loadCatalogDocument(testCase['catalog']);
  final inspector = CatalogSchemaInspector(catalog);
  final method = testCase['method']! as String;
  final component = testCase['component']! as String;
  if (expectErr == null) {
    fail('lookup_component expects expect_error');
  }
  expectThrowsCategory(() {
    switch (method) {
      case 'component_description':
        inspector.componentDescription(component);
      case 'component_properties':
        inspector.componentProperties(component);
      case 'component_required':
        inspector.componentRequired(component);
      case 'component_property_infos':
        inspector.componentPropertyInfos(component);
      case 'is_checkable':
        inspector.isCheckable(component);
      case 'custom_envelope_properties':
        inspector.customEnvelopeProperties(component);
      case 'allowed_parents':
        inspector.allowedParents(component);
      case 'allowed_children':
        inspector.allowedChildren(component);
      default:
        fail('Unknown lookup method: $method');
    }
  }, expectErr);
}

void _runLookupProperty(Map<String, Object?> testCase, Object? expectErr) {
  final CatalogApi catalog = _loadCatalogDocument(testCase['catalog']);
  final inspector = CatalogSchemaInspector(catalog);
  final component = testCase['component']! as String;
  final property = testCase['property']! as String;
  if (expectErr == null) {
    fail('lookup_property expects expect_error');
  }
  expectThrowsCategory(
    () => inspector.propertyInfo(component, property),
    expectErr,
  );
}

void _assertComponentExpectations(
  CatalogSchemaInspector inspector,
  String compName,
  Map<String, Object?> expected,
) {
  assertKnownKeys(expected, _componentExpectKeys, 'components.$compName');
  if (expected.containsKey('description')) {
    expect(inspector.componentDescription(compName), expected['description']);
  }
  if (expected.containsKey('properties')) {
    expect(inspector.componentProperties(compName), expected['properties']);
  }
  if (expected.containsKey('required')) {
    expect(
      inspector.componentRequired(compName),
      (expected['required']! as List<Object?>).toSet(),
    );
  }
  if (expected.containsKey('is_checkable')) {
    expect(inspector.isCheckable(compName), expected['is_checkable']);
  }
  if (expected.containsKey('custom_envelope_properties')) {
    expect(
      inspector.customEnvelopeProperties(compName),
      (expected['custom_envelope_properties']! as List<Object?>).toSet(),
    );
  }
  if (expected.containsKey('allowed_parents')) {
    expect(inspector.allowedParents(compName), expected['allowed_parents']);
  }
  if (expected.containsKey('allowed_children')) {
    expect(inspector.allowedChildren(compName), expected['allowed_children']);
  }
  if (expected['property_infos'] case final Map<String, Object?> propInfos) {
    final byName = <String, PropertyInfo>{
      for (final PropertyInfo info in inspector.componentPropertyInfos(
        compName,
      ))
        info.name: info,
    };
    for (final MapEntry<String, Object?>(:String key, :Object? value)
        in propInfos.entries) {
      final PropertyInfo? info = byName[key];
      expect(
        info,
        isNotNull,
        reason: 'Missing PropertyInfo for $compName.$key',
      );
      _assertPropertyInfo(info!, key, value! as Map<String, Object?>);
      expect(inspector.propertyInfo(compName, key), equals(info));
    }
  }
}

void _assertPropertyInfo(
  PropertyInfo actual,
  String propName,
  Map<String, Object?> expected,
) {
  assertKnownKeys(expected, _propertyInfoKeys, 'property_infos.$propName');
  expect(actual.name, expected['name'] ?? propName);
  if (expected.containsKey('required')) {
    expect(actual.required, expected['required']);
  }
  if (expected.containsKey('kind')) {
    expect(_kindWireName(actual.kind), expected['kind']);
  }
  if (expected.containsKey('value_type')) {
    expect(_valueTypeWireName(actual.valueType), expected['value_type']);
  }
  if (expected.containsKey('is_integer')) {
    expect(actual.isInteger, expected['is_integer']);
  }
  if (expected.containsKey('description')) {
    expect(actual.description, expected['description']);
  }
  if (expected.containsKey('enum_values')) {
    expect(actual.enumValues, expected['enum_values']);
  }
  if (expected.containsKey('child_id_key')) {
    expect(actual.childIdKey, expected['child_id_key']);
  }
  if (expected.containsKey('label_key')) {
    expect(actual.labelKey, expected['label_key']);
  }
}
