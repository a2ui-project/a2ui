# A2UI Macro Improvements

Copied from go/a2ui-macro-improvements.

# **Glossary**

**Table 1: Key terms introduced in this proposal**

| Term                            | Meaning                                                                                                                                                                                        |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Macro (synthetic component)     | Agent-only component called by the model and expanded into client components on the server.                                                                                                    |
| Synthetic catalog               | Server-only v1.0 catalog (`https://a2ui.org/catalogs/macros`) generated from macros for prompting and parsing.                                                                                 |
| Typesafe builder API            | Typed component and function classes generated from catalog schemas via `dart/a2ui_cli`.                                                                                                       |
| Renderer vs. inference catalogs | Renderer catalogs are what the client renders. Inference catalogs are what the model sees.                                                                                                     |
| Transformer pipeline            | Ordered stateless stages on `A2uiRequestProcessor` rewriting catalogs forward and messages in reverse.                                                                                         |
| Lowering (expansion)            | Rewriting inference messages containing synthetic macro calls into validated client catalog components.                                                                                        |
| `DefaultCatalogSimplifier`      | Optional renderer-side stage (taking optional `default_catalog`) that writes or hoists a default v1.0 `catalogId` onto `createSurface` and strips redundant per-component `@catalogId` fields. |

# **What a macro is**

A macro is a higher-level component that only the agent knows about. You write it once as a server-side function (implemented first in Python) that returns a tree of ordinary catalog components. The model sees the macro in its catalog and prompt and calls it in one line. Before any message leaves the agent, the agent runs the function and replaces the call with the components it returned.

The model gets a richer vocabulary, while the client keeps rendering the catalogs it already supports. A new macro ships with a server deployment alone.

The language-agnostic design for these improvements is specified in the [Macros Blueprint (\#4658)](https://github.com/a2ui-project/a2ui/pull/4658) and [Typesafe Builder API Blueprint (\#4660)](https://github.com/a2ui-project/a2ui/pull/4660); the sections below walk through the motivation, mental model, and Python reference implementation.

## **A small example**

The model is told it can use `StatusBadge(status, title)`. In A2UI's default Express format, it writes:

`<a2ui>`  
`root = StatusBadge("active", "Server 1")`  
`</a2ui>`

The agent parses this into one component from the macro catalog:

`{"id": "root", "component": "StatusBadge",`  
 `"@catalogId": "https://a2ui.org/catalogs/macros",`  
 `"status": "active", "title": "Server 1"}`

The agent runs `StatusBadge` and sends only basic catalog components to the client. Each also carries an `@catalogId` naming the basic catalog, left out here:

`[`  
 `{"component": "Text", "id": "root__text_1",`  
 `"text": "ACTIVE", "variant": "caption"},`

`{"component": "Text", "id": "root__text_2",`  
 `"text": "Server 1", "variant": "body"},`

`{"component": "Row", "id": "root__row_1",`  
 `"children": ["root__text_1", "root__text_2"]},`

`{"component": "Card", "id": "root", "child": "root__row_1"}`  
`]`

The function uppercased the status and chose the layout. The client never learns that `StatusBadge` existed. Macros cut output tokens, keep layouts consistent across turns, and let a macro fetch server-side data from an identifier the model passes.

# **Why these improvements, and why now**

Macros already exist on `main`, so why invest in these improvements now? Four concrete limitations block using them in a real multi-user agent today:

1. A common macro use case is letting the model emit five `ProductCard(product_id=...)` calls while each macro populates live pricing, inventory, or image URLs from an async backend API in parallel. On `main`, macros are synchronous and run one by one, so I/O either blocks the event loop or forces callers to pre-fetch data outside the macro layer.
2. On `main`, generated v1.0 builders do not stamp `@catalogId` onto components, so `MacroExpander` (the runtime that expands macros) had to keep a mutable per-surface catalog cache, a `register_catalog()` registry, and a `transaction()` rollback method. Sharing one expander across concurrent user sessions mixed their surface state. Self-stamping builders let us delete that state so one expander serves every session.
3. On `main`, agents wire `MacroExpander` around `A2uiRequestProcessor` (the object that builds prompts and parses responses) by hand, nothing validates expanded output against the client's catalogs, and responses with macros cannot stream. Moving transformers into `A2uiRequestProcessor` makes prompting, parsing, expansion, streaming, and validation one path.
4. On `main`, a failing macro passes through unexpanded to the client, and generated builders had ID collisions, unrequested defaults on the wire, and untyped function calls. The first PRs fix those foundations before building the pipeline on top.

# **How it fits together**

With these improvements, macros run inside `A2uiRequestProcessor`, the object an agent already uses to build prompts and parse responses. You give it the catalogs the client supports plus a list of transformers. A transformer is a stage that rewrites catalogs, messages, or both, and the macro expander is one. The processor keeps two views of the catalogs: what the model sees and what the client gets.

**Figure 1: Request flow. Blue boxes are what the request processor computes.**

```mermaid
flowchart TD
    accTitle: Request flow
    accDescr: Catalogs go out to the model, and macro calls come back to be expanded and validated before reaching the client.

    subgraph before["Before the model call (request processor)"]
        clientCatalogs["Client catalogs<br/>what the client renders"]
        modelCatalogs["Model catalogs<br/>client catalogs + macros"]
        prompt["Prompt<br/>lists the macros"]
    end
    model["Model<br/>writes macro calls"]
    subgraph after["After the model call (request processor)"]
        parse["Parse and check<br/>against model catalogs"]
        expand["Expand macros<br/>runs macro functions"]
        validate["Validate and commit<br/>against client catalogs"]
    end
    client["Client<br/>client catalogs only"]

    clientCatalogs --> modelCatalogs --> prompt --> model
    model -->|response text| parse
    parse --> expand --> validate --> client

    classDef computed fill:#e8f0fe,stroke:#1967d2,color:#202124
    class modelCatalogs,prompt,parse,expand,validate computed
```

1. Before the model call, transformers rewrite the catalog list. The macro expander adds a catalog of macro schemas, and optional pruning removes base components. The prompt is built from the result.
2. The response is parsed and checked against the model's catalogs.
3. Message transformers run in reverse order. The expander runs each macro and swaps the call for its components.
4. The expanded messages are checked against the client's catalogs, including tree shape, and applied to the renderer state in one transaction.

Streaming follows the same path chunk by chunk, waiting until a macro's arguments are complete before expanding it. See the API and walkthrough tab of go/a2ui-macro-improvements for the full interfaces and a step-by-step trace of `StatusBadge`.

## **End-to-end developer journey**

Integrating macros into an existing Python agent takes five steps:

1. Generate builder classes for any custom client catalogs by running `dart/a2ui_cli` on their JSON Schemas (pre-generated Basic Catalog builders already ship in `a2ui.builder.v1_0`).
2. Define your macros as sync or `async def` Python functions decorated with `@macro` that take typed parameters, fetch any needed server-side data, and return a builder component tree.
3. Wire `MacroExpander([...])` into `A2uiRequestProcessor(catalogs=..., transformers=[...])` (or `A2uiGenerator` when negotiating client capabilities), placing `ComponentPruningTransformer` or `FunctionPruningTransformer` ahead of it if you want to restrict or hide base catalog entries.
4. Build the system prompt from `processor.prompt_snippet`, which exposes your synthetic macro catalog signatures and compacts away unused grammar rules.
5. Run `await processor.process_response(llm_output)` or `processor.create_stream()`, then forward the validated `A2uiPart` wire messages directly to the client.

## **Public API walkthrough**

This snippet defines the macro from the example and wires it into a processor. Every name is a public export in the updated Python agent SDK:

`from a2ui.builder.v1_0 import Card, Row, Text`  
`from a2ui.core.basic_catalog import BasicCatalog`  
`from a2ui.parser import A2uiPart, to_message_dicts`  
`from a2ui.processor import A2uiRequestProcessor`  
`from a2ui.transformers.macros import MacroExpander, macro`

`@macro`  
`def StatusBadge(status: str, title: str) -> Card:`  
 `"""Status badge with an uppercase status and a title."""`  
 `return Card(child=Row(children=[`  
 `Text(text=status.upper(), variant="caption"),`  
 `Text(text=title, variant="body"),`  
 `]))`

`expander = MacroExpander([StatusBadge])  # stateless, share freely`

`processor = A2uiRequestProcessor(`  
 `catalogs=[BasicCatalog("1.0")],`  
 `transformers=[expander],`  
`)`

`system_prompt = processor.prompt_snippet  # lists StatusBadge`  
`parts = await processor.process_response(llm_output)`  
`wire = [m for p in parts if isinstance(p, A2uiPart)`  
 `for m in to_message_dicts(p.a2ui)]`

`@macro` builds the macro's schema from its type hints and docstring. A macro can also be `async def`, and sibling macros in one message then run in parallel.

Because expansion can await I/O, a processor with a transformer pipeline runs via `process_response` or streams via `create_stream`. The older synchronous `parse_response` and `open_stream` methods are deprecated on processors and raise `RuntimeError` when a pipeline is configured. Callers that only want synchronous catalog pruning pass transformers to `CatalogConfig` (the per-catalog config wrapper) instead. Combining non-empty `CatalogConfig.transformers` with generator-level `transformers` or `transformer_factory` raises `ValueError`, and `CatalogConfig` is slated for a 2-phase removal (non-breaking deprecation first, deletion in a follow-up release; see Key decisions below).

Agents that negotiate catalogs per client pass the same transformers to `A2uiGenerator`, which forwards them to every `A2uiRequestProcessor` it creates.

# **Key decisions**

**Table 2: Design trade-offs**

| Decision                                       | What we gain                                      | What gets worse                                                | Alternative considered                               |
| :--------------------------------------------- | :------------------------------------------------ | :------------------------------------------------------------- | :--------------------------------------------------- |
| Async-only expander                            | I/O in macros, parallel siblings                  | Breaking change, sync parse raises                             | Matching sync and async APIs                         |
| Builders write catalog IDs, stateless expander | One shared expander, no session state             | Catalog URI on every component                                 | Per-session expander                                 |
| Separate macro catalog in v1.0                 | No clashes with client catalog names              | Separate v0.9 and v1.0 paths                                   | Merge macros into base catalog                       |
| Mirror-order pipeline                          | One ordering rule for all stages                  | List order matters                                             | Separate catalog and message lists                   |
| Async for all processor pipelines              | One stream adapter, clean async API               | Sync pruning needs `CatalogConfig` until removed               | Sync catalog-only pipelines on processor             |
| Remove `CatalogConfig` (2-phase follow-up)     | Single transform path, no `CatalogConfig` wrapper | Follow-up migration for `A2uiGenerator` and `resolve_catalogs` | Keep `CatalogConfig.transformers` alongside pipeline |

Keeping matching sync and async expansion APIs would avoid the breaking change, but it doubles the API and test surface and fails when a sync wrapper tries to start an event loop inside a running async server. A per-session expander was the previous design, which forced multi-tenant servers to clone expanders or pass surface maps on every call.

Stamping a catalog URI on every v1.0 component does increase wire size. An optional stage, `DefaultCatalogSimplifier(default_catalog=None)`, compacts repeated URIs without bringing state back: when `default_catalog` is configured, it writes `catalogId` onto defaultless `createSurface` messages (including component-less streaming chunks) and strips matching `@catalogId` fields from standalone `updateComponents` batches; when unset on defaultless multi-catalog surfaces, it hoists the most-used catalog ID onto `createSurface.catalogId`.

**Planned follow-up: removing `CatalogConfig`**

Today `A2uiGenerator` accepts transformers in two places with different semantics: `CatalogConfig.transformers` rewrites the negotiated renderer catalog inside `resolve_catalogs`, whereas processor and generator `transformers` rewrite only the inference view. Mixing both is confusing and can cause renderer validation to reject expanded macro output when a base primitive is pruned on `CatalogConfig`. Because `ComponentPruningTransformer` and `FunctionPruningTransformer` now accept `catalog_id`, catalog-specific transforms belong in the pipeline, leaving `CatalogConfig` as a redundant single-field wrapper around `CatalogApi`.

- **In this stack:** Combining non-empty `CatalogConfig.transformers` with generator-level `transformers` or `transformer_factory` raises `ValueError` immediately.
- **Phase 1 (non-breaking deprecation):** Widen `A2uiGenerator(catalogs=...)` and `resolve_catalogs(catalogs=...)` to accept `Sequence[CatalogApi | CatalogConfig]`, keep `generator.catalogs` compatible for existing readers, emit `DeprecationWarning` on `CatalogConfig` and `CatalogConfig.from_path` (pointing to `FileSystemCatalogProvider(...).load()` and pipeline `transformers`), and migrate repository and internal callers.
- **Phase 2 (breaking deletion):** Delete `CatalogConfig`, narrow `A2uiGenerator` and `resolve_catalogs` to `CatalogApi`, and update `blueprints/modules/a2ui_agent.blueprint.md` (with Dart and TypeScript follow-ups).

# Blueprints and **PR reading guide**

The cross-language architecture is specified in two independent blueprint PRs targeting `main`, stress-tested across Python, TypeScript, Dart, and Swift:

- [Macros Blueprint (\#4658)](https://github.com/a2ui-project/a2ui/pull/4658): introduces `blueprints/features/macros.blueprint.md` covering synthetic catalogs, catalog-scoped pruning, async parallel expansion, and streaming safety.
- [Typesafe Builder API Blueprint (\#4660)](https://github.com/a2ui-project/a2ui/pull/4660): updates `blueprints/features/typesafe_builder_api.blueprint.md` for v1.0 self-stamping builders, return-typed function calls, deterministic IDs, and schema parity.

The Python reference implementation spans 10 core PRs: two standalone bug-fix PRs targeting `main` ([\#4564](https://github.com/a2ui-project/a2ui/pull/4564) and [\#4529](https://github.com/a2ui-project/a2ui/pull/4529)) and an 8-PR core sequence in [stack \#4636](https://github.com/a2ui-project/a2ui/stack/4636) built on top of \#4564. PR descriptions list the implementation details; the table below shows where to spend review time.

**Figure 2: The four layers. PRs 7 and 8 hold most of the new architecture.**

```mermaid
flowchart LR
    accTitle: The four layers of the stack
    accDescr: The layers run from builder foundations to wire and prompt size.

    foundations["PRs 1-4<br/>Builder foundations"]
    correctness["PRs 5-6<br/>Macro correctness"]
    pipeline["PRs 7-8<br/>Async and pipeline"]
    wire["PRs 9-10<br/>Wire and prompt size"]

    foundations --> correctness --> pipeline --> wire

    classDef highlighted fill:#e8f0fe,stroke:#1967d2,color:#202124
    class pipeline highlighted
```

**Table 3: What to look at in each PR**

| PR                                                                       | Layer       | What to look at                                                   |
| :----------------------------------------------------------------------- | :---------- | :---------------------------------------------------------------- |
| [1: \#4564](https://github.com/a2ui-project/a2ui/pull/4564) (standalone) | Foundations | ID allocation with reserved and preserved IDs, codegen goldens    |
| [2: \#4565](https://github.com/a2ui-project/a2ui/pull/4565)              | Foundations | Return-typed function calls, untyped calls still assignable       |
| [3: \#4566](https://github.com/a2ui-project/a2ui/pull/4566)              | Foundations | Optional fields default to None, smaller goldens                  |
| [4: \#4567](https://github.com/a2ui-project/a2ui/pull/4567)              | Foundations | Deleted expander state, v1.0 macro matching rules                 |
| [5: \#4528](https://github.com/a2ui-project/a2ui/pull/4528)              | Correctness | on_error now raises, enum and None handling                       |
| [6: \#4529](https://github.com/a2ui-project/a2ui/pull/4529) (standalone) | Correctness | Macro parameters named checks or accessibility                    |
| [7: \#4562](https://github.com/a2ui-project/a2ui/pull/4562)              | Async       | Three-phase parallel expansion, cancellation, semaphore placement |
| [8: \#4533](https://github.com/a2ui-project/a2ui/pull/4533)              | Pipeline    | Expand-then-commit parse, streaming safety rules                  |
| [9: \#4551](https://github.com/a2ui-project/a2ui/pull/4551)              | Wire size   | Removing repeated catalog IDs, streaming limits                   |
| [10: \#4534](https://github.com/a2ui-project/a2ui/pull/4534)             | Prompt size | Express feature detection, example filtering                      |

PR 7 replaces [\#4456](https://github.com/a2ui-project/a2ui/pull/4456). PRs 1 to 3 are mostly generated code and goldens, so review the emitter and skim the output.

# **Open questions**

1. Every v1.0 component now names its catalog unless `DefaultCatalogSimplifier` runs. Should it run by default for single-catalog pipelines, or be dropped until wire size is measured? _(Resolved Dec 15: keep `DefaultCatalogSimplifier` as an explicit public pipeline stage taking optional `default_catalog: str | None = None`. When set, it automatically writes `catalogId: default_catalog` onto defaultless `createSurface` messages—including component-less streaming chunks—and compacts standalone `updateComponents`\-only batches against `default_catalog`; when unset on defaultless multi-catalog surfaces, it hoists the most-used catalog ID onto `createSurface.catalogId`.)_
2. `parse_response` and `open_stream` are deprecated in favor of `process_response` and `create_stream`, and raise `RuntimeError` when a processor pipeline is configured. Do any callers need a sync path for sync-only macros, and should `DeprecationWarning` land in a follow-up PR with sample migration? _(Resolved Dec 14: agreed to keep configured pipelines async-only and deprecate `parse_response` / `open_stream` with runtime `DeprecationWarning` instead of maintaining dual sync/async pipeline APIs.)_
3. The transformer base classes and pipeline live in `a2ui.catalog_transformers`, while `MacroExpander` lives in `a2ui.transformers`. Should we consolidate before release? _(Resolved Dec 14: agreed to consolidate the transformer base classes, pipeline, and built-in transformers into `a2ui.transformers` before release in a follow-up PR.)_
4. Several helper APIs (`transform_to_inference`, `MacroExpander.transform`, `TransformerPipeline` as a public type, `expand_macro`, `transformer_factory`) have few or no internal callers. Which ones should we cut or make private before landing?
5. The expander's `max_concurrency` limit cannot be set through `A2uiRequestProcessor`. Should it move onto `MacroExpander.__init__` or stay per-call? _(Update: agreed to move onto `MacroExpander.__init__` with default `16`, `None` for unbounded, while keeping the per-call override.)_

The API and walkthrough tab of go/a2ui-macro-improvements shows the core interfaces in code, traces `StatusBadge` end to end, and summarizes breaking changes.
