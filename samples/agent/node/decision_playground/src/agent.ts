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

interface SessionState {
  mode: RenderMode;
  backendKind: BackendKind;
  budgetMs: number | null;
  turn: number;
  lastTrace: Record<string, unknown> | null;
}

function buildTurnTrace(params: {
  turn: number;
  query: string;
  mode: RenderMode;
  surfaceId: string;
  messages: readonly AgentToRendererMessage[];
  calls: readonly RecordedBatchCall[];
  backend: RecordingBackend;
  stage: string;
  selectedTemplateId?: string | null;
  toolName?: string | null;
  payload?: unknown;
}): Record<string, unknown> {
  const questions = params.calls.flatMap(c => c.batch.questions);
  const answers = params.calls.flatMap(c => c.answers);
  const answerById = new Map(answers.map(a => [a.questionId, a]));
  const totalDecisionMs = params.calls.reduce((sum, c) => sum + c.latencyMs, 0);

  const decisionInput =
    params.calls.length > 0
      ? {
          backendKind: params.backend.backendKind,
          modelId: params.backend.modelId,
          endpointUrl: params.backend.endpointUrl,
          wireFormat:
            params.backend.backendKind === 'gemini'
              ? 'gemini_decisions'
              : params.backend.backendKind === 'mock'
                ? 'in_process'
                : params.backend.backendKind,
          decisionCalls: params.calls.length,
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
        }
      : null;

  const decisionOutput =
    params.calls.length > 0
      ? {
          stage: params.stage,
          selectedTemplateId: params.selectedTemplateId ?? null,
          records: questions
            .filter(q => answerById.has(q.id))
            .map(q => {
              const isBool = q.kind === QuestionKind.BOOLEAN;
              const ans = answerById.get(q.id)!;
              const [winner, winnerProb] = ans.top();
              const passed = isBool ? winner === 'yes' && winnerProb >= 0.5 : true;
              const ranked = Object.entries(ans.distribution.probabilities).sort(
                (a, b) => b[1] - a[1],
              );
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
            }),
        }
      : null;

  const messageKinds: string[] = [];
  for (const msg of params.messages) {
    for (const key of Object.keys(msg as unknown as Record<string, unknown>)) {
      if (key !== 'version') messageKinds.push(key);
    }
  }

  return {
    schemaVersion: 1,
    turn: params.turn,
    query: params.query,
    compare: false,
    activeMode: params.mode,
    stage1: {
      source: params.toolName ? 'tool' : 'user',
      toolName: params.toolName ?? null,
      payload: params.payload ?? null,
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
          decisionLatencyMs: Number(totalDecisionMs.toFixed(2)),
          decisionCalls: params.calls.length,
        },
        decisionInput,
        decisionOutput,
        wireOutput: {
          surfaceId: params.surfaceId,
          messageCount: params.messages.length,
          messageKinds,
          messages: params.messages,
        },
      },
    ],
  };
}

export class DecisionPlaygroundAgent {
  private readonly _catalog: CatalogApi;
  private readonly _env: NodeJS.ProcessEnv;
  private readonly _fetchImpl?: FetchLike;
  private _backend: RecordingBackend;
  private readonly _sessions = new Map<string, SessionState>();
  private readonly _rateLimiter = new SessionRateLimiter({maxCalls: 30, windowSeconds: 60});

  constructor(
    options: {
      backend?: RecordingBackend;
      env?: NodeJS.ProcessEnv;
      fetchImpl?: FetchLike;
    } = {},
  ) {
    this._catalog = buildPlaygroundCatalog();
    this._env = options.env ?? process.env;
    this._fetchImpl = options.fetchImpl;
    this._backend =
      options.backend ?? createPlaygroundModel({env: this._env, fetchImpl: this._fetchImpl});
  }

  get backend(): RecordingBackend {
    return this._backend;
  }

  private getSession(sessionId: string): SessionState {
    let s = this._sessions.get(sessionId);
    if (!s) {
      s = {
        mode: RenderMode.CASCADE,
        backendKind: this._backend.backendKind,
        budgetMs: null,
        turn: 0,
        lastTrace: null,
      };
      this._sessions.set(sessionId, s);
    }
    return s;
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
        this._backend = createPlaygroundModel({
          backend: target as BackendKind,
          env: this._env,
          fetchImpl: this._fetchImpl,
        });
        session.backendKind = this._backend.backendKind;
        text = `Switched decision backend to \`${session.backendKind}\` (\`${this._backend.modelId}\`).`;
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
        `- Decision backend: \`${session.backendKind}\` (\`${this._backend.modelId}\`)`,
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
      backend: this._backend,
      stage: 'command',
    });
    return {mode: session.mode, text, messages: [], trace};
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
    const turnBackend = new RecordingBackend(this._backend);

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
    const turnBackend = new RecordingBackend(this._backend);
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
    const turnBackend = new RecordingBackend(this._backend);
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
    const turnBackend = new RecordingBackend(this._backend);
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
    const turnBackend = new RecordingBackend(this._backend);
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
    const turnBackend = new RecordingBackend(this._backend);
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

/**
 * `@a2a-js/sdk` `AgentExecutor` bridging A2A JSON-RPC + SSE requests to `DecisionPlaygroundAgent`.
 */
export class DecisionPlaygroundExecutor implements AgentExecutor {
  private readonly _agent: DecisionPlaygroundAgent;

  constructor(agent: DecisionPlaygroundAgent) {
    this._agent = agent;
  }

  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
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
    let pastedPayload: Record<string, unknown> | undefined;

    for (const part of userMessage.parts ?? []) {
      if (part.kind === 'text' && part.text.trim()) {
        texts.push(part.text.trim());
      } else if (part.kind === 'data' && part.data && typeof part.data === 'object') {
        const data = part.data as Record<string, unknown>;
        if ('useStreaming' in data) continue;
        if ('callAgentFunction' in data) {
          rpcMessages.push(data);
        } else {
          pastedPayload = data;
        }
      }
    }

    const meta = userMessage.metadata as Record<string, unknown> | undefined;
    const includeTrace =
      meta && 'a2uiPlaygroundInspector' in meta ? Boolean(meta.a2uiPlaygroundInspector) : true;

    const prompt = texts.join('\n').trim();
    const result =
      rpcMessages.length > 0
        ? await this._agent.handleRpcMessages(contextId, rpcMessages)
        : await this._agent.handleTurn(contextId, prompt, {pastedPayload});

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
    eventBus.finished();
  }

  async cancelTask(_taskId: string, eventBus: ExecutionEventBus): Promise<void> {
    eventBus.finished();
  }
}
