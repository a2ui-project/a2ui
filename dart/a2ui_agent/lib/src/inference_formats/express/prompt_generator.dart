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

import 'dart:convert';

import 'package:a2ui_core/a2ui_core.dart';

import '../../prompt/allowed_messages.dart';
import '../../prompt/generator.dart';
import '../../utils/catalogs.dart';
import 'decompiler.dart';
import 'schema_helper.dart';

/// Renders the system prompt snippet teaching a model to write Express for
/// [catalogs].
class ExpressPromptGenerator extends PromptGenerator {
  /// A lone catalog in [catalogs] is the catalog of every surface; with several
  /// v1.0 catalogs, a surface has no catalog of its own.
  const ExpressPromptGenerator(
    this.catalogs, {
    this.examples = const [],
    this.allowedMessages,
  });

  /// The catalogs whose components and functions the snippet describes.
  @override
  final List<CatalogApi> catalogs;

  /// Example turns the snippet shows the model, in order. Each is the list of
  /// messages making up one turn.
  final List<List<AgentToRendererMessage>> examples;

  /// The message types the model may write, such as `createSurface`, or null
  /// for all of them.
  final List<String>? allowedMessages;

  /// The output contract and the grammar rules, followed with several
  /// catalogs by how a call names its catalog, and by the protocol's system
  /// functions.
  ///
  /// The grammar rules describe only the statements that compile to
  /// [allowedMessages], so without `deleteSurface` the model is not told about
  /// `deleteSurface(...)`. From v1.0, when `callRendererFunction` is allowed,
  /// they also name the functions the model may ask the renderer to run:
  /// those the agent may call.
  ///
  /// Throws [A2uiCatalogError] if [catalogs] is empty, since there would be
  /// nothing the model could be told to write, they target different protocol
  /// versions, or several catalogs target a version before v1.0, and
  /// [ArgumentError] if [allowedMessages] names a message type the catalogs'
  /// version does not have.
  @override
  String generateBaseRules() {
    final A2uiProtocolVersion version = _version();
    final bool v1 = version.isAtLeast(A2uiProtocolVersion.v1_0);
    final List<String> allowed = resolveAllowedMessages(
      allowedMessages,
      version,
    );
    final List<String> sections = [
      _rules(
        allowed,
        v1: v1,
        callable: v1 ? agentCallableFunctions(catalogs) : const [],
      ),
      if (catalogs.length > 1) _catalogsV1(catalogs),
      // System functions belong to the protocol, not a catalog, so they are
      // listed once, after the rules for the catalogs.
      if (allowed.contains('createSurface') ||
          allowed.contains('updateComponents'))
        _systemFunctionSignatures(CatalogSchemaHelper(catalogs.first)),
    ];
    return sections.where((s) => s.isNotEmpty).join('\n\n');
  }

  /// The positional signatures of the components and functions of [catalog],
  /// or of each of [catalogs] under a heading naming it when there are
  /// several.
  ///
  /// From v1.0 a catalog's section also carries its `instructions`, with the
  /// JSON examples in them written in Express where they can be.
  ///
  /// Throws [A2uiCatalogError] if [catalogs] is empty, targets different
  /// protocol versions, or has several catalogs targeting a version before
  /// v1.0.
  @override
  String generateCatalogInstructions({CatalogApi? catalog}) {
    final A2uiProtocolVersion version = _version();
    final bool v1 = version.isAtLeast(A2uiProtocolVersion.v1_0);
    final decompiler = ExpressDecompiler(catalogs);
    String section(CatalogApi catalog, String heading) => _catalogSection(
      CatalogSchemaHelper(catalog),
      heading,
      instructions: v1 ? _instructions(catalog, decompiler, version) : null,
    );
    if (catalog != null) return section(catalog, '##');
    if (catalogs.length == 1) return section(catalogs.single, '##');
    return [
      for (final CatalogApi catalog in catalogs)
        '## Catalog `${catalog.id}`\n\n${section(catalog, '###')}',
    ].join('\n\n');
  }

  /// Each of [examples] as the Express block it decompiles to.
  ///
  /// The examples are not kept per catalog, so [catalog] does not change
  /// them.
  ///
  /// Throws [A2uiValidationError] if an example has no Express notation; see
  /// [ExpressDecompiler.decompile].
  @override
  String generateExamples({CatalogApi? catalog}) {
    if (examples.isEmpty) return '';
    final decompiler = ExpressDecompiler(catalogs);
    return [
      'Each example is one complete response block.',
      for (final List<AgentToRendererMessage> example in examples)
        '<a2ui>\n${decompiler.decompile(example)}\n</a2ui>',
    ].join('\n\n');
  }

  A2uiProtocolVersion _version() {
    if (catalogs.isEmpty) {
      throw A2uiCatalogError('An Express prompt needs at least one catalog.');
    }
    checkMixedCatalogs(catalogs);
    return catalogsProtocolVersion(catalogs);
  }
}

/// From v1.0 a surface names no catalog, and each component and function
/// call belongs to the catalog declaring its name, which the model names
/// when several catalogs declare it.
String _catalogsV1(List<CatalogApi> catalogs) {
  final String example = catalogs.last.id;
  final buffer = StringBuffer(
    '## Catalogs\n\n'
    'Components and functions come from the catalogs below. A surface names '
    'no catalog, so do not name one in the surface line. Each component and '
    'function call, including checks, actions, nested calls and components '
    'written inline, belongs to the catalog that declares its name. When '
    'several catalogs declare a name, say which one you mean with a '
    'catalogId argument, e.g. Name(..., catalogId="$example") for a '
    'component or a function call, or ?check(..., {catalogId: "$example"}) '
    'for a check. Do not add catalogId to any other name.',
  );
  final shared = <String>[];
  for (final (String kind, bool components) in const [
    ('Component', true),
    ('Function', false),
  ]) {
    final Set<String> names = {
      for (final CatalogApi catalog in catalogs)
        ...(components ? catalog.components : catalog.functions).keys,
    };
    for (final String name in names.toList()..sort()) {
      final List<String> declaring = [
        for (final CatalogApi catalog in catalogs)
          if ((components ? catalog.components : catalog.functions).containsKey(
            name,
          ))
            '`${catalog.id}`',
      ];
      if (declaring.length > 1) {
        shared.add('- $kind `$name`: ${declaring.join(', ')}');
      }
    }
  }
  if (shared.isNotEmpty) {
    buffer
      ..write(
        '\n\nThese names are declared by several catalogs and need a '
        'catalogId:\n',
      )
      ..write(shared.join('\n'));
  }
  return buffer.toString();
}

/// The `instructions` of [catalog], with each JSON example of messages in
/// them written as the Express block it decompiles to, or null if it has
/// none.
///
/// An example that is not a list of messages Express can write is kept as it
/// is.
String? _instructions(
  CatalogApi catalog,
  ExpressDecompiler decompiler,
  A2uiProtocolVersion version,
) {
  final String? instructions = catalog.instructions;
  if (instructions == null || instructions.trim().isEmpty) return null;
  return instructions.replaceAllMapped(_jsonBlock, (Match match) {
    final String? express = _express(match[1]!, decompiler, version);
    return express == null ? match[0]! : '```\n<a2ui>\n$express\n</a2ui>\n```';
  });
}

/// A fenced JSON code block, and its content.
final RegExp _jsonBlock = RegExp(r'```json[ \t]*\n([\s\S]*?)\n```');

/// [json], a message or a list of messages of [version], as Express, or null
/// if it is not one or Express cannot write it.
String? _express(
  String json,
  ExpressDecompiler decompiler,
  A2uiProtocolVersion version,
) {
  final Object? decoded;
  try {
    decoded = jsonDecode(json);
  } on FormatException {
    return null;
  }
  final List<Object?> items = decoded is List ? decoded : [decoded];
  if (items.isEmpty || !items.every((i) => i is Map<String, Object?>)) {
    return null;
  }
  try {
    return decompiler.decompile(
      AgentToRendererMessage.parseAll(
        items.cast<Map<String, Object?>>(),
        protocolVersion: version,
      ).messages,
    );
  } on A2uiError {
    return null;
  }
}

const String _commonPropertiesIntro =
    'Properties shared across components (listed in component signatures '
    'below when supported; component-specific notes override these):';

typedef _ComponentSignatureEntry = ({
  String name,
  String? description,
  List<String> arguments,
  List<(String, String)> propDetails,
  Set<String> undocumentedProps,
  bool isCheckable,
});

Map<String, String> _selectCommonPropertyDetails(
  List<_ComponentSignatureEntry> entries,
) {
  final int total = entries.length;
  if (total < 2) return const {};
  final countsByProp = <String, Map<String, int>>{};
  final undocumentedProps = <String>{};
  for (final entry in entries) {
    undocumentedProps.addAll(entry.undocumentedProps);
    for (final (String propName, String detail) in entry.propDetails) {
      final Map<String, int> detailCounts = countsByProp.putIfAbsent(
        propName,
        () => <String, int>{},
      );
      detailCounts[detail] = (detailCounts[detail] ?? 0) + 1;
    }
  }
  final promoted = <String, String>{};
  final List<String> sortedNames = countsByProp.keys.toList()..sort();
  for (final propName in sortedNames) {
    if (undocumentedProps.contains(propName)) continue;
    for (final MapEntry<String, int> item in countsByProp[propName]!.entries) {
      if (item.value * 2 > total) {
        promoted[propName] = item.key;
        break;
      }
    }
  }
  return promoted;
}

String _catalogSection(
  CatalogSchemaHelper helper,
  String heading, {
  String? instructions,
}) {
  final ({List<String> commonDetails, String signatures}) components =
      _componentSignatures(helper);
  final buffer = StringBuffer();
  if (components.commonDetails.isNotEmpty) {
    buffer.write(
      '$heading Common Component Properties\n\n'
      '$_commonPropertiesIntro\n'
      '${components.commonDetails.join('\n')}\n\n',
    );
  }
  buffer.write(
    '$heading Positional Component Signatures\n\n'
    'Use these exact positional signatures to instantiate components. Do not '
    'output property keys:\n'
    '${components.signatures}\n\n'
    '$heading Positional Function Signatures\n\n'
    'Use these exact positional signatures to instantiate check rules or '
    'logic functions:\n'
    '${_functionSignatures(helper)}',
  );
  if (instructions != null) {
    buffer.write('\n\n$heading Catalog Instructions\n\n$instructions');
  }
  return buffer.toString();
}

({List<String> commonDetails, String signatures}) _componentSignatures(
  CatalogSchemaHelper helper,
) {
  final bool isV1 =
      helper.catalog.protocolVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ??
      false;
  final pathKey = isV1 ? '@path' : 'path';
  final callKey = isV1 ? '@call' : 'call';
  final entries = <_ComponentSignatureEntry>[];
  for (final String name in helper.catalog.components.keys.toList()..sort()) {
    final bool isCanonical = helper.isCanonicalComponent(name);
    final List<String> required = helper.requiredProperties(name);
    final arguments = <String>[];
    final propDetails = <(String, String)>[];
    final undocumentedProps = <String>{};
    for (final String property in helper.properties(name)) {
      final ParameterDefinition? paramDef = helper.parameterDefinition(
        name,
        property,
      );
      final Map<String, Object?>? schema = isCanonical
          ? null
          : helper.propertySchema(name, property);
      final optional = required.contains(property) ? '' : '?';
      final bool useCanonicalParam =
          paramDef != null &&
          (isCanonical ||
              schema == null ||
              !_isUnstructuredFallback(paramDef.type, schema, helper));
      final annotation = useCanonicalParam
          ? (helper.isTypeComponentId(paramDef.type)
                ? ' (component ID)'
                : helper.isTypeAction(paramDef.type)
                ? ' (action)'
                : helper.typeAllowsBinding(paramDef.type)
                ? ''
                : ' (static)')
          : (isComponentId(schema)
                ? ' (component ID)'
                : isAction(schema)
                ? ' (action)'
                : allowsBinding(schema, pathKey: pathKey)
                ? ''
                : ' (static)');
      arguments.add('$property$optional$annotation');
      final String? detail = useCanonicalParam
          ? _canonicalPropertyDetail(property, paramDef, helper)
          : _propertyDetail(
              property,
              schema,
              pathKey: pathKey,
              callKey: callKey,
            );
      if (detail != null) {
        propDetails.add((property, detail));
      } else {
        undocumentedProps.add(property);
      }
    }
    final bool checkable = helper.isCheckable(name);
    if (checkable) {
      arguments.add('checks?');
    }
    entries.add((
      name: name,
      description: helper.componentDescription(name),
      arguments: arguments,
      propDetails: propDetails,
      undocumentedProps: undocumentedProps,
      isCheckable: checkable,
    ));
  }

  final Map<String, String> commonMap = _selectCommonPropertyDetails(entries);
  final signatures = <String>[];
  for (final entry in entries) {
    final signature = StringBuffer(
      '• ${entry.name}(${entry.arguments.join(', ')})',
    );
    if (entry.description case final String description) {
      signature.write('\n  - Description: ${_indent(description)}');
    }
    for (final (String propName, String detail) in entry.propDetails) {
      if (commonMap[propName] != detail) {
        signature.write('\n$detail');
      }
    }
    if (entry.isCheckable) {
      signature.write(
        '\n  - checks: Validation checks on the value, '
        'e.g. [?required, ?email].',
      );
    }
    signatures.add(signature.toString());
  }
  return (
    commonDetails: commonMap.values.toList(),
    signatures: signatures.join('\n'),
  );
}

/// Returns `true` when [type] is or contains an internal raw-schema fallback or
/// a legacy inline wire-envelope object (e.g. a locally flattened `DataBinding`
/// or `Action` object schema without `$ref`).
bool _isUnstructuredFallback(
  TypeDefinition type,
  Map<String, Object?> schema,
  CatalogSchemaHelper helper,
) {
  if (_typeHasFallbackOrFlattenedEnvelope(
    type,
    helper,
    Set<Object>.identity(),
  )) {
    return true;
  }
  return _containsFlattenedEnvelope(schema, Set<Object>.identity());
}

bool _typeHasFallbackOrFlattenedEnvelope(
  TypeDefinition type,
  CatalogSchemaHelper helper,
  Set<Object> visited,
) {
  final TypeDefinition resolved = helper.resolveType(type);
  if (!visited.add(resolved)) return false;
  switch (resolved) {
    case StringType() ||
        NumberType() ||
        IntegerType() ||
        BooleanType() ||
        EnumType() ||
        ConstType() ||
        AnyType() ||
        DataBindingType() ||
        FunctionCallType() ||
        ChildType() ||
        ChildListType() ||
        ActionType() ||
        CheckRuleType() ||
        AccessibilityType():
      return false;
    case RefType():
      // Unresolved ref (cycle or missing def).
      return true;
    case ObjectType(:final properties):
      if (properties.length == 1) {
        final String key = properties.single.name;
        if (key == '@path' ||
            key == 'path' ||
            key == 'event' ||
            key == 'functionCall') {
          return true;
        }
      }
      final Set<String> names = {for (final p in properties) p.name};
      if (names.contains('@call') ||
          (names.contains('call') && names.contains('args'))) {
        return true;
      }
      return properties.any(
        (p) => _typeHasFallbackOrFlattenedEnvelope(p.type, helper, visited),
      );
    case ArrayType(:final items):
      return items != null &&
          _typeHasFallbackOrFlattenedEnvelope(items, helper, visited);
    case UnionType(:final variants):
      return variants.any(
        (v) => _typeHasFallbackOrFlattenedEnvelope(v, helper, visited),
      );
    case RawJsonSchemaType():
      return true;
  }
}

bool _containsFlattenedEnvelope(
  Map<String, Object?> schema,
  Set<Object> visited,
) {
  if (!visited.add(schema)) return false;
  if (schema['properties'] case final Map<Object?, Object?> props) {
    if (props.length == 1 &&
        (props.containsKey('@path') ||
            props.containsKey('path') ||
            props.containsKey('event') ||
            props.containsKey('functionCall'))) {
      return true;
    }
    if (props.containsKey('@call') ||
        (props.containsKey('call') && props.containsKey('args'))) {
      return true;
    }
  }
  for (final key in const ['oneOf', 'anyOf', 'allOf']) {
    if (schema[key] case final List<Object?> branches) {
      for (final b in branches) {
        if (b is Map<Object?, Object?> &&
            _containsFlattenedEnvelope(b.cast<String, Object?>(), visited)) {
          return true;
        }
      }
    }
  }
  return false;
}

/// Formats property documentation directly from a canonical
/// [ParameterDefinition] without scraping JSON Schema wire envelopes.
String? _canonicalPropertyDetail(
  String property,
  ParameterDefinition param,
  CatalogSchemaHelper helper,
) {
  final TypeDefinition resolved = helper.resolveType(param.type);
  final String? description = param.description ?? resolved.description;
  final List<Object>? enumValues = helper.typeEnumValues(param.type);
  final parts = <String>[
    ?description,
    if (enumValues != null)
      "Must be one of: ${enumValues.map((v) => "'$v'").join(', ')}",
  ];
  final ({bool isArray, List<ParameterDefinition> properties})? structured =
      enumValues == null ? helper.structuredTypeProperties(param.type) : null;
  if (parts.isEmpty && structured == null) return null;
  final line = StringBuffer('  - $property: ${parts.join(' ')}');
  if (structured != null) {
    final String heading = switch ((structured.isArray, parts.isEmpty)) {
      (false, true) => 'Map with keys:',
      (false, false) => '\n    Map keys:',
      (true, true) => 'List of maps with keys:',
      (true, false) => '\n    List of maps keys:',
    };
    final String renderedKeys = [
      for (final ParameterDefinition child in structured.properties)
        if (child.description ?? helper.resolveType(child.type).description
            case final String desc)
          '    * ${child.name} - $desc'
        else
          '    * ${child.name}',
    ].join('\n');
    line.write('$heading\n$renderedKeys');
  }
  return line.toString();
}

const Set<String> _commonTypeDefNames = {
  'ComponentId',
  'DynamicString',
  'DynamicNumber',
  'DynamicBoolean',
  'DynamicStringList',
  'DynamicValue',
  'DataBinding',
  'FunctionCall',
  'ChildList',
  'Action',
  'CheckRule',
  'AccessibilityAttributes',
  'Child',
  'FunctionCommon',
  'IndexSystemFunction',
  'Surface',
  'CallId',
  'FunctionResponse',
  'Extensions',
  'ComponentCommon',
  'ComponentCommonMetadata',
  'Checkable',
};

bool _isCommonTypeRef(Map<Object?, Object?> schema) {
  final Object? ref = schema[r'$ref'] ?? schema['commonTypesRef'];
  if (ref is! String) return false;
  if (ref.contains('common_types.json#/')) return true;
  if (ref.startsWith(r'#/$defs/') || ref.startsWith('#/definitions/')) {
    final String name = ref.substring(ref.lastIndexOf('/') + 1);
    return _commonTypeDefNames.contains(name);
  }
  return false;
}

typedef _StructuredProperty = ({
  bool isArray,
  Map<Object?, Object?> properties,
});

bool _isSingleKeyEnvelope(
  Map<Object?, Object?> schema,
  String key,
  Object? subSchema,
  String pathKey,
) {
  final Object? required = schema['required'];
  if (required is! List || !required.contains(key)) return false;
  if (key == pathKey) return true;
  if (key == 'event' || key == 'functionCall') {
    return isObjectOrRefSchema(subSchema);
  }
  return false;
}

bool _isFlattenedWireEnvelope(
  Map<Object?, Object?> schema, {
  required String pathKey,
  required String callKey,
}) {
  final Object? rawProps = schema['properties'];
  if (rawProps is! Map) return false;
  final Set<String> keys = rawProps.keys.whereType<String>().toSet();
  if (keys.length == 1 &&
      _isSingleKeyEnvelope(schema, keys.first, rawProps[keys.first], pathKey)) {
    return true;
  }
  final Object? required = schema['required'];
  if (required is! List) return false;
  if (callKey == '@call') {
    if (keys.contains('@call') && required.contains('@call')) return true;
  } else if (keys.contains('call') &&
      (keys.contains('args') || keys.contains('returnType')) &&
      required.contains('call')) {
    return true;
  }
  return keys.length == 2 &&
      keys.contains('componentId') &&
      keys.contains('path') &&
      required.contains('componentId') &&
      required.contains('path');
}

/// Whether [schema] is an A2UI protocol wire envelope (`DataBinding`,
/// `FunctionCall`, `ChildList` template, or `Action` branch) rather than a
/// user-defined map property.
bool _isProtocolWireEnvelope(
  Map<Object?, Object?> schema, {
  required String pathKey,
  required String callKey,
  Set<Object>? visited,
}) {
  if (_isCommonTypeRef(schema)) return true;
  final Set<Object> seen = visited ?? Set<Object>.identity();
  if (!seen.add(schema)) return false;
  final Object? allOf = schema['allOf'];
  if (allOf is List) {
    for (final Object? rawSub in allOf) {
      if (rawSub is Map<Object?, Object?> &&
          _isProtocolWireEnvelope(
            rawSub,
            pathKey: pathKey,
            callKey: callKey,
            visited: seen,
          )) {
        return true;
      }
    }
  }
  return _isFlattenedWireEnvelope(schema, pathKey: pathKey, callKey: callKey);
}

Iterable<Map<Object?, Object?>> _combinatorSubschemas(
  Map<Object?, Object?> schema,
  List<String> keys,
) => [
  for (final key in keys)
    if (schema[key] case final List<Object?> list)
      for (final Object? sub in list)
        if (sub is Map<Object?, Object?>) sub,
];

Map<Object?, Object?>? _directObjectProperties(Map<Object?, Object?> schema) {
  final Object? type = schema['type'];
  if (type != 'object' && type != null) return null;
  final Object? props = schema['properties'];
  return props is Map<Object?, Object?> && props.isNotEmpty ? props : null;
}

Map<Object?, Object?>? _mergeAllOfProperties(
  Map<Object?, Object?> schema,
  List<Object?> allOf,
  Set<Object> seen, {
  required String pathKey,
  required String callKey,
}) {
  final merged = <Object?, Object?>{};
  for (final rawSub in allOf) {
    if (rawSub is Map<Object?, Object?>) {
      final Map<Object?, Object?>? subProps = _resolveObjectProperties(
        rawSub,
        pathKey: pathKey,
        callKey: callKey,
        visited: seen,
      );
      if (subProps != null) merged.addAll(subProps);
    }
  }
  final Object? ownProps = schema['properties'];
  if (ownProps is Map<Object?, Object?>) {
    merged.addAll(ownProps);
  }
  return merged.isNotEmpty ? merged : null;
}

Map<Object?, Object?>? _resolveUnionObjectProperties(
  Map<Object?, Object?> schema,
  Set<Object> seen, {
  required String pathKey,
  required String callKey,
}) {
  for (final Map<Object?, Object?> sub in _combinatorSubschemas(schema, const [
    'oneOf',
    'anyOf',
  ])) {
    final Map<Object?, Object?>? props = _resolveObjectProperties(
      sub,
      pathKey: pathKey,
      callKey: callKey,
      visited: seen,
    );
    if (props != null) return props;
  }
  return null;
}

Map<Object?, Object?>? _resolveObjectProperties(
  Map<Object?, Object?>? schema, {
  required String pathKey,
  required String callKey,
  Set<Object>? visited,
}) {
  if (schema == null) return null;
  final Set<Object> seen = visited ?? Set<Object>.identity();
  if (!seen.add(schema)) return null;
  try {
    if (_isProtocolWireEnvelope(schema, pathKey: pathKey, callKey: callKey)) {
      return null;
    }
    final Object? allOf = schema['allOf'];
    if (allOf is List<Object?>) {
      final Map<Object?, Object?>? merged = _mergeAllOfProperties(
        schema,
        allOf,
        seen,
        pathKey: pathKey,
        callKey: callKey,
      );
      if (merged != null) return merged;
    }
    return _directObjectProperties(schema) ??
        _resolveUnionObjectProperties(
          schema,
          seen,
          pathKey: pathKey,
          callKey: callKey,
        );
  } finally {
    seen.remove(schema);
  }
}

_StructuredProperty? _resolveCombinatorStructured(
  Map<Object?, Object?> schema,
  Set<Object> seen, {
  required String pathKey,
  required String callKey,
}) {
  for (final Map<Object?, Object?> sub in _combinatorSubschemas(schema, const [
    'oneOf',
    'anyOf',
    'allOf',
  ])) {
    final _StructuredProperty? resolved = _resolveStructuredProperty(
      sub,
      pathKey: pathKey,
      callKey: callKey,
      visited: seen,
    );
    if (resolved != null) return resolved;
  }
  return null;
}

_StructuredProperty? _resolveStructuredProperty(
  Map<Object?, Object?>? schema, {
  required String pathKey,
  required String callKey,
  Set<Object>? visited,
}) {
  if (schema == null) return null;
  final Set<Object> seen = visited ?? Set<Object>.identity();
  if (seen.contains(schema) ||
      _isProtocolWireEnvelope(schema, pathKey: pathKey, callKey: callKey)) {
    return null;
  }
  if (schema['allOf'] is List) {
    final Map<Object?, Object?>? objProps = _resolveObjectProperties(
      schema,
      pathKey: pathKey,
      callKey: callKey,
    );
    if (objProps != null) return (isArray: false, properties: objProps);
  }
  seen.add(schema);
  try {
    final Map<Object?, Object?>? directProps = _directObjectProperties(schema);
    if (directProps != null) return (isArray: false, properties: directProps);
    if (schema['type'] == 'array') {
      if (schema['items'] case final Map<Object?, Object?> items) {
        final Map<Object?, Object?>? itemProps = _resolveObjectProperties(
          items,
          pathKey: pathKey,
          callKey: callKey,
        );
        if (itemProps != null) return (isArray: true, properties: itemProps);
      }
    }
    return _resolveCombinatorStructured(
      schema,
      seen,
      pathKey: pathKey,
      callKey: callKey,
    );
  } finally {
    seen.remove(schema);
  }
}

/// What the model needs to know about one property beyond its name.
String? _propertyDetail(
  String property,
  Map<String, Object?>? schema, {
  required String pathKey,
  required String callKey,
}) {
  if (schema == null) return null;
  final List<Object?>? enumValues = enumOf(schema);
  final parts = <String>[
    if (schema['description'] case final String description) description,
    if (enumValues != null)
      "Must be one of: ${enumValues.map((v) => "'$v'").join(', ')}",
  ];
  final _StructuredProperty? structured = enumValues == null
      ? _resolveStructuredProperty(schema, pathKey: pathKey, callKey: callKey)
      : null;
  if (parts.isEmpty && structured == null) return null;
  final line = StringBuffer('  - $property: ${parts.join(' ')}');
  if (structured != null) {
    final String heading = switch ((structured.isArray, parts.isEmpty)) {
      (false, true) => 'Map with keys:',
      (false, false) => '\n    Map keys:',
      (true, true) => 'List of maps with keys:',
      (true, false) => '\n    List of maps keys:',
    };
    line.write('$heading\n${_keys(structured.properties)}');
  }
  return line.toString();
}

String _keys(Map<Object?, Object?> properties) => [
  for (final MapEntry<Object?, Object?> entry in properties.entries)
    switch (entry.value) {
      {'description': final String description} =>
        '    * ${entry.key} - $description',
      _ => '    * ${entry.key}',
    },
].join('\n');

String _functionSignatures(CatalogSchemaHelper helper) =>
    _formatFunctionSignatures(
      helper,
      helper.catalog.functions.keys.toList()..sort(),
    );

/// The system functions of the catalogs' version, such as `@index`, in the
/// same signature format as catalog functions, or an empty string for a
/// version that defines none.
String _systemFunctionSignatures(CatalogSchemaHelper helper) {
  if (helper.systemFunctions.isEmpty) return '';
  final List<String> names = helper.systemFunctions.keys.toList()..sort();
  return '## System Functions\n\n'
      'These functions are defined by the A2UI protocol, not by a catalog. '
      'Call them by their `@` name, like any function, and never add a '
      '`catalogId` to them:\n'
      '${_formatFunctionSignatures(helper, names)}';
}

/// One signature, with its descriptions, for each function in [names].
String _formatFunctionSignatures(
  CatalogSchemaHelper helper,
  List<String> names,
) {
  final signatures = <String>[];
  for (final name in names) {
    final List<String> required = helper.requiredParameters(name);
    final arguments = <String>[];
    final details = <String>[];
    for (final String parameter in helper.parameters(name)) {
      arguments.add('$parameter${required.contains(parameter) ? '' : '?'}');
      if (helper.parameterSchema(name, parameter)?['description']
          case final String description) {
        details.add('  - $parameter: ${_indent(description)}');
      }
    }
    signatures.add(
      [
        '• $name(${arguments.join(', ')})',
        if (helper.functionDescription(name) case final String description)
          '  - Description: ${_indent(description)}',
        ...details,
      ].join('\n'),
    );
  }
  return signatures.join('\n');
}

String _indent(String text) => text.replaceAll('\n', '\n    ');

/// The Express syntax contract, as the Python SDK words it, except that the
/// examples name no real component, so a pruned one never appears.
/// The output contract and the grammar rules for the [allowed] message types,
/// numbered in order.
///
/// A rule is kept if a statement it describes compiles to an allowed type, or
/// if any statement may use it, such as the rule for strings. The rule for
/// standalone function calls names the [callable] functions, and is left out
/// when there are none.
String _rules(
  List<String> allowed, {
  required bool v1,
  required List<String> callable,
}) {
  final bool creates = allowed.contains('createSurface');
  final bool updates = allowed.contains('updateComponents');
  final bool components = creates || updates;
  final bool data = allowed.contains('updateDataModel');
  final rules = <String>[
    if (components) _componentsRule,
    if (creates) _rootRule,
    ..._valueRules,
    if (components) ...(v1 ? _callRulesV1 : _callRulesV0_9),
    if (data) _dataModelRule,
    if (components) _templateRule,
    if (allowed.contains('deleteSurface')) _deleteSurfaceRule,
    if (allowed.contains('callRendererFunction') && callable.isNotEmpty)
      _rendererCallRule(callable),
    if (components) ..._argumentRules,
    if (creates && updates)
      _createAndUpdateSurfaceRule
    else if (creates)
      _createSurfaceRule
    else if (updates)
      _updateSurfaceRule
    else if (data)
      _dataSurfaceRule,
  ];
  final buffer = StringBuffer(_contract);
  for (final (int i, String rule) in rules.indexed) {
    final number = '${i + 1}. ';
    // Continuation lines line up with the text after the number.
    final String body = rule.replaceAll(
      RegExp(r'\n(?!\n)'),
      '\n${' ' * number.length}',
    );
    buffer.write('\n\n$number$body');
  }
  return buffer.toString();
}

const String _contract = '''# A2UI Express DSL Output Contract

When your response includes a user interface, output it using A2UI Express. You may include conversational text around A2UI Express blocks, or reply in plain text when no user interface is needed.

IMPORTANT: You MUST always surround the entire A2UI Express block with the literal sentinel tags `<a2ui>` and `</a2ui>` (always include both the opening and closing tags; do NOT wrap the tags in backticks or replace the opening tag with a markdown code fence such as ```a2ui).

The host compiler will compile your A2UI Express output into the correct JSON envelopes automatically.

## Grammar Rules''';

const String _componentsRule = '''Component constructors can be assigned to variables or nested inline inside parent component arguments:
header = ComponentA(prop1="val1")
root = ComponentB([header, ComponentC("Click", action=Event("submit"))])

Keyword arguments (`param=value`) and positional arguments with `_` placeholders are supported. Use `_` (or keyword arguments on component/function calls) to skip optional positional arguments; never pass `null` as a placeholder.

Variable names MUST start with a letter or underscore, and only contain letters, digits, and underscores.''';

const String _rootRule =
    'The interface tree must have a single entry point assigned to the '
    "reserved variable 'root'.";

const List<String> _valueRules = [
  r'''Primitives:
- Strings: Quoted with `"` or `"""`. Support for `\n`, `\t`, `\\`, and `\"` escapes.
  Raw Strings: Prefaced by `r` (e.g., `r"..."` or `r"""..."""`), with no escape processing.
  For code or long multi-line text, write a raw triple-quoted string inline as the argument. Nothing inside it is escaped, and it must never contain `"""` or end with `"` (use a standard `"""..."""` string with `\"` and `\\` escapes instead):
  snippet = ComponentA(r"""if (ok) {
    log("saved\n");
  }""")
- Numbers: write as integers or decimals, e.g., 42
- Booleans: write true or false
- Null values: write null
- Dates & Times: Values for date-time inputs (e.g. in DateTimeInput) must strictly use RFC 3339 format with a timezone offset (e.g. "2026-03-14T00:00:00Z").''',
  'Lists: represent as arrays, e.g., [child1, child2].',
  'Maps: represent as key-value blocks, e.g., {title: "Overview", child: '
      'contentCol}. Map keys are always literal strings (dynamic variable '
      'resolution is not supported for keys).',
  r'''Data bindings: prefix absolute paths in the data model with '$', e.g., $/user/firstName.
Prefix relative list scopes with '$', e.g., $firstName.
A lone '$' represents an empty relative path which resolves to the root of the current context (e.g. inside a template, representing the entire item itself).''',
];

const List<String> _callRulesV0_9 = [
  _validationRule,
  _actionEventsRuleV0_9,
  _nestedFunctionsRule,
];

const List<String> _callRulesV1 = [
  _validationRule,
  _actionEventsRuleV1,
  _nestedFunctionsRule,
];

const String _validationRule =
    r'''Logic and validation: prefix client check rules with '?', e.g., ?required or ?regex("^[0-9]{5}$"). To specify a custom error message for validation failures, append it as an extra string argument, e.g. ?regex("^[0-9]{5}$", "Postal code must be 5 digits"). Use `_` to skip optional positional arguments before the message (never pass `null`).''';

const String _actionEventsRuleV0_9 =
    r'''Action events: represent server-side actions using the Event helper:
Event("save_deal", {rep: $/form/rep})''';

const String _actionEventsRuleV1 = r'''Action events: represent server-side actions using the Event helper, `Event(name, context?, userMessage=...)`:
Event("save_deal", {rep: $/form/rep})
Event("reply", userMessage="Replying now")
Event("save_deal", {rep: $/form/rep}, userMessage=$/form/summary)
The context map is optional. Pass `userMessage=` as a keyword argument (a string, `$path` binding, or function call) to set the message shown on the user's behalf when the event fires.''';

const String _nestedFunctionsRule =
    'Nested functions: call client functions directly using catalog '
    'signatures, for example myFunction("value").';

const String _dataModelRule =
    r'Data model population: Assign a value directly to an absolute data path (e.g. $/path/to/key = "value") to populate or initialize values inside the shared dataModel. The value can be a primitive, array, or map.';

const String _templateRule = r'''Dynamic list templates: If a component expects a template child list, represent it using the _template helper:
_template($/path/to/list, itemTemplate)
And define the template component variable on another line, utilizing relative path references prefixed with $:
itemTemplate = Image($url)''';

const String _deleteSurfaceRule = '''To delete a user interface surface, output the standalone `deleteSurface(surfaceId)` command (no variable assignment):
deleteSurface("dashboard-surface-1")''';

String _rendererCallRule(List<String> callable) =>
    '''To have the renderer run a function right away, output the call as a standalone command (no variable assignment):
${callable.first}(...)
Only these functions can be called this way: ${callable.map((f) => '`$f`').join(', ')}.''';

const List<String> _argumentRules = [
  "Static properties: Arguments annotated with '(static)' in the "
      'signatures below MUST be defined as literal values or arrays inline. '
      r'You CANNOT use a dynamic data binding path (prefixed by $) for these '
      'arguments.',
  '''Required actions: Parameters named 'action' (or annotated in component signatures) are strictly required. You must pass a valid Event (e.g. Event("click")) or function call. If no specific action is described in the user request, you must provide a dummy click event like Event("click") instead of passing null or omitting the parameter.''',
];

const String _createAndUpdateSurfaceRule = '''Surface targeting: Output `surface(surfaceId)` to target a surface. A scope that defines `root` creates a new surface; to update an existing surface (including `root`), pass `update=true`:
surface("dashboard-surface-1")
root = ComponentB(...)
# Update an existing surface:
surface("dashboard-surface-1", update=true)
root = ...''';

const String _createSurfaceRule = '''Surface targeting: Output `surface(surfaceId)` to target a surface. A scope that defines `root` creates a new surface:
surface("dashboard-surface-1")
root = ComponentB(...)''';

const String _updateSurfaceRule = '''Surface targeting: Output `surface(surfaceId, update=true)` to update an existing surface (including `root`), or `surface(surfaceId)` when updating components without defining `root`:
surface("dashboard-surface-1", update=true)''';

const String _dataSurfaceRule = '''Surface targeting: Output `surface(surfaceId)` to specify or target a user interface surface:
surface("dashboard-surface-1")''';
