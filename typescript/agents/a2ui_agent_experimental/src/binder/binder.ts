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
 * Tool output pointer binder over `SurfaceTemplate`, `ExpressSurfaceTemplate`, and component targets.
 */

import {
  A2uiCatalogError,
  A2uiValidationError,
  type AgentToRendererMessage,
  type CatalogApi,
  ExpressCompiler,
  RendererState,
} from '@a2ui/agent';
import {resolveDefaultCatalogId} from '@a2ui/agent/experimental';

import {CatalogDecisionGraph} from '../catalog-graph.js';
import {
  compileSingleSurfaceExpress,
  escapeControlChars,
  quotePromptValue,
  renderSingleSurfaceExpress,
  requireV10Catalogs,
  resolveJsonPointer,
  validateTemplateIds,
  validateUnitInterval,
  withSurfaceReplacement,
} from '../internal.js';
import {
  ActionSpec,
  type ComponentKey,
  type ComponentNodeSpec,
  type ComponentSlot,
  type DecisionAnswer,
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  ExpressSurfaceSpec,
  QuestionKind,
  SlotKind,
} from '../models.js';
import {
  coerceAndRedactPayload,
  inspectPointers,
  type PointerSummary,
  type PointerTypeClassifier,
  type SecretPredicate,
} from '../payload-inspector.js';
import {invokeDecisionModel} from '../runtime.js';

export interface SurfaceTemplate {
  readonly id: string;
  readonly description: string;
  readonly catalogId?: string | null;
  readonly requiredPaths?: readonly string[];
  render(surfaceId: string, dataModel: Readonly<Record<string, unknown>>): AgentToRendererMessage[];
}

/**
 * `SurfaceTemplate` backed by an `ExpressSurfaceSpec` compiled via `ExpressCompiler`.
 */
export class ExpressSurfaceTemplate implements SurfaceTemplate {
  readonly spec: ExpressSurfaceSpec;
  private readonly _compiler: ExpressCompiler;

  constructor(spec: ExpressSurfaceSpec, options: {catalogs: readonly CatalogApi[]}) {
    requireV10Catalogs(options.catalogs, 'ExpressSurfaceTemplate');
    this.spec = spec;
    this._compiler = new ExpressCompiler([...options.catalogs]);
    // Validate DSL eagerly on construction.
    compileSingleSurfaceExpress(this._compiler, spec.dsl, {
      surfaceId: '__validation__',
      templateId: spec.id,
    });
  }

  get id(): string {
    return this.spec.id;
  }

  get description(): string {
    return this.spec.description;
  }

  get catalogId(): string | null {
    return this.spec.catalogId;
  }

  get requiredPaths(): readonly string[] {
    return this.spec.requiredPaths;
  }

  render(
    surfaceId: string,
    dataModel: Readonly<Record<string, unknown>>,
  ): AgentToRendererMessage[] {
    return renderSingleSurfaceExpress(this._compiler, this.spec.dsl, {
      surfaceId,
      dataModel,
      templateId: this.spec.id,
    });
  }
}

export interface BinderConfigInit {
  readonly minTargetConfidence?: number;
  readonly minSlotConfidence?: number;
  readonly exclude?: readonly string[];
  readonly mutablePaths?: readonly string[];
  readonly isSecret?: SecretPredicate;
  readonly classifier?: PointerTypeClassifier;
  readonly timeoutSeconds?: number | null;
}

export class BinderConfig {
  readonly minTargetConfidence: number;
  readonly minSlotConfidence: number;
  readonly exclude: readonly string[];
  readonly mutablePaths: readonly string[];
  readonly isSecret?: SecretPredicate;
  readonly classifier?: PointerTypeClassifier;
  readonly timeoutSeconds: number | null;

  constructor(init: BinderConfigInit = {}) {
    this.minTargetConfidence = validateUnitInterval(
      init.minTargetConfidence ?? 0.5,
      'minTargetConfidence',
    );
    this.minSlotConfidence = validateUnitInterval(
      init.minSlotConfidence ?? 0.5,
      'minSlotConfidence',
    );
    this.exclude = Object.freeze([...(init.exclude ?? [])]);
    this.mutablePaths = Object.freeze([...(init.mutablePaths ?? [])]);
    this.isSecret = init.isSecret;
    this.classifier = init.classifier;
    this.timeoutSeconds = init.timeoutSeconds ?? null;
    Object.freeze(this);
  }
}

export interface BindingState {
  readonly intent: string;
  readonly toolName: string;
  readonly pointers: readonly PointerSummary[];
  readonly redactedData: Readonly<Record<string, unknown>>;
  readonly actions?: readonly ActionSpec[];
}

export type PointerInspector = (
  data: Readonly<Record<string, unknown>>,
) => readonly PointerSummary[];

export type StateFormatter = (state: BindingState) => string;

/**
 * Formats the default `DecisionBatch.state` text, quoting every caller- or
 * payload-supplied value so it cannot inject prompt lines.
 */
export function formatBindingState(state: BindingState): string {
  const lines = [
    `Intent: ${quotePromptValue(state.intent)}`,
    `Tool: ${quotePromptValue(state.toolName)}`,
    'Pointers:',
    ...state.pointers.map(
      p =>
        `- ${quotePromptValue(p.path)} (${p.valueType}, ${escapeControlChars(String(p.semanticType))})`,
    ),
  ];
  if (state.actions && state.actions.length > 0) {
    lines.push('Actions:');
    for (const a of state.actions) {
      lines.push(`- ${quotePromptValue(a.id)}: ${quotePromptValue(a.label)}`);
    }
  }
  return lines.join('\n');
}

export interface BindResult {
  readonly messages: readonly AgentToRendererMessage[];
  readonly targetId: string | null;
  readonly surfaceId: string | null;
  readonly abstained: boolean;
  readonly reason: string;
  readonly targetConfidence: number;
  readonly decisionCalls: number;
}

function abstainedResult(reason: string, decisionCalls = 0, targetConfidence = 0.0): BindResult {
  return Object.freeze({
    messages: [],
    targetId: null,
    surfaceId: null,
    abstained: true,
    reason,
    targetConfidence,
    decisionCalls,
  });
}

function isCompatiblePointer(slot: ComponentSlot, ptr: PointerSummary): boolean {
  if (!slot.valueType || slot.valueType === 'any') return true;
  if (slot.valueType === 'string') return ptr.valueType === 'string';
  if (slot.valueType === 'number') return ptr.valueType === 'number';
  if (slot.valueType === 'boolean') return ptr.valueType === 'boolean';
  if (slot.valueType === 'array') return ptr.valueType === 'array';
  if (slot.valueType === 'object') return ptr.valueType === 'object';
  return true;
}

function slotQuestionId(node: ComponentNodeSpec, slotName: string): string {
  return `bind:${node.catalogId}:${node.name}:${slotName}`;
}

function normalizeActions(actions: readonly (ActionSpec | string)[]): ActionSpec[] {
  const normalized: ActionSpec[] = [];
  const seen = new Set<string>();
  for (const item of actions) {
    const spec = item instanceof ActionSpec ? item : new ActionSpec({id: item, label: item});
    if (!seen.has(spec.id)) {
      seen.add(spec.id);
      normalized.push(spec);
    }
  }
  return normalized;
}

function buildActionWireValue(action: ActionSpec): Record<string, unknown> {
  const event: Record<string, unknown> = {name: action.id};
  const ctxEntries = Object.entries(action.context);
  if (ctxEntries.length > 0) {
    const context: Record<string, unknown> = {};
    for (const [k, v] of ctxEntries) {
      context[k] = {'@path': v};
    }
    event.context = context;
  }
  return {event};
}

// The option that leaves an optional slot unset when one of its real options
// is "none", so the question's implicit "none" cannot be used.
const OMIT_OPTION = '(unset)';
const OMIT_OPTION_TEXT = 'leave this property unset';
const BOOLEAN_TRUE_THRESHOLD = 0.5;
const UNSET: unique symbol = Symbol('unset');

interface SlotQuestion {
  readonly slot: ComponentSlot;
  readonly question: DecisionQuestion;
  /** The option, other than the implicit "none", that leaves the slot unset. */
  readonly omitOption: string | null;
}

interface TargetPlan {
  readonly node: ComponentNodeSpec;
  readonly slotQuestions: readonly SlotQuestion[];
}

interface SlotDecodeContext {
  readonly minSlotConfidence: number;
  readonly actionById: ReadonlyMap<string, ActionSpec>;
  readonly data: Readonly<Record<string, unknown>>;
}

/**
 * Builds a `CHOICE` slot question. When an option is literally "none", the
 * implicit "none" is turned off and an optional slot gets a separate option
 * that leaves it unset.
 */
function choiceSlotQuestion(
  slot: ComponentSlot,
  init: {id: string; prompt: string; options: readonly string[]; optionTexts?: readonly string[]},
): SlotQuestion {
  const optionTexts = init.optionTexts ?? [];
  const base = {id: init.id, kind: QuestionKind.CHOICE, prompt: init.prompt};
  if (!init.options.includes('none') || slot.required) {
    const question = new DecisionQuestion({
      ...base,
      options: init.options,
      optionTexts,
      allowNone: !slot.required && !init.options.includes('none'),
    });
    return {slot, question, omitOption: null};
  }
  let omit = OMIT_OPTION;
  while (init.options.includes(omit)) omit += '_';
  const texts = optionTexts.length > 0 ? optionTexts : init.options;
  const question = new DecisionQuestion({
    ...base,
    options: [...init.options, omit],
    optionTexts: [...texts, OMIT_OPTION_TEXT],
    allowNone: false,
  });
  return {slot, question, omitOption: omit};
}

function readLiteral(
  slot: ComponentSlot,
  pointer: string,
  data: Readonly<Record<string, unknown>>,
): unknown {
  const {found, value} = resolveJsonPointer(data, pointer);
  if (!found) return UNSET;
  if (slot.enumValues.length > 0 && !slot.enumValues.includes(value)) return UNSET;
  if (slot.valueType === 'string') return typeof value === 'string' ? value : UNSET;
  if (slot.valueType === 'number') {
    const ok =
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (!slot.isInteger || Number.isInteger(value));
    return ok ? value : UNSET;
  }
  return UNSET;
}

function literalSlotQuestion(
  id: string,
  label: string,
  slot: ComponentSlot,
  pointers: readonly PointerSummary[],
  data: Readonly<Record<string, unknown>>,
): SlotQuestion | null {
  if (slot.valueType === 'boolean') {
    const question = new DecisionQuestion({
      id,
      kind: QuestionKind.BOOLEAN,
      prompt: `Should boolean property '${label}' be true?`,
    });
    return {slot, question, omitOption: null};
  }
  const candidates = pointers.filter(p => readLiteral(slot, p.path, data) !== UNSET);
  if (candidates.length === 0) return null;
  return choiceSlotQuestion(slot, {
    id,
    prompt: `Which payload pointer supplies the literal value of '${label}'?`,
    options: candidates.map(p => p.path),
    optionTexts: candidates.map(p => `${p.label} (${p.semanticType})`),
  });
}

/**
 * Builds the question that binds `slot`, or returns null when the slot has
 * no candidate value (or is a kind the binder does not bind).
 */
function buildSlotQuestion(
  node: ComponentNodeSpec,
  slot: ComponentSlot,
  pointers: readonly PointerSummary[],
  actions: readonly ActionSpec[],
  data: Readonly<Record<string, unknown>>,
): SlotQuestion | null {
  const id = slotQuestionId(node, slot.name);
  const label = `${node.name}.${slot.name}`;
  switch (slot.kind) {
    case SlotKind.DATA_VALUE: {
      const compatible = pointers.filter(p => isCompatiblePointer(slot, p));
      if (compatible.length === 0) return null;
      return choiceSlotQuestion(slot, {
        id,
        prompt: `Which payload pointer binds to '${label}'?`,
        options: compatible.map(p => p.path),
        optionTexts: compatible.map(p => `${p.label} (${p.semanticType})`),
      });
    }
    case SlotKind.LITERAL_PRIMITIVE:
      return literalSlotQuestion(id, label, slot, pointers, data);
    case SlotKind.STATIC_ENUM:
      if (slot.enumValues.length === 0) return null;
      return choiceSlotQuestion(slot, {
        id,
        prompt: `Which enum value fits '${label}'?`,
        options: [...new Set(slot.enumValues.map(String))],
      });
    case SlotKind.ACTION:
      if (actions.length === 0) return null;
      return choiceSlotQuestion(slot, {
        id,
        prompt: `Which action binds to '${label}'?`,
        options: actions.map(a => a.id),
        optionTexts: actions.map(a => `${a.id}: ${a.label}`),
      });
    default:
      return null;
  }
}

/**
 * Plans the slot questions of a component target, or returns null when a
 * required slot has no candidate, so the target cannot be bound.
 */
function planTarget(
  node: ComponentNodeSpec,
  pointers: readonly PointerSummary[],
  actions: readonly ActionSpec[],
  data: Readonly<Record<string, unknown>>,
): TargetPlan | null {
  const slotQuestions: SlotQuestion[] = [];
  for (const slot of node.slots) {
    const sq = buildSlotQuestion(node, slot, pointers, actions, data);
    if (sq !== null) {
      slotQuestions.push(sq);
    } else if (slot.required) {
      return null;
    }
  }
  return {node, slotQuestions};
}

function decodeChoice(slot: ComponentSlot, chosen: string, ctx: SlotDecodeContext): unknown {
  switch (slot.kind) {
    case SlotKind.DATA_VALUE:
      return {'@path': chosen};
    case SlotKind.LITERAL_PRIMITIVE:
      return readLiteral(slot, chosen, ctx.data);
    case SlotKind.STATIC_ENUM:
      return slot.enumValues.find(v => String(v) === chosen) ?? chosen;
    case SlotKind.ACTION: {
      const action = ctx.actionById.get(chosen);
      return action ? buildActionWireValue(action) : UNSET;
    }
    default:
      return UNSET;
  }
}

function decodeSlot(sq: SlotQuestion, answer: DecisionAnswer, ctx: SlotDecodeContext): unknown {
  if (sq.question.kind === QuestionKind.BOOLEAN) {
    return answer.yes >= BOOLEAN_TRUE_THRESHOLD;
  }
  const chosen = answer.pick({
    minProbability: ctx.minSlotConfidence,
    abstainLabel: sq.question.allowNone ? 'none' : null,
  });
  if (chosen === null || chosen === sq.omitOption) return UNSET;
  return decodeChoice(sq.slot, chosen, ctx);
}

function resolveComponentProps(
  plan: TargetPlan,
  byId: ReadonlyMap<string, DecisionAnswer>,
  ctx: SlotDecodeContext,
): Record<string, unknown> | null {
  const props: Record<string, unknown> = {};
  for (const sq of plan.slotQuestions) {
    const answer = byId.get(sq.question.id);
    const value = answer ? decodeSlot(sq, answer, ctx) : UNSET;
    if (value === UNSET) {
      if (sq.slot.required) return null;
      continue;
    }
    props[sq.slot.name] = value;
  }
  return props;
}

export interface ToolPointerBinderOptions {
  readonly transportCatalogs: readonly CatalogApi[];
  readonly surfaceTemplates?: readonly SurfaceTemplate[];
  readonly componentTargets?: readonly (ComponentKey | string)[];
  readonly config?: BinderConfig;
  readonly pointerInspector?: PointerInspector;
  readonly stateFormatter?: StateFormatter;
}

export interface BindToolOutputOptions {
  readonly surfaceId?: string;
  readonly rendererState?: RendererState;
  readonly actions?: readonly (ActionSpec | string)[];
}

interface TargetChoices {
  readonly options: string[];
  readonly descriptions: string[];
  readonly templates: Map<string, SurfaceTemplate>;
  readonly components: Map<string, TargetPlan>;
}

/**
 * Binds redacted tool output JSON Pointers onto registered templates or catalog components.
 */
export class ToolPointerBinder {
  private readonly _model: DecisionModel;
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _graph: CatalogDecisionGraph;
  private readonly _templates: readonly SurfaceTemplate[];
  private readonly _componentTargets: readonly ComponentNodeSpec[];
  private readonly _config: BinderConfig;
  private readonly _pointerInspector?: PointerInspector;
  private readonly _stateFormatter: StateFormatter;

  constructor(decisionModel: DecisionModel, options: ToolPointerBinderOptions) {
    requireV10Catalogs(options.transportCatalogs, 'ToolPointerBinder');
    this._model = decisionModel;
    this._catalogs = Object.freeze([...options.transportCatalogs]);
    this._graph = new CatalogDecisionGraph(this._catalogs);
    this._config = options.config ?? new BinderConfig();
    this._pointerInspector = options.pointerInspector;
    this._stateFormatter = options.stateFormatter ?? formatBindingState;

    const templates = options.surfaceTemplates ?? [];
    for (const tmpl of templates) {
      if (!tmpl || typeof tmpl.render !== 'function' || typeof tmpl.id !== 'string') {
        throw new A2uiValidationError(
          'Unsupported surface template target; expected a SurfaceTemplate with render().',
        );
      }
    }
    validateTemplateIds(
      templates.map(t => t.id),
      'ToolPointerBinder',
    );
    this._templates = Object.freeze([...templates]);
    const componentTargets = (options.componentTargets ?? []).map(targetKey =>
      this.resolveTarget(targetKey),
    );
    const seenTargets = new Set<string>();
    for (const node of componentTargets) {
      const key = `${node.catalogId}:${node.name}`;
      if (seenTargets.has(key)) {
        throw new A2uiValidationError(`ToolPointerBinder: duplicate component target '${key}'.`);
      }
      seenTargets.add(key);
    }
    this._componentTargets = Object.freeze(componentTargets);
  }

  private resolveTarget(targetKey: ComponentKey | string): ComponentNodeSpec {
    let node = this._graph.getComponent(targetKey);
    if (!node && typeof targetKey === 'string') {
      const defining = this._catalogs
        .filter(cat => cat.components.has(targetKey))
        .map(cat => cat.id);
      if (defining.length > 1) {
        throw new A2uiCatalogError(
          `Component target '${targetKey}' is ambiguous: catalogs ${JSON.stringify(defining)} each define it. Use a [catalogId, name] key.`,
        );
      }
      if (defining.length === 1) {
        node = this._graph.getComponentByKey([defining[0], targetKey]);
      }
    }
    if (!node) {
      const label = Array.isArray(targetKey) ? `${targetKey[0]}:${targetKey[1]}` : targetKey;
      throw new A2uiValidationError(`Component target '${label}' not found in transportCatalogs.`);
    }
    return node;
  }

  /**
   * Coerces and redacts `toolOutput`, or returns the reason to abstain.
   */
  private preparePayload(toolOutput: unknown): Record<string, unknown> | string {
    const prepared = coerceAndRedactPayload(toolOutput, {
      exclude: this._config.exclude,
      mutablePaths: this._config.mutablePaths,
      isSecret: this._config.isSecret,
      classifier: this._config.classifier,
    });
    return prepared.ok ? prepared.data : prepared.reason;
  }

  private collectTargets(
    pointers: readonly PointerSummary[],
    redactedData: Readonly<Record<string, unknown>>,
    actions: readonly ActionSpec[],
  ): TargetChoices {
    const choices: TargetChoices = {
      options: [],
      descriptions: [],
      templates: new Map(),
      components: new Map(),
    };
    const pointerPaths = new Set(pointers.map(p => p.path));
    for (const tmpl of this._templates) {
      if (!(tmpl.requiredPaths ?? []).every(req => pointerPaths.has(req))) continue;
      const cid = `template:${tmpl.id}`;
      choices.options.push(cid);
      choices.descriptions.push(tmpl.description);
      choices.templates.set(cid, tmpl);
    }
    for (const node of this._componentTargets) {
      const plan = planTarget(node, pointers, actions, redactedData);
      if (plan === null) continue;
      const cid = `${node.catalogId}:${node.name}`;
      choices.options.push(cid);
      choices.descriptions.push(node.description || node.name);
      choices.components.set(cid, plan);
    }
    return choices;
  }

  async bindToolOutput(
    intent: string,
    toolName: string,
    toolOutput: unknown,
    options: BindToolOutputOptions = {},
  ): Promise<BindResult> {
    const redactedData = this.preparePayload(toolOutput);
    if (typeof redactedData === 'string') {
      return abstainedResult(redactedData);
    }
    const pointers = this._pointerInspector
      ? this._pointerInspector(redactedData)
      : inspectPointers(redactedData, {
          exclude: this._config.exclude,
          mutablePaths: this._config.mutablePaths,
          isSecret: this._config.isSecret,
          classifier: this._config.classifier,
        });
    const normalizedActions = normalizeActions(options.actions ?? []);
    const targets = this.collectTargets(pointers, redactedData, normalizedActions);
    if (targets.options.length === 0) {
      return abstainedResult('No eligible templates or component targets match the payload.');
    }

    const questions: DecisionQuestion[] = [
      new DecisionQuestion({
        id: 'select:target',
        kind: QuestionKind.CHOICE,
        prompt: 'Which target template or component best renders this tool output?',
        options: targets.options,
        optionTexts: targets.descriptions,
        allowNone: true,
      }),
    ];
    for (const plan of targets.components.values()) {
      questions.push(...plan.slotQuestions.map(sq => sq.question));
    }

    const stateText = this._stateFormatter({
      intent,
      toolName,
      pointers,
      redactedData,
      actions: normalizedActions,
    });
    const batch = new DecisionBatch({state: stateText, questions});
    const answers = await invokeDecisionModel(this._model, batch, {
      timeoutSeconds: this._config.timeoutSeconds,
    });
    const byId = new Map(answers.map(a => [a.questionId, a]));

    const targetAns = byId.get('select:target');
    const chosenTarget =
      targetAns?.pick({minProbability: this._config.minTargetConfidence}) ?? null;
    const targetConf = targetAns ? targetAns.top()[1] : 0.0;
    if (chosenTarget === null) {
      return abstainedResult(
        'Target selector abstained or below confidence threshold.',
        1,
        targetConf,
      );
    }

    const surfaceId = options.surfaceId ?? `surface_${toolName}`;
    const state = options.rendererState ?? new RendererState([...this._catalogs]);
    const tmpl = targets.templates.get(chosenTarget);
    if (tmpl) {
      const messages = commitMessages(state, surfaceId, tmpl.render(surfaceId, redactedData));
      return boundResult(messages, chosenTarget, surfaceId, 'bound_template', targetConf);
    }

    const plan = targets.components.get(chosenTarget);
    if (!plan) {
      return abstainedResult(`Selected unknown target '${chosenTarget}'.`, 1, targetConf);
    }
    const props = resolveComponentProps(plan, byId, {
      minSlotConfidence: this._config.minSlotConfidence,
      actionById: new Map(normalizedActions.map(a => [a.id, a])),
      data: redactedData,
    });
    if (props === null) {
      return abstainedResult(
        `Could not bind all required slots for '${plan.node.name}'.`,
        1,
        targetConf,
      );
    }
    const messages = commitMessages(
      state,
      surfaceId,
      this.componentMessages(plan.node, props, surfaceId, redactedData),
    );
    return boundResult(messages, chosenTarget, surfaceId, 'bound_component', targetConf);
  }

  private componentMessages(
    node: ComponentNodeSpec,
    props: Readonly<Record<string, unknown>>,
    surfaceId: string,
    dataModel: Readonly<Record<string, unknown>>,
  ): AgentToRendererMessage[] {
    const defaultCatalogId = resolveDefaultCatalogId(this._catalogs);
    const rootComp: Record<string, unknown> = {
      id: 'root',
      component: node.name,
      ...props,
    };
    if (defaultCatalogId === null) {
      rootComp['@catalogId'] = node.catalogId;
    }
    const createSurface: Record<string, unknown> = {
      surfaceId,
      components: [rootComp],
      dataModel,
    };
    if (defaultCatalogId !== null) {
      createSurface.catalogId = defaultCatalogId;
    }
    return [{version: '1.0', createSurface}] as unknown as AgentToRendererMessage[];
  }
}

function commitMessages(
  state: RendererState,
  surfaceId: string,
  messages: readonly AgentToRendererMessage[],
): AgentToRendererMessage[] {
  const out = withSurfaceReplacement(state, surfaceId, messages);
  state.commit(out);
  return out;
}

function boundResult(
  messages: readonly AgentToRendererMessage[],
  targetId: string,
  surfaceId: string,
  reason: string,
  targetConfidence: number,
): BindResult {
  return Object.freeze({
    messages,
    targetId,
    surfaceId,
    abstained: false,
    reason,
    targetConfidence,
    decisionCalls: 1,
  });
}
