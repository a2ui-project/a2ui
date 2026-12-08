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
 * Express + `@a2a-js/sdk` HTTP/SSE entrypoint for the A2UI Node Decision Playground.
 */

import fs from 'fs';
import {pathToFileURL} from 'url';

import type {AgentCard} from '@a2a-js/sdk';
import {DefaultRequestHandler, InMemoryTaskStore} from '@a2a-js/sdk/server';
import {agentCardHandler, jsonRpcHandler, UserBuilder} from '@a2a-js/sdk/server/express';
import express from 'express';

import {
  type BackendKind,
  createPlaygroundModel,
  type FetchLike,
  GeminiDecisionAdapter,
  JevDecisionAdapter,
  type PlaygroundBackendLike,
  PlaygroundMockBackend,
  RecordingBackend,
  StepZeroLogprobAdapter,
} from './adapters.js';
import {
  A2UI_MIME_TYPE,
  DecisionPlaygroundAgent,
  DecisionPlaygroundExecutor,
  parseCommand,
  PLAYGROUND_TRACE_MIME_TYPE,
  RenderMode,
} from './agent.js';

const DEFAULT_PORT = 10004;
const DEFAULT_HOST = '127.0.0.1';
const ALLOWED_CORS_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const ALLOWED_CORS_METHODS = 'GET, POST, OPTIONS';
const ALLOWED_CORS_HEADERS = 'Content-Type, Accept, Authorization';

export function buildAgentCard(port: number): AgentCard {
  return {
    name: 'A2UI Decision Playground (Node)',
    description:
      'Interactive A2UI Decision Playground demonstrating cascade, binder, gated, prose, and RPC tracks.',
    protocolVersion: '0.3.0',
    version: '1.0.0',
    url: `http://localhost:${port}/a2a/json-rpc`,
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [
      {
        id: 'decision_playground',
        name: 'A2UI Decision Playground',
        description: 'Demonstrates local decision-model A2UI synthesis across all five tracks.',
        tags: ['a2ui', 'decision', 'playground'],
        examples: ['/mode binder', 'Show weather for Seattle', '/mode gated'],
      },
    ],
    capabilities: {
      streaming: true,
      extensions: [
        {
          uri: 'https://a2ui.org/a2a-extension/a2ui/v1.0',
          description: 'Ability to render A2UI v1.0 surfaces',
          required: false,
        },
      ],
    },
  };
}

export interface CreateAppOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly backend?: PlaygroundBackendLike;
  readonly fetchImpl?: FetchLike;
}

/**
 * Builds the Express app, agent card, and playground agent without listening.
 */
export function createApp(options: CreateAppOptions = {}): {
  app: express.Express;
  agentCard: AgentCard;
  agent: DecisionPlaygroundAgent;
} {
  const env = options.env ?? process.env;
  const rawPort = env.PORT ? parseInt(env.PORT, 10) : DEFAULT_PORT;
  const port = options.port ?? (Number.isNaN(rawPort) ? DEFAULT_PORT : rawPort);
  const agent = new DecisionPlaygroundAgent({
    backend: options.backend,
    env,
    fetchImpl: options.fetchImpl,
  });
  const agentCard = buildAgentCard(port);
  const requestHandler = new DefaultRequestHandler(
    agentCard,
    new InMemoryTaskStore(),
    new DecisionPlaygroundExecutor(agent),
  );

  const app = express();
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const isAllowedOrigin = typeof origin === 'string' && ALLOWED_CORS_ORIGIN.test(origin);
    if (isAllowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', ALLOWED_CORS_METHODS);
      res.setHeader('Access-Control-Allow-Headers', ALLOWED_CORS_HEADERS);
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && !isAllowedOrigin ? 403 : 204).end();
      return;
    }
    next();
  });

  app.use(express.json());
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (
        err instanceof SyntaxError &&
        'status' in err &&
        (err as {status?: number}).status === 400
      ) {
        res.status(400).json({
          jsonrpc: '2.0',
          id: null,
          error: {code: -32700, message: 'Parse error: invalid JSON.'},
        });
        return;
      }
      next(err);
    },
  );
  app.use(
    '/.well-known/agent-card.json',
    agentCardHandler({agentCardProvider: async () => agentCard}),
  );
  app.use(
    '/a2a/json-rpc',
    jsonRpcHandler({requestHandler, userBuilder: UserBuilder.noAuthentication}),
  );

  return {app, agentCard, agent};
}

export function main() {
  const rawPort = process.env.PORT ? parseInt(process.env.PORT, 10) : DEFAULT_PORT;
  const port = Number.isNaN(rawPort) ? DEFAULT_PORT : rawPort;
  const host = process.env.HOST ?? DEFAULT_HOST;
  const {app, agent} = createApp({port});
  return app.listen(port, host, () => {
    console.log(`A2UI Node Decision Playground listening on http://${host}:${port}`);
    console.log(`Backend: ${agent.backend.backendKind} (${agent.backend.modelId})`);
    console.log(`JSON-RPC endpoint: http://${host}:${port}/a2a/json-rpc`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main();
}

export {
  A2UI_MIME_TYPE,
  type BackendKind,
  createPlaygroundModel,
  DecisionPlaygroundAgent,
  DecisionPlaygroundExecutor,
  type FetchLike,
  GeminiDecisionAdapter,
  JevDecisionAdapter,
  parseCommand,
  PLAYGROUND_TRACE_MIME_TYPE,
  type PlaygroundBackendLike,
  PlaygroundMockBackend,
  RecordingBackend,
  RenderMode,
  StepZeroLogprobAdapter,
};
