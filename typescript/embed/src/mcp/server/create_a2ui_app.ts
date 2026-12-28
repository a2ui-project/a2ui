/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/// <reference types="node" />

import {readFile} from 'node:fs/promises';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import type {McpServer, RegisteredTool} from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  getParseErrorMessage,
  objectFromShape,
  safeParseAsync,
  type AnySchema,
  type ShapeOutput,
  type ZodRawShapeCompat,
} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type {RequestHandlerExtra} from '@modelcontextprotocol/sdk/shared/protocol.js';
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  ToolAnnotations,
} from '@modelcontextprotocol/sdk/types.js';
import {
  ACTION_TOOL_NAME,
  ActionCallSchema,
  DEFAULT_RESOURCE_URI,
  toToolResult,
  type ActionCall,
  type CatalogSchemaFile,
} from '../../contract/index.js';
import {A2uiValidator, type A2uiValidationResult} from './a2ui_validator.js';
import {loadCatalogSchemaFile} from './load_catalog_schema_file.js';
import {
  registerExpressToolsOnApp,
  type ExpressToolsHandle,
  type RegisterExpressToolsOptions,
} from './register_express_tools.js';
import {
  DEFAULT_MAX_USER_MESSAGE_BYTES,
  sanitizeUserMessage,
  validateMaxUserMessageBytes,
} from '../../contract/sanitize_user_message.js';

/** The origins the app may load resources from or connect to, enforced by the host's CSP. */
export interface A2uiAppCsp {
  /** Origins for images, scripts, stylesheets, fonts and media. */
  resourceDomains?: string[];
  /** Origins for fetch, XHR and WebSocket connections. */
  connectDomains?: string[];
}

/** Options of {@link createA2uiApp}. */
export interface A2uiAppOptions {
  /**
   * The MCP App View HTML built by `build()` from `@a2ui/embed/build`: a path or URL to the file, read again on
   * every resource read so that a rebuilt View is served without restarting the MCP server, or its
   * content.
   */
  html: string | URL | {text: string};
  /**
   * The catalog schema file written next to the View HTML: a path or URL to the file, read once
   * when the app is created, or its parsed content.
   */
  catalogSchema: string | URL | CatalogSchemaFile;
  /** The URI of the MCP App View resource. Optional (default: `ui://a2ui/app.html`). */
  resourceUri?: string;
  /** The name of the MCP App View resource. Optional (default: `'A2UI app'`). */
  resourceName?: string;
  /** The origins the View needs beyond its own inline content. Optional (default: none). */
  csp?: A2uiAppCsp;
  /** Whether the View asks the host for a visible border. Optional (default: the host decides). */
  prefersBorder?: boolean;
  /**
   * Default maximum UTF-8 byte length for `userMessage` returned by `app.action` handlers.
   * Optional (default: 4096 bytes / 4 KiB). Pass `null` to disable the cap.
   */
  maxUserMessageBytes?: number | null;
}

/** The request context the MCP SDK passes to tool handlers. */
export type A2uiToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** The configuration of a tool registered with {@link A2uiApp.tool}. */
export interface A2uiToolConfig<Args extends ZodRawShapeCompat> {
  /** A human-readable title. */
  title?: string;
  /** What the tool does, for the host model. */
  description: string;
  /** The tool's arguments, as a zod raw shape. Optional (default: no arguments). */
  inputSchema?: Args;
  /** Hints about the tool's behavior. */
  annotations?: ToolAnnotations;
  /** Extra tool metadata. The app's `ui.resourceUri` is added to it. */
  _meta?: Record<string, unknown>;
}

/** What a tool handler returns. */
export interface A2uiToolOutput {
  /** A text summary of the result for the host model. The host model never sees the A2UI. */
  text: string;
  /**
   * The A2UI messages that render the result in the MCP App View (A2UI renderer). Omit for a
   * text-only result.
   */
  a2ui?: AgentToRendererMessage[];
}

/** A handler of a tool registered with {@link A2uiApp.tool}. */
export type A2uiToolHandler<Args extends ZodRawShapeCompat> = (
  args: ShapeOutput<Args>,
  extra: A2uiToolExtra,
) => A2uiToolOutput | Promise<A2uiToolOutput>;

/** The configuration of an action registered with {@link A2uiApp.action}. */
export interface A2uiActionConfig<Args extends ZodRawShapeCompat> {
  /** What the action does. */
  description?: string;
  /** The schema of the action's `context`, as a zod raw shape. */
  argsSchema: Args;
  /**
   * Maximum UTF-8 byte length for `userMessage` returned by this action. Overrides the app-wide
   * default (4 KiB). Pass `null` to disable the cap for this action.
   */
  maxUserMessageBytes?: number | null;
}

/** Where an inbound A2UI action event comes from. */
export interface A2uiActionContext {
  /** The surface that dispatched the event. */
  surfaceId: string;
  /** The component that dispatched the event, when the renderer knows it. */
  sourceComponentId?: string;
  /** The request context of the `a2ui_action` call. */
  extra: A2uiToolExtra;
}

/** What an action handler returns. */
export interface A2uiActionOutput {
  /** The A2UI messages to apply in place, typically updates to the dispatching surface. */
  a2ui?: AgentToRendererMessage[];
  /** A text summary of the outcome. */
  text?: string;
  /**
   * A server-constructed message posted to the conversation as a user turn via MCP Apps
   * `ui/message` (distinct from A2UI v1.0's renderer-side `Event.userMessage`, which `@a2ui/embed`
   * ignores). Control and bidirectional formatting characters are stripped, and UTF-8 byte length
   * is capped at `maxUserMessageBytes` (4 KiB by default; pass `null` to disable).
   */
  userMessage?: string;
}

/** A handler of an action registered with {@link A2uiApp.action}. */
export type A2uiActionHandler<Args extends ZodRawShapeCompat> = (
  args: ShapeOutput<Args>,
  context: A2uiActionContext,
) => A2uiActionOutput | Promise<A2uiActionOutput>;

/** An A2UI MCP App served by an MCP server, created with {@link createA2uiApp}. */
export interface A2uiApp {
  /** The URI of the MCP App View resource. */
  readonly resourceUri: string;

  /**
   * Registers a tool whose result renders in the MCP App View (A2UI renderer). The handler returns
   * a text summary for the host model and, optionally, A2UI messages for the View; the messages
   * are validated before they are sent, and an invalid result becomes an error result that lists
   * the problems.
   */
  tool<Args extends ZodRawShapeCompat = Record<never, AnySchema>>(
    name: string,
    config: A2uiToolConfig<Args>,
    handler: A2uiToolHandler<Args>,
  ): RegisteredTool;

  /**
   * Registers an action handler invoked when a component dispatches an A2UI `Event`
   * (`action.event`) with this name. The handler receives the event's `context` validated against
   * `argsSchema`, and can return in-place `a2ui` updates, a server-constructed `userMessage`
   * posted to chat via `ui/message`, or both.
   */
  action<Args extends ZodRawShapeCompat>(
    name: string,
    config: A2uiActionConfig<Args>,
    handler: A2uiActionHandler<Args>,
  ): void;

  /** Validates A2UI messages against the A2UI specification and the app's catalogs. */
  validate(messages: unknown): A2uiValidationResult;

  /**
   * Registers a plain-text catalog guide tool (`get_a2ui_guide`) and an MCP App render tool
   * (`render_a2ui`) so the host model can author A2UI Express directly without a server-side LLM.
   */
  registerExpressTools(options?: RegisterExpressToolsOptions): ExpressToolsHandle;
}

interface ActionRoute {
  description?: string;
  argsSchema: ZodRawShapeCompat;
  handler: A2uiActionHandler<ZodRawShapeCompat>;
  maxUserMessageBytes: number | null;
}

/**
 * Serves an A2UI MCP App from an MCP `server`: registers the View HTML as an MCP Apps resource and
 * returns an {@link A2uiApp} to register the tools that render in it and the action events it
 * dispatches.
 *
 * @throws If the catalog schema cannot be read or is invalid, or if `maxUserMessageBytes` is
 *     invalid.
 */
export function createA2uiApp(server: McpServer, options: A2uiAppOptions): A2uiApp {
  validateMaxUserMessageBytes(options.maxUserMessageBytes, 'maxUserMessageBytes');
  const defaultMaxUserMessageBytes =
    options.maxUserMessageBytes !== undefined
      ? options.maxUserMessageBytes
      : DEFAULT_MAX_USER_MESSAGE_BYTES;
  const resourceUri = options.resourceUri ?? DEFAULT_RESOURCE_URI;
  const catalogSchemaFile = loadCatalogSchemaFile(options.catalogSchema);
  const validator = new A2uiValidator(catalogSchemaFile);
  const routes = new Map<string, ActionRoute>();
  let actionToolRegistered = false;

  const uiMeta = {
    csp: {...options.csp},
    ...(options.prefersBorder === undefined ? {} : {prefersBorder: options.prefersBorder}),
  };
  registerAppResource(
    server,
    options.resourceName ?? 'A2UI app',
    resourceUri,
    {mimeType: RESOURCE_MIME_TYPE, _meta: {ui: uiMeta}},
    async () => ({
      contents: [
        {
          uri: resourceUri,
          mimeType: RESOURCE_MIME_TYPE,
          text: await readHtml(options.html),
          _meta: {ui: uiMeta},
        },
      ],
    }),
  );

  /** Validates `messages` and builds the result that sends them, or an error result. */
  function send(
    source: string,
    text: string,
    messages: AgentToRendererMessage[],
    userMessage?: {text: string},
  ): CallToolResult {
    const validation = validator.validate(messages);
    if (!validation.ok) {
      return errorResult(
        `${source} returned invalid A2UI, so nothing was rendered:\n` +
          validation.errors.map(error => `- ${error.message}`).join('\n'),
      );
    }
    validator.remember(messages);
    return toToolResult({
      text,
      payload: {messages, ...(userMessage !== undefined ? {userMessage} : {})},
    });
  }

  async function dispatch(call: ActionCall, extra: A2uiToolExtra): Promise<CallToolResult> {
    const route = routes.get(call.name);
    if (!route) {
      return errorResult(`Unknown action "${call.name}".`);
    }
    const parsed = await safeParseAsync(objectFromShape(route.argsSchema), call.context);
    if (!parsed.success) {
      return errorResult(
        `Invalid context for action "${call.name}": ${getParseErrorMessage(parsed.error)}`,
      );
    }
    const args = parsed.data as Record<string, unknown>;
    let output: A2uiActionOutput;
    try {
      output = await route.handler(args, {
        surfaceId: call.surfaceId,
        sourceComponentId: call.sourceComponentId,
        extra,
      });
    } catch (error) {
      return errorResult(`Action "${call.name}" failed: ${errorMessage(error)}`);
    }
    let userMessage: {text: string} | undefined;
    if (output.userMessage !== undefined) {
      const sanitized = sanitizeUserMessage(output.userMessage, route.maxUserMessageBytes);
      if (!sanitized.ok) {
        return errorResult(
          `Action "${call.name}" returned an invalid userMessage: ${sanitized.message}`,
        );
      }
      userMessage = {text: sanitized.text};
    }
    return send(
      `Action "${call.name}"`,
      output.text ?? userMessage?.text ?? `Action "${call.name}" handled.`,
      output.a2ui ?? [],
      userMessage,
    );
  }

  function addRoute(name: string, route: ActionRoute): void {
    if (!name) {
      throw new Error('An action name must not be empty.');
    }
    if (routes.has(name)) {
      throw new Error(`An action named "${name}" is already registered.`);
    }
    if (!actionToolRegistered) {
      registerAppTool(
        server,
        ACTION_TOOL_NAME,
        {
          description: 'Handles the actions of the A2UI app. Only the app calls this tool.',
          inputSchema: ActionCallSchema.shape,
          _meta: {ui: {visibility: ['app']}},
        },
        (call, extra) => dispatch(call, extra),
      );
      actionToolRegistered = true;
    }
    routes.set(name, route);
  }

  const app: A2uiApp = {
    resourceUri,

    tool<Args extends ZodRawShapeCompat = Record<never, AnySchema>>(
      name: string,
      config: A2uiToolConfig<Args>,
      handler: A2uiToolHandler<Args>,
    ): RegisteredTool {
      if (name === ACTION_TOOL_NAME) {
        throw new Error(`The tool name "${ACTION_TOOL_NAME}" is reserved for app actions.`);
      }
      const meta = config._meta ?? {};
      const ui = meta['ui'];
      const inputSchema: ZodRawShapeCompat = config.inputSchema ?? {};
      return registerAppTool(
        server,
        name,
        {
          title: config.title,
          description: config.description,
          inputSchema,
          annotations: config.annotations,
          _meta: {...meta, ui: {...(isRecord(ui) ? ui : {}), resourceUri}},
        },
        async (args, extra): Promise<CallToolResult> => {
          let output: A2uiToolOutput;
          try {
            // The SDK parsed `args` with `inputSchema`, which is `config.inputSchema`.
            output = await handler(args as ShapeOutput<Args>, extra);
          } catch (error) {
            return errorResult(`Tool "${name}" failed: ${errorMessage(error)}`);
          }
          if (output.a2ui === undefined) {
            return {content: [{type: 'text', text: output.text}]};
          }
          return send(`Tool "${name}"`, output.text, output.a2ui);
        },
      );
    },

    action<Args extends ZodRawShapeCompat>(
      name: string,
      config: A2uiActionConfig<Args>,
      handler: A2uiActionHandler<Args>,
    ): void {
      validateMaxUserMessageBytes(
        config.maxUserMessageBytes,
        `The maxUserMessageBytes of action "${name}"`,
      );
      addRoute(name, {
        description: config.description,
        argsSchema: config.argsSchema,
        handler: handler as A2uiActionHandler<ZodRawShapeCompat>,
        maxUserMessageBytes:
          config.maxUserMessageBytes !== undefined
            ? config.maxUserMessageBytes
            : defaultMaxUserMessageBytes,
      });
    },

    validate(messages: unknown): A2uiValidationResult {
      return validator.validate(messages);
    },

    registerExpressTools(expressOptions?: RegisterExpressToolsOptions): ExpressToolsHandle {
      return registerExpressToolsOnApp(app, server, catalogSchemaFile, routes, expressOptions);
    },
  };
  return app;
}

async function readHtml(html: A2uiAppOptions['html']): Promise<string> {
  if (typeof html === 'string' || html instanceof URL) {
    return readFile(html, 'utf8');
  }
  return html.text;
}

function errorResult(text: string): CallToolResult {
  return {content: [{type: 'text', text}], isError: true};
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
