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

import type {UrlContext} from './security/url_security_policy.js';

/** Internal extension of `ErrorConstructor` adding V8 `captureStackTrace` support. */
interface V8ErrorConstructor extends ErrorConstructor {
  /** Captures a V8 stack trace onto the target object. */
  captureStackTrace(targetObject: object, constructorOpt?: Function): void;
}

/**
 * Structured validation or processing error detail for a specific field path.
 */
export interface A2uiErrorDetail {
  /** RFC 6901 JSON Pointer path to the offending field. */
  path: string;
  /** Machine-readable error code. */
  code: string;
  /** Human-readable error message. */
  message: string;
  /** Optional target surface identifier. */
  surfaceId?: string;
}

/**
 * Optional context metadata for A2UI errors.
 */
export interface A2uiErrorContext {
  /** RFC 6901 JSON Pointer path to the offending field. */
  path?: string;
  /** Target surface identifier. */
  surfaceId?: string;
  /** Correlated RPC function call identifier. */
  functionCallId?: string;
}

/**
 * Base class for all A2UI specific errors.
 *
 * Includes a machine-readable `code` for categorical handling and ensures
 * proper stack trace capturing.
 *
 * @example
 * ```ts
 * throw new A2uiError('Failed to process payload', 'PROCESSING_ERROR');
 * ```
 */
export class A2uiError extends Error {
  /** Machine-readable string identifying the error category. */
  public readonly code: string;
  /** Optional RFC 6901 JSON Pointer path to the offending field. */
  public path?: string;
  /** Optional target surface identifier. */
  public surfaceId?: string;
  /** Optional correlated RPC function call identifier. */
  public functionCallId?: string;

  /**
   * Initializes a new `A2uiError` instance.
   *
   * @param message Human-readable error description.
   * @param code Machine-readable error category code.
   * @param context Optional error context metadata (path, surfaceId, functionCallId).
   */
  constructor(message: string, code: string = 'UNKNOWN_ERROR', context?: A2uiErrorContext) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    if (context?.path !== undefined) this.path = context.path;
    if (context?.surfaceId !== undefined) this.surfaceId = context.surfaceId;
    if (context?.functionCallId !== undefined) {
      this.functionCallId = context.functionCallId;
    }

    // Maintains proper stack trace for where our error was thrown (only available on V8)
    if ((Error as V8ErrorConstructor).captureStackTrace) {
      (Error as V8ErrorConstructor).captureStackTrace(this, this.constructor);
    }
  }
}

/**
 * Error thrown when JSON validation fails or schema validation mismatches occur.
 */
export class A2uiValidationError extends A2uiError {
  /**
   * Initializes a new `A2uiValidationError` instance.
   *
   * @param message Error description detailing the validation failure.
   * @param details Additional error context or Zod validation issues.
   * @param code Optional error category code.
   * @param context Optional error context metadata.
   */
  constructor(
    message: string,
    public readonly details?: any,
    code: string = 'VALIDATION_ERROR',
    context?: A2uiErrorContext,
  ) {
    super(message, code, context);
  }
}

/**
 * Error thrown during DataModel mutations (invalid paths, type mismatches).
 */
export class A2uiDataError extends A2uiError {
  /**
   * Initializes a new `A2uiDataError` instance.
   *
   * @param message Error description.
   * @param path Target data model path where the mutation failed.
   * @param surfaceId Optional target surface identifier.
   */
  constructor(message: string, path?: string, surfaceId?: string) {
    super(message, 'DATA_ERROR', {path, surfaceId});
  }
}

/**
 * Error thrown during string interpolation and function evaluation.
 */
export class A2uiExpressionError extends A2uiError {
  /**
   * Initializes a new `A2uiExpressionError` instance.
   *
   * @param message Error description.
   * @param expression Evaluated expression string.
   * @param details Additional error details.
   * @param context Optional error context metadata.
   */
  constructor(
    message: string,
    public readonly expression?: string,
    public readonly details?: any,
    context?: A2uiErrorContext,
  ) {
    super(message, 'EXPRESSION_ERROR', context);
  }
}

/**
 * Error thrown when the URL security policy blocks a URL that a function was
 * asked to open or fetch, such as the URL of `openUrl`. Surfaces report it with
 * the code `URL_BLOCKED`.
 *
 * It extends `A2uiExpressionError`, so code that catches expression errors
 * keeps catching it.
 */
export class A2uiUrlBlockedError extends A2uiExpressionError {
  /** Always `'URL_BLOCKED'`. */
  public override readonly code: string = 'URL_BLOCKED';
  /** Redacted form of the blocked URL, safe for diagnostics. */
  public readonly redactedUrl?: string;
  /** URL context in which the URL was blocked (e.g. `'navigation'`). */
  public readonly urlContext?: UrlContext;

  /**
   * Initializes a new `A2uiUrlBlockedError` instance.
   *
   * @param message Error description.
   * @param functionName Name of the function whose URL was blocked.
   * @param context Optional error context metadata.
   * @param details Optional redacted URL and URL context metadata.
   */
  constructor(
    message: string,
    functionName?: string,
    context?: A2uiErrorContext,
    details?: {redactedUrl?: string; urlContext?: UrlContext},
  ) {
    super(message, functionName, undefined, context);
    this.redactedUrl = details?.redactedUrl;
    this.urlContext = details?.urlContext;
  }
}

/**
 * Error thrown for structural issues in the UI tree (missing surfaces, duplicate components).
 */
export class A2uiStateError extends A2uiError {
  /**
   * Initializes a new `A2uiStateError` instance.
   *
   * @param message Error description.
   * @param context Optional error context metadata.
   */
  constructor(message: string, context?: A2uiErrorContext) {
    super(message, 'STATE_ERROR', context);
  }
}

/**
 * Error thrown during catalog management, loading, or resolution.
 *
 * Raised when a catalog declares no protocol version, fails schema validation,
 * or when a function call or component references an unresolvable catalog ID.
 */
export class A2uiCatalogError extends A2uiError {
  /**
   * Initializes a new `A2uiCatalogError` instance.
   *
   * @param message Human-readable error description.
   * @param code Machine-readable error category code. Defaults to `'CATALOG_ERROR'`.
   * @param context Optional error context metadata.
   */
  constructor(message: string, code: string = 'CATALOG_ERROR', context?: A2uiErrorContext) {
    super(message, code, context);
  }
}

/**
 * Error thrown when component tree integrity checks fail (duplicate IDs, dangling references, missing root).
 */
export class A2uiIntegrityError extends A2uiValidationError {
  /**
   * Initializes a new `A2uiIntegrityError` instance.
   *
   * @param message Error description.
   * @param details Additional error details.
   * @param code Error category code. Defaults to 'INTEGRITY_ERROR'.
   * @param context Optional error context metadata.
   */
  constructor(
    message: string,
    details?: any,
    code: string = 'INTEGRITY_ERROR',
    context?: A2uiErrorContext,
  ) {
    super(message, details, code, context);
    this.name = 'A2uiIntegrityError';
  }
}

/**
 * Error thrown when the global recursion depth limit is exceeded.
 */
export class A2uiRecursionError extends A2uiValidationError {
  /**
   * Initializes a new `A2uiRecursionError` instance.
   *
   * @param message Error description.
   * @param details Additional error details.
   * @param code Error category code. Defaults to 'RECURSION_ERROR'.
   * @param context Optional error context metadata.
   */
  constructor(
    message: string,
    details?: any,
    code: string = 'RECURSION_ERROR',
    context?: A2uiErrorContext,
  ) {
    super(message, details, code, context);
    this.name = 'A2uiRecursionError';
  }
}

/**
 * Standard error codes for A2UI RPC failures.
 */
export enum RpcErrorCode {
  /** Malformed, missing, or unsupported function call payload or name. */
  INVALID_FUNCTION_CALL = 'INVALID_FUNCTION_CALL',

  /** Runtime failure or unhandled exception during function execution. */
  EXECUTION_ERROR = 'EXECUTION_ERROR',

  /** Requested function that is not registered in any available catalog. */
  UNKNOWN_FUNCTION = 'UNKNOWN_FUNCTION',

  /** Unspecified or unrecognized error condition. */
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',

  /** Remote function call that timed out before receiving a response. */
  TIMEOUT = 'TIMEOUT',

  /** Function call that was cancelled or aborted before completing. */
  CANCELLED = 'CANCELLED',

  /** RPC handler disposal while a function call was pending or initiated. */
  DISPOSED = 'DISPOSED',

  /** Duplicate function call identifier that is already pending. */
  DUPLICATE = 'DUPLICATE',

  /** Missing outbound message listener required to transmit agent function calls. */
  NO_LISTENER = 'NO_LISTENER',

  /** Pending renderer function call limit reached. */
  TOO_MANY_PENDING = 'TOO_MANY_PENDING',
}

/**
 * Error thrown when an A2UI RPC operation fails, times out, or is cancelled.
 */
export class A2uiRpcError extends A2uiError {
  /** Unprefixed human-readable error message. */
  public readonly rawMessage: string;

  /**
   * Initializes a new `A2uiRpcError` instance.
   *
   * @param message Human-readable error description.
   * @param code Category code or string identifying the RPC error.
   * @param functionCallId Optional identifier of the failed function call.
   * @param details Optional structured error details.
   */
  constructor(
    message: string,
    code: RpcErrorCode | string = RpcErrorCode.UNKNOWN_ERROR,
    /** Identifier of the failed function call, if available. */
    public override readonly functionCallId?: string,
    /** Structured error details or original error cause, if available. */
    public readonly details?: unknown,
  ) {
    const resolvedCode = code || RpcErrorCode.UNKNOWN_ERROR;
    super(`[${resolvedCode}] ${message}`, resolvedCode);
    this.name = 'A2uiRpcError';
    this.rawMessage = message;
  }
}
