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

import 'catalog_reader.dart';
import 'types.dart';

String capitalize(String s) {
  if (s.isEmpty) return s;
  return s[0].toUpperCase() + s.substring(1);
}

class CatalogAnalyzer {
  final Map<String, EnumType> _enums = {};
  final Map<String, AnalysedObjectModel> _objectModels = {};
  bool _isV10 = false;

  /// Every type name the emitter will declare, in one namespace.
  ///
  /// Enums, inline object models and components all become top-level Python
  /// declarations in the same module, so a name claimed by one must not be
  /// handed to another. `Icon.name`, a `oneOf` of an icon enum and a custom
  /// SVG object, produces exactly that clash.
  final Set<String> _reservedNames = {};

  /// Analyzes a [CatalogApi] for code generation.
  static AnalysedCatalog analyze(CatalogApi catalog) =>
      CatalogAnalyzer().analyzeCatalog(CodegenCatalog(catalog));

  /// Analyzes a [CodegenCatalog] for code generation.
  static AnalysedCatalog analyzeCodegen(CodegenCatalog catalog) =>
      CatalogAnalyzer().analyzeCatalog(catalog);

  AnalysedCatalog analyzeCatalog(CodegenCatalog catalog) {
    _enums.clear();
    _objectModels.clear();
    _isV10 = catalog.catalog.protocolVersion == A2uiProtocolVersion.v1_0;
    _reservedNames
      ..clear()
      ..addAll(catalog.components.keys);

    final components = <String, AnalysedComponentApi>{};
    for (final MapEntry<String, CatalogComponentDefinition> entry
        in catalog.components.entries) {
      components[entry.key] = _analyzeComponent(entry.key, entry.value);
    }

    final functions = <String, AnalysedFunctionApi>{};
    for (final MapEntry<String, CatalogFunctionDefinition> entry
        in catalog.functions.entries) {
      functions[entry.key] = _analyzeFunction(entry.key, entry.value);
    }

    return AnalysedCatalog(
      catalogId: catalog.id,
      specVersion: catalog.version,
      components: components,
      functions: functions,
      enums: Map.unmodifiable(_enums),
      objectModels: Map.unmodifiable(_objectModels),
    );
  }

  AnalysedComponentApi _analyzeComponent(
    String name,
    CatalogComponentDefinition comp,
  ) {
    final properties = <String, PropertyDescriptor>{};
    final requiredProps = <String>[];
    var isCheckable = false;

    final String? description = comp.description;
    final Map<String, dynamic> rawProps = comp.properties;
    final Set<String> reqSet = comp.requiredProperties;

    for (final MapEntry<String, dynamic> entry in rawProps.entries) {
      final String propName = entry.key;
      if (propName == '@accessibility' ||
          propName == '@metadata' ||
          propName == '@catalogId') {
        continue;
      }
      if (propName == 'isValid' ||
          ((propName == 'checks' || propName == '@checks') &&
              entry.value is Map &&
              (entry.value as Map)['type'] == 'array')) {
        isCheckable = true;
      }

      final propMap = entry.value is Map
          ? Map<String, dynamic>.from(entry.value as Map)
          : <String, dynamic>{};

      final bool isRequired = reqSet.contains(propName);
      if (isRequired) {
        requiredProps.add(propName);
      }

      final PropertyDescriptor analyzed = _analyzePropertySchema(
        name,
        propName,
        propMap,
        isRequired: isRequired,
      );
      properties[propName] = analyzed;
    }

    return AnalysedComponentApi(
      name: name,
      description: description,
      properties: properties,
      requiredProperties: requiredProps,
      isCheckable: isCheckable,
    );
  }

  AnalysedFunctionApi _analyzeFunction(
    String name,
    CatalogFunctionDefinition fn,
  ) {
    final parameters = <String, PropertyDescriptor>{};
    final requiredParams = <String>[];

    final String? description = fn.description;
    final Map<String, dynamic> rawParams = fn.parameters;
    final Set<String> reqSet = fn.requiredParameters;

    for (final MapEntry<String, dynamic> entry in rawParams.entries) {
      final String paramName = entry.key;
      final paramMap = entry.value is Map
          ? Map<String, dynamic>.from(entry.value as Map)
          : <String, dynamic>{};

      final bool isRequired = reqSet.contains(paramName);
      if (isRequired) {
        requiredParams.add(paramName);
      }

      final PropertyDescriptor analyzed = _analyzePropertySchema(
        name,
        paramName,
        paramMap,
        isRequired: isRequired,
      );
      parameters[paramName] = analyzed;
    }

    return AnalysedFunctionApi(
      name: name,
      description: description,
      parameters: parameters,
      requiredParameters: requiredParams,
      returnType: _returnTypeToTypeDescriptor(fn.returnType),
      returnKind: fn.returnType,
    );
  }

  PropertyDescriptor _analyzePropertySchema(
    String parentName,
    String propName,
    Map<String, dynamic> schema, {
    required bool isRequired,
  }) {
    final dynamic defaultValue = schema['default'];
    final num? minimum = schema['minimum'] is num
        ? schema['minimum'] as num
        : null;
    final num? maximum = schema['maximum'] is num
        ? schema['maximum'] as num
        : null;
    final int? minItems = schema['minItems'] is int
        ? schema['minItems'] as int
        : null;
    final int? maxItems = schema['maxItems'] is int
        ? schema['maxItems'] as int
        : null;
    final rawDescription = schema['description'] as String?;

    // Check REF pointer in description
    final RegExpMatch? refMatch = rawDescription != null
        ? RegExp(r'REF:([^|]+)(?:\|(.*))?').firstMatch(rawDescription)
        : null;

    final String? cleanDescription = refMatch != null
        ? (refMatch.group(2) ??
              rawDescription!.replaceAll(RegExp(r'REF:[^|]+(\|)?'), ''))
        : rawDescription;

    final String refPath =
        refMatch?.group(1) ?? (schema[r'$ref'] as String? ?? '');
    final String defName = refPath.isNotEmpty ? refPath.split('/').last : '';

    if (defName.isNotEmpty) {
      if (defName == 'AccessibilityAttributes') {
        return PropertyDescriptor(
          name: propName,
          type: const AccessibilityType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'ChildList') {
        return PropertyDescriptor(
          name: propName,
          type: const ComponentListType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'ComponentId' || (_isV10 && defName == 'Child')) {
        return PropertyDescriptor(
          name: propName,
          type: const ComponentRefType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'Action') {
        return PropertyDescriptor(
          name: propName,
          type: const ActionType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'CheckRule') {
        return PropertyDescriptor(
          name: propName,
          type: const CheckRuleType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DataBinding') {
        return PropertyDescriptor(
          name: propName,
          type: const DataBindingType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'FunctionCall' || defName == 'functionCall') {
        return PropertyDescriptor(
          name: propName,
          type: const FunctionCallType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DynamicStringList') {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(
            ListType(PrimitiveType(PrimitiveKind.string)),
          ),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DynamicString') {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(PrimitiveType(PrimitiveKind.string)),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DynamicNumber') {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(PrimitiveType(PrimitiveKind.float)),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DynamicBoolean') {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(PrimitiveType(PrimitiveKind.boolean)),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
      if (defName == 'DynamicValue') {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(PrimitiveType(PrimitiveKind.any)),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
        );
      }
    }

    // Check allOf (e.g., DateTimeInput min/max wrapping DynamicString + if/then,
    // or a type branch combined with sibling numeric/list constraint branches).
    if (schema['allOf'] is List && (schema['allOf'] as List).isNotEmpty) {
      TypeDescriptor? resolvedType;
      var mergedDescription = cleanDescription;
      var mergedDefault = defaultValue;
      var mergedNullable = false;
      var mergedMin = minimum;
      var mergedMax = maximum;
      var mergedMinItems = minItems;
      var mergedMaxItems = maxItems;

      for (final Object? branch in schema['allOf'] as List) {
        if (branch is! Map) continue;
        final branchMap = Map<String, dynamic>.from(branch);
        if (branchMap.containsKey('if') &&
            !branchMap.containsKey('type') &&
            !branchMap.containsKey(r'$ref') &&
            !branchMap.containsKey('enum') &&
            !branchMap.containsKey('properties') &&
            !branchMap.containsKey('oneOf') &&
            !branchMap.containsKey('anyOf')) {
          continue;
        }
        final PropertyDescriptor resolved = _analyzePropertySchema(
          parentName,
          propName,
          branchMap,
          isRequired: isRequired,
        );
        final bool isAny =
            resolved.type is PrimitiveType &&
            (resolved.type as PrimitiveType).primitive == PrimitiveKind.any;
        if (!isAny && resolvedType == null) {
          resolvedType = resolved.type;
        }
        mergedDescription ??= resolved.description;
        mergedDefault ??= resolved.defaultValue;
        mergedNullable = mergedNullable || resolved.isNullable;
        // allOf is an intersection, so the tightest bound wins.
        mergedMin = _tighterLower(mergedMin, resolved.minimum);
        mergedMax = _tighterUpper(mergedMax, resolved.maximum);
        mergedMinItems = _tighterLower(
          mergedMinItems,
          resolved.minItems,
        )?.toInt();
        mergedMaxItems = _tighterUpper(
          mergedMaxItems,
          resolved.maxItems,
        )?.toInt();
      }
      if (resolvedType == null && schema.containsKey('type')) {
        // The type sits on the outer schema and allOf only adds constraints.
        final PropertyDescriptor outer = _analyzePropertySchema(
          parentName,
          propName,
          Map<String, dynamic>.from(schema)..remove('allOf'),
          isRequired: isRequired,
        );
        resolvedType = outer.type;
        mergedNullable = mergedNullable || outer.isNullable;
      }
      if (resolvedType != null) {
        return PropertyDescriptor(
          name: propName,
          type: resolvedType,
          description: mergedDescription,
          defaultValue: mergedDefault,
          isRequired: isRequired,
          isNullable: mergedNullable,
          minimum: mergedMin,
          maximum: mergedMax,
          minItems: mergedMinItems,
          maxItems: mergedMaxItems,
        );
      }
    }

    // Check enum
    if (schema['enum'] is List) {
      final rawValues = schema['enum'] as List;
      final bool hasNull = rawValues.any((e) => e == null);
      final List<Object> values = rawValues.whereType<Object>().toList();
      if (values.isNotEmpty) {
        var preferred = '$parentName${capitalize(propName)}';
        if ((parentName == 'Row' || parentName == 'Column') &&
            (propName == 'justify' || propName == 'align')) {
          preferred = 'Flex${capitalize(propName)}';
        }

        // The same enum reached through two components (Row.justify and
        // Column.justify) is one type; only a different value set earns a
        // different name.
        var enumName = preferred;
        var suffix = 2;
        while (_reservedNames.contains(enumName)) {
          final EnumType? existing = _enums[enumName];
          if (existing != null && _sameValues(existing.values, values)) break;
          enumName = '$preferred$suffix';
          suffix++;
        }

        final enumType = EnumType(
          name: enumName,
          values: values,
          description: cleanDescription,
        );
        _enums[enumName] = enumType;
        _reservedNames.add(enumName);

        return PropertyDescriptor(
          name: propName,
          type: enumType,
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: hasNull,
        );
      }
    }

    // Check anyOf / oneOf
    final Object? unionList = schema['anyOf'] ?? schema['oneOf'];
    if (unionList is List && unionList.isNotEmpty) {
      var hasDataBinding = false;
      var hasFunctionCall = false;
      var hasNull = false;
      final baseTypes = <TypeDescriptor>[];
      final baseProps = <PropertyDescriptor>[];

      for (final Object? item in unionList) {
        if (item is Map) {
          final itemMap = Map<String, dynamic>.from(item);
          final String itemRef =
              itemMap[r'$ref'] as String? ??
              itemMap['description'] as String? ??
              '';
          final String itemDef = itemRef.isNotEmpty
              ? itemRef.split('/').last
              : '';
          if (itemDef == 'DataBinding') {
            hasDataBinding = true;
          } else if (itemDef == 'FunctionCall' || itemDef == 'functionCall') {
            hasFunctionCall = true;
          } else if (itemMap['type'] == 'null') {
            hasNull = true;
          } else {
            final PropertyDescriptor branchProp = _analyzePropertySchema(
              parentName,
              propName,
              itemMap,
              isRequired: false,
            );
            if (branchProp.isNullable) hasNull = true;
            final TypeDescriptor t = branchProp.type;
            if (t is DataBindingType) {
              hasDataBinding = true;
            } else if (t is FunctionCallType) {
              hasFunctionCall = true;
            } else {
              baseTypes.add(t);
              baseProps.add(branchProp);
            }
          }
        }
      }

      // Every branch is kept. Dropping all but one would quietly narrow the
      // authoring API below what the catalog actually permits.
      if (baseTypes.isNotEmpty) {
        final TypeDescriptor base = baseTypes.length == 1
            ? baseTypes.first
            : UnionType(baseTypes);
        final bool single =
            baseProps.length == 1 && !hasDataBinding && !hasFunctionCall;
        final TypeDescriptor combined;
        if (hasDataBinding && hasFunctionCall) {
          combined = DynamicType(base);
        } else if (hasDataBinding || hasFunctionCall) {
          combined = UnionType([
            ...baseTypes,
            if (hasDataBinding) const DataBindingType(),
            if (hasFunctionCall) const FunctionCallType(),
          ]);
        } else {
          combined = base;
        }
        return PropertyDescriptor(
          name: propName,
          type: combined,
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: hasNull,
          // A single non-null branch (e.g. a nullable bounded value) keeps its
          // own bounds when the outer schema declares none.
          minimum: minimum ?? (single ? baseProps.first.minimum : null),
          maximum: maximum ?? (single ? baseProps.first.maximum : null),
          minItems: minItems ?? (single ? baseProps.first.minItems : null),
          maxItems: maxItems ?? (single ? baseProps.first.maxItems : null),
        );
      }
      if (hasDataBinding && hasFunctionCall) {
        return PropertyDescriptor(
          name: propName,
          type: const DynamicType(PrimitiveType(PrimitiveKind.any)),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: hasNull,
        );
      }
      if (hasDataBinding) {
        return PropertyDescriptor(
          name: propName,
          type: const DataBindingType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: hasNull,
        );
      }
      if (hasFunctionCall) {
        return PropertyDescriptor(
          name: propName,
          type: const FunctionCallType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: hasNull,
        );
      }
    }

    // Check type
    final Object? typeRaw = schema['type'];
    final bool isNullable = typeRaw is List && typeRaw.contains('null');
    final typeStr = typeRaw is List
        ? typeRaw.firstWhere((t) => t != 'null', orElse: () => 'any') as String?
        : typeRaw as String?;
    if (typeStr == 'string') {
      return PropertyDescriptor(
        name: propName,
        type: const PrimitiveType(PrimitiveKind.string),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
      );
    }

    if (typeStr == 'integer') {
      return PropertyDescriptor(
        name: propName,
        type: const PrimitiveType(PrimitiveKind.integer),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
        minimum: minimum,
        maximum: maximum,
      );
    }

    if (typeStr == 'number') {
      return PropertyDescriptor(
        name: propName,
        type: const PrimitiveType(PrimitiveKind.float),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
        minimum: minimum,
        maximum: maximum,
      );
    }

    if (typeStr == 'boolean') {
      return PropertyDescriptor(
        name: propName,
        type: const PrimitiveType(PrimitiveKind.boolean),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
      );
    }

    if (typeStr == 'array') {
      final itemsMap = schema['items'] is Map
          ? Map<String, dynamic>.from(schema['items'] as Map)
          : <String, dynamic>{};
      final String itemRef =
          itemsMap[r'$ref'] as String? ??
          itemsMap['description'] as String? ??
          '';
      final String itemDef = itemRef.isNotEmpty ? itemRef.split('/').last : '';

      if (itemDef == 'ComponentId' || (_isV10 && itemDef == 'Child')) {
        return PropertyDescriptor(
          name: propName,
          type: const ComponentListType(),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: isNullable,
        );
      }

      final ObjectModelType? itemModel = _registerObjectModel(
        _itemModelName(parentName, propName),
        itemsMap,
        fallbackDescription: cleanDescription,
      );
      if (itemModel != null) {
        return PropertyDescriptor(
          name: propName,
          type: ListType(itemModel),
          description: cleanDescription,
          defaultValue: defaultValue,
          isRequired: isRequired,
          isNullable: isNullable,
          minItems: minItems,
          maxItems: maxItems,
        );
      }

      final PropertyDescriptor elemProp = _analyzePropertySchema(
        parentName,
        '${propName}Item',
        itemsMap,
        isRequired: true,
      );
      return PropertyDescriptor(
        name: propName,
        type: ListType(elemProp.type),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
        minItems: minItems,
        maxItems: maxItems,
      );
    }

    if (typeStr == 'object') {
      final ObjectModelType? model = _registerObjectModel(
        '$parentName${capitalize(propName)}',
        schema,
      );
      return PropertyDescriptor(
        name: propName,
        type: model ?? const MapType(PrimitiveType(PrimitiveKind.any)),
        description: cleanDescription,
        defaultValue: defaultValue,
        isRequired: isRequired,
        isNullable: isNullable,
      );
    }

    return PropertyDescriptor(
      name: propName,
      type: const PrimitiveType(PrimitiveKind.any),
      description: cleanDescription,
      defaultValue: defaultValue,
      isRequired: isRequired,
      isNullable: isNullable,
      minimum: minimum,
      maximum: maximum,
      minItems: minItems,
      maxItems: maxItems,
    );
  }

  /// Best-effort English singularisation, used only to name generated models.
  static String _singular(String name) {
    if (name.length < 2 || !name.endsWith('s')) return name;
    if (name.endsWith('ies')) return '${name.substring(0, name.length - 3)}y';
    if (name.endsWith('sses') ||
        name.endsWith('xes') ||
        name.endsWith('ches') ||
        name.endsWith('shes')) {
      return name.substring(0, name.length - 2);
    }
    if (name.endsWith('ss')) return name;
    return name.substring(0, name.length - 1);
  }

  /// Names the model generated for the items of an array property.
  ///
  /// `Tabs.tabs` would otherwise become `TabsTab`, so a property whose singular
  /// already matches its parent is suffixed instead: `TabItem`. Everything else
  /// is qualified by its parent, giving names like `ChoicePickerOption` that
  /// stay unique across the catalog.
  static String _itemModelName(String parentName, String propName) {
    final String base = capitalize(_singular(propName));
    if (_singular(parentName).toLowerCase() == base.toLowerCase()) {
      return '${base}Item';
    }
    return '$parentName$base';
  }

  /// Registers an inline object schema as a named model, if it has properties.
  ///
  /// Returns null for objects with no declared properties: those carry no
  /// structure worth a class and stay an untyped mapping.
  ObjectModelType? _registerObjectModel(
    String preferredName,
    Map<String, dynamic> schema, {
    String? fallbackDescription,
  }) {
    if (schema['properties'] is! Map) return null;
    final rawProps = Map<String, dynamic>.from(schema['properties'] as Map);
    if (rawProps.isEmpty) return null;

    final Set<String> reqSet = schema['required'] is List
        ? (schema['required'] as List).map((e) => e.toString()).toSet()
        : <String>{};

    var name = preferredName;
    final properties = <String, PropertyDescriptor>{};
    for (final MapEntry<String, dynamic> entry in rawProps.entries) {
      final propMap = entry.value is Map
          ? Map<String, dynamic>.from(entry.value as Map)
          : <String, dynamic>{};
      properties[entry.key] = _analyzePropertySchema(
        name,
        entry.key,
        propMap,
        isRequired: reqSet.contains(entry.key),
      );
    }

    // Two unrelated objects can land on the same preferred name, and an enum
    // may already have claimed it. Reuse the existing model when the shapes
    // agree; otherwise qualify by the property that distinguishes this one,
    // so `Icon.name`'s custom-SVG branch reads as `IconNameSvgPath`.
    var suffix = 2;
    while (_reservedNames.contains(name)) {
      final AnalysedObjectModel? existing = _objectModels[name];
      if (existing != null && _sameShape(existing.properties, properties)) {
        return ObjectModelType(name);
      }
      if (suffix == 2) {
        name = '$preferredName${capitalize(properties.keys.first)}';
      } else {
        name = '$preferredName$suffix';
      }
      suffix++;
    }

    _objectModels[name] = AnalysedObjectModel(
      name: name,
      description: schema['description'] as String? ?? fallbackDescription,
      properties: properties,
    );
    _reservedNames.add(name);
    return ObjectModelType(name);
  }

  /// Compares enum value sets, ignoring declaration order.
  ///
  /// `Row.justify` and `Column.justify` list the same values in a different
  /// order. They are the same type, and a `Literal` does not care about order.
  static bool _sameValues(List<Object> a, List<Object> b) {
    if (a.length != b.length) return false;
    return a.every(
          (x) => b.any((y) => x.runtimeType == y.runtimeType && x == y),
        ) &&
        b.every((y) => a.any((x) => x.runtimeType == y.runtimeType && x == y));
  }

  static bool _sameType(TypeDescriptor a, TypeDescriptor b) {
    if (a.runtimeType != b.runtimeType) return false;
    return switch ((a, b)) {
      (
        PrimitiveType(primitive: final PrimitiveKind pa),
        PrimitiveType(primitive: final PrimitiveKind pb),
      ) =>
        pa == pb,
      (
        EnumType(values: final List<Object> va),
        EnumType(values: final List<Object> vb),
      ) =>
        _sameValues(va, vb),
      (
        ComponentRefType(allowedComponents: final List<String> ca),
        ComponentRefType(allowedComponents: final List<String> cb),
      ) =>
        ca.length == cb.length && ca.toSet().containsAll(cb),
      (
        ComponentListType(allowedComponents: final List<String> ca),
        ComponentListType(allowedComponents: final List<String> cb),
      ) =>
        ca.length == cb.length && ca.toSet().containsAll(cb),
      (
        DynamicType(inner: final TypeDescriptor ia),
        DynamicType(inner: final TypeDescriptor ib),
      ) =>
        _sameType(ia, ib),
      (
        ObjectModelType(name: final String na),
        ObjectModelType(name: final String nb),
      ) =>
        na == nb,
      (
        ListType(elementType: final TypeDescriptor ea),
        ListType(elementType: final TypeDescriptor eb),
      ) =>
        _sameType(ea, eb),
      (
        MapType(valueType: final TypeDescriptor va),
        MapType(valueType: final TypeDescriptor vb),
      ) =>
        _sameType(va, vb),
      (
        UnionType(options: final List<TypeDescriptor> oa),
        UnionType(options: final List<TypeDescriptor> ob),
      ) =>
        oa.length == ob.length &&
            oa.every((o) => ob.any((other) => _sameType(o, other))),
      _ => true,
    };
  }

  static bool _sameShape(
    Map<String, PropertyDescriptor> a,
    Map<String, PropertyDescriptor> b,
  ) {
    if (a.length != b.length) return false;
    for (final String key in a.keys) {
      final PropertyDescriptor? other = b[key];
      if (other == null) return false;
      final PropertyDescriptor mine = a[key]!;
      if (mine.isRequired != other.isRequired) return false;
      if (mine.isNullable != other.isNullable) return false;
      if (mine.minimum != other.minimum || mine.maximum != other.maximum) {
        return false;
      }
      if (mine.minItems != other.minItems || mine.maxItems != other.maxItems) {
        return false;
      }
      if (!_sameType(mine.type, other.type)) return false;
    }
    return true;
  }

  static num? _tighterLower(num? a, num? b) {
    if (a == null) return b;
    if (b == null) return a;
    return a > b ? a : b;
  }

  static num? _tighterUpper(num? a, num? b) {
    if (a == null) return b;
    if (b == null) return a;
    return a < b ? a : b;
  }

  TypeDescriptor _returnTypeToTypeDescriptor(A2uiReturnType ret) {
    switch (ret) {
      case A2uiReturnType.string:
        return const PrimitiveType(PrimitiveKind.string);
      case A2uiReturnType.number:
        return const PrimitiveType(PrimitiveKind.float);
      case A2uiReturnType.boolean:
        return const PrimitiveType(PrimitiveKind.boolean);
      case A2uiReturnType.array:
        return const ListType(PrimitiveType(PrimitiveKind.any));
      case A2uiReturnType.object:
      case A2uiReturnType.validationResult:
        return const MapType(PrimitiveType(PrimitiveKind.any));
      case A2uiReturnType.any:
      case A2uiReturnType.void_:
        return const PrimitiveType(PrimitiveKind.any);
    }
  }
}
