/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {describe, expect, it} from 'vitest';

import {
  A2uiCatalogError,
  A2uiValidationError,
  InMemoryCatalogProvider,
  RendererState,
} from '@a2ui/agent';

import {
  ActionSpec,
  CatalogDecisionGraph,
  DEFAULT_MIN_TEMPLATE_CONFIDENCE,
  DeterministicMockExtractor,
  ExpressSurfaceSpec,
  ExtractedField,
  type FieldExtractor,
  FieldType,
  GatedTemplateEvaluator,
  GatedTemplateSpec,
  MockDecisionModel,
  ProseSurfaceUpgrader,
  ProseTemplateSpec,
  pruneComponents,
  redactPayload,
  ToolPointerBinder,
  TypedFieldSpec,
  extractGatesAndVariants,
} from '../src/index.js';

function loadCatalog(doc: Record<string, unknown>) {
  return new InMemoryCatalogProvider(doc).load();
}

const BASIC_CATALOG_DOC: Record<string, unknown> = {
  catalogId: 'https://example.com/cat/basic',
  protocolVersion: '1.0',
  components: {
    Column: {
      type: 'object',
      properties: {
        children: {$ref: 'common_types.json#/$defs/ChildList'},
      },
      required: ['children'],
    },
    Card: {
      type: 'object',
      properties: {
        child: {$ref: 'common_types.json#/$defs/ComponentId'},
      },
      required: ['child'],
    },
    Modal: {
      type: 'object',
      properties: {
        trigger: {$ref: 'common_types.json#/$defs/ComponentId'},
        content: {$ref: 'common_types.json#/$defs/ComponentId'},
      },
      required: ['trigger', 'content'],
    },
    Tabs: {
      type: 'object',
      properties: {
        tabs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: {$ref: 'common_types.json#/$defs/DynamicString'},
              child: {$ref: 'common_types.json#/$defs/ComponentId'},
            },
            required: ['title', 'child'],
          },
        },
      },
      required: ['tabs'],
    },
    Text: {
      type: 'object',
      properties: {
        text: {$ref: 'common_types.json#/$defs/DynamicString'},
      },
      required: ['text'],
    },
    Button: {
      type: 'object',
      properties: {
        label: {$ref: 'common_types.json#/$defs/DynamicString'},
        action: {$ref: 'common_types.json#/$defs/Action'},
      },
      required: ['label', 'action'],
    },
  },
};

describe('gated template pruning and validation', () => {
  it('cascade-prunes parents losing required children and removes unreachable descendants', () => {
    const catalog = loadCatalog(BASIC_CATALOG_DOC);
    const graph = new CatalogDecisionGraph([catalog]);
    const components: Array<Record<string, unknown>> = [
      {id: 'root', component: 'Column', children: ['card', 'modal', 'tabs', 'tmpl_list', 'kept']},
      // Card has required `child` -> pruning `card_body` must cascade-prune `card`.
      {id: 'card', component: 'Card', child: 'card_body'},
      {id: 'card_body', component: 'Text', text: 'Pruned body'},
      // Modal has required `trigger` and `content` -> pruning `modal_trigger` cascades `modal` and orphans `modal_content`.
      {id: 'modal', component: 'Modal', trigger: 'modal_trigger', content: 'modal_content'},
      {id: 'modal_trigger', component: 'Text', text: 'Open'},
      {id: 'modal_content', component: 'Text', text: 'Orphaned modal body'},
      // Tabs has named child array -> pruning its only tab child cascades `tabs`.
      {id: 'tabs', component: 'Tabs', tabs: [{title: 'Only', child: 'tab_child'}]},
      {id: 'tab_child', component: 'Text', text: 'Tab body'},
      // Template ChildList -> pruning template `componentId` cascades `tmpl_list`.
      {id: 'tmpl_list', component: 'Column', children: {componentId: 'row_item', path: '/items'}},
      {id: 'row_item', component: 'Text', text: 'Item'},
      // Surviving branch.
      {id: 'kept', component: 'Text', text: 'Still here'},
      // Unreachable orphan container and its descendant.
      {id: 'orphan_col', component: 'Column', children: ['orphan_leaf']},
      {id: 'orphan_leaf', component: 'Text', text: 'Unreachable'},
    ];

    const kept = pruneComponents(
      components,
      new Set(['card_body', 'modal_trigger', 'tab_child', 'row_item']),
      {graph, surfaceCatalogId: catalog.id},
    );
    const keptIds = kept.map(c => c.id);
    expect(keptIds).toEqual(['root', 'kept']);
    expect(kept[0].children).toEqual(['kept']);
  });

  it('prunes unreachable descendants when a container is pruned without a graph', () => {
    const components: Array<Record<string, unknown>> = [
      {id: 'root', component: 'Column', children: ['section', 'footer']},
      {id: 'section', component: 'Column', children: ['nested_leaf']},
      {id: 'nested_leaf', component: 'Text', text: 'Nested'},
      {id: 'footer', component: 'Text', text: 'Footer'},
    ];
    const kept = pruneComponents(components, new Set(['section']));
    expect(kept.map(c => c.id)).toEqual(['root', 'footer']);
    expect(kept[0].children).toEqual(['footer']);
  });

  it('abstains in GatedTemplateEvaluator when upward cascade prunes root', async () => {
    const catalog = loadCatalog(BASIC_CATALOG_DOC);
    const spec = new GatedTemplateSpec({
      id: 'single_card',
      description: 'Single card root',
      catalogId: catalog.id,
      components: [
        {id: 'root', component: 'Card', child: 'inner'},
        {
          id: 'inner',
          component: 'Text',
          text: 'Optional',
          '@metadata': {extensions: {a2ui_gate: {condition: 'Show inner?', threshold: 0.5}}},
        },
      ],
    });
    const mock = new MockDecisionModel({scriptedAnswers: {'gate:inner': 0.1}});
    const evaluator = new GatedTemplateEvaluator(mock.asModel(), {
      transportCatalogs: [catalog],
      templates: [spec],
    });
    const result = await evaluator.evaluate('single_card', 'Show card', {});
    expect(result.abstained).toBe(true);
    expect(result.messages).toEqual([]);
    expect(result.prunedComponentIds).toContain('root');
    expect(result.prunedComponentIds).toContain('inner');
  });

  it('rejects gate or variant on root, dual extensions, and invalid variant minConfidence', () => {
    expect(() =>
      extractGatesAndVariants([
        {
          id: 'root',
          component: 'Column',
          children: [],
          '@metadata': {extensions: {a2ui_gate: {condition: 'Show root?'}}},
        },
      ]),
    ).toThrow(A2uiCatalogError);

    expect(() =>
      extractGatesAndVariants([
        {
          id: 'root',
          component: 'Column',
          children: [],
          '@metadata': {
            extensions: {a2ui_variant: {group: 'g', name: 'a', description: 'Option A'}},
          },
        },
      ]),
    ).toThrow(A2uiCatalogError);

    expect(() =>
      extractGatesAndVariants([
        {id: 'root', component: 'Column', children: ['dual']},
        {
          id: 'dual',
          component: 'Text',
          text: 'Both',
          '@metadata': {
            extensions: {
              a2ui_gate: {condition: 'Show?'},
              a2ui_variant: {group: 'g', name: 'a', description: 'Option A'},
            },
          },
        },
      ]),
    ).toThrow(A2uiCatalogError);

    expect(() =>
      extractGatesAndVariants([
        {id: 'root', component: 'Column', children: ['v1']},
        {
          id: 'v1',
          component: 'Text',
          text: 'Bad conf',
          '@metadata': {
            extensions: {
              a2ui_variant: {
                group: 'g',
                name: 'a',
                description: 'Option A',
                minConfidence: 1.5,
              },
            },
          },
        },
      ]),
    ).toThrow(A2uiValidationError);
  });
});

describe('tool pointer binder scoping, actions, and multi-catalog targets', () => {
  it('scopes slot question IDs across multiple targets sharing a slot name', async () => {
    const catalog = loadCatalog({
      catalogId: 'https://example.com/cat/shared',
      protocolVersion: '1.0',
      components: {
        BannerA: {
          type: 'object',
          properties: {title: {$ref: 'common_types.json#/$defs/DynamicString'}},
          required: ['title'],
        },
        BannerB: {
          type: 'object',
          properties: {title: {$ref: 'common_types.json#/$defs/DynamicString'}},
          required: ['title'],
        },
      },
    });
    const mock = new MockDecisionModel({
      scriptedAnswers: {
        'select:target': 'https://example.com/cat/shared:BannerB',
        'slot:https://example.com/cat/shared:BannerA:title': '/titleA',
        'slot:https://example.com/cat/shared:BannerB:title': '/titleB',
      },
    });
    const binder = new ToolPointerBinder(mock.asModel(), {
      transportCatalogs: [catalog],
      componentTargets: ['BannerA', 'BannerB'],
    });
    const state = new RendererState([catalog]);
    const result = await binder.bindToolOutput(
      'Show banner B',
      'get_banner',
      {titleA: 'First', titleB: 'Second'},
      {surfaceId: 's1', rendererState: state},
    );
    expect(result.abstained).toBe(false);
    expect(result.targetId).toBe('https://example.com/cat/shared:BannerB');
    const root = state.getSurface('s1')?.componentsModel.get('root');
    expect(root?.type).toBe('BannerB');
    expect(root?.properties.title).toEqual({'@path': '/titleB'});
  });

  it('wires actions into ACTION slots and resolves ComponentKey across multiple catalogs', async () => {
    const cat1 = loadCatalog({
      catalogId: 'https://example.com/cat/one',
      protocolVersion: '1.0',
      components: {
        ActionCard: {
          type: 'object',
          properties: {
            label: {$ref: 'common_types.json#/$defs/DynamicString'},
            action: {$ref: 'common_types.json#/$defs/Action'},
          },
          required: ['label', 'action'],
        },
        SharedWidget: {
          type: 'object',
          properties: {text: {$ref: 'common_types.json#/$defs/DynamicString'}},
          required: ['text'],
        },
      },
    });
    const cat2 = loadCatalog({
      catalogId: 'https://example.com/cat/two',
      protocolVersion: '1.0',
      components: {
        SharedWidget: {
          type: 'object',
          properties: {text: {$ref: 'common_types.json#/$defs/DynamicString'}},
          required: ['text'],
        },
      },
    });

    // Ambiguous bare name across two catalogs must throw.
    expect(
      () =>
        new ToolPointerBinder(new MockDecisionModel().asModel(), {
          transportCatalogs: [cat1, cat2],
          componentTargets: ['SharedWidget'],
        }),
    ).toThrow(A2uiCatalogError);

    // Unambiguous bare name AND explicit [catalogId, name] ComponentKey both work.
    const action = new ActionSpec({
      id: 'approve_order',
      label: 'Approve Order',
      context: {orderId: '/id'},
    });
    const mock = new MockDecisionModel({
      scriptedAnswers: {
        'select:target': 'https://example.com/cat/one:ActionCard',
        'slot:https://example.com/cat/one:ActionCard:label': '/title',
        'slot:https://example.com/cat/one:ActionCard:action': 'approve_order',
      },
    });
    const binder = new ToolPointerBinder(mock.asModel(), {
      transportCatalogs: [cat1, cat2],
      componentTargets: ['ActionCard', ['https://example.com/cat/two', 'SharedWidget']],
    });
    const state = new RendererState([cat1, cat2]);
    const result = await binder.bindToolOutput(
      'Approve this order',
      'get_order',
      {id: 'ORD-1', title: 'Order #1'},
      {surfaceId: 's_action', rendererState: state, actions: [action]},
    );
    expect(result.abstained).toBe(false);
    const root = state.getSurface('s_action')?.componentsModel.get('root');
    expect(root?.properties.action).toEqual({
      event: {
        name: 'approve_order',
        context: {orderId: {'@path': '/id'}},
      },
    });
  });
});

describe('prose upgrader grounding, timeout/error abstention, and defaults', () => {
  const catalog = loadCatalog(BASIC_CATALOG_DOC);

  function makeUpgrader(
    fields: TypedFieldSpec[],
    extractor: FieldExtractor,
    options: {timeoutSeconds?: number | null} = {},
  ): ProseSurfaceUpgrader {
    const tmpl = new ProseTemplateSpec({
      id: 'record',
      description: 'Structured record',
      surface: new ExpressSurfaceSpec({
        id: 'record',
        description: 'Structured record',
        catalogId: catalog.id,
        dsl: 'root = Text("ok")',
      }),
      fields,
    });
    const mock = new MockDecisionModel({
      scriptedAnswers: {
        'gate:has_structured_content': 0.95,
        'select:template': 'record',
      },
    });
    return new ProseSurfaceUpgrader(mock.asModel(), extractor, {
      transportCatalogs: [catalog],
      templates: [tmpl],
      timeoutSeconds: options.timeoutSeconds,
    });
  }

  it('uses DEFAULT_MIN_TEMPLATE_CONFIDENCE = 0.65 and validates non-empty unique templates', () => {
    expect(DEFAULT_MIN_TEMPLATE_CONFIDENCE).toBe(0.65);
    const mock = new MockDecisionModel();
    const extractor = new DeterministicMockExtractor({});

    expect(
      () =>
        new ProseSurfaceUpgrader(mock.asModel(), extractor, {
          transportCatalogs: [catalog],
          templates: [],
        }),
    ).toThrow(RangeError);

    const makeTmpl = () =>
      new ProseTemplateSpec({
        id: 'dup',
        description: 'Duplicate',
        surface: new ExpressSurfaceSpec({
          id: 'dup',
          description: 'Duplicate',
          catalogId: catalog.id,
          dsl: 'root = Text("ok")',
        }),
        fields: [new TypedFieldSpec({path: '/x', fieldType: FieldType.TEXT, description: 'X'})],
      });
    expect(
      () =>
        new ProseSurfaceUpgrader(mock.asModel(), extractor, {
          transportCatalogs: [catalog],
          templates: [makeTmpl(), makeTmpl()],
        }),
    ).toThrow(A2uiCatalogError);
  });

  it('enforces boolean polarity and preceding negation checks', async () => {
    const flagField = [
      new TypedFieldSpec({path: '/confirmed', fieldType: FieldType.BOOLEAN, description: 'Flag'}),
    ];
    // Negated positive span must reject true.
    const upgraderRejectTrue = makeUpgrader(
      flagField,
      new DeterministicMockExtractor({
        '/confirmed': new ExtractedField({
          path: '/confirmed',
          value: true,
          sourceSpan: 'not confirmed',
        }),
      }),
    );
    const resNegated = await upgraderRejectTrue.upgrade('Your booking is not confirmed yet.');
    expect(resNegated.abstained).toBe(true);

    // Same negated span grounds false.
    const upgraderAcceptFalse = makeUpgrader(
      flagField,
      new DeterministicMockExtractor({
        '/confirmed': new ExtractedField({
          path: '/confirmed',
          value: false,
          sourceSpan: 'not confirmed',
        }),
      }),
    );
    const resFalse = await upgraderAcceptFalse.upgrade('Your booking is not confirmed yet.');
    expect(resFalse.abstained).toBe(false);
    expect(resFalse.extractedData.confirmed).toBe(false);

    // Preceding negation in prose outside span must also reject true.
    const upgraderOuterNeg = makeUpgrader(
      flagField,
      new DeterministicMockExtractor({
        '/confirmed': new ExtractedField({
          path: '/confirmed',
          value: true,
          sourceSpan: 'approved',
        }),
      }),
    );
    const resOuterNeg = await upgraderOuterNeg.upgrade('The request was never approved.');
    expect(resOuterNeg.abstained).toBe(true);
  });

  it('parses and grounds DATE, TIME, DATETIME, and DURATION semantically', async () => {
    const fields = [
      new TypedFieldSpec({path: '/date', fieldType: FieldType.DATE, description: 'Date'}),
      new TypedFieldSpec({path: '/time', fieldType: FieldType.TIME, description: 'Time'}),
      new TypedFieldSpec({path: '/dt', fieldType: FieldType.DATETIME, description: 'DateTime'}),
      new TypedFieldSpec({path: '/dur', fieldType: FieldType.DURATION, description: 'Duration'}),
    ];
    const upgrader = makeUpgrader(
      fields,
      new DeterministicMockExtractor({
        '/date': new ExtractedField({
          path: '/date',
          value: '2026-07-04',
          sourceSpan: 'July 4, 2026',
        }),
        '/time': new ExtractedField({
          path: '/time',
          value: '14:30',
          sourceSpan: '2:30 PM',
        }),
        '/dt': new ExtractedField({
          path: '/dt',
          value: '2026-07-04T14:30:00',
          sourceSpan: 'July 4, 2026 at 2:30 PM',
        }),
        '/dur': new ExtractedField({
          path: '/dur',
          value: 'PT1H30M',
          sourceSpan: '1 hour and 30 minutes',
        }),
      }),
    );
    const res = await upgrader.upgrade(
      'The session starts on July 4, 2026 at 2:30 PM and lasts 1 hour and 30 minutes.',
    );
    expect(res.abstained).toBe(false);
    expect(res.extractedData).toEqual({
      date: '2026-07-04',
      time: '14:30',
      dt: '2026-07-04T14:30:00',
      dur: 'PT1H30M',
    });

    // Rejects invalid/ungrounded date and distance 'm' misparsed as minutes.
    const badDurUpgrader = makeUpgrader(
      [new TypedFieldSpec({path: '/dur', fieldType: FieldType.DURATION, description: 'Duration'})],
      new DeterministicMockExtractor({
        '/dur': new ExtractedField({
          path: '/dur',
          value: 'PT10M',
          sourceSpan: 'walked 10m north',
        }),
      }),
    );
    const resBadDur = await badDurUpgrader.upgrade('We walked 10m north from the station.');
    expect(resBadDur.abstained).toBe(true);
  });

  it('catches extractor errors and enforces timeoutSeconds by abstaining', async () => {
    const fields = [new TypedFieldSpec({path: '/x', fieldType: FieldType.TEXT, description: 'X'})];
    const throwingExtractor: FieldExtractor = {
      async extract() {
        throw new Error('upstream boom');
      },
    };
    const resErr = await makeUpgrader(fields, throwingExtractor).upgrade('Value X is 123.');
    expect(resErr.abstained).toBe(true);
    expect(resErr.reason).toContain('upstream boom');

    const slowExtractor: FieldExtractor = {
      async extract() {
        await new Promise(resolve => setTimeout(resolve, 200));
        return {fields: {}, latencyMs: 200, modelId: 'slow'};
      },
    };
    const resTimeout = await makeUpgrader(fields, slowExtractor, {timeoutSeconds: 0.02}).upgrade(
      'Value X is 123.',
    );
    expect(resTimeout.abstained).toBe(true);
    expect(resTimeout.reason.toLowerCase()).toContain('timed out');
  });
});

describe('redactPayload shared-reference budget enforcement', () => {
  it('truncates by default and throws A2uiValidationError when onBudgetExhausted is raise', () => {
    const shared = {label: 'reused'};
    const refs: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 600; i++) {
      refs.push(shared);
    }
    const payload = {items: refs};

    const truncated = redactPayload(payload, {onBudgetExhausted: 'truncate'});
    const items = truncated.items as Array<Record<string, unknown>>;
    expect(items.length).toBe(600);
    // First 501 references (initial + 500 shared budget) keep their content; later ones truncate to {}.
    expect(items[0]).toEqual({label: 'reused'});
    expect(items[599]).toEqual({});

    expect(() => redactPayload(payload, {onBudgetExhausted: 'raise'})).toThrow(A2uiValidationError);
  });
});
