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
  isPlainObject,
  renderSingleSurfaceExpress,
  requireV10Catalogs,
  validateUnitInterval,
} from '../internal.js';
import {
  ActionSpec,
  coerceDecisionPayload,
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
  inspectPointers,
  type PointerSummary,
  type PointerTypeClassifier,
  redactPayload,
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
  readonly isSecret?: (ptr: PointerSummary) => boolean;
  readonly classifier?: PointerTypeClassifier;
  readonly timeoutSeconds?: number | null;
}

export class BinderConfig {
  readonly minTargetConfidence: number;
  readonly minSlotConfidence: number;
  readonly exclude: readonly string[];
  readonly mutablePaths: readonly string[];
  readonly isSecret?: (ptr: PointerSummary) => boolean;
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

export function formatBindingState(state: BindingState): string {
  const ptrLines = state.pointers.map(p => `- ${p.path} (${p.valueType}, ${p.semanticType})`);
  const base = `Intent: ${state.intent}\nTool: ${state.toolName}\nPointers:\n${ptrLines.join('\n')}`;
  if (state.actions && state.actions.length > 0) {
    const actionLines = state.actions.map(a => `- ${a.id}: ${a.label}`);
    return `${base}\nActions:\n${actionLines.join('\n')}`;
  }
  return base;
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
  return `slot:${node.catalogId}:${node.name}:${slotName}`;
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

function buildSlotQuestions(
  node: ComponentNodeSpec,
  pointers: readonly PointerSummary[],
  actions: readonly ActionSpec[],
): DecisionQuestion[] {
  const questions: DecisionQuestion[] = [];
  for (const slot of node.slots) {
    const qid = slotQuestionId(node, slot.name);
    if (slot.kind === SlotKind.DATA_VALUE) {
      const compatible = pointers.filter(p => isCompatiblePointer(slot, p));
      if (compatible.length === 0) continue;
      questions.push(
        new DecisionQuestion({
          id: qid,
          kind: QuestionKind.CHOICE,
          prompt: `Which payload pointer binds to '${node.name}.${slot.name}'?`,
          options: compatible.map(p => p.path),
          optionTexts: compatible.map(p => `${p.label} (${p.semanticType})`),
          allowNone: !slot.required,
        }),
      );
    } else if (slot.kind === SlotKind.STATIC_ENUM && slot.enumValues.length > 0) {
      questions.push(
        new DecisionQuestion({
          id: qid,
          kind: QuestionKind.CHOICE,
          prompt: `Which enum value fits '${node.name}.${slot.name}'?`,
          options: slot.enumValues.map(String),
          allowNone: !slot.required,
        }),
      );
    } else if (slot.kind === SlotKind.ACTION && actions.length > 0) {
      questions.push(
        new DecisionQuestion({
          id: qid,
          kind: QuestionKind.CHOICE,
          prompt: `Which action binds to '${node.name}.${slot.name}'?`,
          options: actions.map(a => a.id),
          optionTexts: actions.map(a => `${a.id}: ${a.label}`),
          allowNone: !slot.required,
        }),
      );
    }
  }
  return questions;
}

function resolveComponentProps(
  node: ComponentNodeSpec,
  byId: ReadonlyMap<string, DecisionAnswer>,
  minSlotConfidence: number,
  actionById: ReadonlyMap<string, ActionSpec>,
): Record<string, unknown> | null {
  const props: Record<string, unknown> = {};
  for (const slot of node.slots) {
    const ans = byId.get(slotQuestionId(node, slot.name));
    if (!ans) {
      if (slot.required) return null;
      continue;
    }
    const chosen = ans.pick({
      minProbability: minSlotConfidence,
      abstainLabel: slot.required ? null : 'none',
    });
    if (chosen === null) {
      if (slot.required) return null;
      continue;
    }
    if (slot.kind === SlotKind.DATA_VALUE) {
      props[slot.name] = {'@path': chosen};
    } else if (slot.kind === SlotKind.STATIC_ENUM) {
      const match = slot.enumValues.find(v => String(v) === chosen);
      props[slot.name] = match !== undefined ? match : chosen;
    } else if (slot.kind === SlotKind.ACTION) {
      const action = actionById.get(chosen);
      if (!action) {
        if (slot.required) return null;
        continue;
      }
      props[slot.name] = buildActionWireValue(action);
    }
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
    this._templates = Object.freeze([...templates]);

    const targets: ComponentNodeSpec[] = [];
    for (const targetKey of options.componentTargets ?? []) {
      let node = this._graph.getComponent(targetKey);
      if (!node && typeof targetKey === 'string') {
        const defining = this._catalogs
          .filter(cat => cat.components.has(targetKey))
          .map(cat => cat.id);
        if (defining.length === 1) {
          node = this._graph.getComponentByKey([defining[0], targetKey]);
        } else if (defining.length > 1) {
          throw new A2uiCatalogError(
            `Component target '${targetKey}' is ambiguous: catalogs ${JSON.stringify(defining)} each define it. Use a [catalogId, name] key.`,
          );
        }
      }
      if (!node) {
        const label = Array.isArray(targetKey) ? `${targetKey[0]}:${targetKey[1]}` : targetKey;
        throw new A2uiValidationError(
          `Component target '${label}' not found in transportCatalogs.`,
        );
      }
      targets.push(node);
    }
    this._componentTargets = Object.freeze(targets);
  }

  async bindToolOutput(
    intent: string,
    toolName: string,
    toolOutput: unknown,
    options: BindToolOutputOptions = {},
  ): Promise<BindResult> {
    const coerced = coerceDecisionPayload(toolOutput);
    const rootObj: Record<string, unknown> = Array.isArray(coerced) ? {items: coerced} : coerced;
    const redactedData = redactPayload(rootObj, {
      exclude: this._config.exclude,
      mutablePaths: this._config.mutablePaths,
      isSecret: this._config.isSecret,
      classifier: this._config.classifier,
    });
    const pointers = this._pointerInspector
      ? this._pointerInspector(redactedData)
      : inspectPointers(redactedData, {
          exclude: this._config.exclude,
          mutablePaths: this._config.mutablePaths,
          isSecret: this._config.isSecret,
          classifier: this._config.classifier,
        });
    const pointerPaths = new Set(pointers.map(p => p.path));

    const eligibleTemplates = this._templates.filter(t =>
      (t.requiredPaths ?? []).every(req => pointerPaths.has(req)),
    );
    const targetOptions: string[] = [];
    const targetDescriptions: string[] = [];
    const templateById = new Map<string, SurfaceTemplate>();
    const componentById = new Map<string, ComponentNodeSpec>();

    for (const tmpl of eligibleTemplates) {
      const cid = `template:${tmpl.id}`;
      targetOptions.push(cid);
      targetDescriptions.push(tmpl.description);
      templateById.set(cid, tmpl);
    }
    for (const node of this._componentTargets) {
      const cid = `${node.catalogId}:${node.name}`;
      targetOptions.push(cid);
      targetDescriptions.push(node.description || node.name);
      componentById.set(cid, node);
    }

    if (targetOptions.length === 0) {
      return abstainedResult('No eligible templates or component targets match the payload.');
    }

    const normalizedActions = normalizeActions(options.actions ?? []);
    const actionById = new Map(normalizedActions.map(a => [a.id, a]));

    const questions: DecisionQuestion[] = [
      new DecisionQuestion({
        id: 'select:target',
        kind: QuestionKind.CHOICE,
        prompt: 'Which target template or component best renders this tool output?',
        options: targetOptions,
        optionTexts: targetDescriptions,
        allowNone: true,
      }),
    ];
    for (const node of this._componentTargets) {
      questions.push(...buildSlotQuestions(node, pointers, normalizedActions));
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
    const tmpl = templateById.get(chosenTarget);
    if (tmpl) {
      const messages = tmpl.render(surfaceId, redactedData);
      state.commit(messages);
      return Object.freeze({
        messages,
        targetId: chosenTarget,
        surfaceId,
        abstained: false,
        reason: 'bound_template',
        targetConfidence: targetConf,
        decisionCalls: 1,
      });
    }

    const node = componentById.get(chosenTarget);
    if (!node) {
      return abstainedResult(`Selected unknown target '${chosenTarget}'.`, 1, targetConf);
    }
    const props = resolveComponentProps(node, byId, this._config.minSlotConfidence, actionById);
    if (props === null) {
      return abstainedResult(
        `Could not bind all required slots for '${node.name}'.`,
        1,
        targetConf,
      );
    }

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
      dataModel: redactedData,
    };
    if (defaultCatalogId !== null) {
      createSurface.catalogId = defaultCatalogId;
    }
    const messages = [{version: '1.0', createSurface}] as unknown as AgentToRendererMessage[];
    state.commit(messages);
    return Object.freeze({
      messages,
      targetId: chosenTarget,
      surfaceId,
      abstained: false,
      reason: 'bound_component',
      targetConfidence: targetConf,
      decisionCalls: 1,
    });
  }
}

export {isPlainObject};
