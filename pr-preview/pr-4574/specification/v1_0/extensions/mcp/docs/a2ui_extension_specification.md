# A2UI MCP Extension Specification v1.0

## Overview

This specification defines the **A2UI MCP Extension**, a transport binding for carrying A2UI v1.0 messages, reusable layout templates, capability advertisements, data models, and renderer events over the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2026-07-28).

Delivering A2UI over MCP separates static presentation layouts from per-call dynamic data:

- **Layout templates (`a2ui://` resources):** MCP servers publish static component trees (`createSurface` and `updateComponents`) as MCP resources with MIME type `application/a2ui+json`. Component properties bind to JSON Pointer paths (such as `{"@path": "/title"}`) rather than hardcoded values, allowing clients to fetch and cache each template once.
- **Tool-to-resource linkage (`_meta.ui`):** Tools reference their layout template via `_meta.ui.resourceUri` on the tool descriptor (`tools/list`), on the tool result (`CallToolResult`), or on both.
- **Per-call data updates (`tools/call`):** Tool executions return lightweight `updateDataModel` messages inside an `EmbeddedResource` (`mimeType: "application/a2ui+json"`), paired with a plain `TextContent` fallback for hosts without an A2UI renderer.
- **Bidirectional interaction:** Surfaces can invoke domain MCP tools directly (for example, via `callMcpTool` in the MCP Catalog) or forward generic A2UI `action` and `error` events to dedicated `a2ui_action` and `a2ui_error` tools.

```mermaid
sequenceDiagram
  participant Client as MCP Client + A2UI Renderer
  participant Server as MCP Server

  Client->>Server: tools/call (get_recipe_a2ui)
  Server-->>Client: CallToolResult (updateDataModel + _meta.ui.resourceUri)
  opt Template not in local cache
    Client->>Server: resources/read (a2ui://recipe-card)
    Server-->>Client: TextResourceContents (createSurface + updateComponents)
  end
  Note over Client: Apply cached template (if surface is new) and updateDataModel
```

### Scope and Non-Scope

This document specifies native A2UI v1.0 transport over MCP using `application/a2ui+json`. It does not replace [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) (`ui://`, `text/html;profile=mcp-app`), which embeds sandboxed HTML iframes; an MCP host MAY support both extensions simultaneously.

### Normative Language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**, and **MAY** in this document are to be interpreted as described in RFC 2119.

## Extension Identifier and Media Type

The A2UI MCP Extension uses the following identifiers:

| Identifier               | Value                   | Purpose                                                                                                                  |
| :----------------------- | :---------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| **Extension identifier** | `org.a2ui/a2ui`         | Identifies the A2UI extension in MCP `extensions` capability maps (following MCP `2026-07-28` reverse-DNS naming rules). |
| **MIME type**            | `application/a2ui+json` | Identifies A2UI v1.0 JSON message list payloads in MCP resources and embedded tool results.                              |
| **URI scheme**           | `a2ui://`               | Identifies A2UI layout template resources and inline A2UI data resources.                                                |

Explicit extension activation is optional. Hosts and servers MAY negotiate A2UI support via capability advertisements, or hosts MAY detect `application/a2ui+json` resources and `_meta.ui` pointers directly.

## A2UI Layout Resources (`a2ui://`)

MCP servers expose reusable A2UI surface templates using standard MCP resources.

### Resource Declaration

When listed in `resources/list`, an A2UI layout resource MUST use the following fields:

- `uri` (string, required): Unique resource identifier. MUST use the `a2ui://` URI scheme (for example, `"a2ui://recipe-card"`).
- `name` (string, required): Human-readable display name for the layout resource.
- `description` (string, optional): Description of the surface layout and its purpose.
- `mimeType` (string, required): MUST be `"application/a2ui+json"`.

Servers SHOULD list A2UI layout resources in `resources/list` to support host inspection and auditing. Because layout resources are primarily discovered through tool metadata (`_meta.ui.resourceUri`), servers MAY omit tool-private layout resources from `resources/list` and `notifications/resources/list_changed`.

Example `resources/list` entry:

```json
{
  "uri": "a2ui://recipe-card",
  "name": "Recipe Card",
  "description": "Static A2UI recipe card layout template.",
  "mimeType": "application/a2ui+json"
}
```

### Resource Content

When a client invokes `resources/read` for an `a2ui://` URI, the server MUST return a `contents` array containing a `TextResourceContents` object with:

- `uri` (string, required): The requested `a2ui://` URI.
- `mimeType` (string, required): MUST be `"application/a2ui+json"`.
- `text` (string, required): A UTF-8 JSON-serialized array of A2UI messages that MUST validate against the [Agent-to-Renderer Message List Schema](../../../json/agent_to_renderer_list.json).

Layout templates SHOULD contain `createSurface` and `updateComponents` messages whose component properties use data bindings (`{"@path": "..."}`) rather than literal values so the template can be cached and populated across multiple tool calls.

Example `resources/read` response:

```json
{
  "contents": [
    {
      "uri": "a2ui://recipe-card",
      "mimeType": "application/a2ui+json",
      "text": "[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"recipe-card\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\"}},{\"version\":\"1.0\",\"updateComponents\":{\"surfaceId\":\"recipe-card\",\"components\":[{\"id\":\"root\",\"component\":\"Card\",\"child\":\"main_column\"},{\"id\":\"main_column\",\"component\":\"Column\",\"children\":[\"recipe_title\",\"cook_time\"]},{\"id\":\"recipe_title\",\"component\":\"Text\",\"text\":{\"@path\":\"/title\"}},{\"id\":\"cook_time\",\"component\":\"Text\",\"text\":{\"@path\":\"/cookTime\"},\"variant\":\"caption\"}]}}]"
    }
  ]
}
```

## Tool-to-Resource Linkage (`_meta.ui`)

Tools associate themselves with A2UI layout templates through the `_meta.ui` object on the tool descriptor (`tools/list`), on the `CallToolResult` (`tools/call`), or on both.

```typescript
interface A2uiToolMeta {
  /**
   * URI (or ordered list of URIs) of the `a2ui://` template resource(s)
   * used to render results of this tool.
   */
  resourceUri?: string | string[];

  /**
   * MIME type of the referenced UI resource.
   * SHOULD be "application/a2ui+json" for A2UI templates.
   */
  mimeType?: string;
}
```

### Linkage Rules

- **Tool descriptor (`tools/list`):** Declaring `_meta.ui.resourceUri` on a tool descriptor allows hosts to discover, audit, and optionally prefetch the layout template before the tool is invoked.
- **Tool result (`CallToolResult`):** Declaring `_meta.ui.resourceUri` on a `CallToolResult` allows a tool to select a layout dynamically at runtime.
- **Override precedence:** When `CallToolResult._meta.ui.resourceUri` is present, its URI(s) MUST replace any default `resourceUri` declared on the tool descriptor in `tools/list`, rather than appending to them.
- **Disambiguation:** Servers SHOULD set `_meta.ui.mimeType` to `"application/a2ui+json"` so hosts that support multiple UI extensions (such as MCP Apps with `text/html;profile=mcp-app`) can route the resource without inspecting its contents first.
- **Resource availability:** Every URI referenced in `_meta.ui.resourceUri` MUST be readable via `resources/read` on the same MCP server connection.

Example `tools/list` entry:

```json
{
  "name": "get_recipe_a2ui",
  "title": "Get Recipe A2UI",
  "description": "Returns recipe data and links to the recipe-card template.",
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
      "mimeType": "application/a2ui+json"
    }
  }
}
```

## Tool Result Encoding (`tools/call`)

When a tool executes, it returns per-call A2UI messages inside `CallToolResult.content` as an MCP `EmbeddedResource` (`type: "resource"`).

### Inline A2UI Resource Format

An inline A2UI content item MUST have:

- `type`: `"resource"`
- `resource.uri`: An `a2ui://` URI identifying the payload (for example, `"a2ui://recipe-card/data"`).
- `resource.mimeType`: `"application/a2ui+json"`.
- `resource.text`: A UTF-8 JSON-serialized array of A2UI messages that MUST validate against the [Agent-to-Renderer Message List Schema](../../../json/agent_to_renderer_list.json).

When paired with a layout template via `_meta.ui.resourceUri`, the inline array typically contains one or more `updateDataModel` messages targeting the template's `surfaceId`. A tool MAY also return self-contained `createSurface`, `updateComponents`, and `updateDataModel` messages inline without referencing an external template resource.

### Graceful Degradation

Servers SHOULD include at least one `TextContent` item (`type: "text"`) in `CallToolResult.content` alongside any A2UI `EmbeddedResource`. Hosts that do not support A2UI ignore the `application/a2ui+json` resource and present the text summary instead.

### LLM Context Visibility (`annotations.audience`)

When an LLM host orchestrates MCP tool calls, servers MAY attach standard MCP resource `annotations.audience` to an A2UI `EmbeddedResource` to control whether the raw A2UI JSON enters the model's conversation context:

| `annotations.audience` | Host behavior                                                                                                                                                    |
| :--------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(omitted)_            | Visible to both the user's A2UI renderer and the LLM.                                                                                                            |
| `["user"]`             | Rendered for the user and excluded from the LLM context window. RECOMMENDED for presentation-only payloads when a `TextContent` summary is provided for the LLM. |
| `["assistant"]`        | Passed to the LLM for follow-up reasoning without rendering on the client.                                                                                       |

Example `CallToolResult`:

```json
{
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
```

## Client Hydration, Caching, and Processing Rules

When an A2UI-capable MCP client receives a `CallToolResult`, it MUST follow these hydration and processing rules:

1. **Resolve template URIs:** Determine the effective `_meta.ui.resourceUri` list, using `CallToolResult._meta.ui` if present and otherwise falling back to the tool's `tools/list` descriptor.
2. **Fetch and cache templates:** For each referenced URI, look up the decoded A2UI messages in the client's local cache. On a cache miss, fetch the resource from the same MCP server via `resources/read`, decode all `application/a2ui+json` content items, and cache them by URI. Clients MAY prefetch declared templates after `tools/list`.
3. **Avoid recreating live surfaces:** Before applying a cached template's messages, check whether its `createSurface.surfaceId` is already active in the renderer. If the surface is already live, the client MUST skip reapplying the template's initialization messages rather than recreating the surface.
4. **Apply inline messages:** Extract and decode every `EmbeddedResource` item in `CallToolResult.content` with `mimeType: "application/a2ui+json"` (and `annotations.audience` not excluding `"user"`) and apply those messages in order after any template initialization.

### Sequential Processing and Error Handling

- **Non-transactional lists:** Each A2UI message array (whether from `resources/read` or an inline `EmbeddedResource`) is NOT a transactional unit. Receivers MUST process messages in the array sequentially.
- **Individual message failures:** If a single message in a valid JSON array fails schema validation or application (for example, an invalid component reference), the receiver SHOULD log or report the error (via `a2ui_error` when configured) and MUST continue processing the remaining messages in the array.
- **Malformed JSON payloads:** If a resource declares `mimeType: "application/a2ui+json"` but its `text` field is not valid JSON or not a JSON array, the client MUST treat the resource as failed and MUST NOT apply partial state.
- **Batched repainting:** To prevent intermediate states from flickering, renderers SHOULD defer repainting the UI until all messages in the list have been processed.

## Capability Negotiation

When an MCP server supports multiple A2UI catalogs or protocol versions, clients and servers exchange capabilities using the standard A2UI v1.0 schemas:

- **Renderer capabilities:** MUST validate against the [Renderer Capabilities Schema](../../../json/renderer_capabilities.json).
- **Agent (server) capabilities:** MUST validate against the [Agent Capabilities Schema](../../../json/agent_capabilities.json).

### Capability Scoping

- **Per-request capabilities** (carried in `params._meta`) are scoped to that request's turn. On a stateless server, omitting renderer capabilities for a version means the client offers no A2UI support for that turn.
- **Session-level capabilities** (carried in the legacy `initialize` handshake) are scoped to the lifetime of the MCP session.

### Modern MCP (`2026-07-28` and later)

In MCP `2026-07-28` and later, protocol capabilities are exchanged via `server/discover` and per-request `_meta` metadata using the `extensions` capability map.

**Client-to-server (`params._meta`):** Clients advertise A2UI renderer capabilities under `io.modelcontextprotocol/clientCapabilities.extensions["org.a2ui/a2ui"]`:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-123",
  "params": {
    "name": "generate_report",
    "arguments": {"date": "2026-07-28"},
    "_meta": {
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

**Server-to-client (`server/discover`):** Servers MAY advertise their A2UI capabilities in the `server/discover` result under `capabilities.extensions["org.a2ui/a2ui"]`:

```json
{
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
  }
}
```

### Legacy Handshake and Stateless Per-Call Metadata (`2025-11-25` and earlier)

For MCP `2025-11-25` and earlier—or dual-era implementations—clients advertise renderer capabilities using the `a2ui` namespace:

- **Stateful sessions (`initialize`):** Declare `params.capabilities.a2ui.rendererCapabilities` once during the `initialize` handshake. The server stores these capabilities for the session lifetime.

```json
{
  "jsonrpc": "2.0",
  "method": "initialize",
  "id": "init-123",
  "params": {
    "protocolVersion": "2025-11-25",
    "clientInfo": {
      "name": "a2ui-enabled-client",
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

- **Stateless servers (`tools/call`):** When an HTTP MCP server does not retain session state, pass the same `rendererCapabilities` object in `params._meta.a2ui.rendererCapabilities` on individual `tools/call` requests:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-123",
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

## Data Model Synchronization (`rendererDataModel`)

When a surface enables Data Model Sync (`sendDataModel: true` on `createSurface`), the client MUST attach the current renderer data model to subsequent `tools/call` requests sent to that server under `params._meta.a2ui.rendererDataModel`.

The value of `params._meta.a2ui.rendererDataModel` MUST validate against the [Renderer Data Model Schema](../../../json/renderer_data_model.json).

Example `tools/call` with synchronized data model:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-456",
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
      "a2ui": {
        "rendererDataModel": {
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
}
```

## Renderer-to-Server Interaction

A2UI surfaces rendered over MCP support two interaction patterns, which MAY be used independently or together.

### Direct Domain Tool Calls

Components can invoke server-exposed domain tools directly via `functionCall` using the MCP Catalog (`https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`), where `@call: "callMcpTool"` dispatches a `tools/call` request with resolved data-bound arguments and feeds any returned A2UI resources back into the renderer.

### Generic Event and Error Forwarding Tools

When MCP serves as the sole bidirectional A2UI transport (without a separate A2A or AG-UI channel), servers MAY expose dedicated `a2ui_action` and `a2ui_error` tools to receive renderer-to-agent messages defined in [`renderer_to_agent.json`](../../../json/renderer_to_agent.json).

#### `a2ui_action`

When a component emits an A2UI `action` event, the client resolves all data bindings in `action.event.context` and invokes the server's `a2ui_action` tool with the fields of the [`action`](../../../json/renderer_to_agent.json) object as `arguments`:

- `name` (string, required): The action name from `action.event.name`.
- `surfaceId` (string, required): The originating surface ID.
- `sourceComponentId` (string, required): The component ID that triggered the action.
- `timestamp` (string, required): ISO 8601 timestamp of when the event occurred.
- `context` (object, required): Resolved key-value map from `action.event.context`.
- `userMessage` (string, optional): Resolved human-readable description from `action.event.userMessage`.
- `metadata` (object, optional): Optional renderer metadata (such as `extensions`).

Servers implementing `a2ui_action` MUST declare at least the five required parameters (`name`, `surfaceId`, `sourceComponentId`, `timestamp`, `context`) in the tool's `inputSchema` so schema-validating MCP SDKs do not strip fields. The tool's `CallToolResult` MAY return updated A2UI messages (via `EmbeddedResource` and optional `_meta.ui`) and/or `TextContent`.

Example `a2ui_action` request:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-456",
  "params": {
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
}
```

#### `a2ui_error`

When a renderer encounters an inbound validation error or runtime expression error, the client MAY forward the fields of the [`error`](../../../json/renderer_to_agent.json) object to the server's `a2ui_error` tool so the server can log the failure or return a corrective A2UI payload:

- `code` (string, required): Machine-readable error code (for example, `"VALIDATION_FAILED"`, `"UNALLOWED_PARENT"`, `"UNALLOWED_CHILD"`, or a generic error code).
- `message` (string, required): Short human-readable error description.
- `surfaceId` (string, conditional): Originating surface ID (required for validation errors and surface-scoped generic errors).
- `path` (string, conditional): JSON Pointer to the invalid field (required for validation errors).
- `functionCallId` (string, conditional): Invocation ID for function-scoped generic errors.

Example `a2ui_error` request:

```json
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "id": "call-789",
  "params": {
    "name": "a2ui_error",
    "arguments": {
      "code": "VALIDATION_FAILED",
      "surfaceId": "booking-surface",
      "path": "/components/0/text",
      "message": "Expected string or DynamicString for Text.text."
    }
  }
}
```

## Security Considerations

- **Declarative-only UI:** A2UI payloads contain only declarative JSON references to components and functions in negotiated catalogs, not executable JavaScript or arbitrary HTML. Renderers MUST validate inbound payloads against their supported catalogs and reject unrecognized components or unauthorized function calls.
- **Same-server resource isolation:** Clients MUST fetch `_meta.ui.resourceUri` templates only from the MCP server connection that returned the tool descriptor or tool result. Cross-server URI resolution MUST NOT be performed implicitly.
- **Scoped data model exposure:** Clients MUST include `params._meta.a2ui.rendererDataModel` only for surfaces that explicitly enabled `sendDataModel: true`, and MUST scope the `surfaces` map to surfaces owned by the target MCP server so state from one server is not leaked to another.
- **Payload validation:** Servers SHOULD validate static templates and generated tool payloads against the target A2UI catalog schema before serving them to clients.
