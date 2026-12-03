# A2UI MCP Extension Specification v1.0

## Overview

This specification defines the **A2UI MCP Extension**, a transport binding for carrying [A2UI v1.0](../../../docs/a2ui_protocol.md) surface layouts, per-call data updates, capability advertisements, synchronized data models, and renderer events over the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2026-07-28).

Delivering A2UI over MCP separates reusable static component layouts from dynamic per-call data:

- **Layout templates (`a2ui://` resources):** MCP servers publish declarative component trees ([`createSurface`](../../../json/agent_to_renderer.json#/$defs/CreateSurfaceMessage) and [`updateComponents`](../../../json/agent_to_renderer.json#/$defs/UpdateComponentsMessage)) as MCP resources with media type `application/a2ui+json`. Component properties bind to JSON Pointer paths (such as `{"@path": "/title"}`) rather than hardcoded literals, allowing clients to fetch and cache each template once.
- **Tool-to-resource linkage (`_meta.ui`):** Tools reference their layout template via `_meta.ui.resourceUri` on the tool descriptor (`tools/list`), on the tool result (`CallToolResult`), or on both.
- **Per-call data updates (`tools/call`):** Tool executions return [`updateDataModel`](../../../json/agent_to_renderer.json#/$defs/UpdateDataModelMessage) (or other A2UI v1.0) messages inside an MCP `EmbeddedResource` (`mimeType: "application/a2ui+json"`), paired with a plain `TextContent` fallback for hosts without an A2UI renderer.
- **Bidirectional interaction:** Surfaces invoke domain MCP tools directly via [`callMcpTool`](../../../../../catalogs/mcp/v1/catalog.json#/functions/callMcpTool) in the [A2UI MCP Catalog](../../../../../catalogs/mcp/v1/catalog.json), or forward generic A2UI [`action`](../../../json/renderer_to_agent.json#/properties/action), [`error`](../../../json/renderer_to_agent.json#/properties/error), and function RPC envelopes to dedicated server tools.

```mermaid
sequenceDiagram
  participant Client as MCP Client + A2UI Renderer
  participant Server as MCP Server

  Client->>Server: tools/call (get_recipe_a2ui)
  Server-->>Client: CallToolResult (EmbeddedResource[updateDataModel] + _meta.ui.resourceUri)
  opt Template not in local cache (or expired / invalidated)
    Client->>Server: resources/read (a2ui://recipe-card)
    Server-->>Client: ReadResourceResult (TextResourceContents[createSurface, updateComponents])
  end
  Note over Client: Initialize surface from template (if not already active)<br/>and apply inline updateDataModel sequentially
```

### Normative Language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this document are to be interpreted as described in [RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119) and [RFC 8174](https://datatracker.ietf.org/doc/html/rfc8174).

## Architecture and Scope

### Protocol Roles

An A2UI-over-MCP deployment involves three logical roles:

- **MCP Server (Agent / UI Producer):** Exposes `a2ui://` layout resources and MCP tools that emit A2UI v1.0 message lists (`application/a2ui+json`).
- **MCP Host / Client:** Manages JSON-RPC connections to one or more MCP servers, enforces per-server resource and data-model isolation, coordinates any language model context, and bridges payloads to and from the A2UI Renderer.
- **A2UI Renderer:** Validates inbound A2UI v1.0 envelopes against negotiated catalogs, maintains surface component trees and local data models, renders native UI components, and dispatches user actions, function calls, and validation or runtime errors.

### Relationship to Adjacent Specifications

A2UI over MCP complements—and can coexist on the same host with—other MCP and A2UI specifications:

| Specification                                                            | Identifier / Media Type                                              | Scope                                                                                                                                                     |
| :----------------------------------------------------------------------- | :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A2UI MCP Extension** _(this document)_                                 | `org.a2ui/a2ui` · `a2ui://` · `application/a2ui+json`                | Carries declarative A2UI v1.0 JSON message lists over MCP resources and tool calls for native rendering by the host's A2UI renderer (no iframe required). |
| **[A2UI MCP Catalog](../../../../../catalogs/mcp/v1/catalog.json)**      | `https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`      | Defines renderer-side functions (`callMcpTool`, `transformData`, `updateDataModel`, `split`, `regexCapture`) and the `McpApp` component.                  |
| **[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)** | `io.modelcontextprotocol/ui` · `ui://` · `text/html;profile=mcp-app` | Delivers self-contained HTML documents rendered inside a double-iframe sandbox communicating over `postMessage` JSON-RPC.                                 |
| **[A2UI A2A Extension](../../a2a/docs/a2ui_extension_specification.md)** | `https://a2ui.org/a2a-extension/a2ui/v1.0` · `application/a2ui+json` | Carries A2UI v1.0 message lists inside Agent-to-Agent (`DataPart`) envelopes and message metadata.                                                        |

An MCP host MAY support both `org.a2ui/a2ui` and `io.modelcontextprotocol/ui` simultaneously, routing `a2ui://` (`application/a2ui+json`) resources to its native A2UI renderer and `ui://` (`text/html;profile=mcp-app`) resources to its MCP Apps iframe sandbox.

## Identifiers, URI Scheme, and Media Type

The A2UI MCP Extension reserves the following protocol identifiers:

| Artifact                 | Value                   | Purpose                                                                                                                                                                                       |
| :----------------------- | :---------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Extension identifier** | `org.a2ui/a2ui`         | Identifies this extension in MCP `extensions` capability maps, following [MCP `2026-07-28` `_meta` prefix rules](https://modelcontextprotocol.io/specification/2026-07-28/basic/index#_meta). |
| **Media type**           | `application/a2ui+json` | Identifies UTF-8 JSON-serialized A2UI message payloads in MCP resources, resource links, and embedded tool results.                                                                           |
| **URI scheme**           | `a2ui://`               | Identifies logical A2UI layout resources, resource templates, and inline data resources.                                                                                                      |

### URI Syntax and Resolution

- Every A2UI resource URI MUST conform to [RFC 3986](https://datatracker.ietf.org/doc/html/rfc3986) and use the `a2ui://` scheme (for example, `a2ui://recipe-card` or `a2ui://billing/invoice-summary`).
- Per MCP custom URI scheme rules, `a2ui://` URIs are server-scoped logical identifiers, not network-resolvable endpoints. Clients MUST resolve external `a2ui://` URIs exclusively via `resources/read` on the MCP server that declared them.

### Media Type Matching

Producers MUST emit the exact string `"application/a2ui+json"`. Receivers MUST compare the media type essence (`type/subtype`) case-insensitively and SHOULD ignore optional parameters such as `; charset=utf-8`.

### Optional Activation

Explicit capability negotiation is OPTIONAL. Clients and servers MAY negotiate catalog support using [Capability Negotiation](#capability-negotiation), or clients MAY detect `_meta.ui` pointers and `application/a2ui+json` resources directly when invoking tools.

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

Servers SHOULD include standalone layout resources in `resources/list` to aid inspection and preloading. Because tool-bound layouts are discovered through `_meta.ui.resourceUri`, servers MAY omit tool-private `a2ui://` resources from `resources/list` and `notifications/resources/list_changed`.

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

- If the URI exists, the server MUST return a `ReadResourceResult` with a non-empty `contents` array. Each A2UI item MUST set `uri` to the resolved `a2ui://` URI, `mimeType` to `"application/a2ui+json"`, and `text` to a UTF-8 JSON-serialized array validating against the [Agent-to-Renderer Message List Schema](../../../json/agent_to_renderer_list.json).
- Servers MUST provide A2UI JSON via `text` (`TextResourceContents`). Clients MAY decode base64 `blob` (`BlobResourceContents`) as UTF-8 if encountered.
- If the requested `a2ui://` URI does not exist, the server MUST NOT return an empty `contents: []` array; it MUST return JSON-RPC error `-32602` (`Invalid params`, or `-32002` on legacy servers, which clients SHOULD also accept).
- In MCP `2026-07-28` and later, servers MAY include `ttlMs` and `cacheScope` (`"public"` or `"private"`) on `ReadResourceResult` to control client template cache lifetime.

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

1. The client subscribes to one or more `a2ui://` URIs via `subscriptions/listen` with `resourceSubscriptions` in MCP `2026-07-28` (or `resources/subscribe` in MCP `2025-11-25`).
2. When the server emits `notifications/resources/updated` for a watched `a2ui://` URI, the client MUST evict any cached entry for that URI and issue a fresh `resources/read` request.
3. When applying the refreshed message list, if the target `surfaceId` is already active in the renderer with the same `catalogId`, the client MUST skip any duplicate `createSurface` envelope for that `surfaceId` (unless preceded by `deleteSurface` in the same list) and apply subsequent `updateComponents`, `updateDataModel`, or `deleteSurface` envelopes in order.

## Tool-to-Resource Linkage (`_meta.ui`)

Tools associate themselves with A2UI layout templates through the `_meta.ui` object on the tool descriptor (`tools/list`), on the `CallToolResult` (`tools/call`), or on both.

```typescript
interface A2uiToolMeta {
  /**
   * Single `a2ui://` URI or ordered list of `a2ui://` URIs of layout
   * template resources used to render results of this tool.
   */
  resourceUri?: string | string[];

  /**
   * Media type of the referenced UI resource(s).
   * SHOULD be "application/a2ui+json" for A2UI templates.
   */
  mimeType?: 'application/a2ui+json' | string;

  /**
   * Controls which callers may discover and invoke the tool.
   * Defaults to ["model", "app"] when omitted.
   * - "model": Visible to and callable by the language model / agent.
   * - "app": Callable by A2UI surfaces connected to this server.
   */
  visibility?: Array<'model' | 'app'>;
}
```

### Linkage and Precedence Rules

- **Static declaration (`tools/list`):** Setting `_meta.ui.resourceUri` on a tool descriptor lets hosts audit and optionally prefetch layout templates before the tool runs.
- **Dynamic selection (`CallToolResult`):** Setting `_meta.ui.resourceUri` on a `CallToolResult` lets a tool choose or switch layout templates at runtime based on its arguments or result data.
- **Override precedence:** When `CallToolResult._meta.ui.resourceUri` yields one or more non-empty URI strings, that list MUST replace any `resourceUri` declared on the `tools/list` descriptor for that call rather than appending to it. Empty strings and duplicate URIs MUST be ignored while preserving first-seen order.
- **Media-type disambiguation:** Servers SHOULD set `_meta.ui.mimeType` to `"application/a2ui+json"` whenever `resourceUri` targets an A2UI resource so dual-capable hosts can distinguish A2UI templates from MCP Apps (`text/html;profile=mcp-app`) before calling `resources/read`.
- **Same-server availability:** Every URI in `_meta.ui.resourceUri` MUST be readable via `resources/read` on the same MCP server.

### Tool Visibility (`_meta.ui.visibility`)

Aligned with MCP Apps tool visibility semantics, `_meta.ui.visibility` scopes who may discover and invoke a tool:

- If `visibility` is omitted, it defaults to `["model", "app"]`.
- **Model filtering (`tools/list`):** Hosts MUST omit tools whose `visibility` excludes `"model"` (for example, `visibility: ["app"]`) from the tool list exposed to language models. UI-only helper tools—such as pagination callbacks, filter handlers, `a2ui_action`, and `a2ui_error`—SHOULD set `visibility: ["app"]`.
- **Surface invocation (`tools/call`):** Hosts MUST reject surface-originated `tools/call` invocations (such as `callMcpTool`) targeting tools whose `visibility` excludes `"app"` (for example, `visibility: ["model"]`), and MUST NOT route `visibility: ["app"]` calls across different MCP servers.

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
    "ui": {
      "resourceUri": "a2ui://recipe-card",
      "mimeType": "application/a2ui+json",
      "visibility": ["model", "app"]
    }
  }
}
```

## Tool Result Encoding (`tools/call`)

When an MCP tool executes, it returns per-call A2UI envelopes inside `CallToolResult.content`.

### Inline `EmbeddedResource` Payloads

Servers encode per-call A2UI messages as an MCP `EmbeddedResource` item (`type: "resource"`) in `CallToolResult.content`:

- `type` (`string`, REQUIRED): MUST be `"resource"`.
- `resource.uri` (`string`, REQUIRED): An `a2ui://` URI identifying the inline payload (for example, `"a2ui://recipe-card/data"`).
- `resource.mimeType` (`string`, REQUIRED): MUST be `"application/a2ui+json"`.
- `resource.text` (`string`, REQUIRED): A UTF-8 JSON-serialized array of A2UI v1.0 messages validating against the [Agent-to-Renderer Message List Schema](../../../json/agent_to_renderer_list.json).
- `annotations` (`Annotations`, OPTIONAL): Standard MCP content annotations (see [LLM Context Visibility](#llm-context-visibility-annotationsaudience)).

When paired with a layout template via `_meta.ui.resourceUri`, the inline array typically carries [`updateDataModel`](../../../json/agent_to_renderer.json#/$defs/UpdateDataModelMessage) messages targeting the template's `surfaceId`, and MAY also carry [`updateComponents`](../../../json/agent_to_renderer.json#/$defs/UpdateComponentsMessage), [`deleteSurface`](../../../json/agent_to_renderer.json#/$defs/DeleteSurfaceMessage), [`callRendererFunction`](../../../json/agent_to_renderer.json#/$defs/CallRendererFunctionMessage), or [`agentFunctionResponse`](../../../json/agent_to_renderer.json#/$defs/AgentFunctionResponseMessage). A tool MAY also omit `_meta.ui.resourceUri` and return a self-contained message list beginning with `createSurface` directly inside the inline `EmbeddedResource`.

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

### `ResourceLink` Items

Tools MAY include MCP `ResourceLink` items (`type: "resource_link"`, `mimeType: "application/a2ui+json"`, `uri: "a2ui://..."`) in `CallToolResult.content` to reference additional `a2ui://` resources on the same server. Clients that support `ResourceLink` items resolve them via `resources/read` using the same per-server cache as `_meta.ui.resourceUri`. Servers SHOULD prefer `_meta.ui.resourceUri` for primary layout templates because `_meta.ui` can also be declared statically on `tools/list`.

### Graceful Degradation and `structuredContent`

- **Text fallback:** Servers SHOULD include at least one `TextContent` item (`type: "text"`) in `CallToolResult.content` summarizing the outcome. MCP hosts without an A2UI renderer ignore `application/a2ui+json` resources and display or forward the text summary.
- **Structured data:** Tools MAY additionally populate `CallToolResult.structuredContent` (conforming to `outputSchema`, when declared) so callers such as [`callMcpTool`](../../../../../catalogs/mcp/v1/catalog.json#/functions/callMcpTool) can bind structured tool outputs directly to a `targetDataPath` in a calling surface's data model.

### Tool Execution Errors (`isError: true`)

If a tool returns `isError: true` on `CallToolResult`—or fails with a JSON-RPC protocol error—the client MUST treat the invocation as failed, MUST NOT hydrate `_meta.ui.resourceUri` templates or apply `application/a2ui+json` resources from that response, and MUST leave any `targetDataPath` on the calling surface unmodified.

### LLM Context Visibility (`annotations.audience`)

When an LLM host orchestrates MCP tool calls, servers MAY attach `annotations.audience` to an A2UI `EmbeddedResource` to control whether raw A2UI JSON enters the language model's context window:

| `annotations.audience`                 | Normative Host and Renderer Behavior                                                                                                                                                        |
| :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| _(omitted)_ or `["user", "assistant"]` | Processed by the A2UI renderer for the user and eligible for inclusion in LLM context.                                                                                                      |
| `["user"]`                             | Processed by the A2UI renderer for the user and excluded from the LLM context window. **RECOMMENDED** when a `TextContent` or `structuredContent` summary is already present for the model. |
| `["assistant"]`                        | Included in LLM context only. The A2UI renderer MUST NOT apply `EmbeddedResource` blocks whose `annotations.audience` array is present and excludes `"user"`.                               |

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
      "ui": {
        "resourceUri": "a2ui://recipe-card",
        "mimeType": "application/a2ui+json"
      }
    }
  }
}
```

## Client Hydration, Caching, and Processing Rules

### Hydration Sequence

Upon receiving a non-error `CallToolResult` (`isError` absent or `false`), an A2UI-capable MCP client MUST execute the following steps in order:

1. **Resolve template URIs:** Compute the ordered, deduplicated list of template URIs from `CallToolResult._meta.ui.resourceUri` if non-empty, otherwise from the tool's `tools/list` `_meta.ui.resourceUri` descriptor, followed by any `resource_link` items in `CallToolResult.content` with `mimeType: "application/a2ui+json"`.
2. **Fetch and cache templates per server:** For each template URI, look up the decoded message list in the cache scoped to that MCP server connection. On a cache miss (or expired `ttlMs`), call `resources/read` on that server, parse all `application/a2ui+json` content items, and cache the decoded messages. Clients MAY bound cache size (for example, via LRU eviction) and MAY prefetch tool-declared templates after `tools/list`.
3. **Deduplicate live surfaces:** For each resolved template, inspect its decoded messages before applying them. If any message in the template is a `createSurface` whose `surfaceId` already exists as an active surface in the renderer (and is not preceded by `deleteSurface`), the client MUST skip re-applying that template's initialization messages so the live surface is preserved without raising a duplicate-surface state error. If that surface was previously removed via `deleteSurface`, the template MUST be applied again to recreate it.
4. **Apply inline tool-result messages:** Extract every `EmbeddedResource` in `CallToolResult.content` whose `resource.mimeType` matches `application/a2ui+json` and whose `annotations.audience` (if present) includes `"user"`, decode its JSON payload, and process the resulting messages in order.

### Envelope Normalization and Sequential Processing

- **Array format and interoperability:** Compliant v1.0 servers MUST serialize a JSON array of messages, each carrying `"version": "1.0"`, conforming to [`agent_to_renderer_list.json`](../../../json/agent_to_renderer_list.json). For backward compatibility with pre-v1.0 MCP servers, clients MAY accept a single bare A2UI message object (treating it as a single-element array) and MAY populate a missing `"version"` field with a configured default version.
- **Non-transactional sequential execution:** A message list is NOT a transactional unit; atomicity applies per individual message. Receivers MUST process envelopes sequentially in array order so synchronous surface mutations (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) take effect before subsequent envelopes in the list.
- **Per-message error isolation:** If an individual message in a syntactically valid JSON list fails schema or topology validation, the renderer SHOULD report or log the failure (forwarding it to `a2ui_error` when configured) and MUST continue processing the remaining messages in the list.
- **Malformed JSON rejection:** If a resource or `EmbeddedResource` declares `application/a2ui+json` but its payload is not valid JSON, the client MUST fail that resource read or tool hydration without applying partial text from the malformed block.
- **Batched repainting:** Renderers SHOULD defer repainting the UI until all messages in a batch (template plus inline `EmbeddedResource` items for the turn) have been processed to avoid visual flicker.

## Capability Negotiation

When an MCP server supports multiple A2UI catalogs, protocol versions, or inline catalog definitions, clients and servers exchange capabilities validated against the core A2UI v1.0 schemas:

- **Renderer capabilities:** MUST validate against [`renderer_capabilities.json`](../../../json/renderer_capabilities.json).
- **Agent (server) capabilities:** MUST validate against [`agent_capabilities.json`](../../../json/agent_capabilities.json).

### Modern MCP (`2026-07-28` and Later)

MCP `2026-07-28` is stateless at the protocol layer: every request carries required `io.modelcontextprotocol/*` metadata in `params._meta`, and servers advertise capabilities via `server/discover`.

- **Client-to-server (`params._meta`):** Clients advertise renderer capabilities inside `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/a2ui"].rendererCapabilities`:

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
          "org.a2ui/a2ui": {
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

- **Server-to-client (`server/discover`):** Servers MAY advertise their A2UI capabilities in `DiscoverResult.capabilities.extensions["org.a2ui/a2ui"].agentCapabilities`:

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
        "org.a2ui/a2ui": {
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
    }
  }
}
```

### Legacy MCP (`2025-11-25` and Earlier)

On MCP `2025-11-25` and earlier, implementations establish session capabilities during `initialize` or pass per-call `_meta` to stateless HTTP servers:

- **Session handshake (`initialize`):** Clients declare `params.capabilities.extensions["org.a2ui/a2ui"].rendererCapabilities` (per SEP-1724) or `params.capabilities.a2ui.rendererCapabilities`, which stateful servers retain for the session lifetime:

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

To interoperate cleanly across modern, legacy, and dual-era MCP clients, servers inspecting renderer capabilities for a request MUST check the following locations in order and use the first match:

1. `params._meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/a2ui"].rendererCapabilities`
2. `params._meta["org.a2ui/rendererCapabilities"]`
3. `params._meta.a2ui.rendererCapabilities`
4. Session capabilities captured at `initialize` (`capabilities.extensions["org.a2ui/a2ui"].rendererCapabilities`, then `capabilities.a2ui.rendererCapabilities`) on legacy `2025-11-25` stateful connections.

**Capability scoping and fallback:**

- Capabilities carried in `params._meta` apply only to that request.
- Unlike conversational A2A streams, MCP tools are often invoked explicitly by client surfaces (such as `callMcpTool`) without per-call capability headers when targeting fixed-catalog templates. When no `rendererCapabilities` are present:
  - Tools bound to a fixed static template (`_meta.ui.resourceUri`) MAY still return their `EmbeddedResource` alongside a `TextContent` summary so A2UI clients can hydrate the template while text-only hosts degrade gracefully.
  - Tools that dynamically generate A2UI surfaces only when negotiated MUST omit `application/a2ui+json` output (or fall back to `TextContent`) when `rendererCapabilities` offers no mutually supported v1.0 catalog.

## Data Model Synchronization (`rendererDataModel`)

When an active surface created by an MCP server sets `sendDataModel: true` on [`createSurface`](../../../json/agent_to_renderer.json#/$defs/CreateSurfaceMessage), the client MUST attach the synchronized data model to subsequent `tools/call` requests sent to that same server.

### Wire Placement and Server Extraction

The synchronized payload MUST validate against [`renderer_data_model.json`](../../../json/renderer_data_model.json):

- **Modern MCP (`2026-07-28` and later):** Clients SHOULD write the object to the vendor-prefixed key `params._meta["org.a2ui/rendererDataModel"]` (conforming to MCP `2026-07-28` third-party `_meta` prefix rules).
- **Legacy MCP (`2025-11-25` and earlier):** Clients write the object to `params._meta.a2ui.rendererDataModel`. Dual-era clients MAY populate either or both keys.
- **Server extraction order:** Servers reading synchronized data models MUST check the following paths in order and use the first object present:
  1. `params._meta["org.a2ui/rendererDataModel"]`
  2. `params._meta.a2ui.rendererDataModel`
  3. `params._meta.a2uiRendererDataModel` _(for cross-transport A2A/MCP adapters)_

Example MCP `2026-07-28` `tools/call` request carrying `rendererDataModel`:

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
      "io.modelcontextprotocol/clientCapabilities": {},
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

A2UI surfaces rendered over MCP communicate user interactions, function calls, and client errors back to the server using two complementary patterns.

### Pattern 1: Direct Domain Tool Calls (`callMcpTool`)

Components MAY invoke domain MCP tools directly via `functionCall` using [`callMcpTool`](../../../../../catalogs/mcp/v1/catalog.json#/functions/callMcpTool) from the [A2UI MCP Catalog](../../../../../catalogs/mcp/v1/catalog.json):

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

1. The renderer resolves dynamic bindings in `name`, `arguments`, and optional `targetDataPath` against the invoking component's data context, then sends `tools/call` to the MCP server owning that tool.
2. Any `_meta.ui` templates and inline `application/a2ui+json` `EmbeddedResource` items in the response are hydrated according to [Client Hydration, Caching, and Processing Rules](#client-hydration-caching-and-processing-rules).
3. If `targetDataPath` is set and the call succeeds, the extracted result payload (`toolName`, `toolInput`, `toolResult`, `structuredContent`, `text`, `json`) replaces the value at `targetDataPath`. If multiple overlapping calls target the same resolved path on the same data model, stale responses arriving after a newer call has started MUST NOT overwrite `targetDataPath` (latest-call-wins).

### Pattern 2: Generic Renderer-to-Agent Tools

When MCP acts as the sole bidirectional A2UI transport (without a separate A2A or AG-UI channel), servers MAY expose reserved `visibility: ["app"]` tools to receive all four renderer-to-agent message types defined in [`renderer_to_agent.json`](../../../json/renderer_to_agent.json):

| Renderer-to-Agent Envelope                                                                              | MCP Tool Name            | Recommended `_meta.ui.visibility` |
| :------------------------------------------------------------------------------------------------------ | :----------------------- | :-------------------------------- |
| [`action`](../../../json/renderer_to_agent.json#/properties/action)                                     | `a2ui_action`            | `["app"]`                         |
| [`error`](../../../json/renderer_to_agent.json#/properties/error)                                       | `a2ui_error`             | `["app"]`                         |
| [`callAgentFunction`](../../../json/renderer_to_agent.json#/properties/callAgentFunction)               | `a2ui_call_function`     | `["app"]`                         |
| [`rendererFunctionResponse`](../../../json/renderer_to_agent.json#/properties/rendererFunctionResponse) | `a2ui_function_response` | `["app"]`                         |

Each of these tools MAY return follow-up A2UI v1.0 messages (`updateDataModel`, `updateComponents`, `deleteSurface`, `callRendererFunction`, `agentFunctionResponse`) in `CallToolResult.content` using the standard `EmbeddedResource` encoding.

#### `a2ui_action`

When a component triggers an `action.event`, the renderer resolves all dynamic bindings in `context` and `userMessage` and invokes `a2ui_action` with the properties of [`action`](../../../json/renderer_to_agent.json#/properties/action) as `arguments`:

- `name` (`string`, REQUIRED): Action identifier from `action.event.name`.
- `surfaceId` (`string`, REQUIRED): Originating surface ID.
- `sourceComponentId` (`string`, REQUIRED): Component ID that triggered the event.
- `timestamp` (`string`, REQUIRED): ISO 8601 (`date-time`) event timestamp.
- `context` (`object`, REQUIRED): Resolved key-value map from `action.event.context`.
- `userMessage` (`string`, OPTIONAL): Resolved human-readable description from `action.event.userMessage`.
- `metadata` (`object`, OPTIONAL): Optional renderer metadata (such as `extensions`).

Servers implementing `a2ui_action` MUST declare at least the five required fields (`name`, `surfaceId`, `sourceComponentId`, `timestamp`, `context`) in `inputSchema` so schema-validating MCP SDKs do not strip properties before handler execution.

Example `a2ui_action` `tools/call` `params`:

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
  }
}
```

#### `a2ui_error`

When a renderer encounters a schema validation failure or runtime evaluation error, the client MAY invoke `a2ui_error` with the properties of [`error`](../../../json/renderer_to_agent.json#/properties/error) so the server can log diagnostics or return a corrective A2UI update:

- **Validation errors** (`code` in `"VALIDATION_FAILED"`, `"UNALLOWED_PARENT"`, `"UNALLOWED_CHILD"`): MUST include `code`, `surfaceId`, `path` (JSON Pointer to the offending field), and `message`.
- **Generic errors** (any other `code`): MUST include `code`, `message`, and exactly one of `surfaceId` or `functionCallId`.

Example `a2ui_error` `tools/call` `params`:

```json
{
  "name": "a2ui_error",
  "arguments": {
    "code": "VALIDATION_FAILED",
    "surfaceId": "booking-surface",
    "path": "/components/0/text",
    "message": "Expected string or DynamicString for Text.text."
  }
}
```

#### Remote Function Calls (`a2ui_call_function` and `a2ui_function_response`)

In MCP integrations, server-executed operations SHOULD normally be modeled as standard MCP tools invoked via `callMcpTool`. When a cross-transport A2UI catalog instead uses [`callAgentFunction`](../../../json/renderer_to_agent.json#/properties/callAgentFunction) or [`callRendererFunction`](../../../json/agent_to_renderer.json#/$defs/CallRendererFunctionMessage):

- **Renderer → Server (`callAgentFunction`):** The client invokes `a2ui_call_function` with `arguments` matching `callAgentFunction` (`surfaceId`, `functionCallId`, `callFunction`). The server returns the correlated [`agentFunctionResponse`](../../../json/agent_to_renderer.json#/$defs/AgentFunctionResponseMessage) (`functionCallId` and `value` or `error`) inside an `application/a2ui+json` `EmbeddedResource` in `CallToolResult.content`.
- **Server → Renderer (`callRendererFunction`):** When a tool result delivers a `callRendererFunction` envelope, the renderer validates `catalogId`, `allowedCallers` (`"agentOnly"` or `"rendererOrAgent"`), and `requiresUserActivation` per the [core protocol specification](../../../docs/a2ui_protocol.md#callrendererfunction), executes the function, and sends the resulting [`rendererFunctionResponse`](../../../json/renderer_to_agent.json#/properties/rendererFunctionResponse) (`functionCallId` and `value` or `error`) to `a2ui_function_response` on the originating MCP server.

## Security Considerations

1. **Declarative-only UI and catalog enforcement:** `application/a2ui+json` payloads carry declarative component and function references, never executable JavaScript or raw HTML (unless a surface explicitly mounts a sandboxed `McpApp` component under its own double-iframe CSP rules). Renderers MUST validate all inbound envelopes against negotiated catalogs and MUST enforce `allowedCallers` and `requiresUserActivation` boundaries on every function call.
2. **Same-server resource and tool isolation:** Clients MUST resolve `_meta.ui.resourceUri` and `resource_link` URIs exclusively against the MCP server connection that produced the tool descriptor or result, and MUST block cross-server calls to `visibility: ["app"]` tools.
3. **Scoped data model exposure:** Clients MUST include `rendererDataModel` metadata only for surfaces that explicitly set `sendDataModel: true`, and MUST filter `rendererDataModel.surfaces` to surfaces created by the target MCP server so user inputs on one server's surface are never leaked to another server.
4. **Human-in-the-loop and untrusted metadata:** Following MCP `2026-07-28` security guidance, hosts MUST treat tool descriptions, annotations, and UI templates from untrusted servers as untrusted input. Hosts SHOULD enforce tool allowlists or prompt for user confirmation before surface-initiated `tools/call` requests perform state-changing or sensitive operations.
5. **Schema `$ref` and resource exhaustion bounds:** Implementations MUST NOT automatically dereference remote network `$ref` URIs when validating inline catalogs or tool schemas, and SHOULD enforce bounds on resource payload size, expression evaluation depth, and per-server template cache entries.
