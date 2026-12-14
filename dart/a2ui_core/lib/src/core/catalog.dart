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

import 'dart:async';

import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:meta/meta.dart';

import '../model/catalog_document_codec.dart';
import '../model/catalog_model.dart';
import '../model/json_schema_codec.dart';
import '../model/type_definition.dart';
import '../primitives/cancellation.dart';
import '../primitives/common_types_documents.dart';
import '../primitives/errors.dart';
import '../primitives/protocol_version.dart';
import '../primitives/reactivity.dart';
import '../primitives/reference_schema.dart';
import '../primitives/uax31.dart';
import '../resolution/data_context.dart';
import '../validation/schema_resolution.dart';
import 'metadata.dart';
import 'v09_inline_catalog.dart';

export '../model/catalog_model.dart' show A2uiReturnType, AllowedCallers;

/// A definition of a UI component's API.
///
/// Carries the component's name and either a canonical [ComponentDefinition]
/// (authored via [ComponentApi.define] or [ComponentApi.fromDefinition]) or a
/// legacy JSON [Schema] (authored via [ComponentApi] or [Catalog.fromJson]),
/// plus composition constraints. A renderer that attaches behaviour subclasses
/// it.
class ComponentApi {
  static final Expando<Map<String, Object?>> _cachedSchemas =
      Expando<Map<String, Object?>>();
  static final Expando<ComponentDefinition> _cachedDefinitions =
      Expando<ComponentDefinition>();

  final String? _name;
  final Schema? _schema;
  final ComponentDefinition? _definition;
  final List<String>? _allowedParents;
  final List<String>? _allowedChildren;
  final Map<String, Object?>? _metadata;

  /// The component type name.
  String get name => _name ?? _definition!.name;

  /// The JSON schema of the component's definition.
  ///
  /// For a component read by [Catalog.fromJson], this is the definition as
  /// the catalog document wrote it: `allOf` mixins, local `#/$defs/...` and
  /// `common_types.json` references, descriptions and closure keywords are
  /// all kept, so [Catalog.toJson] writes it back unchanged. For a component
  /// created with [ComponentApi.define] or [ComponentApi.fromDefinition], this
  /// is materialized lazily from [definition].
  ///
  /// Renderers and validators work with the flattened form instead, which
  /// [Catalog.resolvedComponentSchemas] holds.
  Schema get schema =>
      _schema ??
      Schema.fromMap(
        _cachedSchemas[this] ??=
            JsonSchemaCodec.componentDefinitionToJsonSchema(
              _definition!,
              atLeastV1: true,
            ),
      );

  /// The canonical, JSON-Schema-free [ComponentDefinition] for this component.
  ///
  /// For components created via [ComponentApi.define] or
  /// [ComponentApi.fromDefinition], returns the definition directly. For
  /// legacy schema-backed components, translates [schema] lazily.
  ComponentDefinition get definition =>
      _definition ??
      (_cachedDefinitions[this] ??= JsonSchemaCodec.componentSchemaToDefinition(
        name,
        _schema!.value,
        allowedParents: allowedParents,
        allowedChildren: allowedChildren,
        metadata: metadata,
      ));

  /// Whether this component was constructed directly from a canonical
  /// [ComponentDefinition] rather than a raw JSON [Schema].
  bool get hasCanonicalDefinition => _definition != null;

  /// The component types that may contain this one, from the definition's
  /// `allowedParents`, or null when any parent is allowed.
  ///
  /// `'Surface'` names the surface itself, for a component that may be the
  /// root of a surface.
  List<String>? get allowedParents =>
      _allowedParents ?? _definition?.allowedParents;

  /// The component types this one may contain, from the definition's
  /// `allowedChildren`, or null when any child is allowed.
  List<String>? get allowedChildren =>
      _allowedChildren ?? _definition?.allowedChildren;

  /// Optional catalog-level component definition metadata (v1.0+).
  Map<String, Object?>? get metadata => _metadata ?? _definition?.metadata;

  const ComponentApi({
    required String this._name,
    required Schema this._schema,
    this._allowedParents,
    this._allowedChildren,
    this._metadata,
  }) : _definition = null;

  /// Creates a [ComponentApi] backed directly by a canonical
  /// [ComponentDefinition] with no `json_schema_builder` dependency.
  const ComponentApi.fromDefinition(ComponentDefinition this._definition)
    : _name = null,
      _schema = null,
      _allowedParents = null,
      _allowedChildren = null,
      _metadata = null;

  /// Ergonomically defines a component API using typed [ParameterDefinition]s
  /// without importing `json_schema_builder`.
  ComponentApi.define({
    required String name,
    String? description,
    bool checkable = false,
    List<ParameterDefinition> parameters = const [],
    List<List<String>>? atLeastOneOf,
    List<String>? allowedParents,
    List<String>? allowedChildren,
    Map<String, Object?>? metadata,
    bool deprecated = false,
    String? deprecatedReason,
  }) : this.fromDefinition(
         ComponentDefinition(
           name: name,
           description: description,
           checkable: checkable,
           parameters: parameters,
           atLeastOneOf: atLeastOneOf,
           allowedParents: allowedParents,
           allowedChildren: allowedChildren,
           metadata: metadata,
           deprecated: deprecated,
           deprecatedReason: deprecatedReason,
         ),
       );
}

/// A definition of a UI function's API.
///
/// Declares a signature only, so it is what [Catalog.fromJson] produces
/// directly. Renderers that also evaluate the function supply a
/// [FunctionImplementation] instead.
class FunctionApi {
  static final Expando<Map<String, Object?>> _cachedArgumentSchemas =
      Expando<Map<String, Object?>>();
  static final Expando<FunctionDefinition> _cachedFunctionDefinitions =
      Expando<FunctionDefinition>();

  final String? _name;
  final A2uiReturnType? _returnType;
  final String? _description;
  final AllowedCallers? _declaredAllowedCallers;
  final bool? _declaredRequiresUserActivation;
  final Schema? _argumentSchema;
  final FunctionDefinition? _functionDefinition;

  /// The function name.
  String get name => _name ?? _functionDefinition!.name;

  /// The function's return type category.
  A2uiReturnType get returnType =>
      _returnType ?? _functionDefinition!.returnType.returnType;

  /// The JSON schema of the function's `args`.
  ///
  /// For a function read by [Catalog.fromJson], this is the schema as the
  /// catalog document wrote it, with its references kept. For a function
  /// created with [FunctionApi.define] or [FunctionApi.fromDefinition], this
  /// is materialized lazily from [functionDefinition].
  Schema get argumentSchema =>
      _argumentSchema ??
      Schema.fromMap(
        _cachedArgumentSchemas[this] ??=
            JsonSchemaCodec.functionDefinitionToArgumentSchema(
              _functionDefinition!,
              atLeastV1: true,
            ),
      );

  /// The canonical, JSON-Schema-free [FunctionDefinition] for this function.
  ///
  /// Kept separate from [definition], which holds the raw authored JSON Schema
  /// map for legacy round-tripping.
  FunctionDefinition get functionDefinition =>
      _functionDefinition ??
      (_cachedFunctionDefinitions[this] ??=
          JsonSchemaCodec.functionSchemaToDefinition(
            name: name,
            argumentSchema: _argumentSchema!.value,
            returnType: returnType,
            description: description,
            allowedCallers: declaredAllowedCallers,
            requiresUserActivation: declaredRequiresUserActivation,
          ));

  /// Whether this function was constructed directly from a canonical
  /// [FunctionDefinition] rather than a raw JSON [Schema].
  bool get hasCanonicalDefinition => _functionDefinition != null;

  /// Optional human-readable description.
  String? get description => _description ?? _functionDefinition?.description;

  /// The `allowedCallers` the definition declares, or null when it declares
  /// none.
  AllowedCallers? get declaredAllowedCallers =>
      _declaredAllowedCallers ?? _functionDefinition?.declaredAllowedCallers;

  /// The `requiresUserActivation` the definition declares, or null when it
  /// declares none.
  bool? get declaredRequiresUserActivation =>
      _declaredRequiresUserActivation ??
      _functionDefinition?.declaredRequiresUserActivation;

  /// The definition as the catalog document wrote it, or null for a function
  /// defined in code.
  ///
  /// For a function read by [Catalog.fromJson], this is the value under the
  /// function's name in a `functions` map, or its item in a `functions`
  /// list, in whichever shape the document used, and [Catalog.toJson] writes
  /// it back unchanged. The other fields are read from it. A function
  /// without one is written in the shape of the catalog's protocol version,
  /// from its other fields.
  final Map<String, Object?>? definition;

  /// Creates a function signature.
  ///
  /// [allowedCallers] and [requiresUserActivation] are written to
  /// [Catalog.toJson] only when given, even when given their default value,
  /// so a definition that states a default keeps stating it. [definition],
  /// when given, is written instead of the other fields, so it must describe
  /// the same function; pass it on when wrapping a function read by
  /// [Catalog.fromJson].
  const FunctionApi({
    required String this._name,
    required Schema this._argumentSchema,
    A2uiReturnType this._returnType = A2uiReturnType.any,
    this._description,
    AllowedCallers? allowedCallers,
    bool? requiresUserActivation,
    this.definition,
  }) : _functionDefinition = null,
       _declaredAllowedCallers = allowedCallers,
       _declaredRequiresUserActivation = requiresUserActivation;

  /// Creates a [FunctionApi] backed directly by a canonical
  /// [FunctionDefinition] with no `json_schema_builder` dependency.
  const FunctionApi.fromDefinition(FunctionDefinition this._functionDefinition)
    : _name = null,
      _argumentSchema = null,
      _returnType = null,
      _description = null,
      _declaredAllowedCallers = null,
      _declaredRequiresUserActivation = null,
      definition = null;

  /// Ergonomically defines a function API using typed [ParameterDefinition]s
  /// without importing `json_schema_builder`.
  FunctionApi.define({
    required String name,
    List<ParameterDefinition> parameters = const [],
    FunctionReturnDefinition? returnTypeDefinition,
    A2uiReturnType returnType = A2uiReturnType.any,
    String? description,
    AllowedCallers? allowedCallers,
    bool? requiresUserActivation,
    List<List<String>>? atLeastOneOf,
    bool additionalParameters = false,
    TypeDefinition? additionalParametersType,
    bool deprecated = false,
    String? deprecatedReason,
  }) : this.fromDefinition(
         FunctionDefinition(
           name: name,
           description: description,
           returnType:
               returnTypeDefinition ??
               FunctionReturnDefinition.shorthand(returnType),
           allowedCallers: allowedCallers,
           requiresUserActivation: requiresUserActivation,
           parameters: parameters,
           atLeastOneOf: atLeastOneOf,
           additionalParameters: additionalParameters,
           additionalParametersType: additionalParametersType,
           deprecated: deprecated,
           deprecatedReason: deprecatedReason,
         ),
       );

  const FunctionApi._preserve({
    required String this._name,
    required this._argumentSchema,
    required this._functionDefinition,
    required A2uiReturnType this._returnType,
    required this._description,
    required AllowedCallers? allowedCallers,
    required bool? requiresUserActivation,
    required this.definition,
  }) : _declaredAllowedCallers = allowedCallers,
       _declaredRequiresUserActivation = requiresUserActivation;

  /// Who may invoke this function. An agent's `callRendererFunction` is
  /// refused unless this allows the agent.
  AllowedCallers get allowedCallers =>
      declaredAllowedCallers ?? AllowedCallers.rendererOnly;

  /// Whether the function runs only from a user activation, such as an
  /// action the user triggered, and not from a dynamic value.
  bool get requiresUserActivation => declaredRequiresUserActivation ?? false;
}

/// A function implementation that can be registered with a catalog.
abstract class FunctionImplementation extends FunctionApi {
  const FunctionImplementation({
    required super.name,
    required super.argumentSchema,
    super.returnType,
    super.description,
    super.allowedCallers,
    super.requiresUserActivation,
    super.definition,
  });

  /// Creates a [FunctionImplementation] backed by a canonical
  /// [FunctionDefinition].
  const FunctionImplementation.fromDefinition(super.functionDefinition)
    : super.fromDefinition();

  /// Ergonomically defines a [FunctionImplementation] using typed
  /// [ParameterDefinition]s without importing `json_schema_builder`.
  FunctionImplementation.define({
    required super.name,
    super.parameters,
    super.returnTypeDefinition,
    super.returnType,
    super.description,
    super.allowedCallers,
    super.requiresUserActivation,
    super.atLeastOneOf,
    super.additionalParameters,
    super.additionalParametersType,
    super.deprecated,
    super.deprecatedReason,
  }) : super.define();

  /// Executes the function. Can return a static value, a [Future], or a
  /// [ReadonlySignal].
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]);
}

/// A function a renderer's catalog declares without implementing it: a
/// schema-only declaration.
///
/// It lets a catalog of [FunctionImplementation]s, which is what a renderer's
/// `MessageProcessor` holds, declare a function that runs on the agent. From
/// v1.0, a call to it is checked against [allowedCallers],
/// [requiresUserActivation] and [argumentSchema], and is then sent to the
/// agent with `callAgentFunction`, its arguments carrying the schema's
/// defaults. Without a way to reach the agent, such as before v1.0, the call
/// fails with an `EXPRESSION_ERROR`. An agent's `callRendererFunction` naming
/// it is refused, since the renderer cannot run it.
class SchemaOnlyFunction extends FunctionImplementation {
  /// Creates a schema-only declaration, with the parameters [FunctionApi]
  /// takes.
  const SchemaOnlyFunction({
    required super.name,
    required super.argumentSchema,
    super.returnType,
    super.description,
    super.allowedCallers,
    super.requiresUserActivation,
    super.definition,
  });

  /// Declares [api], such as a function read by [Catalog.fromJson], without
  /// an implementation, keeping its signature and [definition].
  SchemaOnlyFunction.fromApi(FunctionApi api)
    : super(
        name: api.name,
        argumentSchema: api.argumentSchema,
        returnType: api.returnType,
        description: api.description,
        allowedCallers: api.declaredAllowedCallers,
        requiresUserActivation: api.declaredRequiresUserActivation,
        definition: api.definition,
      );

  /// Throws [UnsupportedError]: the function runs on the agent, not here.
  @override
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]) => throw UnsupportedError(
    "Function '$name' is schema-only and has no implementation on this "
    'renderer.',
  );
}

/// Invocation metadata passed to an [AgentFunctionHandler].
class AgentFunctionContext {
  /// The catalog the called function belongs to.
  final String catalogId;

  /// The surface the call was made from.
  final String surfaceId;

  /// The call's `functionCallId`, which the response copies.
  final String functionCallId;

  const AgentFunctionContext({
    required this.catalogId,
    required this.surfaceId,
    required this.functionCallId,
  });
}

/// A sync or async handler that executes an [AgentFunction] on the agent.
///
/// It receives the call's validated `args`, with schema defaults applied, and
/// the [AgentFunctionContext] of the call, and returns the JSON value to send
/// back. A handler that has no use for the context ignores the second
/// parameter: `(args, _) => ...`.
typedef AgentFunctionHandler = FutureOr<Object?> Function(
  Map<String, dynamic> args,
  AgentFunctionContext context,
);

/// A catalog function whose handler runs on the agent over `callAgentFunction`.
///
/// Subclasses [FunctionApi] rather than [FunctionImplementation], so it carries
/// no renderer-side `execute` method and any renderer core given a catalog
/// containing an [AgentFunction] treats it as a schema-only declaration and
/// forwards calls to the agent.
///
/// Add agent functions to an existing catalog with
/// `catalog.copyWith(agentFunctions: [...])`, or list them in `functions` when
/// building a catalog from scratch.
class AgentFunction extends FunctionApi {
  /// The sync or async callback that runs when a renderer calls this function.
  final AgentFunctionHandler handler;

  /// The schema-only [FunctionApi] this [AgentFunction] was built from via
  /// [AgentFunction.fromApi], or null for a standalone [AgentFunction].
  final FunctionApi? declaration;

  /// Creates a standalone agent function.
  ///
  /// Its [allowedCallers] is [AllowedCallers.rendererOnly]: only the renderer
  /// calls an agent function. To keep another value a catalog declares, wrap
  /// the declaration with [AgentFunction.fromApi].
  const AgentFunction({
    required super.name,
    required super.argumentSchema,
    super.returnType = A2uiReturnType.any,
    super.description,
    super.requiresUserActivation,
    required this.handler,
  }) : declaration = null;

  /// Creates a standalone [AgentFunction] backed by a canonical
  /// [FunctionDefinition].
  const AgentFunction.fromDefinition(
    super.functionDefinition, {
    required this.handler,
  }) : declaration = null,
       super.fromDefinition();

  /// Ergonomically defines a standalone [AgentFunction] using typed
  /// [ParameterDefinition]s without importing `json_schema_builder`.
  AgentFunction.define({
    required super.name,
    super.parameters,
    super.returnTypeDefinition,
    super.returnType = A2uiReturnType.any,
    super.description,
    super.requiresUserActivation,
    super.atLeastOneOf,
    super.additionalParameters,
    super.additionalParametersType,
    super.deprecated,
    super.deprecatedReason,
    required this.handler,
  }) : declaration = null,
       super.define();

  const AgentFunction._fromApi({
    required super.name,
    required super.argumentSchema,
    required super.functionDefinition,
    required super.returnType,
    required super.description,
    required super.allowedCallers,
    required super.requiresUserActivation,
    required super.definition,
    required this.handler,
    required FunctionApi this.declaration,
  }) : super._preserve();

  /// Attaches [handler] to an existing schema-only [FunctionApi] declaration,
  /// such as one read by [Catalog.fromJson].
  ///
  /// `catalog.copyWith(agentFunctions: [...])` puts the result in place of
  /// [api], so the catalog document is unchanged.
  ///
  /// The result keeps [api]'s [allowedCallers] and its [definition], so the
  /// catalog document writes the declaration as it was.
  ///
  /// Throws [ArgumentError] if [api] is already an [AgentFunction] (use
  /// [withHandler] to rebind one), and [A2uiCatalogError] if [api] declares
  /// `allowedCallers: agentOnly`, which a renderer may never call, or
  /// `requiresUserActivation: true` with `allowedCallers` other than
  /// `rendererOnly`, which the v1.0 catalog schema forbids.
  factory AgentFunction.fromApi(FunctionApi api, AgentFunctionHandler handler) {
    if (api is AgentFunction) {
      throw ArgumentError.value(api, 'api', 'api is already an AgentFunction.');
    }
    if (api.allowedCallers == AllowedCallers.agentOnly) {
      throw A2uiCatalogError(
        "Function '${api.name}' declares allowedCallers 'agentOnly', so a "
        "renderer can't call it and it can't be an agent function.",
      );
    }
    if (api.requiresUserActivation &&
        api.allowedCallers != AllowedCallers.rendererOnly) {
      throw A2uiCatalogError(
        "Function '${api.name}' declares requiresUserActivation with "
        "allowedCallers '${api.allowedCallers.jsonValue}'; a function that "
        "requires user activation must be 'rendererOnly'.",
      );
    }
    return AgentFunction._fromApi(
      name: api.name,
      argumentSchema: api._argumentSchema,
      functionDefinition: api._functionDefinition,
      returnType: api.returnType,
      description: api.description,
      allowedCallers: api.declaredAllowedCallers,
      requiresUserActivation: api.declaredRequiresUserActivation,
      definition: api.definition,
      handler: handler,
      declaration: api,
    );
  }

  /// A copy of this agent function bound to [handler], with the same name,
  /// schema, description and [allowedCallers].
  ///
  /// A function built with [AgentFunction.fromApi] is rebuilt from the same
  /// [declaration], so `catalog.copyWith(agentFunctions: [...])` still puts it
  /// in place of that declaration.
  AgentFunction withHandler(AgentFunctionHandler handler) {
    final FunctionApi? declaration = this.declaration;
    if (declaration != null) return AgentFunction.fromApi(declaration, handler);
    if (_functionDefinition case final FunctionDefinition def) {
      return AgentFunction.fromDefinition(def, handler: handler);
    }
    return AgentFunction(
      name: name,
      argumentSchema: argumentSchema,
      returnType: returnType,
      description: description,
      requiresUserActivation: declaredRequiresUserActivation,
      handler: handler,
    );
  }
}

/// A catalog whose components and functions carry schemas only.
///
/// What [Catalog.fromJson] produces, and what agents work with: they prompt
/// and validate against signatures but never evaluate a function. A renderer
/// that evaluates functions needs a catalog of [FunctionImplementation]s
/// instead.
typedef CatalogApi = Catalog<ComponentApi, FunctionApi>;

/// The former name of [CatalogApi].
@Deprecated('Use CatalogApi instead.')
typedef SchemaCatalog = CatalogApi;

/// A collection of available components and functions.
///
/// [C] is the component representation and [F] the function representation.
/// For renderers, [F] is [FunctionImplementation], for agents [F] is
/// [FunctionApi].
///
/// For a catalog that declares no functions, pass `Never`
/// (see https://dart.dev/language/built-in-types).
///
/// The catalog is a model of a catalog document: [Catalog.fromJson] reads a
/// document into the model, keeping each component and function schema as
/// the document wrote it, and [toJson] writes the model back, so
/// `Catalog.fromJson(document).toJson()` equals `document`. [toJson],
/// [validationSchema] and [resolvedComponentSchemas] are computed from the
/// model on first access and cached on the instance.
class Catalog<C extends ComponentApi, F extends FunctionApi> {
  /// The JSON Schema dialect a catalog document declares.
  static const String jsonSchemaDialect =
      'https://json-schema.org/draft/2020-12/schema';

  /// The catalog id, from the document's `catalogId` field.
  final String id;

  /// The document's `$schema`, the JSON Schema dialect it is written in, or
  /// null when it declares none.
  final String? schemaDialect;

  /// The document's `$id`, when it declares one.
  ///
  /// Kept separate from [id]: `catalogId` names the catalog, `$id` is the base
  /// that relative references in the document resolve against. Published
  /// catalogs give them the same value, but nothing requires it.
  final String? schemaId;

  /// The document's `title`, when it declares one.
  final String? title;

  /// The document's `description`, when it declares one.
  final String? description;

  /// The protocol version the catalog targets: the one its document declares
  /// as `protocolVersion`, or else the one it was read or defined with.
  ///
  /// Selects the validation rules applied to payloads drawing on this catalog:
  /// v1.0 and later use the v1.0 rules (`@path` and `@call`, UAX #31
  /// identifiers, reserved `@` keys), anything else, including none, the v0.9
  /// rules. A surface accepts only catalogs whose version is compatible with
  /// its own (see `isCatalogVersionCompatible`): null means unversioned, which
  /// predates the field and so is pre-v1.0, so a v0.9 or v0.9.1 surface
  /// accepts the catalog and a v1.0 or later surface rejects it.
  /// [validationSchema] writes it as the bare semantic version
  /// ([A2uiProtocolVersion.semverValue]), the spelling the catalog definition
  /// schema requires, when the document declares it.
  final A2uiProtocolVersion? protocolVersion;

  /// The document's `protocolVersion` as it is written, or null when the
  /// document declares none.
  final String? _declaredProtocolVersion;

  /// Markdown design guidelines for this catalog, which agents add to the
  /// prompt alongside its components and functions.
  final String? instructions;

  final Map<String, C> components;
  final Map<String, F> functions;
  final Schema? themeSchema;

  /// The agent functions registered on this catalog, keyed by name.
  ///
  /// Every entry in [agentFunctions] also appears in [functions], so
  /// [toJson], [validationSchema], [copyWith], and [derive] keep both maps
  /// synchronized.
  late final Map<String, AgentFunction> agentFunctions = Map.unmodifiable({
    for (final MapEntry<String, F> entry in functions.entries)
      if (entry.value case final AgentFunction fn) entry.key: fn,
  });

  /// The functions that run on the renderer, keyed by name: every entry of
  /// [functions] that is neither an [AgentFunction] nor a
  /// [SchemaOnlyFunction].
  late final Map<String, F> rendererFunctions = Map.unmodifiable({
    for (final MapEntry<String, F> entry in functions.entries)
      if (entry.value is! AgentFunction && entry.value is! SchemaOnlyFunction)
        entry.key: entry.value,
  });

  /// The document's shared named definitions: its `$defs`, except `theme`
  /// when [themeSchema] was read from there, and the `anyComponent` and
  /// `anyFunction` unions, which [toJson] computes from [components] and
  /// [functions].
  ///
  /// Component and function schemas reference these as `#/$defs/<name>`.
  /// [validationSchema] bundles the ones they reach.
  final Map<String, Object?> definitions;

  /// The document's top-level keys that this model has no field for, which
  /// [toJson] writes back as they are.
  final Map<String, Object?> _otherFields;

  /// Where [toJson] writes the parts of the document that may be laid out
  /// in more than one way.
  final _DocumentLayout _layout;

  /// Canonical catalog-local reusable leaf data types when declared through
  /// [CatalogModel], [Catalog.fromDocument], or `Catalog(..., types: ...)`.
  final Map<String, TypeDefinition> _canonicalTypes;

  /// Canonical surface-level data properties when declared through
  /// [CatalogModel], [Catalog.fromDocument], or
  /// `Catalog(..., surfaceProperties: ...)`.
  final SurfacePropertiesDefinition? _surfaceProperties;

  /// Optional catalog-level metadata (`{extensions: {...}}`).
  final Map<String, Object?>? _metadata;

  /// Optional `$schema` URI preserved from a parsed Catalog Document.
  final String? _documentSchemaUri;

  late final Map<String, TypeDefinition> _effectiveCanonicalTypes =
      _canonicalTypes.isNotEmpty || definitions.isEmpty
      ? _canonicalTypes
      : Map<String, TypeDefinition>.unmodifiable(
          JsonSchemaCodec.extractLeafTypes(
            definitions,
            atLeastV1: _isAtLeastV1,
          ),
        );

  /// Canonical catalog-local reusable leaf data types.
  ///
  /// Returns explicitly declared `types:` without touching JSON Schema, and
  /// lazily extracts leaf types from legacy `definitions:` only when needed.
  Map<String, TypeDefinition> get types => _effectiveCanonicalTypes;

  /// Package-internal alias for [types].
  @internal
  Map<String, TypeDefinition> get canonicalTypes => _effectiveCanonicalTypes;

  /// Package-internal access to canonical [SurfacePropertiesDefinition] when
  /// explicitly supplied, or `null`.
  @internal
  SurfacePropertiesDefinition? get canonicalSurfaceProperties =>
      _surfaceProperties;

  /// The canonical, JSON-Schema-free [CatalogModel] representing this catalog.
  ///
  /// For catalogs constructed via [Catalog.fromModel], [Catalog.fromDocument],
  /// or canonical `.define(...)` APIs, this returns the canonical definitions
  /// directly. For legacy JSON Schema catalogs, it translates on demand via
  /// [JsonSchemaCodec] and caches the result.
  late final CatalogModel model = _buildModel();

  CatalogModel _buildModel() {
    final bool atLeastV1 = _isAtLeastV1;
    final Map<String, TypeDefinition> resolvedTypes = _canonicalTypes.isNotEmpty
        ? _canonicalTypes
        : JsonSchemaCodec.extractLeafTypes(definitions, atLeastV1: atLeastV1);
    final SurfacePropertiesDefinition? resolvedSurfaceProps =
        _surfaceProperties ??
        (themeSchema != null
            ? JsonSchemaCodec.surfacePropertiesFromJsonSchema(
                themeSchema!.value,
                definitions: definitions,
                knownTypes: resolvedTypes,
                atLeastV1: atLeastV1,
              )
            : null);
    final Map<String, Object?>? resolvedMetadata =
        _metadata ??
        (_otherFields['metadata'] is Map
            ? (_otherFields['metadata']! as Map).cast<String, Object?>()
            : null);
    final bool needsLegacyDoc =
        components.values.any((c) => !c.hasCanonicalDefinition) ||
        functions.values.any((f) => !f.hasCanonicalDefinition);
    final Map<String, Object?>? legacyDoc = needsLegacyDoc ? _document : null;

    return CatalogModel(
      schemaUri: _documentSchemaUri,
      catalogId: id,
      protocolVersion: protocolVersion,
      declaredProtocolVersion: _declaredProtocolVersion,
      title: title,
      description: description,
      instructions: instructions,
      metadata: resolvedMetadata,
      types: Map.unmodifiable(resolvedTypes),
      surfaceProperties: resolvedSurfaceProps,
      components: List.unmodifiable([
        for (final C comp in components.values)
          if (comp.hasCanonicalDefinition)
            comp.definition
          else
            JsonSchemaCodec.componentSchemaToDefinition(
              comp.name,
              comp.schema.value,
              definitions: definitions,
              rootDoc: legacyDoc,
              knownTypes: resolvedTypes,
              atLeastV1: atLeastV1,
              allowedParents: comp.allowedParents,
              allowedChildren: comp.allowedChildren,
              metadata: comp.metadata,
              isCheckableHint: isComponentCheckable(comp.name),
            ),
      ]),
      functions: List.unmodifiable([
        for (final F fn in functions.values)
          if (fn.hasCanonicalDefinition)
            fn.functionDefinition
          else
            JsonSchemaCodec.functionSchemaToDefinition(
              name: fn.name,
              argumentSchema: fn.argumentSchema.value,
              returnType: fn.returnType,
              description: fn.description,
              allowedCallers: fn.declaredAllowedCallers,
              requiresUserActivation: fn.declaredRequiresUserActivation,
              definitions: definitions,
              rootDoc: legacyDoc,
              knownTypes: resolvedTypes,
              atLeastV1: atLeastV1,
            ),
      ]),
    );
  }

  /// Serializes this catalog to an A2UI Catalog Document
  /// (`formatVersion: "1.0"`).
  Map<String, Object?> toDocument() => serializeCatalogDocument(model);

  /// Emits a clean spec-compliant JSON Schema catalog document from [model].
  Map<String, Object?> toJsonSchema() =>
      JsonSchemaCodec.toJsonSchema(model, protocolVersion: protocolVersion);

  /// The component name the protocol reserves for the surface itself.
  static const String reservedComponentName = 'Surface';

  /// The `common_types.json` document this catalog's shared-type pointers
  /// resolve against: the embedded v1.0 document when [protocolVersion] is
  /// 1.0 or later, and the v0.9 document otherwise, including when no
  /// version is declared.
  ///
  /// Decoded once per catalog and shared by [refMap], [validationSchema] and
  /// the renderer's binders, so treat it as read-only. Internal to this
  /// package: callers that need the document call
  /// `commonTypesForProtocolVersion`.
  @internal
  late final Map<String, Object?> commonTypesSchema =
      commonTypesForProtocolVersion(protocolVersion);

  /// Which properties of each component type reference other components.
  ///
  /// Graph validation and node resolution both read this map, so a child
  /// reference the validator checks is one the resolver mounts. Built directly
  /// from canonical [ComponentDefinition]s when available, falling back to
  /// [ReferenceSchemaReader] for legacy raw-schema components.
  late final ComponentRefMap refMap = ComponentRefMap.fromCatalog(this);

  /// Throws [A2uiCatalogError] when two components or two functions share a
  /// name, when a component is named [reservedComponentName], when a
  /// function name starts with `@`, which the protocol reserves for its own
  /// functions, when a function declares [A2uiReturnType.validationResult]
  /// on a catalog whose effective protocol version is below 1.0 (an omitted
  /// [protocolVersion] is pre-v1.0), or when an [AgentFunction]'s local
  /// `$defs` defines a name differently from [definitions] or from another
  /// agent function's local `$defs`. Identical definitions are accepted.
  ///
  /// [toJson] writes [protocolVersion] as the document's `protocolVersion`
  /// unless [declaresProtocolVersion] is false, as for a catalog published
  /// before the field existed. [definitions] are the shared `$defs` the
  /// component and function schemas reference, and [schemaDialect] is the
  /// document's `$schema`.
  Catalog({
    required String id,
    required List<C> components,
    List<F> functions = const [],
    Schema? themeSchema,
    String? schemaId,
    String? title,
    String? description,
    A2uiProtocolVersion? protocolVersion,
    bool declaresProtocolVersion = true,
    String? instructions,
    String? schemaDialect = jsonSchemaDialect,
    Map<String, Object?> definitions = const {},
    Map<String, TypeDefinition> types = const {},
    SurfacePropertiesDefinition? surfaceProperties,
    Map<String, Object?>? metadata,
  }) : this._(
         id: id,
         components: components,
         functions: functions,
         themeSchema:
             themeSchema ??
             (surfaceProperties == null
                 ? null
                 : Schema.fromMap(
                     JsonSchemaCodec.surfacePropertiesToJsonSchema(
                       surfaceProperties,
                       atLeastV1:
                           protocolVersion?.isAtLeast(
                             A2uiProtocolVersion.v1_0,
                           ) ??
                           false,
                     ),
                   )),
         schemaDialect: schemaDialect,
         schemaId: schemaId,
         title: title,
         description: description,
         protocolVersion: protocolVersion,
         declaredProtocolVersion: declaresProtocolVersion
             ? protocolVersion?.semverValue
             : null,
         instructions: instructions,
         definitions: definitions.isEmpty && types.isNotEmpty
             ? <String, Object?>{
                 for (final MapEntry<String, TypeDefinition> entry
                     in types.entries)
                   entry.key: JsonSchemaCodec.typeDefinitionToJsonSchema(
                     entry.value,
                     atLeastV1:
                         protocolVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ??
                         false,
                   ),
               }
             : definitions,
         otherFields: metadata != null
             ? <String, Object?>{'metadata': metadata}
             : const {},
         layout: const _DocumentLayout(),
         canonicalTypes: types,
         surfaceProperties: surfaceProperties,
         metadata: metadata,
       );

  /// Creates a schema-only [CatalogApi] directly from a canonical
  /// [CatalogModel].
  ///
  /// Validates [model] against all Catalog Document invariants first and throws
  /// [A2uiCatalogError] on any violation.
  static CatalogApi fromModel(CatalogModel model) {
    CatalogDocumentCodec.validateModel(model);
    final bool atLeastV1 =
        model.protocolVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false;
    final Map<String, Object?> defs = {
      for (final MapEntry<String, TypeDefinition> entry in model.types.entries)
        entry.key: JsonSchemaCodec.typeDefinitionToJsonSchema(
          entry.value,
          atLeastV1: atLeastV1,
        ),
    };
    final Schema? theme = model.surfaceProperties == null
        ? null
        : Schema.fromMap(
            JsonSchemaCodec.surfacePropertiesToJsonSchema(
              model.surfaceProperties!,
              atLeastV1: atLeastV1,
            ),
          );
    return Catalog<ComponentApi, FunctionApi>._(
      id: model.catalogId,
      components: [
        for (final ComponentDefinition comp in model.components)
          ComponentApi.fromDefinition(comp),
      ],
      functions: [
        for (final FunctionDefinition fn in model.functions)
          FunctionApi.fromDefinition(fn),
      ],
      themeSchema: theme,
      schemaDialect: jsonSchemaDialect,
      schemaId: null,
      title: model.title,
      description: model.description,
      protocolVersion: model.protocolVersion,
      declaredProtocolVersion:
          model.declaredProtocolVersion ?? model.protocolVersion?.semverValue,
      instructions: model.instructions,
      definitions: defs,
      otherFields: model.metadata != null
          ? <String, Object?>{'metadata': model.metadata}
          : const {},
      layout: const _DocumentLayout(),
      canonicalTypes: model.types,
      surfaceProperties: model.surfaceProperties,
      metadata: model.metadata,
      documentSchemaUri: model.schemaUri,
    );
  }

  /// Parses an A2UI Catalog Document (`formatVersion: "1.0"`) into a
  /// schema-only [CatalogApi].
  static CatalogApi fromDocument(
    Map<String, Object?> json, {
    String? expectedCatalogId,
    A2uiProtocolVersion? protocolVersion,
    String? catalogId,
  }) => fromModel(
    parseCatalogDocument(
      json,
      expectedCatalogId: expectedCatalogId,
      protocolVersion: protocolVersion,
      catalogId: catalogId,
    ),
  );

  Catalog._({
    required this.id,
    required List<C> components,
    required List<F> functions,
    required this.themeSchema,
    required this.schemaDialect,
    required this.schemaId,
    required this.title,
    required this.description,
    required this.protocolVersion,
    required this._declaredProtocolVersion,
    required this.instructions,
    required Map<String, Object?> definitions,
    required Map<String, Object?> otherFields,
    required this._layout,
    Map<String, TypeDefinition> canonicalTypes = const {},
    this._surfaceProperties,
    Map<String, Object?>? metadata,
    this._documentSchemaUri,
  }) : components = _indexComponents(id, components),
       functions = _indexFunctions(id, functions, protocolVersion, definitions),
       definitions = _frozenCopy(definitions)! as Map<String, Object?>,
       _otherFields = _frozenCopy(otherFields)! as Map<String, Object?>,
       _canonicalTypes = Map.unmodifiable(canonicalTypes),
       _metadata = metadata == null
           ? null
           : _frozenCopy(metadata)! as Map<String, Object?>;

  /// Adds [agentFunctions] to [functions].
  ///
  /// An agent function built with [AgentFunction.fromApi] replaces, in place,
  /// the entry it was built from; any other is appended.
  ///
  /// Throws [A2uiCatalogError] when [agentFunctions] names a function twice,
  /// when an agent function's name is taken by another function, when one
  /// built with [AgentFunction.fromApi] wraps a declaration this catalog does
  /// not have, or when the catalog's function type can't hold an
  /// [AgentFunction].
  static List<T> _withAgentFunctions<T extends FunctionApi>(
    String catalogId,
    List<T> functions,
    Iterable<AgentFunction> agentFunctions,
  ) {
    final List<AgentFunction> agentList = agentFunctions.toList();
    if (agentList.isEmpty) return functions;
    final merged = List<T>.of(functions);
    final positions = <String, int>{
      for (var i = 0; i < merged.length; i++) merged[i].name: i,
    };
    final added = <String>{};
    for (final agentFn in agentList) {
      if (agentFn is! T) {
        throw A2uiCatalogError(
          "Catalog '$catalogId' with function type '$T' cannot hold "
          "AgentFunction '${agentFn.name}'; use CatalogApi.",
          catalogId: catalogId,
        );
      }
      final String name = agentFn.name;
      if (!added.add(name)) {
        throw A2uiCatalogError(
          "Catalog '$catalogId' was given more than one agent function "
          "named '$name'.",
          catalogId: catalogId,
        );
      }
      final FunctionApi? declaration = agentFn.declaration;
      final int? position = positions[name];
      if (position == null) {
        if (declaration != null) {
          throw A2uiCatalogError(
            "Agent function '$name' was built with AgentFunction.fromApi, "
            "but catalog '$catalogId' declares no function '$name' for it to "
            'replace. Build it with the AgentFunction constructor instead, '
            "or wrap this catalog's own declaration.",
            catalogId: catalogId,
          );
        }
        positions[name] = merged.length;
        merged.add(agentFn as T);
      } else if (declaration != null &&
          identical(merged[position], declaration)) {
        merged[position] = agentFn as T;
      } else if (declaration != null) {
        throw A2uiCatalogError(
          "Agent function '$name' was built with AgentFunction.fromApi from a "
          "different declaration than the one in catalog '$catalogId', such "
          'as one from a reloaded or copied catalog. Build it from this '
          "catalog's entry instead.",
          catalogId: catalogId,
        );
      } else {
        throw A2uiCatalogError(
          "Catalog '$catalogId' already declares a function named '$name', "
          "so an agent function can't use that name: a renderer that "
          'implements the other function would run it instead of calling '
          'the agent. Give the agent function its own name, or build it with '
          "AgentFunction.fromApi from the catalog's declaration.",
          catalogId: catalogId,
        );
      }
    }
    return merged;
  }

  static List<T> _stripAgentFunctions<T extends FunctionApi>(
    Iterable<T> functions,
  ) => <T>[
    for (final T fn in functions)
      if (fn is! AgentFunction)
        fn
      else if (fn.declaration case final T decl)
        decl,
  ];

  static Map<String, T> _indexComponents<T extends ComponentApi>(
    String catalogId,
    List<T> items,
  ) {
    final byName = <String, T>{};
    for (final item in items) {
      if (item.name == reservedComponentName) {
        throw A2uiCatalogError(
          "Catalog '$catalogId' declares a component named "
          "'$reservedComponentName', which is reserved.",
          catalogId: catalogId,
        );
      }
      _addUnique(byName, catalogId, 'component', item.name, item);
    }
    return Map.unmodifiable(byName);
  }

  static Map<String, T> _indexFunctions<T extends FunctionApi>(
    String catalogId,
    List<T> items,
    A2uiProtocolVersion? protocolVersion,
    Map<String, Object?> definitions,
  ) {
    final bool allowsV1Features =
        protocolVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false;
    final byName = <String, T>{};
    // Each local `$defs` name an agent function declared so far, with the
    // definition and the function that declared it.
    final localDefOwners = <String, (Object?, String)>{};
    for (final item in items) {
      if (item.name.startsWith('@')) {
        throw A2uiCatalogError(
          "Catalog '$catalogId' declares a function named '${item.name}'; "
          "names starting with '@' are reserved.",
          catalogId: catalogId,
        );
      }
      if (item is AgentFunction) {
        if (!allowsV1Features) {
          throw A2uiCatalogError(
            "AgentFunction '${item.name}' on catalog '$catalogId' requires "
            'protocolVersion 1.0 or later (got '
            '${protocolVersion?.semverValue ?? '0.9'}).',
            catalogId: catalogId,
          );
        }
        try {
          assertUax31Identifier(
            item.name,
            context: "function identifier '${item.name}'",
          );
          final Iterable<String> argNames = item.hasCanonicalDefinition
              ? item.functionDefinition.parameters.map((p) => p.name)
              : _agentFunctionParameterNames(
                  item.argumentSchema.value,
                  definitions,
                );
          for (final arg in argNames) {
            assertUax31Identifier(
              arg,
              context: "argument identifier '$arg' in function '${item.name}'",
            );
          }
        } on A2uiCatalogError catch (error) {
          throw A2uiCatalogError(error.message, catalogId: catalogId);
        }
        if (!item.hasCanonicalDefinition) {
          _checkLocalDefs(
            catalogId,
            item.name,
            _localDefs(item.argumentSchema.value),
            definitions,
            localDefOwners,
          );
        }
      }
      if (!allowsV1Features &&
          item.returnType == A2uiReturnType.validationResult) {
        throw A2uiCatalogError(
          "Function '${item.name}' declares returnType 'validationResult', "
          'which protocol ${protocolVersion?.semverValue ?? '0.9'} does not '
          'define; declare protocolVersion 1.0 or later.',
          catalogId: catalogId,
        );
      }
      _addUnique(byName, catalogId, 'function', item.name, item);
    }
    return Map.unmodifiable(byName);
  }

  /// Throws [A2uiCatalogError] when agent function [functionName] declares a
  /// local `$defs` entry, in [localDefs], whose name the catalog's
  /// [definitions] or an earlier agent function, in [owners], defines
  /// differently.
  ///
  /// A local `#/$defs/<name>` resolves against the catalog's definitions and
  /// the function's own, and [toJson] writes them all to one `$defs`, so a
  /// name may have only one definition. Records [localDefs] in [owners].
  static void _checkLocalDefs(
    String catalogId,
    String functionName,
    Map<String, Object?> localDefs,
    Map<String, Object?> definitions,
    Map<String, (Object?, String)> owners,
  ) {
    for (final MapEntry<String, Object?> entry in localDefs.entries) {
      final String defName = entry.key;
      if (definitions.containsKey(defName) &&
          !_jsonEquals(definitions[defName], entry.value)) {
        throw A2uiCatalogError(
          "Agent function '$functionName' defines \$defs '$defName' "
          'differently from the catalog.',
          catalogId: catalogId,
        );
      }
      if (owners[defName] case (final Object? other, final String owner)
          when owner != functionName && !_jsonEquals(other, entry.value)) {
        throw A2uiCatalogError(
          "Agent function '$functionName' defines \$defs '$defName' "
          "differently from agent function '$owner'.",
          catalogId: catalogId,
        );
      }
      owners.putIfAbsent(defName, () => (entry.value, functionName));
    }
  }

  /// The local `$defs` of an agent function's [schema]: those of the
  /// function definition, when [schema] is one, and those of its `args`,
  /// which take precedence.
  static Map<String, Object?> _localDefs(Object? schema) {
    final Object? args = _agentFunctionArgs(schema);
    return <String, Object?>{
      if (schema case {r'$defs': final Map<Object?, Object?> outer})
        ...outer.cast<String, Object?>(),
      if (!identical(args, schema))
        if (args case {r'$defs': final Map<Object?, Object?> inner})
          ...inner.cast<String, Object?>(),
    };
  }

  /// The `args` schema of an agent function's [schema], which is either that
  /// schema itself or a whole function definition.
  static Object? _agentFunctionArgs(Object? schema) {
    if (schema case {'properties': final Map<Object?, Object?> properties}
        when (properties.containsKey('@call') ||
                properties.containsKey('call')) &&
            properties['args'] is Map) {
      return properties['args'];
    } else if (schema case {'parameters': final Map<Object?, Object?> params}) {
      return params;
    }
    return schema;
  }

  /// The parameter names an agent function's [schema] declares.
  ///
  /// [schema] is the schema of the function's `args`, or a whole function
  /// definition, whose `args` (or shorthand `parameters`) is read instead.
  /// Names come from `properties`, from the members of `allOf`, `anyOf` and
  /// `oneOf`, from local `#/$defs/...` references (followed as JSON Pointers)
  /// into the `$defs` of the function definition and its `args`, or the
  /// catalog's [definitions], and from a shorthand map of parameter names to
  /// schemas.
  static Iterable<String> _agentFunctionParameterNames(
    Object? schema,
    Map<String, Object?> definitions,
  ) {
    final Object? args = _agentFunctionArgs(schema);
    // A local reference resolves against the function's own `$defs`, then
    // those of its `args`, over the catalog's.
    final defs = <String, Object?>{...definitions, ..._localDefs(schema)};
    final names = <String>{};
    final visited = <String>{};

    void collect(Object? node) {
      if (node is! Map) return;
      var structured = false;
      if (node['properties'] case final Map<Object?, Object?> properties) {
        structured = true;
        names.addAll(properties.keys.whereType<String>());
      }
      for (final key in const ['allOf', 'anyOf', 'oneOf']) {
        if (node[key] case final List<Object?> members) {
          structured = true;
          members.forEach(collect);
        }
      }
      if (node[r'$ref'] case final String ref) {
        structured = true;
        const prefix = r'#/$defs/';
        if (ref.startsWith(prefix) && visited.add(ref)) {
          collect(followJsonPointer(defs, '/${ref.substring(prefix.length)}'));
        }
      }
      if (structured) return;
      if (node['type'] is! String &&
          !node.containsKey('not') &&
          node.values.every((v) => v is Map || v is bool)) {
        names.addAll(
          node.keys.whereType<String>().where((k) => !k.startsWith(r'$')),
        );
      }
    }

    collect(args);
    return names;
  }

  static void _addUnique<T>(
    Map<String, T> byName,
    String catalogId,
    String kind,
    String name,
    T item,
  ) {
    if (byName.containsKey(name)) {
      throw A2uiCatalogError(
        "Catalog '$catalogId' declares more than one $kind named '$name'.",
        catalogId: catalogId,
      );
    }
    byName[name] = item;
  }

  /// Parses a catalog document into a schema-only [Catalog].
  ///
  /// Each component and function keeps its schema as the document wrote it,
  /// and every other part of the document is read into a field of the
  /// catalog, so [toJson] writes the document back. Accepts both forms of
  /// `functions`: the map of name to JSON schema used by published catalog
  /// documents, and the list of definitions used by inline catalogs in
  /// renderer capabilities.
  ///
  /// A declared `protocolVersion` is read as a semantic version
  /// ([A2uiProtocolVersion.tryParseSemVer]), so `1.0`, `v1.0` and `1.0.0` all
  /// name v1.0. When the document declares none, as documents written before
  /// v1.0 do not, [protocolVersion] is used instead; with neither the catalog
  /// is pre-v1.0. The version gates function capabilities
  /// (`returnType: 'validationResult'` requires 1.0 or later), and a surface
  /// checks it against its own. From v1.0, component names, their property
  /// names, function names and argument names must be UAX #31 identifiers.
  ///
  /// A document whose `anyComponent` or `anyFunction` union lists only some
  /// of its components or functions defines only the listed ones.
  ///
  /// [catalogId], when given, is the catalog's id in place of the one the
  /// document declares. It is required for a document that declares none,
  /// such as the published v0.8 basic catalog.
  ///
  /// Throws [A2uiCatalogError] if the document is malformed, has no catalog
  /// id, conflicts with [expectedCatalogId], declares a `protocolVersion`
  /// this SDK does not implement, or holds a local `$ref` that names
  /// nothing. A v1.0 document also throws when it holds a `$ref` to a
  /// document other than itself and `common_types.json`, such as another
  /// catalog; such a reference is never fetched.
  static CatalogApi fromJson(
    Map<String, Object?> json, {
    String? expectedCatalogId,
    A2uiProtocolVersion? protocolVersion,
    String? catalogId,
  }) {
    if (isCatalogDocument(json)) {
      return fromDocument(
        json,
        expectedCatalogId: expectedCatalogId,
        protocolVersion: protocolVersion,
        catalogId: catalogId,
      );
    }
    final Object? rawId = catalogId ?? json['catalogId'];
    if (rawId is! String || rawId.isEmpty) {
      throw A2uiCatalogError(
        "Catalog document must declare a non-empty string 'catalogId', or "
        'one must be passed as catalogId.',
      );
    }
    if (expectedCatalogId != null && expectedCatalogId != rawId) {
      throw A2uiCatalogError(
        "Catalog id mismatch: expected '$expectedCatalogId' but the document "
        "declares '$rawId'.",
        catalogId: rawId,
      );
    }

    final Set<String>? allowedComponents = _extractAllowedRefs(
      json,
      'anyComponent',
      '#/components/',
    );
    final Set<String>? allowedFunctions = _extractAllowedRefs(
      json,
      'anyFunction',
      '#/functions/',
    );

    final Object? rawVersion = json['protocolVersion'];
    final A2uiProtocolVersion? declaredVersion = _parseProtocolVersion(
      rawVersion,
      rawId,
    );
    final A2uiProtocolVersion? version = declaredVersion ?? protocolVersion;
    if (version?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false) {
      _checkExternalRefs(json, rawId);
    }

    // Expanding the local references checks that each names something, and
    // lets the identifier check see names reached through them. The
    // expanded copy is not kept: the model holds the schemas as written.
    final inlined = inlineLocalRefs(json, json)! as Map<String, Object?>;
    if (version?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false) {
      _checkIdentifiers(inlined, rawId);
    }

    final Object? rawDefs = json[r'$defs'];
    if (rawDefs != null && rawDefs is! Map) {
      throw A2uiCatalogError(
        r"Catalog '$defs' must be an object.",
        catalogId: rawId,
      );
    }
    final Map<String, Object?> defs = rawDefs is Map
        ? rawDefs.cast<String, Object?>()
        : const {};

    final List<ComponentApi> components = _parseComponents(
      json['components'],
      rawId,
      allowedComponents,
      defs,
    );
    final Object? rawFunctions = json['functions'];
    if (version?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false) {
      // Before `$defs.anyFunction` filters the functions, as Python and
      // TypeScript do, so a left-out function cannot hide an invalid pair.
      _checkAllUserActivationCallers(rawFunctions, rawId);
    }
    final List<FunctionApi> functions = _parseFunctions(
      rawFunctions,
      rawId,
      allowedFunctions,
    );

    final Object? topLevelTheme = json['theme'];
    final bool themeInDefs = topLevelTheme == null && defs['theme'] != null;
    final Object? theme = topLevelTheme ?? defs['theme'];

    // A union is computed from the components and functions, so it is not
    // kept when it is exactly the one this catalog computes. Any other
    // definition of the name, such as the MCP catalog's open
    // `anyComponent`, is a definition of its own.
    final bool componentUnion =
        defs.containsKey('anyComponent') &&
        _jsonEquals(
          defs['anyComponent'],
          _componentUnionOf([for (final c in components) c.name]),
        );
    final bool functionUnion =
        defs.containsKey('anyFunction') &&
        _jsonEquals(
          defs['anyFunction'],
          _functionUnionOf([for (final f in functions) f.name]),
        );

    final CatalogApi catalog = CatalogApi._(
      id: rawId,
      components: components,
      functions: functions,
      themeSchema: theme == null
          ? null
          : Schema.fromMap(
              _markRead(
                _frozenCopy(_asSchemaMap(theme))! as Map<String, Object?>,
              ),
            ),
      schemaDialect: _optionalString(json, r'$schema', rawId),
      schemaId: _optionalString(json, r'$id', rawId),
      title: _optionalString(json, 'title', rawId),
      description: _optionalString(json, 'description', rawId),
      protocolVersion: version,
      declaredProtocolVersion: rawVersion as String?,
      instructions: _optionalString(json, 'instructions', rawId),
      definitions: {
        for (final MapEntry<String, Object?> entry in defs.entries)
          if (!(entry.key == 'theme' && themeInDefs) &&
              !(entry.key == 'anyComponent' && componentUnion) &&
              !(entry.key == 'anyFunction' && functionUnion))
            entry.key: entry.value,
      },
      otherFields: {
        for (final MapEntry<String, Object?> entry in json.entries)
          if (!_documentKeys.contains(entry.key)) entry.key: entry.value,
      },
      layout: _DocumentLayout(
        writesCatalogId: json.containsKey('catalogId'),
        writesComponents: json.containsKey('components'),
        writesFunctions: rawFunctions != null,
        listsFunctions: rawFunctions is List,
        writesDefs: rawDefs != null,
        themeInDefs: theme == null ? null : themeInDefs,
        writesComponentUnion: componentUnion,
        writesFunctionUnion: functionUnion,
      ),
    );
    // Flattening each component checks its definition now, rather than when
    // a renderer or validator first needs it.
    components.forEach(catalog._flatOf);
    return catalog;
  }

  /// The string [json] holds under [key], or null when it holds none.
  ///
  /// Throws [A2uiCatalogError] when the value is not a string.
  static String? _optionalString(
    Map<String, Object?> json,
    String key,
    String catalogId,
  ) {
    final Object? value = json[key];
    if (value == null || value is String) return value as String?;
    throw A2uiCatalogError(
      "Catalog '$key' must be a string.",
      catalogId: catalogId,
    );
  }

  /// The protocol version a catalog document declares, or null when it
  /// declares none.
  ///
  /// Throws [A2uiCatalogError] when [raw] is not a string, is not a semantic
  /// version, or names a version this SDK does not implement.
  static A2uiProtocolVersion? _parseProtocolVersion(
    Object? raw,
    String catalogId,
  ) {
    if (raw == null) return null;
    if (raw is! String) {
      throw A2uiCatalogError(
        "Catalog 'protocolVersion' must be a string.",
        catalogId: catalogId,
      );
    }
    return A2uiProtocolVersion.tryParseSemVer(raw) ??
        (throw A2uiCatalogError(
          "Catalog declares protocol version '$raw'; this SDK supports only "
          '${A2uiProtocolVersion.supportedVersions}.',
          catalogId: catalogId,
        ));
  }

  /// Checks that every `$ref` in a v1.0 catalog document names a target the
  /// protocol allows: a local reference (`#/...`), `common_types.json`
  /// (relative or absolute), or `catalog.json`, the placeholder for the
  /// catalog itself.
  ///
  /// Runs on the document as written, before any reference is resolved, so a
  /// reference to another catalog is reported rather than fetched or dropped.
  ///
  /// Throws [A2uiCatalogError] naming the first unsupported reference and
  /// the JSON pointer of the `$ref` that holds it.
  static void _checkExternalRefs(Object? json, String catalogId) {
    String escape(String token) =>
        token.replaceAll('~', '~0').replaceAll('/', '~1');

    void visit(Object? node, String pointer) {
      if (node is Map) {
        for (final MapEntry<Object?, Object?> entry in node.entries) {
          final path = '$pointer/${escape('${entry.key}')}';
          final Object? value = entry.value;
          if (entry.key == r'$ref' &&
              value is String &&
              !_isSupportedRef(value)) {
            throw A2uiCatalogError(
              "Unsupported external \$ref '$value' at $path: a v1.0 catalog "
              'may only reference its own components and functions (#/...) '
              'or common_types.json.',
              catalogId: catalogId,
            );
          }
          visit(value, path);
        }
      } else if (node is List) {
        for (var i = 0; i < node.length; i++) {
          visit(node[i], '$pointer/$i');
        }
      }
    }

    visit(json, '');
  }

  /// Whether [ref] is a `$ref` target a v1.0 catalog may use.
  static bool _isSupportedRef(String ref) {
    if (ref.startsWith('#')) return true;
    final int hash = ref.indexOf('#');
    final String document = hash < 0 ? ref : ref.substring(0, hash);
    return document == 'catalog.json' ||
        document.split('/').last == 'common_types.json';
  }

  /// Checks the names a v1.0 catalog declares against UAX #31.
  ///
  /// [json] is the document after local references are inlined, so property
  /// and argument names reached through `$ref` and `allOf` are checked too.
  static void _checkIdentifiers(Map<String, Object?> json, String catalogId) {
    // Only function and argument names may start with `@`, as system
    // functions such as `@index` do.
    void check(String name, String context, {bool allowLeadingAt = false}) {
      try {
        assertUax31Identifier(
          name,
          context: context,
          allowLeadingAt: allowLeadingAt,
        );
      } on A2uiCatalogError catch (error) {
        throw A2uiCatalogError(error.message, catalogId: catalogId);
      }
    }

    // The names of an object schema's properties, including those its
    // `allOf` members declare, since flattening merges them in.
    Iterable<String> propertyNames(Object? schema) sync* {
      if (schema is! Map) return;
      if (schema['properties'] case final Map<Object?, Object?> properties) {
        yield* properties.keys.whereType<String>();
      }
      if (schema['allOf'] case final List<Object?> members) {
        for (final member in members) {
          yield* propertyNames(member);
        }
      }
    }

    // The names of a function's parameters, whether declared under a JSON
    // Schema's `properties`/`allOf` or directly as a shorthand parameter map.
    Iterable<String> parameterNames(Object? schema) sync* {
      if (schema is! Map) return;
      if (schema.containsKey('properties') || schema.containsKey('allOf')) {
        yield* propertyNames(schema);
        return;
      }
      final Iterable<MapEntry<Object?, Object?>> paramEntries = schema.entries
          .where(
            (MapEntry<Object?, Object?> e) =>
                e.key is String && !(e.key! as String).startsWith(r'$'),
          );
      if (schema['type'] is! String &&
          !schema.containsKey(r'$ref') &&
          !schema.containsKey('oneOf') &&
          !schema.containsKey('anyOf') &&
          !schema.containsKey('not') &&
          paramEntries.isNotEmpty &&
          paramEntries.every(
            (MapEntry<Object?, Object?> e) => e.value is Map || e.value is bool,
          )) {
        for (final entry in paramEntries) {
          yield entry.key! as String;
        }
      }
    }

    if (json['components'] case final Map<Object?, Object?> components) {
      for (final MapEntry<Object?, Object?> entry in components.entries) {
        final name = entry.key! as String;
        check(name, "component identifier '$name'");
        for (final String property in propertyNames(entry.value)) {
          if (_v1ComponentEnvelopeKeys.contains(property)) continue;
          check(property, "property identifier '$property' in '$name'");
        }
      }
    }
    final Object? functions = json['functions'];
    final Iterable<(String, Object?)> definitions = switch (functions) {
      final Map<Object?, Object?> map => [
        for (final MapEntry<Object?, Object?> entry in map.entries)
          (
            entry.key! as String,
            switch (entry.value) {
              {'properties': {'args': final Object? args}} => args,
              {'parameters': final Object? args} => args,
              _ => null,
            },
          ),
      ],
      final List<Object?> list => [
        for (final Object? entry in list)
          if (entry case {'name': final String name})
            (name, entry['parameters']),
      ],
      _ => const <(String, Object?)>[],
    };
    for (final (String name, Object? args) in definitions) {
      check(name, "function identifier '$name'", allowLeadingAt: true);
      for (final String arg in parameterNames(args)) {
        check(
          arg,
          "argument identifier '$arg' in function '$name'",
          allowLeadingAt: true,
        );
      }
    }
  }

  static List<String>? _parseTypeList(
    Object? raw,
    String key,
    String component,
    String catalogId,
  ) {
    if (raw == null) return null;
    if (raw is List && raw.every((Object? item) => item is String)) {
      return List<String>.unmodifiable(raw.cast<String>());
    }
    throw A2uiCatalogError(
      "Component '$component' declares a '$key' that is not a list of "
      'component type names.',
      catalogId: catalogId,
    );
  }

  static Set<String>? _extractAllowedRefs(
    Map<String, Object?> json,
    String defName,
    String prefix,
  ) {
    final Object? defs = json[r'$defs'];
    if (defs is! Map) return null;
    final Object? union = defs[defName];
    if (union is! Map) return null;
    final Object? oneOf = union['oneOf'];
    if (oneOf is! List) return null;
    final allowed = <String>{};
    for (final Object? item in oneOf) {
      if (item is Map && item[r'$ref'] is String) {
        final ref = item[r'$ref']! as String;
        if (ref.startsWith(prefix)) {
          allowed.add(
            ref
                .substring(prefix.length)
                .replaceAll('~1', '/')
                .replaceAll('~0', '~'),
          );
        }
      }
    }
    return allowed;
  }

  /// The components of a document's `components` map, each with its
  /// definition as written, except `allowedParents` and `allowedChildren`,
  /// which become fields, and leaf `#/$defs/<Name>` property references,
  /// which are inlined with a `catalogDefRef` marker.
  static List<ComponentApi> _parseComponents(
    Object? raw,
    String catalogId,
    Set<String>? allowed, [
    Map<String, Object?> defs = const {},
  ]) {
    if (raw == null) return const [];
    if (raw is! Map) {
      throw A2uiCatalogError(
        "Catalog 'components' must be an object mapping names to schemas.",
        catalogId: catalogId,
      );
    }
    final components = <ComponentApi>[];
    for (final MapEntry<Object?, Object?> entry in raw.entries) {
      final compName = entry.key! as String;
      if (allowed != null && !allowed.contains(compName)) continue;

      final Object? compVal = entry.value;
      if (compVal is! Map) {
        throw A2uiCatalogError(
          "Component '$compName' schema must be an object.",
          catalogId: catalogId,
        );
      }
      if (compVal.keys.any((k) => k is! String)) {
        throw A2uiCatalogError(
          "Component '$compName' schema keys must be strings.",
          catalogId: catalogId,
        );
      }
      final Object? parents = compVal['allowedParents'];
      final Object? children = compVal['allowedChildren'];
      final Object? rawMetadata = compVal['metadata'];
      if (rawMetadata != null) {
        try {
          validateMetadata(rawMetadata);
        } on A2uiValidationError catch (e) {
          throw A2uiCatalogError(e.message, catalogId: catalogId);
        }
      }
      final rawSchema = <String, Object?>{
        for (final MapEntry<Object?, Object?> property in compVal.entries)
          if (property.key != 'allowedParents' &&
              property.key != 'allowedChildren' &&
              property.key != 'metadata')
            property.key! as String: property.value,
      };
      final Map<String, Object?> schema = _markRead(
        _frozenCopy(_inlineLeafCatalogDefs(rawSchema, defs))!
            as Map<String, Object?>,
      );
      components.add(
        ComponentApi(
          name: compName,
          schema: Schema.fromMap(schema),
          allowedParents: _parseTypeList(
            parents,
            'allowedParents',
            compName,
            catalogId,
          ),
          allowedChildren: _parseTypeList(
            children,
            'allowedChildren',
            compName,
            catalogId,
          ),
          metadata: cloneMetadata(rawMetadata),
        ),
      );
    }
    return components;
  }

  /// The functions of a document's `functions`, each keeping its definition
  /// as written in [FunctionApi.definition], from which the other fields are
  /// read.
  static List<FunctionApi> _parseFunctions(
    Object? raw,
    String catalogId, [
    Set<String>? allowed,
  ]) {
    if (raw == null) return const [];

    // Inline form: {name, parameters, returnType} definitions.
    if (raw is List) {
      final functions = <FunctionApi>[];
      for (final Object? entry in raw) {
        if (entry is! Map) continue;
        final Object? rawName = entry['name'];
        if (allowed != null &&
            !(rawName is String && allowed.contains(rawName))) {
          continue;
        }
        if (rawName is! String || rawName.isEmpty) {
          throw A2uiCatalogError(
            "Function definition missing 'name' string.",
            catalogId: catalogId,
          );
        }
        final Object? rawDesc = entry['description'];
        if (rawDesc != null && rawDesc is! String) {
          throw A2uiCatalogError(
            "Function definition 'description' must be a string.",
            catalogId: catalogId,
          );
        }
        final definition =
            _frozenCopy(_asSchemaMap(entry))! as Map<String, Object?>;
        final AllowedCallers? allowedCallers = _parseAllowedCallers(
          definition['allowedCallers'],
          rawName,
          catalogId,
        );
        final bool? requiresUserActivation = _parseRequiresUserActivation(
          definition['requiresUserActivation'],
          rawName,
          catalogId,
        );
        functions.add(
          FunctionApi(
            name: rawName,
            description: rawDesc as String?,
            argumentSchema: _argumentSchema(definition['parameters']),
            returnType: A2uiReturnType.fromJson(
              definition['returnType'] as String? ?? 'any',
            ),
            allowedCallers: allowedCallers,
            requiresUserActivation: requiresUserActivation,
            definition: definition,
          ),
        );
      }
      return functions;
    }

    // Document form: name to JSON schema, with arguments under
    // `properties/args` and the return type under `returnType` (v1.0) or
    // `properties/returnType/const` (v0.9), or shorthand
    // `{returnType, parameters}`.
    if (raw is! Map) {
      throw A2uiCatalogError(
        "Catalog 'functions' must be an object or a list of definitions.",
        catalogId: catalogId,
      );
    }
    final functions = <FunctionApi>[];
    for (final MapEntry<Object?, Object?> entry in raw.entries) {
      final fnName = entry.key! as String;
      if (allowed != null && !allowed.contains(fnName)) continue;
      final schema =
          _frozenCopy(_asSchemaMap(entry.value))! as Map<String, Object?>;
      final Object? rawProperties = schema['properties'];
      final Map<String, Object?> properties = switch (rawProperties) {
        null => const <String, Object?>{},
        final Map<Object?, Object?> map => map.cast<String, Object?>(),
        _ => throw A2uiCatalogError(
          "Catalog function '${entry.key}' has a non-object 'properties' "
          '(got ${rawProperties.runtimeType}).',
          catalogId: catalogId,
        ),
      };
      final Object? args = properties['args'] ?? schema['parameters'];
      final Object? returnType = properties['returnType'];
      final Object? rawFnDesc = schema['description'];
      if (rawFnDesc != null && rawFnDesc is! String) {
        throw A2uiCatalogError(
          "Catalog function '$fnName' description must be a string.",
          catalogId: catalogId,
        );
      }
      final String returnTypeStr =
          (returnType is Map ? returnType[r'const'] as String? : null) ??
          (schema['returnType'] is String
              ? schema['returnType'] as String
              : null) ??
          'any';
      final AllowedCallers? allowedCallers = _parseAllowedCallers(
        schema['allowedCallers'],
        fnName,
        catalogId,
      );
      final bool? requiresUserActivation = _parseRequiresUserActivation(
        schema['requiresUserActivation'],
        fnName,
        catalogId,
      );
      functions.add(
        FunctionApi(
          name: fnName,
          description: rawFnDesc as String?,
          argumentSchema: _argumentSchema(args),
          returnType: A2uiReturnType.fromJson(returnTypeStr),
          allowedCallers: allowedCallers,
          requiresUserActivation: requiresUserActivation,
          definition: schema,
        ),
      );
    }
    return functions;
  }

  /// Checks every function of the document's `functions` [raw], whether or
  /// not `$defs.anyFunction` keeps it, against the v1.0 rule that
  /// `requiresUserActivation: true` requires `allowedCallers: rendererOnly`.
  static void _checkAllUserActivationCallers(Object? raw, String catalogId) {
    final Iterable<(String, Map<Object?, Object?>)> definitions = switch (raw) {
      final List<Object?> list => [
        for (final Object? entry in list)
          if (entry is Map && entry['name'] is String)
            (entry['name']! as String, entry),
      ],
      final Map<Object?, Object?> map => [
        for (final MapEntry<Object?, Object?> entry in map.entries)
          if (entry.key is String && entry.value is Map)
            (entry.key! as String, entry.value! as Map<Object?, Object?>),
      ],
      _ => const [],
    };
    for (final (String name, Map<Object?, Object?> definition) in definitions) {
      _checkUserActivationCallers(
        _parseAllowedCallers(definition['allowedCallers'], name, catalogId),
        _parseRequiresUserActivation(
          definition['requiresUserActivation'],
          name,
          catalogId,
        ),
        name,
        catalogId,
      );
    }
  }

  static void _checkUserActivationCallers(
    AllowedCallers? allowedCallers,
    bool? requiresUserActivation,
    String functionName,
    String catalogId,
  ) {
    if (requiresUserActivation == true &&
        allowedCallers != null &&
        allowedCallers != AllowedCallers.rendererOnly) {
      throw A2uiCatalogError(
        "Catalog function '$functionName' declares "
        'requiresUserActivation: true with allowedCallers '
        "'${allowedCallers.jsonValue}'; requiresUserActivation requires "
        "allowedCallers 'rendererOnly'.",
        catalogId: catalogId,
      );
    }
  }

  /// The argument schema [raw], a part of a frozen definition, or an empty
  /// schema when the definition gives none.
  static Schema _argumentSchema(Object? raw) {
    final Map<String, Object?> map = raw is Map<String, Object?>
        ? raw
        : _frozenCopy(_asSchemaMap(raw ?? const <String, Object?>{}))!
              as Map<String, Object?>;
    final normalized =
        map.isNotEmpty &&
            !map.containsKey('properties') &&
            map['type'] is! String &&
            !map.containsKey(r'$ref') &&
            !map.containsKey('allOf') &&
            !map.containsKey('oneOf') &&
            !map.containsKey('anyOf') &&
            !map.containsKey('not') &&
            map.values.every((v) => v is Map || v is bool)
        ? <String, Object?>{'type': 'object', 'properties': map}
        : map;
    return Schema.fromMap(_markRead(normalized));
  }

  /// Reads a function's `allowedCallers`, or null when it declares none.
  static AllowedCallers? _parseAllowedCallers(
    Object? raw,
    String functionName,
    String catalogId,
  ) {
    if (raw == null) return null;
    if (raw is! String) {
      throw A2uiCatalogError(
        "Catalog function '$functionName' allowedCallers must be a string.",
        catalogId: catalogId,
      );
    }
    try {
      return AllowedCallers.fromJson(raw);
    } on A2uiCatalogError catch (error) {
      throw A2uiCatalogError(
        "Catalog function '$functionName': ${error.message}",
        catalogId: catalogId,
        cause: error,
      );
    }
  }

  /// Reads a function's `requiresUserActivation`, or null when it declares
  /// none.
  static bool? _parseRequiresUserActivation(
    Object? raw,
    String functionName,
    String catalogId,
  ) {
    if (raw == null) return null;
    if (raw is! bool) {
      throw A2uiCatalogError(
        "Catalog function '$functionName' requiresUserActivation must be a "
        'boolean.',
        catalogId: catalogId,
      );
    }
    return raw;
  }

  static Map<String, Object?> _asSchemaMap(Object? value) {
    if (value is Map) return value.cast<String, Object?>();
    throw A2uiCatalogError('Expected a JSON schema object, got $value.');
  }

  /// Each component's schema, flattened into the shape renderers bind and
  /// validators check, by component name.
  ///
  /// Flattening merges the properties, `required` names and description of
  /// the component's `allOf` members into the schema itself, with the
  /// component's own properties winning over its mixins'; expands the
  /// standard `ComponentCommon` and `Checkable` mixins into the properties
  /// they contribute; inlines local references in the properties, except
  /// those to common types; writes references to common types as
  /// `common_types.json#/$defs/...`; and leaves out the `id`, `component`
  /// and `catalogId` envelope properties. Other keywords are kept as
  /// written, and so is an `allOf` member whose reference the catalog cannot
  /// follow.
  ///
  /// Each component is flattened from [ComponentApi.schema] and
  /// [definitions] when first needed, and the result is cached for that
  /// component. [Catalog.fromJson] flattens every component straight away,
  /// so a malformed definition fails there. To look up one component, use
  /// [resolvedComponentSchema].
  Map<String, Schema> get resolvedComponentSchemas => Map.unmodifiable({
    for (final MapEntry<String, C> entry in components.entries)
      entry.key: _flatOf(entry.value).schema,
  });

  /// The flattened schema of the component named [name], as
  /// [resolvedComponentSchemas] describes, or null when the catalog has no
  /// such component.
  Schema? resolvedComponentSchema(String name) => switch (components[name]) {
    final C component => _flatOf(component).schema,
    null => null,
  };

  /// The property names that [name]'s own schema declares (excluding
  /// `ComponentCommon` and `Checkable` mixins and inline envelope stubs).
  @internal
  Set<String> customComponentProperties(String name) =>
      switch (components[name]) {
        final C component
            when component.hasCanonicalDefinition &&
                !component.definition.containsRawJsonSchema =>
          {
            for (final ParameterDefinition p in component.definition.parameters)
              p.name,
          },
        final C component => _flatOf(component).customProperties,
        null => const <String>{},
      };

  /// Whether [name]'s schema includes the `Checkable` mixin or a check-rule
  /// array property.
  @internal
  bool isComponentCheckable(String name) => switch (components[name]) {
    final C component
        when component.hasCanonicalDefinition &&
            !component.definition.containsRawJsonSchema =>
      component.definition.checkable,
    final C component => _flatOf(component).isCheckable,
    null => false,
  };

  static const Set<String> _v1ComponentEnvelopeKeys = {
    '@catalogId',
    '@accessibility',
    '@metadata',
    '@checks',
  };

  /// The flattened schemas computed so far, by component.
  final Map<ComponentApi, _FlatComponent> _flatComponents = Map.identity();

  _FlatComponent _flatOf(ComponentApi component) =>
      _flatComponents[component] ??= _flatten(
        component.name,
        component.hasCanonicalDefinition
            ? JsonSchemaCodec.componentDefinitionToJsonSchema(
                component.definition,
                atLeastV1: _isAtLeastV1,
              )
            : component.schema.value,
      );

  /// [compMap], the schema of the component [compName], flattened as
  /// [resolvedComponentSchemas] describes.
  _FlatComponent _flatten(String compName, Map<String, Object?> compMap) {
    final Map<String, Object?> rootDoc = _document;
    final bool atLeastV1 = _isAtLeastV1;
    final (:Set<String> customProperties, :bool isCheckable) =
        _inspectAuthoredComponent(compMap, rootDoc);
    final subSchemas = <Map<String, Object?>>[];
    final unmerged = <Map<String, Object?>>[];
    _collectComponentSubSchemas(
      compMap,
      rootDoc,
      subSchemas,
      <String>{},
      atLeastV1: atLeastV1,
      unmerged: unmerged,
    );

    final mergedProperties = <String, Object?>{};
    final requiredSet = <String>{};
    final Object? rawCompDesc = compMap['description'];
    if (rawCompDesc != null && rawCompDesc is! String) {
      throw A2uiCatalogError(
        "Component '$compName' description must be a string.",
        catalogId: id,
      );
    }
    String? subSchemaDesc;

    for (final s in subSchemas) {
      final Object? subDesc = s['description'];
      if (subDesc != null && subDesc is! String) {
        throw A2uiCatalogError(
          "Component '$compName' description must be a string.",
          catalogId: id,
        );
      }
      // Subschemas run from least to most specific, so the last
      // description wins. A schema standing in for a common type, as a
      // catalog defined in code writes one, describes that type rather than
      // the component.
      if (subDesc != null && s['commonTypesRef'] == null) {
        subSchemaDesc = subDesc as String;
      }
      final Object? props = s['properties'];
      if (props is Map<String, Object?>) {
        mergedProperties.addAll(props);
      } else if (props is Map) {
        if (props.keys.any((k) => k is! String)) {
          throw A2uiCatalogError(
            "Component '$compName' property keys must be strings.",
            catalogId: id,
          );
        }
        mergedProperties.addAll(props.cast<String, Object?>());
      }
      final Object? req = s['required'];
      if (req is List) {
        for (final Object? item in req) {
          if (item is String) requiredSet.add(item);
        }
      }
    }

    // The most specific subschema's value wins, but the properties keep
    // their authored order: the component's own, then its `allOf`
    // branches (local references in place), then mixins.
    final keySubSchemas = <Map<String, Object?>>[];
    _collectComponentSubSchemas(
      compMap,
      rootDoc,
      keySubSchemas,
      <String>{},
      atLeastV1: atLeastV1,
      keyOrder: true,
    );
    final Map<String, Object?> orderedProperties = {
      for (final Map<String, Object?> s in keySubSchemas)
        if (s['properties'] case final Map<Object?, Object?> props)
          for (final String key in props.keys.whereType<String>())
            if (mergedProperties.containsKey(key)) key: mergedProperties[key],
    };

    final String? compDesc = rawCompDesc as String? ?? subSchemaDesc;

    // Leave out the envelope keys, which the message carries.
    final envelope = <String>{
      'id',
      'component',
      '@catalogId',
      if (!customProperties.contains('catalogId')) 'catalogId',
    };
    orderedProperties.removeWhere((String key, _) => envelope.contains(key));
    requiredSet.removeAll(envelope);

    // Keywords other than those merged here, such as `type`, closure
    // keywords, `anyOf` or the schema's own `$defs`, are kept as written.
    final bool isReadSchema = _readSchemas[compMap] ?? false;
    const merged = {'allOf', 'properties', 'required', 'description'};
    final cleanSchema = <String, Object?>{
      for (final MapEntry<String, Object?> entry in compMap.entries)
        if (!merged.contains(entry.key)) entry.key: entry.value,
      'description': ?compDesc,
      'properties': {
        for (final MapEntry<String, Object?> entry in orderedProperties.entries)
          entry.key: _normalizePropertyRefs(
            inlineLocalRefs(
              _normalizePropertyRefs(
                _stripInlinedCatalogDefMarkers(entry.value, isReadSchema),
                isReadSchema: isReadSchema,
                definitions: definitions,
              ),
              rootDoc,
            ),
            isReadSchema: isReadSchema,
            definitions: definitions,
          ),
      },
      if (requiredSet.isNotEmpty) 'required': requiredSet.toList()..sort(),
      if (unmerged.isNotEmpty) 'allOf': unmerged,
    };
    return _FlatComponent(
      schema: Schema.fromMap(cleanSchema),
      propertiesWithDefRefs: {
        for (final MapEntry<String, Object?> entry in orderedProperties.entries)
          entry.key: _normalizePropertyRefs(
            _keepAuthoredDefRefs(entry.value, rootDoc),
            stripCatalogDefMarker: false,
            isReadSchema: isReadSchema,
            definitions: definitions,
          ),
      },
      customProperties: Set<String>.unmodifiable(customProperties),
      isCheckable: isCheckable,
    );
  }

  static ({Set<String> customProperties, bool isCheckable})
  _inspectAuthoredComponent(
    Map<String, Object?> compMap,
    Map<String, Object?> rootDoc,
  ) {
    final customProperties = <String>{};
    var isCheckable = false;
    final visitedRefs = <String>{};

    void visit(Object? node) {
      if (node is! Map) return;
      final Object? ref = node[r'$ref'] ?? node['commonTypesRef'];
      if (ref is String) {
        if (_isComponentCommonRef(ref)) return;
        if (_isCheckableRef(ref)) {
          isCheckable = true;
          return;
        }
        if (ref.startsWith('#/') && visitedRefs.add(ref)) {
          visit(_resolveJsonPointer(rootDoc, ref));
        }
        return;
      }
      if (node['properties'] case final Map<Object?, Object?> props) {
        final bool hasInlineId = props.containsKey('id');
        for (final MapEntry<Object?, Object?> entry in props.entries) {
          final Object? key = entry.key;
          if (key is! String || key == 'id' || key == 'component') continue;
          if (_isProtocolMixinProperty(key, entry.value, hasInlineId)) {
            if (key == 'checks' || key == '@checks') isCheckable = true;
            continue;
          }
          customProperties.add(key);
        }
      }
      for (final combinator in const ['allOf', 'anyOf', 'oneOf']) {
        if (node[combinator] case final List<Object?> branches) {
          branches.forEach(visit);
        }
      }
    }

    visit(compMap);
    return (customProperties: customProperties, isCheckable: isCheckable);
  }

  /// Whether the property [key] with schema [propSchema], declared in a
  /// `properties` block, is a protocol mixin rather than one of the
  /// component's own properties.
  ///
  /// A bare `catalogId` or `metadata` written inline is the `ComponentCommon`
  /// mixin only when its `properties` block also declares `id`
  /// ([hasInlineId]), as an inlined copy of `ComponentCommon` does, and it has
  /// the standard shape: a `catalogId` of `type: string`, or a `metadata` of
  /// `type: object` whose only property is `extensions`. A reference to
  /// `ComponentCommonMetadata` is the `metadata` mixin wherever it appears.
  static bool _isProtocolMixinProperty(
    String key,
    Object? propSchema,
    bool hasInlineId,
  ) {
    if (key.startsWith('@')) return true;
    if (propSchema is! Map) return false;
    final Object? ref = propSchema['commonTypesRef'] ?? propSchema[r'$ref'];
    if (key == 'catalogId') {
      return hasInlineId && propSchema['type'] == 'string';
    }
    if (key == 'accessibility') {
      return ref is String && ref.endsWith('/AccessibilityAttributes');
    }
    if (key == 'metadata') {
      if (ref is String && ref.endsWith('/ComponentCommonMetadata')) {
        return true;
      }
      final Object? metaProps = propSchema['properties'];
      return hasInlineId &&
          propSchema['type'] == 'object' &&
          metaProps is Map &&
          metaProps.length == 1 &&
          metaProps.containsKey('extensions');
    }
    if (key == 'checks') return _isChecksRuleArraySchema(propSchema, ref);
    return false;
  }

  static bool _isChecksRuleArraySchema(
    Map<Object?, Object?> schema,
    Object? ref,
  ) {
    if (ref is String &&
        (ref.endsWith('/Checkable/properties/checks') ||
            ref.endsWith('/CheckRule'))) {
      return true;
    }
    final Object? items = schema['items'];
    if (items is! Map) return false;
    final Object? itemRef = items['commonTypesRef'] ?? items[r'$ref'];
    if (itemRef is String && itemRef.endsWith('/CheckRule')) return true;
    if (items['properties'] case final Map<Object?, Object?> itemProps) {
      return itemProps.containsKey('condition') &&
          itemProps.containsKey('message');
    }
    return false;
  }

  /// [node] with its local references inlined, except references into a
  /// definition the document [root] declares in its own `$defs`, which stay
  /// references.
  ///
  /// The built `theme`, `anyComponent` and `anyFunction` and the common
  /// types are not kept: the former are inlined as before, and
  /// [inlineLocalRefs] keeps the latter.
  static Object? _keepAuthoredDefRefs(
    Object? node,
    Map<String, Object?> root, [
    Set<String>? expanding,
  ]) {
    final Object? defs = root[r'$defs'];
    final Set<String> authored = defs is Map
        ? {
            for (final Object? name in defs.keys)
              if (name is String &&
                  !_builtDefNames.contains(name) &&
                  !isCommonTypeDef(name))
                name,
          }
        : const <String>{};
    final Object? localNodeDefs = node is Map ? node[r'$defs'] : null;
    final Set<String> localDefNames = localNodeDefs is Map
        ? localNodeDefs.keys.whereType<String>().toSet()
        : const <String>{};
    final lookupRoot = localNodeDefs is Map
        ? <String, Object?>{
            ...root,
            r'$defs': <String, Object?>{
              if (defs is Map) ...defs.cast<String, Object?>(),
              ...localNodeDefs.cast<String, Object?>(),
            },
          }
        : root;
    final Set<String> initialVisited = expanding ?? const <String>{};

    Object? visit(Object? current, Set<String> visited) {
      if (current is List) {
        return [for (final Object? item in current) visit(item, visited)];
      }
      if (current is! Map) return current;
      final Object? ref = current[r'$ref'];
      if (ref is String && ref.startsWith('#/')) {
        final String defName = ref.startsWith(r'#/$defs/')
            ? ref
                  .substring(8)
                  .split('/')
                  .first
                  .replaceAll('~1', '/')
                  .replaceAll('~0', '~')
            : '';
        final bool keep =
            ref.startsWith(r'#/$defs/') &&
            !localDefNames.contains(defName) &&
            (authored.contains(defName) || isCommonTypeDef(defName));
        if (!keep) {
          if (visited.contains(ref)) return current;
          final Object? target = followJsonPointer(
            lookupRoot,
            ref.substring(1),
          );
          if (target is! Map) {
            if (ref.startsWith(r'#/$defs/')) return current;
            throw A2uiCatalogError("Unresolvable schema reference: '$ref'");
          }
          final Object? resolved = visit(target, {...visited, ref});
          if (resolved is! Map) return current;
          final merged = <String, Object?>{
            ...resolved.cast<String, Object?>(),
            for (final MapEntry<Object?, Object?> entry in current.entries)
              if (entry.key != r'$ref')
                entry.key! as String: visit(entry.value, visited),
          };
          if ((_inlinedCatalogDefNodes[resolved] ?? false) ||
              (_inlinedCatalogDefNodes[current] ?? false)) {
            _inlinedCatalogDefNodes[merged] = true;
          }
          return merged;
        }
      }
      final result = <String, Object?>{
        for (final MapEntry<Object?, Object?> entry in current.entries)
          entry.key! as String: visit(entry.value, visited),
      };
      if (_inlinedCatalogDefNodes[current] ?? false) {
        _inlinedCatalogDefNodes[result] = true;
      }
      return result;
    }

    final Object? rewritten = visit(node, initialVisited);
    if (localNodeDefs is Map && rewritten is Map<String, Object?>) {
      final withoutDefs = Map<String, Object?>.of(rewritten)..remove(r'$defs');
      final remainingRefs = <String>{};
      _collectReferencedDefs(withoutDefs, remainingRefs);
      final bool needsLocalDefs = localDefNames.any(remainingRefs.contains);
      if (!needsLocalDefs) {
        if (_inlinedCatalogDefNodes[rewritten] ?? false) {
          _inlinedCatalogDefNodes[withoutDefs] = true;
        }
        return withoutDefs;
      }
    }
    return rewritten;
  }

  /// The `$defs` validationSchema builds itself rather than copying from the
  /// document.
  static const Set<String> _builtDefNames = {
    'theme',
    'anyComponent',
    'anyFunction',
  };

  /// Collects the subschemas of [schema] that contribute component
  /// properties into [result], following `allOf` and local references.
  ///
  /// [result] runs from least to most specific: mixins, then local
  /// references, then inline `allOf` branches, then [schema] itself.
  /// With [keyOrder], [result] instead lists the merged properties in the
  /// order they had when local references were inlined before parsing:
  /// [schema] itself, then its `allOf` branches in authored order (local
  /// references in place), then mixins.
  ///
  /// A `ComponentCommon` mixin contributes the standard properties of the
  /// protocol version: `accessibility`, and from 1.0 ([atLeastV1]) also
  /// `metadata`. Its envelope keys are dropped by the caller.
  static void _collectComponentSubSchemas(
    Map<String, Object?> schema,
    Map<String, Object?> rootDoc,
    List<Map<String, Object?>> result,
    Set<String> visited, {
    bool atLeastV1 = false,
    bool keyOrder = false,
    List<Map<String, Object?>>? unmerged,
  }) {
    final bool contributes =
        schema.containsKey('properties') || schema.containsKey('description');
    if (contributes && keyOrder) result.add(schema);
    final Object? allOf = schema['allOf'];
    if (allOf is List) {
      final inlineSubs = <Map<String, Object?>>[];
      final localRefSubs = <Map<String, Object?>>[];
      final commonSubs = <Map<String, Object?>>[];

      for (final Object? sub in allOf) {
        if (sub is! Map) continue;
        final Map<String, Object?> subMap;
        if (sub is Map<String, Object?>) {
          subMap = sub;
        } else {
          if (sub.keys.any((k) => k is! String)) {
            throw A2uiCatalogError(
              "Subschema keys in 'allOf' must be strings.",
            );
          }
          subMap = sub.cast<String, Object?>();
        }

        final Object? ref = subMap[r'$ref'];
        if (ref is String) {
          if (_isComponentCommonRef(ref)) {
            commonSubs.add({
              'properties': {
                'id': {
                  r'$ref': r'common_types.json#/$defs/ComponentId',
                  'commonTypesRef': r'common_types.json#/$defs/ComponentId',
                },
                (atLeastV1 ? '@accessibility' : 'accessibility'): {
                  r'$ref': r'common_types.json#/$defs/AccessibilityAttributes',
                  'commonTypesRef':
                      r'common_types.json#/$defs/AccessibilityAttributes',
                },
                if (atLeastV1) '@metadata': _componentMetadataV1_0(),
              },
              'required': ['id'],
            });
          } else if (_isCheckableRef(ref)) {
            commonSubs.add({
              'properties': {
                (atLeastV1 ? '@checks' : 'checks'): {
                  'type': 'array',
                  'description': atLeastV1
                      ? _checksDescriptionV1_0()
                      : 'A list of checks to perform. These are '
                            'function calls that must return a boolean '
                            'indicating validity.',
                  'items': {
                    r'$ref': r'common_types.json#/$defs/CheckRule',
                    'commonTypesRef': r'common_types.json#/$defs/CheckRule',
                  },
                },
              },
            });
          } else if (ref.startsWith('#/')) {
            final Object? target = _resolveJsonPointer(rootDoc, ref);
            if (target is Map) {
              if (visited.add(ref)) {
                final Map<String, Object?> targetMap = target
                    .cast<String, Object?>();
                _collectComponentSubSchemas(
                  targetMap,
                  rootDoc,
                  keyOrder ? inlineSubs : localRefSubs,
                  visited,
                  atLeastV1: atLeastV1,
                  keyOrder: keyOrder,
                  unmerged: unmerged,
                );
                // A local definition's own constraining keywords, such as a
                // `oneOf` beside its `properties`, are not merged either.
                _keepUnmergedKeywords(targetMap, unmerged);
              }
            } else {
              unmerged?.add(subMap);
              continue;
            }
          } else {
            // A reference this catalog cannot follow, such as one into the
            // schema's own `$defs`, stays an `allOf` member.
            unmerged?.add(subMap);
            continue;
          }
          // Draft 2020-12 lets keywords sit beside `$ref`; those that
          // constrain the component stay an `allOf` member.
          _keepUnmergedKeywords(subMap, unmerged);
          continue;
        }
        _collectComponentSubSchemas(
          subMap,
          rootDoc,
          inlineSubs,
          visited,
          atLeastV1: atLeastV1,
          keyOrder: keyOrder,
          unmerged: unmerged,
        );
        _keepUnmergedKeywords(subMap, unmerged);
      }
      if (keyOrder) {
        // [schema] first, then its `allOf` branches in authored order with
        // local references in place, then mixins.
        result.addAll(inlineSubs);
        result.addAll(commonSubs);
      } else {
        // From least to most specific, so a component's own definition of a
        // property overrides the one a mixin or local definition
        // contributes.
        result.addAll(commonSubs);
        result.addAll(localRefSubs);
        result.addAll(inlineSubs);
      }
    }
    if (contributes && !keyOrder) result.add(schema);
  }

  /// Adds to [unmerged] the keywords of [member], an `allOf` member or the
  /// local definition one refers to, that constrain the component but that
  /// flattening does not fold into its `properties` and `required`, such as
  /// a nested `oneOf` or `anyOf`, so they stay an `allOf` member of the
  /// flattened schema.
  ///
  /// Only the keywords in [_unmergedMemberKeys] are kept: annotations such
  /// as `title` and `$comment`, and the internal reference markers a catalog
  /// defined in code carries, apply to the member alone.
  static void _keepUnmergedKeywords(
    Map<String, Object?> member,
    List<Map<String, Object?>>? unmerged,
  ) {
    if (unmerged == null) return;
    final Map<String, Object?> kept = {
      for (final MapEntry<String, Object?> entry in member.entries)
        if (_unmergedMemberKeys.contains(entry.key)) entry.key: entry.value,
    };
    if (kept.isNotEmpty) unmerged.add(kept);
  }

  /// The JSON Schema applicator and assertion keywords that constrain an
  /// object beyond its `properties` and `required`, which flattening keeps
  /// as an `allOf` member when an `allOf` member or local definition states
  /// them.
  static const Set<String> _unmergedMemberKeys = {
    'oneOf',
    'anyOf',
    'not',
    'if',
    'then',
    'else',
    'dependentRequired',
    'dependentSchemas',
    'patternProperties',
    'propertyNames',
    'minProperties',
    'maxProperties',
    'const',
    'enum',
  };

  static bool _isComponentCommonRef(String ref) =>
      ref.endsWith('/ComponentCommon');

  static bool _isCheckableRef(String ref) => ref.endsWith('/Checkable');

  /// The `metadata` property of the v1.0 standard `ComponentCommon`, with
  /// its references pointing into `common_types.json`.
  static Map<String, Object?> _componentMetadataV1_0() {
    Object? externalize(Object? node) {
      if (node is List) return [for (final item in node) externalize(item)];
      if (node is! Map) return node;
      final copy = <String, Object?>{
        for (final MapEntry<Object?, Object?> entry in node.entries)
          entry.key! as String: externalize(entry.value),
      };
      final Object? ref = copy[r'$ref'];
      if (ref is String && ref.startsWith(r'#/$defs/')) {
        final target = 'common_types.json$ref';
        copy[r'$ref'] = target;
        copy['commonTypesRef'] = target;
      }
      return copy;
    }

    final common = _standardDefsV1_0['ComponentCommon']! as Map;
    final properties = common['properties']! as Map;
    final Object? meta = properties['@metadata'] ?? properties['metadata'];
    return externalize(meta)! as Map<String, Object?>;
  }

  /// The description of `Checkable.checks` in the v1.0 common types.
  static String _checksDescriptionV1_0() {
    final checkable = _standardDefsV1_0['Checkable']! as Map;
    final props = checkable['properties']! as Map;
    final checks = (props['@checks'] ?? props['checks'])! as Map;
    return checks['description']! as String;
  }

  static Object? _resolveJsonPointer(
    Map<String, Object?> rootDoc,
    String pointer,
  ) {
    if (!pointer.startsWith('#/')) return null;
    final Iterable<String> segments = pointer
        .substring(2)
        .split('/')
        .map(
          (s) => s.replaceAllMapped(
            RegExp(r'~([01])'),
            (m) => m[1] == '1' ? '/' : '~',
          ),
        );
    Object? current = rootDoc;
    for (final seg in segments) {
      if (current is Map && current.containsKey(seg)) {
        current = current[seg];
      } else {
        return null;
      }
    }
    return current;
  }

  static Object? _stripInlinedCatalogDefMarkers(
    Object? node,
    bool isReadSchema, {
    bool isPropertiesMap = false,
  }) {
    if (!isReadSchema) return node;
    if (node is List) {
      return [
        for (final Object? item in node)
          _stripInlinedCatalogDefMarkers(item, isReadSchema),
      ];
    }
    if (node is! Map) return node;
    final bool stripHere =
        !isPropertiesMap &&
        node['catalogDefRef'] is String &&
        (_inlinedCatalogDefNodes[node] ?? false);
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in node.entries)
        if (!(stripHere && entry.key == 'catalogDefRef'))
          entry.key! as String: _stripInlinedCatalogDefMarkers(
            entry.value,
            isReadSchema,
            isPropertiesMap: !isPropertiesMap && entry.key == 'properties',
          ),
    };
  }

  /// [node] with each reference to a common type written as
  /// `common_types.json#/$defs/...`, together with a `commonTypesRef` marker
  /// naming the same definition.
  static Object? _normalizePropertyRefs(
    Object? node, {
    bool stripCatalogDefMarker = true,
    bool isReadSchema = false,
    Map<String, Object?> definitions = const {},
    bool isPropertiesMap = false,
  }) {
    if (node is List) {
      return [
        for (final item in node)
          _normalizePropertyRefs(
            item,
            stripCatalogDefMarker: stripCatalogDefMarker,
            isReadSchema: isReadSchema,
            definitions: definitions,
          ),
      ];
    }
    if (node is! Map) return node;

    final bool isCatalogDefNode =
        !isPropertiesMap &&
        node['catalogDefRef'] is String &&
        (!isReadSchema || (_inlinedCatalogDefNodes[node] ?? false));

    var map = Map<String, Object?>.from(
      node is Map<String, Object?> ? node : node.cast<String, Object?>(),
    );

    if (isCatalogDefNode) {
      final targetRef = map['catalogDefRef']! as String;
      final Map<String, Object?>? targetDef = _lookupDefInMap(
        targetRef,
        definitions,
      );
      if (targetDef != null) {
        map = <String, Object?>{
          for (final MapEntry<String, Object?> entry in targetDef.entries)
            if (entry.key != r'$ref') entry.key: _deepCopyValue(entry.value),
          ...map,
        };
      }
      if (stripCatalogDefMarker) {
        map.remove('catalogDefRef');
      }
    }

    if (!isPropertiesMap) {
      final String? fragment = _commonTypesFragment(map[r'$ref']);
      if (fragment != null) {
        final target = 'common_types.json#/\$defs/$fragment';
        map['commonTypesRef'] = target;
        map[r'$ref'] = target;
      }
    }

    final newEntries = <String, Object?>{};
    for (final MapEntry<String, Object?> entry in map.entries) {
      newEntries[entry.key] = _normalizePropertyRefs(
        entry.value,
        stripCatalogDefMarker: stripCatalogDefMarker,
        isReadSchema: isReadSchema,
        definitions: definitions,
        isPropertiesMap: !isPropertiesMap && entry.key == 'properties',
      );
    }
    if (isCatalogDefNode &&
        !stripCatalogDefMarker &&
        (_inlinedCatalogDefNodes[node] ?? false)) {
      _inlinedCatalogDefNodes[newEntries] = true;
    }
    return newEntries;
  }

  static Map<String, Object?>? _lookupDefInMap(
    String ref,
    Map<String, Object?> defs, [
    Set<String>? visited,
  ]) {
    if (!ref.startsWith(r'#/$defs/')) return null;
    final String tail = ref.substring(8);
    if (tail.contains('/')) return null;
    final String defName = tail.replaceAll('~1', '/').replaceAll('~0', '~');
    final Set<String> seen = visited ?? <String>{};
    if (!seen.add(defName)) return null;
    final Object? target = defs[defName];
    if (target is! Map) return null;
    final Map<String, Object?> targetMap = target.cast<String, Object?>();
    final Object? innerRef = targetMap[r'$ref'];
    if (innerRef is String && innerRef.startsWith(r'#/$defs/')) {
      final Map<String, Object?>? resolvedInner = _lookupDefInMap(
        innerRef,
        defs,
        seen,
      );
      if (resolvedInner != null) {
        return <String, Object?>{
          for (final MapEntry<String, Object?> entry in resolvedInner.entries)
            if (entry.key != r'$ref') entry.key: entry.value,
          for (final MapEntry<String, Object?> entry in targetMap.entries)
            if (entry.key != r'$ref') entry.key: entry.value,
        };
      }
    }
    return targetMap;
  }

  /// The `$defs` pointer fragment of [ref] when it names a common type.
  ///
  /// Accepts the external document form (`...common_types.json#/$defs/X...`)
  /// and the bundled form (`#/$defs/X...`). Deep pointers below the definition
  /// (`DynamicString/oneOf/0`) are kept intact so that resolution can follow
  /// them. Returns `null` for any other reference.
  static String? _commonTypesFragment(Object? ref) {
    if (ref is! String) return null;
    const marker = r'#/$defs/';
    final String fragment;
    if (ref.contains('common_types.json$marker')) {
      fragment = ref.substring(ref.indexOf(marker) + marker.length);
    } else if (ref.startsWith(marker)) {
      fragment = ref.substring(marker.length);
    } else {
      return null;
    }
    if (fragment.isEmpty) return null;
    return isCommonTypeDef(fragment.split('/').first) ? fragment : null;
  }

  Map<String, Object?>? _memoizedValidationSchema;

  /// This catalog as one self-contained JSON Schema, for validating payloads
  /// and prompting models.
  ///
  /// Built from the components and functions the catalog holds: each
  /// component's [resolvedComponentSchemas] entry carries the message
  /// envelope (`id` and a `component` constant), every reference to
  /// `common_types.json` becomes a local `#/$defs/` reference, and the
  /// standard definitions those references reach are copied into `$defs`,
  /// alongside the [definitions] the schemas reference and the
  /// `anyComponent` and `anyFunction` unions. The standard definitions
  /// follow [protocolVersion]: v1.0 and later use the v1.0 common types, and
  /// every earlier or undeclared version uses the v0.9 ones (this SDK does
  /// not embed the v0.8 definitions).
  ///
  /// Components and object `args` schemas are closed with
  /// `unevaluatedProperties`: the authored `unevaluatedProperties` or
  /// `additionalProperties`, or `false` when they declare neither. A
  /// reference to a standard definition without a description of its own
  /// takes the definition's description.
  ///
  /// The document carries `$schema`, `catalogId`, `protocolVersion` when the
  /// catalog declares one, and `instructions` when set, but not the
  /// catalog's `$id`, `title` or `description`, which [toJson] writes. A
  /// `protocolVersion` passed to [Catalog.fromJson] as a fallback for a
  /// document that declares none is not emitted.
  ///
  /// Built on first access and memoized on the catalog instance. To write
  /// the catalog as a catalog document instead, for example to send it
  /// inline, use [toJson].
  Map<String, Object?> get validationSchema =>
      _memoizedValidationSchema ??= _buildValidationSchema();

  /// The former name of [validationSchema].
  @Deprecated('Use validationSchema, or toJson for the catalog document.')
  Map<String, Object?> get catalogSchema => validationSchema;

  /// Whether [protocolVersion] is 1.0 or later.
  bool get _isAtLeastV1 =>
      protocolVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false;

  /// The `$defs` of [commonTypesSchema], the `common_types.json` document
  /// for [protocolVersion].
  ///
  /// Shared and read-only; copy an entry before handing it out.
  Map<String, Object?> get _standardDefs =>
      commonTypesSchema[r'$defs']! as Map<String, Object?>;

  /// The `$defs` of the v1.0 `common_types.json` document.
  static final Map<String, Object?> _standardDefsV1_0 =
      commonTypesForProtocolVersion(A2uiProtocolVersion.v1_0)[r'$defs']!
          as Map<String, Object?>;

  /// The catalog document [toJson] copies, built from the model on first
  /// access.
  late final Map<String, Object?> _document = _buildDocument();

  /// This catalog as a catalog document, the JSON [Catalog.fromJson] reads.
  ///
  /// The document is assembled from the model: each component's
  /// [ComponentApi.schema] with its `allowedParents` and `allowedChildren`;
  /// each function's [FunctionApi.definition], or, for a function defined in
  /// code, its signature in the shape of [protocolVersion] (`@call` and a
  /// top-level `returnType` from v1.0, `call` and a `returnType` property
  /// before), or as a `functions` list item when the catalog was read from a
  /// list; [themeSchema]; [definitions] with the computed `anyComponent` and
  /// `anyFunction` unions; and the document metadata. References stay as the
  /// schemas write them, and no standard definitions are copied in. In a
  /// catalog defined in code, a schema that marks a common type with
  /// `commonTypesRef` is written as a `common_types.json` reference; a
  /// document read by [Catalog.fromJson] is written as it was read.
  ///
  /// So a catalog read by [Catalog.fromJson] writes back the document it was
  /// read from: `Catalog.fromJson(json).toJson()` equals `json`, up to the
  /// order of object keys and of `enum` values and `required` names. Because
  /// [Catalog.fromJson] loads only the components and functions listed in
  /// `anyComponent.oneOf` and `anyFunction.oneOf`, entries that the document's
  /// union left out are omitted.
  ///
  /// Built on first call and cached; each call returns a fresh copy that the
  /// caller may edit.
  ///
  /// A catalog defined in code declares `anyComponent`, and declares
  /// `anyFunction` when it has functions or targets v1.0 or later, where a
  /// catalog document requires both. A union with no members is
  /// `{"not": {}}`, since JSON Schema requires `oneOf` to be non-empty.
  ///
  /// To advertise a catalog to an agent below protocol v1.0, whose inline
  /// catalog shape differs, use [toV09InlineCatalog].
  Map<String, Object?> toJson() =>
      _deepCopyValue(_document)! as Map<String, Object?>;

  Map<String, Object?> _buildDocument() {
    final _DocumentLayout layout = _layout;
    final bool themeInDefs = layout.themeInDefs ?? true;
    final Object? theme = themeSchema == null
        ? null
        : _asWritten(themeSchema!.value);
    final defs = <String, Object?>{
      for (final MapEntry<String, Object?> entry in definitions.entries)
        if (entry.key != 'anyFunction') entry.key: _deepCopyValue(entry.value),
      if (theme != null && themeInDefs) 'theme': theme,
      if (layout.writesComponentUnion)
        'anyComponent': _componentUnionOf(components.keys),
      if (definitions.containsKey('anyFunction'))
        'anyFunction': _deepCopyValue(definitions['anyFunction']),
      if (layout.writesFunctionUnion ?? (functions.isNotEmpty || _isAtLeastV1))
        'anyFunction': _functionUnionOf(functions.keys),
    };

    // The keys follow the order of the published catalogs.
    return <String, Object?>{
      if (schemaDialect != null) r'$schema': schemaDialect,
      if (schemaId != null) r'$id': schemaId,
      if (_declaredProtocolVersion != null)
        'protocolVersion': _declaredProtocolVersion,
      if (title != null) 'title': title,
      if (description != null) 'description': description,
      if (layout.writesCatalogId) 'catalogId': id,
      if (instructions != null) 'instructions': instructions,
      if (layout.writesComponents || components.isNotEmpty)
        'components': <String, Object?>{
          for (final MapEntry<String, C> entry in components.entries)
            entry.key: _componentDocument(entry.value),
        },
      if (layout.writesFunctions || functions.isNotEmpty)
        'functions': layout.listsFunctions
            ? <Object?>[
                for (final MapEntry<String, F> entry in functions.entries)
                  _functionListItem(entry.key, entry.value),
              ]
            : <String, Object?>{
                for (final MapEntry<String, F> entry in functions.entries)
                  entry.key: _functionDocument(entry.key, entry.value),
              },
      if (theme != null && !themeInDefs) 'theme': theme,
      if (layout.writesDefs || defs.isNotEmpty) r'$defs': defs,
      for (final MapEntry<String, Object?> entry in _otherFields.entries)
        entry.key: _deepCopyValue(entry.value),
    };
  }

  /// The top-level keys of a catalog document that [toJson] writes from the
  /// model's fields.
  static const Set<String> _documentKeys = {
    r'$schema',
    r'$id',
    'title',
    'description',
    'protocolVersion',
    'catalogId',
    'instructions',
    'components',
    'functions',
    'theme',
    r'$defs',
  };

  /// The catalog document definition of [component].
  Map<String, Object?> _componentDocument(ComponentApi component) {
    if (component.hasCanonicalDefinition) {
      return JsonSchemaCodec.componentDefinitionToJsonSchema(
        component.definition,
        atLeastV1: _isAtLeastV1,
      );
    }
    return <String, Object?>{
      ...(_asWritten(component.schema.value)! as Map<String, Object?>),
      if (component.allowedParents case final List<String> parents)
        'allowedParents': [...parents],
      if (component.allowedChildren case final List<String> children)
        'allowedChildren': [...children],
      if (component.metadata case final Map<String, Object?> meta)
        'metadata': _deepCopyValue(meta),
    };
  }

  /// The catalog document definition of [function]: its
  /// [FunctionApi.definition] when it has one matching [protocolVersion]'s
  /// call key, and otherwise its signature in the shape of [protocolVersion].
  Map<String, Object?> _functionDocument(String name, FunctionApi function) {
    final String callKey = _callKey;
    final otherCallKey = _isAtLeastV1 ? 'call' : r'@call';
    if (function.definition case final Map<String, Object?> definition) {
      final Object? props = definition['properties'];
      if (props is! Map ||
          props.containsKey(callKey) ||
          !props.containsKey(otherCallKey)) {
        return _deepCopyValue(definition)! as Map<String, Object?>;
      }
    }
    if (function.hasCanonicalDefinition) {
      return JsonSchemaCodec.functionDefinitionToJsonSchema(
        function.functionDefinition,
        atLeastV1: _isAtLeastV1,
      );
    }
    final Map<String, Object?> rawArgs = function.argumentSchema.value;
    final Object? args =
        !(_readSchemas[rawArgs] ?? false) && rawArgs.containsKey(r'$defs')
        ? _asWritten(
            _keepAuthoredDefRefs(rawArgs, <String, Object?>{
              r'$defs': definitions,
            }),
          )
        : _asWritten(rawArgs);
    final required = <String>[
      callKey,
      if (_hasRequiredParameters(function.argumentSchema, definitions)) 'args',
    ];
    if (_isAtLeastV1) {
      return <String, Object?>{
        'type': 'object',
        if (function.description != null) 'description': function.description,
        'returnType': function.returnType.jsonValue,
        ..._callerMetadata(function),
        'properties': <String, Object?>{
          callKey: <String, Object?>{'const': name},
          'args': args,
        },
        'required': required,
      };
    }
    return <String, Object?>{
      'type': 'object',
      if (function.description != null) 'description': function.description,
      ..._callerMetadata(function),
      'properties': <String, Object?>{
        callKey: <String, Object?>{'const': name},
        'args': args,
        'returnType': <String, Object?>{'const': function.returnType.jsonValue},
      },
      'required': required,
      'unevaluatedProperties': false,
    };
  }

  /// The `functions` list item for [function]: its [FunctionApi.definition]
  /// when it has one, and otherwise one built from its signature.
  Map<String, Object?> _functionListItem(String name, FunctionApi function) {
    if (function.definition case final Map<String, Object?> definition) {
      return _deepCopyValue(definition)! as Map<String, Object?>;
    }
    final Map<String, Object?> rawArgs = function.hasCanonicalDefinition
        ? JsonSchemaCodec.functionDefinitionToArgumentSchema(
            function.functionDefinition,
            atLeastV1: _isAtLeastV1,
          )
        : function.argumentSchema.value;
    final Object? parameters =
        !(_readSchemas[rawArgs] ?? false) && rawArgs.containsKey(r'$defs')
        ? _asWritten(
            _keepAuthoredDefRefs(rawArgs, <String, Object?>{
              r'$defs': definitions,
            }),
          )
        : _asWritten(rawArgs);
    return <String, Object?>{
      'name': name,
      if (function.description != null) 'description': function.description,
      'returnType': function.returnType.jsonValue,
      ..._callerMetadata(function),
      'parameters': parameters,
    };
  }

  /// A copy of the schema [node] as the catalog document writes it: as it
  /// is when [Catalog.fromJson] read it (with inlined leaf `$defs` restored
  /// to `#/$defs/...`), and with [_unbundleMarkers] applied when it was
  /// defined in code.
  Object? _asWritten(Object? node) =>
      node is Map && (_readSchemas[node] ?? false)
      ? _unbundleInlinedCatalogDefs(node)
      : _unbundleMarkers(node);

  /// Marks the schemas [Catalog.fromJson] read from a document, which
  /// [toJson] writes back as they are even after [copyWith] moves them into
  /// another catalog.
  static final Expando<bool> _readSchemas = Expando('read schemas');

  /// Marks property subschemas into which [Catalog.fromJson] inlined a leaf
  /// `#/$defs/<Name>` definition.
  static final Expando<bool> _inlinedCatalogDefNodes = Expando(
    'inlined catalogDefRef nodes',
  );

  /// [schema], a frozen schema read from a document, marked as read.
  static Map<String, Object?> _markRead(Map<String, Object?> schema) {
    _readSchemas[schema] = true;
    return schema;
  }

  /// Inlines leaf `#/$defs/<Name>` property references from [defs] into [node],
  /// marking each inlined map with `catalogDefRef` and
  /// [_inlinedCatalogDefNodes].
  static Object? _inlineLeafCatalogDefs(
    Object? node,
    Map<String, Object?> defs, [
    Set<String>? visited,
    bool isPropertiesMap = false,
    bool underProperty = false,
  ]) {
    if (node is List) {
      return [
        for (final Object? item in node)
          _inlineLeafCatalogDefs(item, defs, visited, false, underProperty),
      ];
    }
    if (node is! Map) return node;
    if (!isPropertiesMap && underProperty) {
      final Object? rawRef = node[r'$ref'];
      if (rawRef is String &&
          rawRef.startsWith(r'#/$defs/') &&
          node.keys.every(
            (Object? k) => k == r'$ref' || _annotationKeywords.contains(k),
          )) {
        final String tail = rawRef.substring(8);
        if (!tail.contains('/')) {
          final String defName = tail
              .replaceAll('~1', '/')
              .replaceAll('~0', '~');
          if (defs.containsKey(defName) &&
              !_builtDefNames.contains(defName) &&
              !isCommonTypeDef(defName) &&
              !(visited?.contains(defName) ?? false)) {
            final Object? target = defs[defName];
            if (target is Map && !target.containsKey('catalogDefRef')) {
              final nextVisited = <String>{...?visited, defName};
              final Object? resolvedTarget = _inlineLeafCatalogDefs(
                target,
                defs,
                nextVisited,
                false,
                true,
              );
              if (resolvedTarget is Map &&
                  !resolvedTarget.containsKey(r'$ref')) {
                final inlined = <String, Object?>{
                  ...resolvedTarget.cast<String, Object?>(),
                  for (final MapEntry<Object?, Object?> entry in node.entries)
                    if (entry.key != r'$ref')
                      entry.key! as String: _deepCopyValue(entry.value),
                  'catalogDefRef': rawRef,
                };
                _inlinedCatalogDefNodes[inlined] = true;
                return inlined;
              }
            }
          }
        }
      }
    }
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in node.entries)
        entry.key! as String: _inlineLeafCatalogDefs(
          entry.value,
          defs,
          visited,
          !isPropertiesMap && entry.key == 'properties',
          underProperty || isPropertiesMap,
        ),
    };
  }

  /// Restores only nodes marked in [_inlinedCatalogDefNodes] back to `$ref`
  /// for schemas read by [Catalog.fromJson].
  Object? _unbundleInlinedCatalogDefs(Object? node) {
    if (node is List) {
      return [
        for (final Object? item in node) _unbundleInlinedCatalogDefs(item),
      ];
    }
    if (node is! Map) return node;
    if ((_inlinedCatalogDefNodes[node] ?? false) &&
        node['catalogDefRef'] is String) {
      final catalogDefMarker = node['catalogDefRef']! as String;
      final Map<String, Object?>? targetDef = _lookupDefInMap(
        catalogDefMarker,
        definitions,
      );
      return <String, Object?>{
        r'$ref': catalogDefMarker,
        for (final MapEntry<Object?, Object?> entry in node.entries)
          if (_annotationKeywords.contains(entry.key) &&
              (targetDef == null ||
                  !_jsonEquals(entry.value, targetDef[entry.key])))
            entry.key! as String: _deepCopyValue(entry.value),
      };
    }
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in node.entries)
        entry.key! as String: _unbundleInlinedCatalogDefs(entry.value),
    };
  }

  /// [node] as a catalog document writes it: a copy in which each schema
  /// marked with a `commonTypesRef`, as a catalog defined in code writes a
  /// common type, becomes a `common_types.json` reference that keeps the
  /// schema's annotations, and each schema marked with a `catalogDefRef`
  /// becomes a local `#/$defs/...` reference. Everything else is copied as it
  /// is.
  Object? _unbundleMarkers(Object? node, {bool isPropertiesMap = false}) {
    if (node is List) {
      return [for (final Object? item in node) _unbundleMarkers(item)];
    }
    if (node is! Map) return node;
    if (!isPropertiesMap) {
      final Object? marker = node['commonTypesRef'];
      if (marker is String) {
        return <String, Object?>{
          r'$ref': _externalRef(marker),
          for (final MapEntry<Object?, Object?> entry in node.entries)
            if (_annotationKeywords.contains(entry.key))
              entry.key! as String: _deepCopyValue(entry.value),
        };
      }
      final Object? catalogDefMarker = node['catalogDefRef'];
      if (catalogDefMarker is String) {
        final Map<String, Object?>? targetDef = _lookupDefInMap(
          catalogDefMarker,
          definitions,
        );
        return <String, Object?>{
          r'$ref': catalogDefMarker,
          for (final MapEntry<Object?, Object?> entry in node.entries)
            if (_annotationKeywords.contains(entry.key) &&
                (targetDef == null ||
                    !_jsonEquals(entry.value, targetDef[entry.key])))
              entry.key! as String: _deepCopyValue(entry.value),
        };
      }
    }
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in node.entries)
        entry.key! as String: _unbundleMarkers(
          entry.value,
          isPropertiesMap: !isPropertiesMap && entry.key == 'properties',
        ),
    };
  }

  /// [ref], a reference into some spelling of `common_types.json`, as the
  /// relative `common_types.json#...` a catalog document uses.
  static String _externalRef(String ref) {
    final int hash = ref.indexOf('#');
    return hash == -1 ? ref : 'common_types.json${ref.substring(hash)}';
  }

  static const Set<String> _annotationKeywords = {
    'description',
    'title',
    'default',
    'deprecated',
    'readOnly',
    'writeOnly',
    'examples',
  };

  /// This catalog in the inline catalog shape of renderer capabilities below
  /// protocol v1.0, `client_capabilities.json#/$defs/Catalog` in v0.9 and
  /// v0.9.1.
  ///
  /// Each component is wrapped in the `ComponentCommon` envelope, functions
  /// are listed as `{name, description, returnType, parameters}`, and the
  /// theme is written as its property schemas. It is derived from
  /// [validationSchema], so `allOf` component schemas arrive flattened,
  /// bundled common types are referenced as `common_types.json#/$defs/...`
  /// again, and other local references are inlined. Function parameters and
  /// the theme are written as defined, without the `unevaluatedProperties`
  /// and `additionalProperties` that [validationSchema] adds. From v1.0, a
  /// renderer sends [toJson] instead.
  Map<String, Object?> toV09InlineCatalog() {
    final document = _deepCopyValue(validationSchema)! as Map<String, Object?>;
    Object? asDefined(Schema schema) {
      final Object? value = _deepCopyValue(schema.value);
      _restoreRefs(value);
      return value;
    }

    if (document['functions'] case final Map<String, Object?> serialized) {
      for (final MapEntry<String, Object?> entry in serialized.entries) {
        final F? function = functions[entry.key];
        final Object? properties = (entry.value! as Map)['properties'];
        if (function != null && properties is Map) {
          properties['args'] = asDefined(function.argumentSchema);
        }
      }
    }
    if (themeSchema != null && document[r'$defs'] is Map) {
      (document[r'$defs']! as Map)['theme'] = asDefined(themeSchema!);
    }
    return v09InlineCatalog(document);
  }

  /// The former name of [toV09InlineCatalog].
  @Deprecated('Use toV09InlineCatalog.')
  Map<String, Object?> toLegacyInlineCatalog() => toV09InlineCatalog();

  /// The union of the components [names], `$defs/anyComponent`.
  ///
  /// With no components, a schema nothing matches, `{"not": {}}`: JSON
  /// Schema requires `oneOf` to list at least one schema.
  static Map<String, Object?> _componentUnionOf(Iterable<String> names) =>
      names.isEmpty
      ? {'not': <String, Object?>{}}
      : {
          'oneOf': [
            for (final String name in names)
              {r'$ref': '#/components/${_escapePointer(name)}'},
          ],
          'discriminator': {'propertyName': 'component'},
        };

  /// The union of the functions [names], `$defs/anyFunction`, or
  /// `{"not": {}}` with no functions.
  static Map<String, Object?> _functionUnionOf(Iterable<String> names) =>
      names.isEmpty
      ? {'not': <String, Object?>{}}
      : {
          'oneOf': [
            for (final String name in names)
              {r'$ref': '#/functions/${_escapePointer(name)}'},
          ],
        };

  static String _escapePointer(String segment) =>
      segment.replaceAll('~', '~0').replaceAll('/', '~1');

  Map<String, Object?> _buildValidationSchema() {
    final serializedComponents = <String, Object?>{
      for (final MapEntry<String, C> entry in components.entries)
        entry.key: _serializeComponent(entry.key, entry.value),
    };
    final serializedFunctions = <String, Object?>{
      for (final MapEntry<String, F> entry in functions.entries)
        entry.key: _serializeFunction(entry.key, entry.value),
    };

    final defs = <String, Object?>{
      if (themeSchema != null) 'theme': _validationTheme(),
      'anyComponent': {
        'oneOf': [
          for (final String name in components.keys)
            {r'$ref': '#/components/$name'},
        ],
        'discriminator': {'propertyName': 'component'},
      },
      if (functions.isNotEmpty)
        'anyFunction': {
          'oneOf': [
            for (final String name in functions.keys)
              {r'$ref': '#/functions/$name'},
          ],
        },
    };

    final Map<String, Object?> standardDefs = _standardDefs;

    // The declared version, in the bare semantic version form the catalog
    // definition schema requires; a fallback passed to fromJson is not
    // emitted.
    final String? emittedVersion = _declaredProtocolVersion == null
        ? null
        : protocolVersion?.semverValue;

    // The catalog's own `$defs` that entries reference are copied too, so
    // that no reference dangles. A standard definition of the same name
    // wins, and the unions and theme are built above.
    final Map<String, Object?> authoredDefs = definitions;
    const Set<String> builtDefs = _builtDefNames;

    int defsCountBefore;
    do {
      defsCountBefore = defs.length;
      final referenced = <String>{};
      _collectReferencedDefs(serializedComponents, referenced);
      _collectReferencedDefs(serializedFunctions, referenced);
      _collectReferencedDefs(defs, referenced);

      for (final refName in referenced) {
        if (defs.containsKey(refName)) continue;
        if (standardDefs.containsKey(refName)) {
          defs[refName] = _deepCopyValue(standardDefs[refName]);
        } else if (authoredDefs.containsKey(refName) &&
            !builtDefs.contains(refName)) {
          final Object? copy = _deepCopyValue(
            _keepAuthoredDefRefs(authoredDefs[refName], _document),
          );
          _restoreRefs(copy);
          defs[refName] = copy;
        }
      }
    } while (defs.length > defsCountBefore);

    // The standard `FunctionCall` names the catalog's function union as
    // `catalog.json#/$defs/anyFunction`; point it, and any other reference
    // into another document's `$defs`, at this schema's own `$defs`. A
    // catalog without functions gets a union that matches nothing.
    if (_localizeExternalDefRefs(defs) && !defs.containsKey('anyFunction')) {
      defs['anyFunction'] = <String, Object?>{'not': <String, Object?>{}};
    }

    return {
      r'$schema': jsonSchemaDialect,
      'protocolVersion': ?emittedVersion,
      'catalogId': id,
      if (instructions != null) 'instructions': instructions,
      'components': serializedComponents,
      if (serializedFunctions.isNotEmpty) 'functions': serializedFunctions,
      r'$defs': defs,
    };
  }

  /// The key a function call names its function under: the reserved `@call`
  /// from protocol `1.0`, and `call` before it or when [protocolVersion] is
  /// unset.
  String get _callKey => _isAtLeastV1 ? '@call' : 'call';

  /// The schema of a wire `FunctionCall` of [fn]: the call names the
  /// function under [_callKey] and passes its arguments under `args`.
  ///
  /// From 1.0 this is the published v1 entry: `returnType`, and
  /// `allowedCallers` and `requiresUserActivation` when declared, are
  /// top-level keywords, and the entry is not closed. Below 1.0 the call may
  /// restate its `returnType` as a property, and the entry is closed.
  ///
  /// The arguments keep their references to the catalog's [definitions],
  /// and other local references are inlined. An object `args` schema is
  /// closed with `unevaluatedProperties`: the authored
  /// `unevaluatedProperties` or `additionalProperties`, and `false` when it
  /// declares neither.
  Map<String, Object?> _serializeFunction(String name, FunctionApi fn) {
    final String callKey = _callKey;
    final Object? argsValue = _deepCopyValue(
      _keepAuthoredDefRefs(fn.argumentSchema.value, _document),
    );
    _restoreRefs(argsValue);
    if (argsValue is Map<String, Object?> && argsValue['type'] == 'object') {
      _closeObject(argsValue);
    }
    // A call to a function without required parameters may omit `args`
    // altogether.
    final required = <Object?>[
      callKey,
      if (_hasRequiredParameters(fn.argumentSchema, definitions)) 'args',
    ];
    if (_isAtLeastV1) {
      // The published v1 shape. The entry stays open: `FunctionCall` checks
      // the call against `allOf[FunctionCommon, oneOf[anyFunction]]`, so a
      // closed entry would reject the common keys, such as `catalogId`.
      return <String, Object?>{
        'type': 'object',
        if (fn.description != null) 'description': fn.description,
        'returnType': fn.returnType.jsonValue,
        ..._callerMetadata(fn),
        'properties': <String, Object?>{
          callKey: <String, Object?>{'const': name},
          'args': argsValue,
        },
        'required': required,
      };
    }
    return <String, Object?>{
      'type': 'object',
      if (fn.description != null) 'description': fn.description,
      'properties': <String, Object?>{
        callKey: <String, Object?>{'const': name},
        'args': argsValue,
        'returnType': <String, Object?>{'const': fn.returnType.jsonValue},
      },
      'required': required,
      'unevaluatedProperties': false,
    };
  }

  /// The `allowedCallers` and `requiresUserActivation` that [fn] declares.
  static Map<String, Object?> _callerMetadata(FunctionApi fn) =>
      <String, Object?>{
        if (fn.declaredAllowedCallers case final AllowedCallers callers)
          'allowedCallers': callers.jsonValue,
        if (fn.declaredRequiresUserActivation case final bool activation)
          'requiresUserActivation': activation,
      };

  static void _collectReferencedDefs(Object? node, Set<String> result) {
    if (node is List) {
      for (final Object? item in node) {
        _collectReferencedDefs(item, result);
      }
    } else if (node is Map) {
      final Object? ref = node[r'$ref'];
      if (ref is String && ref.startsWith(r'#/$defs/')) {
        // Deep pointers (`#/$defs/X/oneOf/0`) still depend on `X`.
        result.add(
          ref
              .substring(8)
              .split('/')
              .first
              .replaceAll('~1', '/')
              .replaceAll('~0', '~'),
        );
      }
      for (final Object? value in node.values) {
        _collectReferencedDefs(value, result);
      }
    }
  }

  /// [themeSchema] as written, with `additionalProperties: true` added when
  /// the theme sets neither `additionalProperties` nor
  /// `unevaluatedProperties`.
  Map<String, Object?> _validationTheme() {
    final theme = _deepCopyValue(themeSchema!.value)! as Map<String, Object?>;
    if (!theme.containsKey('additionalProperties') &&
        !theme.containsKey('unevaluatedProperties')) {
      theme['additionalProperties'] = true;
    }
    return theme;
  }

  /// Rewrites every `<document>#/$defs/<name>` reference in [node] as
  /// `#/$defs/<name>`, in place. Returns whether one named `anyFunction`.
  static bool _localizeExternalDefRefs(Object? node) {
    var namesFunctionUnion = false;
    void visit(Object? node) {
      if (node is List) {
        node.forEach(visit);
      } else if (node is Map) {
        final Object? ref = node[r'$ref'];
        if (ref is String && !ref.startsWith('#')) {
          final int marker = ref.indexOf(r'#/$defs/');
          if (marker > 0) {
            final String local = ref.substring(marker);
            node[r'$ref'] = local;
            if (local == r'#/$defs/anyFunction') namesFunctionUnion = true;
          }
        }
        node.values.forEach(visit);
      }
    }

    visit(node);
    return namesFunctionUnion;
  }

  /// Moves [schema]'s `additionalProperties` to `unevaluatedProperties`,
  /// which is `false` when the schema declares neither.
  static void _closeObject(Map<String, Object?> schema) {
    final Object? additional = schema.remove('additionalProperties');
    schema['unevaluatedProperties'] =
        schema['unevaluatedProperties'] ?? additional ?? false;
  }

  /// The flattened schema of [comp] with the component envelope: an `id`,
  /// the `component` constant, and `unevaluatedProperties` from the authored
  /// `unevaluatedProperties` or `additionalProperties`. Below 1.0 it is
  /// `false` when the component declares neither; from 1.0 it is then
  /// omitted. Non-empty [ComponentApi.allowedParents] and
  /// [ComponentApi.allowedChildren] are carried over, and the properties
  /// keep their references to the catalog's [definitions].
  Map<String, Object?> _serializeComponent(String name, ComponentApi comp) {
    final _FlatComponent flat = _flatOf(comp);
    final Map<String, Object?> raw = flat.schema.value;
    final bool isReadSchema = _readSchemas[comp.schema.value] ?? false;
    final properties =
        _deepCopyValue(flat.propertiesWithDefRefs)! as Map<String, Object?>;
    _restoreRefs(properties, isReadSchema: isReadSchema, isPropertiesMap: true);
    properties
      ..remove('id')
      ..remove('component');

    final Map<String, Object?> id = {};
    _localizeRef(id, 'ComponentId');
    final Object? closed =
        raw['unevaluatedProperties'] ?? raw['additionalProperties'];
    final innerProperties = <String, Object?>{
      'id': id,
      'component': <String, Object?>{'const': name},
      ...properties,
    };

    final innerRequired = <String>[
      'id',
      for (final Object? r in raw['required'] as List? ?? const [])
        if (r is String && r != 'id' && r != 'component') r,
      'component',
    ];

    return <String, Object?>{
      'type': 'object',
      if (raw.containsKey('description')) 'description': raw['description'],
      if (comp.allowedParents case final List<String> parents
          when parents.isNotEmpty)
        'allowedParents': [...parents],
      if (comp.allowedChildren case final List<String> children
          when children.isNotEmpty)
        'allowedChildren': [...children],
      'properties': innerProperties,
      'required': innerRequired,
      // From 1.0 the protocol's component envelope closes the component, so
      // an entry is closed only when its source closes it.
      if (closed != null || !_isAtLeastV1)
        'unevaluatedProperties': closed ?? false,
    };
  }

  /// Rewrites every reference to a `common_types.json` definition in [node]
  /// as a local `#/$defs/` reference, in place. A deep pointer below a
  /// definition, such as `DynamicString/oneOf/0`, keeps its full path.
  ///
  /// A reference without a `description` of its own takes the description
  /// of the definition it names, from the common types for
  /// [protocolVersion]. This includes references that are already local,
  /// `#/$defs/<name>` where `<name>` is a standard definition.
  void _restoreRefs(
    Object? node, {
    bool isReadSchema = false,
    bool isPropertiesMap = false,
  }) {
    if (node is List) {
      for (final Object? item in node) {
        _restoreRefs(item, isReadSchema: isReadSchema);
      }
    } else if (node is Map) {
      final Map<dynamic, dynamic> map = node;
      if (!isPropertiesMap) {
        if (map['commonTypesRef'] is String) {
          final target = map['commonTypesRef'] as String;
          map.removeWhere((k, _) => !_annotationKeywords.contains(k));
          _localizeRef(
            map,
            _commonTypesFragment(target) ?? target.split('/').last,
          );
          return;
        }
        if (map['catalogDefRef'] is String &&
            (!isReadSchema || (_inlinedCatalogDefNodes[map] ?? false))) {
          final target = map['catalogDefRef'] as String;
          final Map<String, Object?>? targetDef = _lookupDefInMap(
            target,
            definitions,
          );
          map.removeWhere(
            (k, v) =>
                !_annotationKeywords.contains(k) ||
                (targetDef != null && _jsonEquals(v, targetDef[k])),
          );
          map[r'$ref'] = target;
          return;
        }
        final Object? ref = map[r'$ref'];
        final String? fragment = _commonTypesFragment(ref);
        if (fragment != null &&
            _standardDefs.containsKey(fragment.split('/').first)) {
          _localizeRef(map, fragment);
        }
      }
      for (final MapEntry<dynamic, dynamic> entry in map.entries) {
        _restoreRefs(
          entry.value,
          isReadSchema: isReadSchema,
          isPropertiesMap: !isPropertiesMap && entry.key == 'properties',
        );
      }
    }
  }

  /// Points [node] at [fragment] of the standard definitions, such as
  /// `DynamicString` or the deep pointer `DynamicString/oneOf/0`, and, when
  /// [fragment] names a whole definition and [node] has no description,
  /// gives it the definition's.
  void _localizeRef(Map<dynamic, dynamic> node, String fragment) {
    node[r'$ref'] = '#/\$defs/$fragment';
    if (node.containsKey('description') || fragment.contains('/')) return;
    final Object? definition = _standardDefs[fragment];
    if (definition is Map && definition['description'] is String) {
      node['description'] = definition['description'];
    }
  }

  /// A copy of this catalog with the given components and functions.
  ///
  /// Used by catalog transformers to narrow a catalog before prompting or
  /// validation. The copy keeps the document metadata and layout that
  /// [toJson] writes, and the [definitions], except one that only removed
  /// or replaced entries referenced. The `anyComponent` and `anyFunction`
  /// unions follow the new components and functions.
  ///
  /// [agentFunctions], when given, replaces the catalog's agent functions:
  /// the existing ones are removed first, an agent function built with
  /// [AgentFunction.fromApi] going back to the declaration it wraps, and
  /// then the new ones are added. One built with [AgentFunction.fromApi]
  /// takes the place of the declaration it wraps, which must be in the
  /// catalog; any other is appended and must have a name of its own. So
  /// `copyWith(agentFunctions: const [])` gives back the catalog without its
  /// agent functions. Throws [A2uiCatalogError] when [agentFunctions] breaks
  /// these rules, or when an agent function's local `$defs` defines a name
  /// differently from the catalog's [definitions] or another agent function.
  Catalog<C, F> copyWith({
    Iterable<C>? components,
    Iterable<F>? functions,
    Iterable<AgentFunction>? agentFunctions,
    Schema? themeSchema,
    A2uiProtocolVersion? protocolVersion,
    Map<String, TypeDefinition>? types,
    SurfacePropertiesDefinition? surfaceProperties,
  }) {
    final List<C> newComponents = (components ?? this.components.values)
        .toList();
    final List<F> baseFunctions = functions != null
        ? functions.toList()
        : agentFunctions != null
        ? _stripAgentFunctions<F>(this.functions.values)
        : this.functions.values.toList();
    final List<F> newFunctions = agentFunctions != null
        ? _withAgentFunctions<F>(id, baseFunctions, agentFunctions)
        : baseFunctions;
    final bool functionsChanged = functions != null || agentFunctions != null;
    final A2uiProtocolVersion? nextVersion =
        protocolVersion ?? this.protocolVersion;
    final bool nextIsAtLeastV1 =
        nextVersion?.isAtLeast(A2uiProtocolVersion.v1_0) ?? false;
    final Schema? newTheme =
        themeSchema ??
        (surfaceProperties != null
            ? Schema.fromMap(
                JsonSchemaCodec.surfacePropertiesToJsonSchema(
                  surfaceProperties,
                  atLeastV1: nextIsAtLeastV1,
                ),
              )
            : this.themeSchema);
    final Map<String, Object?> nextDefs = types != null
        ? <String, Object?>{
            for (final MapEntry<String, TypeDefinition> e in types.entries)
              e.key: JsonSchemaCodec.typeDefinitionToJsonSchema(
                e.value,
                atLeastV1: nextIsAtLeastV1,
              ),
          }
        : _definitionsFor(newComponents, newFunctions, newTheme);
    final nextCanonicalTypes = types != null
        ? Map<String, TypeDefinition>.unmodifiable(types)
        : <String, TypeDefinition>{
            for (final MapEntry<String, TypeDefinition> e
                in _canonicalTypes.entries)
              if (nextDefs.containsKey(e.key)) e.key: e.value,
          };
    final SurfacePropertiesDefinition? nextSurfaceProps =
        surfaceProperties ?? (themeSchema != null ? null : _surfaceProperties);
    return Catalog<C, F>._(
      id: id,
      components: newComponents,
      functions: newFunctions,
      themeSchema: newTheme,
      schemaDialect: schemaDialect,
      schemaId: schemaId,
      title: title,
      description: description,
      protocolVersion: nextVersion,
      declaredProtocolVersion:
          protocolVersion == null || protocolVersion == this.protocolVersion
          ? _declaredProtocolVersion
          : protocolVersion.semverValue,
      instructions: instructions,
      definitions: {
        for (final MapEntry<String, Object?> entry in nextDefs.entries)
          if ((components == null || entry.key != 'anyComponent') &&
              (!functionsChanged || entry.key != 'anyFunction'))
            entry.key: entry.value,
      },
      otherFields: _otherFields,
      layout: _DocumentLayout(
        writesCatalogId: _layout.writesCatalogId,
        writesComponents: _layout.writesComponents,
        writesFunctions: _layout.writesFunctions,
        listsFunctions: nextIsAtLeastV1 ? false : _layout.listsFunctions,
        writesDefs: _layout.writesDefs,
        themeInDefs: _layout.themeInDefs,
        writesComponentUnion: components != null
            ? (_layout.writesComponentUnion ||
                  definitions.containsKey('anyComponent'))
            : _layout.writesComponentUnion,
        writesFunctionUnion: functionsChanged
            ? (definitions.containsKey('anyFunction')
                  ? true
                  : _layout.writesFunctionUnion)
            : (nextIsAtLeastV1 &&
                      _layout.writesFunctionUnion == null &&
                      !definitions.containsKey('anyFunction')
                  ? true
                  : _layout.writesFunctionUnion),
      ),
      canonicalTypes: nextCanonicalTypes,
      surfaceProperties: nextSurfaceProps,
      metadata: _metadata,
      documentSchemaUri: _documentSchemaUri,
    );
  }

  /// [definitions] without those that the current entries reference but
  /// [components], [functions] and [theme] no longer do.
  Map<String, Object?> _definitionsFor(
    Iterable<ComponentApi> components,
    Iterable<FunctionApi> functions,
    Schema? theme,
  ) {
    if (definitions.isEmpty) return definitions;
    Set<String> referencedBy(
      Iterable<ComponentApi> components,
      Iterable<FunctionApi> functions,
      Schema? theme,
    ) => _referencedDefs([
      for (final ComponentApi component in components) component.schema.value,
      for (final FunctionApi function in functions)
        function.definition ?? function.argumentSchema.value,
      theme?.value,
    ]);
    final Set<String> before = referencedBy(
      this.components.values,
      this.functions.values,
      themeSchema,
    );
    final Set<String> after = referencedBy(components, functions, theme);
    return {
      for (final MapEntry<String, Object?> entry in definitions.entries)
        if (!before.contains(entry.key) || after.contains(entry.key))
          entry.key: entry.value,
    };
  }

  /// The names of the [definitions] that [roots] reference, directly or
  /// through other definitions.
  Set<String> _referencedDefs(List<Object?> roots) {
    final String? base = schemaId;
    final referenced = <String>{};
    final pending = <Object?>[...roots];
    while (pending.isNotEmpty) {
      final Object? node = pending.removeLast();
      if (node is List) {
        pending.addAll(node);
      } else if (node is Map) {
        final Object? ref = node[r'$ref'] ?? node['catalogDefRef'];
        if (ref is String) {
          String? fragment;
          if (ref.startsWith('#/')) {
            fragment = ref;
          } else if (base != null && ref.startsWith('$base#/')) {
            fragment = ref.substring(base.length);
          }
          if (fragment != null && fragment.startsWith(r'#/$defs/')) {
            final String name = fragment
                .substring(8)
                .split('/')
                .first
                .replaceAll('~1', '/')
                .replaceAll('~0', '~');
            if (referenced.add(name) && definitions.containsKey(name)) {
              pending.add(definitions[name]);
            }
          }
        }
        pending.addAll(node.values);
      }
    }
    return referenced;
  }

  /// A copy of this catalog with [functions], which may be of another
  /// [FunctionApi] type, in place of its own.
  ///
  /// Everything else is kept as [copyWith] keeps it. Use it to give a
  /// catalog read by [Catalog.fromJson] evaluable functions, such as
  /// [FunctionImplementation]s with the same signatures.
  Catalog<C, G> withFunctions<G extends FunctionApi>(Iterable<G> functions) {
    final List<G> newFunctions = functions.toList();
    return Catalog<C, G>._(
      id: id,
      components: components.values.toList(),
      functions: newFunctions,
      themeSchema: themeSchema,
      schemaDialect: schemaDialect,
      schemaId: schemaId,
      title: title,
      description: description,
      protocolVersion: protocolVersion,
      declaredProtocolVersion: _declaredProtocolVersion,
      instructions: instructions,
      definitions: _definitionsFor(
        components.values,
        newFunctions,
        themeSchema,
      ),
      otherFields: _otherFields,
      layout: _layout,
      canonicalTypes: _canonicalTypes,
      surfaceProperties: _surfaceProperties,
      metadata: _metadata,
      documentSchemaUri: _documentSchemaUri,
    );
  }

  /// A new catalog with the id [catalogId], built from entries of this one
  /// and new entries.
  ///
  /// [components] and [functions] name the entries of this catalog to keep,
  /// in order; leaving one out keeps every entry of that kind.
  /// [addComponents] and [addFunctions] follow them, each replacing a kept
  /// entry of the same name. The new catalog keeps this catalog's protocol
  /// version, theme and document layout, and drops a definition that only
  /// entries left out referenced, as [copyWith] does.
  ///
  /// It does not keep this catalog's `$id`, title, description or
  /// [instructions], which describe this catalog: instructions often name its
  /// id and its components in their examples, so they would teach a model to
  /// write messages for the wrong catalog. [instructions] are the new
  /// catalog's own.
  ///
  /// Throws [A2uiCatalogError] if a name is not an entry of this catalog.
  Catalog<C, F> derive({
    required String catalogId,
    Iterable<String>? components,
    Iterable<C> addComponents = const [],
    Iterable<String>? functions,
    Iterable<F> addFunctions = const [],
    String? instructions,
  }) {
    List<E> pick<E>(
      String kind,
      Map<String, E> own,
      Iterable<String>? names,
      Iterable<E> added,
      String Function(E) nameOf,
    ) {
      final byName = <String, E>{
        for (final String name in names ?? own.keys)
          name:
              own[name] ??
              (throw A2uiCatalogError(
                "Catalog '$id' has no $kind '$name' to derive catalog "
                "'$catalogId' from.",
                catalogId: id,
              )),
      };
      for (final entry in added) {
        byName[nameOf(entry)] = entry;
      }
      return byName.values.toList();
    }

    final Catalog<C, F> entries = copyWith(
      components: pick(
        'component',
        this.components,
        components,
        addComponents,
        (C c) => c.name,
      ),
      functions: pick(
        'function',
        this.functions,
        functions,
        addFunctions,
        (F f) => f.name,
      ),
    );
    return Catalog<C, F>._(
      id: catalogId,
      components: entries.components.values.toList(),
      functions: entries.functions.values.toList(),
      themeSchema: entries.themeSchema,
      schemaDialect: entries.schemaDialect,
      schemaId: null,
      title: null,
      description: null,
      protocolVersion: entries.protocolVersion,
      declaredProtocolVersion: entries._declaredProtocolVersion,
      instructions: instructions,
      definitions: entries.definitions,
      otherFields: entries._otherFields,
      layout: entries._layout,
      canonicalTypes: entries._canonicalTypes,
      surfaceProperties: entries._surfaceProperties,
      metadata: entries._metadata,
      documentSchemaUri: entries._documentSchemaUri,
    );
  }

  static bool _hasRequiredParameters(
    Schema schema,
    Map<String, Object?> definitions,
  ) {
    final Map<String, Object?> raw = schema.value;
    final defs = <String, Object?>{
      ...definitions,
      if (raw case {r'$defs': final Map<Object?, Object?> local})
        ...local.cast<String, Object?>(),
    };
    final visited = <String>{};
    bool check(Object? node) {
      if (node is! Map) return false;
      final Object? required = node['required'];
      if (required is List && required.isNotEmpty) return true;
      if (node['allOf'] case final List<Object?> members) {
        if (members.any(check)) return true;
      }
      if (node[r'$ref'] case final String ref
          when ref.startsWith(r'#/$defs/') && visited.add(ref)) {
        if (check(followJsonPointer(defs, '/${ref.substring(8)}'))) {
          return true;
        }
      }
      return false;
    }

    return check(raw);
  }

  static Object? _deepCopyValue(Object? value) {
    if (value is Map) {
      final copy = <String, Object?>{
        for (final MapEntry<Object?, Object?> entry in value.entries)
          entry.key! as String: _deepCopyValue(entry.value),
      };
      if (_inlinedCatalogDefNodes[value] ?? false) {
        _inlinedCatalogDefNodes[copy] = true;
      }
      return copy;
    }
    if (value is List) {
      return [for (final Object? item in value) _deepCopyValue(item)];
    }
    return value;
  }

  /// Whether the JSON values [a] and [b] are equal.
  static bool _jsonEquals(Object? a, Object? b) {
    if (a is Map && b is Map) {
      if (a.length != b.length) return false;
      for (final MapEntry<Object?, Object?> entry in a.entries) {
        if (!b.containsKey(entry.key) ||
            !_jsonEquals(entry.value, b[entry.key])) {
          return false;
        }
      }
      return true;
    }
    if (a is List && b is List) {
      if (a.length != b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (!_jsonEquals(a[i], b[i])) return false;
      }
      return true;
    }
    return a == b;
  }
}

/// A component schema flattened by [Catalog.resolvedComponentSchemas].
final class _FlatComponent {
  const _FlatComponent({
    required this.schema,
    required this.propertiesWithDefRefs,
    required this.customProperties,
    required this.isCheckable,
  });

  /// The flattened schema, with local references inlined.
  final Schema schema;

  /// The flattened properties with their references to the catalog's own
  /// `$defs` kept, which [Catalog.validationSchema] writes so that a shared
  /// definition is bundled once.
  final Map<String, Object?> propertiesWithDefRefs;

  /// The property names explicitly declared by the component's own schema
  /// (excluding `ComponentCommon` and `Checkable` mixins and inline envelope
  /// stubs).
  final Set<String> customProperties;

  /// Whether the component schema includes the `Checkable` mixin or a
  /// check-rule array property.
  final bool isCheckable;
}

/// How [Catalog.toJson] lays out the parts of a catalog document that may be
/// written in more than one way.
///
/// [Catalog.fromJson] records the layout of the document it read; a catalog
/// defined in code uses the defaults.
final class _DocumentLayout {
  const _DocumentLayout({
    this.writesCatalogId = true,
    this.writesComponents = true,
    this.writesFunctions = false,
    this.listsFunctions = false,
    this.writesDefs = false,
    this.themeInDefs,
    this.writesComponentUnion = true,
    this.writesFunctionUnion,
  });

  /// Whether the document declares `catalogId`. The published v0.8 basic
  /// catalog does not.
  final bool writesCatalogId;

  /// Whether `components` is written even when the catalog has none.
  final bool writesComponents;

  /// Whether `functions` is written even when the catalog has none.
  final bool writesFunctions;

  /// Whether `functions` is a list of definitions rather than a map.
  final bool listsFunctions;

  /// Whether `$defs` is written even when it is empty.
  final bool writesDefs;

  /// Whether the theme is `$defs/theme` rather than a top-level `theme`;
  /// null for `$defs/theme`.
  final bool? themeInDefs;

  /// Whether `$defs/anyComponent` is the union of the components.
  final bool writesComponentUnion;

  /// Whether `$defs/anyFunction` is the union of the functions; null when
  /// the catalog has functions or targets v1.0 or later.
  final bool? writesFunctionUnion;
}

/// A deep copy of the JSON [value] whose maps and lists are unmodifiable.
Object? _frozenCopy(Object? value) {
  if (value is Map) {
    final frozen = Map<String, Object?>.unmodifiable({
      for (final MapEntry<Object?, Object?> entry in value.entries)
        entry.key! as String: _frozenCopy(entry.value),
    });
    if (Catalog._inlinedCatalogDefNodes[value] ?? false) {
      Catalog._inlinedCatalogDefNodes[frozen] = true;
    }
    return frozen;
  }
  if (value is List) {
    return List<Object?>.unmodifiable([
      for (final Object? item in value) _frozenCopy(item),
    ]);
  }
  return value;
}
