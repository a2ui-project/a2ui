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
import 'package:meta/meta.dart';

import '../core/catalog.dart';
import '../model/canonical_validator.dart';
import '../model/catalog_model.dart';
import '../model/type_definition.dart';
import '../primitives/common_types_documents.dart' as documents;
import '../primitives/errors.dart';
import '../primitives/protocol_version.dart';
import '../primitives/semver.dart';
import '../primitives/uax31.dart';
import 'component_graph.dart' show maxFunctionCallArgs;
import 'component_refs.dart';
import 'nested_calls.dart';
import 'schema_resolution.dart';
import 'validation_config.dart';

/// The component keys that belong to the envelope rather than to the
/// component's own properties, in v0.9.
const List<String> _v0_9EnvelopeKeys = ['id', 'component'];

/// The envelope keys from v1.0 checked against `ComponentCommon` / `Checkable`
/// rather than dropped, unless the component's own schema declares them.
///
/// `metadata` restates `ComponentCommon/properties/metadata` instead of
/// referencing it: `Extensions` constrains its keys with a `\p{XID_Start}`
/// pattern that `json_schema_builder` does not compile in Unicode mode, so
/// every key would fail. [PayloadValidator.validateComponent] checks those
/// keys against UAX #31 itself.
const Map<String, Map<String, Object?>> _v1CommonEnvelopeTypes = {
  'accessibility': {
    r'$ref': r'common_types.json#/$defs/AccessibilityAttributes',
  },
  'metadata': {
    'type': 'object',
    'properties': {
      'extensions': {'type': 'object'},
    },
    'additionalProperties': false,
  },
  'checks': {
    'type': 'array',
    'items': {r'$ref': r'common_types.json#/$defs/CheckRule'},
  },
};

const List<(String, String)> _v1MixinKeyPairs = [
  ('@catalogId', 'catalogId'),
  ('@metadata', 'metadata'),
  ('@accessibility', 'accessibility'),
  ('@checks', 'checks'),
];

const Set<String> _v1AtEnvelopeKeys = {
  '@catalogId',
  '@metadata',
  '@accessibility',
  '@checks',
};

/// Matches a key reserved for protocol directives from v1.0: a single leading
/// `@`, so `@@name` is an escaped literal key.
final RegExp _reservedKey = RegExp(r'^@([^@]|$)');

/// The reserved keys v1.0 defines.
const Set<String> _reservedDirectives = {'@path', '@call'};

/// Verifies an item in an agent-to-renderer payload.
///
/// Checks one component, one function call, or one theme against one catalog.
///
/// Lives in `a2ui_core` because renderers and agents check that same payload
/// against the same catalogs. Envelopes are v0.9 only: [checkVersion] rejects
/// any other version, or none. The rules for the items themselves follow
/// [Catalog.protocolVersion]: a catalog declaring v1.0 or later is checked
/// with the v1.0 rules (`@path` and `@call`, UAX #31 identifiers, reserved
/// `@` keys, unknown functions forwarded to the agent), and any other catalog
/// with the v0.9 rules.
///
/// A validator is scoped to a single [catalog], and validates a single item
/// against it. It deliberately does not walk a payload: from v1.0 a surface
/// may mix catalogs, because a component and a function call each carry an
/// optional `catalogId` that overrides the surface-level default. Deciding
/// which catalog an item belongs to is therefore a per-item question that only
/// something holding every supported catalog can answer, which is
/// `MessageProcessor`. It resolves the catalog for each item and calls the
/// validator for it, so a payload spanning several catalogs is checked
/// item by item rather than rejected.
///
/// Both sides, agent and renderer, reach it through
/// `MessageProcessor.processMessages`, which checks each message against the
/// surface state it holds. An agent keeps a processor for the session and
/// checks its own output the same way a renderer checks what it receives.
///
/// Every entry point is synchronous. Component schemas reach the validator
/// with their references already inlined by `resolveSchemaRefs`, so schema
/// validation runs through `Schema.validateSync` and never performs I/O. A
/// caller can therefore validate inside a synchronous message-processing path.
class PayloadValidator<C extends ComponentApi, F extends FunctionApi> {
  /// The catalog items are validated against.
  ///
  /// Every component, function call and theme this validator is given is
  /// checked against this catalog. Routing an item to the validator for its
  /// own catalog is the caller's job; see the class comment.
  final Catalog<C, F> catalog;

  /// The protocol version whose envelopes [checkVersion] accepts.
  final A2uiProtocolVersion protocolVersion;

  /// The shared `common_types.json` definitions this validator resolves
  /// against.
  ///
  /// Catalogs state their component properties in terms of these shared types
  /// rather than restating them. Defaults to this package's copy of the
  /// document for [Catalog.protocolVersion] (see [commonTypesFor]); pass a
  /// different document to override it, or an empty map to leave the shared
  /// types unchecked.
  final Map<String, Object?> commonTypesSchema;

  /// Which unknown items pass rather than fail.
  ///
  /// Only [ValidationConfig.allowUnknownElements] applies here; the graph
  /// checks belong to `MessageProcessor`.
  final ValidationConfig config;

  /// Whether [catalog] declares v1.0 or later, selecting the v1.0 rules.
  final bool _v1;

  /// Whether the caller passed a custom [commonTypesSchema] override.
  final bool _hasCustomCommonTypes;

  /// The other protocol version's `common_types.json`, consulted for a type
  /// [commonTypesSchema] lacks; null when the caller overrode the document.
  final Map<String, Object?>? _fallbackCommonTypes;

  late final CanonicalValidator _canonicalValidator = CanonicalValidator(
    types: catalog.canonicalTypes,
    atLeastV1: _v1,
    functions: {
      for (final F fn in catalog.functions.values)
        fn.name: fn.functionDefinition,
    },
  );

  /// [catalog]'s component schemas with their `$ref`s inlined, on first use.
  Map<String, Schema>? _resolvedComponents;

  /// [catalog]'s function argument schemas with their `$ref`s inlined, on
  /// first use.
  Map<String, Schema>? _resolvedFunctions;

  /// The v1.0 envelope schemas with their `$ref`s inlined, on first use.
  Map<String, Schema>? _resolvedEnvelope;

  /// Creates a validator for [catalog].
  ///
  /// [protocolVersion] and [commonTypesSchema] override the defaults derived
  /// from [catalog]; most callers pass neither.
  PayloadValidator({
    required this.catalog,
    A2uiProtocolVersion? protocolVersion,
    Map<String, Object?>? commonTypesSchema,
    this.config = ValidationConfig.strict,
  }) : protocolVersion =
           protocolVersion ??
           catalog.protocolVersion ??
           A2uiProtocolVersion.v0_9,
       _v1 =
           (protocolVersion ?? catalog.protocolVersion)?.isAtLeast(
             A2uiProtocolVersion.v1_0,
           ) ??
           false,
       _hasCustomCommonTypes = commonTypesSchema != null,
       _fallbackCommonTypes = commonTypesSchema == null
           ? commonTypesFor(
               ((protocolVersion ?? catalog.protocolVersion)?.isAtLeast(
                         A2uiProtocolVersion.v1_0,
                       ) ??
                       false)
                   ? A2uiProtocolVersion.v0_9
                   : A2uiProtocolVersion.v1_0,
             )
           : null,
       commonTypesSchema =
           commonTypesSchema ??
           documents.commonTypesForProtocolVersion(
             protocolVersion ?? catalog.protocolVersion,
           );

  /// The `common_types.json` document this package publishes for [version].
  ///
  /// A copy of `specification/<version>/json/common_types.json`, embedded at
  /// build time by `tool/generate_protocol_schemas.dart` so that a package
  /// installed from pub.dev can resolve the shared types without reading the
  /// specification repository. Each call returns a fresh document, so a caller
  /// may edit the result. v0.9.1 publishes the same document as v0.9, so it
  /// shares that copy.
  ///
  /// The same selection backs [Catalog.commonTypesSchema], which the catalog's
  /// reference map and the renderer's binders read, so the validator and the
  /// readers resolve shared types against the same document.
  static Map<String, Object?> commonTypesFor(A2uiProtocolVersion version) =>
      documents.commonTypesForProtocolVersion(version);

  /// Creates a validator for [version].
  ///
  /// Throws [A2uiValidationError] for any version this SDK does not
  /// implement.
  factory PayloadValidator.forVersion(
    Object? version, {
    required Catalog<C, F> catalog,
    Map<String, Object?>? commonTypesSchema,
  }) => PayloadValidator<C, F>(
    catalog: catalog,
    commonTypesSchema: commonTypesSchema,
    protocolVersion: A2uiProtocolVersion.fromJson(version),
  );

  /// Checks the `version` field of one payload envelope.
  ///
  /// A version compatible with [protocolVersion] (see
  /// [isCatalogVersionCompatible]) is accepted, so a v0.9 validator accepts
  /// v0.9.1 envelopes. Returns [protocolVersion], the version whose rules
  /// this validator applies.
  ///
  /// Throws [A2uiValidationError] if the version is missing or is not
  /// compatible with the version this validator accepts.
  A2uiProtocolVersion checkVersion(Map<String, Object?> envelope) {
    final A2uiProtocolVersion version = A2uiProtocolVersion.fromJson(
      envelope['version'],
    );
    if (!isCatalogVersionCompatible(
      version.jsonValue,
      protocolVersion.jsonValue,
    )) {
      throw A2uiValidationError(
        "Payload declares version '${version.jsonValue}' but this validator "
        "accepts only versions compatible with '${protocolVersion.jsonValue}'.",
      );
    }
    return protocolVersion;
  }

  /// Checks one component against [catalog]'s schema for its type.
  ///
  /// The caller decides which catalog the component belongs to; this checks it
  /// against the one catalog this validator holds.
  ///
  /// Envelope keys (`id`, `component` and `catalogId`, plus `accessibility`
  /// and `metadata` from v1.0) are removed before the schema check, from both
  /// the component and the requirements of its schema, so a closed schema
  /// need not list them. From v1.0, `accessibility` and `metadata` are
  /// checked against `ComponentCommon` instead, unless the schema declares
  /// them itself. Every function call nested in the component's properties is
  /// then checked with [validateFunction].
  ///
  /// Error paths are JSON Pointers relative to the component, such as `/id`
  /// or `/action/functionCall`.
  ///
  /// Throws [A2uiValidationError] if the component names no type, names one
  /// the catalog does not declare (unless
  /// [ValidationConfig.allowUnknownElements]), has a malformed id or call, or
  /// does not match its schema. Throws [A2uiCatalogError] if the schema holds
  /// a reference that names nothing.
  void validateComponent(Map<String, Object?> component) {
    component = _jsonMap(component);
    final Object? id = component['id'];
    final String type = _checkComponentHeader(component, id);
    final Set<String> customProps = _v1
        ? catalog.customComponentProperties(type)
        : const <String>{};
    final bool isCheckable = _v1 && catalog.isComponentCheckable(type);
    if (_v1) {
      _checkV1EnvelopeConflicts(component, customProps, id);
      _checkComponentCallEnvelopes(component, customProps, id);
    }
    final C? api = catalog.components[type];
    final bool useCanonical =
        !_hasCustomCommonTypes &&
        api != null &&
        api.hasCanonicalDefinition &&
        !api.definition.containsRawJsonSchema;
    final Schema? schema = useCanonical
        ? null
        : _resolvedComponentSchemas[type];
    final bool exists = useCanonical || schema != null;
    if (!exists && !config.allowUnknownElements) {
      _throwDetail(
        '/component',
        'invalid_value',
        "Catalog '${catalog.id}' declares no component named '$type'.",
      );
    }
    if (_v1 && exists && !isCheckable && component.containsKey('@checks')) {
      _throwDetail(
        '/@checks',
        'extra_forbidden',
        "Component '$id' ($type) does not support '@checks' in catalog "
            "'${catalog.id}'.",
      );
    }

    final Set<String> declared = useCanonical
        ? {
            for (final ParameterDefinition p in api.definition.parameters)
              p.name,
          }
        : schema == null
        ? const {}
        : _declaredProperties(schema.value);
    final bool allowEnvelopeChecks = !exists || isCheckable;
    final List<String> envelopeKeys = _v1
        ? _v1EnvelopeKeysFor(customProps, allowChecks: allowEnvelopeChecks)
        : _v0_9EnvelopeKeys;
    final target = <String, Object?>{
      for (final MapEntry<String, Object?> entry in component.entries)
        if (!envelopeKeys.contains(entry.key)) entry.key: entry.value,
    };
    final Object? componentCatalogId = _v1
        ? (component['@catalogId'] ??
              (customProps.contains('catalogId')
                  ? null
                  : component['catalogId']))
        : null;

    // Calls and reserved keys first, so their errors name the call rather
    // than the alternative of a dynamic type that failed to match.
    _validateNested(
      target,
      '',
      componentId: id,
      componentCatalogId: componentCatalogId,
      rendererCall: true,
    );

    if (!exists) {
      if (_v1) {
        _validateV1EnvelopeFields(
          component,
          customProps,
          id,
          componentCatalogId: componentCatalogId,
          checkable: true,
        );
      }
      return;
    }

    if (useCanonical) {
      _throwOnErrors(
        _canonicalValidator.validateComponentProperties(api.definition, target),
        "Component '$id' does not match the '$type' schema in catalog "
        "'${catalog.id}'",
      );
      _checkUnknownProperties(target, declared, null, id, type);
    } else {
      _throwOnErrors(
        Schema.fromMap(
          _withoutEnvelopeRequirements(schema!.value, envelopeKeys, target),
        ).validateSync(target, strictFormat: true),
        "Component '$id' does not match the '$type' schema in catalog "
        "'${catalog.id}'",
      );
      _checkUnknownProperties(target, declared, schema, id, type);
    }
    if (_v1) {
      _validateV1EnvelopeFields(
        component,
        customProps,
        id,
        componentCatalogId: componentCatalogId,
        checkable: isCheckable,
        useCanonical: useCanonical,
      );
    }
  }

  static List<String> _v1EnvelopeKeysFor(
    Set<String> customProps, {
    required bool allowChecks,
  }) => <String>[
    'id',
    'component',
    '@catalogId',
    if (!customProps.contains('catalogId')) 'catalogId',
    '@metadata',
    if (!customProps.contains('metadata')) 'metadata',
    '@accessibility',
    if (!customProps.contains('accessibility')) 'accessibility',
    if (allowChecks) '@checks',
    if (allowChecks && !customProps.contains('checks')) 'checks',
  ];

  static void _checkV1EnvelopeConflicts(
    Map<String, Object?> component,
    Set<String> customProps,
    Object? id,
  ) {
    for (final (String atKey, String bareKey) in _v1MixinKeyPairs) {
      if (!customProps.contains(bareKey) &&
          component.containsKey(atKey) &&
          component.containsKey(bareKey)) {
        _throwDetail(
          '/$atKey',
          'invalid_value',
          "Component '$id' cannot specify both '$atKey' and legacy "
              "'$bareKey'.",
        );
      }
    }
  }

  static void _checkComponentCallEnvelopes(
    Map<String, Object?> component,
    Set<String> customProps,
    Object? id,
  ) {
    for (final MapEntry<String, Object?> entry in component.entries) {
      if (entry.key == '@metadata' ||
          (entry.key == 'metadata' && !customProps.contains('metadata'))) {
        continue;
      }
      _checkCallEnvelopes(entry.value, id, '/${_escape(entry.key)}');
    }
  }

  String _checkComponentHeader(Map<String, Object?> component, Object? id) {
    if (_v1 && id is String && !isValidUax31Identifier(id)) {
      _throwDetail(
        '/id',
        'invalid_value',
        "Component id '$id' must be a valid UAX #31 identifier",
      );
    }
    final Object? type = component['component'];
    if (type is! String) {
      _throwDetail(
        '/component',
        'missing_field',
        "Component '$id' does not name a component type.",
      );
    }
    if (_v1 && !isValidUax31Identifier(type)) {
      _throwDetail(
        '/component',
        'invalid_value',
        "Component type '$type' must be a valid UAX #31 identifier",
      );
    }
    if (_v1) {
      _checkV1CatalogIdHeader(component, type, id);
    }
    return type;
  }

  void _checkV1CatalogIdHeader(
    Map<String, Object?> component,
    String type,
    Object? id,
  ) {
    if (component.containsKey('@catalogId')) {
      final Object? rawAtCatalog = component['@catalogId'];
      if (rawAtCatalog is! String || rawAtCatalog.isEmpty) {
        _throwDetail(
          '/@catalogId',
          'invalid_value',
          "Component '$id' has an invalid '@catalogId'.",
        );
      }
    }
    if (!catalog.customComponentProperties(type).contains('catalogId') &&
        component.containsKey('catalogId') &&
        component['catalogId'] is! String) {
      // A present legacy bare `catalogId` names a catalog, so null is
      // rejected like any other non-string rather than read as absent.
      _throwDetail(
        '/catalogId',
        'invalid_value',
        "Component '$id' has a non-string 'catalogId'.",
      );
    }
  }

  void _checkUnknownProperties(
    Map<String, Object?> target,
    Set<String> declared,
    Schema? schema,
    Object? id,
    String type,
  ) {
    if (!_v1) {
      for (final String key in target.keys) {
        if (_v1AtEnvelopeKeys.contains(key) && !declared.contains(key)) {
          _throwDetail(
            '/${_escape(key)}',
            'extra_forbidden',
            "Component '$id' ($type) has unknown property '$key' in "
                "catalog '${catalog.id}'.",
          );
        }
      }
    }
    if (config.allowUnknownElements ||
        declared.isEmpty ||
        schema?.value['additionalProperties'] == true) {
      return;
    }
    for (final String key in target.keys) {
      if (!declared.contains(key)) {
        _throwDetail(
          '/${_escape(key)}',
          'extra_forbidden',
          "Component '$id' ($type) has unknown property '$key' in "
              "catalog '${catalog.id}'.",
        );
      }
    }
  }

  void _validateV1EnvelopeFields(
    Map<String, Object?> component,
    Set<String> customProps,
    Object? id, {
    required Object? componentCatalogId,
    required bool checkable,
    bool useCanonical = false,
  }) {
    final fields = <(String, String)>[
      ('@accessibility', 'accessibility'),
      if (!customProps.contains('accessibility'))
        ('accessibility', 'accessibility'),
      ('@metadata', 'metadata'),
      if (!customProps.contains('metadata')) ('metadata', 'metadata'),
      if (checkable) ('@checks', 'checks'),
      if (checkable && !customProps.contains('checks')) ('checks', 'checks'),
    ];
    for (final (String wireKey, String schemaKey) in fields) {
      if (!component.containsKey(wireKey)) continue;
      final Object? value = component[wireKey];
      if (schemaKey == 'accessibility' || schemaKey == 'checks') {
        _validateNested(
          value,
          '/$wireKey',
          componentId: id,
          componentCatalogId: componentCatalogId,
          rendererCall: true,
        );
      }
      final List<ValidationError> envErrors = useCanonical
          ? switch (schemaKey) {
              'accessibility' => _canonicalValidator.validateAccessibility(
                value,
              ),
              'checks' => _canonicalValidator.validateChecks(value),
              _ => _canonicalValidator.validateMetadata(value),
            }
          : _resolvedEnvelopeSchemas[schemaKey]!.validateSync(
              value,
              strictFormat: true,
            );
      _throwOnErrors(
        envErrors,
        "Component '$id' has an invalid '$wireKey'",
        path: '/$wireKey',
      );
      if (schemaKey == 'metadata') {
        _validateMetadataExtensions(value, wireKey, id);
      }
    }
  }

  static void _validateMetadataExtensions(
    Object? metadata,
    String wireKey,
    Object? id,
  ) {
    if (metadata case {'extensions': final Map<Object?, Object?> extensions}) {
      for (final Object? name in extensions.keys) {
        if (name is! String || !isValidUax31Identifier(name)) {
          throw A2uiValidationError(
            "Component '$id' has a metadata extension key '$name' that is "
            'not a valid UAX #31 identifier',
            path: '/$wireKey/extensions/${_escape('$name')}',
          );
        }
      }
    }
  }

  static Never _throwDetail(String path, String code, String message) =>
      throw A2uiValidationError(
        message,
        path: path,
        errors: [A2uiErrorDetail(path: path, code: code, message: message)],
      );

  /// Checks one function call's arguments against [catalog]'s schema for it.
  ///
  /// [name] is the function, [args] the arguments the call passes. As with
  /// [validateComponent], the caller decides which catalog the call belongs
  /// to: from v1.0 a call carries an optional `catalogId` of its own. [path]
  /// locates the call in error reports.
  ///
  /// A call may pass at most [maxFunctionCallArgs] arguments. From v1.0 the
  /// name and argument names must be UAX #31 identifiers (the name may start
  /// with one `@`, as system functions such as `@index` do). A function the
  /// catalog does not declare is rejected unless
  /// [ValidationConfig.allowUnknownElements]; from v1.0 a renderer that
  /// allows it forwards the call to the agent.
  ///
  /// From v1.0 a call nested in [args] that names no `catalogId` runs in the
  /// default catalog of the surface it is evaluated on. [catalogIsDefault]
  /// says whether [catalog] is that default, as it is for a call evaluated
  /// with no surface. When it is not, the arguments of such calls are left
  /// to the caller, which checks them against the catalog they run in, as
  /// for the calls nested in a component that names another catalog.
  ///
  /// Throws [A2uiValidationError] if the call breaks any of those rules or the
  /// arguments do not match the function's schema.
  void validateFunction(
    String name,
    Map<String, Object?> args, {
    String path = '',
    bool catalogIsDefault = true,
  }) {
    args = _jsonMap(args);
    if (_v1) {
      _checkCallEnvelopes(<String, Object?>{'@call': name, 'args': args});
    }
    _checkCallShape(name, args, path);
    for (final MapEntry<String, Object?> arg in args.entries) {
      _validateNested(
        arg.value,
        path.isEmpty
            ? '/args/${_escape(arg.key)}'
            : '$path/args/${_escape(arg.key)}',
        componentCatalogId: catalogIsDefault ? null : catalog.id,
      );
    }
    _checkArgs(name, args, path: path);
  }

  /// Checks [args] against [catalog]'s argument schema for [name], leaving
  /// the calls nested in [args] unchecked.
  ///
  /// For a caller that has already checked every call's names through
  /// [validateComponent] and checks each nested call against the catalog it
  /// resolves to, as `MessageProcessor` does, and an agent reading a payload
  /// that names catalogs per call. [componentId] names the component the call
  /// is nested in, for the error message. A call nested in a component is a
  /// renderer call, so with a [componentId] the function may not be
  /// [AllowedCallers.agentOnly] from v1.0.
  ///
  /// Throws [A2uiValidationError] if the catalog declares no such function,
  /// the renderer may not call it, or the arguments do not match its schema.
  void validateFunctionArgs(
    String name,
    Map<String, Object?> args, {
    Object? componentId,
    String? path,
  }) => _checkArgs(
    name,
    _jsonMap(args),
    componentId: componentId,
    path: path,
    rendererCall: componentId != null,
  );

  /// Rejects a field of [call], a v1.0 function call of [catalog], that
  /// `FunctionCall` does not evaluate: one other than `@call`, `catalogId`,
  /// `args` and the properties the definition of its function in [catalog]
  /// declares.
  ///
  /// For a call written on its own, such as the `callFunction` of a
  /// `callRendererFunction`, which no component schema checks. Its arguments
  /// are left to [validateFunction] or [validateFunctionArgs].
  ///
  /// Throws [A2uiValidationError] for such a field, or if [call] has no
  /// string `@call`.
  void validateFunctionCallFields(Map<Object?, Object?> call) {
    final Object? name = call['@call'];
    if (name is! String) {
      throw A2uiValidationError("A function call has no string '@call'.");
    }
    final Object? declared = catalog.functions[name]?.definition?['properties'];
    for (final Object? key in call.keys) {
      if (_functionCallKeys.contains(key) ||
          (declared is Map && declared.containsKey(key))) {
        continue;
      }
      throw A2uiValidationError(
        "Function call '$name' has no field '$key'. Its fields are: "
        "${_functionCallKeys.join(', ')}.",
      );
    }
  }

  static const Set<String> _functionCallKeys = {'@call', 'catalogId', 'args'};

  /// Checks one call's arguments against [catalog]'s schema for [name].
  ///
  /// With [rendererCall], the call is one the renderer makes, such as a call
  /// held in a component (a property binding, a check or an action), so from
  /// v1.0 the function may not be [AllowedCallers.agentOnly];
  /// `Catalog.invoke` refuses such a call with the same message when it is
  /// evaluated.
  void _checkArgs(
    String name,
    Map<String, Object?> args, {
    Object? componentId,
    String? path,
    bool rendererCall = false,
  }) {
    final where = componentId == null ? '' : "In component '$componentId': ";
    final F? fn = catalog.functions[name];
    final bool useCanonical =
        !_hasCustomCommonTypes &&
        fn != null &&
        fn.hasCanonicalDefinition &&
        !fn.functionDefinition.containsRawJsonSchema;
    final Schema? schema = useCanonical ? null : _resolvedFunctionSchemas[name];
    if (!useCanonical && schema == null) {
      if (config.allowUnknownElements) return;
      final msg =
          "${where}Unrecognized function '$name': Catalog '${catalog.id}' "
          "declares no function named '$name'.";
      throw A2uiValidationError(
        msg,
        path: path,
        errors: [
          if (path != null && path.isNotEmpty)
            A2uiErrorDetail(
              path: path,
              code: 'unrecognized_function',
              message: msg,
            ),
        ],
      );
    }
    // `allowedCallers` is a v1.0 feature: a v0.9 catalog's renderer calls
    // are not restricted by it.
    if (_v1 &&
        rendererCall &&
        catalog.functions[name]?.allowedCallers == AllowedCallers.agentOnly) {
      final msg = '$where${rendererMayNotCall(name)}';
      throw A2uiValidationError(
        msg,
        path: path,
        errors: [
          if (path != null && path.isNotEmpty)
            A2uiErrorDetail(
              path: path,
              code: 'invalid_function_call',
              message: msg,
            ),
        ],
      );
    }

    final List<ValidationError> errors = useCanonical
        ? _canonicalValidator.validateFunctionArgs(fn.functionDefinition, args)
        : schema!.validateSync(args, strictFormat: true);
    if (errors.isNotEmpty) {
      final argsPrefix = (path != null && path.isNotEmpty)
          ? '$path/args'
          : '/args';
      final List<A2uiErrorDetail> details = _buildErrorDetails(
        errors,
        argsPrefix,
      );
      throw A2uiValidationError(
        "${where}Call to '$name' does not match the argument schema in "
        "catalog '${catalog.id}': "
        '${errors.map((e) => e.toErrorString()).join('; ')}',
        path: path,
        errors: details,
      );
    }
  }

  /// Checks a surface's theme against [catalog]'s theme schema.
  ///
  /// A catalog that declares no theme schema constrains nothing, so any theme
  /// passes. A null [theme] is the surface declaring none, which is always
  /// allowed.
  ///
  /// Throws [A2uiValidationError] if the theme does not match the schema.
  void validateTheme(Map<String, Object?>? theme) {
    if (theme == null) return;
    final SurfacePropertiesDefinition? surfaceProps =
        catalog.canonicalSurfaceProperties;
    if (!_hasCustomCommonTypes &&
        surfaceProps != null &&
        !surfaceProps.containsRawJsonSchema) {
      _throwOnErrors(
        _canonicalValidator.validateSurfaceProperties(surfaceProps, theme),
        "Theme does not match the theme schema in catalog '${catalog.id}'",
        path: '/theme',
      );
      return;
    }
    final Schema? schema = catalog.themeSchema;
    if (schema == null) return;

    _throwOnErrors(
      schema.validateSync(theme, strictFormat: true),
      "Theme does not match the theme schema in catalog '${catalog.id}'",
      path: '/theme',
    );
  }

  /// Which properties of [catalog]'s components hold child references.
  ///
  /// Graph checks span a whole surface, and from v1.0 a surface may hold
  /// components from several catalogs, so the walk itself belongs to
  /// `MessageProcessor`, which merges this map across the catalogs a surface
  /// draws on. Derived from [Catalog.refMap], the map the node resolver
  /// mounts children from.
  @internal
  Map<String, ComponentRefFields> get componentRefFields =>
      extractComponentRefFields(catalog);

  /// The name and argument count and names of one call, before its schema.
  void _checkCallShape(String name, Map<String, Object?> args, String path) {
    if (args.length > maxFunctionCallArgs) {
      throw A2uiValidationError(
        "Function call '$name' exceeds maximum allowed arguments count "
        '($maxFunctionCallArgs)',
        path: path,
      );
    }
    if (!_v1) return;
    if (!isValidUax31Identifier(name, allowLeadingAt: true)) {
      throw A2uiValidationError(
        "Function name '$name' must be a valid UAX #31 identifier",
        path: path,
      );
    }
    for (final String arg in args.keys) {
      if (!isValidUax31Identifier(arg, allowLeadingAt: true)) {
        throw A2uiValidationError(
          "Function argument '$arg' in function '$name' must be a valid "
          'UAX #31 identifier',
          path: '$path/args/${_escape(arg)}',
        );
      }
    }
  }

  /// Walks [value], at JSON Pointer [path], checking each function call and,
  /// from v1.0, each object's reserved keys.
  ///
  /// The component itself (an empty [path]) is never a call, whatever its
  /// properties are named, and once an object is read as a call the walk
  /// descends into its argument values only, so an argument named `call` is
  /// an argument.
  void _validateNested(
    Object? value,
    String path, {
    Object? componentId,
    Object? componentCatalogId,
    bool rendererCall = false,
  }) {
    if (value is List) {
      for (var i = 0; i < value.length; i++) {
        _validateNested(
          value[i],
          '$path/$i',
          componentId: componentId,
          componentCatalogId: componentCatalogId,
          rendererCall: rendererCall,
        );
      }
      return;
    }
    if (value is! Map) return;
    final Map<String, Object?> object = value.cast<String, Object?>();

    if (_v1) {
      for (final String key in object.keys) {
        if (_reservedKey.hasMatch(key) && !_reservedDirectives.contains(key)) {
          throw A2uiValidationError(
            "Unrecognized reserved protocol directive '$key' in v1.0 dynamic "
            'object. Reserved keys must be in '
            "${_reservedDirectives.join(', ')}, or escaped with prefix "
            "doubling (e.g. '@$key').",
            code: 'INVALID_RESERVED_KEY',
            path: '$path/${_escape(key)}',
          );
        }
      }
    }

    final Object? name = path.isEmpty ? null : object[_v1 ? '@call' : 'call'];
    if (name is String && name.isNotEmpty) {
      final Map<String, Object?> args = switch (object['args']) {
        null => const <String, Object?>{},
        final Map<Object?, Object?> map => map.cast<String, Object?>(),
        final Object other => throw A2uiValidationError(
          "Call to '$name' passes 'args' that is not an object "
          '(got ${other.runtimeType}).',
          path: '$path/args',
        ),
      };
      final Object? callCatalog = object['catalogId'];
      final bool runsInThisCatalog =
          !_v1 ||
          nestedCallRunsInCatalog(
            callCatalog,
            catalog.id,
            catalogIsDefault: componentCatalogId == null,
          );
      _checkCallShape(name, args, path);

      for (final MapEntry<String, Object?> arg in args.entries) {
        _validateNested(
          arg.value,
          '$path/args/${_escape(arg.key)}',
          componentId: componentId,
          componentCatalogId: componentCatalogId,
          rendererCall: rendererCall,
        );
      }

      if (_v1) {
        if (runsInThisCatalog && !name.startsWith('@')) {
          _checkArgs(
            name,
            args,
            componentId: componentId,
            path: path,
            rendererCall: rendererCall,
          );
        }
      } else {
        _checkArgs(
          name,
          args,
          componentId: componentId,
          path: path,
          rendererCall: rendererCall,
        );
      }
      return;
    }

    for (final MapEntry<String, Object?> entry in object.entries) {
      _validateNested(
        entry.value,
        '$path/${_escape(entry.key)}',
        componentId: componentId,
        componentCatalogId: componentCatalogId,
        rendererCall: rendererCall,
      );
    }
  }

  /// The one system function v1.0 defines in the reserved `@` namespace.
  static const String _indexFunction = '@index';

  /// Every call must name a UAX #31 identifier, or `@index`, the one system
  /// function in the reserved `@` namespace; its argument names must be
  /// identifiers too, and its `args`, when present, an object. `@index`
  /// belongs to no catalog, so it may not name a `catalogId`, and it takes
  /// only an `offset`. Any other call's `catalogId` must be a string.
  ///
  /// These checks run before the component schema, so the error names the
  /// rule a call breaks, and they hold whatever schema the property has.
  ///
  /// Throws [A2uiValidationError] for the first call that breaks one.
  /// [componentId], when given, names the component [node] belongs to.
  static void _checkCallEnvelopes(
    Object? node, [
    Object? componentId,
    String path = '',
  ]) {
    if (node is List) {
      for (var i = 0; i < node.length; i++) {
        _checkCallEnvelopes(node[i], componentId, '$path/$i');
      }
      return;
    }
    if (node is! Map) return;
    final Object? name = node['@call'];
    if (name is String) {
      _checkSingleCallEnvelope(node, name, componentId, path);
    }
    for (final MapEntry<Object?, Object?> entry in node.entries) {
      final childPath = entry.key is String
          ? '$path/${_escape(entry.key as String)}'
          : path;
      _checkCallEnvelopes(entry.value, componentId, childPath);
    }
  }

  static void _checkSingleCallEnvelope(
    Map<Object?, Object?> node,
    String name,
    Object? componentId,
    String path,
  ) {
    final subject = componentId == null
        ? "Function call '$name'"
        : "Function call '$name' in component '$componentId'";
    final Object? args = node['args'];
    if (args != null && args is! Map) {
      throw A2uiValidationError(
        "$subject has non-object 'args'.",
        path: _optPath(path, '/args'),
      );
    }
    if (name.startsWith('@')) {
      _checkSystemCallEnvelope(node, name, args, subject, path);
      return;
    }
    if (!isValidUax31Identifier(name)) {
      throw A2uiValidationError(
        '$subject does not name a valid UAX #31 identifier.',
        path: _optPath(path),
      );
    }
    final Object? catalogId = node['catalogId'];
    if (catalogId != null && catalogId is! String) {
      throw A2uiValidationError(
        "$subject has a non-string 'catalogId'.",
        path: _optPath(path, '/catalogId'),
      );
    }
    if (args is Map) _checkCallArgIdentifiers(args, subject, path);
  }

  static void _checkCallArgIdentifiers(
    Map<Object?, Object?> args,
    String subject,
    String path,
  ) {
    for (final Object? argName in args.keys) {
      if (argName is! String || !isValidUax31Identifier(argName)) {
        throw A2uiValidationError(
          "$subject has argument '$argName', which is not a valid "
          'UAX #31 identifier.',
          path: _optPath(path, '/args/${_escape('$argName')}'),
        );
      }
    }
  }

  static void _checkSystemCallEnvelope(
    Map<Object?, Object?> node,
    String name,
    Object? args,
    String subject,
    String path,
  ) {
    if (name != _indexFunction) {
      throw A2uiValidationError(
        "$subject names an unknown system function. The '@' namespace is "
        "reserved; only '$_indexFunction' is defined.",
        path: _optPath(path),
      );
    }
    if (node.containsKey('catalogId')) {
      throw A2uiValidationError(
        "$subject names a catalogId, but '$_indexFunction' is a system "
        'function and belongs to no catalog.',
        path: _optPath(path, '/catalogId'),
      );
    }
    if (args is! Map) return;
    for (final Object? argName in args.keys) {
      if (argName != 'offset') {
        throw A2uiValidationError(
          "$subject has unknown argument '$argName'; '$_indexFunction' "
          "takes only 'offset'.",
          path: _optPath(path, '/args/${_escape('$argName')}'),
        );
      }
    }
  }

  static String? _optPath(String path, [String suffix = '']) =>
      path.isEmpty ? null : '$path$suffix';

  static final RegExp _missingPropPattern = RegExp(
    r'Required property "([^"]+)"',
  );

  static bool _isCombinatorError(ValidationErrorType type) =>
      type == ValidationErrorType.oneOfNotMet ||
      type == ValidationErrorType.anyOfNotMet ||
      type == ValidationErrorType.allOfNotMet;

  static String _detailPathFor(ValidationError error, String basePath) {
    final pointer =
        '$basePath${error.path.map((p) => '/${_escape(p)}').join()}';
    if (error.error == ValidationErrorType.requiredPropertyMissing) {
      final RegExpMatch? match = _missingPropPattern.firstMatch(
        error.details ?? '',
      );
      if (match != null) {
        return '$pointer/${_escape(match.group(1)!)}';
      }
    }
    return pointer.isEmpty ? '/' : pointer;
  }

  static String _detailCodeFor(ValidationError error) =>
      error.error == ValidationErrorType.requiredPropertyMissing
      ? 'missing_field'
      : 'invalid_value';

  static List<A2uiErrorDetail> _buildErrorDetails(
    List<ValidationError> errors,
    String basePath,
  ) {
    final List<ValidationError> ordered = [
      for (final ValidationError e in errors)
        if (!_isCombinatorError(e.error)) e,
      for (final ValidationError e in errors)
        if (_isCombinatorError(e.error)) e,
    ];
    return [
      for (final ValidationError error in ordered)
        A2uiErrorDetail(
          path: _detailPathFor(error, basePath),
          code: _detailCodeFor(error),
          message: error.toErrorString(),
        ),
    ];
  }

  /// Throws an [A2uiValidationError] listing [errors], if there are any.
  ///
  /// Each schema error becomes an [A2uiErrorDetail] whose path is a JSON
  /// Pointer below [path].
  static void _throwOnErrors(
    List<ValidationError> errors,
    String message, {
    String path = '',
  }) {
    if (errors.isEmpty) return;
    final List<A2uiErrorDetail> details = _buildErrorDetails(errors, path);
    final Set<String> distinctPaths = {
      for (final A2uiErrorDetail d in details)
        if (d.path != '/' && d.path != path) d.path,
    };
    final String primaryPath = distinctPaths.length == 1
        ? distinctPaths.single
        : (path.isEmpty ? '/' : path);
    throw A2uiValidationError(
      '$message: ${errors.map((e) => e.toErrorString()).join('; ')}',
      path: primaryPath,
      errors: details,
    );
  }

  static String _escape(String segment) =>
      segment.replaceAll('~', '~0').replaceAll('/', '~1');

  /// The property names [schema] declares at the component level: its own
  /// `properties` and those of its `allOf`, `anyOf` and `oneOf` branches.
  static Set<String> _declaredProperties(Map<String, Object?> schema) {
    final names = <String>{};
    final Map<String, Object?> defs = switch (schema[r'$defs']) {
      final Map<Object?, Object?> map => map.cast<String, Object?>(),
      _ => const <String, Object?>{},
    };
    final seen = <Object?>{};
    void visit(Object? node) {
      if (node is! Map || !seen.add(node)) return;
      if (node['properties'] case final Map<Object?, Object?> properties) {
        names.addAll(properties.keys.whereType<String>());
      }
      for (final key in const ['allOf', 'anyOf', 'oneOf']) {
        if (node[key] case final List<Object?> branches) {
          branches.forEach(visit);
        }
      }
      if (node[r'$ref'] case final String ref
          when ref.startsWith(r'#/$defs/')) {
        visit(defs[ref.substring(r'#/$defs/'.length)]);
      }
    }

    visit(schema);
    return names;
  }

  /// A copy of [schema] that no longer requires or describes the envelope
  /// keys [validateComponent] strips from the component.
  ///
  /// Walks the component-level applicators (`allOf`, `anyOf`, `oneOf` and
  /// local `$ref`s into `$defs`), where catalogs state the envelope through
  /// `ComponentCommon` and a `component` constant; property subschemas are
  /// left alone. A key kept in [target] (one the schema declares itself) keeps
  /// its requirement.
  static Map<String, Object?> _withoutEnvelopeRequirements(
    Map<String, Object?> schema,
    List<String> envelopeKeys,
    Map<String, Object?> target,
  ) {
    final Set<String> stripped = {
      for (final String key in envelopeKeys)
        if (!target.containsKey(key)) key,
    };
    final Map<String, Object?> defs = switch (schema[r'$defs']) {
      final Map<Object?, Object?> map => {...map.cast<String, Object?>()},
      _ => <String, Object?>{},
    };
    final rewritten = <String>{};

    Object? strip(Object? node) {
      if (node is! Map) return node;
      final Map<String, Object?> object = node.cast<String, Object?>();
      final Object? ref = object[r'$ref'];
      if (ref is String && ref.startsWith(r'#/$defs/')) {
        final String name = ref.substring(r'#/$defs/'.length);
        if (rewritten.add(name) && defs.containsKey(name)) {
          defs[name] = strip(defs[name]);
        }
      }
      return <String, Object?>{
        for (final MapEntry<String, Object?> entry in object.entries)
          entry.key: switch (entry.key) {
            'required' when entry.value is List => [
              for (final Object? key in entry.value! as List)
                if (!stripped.contains(key)) key,
            ],
            'properties' when entry.value is Map => <String, Object?>{
              for (final MapEntry<Object?, Object?> property
                  in (entry.value! as Map).entries)
                if (!stripped.contains(property.key))
                  property.key! as String: property.value,
            },
            'allOf' || 'anyOf' || 'oneOf' when entry.value is List => [
              for (final Object? branch in entry.value! as List) strip(branch),
            ],
            _ => entry.value,
          },
      };
    }

    final result = strip(schema)! as Map<String, Object?>;
    if (defs.isEmpty) return result;
    return {...result, r'$defs': defs};
  }

  Map<String, Schema> get _resolvedComponentSchemas => _resolvedComponents ??= {
    for (final MapEntry<String, Schema> entry
        in catalog.resolvedComponentSchemas.entries)
      entry.key: _resolve(entry.value.value),
  };

  Map<String, Schema> get _resolvedFunctionSchemas => _resolvedFunctions ??= {
    for (final MapEntry<String, F> entry in catalog.functions.entries)
      entry.key: _resolve(
        _v1
            ? entry.value.argumentSchema.value
            : _closePreV1ArgumentSchema(entry.value.argumentSchema.value),
      ),
  };

  /// Mirrors `Catalog._serializeFunction`'s `unevaluatedProperties` closure on
  /// pre-v1.0 object argument schemas so v0.9 functions, whether defined in
  /// code or read by `Catalog.fromJson`, reject undeclared arguments unless
  /// `additionalProperties` or `unevaluatedProperties` explicitly permits
  /// them.
  static Map<String, Object?> _closePreV1ArgumentSchema(
    Map<String, Object?> schema,
  ) {
    if (schema['type'] != 'object') return schema;
    final copy = <String, Object?>{...schema};
    final Object? additional = copy.remove('additionalProperties');
    copy['unevaluatedProperties'] =
        copy['unevaluatedProperties'] ?? additional ?? false;
    return copy;
  }

  Map<String, Schema> get _resolvedEnvelopeSchemas => _resolvedEnvelope ??= {
    for (final MapEntry<String, Map<String, Object?>> entry
        in _v1CommonEnvelopeTypes.entries)
      entry.key: _resolve(entry.value),
  };

  /// The document local references resolve against: the catalog's
  /// [Catalog.validationSchema], except for its function union.
  ///
  /// From v1.0 the union matches any call but `@index`, which
  /// `IndexSystemFunction` matches. A call may name another catalog, or be
  /// forwarded to the agent, so the schema can't tell which function
  /// definition applies; [_validateNested] checks the arguments of each call
  /// that runs in this catalog instead.
  ///
  /// Before v1.0 the union still lists the catalog's functions, so a call
  /// must name one of them and match its fields, but each function takes any
  /// object for `args`; see [_withoutArgumentSchemas]. [_validateNested]
  /// checks the arguments of every call, so the union need not check them
  /// again.
  late final Map<String, Object?> _resolutionDocument = () {
    final Map<String, Object?> document = catalog.validationSchema;
    final Map<String, Object?>? defs = (document[r'$defs'] as Map?)
        ?.cast<String, Object?>();
    final Object? union = _v1
        ? _anyV1FunctionCall
        : _withoutArgumentSchemas(defs?['anyFunction'], document);
    if (union == null) return document;
    return {
      ...document,
      r'$defs': {...?defs, 'anyFunction': union},
    };
  }();

  /// The function [union] of a catalog [document], with the argument schema
  /// of each function it lists replaced by one that matches any object, or
  /// null if [union] is not a `oneOf`.
  ///
  /// A function's arguments may hold calls, which the argument schema checks
  /// against the union again. The union has a branch for each function, and
  /// a schema validator tries every branch of a `oneOf`, so checking a call
  /// against the union as the catalog writes it takes time that multiplies
  /// with each level of nesting. Without the argument schemas a branch
  /// checks the fields of one call and nothing below it.
  ///
  /// A branch that is not a reference to an object schema in [document] is
  /// kept as written.
  static Map<String, Object?>? _withoutArgumentSchemas(
    Object? union,
    Map<String, Object?> document,
  ) {
    if (union is! Map) return null;
    final Object? branches = union['oneOf'];
    if (branches is! List) return null;
    return {
      ...union.cast<String, Object?>(),
      'oneOf': [
        for (final Object? branch in branches)
          _withoutArgumentSchema(
                _localReferenceTarget(branch, document) ?? branch,
              ) ??
              branch,
      ],
    };
  }

  /// The function [definition] with any object allowed for `args`, or null if
  /// it is not an object schema that gives `args` a schema object.
  static Map<String, Object?>? _withoutArgumentSchema(Object? definition) {
    if (definition is! Map) return null;
    final Object? properties = definition['properties'];
    if (properties is! Map || properties['args'] is! Map) return null;
    return {
      ...definition.cast<String, Object?>(),
      'properties': {
        ...properties.cast<String, Object?>(),
        'args': {'type': 'object'},
      },
    };
  }

  /// What [schema] refers to in [document], if it is only a `$ref` to a JSON
  /// Pointer into [document] that names something; null otherwise.
  static Object? _localReferenceTarget(
    Object? schema,
    Map<String, Object?> document,
  ) {
    if (schema is! Map || schema.length != 1) return null;
    final Object? ref = schema[r'$ref'];
    if (ref is! String || !ref.startsWith('#/')) return null;
    return followJsonPointer(document, ref.substring(1));
  }

  Schema _resolve(Map<String, Object?> schema) => Schema.fromMap(
    _enforceStrictUriFormat(
      resolveSchemaRefs(
        schema,
        _resolutionDocument,
        commonTypes: commonTypesSchema,
        fallbackCommonTypes: _fallbackCommonTypes,
      ),
    ),
  );

  static const String _uriFormatPattern = r'^[A-Za-z][A-Za-z0-9+.-]*:\S*$';

  static Map<String, Object?> _enforceStrictUriFormat(
    Map<String, Object?> schema,
  ) => _enforceStrictUriValue(schema)! as Map<String, Object?>;

  static Object? _enforceStrictUriValue(Object? value) => switch (value) {
    final Map<Object?, Object?> map => <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in map.entries)
        '${entry.key}': _enforceStrictUriValue(entry.value),
      if (map['format'] == 'uri' && !map.containsKey('pattern'))
        'pattern': _uriFormatPattern,
    },
    final List<Object?> list => <Object?>[
      for (final Object? item in list) _enforceStrictUriValue(item),
    ],
    _ => value,
  };

  static const Map<String, Object?> _anyV1FunctionCall = {
    'type': 'object',
    'properties': {
      '@call': {
        'type': 'string',
        'not': {'const': '@index'},
      },
      'args': {'type': 'object'},
    },
    'required': ['@call'],
  };

  static Map<String, Object?> _jsonMap(Map<String, Object?> value) =>
      _jsonValue(value)! as Map<String, Object?>;

  static Object? _jsonValue(Object? value) => switch (value) {
    final Map<Object?, Object?> map => <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in map.entries)
        '${entry.key}': _jsonValue(entry.value),
    },
    final List<Object?> list => <Object?>[
      for (final Object? item in list) _jsonValue(item),
    ],
    _ => value,
  };
}
