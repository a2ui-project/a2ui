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

import {Catalog, ComponentApi, FunctionImplementation} from '../catalog/types.js';
import {Subscription} from '../common/events.js';
import {isAtLeastVersion} from '../common/semver.js';
import {A2uiStateError} from '../errors.js';
import {computed, getValue, peekValue, setValue, Signal, signal} from '../reactivity/signals.js';
import {ComponentModel} from '../state/component-model.js';
import {SurfaceModel} from '../state/surface-model.js';
import {V08_CHILD_REF_OPTIONS} from '../v0_8/standard_defs.js';
import {V09_CHILD_REF_OPTIONS} from '../v0_9/standard_defs.js';
import {V10_CHILD_REF_OPTIONS} from '../v1_0/standard_defs.js';
import {MAX_EXPANDED_NODES} from '../validation/integrity-checker.js';
import {ComponentContext} from './component-context.js';
import {
  ComponentNode,
  isComponentNode,
  MutableComponentNode,
  NodeProps,
  PLACEHOLDER_TYPE,
} from './component-node.js';
import {DataContext} from './data-context.js';
import {
  BehaviorNode,
  copyCompactedArraySourceIndices,
  GenericBinder,
  getCompactedArraySourceIndices,
  getSafeChildList,
  scrapeComponentBehavior,
  setCompactedArraySourceIndices,
} from './generic-binder.js';
import {extractRefFields, RefFields} from './ref-fields.js';
import {ResolvedBinding, sameBinding, WritableBinding} from './resolved-binding.js';

const ROOT_COMPONENT_ID = 'root';
const ROOT_DATA_PATH = '/';

const EMPTY_REF_FIELDS: RefFields = new Map();

/** Configuration options for {@link NodeResolver}. */
export interface NodeResolverOptions {
  /**
   * Maximum total number of live `ComponentNode` instances (including
   * placeholders) the resolver may hold at once. Defaults to
   * {@link MAX_EXPANDED_NODES}.
   */
  maxNodes?: number;
}

interface NodeRecord {
  readonly node: MutableComponentNode;
  readonly edgeKey: string;
  /** The node's ordinal among same-(componentId, dataPath) siblings, baked
   *  into its instanceId; reuse requires it to still match. */
  readonly occurrence: number;
  /** The node whose props reference this one; undefined for the root. */
  readonly parent?: MutableComponentNode;
  readonly refFields: RefFields;
  /** The scraped behavior tree for the component's schema; positions it
   *  classifies as DYNAMIC resolve to {@link ResolvedBinding}s in node
   *  props. Absent on placeholders. */
  readonly behavior?: BehaviorNode;
  readonly componentModel?: ComponentModel;
  readonly binder?: GenericBinder<NodeProps>;
  binderSub?: {unsubscribe(): void};
  /** The most recent per-component resolution from the binder. */
  lastBinderProps?: NodeProps;
  /** Children this node currently references, keyed by edge. This parent owns their disposal. */
  childEdges: Map<string, MutableComponentNode>;
}

/**
 * Resolves a surface model's flat component dictionary into a reactive tree of `ComponentNode`s.
 *
 * Child references become `ComponentNode` objects, template `ChildList`s spawn one node per array item,
 * not-yet-arrived components appear as placeholder nodes and are upgraded in place, and every node's
 * binder and data subscriptions are torn down when its parent stops referencing it or the resolver is disposed.
 *
 * Construction requires a catalog whose functions are executable (`F extends FunctionImplementation`).
 */
export class NodeResolver<
  C extends ComponentApi = ComponentApi,
  F extends FunctionImplementation = FunctionImplementation,
> {
  /** The resolved root of the tree, or undefined until the root component arrives. */
  readonly rootNode: Signal<ComponentNode<C> | undefined>;

  private readonly surface: SurfaceModel<C, F>;
  private readonly rootId: string;
  private readonly maxNodes: number;
  private readonly records = new Map<MutableComponentNode, NodeRecord>();
  private readonly nodesByEdge = new Map<string, MutableComponentNode>();
  private readonly nodesByComponentId = new Map<string, Set<MutableComponentNode>>();
  /** Parents holding a placeholder for a component id, awaiting its arrival. */
  private readonly pendingParents = new Map<string, Set<MutableComponentNode>>();
  /** Errors already dispatched, keyed by component id, then data path. */
  private readonly dispatchedErrors = new Map<string, Map<string, Set<string>>>();
  private readonly modelSubs: Subscription[] = [];
  /** Parents that omitted at least one child due to `maxNodes`, in insertion order. */
  private readonly truncatedParents = new Set<NodeRecord>();
  private rootRecord?: NodeRecord;
  private nodeLimitReported = false;
  private materializeDepth = 0;
  private recoveringTruncated = false;
  private _disposed = false;

  /**
   * Creates a new `NodeResolver` instance.
   *
   * Each component resolves against the catalog its model was bound to, so a
   * surface without a default catalog (allowed from v1.0) renders as long as
   * its components name their catalogs.
   *
   * @param surface Surface model to observe.
   * @param catalog The surface's default catalog. Defaults to
   *   `surface.defaultCatalog`, which may be `undefined`.
   * @param options Optional resolver configuration such as `maxNodes`.
   * @throws {A2uiStateError} If the catalog instance differs from the surface's catalog.
   * @throws {RangeError} If `options.maxNodes` is not a positive integer or `Infinity`.
   */
  constructor(
    surface: SurfaceModel<C, F>,
    catalog: Catalog<C, F> | undefined = surface.defaultCatalog ?? surface.catalog,
    options?: NodeResolverOptions,
  ) {
    const surfaceCatalog = surface.defaultCatalog ?? surface.catalog;
    if ((catalog as unknown) !== (surfaceCatalog as unknown)) {
      throw new A2uiStateError(
        'NodeResolver requires the same catalog instance its surface was constructed with.',
      );
    }
    const maxNodes = options?.maxNodes ?? MAX_EXPANDED_NODES;
    if (maxNodes !== Infinity && (!Number.isInteger(maxNodes) || maxNodes < 1)) {
      throw new RangeError(`maxNodes must be a positive integer or Infinity, got ${maxNodes}`);
    }
    this.surface = surface;
    this.rootId = surface.rootId ?? ROOT_COMPONENT_ID;
    this.maxNodes = maxNodes;
    this.rootNode = signal<ComponentNode<C> | undefined>(undefined);

    if (surface.componentsModel?.onCreated) {
      this.modelSubs.push(
        surface.componentsModel.onCreated.subscribe(component =>
          this.onComponentCreated(component),
        ),
      );
    }
    if (surface.componentsModel?.onDeleted) {
      this.modelSubs.push(
        surface.componentsModel.onDeleted.subscribe(id => this.onComponentDeleted(id)),
      );
    }

    if (surface.componentsModel?.get(this.rootId)) {
      this.buildRoot();
    }
  }

  /**
   * Dispatches once per (code, component, path) for as long as the condition
   * persists: the record is cleared when the component is deleted, when a
   * node for the pair resolves, or when a cyclic stand-in's edge goes away,
   * so a condition that is fixed and later reintroduced reports again.
   */
  private dispatchOnce(code: string, componentId: string, dataPath: string, message: string): void {
    let byPath = this.dispatchedErrors.get(componentId);
    if (!byPath) {
      byPath = new Map();
      this.dispatchedErrors.set(componentId, byPath);
    }
    let codes = byPath.get(dataPath);
    if (!codes) {
      codes = new Set();
      byPath.set(dataPath, codes);
    }
    if (codes.has(code)) {
      return;
    }
    codes.add(code);
    this.surface.dispatchError?.({code, message});
  }

  private clearDispatched(componentId: string, dataPath: string): void {
    const byPath = this.dispatchedErrors.get(componentId);
    if (byPath?.delete(dataPath) && byPath.size === 0) {
      this.dispatchedErrors.delete(componentId);
    }
  }

  private reportNodeLimitExceeded(): void {
    if (this.nodeLimitReported) {
      return;
    }
    this.nodeLimitReported = true;
    this.surface.dispatchError?.({
      code: 'MAX_NODES_EXCEEDED',
      message: `NodeResolver exceeded maximum active node count of ${this.maxNodes}.`,
    });
  }

  /**
   * Runs at depth 0 after a top-level update finishes: recovers any parents
   * previously truncated at `maxNodes` while capacity is available, then
   * either resets the reporting episode (when zero parents remain truncated)
   * or dispatches `MAX_NODES_EXCEEDED` once if truncation persists.
   */
  private finishTopLevelUpdate(): void {
    if (this.materializeDepth !== 0 || this.recoveringTruncated || this._disposed) {
      return;
    }
    this.recoverTruncatedParents();
    if (this.truncatedParents.size === 0) {
      this.nodeLimitReported = false;
    } else if (!this.nodeLimitReported) {
      this.reportNodeLimitExceeded();
    }
  }

  private recoverTruncatedParents(): void {
    if (this.truncatedParents.size === 0 || this.records.size >= this.maxNodes) {
      return;
    }
    this.recoveringTruncated = true;
    try {
      while (this.truncatedParents.size > 0 && this.records.size < this.maxNodes) {
        const beforeCount = this.records.size;
        const beforeTruncated = this.truncatedParents.size;
        const candidates = [...this.truncatedParents];
        for (const record of candidates) {
          if (record.node.disposed || this.records.get(record.node) !== record) {
            this.truncatedParents.delete(record);
            continue;
          }
          if (this.records.size >= this.maxNodes) {
            break;
          }
          this.materialize(record);
        }
        if (this.records.size === beforeCount && this.truncatedParents.size === beforeTruncated) {
          break;
        }
      }
    } finally {
      this.recoveringTruncated = false;
    }
  }

  /** Total count of live nodes in the tree, including placeholders. */
  get activeNodeCount(): number {
    return this.records.size;
  }

  /** Whether this resolver has been disposed. */
  get disposed(): boolean {
    return this._disposed;
  }

  /**
   * Tears down the entire node tree and disconnects model event listeners.
   *
   * This operation is idempotent.
   */
  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    for (const sub of this.modelSubs) {
      sub.unsubscribe();
    }
    this.modelSubs.length = 0;
    for (const node of [...this.records.keys()]) {
      this.disposeNode(node);
    }
    this.pendingParents.clear();
    this.dispatchedErrors.clear();
    this.truncatedParents.clear();
    this.nodeLimitReported = false;
    this.rootRecord = undefined;
    setValue(this.rootNode, undefined);
  }

  /** No-op while a root record exists; root deletion clears it so a re-sent root rebuilds. */
  private buildRoot(): void {
    if (this.rootRecord) {
      return;
    }
    const rootEdgeKey = `>${escapeIdPart(this.rootId)}>${escapeIdPart(this.rootId)}@/`;
    const node = this.createNode(this.rootId, ROOT_DATA_PATH, rootEdgeKey, undefined);
    this.rootRecord = this.records.get(node);
    // Sound: every impl a node carries came from this resolver's Catalog<C>.
    setValue(this.rootNode, node as ComponentNode<C>);
  }

  private onComponentCreated(component: ComponentModel): void {
    if (this._disposed) {
      return;
    }
    this.materializeDepth++;
    try {
      if (component.id === this.rootId) {
        // Events deliver late; reconcile against the model's current root, not
        // the event payload. A stale creation must not rebuild a tree already
        // bound to the current model, nor create one the model no longer has.
        const current = this.surface.componentsModel.get(this.rootId);
        if (this.rootRecord && this.rootRecord.componentModel !== current) {
          this.disposeNode(this.rootRecord.node);
          this.rootRecord = undefined;
          if (!current) {
            setValue(this.rootNode, undefined);
          }
        }
        if (current) {
          this.buildRoot();
        }
      }
      const waiting = this.pendingParents.get(component.id);
      if (waiting) {
        this.pendingParents.delete(component.id);
        for (const parent of waiting) {
          const record = this.records.get(parent);
          if (record && !parent.disposed) {
            this.materialize(record);
          }
        }
      }
    } finally {
      this.materializeDepth--;
      this.finishTopLevelUpdate();
    }
  }

  private onComponentDeleted(id: string): void {
    if (this._disposed) {
      return;
    }
    this.materializeDepth++;
    try {
      // Model events deliver asynchronously, so a removal can arrive after the
      // component is already back; reconcile against current model state.
      this.dispatchedErrors.delete(id);
      const model = this.surface.componentsModel.get(id);
      const affected = this.nodesByComponentId.get(id);
      if (!affected) {
        return;
      }
      const parentsToRefresh = new Set<MutableComponentNode>();
      let rootAffected = false;
      for (const node of [...affected]) {
        const record = this.records.get(node);
        if (!record) {
          continue;
        }
        if (record.parent) {
          parentsToRefresh.add(record.parent);
        } else {
          rootAffected = true;
        }
      }
      if (rootAffected && this.rootRecord) {
        if (!model) {
          this.disposeNode(this.rootRecord.node);
          this.rootRecord = undefined;
          setValue(this.rootNode, undefined);
        } else if (this.rootRecord.componentModel !== model) {
          this.disposeNode(this.rootRecord.node);
          this.rootRecord = undefined;
          this.buildRoot();
        }
      }
      for (const parent of parentsToRefresh) {
        const record = this.records.get(parent);
        if (record && !parent.disposed) {
          this.materialize(record);
        }
      }
    } finally {
      this.materializeDepth--;
      this.finishTopLevelUpdate();
    }
  }

  /**
   * Creates a node for one (componentId, dataPath) edge. A missing component
   * definition yields a placeholder node and registers the parent for a
   * refresh when the definition arrives.
   */
  private createNode(
    componentId: string,
    dataPath: string,
    edgeKey: string,
    parent: MutableComponentNode | undefined,
    occurrence = 1,
  ): MutableComponentNode {
    const model = this.surface.componentsModel.get(componentId);
    if (!model) {
      const record = this.registerNode(
        new MutableComponentNode(
          instanceIdFor(componentId, dataPath, occurrence),
          componentId,
          PLACEHOLDER_TYPE,
          dataPath,
          {},
          undefined,
          undefined,
          'pending',
        ),
        {edgeKey, parent, occurrence, refFields: EMPTY_REF_FIELDS},
      );
      if (parent) {
        this.registerPendingParent(componentId, parent);
      }
      return record.node;
    }

    const compCatalog = this.catalogFor(model);
    const api = compCatalog?.components?.get(model.type);
    if (!api) {
      this.dispatchOnce(
        'UNKNOWN_COMPONENT_TYPE',
        componentId,
        dataPath,
        compCatalog
          ? `Component '${componentId}' has type '${model.type}', which is not in catalog '${compCatalog.id}'.`
          : `Component '${componentId}' has type '${model.type}', and neither the component nor surface '${this.surface.id}' defines a catalog.`,
      );
      return this.registerNode(
        new MutableComponentNode(
          instanceIdFor(componentId, dataPath, occurrence),
          componentId,
          model.type,
          dataPath,
          {},
          undefined,
          undefined,
          'unknown-type',
          computed(() => (model.metadataSignal ? getValue(model.metadataSignal) : model.metadata)),
        ),
        {edgeKey, parent, occurrence, refFields: EMPTY_REF_FIELDS, componentModel: model},
      ).node;
    }

    this.clearDispatched(componentId, dataPath);
    const context = new ComponentContext(
      this.surface,
      componentId,
      dataPath,
      parent?.context?.dataContext,
    );
    const refOptions = isAtLeastVersion(compCatalog?.protocolVersion, '1.0')
      ? V10_CHILD_REF_OPTIONS
      : isAtLeastVersion(compCatalog?.protocolVersion, '0.9')
        ? V09_CHILD_REF_OPTIONS
        : V08_CHILD_REF_OPTIONS;
    const binder = new GenericBinder<NodeProps>(context, api.schema, refOptions);
    const record = this.registerNode(
      new MutableComponentNode(
        instanceIdFor(componentId, dataPath, occurrence),
        componentId,
        model.type,
        dataPath,
        {},
        api,
        context,
        'resolved',
        computed(() => (model.metadataSignal ? getValue(model.metadataSignal) : model.metadata)),
      ),
      {
        edgeKey,
        parent,
        occurrence,
        refFields: extractRefFields(api.schema, refOptions),
        behavior: scrapeComponentBehavior(api.schema, refOptions),
        componentModel: model,
        binder,
      },
    );
    record.binderSub = binder.subscribe(raw => {
      record.lastBinderProps = raw;
      this.materialize(record);
    });
    // The binder resolves synchronously while connecting, but notifies only
    // listeners registered before that resolution, so the first
    // materialization must be seeded from its snapshot.
    record.lastBinderProps = binder.snapshot;
    this.materialize(record);
    return record.node;
  }

  /**
   * Returns the catalog a component model resolves against: the catalog bound
   * on the model when set, falling back to the surface's default catalog when
   * `model.catalog` is `undefined` (for example on components constructed with
   * the pre-1.0 3-argument `ComponentModel` overload or partial test stand-ins).
   *
   * @param model Component model to resolve.
   * @return The catalog to look up `model.type` in, or `undefined` when neither
   *   the component nor the surface defines one.
   */
  private catalogFor(model: ComponentModel): Catalog<C, F> | undefined {
    return model.catalog ?? this.surface.defaultCatalog ?? this.surface.catalog;
  }

  private registerNode(
    node: MutableComponentNode,
    partial: {
      edgeKey: string;
      parent?: MutableComponentNode;
      occurrence: number;
      refFields: RefFields;
      behavior?: BehaviorNode;
      componentModel?: ComponentModel;
      binder?: GenericBinder<NodeProps>;
    },
  ): NodeRecord {
    const record: NodeRecord = {
      node,
      edgeKey: partial.edgeKey,
      parent: partial.parent,
      occurrence: partial.occurrence,
      refFields: partial.refFields,
      behavior: partial.behavior,
      componentModel: partial.componentModel,
      binder: partial.binder,
      childEdges: new Map(),
    };
    this.records.set(node, record);
    this.nodesByEdge.set(partial.edgeKey, node);
    let byId = this.nodesByComponentId.get(node.componentId);
    if (!byId) {
      byId = new Set();
      this.nodesByComponentId.set(node.componentId, byId);
    }
    byId.add(node);
    return record;
  }

  /**
   * Returns the node for a child edge, reusing the cached node when the edge
   * is unchanged and replacing it (placeholder upgrade or downgrade, id
   * change, type change) when it is not.
   */
  private childNode(
    componentId: string,
    dataPath: string,
    edgeKey: string,
    parent: MutableComponentNode,
    occurrence = 1,
  ): MutableComponentNode | undefined {
    const existing = this.nodesByEdge.get(edgeKey);
    if (this.isCyclic(componentId, dataPath, parent)) {
      // Node identity is parent-scoped, so a cyclic payload would otherwise
      // recurse forever; render the repeated reference as a placeholder.
      if (
        existing &&
        !existing.disposed &&
        existing.isPlaceholder &&
        this.records.get(existing)?.occurrence === occurrence
      ) {
        return existing;
      }
      if (existing && !existing.disposed) {
        this.disposeNode(existing);
      }
      if (this.records.size >= this.maxNodes) {
        return undefined;
      }
      this.dispatchOnce(
        'CYCLIC_REFERENCE',
        componentId,
        dataPath,
        `Component '${componentId}' at '${dataPath}' is referenced by one of its own descendants; rendering a placeholder instead.`,
      );
      return this.registerNode(
        new MutableComponentNode(
          instanceIdFor(componentId, dataPath, occurrence),
          componentId,
          PLACEHOLDER_TYPE,
          dataPath,
          {},
          undefined,
          undefined,
          'cyclic',
        ),
        {edgeKey, parent, occurrence, refFields: EMPTY_REF_FIELDS},
      ).node;
    }
    if (existing && !existing.disposed) {
      const model = this.surface.componentsModel.get(componentId);
      const api = model ? this.catalogFor(model)?.components?.get(model.type) : undefined;
      // A placeholder stays up to date only while its own state's
      // preconditions hold, so a pending node whose definition arrives with
      // an unknown type is replaced (once) by an unknown-type node, and
      // either kind resolves when the type gains a catalog entry. Resolved
      // and unknown-type nodes must also still be bound to the current model
      // instance. A node whose sibling ordinal changed is rebuilt so
      // instance ids stay distinct after list edits.
      const existingRecord = this.records.get(existing);
      const upToDate =
        existing.componentId === componentId &&
        existing.dataPath === dataPath &&
        existingRecord?.occurrence === occurrence &&
        (existing.isPlaceholder
          ? (model === undefined && existing.state === 'pending') ||
            (model !== undefined &&
              api === undefined &&
              existing.state === 'unknown-type' &&
              existingRecord?.componentModel === model)
          : model !== undefined &&
            existing.type === model.type &&
            existingRecord?.componentModel === model);
      if (upToDate) {
        if (existing.state === 'pending') {
          // A deletion delivered between this component's add and remove
          // clears the waiting registration; reusing the placeholder without
          // restoring it would leave a later legitimate add unnoticed.
          this.registerPendingParent(componentId, parent);
        }
        return existing;
      }
      this.disposeNode(existing);
    }
    if (this.records.size >= this.maxNodes) {
      return undefined;
    }
    return this.createNode(componentId, dataPath, edgeKey, parent, occurrence);
  }

  /** Registers a parent to be refreshed when `componentId` arrives. */
  private registerPendingParent(componentId: string, parent: MutableComponentNode): void {
    let waiting = this.pendingParents.get(componentId);
    if (!waiting) {
      waiting = new Set();
      this.pendingParents.set(componentId, waiting);
    }
    waiting.add(parent);
  }

  /** True when (componentId, dataPath) already appears in the parent chain. */
  private isCyclic(componentId: string, dataPath: string, parent: MutableComponentNode): boolean {
    for (
      let node: MutableComponentNode | undefined = parent;
      node;
      node = this.records.get(node)?.parent
    ) {
      if (node.componentId === componentId && node.dataPath === dataPath) {
        return true;
      }
    }
    return false;
  }

  /**
   * Collects the subset of existing `record.childEdges` keys that `materialize`
   * will still reference, stopping early as soon as every existing key is
   * matched. Disposing stale edges absent from this set first ensures replacing
   * a child at `activeNodeCount === maxNodes` frees the old node's slot before
   * allocating the new one.
   */
  private collectRetainedEdgeKeys(
    record: NodeRecord,
    next: NodeProps,
    modelProps: Record<string, unknown> | undefined,
  ): Set<string> {
    const existing = record.childEdges;
    const retained = new Set<string>();
    const target = existing.size;
    const occurrences = new Map<string, number>();
    const planEdge = (slot: string, componentId: string, dataPath: string): boolean => {
      const occurrenceKey = `${escapeIdPart(componentId)}@${escapeIdPart(dataPath)}`;
      const occurrence = (occurrences.get(occurrenceKey) ?? 0) + 1;
      occurrences.set(occurrenceKey, occurrence);
      const edgeKey = `${record.edgeKey}>${slot}>${occurrenceKey}#${occurrence}`;
      if (existing.has(edgeKey)) {
        retained.add(edgeKey);
        return retained.size >= target;
      }
      return false;
    };
    const planListItems = (slotKey: string, items: unknown[]): boolean => {
      for (const item of items) {
        const ref = extractChildListItemRef(item, record.node.dataPath);
        if (ref && planEdge(slotKey, ref.componentId, ref.dataPath)) {
          return true;
        }
      }
      return false;
    };

    for (const [key, ref] of record.refFields) {
      const value = next[key];
      const slotKey = escapeIdPart(key);
      if (ref.kind === 'single') {
        if (typeof value === 'string' && value) {
          if (planEdge(slotKey, value, record.node.dataPath)) {
            return retained;
          }
        }
      } else if (ref.kind === 'list') {
        if (Array.isArray(value)) {
          if (planListItems(slotKey, getSafeChildList(value))) {
            return retained;
          }
        }
      } else if (ref.kind === 'nested') {
        if (typeof value === 'string' && value) {
          if (planEdge(slotKey, value, record.node.dataPath)) {
            return retained;
          }
        } else if (Array.isArray(value)) {
          const rawProp = modelProps?.[key];
          const fromTemplate = rawProp !== undefined && !Array.isArray(rawProp);
          const safeValue = getSafeChildList(value);
          for (let index = 0; index < safeValue.length; index++) {
            const item = safeValue[index];
            if (typeof item === 'string' && item) {
              if (planEdge(slotKey, item, record.node.dataPath)) {
                return retained;
              }
              continue;
            }
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              continue;
            }
            const rawEntry = item as Record<string, unknown>;
            if (fromTemplate) {
              if (typeof rawEntry.id === 'string' && typeof rawEntry.basePath === 'string') {
                if (planEdge(slotKey, rawEntry.id, rawEntry.basePath)) {
                  return retained;
                }
              }
              continue;
            }
            for (const subKey of ref.keys) {
              const subVal = rawEntry[subKey];
              const subSlotKey = `${slotKey}[${index}].${escapeIdPart(subKey)}`;
              if (typeof subVal === 'string' && subVal) {
                if (planEdge(subSlotKey, subVal, record.node.dataPath)) {
                  return retained;
                }
              } else if (Array.isArray(subVal)) {
                if (planListItems(subSlotKey, getSafeChildList(subVal))) {
                  return retained;
                }
              }
            }
          }
        }
      }
    }
    return retained;
  }

  /**
   * Rebuilds a node's resolved props from its binder output: child reference
   * properties become live `ComponentNode`s, children this parent no longer
   * references are disposed, and unchanged values keep reference identity so
   * the shallow comparison in `MutableComponentNode.setProps` stays exact.
   */
  private materialize(record: NodeRecord): void {
    if (record.node.disposed) {
      return;
    }
    this.materializeDepth++;
    try {
      this.materializeInner(record);
    } finally {
      this.materializeDepth--;
      this.finishTopLevelUpdate();
    }
  }

  private materializeInner(record: NodeRecord): void {
    const raw = record.lastBinderProps ?? record.binder?.snapshot ?? {};
    const modelProps = record.componentModel?.properties;
    // Prune omitted keys here too in case materialize runs before the binder's
    // onUpdated listener rebuilds lastBinderProps.
    const next: NodeProps = modelProps
      ? pruneOmittedProps(raw, modelProps, record.behavior)
      : {...raw};

    const disposedPlaceholders = new Set<string>();
    if (record.childEdges.size > 0 && this.records.size >= this.maxNodes) {
      const retainedEdges = this.collectRetainedEdgeKeys(record, next, modelProps);
      for (const [edgeKey, child] of record.childEdges) {
        if (!retainedEdges.has(edgeKey)) {
          const {isPlaceholder, componentId} = child;
          this.disposeNode(child);
          record.childEdges.delete(edgeKey);
          if (isPlaceholder) {
            disposedPlaceholders.add(componentId);
          }
        }
      }
    }

    const newEdges = new Map<string, MutableComponentNode>();
    const existingBySlot = new Map<string, number>();
    if (record.childEdges.size > 0) {
      const prefixLen = record.edgeKey.length + 1;
      for (const edgeKey of record.childEdges.keys()) {
        const slotEnd = edgeKey.indexOf('>', prefixLen);
        if (slotEnd !== -1) {
          const slot = edgeKey.slice(prefixLen, slotEnd);
          existingBySlot.set(slot, (existingBySlot.get(slot) ?? 0) + 1);
        }
      }
    }
    const matchedBySlot = new Map<string, number>();
    const canBreakOnCap = (slot: string): boolean =>
      (matchedBySlot.get(slot) ?? 0) >= (existingBySlot.get(slot) ?? 0);
    let truncated = false;

    // Ordinal per (componentId, dataPath) within this rebuild, so repeated
    // references to one component get distinct instance ids.
    const occurrences = new Map<string, number>();
    const resolveChild = (
      slot: string,
      componentId: string,
      dataPath: string,
    ): ComponentNode | undefined => {
      const occurrenceKey = `${escapeIdPart(componentId)}@${escapeIdPart(dataPath)}`;
      const occurrence = (occurrences.get(occurrenceKey) ?? 0) + 1;
      occurrences.set(occurrenceKey, occurrence);
      const edgeKey = `${record.edgeKey}>${slot}>${occurrenceKey}#${occurrence}`;
      const child = this.childNode(componentId, dataPath, edgeKey, record.node, occurrence);
      if (child) {
        if (record.childEdges.has(edgeKey)) {
          matchedBySlot.set(slot, (matchedBySlot.get(slot) ?? 0) + 1);
        }
        newEdges.set(edgeKey, child);
      } else {
        truncated = true;
      }
      return child;
    };

    const resolveList = (
      slotKey: string,
      items: unknown[],
    ): {resolved: unknown[]; any: boolean} => {
      const resolved: unknown[] = [];
      let any = false;
      for (const item of items) {
        const ref = extractChildListItemRef(item, record.node.dataPath);
        if (ref) {
          any = true;
          const child = resolveChild(slotKey, ref.componentId, ref.dataPath);
          if (!child) {
            if (canBreakOnCap(slotKey)) {
              break;
            }
            continue;
          }
          resolved.push(child);
        } else {
          resolved.push(item);
        }
      }
      return {resolved, any};
    };

    for (const [key, ref] of record.refFields) {
      switch (ref.kind) {
        case 'single': {
          const value = next[key];
          if (typeof value === 'string' && value) {
            const child = resolveChild(escapeIdPart(key), value, record.node.dataPath);
            if (child) {
              next[key] = child;
            } else {
              delete next[key];
            }
          }
          break;
        }
        case 'list': {
          const value = next[key];
          if (!Array.isArray(value)) {
            break;
          }
          const safeValue = getSafeChildList(value);
          const slotKey = escapeIdPart(key);
          next[key] = resolveList(slotKey, safeValue).resolved;
          break;
        }
        case 'nested': {
          const value = next[key];
          const slotKey = escapeIdPart(key);
          if (typeof value === 'string' && value) {
            const child = resolveChild(slotKey, value, record.node.dataPath);
            if (child) {
              next[key] = child;
            } else {
              delete next[key];
            }
            break;
          }
          if (!Array.isArray(value)) {
            break;
          }
          const rawProp = modelProps?.[key];
          const fromTemplate = rawProp !== undefined && !Array.isArray(rawProp);
          const safeValue = getSafeChildList(value);
          const origSourceIndices = getCompactedArraySourceIndices(value);
          const nextSourceIndices: number[] | undefined = origSourceIndices ? [] : undefined;
          const resolvedNested: unknown[] = [];
          for (let index = 0; index < safeValue.length; index++) {
            const item = safeValue[index];
            const srcIdx = origSourceIndices ? origSourceIndices[index] : index;
            if (typeof item === 'string' && item) {
              const child = resolveChild(slotKey, item, record.node.dataPath);
              if (!child) {
                if (canBreakOnCap(slotKey)) {
                  break;
                }
                continue;
              }
              resolvedNested.push(child);
              nextSourceIndices?.push(srcIdx);
              continue;
            }
            if (!item || typeof item !== 'object' || Array.isArray(item)) {
              resolvedNested.push(item);
              nextSourceIndices?.push(srcIdx);
              continue;
            }
            const rawEntry = item as Record<string, unknown>;
            if (fromTemplate) {
              if (typeof rawEntry.id === 'string' && typeof rawEntry.basePath === 'string') {
                const child = resolveChild(slotKey, rawEntry.id, rawEntry.basePath);
                if (!child) {
                  if (canBreakOnCap(slotKey)) {
                    break;
                  }
                  continue;
                }
                resolvedNested.push(child);
                nextSourceIndices?.push(srcIdx);
              } else {
                resolvedNested.push(item);
                nextSourceIndices?.push(srcIdx);
              }
              continue;
            }
            const hasNestedKey = Array.from(ref.keys).some(subKey =>
              Object.hasOwn(rawEntry, subKey),
            );
            if (!hasNestedKey) {
              resolvedNested.push(item);
              nextSourceIndices?.push(srcIdx);
              continue;
            }
            const entry = {...rawEntry};
            let resolvedAny = false;
            for (const subKey of ref.keys) {
              const subVal = entry[subKey];
              const subSlotKey = `${slotKey}[${index}].${escapeIdPart(subKey)}`;
              if (typeof subVal === 'string' && subVal) {
                const child = resolveChild(subSlotKey, subVal, record.node.dataPath);
                if (child) {
                  entry[subKey] = child;
                } else {
                  delete entry[subKey];
                }
                resolvedAny = true;
              } else if (Array.isArray(subVal)) {
                const {resolved: mappedSubVal, any: resolvedSubList} = resolveList(
                  subSlotKey,
                  getSafeChildList(subVal),
                );
                if (resolvedSubList) {
                  entry[subKey] = mappedSubVal;
                  resolvedAny = true;
                }
              }
            }
            resolvedNested.push(resolvedAny ? entry : item);
            nextSourceIndices?.push(srcIdx);
          }
          if (nextSourceIndices) {
            setCompactedArraySourceIndices(resolvedNested, nextSourceIndices);
          }
          next[key] = resolvedNested;
          break;
        }
      }
    }

    for (const [edgeKey, child] of record.childEdges) {
      if (!newEdges.has(edgeKey)) {
        const {isPlaceholder, componentId} = child;
        this.disposeNode(child);
        if (isPlaceholder) {
          disposedPlaceholders.add(componentId);
        }
      }
    }
    for (const componentId of disposedPlaceholders) {
      const stillWaiting = [...newEdges.values()].some(
        other => other.isPlaceholder && other.componentId === componentId,
      );
      if (!stillWaiting) {
        const waiting = this.pendingParents.get(componentId);
        if (waiting) {
          waiting.delete(record.node);
          if (waiting.size === 0) {
            this.pendingParents.delete(componentId);
          }
        }
      }
    }
    record.childEdges = newEdges;
    if (!record.node.disposed && this.records.get(record.node) === record) {
      if (truncated) {
        this.truncatedParents.add(record);
      } else {
        this.truncatedParents.delete(record);
      }
    }

    const wrapped =
      record.behavior && record.node.context
        ? (wrapDynamicValues(
            next,
            record.behavior,
            modelProps ?? {},
            record.node.context.dataContext,
          ) as NodeProps)
        : next;

    // peekValue avoids creating a reactive dependency inside materialize.
    const previous = peekValue(record.node.props);
    for (const key of Object.keys(wrapped)) {
      wrapped[key] = stabilize(previous[key], wrapped[key]);
    }
    if (next['accessibility'] !== undefined && next['accessibility'] === next['@accessibility']) {
      // The binder's `accessibility` mirror shares the wrapped `@accessibility`
      // and its writable bindings, which the payload declares only there.
      wrapped['accessibility'] = wrapped['@accessibility'];
    }
    record.node.setProps(wrapped);
  }

  /** Disposes a node and, through parent-scoped ownership, its subtree. */
  private disposeNode(node: MutableComponentNode): void {
    if (node.disposed) {
      return;
    }
    const record = this.records.get(node);
    if (record) {
      this.truncatedParents.delete(record);
      for (const child of record.childEdges.values()) {
        this.disposeNode(child);
      }
      record.childEdges.clear();
      record.binderSub?.unsubscribe();
      record.binderSub = undefined;
      if (this.nodesByEdge.get(record.edgeKey) === node) {
        this.nodesByEdge.delete(record.edgeKey);
      }
      this.records.delete(node);
    }
    const byId = this.nodesByComponentId.get(node.componentId);
    if (byId) {
      byId.delete(node);
      if (byId.size === 0) {
        this.nodesByComponentId.delete(node.componentId);
      }
    }
    for (const [componentId, waiting] of this.pendingParents) {
      waiting.delete(node);
      if (waiting.size === 0) {
        this.pendingParents.delete(componentId);
      }
    }
    if (node.state === 'cyclic') {
      // The cyclic edge is gone; a payload that reintroduces it should report.
      this.clearDispatched(node.componentId, node.dataPath);
    }
    node.dispose();
  }
}

/**
 * Escapes the characters that carry meaning in composed instance ids and
 * edge keys (`~`, `#`, `[`, `]`, `>`, `@`), so a component id, data path, or
 * property name containing them cannot collide with the composed form of a
 * different tuple. Parts without these characters are unchanged.
 */
const ID_PART_ESCAPES: Record<string, string> = {
  '~': '~0',
  '#': '~1',
  '[': '~2',
  ']': '~3',
  '>': '~4',
  '@': '~5',
};

function extractChildListItemRef(
  item: unknown,
  defaultDataPath: string,
): {componentId: string; dataPath: string} | undefined {
  if (typeof item === 'string' && item) {
    return {componentId: item, dataPath: defaultDataPath};
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const entry = item as Record<string, unknown>;
    if (typeof entry.id === 'string' && typeof entry.basePath === 'string') {
      return {componentId: entry.id, dataPath: entry.basePath};
    }
    if (typeof entry.componentId === 'string' && entry.componentId) {
      return {componentId: entry.componentId, dataPath: defaultDataPath};
    }
  }
  return undefined;
}

// A single pass, so no replacement can see the output of an earlier one.
function escapeIdPart(part: string): string {
  return part.replace(/[~#[\]>@]/g, match => ID_PART_ESCAPES[match]);
}

function instanceIdFor(componentId: string, dataPath: string, occurrence: number): string {
  const trimmed = dataPath.replace(/\/+$/, '') || ROOT_DATA_PATH;
  const base =
    dataPath === ROOT_DATA_PATH
      ? escapeIdPart(componentId)
      : `${escapeIdPart(componentId)}-[${escapeIdPart(trimmed)}]`;
  return occurrence > 1 ? `${base}#${occurrence}` : base;
}

/**
 * Converts every position the schema classifies as DYNAMIC into a
 * `ResolvedBinding`: the binder's resolved value as the snapshot, plus a
 * write capability iff the payload gave the value as a `{"path": ...}`
 * binding, writing through the component's scoped data context. The binder's
 * synthesized `set<Prop>` siblings are dropped: they silently swallow writes
 * to literal-valued properties, whereas a read-only `ResolvedBinding` has no `set`,
 * making such writes a type error.
 */
function wrapDynamicValues(
  value: unknown,
  behavior: BehaviorNode,
  raw: unknown,
  dataContext: DataContext,
): unknown {
  if (isComponentNode(value)) {
    return value;
  }
  switch (behavior.type) {
    case 'DYNAMIC': {
      const bindingKey = dataContext.atLeastV10 ? '@path' : 'path';
      const rawRecord =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : undefined;
      const path =
        rawRecord && typeof rawRecord[bindingKey] === 'string' && !('componentId' in rawRecord)
          ? (rawRecord[bindingKey] as string)
          : undefined;
      if (path === undefined) {
        return new ResolvedBinding(value);
      }
      return new WritableBinding(value, newValue => dataContext.set(path, newValue), path);
    }
    case 'ARRAY': {
      if (!Array.isArray(value)) {
        return value;
      }
      const rawItems = Array.isArray(raw) ? raw : [];
      const sourceIndices = getCompactedArraySourceIndices(value);
      return value.map((item, index) =>
        wrapDynamicValues(
          item,
          behavior.element,
          rawItems[sourceIndices ? sourceIndices[index] : index],
          dataContext,
        ),
      );
    }
    case 'OBJECT': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return value;
      }
      const rawRecord =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const setterNames = new Set<string>();
      for (const [key, childBehavior] of Object.entries(behavior.shape)) {
        if (childBehavior.type === 'DYNAMIC') {
          setterNames.add(`set${key.charAt(0).toUpperCase()}${key.slice(1)}`);
        }
      }
      if (behavior.catchall?.type === 'DYNAMIC') {
        for (const key of Object.keys(rawRecord)) {
          if (!Object.hasOwn(behavior.shape, key) && key.length > 0) {
            const setterName = `set${key.charAt(0).toUpperCase()}${key.slice(1)}`;
            if (!Object.hasOwn(rawRecord, setterName)) {
              setterNames.add(setterName);
            }
          }
        }
      }
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        if (setterNames.has(key)) {
          continue;
        }
        const childBehavior = Object.hasOwn(behavior.shape, key)
          ? behavior.shape[key]
          : (behavior.catchall ?? {type: 'STATIC'});
        out[key] = wrapDynamicValues(item, childBehavior, rawRecord[key], dataContext);
      }
      // The binder guarantees every dynamic property a setter even when the
      // payload omits it. Represent an omitted one as a read-only binding of
      // undefined, at every nesting level, so consumers synthesizing setters
      // from bindings keep that guarantee.
      for (const [key, childBehavior] of Object.entries(behavior.shape)) {
        if (childBehavior.type === 'DYNAMIC' && !Object.hasOwn(out, key)) {
          out[key] = new ResolvedBinding(undefined);
        }
      }
      return out;
    }
    default:
      return value;
  }
}

/**
 * Returns `prev` whenever `next` is structurally identical to it, so
 * unchanged props keep reference identity across rebuilds. Child
 * `ComponentNode`s and action closures compare by identity, and
 * `ResolvedBinding`s by `sameBinding`.
 */
function stabilize(prev: unknown, next: unknown): unknown {
  if (Object.is(prev, next)) {
    return next;
  }
  if (prev instanceof ResolvedBinding && next instanceof ResolvedBinding) {
    return sameBinding(prev, next) ? prev : next;
  }
  if (isComponentNode(prev) || isComponentNode(next)) {
    return next;
  }
  if (Array.isArray(prev) && Array.isArray(next) && prev.length === next.length) {
    let allSame = true;
    const out = next.map((item, i) => {
      const stabilized = stabilize(prev[i], item);
      if (!Object.is(stabilized, prev[i])) {
        allSame = false;
      }
      return stabilized;
    });
    return allSame ? prev : out;
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    const prevKeys = Object.keys(prev);
    const nextKeys = Object.keys(next);
    if (prevKeys.length === nextKeys.length) {
      let allSame = true;
      const out: Record<string, unknown> = {};
      for (const key of nextKeys) {
        const stabilized = stabilize(prev[key], next[key]);
        out[key] = stabilized;
        if (!Object.hasOwn(prev, key) || !Object.is(stabilized, prev[key])) {
          allSame = false;
        }
      }
      return allSame ? prev : out;
    }
  }
  return next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isComponentNode(value)) {
    return false;
  }
  // Maps, Dates, and class instances have no own enumerable keys to compare,
  // so key-wise stabilization would wrongly report them unchanged; treat any
  // non-literal object as always-changed instead.
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const VALIDATION_STATE_KEYS = new Set(['isValid', 'validationErrors', 'validationResults']);

/**
 * Returns a copy of `resolved` containing only properties still present on
 * `rawProps`, plus binder-synthesized dynamic setters, validation state for
 * active `CHECKABLE` fields at each object schema level, and the binder's
 * `accessibility` mirror of a kept `@accessibility`.
 */
function pruneOmittedProps(
  resolved: Record<string, unknown>,
  rawProps: Record<string, unknown>,
  behavior?: BehaviorNode,
): Record<string, unknown> {
  const shape = behavior?.type === 'OBJECT' ? behavior.shape : undefined;
  const catchall = behavior?.type === 'OBJECT' ? behavior.catchall : undefined;
  let hasActiveCheckable = false;
  const dynamicSetterNames = new Set<string>();
  if (shape) {
    for (const [key, childBehavior] of Object.entries(shape)) {
      if (childBehavior.type === 'DYNAMIC') {
        dynamicSetterNames.add(`set${key.charAt(0).toUpperCase()}${key.slice(1)}`);
      } else if (
        childBehavior.type === 'CHECKABLE' &&
        Object.hasOwn(rawProps, key) &&
        rawProps[key] !== undefined &&
        rawProps[key] !== null
      ) {
        hasActiveCheckable = true;
      }
    }
  }
  if (catchall) {
    for (const key of Object.keys(rawProps)) {
      if (shape && Object.hasOwn(shape, key)) {
        continue;
      }
      if (catchall.type === 'DYNAMIC' && key.length > 0) {
        dynamicSetterNames.add(`set${key.charAt(0).toUpperCase()}${key.slice(1)}`);
      } else if (
        catchall.type === 'CHECKABLE' &&
        rawProps[key] !== undefined &&
        rawProps[key] !== null
      ) {
        hasActiveCheckable = true;
      }
    }
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(resolved)) {
    if (!Object.hasOwn(rawProps, key)) {
      if (dynamicSetterNames.has(key) || (hasActiveCheckable && VALIDATION_STATE_KEYS.has(key))) {
        out[key] = val;
      }
      continue;
    }
    const childBehavior = shape && Object.hasOwn(shape, key) ? shape[key] : catchall;
    out[key] = pruneOmittedValue(val, rawProps[key], childBehavior);
  }
  // `GenericBinder` mirrors `@accessibility` onto `accessibility` when the
  // component declares no custom `accessibility`. The payload carries only
  // `@accessibility`, so keep the mirror wherever its source is kept.
  if (
    Object.hasOwn(resolved, 'accessibility') &&
    !Object.hasOwn(rawProps, 'accessibility') &&
    Object.hasOwn(out, '@accessibility')
  ) {
    out['accessibility'] = out['@accessibility'];
  }
  return out;
}

function pruneOmittedValue(resolved: unknown, rawValue: unknown, behavior?: BehaviorNode): unknown {
  if (rawValue === undefined || rawValue === null) {
    return rawValue;
  }
  if (behavior?.type === 'STRUCTURAL' && Array.isArray(rawValue)) {
    if (Array.isArray(resolved)) {
      const sourceIndices = getCompactedArraySourceIndices(resolved);
      const pruned = resolved
        .slice(0, rawValue.length)
        .map((item, index) =>
          pruneOmittedValue(item, rawValue[sourceIndices ? sourceIndices[index] : index]),
        );
      if (sourceIndices) {
        copyCompactedArraySourceIndices(resolved, pruned);
      }
      return pruned;
    }
    return [...rawValue];
  }
  if (
    (!behavior || behavior.type === 'OBJECT' || behavior.type === 'STATIC') &&
    isPlainObject(resolved) &&
    isPlainObject(rawValue)
  ) {
    return pruneOmittedProps(resolved, rawValue, behavior);
  }
  if (
    (!behavior || behavior.type === 'ARRAY' || behavior.type === 'STATIC') &&
    Array.isArray(resolved) &&
    Array.isArray(rawValue)
  ) {
    const elementBehavior = behavior?.type === 'ARRAY' ? behavior.element : undefined;
    const sourceIndices = getCompactedArraySourceIndices(resolved);
    const pruned = resolved
      .slice(0, rawValue.length)
      .map((item, index) =>
        pruneOmittedValue(
          item,
          rawValue[sourceIndices ? sourceIndices[index] : index],
          elementBehavior,
        ),
      );
    if (sourceIndices) {
      copyCompactedArraySourceIndices(resolved, pruned);
    }
    return pruned;
  }
  return resolved;
}
