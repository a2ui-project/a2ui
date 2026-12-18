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

import 'package:meta/meta.dart';

import '../validation/component_graph.dart';
import '../validation/component_refs.dart';

/// Largest exact integer representable on both Dart VM (64-bit) and web
/// (IEEE-754 double). Exceeding this marks the bound as overflowed so
/// [ComponentGraphBound.admits] falls back to the full graph check.
const int _maxSafeExpandedSize = 9007199254740991;

/// What a check found about a surface's component graph, which had no
/// self-reference and no cycle: the references each component holds, and an
/// upper bound on the longest chain of references below each.
///
/// The bound is what lets a batch be checked without walking the whole
/// graph again. A cycle the batch makes passes through one of its
/// components, and only the chains through its components grow, so only
/// those components and the ones above them are revisited.
@internal
class ComponentGraphBound {
  ComponentGraphBound._();

  /// The bound of a graph [checkComponentGraph] passed, holding each id of
  /// [graph] with its type and the map its references are read from through
  /// [refFields].
  factory ComponentGraphBound.of(
    Map<String, (String, Map<String, Object?>)> graph,
    Map<String, ComponentRefFields> refFields,
  ) {
    final bound = ComponentGraphBound._();
    for (final MapEntry(key: String id, value: (String type, source))
        in graph.entries) {
      bound._setChildren(id, type, source, refFields);
    }
    // Children before parents, which ends since the graph has no cycle. A
    // component waits on the stack until its children have their heights and
    // expanded subtree sizes.
    for (final String start in graph.keys) {
      if (bound._heights.containsKey(start)) continue;
      final stack =
          <({String id, int childIndex, int height, int expandedSize})>[
            (id: start, childIndex: 0, height: 0, expandedSize: 1),
          ];
      while (stack.isNotEmpty) {
        final ({String id, int childIndex, int height, int expandedSize})
        frame = stack.last;
        final List<String> children =
            bound._children[frame.id] ?? const <String>[];
        int childIndex = frame.childIndex;
        int height = frame.height;
        int expandedSize = frame.expandedSize;
        var ready = true;
        while (childIndex < children.length) {
          final String child = children[childIndex];
          childIndex++;
          if (!graph.containsKey(child)) {
            if (expandedSize >= _maxSafeExpandedSize) {
              bound._expandedSizeOverflowed = true;
            } else {
              expandedSize += 1;
            }
            continue;
          }
          final int? below = bound._heights[child];
          if (below == null) {
            stack[stack.length - 1] = (
              id: frame.id,
              childIndex: childIndex - 1,
              height: height,
              expandedSize: expandedSize,
            );
            stack.add((id: child, childIndex: 0, height: 0, expandedSize: 1));
            ready = false;
            break;
          }
          if (below >= height) height = below + 1;
          final int childSize = bound._expandedSizes[child] ?? 1;
          if (childSize > _maxSafeExpandedSize - expandedSize) {
            bound._expandedSizeOverflowed = true;
            expandedSize = _maxSafeExpandedSize;
          } else {
            expandedSize += childSize;
          }
        }
        if (!ready) continue;
        bound._heights[frame.id] = height;
        if (height > bound._maxHeight) bound._maxHeight = height;
        bound._expandedSizes[frame.id] = expandedSize;
        if (expandedSize > bound._maxExpandedSize) {
          bound._maxExpandedSize = expandedSize;
        }
        stack.removeLast();
      }
    }
    return bound;
  }

  /// The ids each component references, held or not, in order.
  final Map<String, List<String>> _children = {};

  /// The components that reference each id, held or not.
  final Map<String, Set<String>> _parents = {};

  /// Reference multiplicity from each parent to each child id.
  final Map<String, Map<String, int>> _parentMultiplicity = {};

  /// For each component, at least the number of references in the longest
  /// chain below it.
  final Map<String, int> _heights = {};

  /// At least the largest of [_heights].
  int _maxHeight = 0;

  /// For each component, an upper bound on its expanded subtree node count.
  final Map<String, int> _expandedSizes = {};

  /// At least the largest of [_expandedSizes].
  int _maxExpandedSize = 0;

  /// True when an expanded size exceeded [_maxSafeExpandedSize] during
  /// construction, forcing [admits] to fall back to the full graph check.
  bool _expandedSizeOverflowed = false;

  /// The reference fields each type's references were read through.
  final Map<String, ComponentRefFields?> _fields = {};

  /// The components that reference [id], held or not, in the graph this
  /// bound describes.
  Iterable<String> parentsOf(String id) => _parents[id] ?? const <String>{};

  void _setChildren(
    String id,
    String type,
    Map<String, Object?> source,
    Map<String, ComponentRefFields> refFields,
  ) {
    for (final String child in _children[id] ?? const <String>[]) {
      _parents[child]?.remove(id);
      _parentMultiplicity[child]?.remove(id);
    }
    final children = <String>[];
    for (final ComponentReference reference in componentReferences(
      source,
      refFields[type],
    )) {
      final String child = reference.id;
      children.add(child);
      (_parents[child] ??= <String>{}).add(id);
      final Map<String, int> counts = _parentMultiplicity[child] ??= {};
      counts[id] = (counts[id] ?? 0) + 1;
    }
    _children[id] = children;
    _fields[type] = refFields[type];
  }

  /// Whether the graph with [batch] applied has no self-reference, no cycle,
  /// no chain of more than [limit] references, and no expanded subtree larger
  /// than [maxExpandedNodes], which holds if this bound shows it, updating the
  /// bound to that graph.
  ///
  /// [batch] holds each id with its type and the map its references are
  /// read from through [refFields], and [held] tells whether the graph
  /// holds an id before the batch. False means the bound cannot show it,
  /// not that the graph fails, and leaves the bound unusable.
  bool admits(
    Map<String, (String, Map<String, Object?>)> batch,
    Map<String, ComponentRefFields> refFields,
    int limit,
    bool Function(String id) held, {
    int maxExpandedNodes = maxExpandedComponentNodes,
  }) {
    if (_maxHeight > limit) return false;
    for (final MapEntry(key: String type, value: ComponentRefFields? fields)
        in _fields.entries) {
      if (!identical(refFields[type], fields)) return false;
    }
    bool holds(String id) => batch.containsKey(id) || held(id);

    for (final MapEntry(key: String id, value: (String type, source))
        in batch.entries) {
      _setChildren(id, type, source, refFields);
      if ((_children[id] ?? const <String>[]).contains(id)) return false;
    }
    // Raises the bound of each component above one whose bound rose, until
    // none rises. A cycle would raise its bounds past any limit.
    final rising = ListQueue<String>();
    for (final String id in batch.keys) {
      var height = 0;
      for (final String child in _children[id] ?? const <String>[]) {
        final int below = _heights[child] ?? 0;
        if (holds(child) && below >= height) height = below + 1;
      }
      _heights[id] = height;
      rising.add(id);
    }
    while (rising.isNotEmpty) {
      final String id = rising.removeFirst();
      final int height = _heights[id] ?? 0;
      if (height > limit) return false;
      if (height > _maxHeight) _maxHeight = height;
      for (final String parent in _parents[id] ?? const <String>{}) {
        if ((_heights[parent] ?? 0) <= height) {
          _heights[parent] = height + 1;
          rising.add(parent);
        }
      }
    }
    return _admitsExpandedSizes(batch, holds, maxExpandedNodes);
  }

  bool _addPendingDelta(
    Map<String, int> pendingDelta,
    String parent,
    int delta,
    int mult,
    int maxExpandedNodes,
  ) {
    if (delta > maxExpandedNodes ~/ mult) return false;
    final int contribution = delta * mult;
    final int existing = pendingDelta[parent] ?? 0;
    if (contribution > maxExpandedNodes - existing) return false;
    pendingDelta[parent] = existing + contribution;
    return true;
  }

  /// Updates expanded subtree size upper bounds for [batch] and propagates only
  /// positive deltas upward in ascending height order (O(1) per ancestor edge,
  /// avoiding O(degree) sibling re-summation when streaming children one by
  /// one).
  bool _admitsExpandedSizes(
    Map<String, (String, Map<String, Object?>)> batch,
    bool Function(String id) holds,
    int maxExpandedNodes,
  ) {
    if (maxExpandedNodes < 1) return false;
    if (_expandedSizeOverflowed || _maxExpandedSize > maxExpandedNodes) {
      return false;
    }

    final List<String> batchOrdered = batch.keys.toList()
      ..sort((a, b) => (_heights[a] ?? 0).compareTo(_heights[b] ?? 0));
    final pendingDelta = <String, int>{};

    for (final id in batchOrdered) {
      final int prev = _expandedSizes[id] ?? 1;
      var size = 1;
      for (final String child in _children[id] ?? const <String>[]) {
        final int childSize = holds(child) ? (_expandedSizes[child] ?? 1) : 1;
        if (childSize > maxExpandedNodes - size) return false;
        size += childSize;
      }
      _expandedSizes[id] = size;
      if (size > _maxExpandedSize) _maxExpandedSize = size;

      final int delta = size - prev;
      if (delta > 0) {
        final Map<String, int>? parents = _parentMultiplicity[id];
        if (parents != null) {
          for (final MapEntry(key: String parent, value: int mult)
              in parents.entries) {
            if (!batch.containsKey(parent) &&
                !_addPendingDelta(
                  pendingDelta,
                  parent,
                  delta,
                  mult,
                  maxExpandedNodes,
                )) {
              return false;
            }
          }
        }
      }
    }

    if (pendingDelta.isEmpty) return true;

    final affected = Set<String>.of(pendingDelta.keys);
    final queue = List<String>.of(pendingDelta.keys);
    for (var i = 0; i < queue.length; i++) {
      for (final String parent in _parents[queue[i]] ?? const <String>{}) {
        if (affected.add(parent)) {
          queue.add(parent);
        }
      }
    }

    final List<String> ordered = affected.toList()
      ..sort((a, b) => (_heights[a] ?? 0).compareTo(_heights[b] ?? 0));
    for (final id in ordered) {
      final int delta = pendingDelta[id] ?? 0;
      if (delta <= 0) continue;
      final int current = _expandedSizes[id] ?? 1;
      if (delta > maxExpandedNodes - current) return false;
      final int updated = current + delta;
      _expandedSizes[id] = updated;
      if (updated > _maxExpandedSize) _maxExpandedSize = updated;
      final Map<String, int>? parents = _parentMultiplicity[id];
      if (parents != null) {
        for (final MapEntry(key: String parent, value: int mult)
            in parents.entries) {
          if (!_addPendingDelta(
            pendingDelta,
            parent,
            delta,
            mult,
            maxExpandedNodes,
          )) {
            return false;
          }
        }
      }
    }
    return true;
  }
}
