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

import '../../analyzer/types.dart';

const pythonKeywords = {
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
};

/// Attributes and methods of Pydantic's `BaseModel` that must not be shadowed
/// by emitted field or parameter names without disambiguation.
const pydanticReservedNames = {
  'copy',
  'dict',
  'json',
  'model_config',
  'model_construct',
  'model_copy',
  'model_dump',
  'model_dump_json',
  'model_extra',
  'model_fields',
  'model_fields_set',
  'model_post_init',
  'model_validate',
  'model_validate_json',
  'model_validate_strings',
  'schema',
  'validate',
};

String sanitizeIdent(String name) {
  if (pythonKeywords.contains(name) || pydanticReservedNames.contains(name)) {
    return '${name}_';
  }
  return name;
}

String toSnakeCase(String name) {
  final String snake = name
      .replaceAll('-', '_')
      .replaceAllMapped(
        RegExp(r'([a-z0-9])([A-Z])'),
        (Match m) => '${m[1]}_${m[2]}',
      )
      .toLowerCase();
  if (pythonKeywords.contains(snake) || pydanticReservedNames.contains(snake)) {
    return '${snake}_';
  }
  return snake;
}

String typeToPython(TypeDescriptor desc) {
  switch (desc) {
    case PrimitiveType(:final PrimitiveKind primitive):
      switch (primitive) {
        case PrimitiveKind.string:
          return 'str';
        case PrimitiveKind.integer:
          return 'int';
        case PrimitiveKind.float:
          return 'float';
        case PrimitiveKind.boolean:
          return 'bool';
        case PrimitiveKind.any:
          return 'Any';
      }
    case EnumType(:final String name):
      return name;
    case ComponentRefType():
      return 'Child';
    case ComponentListType():
      return 'ChildList';
    case AccessibilityType():
      return 'AccessibilityAttributes';
    case ObjectModelType(:final String name):
      return name;
    case DynamicType(:final TypeDescriptor inner):
      final String? canonical = _canonicalDynamicType(inner);
      if (canonical != null) return canonical;
      if (inner is UnionType) {
        return _dynamicUnionToPython(inner.options);
      }
      return '${typeToPython(inner)} | DataBinding | NonVoidFunctionCall';
    case ActionType():
      return 'Action';
    case DataBindingType():
      return 'DataBinding';
    case FunctionCallType():
      return 'FunctionCall';
    case CheckRuleType():
      return 'CheckRule';
    case ListType(:final TypeDescriptor elementType):
      return 'Sequence[${typeToPython(elementType)}]';
    case MapType(:final TypeDescriptor valueType):
      return 'Mapping[str, ${typeToPython(valueType)}]';
    case UnionType(:final List<TypeDescriptor> options):
      return options.map(typeToPython).join(' | ');
  }
}

String? _canonicalDynamicType(TypeDescriptor inner) => switch (inner) {
  PrimitiveType(primitive: PrimitiveKind.string) => 'DynamicString',
  PrimitiveType(primitive: PrimitiveKind.float) ||
  PrimitiveType(primitive: PrimitiveKind.integer) => 'DynamicNumber',
  PrimitiveType(primitive: PrimitiveKind.boolean) => 'DynamicBoolean',
  PrimitiveType(primitive: PrimitiveKind.any) => 'DynamicValue',
  ListType(elementType: PrimitiveType(primitive: PrimitiveKind.string)) =>
    'DynamicStringList',
  ListType(elementType: PrimitiveType(primitive: PrimitiveKind.any)) =>
    'DynamicArray',
  _ => null,
};

String _dynamicUnionToPython(List<TypeDescriptor> options) {
  final parts = <String>[];
  var hasCanonical = false;
  var hasFallback = false;

  void visit(TypeDescriptor opt) {
    if (opt is UnionType) {
      for (final TypeDescriptor nested in opt.options) {
        visit(nested);
      }
      return;
    }
    if (opt is DynamicType) {
      visit(opt.inner);
      return;
    }
    final String? canonical = _canonicalDynamicType(opt);
    if (canonical != null) {
      hasCanonical = true;
      if (!parts.contains(canonical)) parts.add(canonical);
    } else {
      hasFallback = true;
      final String mapped = typeToPython(opt);
      if (!parts.contains(mapped)) parts.add(mapped);
    }
  }

  for (final opt in options) {
    visit(opt);
  }
  if (hasFallback) {
    if (!hasCanonical) parts.add('DataBinding');
    parts.add('NonVoidFunctionCall');
  }
  return parts.join(' | ');
}
