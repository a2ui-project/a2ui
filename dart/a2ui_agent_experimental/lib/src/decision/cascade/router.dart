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

// ignore_for_file: experimental_member_use

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent/experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:meta/meta.dart';

import '../catalog_graph.dart';
import '../internal.dart';
import '../models.dart';
import '../runtime.dart';

typedef _NodeKey = (int, String);
const int _maxGraphCacheEntries = 64;
const String _noParentSentinel = '\x00__no_parent__';

/// Machine-readable explanation for a [RouteDecision].
@experimental
enum RouteReason {
  /// The `gate:needs_ui` probability fell below the threshold.
  needsUiBelowThreshold('needs_ui_below_threshold'),

  /// A tight latency budget left no registered template to use.
  tightBudgetNoTemplates('tight_budget_no_templates'),

  /// A tight latency budget routed straight to a confident template.
  tightBudgetTemplate('tight_budget_template'),

  /// A tight latency budget found no template above the threshold.
  tightBudgetBelowTemplateThreshold('tight_budget_below_template_threshold'),

  /// The catalogs hold more components than `maxComponents` allows pruning.
  catalogExceedsMaxComponents('catalog_exceeds_max_components'),

  /// Pruning questions would exceed `maxQuestions`.
  batchExceedsMaxQuestions('batch_exceeds_max_questions'),

  /// Pruning kept no component that can root a surface.
  prunedCatalogEmpty('pruned_catalog_empty'),

  /// The pruned catalog tier was selected.
  selectedPrunedCatalog('selected_pruned_catalog'),

  /// The tier distribution had no positive mass.
  tierDistributionEmpty('tier_distribution_empty'),

  /// A registered template was selected.
  selectedTemplate('selected_template'),

  /// The sandbox app tier was selected.
  selectedSandboxApp('selected_sandbox_app'),

  /// The full catalog tier was selected.
  selectedFullCatalog('selected_full_catalog');

  const RouteReason(this.wireValue);

  final String wireValue;
}

/// Minimal interface for templates registered with [DecisionCascadeRouter].
@experimental
abstract interface class SurfaceTemplateSpec {
  String get id;
  String get description;
  String? get catalogId;
}

/// Execution tier selected by [DecisionCascadeRouter].
@experimental
enum CascadeTier {
  textOnly('text_only'),
  template('template'),
  prunedCatalog('pruned_catalog'),
  fullCatalog('full_catalog'),
  sandboxApp('sandbox_app');

  const CascadeTier(this.wireValue);

  final String wireValue;
}

/// Hook for customizing the [DecisionBatch] constructed by
/// [DecisionCascadeRouter].
@experimental
typedef CascadeBatchFormatter = DecisionBatch Function({
  required String prompt,
  required List<CatalogApi> catalogs,
  required CatalogDecisionGraph? graph,
  required List<SurfaceTemplateSpec> templates,
  required CascadeConfig config,
  required double? latencyBudgetMs,
  required bool allowSandboxApp,
  required bool includeTier,
  required bool includePrune,
  required Map<String, Object?>? context,
  required List<ConversationTurn> conversation,
  required List<InputPart> inputParts,
});

/// Thresholds and bounds controlling [DecisionCascadeRouter.route].
@experimental
@immutable
final class CascadeConfig {
  CascadeConfig({
    this.needsUiThreshold = 0.50,
    this.tightBudgetMs = 500.0,
    this.templateMinConfidence = 0.70,
    this.pruneThreshold = 0.25,
    this.maxComponents = 128,
    this.maxQuestions,
    List<String>? layoutFloor,
    this.batchFormatter,
  }) : layoutFloor = layoutFloor == null
           ? null
           : List<String>.unmodifiable(layoutFloor) {
    validateUnitInterval(needsUiThreshold, name: 'needsUiThreshold');
    validateUnitInterval(templateMinConfidence, name: 'templateMinConfidence');
    validateUnitInterval(pruneThreshold, name: 'pruneThreshold');
    if (!tightBudgetMs.isFinite || tightBudgetMs < 0.0) {
      throw ArgumentError(
        'tightBudgetMs must be non-negative, got $tightBudgetMs.',
      );
    }
    if (maxComponents < 1) {
      throw ArgumentError('maxComponents must be >= 1, got $maxComponents.');
    }
    if (maxQuestions != null && maxQuestions! < 1) {
      throw ArgumentError(
        'maxQuestions must be >= 1 when set, got $maxQuestions.',
      );
    }
  }

  final double needsUiThreshold;
  final double tightBudgetMs;
  final double templateMinConfidence;
  final double pruneThreshold;
  final int maxComponents;
  final int? maxQuestions;
  final List<String>? layoutFloor;
  final CascadeBatchFormatter? batchFormatter;
}

/// Routing decision returned by [DecisionCascadeRouter.route].
@experimental
@immutable
final class RouteDecision<T extends SurfaceTemplateSpec> {
  RouteDecision({
    required this.tier,
    required this.reason,
    List<CatalogApi> catalogs = const [],
    this.templateId,
    this.template,
    this.needsUiProbability = 0.0,
    this.tierConfidence = 0.0,
    this.templateConfidence = 0.0,
    List<DecisionAnswer> answers = const [],
  }) : catalogs = List<CatalogApi>.unmodifiable(catalogs),
       answers = List<DecisionAnswer>.unmodifiable(answers);

  final CascadeTier tier;
  final List<CatalogApi> catalogs;
  final String? templateId;
  final T? template;
  final double needsUiProbability;
  final double tierConfidence;
  final double templateConfidence;
  final RouteReason reason;
  final List<DecisionAnswer> answers;
}

List<(String, double)> _rankCandidates(
  List<String> candidates,
  Map<String, double> probabilities,
) {
  final indexed = <(int, String, double, double)>[];
  for (var i = 0; i < candidates.length; i++) {
    final String name = candidates[i];
    final double raw = probabilities[name] ?? 0.0;
    final double sortScore = raw.isFinite
        ? (-raw * 1e6).roundToDouble() / 1e6
        : double.infinity;
    indexed.add((i, name, raw, sortScore));
  }
  indexed.sort((
    (int, String, double, double) a,
    (int, String, double, double) b,
  ) {
    final int cmp = a.$4.compareTo(b.$4);
    return cmp != 0 ? cmp : a.$1.compareTo(b.$1);
  });
  return [for (final (_, String name, double prob, _) in indexed) (name, prob)];
}

int _compareNodeKeys(
  _NodeKey a,
  _NodeKey b,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex, {
  int? preferredCidIdx,
  Set<_NodeKey>? preferredKept,
}) {
  if (preferredKept != null) {
    final bool hasA = preferredKept.contains(a);
    final bool hasB = preferredKept.contains(b);
    if (hasA != hasB) return hasA ? -1 : 1;
  }
  final double scoreA = (-(scores[a] ?? 0.0) * 1e6).roundToDouble();
  final double scoreB = (-(scores[b] ?? 0.0) * 1e6).roundToDouble();
  if (scoreA != scoreB) return scoreA.compareTo(scoreB);
  if (preferredCidIdx != null) {
    final sameA = a.$1 == preferredCidIdx;
    final sameB = b.$1 == preferredCidIdx;
    if (sameA != sameB) return sameA ? -1 : 1;
  }
  return declIndex[a]!.compareTo(declIndex[b]!);
}

_NodeKey? _bestScoredKey(
  Iterable<_NodeKey> candidates,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex, {
  int? preferredCidIdx,
  Set<_NodeKey>? preferredKept,
}) {
  final List<_NodeKey> items = candidates.toList();
  if (items.isEmpty) return null;
  items.sort(
    (_NodeKey a, _NodeKey b) => _compareNodeKeys(
      a,
      b,
      scores,
      declIndex,
      preferredCidIdx: preferredCidIdx,
      preferredKept: preferredKept,
    ),
  );
  return items.first;
}

bool _isSurfaceEligible(ComponentNodeSpec? spec) =>
    spec == null ||
    spec.allowedParents.isEmpty ||
    spec.allowedParents.contains('Surface');

bool _edgeAllowed(
  ComponentNodeSpec? parentSpec,
  String parentName,
  ComponentNodeSpec? childSpec,
  String childName,
) {
  if (childSpec != null &&
      childSpec.allowedParents.isNotEmpty &&
      !childSpec.allowedParents.contains(parentName)) {
    return false;
  }
  if (parentSpec != null &&
      parentSpec.allowedChildren.isNotEmpty &&
      !parentSpec.allowedChildren.contains(childName)) {
    return false;
  }
  return true;
}

void _addAllowedParentEdges(
  _NodeKey childKey,
  ComponentNodeSpec childSpec,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, List<_NodeKey>> childrenByParent,
) {
  for (final String parentName in childSpec.allowedParents) {
    for (final _NodeKey parentKey in keysByName[parentName] ?? const []) {
      if (_edgeAllowed(specs[parentKey], parentName, childSpec, childKey.$2)) {
        childrenByParent[parentKey]!.add(childKey);
      }
    }
  }
}

Map<_NodeKey, int> _computeSurfaceDistances(
  List<_NodeKey> allKeys,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<String, List<_NodeKey>> keysByName,
) {
  final childrenByParent = <_NodeKey, List<_NodeKey>>{
    for (final _NodeKey k in allKeys) k: [],
  };
  for (final childKey in allKeys) {
    final ComponentNodeSpec? childSpec = specs[childKey];
    if (childSpec == null || childSpec.allowedParents.isEmpty) continue;
    _addAllowedParentEdges(
      childKey,
      childSpec,
      specs,
      keysByName,
      childrenByParent,
    );
  }
  final distances = <_NodeKey, int>{
    for (final _NodeKey k in allKeys)
      if (_isSurfaceEligible(specs[k])) k: 0,
  };
  final queue = Queue<_NodeKey>()..addAll(distances.keys);
  while (queue.isNotEmpty) {
    final _NodeKey parentKey = queue.removeFirst();
    final int nextDist = distances[parentKey]! + 1;
    for (final _NodeKey childKey in childrenByParent[parentKey]!) {
      if (distances.containsKey(childKey)) continue;
      distances[childKey] = nextDist;
      queue.add(childKey);
    }
  }
  return distances;
}

Set<_NodeKey> _keptReachingSurface(
  Set<_NodeKey> kept,
  Map<_NodeKey, ComponentNodeSpec?> specs,
) {
  final reaching = <_NodeKey>{
    for (final _NodeKey k in kept)
      if (_isSurfaceEligible(specs[k])) k,
  };
  final queue = Queue<_NodeKey>()..addAll(reaching);
  while (queue.isNotEmpty) {
    final _NodeKey parentKey = queue.removeFirst();
    final ComponentNodeSpec? parentSpec = specs[parentKey];
    for (final childKey in kept) {
      if (!reaching.contains(childKey) &&
          _edgeAllowed(
            parentSpec,
            parentKey.$2,
            specs[childKey],
            childKey.$2,
          )) {
        reaching.add(childKey);
        queue.add(childKey);
      }
    }
  }
  return reaching;
}

List<_NodeKey> _validUpwardParents(
  _NodeKey currKey,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, int> distToSurface,
) {
  final ComponentNodeSpec? currSpec = specs[currKey];
  if (currSpec == null) return const [];
  final int currDist = distToSurface[currKey]!;
  return [
    for (final String parentName in currSpec.allowedParents)
      for (final _NodeKey parentKey in keysByName[parentName] ?? const [])
        if (distToSurface.containsKey(parentKey) &&
            distToSurface[parentKey]! < currDist &&
            _edgeAllowed(specs[parentKey], parentName, currSpec, currKey.$2))
          parentKey,
  ];
}

List<_NodeKey>? _findUpwardPath(
  _NodeKey start,
  Set<_NodeKey> kept,
  Set<_NodeKey> reaching,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex,
  Map<_NodeKey, int> distToSurface,
) {
  var curr = start;
  final path = <_NodeKey>[];
  while (!reaching.contains(curr) && !_isSurfaceEligible(specs[curr])) {
    final _NodeKey? bestParent = _bestScoredKey(
      _validUpwardParents(curr, specs, keysByName, distToSurface),
      scores,
      declIndex,
      preferredCidIdx: curr.$1,
      preferredKept: kept,
    );
    if (bestParent == null) return null;
    path.add(bestParent);
    curr = bestParent;
  }
  return path;
}

void _expandReaching(
  Set<_NodeKey> kept,
  Set<_NodeKey> reaching,
  Iterable<_NodeKey> seeds,
  Map<_NodeKey, ComponentNodeSpec?> specs,
) {
  final queue = Queue<_NodeKey>()
    ..addAll([
      for (final _NodeKey n in seeds)
        if (reaching.add(n)) n,
    ]);
  while (queue.isNotEmpty) {
    final _NodeKey parentKey = queue.removeFirst();
    final ComponentNodeSpec? parentSpec = specs[parentKey];
    for (final childKey in kept) {
      if (reaching.contains(childKey)) continue;
      if (_edgeAllowed(
        parentSpec,
        parentKey.$2,
        specs[childKey],
        childKey.$2,
      )) {
        reaching.add(childKey);
        queue.add(childKey);
      }
    }
  }
}

bool _closeUpward(
  Set<_NodeKey> kept,
  List<_NodeKey> allKeys,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex,
  Map<_NodeKey, int> distToSurface,
) {
  var added = false;
  final Set<_NodeKey> reaching = _keptReachingSurface(kept, specs);
  for (final key in allKeys) {
    if (!kept.contains(key) ||
        reaching.contains(key) ||
        !distToSurface.containsKey(key)) {
      continue;
    }
    final List<_NodeKey>? path = _findUpwardPath(
      key,
      kept,
      reaching,
      keysByName,
      specs,
      scores,
      declIndex,
      distToSurface,
    );
    if (path == null) continue;
    for (final _NodeKey node in path) {
      if (kept.add(node)) added = true;
    }
    _expandReaching(kept, reaching, [...path, key], specs);
  }
  return added;
}

List<_NodeKey> _validChildrenFor(
  _NodeKey parentKey,
  ComponentNodeSpec spec,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, ComponentNodeSpec?> specs,
) => [
  for (final String childName in spec.allowedChildren)
    for (final _NodeKey childKey in keysByName[childName] ?? const [])
      if (_edgeAllowed(spec, parentKey.$2, specs[childKey], childName))
        childKey,
];

bool _closeDownward(
  Set<_NodeKey> kept,
  List<_NodeKey> allKeys,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex,
) {
  var added = false;
  for (final key in allKeys) {
    if (!kept.contains(key)) continue;
    final ComponentNodeSpec? spec = specs[key];
    if (spec == null || spec.allowedChildren.isEmpty) continue;
    final List<_NodeKey> validChildren = _validChildrenFor(
      key,
      spec,
      keysByName,
      specs,
    );
    if (validChildren.isEmpty || validChildren.any(kept.contains)) continue;
    final _NodeKey? topChild = _bestScoredKey(
      validChildren,
      scores,
      declIndex,
      preferredCidIdx: key.$1,
    );
    if (topChild != null && kept.add(topChild)) added = true;
  }
  return added;
}

bool _isStringLeafSpec(ComponentNodeSpec spec) =>
    !spec.isContainer &&
    spec.slots.any(
      (ComponentSlot s) =>
          (s.kind == SlotKind.dataValue ||
              s.kind == SlotKind.literalPrimitive) &&
          s.valueType == PropertyValueType.string,
    );

bool _hasSlotKind(ComponentNodeSpec spec, SlotKind kind) =>
    spec.slots.any((ComponentSlot s) => s.kind == kind);

List<_NodeKey> _filterKeysBySpec(
  List<_NodeKey> allKeys,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  bool Function(ComponentNodeSpec) predicate,
) => [
  for (final _NodeKey key in allKeys)
    if (specs[key] case final ComponentNodeSpec spec when predicate(spec)) key,
];

Set<_NodeKey> _deriveStructuralFloor(
  List<_NodeKey> allKeys,
  Map<_NodeKey, ComponentNodeSpec?> specs,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, int> declIndex,
) {
  final buckets = <List<_NodeKey>>[
    _filterKeysBySpec(
      allKeys,
      specs,
      (ComponentNodeSpec s) =>
          _isSurfaceEligible(s) && _hasSlotKind(s, SlotKind.childList),
    ),
    _filterKeysBySpec(
      allKeys,
      specs,
      (ComponentNodeSpec s) =>
          _isSurfaceEligible(s) && _hasSlotKind(s, SlotKind.child),
    ),
    _filterKeysBySpec(allKeys, specs, _isStringLeafSpec),
    _filterKeysBySpec(allKeys, specs, (ComponentNodeSpec s) => s.hasActionSlot),
  ];
  return {
    for (final List<_NodeKey> bucket in buckets)
      if (_bestScoredKey(bucket, scores, declIndex) case final _NodeKey w) w,
  };
}

ComponentNodeSpec? _effectiveNodeSpec(
  CatalogDecisionGraph graph,
  CatalogApi catalog,
  String compName,
  ComponentApi api,
) {
  final ComponentNodeSpec? spec = graph.getComponentByKey((
    catalog.id,
    compName,
  ));
  if (spec == null) return null;
  final bool noParents =
      api.allowedParents != null && api.allowedParents!.isEmpty;
  final bool noChildren =
      api.allowedChildren != null && api.allowedChildren!.isEmpty;
  if (!noParents && !noChildren) return spec;
  return ComponentNodeSpec(
    name: spec.name,
    catalogId: spec.catalogId,
    description: spec.description,
    slots: spec.slots,
    isContainer: spec.isContainer,
    hasActionSlot: spec.hasActionSlot,
    allowedParents: noParents ? const [_noParentSentinel] : spec.allowedParents,
    allowedChildren: noChildren
        ? const [_noParentSentinel]
        : spec.allowedChildren,
  );
}

DecisionAnswer _requireAnswer(
  Map<String, DecisionAnswer> answerMap,
  String questionId,
) {
  final DecisionAnswer? answer = answerMap[questionId];
  if (answer == null) {
    throw DecisionModelError(
      "Missing required answer for cascade question '$questionId'.",
      errorCode: DecisionErrorCode.decisionContractError,
    );
  }
  return answer;
}

DecisionQuestion _requireQuestion(DecisionBatch batch, String questionId) {
  for (final DecisionQuestion q in batch.questions) {
    if (q.id == questionId) return q;
  }
  throw DecisionModelError(
    "Missing required cascade question '$questionId' in DecisionBatch.",
    errorCode: DecisionErrorCode.decisionContractError,
  );
}

void _indexPruneNodes(
  List<CatalogApi> catalogs,
  CatalogDecisionGraph graph,
  Map<String, DecisionAnswer> answers,
  List<_NodeKey> allKeys,
  Map<_NodeKey, int> declIndex,
  Map<String, List<_NodeKey>> keysByName,
  Map<_NodeKey, double> scores,
  Map<_NodeKey, ComponentNodeSpec?> specs,
) {
  for (var cidIdx = 0; cidIdx < catalogs.length; cidIdx++) {
    final CatalogApi catalog = catalogs[cidIdx];
    for (final MapEntry<String, ComponentApi> entry
        in catalog.components.entries) {
      final (int, String) key = (cidIdx, entry.key);
      declIndex[key] = allKeys.length;
      allKeys.add(key);
      keysByName.putIfAbsent(entry.key, () => []).add(key);
      scores[key] = _requireAnswer(answers, 'prune:$cidIdx:${entry.key}').yes;
      specs[key] = _effectiveNodeSpec(graph, catalog, entry.key, entry.value);
    }
  }
}

List<CatalogApi> _buildPrunedCatalogList(
  List<CatalogApi> catalogs,
  Set<_NodeKey> kept,
) {
  final prunedCatalogs = <CatalogApi>[];
  for (var cidIdx = 0; cidIdx < catalogs.length; cidIdx++) {
    final CatalogApi catalog = catalogs[cidIdx];
    final List<String> orderedKept = [
      for (final String name in catalog.components.keys)
        if (kept.contains((cidIdx, name))) name,
    ];
    if (orderedKept.isEmpty && catalog.functions.isEmpty) continue;
    prunedCatalogs.add(
      ComponentPruningTransformer(orderedKept).transform(catalog),
    );
  }
  return prunedCatalogs;
}

List<CatalogApi>? _pruneCatalogs(
  List<CatalogApi> catalogs,
  CatalogDecisionGraph graph,
  Map<String, DecisionAnswer> answers,
  CascadeConfig config,
) {
  final allKeys = <_NodeKey>[];
  final declIndex = <_NodeKey, int>{};
  final keysByName = <String, List<_NodeKey>>{};
  final scores = <_NodeKey, double>{};
  final specs = <_NodeKey, ComponentNodeSpec?>{};
  _indexPruneNodes(
    catalogs,
    graph,
    answers,
    allKeys,
    declIndex,
    keysByName,
    scores,
    specs,
  );

  final kept = <_NodeKey>{
    for (final _NodeKey k in allKeys)
      if (scores[k]! >= config.pruneThreshold) k,
  };
  if (config.layoutFloor == null) {
    kept.addAll(_deriveStructuralFloor(allKeys, specs, scores, declIndex));
  } else {
    final Set<String> floorNames = config.layoutFloor!.toSet();
    kept.addAll(allKeys.where((_NodeKey k) => floorNames.contains(k.$2)));
  }

  final Map<_NodeKey, int> distToSurface = _computeSurfaceDistances(
    allKeys,
    specs,
    keysByName,
  );
  for (var i = 0; i <= allKeys.length; i++) {
    final bool up = _closeUpward(
      kept,
      allKeys,
      keysByName,
      specs,
      scores,
      declIndex,
      distToSurface,
    );
    final bool down = _closeDownward(
      kept,
      allKeys,
      keysByName,
      specs,
      scores,
      declIndex,
    );
    if (!up && !down) break;
  }

  kept.retainAll(_keptReachingSurface(kept, specs));
  if (!kept.any((_NodeKey k) => _isSurfaceEligible(specs[k]))) return null;
  return _buildPrunedCatalogList(catalogs, kept);
}

DecisionQuestion _buildTierQuestion(
  List<SurfaceTemplateSpec> templates,
  bool allowSandboxApp,
) => DecisionQuestion(
  id: 'route:tier',
  kind: QuestionKind.choice,
  prompt: 'Which rendering tier best fits this request?',
  options: [
    if (templates.isNotEmpty) CascadeTier.template.wireValue,
    CascadeTier.prunedCatalog.wireValue,
    CascadeTier.fullCatalog.wireValue,
    if (allowSandboxApp) CascadeTier.sandboxApp.wireValue,
  ],
  optionTexts: [
    if (templates.isNotEmpty)
      'Match a pre-registered UI surface template directly.',
    'Generate a UI surface with a pruned component subset.',
    'Generate a UI surface with the full component catalogs.',
    if (allowSandboxApp)
      'Launch an interactive sandbox app beyond standard components.',
  ],
  allowNone: false,
);

void _appendPruneQuestions(
  List<DecisionQuestion> questions,
  List<CatalogApi> catalogs,
  CatalogDecisionGraph graph,
) {
  for (var cidIdx = 0; cidIdx < catalogs.length; cidIdx++) {
    final CatalogApi cat = catalogs[cidIdx];
    for (final String compName in cat.components.keys) {
      final ComponentNodeSpec? spec = graph.getComponentByKey((
        cat.id,
        compName,
      ));
      final String desc = spec?.description ?? '';
      questions.add(
        DecisionQuestion(
          id: 'prune:$cidIdx:$compName',
          kind: QuestionKind.boolean,
          prompt: desc.isNotEmpty
              ? "Keep component '$compName' ($desc) for this UI?"
              : "Keep component '$compName' for this UI?",
          allowNone: false,
        ),
      );
    }
  }
}

DecisionBatch _buildCascadeBatch({
  required String prompt,
  required List<CatalogApi> catalogs,
  required CatalogDecisionGraph? graph,
  required List<SurfaceTemplateSpec> templates,
  required CascadeConfig config,
  required double? latencyBudgetMs,
  required bool allowSandboxApp,
  required bool includeTier,
  required bool includePrune,
  required Map<String, Object?>? context,
  required List<ConversationTurn> conversation,
  required List<InputPart> inputParts,
}) {
  final questions = <DecisionQuestion>[
    DecisionQuestion(
      id: 'gate:needs_ui',
      kind: QuestionKind.boolean,
      prompt:
          'Does this request benefit from a visual UI surface over plain text?',
      context: const {
        'yes': 'Structured or interactive UI improves clarity or usability.',
        'no': 'A plain text response answers the request directly.',
      },
      allowNone: false,
    ),
    if (includeTier) _buildTierQuestion(templates, allowSandboxApp),
    if (templates.isNotEmpty)
      DecisionQuestion(
        id: 'route:template',
        kind: QuestionKind.choice,
        prompt: 'Which registered UI surface template matches this request?',
        options: [for (final SurfaceTemplateSpec t in templates) t.id],
        optionTexts: [
          for (final SurfaceTemplateSpec t in templates) t.description,
        ],
        allowNone: true,
      ),
  ];
  if (includePrune && graph != null) {
    _appendPruneQuestions(questions, catalogs, graph);
  }
  final String catalogSummary = catalogs
      .map((CatalogApi c) => '${c.id} (${c.components.length} components)')
      .join(', ');
  final stateLines = <String>[
    'User request: $prompt',
    'Catalogs: $catalogSummary',
    'Registered templates: ${templates.length}',
    'Sandbox app allowed: $allowSandboxApp',
    if (latencyBudgetMs != null)
      'Latency budget (ms): ${latencyBudgetMs.toStringAsFixed(1)}',
  ];
  return DecisionBatch(
    sharedContext: context ?? const {},
    questions: questions,
    state: stateLines.join('\n'),
    conversation: conversation,
    inputParts: inputParts,
  );
}

/// Single-batch cascade router gating UI rendering, tier selection, and
/// closure-preserving catalog pruning.
@experimental
class DecisionCascadeRouter<T extends SurfaceTemplateSpec> {
  DecisionCascadeRouter(
    this._decisionModel, {
    List<T> templates = const [],
    CascadeConfig? config,
  }) : _templates = List<T>.unmodifiable(templates),
       _config = config ?? CascadeConfig() {
    for (final T tmpl in _templates) {
      if (tmpl.id == 'none') {
        throw ArgumentError(
          "Template id 'none' is reserved for no-template selection.",
        );
      }
      if (_templatesById.containsKey(tmpl.id)) {
        throw ArgumentError("Duplicate template id '${tmpl.id}'.");
      }
      _templatesById[tmpl.id] = tmpl;
    }
  }

  final DecisionModel _decisionModel;
  final List<T> _templates;
  final Map<String, T> _templatesById = {};
  final CascadeConfig _config;
  final LinkedHashMap<String, CatalogDecisionGraph> _graphCache =
      LinkedHashMap();

  static bool _sameCatalogInstances(List<CatalogApi> a, List<CatalogApi> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!identical(a[i], b[i])) return false;
    }
    return true;
  }

  CatalogDecisionGraph _getOrBuildGraph(List<CatalogApi> catalogs) {
    final String key = catalogs
        .map((CatalogApi c) => '${identityHashCode(c)}:${c.id}')
        .join('|');
    final CatalogDecisionGraph? cached = _graphCache[key];
    if (cached != null && _sameCatalogInstances(cached.catalogs, catalogs)) {
      _graphCache.remove(key);
      _graphCache[key] = cached;
      return cached;
    }
    final graph = CatalogDecisionGraph(catalogs);
    _graphCache.remove(key);
    _graphCache[key] = graph;
    if (_graphCache.length > _maxGraphCacheEntries) {
      _graphCache.remove(_graphCache.keys.first);
    }
    return graph;
  }

  (T?, double) _selectTemplate(List<T> activeTemplates, DecisionAnswer answer) {
    final candidates = <String>[
      for (final T t in activeTemplates) t.id,
      'none',
    ];
    final (String winnerId, double winnerProb) = _rankCandidates(
      candidates,
      answer.distribution.probabilities,
    ).first;
    if (winnerId == 'none' || !winnerProb.isFinite || winnerProb <= 0.0) {
      return (null, winnerProb.isFinite ? winnerProb : 0.0);
    }
    return (_templatesById[winnerId], winnerProb);
  }

  void _validateRouteInputs(
    List<CatalogApi> catalogs,
    double? latencyBudgetMs,
  ) {
    if (catalogs.isEmpty) {
      throw ArgumentError(
        'DecisionCascadeRouter.route requires at least one catalog.',
      );
    }
    if (latencyBudgetMs != null &&
        (!latencyBudgetMs.isFinite || latencyBudgetMs <= 0.0)) {
      throw ArgumentError(
        'latencyBudgetMs must be positive, got $latencyBudgetMs.',
      );
    }
    CatalogSchemaInspector.forCatalogs(catalogs);
  }

  /// Evaluates UI gating, tier routing, and component pruning in one batch.
  ///
  /// Throws [A2uiCatalogError] when [catalogs] mix protocol versions or
  /// combine several catalogs before v1.0. Deprecated v0.8
  /// catalogs never reach the router: `Catalog.fromJson` rejects a document
  /// that declares `protocolVersion` 0.8 with [A2uiCatalogError].
  Future<RouteDecision<T>> route(
    String prompt,
    List<CatalogApi> catalogs, {
    double? latencyBudgetMs,
    bool allowSandboxApp = false,
    Map<String, Object?>? context,
    List<ConversationTurn> conversation = const [],
    List<InputPart> inputParts = const [],
    Duration? timeout,
  }) async {
    _validateRouteInputs(catalogs, latencyBudgetMs);
    final Set<String> activeCatalogIds = {
      for (final CatalogApi c in catalogs) c.id,
    };
    final List<T> activeTemplates = [
      for (final T tmpl in _templates)
        if (tmpl.catalogId == null || activeCatalogIds.contains(tmpl.catalogId))
          tmpl,
    ];
    final bool tightBudget =
        latencyBudgetMs != null && latencyBudgetMs < _config.tightBudgetMs;
    final bool includeTier = !tightBudget;
    final int baseQuestionCount =
        1 + (includeTier ? 1 : 0) + (activeTemplates.isNotEmpty ? 1 : 0);
    final int totalComponents = catalogs.fold<int>(
      0,
      (int sum, CatalogApi c) => sum + c.components.length,
    );
    final bool exceedsMaxComponents = totalComponents > _config.maxComponents;
    final bool exceedsMaxQuestions =
        _config.maxQuestions != null &&
        (baseQuestionCount + totalComponents) > _config.maxQuestions!;
    final bool includePrune =
        !tightBudget && !exceedsMaxComponents && !exceedsMaxQuestions;

    final CatalogDecisionGraph? graph = includePrune
        ? _getOrBuildGraph(catalogs)
        : null;
    final CascadeBatchFormatter formatter =
        _config.batchFormatter ?? _buildCascadeBatch;
    final DecisionBatch batch = formatter(
      prompt: prompt,
      catalogs: catalogs,
      graph: graph,
      templates: activeTemplates,
      config: _config,
      latencyBudgetMs: latencyBudgetMs,
      allowSandboxApp: allowSandboxApp,
      includeTier: includeTier,
      includePrune: includePrune,
      context: context,
      conversation: conversation,
      inputParts: inputParts,
    );

    final List<DecisionAnswer> answers = await invokeDecisionModel(
      _decisionModel,
      batch,
      timeout: timeout,
    );
    final answerMap = <String, DecisionAnswer>{
      for (final DecisionAnswer a in answers) a.questionId: a,
    };
    final double needsUiProb = _requireAnswer(answerMap, 'gate:needs_ui').yes;
    if (!needsUiProb.isFinite || needsUiProb < _config.needsUiThreshold) {
      final safeProb = needsUiProb.isFinite ? needsUiProb : 0.0;
      return RouteDecision<T>(
        tier: CascadeTier.textOnly,
        needsUiProbability: safeProb,
        tierConfidence: 1.0 - safeProb,
        reason: RouteReason.needsUiBelowThreshold,
        answers: answers,
      );
    }
    if (tightBudget) {
      return _resolveTightBudget(
        catalogs,
        activeTemplates,
        answerMap,
        needsUiProb,
        answers,
      );
    }
    return _resolveNormalBudget(
      catalogs,
      graph,
      activeTemplates,
      batch,
      answerMap,
      needsUiProb,
      answers,
      exceedsMaxComponents: exceedsMaxComponents,
      exceedsMaxQuestions: exceedsMaxQuestions,
    );
  }

  RouteDecision<T> _resolveTightBudget(
    List<CatalogApi> catalogs,
    List<T> activeTemplates,
    Map<String, DecisionAnswer> answerMap,
    double needsUiProb,
    List<DecisionAnswer> answers,
  ) {
    if (activeTemplates.isEmpty) {
      return RouteDecision<T>(
        tier: CascadeTier.textOnly,
        needsUiProbability: needsUiProb,
        tierConfidence: 1.0,
        reason: RouteReason.tightBudgetNoTemplates,
        answers: answers,
      );
    }
    final (T? tmpl, double tmplProb) = _selectTemplate(
      activeTemplates,
      _requireAnswer(answerMap, 'route:template'),
    );
    if (tmpl != null && tmplProb >= _config.templateMinConfidence) {
      return RouteDecision<T>(
        tier: CascadeTier.template,
        catalogs: catalogs,
        templateId: tmpl.id,
        template: tmpl,
        needsUiProbability: needsUiProb,
        tierConfidence: tmplProb,
        templateConfidence: tmplProb,
        reason: RouteReason.tightBudgetTemplate,
        answers: answers,
      );
    }
    return RouteDecision<T>(
      tier: CascadeTier.textOnly,
      needsUiProbability: needsUiProb,
      tierConfidence: 1.0 - (tmpl != null ? tmplProb : 0.0),
      reason: RouteReason.tightBudgetBelowTemplateThreshold,
      answers: answers,
    );
  }

  RouteDecision<T> _resolveNormalBudget(
    List<CatalogApi> catalogs,
    CatalogDecisionGraph? graph,
    List<T> activeTemplates,
    DecisionBatch batch,
    Map<String, DecisionAnswer> answerMap,
    double needsUiProb,
    List<DecisionAnswer> answers, {
    required bool exceedsMaxComponents,
    required bool exceedsMaxQuestions,
  }) {
    final DecisionQuestion tierQuestion = _requireQuestion(batch, 'route:tier');
    final List<(String, double)> rankedTiers = _rankCandidates(
      tierQuestion.options,
      _requireAnswer(answerMap, 'route:tier').distribution.probabilities,
    );
    if (rankedTiers.isEmpty) {
      throw DecisionModelError(
        "Cascade question 'route:tier' has no candidate options.",
        errorCode: DecisionErrorCode.decisionContractError,
      );
    }
    var (String chosenTier, double tierProb) = rankedTiers.first;
    if (!tierProb.isFinite || tierProb <= 0.0) {
      return RouteDecision<T>(
        tier: CascadeTier.fullCatalog,
        catalogs: catalogs,
        needsUiProbability: needsUiProb,
        reason: RouteReason.tierDistributionEmpty,
        answers: answers,
      );
    }
    if (chosenTier == CascadeTier.template.wireValue) {
      final (T? tmpl, double tmplProb) = _selectTemplate(
        activeTemplates,
        _requireAnswer(answerMap, 'route:template'),
      );
      if (tmpl != null && tmplProb >= _config.templateMinConfidence) {
        return RouteDecision<T>(
          tier: CascadeTier.template,
          catalogs: catalogs,
          templateId: tmpl.id,
          template: tmpl,
          needsUiProbability: needsUiProb,
          tierConfidence: tierProb,
          templateConfidence: tmplProb,
          reason: RouteReason.selectedTemplate,
          answers: answers,
        );
      }
      final Iterable<(String, double)> nonTemplateTiers = rankedTiers.where(
        ((String, double) e) => e.$1 != CascadeTier.template.wireValue,
      );
      if (nonTemplateTiers.isEmpty) {
        throw DecisionModelError(
          "Cascade question 'route:tier' has no non-template fallback option.",
          errorCode: DecisionErrorCode.decisionContractError,
        );
      }
      final (String fallbackTier, double fallbackProb) = nonTemplateTiers.first;
      chosenTier = fallbackTier;
      tierProb = fallbackProb;
      if (!tierProb.isFinite || tierProb <= 0.0) {
        return RouteDecision<T>(
          tier: CascadeTier.fullCatalog,
          catalogs: catalogs,
          needsUiProbability: needsUiProb,
          reason: RouteReason.tierDistributionEmpty,
          answers: answers,
        );
      }
    }
    if (chosenTier == CascadeTier.prunedCatalog.wireValue) {
      return _resolvePrunedTier(
        catalogs,
        graph,
        answerMap,
        needsUiProb,
        tierProb,
        answers,
        exceedsMaxComponents: exceedsMaxComponents,
        exceedsMaxQuestions: exceedsMaxQuestions,
      );
    }
    if (chosenTier == CascadeTier.sandboxApp.wireValue) {
      return RouteDecision<T>(
        tier: CascadeTier.sandboxApp,
        catalogs: catalogs,
        needsUiProbability: needsUiProb,
        tierConfidence: tierProb,
        reason: RouteReason.selectedSandboxApp,
        answers: answers,
      );
    }
    return RouteDecision<T>(
      tier: CascadeTier.fullCatalog,
      catalogs: catalogs,
      needsUiProbability: needsUiProb,
      tierConfidence: tierProb,
      reason: RouteReason.selectedFullCatalog,
      answers: answers,
    );
  }

  RouteDecision<T> _resolvePrunedTier(
    List<CatalogApi> catalogs,
    CatalogDecisionGraph? graph,
    Map<String, DecisionAnswer> answerMap,
    double needsUiProb,
    double tierProb,
    List<DecisionAnswer> answers, {
    required bool exceedsMaxComponents,
    required bool exceedsMaxQuestions,
  }) {
    if (exceedsMaxComponents) {
      return RouteDecision<T>(
        tier: CascadeTier.fullCatalog,
        catalogs: catalogs,
        needsUiProbability: needsUiProb,
        tierConfidence: tierProb,
        reason: RouteReason.catalogExceedsMaxComponents,
        answers: answers,
      );
    }
    if (exceedsMaxQuestions || graph == null) {
      return RouteDecision<T>(
        tier: CascadeTier.fullCatalog,
        catalogs: catalogs,
        needsUiProbability: needsUiProb,
        tierConfidence: tierProb,
        reason: RouteReason.batchExceedsMaxQuestions,
        answers: answers,
      );
    }
    final List<CatalogApi>? pruned = _pruneCatalogs(
      catalogs,
      graph,
      answerMap,
      _config,
    );
    if (pruned == null ||
        !pruned.any((CatalogApi c) => c.components.isNotEmpty)) {
      return RouteDecision<T>(
        tier: CascadeTier.fullCatalog,
        catalogs: catalogs,
        needsUiProbability: needsUiProb,
        tierConfidence: tierProb,
        reason: RouteReason.prunedCatalogEmpty,
        answers: answers,
      );
    }
    return RouteDecision<T>(
      tier: CascadeTier.prunedCatalog,
      catalogs: pruned,
      needsUiProbability: needsUiProb,
      tierConfidence: tierProb,
      reason: RouteReason.selectedPrunedCatalog,
      answers: answers,
    );
  }
}
