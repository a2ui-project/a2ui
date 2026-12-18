# v1.0 Protocol Specification

> A2UI Protocol v1.0 specification included directly from specification/v1_0/docs/a2ui_protocol.md.

Canonical URL: https://a2ui.org/specification/v1.0-a2ui/

> [!IMPORTANT] Current Specification
> **A2UI v1.0** is the current specification. Compared to [v0.9.1](/specification/v1.0-a2ui/v0.9.1-a2ui.md), v1.0 renames the wire envelopes to `agent_to_renderer` and `renderer_to_agent`, prefixes dynamic bindings with `@` (`@path` and `@call`) and component envelope keys with `@` (`@catalogId`, `@accessibility`, `@metadata`, `@checks`), adds bidirectional function RPC messages (`callRendererFunction`, `callAgentFunction`, `rendererFunctionResponse`, `agentFunctionResponse`), and supports per-component `@catalogId` mixing and single-message `createSurface` payloads. See the [v1.0 Evolution Guide](/specification/v1.0-a2ui/v1.0-evolution-guide.md) and [v1.0 JSON Schemas](/specification/v1.0-a2ui/v1.0-schemas.mdx).

A Specification for a JSON-Based, Streaming UI Protocol.

**Version:** 1.0
**Status:** Current
**Created:** Jun 8, 2026
**Last Updated:** Dec 15, 2026

A Specification for a JSON-Based, Streaming UI Protocol

## Introduction

The A2UI Protocol is designed for dynamically rendering user interfaces from a stream of JSON objects sent from an agent. Its core philosophy emphasizes a clean separation of UI structure and application data, enabling progressive rendering as the renderer processes each message.

Communication occurs via a stream of JSON objects. The renderer parses each object as a distinct message and incrementally builds or updates the UI. The agent-to-renderer protocol defines six message types:

- `createSurface`: Signals the renderer to create a new surface and begin rendering it.
- `updateComponents`: Provides a list of component definitions to be added to or updated in a specific surface.
- `updateDataModel`: Provides new data to be inserted into or to replace a surface's data model.
- `deleteSurface`: Explicitly removes a surface and its contents from the UI.
- `callRendererFunction`: Asks the renderer to execute a function from its catalog. The renderer answers with a `rendererFunctionResponse`.
- `agentFunctionResponse`: Returns the result or error of a function that the renderer called with `callAgentFunction`.

The renderer-to-agent protocol defines four message types: `action`, `callAgentFunction`, `rendererFunctionResponse`, and `error`.

End of agent turn is signaled by [transport layer](/docs/site/src/content/docs/concepts/messages.mdx).

## Changes from previous versions

The major differences between version 1.0 and 0.9 (including 0.9.1) are:

- **Bidirectional Function Calls**: Supports explicit, typed function invocation messages (`callRendererFunction`, `callAgentFunction`, `rendererFunctionResponse`, and `agentFunctionResponse`) verified against runtime catalog definitions.
- **Single-Message UI Instantiation**: Allows initial component trees and data models to be embedded directly within `createSurface`, enabling complete UI composition in a single payload.
- **Decoupled Branding**: Removes rigid theme properties (removing hardcoded brand colors) to defer visual styling entirely to the target framework's native theme. A v1.0 `createSurface` that carries `theme` is invalid in strict validation mode (where renderers reject unrecognized properties and schema violations); in relaxed mode (where renderers accept forward-compatible payloads and ignore unknown fields), renderers drop the unrecognized `theme` property without error.
- **Enhanced Catalog Schemas**: Refactors function definitions into object maps for direct O(1) lookups and supports standard JSON Schema metadata fields (`$schema`, `$id`) on inline catalogs.
- **Strict Identifier & Context Standards**: Enforces Unicode (UAX #31) naming rules across all catalog entities and reserves the `@` namespace for universal system context evaluations (such as `@index`).

See [the evolution guide](evolution_guide.md) for a detailed explanation of the differences between v0.9 and v1.0.

## Protocol overview & data flow

The agent describes and updates the UI with a stream of JSON messages to the renderer. The renderer consumes this stream, builds the UI, and renders it. Messages also flow from the renderer to the agent: user interactions (`action`), function calls the renderer makes (`callAgentFunction`), its responses to the agent's calls (`rendererFunctionResponse`), and errors (`error`). These may in turn trigger new messages on the UI stream.

Here is an example sequence of events (which don't have to be in exactly this order):

1.  **Create Surface:** The agent sends a `createSurface` message to initialize the surface.
2.  **Update Surface:** Once a surface has been created, the agent sends one or more `updateComponents` messages containing the definitions for all the components that will be part of the surface.
3.  **Update Data Model:** Once a surface has been created, the agent can send `updateDataModel` messages at any time to populate or change the data that the UI components will display.
4.  **Render:** The renderer renders the UI for the surface, using the component definitions to build the structure and the data model to populate the content.
5.  **Dynamic updates:** As the user interacts with the application or as new information becomes available, the agent can send additional `updateComponents` and `updateDataModel` messages to dynamically change the UI.
6.  **Delete Surface:** When a UI region is no longer needed, the agent sends a `deleteSurface` message to remove it.

```mermaid
sequenceDiagram
    participant Agent
    participant Renderer

    Agent->>+Renderer: 1. createSurface(surfaceId: "main")
    Agent->>+Renderer: 2. updateComponents(surfaceId: "main", components: [...])
    Agent->>+Renderer: 3. updateDataModel(surfaceId: "main", path: "/user", value: "Alice")
    User->>+Renderer: Interact with UI (e.g. click button)
    Renderer->>+Agent: action(name: "submit", context: {...})
    Renderer-->>-Agent: (UI is displayed)

    Note over Renderer, Agent: Time passes, user interacts, or new data arrives...

    Agent->>+Renderer: 4. updateComponents or updateDataModel (Dynamic Update)
    Note right of Renderer: Renderer re-renders the UI to reflect changes
    Renderer-->>-Agent: (UI is updated)

    Agent->>+Renderer: 5. deleteSurface(surfaceId: "main")
    Note right of Renderer: Renderer removes the UI for the "main" surface
    Renderer-->>-Agent: (UI is gone)
```

## Transport decoupling

The A2UI protocol is designed to be transport-agnostic. It defines the JSON message structure and the semantic contract between the Agent and the Renderer, but it does not mandate a specific transport layer.

### The transport contract

To support A2UI, a transport layer must fulfill the following contract:

1.  **Reliable delivery**: Messages must be delivered in the order they were generated. A2UI relies on stateful updates (e.g., creating a surface before updating it), so out-of-order delivery can corrupt the UI state.
2.  **Message framing**: The transport must clearly delimit individual JSON envelope messages (e.g., using newlines in JSONL, WebSocket frames, or SSE events).
3.  **Metadata support**: The transport must provide a mechanism to associate metadata with messages. This is critical for:
    - **Data model synchronization**: The `sendDataModel` feature requires the renderer to send the current data model state as metadata alongside user actions.
    - **Capabilities exchange**: Renderer capabilities (supported catalogs, custom components) and Agent capabilities are exchanged via metadata or transport-specific mechanisms (like Agent Cards in A2A, or `server/discover`, per-request `_meta`, and session initialization in MCP).
4.  **Bidirectional capability (optional)**: The UI is rendered from messages that flow from the agent to the renderer. Interactive applications also require a return channel (Renderer -> Agent) for `action` and `error` messages, for renderer-initiated function calls (`callAgentFunction`), and for responses to agent-initiated calls (`rendererFunctionResponse`).

### Transport bindings

While A2UI is transport agnostic, it is most commonly used with the following transports.

#### AG-UI (Agent–User Interaction) binding

**[AG-UI](https://docs.ag-ui.com/introduction)** is the standard transport binding for Agent–User Interaction. It provides convenient integrations into many agent frameworks and frontends, offering low-latency and shared-state message passing between frontends and agentic backends.

#### A2A (Agent-to-Agent) binding

The **[A2A Extension](/specification/extensions/a2a/docs/a2ui_extension_specification.md)** maps A2UI over the **[A2A Protocol](https://a2a-protocol.org)**. It standardizes metadata placement, renderer-to-agent capability negotiation, and bidirectional data model synchronization for agent-to-agent interactions.

#### MCP (Model Context Protocol) binding

The **[MCP Extension](/specification/extensions/mcp/docs/a2ui_extension_specification.md)** maps A2UI over the **[Model Context Protocol](https://modelcontextprotocol.io/specification/2026-07-28)**. It standardizes `a2ui://` layout template resources, `_meta["org.a2ui/ui"]` (and legacy `_meta.ui`) tool-to-resource linkage, per-call `updateDataModel` tool results, capability negotiation, and bidirectional action, function, and error forwarding.

#### Other transports

A2UI can also be carried over:

- **[SSE](https://en.wikipedia.org/wiki/Server-sent_events) with [JSON RPC](https://www.jsonrpc.org/)**: Standard server-sent events for web integrations that support streaming, and JSON RPC for renderer-agent communication.
- **[WebSockets](https://en.wikipedia.org/wiki/WebSocket)**: For bidirectional, real-time sessions.
- **[REST](https://cloud.google.com/discover/what-is-rest-api?hl=en)**: For simple use case, REST APIs will work but lack streaming capabilities.

## The protocol schemas

A2UI v1.0 is defined by three interacting JSON schemas.

### Common types

The [`common_types.json`] schema defines reusable primitives used throughout the protocol.

- **`DynamicString` / `DynamicNumber` / `DynamicBoolean` / `DynamicStringList`**: The core of the data binding system. Any property that can be bound to data is defined as a `Dynamic*` type. It accepts either a literal value, a `DataBinding` (`{"@path": "..."}` using [JSON Pointer]), or a `FunctionCall` (`{"@call": "...", "args": {...}}`). When a `DynamicString` resolves to a non-string value other than `null`, booleans coerce to `"true"` or `"false"`, numbers format using ECMAScript `Number.prototype.toString` rules, and plain objects and arrays serialize as compact JSON. When a `DynamicBoolean` resolves to a `ValidationResult` object (an object with a boolean `valid` property), it is coerced to `result.valid`; strings, numbers, `null`, objects, and arrays are coerced as defined under [`DynamicBoolean` and `CheckRule` Coercion](#dynamicboolean-and-checkrule-coercion).
- **`ChildList`**: Defines how containers hold children. It supports:
  - `array`: A static array of `ComponentId` component references.
  - `object`: A template for generating children from a list in the data model (requires a template `componentId` and a JSON Pointer `path` string; note that `path` here is a plain string property on the template object, not a `DataBinding` `{"@path": "..."}` object).

- **`ComponentId`**: A reference to the unique ID of another component within the same surface.
- **`AccessibilityAttributes`**: Standardized accessibility properties attached via `ComponentCommon.@accessibility` to any component, supporting `label` (`DynamicString`), `description` (`DynamicString`), `live` (`"off"` | `"polite"` | `"assertive"`), and `hidden` (`DynamicBoolean`).

### Agent to renderer message structure: the envelope

The [`agent_to_renderer.json`] schema is the top-level entry point. Every message streamed by the agent must validate against this schema. It handles the message dispatching.

### The Basic Catalog

The [`catalogs/basic/catalog.json`] schema contains the definitions for all specific UI components (e.g., `Text`, `Button`, `Row`) and functions (e.g., `required`, `email`).

**Swappable Catalogs & Validation:**

The [`agent_to_renderer.json`] and [`common_types.json`] wire schemas are catalog-agnostic and validate the message envelope only. Within `agent_to_renderer.json`, `Component` validates base properties against `common_types.json#/$defs/ComponentCommon` and requires a non-`"Surface"` `component` discriminator, while `common_types.json#/$defs/FunctionCall` validates the call envelope (`@index` or a non-`@`-prefixed `@call` with optional `catalogId` and `args`).

To validate catalog components and functions in A2UI messages:

1.  **Multi-Catalog Renderers**: Resolve each component against its catalog (via `@catalogId` or the surface default `catalogId`) and each function call against its catalog (via `catalogId` or the surface default `catalogId`), then validate against that catalog's `$defs/anyComponent` or `$defs/anyFunction` (or individual component and function schemas).
2.  **Single-Catalog Validators**: Compose a catalog's `$defs/anyComponent` (such as `catalogs/basic/catalog.json` or your own `my_company_catalog.json`) onto `Component` and its `$defs/anyFunction` onto `FunctionCall` when validating payloads for a single catalog.

This separation allows the same core wire schemas to validate messages across single- and multi-catalog surfaces without modification.

Defining your own catalog allows you to restrict the agent to using exactly the components and visual language that exist in your application. To use your own catalog, simply include it in the prompt in place of the basic catalog. It should have the same form as the basic catalog and use common elements in the [`common_types.json`] schema.

### Validator compliance when defining catalogs

To ensure that automated validators can verify the integrity of your UI tree (checking that parents reference existing children), any catalog you define MUST adhere to the following strict typing rules:

1.  **Single child references:** Any property that holds the ID of another component MUST use the `ComponentId` type defined in `common_types.json`.
    - Use: `"$ref": "common_types.json#/$defs/ComponentId"`
    - Do NOT use: `"type": "string"`

2.  **List references:** Any property that holds a list of children or a template MUST use the `ChildList` type.
    - Use: `"$ref": "common_types.json#/$defs/ChildList"`

Validators determine which fields represent structural links by looking for these specific schema references. If you use a raw string type for an ID, the validator will treat it as static text (like a URL or label) and will not check if the target component exists.

## Envelope message structure

The envelope defines several message types, and every message streamed by the agent must be a JSON object containing exactly one of the following keys: `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction`, or `agentFunctionResponse`. The key indicates the type of message, and these are the messages that make up each message in the protocol stream.

### `createSurface`

This message signals the renderer to create a new surface and begin rendering it. A surface must be created before any `updateComponents` or `updateDataModel` messages can be sent to it. While typically achieved by the agent sending a `createSurface` message, an agent may skip this if it knows of a preexisting surface that it has permission to modify. Once a surface is created, its `surfaceId` and default `catalogId` (if provided) are fixed; to reconfigure them, the surface must be deleted and recreated.

It is a state integrity error (`code: "INTEGRITY_ERROR"`) to try to create a surface with a `surfaceId` that is already active without first deleting it via `deleteSurface`. A `surfaceId` MUST be unique among currently active surfaces, and MAY be reused after the previous surface with that ID has been deleted via `deleteSurface`. Orchestrators with subagents are empowered to manage surface IDs as needed to prevent conflicts (e.g., prefixing the subagent's name to the `surfaceId` or requiring subagents to use UUIDs).

The `createSurface` message implicitly instantiates the canonical `Surface` container component (`common_types.json#/$defs/Surface`). The `Surface` component always has `"child": "root"` and cannot be modified using `updateComponents`. To render the component tree, one of the components sent to the surface MUST have `"id": "root"`, which mounts as the child of `Surface`.

**Properties:**

- `surfaceId` (string, required): The unique identifier for the UI surface to be rendered. This must be unique among currently active surfaces and may be reused after `deleteSurface`.
- `catalogId` (string, optional): A string that uniquely identifies the default catalog (components and functions) used for this surface. Note that `catalogId` is a string identifier, not a resolvable URI; while it is conventionally formatted as a URI (e.g., `https://mycompany.com/1.0/somecatalog`) to avoid naming collisions across organizations, it does not need to point to any deployed resource or downloadable file. Components and function calls on this surface that do not explicitly specify their own `@catalogId` (for components) or `catalogId` (for function calls) will use this surface-level default `catalogId`.
- `sendDataModel` (boolean, optional): If true, the renderer will send the full data model of this surface in the metadata of every message sent to the agent (via the Transport's metadata mechanism). This ensures the surface owner receives the full current state of the UI alongside the user's action or query. Defaults to false.
- `components` (array, optional): A list containing UI components for the surface, allowing the renderer to build and populate the UI tree immediately on surface creation. Conforms to the `ComponentsList` schema.
- `dataModel` (object, optional): A plain JSON object representing the initial root state of the data model.
- `metadata` (object, optional): Surface-level metadata containing an optional `extensions` map (`common_types.json#/$defs/Extensions`).

When a single `createSurface` carries both `dataModel` and `components`, the renderer applies `dataModel` first, so components bind against the initial data on their first resolution. Separate messages keep arrival order (see [`callRendererFunction`](#callrendererfunction)).

**Example:**

```json
{
  "version": "1.0",
  "createSurface": {
    "surfaceId": "user_profile_card",
    "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
    "sendDataModel": true,
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["user_name"]
      },
      {
        "id": "user_name",
        "component": "Text",
        "text": {"@path": "/name"}
      }
    ],
    "dataModel": {
      "name": "John Doe"
    }
  }
}
```

### `updateComponents`

This message provides a flat list of UI components to add or update within a specific surface. Relationships between components are defined by ID references in an adjacency list. The component with `"id": "root"` mounts as the child of the surface's canonical `Surface` container. You cannot modify the `Surface` container itself using `updateComponents`. This message may only be sent to a surface that has already been created. Because components may reference children or data bindings that do not yet exist, renderers should handle missing references gracefully by rendering placeholders (progressive rendering).

**Properties:**

- `surfaceId` (string, required): The unique identifier for the UI surface to be updated. This must match an active surface ID.
- `components` (array, required): A list of component objects. The components are provided as a flat list, and their relationships are defined by ID references in an adjacency list.

**Example:**

```json
{
  "version": "1.0",
  "updateComponents": {
    "surfaceId": "user_profile_card",
    "components": [
      {
        "id": "root",
        "component": "Column",
        "children": ["user_name", "user_title"]
      },
      {
        "id": "user_name",
        "component": "Text",
        "text": "John Doe"
      },
      {
        "id": "user_title",
        "component": "Text",
        "text": "Software Engineer"
      }
    ]
  }
}
```

### `updateDataModel`

This message is used to send or update the data that populates the UI components. It allows the agent to change the UI's content without resending the entire component structure. The `updateDataModel` message replaces the value at the specified `path` with the new content. If `path` is omitted (or is `/`), the entire data model for the surface is replaced.

**Properties:**

- `surfaceId` (string, required): The unique identifier for the UI surface this data model update applies to. This must match an active surface ID.
- `path` (string, optional): A JSON Pointer to the location in the data model to update. Defaults to `/`.
- `value` (any, required): The new value for the specified path. To delete the key/value at `path`, set `value` explicitly to `null`.

**Array Index Limit:** Renderers MUST reject any `updateDataModel` whose `path` uses a numeric array index greater than `10000` (whether targeting an existing array or auto-vivifying a new one, as an intermediate or leaf segment; excluding no-op `value: null` deletions of absent paths) without applying partial mutations to the data model, reporting an `error` with `code: "DATA_ERROR"` to the agent. A numeric segment under an existing object, or directly under the root, is an object key and is not limited. This prevents a single message from allocating oversized lists or amplifying sparse arrays into huge serialized payloads.

**Example:**

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "user_profile_card",
    "path": "/user/name",
    "value": "Jane Doe"
  }
}
```

### `deleteSurface`

This message instructs the renderer to remove a surface and all its associated components and data from the UI. Deleting an unknown or already-deleted `surfaceId` is a no-op and MUST NOT emit an error. After a surface is deleted, its `surfaceId` may be reused in a subsequent `createSurface` message.

**Properties:**

- `surfaceId` (string, required): The unique identifier for the UI surface to be deleted.

**Example:**

```json
{
  "version": "1.0",
  "deleteSurface": {
    "surfaceId": "user_profile_card"
  }
}
```

### `callRendererFunction`

This message is sent by the agent to execute a function registered on the renderer. Functions are catalog-defined abstractions that avoid sending raw executable code across the wire. Only functions which have `allowedCallers: "agentOnly"` or `allowedCallers: "rendererOrAgent"` in their catalog definition can be called by the agent. Renderer functions can only be called after a session has been initiated by the renderer. Functions are resolved by the specified `catalogId`. Upon completing execution of a `callRendererFunction` message, the renderer MUST always send a corresponding `rendererFunctionResponse` message (containing either `value` or `error`) back to the agent, even if the function's return type is `void`.

**Properties:**

- `callRendererFunction` (object, required):
  - `surfaceId` (string, optional): The unique identifier for the UI surface whose data model provides the evaluation context for this call. If omitted, the function executes in a surface-independent root context with an empty data model (`{}`).
  - `functionCallId` (string, required): A unique identifier for this invocation instance. The renderer MUST copy this ID verbatim into the subsequent `rendererFunctionResponse` message.
  - `callFunction` (object, required): The description of the function call.
    - `@call` (string, required): The registered name of the function to execute.
    - `catalogId` (string, required): The catalog ID defining the function to execute. `catalogId` MUST be specified on `callRendererFunction`. A call without it violates the schema, so the message is malformed, and should be rejected. Agents should validate outgoing messages against the schema so that a missing `catalogId` never reaches the renderer. If `catalogId` names a catalog the renderer has not registered, the renderer rejects the call with `code: "INVALID_FUNCTION_CALL"`.
    - `args` (object, optional): Arguments passed to the function, as defined by its schema in the catalog.

**Evaluation Scope and Ordering:**

- **Evaluation Scope**:
  - When `surfaceId` is specified, `callRendererFunction` executes against the root `DataContext` (`'/'`) of that surface's data model, allowing `DataBinding` (`{"@path": "..."}`) expressions inside `args` to read from the surface's data model. If no active surface with `surfaceId` exists, the renderer MUST reject the call and return a `rendererFunctionResponse` with `code: "INVALID_FUNCTION_CALL"`.
  - When `surfaceId` is omitted, `callRendererFunction` executes in a surface-independent root context with an isolated empty data model (`{}`). Renderers MUST NOT resolve it against any existing surface's data model; any `DataBinding` (`{"@path": "..."}`) inside `args` resolves against the empty root model (`null` / `undefined`).
  - In either context, calling `{"@call": "@index"}` outside a list template fails with `code: "EXECUTION_ERROR"`.
- **Envelope Dispatch Ordering**: Message envelopes in a stream or batch are dispatched in arrival order. Synchronous surface mutations (`createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`) that precede a `callRendererFunction` or `agentFunctionResponse` envelope take effect before that RPC envelope is dispatched, while asynchronous `callRendererFunction` execution completes without blocking subsequent envelopes in the stream.

**Security Boundaries and Verification:**

Execution boundary verification (`"rendererOnly"`, `"agentOnly"`, or `"rendererOrAgent"`) and user activation checks (`requiresUserActivation`) are enforced at runtime by the renderer application:

- When a renderer receives a `callRendererFunction` message, it determines the function's execution boundary (`allowedCallers`) and activation policy (`requiresUserActivation`) at runtime from the active catalog definition.
- If the requested function is configured in the catalog as `"rendererOnly"`, fails argument schema validation, or is not registered at all, the renderer MUST immediately reject the call and return a `rendererFunctionResponse` message containing an `error` object with `code: "INVALID_FUNCTION_CALL"`. The renderer MUST also reject the call with `code: "INVALID_FUNCTION_CALL"` if any nested `@call` or `${...}` template function evaluated while resolving `callFunction.args` or executing the requested function is configured as `"rendererOnly"`. Static `@call` objects nested in `callFunction.args` MUST be checked before any argument expression executes (failing closed with `code: "EXECUTION_ERROR"` if argument nesting exceeds the renderer's maximum evaluation depth, default `50` for general structural/data-model traversal and `100` for nested expression evaluation), whereas `${...}` template expressions and values read via `@path` check these boundaries when evaluated.
- Note that `catalog_definition.json` requires functions declaring `requiresUserActivation: true` (such as `openUrl`) to set `allowedCallers: "rendererOnly"`, which prevents agent-initiated remote invocation via `callRendererFunction` (any catalog declaring `requiresUserActivation: true` with `allowedCallers` other than `"rendererOnly"` is rejected at catalog load time). Within the renderer, functions with `requiresUserActivation: true` MUST only execute when triggered by an active user gesture (such as a component `Action`). If referenced in a passive property binding or `CheckRule.condition`, the renderer MUST block execution and report a local evaluation error (`code: "EXPRESSION_ERROR"`).
- Functions marked as `"agentOnly"` or `"rendererOrAgent"` are authorized for agent invocation via `callRendererFunction` (as the outer `callFunction` target, as nested `@call` objects inside `callFunction.args`, and in `${...}` template expressions evaluated during the request). Functions configured as `"agentOnly"` CANNOT be bound to UI component properties, `CheckRule.condition` expressions, or renderer UI actions; renderers enforce this both at message validation time (`code: "VALIDATION_FAILED"`) for static references and at runtime (`code: "EXPRESSION_ERROR"`) for dynamic references such as `${...}` interpolations or values resolved via `@path`.

**Example:**

Agent sends this message to the renderer:

```json
{
  "version": "1.0",
  "callRendererFunction": {
    "functionCallId": "get_device_resolution_123",
    "callFunction": {
      "@call": "getScreenResolution",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "args": {
        "screenIndex": 0
      }
    }
  }
}
```

If the function executes successfully, the renderer responds with a `rendererFunctionResponse`:

```json
{
  "version": "1.0",
  "rendererFunctionResponse": {
    "functionCallId": "get_device_resolution_123",
    "value": [1920, 1080]
  }
}
```

If the agent attempts to call a `rendererOnly` function (e.g., a local-only component validator), the renderer responds with a `rendererFunctionResponse` containing an `error` payload:

```json
{
  "version": "1.0",
  "rendererFunctionResponse": {
    "functionCallId": "get_device_resolution_123",
    "error": {
      "code": "INVALID_FUNCTION_CALL",
      "message": "Function 'validateLocalInput' cannot be called by agent (allowedCallers is rendererOnly)."
    }
  }
}
```

### `agentFunctionResponse`

This message is streamed by the agent to return the execution result or error of a renderer-initiated `callAgentFunction` request.

**Properties:**

- `agentFunctionResponse` (object, required):
  - `functionCallId` (string, required): The unique invocation ID matching the initiating `callAgentFunction` call.
  - `value` (any, optional): The returned execution value of the function call. Functions whose `returnType` is `"void"` MUST return `"value": null` on success so the response satisfies the `value`-or-`error` contract.
  - `error` (object, optional): An error object containing `code` (string) and `message` (string) describing execution failure.

The payload MUST include either `value` or `error`.

**Example (Success):**

```json
{
  "version": "1.0",
  "agentFunctionResponse": {
    "functionCallId": "verify_provider_99",
    "value": {
      "valid": true,
      "name": "Acme Provider"
    }
  }
}
```

**Example (Failure):**

```json
{
  "version": "1.0",
  "agentFunctionResponse": {
    "functionCallId": "verify_provider_99",
    "error": {
      "code": "PROVIDER_NOT_FOUND",
      "message": "Provider ID PRV-102 was not found."
    }
  }
}
```

## Transport Interaction Patterns

A2UI messages can be transported over both request-response channels (such as HTTP POST or polling) and bidirectional streaming channels (such as WebSockets, gRPC, or Server-Sent Events).

### 1. Request-Response Transport (e.g. HTTP POST)

In request-response environments, the agent cannot initiate an unprompted connection to the client. Agent-initiated function calls (`callRendererFunction`) and renderer-initiated calls (`callAgentFunction`) operate within the request-response cycle:

#### Agent-to-Renderer Function Call over HTTP

```mermaid
sequenceDiagram
    autonumber
    participant Client as Renderer (Client)
    participant Agent as Agent (Server)

    Client->>Agent: HTTP POST (Action / Event)
    Agent-->>Client: 200 OK (callRendererFunction)
    Client->>Agent: HTTP POST (rendererFunctionResponse)
    Agent-->>Client: 200 OK (updateComponents)
```

1. **Initiation:** The renderer sends a standard HTTP POST request (e.g., dispatching an event action or polling).
2. **Server Response:** The agent returns a `callRendererFunction` payload in the HTTP response.
3. **Execution & Delivery:** The renderer executes the function locally, then initiates a follow-up HTTP POST request delivering the `rendererFunctionResponse`.
4. **Completion:** The agent processes `rendererFunctionResponse` and returns updated UI components (`updateComponents`).

---

### 2. Bidirectional Streaming Transport (e.g. WebSockets / gRPC)

In streaming environments, either party can send protocol messages asynchronously over the active downstream/upstream connection:

#### Agent-to-Renderer Function Call over Stream

```mermaid
sequenceDiagram
    autonumber
    participant Client as Renderer (Client)
    participant Agent as Agent (Server)

    Agent->>Client: Stream Message (callRendererFunction)
    Client->>Agent: Stream Message (rendererFunctionResponse)
    Agent->>Client: Stream Message (updateComponents)
```

#### Renderer-to-Agent Function Call over Stream

```mermaid
sequenceDiagram
    autonumber
    participant Client as Renderer (Client)
    participant Agent as Agent (Server)

    Client->>Agent: Stream Message (callAgentFunction)
    Agent->>Client: Stream Message (agentFunctionResponse)
```

1. **Asynchronous Dispatch:** Messages flow over the established stream without requiring HTTP request-response wrapping.
2. **Correlation:** Every function call includes a `functionCallId` which is copied verbatim into the returning `rendererFunctionResponse` or `agentFunctionResponse` (`FunctionResponse` payload) message to correlate requests and responses asynchronously.

## Example Stream

The following example demonstrates a complete interaction to render a Contact Form, expressed as a JSONL stream.

```jsonl
{"version": "1.0", "createSurface":{"surfaceId":"contact_form_1","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}}
{"version": "1.0", "updateComponents":{"surfaceId":"contact_form_1","components":[{"id":"root","component":"Card","child":"form_container"},{"id":"form_container","component":"Column","children":["header_row","name_row","email_group","phone_group","pref_group","divider_1","newsletter_checkbox","submit_button"],"justify":"start","align":"stretch"},{"id":"header_row","component":"Row","children":["header_icon","header_text"],"align":"center"},{"id":"header_icon","component":"Icon","name":"mail"},{"id":"header_text","component":"Text","text":"# Contact Us"},{"id":"name_row","component":"Row","children":["first_name_group","last_name_group"],"justify":"spaceBetween"},{"id":"first_name_group","component":"Column","children":["first_name_label","first_name_field"],"weight":1},{"id":"first_name_label","component":"Text","text":"First Name","variant":"caption"},{"id":"first_name_field","component":"TextField","label":"First Name","value":{"@path":"/contact/firstName"},"variant":"shortText"},{"id":"last_name_group","component":"Column","children":["last_name_label","last_name_field"],"weight":1},{"id":"last_name_label","component":"Text","text":"Last Name","variant":"caption"},{"id":"last_name_field","component":"TextField","label":"Last Name","value":{"@path":"/contact/lastName"},"variant":"shortText"},{"id":"email_group","component":"Column","children":["email_label","email_field"]},{"id":"email_label","component":"Text","text":"Email Address","variant":"caption"},{"id":"email_field","component":"TextField","label":"Email","value":{"@path":"/contact/email"},"variant":"shortText","@checks":[{"condition":{"@call":"required","args":{"value":{"@path":"/contact/email"}}},"message":"Email is required."},{"condition":{"@call":"email","args":{"value":{"@path":"/contact/email"}}},"message":"Please enter a valid email address."}]},{"id":"phone_group","component":"Column","children":["phone_label","phone_field"]},{"id":"phone_label","component":"Text","text":"Phone Number","variant":"caption"},{"id":"phone_field","component":"TextField","label":"Phone","value":{"@path":"/contact/phone"},"variant":"shortText","@checks":[{"condition":{"@call":"regex","args":{"value":{"@path":"/contact/phone"},"pattern":"^\\d{10}$"}},"message":"Phone number must be 10 digits."}]},{"id":"pref_group","component":"Column","children":["pref_label","pref_picker"]},{"id":"pref_label","component":"Text","text":"Preferred Contact Method","variant":"caption"},{"id":"pref_picker","component":"ChoicePicker","variant":"mutuallyExclusive","options":[{"label":"Email","value":"email"},{"label":"Phone","value":"phone"},{"label":"SMS","value":"sms"}],"value":{"@path":"/contact/preference"}},{"id":"divider_1","component":"Divider","axis":"horizontal"},{"id":"newsletter_checkbox","component":"CheckBox","label":"Subscribe to our newsletter","value":{"@path":"/contact/subscribe"}},{"id":"submit_button_label","component":"Text","text":"Send Message"},{"id":"submit_button","component":"Button","child":"submit_button_label","variant":"primary","action":{"event":{"name":"submitContactForm","context":{"formId":"contact_form_1","rendererTime":{"@call":"formatDate","args":{"value": "2026-02-02T15:17:00Z", "format": "E MMM d, YYYY h:mm a"}},"isNewsletterSubscribed":{"@path":"/contact/subscribe"}}}}}]}}
{"version": "1.0", "updateDataModel":{"surfaceId":"contact_form_1","path":"/contact","value":{"firstName":"John","lastName":"Doe","email":"john.doe@example.com","phone":"1234567890","preference":["email"],"subscribe":true}}}
{"version": "1.0", "deleteSurface":{"surfaceId":"contact_form_1"}}
```

## Component model

A2UI's component model is designed for flexibility, separating the protocol's structure from the set of available UI components.

### The component object

Each object in the `components` array of an `updateComponents` message defines a single UI component. It has the following structure:

- `id` (`ComponentId`, required): A unique string that identifies this specific component instance. This is used for parent-child references. It MUST follow the [Catalog Entity Naming Rules](#catalog-entity-naming-rules) (UAX #31): `user_card` and `userCard` are valid, `user-card` and `1st_item` are not.
- `component` (string, required): Specifies the component's type (e.g., `"Text"`).
- `@catalogId` (string, optional): A string that uniquely identifies the catalog for this component, overriding the surface's default `catalogId`. Useful when combining components from multiple catalogs in a single surface.
- `@accessibility` (`AccessibilityAttributes`, optional): Accessibility attributes (`label`, `description`, `live`, `hidden`) for assistive technologies.
- `@metadata` (object, optional): Component-level metadata containing an optional `extensions` map (`common_types.json#/$defs/Extensions`).
- `@checks` (array of `CheckRule`, optional on `Checkable` components): Validation rules evaluated on the renderer.
- **Component Properties**: Other properties relevant to the specific component type (e.g., `text`, `url`, `children`, or custom properties such as `metadata`, `catalogId`, `accessibility`, or `checks` whose names conform to UAX #31) are included directly in the component object.

This structure is designed to be both flexible and strictly validated. Component-level envelope mixins (`@catalogId`, `@accessibility`, `@metadata`, and `@checks`) use the `@` sigil so they never collide with UAX #31 catalog property names (`id` and `component` remain unprefixed as the required structural identity and discriminator keys).

#### Mixable catalogs and component resolution logic

Renderers can support components and functions from multiple catalogs simultaneously within a single surface (mixable catalogs). When a renderer advertises `supportedCatalogIds` in its capabilities, components from any of those catalogs can be combined in the same UI tree. The set of available catalogs for a surface includes both `supportedCatalogIds` and the `catalogId` of any inline catalog declared in `inlineCatalogs` (when supported by the agent). When a renderer registers an additional catalog dynamically (for example via `addCatalog`), that catalog also becomes available to all currently active surfaces whose protocol version is compatible with the newly registered catalog. All catalog IDs specified at the component (`@catalogId`) and function-call (`catalogId`) levels and at the surface-level (`catalogId`) must refer to catalogs which use the same A2UI specification version.

When resolving a component (or function call), the renderer evaluates catalog identity using the following strict resolution order:

1. **Explicit Component/Function-Level Catalog ID**: The renderer checks if the component explicitly specifies `@catalogId` (or if the function call specifies `catalogId`). If provided, the component or function is resolved against that catalog.
2. **Surface Default `catalogId`**: If the component or function call does not specify its own catalog ID, the renderer checks if a default `catalogId` was specified on the surface in the `createSurface` message. If provided, the component or function is resolved against that surface default catalog.
3. **Resolution Error**: If neither an explicit component `@catalogId` (or function-call `catalogId`) nor a surface default `catalogId` is present, resolution fails immediately with an error and the component is not rendered (or the function call is rejected).

> [!IMPORTANT]
> There is **no fallback** to the list of catalogs declared in `rendererCapabilities` (even if the renderer only advertises a single supported catalog). Every component and function call must resolve through either its explicit `@catalogId` / `catalogId` or the surface default `catalogId`.

Function calls interpolated inside [`formatString`](#the-formatstring-function) `${...}` expressions have no syntax for naming a `catalogId`. Non-system function calls inside `${...}` resolve against the catalog that the enclosing `formatString` call resolved to (even when the surface defines a different default `catalogId`), while `@`-prefixed system functions such as `@index` remain catalogless.

### Catalog-Agnostic Accessibility Requirements

JSON Schema cannot tell which component properties hold visible text labels or accept user interaction, so catalog and renderer implementations enforce accessibility at runtime:

**Catalog and renderer implementations MUST:**

- **Plumb Accessibility Attributes**: Map all relevant A2UI `AccessibilityAttributes` (`label`, `description`, `live`, `hidden` under `@accessibility`) to the underlying UI framework's accessibility APIs (e.g., WAI-ARIA `aria-label`, `aria-description` or `aria-describedby`, `aria-live`, and `aria-hidden` for web renderers; `Semantics` properties for Flutter; `AccessibilityNodeInfo` / `accessibilityLabel` for Android and iOS renderers).
- **Infer Default Semantics**: Use component types and non-accessibility properties (such as visible titles or text labels) to configure accessibility defaults automatically. When explicit `AccessibilityAttributes` (e.g., `label` or `description`) are provided, they MUST override inferred visual defaults. For example, a button component with a title of `"Submit"` and an explicit `@accessibility.label` of `"Send Form"` must be announced by assistive technologies as `"Send Form"`.

### The component catalog

The set of available UI components and functions is defined in a **Catalog**. The basic catalog is defined in [`catalogs/basic/catalog.json`]. While the Basic Catalog is useful for starting out, most production applications will define their own catalog to reflect their specific design system. The agent must generate messages that conform to the catalog understood by the renderer.

#### Catalog structure

Every catalog follows the standard `Catalog` object definition:

- **catalogId** (string, required): A unique string identifier for this catalog. While conventionally formatted as a URI to avoid naming collisions across organizations, it is an arbitrary string ID and not a resolvable URI. Because A2UI catalogs are represented as JSON Schema documents, catalog definitions should include both `$id` (used by JSON Schema tooling) and `catalogId` (used by A2UI SDKs and catalog negotiation), setting both fields to the same URI. Renderer and agent developers must agree on shared catalogs with well-known IDs in order to build systems that are compatible with each other.
- **instructions** (string, optional): Markdown-formatted design principles, rules, or developer guidelines specific to this catalog. These rules guide LLMs when generating UI layouts under this catalog.
- **components** (object, optional): A map of supported UI components, where each key is the component type (e.g., `Text`) and its value is its JSON Schema definition. All keys MUST conform to the UAX #31 entity naming rules defined below.
- **functions** (object, optional): A map of renderer-side validation or utility functions supported by the catalog, where each key is the function name and its value is its definition. All function names MUST conform to the UAX #31 entity naming rules defined below. The renderer determines a function's execution boundary (e.g., rendererOnly status) at runtime by reading its configuration from the active catalog definition.

#### Catalog Entity Naming Rules

To ensure complete cross-language compatibility across renderer SDKs, parsers, and code generators, all catalog entity identifiers—specifically **component names**, **function names**, and **argument/property names**—as well as **component instance IDs** (`ComponentId`) MUST adhere strictly to [Unicode Standard Annex #31 (UAX #31)](https://www.unicode.org/reports/tr31/) variable naming rules.

1. **Permitted Characters**: Identifiers must begin with a character in the Unicode property class `XID_Start` or an underscore (`_`, `U+005F`). Subsequent characters must belong to the Unicode property class `XID_Continue`.
2. **Prohibited Initial Characters**: Identifiers MUST NOT begin with a decimal digit (Unicode general category `Nd`).
3. **Prohibited Symbols and Whitespace**: Identifiers MUST NOT contain any whitespace or symbols matching the Unicode character property classes `Pattern_Syntax` or `Pattern_White_Space`, other than underscores.
4. **Reserved Component Names**: The protocol reserves the component type name `"Surface"` for the canonical surface container created by `createSurface`. Catalogs MUST NOT define a standard UI component named `"Surface"`.

##### Canonical Regular Expression

```regex
^[\p{XID_Start}_][\p{XID_Continue}]*$
```

Because `common_types.json` embeds this ECMA-262 Unicode property-escape pattern on `ComponentId` and `Extensions`, JSON Schema validators evaluating the published schemas must support `\p{XID_Start}` and `\p{XID_Continue}` (for example Ajv, or Python's `regex` package rather than the standard-library `re` module used by stock `jsonschema.Draft202012Validator`).

##### Examples

- **Valid**: `UserProfileCard`, `submit_form`, `item_id_1`, `_internal_state`
- **Invalid**:
  - `User Card` (violates `Pattern_White_Space`)
  - `1stItem` (violates initial `Nd`)
  - `submit-form`, `user#name`, `calc$val` (violates `Pattern_Syntax`)

#### Catalog Schema Rules and Conventions

To ensure catalog schemas can be translated reliably into alternative, LLM-friendly DSL formats (e.g., HTML-like XML, functional, or compact inline formats), cleanly mapped to type-safe renderer SDK representations, automatically parsed, and bound seamlessly across platforms, all v1.0 component and function catalog definitions MUST conform to the following strict structural constraints and conventions:

1. **Strict Top-Level vs. `$defs` Boundary:**
   - **Top-Level components and functions:** All component and function schemas MUST be declared directly under the top-level keys `"components"` and `"functions"` respectively.
   - **Catalog Union Definitions inside `$defs`:** Union definitions composed by renderers and single-catalog validators alongside the wire schemas (`agent_to_renderer.json` and `common_types.json`) MUST reside inside the `"$defs"` object at the catalog root. This strictly includes:
     - `anyComponent`: Union of the catalog's top-level component definitions (`#/$defs/anyComponent`).
     - `anyFunction`: Union of the catalog's top-level function definitions (`#/$defs/anyFunction`).
2. **Catalog-Scoped Leaf `$defs`:**
   - Custom leaf definitions (such as design system tokens, value unions, or shared object option schemas) MAY be declared under `"$defs"` at the catalog root alongside `anyComponent` and `anyFunction`.
   - Component schemas MUST NOT be defined inside `"$defs"` (including inside `allOf` wrappers); all UI components must be declared at the top level under `"components"`.
3. **Restricted `$ref` Targets:**
   - Component properties and leaf definitions MAY reference catalog-scoped leaf definitions using `#/$defs/<TypeName>` (where `<TypeName>` is not `anyComponent` or `anyFunction`).
   - Component schemas inside `anyComponent` and function schemas inside `anyFunction` reference top-level components and functions (e.g., `#/components/Text`, `#/functions/required`).
   - External `$ref` targets MUST reference the standard types inside `common_types.json` using the relative target format (`common_types.json#/$defs/...`). Allowed `$ref` targets are limited to the following schemas:
     - `ComponentId`
     - `Child`
     - `ChildList`
     - `DynamicString`
     - `DynamicNumber`
     - `DynamicBoolean`
     - `DynamicStringList`
     - `DynamicValue`
     - `AccessibilityAttributes`
     - `CheckRule`
     - `Checkable`
     - `Action`
     - `DataBinding`
     - `FunctionCall`
   - Any other external `$ref` target, such as a reference into another catalog, makes the catalog invalid. Implementations MUST report a catalog error when the catalog is loaded, and MUST NOT fetch the target over the network.

   > [!NOTE]
   > **Catalog Evolution and Protocol Compatibility**
   > While there are breaking changes to the catalog API between v0.9 and v1.0, v1.0 catalog definitions reference standard types using relative paths (`common_types.json#/$defs/<TypeName>`). This design allows v1.0 catalogs to potentially work against future protocol versions without requiring changes to catalog type paths.

4. **Component Discriminator Rule:**
   - Every component schema defined inside the `components` map must have a required property named `component` whose value is a constant (`const`) matching the key under which it is defined.
   - Example: The component defined at `components.Text` must declare:
     ```json
     "properties": {
       "component": {
         "const": "Text"
       }
     }
     ```
     This enables route-dispatch matching via the `discriminator` block inside `anyComponent` (designating `"propertyName": "component"`).
5. **Standard Component Structure & Scoped Combinators:**
   - Catalog components define their discriminator (`component: { const: "<Name>" }`) and local properties (e.g., its children, variant, specific layouts), and can optionally import common property sets (such as `Checkable`) via `$ref`.
   - Components MUST remain flat: declared as a single `type: "object"` with direct `properties`. Structural combinators (`oneOf`, `anyOf`, or non-trait `allOf`) MUST NOT be used at the component root.
   - Combinators (`oneOf`, `anyOf`) are scoped exclusively to leaf property types (such as design token definitions or value unions in `$defs` or property schemas).
   - Base component envelope properties (`id`, `@catalogId`, `@accessibility`, and `@metadata` via `ComponentCommon`) are composed at the envelope level in `agent_to_renderer.json` via `allOf` inside the `Component` definition (referenced by `ComponentsList`), and therefore MUST NOT be redundantly wrapped with `ComponentCommon` via `allOf` inside individual catalog component definitions.
6. **Strict Function Interface Pattern:**
   - Every function schema defined inside the `functions` map must validate a wire-level `FunctionCall` object. This requires:
     - A `properties` block with a `@call` property containing a constant of the function's name (e.g., `"@call": { "const": "email" }`).
     - An optional `args` property representing arguments (or absent if the function accepts no arguments).
     - Mandatory metadata fields outside the strict JSON validation properties to advertise interface details:
       - **`returnType`**: Must be a string enum indicating the return type (`string`, `number`, `boolean`, `array`, `object`, `validationResult`, `any`, or `void`).
       - **`allowedCallers`**: Must be a string enum indicating the authorized callers (`rendererOnly`, `agentOnly`, or `rendererOrAgent`). If omitted, it defaults to `rendererOnly`.
   - Base function envelope properties (`@call` and `catalogId` via `FunctionCommon`) are composed at the envelope level in `FunctionCall` (`common_types.json#/$defs/FunctionCall`) via `allOf`, and therefore MUST NOT be redundantly wrapped with `FunctionCommon` via `allOf` inside individual catalog function definitions.
7. **Strict Top-Level Schema Keys:**
   - To keep catalog schemas predictable and prevent custom extensions from polluting the global file space, a `catalog.json` file is restricted to the following root-level keys:
     - `$schema`
     - `$id`
     - `protocolVersion` (optional for backward compatibility; defaults to `"0.9"` if omitted, required for catalogs targeting `1.0` and beyond)
     - `title`
     - `description`
     - `catalogId`
     - `instructions`
     - `metadata` (optional; supports `metadata.extensions` for catalog-wide extension metadata)
     - `components`
     - `functions`
     - `$defs`
   - No other top-level keys are permitted.

8. **Deprecation Annotations:**
   - Components, functions, and individual properties may declare `deprecated: true` along with an optional human-readable `x-deprecated-reason` (string).

##### Example Schema Template

Below is an annotated, fully compliant `catalog.json` schema template (written in JSONC format with comments) representing a visual, complete model of these rules in action:

```jsonc
{
  // Strict Top-Level Schema Keys
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  "protocolVersion": "1.0",
  "title": "A2UI Basic Catalog Template",
  "description": "An annotated example showcasing structural rules and conventions.",
  "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
  "instructions": "Design instructions for LLMs when generating layouts under this catalog.",

  // Optional catalog-level metadata extensions
  "metadata": {
    "extensions": {
      "org_example_theme": {
        "primaryColor": "md.sys.color.primary",
      },
    },
  },

  // Top-level components declared under top-level "components" map.
  "components": {
    "Text": {
      "type": "object",
      "properties": {
        // Required "component" property must be a constant matching the component key.
        "component": {
          "const": "Text",
        },
        // Leaf properties can be standard JSON primitives or Dynamic wrappers
        "text": {
          "$ref": "common_types.json#/$defs/DynamicString",
          "description": "Text content to display.",
        },
        // Leaf property referencing a catalog-scoped design token $def
        "color": {
          "$ref": "#/$defs/ColorToken",
          "description": "Text color token.",
        },
        // Deprecated property.
        "rawContent": {
          "type": "string",
          "description": "Legacy unescaped text content.",
          "deprecated": true,
          "x-deprecated-reason": "Use 'text' property with Markdown formatting instead.",
        },
      },
      "required": ["component", "text"],
    },
  },

  // Top-level functions declared under top-level "functions" map.
  "functions": {
    "required": {
      "type": "object",
      "description": "Checks that the value is not null, undefined, or empty.",
      // Strict function metadata defined outside the properties block.
      "returnType": "validationResult",
      "allowedCallers": "rendererOnly",
      "properties": {
        // Function call schema requires constant with function's name.
        "@call": {
          "const": "required",
        },
        "args": {
          "type": "object",
          "properties": {
            "value": {
              "description": "The value to check.",
            },
          },
          "required": ["value"],
          "additionalProperties": false,
        },
      },
      "required": ["@call", "args"],
    },
  },

  // $defs contains catalog union definitions (anyComponent, anyFunction) and optional leaf definitions.
  // Custom component definitions inside $defs are strictly prohibited.
  "$defs": {
    "anyComponent": {
      "oneOf": [
        {
          // Local refs restricted to top-level components map.
          "$ref": "#/components/Text",
        },
      ],
      "discriminator": {
        "propertyName": "component",
      },
    },
    "anyFunction": {
      "oneOf": [
        {
          // Local refs restricted to top-level functions map.
          "$ref": "#/functions/required",
        },
      ],
    },
    // Catalog-scoped leaf definition (design token)
    "ColorToken": {
      "type": "string",
      "description": "Design token or hex color string.",
      "oneOf": [
        {
          "type": "string",
          "pattern": "^md\\.sys\\.color\\.[a-z0-9-]+$",
        },
        {
          "type": "string",
          "pattern": "^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$",
        },
      ],
    },
  },
}
```

#### Deprecating Catalog Properties

- **`deprecated`** (boolean, optional): Standard JSON Schema annotation indicating that a component, function, or property is deprecated.
- **`x-deprecated-reason`** (string, optional): Human-readable explanation of why the entity is deprecated and what to use instead.

### UI composition: the adjacency list model

The A2UI protocol defines the UI as a flat list of components. The tree structure is built implicitly using ID references. This is known as an adjacency list model.

Container components (like `Row`, `Column`, `List`, and `Card`) have properties that reference the `id` of their child component(s). The renderer is responsible for storing all components in a map (e.g., `Map<String, Component>`) and recreating the tree structure at render time.

This model allows the agent to send component definitions in any order. Rendering can begin as soon as the `root` component is defined, with the renderer filling in or updating the rest of the tree progressively as additional definitions arrive.

There must be exactly one component with the ID `root` in the component tree, acting as the root of the component tree. Until that component is defined, other component updates will have no visible effect, and they will be buffered until a root component is defined. Once a root component is defined, the renderer is responsible for rendering the tree in the best way possible based on the available data, skipping invalid references.

```mermaid
flowchart TD
    subgraph "Agent Stream"
        A("<b>updateComponents</b><br>components: [root, title, button]")
    end

    subgraph "Renderer-Side Buffer (Map)"
        C("root: {id: 'root', component: 'Column', children: ['title', 'button']}")
        D("title: {id: 'title', component: 'Text', text: 'Welcome'}")
        E("button: {id: 'button', component: 'Button', child: 'button_label'}")
    end

    subgraph "Rendered Widget Tree"
        F(Column) --> G(Text: 'Welcome')
        F --> H(Button)
    end

    A -- "Parsed and stored" --> C
    A -- "Parsed and stored" --> D
    A -- "Parsed and stored" --> E

```

#### Composition validation rules

To validate component nesting hierarchies, A2UI component catalogs support composition constraints via `allowedParents` and `allowedChildren`. You define these constraints on component type definitions in the catalog JSON Schema, and the renderer evaluates them against the component tree at runtime.

1. **Composition Constraints**:
   - `allowedParents` (array of strings, optional): The list of parent component type names that can contain this component type. If omitted, all parent component types are allowed.
   - `allowedChildren` (array of strings, optional): The list of child component type names allowed inside this container or slot. If omitted, all child component types are allowed.
2. **`"Surface"` Container Component**:
   - The protocol reserves the component type name `"Surface"` for the canonical surface container.
   - The `createSurface` message implicitly creates this container (`common_types.json#/$defs/Surface`) with `"child": "root"`. You cannot modify `Surface` using `updateComponents`.
   - Parent-child validation applies uniformly across the entire component tree, with `Surface` acting as the top-level container parent.
3. **Catalog Schema Examples**:
   - **Top-Level Component**: To restrict a component so it can appear only as the top-level component (`"id": "root"`) of a surface:
     ```json
     {
       "AppLayout": {
         "type": "object",
         "allowedParents": ["Surface"],
         "properties": {
           "component": {"const": "AppLayout"}
         }
       }
     }
     ```
   - **Top-Level or Container Union**: To allow a component as either the top-level component (`"id": "root"`) of a surface or a child of a specific container:
     ```json
     {
       "Card": {
         "type": "object",
         "allowedParents": ["Surface", "CanvasContainer"]
       }
     }
     ```
   - **Container-Restricted Components**: To restrict a child component so it can appear only within a specific parent container:
     ```json
     {
       "Menu": {
         "type": "object",
         "allowedChildren": ["MenuItem"]
       },
       "MenuItem": {
         "type": "object",
         "allowedParents": ["Menu"]
       }
     }
     ```
4. **Validation Error Codes**:
   - If a component is placed under an unallowed parent, the renderer emits a validation error message with `code` set to `"UNALLOWED_PARENT"`.
   - If an unallowed child component is placed inside a container, the renderer emits a validation error message with `code` set to `"UNALLOWED_CHILD"`.

### Defining actions

Interactive components (like `Button`) use an `action` property to define what happens when the user interacts with them. Actions can either trigger an event sent to the agent or execute a local renderer-side function.

#### Agent actions

To send an event to the agent, use the `event` property within the `action` object. It requires a `name` and supports an optional `userMessage` (`DynamicString`, resolved by the renderer into a human-readable string in the outbound `action` message) and an optional `context` object containing key-value parameters to dispatch to the agent.

```json
{
  "id": "submit_button",
  "component": "Button",
  "child": "submit_button_label",
  "action": {
    "event": {
      "name": "submit_form",
      "userMessage": "Submitted order #123",
      "context": {
        "itemId": "123"
      }
    }
  }
}
```

#### Local actions

To execute a local function, use the `functionCall` property within the `action` object. This property references a standard `FunctionCall` object. Functions declared with `requiresUserActivation: true` in their catalog definition (such as `openUrl`) MUST only execute when triggered by an active user gesture (e.g., inside an `action` handler); referencing them in a passive property binding or validation `CheckRule.condition` is blocked by the renderer (`code: "EXPRESSION_ERROR"`).

```json
{
  "id": "open_link_button",
  "component": "Button",
  "child": "open_link_button_label",
  "action": {
    "functionCall": {
      "@call": "openUrl",
      "args": {
        "url": {"@path": "/url"}
      }
    }
  }
}
```

## Data model representation: binding, scope

This section describes how UI components **represent** and reference data from the Data Model. A2UI relies on a strictly defined relationship between the UI structure (Components) and the state (Data Model), defining the mechanics of path resolution, variable scope during iteration.

### Path resolution & scope

Data bindings in A2UI are defined using **JSON Pointers** ([RFC 6901]). How a pointer is resolved depends on the current **Evaluation Scope**.

> **Note on progressive rendering:** During the initial streaming phase, data paths may resolve to `undefined` if the `updateDataModel` message containing that data has not yet arrived. Renderers should handle `undefined` values gracefully (e.g., by treating them as empty strings or showing a loading indicator) to support progressive rendering.

#### The root scope

By default, all components operate in the **Root Scope**.

- Paths starting with `/` (e.g., `/user/profile/name`) are **Absolute Paths**. They always resolve from the root of the Data Model, regardless of where the component is nested in the UI tree.
- **Path normalization**: Renderers normalize JSON Pointers by collapsing consecutive slashes (e.g., `//user//name` -> `/user/name`), stripping trailing slashes on non-root paths (e.g., `/user/` -> `/user`), and treating `""` or `.` in relative context as the current scope path (or root `/` when at the root scope). While `createSurface.dataModel` and `renderer_data_model.json` represent the wire root as a JSON object, `updateDataModel` at root `/` may replace the in-memory data model root with any JSON value (including primitives or arrays).

#### Collection scopes (relative paths)

When a container component (such as `Column`, `Row`, or `List`) utilizes the **Template** feature of `ChildList`, it creates a new **Child Scope** for each item in the bound array.

- **Template definition:** When a container binds its children to a path (e.g., `path: "/users"`), the renderer iterates over the array found at that location.
- **Scope instantiation:** For every item in the array, the renderer instantiates the template component.
- **Relative resolution:** Inside these instantiated components, any path that **does not** start with a forward slash `/` is treated as a **Relative Path**.
  - A relative path `firstName` inside a template iterating over `/users` resolves to `/users/0/firstName` for the first item, `/users/1/firstName` for the second, etc.

- **Mixing scopes:** Components inside a Child Scope can still access the Root Scope by using an Absolute Path.

#### Example: scope resolution

**Data model:**

```json
{
  "company": "Acme Corp",
  "employees": [
    {"name": "Alice", "role": "Engineer"},
    {"name": "Bob", "role": "Designer"}
  ]
}
```

**Component definition:**

```json
{
  "id": "employee_list",
  "component": "List",
  "children": {
    "path": "/employees",
    "componentId": "employee_card_template"
  }
},
{
  "id": "employee_card_template",
  "component": "Column",
  "children": ["name_text", "company_text"]
},
{
  "id": "name_text",
  "component": "Text",
  "text": { "@path": "name" }
  // "name" is Relative. Resolves to /employees/N/name
},
{
  "id": "company_text",
  "component": "Text",
  "text": { "@path": "/company" }
  // "/company" is Absolute. Resolves to "Acme Corp" globally.
}
```

#### Type conversion

When a non-string value is interpolated, the renderer converts it to a string:

- **Numbers/Booleans**: Standard string representation.
- **null/undefined**: An empty string `""`.
- **Objects/Arrays**: Stringified as JSON to ensure consistency across different renderer implementations.

### Two-way binding & input components

Interactive components that accept user input (`TextField`, `CheckBox`, `Slider`, `ChoicePicker`, `DateTimeInput`) establish a **Two-Way Binding** with the Data Model.

#### The read/write contract

Unlike static display components (like `Text`), input components modify the renderer-side data model immediately upon user interaction.

1.  **Read (Model -> View):** When the component renders, it reads its value from the bound `path`. If the Data Model is updated via `updateDataModel`, the component re-renders to reflect the new value.
2.  **Write (View -> Model):** When the user interacts with the component (e.g., types a character, toggles a box), the renderer **immediately** updates the value at the bound `path` in the local Data Model. If the path does not exist yet, the renderer creates it, so an input can be bound to a path the agent never initialized.

#### Reactivity

Because the local Data Model is the single source of truth, updates from input components are **reactive**.

- If a `TextField` is bound to `/user/name`, and a separate `Text` label is also bound to `/user/name`, the label must update in real-time as the user types in the text field.

#### Agent synchronization

It is critical to note that Two-Way Binding is **local to the renderer**.

- User inputs (keystrokes, toggles) do **not** automatically trigger network requests to the agent.
- The updated state is sent to the agent only when a specific **User Action** is triggered (e.g., a `Button` click).
- When an `action` is dispatched, the `context` property of the action can reference the modified data paths to send the user's input back to the agent.

#### Example: form submission pattern

1.  **Bind:** `TextField` is bound to `/formData/email`.
2.  **Interact:** User types "jane@example.com". The local model at `/formData/email` is updated.
3.  **Action:** A "Submit" button has the following action definition:

    ```json
    "action": {
      "event": {
        "name": "submit_form",
        "context": {
          "email": { "@path": "/formData/email" }
        }
      }
    }
    ```

4.  **Send:** When clicked, the renderer resolves `/formData/email` (getting "jane@example.com") and sends it in the `action` payload.

## Data model updates: synchronization and convergence

While the sections above describe how components reference data, this section defines how the Data Model itself is **updated** and synchronized.

To support reliable data synchronization between the Renderer and the Agent that created the surface, the A2UI protocol uses a simple synchronization mechanism controlled by the `sendDataModel` property in the `createSurface` message.

### Agent to renderer updates

The agent sends `updateDataModel` messages to modify the renderer's data model. These updates follow strict upsert semantics:

- If the path exists, the value is updated.
- If the path does not exist, the value is created.
- If the value is `null`, the key at that path is removed.
- Any write whose `path` uses a numeric array index greater than `10000` (on an existing or auto-vivified array, excluding no-op `null` deletions of absent paths) is rejected without mutating the data model, reporting `code: "DATA_ERROR"` (see [`updateDataModel`](#updatedatamodel)).

The `updateDataModel` message replaces the value at the specified `path` with the new content. If `path` is omitted (or is `/`), the entire data model for the surface is replaced.

**Properties:**

- `surfaceId` (string, required): The ID of the surface to update.
- `path` (string, optional): A JSON Pointer to the location in the data model to update. Defaults to `/`.
- `value` (any, required): The new value for the specified path. To delete the key/value at `path`, set `value` explicitly to `null`.

**Examples:**

_Update a specific field:_

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "surface_123",
    "path": "/user/firstName",
    "value": "Alice"
  }
}
```

_Remove a field:_

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "surface_123",
    "path": "/user/tempData",
    "value": null
  }
}
```

_Replace the entire data model:_

```json
{
  "version": "1.0",
  "updateDataModel": {
    "surfaceId": "surface_123",
    "value": {
      "user": {"firstName": "Alice", "lastName": "Smith"},
      "preferences": {"theme": "dark"}
    }
  }
}
```

### Renderer to agent updates

When `sendDataModel` is set to `true` for a surface, the renderer automatically appends the **entire data model** of that surface to the metadata of every message (such as `action` or user query) sent to the agent that created the surface. The data model is included using the transport's metadata facility (the exact location and format are defined by the specific transport binding). The payload follows the schema in [`renderer_data_model.json`](/specification/json/renderer_data_model.json).

- **Targeted Delivery**: The data model is sent exclusively to the agent that created the surface. Data cannot leak to other agents.
- **Trigger:** Data is sent only when a renderer-to-agent message is triggered (e.g., by a user action like a button click). Passive data changes (like typing in a text field) do not trigger a network request on their own; they simply update the local state, which will be sent with the next action.
- **Payload:** The data model is included in the transport metadata, tagged by its `surfaceId`.
- **Convergence:** The agent treats the received data model as the current state of the renderer at the time of the action.

## Renderer-side logic & validation

A2UI v1.0 generalizes renderer-side logic into **Functions**. These can be used for validation, data transformation, and dynamic property binding.

### Registered functions

The renderer supports a set of named **Functions** (e.g., `required`, `regex`, `email`, `add`, `concat`) which are defined in the JSON schema (e.g. `catalogs/basic/catalog.json`) alongside the component definitions. The agent references these functions by name in `FunctionCall` objects. This avoids sending executable code.

### Component Validation & Check Rules

Input components (like `TextField`, `ChoicePicker`) and interactive elements (like `Button`) can define a list of `@checks` (`CheckRule` objects).

A `CheckRule` contains a `condition` (a `DataBinding` path or a `FunctionCall`) and an optional `message` string. The `condition` evaluates to either a `ValidationResult` object (defined in [`catalog_definition.json#/$defs/ValidationResult`](/specification/json/catalog_definition.json)) or a primitive `boolean`.

#### `ValidationResult` Structure

Validation functions (declared with `"returnType": "validationResult"`) or data model bindings evaluate directly to a `ValidationResult` object:

- **`valid`** (`boolean`, required): Whether the check passed.
- **`code`** (`string`, optional): Machine-readable error code (e.g., `EXPIRED_CARD`, `OUT_OF_RANGE`).
- **`message`** (`string`, optional): Human-readable error or warning message to display.
- **`severity`** (`"error" | "warning" | "info"`, optional, default `"error"`).

Because `ValidationResult` permits additional unconstrained properties, validation functions and specialized components can extend the object with custom domain-specific metadata (such as suggested fix values, field paths, or retry parameters).

#### `DynamicBoolean` and `CheckRule` Coercion

To allow validation functions (`required`, `email`, `regex`, `length`, `numeric`, which return `ValidationResult`) to compose with boolean properties and functions accepting `DynamicBoolean` arguments (such as `and`, `or`, and `not`, which return `boolean`), renderers apply three coercion rules:

1. **`ValidationResult` → `boolean` in `DynamicBoolean`**:
   - Schema validation of a `DynamicBoolean` occurs on the written wire payload (which accepts a literal `boolean`, any `DataBinding`, or any `FunctionCall`) before nested expressions are evaluated.
   - At runtime, whenever a `DynamicBoolean` (such as an argument to `and`, `or`, `not`, or a boolean component property) evaluates to a `ValidationResult` object (an object with a boolean `valid` property), the renderer extracts `result.valid` as its boolean value.
   - Functions with `DynamicBoolean` arguments (including `and`, `or`, and `not`) therefore receive and return plain booleans. When a boolean combinator is used as a `CheckRule.condition`, the enclosing `CheckRule.message` provides the user-facing error message when the combinator returns `false`.
2. **`boolean` → `ValidationResult` in `CheckRule.condition`**:
   - When a `CheckRule.condition` evaluates to `true`, the renderer coerces it to `{"valid": true}`.
   - When a `CheckRule.condition` evaluates to `false`, the renderer coerces it to `{"valid": false, "message": <CheckRule.message>, "severity": "error"}`.
   - When a `CheckRule.condition` evaluates to a `ValidationResult` with `valid: false`:
     - If the `CheckRule.condition` is a `FunctionCall` and `CheckRule.message` is provided, `CheckRule.message` overrides `ValidationResult.message`; otherwise `ValidationResult.message` is used.
     - If the `CheckRule.condition` is a `DataBinding` (`@path`), `ValidationResult.message` takes precedence when present, and `CheckRule.message` is used as a fallback if `ValidationResult.message` is omitted.
     - In all cases, `severity` defaults to `"error"` if omitted.
3. **Any value → `boolean` in `DynamicBoolean`**:
   - This coercion applies wherever a `DynamicBoolean` is resolved, including component properties typed `DynamicBoolean` and `DynamicBoolean` function arguments (`and`, `or`, `not`, and any catalog function whose argument schema references `DynamicBoolean`), before the function runs:

     | Resolved value                                                 | Coerced `boolean`             |
     | :------------------------------------------------------------- | :---------------------------- |
     | `boolean`                                                      | Unchanged (`true` or `false`) |
     | `ValidationResult` (an object with a boolean `valid` property) | `result.valid`                |
     | `string` `"true"` or `"false"` (in any letter case)            | `true` or `false`             |
     | Any other `string`, including `""` and `"hello"`               | `false`                       |
     | `number` `0`                                                   | `false`                       |
     | Any other `number`                                             | `true`                        |
     | `null` or absent                                               | `false`                       |
     | Any other object or array                                      | `false`                       |

_Example Component Definition:_

```json
"@checks": [
  {
    "condition": {
      "@call": "validateCreditCard",
      "args": {
        "cardNumber": { "@path": "/payment/cardNumber" }
      }
    }
  }
]
```

_Example Dynamic `ValidationResult` Returned by `validateCreditCard`:_

```json
{
  "valid": false,
  "code": "EXPIRED_CARD",
  "message": "The card expiration date (05/24) has passed.",
  "severity": "error"
}
```

### Example: button validation

Buttons can also define `@checks`. If any check fails, the button is automatically disabled. This allows the button's state to depend on the validity of data in the model.

```json
{
  "id": "submit_button",
  "component": "Button",
  "child": "submit_button_label",
  "action": {
    "event": {
      "name": "submit_form"
    }
  },
  "@checks": [
    {
      "condition": {
        "@call": "and",
        "args": {
          "values": [
            {
              "@call": "required",
              "args": {"value": {"@path": "/formData/terms"}}
            },
            {
              "@call": "or",
              "args": {
                "values": [
                  {
                    "@call": "required",
                    "args": {"value": {"@path": "/formData/email"}}
                  },
                  {
                    "@call": "required",
                    "args": {"value": {"@path": "/formData/phone"}}
                  }
                ]
              }
            }
          ]
        }
      },
      "message": "You must accept terms AND provide either email or phone"
    }
  ]
}
```

## Basic Component Catalog

The [`catalogs/basic/catalog.json`] provides the baseline set of components and functions.

### Components

| Component         | Description                                                                                 |
| :---------------- | :------------------------------------------------------------------------------------------ |
| **Text**          | Displays text. Supports simple Markdown.                                                    |
| **Image**         | Displays an image from a URL.                                                               |
| **Icon**          | Displays a system-provided icon from a predefined list.                                     |
| **Video**         | Displays a video from a URL.                                                                |
| **AudioPlayer**   | A player for audio content from a URL.                                                      |
| **Row**           | A horizontal layout container.                                                              |
| **Column**        | A vertical layout container.                                                                |
| **List**          | A scrollable list of components.                                                            |
| **Card**          | A container with card-like styling.                                                         |
| **Tabs**          | A set of tabs, each with a title and child component.                                       |
| **Divider**       | A horizontal or vertical dividing line.                                                     |
| **Modal**         | A dialog that appears over the main content triggered by a button in the main content.      |
| **Button**        | A clickable button that dispatches an action. Supports 'primary' and 'borderless' variants. |
| **CheckBox**      | A checkbox with a label and a boolean value.                                                |
| **TextField**     | A field for user text input.                                                                |
| **DateTimeInput** | An input for date and/or time.                                                              |
| **ChoicePicker**  | A component for selecting one or more options.                                              |
| **Slider**        | A slider for selecting a numeric value within a range.                                      |

### Functions

> **Reserved Protocol Directives (`@` Prefix)**: The `@` prefix is strictly reserved for protocol-level directives and system context functions:
>
> - **`@path`**: Represents a dynamic data binding to a path in the data model (e.g. `{"@path": "/user/name"}`).
> - **`@call`**: Represents a catalog or system function invocation (e.g. `{"@call": "formatString", "args": {...}}`).
> - **`@index`**: Represents the universal system context function returning the 0-based iteration index during list template rendering (`{"@call": "@index"}`). Custom catalogs MUST NOT define functions prefixed with `@`.
>
> **Single-`@` Directive Rule**: Any key in a dynamic object matching `^@([^@]|$)` (a leading `@` that is not doubled, including a key consisting of `@` alone) that is not a recognized protocol directive is disallowed and rejected by renderers and validators. This reserves the single-`@` namespace for future protocol extensions without breaking backward compatibility.
>
> **Escaping via Prefix Doubling**: Plain objects that require literal property names starting with `@` must escape them by doubling the prefix: `"@@path"` evaluates to `"@path"`, `"@@type"` evaluates to `"@type"`, etc. Plain objects with `"path"` and `"call"` keys are literal objects and are never intercepted as dynamic bindings.

| Function           | Description                                                                     |
| :----------------- | :------------------------------------------------------------------------------ |
| **@index**         | Returns the 0-based index of the current item during template rendering.        |
| **required**       | Checks that the value is not null, undefined, or empty.                         |
| **regex**          | Checks that the value contains a match for a pattern in the A2UI regex dialect. |
| **length**         | Checks string or array length constraints.                                      |
| **numeric**        | Checks numeric range constraints.                                               |
| **email**          | Checks that the value is a valid email address.                                 |
| **formatString**   | Does string interpolation of data model values and registered functions.        |
| **formatNumber**   | Formats a number with grouping and precision.                                   |
| **formatCurrency** | Formats a number as a currency string.                                          |
| **formatDate**     | Formats a date/time using a pattern.                                            |
| **pluralize**      | Selects a localized string based on a numeric count.                            |
| **openUrl**        | Opens a URL in a browser (requires user activation).                            |
| **and**            | Logical AND operation on a list of boolean values or validation results.        |
| **or**             | Logical OR operation on a list of boolean values or validation results.         |
| **not**            | Logical NOT operation on a boolean value or validation result.                  |

### The `formatString` function

The `formatString` function supports embedding dynamic expressions directly within string properties. This allows for mixing static text with data model values and function results.

#### `formatString` syntax

Interpolated expressions are enclosed in `${...}`. To include a literal `${` in a string, it must be escaped as `\${`.

#### `formatString` data model binding

Values from the data model can be interpolated using their JSON Pointer path.

- `${/user/profile/name}`: Absolute path.
- `${firstName}`: Relative path (resolved against the current collection scope).

**Example:**

```json
{
  "id": "user_welcome",
  "component": "Text",
  "text": {
    "@call": "formatString",
    "args": {
      "value": "Hello, ${/user/firstName}! Welcome back to ${/appName}."
    }
  }
}
```

#### `formatString` renderer-side functions

Results of renderer-side functions can be interpolated. Function calls are identified by the presence of parentheses `()`.

- `${now()}`: A function with no arguments.
- `${formatDate(value:${/currentDate}, format:'yyyy-MM-dd')}`: A function with named arguments.

Arguments can be **Literals** (quoted strings, numbers, booleans, or `null`), or **Nested Expressions**.

Because `${...}` syntax cannot specify a `catalogId`, non-system function calls inside `${...}` (including nested calls inside their arguments) resolve against the catalog that the enclosing `formatString` call resolved to, even if the surface declares a different default `catalogId`. Reserved `@`-prefixed system functions (such as `${@index()}`) belong to no catalog and remain catalogless.

#### `formatString` nested interpolation

Expressions can be nested using additional `${...}` wrappers inside an outer expression to make bindings explicit or to chain function calls.

- **Explicit Binding**: `${formatDate(value:${/currentDate}, format:'yyyy-MM-dd')}`
- **Nested Functions**: `${upper(${now()})}`

#### `formatString` type conversion

When a non-string value is interpolated, the renderer converts it to a string:

- **Numbers/Booleans**: Standard string representation.
- **Null/Undefined**: An empty string `""`.
- **Objects/Arrays**: Stringified as JSON to ensure consistency across different renderer implementations.

### The `regex` function

The `regex` validation function evaluates a regular expression pattern in the **A2UI regex dialect** and applies a static safety check before matching. Any catalog function that accepts a regular expression pattern (`regex`, `regexCapture`, `split`) SHOULD use this dialect and safety check.

#### `regex` dialect

The dialect is a portable subset of ECMAScript `Pattern` syntax, evaluated in Unicode mode (`u`) with no other flags:

1. **Matching semantics**: Matching is case-sensitive. `.` matches any code point except U+000A, U+000D, U+2028, and U+2029. `^` and `$` match only at the start and end of the value (no multiline mode, and `$` does not match before a trailing newline). `\d`, `\w`, and `\b` are ASCII-only. `\s` is the ECMAScript WhiteSpace and LineTerminator set. The function uses search semantics: it returns valid when the pattern matches anywhere in the value, like `RegExp.prototype.test`.
2. **Allowed syntax**: Literals, `.`, character classes with ranges and negation, the class escapes `\d \D \w \W \s \S`, `\b \B`, control escapes `\t \n \v \f \r`, `\0` not followed by a digit, `\xHH`, `\uHHHH`, `\u{H...}`, identity escapes of syntax characters, capturing groups `( )`, non-capturing groups `(?: )`, non-nested lookahead `(?= )` and `(?! )`, alternation, and the quantifiers `* + ? {n} {n,} {n,m}` with optional lazy `?`.
3. **Not allowed**: Backreferences (`\1`-`\9`, `\k<name>`), lookbehind (`(?<=`, `(?<!`), nested lookahead (`(?=a(?=b))`), named groups (`(?<name>`), `\p{...}`/`\P{...}`, `\cX`, legacy octal escapes, and inline flags. A pattern that does not parse in this dialect, or uses a construct that is not allowed, fails with `code: "EXPRESSION_ERROR"`.

#### `regex` safety check

Before any matching, the renderer applies a static safety check and rejects the pattern with `code: "EXPRESSION_ERROR"` when:

1. It is longer than 256 code points.
2. A quantifier whose upper bound is above 1 applies to a subexpression that:
   - contains an unbounded quantifier (`*`, `+`, `{n,}`),
   - is nullable and can consume characters (such as `(a?){1000}` or `(a?)+`),
   - is zero-width and repeated unboundedly or more than 16 times (such as `(?:)+` or `(?:){65535}`), or
   - has internal backtracking ambiguity that amplifies across iterations past the bounded choice budget of 4,096 (such as `(a{1,2})+` or `(a{1,2}){30}`).
3. An alternation where two branches can start with the same character appears inside an unbounded quantifier, or inside a bounded quantifier whose cumulative branch factor exceeds 4,096. The cumulative branch factor multiplies all branches of the alternation across enclosing repeat bounds (for example, `^(?:a|ab|c){8}$` evaluates `3^8 = 6,561` and is rejected), and also multiplies by the quantifier's span (`max - min + 1`) when the repeated body's character set overlaps what can follow it or a lookahead (so `^(?:a|ab){11,12}c$` passes while `^(?:a|ab){11,12}a$` fails). Short bounded alternations such as `(?:foo|bar|baz){1,5}` remain accepted.
4. Adjacent or chained quantifiers can backtrack past the safety budget:
   - two unbounded quantifiers with overlapping character sets, or an unbounded quantifier and a variable bounded quantifier with span `max - min > 64` (so `^a+a{1,65}b$` passes while `^a+a{0,65}b$` fails) whose facing edge character set (`first` when following, `last` when preceding) overlaps the unbounded quantifier's character set, separated only by zero-width assertions or nullable items in one concatenation; or
   - a pattern whose worst-case backtracking estimate over a 4,096-code-point value (accounting for unanchored start-offset retries, chained quantifiers, and lookaheads after backtracking prefixes) exceeds 4,096 bounded choices or an implementation-defined work budget (for example, rejecting unanchored `.*a.*b` and chained `^.*a.*a.*a.*b$` while accepting anchored two-wildcard patterns such as `^.*foo.*bar$`).

`?` and `{0,1}` count as upper bound 1. A group whose only content is one quantified atom counts as that atom. Rule 3 compares the first-character sets of the branches after unwrapping groups.

A value longer than 4,096 code points does not match; `regex` returns `{"valid": false}` and reports no error.

#### `regex` examples

- **Accepted**: `^[a-z]+@[a-z]+\.com$`, `^(?=.*\d).{8,}$`, `\w+\s+\w+`, `^(?:foo|bar|baz){1,5}$`.
- **Rejected**: `(a+)+$`, `(a?){1000}a{1000}`, `(a{1,2})+` (rule 2), `(a|ab)*c`, `(a|ab){13}` (rule 3), `\d+\s*\d+`, `.*a.*b` (rule 4), `(?=a(?=b))` (nested lookahead), `(\w)\1` (backreference).

### The `@index` function

The `@index` function returns the 0-based index of the current item when rendering a dynamic list from a template. It is a universal system function available across all catalogs.

#### `@index` scope restriction

The `@index` function MUST ONLY be available when evaluating template items within a list rendering context (Collection Scope). When an expression evaluator encounters `@index()`, it inspects the active Evaluation Context chain starting from the current scope and walking upward. If one or more Collection Scopes are present (such as in nested list templates), `@index` resolves to the **innermost** enclosing template's 0-based iteration index. If called outside of template iteration (e.g., directly in the Root Scope), the error category depends on the evaluation phase:

- Static `{"@call": "@index"}` in a non-template component fails message validation with `code: "VALIDATION_FAILED"`.
- Dynamic `${@index()}` interpolated inside `formatString` (or resolved via `@path`) fails at runtime with `code: "EXPRESSION_ERROR"`.
- Direct or nested `@index` inside `callRendererFunction` fails with `code: "EXECUTION_ERROR"` in `rendererFunctionResponse.error`.

#### `@index` arguments

- `offset` (Optional, `number`): An offset added to the 0-based index. For example, `@index(offset: 1)` produces 1-based indexing (`1, 2, 3...`). Defaults to `0`.

#### Example usage

Displaying item positions inside a list row template:

```json
{
  "id": "todo_index",
  "component": "Text",
  "text": {
    "@call": "formatString",
    "args": {
      "value": "#${@index(offset: 1)}"
    }
  }
}
```

## Usage pattern: the prompt-generate-validate loop

The A2UI protocol is designed to be used in a three-step loop with a Large Language Model:

1.  **Prompt**: Construct a prompt for the LLM that includes:
    - The desired UI to be generated.
    - The A2UI JSON schema, including the component catalog.
    - Examples of valid A2UI JSON.

2.  **Generate**: Send the prompt to the LLM and receive the generated JSON output.

3.  **Validate**: Validate the generated JSON against the A2UI schema. If the JSON is valid, it can be sent to the renderer for rendering. If it is invalid, the errors can be reported back to the LLM in a subsequent prompt, allowing it to self-correct.

This loop allows for a high degree of flexibility and robustness, as the system can leverage the generative capabilities of the LLM while still enforcing the structural integrity of the UI protocol.

### Standard validation error format

If validation fails, the renderer (or the system acting on behalf of the renderer) should send an `error` message back to the LLM. To ensure the LLM can understand and correct the error, use the following standard format within the `error` message payload:

- `code` (string, required): Must be `"VALIDATION_FAILED"`, `"UNALLOWED_PARENT"`, or `"UNALLOWED_CHILD"`. Use `"UNALLOWED_PARENT"` if a component is placed under an unallowed parent, and `"UNALLOWED_CHILD"` if an unallowed child is placed inside a container.
- `surfaceId` (string, required): The ID of the surface where the error occurred.
- `path` (string, required): The JSON pointer to the field that failed validation (e.g. `/components/0/text`).
- `message` (string, required): A short one-sentence description of why validation failed.

**Example error message:**

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "surfaceId": "user_profile_card",
    "path": "/components/0/text",
    "message": "Expected stringOrPath, got integer"
  }
}
```

## Renderer-to-agent event messages

The protocol defines messages that the renderer can send to the agent to report user interactions, execution results of agent-initiated function calls, or renderer-side runtime errors. Every renderer-to-agent message must validate against the [`renderer_to_agent.json`] schema and contain exactly one of the following top-level keys: `action`, `callAgentFunction`, `rendererFunctionResponse`, or `error`.

### `action`

This message is sent when a user interacts with a component that has an agent action defined (such as a `Button`).

**Properties:**

- `name` (string, required): The name of the action.
- `surfaceId` (string, required): The unique ID of the surface where the event originated.
- `sourceComponentId` (string, required): The ID of the component that triggered the interaction.
- `catalogId` (string, optional): The catalog ID of the component that triggered the interaction, emitted when the source component belongs to a catalog other than the surface's default catalog.
- `timestamp` (string, required): An ISO 8601 timestamp representing when the event occurred.
- `userMessage` (string, optional): A human-readable message describing the action performed by the user, resolved from `action.event.userMessage`.
- `context` (object, required): A JSON object containing the key-value pairs of the action's context parameters, after resolving all dynamic data bindings.
- `metadata` (object, optional): Action-level metadata containing an optional `extensions` map (`common_types.json#/$defs/Extensions`).

**Example:**

```json
{
  "version": "1.0",
  "action": {
    "name": "submitForm",
    "surfaceId": "contact_form_1",
    "sourceComponentId": "submit_button",
    "timestamp": "2026-06-02T08:57:23Z",
    "userMessage": "Submitted contact form",
    "context": {
      "isSubscribed": true
    }
  }
}
```

### `callAgentFunction`

This message is sent by the renderer to execute a function remotely on the agent (e.g. verifying a provider ID or checking inventory availability).

**Function Location Resolution & Fallback Routing:**

When the renderer evaluates a `FunctionCall` (from an action handler, validation check, or dynamic value), it determines the execution target using implicit fallback routing:

1. **Catalog Resolution:** The renderer resolves the catalog the call runs in, from its explicit `catalogId` or the surface default `catalogId` (see [Mixable catalogs and component resolution logic](#mixable-catalogs-and-component-resolution-logic)). A call whose catalog cannot be resolved is a catalog error, and is not routed to the agent.
2. **Local Lookup:** A reserved system function (`@`-prefixed, such as `@index`) is always evaluated locally and MUST NOT be routed to the agent. Otherwise, the renderer checks whether it has a local implementation of the function in that catalog. A function counts as registered locally only if the renderer can execute it. If it can, the renderer enforces the function's `allowedCallers` and `requiresUserActivation` boundaries and executes it locally.
3. **Fallback to Agent RPC:** If the renderer has no local implementation, the renderer assumes it is an agent-side function and dispatches a `callAgentFunction` message over the protocol. This covers a function that the catalog does not declare, and a function that the catalog declares without the renderer implementing it (a schema-only declaration). For a declared function, the renderer first applies the declaration's boundaries: if it sets `allowedCallers: "agentOnly"`, or sets `requiresUserActivation: true` and the evaluation is not user-activated (such as a data binding or a check), the renderer MUST NOT dispatch the call and reports an `EXPRESSION_ERROR` instead. The renderer resolves the arguments before dispatching, and validates the arguments of a declared function against its schema; arguments that fail validation are reported as an `EXPRESSION_ERROR` and are not sent. Routing is a renderer-initiated call, so it applies to a schema-only function whose `allowedCallers` is `"rendererOnly"`, the default: that value only forbids the agent from calling the function with `callRendererFunction`.
   - **Sharing and caching:** For reactive evaluations (data bindings and checks), a renderer MAY share one in-flight call between identical calls (the same resolved `catalogId`, function name and `args`) on a surface, and MAY reuse the settled answer of such a call on that surface. Imperative evaluations (actions) MUST send a new `callAgentFunction` each time. An agent function with side effects should therefore be called from an action.
4. **Agent Error Handling:** If the agent does not recognize the function name (or if parameter validation fails on the server), the agent MUST return an `agentFunctionResponse` message containing an `error` payload (`code: "UNKNOWN_FUNCTION"` or `"INVALID_FUNCTION_CALL"`). The renderer then handles the error state locally (e.g., via component error boundaries or fallbacks).

Fallback routing only applies to function calls that the renderer accepts. A renderer that rejects payloads naming functions absent from its catalogs MUST declare the agent-side functions it expects, without implementing them, for those calls to reach the agent.

**Properties:**

- `callAgentFunction` (object, required):
  - `surfaceId` (string, required): The surface ID where the call originated.
  - `functionCallId` (string, required): A unique identifier for this invocation instance. The agent MUST copy this ID verbatim into the return `agentFunctionResponse`.
  - `callFunction` (object, required): The description of the function call (`@call`, `catalogId`, `args`). The renderer MUST set `catalogId` to the catalog the call resolved to, even when the originating `FunctionCall` omits it and relies on the surface default, so that the agent does not need to track each surface's default catalog. `args` carries the resolved argument values. For a function the catalog declares, `args` is the result of validating those values against the declared schema, with the schema's defaults applied.

**Example:**

```json
{
  "version": "1.0",
  "callAgentFunction": {
    "surfaceId": "contact_form_1",
    "functionCallId": "verify_provider_99",
    "callFunction": {
      "@call": "verifyProvider",
      "catalogId": "https://example.com/catalogs/healthcare.json",
      "args": {
        "providerId": "PRV-102"
      }
    }
  }
}
```

### `rendererFunctionResponse`

This message is sent by the renderer to return the execution result or error of an agent-initiated `callRendererFunction` request.

**Properties:**

- `rendererFunctionResponse` (object, required):
  - `functionCallId` (string, required): The unique invocation ID matching the initiating `callRendererFunction` call.
  - `value` (any, optional): The returned execution value of the function call. Functions whose `returnType` is `"void"` MUST return `"value": null` on success so the response satisfies the `value`-or-`error` contract.
  - `error` (object, optional): An error object containing `code` (string) and `message` (string) describing execution failure.

The payload MUST include either `value` or `error`.

**Example (Success):**

```json
{
  "version": "1.0",
  "rendererFunctionResponse": {
    "functionCallId": "get_device_resolution_123",
    "value": [1920, 1080]
  }
}
```

**Example (Failure):**

```json
{
  "version": "1.0",
  "rendererFunctionResponse": {
    "functionCallId": "get_device_resolution_123",
    "error": {
      "code": "EXECUTION_ERROR",
      "message": "Failed to query screen resolution."
    }
  }
}
```

### `error`

This message is sent by the renderer to report surface-level validation/integrity errors or envelope-level function invocation faults to the agent. (Standard `callRendererFunction` execution and boundary failures are returned via `rendererFunctionResponse.error`, as described above.)

**Properties:**

- `code` (string, required): The machine-readable error code. Standard wire error codes are:
  - `"VALIDATION_FAILED"`: Incoming message or component payload failed schema or structural validation (includes `path`).
  - `"UNALLOWED_PARENT"` / `"UNALLOWED_CHILD"`: Component hierarchy violated catalog parent/child constraints (includes `path`).
  - `"INTEGRITY_ERROR"`: State integrity violation (for example, creating a duplicate active surface ID or updating an unknown surface).
  - `"CATALOG_NOT_FOUND"`: Message-level or surface-level catalog lookup failed (for example, `createSurface` or `updateComponents` references an unregistered `catalogId`).
  - `"CATALOG_ERROR"`: Runtime expression-level catalog resolution error (for example, a function call cannot resolve its catalog during expression evaluation).
  - `"EXPRESSION_ERROR"`: Expression parsing, binding, or runtime evaluation error (including routed agent function failures and `requiresUserActivation` or `agentOnly` runtime boundary violations).
  - `"EXECUTION_ERROR"`: Local renderer function execution failure during an action or `callRendererFunction`.
  - `"INVALID_FUNCTION_CALL"`: Malformed or unauthorized `callRendererFunction` request (for example, `allowedCallers: "rendererOnly"`, unknown function, unknown catalog, or invalid arguments).
  - `"UNKNOWN_FUNCTION"`: Agent-side `agentFunctionResponse.error` code when the agent does not recognize the requested function.
  - `"RECURSION_LIMIT_EXCEEDED"`: Structural traversal depth (default `50`) or expression nesting depth (default `100`) exceeded.
  - `"DATA_ERROR"`: Invalid data model path or data mutation error.
  - `"INVALID_ACTION"`: Malformed or unresolvable action dispatch.
  - `"INVALID_RESERVED_KEY"`: Unrecognized or misplaced `@`-prefixed reserved key in a component or `DynamicValue` object.
- `message` (string, required): A short, human-readable description of the error.
- `surfaceId` (string, optional): The unique ID of the surface where the error occurred, or `""` (empty string) as a sentinel for envelope-level errors that are not associated with a specific surface. This field is mutually exclusive with `functionCallId` on the wire.
- `functionCallId` (string, optional): The unique ID of the function invocation that failed. This field is mutually exclusive with `surfaceId` on the wire and is used when reporting function invocation errors outside a `rendererFunctionResponse`.

**Example (Function Invocation Error):**

```json
{
  "version": "1.0",
  "error": {
    "code": "INVALID_FUNCTION_CALL",
    "message": "Malformed callRendererFunction payload.",
    "functionCallId": "delete_file_call_9"
  }
}
```

## Functions in A2UI Content Execution

In addition to top-level protocol RPC messages (`callRendererFunction` and `callAgentFunction`), functions in A2UI can be embedded directly within UI component trees and content definitions.

### 1. Polymorphic Function Usage in UI Content

`FunctionCall` objects can be used interchangeably across UI content bindings regardless of whether the target function executes locally on the renderer or remotely on the agent:

- **Dynamic Value Bindings:** A `FunctionCall` can compute dynamic property values (e.g. formatting a timestamp or fetching calculated user statistics).
- **Validation Rules (`Checkable`):** Components that support client validation (such as input fields) use `FunctionCall` objects inside check rules to perform validation logic.
- **Action Handlers (`Action`):** Component interaction handlers can execute a `FunctionCall` directly on click or trigger.

The component tree syntax is completely uniform. The renderer evaluates whether to execute the function locally or route a `callAgentFunction` RPC to the agent based on function target resolution rules.

### 2. Asynchronous Evaluation & Pending States

When a UI component binding or validation rule depends on a function that routes remotely to the agent (or executes an asynchronous renderer function):

1. **Async Evaluation:** The renderer dispatches the function call (e.g. emitting `callAgentFunction`) and enters an asynchronous evaluation state.
2. **Pending UI State:** The renderer maintains a pending/loading state for the affected component binding (e.g., displaying a loading indicator or preserving existing component values) while awaiting `agentFunctionResponse`.
3. **Value Resolution:** Upon receiving `agentFunctionResponse`, the renderer updates the local dynamic value or validation state with the returned `value`.

### 3. Failure Propagation & Recovery Rules

If a function call within a content pipeline fails (returns an `agentFunctionResponse` containing an `error` payload, throws a local execution error, times out, or triggers a transport error), the renderer applies the following recovery rules:

- **Dynamic Value Binding Failure:** The binding resolves to `null` (there is no declared fallback value in v1.0). The renderer reports an `error` with `code: "EXPRESSION_ERROR"`, including the call's `functionCallId` when a routed agent function failed or the `surfaceId` for a local evaluation failure. The component and its siblings stay mounted and keep resolving their other bindings.
- **Validation Rule Failure (`Checkable`):** The check evaluates to `{"valid": false, "message": <CheckRule.message>, "severity": "error"}`, using the error's message when `CheckRule.message` is omitted.
- **Action Pipeline Failure:** The renderer stops the remaining steps of that action, dispatches no further events from it, and reports an `error` (`code: "EXPRESSION_ERROR"` with the failed call's `functionCallId` when a routed agent function failed, or `code: "EXECUTION_ERROR"` with the `surfaceId` when a local renderer function ran and failed). Effects of steps that already ran are kept. The surface stays mounted. Whether the adapter also shows the failure to the user (inline message, toast) is the adapter's choice.

---

## Capabilities and metadata

In A2UI v1.0, capabilities and other metadata travel in **transport metadata** or a **transport handshake**, with each transport binding defining where they are placed rather than encoding them as first-class A2UI messages.

### Agent capabilities

An agent advertises its capabilities using the [`agent_capabilities.json`] schema. This indicates which catalogs it can generate UI for, and whether it accepts inline catalogs from the renderer. Each transport binding defines where this advertisement is carried.

**Properties:**

- `1.0` (object, required): The capability structure for version 1.0 of the A2UI protocol.
  - `supportedCatalogIds` (array of strings, optional): An array of strings identifying the Catalog Definition Schemas the agent can generate.
  - `acceptsInlineCatalogs` (boolean, optional, default `false`): Indicates if the agent can accept custom inline component/function catalogs in the renderer's capabilities metadata.

### Renderer capabilities

The `a2uiRendererCapabilities` object in transport metadata follows the [`renderer_capabilities.json`] schema to describe the renderer's capabilities.

Capabilities carried per message are scoped to that message's turn, and omitting them withdraws A2UI for that turn except where the transport binding defines a fixed-template fallback; capabilities carried at session setup are scoped to the session. Each transport binding states which applies (see [A2A capability scoping](/specification/extensions/a2a/docs/a2ui_extension_specification.md#capability-scoping) and [MCP capability resolution and fallback](/specification/extensions/mcp/docs/a2ui_extension_specification.md#server-capability-resolution-order-and-fallback)).

**Properties:**

- `1.0` (object, required): The capability structure for version 1.0 of the A2UI protocol.
  - `supportedCatalogIds` (array of strings, required): The string identifiers of supported component and function catalogs, ordered by renderer preference (preferred first).
  - `inlineCatalogs` (array, optional): An array of custom catalog definitions provided inline by the renderer. Functions defined within inline catalogs support declaring authorized callers (`allowedCallers: "rendererOnly" | "agentOnly" | "rendererOrAgent"`) to statically specify remote invocation safety.

### Renderer data model

When `sendDataModel` is enabled for a surface, the renderer includes the `a2uiRendererDataModel` object in the transport metadata, following the [`renderer_data_model.json`] schema.

**Properties:**

- `version` (string, required): Must be the constant `"1.0"`.
- `surfaces` (object, required): A map of surface IDs to their current local data models.

### Extensions

In A2UI v1.0, strict schema validation (`additionalProperties: false`) protects components and wire messages from unrecognized fields. To enable non-visual metadata (such as access constraints, audit tags, and telemetry identifiers, etc.) without allowing arbitrary properties that would weaken schema validation, A2UI defines a centralized `Extensions` type in `common_types.json#/$defs/Extensions`.

#### Architectural Principles

1.  **Optional Schema Fields**: All `metadata.extensions` fields are strictly optional on the wire. When omitted, they incur zero token overhead.
2.  **Parser Conformance Rule**: Conformant renderers MUST NOT reject payloads containing extension keys within an `extensions` object. Renderers MAY inspect and process extension keys they recognize, and MUST ignore unrecognized extension keys without error.
3.  **Unicode Identifiers (UAX #31) and Prefix Reservation**: Extension names MUST be valid [Unicode UAX #31] identifiers (`^[\p{XID_Start}_][\p{XID_Continue}]*$`). To prevent key collisions:
    - Official A2UI extensions are strictly reserved under the prefix `a2ui_`.
    - Third-party extensions MUST be prefixed with a distinct organization or product identifier separated by an underscore (e.g. an extension from a company with the domain `company.com` might be named `com_company_extension`).
      - Use of names derived from reversed domain names is encouraged for public facing extensions.
    - Extension namespace uniqueness is self-managed by extension authors; no central registry is maintained.

#### Wire Containers

A2UI defines optional `metadata.extensions` containers across five scopes:

- **Catalog Scope** (`metadata.extensions` in [`catalog_definition.json`]): Attach catalog-wide styling tokens, design system metadata, or configuration directly at the catalog root.
- **Surface Scope** (`createSurface.metadata.extensions` in [`agent_to_renderer.json`]): Attach surface-level security metadata, access policies, or telemetry session identifiers.
- **Component Scope** (`ComponentCommon.@metadata.extensions` in [`common_types.json`]): Attach component-instance styling overrides, telemetry markers, or custom validation rules.
- **Catalog Component Definition Scope** (`ComponentDefinition.metadata.extensions` in [`catalog_definition.json`]): Attach static component metadata or default telemetry tagging directly to catalog component schemas.
- **Action Egress Scope** (`action.metadata.extensions` in [`renderer_to_agent.json`]): Send client-side action attestations, audit signatures, or authorization tokens back to the agent when user actions are triggered.

#### SDK Accessor Pattern

Renderers and client SDKs expose surface and component metadata through a uniform set of properties, mutators, and change notifications. Names follow each language's conventions (for example `setMetadata` in TypeScript and `set_metadata` in Python), but the shape is the same everywhere:

- `metadata`: Read-only snapshot of the current metadata object containing `extensions`, exposed on the surface state model and on each component state model. `extensions` is a convenience view of `metadata.extensions`.
- `setMetadata(metadata)`: Validates every `extensions` key against UAX #31, stores a defensive copy, and notifies listeners when the value changes. Setting a structurally equal value is a no-op.
- `setExtension(key, value)` and `removeExtension(key)`: Set or delete a single extension key. Removing the last key clears `metadata` entirely.
- `onMetadataChanged`: An event source that fires whenever metadata changes, either from an incoming `updateComponents` message or from a local mutation.
- Resolved component nodes expose instance metadata as a read-only reactive value (for example `ComponentNode.metadata`), separate from the schema-defined component properties, so a metadata-only update never re-renders views that read only properties. Catalog component definition metadata is available statically from the resolved component implementation (`node.impl.metadata`).
- Outbound action dispatch accepts an optional `metadata` argument so renderers can attach `action.metadata.extensions` to the emitted action message.

An `updateComponents` message replaces a component definition in full, including its `@metadata`. A component update that omits `@metadata` clears any previously stored component metadata, and renderers notify metadata subscribers of that change.

[json pointer]: https://datatracker.ietf.org/doc/html/rfc6901
[rfc 6901]: https://datatracker.ietf.org/doc/html/rfc6901
[unicode uax #31]: https://www.unicode.org/reports/tr31/
[`agent_capabilities.json`]: ../json/agent_capabilities.json
[`agent_to_renderer.json`]: ../json/agent_to_renderer.json
[`catalog_definition.json`]: ../json/catalog_definition.json
[`catalogs/basic/catalog.json`]: ../../../catalogs/basic/v1/catalog.json
[`common_types.json`]: ../json/common_types.json
[`renderer_capabilities.json`]: ../json/renderer_capabilities.json
[`renderer_data_model.json`]: ../json/renderer_data_model.json
[`renderer_to_agent.json`]: ../json/renderer_to_agent.json
