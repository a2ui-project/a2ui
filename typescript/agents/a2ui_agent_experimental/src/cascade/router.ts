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

/**
 * Single-batch UI gate, routing tier selector, and closure-preserving catalog pruning router.
 */

import {A2uiValidationError, type CatalogApi, ComponentPruningTransformer} from '@a2ui/agent';

import {CatalogDecisionGraph} from '../catalog-graph.js';
import {validateTemplateIds, validateUnitInterval} from '../internal.js';
import {
  type ComponentNodeSpec,
  type ConversationTurn,
  type DecisionAnswer,
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  type InputPart,
  QuestionKind,
  SlotKind,
} from '../models.js';
import {invokeDecisionModel} from '../runtime.js';

export const CascadeTier = {
  TEXT_ONLY: 'text_only',
  TEMPLATE: 'template',
  PRUNED_CATALOG: 'pruned_catalog',
  FULL_CATALOG: 'full_catalog',
  SANDBOX_APP: 'sandbox_app',
} as const;

export type CascadeTier = (typeof CascadeTier)[keyof typeof CascadeTier];

export type RouteReason =
  | ''
  | 'needs_ui_below_threshold'
  | 'tight_budget_no_templates'
  | 'tight_budget_template'
  | 'tight_budget_below_template_threshold'
  | 'catalog_exceeds_max_components'
  | 'batch_exceeds_max_questions'
  | 'pruned_catalog_empty'
  | 'selected_pruned_catalog'
  | 'tier_distribution_empty'
  | 'selected_template'
  | 'selected_sandbox_app'
  | 'selected_full_catalog';

export interface SurfaceTemplateSpec {
  readonly id: string;
  readonly description: string;
  readonly catalogId?: string | null;
}

export interface CascadeBatchFormatterInput {
  readonly prompt: string;
  readonly catalogs: readonly CatalogApi[];
  readonly graph: CatalogDecisionGraph | null;
  readonly templates: readonly SurfaceTemplateSpec[];
  readonly config: CascadeConfig;
  readonly latencyBudgetMs: number | null;
  readonly allowSandboxApp: boolean;
  readonly includeTier: boolean;
  readonly includePrune: boolean;
  readonly context: Readonly<Record<string, unknown>> | null;
  readonly conversation: readonly ConversationTurn[];
  readonly inputParts: readonly InputPart[];
}

export type CascadeBatchFormatter = (input: CascadeBatchFormatterInput) => DecisionBatch;

export interface CascadeConfigInit {
  readonly needsUiThreshold?: number;
  readonly tightBudgetMs?: number;
  readonly templateMinConfidence?: number;
  readonly pruneThreshold?: number;
  readonly maxComponents?: number;
  readonly maxQuestions?: number | null;
  readonly layoutFloor?: readonly string[] | null;
  readonly batchFormatter?: CascadeBatchFormatter | null;
}

export class CascadeConfig {
  readonly needsUiThreshold: number;
  readonly tightBudgetMs: number;
  readonly templateMinConfidence: number;
  readonly pruneThreshold: number;
  readonly maxComponents: number;
  readonly maxQuestions: number | null;
  readonly layoutFloor: readonly string[] | null;
  readonly batchFormatter: CascadeBatchFormatter | null;

  constructor(init: CascadeConfigInit = {}) {
    this.needsUiThreshold = validateUnitInterval(init.needsUiThreshold ?? 0.5, 'needsUiThreshold');
    this.templateMinConfidence = validateUnitInterval(
      init.templateMinConfidence ?? 0.7,
      'templateMinConfidence',
    );
    this.pruneThreshold = validateUnitInterval(init.pruneThreshold ?? 0.25, 'pruneThreshold');
    const tightBudgetMs = init.tightBudgetMs ?? 500.0;
    if (!Number.isFinite(tightBudgetMs) || tightBudgetMs < 0.0) {
      throw new A2uiValidationError(`tightBudgetMs must be non-negative, got ${tightBudgetMs}.`);
    }
    this.tightBudgetMs = tightBudgetMs;
    const maxComponents = init.maxComponents ?? 128;
    if (!Number.isInteger(maxComponents) || maxComponents < 1) {
      throw new A2uiValidationError(`maxComponents must be >= 1, got ${maxComponents}.`);
    }
    this.maxComponents = maxComponents;
    const maxQuestions = init.maxQuestions ?? null;
    if (maxQuestions !== null && (!Number.isInteger(maxQuestions) || maxQuestions < 1)) {
      throw new A2uiValidationError(`maxQuestions must be >= 1 when set, got ${maxQuestions}.`);
    }
    this.maxQuestions = maxQuestions;
    this.layoutFloor =
      init.layoutFloor !== undefined && init.layoutFloor !== null
        ? Object.freeze([...init.layoutFloor])
        : null;
    this.batchFormatter = init.batchFormatter ?? null;
    Object.freeze(this);
  }
}

export interface RouteDecision<T extends SurfaceTemplateSpec = SurfaceTemplateSpec> {
  readonly tier: CascadeTier;
  readonly catalogs: readonly CatalogApi[];
  readonly templateId: string | null;
  readonly template: T | null;
  readonly needsUiProbability: number;
  readonly tierConfidence: number;
  readonly templateConfidence: number;
  readonly reason: RouteReason;
  readonly answers: readonly DecisionAnswer[];
}

function defaultFormatBatch(input: CascadeBatchFormatterInput): DecisionBatch {
  const questions: DecisionQuestion[] = [
    new DecisionQuestion({
      id: 'gate:needs_ui',
      kind: QuestionKind.BOOLEAN,
      prompt: 'Would a structured UI surface meaningfully help answer this user request?',
    }),
  ];

  if (input.includeTier) {
    const tierOptions: string[] = [];
    if (input.templates.length > 0) tierOptions.push(CascadeTier.TEMPLATE);
    tierOptions.push(CascadeTier.PRUNED_CATALOG, CascadeTier.FULL_CATALOG);
    if (input.allowSandboxApp) tierOptions.push(CascadeTier.SANDBOX_APP);
    questions.push(
      new DecisionQuestion({
        id: 'route:tier',
        kind: QuestionKind.CHOICE,
        prompt: 'Which rendering tier is best suited for this request?',
        options: tierOptions,
        allowNone: false,
      }),
    );
  }

  if (input.templates.length > 0) {
    questions.push(
      new DecisionQuestion({
        id: 'route:template',
        kind: QuestionKind.CHOICE,
        prompt: 'Which registered surface template best matches this request?',
        options: input.templates.map(t => t.id),
        optionTexts: input.templates.map(t => t.description),
        allowNone: true,
      }),
    );
  }

  if (input.includePrune) {
    for (let cidIdx = 0; cidIdx < input.catalogs.length; cidIdx++) {
      const cat = input.catalogs[cidIdx];
      for (const compName of cat.components.keys()) {
        questions.push(
          new DecisionQuestion({
            id: `prune:${cidIdx}:${compName}`,
            kind: QuestionKind.BOOLEAN,
            prompt: `Is component '${compName}' needed to render the UI for this request?`,
          }),
        );
      }
    }
  }

  return new DecisionBatch({
    state: input.prompt,
    sharedContext: {
      ...(input.context ?? {}),
      latency_budget_ms: input.latencyBudgetMs,
    },
    questions,
    conversation: input.conversation,
    inputParts: input.inputParts,
  });
}

function deriveStructuralFloor(catalog: CatalogApi, graph: CatalogDecisionGraph): Set<string> {
  const floor = new Set<string>();
  const specs: ComponentNodeSpec[] = [];
  for (const name of catalog.components.keys()) {
    const spec = graph.getComponentByKey([catalog.id, name]);
    if (spec) specs.push(spec);
  }
  const addFirst = (pred: (s: ComponentNodeSpec) => boolean) => {
    const found = specs.find(pred);
    if (found) floor.add(found.name);
  };
  addFirst(s => s.slots.some(sl => sl.kind === SlotKind.CHILD_LIST));
  addFirst(s => s.slots.some(sl => sl.kind === SlotKind.CHILD));
  addFirst(s => !s.isContainer && s.slots.some(sl => sl.valueType === 'string'));
  addFirst(s => s.hasActionSlot);
  return floor;
}

function applyParentClosure(
  kept: Set<string>,
  catalog: CatalogApi,
  graph: CatalogDecisionGraph,
): void {
  const queue = [...kept];
  while (queue.length > 0) {
    const compName = queue.shift()!;
    const spec = graph.getComponentByKey([catalog.id, compName]);
    if (!spec) continue;
    for (const parent of spec.allowedParents) {
      if (parent !== 'Surface' && catalog.components.has(parent) && !kept.has(parent)) {
        kept.add(parent);
        queue.push(parent);
      }
    }
  }
}

function pruneCatalogs(
  catalogs: readonly CatalogApi[],
  graph: CatalogDecisionGraph,
  byId: ReadonlyMap<string, DecisionAnswer>,
  config: CascadeConfig,
): CatalogApi[] {
  const pruned: CatalogApi[] = [];
  for (let cidIdx = 0; cidIdx < catalogs.length; cidIdx++) {
    const catalog = catalogs[cidIdx];
    const kept = new Set<string>();
    for (const compName of catalog.components.keys()) {
      const ans = byId.get(`prune:${cidIdx}:${compName}`);
      if (ans && ans.yes >= config.pruneThreshold) {
        kept.add(compName);
      }
    }
    if (config.layoutFloor !== null) {
      for (const floorComp of config.layoutFloor) {
        if (catalog.components.has(floorComp)) kept.add(floorComp);
      }
    } else if (kept.size > 0) {
      for (const floorComp of deriveStructuralFloor(catalog, graph)) {
        kept.add(floorComp);
      }
    }
    applyParentClosure(kept, catalog, graph);
    if (kept.size > 0) {
      const transformer = new ComponentPruningTransformer([...kept]);
      pruned.push(transformer.transform(catalog));
    }
  }
  return pruned;
}

export interface RouteOptions {
  readonly latencyBudgetMs?: number | null;
  readonly allowSandboxApp?: boolean;
  readonly context?: Readonly<Record<string, unknown>> | null;
  readonly conversation?: readonly ConversationTurn[];
  readonly inputParts?: readonly InputPart[];
  readonly timeoutSeconds?: number | null;
}

export class DecisionCascadeRouter<T extends SurfaceTemplateSpec = SurfaceTemplateSpec> {
  private readonly _model: DecisionModel;
  private readonly _templates: readonly T[];
  private readonly _config: CascadeConfig;

  constructor(
    model: DecisionModel,
    options: {templates?: readonly T[]; config?: CascadeConfig} = {},
  ) {
    const templates = options.templates ?? [];
    validateTemplateIds(
      templates.map(t => t.id),
      'DecisionCascadeRouter',
    );
    this._model = model;
    this._templates = Object.freeze([...templates]);
    this._config = options.config ?? new CascadeConfig();
  }

  async route(
    prompt: string,
    catalogs: readonly CatalogApi[],
    options: RouteOptions = {},
  ): Promise<RouteDecision<T>> {
    const latencyBudgetMs = options.latencyBudgetMs ?? null;
    const isTightBudget = latencyBudgetMs !== null && latencyBudgetMs < this._config.tightBudgetMs;
    const allowSandboxApp = options.allowSandboxApp ?? false;
    const activeCatalogIds = new Set(catalogs.map(c => c.id));
    const eligibleTemplates = this._templates.filter(
      t => !t.catalogId || activeCatalogIds.has(t.catalogId),
    );

    if (isTightBudget && eligibleTemplates.length === 0) {
      return Object.freeze({
        tier: CascadeTier.TEXT_ONLY,
        catalogs: [],
        templateId: null,
        template: null,
        needsUiProbability: 0.0,
        tierConfidence: 1.0,
        templateConfidence: 0.0,
        reason: 'tight_budget_no_templates',
        answers: [],
      });
    }

    const totalComponents = catalogs.reduce((sum, c) => sum + c.components.size, 0);
    const baseQuestionCount = 1 + (isTightBudget ? 0 : 1) + (eligibleTemplates.length > 0 ? 1 : 0);
    const fitsMaxComponents = totalComponents <= this._config.maxComponents;
    const fitsMaxQuestions =
      this._config.maxQuestions === null ||
      baseQuestionCount + totalComponents <= this._config.maxQuestions;
    const includePrune = !isTightBudget && fitsMaxComponents && fitsMaxQuestions;
    const graph = catalogs.length > 0 ? new CatalogDecisionGraph(catalogs) : null;

    const formatter = this._config.batchFormatter ?? defaultFormatBatch;
    const batch = formatter({
      prompt,
      catalogs,
      graph,
      templates: eligibleTemplates,
      config: this._config,
      latencyBudgetMs,
      allowSandboxApp,
      includeTier: !isTightBudget,
      includePrune,
      context: options.context ?? null,
      conversation: options.conversation ?? [],
      inputParts: options.inputParts ?? [],
    });

    const answers = await invokeDecisionModel(this._model, batch, {
      timeoutSeconds: options.timeoutSeconds,
    });
    return this.resolveDecision(answers, {
      catalogs,
      graph,
      eligibleTemplates,
      isTightBudget,
      includePrune,
      fitsMaxComponents,
      fitsMaxQuestions,
    });
  }

  private resolveDecision(
    answers: readonly DecisionAnswer[],
    ctx: {
      catalogs: readonly CatalogApi[];
      graph: CatalogDecisionGraph | null;
      eligibleTemplates: readonly T[];
      isTightBudget: boolean;
      includePrune: boolean;
      fitsMaxComponents: boolean;
      fitsMaxQuestions: boolean;
    },
  ): RouteDecision<T> {
    const byId = new Map(answers.map(a => [a.questionId, a]));
    const needsUiProb = byId.get('gate:needs_ui')?.yes ?? 0.0;

    if (needsUiProb < this._config.needsUiThreshold) {
      return Object.freeze({
        tier: CascadeTier.TEXT_ONLY,
        catalogs: [],
        templateId: null,
        template: null,
        needsUiProbability: needsUiProb,
        tierConfidence: 1.0 - needsUiProb,
        templateConfidence: 0.0,
        reason: 'needs_ui_below_threshold',
        answers,
      });
    }

    const templateAns = byId.get('route:template');
    const [topTemplateId, topTemplateProb] = templateAns ? templateAns.top() : ['', 0.0];
    const matchedTemplate =
      topTemplateId &&
      topTemplateId !== 'none' &&
      topTemplateProb >= this._config.templateMinConfidence
        ? (ctx.eligibleTemplates.find(t => t.id === topTemplateId) ?? null)
        : null;

    if (ctx.isTightBudget) {
      if (matchedTemplate) {
        return Object.freeze({
          tier: CascadeTier.TEMPLATE,
          catalogs: [...ctx.catalogs],
          templateId: matchedTemplate.id,
          template: matchedTemplate,
          needsUiProbability: needsUiProb,
          tierConfidence: topTemplateProb,
          templateConfidence: topTemplateProb,
          reason: 'tight_budget_template',
          answers,
        });
      }
      return Object.freeze({
        tier: CascadeTier.TEXT_ONLY,
        catalogs: [],
        templateId: null,
        template: null,
        needsUiProbability: needsUiProb,
        tierConfidence: 1.0 - topTemplateProb,
        templateConfidence: topTemplateProb,
        reason: 'tight_budget_below_template_threshold',
        answers,
      });
    }

    const ranked = rankTiers(byId.get('route:tier'));
    // When the model ranks TEMPLATE first but no template clears the
    // threshold, fall back to its next-ranked tier instead of FULL_CATALOG.
    const [topTier, tierConf] =
      ranked.find(([tier]) => tier !== CascadeTier.TEMPLATE || matchedTemplate !== null) ??
      (['', 0.0] as const);
    const base = {
      catalogs: [...ctx.catalogs],
      templateId: null,
      template: null,
      needsUiProbability: needsUiProb,
      tierConfidence: tierConf,
      templateConfidence: 0.0,
      answers,
    };
    if (!(Number.isFinite(tierConf) && tierConf > 0.0)) {
      return Object.freeze({
        ...base,
        tier: CascadeTier.FULL_CATALOG,
        tierConfidence: 0.0,
        reason: 'tier_distribution_empty',
      });
    }
    if (topTier === CascadeTier.TEMPLATE && matchedTemplate) {
      return Object.freeze({
        ...base,
        tier: CascadeTier.TEMPLATE,
        templateId: matchedTemplate.id,
        template: matchedTemplate,
        templateConfidence: topTemplateProb,
        reason: 'selected_template',
      });
    }
    if (topTier === CascadeTier.SANDBOX_APP) {
      return Object.freeze({
        ...base,
        tier: CascadeTier.SANDBOX_APP,
        reason: 'selected_sandbox_app',
      });
    }
    if (topTier === CascadeTier.PRUNED_CATALOG) {
      return Object.freeze({...base, ...this.resolvePrunedTier(byId, ctx)});
    }
    return Object.freeze({
      ...base,
      tier: CascadeTier.FULL_CATALOG,
      reason: 'selected_full_catalog',
    });
  }

  /**
   * Prunes the catalogs for `PRUNED_CATALOG`, or falls back to `FULL_CATALOG`
   * with the reason pruning was not possible.
   */
  private resolvePrunedTier(
    byId: ReadonlyMap<string, DecisionAnswer>,
    ctx: {
      catalogs: readonly CatalogApi[];
      graph: CatalogDecisionGraph | null;
      includePrune: boolean;
      fitsMaxComponents: boolean;
      fitsMaxQuestions: boolean;
    },
  ): {tier: CascadeTier; catalogs: CatalogApi[]; reason: RouteReason} {
    const full = [...ctx.catalogs];
    if (!ctx.fitsMaxComponents) {
      return {
        tier: CascadeTier.FULL_CATALOG,
        catalogs: full,
        reason: 'catalog_exceeds_max_components',
      };
    }
    if (!ctx.fitsMaxQuestions || !ctx.includePrune || !ctx.graph) {
      return {
        tier: CascadeTier.FULL_CATALOG,
        catalogs: full,
        reason: 'batch_exceeds_max_questions',
      };
    }
    const pruned = pruneCatalogs(ctx.catalogs, ctx.graph, byId, this._config);
    if (pruned.length === 0) {
      return {tier: CascadeTier.FULL_CATALOG, catalogs: full, reason: 'pruned_catalog_empty'};
    }
    return {tier: CascadeTier.PRUNED_CATALOG, catalogs: pruned, reason: 'selected_pruned_catalog'};
  }
}

/**
 * Ranks the tier answer's options by descending finite probability, keeping
 * the option order for ties.
 */
function rankTiers(answer: DecisionAnswer | undefined): (readonly [string, number])[] {
  if (!answer) return [];
  const entries = Object.entries(answer.distribution.probabilities).map(
    ([tier, prob], idx) => [tier, prob, idx] as const,
  );
  entries.sort((a, b) => {
    const pa = Number.isFinite(a[1]) ? a[1] : -Infinity;
    const pb = Number.isFinite(b[1]) ? b[1] : -Infinity;
    return pb - pa || a[2] - b[2];
  });
  return entries.map(([tier, prob]) => [tier, prob] as const);
}
