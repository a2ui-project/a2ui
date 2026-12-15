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
import 'dart:collection';

import 'package:json_schema_builder/json_schema_builder.dart';

import '../core/catalog.dart';
import '../core/common.dart';
import '../core/component_graph_bound.dart';
import '../core/component_model.dart';
import '../core/messages.dart';
import '../core/metadata.dart';
import '../core/renderer_capabilities.dart';
import '../core/surface_group_model.dart';
import '../core/surface_model.dart';
import '../primitives/cancellation.dart';
import '../primitives/errors.dart';
import '../primitives/protocol_version.dart';
import '../primitives/reactivity.dart';
import '../primitives/semver.dart';
import '../resolution/data_context.dart';
import '../rpc/rpc_handler.dart';
import '../security/url_schema.dart';
import '../security/url_security_policy.dart';
import '../validation/component_graph.dart';
import '../validation/component_refs.dart';
import '../validation/nested_calls.dart';
import '../validation/validation_config.dart';
import '../validation/validator.dart';
import 'adapters/version_adapter.dart';
import 'message_error_mapper.dart';
import 'operations.dart';

/// One message of a payload, routed: the JSON it arrived as and the
/// operations its version's adapter mapped it onto.
typedef _RoutedMessage = ({
  Map<String, Object?> json,
  List<InternalOperation> operations,
});

/// An `updateComponents` batch that passed every check, ready to apply.
typedef _CheckedBatch = ({
  List<Map<String, Object?>> resolved,
  Map<String, ComponentRefFields> refFields,
  A2uiProtocolVersion version,
});

/// The central processor for A2UI messages on renderer side.
///
/// It consumes the agent-to-renderer messages
/// (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`)
/// and builds the surface state a renderer draws from. An agent can also run
/// it headlessly, to evaluate the UI its own payload would produce.
///
/// Not to be confused with the Agent SDK's `A2uiRequestProcessor`, which runs
/// the other way: it parses model output into the payloads this consumes.
///
/// Each message is routed on the protocol version it declares: the
/// [adapterRegistry] picks the [VersionAdapter] for that version, which maps
/// the message onto version-independent [InternalOperation]s, and the
/// processor executes those. One processor therefore holds surfaces of
/// different versions side by side, each recording its own
/// [SurfaceModel.protocolVersion].
///
/// This is the entry point for validation as well as for processing, because
/// it is what holds every supported [catalogs] entry and can therefore decide
/// which catalog each item belongs to. [PayloadValidator] checks one component,
/// function call or theme against one catalog; the processor resolves that
/// catalog per item and calls [validatorFor] for it. That split is what lets a
/// surface mix catalogs, which v1.0 allows through the `catalogId` a component
/// or function call may carry to override the surface-level default.
///
/// [processMessages] is the entry point for both sides. It takes raw decoded
/// JSON or parsed messages and applies them to the surface state, checking
/// each message against the surface it joins as it goes, so graph checks
/// resolve references against what the surface already holds. An agent checks
/// its own output the same way, over a processor it keeps for the session: the
/// state it builds up is what makes an incremental update checkable rather
/// than waved through.
///
/// Validation runs per message. Envelopes are checked as the payload is
/// parsed, a surface's theme and catalog version when the surface is created,
/// and each batch of components before any of it is applied: duplicate ids
/// within the batch, every component against its catalog's schema, and, when
/// the processor has a [validationConfig], the surface the batch would leave
/// behind (the components already there, with the batch applied on top) as
/// one graph. Without a config the graph is not checked, so a surface may
/// arrive across several messages in any order; see [ValidationConfig].
class MessageProcessor<T extends ComponentApi> {
  final SurfaceGroupModel<T> model;

  /// The catalogs the processor holds, in priority order: the ones it was
  /// created with, then the ones [addCatalog] added. The list cannot be
  /// modified; add a catalog with [addCatalog].
  late final List<Catalog<T, FunctionImplementation>> catalogs =
      UnmodifiableListView(_catalogs);

  /// The processor's own copy of the list passed to the constructor, which
  /// [addCatalog] adds to.
  final List<Catalog<T, FunctionImplementation>> _catalogs;

  /// The protocol version this processor targets by default, or null for
  /// none.
  ///
  /// It does not supply a version for messages. Every message must declare
  /// its own `version`, and a message without one is rejected. Each message is
  /// routed on the version it declares, through [adapterRegistry], and is not
  /// checked against this one.
  final A2uiProtocolVersion? defaultVersion;

  /// The adapters messages are routed through, one per protocol version.
  ///
  /// Defaults to [VersionAdapterRegistry.standard].
  final VersionAdapterRegistry adapterRegistry;

  /// Which checks each message must pass, or null, the default, for none of
  /// the graph checks.
  ///
  /// With a config, every `updateComponents` must leave its surface a graph
  /// the config's flags accept; [ValidationConfig.strict] requires a root,
  /// references that resolve and every component reachable from the root,
  /// which a surface delivered across several messages satisfies only once
  /// the last of them has arrived. Without a config, duplicate ids within a
  /// batch and the schemas of declared component types are still checked.
  final ValidationConfig? validationConfig;

  /// The validation config of the call in progress, which replaces
  /// [validationConfig] while the call runs.
  ValidationConfig? _callConfig;

  /// The validation config the checks of the current call follow.
  ValidationConfig? get _config => _callConfig ?? validationConfig;

  /// The shared `common_types.json` definitions the validators resolve
  /// against, for every protocol version, or null to use the copy this package
  /// publishes for each message's version.
  ///
  /// Pass an empty map to leave the shared types unchecked.
  final Map<String, Object?>? commonTypesSchema;

  /// One validator per catalog, protocol version and whether unknown
  /// elements are allowed, built on first use.
  final Map<
    (String, A2uiProtocolVersion, bool),
    PayloadValidator<T, FunctionImplementation>
  >
  _validators = {};

  /// Each catalog's child-reference fields, by catalog id, built on first use.
  final Map<String, Map<String, ComponentRefFields>> _refFields = {};

  /// Each catalog's composition constraints, by catalog id, built on first
  /// use.
  final Map<String, Map<String, CompositionRule>> _compositionRules = {};

  /// The RPC layer: it answers the `callRendererFunction` messages this
  /// processor receives, settles its `agentFunctionResponse`s, and sends the
  /// `callAgentFunction`s made through [callAgentFunction] or by a surface's
  /// fallback for a function no catalog implements.
  late final RpcHandler rpc = RpcHandler(
    catalogs: catalogs,
    outboundListener: _outboundListener,
    defaultTimeout: _defaultTimeout,
    urlSecurityPolicy: urlSecurityPolicy,
  );

  final OutboundMessageListener? _outboundListener;
  final Duration _defaultTimeout;
  bool _disposed = false;

  /// When true, [_outboundListener] also receives an [ActionMessage] for each
  /// action emitted on [SurfaceGroupModel.onAction].
  ///
  /// Requires `outboundListener` on the constructor. `onAction` and
  /// [SurfaceGroupModel.onAction] still fire.
  final bool unifiedOutbound;

  /// When true, [processMessages] and [processMessagesAsync] emit mapped
  /// [ErrorMessage]s to [SurfaceGroupModel.onError] and [_outboundListener]
  /// without rethrowing [A2uiError]s.
  final bool reportErrorsOnly;

  /// How many settled agent call answers each surface keeps; see
  /// [SurfaceModel.maxAgentCallCacheEntries].
  final int maxAgentCallCacheEntries;

  /// Decides which URLs components and functions may load, open, or embed
  /// on every surface this processor creates, and in a `callRendererFunction`
  /// that targets no surface. Defaults to [PermissiveUrlSecurityPolicy],
  /// which applies only the built-in baseline checks.
  final UrlSecurityPolicy urlSecurityPolicy;

  /// Opens the URLs `openUrl` was allowed to open, for example after asking
  /// the user to confirm, in place of the callback the basic catalog was
  /// built with. It only ever receives URLs [urlSecurityPolicy] allowed.

  /// [outboundListener] receives every message the RPC layer sends to the
  /// agent and mapped [ErrorMessage]s from [processMessages]. When
  /// [unifiedOutbound] is true, [outboundListener] also receives an
  /// [ActionMessage] for each action emitted on [SurfaceGroupModel.onAction];
  /// [outboundListener] must then be provided, or the constructor throws
  /// [ArgumentError]. [_defaultTimeout] bounds how long [callAgentFunction]
  /// waits for an answer; see [RpcHandler]. [maxAgentCallCacheEntries] is
  /// passed to each surface (see [SurfaceModel.maxAgentCallCacheEntries]); it
  /// must be at least 1, or the constructor throws [ArgumentError].
  /// [urlSecurityPolicy] is passed to each surface
  /// too; there is one policy per processor.
  MessageProcessor({
    required List<Catalog<T, FunctionImplementation>> catalogs,
    this.defaultVersion,
    this.validationConfig,
    this.commonTypesSchema,
    VersionAdapterRegistry? adapterRegistry,
    void Function(A2uiRendererAction)? onAction,
    void Function(A2uiRendererError)? onError,
    OutboundMessageListener? outboundListener,
    this.unifiedOutbound = false,
    this._defaultTimeout = const Duration(seconds: 30),
    this.reportErrorsOnly = false,
    this.maxAgentCallCacheEntries = 256,
    this.urlSecurityPolicy = defaultUrlSecurityPolicy,
  }) : _catalogs = List.of(catalogs),
       adapterRegistry = adapterRegistry ?? VersionAdapterRegistry.standard(),
       model = SurfaceGroupModel<T>(),
       _outboundListener = outboundListener {
    if (unifiedOutbound && outboundListener == null) {
      throw ArgumentError.value(
        unifiedOutbound,
        'unifiedOutbound',
        'outboundListener must be provided when unifiedOutbound is true.',
      );
    }
    if (maxAgentCallCacheEntries < 1) {
      throw ArgumentError.value(
        maxAgentCallCacheEntries,
        'maxAgentCallCacheEntries',
        'Must be at least 1.',
      );
    }
    final A2uiProtocolVersion? target = validationConfig?.targetVersion;
    final A2uiProtocolVersion? defaultVersion = this.defaultVersion;
    if (target != null && defaultVersion != null && target != defaultVersion) {
      throw A2uiValidationError(
        "ValidationConfig.targetVersion is '${target.jsonValue}' but this "
        "processor defaults to '${defaultVersion.jsonValue}'.",
      );
    }
    if (unifiedOutbound) {
      model.onAction.subscribe(_forwardAction);
    }
    if (onAction != null) {
      model.onAction.subscribe(onAction);
    }
    if (onError != null) {
      model.onError.subscribe(onError);
    }
  }

  /// A processor an agent checks its own outbound payloads with, holding the
  /// [catalogs] it negotiated with the renderer.
  ///
  /// An agent describes and validates functions but never runs them, so the
  /// catalogs it holds are [CatalogApi]s, whose functions are signatures. A
  /// processor holds catalogs of [FunctionImplementation]s, so each function
  /// is kept as a signature that cannot be invoked.
  ///
  /// The processor applies each payload as a renderer would, under
  /// [validationConfig], which defaults to [ValidationConfig.strict], so an
  /// agent that keeps it for a session checks each payload against the
  /// surfaces the earlier ones built.
  ///
  /// Nothing runs. A `callRendererFunction` is checked against the signature
  /// of the function it names, and throws where a renderer would answer it
  /// with an error, rather than being run and answered. An
  /// `agentFunctionResponse` answers a call the renderer made, so it settles
  /// nothing here.
  factory MessageProcessor.forAgent({
    required List<Catalog<T, FunctionApi>> catalogs,
    A2uiProtocolVersion? defaultVersion,
    ValidationConfig? validationConfig = ValidationConfig.strict,
    VersionAdapterRegistry? adapterRegistry,
    void Function(A2uiRendererError)? onError,
    OutboundMessageListener? outboundListener,
    bool reportErrorsOnly = false,
  }) => MessageProcessor<T>(
    catalogs: [
      for (final Catalog<T, FunctionApi> catalog in catalogs)
        catalog.withFunctions(
          catalog.functions.values.map(_FunctionSignature.new),
        ),
    ],
    defaultVersion: defaultVersion,
    validationConfig: validationConfig,
    adapterRegistry: adapterRegistry,
    onError: onError,
    outboundListener: outboundListener,
    reportErrorsOnly: reportErrorsOnly,
  ).._checksOnly = true;

  /// Whether this processor checks the function calls it receives rather
  /// than running them, as one from [MessageProcessor.forAgent] does.
  bool _checksOnly = false;

  /// Adds [catalog] to the ones this processor holds.
  ///
  /// `createSurface` messages, renderer function calls and
  /// [getRendererCapabilities] see the catalog from this call on. Surfaces
  /// created before the call keep the catalogs they were created with.
  ///
  /// Throws [A2uiCatalogError] when this processor already holds a catalog
  /// with the same id.
  void addCatalog(Catalog<T, FunctionImplementation> catalog) {
    if (catalogs.any((held) => held.id == catalog.id)) {
      throw A2uiCatalogError(
        "Catalog '${catalog.id}' is already registered.",
        catalogId: catalog.id,
      );
    }
    // The RPC handler holds a view of this same list, so it sees the catalog.
    _catalogs.add(catalog);
  }

  /// The validator for [catalog].
  ///
  /// A component belongs to exactly one catalog, so a validator is scoped to
  /// one rather than handed the whole supported set. The processor is what
  /// routes each item to the right one, which is what keeps a component of one
  /// catalog from passing on a surface whose default is another, and what lets
  /// a v1.0 surface mix catalogs.
  ///
  /// Built once per catalog, version and
  /// [ValidationConfig.allowUnknownElements], and reused. The validator
  /// caches resolved component schemas, which a fresh instance per batch
  /// would rebuild on every message. It reads no other part of the config, so
  /// a config passed to one call, which may be a new object each time, does
  /// not build another.
  ///
  /// A v1.0 function call nested in a component runs in the catalog it
  /// resolves to, not necessarily the component's. The component's validator
  /// checks the calls that run in the component's catalog (see
  /// `nestedCallRunsInCatalog`), and the processor checks each other call
  /// against the catalog it resolves to.
  ///
  /// Throws [A2uiValidationError] when this package publishes no
  /// `common_types.json` for [version] and [commonTypesSchema] is null.
  PayloadValidator<T, FunctionImplementation> validatorFor(
    Catalog<T, FunctionImplementation> catalog, {
    A2uiProtocolVersion version = A2uiProtocolVersion.v0_9,
  }) {
    // Without a config nothing is being validated against the graph, and an
    // undeclared type is tolerated too.
    final bool allowUnknown = _config?.allowUnknownElements ?? true;
    return _validators.putIfAbsent(
      (catalog.id, version, allowUnknown),
      () => PayloadValidator<T, FunctionImplementation>(
        catalog: catalog,
        commonTypesSchema: commonTypesSchema,
        protocolVersion: version,
        config: ValidationConfig(allowUnknownElements: allowUnknown),
      ),
    );
  }

  /// The supported catalog with [catalogId].
  ///
  /// Throws [A2uiCatalogError] when this processor supports no such catalog,
  /// which for a renderer means the agent named a catalog outside the
  /// capabilities it advertised.
  Catalog<T, FunctionImplementation> catalogFor(String catalogId) {
    for (final Catalog<T, FunctionImplementation> catalog in catalogs) {
      if (catalog.id == catalogId) return catalog;
    }
    throw A2uiCatalogError(
      "Catalog '$catalogId' is not supported by this processor. Supported: "
      '${catalogs.map((c) => c.id).join(', ')}.',
      catalogId: catalogId,
    );
  }

  /// Processes a payload, applying each message to the surface it names.
  ///
  /// [payload] may be raw decoded JSON — a lone envelope, a list of
  /// envelopes, or the `{messages: [...]}` wrapper — or parsed messages: an
  /// [AgentToRendererMessagePayload], a lone [AgentToRendererMessage], or a
  /// list of them. A list may mix the two forms. A null payload and an empty
  /// list are an empty batch.
  ///
  /// Every message is parsed and mapped onto operations before any is
  /// applied, so a malformed envelope anywhere in the payload rejects it
  /// whole. Each message is then checked as it is applied, against the
  /// surface state the earlier messages left behind, and a message that fails
  /// leaves its surface as it was. For components that means each against the
  /// catalog it belongs to, then, under a [validationConfig], the surface they
  /// would leave behind: a payload that declares a parent in one
  /// `updateComponents` and its child in a later one needs
  /// [ValidationConfig.allowDanglingReferences], or both in one message, or
  /// no config.
  ///
  /// Errors and warnings that surfaces report while a message is applied
  /// reach their listeners in a microtask after this returns or throws.
  ///
  /// Throws [A2uiValidationError] for a payload of any other shape, an
  /// envelope that is not a well-formed message of the version it declares, a
  /// version no adapter in [adapterRegistry] serves, a component that does not
  /// match its catalog, or a message [ValidationConfig.allowedMessages] does
  /// not list; [A2uiIntegrityError] for a message naming a surface that does
  /// not exist, a duplicate id, and under a config a missing root, a reference
  /// to no component or an unreachable component; [A2uiRecursionError] under a
  /// config for a cycle or an over-deep chain; and [A2uiCatalogError] for a
  /// catalog this processor does not support, or one whose `protocolVersion`
  /// is missing or incompatible with the message creating a surface.
  ///
  /// A `callRendererFunction` is answered through [rpc] after this returns;
  /// [isUserActivated] tells it whether the payload is being handled within
  /// a user activation, which a function that requires one needs. Use
  /// [processMessagesAsync] to wait for the answer.
  ///
  /// A [validationConfig] replaces the processor's own for this call. An
  /// agent that checks its messages against a renderer's processor passes
  /// the checks it makes, whatever the renderer was created with.
  void processMessages(
    Object? payload, {
    bool isUserActivated = false,
    ValidationConfig? validationConfig,
  }) {
    if (reportErrorsOnly) {
      processMessagesWithErrors(
        payload,
        isUserActivated: isUserActivated,
        validationConfig: validationConfig,
      );
      return;
    }
    _withConfig(validationConfig, () {
      final List<Object?> items = _unwrapItems(payload);
      final List<_RoutedMessage> routed = [
        for (var i = 0; i < items.length; i++) _routeAt(items[i], i),
      ];
      for (final message in routed) {
        for (final Future<void>? work in _applySafely(
          message,
          isUserActivated,
        )) {
          // Never fails: handleCallRendererFunction answers errors instead.
          if (work != null) unawaited(work);
        }
      }
    });
  }

  /// Processes [payload] and returns any [ErrorMessage]s emitted for failing
  /// messages without rethrowing [A2uiError]s.
  List<ErrorMessage> processMessagesWithErrors(
    Object? payload, {
    bool isUserActivated = false,
    ValidationConfig? validationConfig,
  }) {
    return _withConfig(validationConfig, () {
      final errors = <ErrorMessage>[];
      final List<Object?> items;
      try {
        items = _itemsOf(payload);
      } on A2uiError catch (error) {
        errors.add(_emitAndForwardError(error, rawMessage: payload));
        return errors;
      }
      for (var i = 0; i < items.length; i++) {
        final Object? item = items[i];
        Map<String, Object?>? routedJson;
        try {
          final _RoutedMessage routed = _route(item);
          routedJson = routed.json;
          for (final Future<void>? work in _apply(routed, isUserActivated)) {
            if (work != null) unawaited(work);
          }
        } on A2uiError catch (error) {
          final Object? rawMessage = routedJson ?? item;
          final A2uiError enriched = _enrichEnvelopeError(error, rawMessage, i);
          errors.add(_emitAndForwardError(enriched, rawMessage: rawMessage));
        }
      }
      return errors;
    });
  }

  /// [processMessages], for messages whose operations complete
  /// asynchronously.
  ///
  /// Completes once every `callRendererFunction` in [payload] has been run
  /// and its `rendererFunctionResponse` emitted; the other operations are
  /// applied as [processMessages] applies them, and a failure of theirs fails
  /// the returned future.
  ///
  /// A [validationConfig] replaces the processor's own while each message is
  /// checked and applied, as for [processMessages]. The call does not hold
  /// it across the waits for function calls.
  Future<void> processMessagesAsync(
    Object? payload, {
    bool isUserActivated = false,
    ValidationConfig? validationConfig,
  }) async {
    if (reportErrorsOnly) {
      processMessagesWithErrors(
        payload,
        isUserActivated: isUserActivated,
        validationConfig: validationConfig,
      );
      return;
    }
    final List<_RoutedMessage> routed = _withConfig(validationConfig, () {
      final List<Object?> items = _unwrapItems(payload);
      return [for (var i = 0; i < items.length; i++) _routeAt(items[i], i)];
    });
    for (final message in routed) {
      final List<Future<void>?> started = _withConfig(
        validationConfig,
        () => _applySafely(message, isUserActivated),
      );
      for (final work in started) {
        if (work != null) await work;
      }
    }
  }

  /// Runs [body] under [config], when given, in place of the processor's own
  /// config. [body] must be synchronous.
  R _withConfig<R>(ValidationConfig? config, R Function() body) {
    if (config == null) return body();
    final ValidationConfig? outer = _callConfig;
    _callConfig = config;
    try {
      return body();
    } finally {
      _callConfig = outer;
    }
  }

  List<Object?> _unwrapItems(Object? payload) {
    try {
      return _itemsOf(payload);
    } on A2uiError catch (error) {
      _emitAndForwardError(error, rawMessage: payload);
      rethrow;
    }
  }

  _RoutedMessage _routeAt(Object? item, int index) {
    try {
      return _route(item);
    } on A2uiError catch (error) {
      final A2uiError enriched = _enrichEnvelopeError(error, item, index);
      _emitAndForwardError(enriched, rawMessage: item);
      throw enriched;
    }
  }

  List<Future<void>?> _applySafely(
    _RoutedMessage message,
    bool isUserActivated,
  ) {
    try {
      return _apply(message, isUserActivated);
    } on A2uiError catch (error) {
      final A2uiError enriched = _enrichApplyError(error, message.json);
      _emitAndForwardError(enriched, rawMessage: message.json);
      throw enriched;
    }
  }

  static final RegExp _missingFieldPattern = RegExp(
    r"Message '(\w+)' is missing required field '([\w.@]+)'",
  );

  static final RegExp _invalidFieldPattern = RegExp(
    r"Field '([\w.@]+)' must be",
  );

  static A2uiError _enrichEnvelopeError(
    A2uiError error,
    Object? item,
    int index,
  ) {
    final String? surfaceId = _extractEnvelopeString(item, 'surfaceId');
    final String? functionCallId = _extractEnvelopeString(
      item,
      'functionCallId',
    );
    if (error is! A2uiValidationError) {
      return error.withContext(
        surfaceId: surfaceId,
        functionCallId: functionCallId,
      );
    }
    List<A2uiErrorDetail>? details;
    String? inferredPointer;
    if (error.errors.isEmpty) {
      final (A2uiErrorDetail detail, String? pointer)? inferred =
          _inferEnvelopeDetail(error, item, index, surfaceId);
      if (inferred != null) {
        details = [inferred.$1];
        inferredPointer = inferred.$2;
      }
    }
    return error.withContext(
      surfaceId: surfaceId,
      functionCallId: functionCallId,
      path: error.path ?? inferredPointer,
      errors: details,
    );
  }

  static (A2uiErrorDetail, String?)? _inferEnvelopeDetail(
    A2uiValidationError error,
    Object? item,
    int index,
    String? surfaceId,
  ) {
    final String? pointer = error.path;
    // Body-relative details need the message type, so only infer envelope keys.
    if (item is Map &&
        pointer != null &&
        pointer.startsWith('/') &&
        !pointer.substring(1).contains('/')) {
      final String key = pointer
          .substring(1)
          .replaceAll('~1', '/')
          .replaceAll('~0', '~');
      if (item.containsKey(key)) {
        return (
          A2uiErrorDetail(
            path: 'messages.$index.$key',
            code: 'invalid_value',
            message: error.message,
            surfaceId: surfaceId,
          ),
          pointer,
        );
      }
    }
    if (item is Map && error.message.contains('version')) {
      return (
        A2uiErrorDetail(
          path: 'messages.$index.version',
          code: item.containsKey('version') ? 'invalid_value' : 'missing_field',
          message: error.message,
          surfaceId: surfaceId,
        ),
        '/version',
      );
    }
    final RegExpMatch? missing = _missingFieldPattern.firstMatch(error.message);
    if (missing != null) {
      final String field = missing.group(2)!;
      return (
        A2uiErrorDetail(
          path: 'messages.$index.${missing.group(1)}.$field',
          code: 'missing_field',
          message: error.message,
          surfaceId: surfaceId,
        ),
        '/${field.replaceAll('.', '/')}',
      );
    }
    final RegExpMatch? invalid = _invalidFieldPattern.firstMatch(error.message);
    if (invalid != null) {
      final String fullField = invalid.group(1)!;
      final List<String> parts = fullField.split('.');
      final relPointer = parts.length > 1
          ? '/${parts.skip(1).join('/')}'
          : '/$fullField';
      return (
        A2uiErrorDetail(
          path: 'messages.$index.$fullField',
          code: 'type_mismatch',
          message: error.message,
          surfaceId: surfaceId,
        ),
        relPointer,
      );
    }
    return null;
  }

  static A2uiError _enrichApplyError(
    A2uiError error,
    Map<String, Object?> json,
  ) => error.withContext(
    surfaceId: _extractEnvelopeString(json, 'surfaceId'),
    functionCallId: _extractEnvelopeString(json, 'functionCallId'),
  );

  static String? _extractEnvelopeString(Object? item, String field) {
    if (item is! Map) return null;
    for (final Object? value in item.values) {
      if (value is Map) {
        final Object? candidate = value[field];
        if (candidate is String && candidate.isNotEmpty) return candidate;
      }
    }
    return null;
  }

  String _fallbackWireVersion() {
    final String? explicit =
        defaultVersion?.jsonValue ?? _config?.targetVersion?.jsonValue;
    if (explicit != null) return explicit;
    final bool allV1 =
        catalogs.isNotEmpty &&
        catalogs.every(
          (c) =>
              c.protocolVersion != null &&
              c.protocolVersion!.isAtLeast(A2uiProtocolVersion.v1_0),
        );
    return allV1 ? '1.0' : 'v0.9';
  }

  void _forwardAction(A2uiRendererAction action) {
    if (_disposed) return;
    final SurfaceModel<T>? surface = model.getSurface(action.surfaceId);
    final String? protocolVersion = surface?.protocolVersion;
    final String version =
        (protocolVersion != null
            ? A2uiProtocolVersion.tryParseSemVer(protocolVersion)?.jsonValue
            : null) ??
        _fallbackWireVersion();
    final message = ActionMessage(version: version, action: action);
    final OutboundMessageListener? listener = _outboundListener;
    if (listener != null) {
      try {
        final FutureOr<void> result = listener(message);
        if (result is Future) {
          unawaited(result.catchError((Object _) {}));
        }
      } catch (_) {}
    }
  }

  ErrorMessage _emitAndForwardError(A2uiError error, {Object? rawMessage}) {
    final ErrorMessage errorMessage = MessageErrorMapper.map(
      error,
      rawMessage: rawMessage,
      defaultVersion: _fallbackWireVersion(),
    );
    final String? surfaceId = errorMessage.error.surfaceId;
    final SurfaceModel<T>? surface = (surfaceId != null && surfaceId.isNotEmpty)
        ? model.getSurface(surfaceId)
        : null;
    if (surface != null) {
      unawaited(surface.dispatchError(errorMessage.error));
    } else {
      model.emitError(errorMessage.error);
    }
    final OutboundMessageListener? listener = _outboundListener;
    if (!_disposed && listener != null) {
      try {
        final FutureOr<void> result = listener(errorMessage);
        if (result is Future) {
          unawaited(result.catchError((Object _) {}));
        }
      } catch (_) {}
    }
    return errorMessage;
  }

  /// Sends [call] to the agent on behalf of [surfaceId] and completes with
  /// its result. The same as `rpc.callAgentFunction`, which needs no setup
  /// this processor would otherwise do first.
  Future<Object?> callAgentFunction(
    String surfaceId,
    FunctionCall call, {
    CallOptions? options,
  }) => rpc.callAgentFunction(surfaceId, call, options: options);

  /// Disposes every surface and the RPC layer, failing its pending calls.
  void dispose() {
    _disposed = true;
    model.dispose();
    rpc.dispose();
  }

  /// The items [payload] carries, each a raw envelope or a parsed message.
  static List<Object?> _itemsOf(Object? payload) => switch (payload) {
    null => const [],
    final AgentToRendererMessagePayload batch => batch.messages,
    final AgentToRendererMessage message => [message],
    final List<Object?> list => list,
    final Map<Object?, Object?> wrapper when wrapper.containsKey('messages') =>
      switch (wrapper['messages']) {
        final List<Object?> list => list,
        _ => throw A2uiValidationError(
          "Payload field 'messages' must be a list of envelopes.",
        ),
      },
    final Map<Object?, Object?> envelope => [envelope],
    _ => throw A2uiValidationError(
      'Invalid JSON: Payload must be an envelope, a list of envelopes, '
      'or a {messages: [...]} wrapper; got ${payload.runtimeType}.',
    ),
  };

  /// Maps one payload item onto operations through the adapter for the
  /// version it declares.
  _RoutedMessage _route(Object? item) {
    switch (item) {
      case final AgentToRendererMessage message:
        return (
          json: message.toJson(),
          operations: adapterRegistry
              .resolveMessage(message)
              .operationsFor(message),
        );
      case final Map<Object?, Object?> envelope
          when envelope.keys.every((key) => key is String):
        final Map<String, Object?> json = _withoutDroppedTheme(
          envelope.cast<String, Object?>(),
        );
        return (
          json: json,
          operations: adapterRegistry.resolve(json).toOperations(json),
        );
      default:
        throw A2uiValidationError(
          'Invalid JSON: Each message must be a JSON object with string keys; '
          'got ${item.runtimeType}.',
        );
    }
  }

  /// [envelope] without the `theme` of a v1.0 `createSurface` when the
  /// current config allows unknown elements, as
  /// [ValidationConfig.relaxed] does and no config does.
  ///
  /// v1.0 removed `theme`, so strict validation rejects a `createSurface`
  /// carrying one, and a relaxed processor drops it and creates the surface
  /// as if it had none.
  Map<String, Object?> _withoutDroppedTheme(Map<String, Object?> envelope) {
    if (!(_config?.allowUnknownElements ?? true)) return envelope;
    final Object? body = envelope['createSurface'];
    if (body is! Map<Object?, Object?> ||
        !body.containsKey('theme') ||
        !body.keys.every((key) => key is String)) {
      return envelope;
    }
    final Object? rawVersion = envelope['version'];
    final A2uiProtocolVersion? version = rawVersion is String
        ? A2uiProtocolVersion.tryParse(rawVersion)
        : null;
    if (version == null || !version.isAtLeast(A2uiProtocolVersion.v1_0)) {
      return envelope;
    }
    return {
      ...envelope,
      'createSurface': Map<String, Object?>.from(body)..remove('theme'),
    };
  }

  /// Applies [message]'s operations in order and returns, for each, the
  /// asynchronous work it started, or null for one that completed in place.
  List<Future<void>?> _apply(_RoutedMessage message, bool isUserActivated) {
    final List<String>? allowed = _config?.allowedMessages;
    if (allowed != null) {
      for (final InternalOperation operation in message.operations) {
        if (!allowed.contains(operation.messageType)) {
          throw A2uiValidationError(
            "Message '${operation.messageType}' is not permitted by "
            'ValidationConfig.allowedMessages.',
          );
        }
      }
    }

    // Data-model paths and nested function calls, which need no surface state
    // and so are checked for every message before it is applied. Part of the
    // validation a config turns on.
    if (_config != null) {
      checkPathsAndRecursion(message.json);
    }

    return [
      for (final InternalOperation operation in message.operations)
        _execute(operation, isUserActivated),
    ];
  }

  Future<void>? _execute(InternalOperation operation, bool isUserActivated) {
    switch (operation) {
      case CreateSurfaceOp():
        _createSurface(operation);
      case UpdateComponentsOp():
        _updateComponents(operation);
      case UpdateDataModelOp():
        final SurfaceModel<T> surface = _surfaceFor(operation.surfaceId);
        final String? opPath = operation.path;
        if (_config != null &&
            opPath != null &&
            opPath.isNotEmpty &&
            !opPath.startsWith('/')) {
          final msg = "Invalid path syntax: '$opPath'";
          throw A2uiValidationError(
            msg,
            path: '/path',
            surfaceId: operation.surfaceId,
            errors: [
              A2uiErrorDetail(
                path: '/path',
                code: 'invalid_value',
                message: msg,
                surfaceId: operation.surfaceId,
              ),
            ],
          );
        }
        surface.dataModel.set(opPath ?? '/', operation.value);
      case DeleteSurfaceOp():
        // An unknown surface id is a no-op, matching the conformance suite
        // and the TypeScript and Python SDKs.
        model.deleteSurface(operation.surfaceId);
        rpc.cancelSurfaceCalls(operation.surfaceId);
      case CallRendererFunctionOp():
        if (_checksOnly) {
          _checkRendererFunctionCall(operation, isUserActivated);
          return null;
        }
        if (_config != null) {
          _checkRendererFunctionCall(operation, isUserActivated);
        }
        return _callRendererFunction(operation, isUserActivated);
      case AgentFunctionResponseOp():
        rpc.handleAgentFunctionResponse(
          AgentFunctionResponseMessage(
            version: operation.version.jsonValue,
            response: operation.response,
          ),
        );
    }
    return null;
  }

  /// Checks [message], a `callRendererFunction` an agent is about to send,
  /// as [processMessages] on a processor from [MessageProcessor.forAgent]
  /// checks it, except that the surface it names need not exist.
  ///
  /// For an agent that checks a call on its own, such as one a parser reads
  /// as it streams, whose surface an earlier response may have created.
  /// [isUserActivated] is as for [processMessages].
  ///
  /// A call nested in the arguments that names no `catalogId` runs in the
  /// default catalog of the surface the message names, which [model] holds
  /// unless the surface is one the agent only assumes exists. With
  /// [assumesSurface], or when [model] lacks the surface, its default
  /// catalog is unknown, so such a call passes if some catalog this
  /// processor holds declares the function and the agent may make the
  /// call in it.
  ///
  /// Throws [A2uiValidationError] wherever a renderer holding [catalogs]
  /// would answer the call with an `INVALID_FUNCTION_CALL` error.
  void checkRendererFunctionCall(
    CallRendererFunctionMessage message, {
    bool isUserActivated = false,
    bool assumesSurface = false,
  }) {
    final SurfaceModel<T>? surface = switch (message.surfaceId) {
      final String surfaceId when !assumesSurface => model.getSurface(
        surfaceId,
      ),
      _ => null,
    };
    for (final InternalOperation operation in _route(message).operations) {
      if (operation is CallRendererFunctionOp) {
        _checkFunctionCall(operation, isUserActivated, surface: surface);
      }
    }
  }

  /// Checks a `callRendererFunction` an agent is about to send, without
  /// running it: the surface it names exists, and the call passes
  /// [_checkFunctionCall].
  ///
  /// Throws [A2uiValidationError] wherever a renderer would answer the call
  /// with an `INVALID_FUNCTION_CALL` error.
  void _checkRendererFunctionCall(
    CallRendererFunctionOp operation,
    bool isUserActivated,
  ) {
    SurfaceModel<T>? surface;
    if (operation.surfaceId case final String surfaceId) {
      surface =
          model.getSurface(surfaceId) ??
          (throw A2uiValidationError(
            "Function call '${operation.functionCallId}' names surface "
            "'$surfaceId', which does not exist.",
          ));
    }
    _checkFunctionCall(operation, isUserActivated, surface: surface);
  }

  /// Checks the call of a `callRendererFunction`: the catalog it names is
  /// one this processor holds, that catalog declares the function, the agent
  /// may call it, and its arguments match its signature.
  ///
  /// The agent may call a function whose `allowedCallers` is `agentOnly` or
  /// `rendererOrAgent`, and one that requires a user activation only when
  /// [isUserActivated] is true. The arguments are checked as written, as a
  /// component's nested calls are, rather than resolved against the data
  /// model first, which only the renderer holds.
  ///
  /// A call nested in the arguments runs in the catalog it names, which this
  /// processor must hold too. One that names none runs where the renderer
  /// evaluates the arguments: in the call's catalog when the message names
  /// no surface, or else in the default catalog of [surface], the surface it
  /// names, and is rejected if that surface has none. When the message names
  /// a surface but [surface] is null, the surface is one the caller assumes
  /// exists, whose default catalog is unknown, so such a call passes if some
  /// catalog this processor holds declares the function and the agent
  /// may make the call in it. Each nested call runs under the agent's caller
  /// boundary, so it may not call a `rendererOnly` function, nor, unless
  /// [isUserActivated], one that requires a user activation. Each call may
  /// hold only the fields `FunctionCall` allows.
  ///
  /// Throws [A2uiValidationError] wherever a renderer would answer the call
  /// with an `INVALID_FUNCTION_CALL` error, which includes a catalog this
  /// processor does not hold or whose protocol version is not the message's.
  void _checkFunctionCall(
    CallRendererFunctionOp operation,
    bool isUserActivated, {
    required SurfaceModel<T>? surface,
  }) {
    final subject = "Function call '${operation.functionCallId}'";
    // The message's parser has checked the types of `@call`, `catalogId`
    // and `args`.
    final call = FunctionCall.fromJson(operation.callFunction);
    final String name = call.call;
    final String catalogId =
        call.catalogId ??
        (throw A2uiValidationError(
          '$subject names no catalogId, which a callRendererFunction '
          'requires.',
        ));
    Catalog<T, FunctionImplementation> held(String id, String subject) {
      final Catalog<T, FunctionImplementation> catalog = catalogs.firstWhere(
        (Catalog<T, FunctionImplementation> c) => c.id == id,
        orElse: () => throw A2uiValidationError(
          "$subject names catalog '$id', which this processor does not "
          'hold. Held: ${catalogs.map((c) => c.id).join(', ')}.',
        ),
      );
      final String version = operation.version.jsonValue;
      if (!isCatalogVersionCompatible(
        catalog.protocolVersion?.jsonValue,
        version,
      )) {
        throw A2uiValidationError(
          "$subject names catalog '$id', whose protocol version is not the "
          "message's '$version'.",
        );
      }
      return catalog;
    }

    final Catalog<T, FunctionImplementation> catalog = held(catalogId, subject);
    final FunctionImplementation function =
        catalog.functions[name] ??
        (throw A2uiValidationError(
          "$subject names '$name', which catalog '$catalogId' does not "
          'declare.',
        ));
    if (function.allowedCallers == AllowedCallers.rendererOnly) {
      throw A2uiValidationError(
        "$subject names '$name', which only the renderer may call "
        '(allowedCallers is rendererOnly).',
      );
    }
    if (function.requiresUserActivation && !isUserActivated) {
      throw A2uiValidationError(
        "$subject names '$name', which requires a user activation.",
      );
    }
    final Map<String, Object?> args = call.args;
    final String? surfaceId = operation.surfaceId;
    // Where a nested call that names no catalogId runs: see the comment.
    final bool homeIsDefault =
        surfaceId == null || identical(surface?.defaultCatalog, catalog);
    validatorFor(catalog, version: operation.version)
      ..validateFunctionCallFields(operation.callFunction)
      ..validateFunction(name, args, catalogIsDefault: homeIsDefault);
    final where = "in function call '${operation.functionCallId}'";
    _validateNestedFunctionCalls(
      args,
      home: catalog,
      homeIsDefault: homeIsDefault,
      resolve: (String? id, String subject) {
        if (id != null) return held(id, subject);
        if (surfaceId == null) return catalog;
        if (surface == null) return null;
        return surface.defaultCatalog ??
            (throw A2uiValidationError(
              "$subject names no catalogId, and surface '$surfaceId' has no "
              'default catalog.',
            ));
      },
      anyCatalogs: [
        for (final Catalog<T, FunctionImplementation> candidate in catalogs)
          if (isCatalogVersionCompatible(
            candidate.protocolVersion?.jsonValue,
            operation.version.jsonValue,
          ))
            candidate,
      ],
      version: operation.version,
      where: where,
      checkFields: true,
      callerIsAgent: true,
      disallowUserActivation: !isUserActivated,
      resolvedAtRoot: true,
    );
  }

  /// Hands a `callRendererFunction` to [rpc], targeting the surface named by
  /// [CallRendererFunctionOp.surfaceId] when present, or no surface at all
  /// (running against an isolated empty root data model) when omitted.
  Future<void> _callRendererFunction(
    CallRendererFunctionOp operation,
    bool isUserActivated,
  ) {
    final SurfaceModel<T>? target = operation.surfaceId != null
        ? model.getSurface(operation.surfaceId!)
        : null;
    return rpc.handleCallRendererFunction(
      CallRendererFunctionMessage(
        version: operation.version.jsonValue,
        surfaceId: operation.surfaceId,
        functionCallId: operation.functionCallId,
        callFunction: operation.callFunction,
      ),
      surface: target,
      context: ExecutionContext(isUserActivated: isUserActivated),
    );
  }

  /// The envelope fields of a pre-v1.0 component message, which a
  /// [ComponentModel] holds apart from its properties.
  static const Set<String> _preV1EnvelopeFields = {'id', 'component'};

  /// The normalized envelope fields of a v1.0 component message, which a
  /// [ComponentModel] holds apart from its properties.
  static const Set<String> _v1NormalizedEnvelopeFields = {
    'id',
    'component',
    '@catalogId',
    '@metadata',
  };

  /// Creates a surface: its data model first, as one root write, then its
  /// components.
  ///
  /// The inline components are checked before the surface is added, so a
  /// `createSurface` they fail creates nothing.
  void _createSurface(CreateSurfaceOp operation) {
    final Catalog<T, FunctionImplementation>? catalog = _surfaceCatalog(
      operation,
    );
    if (catalog != null) _checkCatalogVersion(catalog, operation);

    if (model.getSurface(operation.surfaceId) != null) {
      throw A2uiIntegrityError(
        'Surface ${operation.surfaceId} already exists.',
      );
    }

    // The theme arrives once, with the surface, so it is checked here rather
    // than on every later message. v1.0 has no theme.
    if (catalog != null &&
        !operation.version.isAtLeast(A2uiProtocolVersion.v1_0)) {
      validatorFor(catalog).validateTheme(operation.theme);
    }
    final (Map<String, dynamic> theme, String? blockedIconUrl) =
        _sanitizeThemeIconUrl(operation.theme ?? {}, catalog, operation);

    late final SurfaceModel<T> surface;
    surface = SurfaceModel<T>(
      operation.surfaceId,
      defaultCatalog: catalog,
      availableCatalogs: [
        for (final Catalog<T, FunctionImplementation> candidate in catalogs)
          if (isCatalogVersionCompatible(
            candidate.protocolVersion?.jsonValue,
            operation.version.jsonValue,
          ))
            candidate,
      ],
      theme: theme,
      sendDataModel: operation.sendDataModel,
      protocolVersion: operation.version.jsonValue,
      rootId: _config?.rootId ?? 'root',
      metadata: operation.metadata,
      maxAgentCallCacheEntries: maxAgentCallCacheEntries,
      urlSecurityPolicy: urlSecurityPolicy,
      // Only a v1.0 surface routes calls to the agent, and only when this
      // processor can send it messages. Once the surface is deleted, a call
      // that was waiting on a local argument is cancelled instead of sent.
      callAgentFunction:
          _outboundListener != null &&
              operation.version.isAtLeast(A2uiProtocolVersion.v1_0)
          ? (call) {
              if (!identical(model.getSurface(operation.surfaceId), surface)) {
                return Future<Object?>.error(
                  A2uiRpcError(
                    "Surface '${operation.surfaceId}' was deleted before "
                    "agent function '${call.call}' could be sent.",
                    RpcErrorCode.cancelled,
                  ),
                );
              }
              return rpc.callAgentFunction(operation.surfaceId, call);
            }
          : null,
    );

    _CheckedBatch? batch;
    final List<Map<String, Object?>>? components = operation.components;
    if (components != null && components.isNotEmpty) {
      try {
        batch = _checkComponents(surface, components, operation.version);
      } catch (_) {
        surface.dispose();
        rethrow;
      }
    }

    model.addSurface(surface);
    if (blockedIconUrl != null) {
      // Reports the blocked URL on the new surface's warning stream, without
      // asking the policy a second time.
      reportBlockedUrl(
        surface,
        blockedIconUrl,
        UrlContext.media,
        UrlCheckInfo(catalogId: catalog?.id, propertyName: 'theme.iconUrl'),
      );
    }
    try {
      if (operation.dataModel case final Map<String, Object?> dataModel) {
        for (final MapEntry<String, Object?> entry in dataModel.entries) {
          if (entry.key.isEmpty) {
            final currentRoot = Map<String, Object?>.from(
              (surface.dataModel.get('/') as Map?)?.cast<String, Object?>() ??
                  const {},
            );
            if (entry.value == null) {
              currentRoot.remove('');
            } else {
              currentRoot[''] = entry.value;
            }
            surface.dataModel.set('/', currentRoot);
          } else {
            final String escapedKey = entry.key
                .replaceAll('~', '~0')
                .replaceAll('/', '~1');
            surface.dataModel.set('/$escapedKey', entry.value);
          }
        }
      }
      if (batch != null) _applyComponents(surface, batch);
    } catch (_) {
      // Do not leave a half-initialized surface registered.
      model.deleteSurface(operation.surfaceId);
      rethrow;
    }
  }

  /// Passes a catalog theme's `iconUrl` (when marked with `x-a2ui-url-context`
  /// in the catalog's theme schema) through [urlSecurityPolicy]. A blocked URL
  /// is removed from the theme and returned for reporting, and a rewritten one
  /// (for example, through a media proxy) replaces the original.
  (Map<String, dynamic>, String?) _sanitizeThemeIconUrl(
    Map<String, dynamic> theme,
    Catalog<T, FunctionImplementation>? catalog,
    CreateSurfaceOp operation,
  ) {
    final Object? iconUrl = theme['iconUrl'];
    final Object? themeProps = catalog?.themeSchema?.value['properties'];
    final UrlContext? iconUrlContext = themeProps is Map
        ? urlAnnotationOf(themeProps['iconUrl']).context
        : null;
    if (catalog == null || iconUrlContext == null || iconUrl is! String) {
      return (theme, null);
    }
    final String? allowed = applyUrlSecurityPolicy(
      urlSecurityPolicy,
      iconUrl,
      iconUrlContext,
      info: UrlCheckInfo(
        surfaceId: operation.surfaceId,
        catalogId: catalog.id,
        propertyName: 'theme.iconUrl',
      ),
    );
    if (allowed == iconUrl) return (theme, null);
    if (allowed == null) {
      return (Map<String, dynamic>.of(theme)..remove('iconUrl'), iconUrl);
    }
    return (<String, dynamic>{...theme, 'iconUrl': allowed}, null);
  }

  /// The default catalog of the surface [operation] creates, or null when a
  /// v1.0 message names none.
  ///
  /// From v1.0 `catalogId` is optional on `createSurface`: a surface without
  /// one has no default catalog, so each item on it must name its own, and
  /// one that does not is rejected by [SurfaceModel.resolveCatalog]. There is
  /// no fallback to the catalogs this processor supports, even when it
  /// supports exactly one.
  ///
  /// Throws [A2uiValidationError] for a message before v1.0 that names no
  /// catalog, as those versions require one.
  Catalog<T, FunctionImplementation>? _surfaceCatalog(
    CreateSurfaceOp operation,
  ) {
    if (operation.catalogId case final String catalogId) {
      return catalogFor(catalogId);
    }
    if (!operation.version.isAtLeast(A2uiProtocolVersion.v1_0)) {
      throw A2uiValidationError(
        "Message 'createSurface' for surface '${operation.surfaceId}' names "
        'no catalogId.',
      );
    }
    return null;
  }

  /// Throws [A2uiCatalogError] unless [catalog] declares a protocol version
  /// compatible with the message creating a surface on it.
  ///
  /// A catalog that declares no version is pre-v1.0 (see
  /// [isCatalogVersionCompatible]): it serves a message below 1.0 and is
  /// rejected for one from 1.0 on.
  void _checkCatalogVersion(
    Catalog<T, FunctionImplementation> catalog,
    CreateSurfaceOp operation,
  ) {
    final String messageVersion = operation.version.jsonValue;
    final String? catalogVersion = catalog.protocolVersion?.jsonValue;
    if (isCatalogVersionCompatible(catalogVersion, messageVersion)) return;
    final declared = catalogVersion == null
        ? 'declares no protocolVersion, so it is pre-v1.0,'
        : "targets protocol version '$catalogVersion',";
    throw A2uiCatalogError(
      "Catalog '${catalog.id}' $declared which is incompatible with the "
      "'$messageVersion' message creating surface '${operation.surfaceId}'.",
      catalogId: catalog.id,
    );
  }

  /// Which properties hold child references, across the catalogs a surface's
  /// components draw on.
  ///
  /// A surface's graph spans every component on it, and from v1.0 those may
  /// come from several catalogs, so the reference fields are merged over all of
  /// them. The surface's own default wins a name two catalogs both declare.
  /// Each catalog's fields come from its [Catalog.refMap], the map the node
  /// resolver mounts children from.
  Map<String, ComponentRefFields> _refFieldsFor(
    SurfaceModel<T> surface,
    Iterable<String?> componentCatalogIds,
  ) {
    final ids = <String>{
      if (surface.defaultCatalog case final catalog?) catalog.id,
      for (final String? id in componentCatalogIds) ?id,
    };
    final Iterable<Catalog<T, FunctionImplementation>> involved = ids.map(
      surface.resolveCatalog,
    );

    final merged = <String, ComponentRefFields>{};
    for (final catalog in involved) {
      _refFields
          .putIfAbsent(catalog.id, () => extractComponentRefFields(catalog))
          .forEach(
            (String type, ComponentRefFields fields) =>
                merged.putIfAbsent(type, () => fields),
          );
    }
    return merged;
  }

  /// The composition constraints of the catalogs [components] draw on,
  /// merged the way [_refFieldsFor] merges reference fields.
  Map<String, CompositionRule> _compositionRulesFor(
    SurfaceModel<T> surface,
    Iterable<Map<String, Object?>> components,
  ) {
    final ids = <String>{
      if (surface.defaultCatalog case final catalog?) catalog.id,
      for (final Map<String, Object?> component in components)
        if (component['@catalogId'] case final String id) id,
    };
    final Iterable<Catalog<T, FunctionImplementation>> involved = ids.map(
      surface.resolveCatalog,
    );

    final merged = <String, CompositionRule>{};
    for (final catalog in involved) {
      _rulesOf(catalog).forEach(
        (String type, CompositionRule rule) =>
            merged.putIfAbsent(type, () => rule),
      );
    }
    return merged;
  }

  Map<String, CompositionRule> _rulesOf(
    Catalog<T, FunctionImplementation> catalog,
  ) => _compositionRules.putIfAbsent(
    catalog.id,
    () => extractCompositionRules(catalog),
  );

  SurfaceModel<T> _surfaceFor(String surfaceId) {
    final SurfaceModel<T>? surface = model.getSurface(surfaceId);
    if (surface == null) {
      throw A2uiIntegrityError(
        'Surface not found for message: $surfaceId',
        surfaceId: surfaceId,
      );
    }
    return surface;
  }

  void _updateComponents(UpdateComponentsOp operation) {
    final SurfaceModel<T> surface = _surfaceFor(operation.surfaceId);
    _applyComponents(
      surface,
      _checkComponents(surface, operation.components, operation.version),
    );
  }

  /// Checks a batch of [components] for [surface], changing nothing.
  ///
  /// Every component in the batch is resolved to a full entry and to the
  /// catalog it belongs to, and checked, before any of them is applied, so a
  /// batch that is rejected leaves the surface exactly as it was.
  /// [_applyComponents] resolves each entry's catalog again when it builds
  /// the models; the batch has already shown that it resolves. Then the
  /// surface this batch would leave behind is checked as one
  /// graph: duplicate ids, then under a [validationConfig] the root,
  /// references that resolve, cycles, depth and reachability, as its flags
  /// require. Each component's references are read through the catalog it
  /// resolved to.
  _CheckedBatch _checkComponents(
    SurfaceModel<T> surface,
    List<Map<String, Object?>> components,
    A2uiProtocolVersion version,
  ) {
    final SurfaceComponentsModel model = surface.componentsModel;
    final List<Map<String, Object?>> resolved = [
      for (var i = 0; i < components.length; i++)
        _resolveComponentAt(components[i], i, surface, version),
    ];

    final List<String?> catalogIds = [
      ...model.catalogIds,
      for (final Map<String, Object?> c in resolved) c['@catalogId'] as String?,
    ];
    final Map<String, ComponentRefFields> refFields = _refFieldsFor(
      surface,
      catalogIds,
    );
    final ValidationConfig? config = _config;
    ComponentGraphBound? bound;
    if (config == null) {
      checkDuplicateComponentIds(resolved);
    } else {
      bound = model.checkComponentsUpdate(
        resolved,
        config,
        refFields,
        defaultRootId: surface.rootId,
      );
    }
    // Composition constraints (`allowedParents` / `allowedChildren`) over the
    // surface this batch would leave behind. An edge whose child has not
    // arrived yet is skipped, so this holds without a config too. None of the
    // catalogs the surface draws on may declare any, which is the common case
    // and leaves nothing to check.
    final Catalog<T, FunctionImplementation>? defaultCatalog =
        surface.defaultCatalog;
    final Set<String> ruled =
        {
              if (defaultCatalog != null) defaultCatalog.id,
              for (final String? id in catalogIds) ?id,
            }
            .where(
              (String id) => _rulesOf(surface.resolveCatalog(id)).isNotEmpty,
            )
            .toSet();
    if (ruled.isEmpty) {
      return (resolved: resolved, refFields: refFields, version: version);
    }
    // When the graph check started from what the check before found, the
    // surface passed the check of the batch before, so only the edges this
    // batch changes are checked. That needs constraints the surface passed:
    // while only the default catalog declares any, they are its own, and
    // every check before took its constraints first. A batch that fails is
    // checked again below, for the error the whole surface raises.
    if (bound != null &&
        defaultCatalog != null &&
        ruled.length == 1 &&
        ruled.single == defaultCatalog.id) {
      final types = <String, String>{
        for (final Map<String, Object?> c in resolved)
          if ((c['id'], c['component']) case (
            final String id,
            final String type,
          ))
            id: type,
      };
      if (compositionHoldsAfter(
        resolved,
        refFields,
        _rulesOf(defaultCatalog),
        typeOf: (String id) => types[id] ?? model.get(id)?.type,
        parentsOf: bound.parentsOf,
        rootId: surface.rootId,
      )) {
        return (resolved: resolved, refFields: refFields, version: version);
      }
    }
    final List<Map<String, Object?>> existing = [
      for (final ComponentModel c in model.all)
        if (!resolved.any((Map<String, Object?> r) => r['id'] == c.id))
          {...c.toJson(), if (c.catalog != null) '@catalogId': c.catalog},
    ];
    checkCompositionConstraints(
      resolved,
      refFields,
      _compositionRulesFor(surface, [...resolved, ...existing]),
      existing: existing,
      rootId: surface.rootId,
      surfaceId: surface.id,
    );

    return (resolved: resolved, refFields: refFields, version: version);
  }

  /// Applies a [batch] that [_checkComponents] accepted.
  void _applyComponents(SurfaceModel<T> surface, _CheckedBatch batch) {
    _runBatch(() => _applyComponentModels(surface, batch));
    surface.componentsModel.componentsUpdateApplied(batch.resolved);
  }

  static void _runBatch(void Function() fn) => batch(fn);

  void _applyComponentModels(
    SurfaceModel<T> surface,
    _CheckedBatch checkedBatch,
  ) {
    final SurfaceComponentsModel model = surface.componentsModel;
    model.refFields = checkedBatch.refFields;
    final bool atLeastV1 = checkedBatch.version.isAtLeast(
      A2uiProtocolVersion.v1_0,
    );
    final Set<String> envelopeFields = atLeastV1
        ? _v1NormalizedEnvelopeFields
        : _preV1EnvelopeFields;
    for (final Map<String, Object?> entry in checkedBatch.resolved) {
      final id = entry['id']! as String;
      final type = entry['component']! as String;
      final String? catalogId = atLeastV1
          ? entry['@catalogId'] as String?
          : null;
      final Map<String, Object?>? metadata = atLeastV1
          ? switch (entry['@metadata']) {
              final Map<Object?, Object?> map => Map<String, Object?>.from(map),
              _ => null,
            }
          : null;
      final props = <String, dynamic>{
        for (final MapEntry<String, Object?> e in entry.entries)
          if (!envelopeFields.contains(e.key)) e.key: e.value,
      };

      final Catalog<T, FunctionImplementation> catalog = surface.resolveCatalog(
        catalogId,
        subject: "Component '$id'",
      );
      final ComponentModel? existing = model.get(id);
      if (existing != null &&
          existing.type == type &&
          identical(surface.resolveCatalog(existing.catalog), catalog)) {
        batch(() {
          existing.applyUpdate(props, metadata);
        });
        continue;
      }
      // A new component, or one whose type or catalog changed, which is
      // recreated rather than updated in place.
      if (existing != null) model.removeComponent(id);
      model.addComponent(
        ComponentModel(id, type, props, catalog: catalogId, metadata: metadata),
      );
    }
  }

  /// Resolves one component entry to the full component it describes and the
  /// catalog it belongs to, and checks it against that catalog under protocol
  /// [version].
  ///
  /// Before v1.0 an entry that omits `component` updates a component the
  /// surface already holds: it keeps that component's type, and its
  /// `catalogId` when it omits that too. Its properties
  /// replace the existing ones, so the entry is checked against the type's
  /// schema as it stands. From v1.0 every entry must name its type.
  ///
  /// An entry that names `component` replaces the component whole: one that
  /// omits `catalogId` belongs to the surface's default catalog, so a
  /// component that named a catalog of its own is recreated, as for a change
  /// of type. The catalog is the one the entry's `catalogId` names, else the
  /// surface default (see [SurfaceModel.resolveCatalog]); there is no
  /// fallback to a catalog the surface did not name.
  ///
  /// From v1.0 each function call nested in the entry resolves its own
  /// catalog, which need not be the component's; see
  /// [_validateNestedFunctionCalls].
  Map<String, Object?> _resolveComponentAt(
    Map<String, Object?> raw,
    int index,
    SurfaceModel<T> surface,
    A2uiProtocolVersion version,
  ) {
    try {
      return _resolveComponent(raw, surface, version);
    } on A2uiValidationError catch (error) {
      throw _rebaseComponentError(error, index, surface.id);
    } on A2uiError catch (error) {
      throw error.withContext(surfaceId: surface.id);
    }
  }

  static A2uiValidationError _rebaseComponentError(
    A2uiValidationError error,
    int index,
    String surfaceId,
  ) {
    final String relPath = _componentRelativePath(error);
    final rebasedPath = '/components/$index$relPath';
    final List<A2uiErrorDetail> details = error.errors.isNotEmpty
        ? [
            for (final A2uiErrorDetail d in error.errors)
              d.withSurfaceId(surfaceId),
          ]
        : [
            A2uiErrorDetail(
              path: relPath.isEmpty ? '/components/$index' : relPath,
              code: 'invalid_value',
              message: error.message,
              surfaceId: surfaceId,
            ),
          ];
    return error.withContext(
      surfaceId: surfaceId,
      path: rebasedPath,
      errors: details,
    );
  }

  static String _componentRelativePath(A2uiValidationError error) {
    final Set<String> detailPaths = {
      for (final A2uiErrorDetail d in error.errors)
        if (d.path != '/' && d.path.startsWith('/')) d.path,
    };
    if (detailPaths.length == 1) return detailPaths.single;
    final String? errPath = error.path;
    if (errPath != null && errPath != '/' && errPath.startsWith('/')) {
      return errPath;
    }
    return '';
  }

  Map<String, Object?> _resolveComponent(
    Map<String, Object?> entry,
    SurfaceModel<T> surface,
    A2uiProtocolVersion version,
  ) {
    final Object? id = entry['id'];
    if (id is! String) {
      throw A2uiValidationError("Component missing an 'id'.", path: '/id');
    }
    final Object? rawType = entry['component'];
    final bool atLeastV1 = version.isAtLeast(A2uiProtocolVersion.v1_0);
    if (rawType != null && rawType is! String) {
      throw A2uiValidationError(
        "Component '$id' has a 'component' type that is not a string.",
        path: '/component',
      );
    }

    final ComponentModel? existing = surface.componentsModel.get(id);
    final partial = rawType == null;
    final String? type = rawType as String? ?? existing?.type;
    if (type == null) {
      throw A2uiValidationError(
        "Cannot create component $id without a 'component' type.",
        path: '/component',
      );
    }
    // From v1.0 an update replaces the component whole, and the spec
    // requires `component` on every component object, so an update cannot
    // omit it and inherit the previous type.
    if (atLeastV1 && partial) {
      throw A2uiValidationError(
        "Component $id names no 'component' type. From v1.0 every "
        'component in updateComponents must name its type.',
        path: '/component',
      );
    }
    if (!atLeastV1) {
      final full = <String, Object?>{...entry, 'component': type};
      final Catalog<T, FunctionImplementation> catalog = surface.resolveCatalog(
        null,
        subject: "Component '$id'",
      );
      validatorFor(catalog, version: version).validateComponent(full);
      return full;
    }
    return _resolveV1Component(entry, id, type, surface, version);
  }

  Map<String, Object?> _resolveV1Component(
    Map<String, Object?> entry,
    String id,
    String type,
    SurfaceModel<T> surface,
    A2uiProtocolVersion version,
  ) {
    final String? envCatalogId = _extractV1CatalogId(entry, id, type, surface);
    final Catalog<T, FunctionImplementation> catalog = surface.resolveCatalog(
      envCatalogId,
      subject: "Component '$id'",
    );
    Set<String> customProps = catalog.customComponentProperties(type);
    if (envCatalogId != null &&
        !entry.containsKey('@catalogId') &&
        customProps.contains('catalogId')) {
      // The bare `catalogId` routed the component (its schema in the default
      // catalog declares none), so it is the mixin even if the target
      // catalog declares a `catalogId` property of its own.
      customProps = {...customProps}..remove('catalogId');
    }
    final bool isCheckable = catalog.isComponentCheckable(type);

    final (String? metaKey, Object? rawMetadata) = _extractV1Metadata(
      entry,
      customProps,
      id,
    );
    if (rawMetadata != null) {
      if (rawMetadata is! Map || rawMetadata.keys.any((k) => k is! String)) {
        // Checked here because a lazy `cast` would let a non-string key escape
        // later as a `TypeError` rather than a payload error.
        throw A2uiValidationError(
          "Component '$id' has '$metaKey' that is not an object with string "
          'keys.',
          path: '/$metaKey',
        );
      }
      validateMetadata(rawMetadata);
    }

    validatorFor(catalog, version: version).validateComponent(
      _componentForValidator(entry, catalog, surface, customProps),
    );

    final excludedFromNestedWalk = <String>{
      'id',
      'component',
      '@catalogId',
      '@metadata',
      if (!customProps.contains('catalogId')) 'catalogId',
      if (!customProps.contains('metadata')) 'metadata',
    };
    _validateNestedFunctionCalls(
      <String, Object?>{
        for (final MapEntry<String, Object?> e in entry.entries)
          if (!excludedFromNestedWalk.contains(e.key)) e.key: e.value,
      },
      home: catalog,
      homeIsDefault: identical(catalog, surface.defaultCatalog),
      resolve: (String? catalogId, String subject) =>
          surface.resolveCatalog(catalogId, subject: subject),
      version: version,
      where: "in component '$id'",
      componentId: id,
    );
    return _normalizeV1Component(
      entry,
      type: type,
      customProps: customProps,
      isCheckable: isCheckable,
      envCatalogId: envCatalogId,
      envMetadata: rawMetadata,
    );
  }

  String? _extractV1CatalogId(
    Map<String, Object?> entry,
    String id,
    String type,
    SurfaceModel<T> surface,
  ) {
    if (entry.containsKey('@catalogId')) {
      final Object? raw = entry['@catalogId'];
      if (raw is! String || raw.isEmpty) {
        throw A2uiValidationError(
          "Component '$id' has an invalid '@catalogId'.",
          path: '/@catalogId',
        );
      }
      return raw;
    }
    final bool customCatalogId =
        surface.defaultCatalog
            ?.customComponentProperties(type)
            .contains('catalogId') ??
        false;
    if (!customCatalogId && entry.containsKey('catalogId')) {
      // A legacy bare `catalogId` that is present names a catalog, so null
      // is rejected like any other non-string rather than read as absent.
      final Object? raw = entry['catalogId'];
      if (raw is! String) {
        throw A2uiValidationError(
          "Component '$id' has a non-string 'catalogId'.",
          path: '/catalogId',
        );
      }
      return raw;
    }
    return null;
  }

  static (String?, Object?) _extractV1Metadata(
    Map<String, Object?> entry,
    Set<String> customProps,
    String id,
  ) {
    final bool hasCustomMeta = customProps.contains('metadata');
    if (!hasCustomMeta &&
        entry.containsKey('@metadata') &&
        entry.containsKey('metadata')) {
      throw A2uiValidationError(
        "Component '$id' cannot specify both '@metadata' and legacy "
        "'metadata'.",
        path: '/@metadata',
      );
    }
    if (entry.containsKey('@metadata')) {
      return ('@metadata', entry['@metadata']);
    }
    if (!hasCustomMeta && entry.containsKey('metadata')) {
      return ('metadata', entry['metadata']);
    }
    return (null, null);
  }

  /// [entry] with its v1.0 envelope mixins moved to their `@`-prefixed keys.
  ///
  /// `@catalogId` and `@metadata` are set from [envCatalogId] and
  /// [envMetadata]. `@accessibility` and `@checks` are read from their `@`
  /// keys, or else from a legacy bare `accessibility` or `checks` that
  /// [customProps] does not list (a bare `checks` only when [isCheckable]).
  /// Every bare mixin key that is not one of the component's own properties is
  /// dropped, so the result holds only `@` mixins and component properties.
  ///
  /// TODO(#4082): remove the legacy bare v1.0 mixin fallback. It only exists
  /// while v1.0 schemas, catalogs, and agent emitters move to the `@` names.
  static Map<String, Object?> _normalizeV1Component(
    Map<String, Object?> entry, {
    required String type,
    required Set<String> customProps,
    required bool isCheckable,
    required String? envCatalogId,
    required Object? envMetadata,
  }) {
    final Object? envAccessibility = entry.containsKey('@accessibility')
        ? entry['@accessibility']
        : (!customProps.contains('accessibility')
              ? entry['accessibility']
              : null);
    final Object? envChecks = entry.containsKey('@checks')
        ? entry['@checks']
        : (!customProps.contains('checks') && isCheckable
              ? entry['checks']
              : null);
    final strippedKeys = <String>{
      '@catalogId',
      '@metadata',
      '@accessibility',
      '@checks',
      if (!customProps.contains('catalogId')) 'catalogId',
      if (!customProps.contains('metadata')) 'metadata',
      if (!customProps.contains('accessibility')) 'accessibility',
      if (!customProps.contains('checks') && isCheckable) 'checks',
    };
    return <String, Object?>{
      for (final MapEntry<String, Object?> e in entry.entries)
        if (!strippedKeys.contains(e.key)) e.key: e.value,
      'component': type,
      '@catalogId': ?envCatalogId,
      '@metadata': ?envMetadata,
      '@accessibility': ?envAccessibility,
      '@checks': ?envChecks,
    };
  }

  /// [component] as the validator of [catalog], the catalog it resolved to,
  /// is given it, which tells the validator whether the component is in the
  /// surface default catalog.
  ///
  /// From v1.0 a function call that names no `catalogId` runs in the surface
  /// default, and the validator takes a component that names no `catalogId`
  /// to be in that catalog. What decides it is the catalog the component
  /// resolved to, not whether the payload wrote a `catalogId`: one that
  /// explicitly names the surface default is in it, so its catalogless calls
  /// are checked by the validator. So `@catalogId` is set to [catalog]'s id
  /// when [catalog] is not the surface default, and left out when it is.
  Map<String, Object?> _componentForValidator(
    Map<String, Object?> component,
    Catalog<T, FunctionImplementation> catalog,
    SurfaceModel<T> surface,
    Set<String> customProps,
  ) {
    final bool hasCatalogConflict =
        !customProps.contains('catalogId') &&
        component.containsKey('@catalogId') &&
        component.containsKey('catalogId');
    final bool keepBareCatalogId =
        customProps.contains('catalogId') || hasCatalogConflict;
    return <String, Object?>{
      for (final MapEntry<String, Object?> entry in component.entries)
        if (entry.key != '@catalogId' &&
            (entry.key != 'catalogId' || keepBareCatalogId))
          entry.key: entry.value,
      if (hasCatalogConflict)
        '@catalogId': component['@catalogId']
      else if (!identical(catalog, surface.defaultCatalog))
        '@catalogId': catalog.id,
    };
  }

  /// The reserved system function that every v1.0 surface provides, whatever
  /// its catalogs. Names in the `@` namespace belong to no catalog.
  static const String _indexFunction = '@index';

  /// Checks every v1.0 function call nested in [node] against the catalog
  /// the call resolves to.
  ///
  /// [node] holds the values of a component's properties, or the arguments
  /// of a call written on its own, which run in [home]. A nested call runs in
  /// the catalog [resolve] returns for the `catalogId` it names, or for null
  /// when it names none: for a component, its surface's default catalog,
  /// which [homeIsDefault] says whether [home] is. See
  /// [SurfaceModel.resolveCatalog]. When [resolve] returns null for a call
  /// that names no catalog, where it runs is unknown, and the call passes if
  /// it passes in one of [anyCatalogs] that declares its function. Every
  /// call's catalog is resolved. The arguments of a call that runs in [home]
  /// (see `nestedCallRunsInCatalog`) were checked by the validator of
  /// [home], so only the other calls' arguments are checked here. With
  /// [checkFields], each call may also hold only the fields `FunctionCall`
  /// allows.
  ///
  /// [where] places each call in an error message, such as "in component
  /// 'x'", and [componentId] names the component that holds the calls.
  ///
  /// Every nested call in a component is made by the renderer, so none may
  /// call a function the resolved catalog declares [AllowedCallers.agentOnly].
  /// With [callerIsAgent], for the arguments of an agent's
  /// `callRendererFunction`, every nested call runs under the agent's caller
  /// boundary, so none may call a function the resolved catalog declares
  /// [AllowedCallers.rendererOnly]; with [disallowUserActivation], when the
  /// agent's call comes with no user activation, none may call a function that
  /// requires one either.
  ///
  /// With [resolvedAtRoot], for the arguments of an agent's call, which the
  /// renderer resolves at the root of the data model, outside any list
  /// template, no call may be to `@index`, and each data binding must be an
  /// object holding only a string `@path` (`DataBinding` in
  /// `common_types.json`).
  ///
  /// Throws what [resolve] throws for a catalog a call cannot resolve to,
  /// and [A2uiValidationError] when the resolved catalog declares no such
  /// function, the caller may not make the call, a call does not match
  /// its schema, or, with [resolvedAtRoot], a call is to `@index` or a data
  /// binding is malformed.
  void _validateNestedFunctionCalls(
    Object? node, {
    required Catalog<T, FunctionImplementation> home,
    required bool homeIsDefault,
    required Catalog<T, FunctionImplementation>? Function(
      String? catalogId,
      String subject,
    )
    resolve,
    List<Catalog<T, FunctionImplementation>> anyCatalogs = const [],
    required A2uiProtocolVersion version,
    required String where,
    Object? componentId,
    bool checkFields = false,
    bool callerIsAgent = false,
    bool disallowUserActivation = false,
    bool resolvedAtRoot = false,
    String path = '',
  }) {
    void visit(Object? child, String childPath) => _validateNestedFunctionCalls(
      child,
      home: home,
      homeIsDefault: homeIsDefault,
      resolve: resolve,
      anyCatalogs: anyCatalogs,
      version: version,
      where: where,
      componentId: componentId,
      checkFields: checkFields,
      callerIsAgent: callerIsAgent,
      disallowUserActivation: disallowUserActivation,
      resolvedAtRoot: resolvedAtRoot,
      path: childPath,
    );

    if (node is List) {
      for (var i = 0; i < node.length; i++) {
        visit(node[i], '$path/$i');
      }
      return;
    }
    if (node is! Map) return;
    if (resolvedAtRoot && path.isNotEmpty && node.containsKey('@path')) {
      _checkDataBinding(node, '$where at $path', path: path);
    }
    final Object? name = path.isEmpty ? null : node['@call'];
    if (name is String) {
      _checkNestedCallNode(
        node,
        name,
        path: path,
        home: home,
        homeIsDefault: homeIsDefault,
        resolve: resolve,
        anyCatalogs: anyCatalogs,
        version: version,
        where: where,
        componentId: componentId,
        checkFields: checkFields,
        callerIsAgent: callerIsAgent,
        disallowUserActivation: disallowUserActivation,
        resolvedAtRoot: resolvedAtRoot,
      );
    }
    for (final MapEntry<Object?, Object?> entry in node.entries) {
      visit(
        entry.value,
        entry.key is String
            ? '$path/${_escapePointer(entry.key as String)}'
            : path,
      );
    }
  }

  String? _nestedCallRefusal(
    FunctionImplementation? function,
    String name, {
    required bool callerIsAgent,
    required bool disallowUserActivation,
  }) => switch (function) {
    FunctionImplementation(allowedCallers: AllowedCallers.rendererOnly)
        when callerIsAgent =>
      agentMayNotCall(name),
    FunctionImplementation(allowedCallers: AllowedCallers.agentOnly)
        when !callerIsAgent =>
      rendererMayNotCall(name),
    FunctionImplementation(requiresUserActivation: true)
        when disallowUserActivation =>
      "Function '$name' requires a user activation, and a call from the "
          'agent has none.',
    _ => null,
  };

  void _checkNestedCallNode(
    Map<Object?, Object?> node,
    String name, {
    required String path,
    required Catalog<T, FunctionImplementation> home,
    required bool homeIsDefault,
    required Catalog<T, FunctionImplementation>? Function(
      String? catalogId,
      String subject,
    )
    resolve,
    required List<Catalog<T, FunctionImplementation>> anyCatalogs,
    required A2uiProtocolVersion version,
    required String where,
    Object? componentId,
    required bool checkFields,
    required bool callerIsAgent,
    required bool disallowUserActivation,
    required bool resolvedAtRoot,
  }) {
    final subject = "Function call '$name' $where";
    // `FunctionCall` allows neither field to be null: a renderer reading
    // the call rejects an explicit null, so it is not taken as omitted.
    final Object? catalogId = node['catalogId'];
    if (node.containsKey('catalogId') && catalogId is! String) {
      throw A2uiValidationError(
        catalogId == null
            ? "$subject has a null 'catalogId', and 'catalogId' must be a "
                  'string.'
            : "$subject has a non-string 'catalogId'.",
        path: '$path/catalogId',
      );
    }
    final Map<String, Object?> args = switch (node['args']) {
      null when !node.containsKey('args') => const <String, Object?>{},
      final Map<Object?, Object?> map => map.cast<String, Object?>(),
      null => throw A2uiValidationError(
        "$subject has null 'args', and 'args' must be an object.",
        path: '$path/args',
      ),
      _ => throw A2uiValidationError(
        "$subject has non-object 'args'.",
        path: '$path/args',
      ),
    };
    if (name == _indexFunction && resolvedAtRoot) {
      throw A2uiValidationError(
        "$subject calls '$_indexFunction', which has no list item here: the "
        'arguments of a callRendererFunction are resolved at the root, '
        'outside any list template.',
        path: path,
      );
    }
    if (name.startsWith('@')) {
      _validateSystemFunction(name, args, node, subject, path: path);
      if (checkFields) {
        validatorFor(home, version: version).validateFunctionCallFields(node);
      }
      return;
    }
    void checkIn(Catalog<T, FunctionImplementation> catalog) {
      final String? refusal = _nestedCallRefusal(
        catalog.functions[name],
        name,
        callerIsAgent: callerIsAgent,
        disallowUserActivation: disallowUserActivation,
      );
      if (refusal != null) {
        final who = callerIsAgent ? 'agent' : 'renderer';
        final msg = "$subject is a call the $who can't make: $refusal";
        throw A2uiValidationError(
          msg,
          path: path,
          errors: [
            A2uiErrorDetail(
              path: path,
              code: 'invalid_function_call',
              message: msg,
            ),
          ],
        );
      }
      final PayloadValidator<T, FunctionImplementation> validator =
          validatorFor(catalog, version: version);
      if (checkFields) validator.validateFunctionCallFields(node);
      if (!nestedCallRunsInCatalog(
        catalogId,
        home.id,
        catalogIsDefault: homeIsDefault,
      )) {
        validator.validateFunctionArgs(
          name,
          args,
          componentId: componentId,
          path: path,
        );
      }
    }

    final Catalog<T, FunctionImplementation>? catalog = resolve(
      catalogId as String?,
      subject,
    );
    if (catalog != null) {
      checkIn(catalog);
      return;
    }
    // The call names no catalog, and where it runs is unknown: it passes if
    // it passes in some catalog that declares its function.
    final declaring = <Catalog<T, FunctionImplementation>>[
      for (final Catalog<T, FunctionImplementation> candidate in anyCatalogs)
        if (candidate.functions.containsKey(name)) candidate,
    ];
    if (declaring.isEmpty) {
      final msg =
          "Unrecognized function '$name': $subject names no "
          'catalogId, and no catalog this processor holds declares it.';
      throw A2uiValidationError(
        msg,
        path: path,
        errors: [
          A2uiErrorDetail(
            path: path,
            code: 'unrecognized_function',
            message: msg,
          ),
        ],
      );
    }
    A2uiValidationError? firstError;
    for (final candidate in declaring) {
      try {
        checkIn(candidate);
        return;
      } on A2uiValidationError catch (error) {
        firstError ??= error;
      }
    }
    throw firstError!;
  }

  /// Checks [node], an object holding `@path`, as a `DataBinding` of
  /// `common_types.json`: its `@path` must be a string, absolute or
  /// relative, and it may hold no other field. [subject] places it in an
  /// error message.
  ///
  /// Throws [A2uiValidationError] for a malformed binding.
  static void _checkDataBinding(
    Map<Object?, Object?> node,
    String subject, {
    required String path,
  }) {
    if (node['@path'] is! String) {
      throw A2uiValidationError(
        "The data binding $subject has a non-string '@path'.",
        path: '$path/@path',
      );
    }
    for (final Object? key in node.keys) {
      if (key == '@path') continue;
      throw A2uiValidationError(
        "The data binding $subject has a field '$key', and a data binding "
        "holds only '@path'.",
        path: '$path/${key is String ? _escapePointer(key) : key}',
      );
    }
  }

  static String _escapePointer(String segment) =>
      segment.replaceAll('~', '~0').replaceAll('/', '~1');

  /// Checks a call to a reserved `@`-prefixed system function, which no
  /// catalog declares. v1.0 defines only `@index`, whose arguments are an
  /// optional `offset` (`IndexSystemFunction` in `common_types.json`).
  /// [subject] names the call in an error message.
  ///
  /// Throws [A2uiValidationError] for a system function v1.0 does not define,
  /// for one that names a `catalogId` (system functions belong to no
  /// catalog), or for arguments other than the optional `offset`.
  static void _validateSystemFunction(
    String name,
    Map<String, Object?> args,
    Map<Object?, Object?> node,
    String subject, {
    String? path,
  }) {
    if (name != _indexFunction) {
      throw A2uiValidationError(
        "$subject names an unknown system function. The '@' namespace is "
        "reserved; only '$_indexFunction' is defined.",
        path: path,
      );
    }
    if (node.containsKey('catalogId')) {
      throw A2uiValidationError(
        "$subject names a catalogId, but '$_indexFunction' is a system "
        'function and belongs to no catalog.',
        path: path == null ? null : '$path/catalogId',
      );
    }
    for (final String key in args.keys) {
      if (key != 'offset') {
        throw A2uiValidationError(
          "$subject has unknown argument '$key'; '$_indexFunction' takes "
          "only 'offset'.",
          path: path == null ? null : '$path/args/${_escapePointer(key)}',
        );
      }
    }
  }

  /// The capabilities object this processor's renderer advertises, with one
  /// entry per version in [CapabilitiesOptions.versions].
  ///
  /// Each entry lists the id of every catalog in [catalogs]. With
  /// [CapabilitiesOptions.includeInlineCatalogs] it also carries the catalogs
  /// themselves, shaped for that entry's version as
  /// [A2uiVersionCapabilities.toJson] describes: the v0.9 inline catalog
  /// ([Catalog.toV09InlineCatalog]) below v1.0, the catalog document
  /// ([Catalog.toJson]) from v1.0.
  ///
  /// Throws [A2uiValidationError] if [CapabilitiesOptions.versions] is empty.
  A2uiRendererCapabilities getRendererCapabilities(
    CapabilitiesOptions options,
  ) {
    if (options.versions.isEmpty) {
      throw A2uiValidationError(
        'At least one protocol version must be provided in '
        'CapabilitiesOptions to generate renderer capabilities.',
      );
    }
    final List<String> catalogIds = List.unmodifiable([
      for (final Catalog<T, FunctionImplementation> catalog in catalogs)
        catalog.id,
    ]);
    final List<CatalogApi> inlineCatalogs = options.includeInlineCatalogs
        ? List.unmodifiable(catalogs)
        : const [];
    return A2uiRendererCapabilities(
      versions: {
        for (final A2uiProtocolVersion version in options.versions)
          version: A2uiVersionCapabilities(
            supportedCatalogIds: catalogIds,
            inlineCatalogs: inlineCatalogs,
          ),
      },
    );
  }

  /// The data models of the surfaces created with `sendDataModel`, in the
  /// shape of the `a2uiClientDataModel` object the renderer sends with each
  /// message: `{'version': ..., 'surfaces': {<surfaceId>: <data model>}}`.
  ///
  /// With a [version], only surfaces whose protocol version is compatible
  /// with it (see [isCatalogVersionCompatible]) are included, along with
  /// surfaces that record no version. Without one, the version is the one
  /// the surfaces share, or v1.0 when none records a version.
  ///
  /// Returns null when no surface qualifies. Throws [A2uiValidationError] if
  /// [version] is omitted and the surfaces record different versions.
  Map<String, Object?>? getRendererDataModel({A2uiProtocolVersion? version}) {
    final List<SurfaceModel<T>> enabled = [
      for (final SurfaceModel<T> surface in model.allSurfaces)
        if (surface.sendDataModel) surface,
    ];
    if (enabled.isEmpty) return null;

    if (version != null) {
      final surfaces = <String, Object?>{
        for (final SurfaceModel<T> surface in enabled)
          if (surface.protocolVersion == null ||
              isCatalogVersionCompatible(
                surface.protocolVersion!,
                version.jsonValue,
              ))
            surface.id: surface.dataModel.get('/'),
      };
      if (surfaces.isEmpty) return null;
      return {'version': version.jsonValue, 'surfaces': surfaces};
    }

    final Set<String> versions = {
      for (final SurfaceModel<T> surface in enabled)
        if (surface.protocolVersion case final String declared)
          A2uiProtocolVersion.tryParse(declared)?.jsonValue ?? declared,
    };
    if (versions.length > 1) {
      throw A2uiValidationError(
        'Multiple protocol versions detected among active surfaces: '
        '${(versions.toList()..sort()).join(', ')}. Specify a target '
        'protocol version in getRendererDataModel(version).',
      );
    }
    return {
      'version': versions.isEmpty
          ? A2uiProtocolVersion.v1_0.jsonValue
          : versions.single,
      'surfaces': <String, Object?>{
        for (final SurfaceModel<T> surface in enabled)
          surface.id: surface.dataModel.get('/'),
      },
    };
  }
}

extension SchemaExtension on Schema {
  Map<String, dynamic> toJsonMap() => _deepCopy(value);

  static Map<String, dynamic> _deepCopy(Map<dynamic, dynamic> map) {
    return map.map((key, value) {
      if (value is Map) {
        return MapEntry(key as String, _deepCopy(value));
      }
      if (value is List) {
        return MapEntry(
          key as String,
          value.map((item) => item is Map ? _deepCopy(item) : item).toList(),
        );
      }
      return MapEntry(key as String, value);
    });
  }
}

/// A function an agent holds as its signature alone, for a processor from
/// [MessageProcessor.forAgent], which never runs it.
class _FunctionSignature extends FunctionImplementation {
  _FunctionSignature(FunctionApi api)
    : super(
        name: api.name,
        argumentSchema: api.argumentSchema,
        returnType: api.returnType,
        description: api.description,
        allowedCallers: api.declaredAllowedCallers,
        requiresUserActivation: api.declaredRequiresUserActivation,
        definition: api.definition,
      );

  @override
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]) => throw UnsupportedError(
    "Function '$name' is a signature only and cannot be invoked.",
  );
}
