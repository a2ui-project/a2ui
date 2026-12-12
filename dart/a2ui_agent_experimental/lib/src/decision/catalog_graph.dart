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

// ignore_for_file: experimental_member_use

import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import 'models.dart';

const Map<PropertyKind, SlotKind> _propertyKindToSlotKind = {
  PropertyKind.child: SlotKind.child,
  PropertyKind.childList: SlotKind.childList,
  PropertyKind.namedChildArray: SlotKind.namedChildArray,
  PropertyKind.action: SlotKind.action,
  PropertyKind.enumValue: SlotKind.staticEnum,
  PropertyKind.dataValue: SlotKind.dataValue,
  PropertyKind.literal: SlotKind.literalPrimitive,
  PropertyKind.structured: SlotKind.structured,
};

const Set<SlotKind> _containerSlotKinds = {
  SlotKind.child,
  SlotKind.childList,
  SlotKind.namedChildArray,
};

ComponentSlot _slotFromPropertyInfo(PropertyInfo info) => ComponentSlot(
  name: info.name,
  kind: _propertyKindToSlotKind[info.kind]!,
  required: info.required,
  valueType: info.valueType,
  isInteger: info.isInteger,
  enumValues: info.enumValues ?? const [],
  childIdKey: info.childIdKey,
  description: info.description ?? '',
);

ComponentNodeSpec _extractComponentSpec(
  CatalogSchemaInspector inspector,
  String compName,
) {
  final slots = <ComponentSlot>[
    for (final PropertyInfo info in inspector.componentPropertyInfos(compName))
      _slotFromPropertyInfo(info),
  ];
  return ComponentNodeSpec(
    name: compName,
    catalogId: inspector.catalogId,
    description: inspector.componentDescription(compName) ?? '',
    slots: slots,
    isContainer: slots.any(
      (ComponentSlot s) => _containerSlotKinds.contains(s.kind),
    ),
    hasActionSlot: slots.any((ComponentSlot s) => s.kind == SlotKind.action),
    allowedParents: inspector.allowedParents(compName),
    allowedChildren: inspector.allowedChildren(compName),
  );
}

/// Catalog-agnostic component decision graph built on [CatalogSchemaInspector].
@experimental
class CatalogDecisionGraph {
  CatalogDecisionGraph(
    Iterable<CatalogApi> catalogs, {
    String? defaultCatalogId,
  }) {
    final Map<String, CatalogSchemaInspector> inspectors =
        CatalogSchemaInspector.forCatalogs(catalogs);
    if (defaultCatalogId != null && !inspectors.containsKey(defaultCatalogId)) {
      final List<String> sorted = inspectors.keys.toList()..sort();
      throw A2uiValidationError(
        "defaultCatalogId '$defaultCatalogId' is not among the provided "
        'catalogs: $sorted.',
      );
    }
    this.catalogs = List<CatalogApi>.unmodifiable(catalogs);
    protocolVersion = inspectors.values.first.protocolVersion;
    surfaceCatalogId =
        defaultCatalogId ??
        (inspectors.length == 1 ? inspectors.keys.first : null);
    for (final MapEntry<String, CatalogSchemaInspector> entry
        in inspectors.entries) {
      for (final String compName in entry.value.componentNames()) {
        _componentsByKey[(entry.key, compName)] = _extractComponentSpec(
          entry.value,
          compName,
        );
      }
    }
  }

  /// The validated catalogs backing this decision graph.
  late final List<CatalogApi> catalogs;

  /// A2UI protocol version shared by [catalogs].
  late final A2uiProtocolVersion protocolVersion;

  /// Default catalog ID for single-catalog surfaces, explicit
  /// `defaultCatalogId` when supplied, or `null` when multiple catalogs are
  /// combined without one.
  late final String? surfaceCatalogId;

  final Map<ComponentKey, ComponentNodeSpec> _componentsByKey = {};

  /// Returns the [ComponentNodeSpec] for a bare component [name] against
  /// [surfaceCatalogId], or `null` when absent or no default catalog is set.
  ComponentNodeSpec? getComponent(String name) {
    final String? cid = surfaceCatalogId;
    if (cid == null) return null;
    return _componentsByKey[(cid, name)];
  }

  /// Returns the [ComponentNodeSpec] for qualified `(catalogId, name)`.
  ComponentNodeSpec? getComponentByKey(ComponentKey key) =>
      _componentsByKey[key];
}
