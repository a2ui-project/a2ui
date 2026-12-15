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

import {readFileSync} from 'fs';
import {dirname, resolve} from 'path';
import {fileURLToPath} from 'url';

import yaml from 'js-yaml';
import {describe, expect, it} from 'vitest';

import {A2uiError, InMemoryCatalogProvider, RendererState} from '@a2ui/agent';

import {
  answerFromDistribution,
  ask,
  buildPredicateAgentFunctions,
  Calibration,
  CascadeConfig,
  CatalogDecisionGraph,
  choice,
  DecisionAnswer,
  DecisionBatch,
  DecisionCascadeRouter,
  DecisionDistribution,
  type DecisionModel,
  DecisionModelError,
  DecisionQuestion,
  DefaultSecretFilter,
  DeterministicMockExtractor,
  ExpressSurfaceSpec,
  ExpressSurfaceTemplate,
  ExtractedField,
  type FieldType,
  GatedTemplateEvaluator,
  GatedTemplateSpec,
  inspectPointers,
  invokeDecisionModel,
  MockDecisionModel,
  NamedPredicateSpec,
  PointerSummary,
  ProseSurfaceUpgrader,
  ProseTemplateSpec,
  QuestionKind,
  type QuestionSpec,
  redactPayload,
  score,
  type ScriptedAnswerSpec,
  SessionRateLimiter,
  ToolPointerBinder,
  TypedFieldSpec,
  yesNo,
} from '../src/index.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SUITE_DIR = resolve(THIS_DIR, '../../../../conformance/experimental/decision');

interface RawCase {
  name: string;
  operation: string;
  [key: string]: unknown;
}

function loadCases(filename: string): RawCase[] {
  const content = readFileSync(resolve(SUITE_DIR, filename), 'utf8');
  const parsed = yaml.load(content);
  expect(Array.isArray(parsed)).toBe(true);
  return parsed as RawCase[];
}

function loadCatalog(doc: unknown) {
  return new InMemoryCatalogProvider(doc as Record<string, unknown>).load();
}

describe('conformance/experimental/decision/kernel.yaml', () => {
  for (const tc of loadCases('kernel.yaml')) {
    it(tc.name, async () => {
      if (tc.operation === 'ask') {
        const mock = new MockDecisionModel({
          scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
        });
        const questions: Record<string, QuestionSpec> = {};
        for (const [qName, rawSpec] of Object.entries(
          tc.questions as Record<string, Record<string, unknown>>,
        )) {
          if (rawSpec.kind === 'yes_no') {
            questions[qName] = yesNo(rawSpec.prompt as string);
          } else if (rawSpec.kind === 'choice') {
            questions[qName] = choice(rawSpec.prompt as string, rawSpec.options as string[], {
              allowNone: (rawSpec.allow_none as boolean | undefined) ?? true,
            });
          } else if (rawSpec.kind === 'score') {
            questions[qName] = score(rawSpec.prompt as string, rawSpec.levels as string[]);
          } else {
            throw new Error(`Unknown question kind: ${String(rawSpec.kind)}`);
          }
        }
        const answers = await ask(mock.asModel(), questions, {state: tc.state as string});
        for (const [qName, exp] of Object.entries(
          tc.expect as Record<string, Record<string, unknown>>,
        )) {
          const ans = answers.require(qName);
          const [topLabel, topProb] = ans.top();
          expect(topLabel).toBe(exp.top_label);
          if ('yes_min' in exp) expect(ans.yes).toBeGreaterThanOrEqual(exp.yes_min as number);
          if ('confidence_min' in exp) {
            expect(topProb).toBeGreaterThanOrEqual(exp.confidence_min as number);
          }
          if ('expected_value_min' in exp) {
            expect(ans.expected).not.toBeNull();
            expect(ans.expected!).toBeGreaterThanOrEqual(exp.expected_value_min as number);
          }
        }
      } else if (tc.operation === 'calibration') {
        const cal = new Calibration(tc.temperature as number);
        const calibrated = cal.apply(tc.raw_probabilities as Record<string, number>);
        const qSpec = tc.question as Record<string, string>;
        const question = new DecisionQuestion({
          id: qSpec.id,
          kind: qSpec.kind as QuestionKind,
          prompt: qSpec.prompt,
        });
        const ans = answerFromDistribution(question, new DecisionDistribution(calibrated));
        const exp = tc.expect as Record<string, unknown>;
        expect(ans.top()[0]).toBe(exp.top_label);
        expect(ans.yes).toBeGreaterThan(exp.yes_gt as number);
        const sum = Object.values(calibrated).reduce((a, b) => a + b, 0);
        expect(sum).toBeCloseTo(exp.prob_sum as number, 6);
      } else if (tc.operation === 'catalog_graph') {
        const catalogs = (tc.catalogs as unknown[]).map(loadCatalog);
        const graph = new CatalogDecisionGraph(catalogs);
        const exp = tc.expect as Record<string, unknown>;
        expect(graph.protocolVersion).toBe(exp.protocol_version);
        expect(graph.surfaceCatalogId).toBe(exp.surface_catalog_id);
        if (exp.bare_lookup_card_is_null) {
          expect(graph.getComponent('Card')).toBeUndefined();
        }
        for (const compExp of exp.qualified_components as Array<Record<string, unknown>>) {
          const node = graph.getComponent([compExp.catalog_id as string, compExp.name as string]);
          expect(node).toBeDefined();
          if (!node) continue;
          expect(node.isContainer).toBe(compExp.is_container);
          expect(node.hasActionSlot).toBe(compExp.has_action_slot);
          if ('allowed_parents' in compExp) {
            expect([...node.allowedParents]).toEqual(compExp.allowed_parents);
          }
          if ('allowed_children' in compExp) {
            expect([...node.allowedChildren]).toEqual(compExp.allowed_children);
          }
          const actualSlots = Object.fromEntries(node.slots.map(s => [s.name, s.kind]));
          for (const [slotName, slotKind] of Object.entries(
            compExp.slot_kinds as Record<string, string>,
          )) {
            expect(actualSlots[slotName]).toBe(slotKind);
          }
        }
      } else if (tc.operation === 'invoke_errors') {
        const batch = new DecisionBatch({
          state: 'test',
          questions: [
            new DecisionQuestion({
              id: 'q1',
              kind: QuestionKind.CHOICE,
              prompt: 'Pick one',
              options: ['a', 'b'],
              allowNone: false,
            }),
          ],
        });
        for (const sub of tc.cases as Array<Record<string, string>>) {
          let model: DecisionModel;
          if (sub.mode === 'missing_answer') {
            model = async () => [];
          } else if (sub.mode === 'invalid_option') {
            model = async () => [
              new DecisionAnswer({
                questionId: 'q1',
                distribution: new DecisionDistribution({bogus: 1.0}),
              }),
            ];
          } else if (sub.mode === 'backend_exception') {
            model = async () => {
              throw new Error('backend down');
            };
          } else {
            throw new Error(`Unknown error mode: ${sub.mode}`);
          }
          let caught: unknown;
          try {
            await invokeDecisionModel(model, batch);
          } catch (err) {
            caught = err;
          }
          expect(caught).toBeInstanceOf(DecisionModelError);
          expect((caught as DecisionModelError).code).toBe(sub.expect_code);
        }
      } else {
        throw new Error(`Unknown kernel operation: ${tc.operation}`);
      }
    });
  }
});

describe('conformance/experimental/decision/payload.yaml', () => {
  for (const tc of loadCases('payload.yaml')) {
    it(tc.name, () => {
      if (tc.operation === 'inspect_pointers') {
        const summaries = new Map(
          inspectPointers(tc.payload as Record<string, unknown>).map(p => [p.path, p]),
        );
        for (const [ptr, exp] of Object.entries(
          tc.expect_pointers as Record<string, Record<string, string>>,
        )) {
          const found = summaries.get(ptr);
          expect(found, `Missing pointer ${ptr}`).toBeDefined();
          expect(found?.valueType).toBe(exp.value_type);
          expect(found?.semanticType).toBe(exp.semantic_type);
        }
      } else if (tc.operation === 'redact_and_inspect') {
        const exclude = (tc.exclude as string[] | undefined) ?? [];
        const summaries = new Map(
          inspectPointers(tc.payload as Record<string, unknown>, {exclude}).map(p => [p.path, p]),
        );
        for (const ptr of tc.expect_present_pointers as string[]) {
          expect(summaries.has(ptr)).toBe(true);
        }
        for (const ptr of tc.expect_absent_pointers as string[]) {
          expect(summaries.has(ptr)).toBe(false);
        }
        const redacted = redactPayload(tc.payload as Record<string, unknown>, {exclude});
        expect(redacted).toEqual(tc.expect_redacted);
      } else if (tc.operation === 'secret_filter') {
        const flt = new DefaultSecretFilter({
          extraKeys: (tc.extra_keys as string[] | undefined) ?? [],
          allowlist: (tc.allowlist as string[] | undefined) ?? [],
        });
        for (const check of tc.checks as Array<{path: string; expect_secret: boolean}>) {
          const summary = new PointerSummary({path: check.path, valueType: 'string'});
          expect(flt.isSecret(summary)).toBe(check.expect_secret);
        }
      } else {
        throw new Error(`Unknown payload operation: ${tc.operation}`);
      }
    });
  }
});

describe('conformance/experimental/decision/cascade.yaml', () => {
  for (const tc of loadCases('cascade.yaml')) {
    it(tc.name, async () => {
      expect(tc.operation).toBe('route');
      const cfgRaw = (tc.config as Record<string, unknown> | undefined) ?? {};
      const config = new CascadeConfig({
        needsUiThreshold: cfgRaw.needs_ui_threshold as number | undefined,
        tightBudgetMs: cfgRaw.tight_budget_ms as number | undefined,
        templateMinConfidence: cfgRaw.template_min_confidence as number | undefined,
        pruneThreshold: cfgRaw.prune_threshold as number | undefined,
        layoutFloor: cfgRaw.layout_floor as string[] | null | undefined,
      });
      const templates = ((tc.templates as Array<Record<string, unknown>> | undefined) ?? []).map(
        t => ({
          id: t.id as string,
          description: t.description as string,
          catalogId: (t.catalog_id as string | undefined) ?? null,
        }),
      );
      const mock = new MockDecisionModel({
        scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
      });
      const router = new DecisionCascadeRouter(mock.asModel(), {templates, config});
      const catalogs = (tc.catalogs as unknown[]).map(loadCatalog);
      const decision = await router.route(tc.prompt as string, catalogs);

      const exp = tc.expect as Record<string, unknown>;
      expect(decision.tier).toBe(exp.tier);
      expect(decision.template?.id ?? null).toBe(exp.template_id);
      if ('catalog_count' in exp) {
        expect(decision.catalogs.length).toBe(exp.catalog_count);
      }
      if ('kept_components' in exp) {
        const kept = new Set(decision.catalogs[0].components.keys());
        for (const comp of exp.kept_components as string[]) {
          expect(kept.has(comp)).toBe(true);
        }
        for (const comp of (exp.dropped_components as string[] | undefined) ?? []) {
          expect(kept.has(comp)).toBe(false);
        }
      }
    });
  }
});

describe('conformance/experimental/decision/binder.yaml', () => {
  for (const tc of loadCases('binder.yaml')) {
    it(tc.name, async () => {
      const catalog = loadCatalog(tc.catalog);
      const mock = new MockDecisionModel({
        scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
      });
      const state = new RendererState([catalog]);

      let binder: ToolPointerBinder;
      if (tc.operation === 'bind_express_template') {
        const t = tc.template as Record<string, unknown>;
        const spec = new ExpressSurfaceSpec({
          id: t.id as string,
          description: t.description as string,
          catalogId: t.catalog_id as string,
          requiredPaths: (t.required_paths as string[] | undefined) ?? [],
          dsl: t.dsl as string,
        });
        const template = new ExpressSurfaceTemplate(spec, {catalogs: [catalog]});
        binder = new ToolPointerBinder(mock.asModel(), {
          transportCatalogs: [catalog],
          surfaceTemplates: [template],
        });
      } else if (tc.operation === 'bind_component_target') {
        binder = new ToolPointerBinder(mock.asModel(), {
          transportCatalogs: [catalog],
          componentTargets: [tc.component_target as string],
        });
      } else {
        throw new Error(`Unknown binder operation: ${tc.operation}`);
      }

      const result = await binder.bindToolOutput(
        tc.intent as string,
        tc.tool_name as string,
        tc.tool_output,
        {surfaceId: tc.surface_id as string, rendererState: state},
      );
      const exp = tc.expect as Record<string, unknown>;
      expect(result.abstained).toBe(exp.abstained);
      expect(state.surfaceCatalogs).toEqual(exp.committed_surface_catalogs);
      if (!exp.abstained) {
        expect(result.targetId).toBe(exp.target_id);
        const surface = state.getSurface(exp.surface_id as string);
        expect(surface).toBeDefined();
        const data = (surface?.dataModel.get('/') ?? {}) as Record<string, unknown>;
        for (const key of (exp.data_model_has_keys as string[] | undefined) ?? []) {
          expect(key in data).toBe(true);
        }
        for (const key of (exp.data_model_absent_keys as string[] | undefined) ?? []) {
          expect(key in data).toBe(false);
        }
        if ('root_component' in exp) {
          const root = surface?.componentsModel.get('root');
          expect(root).toBeDefined();
          expect(root?.type).toBe(exp.root_component);
          for (const [k, v] of Object.entries(
            (exp.root_props as Record<string, unknown> | undefined) ?? {},
          )) {
            expect(root?.properties[k]).toEqual(v);
          }
        }
      }
    });
  }
});

describe('conformance/experimental/decision/rpc.yaml', () => {
  for (const tc of loadCases('rpc.yaml')) {
    it(tc.name, async () => {
      if (tc.operation === 'validate_predicate_specs') {
        for (const badName of tc.invalid_names as string[]) {
          expect(
            () => new NamedPredicateSpec({name: badName, questionPrompt: 'Valid prompt?'}),
          ).toThrow();
        }
        for (const goodName of tc.valid_names as string[]) {
          const spec = new NamedPredicateSpec({name: goodName, questionPrompt: 'Valid prompt?'});
          expect(spec.name).toBe(goodName);
        }
      } else if (tc.operation === 'invoke_predicate') {
        const pred = tc.predicate as Record<string, unknown>;
        const spec = new NamedPredicateSpec({
          name: pred.name as string,
          questionPrompt: pred.question_prompt as string,
          maxInputLength: (pred.max_input_length as number | undefined) ?? 2_000,
        });
        const mock = new MockDecisionModel({
          scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
        });
        const limiter = new SessionRateLimiter({maxCalls: 10, windowSeconds: 60.0});
        const fns = buildPredicateAgentFunctions(mock.asModel(), [spec], {
          sessionId: 'sess_1',
          rateLimiter: limiter,
        });
        expect(fns.length).toBe(1);
        const res = await fns[0].handler({value: tc.input_value}, undefined as never);
        expect(res).toBe(tc.expect_result);
      } else if (tc.operation === 'rate_limiter') {
        let currentTime = 0.0;
        const limiter = new SessionRateLimiter({
          maxCalls: tc.max_calls as number,
          windowSeconds: tc.window_seconds as number,
          clock: () => currentTime,
        });
        for (const step of tc.steps as Array<Record<string, unknown>>) {
          currentTime = Number(step.now);
          if (step.expect_allowed) {
            limiter.acquire(step.session_id as string);
          } else {
            let caught: unknown;
            try {
              limiter.acquire(step.session_id as string);
            } catch (err) {
              caught = err;
            }
            expect(caught).toBeInstanceOf(A2uiError);
            expect((caught as A2uiError).code).toBe(step.expect_error_code);
          }
        }
      } else {
        throw new Error(`Unknown rpc operation: ${tc.operation}`);
      }
    });
  }
});

describe('conformance/experimental/decision/gated.yaml', () => {
  for (const tc of loadCases('gated.yaml')) {
    it(tc.name, async () => {
      expect(tc.operation).toBe('evaluate_gated');
      const catalog = loadCatalog(tc.catalog);
      const spec = new GatedTemplateSpec({
        id: tc.template_id as string,
        description: 'Test gated template',
        catalogId: catalog.id,
        components: tc.components as Array<Record<string, unknown>>,
      });
      const mock = new MockDecisionModel({
        scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
      });
      const evaluator = new GatedTemplateEvaluator(mock.asModel(), {
        transportCatalogs: [catalog],
        templates: [spec],
      });
      const state = new RendererState([catalog]);
      const result = await evaluator.evaluate(
        tc.template_id as string,
        tc.intent as string,
        tc.payload,
        {surfaceId: tc.surface_id as string, rendererState: state},
      );

      const exp = tc.expect as Record<string, unknown>;
      expect(result.abstained).toBe(exp.abstained);
      const surface = state.getSurface(tc.surface_id as string);
      expect(surface).toBeDefined();
      const actualIds = new Set(surface?.componentsModel.keys ?? []);
      for (const cid of exp.kept_component_ids as string[]) {
        expect(actualIds.has(cid)).toBe(true);
      }
      for (const cid of exp.pruned_component_ids as string[]) {
        expect(actualIds.has(cid)).toBe(false);
      }
      const root = surface?.componentsModel.get('root');
      expect(root?.properties.children).toEqual(exp.root_children);
      const createSurface = (
        result.messages[0] as unknown as {
          createSurface?: {components?: Array<Record<string, unknown>>};
        }
      )?.createSurface;
      const strippedExtensions = (exp.stripped_extensions as string[] | undefined) ?? [
        'a2ui_gate',
        'a2ui_variant',
      ];
      for (const comp of createSurface?.components ?? []) {
        const meta = (comp['@metadata'] ?? comp.metadata) as
          | {extensions?: Record<string, unknown>}
          | undefined;
        for (const extName of strippedExtensions) {
          expect(meta?.extensions?.[extName]).toBeUndefined();
        }
      }
    });
  }
});

describe('conformance/experimental/decision/prose.yaml', () => {
  for (const tc of loadCases('prose.yaml')) {
    it(tc.name, async () => {
      expect(tc.operation).toBe('upgrade_prose');
      const catalog = loadCatalog(tc.catalog);
      const t = tc.template as Record<string, unknown>;
      const fields = (t.fields as Array<Record<string, unknown>>).map(
        f =>
          new TypedFieldSpec({
            path: f.path as string,
            fieldType: f.field_type as FieldType,
            description: f.description as string,
            required: (f.required as boolean | undefined) ?? true,
          }),
      );
      const surfaceSpec = new ExpressSurfaceSpec({
        id: t.id as string,
        description: t.description as string,
        catalogId: t.catalog_id as string,
        dsl: t.dsl as string,
      });
      const template = new ProseTemplateSpec({
        id: t.id as string,
        description: t.description as string,
        surface: surfaceSpec,
        fields,
      });
      const scriptedFields: Record<string, ExtractedField> = {};
      for (const [path, entry] of Object.entries(
        (tc.extracted_fields as Record<string, Record<string, unknown>> | undefined) ?? {},
      )) {
        scriptedFields[path] = new ExtractedField({
          path,
          value: entry.value,
          found: true,
          confidence: (entry.confidence as number | undefined) ?? 0.99,
          sourceSpan: (entry.source_span as string | undefined) ?? null,
        });
      }
      const extractor = new DeterministicMockExtractor(scriptedFields);
      const mock = new MockDecisionModel({
        scriptedAnswers: tc.scripted as Record<string, ScriptedAnswerSpec>,
      });
      const upgrader = new ProseSurfaceUpgrader(mock.asModel(), extractor, {
        transportCatalogs: [catalog],
        templates: [template],
      });
      const state = new RendererState([catalog]);
      const result = await upgrader.upgrade(tc.prose as string, {
        userQuery: (tc.user_query as string | undefined) ?? '',
        surfaceId: tc.surface_id as string,
        rendererState: state,
      });

      const exp = tc.expect as Record<string, unknown>;
      expect(result.abstained).toBe(exp.abstained);
      if ('extractor_calls' in exp) {
        expect(extractor.callCount).toBe(exp.extractor_calls);
      }
      if (exp.abstained) {
        if ('reason_contains' in exp) {
          expect(result.reason.toLowerCase()).toContain(exp.reason_contains as string);
        }
      } else {
        expect(result.templateId).toBe(exp.template_id);
        const surface = state.getSurface(tc.surface_id as string);
        expect(surface).toBeDefined();
        expect(surface?.dataModel.get('/') ?? {}).toEqual(exp.data_model);
      }
    });
  }
});
