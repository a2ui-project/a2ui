---
codebase_path: python/a2ui_core
associated_module: a2ui_core
module_blueprint_commit: 4d31a5b452d1f1d32fc31306d9135e9acd96847f
implemented_features:
  agent_functions: 87b945802660c507bc84f7f47a25199b4939efbe
  node_resolution: 24d1bf9c830071f74c9c908433e73cc6cbe0aa33
local_development:
  test_command: 'uv run pytest'
  lint_command: 'uv run pyink --check .'
  format_command: 'uv run pyink .'
---

# **Python Core Codebase Blueprint**

## **Architecture & Ecosystem Map**

The official Python implementation of the A2UI Core State Layer (`a2ui_core`).

- **Validation**: Leverages `pydantic` (v2) for strongly-typed input validation, `jsonschema` for validating message boundaries, and `SurfaceComponentsModel.validate_topology` / `validate_references` for structural graph validation.
- **Reactivity**: Uses a lightweight custom synchronous `Signal`, `EventSource`, and `Subscription` tracker inside `a2ui.core.common` alongside `DataContext`, `GenericBinder`, `ComponentContext`, `ResolvedBinding`, `NodeResolver`, and `ComponentNode` in `a2ui.core.resolution`.

## **Local Technical Decisions & Overrides**

- **Explicit Synchronous Parsing**: Optimized for headless execution contexts. Message boundaries are strictly synchronized, raising custom `A2uiValidationError` on failures.
- **Auto-vivification Rules**: The JSON pointer implementation dynamically converts missing paths into dicts or list elements on setting nested undefined values.
- **Derived catalogs**: `Catalog.derive` and `Catalog.copy_with` share one builder. `copy_with` keeps the source's id and descriptive fields and is typed as a schema-only `CatalogApi`; `derive` takes a new id, drops `$id`, title, description and instructions, and keeps the source's entry types.
- **Nested resolution**: `GenericBinder` walks list and object properties at runtime, binding actions and bindings inside them as at the top level. Bound props are plain dictionaries, so there is no typed property set to update.
- **Event-driven node resolution and metadata**: `NodeResolver` exposes `root` (`ComponentNode | None`) and `on_root_replaced` (`EventSource`). `ComponentNode` exposes snapshot `props` and defensive-copy `metadata` properties paired with `on_updated`, `on_metadata_changed`, and `on_destroyed` (`EventSource`s), keeping `is_valid`, `validation_errors`, and `validation_results` as attributes on `ComponentNode` rather than inside `node.props` while emitting `on_updated` whenever either `props` or those validation attributes change. `SurfaceModel` emits metadata updates via `on_metadata_changed` without a separate `metadata_signal`.
- **Agent functions on the catalog**: `Catalog.agent_functions` and `Catalog.renderer_functions` are computed from `functions` (whether an entry is an `AgentFunction`) rather than stored, so `copy_with`, `derive` and the agent SDK's function pruning keep them consistent without extra code. `renderer_functions` returns a new `dict[str, TFunction]` on each read, so changing it leaves the catalog as it is. An `AgentFunction` handler may take `(args)` or `(args, context)`; its signature is inspected once, at construction, with `inspect.signature`. `handler` is a read-only property and `with_handler` returns a copy, and `AgentFunctionContext` is a frozen keyword-only dataclass.
- **Agent function fallback routing and caching**: `MessageProcessorOptions` configures `default_timeout_ms` (`30000.0`) and `max_agent_call_cache_entries` (`256`). `SurfaceModel` deduplicates in-flight `call_agent_function` futures and bounds settled reactive call answers in a FIFO `OrderedDict`.
- **Dynamic catalog registration (`MessageProcessor.add_catalog`)**: `MessageProcessor` copies the `catalogs` sequence it is given into a `list` of its own and passes a read-only `Sequence` view over that list (`_ReadOnlyCatalogSequence`) to `self.rpc` (`RpcHandler`), so `add_catalog` appends in place: the caller's sequence is unchanged, `RpcHandler` sees new catalogs without rebuilding, and callers cannot mutate the list through `rpc.catalogs`. Each `SurfaceModel` receives a `dict` of the compatible catalogs built when it is created, which is how existing surfaces keep the catalogs they were created with.
- **Unconditional adapter depth and path validation**: `BaseVersionAdapter.extract_operations` unconditionally bounds container nesting by `MAX_GLOBAL_DEPTH` (`50`), checks `{"messages": [...]}` sibling keys from the wrapper's depth, and runs `validate_recursion_and_paths` on each unwrapped message starting at depth `0` regardless of `ValidationConfig`. `VersionAdapterFactory.resolve_from_payload` reads `version` only from a single message object, the first item of a top-level list (`[msg, ...]`), or the first item of a single `{"messages": [msg, ...]}` wrapper. `MessageProcessor` therefore rejects payloads such as `[[msg]]`, `{"messages": [[msg]]}`, or `[{"messages": [msg]}]`, whose first item is a container with no `version` of its own, before `BaseVersionAdapter._unwrap_message_items` runs. Containers nested after a first message still reach the adapter and are unwrapped. This early rejection is the Python entry under **Current SDK Deviations** in the module blueprint's "Per-Message Depth, Wrapper Bounds & `ValidationConfig` Gating" section.
- **Per-call `validation_config`**: `ExecutionContext.validation_config` replaces the processor's config for one `process_operation` call (`process_operation_async` dispatches `InternalCallRendererFunctionOp` directly without calling `process_operation`). The resolved `ValidationConfig` is passed explicitly as a parameter through operation processing rather than stored on the processor instance, so it never spans an `await` in `process_messages_async`, and concurrent sync or async calls on one processor keep their own configs. `MessageProcessor.catalogs` is a read-only property that returns a copy of the processor's catalog list, and `RpcHandler` receives a read-only `Sequence` view over it.

## **Validation & Execution Recipes**

- **Test execution**: Run `uv run pytest` to execute unit tests.
- **Code verification**: Run linting audits using `uv run pyink --check .`.
- **Formatting**: Auto-format styling with `uv run pyink .`.
