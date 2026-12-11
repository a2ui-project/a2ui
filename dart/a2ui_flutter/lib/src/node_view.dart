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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:material_ui/material_ui.dart';

import 'component_implementation.dart';
import 'component_props.dart';
import 'signal_state.dart';
import 'surface_scope.dart';

/// Renders one [ComponentNode] and rebuilds when the node's own props change.
///
/// A resolved node renders through its implementation's builder, under the
/// semantics its `accessibility` attributes give. A pending, unknown-type or
/// cyclic node renders nothing: the resolver has already reported unknown
/// types and cycles to the surface, and a pending node is replaced in place
/// when its component arrives.
class NodeView extends StatefulWidget {
  /// Creates a view of [node], keyed by its instance id.
  NodeView(this.node) : super(key: NodeKey(node.instanceId));

  /// The node to render.
  final ComponentNode<ComponentImplementation> node;

  @override
  State<NodeView> createState() => _NodeViewState();
}

class _NodeViewState extends State<NodeView> with SignalState {
  late void Function() _unsubscribeProps;
  final List<void Function()> _accessibilityUnsubscribes = [];
  void Function()? _disposeBuildEffect;

  void _subscribe() {
    _unsubscribeProps = listenAfterFirst(widget.node.props, (_) {
      _subscribeAccessibility();
      signalChanged();
    });
    _subscribeAccessibility();
  }

  void _unsubscribe() {
    _unsubscribeProps();
    _disposeBuildEffect?.call();
    _disposeBuildEffect = null;
  }

  void _subscribeAccessibility() {
    _unsubscribeAccessibility();
    final ComponentContext? componentContext = widget.node.context;
    if (componentContext == null) return;
    // Reads the surface from the node's context rather than the ambient
    // [SurfaceScope]: a props change can arrive while this element is
    // deactivated, when an ancestor lookup is not allowed.
    final props = ComponentProps(widget.node.props.peek());
    final Object? attributes = _readAccessibilityAttributes(widget.node, props);
    if (attributes is! Map) return;
    for (final Object? raw in attributes.values) {
      final Object? unwrapped = ComponentProps.unwrap(raw);
      if (unwrapped is Map) {
        _accessibilityUnsubscribes.add(
          listenAfterFirst(
            componentContext.dataContext.resolveSignal(unwrapped),
            (_) => signalChanged(),
          ),
        );
      }
    }
  }

  void _unsubscribeAccessibility() {
    for (final void Function() dispose in _accessibilityUnsubscribes) {
      dispose();
    }
    _accessibilityUnsubscribes.clear();
  }

  @override
  void initState() {
    super.initState();
    _subscribe();
  }

  @override
  void didUpdateWidget(NodeView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.node, widget.node)) {
      _unsubscribeAccessibility();
      _unsubscribe();
      _subscribe();
    }
  }

  @override
  void dispose() {
    _unsubscribeAccessibility();
    _unsubscribe();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _disposeBuildEffect?.call();
    _disposeBuildEffect = null;
    final ComponentNode<ComponentImplementation> node = widget.node;
    if (node.state != NodeState.resolved) {
      return const SizedBox.shrink();
    }
    late final Widget built;
    var isInitialBuild = true;
    _disposeBuildEffect = effect(() {
      if (isInitialBuild) {
        built = _buildResolved(context, node);
        isInitialBuild = false;
      } else {
        signalChanged();
      }
    });
    return built;
  }
}

/// Builds a resolved [node] through its implementation, in a [Semantics]
/// with the component's `accessibility` label and description, and a live
/// region when its `live` is `polite` or `assertive`. When its `hidden` is
/// true, the component and its whole subtree are excluded from semantics.
/// The semantics widgets are there even without the attributes, so adding
/// one later keeps the subtree's state.
Widget _buildResolved(
  BuildContext context,
  ComponentNode<ComponentImplementation> node,
) {
  final props = ComponentProps(node.props.peek());
  final Object? attributes = _readAccessibilityAttributes(
    node,
    props,
    surface: SurfaceScope.maybeOf(context),
  );
  final String? label = _readAccessibilityString(node, attributes, 'label');
  final String? description = _readAccessibilityString(
    node,
    attributes,
    'description',
  );
  // Null rather than false, so a node that is not live adds no flag.
  final bool? live = switch (_readAccessibilityString(
    node,
    attributes,
    'live',
  )) {
    'polite' || 'assertive' => true,
    _ => null,
  };
  final bool hidden = _readAccessibilityBool(node, attributes, 'hidden');
  return ExcludeSemantics(
    excluding: hidden,
    child: Semantics(
      container: label != null || description != null || live != null || hidden,
      label: label,
      hint: description,
      liveRegion: live,
      hidden: hidden ? true : null,
      // A type or catalog change keeps the instance id, so the implementation
      // keys the subtree.
      child: KeyedSubtree(
        key: ObjectKey(node.impl),
        child: node.impl!.builder(context, node, props, NodeView.new),
      ),
    ),
  );
}

bool _isAtLeastV10(
  ComponentNode<ComponentImplementation> node, {
  SurfaceModel<ComponentImplementation>? surface,
}) {
  final SurfaceModel<ComponentApi>? effectiveSurface =
      surface ?? node.context?.surface;
  if (effectiveSurface != null) {
    final String? rawVersion = effectiveSurface.protocolVersion;
    if (rawVersion != null) {
      return isVersionAtLeast(rawVersion, '1.0');
    }
    final A2uiProtocolVersion? version =
        effectiveSurface.defaultCatalog?.protocolVersion;
    if (version != null) {
      return version.isAtLeast(A2uiProtocolVersion.v1_0);
    }
  }
  return false;
}

Object? _readAccessibilityAttributes(
  ComponentNode<ComponentImplementation> node,
  ComponentProps props, {
  SurfaceModel<ComponentImplementation>? surface,
}) {
  final Object? prefixed = props.value('@accessibility');
  if (prefixed != null) return prefixed;
  if (_isAtLeastV10(node, surface: surface)) return null;
  return props.value('accessibility');
}

Object? _resolveAccessibilityValue(
  ComponentNode<ComponentImplementation> node,
  Object? raw,
) {
  final Object? unwrapped = ComponentProps.unwrap(raw);
  final ComponentContext? context = node.context;
  if (unwrapped is Map && context != null) {
    return context.dataContext.resolveDynamicValue(unwrapped);
  }
  return unwrapped;
}

String? _readAccessibilityString(
  ComponentNode<ComponentImplementation> node,
  Object? attributes,
  String key,
) {
  if (attributes is! Map) return null;
  final String? text = ComponentProps.asString(
    _resolveAccessibilityValue(node, attributes[key]),
  );
  return text == null || text.isEmpty ? null : text;
}

bool _readAccessibilityBool(
  ComponentNode<ComponentImplementation> node,
  Object? attributes,
  String key,
) {
  if (attributes is! Map) return false;
  return ComponentProps.asBoolean(
        _resolveAccessibilityValue(node, attributes[key]),
      ) ??
      false;
}
