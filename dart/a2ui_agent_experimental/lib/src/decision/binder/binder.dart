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

import 'dart:convert';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import '../cascade/router.dart';
import '../catalog_graph.dart';
import '../internal.dart';
import '../models.dart';
import '../payload_inspector.dart';
import '../runtime.dart';

const String _selectTargetId = 'select:target';
const String _probeSurfaceId = 'express_surface_template_probe';
const String _defaultEnumOmitOption = '(unset)';
const Set<SlotKind> _supportedSlotKinds = {
  SlotKind.dataValue,
  SlotKind.literalPrimitive,
  SlotKind.staticEnum,
  SlotKind.action,
};

/// Whole-surface target that renders a data model into A2UI v1.0 messages.
@experimental
abstract interface class SurfaceTemplate implements SurfaceTemplateSpec {
  List<String> get requiredPaths;

  List<AgentToRendererMessage> render(
    String surfaceId,
    Map<String, Object?> dataModel,
  );
}

/// A [SurfaceTemplate] that compiles an Express DSL template.
@experimental
class ExpressSurfaceTemplate implements SurfaceTemplate {
  ExpressSurfaceTemplate(this._spec, {required List<CatalogApi> catalogs}) {
    requireV1Catalogs(catalogs, owner: 'ExpressSurfaceTemplate');
    var compileCatalogs = catalogs;
    if (_spec.catalogId != null) {
      final List<CatalogApi> matching = [
        for (final CatalogApi c in catalogs)
          if (c.id == _spec.catalogId) c,
      ];
      if (matching.isEmpty) {
        throw A2uiCatalogError(
          "Express surface template '${_spec.id}': unknown catalogId "
          "'${_spec.catalogId}'.",
        );
      }
      compileCatalogs = matching;
    }
    _compiler = ExpressCompiler(compileCatalogs);
    compileSingleSurfaceExpress(
      _compiler,
      _spec.dsl,
      surfaceId: _probeSurfaceId,
      templateId: _spec.id,
    );
  }

  final ExpressSurfaceSpec _spec;
  late final ExpressCompiler _compiler;

  @override
  String get id => _spec.id;

  @override
  String get description => _spec.description;

  @override
  String? get catalogId => _spec.catalogId;

  @override
  List<String> get requiredPaths => _spec.requiredPaths;

  @override
  List<AgentToRendererMessage> render(
    String surfaceId,
    Map<String, Object?> dataModel,
  ) => renderSingleSurfaceExpress(
    _compiler,
    _spec.dsl,
    surfaceId: surfaceId,
    dataModel: dataModel,
    templateId: _spec.id,
  );
}

/// What a [StateFormatter] turns into the decision model's state text.
@experimental
@immutable
final class BindingState {
  BindingState({
    required this.intent,
    required this.sourceName,
    required List<PointerSummary> pointers,
    List<ActionSpec> actions = const [],
    Map<String, Object?> context = const {},
  }) : pointers = List<PointerSummary>.unmodifiable(pointers),
       actions = List<ActionSpec>.unmodifiable(actions),
       context = Map<String, Object?>.unmodifiable(context);

  final String intent;
  final String sourceName;
  final List<PointerSummary> pointers;
  final List<ActionSpec> actions;
  final Map<String, Object?> context;
}

/// Formats a [BindingState] into `DecisionBatch.state` text.
@experimental
typedef StateFormatter = String Function(BindingState state);

/// Formats [state] as English text (the default [StateFormatter]).
@experimental
String formatBindingState(BindingState state) {
  final lines = <String>[
    'Intent: ${quotePromptValue(state.intent.trim())}',
    'Tool: ${quotePromptValue(state.sourceName)}',
    for (final MapEntry<String, Object?> e in state.context.entries)
      '${quotePromptValue(e.key)}: ${quotePromptValue(e.value)}',
    'Pointers:',
  ];
  for (final PointerSummary ptr in state.pointers) {
    final extra = ptr.elementKeys.isNotEmpty
        ? ', keys=${escapeControlChars(jsonEncode(ptr.elementKeys))}'
        : '';
    lines.add(
      '- ${quotePromptValue(ptr.path)} '
      '(${ptr.valueType.wireValue}/${ptr.semanticType}, '
      'label=${quotePromptValue(ptr.label)}$extra)',
    );
  }
  if (state.actions.isNotEmpty) {
    final String actionList = state.actions
        .map(
          (ActionSpec a) =>
              '${quotePromptValue(a.id)} (${quotePromptValue(a.label)})',
        )
        .join(', ');
    lines.add('Actions: $actionList');
  }
  return lines.join('\n');
}

/// Lists the bindable JSON Pointers of a payload.
@experimental
typedef PointerInspector = List<PointerSummary> Function(
  Map<String, Object?> data, {
  Iterable<String> exclude,
  Iterable<String> mutablePaths,
  Map<String, String>? labels,
});

/// Configuration thresholds and hooks for [ToolPointerBinder].
@experimental
@immutable
final class BinderConfig {
  BinderConfig({
    this.minConfidence = 0.65,
    this.maxPairs = 400,
    this.booleanThreshold = 0.5,
    this.arrayWrapperKey = 'items',
    this.stateFormatter,
    this.pointerInspector,
    this.isSecret,
  }) {
    validateUnitInterval(minConfidence, name: 'minConfidence');
    validateUnitInterval(booleanThreshold, name: 'booleanThreshold');
    if (maxPairs < 1) {
      throw ArgumentError('maxPairs must be >= 1, got $maxPairs.');
    }
    if (arrayWrapperKey.isEmpty) {
      throw ArgumentError('arrayWrapperKey must be a non-empty string.');
    }
  }

  final double minConfidence;
  final int maxPairs;
  final double booleanThreshold;
  final String arrayWrapperKey;
  final StateFormatter? stateFormatter;
  final PointerInspector? pointerInspector;
  final SecretFilter? isSecret;
}

/// A flat component that [ToolPointerBinder] may bind a payload onto.
@experimental
@immutable
final class ComponentTarget {
  /// Targets component [name], in catalog [catalogId] when given.
  ///
  /// Without [catalogId], [name] must be defined by exactly one transport
  /// catalog (or by the surface catalog).
  const ComponentTarget(this.name, {this.catalogId});

  /// The component name.
  final String name;

  /// The catalog that defines [name], or `null` to resolve it by name.
  final String? catalogId;

  @override
  bool operator ==(Object other) =>
      other is ComponentTarget &&
      other.name == name &&
      other.catalogId == catalogId;

  @override
  int get hashCode => Object.hash(name, catalogId);

  @override
  String toString() => catalogId == null ? name : '$catalogId:$name';
}

/// Outcome of binding a tool output onto a registered A2UI surface target.
@experimental
@immutable
final class BindResult {
  BindResult({
    List<AgentToRendererMessage> messages = const [],
    this.abstained = false,
    this.reason = '',
    this.targetId,
    this.confidence = 0.0,
    Map<String, Object?> bindings = const {},
    this.decisionCalls = 0,
  }) : messages = List<AgentToRendererMessage>.unmodifiable(messages),
       bindings = Map<String, Object?>.unmodifiable(bindings);

  final List<AgentToRendererMessage> messages;
  final bool abstained;
  final String reason;
  final String? targetId;
  final double confidence;
  final Map<String, Object?> bindings;
  final int decisionCalls;
}

final class _TargetSpec {
  const _TargetSpec({
    required this.targetKey,
    required this.description,
    this.template,
    this.node,
    this.integerSlots = const {},
    this.enumValueMap = const {},
  });

  final String targetKey;
  final String description;
  final SurfaceTemplate? template;
  final ComponentNodeSpec? node;
  final Set<String> integerSlots;
  final Map<String, Map<String, Object?>> enumValueMap;
}

bool _isBindableComponent(ComponentNodeSpec node) {
  if (node.slots.isEmpty || node.isContainer) return false;
  return node.slots.every(
    (ComponentSlot s) => _supportedSlotKinds.contains(s.kind),
  );
}

Map<String, Object?> _buildEnumValueMap(String nodeName, ComponentSlot slot) {
  final mapping = <String, Object?>{};
  for (final Object? val in slot.enumValues) {
    final label = val.toString();
    if (label.trim().isEmpty) {
      throw A2uiCatalogError(
        "Component '$nodeName' slot '${slot.name}' has an empty enum value.",
      );
    }
    if (mapping.containsKey(label)) {
      throw A2uiCatalogError(
        "Component '$nodeName' slot '${slot.name}' has colliding stringified "
        'enum values.',
      );
    }
    mapping[label] = val;
  }
  return mapping;
}

_TargetSpec _makeComponentTarget(ComponentNodeSpec node) {
  final integerSlots = <String>{};
  final enumValueMap = <String, Map<String, Object?>>{};
  for (final ComponentSlot slot in node.slots) {
    if (slot.kind == SlotKind.literalPrimitive && slot.isInteger) {
      integerSlots.add(slot.name);
    }
    if (slot.enumValues.isNotEmpty) {
      enumValueMap[slot.name] = _buildEnumValueMap(node.name, slot);
    }
  }
  final String desc = node.description.trim().isNotEmpty
      ? node.description.trim()
      : node.name;
  return _TargetSpec(
    targetKey: '${node.catalogId}:${node.name}',
    description: '${node.name}: $desc',
    node: node,
    integerSlots: integerSlots,
    enumValueMap: enumValueMap,
  );
}

String _slotQuestionId(_TargetSpec target, ComponentSlot slot) =>
    'bind:${target.targetKey}:${slot.name}';

String _enumOmitOption(List<String> values) {
  String option = _defaultEnumOmitOption;
  while (values.contains(option)) {
    option = '${option}_';
  }
  return option;
}

bool _isIntegerValue(Object? value) =>
    value is int ||
    (value is double && value.isFinite && value == value.truncateToDouble());

bool _pointerMatchesSlot(
  PointerSummary ptr,
  ComponentSlot slot,
  Map<String, Object?> dataModel, {
  required bool integerOnly,
}) {
  if (slot.enumValues.isNotEmpty) {
    final (bool found, Object? val) = resolveJsonPointer(dataModel, ptr.path);
    if (!found || !slot.enumValues.contains(val)) return false;
  }
  final PropertyValueType? expected = slot.valueType;
  if (expected == null || expected == PropertyValueType.any) {
    return ptr.valueType != PointerValueType.object;
  }
  if (ptr.valueType.wireValue != expected.name) return false;
  if (expected == PropertyValueType.array) {
    if (ptr.elementKeys.isNotEmpty) return false;
    final (bool found, Object? val) = resolveJsonPointer(dataModel, ptr.path);
    return found && val is List && val.every((Object? e) => e is String);
  }
  if (expected == PropertyValueType.number) {
    final (bool found, Object? val) = resolveJsonPointer(dataModel, ptr.path);
    if (!found || val is! num || !val.isFinite) return false;
    return !integerOnly || _isIntegerValue(val);
  }
  return true;
}

(DecisionQuestion?, bool) _buildStaticEnumSlotQuestion(
  String qid,
  String nodeName,
  ComponentSlot slot,
  String descSuffix,
) {
  if (slot.enumValues.isEmpty) return (null, !slot.required);
  final List<String> enumStrs = [
    for (final Object? v in slot.enumValues) v.toString(),
  ];
  final bool hasLiteralNone = enumStrs.contains('none');
  final bool addOmit = hasLiteralNone && !slot.required;
  return (
    DecisionQuestion(
      id: qid,
      kind: QuestionKind.choice,
      prompt: "Select enum value for '${slot.name}' of '$nodeName'.$descSuffix",
      options: [...enumStrs, if (addOmit) _enumOmitOption(enumStrs)],
      optionTexts: addOmit
          ? [...enumStrs, 'leave this property unset']
          : const <String>[],
      allowNone: !hasLiteralNone && !slot.required,
    ),
    true,
  );
}

(DecisionQuestion?, bool) _buildActionSlotQuestion(
  String qid,
  String nodeName,
  ComponentSlot slot,
  String descSuffix,
  List<ActionSpec> actions,
) {
  if (actions.isEmpty) return (null, !slot.required);
  return (
    DecisionQuestion(
      id: qid,
      kind: QuestionKind.choice,
      prompt: "Select action for '${slot.name}' of '$nodeName'.$descSuffix",
      options: [for (final ActionSpec a in actions) a.id],
      optionTexts: [for (final ActionSpec a in actions) '${a.id}: ${a.label}'],
      allowNone: !slot.required,
    ),
    true,
  );
}

(DecisionQuestion?, bool) _buildSlotQuestion(
  _TargetSpec target,
  ComponentSlot slot,
  List<PointerSummary> pointers,
  Map<String, Object?> dataModel,
  List<ActionSpec> actions,
) {
  final String nodeName = target.node?.name ?? target.targetKey;
  final String qid = _slotQuestionId(target, slot);
  final descSuffix = slot.description.isNotEmpty
      ? ' (${slot.description})'
      : '';

  if (slot.kind == SlotKind.literalPrimitive &&
      slot.valueType == PropertyValueType.boolean) {
    return (
      DecisionQuestion(
        id: qid,
        kind: QuestionKind.boolean,
        prompt:
            "Should boolean parameter '${slot.name}' of '$nodeName' be true?"
            '$descSuffix',
        allowNone: false,
      ),
      true,
    );
  }
  if (slot.kind == SlotKind.staticEnum) {
    return _buildStaticEnumSlotQuestion(qid, nodeName, slot, descSuffix);
  }
  if (slot.kind == SlotKind.action) {
    return _buildActionSlotQuestion(qid, nodeName, slot, descSuffix, actions);
  }
  return _buildPointerSlotQuestion(
    qid,
    nodeName,
    target,
    slot,
    descSuffix,
    pointers,
    dataModel,
  );
}

bool _acceptsSampleImagePointers(ComponentSlot slot) =>
    slot.kind == SlotKind.dataValue &&
    slot.enumValues.isEmpty &&
    (slot.valueType == PropertyValueType.string ||
        slot.valueType == PropertyValueType.any ||
        slot.valueType == null);

void _appendSampleImageMatches(
  List<PointerSummary> pointers,
  Set<String> seen,
  List<(String, String)> matches,
) {
  for (final ptr in pointers) {
    for (final String sp in ptr.samplePointers) {
      if (seen.add(sp)) {
        matches.add((sp, '${quotePromptValue(sp)} (sample image_url)'));
      }
    }
  }
}

void _appendEnumMatches(
  List<Object?> enumValues,
  Set<String> seen,
  List<(String, String)> matches,
) {
  for (final val in enumValues) {
    final label = val.toString();
    if (seen.add(label)) matches.add((label, '$label (static enum)'));
  }
}

(DecisionQuestion?, bool) _buildPointerSlotQuestion(
  String qid,
  String nodeName,
  _TargetSpec target,
  ComponentSlot slot,
  String descSuffix,
  List<PointerSummary> pointers,
  Map<String, Object?> dataModel,
) {
  final bool integerOnly = target.integerSlots.contains(slot.name);
  final matches = <(String, String)>[];
  final seen = <String>{};
  for (final ptr in pointers) {
    if (_pointerMatchesSlot(ptr, slot, dataModel, integerOnly: integerOnly)) {
      seen.add(ptr.path);
      matches.add((
        ptr.path,
        '${quotePromptValue(ptr.path)} (${ptr.semanticType}, '
            'label=${quotePromptValue(ptr.label)})',
      ));
    }
  }
  if (_acceptsSampleImagePointers(slot)) {
    _appendSampleImageMatches(pointers, seen, matches);
  }
  if (slot.kind == SlotKind.dataValue && slot.enumValues.isNotEmpty) {
    _appendEnumMatches(slot.enumValues, seen, matches);
  }
  if (matches.isEmpty) return (null, !slot.required);
  final List<String> options = [for (final (String o, _) in matches) o];
  final List<String> optionTexts = [for (final (_, String t) in matches) t];
  final bool hasNone = options.contains('none');
  if (hasNone && !slot.required) {
    options.add(_enumOmitOption(options));
    optionTexts.add('leave this property unset');
  }
  return (
    DecisionQuestion(
      id: qid,
      kind: QuestionKind.choice,
      prompt:
          "Bind payload pointer for '${slot.name}' of '$nodeName'.$descSuffix",
      options: options,
      optionTexts: optionTexts,
      allowNone: !hasNone && !slot.required,
    ),
    true,
  );
}

/// Binds structured tool outputs onto registered [SurfaceTemplate]s or flat
/// component targets.
@experimental
class ToolPointerBinder {
  ToolPointerBinder(
    this._decisionModel, {
    required List<CatalogApi> transportCatalogs,
    List<SurfaceTemplate> surfaceTemplates = const [],
    List<ComponentTarget>? componentTargets,
    Iterable<String> templateCatalogs = const [],
    BinderConfig? config,
  }) : _transportCatalogs = List<CatalogApi>.unmodifiable(transportCatalogs),
       _config = config ?? BinderConfig(),
       _isSecret = composeSecretFilter(config?.isSecret) {
    if (_transportCatalogs.isEmpty) {
      throw ArgumentError('transportCatalogs must be non-empty.');
    }
    final Set<String> templateCatSet = templateCatalogs.toSet();
    if (componentTargets != null && templateCatSet.isNotEmpty) {
      throw ArgumentError(
        'Pass either componentTargets or templateCatalogs, not both.',
      );
    }
    requireV1Catalogs(_transportCatalogs, owner: 'ToolPointerBinder');
    final Set<String> transportIds = {
      for (final CatalogApi c in _transportCatalogs) c.id,
    };
    final List<String> unknownTemplateCats =
        templateCatSet.difference(transportIds).toList()..sort();
    if (unknownTemplateCats.isNotEmpty) {
      throw A2uiCatalogError(
        'templateCatalogs names catalogs that are not in transportCatalogs: '
        '$unknownTemplateCats.',
      );
    }
    _graph = CatalogDecisionGraph(_transportCatalogs);
    _targets = _buildTargets(
      surfaceTemplates: surfaceTemplates,
      componentTargets: componentTargets,
      templateCatalogIds: templateCatSet,
      transportIds: transportIds,
    );
  }

  final DecisionModel _decisionModel;
  final List<CatalogApi> _transportCatalogs;
  final BinderConfig _config;
  final SecretFilter? _isSecret;
  late final CatalogDecisionGraph _graph;
  late final List<_TargetSpec> _targets;

  /// Registered target keys in registration order.
  List<String> targetKeys() => [
    for (final _TargetSpec t in _targets) t.targetKey,
  ];

  List<_TargetSpec> _buildTargets({
    required List<SurfaceTemplate> surfaceTemplates,
    required List<ComponentTarget>? componentTargets,
    required Set<String> templateCatalogIds,
    required Set<String> transportIds,
  }) {
    final targets = <_TargetSpec>[];
    final seenKeys = <String>{};
    for (final template in surfaceTemplates) {
      if (template.catalogId != null &&
          !transportIds.contains(template.catalogId)) {
        throw A2uiCatalogError(
          "Surface template '${template.id}' targets unknown catalogId "
          "'${template.catalogId}'.",
        );
      }
      final key = 'template:${template.id}';
      if (!seenKeys.add(key)) {
        throw A2uiCatalogError(
          "Duplicate surface template target '${template.id}'.",
        );
      }
      targets.add(
        _TargetSpec(
          targetKey: key,
          description: '${template.id}: ${template.description}',
          template: template,
        ),
      );
    }
    final List<ComponentNodeSpec> nodes = componentTargets != null
        ? _resolveExplicitComponentNodes(componentTargets)
        : _discoverTemplateCatalogNodes(templateCatalogIds);
    for (final node in nodes) {
      final _TargetSpec target = _makeComponentTarget(node);
      if (seenKeys.add(target.targetKey)) targets.add(target);
    }
    return List<_TargetSpec>.unmodifiable(targets);
  }

  ComponentNodeSpec? _resolveSingleComponentKey(ComponentTarget target) {
    final String key = target.name;
    if (target.catalogId case final String catalogId) {
      return _graph.getComponentByKey((catalogId, key));
    }
    final ComponentNodeSpec? direct = _graph.getComponent(key);
    if (direct != null) return direct;
    final List<String> defining = [
      for (final CatalogApi c in _transportCatalogs)
        if (c.components.containsKey(key)) c.id,
    ];
    if (defining.length == 1) {
      return _graph.getComponentByKey((defining.first, key));
    }
    if (defining.length > 1) {
      throw A2uiCatalogError(
        "Component target '$key' is ambiguous across $defining.",
      );
    }
    return null;
  }

  List<ComponentNodeSpec> _resolveExplicitComponentNodes(
    List<ComponentTarget> keys,
  ) {
    final resolved = <ComponentNodeSpec>[];
    for (final key in keys) {
      final ComponentNodeSpec? node = _resolveSingleComponentKey(key);
      if (node == null) {
        throw A2uiCatalogError("Unknown component target '$key'.");
      }
      if (!_isBindableComponent(node)) {
        throw A2uiCatalogError(
          "Component target '${node.name}' has unsupported slots.",
        );
      }
      resolved.add(node);
    }
    return resolved;
  }

  List<ComponentNodeSpec> _discoverTemplateCatalogNodes(
    Set<String> templateCatalogIds,
  ) => [
    for (final CatalogApi cat in _transportCatalogs)
      if (templateCatalogIds.contains(cat.id))
        for (final String compName in cat.components.keys)
          if (_graph.getComponentByKey((cat.id, compName))
              case final ComponentNodeSpec node when _isBindableComponent(node))
            node,
  ];

  (List<_TargetSpec>, Map<String, List<DecisionQuestion>>)
  _collectEligibleTargets(
    List<PointerSummary> pointers,
    Map<String, Object?> redacted,
    List<ActionSpec> actions,
  ) {
    final eligible = <_TargetSpec>[];
    final slotQuestionsByTarget = <String, List<DecisionQuestion>>{};
    for (final _TargetSpec target in _targets) {
      if (target.template != null) {
        if (target.template!.requiredPaths.every(
          (String p) => resolveJsonPointer(redacted, p).$1,
        )) {
          eligible.add(target);
          slotQuestionsByTarget[target.targetKey] = const [];
        }
        continue;
      }
      final List<DecisionQuestion>? qs = _collectSlotQuestions(
        target,
        pointers,
        redacted,
        actions,
      );
      if (qs != null) {
        eligible.add(target);
        slotQuestionsByTarget[target.targetKey] = qs;
      }
    }
    return (eligible, slotQuestionsByTarget);
  }

  (_TargetSpec?, BindResult?) _selectWinningTarget(
    List<_TargetSpec> eligible,
    DecisionAnswer selectAnswer,
    int calls,
  ) {
    final (String chosen, double prob) = selectAnswer.top();
    if (chosen.isEmpty || chosen == 'none') {
      return (
        null,
        BindResult(
          abstained: true,
          reason: 'target selection chose none',
          confidence: prob,
          decisionCalls: calls,
        ),
      );
    }
    if (!prob.isFinite || prob < _config.minConfidence) {
      return (
        null,
        BindResult(
          abstained: true,
          reason:
              'target confidence ${prob.toStringAsFixed(3)} below '
              'minConfidence ${_config.minConfidence.toStringAsFixed(3)}',
          targetId: chosen,
          confidence: prob,
          decisionCalls: calls,
        ),
      );
    }
    final _TargetSpec? winner = eligible
        .where((_TargetSpec t) => t.targetKey == chosen)
        .firstOrNull;
    if (winner == null) {
      return (
        null,
        BindResult(
          abstained: true,
          reason: "unknown target choice '$chosen'",
          confidence: prob,
          decisionCalls: calls,
        ),
      );
    }
    return (winner, null);
  }

  /// Binds a tool output onto a registered UI surface target.
  Future<BindResult> bindToolOutput(
    String intent,
    String toolName,
    Object? toolOutput, {
    List<ActionSpec> actions = const [],
    String surfaceId = 'tool_surface',
    Iterable<String> exclude = const [],
    Iterable<String> mutablePaths = const [],
    Map<String, String>? labels,
    Map<String, Object?>? context,
    List<ConversationTurn> conversation = const [],
    RendererState? rendererState,
    Duration? timeout,
  }) async {
    final Map<String, Object?>? rawData = _normalizeToolOutput(toolOutput);
    if (rawData == null) {
      return BindResult(
        abstained: true,
        reason: 'empty or non-structured payload',
      );
    }
    final (
      Map<String, Object?> redacted,
      bool truncated,
    ) = redactPayloadWithStatus(
      rawData,
      exclude: exclude,
      mutablePaths: mutablePaths,
      isSecret: _isSecret,
    );
    if (truncated) {
      return BindResult(
        abstained: true,
        reason: 'payload shared-reference redaction budget exhausted',
      );
    }
    final List<PointerSummary> pointers = _inspectPointersForBinding(
      rawData,
      redacted,
      exclude: exclude,
      mutablePaths: mutablePaths,
      labels: labels,
    );
    if (pointers.isEmpty ||
        pointers.every(
          (PointerSummary p) => p.semanticType == SemanticType.empty.wireValue,
        )) {
      return BindResult(abstained: true, reason: 'empty pointers');
    }

    final (
      List<_TargetSpec> eligible,
      Map<String, List<DecisionQuestion>> slotQuestionsByTarget,
    ) = _collectEligibleTargets(
      pointers,
      redacted,
      actions,
    );
    if (eligible.isEmpty) {
      return BindResult(
        abstained: true,
        reason: 'no eligible targets for payload pointers',
      );
    }

    final StateFormatter formatter =
        _config.stateFormatter ?? formatBindingState;
    final String stateText = formatter(
      BindingState(
        intent: intent,
        sourceName: toolName,
        pointers: pointers,
        actions: actions,
        context: context ?? const {},
      ),
    );
    return _runBindingDecisions(
      eligible,
      slotQuestionsByTarget: slotQuestionsByTarget,
      stateText: stateText,
      redacted: redacted,
      actions: actions,
      surfaceId: surfaceId,
      context: context ?? const {},
      conversation: conversation,
      rendererState: rendererState,
      timeout: timeout,
    );
  }

  Future<BindResult> _runBindingDecisions(
    List<_TargetSpec> eligible, {
    required Map<String, List<DecisionQuestion>> slotQuestionsByTarget,
    required String stateText,
    required Map<String, Object?> redacted,
    required List<ActionSpec> actions,
    required String surfaceId,
    required Map<String, Object?> context,
    required List<ConversationTurn> conversation,
    required RendererState? rendererState,
    required Duration? timeout,
  }) async {
    final budget = TimeoutBudget(timeout);
    final selectQ = DecisionQuestion(
      id: _selectTargetId,
      kind: QuestionKind.choice,
      prompt: 'Select the best UI target for this tool output, or none.',
      options: [for (final _TargetSpec t in eligible) t.targetKey],
      optionTexts: [for (final _TargetSpec t in eligible) t.description],
      allowNone: true,
    );
    final allSlotQs = <DecisionQuestion>[
      for (final _TargetSpec t in eligible)
        ...slotQuestionsByTarget[t.targetKey]!,
    ];
    final int totalPairs =
        selectQ.candidates().length +
        allSlotQs.fold<int>(
          0,
          (int s, DecisionQuestion q) => s + q.candidates().length,
        );
    final bool combined = totalPairs <= _config.maxPairs;
    final List<DecisionAnswer> firstAnswers = await invokeDecisionModel(
      _decisionModel,
      DecisionBatch(
        sharedContext: context,
        questions: combined ? [selectQ, ...allSlotQs] : [selectQ],
        state: stateText,
        conversation: conversation,
      ),
      timeout: timeout,
    );
    final answerMap = <String, DecisionAnswer>{
      for (final DecisionAnswer a in firstAnswers) a.questionId: a,
    };
    var calls = 1;
    final (_TargetSpec? winner, BindResult? abstained) = _selectWinningTarget(
      eligible,
      answerMap[_selectTargetId]!,
      calls,
    );
    if (abstained != null || winner == null) return abstained!;
    final double prob = answerMap[_selectTargetId]!.top().$2;
    final List<DecisionQuestion> winnerQs =
        slotQuestionsByTarget[winner.targetKey]!;
    if (!combined && winnerQs.isNotEmpty) {
      for (final List<DecisionQuestion> chunk in chunkByPairs(
        winnerQs,
        _config.maxPairs,
      )) {
        final List<DecisionAnswer> slotAnswers = await invokeDecisionModel(
          _decisionModel,
          DecisionBatch(
            sharedContext: context,
            questions: chunk,
            state: stateText,
            conversation: conversation,
          ),
          timeout: _remainingOrThrow(budget, winner.targetKey),
        );
        for (final a in slotAnswers) {
          answerMap[a.questionId] = a;
        }
        calls++;
      }
    }
    return _finalizeTarget(
      winner,
      questions: winnerQs,
      answerMap: answerMap,
      dataModel: redacted,
      actions: actions,
      surfaceId: surfaceId,
      confidence: prob,
      decisionCalls: calls,
      rendererState: rendererState,
    );
  }

  static Duration? _remainingOrThrow(TimeoutBudget budget, String targetKey) {
    if (budget.isExhausted) {
      throw DecisionModelError(
        'Decision timeout exhausted before binding the slots of '
        "'$targetKey'.",
        errorCode: DecisionErrorCode.decisionTimeout,
      );
    }
    return budget.remaining;
  }

  List<PointerSummary> _inspectPointersForBinding(
    Map<String, Object?> rawData,
    Map<String, Object?> redacted, {
    required Iterable<String> exclude,
    required Iterable<String> mutablePaths,
    required Map<String, String>? labels,
  }) => _config.pointerInspector != null
      ? _config.pointerInspector!(
          redacted,
          exclude: exclude,
          mutablePaths: mutablePaths,
          labels: labels,
        )
      : inspectPointers(
          rawData,
          exclude: exclude,
          mutablePaths: mutablePaths,
          labels: labels,
          isSecret: _isSecret,
        );

  Map<String, Object?>? _normalizeToolOutput(Object? toolOutput) {
    var target = toolOutput;
    if (target is String) {
      try {
        target = coerceDecisionPayload(target);
      } on A2uiValidationError {
        return null;
      }
    }
    if (target is Map) return target.cast<String, Object?>();
    if (target is List) return {_config.arrayWrapperKey: target};
    return null;
  }

  List<DecisionQuestion>? _collectSlotQuestions(
    _TargetSpec target,
    List<PointerSummary> pointers,
    Map<String, Object?> dataModel,
    List<ActionSpec> actions,
  ) {
    final ComponentNodeSpec? node = target.node;
    if (node == null) return null;
    final questions = <DecisionQuestion>[];
    for (final ComponentSlot slot in node.slots) {
      final (DecisionQuestion? q, bool ok) = _buildSlotQuestion(
        target,
        slot,
        pointers,
        dataModel,
        actions,
      );
      if (!ok) return null;
      if (q != null) questions.add(q);
    }
    return questions;
  }

  (List<AgentToRendererMessage>?, String?) _buildComponentMessages(
    _TargetSpec target, {
    required List<DecisionQuestion> questions,
    required Map<String, DecisionAnswer> answerMap,
    required Map<String, Object?> dataModel,
    required List<ActionSpec> actions,
    required String surfaceId,
    required Map<String, Object?> boundProps,
  }) {
    final actionById = <String, ActionSpec>{
      for (final ActionSpec a in actions) a.id: a,
    };
    final qById = <String, DecisionQuestion>{
      for (final DecisionQuestion q in questions) q.id: q,
    };
    for (final ComponentSlot slot in target.node!.slots) {
      final String qid = _slotQuestionId(target, slot);
      final (bool ok, bool hasVal, Object? val) = _decodeSlotAnswer(
        target,
        slot,
        qById[qid],
        answerMap[qid],
        dataModel,
        actionById,
      );
      if (!ok) return (null, "missing required slot '${slot.name}'");
      if (hasVal) boundProps[slot.name] = val;
    }
    return (
      [
        AgentToRendererMessage.fromJson({
          'version': '1.0',
          'createSurface': {
            'surfaceId': surfaceId,
            'catalogId': target.node!.catalogId,
          },
        }),
        AgentToRendererMessage.fromJson({
          'version': '1.0',
          'updateComponents': {
            'surfaceId': surfaceId,
            'components': [
              {'id': 'root', 'component': target.node!.name, ...boundProps},
            ],
          },
        }),
        AgentToRendererMessage.fromJson({
          'version': '1.0',
          'updateDataModel': {
            'surfaceId': surfaceId,
            'path': '/',
            'value': dataModel,
          },
        }),
      ],
      null,
    );
  }

  List<AgentToRendererMessage> _commitOrValidateMessages(
    List<AgentToRendererMessage> rawMessages,
    String surfaceId,
    RendererState? rendererState,
  ) {
    var messages = rawMessages;
    final bool needsDelete =
        rendererState != null &&
        rendererState.getSurface(surfaceId) != null &&
        messages.any((AgentToRendererMessage m) => m is CreateSurfaceMessage) &&
        !messages.any((AgentToRendererMessage m) => m is DeleteSurfaceMessage);
    if (needsDelete) {
      messages = [
        AgentToRendererMessage.fromJson({
          'version': '1.0',
          'deleteSurface': {'surfaceId': surfaceId},
        }),
        ...messages,
      ];
    }
    if (rendererState != null) {
      rendererState.commit(messages);
    } else {
      validatePayload(_transportCatalogs, messages);
    }
    return messages;
  }

  BindResult _finalizeTarget(
    _TargetSpec target, {
    required List<DecisionQuestion> questions,
    required Map<String, DecisionAnswer> answerMap,
    required Map<String, Object?> dataModel,
    required List<ActionSpec> actions,
    required String surfaceId,
    required double confidence,
    required int decisionCalls,
    required RendererState? rendererState,
  }) {
    final boundProps = <String, Object?>{};
    final List<AgentToRendererMessage> rawMessages;
    if (target.template != null) {
      rawMessages = List<AgentToRendererMessage>.of(
        target.template!.render(surfaceId, dataModel),
      );
      checkRenderedSurfaceIds(target.template!.id, rawMessages, surfaceId);
    } else {
      final (
        List<AgentToRendererMessage>? built,
        String? failure,
      ) = _buildComponentMessages(
        target,
        questions: questions,
        answerMap: answerMap,
        dataModel: dataModel,
        actions: actions,
        surfaceId: surfaceId,
        boundProps: boundProps,
      );
      if (failure != null || built == null) {
        return BindResult(
          abstained: true,
          reason: failure ?? 'component binding failed',
          targetId: target.targetKey,
          confidence: confidence,
          decisionCalls: decisionCalls,
        );
      }
      rawMessages = built;
    }

    final List<AgentToRendererMessage> committed = _commitOrValidateMessages(
      rawMessages,
      surfaceId,
      rendererState,
    );
    return BindResult(
      messages: committed,
      abstained: false,
      targetId: target.targetKey,
      confidence: confidence,
      bindings: boundProps,
      decisionCalls: decisionCalls,
    );
  }

  String? _omitOptionForSlot(DecisionQuestion question, ComponentSlot slot) {
    if (question.allowNone) return 'none';
    if (slot.enumValues.isNotEmpty && !slot.required) {
      return _enumOmitOption([
        for (final Object? v in slot.enumValues) v.toString(),
      ]);
    }
    return null;
  }

  (bool, bool, Object?) _decodeActionChoice(
    String chosen,
    Map<String, ActionSpec> actionById,
    (bool, bool, Object?) unset,
  ) {
    final ActionSpec? action = actionById[chosen];
    if (action == null) return unset;
    return (
      true,
      true,
      {
        'event': {
          'name': action.id,
          if (action.context.isNotEmpty)
            'context': {
              for (final MapEntry<String, String> e in action.context.entries)
                e.key: {'@path': e.value},
            },
        },
      },
    );
  }

  (bool, bool, Object?) _decodeLiteralChoice(
    _TargetSpec target,
    ComponentSlot slot,
    String chosen,
    Map<String, Object?> dataModel,
    (bool, bool, Object?) unset,
  ) {
    final (bool found, Object? value) = resolveJsonPointer(dataModel, chosen);
    if (!found) return unset;
    if (slot.valueType == PropertyValueType.string && value is String) {
      return (true, true, value);
    }
    if (slot.valueType != PropertyValueType.number ||
        value is! num ||
        !value.isFinite) {
      return unset;
    }
    if (target.integerSlots.contains(slot.name)) {
      return _isIntegerValue(value) ? (true, true, value.toInt()) : unset;
    }
    return (true, true, value);
  }

  (bool, bool, Object?) _decodeSlotAnswer(
    _TargetSpec target,
    ComponentSlot slot,
    DecisionQuestion? question,
    DecisionAnswer? answer,
    Map<String, Object?> dataModel,
    Map<String, ActionSpec> actionById,
  ) {
    final (bool, bool, Object?) unset = (!slot.required, false, null);
    if (question == null || answer == null) return unset;
    if (question.kind == QuestionKind.boolean) {
      return (true, true, answer.yes >= _config.booleanThreshold);
    }
    final (String chosen, double prob) = answer.top();
    final String? omitOpt = _omitOptionForSlot(question, slot);
    if (chosen.isEmpty || !prob.isFinite || prob <= 0.0 || chosen == omitOpt) {
      return unset;
    }
    if (!question.options.contains(chosen)) {
      throw DecisionModelError(
        "Decision model chose '$chosen' for '${question.id}', which is not "
        'one of the offered options.',
        errorCode: DecisionErrorCode.decisionInvalidOption,
      );
    }
    if (slot.kind == SlotKind.staticEnum) {
      return (true, true, target.enumValueMap[slot.name]?[chosen] ?? chosen);
    }
    if (slot.kind == SlotKind.action) {
      return _decodeActionChoice(chosen, actionById, unset);
    }
    if (slot.kind == SlotKind.dataValue) {
      final Map<String, Object?>? rawMap = target.enumValueMap[slot.name];
      if (rawMap != null &&
          rawMap.containsKey(chosen) &&
          !chosen.startsWith('/')) {
        return (true, true, rawMap[chosen]);
      }
      return (true, true, {'@path': chosen});
    }
    return _decodeLiteralChoice(target, slot, chosen, dataModel, unset);
  }
}
