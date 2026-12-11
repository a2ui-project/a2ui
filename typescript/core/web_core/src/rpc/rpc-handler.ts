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

import {Catalog, type FunctionApi, FunctionImplementation} from '../catalog/types.js';
import {DataContext, MAX_DYNAMIC_VALUE_DEPTH} from '../resolution/data-context.js';
import {
  isInvalidFunctionCallError,
  resolveArgumentValue,
  withActiveCallCatalogId,
  withAgentCaller,
} from '../resolution/data-context-internal.js';
import {isSignal, getValue} from '../reactivity/signals.js';
import {SurfaceModel} from '../state/surface-model.js';
import {FunctionCall} from '../v1_0/schema/common-types.js';
import {
  CallRendererFunctionMessage,
  AgentFunctionResponseMessage,
} from '../v1_0/schema/agent-to-renderer.js';
import {
  type ActionMessage,
  CallAgentFunctionMessage,
  RendererFunctionResponseMessage,
} from '../v1_0/schema/renderer-to-agent.js';
import type {A2uiClientAction} from '../v0_9/schema/client-to-server.js';
import type {RendererErrorMessage} from '../processing/message-error-mapper.js';
import {isCatalogVersionCompatible} from '../processing/adapters/base.js';
import {findFailedArgument, settleDeep} from '../common/settle_deep.js';
import {PayloadValidator} from '../validation/payload-validator.js';
import {A2uiRpcError, RpcErrorCode} from '../errors.js';

export {A2uiRpcError, RpcErrorCode};

/**
 * Outbound renderer-to-agent action message envelope across v0.9, v0.9.1, and v1.0.
 */
export type OutboundActionMessage =
  | (Omit<ActionMessage, 'action'> & {action: ActionMessage['action'] & {catalogId?: string}})
  | {
      version: 'v0.9' | 'v0.9.1';
      action: A2uiClientAction &
        Pick<ActionMessage['action'], 'userMessage' | 'metadata'> & {catalogId?: string};
    };

/**
 * Callback function type receiving outbound renderer messages intended for the agent.
 */
export type OutboundMessageListener = (
  message:
    | RendererFunctionResponseMessage
    | CallAgentFunctionMessage
    | OutboundActionMessage
    | RendererErrorMessage,
) => void | Promise<void>;

/**
 * Options for configuring an RpcHandler instance.
 */
export interface RpcHandlerOptions {
  /** Catalogs available for function resolution. */
  readonly catalogs: Catalog<any>[];
  /** Listener receiving outbound renderer messages. Required for callAgentFunction. */
  outboundListener?: OutboundMessageListener;
  /** Default timeout in milliseconds for callAgentFunction requests (default: 30000ms). */
  defaultTimeoutMs?: number;
}

/**
 * Options for configuring an outbound callAgentFunction request.
 */
export interface CallOptions {
  /** Explicit identifier for the function call. */
  functionCallId?: string;
  /** Timeout in milliseconds before rejecting with TIMEOUT. */
  timeoutMs?: number;
  /** Protocol version for the outbound message. */
  version?: string;
}

/**
 * Pending agent function callback record.
 */
interface PendingAgentCall {
  surfaceId: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Normalized arguments for outbound agent function invocation.
 */
interface NormalizedAgentCall {
  functionCallId: string;
  call: FunctionCall;
  effectiveTimeoutMs: number;
  version?: string;
}

/**
 * Manages bidirectional RPC function execution between renderer and server agent.
 */
export class RpcHandler {
  private readonly catalogs: Catalog<any>[];
  private outboundListener?: OutboundMessageListener;
  private readonly defaultTimeoutMs: number;
  private readonly pendingAgentCalls = new Map<string, PendingAgentCall>();
  private isDisposed = false;

  /**
   * Initializes a new `RpcHandler` instance with configuration options.
   *
   * @param options Configuration options including catalogs, outbound listener, and timeout.
   */
  constructor(options: RpcHandlerOptions);
  /**
   * Initializes a new `RpcHandler` instance with catalogs and an optional outbound listener.
   *
   * @param catalogs Catalogs available for function resolution.
   * @param outboundListener Optional callback receiving outbound renderer messages.
   */
  constructor(catalogs: Catalog<any>[], outboundListener?: OutboundMessageListener);
  constructor(
    optionsOrCatalogs: RpcHandlerOptions | Catalog<any>[],
    outboundListener?: OutboundMessageListener,
  ) {
    if (Array.isArray(optionsOrCatalogs)) {
      this.catalogs = optionsOrCatalogs;
      this.outboundListener = outboundListener;
      this.defaultTimeoutMs = 30000;
    } else {
      const options = optionsOrCatalogs ?? {};
      this.catalogs = options.catalogs ?? [];
      this.outboundListener = options.outboundListener;
      this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30000;
    }
  }

  /**
   * Whether this RPC handler has been disposed.
   */
  get disposed(): boolean {
    return this.isDisposed;
  }

  /**
   * Executes a remote renderer function requested by the server agent.
   *
   * @param message Inbound callRendererFunction message.
   * @param context DataContext for function execution.
   * @param isUserActivated Whether execution occurs in an active user gesture context.
   * @return A promise resolving to the renderer function response message.
   */
  async handleCallRendererFunction(
    message: CallRendererFunctionMessage,
    context?: DataContext,
    isUserActivated: boolean = false,
  ): Promise<RendererFunctionResponseMessage> {
    const validationError = this.validateInboundMessage(message);
    if (validationError) {
      await this.emitOutboundResponse(validationError);
      return validationError;
    }

    const msgRecord = message as unknown as Record<string, unknown>;
    const version = msgRecord['version'] as CallRendererFunctionMessage['version'];
    const crf = msgRecord['callRendererFunction'] as Record<string, unknown>;
    const surfaceId = crf['surfaceId'] as string | undefined;
    const functionCallId = crf['functionCallId'] as string;
    const callFunction = crf['callFunction'] as Record<string, unknown>;
    if (surfaceId !== undefined && context?.surface?.id !== surfaceId) {
      const errorResponse = this.createResponseError(
        functionCallId,
        RpcErrorCode.INVALID_FUNCTION_CALL,
        `Surface not found: ${surfaceId}`,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }
    const call = (callFunction['@call'] ?? callFunction['call']) as string;
    const catalogId = callFunction['catalogId'] as string | undefined;
    const args = callFunction['args'] as Record<string, unknown> | undefined;

    const resolved = this.resolveFunctionImplementation(catalogId, call, context, version);
    if (typeof (resolved as {error?: unknown}).error === 'string') {
      const errRes = resolved as {error: string};
      const errorResponse = this.createResponseError(
        functionCallId,
        RpcErrorCode.INVALID_FUNCTION_CALL,
        errRes.error,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }
    const resolvedOk = resolved as {
      funcImpl: FunctionImplementation;
      catalog: Catalog<any, FunctionImplementation>;
    };

    const accessError = this.checkExecutionPermissions(resolvedOk.funcImpl, call, isUserActivated);
    if (accessError) {
      const errorResponse = this.createResponseError(
        functionCallId,
        RpcErrorCode.INVALID_FUNCTION_CALL,
        accessError,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }

    const effectiveContext = withAgentCaller(
      this.ensureDataContext(context, resolvedOk.catalog, functionCallId),
      isUserActivated,
    );
    const scopedContext = resolvedOk.catalog.id
      ? withActiveCallCatalogId(effectiveContext, resolvedOk.catalog.id, resolvedOk.catalog)
      : effectiveContext;
    const nestedAccessError = this.checkNestedArgumentPermissions(
      args,
      scopedContext,
      resolvedOk.catalog,
      isUserActivated,
    );
    if (nestedAccessError) {
      const errorResponse = this.createResponseError(
        functionCallId,
        nestedAccessError.code,
        nestedAccessError.message,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }

    const resolvedArgsResult = this.resolveDynamicArguments(args, scopedContext, isUserActivated);
    if (typeof (resolvedArgsResult as {error?: unknown}).error === 'string') {
      const errArgs = resolvedArgsResult as {error: string; code: RpcErrorCode};
      const errorResponse = this.createResponseError(
        functionCallId,
        errArgs.code,
        errArgs.error,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }

    const settledResult = await this.settleResolvedArguments(
      (resolvedArgsResult as {args: Record<string, unknown> | undefined}).args,
    );
    if (typeof (settledResult as {error?: unknown}).error === 'string') {
      const errSettled = settledResult as {error: string; code: RpcErrorCode};
      const errorResponse = this.createResponseError(
        functionCallId,
        errSettled.code,
        errSettled.error,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }

    const parsedArgsResult = this.parseArguments(
      resolvedOk.catalog,
      resolvedOk.funcImpl,
      (settledResult as {args: Record<string, unknown> | undefined}).args,
      call,
    );
    if (typeof (parsedArgsResult as {error?: unknown}).error === 'string') {
      const errParsed = parsedArgsResult as {error: string};
      const errorResponse = this.createResponseError(
        functionCallId,
        RpcErrorCode.INVALID_FUNCTION_CALL,
        errParsed.error,
        version,
      );
      await this.emitOutboundResponse(errorResponse);
      return errorResponse;
    }

    const response = await this.executeFunctionSafely(
      resolvedOk.funcImpl,
      (parsedArgsResult as {args: Record<string, unknown>}).args,
      scopedContext,
      functionCallId,
      version,
    );
    await this.emitOutboundResponse(response);
    return response;
  }

  /**
   * Processes an inbound agent function response to resolve or reject the matching pending outbound call.
   *
   * @param message Inbound agent function response message.
   */
  handleAgentFunctionResponse(message: AgentFunctionResponseMessage): void {
    const msgRecord = message as unknown as Record<string, unknown> | undefined;
    const afr = msgRecord?.['agentFunctionResponse'] as Record<string, unknown> | undefined;
    if (!afr) return;
    const functionCallId = afr['functionCallId'] as string;
    const value = afr['value'];
    const error = afr['error'] as Record<string, unknown> | undefined;
    const pending = this.pendingAgentCalls.get(functionCallId);
    if (!pending) return;

    this.pendingAgentCalls.delete(functionCallId);
    if (error) {
      const errCode = (error['code'] as string | undefined) ?? RpcErrorCode.UNKNOWN_ERROR;
      const errMsg = (error['message'] as string | undefined) ?? 'Agent function execution failed';
      pending.reject(new A2uiRpcError(errMsg, errCode, functionCallId, error));
    } else {
      pending.resolve(value);
    }
  }

  /**
   * Invokes a remote function on the server agent using an options bag.
   *
   * @template T Expected return value type of the agent function.
   * @param surfaceId Identifier of the surface requesting execution.
   * @param call Function call details.
   * @param options Optional invocation options (custom functionCallId, timeoutMs).
   * @return A promise resolving to the agent function return value.
   * @throws {A2uiRpcError} If the handler is disposed, no listener is configured, the call is invalid or duplicate, or invocation times out or fails.
   */
  callAgentFunction<T = unknown>(
    surfaceId: string,
    call: FunctionCall,
    options?: CallOptions,
  ): Promise<T> {
    if (this.isDisposed) {
      return Promise.reject(
        new A2uiRpcError('RpcHandler has been disposed.', RpcErrorCode.DISPOSED),
      );
    }
    if (!this.outboundListener) {
      return Promise.reject(
        new A2uiRpcError(
          'Cannot call agent function without outboundListener configured.',
          RpcErrorCode.NO_LISTENER,
        ),
      );
    }

    const callRecord = call as unknown as Record<string, unknown> | undefined;
    const callName = (callRecord?.['@call'] ?? callRecord?.['call']) as string | undefined;
    if (!call || !callName) {
      return Promise.reject(
        new A2uiRpcError(
          'Missing or invalid function call name.',
          RpcErrorCode.INVALID_FUNCTION_CALL,
        ),
      );
    }

    const opts = options ?? {};
    const functionCallId = opts.functionCallId ?? this.generateFunctionCallId();
    const effectiveTimeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;

    if (this.pendingAgentCalls.has(functionCallId)) {
      return Promise.reject(
        new A2uiRpcError(
          `A call with functionCallId '${functionCallId}' is already pending.`,
          RpcErrorCode.DUPLICATE,
          functionCallId,
        ),
      );
    }

    const normalized: NormalizedAgentCall = {
      functionCallId,
      call,
      effectiveTimeoutMs,
      version: opts.version,
    };

    return this.dispatchAgentCall<T>(surfaceId, normalized);
  }

  /**
   * Cancels all pending agent function calls originating from the given surface.
   *
   * Each pending call is rejected with an `A2uiRpcError` whose code is
   * `CANCELLED`. `DataContext` does not report such a rejection, so a
   * renderer may call this to reset a surface that it keeps.
   *
   * @param surfaceId Identifier of the surface whose pending calls should be cancelled.
   */
  cancelSurfaceCalls(surfaceId: string): void {
    for (const [id, pending] of Array.from(this.pendingAgentCalls.entries())) {
      if (pending.surfaceId === surfaceId) {
        pending.reject(
          new A2uiRpcError(
            `Pending calls for surface '${surfaceId}' were cancelled.`,
            RpcErrorCode.CANCELLED,
            id,
          ),
        );
      }
    }
  }

  /**
   * Disposes the RPC handler: cancels all pending agent function calls with a
   * `CANCELLED` error, rejects later calls with `DISPOSED`, and removes the
   * outbound listener.
   *
   * @param reason Optional reason, added to the `CANCELLED` error messages.
   */
  dispose(reason?: string): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.outboundListener = undefined;
    const suffix = reason !== undefined && reason.length > 0 ? `: ${reason}` : '.';
    for (const [id, pending] of Array.from(this.pendingAgentCalls.entries())) {
      pending.reject(
        new A2uiRpcError(
          `RpcHandler disposed while call '${id}' was pending${suffix}`,
          RpcErrorCode.CANCELLED,
          id,
        ),
      );
    }
    this.pendingAgentCalls.clear();
  }

  /**
   * Sends an outbound renderer response message to the outbound listener.
   *
   * @param response Renderer function response message to transmit.
   */
  private async emitOutboundResponse(response: RendererFunctionResponseMessage): Promise<void> {
    if (this.outboundListener) {
      try {
        const res = this.outboundListener(response);
        if (res && typeof (res as any).catch === 'function') {
          await res;
        }
      } catch {
        // Outbound listener errors should not mask execution response
      }
    }
  }

  /**
   * Validates an inbound renderer function call message.
   *
   * @param message Inbound message to validate.
   * @return An error response if validation fails; otherwise `null`.
   */
  private validateInboundMessage(
    message: CallRendererFunctionMessage,
  ): RendererFunctionResponseMessage | null {
    if (!message) {
      return this.createResponseError(
        'unknown',
        RpcErrorCode.INVALID_FUNCTION_CALL,
        'Inbound message is null or undefined.',
        'unknown',
      );
    }
    const msgRecord = message as unknown as Record<string, unknown>;
    const version = msgRecord['version'] as string;
    const crf = msgRecord['callRendererFunction'] as Record<string, unknown> | undefined;
    const callId = (crf?.['functionCallId'] as string | undefined) ?? 'unknown';
    if (this.isDisposed) {
      return this.createResponseError(
        callId,
        RpcErrorCode.DISPOSED,
        'RpcHandler has been disposed.',
        version,
      );
    }
    if (!crf?.['callFunction']) {
      return this.createResponseError(
        callId,
        RpcErrorCode.INVALID_FUNCTION_CALL,
        'Malformed message: missing callRendererFunction or callFunction.',
        version,
      );
    }
    return null;
  }

  /**
   * Resolves the catalog and function implementation for the requested call.
   *
   * @param catalogId Optional catalog identifier specified in the call.
   * @param call Function name to resolve.
   * @param context Optional data context providing a default surface catalog.
   * @param expectedVersion Optional protocol version to check compatibility against.
   * @return The resolved function implementation and catalog, or an error descriptor.
   */
  private resolveFunctionImplementation(
    catalogId: string | undefined,
    call: string,
    context?: DataContext,
    expectedVersion?: string,
  ): {funcImpl: FunctionImplementation; catalog: Catalog<any>} | {error: string} {
    let catalog: Catalog<any> | undefined;
    if (catalogId) {
      const surfaceCatalog = context?.surface?.availableCatalogs?.get(catalogId);
      const handlerCatalog = this.catalogs.find(c => c.id === catalogId);
      const surfaceFunc = surfaceCatalog?.functions?.get(call);
      catalog =
        typeof (surfaceFunc as Partial<FunctionImplementation> | undefined)?.execute === 'function'
          ? surfaceCatalog
          : (handlerCatalog ?? surfaceCatalog);
      if (!catalog) {
        return {error: `Catalog not found: ${catalogId}`};
      }
    }

    if (!catalog) {
      return {error: 'No catalog available for function resolution.'};
    }

    if (catalog.protocolVersion && expectedVersion) {
      if (!isCatalogVersionCompatible(catalog.protocolVersion, expectedVersion)) {
        return {
          error: `Catalog '${catalog.id}' specification version (${catalog.protocolVersion}) does not match message protocol version (${expectedVersion}).`,
        };
      }
    }

    const funcImpl = catalog.functions?.get(call);
    if (!funcImpl) {
      return {error: `Function not found: ${call}`};
    }
    return {funcImpl, catalog};
  }

  /**
   * Ensures a valid DataContext is available for dynamic argument resolution and function execution.
   *
   * @param context Optional context supplied by the caller.
   * @param catalog Resolved target catalog.
   * @param functionCallId Function call identifier for fallback surface naming.
   * @return A DataContext backed by the caller's surface or an isolated empty fallback surface.
   */
  private ensureDataContext(
    context: DataContext | undefined,
    catalog: Catalog<any>,
    functionCallId: string,
  ): DataContext {
    if (context instanceof DataContext && context.surface) {
      return context;
    }
    const availableCatalogs = new Map<string, Catalog<any>>();
    for (const cat of this.catalogs) {
      if (
        catalog.protocolVersion &&
        cat.protocolVersion &&
        isCatalogVersionCompatible(catalog.protocolVersion, cat.protocolVersion)
      ) {
        availableCatalogs.set(cat.id, cat);
      }
    }
    availableCatalogs.set(catalog.id, catalog);
    const fallbackSurface = new SurfaceModel(
      `_rpc_fallback_${functionCallId || 'default'}`,
      catalog,
      availableCatalogs,
    );
    return new DataContext(fallbackSurface, '/');
  }

  /**
   * Resolves dynamic values (`@path` bindings and `@call` expressions) inside function arguments.
   *
   * @param args Raw arguments dictionary from the call payload.
   * @param context DataContext used to evaluate dynamic expressions.
   * @param isUserActivated Whether execution occurs in an active user gesture context.
   * @return The resolved arguments dictionary, or an error descriptor if expression evaluation fails.
   */
  private resolveDynamicArguments(
    args: Record<string, unknown> | undefined,
    context: DataContext,
    isUserActivated: boolean,
  ): {args: Record<string, unknown> | undefined} | {error: string; code: RpcErrorCode} {
    if (args === undefined || typeof args !== 'object' || args === null || Array.isArray(args)) {
      return {args};
    }
    const resolvedArgs: Record<string, unknown> = {};
    let expressionError: string | undefined;
    let errorCode: RpcErrorCode = RpcErrorCode.EXECUTION_ERROR;
    const errorSub = context.surface?.onError.subscribe(err => {
      if (!expressionError && err?.code === 'EXPRESSION_ERROR') {
        expressionError = err.message || 'An error occurred during function execution.';
      }
    });
    try {
      for (const [key, val] of Object.entries(args)) {
        // The agent is waiting for this response, so a nested call the
        // renderer does not implement fails here instead of being sent back
        // to the agent. Keys stay own properties, `"__proto__"` included.
        Object.defineProperty(resolvedArgs, key, {
          value: resolveArgumentValue(context, val, 1, isUserActivated, {
            allowAgentRouting: false,
          }),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    } catch (err: unknown) {
      if (isInvalidFunctionCallError(err)) {
        errorCode = RpcErrorCode.INVALID_FUNCTION_CALL;
      }
      expressionError =
        this.extractErrorMessage(err) || 'An error occurred during function execution.';
    } finally {
      errorSub?.unsubscribe();
    }
    if (expressionError) {
      return {error: expressionError, code: errorCode};
    }
    return {args: resolvedArgs};
  }

  private async settleResolvedArguments(
    rawArgs: Record<string, unknown> | undefined,
  ): Promise<{args: Record<string, unknown> | undefined} | {error: string; code: RpcErrorCode}> {
    let settledArgs: Record<string, unknown> | undefined;
    try {
      settledArgs = (await settleDeep(rawArgs)) as Record<string, unknown> | undefined;
    } catch (err: unknown) {
      return {
        error: this.extractErrorMessage(err) || 'An error occurred during function execution.',
        code: isInvalidFunctionCallError(err)
          ? RpcErrorCode.INVALID_FUNCTION_CALL
          : RpcErrorCode.EXECUTION_ERROR,
      };
    }
    const failedArg = findFailedArgument(settledArgs);
    if (failedArg) {
      return {
        error:
          (failedArg.error === undefined ? '' : this.extractErrorMessage(failedArg.error)) ||
          'An argument of the function call could not be resolved.',
        code: isInvalidFunctionCallError(failedArg.error)
          ? RpcErrorCode.INVALID_FUNCTION_CALL
          : RpcErrorCode.EXECUTION_ERROR,
      };
    }
    return {args: settledArgs};
  }

  private checkNestedArgumentPermissions(
    args: Record<string, unknown> | undefined,
    context: DataContext,
    activeCatalog: Catalog<any>,
    isUserActivated: boolean,
  ): {code: RpcErrorCode; message: string} | null {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return null;
    }
    const stack: Array<{value: unknown; depth: number}> = Object.values(args)
      .reverse()
      .map(value => ({value, depth: 0}));
    let exceededMaxDepth = false;
    while (stack.length > 0) {
      const {value, depth} = stack.pop()!;
      if (depth > MAX_DYNAMIC_VALUE_DEPTH) {
        exceededMaxDepth = true;
        continue;
      }
      const step = this.inspectNestedNode(value, context, activeCatalog, isUserActivated);
      if (step.error) {
        return {code: RpcErrorCode.INVALID_FUNCTION_CALL, message: step.error};
      }
      for (let i = step.children.length - 1; i >= 0; i--) {
        stack.push({value: step.children[i], depth: depth + 1});
      }
    }
    if (exceededMaxDepth) {
      return {
        code: RpcErrorCode.EXECUTION_ERROR,
        message: `Maximum dynamic value nesting depth exceeded (${MAX_DYNAMIC_VALUE_DEPTH})`,
      };
    }
    return null;
  }

  private inspectNestedNode(
    value: unknown,
    context: DataContext,
    activeCatalog: Catalog<any>,
    isUserActivated: boolean,
  ): {error?: string; children: unknown[]} {
    if (Array.isArray(value)) {
      return {children: value};
    }
    if (!value || typeof value !== 'object') {
      return {children: []};
    }
    const rec = value as Record<string, unknown>;
    if (typeof rec['@call'] === 'string') {
      const error = this.checkNestedCallRecord(rec, context, activeCatalog, isUserActivated);
      if (error) {
        return {error, children: []};
      }
      const rawArgs = rec['args'];
      if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
        return {children: Object.values(rawArgs as Record<string, unknown>)};
      }
      return {children: rawArgs !== undefined ? [rawArgs] : []};
    }
    return {children: Object.values(rec)};
  }

  private checkNestedCallRecord(
    rec: Record<string, unknown>,
    context: DataContext,
    activeCatalog: Catalog<any>,
    isUserActivated: boolean,
  ): string | null {
    const callName = rec['@call'];
    if (typeof callName !== 'string' || callName.startsWith('@')) {
      return null;
    }
    const cat = this.resolveNestedCallCatalog(rec, context, activeCatalog);
    const fn = cat?.functions?.get(callName);
    if (!fn) return null;
    return this.checkExecutionPermissions(fn, callName, isUserActivated);
  }

  private resolveNestedCallCatalog(
    callObj: Record<string, unknown>,
    context: DataContext,
    activeCatalog: Catalog<any>,
  ): Catalog<any> | undefined {
    const rawCatalogId = callObj['catalogId'];
    if ('catalogId' in callObj && rawCatalogId !== undefined && typeof rawCatalogId !== 'string') {
      return undefined;
    }
    if (typeof rawCatalogId === 'string') {
      if (activeCatalog.id === rawCatalogId) {
        return activeCatalog;
      }
      const surface = context.surface;
      return (
        surface?.availableCatalogs?.get(rawCatalogId) ??
        (surface?.defaultCatalog?.id === rawCatalogId ? surface.defaultCatalog : undefined)
      );
    }
    return context.surface?.defaultCatalog;
  }

  /**
   * Verifies caller boundary permissions and user activation requirements for a function.
   *
   * @param funcImpl Function declaration or implementation to inspect.
   * @param call Function name being invoked.
   * @param isUserActivated Whether execution occurs within an active user gesture context.
   * @return An error message if permissions are not satisfied; otherwise `null`.
   */
  private checkExecutionPermissions(
    funcImpl: Pick<FunctionApi, 'allowedCallers' | 'requiresUserActivation'>,
    call: string,
    isUserActivated: boolean,
  ): string | null {
    const boundary = funcImpl.allowedCallers ?? 'rendererOnly';
    const isAllowedCaller = boundary === 'rendererOrAgent' || boundary === 'agentOnly';
    if (!isAllowedCaller) {
      return `Function '${call}' cannot be called by agent (allowedCallers is ${boundary}).`;
    }
    if (funcImpl.requiresUserActivation && !isUserActivated) {
      return `Function '${call}' requires user activation context to execute.`;
    }
    return null;
  }

  /**
   * Validates and parses function arguments against the catalog function schema.
   *
   * @param catalog Catalog declaring the function.
   * @param _funcImpl Function implementation.
   * @param args Raw argument dictionary.
   * @param call Function name being invoked.
   * @return Parsed arguments on success, or an error descriptor on validation failure.
   */
  private parseArguments(
    catalog: Catalog<any>,
    _funcImpl: FunctionImplementation,
    args: Record<string, unknown> | undefined,
    call: string,
  ): {args: Record<string, unknown>} | {error: string} {
    try {
      const parsed = new PayloadValidator(catalog, {allowUnknownElements: false}).validateFunction(
        call,
        args,
      );
      return {args: parsed};
    } catch (err: unknown) {
      const errMsg = this.extractErrorMessage(err);
      return {error: `Invalid function arguments for '${call}': ${errMsg}`};
    }
  }

  /**
   * Executes a catalog function implementation, catching unhandled exceptions and formatting the response.
   *
   * Unwraps reactive signals and maps any thrown errors to an `EXECUTION_ERROR` response.
   *
   * @param funcImpl Function implementation to execute.
   * @param args Validated function arguments.
   * @param context Data context for function evaluation.
   * @param functionCallId Identifier of the function call.
   * @param version Protocol version for the response message.
   * @return A promise resolving to the renderer function response message.
   */
  private async executeFunctionSafely(
    funcImpl: FunctionImplementation,
    args: Record<string, unknown>,
    context: DataContext,
    functionCallId: string,
    version: string,
  ): Promise<RendererFunctionResponseMessage> {
    const respVersion = (version || '1.0') as RendererFunctionResponseMessage['version'];
    try {
      const rawResult = await Promise.resolve(funcImpl.execute(args, context));
      const unwrapped = isSignal(rawResult) ? getValue(rawResult) : rawResult;
      const value = unwrapped !== undefined ? unwrapped : null;
      return {
        'version': respVersion,
        'rendererFunctionResponse': {
          'functionCallId': functionCallId,
          'value': value,
        },
      };
    } catch (err: unknown) {
      const errMsg = this.extractErrorMessage(err);
      const code = isInvalidFunctionCallError(err)
        ? RpcErrorCode.INVALID_FUNCTION_CALL
        : RpcErrorCode.EXECUTION_ERROR;
      return {
        'version': respVersion,
        'rendererFunctionResponse': {
          'functionCallId': functionCallId,
          'error': {
            'code': code,
            'message': errMsg || 'An error occurred during function execution.',
          },
        },
      };
    }
  }

  /**
   * Generates a unique function call identifier.
   *
   * @return A unique call identifier string.
   */
  private generateFunctionCallId(): string {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    const randSuffix = Math.random().toString(36).substring(2, 15).padEnd(13, '0');
    return `call-${Date.now()}-${randSuffix}`;
  }

  /**
   * Dispatches an outbound agent function call and registers a pending promise with timeout handling.
   *
   * @template T Expected return value type.
   * @param surfaceId Identifier of the surface initiating the call.
   * @param callInfo Normalized agent call parameters.
   * @return A promise resolving to the agent function return value.
   */
  private dispatchAgentCall<T = unknown>(
    surfaceId: string,
    callInfo: NormalizedAgentCall,
  ): Promise<T> {
    const {functionCallId, call, effectiveTimeoutMs, version} = callInfo;

    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.pendingAgentCalls.delete(functionCallId);
      };

      const callRec = call as unknown as Record<string, unknown>;
      const callName = ((callRec['@call'] ?? callRec['call']) || 'unknown') as string;
      timer = this.createTimeoutTimer(
        functionCallId,
        callName,
        effectiveTimeoutMs,
        cleanup,
        reject,
      );

      this.pendingAgentCalls.set(functionCallId, {
        surfaceId,
        resolve: val => {
          cleanup();
          resolve(val as T);
        },
        reject: err => {
          cleanup();
          reject(err);
        },
      });

      this.sendOutboundMessage(surfaceId, functionCallId, call, version, cleanup, reject);
    });
  }

  /**
   * Creates a timeout timer for a pending agent function call.
   *
   * @param functionCallId Identifier of the pending function call.
   * @param callName Name of the function being called.
   * @param timeoutMs Duration in milliseconds before timeout expiry.
   * @param cleanup Teardown callback to invoke when the timer fires.
   * @param reject Rejection callback to reject the pending promise with a `TIMEOUT` error.
   * @return The timer handle, or `undefined` if timeout is disabled.
   */
  private createTimeoutTimer(
    functionCallId: string,
    callName: string,
    timeoutMs: number,
    cleanup: () => void,
    reject: (err: Error) => void,
  ): ReturnType<typeof setTimeout> | undefined {
    if (timeoutMs <= 0) return undefined;
    return setTimeout(() => {
      if (this.pendingAgentCalls.delete(functionCallId)) {
        cleanup();
        reject(
          new A2uiRpcError(
            `Agent function call '${callName}' timed out after ${timeoutMs}ms.`,
            RpcErrorCode.TIMEOUT,
            functionCallId,
          ),
        );
      }
    }, timeoutMs);
  }

  /**
   * Transmits an outbound callAgentFunction message to the registered outbound listener.
   *
   * @param surfaceId Identifier of the surface initiating the call.
   * @param functionCallId Identifier of the function call.
   * @param call Function call specification.
   * @param version Optional protocol version string.
   * @param cleanup Teardown callback invoked on failure.
   * @param reject Rejection callback invoked if transmission throws or rejects.
   */
  private sendOutboundMessage(
    surfaceId: string,
    functionCallId: string,
    call: FunctionCall,
    version: string | undefined,
    cleanup: () => void,
    reject: (reason?: any) => void,
  ): void {
    // callAgentFunction only exists in v1.0, whose FunctionCall names the function with
    // '@call'. Rewrite a v0.9-style `call` key so the outbound message is valid on the wire.
    const callRecord = call as unknown as Record<string, unknown>;
    const callName = callRecord['@call'] ?? callRecord['call'];
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(callRecord)) {
      if (k !== 'call' && k !== '@call') {
        rest[k] = v;
      }
    }
    const callFunction = {'@call': callName, ...rest} as FunctionCall;
    const outboundMsg: CallAgentFunctionMessage = {
      'version': (version || '1.0') as CallAgentFunctionMessage['version'],
      'callAgentFunction': {
        'surfaceId': surfaceId,
        'functionCallId': functionCallId,
        'callFunction': callFunction,
      },
    };

    try {
      const result = this.outboundListener!(outboundMsg);
      if (result && typeof (result as any).catch === 'function') {
        (result as Promise<void>).catch(err => {
          cleanup();
          reject(err);
        });
      }
    } catch (err) {
      cleanup();
      reject(err);
    }
  }

  /**
   * Extracts a human-readable message string from an unknown error value.
   *
   * @param err Unknown error caught in a try/catch block.
   * @return Formatted error message string.
   */
  private extractErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  /**
   * Constructs a renderer function error response message.
   *
   * @param functionCallId Identifier of the function call that failed.
   * @param code RPC error code or string category.
   * @param message Human-readable error description.
   * @param version Protocol version string.
   * @return Formatted renderer function response message containing the error.
   */
  private createResponseError(
    functionCallId: string,
    code: RpcErrorCode | string,
    message: string,
    version: string,
  ): RendererFunctionResponseMessage {
    return {
      'version': (version || '1.0') as RendererFunctionResponseMessage['version'],
      'rendererFunctionResponse': {
        'functionCallId': functionCallId,
        'error': {'code': code, 'message': message},
      },
    };
  }
}
