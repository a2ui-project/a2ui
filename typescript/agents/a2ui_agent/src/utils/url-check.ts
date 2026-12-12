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
 * Checks the URLs in a payload against a URL security policy before the agent sends it.
 */

import {
  AgentToRendererMessage,
  applyUrlSecurityPolicy,
  BASIC_CATALOG_URL_PROPERTIES,
  BehaviorNode,
  CatalogApi,
  ComponentApi,
  DataModel,
  isAtLeastVersion,
  PermissiveUrlSecurityPolicy,
  redactUrl,
  RELAXED_PATH_PATTERN,
  scrapeSchemaBehavior,
  UrlCheckInfo,
  UrlContext,
  UrlContextAnnotation,
  UrlPropertyMap,
  UrlSecurityPolicy,
} from '../internal/web-core.js';

/** Options for `checkPayloadUrls`. */
export interface PayloadUrlCheckOptions {
  /**
   * The policy to check URLs against: the policy the renderer is configured with, or a
   * stricter one. Defaults to `PermissiveUrlSecurityPolicy`, which applies only the built-in
   * baseline checks.
   */
  policy?: UrlSecurityPolicy;
  /**
   * What to do with a blocked URL. `'report'`, the default, lists it and leaves the messages
   * as they are. `'strip'` also replaces the URL with an empty string in a copy of the message
   * holding it (or deletes optional `theme` keys so `format: "uri"` validation still passes): the
   * component's value, or, for a bound URL, the value where the payload sets it. Because
   * `openUrl.args.url` is required with `format: "uri"`, stripping it to `''` cannot pass strict
   * schema validation; drop or retry messages with blocked `openUrl` calls.
   */
  onBlocked?: 'report' | 'strip';
}

/** A URL that the policy blocked, as `checkPayloadUrls` reports it. */
export interface BlockedPayloadUrl {
  /**
   * Index of the message holding the URL in the payload: the component's message for a literal,
   * or, for a URL bound from the data model, the message that set the value.
   */
  readonly messageIndex: number;
  /** The surface the URL appears on. */
  readonly surfaceId: string;
  /** The catalog of the component or theme holding the URL, when known. */
  readonly catalogId?: string;
  /** The component holding the URL; absent for the surface theme. */
  readonly componentId?: string;
  /** The type of the component holding the URL, such as `'Image'`. */
  readonly componentType?: string;
  /**
   * The property holding the URL, as a path with `[]` for list items, such as `'url'`,
   * `'items[].imageUrl'`, or `'theme.iconUrl'`.
   */
  readonly propertyName: string;
  /** How the renderer uses the URL. */
  readonly context: UrlContext;
  /**
   * The URL with its path, query, fragment, user info, and `data:` payload removed, any of
   * which may carry data the URL was meant to leak. Safe to log.
   */
  readonly redactedUrl: string;
  /** The data model path the property is bound to, when the URL comes from the data model. */
  readonly dataPath?: string;
  /**
   * The function the URL is passed to, such as `'openUrl'` for a literal `openUrl` URL in an
   * action.
   */
  readonly functionName?: string;
}

/** The result of `checkPayloadUrls`. */
export interface PayloadUrlCheckResult {
  /**
   * The messages to send. With `onBlocked: 'report'`, or when nothing is blocked, these are
   * the payload's own message objects. With `onBlocked: 'strip'`, the messages that held a
   * blocked URL are copies with each blocked value replaced by an empty string.
   */
  readonly messages: AgentToRendererMessage[];
  /** Every blocked URL, in payload order. Empty when every URL passes. */
  readonly blocked: BlockedPayloadUrl[];
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A data model write the renderer accepted. */
interface DataWrite {
  readonly messageIndex: number;
  /** The data model path the write replaced, as segments. */
  readonly segments: readonly string[];
  /** Path from the message object to the written value. */
  readonly source: readonly (string | number)[];
}

/** A URL property of a live component that is bound to the data model. */
interface BoundUrl {
  /** Creation order, which is the order rechecks report in. */
  readonly seq: number;
  readonly segments: readonly string[];
  readonly dataPath: string;
  readonly path: readonly (string | number)[];
  readonly context: UrlContext;
  readonly found: Omit<
    BlockedPayloadUrl,
    'context' | 'redactedUrl' | 'messageIndex' | 'propertyName'
  >;
}

/** What the payload has told the renderer about one surface so far. */
interface SurfaceState {
  /**
   * Whether the payload only updates the surface: it was created by an earlier payload, or the
   * payload creates it later, in which case the renderer rejects the updates before it.
   */
  readonly implicit?: boolean;
  readonly catalogId?: string;
  readonly templateIds?: ReadonlySet<string>;
  readonly dataModel: DataModel;
  /** The accepted writes, indexed by data model path. */
  readonly writes: WriteIndex;
  /** The bound URL properties of each live component, by component ID. */
  readonly bindings: Map<string, BoundUrl[]>;
  /** The same bindings, indexed by data model path. */
  readonly bindingIndex: BindingNode;
  /** Last known component type and catalog ID per component ID, for partial updates. */
  readonly components: Map<string, {readonly type: string; readonly catalogId?: string}>;
}

/** A node of a trie of bindings keyed by data model path segments. */
interface BindingNode {
  readonly children: Map<string, BindingNode>;
  readonly bound: Set<BoundUrl>;
}

function newBindingNode(): BindingNode {
  return {children: new Map(), bound: new Set()};
}

function addBinding(root: BindingNode, bound: BoundUrl): void {
  let node = root;
  for (const segment of bound.segments) {
    let child = node.children.get(segment);
    if (child === undefined) {
      child = newBindingNode();
      node.children.set(segment, child);
    }
    node = child;
  }
  node.bound.add(bound);
}

function removeBinding(root: BindingNode, bound: BoundUrl): void {
  let node: BindingNode | undefined = root;
  for (const segment of bound.segments) {
    node = node.children.get(segment);
    if (node === undefined) return;
  }
  node.bound.delete(bound);
}

/**
 * The bindings a write to `segments` can change: those at the path or above it, and those
 * below it. Returned in creation order.
 */
function bindingsAffectedBy(root: BindingNode, segments: readonly string[]): BoundUrl[] {
  const found: BoundUrl[] = [];
  let node: BindingNode | undefined = root;
  for (const segment of segments) {
    found.push(...node.bound);
    node = node.children.get(segment);
    if (node === undefined) break;
  }
  if (node !== undefined) {
    const stack = [node];
    while (stack.length > 0) {
      const next = stack.pop()!;
      found.push(...next.bound);
      stack.push(...next.children.values());
    }
  }
  return found.sort((a, b) => a.seq - b.seq);
}

/** A value to replace in a message copy. */
interface StripTarget {
  readonly messageIndex: number;
  /** Path from the message object to the value. */
  readonly path: readonly (string | number)[];
  /** Delete the key instead of writing `''` (for optional `format: "uri"` fields like `theme`). */
  readonly deleteKey?: boolean;
}

type ObjectBehavior = Extract<BehaviorNode, {type: 'OBJECT'}>;

/**
 * Checks the URLs in a payload against a URL security policy, the way a renderer would,
 * before the agent sends it.
 *
 * The renderer applies its own policy whatever the agent does, so the check is an optional,
 * earlier line: it lets an agent log, drop, or retry a response from a model that was
 * prompted into putting data into a URL, before the payload leaves the agent.
 *
 * Which properties hold URLs comes from the catalogs: a property marked with
 * `x-a2ui-url-context` (written by `mediaUrl()` and its kin), the built-in list for the
 * basic catalogs' `Image`, `Video`, and `AudioPlayer`, and the policy's `urlProperties` map,
 * which wins over the catalog. The basic catalogs' `theme.iconUrl` is checked as `media`, and
 * the literal URL of an `openUrl` call (such as a button action) as `navigation`.
 *
 * The messages are replayed in order, as the renderer applies them, and each value is checked
 * as the renderer resolves it:
 *
 * - A literal string is checked when its component arrives.
 * - A data binding is checked against the data the payload's `createSurface.dataModel` and
 *   `updateDataModel` messages have set at that point, and again after each later update
 *   that changes the bound value. A relative binding resolves against the data model root,
 *   except in a component that a list template of the payload uses.
 * - A binding inside a list template, a binding to a value the payload doesn't set, and a
 *   function call such as `formatString` can't be resolved without the renderer's state, so
 *   they are not checked here; the renderer checks them.
 *
 * Each component is checked against the catalog the renderer uses for it: in v1.0, the
 * catalog the component names in `@catalogId`; otherwise its surface's catalog, from the
 * payload's `createSurface`, or, for a surface the payload only updates, the first catalog
 * that defines the component's type. When `catalogs` doesn't hold the named catalog, no other
 * catalog's schema is used: only the properties that the built-in list or the policy's
 * `urlProperties` name for that catalog ID are checked.
 *
 * The data is replayed on the renderer's `DataModel`, so an update the renderer rejects, such
 * as one through `__proto__`, changes nothing here either. Messages the renderer rejects are
 * skipped too: a second `createSurface` for a surface, and messages for a surface after its
 * `deleteSurface`. A `createSurface` that follows other messages for its surface is checked:
 * when the surface is new, the renderer rejects those messages and applies it.
 *
 * @param catalogs The active catalogs.
 * @param payload One message, or an iterable of messages, as parsed JSON objects. Messages
 *     that are not v0.9 or v1.0 surface messages are passed through unchecked.
 * @param options The policy and what to do with blocked URLs.
 * @return The messages to send and the blocked URLs.
 * @throws {TypeError} If `options.onBlocked` is not `'report'` or `'strip'`.
 */
export function checkPayloadUrls(
  catalogs: CatalogApi[],
  payload: unknown,
  options: PayloadUrlCheckOptions = {},
): PayloadUrlCheckResult {
  const onBlocked = options.onBlocked ?? 'report';
  if (onBlocked !== 'report' && onBlocked !== 'strip') {
    throw new TypeError(`onBlocked must be 'report' or 'strip', not ${JSON.stringify(onBlocked)}.`);
  }
  const policy = options.policy ?? new PermissiveUrlSecurityPolicy();
  const messages = toMessageList(payload);
  const templateChildren = collectTemplateChildren(messages, catalogs);
  const surfaces = new Map<string, SurfaceState>();
  const deleted = new Set<string>();
  const epochs = new Map<string, number>();
  const behaviorCache = new Map<string, ObjectBehavior | null>();
  const blocked: BlockedPayloadUrl[] = [];
  const strip: StripTarget[] = [];
  const reported = new Set<string>();
  let nextBindingSeq = 0;

  const checkString = (
    url: string,
    context: UrlContext,
    found: Omit<BlockedPayloadUrl, 'context' | 'redactedUrl'>,
    location: readonly (string | number)[],
    deleteKey?: boolean,
  ) => {
    // The renderer's `openUrl` tells the policy only the function and the surface.
    const info: UrlCheckInfo =
      found.functionName !== undefined
        ? {surfaceId: found.surfaceId, functionName: found.functionName}
        : {
            surfaceId: found.surfaceId,
            catalogId: found.catalogId,
            componentType: found.componentType,
            componentId: found.componentId,
            propertyName: found.propertyName,
          };
    if (applyUrlSecurityPolicy(policy, url, context, info) !== undefined) return;
    const key = JSON.stringify([
      found.messageIndex,
      location,
      found.componentId ?? null,
      found.propertyName,
    ]);
    if (reported.has(key)) return;
    reported.add(key);
    blocked.push({...found, context, redactedUrl: redactUrl(url)});
    strip.push({messageIndex: found.messageIndex, path: location, deleteKey});
  };

  const checkLiteralUrls = (
    value: unknown,
    context: UrlContext,
    path: readonly (string | number)[],
    foundBase: Omit<BlockedPayloadUrl, 'context' | 'redactedUrl' | 'propertyName'>,
    location: readonly (string | number)[],
  ) => {
    if (typeof value === 'string') {
      checkString(value, context, {...foundBase, propertyName: propertyNameOf(path)}, location);
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        checkLiteralUrls(item, context, [...path, index], foundBase, [...location, index]);
      });
    }
  };

  const checkBoundValue = (
    surface: SurfaceState,
    bound: BoundUrl,
    value: unknown,
    indices: readonly number[],
  ) => {
    if (typeof value === 'string') {
      const fullSegments = [...bound.segments, ...indices.map(String)];
      const write = lastWriteTo(surface.writes, fullSegments);
      if (write === undefined) return;
      checkString(
        value,
        bound.context,
        {
          ...bound.found,
          messageIndex: write.messageIndex,
          propertyName: propertyNameOf([...bound.path, ...indices]),
          dataPath: bound.dataPath,
        },
        [...write.source, ...fullSegments.slice(write.segments.length)],
      );
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => {
        checkBoundValue(surface, bound, item, [...indices, index]);
      });
    }
  };

  const checkBound = (surface: SurfaceState, bound: BoundUrl) => {
    checkBoundValue(surface, bound, readData(surface.dataModel, bound.dataPath), []);
  };

  /**
   * Rechecks a bound value after a write to `segments`. A write to list items below the binding
   * changes only those items, so only they are read again; the rest were checked before.
   */
  const checkWrittenPart = (
    surface: SurfaceState,
    bound: BoundUrl,
    segments: readonly string[],
  ) => {
    const below = segments.slice(bound.segments.length);
    if (below.length === 0 || !below.every(segment => /^\d+$/.test(segment))) {
      checkBound(surface, bound);
      return;
    }
    let value = readData(surface.dataModel, bound.dataPath);
    for (const segment of below) {
      if (!Array.isArray(value)) return;
      value = value[Number(segment)];
    }
    checkBoundValue(surface, bound, value, below.map(Number));
  };

  const liveSurface = (surfaceId: string): SurfaceState | undefined => {
    let surface = surfaces.get(surfaceId);
    if (surface === undefined && !deleted.has(surfaceId)) {
      // A surface an earlier payload created: its catalog and data are unknown here.
      surface = {
        implicit: true,
        templateIds: templateChildren.get(
          surfaceLifetimeKey(surfaceId, epochs.get(surfaceId) ?? 0),
        ),
        dataModel: new DataModel(),
        writes: newWriteIndex(),
        bindings: new Map(),
        bindingIndex: newBindingNode(),
        components: new Map(),
      };
      surfaces.set(surfaceId, surface);
    }
    return surface;
  };

  /** Checks the URL properties a component's catalog, the built-in list, or the policy marks. */
  const checkMarkedUrls = (
    component: JsonObject,
    componentId: string | undefined,
    type: string,
    catalogId: string,
    catalog: CatalogApi | undefined,
    where: {
      surfaceId: string;
      surface: SurfaceState;
      messageIndex: number;
      atLeastV10: boolean;
      location: readonly (string | number)[];
    },
  ) => {
    const {surfaceId, surface, messageIndex, atLeastV10} = where;
    const cacheKey = JSON.stringify([catalogId, type]);
    if (!behaviorCache.has(cacheKey)) {
      behaviorCache.set(
        cacheKey,
        urlBehaviorOf(catalogId, catalog?.components.get(type), type, policy.urlProperties),
      );
    }
    const behavior = behaviorCache.get(cacheKey);
    if (!behavior) return;
    const isTemplateChild =
      componentId !== undefined && surface.templateIds?.has(componentId) === true;
    const bindings: BoundUrl[] = [];
    const visitValue = (
      value: unknown,
      context: UrlContext,
      path: readonly (string | number)[],
      canBind: boolean,
      location: readonly (string | number)[],
    ) => {
      if (Array.isArray(value)) {
        value.forEach((item, index) => {
          visitValue(item, context, [...path, index], canBind, [...location, index]);
        });
        return;
      }
      const foundBase = {surfaceId, catalogId, componentId, componentType: type};
      const bindingPath = canBind ? bindingPathOf(value, atLeastV10) : undefined;
      if (bindingPath === undefined) {
        checkLiteralUrls(value, context, path, {...foundBase, messageIndex}, location);
        return;
      }
      if (!bindingPath.startsWith('/') && isTemplateChild) return;
      const dataPath = bindingPath.startsWith('/') ? bindingPath : `/${bindingPath}`;
      const bound: BoundUrl = {
        seq: nextBindingSeq++,
        segments: pathSegments(dataPath),
        dataPath,
        path,
        context,
        found: foundBase,
      };
      bindings.push(bound);
      checkBound(surface, bound);
    };
    walkUrls(behavior, component, [], true, (value, context, path, canBind) => {
      visitValue(value, context, path, canBind, [...where.location, ...path]);
    });
    if (componentId !== undefined && bindings.length > 0) {
      surface.bindings.set(componentId, bindings);
      for (const bound of bindings) addBinding(surface.bindingIndex, bound);
    }
  };

  const checkComponents = (
    list: unknown,
    surfaceId: string,
    surface: SurfaceState,
    messageIndex: number,
    atLeastV10: boolean,
    listPath: readonly (string | number)[],
  ) => {
    if (!Array.isArray(list)) return;
    list.forEach((component, listIndex) => {
      if (!isJsonObject(component)) return;
      const componentId = typeof component['id'] === 'string' ? component['id'] : undefined;
      if (componentId !== undefined) {
        for (const old of surface.bindings.get(componentId) ?? []) {
          removeBinding(surface.bindingIndex, old);
        }
        surface.bindings.delete(componentId);
      }
      const prev = componentId !== undefined ? surface.components.get(componentId) : undefined;
      const rawType =
        typeof component['component'] === 'string' && component['component']
          ? component['component']
          : undefined;
      const type = rawType ?? prev?.type;
      let catalogId: string | undefined;
      if (typeof type === 'string') {
        const namedId = atLeastV10
          ? componentCatalogId(component, catalogs, surface.catalogId, type)
          : undefined;
        const keepPrevCatalog =
          !atLeastV10 && prev !== undefined && (rawType === undefined || rawType === prev.type);
        const effectiveId =
          namedId ?? (keepPrevCatalog ? prev.catalogId : undefined) ?? surface.catalogId;
        const catalog = findCatalog(catalogs, effectiveId, type);
        if (catalog !== undefined) {
          catalogId = catalog.id;
        } else if (effectiveId !== undefined && !catalogs.some(c => c.id === effectiveId)) {
          // The component's catalog isn't one the agent holds. Its schema is unknown, so only the
          // properties the built-in list or the policy's `urlProperties` name for it are checked.
          catalogId = effectiveId;
        }
        if (componentId !== undefined) {
          surface.components.set(componentId, {type, catalogId});
        }
        if (catalogId !== undefined) {
          checkMarkedUrls(component, componentId, type, catalogId, catalog, {
            surfaceId,
            surface,
            messageIndex,
            atLeastV10,
            location: [...listPath, listIndex],
          });
        }
      }
      // The renderer checks the URL of an `openUrl` call, such as a button action, as
      // `navigation` when the call runs.
      for (const {url, path} of openUrlLiterals(component)) {
        checkString(
          url,
          'navigation',
          {
            messageIndex,
            surfaceId,
            catalogId,
            componentId,
            componentType: type,
            propertyName: propertyNameOf(path),
            functionName: 'openUrl',
          },
          [...listPath, listIndex, ...path],
        );
      }
    });
  };

  messages.forEach((message, messageIndex) => {
    if (!isJsonObject(message)) return;
    const atLeastV10 = isV10OrLater(message['version']);

    const create = message['createSurface'];
    if (isJsonObject(create) && typeof create['surfaceId'] === 'string') {
      const surfaceId = create['surfaceId'];
      const existing = surfaces.get(surfaceId);
      if (existing !== undefined && !existing.implicit) return; // The renderer rejects it.
      if (existing !== undefined) {
        // Messages for the surface came first. For a new surface the renderer rejected them and
        // applies this message; for one an earlier payload created, it rejects this one and keeps
        // the components those messages set. The check follows both readings: it checks this
        // message as a new surface and keeps rechecking the earlier components' bindings.
        epochs.set(surfaceId, (epochs.get(surfaceId) ?? 0) + 1);
      }
      deleted.delete(surfaceId);
      const surface: SurfaceState = {
        catalogId: typeof create['catalogId'] === 'string' ? create['catalogId'] : undefined,
        templateIds: templateChildren.get(
          surfaceLifetimeKey(surfaceId, epochs.get(surfaceId) ?? 0),
        ),
        // The data the earlier messages set stays, for the reading where they apply.
        dataModel: existing?.dataModel ?? new DataModel(),
        writes: existing?.writes ?? newWriteIndex(),
        bindings: new Map(),
        bindingIndex: newBindingNode(),
        components: new Map(existing?.components),
      };
      surfaces.set(surfaceId, surface);
      for (const [componentId, bindings] of existing?.bindings ?? []) {
        surface.bindings.set(componentId, bindings);
        for (const bound of bindings) addBinding(surface.bindingIndex, bound);
      }
      if (isJsonObject(create['dataModel'])) {
        applyInitialData(surface, create['dataModel'], messageIndex);
      }
      const theme = create['theme'];
      if (isJsonObject(theme) && surface.catalogId !== undefined) {
        const themeCatalog = catalogs.find(c => c.id === surface.catalogId);
        const themeBehavior = themeCatalog?.themeSchema
          ? scrapeSchemaBehavior(themeCatalog.themeSchema)
          : undefined;
        const themeShape = themeBehavior?.type === 'OBJECT' ? themeBehavior.shape : {};
        const keys = new Set(Object.keys(themeShape));
        if (isBasicCatalog(surface.catalogId)) keys.add('iconUrl');
        for (const key of keys) {
          const marked = Object.hasOwn(themeShape, key)
            ? urlContextOfNode(themeShape[key])
            : undefined;
          const context =
            marked === 'none'
              ? undefined
              : (marked ??
                (key === 'iconUrl' && isBasicCatalog(surface.catalogId) ? 'media' : undefined));
          if (!context || typeof theme[key] !== 'string') continue;
          checkString(
            theme[key],
            context,
            {messageIndex, surfaceId, catalogId: surface.catalogId, propertyName: `theme.${key}`},
            ['createSurface', 'theme', key],
            true,
          );
        }
      }
      checkComponents(create['components'], surfaceId, surface, messageIndex, atLeastV10, [
        'createSurface',
        'components',
      ]);
      return;
    }

    const update = message['updateComponents'];
    if (isJsonObject(update) && typeof update['surfaceId'] === 'string') {
      const surface = liveSurface(update['surfaceId']);
      if (surface === undefined) return;
      checkComponents(
        update['components'],
        update['surfaceId'],
        surface,
        messageIndex,
        atLeastV10,
        ['updateComponents', 'components'],
      );
      return;
    }

    const data = message['updateDataModel'];
    if (isJsonObject(data) && typeof data['surfaceId'] === 'string') {
      const surface = liveSurface(data['surfaceId']);
      if (surface === undefined) return;
      const write = applyDataUpdate(surface, data['path'], data['value'], messageIndex);
      if (write === undefined) return;
      for (const bound of bindingsAffectedBy(surface.bindingIndex, write.segments)) {
        checkWrittenPart(surface, bound, write.segments);
      }
      return;
    }

    const remove = message['deleteSurface'];
    if (isJsonObject(remove) && typeof remove['surfaceId'] === 'string') {
      const surfaceId = remove['surfaceId'];
      surfaces.delete(surfaceId);
      deleted.add(surfaceId);
      epochs.set(surfaceId, (epochs.get(surfaceId) ?? 0) + 1);
    }
  });

  if (onBlocked !== 'strip' || strip.length === 0) {
    return {messages: messages as AgentToRendererMessage[], blocked};
  }
  const copies = new Map<number, JsonObject>();
  for (const {messageIndex, path, deleteKey} of strip) {
    let copy = copies.get(messageIndex);
    if (copy === undefined) {
      copy = structuredClone(messages[messageIndex]) as JsonObject;
      copies.set(messageIndex, copy);
    }
    if (deleteKey) removeAt(copy, path);
    else replaceAt(copy, path, '');
  }
  return {
    messages: messages.map((m, i) => copies.get(i) ?? m) as AgentToRendererMessage[],
    blocked,
  };
}

function toMessageList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (
    payload !== null &&
    typeof payload === 'object' &&
    Symbol.iterator in payload &&
    typeof (payload as Iterable<unknown>)[Symbol.iterator] === 'function'
  ) {
    return [...(payload as Iterable<unknown>)];
  }
  return [payload];
}

function surfaceLifetimeKey(surfaceId: string, epoch: number): string {
  return JSON.stringify([surfaceId, epoch]);
}

/**
 * Returns, for each surface lifetime, the IDs of the components that a list template in the
 * payload uses: the `componentId` of a template (`{componentId, path}`) in a position the
 * component's schema declares as a child list. Surfaces are followed through `createSurface`
 * and `deleteSurface` as in the check, so deleted surfaces are skipped, each lifetime stays
 * isolated, and each component is read with its own catalog's schema.
 */
function collectTemplateChildren(
  messages: readonly unknown[],
  catalogs: CatalogApi[],
): Map<string, Set<string>> {
  const templateRoots = new Map<string, Set<string>>();
  const directRefs = new Map<string, Set<string>>();
  const childEdges = new Map<string, Map<string, Set<string>>>();
  const surfaceCatalogs = new Map<string, string | undefined>();
  const live = new Set<string>();
  const created = new Set<string>();
  const deleted = new Set<string>();
  const epochs = new Map<string, number>();
  const trees = new Map<string, BehaviorNode | undefined>();
  for (const message of messages) {
    if (!isJsonObject(message)) continue;
    const atLeastV10 = isV10OrLater(message['version']);
    const create = message['createSurface'];
    const update = message['updateComponents'];
    const data = message['updateDataModel'];
    const remove = message['deleteSurface'];
    let body: JsonObject;
    if (isJsonObject(create) && typeof create['surfaceId'] === 'string') {
      const surfaceId = create['surfaceId'];
      if (created.has(surfaceId)) continue;
      // Earlier messages for the surface start a lifetime this message replaces, as in the check.
      if (live.has(surfaceId)) epochs.set(surfaceId, (epochs.get(surfaceId) ?? 0) + 1);
      deleted.delete(surfaceId);
      live.add(surfaceId);
      created.add(surfaceId);
      surfaceCatalogs.set(
        surfaceId,
        typeof create['catalogId'] === 'string' ? create['catalogId'] : undefined,
      );
      body = create;
    } else if (isJsonObject(update) && typeof update['surfaceId'] === 'string') {
      const surfaceId = update['surfaceId'];
      if (deleted.has(surfaceId)) continue;
      live.add(surfaceId);
      body = update;
    } else if (isJsonObject(data) && typeof data['surfaceId'] === 'string') {
      const surfaceId = data['surfaceId'];
      if (!deleted.has(surfaceId)) live.add(surfaceId);
      continue;
    } else if (isJsonObject(remove) && typeof remove['surfaceId'] === 'string') {
      const surfaceId = remove['surfaceId'];
      live.delete(surfaceId);
      created.delete(surfaceId);
      surfaceCatalogs.delete(surfaceId);
      deleted.add(surfaceId);
      epochs.set(surfaceId, (epochs.get(surfaceId) ?? 0) + 1);
      continue;
    } else {
      continue;
    }
    const surfaceId = body['surfaceId'] as string;
    const surfaceCatalogId = surfaceCatalogs.get(surfaceId);
    if (!Array.isArray(body['components'])) continue;
    const lifetimeKey = surfaceLifetimeKey(surfaceId, epochs.get(surfaceId) ?? 0);
    for (const component of body['components']) {
      if (!isJsonObject(component) || typeof component['component'] !== 'string') continue;
      const type = component['component'];
      const namedId = atLeastV10
        ? componentCatalogId(component, catalogs, surfaceCatalogId, type)
        : undefined;
      const catalog = findCatalog(catalogs, namedId ?? surfaceCatalogId, type);
      if (catalog === undefined) continue;
      const key = JSON.stringify([catalog.id, type]);
      if (!trees.has(key)) {
        const api = catalog.components.get(type);
        trees.set(key, api ? scrapeSchemaBehavior(api.schema) : undefined);
      }
      const tree = trees.get(key);
      if (tree === undefined) continue;
      let tRoots = templateRoots.get(lifetimeKey);
      if (tRoots === undefined) {
        tRoots = new Set();
        templateRoots.set(lifetimeKey, tRoots);
      }
      let dRefs = directRefs.get(lifetimeKey);
      if (dRefs === undefined) {
        dRefs = new Set();
        directRefs.set(lifetimeKey, dRefs);
      }
      let edges = childEdges.get(lifetimeKey);
      if (edges === undefined) {
        edges = new Map();
        childEdges.set(lifetimeKey, edges);
      }
      const parentId = typeof component['id'] === 'string' ? component['id'] : undefined;
      let children: Set<string> | undefined;
      if (parentId !== undefined) {
        children = edges.get(parentId);
        if (children === undefined) {
          children = new Set();
          edges.set(parentId, children);
        }
      }
      collectTemplateIds(tree, component, tRoots, dRefs, children);
    }
  }
  const result = new Map<string, Set<string>>();
  for (const [lifetimeKey, roots] of templateRoots) {
    const edges = childEdges.get(lifetimeKey);
    const nonTemplate = directRefs.get(lifetimeKey);
    const expanded = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (expanded.has(id)) continue;
      expanded.add(id);
      for (const child of edges?.get(id) ?? []) {
        if (!expanded.has(child)) queue.push(child);
      }
    }
    if (nonTemplate !== undefined) {
      for (const id of nonTemplate) {
        expanded.delete(id);
      }
    }
    if (expanded.size > 0) {
      result.set(lifetimeKey, expanded);
    }
  }
  return result;
}

/**
 * Adds the `componentId` of each list template (requiring a non-empty `path`) and tracks
 * direct child references so template descendants can be expanded while components also
 * referenced outside a template remain checked at root scope.
 */
function collectTemplateIds(
  node: BehaviorNode,
  value: unknown,
  intoTemplates: Set<string>,
  intoDirect: Set<string>,
  parentChildren?: Set<string>,
): void {
  switch (node.type) {
    case 'STRUCTURAL':
      if (
        isJsonObject(value) &&
        typeof value['componentId'] === 'string' &&
        typeof value['path'] === 'string' &&
        value['path'].length > 0
      ) {
        intoTemplates.add(value['componentId']);
      } else if (typeof value === 'string' && value.length > 0) {
        intoDirect.add(value);
        parentChildren?.add(value);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.length > 0) {
            intoDirect.add(item);
            parentChildren?.add(item);
          }
        }
      }
      return;
    case 'ARRAY':
      if (Array.isArray(value)) {
        for (const item of value) {
          collectTemplateIds(node.element, item, intoTemplates, intoDirect, parentChildren);
        }
      } else if (
        node.templateFallback &&
        isJsonObject(value) &&
        typeof value['componentId'] === 'string' &&
        typeof value['path'] === 'string' &&
        value['path'].length > 0
      ) {
        intoTemplates.add(value['componentId']);
      }
      return;
    case 'OBJECT':
      if (!isJsonObject(value)) return;
      for (const [key, child] of Object.entries(value)) {
        const childNode = Object.hasOwn(node.shape, key) ? node.shape[key] : node.catchall;
        if (childNode !== undefined) {
          collectTemplateIds(childNode, child, intoTemplates, intoDirect, parentChildren);
        }
      }
      return;
    default:
      return;
  }
}

function isV10OrLater(version: unknown): boolean {
  if (typeof version !== 'string') return false;
  try {
    return isAtLeastVersion(version, '1.0');
  } catch {
    return false;
  }
}

/**
 * Returns the catalog a v1.0 component names, as the renderer reads it: its `@catalogId`, or a
 * legacy bare `catalogId` that the component's schema in the surface's catalog doesn't declare
 * as its own property. Returns `undefined` when the component names no catalog.
 */
function componentCatalogId(
  component: JsonObject,
  catalogs: CatalogApi[],
  surfaceCatalogId: string | undefined,
  componentType: string,
): string | undefined {
  if (Object.hasOwn(component, '@catalogId')) {
    const named = component['@catalogId'];
    return typeof named === 'string' ? named : undefined;
  }
  const bare = component['catalogId'];
  if (typeof bare !== 'string') return undefined;
  const api = findCatalog(catalogs, surfaceCatalogId, componentType)?.components.get(componentType);
  const tree = api ? scrapeSchemaBehavior(api.schema) : undefined;
  const declared = tree?.type === 'OBJECT' && Object.hasOwn(tree.shape, 'catalogId');
  return declared ? undefined : bare;
}

function isBasicCatalog(catalogId: string): boolean {
  return Object.hasOwn(BASIC_CATALOG_URL_PROPERTIES, catalogId);
}

/**
 * Returns the catalog whose schema describes a component. A surface that names its catalog uses
 * that catalog only; another catalog that happens to define the same type may mark different
 * properties as URLs. Without a catalog ID (the surface was created by an earlier payload), the
 * first catalog defining the type is used.
 */
function findCatalog(
  catalogs: CatalogApi[],
  catalogId: string | undefined,
  componentType: string,
): CatalogApi | undefined {
  if (catalogId !== undefined) {
    const named = catalogs.find(c => c.id === catalogId);
    return named?.components.has(componentType) ? named : undefined;
  }
  return catalogs.find(c => c.components.has(componentType));
}

function lookupUrlProperties(
  map: UrlPropertyMap | undefined,
  catalogId: string,
  componentType: string,
): Readonly<Record<string, UrlContextAnnotation>> | undefined {
  return map && Object.hasOwn(map, catalogId) && Object.hasOwn(map[catalogId], componentType)
    ? map[catalogId][componentType]
    : undefined;
}

function isUrlContext(annotation: UrlContextAnnotation | undefined): annotation is UrlContext {
  return annotation !== undefined && annotation !== 'none';
}

function urlContextOfNode(node: BehaviorNode): UrlContextAnnotation | undefined {
  return node.type === 'DYNAMIC' || node.type === 'STATIC' || node.type === 'ARRAY'
    ? node.urlContext
    : undefined;
}

function withUrlContext(node: BehaviorNode, urlContext: UrlContextAnnotation): BehaviorNode {
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      return node.urlContext === urlContext ? node : {...node, urlContext};
    case 'ARRAY':
      return {
        ...node,
        urlContext,
        element: withUrlContext(node.element, urlContext),
      };
    default:
      return node;
  }
}

/**
 * The behavior tree of a component with the URL contexts the renderer applies: those of the
 * schema, the built-in list where the schema has none, and the host's map, which wins. Like
 * the renderer, the lists mark top-level properties only. Without the component's API (its
 * catalog isn't one the agent holds) only the lists apply. Returns `null` when no property of
 * the component holds a URL.
 */
function urlBehaviorOf(
  catalogId: string,
  api: ComponentApi | undefined,
  componentType: string,
  urlProperties: UrlPropertyMap | undefined,
): ObjectBehavior | null {
  const tree: BehaviorNode = api ? scrapeSchemaBehavior(api.schema) : {type: 'OBJECT', shape: {}};
  const shape: Record<string, BehaviorNode> = tree.type === 'OBJECT' ? {...tree.shape} : {};
  const catchall = tree.type === 'OBJECT' ? tree.catchall : undefined;
  const apply = (property: string, urlContext: UrlContextAnnotation, overrideSchema: boolean) => {
    const node = Object.hasOwn(shape, property)
      ? shape[property]
      : (catchall ?? (api ? {type: 'STATIC'} : {type: 'DYNAMIC'}));
    if (node.type !== 'DYNAMIC' && node.type !== 'STATIC' && node.type !== 'ARRAY') return;
    if (!overrideSchema && urlContextOfNode(node) !== undefined) return;
    shape[property] = withUrlContext(node, urlContext);
  };
  const builtIn = lookupUrlProperties(BASIC_CATALOG_URL_PROPERTIES, catalogId, componentType);
  for (const [property, urlContext] of Object.entries(builtIn ?? {})) {
    apply(property, urlContext, false);
  }
  const host = lookupUrlProperties(urlProperties, catalogId, componentType);
  for (const [property, urlContext] of Object.entries(host ?? {})) {
    apply(property, urlContext, true);
  }
  const result: ObjectBehavior = catchall
    ? {type: 'OBJECT', shape, catchall}
    : {type: 'OBJECT', shape};
  return hasUrlNode(result) ? result : null;
}

function hasUrlNode(node: BehaviorNode, seen = new Set<BehaviorNode>()): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      return isUrlContext(node.urlContext);
    case 'OBJECT':
      return (
        Object.values(node.shape).some(child => hasUrlNode(child, seen)) ||
        (node.catchall !== undefined && hasUrlNode(node.catchall, seen))
      );
    case 'ARRAY':
      return isUrlContext(node.urlContext) || hasUrlNode(node.element, seen);
    default:
      return false;
  }
}

/** Whether a component key is part of the envelope rather than a property the binder resolves. */
function isEnvelopeKey(key: string): boolean {
  return key === 'id' || key === 'component' || key.startsWith('@');
}

/**
 * Calls `visit` with each value the behavior tree marks as a URL. Keys an object's shape
 * doesn't name are walked with its `catchall`, as the binder resolves them.
 */
function walkUrls(
  node: BehaviorNode,
  value: unknown,
  path: (string | number)[],
  isComponent: boolean,
  visit: (value: unknown, context: UrlContext, path: (string | number)[], canBind: boolean) => void,
): void {
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      if (isUrlContext(node.urlContext) && value !== undefined) {
        visit(value, node.urlContext, path, node.type === 'DYNAMIC');
      }
      return;
    case 'OBJECT':
      if (!isJsonObject(value)) return;
      for (const [key, child] of Object.entries(value)) {
        if (Object.hasOwn(node.shape, key)) {
          walkUrls(node.shape[key], child, [...path, key], false, visit);
        } else if (node.catchall !== undefined && !(isComponent && isEnvelopeKey(key))) {
          walkUrls(node.catchall, child, [...path, key], false, visit);
        }
      }
      return;
    case 'ARRAY':
      if (!Array.isArray(value)) {
        if (isUrlContext(node.urlContext) && value !== undefined) {
          visit(value, node.urlContext, path, false);
        }
        return;
      }
      value.forEach((item, i) => walkUrls(node.element, item, [...path, i], false, visit));
      return;
    default:
      return;
  }
}

/**
 * Finds the literal URLs of the `openUrl` calls in a component, with their paths in the
 * component, such as `['action', 'functionCall', 'args', 'url']`.
 */
function openUrlLiterals(component: JsonObject): {url: string; path: (string | number)[]}[] {
  const found: {url: string; path: (string | number)[]}[] = [];
  const visit = (value: unknown, path: (string | number)[]) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, index]));
      return;
    }
    if (!isJsonObject(value)) return;
    const args = value['args'];
    if (
      (value['@call'] === 'openUrl' || value['call'] === 'openUrl') &&
      isJsonObject(args) &&
      typeof args['url'] === 'string'
    ) {
      found.push({url: args['url'], path: [...path, 'args', 'url']});
    }
    for (const [key, child] of Object.entries(value)) {
      if (path.length === 0 && isEnvelopeKey(key)) continue;
      visit(child, [...path, key]);
    }
  };
  visit(component, []);
  return found;
}

/** Writes a property path as `UrlCheckInfo.propertyName` does, such as `items[].imageUrl`. */
function propertyNameOf(path: readonly (string | number)[]): string {
  let name = '';
  for (const segment of path) {
    if (typeof segment === 'number') name += '[]';
    else name += name ? `.${segment}` : segment;
  }
  return name;
}

/**
 * The path of a data binding as the renderer recognizes one: an object with a string `@path`
 * in v1.0, or `path` before v1.0, and no `componentId` (which makes it a list template).
 * Other keys are ignored. Returns `undefined` for anything else.
 */
function bindingPathOf(value: unknown, atLeastV10: boolean): string | undefined {
  if (!isJsonObject(value) || Object.hasOwn(value, 'componentId')) return undefined;
  const path = atLeastV10 ? value['@path'] : value['path'];
  return typeof path === 'string' ? path : undefined;
}

/** Splits a data model path into segments the way `DataModel` does. */
function pathSegments(path: string): string[] {
  return path
    .split('/')
    .filter(segment => segment.length > 0)
    .map(segment => segment.replace(/~([01])/g, (_, g) => (g === '1' ? '/' : '~')));
}

/** A node of a trie of accepted writes keyed by data model path segments. */
interface WriteNode {
  readonly children: Map<string, WriteNode>;
  /** The latest write to exactly this path, with its position among all writes. */
  last?: {readonly write: DataWrite; readonly order: number};
}

interface WriteIndex {
  readonly root: WriteNode;
  count: number;
}

function newWriteIndex(): WriteIndex {
  return {root: {children: new Map()}, count: 0};
}

function recordWrite(index: WriteIndex, write: DataWrite): void {
  let node = index.root;
  for (const segment of write.segments) {
    let child = node.children.get(segment);
    if (child === undefined) {
      child = {children: new Map()};
      node.children.set(segment, child);
    }
    node = child;
  }
  node.last = {write, order: index.count++};
}

/**
 * The latest accepted write that set the value at a path, if the payload set it: the newest
 * write to the path or to a path above it.
 */
function lastWriteTo(index: WriteIndex, segments: readonly string[]): DataWrite | undefined {
  let node: WriteNode | undefined = index.root;
  let latest = node.last;
  for (const segment of segments) {
    node = node.children.get(segment);
    if (node === undefined) break;
    if (node.last !== undefined && (latest === undefined || node.last.order > latest.order)) {
      latest = node.last;
    }
  }
  return latest?.write;
}

/**
 * Sets a `createSurface.dataModel` key by key, as the renderer does, stopping at the first key
 * the renderer would reject.
 */
function applyInitialData(surface: SurfaceState, initial: JsonObject, messageIndex: number): void {
  const model = surface.dataModel;
  for (const [key, value] of Object.entries(initial)) {
    try {
      if (key === '') {
        const root = {...(model.get('/') as JsonObject)};
        if (value === undefined || value === null) delete root[''];
        else root[''] = value;
        model.set('/', root);
      } else {
        model.set(`/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, value);
      }
    } catch {
      return;
    }
    // A binding can't name the empty key, so its write never matches one.
    recordWrite(surface.writes, {
      messageIndex,
      segments: key === '' ? [''] : [key],
      source: ['createSurface', 'dataModel', key],
    });
  }
}

/**
 * Applies an `updateDataModel` the way the renderer does: through its `DataModel`, which ignores
 * an update the renderer rejects, such as a path through `__proto__` or a primitive, a
 * non-numeric segment on a list, or a list index above `MAX_ARRAY_INDEX`. Returns the write, or
 * `undefined` when the renderer would reject it.
 */
function applyDataUpdate(
  surface: SurfaceState,
  path: unknown,
  value: unknown,
  messageIndex: number,
): DataWrite | undefined {
  if (path !== undefined && typeof path !== 'string') return undefined;
  if (path && (!path.startsWith('/') || !RELAXED_PATH_PATTERN.test(path))) return undefined;
  try {
    surface.dataModel.set(path || '/', value);
  } catch {
    // The renderer rejects the update and leaves its data model as it was.
    return undefined;
  }
  const write: DataWrite = {
    messageIndex,
    segments: pathSegments(path || '/'),
    source: ['updateDataModel', 'value'],
  };
  recordWrite(surface.writes, write);
  return write;
}

/** Reads a bound value as the renderer would, or `undefined` for a path it rejects. */
function readData(model: DataModel, path: string): unknown {
  try {
    return model.get(path);
  } catch {
    return undefined;
  }
}

function replaceAt(root: JsonObject, path: readonly (string | number)[], value: unknown): void {
  let current: unknown = root;
  for (const segment of path.slice(0, -1)) {
    if (current === null || typeof current !== 'object') return;
    current = (current as Record<string | number, unknown>)[segment];
  }
  if (current !== null && typeof current === 'object') {
    (current as Record<string | number, unknown>)[path[path.length - 1]] = value;
  }
}

function removeAt(root: JsonObject, path: readonly (string | number)[]): void {
  let current: unknown = root;
  for (const segment of path.slice(0, -1)) {
    if (current === null || typeof current !== 'object') return;
    current = (current as Record<string | number, unknown>)[segment];
  }
  if (current !== null && typeof current === 'object' && !Array.isArray(current)) {
    delete (current as Record<string | number, unknown>)[path[path.length - 1]];
  }
}
