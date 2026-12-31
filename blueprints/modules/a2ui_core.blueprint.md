---
name: a2ui_core
type: module
description: Core SDK specification for catalog representation, reactive state models, structural validation, and message processing.
---

# A2UI Core SDK Specification

This document describes the detailed programmatic specification and architecture of the A2UI Core SDK. The Core SDK serves as the foundational data, state, and processing layer of A2UI.

This layer handles JSON parsing, state models, JSON pointers, catalogs, and schemas. This logic remains completely framework-agnostic, allowing it to be implemented identically across all target environments (including [**agent**](../../docs/site/src/content/docs/concepts/glossary.mdx#a2ui-agent-and-a2ui-renderer)-side or headless languages where there is no [**renderer**](../../docs/site/src/content/docs/concepts/glossary.mdx#a2ui-agent-and-a2ui-renderer)).

For a high-level overview of the entire A2UI ecosystem (including the Inference SDK and [Framework Adapter](../../docs/site/src/content/docs/concepts/glossary.mdx#fw-adapter) structure), see the [A2UI Unified SDK Architecture](../../specification/v0_9_1/docs/sdks_spec.md). For UI framework integration and rendering details, see the [A2UI Framework Adapter Blueprint](a2ui_framework_adapter.blueprint.md).

Terms in **bold** on first use are defined in the [Glossary](../../docs/site/src/content/docs/concepts/glossary.mdx).

---

## 1. Core SDK Role & Architecture

The A2UI Core SDK acts as the central state coordinator. It is designed to represent core concepts and behaviors described in the A2UI specification, without any UI rendering logic.

Its core responsibilities include:

1. **[Catalog](../../docs/site/src/content/docs/concepts/glossary.mdx#catalog) Representation:** Define `Catalog` structures and pure technical [**component**](../../docs/site/src/content/docs/concepts/glossary.mdx#genui-component) metadata/schemas (`ComponentApi`, `FunctionApi`). See [Catalog Layer](#a-catalog-layer-a2uicorecatalog).
2. **Protocol Definitions:** Model strongly-typed inbound and outbound message structures (e.g., `RendererToAgent`, `AgentToRenderer`, etc.). See [Protocol Models & Serialization](#protocol-models--serialization).
3. **[Surface](../../docs/site/src/content/docs/concepts/glossary.mdx#surface) State Containers:** Track mutable, long-lived rendering states via `SurfaceModel`, `ComponentModel`, and `DataModel`. See [The State Models](#the-state-models).
4. **Message Processor:** Parse inbound message sequences to mutate local state containers via `MessageProcessor`. See [`MessageProcessor`](#messageprocessor).
5. **JSON Pointer Scope:** Standardize relative pointer evaluation and reactivity via scoped context managers. See [`DataModel`](#datamodel).
6. **Validation:** Performs structural JSON Schema checks, reference checks, loop/recursion analysis, and layout integrity checks. See [Validation Layer](#c-validation-layer-a2uicorevalidation).
7. **Resolution:** Resolves bound context paths and binds state variables to components for local evaluation. See [Resolution Layer](#f-resolution-layer-a2uicoreresolution).
8. **Multi-Version Protocol Branching:** Supports multiple versions of the protocol. See [Version Adapters](#version-adapters-a2uicoreprocessingadapters).
9. **Mixable Catalog Surface Resolution (v1.0+):** Tracks every catalog a surface may draw from, and resolves per-component `@catalogId` and per-function `catalogId` overrides against that set rather than against a single surface-wide default. See [Mixable catalogs and component resolution logic](../../specification/v1_0/docs/a2ui_protocol.md#mixable-catalogs-and-component-resolution-logic).
10. **Bidirectional RPC Execution (v1.0+):** Coordinates asynchronous and synchronous remote function calls between renderers and server agents via `RpcHandler` (only available starting from version 1.0), managing correlation IDs, timeouts, cancellation callbacks, permission boundaries, and lifecycle disposal. See [Bidirectional RPC Layer](#d-bidirectional-remote-procedure-call-rpc-layer-a2uicorerpc).

### Package Boundary & Non-Goals

Core implements the responsibilities above and nothing beyond them. Functionality that the [Agent SDK](a2ui_agent.blueprint.md) or [Framework Adapter](a2ui_framework_adapter.blueprint.md) blueprint assigns to its own layer does not belong in core, even where core defines the types that functionality would operate on. Those two blueprints are the reference for what each layer owns.

Protocol version coverage is per implementation rather than a property of this blueprint. The Dart SDK does not implement v0.8 while the Python and TypeScript SDKs retain v0.8 for backward compatibility.

---

### A. High-Level Layer Architecture

```mermaid
graph TD
    Processing["Processing Layer<br/>(a2ui.core.processing)"]
    Rpc["RPC Layer<br/>(a2ui.core.rpc)"]
    Validation["Validation Layer<br/>(a2ui.core.validation)"]
    State["State Layer<br/>(a2ui.core.state)"]
    Catalog["Catalog Layer<br/>(a2ui.core.catalog)"]
    Resolution["Resolution Layer<br/>(a2ui.core.resolution)"]
    Schema["Schema Layer<br/>(a2ui.core.schema)"]
    Exceptions["Common & Exceptions<br/>(a2ui.core.exceptions)"]

    Processing --> Rpc
    Processing --> Validation
    Processing --> State
    Processing --> Catalog
    Rpc --> Catalog
    Rpc --> Schema
    Rpc --> Exceptions
    Validation --> Catalog
    Validation --> Schema
    State --> Exceptions
    Catalog --> Schema
    Catalog --> Exceptions
    Resolution --> State
    Resolution --> Exceptions
```

### B. Runtime Object Architecture & Consumer Binding

The diagram below illustrates how consumers (both Framework Renderers and Server Agents / Agent SDKs) interact with `MessageProcessor` and inspect the reactive layout state:

```mermaid
graph TD
    subgraph Consumers["Consumers (Renderer & Agent)"]
        subgraph Renderer["Framework Renderer"]
            SR["Surface Renderer"]
            NR_R["NodeResolver"]
            BW["Button Widget"]
            CN_R["ComponentNode"]
            SR -->|Resolves view tree via| NR_R
            NR_R -->|Yields living| CN_R
            BW -->|Subscribes to| CN_R
        end
        subgraph Agent["Server Agent / Agent SDK"]
            SA["Server Agent / Runner"]
            NR_A["NodeResolver"]
            CN_A["ComponentNode"]
            SA -->|Inspects state via| NR_A
            NR_A -->|Yields living| CN_A
        end
    end

    subgraph Core["Data & Processing Layer (a2ui.core)"]
        MP["MessageProcessor"]
        RPC["RpcHandler"]
        VAL["PayloadValidator"]
        SGM["SurfaceGroupModel"]
        SM["SurfaceModel"]
        SCM["SurfaceComponentsModel"]
        DM["DataModel"]
        CM["ComponentModel"]

        MP -->|Delegates RPC requests via| RPC
        MP -->|1. Resolves each item's catalog, checks it via| VAL
        MP -->|2. Mutates state models| SGM
        RPC -->|Emits outbound responses via| MP
        SGM --> SM
        SM --> SCM
        SM --> DM
        SCM --> CM
    end

    subgraph CatInfra["Catalog Infrastructure"]
        CAT["Catalog"]
    end

    Renderer -->|Sends protocol messages| MP
    Renderer -->|Binds to surface state| SM
    Agent -->|Evaluates UI tree| SGM
    MP -->|Resolves catalogs from| CAT
    SM -.->|Holds reference to| CAT
    NR_R -->|Resolves widgets via| CAT
    NR_A -->|Resolves widgets via| CAT
```

---

## 2. Directory & Package Structure

The core modular components are organized within the `a2ui.core` namespace. Public interfaces are exposed cleanly across the package layers:

```text
a2ui/core/
├── exceptions                      # Root exception hierarchy & RPC error codes
├── common/                         # Shared primitives with no layer dependencies
│   ├── events                      # EventSource / listener plumbing
│   ├── semver                      # Protocol version comparison
│   └── thinking                    # remove_a2ui_thinking
├── expressions/                    # Protocol-version-agnostic expression parser
├── basic_catalog/                  # Bundled default components and functions
│   ├── v0_8/                       # Conforms to spec v0.8
│   ├── v0_9/                       # Conforms to spec v0.9, v0.9.1
│   ├── v1_0/                       # Conforms to spec v1.0
│   └── locale_formatting           # CLDR locale rules Babel does not implement
├── catalog/                        # Catalog declarations
│   ├── catalog                     # Catalog base class & inlining
│   ├── components                  # Component declarations & API
│   ├── functions                   # Function declarations & implementations
│   └── system_functions            # Runtime-supplied '@' functions, shared by all versions
├── state/                          # Reactive Layout State Models
│   ├── component_model             # Component property structures
│   ├── data_model                  # Value dictionary binding paths
│   ├── surface_model               # Single UI surface container
│   ├── surface_components_model    # Inlined graph topology & integrity checks
│   └── surface_group_model         # Collection of active surfaces
├── processing/                     # Mutation processing engine
│   ├── message_processor           # Single MessageProcessor entrypoint
│   ├── operations                  # InternalOperation union (version-neutral vocabulary)
│   └── adapters/                   # Spec Version Adapters
│       ├── base                    # VersionAdapter interface & ProtocolVersion enum
│       ├── factory                 # VersionAdapterFactory (hardcoded adapter resolution)
│       ├── v0_8                    # v0.8 adapter
│       ├── v0_9                    # v0.9 adapter
│       └── v1_0                    # v1.0 adapter
├── rpc/                            # Bidirectional Remote Procedure Call engine
│   └── rpc_handler                 # RpcHandler isolating RPC lifecycle, timeout, & callbacks
├── validation/                     # Layout validation layer
│   ├── validator                   # Core PayloadValidator class
│   └── catalog_schema_validator    # JSON schema catalog validator
├── resolution/                     # View Tree Resolution & Rendering Engine
│   ├── component_node              # Living node in view hierarchy (Signal props)
│   ├── component_context           # Per-component resolution scope
│   ├── node_resolver               # Protocol-version-agnostic node resolution
│   ├── generic_binder              # Schema-driven property binding
│   └── data_context                # Path binding & function evaluator (Internal)
└── schema/                         # Autogenerated protocol models
    ├── v0_8/                       # Models for spec v0.8
    │   ├── common_types
    │   ├── agent_to_renderer
    │   ├── renderer_to_agent
    │   └── renderer_capabilities
    ├── v0_9/                       # Models for spec v0.9 and v0.9.1
    │   ├── common_types
    │   ├── agent_to_renderer
    │   ├── renderer_to_agent
    │   └── renderer_capabilities
    └── v1_0/                       # Models for spec v1.0
        ├── common_types
        ├── agent_to_renderer
        ├── renderer_to_agent
        └── renderer_capabilities
```

Layout rules hold across every implementation:

- **Package names are normative.** The validation package is `validation` and the resolution package is `resolution`. Naming them `validating` or `rendering` is a deviation, since `rendering` in particular suggests UI work that this layer does not do.

---

## 3. Interface Specification

### A. Catalog Layer (`a2ui.core.catalog`)

#### `Catalog`

A catalog groups component definitions and function definitions together, along with an optional theme schema.

```typescript
export enum ProtocolVersion {
  V0_8 = 'v0.8',
  V0_9 = 'v0.9',
  V0_9_1 = 'v0.9.1',
  V1_0 = '1.0', // v1.0+ wire version strings intentionally omit the leading 'v' prefix.
}

export class Catalog<
  TComponent extends ComponentApi = ComponentApi,
  TFunction extends FunctionApi = FunctionApi,
> {
  readonly id: string;
  readonly protocolVersion?: ProtocolVersion;
  readonly components: ReadonlyMap<string, TComponent>;
  readonly functions?: ReadonlyMap<string, TFunction>;
  /** Pre-v1.0 only. Omitted on v1.0+ catalogs. */
  readonly themeSchema?: Schema;
  /** Optional catalog-root 'metadata' container ('{ extensions }', v1.0+). */
  readonly metadata?: A2uiMetadata;

  constructor(
    id: string,
    components: TComponent[],
    functions?: TFunction[],
    themeSchema?: Schema,
    protocolVersion?: ProtocolVersion,
    metadata?: A2uiMetadata,
  );
}
```

A `Catalog` is immutable once constructed.

An agent's copy of a catalog may also hold agent functions: function definitions with a handler that runs on the agent, added through `copyWith(agentFunctions: [...])` rather than the constructor. They are ordinary entries of `functions`, so validation and serialization treat them like any other declared function, and `agentFunctions` and `rendererFunctions` split `functions` by whether an entry is an agent function. Renderer code never sets them. The optional [`agent_functions`](../features/agent_functions.blueprint.md) feature specifies them.

`TFunction` is instantiated as [`FunctionApi`](#functionapi--functionimplementation) for a schema-only catalog used to validate or describe payloads, and as `FunctionImplementation` for a catalog that can also execute its functions. The schema-only case is named [`CatalogApi`](#catalogapi).

Both parameters default to their constraint, so code that does not care about the concrete component or function type may write `Catalog` unparameterized. The rest of this document does so wherever the distinction is irrelevant.

A catalog targets a specific protocol version declared via its `protocolVersion` property (e.g. `ProtocolVersion.V1_0`). When parsing a catalog document, the SDK verifies the `protocolVersion` to determine schema compatibility.

##### Optional `protocolVersion`

`protocolVersion` is optional. Catalogs written against v0.8 or v0.9 predate the field and are still supported without it. Catalogs targeting v1.0 or later MUST declare it, since v1.0 features (`catalogId` overrides, RPC function metadata) cannot be resolved without knowing the version.

An absent version is a distinct state, not a wildcard, and it MUST fail closed:

- An unversioned catalog is treated as pre-v1.0. It may serve a v0.8, v0.9, or v0.9.1 surface, and is rejected for a v1.0 or later surface with `A2uiCatalogError`.
- Compatibility checks MUST still run when the version is absent. Skipping the check whenever the value is missing (for example, guarding the call with `catalog.protocolVersion && ...`) turns an unversioned catalog into one that passes every check, which is the opposite of the intended behavior. `isCatalogVersionCompatible` handles the absent case itself and returns `false` for a v1.0 surface.

Parsing a catalog document is parsing untrusted input: raise `A2uiCatalogError` for a missing or non-object document or a `catalogId` conflict.

#### Common Types & Subschema References

When authoring component or function schemas, developers import primitives (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DataBinding`, `FunctionCall`, `Action`, `ChildList`, etc.) directly from the schema module matching the catalog's targeted `protocolVersion` (e.g. `a2ui.core.schema.v1_0.common_types` or `@a2ui/core/v1_0`).

- **Subschema References & Wire Emission**: In v1.0+, component schemas emit or retain relative pointers (`"$ref": "common_types.json#/$defs/<TypeName>"`).
- **Forward Compatibility**: While breaking changes between v0.9 and v1.0 prevent v0.9 catalogs from running against v1.0 runtimes, using unversioned relative references in v1.0 catalogs allows them to potentially resolve against future compatible protocol versions without modifying catalog type paths.

```typescript
import {DynamicString, Action, ChildList} from '@a2ui/core/v1_0';
import {ComponentApi} from '@a2ui/core';

export const CardComponent: ComponentApi = {
  name: 'Card',
  schema: z.object({
    title: DynamicString.describe('Card title'),
    onClick: Action.optional(),
    children: ChildList.optional(),
  }),
};
```

#### `ComponentApi`

The framework-agnostic definition of a component. It defines the name and the exact JSON schema footprint of the component, without any rendering logic. It acts as the single source of truth for the component's contract.

```typescript
interface ComponentApi {
  /** The name of the component as it appears in the A2UI JSON (e.g., 'Button'). */
  readonly name: string;
  /** The technical definition used for validation and generating renderer capabilities. */
  readonly schema: Schema;
  /**
   * Static 'ComponentDefinition.metadata' from the catalog document (v1.0+), with every
   * 'extensions' key validated as a UAX #31 identifier at load (raising 'A2uiCatalogError').
   * Round-trips through 'Catalog.fromJson' and 'Catalog.toJson'. Catalog roots may also
   * carry a separate 'Catalog.metadata' container ('{ extensions }').
   */
  readonly metadata?: A2uiMetadata;
}

/** Matches 'metadata' containers in the v1.0 wire schemas: '{ extensions?: Extensions }'. */
interface A2uiMetadata {
  readonly extensions?: Readonly<Record<string, unknown>>;
}
```

#### `FunctionApi` & `FunctionImplementation`

Stateless definition representing a catalog function signature and executable business logic.

```typescript
interface FunctionApi {
  readonly name: string;
  readonly returnType:
    | 'string'
    | 'number'
    | 'boolean'
    | 'array'
    | 'object'
    | 'any'
    | 'void'
    | 'validationResult';
  readonly schema: Schema; // The expected arguments
  readonly description?: string;
  readonly allowedCallers?: 'rendererOnly' | 'agentOnly' | 'rendererOrAgent';
  readonly requiresUserActivation?: boolean;
  readonly deprecated?: boolean;
  /** Serialized as `"x-deprecated-reason"` in `catalog_definition.json` (which enforces `unevaluatedProperties: false`). */
  readonly deprecatedReason?: string;
}

/**
 * A function implementation. Splitting API from Implementation is less critical than
 * for components because functions are framework-agnostic, but it allows for
 * re-using API definitions across different implementation providers.
 */
interface FunctionImplementation extends FunctionApi {
  // Executes the function logic. Accepts static inputs, returns a value or a reactive stream.
  execute(args: Record<string, any>, context: DataContext): unknown | Observable<unknown>;
}
```

**Function Implementation Details**:
Functions in A2UI accept statically resolved values as input arguments (not observable streams). However, they can return an observable stream (or Signal) to provide reactive updates to the UI, or they can simply return a static value synchronously.

Functions generally fall into a few common patterns:

1.  **Pure Logic (Synchronous)**: Functions like `add` or `concat`. Their logic is immediate and depends only on their inputs. They typically return a static value.
2.  **External State (Reactive)**: Functions like `clock()` or `networkStatus()`. These return long-lived streams that push updates to the UI independently of [**data model**](../../docs/site/src/content/docs/concepts/glossary.mdx#data-model) changes.
3.  **Effect Functions**: Side-effect handlers (e.g., `openUrl`, `closeModal`) that return `void`. These are triggered by user [**actions**](../../docs/site/src/content/docs/concepts/glossary.mdx#action) rather than interpolation.

If a function returns a reactive stream, it MUST use an idiomatic listening mechanism that supports standard unsubscription. To properly support an AI agent, functions SHOULD include a schema to generate accurate renderer capabilities.

#### `CatalogApi`

`CatalogApi` names the schema-only catalog, alongside `ComponentApi` and `FunctionApi`. Its components and functions carry schemas and no code.

```typescript
export type CatalogApi = Catalog<ComponentApi, FunctionApi>;
```

Every SDK that has a schema-only catalog exports it from its public facade under this name, as a type alias where the language has one. Parsing a catalog document produces a `CatalogApi`, since a document holds signatures only.

- **Use `CatalogApi`** where functions are described or checked but never run: an agent writing a system prompt, validating generated payloads, or reading the inline catalogs in renderer capabilities.
- **Use a catalog of `FunctionImplementation`** where functions are evaluated, as in a renderer resolving values or handling actions. APIs that evaluate functions SHOULD bound their catalog type to `FunctionImplementation`, so that passing a `CatalogApi` fails at compile time rather than resolving to nothing at runtime.

#### The [Basic Catalog](../../docs/site/src/content/docs/concepts/glossary.mdx#basic-catalog) Standard (Core APIs)

The standard A2UI Basic Catalog specifies a set of core components (Button, Text, Row, Column) and functions.

##### Strict API / Implementation Separation

When building libraries that provide the Basic Catalog, it is **crucial** to separate the pure API (the Schemas and `ComponentApi`/`FunctionApi` definitions) from the actual UI implementations.

- **Multi-Framework Code Reuse**: In ecosystems like the Web, this allows a shared `web_core` library to define the Basic Catalog API and Binders once, while separate packages (`react_renderer`, `angular_renderer`) provide the native view implementations.
- **Developer Overrides**: By exposing the standard API definitions, developers adopting A2UI can easily swap in custom UI implementations (e.g., replacing the default `Button` with their company's internal Design System `Button`) without having to rewrite the complex A2UI validation, data binding, and capability generation logic.

For a detailed walkthrough on how to visually and functionally implement each basic component and function, refer to the [Basic Catalog Implementation Guide](../../catalogs/basic/v0_9_1/basic_catalog_implementation_guide.md).

##### Strongly-Typed Catalog Implementations

To ensure all components are properly implemented and match the exact API signature, platforms with strong type systems should utilize their advanced typing features. This ensures that a provided renderer not only exists, but its `name` and `schema` strictly match the official Catalog Definition, catching mismatches at compile time rather than runtime.

###### Statically Typed Languages (e.g. Kotlin/Swift)

In languages like Kotlin, you can define a strict interface or class that demands concrete instances of the specific component APIs defined by the Core Library.

```kotlin
// The Core Library defines the exact shape of the catalog
class BasicCatalogImplementations(
    val button: ButtonApi, // Must be an instance of the ButtonApi class
    val text: TextApi,
    val row: RowApi
    // ...
)
```

###### Dynamic Languages (e.g. TypeScript)

In TypeScript, we can use intersection types to force the framework renderer to intersect with the exact definition.

```typescript
// Concept: Forcing implementations to match the spec
type BasicCatalogImplementations = {
  Button: ComponentImplementation & {name: 'Button'; schema: Schema};
  Text: ComponentImplementation & {name: 'Text'; schema: Schema};
  Row: ComponentImplementation & {name: 'Row'; schema: Schema};
  // ...
};
```

##### Expression Resolution Logic (`formatString`)

The Basic Catalog requires a `formatString` function capable of interpreting `${expression}` syntax within string properties.

**Implementation Requirements**:

1.  **Recursion**: The implementation MUST use `DataContext.resolveDynamicValue()` or `DataContext.subscribeDynamicValue()` to recursively evaluate nested expressions or function calls (e.g., `${formatDate(value:${/date})}`).
2.  **Tokenization**: Distinguish between DataPaths (e.g., `${/user/name}`) and FunctionCalls (e.g., `${now()}`).
3.  **Escaping**: Literal `${` sequences must be handled (typically escaping as `\${`).
4.  **Reactive Coercion**: Results are transformed into strings using the standard Type Coercion rules.
5.  **Catalog Inheritance (v1.0+)**: Because the `${...}` template syntax cannot specify a `catalogId` and `formatString` interpolates functions from its own catalog, non-system function calls parsed from `${...}` expressions (at any call-argument nesting depth) MUST inherit the `catalogId` that the enclosing `formatString` call resolved to—even when the surface declares a different default `catalogId`. Reserved `@`-prefixed system functions (such as `${@index()}`) belong to no catalog and MUST NOT be stamped with a `catalogId`. When a nested wire `{"@call": ...}` call omits `catalogId` on a context or handler that resolves no default catalog ID, the active call catalog scope is cleared (`null` / `nil`) rather than inheriting the outer call's `catalogId`.

##### Regular expression guard (`regex`)

The `regex` validation function and any other catalog function that accepts a regular expression pattern MUST enforce the A2UI regex dialect and static safety check defined in [The `regex` function](../../specification/v1_0/docs/a2ui_protocol.md#the-regex-function).

**Implementation Requirements**:

1. **Shared Subset Parser**: Each SDK MUST parse the pattern with a subset parser shared by the safety check and host-engine translation, rather than passing raw strings directly to the host regex engine.
2. **Host-Engine Translation**:

   | Language       | Engine & Translation Strategy                                                                                                                                                                                                                                                                      |
   | :------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | **TypeScript** | Evaluates with `new RegExp(pattern, 'u')` after the subset parser and static safety check pass (replacing `redos-detector`).                                                                                                                                                                       |
   | **Dart**       | Evaluates with `RegExp(pattern, unicode: true)` after the subset parser and static safety check pass.                                                                                                                                                                                              |
   | **Python**     | Translates the parsed AST to Python `re`: replaces `$` with `\Z` so `$` never matches before a trailing newline, expands `\d`/`\D`, `\w`/`\W`, and `\s`/`\S` to explicit ASCII/ECMAScript character classes, expands `\b`/`\B` to explicit boundary assertions, and translates `\u{H...}` escapes. |
   | **Swift**      | Translates the parsed AST to ICU (`NSRegularExpression`): replaces `$` with `\z`, expands `\d`/`\D`, `\w`/`\W`, and `\s`/`\S` to explicit ASCII/ECMAScript classes, expands `\b`/`\B` to explicit boundary assertions, and normalizes Unicode code point escapes.                                  |

3. **Error Reporting and Stable Tokens**: Rejections MUST raise `A2uiExpressionError` (reported on the wire as `EXPRESSION_ERROR`) whose message contains one stable diagnostic token that conformance tests match on:
   - `PATTERN_TOO_LONG`: Pattern exceeds 256 code points (rule 1).
   - `UNSUPPORTED_SYNTAX`: Pattern fails to parse in the A2UI regex dialect or uses a disallowed construct.
   - `NESTED_QUANTIFIER`: A quantifier with upper bound above 1 wraps a subexpression containing an unbounded quantifier (rule 2).
   - `OVERLAPPING_ALTERNATION`: An unbounded quantifier wraps an alternation whose branches can start with the same character (rule 3).
   - `ADJACENT_OVERLAP`: Two unbounded-quantified atoms with overlapping character sets are adjacent in one concatenation (rule 4).
4. **Value Length Cap**: Input values longer than 4,096 code points do not match; `regex` returns `{"valid": false}` without raising an error.
5. **Version Applicability**: The guard MUST apply to v1.0 surfaces and SHOULD apply to v0.9 and v0.9.1 surfaces, since v0.9.1 leaves the regular expression dialect unspecified.

#### Composing Your Own Catalog

You can define your own catalog by composing components and functions that reflect your design system. While you can build a catalog entirely from scratch, you can also import or combine definitions with the Basic Catalog to save time.

_Example of composing a catalog:_

```python
# Pseudocode
myCustomCatalog = Catalog(
  id="https://mycompany.com/catalogs/custom_catalog.json",
  protocolVersion=ProtocolVersion.V1_0,
  functions=basicCatalog.functions,
  components=basicCatalog.components + [MyCompanyLogoComponent()],
  themeSchema=basicCatalog.themeSchema # Inherit theme schema
)
```

To keep some entries of an existing catalog under a new id, derive a catalog from it. A name keeps the source's entry of that name, an entry adds it, and leaving a list out keeps all of the source's entries of that kind. An unknown name is an `A2uiCatalogError`. The derived catalog keeps the source's protocol version, theme and document layout, and not its `$id`, title, description or instructions, which describe the source: the basic catalog's instructions name its id in their examples, so they would teach a model to write messages for the wrong catalog.

```python
# Pseudocode
chatCatalog = basicCatalog.derive(
  catalogId="https://mycompany.com/catalogs/chat.json",
  components=["Text", "Image", "Row", "Column", "Button", MyCarouselComponent()],
  functions=["openUrl"],
  instructions=chatInstructions,
)
```

---

### B. Processing Layer (`a2ui.core.processing`)

#### `MessageProcessor`

The "Controller" that accepts the raw stream of [**A2UI messages**](../../docs/site/src/content/docs/concepts/glossary.mdx#a2ui-message), parses them, mutates the state models, and delegates bidirectional RPC execution. It also handles the aggregation of renderer state for synchronization.

##### Accepted Input (`AgentToRendererMessagePayload`)

`MessageProcessor` is the boundary where untrusted wire data enters the SDK, so it accepts every shape an agent or transport realistically sends, not just a list of one version's envelope. That accepted set is named so it can be referenced by signature rather than restated:

```typescript
/** A single inbound envelope, in any supported protocol version. */
export type AgentToRendererMessage =
  | v0_8.ServerToClientMessage
  | v0_9.ServerToClientMessage
  | v1_0.AgentToRendererMessage;

/** A batch envelope of the form '{ "messages": [...] }', in any supported version. */
export type AgentToRendererMessageListWrapper =
  | v0_8.A2uiMessageListWrapper
  | v0_9.A2uiMessageListWrapper
  | v1_0.AgentToRendererMessageListWrapper;

/** Everything 'processMessages' accepts. */
export type AgentToRendererMessagePayload =
  | AgentToRendererMessageListWrapper
  | readonly AgentToRendererMessage[]
  | AgentToRendererMessage
  | Record<string, any>
  | readonly Record<string, any>[];
```

Three properties of this union matter:

- **Single or batch.** A lone message, an array of messages, and a `{messages: [...]}` wrapper are all valid. Requiring callers to wrap a single message in an array pushes trivial normalization onto every transport.
- **Every version.** The list wrapper is a union across all supported versions, not just one. Accepting only one version's wrapper silently rejects a valid batch from another.
- **Parsed or raw.** A raw JSON object (or list of them) is accepted alongside strongly-typed models, because a transport typically hands over decoded JSON that has not been through the schema models yet. Parsing and validating it is the processor's job, by way of the version adapter.

The symmetric outbound type is `RendererToAgentMessagePayload`, built the same way from `RendererToAgentMessage` and `RendererToAgentMessageListWrapper`.

> [!NOTE]
> Internal operation objects are not part of this union. [`InternalOperation`](#version-adapters-a2uicoreprocessingadapters) is the version adapter's normalized output, an implementation detail of the processing layer, and accepting it on the public entry point exposes an unversioned path that bypasses envelope validation.

```typescript
export interface MessageProcessorOptions {
  /** Protocol version used for capability generation and data model reporting. */
  version?: ProtocolVersion;
  /** Adapter registry to resolve messages against. Defaults to the built-in factory. */
  adapterRegistry?: VersionAdapterResolver;
  /** Optional validation rules applied to component and topology checks. Omitting it skips topology validation and unknown-element rejection; see ValidationConfig for omitted-flag defaults. */
  validationConfig?: ValidationConfig;
  /** Receives outbound messages bound for the agent. Required before `callAgentFunction` can be used. */
  outboundListener?: OutboundMessageListener;
  /** Timeout applied to outbound agent calls that do not specify their own. */
  defaultTimeoutSeconds?: number;
}

/** Options for one call of 'processMessages' or 'processMessagesAsync'. */
export interface ExecutionContext {
  /** Whether the call runs in an active user gesture. */
  isUserActivated?: boolean;
  /**
   * The validation rules for this call, in place of the processor's own. The
   * rules it leaves out default to the strict ones, as for
   * 'MessageProcessorOptions.validationConfig'.
   */
  validationConfig?: ValidationConfig;
}

class MessageProcessor<T extends ComponentApi> {
  readonly model: SurfaceGroupModel<T>;
  readonly rpc: RpcHandler;
  /**
   * The catalogs the processor holds, in priority order: the ones it was
   * created with, then the ones 'addCatalog' added.
   */
  readonly catalogs: Catalog<T>[];

  constructor(
    catalogs: Catalog<T>[],
    actionHandler?: ActionListener,
    options?: MessageProcessorOptions,
  );

  /**
   * Adds a catalog after construction. Both newly created surfaces and existing
   * active surfaces whose protocol version is compatible with the added catalog
   * can resolve it, callRendererFunction resolves it, and getRendererCapabilities
   * lists it. Throws A2uiCatalogError for an id the processor already holds.
   */
  addCatalog(catalog: Catalog<T>): void;

  // Synchronous and asynchronous message processing
  processMessages(messages: AgentToRendererMessagePayload, context?: ExecutionContext): void;
  processMessagesAsync(
    messages: AgentToRendererMessagePayload,
    context?: ExecutionContext,
  ): Promise<void>;

  // Outbound RPC convenience delegation to 'rpc' (v1.0+)
  callAgentFunction<T = unknown>(
    surfaceId: string,
    call: FunctionCall,
    options?: CallOptions,
  ): Promise<T>;

  // Returns a strictly typed capabilities object ready for JSON serialization
  getRendererCapabilities(options: CapabilitiesOptions): A2uiRendererCapabilities;

  /**
   * Returns the aggregated data model for all surfaces that have 'sendDataModel' enabled.
   * This should be used by the transport layer to populate metadata (e.g., 'A2uiRendererDataModel').
   */
  getRendererDataModel(version?: ProtocolVersion): A2uiRendererDataModel | undefined;

  /** Disposes the processor, its surfaces, and all pending outbound RPC requests. */
  dispose(reason?: string): void;
}
```

##### Catalogs and a validation config for one call

- `MessageProcessor.catalogs` holds the processor's catalogs in priority order: the ones it was created with, then the ones `addCatalog` added. Changing what it returns does not change the processor.
- `ExecutionContext.validationConfig` replaces the processor's own validation config for one `processMessages` or `processMessagesAsync` call, including the call that reports errors instead of raising them where an SDK has one. The rules it leaves out default to the strict ones, as for `MessageProcessorOptions.validationConfig`. The processor's own config is in effect again for the next call that passes none.
- An asynchronous call applies the config while it checks and applies each message. It does not hold the config across the waits for function calls, and it must not let the config of one call reach another call that runs at the same time on the same processor.
- An SDK whose processor takes its per-call options as named parameters, rather than as an `ExecutionContext` object, takes `validationConfig` as one of them.

A caller that checks messages against a processor it did not create, such as an agent checking its messages against a renderer's processor in an [`agent_renderer_app`](../features/agent_renderer_app.blueprint.md), passes the rules it checks by, whatever rules the processor was created with. The `test_v10_call_validation_config_*` cases in `conformance/core/message_processor_v1_0.yaml` cover synchronous per-call `validationConfig`; each core SDK verifies `MessageProcessor.catalogs` ordering and non-mutation, error-reporting overloads, and `processMessagesAsync` isolation in unit tests.

##### RPC ownership

The RPC lifecycle belongs to [`RpcHandler`](#d-bidirectional-remote-procedure-call-rpc-layer-a2uicorerpc), reachable as `processor.rpc`. `MessageProcessor` does not re-expose the inbound handlers.

Inbound `callRendererFunction` and `agentFunctionResponse` envelopes arrive through `processMessages` like any other message. The processor recognizes them, builds the `DataContext` for the target surface (or a headless one if there is no surface), and forwards them to `RpcHandler`. Consumers never call the inbound handlers directly, so publishing them on the processor would advertise an entry point that bypasses envelope validation and context construction.

`callAgentFunction` is the exception, and is deliberately mirrored on the processor.

Consistency argues for hiding it too: if RPC belongs to `RpcHandler`, every RPC entry point should be reached the same way. The reason that rule exists, though, is that the inbound handlers can be called wrongly. Invoking one directly skips the envelope validation and `DataContext` construction that `processMessages` performs first, so keeping them off the processor removes a real hazard.

`callAgentFunction` has no such setup to skip. The processor's method passes its arguments straight to `RpcHandler` and does nothing else, so `processor.callAgentFunction(...)` and `processor.rpc.callAgentFunction(...)` are the same call. Hiding it would oblige every caller to write `.rpc` and would rule out no incorrect usage, since both spellings already do the same thing.

#### Renderer Data Model Synchronization

When a surface is created with `sendDataModel: true`, the renderer is responsible for sending the current state of that surface's data model back to the agent whenever a renderer-to-agent message (like an `action`) is sent.

**Implementation Flow:**

1.  The `MessageProcessor` tracks the `sendDataModel` flag for each surface.
2.  The `getRendererDataModel(version?: ProtocolVersion)` method collects the data models of active surfaces where `sendDataModel` is enabled:
    - If `version` is provided, it filters and returns only surfaces compatible with that protocol version.
    - If `version` is omitted, it auto-infers the protocol version from the active surface(s). If active surfaces have conflicting protocol versions, it throws an `A2uiValidationError` requiring the caller to explicitly specify the target version.
3.  The **Transport Layer** (e.g., A2A, MCP) calls `getRendererDataModel()` before sending any message to the agent.
4.  If a non-empty data model map is returned, it is included in the transport's metadata field (e.g., `A2uiRendererDataModel` in A2A metadata).

- **Surface Lifecycle**: It is an error (`A2uiIntegrityError`) to receive a `createSurface` message for a `surfaceId` that is already active; `surfaceId` must be unique among active surfaces and may be reused after `deleteSurface`. Deleting an unknown `surfaceId` is a no-op.
- **Component Lifecycle**: If an `updateComponents` message provides an existing `id` but a _different_ `type`, the processor MUST remove the old component and create a fresh one to ensure framework renderers correctly reset their internal state. The same rule applies when the resolved `catalogId` changes for an existing `id`: the component is a different component even under the same type name, so it MUST be removed and re-added rather than mutated in place. Mutating the catalog reference in place leaves already-resolved nodes bound to the previous catalog's schemas.

##### `createSurface` operation ordering

A `createSurface` message may carry an initial data model and an initial component list at once. The processor MUST apply the data model before the components (see [`createSurface`](../../specification/v1_0/docs/a2ui_protocol.md#createsurface)). Components are validated and bound against the data model, so applying them first reports spurious missing-binding warnings for data that is about to arrive in the same message.

The initial data model MUST be applied as one operation per top-level key, merging into the existing root, rather than as a single write to `/`. A single root write replaces the whole document and fires one cascade over every path, which changes both the resulting tree and the notification count that subscribers observe. This second rule is a core blueprint requirement verified by a notification-count unit test in each core SDK.

#### [Capabilities Objects](../../docs/site/src/content/docs/concepts/glossary.mdx#capabilities-object)

Both sides advertise their capabilities to each other.

Schemas live in `specification/<version>/json/`. v1.0 names the pair [`renderer_capabilities.json`](../../specification/v1_0/json/renderer_capabilities.json) and [`agent_capabilities.json`](../../specification/v1_0/json/agent_capabilities.json). v0.9 and v0.9.1 name the same pair [`client_capabilities.json`](../../specification/v0_9_1/json/client_capabilities.json) and [`server_capabilities.json`](../../specification/v0_9_1/json/server_capabilities.json), carried as `a2uiClientCapabilities` and `a2uiServerCapabilities`. v0.8 spells it differently again ([`a2ui_client_capabilities_schema.json`](../../specification/v0_8/json/a2ui_client_capabilities_schema.json)) and publishes no server-side counterpart.

##### `CapabilitiesOptions`

When invoking `getRendererCapabilities(options: CapabilitiesOptions)`, at least one protocol version must be specified in `options.versions` (otherwise an `A2uiValidationError` is thrown):

```typescript
export interface CapabilitiesOptions {
  /** Protocol versions to generate capabilities for. Required; must contain at least one version. */
  versions: ProtocolVersion[];
  /** Whether full definitions of all catalogs will be included inline. */
  includeInlineCatalogs?: boolean;
  /** Base schema `$ref` to wrap component definitions in inline catalogs. Defaults to 'common_types.json#/$defs/ComponentCommon'. */
  componentEnvelopeRef?: string;
}
```

The returned `A2uiRendererCapabilities` map contains capability structures keyed by each protocol version specified in `versions` (e.g. `{"v0.9": {"supportedCatalogIds": [...]}, "1.0": {"supportedCatalogIds": [...]}}`), strictly conforming to [`renderer_capabilities.json`](../../specification/v1_0/json/renderer_capabilities.json) where `supportedCatalogIds` is defined under the protocol version.

#### Generating Renderer Capabilities and Schema Types

To dynamically generate the `A2uiRendererCapabilities` payload (specifically `inlineCatalogs`), the processor must convert internal component schemas into valid JSON Schemas.

**Schema Types Location**: Foundational schema types _should_ be defined in a dedicated directory like `schema`. You can see the `typescript/core/web_core/src/v1_0/schema/common-types.ts` file in the reference web implementation as an example.

**Detectable Common Types**: Shared definitions (like `DynamicString`) must emit external JSON Schema `$ref` pointers. This is achieved by "tagging" the schemas using their `description` property (e.g., `REF:common_types.json#/$defs/DynamicString`).

When `getRendererCapabilities()` converts internal schemas to generate `inlineCatalogs`:

1. Components: Translate each component schema into a raw JSON Schema. For pre-v1.0 catalogs, wrap it in the standard component envelope (`allOf` containing `ComponentCommon`); for v1.0+ catalogs, emit the flat component schema directly without wrapping in `ComponentCommon`.
2. Functions: Map each function in the catalog to a `FunctionDefinition` object, converting its argument schema to JSON Schema.
3. Theme & Metadata: For pre-v1.0 catalogs, convert the catalog's theme schema into a JSON Schema representation; for v1.0+ catalogs, omit `theme` and emit `metadata` when present.
4. Reference Processing: For all generated schemas (components, functions, and themes), traverse the tree looking for descriptions starting with `REF:`. Strip the tag and replace the node with a valid JSON Schema `$ref` object.

#### Internal Operations (`a2ui.core.processing.operations`)

`InternalOperation` is the version-neutral vocabulary of the processing pipeline. A version adapter is the only producer: it validates a wire message and emits operations. Everything downstream, including `MessageProcessor`, the state models, and `RpcHandler`, is written against operations and never inspects a raw envelope. That boundary is what keeps version-specific parsing confined to the adapters, so adding a protocol version touches one adapter rather than the whole pipeline.

The union is closed at six members and is discriminated on `type`. Consumers switch exhaustively over it, so adding a seventh member is a breaking change for every consumer and should follow a protocol change, not precede one.

```typescript
/** A component definition carried inside an operation. Extra keys are the component's properties. */
export interface InternalComponentPayload {
  id: string;
  component?: string;
  [key: string]: unknown;
}

export interface InternalCreateSurfaceOp {
  readonly type: 'createSurface';
  readonly surfaceId: string;
  readonly components?: InternalComponentPayload[];
  readonly dataModel?: Record<string, unknown>;
  /** Protocol version of the originating envelope. */
  readonly version?: ProtocolVersion;
  /** v0.8 only. Explicit root component id. */
  readonly root?: string;
  /** Pre-v1.0 only. Removed in v1.0. */
  readonly theme?: unknown;
  /** v0.9 and later. */
  readonly catalogId?: string;
  /** v0.9 and later. */
  readonly sendDataModel?: boolean;
  /** v1.0 and later. Optional surface-level metadata container ('{ extensions }'). */
  readonly metadata?: A2uiMetadata;
}

export interface InternalUpdateComponentsOp {
  readonly type: 'updateComponents';
  readonly surfaceId: string;
  readonly components: InternalComponentPayload[];
}

export interface InternalUpdateDataModelOp {
  readonly type: 'updateDataModel';
  readonly surfaceId: string;
  readonly value: unknown;
  /** JSON Pointer (RFC 6901). Defaults to '/', which replaces the whole model. */
  readonly path?: string;
}

export interface InternalDeleteSurfaceOp {
  readonly type: 'deleteSurface';
  readonly surfaceId: string;
}

export interface InternalCallRendererFunctionOp {
  readonly type: 'callRendererFunction';
  readonly functionCallId: string;
  readonly call: string;
  readonly version: ProtocolVersion;
  /** v1.0 and later. Optional target surface providing the DataContext for arg resolution. */
  readonly surfaceId?: string;
  /** v1.0 and later. Overrides the surface's default catalog for this call. */
  readonly catalogId?: string;
  readonly args?: Record<string, unknown>;
  readonly isUserActivated?: boolean;
}

export interface InternalAgentFunctionResponseOp {
  readonly type: 'agentFunctionResponse';
  readonly functionCallId: string;
  readonly version?: ProtocolVersion;
  readonly value?: unknown;
  readonly error?: {code: string; message: string};
}

export type InternalOperation =
  | InternalCreateSurfaceOp
  | InternalUpdateComponentsOp
  | InternalUpdateDataModelOp
  | InternalDeleteSurfaceOp
  | InternalCallRendererFunctionOp
  | InternalAgentFunctionResponseOp;

/** All valid `type` discriminators, for runtime narrowing at module boundaries. */
export const INTERNAL_OPERATION_TYPES = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
  'callRendererFunction',
  'agentFunctionResponse',
] as const;
```

Each operation is produced by one action key per version. Three of them were renamed after v0.8, and absorbing that renaming is the clearest illustration of what this layer buys: a consumer handling `InternalCreateSurfaceOp` never learns whether the message said `beginRendering` or `createSurface`.

| Operation                         | v0.8 action       | v0.9 / v0.9.1 action | v1.0 action             | Consumed by                                                   |
| :-------------------------------- | :---------------- | :------------------- | :---------------------- | :------------------------------------------------------------ |
| `InternalCreateSurfaceOp`         | `beginRendering`  | `createSurface`      | `createSurface`         | `MessageProcessor.processCreateSurfaceOp()`                   |
| `InternalUpdateComponentsOp`      | `surfaceUpdate`   | `updateComponents`   | `updateComponents`      | `MessageProcessor.processUpdateComponentsOp()`                |
| `InternalUpdateDataModelOp`       | `dataModelUpdate` | `updateDataModel`    | `updateDataModel`       | `MessageProcessor.processUpdateDataModelOp()`                 |
| `InternalDeleteSurfaceOp`         | `deleteSurface`   | `deleteSurface`      | `deleteSurface`         | `MessageProcessor.processDeleteSurfaceOp()`                   |
| `InternalCallRendererFunctionOp`  | not defined       | not defined          | `callRendererFunction`  | `RpcHandler.handleCallRendererFunction()`, via the processor  |
| `InternalAgentFunctionResponseOp` | not defined       | not defined          | `agentFunctionResponse` | `RpcHandler.handleAgentFunctionResponse()`, via the processor |

The `type` discriminators use the v0.9-and-later names. Reusing the current wire names keeps operations readable for the versions in active use, at the cost of a v0.8 operation whose discriminator does not match the action that produced it.

**Design rules**:

1. **Superset of all versions, populated per version.** A single operation type serves every protocol version, so version-only fields such as `root`, `theme`, `catalogId`, and `sendDataModel` are optional and left unset by adapters whose version does not define them. Splitting the type per version would push a version switch into every consumer, which is the coupling the operation layer exists to prevent. Omitting a field outright, on the other hand, makes the versions that do define it unrepresentable.
2. **Post-validation, not pre-validation.** An operation only exists after its envelope passed adapter validation, so consumers may assume required fields are present and correctly typed. They still validate content against the catalog, which the adapter cannot see.
3. **Component payloads stay loose.** `components` carries open maps rather than typed component models. Component properties are catalog-defined and validated later by `PayloadValidator` against the resolved catalog, so typing them at the operation layer would require the adapter to know the catalog.
4. **No transport or surface handles.** Operations reference a surface by `surfaceId` and never carry a `SurfaceModel`, a `DataContext`, or a listener. Resolving an id to live state is the processor's job, and it is also where a missing surface becomes an `A2uiIntegrityError`.

#### Version Adapters (`a2ui.core.processing.adapters`)

Version adapters isolate the syntactic differences between protocol specifications. Each adapter validates one version's wire format and normalizes it into [`InternalOperation`](#internal-operations-a2uicoreprocessingoperations) values.

Adapters are inbound-only. Outbound messages are constructed where their shape is already known: `RpcHandler` builds `callAgentFunction` and `rendererFunctionResponse` envelopes and hands them to its outbound listener, and `SurfaceModel` emits actions through its own event source. Routing those through a second adapter method would add a translation step with nothing to translate.

```typescript
export interface VersionAdapter {
  readonly version: ProtocolVersion;

  /** Action keys this version defines, for example 'createSurface' or 'updateComponents'. */
  readonly validActions: ReadonlySet<string>;

  /** Canonical catalog protocol versions this adapter accepts. */
  readonly compatibleCatalogVersions: ReadonlySet<string>;

  /** Whether a catalog's declared version may be used under this adapter. */
  isCatalogCompatible(catalogVersion?: string | SemVer | null): boolean;

  /** Validates a raw payload and normalizes it into version-neutral operations. */
  extractOperations(payload: AgentToRendererMessagePayload): InternalOperation[];
}

/** Resolves adapters by version string or by inspecting a payload's version tag. */
export interface VersionAdapterResolver {
  getAdapter(version: ProtocolVersion | string): VersionAdapter;
  resolveFromPayload(payload: unknown): VersionAdapter;
  registerAdapter(adapter: VersionAdapter): void;
  /** Union of action keys across all registered adapters. */
  getAllKnownActions(): ReadonlySet<string>;
}

/** Checks whether a catalog's declared version is compatible with an expected message protocol version. */
export function isCatalogVersionCompatible(
  catalogVersion?: string,
  expectedVersion?: string,
): boolean;
```

A shared base class should implement `extractOperations` once, covering payload unwrapping, action selection, envelope validation, and error formatting, and leave subclasses a single hook that turns one validated message into operations. Only that hook differs between versions, so duplicating the surrounding pipeline per version is how implementations drift apart.

**Key adapter behaviors**:

1. **Payload unwrapping**: `extractOperations` accepts a single message, a list of messages, or a `{messages: [...]}` wrapper, and recurses until it reaches individual messages. A null or empty payload yields an empty list rather than an error, so an empty batch is not a failure.
2. **Exactly one action per message**: A message carries exactly one action key. Two or more is a conflict and MUST raise. Zero is also an error, but the adapter first checks the message against the union of action keys from every registered adapter: if the key belongs to another version, the error states that the action is unsupported in this protocol version and lists the allowed ones, rather than reporting a generic missing action. That distinction is what tells an author they sent a v0.9 message to a v1.0 surface.
3. **Envelope validation ownership**: The adapter, not `PayloadValidator`, owns wire envelope validation. Before emitting operations it checks the version header, confirms exactly one update type is present, and validates the prepared message against the versioned protocol schema. `PayloadValidator` is single-catalog scoped and therefore cannot see a whole envelope; see the [Validation Layer](#c-validation-layer-a2uicorevalidation). Adapters MAY normalize a message before schema validation, for instance by filling in an absent `version` field, but MUST NOT use that hook to accept fields their version does not define.
4. **Version header enforcement**: Every version except v0.8 requires a `version` field on the envelope, and its canonical form must fall within `compatibleCatalogVersions`. v0.8 predates the field and MUST NOT require it.
5. **Semantic version compatibility (`isCatalogVersionCompatible`)**: Compares protocol versions using SemVer rules rather than strict string equality. Leading `'v'` prefixes are stripped, and compatibility checks allow matching major/minor specifications while rejecting breaking mismatches, for example `v0.9` against `v1.0`. An absent catalog version is accepted for pre-v1.0 surfaces and rejected for v1.0 and later. Callers pass the version straight through and act on the result; they MUST NOT skip the call when the version is missing, since that converts an unversioned catalog into a universally compatible one.
6. **Per-version `createSurface` fields**: Adapters extract only the fields their version defines, and MUST NOT carry a field forward into a version that removed it.
   - `root`: present in v0.8 only. The adapter extracts it into `SurfaceModel.rootId`, which the topology check uses as the tree root. Hardcoding the root id to `'root'` rejects valid v0.8 payloads that name it otherwise, and omitting `root` from `InternalCreateSurfaceOp` makes those payloads impossible to represent.
   - `theme`: present in v0.8 and v0.9/v0.9.1 only. **v1.0 removed `theme` with no replacement field** (see [`agent_to_renderer.json`](../../specification/v1_0/json/agent_to_renderer.json)), so the v1.0 adapter MUST NOT extract it. Extracting it anyway lets a non-conformant payload through and triggers theme validation that should never run for v1.0. Under strict validation a v1.0 `createSurface` carrying `theme` raises `A2uiValidationError` (`VALIDATION_FAILED`). Under `RELAXED_VALIDATION` the adapter drops the field and the surface model's `theme` stays unset.
   - `catalogId`, `sendDataModel`: present in v0.9 and later.

#### Renderer vs. Agent Execution Patterns

In a renderer, `MessageProcessor` receives incoming protocol messages and updates the local layout and data state. In an agent, it mirrors the surfaces the renderer holds, so that model-generated messages are checked against everything the renderer has already received before they are sent. Both reach validation through it, because it is what holds every supported catalog and can therefore resolve the one each item belongs to.

An agent does not drive `MessageProcessor` directly. The [Agent SDK](a2ui_agent.blueprint.md)'s `RendererState` owns one, and adds what checking outbound messages needs on top of it: atomic application (a rejected message undoes what its call or transaction applied, from an undo log of what each message replaced), a tree check once a response is complete, and a lifetime the agent chooses (one state per chat turn, or one per canvas conversation). Core supplies the pieces it builds on:

1. `processMessages` checks a message whole before it changes a surface, so a message it rejects leaves the surface as it was.
2. The model accessors through which a state reverts what an applied message replaced: `SurfaceComponentsModel.get`, `addComponent`, `insertComponent` (to put a component back at its position) and `removeComponent`, `DataModel.get` and `set`, and `SurfaceGroupModel.addSurface`, with `deleteSurface` or a detach that keeps the surface object. `processMessages` updates a component in place when a message names an existing id with the same type and catalog, so a state records a copy of the previous properties. A state keeps a deleted surface, detached where the model can detach it without disposing of it, or else a copy of its components, theme and data model, and puts it back straight into the model with `addSurface`. It does not replay it through `processMessages`, whose checks could reject as one message a surface that many messages built. A state does not copy a surface each time a message is applied or a transaction opens.
3. `validateTopology`, and `detectCycles`, which returns the components the root reaches, for the tree check.
4. A `ValidationConfig` that defers the graph checks. Under a config that allows dangling references, and orphans or a missing root, a processor must check each `updateComponents` against the components it changes. It must not copy the surface's components or walk the whole surface for each message, so a surface that arrives in many small messages takes time in proportion to its size. The checks and the errors they raise are the same as for a whole-surface check: composition constraints, the root when it is required, and self-references, cycles and depth. A processor may fall back to a whole-surface check when what it recorded about the surface cannot show that an update passes, such as for the first update to a surface, after the surface was changed other than through `processMessages` (as a state's undo changes it), or when the update fails and the error the whole surface raises is wanted, as long as the fallback does not run for every message. Under any other config, a processor checks the whole surface.

Applying a response message by message, as a stream does, therefore costs time in proportion to the response. `conformance/core/message_processor_scaling.yaml` times it.

```typescript
// 1. Renderer Usage (Updates layout state and routes UI action events)
const rendererProcessor = new MessageProcessor({
  catalogs: [basicCatalog, customCatalog1, customCatalog2],
  actionHandler: handleRendererClickEvents, // Routes UI events (clicks, form submits) to client app
});
rendererProcessor.processMessages(incomingMessagesFromAgent);

// 2. Agent Usage (Agent SDK's RendererState drives a MessageProcessor internally)
// Behind parseResponse and openStream, RendererState owns a MessageProcessor configured
// with the negotiated catalogs, no actionHandler, and phase-1 streaming ValidationConfig
// (allowing dangling references, missing root, and orphans; rejecting unknown elements,
// schema/composition errors, and cycles per message), then runs the phase-2
// completeness-boundary check under Graph Validation once a response or block completes.
const stream = requestProcessor.openStream({state: conversationState});
for (const chunk of llmChunks) {
  send(stream.feed(chunk));
}
send(stream.close());
```

| Execution Aspect              | Renderer                                                                                                                                                                                              | Agent                                                                                                                                                                                                                    |
| :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Architectural Role**        | Processes inbound messages and updates surface state.                                                                                                                                                 | Mirrors the renderer's surfaces to check outbound messages, inside the Agent SDK's `RendererState`.                                                                                                                      |
| **`catalogs` Parameter**      | Passes all renderer-supported catalogs (`catalogs: [catA, catB]`), one validator built per catalog.                                                                                                   | Passes the catalogs negotiated for the request.                                                                                                                                                                          |
| **Entry Point**               | `processMessages`: applies each message against the surface it joins; omitting `validationConfig` skips unknown-element rejection, and skips topology validation so surfaces can stream in any order. | `parseResponse` or `openStream` on the Agent SDK's request processor. Behind them, `processMessages` with phase-1 streaming config (`allowUnknownElements: false`), then `validateTopology` once a response is complete. |
| **`actionHandler` Parameter** | UI event callback (`actionHandler: onUiEvent`).                                                                                                                                                       | Omitted or `undefined` (`actionHandler: undefined`).                                                                                                                                                                     |
| **Catalog Compliance**        | Matches `createSurface.catalogId`, component `@catalogId`, and function `catalogId` against renderer's supported list.                                                                                | Fails if model generates payload referencing un-negotiated catalog.                                                                                                                                                      |
| **Primary Goal**              | Maintains live view models and routes user action events.                                                                                                                                             | Verifies model-generated payloads and data path references before sending.                                                                                                                                               |

---

### C. Validation Layer (`a2ui.core.validation`)

#### `ValidationConfig` & `PayloadValidator`

Validation in `a2ui_core` is split into two complementary systems:

1. **Payload & Catalog Schema Validation (`PayloadValidator`)**: Validates a single component payload, a function call, or a surface theme against a specific catalog's schema using strongly-typed models (Pydantic / Zod) or direct JSON Schema Draft 2020-12 validators. Because components on a surface may originate from different catalogs, `PayloadValidator` is strictly single-catalog scoped and exposes granular validation methods (`validateComponent`, `validateFunction`, `validateTheme`). Wire message envelope structure is checked by `AgentToRendererMessage.parseAll`, which needs no catalog.
2. **Graph Topology & Reference Integrity (`SurfaceComponentsModel`)**: Validates relationship integrity across the surface component tree, detecting root presence (`SurfaceModel.rootId`, default `"root"`), missing or dangling child references, orphaned components, cycles and self-references, composition constraints (`allowedParents` / `allowedChildren`), and recursion depth limits.

```typescript
export interface ValidationConfig {
  readonly targetVersion?: string;
  /** Root component ID for topology checks. Overrides `SurfaceModel.rootId` when set; when omitted, uses the surface's root ID (default `"root"`). */
  readonly rootId?: string;
  readonly allowOrphanComponents?: boolean;
  readonly allowDanglingReferences?: boolean;
  readonly allowMissingRoot?: boolean;
  readonly allowUnknownElements?: boolean;
  /** Maximum component graph traversal depth. When omitted, defaults to `MAX_GLOBAL_DEPTH` (`50`). */
  readonly maxDepth?: number;
  readonly allowedMessages?: string[];
}

export const STRICT_VALIDATION: ValidationConfig = {
  allowOrphanComponents: false,
  allowDanglingReferences: false,
  allowMissingRoot: false,
  allowUnknownElements: false,
};

export const RELAXED_VALIDATION: ValidationConfig = {
  allowOrphanComponents: true,
  allowDanglingReferences: true,
  allowMissingRoot: true,
  allowUnknownElements: true,
};

/** Stateless validator checking one component, one function call, or one theme against one catalog. */
export class PayloadValidator {
  constructor(catalog: Catalog<any, any>, validationConfig?: ValidationConfig);

  /** Validates one component's properties against the catalog's JSON schema for its type. */
  validateComponent(component: Record<string, any>): void;

  /** Validates one function call's arguments against the catalog's schema for it. */
  validateFunction(name: string, args: Record<string, any>): void;

  /** Validates theme / surfaceProperties against the catalog's theme schema (pre-v1.0 only). */
  validateTheme(surfaceProperties: Record<string, any> | null): void;
}
```

Inside a supplied `ValidationConfig`, any omitted boolean flag defaults to `false` (strict).

`allowUnknownElements` covers functions as well as components: under `false`, a call to a function that the catalog it resolves to doesn't declare is rejected as an unrecognized function. From v1.0 such a call would otherwise be [routed to the agent](#rpc-execution-lifecycle--safeguards), so a renderer that validates strictly and uses agent-side functions has two options. It can set `allowUnknownElements: true`, which keeps the other checks. Or it can declare the agent functions it expects as schema-only entries in the catalog the calls resolve to, which keeps every check, including argument validation, and still routes the calls, because a schema-only function has no local implementation. Supplying no `ValidationConfig` at all skips these checks, so calls to undeclared functions are accepted and routed.

##### In-Memory Schema Resolution (Zero Network, Zero Disk I/O)

When validating message payloads, catalogs, or function signatures against JSON Schema (e.g., using `Draft202012Validator` in Python or `Ajv` in TypeScript), validators must operate entirely independently of the host file system or network connectivity:

1. **In-Memory Registry**: Dynamic schema models construct a referencing registry mapping base types (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicValue`, `anyFunction`) in memory.
2. **Relative Path Mapping**: The in-memory registry registers dynamic types under relative keys (e.g., `"common_types.json"`, `"catalog.json"`), resolving relative `$ref` targets (such as `"common_types.json#/$defs/DynamicString"`) without using external HTTP URIs.
3. **No External Dependencies**: This eliminates runtime file system discovery and remote HTTP fetching, guaranteeing that core validation succeeds identically when packaged as a standalone library distribution (e.g. standalone pip or npm installs) or executed in offline evaluation runners.

##### UAX #31 Identifier Validation

To prevent malformed identifiers, injection vectors, and subtle rendering ambiguities across language platforms, v1.0 specifications mandate that all component names, property keys, and function names adhere to Unicode Standard Annex #31 (UAX #31: Default Identifier Syntax):

- **Start Characters**: Must satisfy `is_xid_start(c)` or equal `'_'` (Unicode ID_Start plus underscores).
- **Continue Characters**: Must satisfy `is_xid_continue(c)` (alphanumerics, connector punctuation, combining marks).
- Non-compliant identifiers must be rejected with `A2uiCatalogError` during catalog loading (including catalog-root and component-definition `metadata.extensions` keys) and with `A2uiValidationError` during message/payload validation.

Implement both predicates with the platform's Unicode property regex rather than a hand-written character test. The usual ad hoc substitute, `isalnum()` plus underscore, is wrong in both directions: it admits characters UAX #31 excludes, and it rejects the combining marks and connector punctuation that XID_Continue allows. Hand-maintained code point ranges are no better, because they drift as the Unicode tables are revised and they drift independently in each SDK, which is how the same identifier comes to validate in one language and fail in another.

| Language   | Pattern                                        | Note                                                                                       |
| :--------- | :--------------------------------------------- | :----------------------------------------------------------------------------------------- |
| Python     | `regex.compile(r"^\p{XID_Continue}$")`         | Requires the `regex` package. The standard library `re` module does not support `\p{...}`. |
| TypeScript | `/^\p{XID_Continue}$/u`                        | The `u` flag is required, or `\p{...}` is not read as a Unicode property.                  |
| Dart       | `RegExp(r"^\p{XID_Continue}$", unicode: true)` |                                                                                            |

Substitute `\p{XID_Start}` for the start predicate. Because these patterns match exactly one character, two further requirements follow:

1. **Test exactly one code point.** Guard the match with a code point count, such as `Array.from(s).length === 1` in TypeScript or `s.runes.length == 1` in Dart, so that a multi-character string cannot satisfy an anchored single-character pattern by accident.
2. **Scan by code point, not by code unit.** Any scanner feeding these predicates must advance over 32-bit code points. In UTF-16 languages a `peek` written with `charAt` or bare index access splits a surrogate pair into two halves, neither of which is a valid identifier character, so an identifier containing an astral character such as an emoji or a rare CJK ideograph is rejected even though UAX #31 admits it. Use `codePointAt` with `String.fromCodePoint` in TypeScript, and runes in Dart. Python strings are already sequences of code points, so indexing is safe there.

##### Graph Validation Runs Before Mutation, Against a Candidate Graph

State mutation is not a validation point. `SurfaceComponentsModel.addComponent()` enforces exactly one invariant, that the ID is not already present on the live surface, and raises `A2uiStateError` if it is. It runs no schema, composition, or topology checks. A caller that adds components directly, bypassing the processor, can therefore leave a surface in a state the protocol forbids.

Graph validation is instead a distinct phase that `MessageProcessor` completes before it touches surface state. It builds a candidate graph by merging the inbound batch over the components already on the surface, then validates that candidate:

1. Reject duplicate IDs within the batch itself.
2. Validate each component's properties against the schema of its own catalog, which is not necessarily the surface default, and from v1.0 each nested function call against the catalog it resolves to (see Catalog Scope).
3. Validate composition constraints (`allowedParents` / `allowedChildren`) over the merged parent and child maps.
4. Validate topology over the merged graph: root presence, dangling references, cycles and depth, then reachability from the root.

Only after all four pass does the processor apply the batch. Validating a merged candidate rather than the live model is what makes an update atomic: a batch that would introduce a cycle or an orphan is rejected whole, and the surface keeps its last valid graph. It also avoids false rejections. Validating incrementally as each component landed would fail any batch in which a parent arrives before the child it references, which under streaming is the normal arrival order.

When no `ValidationConfig` is supplied on `MessageProcessor` (for either a renderer or an agent), topology validation (step 4: root presence, dangling references, cycles and depth, and reachability from the root) and unknown component or function rejection (`allowUnknownElements`) are skipped. Duplicate IDs within a batch (step 1), composition constraints (step 3), and nested function-call catalog resolution (see Catalog Scope) still run. Whether declared component property schemas and v1.0 nested-call arguments (step 2) are checked without a config is implementation-defined. Skipping topology checks by default lets a surface stream across multiple messages in any order and gives callers that trust their producer the lowest per-message graph cost. Strict topology checking is opt-in through `ValidationConfig`.

Because the protocol lets a surface arrive across multiple messages in any order and defines no single-component delete message, running `STRICT_VALIDATION` on every message breaks cross-message forward references and updates that replace a parent's children (leaving earlier committed components unreachable). Callers that validate multi-message surfaces use two phases:

1. Per message, supply a `ValidationConfig` with `allowDanglingReferences: true`, `allowMissingRoot: true`, `allowOrphanComponents: true`, and `allowUnknownElements: false`. This rejects duplicate batch IDs, unknown components and functions, property and call schema violations, composition constraint violations, and cycles (including unrooted subgraphs before the root arrives), while deferring root presence, cross-message forward references, and reachability. Depth violations on rooted tree paths are caught in phase 2 (where `allowMissingRoot` is `false` and traversal starts at `surface.rootId`). Under phase 1 (`allowMissingRoot: true`), a single-`visited`-set DFS over sorted IDs is permitted, so depth violations on chains whose descendants sort before their ancestors (including rooted paths) are not guaranteed to be caught until phase 2 (see `detectCycles`).
2. At a completeness boundary (once all messages of a payload, or of one streamed response, have been applied), validate each touched surface that holds at least one component: call `validateTopology` with `rootId: surface.rootId`, root presence and dangling-reference checks enabled, and `allowOrphanComponents: true`, then call `detectCycles` with `rootId: surface.rootId` and without `allowMissingRoot` to obtain the set reachable from `surface.rootId`. Raise `A2uiIntegrityError` naming the first lexicographically sorted component added or replaced since the surface's tree was last checked that is absent from that reachable set. Earlier committed components left unreachable when a later update rewrote their parent's children remain accepted. Empty surfaces (no components yet) and deleted surfaces are skipped. Because phase 2 runs after each message has been applied, a failed boundary check does not count as checking the surface and leaves the processor holding those components until handled: the caller either restores the surface to its state at the previous boundary or, when the messages were already emitted and cannot be rolled back, clears the caller's tracked changed-component set for that surface so those already-emitted unreachable components are not held against later boundaries (no protocol message removes a single component). Root presence and dangling references remain checked across the whole surface at every boundary.

The non-throwing `validateReferences()` accessor sits outside this pipeline. It exists for consumers that want to inspect a committed surface and report problems rather than abort, and the processor never calls it.

#### Catalog Scope

A component belongs to exactly one catalog, and from v1.0 one surface may mix catalogs: `createSurface.catalogId` is only the surface-level default, and a component (through `@catalogId`) or function call (through `catalogId`) may name a catalog of its own that overrides it. So the catalog is a **per-item** question, and answering it needs every supported catalog. That splits the work in two.

**`PayloadValidator` holds one catalog and checks one item against it.** Take the catalog in the constructor. Expose `validateComponent`, `validateFunction` and `validateTheme`, each checking a single item. Do not give it a payload-level entry point and do not let it reject a payload for naming another catalog: it cannot know which catalog an item belongs to, so deciding is not its job.

**`MessageProcessor` holds every supported catalog and does the routing.** It is the entry point for validation as well as for processing:

- Build one validator per supported catalog, on first use, and reuse it, so resolved component schemas are cached across messages rather than rebuilt per batch.
- Resolve the catalog for each item the same way: the catalog the item names (`@catalogId` on a v1.0 component, `catalogId` on a function call), which must be one of the surface's available catalogs, else the surface's default catalog from `createSurface`. If the item names a catalog the surface doesn't have, or names none on a surface with no default, raise `A2uiCatalogError` rather than skipping the item; skipping would report a payload valid that nothing had checked.
- Do not fall back to any other catalog, such as the first or only supported one. A fallback turns a typo in `catalogId` into a call to a same-named function in an unrelated catalog.
- An empty `catalogId` names a catalog like any other string (one that never exists), so it does not mean "use the default". A catalog ID that isn't a string, on a component or a call, violates the schema and raises `A2uiValidationError`; it is never ignored, which would resolve the item to the surface default.
- Raise `A2uiCatalogError` when a resolved `catalogId` is not one this processor supports.
- Record the default and available catalogs on the `SurfaceModel` when the surface is created, so a later `updateComponents` resolves against them.
- Expose `processMessages` as the single entry point for applying a payload to surface state and checking each message against the surface it joins. An agent uses it over its own output too, keeping a processor for the session so each payload is checked against the state the previous ones built.
- Envelope parsing is `AgentToRendererMessage.parseAll(payload, protocolVersion)`, not a validator method: it needs no catalog, which is what lets a payload be read before each message is matched to its surface.

Envelope parsing takes no catalog: the protocol version tag and the single-update-type rule read none. Make it a static on the message type, so a payload can be parsed before each message is matched to a surface, and so to a catalog.

In an agent, pass the negotiated catalog as the only supported one.

##### v1.0 Resolution Details

- **The surface default may be absent.** From v1.0 `createSurface.catalogId` is optional. A surface created without one has no default catalog, and every component and function call on it must name its own.
- **Updates resolve afresh.** A v1.0 `updateComponents` entry resolves its catalog like a new component, and does not inherit the catalog of the component it replaces. `component` is required on every entry. When the type or the resolved catalog changes, the processor replaces the `ComponentModel` rather than updating its properties. Before v1.0, components carry no catalog override: every component is in the surface catalog, and a bare `catalogId` on a component is an ordinary property.
- **A `ComponentModel` always has a catalog.** The processor resolves the catalog first and raises `A2uiCatalogError` if it can't, so it never builds a component model without one.
- **Nested function calls resolve per call.** Wire `{"@call": ...}` calls inside component properties or outer function arguments resolve per call: each runs in the catalog it names, else in the surface default (whereas non-system function calls parsed from `${...}` template expressions inside `formatString` inherit `formatString`'s resolved `catalogId`; see [Expression Resolution Logic (`formatString`)](#expression-resolution-logic-formatstring)). That is not necessarily the component's own catalog: a component from catalog A may call a function that only the default catalog B has. So the two objects split the checks:
  - `PayloadValidator` fully checks a nested call only when it runs in the validator's catalog: the call names that catalog, or the call names none and the component is in the surface default catalog. For any other call it checks only the function and argument identifiers. In the component schema, a v1.0 `FunctionCall` is checked only as an envelope (`@call`, `args`, `catalogId`), so that a call into another catalog isn't rejected by the component's catalog.
  - Called directly, the validator takes a component with no `@catalogId` to be in the surface default catalog, and one that names a `@catalogId` to possibly be in another. `SurfaceComponentsModel.validateComponentsUpdate` knows the surface default, so it passes the component's `@catalogId` to the validator only when the component's catalog isn't the default.
  - `MessageProcessor` walks every nested call before mutating state, resolves its catalog, and raises `A2uiCatalogError` if that fails, even without a `ValidationConfig`, since the call could never run. With a config it checks the arguments of the calls the validator left alone against the catalog they resolve to. It reports these errors in the same `A2uiValidationError` as the batch's component schema errors, so neither hides the other.
- **System functions belong to no catalog.** Reserved `@`-prefixed functions such as `@index` resolve without a catalog, so they work on a surface with no default. A call to one must not name a `catalogId`, and an unknown `@` name is an error. Calls nested in their arguments still resolve normally.
- **Before v1.0, a call's `catalogId` is ignored**, both at runtime and in validation: every call runs in, and is checked against, the surface catalog.

#### Component Envelope Keys

From v1.0 the optional component envelope mixins use reserved `@` keys at the root of a component object: `@catalogId`, `@accessibility`, and `@metadata` (from `ComponentCommon`), and `@checks` (from `Checkable`). `id` and `component` stay bare. The prefix keeps the envelope apart from catalog properties, so a v1.0 component schema may declare its own `catalogId`, `accessibility`, `metadata`, or `checks` property and receive it in `properties` like any other. See [Component envelope mixin keys](../../specification/v1_0/docs/evolution_guide.md#29-component-envelope-mixin-keys).

- **Split by the component schema, not by name.** The validator and processor decide which keys are envelope and which are properties from the resolved component schema: a bare key that the schema declares as its own property is a property; the `@` keys and the standard `ComponentCommon` / `Checkable` mixins are envelope.
- **Transition dual-read.** During the v1.0 transition, a v1.0 component may still carry a legacy bare `catalogId`, `accessibility`, `metadata`, or `checks`. Read it as the envelope key when the component schema does not declare a property of that name. A component that carries both `@foo` and bare `foo` for the same envelope key raises `A2uiValidationError`.
- **Validation.** `@metadata` is checked against `ComponentCommon.@metadata` (an `extensions` map with UAX #31 keys), `@catalogId` must be a string, `@accessibility` against `AccessibilityAttributes`, and `@checks` is allowed only on a component whose schema composes `Checkable`. Nested function calls inside `@accessibility` and `@checks` resolve and validate like calls in properties.
- **Root only.** The `@` exemption covers only the four envelope keys at the component root. A single-`@` key such as `"@metadata"` inside nested dynamic data (an `Action.event.context` value, a literal map) is still an `INVALID_RESERVED_KEY` unless escaped as `"@@metadata"`.
- **Serialization.** On v1.0 surfaces, `ComponentModel.componentTree` (`component_tree`) emits `@metadata`, and Dart's `ComponentModel.toJson()` emits `@catalogId` and `@metadata`, never the bare keys.
- **Pre-1.0 surfaces are unchanged.** v0.8, v0.9, and v0.9.1 keep bare `accessibility` and `checks`. A bare `metadata` or `catalogId` on a pre-1.0 component is an ordinary property, and an `@`-prefixed envelope key is rejected by the strict component schema.

#### Validation Implementation Matrix

The matrix below details the specific validation checks, their responsible component/method in `a2ui_core`, and the specific error class raised upon failure:

| Validation Category      | Specific Validation Check                                                                             | Responsible Component / Implementation                                    | Raised Error Type                          |
| :----------------------- | :---------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ | :----------------------------------------- |
| **Protocol Envelope**    | Single update type per message (`createSurface`, `updateComponents`, etc.)                            | `AgentToRendererMessage.parseAll()` (static, no catalog needed)           | `A2uiValidationError`                      |
| **Protocol Envelope**    | Valid `version` tag (`v0.8`, `v0.9`, `1.0`) & required envelope keys                                  | `AgentToRendererMessage.parseAll()` (static, no catalog needed)           | `A2uiValidationError`                      |
| **Identifier Syntax**    | Component, property, and function names comply with UAX #31 identifier syntax                         | `PayloadValidator` (`common/uax31`) / `Catalog` loader                    | `A2uiValidationError` / `A2uiCatalogError` |
| **Schema Referencing**   | In-memory `$ref` resolution against relative paths (`common_types.json`) without disk or network      | `PayloadValidator` (`referencing.Registry` / `Ajv`)                       | `A2uiValidationError`                      |
| **Surface Lifecycle**    | Surface non-existence on `createSurface` (no duplicates among active surfaces)                        | `MessageProcessor.processCreateSurface()` (`SurfaceGroupModel`)           | `A2uiIntegrityError`                       |
| **Surface Lifecycle**    | Surface existence on `updateComponents` and `updateDataModel` (`deleteSurface` on unknown is a no-op) | `MessageProcessor.processUpdateComponents()` / `processUpdateDataModel()` | `A2uiIntegrityError`                       |
| **Catalog Negotiation**  | `createSurface.catalogId`, component `@catalogId`, and function `catalogId` match negotiated catalog  | `new MessageProcessor({ catalogs: [negotiatedCatalog] })`                 | `A2uiCatalogError`                         |
| **Catalog Resolution**   | `createSurface.catalogId`, component `@catalogId`, and function `catalogId` exist in supported list   | `MessageProcessor.catalogFor()`                                           | `A2uiCatalogError`                         |
| **Catalog Scope**        | Each item resolved to its own catalog: item's `@catalogId`/`catalogId`, else default, else error      | `MessageProcessor.processMessages()` / `SurfaceModel.resolveCatalog()`    | `A2uiCatalogError`                         |
| **Catalog Scope**        | Component checked against the catalog it resolves to, not the whole supported set                     | `MessageProcessor.validatorFor(resolvedCatalog)`                          | `A2uiValidationError`                      |
| **Catalog Scope**        | v1.0 nested function call checked against the catalog it resolves to (not the component's)            | `MessageProcessor` nested-call pass / `PayloadValidator`                  | `A2uiCatalogError` / `A2uiValidationError` |
| **Component Keys**       | Required `id` and `component` (type name) on creation                                                 | `PayloadValidator` (Zod envelope schema)                                  | `A2uiValidationError`                      |
| **Component Properties** | Property schema validation against catalog definition                                                 | `PayloadValidator.validateComponent()`                                    | `A2uiValidationError`                      |
| **Function Arguments**   | Function call arguments validated against the catalog's function schema                               | `PayloadValidator.validateFunction()` / `RpcHandler`                      | `A2uiValidationError`                      |
| **Theme / Properties**   | `Theme` / `surfaceProperties` validation against catalog schema (pre-v1.0 only)                       | `PayloadValidator.validateTheme()`                                        | `A2uiValidationError`                      |
| **Graph Integrity**      | Duplicate component IDs within surface                                                                | `SurfaceComponentsModel.upsertComponent()`                                | `A2uiIntegrityError`                       |
| **Graph Integrity**      | Missing root component (`id="root"`)                                                                  | `SurfaceComponentsModel.validateSurfaceCompleteness()`                    | `A2uiIntegrityError`                       |
| **Graph Integrity**      | Dangling component references (pointers to missing IDs)                                               | `SurfaceComponentsModel.validateSurfaceCompleteness()`                    | `A2uiIntegrityError`                       |
| **Graph Topology**       | Self-reference detection (`comp_id == ref_id`)                                                        | `SurfaceComponentsModel.detectCycles()`                                   | `A2uiRecursionError`                       |
| **Graph Topology**       | Circular reference / cycle detection (DFS stack)                                                      | `SurfaceComponentsModel.detectCycles()`                                   | `A2uiRecursionError`                       |
| **Graph Topology**       | Unreachable / orphan component detection                                                              | `SurfaceComponentsModel.validateSurfaceCompleteness()`                    | `A2uiIntegrityError`                       |
| **Graph Topology**       | Composition constraints (`allowedParents` / `allowedChildren`)                                        | `SurfaceComponentsModel.validateComponentsUpdate()`                       | `A2uiValidationError`                      |
| **State Invariant**      | Duplicate component ID against the live surface (mutation guard, not a validation pass)               | `SurfaceComponentsModel.addComponent()`                                   | `A2uiStateError`                           |
| **Graph Topology**       | Component graph logical depth limit (>50)                                                             | `SurfaceComponentsModel.detectCycles()`                                   | `A2uiRecursionError`                       |
| **Depth & Syntax**       | Per-message JSON nesting depth limit (>50, depth 0 per message), which also bounds call nesting       | `MessageProcessor.processMessages()` (`validateRecursionAndPaths()`)      | `A2uiRecursionError`                       |
| **Depth & Syntax**       | JSON Pointer path syntax validation                                                                   | `MessageProcessor.processMessages()`                                      | `A2uiValidationError`                      |

##### Per-Message Depth, Wrapper Bounds & `ValidationConfig` Gating

Implementations MUST start each individual message's `validateRecursionAndPaths()` traversal at depth `0`, and MUST bound the containers around messages by `MAX_GLOBAL_DEPTH` (`50`): a nested batch array (`[...]`) adds 1 level, and a `{"messages": [...]}` envelope adds 2 (the wrapper object and its `messages` array). Wrapper nesting depth MUST be enforced unconditionally.

Sibling keys beside `messages` on a `{"messages": [...]}` wrapper carry no operations and MUST be ignored when extracting them. Implementations MUST still check those keys with `validateRecursionAndPaths()`, for depth and for `path`/`@path` syntax, by passing the wrapper object without its `messages` key and starting at the wrapper's depth.

Whether the per-message and wrapper sibling-key `validateRecursionAndPaths()` checks are gated on an active `ValidationConfig` on `MessageProcessor` (as in TypeScript and Dart) or run unconditionally in version adapters during envelope extraction (as in Python and Swift) is implementation-defined.

> [!NOTE]
> **Current SDK Deviations**: Dart `MessageProcessor` and Swift `BaseVersionAdapter` unwrap one container level, check depth after envelope parsing, and leave wrapper sibling keys unchecked. Python `VersionAdapterFactory.resolve_from_payload` reads the version through one container level, so `MessageProcessor` rejects a payload that nests containers deeper before `BaseVersionAdapter` unwraps it. TypeScript `BaseVersionAdapter.extractOperations` unwraps nested containers without a depth bound or sibling-key check of its own; `MessageProcessor` applies both before calling it.

---

### D. Bidirectional Remote Procedure Call (RPC) Layer (`a2ui.core.rpc`)

The RPC layer coordinates bidirectional remote function execution between client renderers and server-side agents. It allows agents to invoke functions registered in renderer catalogs (e.g. client device sensors, local storage, validation routines) and allows renderers to execute remote capabilities hosted on the agent.

> [!NOTE]
> **Protocol Availability**: Bidirectional Remote Procedure Call (RPC) execution is only available starting from protocol version 1.0 (`v1.0`+). Earlier protocol versions (v0.8, v0.9, v0.9.1) do not define `callRendererFunction`, `callAgentFunction`, `rendererFunctionResponse`, or `agentFunctionResponse` envelopes. Core SDK message processors operating on pre-v1.0 protocols reject these envelopes during validation.

```typescript
export enum RpcErrorCode {
  INVALID_FUNCTION_CALL = 'INVALID_FUNCTION_CALL',
  EXECUTION_ERROR = 'EXECUTION_ERROR',
  TIMEOUT = 'TIMEOUT',
  CANCELLED = 'CANCELLED',
  DISPOSED = 'DISPOSED',
  DUPLICATE = 'DUPLICATE',
  NO_LISTENER = 'NO_LISTENER',
}

export interface CallOptions {
  readonly timeoutSeconds?: number;
  readonly priority?: 'urgent' | 'normal' | 'background';
  readonly cancellationToken?: CancellationToken;
}

export interface PendingAgentCall {
  readonly correlationId: string;
  readonly resolve: (result: any) => void;
  readonly reject: (error: any) => void;
  readonly timerHandle?: ReturnType<typeof setTimeout>;
}

/** Receives every outbound message the handler emits, for the transport to send to the agent. */
export type OutboundMessageListener = (
  message: RendererFunctionResponseMessage | CallAgentFunctionMessage,
) => void | Promise<void>;

export class RpcHandler {
  constructor(options: {
    /** Catalogs available for function resolution. */
    catalogs: Catalog[];
    /** Required before `callAgentFunction` can be used. */
    outboundListener?: OutboundMessageListener;
    defaultTimeoutSeconds?: number;
  });

  /** Dispatches an outbound function call to the remote agent and awaits its correlated response. */
  callAgentFunction<T = unknown>(
    surfaceId: string,
    call: FunctionCall,
    options?: CallOptions,
  ): Promise<T>;

  /** Handles an inbound callRendererFunction message from the remote agent. */
  handleCallRendererFunction(
    message: CallRendererFunctionMessage,
    context?: DataContext,
    isUserActivated?: boolean,
  ): Promise<RendererFunctionResponseMessage>;

  /** Correlates and settles an inbound agentFunctionResponse message with its pending call. */
  handleAgentFunctionResponse(message: AgentFunctionResponseMessage): void;

  /** Fails every pending outbound call made from the surface with `RpcErrorCode.CANCELLED`. */
  cancelSurfaceCalls(surfaceId: string): void;

  /** Disposes the handler, cancelling all pending outbound requests. */
  dispose(reason?: string): void;
}
```

#### RPC Execution Lifecycle & Safeguards

1. **Inbound Call Execution (`handleCallRendererFunction`)**:
   - **Catalog Resolution Order**: Resolve the call's `catalogId` against the surface's `availableCatalogs`, then against the processor's global catalog list. If neither has it, return `RpcErrorCode.INVALID_FUNCTION_CALL`. Do not fall through to the surface default.

     Falling back to the first entry of the global catalog list is also wrong. It resolves against a catalog the surface may never have negotiated, so a typo in `catalogId` executes a same-named function from an unrelated catalog instead of failing. Once resolved, verify the catalog's `protocolVersion` is compatible with the surface before executing.

     A call with no `catalogId` should not reach this step. The schema requires `catalogId` on `callRendererFunction`, so inbound parsing should reject the message with `A2uiValidationError` and no `rendererFunctionResponse` will be sent. Agents should check this field against the schema before sending the message.

   - **Function Resolution & Argument Coercion**: Look up the function in the resolved catalog. If it is absent, or argument validation fails, return `RpcErrorCode.INVALID_FUNCTION_CALL`. Execute with the coerced arguments returned by `validateFunction`, never the raw payload.
   - **Permission & Activation Boundaries**: Verifies execution permissions. The function's `allowedCallers` must be `rendererOrAgent` or `agentOnly`; a `rendererOnly` function, including one that declares no `allowedCallers`, returns `RpcErrorCode.INVALID_FUNCTION_CALL`. If a function requires user activation (e.g., audio playback or clipboard write), execution checks that `isUserActivated === true`.
   - **Headless Fallback Context**: If called without an active DOM view context, provisions a headless `DataContext` backed by the surface or root data model so dynamic value resolutions and data path updates resolve cleanly without null reference errors.
   - **Execution Error Trapping**: Catches any unhandled exceptions during execution, converts them to structured error messages with `RpcErrorCode.EXECUTION_ERROR`, and emits `RendererFunctionResponseMessage`.

2. **Outbound Call Lifecycle (`callAgentFunction`)**:
   - **Correlation ID Tracking**: Generates a unique UUID correlation ID for each outbound call and stores a `PendingAgentCall` entry containing the completion future and timeout timer.
   - **Transport Listener Notification**: Emits the serialized `CallAgentFunctionMessage` to registered transport listeners (e.g. A2A or MCP client connections).
   - **Leak Prevention (`done_callback`)**: Attaches a completion callback to the returned future (e.g., `future.add_done_callback(_cleanup_pending)`). If the caller cancels the future externally or drops execution, pending registry state and timer handles are immediately reclaimed to prevent memory leaks.
   - **Listener Task Error Trapping**: Transport listener task completion callbacks must only remove or reject pending calls when the listener task itself fails or is cancelled; successful outbound delivery preserves the pending call to await the agent's correlated response.
   - **Timeout Enforcement**: If no correlated response is received before `timeoutSeconds` expires (default: 30 seconds), the pending call is rejected with `RpcErrorCode.TIMEOUT` and cleaned up.

3. **Renderer Fallback Routing (v1.0+)**:

   A renderer sends a function call it cannot run locally to the agent, as "Function Location Resolution & Fallback Routing" under `callAgentFunction` in the [v1.0 protocol](../../specification/v1_0/docs/a2ui_protocol.md) requires. This is required behavior for every renderer core, not an optional feature. The agent's side is the optional [`agent_functions`](../features/agent_functions.blueprint.md) feature.
   - **When a call routes**: All of the following hold. The surface is v1.0 or later. The function is not a reserved `@` system function. The call's catalog resolves (its `catalogId`, else the surface default; see [Catalog Scope](#catalog-scope)); a call whose catalog doesn't resolve is a `CATALOG_ERROR` and is never sent. The resolved catalog has no executable implementation of the function: it either doesn't declare it, or declares it schema-only. The surface has an agent function caller. Otherwise nothing changes: an implemented function runs locally, and a missing one is the usual local `EXPRESSION_ERROR`.
   - **The surface's agent function caller**: `SurfaceModel` holds an optional caller that sends a call to the agent and resolves with its result. `MessageProcessor` installs it on each v1.0 surface only when it has an outbound listener, and dispatches through `RpcHandler.callAgentFunction` with the processor's timeout. Without a listener there is no way to reach the agent, so calls keep failing locally rather than with `NO_LISTENER`.
   - **Resolved `catalogId`**: Every outbound `callFunction` names the catalog the call resolved to, also when the payload left `catalogId` out and relied on the surface default, so the agent never tracks surface defaults. `args` carries resolved values.
   - **Schema-only functions**: For a function the resolved catalog declares without an implementation, apply the same checks a local call gets before sending: refuse an `agentOnly` function and enforce `requiresUserActivation`, both as `EXPRESSION_ERROR`, then validate the arguments against the declared schema. A validation failure is an `EXPRESSION_ERROR` and nothing is sent. Send the result of the same full schema parse a local implementation's arguments get, with the schema's defaults applied, nested object defaults included, whether the catalog came from code or from a document. A function the catalog doesn't declare is sent with its resolved arguments as they are. A schema-only `rendererOnly` function routes: routing is a renderer-initiated call, which `rendererOnly` allows.
   - **Pending value and errors**: The value is pending (the language's null or undefined) until `agentFunctionResponse` arrives. An agent error response or a timeout is always reported on the surface's internal `onError` channel as `EXPRESSION_ERROR`, carrying the agent's message and (internally) the `functionCallId` for correlation (on the wire, `renderer_to_agent.json#error` enforces `surfaceId` XOR `functionCallId`), and the value stays null. A call that fails with `CANCELLED` (the surface was deleted or disposed, or its calls were cancelled) reports nothing. A check rule whose condition waits on the agent doesn't fail while it is pending, so the component isn't shown as invalid; when the call settles the rule is evaluated, and a failed call makes it invalid and notifies subscribers. Routing applies to every renderer call: property bindings, check rules, `functionCall` actions, and the `context` and `userMessage` of event actions.
   - **Nested arguments**: Settle asynchronous argument values before the call runs or is sent, as for local calls. A call whose argument is a pending agent result waits for it instead of running with a null argument. If a nested argument failed, the enclosing call does not run or send, and the failure is reported once rather than again for each enclosing call. Sibling arguments inside one function call, or one object or list, resolve concurrently, so their agent calls are all sent before any is answered. When one fails, the siblings not yet sent are aborted where possible, late failures are silent, and the enclosing call doesn't run. Event action entries are the exception: they resolve in order (see Event actions).
   - **Arguments must be JSON**: A call is sent only when its resolved arguments have a faithful JSON form: whatever the SDK's standard JSON encoder serializes faithfully, minus NaN and the infinities. Values the SDK injects itself, such as schema defaults, always pass. A value without one (NaN or an infinity in every language, and in JavaScript also a `Date`, function, symbol, bigint or other non-plain object) fails the call locally with `EXPRESSION_ERROR`, naming the function, and it is not sent, shared or cached. An object property whose value is absent (JavaScript `undefined`) is left out, as JSON does, so an optional argument bound to a missing path still works; an absent array element is an error.
   - **Event actions**: An event action's `context` entries resolve in declared order, then its `userMessage`, one at a time: an entry that calls the agent is awaited before the next one is evaluated. The first entry that fails stops resolution, so no later entry is evaluated and no later call is sent, and the action is not dispatched; the failure is reported once. Event actions are user-activated by default, and an explicit user activation setting applies to them as it does to `functionCall` actions. A `userMessage` that resolves to a value that is neither a string nor null is an `INVALID_ACTION` and nothing is dispatched, whether it resolved synchronously or after an agent call; one that resolves to null, such as a binding to a missing path, is absent and the action is dispatched without it. This check belongs to action resolution; the low-level dispatch never validates and leaves out a `userMessage` that isn't a non-empty string. A malformed context value, such as an object with an unknown `@` key, is an `EXPRESSION_ERROR` carrying `surfaceId` and the message "Action event context entry '<key>' is invalid: <reason>" ("Action event userMessage is invalid: <reason>" for `userMessage`), and the action isn't dispatched. The result is the same whether the entry comes first or after one that waited on the agent.
   - **Error codes in actions**: A local function that ran and threw or failed while running an action (`functionCall`, an event's `context` or `userMessage`, or a binder action closure) is an `EXECUTION_ERROR`. A refusal is an `EXPRESSION_ERROR` in every context, actions included: an unknown function, arguments that fail validation, an `agentOnly` function, or a function that requires user activation in a passive evaluation. Agent errors and timeouts stay `EXPRESSION_ERROR`. Action closures never return internal pending or failed values.
   - **Evaluations that can't wait never route**: A call is routed only where its result can wait for a pending value: a binding, a check rule or an action.
     - A one-shot synchronous read outside any binding or action never sends. It returns the answer the surface already holds for the exact same call (same resolved `catalogId`, name and arguments), if one has settled, and otherwise reports `EXPRESSION_ERROR`.
     - A `formatString` template part (`${...}`) that calls a function the catalog doesn't implement is refused: `EXPRESSION_ERROR` naming the function, nothing sent, and the part renders empty. Template parts never wait, and the refusal holds even when the surface already holds an answer for that call.
     - The arguments of an agent-initiated `callRendererFunction` are never routed, even when the surface holds an answer. A nested unimplemented function fails as before routing existed: the response is `EXECUTION_ERROR` carrying the local error message, and a nested argument that failed without a message gives "An argument of the function call could not be resolved."
   - **Sharing and caching**: The protocol lets a renderer share an identical in-flight call and reuse a settled answer within a surface for reactive evaluations (bindings and checks) only; imperative evaluations (actions) must send each time, so agent functions with side effects belong in actions. Calls are identified by resolved `catalogId`, function name and arguments, compared with object keys in canonical order and array order kept. For reactive evaluation, an identical call still awaiting its response shares that request, and the surface caches settled answers so that re-evaluating a binding, or a bound argument returning to an earlier value, does not send the request again. Each caller gets its own copy of a shared or cached answer. When a call settles, only the bindings that made it re-evaluate, never every binding on the surface. The cache is bounded (256 entries by default, evicting the oldest entry first; configurable per SDK), and an answer a mounted binding still uses is never lost to eviction in a way that makes the binding send again in a loop: the binding keeps its own settled value, or live entries aren't evicted. Replacing or clearing the surface's agent function caller drops the shared calls and the cache, and an answer that arrives for a replaced caller isn't cached. A failed call (an agent error or a timeout) is evicted before subscribers are notified, so a new evaluation (such as a newly mounted component) sends it again, but a subscription that already saw it fail remembers the failure, and sends the call again only when the call's own `catalogId`, name or arguments change or the node mounts again, not when an unrelated path the binding reads changes. A cancellation is never remembered as a failure: after a call is cancelled on a live surface, the next re-evaluation with equal arguments sends it again. Imperative calls from actions never share a request or read the cache: each one sends a fresh call.
   - **Surface deletion and disposal**: `deleteSurface` cancels the surface's pending calls through `RpcHandler.cancelSurfaceCalls` (code `CANCELLED`), and the cancellation is not reported. Disposing the surface removes its caller and clears its shared calls and cache. A call made on a deleted or disposed surface, including one from an action that resumes after `deleteSurface`, sends nothing and fails with `CANCELLED`, and an evaluation that was already aborted sends nothing.
   - **Inbound calls are unaffected**: Fallback routing applies only to calls the renderer evaluates. An agent's `callRendererFunction` for a function the resolved catalog doesn't have still gets `RpcErrorCode.INVALID_FUNCTION_CALL`, and its arguments are never routed (see Evaluations that can't wait never route).
   - **Validation**: Fallback routing only applies to calls validation accepts. See `allowUnknownElements` under [`ValidationConfig`](#validationconfig--payloadvalidator) for what a strict renderer must do. Inside expression evaluation, a call to a function the catalog lacks is not rejected before routing when the surface has a caller.

4. **Synchronous & Asynchronous Loop Bridging**:
   - In hybrid or synchronous runtime environments (e.g. Python synchronous SDK consumers), calling asynchronous RPC handlers while an event loop is already active must avoid re-entrant loop conflicts (such as `RuntimeError: This event loop is already running`).
   - Implementations bridge this by dispatching the asynchronous execution to a dedicated background single-worker thread (`ThreadPoolExecutor(max_workers=1)`) and waiting on the result synchronously.

5. **Lifecycle Disposal (`dispose`)**:
   - Calling `dispose(reason)` cancels all outstanding pending calls with `RpcErrorCode.CANCELLED`, rejects subsequent calls with `RpcErrorCode.DISPOSED`, clears all active timeout timers, removes registered transport listeners, and cleans up internal executor threads.

---

### E. The Framework-Agnostic Data Layer

The Data Layer maintains a long-lived, mutable state object. This layer follows the exact same design in all programming languages and **does not require design work when porting to a new framework**.

#### Prerequisites

To implement the Data Layer effectively, your target environment needs two foundational utilities:

##### 1. Schema Library

To represent and validate component and function APIs, the Data Layer requires a **Schema Library** (like **Zod** in TypeScript or **Pydantic** in Python) that allows for programmatic definition of schemas and the ability to export them to standard JSON Schema. If no suitable library exists, raw JSON Schema strings or `Codable` structs can be used.

##### 2. Observable Library

A2UI relies on standard observer patterns. The Data Layer needs two types of reactivity:

- **Event Streams**: Simple publish/subscribe mechanisms for discrete events (e.g., `onSurfaceCreated`, `onAction`).
- **Stateful Streams (Signals)**: Reactive variables that hold an initial value synchronously upon subscription, and notify listeners of future changes (e.g., DataModel paths, function results). Crucially, the subscription must provide a clear mechanism to **unsubscribe** (e.g., a `dispose()` method) to prevent memory leaks.

#### Design Principles

##### 1. The "Add" Pattern for Composition

We strictly separate **construction** from **composition**. Parent containers do not act as factories for their children.

```typescript
const child = new ChildModel(config);
parent.addChild(child);
```

##### 2. Standard Observer Pattern

Models must provide a mechanism for the rendering layer to observe changes.

1.  **Low Dependency**: Prefer "lowest common denominator" mechanisms.
2.  **Multi-Cast**: Support multiple listeners registered simultaneously.
3.  **Unsubscribe Pattern**: There MUST be a clear way to stop listening.
4.  **Payload Support**: Communicate specific data updates and lifecycle events.
5.  **Consistency**: Used uniformly across `SurfaceGroupModel` (lifecycle), `SurfaceModel` (actions), `SurfaceComponentsModel` (lifecycle), `ComponentModel` (updates), and `DataModel` (data changes).

##### 3. Granular Reactivity

The model is designed to support high-performance rendering through granular updates.

- **Structure Changes**: The `SurfaceComponentsModel` notifies when items are added/removed.
- **Property Changes**: The `ComponentModel` notifies when its specific configuration changes.
- **Data Changes**: The `DataModel` notifies only subscribers to the specific path that changed.

#### Protocol Models & Serialization

The framework-agnostic layer is responsible for defining strict, native type representations of the A2UI JSON schemas. Renderers should not pass raw generic dictionaries (like `Map<String, Any>` or `Record<string, any>`) directly into the state layer.

Developers must create data classes, structs, or interfaces (e.g., `data class` in Kotlin, `Codable struct` in Swift, or Zod-validated `interface` in TypeScript) that perfectly mirror the official JSON specifications. This creates a safe boundary between the raw network stream and the internal state models.

**Required Data Structures:**

> [!NOTE]
> **Multi-Version Protocol Support**: Each top-level message and metadata object must cover multiple A2ui protocol versions. For example, `AgentToRendererMessage` must represent every supported protocol version (including the v0.9 `ServerToClientMessage`), typically implemented using an enum or union type across the versioned schema models.

- **Agent-to-Renderer Messages:** `AgentToRendererMessage` (a multi-version union/protocol type covering `ServerToClientMessage`), `CreateSurfaceMessage`, `UpdateComponentsMessage`, `UpdateDataModelMessage`, `DeleteSurfaceMessage`.
- **Renderer-to-Agent Events:** `RendererToAgentEvent` (a multi-version union/protocol type covering `ClientToServerMessage`), `ActionMessage`, `ErrorMessage`.
- **Batch Wrappers:** `AgentToRendererMessageListWrapper` and `RendererToAgentMessageListWrapper`, each a multi-version union of the `{messages: [...]}` envelope.
- **Entry-Point Unions:** `AgentToRendererMessagePayload` and `RendererToAgentMessagePayload`, the full set of shapes the processor accepts or emits. See [Accepted Input](#accepted-input-agenttorenderermessagepayload).
- **Renderer Metadata:** `A2uiRendererCapabilities` (covering `A2uiClientCapabilities`), `InlineCatalog`, `FunctionDefinition`, `RendererDataModel`.

**JSON Serialization & Validation:**

- **Inbound (Parsing)**: The core library must provide a mechanism to deserialize a raw JSON string into a strongly-typed `AgentToRendererMessage`. If the payload violates the A2UI JSON schema, this layer must throw an `A2uiValidationError` _before_ the message reaches the state models.
- **Outbound (Stringifying)**: The core library must serialize renderer-to-agent events and capabilities from their strict native types back into valid JSON strings to hand off to the transport layer.

#### The State Models

##### SurfaceGroupModel & SurfaceModel

The root containers for active surfaces and their catalogs, data, and components.

Surface lifecycle is observed through `SurfaceGroupModel`'s event sources. There is no separate listener-registration method: a second mechanism for the same events would have to be kept in sync with these, and the observer pattern above is already the standard the state models follow.

```typescript
class SurfaceGroupModel<T extends ComponentApi> {
  addSurface(surface: SurfaceModel<T>): void;
  deleteSurface(id: string): void;
  getSurface(id: string): SurfaceModel<T> | undefined;

  readonly onSurfaceCreated: EventSource<SurfaceModel<T>>;
  readonly onSurfaceDeleted: EventSource<string>;
  /** Re-emits every constituent surface's actions. */
  readonly onAction: EventSource<A2uiRendererAction>;
}

/**
 * Matches 'action' in specification/v1_0/json/renderer_to_agent.json.
 */
interface A2uiRendererAction {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  timestamp: string; // ISO 8601
  context: Record<string, any>;
  /** Optional human-readable message resolved from 'action.event.userMessage'. */
  userMessage?: string;
  /**
   * The catalog that owns the action's source component, when it differs from
   * the surface default. Without it an agent cannot tell apart two same-named
   * actions contributed by different catalogs on the same surface.
   */
  catalogId?: string;
  /** Optional 'action.metadata' envelope ('{ extensions }') attached at dispatch time. */
  metadata?: A2uiMetadata;
}

type ActionListener = (action: A2uiRendererAction) => void | Promise<void>;

/**
 * Shared metadata contract of SurfaceModel and ComponentModel. Every write validates
 * 'extensions' keys as UAX #31 identifiers (A2uiValidationError otherwise), stores a
 * defensive deep copy, and is a no-op when the new value is structurally equal to the
 * stored one. Removing the last extension key clears 'metadata' to undefined.
 */
interface MetadataHolder {
  /** Synchronous snapshot of the current metadata envelope; assigning validates and updates reactively. */
  metadata: A2uiMetadata | undefined;
  /** Convenience view of 'metadata.extensions'. */
  readonly extensions: Readonly<Record<string, unknown>> | undefined;
  /** Fires after a write changes the stored value, from the wire or from a local mutation. */
  readonly onMetadataChanged: EventSource<A2uiMetadata | undefined>;
  /** Sets one extension key. 'null' is a stored value, not a deletion. */
  setExtension(key: string, value: unknown): void;
  removeExtension(key: string): void;
}

class SurfaceModel<T extends ComponentApi> implements MetadataHolder {
  readonly id: string;
...
  /**
   * The catalog named by 'createSurface.catalogId'; used when nothing overrides it.
   * Undefined on a v1.0 surface created without a 'catalogId'.
   */
  readonly defaultCatalog: Catalog<T> | undefined;

  /**
   * Every catalog this surface may draw from: the processor's supported catalogs
   * filtered to those version-compatible with the surface. All 'catalogId'
   * overrides resolve against this map.
   */
  readonly availableCatalogs: ReadonlyMap<string, Catalog<T>>;

  /**
   * Resolves the catalog an item runs in: the named catalog from
   * 'availableCatalogs', else 'defaultCatalog'. Throws A2uiCatalogError when the
   * named catalog isn't available or when nothing is named and there is no
   * default. 'subject' (e.g. "Function call 'upper'") prefixes the message.
   */
  resolveCatalog(catalogId: string | undefined, subject?: string): Catalog<T>;

  readonly dataModel: DataModel;
  readonly componentsModel: SurfaceComponentsModel;

  /** The id of the component that roots the tree. Defaults to 'root'; v0.8 may override it. */
  readonly rootId: string;

  /** Pre-v1.0 only. v1.0 removed 'theme' from 'createSurface'. */
  readonly theme?: Record<string, any>;

  /** If true, the renderer should send the full data model with actions. */
  readonly sendDataModel: boolean;

  /**
   * 'createSurface.metadata' (v1.0+), mutable locally through the 'metadata'
   * property setter and 'setExtension'/'removeExtension' methods. Also exposed
   * as a read-only reactive signal because adapter views reach the surface
   * through ambient context rather than through a node.
   */
  metadata: A2uiMetadata | undefined;
  readonly metadataSignal: ReadonlySignal<A2uiMetadata | undefined>;

  readonly onAction: EventSource<A2uiRendererAction>;
  /**
   * Dispatches an action from this surface.
   * @param payload The raw action event from the component.
   * @param sourceComponentId The ID of the component that triggered the action.
   * @param metadata Optional 'action.metadata' envelope; its 'extensions' keys are
   *   validated as UAX #31 identifiers and the copy is attached to the emitted action.
   */
  dispatchAction(
    payload: Record<string, any>,
    sourceComponentId: string,
    metadata?: A2uiMetadata,
  ): Promise<void>;
}
```

A surface holds a set of catalogs, not one. `defaultCatalog` only decides what an unqualified reference means; it is not the boundary of what the surface can use. Modelling the surface with a single `catalog` field makes every `catalogId` override unrepresentable, and the resulting failures are hard to read because they surface as "component not found" or "function not found" against whichever catalog happened to be the default.

`availableCatalogs` is populated at `createSurface` time by filtering the processor's catalog list with `isCatalogVersionCompatible` against the surface's protocol version. An override naming a catalog outside this map raises `A2uiCatalogError`.

`resolveCatalog` is the one implementation of the resolution rule. The processor's validation and `DataContext`'s runtime dispatch both use it, so a call that validates is a call that runs, against the same catalog.

##### `SurfaceComponentsModel` & `ComponentModel`

Manages the raw JSON configuration of components in a flat map. In languages with a built-in immutable map type, `SurfaceComponentsModel` can expose a single `ImmutableMap<string, ComponentModel>` property rather than separate `get(componentId)` and `getAll()` getter methods.

```typescript
class SurfaceComponentsModel {
  /** Can be replaced by an ImmutableMap<string, ComponentModel> property in supporting languages. */
  get(componentId: string): ComponentModel | undefined;

  /** Can be replaced by an ImmutableMap<string, ComponentModel> property in supporting languages. */
  getAll(): Map<string, ComponentModel>;

  /**
   * Mutation guard, not a validation entry point. Throws A2uiStateError if a component with
   * the same ID is already on the surface, and performs no schema, composition, or topology
   * checks. Callers are responsible for validating a candidate graph beforehand.
   */
  addComponent(component: ComponentModel): void;

  removeComponent(componentId: string): void;
  dispose(): void;

  /** Child component IDs referenced by a component, derived from the catalog's reference map. */
  getChildIds(componentId: string): string[];

  /**
   * Validates an inbound batch against a prospective merge of the batch into the current
   * surface, so a rejected update leaves state untouched. Checks payload-local duplicate IDs,
   * per-component property schemas, composition constraints, then delegates to validateTopology.
   * Holds the surface default catalog, so on v1.0 it gives the validator a component's
   * '@catalogId' only when the component's catalog is not the default (see Catalog Scope).
   */
  validateComponentsUpdate(
    newComponents: ComponentModel[],
    rootId?: string,
    config?: ValidationConfig,
  ): void;

  /**
   * Validates the committed graph in order: root presence, dangling references, cycles and
   * depth (via detectCycles), then reachability from the root. Each check is individually
   * suppressible through ValidationConfig so partially streamed surfaces can be tolerated.
   */
  validateTopology(options?: ValidationConfig): void;

  /**
   * Checks self-references across all components regardless of `allowMissingRoot`, then walks
   * the graph depth-first, raising A2uiRecursionError on a self-reference, a back edge, or a
   * traversal deeper than the global limit. When `allowMissingRoot` is false, the depth-first
   * traversal starts at `rootId`. When `allowMissingRoot` is true, traversal visits every
   * component in the graph (not only those reachable from `rootId`) so cycles in unrooted
   * subgraphs are rejected before the root arrives. A single-`visited`-set DFS over sorted
   * IDs is permitted here (order-independent subtree-height tracking is not required), so
   * depth violations on chains whose descendants sort before their ancestors (including
   * rooted paths) are not guaranteed to be rejected until `detectCycles` runs with
   * `allowMissingRoot` false. Returns all component IDs when `allowMissingRoot` is true,
   * or only the IDs reachable from `rootId` when `allowMissingRoot` is false (which
   * validateTopology reuses for its orphan check).
   */
  detectCycles(options?: ValidationConfig): Set<string>;

  /**
   * Non-throwing wrapper over validateTopology for consumers that inspect a committed surface
   * and report problems rather than abort. Returns the first error encountered, or an empty
   * array when the graph is valid. Not part of the processing pipeline.
   */
  validateReferences(options?: ValidationConfig): A2uiValidationError[];

  readonly onCreated: EventSource<ComponentModel>;
  readonly onDeleted: EventSource<string>;
}

class ComponentModel implements MetadataHolder {
  readonly id: string;
  readonly type: string; // Component name (e.g. 'Button')

  /**
   * The catalog that declares this component: the catalog its '@catalogId' names,
   * else the surface's 'defaultCatalog'. Required: the processor resolves it
   * before building the model and fails with A2uiCatalogError if it can't, so a
   * component model never exists without a catalog. Property validation and
   * node resolution both use this, never the surface default directly. The
   * model does not keep the '@catalogId' it was written with; whether the
   * component is in the surface default catalog is read by comparing this
   * catalog with 'defaultCatalog'.
   */
  readonly catalog: Catalog;

  get properties(): Record<string, any>;
  set properties(newProps: Record<string, any>);

  /**
   * 'ComponentCommon.@metadata' (v1.0+), kept apart from 'properties' so a schema
   * property named 'metadata' never collides with the envelope. An
   * 'updateComponents' entry replaces the definition in full: the processor
   * assigns 'metadata' with the incoming '@metadata' value (undefined when omitted), so stale
   * metadata never survives an update. The model exposes no public metadata
   * signal; resolved nodes derive 'ComponentNode.metadata' from the model (see the
   * node resolution feature blueprint), and 'onMetadataChanged' serves non-signal
   * consumers. In languages where ComponentModel is a value type or property setters
   * cannot throw (e.g. Swift), throwing mutators live on ComponentModel and
   * SurfaceComponentsModel (e.g. 'setMetadata(metadata, forComponentId)').
   */
  metadata: A2uiMetadata | undefined;

  readonly onUpdated: EventSource<ComponentModel>;
}
```

The processor applies an `updateComponents` entry to an existing component inside one reactive batch, so property and metadata signal writes coalesce for signal consumers. `onUpdated` fires only when `properties` changed; a metadata-only update fires `onMetadataChanged` alone and never re-emits resolved `props`.

##### `DataModel`

A dedicated store for application data.

```typescript
interface Subscription<T> {
  readonly value: T | undefined; // Latest evaluated value
  unsubscribe(): void;
}

class DataModel {
  get(path: string): any; // Resolve JSON Pointer to value
  set(path: string, value: any): void; // Atomic update at path
  subscribe<T>(path: string, onChange: (v: T | undefined) => void): Subscription<T>; // Reactive path monitoring
  dispose(): void;
}
```

**JSON Pointer Implementation Rules**:

1.  **A2UI Extension**: A2UI extends JSON Pointer to support **Relative Paths** that do not start with a forward slash `/` (e.g., `name` vs `/name`). These resolve relative to the current evaluation scope.
2.  **Auto-typing (Auto-vivification)**: When setting a value at a nested path (e.g., `/a/b/0/c`), create intermediate segments **that do not yet exist**. If the next segment is numeric (`0`), initialize as an Array `[]`, otherwise an Object `{}`.
3.  **Traversing an Existing Primitive Raises**: If an intermediate segment already holds a primitive, `set` MUST raise `A2uiDataError` naming the path. Replacing that primitive with a fresh container to continue the write destroys committed application data with no error and no event, so the loss is only discovered later when a read returns the wrong shape.
4.  **Forbidden Keys**: Reject any path containing `__proto__`, `constructor`, or `prototype` with `A2uiDataError`. The check is normative in every language, not only those with prototype chains, so that a payload behaves the same everywhere.
5.  **Notification Strategy (Bubble & Cascade)**: Notify exact matches, bubble up to all parent paths, and cascade down to all nested descendant paths.
6.  **Undefined Handling**: Setting an object key to `undefined` removes the key. Setting an array index to `undefined` preserves length but empties the index (sparse array).
7.  **Null Write to an Absent Value**: If reading the path already yields nothing, writing `null` or `undefined` there is a no-op: no parents are created, no key is added, and no notification fires. The test is on the value at the full path, not on whether its parent exists, so a `null` write to a missing key under an existing object is also a no-op. Auto-vivifying parents only to delete the leaf leaves behind empty containers the payload never asked for. When the path does resolve to a value, a `null` write is an ordinary removal and follows rule 6.
8.  **Root Replacement**: `set('/', null)` resets the document to an empty object `{}`, never to null. A null root makes every later read return null, which reads as data loss rather than a reset.
9.  **Value Ownership**: The data model owns what it stores. Implementations deep-copy on construction and on every `set`, so a caller mutating a payload object afterwards cannot reach into committed state. Storing the caller's reference makes reactivity depend on whether the caller happened to reuse an object.

**Type Coercion Standards**:

These rules apply to component properties and to function arguments whose schema type is `DynamicBoolean`, `DynamicString` or `DynamicNumber`.

| Input Type                 | Target Type | Result                                                                  |
| :------------------------- | :---------- | :---------------------------------------------------------------------- |
| `String` ("true", "false") | `Boolean`   | `true` or `false` (case-insensitive). Any other string maps to `false`. |
| `Number` (non-zero)        | `Boolean`   | `true`                                                                  |
| `Number` (0)               | `Boolean`   | `false`                                                                 |
| `null` / absent            | `Boolean`   | `false`                                                                 |
| `ValidationResult`         | `Boolean`   | Its `valid` property                                                    |
| Other object or array      | `Boolean`   | `false`                                                                 |
| `Any`                      | `String`    | Locale-neutral string representation                                    |
| `null` / `undefined`       | `String`    | `""` (empty string)                                                     |
| `Number`                   | `Number`    | Unchanged (invalid / non-numeric values are NOT coerced to `0`)         |

---

### F. Resolution Layer (`a2ui.core.resolution`)

Transient objects created on-demand during rendering to solve "scope" and binding resolution.

```typescript
class DataContext {
  constructor(dataModel: DataModel, path: string, surface: SurfaceModel);
  readonly path: string;
  set(path: string, value: unknown): void;
  resolveDynamicValue<V>(v: DynamicValue): V;
  subscribeDynamicValue<V>(v: DynamicValue, onChange: (v: V | undefined) => void): Subscription<V>;
  nested(relativePath: string): DataContext;
}
```

##### Resolution rules

_Per-call catalog dispatch._ A `FunctionCall` may carry a `catalogId`. `DataContext` resolves the target catalog per call with `SurfaceModel.resolveCatalog`: the named catalog from the surface's `availableCatalogs`, else `defaultCatalog`, with no other fallback. A `catalogId` naming a catalog outside `availableCatalogs`, or no `catalogId` on a surface with no default, raises `A2uiCatalogError`. It MUST NOT capture a single catalog's invoker at construction: a context built for a surface outlives any one call, and a captured invoker cannot reach a function the call explicitly asked for by catalog. Reserved `@` system functions such as `@index` need no catalog. Before v1.0 a call's `catalogId` is ignored and every call runs in the surface catalog.

This depends on `catalogId` surviving deserialization. If the `FunctionCall` model used at runtime is the pre-v1.0 shape (`call`, `args`, `returnType`), a strict schema library strips `catalogId` before resolution ever sees it, and every call silently resolves against the default catalog. Version-specific schema models must be selected by the surface's protocol version rather than aliased back to a legacy definition.

_Renderer callers._ Every call `DataContext` evaluates is a renderer call: a property binding, a check, a `functionCall` action, the `context` or `userMessage` of an event action, or a call nested in the arguments of any of them. A function whose `allowedCallers` is `agentOnly` runs only for an agent-initiated `callRendererFunction`, which `RpcHandler` executes without going through `DataContext`'s function invocation. `DataContext` therefore refuses an `agentOnly` function with `A2uiExpressionError`, before the user activation check and before running it, and reports it as an `EXPRESSION_ERROR` on the surface. A function that declares no `allowedCallers` is `rendererOnly` and runs.

_Recursion into nested containers._ `resolveDynamicValue` recurses into plain objects and arrays, resolving bindings at any depth. Returning a plain object unresolved means a nested binding such as `{"style": {"color": {"@path": "/accent"}}}` reaches the renderer as a raw pointer object. Recovering that only through a higher-level schema walk leaves direct `DataContext` callers, including conformance harnesses, with different results from the framework path.

_Expression errors are dispatched, not thrown._ A failure while evaluating a bound expression (unknown function, bad arguments) dispatches an `EXPRESSION_ERROR` to the surface and yields an undefined value for that binding. A call whose catalog can't be resolved dispatches a `CATALOG_ERROR` instead: the expression may be fine, and the function may exist in a catalog the surface doesn't have, so the agent needs to tell the two apart. Throwing out of the resolution pass aborts the whole tree, so one malformed binding blanks an otherwise renderable surface. The RPC path is different: it returns a structured error response, since there is a caller waiting on a result.

_Out-of-scope `@index`._ `@index` outside any repeater scope raises `A2uiValidationError`. Defaulting it to `0` invents a value the payload never supplied and produces a plausible-looking wrong render instead of an error.

_Parser bounds._ The expression parser enforces one shared maximum nesting depth across implementations, and applies it to argument recursion as well as to the top-level expression. Depth limits that differ per language mean the same payload parses in one SDK and is rejected in another; an unbounded argument path is a denial-of-service vector on adversarial input.

##### `GenericBinder`

`GenericBinder` walks a component's declared schema to classify each property as dynamic, action, structural, or checkable, and produces the bound property set the renderer consumes, including two-way setters and action closures.

Classification reaches into lists and objects, so an action, binding or child list inside a list item is bound as it is at the top level. In a language that types the bound property set, its type says so too: a nested action is a function, not the raw action object. A list of check rules is the exception: the binder evaluates the rules and passes the list on as it is.

Classification is driven by the catalog schema, never by inspecting values or matching property names. Hardcoding a catalog property name (for example, treating a bare property literally named `checks` as special) is a catalog-agnostic violation under `AGENTS.md` §8: it silently privileges one catalog's vocabulary and breaks any catalog that names the concept differently.

_Escape Hatch_: Component implementations can use `ctx.surfaceComponents` to inspect the metadata of other components in the same surface (e.g. a `Row` checking if children have a `weight` property). This is discouraged but necessary for some layout engines.

---

### G. Exceptions (`a2ui.core.exceptions`)

Structured exception hierarchy used to report issues across core operations:

```typescript
/** The base exception class for all A2UI core failures. */
export class A2uiError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'A2uiError';
  }
}

/** Raised when layouts violate formal schema structural boundaries. */
export class A2uiValidationError extends A2uiError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'A2uiValidationError';
  }
}

/** Raised when loading catalog assets or compiling components schema maps. */
export class A2uiCatalogError extends A2uiError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'A2uiCatalogError';
  }
}

/** Raised when relationship checks or layout parent links are broken. */
export class A2uiIntegrityError extends A2uiValidationError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'A2uiIntegrityError';
  }
}

/** Raised when layout nested structures exceed depth limits. */
export class A2uiRecursionError extends A2uiValidationError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'A2uiRecursionError';
  }
}

/** Raised when a remote procedure call fails, times out, is rejected, or lacks a listener. */
export class A2uiRpcError extends A2uiError {
  readonly code: RpcErrorCode;
  constructor(
    message: string,
    code: RpcErrorCode = RpcErrorCode.EXECUTION_ERROR,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'A2uiRpcError';
    this.code = code;
  }
}

/** Raised when a data model read or write cannot be satisfied at the given path. */
export class A2uiDataError extends A2uiError {
  /* name = 'A2uiDataError' */
}

/** Raised when the surface or component state machine is asked for an illegal transition. */
export class A2uiStateError extends A2uiError {
  /* name = 'A2uiStateError' */
}

/** Raised when raw model output cannot be extracted or decoded into a payload. */
export class A2uiParseError extends A2uiError {
  /* name = 'A2uiParseError' */
}

/** Raised when a bound expression cannot be evaluated. */
export class A2uiExpressionError extends A2uiError {
  /* name = 'A2uiExpressionError' */
}
```

**Parsing wire JSON raises from this hierarchy, never from the language.** Check the shape before casting and raise `A2uiValidationError` with the offending value attached. A raw `TypeError` or `ClassCastException` escapes the hierarchy a caller can catch. The same applies to the expression parser: a malformed expression raises `A2uiParseError` or `A2uiExpressionError`, not a bare `ValueError`.

**Inheritance must match across implementations.** `A2uiIntegrityError` and `A2uiRecursionError` both derive from `A2uiValidationError`, because both report a payload the SDK refused to accept, and a caller that catches `A2uiValidationError` expects to have caught all of them. Parenting them directly on `A2uiError` in one language and on `A2uiValidationError` in another makes the same conformance case pass in one SDK and fail in the other.

**`expect_error.category` in `conformance/conformance_schema.json` names these classes** without the `A2ui` prefix. Add a category alongside the first suite that asserts it.

---

### H. Model Thinking (`a2ui.core.common.thinking`)

An app can show the model's thinking to the user while the answer is on its way. Much of that thinking is about the format: the code the model plans to write, its data model and the checks it runs on what it wrote. `remove_a2ui_thinking` (`removeA2uiThinking` in TypeScript and Dart, `removeA2UIThinking` in Swift) removes those sentences from one thought before the app shows it, so the user reads about their request ([#3576](https://github.com/a2ui-project/a2ui/issues/3576)). It belongs to the core SDK because the app that shows the thinking may be a renderer, which depends on the core SDK alone.

```python
def remove_a2ui_thinking(thinking: str) -> str:
    """Removes the sentences of the model's thinking that are about A2UI."""
    pass
```

Every SDK removes the same text:

1. The thought is read line by line, split at `\n`. A line's trailing `\r` is set aside, and put back on a line that keeps some of its sentences.
2. A fenced code block is removed whole: from a line that starts with ` ``` ` (after leading whitespace) to the next line that holds ` ``` `. A line holding two fences is removed alone. So is a block from a line that holds only `<a2ui>` or `<a2ui-json>` to the next line that holds `</a2ui`, in any letter case. A tag inside a sentence does not start a block.
3. A line may start with a list marker, matched by `^\s*(?:[-*+]|\d+[.)])\s+`. The marker is not part of the line's first sentence.
4. The rest of the line is split into sentences at the whitespace after `.`, `!` or `?`, or after one of those followed by one or two of `*`, `_`, `"`, `'`, `)` and `]`: `(?<=[.!?])\s+|(?<=[.!?][*_"')\]])\s+|(?<=[.!?][*_"')\]]{2})\s+`. Empty pieces, such as the one after trailing whitespace, are not sentences.
5. A sentence is about A2UI when it matches this pattern, ignoring letter case. The pattern is one line, wrapped here at the `|` between terms:

   ```text
   `|\$/|\ba2ui|\bjson|\bschemas?\b|\bcatalogs?\b|\bdsl\b|\bsyntax\b
   |\bdata ?models?\b|\bdata ?bindings?\b|\bsurface ?ids?\b
   |\bcomponent ?ids?\b|\bcomponent trees?\b|\broot components?\b
   |\bvariable names?\b|\bcreatesurface\b|\bupdatecomponents\b
   |\bupdatedatamodel\b|\bdeletesurface\b
   ```

   That is inline code (a backtick), a data path (`$/`), and protocol terms as whole words, in singular or plural, with or without the space in two-word terms. A bare "surface" or "component" is kept, since the user's request may be about a kitchen surface or a dishwasher component.

6. A line with no sentence about A2UI is kept unchanged. A line that keeps some of its sentences becomes its marker followed by the kept sentences, joined by one space. A line that keeps none is removed.
7. A blank line after a removed line or block, or after other blank lines that follow one, is removed too, so no gap is left where the text was.

The terms also match a sentence about the user's own code or JSON, so an agent whose users ask about code shows the thinking unfiltered. The function filters text rather than steering the model, so it costs no prompt tokens and no latency, and it does not depend on the inference format.

---

## 4. Conformance Test Plan

See [Conformance README](../../conformance/README.md) for setup and schema definitions.

`conformance/core/` covers this module. `message_processor_scaling.yaml` times `processMessages` rather than checking what it returns: a surface that arrives in many small messages must take time in proportion to its size.

- `conformance/core/agent_function_routing.yaml` covers renderer fallback routing: when a call routes, the resolved `catalogId`, schema-only functions, nested and failed arguments, arguments with no JSON form, sharing and caching, check rules (including pending ones), actions, event actions (order, the first failure, `userMessage`, and malformed context values), `agentOnly` functions, cancellation on `deleteSurface` and on a live surface, when a failed or cancelled call is sent again, template parts that never route, sibling arguments sent together, and refused calls in actions.
