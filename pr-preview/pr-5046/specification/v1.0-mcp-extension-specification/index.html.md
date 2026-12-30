# v1.0 MCP Extension

> A2UI v1.0 extension specification for the Model Context Protocol (MCP).

Canonical URL: https://a2ui.org/specification/v1.0-mcp-extension-specification/

## Overview

This specification defines the **A2UI MCP Extension**, a transport binding for carrying [A2UI v1.0](https://a2ui.org/specification/v1.0-a2ui/) surface layouts, per-call data updates, capability advertisements, synchronized data models, and renderer events over the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2026-07-28).

Delivering A2UI over MCP separates reusable static component layouts from dynamic per-call data:

- **Layout templates (`a2ui://` resources):** MCP servers publish declarative component trees ([`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage) and [`updateComponents`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateComponentsMessage)) as MCP resources with media type `application/a2ui+json`. Component properties bind to JSON Pointer paths (such as `{"@path": "/title"}`) rather than hardcoded literals, allowing clients to fetch and cache each template once.
- **Tool-to-resource linkage (`_meta["org.a2ui/ui"]`):** Tools reference their layout template via `_meta["org.a2ui/ui"].resourceUri` (with legacy fallback to `_meta.ui.resourceUri`) on the tool descriptor (`tools/list`), on the tool result (`CallToolResult`), or on both.
- **Per-call data updates (`tools/call`):** Tool executions return [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) (or other A2UI v1.0) messages via an MCP `EmbeddedResource` (`mimeType: "application/a2ui+json"`), UI-only `CallToolResult._meta["org.a2ui/ui"].messages`, or root `CallToolResult.structuredContent` binding, paired with a plain `TextContent` fallback for hosts without an A2UI renderer.
- **Bidirectional interaction:** Surfaces invoke domain MCP tools on their owning server via [`callMcpTool`](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json/functions/callMcpTool) in the [A2UI MCP Catalog](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json), or forward generic A2UI [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action), [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error), and function RPC envelopes to reserved `visibility: ["app"]` server tools.

```mermaid
sequenceDiagram
  participant Client as MCP Client + A2UI Renderer
  participant Server as MCP Server

  Client->>Server: tools/call (get_recipe_a2ui)
  Server-->>Client: CallToolResult (EmbeddedResource[updateDataModel] + _meta["org.a2ui/ui"].resourceUri)
  opt Template not in local cache (or expired / invalidated)
    Client->>Server: resources/read (a2ui://recipe-card)
    Server-->>Client: ReadResourceResult (TextResourceContents[createSurface, updateComponents])
  end
  Note over Client: Apply template per surface deduplication rules<br/>and apply inline updateDataModel sequentially
```

### Normative Language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in [RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119) and [RFC 8174](https://datatracker.ietf.org/doc/html/rfc8174).

## Architecture and Scope

### Protocol Roles

An A2UI-over-MCP deployment involves three logical roles:

- **MCP Server (UI / Tool Producer, or Remote Agent):** Exposes `a2ui://` layout resources and MCP tools that emit A2UI v1.0 message lists (`application/a2ui+json`). Depending on deployment topology, the server may operate as a stateless domain tool and resource provider orchestrated by a host-resident LLM agent, or encapsulate its own stateful agent logic via reserved renderer-to-agent tools.
- **MCP Host / Client (Orchestrator / Conversational Agent):** Manages JSON-RPC connections to one or more MCP servers, enforces per-`(UI session, MCP server)` surface, resource, and tool isolation, orchestrates any host-resident language model context, injects per-request protocol and data-model `_meta` fields, and bridges payloads, user actions, and host environment context to and from the A2UI Renderer.
- **A2UI Renderer:** Validates inbound A2UI v1.0 envelopes against the catalogs supported by the renderer, maintains surface component trees and local data models, renders native UI components, and dispatches user actions, function calls, and validation or runtime errors.

### Relationship to Adjacent Specifications

A2UI over MCP complements—and can coexist on the same host with—other MCP and A2UI specifications:

| Specification                                                            | Identifier / Media Type                                              | Scope                                                                                                                                                     |
| :----------------------------------------------------------------------- | :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A2UI MCP Extension** _(this document)_                                 | `org.a2ui/ui` · `a2ui://` · `application/a2ui+json`                  | Carries declarative A2UI v1.0 JSON message lists over MCP resources and tool calls for native rendering by the host's A2UI renderer (no iframe required). |
| **[A2UI MCP Catalog](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json)**      | `https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`      | Defines renderer-side functions (`callMcpTool`, `transformData`, `updateDataModel`, `split`, `regexCapture`) and the `McpApp` component.                  |
| **[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)** | `io.modelcontextprotocol/ui` · `ui://` · `text/html;profile=mcp-app` | Delivers self-contained HTML documents rendered inside a double-iframe sandbox communicating over `postMessage` JSON-RPC.                                 |
| **[A2UI A2A Extension](https://a2ui.org/specification/v1.0-a2ui-extension-specification/)** | `https://a2ui.org/a2a-extension/a2ui/v1.0` · `application/a2ui+json` | Carries A2UI v1.0 message lists inside Agent-to-Agent (`DataPart`) envelopes and message metadata.                                                        |

An MCP host MAY support both `org.a2ui/ui` and `io.modelcontextprotocol/ui` simultaneously. Because A2UI uses `_meta["org.a2ui/ui"]` (`a2ui://`, `application/a2ui+json`) while MCP Apps uses `_meta.ui` (`ui://`, `text/html;profile=mcp-app`), a single tool MAY advertise both metadata keys so native A2UI hosts hydrate the declarative template while MCP-Apps-only hosts render the HTML view. When a tool advertises both keys, a dual-capable host MUST render at most one representation for that tool result (never both) and SHOULD prefer `_meta["org.a2ui/ui"]` unless configured otherwise. Returning `_meta["org.a2ui/ui"].resourceUri: []` on `CallToolResult` suppresses only the A2UI representation for that call; on a non-error result, a dual-capable host MAY fall back to rendering the tool's `_meta.ui` MCP App (`ui://`) representation.

## Identifiers, URI Scheme, and Media Type

The A2UI MCP Extension reserves the following protocol identifiers:

| Artifact                 | Value                                       | Purpose                                                                                                                                                                                       |
| :----------------------- | :------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Extension identifier** | `org.a2ui/ui`                               | Identifies this extension in MCP `extensions` capability maps, following [MCP `2026-07-28` `_meta` prefix rules](https://modelcontextprotocol.io/specification/2026-07-28/basic/index#_meta). |
| **Vendor `_meta` keys**  | `org.a2ui/ui`, `org.a2ui/rendererDataModel` | Carries A2UI tool-to-resource metadata, UI-only message lists, and synchronized renderer data models in MCP `_meta` objects.                                                                  |
| **Media type**           | `application/a2ui+json`                     | Identifies UTF-8 JSON-serialized A2UI message payloads in MCP resources, resource links, and embedded tool results.                                                                           |
| **URI scheme**           | `a2ui://`                                   | Identifies logical A2UI layout resources, resource templates, and inline data resources.                                                                                                      |

### URI Syntax and Resolution

- Every A2UI resource URI MUST conform to [RFC 3986](https://datatracker.ietf.org/doc/html/rfc3986) and use the `a2ui://` scheme (for example, `a2ui://recipe-card` or `a2ui://billing/invoice-summary`).
- Per MCP custom URI scheme rules, `a2ui://` URIs are server-scoped logical identifiers, not network-resolvable endpoints. Clients MUST resolve external `a2ui://` URIs exclusively via `resources/read` on the MCP server connection that declared them.

### Media Type Matching

Producers MUST emit the exact string `"application/a2ui+json"` (with no parameters) across `Resource`, `ResourceTemplate`, `ResourceContents`, `_meta`, `ResourceLink`, and `EmbeddedResource` objects. Receivers SHOULD compare the media type essence (`application/a2ui+json`) case-insensitively and ignore optional parameters (such as `; charset=utf-8`) across all of those fields; exact string comparison against `"application/a2ui+json"` is also conformant when interacting with compliant producers.

### Optional Activation

Explicit catalog negotiation (`rendererCapabilities`) is OPTIONAL for fixed-template domain tools: on MCP `2026-07-28`, A2UI-capable clients advertise at least `"extensions": {"org.a2ui/ui": {}}` in per-request `clientCapabilities` (omitting `rendererCapabilities` when catalog negotiation is unnecessary), while on legacy MCP `2025-11-25` stateless calls clients MAY detect `_meta["org.a2ui/ui"]` (or legacy `_meta.ui`) pointers and `application/a2ui+json` resources directly without capability headers (see [Server Capability Resolution Order and Fallback](#server-capability-resolution-order-and-fallback)). Clients invoking the four reserved Pattern 2 tools MUST satisfy the capability requirements in [Pattern 2: Reserved Renderer-to-Agent Tools](#pattern-2-reserved-renderer-to-agent-tools).

## A2UI Layout Resources (`a2ui://`)

MCP servers expose reusable A2UI surface layouts through the standard MCP [Resources](https://modelcontextprotocol.io/specification/2026-07-28/server/resources) feature. Servers that serve `a2ui://` resources via `resources/read` MUST declare `capabilities.resources` in their server capabilities.

### Resource Discovery (`resources/list` and `resources/templates/list`)

When advertising a static layout in `resources/list`, an A2UI resource entry MUST include:

- `uri` (`string`, REQUIRED): Unique `a2ui://` URI identifying the layout resource.
- `name` (`string`, REQUIRED): Programmatic or display name of the resource.
- `mimeType` (`string`, REQUIRED): MUST be `"application/a2ui+json"`.
- `title` (`string`, OPTIONAL): Human-readable display title.
- `description` (`string`, OPTIONAL): Summary of the surface layout and bound data paths.
- `annotations` (`Annotations`, OPTIONAL): Standard MCP resource annotations (`audience`, `priority`, `lastModified`).

Servers MAY also advertise parameterized layout families via `resources/templates/list` using [RFC 6570](https://datatracker.ietf.org/doc/html/rfc6570) URI templates (for example, `"uriTemplate": "a2ui://dashboards/{layoutId}"`, `"mimeType": "application/a2ui+json"`).

Servers SHOULD include standalone layout resources in `resources/list` to aid inspection and preloading. Because tool-bound layouts are discovered through tool metadata, servers MAY omit tool-private `a2ui://` resources from `resources/list` and `notifications/resources/list_changed`.

Example `resources/list` entry:

```json
{
  "uri": "a2ui://recipe-card",
  "name": "recipe_card",
  "title": "Recipe Card",
  "description": "Static A2UI v1.0 recipe card layout template bound to /title and /cookTime.",
  "mimeType": "application/a2ui+json"
}
```

### Reading Layout Templates (`resources/read`)

When a client calls `resources/read` for an `a2ui://` URI:

- If the URI exists, the server MUST return a `ReadResourceResult` (`resultType: "complete"`, or omitted on legacy `2025-11-25` servers) with a non-empty `contents` array. Each A2UI item MUST set `uri` to the resolved `a2ui://` URI, `mimeType` to `"application/a2ui+json"`, and `text` to a UTF-8 JSON-serialized array validating against the [Agent-to-Renderer Message List Schema](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer_list.json).
- **Allowed envelope types in templates:** Layout resources MUST contain only declarative surface-state messages (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) and MUST NOT contain `callRendererFunction` or `agentFunctionResponse` RPC envelopes, which would replay stale `functionCallId` values whenever a cached template is re-applied. Clients MUST ignore any `callRendererFunction` or `agentFunctionResponse` envelopes encountered inside a layout resource; RPC envelopes travel only in `tools/call` results.
- **No MRTR on templates:** Servers SHOULD NOT respond to `resources/read` for an `a2ui://` template with `resultType: "input_required"` (multi-round-trip elicitation), because templates are intended to be cacheable and MCP `2026-07-28` forbids caching results obtained via an MRTR retry.
- **Content encoding:** Servers MUST provide A2UI JSON via `text` (`TextResourceContents`). Clients MAY decode base64 `blob` (`BlobResourceContents`) as UTF-8 if encountered.
- **Missing resources:** If the requested `a2ui://` URI does not exist, the server MUST NOT return an empty `contents: []` array; it MUST return JSON-RPC error `-32602` (`Invalid params`, or `-32002` on legacy servers, which clients SHOULD also accept).
- **Caching metadata (`ttlMs` and `cacheScope`):** In MCP `2026-07-28` and later, `ReadResourceResult` extends `CacheableResult`, so servers MUST include `ttlMs` (for example, `300000` for cacheable templates, or `0` to mark the entry immediately stale) and `cacheScope` (`"public"` or `"private"`). See [Template Caching and Live-Surface Deduplication](#template-caching-and-live-surface-deduplication) for client cache-lifetime rules.

Layout templates SHOULD consist of `createSurface` and `updateComponents` messages that bind dynamic properties to JSON Pointers (`{"@path": "..."}`) rather than literal values so clients can reuse the cached layout across tool calls.

Example decoded A2UI v1.0 layout template array (carried as serialized JSON inside `contents[0].text`):

```json
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "recipe-card",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
    }
  },
  {
    "version": "1.0",
    "updateComponents": {
      "surfaceId": "recipe-card",
      "components": [
        {
          "id": "root",
          "component": "Card",
          "child": "main_column"
        },
        {
          "id": "main_column",
          "component": "Column",
          "children": ["recipe_title", "cook_time"]
        },
        {
          "id": "recipe_title",
          "component": "Text",
          "text": {"@path": "/title"}
        },
        {
          "id": "cook_time",
          "component": "Text",
          "text": {"@path": "/cookTime"},
          "variant": "caption"
        }
      ]
    }
  }
]
```

Example MCP `2026-07-28` `resources/read` JSON-RPC response carrying that template:

```json
{
  "jsonrpc": "2.0",
  "id": "read-1",
  "result": {
    "resultType": "complete",
    "contents": [
      {
        "uri": "a2ui://recipe-card",
        "mimeType": "application/a2ui+json",
        "text": "[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"recipe-card\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\"}},{\"version\":\"1.0\",\"updateComponents\":{\"surfaceId\":\"recipe-card\",\"components\":[{\"id\":\"root\",\"component\":\"Card\",\"child\":\"main_column\"},{\"id\":\"main_column\",\"component\":\"Column\",\"children\":[\"recipe_title\",\"cook_time\"]},{\"id\":\"recipe_title\",\"component\":\"Text\",\"text\":{\"@path\":\"/title\"}},{\"id\":\"cook_time\",\"component\":\"Text\",\"text\":{\"@path\":\"/cookTime\"},\"variant\":\"caption\"}]}}]"
      }
    ],
    "ttlMs": 300000,
    "cacheScope": "public"
  }
}
```

### Live Updates via Resource Subscriptions

Servers that declare `capabilities.resources.subscribe: true` MAY push asynchronous UI or data updates over MCP resource subscriptions:

1. The client subscribes to one or more `a2ui://` URIs via `subscriptions/listen` with `params.notifications.resourceSubscriptions` in MCP `2026-07-28` (or `resources/subscribe` in MCP `2025-11-25`).
2. When the server emits `notifications/resources/updated` for a watched `a2ui://` URI (or for a sub-resource URI beneath a subscribed parent URI, per MCP `2026-07-28`), the client MUST immediately invalidate (mark stale) any cached entry for that URI (and its subscribed parent URI, if applicable). The client SHOULD issue an immediate `resources/read` request only when at least one currently active surface in an active UI session was hydrated from an affected template URI (otherwise deferring `resources/read` until the next tool hydration); when the notification names a sub-resource URI beneath a subscribed parent URI, the client re-reads the template URI bound to the active surface rather than the sub-resource URI if that sub-resource URI was not itself bound as a template.
3. The refreshed template messages MUST be applied ONLY to surfaces that are currently active in the renderer within the UI sessions bound to that server, following the shared [Template Caching and Live-Surface Deduplication](#template-caching-and-live-surface-deduplication) rules; background `notifications/resources/updated` events MUST NOT recreate surfaces that were previously deleted via `deleteSurface` or closed by the user.

## Tool-to-Resource Linkage (`_meta["org.a2ui/ui"]`)

Tools associate themselves with A2UI layout templates through `_meta["org.a2ui/ui"]` on the tool descriptor (`tools/list`), on the `CallToolResult` (`tools/call`), or on both.

```typescript
/** Tool descriptor metadata under `Tool._meta["org.a2ui/ui"]` (`tools/list`). */
interface A2uiToolMeta {
  /**
   * Single `a2ui://` URI or ordered list of `a2ui://` URIs of default
   * layout template resources used to render results of this tool.
   */
  resourceUri?: string | string[];

  /**
   * Optional media type hint for the referenced A2UI resource(s).
   * When present, producers MUST emit `"application/a2ui+json"`.
   */
  mimeType?: 'application/a2ui+json';

  /**
   * Controls which callers may discover and invoke the tool (`tools/list` only).
   * Defaults to ["model", "app"] when omitted.
   * - "model": Visible to and callable by the language model / agent.
   * - "app": Callable by A2UI surfaces owned by this server in the UI session.
   */
  visibility?: Array<'model' | 'app'>;

  /**
   * Optional target `surfaceId` for binding object-valued
   * `CallToolResult.structuredContent` as root (`/`) surface data when no
   * explicit `updateDataModel` targets that surface.
   */
  structuredContentSurfaceId?: string;
}

/** Tool result metadata under `CallToolResult._meta["org.a2ui/ui"]` (`tools/call`). */
interface A2uiResultMeta {
  /**
   * Single `a2ui://` URI or ordered list of `a2ui://` URIs overriding any
   * `Tool._meta` template for this call, or `[]` to suppress A2UI template
   * hydration on this call.
   */
  resourceUri?: string | string[];

  /**
   * Optional media type hint for `resourceUri`.
   * When present, producers MUST emit `"application/a2ui+json"`.
   */
  mimeType?: 'application/a2ui+json';

  /**
   * Optional UI-only A2UI v1.0 message array (`agent_to_renderer_list.json`),
   * excluded from model-facing `CallToolResult.content`.
   */
  messages?: A2uiMessage[];

  /**
   * Optional target `surfaceId` overriding `Tool._meta` for root (`/`)
   * `CallToolResult.structuredContent` data binding on this call.
   */
  structuredContentSurfaceId?: string;
}
```

### Namespace Separation and Legacy `_meta.ui` Compatibility

- **Canonical key (`_meta["org.a2ui/ui"]`):** MCP `2026-07-28` requires third-party extensions to namespace `_meta` keys with their reverse-DNS prefix, and MCP Apps (`SEP-1865`) reserves `_meta.ui.resourceUri` exclusively for single `ui://` URI strings (upstream MCP Apps host helpers throw an error when `_meta.ui.resourceUri` holds an `a2ui://` URI or an array). Compliant v1.0 servers SHOULD therefore write A2UI linkage metadata under `_meta["org.a2ui/ui"]`.
- **Legacy alias (`_meta.ui`) and transition guidance:** Existing servers write—and current `@a2ui/catalog-mcp` releases read—`a2ui://` URIs under `_meta.ui.resourceUri`. During A2UI layout-template hydration (step 1 of [Hydration Sequence](#hydration-sequence)), A2UI clients SHOULD fall back to reading `a2ui://` entries from `_meta.ui.resourceUri` only when `_meta["org.a2ui/ui"].resourceUri` is absent (not an explicit `[]`, and not rejected by `mimeType` validation), ignoring `ui://` URIs reserved for MCP Apps. (This step-1 filter applies only to A2UI layout hydration; when no A2UI representation is active for a call, `callMcpTool` still resolves `ui://` MCP App resources for surfaces that embed the `McpApp` component.) Servers that target general MCP Apps hosts MUST NOT place `a2ui://` URIs or arrays in `_meta.ui.resourceUri`. Until `@a2ui/catalog-mcp` and downstream clients adopt `_meta["org.a2ui/ui"]`, servers targeting A2UI-only hosts MAY emit `_meta.ui.resourceUri` (or both keys) for compatibility.

### Linkage and Precedence Rules

- **Static declaration (`tools/list`):** Setting `resourceUri` on a tool descriptor lets hosts audit and optionally prefetch layout templates before the tool runs. Tools that dynamically negotiate catalogs SHOULD declare template links on `CallToolResult` rather than on `tools/list` so the tool descriptor remains stable and cacheable.
- **Dynamic selection (`CallToolResult`):** Setting `resourceUri` on a `CallToolResult` lets a tool choose or switch layout templates at runtime based on its arguments or result data, or suppress a descriptor-level template by returning `"resourceUri": []` (for example, when falling back to plain text or an MCP App fallback).
- **Descriptor vs. result fields:** `visibility` applies ONLY on `Tool._meta` (`tools/list`) and MUST be ignored if present on `CallToolResult._meta`. `messages` and `resourceUri: []` suppression apply on `CallToolResult._meta` (`resourceUri: []` on `Tool._meta` declares no default template).
- **Scheme and value filtering:** When extracting A2UI layout URIs from `_meta["org.a2ui/ui"].resourceUri` (or legacy `_meta.ui.resourceUri` fallback), clients MUST ignore empty strings, non-`a2ui://` URIs (never calling `resources/read` on non-`a2ui://` URIs during A2UI template hydration), and duplicate URIs while preserving first-seen order.
- **Media-type validation (`mimeType`):** If `_meta["org.a2ui/ui"].mimeType` is present on a metadata object (`Tool._meta` or `CallToolResult._meta`) and its essence does not match `application/a2ui+json`, the client MUST reject `resourceUri` on that metadata object (without discarding `visibility` on `Tool._meta` and without falling back to `_meta.ui.resourceUri` on that object).
- **Override and cross-level precedence:** Within either `CallToolResult._meta` or `Tool._meta`, clients inspect `_meta["org.a2ui/ui"].resourceUri` first and fall back to `a2ui://` entries in `_meta.ui.resourceUri` only when `_meta["org.a2ui/ui"].resourceUri` is absent (and not rejected by `mimeType`). Across levels:
  - If `CallToolResult._meta["org.a2ui/ui"]` supplies `resourceUri` (including `[]`, or a value rejected by `mimeType` validation or scheme/empty-string filtering so zero valid `a2ui://` URIs remain), it MUST replace—and when empty after validation and filtering, suppress—any default `resourceUri` declared on `Tool._meta` for that call rather than falling back to `Tool._meta` or appending.
  - Likewise, if `CallToolResult._meta["org.a2ui/ui"].resourceUri` is absent (and not rejected by `mimeType`) and `CallToolResult._meta.ui.resourceUri` supplies one or more `a2ui://` URIs, those URIs replace `Tool._meta` for that call.
  - Only when `CallToolResult._meta` neither sets `_meta["org.a2ui/ui"].resourceUri` nor supplies any `a2ui://` URI in legacy `_meta.ui.resourceUri` (for example, `CallToolResult._meta` is omitted or carries only an MCP App `ui://` URI in `_meta.ui.resourceUri`) does the client fall back to the tool's `tools/list` `_meta` descriptor.
- **Same-server availability:** Every URI in `resourceUri` MUST be readable via `resources/read` on the same MCP server connection.

### Tool Visibility (`visibility`)

Aligned with MCP Apps tool visibility semantics, `visibility` (read from `_meta["org.a2ui/ui"].visibility`, falling back to `_meta.ui.visibility`) scopes who may discover and invoke a tool:

- If `visibility` is omitted in both locations, it defaults to `["model", "app"]`.
- **Model filtering (`tools/list`):** Hosts MUST omit tools whose `visibility` excludes `"model"` (for example, `visibility: ["app"]`) from the tool list exposed to language models. UI-only helper tools (such as pagination or filter callbacks) SHOULD set `visibility: ["app"]`. Reserved A2UI transport tools (`a2ui_action`, `a2ui_error`, `a2ui_call_function`, `a2ui_function_response`) MUST set `_meta["org.a2ui/ui"].visibility: ["app"]` and SHOULD also set `_meta.ui.visibility: ["app"]` (a valid `McpUiToolMeta` without `resourceUri`) so MCP-Apps-only hosts hide them as well; A2UI-aware hosts MUST NOT expose those four reserved names to language models regardless of declared metadata.
- **Surface invocation (`tools/call`):** Hosts MUST reject surface-originated `tools/call` invocations targeting tools whose `visibility` excludes `"app"` (for example, `visibility: ["model"]`). Surface-initiated tool calls MUST be routed only to the MCP server connection that owns the originating surface unless the host explicitly allowlists cross-server routing; a host's cross-server allowlist MUST NEVER apply to tools whose `visibility` is `["app"]` only or to any of the four reserved A2UI tool names (see [Surface Ownership and Isolation](#surface-ownership-and-isolation)).

Example `tools/list` descriptor:

```json
{
  "name": "get_recipe_a2ui",
  "title": "Get Recipe A2UI",
  "description": "Returns recipe data and links to the recipe-card layout template.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "cookingStyle": {"type": "array", "items": {"type": "string"}},
      "protein": {"type": "array", "items": {"type": "string"}}
    }
  },
  "_meta": {
    "org.a2ui/ui": {
      "resourceUri": "a2ui://recipe-card",
      "mimeType": "application/a2ui+json",
      "visibility": ["model", "app"]
    }
  }
}
```

## Tool Result Encoding (`tools/call`)

When an MCP tool completes (`resultType: "complete"`, or omitted on legacy `2025-11-25` servers), it supplies per-call A2UI envelopes or data via inline `EmbeddedResource` items in `CallToolResult.content`, UI-only `CallToolResult._meta["org.a2ui/ui"].messages`, or root `CallToolResult.structuredContent` binding.

### Inline `EmbeddedResource` Payloads

Servers encode per-call A2UI messages as an MCP `EmbeddedResource` item (`type: "resource"`) in `CallToolResult.content`:

- `type` (`string`, REQUIRED): MUST be `"resource"`.
- `resource.uri` (`string`, REQUIRED): An `a2ui://` URI identifying the inline payload (for example, `"a2ui://recipe-card/data"`).
- `resource.mimeType` (`string`, REQUIRED): MUST be `"application/a2ui+json"`.
- `resource.text` (`string`, REQUIRED): A UTF-8 JSON-serialized array of A2UI v1.0 messages validating against the [Agent-to-Renderer Message List Schema](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer_list.json).
- `annotations` (`Annotations`, OPTIONAL): Standard MCP content annotations (see [LLM Context Visibility](#llm-context-visibility-annotationsaudience)).

When paired with a layout template via `resourceUri`, the inline array typically carries [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) messages targeting the template's `surfaceId`, and MAY also carry [`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage), [`updateComponents`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateComponentsMessage), [`deleteSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/DeleteSurfaceMessage), [`callRendererFunction`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CallRendererFunctionMessage), or [`agentFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/AgentFunctionResponseMessage). A tool MAY also omit `resourceUri` and return a self-contained message list beginning with `createSurface` directly inside the inline `EmbeddedResource`.

Example decoded `updateDataModel` array (serialized inside `resource.text`):

```json
[
  {
    "version": "1.0",
    "updateDataModel": {
      "surfaceId": "recipe-card",
      "path": "/",
      "value": {
        "title": "Herb-Crusted Baked Salmon",
        "cookTime": "18 mins"
      }
    }
  }
]
```

### UI-Only Metadata Envelopes (`_meta["org.a2ui/ui"].messages`)

Because many MCP hosts concatenate `CallToolResult.content` (including `EmbeddedResource.resource.text`) directly into the language model prompt without filtering on advisory `annotations.audience`, servers MAY carry per-call A2UI v1.0 messages as a parsed JSON array in `CallToolResult._meta["org.a2ui/ui"].messages` validating against the [Agent-to-Renderer Message List Schema](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer_list.json). Carrying envelopes in `CallToolResult._meta` keeps raw UI JSON out of model-facing `content`, avoids double JSON-serializing message arrays, and forwards intact in `ui/notifications/tool-result` (`params._meta`) to `a2ui-in-mcp-apps` HTML polyfills. Servers SHOULD emit a given per-call envelope in either `_meta["org.a2ui/ui"].messages` or an `EmbeddedResource` (not both, unless targeting legacy `@a2ui/catalog-mcp` callers that inspect only `CallToolResult.content`); when both are present, clients process `_meta["org.a2ui/ui"].messages` before `EmbeddedResource` items in array order.

### `ResourceLink` Items (Optional)

Tools MAY include MCP `ResourceLink` items (`type: "resource_link"`, `name: "<string>"`, `uri: "a2ui://..."`, `mimeType: "application/a2ui+json"`) in `CallToolResult.content` to reference additional `a2ui://` resources on the same server. Clients MAY resolve A2UI `ResourceLink` items via `resources/read` using the per-server template cache, or MAY ignore A2UI `ResourceLink` items (as `@a2ui/catalog-mcp` does today). Servers SHOULD therefore use `_meta["org.a2ui/ui"].resourceUri` for layout templates and `_meta["org.a2ui/ui"].messages`, `structuredContent`, or inline `EmbeddedResource` items for per-call updates rather than relying on `ResourceLink` support.

### Graceful Degradation and `structuredContent`

- **Text fallback:** Servers SHOULD include at least one `TextContent` item (`type: "text"`) in `CallToolResult.content` summarizing the outcome. MCP hosts without an A2UI renderer ignore `application/a2ui+json` resources and `_meta["org.a2ui/ui"]` fields and display or forward the text summary.
- **Structured data and root data-model binding:** Tools MAY populate object-valued `CallToolResult.structuredContent` (conforming to `outputSchema`, when declared) both so callers such as [`callMcpTool`](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json/functions/callMcpTool) can bind structured tool outputs to a `targetDataPath` on a calling surface, and to hydrate a template-linked A2UI surface directly without duplicating JSON inside `EmbeddedResource`. When `CallToolResult.structuredContent` is a JSON object and a target `surfaceId` is identified—either explicitly via `structuredContentSurfaceId` on `CallToolResult._meta["org.a2ui/ui"]` (falling back to `Tool._meta["org.a2ui/ui"].structuredContentSurfaceId`) or implicitly when the call's resolved layout template(s) declare or target a single unique `surfaceId`—and the call carries no explicit `updateDataModel` (or `createSurface.dataModel` on initial creation) in `_meta["org.a2ui/ui"].messages` or `EmbeddedResource` for that `surfaceId`, the client MUST apply `CallToolResult.structuredContent` as a root (`path: "/"`) `updateDataModel` on that surface.

### Errors and Multi-Round-Trip Requests (`input_required`)

- **Tool and protocol errors:** If a tool returns `isError: true` on `CallToolResult`—or fails with a JSON-RPC protocol error—the client MUST treat the invocation as failed, MUST NOT hydrate `resourceUri` templates or apply `application/a2ui+json` resources from that response, and MUST leave any `targetDataPath` on the calling surface unmodified.
- **Multi-round-trip elicitation (`resultType: "input_required"`):** In MCP `2026-07-28`, `tools/call` MAY return an `InputRequiredResult` (`resultType: "input_required"`). UI hydration runs ONLY on completed tool results (`resultType: "complete"` or legacy omitted `resultType`). On a surface-initiated tool call (`callMcpTool`, `a2ui_action`, etc.) that returns `input_required`, an elicitation-capable host MAY fulfill the requested input and retry the call (`inputResponses` and `requestState` with a fresh JSON-RPC `id`) before returning the completed result; a client or catalog helper that does not handle `input_required` MUST fail the call cleanly without mutating `targetDataPath` or hydrating UI.

### LLM Context Visibility (`annotations.audience`)

When an LLM host orchestrates MCP tool calls, servers MAY attach `annotations.audience` to an A2UI `EmbeddedResource` as an advisory hint controlling whether raw A2UI JSON enters the language model's context window:

| `annotations.audience`                 | Host and Renderer Guidance                                                                                                                                                                                                                                                                                                                                                    |
| :------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(omitted)_ or `["user", "assistant"]` | Processed by the A2UI renderer for the user and eligible for inclusion in LLM context.                                                                                                                                                                                                                                                                                        |
| `["user"]`                             | **RECOMMENDED** for presentation-only payloads when a `TextContent` or `structuredContent` summary is already provided. Rendered for the user; LLM-orchestrating hosts SHOULD exclude the raw JSON from the model context window. _(Per MCP `2026-07-28`, annotations are advisory hints and MUST NOT be relied upon as a security boundary to hide secrets from the model.)_ |
| `["assistant"]`                        | Intended for LLM context only. Host-level A2UI bridges SHOULD NOT forward `EmbeddedResource` blocks whose `annotations.audience` excludes `"user"` to the renderer (note that standalone catalog helpers operating below the host layer, such as `@a2ui/catalog-mcp`, may process all `application/a2ui+json` blocks unless filtered by the host).                            |

Example MCP `2026-07-28` `tools/call` response:

```json
{
  "jsonrpc": "2.0",
  "id": "call-1",
  "result": {
    "resultType": "complete",
    "content": [
      {
        "type": "text",
        "text": "Generated recipe: Herb-Crusted Baked Salmon (18 mins)"
      },
      {
        "type": "resource",
        "resource": {
          "uri": "a2ui://recipe-card/data",
          "mimeType": "application/a2ui+json",
          "text": "[{\"version\":\"1.0\",\"updateDataModel\":{\"surfaceId\":\"recipe-card\",\"path\":\"/\",\"value\":{\"title\":\"Herb-Crusted Baked Salmon\",\"cookTime\":\"18 mins\"}}}]"
        },
        "annotations": {
          "audience": ["user"]
        }
      }
    ],
    "_meta": {
      "org.a2ui/ui": {
        "resourceUri": "a2ui://recipe-card",
        "mimeType": "application/a2ui+json"
      }
    }
  }
}
```

## Client Hydration, Caching, and Processing Rules

### Surface Ownership and Isolation

Because MCP `2026-07-28` is stateless and multi-conversation hosts multiplex unrelated chats, tabs, or background tasks over a single MCP server connection, every active surface in the renderer is scoped to a single **`(host UI session, owning MCP server)`** pair—where a **UI session** is an isolated conversation, thread, tab, or view container maintained by the host (single-session clients have one implicit UI session) and the **owning MCP server** is the server whose resource or tool result created that `surfaceId` via `createSurface` in that UI session.

- **Cross-session and cross-server surface and RPC protection:**
  - Hosts managing multiple UI sessions or multiple MCP servers MUST isolate active surfaces, live-surface deduplication state, and function-call tracking per `(UI session, MCP server)`—either by running separate renderer instances per UI session plus per-server `surfaceId` namespacing, or by namespacing `surfaceId` per `(UI session, MCP server)` and rejecting (logging or reporting without applying) any inbound envelope (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction`) from another server targeting a `surfaceId` owned by a different server in that UI session. Unrelated UI sessions sharing an MCP server connection MUST NOT share active surfaces or collide on `surfaceId`.
  - When a host namespaces `surfaceId` values, it MUST translate namespaced IDs back to the server's original `surfaceId` in all outbound payloads sent to that server (including `a2ui_*` tool arguments and `rendererDataModel.surfaces` keys).
  - Clients MUST accept an `agentFunctionResponse` only from the `(UI session, MCP server)` scope to which the matching `a2ui_call_function` request was sent, and MUST scope inbound `callRendererFunction.functionCallId` tracking (or namespace `functionCallId` with bidirectional translation) per `(UI session, MCP server)` so identical IDs from different servers or conversations cannot collide or misroute `a2ui_function_response`. Inbound `callRendererFunction` envelopes that omit optional `surfaceId` still bind their `a2ui_function_response` and `a2ui_error` routing to the issuing `(UI session, MCP server)`.
- **Same-server tool routing:** Surface-initiated `tools/call` requests (`callMcpTool` and Pattern 2 reserved tools) MUST be routed only to the owning MCP server of the originating surface within that UI session unless the host explicitly allowlists specific cross-server tools; any cross-server allowlist MUST NEVER apply to `visibility: ["app"]`-only tools or the four reserved A2UI tool names.
  - _Implementation note:_ Current `@a2ui/catalog-mcp` releases route via `getMcpClientForTool(toolName)` by tool name alone and pass decoded messages directly to `MessageProcessor` without UI-session or server identity; multi-session or multi-server hosts enforcing these rules MUST track the originating UI session, `surfaceId`, and source server identity at the host bridge layer.

### Hydration Sequence

Upon receiving a completed, non-error `CallToolResult` (`resultType` equal to `"complete"` or omitted, and `isError` absent or `false`), an A2UI-capable MCP client MUST execute the following steps in order within the active `(UI session, MCP server)` scope:

1. **Resolve template URIs:** Compute the ordered, deduplicated list of `a2ui://` template URIs from `CallToolResult._meta` and `Tool._meta` according to [Linkage and Precedence Rules](#linkage-and-precedence-rules) (enforcing `mimeType` validation, ignoring empty strings and non-`a2ui://` URIs, suppressing `Tool._meta` fallback whenever `CallToolResult._meta["org.a2ui/ui"]` sets `resourceUri: []` or has its `resourceUri` rejected, and falling back to `Tool._meta` only when `CallToolResult._meta` supplies neither `_meta["org.a2ui/ui"].resourceUri` nor `a2ui://` entries in `_meta.ui.resourceUri`). Clients that opt into `ResourceLink` hydration MAY append any `a2ui://` `resource_link` URIs in `CallToolResult.content` whose `mimeType` matches `application/a2ui+json`.
2. **Fetch and cache templates per server:** For each template URI, resolve the decoded declarative message list from the server's template cache (`cacheScope: "public"` entries MAY be shared across UI sessions on the same server connection, while `cacheScope: "private"` entries MUST be isolated to the authenticated user/session context), calling `resources/read` on a cache miss, stale `ttlMs: 0`, or expired `ttlMs` and stripping any disallowed RPC envelopes (`callRendererFunction`, `agentFunctionResponse`). If `resources/read` fails with an error, times out, or returns `input_required` without host completion (and no transient-failure stale fallback is permitted), the client MUST fail hydration for that call without applying step 4's per-call messages or mutating `targetDataPath`.
3. **Apply templates with live-surface deduplication:** Apply each resolved template's messages within the `(UI session, MCP server)` scope according to [Template Caching and Live-Surface Deduplication](#template-caching-and-live-surface-deduplication).
4. **Apply per-call tool-result messages:** Within the `(UI session, MCP server)` ownership scope, process in order: (a) any A2UI messages in `CallToolResult._meta["org.a2ui/ui"].messages`, (b) every `EmbeddedResource` in `CallToolResult.content` whose `resource.mimeType` matches `application/a2ui+json` (skipping blocks excluded by `annotations.audience` when host audience filtering is active), and (c) any synthesized root (`path: "/"`) `updateDataModel` from object-valued `CallToolResult.structuredContent` when applicable per [Graceful Degradation and `structuredContent`](#graceful-degradation-and-structuredcontent).

### Template Caching and Live-Surface Deduplication

- **Cache lifetime:**
  - When `ReadResourceResult` includes `ttlMs > 0` (MCP `2026-07-28`+), clients SHOULD cache the decoded template for up to `ttlMs` milliseconds (honoring `cacheScope` and invalidating early on `notifications/resources/updated`). When `ttlMs === 0`, clients SHOULD treat the entry as immediately stale and re-read via `resources/read`, and MAY continue using the last cached copy ONLY when the re-fetch fails due to a transient transport or network error (clients MUST NOT serve a stale cached copy after missing-resource errors such as `-32602` or `-32002`, or after authentication or authorization failures).
  - When `ttlMs` is absent (legacy `2025-11-25` servers), clients MAY cache static `a2ui://` templates for the lifetime of the MCP client connection (with optional capacity bounds, such as LRU or the FIFO cache in `@a2ui/catalog-mcp`) until invalidated by `notifications/resources/updated`.
- **Unified per-surface deduplication rule (scoped per `(UI session, MCP server)` across `tools/call`, template switches, TTL re-reads, and `notifications/resources/updated`):**
  - **New or previously deleted surface (`tools/call` only):** On a `tools/call` hydration, if `surfaceId` is not currently active in the UI session's renderer (including after `deleteSurface`), apply all messages targeting `surfaceId` in order, recording `(UI session, MCP server)` as the surface owner. (On `notifications/resources/updated`, skip non-active surfaces so deleted surfaces are not recreated.)
  - **Unchanged template on an active surface:** Compare the decoded per-`surfaceId` template message slice using **structural JSON equality** (ignoring JSON whitespace and object key ordering, and isolating each `surfaceId` in multi-surface templates). If `surfaceId` is already active under the same `(UI session, MCP server)` owner and its decoded message slice is structurally equal to the template slice last applied to `surfaceId`, the client MUST skip re-applying that surface's template messages so live UI and data-model state are preserved without raising a duplicate-surface error.
  - **Modified or switched template on an active surface:** Whenever the decoded template slice for an active `surfaceId` under the same `(UI session, MCP server)` owner is not structurally equal to what was last applied to it—whether from a different template URI on `CallToolResult`, a TTL re-read, or `notifications/resources/updated`:
    - If `createSurface` is preceded by `deleteSurface` in the refreshed slice—or if `createSurface.catalogId` or the effective `sendDataModel` setting (default `false`) differs from the active surface (since core A2UI fixes `catalogId` for a surface's lifetime)—apply all envelopes in order, implicitly deleting the existing surface before `createSurface` when `deleteSurface` was not explicit.
    - Otherwise (`createSurface` is not preceded by `deleteSurface` and carries the same `catalogId` and effective `sendDataModel` setting, default `false`), skip recreating the surface, apply any inline `createSurface.dataModel` (as root `updateDataModel`) before `createSurface.components` (as `updateComponents`), replace stored surface metadata with `createSurface.metadata` (**clearing any previously stored surface metadata when `createSurface.metadata` is omitted**), and apply all subsequent `updateComponents`, `updateDataModel`, or `deleteSurface` envelopes for that surface in order.

### Envelope Normalization and Sequential Processing

- **Array format and interoperability:** Compliant v1.0 servers MUST serialize a JSON array of messages, each carrying `"version": "1.0"`, conforming to [`agent_to_renderer_list.json`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer_list.json). For backward compatibility with pre-v1.0 MCP servers, clients MAY accept a single bare A2UI message object (treating it as a single-element array) and MAY populate a missing `"version"` field with a configured default version.
- **Non-transactional sequential execution:** A message list is NOT a transactional unit; atomicity applies per individual message. Receivers MUST process envelopes sequentially in array order so synchronous surface mutations (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) take effect before subsequent envelopes in the list.
- **Per-message error isolation:** If an individual message in a syntactically valid JSON list fails schema or topology validation, the renderer SHOULD report or log the failure (forwarding it to `a2ui_error` when configured, subject to the loop bounds in [`a2ui_error`](#a2ui_error)) and MUST continue processing the remaining messages in the list.
- **Malformed JSON rejection:** If a resource or `EmbeddedResource` declares `application/a2ui+json` but its payload is not valid JSON, the client MUST fail that resource read or tool hydration without applying partial text from the malformed block.
- **Batched repainting:** Renderers SHOULD defer repainting the UI until all messages in a batch (template plus inline `EmbeddedResource` items for the turn) have been processed to avoid visual flicker.

## Capability Negotiation

When an MCP server supports multiple A2UI catalogs, protocol versions, or inline catalog definitions, clients and servers exchange capabilities validated against the core A2UI v1.0 schemas:

- **Renderer capabilities:** MUST validate against [`renderer_capabilities.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_capabilities.json).
- **Agent (server) capabilities:** MUST validate against [`agent_capabilities.json`](https://a2ui.org/specification/v1.0/schemas/#agent_capabilities.json).

### Extension Settings Schema (`extensions["org.a2ui/ui"]`)

In MCP `extensions` capability maps, the `org.a2ui/ui` settings object has the following directional shapes:

```typescript
/** Client capability settings under `extensions["org.a2ui/ui"]`. */
interface A2uiClientExtensionSettings {
  /** Version-keyed renderer capabilities (`renderer_capabilities.json`). */
  rendererCapabilities?: RendererCapabilities;
}

/** Server capability settings under `extensions["org.a2ui/ui"]`. */
interface A2uiServerExtensionSettings {
  /** Version-keyed agent capabilities (`agent_capabilities.json`). */
  agentCapabilities?: AgentCapabilities;
}
```

Per MCP `2026-07-28` extension rules, an empty settings object (`"org.a2ui/ui": {}`) indicates general support for the extension with no catalog list advertised; servers MUST treat a client `"org.a2ui/ui": {}` entry as A2UI opt-in with no explicit `rendererCapabilities` map in [Server Capability Resolution Order and Fallback](#server-capability-resolution-order-and-fallback).

### Modern MCP (`2026-07-28` and Later)

MCP `2026-07-28` is stateless at the protocol layer: every request carries required `io.modelcontextprotocol/*` metadata in `params._meta`, and servers advertise capabilities via `server/discover`.

- **Client-to-server (`params._meta`):** Native A2UI-capable `2026-07-28` hosts SHOULD include `extensions["org.a2ui/ui"]` in `params._meta["io.modelcontextprotocol/clientCapabilities"]` on every request, and MUST include at least `"org.a2ui/ui": {}` when invoking the four reserved Pattern 2 tools (MCP-Apps-only hosts proxying `a2ui-in-mcp-apps` instead send `extensions["io.modelcontextprotocol/ui"]`; see [Pattern 2: Reserved Renderer-to-Agent Tools](#pattern-2-reserved-renderer-to-agent-tools)):

```json
{
  "jsonrpc": "2.0",
  "id": "call-123",
  "method": "tools/call",
  "params": {
    "name": "generate_report",
    "arguments": {"date": "2026-07-28"},
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": {
        "name": "a2ui-enabled-host",
        "version": "1.0.0"
      },
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": {
          "org.a2ui/ui": {
            "rendererCapabilities": {
              "1.0": {
                "supportedCatalogIds": [
                  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                  "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json"
                ]
              }
            }
          }
        }
      }
    }
  }
}
```

- **Server-to-client (`server/discover`):** Servers MAY advertise their A2UI capabilities in `DiscoverResult.capabilities.extensions["org.a2ui/ui"].agentCapabilities` (note that `DiscoverResult` extends `CacheableResult` in MCP `2026-07-28` and therefore requires `ttlMs` and `cacheScope`):

```json
{
  "jsonrpc": "2.0",
  "id": "discover-1",
  "result": {
    "resultType": "complete",
    "supportedVersions": ["2026-07-28"],
    "capabilities": {
      "tools": {},
      "resources": {},
      "extensions": {
        "org.a2ui/ui": {
          "agentCapabilities": {
            "1.0": {
              "supportedCatalogIds": [
                "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
              ],
              "acceptsInlineCatalogs": false
            }
          }
        }
      }
    },
    "_meta": {
      "io.modelcontextprotocol/serverInfo": {
        "name": "recipe-server",
        "version": "1.0.0"
      }
    },
    "ttlMs": 3600000,
    "cacheScope": "public"
  }
}
```

### Legacy MCP (`2025-11-25` and Earlier)

On MCP `2025-11-25` and earlier, implementations establish session capabilities during `initialize` or pass per-call `_meta` to stateless HTTP servers:

- **Session handshake (`initialize`):** Legacy clients SHOULD send `params.capabilities.a2ui.rendererCapabilities` (and MAY additionally mirror `params.capabilities.extensions["org.a2ui/ui"].rendererCapabilities` for SEP-1724 servers), which stateful servers retain for the session lifetime. Legacy servers MAY advertise `agentCapabilities` in `InitializeResult.capabilities.a2ui.agentCapabilities` (and/or `InitializeResult.capabilities.extensions["org.a2ui/ui"].agentCapabilities`) so legacy clients can discover `supportedCatalogIds` and `acceptsInlineCatalogs`.

```json
{
  "jsonrpc": "2.0",
  "id": "init-123",
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-11-25",
    "clientInfo": {
      "name": "a2ui-enabled-host",
      "version": "1.0.0"
    },
    "capabilities": {
      "a2ui": {
        "rendererCapabilities": {
          "1.0": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
              "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

- **Stateless per-call metadata (`tools/call`):** On `2025-11-25` stateless HTTP servers, clients attach `params._meta.a2ui.rendererCapabilities` on individual `tools/call` requests:

```json
{
  "jsonrpc": "2.0",
  "id": "call-123",
  "method": "tools/call",
  "params": {
    "name": "generate_report",
    "arguments": {"date": "2026-03-01"},
    "_meta": {
      "a2ui": {
        "rendererCapabilities": {
          "1.0": {
            "supportedCatalogIds": [
              "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
            ]
          }
        }
      }
    }
  }
}
```

### Server Capability Resolution Order and Fallback

To interoperate cleanly across modern, legacy, and dual-era MCP clients, servers inspecting renderer capabilities for a request MUST check the following locations in order and use the first non-empty `rendererCapabilities` object:

1. `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/ui"].rendererCapabilities` _(Modern MCP `2026-07-28`)_
2. `params._meta.a2ui.rendererCapabilities` _(Legacy `2025-11-25` stateless per-call metadata)_
3. Session capabilities captured at `initialize` (`params.capabilities.extensions["org.a2ui/ui"].rendererCapabilities`, then `params.capabilities.a2ui.rendererCapabilities`) on legacy `2025-11-25` stateful connections.

**Capability scoping and fallback:**

- Capabilities carried in `params._meta` apply only to that request.
- **When `rendererCapabilities` is present:** For any tool (whether fixed-template or dynamically generated), the server MUST NOT emit `application/a2ui+json` envelopes or template links targeting a `catalogId` that is not offered by the client's `"1.0"` `supportedCatalogIds` or `inlineCatalogs` (falling back to `TextContent` and setting `_meta["org.a2ui/ui"].resourceUri: []` on `CallToolResult` if the tool descriptor declared a default template).
- **When `rendererCapabilities` is absent:**
  - **Modern MCP (`2026-07-28` and later), where per-request `clientCapabilities` is mandatory:** Per MCP `2026-07-28` extension negotiation rules, if `clientCapabilities.extensions` advertises neither `"org.a2ui/ui"` nor `"io.modelcontextprotocol/ui"` (for dual/polyfill servers), the client has declared that it renders neither UI extension; servers SHOULD revert to core MCP behavior (`TextContent` and/or `structuredContent` only, omitting `application/a2ui+json` `EmbeddedResource` items and `_meta["org.a2ui/ui"].messages`, and setting `_meta["org.a2ui/ui"].resourceUri: []` if `Tool._meta` declared a default template). When `clientCapabilities.extensions` includes `"org.a2ui/ui": {}` (general A2UI opt-in without `rendererCapabilities`) or `"io.modelcontextprotocol/ui"` (on `a2ui-in-mcp-apps` servers), **fixed-template tools** MAY emit their `_meta["org.a2ui/ui"]` template link and per-call A2UI payloads alongside `TextContent`, whereas **catalog-negotiated tools** MUST omit `application/a2ui+json` output and return `TextContent` (and/or `structuredContent`) only.
  - **Legacy MCP (`2025-11-25` and earlier), where stateless `tools/call` requests may omit capability headers (such as standalone `@a2ui/catalog-mcp` `callMcpTool` callers):** **Fixed-template tools** MAY still return their `_meta["org.a2ui/ui"]` (and/or legacy `_meta.ui`) template link and `EmbeddedResource` alongside a `TextContent` summary so A2UI clients can hydrate the template while text-only hosts degrade gracefully; **catalog-negotiated tools** MUST omit `application/a2ui+json` output and return `TextContent` (and/or `structuredContent`) only.

## Data Model Synchronization (`rendererDataModel`)

When an active surface in UI session `U` created by MCP server `S` sets `sendDataModel: true` on [`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage), the **MCP Host** MUST attach the synchronized data model—containing ONLY active `sendDataModel: true` surfaces in UI session `U` owned by `S`—to every subsequent `tools/call` request sent from UI session `U` to `S` (including both surface-originated calls and model-initiated calls in `U`), matching core A2UI's rule that the owning agent receives current UI state on each turn. Hosts MUST NOT attach surfaces from other UI sessions or conversations that happen to share transport connection `S`. In host-orchestrated LLM conversations, hosts MAY additionally expose active `sendDataModel: true` surface snapshots in UI session `U` to the host's own language model context on subsequent turns in `U` (see [Host-Orchestrated Conversations and Environment Context](#host-orchestrated-conversations-and-environment-context)).

Because catalog-level expressions such as `callMcpTool` invoke `tools/call` with `{ name, arguments }` only, attaching `rendererDataModel` (alongside `io.modelcontextprotocol/*` request metadata) is the responsibility of the **MCP Host's client wrapper or transport layer**.

### Wire Placement and Server Extraction

The synchronized payload MUST validate against [`renderer_data_model.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_data_model.json):

- **Modern MCP (`2026-07-28` and later):** Hosts MUST write the object to `params._meta["org.a2ui/rendererDataModel"]` (and MAY additionally mirror `params._meta.a2ui.rendererDataModel` when interoperating with dual-era servers).
- **Legacy MCP (`2025-11-25` and earlier):** Hosts MUST write the object to `params._meta.a2ui.rendererDataModel`.
- **Server extraction order:** Servers reading synchronized data models MUST check the following paths in order and use the first object present:
  1. `params._meta["org.a2ui/rendererDataModel"]`
  2. `params._meta.a2ui.rendererDataModel`

Example MCP `2026-07-28` `tools/call` request carrying both `rendererCapabilities` and `rendererDataModel`:

```json
{
  "jsonrpc": "2.0",
  "id": "call-456",
  "method": "tools/call",
  "params": {
    "name": "a2ui_action",
    "arguments": {
      "name": "submit_form",
      "surfaceId": "contact_form_1",
      "sourceComponentId": "submit_button",
      "timestamp": "2026-07-28T12:00:00Z",
      "context": {
        "email": "user@example.com"
      }
    },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": {
          "org.a2ui/ui": {
            "rendererCapabilities": {
              "1.0": {
                "supportedCatalogIds": [
                  "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
                ]
              }
            }
          }
        }
      },
      "org.a2ui/rendererDataModel": {
        "version": "1.0",
        "surfaces": {
          "contact_form_1": {
            "user_id": "12345",
            "email": "user@example.com"
          }
        }
      }
    }
  }
}
```

## Renderer-to-Server Interaction

A2UI surfaces rendered over MCP communicate user interactions, function calls, and client errors back to their owning MCP server using two complementary patterns.

### Pattern 1: Direct Domain Tool Calls (`callMcpTool`)

Components MAY invoke domain MCP tools on the surface's owning server directly via `functionCall` using [`callMcpTool`](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json/functions/callMcpTool) from the [A2UI MCP Catalog](https://a2ui.org/guides/mcp-catalog/#mcp_catalog.json):

```json
{
  "version": "1.0",
  "updateComponents": {
    "surfaceId": "recipe-form",
    "components": [
      {
        "id": "submit_button",
        "component": "Button",
        "child": "submit_button_text",
        "variant": "primary",
        "action": {
          "functionCall": {
            "@call": "callMcpTool",
            "catalogId": "https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json",
            "args": {
              "name": "get_recipe_a2ui",
              "arguments": {
                "cookingStyle": {"@path": "/cookingStyle"},
                "protein": {"@path": "/protein"}
              },
              "targetDataPath": "/lastRecipeResult"
            }
          }
        }
      }
    ]
  }
}
```

When `callMcpTool` executes:

1. The renderer resolves dynamic bindings in `name`, `arguments`, and optional `targetDataPath` against the invoking component's data context, then sends `tools/call` to the owning MCP server in the current UI session (subject to [Tool Visibility](#tool-visibility-visibility) and [Surface Ownership and Isolation](#surface-ownership-and-isolation)).
2. Any template links and per-call A2UI messages (`_meta["org.a2ui/ui"].messages`, `application/a2ui+json` `EmbeddedResource` items, or root `structuredContent` bindings) in a completed, non-error response are hydrated in response arrival order according to [Client Hydration, Caching, and Processing Rules](#client-hydration-caching-and-processing-rules). When an A2UI representation is active for the call (not suppressed via `_meta["org.a2ui/ui"].resourceUri: []`), `callMcpTool` on an A2UI-capable client MUST NOT also fetch `_meta.ui.resourceUri` (`ui://...`) or fire `onMcpAppResource` for that call, preventing dual-mode tools from double-fetching or rendering both representations.
3. Each successful call returns an extracted payload (`toolName`, `toolInput`, `toolResult`, `structuredContent`, `text`, `json`, plus—when no A2UI representation is active for the call and an MCP App `ui://` resource is resolved—`resourceUri`, `html`, `csp`, and `permissions`, along with optional `SEP-1865` `McpUiResourceMeta` fields such as `prefersBorder` and `domain`, with `resources/read` content-item `_meta.ui` taking precedence over `resources/list` resource `_meta.ui`). When `targetDataPath` is set, that payload replaces the value at `targetDataPath` using **latest-call-wins** ordering per resolved path on the data model (stale responses arriving after a newer call to the same `targetDataPath` has started MUST NOT overwrite `targetDataPath`; surfaces that also mutate shared UI state via inline A2UI payloads SHOULD serialize concurrent calls or disable trigger controls while a call is in flight).

### Pattern 2: Reserved Renderer-to-Agent Tools

When MCP acts as a bidirectional A2UI transport to the MCP server (without a separate A2A or AG-UI channel), servers expose reserved app-only tools to receive the four renderer-to-agent message types defined in [`renderer_to_agent.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json):

| Renderer-to-Agent Envelope                                                                              | Reserved MCP Tool Name   | Required `visibility` | Target MCP Server (within the UI session)                                                                 |
| :------------------------------------------------------------------------------------------------------ | :----------------------- | :-------------------- | :-------------------------------------------------------------------------------------------------------- |
| [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action)                                     | `a2ui_action`            | `["app"]` (MUST)      | Server owning `surfaceId`                                                                                 |
| [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error)                                       | `a2ui_error`             | `["app"]` (MUST)      | Originating server whose resource/result carried the failing envelope (or target of `a2ui_call_function`) |
| [`callAgentFunction`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/callAgentFunction)               | `a2ui_call_function`     | `["app"]` (MUST)      | Server owning `surfaceId`                                                                                 |
| [`rendererFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/rendererFunctionResponse) | `a2ui_function_response` | `["app"]` (MUST)      | Server that issued `functionCallId`                                                                       |

**Routing, visibility, version, and response rules:**

- **Direct per-owner / per-origin routing:** Clients MUST route these four reserved tool names directly to the target MCP server listed above within the originating UI session, bypassing any LLM-facing cross-server tool-name prefixing.
- **Mandatory model exclusion and server-side defense:** Because these tools carry user-intent and RPC-reply semantics, servers exposing any of the four reserved tools MUST set `_meta["org.a2ui/ui"].visibility: ["app"]` and SHOULD also set `_meta.ui.visibility: ["app"]` (so MCP-Apps-only hosts also hide them from the model). A2UI-aware hosts MUST NOT expose these four reserved tool names to language models—and MUST reject model-originated calls to them—regardless of the server's declared `visibility`. Native A2UI clients invoking any of these four reserved tools MUST declare A2UI support: `extensions["org.a2ui/ui"]` (at least `{}`) in per-request `io.modelcontextprotocol/clientCapabilities` on MCP `2026-07-28`, or legacy `a2ui` (or `extensions["org.a2ui/ui"]`) capabilities via `initialize` (stateful sessions) or `params._meta.a2ui` (stateless HTTP) on MCP `2025-11-25`. When a server also declares `_meta.ui.visibility: ["app"]` to support `a2ui-in-mcp-apps` (`ui://`) polyfills running inside MCP-Apps-only hosts—where the outer host enforces `visibility: ["app"]` per `SEP-1865` and attaches `extensions["io.modelcontextprotocol/ui"]` when proxying `AppBridge` tool calls—the server SHOULD accept either `org.a2ui/ui` (or legacy `a2ui`) capabilities or `extensions["io.modelcontextprotocol/ui"]`. Because hosts that advertise neither extension do not enforce `visibility: ["app"]`, servers MUST NOT treat an unnegotiated reserved-tool call as proof of user intent and SHOULD reject calls that lack an accepted UI capability:
  - **On MCP `2026-07-28`:** Return JSON-RPC `-32021` (`MissingRequiredClientCapabilityError`) with the mandatory `error.data.requiredCapabilities` payload (and HTTP `400 Bad Request` over Streamable HTTP), for example: `{"code": -32021, "message": "Missing required client capability", "data": {"requiredCapabilities": {"extensions": {"org.a2ui/ui": {}}}}}`.
  - **On legacy MCP `2025-11-25`:** MUST NOT emit `-32021` (reserved by MCP `-32020..-32099`); return JSON-RPC `-32602` (`Invalid params`) or a `CallToolResult` with `isError: true`.
- **Protocol version:** In this v1.0 binding, all four reserved tools carry A2UI `"1.0"` payloads whose `arguments` match the corresponding [`renderer_to_agent.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json) inner object directly (without adding a `"version"` key inside `arguments`, preserving `additionalProperties: false` schema compatibility).
- **Follow-up messages:** Any of these tools MAY return follow-up A2UI v1.0 messages (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction`, `agentFunctionResponse`) via `_meta["org.a2ui/ui"].messages`, `CallToolResult.content` `EmbeddedResource`, or root `structuredContent` (and optional `_meta["org.a2ui/ui"].resourceUri`).
- **Missing-tool handling:**
  - If `a2ui_action` is not exposed by the owning server when `action.event` fires, a conversational MCP host MAY dispatch the resolved action into the host's own conversational agent turn for that UI session (see [Host-Orchestrated Conversations and Environment Context](#host-orchestrated-conversations-and-environment-context)); otherwise, the client SHOULD surface or log a local unhandled-action error, and MUST NOT route `a2ui_action` to another MCP server.
  - If `a2ui_error` is not exposed by the originating server, the client logs validation or runtime errors locally without making a network call.
  - If `a2ui_call_function` is not exposed when `callAgentFunction` fires, the client MUST fail the pending function call locally as a transport failure.
  - Any server that emits `callRendererFunction` envelopes over MCP MUST expose `a2ui_function_response`. If `a2ui_function_response` is not exposed by the issuing server (or fails when invoked), the client MUST log the error locally and SHOULD reject the `callRendererFunction` call without executing it when `tools/list` confirms the tool is absent.

#### `a2ui_action`

When a component triggers an `action.event`, the renderer resolves all dynamic bindings in `context` and `userMessage` and invokes `a2ui_action` on the surface's owning server with the properties of [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action) as `arguments`:

- `name` (`string`, REQUIRED): Action identifier from `action.event.name`.
- `surfaceId` (`string`, REQUIRED): Originating surface ID.
- `sourceComponentId` (`string`, REQUIRED): Component ID that triggered the event.
- `timestamp` (`string`, REQUIRED): ISO 8601 (`date-time`) event timestamp.
- `context` (`object`, REQUIRED): Resolved key-value map from `action.event.context`.
- `userMessage` (`string`, OPTIONAL): Resolved human-readable description from `action.event.userMessage`.
- `metadata` (`object`, OPTIONAL): Optional renderer metadata (including `metadata.extensions` action attestations or signatures).

Servers implementing `a2ui_action` MUST declare the five required fields (`name`, `surfaceId`, `sourceComponentId`, `timestamp`, `context`) in `inputSchema` and SHOULD also declare optional `userMessage` and `metadata` (or set `additionalProperties: true`) so schema-validating MCP SDKs do not strip `userMessage` or `metadata.extensions` before handler execution.

Example MCP `2026-07-28` `a2ui_action` `tools/call` `params`:

```json
{
  "name": "a2ui_action",
  "arguments": {
    "name": "confirm_booking",
    "surfaceId": "booking-surface",
    "sourceComponentId": "confirm_button",
    "timestamp": "2026-07-28T12:00:00Z",
    "context": {
      "start": "2026-08-01",
      "end": "2026-08-05"
    }
  },
  "_meta": {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {
      "extensions": {
        "org.a2ui/ui": {}
      }
    }
  }
}
```

#### `a2ui_error`

When a renderer encounters a schema validation failure or runtime evaluation error, the client MAY invoke `a2ui_error` on the originating MCP server (the server whose resource or tool result carried the failing envelope, or—for a failed `callAgentFunction`—the server to which `a2ui_call_function` was sent) with the properties of [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error) so the server can log diagnostics or return a corrective A2UI update:

- **Validation errors** (`code` in `"VALIDATION_FAILED"`, `"UNALLOWED_PARENT"`, `"UNALLOWED_CHILD"`): MUST include `code`, `surfaceId`, `path` (JSON Pointer to the offending field), and `message`.
- **Generic errors** (any other `code`): MUST include `code`, `message`, and exactly one of `surfaceId` or `functionCallId`.

Servers implementing `a2ui_error` MUST declare `code` and `message` in `inputSchema` and SHOULD declare optional `surfaceId`, `path`, and `functionCallId` (or set `additionalProperties: true`).

**Loop prevention:** Clients MUST NOT send `a2ui_error` calls for errors raised while hydrating or evaluating the response of an `a2ui_error` call itself, and SHOULD coalesce or rate-limit `a2ui_error` reports per surface/batch (for example, reporting at most one cascading error when `createSurface` fails for a batch).

Example MCP `2026-07-28` `a2ui_error` `tools/call` `params`:

```json
{
  "name": "a2ui_error",
  "arguments": {
    "code": "VALIDATION_FAILED",
    "surfaceId": "booking-surface",
    "path": "/components/0/text",
    "message": "Expected string or DynamicString for Text.text."
  },
  "_meta": {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {
      "extensions": {
        "org.a2ui/ui": {}
      }
    }
  }
}
```

#### Remote Function Calls (`a2ui_call_function` and `a2ui_function_response`)

In MCP integrations, server-executed operations SHOULD normally be modeled as standard MCP tools invoked via `callMcpTool`. When a cross-transport A2UI catalog instead uses [`callAgentFunction`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/callAgentFunction) or [`callRendererFunction`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CallRendererFunctionMessage):

- **Renderer → Server (`callAgentFunction` via `a2ui_call_function`):**
  - The client invokes `a2ui_call_function` on the server owning `surfaceId` with `arguments` matching `callAgentFunction` (`surfaceId`, `functionCallId`, and `callFunction`; servers MUST declare all three in `inputSchema`).
  - **Function-level errors vs. transport failures:** Servers MUST return application-level function errors (such as invalid arguments or `EXECUTION_ERROR`) inside a completed, non-error `CallToolResult` (`isError` absent or `false`) carrying an [`agentFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/AgentFunctionResponseMessage) envelope with its `error` field populated so the renderer settles `functionCallId`. A `CallToolResult` with `isError: true`, a JSON-RPC error, a request timeout, or a completed response missing a matching `agentFunctionResponse` for `functionCallId` MUST be treated by the client as a transport failure per core [Failure Propagation and Recovery Rules](https://a2ui.org/specification/v1.0-a2ui/).
- **Server → Renderer (`callRendererFunction` via `a2ui_function_response`):**
  - Any MCP server that emits `callRendererFunction` envelopes over MCP MUST expose `a2ui_function_response` (`visibility: ["app"]`, declaring required `functionCallId` and optional `value` and `error` in `inputSchema`).
  - Upon receiving `callRendererFunction` in a `tools/call` result, if `tools/list` confirms that the issuing server does not expose `a2ui_function_response`, the client MUST log the error locally and SHOULD reject the call without executing the function. Otherwise, the renderer validates `catalogId`, `allowedCallers` (`"agentOnly"` or `"rendererOrAgent"`), and `requiresUserActivation` per the [core protocol specification](https://a2ui.org/specification/v1.0-a2ui/#callrendererfunction), executes the function, and sends the resulting [`rendererFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/rendererFunctionResponse) (`functionCallId` and `value` or `error`) to `a2ui_function_response` on the server that issued the call within that UI session (logging locally if the reply invocation fails).

### Host-Orchestrated Conversations and Environment Context

In many MCP deployments—particularly on MCP `2026-07-28`, where server-initiated `sampling/createMessage` is deprecated—the **MCP Host** runs the conversational LLM agent while connected MCP servers act as stateless domain tool and resource providers that do not expose `a2ui_action`. Hosts that support both MCP Apps (`SEP-1865`) and A2UI MAY unify their UI integration layer across both specifications:

- **UI-to-host conversation turns (`action.event` and `ui/message`):** When `action.event` fires on a surface whose owning MCP server does not expose `a2ui_action` in `tools/list`, a conversational MCP host MAY dispatch the resolved action (using `action.event.userMessage` when present, alongside structured `name`, `surfaceId`, and `context`) as a user-initiated message into the host's own conversational agent turn for that UI session—enforcing user-activation and consent controls equivalent to `SEP-1865` `ui/message`.
- **UI-to-host model context (`sendDataModel` and `ui/update-model-context`):** Alongside attaching `params._meta["org.a2ui/rendererDataModel"]` on `tools/call` requests to each surface's owning server, conversational hosts MAY expose active `sendDataModel: true` surface snapshots in the current UI session to the host's own language model context on subsequent turns (analogous to `SEP-1865` `ui/update-model-context`), strictly isolated to that UI session.
- **Host-to-UI environment context (`McpUiHostContext`):** Web-based A2UI hosts MAY supply `SEP-1865` `McpUiHostContext` fields (`theme`, `locale`, `timeZone`, `displayMode`) and standardized `--color-*` and `--font-*` CSS custom properties to the A2UI renderer so native A2UI surfaces and embedded `McpApp` views share consistent theming and localization.

## Security Considerations

- **Declarative-only UI and catalog enforcement:** `application/a2ui+json` payloads carry declarative component and function references, never executable JavaScript or raw HTML (unless a surface explicitly mounts a sandboxed `McpApp` component under its own double-iframe CSP rules). Renderers MUST validate all inbound envelopes against the catalogs supported by the renderer and MUST enforce `allowedCallers` and `requiresUserActivation` boundaries on every function call.
- **Per-session and per-server surface, resource, and tool isolation:** Clients MUST bind each created `surfaceId` and `functionCallId` to its `(host UI session, owning MCP server)` scope, prevent cross-session collisions or state sharing over multiplexed server connections, reject cross-server surface mutations (or namespace `surfaceId` per `(UI session, MCP server)` with bidirectional translation), accept `agentFunctionResponse` only from the server targeted by `a2ui_call_function` in that UI session, resolve `a2ui://` template URIs exclusively on the server that declared them, and restrict surface-initiated `tools/call` invocations to the surface's owning server unless explicitly allowlisted by the host (never allowlisting `visibility: ["app"]`-only or reserved tools).
- **Reserved tool model-exclusion (defense in depth):** Servers MUST declare `_meta["org.a2ui/ui"].visibility: ["app"]` (and SHOULD also declare `_meta.ui.visibility: ["app"]`) on `a2ui_action`, `a2ui_error`, `a2ui_call_function`, and `a2ui_function_response`, and conforming A2UI hosts MUST block language models from discovering or invoking those four reserved tool names regardless of server metadata. Because hosts that support neither A2UI nor MCP Apps do not enforce `visibility: ["app"]`, servers MUST NOT rely solely on host-side hiding as proof of user intent and SHOULD reject reserved-tool requests that omit `org.a2ui/ui` (or legacy `a2ui`) capabilities—accepting `io.modelcontextprotocol/ui` as well when the server declares `_meta.ui.visibility: ["app"]` for `a2ui-in-mcp-apps` polyfills—by returning `-32021` with `error.data.requiredCapabilities` on MCP `2026-07-28` (or `-32602` / `isError: true` on legacy MCP `2025-11-25`).
- **Scoped data model exposure:** Hosts MUST include `rendererDataModel` metadata only for surfaces that explicitly set `sendDataModel: true`, and MUST filter `rendererDataModel.surfaces` strictly to surfaces in the active UI session owned by the target MCP server so user state is never leaked across servers or across unrelated conversations sharing an MCP connection.
- **Human-in-the-loop and untrusted metadata:** Following MCP `2026-07-28` security guidance, hosts MUST treat tool descriptions, resource annotations (including `annotations.audience`), and UI templates from untrusted servers as untrusted input. Hosts SHOULD enforce tool allowlists or prompt for user confirmation before surface-initiated `tools/call` requests (or host-bridged `action.event` conversation turns) perform state-changing or sensitive operations.
- **Schema `$ref`, cache, and error-loop bounds:** Implementations MUST NOT automatically dereference remote network `$ref` URIs when validating inline catalogs or tool schemas, MUST suppress recursive `a2ui_error` reporting on `a2ui_error` responses (coalescing or rate-limiting error reports per surface), and SHOULD enforce bounds on resource payload size, expression evaluation depth, and per-server template cache entries.
