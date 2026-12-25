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

import {ExpressFormatFactory, type CatalogApi} from '@a2ui/agent';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';
import type {McpServer, RegisteredTool} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {ACTION_TOOL_NAME, type CatalogSchemaFile} from '../../contract/index.js';
import {
  compileExpressToMessages,
  formatExpressError,
  SURFACE_MESSAGE_KINDS,
  type CompiledExpressResult,
} from './compile_express.js';
import type {A2uiApp, A2uiToolExtra} from './create_a2ui_app.js';
import {describeActionRoutes, type DescribedActionRoute} from './describe_actions.js';
import {loadCatalogsFromSchemaFile, selectCatalogs} from './load_catalogs.js';
import {DEFAULT_MAX_USER_MESSAGE_BYTES} from '../../contract/sanitize_user_message.js';

/** Default MCP tool name for reading the A2UI Express catalog guide. */
export const DEFAULT_GUIDE_TOOL_NAME = 'get_a2ui_guide';

/** Default MCP tool name for compiling and rendering host-authored A2UI Express. */
export const DEFAULT_RENDER_TOOL_NAME = 'render_a2ui';

/** Default built-in submit action name registered when `allowSubmit` is enabled. */
export const DEFAULT_SUBMIT_ACTION_NAME = 'submit';

const SUBMIT_ACTION_LABEL_RE = /^[A-Za-z0-9_.:-]+$/;
const MAX_SUBMIT_SUMMARY_BYTES = DEFAULT_MAX_USER_MESSAGE_BYTES;
const textEncoder = new TextEncoder();

/** Summary metadata passed to {@link RegisterExpressToolsOptions.formatSummary}. */
export interface ExpressRenderSummaryInfo {
  readonly summary: string;
  readonly surfaceId: string;
  readonly componentTypes: readonly string[];
}

/** Options of {@link A2uiApp.registerExpressTools}. */
export interface RegisterExpressToolsOptions {
  /** Name of the text-only guide tool. Optional (default: `'get_a2ui_guide'`). */
  readonly guideToolName?: string;
  /** Name of the MCP App render tool. Optional (default: `'render_a2ui'`). */
  readonly renderToolName?: string;
  /** Description for the guide tool. Optional. */
  readonly guideToolDescription?: string;
  /** Description for the render tool. Optional. */
  readonly renderToolDescription?: string;
  /** Additional host or domain instructions appended to the generated Express guide. Optional. */
  readonly extraInstructions?: string;
  /**
   * Few-shot Express examples keyed by catalog ID (included only when that catalog is selected) or
   * by scenario name (rendered under `### Express Examples`). Optional.
   */
  readonly examples?: Record<string, string>;
  /**
   * Automatically sets `sendDataModel: true` on compiled `createSurface` messages unless Express
   * sets it explicitly. Optional (default: `true`).
   */
  readonly defaultSendDataModel?: boolean;
  /**
   * Registers a built-in `'submit'` action on `app` so host-authored cards can post user
   * decisions back into the chat via `ui/message`. Optional (default: `false`).
   */
  readonly allowSubmit?: boolean;
  /**
   * Explicit `@a2ui/agent` catalogs to use instead of loading them from the app's
   * `catalogSchema`. Optional.
   */
  readonly catalogs?: readonly CatalogApi[];
  /**
   * Optional async post-processing hook applied to compiled A2UI messages before schema validation
   * and rendering. Useful for server-side image hydration (converting server-owned image URLs into
   * strict-CSP-safe `data:` URIs) or domain message normalization.
   */
  readonly transformMessages?: (
    messages: readonly AgentToRendererMessage[],
    context: {surfaceId: string; extra: A2uiToolExtra},
  ) => readonly AgentToRendererMessage[] | Promise<readonly AgentToRendererMessage[]>;
  /** Customizes the text summary returned to the host model after a successful render. Optional. */
  readonly formatSummary?: (info: ExpressRenderSummaryInfo) => string;
}

/** Handle returned by {@link A2uiApp.registerExpressTools}. */
export interface ExpressToolsHandle {
  readonly guideToolName: string;
  readonly renderToolName: string;
  readonly guideTool: RegisteredTool;
  readonly renderTool: RegisteredTool;
  readonly catalogs: readonly CatalogApi[];
  /** Builds the full Express guide Markdown string for all catalogs or a requested subset. */
  getGuide(catalogIds?: readonly string[]): string;
  /** Compiles Express to A2UI messages without running `transformMessages` or `app.validate()`. */
  compile(params: {
    express: string;
    surfaceId?: string;
    catalogs?: readonly string[];
  }): CompiledExpressResult;
}

/**
 * Registers two MCP tools on `app` so the **host model** can author A2UI Express directly without
 * any server-side LLM:
 *
 * 1. `get_a2ui_guide` (plain text tool, no iframe): returns the A2UI Express grammar, component
 *    and function signatures for the app's catalogs, registered `app.action` contracts, and MCP
 *    Apps layout guidelines.
 * 2. `render_a2ui` (MCP App UI tool): compiles host-authored A2UI Express to v1.0 A2UI messages,
 *    validates via `app.validate()`, and returns `structuredContent.a2ui` for inline rendering.
 */
export function registerExpressToolsOnApp(
  app: A2uiApp,
  server: McpServer,
  catalogSchema: CatalogSchemaFile,
  actionRoutes: ReadonlyMap<string, DescribedActionRoute>,
  options: RegisterExpressToolsOptions = {},
): ExpressToolsHandle {
  const guideToolName = options.guideToolName ?? DEFAULT_GUIDE_TOOL_NAME;
  const renderToolName = options.renderToolName ?? DEFAULT_RENDER_TOOL_NAME;
  const defaultSendDataModel = options.defaultSendDataModel ?? true;
  validateToolNames(guideToolName, renderToolName);
  const catalogs: readonly CatalogApi[] =
    options.catalogs !== undefined
      ? [...options.catalogs]
      : loadCatalogsFromSchemaFile(catalogSchema);
  const formatFactory = new ExpressFormatFactory({
    version: '1.0',
    allowedMessages: SURFACE_MESSAGE_KINDS,
  });
  validateExpressCatalogs(catalogs, catalogSchema, formatFactory);

  if (options.allowSubmit) {
    app.action(
      DEFAULT_SUBMIT_ACTION_NAME,
      {
        description:
          'Submits the user decision or form state back into the conversation via ui/message.',
        argsSchema: {
          action: z
            .string()
            .min(1)
            .max(80)
            .regex(
              SUBMIT_ACTION_LABEL_RE,
              'Must contain only ASCII letters, digits, underscores, dots, colons, or hyphens.',
            )
            .describe('Short label for the decision or action, e.g. "confirm_plan".'),
          summary: z
            .union([
              z.string().max(MAX_SUBMIT_SUMMARY_BYTES),
              z.number(),
              z.boolean(),
              z.array(z.unknown()),
              z.record(z.unknown()),
            ])
            .refine(isWithinSubmitSummaryLimit, {
              message: `Serialized summary must not exceed ${MAX_SUBMIT_SUMMARY_BYTES} bytes.`,
            })
            .default('see updated card data')
            .describe('Bound data value or short summary from the card.'),
        },
      },
      ({action, summary}) => ({
        userMessage: `Submitted (${action}): ${serializeSubmitSummary(summary)}`,
      }),
    );
  }

  function buildGuide(requestedCatalogIds?: readonly string[]): string {
    const selected = selectCatalogs(catalogs, requestedCatalogIds);
    const allCatalogIds = new Set(catalogs.map(catalog => catalog.id));
    const selectedIds = new Set(selected.map(catalog => catalog.id));
    const catalogExamples: Record<string, string> = {};
    const scenarioExamples: Array<[string, string]> = [];
    if (options.examples) {
      for (const [key, value] of Object.entries(options.examples)) {
        if (allCatalogIds.has(key)) {
          if (selectedIds.has(key)) {
            catalogExamples[key] = value;
          }
        } else {
          scenarioExamples.push([key, value]);
        }
      }
    }
    const format = formatFactory.createFormat(
      selected,
      Object.keys(catalogExamples).length > 0 ? catalogExamples : undefined,
    );
    const basePrompt = format.promptGenerator.generate();
    const scenarioExampleSection =
      scenarioExamples.length > 0
        ? [
            '### Express Examples',
            '',
            ...scenarioExamples.flatMap(([name, snippet]) => [
              `#### ${name}`,
              '',
              snippet.trim(),
              '',
            ]),
          ]
            .join('\n')
            .trim()
        : '';
    const actionDocs = describeActionRoutes(actionRoutes).trim();

    const hostRules = [
      '## MCP App Rendering Rules',
      '',
      `- Pass your A2UI Express code to \`${renderToolName}\` (raw Express or wrapped in \`<a2ui>...</a2ui>\` are both accepted).`,
      `- Set \`sendDataModel=true\` on \`surface("id", sendDataModel=true)\` whenever the card has interactive controls or selections so edits sync back into conversation context.`,
      '- Keep initial inline cards compact (target <= 700px height). Group secondary detail in disclosure or tabbed containers when the active catalogs provide them instead of tall walls of text.',
      `- Make \`${renderToolName}\` the **final tool call of your turn** so the host renders the interactive card directly below your response instead of collapsing it inside intermediate tool steps.`,
      '- Keep user-facing labels and copy clean and natural (never leak protocol terms such as `@path`, `@call`, or `A2UI` in visible UI text).',
      ...(actionDocs
        ? [
            '- Bind interactive component events ONLY to the registered event names listed above. Never invent unregistered event names such as `Event("click")`.',
            "- Do not pass `userMessage=` on `Event(...)`; chat follow-up messages are constructed by the MCP server's registered action handlers.",
          ]
        : [
            '- No MCP server actions are registered on this app; use read-only displays, local data bindings, and renderer functions only.',
          ]),
    ].join('\n');

    return [
      basePrompt,
      scenarioExampleSection,
      actionDocs,
      hostRules,
      options.extraInstructions?.trim() ?? '',
    ]
      .filter(section => section.length > 0)
      .join('\n\n');
  }

  const catalogListText = catalogs.map(c => c.id).join(', ');

  const guideTool = server.registerTool(
    guideToolName,
    {
      title: 'A2UI Express Catalog Guide',
      description:
        options.guideToolDescription ??
        `Returns the A2UI Express grammar, component signatures, registered MCP server actions, and layout rules for rendering interactive UI with "${renderToolName}". Call once before authoring Express. Available catalogs: ${catalogListText}.`,
      inputSchema: {
        catalogs: z
          .array(z.string())
          .optional()
          .describe('Optional subset of catalog IDs to document. Omit to include all catalogs.'),
      },
    },
    async (args): Promise<CallToolResult> => {
      try {
        const text = buildGuide(args.catalogs);
        return {content: [{type: 'text', text}]};
      } catch (error) {
        return {
          content: [{type: 'text', text: error instanceof Error ? error.message : String(error)}],
          isError: true,
        };
      }
    },
  );

  const renderInputSchema = {
    express: z
      .string()
      .min(1)
      .describe(
        `A2UI Express DSL source describing the surface (call "${guideToolName}" first for component signatures and registered actions).`,
      ),
    summary: z
      .string()
      .min(1)
      .describe(
        'Concise 1-2 sentence plain-text summary of what the interactive UI shows (read by the model and shown as fallback on text-only hosts).',
      ),
    surfaceId: z
      .string()
      .min(1)
      .optional()
      .describe('Optional fallback surface ID if omitted in Express (default: "main").'),
    catalogs: z
      .array(z.string())
      .optional()
      .describe(
        'Optional subset of catalog IDs active for this render. Omit to allow all catalogs.',
      ),
  };

  const renderTool = app.tool(
    renderToolName,
    {
      title: 'Render A2UI Express',
      description:
        options.renderToolDescription ??
        `Compiles A2UI Express DSL and renders an interactive A2UI MCP App inline in the conversation. Call "${guideToolName}" first if you do not have the catalog signatures yet, and make "${renderToolName}" the final tool call of your turn so the card stays visible inline.`,
      inputSchema: renderInputSchema,
    },
    async (args, extra) => {
      const selected = selectCatalogs(catalogs, args.catalogs);

      let compiled: CompiledExpressResult;
      try {
        compiled = compileExpressToMessages({
          express: args.express,
          catalogs: selected,
          surfaceId: args.surfaceId,
          defaultSendDataModel,
        });
      } catch (error) {
        throw new Error(formatExpressError(error, selected, guideToolName));
      }

      const finalMessages = options.transformMessages
        ? [
            ...(await options.transformMessages(compiled.messages, {
              surfaceId: compiled.surfaceId,
              extra,
            })),
          ]
        : compiled.messages;

      const validation = app.validate(finalMessages);
      if (!validation.ok) {
        const problems = validation.errors.map(err => `- ${err.message}`).join('\n');
        throw new Error(
          `Compiled A2UI failed schema validation:\n${problems}\nCall "${guideToolName}" to verify component properties and retry.`,
        );
      }

      const summaryInfo: ExpressRenderSummaryInfo = {
        summary: args.summary,
        surfaceId: compiled.surfaceId,
        componentTypes: compiled.componentTypes,
      };

      const text = options.formatSummary
        ? options.formatSummary(summaryInfo)
        : [
            args.summary,
            `Rendered interactive surface "${compiled.surfaceId}" (${compiled.componentTypes.join(', ')}).`,
            'The interactive card is now displayed inline; reply briefly to the user without making additional tool calls this turn.',
          ].join('\n');

      return {text, a2ui: finalMessages};
    },
  );

  return {
    guideToolName,
    renderToolName,
    guideTool,
    renderTool,
    catalogs,
    getGuide: buildGuide,
    compile(params) {
      const selected = selectCatalogs(catalogs, params.catalogs);
      return compileExpressToMessages({
        express: params.express,
        catalogs: selected,
        surfaceId: params.surfaceId,
        defaultSendDataModel,
      });
    },
  };
}

function validateToolNames(guideToolName: string, renderToolName: string): void {
  if (guideToolName.trim().length === 0) {
    throw new Error('guideToolName must not be empty.');
  }
  if (renderToolName.trim().length === 0) {
    throw new Error('renderToolName must not be empty.');
  }
  if (guideToolName === ACTION_TOOL_NAME || renderToolName === ACTION_TOOL_NAME) {
    throw new Error(`The tool name "${ACTION_TOOL_NAME}" is reserved for app actions.`);
  }
  if (guideToolName === renderToolName) {
    throw new Error(
      `guideToolName and renderToolName must be distinct, both were "${guideToolName}".`,
    );
  }
}

function validateExpressCatalogs(
  catalogs: readonly CatalogApi[],
  catalogSchema: CatalogSchemaFile,
  formatFactory: ExpressFormatFactory,
): void {
  if (catalogs.length === 0) {
    throw new Error('registerExpressTools requires at least one catalog.');
  }
  for (const catalog of catalogs) {
    if (!Object.hasOwn(catalogSchema.catalogs, catalog.id)) {
      throw new Error(`Catalog "${catalog.id}" is not included in the app's catalogSchema.`);
    }
  }
  // Delegate duplicate-ID and 1.0 release-line validation to @a2ui/agent.
  formatFactory.createFormat([...catalogs]);
}

function serializeSubmitSummary(summary: unknown): string {
  // Escape Unicode line separators so sanitizeUserMessage does not turn them into raw newlines.
  return JSON.stringify(summary)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function isWithinSubmitSummaryLimit(summary: unknown): boolean {
  try {
    return textEncoder.encode(serializeSubmitSummary(summary)).length <= MAX_SUBMIT_SUMMARY_BYTES;
  } catch {
    return false;
  }
}
