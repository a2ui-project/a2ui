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
 * Decision Playground agent: mode switching (`cascade`, `binder`, `rpc`, `gated`, `prose`),
 * slash commands (`/mode`, `/backend`, `/budget`, `/help`, `/trace`), mock tools,
 * Lit-compatible `schemaVersion: 1` trace metadata, and `@a2a-js/sdk` `AgentExecutor`.
 */

import {randomUUID} from 'crypto';

import type {DataPart, Message, Task, TaskStatusUpdateEvent, TextPart} from '@a2a-js/sdk';
import type {AgentExecutor, ExecutionEventBus, RequestContext} from '@a2a-js/sdk/server';
import {
  A2uiRpcError,
  type AgentToRendererMessage,
  type CatalogApi,
  InMemoryCatalogProvider,
  RendererState,
  RpcErrorCode,
} from '@a2ui/agent';
import {
  buildPredicateAgentFunctions,
  CascadeConfig,
  CascadeTier,
  DecisionCascadeRouter,
  type DecisionAnswer,
  DecisionModelError,
  type DecisionQuestion,
  DeterministicMockExtractor,
  ExpressSurfaceSpec,
  ExpressSurfaceTemplate,
  ExtractedField,
  FieldType,
  GatedTemplateEvaluator,
  GatedTemplateSpec,
  NamedPredicateSpec,
  ProseSurfaceUpgrader,
  ProseTemplateSpec,
  QuestionKind,
  redactPayload,
  SessionRateLimiter,
  ToolPointerBinder,
  TypedFieldSpec,
} from '@a2ui/agent-experimental';

import {
  type BackendKind,
  createPlaygroundModel,
  type FetchLike,
  type PlaygroundBackendLike,
  type RecordedBatchCall,
  RecordingBackend,
} from './adapters.js';

export const PLAYGROUND_TRACE_MIME_TYPE = 'application/x-a2ui-playground-trace+json';
export const A2UI_MIME_TYPE = 'application/a2ui+json';

export const RenderMode = {
  CASCADE: 'cascade',
  BINDER: 'binder',
  GATED: 'gated',
  PROSE: 'prose',
  RPC: 'rpc',
} as const;

export type RenderMode = (typeof RenderMode)[keyof typeof RenderMode];

const VALID_MODES = new Set<string>(Object.values(RenderMode));
const VALID_BACKENDS = new Set<string>(['mock', 'gemini', 'jev', 'step0']);

export interface ParsedCommand {
  readonly kind: 'mode' | 'backend' | 'budget' | 'help' | 'trace' | 'unknown';
  readonly arg: string;
  readonly raw: string;
}

export function parseCommand(text: string): ParsedCommand | null {
  const stripped = text.trim();
  if (!stripped.startsWith('/')) return null;
  const spaceIdx = stripped.search(/\s/);
  const cmd = (spaceIdx === -1 ? stripped : stripped.slice(0, spaceIdx)).toLowerCase();
  const arg = spaceIdx === -1 ? '' : stripped.slice(spaceIdx).trim();
  const map: Record<string, ParsedCommand['kind']> = {
    '/mode': 'mode',
    '/backend': 'backend',
    '/budget': 'budget',
    '/help': 'help',
    '/trace': 'trace',
  };
  return {kind: map[cmd] ?? 'unknown', arg, raw: stripped};
}

export function buildPlaygroundCatalog(): CatalogApi {
  return new InMemoryCatalogProvider({
    catalogId: 'https://a2ui.org/samples/decision-playground/v1',
    protocolVersion: '1.0',
    components: {
      Column: {
        type: 'object',
        description: 'Vertical stack container',
        properties: {
          children: {$ref: 'common_types.json#/$defs/ChildList'},
        },
        required: ['children'],
      },
      Card: {
        type: 'object',
        description: 'Bordered summary card',
        properties: {
          child: {$ref: 'common_types.json#/$defs/ComponentId'},
        },
        required: ['child'],
      },
      Text: {
        type: 'object',
        description: 'Text label',
        properties: {
          text: {$ref: 'common_types.json#/$defs/DynamicString'},
        },
        required: ['text'],
      },
      Button: {
        type: 'object',
        description: 'Interactive action button',
        properties: {
          child: {$ref: 'common_types.json#/$defs/ComponentId'},
          action: {$ref: 'common_types.json#/$defs/Action'},
        },
        required: ['child', 'action'],
      },
    },
  }).load();
}

export interface PlaygroundTurnResult {
  readonly mode: RenderMode;
  readonly text: string;
  readonly messages: readonly AgentToRendererMessage[];
  readonly trace: Record<string, unknown>;
}

export const DEFAULT_MAX_SESSIONS = 1000;

interface SessionState {
  mode: RenderMode;
  backend: PlaygroundBackendLike;
  backendKind: BackendKind;
  budgetMs: number | null;
  turn: number;
  lastTrace: Record<string, unknown> | null;
}

function unwrapRawBackend(backend: PlaygroundBackendLike): PlaygroundBackendLike {
  if (backend instanceof RecordingBackend && typeof backend.inner !== 'function') {
    return backend.inner;
  }
  return backend;
}

function deriveOperation(messageKinds: readonly string[]): string {
  if (messageKinds.includes('createSurface')) return 'create_surface';
  if (messageKinds.includes('updateComponents')) return 'update_components';
  return 'none';
}

/** Terminal synthesis stage values accepted by the Lit inspector's `DecisionOutputStage`. */
export type DecisionOutputStageName = 'template_select' | 'archetype' | 'abstain_fallback';

type Stage1Source = 'llm' | 'direct_tool' | 'tool_call' | 'pasted_json';

interface TurnTraceParams {
  readonly turn: number;
  readonly query: string;
  readonly mode: RenderMode;
  readonly surfaceId: string;
  readonly messages: readonly AgentToRendererMessage[];
  readonly calls: readonly RecordedBatchCall[];
  readonly backend: PlaygroundBackendLike;
  readonly stage?: DecisionOutputStageName;
  readonly fallbackReason?: string | null;
  readonly selectedTemplateId?: string | null;
  readonly toolName?: string | null;
  readonly payload?: unknown;
  readonly stage1Source?: Stage1Source;
  readonly error?: string | null;
}

interface AnsweredQuestion {
  readonly question: DecisionQuestion;
  readonly answer: DecisionAnswer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Applies `redactPayload` to an object or array trace payload so inspector clients never see
 * secret-looking fields. Arrays are wrapped as `{items}` because `redactPayload` takes objects.
 */
function redactTracePayload(payload: unknown): unknown {
  if (Array.isArray(payload)) {
    return redactPayload({items: payload}).items;
  }
  if (isRecord(payload)) {
    return redactPayload(payload);
  }
  return payload;
}

function roundProb(value: number): number {
  return Number(value.toFixed(4));
}

function matchAnswer(
  answers: readonly DecisionAnswer[],
  questionId: string,
  index: number,
): DecisionAnswer | undefined {
  const indexed = answers[index];
  if (indexed?.questionId === questionId) return indexed;
  return answers.find(a => a.questionId === questionId);
}

/**
 * Pairs each question with its answer within the same recorded call, so repeated question IDs
 * across calls (for example, several RPC predicate calls in one batch) keep their own answers.
 */
function pairAnswers(calls: readonly RecordedBatchCall[]): AnsweredQuestion[] {
  const pairs: AnsweredQuestion[] = [];
  for (const call of calls) {
    call.batch.questions.forEach((question, index) => {
      const answer = matchAnswer(call.answers, question.id, index);
      if (answer) pairs.push({question, answer});
    });
  }
  return pairs;
}

function collectMessageKinds(messages: readonly AgentToRendererMessage[]): string[] {
  return messages.flatMap(msg =>
    Object.keys(msg as unknown as Record<string, unknown>).filter(key => key !== 'version'),
  );
}

function wireFormatFor(backendKind: string): string {
  if (backendKind === 'gemini') return 'gemini_decisions';
  if (backendKind === 'mock') return 'in_process';
  return backendKind;
}

function hasPayload(params: TurnTraceParams): boolean {
  return params.payload !== undefined && params.payload !== null;
}

function describeQuestion(q: DecisionQuestion): Record<string, unknown> {
  const isBool = q.kind === QuestionKind.BOOLEAN;
  const optMap = new Map(q.options.map((opt, idx) => [opt, q.optionTexts[idx] ?? '']));
  return {
    id: q.id,
    kind: isBool ? 'boolean' : 'categorical',
    prompt: q.prompt,
    options: isBool
      ? []
      : q.candidates().map(opt => ({value: opt, description: optMap.get(opt) ?? ''})),
    trueDescription: String(q.context.yes ?? ''),
    falseDescription: String(q.context.no ?? ''),
    pruned: false,
  };
}

function buildDecisionInput(params: TurnTraceParams): Record<string, unknown> | null {
  const {calls, backend} = params;
  if (calls.length === 0) return null;
  const questions = calls.flatMap(c => c.batch.questions);
  const contextJson = hasPayload(params)
    ? JSON.stringify(params.payload, null, 2)
    : (calls[0]?.batch.state ?? params.query);
  return {
    backendKind: backend.backendKind,
    modelId: backend.modelId,
    endpointUrl: backend.endpointUrl ?? null,
    wireFormat: wireFormatFor(backend.backendKind),
    decisionCalls: calls.length,
    cacheHit: false,
    shapeSignature: null,
    contextJson,
    questionCount: questions.length,
    questions: questions.map(describeQuestion),
    wireRequest: calls[calls.length - 1]?.wireRequest ?? null,
  };
}

function buildDecisionRecord({question, answer}: AnsweredQuestion): Record<string, unknown> {
  const isBool = question.kind === QuestionKind.BOOLEAN;
  const [winner, winnerProb] = answer.top();
  const passed = winner === 'yes' && winnerProb >= 0.5;
  const ranked = Object.entries(answer.distribution.probabilities).sort((a, b) => b[1] - a[1]);
  return {
    questionId: question.id,
    kind: isBool ? 'boolean' : 'categorical',
    winner,
    winnerProb: roundProb(winnerProb),
    threshold: isBool ? 0.5 : null,
    outcome: isBool ? (passed ? 'pass' : 'fail') : 'selected',
    pruned: false,
    probabilities: ranked.map(([option, prob]) => ({option, prob: roundProb(prob)})),
  };
}

function buildRawAnswer({question, answer}: AnsweredQuestion): Record<string, unknown> {
  const probs = answer.distribution.probabilities;
  if (question.kind === QuestionKind.BOOLEAN) {
    return {
      id: question.id,
      kind: 'boolean',
      yes: roundProb(probs.yes ?? 0),
      no: roundProb(probs.no ?? 0),
    };
  }
  const probabilities = Object.fromEntries(
    Object.entries(probs).map(([k, v]) => [k, roundProb(v)]),
  );
  return {id: question.id, kind: 'categorical', probabilities};
}

function buildDecisionRecords(pairs: readonly AnsweredQuestion[]): {
  records: Array<Record<string, unknown>>;
  rawAnswers: Array<Record<string, unknown>>;
  confidence: number;
} {
  const records = pairs.map(buildDecisionRecord);
  const totalProb = pairs.reduce((sum, p) => sum + roundProb(p.answer.top()[1]), 0);
  return {
    records,
    rawAnswers: pairs.map(buildRawAnswer),
    confidence: records.length > 0 ? roundProb(totalProb / records.length) : 0,
  };
}

function buildDecisionOutput(
  params: TurnTraceParams,
  operation: string,
): Record<string, unknown> | null {
  if (params.calls.length === 0) return null;
  const {records, rawAnswers, confidence} = buildDecisionRecords(pairAnswers(params.calls));
  const stage = params.stage ?? 'archetype';
  const isFallback = stage === 'abstain_fallback';
  return {
    stage,
    confidence,
    fitScore: null,
    selectedTemplateId: params.selectedTemplateId ?? null,
    fallbackSource: isFallback ? params.mode : null,
    fallbackReason: isFallback ? (params.fallbackReason ?? params.error ?? null) : null,
    operation,
    records,
    layoutPlan: null,
    rawAnswers,
  };
}

function resolveStage1Source(params: TurnTraceParams): Stage1Source {
  if (params.stage1Source) return params.stage1Source;
  if (params.toolName) return 'direct_tool';
  return params.payload !== undefined ? 'pasted_json' : 'direct_tool';
}

function buildStage1(params: TurnTraceParams, operation: string): Record<string, unknown> {
  const block = hasPayload(params)
    ? {
        intent: params.query,
        payload: params.payload,
        surfaceId: params.surfaceId,
        title: null,
        summary: null,
        layout: null,
        region: null,
        operation,
        mutablePaths: [],
        actions: [],
      }
    : null;
  return {
    source: resolveStage1Source(params),
    model: null,
    llmCalls: 0,
    latencyMs: 0,
    promptTokens: 0,
    outputTokens: 0,
    rawText: params.query || null,
    toolName: params.toolName ?? null,
    toolArgs: null,
    block,
    error: null,
  };
}

/**
 * Builds a Lit-compatible `schemaVersion: 1` inspector trace for one playground turn.
 */
function buildTurnTrace(params: TurnTraceParams): Record<string, unknown> {
  const totalDecisionMs = params.calls.reduce((sum, c) => sum + c.latencyMs, 0);
  const roundedDecisionMs = Number(totalDecisionMs.toFixed(2));
  const messageKinds = collectMessageKinds(params.messages);
  const operation = deriveOperation(messageKinds);

  return {
    schemaVersion: 1,
    turn: params.turn,
    query: params.query,
    compare: false,
    activeMode: params.mode,
    stage1: buildStage1(params, operation),
    candidates: [
      {
        mode: params.mode,
        surfaceId: params.surfaceId,
        ok: !params.error,
        error: params.error ?? null,
        metrics: {
          backend: params.backend.backendKind,
          modelId: params.backend.modelId,
          llmCalls: 0,
          totalLatencyMs: roundedDecisionMs,
          decisionLatencyMs: roundedDecisionMs,
          decisionCalls: params.calls.length,
          promptTokens: 0,
          outputTokens: 0,
          cacheHit: false,
        },
        decisionInput: buildDecisionInput(params),
        decisionOutput: buildDecisionOutput(params, operation),
        llmStage2: null,
        wireOutput: {
          surfaceId: params.surfaceId,
          operation,
          messageCount: params.messages.length,
          messageKinds,
          messages: params.messages,
          decompiledExpress: '',
        },
      },
    ],
  };
}

/** Errors a decision turn reports as a structured result instead of failing the A2A task. */
type DecisionTurnError = DecisionModelError | A2uiRpcError;

function isDecisionTurnError(err: unknown): err is DecisionTurnError {
  return err instanceof DecisionModelError || err instanceof A2uiRpcError;
}

function describeTurnError(err: DecisionTurnError): string {
  const message = err instanceof A2uiRpcError ? err.rawMessage : err.message;
  return `${err.code}: ${message}`;
}

const ACTIONABLE_REPORT_PREDICATE = new NamedPredicateSpec({
  name: 'is_actionable_report',
  questionPrompt: 'Is this user report specific and actionable?',
  maxInputLength: 500,
});

type PredicateAgentFunction = ReturnType<typeof buildPredicateAgentFunctions>[number];

function agentFunctionResponse(
  surfaceId: string,
  functionCallId: string,
  body: {value: unknown} | {error: {code: string; message: string}},
): AgentToRendererMessage {
  return {
    version: '1.0',
    agentFunctionResponse: {surfaceId, functionCallId, ...body},
  } as unknown as AgentToRendererMessage;
}

/**
 * Evaluates one `callAgentFunction` message against the actionable-report predicate, returning
 * an `agentFunctionResponse` carrying either the boolean result or a structured `error`.
 */
async function evaluateRpcCall(
  fn: PredicateAgentFunction,
  msg: Record<string, unknown>,
): Promise<AgentToRendererMessage> {
  const call = isRecord(msg.callAgentFunction) ? msg.callAgentFunction : {};
  const surfaceId = typeof call.surfaceId === 'string' ? call.surfaceId : 'main';
  const functionCallId =
    typeof call.functionCallId === 'string' ? call.functionCallId : randomUUID();
  const callFn = isRecord(call.callFunction) ? call.callFunction : {};
  const fnName = callFn['@call'];
  if (fnName !== ACTIONABLE_REPORT_PREDICATE.name) {
    return agentFunctionResponse(surfaceId, functionCallId, {
      error: {
        code: RpcErrorCode.UNKNOWN_FUNCTION,
        message: `Unknown agent function '${String(fnName)}'; expected '${ACTIONABLE_REPORT_PREDICATE.name}'.`,
      },
    });
  }
  try {
    // The predicate handler validates `args` (a single string `value`) and throws
    // `A2uiRpcError(INVALID_FUNCTION_CALL)` otherwise.
    const passed = await fn.handler(callFn.args ?? {}, undefined as never);
    return agentFunctionResponse(surfaceId, functionCallId, {value: passed});
  } catch (err) {
    if (!isDecisionTurnError(err)) throw err;
    const code = err instanceof A2uiRpcError ? err.code : RpcErrorCode.EXECUTION_ERROR;
    const message = err instanceof A2uiRpcError ? err.rawMessage : err.message;
    return agentFunctionResponse(surfaceId, functionCallId, {error: {code, message}});
  }
}

function cascadeStage(tier: string, templateId: string | null): DecisionOutputStageName {
  if (tier === CascadeTier.TEXT_ONLY) return 'abstain_fallback';
  return tier === CascadeTier.TEMPLATE && templateId ? 'template_select' : 'archetype';
}

function boundStage(abstained: boolean): DecisionOutputStageName {
  return abstained ? 'abstain_fallback' : 'template_select';
}

export class DecisionPlaygroundAgent {
  private readonly _catalog: CatalogApi;
  private readonly _env: NodeJS.ProcessEnv;
  private readonly _fetchImpl?: FetchLike;
  private readonly _defaultBackend: PlaygroundBackendLike;
  private readonly _maxSessions: number;
  private readonly _sessions = new Map<string, SessionState>();
  private readonly _rateLimiter = new SessionRateLimiter({maxCalls: 30, windowSeconds: 60});

  constructor(
    options: {
      backend?: PlaygroundBackendLike;
      env?: NodeJS.ProcessEnv;
      fetchImpl?: FetchLike;
      maxSessions?: number;
    } = {},
  ) {
    this._catalog = buildPlaygroundCatalog();
    this._env = options.env ?? process.env;
    this._fetchImpl = options.fetchImpl;
    const rawMax = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    if (!Number.isInteger(rawMax) || rawMax < 1) {
      throw new RangeError(`maxSessions must be a positive integer, got ${String(rawMax)}.`);
    }
    this._maxSessions = rawMax;
    const initial =
      options.backend ?? createPlaygroundModel({env: this._env, fetchImpl: this._fetchImpl});
    this._defaultBackend = unwrapRawBackend(initial);
  }

  get backend(): PlaygroundBackendLike {
    return this._defaultBackend;
  }

  get sessionCount(): number {
    return this._sessions.size;
  }

  private getSession(sessionId: string): SessionState {
    const existing = this._sessions.get(sessionId);
    if (existing) {
      // Refresh LRU recency.
      this._sessions.delete(sessionId);
      this._sessions.set(sessionId, existing);
      return existing;
    }
    if (this._sessions.size >= this._maxSessions) {
      const oldestKey = this._sessions.keys().next().value;
      if (oldestKey !== undefined) {
        this._sessions.delete(oldestKey);
      }
    }
    const created: SessionState = {
      mode: RenderMode.CASCADE,
      backend: this._defaultBackend,
      backendKind: this._defaultBackend.backendKind,
      budgetMs: null,
      turn: 0,
      lastTrace: null,
    };
    this._sessions.set(sessionId, created);
    return created;
  }

  private handleCommand(session: SessionState, cmd: ParsedCommand): PlaygroundTurnResult {
    const handlers: Record<ParsedCommand['kind'], () => string> = {
      mode: () => applyModeCommand(session, cmd.arg),
      backend: () => this.applyBackendCommand(session, cmd.arg),
      budget: () => applyBudgetCommand(session, cmd.arg),
      trace: () => describeLastTrace(session),
      help: () => describeHelp(session),
      unknown: () => `Unknown command '${cmd.raw}'. Try /help.`,
    };
    const text = handlers[cmd.kind]();
    const trace = buildTurnTrace({
      turn: session.turn,
      query: cmd.raw,
      mode: session.mode,
      surfaceId: 'command',
      messages: [],
      calls: [],
      backend: session.backend,
    });
    return {mode: session.mode, text, messages: [], trace};
  }

  private applyBackendCommand(session: SessionState, arg: string): string {
    const target = arg.toLowerCase();
    if (!VALID_BACKENDS.has(target)) {
      return `Unknown backend '${arg}'. Valid backends: mock, gemini, jev, step0.`;
    }
    try {
      const nextBackend = unwrapRawBackend(
        createPlaygroundModel({
          backend: target as BackendKind,
          env: this._env,
          fetchImpl: this._fetchImpl,
        }),
      );
      session.backend = nextBackend;
      session.backendKind = nextBackend.backendKind;
      return `Switched decision backend to \`${session.backendKind}\` (\`${nextBackend.modelId}\`).`;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return `Failed to switch decision backend to \`${target}\`: ${reason}`;
    }
  }

  handleClientAction(sessionId: string, action: Record<string, unknown>): PlaygroundTurnResult {
    const session = this.getSession(sessionId);
    session.turn += 1;
    const redactedAction = redactTracePayload(action);
    const safeAction = isRecord(redactedAction) ? redactedAction : {};
    const actionName = typeof safeAction.name === 'string' ? safeAction.name : 'unknown';
    const surfaceId = typeof safeAction.surfaceId === 'string' ? safeAction.surfaceId : 'action';
    const context = isRecord(safeAction.context) ? safeAction.context : null;
    const contextText = context ? ` with context ${JSON.stringify(context)}` : '';
    const trace = buildTurnTrace({
      turn: session.turn,
      query: `action:${actionName}`,
      mode: session.mode,
      surfaceId,
      messages: [],
      calls: [],
      backend: session.backend,
      payload: redactedAction,
      stage1Source: 'pasted_json',
    });
    session.lastTrace = trace;
    return {
      mode: session.mode,
      text: `Handled client action \`${actionName}\`${contextText}.`,
      messages: [],
      trace,
    };
  }

  /**
   * Runs one prompt turn (or slash command) for `sessionId`.
   *
   * Decision backend and RPC failures (`DecisionModelError`, `A2uiRpcError`) are returned as a
   * structured result whose trace has `ok: false`; other errors propagate to the caller.
   */
  async handleTurn(
    sessionId: string,
    prompt: string,
    options: {pastedPayload?: Record<string, unknown>} = {},
  ): Promise<PlaygroundTurnResult> {
    const session = this.getSession(sessionId);
    const cmd = parseCommand(prompt);
    if (cmd) {
      return this.handleCommand(session, cmd);
    }
    session.turn += 1;

    const turnBackend = new RecordingBackend(session.backend);
    let result: PlaygroundTurnResult;
    try {
      result = await this.runMode(session, sessionId, prompt, turnBackend, options.pastedPayload);
    } catch (err) {
      if (!isDecisionTurnError(err)) throw err;
      result = buildTurnErrorResult(session, prompt, turnBackend, err);
    }
    session.lastTrace = result.trace;
    return result;
  }

  async handleRpcMessages(
    sessionId: string,
    rpcMessages: readonly Record<string, unknown>[],
  ): Promise<PlaygroundTurnResult> {
    const session = this.getSession(sessionId);
    session.turn += 1;
    const turnBackend = new RecordingBackend(session.backend);
    const [fn] = buildPredicateAgentFunctions(
      turnBackend.asModel(),
      [ACTIONABLE_REPORT_PREDICATE],
      {sessionId, rateLimiter: this._rateLimiter},
    );

    const responses: AgentToRendererMessage[] = [];
    for (const msg of rpcMessages) {
      responses.push(await evaluateRpcCall(fn, msg));
    }

    const trace = buildTurnTrace({
      turn: session.turn,
      query: 'callAgentFunction',
      mode: RenderMode.RPC,
      surfaceId: 'rpc',
      messages: responses,
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: 'archetype',
      payload: redactTracePayload(rpcMessages),
      stage1Source: 'pasted_json',
    });
    session.lastTrace = trace;
    return {
      mode: RenderMode.RPC,
      text: `Evaluated ${responses.length} RPC predicate call(s).`,
      messages: responses,
      trace,
    };
  }

  private runMode(
    session: SessionState,
    sessionId: string,
    prompt: string,
    turnBackend: RecordingBackend,
    pastedPayload: Record<string, unknown> | undefined,
  ): Promise<PlaygroundTurnResult> {
    switch (session.mode) {
      case RenderMode.CASCADE:
        return this.runCascade(session, prompt, turnBackend);
      case RenderMode.BINDER:
        return this.runBinder(session, prompt, turnBackend, pastedPayload);
      case RenderMode.GATED:
        return this.runGated(session, prompt, turnBackend, pastedPayload);
      case RenderMode.PROSE:
        return this.runProse(session, prompt, turnBackend);
      case RenderMode.RPC:
        return this.runRpc(session, sessionId, prompt, turnBackend);
    }
  }

  private async runCascade(
    session: SessionState,
    prompt: string,
    turnBackend: RecordingBackend,
  ): Promise<PlaygroundTurnResult> {
    const templates = [
      {
        id: 'weather_card',
        description: 'Displays current weather conditions',
        catalogId: this._catalog.id,
      },
      {
        id: 'incident_card',
        description: 'Displays production service incident status',
        catalogId: this._catalog.id,
      },
    ];
    const router = new DecisionCascadeRouter(turnBackend.asModel(), {
      templates,
      config: new CascadeConfig(),
    });
    const decision = await router.route(prompt, [this._catalog], {
      latencyBudgetMs: session.budgetMs,
    });
    const surfaceId = `cascade_${session.turn}`;
    const trace = buildTurnTrace({
      turn: session.turn,
      query: prompt,
      mode: RenderMode.CASCADE,
      surfaceId,
      messages: [],
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: cascadeStage(decision.tier, decision.templateId),
      fallbackReason: `cascade tier ${decision.tier}`,
      selectedTemplateId: decision.templateId,
    });
    return {
      mode: RenderMode.CASCADE,
      text: `Cascade selected tier \`${decision.tier}\`${decision.templateId ? ` (template \`${decision.templateId}\`)` : ''}.`,
      messages: [],
      trace,
    };
  }

  private async runBinder(
    session: SessionState,
    prompt: string,
    turnBackend: RecordingBackend,
    pastedPayload?: Record<string, unknown>,
  ): Promise<PlaygroundTurnResult> {
    const toolOutput = pastedPayload ?? {
      city: 'Seattle',
      summary: 'Light rain, 62°F',
      api_key: 'redacted-secret',
    };
    const spec = new ExpressSurfaceSpec({
      id: 'weather_card',
      description: 'Displays weather report for a city',
      catalogId: this._catalog.id,
      requiredPaths: ['/city', '/summary'],
      dsl: 'root = Column([title, body])\ntitle = Text($/city)\nbody = Text($/summary)',
    });
    const template = new ExpressSurfaceTemplate(spec, {catalogs: [this._catalog]});
    const binder = new ToolPointerBinder(turnBackend.asModel(), {
      transportCatalogs: [this._catalog],
      surfaceTemplates: [template],
    });
    const surfaceId = `binder_${session.turn}`;
    const state = new RendererState([this._catalog]);
    const res = await binder.bindToolOutput(prompt, 'get_weather', toolOutput, {
      surfaceId,
      rendererState: state,
    });
    const trace = buildTurnTrace({
      turn: session.turn,
      query: prompt,
      mode: RenderMode.BINDER,
      surfaceId,
      messages: res.messages,
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: boundStage(res.abstained),
      fallbackReason: res.reason,
      selectedTemplateId: res.targetId,
      toolName: 'get_weather',
      payload: redactTracePayload(toolOutput),
      stage1Source: pastedPayload !== undefined ? 'pasted_json' : 'direct_tool',
    });
    return {
      mode: RenderMode.BINDER,
      text: res.abstained
        ? `Binder abstained: ${res.reason}`
        : `Binder bound \`${res.targetId}\` to surface \`${surfaceId}\`.`,
      messages: res.messages,
      trace,
    };
  }

  private async runGated(
    session: SessionState,
    prompt: string,
    turnBackend: RecordingBackend,
    pastedPayload?: Record<string, unknown>,
  ): Promise<PlaygroundTurnResult> {
    const payload = pastedPayload ?? {
      order_id: 'ORD-100',
      status: prompt.toLowerCase().includes('delayed') ? 'delayed' : 'on_time',
    };
    const spec = new GatedTemplateSpec({
      id: 'order_summary',
      description: 'Order status with optional delay notice',
      catalogId: this._catalog.id,
      components: [
        {id: 'root', component: 'Column', children: ['header', 'delay_notice']},
        {id: 'header', component: 'Text', text: {'@path': '/order_id'}},
        {
          id: 'delay_notice',
          component: 'Text',
          text: 'Shipment delayed',
          '@metadata': {
            extensions: {
              a2ui_gate: {condition: 'Is the shipment delayed?', threshold: 0.5},
            },
          },
        },
      ],
    });
    const evaluator = new GatedTemplateEvaluator(turnBackend.asModel(), {
      transportCatalogs: [this._catalog],
      templates: [spec],
    });
    const surfaceId = `gated_${session.turn}`;
    const state = new RendererState([this._catalog]);
    const res = await evaluator.evaluate('order_summary', prompt, payload, {
      surfaceId,
      rendererState: state,
    });
    const trace = buildTurnTrace({
      turn: session.turn,
      query: prompt,
      mode: RenderMode.GATED,
      surfaceId,
      messages: res.messages,
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: boundStage(res.abstained),
      selectedTemplateId: res.templateId,
      payload: redactTracePayload(payload),
      stage1Source: pastedPayload !== undefined ? 'pasted_json' : 'direct_tool',
    });
    return {
      mode: RenderMode.GATED,
      text: `Gated template kept [${res.keptComponentIds.join(', ')}] and pruned [${res.prunedComponentIds.join(', ')}].`,
      messages: res.messages,
      trace,
    };
  }

  private async runProse(
    session: SessionState,
    prompt: string,
    turnBackend: RecordingBackend,
  ): Promise<PlaygroundTurnResult> {
    const orderMatch = /ORD-\d+/i.exec(prompt);
    const extracted: Record<string, ExtractedField> = orderMatch
      ? {
          '/orderId': new ExtractedField({
            path: '/orderId',
            value: orderMatch[0].toUpperCase(),
            found: true,
            confidence: 0.98,
            sourceSpan: orderMatch[0],
          }),
        }
      : {};
    const template = new ProseTemplateSpec({
      id: 'order_card',
      description: 'Order summary extracted from prose',
      surface: new ExpressSurfaceSpec({
        id: 'order_card',
        description: 'Order summary',
        catalogId: this._catalog.id,
        dsl: 'root = Text($/orderId)',
      }),
      fields: [
        new TypedFieldSpec({
          path: '/orderId',
          fieldType: FieldType.TEXT,
          description: 'Order identifier',
          required: true,
        }),
      ],
    });
    const extractor = new DeterministicMockExtractor(extracted);
    const upgrader = new ProseSurfaceUpgrader(turnBackend.asModel(), extractor, {
      transportCatalogs: [this._catalog],
      templates: [template],
    });
    const surfaceId = `prose_${session.turn}`;
    const state = new RendererState([this._catalog]);
    const res = await upgrader.upgrade(prompt, {
      userQuery: prompt,
      surfaceId,
      rendererState: state,
    });
    const trace = buildTurnTrace({
      turn: session.turn,
      query: prompt,
      mode: RenderMode.PROSE,
      surfaceId,
      messages: res.messages,
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: boundStage(res.abstained),
      fallbackReason: res.reason,
      selectedTemplateId: res.templateId,
    });
    return {
      mode: RenderMode.PROSE,
      text: res.abstained
        ? `Prose upgrader abstained: ${res.reason}`
        : `Prose upgrader rendered \`${res.templateId}\` on surface \`${surfaceId}\`.`,
      messages: res.messages,
      trace,
    };
  }

  private async runRpc(
    session: SessionState,
    sessionId: string,
    prompt: string,
    turnBackend: RecordingBackend,
  ): Promise<PlaygroundTurnResult> {
    const [fn] = buildPredicateAgentFunctions(
      turnBackend.asModel(),
      [ACTIONABLE_REPORT_PREDICATE],
      {sessionId, rateLimiter: this._rateLimiter},
    );
    const passed = (await fn.handler({value: prompt}, undefined as never)) as boolean;
    const surfaceId = `rpc_${session.turn}`;
    const trace = buildTurnTrace({
      turn: session.turn,
      query: prompt,
      mode: RenderMode.RPC,
      surfaceId,
      messages: [],
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: passed ? 'archetype' : 'abstain_fallback',
      fallbackReason: 'predicate evaluated to false',
    });
    return {
      mode: RenderMode.RPC,
      text: `RPC predicate \`${ACTIONABLE_REPORT_PREDICATE.name}\` evaluated to \`${String(passed)}\`.`,
      messages: [],
      trace,
    };
  }
}

function applyModeCommand(session: SessionState, arg: string): string {
  const target = arg.toLowerCase();
  if (!VALID_MODES.has(target)) {
    return `Unknown mode '${arg}'. Valid modes: cascade, binder, gated, prose, rpc.`;
  }
  session.mode = target as RenderMode;
  return `Switched active mode to \`${session.mode}\`.`;
}

function applyBudgetCommand(session: SessionState, arg: string): string {
  const low = arg.toLowerCase();
  if (!low || low === 'off' || low === 'none') {
    session.budgetMs = null;
    return 'Cleared latency budget.';
  }
  const parsed = Number(low);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return `Invalid budget '${arg}'. Pass a positive number in ms or 'off'.`;
  }
  session.budgetMs = parsed;
  return `Set latency budget to ${parsed} ms.`;
}

function describeLastTrace(session: SessionState): string {
  return session.lastTrace
    ? `Last trace:\n\`\`\`json\n${JSON.stringify(session.lastTrace, null, 2)}\n\`\`\``
    : 'No decision trace recorded yet.';
}

function describeHelp(session: SessionState): string {
  return [
    '### A2UI Node Decision Playground',
    `- Active mode: \`${session.mode}\``,
    `- Decision backend: \`${session.backendKind}\` (\`${session.backend.modelId}\`)`,
    '- Commands: `/mode <cascade|binder|gated|prose|rpc>`, `/backend <mock|gemini|jev|step0>`, `/budget <ms|off>`, `/trace`, `/help`',
  ].join('\n');
}

function buildTurnErrorResult(
  session: SessionState,
  prompt: string,
  turnBackend: RecordingBackend,
  err: DecisionTurnError,
): PlaygroundTurnResult {
  const error = describeTurnError(err);
  const trace = buildTurnTrace({
    turn: session.turn,
    query: prompt,
    mode: session.mode,
    surfaceId: `${session.mode}_${session.turn}`,
    messages: [],
    calls: turnBackend.calls,
    backend: turnBackend,
    stage: 'abstain_fallback',
    error,
  });
  return {
    mode: session.mode,
    text: `Decision turn failed in \`${session.mode}\` mode: ${error}`,
    messages: [],
    trace,
  };
}

function isClientAction(data: Record<string, unknown>): boolean {
  return data.version === '1.0' && isRecord(data.action) && typeof data.action.name === 'string';
}

interface ParsedUserMessage {
  readonly prompt: string;
  readonly rpcMessages: Record<string, unknown>[];
  readonly clientActions: Record<string, unknown>[];
  readonly pastedPayload?: Record<string, unknown>;
}

function parseUserMessage(userMessage: Message): ParsedUserMessage {
  const texts: string[] = [];
  const rpcMessages: Record<string, unknown>[] = [];
  const clientActions: Record<string, unknown>[] = [];
  let pastedPayload: Record<string, unknown> | undefined;
  for (const part of userMessage.parts ?? []) {
    if (part.kind === 'text') {
      if (part.text.trim()) texts.push(part.text.trim());
      continue;
    }
    if (part.kind !== 'data' || !isRecord(part.data) || 'useStreaming' in part.data) continue;
    const data = part.data;
    if ('callAgentFunction' in data) {
      rpcMessages.push(data);
    } else if (isClientAction(data)) {
      clientActions.push(data.action as Record<string, unknown>);
    } else {
      pastedPayload = data;
    }
  }
  return {prompt: texts.join('\n').trim(), rpcMessages, clientActions, pastedPayload};
}

function buildResponseParts(
  result: PlaygroundTurnResult,
  includeTrace: boolean,
): Array<TextPart | DataPart> {
  const parts: Array<TextPart | DataPart> = [{kind: 'text', text: result.text}];
  for (const msg of result.messages) {
    parts.push({
      kind: 'data',
      data: msg as unknown as Record<string, unknown>,
      metadata: {mimeType: A2UI_MIME_TYPE},
    });
  }
  if (includeTrace) {
    parts.push({
      kind: 'data',
      data: result.trace,
      metadata: {mimeType: PLAYGROUND_TRACE_MIME_TYPE},
    });
  }
  return parts;
}

function buildStatusUpdate(
  taskId: string,
  contextId: string,
  state: 'input-required' | 'failed',
  parts: Array<TextPart | DataPart>,
): TaskStatusUpdateEvent {
  return {
    kind: 'status-update',
    taskId,
    contextId,
    status: {
      state,
      timestamp: new Date().toISOString(),
      message: {
        kind: 'message',
        messageId: randomUUID(),
        role: 'agent',
        taskId,
        contextId,
        parts,
      },
    },
    final: true,
  };
}

/**
 * `@a2a-js/sdk` `AgentExecutor` bridging A2A JSON-RPC + SSE requests to `DecisionPlaygroundAgent`.
 */
export class DecisionPlaygroundExecutor implements AgentExecutor {
  private readonly _agent: DecisionPlaygroundAgent;

  constructor(agent: DecisionPlaygroundAgent) {
    this._agent = agent;
  }

  /**
   * Runs one turn and publishes its terminal status update.
   *
   * Unexpected errors are published as a terminal `failed` status update here, because
   * `eventBus.finished()` runs in `finally` and would otherwise close the bus before
   * `DefaultRequestHandler` could publish its own failure event.
   */
  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const {taskId, contextId, userMessage, task} = requestContext;
    try {
      if (!task) {
        const initialTask: Task = {
          kind: 'task',
          id: taskId,
          contextId,
          status: {state: 'submitted', timestamp: new Date().toISOString()},
          history: [userMessage],
        };
        eventBus.publish(initialTask);
      }
      const result = await this.dispatch(contextId, parseUserMessage(userMessage));
      const meta = userMessage.metadata as Record<string, unknown> | undefined;
      const parts = buildResponseParts(result, Boolean(meta?.a2uiPlaygroundInspector));
      eventBus.publish(buildStatusUpdate(taskId, contextId, 'input-required', parts));
    } catch (err) {
      console.error(`Decision Playground turn failed for task ${taskId}:`, err);
      const reason = err instanceof Error ? err.message : String(err);
      eventBus.publish(
        buildStatusUpdate(taskId, contextId, 'failed', [
          {kind: 'text', text: `Agent execution error: ${reason}`},
        ]),
      );
    } finally {
      eventBus.finished();
    }
  }

  private dispatch(contextId: string, input: ParsedUserMessage): Promise<PlaygroundTurnResult> {
    if (input.rpcMessages.length > 0) {
      return this._agent.handleRpcMessages(contextId, input.rpcMessages);
    }
    const lastAction = input.clientActions[input.clientActions.length - 1];
    if (lastAction) {
      return Promise.resolve(this._agent.handleClientAction(contextId, lastAction));
    }
    return this._agent.handleTurn(contextId, input.prompt, {pastedPayload: input.pastedPayload});
  }

  async cancelTask(_taskId: string, eventBus: ExecutionEventBus): Promise<void> {
    eventBus.finished();
  }
}
