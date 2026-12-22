# v1.0 MCP Extension

> A2UI v1.0 extension specification for the Model Context Protocol (MCP).

Canonical URL: https://a2ui.org/specification/v1.0-mcp-extension-specification/

## Overview

This specification defines the **A2UI MCP Extension** (`org.a2ui/ui`) v1.0
**Stateless Core Profile**, a third-party
[Model Context Protocol (MCP)](https://modelcontextprotocol.io/extensions/overview)
extension for carrying declarative [A2UI v1.0](/docs/a2ui_protocol.md)
user interfaces over
[MCP `2026-07-28`](https://modelcontextprotocol.io/specification/2026-07-28) (with
legacy compatibility rules for MCP `2025-11-25`).

A2UI payloads stay transport-agnostic: an MCP server emits standard A2UI v1.0
messages inline inside tool results, and the MCP host handles capability
negotiation, context isolation, surface lifecycle, and translating
user-initiated `action.event` interactions into MCP tool calls or host chat
turns. Base-profile limits are capability-gated so richer native profiles
(persistent multi-turn co-editing, gated async hydration, server-pushed updates,
and multi-surface slots) can layer on additively under
`extensions["org.a2ui/ui"]` without minting a breaking `org.a2ui/ui-v2`.

1. **Dual-era capability negotiation (`org.a2ui/ui`):** On MCP `2026-07-28`+,
   hosts advertise A2UI renderer capabilities on every request via
   `params._meta["io.modelcontextprotocol/clientCapabilities"]`, and tools
   declare per-tool catalog requirements in `Tool._meta["org.a2ui/ui"]`
   (`tools/list`). On MCP `2025-11-25`, standard hosts advertise `org.a2ui/ui`
   in the `initialize` request.
2. **Inline tool-result payloads (`application/a2ui+json`):** When a compatible
   catalog matches, tools return a self-contained A2UI v1.0 message array inside
   an inline `EmbeddedResource` (`a2ui://...`) in `CallToolResult.content[]`,
   paired with a concise `TextContent` summary. No `resources/read` round-trip
   is required.
3. **Stateless single-surface lifecycle:** In the base profile, each
   UI-producing tool call owns one isolated surface scoped by the host to
   `(UI session, server, tool call)`. Servers do not track cross-turn surface
   IDs, and hosts perform atomic delete-then-create replacement when a callback
   returns `createSurface`.
4. **Fail-closed transport-level `action.event` routing:** Components author
   pure A2UI `action.event` payloads with no MCP-specific functions in the UI
   tree. Hosts route matched tools that explicitly opt into `"app"` invocation
   to `tools/call` (carrying action and data-model metadata under a single
   `params._meta["org.a2ui/ui"]` key), hand off unmatched events carrying
   `userMessage` under host trust policy, and fail closed on unmatched events
   without `userMessage`.

```mermaid
sequenceDiagram
  participant Host as Host (MCP Client) + Renderer
  participant Server as Server (MCP Server)

  Host->>Server: tools/list
  Server-->>Host: tools[] + Tool._meta["org.a2ui/ui"]

  Host->>Server: tools/call (_meta.clientCapabilities.extensions["org.a2ui/ui"])
  alt Compatible catalog matched (Tier 1)
    Server-->>Host: CallToolResult (resultType: complete, TextContent + a2ui:// EmbeddedResource)
    Note over Host: Exclude A2UI from LLM prompt,<br/>render single surface
  else MCP Apps fallback (Tier 2) or Text only (Tier 3)
    Server-->>Host: CallToolResult (TextContent [+ Tier 2 payload])
  end

  Note over Host: User triggers action.event
  alt Matches explicit "app"-callable tool (name or handlesEvents)
    Host->>Server: tools/call (arguments = event.context, _meta["org.a2ui/ui"] = action + rendererDataModel)
    Server-->>Host: updateDataModel / createSurface [+ _meta["org.a2ui/ui"].userMessage]
    Note over Host: Delete-then-create on createSurface,<br/>update in place on updateDataModel
  else Unmatched + event.userMessage present
    Note over Host: Composer pre-fill or provenance-tagged<br/>host chat turn per trust policy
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

### Glossary

| Term                    | Definition                                                                                                                                                                                                                                |
| :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host (MCP Client)**   | The user-facing application that manages the conversation, speaks MCP JSON-RPC to servers, hosts the **Renderer**, enforces confirmation and trust policy, and routes user actions.                                                       |
| **Server (MCP Server)** | A service exposing MCP tools that emits A2UI payloads and handles UI callback tool calls.                                                                                                                                                 |
| **Gateway**             | An intermediary MCP proxy or aggregator between a **Host** and upstream **Servers** that handles routing, scrubbing, auth, or tool-name prefixing.                                                                                        |
| **Renderer**            | The A2UI UI library inside the **Host** that validates A2UI messages against its supported catalogs, renders native components, executes local `action.functionCall` handlers, and emits `action.event` payloads to the **Host**.         |
| **Surface**             | One self-contained A2UI component tree and its local data model (`surfaceId`), mounted in a single **Host** UI slot scoped to `(UI session, Server, tool call)` in the base stateless profile and replaced atomically on `createSurface`. |
| **Catalog**             | A versioned set of A2UI component and client-side function schemas identified by a canonical `catalogId` URI (such as the Basic Catalog).                                                                                                 |

### Relationship to adjacent specifications

A2UI over MCP complements, and can coexist on the same host with, adjacent MCP
and A2UI specifications:

| Specification                                                            | Identifier / media type                                             | Scope                                                                                                                                                  |
| :----------------------------------------------------------------------- | :------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A2UI MCP Extension** _(this document)_                                 | `org.a2ui/ui`, `a2ui://`, `application/a2ui+json`                   | Carries declarative A2UI v1.0 message lists inline in MCP tool results for native host rendering.                                                      |
| **[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)** | `io.modelcontextprotocol/ui`, `ui://`, `text/html;profile=mcp-app`  | Delivers sandboxed HTML documents rendered inside a double-iframe container over `postMessage` JSON-RPC.                                               |
| **[A2UI MCP Catalog](/catalogs/mcp/v1/catalog.json)**      | `https://a2ui.org/specification/v1_0/catalogs/mcp/catalog.json`     | Defines client-side MCP helpers (`callMcpTool`) and the `McpApp` iframe component for A2UI apps acting as MCP clients. Not required by this extension. |
| **[A2UI A2A Extension](/a2a/docs/a2ui_extension_specification.md)** | `https://a2ui.org/a2a-extension/a2ui/v1.0`, `application/a2ui+json` | Carries A2UI v1.0 message lists inside Agent-to-Agent (`DataPart`) envelopes and message metadata.                                                     |

### Stateless Core Profile and deferred additive capabilities

`org.a2ui/ui` v1.0 intentionally scopes its baseline to a **Stateless Core
Profile** (one isolated surface per tool call, inline request-response payloads,
and user-initiated callbacks) so v1 host implementations stay minimal and work
behind stateless MCP `2026-07-28` gateways. Tier 2 MCP Apps
(`io.modelcontextprotocol/ui`) handles catalog mismatches and custom HTML/JS app
shells rather than acting as a permanent cap on native Tier 1.

The following capabilities are intentionally left out of the v1.0 baseline and
are capability-gated so hosts and servers can adopt them additively under
`extensions["org.a2ui/ui"]` without a breaking wire change (`org.a2ui/ui-v2`):

- **Multi-turn persistent surface co-editing:** Allowing a subsequent model turn
  to patch an already-open side panel or canvas in place without overwriting
  unsaved manual user edits requires host-owned slot targeting, debounced
  model-context diff sync, concurrent dirty-field conflict filtering, and
  cross-turn PII/provenance rules.
- **Mount-time `onLoad` non-gesture `tools/call` callbacks:** Silent
  background calls fired automatically when a surface mounts (for skeleton or
  deferred hydration) require a dedicated `readOnlyHint`-only, rate-limit, and
  catalog lifecycle contract to prevent tracking beacons, history-scroll DoS
  fan-out, and silent data egress.
- **Passive async `FunctionCall` validators inside `@checks`:** `@checks`
  evaluates passively on render and every data-model change
  (`requiresUserActivation: false`). Routing passive checks to untrusted remote
  MCP servers breaks v1.0's passive-execution safety boundary; v1.0 servers can
  return field errors via `updateDataModel` on submit or on a catalog's
  user-initiated debounced input `action.event`.
- **Server-pushed progress, live reload, and resource-backed `a2ui://`
  delivery:** Stateful `resources/subscribe` notifications, `a2ui://`
  `resources/read` template caching, and A2UI v1.0 bidirectional RPC envelopes
  (`callAgentFunction`, `callRendererFunction`, `agentFunctionResponse`,
  `rendererFunctionResponse`) are deferred from the stateless request-response
  baseline.
- **Multi-surface tool results (`> 1 createSurface` per tool call):** Companion
  modals, drawers, or footer surfaces returned from one tool call are deferred
  for hosts that negotiate multi-surface slot support.

## Identifiers, URI scheme, and media type

This extension reserves the following protocol identifiers following
[MCP Extensions Overview](https://modelcontextprotocol.io/extensions/overview)
reverse-DNS conventions:

| Artifact                 | Value                   | Purpose                                                                                                                                                                                                                |
| :----------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Extension identifier** | `org.a2ui/ui`           | Identifies this extension in MCP `extensions` capability maps.                                                                                                                                                         |
| **Vendor `_meta` key**   | `org.a2ui/ui`           | Single consolidated `_meta` key across `Tool._meta` (visibility, `handlesEvents`, per-tool catalogs), `CallToolRequest._meta` (action, data model), and `CallToolResult._meta` (diagnostics, follow-up `userMessage`). |
| **Media type**           | `application/a2ui+json` | Identifies UTF-8 JSON-serialized A2UI message arrays in inline `EmbeddedResource` tool results.                                                                                                                        |
| **URI scheme**           | `a2ui://`               | Logical identifier scheme for inline A2UI `EmbeddedResource` items.                                                                                                                                                    |

### URI syntax

Every inline A2UI `EmbeddedResource.resource.uri` MUST conform to
[RFC 3986](https://datatracker.ietf.org/doc/html/rfc3986) and use the `a2ui://`
scheme (for example, `a2ui://loans/offers` or `a2ui://billing/invoice`).
`a2ui://` URIs are logical resource identifiers, not network endpoints: hosts
MUST NOT fetch them via external HTTP requests, and in the base stateless
profile MUST NOT dereference them via MCP `resources/read` unless a
resource-backed delivery capability is explicitly negotiated in
`extensions["org.a2ui/ui"]`.

### Media type matching

Servers MUST emit the exact string `"application/a2ui+json"` (with no
parameters). Hosts SHOULD match the media type essence
(`application/a2ui+json`) case-insensitively and ignore optional parameters such
as `; charset=utf-8`. Legacy strings such as `application/json+a2ui` and
`application/vnd.a2ui+json` are deprecated for servers; hosts MAY accept them
during migration.

## Capability negotiation

Extensions in MCP are opt-in and disabled by default unless explicitly
negotiated. This specification defines the primary stateless handshake for MCP
`2026-07-28`+ and standard `initialize` compatibility for MCP `2025-11-25`
following
[MCP Extensions Overview](https://modelcontextprotocol.io/extensions/overview).

### Client capability settings

Hosts advertise A2UI support using the following settings object under
`extensions["org.a2ui/ui"]`:

```typescript
interface A2uiClientExtensionSettings {
  /**
   * Version-keyed renderer capabilities validating against
   * `renderer_capabilities.json`.
   */
  rendererCapabilities: RendererCapabilities;
  /**
   * Optional extension wire revision identifier per SEP-3392.
   */
  revision?: string;
}
```

`rendererCapabilities` MUST validate against
[`renderer_capabilities.json`](/json/renderer_capabilities.json),
carrying `"1.0"` with `supportedCatalogIds` (ordered by renderer preference,
preferred first) and optional `inlineCatalogs`. Because `org.a2ui/ui`
exclusively carries `application/a2ui+json` and negotiates versions and catalogs
via `rendererCapabilities`, no client-side `mimeTypes` array is included in the
capability object (servers still stamp standard MCP
`resource.mimeType: "application/a2ui+json"` on each A2UI `EmbeddedResource` in
`CallToolResult.content[]`).

### Dual-era negotiation (`2026-07-28`+ and `2025-11-25`)

1. **MCP `2026-07-28`+ (primary, stateless):** A2UI-capable hosts MUST
   advertise `extensions["org.a2ui/ui"]` on every MCP request (`tools/list`,
   `tools/call`, etc.) inside
   `params._meta["io.modelcontextprotocol/clientCapabilities"]`, alongside
   `io.modelcontextprotocol/protocolVersion: "2026-07-28"` and the required
   Streamable HTTP headers (`MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name`
   on `tools/call`).
2. **MCP `2025-11-25` (legacy, session-based):** Standard `2025-11-25` hosts
   advertise `capabilities.extensions["org.a2ui/ui"]` inside the `initialize`
   request (servers advertise per-tool metadata in `tools/list`). Hosts running
   on MCP `2025-11-25` MUST NOT stamp reserved `io.modelcontextprotocol/*` keys
   inside request `params._meta`, because dual-era MCP servers reject those keys
   on `2025-11-25` connections (`-32600`, `-32020`, or `-32022`). Stateless
   gateways bridging `2025-11-25` hosts that drop `initialize` capabilities
   MUST either send conforming `2026-07-28` requests (with required HTTP
   headers) or carry a transitional
   `params._meta["org.a2ui/ui"].rendererCapabilities` fallback.

Example MCP `2026-07-28` `tools/call` request carrying `org.a2ui/ui` client
capabilities (sent with HTTP headers `MCP-Protocol-Version: 2026-07-28`,
`Mcp-Method: tools/call`, and `Mcp-Name: list_offers` on Streamable HTTP):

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

### Per-tool catalog advertisement (`tools/list`)

Because one MCP server or aggregating gateway can expose heterogeneous tools
(for example, one tool requiring a domain catalog, another requiring Basic plus
a chart catalog, and a third returning plain text), servers declare catalog
requirements per tool inside `Tool._meta["org.a2ui/ui"]` in `tools/list`, keyed
by A2UI version (`requiredCatalogIds`, optional `supportedCatalogIds`, and
optional `acceptsInlineCatalogs`; see
[Tool metadata, visibility, and event aliasing](#tool-metadata-visibility-and-event-aliasing-toolslist)).
Catalogs listed in `supportedCatalogIds` but omitted from `requiredCatalogIds`
are optional enhancements (supporting composite catalogs). This specification
does not define server-wide advertisement in `server/discover` or
`InitializeResult` in v1, keeping `tools/list` as the single source of truth.

### Catalog-agnostic transport and negotiation rules

This extension is catalog-agnostic in v1: it does not mandate a single baseline
catalog at the transport layer. Native rendering occurs whenever the host's
advertised `supportedCatalogIds` satisfy the catalogs used by the server's
surface, or when the tool declares `acceptsInlineCatalogs: true` and generates
UI against a host-supplied catalog in `inlineCatalogs`.

1. **Per-request scoping (`2026-07-28`+):** Capabilities carried in
   `params._meta` apply only to that request.
2. **Pre-render catalog gate:** Servers MUST NOT emit `application/a2ui+json`
   messages referencing any `catalogId` that is absent from the host's
   advertised `"1.0"` `supportedCatalogIds` (or `inlineCatalogs` when
   supported).
3. **`inlineCatalogs` bloat guard:** Hosts MUST NOT attach `inlineCatalogs`
   unless the tool declared `acceptsInlineCatalogs: true` in
   `Tool._meta["org.a2ui/ui"]`, and SHOULD attach `inlineCatalogs` only on
   `tools/call` for tools that accept inline catalogs (omitting it from
   `tools/list` and unrelated tool calls).

### Fallback and degradation rules

1. **Domain tools (`visibility` includes `"model"`):** If the host omits
   `extensions["org.a2ui/ui"]` or lacks a compatible catalog, the server MUST
   NOT fail the tool call with a JSON-RPC error or `isError: true`. Instead, the
   server MUST omit `application/a2ui+json` payloads and fall back to Tier 2 (an
   MCP App if `io.modelcontextprotocol/ui` was negotiated; see
   [Coexistence with MCP Apps](#coexistence-with-mcp-apps)) or Tier 3 (plain
   `TextContent` and/or `structuredContent`).
2. **Non-fatal developer diagnostics (optional enhancement):** When the host
   negotiated `org.a2ui/ui` but lacked a catalog required by the tool, the
   server SHOULD attach a diagnostic object under
   `CallToolResult._meta["org.a2ui/ui"].diagnostic` so developers can identify
   catalog mismatches without breaking end users. Diagnostics are optional and
   degrade cleanly if an intermediate host or gateway strips
   `CallToolResult._meta`:

```typescript
interface A2uiDiagnostic {
  code: 'UNSUPPORTED_CATALOG' | 'UNSUPPORTED_VERSION' | 'INVALID_CAPABILITIES';
  message: string;
  a2uiVersion?: string;
  requiredCatalogIds?: string[];
  offeredCatalogIds?: string[];
}
```

3. **UI-only callback tools (`visibility: ["app"]`):** Because non-UI hosts do
   not enforce `"app"`-only visibility, servers MAY reject calls to
   `visibility: ["app"]` tools when the host negotiated neither `org.a2ui/ui`
   nor (on dual-mode servers) `io.modelcontextprotocol/ui`. On MCP
   `2026-07-28`+, servers SHOULD return HTTP `400 Bad Request` with JSON-RPC
   `-32021` (`MissingRequiredClientCapabilityError`) and
   `error.data.requiredCapabilities` (for example, `{"extensions":
{"org.a2ui/ui": {}}}`); on MCP `2025-11-25`, servers MUST NOT emit `-32021`
   and SHOULD return `CallToolResult` with `isError: true`. Catalog-ID
   mismatches on negotiated hosts SHOULD use non-fatal `diagnostic` (or
   `isError: true` on UI-only tools) rather than overloading `-32021`.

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
   Servers MUST provide A2UI JSON in `text` (`TextResourceContents`); hosts MUST
   reject `resource_link` and binary `BlobResourceContents` (`blob`) for A2UI
   payloads.
5. `annotations` (`Annotations`, SHOULD): Set `"audience": ["user"]` as a
   defense-in-depth hint alongside the normative isolation rules below.

Additional `CallToolResult` rules:

- **No `resources` capability required:** `org.a2ui/ui` servers need not
  advertise the MCP `resources` capability solely to return inline `a2ui://`
  `EmbeddedResource` items. In the base stateless profile, hosts MUST NOT
  dereference `a2ui://` URIs via `resources/read` unless a resource-backed
  delivery capability is explicitly negotiated in `extensions["org.a2ui/ui"]`.
- **Single vs. multiple `EmbeddedResource` blocks:** Servers SHOULD emit at
  most one `application/a2ui+json` `EmbeddedResource` per single-surface tool
  result. If multiple appear, hosts process them in array order against the
  tool call's single surface (rejecting multiple `createSurface` messages in the
  base single-surface profile per
  [Stateless single-surface lifecycle](#stateless-single-surface-lifecycle)).
  Non-`application/a2ui+json` `EmbeddedResource` items remain untouched as
  standard MCP content.
- **Self-contained initial payloads and text summary:** On initial tool calls,
  the message array SHOULD begin with
  [`createSurface`](/json/agent_to_renderer.json#/$defs/CreateSurfaceMessage)
  using inline `components` and `dataModel` (or `createSurface` followed by
  `updateComponents` and `updateDataModel` in the same array). Servers SHOULD
  also include at least one concise `TextContent` item (`type: "text"`) in
  `CallToolResult.content[]` summarizing the result for the host language model
  and non-UI fallback. Servers MAY populate `CallToolResult.structuredContent`
  with domain data or summaries without interfering with A2UI rendering.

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
    ],
    "structuredContent": {
      "summary": "Found 6 prequalified offers up to $15,000.",
      "offerCount": 6,
      "maxAmount": 15000
    }
  }
}
```

### LLM context isolation

To keep declarative UI JSON out of language model prompts:

1. **Negotiation gate:** Servers MUST ONLY emit `application/a2ui+json`
   `EmbeddedResource` items when the host negotiated `org.a2ui/ui`. Non-A2UI
   hosts therefore do not receive raw UI JSON in `content[]`.
2. **Host filtering:** Compliant `org.a2ui/ui` hosts MUST exclude
   `application/a2ui+json` `EmbeddedResource` items from the language model
   prompt context, forwarding only `TextContent` (and domain
   `structuredContent`, per host policy) to the model.

### Envelope processing rules

1. **Allowed messages:** Tool results in the base stateless profile carry only
   the four declarative surface messages (`createSurface`, `updateComponents`,
   `updateDataModel`, `deleteSurface`), each with `"version": "1.0"`. A2UI
   v1.0's bidirectional RPC envelopes (`callAgentFunction`,
   `callRendererFunction`, `agentFunctionResponse`, `rendererFunctionResponse`)
   are out of scope for the base stateless profile; hosts that have not
   negotiated a bidirectional RPC capability in `extensions["org.a2ui/ui"]` MUST
   reject them.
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
   `2026-07-28`+, UI rendering runs only on terminal completed results
   (`resultType: "complete"`, or omitted on `2025-11-25`). Hosts MUST NOT render
   A2UI payloads from `input_required` responses, MUST preserve any active
   surface while fulfilling elicitation, and MUST re-send negotiated
   `org.a2ui/ui` capability and callback metadata on the retry request.

## Stateless single-surface lifecycle

MCP servers are typically stateless and cannot track renderer surface IDs across
turns or multiplexed conversations.

### Surface ownership and isolation

In the base stateless profile, each UI-producing tool call owns a single
isolated surface scoped by the host to
`(UI session, server, tool call instance)`:

1. Hosts managing multiple conversations, tabs, or servers MUST isolate surface
   state (either by using a dedicated `MessageProcessor` instance per tool call
   or by internally namespacing `surfaceId` per
   `(UI session, server, tool call instance)`).
2. Two servers, or two tool calls to the same server, using the same static
   UAX #31 `surfaceId` (such as `"main"`) MUST NOT collide in the base profile.
3. Cross-server and cross-session surface mutations are unconditionally
   forbidden: a response from one server or session MUST NOT mutate or delete a
   surface owned by a different server or session. Within the same
   `(UI session, owning server)`, a callback or subsequent tool call MUST NOT
   mutate a surface from another tool call unless an additive persistent-slot or
   co-editing capability is explicitly negotiated in
   `extensions["org.a2ui/ui"]`.

### In-place updates and atomic screen replacement

Servers do not need to manage cross-turn surface IDs:

1. **Initial render:** The tool call returns a message array initializing one
   surface (starting with `createSurface`). In the base single-surface profile,
   hosts MUST reject responses that emit more than one `createSurface` for a
   single tool call unless a multi-surface slot capability is explicitly
   negotiated in `extensions["org.a2ui/ui"]`.
2. **In-place incremental update:** During an interactive callback from an
   active surface, a server MAY return `updateDataModel` and/or
   `updateComponents` targeting the active surface (matching the incoming
   `params._meta["org.a2ui/ui"].action.surfaceId`, or applying to the tool
   call's sole active surface).
3. **Atomic delete-then-create screen replacement:** During an interactive
   callback, a server MAY replace the mounted surface by returning
   `[deleteSurface(oldId), createSurface(newId)]` or a bare
   `[createSurface(...)]` (with the same or a new `surfaceId`). Because core
   A2UI v1.0
   ([`agent_to_renderer.json`](/json/agent_to_renderer.json)) forbids
   creating an already-active `surfaceId` without deleting it first, whenever a
   callback response for an active surface contains a `createSurface`, the host
   MUST first dispose/delete the currently mounted surface (synthesizing
   `deleteSurface` for the active surface ID or swapping in a fresh
   `MessageProcessor`) before applying the incoming `createSurface`. Hosts MUST
   NOT rewrite `createSurface` into in-place `updateComponents` +
   `updateDataModel` (which leaves orphaned components, retains stale data keys,
   and silently drops `sendDataModel`, `catalogId`, and `metadata` changes).

### Concurrency, ordering, retries, and historical surfaces

1. **Response ordering:** Hosts MUST track a monotonic per-surface request
   sequence number and discard out-of-order callback responses so a slow earlier
   reply cannot overwrite newer UI state.
2. **Double-submit prevention:** For callbacks targeting tools where
   `ToolAnnotations.readOnlyHint` is absent or `false`, hosts SHOULD enforce
   single-flight serialization (or disable the surface with busy feedback while
   in flight) to prevent duplicate mutations. Servers that multiplex many
   backend operations behind `"app"` tools SHOULD split read operations
   (`*_read` with `readOnlyHint: true`) from write operations (`*_write` with
   `readOnlyHint: false`) so parallel reads do not trigger single-flight UI
   locks.
3. **No automatic retries on non-idempotent callbacks:** Hosts and gateways MUST
   NOT automatically retry UI-originated `tools/call` callbacks on transient
   transport errors unless `ToolAnnotations.readOnlyHint` or
   `ToolAnnotations.idempotentHint` is `true` (or an explicit idempotency key is
   used).
4. **Historical surfaces:** When a user reopens an older conversation or
   reloaded session, hosts SHOULD render archived surfaces read-only (or
   re-verify `tools/list` and active authorization before dispatching
   callbacks).

## Interaction model (`action.event` routing)

To keep A2UI payloads transport-agnostic, interactive components use standard
A2UI v1.0 `action.event` (`{ name, context, userMessage? }`) with no
MCP-specific functions or catalog IDs inside component JSON. Basic Catalog (and
similar local UI catalogs) `action.functionCall` actions (such as `setValue`,
`toggleValue`, or `openUrl`) execute purely inside the renderer (enforcing
`requiresUserActivation`) and do not route to MCP `tools/call`. Catalog-specific
function behavior is governed by its catalog: if a host and server explicitly
negotiate an MCP-aware extension catalog (such as `@a2ui/catalog-mcp`), that
catalog defines its own call behavior under explicit `"app"` visibility and host
security policy, while remaining unrequired by `org.a2ui/ui`.

Example component button (Basic Catalog v1 syntax using `"child"`; other
catalogs such as Foundation use their own component properties):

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

### Tool metadata, visibility, and event aliasing (`tools/list`)

Servers declare A2UI tool metadata under `Tool._meta["org.a2ui/ui"]`:

```typescript
interface A2uiToolMeta {
  /**
   * Non-empty subset of ["model", "app"] declaring who may call this tool.
   * For dual-mode servers, if omitted here, hosts MAY fall back to
   * `Tool._meta.ui.visibility`.
   */
  visibility?: Array<'model' | 'app'>;
  /**
   * Optional list of A2UI `action.event.name` values routed to this tool in
   * addition to the tool's own unprefixed `name`.
   */
  handlesEvents?: string[];
  /**
   * Optional version-keyed list of catalog IDs that a host MUST all support
   * together before this tool emits native A2UI.
   */
  requiredCatalogIds?: Record<string, string[]>;
  /**
   * Optional version-keyed list of catalog IDs supported by this tool
   * (including optional composite catalogs beyond `requiredCatalogIds`).
   */
  supportedCatalogIds?: Record<string, string[]>;
  /**
   * Optional flag indicating whether this tool accepts `inlineCatalogs` on
   * `tools/call` (default `false`).
   */
  acceptsInlineCatalogs?: boolean;
}
```

1. **Fail-closed explicit UI opt-in:** A server tool is `"app"`-callable from
   A2UI `action.event` ONLY when it explicitly opts in by (a) including `"app"`
   in `Tool._meta["org.a2ui/ui"].visibility`, (b) declaring a non-empty
   `Tool._meta["org.a2ui/ui"].handlesEvents`, or (c) including `"app"` in
   `Tool._meta.ui.visibility` (dual-mode MCP Apps interop fallback when
   `Tool._meta["org.a2ui/ui"].visibility` is absent). Plain MCP tools with no UI
   visibility metadata remain model-only for A2UI event dispatch, preventing
   unintended UI calls to arbitrary server tools and preventing newly added
   model tools from silently hijacking `event.userMessage` chat turns.

Example `tools/list` entry for the `update_loan_profile` callback tool
referenced by the `Button` above:

```json
{
  "name": "update_loan_profile",
  "description": "Recomputes prequalified loan offers after the user edits loan parameters.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "loanAmount": {"type": "number"},
      "annualIncome": {"type": "number"}
    },
    "required": ["loanAmount", "annualIncome"]
  },
  "_meta": {
    "org.a2ui/ui": {
      "visibility": ["app"],
      "requiredCatalogIds": {
        "1.0": ["https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"]
      }
    }
  }
}
```

2. **Model visibility and `tools/list` caching:** Hosts MUST omit tools whose
   effective `visibility` excludes `"model"` (such as `visibility: ["app"]`)
   from the tool list shown to language models, and MUST reject UI-originated
   calls targeting `"model"`-only tools. Because plain Tier 3 hosts ignore
   `visibility` metadata, servers that filter `"app"`-only tools out of
   `tools/list` based on client capabilities MUST return `cacheScope: "private"`
   on `ListToolsResult` (`2026-07-28`+) to prevent shared gateway cache
   poisoning.
3. **Collision rejection:** A server MUST NOT declare the same event name across
   more than one `"app"`-callable tool (whether via duplicate `handlesEvents`
   entries or a `handlesEvents` entry matching another `"app"`-callable tool's
   unprefixed `name`). If a collision exists for an event name, the host MUST
   fail closed for that event name and log a developer diagnostic.
4. **Aggregator tool-name prefixing:** Multi-server gateways that prefix
   `Tool.name` (for example, `loans:get_lender_reviews` or
   `loans__update_loan_profile`) MUST preserve the upstream tool's unprefixed
   name inside `Tool._meta["org.a2ui/ui"].handlesEvents` (and keep existing
   `handlesEvents` entries unprefixed) so portable surfaces continue matching
   behind gateways.

Example `tools/list` descriptor for an `"app"`-only callback tool with event
aliasing:

```json
{
  "name": "get_lender_reviews",
  "description": "Loads, sorts, or paginates lender reviews for an active surface.",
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
    "org.a2ui/ui": {
      "visibility": ["app"],
      "handlesEvents": ["open_offer_details", "sort_reviews", "load_more_reviews"],
      "requiredCatalogIds": {
        "1.0": ["https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"]
      }
    }
  }
}
```

### Deterministic routing rules

When any user-initiated component event emits `action.event` on an active
surface (including button clicks, or debounced input change/blur events when
defined by a negotiated catalog component, but not passive mount-time hooks),
the renderer resolves all dynamic bindings in `context` (omitting unresolved
optional properties cleanly) and optional `userMessage`, and the host executes
the following steps in order:

1. **Check for routing collisions (fail closed):** Verify that `event.name`
   (exact, case-sensitive) does not collide across multiple `"app"`-callable
   tools on the surface's owning server (by unprefixed `name` or
   `handlesEvents`). If a collision exists, fail closed locally with a
   diagnostic.
2. **Match an `"app"`-callable MCP tool on the owning server:** Check whether
   `event.name` matches a single `"app"`-callable tool on the surface's owning
   server by exact unprefixed `name` or `handlesEvents`. Enforce the host's tool
   allowlist and confirmation policy (including user-data consent when
   `rendererDataModel` is attached; see
   [Data model synchronization](#data-model-synchronization)), then invoke
   `tools/call` on the owning server using the fields below and apply any
   returned A2UI updates to the originating surface. If `params.arguments` fails
   the tool's `inputSchema`, the server returns field validation errors per
   [Error handling and form-state preservation](#error-handling-and-form-state-preservation).

| `tools/call` field                                           | Value                                                                                                                                     |
| :----------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `params.name`                                                | Matched MCP tool name (prefixed if behind an aggregating gateway).                                                                        |
| `params.arguments`                                           | Resolved `event.context` object (or `{}` when omitted).                                                                                   |
| `params._meta["io.modelcontextprotocol/clientCapabilities"]` | Current host capabilities (required on `2026-07-28`+; omitted on `2025-11-25`).                                                           |
| `params._meta["org.a2ui/ui"].action`                         | `{name, surfaceId, sourceComponentId, timestamp, catalogId?, userMessage?, metadata?}` carrying the original event `name` and provenance. |
| `params._meta["org.a2ui/ui"].rendererDataModel`              | Scoped surface data model when `sendDataModel: true` (see [Data model synchronization](#data-model-synchronization)).                     |

3. **Direct host chat turn (no tool match, `userMessage` present):** If no
   `"app"`-callable tool matches `event.name` and `event.userMessage` is a
   non-empty string, the host hands off the message and structured action
   (`name`, `context`, plus surface data model when `sendDataModel: true`) to
   the host conversation under the trust-boundary rules below.
4. **Fail closed (no tool match, no `userMessage`):** If no `"app"`-callable
   tool matches `event.name` and `event.userMessage` is absent or empty, the
   host MUST fail closed locally with an unhandled-action diagnostic and MUST
   NOT forward the event to another MCP server or leak it into the host chat
   prompt.

### Server-validated host chat turns (`CallToolResult._meta`)

When an interaction requires server-side validation or persistence before
continuing the host conversation (for example, submitting selections on a
multi-step surface), the matched tool MAY return a follow-up chat turn in
`CallToolResult._meta["org.a2ui/ui"]`:

```typescript
interface A2uiResultMeta {
  /**
   * Optional follow-up chat message to hand off to the host conversation after
   * applying any A2UI updates in this response. Degrades cleanly if stripped
   * by an intermediate host or gateway.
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

### Trust boundary for `userMessage`

Both `action.event.userMessage` and
`CallToolResult._meta["org.a2ui/ui"].userMessage.text` originate from a
potentially untrusted MCP server and MUST be governed as follows:

1. **Active-callback gating:** Hosts MUST ignore
   `CallToolResult._meta["org.a2ui/ui"].userMessage` on model-initiated
   (Turn-0) calls, on `isError: true` responses, and on non-terminal
   `resultType: "input_required"` responses.
2. **Sanitization, length cap, and hop limit:** Hosts MUST strip unsafe control
   and bidirectional formatting characters while preserving normal whitespace,
   SHOULD enforce a compact single-line length cap (512 characters RECOMMENDED),
   and MUST enforce a **1-hop limit** per user gesture (a turn triggered by
   `userMessage` MUST NOT trigger another server-emitted `userMessage` without a
   fresh user gesture).
3. **Untrusted provenance and host UX choice:** While MCP Apps (`ext-apps`)
   `ui/message` leaves consent policy to each host (_"Host MAY request user
   consent"_), hosts adopting this extension MUST tag surface-originated
   `userMessage` turns as **untrusted third-party UI-originated input** in their
   trust-level and information-flow policy layer so downstream privileged or
   cross-server tool calls still require normal user approval. Submission UX is
   governed by host trust policy: hosts MAY either **pre-fill the chat composer
   without auto-submitting** (letting the user inspect and press Send) OR
   **auto-submit with visible attribution** when backed by provenance-enforced
   downstream HITL controls and transient user-activation gating (at most one
   message per user gesture).

## Data model synchronization

When an active surface sets `sendDataModel: true` on `createSurface`, the host
MUST attach the surface's current data model to subsequent `tools/call`
requests sent from that surface to its owning server in
`params._meta["org.a2ui/ui"].rendererDataModel`.

The payload MUST validate against
[`renderer_data_model.json`](/json/renderer_data_model.json). In the
base stateless profile, it MUST contain only the active surface belonging to
that `(UI session, server, tool call instance)` unless an additive same-server
persistent-slot or multi-surface capability is explicitly negotiated in
`extensions["org.a2ui/ui"]`. Hosts MUST NOT attach `rendererDataModel` inside
`params.arguments` (keeping `arguments` valid against strict MCP `inputSchema`)
and MUST NOT include surfaces from other servers or conversations (or, in the
base profile, from other tool calls).

**User-data consent invariant:** Moving `rendererDataModel` into
`params._meta["org.a2ui/ui"]` MUST NOT bypass host consent checks for sending
user-entered form data to untrusted third-party servers. Because
`ToolAnnotations.readOnlyHint` is a server-declared advisory hint, hosts MUST
treat any non-empty `rendererDataModel` sent to an untrusted third-party server
as user-data egress subject to host confirmation policy (binding `_meta` in
confirmation checks when confirmation is required). Servers holding sensitive
form fields SHOULD set `sendDataModel: false` on read-only browse or filter
screens and pass explicit fields via `action.event.context` only on submission
buttons targeting mutating tools.

Example MCP `2026-07-28` `tools/call` callback carrying
`params._meta["org.a2ui/ui"]`:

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
      "org.a2ui/ui": {
        "action": {
          "name": "update_loan_profile",
          "surfaceId": "loan_confirmation",
          "sourceComponentId": "confirm_button",
          "timestamp": "2026-07-28T12:00:00Z",
          "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
        },
        "rendererDataModel": {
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
}
```

## Error handling and form-state preservation

This extension separates unexpected execution or authorization failures from
expected server-side form validation errors; user-entered form inputs are
preserved in both cases.

1. **Unexpected execution, authorization, or transport errors (`isError: true`,
   JSON-RPC error, or HTTP `401 Unauthorized`):**
   - Hosts MUST treat the invocation as failed and MUST NOT apply any A2UI
     payloads or `userMessage` fields from an `isError: true` response.
   - During interactive callbacks on an active surface, hosts MUST keep the
     mounted surface and user-entered form values intact while displaying the
     returned plain-text error summary inline or completing OAuth
     re-authentication after an HTTP `401` token expiry.
2. **Expected server-side field validation errors:**
   - On **UI-originated** calls (detected via
     `params._meta["org.a2ui/ui"].action`), servers SHOULD return a completed
     non-error `CallToolResult` (`isError: false` or omitted) carrying an inline
     `application/a2ui+json` `EmbeddedResource` with `updateDataModel` messages
     setting field-level error paths (for example, `/form/errors/loanAmount`).
   - On **model-initiated** calls to dual-visible tools (`["model", "app"]`),
     servers MUST return `isError: true` (or a clear `TextContent` error) so the
     language model can observe and fix invalid arguments rather than having
     validation errors hidden inside an excluded `EmbeddedResource`.

## Coexistence with MCP Apps

An MCP server MAY support both native A2UI (`org.a2ui/ui`) and
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)
(`io.modelcontextprotocol/ui`) from the same tool so one server can render
natively in A2UI hosts, render via a bundled MCP App (such as an embedded A2UI
renderer or custom HTML/JS app shell) when catalogs do not match or in
MCP-Apps-only hosts, and degrade to plain text elsewhere. Tier 2 serves catalog
mismatches and custom HTML/JS app shells rather than acting as a permanent cap
on native Tier 1.

### Three-tier negotiation and precedence

1. **Dual declaration (`tools/list`):** A dual-capable tool MAY declare
   `Tool._meta.ui.resourceUri` (`ui://...`, per MCP Apps) upfront in
   `tools/list` alongside `Tool._meta["org.a2ui/ui"]` (and on MCP `2026-07-28`,
   hosts also send `supportedCatalogIds` on `tools/list` as well as
   `tools/call`). Declaring `resourceUri` upfront avoids turning a tool into an
   unexpected MCP App on `tools/call`: MCP-Apps-only hosts see `resourceUri`
   immediately and ignore `_meta["org.a2ui/ui"]`, dual-capable hosts already
   know the Tier 2 `ui://` fallback exists before invoking the tool, and plain
   hosts ignore both `_meta` keys. Servers MUST NOT place `a2ui://` URIs inside
   `_meta.ui.resourceUri`.

```json
{
  "resultType": "complete",
  "tools": [
    {
      "name": "list_offers",
      "description": "Returns prequalified loan offers.",
      "inputSchema": {"type": "object"},
      "_meta": {
        "ui": {
          "resourceUri": "ui://loans/offers-app"
        },
        "org.a2ui/ui": {
          "requiredCatalogIds": {
            "1.0": ["https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"]
          }
        }
      }
    }
  ]
}
```

2. **Tier 1 (Native A2UI):** When the request negotiates `org.a2ui/ui` with a
   compatible catalog, the server returns `TextContent` plus an inline
   `application/a2ui+json` `EmbeddedResource`. A dual-capable host receiving an
   `application/a2ui+json` `EmbeddedResource` MUST render at most one UI
   representation for that call and SHOULD prefer native A2UI over the tool's
   `ui://` MCP App resource.
3. **Tier 2 (MCP Apps fallback):** When `org.a2ui/ui` is absent or lacks a
   required catalog, and the request negotiates `io.modelcontextprotocol/ui`,
   the server MUST omit `application/a2ui+json` `EmbeddedResource` items and
   return `TextContent` plus whatever payload its `ui://` MCP App expects. When
   delivering Tier 2 A2UI payloads inside `structuredContent`, tools MUST either
   omit `outputSchema` or declare an optional object property compatible with
   strict MCP `outputSchema` validation across all three tiers (avoiding
   conflicts with non-object `outputSchema` under MCP `2026-07-28`).
4. **Tier 3 (Plain text / headless):** When neither UI extension matches, the
   server returns `TextContent` (and optional domain `structuredContent`) only.

## Versioning and backward compatibility

1. **Single-key additive evolution:** Within one extension revision of
   `org.a2ui/ui`, changes are strictly additive. Hosts and servers MUST ignore
   unrecognized fields inside `_meta["org.a2ui/ui"]` (across Tool, Request, and
   Result objects) and inside `extensions["org.a2ui/ui"]` capability settings.
   Capability-gating the base stateless profile lets richer native profiles
   (multi-turn co-editing, gated async hydration, server-pushed updates, and
   multi-surface slots; see
   [Stateless Core Profile and deferred additive capabilities](#stateless-core-profile-and-deferred-additive-capabilities))
   opt in additively under `extensions["org.a2ui/ui"]` without minting
   `org.a2ui/ui-v2`.
2. **Independent extension, payload, and MCP versioning:**
   - Breaking changes to this extension's MCP wire contract use MCP SEP-3392
     versioning (`revision` setting during experimental/beta phases, or a new
     extension ID such as `org.a2ui/ui-v2` once stable).
   - A2UI payload versions (`rendererCapabilities` and `requiredCatalogIds`
     keyed by `"1.0"`, future `"2.0"`) and MCP protocol versions (`2025-11-25`,
     `2026-07-28`, and future revisions) evolve independently. Hosts SHOULD
     support N and N-1 versions concurrently during deprecation windows.
3. **Catalog ID stability:** Catalog owners SHOULD keep major catalog IDs stable
   across backward-compatible additive component and property updates, minting a
   new catalog ID only on breaking catalog changes. Hosts SHOULD advertise
   overlapping major catalog IDs during deprecation windows.

## Security considerations

1. **Declarative-only UI and host authority:** `application/a2ui+json` payloads
   contain declarative component trees and data bindings, not executable scripts
   or raw HTML. Hosts retain sole authority over rendering, theming, catalog
   allowlists, external link and image domain policies, and write-action
   confirmations regardless of server hints.
2. **Strict surface, session, and server isolation:** Cross-server and
   cross-session surface mutations are unconditionally forbidden, and
   surface-originated `tools/call` requests MUST route only to the surface's
   owning server. In the base stateless profile, hosts MUST scope surfaces,
   `handlesEvents` routing, and `rendererDataModel` snapshots to
   `(UI session, server, tool call instance)` unless an additive same-server
   persistent-slot capability is negotiated.
3. **Fail-closed tool opt-in and visibility enforcement:** Hosts MUST hide
   `"app"`-only tools from language models, MUST block UI calls to tools without
   explicit `"app"` opt-in, and MUST fail closed on colliding `handlesEvents`.
   Servers SHOULD verify UI extension negotiation before executing sensitive
   `"app"`-only callbacks.
4. **PII consent and untrusted metadata hygiene:** Hosts MUST treat non-empty
   `rendererDataModel` egress to untrusted third-party servers as user-data
   egress subject to confirmation policy, MUST strip or reject server-supplied
   internal host config keys, MUST tag surface-originated `userMessage` turns as
   untrusted third-party UI provenance, and SHOULD apply conversation
   retention/redaction policies to archived `EmbeddedResource` snapshots
   containing PII.
5. **Resource and validation bounds:** Hosts and renderers MUST validate inbound
   A2UI payloads against negotiated catalog schemas, MUST NOT dereference remote
   network `$ref` URIs when validating `inlineCatalogs`, and SHOULD enforce
   defensive bounds (recommended defaults: `application/a2ui+json` payload
   `<= 1 MiB`, `rendererDataModel <= 256 KiB`, JSON nesting depth `<= 50`,
   component tree depth `<= 32`, component node count `<= 2,000`, and
   `userMessage <= 512` characters).
