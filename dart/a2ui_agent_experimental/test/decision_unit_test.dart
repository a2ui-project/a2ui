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

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_agent_experimental/a2ui_agent_experimental.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

CatalogApi _basicCatalog({
  String id = 'https://example.com/cat/basic',
  Map<String, Object?>? extraComponents,
}) => Catalog.fromJson({
  'catalogId': id,
  'protocolVersion': '1.0',
  'components': {
    'Column': {
      'type': 'object',
      'properties': {
        'children': {r'$ref': r'common_types.json#/$defs/ChildList'},
      },
      'required': ['children'],
    },
    'Text': {
      'type': 'object',
      'properties': {
        'text': {r'$ref': r'common_types.json#/$defs/DynamicString'},
      },
      'required': ['text'],
    },
    ...?extraComponents,
  },
});

ProseSurfaceUpgrader _singleFieldUpgrader({
  required CatalogApi catalog,
  required FieldType fieldType,
  required Object value,
  required String sourceSpan,
  SecretFilter? isSecret,
  SurfaceTemplate? surface,
  FieldExtractor? extractor,
  DecisionModel? model,
  ExtractorErrorPolicy onExtractorError = ExtractorErrorPolicy.raise,
}) {
  final surfaceSpec = ExpressSurfaceSpec(
    id: 'card',
    description: 'Single-field card',
    catalogId: catalog.id,
    dsl: 'root = Column([t])\nt = Text("ok")',
  );
  final template = ProseTemplateSpec(
    id: 'card',
    description: 'Single-field card',
    surface:
        surface ?? ExpressSurfaceTemplate(surfaceSpec, catalogs: [catalog]),
    fields: [
      TypedFieldSpec(
        path: '/val',
        fieldType: fieldType,
        description: 'Extracted value',
      ),
    ],
  );
  final FieldExtractor activeExtractor =
      extractor ??
      DeterministicMockExtractor({
        '/val': ExtractedField(
          path: '/val',
          value: value,
          found: true,
          confidence: 0.99,
          pNull: 0.01,
          sourceSpan: sourceSpan,
        ),
      });
  return ProseSurfaceUpgrader(
    model ?? _proseGateModel().call,
    activeExtractor,
    transportCatalogs: [catalog],
    templates: [template],
    isSecret: isSecret,
    onExtractorError: onExtractorError,
  );
}

MockDecisionModel _proseGateModel() => MockDecisionModel(
  scriptedAnswers: const {
    'gate:has_structured_content': 0.95,
    'select:template': 'card',
  },
);

/// Delays each call to [inner] by the next entry of [delays] (the last entry
/// repeats).
DecisionModel _delayedModel(DecisionModel inner, List<Duration> delays) {
  var call = 0;
  return (DecisionBatch batch) async {
    final int index = call < delays.length ? call : delays.length - 1;
    call++;
    await Future<void>.delayed(delays[index]);
    return inner(batch);
  };
}

int _batchPairs(DecisionBatch batch) => batch.questions.fold(
  0,
  (int sum, DecisionQuestion q) => sum + q.candidates().length,
);

/// A [FieldExtractor] that records its timeouts and answers after [delay],
/// ignoring the timeout it is given.
final class _SlowExtractor implements FieldExtractor {
  _SlowExtractor(this.delay, this.fields);

  final Duration delay;
  final Map<String, ExtractedField> fields;
  final List<Duration?> timeouts = [];

  @override
  String get modelId => 'slow';

  @override
  Future<ExtractionResult> extract(
    String text,
    List<TypedFieldSpec> specs, {
    Duration? timeout,
  }) async {
    timeouts.add(timeout);
    await Future<void>.delayed(delay);
    return ExtractionResult(fields: fields);
  }
}

/// A [SurfaceTemplate] that renders onto a fixed surface, ignoring the one
/// it is asked for.
final class _WrongSurfaceTemplate implements SurfaceTemplate {
  const _WrongSurfaceTemplate(this.catalogId);

  @override
  final String? catalogId;

  @override
  String get id => 'card';

  @override
  String get description => 'Renders onto another surface';

  @override
  List<String> get requiredPaths => const [];

  @override
  List<AgentToRendererMessage> render(
    String surfaceId,
    Map<String, Object?> dataModel,
  ) => [
    AgentToRendererMessage.fromJson({
      'version': '1.0',
      'createSurface': {'surfaceId': 'elsewhere', 'catalogId': catalogId},
    }),
  ];
}

const Map<String, Object?> _badgeComponent = {
  'Badge': {
    'type': 'object',
    'properties': {
      'label': {r'$ref': r'common_types.json#/$defs/DynamicString'},
      'title': {r'$ref': r'common_types.json#/$defs/DynamicString'},
      'subtitle': {r'$ref': r'common_types.json#/$defs/DynamicString'},
    },
    'required': ['label', 'title', 'subtitle'],
  },
};

/// A template whose `root` column shows `/name` and one gated extra line.
GatedTemplateSpec _gatedSpec(String id, CatalogApi catalog) =>
    GatedTemplateSpec(
      id: id,
      description: 'Gated $id',
      catalogId: catalog.id,
      components: const [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['t', 'g'],
        },
        {
          'id': 't',
          'component': 'Text',
          'text': {'@path': '/name'},
        },
        {
          'id': 'g',
          'component': 'Text',
          'text': 'Extra',
          '@metadata': {
            'extensions': {
              gateExtensionKey: {'condition': 'Show the extra line?'},
            },
          },
        },
      ],
    );

/// A template whose `root` column shows `/name` and [gateCount] gated lines.
GatedTemplateSpec _multiGateSpec(
  String id,
  CatalogApi catalog, {
  required int gateCount,
}) => GatedTemplateSpec(
  id: id,
  description: 'Gated $id',
  catalogId: catalog.id,
  components: [
    {
      'id': 'root',
      'component': 'Column',
      'children': ['t', for (var i = 0; i < gateCount; i++) 'g$i'],
    },
    {
      'id': 't',
      'component': 'Text',
      'text': {'@path': '/name'},
    },
    for (var i = 0; i < gateCount; i++)
      {
        'id': 'g$i',
        'component': 'Text',
        'text': 'Extra $i',
        '@metadata': {
          'extensions': {
            gateExtensionKey: {'condition': 'Show extra line $i?'},
          },
        },
      },
  ],
);

void main() {
  group('DefaultSecretFilter composition', () {
    test('redactPayload honors DefaultSecretFilter allowlist', () {
      expect(
        redactPayload({
          'token': 'T',
          'password': 'p',
        }, isSecret: DefaultSecretFilter(allowlist: ['/token'])),
        {'token': 'T'},
      );
    });

    test('custom filters compose additively with the built-in keys', () {
      final filter = SecretFilter.from((PointerSummary p) => p.key == 'ssn');
      expect(
        redactPayload({
          'ssn': '1',
          'password': 'p',
          'name': 'n',
        }, isSecret: filter),
        {'name': 'n'},
      );
      final Set<String> paths = {
        for (final PointerSummary p in inspectPointers({
          'ssn': '1',
          'password': 'p',
          'name': 'n',
        }, isSecret: filter))
          p.path,
      };
      expect(paths, {'/name'});
    });

    test('key-only custom filters hide children of secret maps', () {
      final filter = SecretFilter.from((PointerSummary p) => p.key == 'vault');
      final payload = <String, Object?>{
        'vault': {'pin': '1234', 'label': 'home'},
        'title': 'Hi',
      };
      expect(redactPayload(payload, isSecret: filter), {'title': 'Hi'});
      final Set<String> paths = {
        for (final PointerSummary p in inspectPointers(
          payload,
          isSecret: filter,
        ))
          p.path,
      };
      expect(paths, isNot(contains('/vault/label')));
      expect(paths, contains('/title'));
    });

    test('ToolPointerBinder honors DefaultSecretFilter allowlist', () async {
      final CatalogApi catalog = _basicCatalog();
      final template = ExpressSurfaceTemplate(
        ExpressSurfaceSpec(
          id: 'tok_card',
          description: 'Show token',
          catalogId: catalog.id,
          requiredPaths: const ['/token'],
          dsl: r'root = Text($/token)',
        ),
        catalogs: [catalog],
      );
      final model = MockDecisionModel(
        scriptedAnswers: const {'select:target': 'template:tok_card'},
      );
      final binder = ToolPointerBinder(
        model.call,
        transportCatalogs: [catalog],
        surfaceTemplates: [template],
        config: BinderConfig(
          isSecret: DefaultSecretFilter(allowlist: ['/token']),
        ),
      );
      final state = RendererState([catalog]);
      final BindResult res = await binder.bindToolOutput(
        'Show token',
        'get_token',
        {'token': 'TOK-123', 'password': 'secret'},
        surfaceId: 's1',
        rendererState: state,
      );
      expect(res.abstained, isFalse);
      final Map<String, Object?> data =
          (state.getSurface('s1')!.dataModel.get('/')! as Map)
              .cast<String, Object?>();
      expect(data['token'], 'TOK-123');
      expect(data.containsKey('password'), isFalse);
    });

    test(
      'GatedTemplateEvaluator honors DefaultSecretFilter allowlist',
      () async {
        final CatalogApi catalog = _basicCatalog();
        final spec = GatedTemplateSpec(
          id: 'tok_tpl',
          description: 'Show allowlisted token',
          catalogId: catalog.id,
          components: const [
            {
              'id': 'root',
              'component': 'Text',
              'text': {'@path': '/token'},
            },
          ],
        );
        final evaluator = GatedTemplateEvaluator(
          MockDecisionModel().call,
          transportCatalogs: [catalog],
          templates: [spec],
          isSecret: DefaultSecretFilter(allowlist: ['/token']),
        );
        final state = RendererState([catalog]);
        final GatedTemplateResult res = await evaluator.evaluate(
          'tok_tpl',
          'Show token',
          {'token': 'TOK-456', 'api_key': 'secret'},
          surfaceId: 's2',
          rendererState: state,
        );
        expect(res.abstained, isFalse);
        final Map<String, Object?> data =
            (state.getSurface('s2')!.dataModel.get('/')! as Map)
                .cast<String, Object?>();
        expect(data['token'], 'TOK-456');
        expect(data.containsKey('api_key'), isFalse);
      },
    );

    test('ProseSurfaceUpgrader honors DefaultSecretFilter allowlist', () async {
      final CatalogApi catalog = _basicCatalog();
      final surfaceSpec = ExpressSurfaceSpec(
        id: 'tok_prose',
        description: 'Token summary',
        catalogId: catalog.id,
        dsl: r'root = Text($/token)',
      );
      final template = ProseTemplateSpec(
        id: 'tok_prose',
        description: 'Token summary',
        surface: ExpressSurfaceTemplate(surfaceSpec, catalogs: [catalog]),
        fields: [
          TypedFieldSpec(
            path: '/token',
            fieldType: FieldType.text,
            description: 'Public token code',
          ),
        ],
      );
      final extractor = DeterministicMockExtractor({
        '/token': const ExtractedField(
          path: '/token',
          value: 'PUB-99',
          found: true,
          confidence: 0.99,
          pNull: 0.01,
          sourceSpan: 'PUB-99',
        ),
      });
      final model = MockDecisionModel(
        scriptedAnswers: const {
          'gate:has_structured_content': 0.95,
          'select:template': 'tok_prose',
        },
      );
      final upgrader = ProseSurfaceUpgrader(
        model.call,
        extractor,
        transportCatalogs: [catalog],
        templates: [template],
        isSecret: DefaultSecretFilter(allowlist: ['/token']),
      );
      final state = RendererState([catalog]);
      final ProseUpgradeResult res = await upgrader.upgrade(
        'Your token is PUB-99.',
        surfaceId: 's3',
        rendererState: state,
      );
      expect(res.abstained, isFalse);
      final Map<String, Object?> data =
          (state.getSurface('s3')!.dataModel.get('/')! as Map)
              .cast<String, Object?>();
      expect(data['token'], 'PUB-99');
    });
  });

  group('Prose temporal grounding', () {
    final CatalogApi catalog = _basicCatalog();

    test('time grounding accepts matching time and rejects mismatch', () async {
      final ProseSurfaceUpgrader ok = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.time,
        value: '14:30',
        sourceSpan: '2:30 PM',
      );
      expect(
        (await ok.upgrade(
          'Meeting at 2:30 PM today.',
          surfaceId: 't1',
        )).abstained,
        isFalse,
      );

      final ProseSurfaceUpgrader bad = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.time,
        value: '15:00',
        sourceSpan: '2:30 PM',
      );
      expect(
        (await bad.upgrade(
          'Meeting at 2:30 PM today.',
          surfaceId: 't2',
        )).abstained,
        isTrue,
      );
    });

    test(
      'datetime grounding verifies both date and time against span',
      () async {
        final ProseSurfaceUpgrader ok = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.datetime,
          value: '2026-05-01T14:30:00Z',
          sourceSpan: 'May 1, 2026 at 2:30 PM',
        );
        expect(
          (await ok.upgrade(
            'Scheduled for May 1, 2026 at 2:30 PM.',
            surfaceId: 'dt1',
          )).abstained,
          isFalse,
        );

        final ProseSurfaceUpgrader badTime = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.datetime,
          value: '2026-05-01T16:00:00Z',
          sourceSpan: 'May 1, 2026 at 2:30 PM',
        );
        expect(
          (await badTime.upgrade(
            'Scheduled for May 1, 2026 at 2:30 PM.',
            surfaceId: 'dt2',
          )).abstained,
          isTrue,
        );

        final ProseSurfaceUpgrader badDate = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.datetime,
          value: '2026-02-30T14:30:00Z',
          sourceSpan: 'March 2, 2026 at 2:30 PM',
        );
        expect(
          (await badDate.upgrade(
            'Scheduled for March 2, 2026 at 2:30 PM.',
            surfaceId: 'dt3',
          )).abstained,
          isTrue,
        );
      },
    );

    test(
      'duration grounding matches total seconds and rejects bare P/PT',
      () async {
        final ProseSurfaceUpgrader ok = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.duration,
          value: 'PT2H30M',
          sourceSpan: '2 hours 30 minutes',
        );
        expect(
          (await ok.upgrade(
            'Flight takes 2 hours 30 minutes.',
            surfaceId: 'dur1',
          )).abstained,
          isFalse,
        );

        final ProseSurfaceUpgrader mismatch = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.duration,
          value: 'PT5H',
          sourceSpan: '2 hours',
        );
        expect(
          (await mismatch.upgrade(
            'Flight takes 2 hours.',
            surfaceId: 'dur2',
          )).abstained,
          isTrue,
        );

        for (final bare in const ['P', 'PT']) {
          final ProseSurfaceUpgrader bareUpgrader = _singleFieldUpgrader(
            catalog: catalog,
            fieldType: FieldType.duration,
            value: bare,
            sourceSpan: bare,
          );
          expect(
            (await bareUpgrader.upgrade(
              'Duration is $bare.',
              surfaceId: 'dur_$bare',
            )).abstained,
            isTrue,
          );
        }

        final ProseSurfaceUpgrader disjoint = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.duration,
          value: 'PT3H',
          sourceSpan: '1 hour or 2 hours',
        );
        expect(
          (await disjoint.upgrade(
            'Takes 1 hour or 2 hours.',
            surfaceId: 'dur3',
          )).abstained,
          isTrue,
        );

        final ProseSurfaceUpgrader distance = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.duration,
          value: 'PT500M',
          sourceSpan: '500m walk',
        );
        expect(
          (await distance.upgrade(
            'It is a 500m walk away.',
            surfaceId: 'dur4',
          )).abstained,
          isTrue,
        );
      },
    );
  });

  group('Prose boolean grounding', () {
    final CatalogApi catalog = _basicCatalog();

    test('double negation does not ground false', () async {
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.boolean,
        value: false,
        sourceSpan: 'not disabled',
      );
      expect(
        (await upgrader.upgrade(
          'Feature is not disabled.',
          surfaceId: 'b1',
        )).abstained,
        isTrue,
      );
    });

    test(
      'multi-clause negative token does not reject positive clause',
      () async {
        final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.boolean,
          value: true,
          sourceSpan: 'Enabled, no warnings',
        );
        expect(
          (await upgrader.upgrade(
            'Status: Enabled, no warnings.',
            surfaceId: 'b2',
          )).abstained,
          isFalse,
        );
      },
    );
  });

  group('Prose strict calendar date parsing', () {
    final CatalogApi catalog = _basicCatalog();

    test(
      'rejects invalid rollover calendar dates and full datetimes',
      () async {
        final ProseSurfaceUpgrader rollover = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.date,
          value: '2026-02-30',
          sourceSpan: '2026-02-30',
        );
        expect(
          (await rollover.upgrade(
            'Due on 2026-02-30.',
            surfaceId: 'd1',
          )).abstained,
          isTrue,
        );

        final ProseSurfaceUpgrader rolloverMatch = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.date,
          value: '2026-02-30',
          sourceSpan: '2026-03-02',
        );
        expect(
          (await rolloverMatch.upgrade(
            'Due on 2026-03-02.',
            surfaceId: 'd2',
          )).abstained,
          isTrue,
        );

        final ProseSurfaceUpgrader fullDt = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.date,
          value: '2026-05-01T14:30:00Z',
          sourceSpan: '2026-05-01T14:30:00Z',
        );
        expect(
          (await fullDt.upgrade(
            'Event on 2026-05-01T14:30:00Z.',
            surfaceId: 'd3',
          )).abstained,
          isTrue,
        );

        final ProseSurfaceUpgrader leapOk = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.date,
          value: '2024-02-29',
          sourceSpan: 'February 29, 2024',
        );
        expect(
          (await leapOk.upgrade(
            'On February 29, 2024.',
            surfaceId: 'd4',
          )).abstained,
          isFalse,
        );

        final ProseSurfaceUpgrader nonLeap = _singleFieldUpgrader(
          catalog: catalog,
          fieldType: FieldType.date,
          value: '2026-02-29',
          sourceSpan: 'February 29, 2026',
        );
        expect(
          (await nonLeap.upgrade(
            'On February 29, 2026.',
            surfaceId: 'd5',
          )).abstained,
          isTrue,
        );
      },
    );
  });

  group('DecisionCascadeRouter cache identity & contract errors', () {
    test('distinct CatalogApi instances sharing catalogId '
        'do not share stale graph', () async {
      final CatalogApi catA = _basicCatalog(
        extraComponents: const {
          'Badge': {
            'type': 'object',
            'properties': {
              'label': {r'$ref': r'common_types.json#/$defs/DynamicString'},
            },
            'required': ['label'],
          },
        },
      );
      final CatalogApi catB = _basicCatalog(
        extraComponents: const {
          'Chip': {
            'type': 'object',
            'properties': {
              'label': {r'$ref': r'common_types.json#/$defs/DynamicString'},
            },
            'required': ['label'],
          },
        },
      );
      final model = MockDecisionModel(
        scriptedAnswers: const {
          'gate:needs_ui': 0.95,
          'route:tier': 'pruned_catalog',
          'prune:0:Column': 0.9,
          'prune:0:Text': 0.1,
          'prune:0:Badge': 0.9,
          'prune:0:Chip': 0.9,
        },
      );
      final router = DecisionCascadeRouter<SurfaceTemplateSpec>(model.call);
      final RouteDecision<SurfaceTemplateSpec> r1 = await router.route(
        'Show badge',
        [catA],
      );
      expect(r1.catalogs.single.components.keys, contains('Badge'));
      expect(r1.catalogs.single.components.keys, isNot(contains('Chip')));

      final RouteDecision<SurfaceTemplateSpec> r2 = await router.route(
        'Show chip',
        [catB],
      );
      expect(r2.catalogs.single.components.keys, contains('Chip'));
      expect(r2.catalogs.single.components.keys, isNot(contains('Badge')));
    });

    test('custom batchFormatter omitting required questions '
        'throws DecisionModelError', () async {
      final CatalogApi catalog = _basicCatalog();
      final model = MockDecisionModel(
        scriptedAnswers: const {
          'gate:needs_ui': 0.95,
          'route:tier': 'pruned_catalog',
        },
      );

      DecisionBatch dummyFormatter({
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
      }) => DecisionBatch(
        state: prompt,
        questions: [
          DecisionQuestion(
            id: 'unrelated',
            kind: QuestionKind.boolean,
            prompt: 'Unrelated?',
            allowNone: false,
          ),
        ],
      );

      final routerMissingGate = DecisionCascadeRouter<SurfaceTemplateSpec>(
        model.call,
        config: CascadeConfig(batchFormatter: dummyFormatter),
      );
      await expectLater(
        () => routerMissingGate.route('Show UI', [catalog]),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionContractError,
          ),
        ),
      );

      final routerMissingTier = DecisionCascadeRouter<SurfaceTemplateSpec>(
        model.call,
        config: CascadeConfig(
          batchFormatter:
              ({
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
              }) => DecisionBatch(
                state: prompt,
                questions: [
                  DecisionQuestion(
                    id: 'gate:needs_ui',
                    kind: QuestionKind.boolean,
                    prompt: 'Needs UI?',
                    allowNone: false,
                  ),
                ],
              ),
        ),
      );
      await expectLater(
        () => routerMissingTier.route('Show UI', [catalog]),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionContractError,
          ),
        ),
      );

      final routerMissingPrune = DecisionCascadeRouter<SurfaceTemplateSpec>(
        model.call,
        config: CascadeConfig(
          batchFormatter:
              ({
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
              }) => DecisionBatch(
                state: prompt,
                questions: [
                  DecisionQuestion(
                    id: 'gate:needs_ui',
                    kind: QuestionKind.boolean,
                    prompt: 'Needs UI?',
                    allowNone: false,
                  ),
                  DecisionQuestion(
                    id: 'route:tier',
                    kind: QuestionKind.choice,
                    prompt: 'Tier?',
                    options: const ['pruned_catalog', 'full_catalog'],
                    allowNone: false,
                  ),
                ],
              ),
        ),
      );
      await expectLater(
        () => routerMissingPrune.route('Show UI', [catalog]),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionContractError,
          ),
        ),
      );
    });
  });

  group('GatedTemplateSpec.fromMessages', () {
    test('extracts components, catalogId, defaultData, '
        'and sendDataModel from wire messages', () {
      final createMsg = AgentToRendererMessage.fromJson(const {
        'version': '1.0',
        'createSurface': {
          'surfaceId': 's1',
          'catalogId': 'https://example.com/cat/basic',
          'sendDataModel': true,
          'dataModel': {'title': 'Hello'},
          'components': [
            {
              'id': 'root',
              'component': 'Column',
              'children': ['header'],
            },
            {'id': 'header', 'component': 'Text', 'text': 'Old'},
          ],
        },
      });
      const Map<String, Object?> updateMap = {
        'version': '1.0',
        'updateComponents': {
          'surfaceId': 's1',
          'components': [
            {'id': 'header', 'component': 'Text', 'text': 'Updated'},
            {'id': 'footer', 'component': 'Text', 'text': 'Footer'},
          ],
        },
      };

      final spec = GatedTemplateSpec.fromMessages(
        id: 'my_tpl',
        description: 'Built from messages',
        messages: [createMsg, AgentToRendererMessage.fromJson(updateMap)],
        requiredPaths: const ['/title'],
      );
      expect(spec.id, 'my_tpl');
      expect(spec.catalogId, 'https://example.com/cat/basic');
      expect(spec.sendDataModel, isTrue);
      expect(spec.defaultData, {'title': 'Hello'});
      expect(spec.requiredPaths, ['/title']);
      expect(spec.components.map((Map<String, Object?> c) => c['id']), [
        'root',
        'header',
        'footer',
      ]);
      expect(spec.components[1]['text'], 'Updated');
    });

    test('rejects messages targeting multiple surfaceIds', () {
      expect(
        () => GatedTemplateSpec.fromMessages(
          id: 'bad_tpl',
          description: 'Mixed surfaces',
          messages: [
            AgentToRendererMessage.fromJson(const {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 's1',
                'catalogId': 'https://example.com/cat/basic',
              },
            }),
            AgentToRendererMessage.fromJson(const {
              'version': '1.0',
              'updateComponents': {
                'surfaceId': 's2',
                'components': <Object?>[],
              },
            }),
          ],
        ),
        throwsA(isA<A2uiValidationError>()),
      );
    });
  });

  _timeoutTests();
  _extractorTests();
  _kernelApiTests();
  _binderTests();
  _gatedTests();
  _routerTests();
  _proseGroundingAndGuardTests();
  _rpcTests();
}

void _timeoutTests() {
  group('Duration timeouts', () {
    final batch = DecisionBatch(
      state: 'test',
      questions: [
        DecisionQuestion(
          id: 'q1',
          kind: QuestionKind.boolean,
          prompt: 'Yes?',
          allowNone: false,
        ),
      ],
    );

    test('invokeDecisionModel maps an overrun to DECISION_TIMEOUT', () async {
      final DecisionModel slow = _delayedModel(MockDecisionModel().call, const [
        Duration(seconds: 5),
      ]);
      await expectLater(
        invokeDecisionModel(
          slow,
          batch,
          timeout: const Duration(milliseconds: 20),
        ),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionTimeout,
          ),
        ),
      );
    });

    test('invokeDecisionModel rejects a non-positive timeout', () async {
      await expectLater(
        invokeDecisionModel(
          MockDecisionModel().call,
          batch,
          timeout: Duration.zero,
        ),
        throwsA(isA<A2uiValidationError>()),
      );
    });

    test('ProseSurfaceUpgrader enforces the timeout on the extractor and '
        'raises FIELD_EXTRACTION_TIMEOUT', () async {
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: _basicCatalog(),
        fieldType: FieldType.text,
        value: 'Ada',
        sourceSpan: 'Ada',
        extractor: _SlowExtractor(const Duration(seconds: 5), const {}),
      );
      await expectLater(
        upgrader.upgrade(
          'Name: Ada.',
          surfaceId: 'p1',
          timeout: const Duration(milliseconds: 50),
        ),
        throwsA(
          isA<FieldExtractionError>().having(
            (FieldExtractionError e) => e.code,
            'code',
            'FIELD_EXTRACTION_TIMEOUT',
          ),
        ),
      );
    });

    test('ExtractorErrorPolicy.abstain turns an extractor timeout into an '
        'abstention', () async {
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: _basicCatalog(),
        fieldType: FieldType.text,
        value: 'Ada',
        sourceSpan: 'Ada',
        extractor: _SlowExtractor(const Duration(seconds: 5), const {}),
        onExtractorError: ExtractorErrorPolicy.abstain,
      );
      final ProseUpgradeResult res = await upgrader.upgrade(
        'Name: Ada.',
        surfaceId: 'p2',
        timeout: const Duration(milliseconds: 50),
      );
      expect(res.abstained, isTrue);
      expect(res.reason, contains('timed out'));
    });

    test('ProseSurfaceUpgrader gives the extractor only the unspent '
        'budget', () async {
      final extractor = _SlowExtractor(Duration.zero, const {
        '/val': ExtractedField(
          path: '/val',
          value: 'Ada',
          confidence: 0.99,
          pNull: 0.01,
          sourceSpan: 'Ada',
        ),
      });
      const total = Duration(seconds: 10);
      const modelDelay = Duration(milliseconds: 40);
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: _basicCatalog(),
        fieldType: FieldType.text,
        value: 'Ada',
        sourceSpan: 'Ada',
        extractor: extractor,
        model: _delayedModel(_proseGateModel().call, const [modelDelay]),
      );
      final ProseUpgradeResult res = await upgrader.upgrade(
        'Name: Ada.',
        surfaceId: 'p3',
        timeout: total,
      );
      expect(res.abstained, isFalse);
      expect(extractor.timeouts.single, isNotNull);
      expect(extractor.timeouts.single!, lessThanOrEqualTo(total - modelDelay));
    });

    test('GatedTemplateEvaluator spends one budget across split '
        'calls', () async {
      final CatalogApi catalog = _basicCatalog();
      final evaluator = GatedTemplateEvaluator(
        _delayedModel(
          MockDecisionModel(scriptedAnswers: const {'select:template': 'a'})
              .call,
          const [Duration(milliseconds: 60), Duration(milliseconds: 200)],
        ),
        transportCatalogs: [catalog],
        templates: [_gatedSpec('a', catalog), _gatedSpec('b', catalog)],
        maxPairs: 2,
      );
      await expectLater(
        evaluator.selectAndEvaluate(
          'Show name',
          {'name': 'Ada'},
          surfaceId: 'g1',
          timeout: const Duration(milliseconds: 230),
        ),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionTimeout,
          ),
        ),
      );
    });
  });
}

void _extractorTests() {
  group('StructuredOutputExtractor', () {
    final fields = [
      TypedFieldSpec(
        path: '/name',
        fieldType: FieldType.text,
        description: 'N',
      ),
    ];

    test('parses the fields object of a valid response', () async {
      final extractor = StructuredOutputExtractor(
        (String prompt, Map<String, Object?> schema, Duration? timeout) async =>
            {
              'fields': {
                'name': {
                  'found': true,
                  'value': 'Ada',
                  'source_span': 'Ada',
                  'confidence': 0.9,
                  'p_null': 0.1,
                },
              },
            },
      );
      final ExtractionResult res = await extractor.extract('Ada', fields);
      expect(res.fields['/name']!.value, 'Ada');
      expect(res.fields['/name']!.confidence, 0.9);
    });

    test("rejects {'fields': null} instead of reading the top level", () async {
      final extractor = StructuredOutputExtractor(
        (String prompt, Map<String, Object?> schema, Duration? timeout) async =>
            {'fields': null},
      );
      await expectLater(
        extractor.extract('Ada', fields),
        throwsA(isA<FieldExtractionError>()),
      );
    });

    test('rejects a non-object fields value', () async {
      final extractor = StructuredOutputExtractor(
        (String prompt, Map<String, Object?> schema, Duration? timeout) async =>
            {'fields': 'oops'},
      );
      await expectLater(
        extractor.extract('Ada', fields),
        throwsA(isA<FieldExtractionError>()),
      );
    });

    test('wraps caller failures in FIELD_EXTRACTION_ERROR', () async {
      final extractor = StructuredOutputExtractor(
        (String prompt, Map<String, Object?> schema, Duration? timeout) =>
            Future<Map<String, Object?>>.error(StateError('backend down')),
      );
      await expectLater(
        extractor.extract('Ada', fields),
        throwsA(
          isA<FieldExtractionError>().having(
            (FieldExtractionError e) => e.code,
            'code',
            'FIELD_EXTRACTION_ERROR',
          ),
        ),
      );
    });

    test('maps a slow caller to FIELD_EXTRACTION_TIMEOUT', () async {
      Duration? passed;
      final extractor = StructuredOutputExtractor((
        String prompt,
        Map<String, Object?> schema,
        Duration? timeout,
      ) async {
        passed = timeout;
        await Future<void>.delayed(const Duration(seconds: 5));
        return const {};
      });
      await expectLater(
        extractor.extract(
          'Ada',
          fields,
          timeout: const Duration(milliseconds: 20),
        ),
        throwsA(
          isA<FieldExtractionError>().having(
            (FieldExtractionError e) => e.code,
            'code',
            'FIELD_EXTRACTION_TIMEOUT',
          ),
        ),
      );
      expect(passed, const Duration(milliseconds: 20));
    });

    test('rejects a non-positive timeout', () async {
      final extractor = StructuredOutputExtractor(
        (String prompt, Map<String, Object?> schema, Duration? timeout) async =>
            const {},
      );
      await expectLater(
        extractor.extract('Ada', fields, timeout: Duration.zero),
        throwsA(isA<A2uiValidationError>()),
      );
    });
  });
}

void _kernelApiTests() {
  group('DecisionAnswer.pick', () {
    DecisionAnswer answer(Map<String, double> probs) => DecisionAnswer(
      questionId: 'q',
      distribution: DecisionDistribution(probs),
    );

    test('returns the top label when it clears the bounds', () {
      expect(answer({'a': 0.8, 'b': 0.2}).pick(minProbability: 0.5), 'a');
    });

    test('returns null below minProbability or minMargin', () {
      expect(answer({'a': 0.4, 'b': 0.35}).pick(minProbability: 0.5), isNull);
      expect(answer({'a': 0.5, 'b': 0.45}).pick(minMargin: 0.1), isNull);
    });

    test('returns null when the abstain label wins', () {
      expect(answer({'none': 0.9, 'a': 0.1}).pick(), isNull);
      expect(answer({'none': 0.9, 'a': 0.1}).pick(abstainLabel: null), 'none');
    });

    test('rejects out-of-range bounds', () {
      expect(
        () => answer({'a': 1.0}).pick(minProbability: 1.5),
        throwsA(anything),
      );
    });
  });

  group('Payload policies and filters', () {
    test('BudgetExhaustedPolicy.raise throws once shared references run '
        'out', () {
      final shared = <String, Object?>{'k': 'v'};
      final payload = <String, Object?>{'items': List.filled(5000, shared)};
      expect(
        () => redactPayload(
          payload,
          onBudgetExhausted: BudgetExhaustedPolicy.raise,
        ),
        throwsA(isA<A2uiValidationError>()),
      );
      expect(redactPayload(payload), contains('items'));
    });

    test('policy enums expose their wire values', () {
      expect(BudgetExhaustedPolicy.truncate.wireValue, 'truncate');
      expect(ExtractorErrorPolicy.abstain.wireValue, 'abstain');
      expect(GateDecisionKind.variant.wireValue, 'variant');
      expect(
        RouteReason.needsUiBelowThreshold.wireValue,
        'needs_ui_below_threshold',
      );
    });

    test('FunctionSecretFilter delegates to its predicate', () {
      const filter = FunctionSecretFilter(_isPin);
      expect(
        filter(
          PointerSummary(path: '/pin', valueType: PointerValueType.string),
        ),
        isTrue,
      );
      expect(
        filter(
          PointerSummary(path: '/name', valueType: PointerValueType.string),
        ),
        isFalse,
      );
    });

    test('formatBindingState escapes control characters in element keys', () {
      final String text = formatBindingState(
        BindingState(
          intent: 'Show',
          sourceName: 'tool',
          pointers: [
            PointerSummary(
              path: '/items',
              valueType: PointerValueType.array,
              elementKeys: const ['a\u2028b'],
            ),
          ],
        ),
      );
      expect(text, contains(r'a\u2028b'));
      expect(text, isNot(contains('\u2028')));
    });
  });
}

bool _isPin(PointerSummary ptr) => ptr.key == 'pin';

void _binderTests() {
  group('ToolPointerBinder', () {
    test('splits winner slot questions so no batch exceeds maxPairs', () async {
      final CatalogApi catalog = _basicCatalog(
        extraComponents: _badgeComponent,
      );
      final model = MockDecisionModel(
        scriptedAnswers: {'select:target': '${catalog.id}:Badge'},
      );
      final binder = ToolPointerBinder(
        model.call,
        transportCatalogs: [catalog],
        componentTargets: const [ComponentTarget('Badge')],
        config: BinderConfig(maxPairs: 4),
      );
      final BindResult res = await binder.bindToolOutput(
        'Show badge',
        'get_badge',
        {'a': 'x', 'b': 'y', 'c': 'z'},
        surfaceId: 'b1',
      );
      expect(res.abstained, isFalse);
      expect(model.batches, hasLength(greaterThan(2)));
      for (final DecisionBatch batch in model.batches) {
        expect(_batchPairs(batch), lessThanOrEqualTo(4));
      }
      expect(res.decisionCalls, model.batches.length);
    });

    test('spends one timeout budget across chunked slot calls', () async {
      final CatalogApi catalog = _basicCatalog(
        extraComponents: _badgeComponent,
      );
      final binder = ToolPointerBinder(
        _delayedModel(
          MockDecisionModel(
            scriptedAnswers: {'select:target': '${catalog.id}:Badge'},
          ).call,
          const [Duration(milliseconds: 20), Duration(milliseconds: 200)],
        ),
        transportCatalogs: [catalog],
        componentTargets: const [ComponentTarget('Badge')],
        config: BinderConfig(maxPairs: 4),
      );
      await expectLater(
        binder.bindToolOutput(
          'Show badge',
          'get_badge',
          {'a': 'x', 'b': 'y', 'c': 'z'},
          surfaceId: 'b3',
          timeout: const Duration(milliseconds: 150),
        ),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionTimeout,
          ),
        ),
      );
    });

    test('resolves a catalog-qualified ComponentTarget', () async {
      final CatalogApi catalog = _basicCatalog(
        extraComponents: _badgeComponent,
      );
      final binder = ToolPointerBinder(
        MockDecisionModel().call,
        transportCatalogs: [catalog],
        componentTargets: [ComponentTarget('Badge', catalogId: catalog.id)],
      );
      expect(binder.targetKeys(), ['${catalog.id}:Badge']);
      expect(
        () => ToolPointerBinder(
          MockDecisionModel().call,
          transportCatalogs: [catalog],
          componentTargets: const [ComponentTarget('Missing')],
        ),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test('rejects a custom template that renders another surface', () async {
      final CatalogApi catalog = _basicCatalog();
      final binder = ToolPointerBinder(
        MockDecisionModel(
          scriptedAnswers: const {'select:target': 'template:card'},
        ).call,
        transportCatalogs: [catalog],
        surfaceTemplates: [_WrongSurfaceTemplate(catalog.id)],
      );
      await expectLater(
        binder.bindToolOutput('Show', 'tool', {'name': 'Ada'}, surfaceId: 'b2'),
        throwsA(isA<A2uiValidationError>()),
      );
    });
  });
}

void _gatedTests() {
  group('GatedTemplateEvaluator.selectAndEvaluate', () {
    test('selects a template and shows only redacted values', () async {
      final CatalogApi catalog = _basicCatalog();
      final model = MockDecisionModel(
        scriptedAnswers: const {'select:template': 'a', 'gate:0:0': 0.9},
      );
      final evaluator = GatedTemplateEvaluator(
        model.call,
        transportCatalogs: [catalog],
        templates: [_gatedSpec('a', catalog), _gatedSpec('b', catalog)],
      );
      final state = RendererState([catalog]);
      final GatedTemplateResult res = await evaluator.selectAndEvaluate(
        'Show name',
        {'name': 'Ada', 'password': 'hunter2'},
        surfaceId: 'g2',
        rendererState: state,
      );
      expect(res.abstained, isFalse);
      expect(res.templateId, 'a');
      expect(res.decisionCalls, 1);
      expect(res.decisions.single.kind, GateDecisionKind.gate);
      final String stateText = model.batches.single.state!;
      expect(stateText, contains('Ada'));
      expect(stateText, isNot(contains('hunter2')));
      final Map<String, Object?> data =
          (state.getSurface('g2')!.dataModel.get('/')! as Map)
              .cast<String, Object?>();
      expect(data.containsKey('password'), isFalse);
    });

    test('splits into a second call above maxPairs', () async {
      final CatalogApi catalog = _basicCatalog();
      final evaluator = GatedTemplateEvaluator(
        MockDecisionModel(scriptedAnswers: const {'select:template': 'b'}).call,
        transportCatalogs: [catalog],
        templates: [_gatedSpec('a', catalog), _gatedSpec('b', catalog)],
        maxPairs: 2,
      );
      final GatedTemplateResult res = await evaluator.selectAndEvaluate(
        'Show name',
        {'name': 'Ada'},
        surfaceId: 'g3',
      );
      expect(res.abstained, isFalse);
      expect(res.templateId, 'b');
      expect(res.decisionCalls, 2);
    });

    test('chunks the winning template questions by maxPairs', () async {
      final CatalogApi catalog = _basicCatalog();
      final model = MockDecisionModel(
        scriptedAnswers: const {'select:template': 'a'},
      );
      final evaluator = GatedTemplateEvaluator(
        model.call,
        transportCatalogs: [catalog],
        templates: [
          _multiGateSpec('a', catalog, gateCount: 3),
          _gatedSpec('b', catalog),
        ],
        maxPairs: 4,
      );
      final GatedTemplateResult res = await evaluator.selectAndEvaluate(
        'Show name',
        {'name': 'Ada'},
        surfaceId: 'g4',
      );
      expect(res.abstained, isFalse);
      expect(res.templateId, 'a');
      expect(model.batches, hasLength(3));
      for (final DecisionBatch batch in model.batches) {
        expect(_batchPairs(batch), lessThanOrEqualTo(4));
      }
      expect(res.decisionCalls, 3);
      expect(res.decisions, hasLength(3));
    });

    test('abstains when the model picks none', () async {
      final CatalogApi catalog = _basicCatalog();
      final evaluator = GatedTemplateEvaluator(
        MockDecisionModel(scriptedAnswers: const {'select:template': 'none'})
            .call,
        transportCatalogs: [catalog],
        templates: [_gatedSpec('a', catalog)],
      );
      final GatedTemplateResult res = await evaluator.selectAndEvaluate(
        'Show name',
        {'name': 'Ada'},
      );
      expect(res.abstained, isTrue);
      expect(res.reason, contains('none'));
    });
  });

  group('GatedTemplateEvaluator.evaluate', () {
    test('chunks questions so no batch exceeds maxPairs', () async {
      final CatalogApi catalog = _basicCatalog();
      final model = MockDecisionModel();
      final evaluator = GatedTemplateEvaluator(
        model.call,
        transportCatalogs: [catalog],
        templates: [_multiGateSpec('a', catalog, gateCount: 3)],
        maxPairs: 4,
      );
      final GatedTemplateResult res = await evaluator.evaluate(
        'a',
        'Show name',
        {'name': 'Ada'},
        surfaceId: 'g5',
      );
      expect(res.abstained, isFalse);
      expect(model.batches, hasLength(2));
      for (final DecisionBatch batch in model.batches) {
        expect(_batchPairs(batch), lessThanOrEqualTo(4));
      }
      expect(res.decisionCalls, 2);
      expect(res.decisions, hasLength(3));
    });

    test('spends one timeout budget across chunked calls', () async {
      final CatalogApi catalog = _basicCatalog();
      final evaluator = GatedTemplateEvaluator(
        _delayedModel(MockDecisionModel().call, const [
          Duration(milliseconds: 20),
          Duration(milliseconds: 200),
        ]),
        transportCatalogs: [catalog],
        templates: [_multiGateSpec('a', catalog, gateCount: 3)],
        maxPairs: 2,
      );
      await expectLater(
        evaluator.evaluate(
          'a',
          'Show name',
          {'name': 'Ada'},
          surfaceId: 'g6',
          timeout: const Duration(milliseconds: 150),
        ),
        throwsA(
          isA<DecisionModelError>().having(
            (DecisionModelError e) => e.errorCode,
            'errorCode',
            DecisionErrorCode.decisionTimeout,
          ),
        ),
      );
    });

    test('rejects a non-positive timeout', () async {
      final CatalogApi catalog = _basicCatalog();
      final evaluator = GatedTemplateEvaluator(
        MockDecisionModel().call,
        transportCatalogs: [catalog],
        templates: [_gatedSpec('a', catalog)],
      );
      await expectLater(
        evaluator.evaluate('a', 'Show name', {
          'name': 'Ada',
        }, timeout: Duration.zero),
        throwsA(isA<A2uiValidationError>()),
      );
    });
  });
}

void _routerTests() {
  group('DecisionCascadeRouter catalog hints', () {
    test('allowedChildren: [] forbids every child of a container', () async {
      final CatalogApi catalog = Catalog.fromJson({
        'catalogId': 'https://example.com/cat/hints',
        'protocolVersion': '1.0',
        'components': {
          'Column': {
            'type': 'object',
            'allowedChildren': <Object?>[],
            'properties': {
              'children': {r'$ref': r'common_types.json#/$defs/ChildList'},
            },
            'required': ['children'],
          },
          'Card': {
            'type': 'object',
            'properties': {
              'child': {r'$ref': r'common_types.json#/$defs/ComponentId'},
            },
            'required': ['child'],
          },
          'Text': {
            'type': 'object',
            'allowedParents': ['Column', 'Card'],
            'properties': {
              'text': {r'$ref': r'common_types.json#/$defs/DynamicString'},
            },
            'required': ['text'],
          },
        },
      });
      final router = DecisionCascadeRouter<SurfaceTemplateSpec>(
        MockDecisionModel(
          scriptedAnswers: const {
            'gate:needs_ui': 0.95,
            'route:tier': 'pruned_catalog',
            'prune:0:Column': 0.9,
            'prune:0:Card': 0.1,
            'prune:0:Text': 0.9,
          },
        ).call,
        config: CascadeConfig(layoutFloor: const ['Column']),
      );
      final RouteDecision<SurfaceTemplateSpec> decision = await router.route(
        'Show text',
        [catalog],
      );
      expect(decision.tier, CascadeTier.prunedCatalog);
      expect(decision.reason, RouteReason.selectedPrunedCatalog);
      expect(decision.catalogs.single.components.keys, contains('Card'));
    });

    test('a v0.8 catalog cannot be built for the router', () {
      expect(
        () => Catalog.fromJson({
          'catalogId': 'https://example.com/cat/old',
          'protocolVersion': '0.8',
          'components': <String, Object?>{},
        }),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test('reports RouteReason.needsUiBelowThreshold', () async {
      final router = DecisionCascadeRouter<SurfaceTemplateSpec>(
        MockDecisionModel(scriptedAnswers: const {'gate:needs_ui': 0.1}).call,
      );
      final RouteDecision<SurfaceTemplateSpec> decision = await router.route(
        'Hi',
        [_basicCatalog()],
      );
      expect(decision.tier, CascadeTier.textOnly);
      expect(decision.reason, RouteReason.needsUiBelowThreshold);
    });
  });
}

void _proseGroundingAndGuardTests() {
  group('Prose boolean negation in surrounding prose', () {
    final CatalogApi catalog = _basicCatalog();

    test('an explicit false token negated in prose does not ground '
        'false', () async {
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.boolean,
        value: false,
        sourceSpan: 'cancelled',
      );
      expect(
        (await upgrader.upgrade(
          'The order was not cancelled.',
          surfaceId: 'n1',
        )).abstained,
        isTrue,
      );
    });

    test('a true token negated in prose grounds false', () async {
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.boolean,
        value: false,
        sourceSpan: 'completed',
      );
      expect(
        (await upgrader.upgrade(
          'The payment is not completed.',
          surfaceId: 'n2',
        )).abstained,
        isFalse,
      );
    });
  });

  group('ProseSurfaceUpgrader guards', () {
    test('rejects a custom template that renders another surface', () async {
      final CatalogApi catalog = _basicCatalog();
      final ProseSurfaceUpgrader upgrader = _singleFieldUpgrader(
        catalog: catalog,
        fieldType: FieldType.text,
        value: 'Ada',
        sourceSpan: 'Ada',
        surface: _WrongSurfaceTemplate(catalog.id),
      );
      await expectLater(
        upgrader.upgrade('Name: Ada.', surfaceId: 'w1'),
        throwsA(isA<A2uiValidationError>()),
      );
    });

    test('rejects a surface template for an unknown catalog', () {
      expect(
        () => _singleFieldUpgrader(
          catalog: _basicCatalog(),
          fieldType: FieldType.text,
          value: 'Ada',
          sourceSpan: 'Ada',
          surface: const _WrongSurfaceTemplate('https://example.com/other'),
        ),
        throwsA(isA<A2uiCatalogError>()),
      );
    });
  });
}

void _rpcTests() {
  group('Decision predicates', () {
    const ctx = AgentFunctionContext(
      catalogId: 'cat',
      surfaceId: 'surf',
      functionCallId: 'fc1',
    );

    Future<Object?> invoke(
      DecisionModel model,
      NamedPredicateSpec spec,
    ) async => await buildPredicateAgentFunctions(
      model,
      [spec],
      sessionId: 'sess',
      rateLimiter: SessionRateLimiter(),
    ).single.handler({'value': 'input'}, ctx);

    test('scrubs model failure details from the RPC error', () async {
      final spec = NamedPredicateSpec(
        name: 'is_refund_request',
        questionPrompt: 'Is this a refund request?',
      );
      await expectLater(
        invoke((_) async => throw StateError('db password leaked'), spec),
        throwsA(
          isA<A2uiRpcError>().having(
            (A2uiRpcError e) => e.message,
            'message',
            allOf(
              'Decision predicate evaluation failed.',
              isNot(contains('leaked')),
            ),
          ),
        ),
      );
    });

    test('applies NamedPredicateSpec.timeout with a generic error', () async {
      final spec = NamedPredicateSpec(
        name: 'is_refund_request',
        questionPrompt: 'Is this a refund request?',
        timeout: const Duration(milliseconds: 20),
      );
      await expectLater(
        invoke(
          _delayedModel(MockDecisionModel().call, const [Duration(seconds: 5)]),
          spec,
        ),
        throwsA(
          isA<A2uiRpcError>().having(
            (A2uiRpcError e) => e.message,
            'message',
            'Decision predicate evaluation failed.',
          ),
        ),
      );
    });

    test('reject non-positive Duration settings', () {
      expect(
        () => NamedPredicateSpec(
          name: 'is_refund_request',
          questionPrompt: 'Is this a refund request?',
          timeout: Duration.zero,
        ),
        throwsArgumentError,
      );
      expect(
        () => SessionRateLimiter(window: Duration.zero),
        throwsArgumentError,
      );
    });

    test('the default monotonic clock enforces maxCalls', () {
      final limiter = SessionRateLimiter(maxCalls: 2);
      expect(limiter.tryAcquire('s'), isTrue);
      expect(limiter.tryAcquire('s'), isTrue);
      expect(limiter.tryAcquire('s'), isFalse);
    });
  });
}
