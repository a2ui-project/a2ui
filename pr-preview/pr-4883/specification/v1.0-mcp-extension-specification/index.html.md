# v1.0 MCP Extension

> A2UI v1.0 extension specification for the Model Context Protocol (MCP).

Canonical URL: https://a2ui.org/specification/v1.0-mcp-extension-specification/

## Overview

This specification defines the **A2UI MCP Extension** (`org.a2ui/ui`), a
third-party [Model Context Protocol (MCP)](https://modelcontextprotocol.io/extensions/overview)
extension for carrying declarative [A2UI v1.0](/docs/a2ui_protocol.md)
user interfaces over [MCP `2026-07-28`](https://modelcontextprotocol.io/specification/2026-07-28).

A2UI payloads stay transport-agnostic: an MCP server emits standard A2UI v1.0
messages inline inside tool results, and the MCP host handles capability
negotiation, context isolation, surface lifecycle, and translating user
`action.event` interactions into MCP tool calls or host chat turns.

1. **Stateless capability negotiation (`org.a2ui/ui`):** Hosts advertise A2UI
   support and supported catalog IDs on every request via
   `params._meta["io.modelcontextprotocol/clientCapabilities"]`. Servers
   optionally advertise catalog support upfront in `server/discover`.
2. **Inline tool-result payloads (`application/a2ui+json`):** When a compatible
   catalog matches, tools return a self-contained A2UI v1.0 message array inside
   an inline `EmbeddedResource` (`a2ui://...`) in `CallToolResult.content[]`,
   paired with a concise `TextContent` summary. No `resources/read` round-trip
   is required.
3. **Stateless single-surface cards:** Each UI-producing tool call owns one
   isolated surface scoped by the host to
   `(UI session, MCP server, tool call)`. Servers do not track cross-turn
   surface IDs.
4. **Transport-level `action.event` routing:** Components author pure A2UI
   `action.event` payloads with no MCP-specific functions in the UI tree. Hosts
   route matched `"app"`-visible MCP tools to `tools/call`, route unmatched
   events carrying `userMessage` to a host chat turn, and fail closed on
   unmatched events without `userMessage`.

```mermaid
sequenceDiagram
  participant Host as MCP Host + A2UI Renderer
  participant Server as MCP Server

  opt Connection-time discovery
    Host->>Server: server/discover
    Server-->>Host: capabilities.extensions["org.a2ui/ui"]
  end

  Host->>Server: tools/call (_meta.clientCapabilities.extensions["org.a2ui/ui"])
  alt Compatible catalog matched (Tier 1)
    Server-->>Host: CallToolResult (TextContent + a2ui:// EmbeddedResource)
    Note over Host: Exclude A2UI from LLM prompt;<br/>render single-surface card
  else MCP Apps fallback (Tier 2) or Text only (Tier 3)
    Server-->>Host: CallToolResult (TextContent [+ structuredContent])
  end

  Note over Host: User triggers action.event
  alt Matches "app"-visible tool (name or handlesEvents)
    Host->>Server: tools/call (arguments = event.context, _meta = action + rendererDataModel)
    Server-->>Host: updateDataModel / replacement createSurface [+ _meta.userMessage]
  else Unmatched + userMessage present
    Note over Host: Post user-attributed host chat turn
  else Unmatched + no userMessage
    Note over Host: Fail closed (unhandled action)
  end
```

### Normative language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**,
**SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in this
document are to be interpreted as described in
[RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119) and
[RFC 8174](https://datatracker.ietf.org/doc/html/rfc8174).

## Architecture and scope

### Protocol roles

An A2UI-over-MCP deployment involves three logical roles:

1. **MCP Server:** Exposes domain tools and `"app"`-visible UI callback tools.
   Inspects per-request client capabilities, emits inline A2UI v1.0 payloads
   when a compatible catalog matches, and degrades gracefully when it does not.
2. **MCP Host / Client:** Manages JSON-RPC transport to one or more MCP
   servers, attaches per-request capability and data-model `_meta` fields,
   excludes UI-only A2UI blocks from language model prompts, enforces
   per-`(UI session, MCP server, tool call)` isolation, and routes user
   interactions under host security policy.
3. **A2UI Renderer:** Validates inbound A2UI v1.0 messages against the
   renderer's supported catalogs, manages component trees and local data
   models, renders native host-themed UI, and dispatches `action.event`
   interactions back to the host.

### Relationship to adjacent specifications

A2UI over MCP complements, and can coexist on the same host with, adjacent MCP
and A2UI specifications:

| Specification                                                            | Identifier / media type                                             | Scope                                                                                                                                                  |
| :----------------------------------------------------------------------- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A2UI MCP Extension** _(this document)_                                 | `org.a2ui/ui`, `a2ui://`, `application/a2ui+json`                   | Carries declarative A2UI v1.0 message lists inline in MCP tool results for native host rendering.                                                      |
| **[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)** | `io.modelcontextprotocol/ui`, `ui://`, `text/html;profile=mcp-app`  | Delivers sandboxed HTML documents rendered inside a double-iframe container over `postMessage` JSON-RPC.                                               |
| **[A2UI MCP Catalog](/catalogs/mcp/v1/catalog.json)**      | `https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`     | Defines client-side MCP helpers (`callMcpTool`) and the `McpApp` iframe component for A2UI apps acting as MCP clients. Not required by this extension. |
| **[A2UI A2A Extension](/a2a/docs/a2ui_extension_specification.md)** | `https://a2ui.org/a2a-extension/a2ui/v1.0`, `application/a2ui+json` | Carries A2UI v1.0 message lists inside Agent-to-Agent (`DataPart`) envelopes and message metadata.                                                     |

## Identifiers, URI scheme, and media type

This extension reserves the following protocol identifiers following
[MCP Extensions Overview](https://modelcontextprotocol.io/extensions/overview)
reverse-DNS conventions:

| Artifact                 | Value                                                          | Purpose                                                                                                                               |
| :----------------------- | :------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| **Extension identifier** | `org.a2ui/ui`                                                  | Identifies this extension in MCP `extensions` capability maps.                                                                        |
| **Vendor `_meta` keys**  | `org.a2ui/ui`, `org.a2ui/action`, `org.a2ui/rendererDataModel` | Carries tool event-alias declarations, result diagnostics and follow-up `userMessage`, action metadata, and synchronized data models. |
| **Media type**           | `application/a2ui+json`                                        | Identifies UTF-8 JSON-serialized A2UI message arrays in inline `EmbeddedResource` tool results.                                       |
| **URI scheme**           | `a2ui://`                                                      | Logical identifier scheme for inline A2UI `EmbeddedResource` items.                                                                   |

### URI syntax

Every inline A2UI `EmbeddedResource.resource.uri` MUST conform to
[RFC 3986](https://datatracker.ietf.org/doc/html/rfc3986) and use the `a2ui://`
scheme (for example, `a2ui://loans/offers` or `a2ui://billing/invoice`).
`a2ui://` URIs are logical resource identifiers, not network endpoints, and
hosts MUST NOT fetch them via external HTTP requests.

### Media type matching

Producers MUST emit the exact string `"application/a2ui+json"` (with no
parameters). Receivers SHOULD match the media type essence
(`application/a2ui+json`) case-insensitively and ignore optional parameters
such as `; charset=utf-8`. Legacy strings such as `application/json+a2ui` and
`application/vnd.a2ui+json` are deprecated for producers; receivers MAY accept
them during migration.

## Capability negotiation

Extensions in MCP are opt-in and disabled by default unless explicitly
negotiated. This specification uses stateless per-request capability
advertisement so every request is self-contained behind load balancers and
stateless HTTP proxies.

### Client capabilities (per-request `_meta`)

A2UI-capable hosts MUST advertise support on every MCP request inside
`params._meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/ui"]`:

```typescript
interface A2uiClientExtensionSettings {
  /** Supported A2UI media types. MUST include "application/a2ui+json". */
  mimeTypes: string[];
  /**
   * Version-keyed renderer capabilities validating against
   * `renderer_capabilities.json`.
   */
  rendererCapabilities: RendererCapabilities;
}
```

`rendererCapabilities` MUST validate against
[`renderer_capabilities.json`](/json/renderer_capabilities.json),
carrying `"1.0"` with `supportedCatalogIds` (ordered by renderer preference,
preferred first) and optional `inlineCatalogs`. Hosts running on MCP
`2025-11-25` SDKs SHOULD attach the same
`params._meta["io.modelcontextprotocol/clientCapabilities"]` object on each
`tools/call` request so servers maintain a single stateless code path without
relying on `initialize`.

Example `tools/call` request carrying `org.a2ui/ui` client capabilities:

```json
{
  "jsonrpc": "2.0",
  "id": "call-1",
  "method": "tools/call",
  "params": {
    "name": "list_offers",
    "arguments": {"amount": 15000},
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": {
        "name": "example-host",
        "version": "1.0.0"
      },
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": {
          "org.a2ui/ui": {
            "mimeTypes": ["application/a2ui+json"],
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
  }
}
```

### Server discovery (`server/discover`)

Servers SHOULD advertise A2UI support under `"org.a2ui/ui"` inside
`DiscoverResult.capabilities.extensions` so hosts can detect catalog
compatibility at connection time before any user query runs:

```typescript
interface A2uiServerExtensionSettings {
  /**
   * Version-keyed agent capabilities validating against
   * `agent_capabilities.json` (`supportedCatalogIds`,
   * `acceptsInlineCatalogs`).
   */
  agentCapabilities?: AgentCapabilities;
  /**
   * Optional subset of catalog IDs that a host MUST all support together
   * before this server can emit native A2UI. Catalog IDs present in
   * `agentCapabilities["1.0"].supportedCatalogIds` but omitted here are
   * optional enhancements (supporting composite catalogs).
   */
  requiredCatalogIds?: string[];
}
```

Example `server/discover` response:

```json
{
  "jsonrpc": "2.0",
  "id": "discover-1",
  "result": {
    "resultType": "complete",
    "supportedVersions": ["2026-07-28"],
    "capabilities": {
      "tools": {},
      "extensions": {
        "org.a2ui/ui": {
          "agentCapabilities": {
            "1.0": {
              "supportedCatalogIds": [
                "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
              ],
              "acceptsInlineCatalogs": false
            }
          },
          "requiredCatalogIds": ["https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"]
        }
      }
    },
    "_meta": {
      "io.modelcontextprotocol/serverInfo": {
        "name": "example-server",
        "version": "1.0.0"
      }
    },
    "ttlMs": 3600000,
    "cacheScope": "public"
  }
}
```

### Catalog-agnostic transport and negotiation rules

This extension is catalog-agnostic in v1: it does not mandate a single baseline
catalog at the transport layer. Native rendering occurs whenever the host's
advertised `supportedCatalogIds` satisfy the catalogs used by the server's
surface, or when the server declares `acceptsInlineCatalogs: true` and
generates UI against a host-supplied catalog in `inlineCatalogs`.

1. **Per-request scoping:** Capabilities carried in `params._meta` apply only
   to that request.
2. **Pre-render catalog gate:** Servers MUST NOT emit `application/a2ui+json`
   messages referencing any `catalogId` that is absent from the client's
   advertised `"1.0"` `supportedCatalogIds` (or `inlineCatalogs` when
   supported).

### Fallback and degradation rules

1. **Domain tools (`visibility` includes `"model"`):** If the client omits
   `extensions["org.a2ui/ui"]`, omits `"application/a2ui+json"` from
   `mimeTypes`, or lacks a compatible catalog, the server MUST NOT fail the
   tool call with a JSON-RPC error or `isError: true`. Instead, the server MUST
   omit `application/a2ui+json` payloads and fall back to Tier 2 (an MCP App if
   `io.modelcontextprotocol/ui` was negotiated; see
   [Coexistence with MCP Apps](#coexistence-with-mcp-apps)) or Tier 3 (plain
   `TextContent` and/or `structuredContent`).
2. **Non-fatal developer diagnostics:** When the client advertised
   `org.a2ui/ui` but lacked a catalog required by the tool, the server SHOULD
   attach a diagnostic object under
   `CallToolResult._meta["org.a2ui/ui"].diagnostic` so developers can identify
   catalog mismatches immediately without breaking end users:

```typescript
interface A2uiDiagnostic {
  code: 'UNSUPPORTED_CATALOG' | 'UNSUPPORTED_VERSION' | 'INVALID_CAPABILITIES';
  message: string;
  requiredCatalogIds?: string[];
  offeredCatalogIds?: string[];
}
```

3. **UI-only callback tools (`visibility: ["app"]`):** Because non-A2UI hosts
   do not enforce `"app"`-only visibility, servers MAY reject calls to
   `visibility: ["app"]` tools that advertise neither `org.a2ui/ui` nor
   `io.modelcontextprotocol/ui`. On MCP `2026-07-28`, servers SHOULD return
   JSON-RPC `-32021` (`MissingRequiredClientCapabilityError`) with
   `error.data.requiredCapabilities`; on legacy MCP `2025-11-25`, servers MUST
   NOT emit `-32021` and SHOULD return `CallToolResult` with `isError: true`.

## Tool result encoding (`tools/call`)

When a tool completes (`resultType: "complete"`, or omitted on MCP `2025-11-25`)
and a compatible catalog matched, the server delivers A2UI messages inline
inside `CallToolResult.content[]`.

### Inline `EmbeddedResource` payload

Servers MUST encode A2UI messages as an MCP `EmbeddedResource` item
(`type: "resource"`) in `CallToolResult.content[]`:

1. `type` (`string`, REQUIRED): MUST be `"resource"`.
2. `resource.uri` (`string`, REQUIRED): An `a2ui://` URI identifying the inline
   payload (for example, `"a2ui://offers/list"`).
3. `resource.mimeType` (`string`, REQUIRED): MUST be `"application/a2ui+json"`.
4. `resource.text` (`string`, REQUIRED): A UTF-8 JSON-serialized array of A2UI
   v1.0 messages validating against
   [`agent_to_renderer_list.json`](/json/agent_to_renderer_list.json).
   Servers MUST provide A2UI JSON in `text` (`TextResourceContents`), not
   binary `blob`.
5. `annotations` (`Annotations`, RECOMMENDED): Set `"audience": ["user"]` as an
   advisory hint alongside the normative isolation rules below.

On initial tool calls, the message array SHOULD be self-contained, beginning
with [`createSurface`](/json/agent_to_renderer.json#/$defs/CreateSurfaceMessage)
using inline `components` and `dataModel` (or `createSurface` followed by
`updateComponents` and `updateDataModel` in the same array). No
`resources/read` call is required.

Servers SHOULD also include at least one `TextContent` item (`type: "text"`) in
`CallToolResult.content[]` summarizing the result for the host language model
and non-UI fallback. Servers MAY populate `CallToolResult.structuredContent`
with domain data or summaries without interfering with A2UI rendering.

Example `tools/call` response:

```json
{
  "jsonrpc": "2.0",
  "id": "call-1",
  "result": {
    "resultType": "complete",
    "content": [
      {
        "type": "text",
        "text": "Found 6 prequalified offers up to $15,000."
      },
      {
        "type": "resource",
        "resource": {
          "uri": "a2ui://offers/list",
          "mimeType": "application/a2ui+json",
          "text": "[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"offers\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\",\"components\":[{\"id\":\"root\",\"component\":\"Text\",\"text\":{\"@path\":\"/summary\"}}],\"dataModel\":{\"summary\":\"6 offers available\"}}}]"
        },
        "annotations": {
          "audience": ["user"]
        }
      }
    ]
  }
}
```

### LLM context isolation

To keep declarative UI JSON out of language model prompts:

1. **Negotiation gate:** Servers MUST ONLY emit `application/a2ui+json`
   `EmbeddedResource` items when the client negotiated `org.a2ui/ui`. Non-A2UI
   hosts therefore do not receive raw UI JSON in `content[]`.
2. **Host filtering:** Compliant `org.a2ui/ui` hosts MUST exclude
   `application/a2ui+json` `EmbeddedResource` items from the language model
   prompt context, forwarding only `TextContent` (and domain
   `structuredContent`, per host policy) to the model.

### Envelope processing rules

1. **Allowed messages:** Tool results in this v1.0 binding carry declarative
   surface messages (`createSurface`, `updateComponents`, `updateDataModel`,
   `deleteSurface`), each with `"version": "1.0"`. Hosts MUST ignore or reject
   unsupported envelope types per renderer security policy.
2. **Sequential execution:** A message array is not a transactional unit;
   atomicity applies per individual message. Renderers MUST process messages in
   array order so earlier mutations take effect before later ones.
3. **Malformed JSON rejection:** If an `application/a2ui+json` item contains
   invalid JSON or fails top-level array parsing, the host MUST fail hydration
   for that block without rendering partial content.
4. **Per-message error isolation:** If an individual message in a syntactically
   valid array fails schema or topology validation, the renderer SHOULD log the
   error and continue processing remaining valid messages (or reject the batch
   fail-closed when host security policy requires it).
5. **Batched repainting:** Renderers SHOULD defer repainting until all messages
   in the tool result have been processed.
6. **Multi-round-trip elicitation (`resultType: "input_required"`):** On MCP
   `2026-07-28`, UI rendering runs only on completed results
   (`resultType: "complete"` or omitted). Hosts MUST NOT render A2UI payloads
   from `input_required` responses.

## Stateless single-surface lifecycle

MCP servers are typically stateless and cannot track client-side surface IDs
across turns or multiplexed conversations.

### Surface ownership and isolation

Each UI-producing tool call owns a single isolated surface container scoped by
the host to `(UI session, MCP server, tool call instance)`:

1. Hosts managing multiple conversations, tabs, or MCP servers MUST isolate
   surface state (either by using a dedicated `MessageProcessor` instance per
   card or by internally namespacing `surfaceId` per
   `(UI session, MCP server, tool call instance)`).
2. Two servers, or two tool calls to the same server, using the same static
   UAX #31 `surfaceId` (such as `"main"`) MUST NOT collide.
3. A callback response from one card MUST NOT mutate or delete a surface owned
   by a different card, session, or server.

### In-place updates and screen replacement

Servers do not need to manage cross-turn surface IDs:

1. **Initial render:** The tool call returns a message array initializing one
   surface (starting with `createSurface`).
2. **In-place incremental update:** During an interactive callback from an
   active card, a server MAY return `updateDataModel` and/or `updateComponents`
   targeting the active surface (matching the incoming
   `params._meta["org.a2ui/action"].surfaceId`, or applying to the card's sole
   active surface).
3. **Stateless screen replacement:** During an interactive callback, a server
   MAY replace the card's screen by returning a fresh `[createSurface(...)]`
   directly (with the same or a new `surfaceId`) or by returning
   `[deleteSurface(oldId), createSurface(newId)]`. When a callback response for
   an active card contains `createSurface`, the host MUST atomically replace
   the card's mounted surface with the new surface rather than failing with a
   duplicate-surface integrity error.

## Interaction model (`action.event` routing)

To keep A2UI payloads transport-agnostic, interactive components use standard
A2UI v1.0 `action.event` (`{ name, context, userMessage? }`) with no
MCP-specific functions or catalog IDs inside component JSON.

Example component button:

```json
{
  "id": "confirm_button",
  "component": "Button",
  "child": "confirm_label",
  "action": {
    "event": {
      "name": "update_loan_profile",
      "context": {
        "loanAmount": {"@path": "/form/loanAmount"},
        "annualIncome": {"@path": "/form/annualIncome"}
      }
    }
  }
}
```

### Tool visibility and event aliasing (`tools/list`)

1. **Tool visibility (`Tool._meta.ui.visibility`):** Aligned with MCP Apps,
   servers declare `Tool._meta.ui.visibility` as a non-empty subset of
   `["model", "app"]` (defaulting to `["model", "app"]` when omitted):
   - Hosts MUST omit tools whose `visibility` excludes `"model"` (such as
     `visibility: ["app"]`) from the tool list shown to language models.
   - Hosts MUST reject UI-originated calls targeting tools whose `visibility`
     excludes `"app"` (such as `visibility: ["model"]`).
2. **Optional many-to-one event aliasing (`handlesEvents`):** When a single MCP
   tool handles several distinct A2UI event names, the server MAY declare
   `Tool._meta["org.a2ui/ui"].handlesEvents` on its `tools/list` descriptor:

```typescript
interface A2uiToolMeta {
  /**
   * Optional list of A2UI `action.event.name` values routed to this tool in
   * addition to the tool's own `name`. Applies only when the tool's
   * `visibility` includes `"app"`.
   */
  handlesEvents?: string[];
}
```

A server MUST NOT declare the same event name in `handlesEvents` on more
than one `"app"`-visible tool (or colliding with another `"app"`-visible
tool's `name`). If a collision occurs, the host MUST fail closed for that
event name and log a diagnostic.

Example `tools/list` descriptor for an `"app"`-only callback tool:

```json
{
  "name": "get_lender_reviews",
  "description": "Loads, sorts, or paginates lender reviews for an active card.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "lenderId": {"type": "string"},
      "sort": {"type": "string"}
    },
    "required": ["lenderId"]
  },
  "annotations": {
    "readOnlyHint": true
  },
  "_meta": {
    "ui": {
      "visibility": ["app"]
    },
    "org.a2ui/ui": {
      "handlesEvents": ["open_offer_details", "sort_reviews", "load_more_reviews"]
    }
  }
}
```

### Deterministic routing rules

When a user triggers `action.event` on an active card, the renderer resolves
all dynamic bindings in `context` and optional `userMessage`, and the host
executes the following steps in order:

1. **Match an `"app"`-visible MCP tool on the owning server:** Check whether
   `event.name` matches an `"app"`-visible tool on the card's owning MCP server
   by exact tool `name`, or (if no exact name matches) by `handlesEvents`.
   Enforce the host's tool allowlist and write-confirmation policy (for
   example, prompting the user when `ToolAnnotations.readOnlyHint` is absent
   or `false`), then invoke `tools/call` on the owning server using the fields
   below and apply any returned A2UI updates to the originating card (see
   [Stateless single-surface lifecycle](#stateless-single-surface-lifecycle)).

| `tools/call` field                                           | Value                                                                                                                        |
| :----------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `params.name`                                                | Matched MCP tool name.                                                                                                       |
| `params.arguments`                                           | Resolved `event.context` object (or `{}` when omitted).                                                                      |
| `params._meta["io.modelcontextprotocol/clientCapabilities"]` | Current host capabilities (required on every request).                                                                       |
| `params._meta["org.a2ui/action"]`                            | `{name, surfaceId, sourceComponentId, timestamp, metadata?}` so `handlesEvents` tools can inspect the original event `name`. |
| `params._meta["org.a2ui/rendererDataModel"]`                 | Scoped surface data model when `sendDataModel: true` (see [Data model synchronization](#data-model-synchronization)).        |

2. **Direct host chat turn (no tool match, `userMessage` present):** If no
   `"app"`-visible tool matches `event.name` and `event.userMessage` is a
   non-empty string, the host starts a user-attributed conversational turn
   displaying `event.userMessage` in chat history and passing the structured
   action (`name`, `context`) plus the surface's data model (when
   `sendDataModel: true`) to the host agent, subject to host confirmation and
   user-activation policy.
3. **Fail closed (no tool match, no `userMessage`):** If no `"app"`-visible
   tool matches `event.name` and `event.userMessage` is absent or empty, the
   host MUST fail closed locally with an unhandled-action diagnostic and MUST
   NOT forward the event to another MCP server or leak it into the host chat
   prompt.

### Server-validated host chat turns (`CallToolResult._meta`)

When an interaction requires server-side validation or persistence before
continuing the host conversation (for example, submitting selections on a
multi-step card), the matched tool MAY return a follow-up chat turn in
`CallToolResult._meta["org.a2ui/ui"]`:

```typescript
interface A2uiResultMeta {
  /**
   * Optional user-attributed follow-up chat message to post to the host
   * conversation after applying any A2UI updates in this response.
   */
  userMessage?: {
    text: string;
  };
  /**
   * Optional non-fatal developer diagnostic emitted when capability
   * negotiation fell back from native A2UI.
   */
  diagnostic?: A2uiDiagnostic;
}
```

When `CallToolResult._meta["org.a2ui/ui"].userMessage.text` is present on a
completed, non-error callback response (initiated by an active user action):

1. The host MUST sanitize `text` (stripping unsafe control and bidirectional
   formatting characters while preserving normal whitespace) and enforce a host
   byte-length limit (4,096 UTF-8 bytes RECOMMENDED).
2. The host applies any returned A2UI updates to the card first, then posts the
   sanitized text as a user-attributed turn in the host conversation (attaching
   the surface's data model to host model context when `sendDataModel: true`),
   subject to host confirmation policy.

## Data model synchronization

When an active card's surface sets `sendDataModel: true` on `createSurface`,
the host MUST attach the surface's current data model to subsequent `tools/call`
requests sent from that card to its owning MCP server in
`params._meta["org.a2ui/rendererDataModel"]`.

The payload MUST validate against
[`renderer_data_model.json`](/json/renderer_data_model.json) and MUST
contain only the active surface belonging to that `(UI session, MCP server,
tool call instance)` card. Hosts MUST NOT attach `rendererDataModel` inside
`params.arguments` (preserving strict MCP tool `inputSchema` validation and
preventing form metadata from distorting argument-based confirmation checks)
and MUST NOT include surfaces from other cards, servers, or conversations.

Example `tools/call` callback request carrying `org.a2ui/action` and
`org.a2ui/rendererDataModel`:

```json
{
  "jsonrpc": "2.0",
  "id": "call-2",
  "method": "tools/call",
  "params": {
    "name": "update_loan_profile",
    "arguments": {
      "loanAmount": 25000,
      "annualIncome": 75000
    },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": {
          "org.a2ui/ui": {
            "mimeTypes": ["application/a2ui+json"],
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
      "org.a2ui/action": {
        "name": "update_loan_profile",
        "surfaceId": "loan_confirmation",
        "sourceComponentId": "confirm_button",
        "timestamp": "2026-07-28T12:00:00Z"
      },
      "org.a2ui/rendererDataModel": {
        "version": "1.0",
        "surfaces": {
          "loan_confirmation": {
            "form": {
              "loanAmount": 25000,
              "annualIncome": 75000
            }
          }
        }
      }
    }
  }
}
```

## Error handling and form-state preservation

This extension separates unexpected execution failures from expected
server-side form validation errors; user-entered form inputs are preserved in
both cases.

1. **Unexpected execution, authorization, or transport errors (`isError: true`
   or JSON-RPC error):**
   - Hosts MUST treat the invocation as failed and MUST NOT apply any A2UI
     payloads or `userMessage` fields from an `isError: true` response.
   - During interactive callbacks on an active card, hosts MUST keep the
     mounted surface and user-entered form values intact and SHOULD display the
     returned plain-text error summary inline.
2. **Expected server-side field validation errors:**
   - Servers SHOULD return a completed non-error `CallToolResult`
     (`isError: false` or omitted) carrying an inline `application/a2ui+json`
     `EmbeddedResource` with `updateDataModel` messages setting field-level
     error paths (for example, `/form/errors/loanAmount`).
   - This updates specific fields in place across all A2UI renderers without
     clearing form state or requiring host-specific validation banners.

## Coexistence with MCP Apps

An MCP server MAY support both native A2UI (`org.a2ui/ui`) and
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)
(`io.modelcontextprotocol/ui`) from the same tool so one server can render
natively in A2UI hosts, render via a bundled MCP App (such as an embedded A2UI
renderer) in MCP-Apps-only hosts, and degrade to plain text elsewhere.

### Three-tier negotiation and precedence

1. **Dual declaration (`tools/list`):** A dual-capable tool MAY declare
   `Tool._meta.ui.resourceUri` (`ui://...`, per MCP Apps) while also supporting
   `org.a2ui/ui`. Servers MUST NOT place `a2ui://` URIs inside
   `_meta.ui.resourceUri`.
2. **Tier 1 (Native A2UI):** When the request advertises `org.a2ui/ui` with a
   compatible catalog, the server returns `TextContent` plus an inline
   `application/a2ui+json` `EmbeddedResource`. A dual-capable host receiving an
   `application/a2ui+json` `EmbeddedResource` MUST render at most one UI
   representation for that call and SHOULD prefer native A2UI over the tool's
   `ui://` MCP App resource.
3. **Tier 2 (MCP Apps fallback):** When `org.a2ui/ui` is absent or lacks a
   required catalog, and the request advertises `io.modelcontextprotocol/ui`,
   the server MUST omit `application/a2ui+json` `EmbeddedResource` items and
   return `TextContent` plus whatever `structuredContent` or metadata its
   `ui://` MCP App expects.
4. **Tier 3 (Plain text / headless):** When neither UI extension matches, the
   server returns `TextContent` (and optional domain `structuredContent`) only.

## Versioning and backward compatibility

1. **Additive-only evolution within an MCP revision:** Within `org.a2ui/ui` on
   MCP `2026-07-28`, specification updates are strictly additive. Hosts and
   servers MUST ignore unrecognized fields inside `_meta["org.a2ui/ui"]`,
   `_meta["org.a2ui/action"]`, and extension capability settings.
2. **Negotiated version transitions:** Both the A2UI protocol version
   (`rendererCapabilities` version keys) and the MCP protocol version
   (`io.modelcontextprotocol/protocolVersion`) are sent on every request. When
   future MCP revisions introduce typed tool results, a new MCP-version-keyed
   binding can carry `application/a2ui+json` without breaking `2026-07-28`
   deployments.
3. **Catalog ID stability:** Catalog owners SHOULD keep major catalog IDs
   stable across backward-compatible additive component and property updates,
   minting a new catalog ID only on breaking catalog changes. Hosts SHOULD
   advertise overlapping major catalog IDs during deprecation windows.

## Security considerations

1. **Declarative-only UI and host authority:** `application/a2ui+json` payloads
   contain declarative component trees and data bindings, not executable
   scripts or raw HTML. Hosts retain sole authority over rendering, theming,
   catalog allowlists, external link and image domain policies, and write-action
   confirmations regardless of server hints.
2. **Strict card, session, and server isolation:** Hosts MUST scope surfaces,
   `handlesEvents` routing, and `rendererDataModel` snapshots to
   `(UI session, MCP server, tool call instance)`. Surface-originated
   `tools/call` requests MUST route only to the card's owning MCP server.
3. **Untrusted metadata hygiene:** Hosts MUST strip or reject any
   partner-supplied `_meta` keys reserved for internal host configuration and
   treat tool descriptions, `annotations.audience`, and `userMessage` strings
   as untrusted input.
4. **Tool visibility enforcement:** Hosts MUST hide `"app"`-only tools from
   language models and MUST block UI calls to `"model"`-only tools. Servers
   SHOULD verify that `org.a2ui/ui` (or `io.modelcontextprotocol/ui`) was
   negotiated before executing sensitive `"app"`-only callbacks.
5. **Resource and validation bounds:** Hosts and renderers MUST validate
   inbound A2UI payloads against the negotiated catalog schemas, MUST NOT
   dereference remote network `$ref` URIs when validating inline catalogs, and
   SHOULD enforce bounds on payload byte size, JSON nesting depth, component
   tree node count, and `userMessage` length.
