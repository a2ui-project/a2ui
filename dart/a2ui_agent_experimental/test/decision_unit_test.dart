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
import 'package:a2ui_agent_experimental/src/decision/payload_inspector.dart'
    show composeSecretFilter;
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
  bool Function(PointerSummary)? isSecret,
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
    surface: surfaceSpec,
    fields: [
      TypedFieldSpec(
        path: '/val',
        fieldType: fieldType,
        description: 'Extracted value',
      ),
    ],
  );
  final extractor = DeterministicMockExtractor({
    '/val': ExtractedField(
      path: '/val',
      value: value,
      found: true,
      confidence: 0.99,
      pNull: 0.01,
      sourceSpan: sourceSpan,
    ),
  });
  final model = MockDecisionModel(
    scriptedAnswers: const {
      'gate:has_structured_content': 0.95,
      'select:template': 'card',
    },
  );
  return ProseSurfaceUpgrader(
    model.call,
    extractor,
    transportCatalogs: [catalog],
    templates: [template],
    isSecret: isSecret,
  );
}

void main() {
  group('DefaultSecretFilter composition', () {
    test('composeSecretFilter honors DefaultSecretFilter allowlist', () {
      final filter = DefaultSecretFilter(allowlist: ['/token']);
      final bool Function(PointerSummary)? composed = composeSecretFilter(
        filter.call,
      );
      expect(composed, isNotNull);
      expect(
        composed!(
          PointerSummary(path: '/token', valueType: PointerValueType.string),
        ),
        isFalse,
      );
      expect(
        composed(
          PointerSummary(path: '/password', valueType: PointerValueType.string),
        ),
        isTrue,
      );
    });

    test('composeSecretFilter still composes custom predicates additively', () {
      final bool Function(PointerSummary)? composed = composeSecretFilter(
        (PointerSummary p) => p.key == 'ssn',
      );
      expect(composed, isNotNull);
      expect(
        composed!(
          PointerSummary(path: '/ssn', valueType: PointerValueType.string),
        ),
        isTrue,
      );
      expect(
        composed(
          PointerSummary(path: '/password', valueType: PointerValueType.string),
        ),
        isTrue,
      );
      expect(
        composed(
          PointerSummary(path: '/name', valueType: PointerValueType.string),
        ),
        isFalse,
      );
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
          isSecret: DefaultSecretFilter(allowlist: ['/token']).call,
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
          isSecret: DefaultSecretFilter(allowlist: ['/token']).call,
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
        surface: surfaceSpec,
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
        isSecret: DefaultSecretFilter(allowlist: ['/token']).call,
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
        messages: [createMsg, updateMap],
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
          messages: const [
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': 's1',
                'catalogId': 'https://example.com/cat/basic',
              },
            },
            {
              'version': '1.0',
              'updateComponents': {
                'surfaceId': 's2',
                'components': <Object?>[],
              },
            },
          ],
        ),
        throwsA(isA<A2uiValidationError>()),
      );
    });
  });
}
