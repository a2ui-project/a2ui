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
  type AgentToRendererMessage,
  type CatalogApi,
  InMemoryCatalogProvider,
  RendererState,
} from '@a2ui/agent';
import {
  buildPredicateAgentFunctions,
  CascadeConfig,
  DecisionCascadeRouter,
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
export const A2UI_MIME_TYPE = 'application/json+a2ui';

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

const DEFAULT_MAX_SESSIONS = 1000;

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

function buildTurnTrace(params: {
  turn: number;
  query: string;
  mode: RenderMode;
  surfaceId: string;
  messages: readonly AgentToRendererMessage[];
  calls: readonly RecordedBatchCall[];
  backend: PlaygroundBackendLike;
  stage: string;
  selectedTemplateId?: string | null;
  toolName?: string | null;
  payload?: unknown;
  stage1Source?: 'llm' | 'direct_tool' | 'tool_call' | 'pasted_json';
}): Record<string, unknown> {
  const questions = params.calls.flatMap(c => c.batch.questions);
  const answers = params.calls.flatMap(c => c.answers);
  const answerById = new Map(answers.map(a => [a.questionId, a]));
  const totalDecisionMs = params.calls.reduce((sum, c) => sum + c.latencyMs, 0);
  const roundedDecisionMs = Number(totalDecisionMs.toFixed(2));

  const messageKinds: string[] = [];
  for (const msg of params.messages) {
    for (const key of Object.keys(msg as unknown as Record<string, unknown>)) {
      if (key !== 'version') messageKinds.push(key);
    }
  }
  const operation = deriveOperation(messageKinds);

  const wireRequest =
    params.calls.length > 0 ? (params.calls[params.calls.length - 1]?.wireRequest ?? null) : null;
  const contextJson =
    params.payload !== undefined && params.payload !== null
      ? JSON.stringify(params.payload, null, 2)
      : (params.calls[0]?.batch.state ?? params.query);

  const decisionInput =
    params.calls.length > 0
      ? {
          backendKind: params.backend.backendKind,
          modelId: params.backend.modelId,
          endpointUrl: params.backend.endpointUrl ?? null,
          wireFormat:
            params.backend.backendKind === 'gemini'
              ? 'gemini_decisions'
              : params.backend.backendKind === 'mock'
                ? 'in_process'
                : params.backend.backendKind,
          decisionCalls: params.calls.length,
          cacheHit: false,
          shapeSignature: null,
          contextJson,
          questionCount: questions.length,
          questions: questions.map(q => {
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
          }),
          wireRequest,
        }
      : null;

  const answeredQuestions = questions.filter(q => answerById.has(q.id));
  const records = answeredQuestions.map(q => {
    const isBool = q.kind === QuestionKind.BOOLEAN;
    const ans = answerById.get(q.id)!;
    const [winner, winnerProb] = ans.top();
    const passed = isBool ? winner === 'yes' && winnerProb >= 0.5 : true;
    const ranked = Object.entries(ans.distribution.probabilities).sort((a, b) => b[1] - a[1]);
    return {
      questionId: q.id,
      kind: isBool ? 'boolean' : 'categorical',
      winner,
      winnerProb: Number(winnerProb.toFixed(4)),
      threshold: isBool ? 0.5 : null,
      outcome: isBool ? (passed ? 'pass' : 'fail') : 'selected',
      pruned: false,
      probabilities: ranked.map(([option, prob]) => ({
        option,
        prob: Number(prob.toFixed(4)),
      })),
    };
  });

  const rawAnswers = answeredQuestions.map(q => {
    const isBool = q.kind === QuestionKind.BOOLEAN;
    const ans = answerById.get(q.id)!;
    const probs = ans.distribution.probabilities;
    if (isBool) {
      return {
        id: q.id,
        kind: 'boolean' as const,
        yes: Number((probs.yes ?? 0).toFixed(4)),
        no: Number((probs.no ?? 0).toFixed(4)),
      };
    }
    const roundedProbs: Record<string, number> = {};
    for (const [k, v] of Object.entries(probs)) {
      roundedProbs[k] = Number(v.toFixed(4));
    }
    return {
      id: q.id,
      kind: 'categorical' as const,
      probabilities: roundedProbs,
    };
  });

  const confidence =
    records.length > 0
      ? Number((records.reduce((sum, r) => sum + r.winnerProb, 0) / records.length).toFixed(4))
      : 0;

  const decisionOutput =
    params.calls.length > 0
      ? {
          stage: params.stage,
          confidence,
          fitScore: null,
          selectedTemplateId: params.selectedTemplateId ?? null,
          fallbackSource: null,
          fallbackReason: null,
          operation,
          records,
          layoutPlan: null,
          rawAnswers,
        }
      : null;

  const stage1Source =
    params.stage1Source ??
    (params.toolName
      ? 'direct_tool'
      : params.payload !== undefined
        ? 'pasted_json'
        : 'direct_tool');
  const stage1Block =
    params.payload !== undefined && params.payload !== null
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
    schemaVersion: 1,
    turn: params.turn,
    query: params.query,
    compare: false,
    activeMode: params.mode,
    stage1: {
      source: stage1Source,
      model: null,
      llmCalls: 0,
      latencyMs: 0,
      promptTokens: 0,
      outputTokens: 0,
      rawText: params.query || null,
      toolName: params.toolName ?? null,
      toolArgs: null,
      block: stage1Block,
      error: null,
    },
    candidates: [
      {
        mode: params.mode,
        surfaceId: params.surfaceId,
        ok: true,
        error: null,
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
        decisionInput,
        decisionOutput,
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
    let text: string;
    if (cmd.kind === 'mode') {
      const target = cmd.arg.toLowerCase();
      if (!VALID_MODES.has(target)) {
        text = `Unknown mode '${cmd.arg}'. Valid modes: cascade, binder, gated, prose, rpc.`;
      } else {
        session.mode = target as RenderMode;
        text = `Switched active mode to \`${session.mode}\`.`;
      }
    } else if (cmd.kind === 'backend') {
      const target = cmd.arg.toLowerCase();
      if (!VALID_BACKENDS.has(target)) {
        text = `Unknown backend '${cmd.arg}'. Valid backends: mock, gemini, jev, step0.`;
      } else {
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
          text = `Switched decision backend to \`${session.backendKind}\` (\`${nextBackend.modelId}\`).`;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          text = `Failed to switch decision backend to \`${target}\`: ${reason}`;
        }
      }
    } else if (cmd.kind === 'budget') {
      const low = cmd.arg.toLowerCase();
      if (!low || low === 'off' || low === 'none') {
        session.budgetMs = null;
        text = 'Cleared latency budget.';
      } else {
        const parsed = Number(low);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          text = `Invalid budget '${cmd.arg}'. Pass a positive number in ms or 'off'.`;
        } else {
          session.budgetMs = parsed;
          text = `Set latency budget to ${parsed} ms.`;
        }
      }
    } else if (cmd.kind === 'trace') {
      text = session.lastTrace
        ? `Last trace:\n\`\`\`json\n${JSON.stringify(session.lastTrace, null, 2)}\n\`\`\``
        : 'No decision trace recorded yet.';
    } else if (cmd.kind === 'help') {
      text = [
        '### A2UI Node Decision Playground',
        `- Active mode: \`${session.mode}\``,
        `- Decision backend: \`${session.backendKind}\` (\`${session.backend.modelId}\`)`,
        '- Commands: `/mode <cascade|binder|gated|prose|rpc>`, `/backend <mock|gemini|jev|step0>`, `/budget <ms|off>`, `/trace`, `/help`',
      ].join('\n');
    } else {
      text = `Unknown command '${cmd.raw}'. Try /help.`;
    }
    const trace = buildTurnTrace({
      turn: session.turn,
      query: cmd.raw,
      mode: session.mode,
      surfaceId: 'command',
      messages: [],
      calls: [],
      backend: session.backend,
      stage: 'command',
    });
    return {mode: session.mode, text, messages: [], trace};
  }

  handleClientAction(sessionId: string, action: Record<string, unknown>): PlaygroundTurnResult {
    const session = this.getSession(sessionId);
    session.turn += 1;
    const actionName = typeof action.name === 'string' ? action.name : 'unknown';
    const surfaceId = typeof action.surfaceId === 'string' ? action.surfaceId : 'action';
    const context =
      action.context && typeof action.context === 'object' && !Array.isArray(action.context)
        ? (action.context as Record<string, unknown>)
        : null;
    const contextText = context ? ` with context ${JSON.stringify(context)}` : '';
    const trace = buildTurnTrace({
      turn: session.turn,
      query: `action:${actionName}`,
      mode: session.mode,
      surfaceId,
      messages: [],
      calls: [],
      backend: session.backend,
      stage: 'client_action',
      payload: action,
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

    let result: PlaygroundTurnResult;
    switch (session.mode) {
      case RenderMode.CASCADE:
        result = await this.runCascade(session, prompt);
        break;
      case RenderMode.BINDER:
        result = await this.runBinder(session, prompt, options.pastedPayload);
        break;
      case RenderMode.GATED:
        result = await this.runGated(session, prompt, options.pastedPayload);
        break;
      case RenderMode.PROSE:
        result = await this.runProse(session, prompt);
        break;
      case RenderMode.RPC:
        result = await this.runRpc(session, sessionId, prompt);
        break;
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

    const spec = new NamedPredicateSpec({
      name: 'is_actionable_report',
      questionPrompt: 'Is this user report specific and actionable?',
      maxInputLength: 500,
    });
    const [fn] = buildPredicateAgentFunctions(turnBackend.asModel(), [spec], {
      sessionId,
      rateLimiter: this._rateLimiter,
    });

    const responses: AgentToRendererMessage[] = [];
    for (const msg of rpcMessages) {
      const call = msg.callAgentFunction as Record<string, unknown> | undefined;
      const surfaceId = typeof call?.surfaceId === 'string' ? call.surfaceId : 'main';
      const functionCallId =
        typeof call?.functionCallId === 'string' ? call.functionCallId : randomUUID();
      const callFn = call?.callFunction as Record<string, unknown> | undefined;
      const args = (callFn?.args ?? {}) as Record<string, unknown>;
      const value = typeof args.value === 'string' ? args.value : '';
      const passed = (await fn.handler({value}, undefined as never)) as boolean;
      responses.push({
        version: '1.0',
        agentFunctionResponse: {
          surfaceId,
          functionCallId,
          value: passed,
        },
      } as unknown as AgentToRendererMessage);
    }

    const trace = buildTurnTrace({
      turn: session.turn,
      query: 'callAgentFunction',
      mode: RenderMode.RPC,
      surfaceId: 'rpc',
      messages: responses,
      calls: turnBackend.calls,
      backend: turnBackend,
      stage: 'rpc_response',
    });
    session.lastTrace = trace;
    return {
      mode: RenderMode.RPC,
      text: `Evaluated ${responses.length} RPC predicate call(s).`,
      messages: responses,
      trace,
    };
  }

  private async runCascade(session: SessionState, prompt: string): Promise<PlaygroundTurnResult> {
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
    const turnBackend = new RecordingBackend(session.backend);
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
      stage: decision.tier,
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
    const turnBackend = new RecordingBackend(session.backend);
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
      stage: res.abstained ? 'abstained' : 'bound',
      selectedTemplateId: res.targetId,
      toolName: 'get_weather',
      payload: toolOutput,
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
    const turnBackend = new RecordingBackend(session.backend);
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
      stage: 'gated',
      selectedTemplateId: res.templateId,
      payload,
      stage1Source: pastedPayload !== undefined ? 'pasted_json' : 'direct_tool',
    });
    return {
      mode: RenderMode.GATED,
      text: `Gated template kept [${res.keptComponentIds.join(', ')}] and pruned [${res.prunedComponentIds.join(', ')}].`,
      messages: res.messages,
      trace,
    };
  }

  private async runProse(session: SessionState, prompt: string): Promise<PlaygroundTurnResult> {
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
    const turnBackend = new RecordingBackend(session.backend);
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
      stage: res.abstained ? 'abstained' : 'upgraded',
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
  ): Promise<PlaygroundTurnResult> {
    const spec = new NamedPredicateSpec({
      name: 'is_actionable_report',
      questionPrompt: 'Is this user report specific and actionable?',
      maxInputLength: 500,
    });
    const turnBackend = new RecordingBackend(session.backend);
    const [fn] = buildPredicateAgentFunctions(turnBackend.asModel(), [spec], {
      sessionId,
      rateLimiter: this._rateLimiter,
    });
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
      stage: passed ? 'predicate_pass' : 'predicate_fail',
    });
    return {
      mode: RenderMode.RPC,
      text: `RPC predicate \`${spec.name}\` evaluated to \`${String(passed)}\`.`,
      messages: [],
      trace,
    };
  }
}

function isClientAction(data: Record<string, unknown>): boolean {
  const action = data.action;
  return (
    data.version === '1.0' &&
    action !== null &&
    typeof action === 'object' &&
    !Array.isArray(action) &&
    typeof (action as Record<string, unknown>).name === 'string'
  );
}

/**
 * `@a2a-js/sdk` `AgentExecutor` bridging A2A JSON-RPC + SSE requests to `DecisionPlaygroundAgent`.
 */
export class DecisionPlaygroundExecutor implements AgentExecutor {
  private readonly _agent: DecisionPlaygroundAgent;

  constructor(agent: DecisionPlaygroundAgent) {
    this._agent = agent;
  }

  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    try {
      const {taskId, contextId, userMessage, task} = requestContext;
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

      const texts: string[] = [];
      const rpcMessages: Record<string, unknown>[] = [];
      const clientActions: Record<string, unknown>[] = [];
      let pastedPayload: Record<string, unknown> | undefined;

      for (const part of userMessage.parts ?? []) {
        if (part.kind === 'text' && part.text.trim()) {
          texts.push(part.text.trim());
        } else if (part.kind === 'data' && part.data && typeof part.data === 'object') {
          const data = part.data as Record<string, unknown>;
          if ('useStreaming' in data) continue;
          if ('callAgentFunction' in data) {
            rpcMessages.push(data);
          } else if (isClientAction(data)) {
            clientActions.push(data.action as Record<string, unknown>);
          } else {
            pastedPayload = data;
          }
        }
      }

      const meta = userMessage.metadata as Record<string, unknown> | undefined;
      const includeTrace = Boolean(meta?.a2uiPlaygroundInspector);

      const prompt = texts.join('\n').trim();
      let result: PlaygroundTurnResult;
      if (rpcMessages.length > 0) {
        result = await this._agent.handleRpcMessages(contextId, rpcMessages);
      } else if (clientActions.length > 0) {
        result = this._agent.handleClientAction(contextId, clientActions[clientActions.length - 1]);
      } else {
        result = await this._agent.handleTurn(contextId, prompt, {pastedPayload});
      }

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

      const responseMessage: Message = {
        kind: 'message',
        messageId: randomUUID(),
        role: 'agent',
        taskId,
        contextId,
        parts,
      };
      const statusUpdate: TaskStatusUpdateEvent = {
        kind: 'status-update',
        taskId,
        contextId,
        status: {
          state: 'input-required',
          timestamp: new Date().toISOString(),
          message: responseMessage,
        },
        final: true,
      };
      eventBus.publish(statusUpdate);
    } finally {
      eventBus.finished();
    }
  }

  async cancelTask(_taskId: string, eventBus: ExecutionEventBus): Promise<void> {
    eventBus.finished();
  }
}
