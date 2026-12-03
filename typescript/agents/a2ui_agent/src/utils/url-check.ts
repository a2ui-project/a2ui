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
   * holding it: the component's value, or, for a bound URL, the value where the payload sets
   * it. The renderer's baseline blocks an empty URL, so the property resolves to unset, as it
   * would after the renderer blocked the URL itself, and the message still matches the
   * catalog's schema.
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
  readonly segments: readonly string[];
  readonly dataPath: string;
  readonly context: UrlContext;
  readonly found: Omit<BlockedPayloadUrl, 'context' | 'redactedUrl' | 'messageIndex'>;
}

/** What the payload has told the renderer about one surface so far. */
interface SurfaceState {
  readonly catalogId?: string;
  readonly dataModel: DataModel;
  readonly writes: DataWrite[];
  /** The bound URL properties of each live component, by component ID. */
  readonly bindings: Map<string, BoundUrl[]>;
}

/** A value to replace in a message copy. */
interface StripTarget {
  readonly messageIndex: number;
  /** Path from the message object to the value. */
  readonly path: readonly (string | number)[];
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
 * which wins over the catalog. The basic catalogs' `theme.iconUrl` is checked as `media`.
 *
 The messages are replayed in order, as the renderer applies them, and each value is checked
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
 * skipped too: a `createSurface` for a surface that already exists, and messages for a
 * surface after its `deleteSurface`.
 *
 * @param catalogs The active catalogs.
 * @param payload One message, or an iterable of messages, as parsed JSON objects. Messages
 *     that are not v0.9 or v1.0 surface messages are passed through unchecked.
 * @param options The policy and what to do with blocked URLs.
 * @return The messages to send and the blocked URLs.
 */
export function checkPayloadUrls(
  catalogs: CatalogApi[],
  payload: unknown,
  options: PayloadUrlCheckOptions = {},
): PayloadUrlCheckResult {
  const policy = options.policy ?? new PermissiveUrlSecurityPolicy();
  const messages = toMessageList(payload);
  const templateChildren = collectTemplateChildren(messages, catalogs);
  const surfaces = new Map<string, SurfaceState>();
  const deleted = new Set<string>();
  const behaviorCache = new Map<string, ObjectBehavior | null>();
  const blocked: BlockedPayloadUrl[] = [];
  const strip: StripTarget[] = [];
  const reported = new Set<string>();

  const check = (
    url: unknown,
    context: UrlContext,
    found: Omit<BlockedPayloadUrl, 'context' | 'redactedUrl'>,
    location: readonly (string | number)[],
  ) => {
    if (typeof url !== 'string') return;
    const info: UrlCheckInfo = {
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
    strip.push({messageIndex: found.messageIndex, path: location});
  };

  const checkBound = (surface: SurfaceState, bound: BoundUrl) => {
    const value = readData(surface.dataModel, bound.dataPath);
    if (typeof value !== 'string') return;
    const write = lastWriteTo(surface.writes, bound.segments);
    if (write === undefined) return;
    check(
      value,
      bound.context,
      {...bound.found, messageIndex: write.messageIndex, dataPath: bound.dataPath},
      [...write.source, ...bound.segments.slice(write.segments.length)],
    );
  };

  const liveSurface = (surfaceId: string): SurfaceState | undefined => {
    let surface = surfaces.get(surfaceId);
    if (surface === undefined && !deleted.has(surfaceId)) {
      // A surface an earlier payload created: its catalog and data are unknown here.
      surface = {dataModel: new DataModel(), writes: [], bindings: new Map()};
      surfaces.set(surfaceId, surface);
    }
    return surface;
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
      if (componentId !== undefined) surface.bindings.delete(componentId);
      const type = component['component'];
      if (typeof type !== 'string') return;
      const namedId = atLeastV10
        ? componentCatalogId(component, catalogs, surface.catalogId, type)
        : undefined;
      const effectiveId = namedId ?? surface.catalogId;
      const catalog = findCatalog(catalogs, effectiveId, type);
      let catalogId: string;
      if (catalog !== undefined) {
        catalogId = catalog.id;
      } else if (effectiveId !== undefined && !catalogs.some(c => c.id === effectiveId)) {
        // The component's catalog isn't one the agent holds. Its schema is unknown, so only the
        // properties the built-in list or the policy's `urlProperties` name for it are checked.
        catalogId = effectiveId;
      } else {
        return;
      }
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
        componentId !== undefined && templateChildren.get(surfaceId)?.has(componentId) === true;
      const bindings: BoundUrl[] = [];
      walkUrls(behavior, component, [], true, (value, context, path) => {
        const found = {
          surfaceId,
          catalogId,
          componentId,
          componentType: type,
          propertyName: propertyNameOf(path),
        };
        const bindingPath = bindingPathOf(value, atLeastV10);
        if (bindingPath === undefined) {
          check(value, context, {...found, messageIndex}, [...listPath, listIndex, ...path]);
          return;
        }
        if (!bindingPath.startsWith('/') && isTemplateChild) return;
        const dataPath = bindingPath.startsWith('/') ? bindingPath : `/${bindingPath}`;
        const bound: BoundUrl = {segments: pathSegments(dataPath), dataPath, context, found};
        bindings.push(bound);
        checkBound(surface, bound);
      });
      if (componentId !== undefined && bindings.length > 0) {
        surface.bindings.set(componentId, bindings);
      }
    });
  };

  messages.forEach((message, messageIndex) => {
    if (!isJsonObject(message)) return;
    const atLeastV10 = isV10OrLater(message['version']);

    const create = message['createSurface'];
    if (isJsonObject(create) && typeof create['surfaceId'] === 'string') {
      const surfaceId = create['surfaceId'];
      if (surfaces.has(surfaceId)) return; // The renderer rejects a second createSurface.
      deleted.delete(surfaceId);
      const surface: SurfaceState = {
        catalogId: typeof create['catalogId'] === 'string' ? create['catalogId'] : undefined,
        dataModel: new DataModel(),
        writes: [],
        bindings: new Map(),
      };
      surfaces.set(surfaceId, surface);
      if (isJsonObject(create['dataModel'])) {
        applyInitialData(surface, create['dataModel'], messageIndex);
      }
      const theme = create['theme'];
      if (
        isJsonObject(theme) &&
        surface.catalogId !== undefined &&
        isBasicCatalog(surface.catalogId)
      ) {
        check(
          theme['iconUrl'],
          'media',
          {messageIndex, surfaceId, catalogId: surface.catalogId, propertyName: 'theme.iconUrl'},
          ['createSurface', 'theme', 'iconUrl'],
        );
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
      for (const bindings of surface.bindings.values()) {
        for (const bound of bindings) {
          if (isPrefix(write.segments, bound.segments)) checkBound(surface, bound);
        }
      }
      return;
    }

    const remove = message['deleteSurface'];
    if (isJsonObject(remove) && typeof remove['surfaceId'] === 'string') {
      surfaces.delete(remove['surfaceId']);
      deleted.add(remove['surfaceId']);
    }
  });

  if (options.onBlocked !== 'strip' || strip.length === 0) {
    return {messages: messages as AgentToRendererMessage[], blocked};
  }
  const copies = new Map<number, JsonObject>();
  for (const {messageIndex, path} of strip) {
    let copy = copies.get(messageIndex);
    if (copy === undefined) {
      copy = structuredClone(messages[messageIndex]) as JsonObject;
      copies.set(messageIndex, copy);
    }
    replaceAt(copy, path, '');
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

/**
 * Returns, for each surface, the IDs of the components that a list template in the payload
 * uses: the `componentId` of a template (`{componentId, path}`) in a position the component's
 * schema declares as a child list. Surfaces are followed through `createSurface` and
 * `deleteSurface` as in the check, so each component is read with its own catalog's schema.
 */
function collectTemplateChildren(
  messages: readonly unknown[],
  catalogs: CatalogApi[],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  const surfaceCatalogs = new Map<string, string | undefined>();
  const trees = new Map<string, BehaviorNode | undefined>();
  for (const message of messages) {
    if (!isJsonObject(message)) continue;
    const atLeastV10 = isV10OrLater(message['version']);
    const remove = message['deleteSurface'];
    if (isJsonObject(remove) && typeof remove['surfaceId'] === 'string') {
      surfaceCatalogs.delete(remove['surfaceId']);
      continue;
    }
    const create = message['createSurface'];
    const update = message['updateComponents'];
    let body: JsonObject;
    if (isJsonObject(create) && typeof create['surfaceId'] === 'string') {
      if (surfaceCatalogs.has(create['surfaceId'])) continue;
      surfaceCatalogs.set(
        create['surfaceId'],
        typeof create['catalogId'] === 'string' ? create['catalogId'] : undefined,
      );
      body = create;
    } else if (isJsonObject(update) && typeof update['surfaceId'] === 'string') {
      body = update;
    } else {
      continue;
    }
    const surfaceId = body['surfaceId'] as string;
    const surfaceCatalogId = surfaceCatalogs.get(surfaceId);
    if (!Array.isArray(body['components'])) continue;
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
      let ids = result.get(surfaceId);
      if (ids === undefined) {
        ids = new Set();
        result.set(surfaceId, ids);
      }
      collectTemplateIds(tree, component, ids);
    }
  }
  return result;
}

/** Adds the `componentId` of each list template found at a child list position of `node`. */
function collectTemplateIds(node: BehaviorNode, value: unknown, into: Set<string>): void {
  switch (node.type) {
    case 'STRUCTURAL':
      if (isJsonObject(value) && typeof value['componentId'] === 'string') {
        into.add(value['componentId']);
      }
      return;
    case 'ARRAY':
      if (Array.isArray(value)) {
        for (const item of value) collectTemplateIds(node.element, item, into);
      } else if (
        node.templateFallback &&
        isJsonObject(value) &&
        typeof value['componentId'] === 'string'
      ) {
        into.add(value['componentId']);
      }
      return;
    case 'OBJECT':
      if (!isJsonObject(value)) return;
      for (const [key, child] of Object.entries(value)) {
        const childNode = Object.hasOwn(node.shape, key) ? node.shape[key] : node.catchall;
        if (childNode !== undefined) collectTemplateIds(childNode, child, into);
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
    const node = shape[property] ?? {type: 'STATIC'};
    if (node.type !== 'DYNAMIC' && node.type !== 'STATIC') return;
    if (!overrideSchema && node.urlContext !== undefined) return;
    shape[property] = {...node, urlContext};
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
      return node.urlContext !== undefined && node.urlContext !== 'none';
    case 'OBJECT':
      return (
        Object.values(node.shape).some(child => hasUrlNode(child, seen)) ||
        (node.catchall !== undefined && hasUrlNode(node.catchall, seen))
      );
    case 'ARRAY':
      return hasUrlNode(node.element, seen);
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
  visit: (value: unknown, context: UrlContext, path: (string | number)[]) => void,
): void {
  switch (node.type) {
    case 'DYNAMIC':
    case 'STATIC':
      if (node.urlContext !== undefined && node.urlContext !== 'none' && value !== undefined) {
        visit(value, node.urlContext, path);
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
      if (!Array.isArray(value)) return;
      value.forEach((item, i) => walkUrls(node.element, item, [...path, i], false, visit));
      return;
    default:
      return;
  }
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

function isPrefix(prefix: readonly string[], segments: readonly string[]): boolean {
  return prefix.length <= segments.length && prefix.every((s, i) => s === segments[i]);
}

/** The latest accepted write that set the value at a path, if the payload set it. */
function lastWriteTo(
  writes: readonly DataWrite[],
  segments: readonly string[],
): DataWrite | undefined {
  for (let i = writes.length - 1; i >= 0; i--) {
    if (isPrefix(writes[i].segments, segments)) return writes[i];
  }
  return undefined;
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
    surface.writes.push({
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
  surface.writes.push(write);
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
