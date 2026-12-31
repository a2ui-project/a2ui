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

import 'dart:collection';

import 'package:a2ui_core/a2ui_core.dart';

import 'catalogs.dart';

/// The `version` values that messages for each protocol version's catalogs
/// state. As in the core's catalog compatibility, v0.9 and v0.9.1 catalogs
/// are interchangeable, so both accept either version.
const Map<A2uiProtocolVersion, Set<String>> _messageVersions = {
  A2uiProtocolVersion.v0_9: {'v0.9', 'v0.9.1'},
  A2uiProtocolVersion.v0_9_1: {'v0.9', 'v0.9.1'},
  A2uiProtocolVersion.v1_0: {'1.0'},
};

/// Messages are applied one at a time, and a component may name a child that
/// a later message adds, so references, the root and reachability are left
/// to [RendererState.checkTopology]. Unlike [ValidationConfig.relaxed],
/// unknown components are still rejected.
const ValidationConfig _inProgressValidation = ValidationConfig(
  allowDanglingReferences: true,
  allowMissingRoot: true,
  allowOrphanComponents: true,
);

/// Undoes one change to the state.
typedef _Undo = void Function();

typedef _BaselineEntry = ({
  int position,
  String type,
  Map<String, dynamic> properties,
  String? catalog,
  Map<String, Object?>? metadata,
});

/// The agent's mirror of the surfaces a renderer holds.
///
/// The state wraps one `MessageProcessor` and runs the agent's outbound
/// messages through it, so a message is checked against everything the
/// renderer has already received: a reference resolves against the
/// components earlier messages added, and a cycle is found across the whole
/// surface.
///
/// How long a state lives is the one difference between the two ways an
/// agent shows UI:
///
/// - In a chat, each turn shows new UI, so each turn uses a new state.
/// - In a canvas, turns update the same surfaces, so one state lives for the
///   whole conversation and every turn is checked against it.
///
/// A message is applied when it is sent. [apply] is atomic: if a message is
/// rejected, the state is left as it was before the call. [transaction]
/// extends that to several calls, which is how a response parsed whole is
/// applied all or nothing. A streamed response cannot be rolled back, since
/// the renderer has already received what was emitted.
///
/// Being atomic costs what the messages change, not the size of the surfaces
/// they touch. While an [apply] or a transaction is open, the state keeps an
/// undo log: each message records what it replaced, and a failure reverts
/// those records, latest first. A deleted surface is kept aside rather than
/// disposed of, and a rollback puts the same object back; it is disposed of
/// once the outermost [apply] or transaction ends. A component an update
/// recreated, by changing its type or catalog, is put back at its place, so
/// a rollback keeps the order of the components, and a deleted data model
/// key goes back to its place in its map. No surface is copied when a
/// message is applied or a transaction opens.
///
/// The state holds the surfaces as they now stand, not the messages that
/// built them. An update to a surface the state never saw created is
/// rejected, as the renderer would reject it, unless the state is made with
/// `assumeUnknownSurfaces`.
///
/// The state is authoritative for surfaces and their components. The data
/// model values it holds can drift from the renderer's, since the user edits
/// bound inputs there, but no check depends on them.
///
/// An app that is both the agent and the renderer makes the state with
/// [RendererState.of], on the processor it renders from, so each message is
/// checked and applied once.
class RendererState {
  /// Creates the empty state of a renderer that holds [catalogs].
  ///
  /// Each surface is checked against the catalog its `catalogId` names.
  ///
  /// With [assumeUnknownSurfaces], an update to a surface the state never saw
  /// created is accepted, such as one a sub-agent sends to a surface another
  /// agent created. The state then makes an empty placeholder for the
  /// surface, on the first catalog that defines the components of the
  /// payload's updates to it and accepts all of them. Those components are
  /// still checked, but the surface's tree is not: references to components
  /// the state never saw and a missing root are accepted there. A surface
  /// that the state saw deleted is not assumed again until it is created, nor
  /// is one that a later message of the payload creates.
  ///
  /// [surfaceCatalogIds] gives the catalog id of each surface that another
  /// agent created, keyed by surface id. It is only read with
  /// [assumeUnknownSurfaces]. A surface without one uses the catalog that fits
  /// the first payload that updates it, for as long as the state lives, so
  /// pass the ids when several catalogs are active.
  ///
  /// Throws [A2uiCatalogError] if [catalogs] is empty, or if they target
  /// protocol versions whose messages differ, such as v0.9 and v1.0.
  RendererState(
    List<CatalogApi> catalogs, {
    bool assumeUnknownSurfaces = false,
    Map<String, String> surfaceCatalogIds = const {},
  }) : this._(
         catalogs,
         assumesUnknownSurfaces: assumeUnknownSurfaces,
         surfaceCatalogIds: surfaceCatalogIds,
       );

  /// Creates the state of a renderer that renders from [processor].
  ///
  /// The state's catalogs are the processor's. It applies each message it
  /// accepts to [processor] itself, so the renderer shows a message as soon
  /// as the state applies it, and a rollback takes the message back out of
  /// the renderer's model. A `callRendererFunction` is checked when it is
  /// applied but reaches the processor only once the outermost [apply] or
  /// transaction it was applied in succeeds, since a function that ran cannot
  /// be rolled back.
  ///
  /// The state checks messages against the surfaces the processor holds,
  /// including those it held before, by its own rules whatever
  /// `validationConfig` the processor was created with. The processor must
  /// take its messages from the state only: one applied around the state is
  /// checked by nothing, and a transaction that fails after it cannot undo
  /// it. [dispose] leaves the processor's surfaces to its owner.
  ///
  /// Throws [A2uiCatalogError] if the processor's catalogs could not make a
  /// state, as for the default constructor.
  RendererState.of(MessageProcessor<ComponentApi> processor)
    : this._(
        processor.catalogs,
        assumesUnknownSurfaces: false,
        processor: processor,
      );

  RendererState._(
    List<CatalogApi> catalogs, {
    required this._assumesUnknownSurfaces,
    Map<String, String> surfaceCatalogIds = const {},
    MessageProcessor<ComponentApi>? processor,
  }) : catalogs = List.unmodifiable(catalogs),
       _surfaceCatalogIds = Map.unmodifiable(surfaceCatalogIds),
       _protocolVersion = _checkCatalogs(catalogs),
       _sharesProcessor = processor != null {
    _processor =
        processor ??
        MessageProcessor<ComponentApi>.forAgent(
          catalogs: this.catalogs,
          defaultVersion: _protocolVersion,
          validationConfig: _inProgressValidation,
        );
  }

  /// The active catalogs, in priority order.
  final List<CatalogApi> catalogs;

  final A2uiProtocolVersion _protocolVersion;

  /// Whether an update to a surface the state never saw created makes an
  /// empty placeholder for it instead of being rejected.
  final bool _assumesUnknownSurfaces;

  /// The catalog ids of surfaces another agent created, keyed by surface id.
  final Map<String, String> _surfaceCatalogIds;

  late final MessageProcessor<ComponentApi> _processor;

  /// Whether [_processor] is a renderer's, from [RendererState.of], rather
  /// than one the state made to check messages with.
  final bool _sharesProcessor;

  /// The function calls applied since the outermost open [apply] or
  /// transaction began, which reach a renderer's processor once it succeeds.
  final List<CallRendererFunctionMessage> _calls = [];

  /// The surfaces created as placeholders, whose trees are not checked.
  final Set<String> _assumed = {};

  /// The surfaces the state saw deleted and not created since, which it does
  /// not assume.
  final Set<String> _deleted = {};

  /// The components each surface added or replaced since its tree was last
  /// checked.
  final Map<String, Set<String>> _changed = {};

  /// The pre-turn state of each component touched since its surface's tree was
  /// last checked (`null` when the component did not exist before the turn).
  final Map<String, Map<String, _BaselineEntry?>> _baseline = {};

  /// How to undo each change made since the outermost open [apply] or
  /// transaction began.
  final List<_Undo> _log = [];

  /// The surfaces deleted since the outermost open [apply] or transaction
  /// began, kept to be put back if it fails.
  final Set<SurfaceModel<ComponentApi>> _detached = Set.identity();

  /// How many [apply] calls and transactions are open.
  int _open = 0;

  /// The ids of the surfaces the renderer holds, in no particular order.
  List<String> get surfaceIds => [
    for (final SurfaceModel<ComponentApi> surface
        in _processor.model.allSurfaces)
      surface.id,
  ];

  /// A snapshot mapping each tracked surface id to its default catalog id, or
  /// `null` when the surface has no default catalog.
  Map<String, String?> get surfaceCatalogs =>
      Map<String, String?>.unmodifiable({
        for (final String surfaceId in surfaceIds)
          surfaceId: getSurface(surfaceId)?.defaultCatalog?.id,
      });

  /// The surface with [surfaceId], or null. Callers must not modify it.
  SurfaceModel<ComponentApi>? getSurface(String surfaceId) =>
      _processor.model.getSurface(surfaceId);

  /// Applies and topology-checks [messages] atomically, rolling back on error.
  ///
  /// Equivalent to running [apply] and [checkTopology] inside [transaction].
  /// Returns the ids of the surfaces the messages create, update, or delete,
  /// in the order the messages first name them.
  ///
  /// Throws [A2uiValidationError] if any message or resulting surface topology
  /// is invalid; the state is rolled back unchanged.
  List<String> commit(Iterable<AgentToRendererMessage> messages) =>
      transaction(() {
        final List<String> touched = apply(messages);
        checkTopology(touched);
        return touched;
      });

  /// Removes or restores a provisional component on [surfaceId] when a later
  /// statement in the same scope supersedes its wire ID.
  void dropProvisionalComponent(String surfaceId, String componentId) {
    final SurfaceModel<ComponentApi>? surface = _processor.model.getSurface(
      surfaceId,
    );
    if (surface == null) return;
    final Map<String, _BaselineEntry?>? baseMap = _baseline[surfaceId];
    if (baseMap == null || !baseMap.containsKey(componentId)) return;
    final _BaselineEntry? baseEntry = baseMap.remove(componentId);
    _record(() => baseMap[componentId] = baseEntry);

    final SurfaceComponentsModel components = surface.componentsModel;
    final ComponentModel? existing = components.get(componentId);
    if (existing != null) {
      int position = components.size;
      for (final (int idx, String id) in components.keys.indexed) {
        if (id == componentId) {
          position = idx;
          break;
        }
      }
      final savedProperties =
          _deepCopy(existing.properties)! as Map<String, dynamic>;
      final savedMetadata =
          _deepCopy(existing.metadata) as Map<String, Object?>?;
      final String savedType = existing.type;
      final String? savedCatalog = existing.catalog;
      components.removeComponent(componentId);
      if (baseEntry != null) {
        components.insertComponent(
          baseEntry.position.clamp(0, components.size),
          ComponentModel(
            componentId,
            baseEntry.type,
            _deepCopy(baseEntry.properties)! as Map<String, dynamic>,
            catalog: baseEntry.catalog,
            metadata: _deepCopy(baseEntry.metadata) as Map<String, Object?>?,
          ),
        );
      }
      _record(() {
        final SurfaceComponentsModel? current = getSurface(surfaceId)
            ?.componentsModel;
        if (current == null) return;
        current.removeComponent(componentId);
        current.insertComponent(
          position.clamp(0, current.size),
          ComponentModel(
            componentId,
            savedType,
            savedProperties,
            catalog: savedCatalog,
            metadata: savedMetadata,
          ),
        );
      });
    }
    final Set<String>? changedSet = _changed[surfaceId];
    if (changedSet != null && changedSet.remove(componentId)) {
      _record(() => changedSet.add(componentId));
    }
  }

  /// Checks [messages] against the state and applies them.
  ///
  /// Each message must state a `version` that the catalogs' protocol version
  /// accepts: `v0.9` or `v0.9.1` for v0.9 and v0.9.1 catalogs, and `v1.0` for
  /// v1.0 catalogs. Each component and function call is checked against the
  /// catalog it resolves to, and component ids and cycles against the
  /// surface's components. References, the root and reachability are left to
  /// [checkTopology], since a component may name a child that a later message
  /// adds.
  ///
  /// The call is atomic: if a message is rejected, none of them is applied.
  /// Being atomic costs what the messages change, not the size of the
  /// surfaces they touch.
  ///
  /// Returns the ids of the surfaces the messages create, update or delete,
  /// in the order the messages first name them.
  ///
  /// Throws [A2uiValidationError], or a subclass such as
  /// [A2uiIntegrityError], describing the first problem found if a renderer
  /// in this state would reject a message.
  List<String> apply(Iterable<AgentToRendererMessage> messages) {
    final List<AgentToRendererMessage> payload = messages.toList();
    if (payload.isEmpty) return [];
    for (final (int index, AgentToRendererMessage message) in payload.indexed) {
      _checkMessage(message, index);
    }
    final touched = <String>{};
    _frame(() {
      for (var index = 0; index < payload.length; index++) {
        final String? surfaceId = _applyMessage(payload, index);
        if (surfaceId != null) touched.add(surfaceId);
      }
    });
    return touched.toList();
  }

  /// Checks the whole tree of each surface in [surfaceIds].
  ///
  /// The surface must have its root, and every reference must resolve. Every
  /// component added or replaced since the surface's tree was last checked
  /// must be reachable from the root, within the depth limit. In such a
  /// component, the literal value of a function argument that the function's
  /// catalog marks with `x-a2ui-template: "interpolation"`, such as the value
  /// of the basic catalog's `formatString`, must parse, and each function it
  /// calls must be one the call's catalog defines. On a v1.0 surface, each
  /// call such a template makes is also checked as a call written in the
  /// component is: its arguments must match the function's schema, and the
  /// function may not be `agentOnly`. No component reachable from the root
  /// without crossing a list template may contain a `{"@call": "@index"}`
  /// function call, nor a template that calls `@index`. A component that an
  /// update left unreachable, by rewriting its parent's children, is
  /// accepted: the protocol has no message that removes one component, so
  /// replacing part of a canvas always leaves such components behind. A
  /// surface with no components yet passes, since its components may arrive
  /// later. Surfaces that are deleted or assumed are skipped.
  ///
  /// Throws [A2uiValidationError] if a surface's tree is incomplete or
  /// invalid.
  void checkTopology(Iterable<String> surfaceIds) {
    final List<String> ids = LinkedHashSet<String>.of(surfaceIds).toList();
    for (final surfaceId in ids) {
      if (_assumed.contains(surfaceId)) continue;
      final SurfaceModel<ComponentApi>? surface = getSurface(surfaceId);
      if (surface == null) continue;
      final SurfaceComponentsModel components = surface.componentsModel;
      if (components.size == 0) continue;
      final String rootId = surface.rootId;
      final Set<String> reachable = _asValidationError(() {
        components.validateTopology(
          ValidationConfig(rootId: rootId, allowOrphanComponents: true),
        );
        return components.detectCycles(rootId: rootId);
      });
      final List<String> unreachable = [
        for (final String id in _changed[surfaceId] ?? const <String>{})
          if (components.has(id) && !reachable.contains(id)) id,
      ]..sort();
      if (unreachable.isNotEmpty) {
        throw A2uiIntegrityError(
          "Component '${unreachable.first}' is not reachable from '$rootId'",
          componentIds: unreachable,
        );
      }
      final checker = _TemplateChecker();
      _checkIndexTemplateScope(surface, _protocolVersion, rootId, checker);
      _checkTemplates(
        surface,
        _protocolVersion,
        _changed[surfaceId] ?? const <String>{},
        checker,
      );
    }
    // An assumed surface was not checked, so what changed on it stays
    // recorded for the check after it is created.
    markChecked(ids.where((surfaceId) => !_assumed.contains(surfaceId)));
  }

  /// Stops holding the components each surface changed against later checks.
  ///
  /// [checkTopology] calls this for the surfaces it checks. A caller calls it
  /// for the surfaces of messages the renderer received that failed a check,
  /// such as a stream that failed after it emitted them: no message removes a
  /// component, so a component the renderer already holds can't be made
  /// reachable later, and the later turns are not held to it. Dangling
  /// references, a missing root, and v1.0 out-of-scope `{"@call": "@index"}`
  /// function calls are still reported, since [checkTopology] checks those on
  /// the whole surface. Like any other change, this is undone when the
  /// transaction it was made in fails.
  void markChecked(Iterable<String> surfaceIds) {
    for (final surfaceId in LinkedHashSet<String>.of(surfaceIds)) {
      _forgetChanged(surfaceId);
    }
  }

  /// Runs [body] atomically and returns what it returns.
  ///
  /// If [body] throws, the state is restored to what it was when [body]
  /// started, and the error propagates. Opening a transaction copies nothing,
  /// and undoing one costs what was applied inside it. Transactions nest: an
  /// inner transaction that fails restores the state to where the inner one
  /// started, and the outer one goes on. [body] must be synchronous: what an
  /// asynchronous body applies after its first `await` is outside the
  /// transaction.
  T transaction<T>(T Function() body) => _frame(body);

  /// Releases the surfaces the state holds, unless they are a renderer's
  /// from [RendererState.of]. The state cannot be used afterwards.
  void dispose() {
    if (!_sharesProcessor) _processor.model.dispose();
    _disposeDetached();
  }

  /// Runs [body] and undoes what it changed if it throws.
  ///
  /// The frame is a position in the undo log. A failure reverts the log to
  /// it, so a failed inner frame undoes only what was changed inside it. Once
  /// the outermost frame ends, nothing can be undone any more, and the log is
  /// cleared.
  T _frame<T>(T Function() body) {
    final int mark = _log.length;
    _open++;
    final T result;
    try {
      result = body();
    } catch (_) {
      _revert(mark);
      rethrow;
    } finally {
      _open--;
      if (_open == 0) {
        _log.clear();
        _disposeDetached();
      }
    }
    if (_open == 0) _runCalls();
    return result;
  }

  /// Hands the function calls held back to the renderer's processor, in the
  /// order they were applied.
  ///
  /// Uses [MessageProcessor.processMessagesWithErrors] so that a call whose
  /// target surface was deleted later in the same frame does not throw after
  /// commit or drop the held calls after it. The calls were checked when they
  /// were held, so they run under the processor's own config, and the
  /// renderer answers such a call as it answers any call on a missing surface.
  void _runCalls() {
    if (_calls.isEmpty) return;
    final List<CallRendererFunctionMessage> calls = [..._calls];
    _calls.clear();
    _processor.processMessagesWithErrors(calls);
  }

  /// Checks [message] and holds it back until the outermost [apply] or
  /// transaction succeeds.
  ///
  /// The checks are those [_runCalls] would make, paths and nesting depth
  /// included, so that a call it hands over is not rejected once nothing
  /// can be rolled back.
  void _holdCall(CallRendererFunctionMessage message) {
    _checkCall(message);
    _calls.add(message);
    _record(_calls.removeLast);
  }

  /// Checks [message] as the processor would, without running it.
  ///
  /// The surface it names must exist, unless [assumesSurface], for a call on
  /// a surface the state assumes (see [_assumesCallSurface]). A call nested
  /// in the arguments that names no catalog runs in the default catalog of
  /// that surface, which the state knows only for a surface it did not
  /// assume, or whose catalog the caller gave: a placeholder's catalog is
  /// otherwise a guess.
  void _checkCall(
    CallRendererFunctionMessage message, {
    bool assumesSurface = false,
  }) {
    final String? surfaceId = message.surfaceId;
    if (surfaceId != null && !assumesSurface && getSurface(surfaceId) == null) {
      throw A2uiValidationError(
        "Function call '${message.functionCallId}' names surface "
        "'$surfaceId', which does not exist.",
      );
    }
    final bool assumed = assumesSurface || _assumed.contains(surfaceId);
    final CatalogApi? given = surfaceId != null && assumed
        ? _givenCatalog(surfaceId)
        : null;
    void check() => _asValidationError(() {
      _processor.checkRendererFunctionCall(
        message,
        assumesSurface: assumed && given == null,
      );
      checkPathsAndRecursion(message.toJson());
    });
    if (given == null || getSurface(surfaceId!) != null) return check();
    // The core reads the default catalog from a surface, so the call is
    // checked against a placeholder, deleted right after.
    _processUnlogged([_placeholder(surfaceId, given, message.version)]);
    try {
      check();
    } finally {
      _processor.model.deleteSurface(surfaceId);
    }
  }

  /// Whether a payload state assumes the surface [message], the message at
  /// [index] of [payload], names: one the state lacks, or holds only as a
  /// placeholder.
  ///
  /// As for an update (see [_assumes]), an earlier payload may have created
  /// a surface the payload never named before. A call does not create the
  /// surface, so it is checked as on a surface that exists, whose default
  /// catalog is unknown.
  bool _assumesCallSurface(
    CallRendererFunctionMessage message,
    List<AgentToRendererMessage> payload,
    int index,
  ) => switch (message.surfaceId) {
    final String surfaceId =>
      _assumed.contains(surfaceId) ||
          getSurface(surfaceId) == null && _assumes(surfaceId, payload, index),
    null => false,
  };

  /// Undoes the changes logged after [mark], latest first.
  ///
  /// An undo that throws does not stop the others, so the rest of the log
  /// is still undone. Its error is dropped: the caller rethrows the error
  /// that caused the rollback.
  void _revert(int mark) {
    while (_log.length > mark) {
      _undoQuietly(_log.removeLast());
    }
  }

  /// Logs how to undo a change, if an [apply] or transaction is open.
  void _record(_Undo undo) {
    if (_open > 0) _log.add(undo);
  }

  // The state's own bookkeeping. Each change goes through one of these, so
  // that it is logged.

  void _setAssumed(String surfaceId, bool assumed) {
    if (_assumed.contains(surfaceId) == assumed) return;
    if (assumed) {
      _assumed.add(surfaceId);
      _record(() => _assumed.remove(surfaceId));
    } else {
      _assumed.remove(surfaceId);
      _record(() => _assumed.add(surfaceId));
    }
  }

  void _setDeleted(String surfaceId, bool deleted) {
    if (!_assumesUnknownSurfaces || _deleted.contains(surfaceId) == deleted) {
      return;
    }
    if (deleted) {
      _deleted.add(surfaceId);
      _record(() => _deleted.remove(surfaceId));
    } else {
      _deleted.remove(surfaceId);
      _record(() => _deleted.add(surfaceId));
    }
  }

  /// Snapshots components on [surfaceId] before their first change since last
  /// check.
  void _noteBaseline(String surfaceId, Iterable<String> componentIds) {
    final List<String> ids = componentIds.toList();
    if (ids.isEmpty) return;
    Map<String, _BaselineEntry?>? baseMap = _baseline[surfaceId];
    if (baseMap == null) {
      baseMap = _baseline[surfaceId] = {};
      _record(() => _baseline.remove(surfaceId));
    }
    final Map<String, _BaselineEntry?> map = baseMap;
    final List<String> unseen = [
      for (final String id in ids)
        if (!map.containsKey(id)) id,
    ];
    if (unseen.isEmpty) return;
    final SurfaceModel<ComponentApi>? surface = _assumed.contains(surfaceId)
        ? null
        : getSurface(surfaceId);
    final SurfaceComponentsModel? components = surface?.componentsModel;
    final positions = <String, int>{};
    if (components != null) {
      final Set<String> wanted = {
        for (final String id in unseen)
          if (components.has(id)) id,
      };
      if (wanted.isNotEmpty) {
        for (final (int position, String id) in components.keys.indexed) {
          if (!wanted.contains(id)) continue;
          positions[id] = position;
          if (positions.length == wanted.length) break;
        }
      }
    }
    for (final id in unseen) {
      final ComponentModel? existing = components?.get(id);
      if (existing == null) {
        map[id] = null;
      } else {
        map[id] = (
          position: positions[id] ?? components!.size,
          type: existing.type,
          properties: _deepCopy(existing.properties)! as Map<String, dynamic>,
          catalog: existing.catalog,
          metadata: _deepCopy(existing.metadata) as Map<String, Object?>?,
        );
      }
    }
    _record(() {
      for (final id in unseen) {
        map.remove(id);
      }
    });
  }

  /// Records components a surface added or replaced since its tree was last
  /// checked.
  void _noteChanged(String surfaceId, Iterable<String> componentIds) {
    Set<String>? changed = _changed[surfaceId];
    if (changed == null) {
      changed = _changed[surfaceId] = {};
      _record(() => _changed.remove(surfaceId));
    }
    final Set<String> set = changed;
    final List<String> added = [
      for (final String id in componentIds)
        if (set.add(id)) id,
    ];
    if (added.isNotEmpty) _record(() => set.removeAll(added));
  }

  /// Stops holding what a surface changed against its next tree check.
  void _forgetChanged(String surfaceId) {
    final Set<String>? changed = _changed.remove(surfaceId);
    if (changed != null) {
      _record(() => _changed[surfaceId] = changed);
    }
    final Map<String, _BaselineEntry?>? baseMap = _baseline.remove(surfaceId);
    if (baseMap != null) {
      _record(() => _baseline[surfaceId] = baseMap);
    }
  }

  /// Runs [message] through the processor, logging what it replaces.
  ///
  /// The processor checks a message whole before it changes a surface, so a
  /// rejected message changes nothing. Should one fail part way all the same,
  /// what it changed is undone before the error propagates.
  void _process(AgentToRendererMessage message) {
    final _Undo? undo = _open > 0 ? _undoFor(message) : null;
    try {
      _processUnlogged([message]);
    } catch (_) {
      if (undo != null) _undoQuietly(undo);
      rethrow;
    }
    if (undo != null) _record(undo);
  }

  /// Runs [messages] through the processor, logging nothing.
  void _processUnlogged(List<AgentToRendererMessage> messages) =>
      _asValidationError(
        () => _processor.processMessages(
          messages,
          validationConfig: _inProgressValidation,
        ),
      );

  /// How to undo [message], read before it is applied, or null when there is
  /// nothing to undo.
  _Undo? _undoFor(AgentToRendererMessage message) {
    final SurfaceGroupModel<ComponentApi> model = _processor.model;
    switch (message) {
      case CreateSurfaceMessage(:final String surfaceId):
        if (model.getSurface(surfaceId) != null) return null;
        return () => model.deleteSurface(surfaceId);
      case UpdateComponentsMessage():
        return _componentsRestorer(message);
      case UpdateDataModelMessage():
        return _dataModelRestorer(message);
      default:
        // Function calls and responses change no surface.
        return null;
    }
  }

  /// Records the components an `updateComponents` adds or replaces.
  ///
  /// The core updates a component in place when the update keeps its type
  /// and catalog, so the record holds a copy of the component's previous
  /// properties and metadata, not the maps the update replaces them with.
  /// It also holds the fields the surface reads references through, which
  /// the processor replaces on each update.
  ///
  /// A component whose type or catalog changes is recreated at the end of
  /// the surface, so for one the update may recreate, the record also holds
  /// its position, which the undo puts it back at. The order matters: the
  /// catalogs a surface's references are read through follow it. The
  /// positions are found in one walk over the surface's ids that stops at
  /// the last one needed.
  _Undo? _componentsRestorer(UpdateComponentsMessage message) {
    final String surfaceId = message.surfaceId;
    final SurfaceModel<ComponentApi>? surface = getSurface(surfaceId);
    if (surface == null) return null;
    final SurfaceComponentsModel model = surface.componentsModel;
    final previous = <_ComponentRecord>[];
    // The ids of the components the update may recreate.
    final movable = <String>{};
    for (final Map<String, Object?> component in message.components) {
      if (component['id'] case final String id) {
        final ComponentModel? existing = model.get(id);
        if (existing != null && _mayRecreate(component, existing)) {
          movable.add(id);
        }
        previous.add(
          _ComponentRecord(
            id,
            existing,
            existing?.properties,
            existing == null
                ? const {}
                : _deepCopy(existing.properties)! as Map<String, dynamic>,
            _deepCopy(existing?.metadata) as Map<String, Object?>?,
          ),
        );
      }
    }
    if (previous.isEmpty) return null;
    // The processor replaces the fields references are read through on each
    // update, so they are put back too.
    final SavedReferenceFields referenceFields = model.saveReferenceFields();
    final positions = <String, int>{};
    if (movable.isNotEmpty) {
      for (final (int position, String id) in model.keys.indexed) {
        if (!movable.contains(id)) continue;
        positions[id] = position;
        if (positions.length == movable.length) break;
      }
    }
    return () {
      final SurfaceComponentsModel? components = getSurface(surfaceId)
          ?.componentsModel;
      if (components == null) return;
      final recreated = <(int?, ComponentModel)>[];
      for (final _ComponentRecord record in previous.reversed) {
        final ComponentModel? existing = record.existing;
        final ComponentModel? current = components.get(record.id);
        if (existing == null) {
          components.removeComponent(record.id);
        } else if (current != null &&
            current.type == existing.type &&
            current.catalog == existing.catalog) {
          // Left as it was when the message failed before changing it.
          if (identical(current, existing) &&
              identical(current.properties, record.properties)) {
            continue;
          }
          current.metadata = record.metadata;
          current.properties = record.copy;
        } else {
          // The update replaced the component with one of another type or
          // catalog, and the core disposed of the old one.
          components.removeComponent(record.id);
          recreated.add((
            positions[record.id],
            ComponentModel(
              record.id,
              existing.type,
              record.copy,
              catalog: existing.catalog,
              metadata: record.metadata,
            ),
          ));
        }
      }
      // Put back in the order they held, each at its position among the
      // components already back in place, in one pass over the surface. One
      // without a position, which only an update that recreates a component
      // it was not expected to can leave, goes at the end.
      final List<(int, ComponentModel)> placed = [
        for (final (int? index, ComponentModel component) in recreated)
          if (index != null) (index, component),
      ]..sort((a, b) => a.$1.compareTo(b.$1));
      components.insertComponents(placed);
      for (final (int? index, ComponentModel component) in recreated) {
        if (index == null) components.addComponent(component);
      }
      components.restoreReferenceFields(referenceFields);
    };
  }

  /// Whether [component], an entry of an `updateComponents`, may recreate
  /// [existing] rather than update it in place: it names another type, or
  /// another catalog than the one [existing] names. An entry that names its
  /// type and omits `catalogId` belongs to the surface's catalog; one that
  /// omits both keeps the component's catalog.
  static bool _mayRecreate(
    Map<String, Object?> component,
    ComponentModel existing,
  ) {
    final Object? type = component['component'];
    if (type != null && type != existing.type) return true;
    if (!component.containsKey('@catalogId') &&
        component.containsKey('catalogId') &&
        existing.catalog != null) {
      return true;
    }
    final Object? catalogId =
        component['@catalogId'] ??
        component['catalogId'] ??
        (type == null ? existing.catalog : null);
    return catalogId != existing.catalog;
  }

  /// Records the data model value an `updateDataModel` replaces.
  ///
  /// Setting a path creates the containers above it that are missing, and
  /// pads a list up to the index it sets, so the record is taken at the first
  /// segment of the path that does not hold a container yet. The value there
  /// is replaced, not changed in place, and every later change to it has a
  /// record of its own, so the record holds the value itself.
  _Undo? _dataModelRestorer(UpdateDataModelMessage message) {
    final String surfaceId = message.surfaceId;
    final SurfaceModel<ComponentApi>? surface = getSurface(surfaceId);
    if (surface == null) return null;
    final List<String> tokens = _pointerTokens(message.path ?? '/');
    final Object? root = surface.dataModel.get('/');
    if (tokens.isEmpty) {
      return () => getSurface(surfaceId)?.dataModel.set('/', root);
    }
    var parent = root;
    for (var depth = 0; depth < tokens.length; depth++) {
      if (parent is! Map<String, Object?> && parent is! List<Object?>) {
        // The write fails before it changes anything.
        return null;
      }
      final String token = tokens[depth];
      final (bool exists, Object? child) = _childOf(parent!, token);
      if (exists &&
          depth < tokens.length - 1 &&
          (child is Map<String, Object?> || child is List<Object?>)) {
        parent = child;
        continue;
      }
      final List<String> parentTokens = tokens.sublist(0, depth);
      final int length = parent is List<Object?> ? parent.length : 0;
      // A write of null deletes a key, and putting it back adds it at the end
      // of its map, so the record holds where it was.
      int? keyIndex;
      if (exists && message.value == null && parent is Map<String, Object?>) {
        for (final (int position, String key) in parent.keys.indexed) {
          if (key == token) {
            keyIndex = position;
            break;
          }
        }
      }
      return () {
        final DataModel? dataModel = getSurface(surfaceId)?.dataModel;
        if (dataModel == null) return;
        final String path = _toPointer([...parentTokens, token]);
        final Object? container = dataModel.get(_toPointer(parentTokens));
        if (container is List<Object?>) {
          if (exists) {
            dataModel.set(path, child);
          } else if (container.length > length) {
            // Notifies the slot's subscribers, then drops the padding.
            dataModel.set(path, null);
            container.length = length;
          }
        } else if (container is Map<String, Object?>) {
          // Setting null removes the key.
          dataModel.set(path, child);
          if (exists && child == null) container[token] = null;
          if (keyIndex != null) _moveKey(container, token, keyIndex);
        }
      };
    }
    return null;
  }

  /// Deletes the surface [message] names.
  ///
  /// While an [apply] or transaction is open, the surface is taken out of
  /// the processor's model rather than disposed of, and the undo puts the
  /// same object back, with its components in their order, its data model
  /// and everything the processor set on it, so nothing is copied or checked
  /// again. A surface still out when the outermost frame ends is disposed of
  /// then.
  void _deleteSurface(DeleteSurfaceMessage message) {
    final SurfaceGroupModel<ComponentApi> model = _processor.model;
    final SurfaceModel<ComponentApi>? surface = _open > 0
        ? model.detachSurface(message.surfaceId)
        : null;
    try {
      // With the surface out, the processor checks the message and deletes
      // nothing, as for any unknown surface.
      _processUnlogged([message]);
    } catch (_) {
      if (surface != null) model.addSurface(surface);
      rethrow;
    }
    if (surface == null) return;
    _detached.add(surface);
    _record(() {
      model.addSurface(surface);
      _detached.remove(surface);
    });
  }

  /// Disposes of the surfaces deleted while frames were open.
  void _disposeDetached() {
    for (final SurfaceModel<ComponentApi> surface in _detached) {
      surface.dispose();
    }
    _detached.clear();
  }

  /// Applies the message at [index] of [payload] and returns the surface it
  /// targets, if any.
  String? _applyMessage(List<AgentToRendererMessage> payload, int index) {
    final AgentToRendererMessage message = payload[index];
    final String? surfaceId = _target(message);
    if (surfaceId == null) {
      if (message is CallRendererFunctionMessage && _sharesProcessor) {
        _holdCall(message);
      } else if (message is CallRendererFunctionMessage &&
          _assumesCallSurface(message, payload, index)) {
        _checkCall(message, assumesSurface: true);
      } else {
        _process(message);
      }
      return null;
    }
    if (message is! DeleteSurfaceMessage) {
      _noteBaseline(surfaceId, _componentIds(message));
    }
    switch (message) {
      case CreateSurfaceMessage():
        _checkCatalogActive(message);
        _process(message);
        _setDeleted(surfaceId, false);
      case DeleteSurfaceMessage():
        _deleteSurface(message);
        _setAssumed(surfaceId, false);
        _setDeleted(surfaceId, true);
        _forgetChanged(surfaceId);
        return surfaceId;
      case _
          when getSurface(surfaceId) == null &&
              _assumes(surfaceId, payload, index):
        _assumeSurface(surfaceId, payload, index);
      case _:
        _process(message);
    }
    _noteChanged(surfaceId, _componentIds(message));
    return surfaceId;
  }

  /// Throws if [message] creates a surface on a catalog that is not active.
  void _checkCatalogActive(CreateSurfaceMessage message) {
    final String? catalogId = message.catalogId;
    if (catalogId == null || catalogs.any((c) => c.id == catalogId)) return;
    throw A2uiValidationError(
      "Surface '${message.surfaceId}' names catalog '$catalogId', which is "
      'not active. Active catalogs: '
      '${catalogs.map((c) => c.id).join(', ')}.',
    );
  }

  /// Whether an update to a surface the state lacks assumes the surface.
  ///
  /// A state that assumes unknown surfaces assumes a surface the payload never
  /// named before, but not one that it saw deleted, in this payload or an
  /// earlier one, nor one that a later message creates before any message
  /// deletes it: a renderer rejects updates to either, since the surface does
  /// not exist yet when they arrive.
  bool _assumes(
    String surfaceId,
    List<AgentToRendererMessage> payload,
    int index,
  ) {
    if (!_assumesUnknownSurfaces || _deleted.contains(surfaceId)) return false;
    if (payload.take(index).any((m) => _target(m) == surfaceId)) return false;
    for (final AgentToRendererMessage later in payload.skip(index + 1)) {
      if (_target(later) != surfaceId) continue;
      if (later is CreateSurfaceMessage) return false;
      if (later is DeleteSurfaceMessage) break;
    }
    return true;
  }

  /// Creates a placeholder for an unknown surface and applies the update.
  ///
  /// The updates to the surface are the message at [index] and the messages
  /// after it that update the surface, up to one that creates or deletes it.
  /// The surface is created on each catalog that defines every component
  /// those updates add, until one accepts all of them, so a later update can
  /// rule out a catalog that the first one fits. If none does, the error from
  /// the first is thrown. Only the first update is applied here; the others
  /// are applied in turn.
  void _assumeSurface(
    String surfaceId,
    List<AgentToRendererMessage> payload,
    int index,
  ) {
    final AgentToRendererMessage message = payload[index];
    final List<AgentToRendererMessage> updates = _surfaceUpdates(
      surfaceId,
      payload,
      index,
    );
    final Set<String> types = _componentTypes(updates);
    final CatalogApi? given = _givenCatalog(surfaceId);
    final List<CatalogApi> fitting = given != null
        ? [given]
        : [
            for (final CatalogApi catalog in catalogs)
              if (types.every(catalog.components.containsKey)) catalog,
          ];
    final errors = <A2uiValidationError>[];
    for (final CatalogApi catalog
        in fitting.isEmpty ? [catalogs.first] : fitting) {
      final CreateSurfaceMessage placeholder = _placeholder(
        surfaceId,
        catalog,
        message.version,
      );
      try {
        // A trial on a surface deleted right after, which needs no undo.
        _processUnlogged([placeholder, ...updates]);
      } on A2uiValidationError catch (error) {
        errors.add(error);
        continue;
      } finally {
        _processor.model.deleteSurface(surfaceId);
      }
      _process(placeholder);
      _process(message);
      _setAssumed(surfaceId, true);
      return;
    }
    throw errors.first;
  }

  /// The catalog the caller gave for [surfaceId], or null if it gave none.
  CatalogApi? _givenCatalog(String surfaceId) {
    final String? catalogId = _surfaceCatalogIds[surfaceId];
    if (catalogId == null) return null;
    for (final CatalogApi catalog in catalogs) {
      if (catalog.id == catalogId) return catalog;
    }
    throw A2uiValidationError(
      "Surface '$surfaceId' uses catalog '$catalogId', which isn't one of the "
      'active catalogs.',
    );
  }

  /// The message that creates an empty placeholder for [surfaceId].
  CreateSurfaceMessage _placeholder(
    String surfaceId,
    CatalogApi catalog,
    String version,
  ) => CreateSurfaceMessage(
    version: version,
    surfaceId: surfaceId,
    catalogId: catalog.id,
  );

  /// Throws if [message] states a version its catalogs do not accept, or
  /// adds an empty list of components.
  void _checkMessage(AgentToRendererMessage message, int index) {
    final Set<String> accepted = _messageVersions[_protocolVersion]!;
    if (!accepted.contains(message.version)) {
      throw A2uiValidationError(
        "Message $index states version '${message.version}', but the "
        'catalogs target ${_protocolVersion.jsonValue}, whose messages state '
        "${accepted.map((v) => "'$v'").join(' or ')}.",
      );
    }
    if (message is CreateSurfaceMessage &&
        message.components != null &&
        message.components!.isEmpty) {
      throw A2uiValidationError(
        "Message $index (createSurface) has an empty 'components' list.",
      );
    }
    if (message is UpdateComponentsMessage && message.components.isEmpty) {
      throw A2uiValidationError(
        "Message $index (updateComponents) has an empty 'components' list.",
      );
    }
  }
}

/// The protocol version [catalogs] target.
A2uiProtocolVersion _checkCatalogs(List<CatalogApi> catalogs) {
  if (catalogs.isEmpty) {
    throw A2uiCatalogError('A renderer state requires at least one catalog.');
  }
  return catalogsProtocolVersion(catalogs);
}

/// Runs [body], throwing the core's errors as validation errors.
///
/// Errors of other kinds, such as a catalog a message names but the
/// processor does not hold, come from the payload too.
T _asValidationError<T>(T Function() body) {
  try {
    return body();
  } on A2uiValidationError {
    rethrow;
  } on A2uiError catch (error) {
    throw A2uiValidationError(error.message, cause: error);
  }
}

/// Runs [undo] and drops what it throws, so that a failed undo neither stops
/// a rollback nor hides the error that caused it.
void _undoQuietly(_Undo undo) {
  try {
    undo();
  } catch (_) {
    // Dropped; the error that caused the rollback propagates.
  }
}

/// The surface [message] targets, or null.
String? _target(AgentToRendererMessage message) => switch (message) {
  CreateSurfaceMessage(:final String surfaceId) => surfaceId,
  UpdateComponentsMessage(:final String surfaceId) => surfaceId,
  UpdateDataModelMessage(:final String surfaceId) => surfaceId,
  DeleteSurfaceMessage(:final String surfaceId) => surfaceId,
  _ => null,
};

/// The components [message] adds or replaces.
List<Map<String, Object?>> _components(AgentToRendererMessage message) =>
    switch (message) {
      UpdateComponentsMessage(:final List<Map<String, Object?>> components) =>
        components,
      CreateSurfaceMessage(:final List<Map<String, Object?>>? components) =>
        components ?? const [],
      _ => const [],
    };

/// The ids of the components [message] adds or replaces.
Set<String> _componentIds(AgentToRendererMessage message) => {
  for (final Map<String, Object?> component in _components(message))
    if (component['id'] case final String id) id,
};

/// The updates to [surfaceId] from [index] of [payload] on. They end before
/// the next message that creates or deletes the surface.
List<AgentToRendererMessage> _surfaceUpdates(
  String surfaceId,
  List<AgentToRendererMessage> payload,
  int index,
) {
  final updates = <AgentToRendererMessage>[];
  for (final AgentToRendererMessage message in payload.skip(index)) {
    if (_target(message) != surfaceId) continue;
    if (updates.isNotEmpty &&
        (message is CreateSurfaceMessage || message is DeleteSurfaceMessage)) {
      break;
    }
    updates.add(message);
  }
  return updates;
}

/// The component types [messages] add to their surface.
///
/// Components that name a catalog of their own are left out, since they do
/// not use the surface's catalog.
Set<String> _componentTypes(List<AgentToRendererMessage> messages) => {
  for (final AgentToRendererMessage message in messages)
    for (final Map<String, Object?> component in _components(message))
      if (!component.containsKey('@catalogId') &&
          !component.containsKey('catalogId'))
        if (component['component'] case final String type) type,
};

/// What an `updateComponents` replaced of one component.
class _ComponentRecord {
  const _ComponentRecord(
    this.id,
    this.existing,
    this.properties,
    this.copy,
    this.metadata,
  );

  final String id;

  /// The component the update found, or null if it added a new one.
  final ComponentModel? existing;

  /// The properties map [existing] held, to tell whether the update replaced
  /// it.
  final Map<String, dynamic>? properties;

  /// A copy of [properties].
  final Map<String, dynamic> copy;

  /// A copy of the metadata [existing] held.
  final Map<String, Object?>? metadata;
}

/// A non-negative list index, as a JSON Pointer segment spells it.
final RegExp _index = RegExp(r'^(?:0|[1-9]\d*)$');

/// The unescaped segments of the JSON Pointer [path], as `DataModel` splits
/// it.
List<String> _pointerTokens(String path) => [
  for (final String token in path.split('/'))
    if (token.isNotEmpty) token.replaceAll('~1', '/').replaceAll('~0', '~'),
];

/// The JSON Pointer of [tokens].
String _toPointer(List<String> tokens) => tokens.isEmpty
    ? '/'
    : '/${tokens.map((t) => t.replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}';

/// Whether [container] holds the segment [token] of a path, and its value.
(bool, Object?) _childOf(Object container, String token) {
  if (container is List<Object?>) {
    if (!_index.hasMatch(token)) return (false, null);
    final int? index = int.tryParse(token);
    if (index == null || index >= container.length) return (false, null);
    return (true, container[index]);
  }
  if (container is Map<String, Object?> && container.containsKey(token)) {
    return (true, container[token]);
  }
  return (false, null);
}

/// Moves [key], the last key of [map], to [index] in the map's order, by
/// moving the keys from [index] on after it.
void _moveKey(Map<String, Object?> map, String key, int index) {
  final List<String> later = [
    for (final String other in map.keys.skip(index))
      if (other != key) other,
  ];
  for (final other in later) {
    map[other] = map.remove(other);
  }
}

/// A deep copy of [value], a JSON value. A map whose keys are all strings is
/// copied as a `Map<String, dynamic>`, and any other keeps its keys.
Object? _deepCopy(Object? value) => switch (value) {
  final Map<Object?, Object?> map when map.keys.every((k) => k is String) =>
    <String, dynamic>{
      for (final MapEntry<Object?, Object?> entry in map.entries)
        entry.key! as String: _deepCopy(entry.value),
    },
  final Map<Object?, Object?> map => <Object?, Object?>{
    for (final MapEntry<Object?, Object?> entry in map.entries)
      entry.key: _deepCopy(entry.value),
  },
  final List<Object?> list => [
    for (final Object? item in list) _deepCopy(item),
  ],
  _ => value,
};

/// Whether [value] is a `ChildList` template (`{componentId, path}`).
bool _isTemplateChildList(Object? value) =>
    value is Map<Object?, Object?> &&
    value['componentId'] is String &&
    value['path'] is String;

/// Static child component IDs in [item], an entry of a [NestedRef] list.
Iterable<String> _staticIdsInNestedItem(
  Map<Object?, Object?> item,
  Map<String, RefKind> fields,
) sync* {
  for (final MapEntry<Object?, Object?> entry in item.entries) {
    if (entry.key case final String subKey) {
      if (fields[subKey] case final RefKind subKind) {
        yield* _staticIdsInSlot(entry.value, subKind);
      }
    }
  }
}

/// Static child component IDs in [value] for a non-inferred [ListRef].
Iterable<String> _staticIdsInListSlot(Object? value) sync* {
  if (value case final String id when id.isNotEmpty) {
    yield id;
    return;
  }
  if (_isTemplateChildList(value) || value is! List<Object?>) return;
  for (final Object? item in value) {
    if (item case final String id when id.isNotEmpty) yield id;
  }
}

/// Static child component IDs in [value] for a [NestedRef].
Iterable<String> _staticIdsInNestedListSlot(
  Object? value,
  Map<String, RefKind> fields,
  bool includesIds,
) sync* {
  if (_isTemplateChildList(value) || value is! List<Object?>) return;
  for (final Object? item in value) {
    if (includesIds && item is String && item.isNotEmpty) {
      yield item;
    } else if (!_isTemplateChildList(item) && item is Map<Object?, Object?>) {
      yield* _staticIdsInNestedItem(item, fields);
    }
  }
}

/// Static child component IDs in [value] for a property of [kind].
Iterable<String> _staticIdsInSlot(Object? value, RefKind kind) =>
    switch (kind) {
      SingleRef() =>
        value is String && value.isNotEmpty
            ? <String>[value]
            : const <String>[],
      ListRef(inferred: true) => const <String>[],
      ListRef(inferred: false) => _staticIdsInListSlot(value),
      NestedRef(:final Map<String, RefKind> fields, :final bool includesIds) =>
        _staticIdsInNestedListSlot(value, fields, includesIds),
    };

/// Child component IDs [component] references statically (outside `_template`).
Iterable<String> _staticChildIds(
  SurfaceModel<ComponentApi> surface,
  ComponentModel component,
) sync* {
  final Catalog<ComponentApi, FunctionImplementation> catalog;
  try {
    catalog = surface.resolveCatalog(component.catalog);
  } on A2uiError {
    return;
  }
  final RefFields fields = catalog.refMap.fieldsFor(component.type);
  if (fields.isEmpty) return;
  for (final MapEntry<String, dynamic> entry in component.properties.entries) {
    if (fields[entry.key] case final RefKind kind) {
      yield* _staticIdsInSlot(entry.value, kind);
    }
  }
}

/// Whether [value], a v1.0 property value, invokes `@index`.
bool _containsIndexCall(Object? value) => switch (value) {
  final List<Object?> list => list.any(_containsIndexCall),
  final Map<Object?, Object?> map when map.containsKey('@path') => false,
  final Map<Object?, Object?> map when map['@call'] == '@index' => true,
  final Map<Object?, Object?> map => map.values.any(_containsIndexCall),
  _ => false,
};

/// The catalog keyword that marks a function argument as a template.
const String _templateKeyword = 'x-a2ui-template';

/// The protocol's template syntax, `${...}` expressions, as a template mark
/// value.
const String _interpolationSyntax = 'interpolation';

/// Each function call under a property [value], outermost first.
Iterable<Map<Object?, Object?>> _functionCalls(
  Object? value,
  String callKey,
) sync* {
  switch (value) {
    case final List<Object?> list:
      for (final item in list) {
        yield* _functionCalls(item, callKey);
      }
    case final Map<Object?, Object?> map:
      if (map[callKey] is String) yield map;
      for (final Object? item in map.values) {
        yield* _functionCalls(item, callKey);
      }
    default:
      break;
  }
}

/// A parsed template [part] as the v1.0 dynamic value it resolves as.
///
/// [ExpressionParser] writes a call as `{call, args, returnType}` and a
/// binding as `{path}`; the v1.0 renderer resolves them as `{@call, args}` and
/// `{@path}`, as `formatString` does.
Object? _asV10Value(Object? part) => switch (part) {
  final List<Object?> list => [for (final item in list) _asV10Value(item)],
  final Map<Object?, Object?> map when map['call'] is String => {
    '@call': map['call'],
    'args': <String, Object?>{
      if (map['args'] case final Map<Object?, Object?> args)
        for (final MapEntry(:key, :value) in args.entries)
          '$key': _asV10Value(value),
    },
  },
  final Map<Object?, Object?> map when map['path'] is String => {
    '@path': map['path'],
  },
  _ => part,
};

/// The one system function v1.0 defines, and the only argument it takes.
const String _indexFunction = '@index';
const String _indexOffset = 'offset';

/// Throws if [args] are not arguments of the v1.0 system function [name].
///
/// `a2ui_core` checks a system function call as `MessageProcessor` resolves
/// it, but publishes no function for it, so the same rules are restated here:
/// v1.0 defines only `@index`, whose one argument, `offset`, is a
/// `DynamicNumber`.
void _checkSystemCall(String name, Map<Object?, Object?> args) {
  if (name != _indexFunction) {
    throw A2uiValidationError(
      "The '@' namespace is reserved; only '$_indexFunction' is defined.",
    );
  }
  for (final MapEntry(:key, :value) in args.entries) {
    if (key != _indexOffset) {
      throw A2uiValidationError(
        "'$_indexFunction' takes only '$_indexOffset', not '$key'.",
      );
    }
    final bool dynamicNumber = switch (value) {
      num() => true,
      final Map<Object?, Object?> map =>
        map['@path'] is String || map['@call'] is String,
      _ => false,
    };
    if (!dynamicNumber) {
      throw A2uiValidationError(
        "'$_indexFunction' takes a number for '$_indexOffset'.",
      );
    }
  }
}

/// Checks the literal templates of function calls against their catalogs.
///
/// The renderer parses the literal value of an argument that the function's
/// catalog marks with `x-a2ui-template: "interpolation"` when it evaluates the
/// call, and resolves each function the template calls in the catalog the call
/// ran in. A template that does not parse, or that calls a function that
/// catalog does not define, fails there. A template bound to the data model is
/// only known at render time, and a syntax other than `interpolation` is not
/// parsed: neither is checked.
///
/// From v1.0 each call a template makes is a v1.0 function call that the
/// renderer makes, so it gets the checks a call written in the component
/// gets: its arguments must match the function's schema, its function may not
/// be `agentOnly`, and a system function's arguments must match its
/// definition. [_checkIndexTemplateScope] checks where it calls `@index`.
class _TemplateChecker {
  final ExpressionParser _parser = ExpressionParser();
  final Map<Catalog<ComponentApi, FunctionImplementation>, PayloadValidator>
  _validators = {};

  /// The arguments [function] marks as templates, each with the syntax its
  /// mark names.
  Map<String, String> _marked(FunctionApi function) {
    final Object? properties = function.argumentSchema.value['properties'];
    if (properties is! Map<Object?, Object?>) return const {};
    return {
      for (final MapEntry(:key, :value) in properties.entries)
        if (key is String && value is Map<Object?, Object?>)
          if (value[_templateKeyword] case final String syntax) key: syntax,
    };
  }

  /// Each call that the call's literal templates make.
  ///
  /// Each call comes as a v1.0 function call, outermost first, with the start
  /// of a message that names its template. A call that a template makes runs
  /// in [catalog] too, and the calls its own literal templates make follow
  /// it.
  ///
  /// Throws [A2uiValidationError] if a template does not parse, or calls a
  /// function that [catalog] does not define.
  Iterable<(String, Map<Object?, Object?>)> templateCalls(
    Catalog<ComponentApi, FunctionImplementation> catalog,
    String name,
    Object? args,
    String subject,
  ) sync* {
    if (args is! Map<Object?, Object?>) return;
    final FunctionApi? function = catalog.functions[name];
    if (function == null) return;
    for (final MapEntry(key: arg, value: syntax) in _marked(function).entries) {
      final Object? template = args[arg];
      if (syntax != _interpolationSyntax || template is! String) continue;
      final where = "$subject calls '$name' with a template in '$arg'";
      final List<Object?> parts;
      try {
        parts = _parser.parse(template);
      } on A2uiExpressionError catch (e) {
        throw A2uiValidationError('$where that does not parse: ${e.message}');
      }
      for (final Map<Object?, Object?> call in _functionCalls(
        _asV10Value(parts),
        '@call',
      )) {
        yield (where, call);
        final nested = call['@call']! as String;
        if (nested.startsWith('@')) continue;
        if (!catalog.functions.containsKey(nested)) {
          throw A2uiValidationError(
            "$where that calls '$nested', which catalog '${catalog.id}' does "
            'not define.',
          );
        }
        yield* templateCalls(catalog, nested, call['args'], subject);
      }
    }
  }

  /// Throws if a literal template among the call's [args] fails.
  ///
  /// [protocolVersion] is the surface's: before v1.0 the calls a template
  /// makes are only looked up in [catalog]. [componentId] names the component
  /// that holds the call, whose calls the renderer makes.
  void checkCall(
    Catalog<ComponentApi, FunctionImplementation> catalog,
    String name,
    Object? args,
    String subject,
    A2uiProtocolVersion protocolVersion, {
    required String componentId,
  }) {
    final bool atLeastV10 = protocolVersion.isAtLeast(A2uiProtocolVersion.v1_0);
    for (final (String where, Map<Object?, Object?> call) in templateCalls(
      catalog,
      name,
      args,
      subject,
    )) {
      if (!atLeastV10) continue;
      final nested = call['@call']! as String;
      final nestedArgs = call['args']! as Map<String, Object?>;
      try {
        if (nested.startsWith('@')) {
          _checkSystemCall(nested, nestedArgs);
        } else {
          _validators
              .putIfAbsent(catalog, () => PayloadValidator(catalog: catalog))
              .validateFunctionArgs(
                nested,
                nestedArgs,
                componentId: componentId,
              );
        }
      } on A2uiValidationError catch (e) {
        throw A2uiValidationError(
          "$where that calls '$nested' in a way the renderer refuses: "
          '${e.message}',
        );
      }
    }
  }
}

/// Each catalog function call in [comp], a component on [surface], with the
/// catalog it runs in.
///
/// A call runs in the catalog it names, or else in the surface's default
/// catalog. A call whose catalog the surface lacks is skipped: the call's own
/// catalog check reports it.
Iterable<(Catalog<ComponentApi, FunctionImplementation>, Map<Object?, Object?>)>
_componentCalls(
  SurfaceModel<ComponentApi> surface,
  ComponentModel comp,
  String callKey,
) sync* {
  for (final Map<Object?, Object?> call in _functionCalls(
    comp.properties,
    callKey,
  )) {
    if ((call[callKey]! as String).startsWith('@')) continue;
    final Object? catalogId = call['catalogId'];
    final Catalog<ComponentApi, FunctionImplementation> catalog;
    try {
      catalog = surface.resolveCatalog(catalogId is String ? catalogId : null);
    } on A2uiError {
      continue;
    }
    yield (catalog, call);
  }
}

/// Throws if a [changed] component on [surface] holds a literal template that
/// fails.
///
/// Each function call in the component runs in the catalog it names, or else
/// in the surface's default catalog; see [_TemplateChecker].
void _checkTemplates(
  SurfaceModel<ComponentApi> surface,
  A2uiProtocolVersion fallbackVersion,
  Iterable<String> changed,
  _TemplateChecker checker,
) {
  final A2uiProtocolVersion surfaceVersion =
      A2uiProtocolVersion.tryParse(surface.protocolVersion ?? '') ??
      fallbackVersion;
  final callKey = surfaceVersion.isAtLeast(A2uiProtocolVersion.v1_0)
      ? '@call'
      : 'call';
  for (final String compId in changed.toList()..sort()) {
    final ComponentModel? comp = surface.componentsModel.get(compId);
    if (comp == null) continue;
    for (final (catalog, call) in _componentCalls(surface, comp, callKey)) {
      checker.checkCall(
        catalog,
        call[callKey]! as String,
        call['args'],
        "Component '$compId'",
        surfaceVersion,
        componentId: compId,
      );
    }
  }
}

/// Throws if a v1.0 component on [surface] reachable from [rootId] without
/// crossing a list template calls `@index`.
///
/// A literal template counts too: the renderer resolves the calls it makes
/// where the component is, so `${@index()}` fails outside a list template as
/// `{"@call": "@index"}` does. See [_TemplateChecker].
void _checkIndexTemplateScope(
  SurfaceModel<ComponentApi> surface,
  A2uiProtocolVersion fallbackVersion,
  String rootId,
  _TemplateChecker checker,
) {
  final A2uiProtocolVersion surfaceVersion =
      A2uiProtocolVersion.tryParse(surface.protocolVersion ?? '') ??
      fallbackVersion;
  if (!surfaceVersion.isAtLeast(A2uiProtocolVersion.v1_0)) return;
  final SurfaceComponentsModel components = surface.componentsModel;
  final visited = <String>{};
  final stack = <String>[rootId];
  while (stack.isNotEmpty) {
    final String compId = stack.removeLast();
    if (!visited.add(compId)) continue;
    final ComponentModel? comp = components.get(compId);
    if (comp == null) continue;
    final subject = "Component '$compId'";
    if (_containsIndexCall(comp.properties) ||
        _componentCalls(surface, comp, '@call').any(
          (entry) => checker
              .templateCalls(
                entry.$1,
                entry.$2['@call']! as String,
                entry.$2['args'],
                subject,
              )
              .any((found) => found.$2['@call'] == _indexFunction),
        )) {
      throw A2uiValidationError(
        "$subject calls '$_indexFunction' outside a list template.",
      );
    }
    final List<String> children = _staticChildIds(surface, comp).toList();
    for (int i = children.length - 1; i >= 0; i--) {
      stack.add(children[i]);
    }
  }
}
