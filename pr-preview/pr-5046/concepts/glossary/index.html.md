# Glossary

> Alphabetical reference of A2UI protocol, SDK, and generative UI terminology.

Canonical URL: https://a2ui.org/concepts/glossary/

A2UI (Agent to User Interface) uses specific terms for its wire protocol, client and server SDKs, and generative UI patterns, defined below in alphabetical order.

[A](#a) · [B](#b) · [C](#c) · [D](#d) · [E](#e) · [F](#f) · [G](#g) · [I](#i) · [M](#m) · [N](#n) · [P](#p) · [R](#r) · [S](#s)

<span id="a2ui-protocol-terms"></span>
<span id="a2ui-agent-terms"></span>
<span id="generative-ui-terms"></span>

## A

### A2UI

**Agent to User Interface**, an open-source generative UI framework (a platform-agnostic streaming protocol, native renderers, and agent SDKs) that lets [agents](#agent) generate stateful, native user interfaces across web, mobile, and desktop [renderers](#renderer) without sending executable code, HTML, or CSS over the wire.

See [Overview: How A2UI Works](https://a2ui.org/concepts/overview/) and the [v1.0 Protocol Specification](https://a2ui.org/specification/v1.0-a2ui/).

### A2UI message

A single JSON envelope exchanged between an [agent](#agent) and a [renderer](#renderer) over a streaming or request-response transport.

Messages flow in two directions: [`agent_to_renderer`](#agent_to_renderer) envelopes create or delete [surfaces](#surface), update [components](#component) and [data models](#data-model), invoke renderer functions, and return agent function results; [`renderer_to_agent`](#renderer_to_agent) envelopes dispatch user [events](#event), invoke agent functions, return renderer function results, and report validation or runtime errors. Because A2UI supports progressive delivery over streaming transports, a message stream may be in progress, completed, or interrupted if transport delivery stops early.

See [Messages](https://a2ui.org/concepts/messages/).

### A2UI tag

A delimiter tag in model-to-agent text output, such as `<a2ui>...</a2ui>` (used by the Express [inference format](#inference-format)) or `<a2ui-json>...</a2ui-json>` (used by the Direct JSON format), that marks the start and end of a structured UI block.

Because a single model response can interleave conversational prose with one or more UI blocks, the [Agent SDK](#agent-sdk) parser scans for A2UI tags to separate prose from raw UI blocks before compiling those blocks into [`agent_to_renderer`](#agent_to_renderer) messages.

See [Inference Formats](https://a2ui.org/concepts/inference-formats/).

### A2uiGenerator

The top-level coordinator class in an [Agent SDK](#agent-sdk) that holds the agent's supported `CatalogConfig` entries, optional prompt examples, and default [inference format](#inference-format) factory (`ExpressFormatFactory` by default).

For each session or request, calling `createProcessor` (in TypeScript and Dart) or `create_processor` (in Python) with the renderer's [capabilities](#capabilities) negotiates the active [catalogs](#catalog) and returns an `A2uiRequestProcessor` that generates system prompt instructions and parses and validates model responses against `RendererState`.

See [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk) and [How to Integrate A2UI into an Agent](https://a2ui.org/guides/agent-integration/).

### Action

An interaction handler property on a UI [component](#component) (such as `Button.action`), defined by [`common_types.json#/$defs/Action`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Action) in v1.0 and [`common_types.json#/$defs/Action`](https://a2ui.org/specification/v0.9.1/schemas/#common_types.json/$defs/Action) in v0.9.1.

An `Action` is a `oneOf` union that specifies one of two behaviors when a user interacts with the component:

1. An [`event`](#event) (`{"event": {"name": "...", "context": {...}}}`), which causes the renderer to resolve any bound values and send an outbound [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action) message in [`renderer_to_agent`](#renderer_to_agent) to notify the agent of user intent.
2. A [`functionCall`](#function-call) (`{"functionCall": {"@call": "...", "args": {...}}}` in v1.0, or `"call"` in v0.9.1), which invokes a [function](#function) without dispatching an `action` event message (in v1.0, running locally on the renderer or routing to the agent via [`callAgentFunction`](#callagentfunction) when unimplemented locally).

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [Defining actions](https://a2ui.org/specification/v1.0-a2ui/#defining-actions) in the protocol specification.

### Agent

<span id="a2ui-agent-and-a2ui-renderer"></span>
<span id="agent-architecture"></span>

The application or service that emits [`agent_to_renderer`](#agent_to_renderer) messages to build and update UI [surfaces](#surface) on a [renderer](#renderer), and processes inbound [`renderer_to_agent`](#renderer_to_agent) events and remote function calls.

To decide what UI and data to emit, an agent typically calls a large language model (LLM), coordinates specialized subagents behind an orchestrator, or runs deterministic application logic (for example, in regulated workflows or automated tests). An agent can run on a server over transports such as AG-UI, Agent-to-Agent (A2A), Model Context Protocol (MCP), Server-Sent Events (SSE), or WebSockets, or inside the same client process as the renderer. Agents may be stateful (retaining negotiated [catalogs](#catalog) and `RendererState` across turns) or stateless (receiving renderer [capabilities](#capabilities) and surface [data model](#data-model) metadata on every request).

See [Overview: How A2UI Works](https://a2ui.org/concepts/overview/) and [How to Integrate A2UI into an Agent](https://a2ui.org/guides/agent-integration/).

### Agent SDK

A first-party agent-side library (published for TypeScript, Python, and Dart on top of each language's [Core SDK](#core-sdk)) that manages an [agent](#agent)'s interaction with language models and [renderers](#renderer).

An Agent SDK loads and prunes [catalogs](#catalog) via [catalog transformers](#catalog-transformer), negotiates renderer [capabilities](#capabilities) through [`A2uiGenerator`](#a2uigenerator), generates model skills and system prompt snippets, compiles [inference format](#inference-format) output into wire JSON, and validates payloads against `RendererState` so errors can be fed back to the model for self-correction.

See [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk) for official package names and capabilities.

### agent_to_renderer

The v1.0 protocol [envelope schema](#envelope-schema) ([`agent_to_renderer.json`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json)) for messages streamed or returned from an [agent](#agent) to a [renderer](#renderer). In v0.9.1, this envelope schema is named [`server_to_client.json`](https://a2ui.org/specification/v0.9.1/schemas/#server_to_client.json).

Every v1.0 `agent_to_renderer` message sets `"version": "1.0"` (v0.9.1 uses `"version": "v0.9"` or `"v0.9.1"`) alongside one of six message keys:

1. [`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage) initializes a new [surface](#surface) (and in v1.0 can embed initial `components` and `dataModel` inline).
2. [`updateComponents`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateComponentsMessage) adds or replaces [component](#component) definitions in a surface's flat component list.
3. [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) inserts, replaces, or deletes (`"value": null` in v1.0; omitted `value` in v0.9.1) data at a JSON Pointer path in a surface's [data model](#data-model).
4. [`deleteSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/DeleteSurfaceMessage) removes a surface and its associated state.
5. [`callRendererFunction`](#callrendererfunction) (new in v1.0) invokes an authorized renderer-side [function](#function).
6. [`agentFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/AgentFunctionResponseMessage) (new in v1.0) returns the `value` or `error` for a [`callAgentFunction`](#callagentfunction) request.

See [Messages](https://a2ui.org/concepts/messages/) and [Envelope message structure](https://a2ui.org/specification/v1.0-a2ui/#envelope-message-structure) in the protocol specification.

### Agent turn

The sequence of [`agent_to_renderer`](#agent_to_renderer) messages (and any accompanying conversational text) sent by an [agent](#agent) in response to a user prompt or [`Event`](#event) before the agent waits for the next user input. The end of an agent turn is signaled by the transport layer rather than by an A2UI message.

See [Messages](https://a2ui.org/concepts/messages/) and [Transport decoupling](https://a2ui.org/specification/v1.0-a2ui/#transport-decoupling) in the protocol specification.

## B

### Basic catalog

The optional, general-purpose reference [catalog](#catalog) maintained by the A2UI project (`https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json` in v1.0, [`basic_catalog.json`](https://a2ui.org/specification/v1.0-basic-catalog-implementation-guide/#basic_catalog.json); `https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json` in v0.9.1, [`basic_catalog.json`](https://a2ui.org/specification/v0.9.1-basic-catalog-implementation-guide/#basic_catalog.json)).

The Basic catalog defines 18 standard [components](#component) (`Row`, `Column`, `List`, `Card`, `Tabs`, `Modal`, `Divider`, `Text`, `Image`, `Icon`, `Video`, `AudioPlayer`, `Button`, `TextField`, `CheckBox`, `ChoicePicker`, `Slider`, and `DateTimeInput`) and 14 [functions](#function) (`formatString`, `formatNumber`, `formatCurrency`, `formatDate`, `pluralize`, `required`, `regex`, `length`, `numeric`, `email`, `openUrl`, `and`, `or`, and `not`). Official [framework adapters](#framework-adapter) ship with a built-in implementation that applications can restyle, combine with custom domain catalogs, or replace altogether.

See [Catalogs](https://a2ui.org/concepts/catalogs/#the-basic-catalog) and [Basic Component Catalog](https://a2ui.org/specification/v1.0-a2ui/#basic-component-catalog) in the protocol specification.

## C

### @call

The reserved v1.0 protocol directive key in a [`FunctionCall`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/FunctionCall) object that names the catalog or system [function](#function) to invoke, for example `{"@call": "formatCurrency", "args": {"value": {"@path": "/price"}, "currency": "USD"}}`.

In v0.9.1, `FunctionCall` uses `"call"` without the `@` prefix ([`common_types.json#/$defs/FunctionCall`](https://a2ui.org/specification/v0.9.1/schemas/#common_types.json/$defs/FunctionCall)). Reserving the `@` prefix in v1.0 keeps plain JSON objects that have a `"call"` property from being treated as function calls; literal keys beginning with `@` inside `DynamicValue` objects are escaped by doubling the prefix (`"@@call"`).

See [Function call](#function-call), [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/), and [Functions](https://a2ui.org/specification/v1.0-a2ui/#functions) in the protocol specification.

### callAgentFunction

<span id="agentfunctionresponse"></span>

A v1.0 [`renderer_to_agent`](#renderer_to_agent) message ([`renderer_to_agent.json#/properties/callAgentFunction`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/callAgentFunction)) sent by a [renderer](#renderer) to execute an agent-side [function](#function) remotely, such as checking live inventory or verifying an identifier.

When the renderer resolves a [`FunctionCall`](#function-call)'s [catalog](#catalog) and finds no local implementation (provided the function is not an `@`-prefixed system function, is not declared `allowedCallers: "agentOnly"`, and passes any `requiresUserActivation` and declared argument schema checks), it sends `callAgentFunction` with `surfaceId`, a unique `functionCallId`, and `callFunction` (`@call`, the resolved `catalogId`, and evaluated `args`). The [agent](#agent) runs the function and replies with an [`agentFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/AgentFunctionResponseMessage) carrying the same `functionCallId` and either `value` or `error`. Not present in v0.9.1, where functions run only on the renderer.

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [`callAgentFunction`](https://a2ui.org/specification/v1.0-a2ui/#callagentfunction) in the protocol specification.

### callRendererFunction

<span id="rendererfunctionresponse"></span>

A v1.0 [`agent_to_renderer`](#agent_to_renderer) message ([`agent_to_renderer.json#/$defs/CallRendererFunctionMessage`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CallRendererFunctionMessage)) sent by an [agent](#agent) to execute a [function](#function) registered on the [renderer](#renderer), such as reading client state or triggering an authorized client operation.

The message carries a unique `functionCallId`, an optional `surfaceId` whose [data model](#data-model) provides the evaluation context (defaulting to an isolated empty root model `{}` when omitted), and `callFunction` with `@call`, a required `catalogId`, and optional `args`. Only functions declared with `allowedCallers` set to `"agentOnly"` or `"rendererOrAgent"` (and not requiring user activation) may be called by the agent. After executing or rejecting a well-formed call, the renderer returns a [`rendererFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/rendererFunctionResponse) with the matching `functionCallId` and either `value` or `error` (malformed envelopes report a top-level [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error) message carrying `functionCallId`). Not present in v0.9.1.

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [`callRendererFunction`](https://a2ui.org/specification/v1.0-a2ui/#callrendererfunction) in the protocol specification.

### Capabilities

<span id="capabilities-object"></span>

Metadata payloads exchanged via transport handshakes or per-message transport metadata (rather than as [A2UI messages](#a2ui-message)) that advertise which [catalogs](#catalog) each side supports:

1. Renderer capabilities ([`renderer_capabilities.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_capabilities.json), sent under the `a2uiRendererCapabilities` metadata key in v1.0; [`client_capabilities.json`](https://a2ui.org/specification/v0.9.1/schemas/#client_capabilities.json) under `a2uiClientCapabilities` in v0.9.1) declare `supportedCatalogIds` and optional `inlineCatalogs` nested under the protocol version key (`"1.0"` in v1.0, `"v0.9.1"` in v0.9.1, or `"v0.9"` in v0.9).
2. Agent capabilities ([`agent_capabilities.json`](https://a2ui.org/specification/v1.0/schemas/#agent_capabilities.json) in v1.0; [`server_capabilities.json`](https://a2ui.org/specification/v0.9.1/schemas/#server_capabilities.json) in v0.9.1) declare the agent's `supportedCatalogIds` and `acceptsInlineCatalogs` flag.

See [Overview: How A2UI Works](https://a2ui.org/concepts/overview/) and [Capabilities and metadata](https://a2ui.org/specification/v1.0-a2ui/#capabilities-and-metadata) in the protocol specification.

### Catalog

A versioned JSON Schema document ([`catalog_definition.json`](https://a2ui.org/specification/v1.0/schemas/#catalog_definition.json)) identified by a unique `catalogId` string (conventionally formatted as a URI) that defines the UI [components](#component), [functions](#function), and Markdown `instructions` shared between an [agent](#agent) and a [renderer](#renderer).

A catalog is an explicit allowlist: the agent uses it to construct model prompts and validate generated messages, while the renderer binds each declared component to a native UI widget and each local function to client code. Catalogs can define low-level primitives (such as `Row`, `Text`, and `Button` in the [Basic catalog](#basic-catalog)) or domain-specific components (such as `FlightSelector` or `HotelCheckout`). In v1.0, a single [surface](#surface) can mix components and functions from multiple catalogs by setting `catalogId` on individual entries.

See [Catalogs](https://a2ui.org/concepts/catalogs/), [How to Define a Catalog](https://a2ui.org/guides/defining-a-catalog/), and [The component catalog](https://a2ui.org/specification/v1.0-a2ui/#the-component-catalog) in the protocol specification.

### Catalog transformer

<span id="why-catalog-transformers-are-needed"></span>
<span id="example-catalog-transformers"></span>

An [Agent SDK](#agent-sdk) interface (`CatalogTransformer`) that filters or adapts a [catalog](#catalog) before prompt instructions are generated and validation schemas are compiled.

Pruning unused components and functions lowers prompt token consumption and restricts what UI capabilities a model can emit for a specific task or user role. Built-in implementations in the TypeScript, Python, and Dart Agent SDKs include `ComponentPruningTransformer` (which keeps an allowlist of component names) and `FunctionPruningTransformer` (which keeps an allowlist of function names). For composite components that the agent expands before transmission, see [Macro](#macro) and [`MacroExpander`](#macroexpander).

See [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk).

### CheckRule

<span id="validationresult"></span>

A client-side validation rule ([`common_types.json#/$defs/CheckRule`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/CheckRule) in v1.0; [`common_types.json#/$defs/CheckRule`](https://a2ui.org/specification/v0.9.1/schemas/#common_types.json/$defs/CheckRule) in v0.9.1) attached to input and interactive [components](#component) that include [`Checkable`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Checkable) (`@checks` in v1.0, `checks` in v0.9.1).

In v1.0, each `CheckRule` pairs a `condition` (a [`DataBinding`](#data-binding) or [`FunctionCall`](#function-call) evaluating to a [`ValidationResult`](https://a2ui.org/specification/v1.0/schemas/#catalog_definition.json/$defs/ValidationResult) object `{valid, code, message, severity}` or a boolean) with an optional fallback `message`; in v0.9.1, `condition` is a `DynamicBoolean` and `message` is required. Checks that fail with `"error"` severity (the default, and what a `false` boolean coerces to) mark the component invalid and disable controls such as `Button`, while `"warning"` and `"info"` results display non-blocking feedback.

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [Component Validation & Check Rules](https://a2ui.org/specification/v1.0-a2ui/#component-validation--check-rules) in the protocol specification.

### ChildList

The schema type ([`common_types.json#/$defs/ChildList`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/ChildList) in v1.0; [`common_types.json#/$defs/ChildList`](https://a2ui.org/specification/v0.9.1/schemas/#common_types.json/$defs/ChildList) in v0.9.1) used by container [components](#component) (such as `Column`, `Row`, and `List`) to hold multiple child components in a [surface](#surface)'s flat component list.

A `ChildList` property accepts one of two forms:

1. A static array of `ComponentId` strings (for example, `["header", "body", "footer"]`).
2. A collection template object `{"path": "/items", "componentId": "itemCard"}` that instantiates `componentId` once for each element of the array at `path` in the [data model](#data-model), establishing a collection scope for relative [`@path`](#path) bindings and [`@index`](#index) calls. Template objects use the plain property name `"path"` (not `"@path"`) in both v1.0 and v0.9.1.

See [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/#displaying-dynamic-lists-of-data) and [Collection scopes (relative paths)](https://a2ui.org/specification/v1.0-a2ui/#collection-scopes-relative-paths) in the protocol specification.

### Component

<span id="genui-component"></span>

A declarative UI element defined in a [catalog](#catalog) (such as `Card`, `Button`, `TextField`, or a domain-specific `FlightStatusCard`) and rendered as a native widget by a client [framework adapter](#framework-adapter).

Within a [surface](#surface), component instances are sent in `createSurface` or `updateComponents` as a flat adjacency list rather than a nested tree: each entry has a unique `id` (following Unicode UAX #31 identifier rules in v1.0), a `component` type name, optional `@catalogId`, `@accessibility` attributes, and `@metadata.extensions` (bare `accessibility` in v0.9.1), and references children by ID (`ComponentId` or [`ChildList`](#childlist)). Every rendered surface requires one component with `"id": "root"`, which mounts inside the reserved immutable `Surface` container ([`common_types.json#/$defs/Surface`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Surface)).

See [Catalogs](https://a2ui.org/concepts/catalogs/) and [Component model](https://a2ui.org/specification/v1.0-a2ui/#component-model) in the protocol specification.

### Core SDK

<span id="core-library"></span>
<span id="recommended-code-organization"></span>

The UI-framework-agnostic foundational library in each language, shared by both [Agent SDKs](#agent-sdk) and client [framework adapters](#framework-adapter).

The Core SDK implements protocol message models, `Catalog` schemas, reactive surface and [data model](#data-model) state containers (`SurfaceGroupModel`, `SurfaceModel`, `ComponentModel`, and `DataModel`, named `SurfaceViewModel` in Swift and `A2uiCoreSurfaceGroupModel`, `A2uiCoreSurfaceModel`, `A2uiCoreComponentRegistry`, and `A2uiCoreDataModel` in Kotlin, with `A2uiComponentModel` in `compose-runtime`), JSON Pointer resolution, [`@path`](#path) and [`@call`](#call) expression evaluation, [`MessageProcessor`](#messageprocessor), and payload validation.

See [Core SDK](https://a2ui.org/concepts/sdks/#core-sdk) for official package names across languages.

## D

### Data binding

<span id="data-reference"></span>

Connecting a [component](#component)'s dynamic property (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`, or `DynamicValue` in [`common_types.json`](https://a2ui.org/specification/v1.0/schemas/#common_types.json)) to a path in the surface's [data model](#data-model) via a [`DataBinding`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/DataBinding) object (`{"@path": "..."}` in v1.0, or `{"path": "..."}` in v0.9.1) instead of a literal value.

Display components (such as `Text`) use one-way reactive bindings that update whenever the bound path changes. Input components (such as `TextField`, `CheckBox`, and `Slider`) establish local two-way bindings that read the current value at the bound path and write user edits back to the local data model immediately without per-keystroke network traffic.

See [`@path`](#path), [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/), and [Data model representation: binding, scope](https://a2ui.org/specification/v1.0-a2ui/#data-model-representation-binding-scope) in the protocol specification.

### Data model

An isolated, reactive JSON state object maintained per [surface](#surface) on the [renderer](#renderer) and shared with the [agent](#agent) that owns the surface.

The agent populates or mutates the data model inline in `createSurface` (v1.0) or incrementally via [`updateDataModel`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/UpdateDataModelMessage) using [RFC 6901 JSON Pointers](https://datatracker.ietf.org/doc/html/rfc6901). Local user edits remain on the renderer until sent back to the agent selectively in [`Event`](#event) `context` bindings, as resolved arguments to agent-routed function calls ([`callAgentFunction`](#callagentfunction) in v1.0), or in full via transport metadata (`a2uiRendererDataModel` matching [`renderer_data_model.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_data_model.json) in v1.0; `a2uiClientDataModel` matching [`client_data_model.json`](https://a2ui.org/specification/v0.9.1/schemas/#client_data_model.json) in v0.9.1) when `createSurface` sets `"sendDataModel": true`.

See [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/) and [Data model updates: synchronization and convergence](https://a2ui.org/specification/v1.0-a2ui/#data-model-updates-synchronization-and-convergence) in the protocol specification.

### Decision model

A model that answers a batch of typed questions (yes or no, pick one option, score a value) in one call and returns a probability with each answer, instead of generating text token by token.

The experimental `a2ui-agent-experimental` package uses decision models to make the layout decisions an LLM otherwise makes while writing a screen.

See [How to Use Decision Models with A2UI](https://a2ui.org/guides/decision-models/).

## E

### Envelope schema

<span id="message-schema"></span>

A top-level JSON Schema that defines the outer wire structure (`"version"` plus a single message type key) for an [A2UI message](#a2ui-message) exchanged between an [agent](#agent) and a [renderer](#renderer), independent of which [catalog](#catalog) defines the UI [components](#component) and [functions](#function):

1. [`agent_to_renderer.json`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json) ([`agent_to_renderer`](#agent_to_renderer)) validates v1.0 messages from agent to renderer (`"version": "1.0"`).
2. [`renderer_to_agent.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json) ([`renderer_to_agent`](#renderer_to_agent)) validates v1.0 messages from renderer to agent (`"version": "1.0"`).
3. [`server_to_client.json`](https://a2ui.org/specification/v0.9.1/schemas/#server_to_client.json) validates v0.9.1 (and v0.8) messages from server (agent) to client (renderer), renamed to `agent_to_renderer.json` in v1.0.
4. [`client_to_server.json`](https://a2ui.org/specification/v0.9.1/schemas/#client_to_server.json) validates v0.9.1 (and v0.8) messages from client (renderer) to server (agent), renamed to `renderer_to_agent.json` in v1.0.

Each envelope schema also has companion JSON array (`*_list.json`) and object-wrapped array (`*_list_wrapper.json`) schemas for batched message delivery.

See [Messages](https://a2ui.org/concepts/messages/) and [Envelope message structure](https://a2ui.org/specification/v1.0-a2ui/#envelope-message-structure) in the protocol specification.

### Event

The agent-bound variant of a component [`Action`](#action) (`action.event` in [`common_types.json#/$defs/Action`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Action)) that notifies the [agent](#agent) of user intent, such as clicking a submit button or choosing an item.

An `event` object declares a required `name`, an optional `context` map of literal values or dynamic bindings, and (in v1.0) an optional `userMessage` (`DynamicString`). When triggered by the user (provided no component [`CheckRule`](#checkrule) fails with `"error"` severity), the [renderer](#renderer) resolves every binding in `context` and `userMessage` against the local [data model](#data-model) and emits an [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action) message in [`renderer_to_agent`](#renderer_to_agent) containing `name`, `surfaceId`, `sourceComponentId`, ISO 8601 `timestamp`, resolved `context`, and (in v1.0) optional `userMessage` and `metadata.extensions`.

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [`action`](https://a2ui.org/specification/v1.0-a2ui/#action) in the protocol specification.

## F

### Framework adapter

<span id="fw-adapter"></span>
<span id="renderer-sdk"></span>

A UI-framework-specific client library (also called a Renderer SDK), built on top of a [Core SDK](#core-sdk), that renders active surface state from [`MessageProcessor`](#messageprocessor) using native widgets in a target framework such as Flutter, React, Lit Web Components, Angular, SwiftUI, or Jetpack Compose.

Framework adapters include a built-in implementation of the [Basic catalog](#basic-catalog), map A2UI `AccessibilityAttributes` (`label`, `description`, `live`, `hidden`) to platform accessibility APIs, and let teams register custom [catalog](#catalog) component views and local [functions](#function) while the adapter handles reactive state updates.

See [Renderer SDK](https://a2ui.org/concepts/sdks/#renderer-sdk) for official package names and [How to Integrate A2UI into a Client](https://a2ui.org/guides/client-integration/).

### Function

<span id="renderer-function"></span>
<span id="agent-function"></span>

A named, typed operation declared in a [catalog](#catalog)'s `functions` map ([`catalog_definition.json#/$defs/FunctionDefinition`](https://a2ui.org/specification/v1.0/schemas/#catalog_definition.json/$defs/FunctionDefinition)) with an argument schema (`args`) and `returnType` (`"string"`, `"number"`, `"boolean"`, `"array"`, `"object"`, `"validationResult"`, `"any"`, or `"void"`). Functions execute logic without sending raw code between the [agent](#agent) and [renderer](#renderer).

In v1.0, whether a function call runs locally or on the agent depends on whether the renderer registers a local implementation, while `allowedCallers` (`"rendererOnly"` by default, `"agentOnly"`, or `"rendererOrAgent"`) and `requiresUserActivation` govern which side and gesture context may invoke it:

1. Renderer functions have a local implementation on the renderer and execute with zero network round-trips for tasks such as string and number formatting, input validation, boolean combinators, or user-gesture actions like `openUrl` (`requiresUserActivation: true`, which requires `"rendererOnly"`). Functions declared with `allowedCallers` set to `"agentOnly"` or `"rendererOrAgent"` (without `requiresUserActivation`) can also be invoked remotely by the agent via [`callRendererFunction`](#callrendererfunction); `"agentOnly"` functions still run on the renderer and cannot be bound to component properties or actions.
2. Agent functions (new in v1.0) have no local implementation on the renderer and execute on the agent for server-side tasks such as checking inventory or verifying credentials; when the renderer resolves a [`FunctionCall`](#function-call)'s catalog and finds no local implementation (whether or not the catalog declares the function, and provided the call is not `@`-prefixed, declared `"agentOnly"`, or blocked by `requiresUserActivation`), the renderer dispatches [`callAgentFunction`](#callagentfunction) and awaits `agentFunctionResponse`. (In v0.9.1, functions execute only on the renderer.)

An A2UI function is distinct from a language model tool:

| Aspect      | A2UI function                                                                              | LLM tool                                                              |
| :---------- | :----------------------------------------------------------------------------------------- | :-------------------------------------------------------------------- |
| Executor    | [Renderer](#renderer) (renderer functions) or [agent](#agent) (agent functions).           | Model host or agent environment outside the UI.                       |
| Timing      | During UI rendering, on user interaction, or as an explicit remote call over the protocol. | During model generation before or while producing a response.         |
| Purpose     | UI formatting, input validation, client-side effects, or UI-triggered server lookups.      | Model reasoning, web search, database queries, or backend operations. |
| Declaration | Declared in an A2UI [catalog](#catalog) with typed `args`, `returnType`, and caller rules. | Declared in a tool definition passed to the language model.           |

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/) and [Functions in A2UI Content Execution](https://a2ui.org/specification/v1.0-a2ui/#functions-in-a2ui-content-execution) in the protocol specification.

### Function call

An invocation of a catalog or system [function](#function) represented as a [`FunctionCall`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/FunctionCall) object with [`@call`](#call) in v1.0 (`"call"` in v0.9.1), an optional `catalogId` override, and optional `args`.

Function calls occur in four places across the protocol:

1. Dynamic component property bindings (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`, and `DynamicValue`), re-evaluated reactively when bound [data model](#data-model) paths change.
2. Validation rules ([`CheckRule`](#checkrule) `@checks[].condition` in v1.0, `checks[].condition` in v0.9.1), returning a `ValidationResult` or boolean to validate inputs and gate controls.
3. Component [`Action`](#action) handlers (`action.functionCall`), triggered by a user gesture.
4. Explicit remote procedure call envelopes ([`callRendererFunction`](#callrendererfunction) and [`callAgentFunction`](#callagentfunction) in v1.0).

See [Actions and Functions](https://a2ui.org/concepts/actions-and-functions/).

## G

### Generative UI patterns

<span id="known-patterns-of-genui"></span>

Common application layouts for presenting agent-generated [surfaces](#surface) (none of which are required by the A2UI protocol):

1. Chat: Generated surfaces appear in chronological order inside a vertically scrollable conversation view alongside text messages.
2. Canvas: A shared workspace where the user and [agent](#agent) iteratively inspect and update one or more persistent surfaces across turns.
3. Dashboard: Generated surfaces are arranged by topic or role rather than time and remain pinned in fixed regions of the screen.
4. Wizard: Generated surfaces appear step by step to gather structured input for a multi-stage task.

See [Overview: How A2UI Works](https://a2ui.org/concepts/overview/) and [How to Integrate A2UI into a Client](https://a2ui.org/guides/client-integration/).

## I

### @index

The reserved v1.0 universal system [function](#function) ([`common_types.json#/$defs/IndexSystemFunction`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/IndexSystemFunction)) that returns the 0-based index of the current item when rendering a [`ChildList`](#childlist) collection template, called as `{"@call": "@index"}` or `{"@call": "@index", "args": {"offset": 1}}` (or `${@index(offset: 1)}` inside `formatString`).

In nested collection templates, `@index` resolves to the innermost enclosing template's index; calling `@index` outside a list template fails evaluation (reporting `EXPRESSION_ERROR` on dynamic bindings or `EXECUTION_ERROR` in [`callRendererFunction`](#callrendererfunction)).

See [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/#displaying-dynamic-lists-of-data) and [The `@index` function](https://a2ui.org/specification/v1.0-a2ui/#the-index-function) in the protocol specification.

### Inference format

<span id="phases-of-parsing-of-model-to-agent-responses"></span>

The structured notation in which a language model writes UI blocks inside [A2UI tags](#a2ui-tag) before the [Agent SDK](#agent-sdk) compiles them into [`agent_to_renderer`](#agent_to_renderer) wire JSON.

Because inference formats are decoupled from the wire protocol, an agent can switch formats on [`A2uiGenerator`](#a2uigenerator) without modifying client renderers. Supported formats include Express (`ExpressFormatFactory`, the default compact positional DSL that cuts output tokens and decode latency), Direct JSON (`DirectJsonFormatFactory`, raw JSON message arrays with incremental stream healing), and experimental Python-only formats (Atom and Elemental).

When reading a model response (`parseResponse` / `parse_response` or streaming `openStream` / `open_stream`), the Agent SDK parser runs three stages:

1. Tag unwrapping (`unwrap`): Scans model output for opening and closing A2UI tags to separate conversational prose from raw UI blocks.
2. Compilation (`compile`): Translates each raw block from format notation into `agent_to_renderer` messages without checking catalogs or `RendererState`.
3. Validation and state tracking: `parseResponse` / `parse_response` and `openStream` / `open_stream` validate compiled messages against the active [catalogs](#catalog) and update `RendererState`.

See [Inference Formats](https://a2ui.org/concepts/inference-formats/).

## M

### Macro

A composite [component](#component) that exists only in the [agent](#agent): a function in the agent's code (decorated with `@macro` in the Python [Agent SDK](#agent-sdk)) that takes typed parameters and returns a tree of ordinary [catalog](#catalog) components.

The model sees a macro as one more component in its [inference format](#inference-format) and calls it in one line, such as `root = FlightCard("OS 87", "Vienna to New York", $/flight/status)`. Before the messages leave the agent, [`MacroExpander`](#macroexpander) runs the function and replaces the call with the components it returned, so the [renderer](#renderer) receives only components from catalogs it already supports and never learns that the macro existed. Macros cut output tokens, keep layouts consistent across turns, and can fill components with data the agent looks up from an identifier the model passes.

See [Using Macros](https://a2ui.org/guides/macros/) and [`MacroExpander`](#macroexpander).

### MacroExpander

An asymmetric catalog and message transformer in the Python [Agent SDK](#agent-sdk) (`a2ui.transformers.macros`) that adds [macros](#macro) to the catalog the model sees and expands macro calls in the agent's outgoing messages into standard [catalog](#catalog) components before they reach the [renderer](#renderer).

`MacroExpander.transform_to_inference_catalog` augments a base catalog with component schemas synthesized from `@macro` function type annotations and docstrings for model prompting, and `MacroExpander.transform_to_transport` expands macro components emitted by the model into primitive `createSurface` and `updateComponents` subtrees so renderers need no custom widget code.

See [Using Macros](https://a2ui.org/guides/macros/) and [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk).

### MessageProcessor

The stateful controller class in each language's [Core SDK](#core-sdk) (`A2uiMessageProcessor` in Kotlin) that processes incoming [`agent_to_renderer`](#agent_to_renderer) (and v0.9.1 `server_to_client`) message streams.

`MessageProcessor` validates incoming payloads against registered [catalogs](#catalog), mutates reactive surface and [data model](#data-model) state containers (`SurfaceGroupModel`, `SurfaceModel`, `ComponentModel`, and `DataModel`, named `SurfaceViewModel` in Swift and `A2uiCoreSurfaceGroupModel`, `A2uiCoreSurfaceModel`, `A2uiCoreComponentRegistry`, and `A2uiCoreDataModel` in Kotlin, with `A2uiComponentModel` in `compose-runtime`), resolves JSON Pointers and [`@call`](#call) expressions, enforces function caller and user-activation rules, emits outbound [`renderer_to_agent`](#renderer_to_agent) messages (`action`, `callAgentFunction`, `rendererFunctionResponse`, and `error`), and builds renderer [capabilities](#capabilities) and `a2uiRendererDataModel` metadata snapshots.

See [Core SDK](https://a2ui.org/concepts/sdks/#core-sdk) and [How to Integrate A2UI into a Client](https://a2ui.org/guides/client-integration/).

## N

### NoAI information

Data categorized by an application as inaccessible to AI models and [agents](#agent), such as payment card details, credentials, or regulated personal records.

Which fields count as NoAI information depends on the product and workflow (for example, medical history may be excluded from AI context in a billing app while required in a clinical diagnostic tool). In generative UI interfaces, keeping NoAI inputs outside agent-bound [`Event`](#event) `context` maps, outside arguments to function calls that can route to the agent via [`callAgentFunction`](#callagentfunction), and off `"sendDataModel": true` surfaces (while visually distinguishing AI-connected inputs from private inputs) lets end users see which data can reach a model.

See [Synchronizing state back to the agent](https://a2ui.org/concepts/data-binding/#synchronizing-state-back-to-the-agent) in Data Model and Data Binding.

## P

### @path

The reserved v1.0 protocol directive key in a [`DataBinding`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/DataBinding) object that points to a value in a surface's [data model](#data-model) using an [RFC 6901 JSON Pointer](https://datatracker.ietf.org/doc/html/rfc6901), such as `{"@path": "/reservation/guestEmail"}`.

A path starting with `/` resolves from the root of the surface data model, while a path without a leading slash (such as `{"@path": "guestName"}`) resolves relative to the current item in an enclosing [`ChildList`](#childlist) collection template. In v0.9.1, `DataBinding` uses `"path"` without the `@` prefix ([`common_types.json#/$defs/DataBinding`](https://a2ui.org/specification/v0.9.1/schemas/#common_types.json/$defs/DataBinding)). Even in v1.0, `updateDataModel.path` and `ChildList` template `path` use plain `"path"` because they are fixed schema fields rather than dynamic value unions.

See [Data binding](#data-binding), [Data Model and Data Binding](https://a2ui.org/concepts/data-binding/), and [Path resolution & scope](https://a2ui.org/specification/v1.0-a2ui/#path-resolution--scope) in the protocol specification.

## R

### Renderer

The client-side runtime inside a host application that advertises supported [catalogs](#catalog) via [capabilities](#capabilities), applies [`agent_to_renderer`](#agent_to_renderer) messages through [`MessageProcessor`](#messageprocessor), renders [surfaces](#surface) as native widgets via a [framework adapter](#framework-adapter), maintains per-surface [data models](#data-model), runs local [functions](#function), and sends [`renderer_to_agent`](#renderer_to_agent) messages back to the [agent](#agent).

See [Renderer SDK](https://a2ui.org/concepts/sdks/#renderer-sdk) and [How to Integrate A2UI into a Client](https://a2ui.org/guides/client-integration/).

### renderer_to_agent

The v1.0 protocol [envelope schema](#envelope-schema) ([`renderer_to_agent.json`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json)) for messages sent from a [renderer](#renderer) to an [agent](#agent). In v0.9.1, this envelope schema is named [`client_to_server.json`](https://a2ui.org/specification/v0.9.1/schemas/#client_to_server.json).

Every v1.0 `renderer_to_agent` message sets `"version": "1.0"` (v0.9.1 uses `"version": "v0.9"` or `"v0.9.1"`) alongside one of four message keys:

1. [`action`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/action) dispatches a user-triggered [`Event`](#event) with its resolved `context`.
2. [`callAgentFunction`](#callagentfunction) (new in v1.0) requests remote execution of an agent-side [function](#function).
3. [`rendererFunctionResponse`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/rendererFunctionResponse) (new in v1.0) returns the `value` or `error` for an agent-initiated [`callRendererFunction`](#callrendererfunction) request.
4. [`error`](https://a2ui.org/specification/v1.0/schemas/#renderer_to_agent.json/properties/error) reports validation errors (`VALIDATION_FAILED`, `UNALLOWED_PARENT`, `UNALLOWED_CHILD`) or runtime faults (`EXPRESSION_ERROR`, `EXECUTION_ERROR`, `INTEGRITY_ERROR`, `INVALID_FUNCTION_CALL`), allowing the agent to prompt the model for self-correction.

See [Messages](https://a2ui.org/concepts/messages/) and [Renderer-to-agent event messages](https://a2ui.org/specification/v1.0-a2ui/#renderer-to-agent-event-messages) in the protocol specification.

## S

### Surface

An isolated, non-nesting UI region created with a globally unique `surfaceId` via [`createSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/CreateSurfaceMessage), populated with a flat adjacency list of [components](#component) rooted at `"id": "root"`, backed by its own [data model](#data-model), and removed via [`deleteSurface`](https://a2ui.org/specification/v1.0/schemas/#agent_to_renderer.json/$defs/DeleteSurfaceMessage).

Creating a surface implicitly instantiates the reserved immutable `Surface` container ([`common_types.json#/$defs/Surface`](https://a2ui.org/specification/v1.0/schemas/#common_types.json/$defs/Surface)) with `"child": "root"`. Surfaces cannot nest inside one another, though a host application can display multiple surfaces at the same time (such as separate cards in a chat timeline or panels in a dashboard).

See [Overview: How A2UI Works](https://a2ui.org/concepts/overview/), [Messages](https://a2ui.org/concepts/messages/), and [`createSurface`](https://a2ui.org/specification/v1.0-a2ui/#createsurface) in the protocol specification.
