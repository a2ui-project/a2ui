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

import 'package:json_schema_builder/json_schema_builder.dart';

const String _commonTypesUri = 'common_types.json#/\$defs';

/// Marks [schema] as mirroring the common type [name] through
/// `commonTypesRef` metadata, which is how a hand-built catalog tells
/// `Catalog.refMap` and the prompt generators which shared type a property
/// uses.
Schema _withRef(Schema schema, String name) => Schema.fromMap(<String, Object?>{
  ...schema.value,
  'commonTypesRef': '$_commonTypesUri/$name',
});

/// Dart builders for the v0.9 `common_types.json` definitions.
///
/// Each schema carries `commonTypesRef` metadata naming the definition it
/// mirrors. [CommonSchemasV1] holds the v1.0 shapes.
///
/// These describe what a v0.9 message may carry. `functionCall.returnType`
/// therefore accepts only the seven v0.9 return types: v1.0 function calls
/// carry no `returnType` on the wire, and the v1.0 return-type enum (which
/// adds `validationResult`) belongs to the catalog definition, not to the
/// common types. `A2uiReturnType` is the API-level counterpart and is not
/// gated by version.
class CommonSchemas {
  static final Schema dataBinding = _withRef(
    Schema.object(
      description: 'A JSON Pointer path to a value in the data model.',
      properties: {
        'path': Schema.string(
          description: 'A JSON Pointer path to a value in the data model.',
        ),
      },
      required: ['path'],
    ),
    'DataBinding',
  );

  static final Schema functionCall = _withRef(
    Schema.object(
      description: 'Invokes a named function on the client.',
      properties: {
        'call': Schema.string(description: 'The name of the function to call.'),
        'args': Schema.object(
          description: 'Arguments passed to the function.',
          additionalProperties: true,
        ),
        'returnType': Schema.string(
          description: 'The expected return type of the function call.',
          enumValues: [
            'string',
            'number',
            'boolean',
            'array',
            'object',
            'any',
            'void',
          ],
        ),
      },
      required: ['call'],
    ),
    'FunctionCall',
  );

  static final Schema dynamicString = _withRef(
    Schema.combined(
      description:
          'Represents a string that can be static, bound, or computed.',
      anyOf: [Schema.string(), dataBinding, functionCall],
    ),
    'DynamicString',
  );

  static final Schema dynamicBoolean = _withRef(
    Schema.combined(
      description: 'A boolean value that can be static, bound, or computed.',
      anyOf: [Schema.boolean(), dataBinding, functionCall],
    ),
    'DynamicBoolean',
  );

  static final Schema componentId = _withRef(
    Schema.string(description: 'The unique identifier for a component.'),
    'ComponentId',
  );

  static final Schema childList = _withRef(
    Schema.combined(
      description: 'A component id or list of child component ids.',
      anyOf: [
        Schema.list(items: componentId),
        Schema.object(
          properties: {'componentId': componentId, 'path': Schema.string()},
          required: ['componentId', 'path'],
        ),
      ],
    ),
    'ChildList',
  );

  static final Schema action = _withRef(
    Schema.combined(
      description: 'An event or function call to execute.',
      anyOf: [
        Schema.object(
          properties: {
            'event': Schema.object(
              properties: {
                'name': Schema.string(),
                'context': Schema.object(additionalProperties: true),
              },
              required: ['name'],
            ),
          },
          required: ['event'],
        ),
        Schema.object(
          properties: {'functionCall': functionCall},
          required: ['functionCall'],
        ),
      ],
    ),
    'Action',
  );

  static final Schema checkable = _withRef(
    Schema.object(
      description: 'Validation checks to perform on this component.',
      properties: {
        'checks': Schema.list(
          items: Schema.object(
            properties: {
              'condition': dynamicBoolean,
              'message': Schema.string(),
            },
            required: ['condition', 'message'],
          ),
        ),
      },
    ),
    'Checkable',
  );

  static final Schema dynamicNumber = _withRef(
    Schema.combined(
      description: 'A number value',
      anyOf: [Schema.number(), dataBinding, functionCall],
    ),
    'DynamicNumber',
  );

  static final Schema dynamicStringList = _withRef(
    Schema.combined(
      description: 'A list of strings',
      anyOf: [
        Schema.list(items: Schema.string()),
        dataBinding,
        functionCall,
      ],
    ),
    'DynamicStringList',
  );

  static final Schema dynamicValue = _withRef(
    Schema.combined(
      description: 'Any value',
      anyOf: [
        Schema.string(),
        Schema.number(),
        Schema.boolean(),
        Schema.list(),
        dataBinding,
        functionCall,
      ],
    ),
    'DynamicValue',
  );

  static final Schema accessibilityAttributes = _withRef(
    Schema.object(
      properties: {'label': dynamicString, 'description': dynamicString},
    ),
    'AccessibilityAttributes',
  );

  static final Schema checkRule = _withRef(
    Schema.object(
      properties: {'condition': dynamicBoolean, 'message': Schema.string()},
      required: ['condition', 'message'],
      additionalProperties: false,
    ),
    'CheckRule',
  );

  static final Schema componentCommon = _withRef(
    Schema.object(
      properties: {'id': componentId, 'accessibility': accessibilityAttributes},
      required: ['id'],
    ),
    'ComponentCommon',
  );
}

/// Dart builders for the v1.0 `common_types.json` definitions.
///
/// v1.0 marks data bindings and function calls with the reserved `@path` and
/// `@call` keys, so these differ from [CommonSchemas] wherever a value may be
/// dynamic. A literal object in a [dynamicValue] may not use any other key
/// starting with a single `@`; such keys are reserved for protocol directives
/// and must be escaped as `@@`.
class CommonSchemasV1 {
  static final Schema dataBinding = _withRef(
    Schema.object(
      description: 'A JSON Pointer path to a value in the data model.',
      properties: {
        '@path': Schema.string(
          description: 'A JSON Pointer path to a value in the data model.',
        ),
      },
      required: ['@path'],
      additionalProperties: false,
    ),
    'DataBinding',
  );

  static final Schema functionCall = _withRef(
    Schema.object(
      description: 'Invokes a named function.',
      properties: {
        '@call': Schema.string(
          description: 'The name of the function to call.',
        ),
        'args': Schema.object(
          description: 'Arguments passed to the function.',
          additionalProperties: true,
        ),
        'catalogId': Schema.string(
          description:
              'The catalog ID for this function, overriding any '
              'surface-level default catalogId.',
        ),
      },
      required: ['@call'],
    ),
    'FunctionCall',
  );

  static final Schema dynamicString = _withRef(
    Schema.combined(
      description: 'Represents a string',
      oneOf: [Schema.string(), dataBinding, functionCall],
    ),
    'DynamicString',
  );

  static final Schema dynamicNumber = _withRef(
    Schema.combined(
      description: 'A number value',
      oneOf: [Schema.number(), dataBinding, functionCall],
    ),
    'DynamicNumber',
  );

  static final Schema dynamicBoolean = _withRef(
    Schema.combined(
      description: 'A boolean value',
      oneOf: [Schema.boolean(), dataBinding, functionCall],
    ),
    'DynamicBoolean',
  );

  static final Schema dynamicStringList = _withRef(
    Schema.combined(
      description: 'A list of strings',
      oneOf: [
        Schema.list(items: Schema.string()),
        dataBinding,
        functionCall,
      ],
    ),
    'DynamicStringList',
  );

  /// A literal, a data binding, or a function call returning any type.
  ///
  /// The literal-object alternative rejects reserved single-`@` keys and any
  /// object carrying `@path` or `@call`, so exactly one alternative matches.
  static final Schema dynamicValue = _withRef(
    Schema.combined(
      description: 'Any value',
      oneOf: [
        Schema.string(),
        Schema.number(),
        Schema.boolean(),
        Schema.list(),
        Schema.fromMap(<String, Object?>{
          'type': 'object',
          'propertyNames': <String, Object?>{
            'not': <String, Object?>{'pattern': r'^@([^@]|$)'},
          },
          'not': <String, Object?>{
            'anyOf': <Object?>[
              <String, Object?>{
                'required': <Object?>['@path'],
              },
              <String, Object?>{
                'required': <Object?>['@call'],
              },
            ],
          },
        }),
        dataBinding,
        functionCall,
      ],
    ),
    'DynamicValue',
  );

  static final Schema accessibilityAttributes = _withRef(
    Schema.object(
      properties: {
        'label': dynamicString,
        'description': dynamicString,
        'live': Schema.string(enumValues: ['off', 'polite', 'assertive']),
        'hidden': dynamicBoolean,
      },
      additionalProperties: false,
    ),
    'AccessibilityAttributes',
  );

  static final Schema checkRule = _withRef(
    Schema.object(
      properties: {
        'condition': Schema.combined(oneOf: [dataBinding, functionCall]),
        'message': Schema.string(),
      },
      required: ['condition'],
      additionalProperties: false,
    ),
    'CheckRule',
  );

  /// The unique identifier for a component within a surface.
  ///
  /// Omits the spec's UAX #31 `pattern`
  /// (`^[\p{XID_Start}_][\p{XID_Continue}]*$`) because `json_schema_builder`
  /// does not compile `\p{...}` in Unicode mode; `PayloadValidator` and
  /// `MessageProcessor` enforce UAX #31 directly in Dart.
  ///
  /// For single-child component slots in hand-built v1.0 catalogs, prefer
  /// [child], which mirrors `common_types.json#/$defs/Child`.
  static final Schema componentId = _withRef(
    Schema.string(
      description:
          'The unique identifier for a component, used for both definitions '
          'and references within the same surface.',
    ),
    'ComponentId',
  );

  /// A reference to a single child component within a surface.
  ///
  /// Mirrors `common_types.json#/$defs/Child` for single-child slots (see also
  /// [componentId] and [childList]). Like [componentId], omits the spec's
  /// UAX #31 `pattern` because `json_schema_builder` does not compile `\p{...}`
  /// in Unicode mode; `PayloadValidator` and `MessageProcessor` enforce UAX #31
  /// directly in Dart.
  static final Schema child = _withRef(
    Schema.string(description: 'A reference to a single child component ID.'),
    'Child',
  );

  /// A static list of child component ids or a data-model list template.
  static final Schema childList = _withRef(
    Schema.combined(
      oneOf: [
        Schema.list(
          description: 'A static list of child component IDs.',
          items: componentId,
        ),
        Schema.object(
          description:
              'A template for generating a dynamic list of children from a '
              'data model list. The `componentId` is the component to use as '
              'a template.',
          properties: {
            'componentId': componentId,
            'path': Schema.string(
              description:
                  'The path to the list of component property objects in the '
                  'data model.',
            ),
          },
          required: ['componentId', 'path'],
          additionalProperties: false,
        ),
      ],
    ),
    'ChildList',
  );

  /// An interaction handler that dispatches an event or invokes a function.
  static final Schema action = _withRef(
    Schema.combined(
      description:
          'Defines an interaction handler that can either trigger an '
          'agent-side event or execute a local renderer-side function.',
      oneOf: [
        Schema.object(
          description: 'Triggers an agent-side event.',
          properties: {
            'event': Schema.object(
              description: 'The event to dispatch to the agent.',
              properties: {
                'name': Schema.string(
                  description:
                      'The name of the action to be dispatched to the agent.',
                ),
                'userMessage': Schema.fromMap(<String, Object?>{
                  ...dynamicString.value,
                  'description':
                      'An optional human-readable message describing the '
                      'action performed by the user, resolved by the '
                      'renderer and included in the outbound action message.',
                }),
                'context': Schema.fromMap(<String, Object?>{
                  'type': 'object',
                  'description':
                      'A JSON object containing the key-value pairs for the '
                      'action context. Values can be literals or paths. Use '
                      'literal values unless the value must be dynamically '
                      'bound to the data model. Do NOT use paths for static '
                      'IDs.',
                  'additionalProperties': dynamicValue.value,
                }),
              },
              required: ['name'],
              additionalProperties: false,
            ),
          },
          required: ['event'],
          additionalProperties: false,
        ),
        Schema.object(
          description: 'Executes a renderer or agent-side function.',
          properties: {'functionCall': functionCall},
          required: ['functionCall'],
          additionalProperties: false,
        ),
      ],
    ),
    'Action',
  );

  static final Schema componentCommon = _withRef(
    Schema.object(
      properties: {
        'id': componentId,
        '@catalogId': Schema.string(),
        '@accessibility': accessibilityAttributes,
        '@metadata': Schema.object(
          properties: {'extensions': Schema.object(additionalProperties: true)},
          additionalProperties: false,
        ),
      },
      required: ['id'],
    ),
    'ComponentCommon',
  );
}
