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

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import '../catalog_graph.dart';
import '../internal.dart';
import '../models.dart';
import '../payload_inspector.dart';
import '../runtime.dart';

/// Default minimum confidence for gated template selection.
@experimental
const double defaultMinConfidence = 0.65;

/// Default maximum question-candidate pairs per decision batch.
@experimental
const int defaultMaxPairs = 400;

/// Extension key for boolean visibility gates under `@metadata.extensions`.
@experimental
const String gateExtensionKey = 'a2ui_gate';

/// Extension key for mutually exclusive variants under `@metadata.extensions`.
@experimental
const String variantExtensionKey = 'a2ui_variant';

const int _defaultMaxValuesChars = 4000;
const String _arrayPayloadKey = 'items';
const String _truncatedSuffix = '... [truncated]';
const String _rootId = 'root';
const String _budgetExhaustedReason =
    'payload shared-reference redaction budget exhausted';
const List<String> _requiredSingleChildKeys = ['child', 'trigger', 'content'];

/// Boolean visibility gate attached to one template component.
@experimental
@immutable
final class GateSpec {
  const GateSpec({
    required this.componentId,
    required this.condition,
    this.threshold = 0.5,
  });

  final String componentId;
  final String condition;
  final double threshold;
}

/// One mutually exclusive component variant inside a [VariantGroupSpec].
@experimental
@immutable
final class VariantOption {
  const VariantOption({
    required this.componentId,
    required this.name,
    required this.description,
  });

  final String componentId;
  final String name;
  final String description;
}

/// Mutually exclusive named variants competing in one `choice` question.
@experimental
@immutable
final class VariantGroupSpec {
  VariantGroupSpec({
    required this.group,
    required this.prompt,
    required List<VariantOption> options,
    this.allowNone = false,
    this.minConfidence = 0.0,
  }) : options = List<VariantOption>.unmodifiable(options);

  final String group;
  final String prompt;
  final List<VariantOption> options;
  final bool allowNone;
  final double minConfidence;
}

void _upsertMappingComponents(
  Object? rawComps,
  Map<String, Map<String, Object?>> byId,
  List<Map<String, Object?>> anonymous,
) {
  if (rawComps is! List) return;
  for (final Object? comp in rawComps) {
    if (comp is! Map) continue;
    final Map<String, Object?> map = comp.cast<String, Object?>();
    final Object? cid = map['id'];
    if (cid is String) {
      byId[cid] = map;
    } else {
      anonymous.add(map);
    }
  }
}

/// Hand-authored A2UI v1.0 surface with optional gated regions and variants.
@experimental
@immutable
final class GatedTemplateSpec {
  GatedTemplateSpec({
    required this.id,
    required this.description,
    required List<Map<String, Object?>> components,
    this.catalogId,
    List<String> requiredPaths = const [],
    Map<String, Object?> defaultData = const {},
    this.sendDataModel = false,
  }) : components = List<Map<String, Object?>>.unmodifiable(components),
       requiredPaths = List<String>.unmodifiable(requiredPaths),
       defaultData = Map<String, Object?>.unmodifiable(defaultData) {
    if (id.trim().isEmpty) {
      throw ArgumentError('GatedTemplateSpec.id must be a non-empty string.');
    }
    if (id.trim() == 'none') {
      throw ArgumentError(
        "GatedTemplateSpec.id cannot be 'none' (reserved for abstention).",
      );
    }
  }

  /// Constructs a [GatedTemplateSpec] from v1.0 wire messages.
  ///
  /// Collects component maps from both `createSurface.components` and
  /// `updateComponents.components` (upserting by `id` in insertion order),
  /// reads `catalogId`, `dataModel`, and `sendDataModel` from `createSurface`,
  /// and rejects messages targeting mixed `surfaceId` values. Parse raw JSON
  /// messages with [AgentToRendererMessage.fromJson] first.
  factory GatedTemplateSpec.fromMessages({
    required String id,
    required String description,
    required Iterable<AgentToRendererMessage> messages,
    List<String> requiredPaths = const [],
  }) {
    final collector = _TemplateMessageCollector(id);
    for (final message in messages) {
      collector.add(message.toJson());
    }
    return GatedTemplateSpec(
      id: id,
      description: description,
      components: [...collector.byId.values, ...collector.anonymous],
      catalogId: collector.catalogId,
      requiredPaths: requiredPaths,
      defaultData: collector.defaultData,
      sendDataModel: collector.sendDataModel,
    );
  }

  final String id;
  final String description;
  final List<Map<String, Object?>> components;
  final String? catalogId;
  final List<String> requiredPaths;
  final Map<String, Object?> defaultData;
  final bool sendDataModel;
}

/// Accumulates template state from the JSON form of v1.0 wire messages for
/// [GatedTemplateSpec.fromMessages].
final class _TemplateMessageCollector {
  _TemplateMessageCollector(this.templateId);

  final String templateId;
  String? catalogId;
  final Map<String, Object?> defaultData = {};
  bool sendDataModel = false;
  final Set<String> _surfaceIds = {};
  final Map<String, Map<String, Object?>> byId = {};
  final List<Map<String, Object?>> anonymous = [];

  void add(Map<String, Object?> message) {
    _trackSurfaceIds(message);
    if (message['createSurface'] case final Map<Object?, Object?> create) {
      _addCreateSurface(create);
    }
    if (message['updateComponents'] case final Map<Object?, Object?> update) {
      _upsertMappingComponents(update['components'], byId, anonymous);
    }
  }

  void _trackSurfaceIds(Map<String, Object?> message) {
    for (final Object? op in message.values) {
      if (op is Map && op['surfaceId'] is String) {
        _surfaceIds.add(op['surfaceId']! as String);
      }
    }
    if (_surfaceIds.length > 1) {
      final List<String> sorted = _surfaceIds.toList()..sort();
      throw A2uiValidationError(
        "GatedTemplateSpec '$templateId': messages target multiple "
        'surfaceIds $sorted.',
      );
    }
  }

  void _addCreateSurface(Map<Object?, Object?> create) {
    if (create['catalogId'] case final String id when catalogId == null) {
      catalogId = id;
    }
    if (create['dataModel'] case final Map<Object?, Object?> dm) {
      defaultData.addAll(dm.cast<String, Object?>());
    }
    if (create['sendDataModel'] case final bool send) sendDataModel = send;
    _upsertMappingComponents(create['components'], byId, anonymous);
  }
}

/// Kind of decision recorded by a [GateDecisionRecord].
@experimental
enum GateDecisionKind {
  /// A boolean visibility gate on one component.
  gate('gate'),

  /// A choice among the options of a variant group.
  variant('variant');

  const GateDecisionKind(this.wireValue);

  final String wireValue;
}

/// Recorded outcome of one boolean gate or variant group decision.
@experimental
@immutable
final class GateDecisionRecord {
  GateDecisionRecord({
    required this.kind,
    required this.target,
    required this.chosen,
    required this.probability,
    List<String> keptComponentIds = const [],
    List<String> prunedComponentIds = const [],
  }) : keptComponentIds = List<String>.unmodifiable(keptComponentIds),
       prunedComponentIds = List<String>.unmodifiable(prunedComponentIds);

  final GateDecisionKind kind;
  final String target;
  final String chosen;
  final double probability;
  final List<String> keptComponentIds;
  final List<String> prunedComponentIds;
}

/// Outcome of evaluating and pruning a [GatedTemplateSpec].
@experimental
@immutable
final class GatedTemplateResult {
  GatedTemplateResult({
    List<AgentToRendererMessage> messages = const [],
    this.templateId,
    List<String> keptComponentIds = const [],
    List<String> prunedComponentIds = const [],
    List<GateDecisionRecord> decisions = const [],
    this.decisionCalls = 0,
    this.abstained = false,
    this.reason = '',
  }) : messages = List<AgentToRendererMessage>.unmodifiable(messages),
       keptComponentIds = List<String>.unmodifiable(keptComponentIds),
       prunedComponentIds = List<String>.unmodifiable(prunedComponentIds),
       decisions = List<GateDecisionRecord>.unmodifiable(decisions);

  final List<AgentToRendererMessage> messages;
  final String? templateId;
  final List<String> keptComponentIds;
  final List<String> prunedComponentIds;
  final List<GateDecisionRecord> decisions;
  final int decisionCalls;
  final bool abstained;
  final String reason;
}

Map<String, Object?> _getExtensions(Map<String, Object?> component) {
  final Object? metadata = component['@metadata'];
  if (metadata is! Map) return const {};
  final Object? extensions = metadata['extensions'];
  if (extensions is! Map) return const {};
  return extensions.cast<String, Object?>();
}

String _requireExtStr(
  String compId,
  String extKey,
  String fieldName,
  Object? raw,
) {
  if (raw is! String || raw.trim().isEmpty) {
    throw A2uiCatalogError(
      "Component '$compId' '$extKey.$fieldName' must be a non-empty string.",
    );
  }
  return raw.trim();
}

double _parseUnitDouble(
  String compId,
  String extKey,
  String fieldName,
  Object? raw,
) {
  if (raw is! num) {
    throw A2uiCatalogError(
      "Component '$compId' '$extKey.$fieldName' must be a number.",
    );
  }
  final double val = raw.toDouble();
  if (!val.isFinite || val < 0.0 || val > 1.0) {
    throw A2uiCatalogError(
      "Component '$compId' '$extKey.$fieldName' must be in [0.0, 1.0], "
      'got $val.',
    );
  }
  return val;
}

GateSpec _parseGateExtension(String compId, Object? raw) {
  if (raw is! Map) {
    throw A2uiCatalogError(
      "Component '$compId' has invalid '$gateExtensionKey' extension: "
      'expected a map.',
    );
  }
  final Map<String, Object?> map = raw.cast<String, Object?>();
  return GateSpec(
    componentId: compId,
    condition: _requireExtStr(
      compId,
      gateExtensionKey,
      'condition',
      map['condition'],
    ),
    threshold: _parseUnitDouble(
      compId,
      gateExtensionKey,
      'threshold',
      map['threshold'] ?? 0.5,
    ),
  );
}

void _mergeVariantGroupMeta(
  String group,
  String? prompt,
  bool allowNone,
  double minConf,
  Map<String, (String?, bool, double)> metaByGroup,
) {
  final (String?, bool, double)? prev = metaByGroup[group];
  if (prev == null) {
    metaByGroup[group] = (prompt, allowNone, minConf);
    return;
  }
  if (prev.$2 != allowNone) {
    throw A2uiCatalogError(
      "Variant group '$group' has conflicting 'allowNone' settings.",
    );
  }
  if (prev.$3 != minConf) {
    throw A2uiCatalogError(
      "Variant group '$group' has conflicting 'minConfidence' settings.",
    );
  }
  if (prev.$1 != null && prompt != null && prev.$1 != prompt) {
    throw A2uiCatalogError(
      "Variant group '$group' has conflicting 'prompt' settings.",
    );
  }
  if (prev.$1 == null && prompt != null) {
    metaByGroup[group] = (prompt, prev.$2, prev.$3);
  }
}

void _registerVariantOption(
  String compId,
  Object? raw,
  Map<String, List<VariantOption>> optionsByGroup,
  Map<String, (String?, bool, double)> metaByGroup,
) {
  if (raw is! Map) {
    throw A2uiCatalogError(
      "Component '$compId' has invalid '$variantExtensionKey' extension: "
      'expected a map.',
    );
  }
  final Map<String, Object?> map = raw.cast<String, Object?>();
  final String group = _requireExtStr(
    compId,
    variantExtensionKey,
    'group',
    map['group'],
  );
  final String name = _requireExtStr(
    compId,
    variantExtensionKey,
    'name',
    map['name'],
  );
  final String desc = _requireExtStr(
    compId,
    variantExtensionKey,
    'description',
    map['description'],
  );
  final Object? promptRaw = map['prompt'];
  if (promptRaw != null && (promptRaw is! String || promptRaw.trim().isEmpty)) {
    throw A2uiCatalogError(
      "Component '$compId' '$variantExtensionKey.prompt' must be a "
      'non-empty string when provided.',
    );
  }
  final Object allowNoneRaw = map['allowNone'] ?? false;
  if (allowNoneRaw is! bool) {
    throw A2uiCatalogError(
      "Component '$compId' '$variantExtensionKey.allowNone' must be a bool.",
    );
  }
  final double minConf = _parseUnitDouble(
    compId,
    variantExtensionKey,
    'minConfidence',
    map['minConfidence'] ?? 0.0,
  );
  final List<VariantOption> options = optionsByGroup.putIfAbsent(
    group,
    () => [],
  );
  if (options.any((VariantOption o) => o.name == name)) {
    throw A2uiCatalogError(
      "Duplicate variant name '$name' in variant group '$group'.",
    );
  }
  _mergeVariantGroupMeta(
    group,
    promptRaw is String ? promptRaw.trim() : null,
    allowNoneRaw,
    minConf,
    metaByGroup,
  );
  options.add(
    VariantOption(componentId: compId, name: name, description: desc),
  );
}

void _collectComponentGateOrVariant(
  String compId,
  Map<String, Object?> extensions,
  List<GateSpec> gates,
  Map<String, List<VariantOption>> optionsByGroup,
  Map<String, (String?, bool, double)> metaByGroup,
) {
  final bool hasGate = extensions.containsKey(gateExtensionKey);
  final bool hasVariant = extensions.containsKey(variantExtensionKey);
  if (!hasGate && !hasVariant) return;
  if (compId == _rootId) {
    throw A2uiCatalogError(
      "Root component '$_rootId' cannot carry '$gateExtensionKey' or "
      "'$variantExtensionKey'.",
    );
  }
  if (hasGate && hasVariant) {
    throw A2uiCatalogError(
      "Component '$compId' cannot declare both '$gateExtensionKey' and "
      "'$variantExtensionKey'.",
    );
  }
  if (hasGate) {
    gates.add(_parseGateExtension(compId, extensions[gateExtensionKey]));
  } else {
    _registerVariantOption(
      compId,
      extensions[variantExtensionKey],
      optionsByGroup,
      metaByGroup,
    );
  }
}

/// Extracts and validates all `a2ui_gate` and `a2ui_variant` declarations.
@experimental
(List<GateSpec>, List<VariantGroupSpec>) extractGatesAndVariants(
  List<Map<String, Object?>> components,
) {
  final seenIds = <String>{};
  final gates = <GateSpec>[];
  final optionsByGroup = <String, List<VariantOption>>{};
  final metaByGroup = <String, (String?, bool, double)>{};

  for (final comp in components) {
    final Object? rawId = comp['id'];
    if (rawId is! String || rawId.isEmpty) {
      throw A2uiCatalogError(
        "Every template component must have a string 'id'.",
      );
    }
    if (!seenIds.add(rawId)) {
      throw A2uiCatalogError("Duplicate component id '$rawId' in template.");
    }
    _collectComponentGateOrVariant(
      rawId,
      _getExtensions(comp),
      gates,
      optionsByGroup,
      metaByGroup,
    );
  }
  if (!seenIds.contains(_rootId)) {
    throw A2uiCatalogError(
      "Gated template must contain a '$_rootId' component.",
    );
  }
  final groups = <VariantGroupSpec>[];
  for (final MapEntry<String, List<VariantOption>> entry
      in optionsByGroup.entries) {
    final (String? prompt, bool allowNone, double minConf) =
        metaByGroup[entry.key]!;
    if (entry.value.length < 2 && !allowNone) {
      throw A2uiCatalogError(
        "Variant group '${entry.key}' must define at least 2 options unless "
        'allowNone is true.',
      );
    }
    groups.add(
      VariantGroupSpec(
        group: entry.key,
        prompt: prompt ?? "Select the best variant for '${entry.key}'.",
        options: entry.value,
        allowNone: allowNone,
        minConfidence: minConf,
      ),
    );
  }
  return (
    List<GateSpec>.unmodifiable(gates),
    List<VariantGroupSpec>.unmodifiable(groups),
  );
}

ComponentNodeSpec? _lookupNodeSpec(
  Map<String, Object?> comp,
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
) {
  if (graph == null) return null;
  final Object? compType = comp['component'];
  if (compType is! String) return null;
  final Object? compCid =
      comp['@catalogId'] ?? comp['catalogId'] ?? surfaceCatalogId;
  if (compCid is String && compCid.isNotEmpty) {
    final ComponentNodeSpec? spec = graph.getComponentByKey((
      compCid,
      compType,
    ));
    if (spec != null) return spec;
  }
  return graph.getComponent(compType);
}

List<String> _childrenSlotIds(Object? children) {
  if (children is List) {
    return [
      for (final Object? item in children)
        if (item is String) item,
    ];
  }
  if (children is Map && children['componentId'] is String) {
    return [children['componentId']! as String];
  }
  return const [];
}

List<String> _namedChildArrayIds(Object? items, String childKey) {
  if (items is! List) return const [];
  return [
    for (final Object? entry in items)
      if (entry is Map && entry[childKey] is String) entry[childKey]! as String,
  ];
}

List<String> _childIdsOf(
  Map<String, Object?> comp, {
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
}) {
  final ComponentNodeSpec? spec = _lookupNodeSpec(
    comp,
    graph,
    surfaceCatalogId,
  );
  if (spec != null) {
    final refs = <String>[];
    for (final ComponentSlot slot in spec.slots) {
      if (slot.kind == SlotKind.child) {
        if (comp[slot.name] case final String cid) refs.add(cid);
      } else if (slot.kind == SlotKind.childList) {
        refs.addAll(_childrenSlotIds(comp[slot.name]));
      } else if (slot.kind == SlotKind.namedChildArray) {
        refs.addAll(
          _namedChildArrayIds(comp[slot.name], slot.childIdKey ?? 'child'),
        );
      }
    }
    return refs;
  }
  return [
    for (final String key in _requiredSingleChildKeys)
      if (comp[key] case final String cid) cid,
    ..._childrenSlotIds(comp['children']),
    ..._namedChildArrayIds(comp['tabs'], 'child'),
  ];
}

bool _cleanChildrenSlot(
  Map<String, Object?> comp,
  Set<String> pruned, {
  String slotName = 'children',
  bool required = true,
}) {
  final Object? children = comp[slotName];
  if (children is List) {
    comp[slotName] = [
      for (final Object? cid in children)
        if (!(cid is String && pruned.contains(cid))) cid,
    ];
    return false;
  }
  if (children is Map &&
      children['componentId'] is String &&
      pruned.contains(children['componentId'])) {
    if (required) return true;
    comp.remove(slotName);
  }
  return false;
}

bool _cleanNamedChildArraySlot(
  Map<String, Object?> comp,
  Set<String> pruned, {
  String slotName = 'tabs',
  String childKey = 'child',
  bool required = true,
}) {
  final Object? items = comp[slotName];
  if (items is! List) return false;
  final List<Object?> remaining = [
    for (final Object? entry in items)
      if (!(entry is Map &&
          entry[childKey] is String &&
          pruned.contains(entry[childKey])))
        entry,
  ];
  if (remaining.isEmpty) {
    if (required) return true;
    comp.remove(slotName);
    return false;
  }
  comp[slotName] = remaining;
  return false;
}

bool _cleanSlotReference(
  Map<String, Object?> comp,
  ComponentSlot slot,
  Set<String> pruned,
) {
  if (slot.kind == SlotKind.child) {
    final Object? val = comp[slot.name];
    if (val is String && pruned.contains(val)) {
      if (slot.required) return true;
      comp.remove(slot.name);
    }
    return false;
  }
  if (slot.kind == SlotKind.childList) {
    return _cleanChildrenSlot(
      comp,
      pruned,
      slotName: slot.name,
      required: slot.required,
    );
  }
  if (slot.kind == SlotKind.namedChildArray) {
    return _cleanNamedChildArraySlot(
      comp,
      pruned,
      slotName: slot.name,
      childKey: slot.childIdKey ?? 'child',
      required: slot.required,
    );
  }
  return false;
}

bool _cleanParentReferences(
  Map<String, Object?> comp,
  Set<String> pruned, {
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
}) {
  final ComponentNodeSpec? spec = _lookupNodeSpec(
    comp,
    graph,
    surfaceCatalogId,
  );
  if (spec != null) {
    return spec.slots.any(
      (ComponentSlot slot) => _cleanSlotReference(comp, slot, pruned),
    );
  }
  for (final String key in _requiredSingleChildKeys) {
    final Object? val = comp[key];
    if (val is String && pruned.contains(val)) return true;
  }
  return _cleanChildrenSlot(comp, pruned) ||
      _cleanNamedChildArraySlot(comp, pruned);
}

void _stripGateMetadata(Map<String, Object?> comp) {
  final Object? metadata = comp['@metadata'];
  if (metadata is! Map<String, Object?>) return;
  final Object? extensions = metadata['extensions'];
  if (extensions is! Map<String, Object?>) return;
  extensions
    ..remove(gateExtensionKey)
    ..remove(variantExtensionKey);
  if (extensions.isEmpty) metadata.remove('extensions');
  if (metadata.isEmpty) comp.remove('@metadata');
}

void _cascadeUpwardPrune(
  List<Map<String, Object?>> copies,
  Set<String> pruned, {
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
}) {
  var changed = true;
  while (changed) {
    changed = false;
    for (final comp in copies) {
      final Object? compId = comp['id'];
      if (compId is! String || pruned.contains(compId)) continue;
      if (_cleanParentReferences(
        comp,
        pruned,
        graph: graph,
        surfaceCatalogId: surfaceCatalogId,
      )) {
        pruned.add(compId);
        changed = true;
      }
    }
  }
}

Set<String> _reachableFromRoot(
  Map<String, Map<String, Object?>> byId, {
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
}) {
  if (!byId.containsKey(_rootId)) return const <String>{};
  final reachable = <String>{_rootId};
  final queue = Queue<String>()..add(_rootId);
  while (queue.isNotEmpty) {
    final String cid = queue.removeFirst();
    for (final String childId in _childIdsOf(
      byId[cid]!,
      graph: graph,
      surfaceCatalogId: surfaceCatalogId,
    )) {
      if (byId.containsKey(childId) && reachable.add(childId)) {
        queue.add(childId);
      }
    }
  }
  return reachable;
}

/// Prunes [prunedIds], cascades upward/downward, and strips gate metadata.
@experimental
(List<Map<String, Object?>>, List<String>) pruneComponents(
  List<Map<String, Object?>> components,
  Iterable<String> prunedIds, {
  CatalogDecisionGraph? graph,
  String? surfaceCatalogId,
}) {
  final List<Map<String, Object?>> copies = [
    for (final Map<String, Object?> c in components)
      (deepCopyJson(c)! as Map).cast<String, Object?>(),
  ];
  final List<String> allIds = [
    for (final Map<String, Object?> c in copies)
      if (c['id'] case final String id) id,
  ];
  final Set<String> pruned = prunedIds.toSet();
  _cascadeUpwardPrune(
    copies,
    pruned,
    graph: graph,
    surfaceCatalogId: surfaceCatalogId,
  );
  if (pruned.contains(_rootId)) {
    return (const [], List<String>.unmodifiable(allIds));
  }
  final byId = <String, Map<String, Object?>>{
    for (final Map<String, Object?> c in copies)
      if (c['id'] case final String id when !pruned.contains(id)) id: c,
  };
  final Set<String> reachable = _reachableFromRoot(
    byId,
    graph: graph,
    surfaceCatalogId: surfaceCatalogId,
  );
  final surviving = <Map<String, Object?>>[];
  final finalPruned = <String>[];
  for (final comp in copies) {
    final compId = (comp['id'] ?? '').toString();
    if (reachable.contains(compId)) {
      _stripGateMetadata(comp);
      surviving.add(comp);
    } else {
      finalPruned.add(compId);
    }
  }
  return (surviving, List<String>.unmodifiable(finalPruned));
}

final class _PreparedTemplate {
  const _PreparedTemplate({
    required this.spec,
    required this.gates,
    required this.variants,
  });

  final GatedTemplateSpec spec;
  final List<GateSpec> gates;
  final List<VariantGroupSpec> variants;
}

/// Evaluates boolean region gates and named variants on A2UI v1.0 templates.
@experimental
class GatedTemplateEvaluator {
  GatedTemplateEvaluator(
    this._decisionModel, {
    required List<CatalogApi> transportCatalogs,
    List<GatedTemplateSpec> templates = const [],
    double minConfidence = defaultMinConfidence,
    this._maxPairs = defaultMaxPairs,
    this._maxValuesChars = _defaultMaxValuesChars,
    SecretFilter? isSecret,
  }) : _transportCatalogs = List<CatalogApi>.unmodifiable(transportCatalogs),
       _minConfidence = validateUnitInterval(
         minConfidence,
         name: 'minConfidence',
       ),
       _isSecret = composeSecretFilter(isSecret) {
    if (_transportCatalogs.isEmpty) {
      throw ArgumentError('transportCatalogs must be non-empty.');
    }
    if (_maxPairs < 1) {
      throw ArgumentError('maxPairs must be >= 1, got $_maxPairs.');
    }
    if (_maxValuesChars < 1) {
      throw ArgumentError(
        'maxValuesChars must be a positive integer, got $_maxValuesChars.',
      );
    }
    _catalogGraph = CatalogDecisionGraph(_transportCatalogs);
    if (_catalogGraph.protocolVersion != A2uiProtocolVersion.v1_0) {
      throw A2uiCatalogError(
        'GatedTemplateEvaluator requires v1.0 transport catalogs, got '
        "'${_catalogGraph.protocolVersion.jsonValue}'.",
      );
    }
    final Set<String> transportIds = {
      for (final CatalogApi c in _transportCatalogs) c.id,
    };
    for (final spec in templates) {
      _registerTemplate(spec, transportIds);
    }
  }

  void _registerTemplate(GatedTemplateSpec spec, Set<String> transportIds) {
    if (_templates.containsKey(spec.id)) {
      throw A2uiCatalogError("Duplicate gated template id '${spec.id}'.");
    }
    if (spec.catalogId != null && !transportIds.contains(spec.catalogId)) {
      throw A2uiCatalogError(
        "Gated template '${spec.id}': unknown catalogId '${spec.catalogId}'.",
      );
    }
    final (List<GateSpec> gates, List<VariantGroupSpec> variants) =
        extractGatesAndVariants(spec.components);
    _validateVariantOptionNames(spec.id, variants);
    _templates[spec.id] = _PreparedTemplate(
      spec: spec,
      gates: gates,
      variants: variants,
    );
  }

  static void _validateVariantOptionNames(
    String templateId,
    List<VariantGroupSpec> variants,
  ) {
    for (final group in variants) {
      for (final VariantOption opt in group.options) {
        if (opt.name.trim().isEmpty) {
          throw A2uiValidationError(
            "Gated template '$templateId': variant option name in group "
            "'${group.group}' must be non-empty.",
          );
        }
        if (opt.name == 'none') {
          throw A2uiValidationError(
            "Gated template '$templateId': variant option name 'none' in "
            "group '${group.group}' is reserved.",
          );
        }
      }
    }
  }

  final DecisionModel _decisionModel;
  final List<CatalogApi> _transportCatalogs;
  late final CatalogDecisionGraph _catalogGraph;
  final double _minConfidence;
  final int _maxPairs;
  final int _maxValuesChars;
  final SecretFilter? _isSecret;
  final Map<String, _PreparedTemplate> _templates = {};
  var _surfaceCounter = 0;

  /// Registered template IDs in registration order.
  List<String> templateIds() => List<String>.unmodifiable(_templates.keys);

  Map<String, Object?>? _normalizePayload(Object? payload) {
    var target = payload;
    if (target is String) {
      try {
        target = coerceDecisionPayload(target);
      } on A2uiValidationError {
        return null;
      }
    }
    if (target is Map) return target.cast<String, Object?>();
    if (target is List) return {_arrayPayloadKey: target};
    return null;
  }

  String _formatStateText(
    String intent,
    List<PointerSummary> pointers,
    Map<String, Object?> redactedData,
  ) {
    final lines = <String>[
      'Intent: ${quotePromptValue(intent.trim())}',
      'Payload:',
    ];
    for (final ptr in pointers) {
      final extra = ptr.elementKeys.isNotEmpty
          ? ', keys=[${ptr.elementKeys.map(quotePromptValue).join(', ')}]'
          : '';
      lines.add(
        '- ${quotePromptValue(ptr.path)} '
        '(${ptr.valueType.wireValue}/${ptr.semanticType}, '
        'label=${quotePromptValue(ptr.label)}$extra)',
      );
    }
    if (redactedData.isNotEmpty) {
      var valuesLine =
          'Values: ${escapeControlChars(jsonEncode(redactedData))}';
      if (valuesLine.length > _maxValuesChars) {
        if (_maxValuesChars > _truncatedSuffix.length) {
          final int keep = _maxValuesChars - _truncatedSuffix.length;
          valuesLine = '${valuesLine.substring(0, keep)}$_truncatedSuffix';
        } else {
          valuesLine = _truncatedSuffix.substring(0, _maxValuesChars);
        }
      }
      lines.add(valuesLine);
    }
    return lines.join('\n');
  }

  (List<DecisionQuestion>, Map<(String, String), String>) _buildQuestions(
    _PreparedTemplate prepared, {
    int? templateIndex,
  }) {
    final questions = <DecisionQuestion>[];
    final idMap = <(String, String), String>{};
    for (var gIdx = 0; gIdx < prepared.gates.length; gIdx++) {
      final GateSpec gate = prepared.gates[gIdx];
      final qid = templateIndex != null
          ? 'gate:$templateIndex:$gIdx'
          : 'gate:${gate.componentId}';
      idMap[('gate', gate.componentId)] = qid;
      questions.add(
        DecisionQuestion(
          id: qid,
          kind: QuestionKind.boolean,
          prompt: gate.condition,
          allowNone: false,
        ),
      );
    }
    for (var vIdx = 0; vIdx < prepared.variants.length; vIdx++) {
      final VariantGroupSpec group = prepared.variants[vIdx];
      final qid = templateIndex != null
          ? 'variant:$templateIndex:$vIdx'
          : 'variant:${group.group}';
      idMap[('variant', group.group)] = qid;
      questions.add(
        DecisionQuestion(
          id: qid,
          kind: QuestionKind.choice,
          prompt: group.prompt,
          options: [for (final VariantOption o in group.options) o.name],
          optionTexts: [
            for (final VariantOption o in group.options)
              '${o.name}: ${o.description}',
          ],
          allowNone: group.allowNone,
        ),
      );
    }
    return (questions, idMap);
  }

  /// Evaluates all gates and variants on a named [templateId].
  ///
  /// Asks the questions in batches of at most `maxPairs` question-candidate
  /// pairs, sharing one [timeout] budget across the batches. Throws
  /// [DecisionModelError] with [DecisionErrorCode.decisionTimeout] when the
  /// budget runs out.
  Future<GatedTemplateResult> evaluate(
    String templateId,
    String intent,
    Object? payload, {
    String? surfaceId,
    Iterable<String> exclude = const [],
    Iterable<String> mutablePaths = const [],
    RendererState? rendererState,
    Duration? timeout,
  }) async {
    final _PreparedTemplate? prepared = _templates[templateId];
    if (prepared == null) {
      throw A2uiCatalogError("Unknown gated template '$templateId'.");
    }
    final Map<String, Object?>? dataModel = _normalizePayload(payload);
    if (dataModel == null) {
      return GatedTemplateResult(
        templateId: templateId,
        abstained: true,
        reason: 'empty or non-structured payload',
      );
    }
    final String effectiveSurfaceId = surfaceId ?? 'gated_${++_surfaceCounter}';
    final (
      Map<String, Object?> redactedData,
      bool truncated,
    ) = redactPayloadWithStatus(
      dataModel,
      exclude: exclude,
      mutablePaths: mutablePaths,
      isSecret: _isSecret,
    );
    if (truncated) {
      return GatedTemplateResult(
        templateId: templateId,
        abstained: true,
        reason: _budgetExhaustedReason,
      );
    }
    final List<PointerSummary> pointers = inspectPointers(
      dataModel,
      exclude: exclude,
      mutablePaths: mutablePaths,
      isSecret: _isSecret,
    );
    final (
      List<DecisionQuestion> questions,
      Map<(String, String), String> qidMap,
    ) = _buildQuestions(
      prepared,
    );
    final answerMap = <String, DecisionAnswer>{};
    final int calls = await _answerInChunks(
      questions,
      stateText: _formatStateText(intent, pointers, redactedData),
      budget: TimeoutBudget(timeout),
      templateId: templateId,
      answerMap: answerMap,
    );
    return _applyAnswers(
      prepared,
      answerMap: answerMap,
      qidMap: qidMap,
      redactedData: redactedData,
      surfaceId: effectiveSurfaceId,
      decisionCalls: calls,
      rendererState: rendererState,
    );
  }

  (_PreparedTemplate?, GatedTemplateResult?) _resolveSelectedTemplate(
    DecisionAnswer selectAnswer,
    Map<String, _PreparedTemplate> eligibleById,
  ) {
    final (String chosen, double prob) = selectAnswer.top();
    if (chosen.isEmpty || chosen == 'none') {
      return (
        null,
        GatedTemplateResult(
          abstained: true,
          reason: 'template selection chose none',
          decisionCalls: 1,
        ),
      );
    }
    if (!prob.isFinite || prob < _minConfidence) {
      return (
        null,
        GatedTemplateResult(
          templateId: chosen,
          abstained: true,
          reason:
              'template confidence ${prob.toStringAsFixed(3)} below '
              'minConfidence ${_minConfidence.toStringAsFixed(3)}',
          decisionCalls: 1,
        ),
      );
    }
    final _PreparedTemplate? winner = eligibleById[chosen];
    if (winner == null) {
      throw DecisionModelError(
        "Decision model selected ineligible or unknown template '$chosen'.",
        errorCode: DecisionErrorCode.decisionInvalidOption,
      );
    }
    return (winner, null);
  }

  /// Selects the best gated template and evaluates its gates and variants.
  Future<GatedTemplateResult> selectAndEvaluate(
    String intent,
    Object? payload, {
    String? surfaceId,
    Iterable<String> exclude = const [],
    Iterable<String> mutablePaths = const [],
    RendererState? rendererState,
    Duration? timeout,
  }) async {
    if (_templates.isEmpty) {
      return GatedTemplateResult(
        abstained: true,
        reason: 'no gated templates registered',
      );
    }
    final Map<String, Object?>? dataModel = _normalizePayload(payload);
    if (dataModel == null) {
      return GatedTemplateResult(
        abstained: true,
        reason: 'empty or non-structured payload',
      );
    }
    final String effectiveSurfaceId = surfaceId ?? 'gated_${++_surfaceCounter}';
    final (
      Map<String, Object?> redactedData,
      bool truncated,
    ) = redactPayloadWithStatus(
      dataModel,
      exclude: exclude,
      mutablePaths: mutablePaths,
      isSecret: _isSecret,
    );
    if (truncated) {
      return GatedTemplateResult(
        abstained: true,
        reason: _budgetExhaustedReason,
      );
    }
    final List<_PreparedTemplate> eligible = [
      for (final _PreparedTemplate prep in _templates.values)
        if (prep.spec.requiredPaths.every(
          (String p) => resolveJsonPointer(redactedData, p).$1,
        ))
          prep,
    ];
    if (eligible.isEmpty) {
      return GatedTemplateResult(
        abstained: true,
        reason: 'no eligible gated templates for payload',
      );
    }
    final String stateText = _formatStateText(
      intent,
      inspectPointers(
        dataModel,
        exclude: exclude,
        mutablePaths: mutablePaths,
        isSecret: _isSecret,
      ),
      redactedData,
    );
    return _runSelectionAndEvaluation(
      eligible,
      stateText: stateText,
      redactedData: redactedData,
      surfaceId: effectiveSurfaceId,
      rendererState: rendererState,
      timeout: timeout,
    );
  }

  Future<GatedTemplateResult> _runSelectionAndEvaluation(
    List<_PreparedTemplate> eligible, {
    required String stateText,
    required Map<String, Object?> redactedData,
    required String surfaceId,
    required RendererState? rendererState,
    required Duration? timeout,
  }) async {
    final budget = TimeoutBudget(timeout);
    final selectQ = DecisionQuestion(
      id: 'select:template',
      kind: QuestionKind.choice,
      prompt: 'Select the best gated UI template for this payload, or none.',
      options: [for (final _PreparedTemplate p in eligible) p.spec.id],
      optionTexts: [
        for (final _PreparedTemplate p in eligible)
          '${p.spec.id}: ${p.spec.description}',
      ],
      allowNone: true,
    );
    final eligibleById = <String, _PreparedTemplate>{
      for (final _PreparedTemplate p in eligible) p.spec.id: p,
    };
    final questionsByTid = <String, List<DecisionQuestion>>{};
    final qidMapsByTid = <String, Map<(String, String), String>>{};
    final allGateQuestions = <DecisionQuestion>[];
    for (var i = 0; i < eligible.length; i++) {
      final (List<DecisionQuestion> qs, Map<(String, String), String> qmap) =
          _buildQuestions(eligible[i], templateIndex: i);
      questionsByTid[eligible[i].spec.id] = qs;
      qidMapsByTid[eligible[i].spec.id] = qmap;
      allGateQuestions.addAll(qs);
    }
    final int totalPairs =
        selectQ.candidates().length +
        allGateQuestions.fold<int>(
          0,
          (int s, DecisionQuestion q) => s + q.candidates().length,
        );
    final bool splitCalls = totalPairs > _maxPairs;
    final List<DecisionAnswer> firstAnswers = await invokeDecisionModel(
      _decisionModel,
      DecisionBatch(
        state: stateText,
        questions: splitCalls ? [selectQ] : [selectQ, ...allGateQuestions],
      ),
      timeout: timeout,
    );
    final answerMap = <String, DecisionAnswer>{
      for (final DecisionAnswer a in firstAnswers) a.questionId: a,
    };
    final (_PreparedTemplate? winner, GatedTemplateResult? abstained) =
        _resolveSelectedTemplate(answerMap['select:template']!, eligibleById);
    if (abstained != null || winner == null) return abstained!;
    var calls = 1;
    if (splitCalls) {
      calls += await _answerInChunks(
        questionsByTid[winner.spec.id]!,
        stateText: stateText,
        budget: budget,
        templateId: winner.spec.id,
        answerMap: answerMap,
      );
    }
    return _applyAnswers(
      winner,
      answerMap: answerMap,
      qidMap: qidMapsByTid[winner.spec.id]!,
      redactedData: redactedData,
      surfaceId: surfaceId,
      decisionCalls: calls,
      rendererState: rendererState,
    );
  }

  /// Asks [questions] in batches of at most [_maxPairs] pairs, recording the
  /// answers in [answerMap], and returns the number of model calls made.
  ///
  /// Throws [DecisionModelError] with [DecisionErrorCode.decisionTimeout]
  /// when [budget] is spent before a batch starts.
  Future<int> _answerInChunks(
    List<DecisionQuestion> questions, {
    required String stateText,
    required TimeoutBudget budget,
    required String templateId,
    required Map<String, DecisionAnswer> answerMap,
  }) async {
    validateTimeout(budget.total);
    var calls = 0;
    for (final List<DecisionQuestion> chunk in chunkByPairs(
      questions,
      _maxPairs,
    )) {
      if (budget.isExhausted) {
        throw DecisionModelError(
          'Decision timeout exhausted before evaluating template '
          "'$templateId'.",
          errorCode: DecisionErrorCode.decisionTimeout,
        );
      }
      final List<DecisionAnswer> answers = await invokeDecisionModel(
        _decisionModel,
        DecisionBatch(state: stateText, questions: chunk),
        timeout: budget.remaining,
      );
      for (final a in answers) {
        answerMap[a.questionId] = a;
      }
      calls++;
    }
    return calls;
  }

  void _evaluateBooleanGates(
    _PreparedTemplate prepared,
    Map<(String, String), String> qidMap,
    Map<String, DecisionAnswer> answerMap,
    Set<String> prunedIds,
    List<GateDecisionRecord> records,
  ) {
    for (final GateSpec gate in prepared.gates) {
      final String qid = qidMap[('gate', gate.componentId)]!;
      final double yesProb = answerMap[qid]!.yes;
      final bool keep = yesProb.isFinite && yesProb >= gate.threshold;
      if (!keep) prunedIds.add(gate.componentId);
      records.add(
        GateDecisionRecord(
          kind: GateDecisionKind.gate,
          target: gate.componentId,
          chosen: keep ? 'keep' : 'prune',
          probability: yesProb,
          keptComponentIds: keep ? [gate.componentId] : const [],
          prunedComponentIds: keep ? const [] : [gate.componentId],
        ),
      );
    }
  }

  List<AgentToRendererMessage> _buildAndCommitGatedMessages(
    _PreparedTemplate prepared,
    List<Map<String, Object?>> surviving,
    Map<String, Object?> safeData, {
    required String surfaceId,
    required String? catalogId,
    required RendererState? rendererState,
  }) {
    final createSurfaceOp = <String, Object?>{
      'surfaceId': surfaceId,
      'catalogId': ?catalogId,
      if (prepared.spec.sendDataModel) 'sendDataModel': true,
    };
    final rawDicts = <Map<String, Object?>>[
      if (rendererState != null && rendererState.getSurface(surfaceId) != null)
        {
          'version': '1.0',
          'deleteSurface': {'surfaceId': surfaceId},
        },
      {'version': '1.0', 'createSurface': createSurfaceOp},
      {
        'version': '1.0',
        'updateComponents': {'surfaceId': surfaceId, 'components': surviving},
      },
      {
        'version': '1.0',
        'updateDataModel': {
          'surfaceId': surfaceId,
          'path': '/',
          'value': safeData,
        },
      },
    ];
    final List<AgentToRendererMessage> rawMessages = [
      for (final Map<String, Object?> d in rawDicts)
        AgentToRendererMessage.fromJson(d),
    ];
    if (rendererState != null) {
      rendererState.commit(rawMessages);
    } else {
      validatePayload(_transportCatalogs, rawMessages);
    }
    return rawMessages;
  }

  GatedTemplateResult _applyAnswers(
    _PreparedTemplate prepared, {
    required Map<String, DecisionAnswer> answerMap,
    required Map<(String, String), String> qidMap,
    required Map<String, Object?> redactedData,
    required String surfaceId,
    required int decisionCalls,
    required RendererState? rendererState,
  }) {
    final prunedIds = <String>{};
    final records = <GateDecisionRecord>[];
    _evaluateBooleanGates(prepared, qidMap, answerMap, prunedIds, records);
    for (final VariantGroupSpec group in prepared.variants) {
      final String? abstainReason = _evaluateVariantGroup(
        group,
        qidMap,
        answerMap,
        prunedIds,
        records,
      );
      if (abstainReason != null) {
        return GatedTemplateResult(
          templateId: prepared.spec.id,
          decisions: records,
          decisionCalls: decisionCalls,
          abstained: true,
          reason: abstainReason,
        );
      }
    }

    final String? catalogId =
        prepared.spec.catalogId ?? _catalogGraph.surfaceCatalogId;
    final (
      List<Map<String, Object?>> surviving,
      List<String> finalPruned,
    ) = pruneComponents(
      prepared.spec.components,
      prunedIds,
      graph: _catalogGraph,
      surfaceCatalogId: catalogId,
    );
    if (surviving.isEmpty) {
      return GatedTemplateResult(
        templateId: prepared.spec.id,
        prunedComponentIds: finalPruned,
        decisions: records,
        decisionCalls: decisionCalls,
        abstained: true,
        reason: 'root component lost a required child after pruning',
      );
    }

    final Map<String, Object?> safeData = prepared.spec.defaultData.isNotEmpty
        ? mergeOverDefaults(prepared.spec.defaultData, redactedData)
        : redactedData;
    final List<AgentToRendererMessage> rawMessages =
        _buildAndCommitGatedMessages(
          prepared,
          surviving,
          safeData,
          surfaceId: surfaceId,
          catalogId: catalogId,
          rendererState: rendererState,
        );
    return GatedTemplateResult(
      messages: rawMessages,
      templateId: prepared.spec.id,
      keptComponentIds: [
        for (final Map<String, Object?> c in surviving)
          if (c['id'] case final String id) id,
      ],
      prunedComponentIds: finalPruned,
      decisions: records,
      decisionCalls: decisionCalls,
      abstained: false,
    );
  }

  String? _recordNoneVariant(
    VariantGroupSpec group,
    double prob,
    bool belowConf,
    Set<String> prunedIds,
    List<GateDecisionRecord> records,
  ) {
    if (!group.allowNone) {
      return belowConf
          ? "variant group '${group.group}' fell below minConfidence"
          : "variant group '${group.group}' had no selected option";
    }
    final List<String> allIds = [
      for (final VariantOption o in group.options) o.componentId,
    ];
    prunedIds.addAll(allIds);
    records.add(
      GateDecisionRecord(
        kind: GateDecisionKind.variant,
        target: group.group,
        chosen: 'none',
        probability: prob,
        prunedComponentIds: allIds,
      ),
    );
    return null;
  }

  String? _evaluateVariantGroup(
    VariantGroupSpec group,
    Map<(String, String), String> qidMap,
    Map<String, DecisionAnswer> answerMap,
    Set<String> prunedIds,
    List<GateDecisionRecord> records,
  ) {
    final String qid = qidMap[('variant', group.group)]!;
    final (String chosen, double prob) = answerMap[qid]!.top();
    final bool belowConf = !prob.isFinite || prob < group.minConfidence;
    final Set<String> validNames = {
      for (final VariantOption o in group.options) o.name,
    };
    if (chosen.isNotEmpty &&
        !validNames.contains(chosen) &&
        !(chosen == 'none' && group.allowNone)) {
      throw DecisionModelError(
        "Decision model chose unknown variant '$chosen' for '$qid'.",
        errorCode: DecisionErrorCode.decisionInvalidOption,
      );
    }
    if (chosen.isEmpty || (chosen == 'none' && group.allowNone) || belowConf) {
      return _recordNoneVariant(group, prob, belowConf, prunedIds, records);
    }
    final List<String> keptIds = [
      for (final VariantOption o in group.options)
        if (o.name == chosen) o.componentId,
    ];
    final List<String> droppedIds = [
      for (final VariantOption o in group.options)
        if (o.name != chosen) o.componentId,
    ];
    prunedIds.addAll(droppedIds);
    records.add(
      GateDecisionRecord(
        kind: GateDecisionKind.variant,
        target: group.group,
        chosen: chosen,
        probability: prob,
        keptComponentIds: keptIds,
        prunedComponentIds: droppedIds,
      ),
    );
    return null;
  }
}
