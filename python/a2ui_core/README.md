# A2UI Core Library (`a2ui_core`)

`a2ui_core` is a framework-agnostic Python library containing the core data
models, reactive state management, and JSON schema validation logic for the A2UI
protocol (v0.8, v0.9, v0.9.1, and v1.0).

It provides the logic-neutral, visual-agnostic layer used by python-based server agents, rendering backends, and conformance testing frameworks.

## Features

- **Protocol Handling**: Symmetrical processing and validation of A2UI
  specification envelope messages (`CreateSurface`, `UpdateComponents`,
  `UpdateDataModel`, and `DeleteSurface` for v0.9, v0.9.1, and v1.0, plus the
  legacy v0.8 messages below). For v1.0, `a2ui.core.schema.v1_0` also defines
  bidirectional function-call (RPC) envelopes (included in the
  `AgentToRendererMessage` and `RendererToAgentMessage` unions):
  1. Agent-to-renderer (processed by `MessageProcessor` and delegated to
     `RpcHandler`): `CallRendererFunctionMessage` (payload
     `CallRendererFunction`) asks the renderer to execute a function locally,
     and `AgentFunctionResponseMessage` (payload `AgentFunctionResponse`, an
     alias of `FunctionResponse`) returns the agent's value or error for a prior
     `callAgentFunction` call.
  2. Renderer-to-agent (produced by `RpcHandler`): `CallAgentFunctionMessage`
     (payload `CallAgentFunction`) asks the agent to execute a function
     remotely, and `RendererFunctionResponseMessage` (payload
     `FunctionResponse`) returns the renderer's value or error for a prior
     `callRendererFunction` call.
- **State Management**: Reactive state tracking driven by a high-performance custom `Signal` implementation and decoupled hierarchical models (`SurfaceGroupModel`, `SurfaceModel`, and `SurfaceComponentsModel`).
- **DataContext**: Advanced data binding and function execution environment with support for dynamic path resolution and automatic dependency updates.
- **Catalog System**: Extensible catalog registry supporting compiled object models (`ModelCatalog`) and raw text-based schemas (`JsonCatalog`) for LLM prompt integration.
- **Validation & Integrity**: Strict validation engine combining **Pydantic** (compiled envelopes) and **JSON Schema Draft 2020-12** (dynamic catalogs) with advanced topological and integrity checks (cyclic layout detection, reachability analysis, orphan tracking, and recursive reference verification).

> [!IMPORTANT]
> **Specification Support**: `a2ui_core` supports A2UI v0.9, v0.9.1, and v1.0,
> plus compatibility support for deprecated legacy v0.8. For new projects,
> target v1.0.
>
> `V0Point9Adapter` handles both v0.9 and v0.9.1 and treats their catalogs as
> mutually compatible. v0.9, v0.9.1, and v1.0 messages require a `version`
> field.
>
> `V0Point8Adapter`, `a2ui.core.schema.v0_8`, and `a2ui.core.basic_catalog.v0_8`
> (its `BasicCatalog` is also returned by
> `a2ui.core.basic_catalog.BasicCatalog("v0.8")` and defines components and
> styles with no catalog functions) provide legacy v0.8 support.
> `VersionAdapterFactory` selects `V0Point8Adapter` when `version` resolves to
> `0.8` or when `version` is omitted on `beginRendering`, `surfaceUpdate`,
> `dataModelUpdate`, or `deleteSurface`. The adapter validates those four
> server-to-client messages against
> `a2ui.core.schema.v0_8.A2uiMessageListWrapper` and translates them into
> internal operations:
>
> 1. `beginRendering` creates the surface (mapping `styles` to `theme` and
>    `root` to `root_id`), so it must arrive before updates for that surface.
> 2. `surfaceUpdate` flattens each single-key wrapped `component` object into
>    `{"id": ..., "component": "<Type>", ...}`.
> 3. `dataModelUpdate` expands typed `contents` entries (`valueString`,
>    `valueNumber`, `valueBoolean`, or `valueMap`) relative to `path` into
>    separate data model updates.
> 4. `deleteSurface` deletes the surface.
>
> v0.8 payloads require a v0.8 catalog, reject v0.9 and v1.0 action keys
> (`createSurface`, `updateComponents`, `updateDataModel`), and do not include
> v1.0 bidirectional function-call messages. `a2ui.core.schema.v0_8` also
> defines Pydantic models for client-to-server `userAction` and `error`
> messages, client data models, capabilities, and catalog definitions. Because
> v0.8 has no `common_types` schema, `get_common_types_schema_map` and
> `get_common_types_schema_json` raise `A2uiCatalogError` for v0.8, while
> internal catalog, dynamic-type, and validation helpers fall back to v0.9.

## Architecture

The `a2ui_core` architecture aligns symmetrically with the client-side `@a2ui/web_core` engine, allowing exact parity when evaluating state representations and resolving dynamic layout values.

```mermaid
graph TD
    MP[MessageProcessor] -->|Executes Messages| SGM[SurfaceGroupModel]
    SGM -->|Manages active surfaces| SM[SurfaceModel]
    SM -->|Dynamic Components| SCM[SurfaceComponentsModel]
    SM -->|State Context| DM[DataModel]
    SCM --> GB[GenericBinder]
    DM --> GB
```

### Core Packages

#### 1. State Layer (`src/a2ui/core/state`)

- **`Signal`**: Thread-safe (where applicable) core reactive primitive. Allows components and rendering pipelines to subscribe to precise state increments.
- **`DataModel`**: Active state key-value dictionary path observer supporting reactive wildcard queries and path resolution.
- **`SurfaceComponentsModel`**: Manages the adjacency map of component configurations and topological validation for a surface.
- **`SurfaceModel`**: Orchestrates components and data model pipelines for a single viewport surface.
- **`SurfaceGroupModel`**: Manages a collection of active client rendering surfaces.

#### 2. Resolution Engine (`src/a2ui/core/resolution`)

- **`DataContext`**: Coordinates lexical scopes, resolves data paths (e.g., `/some/data`), and handles dynamic expressions.
- **`GenericBinder`**: Subscribes to relevant data path models and binds component properties dynamically.
- **`ComponentContext`**: Connects standard component models with their target `DataContext` execution environments.

#### 3. Message Processing (`src/a2ui/core/processing`)

- **`MessageProcessor`**: A stateless protocol processor. Translates raw incoming A2UI messages into structural mutations across the `SurfaceGroupModel` layer.

#### 4. Catalogs (`src/a2ui/core/catalog`)

- **`JsonCatalog`**: Loads raw JSON schemas directly, compiling schema-validated references dynamically for prompt injection.
- **`ModelCatalog`**: Compiles catalog rules based on structured Pydantic or standard object class configurations.
- **`Catalog.derive`**: Builds a catalog under a new ID from named entries of an existing catalog and new entries. It does not keep the source's `$id`, title, description or instructions, since the basic catalog's instructions, for example, name its ID in their examples.

#### 5. Basic Catalog (`src/a2ui/core/basic_catalog`)

- **Basic Component Models**: Symmetrical declarations of core out-of-the-box components (`TextComponent`, `ButtonComponent`, `CardComponent`, etc.) conforming directly to standard schema configurations.
- **`BasicCatalog`**: Factory provider initializing standard schemas and layout parameters.

#### 6. Symmetrical Schemas (`src/a2ui/core/schema`)

- **Pydantic Message Wrappers**: Compiled Pydantic models representing `A2uiMessage`, envelopes, and capabilities configuration structures.
- **`constants`**: Spec constants defining default reachability links and single/list component reference parameters.

## Development & Testing

We use [uv](https://github.com/astral-sh/uv) for extremely fast and reliable environment management and task execution.

### Setup Environment

To synchronize the virtual environment and dependencies, run the following from the `python/` directory:

```bash
uv sync
```

### Running Tests

Run all unit, conformance, and structural integrity test suites:

```bash
# From the package directory (python/a2ui_core)
uv run pytest
```

### Code Formatting

Format and lint source files before committing changes:

```bash
uv run pyink .
```
