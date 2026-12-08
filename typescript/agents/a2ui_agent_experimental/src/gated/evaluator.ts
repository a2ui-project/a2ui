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
 * Decision-model gated template evaluator and component tree pruner.
 */

import {
  A2uiCatalogError,
  A2uiValidationError,
  type AgentToRendererMessage,
  type CatalogApi,
  RendererState,
} from '@a2ui/agent';

import {CatalogDecisionGraph} from '../catalog-graph.js';
import {
  isPlainObject,
  mergeOverDefaults,
  requireV10Catalogs,
  validateUnitInterval,
} from '../internal.js';
import {
  coerceDecisionPayload,
  type ComponentNodeSpec,
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  QuestionKind,
  SlotKind,
} from '../models.js';
import {redactPayload} from '../payload-inspector.js';
import {invokeDecisionModel} from '../runtime.js';

export const GATE_EXTENSION_KEY = 'a2ui_gate';
export const VARIANT_EXTENSION_KEY = 'a2ui_variant';
export const DEFAULT_MAX_PAIRS = 32;
export const DEFAULT_MIN_CONFIDENCE = 0.0;

const ROOT_ID = 'root';
const REQUIRED_SINGLE_CHILD_KEYS = ['child', 'trigger', 'content'] as const;

export interface GateSpec {
  readonly componentId: string;
  readonly condition: string;
  readonly threshold: number;
}

export interface VariantOption {
  readonly componentId: string;
  readonly name: string;
  readonly description: string;
}

export interface VariantGroupSpec {
  readonly group: string;
  readonly prompt: string;
  readonly options: readonly VariantOption[];
  readonly allowNone: boolean;
  readonly minConfidence: number;
}

export interface GatedTemplateSpecInit {
  readonly id: string;
  readonly description: string;
  readonly components: readonly Readonly<Record<string, unknown>>[];
  readonly catalogId?: string | null;
  readonly requiredPaths?: readonly string[];
  readonly defaultData?: Readonly<Record<string, unknown>>;
  readonly sendDataModel?: boolean;
}

export class GatedTemplateSpec {
  readonly id: string;
  readonly description: string;
  readonly components: readonly Readonly<Record<string, unknown>>[];
  readonly catalogId: string | null;
  readonly requiredPaths: readonly string[];
  readonly defaultData: Readonly<Record<string, unknown>>;
  readonly sendDataModel: boolean;

  constructor(init: GatedTemplateSpecInit) {
    if (typeof init.id !== 'string' || !init.id.trim()) {
      throw new RangeError('GatedTemplateSpec.id must be a non-empty string.');
    }
    if (init.id.trim() === 'none') {
      throw new RangeError("GatedTemplateSpec.id cannot be 'none' (reserved for abstention).");
    }
    this.id = init.id;
    this.description = init.description;
    this.components = Object.freeze(init.components.map(c => structuredClone(c)));
    this.catalogId = init.catalogId ?? null;
    this.requiredPaths = Object.freeze([...(init.requiredPaths ?? [])]);
    this.defaultData = Object.freeze({...init.defaultData});
    this.sendDataModel = init.sendDataModel ?? false;
    Object.freeze(this);
  }

  static fromMessages(
    id: string,
    description: string,
    messages: readonly Readonly<Record<string, unknown>>[],
    options: {requiredPaths?: readonly string[]} = {},
  ): GatedTemplateSpec {
    let catalogId: string | null = null;
    const defaultData: Record<string, unknown> = {};
    let sendDataModel = false;
    const seenSurfaces = new Set<string>();
    const byId = new Map<string, Record<string, unknown>>();
    const anonymous: Record<string, unknown>[] = [];

    const upsert = (rawComps: unknown) => {
      if (!Array.isArray(rawComps)) return;
      for (const comp of rawComps) {
        if (!isPlainObject(comp)) continue;
        if (typeof comp.id === 'string') {
          byId.set(comp.id, comp);
        } else {
          anonymous.push(comp);
        }
      }
    };

    for (const msg of messages) {
      for (const opVal of Object.values(msg)) {
        if (isPlainObject(opVal) && typeof opVal.surfaceId === 'string') {
          seenSurfaces.add(opVal.surfaceId);
        }
      }
      if (seenSurfaces.size > 1) {
        throw new A2uiValidationError(
          `GatedTemplateSpec '${id}': messages target multiple surfaceIds ${JSON.stringify([...seenSurfaces].sort())}.`,
        );
      }
      if (isPlainObject(msg.createSurface)) {
        const op = msg.createSurface;
        if (catalogId === null && typeof op.catalogId === 'string') catalogId = op.catalogId;
        if (isPlainObject(op.dataModel)) Object.assign(defaultData, op.dataModel);
        if (typeof op.sendDataModel === 'boolean') sendDataModel = op.sendDataModel;
        upsert(op.components);
      }
      if (isPlainObject(msg.updateComponents)) {
        upsert(msg.updateComponents.components);
      }
    }

    return new GatedTemplateSpec({
      id,
      description,
      components: [...byId.values(), ...anonymous],
      catalogId,
      requiredPaths: options.requiredPaths,
      defaultData,
      sendDataModel,
    });
  }
}

export interface GateDecisionRecord {
  readonly kind: 'gate' | 'variant';
  readonly target: string;
  readonly chosen: string;
  readonly probability: number;
  readonly keptComponentIds: readonly string[];
  readonly prunedComponentIds: readonly string[];
}

export interface GatedTemplateResult {
  readonly messages: readonly AgentToRendererMessage[];
  readonly templateId: string | null;
  readonly keptComponentIds: readonly string[];
  readonly prunedComponentIds: readonly string[];
  readonly decisions: readonly GateDecisionRecord[];
  readonly decisionCalls: number;
  readonly abstained: boolean;
  readonly reason: string;
}

function readExtensions(comp: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
  const meta = comp['@metadata'] ?? comp.metadata;
  if (!isPlainObject(meta)) return null;
  const exts = meta.extensions;
  return isPlainObject(exts) ? exts : null;
}

/**
 * Extracts `a2ui_gate` and `a2ui_variant` declarations from template components.
 */
export function extractGatesAndVariants(components: readonly Readonly<Record<string, unknown>>[]): {
  readonly gates: readonly GateSpec[];
  readonly variants: readonly VariantGroupSpec[];
} {
  const gates: GateSpec[] = [];
  const variantBuilders = new Map<
    string,
    {prompt: string; allowNone: boolean; minConfidence: number; options: VariantOption[]}
  >();

  for (const comp of components) {
    const cid = typeof comp.id === 'string' ? comp.id : '';
    const exts = readExtensions(comp);
    if (!cid || !exts) continue;

    const hasGate = Object.hasOwn(exts, GATE_EXTENSION_KEY);
    const hasVariant = Object.hasOwn(exts, VARIANT_EXTENSION_KEY);
    if (!hasGate && !hasVariant) continue;

    if (cid === ROOT_ID) {
      throw new A2uiCatalogError(
        `Root component '${ROOT_ID}' cannot carry '${GATE_EXTENSION_KEY}' or '${VARIANT_EXTENSION_KEY}'.`,
      );
    }
    if (hasGate && hasVariant) {
      throw new A2uiCatalogError(
        `Component '${cid}' cannot declare both '${GATE_EXTENSION_KEY}' and '${VARIANT_EXTENSION_KEY}'.`,
      );
    }

    if (hasGate) {
      const gateRaw = exts[GATE_EXTENSION_KEY];
      if (
        !isPlainObject(gateRaw) ||
        typeof gateRaw.condition !== 'string' ||
        !gateRaw.condition.trim()
      ) {
        throw new A2uiCatalogError(
          `Component '${cid}' has invalid '${GATE_EXTENSION_KEY}' extension: expected a non-empty 'condition'.`,
        );
      }
      const threshold =
        gateRaw.threshold !== undefined
          ? validateUnitInterval(gateRaw.threshold as number, `gate:${cid}.threshold`)
          : 0.5;
      gates.push(Object.freeze({componentId: cid, condition: gateRaw.condition, threshold}));
      continue;
    }

    const varRaw = exts[VARIANT_EXTENSION_KEY];
    if (
      !isPlainObject(varRaw) ||
      typeof varRaw.group !== 'string' ||
      !varRaw.group.trim() ||
      typeof varRaw.name !== 'string' ||
      !varRaw.name.trim()
    ) {
      throw new A2uiCatalogError(
        `Component '${cid}' has invalid '${VARIANT_EXTENSION_KEY}' extension: expected non-empty 'group' and 'name'.`,
      );
    }
    const rawMinConf = varRaw.min_confidence ?? varRaw.minConfidence;
    const minConfidence =
      rawMinConf !== undefined
        ? validateUnitInterval(rawMinConf as number, `variant:${varRaw.group}.minConfidence`)
        : 0.0;
    let builder = variantBuilders.get(varRaw.group);
    if (!builder) {
      builder = {
        prompt:
          typeof varRaw.prompt === 'string' && varRaw.prompt
            ? varRaw.prompt
            : `Choose variant for '${varRaw.group}'.`,
        allowNone: Boolean(varRaw.allow_none ?? varRaw.allowNone ?? false),
        minConfidence,
        options: [],
      };
      variantBuilders.set(varRaw.group, builder);
    }
    builder.options.push(
      Object.freeze({
        componentId: cid,
        name: varRaw.name,
        description: typeof varRaw.description === 'string' ? varRaw.description : varRaw.name,
      }),
    );
  }

  const variants: VariantGroupSpec[] = [];
  for (const [group, b] of variantBuilders.entries()) {
    variants.push(
      Object.freeze({
        group,
        prompt: b.prompt,
        options: Object.freeze(b.options),
        allowNone: b.allowNone,
        minConfidence: b.minConfidence,
      }),
    );
  }
  return {gates: Object.freeze(gates), variants: Object.freeze(variants)};
}

function stripGateMetadata(comp: Record<string, unknown>): Record<string, unknown> {
  const clone = structuredClone(comp);
  for (const metaKey of ['@metadata', 'metadata']) {
    const meta = clone[metaKey];
    if (!isPlainObject(meta) || !isPlainObject(meta.extensions)) continue;
    delete meta.extensions[GATE_EXTENSION_KEY];
    delete meta.extensions[VARIANT_EXTENSION_KEY];
    if (Object.keys(meta.extensions).length === 0) {
      delete meta.extensions;
    }
    if (Object.keys(meta).length === 0) {
      delete clone[metaKey];
    }
  }
  return clone;
}

function childrenSlotIds(children: unknown): string[] {
  if (Array.isArray(children)) {
    return children.filter((item): item is string => typeof item === 'string');
  }
  if (isPlainObject(children) && typeof children.componentId === 'string') {
    return [children.componentId];
  }
  return [];
}

function namedChildArrayIds(items: unknown, childKey: string): string[] {
  if (!Array.isArray(items)) return [];
  const ids: string[] = [];
  for (const entry of items) {
    if (isPlainObject(entry) && typeof entry[childKey] === 'string') {
      ids.push(entry[childKey] as string);
    }
  }
  return ids;
}

function lookupNodeSpec(
  comp: Readonly<Record<string, unknown>>,
  graph: CatalogDecisionGraph | null | undefined,
  surfaceCatalogId: string | null | undefined,
): ComponentNodeSpec | undefined {
  if (!graph) return undefined;
  const compType = comp.component;
  if (typeof compType !== 'string') return undefined;
  const compCid =
    (typeof comp['@catalogId'] === 'string' && comp['@catalogId']) ||
    (typeof comp.catalogId === 'string' && comp.catalogId) ||
    surfaceCatalogId;
  if (compCid) {
    const spec = graph.getComponentByKey([compCid, compType]);
    if (spec) return spec;
  }
  return graph.getComponent(compType);
}

function childIdsOf(
  comp: Readonly<Record<string, unknown>>,
  graph: CatalogDecisionGraph | null | undefined,
  surfaceCatalogId: string | null | undefined,
): string[] {
  const spec = lookupNodeSpec(comp, graph, surfaceCatalogId);
  if (spec) {
    const refs: string[] = [];
    for (const slot of spec.slots) {
      if (slot.kind === SlotKind.CHILD) {
        const val = comp[slot.name];
        if (typeof val === 'string') refs.push(val);
      } else if (slot.kind === SlotKind.CHILD_LIST) {
        refs.push(...childrenSlotIds(comp[slot.name]));
      } else if (slot.kind === SlotKind.NAMED_CHILD_ARRAY) {
        refs.push(...namedChildArrayIds(comp[slot.name], slot.childIdKey ?? 'child'));
      }
    }
    return refs;
  }
  const refs: string[] = [];
  for (const key of REQUIRED_SINGLE_CHILD_KEYS) {
    const val = comp[key];
    if (typeof val === 'string') refs.push(val);
  }
  refs.push(...childrenSlotIds(comp.children));
  refs.push(...namedChildArrayIds(comp.tabs, 'child'));
  return refs;
}

function cleanChildrenSlot(
  comp: Record<string, unknown>,
  pruned: ReadonlySet<string>,
  slotName = 'children',
  required = true,
): boolean {
  const children = comp[slotName];
  if (Array.isArray(children)) {
    comp[slotName] = children.filter(cid => typeof cid !== 'string' || !pruned.has(cid));
    return false;
  }
  if (isPlainObject(children)) {
    const tmplId = children.componentId;
    if (typeof tmplId === 'string' && pruned.has(tmplId)) {
      if (required) return true;
      delete comp[slotName];
    }
    return false;
  }
  return false;
}

function cleanNamedChildArraySlot(
  comp: Record<string, unknown>,
  pruned: ReadonlySet<string>,
  slotName = 'tabs',
  childKey = 'child',
  required = true,
): boolean {
  const items = comp[slotName];
  if (!Array.isArray(items)) return false;
  const remaining = items.filter(
    entry =>
      !(
        isPlainObject(entry) &&
        typeof entry[childKey] === 'string' &&
        pruned.has(entry[childKey] as string)
      ),
  );
  if (remaining.length === 0) {
    if (required) return true;
    delete comp[slotName];
    return false;
  }
  comp[slotName] = remaining;
  return false;
}

function cleanParentReferences(
  comp: Record<string, unknown>,
  pruned: ReadonlySet<string>,
  graph: CatalogDecisionGraph | null | undefined,
  surfaceCatalogId: string | null | undefined,
): boolean {
  const spec = lookupNodeSpec(comp, graph, surfaceCatalogId);
  if (spec) {
    for (const slot of spec.slots) {
      if (slot.kind === SlotKind.CHILD) {
        const val = comp[slot.name];
        if (typeof val === 'string' && pruned.has(val)) {
          if (slot.required) return true;
          delete comp[slot.name];
        }
      } else if (slot.kind === SlotKind.CHILD_LIST) {
        if (cleanChildrenSlot(comp, pruned, slot.name, slot.required)) {
          return true;
        }
      } else if (slot.kind === SlotKind.NAMED_CHILD_ARRAY) {
        if (
          cleanNamedChildArraySlot(
            comp,
            pruned,
            slot.name,
            slot.childIdKey ?? 'child',
            slot.required,
          )
        ) {
          return true;
        }
      }
    }
    return false;
  }

  for (const key of REQUIRED_SINGLE_CHILD_KEYS) {
    const val = comp[key];
    if (typeof val === 'string' && pruned.has(val)) {
      return true;
    }
  }
  if (cleanChildrenSlot(comp, pruned)) {
    return true;
  }
  return cleanNamedChildArraySlot(comp, pruned);
}

function cascadePrunedIds(
  copies: readonly Record<string, unknown>[],
  pruned: Set<string>,
  graph: CatalogDecisionGraph | null | undefined,
  surfaceCatalogId: string | null | undefined,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const comp of copies) {
      const compId = comp.id;
      if (typeof compId !== 'string' || pruned.has(compId)) continue;
      if (cleanParentReferences(comp, pruned, graph, surfaceCatalogId)) {
        pruned.add(compId);
        changed = true;
      }
    }
  }
}

function reachableFromRoot(
  byId: ReadonlyMap<string, Record<string, unknown>>,
  graph: CatalogDecisionGraph | null | undefined,
  surfaceCatalogId: string | null | undefined,
): Set<string> {
  if (!byId.has(ROOT_ID)) return new Set();
  const reachable = new Set<string>([ROOT_ID]);
  const queue: string[] = [ROOT_ID];
  let head = 0;
  while (head < queue.length) {
    const cid = queue[head++];
    const comp = byId.get(cid);
    if (!comp) continue;
    for (const childId of childIdsOf(comp, graph, surfaceCatalogId)) {
      if (byId.has(childId) && !reachable.has(childId)) {
        reachable.add(childId);
        queue.push(childId);
      }
    }
  }
  return reachable;
}

export interface PruneComponentsOptions {
  readonly graph?: CatalogDecisionGraph | null;
  readonly surfaceCatalogId?: string | null;
}

/**
 * Prunes components in `prunedIds`, cascades upward for lost required children,
 * removes unreachable descendants via BFS from `root`, and strips gate metadata.
 */
export function pruneComponents(
  components: readonly Readonly<Record<string, unknown>>[],
  prunedIds: ReadonlySet<string>,
  options: PruneComponentsOptions = {},
): Record<string, unknown>[] {
  const copies = components.map(c => structuredClone(c) as Record<string, unknown>);
  const pruned = new Set<string>(prunedIds);
  cascadePrunedIds(copies, pruned, options.graph, options.surfaceCatalogId);

  if (pruned.has(ROOT_ID)) {
    return [];
  }

  const byId = new Map<string, Record<string, unknown>>();
  for (const comp of copies) {
    if (typeof comp.id === 'string' && !pruned.has(comp.id)) {
      byId.set(comp.id, comp);
    }
  }
  const reachable = reachableFromRoot(byId, options.graph, options.surfaceCatalogId);

  const kept: Record<string, unknown>[] = [];
  for (const comp of copies) {
    const cid = typeof comp.id === 'string' ? comp.id : '';
    if (cid && reachable.has(cid)) {
      kept.push(stripGateMetadata(comp));
    }
  }
  return kept;
}

export interface GatedTemplateEvaluatorOptions {
  readonly transportCatalogs: readonly CatalogApi[];
  readonly templates: readonly GatedTemplateSpec[];
  readonly maxPairs?: number;
  readonly minConfidence?: number;
  readonly timeoutSeconds?: number | null;
}

export interface EvaluateGatedOptions {
  readonly surfaceId?: string;
  readonly rendererState?: RendererState;
}

/**
 * Evaluates boolean gates and mutually exclusive variant groups in a single decision batch.
 */
export class GatedTemplateEvaluator {
  private readonly _model: DecisionModel;
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _graph: CatalogDecisionGraph;
  private readonly _templatesById: ReadonlyMap<string, GatedTemplateSpec>;
  private readonly _maxPairs: number;
  private readonly _minConfidence: number;
  private readonly _timeoutSeconds: number | null;

  constructor(decisionModel: DecisionModel, options: GatedTemplateEvaluatorOptions) {
    requireV10Catalogs(options.transportCatalogs, 'GatedTemplateEvaluator');
    this._model = decisionModel;
    this._catalogs = Object.freeze([...options.transportCatalogs]);
    this._graph = new CatalogDecisionGraph(this._catalogs);
    const map = new Map<string, GatedTemplateSpec>();
    for (const t of options.templates) {
      map.set(t.id, t);
    }
    this._templatesById = map;
    this._maxPairs = options.maxPairs ?? DEFAULT_MAX_PAIRS;
    this._minConfidence = validateUnitInterval(
      options.minConfidence ?? DEFAULT_MIN_CONFIDENCE,
      'minConfidence',
    );
    this._timeoutSeconds = options.timeoutSeconds ?? null;
  }

  async evaluate(
    templateId: string,
    intent: string,
    payload: unknown,
    options: EvaluateGatedOptions = {},
  ): Promise<GatedTemplateResult> {
    const spec = this._templatesById.get(templateId);
    if (!spec) {
      throw new RangeError(`Unknown gated template '${templateId}'.`);
    }
    const coerced = coerceDecisionPayload(payload);
    const rootObj: Record<string, unknown> = Array.isArray(coerced) ? {items: coerced} : coerced;
    const redacted = redactPayload(rootObj);
    const {gates, variants} = extractGatesAndVariants(spec.components);

    const questions: DecisionQuestion[] = [];
    for (const gate of gates) {
      questions.push(
        new DecisionQuestion({
          id: `gate:${gate.componentId}`,
          kind: QuestionKind.BOOLEAN,
          prompt: gate.condition,
        }),
      );
    }
    for (const group of variants) {
      questions.push(
        new DecisionQuestion({
          id: `variant:${group.group}`,
          kind: QuestionKind.CHOICE,
          prompt: group.prompt,
          options: group.options.map(o => o.name),
          optionTexts: group.options.map(o => o.description),
          allowNone: group.allowNone,
        }),
      );
    }

    if (questions.length > this._maxPairs) {
      throw new A2uiValidationError(
        `GatedTemplateSpec '${templateId}' has ${questions.length} decisions, exceeding maxPairs (${this._maxPairs}).`,
      );
    }

    const prunedIds = new Set<string>();
    const decisions: GateDecisionRecord[] = [];
    let decisionCalls = 0;

    if (questions.length > 0) {
      const batch = new DecisionBatch({
        state: `${intent}\n${JSON.stringify(redacted)}`,
        questions,
      });
      const answers = await invokeDecisionModel(this._model, batch, {
        timeoutSeconds: this._timeoutSeconds,
      });
      decisionCalls = 1;
      const byId = new Map(answers.map(a => [a.questionId, a]));

      for (const gate of gates) {
        const ans = byId.get(`gate:${gate.componentId}`);
        const yesProb = ans?.yes ?? 0.0;
        const keep = yesProb >= gate.threshold;
        if (!keep) prunedIds.add(gate.componentId);
        decisions.push(
          Object.freeze({
            kind: 'gate',
            target: gate.componentId,
            chosen: keep ? 'yes' : 'no',
            probability: keep ? yesProb : 1.0 - yesProb,
            keptComponentIds: keep ? [gate.componentId] : [],
            prunedComponentIds: keep ? [] : [gate.componentId],
          }),
        );
      }

      for (const group of variants) {
        const ans = byId.get(`variant:${group.group}`);
        const minConf = Math.max(group.minConfidence, this._minConfidence);
        const chosen =
          ans?.pick({
            minProbability: minConf,
            abstainLabel: group.allowNone ? 'none' : null,
          }) ?? null;
        const prob = ans ? ans.top()[1] : 0.0;
        const keptForGroup: string[] = [];
        const prunedForGroup: string[] = [];
        for (const opt of group.options) {
          if (chosen !== null && opt.name === chosen) {
            keptForGroup.push(opt.componentId);
          } else {
            prunedIds.add(opt.componentId);
            prunedForGroup.push(opt.componentId);
          }
        }
        decisions.push(
          Object.freeze({
            kind: 'variant',
            target: group.group,
            chosen: chosen ?? 'none',
            probability: prob,
            keptComponentIds: Object.freeze(keptForGroup),
            prunedComponentIds: Object.freeze(prunedForGroup),
          }),
        );
      }
    }

    const keptComps = pruneComponents(spec.components, prunedIds, {
      graph: this._graph,
      surfaceCatalogId: spec.catalogId ?? this._graph.surfaceCatalogId,
    });
    const keptIds = keptComps.map(c => (typeof c.id === 'string' ? c.id : '')).filter(Boolean);
    const keptIdSet = new Set(keptIds);
    const allPrunedIds = spec.components
      .map(c => (typeof c.id === 'string' ? c.id : ''))
      .filter(id => id && !keptIdSet.has(id));
    if (keptComps.length === 0) {
      return Object.freeze({
        messages: [],
        templateId: spec.id,
        keptComponentIds: Object.freeze([]),
        prunedComponentIds: Object.freeze(allPrunedIds),
        decisions: Object.freeze(decisions),
        decisionCalls,
        abstained: true,
        reason: "Root component 'root' was pruned after required child removal.",
      });
    }
    const surfaceId = options.surfaceId ?? `gated_${spec.id}`;
    const createSurface: Record<string, unknown> = {
      surfaceId,
      components: keptComps,
      dataModel: mergeOverDefaults(spec.defaultData, redacted),
    };
    if (spec.catalogId) {
      createSurface.catalogId = spec.catalogId;
    }
    if (spec.sendDataModel) {
      createSurface.sendDataModel = true;
    }
    const messages = [{version: '1.0', createSurface}] as unknown as AgentToRendererMessage[];
    const state = options.rendererState ?? new RendererState([...this._catalogs]);
    state.commit(messages);

    return Object.freeze({
      messages,
      templateId: spec.id,
      keptComponentIds: Object.freeze(keptIds),
      prunedComponentIds: Object.freeze(allPrunedIds),
      decisions: Object.freeze(decisions),
      decisionCalls,
      abstained: false,
      reason: 'evaluated',
    });
  }
}
