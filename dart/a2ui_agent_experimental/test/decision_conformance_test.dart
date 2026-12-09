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

import 'dart:io';

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';
import 'package:yaml/yaml.dart';

String _conformanceDir() {
  Directory dir = Directory.current.absolute;
  for (var i = 0; i < 6; i++) {
    final candidate = Directory(
      '${dir.path}/conformance/experimental/decision',
    );
    if (candidate.existsSync()) return candidate.path;
    dir = dir.parent;
  }
  throw StateError('Could not locate conformance/experimental/decision/');
}

Object? _toPlain(Object? value) {
  if (value is YamlMap) {
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in value.entries)
        entry.key.toString(): _toPlain(entry.value),
    };
  }
  if (value is YamlList) {
    return <Object?>[for (final Object? item in value) _toPlain(item)];
  }
  return value;
}

List<Map<String, Object?>> _loadSuite(String filename) {
  final file = File('${_conformanceDir()}/$filename');
  final Object? parsed = _toPlain(loadYaml(file.readAsStringSync()));
  final list = parsed! as List<Object?>;
  return [for (final Object? item in list) item! as Map<String, Object?>];
}

/// Converts YAML float seconds into a [Duration].
Duration _seconds(Object? value) => Duration(
  microseconds: ((value! as num) * Duration.microsecondsPerSecond).round(),
);

final class _SimpleTemplateSpec implements SurfaceTemplateSpec {
  const _SimpleTemplateSpec({
    required this.id,
    required this.description,
    this.catalogId,
  });

  @override
  final String id;

  @override
  final String description;

  @override
  final String? catalogId;
}

void main() {
  group('conformance/experimental/decision/kernel.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('kernel.yaml')) {
      test(c['name']! as String, () => _runKernelCase(c));
    }
  });

  group('conformance/experimental/decision/payload.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('payload.yaml')) {
      test(c['name']! as String, () => _runPayloadCase(c));
    }
  });

  group('conformance/experimental/decision/cascade.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('cascade.yaml')) {
      test(c['name']! as String, () => _runCascadeCase(c));
    }
  });

  group('conformance/experimental/decision/binder.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('binder.yaml')) {
      test(c['name']! as String, () => _runBinderCase(c));
    }
  });

  group('conformance/experimental/decision/rpc.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('rpc.yaml')) {
      test(c['name']! as String, () => _runRpcCase(c));
    }
  });

  group('conformance/experimental/decision/gated.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('gated.yaml')) {
      test(c['name']! as String, () => _runGatedCase(c));
    }
  });

  group('conformance/experimental/decision/prose.yaml', () {
    for (final Map<String, Object?> c in _loadSuite('prose.yaml')) {
      test(c['name']! as String, () => _runProseCase(c));
    }
  });
}

Future<void> _runKernelCase(Map<String, Object?> c) async {
  final op = c['operation']! as String;
  switch (op) {
    case 'ask':
      await _runKernelAsk(c);
    case 'calibration':
      _runKernelCalibration(c);
    case 'catalog_graph':
      _runKernelCatalogGraph(c);
    case 'invoke_errors':
      await _runKernelInvokeErrors(c);
    default:
      fail('Unknown kernel operation: $op');
  }
}

Future<void> _runKernelAsk(Map<String, Object?> c) async {
  final model = MockDecisionModel(
    scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
  );
  final Map<String, Object?> rawQuestions = (c['questions']! as Map)
      .cast<String, Object?>();
  final questions = <String, QuestionSpec>{};
  for (final MapEntry<String, Object?> entry in rawQuestions.entries) {
    final spec = entry.value! as Map<String, Object?>;
    final kind = spec['kind']! as String;
    questions[entry.key] = switch (kind) {
      'yes_no' => yesNo(spec['prompt']! as String),
      'choice' => choice(
        spec['prompt']! as String,
        (spec['options']! as List<Object?>).cast<String>(),
        allowNone: (spec['allow_none'] as bool?) ?? true,
      ),
      'score' => score(
        spec['prompt']! as String,
        (spec['levels']! as List<Object?>).cast<String>(),
      ),
      _ => throw ArgumentError('Unknown question kind: $kind'),
    };
  }
  final DecisionAnswers answers = await ask(
    model.call,
    state: c['state']! as String,
    questions: questions,
  );
  final Map<String, Object?> expected = (c['expect']! as Map)
      .cast<String, Object?>();
  for (final MapEntry<String, Object?> entry in expected.entries) {
    final exp = entry.value! as Map<String, Object?>;
    final DecisionAnswer ans = answers.require(entry.key);
    final (String topLabel, double topProb) = ans.top();
    expect(topLabel, exp['top_label']);
    if (exp['yes_min'] case final num minYes) {
      expect(ans.yes, greaterThanOrEqualTo(minYes.toDouble()));
    }
    if (exp['confidence_min'] case final num minConf) {
      expect(topProb, greaterThanOrEqualTo(minConf.toDouble()));
    }
    if (exp['expected_value_min'] case final num minExp) {
      expect(ans.expected, isNotNull);
      expect(ans.expected!, greaterThanOrEqualTo(minExp.toDouble()));
    }
  }
}

void _runKernelCalibration(Map<String, Object?> c) {
  final cal = Calibration(temperature: (c['temperature']! as num).toDouble());
  final rawProbs = <String, double>{
    for (final MapEntry<Object?, Object?> e
        in (c['raw_probabilities']! as Map).entries)
      e.key.toString(): (e.value! as num).toDouble(),
  };
  final Map<String, double> calibrated = cal.apply(rawProbs);
  final qSpec = c['question']! as Map<String, Object?>;
  final question = DecisionQuestion(
    id: qSpec['id']! as String,
    kind: QuestionKind.fromWireValue(qSpec['kind']! as String),
    prompt: qSpec['prompt']! as String,
    allowNone: false,
  );
  final DecisionAnswer ans = answerFromDistribution(
    question,
    DecisionDistribution(calibrated),
  );
  final exp = c['expect']! as Map<String, Object?>;
  expect(ans.top().$1, exp['top_label']);
  expect(ans.yes, greaterThan((exp['yes_gt']! as num).toDouble()));
  final double sum = calibrated.values.fold(0.0, (double a, double b) => a + b);
  expect(sum, closeTo((exp['prob_sum']! as num).toDouble(), 1e-6));
}

void _runKernelCatalogGraph(Map<String, Object?> c) {
  final List<CatalogApi> catalogs = [
    for (final Object? doc in c['catalogs']! as List<Object?>)
      Catalog.fromJson(doc! as Map<String, Object?>),
  ];
  final graph = CatalogDecisionGraph(catalogs);
  final exp = c['expect']! as Map<String, Object?>;
  expect(graph.protocolVersion.jsonValue, exp['protocol_version']);
  expect(graph.surfaceCatalogId, exp['surface_catalog_id']);
  if (exp['bare_lookup_card_is_null'] == true) {
    expect(graph.getComponent('Card'), isNull);
  }
  for (final rawComp in exp['qualified_components']! as List<Object?>) {
    final compExp = rawComp! as Map<String, Object?>;
    final ComponentNodeSpec? node = graph.getComponentByKey((
      compExp['catalog_id']! as String,
      compExp['name']! as String,
    ));
    expect(node, isNotNull);
    expect(node!.isContainer, compExp['is_container']);
    expect(node.hasActionSlot, compExp['has_action_slot']);
    if (compExp['allowed_parents'] case final List<Object?> parents) {
      expect(node.allowedParents, parents);
    }
    if (compExp['allowed_children'] case final List<Object?> children) {
      expect(node.allowedChildren, children);
    }
    final Map<String, String> actualSlots = {
      for (final ComponentSlot s in node.slots) s.name: s.kind.wireValue,
    };
    for (final MapEntry<String, Object?> slotEntry
        in (compExp['slot_kinds']! as Map<String, Object?>).entries) {
      expect(actualSlots[slotEntry.key], slotEntry.value);
    }
  }
}

Future<void> _runKernelInvokeErrors(Map<String, Object?> c) async {
  final batch = DecisionBatch(
    state: 'test',
    questions: [
      DecisionQuestion(
        id: 'q1',
        kind: QuestionKind.choice,
        prompt: 'Pick one',
        options: const ['a', 'b'],
        allowNone: false,
      ),
    ],
  );
  for (final rawSub in c['cases']! as List<Object?>) {
    final sub = rawSub! as Map<String, Object?>;
    final mode = sub['mode']! as String;
    final DecisionModel model = switch (mode) {
      'missing_answer' => (_) async => const [],
      'invalid_option' => (_) async => [
        DecisionAnswer(
          questionId: 'q1',
          distribution: DecisionDistribution(const {'bogus': 1.0}),
        ),
      ],
      'backend_exception' => (_) async => throw StateError('backend down'),
      _ => throw ArgumentError('Unknown error mode: $mode'),
    };
    await expectLater(
      () => invokeDecisionModel(model, batch),
      throwsA(
        isA<DecisionModelError>().having(
          (DecisionModelError e) => e.code,
          'code',
          sub['expect_code'],
        ),
      ),
    );
  }
}

void _runPayloadCase(Map<String, Object?> c) {
  final op = c['operation']! as String;
  if (op == 'inspect_pointers') {
    final Map<String, PointerSummary> summaries = {
      for (final PointerSummary p in inspectPointers(
        c['payload']! as Map<String, Object?>,
      ))
        p.path: p,
    };
    final expMap = c['expect_pointers']! as Map<String, Object?>;
    for (final MapEntry<String, Object?> entry in expMap.entries) {
      final exp = entry.value! as Map<String, Object?>;
      expect(summaries.containsKey(entry.key), isTrue);
      expect(summaries[entry.key]!.valueType.wireValue, exp['value_type']);
      expect(summaries[entry.key]!.semanticType, exp['semantic_type']);
    }
    return;
  }
  if (op == 'redact_and_inspect') {
    final List<String> exclude =
        (c['exclude'] as List<Object?>?)?.cast<String>() ?? const [];
    final payload = c['payload']! as Map<String, Object?>;
    final Map<String, PointerSummary> summaries = {
      for (final PointerSummary p in inspectPointers(payload, exclude: exclude))
        p.path: p,
    };
    for (final ptr in c['expect_present_pointers']! as List<Object?>) {
      expect(summaries.containsKey(ptr), isTrue);
    }
    for (final ptr in c['expect_absent_pointers']! as List<Object?>) {
      expect(summaries.containsKey(ptr), isFalse);
    }
    expect(redactPayload(payload, exclude: exclude), c['expect_redacted']);
    return;
  }
  if (op == 'secret_filter') {
    final flt = DefaultSecretFilter(
      extraKeys:
          (c['extra_keys'] as List<Object?>?)?.cast<String>() ?? const [],
      allowlist: (c['allowlist'] as List<Object?>?)?.cast<String>() ?? const [],
    );
    for (final rawCheck in c['checks']! as List<Object?>) {
      final check = rawCheck! as Map<String, Object?>;
      final summary = PointerSummary(
        path: check['path']! as String,
        valueType: PointerValueType.string,
      );
      expect(flt(summary), check['expect_secret']);
    }
    return;
  }
  fail('Unknown payload operation: $op');
}

Future<void> _runCascadeCase(Map<String, Object?> c) async {
  expect(c['operation'], 'route');
  final Map<String, Object?> cfgRaw =
      (c['config'] as Map<String, Object?>?) ?? const {};
  final config = CascadeConfig(
    needsUiThreshold:
        (cfgRaw['needs_ui_threshold'] as num?)?.toDouble() ?? 0.50,
    templateMinConfidence:
        (cfgRaw['template_min_confidence'] as num?)?.toDouble() ?? 0.70,
    pruneThreshold: (cfgRaw['prune_threshold'] as num?)?.toDouble() ?? 0.25,
    layoutFloor: (cfgRaw['layout_floor'] as List<Object?>?)?.cast<String>(),
  );
  final List<_SimpleTemplateSpec> templates = [
    for (final Object? raw in (c['templates'] as List<Object?>?) ?? const [])
      if (raw! as Map<String, Object?> case final Map<String, Object?> m)
        _SimpleTemplateSpec(
          id: m['id']! as String,
          description: m['description']! as String,
          catalogId: m['catalog_id'] as String?,
        ),
  ];
  final model = MockDecisionModel(
    scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
  );
  final router = DecisionCascadeRouter<_SimpleTemplateSpec>(
    model.call,
    templates: templates,
    config: config,
  );
  final List<CatalogApi> catalogs = [
    for (final Object? doc in c['catalogs']! as List<Object?>)
      Catalog.fromJson(doc! as Map<String, Object?>),
  ];
  final RouteDecision<_SimpleTemplateSpec> decision = await router.route(
    c['prompt']! as String,
    catalogs,
  );
  final exp = c['expect']! as Map<String, Object?>;
  expect(decision.tier.wireValue, exp['tier']);
  expect(decision.template?.id, exp['template_id']);
  if (exp['catalog_count'] case final int count) {
    expect(decision.catalogs, hasLength(count));
  }
  if (exp['kept_components'] case final List<Object?> keptExpected) {
    final Set<String> kept = decision.catalogs.first.components.keys.toSet();
    for (final comp in keptExpected) {
      expect(kept, contains(comp));
    }
    for (final Object? comp
        in (exp['dropped_components'] as List<Object?>?) ?? const []) {
      expect(kept, isNot(contains(comp)));
    }
  }
}

Future<void> _runBinderCase(Map<String, Object?> c) async {
  final op = c['operation']! as String;
  final CatalogApi catalog = Catalog.fromJson(
    c['catalog']! as Map<String, Object?>,
  );
  final model = MockDecisionModel(
    scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
  );
  final state = RendererState([catalog]);

  final ToolPointerBinder binder;
  if (op == 'bind_express_template') {
    final t = c['template']! as Map<String, Object?>;
    final spec = ExpressSurfaceSpec(
      id: t['id']! as String,
      description: t['description']! as String,
      catalogId: t['catalog_id']! as String,
      requiredPaths:
          (t['required_paths'] as List<Object?>?)?.cast<String>() ?? const [],
      dsl: t['dsl']! as String,
    );
    final template = ExpressSurfaceTemplate(spec, catalogs: [catalog]);
    binder = ToolPointerBinder(
      model.call,
      transportCatalogs: [catalog],
      surfaceTemplates: [template],
    );
  } else if (op == 'bind_component_target') {
    binder = ToolPointerBinder(
      model.call,
      transportCatalogs: [catalog],
      componentTargets: [ComponentTarget(c['component_target']! as String)],
    );
  } else {
    fail('Unknown binder operation: $op');
  }

  final BindResult result = await binder.bindToolOutput(
    c['intent']! as String,
    c['tool_name']! as String,
    c['tool_output'],
    surfaceId: c['surface_id']! as String,
    rendererState: state,
  );
  final exp = c['expect']! as Map<String, Object?>;
  expect(result.abstained, exp['abstained']);
  expect(state.surfaceCatalogs, exp['committed_surface_catalogs']);
  if (exp['abstained'] == false) {
    expect(result.targetId, exp['target_id']);
    final SurfaceModel<ComponentApi>? surface = state.getSurface(
      exp['surface_id']! as String,
    );
    expect(surface, isNotNull);
    final Map<String, Object?> data =
        (surface!.dataModel.get('/') as Map?)?.cast<String, Object?>() ??
        const <String, Object?>{};
    for (final Object? key
        in (exp['data_model_has_keys'] as List<Object?>?) ?? const []) {
      expect(data.containsKey(key), isTrue);
    }
    for (final Object? key
        in (exp['data_model_absent_keys'] as List<Object?>?) ?? const []) {
      expect(data.containsKey(key), isFalse);
    }
    if (exp['root_component'] case final String rootType) {
      final ComponentModel? root = surface.componentsModel.get('root');
      expect(root, isNotNull);
      expect(root!.type, rootType);
      final Map<String, Object?> rootProps =
          (exp['root_props'] as Map<String, Object?>?) ?? const {};
      for (final MapEntry<String, Object?> e in rootProps.entries) {
        expect(root.properties[e.key], e.value);
      }
    }
  }
}

Future<void> _runRpcCase(Map<String, Object?> c) async {
  final op = c['operation']! as String;
  if (op == 'validate_predicate_specs') {
    for (final bad in c['invalid_names']! as List<Object?>) {
      expect(
        () => NamedPredicateSpec(
          name: bad! as String,
          questionPrompt: 'Valid prompt?',
        ),
        throwsArgumentError,
      );
    }
    for (final good in c['valid_names']! as List<Object?>) {
      final spec = NamedPredicateSpec(
        name: good! as String,
        questionPrompt: 'Valid prompt?',
      );
      expect(spec.name, good);
    }
    return;
  }
  if (op == 'invoke_predicate') {
    final pred = c['predicate']! as Map<String, Object?>;
    final spec = NamedPredicateSpec(
      name: pred['name']! as String,
      questionPrompt: pred['question_prompt']! as String,
      maxInputLength: (pred['max_input_length'] as int?) ?? 2000,
    );
    final model = MockDecisionModel(
      scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
    );
    final limiter = SessionRateLimiter(maxCalls: 10);
    final List<AgentFunction> fns = buildPredicateAgentFunctions(
      model.call,
      [spec],
      sessionId: 'sess_1',
      rateLimiter: limiter,
    );
    expect(fns, hasLength(1));
    const ctx = AgentFunctionContext(
      catalogId: 'cat',
      surfaceId: 'surf',
      functionCallId: 'fc1',
    );
    final Object? res = await fns.first.handler({
      'value': c['input_value'],
    }, ctx);
    expect(res, c['expect_result']);
    return;
  }
  if (op == 'rate_limiter') {
    Duration currentTime = Duration.zero;
    final limiter = SessionRateLimiter(
      maxCalls: c['max_calls']! as int,
      window: _seconds(c['window_seconds']),
      clock: () => currentTime,
    );
    for (final rawStep in c['steps']! as List<Object?>) {
      final step = rawStep! as Map<String, Object?>;
      currentTime = _seconds(step['now']);
      final sid = step['session_id']! as String;
      if (step['expect_allowed'] == true) {
        limiter.acquire(sid);
      } else {
        expect(
          () => limiter.acquire(sid),
          throwsA(
            isA<A2uiError>().having(
              (A2uiError e) => e.code,
              'code',
              step['expect_error_code'],
            ),
          ),
        );
      }
    }
    return;
  }
  fail('Unknown rpc operation: $op');
}

Future<void> _runGatedCase(Map<String, Object?> c) async {
  expect(c['operation'], 'evaluate_gated');
  final CatalogApi catalog = Catalog.fromJson(
    c['catalog']! as Map<String, Object?>,
  );
  final spec = GatedTemplateSpec(
    id: c['template_id']! as String,
    description: 'Test gated template',
    catalogId: catalog.id,
    components: [
      for (final Object? comp in c['components']! as List<Object?>)
        comp! as Map<String, Object?>,
    ],
  );
  final model = MockDecisionModel(
    scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
  );
  final evaluator = GatedTemplateEvaluator(
    model.call,
    transportCatalogs: [catalog],
    templates: [spec],
  );
  final state = RendererState([catalog]);
  final GatedTemplateResult result = await evaluator.evaluate(
    c['template_id']! as String,
    c['intent']! as String,
    c['payload'],
    surfaceId: c['surface_id']! as String,
    rendererState: state,
  );
  final exp = c['expect']! as Map<String, Object?>;
  expect(result.abstained, exp['abstained']);
  final SurfaceModel<ComponentApi>? surface = state.getSurface(
    c['surface_id']! as String,
  );
  expect(surface, isNotNull);
  final Set<String> actualIds = surface!.componentsModel.keys.toSet();
  for (final cid in exp['kept_component_ids']! as List<Object?>) {
    expect(actualIds, contains(cid));
  }
  for (final cid in exp['pruned_component_ids']! as List<Object?>) {
    expect(actualIds, isNot(contains(cid)));
  }
  final ComponentModel? root = surface.componentsModel.get('root');
  expect(root, isNotNull);
  expect(root!.properties['children'], exp['root_children']);

  // Verify the gate and variant metadata (or the extensions the case names in
  // `stripped_extensions`) are stripped from emitted components.
  final List<String> stripped = [
    for (final Object? key
        in (exp['stripped_extensions'] as List<Object?>?) ??
            const [gateExtensionKey, variantExtensionKey])
      key! as String,
  ];
  for (final AgentToRendererMessage msg in result.messages) {
    final Map<String, Object?> json = msg.toJson();
    for (final opKey in const ['createSurface', 'updateComponents']) {
      final Object? op = json[opKey];
      if (op is! Map) continue;
      final Object? comps = op['components'];
      if (comps is! List) continue;
      for (final Object? comp in comps) {
        if (comp is! Map) continue;
        final Object? meta = comp['@metadata'];
        if (meta is! Map) continue;
        final Object? exts = meta['extensions'];
        if (exts is! Map) continue;
        for (final key in stripped) {
          expect(exts.containsKey(key), isFalse, reason: key);
        }
      }
    }
  }
}

Future<void> _runProseCase(Map<String, Object?> c) async {
  expect(c['operation'], 'upgrade_prose');
  final CatalogApi catalog = Catalog.fromJson(
    c['catalog']! as Map<String, Object?>,
  );
  final t = c['template']! as Map<String, Object?>;
  final List<TypedFieldSpec> fields = [
    for (final Object? rawF in t['fields']! as List<Object?>)
      if (rawF! as Map<String, Object?> case final Map<String, Object?> f)
        TypedFieldSpec(
          path: f['path']! as String,
          fieldType: FieldType.fromWireValue(f['field_type']! as String),
          description: f['description']! as String,
          required: (f['required'] as bool?) ?? true,
        ),
  ];
  final surfaceSpec = ExpressSurfaceSpec(
    id: t['id']! as String,
    description: t['description']! as String,
    catalogId: t['catalog_id']! as String,
    dsl: t['dsl']! as String,
  );
  final template = ProseTemplateSpec(
    id: t['id']! as String,
    description: t['description']! as String,
    surface: ExpressSurfaceTemplate(surfaceSpec, catalogs: [catalog]),
    fields: fields,
  );
  final Map<String, Object?> rawExtracted =
      (c['extracted_fields'] as Map<String, Object?>?) ?? const {};
  final scriptedFields = <String, ExtractedField>{
    for (final MapEntry<String, Object?> entry in rawExtracted.entries)
      entry.key: ExtractedField(
        path: entry.key,
        value: (entry.value! as Map<String, Object?>)['value'],
        found: true,
        confidence:
            ((entry.value! as Map<String, Object?>)['confidence'] as num?)
                ?.toDouble() ??
            0.99,
        sourceSpan:
            (entry.value! as Map<String, Object?>)['source_span'] as String?,
      ),
  };
  final extractor = DeterministicMockExtractor(scriptedFields);
  final model = MockDecisionModel(
    scriptedAnswers: (c['scripted']! as Map).cast<String, Object?>(),
  );
  final upgrader = ProseSurfaceUpgrader(
    model.call,
    extractor,
    transportCatalogs: [catalog],
    templates: [template],
  );
  final state = RendererState([catalog]);
  final ProseUpgradeResult result = await upgrader.upgrade(
    c['prose']! as String,
    userQuery: (c['user_query'] as String?) ?? '',
    surfaceId: c['surface_id']! as String,
    rendererState: state,
  );
  final exp = c['expect']! as Map<String, Object?>;
  expect(result.abstained, exp['abstained']);
  if (exp['extractor_calls'] case final int calls) {
    expect(extractor.calls, calls);
  }
  if (exp['abstained'] == true) {
    expect(state.surfaceCatalogs, isEmpty);
    if (exp['reason_contains'] case final String needle) {
      expect(result.reason.toLowerCase(), contains(needle));
    }
  } else {
    expect(result.templateId, exp['template_id']);
    final SurfaceModel<ComponentApi>? surface = state.getSurface(
      c['surface_id']! as String,
    );
    expect(surface, isNotNull);
    expect(
      surface!.dataModel.get('/') ?? const <String, Object?>{},
      exp['data_model'],
    );
  }
}
