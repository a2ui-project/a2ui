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
import 'dart:convert';

import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:logging/logging.dart';

import '../core/catalog.dart';
import '../core/component_model.dart';
import '../core/messages.dart';
import '../core/surface_model.dart';
import '../primitives/errors.dart';
import '../primitives/event_notifier.dart';
import '../primitives/reactivity.dart';
import '../validation/component_graph.dart';
import 'component_context.dart';
import 'component_node.dart';
import 'data_context.dart';
import 'generic_binder.dart';
import 'ref_fields.dart';

final _log = Logger('a2ui_core.resolution');

const String _rootDataPath = '/';
// Structured slots and parent identity keep payload delimiters out of keys.
typedef _ChildSlot = (String, int?, String?);
typedef _EdgeKey = (ComponentNode?, _ChildSlot, String, String);
typedef _DiagnosticScope = (String componentId, String dataPath);

const _EdgeKey _rootEdgeKey = (null, ('root', null, null), 'root', '/');

class _NodeRecord<T extends ComponentApi> {
  final MutableComponentNode<T> node;
  final _EdgeKey edgeKey;

  /// Ordinal among same-component, same-scope siblings, baked into the id.
  final int occurrence;

  /// The node whose props reference this one; null for the root.
  final MutableComponentNode<T>? parent;
  final RefFields refFields;
  final ComponentModel? componentModel;

  /// The template iteration index this node was created with, if any.
  final int? index;

  /// The deduplication entry this cyclic stand-in belongs to. Retirement must
  /// not clear a newer entry installed by a reentrant repair or replacement.
  final Set<String>? diagnosticCodes;
  GenericBinder? binder;
  void Function()? binderUnsubscribe;

  /// Children this node currently references, keyed by edge. This parent
  /// owns their disposal.
  Map<_EdgeKey, MutableComponentNode<T>> childEdges = {};

  /// Component IDs for which this node registered itself as a pending parent.
  final Set<String> registeredPendingChildIds = {};

  _NodeRecord({
    required this.node,
    required this.edgeKey,
    required this.occurrence,
    required this.parent,
    required this.refFields,
    this.componentModel,
    this.index,
    this.diagnosticCodes,
  });
}

/// Turns a surface's flat component map into a live tree of resolved
/// [ComponentNode]s rooted at [rootNode]. Child references become
/// [ComponentNode] objects, template `ChildList`s spawn one node per array
/// item, not-yet-arrived components appear as placeholder nodes and are
/// replaced at the same child position, and every node's subscriptions are
/// torn down when its parent stops referencing it or the resolver is
/// disposed.
///
/// Child references are recognized by wire `$ref` pointers, `commonTypesRef`
/// metadata, local aliases, and structural `ChildList` shapes (an object
/// schema declaring `componentId` and `path`). An unmarked string property is
/// not a child reference.
///
/// Supported positions are top-level single references, top-level `ChildList`
/// markers or structural unions, top-level arrays of component-id references,
/// and arrays of objects whose properties are single-component references.
/// Deeper single references (including plain arrays of ids) remain strings;
/// deeper `ChildList` values remain unresolved [ChildNode] descriptors with
/// their per-item data scope. The first publication of such a descriptor logs
/// one warning per resolver and property path, with array indices grouped as
/// `[]`.
///
/// Node identity is parent-scoped: each referencing position gets its own
/// node, so one component id mounted at two positions yields two nodes and
/// dropping one position never tears down the other.
///
/// Unknown-type and cycle diagnostics are deduplicated per code, component id,
/// and data path. Deleting the component, resolving a node at that scope, or
/// removing a cyclic edge rearms its diagnostics. Expression errors are not
/// deduplicated.
///
/// Diagnostics are dispatched on the surface as they are found, so disposing
/// the resolver drops none of them.
class NodeResolver<T extends ComponentApi> {
  final SurfaceModel<T> _surface;
  final int _maxNodes;

  final Signal<ComponentNode<T>?> _rootNode = signal(null);

  /// The resolved root of the tree; null until the root component arrives.
  ReadonlySignal<ComponentNode<T>?> get rootNode => _rootNode;

  final Map<MutableComponentNode<T>, _NodeRecord<T>> _records = {};
  final Map<_EdgeKey, MutableComponentNode<T>> _nodesByEdge = {};
  final Map<String, Set<MutableComponentNode<T>>> _nodesByComponentId = {};

  /// Nodes scheduled for disposal at the end of the current materialization
  /// pass because a replacement is being created on the same edge.
  final Set<MutableComponentNode<T>> _retiringNodes = {};

  /// Parents holding a placeholder for a component id, awaiting its arrival.
  final Map<String, Set<MutableComponentNode<T>>> _pendingParents = {};

  /// Parents that omitted at least one child due to [_maxNodes], in insertion
  /// order for deterministic partial-capacity recovery.
  final Set<MutableComponentNode<T>> _truncatedParents = {};

  late final Subscription _onCreatedSub;
  late final Subscription _onDeletedSub;
  _NodeRecord<T>? _rootRecord;
  bool _disposed = false;
  bool _disposeRequested = false;
  bool _nodeLimitReported = false;
  bool _recoveringTruncated = false;
  int _materializeDepth = 0;
  int _updateDepth = 0;
  final Map<_DiagnosticScope, Set<String>> _dispatchedErrors = {};
  final Set<String> _warnedReferencePaths = {};
  final Set<String> _warnedMissingDataPaths = {};

  /// Builds a resolver over [_surface], subscribing to its component model and
  /// resolving the existing tree if a root is already present.
  ///
  /// The owner must call [dispose] on this resolver before disposing the
  /// surface. The resolver holds listeners on the surface's component model
  /// and unregisters them on its own disposal, so tearing the surface down
  /// first leaves those listeners attached to a disposed model.
  ///
  /// When given, [catalog] must be the surface's
  /// [SurfaceModel.defaultCatalog]; each component still resolves against the
  /// catalog it names. Throws [A2uiStateError] for any other catalog.
  ///
  /// [maxNodes] caps the total number of live [ComponentNode] instances
  /// (including placeholders) the resolver may hold at once, defaulting to
  /// [maxExpandedComponentNodes]. Throws [RangeError] if [maxNodes] is less
  /// than 1.
  NodeResolver(
    this._surface, {
    Catalog<T, FunctionImplementation>? catalog,
    int? maxNodes,
  }) : _maxNodes = maxNodes ?? maxExpandedComponentNodes {
    if (catalog != null && !identical(catalog, _surface.defaultCatalog)) {
      throw A2uiStateError(
        'NodeResolver requires the default catalog of surface '
        "'${_surface.id}', not catalog '${catalog.id}'.",
      );
    }
    if (_maxNodes < 1) {
      throw RangeError.value(
        _maxNodes,
        'maxNodes',
        'must be a positive integer',
      );
    }
    _onCreatedSub = _surface.componentsModel.onCreated.subscribe((component) {
      _runUpdate(() => _onComponentCreated(component));
    });
    _onDeletedSub = _surface.componentsModel.onDeleted.subscribe((id) {
      _runUpdate(() => _onComponentDeleted(id));
    });

    _runUpdate(() {
      if (_surface.componentsModel.get(_surface.rootId) != null) {
        _buildRoot();
      }
    });
  }

  void _runUpdate(void Function() update) {
    if (_disposed) {
      return;
    }
    _updateDepth++;
    try {
      batch(update);
    } finally {
      _updateDepth--;
      if (_updateDepth == 0 && _disposeRequested) {
        dispose();
      }
    }
  }

  void _reportOnce(
    String code,
    String componentId,
    String dataPath,
    String message,
  ) {
    final Set<String> codes = _dispatchedErrors.putIfAbsent((
      componentId,
      dataPath,
    ), () => {});
    if (!codes.add(code)) return;
    _surface.dispatchError(
      A2uiRendererError(code: code, surfaceId: _surface.id, message: message),
    );
  }

  void _clearDispatched(String componentId, String dataPath) {
    _dispatchedErrors.remove((componentId, dataPath));
  }

  void _reportExpressionError(A2uiExpressionError error) {
    if (_disposed) return;
    _surface.dispatchError(ComponentContext.clientErrorFor(_surface, error));
  }

  void _reportMissingData(String path) {
    if (_disposed || !_warnedMissingDataPaths.add(path)) return;
    _surface.dispatchWarning(missingDataBindingWarning(path));
  }

  int get _effectiveNodeCount => _records.length - _retiringNodes.length;

  void _reportNodeLimitExceeded() {
    if (_nodeLimitReported) return;
    _nodeLimitReported = true;
    _surface.dispatchError(
      A2uiRendererError(
        code: 'MAX_NODES_EXCEEDED',
        surfaceId: _surface.id,
        message:
            'NodeResolver exceeded maximum active node count of $_maxNodes.',
      ),
    );
  }

  void _finishMaterialize() {
    if (_materializeDepth != 0 ||
        _recoveringTruncated ||
        _disposed ||
        _disposeRequested) {
      return;
    }
    _recoverTruncatedParents();
    _syncNodeLimitState();
  }

  void _recoverTruncatedParents() {
    if (_truncatedParents.isEmpty || _recoveringTruncated || _disposed) {
      return;
    }
    _recoveringTruncated = true;
    try {
      while (_truncatedParents.isNotEmpty &&
          _records.length < _maxNodes &&
          !_disposed &&
          !_disposeRequested) {
        final int prevCount = _records.length;
        final List<MutableComponentNode<T>> candidates = List.of(
          _truncatedParents,
        );
        var progressed = false;
        for (final parent in candidates) {
          if (_disposed || _disposeRequested) break;
          final _NodeRecord<T>? record = _records[parent];
          if (record == null || parent.disposed) {
            _truncatedParents.remove(parent);
            progressed = true;
            continue;
          }
          if (_records.length >= _maxNodes) break;
          final int beforeParent = _records.length;
          _materialize(record);
          if (!_truncatedParents.contains(parent) ||
              _records.length != beforeParent) {
            progressed = true;
          }
        }
        if (!progressed && _records.length == prevCount) {
          break;
        }
      }
    } finally {
      _recoveringTruncated = false;
    }
  }

  void _syncNodeLimitState() {
    if (_materializeDepth != 0 ||
        _recoveringTruncated ||
        _disposed ||
        _disposeRequested) {
      return;
    }
    _truncatedParents.removeWhere(
      (node) => node.disposed || !_records.containsKey(node),
    );
    if (_truncatedParents.isEmpty) {
      _nodeLimitReported = false;
    } else if (!_nodeLimitReported) {
      _reportNodeLimitExceeded();
    }
  }

  List<MutableComponentNode<T>> _collectSubtree(MutableComponentNode<T> root) {
    final result = <MutableComponentNode<T>>[];
    final stack = <MutableComponentNode<T>>[root];
    while (stack.isNotEmpty) {
      final MutableComponentNode<T> current = stack.removeLast();
      final _NodeRecord<T>? record = _records[current];
      if (record == null) continue;
      result.add(current);
      stack.addAll(record.childEdges.values);
    }
    return result;
  }

  /// Number of live nodes (including placeholders). Exposed for tests and
  /// devtools.
  int get activeNodeCount => _records.length;

  bool get disposed => _disposed;

  /// Tears down the whole tree and stops tracking the surface. Idempotent.
  /// During an update, teardown finishes at that update's outer boundary,
  /// before control returns to the caller that initiated the update.
  void dispose() {
    if (_disposed) {
      return;
    }
    if (_updateDepth != 0) {
      _disposeRequested = true;
      return;
    }
    _disposed = true;
    _disposeRequested = false;
    batch(() {
      _onCreatedSub.unsubscribe();
      _onDeletedSub.unsubscribe();
      _rootRecord = null;
      _rootNode.value = null;
      for (final MutableComponentNode<T> node in List.of(_records.keys)) {
        _disposeNode(node);
      }
      _pendingParents.clear();
      _truncatedParents.clear();
      _retiringNodes.clear();
      _dispatchedErrors.clear();
      _warnedReferencePaths.clear();
      _warnedMissingDataPaths.clear();
      _nodeLimitReported = false;
    });
  }

  /// No-op while a root record exists; root deletion clears it so a re-sent
  /// root rebuilds.
  void _buildRoot() {
    if (_rootRecord != null || _disposed || _disposeRequested) {
      return;
    }
    final MutableComponentNode<T> node = _createNode(
      _surface.rootId,
      _rootDataPath,
      _rootEdgeKey,
      null,
    );
    if (node.disposed || !_records.containsKey(node)) return;
    _rootRecord = _records[node];
    _rootNode.value = node;
  }

  void _onComponentCreated(ComponentModel component) {
    if (_disposed) {
      return;
    }
    // An earlier listener may have removed the component during this event.
    // Reconcile against current model state, not a stale creation notification.
    if (_surface.componentsModel.get(component.id) == null) {
      return;
    }
    _materializeDepth++;
    try {
      if (component.id == _surface.rootId) {
        _buildRoot();
      }
      final Set<MutableComponentNode<T>>? waiting = _pendingParents.remove(
        component.id,
      );
      if (waiting != null) {
        for (final MutableComponentNode<T> parent in waiting) {
          final _NodeRecord<T>? record = _records[parent];
          if (record != null && !parent.disposed) {
            _materialize(record);
          }
        }
      }
    } finally {
      _materializeDepth--;
      _finishMaterialize();
    }
  }

  void _onComponentDeleted(String id) {
    if (_disposed) {
      return;
    }
    _dispatchedErrors.removeWhere((scope, _) => scope.$1 == id);
    final Set<MutableComponentNode<T>>? affected = _nodesByComponentId[id];
    if (affected == null) {
      return;
    }
    final parentsToRefresh = <MutableComponentNode<T>>{};
    var rootDeleted = false;
    for (final MutableComponentNode<T> node in List.of(affected)) {
      final _NodeRecord<T>? record = _records[node];
      if (record == null) {
        continue;
      }
      if (record.parent != null) {
        parentsToRefresh.add(record.parent!);
      } else {
        rootDeleted = true;
      }
    }
    _materializeDepth++;
    try {
      if (rootDeleted && _rootRecord != null) {
        // An earlier deletion listener may already have replaced the model.
        final ComponentModel? model = _surface.componentsModel.get(id);
        if (model == null || !identical(_rootRecord!.componentModel, model)) {
          final MutableComponentNode<T> oldRoot = _rootRecord!.node;
          _rootRecord = null;
          _rootNode.value = null;
          _disposeNode(oldRoot);
          // A destruction listener may already have rebuilt the root. Reconcile
          // current model state and do not overwrite that listener's root.
          if (_surface.componentsModel.get(_surface.rootId) != null) {
            _buildRoot();
          }
        }
      }
      for (final parent in parentsToRefresh) {
        final _NodeRecord<T>? record = _records[parent];
        if (record != null && !parent.disposed) {
          _materialize(record);
        }
      }
    } finally {
      _materializeDepth--;
      _finishMaterialize();
    }
  }

  /// Creates a node for one (componentId, dataPath) edge. A missing
  /// component definition yields a placeholder node and registers the parent
  /// for a refresh when the definition arrives.
  MutableComponentNode<T> _createNode(
    String componentId,
    String dataPath,
    _EdgeKey edgeKey,
    MutableComponentNode<T>? parent, {
    int occurrence = 1,
    int? index,
  }) {
    final ComponentModel? model = _surface.componentsModel.get(componentId);
    if (model == null) {
      final _NodeRecord<T> record = _registerNode(
        _placeholderNode(
          componentId,
          dataPath,
          NodeState.pending,
          occurrence: occurrence,
        ),
        edgeKey: edgeKey,
        parent: parent,
        occurrence: occurrence,
        refFields: const {},
      );
      if (parent != null) {
        _pendingParents.putIfAbsent(componentId, () => {}).add(parent);
        _records[parent]?.registeredPendingChildIds.add(componentId);
      }
      return record.node;
    }

    final Catalog<T, FunctionImplementation> catalog;
    try {
      catalog = _surface.resolveCatalog(model.catalog);
    } on A2uiCatalogError catch (error) {
      _reportOnce('UNKNOWN_CATALOG', componentId, dataPath, error.message);
      return _registerNode(
        _placeholderNode(
          componentId,
          dataPath,
          NodeState.unknownType,
          type: model.type,
          occurrence: occurrence,
          metadata: computed(() => model.metadataSignal.value),
        ),
        edgeKey: edgeKey,
        parent: parent,
        occurrence: occurrence,
        refFields: const {},
        componentModel: model,
      ).node;
    }
    final T? api = catalog.components[model.type];
    if (api == null) {
      _reportOnce(
        'UNKNOWN_COMPONENT_TYPE',
        componentId,
        dataPath,
        "Component '$componentId' has type '${model.type}', which is "
            "not in catalog '${catalog.id}'.",
      );
      return _registerNode(
        _placeholderNode(
          componentId,
          dataPath,
          NodeState.unknownType,
          type: model.type,
          occurrence: occurrence,
          metadata: computed(() => model.metadataSignal.value),
        ),
        edgeKey: edgeKey,
        parent: parent,
        occurrence: occurrence,
        refFields: const {},
        componentModel: model,
      ).node;
    }

    _clearDispatched(componentId, dataPath);
    final Schema schema = catalog.resolvedComponentSchema(model.type)!;
    final context = ComponentContext(
      _surface,
      model,
      basePath: dataPath,
      onError: _reportExpressionError,
      parentDataContext: parent?.context?.dataContext,
      index: index,
      onMissingData: _reportMissingData,
    );
    final _NodeRecord<T> record = _registerNode(
      MutableComponentNode<T>(
        _instanceIdFor(componentId, dataPath, occurrence),
        componentId,
        model.type,
        dataPath,
        const {},
        api,
        NodeState.resolved,
        computed(() => model.metadataSignal.value),
      )..context = context,
      edgeKey: edgeKey,
      parent: parent,
      occurrence: occurrence,
      refFields: catalog.refMap.fieldsFor(model.type),
      componentModel: model,
      index: index,
    );
    final GenericBinder binder;
    try {
      binder = GenericBinder(context, schema);
    } catch (_) {
      _disposeNode(record.node);
      rethrow;
    }
    if (_disposed || !identical(_records[record.node], record)) {
      binder.dispose();
      return record.node;
    }
    record.binder = binder;
    final void Function() unsubscribe;
    // subscribe fires synchronously with the current value, which seeds the
    // first materialization. That seeding can throw, so the partially
    // registered record has to be torn down before the exception reaches the
    // caller.
    try {
      unsubscribe = binder.resolvedProps.subscribe((_) {
        _runUpdate(() => _materialize(record));
      });
    } catch (_) {
      binder.dispose();
      _disposeNode(record.node);
      rethrow;
    }
    if (_disposed || !identical(_records[record.node], record)) {
      unsubscribe();
      binder.dispose();
    } else {
      record.binderUnsubscribe = unsubscribe;
    }
    return record.node;
  }

  /// The api for [model]'s type in the catalog [model] resolves to, or null
  /// when that catalog is not available on the surface or lacks the type.
  T? _componentApiFor(ComponentModel model) {
    try {
      return _surface.resolveCatalog(model.catalog).components[model.type];
    } on A2uiCatalogError {
      return null;
    }
  }

  MutableComponentNode<T> _placeholderNode(
    String componentId,
    String dataPath,
    NodeState state, {
    String type = placeholderType,
    int occurrence = 1,
    ReadonlySignal<Map<String, Object?>?>? metadata,
  }) {
    return MutableComponentNode<T>(
      _instanceIdFor(componentId, dataPath, occurrence),
      componentId,
      type,
      dataPath,
      const {},
      null,
      state,
      metadata,
    );
  }

  _NodeRecord<T> _registerNode(
    MutableComponentNode<T> node, {
    required _EdgeKey edgeKey,
    required MutableComponentNode<T>? parent,
    required int occurrence,
    required RefFields refFields,
    ComponentModel? componentModel,
    int? index,
  }) {
    final record = _NodeRecord<T>(
      node: node,
      edgeKey: edgeKey,
      parent: parent,
      occurrence: occurrence,
      refFields: refFields,
      componentModel: componentModel,
      index: index,
      diagnosticCodes: node.state == NodeState.cyclic
          ? _dispatchedErrors[(node.componentId, node.dataPath)]
          : null,
    );
    _records[node] = record;
    _nodesByEdge[edgeKey] = node;
    _nodesByComponentId.putIfAbsent(node.componentId, () => {}).add(node);
    return record;
  }

  /// Returns the node for a child edge, reusing the cached node when the
  /// edge is unchanged and replacing it (placeholder upgrade or downgrade,
  /// id change, type change) when it is not. Returns null if creating the node
  /// would exceed [_maxNodes].
  MutableComponentNode<T>? _childNode(
    String componentId,
    String dataPath,
    _EdgeKey edgeKey,
    MutableComponentNode<T> parent,
    int occurrence, {
    int? index,
  }) {
    final MutableComponentNode<T>? existing = _nodesByEdge[edgeKey];
    if (_isCyclic(componentId, dataPath, parent)) {
      // Node identity is parent-scoped, so a cyclic payload would otherwise
      // recurse forever; render the repeated reference as a placeholder.
      if (existing != null &&
          !existing.disposed &&
          !_retiringNodes.contains(existing) &&
          existing.isPlaceholder &&
          _records[existing]?.occurrence == occurrence) {
        return existing;
      }
      final List<MutableComponentNode<T>> replacing =
          existing != null && !existing.disposed
          ? _collectSubtree(existing)
          : const [];
      final int unretiredReplacing = replacing
          .where((node) => !_retiringNodes.contains(node))
          .length;
      if (_effectiveNodeCount - unretiredReplacing >= _maxNodes) {
        return null;
      }
      final newlyRetiring = <MutableComponentNode<T>>[
        for (final node in replacing)
          if (_retiringNodes.add(node)) node,
      ];
      try {
        _reportOnce(
          'CYCLIC_REFERENCE',
          componentId,
          dataPath,
          "Component '$componentId' at '$dataPath' is referenced by one "
              'of its own descendants; rendering a placeholder instead.',
        );
        return _registerNode(
          _placeholderNode(
            componentId,
            dataPath,
            NodeState.cyclic,
            occurrence: occurrence,
          ),
          edgeKey: edgeKey,
          parent: parent,
          occurrence: occurrence,
          refFields: const {},
        ).node;
      } catch (_) {
        _retiringNodes.removeAll(newlyRetiring);
        rethrow;
      }
    }
    if (existing != null &&
        !existing.disposed &&
        !_retiringNodes.contains(existing)) {
      final ComponentModel? model = _surface.componentsModel.get(componentId);
      final T? api = model == null ? null : _componentApiFor(model);
      // A placeholder stays up to date only while its own state's
      // preconditions hold, so a pending node whose definition arrives with
      // an unknown type is replaced (once) by an unknown-type node, and
      // either kind resolves when the type gains a catalog entry. Resolved
      // and unknown-type nodes must still refer to the current model. A node
      // whose sibling ordinal changed is rebuilt to keep ids distinct.
      final bool upToDate =
          existing.componentId == componentId &&
          existing.dataPath == dataPath &&
          _records[existing]?.occurrence == occurrence &&
          (existing.isPlaceholder || _records[existing]?.index == index) &&
          (existing.isPlaceholder
              ? (model == null && existing.state == NodeState.pending) ||
                    (model != null &&
                        api == null &&
                        existing.state == NodeState.unknownType &&
                        identical(_records[existing]?.componentModel, model))
              : model != null &&
                    existing.type == model.type &&
                    identical(_records[existing]?.componentModel, model));
      if (upToDate) {
        if (existing.state == NodeState.pending) {
          // Another creation listener may have removed the component before
          // this resolver saw it. Keep waiting for its next arrival.
          _pendingParents.putIfAbsent(componentId, () => {}).add(parent);
          _records[parent]?.registeredPendingChildIds.add(componentId);
        }
        return existing;
      }
    }
    final List<MutableComponentNode<T>> replacing =
        existing != null && !existing.disposed
        ? _collectSubtree(existing)
        : const [];
    final int unretiredReplacing = replacing
        .where((node) => !_retiringNodes.contains(node))
        .length;
    if (_effectiveNodeCount - unretiredReplacing >= _maxNodes) {
      return null;
    }
    final newlyRetiring = <MutableComponentNode<T>>[
      for (final node in replacing)
        if (_retiringNodes.add(node)) node,
    ];
    try {
      return _createNode(
        componentId,
        dataPath,
        edgeKey,
        parent,
        occurrence: occurrence,
        index: index,
      );
    } catch (_) {
      _retiringNodes.removeAll(newlyRetiring);
      rethrow;
    }
  }

  /// True when (componentId, dataPath) already appears in the parent chain.
  bool _isCyclic(
    String componentId,
    String dataPath,
    MutableComponentNode<T> parent,
  ) {
    for (
      MutableComponentNode<T>? node = parent;
      node != null;
      node = _records[node]?.parent
    ) {
      if (node.componentId == componentId && node.dataPath == dataPath) {
        return true;
      }
    }
    return false;
  }

  /// Collects the subset of `record.childEdges` keys that [_materializeInner]
  /// will still reference for [record], without allocating any nodes. Stops
  /// early once every existing edge has been matched. Disposing stale edges
  /// absent from this set first ensures replacing a child at
  /// `activeNodeCount == _maxNodes` frees the old node's slot before
  /// allocating the new one.
  Set<_EdgeKey> _collectPlannedEdgeKeys(
    _NodeRecord<T> record,
    Map<String, Object?> next,
  ) {
    final Map<_EdgeKey, MutableComponentNode<T>> existing = record.childEdges;
    final int targetCount = existing.length;
    final matched = <_EdgeKey>{};
    if (targetCount == 0) return matched;
    final occurrences = <(String, String), int>{};
    bool planEdge(_ChildSlot slot, String componentId, String dataPath) {
      final occurrenceKey = (componentId, dataPath);
      final int occurrence = (occurrences[occurrenceKey] ?? 0) + 1;
      occurrences[occurrenceKey] = occurrence;
      final _EdgeKey edgeKey = (
        record.node,
        (slot.$1, slot.$2 ?? occurrence, slot.$3),
        componentId,
        dataPath,
      );
      if (existing.containsKey(edgeKey)) {
        matched.add(edgeKey);
        if (matched.length >= targetCount) return true;
      }
      return false;
    }

    for (final MapEntry<String, RefKind> field in record.refFields.entries) {
      final String key = field.key;
      final Object? value = next[key];
      switch (field.value) {
        case SingleRef():
          if (value is String && value.isNotEmpty) {
            if (planEdge((key, null, null), value, record.node.dataPath)) {
              return matched;
            }
          }
        case ListRef():
          if (value is! List) break;
          final int count = value.length > maxDynamicChildListSize
              ? maxDynamicChildListSize
              : value.length;
          for (var index = 0; index < count; index++) {
            final Object? item = value[index];
            if (item is ChildNode) {
              if (planEdge((key, item.index, null), item.id, item.basePath)) {
                return matched;
              }
            } else if (item is String && item.isNotEmpty) {
              if (planEdge((key, null, null), item, record.node.dataPath)) {
                return matched;
              }
            }
          }
        case NestedRef(:final Set<String> keys, :final bool includesIds):
          if (value is! List) break;
          final int count = value.length > maxDynamicChildListSize
              ? maxDynamicChildListSize
              : value.length;
          for (var index = 0; index < count; index++) {
            final Object? item = value[index];
            if (includesIds && item is String && item.isNotEmpty) {
              if (planEdge((key, index, null), item, record.node.dataPath)) {
                return matched;
              }
              continue;
            }
            if (item is! Map) continue;
            for (final subKey in keys) {
              final Object? childId = item[subKey];
              if (childId is String && childId.isNotEmpty) {
                if (planEdge(
                  (key, index, subKey),
                  childId,
                  record.node.dataPath,
                )) {
                  return matched;
                }
              }
            }
          }
      }
    }
    return matched;
  }

  /// Rebuilds a node's resolved props from its binder output: child
  /// reference properties become live [ComponentNode]s, children this parent
  /// no longer references are disposed, and unchanged values keep reference
  /// identity so the shallow comparison in [MutableComponentNode.setProps]
  /// stays exact.
  void _materialize(_NodeRecord<T> record) {
    if (record.node.disposed || !identical(_records[record.node], record)) {
      return;
    }
    _materializeDepth++;
    try {
      _materializeInner(record);
    } finally {
      _materializeDepth--;
      _finishMaterialize();
    }
  }

  void _materializeInner(_NodeRecord<T> record) {
    final Map<String, Object?> raw =
        record.binder?.resolvedProps.peek() ?? const {};
    final next = Map<String, Object?>.from(raw);

    final disposedPlaceholders = <String>{};
    final staleRetiring = <MutableComponentNode<T>>[];
    final Map<String, int>? plannedExistingByField;
    if (record.childEdges.isNotEmpty && _records.length >= _maxNodes) {
      final Set<_EdgeKey> plannedEdges = _collectPlannedEdgeKeys(record, next);
      final counts = <String, int>{};
      for (final MapEntry<_EdgeKey, MutableComponentNode<T>> entry
          in record.childEdges.entries) {
        if (plannedEdges.contains(entry.key)) {
          final String fieldKey = entry.key.$2.$1;
          counts[fieldKey] = (counts[fieldKey] ?? 0) + 1;
        } else {
          for (final MutableComponentNode<T> node in _collectSubtree(
            entry.value,
          )) {
            if (_retiringNodes.add(node)) {
              staleRetiring.add(node);
            }
          }
        }
      }
      plannedExistingByField = counts;
    } else {
      plannedExistingByField = null;
    }

    final newEdges = <_EdgeKey, MutableComponentNode<T>>{};
    final matchedExistingByField = <String, int>{};
    var parentTruncated = false;
    bool canBreakOnCap(String fieldKey) {
      if (record.childEdges.isEmpty) return true;
      final int target;
      if (plannedExistingByField != null) {
        target = plannedExistingByField[fieldKey] ?? 0;
      } else {
        var count = 0;
        for (final _EdgeKey k in record.childEdges.keys) {
          if (k.$2.$1 == fieldKey) count++;
        }
        target = count;
      }
      return (matchedExistingByField[fieldKey] ?? 0) >= target;
    }

    // Ordinals are local to this parent and recomputed in child order.
    final occurrences = <(String, String), int>{};

    MutableComponentNode<T>? resolveChild(
      _ChildSlot slot,
      String componentId,
      String dataPath, {
      int? index,
    }) {
      final occurrenceKey = (componentId, dataPath);
      final int occurrence = (occurrences[occurrenceKey] ?? 0) + 1;
      occurrences[occurrenceKey] = occurrence;
      final _EdgeKey edgeKey = (
        record.node,
        (slot.$1, slot.$2 ?? occurrence, slot.$3),
        componentId,
        dataPath,
      );
      final MutableComponentNode<T>? child;
      try {
        child = _childNode(
          componentId,
          dataPath,
          edgeKey,
          record.node,
          occurrence,
          index: index,
        );
      } catch (_) {
        // Children created earlier in this pass have no owner until the
        // edges commit. Their diagnostic entries stay: a retained sibling
        // can share one.
        for (final MapEntry<_EdgeKey, MutableComponentNode<T>> edge
            in newEdges.entries) {
          if (!identical(record.childEdges[edge.key], edge.value)) {
            _disposeNode(edge.value, releaseDiagnostics: false);
          }
        }
        // A replacement registered on a committed child's edge, including
        // the one that just threw, took over its cache entry.
        for (final _EdgeKey key in newEdges.keys.followedBy([edgeKey])) {
          final MutableComponentNode<T>? committed = record.childEdges[key];
          if (committed != null && !committed.disposed) {
            _nodesByEdge[key] = committed;
            _retiringNodes.removeAll(_collectSubtree(committed));
          }
        }
        _retiringNodes.removeAll(staleRetiring);
        rethrow;
      }
      if (child != null) {
        if (record.childEdges.containsKey(edgeKey)) {
          final String fieldKey = edgeKey.$2.$1;
          matchedExistingByField[fieldKey] =
              (matchedExistingByField[fieldKey] ?? 0) + 1;
        }
        newEdges[edgeKey] = child;
      } else {
        parentTruncated = true;
      }
      return child;
    }

    for (final MapEntry<String, RefKind> field in record.refFields.entries) {
      final String key = field.key;
      final Object? value = next[key];
      switch (field.value) {
        case SingleRef():
          if (value is String && value.isNotEmpty) {
            final MutableComponentNode<T>? child = resolveChild(
              (key, null, null),
              value,
              record.node.dataPath,
            );
            if (child != null) {
              next[key] = child;
            } else {
              next.remove(key);
            }
          }
        case ListRef():
          if (value is! List) {
            break;
          }
          final int count = value.length > maxDynamicChildListSize
              ? maxDynamicChildListSize
              : value.length;
          final resolved = <Object?>[];
          for (var index = 0; index < count; index++) {
            final Object? item = value[index];
            if (item is ChildNode) {
              final MutableComponentNode<T>? child = resolveChild(
                (key, item.index, null),
                item.id,
                item.basePath,
                index: item.index,
              );
              if (child == null) {
                if (canBreakOnCap(key)) break;
                continue;
              }
              resolved.add(child);
            } else if (item is String && item.isNotEmpty) {
              final MutableComponentNode<T>? child = resolveChild(
                (key, null, null),
                item,
                record.node.dataPath,
              );
              if (child == null) {
                if (canBreakOnCap(key)) break;
                continue;
              }
              resolved.add(child);
            } else {
              resolved.add(item);
            }
          }
          next[key] = resolved;
        case NestedRef(:final Set<String> keys, :final bool includesIds):
          if (value is! List) {
            break;
          }
          final int count = value.length > maxDynamicChildListSize
              ? maxDynamicChildListSize
              : value.length;
          final resolvedNested = <Object?>[];
          for (var index = 0; index < count; index++) {
            final Object? item = value[index];
            if (includesIds && item is String && item.isNotEmpty) {
              final MutableComponentNode<T>? child = resolveChild(
                (key, index, null),
                item,
                record.node.dataPath,
              );
              if (child == null) {
                if (canBreakOnCap(key)) break;
                continue;
              }
              resolvedNested.add(child);
              continue;
            }
            if (item is! Map) {
              resolvedNested.add(item);
              continue;
            }
            Map<String, Object?>? resolved;
            for (final subKey in keys) {
              final Object? childId = item[subKey];
              if (childId is String && childId.isNotEmpty) {
                resolved ??= Map<String, Object?>.from(item);
                final MutableComponentNode<T>? child = resolveChild(
                  (key, index, subKey),
                  childId,
                  record.node.dataPath,
                );
                if (child != null) {
                  resolved[subKey] = child;
                } else {
                  resolved.remove(subKey);
                }
              }
            }
            resolvedNested.add(resolved ?? item);
          }
          next[key] = resolvedNested;
      }
    }

    if (!identical(_records[record.node], record)) {
      _retiringNodes.removeAll(staleRetiring);
      return;
    }
    if (parentTruncated) {
      _truncatedParents.add(record.node);
    } else {
      _truncatedParents.remove(record.node);
    }
    final retired = <MutableComponentNode<T>>[];
    for (final MapEntry<_EdgeKey, MutableComponentNode<T>> edge
        in record.childEdges.entries) {
      if (identical(newEdges[edge.key], edge.value)) {
        continue;
      }
      final MutableComponentNode<T> child = edge.value;
      final bool wasPlaceholder = child.isPlaceholder;
      final String childComponentId = child.componentId;
      retired.add(child);
      if (wasPlaceholder) {
        disposedPlaceholders.add(childComponentId);
      }
    }
    for (final componentId in disposedPlaceholders) {
      final bool stillWaiting = newEdges.values.any(
        (other) => other.isPlaceholder && other.componentId == componentId,
      );
      if (!stillWaiting) {
        final Set<MutableComponentNode<T>>? waiting =
            _pendingParents[componentId];
        if (waiting != null) {
          waiting.remove(record.node);
          if (waiting.isEmpty) {
            _pendingParents.remove(componentId);
          }
        }
        record.registeredPendingChildIds.remove(componentId);
      }
    }
    record.childEdges = newEdges;

    final NodeProps previous = record.node.props.peek();
    for (final String key in List.of(next.keys)) {
      next[key] = _stabilize(previous[key], next[key]);
    }
    record.node.setProps(UnmodifiableMapView(next));
    if (!record.node.disposed) {
      _logUnresolvedReferenceWarnings(next);
    }
    // Includes same-key placeholder replacements. Their callbacks must see
    // the committed replacement, not their own already-disposed predecessor.
    for (final child in retired) {
      _disposeNode(child);
    }
  }

  /// Finds descriptors left after supported child references were materialized.
  /// Do not traverse mounted nodes or binding values: each node owns its props,
  /// and only literal maps and lists can contain unresolved structural output.
  void _logUnresolvedReferenceWarnings(NodeProps props) {
    void visit(Object? value, String path) {
      if (value is ChildNode) {
        if (_warnedReferencePaths.add(path)) {
          _log.warning(
            'Unresolved child reference at $path: this nested ChildList '
            'retains scoped descriptors and is not mounted as nodes.',
          );
        }
      } else if (value is List) {
        for (final Object? item in value) {
          // The descriptor belongs to the list property, not an item slot.
          visit(item, item is ChildNode ? path : '$path[]');
        }
      } else if (value is Map) {
        for (final MapEntry<Object?, Object?> entry in value.entries) {
          final key = entry.key as String;
          final segment = _simplePropertyName.hasMatch(key)
              ? '${path.isEmpty ? '' : '.'}$key'
              : '[${jsonEncode(key)}]';
          visit(entry.value, '$path$segment');
        }
      }
    }

    visit(props, '');
  }

  /// Disposes a node and, through parent-scoped ownership, its subtree.
  /// [releaseDiagnostics] is false for a node that never committed, whose
  /// cyclic diagnostic entries may still belong to committed nodes.
  void _disposeNode(
    MutableComponentNode<T> node, {
    bool releaseDiagnostics = true,
  }) {
    if (node.disposed) {
      return;
    }
    final _NodeRecord<T>? record = _records.remove(node);
    _retiringNodes.remove(node);
    _truncatedParents.remove(node);
    if (record == null) return;
    final List<MutableComponentNode<T>> children = List.of(
      record.childEdges.values,
    );
    record.childEdges.clear();
    record.binderUnsubscribe?.call();
    record.binderUnsubscribe = null;
    record.binder?.dispose();
    if (identical(_nodesByEdge[record.edgeKey], node)) {
      _nodesByEdge.remove(record.edgeKey);
    }
    final Set<MutableComponentNode<T>>? byId =
        _nodesByComponentId[node.componentId];
    if (byId != null) {
      byId.remove(node);
      if (byId.isEmpty) {
        _nodesByComponentId.remove(node.componentId);
      }
    }
    for (final String pendingId in record.registeredPendingChildIds) {
      final Set<MutableComponentNode<T>>? waiting = _pendingParents[pendingId];
      if (waiting != null) {
        waiting.remove(node);
        if (waiting.isEmpty) {
          _pendingParents.remove(pendingId);
        }
      }
    }
    if (releaseDiagnostics && node.state == NodeState.cyclic) {
      // Replacements are committed before retired nodes are disposed. Any
      // live cyclic stand-in for the same (componentId, dataPath) still
      // represents the old condition; retiring a cyclic node must not erase
      // the shared key while another cyclic node for that scope remains.
      final bool stillCyclic =
          byId != null &&
          byId.any(
            (n) => n.state == NodeState.cyclic && n.dataPath == node.dataPath,
          );
      if (!stillCyclic &&
          identical(
            _dispatchedErrors[(node.componentId, node.dataPath)],
            record.diagnosticCodes,
          )) {
        _clearDispatched(node.componentId, node.dataPath);
      }
    }
    for (final child in children) {
      _disposeNode(child, releaseDiagnostics: releaseDiagnostics);
    }
    node.dispose();
  }
}

final _simplePropertyName = RegExp(r'^[a-zA-Z_][a-zA-Z_0-9]*$');

const _idPartEscapes = {
  '~': '~0',
  '#': '~1',
  '[': '~2',
  ']': '~3',
  '>': '~4',
  '@': '~5',
};

/// Escapes id parts in one pass so literal suffixes and scopes cannot collide
/// with composed ids.
String _escapeIdPart(String part) => part.replaceAllMapped(
  RegExp(r'[~#\[\]>@]'),
  (match) => _idPartEscapes[match[0]]!,
);

String _instanceIdFor(String componentId, String dataPath, int occurrence) {
  String trimmed = dataPath.replaceAll(RegExp(r'/+$'), '');
  if (trimmed.isEmpty) {
    trimmed = _rootDataPath;
  }
  final String base = dataPath == _rootDataPath
      ? _escapeIdPart(componentId)
      : '${_escapeIdPart(componentId)}-[${_escapeIdPart(trimmed)}]';
  return occurrence > 1 ? '$base#$occurrence' : base;
}

/// Returns `prev` whenever `next` is structurally identical to it, so
/// unchanged props keep reference identity across rebuilds. Mounted nodes,
/// actions and opaque values retain identity; bindings and scoped references
/// compare by value. Changed containers are detached and made unmodifiable.
/// Binding wrappers already contain snapshots, so they are not traversed.
Object? _stabilize(Object? prev, Object? next) {
  if (sameValue(prev, next)) {
    return prev;
  }
  if (next is List) {
    final List<Object?>? previous = prev is List ? prev : null;
    bool allSame = previous != null && previous.length == next.length;
    final out = List<Object?>.generate(next.length, (index) {
      final bool hadValue = previous != null && index < previous.length;
      final Object? oldValue = hadValue ? previous[index] : null;
      final Object? stabilized = _stabilize(oldValue, next[index]);
      if (!hadValue || !sameValue(stabilized, oldValue)) {
        allSame = false;
      }
      return stabilized;
    });
    return allSame ? prev : UnmodifiableListView(out);
  }
  if (next is Map) {
    final Map<Object?, Object?>? previous = prev is Map ? prev : null;
    bool allSame = previous != null && previous.length == next.length;
    final out = <String, Object?>{};
    for (final MapEntry<Object?, Object?> entry in next.entries) {
      final key = entry.key as String;
      final Object? oldValue = previous?[key];
      final Object? stabilized = _stabilize(oldValue, entry.value);
      out[key] = stabilized;
      if (previous == null ||
          !previous.containsKey(key) ||
          !sameValue(stabilized, oldValue)) {
        allSame = false;
      }
    }
    return allSame ? prev : UnmodifiableMapView(out);
  }
  return next;
}
