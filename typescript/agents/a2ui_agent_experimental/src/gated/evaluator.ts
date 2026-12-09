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
  escapeControlChars,
  isPlainObject,
  mergeOverDefaults,
  quotePromptValue,
  requireV10Catalogs,
  resolveJsonPointer,
  validateUnitInterval,
  withSurfaceReplacement,
} from '../internal.js';
import {
  type ComponentNodeSpec,
  type ComponentSlot,
  type DecisionAnswer,
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  QuestionKind,
  SlotKind,
} from '../models.js';
import {coerceAndRedactPayload, type SecretPredicate} from '../payload-inspector.js';
import {invokeDecisionModel} from '../runtime.js';

export const GATE_EXTENSION_KEY = 'a2ui_gate';
export const VARIANT_EXTENSION_KEY = 'a2ui_variant';
export const DEFAULT_MAX_PAIRS = 32;
export const DEFAULT_MIN_CONFIDENCE = 0.0;
export const DEFAULT_MAX_VALUES_CHARS = 4000;

const ROOT_ID = 'root';
const TRUNCATED_SUFFIX = '... [truncated]';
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
      throw new A2uiValidationError('GatedTemplateSpec.id must be a non-empty string.');
    }
    if (init.id.trim() === 'none') {
      throw new A2uiValidationError(
        "GatedTemplateSpec.id cannot be 'none' (reserved for abstention).",
      );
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
    const acc = new TemplateMessageAccumulator(id);
    for (const msg of messages) {
      acc.add(msg);
    }
    return new GatedTemplateSpec({
      id,
      description,
      components: [...acc.byId.values(), ...acc.anonymous],
      catalogId: acc.catalogId,
      requiredPaths: options.requiredPaths,
      defaultData: acc.defaultData,
      sendDataModel: acc.sendDataModel,
    });
  }
}

/**
 * Folds `createSurface` and `updateComponents` messages for one surface into
 * the fields of a `GatedTemplateSpec`.
 */
class TemplateMessageAccumulator {
  catalogId: string | null = null;
  sendDataModel = false;
  readonly defaultData: Record<string, unknown> = {};
  readonly byId = new Map<string, Record<string, unknown>>();
  readonly anonymous: Record<string, unknown>[] = [];
  private readonly _surfaces = new Set<string>();
  private readonly _templateId: string;

  constructor(templateId: string) {
    this._templateId = templateId;
  }

  add(msg: Readonly<Record<string, unknown>>): void {
    this.trackSurfaces(msg);
    if (isPlainObject(msg.createSurface)) {
      const op = msg.createSurface;
      if (this.catalogId === null && typeof op.catalogId === 'string') {
        this.catalogId = op.catalogId;
      }
      if (isPlainObject(op.dataModel)) Object.assign(this.defaultData, op.dataModel);
      if (typeof op.sendDataModel === 'boolean') this.sendDataModel = op.sendDataModel;
      this.upsert(op.components);
    }
    if (isPlainObject(msg.updateComponents)) {
      this.upsert(msg.updateComponents.components);
    }
  }

  private trackSurfaces(msg: Readonly<Record<string, unknown>>): void {
    for (const opVal of Object.values(msg)) {
      if (isPlainObject(opVal) && typeof opVal.surfaceId === 'string') {
        this._surfaces.add(opVal.surfaceId);
      }
    }
    if (this._surfaces.size > 1) {
      throw new A2uiValidationError(
        `GatedTemplateSpec '${this._templateId}': messages target multiple surfaceIds ${JSON.stringify([...this._surfaces].sort())}.`,
      );
    }
  }

  private upsert(rawComps: unknown): void {
    if (!Array.isArray(rawComps)) return;
    for (const comp of rawComps) {
      if (!isPlainObject(comp)) continue;
      if (typeof comp.id === 'string') {
        this.byId.set(comp.id, comp);
      } else {
        this.anonymous.push(comp);
      }
    }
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

interface ParsedVariant {
  readonly group: string;
  readonly option: VariantOption;
  readonly prompt: string | null;
  readonly allowNone: boolean;
  readonly minConfidence: number;
}

interface VariantGroupBuilder {
  prompt: string | null;
  readonly allowNone: boolean;
  readonly minConfidence: number;
  readonly options: VariantOption[];
}

function parseGate(cid: string, gateRaw: unknown): GateSpec {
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
  return Object.freeze({componentId: cid, condition: gateRaw.condition, threshold});
}

function parseVariant(cid: string, varRaw: unknown): ParsedVariant {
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
  if (varRaw.name === 'none') {
    throw new A2uiCatalogError(
      `Component '${cid}': variant name 'none' in group '${varRaw.group}' is reserved.`,
    );
  }
  const rawAllowNone = varRaw.allow_none ?? varRaw.allowNone ?? false;
  if (typeof rawAllowNone !== 'boolean') {
    throw new A2uiCatalogError(
      `Component '${cid}' '${VARIANT_EXTENSION_KEY}.allowNone' must be a boolean.`,
    );
  }
  const rawMinConf = varRaw.min_confidence ?? varRaw.minConfidence;
  return {
    group: varRaw.group,
    option: Object.freeze({
      componentId: cid,
      name: varRaw.name,
      description: typeof varRaw.description === 'string' ? varRaw.description : varRaw.name,
    }),
    prompt: typeof varRaw.prompt === 'string' && varRaw.prompt ? varRaw.prompt : null,
    allowNone: rawAllowNone,
    minConfidence:
      rawMinConf !== undefined
        ? validateUnitInterval(rawMinConf as number, `variant:${varRaw.group}.minConfidence`)
        : 0.0,
  };
}

function addVariant(builders: Map<string, VariantGroupBuilder>, parsed: ParsedVariant): void {
  const {group} = parsed;
  const builder = builders.get(group);
  if (!builder) {
    builders.set(group, {
      prompt: parsed.prompt,
      allowNone: parsed.allowNone,
      minConfidence: parsed.minConfidence,
      options: [parsed.option],
    });
    return;
  }
  if (builder.allowNone !== parsed.allowNone) {
    throw new A2uiCatalogError(`Variant group '${group}' has conflicting 'allowNone' settings.`);
  }
  if (builder.minConfidence !== parsed.minConfidence) {
    throw new A2uiCatalogError(
      `Variant group '${group}' has conflicting 'minConfidence' settings.`,
    );
  }
  if (builder.prompt !== null && parsed.prompt !== null && builder.prompt !== parsed.prompt) {
    throw new A2uiCatalogError(`Variant group '${group}' has conflicting 'prompt' settings.`);
  }
  if (builder.options.some(o => o.name === parsed.option.name)) {
    throw new A2uiCatalogError(
      `Duplicate variant name '${parsed.option.name}' in variant group '${group}'.`,
    );
  }
  builder.prompt ??= parsed.prompt;
  builder.options.push(parsed.option);
}

function buildVariantGroups(
  builders: ReadonlyMap<string, VariantGroupBuilder>,
): VariantGroupSpec[] {
  const variants: VariantGroupSpec[] = [];
  for (const [group, b] of builders.entries()) {
    if (b.options.length < 2 && !b.allowNone) {
      throw new A2uiCatalogError(
        `Variant group '${group}' must define at least 2 options unless allowNone=true.`,
      );
    }
    variants.push(
      Object.freeze({
        group,
        prompt: b.prompt ?? `Choose variant for '${group}'.`,
        options: Object.freeze(b.options),
        allowNone: b.allowNone,
        minConfidence: b.minConfidence,
      }),
    );
  }
  return variants;
}

function registerComponentId(
  comp: Readonly<Record<string, unknown>>,
  seenIds: Set<string>,
): string {
  const cid = typeof comp.id === 'string' ? comp.id : '';
  if (!cid) return cid;
  if (seenIds.has(cid)) {
    throw new A2uiCatalogError(`Duplicate component id '${cid}' in template.`);
  }
  seenIds.add(cid);
  return cid;
}

function collectExtension(
  cid: string,
  exts: Readonly<Record<string, unknown>>,
  gates: GateSpec[],
  builders: Map<string, VariantGroupBuilder>,
): void {
  const hasGate = Object.hasOwn(exts, GATE_EXTENSION_KEY);
  const hasVariant = Object.hasOwn(exts, VARIANT_EXTENSION_KEY);
  if (!hasGate && !hasVariant) return;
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
    gates.push(parseGate(cid, exts[GATE_EXTENSION_KEY]));
  } else {
    addVariant(builders, parseVariant(cid, exts[VARIANT_EXTENSION_KEY]));
  }
}

/**
 * Extracts `a2ui_gate` and `a2ui_variant` declarations from template components.
 *
 * @throws A2uiCatalogError When the template has no `root` component, repeats a
 *   component ID, gates or varies `root`, declares both extensions on one
 *   component, gives one variant group conflicting settings or repeated names,
 *   or has a variant group with a single option and `allowNone: false`.
 */
export function extractGatesAndVariants(components: readonly Readonly<Record<string, unknown>>[]): {
  readonly gates: readonly GateSpec[];
  readonly variants: readonly VariantGroupSpec[];
} {
  const gates: GateSpec[] = [];
  const builders = new Map<string, VariantGroupBuilder>();
  const seenIds = new Set<string>();
  for (const comp of components) {
    const cid = registerComponentId(comp, seenIds);
    const exts = readExtensions(comp);
    if (cid && exts) collectExtension(cid, exts, gates, builders);
  }
  if (!seenIds.has(ROOT_ID)) {
    throw new A2uiCatalogError(`Gated template must contain a '${ROOT_ID}' component.`);
  }
  return {gates: Object.freeze(gates), variants: Object.freeze(buildVariantGroups(builders))};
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

/**
 * Removes pruned references from one catalog-described slot. Returns true
 * when a required slot lost its child, so the component must be pruned too.
 */
function cleanSlotReferences(
  comp: Record<string, unknown>,
  pruned: ReadonlySet<string>,
  slot: ComponentSlot,
): boolean {
  if (slot.kind === SlotKind.CHILD) {
    const val = comp[slot.name];
    if (typeof val !== 'string' || !pruned.has(val)) return false;
    if (slot.required) return true;
    delete comp[slot.name];
    return false;
  }
  if (slot.kind === SlotKind.CHILD_LIST) {
    return cleanChildrenSlot(comp, pruned, slot.name, slot.required);
  }
  if (slot.kind === SlotKind.NAMED_CHILD_ARRAY) {
    return cleanNamedChildArraySlot(
      comp,
      pruned,
      slot.name,
      slot.childIdKey ?? 'child',
      slot.required,
    );
  }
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
    return spec.slots.some(slot => cleanSlotReferences(comp, pruned, slot));
  }
  const lostSingleChild = REQUIRED_SINGLE_CHILD_KEYS.some(key => {
    const val = comp[key];
    return typeof val === 'string' && pruned.has(val);
  });
  return (
    lostSingleChild || cleanChildrenSlot(comp, pruned) || cleanNamedChildArraySlot(comp, pruned)
  );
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
  /** Maximum length of the redacted `Values:` line in the decision state. */
  readonly maxValuesChars?: number;
  /**
   * Optional secret predicate. A custom function adds to the built-in secret
   * filter; a `DefaultSecretFilter` replaces it.
   */
  readonly isSecret?: SecretPredicate;
}

export interface EvaluateGatedOptions {
  readonly surfaceId?: string;
  readonly rendererState?: RendererState;
  /** JSON Pointer paths to drop from the payload before the model sees it. */
  readonly exclude?: readonly string[];
  /** JSON Pointer paths whose values the client may mutate. */
  readonly mutablePaths?: readonly string[];
}

interface PreparedTemplate {
  readonly spec: GatedTemplateSpec;
  readonly gates: readonly GateSpec[];
  readonly variants: readonly VariantGroupSpec[];
}

function validatePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new A2uiValidationError(`${name} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

function capLine(line: string, maxChars: number): string {
  if (line.length <= maxChars) return line;
  if (maxChars > TRUNCATED_SUFFIX.length) {
    return `${line.slice(0, maxChars - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`;
  }
  return TRUNCATED_SUFFIX.slice(0, maxChars);
}

/**
 * Formats the gated decision state: the quoted intent and the redacted
 * payload values, escaped and capped at `maxValuesChars`.
 */
function formatGatedState(
  intent: string,
  data: Readonly<Record<string, unknown>>,
  maxValuesChars: number,
): string {
  const lines = [`Intent: ${quotePromptValue(intent.trim())}`];
  if (Object.keys(data).length > 0) {
    const valuesLine = `Values: ${escapeControlChars(JSON.stringify(data))}`;
    lines.push(capLine(valuesLine, maxValuesChars));
  }
  return lines.join('\n');
}

function buildTemplateQuestions(prepared: PreparedTemplate): DecisionQuestion[] {
  const questions: DecisionQuestion[] = prepared.gates.map(
    gate =>
      new DecisionQuestion({
        id: `gate:${gate.componentId}`,
        kind: QuestionKind.BOOLEAN,
        prompt: gate.condition,
      }),
  );
  for (const group of prepared.variants) {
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
  return questions;
}

function applyGateAnswers(
  gates: readonly GateSpec[],
  byId: ReadonlyMap<string, DecisionAnswer>,
  prunedIds: Set<string>,
  decisions: GateDecisionRecord[],
): void {
  for (const gate of gates) {
    const yesProb = byId.get(`gate:${gate.componentId}`)?.yes ?? 0.0;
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
}

/**
 * Keeps the chosen option of each variant group and prunes the others.
 * Returns the reason to abstain when a group with `allowNone: false` has no
 * option above its confidence threshold, or null when every group resolved.
 */
function applyVariantAnswers(
  variants: readonly VariantGroupSpec[],
  byId: ReadonlyMap<string, DecisionAnswer>,
  globalMinConfidence: number,
  prunedIds: Set<string>,
  decisions: GateDecisionRecord[],
): string | null {
  for (const group of variants) {
    const ans = byId.get(`variant:${group.group}`);
    const minConf = Math.max(group.minConfidence, globalMinConfidence);
    const chosen =
      ans?.pick({minProbability: minConf, abstainLabel: group.allowNone ? 'none' : null}) ?? null;
    const prob = ans ? ans.top()[1] : 0.0;
    if (chosen === null && !group.allowNone) {
      return `Variant group '${group.group}' has no selected option at or above minConfidence ${minConf} (top probability ${prob}).`;
    }
    const kept = group.options.filter(o => o.name === chosen).map(o => o.componentId);
    const pruned = group.options.filter(o => o.name !== chosen).map(o => o.componentId);
    for (const id of pruned) prunedIds.add(id);
    decisions.push(
      Object.freeze({
        kind: 'variant',
        target: group.group,
        chosen: chosen ?? 'none',
        probability: prob,
        keptComponentIds: Object.freeze(kept),
        prunedComponentIds: Object.freeze(pruned),
      }),
    );
  }
  return null;
}

function gatedResult(
  templateId: string,
  fields: Partial<Omit<GatedTemplateResult, 'templateId'>> & {reason: string},
): GatedTemplateResult {
  return Object.freeze({
    messages: Object.freeze(fields.messages ?? []),
    templateId,
    keptComponentIds: Object.freeze(fields.keptComponentIds ?? []),
    prunedComponentIds: Object.freeze(fields.prunedComponentIds ?? []),
    decisions: Object.freeze(fields.decisions ?? []),
    decisionCalls: fields.decisionCalls ?? 0,
    abstained: fields.abstained ?? true,
    reason: fields.reason,
  });
}

/**
 * Evaluates boolean gates and mutually exclusive variant groups in a single decision batch.
 */
export class GatedTemplateEvaluator {
  private readonly _model: DecisionModel;
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _graph: CatalogDecisionGraph;
  private readonly _templatesById: ReadonlyMap<string, PreparedTemplate>;
  private readonly _maxPairs: number;
  private readonly _minConfidence: number;
  private readonly _timeoutSeconds: number | null;
  private readonly _maxValuesChars: number;
  private readonly _isSecret?: SecretPredicate;

  constructor(decisionModel: DecisionModel, options: GatedTemplateEvaluatorOptions) {
    requireV10Catalogs(options.transportCatalogs, 'GatedTemplateEvaluator');
    this._model = decisionModel;
    this._catalogs = Object.freeze([...options.transportCatalogs]);
    this._graph = new CatalogDecisionGraph(this._catalogs);
    const map = new Map<string, PreparedTemplate>();
    for (const spec of options.templates) {
      if (map.has(spec.id)) {
        throw new A2uiCatalogError(`Duplicate gated template id '${spec.id}'.`);
      }
      map.set(spec.id, {spec, ...extractGatesAndVariants(spec.components)});
    }
    this._templatesById = map;
    this._maxPairs = validatePositiveInteger(options.maxPairs ?? DEFAULT_MAX_PAIRS, 'maxPairs');
    this._minConfidence = validateUnitInterval(
      options.minConfidence ?? DEFAULT_MIN_CONFIDENCE,
      'minConfidence',
    );
    this._timeoutSeconds = options.timeoutSeconds ?? null;
    this._maxValuesChars = validatePositiveInteger(
      options.maxValuesChars ?? DEFAULT_MAX_VALUES_CHARS,
      'maxValuesChars',
    );
    this._isSecret = options.isSecret;
  }

  async evaluate(
    templateId: string,
    intent: string,
    payload: unknown,
    options: EvaluateGatedOptions = {},
  ): Promise<GatedTemplateResult> {
    const prepared = this._templatesById.get(templateId);
    if (!prepared) {
      throw new A2uiValidationError(`Unknown gated template '${templateId}'.`);
    }
    const {spec} = prepared;
    const payloadResult = coerceAndRedactPayload(payload, {
      exclude: options.exclude,
      mutablePaths: options.mutablePaths,
      isSecret: this._isSecret,
    });
    if (!payloadResult.ok) {
      return gatedResult(spec.id, {reason: payloadResult.reason});
    }
    const redacted = payloadResult.data;
    const missing = spec.requiredPaths.filter(path => !resolveJsonPointer(redacted, path).found);
    if (missing.length > 0) {
      return gatedResult(spec.id, {
        reason: `Payload is missing required paths ${JSON.stringify(missing)}.`,
      });
    }

    const questions = buildTemplateQuestions(prepared);
    if (questions.length > this._maxPairs) {
      throw new A2uiValidationError(
        `GatedTemplateSpec '${templateId}' has ${questions.length} decisions, exceeding maxPairs (${this._maxPairs}).`,
      );
    }
    let byId = new Map<string, DecisionAnswer>();
    let decisionCalls = 0;
    if (questions.length > 0) {
      const batch = new DecisionBatch({
        state: formatGatedState(intent, redacted, this._maxValuesChars),
        questions,
      });
      const answers = await invokeDecisionModel(this._model, batch, {
        timeoutSeconds: this._timeoutSeconds,
      });
      byId = new Map(answers.map(a => [a.questionId, a]));
      decisionCalls = 1;
    }

    const prunedIds = new Set<string>();
    const decisions: GateDecisionRecord[] = [];
    applyGateAnswers(prepared.gates, byId, prunedIds, decisions);
    const abstainReason = applyVariantAnswers(
      prepared.variants,
      byId,
      this._minConfidence,
      prunedIds,
      decisions,
    );
    if (abstainReason !== null) {
      return gatedResult(spec.id, {reason: abstainReason, decisions, decisionCalls});
    }
    return this.renderPruned(spec, prunedIds, redacted, {decisions, decisionCalls}, options);
  }

  private renderPruned(
    spec: GatedTemplateSpec,
    prunedIds: ReadonlySet<string>,
    redacted: Readonly<Record<string, unknown>>,
    record: {decisions: readonly GateDecisionRecord[]; decisionCalls: number},
    options: EvaluateGatedOptions,
  ): GatedTemplateResult {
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
      return gatedResult(spec.id, {
        ...record,
        prunedComponentIds: allPrunedIds,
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
    const state = options.rendererState ?? new RendererState([...this._catalogs]);
    const messages = withSurfaceReplacement(state, surfaceId, [
      {version: '1.0', createSurface} as unknown as AgentToRendererMessage,
    ]);
    state.commit(messages);
    return gatedResult(spec.id, {
      ...record,
      messages,
      keptComponentIds: keptIds,
      prunedComponentIds: allPrunedIds,
      abstained: false,
      reason: 'evaluated',
    });
  }
}
