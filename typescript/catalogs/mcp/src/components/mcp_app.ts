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

import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {
  ComponentContextFrameHost,
  type SandboxMode,
  type SandboxPermissions,
  type SandboxProtocol,
  type SandboxResource,
} from '@a2ui/sandbox';
import {frameTitleFromProps, SandboxedFrameElement} from '@a2ui/sandbox/lit';
import {
  applyUrlSecurityPolicy,
  PermissiveUrlSecurityPolicy,
  redactUrl,
  type UrlCheckInfo,
  type UrlContext,
} from '@a2ui/web_core';
import {
  AccessibilityAttributesSchema,
  DynamicStringSchema,
  type ComponentApi,
  type WebComponentImplementation,
} from '@a2ui/web_core/v1_0';

import type {McpToolDataPayload} from '../functions/callMcpTool.js';
import {getMcpCatalogConfig} from '../mcp_catalog_config.js';
import {McpAppBridge} from './mcp_app_bridge.js';
import {capCspByUrlPolicy} from './mcp_app_csp.js';

/** Prefix of an `htmlContent` value that was `encodeURIComponent`-encoded for transport. */
export const URL_ENCODED_PREFIX = 'url_encoded:';

/**
 * Sandbox flags of the inner frame an MCP App runs in: scripts and nothing else, as the reference
 * host grants. Form submission, modal dialogs and same-origin access stay denied.
 */
export const MCP_APP_INNER_SANDBOX = 'allow-scripts';

const DEFAULT_URL_POLICY = new PermissiveUrlSecurityPolicy();

/** Accessible name of the frame when the component sets neither `accessibility.label` nor `title`. */
export const DEFAULT_MCP_APP_TITLE = 'MCP App';

/** Decodes the `url_encoded:` transport form; other values are returned unchanged. */
export function decodeHtmlContent(htmlContent: string): string {
  if (htmlContent.startsWith(URL_ENCODED_PREFIX)) {
    try {
      return decodeURIComponent(htmlContent.substring(URL_ENCODED_PREFIX.length));
    } catch (error) {
      console.warn('Failed to decode URL-encoded HTML content:', error);
      return '';
    }
  }
  return htmlContent;
}

/** Per-resource Content Security Policy domain allowlists from `_meta.ui.csp`. */
export const McpAppCspSchema = z
  .object({
    'connectDomains': z.array(z.string()).optional(),
    'resourceDomains': z.array(z.string()).optional(),
    'frameDomains': z.array(z.string()).optional(),
    'baseUriDomains': z.array(z.string()).optional(),
  })
  .strict();

const PermissionFlagSchema = z.union([z.boolean(), z.record(z.unknown())]);

/** Browser capability permissions delegated to the inner sandboxed iframe from `_meta.ui.permissions`. */
export const McpAppPermissionsSchema = z
  .object({
    'camera': PermissionFlagSchema.optional(),
    'microphone': PermissionFlagSchema.optional(),
    'geolocation': PermissionFlagSchema.optional(),
    'clipboardWrite': PermissionFlagSchema.optional(),
  })
  .strict();

function toSandboxPermissions(
  permissions: z.infer<typeof McpAppPermissionsSchema> | undefined,
): SandboxPermissions | undefined {
  if (!permissions) {
    return undefined;
  }
  return {
    ...(permissions.camera ? {camera: {}} : {}),
    ...(permissions.microphone ? {microphone: {}} : {}),
    ...(permissions.geolocation ? {geolocation: {}} : {}),
    ...(permissions.clipboardWrite ? {clipboardWrite: {}} : {}),
  };
}

/** The `McpApp` component of the MCP catalog: a sandboxed MCP App in a surface. */
export const McpAppApi = {
  name: 'McpApp',
  schema: z
    .object({
      'accessibility': AccessibilityAttributesSchema.optional(),
      'htmlContent': DynamicStringSchema.describe(
        'The HTML content of the app, rendered via srcdoc inside the sandbox. A value prefixed with `url_encoded:` is decoded with decodeURIComponent before rendering.',
      ),
      'title': DynamicStringSchema.optional().describe(
        'The title of the app, used as the accessible title of the frame.',
      ),
      'allowedTools': z
        .array(z.string())
        .optional()
        .describe(
          'The names of the MCP tools the app is allowed to call. The host dispatches an authorized `tools/call` request as an A2UI action named after the tool, with the tool arguments as its context, and rejects any other tool call.',
        ),
      'allowedFunctions': z
        .record(z.unknown())
        .optional()
        .describe(
          'A map of authorized host client function names to JSON Schemas describing their expected arguments. The host rejects a `ui/requests/function-call` request whose function is not listed or whose arguments fail validation. The functions must exist in the surface catalog.',
        ),
      'data': z
        .object({
          paths: z
            .record(z.string())
            .describe(
              'A dictionary mapping custom state keys to distinct JSON Pointer paths in the data model. The host pushes a `ui/notifications/data-model-update` notification whenever a bound value changes and writes authorized `ui/notifications/data-model-change` notifications back to the path.',
            ),
        })
        .optional()
        .describe('Data binding configuration for the component.'),
      'csp': McpAppCspSchema.optional().describe(
        'Per-resource Content Security Policy domain allowlists from `_meta.ui.csp`.',
      ),
      'permissions': McpAppPermissionsSchema.optional().describe(
        'Browser capability permissions delegated to the inner sandboxed iframe from `_meta.ui.permissions`.',
      ),
    })
    .strict(),
} satisfies ComponentApi;

/** Properties of `McpApp`, as declared in the catalog. */
export type McpAppProps = z.infer<typeof McpAppApi.schema>;

class McpAppElement extends SandboxedFrameElement<typeof McpAppApi> {
  protected override readonly api = McpAppApi;
  protected readonly sandboxMode: SandboxMode = 'html';
  protected readonly sandboxProtocol: SandboxProtocol = 'mcp';

  /**
   * Optional callback that executes authorized `tools/call` requests directly against an MCP
   * server and returns the `CallToolResult` to the embedded application.
   */
  callTool?: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;

  protected resolveResource(): SandboxResource | null {
    const {htmlContent, csp, permissions} = this.controller.props;
    if (typeof htmlContent !== 'string') {
      return null;
    }
    const html = decodeHtmlContent(htmlContent);
    if (html === '') {
      return null;
    }
    const sandboxPermissions = toSandboxPermissions(permissions);
    return {
      html,
      sandbox: MCP_APP_INNER_SANDBOX,
      ...(csp !== undefined
        ? {
            csp: capCspByUrlPolicy(csp, (url, context) =>
              this.sanitizeUrl(url, context, {propertyName: 'csp'}),
            ),
          }
        : {}),
      ...(sandboxPermissions !== undefined ? {permissions: sandboxPermissions} : {}),
    };
  }

  /**
   * Checks a URL against the surface's URL security policy. An element without a component
   * context falls back to the default policy.
   */
  private sanitizeUrl(url: string, context: UrlContext, info?: UrlCheckInfo): string | undefined {
    return this.context
      ? this.context.sanitizeUrl(url, context, info)
      : DEFAULT_URL_POLICY.sanitizeUrl(url, context, info);
  }

  /**
   * Checks a `ui/open-link` URL against the surface's URL security policy and
   * dispatches a `URL_BLOCKED` error on `surface.onError` on every blocked
   * attempt (matching `openUrl`) rather than a deduplicated warning.
   */
  private sanitizeOpenLinkUrl(url: string, context: UrlContext): string | undefined {
    const surface = this.context?.dataContext?.surface;
    const componentId = this.context?.componentModel?.id;
    const info: UrlCheckInfo = {
      componentId,
      functionName: 'ui/open-link',
      surfaceId: surface?.id,
    };
    const allowed = applyUrlSecurityPolicy(
      surface?.urlSecurityPolicy ?? DEFAULT_URL_POLICY,
      url,
      context,
      info,
    );
    if (allowed === undefined && surface) {
      const redactedUrl = redactUrl(url);
      void surface.dispatchError({
        code: 'URL_BLOCKED',
        surfaceId: surface.id,
        componentId,
        functionName: 'ui/open-link',
        message: `The URL security policy blocked a ${context} URL (${redactedUrl}) in ui/open-link.`,
        redactedUrl,
        context,
      });
    }
    return allowed;
  }

  /** The component has no `height` property; the element keeps its default height until the app asks for one. */
  protected resolveHeight(): number | undefined {
    return undefined;
  }

  protected resolveTitle(): string {
    const {accessibility, title} = this.controller.props;
    const fallback =
      typeof title === 'string' && title.trim() !== '' ? title : DEFAULT_MCP_APP_TITLE;
    return frameTitleFromProps(accessibility, fallback);
  }

  private resolveCallTool():
    | ((name: string, args: Record<string, unknown>) => Promise<CallToolResult>)
    | undefined {
    if (this.callTool) {
      return this.callTool;
    }
    const callMcpTool =
      this.context?.componentModel?.catalog?.functions.get('callMcpTool') ??
      this.context?.dataContext?.surface?.defaultCatalog?.functions.get('callMcpTool');
    if (!getMcpCatalogConfig().getMcpClientForTool || !callMcpTool) {
      return undefined;
    }
    return async (name: string, args: Record<string, unknown>) => {
      // Executed directly rather than through the catalog invoker: the invoker validates the
      // arguments as A2UI payload values, which excludes the plain objects an app may send, and
      // the bridge has already checked them for prototype pollution, depth and size.
      const payload = await callMcpTool.execute({name, arguments: args}, this.context.dataContext);
      // `callMcpTool` returns its tool data payload; the app receives the raw result inside it.
      const res = (payload as Partial<McpToolDataPayload> | undefined)?.toolResult ?? payload;
      if (res && typeof res === 'object' && Array.isArray((res as CallToolResult).content)) {
        return res as CallToolResult;
      }
      return {content: [{type: 'text', text: JSON.stringify(res ?? null)}]};
    };
  }

  protected connectFrame(frame: HTMLIFrameElement, _sandboxOrigin: string): () => void {
    const bridge = new McpAppBridge({
      frame,
      host: new ComponentContextFrameHost(this.context),
      getProps: () => {
        const {allowedTools, allowedFunctions, data} = this.controller.props;
        return {
          // The binder types every string array as a possible child list; the catalog declares
          // tool names, so anything else is dropped.
          allowedTools: allowedTools?.filter((tool): tool is string => typeof tool === 'string'),
          allowedFunctions,
          dataPaths: data?.paths,
        };
      },
      callTool: this.resolveCallTool(),
      sanitizeUrl: (url, context) => this.sanitizeOpenLinkUrl(url, context),
      onSizeChange: (width, height) => {
        this.requestFrameSize(width, height);
      },
    });
    bridge.start();
    return () => {
      bridge.dispose();
    };
  }
}

/** Registration entry of `McpApp` for a `Catalog`. */
export const A2uiMcpApp: WebComponentImplementation<typeof McpAppApi.schema> = {
  ...McpAppApi,
  tagName: 'a2ui-mcp-app',
  element: McpAppElement,
};
