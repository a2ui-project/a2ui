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
import 'package:meta/meta.dart';

import '../inference_formats/express/schema_helper.dart';
import 'catalogs.dart';

/// Semantic classification of a component property in a catalog schema.
@experimental
enum PropertyKind {
  child,
  childList,
  namedChildArray,
  action,
  enumValue,
  dataValue,
  literal,
  structured,
}

/// Normalized primitive or container value type for a component property.
@experimental
enum PropertyValueType { string, number, boolean, array, object, any }

const Set<String> _excludedProperties = {
  'component',
  'id',
  'catalogId',
  'checks',
  'accessibility',
  'metadata',
  '@catalogId',
  '@checks',
  '@accessibility',
  '@metadata',
};

const List<String> _allCombinators = ['oneOf', 'anyOf', 'allOf'];
const List<String> _unionCombinators = ['oneOf', 'anyOf'];

/// Experimental typed description of a single component property.
///
/// Part of the experimental [CatalogSchemaInspector] API; scheduled to be
/// superseded by canonical `CatalogModel` / `ComponentDefinition` in
/// `a2ui_core`.
@experimental
@immutable
final class PropertyInfo {
  /// Creates an immutable [PropertyInfo] descriptor.
  PropertyInfo({
    required this.name,
    required this.required,
    required this.kind,
    this.valueType,
    this.isInteger = false,
    this.description,
    List<Object?>? enumValues,
    this.childIdKey,
    this.labelKey,
  }) : enumValues = enumValues == null
           ? null
           : List<Object?>.unmodifiable(enumValues);

  /// The property name as declared in the component schema.
  final String name;

  /// Whether the property is required on the component.
  final bool required;

  /// Semantic classification of the property.
  final PropertyKind kind;

  /// Normalized value type for `dataValue`, `literal`, and `structured`
  /// properties, or `null` for structural/enum/action slots.
  final PropertyValueType? valueType;

  /// Whether the schema strictly constrains numeric values to `integer`.
  final bool isInteger;

  /// Optional human-readable description from the property schema.
  final String? description;

  /// Allowed static enum values, if the schema declares an `enum`.
  final List<Object?>? enumValues;

  /// For [PropertyKind.namedChildArray], the item key holding the child
  /// component ID.
  final String? childIdKey;

  /// For [PropertyKind.namedChildArray], the item key holding the display
  /// label, if one can be identified.
  final String? labelKey;

  @override
  bool operator ==(Object other) {
    if (identical(this, other)) return true;
    return other is PropertyInfo &&
        other.name == name &&
        other.required == required &&
        other.kind == kind &&
        other.valueType == valueType &&
        other.isInteger == isInteger &&
        other.description == description &&
        _listsEqual(other.enumValues, enumValues) &&
        other.childIdKey == childIdKey &&
        other.labelKey == labelKey;
  }

  @override
  int get hashCode => Object.hash(
    name,
    required,
    kind,
    valueType,
    isInteger,
    description,
    enumValues == null ? null : Object.hashAll(enumValues!),
    childIdKey,
    labelKey,
  );

  @override
  String toString() =>
      'PropertyInfo(name: $name, required: $required, kind: $kind, '
      'valueType: $valueType, isInteger: $isInteger, '
      'description: $description, enumValues: $enumValues, '
      'childIdKey: $childIdKey, labelKey: $labelKey)';
}

bool _listsEqual(List<Object?>? a, List<Object?>? b) {
  if (identical(a, b)) return true;
  if (a == null || b == null || a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

/// Read-only typed inspector over a single A2UI [CatalogApi] schema.
///
/// Experimental interim wrapper over JSON Schema. Will be superseded by
/// canonical `CatalogModel` / `ComponentDefinition` in `a2ui_core`.
@experimental
class CatalogSchemaInspector {
  /// Creates an inspector for `catalog`.
  CatalogSchemaInspector(this._catalog)
    : protocolVersion = _catalog.protocolVersion ?? A2uiProtocolVersion.v0_9,
      _helper = CatalogSchemaHelper(_catalog);

  final CatalogApi _catalog;
  final CatalogSchemaHelper _helper;
  final Map<String, List<PropertyInfo>> _propertyInfoCache = {};

  /// The catalog's unique identifier.
  String get catalogId => _catalog.id;

  /// The normalized protocol version targeted by this catalog.
  final A2uiProtocolVersion protocolVersion;

  /// Builds an ordered read-only map of inspectors for validated [catalogs].
  ///
  /// Throws [A2uiCatalogError] if [catalogs] is empty, has duplicate IDs,
  /// targets incompatible protocol versions, or mixes multiple catalogs
  /// before v1.0.
  static Map<String, CatalogSchemaInspector> forCatalogs(
    Iterable<CatalogApi> catalogs,
  ) {
    final List<CatalogApi> checked = _validateCatalogs(catalogs);
    return Map<String, CatalogSchemaInspector>.unmodifiable({
      for (final CatalogApi catalog in checked)
        catalog.id: CatalogSchemaInspector(catalog),
    });
  }

  /// Declared component names in catalog order.
  List<String> componentNames() =>
      List<String>.unmodifiable(_catalog.components.keys);

  /// The component description, or `null` if undocumented.
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  String? componentDescription(String componentName) {
    _requireComponent(componentName);
    return _helper.componentDescription(componentName);
  }

  /// Ordered non-structural property names for [componentName].
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  List<String> componentProperties(String componentName) {
    _requireComponent(componentName);
    final Set<String> excluded = _excludedProperties.difference(
      customEnvelopeProperties(componentName),
    );
    return List<String>.unmodifiable([
      for (final String prop in _helper.properties(componentName))
        if (!excluded.contains(prop)) prop,
    ]);
  }

  /// Required non-structural property names for [componentName].
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  Set<String> componentRequired(String componentName) {
    final ComponentApi component = _requireComponent(componentName);
    final required = <String>{..._helper.requiredProperties(componentName)};
    final Object? directReq = component.schema.value['required'];
    if (directReq is List) {
      for (final Object? entry in directReq) {
        if (entry != null) required.add(entry.toString());
      }
    }
    final Set<String> excluded = _excludedProperties.difference(
      customEnvelopeProperties(componentName),
    );
    required.removeAll(excluded);
    return Set<String>.unmodifiable(required);
  }

  /// Typed [PropertyInfo] descriptors for bindable properties of
  /// [componentName].
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  List<PropertyInfo> componentPropertyInfos(String componentName) {
    _requireComponent(componentName);
    final List<PropertyInfo>? cached = _propertyInfoCache[componentName];
    if (cached != null) return cached;

    final List<String> props = componentProperties(componentName);
    final Set<String> requiredSet = componentRequired(componentName);
    final infos = <PropertyInfo>[];
    for (final propName in props) {
      final Map<String, Object?>? propSchema = _helper.propertySchema(
        componentName,
        propName,
      );
      if (propSchema == null) continue;
      infos.add(
        _classifyPropertySchema(
          propName,
          propSchema,
          required: requiredSet.contains(propName),
          helperEnum: enumOf(propSchema),
        ),
      );
    }
    final result = List<PropertyInfo>.unmodifiable(infos);
    _propertyInfoCache[componentName] = result;
    return result;
  }

  /// The typed [PropertyInfo] for [propertyName] on [componentName].
  ///
  /// Throws [ArgumentError] if [componentName] or [propertyName] is not found.
  PropertyInfo propertyInfo(String componentName, String propertyName) {
    for (final PropertyInfo info in componentPropertyInfos(componentName)) {
      if (info.name == propertyName) return info;
    }
    throw ArgumentError(
      "Property '$propertyName' not found on component '$componentName' "
      "in catalog '$catalogId'.",
    );
  }

  /// Whether [componentName] supports validation checks.
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  bool isCheckable(String componentName) {
    _requireComponent(componentName);
    return _helper.isCheckable(componentName);
  }

  /// Envelope-named properties overridden as custom fields on [componentName].
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  Set<String> customEnvelopeProperties(String componentName) {
    _requireComponent(componentName);
    return _helper.customEnvelopeProperties(componentName);
  }

  /// Declared `allowedParents` hints for [componentName], or empty if unset.
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  List<String> allowedParents(String componentName) {
    final ComponentApi component = _requireComponent(componentName);
    final List<String>? parents = component.allowedParents;
    if (parents != null) return List<String>.unmodifiable(parents);
    return _extractStringList(component.schema.value, 'allowedParents');
  }

  /// Declared `allowedChildren` hints for [componentName], or empty if unset.
  ///
  /// Throws [ArgumentError] if [componentName] is not defined in this catalog.
  List<String> allowedChildren(String componentName) {
    final ComponentApi component = _requireComponent(componentName);
    final List<String>? children = component.allowedChildren;
    if (children != null) return List<String>.unmodifiable(children);
    return _extractStringList(component.schema.value, 'allowedChildren');
  }

  ComponentApi _requireComponent(String componentName) {
    final ComponentApi? component = _catalog.components[componentName];
    if (component == null) {
      throw ArgumentError(
        "Component '$componentName' not found in catalog '$catalogId'.",
      );
    }
    return component;
  }
}

/// Experimental helper returning the single catalog's ID, or `null` when
/// multiple catalogs are active.
///
/// Throws [A2uiCatalogError] if [catalogs] is empty, has duplicate IDs,
/// targets incompatible protocol versions, or mixes multiple catalogs
/// before v1.0.
@experimental
String? resolveDefaultCatalogId(Iterable<CatalogApi> catalogs) {
  final List<CatalogApi> checked = _validateCatalogs(catalogs);
  return checked.length == 1 ? checked.first.id : null;
}

List<CatalogApi> _validateCatalogs(Iterable<CatalogApi> catalogs) {
  final List<CatalogApi> list = catalogs.toList(growable: false);
  catalogsProtocolVersion(list);
  checkMixedCatalogs(list);
  return list;
}

List<String> _extractStringList(Map<String, Object?> schema, String key) {
  final Object? raw = schema[key];
  if (raw is List) {
    return List<String>.unmodifiable([
      for (final Object? item in raw) item.toString(),
    ]);
  }
  return const [];
}

List<String> _collectRefs(Map<String, Object?> schema) {
  final refs = <String>[];
  final Object? directRef = schema[r'$ref'] ?? schema['commonTypesRef'];
  if (directRef is String) refs.add(directRef);
  for (final Map<String, Object?> sub in _combinatorObjects(
    schema,
    _allCombinators,
  )) {
    final Object? subRef = sub[r'$ref'] ?? sub['commonTypesRef'];
    if (subRef is String) refs.add(subRef);
  }
  return refs;
}

bool _refMatches(List<String> refs, List<String> suffixes) {
  for (final ref in refs) {
    for (final suffix in suffixes) {
      if (ref == suffix || ref.endsWith('/$suffix')) return true;
    }
  }
  return false;
}

List<Map<String, Object?>> _combinatorObjects(
  Map<String, Object?> schema,
  List<String> combinators,
) {
  final objs = <Map<String, Object?>>[];
  for (final combinator in combinators) {
    final Object? subList = schema[combinator];
    if (subList is! List) continue;
    for (final Object? sub in subList) {
      if (sub is Map) {
        final Map<String, Object?> map = sub.cast<String, Object?>();
        objs.add(map);
        objs.addAll(_combinatorObjects(map, combinators));
      }
    }
  }
  return objs;
}

bool _isChildListSchema(Map<String, Object?> propSchema, List<String> refs) {
  if (_refMatches(refs, const ['ChildList'])) return true;
  for (final Map<String, Object?> sub in _combinatorObjects(
    propSchema,
    _allCombinators,
  )) {
    final Object? props = sub['properties'];
    if (props is Map &&
        props.containsKey('componentId') &&
        props.containsKey('path')) {
      return true;
    }
  }
  return false;
}

bool _isActionSchema(Map<String, Object?> propSchema, List<String> refs) =>
    _refMatches(refs, const ['Action']) || isAction(propSchema);

String? _findLabelKey(
  Map<String, Object?> itemsProps,
  Object? requiredKeys,
  String childIdKey,
) {
  final reqSet = <String>{
    if (requiredKeys is List)
      for (final Object? key in requiredKeys)
        if (key != null) key.toString(),
  };
  final otherKeys = <String>[
    for (final String key in itemsProps.keys)
      if (key != childIdKey) key,
  ];
  for (final key in otherKeys) {
    if (reqSet.contains(key)) return key;
  }
  for (final key in otherKeys) {
    final Object? sub = itemsProps[key];
    if (sub is Map) {
      final Map<String, Object?> subMap = sub.cast<String, Object?>();
      if (_primitiveToValueType(subMap['type']) == PropertyValueType.string ||
          _refMatches(_collectRefs(subMap), const [
            'DynamicString',
            'DataBinding',
          ])) {
        return key;
      }
    }
  }
  return otherKeys.isNotEmpty ? otherKeys.first : null;
}

PropertyInfo? _classifyNamedChildArray(
  String propName,
  Map<String, Object?> propSchema,
  bool isRequired,
  String? description,
) {
  if (propSchema['type'] != 'array') return null;
  final Object? items = propSchema['items'];
  if (items is! Map) return null;
  final Object? rawProps = items['properties'];
  if (rawProps is! Map) return null;
  final Map<String, Object?> itemsProps = rawProps.cast<String, Object?>();

  String? childIdKey;
  for (final MapEntry<String, Object?> entry in itemsProps.entries) {
    final Object? fieldSchema = entry.value;
    if (fieldSchema is Map &&
        _refMatches(_collectRefs(fieldSchema.cast<String, Object?>()), const [
          'ComponentId',
          'Child',
        ])) {
      childIdKey = entry.key;
      break;
    }
  }
  if (childIdKey == null) return null;
  final String? labelKey = _findLabelKey(
    itemsProps,
    items['required'],
    childIdKey,
  );
  return PropertyInfo(
    name: propName,
    required: isRequired,
    kind: PropertyKind.namedChildArray,
    description: description,
    childIdKey: childIdKey,
    labelKey: labelKey,
  );
}

PropertyValueType? _singlePrimitiveToValueType(Object? primType) =>
    switch (primType) {
      'string' => PropertyValueType.string,
      'number' || 'integer' => PropertyValueType.number,
      'boolean' => PropertyValueType.boolean,
      'array' => PropertyValueType.array,
      'object' => PropertyValueType.object,
      _ => null,
    };

PropertyValueType? _primitiveToValueType(Object? primType) {
  if (primType is String) return _singlePrimitiveToValueType(primType);
  if (primType is! List) return null;
  final nonNull = <Object?>[
    for (final Object? t in primType)
      if (t != 'null') t,
  ];
  if (nonNull.isEmpty) return null;
  final unique = <PropertyValueType>{};
  for (final t in nonNull) {
    final PropertyValueType? mapped = _singlePrimitiveToValueType(t);
    if (mapped == null) return null;
    unique.add(mapped);
  }
  return unique.length == 1 ? unique.first : null;
}

PropertyValueType? _schemaPrimitiveValueType(Map<String, Object?> propSchema) {
  final PropertyValueType? direct = _primitiveToValueType(propSchema['type']);
  if (direct != null) return direct;
  final allOfTypes = <PropertyValueType>{
    for (final Map<String, Object?> sub in _combinatorObjects(
      propSchema,
      const ['allOf'],
    ))
      if (_primitiveToValueType(sub['type']) case final PropertyValueType t) t,
  };
  return allOfTypes.length == 1 ? allOfTypes.first : null;
}

bool _typeIsInteger(Object? rawType) {
  if (rawType == 'integer') return true;
  if (rawType is! List) return false;
  final nonNull = <Object?>[
    for (final Object? t in rawType)
      if (t != 'null') t,
  ];
  return nonNull.isNotEmpty && nonNull.every((t) => t == 'integer');
}

bool _isNullBranch(Map<String, Object?> schema) =>
    schema['type'] == 'null' &&
    !const [
      r'$ref',
      'commonTypesRef',
      'oneOf',
      'anyOf',
      'allOf',
      'enum',
      'const',
    ].any(schema.containsKey);

bool _isIgnoredIntegerUnionBranch(Map<String, Object?> schema) {
  if (_isNullBranch(schema)) return true;
  final Object? ref = schema[r'$ref'] ?? schema['commonTypesRef'];
  return ref is String &&
      !schema.containsKey('type') &&
      _refMatches([ref], const ['DataBinding', 'FunctionCall']);
}

bool _isIntegerSchema(Map<String, Object?> propSchema) {
  if (_typeIsInteger(propSchema['type'])) return true;
  final Object? allOf = propSchema['allOf'];
  if (allOf is List &&
      allOf.any(
        (sub) => sub is Map && _isIntegerSchema(sub.cast<String, Object?>()),
      )) {
    return true;
  }
  for (final String combinator in _unionCombinators) {
    final Object? branches = propSchema[combinator];
    if (branches is! List) continue;
    final valueBranches = <Map<String, Object?>>[
      for (final Object? sub in branches)
        if (sub is Map &&
            !_isIgnoredIntegerUnionBranch(sub.cast<String, Object?>()))
          sub.cast<String, Object?>(),
    ];
    if (valueBranches.isNotEmpty && valueBranches.every(_isIntegerSchema)) {
      return true;
    }
  }
  return false;
}

PropertyValueType? _resolveDataValueType(
  Map<String, Object?> propSchema,
  List<String> refs,
) {
  const refTypes = <(List<String>, PropertyValueType)>[
    (['DynamicString'], PropertyValueType.string),
    (['DynamicNumber'], PropertyValueType.number),
    (['DynamicBoolean'], PropertyValueType.boolean),
    (['DynamicStringList'], PropertyValueType.array),
    (['DynamicValue'], PropertyValueType.any),
  ];
  final matchedTypes = <PropertyValueType>{
    for (final (List<String> suffixes, PropertyValueType valType) in refTypes)
      if (_refMatches(refs, suffixes)) valType,
  };
  if (matchedTypes.isNotEmpty) {
    return matchedTypes.length == 1
        ? matchedTypes.first
        : PropertyValueType.any;
  }
  if (!_refMatches(refs, const ['DataBinding'])) return null;
  final PropertyValueType? direct = _primitiveToValueType(propSchema['type']);
  if (direct != null) return direct;
  final subTypes = <PropertyValueType>{
    for (final Map<String, Object?> sub in _combinatorObjects(
      propSchema,
      _allCombinators,
    ))
      if (_primitiveToValueType(sub['type']) case final PropertyValueType t) t,
  };
  return subTypes.length == 1 ? subTypes.first : PropertyValueType.any;
}

List<Object?>? _extractEnumValues(
  Map<String, Object?> propSchema,
  List<Object?>? helperEnum,
) {
  if (helperEnum != null && helperEnum.isNotEmpty) {
    return List<Object?>.unmodifiable(helperEnum);
  }
  final Object? direct = propSchema['enum'];
  if (direct is List && direct.isNotEmpty) {
    return List<Object?>.unmodifiable(direct);
  }
  return null;
}

bool _hasNonEnumBranch(Map<String, Object?> propSchema) {
  for (final Map<String, Object?> sub in _combinatorObjects(
    propSchema,
    _unionCombinators,
  )) {
    if (sub['enum'] != null || sub.containsKey('const') || _isNullBranch(sub)) {
      continue;
    }
    if (sub.containsKey(r'$ref') ||
        sub.containsKey('commonTypesRef') ||
        sub['type'] != null ||
        sub['properties'] is Map ||
        sub.containsKey('items')) {
      return true;
    }
  }
  return false;
}

PropertyInfo _classifyPropertySchema(
  String propName,
  Map<String, Object?> propSchema, {
  required bool required,
  List<Object?>? helperEnum,
}) {
  final Object? rawDesc = propSchema['description'];
  final String? description = rawDesc is String && rawDesc.isNotEmpty
      ? rawDesc
      : null;
  final List<String> refs = _collectRefs(propSchema);

  final PropertyInfo? structural = _classifyStructuralSlot(
    propName,
    propSchema,
    refs,
    required: required,
    description: description,
  );
  if (structural != null) return structural;

  final bool isInt = _isIntegerSchema(propSchema);
  final List<Object?>? enumValues = _extractEnumValues(propSchema, helperEnum);
  final PropertyValueType? valueType = _resolveDataValueType(propSchema, refs);
  if (enumValues != null &&
      valueType == null &&
      !_hasNonEnumBranch(propSchema)) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.enumValue,
      description: description,
      enumValues: enumValues,
    );
  }
  if (valueType != null) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.dataValue,
      valueType: valueType,
      isInteger: isInt,
      description: description,
      enumValues: enumValues,
    );
  }
  final PropertyValueType? primType = _schemaPrimitiveValueType(propSchema);
  if (primType == PropertyValueType.string ||
      primType == PropertyValueType.number ||
      primType == PropertyValueType.boolean) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.literal,
      valueType: primType,
      isInteger: isInt,
      description: description,
      enumValues: enumValues,
    );
  }
  return PropertyInfo(
    name: propName,
    required: required,
    kind: PropertyKind.structured,
    valueType: primType ?? PropertyValueType.any,
    isInteger: isInt,
    description: description,
    enumValues: enumValues,
  );
}

PropertyInfo? _classifyStructuralSlot(
  String propName,
  Map<String, Object?> propSchema,
  List<String> refs, {
  required bool required,
  required String? description,
}) {
  if (_isChildListSchema(propSchema, refs)) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.childList,
      description: description,
    );
  }
  final PropertyInfo? namedArray = _classifyNamedChildArray(
    propName,
    propSchema,
    required,
    description,
  );
  if (namedArray != null) return namedArray;
  if (_refMatches(refs, const ['ComponentId', 'Child'])) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.child,
      description: description,
    );
  }
  if (_isActionSchema(propSchema, refs)) {
    return PropertyInfo(
      name: propName,
      required: required,
      kind: PropertyKind.action,
      description: description,
    );
  }
  return null;
}
