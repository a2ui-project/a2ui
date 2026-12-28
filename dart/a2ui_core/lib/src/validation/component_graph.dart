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

import 'package:meta/meta.dart';

import '../core/catalog.dart';
import '../core/messages.dart';
import '../primitives/errors.dart';
import '../primitives/protocol_version.dart';
import 'component_refs.dart';
import 'validation_config.dart';

/// The id every surface's component tree is rooted at unless a
/// `ValidationConfig.rootId` or `SurfaceModel.rootId` says otherwise.
const String _rootComponentId = 'root';

/// The deepest component chain a surface may declare.
@internal
const int maxComponentDepth = 50;

/// The maximum expanded component tree node count permitted during topology
/// validation and node resolution.
const int maxExpandedComponentNodes = 10000;

/// The most arguments a single function call may pass.
///
/// Checked when a payload is validated and again when a call is evaluated,
/// matching the other SDKs' `MAX_FUNCTION_CALL_ARGS`.
const int maxFunctionCallArgs = 1000;

/// The parent type that stands for the surface itself in `allowedParents`.
const String _surfaceParent = 'Surface';

/// One component type's composition constraints, from its catalog entry.
///
/// A null list allows any type.
typedef CompositionRule = ({
  List<String>? allowedParents,
  List<String>? allowedChildren,
});

/// The composition constraints [catalog] declares, keyed by component type.
///
/// Types declaring neither `allowedParents` nor `allowedChildren` are left
/// out.
Map<String, CompositionRule> extractCompositionRules(Catalog catalog) => {
  for (final MapEntry<String, ComponentApi> entry in catalog.components.entries)
    if (entry.value.allowedParents != null ||
        entry.value.allowedChildren != null)
      entry.key: (
        allowedParents: entry.value.allowedParents,
        allowedChildren: entry.value.allowedChildren,
      ),
};

/// Converts a [ComponentReference.field], such as `children[2]` or
/// `groups[0].children[0]`, into a JSON Pointer relative to the component,
/// such as `/children/2`.
String referencePointer(String field) => [
  for (final String segment
      in field
          .replaceAllMapped(RegExp(r'\[(\d+)\]'), (m) => '.${m[1]}')
          .split('.'))
    if (segment.isNotEmpty)
      '/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}',
].join();

/// Checks every parent-child edge among [components] and [existing] against
/// [rules].
///
/// [components] are the components the current message carries and
/// [existing] the ones the surface already holds that the message does not
/// replace. The component with id [rootId] has the surface as its implicit
/// parent, which `allowedParents` names `Surface`. An edge whose child is in
/// neither list is skipped: its type is unknown, and a later payload is
/// checked when it arrives.
///
/// An error for an edge whose parent is in [components] carries a JSON
/// Pointer into the message, such as `/components/0/children/1` for the
/// offending reference or `/components/0` for a root the surface may not
/// hold. When the parent is in [existing], nothing in the message holds the
/// reference, so the error carries no path.
///
/// Throws [A2uiValidationError] with code `UNALLOWED_PARENT` or
/// `UNALLOWED_CHILD`, carrying [surfaceId].
void checkCompositionConstraints(
  List<Map<String, Object?>> components,
  Map<String, ComponentRefFields> refFields,
  Map<String, CompositionRule> rules, {
  Iterable<Map<String, Object?>> existing = const [],
  String rootId = _rootComponentId,
  String? surfaceId,
}) {
  if (rules.isEmpty) return;
  final types = <String, String>{
    for (final component in components.followedBy(existing))
      if ((component['id'], component['component']) case (
        final String id,
        final String type,
      ))
        id: type,
  };
  final batchPointers = <String, String>{
    for (var i = 0; i < components.length; i++)
      if (components[i]['id'] case final String id) id: '/components/$i',
  };

  // [pointer] locates [component] in the message, or is null when the
  // component was already stored.
  void check(Map<String, Object?> component, String? pointer) {
    if (_componentViolation(
          component,
          refFields,
          rules,
          (String id) => types[id],
          rootId: rootId,
          pointer: pointer,
          childPointerOf: (String id) => batchPointers[id],
          surfaceId: surfaceId,
        )
        case final A2uiValidationError error) {
      throw error;
    }
  }

  for (var index = 0; index < components.length; index++) {
    check(components[index], '/components/$index');
  }
  for (final component in existing) {
    check(component, null);
  }
}

/// Whether [checkCompositionConstraints] would pass on the surface
/// [components] leave behind, checking only the edges they change.
///
/// This holds only when [checkCompositionConstraints] passed on the surface
/// before [components], under the same [rules]. [typeOf] gives the type of
/// each component the surface holds with [components] applied, and
/// [parentsOf] the components that reference an id there.
///
/// A component of [components] is checked against the surface and all of
/// its children, as [checkCompositionConstraints] checks it. A component
/// outside [components] that references one of them, which holds it, keeps
/// its other children, so its edge to each component of [components] it
/// holds is checked and the rest are not. Every other edge is unchanged and
/// passed before. A container holding many children, receiving one per
/// message, is then checked against one child per message rather than all
/// of them.
bool compositionHoldsAfter(
  List<Map<String, Object?>> components,
  Map<String, ComponentRefFields> refFields,
  Map<String, CompositionRule> rules, {
  required String? Function(String id) typeOf,
  required Iterable<String> Function(String id) parentsOf,
  String rootId = _rootComponentId,
}) {
  if (rules.isEmpty) return true;
  final ids = <String>{
    for (final component in components)
      if (component['id'] case final String id) id,
  };
  for (final component in components) {
    final A2uiValidationError? error = _componentViolation(
      component,
      refFields,
      rules,
      typeOf,
      rootId: rootId,
    );
    if (error != null) return false;
  }
  for (final id in ids) {
    final String? type = typeOf(id);
    if (type == null) continue;
    for (final String holder in parentsOf(id)) {
      if (ids.contains(holder)) continue;
      final String? holderType = typeOf(holder);
      if (holderType == null) continue;
      if (_edgeViolation(holder, holderType, id, type, rules) != null) {
        return false;
      }
    }
  }
  return true;
}

String _typeList(List<String> names) =>
    '[${names.map((name) => "'$name'").join(', ')}]';

/// The first composition error of [component]: the surface as the parent of
/// the root, then each of its references whose child [typeOf] knows, in
/// order. Null when there is none.
///
/// [pointer] locates [component] in the message, or is null when the
/// component was already stored.
A2uiValidationError? _componentViolation(
  Map<String, Object?> component,
  Map<String, ComponentRefFields> refFields,
  Map<String, CompositionRule> rules,
  String? Function(String id) typeOf, {
  required String rootId,
  String? pointer,
  String? Function(String id)? childPointerOf,
  String? surfaceId,
}) {
  final Object? id = component['id'];
  final Object? type = component['component'];
  if (id is! String || type is! String) return null;

  final List<String>? rootParents = rules[type]?.allowedParents;
  if (id == rootId &&
      rootParents != null &&
      !rootParents.contains(_surfaceParent)) {
    final msg =
        "Component '$id' ($type) cannot be placed under parent "
        "'$_surfaceParent' ($_surfaceParent). Allowed parents: "
        '${_typeList(rootParents)}.';
    return A2uiValidationError(
      msg,
      code: 'UNALLOWED_PARENT',
      path: pointer,
      surfaceId: surfaceId,
      errors: [
        if (pointer != null)
          A2uiErrorDetail(
            path: pointer,
            code: 'UNALLOWED_PARENT',
            message: msg,
            surfaceId: surfaceId,
          ),
      ],
    );
  }

  for (final ComponentReference reference in _referencesOf(
    component,
    refFields,
  )) {
    final String? childType = typeOf(reference.id);
    if (childType == null) continue;
    final String? edgePath = pointer == null
        ? null
        : '$pointer${referencePointer(reference.field)}';
    final String? childPath = childPointerOf?.call(reference.id);
    if (_edgeViolation(
          id,
          type,
          reference.id,
          childType,
          rules,
          path: edgePath,
          childPath: childPath,
          surfaceId: surfaceId,
        )
        case final A2uiValidationError error) {
      return error;
    }
  }
  return null;
}

/// The composition error of the edge from [parent] to [child], checking the
/// children [parentType] allows and then the parents [childType] allows.
/// Null when there is none.
A2uiValidationError? _edgeViolation(
  String parent,
  String parentType,
  String child,
  String childType,
  Map<String, CompositionRule> rules, {
  String? path,
  String? childPath,
  String? surfaceId,
}) {
  final List<String>? allowedChildren = rules[parentType]?.allowedChildren;
  if (allowedChildren != null && !allowedChildren.contains(childType)) {
    final msg =
        "Container '$parent' ($parentType) cannot contain child "
        "'$child' ($childType). Allowed children: "
        '${_typeList(allowedChildren)}.';
    return A2uiValidationError(
      msg,
      code: 'UNALLOWED_CHILD',
      path: path,
      surfaceId: surfaceId,
      errors: [
        if (path != null)
          A2uiErrorDetail(
            path: path,
            code: 'UNALLOWED_CHILD',
            message: msg,
            surfaceId: surfaceId,
          ),
      ],
    );
  }
  final List<String>? allowedParents = rules[childType]?.allowedParents;
  if (allowedParents != null && !allowedParents.contains(parentType)) {
    final String? resolvedPath = childPath ?? path;
    final msg =
        "Component '$child' ($childType) cannot be placed under "
        "parent '$parent' ($parentType). Allowed parents: "
        '${_typeList(allowedParents)}.';
    return A2uiValidationError(
      msg,
      code: 'UNALLOWED_PARENT',
      path: resolvedPath,
      surfaceId: surfaceId,
      errors: [
        if (resolvedPath != null)
          A2uiErrorDetail(
            path: resolvedPath,
            code: 'UNALLOWED_PARENT',
            message: msg,
            surfaceId: surfaceId,
          ),
      ],
    );
  }
  return null;
}

/// Matches a JSON Pointer as A2UI writes data-model paths, allowing the
/// leading slash to be omitted.
final RegExp _pathPattern = RegExp(
  r'^(?:(?:\/(?:[^~\/]|~[01])*)*|(?:[^~\/]|~[01])+(?:\/(?:[^~\/]|~[01])*)*)$',
);

/// Rejects a batch of components that names the same id twice, or names one
/// of [earlier], the ids of the earlier batches of the same message.
///
/// Throws [A2uiIntegrityError] for the first id that repeats.
void checkDuplicateComponentIds(
  Iterable<Map<String, Object?>> components, {
  Set<String> earlier = const {},
}) {
  final ids = <String>{};
  for (final component in components) {
    final Object? id = component['id'];
    if (id is! String) continue;
    if (earlier.contains(id) || !ids.add(id)) {
      throw A2uiIntegrityError(
        'Duplicate component ID: $id',
        componentIds: [id],
      );
    }
  }
}

/// Walks a surface's component graph for self-references, cycles and
/// over-deep chains, and returns the ids reachable from [rootId].
///
/// [ids] is every component on the surface and [referencesOf] the child
/// references each one holds. A reference to an id outside [ids] is skipped,
/// since dangling references are a separate check.
///
/// When [allowMissingRoot] is true every component is a starting point, and
/// the result holds every id. Otherwise the walk starts at [rootId], and the
/// components it does not reach are then walked on their own, so a cycle among
/// unreachable components is still found.
///
/// Throws [A2uiIntegrityError] for a self-reference or a cycle, and
/// [A2uiRecursionError] for a chain deeper than [maxDepth], which defaults to
/// [maxComponentDepth].
Set<String> detectComponentCycles(
  Set<String> ids,
  Iterable<ComponentReference> Function(String id) referencesOf, {
  required String rootId,
  bool allowMissingRoot = false,
  int? maxDepth,
}) {
  final int limit = maxDepth ?? maxComponentDepth;
  for (final id in ids) {
    for (final ComponentReference reference in referencesOf(id)) {
      if (reference.id == id) {
        throw A2uiIntegrityError(
          "Self-reference detected: Component '$id' references itself in "
          "field '${reference.field}'",
          componentIds: [id],
        );
      }
    }
  }

  final visited = <String>{};
  final onStack = <String>{};

  void visit(String id, int depth) {
    if (depth > limit) {
      throw A2uiRecursionError(
        'Global recursion limit exceeded: logical depth > $limit',
        cycle: onStack.toList(),
      );
    }
    visited.add(id);
    onStack.add(id);
    for (final ComponentReference reference in referencesOf(id)) {
      final String next = reference.id;
      if (!ids.contains(next)) continue;
      if (onStack.contains(next)) {
        throw A2uiIntegrityError(
          "Circular reference detected involving component '$next'",
          componentIds: [...onStack, next],
        );
      }
      if (!visited.contains(next)) visit(next, depth + 1);
    }
    onStack.remove(id);
  }

  final List<String> sorted = ids.toList()..sort();
  if (allowMissingRoot) {
    if (ids.contains(rootId)) visit(rootId, 0);
    for (final id in sorted) {
      if (!visited.contains(id)) visit(id, 0);
    }
    return visited;
  }

  if (ids.contains(rootId)) visit(rootId, 0);
  final reachable = Set<String>.of(visited);
  for (final id in sorted) {
    if (!visited.contains(id)) visit(id, 0);
  }
  return reachable;
}

/// Checks a surface's component graph against [config].
///
/// In order: the root, unless [ValidationConfig.allowMissingRoot]; references
/// that resolve, unless [ValidationConfig.allowDanglingReferences];
/// self-references, cycles and depth, always; components reachable from the
/// root, unless [ValidationConfig.allowOrphanComponents] or
/// [ValidationConfig.allowMissingRoot]; and the expanded component tree node
/// count, always. The root is [ValidationConfig.rootId], or [defaultRootId]
/// when that is null. An empty surface passes.
///
/// Throws [A2uiIntegrityError] for a missing root, a dangling reference, a
/// self-reference, a cycle, or an unreachable component; [A2uiRecursionError]
/// for an over-deep chain or an expanded node count above
/// [ValidationConfig.maxExpandedNodes]; and [RangeError] if
/// [ValidationConfig.maxExpandedNodes] is less than 1.
void checkComponentGraph(
  Set<String> ids,
  Iterable<ComponentReference> Function(String id) referencesOf,
  ValidationConfig config, {
  String defaultRootId = 'root',
}) {
  final int expandedLimit =
      config.maxExpandedNodes ?? maxExpandedComponentNodes;
  if (expandedLimit < 1) {
    throw RangeError.value(
      expandedLimit,
      'maxExpandedNodes',
      'must be a positive integer',
    );
  }
  if (ids.isEmpty) return;
  final String rootId = config.rootId ?? defaultRootId;

  if (!config.allowMissingRoot && !ids.contains(rootId)) {
    throw A2uiIntegrityError(
      "Missing root component: No component has id='$rootId'",
    );
  }

  if (!config.allowDanglingReferences) {
    for (final String id in ids.toList()..sort()) {
      for (final ComponentReference reference in referencesOf(id)) {
        if (!ids.contains(reference.id)) {
          throw A2uiIntegrityError(
            "Component '$id' references non-existent component "
            "'${reference.id}' in field '${reference.field}'",
            componentIds: [id, reference.id],
          );
        }
      }
    }
  }

  final Set<String> reachable = detectComponentCycles(
    ids,
    referencesOf,
    rootId: rootId,
    allowMissingRoot: config.allowMissingRoot,
    maxDepth: config.maxDepth,
  );

  if (!config.allowOrphanComponents && !config.allowMissingRoot) {
    final List<String> orphans = ids.difference(reachable).toList()..sort();
    if (orphans.isNotEmpty) {
      throw A2uiIntegrityError(
        "Component '${orphans.first}' is not reachable from '$rootId'",
        componentIds: orphans,
      );
    }
  }

  _checkExpandedNodeLimit(
    ids,
    referencesOf,
    rootId: rootId,
    allowMissingRoot: config.allowMissingRoot,
    maxExpandedNodes: expandedLimit,
  );
}

/// Computes memoized bottom-up expanded subtree node counts iteratively in
/// O(V + E) and throws [A2uiRecursionError] as soon as the expanded count
/// exceeds [maxExpandedNodes].
void _checkExpandedNodeLimit(
  Set<String> ids,
  Iterable<ComponentReference> Function(String id) referencesOf, {
  required String rootId,
  required bool allowMissingRoot,
  required int maxExpandedNodes,
}) {
  final limit = maxExpandedNodes;
  final memo = <String, int>{};

  void countSubtree(String startId) {
    if (memo.containsKey(startId)) return;
    final stack =
        <({String id, List<ComponentReference> refs, int index, int total})>[
          (
            id: startId,
            refs: referencesOf(startId).toList(),
            index: 0,
            total: 1,
          ),
        ];
    while (stack.isNotEmpty) {
      final ({String id, List<ComponentReference> refs, int index, int total})
      frame = stack.last;
      final List<ComponentReference> refs = frame.refs;
      int index = frame.index;
      int total = frame.total;
      var pushed = false;
      while (index < refs.length) {
        final String childId = refs[index].id;
        index++;
        final int childCount;
        if (ids.contains(childId)) {
          final int? cached = memo[childId];
          if (cached == null) {
            if (stack.length >= limit) {
              throw A2uiRecursionError(
                'Expanded component tree limit exceeded: node count > $limit',
              );
            }
            stack[stack.length - 1] = (
              id: frame.id,
              refs: refs,
              index: index - 1,
              total: total,
            );
            stack.add((
              id: childId,
              refs: referencesOf(childId).toList(),
              index: 0,
              total: 1,
            ));
            pushed = true;
            break;
          }
          childCount = cached;
        } else {
          childCount = 1;
        }
        if (childCount > limit - total) {
          throw A2uiRecursionError(
            'Expanded component tree limit exceeded: node count > $limit',
          );
        }
        total += childCount;
      }
      if (!pushed) {
        memo[frame.id] = total;
        stack.removeLast();
      }
    }
  }

  if (allowMissingRoot) {
    for (final id in ids) {
      countSubtree(id);
    }
  } else if (ids.contains(rootId)) {
    countSubtree(rootId);
  }
}

/// Whether [value] is a data-binding object in the v1.0 (`@path`) or
/// unprefixed (`path` without a `componentId` sibling) shape.
///
/// Mirrors `DataContext.isDataBinding`, which needs a context; this check
/// runs on a raw message before any surface or context exists.
bool _isDataBinding(
  Map<Object?, Object?> value, {
  required bool usesDirectives,
}) => usesDirectives
    ? value['@path'] is String
    : value['path'] is String && !value.containsKey('componentId');

/// Checks data-model paths and nesting depth anywhere inside a message body.
///
/// [grownFrom], if given, is an earlier form of [data] that passed this
/// check, such as a message that a stream has since extended. A list or map
/// in [data] that is identical to the one at the same place in [grownFrom]
/// is not checked again, so checking a message that grew costs what it
/// gained. Neither may have been changed since [grownFrom] was checked.
///
/// Throws [A2uiValidationError] for a malformed path and [A2uiRecursionError]
/// when nesting runs past its cap.
void checkPathsAndRecursion(
  Object? data, {
  A2uiProtocolVersion? version,
  Object? grownFrom,
}) {
  final bool usesDirectives = version != null
      ? version.isAtLeast(A2uiProtocolVersion.v1_0)
      : _inferUsesDirectives(data);

  // [before] is what [grownFrom] holds at the place of [node], or null.
  void traverse(
    Object? node,
    Object? before,
    int depth, {
    required bool inDataValue,
  }) {
    if (depth > maxComponentDepth) {
      throw A2uiRecursionError(
        'Global recursion limit exceeded: Depth > $maxComponentDepth',
      );
    }

    if (node is List) {
      if (identical(node, before)) return;
      final List<Object?>? items = before is List ? before : null;
      for (var i = 0; i < node.length; i++) {
        traverse(
          node[i],
          items != null && i < items.length ? items[i] : null,
          depth + 1,
          inDataValue: inDataValue,
        );
      }
      return;
    }

    if (node is! Map || identical(node, before)) return;
    final Map<Object?, Object?>? entries = before is Map ? before : null;

    if (inDataValue) {
      for (final MapEntry<Object?, Object?> entry in node.entries) {
        traverse(
          entry.value,
          entries?[entry.key],
          depth + 1,
          inDataValue: true,
        );
      }
      return;
    }

    final Map<Object?, Object?> object = node;

    final Object? udm = object['updateDataModel'];
    if (udm is Map && (object.length == 1 || object.containsKey('version'))) {
      final Object? udmPath = udm['path'];
      if (udmPath is String && !_pathPattern.hasMatch(udmPath)) {
        final msg = "Invalid path syntax: '$udmPath'";
        throw A2uiValidationError(
          msg,
          path: '/path',
          errors: [
            A2uiErrorDetail(path: '/path', code: 'invalid_value', message: msg),
          ],
        );
      }
      final Object? udmBefore = entries?['updateDataModel'];
      for (final MapEntry<Object?, Object?> entry in udm.entries) {
        traverse(
          entry.value,
          udmBefore is Map ? udmBefore[entry.key] : null,
          depth + 2,
          inDataValue: entry.key == 'value',
        );
      }
      return;
    }

    final Object? path = _isDataBinding(object, usesDirectives: usesDirectives)
        ? object[usesDirectives ? '@path' : 'path']
        : (object['path'] is String && object['componentId'] is String
              ? object['path']
              : null);
    if (path is String && !_pathPattern.hasMatch(path)) {
      throw A2uiValidationError("Invalid path syntax: '$path'");
    }

    for (final MapEntry<Object?, Object?> entry in object.entries) {
      traverse(entry.value, entries?[entry.key], depth + 1, inDataValue: false);
    }
  }

  if (data is UpdateDataModelMessage) {
    final String? udmPath = data.path;
    if (udmPath != null && !_pathPattern.hasMatch(udmPath)) {
      final msg = "Invalid path syntax: '$udmPath'";
      throw A2uiValidationError(
        msg,
        path: '/path',
        errors: [
          A2uiErrorDetail(path: '/path', code: 'invalid_value', message: msg),
        ],
      );
    }
    traverse(
      data.value,
      grownFrom is UpdateDataModelMessage ? grownFrom.value : null,
      2,
      inDataValue: true,
    );
    return;
  }

  if (data is AgentToRendererMessage) {
    traverse(
      data.toJson(),
      grownFrom is AgentToRendererMessage ? grownFrom.toJson() : grownFrom,
      0,
      inDataValue: false,
    );
    return;
  }

  traverse(data, grownFrom, 0, inDataValue: false);
}

bool _inferUsesDirectives(Object? data) {
  final Object? rawVersion = switch (data) {
    AgentToRendererMessage(:final String version) => version,
    Map() => data['version'],
    _ => null,
  };
  if (rawVersion is! String) return false;
  return A2uiProtocolVersion.tryParseSemVer(rawVersion)
          ?.isAtLeast(A2uiProtocolVersion.v1_0) ??
      false;
}

Iterable<ComponentReference> _referencesOf(
  Map<String, Object?> component,
  Map<String, ComponentRefFields> refFields,
) {
  final Object? type = component['component'];
  if (type is! String) return const <ComponentReference>[];
  return componentReferences(component, refFields[type]);
}
