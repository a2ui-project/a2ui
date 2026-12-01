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
import type {RegisteredTool} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {getAppInternals} from '../server/app_internals.js';
import type {A2uiApp, A2uiToolExtra} from '../server/create_a2ui_app.js';
import {
  applyDataRefResult,
  compileExpressToMessages,
  formatExpressError,
  type CompiledExpressResult,
  type ExpressDataRefResult,
} from './compile_express.js';
import {loadCatalogsFromSchemaFile, selectCatalogs} from './load_catalogs.js';

/** Default MCP tool name for reading the A2UI Express catalog guide. */
export const DEFAULT_GUIDE_TOOL_NAME = 'get_a2ui_guide';

/** Default MCP tool name for compiling and rendering host-authored A2UI Express. */
export const DEFAULT_RENDER_TOOL_NAME = 'render_a2ui';

/** Default built-in follow-up action name registered when `allowSubmit` is enabled. */
export const DEFAULT_SUBMIT_ACTION_NAME = 'submit';

/** Summary metadata passed to {@link RegisterExpressToolsOptions.formatSummary}. */
export interface ExpressRenderSummaryInfo {
  readonly summary: string;
  readonly surfaceId: string;
  readonly componentTypes: readonly string[];
  readonly dataRef?: string;
}

/** Options of {@link registerExpressTools}. */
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
  /** Few-shot Express examples keyed by scenario name, included in the guide. Optional. */
  readonly examples?: Record<string, string>;
  /**
   * Automatically sets `sendDataModel: true` on compiled `createSurface` messages unless Express
   * sets it explicitly. Optional (default: `true`).
   */
  readonly defaultSendDataModel?: boolean;
  /**
   * Registers a safe built-in `'submit'` follow-up action on `app` so host-authored cards can
   * post user decisions back into the chat via fixed-template `ui/message`. Ideal for pass-through
   * renderers and backend-free domain rendering kits; backend-connected servers usually register
   * their own `app.action` or `app.followUp` handlers instead. Optional (default: `false`).
   */
  readonly allowSubmit?: boolean;
  /**
   * Resolves an opaque `dataRef` handle returned by a domain data tool on this server into
   * authoritative data merged into the surface's `dataModel` before validation and rendering.
   * When provided, `render_a2ui` accepts an optional `dataRef` argument and the guide documents it.
   */
  readonly resolveDataRef?: (
    dataRef: string,
    context: {surfaceId: string; extra: A2uiToolExtra},
  ) => ExpressDataRefResult | undefined | Promise<ExpressDataRefResult | undefined>;
  /**
   * Explicit `@a2ui/agent` catalogs to use instead of loading them from the app's
   * `catalogSchema`. Optional.
   */
  readonly catalogs?: readonly CatalogApi[];
  /**
   * Optional async post-processing hook applied to compiled A2UI messages after Express
   * compilation (and `dataRef` merging) and before schema validation and rendering. Useful for
   * server-side image hydration (converting external image URLs into strict-CSP-safe `data:` URIs)
   * or domain message normalization.
   */
  readonly transformMessages?: (
    messages: readonly AgentToRendererMessage[],
    context: {surfaceId: string; extra: A2uiToolExtra},
  ) => readonly AgentToRendererMessage[] | Promise<readonly AgentToRendererMessage[]>;
  /** Customizes the text summary returned to the host model after a successful render. Optional. */
  readonly formatSummary?: (info: ExpressRenderSummaryInfo) => string;
}

/** Handle returned by {@link registerExpressTools}. */
export interface ExpressToolsHandle {
  readonly guideToolName: string;
  readonly renderToolName: string;
  readonly guideTool: RegisteredTool;
  readonly renderTool: RegisteredTool;
  readonly catalogs: readonly CatalogApi[];
  /** Builds the full Express guide Markdown string for all catalogs or a requested subset. */
  getGuide(catalogIds?: readonly string[]): string;
  /** Compiles Express directly using the same pipeline as the render tool. */
  compile(params: {
    express: string;
    surfaceId?: string;
    catalogs?: readonly string[];
    dataRefResult?: ExpressDataRefResult;
  }): CompiledExpressResult;
}

/**
 * Registers two MCP tools on `app` so the **host model** can author A2UI Express directly without
 * any server-side LLM:
 *
 * 1. `get_a2ui_guide` (plain text tool, no iframe): returns the A2UI Express grammar, component
 *    and function signatures for the app's catalogs, registered `app.action`/`app.followUp`
 *    contracts, and MCP Apps layout guidelines.
 * 2. `render_a2ui` (MCP App UI tool): compiles host-authored A2UI Express to v1.0 A2UI messages,
 *    optionally merges authoritative server data from `dataRef`, validates via `app.validate()`,
 *    and returns `structuredContent.a2ui` for inline rendering.
 */
export function registerExpressTools(
  app: A2uiApp,
  options: RegisterExpressToolsOptions = {},
): ExpressToolsHandle {
  const {server, catalogSchema} = getAppInternals(app);
  const guideToolName = options.guideToolName ?? DEFAULT_GUIDE_TOOL_NAME;
  const renderToolName = options.renderToolName ?? DEFAULT_RENDER_TOOL_NAME;
  const defaultSendDataModel = options.defaultSendDataModel ?? true;
  const catalogs: readonly CatalogApi[] =
    options.catalogs !== undefined
      ? [...options.catalogs]
      : loadCatalogsFromSchemaFile(catalogSchema);

  if (catalogs.length === 0) {
    throw new Error('registerExpressTools requires at least one catalog.');
  }

  if (options.allowSubmit) {
    app.followUp(DEFAULT_SUBMIT_ACTION_NAME, {
      description:
        'Submits the user decision or form state back into the conversation via a safe quoted message.',
      template: 'Submitted ({action}): {summary}',
      argsSchema: {
        action: z
          .string()
          .min(1)
          .describe('Short label for the decision or action, e.g. "confirm_plan".'),
        summary: z
          .union([z.string(), z.number(), z.boolean(), z.array(z.unknown()), z.record(z.unknown())])
          .default('see updated card data')
          .describe('Bound data value or short summary from the card.'),
      },
      maxValueLength: 320,
    });
  }

  function buildGuide(requestedCatalogIds?: readonly string[]): string {
    const selected = selectCatalogs(catalogs, requestedCatalogIds);
    const selectedIds = new Set(selected.map(catalog => catalog.id));
    const catalogExamples: Record<string, string> = {};
    const scenarioExamples: Array<[string, string]> = [];
    if (options.examples) {
      for (const [key, value] of Object.entries(options.examples)) {
        if (selectedIds.has(key)) {
          catalogExamples[key] = value;
        } else {
          scenarioExamples.push([key, value]);
        }
      }
    }
    const format = new ExpressFormatFactory().createFormat(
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
    const actionDocs = app.describeActions().trim();

    const hostRules = [
      '## MCP App Rendering Rules',
      '',
      `- Pass your A2UI Express code to \`${renderToolName}\` (raw Express or wrapped in \`<a2ui>...</a2ui>\` are both accepted).`,
      `- Set \`sendDataModel=true\` on \`surface("id", sendDataModel=true)\` whenever the card has interactive controls or selections so edits sync back into conversation context.`,
      '- Keep initial inline cards compact (target <= 700px height). Put secondary detail in `Collapsible` or `Tabs` rather than tall walls of text.',
      `- Make \`${renderToolName}\` the **final tool call of your turn** so the host renders the interactive card directly below your response instead of collapsing it inside intermediate tool steps.`,
      '- Keep user-facing labels and copy clean and natural (never leak protocol terms such as `@path`, `@call`, `A2UI`, or internal `dataRef` IDs in visible UI text).',
      ...(actionDocs
        ? [
            '- Bind interactive events ONLY to the registered actions listed below. Never invent unregistered action names such as `Event("click")`.',
          ]
        : [
            '- No server actions are registered on this app; use read-only displays and client-side bindings only.',
          ]),
      ...(options.resolveDataRef
        ? [
            '- **Authoritative `dataRef` injection**: Call the server domain data tool first to obtain a `dataRef` handle and its documented `$/...` data paths. Pass `dataRef` to `' +
              renderToolName +
              '` and bind components to those `$/...` paths instead of copying or retyping authoritative records into Express.',
          ]
        : []),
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
        `Returns the A2UI Express grammar, component signatures, registered server actions, and layout rules for rendering interactive UI with "${renderToolName}". Call once before authoring Express. Available catalogs: ${catalogListText}.`,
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
      .optional()
      .describe('Optional fallback surface ID if omitted in Express (default: "main").'),
    catalogs: z
      .array(z.string())
      .optional()
      .describe(
        'Optional subset of catalog IDs active for this render. Omit to allow all catalogs.',
      ),
    ...(options.resolveDataRef
      ? {
          dataRef: z
            .string()
            .optional()
            .describe(
              'Opaque dataRef handle returned by a domain data tool on this server. Authoritative server data is merged into the surface dataModel automatically.',
            ),
        }
      : {}),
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
      const dataRef =
        'dataRef' in args && typeof args.dataRef === 'string' ? args.dataRef : undefined;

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

      if (dataRef !== undefined && options.resolveDataRef) {
        const dataRefResult = await options.resolveDataRef(dataRef, {
          surfaceId: compiled.surfaceId,
          extra,
        });
        if (!dataRefResult) {
          throw new Error(
            `Unknown or expired dataRef "${dataRef}". Call the domain data tool again to get a fresh dataRef.`,
          );
        }
        try {
          compiled = applyDataRefResult(compiled, dataRefResult);
        } catch (error) {
          throw new Error(formatExpressError(error, selected, guideToolName));
        }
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
        ...(dataRef !== undefined ? {dataRef} : {}),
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
        dataRefResult: params.dataRefResult,
      });
    },
  };
}
