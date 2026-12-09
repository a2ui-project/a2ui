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
 * Named-predicate agent functions backed by a `DecisionModel`.
 */

import {
  A2uiCatalogError,
  A2uiRpcError,
  A2uiValidationError,
  AgentFunction,
  type AgentFunctionContext,
  RpcErrorCode,
} from '@a2ui/agent';

import {isPlainObject} from '../internal.js';
import {DecisionBatch, type DecisionModel, DecisionQuestion, QuestionKind} from '../models.js';
import {invokeDecisionModel} from '../runtime.js';

export const RATE_LIMITED_ERROR_CODE = 'RATE_LIMITED';

const UAX31_IDENTIFIER_RE = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const FORBIDDEN_GENERIC_NAMES: ReadonlySet<string> = new Set(['judge', 'classify']);
const GENERIC_PREDICATE_ERROR_MESSAGE = 'Decision predicate evaluation failed.';
const RATE_LIMIT_ERROR_MESSAGE = 'Decision predicate rate limit exceeded.';
const YES_PROBABILITY_THRESHOLD = 0.5;

function validateNonEmptyString(fieldName: string, value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new A2uiValidationError(`${fieldName} must be a non-empty string.`);
  }
  return value;
}

function validatePositiveInt(fieldName: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new A2uiValidationError(`${fieldName} must be a positive integer, got ${String(value)}.`);
  }
  return value;
}

function validatePositiveFiniteNumber(fieldName: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0.0) {
    throw new A2uiValidationError(
      `${fieldName} must be a finite positive number, got ${String(value)}.`,
    );
  }
  return value;
}

export interface NamedPredicateSpecInit {
  readonly name: string;
  readonly questionPrompt: string;
  readonly maxInputLength?: number;
  readonly timeoutSeconds?: number;
}

/**
 * Server-owned boolean decision predicate exposed as an `AgentFunction`.
 */
export class NamedPredicateSpec {
  readonly name: string;
  readonly questionPrompt: string;
  readonly maxInputLength: number;
  readonly timeoutSeconds: number;

  constructor(init: NamedPredicateSpecInit) {
    const name = validateNonEmptyString('NamedPredicateSpec.name', init.name);
    if (!UAX31_IDENTIFIER_RE.test(name)) {
      throw new A2uiValidationError(
        `NamedPredicateSpec.name '${name}' must be a valid UAX #31 identifier.`,
      );
    }
    if (FORBIDDEN_GENERIC_NAMES.has(name)) {
      throw new A2uiValidationError(
        `Generic predicate name '${name}' is forbidden; register a domain-specific server-owned predicate instead.`,
      );
    }
    this.name = name;
    this.questionPrompt = validateNonEmptyString(
      'NamedPredicateSpec.questionPrompt',
      init.questionPrompt,
    );
    this.maxInputLength = validatePositiveInt(
      'NamedPredicateSpec.maxInputLength',
      init.maxInputLength ?? 2_000,
    );
    this.timeoutSeconds = validatePositiveFiniteNumber(
      'NamedPredicateSpec.timeoutSeconds',
      init.timeoutSeconds ?? 5.0,
    );
    Object.freeze(this);
  }
}

export interface SessionRateLimiterOptions {
  readonly maxCalls?: number;
  readonly windowSeconds?: number;
  readonly clock?: () => number;
  readonly maxSessions?: number;
}

/**
 * Per-session sliding-window rate limiter for decision agent functions.
 */
export class SessionRateLimiter {
  readonly maxCalls: number;
  readonly windowSeconds: number;
  private readonly _maxSessions: number;
  private readonly _clock: () => number;
  private readonly _buckets = new Map<string, number[]>();

  constructor(options: SessionRateLimiterOptions = {}) {
    this.maxCalls = validatePositiveInt('maxCalls', options.maxCalls ?? 10);
    this.windowSeconds = validatePositiveFiniteNumber(
      'windowSeconds',
      options.windowSeconds ?? 60.0,
    );
    this._maxSessions = validatePositiveInt('maxSessions', options.maxSessions ?? 4_096);
    this._clock = options.clock ?? (() => performance.now() / 1000.0);
  }

  private evictStale(cutoff: number): void {
    for (const [sid, bucket] of this._buckets.entries()) {
      if (bucket.length === 0 || bucket[bucket.length - 1] <= cutoff) {
        this._buckets.delete(sid);
      }
    }
  }

  tryAcquire(sessionId: string): boolean {
    validateNonEmptyString('sessionId', sessionId);
    const now = this._clock();
    const cutoff = now - this.windowSeconds;
    let bucket = this._buckets.get(sessionId);
    if (!bucket) {
      if (this._buckets.size >= this._maxSessions) {
        this.evictStale(cutoff);
        if (this._buckets.size >= this._maxSessions) {
          return false;
        }
      }
      bucket = [];
      this._buckets.set(sessionId, bucket);
    }
    while (bucket.length > 0 && bucket[0] <= cutoff) {
      bucket.shift();
    }
    if (bucket.length >= this.maxCalls) {
      return false;
    }
    bucket.push(now);
    return true;
  }

  acquire(sessionId: string): void {
    if (!this.tryAcquire(sessionId)) {
      throw new A2uiRpcError(RATE_LIMIT_ERROR_MESSAGE, RATE_LIMITED_ERROR_CODE);
    }
  }

  reset(sessionId?: string): void {
    if (sessionId === undefined) {
      this._buckets.clear();
    } else {
      this._buckets.delete(sessionId);
    }
  }
}

function extractValidatedValue(args: unknown, spec: NamedPredicateSpec): string {
  if (!isPlainObject(args) || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'value')) {
    throw new A2uiRpcError(
      `Function '${spec.name}' accepts only the 'value' string argument.`,
      RpcErrorCode.INVALID_FUNCTION_CALL,
    );
  }
  const value = args.value;
  if (typeof value !== 'string') {
    throw new A2uiRpcError(
      `Argument 'value' for '${spec.name}' must be a string.`,
      RpcErrorCode.INVALID_FUNCTION_CALL,
    );
  }
  if (value.length > spec.maxInputLength) {
    throw new A2uiRpcError(
      `Argument 'value' for '${spec.name}' exceeds maxLength (${spec.maxInputLength}).`,
      RpcErrorCode.INVALID_FUNCTION_CALL,
    );
  }
  return value;
}

function buildSinglePredicateFunction(
  decisionModel: DecisionModel,
  spec: NamedPredicateSpec,
  sessionId: string,
  limiter: SessionRateLimiter,
): AgentFunction {
  const question = new DecisionQuestion({
    id: `predicate:${spec.name}`,
    kind: QuestionKind.BOOLEAN,
    prompt: spec.questionPrompt,
  });
  const schema: Record<string, unknown> = {
    type: 'object',
    properties: {
      value: {
        type: 'string',
        maxLength: spec.maxInputLength,
      },
    },
    required: ['value'],
    additionalProperties: false,
  };

  const handler = async (
    args: Record<string, unknown>,
    _context?: AgentFunctionContext,
  ): Promise<boolean> => {
    const value = extractValidatedValue(args, spec);
    limiter.acquire(sessionId);
    const batch = new DecisionBatch({state: value, questions: [question]});
    let answers;
    try {
      answers = await invokeDecisionModel(decisionModel, batch, {
        timeoutSeconds: spec.timeoutSeconds,
      });
    } catch {
      throw new A2uiRpcError(GENERIC_PREDICATE_ERROR_MESSAGE, RpcErrorCode.EXECUTION_ERROR);
    }
    const ans = answers.find(a => a.questionId === question.id);
    const yesProb = ans?.distribution.probabilities.yes;
    if (yesProb === undefined || !Number.isFinite(yesProb) || yesProb < 0.0 || yesProb > 1.0) {
      throw new A2uiRpcError(GENERIC_PREDICATE_ERROR_MESSAGE, RpcErrorCode.EXECUTION_ERROR);
    }
    return yesProb >= YES_PROBABILITY_THRESHOLD;
  };

  return new AgentFunction({
    name: spec.name,
    handler,
    returnType: 'boolean',
    schema,
  });
}

/**
 * Builds per-session `AgentFunction` handlers for named decision predicates.
 */
export function buildPredicateAgentFunctions(
  decisionModel: DecisionModel,
  specs: readonly NamedPredicateSpec[],
  options: {sessionId: string; rateLimiter: SessionRateLimiter},
): AgentFunction[] {
  if (typeof decisionModel !== 'function') {
    throw new A2uiValidationError(
      'buildPredicateAgentFunctions requires a callable DecisionModel.',
    );
  }
  const sessionId = validateNonEmptyString('sessionId', options.sessionId);
  if (!(options.rateLimiter instanceof SessionRateLimiter)) {
    throw new A2uiValidationError(
      'buildPredicateAgentFunctions requires a SessionRateLimiter instance.',
    );
  }
  const seen = new Set<string>();
  const functions: AgentFunction[] = [];
  for (const spec of specs) {
    if (!(spec instanceof NamedPredicateSpec)) {
      throw new A2uiValidationError('Expected NamedPredicateSpec instances in specs.');
    }
    if (seen.has(spec.name)) {
      throw new A2uiCatalogError(`Duplicate decision predicate name: '${spec.name}'.`);
    }
    seen.add(spec.name);
    functions.push(
      buildSinglePredicateFunction(decisionModel, spec, sessionId, options.rateLimiter),
    );
  }
  return functions;
}
