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

import {DataModel} from './data-model.js';
import {Catalog, ComponentApi, FunctionApi, FunctionImplementation} from '../catalog/types.js';
import {SurfaceComponentsModel} from './surface-components-model.js';
import {canonicalJsonKey, toJsonValue} from '../common/canonical_json.js';
import {EventEmitter, EventSource} from '../common/events.js';
import {
  A2uiMetadata,
  cloneMetadata,
  Extensions,
  mergeActionMetadata,
  metadataEquals,
} from '../common/metadata.js';
import {isAtLeastVersion, toCanonicalVersion} from '../common/semver.js';
import {findFailedArgument, isThenable, settleDeep} from '../common/settle_deep.js';
import {A2uiCatalogError, A2uiExpressionError, A2uiRpcError, RpcErrorCode} from '../errors.js';
import {isCatalogVersionCompatible} from '../processing/adapters/base.js';
import {computed, getValue, peekValue, setValue, signal, Signal} from '../reactivity/signals.js';
import {resolveSurfaceCatalog} from './resolve-surface-catalog.js';
import {
  applyUrlSecurityPolicy,
  assertValidUrlSecurityPolicy,
  DEFAULT_URL_SECURITY_POLICY,
  redactUrl,
  type UrlCheckInfo,
  type UrlContext,
  type UrlSecurityPolicy,
} from '../security/url_security_policy.js';

/** Options of a {@link SurfaceModel}, set once at construction. */
export interface SurfaceModelOptions {
  /**
   * Decides which URLs components and functions on the surface may load,
   * open, or embed. Defaults to `PermissiveUrlSecurityPolicy`.
   */
  readonly urlSecurityPolicy?: UrlSecurityPolicy;
}

/** The most blocked URLs a surface remembers to report each only once. */
const MAX_REPORTED_BLOCKED_URLS = 256;
/** How many characters of a blocked URL its report memory entry keeps. */
const MAX_REPORTED_URL_KEY_LENGTH = 2048;

/**
 * Normalizes a protocol version to the canonical wire form (`'1.0'` for 1.0+,
 * `'v0.9'` / `'v0.8'` for pre-1.0 versions).
 *
 * Unparseable versions are kept as is.
 *
 * @param version Protocol version to normalize.
 * @return The canonical version, or `undefined` when none was given.
 */
function canonicalProtocolVersion(version: string | undefined): string | undefined {
  if (!version) return undefined;
  const canonical = toCanonicalVersion(version);
  if (!canonical) return version;
  return isAtLeastVersion(canonical, '1.0') ? canonical : `v${canonical}`;
}

/** Action payload emitted by a renderer component. */
export interface ActionPayload {
  /** Name of the action or function being invoked. */
  name: string;
  /** Identifier of the surface where the action originated. */
  surfaceId: string;
  /** Identifier of the component that triggered the action. */
  sourceComponentId: string;
  /** ISO 8601 timestamp recorded when the action was dispatched. */
  timestamp: string;
  /** Context parameters or arguments passed with the action. */
  context: Record<string, unknown>;
  /**
   * Identifier of the catalog associated with the action, emitted when named
   * explicitly in the payload or when the source component belongs to a catalog
   * other than the surface's default catalog. Absent when resolved to the
   * surface's default catalog.
   */
  catalogId?: string;
  /** Optional user-facing message explaining the action. */
  userMessage?: string;
  /** Optional extension metadata attached to the action. */
  metadata?: A2uiMetadata;
  [key: string]: unknown;
}

/** Error payload emitted by a surface. */
export interface A2uiErrorPayload {
  /** Machine-readable error code identifying the error category. */
  code: string;
  /** Human-readable error message describing the failure. */
  message: string;
  /** Identifier of the surface where the error occurred, if applicable. */
  surfaceId?: string;
  /** Identifier of the failed RPC function invocation, if applicable. */
  functionCallId?: string;
  /** Expression string or function name that caused the error, if applicable. */
  expression?: string;
  /** Additional diagnostic details or validation issues. */
  details?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Payload emitted on `SurfaceModel.onWarning` when a non-fatal condition
 * occurs during surface evaluation (such as a bound JSON Pointer that does not
 * physically exist in the active DataModel).
 */
export interface A2uiWarningPayload {
  /** Machine-readable warning code (e.g. `'MISSING_DATA_BINDING'`, `'URL_BLOCKED'`). */
  code: 'MISSING_DATA_BINDING' | 'URL_BLOCKED' | (string & {});
  /** Absolute JSON pointer path associated with the warning, if applicable. */
  path?: string;
  /** Human-readable explanation of the warning condition. */
  message: string;
  /** Identifier of the surface where the warning occurred, if bound. */
  surfaceId?: string;
  /**
   * For `URL_BLOCKED`: the blocked URL without its path, query, fragment,
   * user info, or `data:` payload (see `redactUrl`).
   */
  redactedUrl?: string;
  /** For `URL_BLOCKED`: how the blocked URL would have been used. */
  context?: UrlContext;
  [key: string]: unknown;
}

/** Handler callback for actions emitted from a surface. */
export type ActionListener = (action: ActionPayload) => void | Promise<void>;

/**
 * A function call that a surface routes to the agent.
 *
 * Unlike a `FunctionCall` in a payload, it always names the catalog the call
 * resolved to, and its arguments are resolved values.
 */
export interface AgentFunctionCall {
  /** Name of the function to call. */
  '@call': string;
  /** Identifier of the catalog the call resolved to on the surface. */
  catalogId: string;
  /** Resolved argument values. */
  args: Record<string, unknown>;
}

/** Options of {@link SurfaceModel.callAgentFunction}. */
export interface AgentFunctionCallOptions {
  /**
   * Cancels this caller's interest before the request leaves on the next
   * microtask. A signal that is already aborted sends nothing, and the call
   * resolves to `undefined`.
   */
  abortSignal?: AbortSignal;
  /**
   * Sends the call without sharing an identical in-flight call or reading or
   * writing the settled-answer cache, as imperative action calls do.
   */
  bypassCache?: boolean;
}

/**
 * Sends a function call to the agent and resolves with the agent's result.
 *
 * `MessageProcessor` installs one on each v1.0 surface when it has an
 * outbound listener; it dispatches `callAgentFunction` through the
 * processor's `RpcHandler`.
 */
export type AgentFunctionCaller = (call: AgentFunctionCall) => Promise<unknown>;

const blockedUrlReporters = new WeakMap<
  SurfaceModel<any, any>,
  (url: string, context: UrlContext, info: UrlCheckInfo) => void
>();

/**
 * Reports a URL the surface's policy already blocked, once, as a
 * `URL_BLOCKED` warning, without asking the policy again. Package-internal:
 * for URLs checked before the surface existed, such as a theme's `iconUrl`.
 *
 * @param surface The surface to report on.
 * @param url The blocked URL.
 * @param context How the URL would have been used.
 * @param info Where the URL came from. The surface ID is filled in.
 */
export function reportBlockedSurfaceUrl(
  surface: SurfaceModel<any, any>,
  url: string,
  context: UrlContext,
  info: UrlCheckInfo,
): void {
  blockedUrlReporters.get(surface)?.(url, context, {...info, surfaceId: surface.id});
}

/**
 * State model for a single UI surface.
 *
 * Coordinates data binding, component state, and action dispatching.
 *
 * @template T Concrete type of the ComponentApi from the catalog.
 * @template F The catalog's function kind. Every state and messaging
 *   capability of the surface works with a schema-only catalog
 *   (`SurfaceModel<T, FunctionApi>`); only node-tree resolution needs
 *   implementations.
 */
export class SurfaceModel<
  T extends ComponentApi = ComponentApi,
  F extends FunctionApi = FunctionImplementation,
> {
  /** Data model for this surface. */
  readonly dataModel: DataModel;
  /** Collection of component models for this surface. */
  readonly componentsModel: SurfaceComponentsModel;

  private readonly _onAction = new EventEmitter<ActionPayload>();
  private readonly _onError = new EventEmitter<A2uiErrorPayload>();
  private readonly _onWarning = new EventEmitter<A2uiWarningPayload>();
  private readonly _onMetadataChanged = new EventEmitter<A2uiMetadata | undefined>();
  private readonly _metadataSignal: Signal<A2uiMetadata | undefined>;

  /** Event source firing whenever an action is dispatched from this surface. */
  readonly onAction: EventSource<ActionPayload> = this._onAction;

  /** Event source firing whenever an error occurs on this surface. */
  readonly onError: EventSource<A2uiErrorPayload> = this._onError;

  /** Event source firing whenever a non-fatal warning occurs on this surface. */
  readonly onWarning: EventSource<A2uiWarningPayload> = this._onWarning;

  /** Event source firing whenever surface metadata changes. */
  readonly onMetadataChanged: EventSource<A2uiMetadata | undefined> = this._onMetadataChanged;

  /** Read-only reactive signal reflecting the current surface metadata. */
  readonly metadataSignal: Signal<A2uiMetadata | undefined>;

  /** Mutable backing map exposed as {@link availableCatalogs}. */
  private readonly _availableCatalogs: Map<string, Catalog<T, F>>;

  /**
   * Catalogs available to this surface, keyed by catalog ID.
   *
   * Payloads on this surface may select any of these catalogs by `catalogId`.
   * Includes the surface's {@link defaultCatalog} under its identifier.
   */
  readonly availableCatalogs: ReadonlyMap<string, Catalog<T, F>>;

  /**
   * Protocol version this surface speaks.
   *
   * Taken from the `protocolVersion` constructor argument when provided (for
   * example from a `createSurface` message's version), falling back to the
   * default catalog's version. Stored in the canonical wire form used by
   * messages (for example `'1.0'` or `'v0.9'`), whichever form it was given in.
   */
  readonly protocolVersion: string | undefined;

  /** Theme visual configuration for this surface. */
  readonly theme: any;

  /** Whether the surface sends its full data model back with actions. */
  readonly sendDataModel: boolean;

  private _agentFunctionCaller?: AgentFunctionCaller;

  /**
   * Decides which URLs components and functions on this surface may load,
   * open, or embed. Set once at construction: `MessageProcessor` passes
   * `MessageProcessorOptions.urlSecurityPolicy`, and a surface created without
   * one uses `PermissiveUrlSecurityPolicy`.
   *
   * Components and functions don't read it directly: they call
   * `sanitizeUrl` on the context they receive, and the resolver filters
   * properties annotated as URLs.
   */
  readonly urlSecurityPolicy: UrlSecurityPolicy;

  /** Keys of blocked URLs already reported, to warn about each only once. */
  private readonly reportedBlockedUrls = new Set<string>();
  /**
   * Sends calls to functions the renderer does not implement to the agent.
   *
   * When set, a v1.0 catalog's invoker routes a call whose function has no
   * local implementation in that catalog (undeclared, or declared
   * schema-only) here instead of failing, as the v1.0 fallback routing
   * defines. When unset, such a call fails with an `EXPRESSION_ERROR`.
   *
   * Setting a different caller, or clearing it, drops the shared in-flight
   * calls and the cached answers of the previous one.
   */
  get agentFunctionCaller(): AgentFunctionCaller | undefined {
    return this._agentFunctionCaller;
  }

  set agentFunctionCaller(caller: AgentFunctionCaller | undefined) {
    if (caller === this._agentFunctionCaller) return;
    this._agentFunctionCaller = caller;
    this.inFlightAgentCalls.clear();
    this.settledAgentCalls.clear();
  }

  /** Agent function calls awaiting a response, keyed by canonical call key. */
  private readonly inFlightAgentCalls = new Map<
    string,
    {
      promise: Promise<unknown>;
      signals: Set<AbortSignal>;
      hasUnabortedCaller: boolean;
    }
  >();
  /**
   * Settled reactive agent function answers, keyed by canonical call key in
   * insertion (FIFO) order, bounded to `maxAgentCallCacheEntries` by evicting
   * the oldest entry first. Reading an entry doesn't move it.
   */
  private readonly settledAgentCalls = new Map<string, {value: unknown}>();
  private _maxAgentCallCacheEntries = DEFAULT_MAX_AGENT_CALL_CACHE_ENTRIES;

  /**
   * The most settled agent function answers this surface caches (256 by
   * default). When the cache is full, the oldest answer is evicted first.
   * Lowering it evicts the oldest answers beyond the new bound.
   *
   * @throws {RangeError} On set, if the value isn't a positive integer.
   */
  get maxAgentCallCacheEntries(): number {
    return this._maxAgentCallCacheEntries;
  }

  set maxAgentCallCacheEntries(value: number) {
    assertMaxAgentCallCacheEntries(value);
    this._maxAgentCallCacheEntries = value;
    while (this.settledAgentCalls.size > value) {
      this.evictOldestAgentCall();
    }
  }

  private evictOldestAgentCall(): void {
    const oldestKey = this.settledAgentCalls.keys().next().value;
    if (oldestKey !== undefined) {
      this.settledAgentCalls.delete(oldestKey);
    }
  }
  private isDisposed = false;

  /**
   * Whether this surface has been disposed.
   */
  get disposed(): boolean {
    return this.isDisposed;
  }

  /**
   * Initializes a new `SurfaceModel` instance.
   *
   * @param id Unique identifier for this surface.
   * @param defaultCatalog Catalog that resolves components and functions that
   *   do not name a catalog explicitly. From v1.0 a surface may have none, in
   *   which case every component and function call must name its catalog.
   * @param availableCatalogs Every catalog a payload on this surface may select
   *   by `catalogId`, keyed by that identifier. The message processor populates
   *   it with the catalogs whose protocol version is compatible with the
   *   surface's own. Passing a plain object here is deprecated: it selects the
   *   pre-1.0 argument order `(id, catalog, theme, sendDataModel?, dataModel?)`,
   *   in which the object is the theme and the two arguments after it shift.
   * @param theme Theme to apply to this surface.
   * @param sendDataModel Whether the renderer sends the full data model with actions.
   * @param dataModel Optional custom DataModel instance. If provided, the SurfaceModel assumes
   *   full ownership of its lifecycle and will dispose it when dispose() is called.
   * @param rootId Identifier of the root component on this surface (defaults to `'root'`).
   * @param metadata Optional surface-level metadata for vendor extensions.
   * @param protocolVersion Protocol version of the surface. Takes precedence
   *   over the default catalog's version when provided, falling back to the
   *   default catalog's version when omitted.
   * @param maxAgentCallCacheEntries The most settled agent function answers
   *   to cache (256 by default). See {@link maxAgentCallCacheEntries}.
   * @param options The surface's URL security policy.
   * @throws {RangeError} If `maxAgentCallCacheEntries` isn't a positive integer.
   */
  constructor(
    id: string,
    defaultCatalog: Catalog<T, F> | undefined,
    availableCatalogs?: ReadonlyMap<string, Catalog<T, F>> | null,
    theme?: any,
    sendDataModel?: boolean,
    dataModel?: DataModel,
    rootId?: string,
    metadata?: A2uiMetadata,
    protocolVersion?: string,
    maxAgentCallCacheEntries?: number,
    options?: SurfaceModelOptions,
  );
  /**
   * Initializes a new `SurfaceModel` with the pre-1.0 argument order.
   *
   * @deprecated Pass `availableCatalogs` (or `undefined`) as the third argument instead.
   */
  constructor(
    id: string,
    defaultCatalog: Catalog<T, F> | undefined,
    theme: Record<string, any>,
    sendDataModel?: boolean,
    dataModel?: DataModel,
  );
  constructor(
    readonly id: string,
    /**
     * Catalog that resolves components and functions that do not name a
     * catalog explicitly, or `undefined` when the surface names none.
     */
    readonly defaultCatalog: Catalog<T, F> | undefined,
    availableCatalogsOrTheme:
      | ReadonlyMap<string, Catalog<T, F>>
      | Record<string, any>
      | null
      | undefined = new Map(),
    themeOrSendDataModel: any = {},
    sendDataModelOrDataModel: boolean | DataModel = false,
    dataModel?: DataModel,
    /** Identifier of the root component on this surface (defaults to `'root'`). */
    readonly rootId: string = 'root',
    /** Optional surface-level metadata for vendor extensions. */
    metadata?: A2uiMetadata,
    protocolVersion?: string,
    maxAgentCallCacheEntries?: number,
    options?: SurfaceModelOptions,
  ) {
    if (options?.urlSecurityPolicy !== undefined) {
      assertValidUrlSecurityPolicy(options.urlSecurityPolicy);
    }
    this.urlSecurityPolicy = options?.urlSecurityPolicy ?? DEFAULT_URL_SECURITY_POLICY;
    if (maxAgentCallCacheEntries !== undefined) {
      assertMaxAgentCallCacheEntries(maxAgentCallCacheEntries);
      this._maxAgentCallCacheEntries = maxAgentCallCacheEntries;
    }
    this._metadataSignal = signal<A2uiMetadata | undefined>(cloneMetadata(metadata));
    this.metadataSignal = computed(() => getValue(this._metadataSignal));
    this.protocolVersion = canonicalProtocolVersion(
      protocolVersion ?? defaultCatalog?.protocolVersion,
    );
    let availableCatalogs: ReadonlyMap<string, Catalog<T, F>> | null | undefined;
    let theme: any = {};
    let sendDataModel = false;

    if (
      availableCatalogsOrTheme !== undefined &&
      availableCatalogsOrTheme !== null &&
      !(availableCatalogsOrTheme instanceof Map)
    ) {
      if (
        typeof availableCatalogsOrTheme === 'object' &&
        !Array.isArray(availableCatalogsOrTheme)
      ) {
        // Pre-1.0 (v0.9) signature:
        // `new SurfaceModel(id, catalog, theme, sendDataModel?, dataModel?)`.
        // A plain object in the third slot is the theme of a pre-1.0 caller,
        // which had no catalogs to pass here, so the arguments after it
        // shift by one as well.
        theme = availableCatalogsOrTheme;
        sendDataModel = themeOrSendDataModel === true;
        dataModel =
          (sendDataModelOrDataModel as unknown) instanceof DataModel
            ? (sendDataModelOrDataModel as unknown as DataModel)
            : undefined;
        availableCatalogs = undefined;
      } else {
        throw new TypeError(
          'availableCatalogs must be a Map, or undefined/null. Note that availableCatalogs is now the 3rd argument to SurfaceModel and theme is the 4th argument.',
        );
      }
    } else {
      availableCatalogs = availableCatalogsOrTheme;
      theme = themeOrSendDataModel ?? {};
      sendDataModel = Boolean(sendDataModelOrDataModel);
    }
    this.theme = theme;
    this.sendDataModel = sendDataModel;
    const catalogs = new Map(availableCatalogs ?? []);
    if (defaultCatalog?.id && !catalogs.has(defaultCatalog.id)) {
      catalogs.set(defaultCatalog.id, defaultCatalog);
    }
    this._availableCatalogs = catalogs;
    this.availableCatalogs = catalogs;
    this.dataModel = dataModel ?? new DataModel({});
    this.componentsModel = new SurfaceComponentsModel(defaultCatalog);
    blockedUrlReporters.set(this, (url, context, info) => {
      this.reportBlockedUrl(url, context, info);
    });
  }

  /**
   * Adds a version-compatible catalog to this surface's available catalogs.
   *
   * Throws {@link A2uiCatalogError} when `availableCatalogs` already contains a
   * different catalog with the same ID, or when the catalog's protocol version
   * is incompatible with this surface's `protocolVersion`.
   *
   * @internal Called by {@link MessageProcessor.addCatalog}.
   */
  addCatalog(catalog: Catalog<T, F>): void {
    const existing = this._availableCatalogs.get(catalog.id);
    if (existing !== undefined) {
      if (existing === catalog) return;
      throw new A2uiCatalogError(
        `Surface '${this.id}' already has a different catalog with id '${catalog.id}'.`,
      );
    }
    if (
      this.protocolVersion !== undefined &&
      !isCatalogVersionCompatible(catalog.protocolVersion, this.protocolVersion)
    ) {
      throw new A2uiCatalogError(
        `Protocol version mismatch: cannot add catalog '${catalog.id}' (${catalog.protocolVersion}) to surface '${this.id}' (${this.protocolVersion}).`,
      );
    }
    this._availableCatalogs.set(catalog.id, catalog);
  }

  /**
   * The surface's default catalog.
   *
   * @deprecated Use {@link defaultCatalog}. Renamed for symmetry with the other
   *   SDKs now that a surface can carry more than one catalog. This alias will
   *   be removed in a future release. Typed as always present because every
   *   pre-1.0 surface has a default catalog.
   */
  get catalog(): Catalog<T, F> {
    return this.defaultCatalog!;
  }

  /**
   * Resolves the catalog that an item on this surface uses.
   *
   * An item that names a catalog uses that entry of {@link availableCatalogs};
   * one that names none uses the {@link defaultCatalog}. Both the message
   * processor, when validating a payload, and `DataContext`, when running a
   * function call, resolve catalogs through this method.
   *
   * @param catalogId Catalog the item names, or `undefined` when it names none.
   * @param subject Description of the item for error messages, such as
   *   `Function call 'formatDate'`.
   * @return The catalog the item resolves to.
   * @throws {A2uiCatalogError} If the named catalog is not available on this
   *   surface, or if the item names none and the surface has no default
   *   catalog.
   */
  resolveCatalog(catalogId: string | undefined, subject = 'Item'): Catalog<T, F> {
    return resolveSurfaceCatalog(this, catalogId, subject);
  }

  /**
   * Sends a function call to the agent through {@link agentFunctionCaller}.
   *
   * For reactive bindings, a settled answer for the same catalog, function and
   * canonical arguments is returned from the surface cache, and a call
   * identical to one still awaiting its response shares that response instead
   * of sending another message, so re-evaluating a binding or flipping a bound
   * argument back does not repeat the request. Each caller receives its own
   * copy of a shared or cached answer. Failed calls are evicted on failure,
   * and imperative action calls (`bypassCache`) always execute fresh.
   *
   * Arguments that JSON cannot represent (such as `NaN`, a `Date` or an
   * `undefined` array element) fail the call locally; an `undefined` object
   * property is omitted.
   *
   * @param call The call to send, naming the catalog it resolved to.
   * @param options Optional settings: an `abortSignal`, and `bypassCache` for
   *   imperative action calls.
   * @return A promise resolving to the agent's result.
   * @throws {A2uiRpcError} Through the returned promise, with code
   *   `CANCELLED`, if the surface is disposed, or is disposed or given another
   *   caller before the call is sent.
   * @throws {A2uiExpressionError} Through the returned promise, if no
   *   {@link agentFunctionCaller} is set or the arguments are not valid JSON.
   */
  callAgentFunction(call: AgentFunctionCall, options?: AgentFunctionCallOptions): Promise<unknown> {
    const abortSignal = options?.abortSignal;
    if (this.isDisposed) {
      return Promise.reject(
        new A2uiRpcError(`Surface '${this.id}' has been disposed.`, RpcErrorCode.CANCELLED),
      );
    }
    const caller = this.agentFunctionCaller;
    if (!caller) {
      return Promise.reject(
        new A2uiExpressionError(
          `Function '${call['@call']}' is not implemented locally and surface '${this.id}' cannot call the agent.`,
          call['@call'],
        ),
      );
    }
    if (abortSignal?.aborted) {
      return Promise.resolve(undefined);
    }
    let args: Record<string, unknown>;
    try {
      args = toJsonValue(call.args ?? {}) as Record<string, unknown>;
    } catch (e: unknown) {
      return Promise.reject(
        new A2uiExpressionError(
          `Arguments of function '${call['@call']}' are not valid JSON: ${(e as Error).message}.`,
          call['@call'],
        ),
      );
    }
    call = {...call, args};
    const bypassCache = Boolean(options?.bypassCache);
    const key = bypassCache ? undefined : canonicalJsonKey([call.catalogId, call['@call'], args]);
    if (key !== undefined) {
      const settled = this.settledAgentCalls.get(key);
      if (settled !== undefined) {
        // A hit doesn't move the entry: the oldest is evicted first.
        return Promise.resolve(cloneAnswer(settled.value));
      }
      const inFlight = this.inFlightAgentCalls.get(key);
      if (inFlight) {
        if (abortSignal) {
          inFlight.signals.add(abortSignal);
        } else {
          inFlight.hasUnabortedCaller = true;
        }
        return inFlight.promise.then(cloneAnswer);
      }
    }
    const entry = {
      promise: undefined as unknown as Promise<unknown>,
      signals: new Set<AbortSignal>(abortSignal ? [abortSignal] : []),
      hasUnabortedCaller: !abortSignal,
    };
    const release = () => {
      if (key !== undefined && this.inFlightAgentCalls.get(key) === entry) {
        this.inFlightAgentCalls.delete(key);
      }
    };
    const pending = Promise.resolve().then(() => {
      if (this.isDisposed || this._agentFunctionCaller !== caller) {
        release();
        throw new A2uiRpcError(
          `Pending calls for surface '${this.id}' were cancelled.`,
          RpcErrorCode.CANCELLED,
        );
      }
      if (!entry.hasUnabortedCaller && Array.from(entry.signals).every(s => s.aborted)) {
        release();
        return undefined;
      }
      return caller(call).then(
        val => {
          release();
          // An answer from a caller that has since been replaced or cleared
          // is not cached for the new one.
          if (key !== undefined && !this.isDisposed && this._agentFunctionCaller === caller) {
            this.settledAgentCalls.delete(key);
            while (this.settledAgentCalls.size >= this._maxAgentCallCacheEntries) {
              this.evictOldestAgentCall();
            }
            this.settledAgentCalls.set(key, {value: cloneAnswer(val)});
          }
          return val;
        },
        err => {
          release();
          throw err;
        },
      );
    });
    entry.promise = pending;
    if (key !== undefined) {
      this.inFlightAgentCalls.set(key, entry);
      pending.then(release, release);
    }
    return pending;
  }

  /**
   * Synchronous snapshot of the surface's metadata envelope.
   */
  get metadata(): A2uiMetadata | undefined {
    return peekValue(this._metadataSignal);
  }

  /**
   * Replaces the surface's metadata envelope, validating UAX #31 extension
   * keys and emitting changes when structurally modified.
   */
  set metadata(metadata: A2uiMetadata | undefined) {
    const next = cloneMetadata(metadata);
    if (metadataEquals(peekValue(this._metadataSignal), next)) {
      return;
    }
    setValue(this._metadataSignal, next);
    void this._onMetadataChanged.emit(next);
  }

  /**
   * Convenience view of `metadata.extensions`.
   */
  get extensions(): Extensions | undefined {
    return peekValue(this._metadataSignal)?.extensions;
  }

  /**
   * Sets a single extension entry on the surface metadata.
   *
   * Passing `undefined` removes the extension key. Passing `null` stores
   * `null` as an explicit JSON value.
   *
   * @param key Extension identifier (must satisfy UAX #31).
   * @param value Extension payload value.
   */
  setExtension(key: string, value: unknown): void {
    if (value === undefined) {
      this.removeExtension(key);
      return;
    }
    const current = peekValue(this._metadataSignal);
    const nextExtensions: Record<string, unknown> = {
      ...(current?.extensions ?? {}),
      [key]: value,
    };
    this.metadata = {
      ...(current ?? {}),
      extensions: nextExtensions,
    };
  }

  /**
   * Removes an extension entry by key, clearing `metadata` to `undefined` when
   * no metadata entries remain.
   *
   * @param key Extension identifier to remove.
   */
  removeExtension(key: string): void {
    const current = peekValue(this._metadataSignal);
    const currentExtensions = current?.extensions;
    if (!currentExtensions || !(key in currentExtensions)) {
      return;
    }
    const nextExtensions: Record<string, unknown> = {...currentExtensions};
    delete nextExtensions[key];
    const rest: Record<string, unknown> = {...current};
    delete rest.extensions;
    if (Object.keys(nextExtensions).length > 0) {
      this.metadata = {...rest, extensions: nextExtensions};
    } else if (Object.keys(rest).length > 0) {
      this.metadata = rest;
    } else {
      this.metadata = undefined;
    }
  }

  /**
   * Dispatches an action from this surface to registered listeners.
   *
   * Resolves event action payload details, derives `catalogId` from the source
   * component's catalog when it differs from the surface's default catalog,
   * propagates `metadata`, and emits an `ActionPayload` via `onAction`. Local function
   * actions (`functionCall`) are executed locally and are not emitted as agent actions.
   *
   * `payload` may be pending, as the result of `DataContext.resolveAction` is
   * for an event action that waits on asynchronous calls, and its `context`
   * and `userMessage` may hold pending values; all are awaited before the
   * action is emitted. If any of them fails, nothing is emitted: a failure
   * that was already reported, or a cancelled agent call, is not reported
   * again, and any other rejection is reported as an `INVALID_ACTION`.
   *
   * A `userMessage` that is not a non-empty string is left out of the emitted
   * action, whether it was given directly or settled from a pending value.
   * `DataContext.resolveAction` is what reports an `INVALID_ACTION` for an
   * expression that does not resolve to a string.
   *
   * @param payload Action payload (name and context) to dispatch.
   * @param sourceComponentId Identifier of the component that triggered the action.
   * @param metadata Optional metadata envelope to attach to the outbound action.
   * @param sourceCatalogId Optional catalog ID captured from the firing component before async resolution.
   * @return A promise that resolves once all registered listeners have processed the action.
   */
  async dispatchAction(
    payload: any,
    sourceComponentId: string,
    metadata?: A2uiMetadata,
    sourceCatalogId?: string,
  ): Promise<void> {
    const resolvedSourceCatalogId =
      sourceCatalogId ?? this.componentsModel.get(sourceComponentId)?.catalog?.id;
    try {
      if (isThenable(payload)) {
        payload = await payload;
      }
    } catch (e: unknown) {
      await this.reportUnresolvedAction(e);
      return;
    }
    if (!payload || typeof payload !== 'object') {
      return;
    }

    const eventPayload = extractActionTarget(payload);
    if (!eventPayload) {
      return;
    }

    const name = eventPayload.name;
    if (!name || typeof name !== 'string') {
      return;
    }

    let context: Record<string, unknown> = {};
    let resolvedUserMessage: unknown = undefined;
    try {
      const settledContext = settleDeep(eventPayload.context);
      const rawContext = isThenable(settledContext) ? await settledContext : settledContext;
      if (findFailedArgument(rawContext)) {
        return;
      }
      if (rawContext && typeof rawContext === 'object' && !Array.isArray(rawContext)) {
        context = rawContext as Record<string, unknown>;
      }

      if (eventPayload.userMessage !== undefined) {
        const settledMsg = settleDeep(eventPayload.userMessage);
        resolvedUserMessage = isThenable(settledMsg) ? await settledMsg : settledMsg;
        if (findFailedArgument(resolvedUserMessage)) {
          return;
        }
      }
    } catch (e: unknown) {
      await this.reportUnresolvedAction(e);
      return;
    }

    const actionToDispatch: ActionPayload = {
      name,
      surfaceId: this.id,
      sourceComponentId,
      timestamp: new Date().toISOString(),
      context,
    };

    // Emit catalogId when the source component belongs to a catalog other than
    // the surface's default catalog.
    if (
      typeof resolvedSourceCatalogId === 'string' &&
      resolvedSourceCatalogId &&
      resolvedSourceCatalogId !== this.defaultCatalog?.id
    ) {
      actionToDispatch.catalogId = resolvedSourceCatalogId;
    }

    if (typeof resolvedUserMessage === 'string' && resolvedUserMessage.length > 0) {
      actionToDispatch.userMessage = resolvedUserMessage;
    }

    const payloadMetadata = eventPayload.metadata ?? payload.metadata;
    const mergedMetadata = mergeActionMetadata(payloadMetadata, metadata);
    if (mergedMetadata !== undefined) {
      actionToDispatch.metadata = mergedMetadata;
    }

    await this._onAction.emit(actionToDispatch);
  }

  /**
   * Reports a pending action value that rejected, unless the rejection is the
   * cancellation of an agent call.
   */
  private async reportUnresolvedAction(e: unknown): Promise<void> {
    if (isCancellation(e)) return;
    await this.dispatchError({
      code: 'INVALID_ACTION',
      surfaceId: this.id,
      message: `Action could not be resolved: ${
        (e as {message?: string} | undefined)?.message ?? String(e)
      }`,
    });
  }

  /**
   * Dispatches an error from this surface to registered listeners.
   *
   * @param error Error payload to dispatch, conforming to the renderer-to-agent schema.
   * @return A promise that resolves once all registered listeners have processed the error.
   */
  async dispatchError(error: A2uiErrorPayload): Promise<void> {
    await this._onError.emit({
      ...error,
      ...(error.functionCallId !== undefined ? {} : {surfaceId: this.id}),
    });
  }

  /**
   * Dispatches a non-fatal warning from this surface to registered listeners.
   *
   * @param warning The warning payload to dispatch.
   * @return Promise that resolves once listeners have handled the warning.
   */
  async dispatchWarning(warning: A2uiWarningPayload): Promise<void> {
    await this._onWarning.emit({
      ...warning,
      surfaceId: this.id,
    });
  }

  /**
   * Checks a URL against the built-in baseline and this surface's
   * {@link urlSecurityPolicy}.
   *
   * A blocked URL is reported once as a `URL_BLOCKED` warning on
   * {@link onWarning}, carrying a redacted form of the URL (`redactedUrl`:
   * scheme and host, the media type of a `data:` URL, or only the scheme),
   * its context, and `info`. The full URL is never reported, since its path
   * or query may hold the data being exfiltrated.
   *
   * Components and functions usually call `sanitizeUrl` on their
   * `ComponentContext` or `DataContext`, which fill in `info`.
   *
   * A value that isn't a string, such as a missing optional prop or a number
   * from the data model, returns `undefined` without a warning. (For marked
   * component props, `GenericBinder` leaves non-string values unchanged so
   * union variants remain intact.)
   *
   * @param url The URL to check.
   * @param context How the URL is used.
   * @param info Where the URL comes from. The surface ID is filled in.
   * @return The URL to use, possibly rewritten, or `undefined` when blocked.
   */
  sanitizeUrl(url: string, context: UrlContext, info?: UrlCheckInfo): string | undefined {
    if (typeof url !== 'string') return undefined;
    const fullInfo: UrlCheckInfo = {...info, surfaceId: this.id};
    const result = applyUrlSecurityPolicy(this.urlSecurityPolicy, url, context, fullInfo);
    if (result === undefined) this.reportBlockedUrl(url, context, fullInfo);
    return result;
  }

  private reportBlockedUrl(url: string, context: UrlContext, info: UrlCheckInfo): void {
    if (this.isDisposed) return;
    // Keys keep the URL's length, an FNV-1a hash of the full URL, and at most
    // its first MAX_REPORTED_URL_KEY_LENGTH characters, so the report memory
    // stays small for huge URLs without colliding on equal-length suffixes.
    let hash = 0x811c9dc5;
    for (let i = 0; i < url.length; i++) {
      hash ^= url.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    const key = JSON.stringify([
      url.length,
      hash >>> 0,
      url.slice(0, MAX_REPORTED_URL_KEY_LENGTH),
      context,
      info.componentId,
      info.propertyName,
      info.functionName,
    ]);
    if (this.reportedBlockedUrls.has(key)) return;
    if (this.reportedBlockedUrls.size >= MAX_REPORTED_BLOCKED_URLS) {
      // Forget the oldest report; a Set iterates in insertion order.
      const oldest = this.reportedBlockedUrls.values().next().value;
      if (oldest !== undefined) this.reportedBlockedUrls.delete(oldest);
    }
    this.reportedBlockedUrls.add(key);
    const source = info.propertyName
      ? `property '${info.propertyName}'${info.componentId ? ` of '${info.componentId}'` : ''}`
      : info.functionName
        ? `function '${info.functionName}'`
        : 'a component';
    // The full URL may carry the data being exfiltrated in its path or query,
    // so only a redacted form leaves the surface.
    const redactedUrl = redactUrl(url);
    void this.dispatchWarning({
      ...info,
      code: 'URL_BLOCKED',
      message: `The URL security policy blocked ${context === 'embed' ? 'an' : 'a'} ${context} URL (${redactedUrl}) in ${source}.`,
      redactedUrl,
      context,
    });
  }

  /**
   * Disposes the surface, data model, components, and event emitters.
   */
  dispose(): void {
    this.isDisposed = true;
    this._agentFunctionCaller = undefined;
    this.inFlightAgentCalls.clear();
    this.settledAgentCalls.clear();
    this.reportedBlockedUrls.clear();
    this.dataModel.dispose();
    this.componentsModel.dispose();
    this._onAction.dispose();
    this._onError.dispose();
    this._onWarning.dispose();
    this._onMetadataChanged.dispose();
  }
}

/** Default number of settled reactive agent call answers cached per surface. */
const DEFAULT_MAX_AGENT_CALL_CACHE_ENTRIES = 256;

/** Throws a `RangeError` unless `value` is a positive integer. */
function assertMaxAgentCallCacheEntries(value: number): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new RangeError('maxAgentCallCacheEntries must be a positive integer.');
  }
}

/**
 * Copies an agent answer so callers that share it, or read it from the cache,
 * cannot change each other's value by mutating it.
 */
function cloneAnswer<V>(value: V): V {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  try {
    return structuredClone(value);
  } catch {
    // Not cloneable (such as a value holding a function): shared as it is.
    return value;
  }
}

/**
 * Whether an error is the cancellation of a pending agent call, which is not
 * reported.
 */
function isCancellation(e: unknown): boolean {
  return e instanceof A2uiRpcError && e.code === RpcErrorCode.CANCELLED;
}

/**
 * Extracts the inner action target payload (`event` or direct action payload).
 *
 * @param payload Raw action payload object.
 * @return The unwrapped action object, or `null` if none is present.
 */
function extractActionTarget(payload: Record<string, any>): Record<string, any> | null {
  if ('event' in payload && payload.event && typeof payload.event === 'object') {
    return payload.event;
  }
  if ('name' in payload && typeof payload.name === 'string') {
    return payload;
  }
  return null;
}
