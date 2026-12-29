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
import 'package:flutter/widgets.dart';

import 'component_implementation.dart';

/// Builds a child of the component being built, or returns null when it
/// renders nothing.
typedef ChildOrNullBuilder = Widget? Function(
  BuildContext context,
  ComponentNode<ComponentImplementation> child,
);

/// Gives the component builder below it, and the widgets that builder
/// returns, the [buildChildOrNull] of its node.
class ChildSlotsScope extends InheritedWidget {
  const ChildSlotsScope({
    super.key,
    required this.buildChildOrNull,
    required super.child,
  });

  final ChildOrNullBuilder buildChildOrNull;

  // A new callback only ever comes with a rebuild of the subtree below.
  @override
  bool updateShouldNotify(ChildSlotsScope oldWidget) => false;
}

/// Builds [child] as `buildChild` would, or returns null when it renders
/// nothing: it has not resolved, and the surface's fallback for it is
/// missing or returns null.
///
/// A container that gives each child a widget of its own, such as a slot in
/// a `Row`, lays out only the non-null results, so a child that renders
/// nothing gets no slot, gap or flex share, while a fallback takes a slot
/// like any other child:
///
/// ```dart
/// Row(
///   children: [
///     for (final child in props.children('children'))
///       ?buildChildOrNull(context, child),
///   ],
/// )
/// ```
///
/// [context] is the builder's context or one below it in the widgets the
/// builder returns. The result is the adapter's own widget for [child], so a
/// container that wraps each child wraps the result. A fallback is built
/// here, once, with [context].
Widget? buildChildOrNull(
  BuildContext context,
  ComponentNode<ComponentImplementation> child,
) {
  final ChildSlotsScope? scope = context
      .getInheritedWidgetOfExactType<ChildSlotsScope>();
  if (scope == null) {
    throw FlutterError(
      'buildChildOrNull was called outside a component builder.\n'
      'Call it with the context a ComponentWidgetBuilder receives, or a '
      'context below it in the widgets the builder returns.',
    );
  }
  return scope.buildChildOrNull(context, child);
}
