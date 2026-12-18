---
feature_name: macros
module_blueprints:
  - a2ui_agent
dependencies: []
date_added: 2026-12-08
---

# **Macros Feature Blueprint**

**Problem:** When models assemble recurring UI patterns (such as product cards or data-hydrated headers) from low-level catalog primitives, responses grow verbose and error-prone.

Macros let an agent declare high-level composite components that the model sees and invokes like ordinary catalog components. Before messages leave the agent, a stateless transformer pipeline expands each macro invocation asynchronously into standard renderer catalog components. The renderer only knows the underlying renderer catalogs and never sees macros on the wire.

This blueprint adds three core capabilities to `a2ui_agent`:

1. A stateless two-view transformer pipeline (`TransformerPipeline`) separating negotiated renderer catalogs from model-facing inference catalogs, with catalog-scoped pruning and end-of-pipeline empty-catalog dropping.
2. A reflection-free macro definition contract (`MacroDefinition`) and stateless async macro expander (`MacroExpander`) paired with prompt compaction for zero-component catalogs.
3. Async whole-response and macro-safe streaming integration on `A2uiRequestProcessor` and `A2uiGenerator`.

Code identifiers below use generic names shared across SDKs. Each SDK spells them in its own naming convention and uses its idiomatic schema authoring, async, and cancellation primitives. All normative rules target v1.0; [§6](#6-optional-extensions) covers optional wire compaction (`DefaultCatalogSimplifier`) and optional pre-1.0 (`v0.9` and `v0.9.1`) support. Agent framework integrations (such as ADK or A2A) are outside this blueprint.

---

## **Requirements**

### **1. Two-view pipeline and statelessness**

1. Renderer catalogs (negotiated with the renderer) and inference catalogs (shown in prompts, examples, and inference parsing) are separate views.
2. Catalog transformation is many-to-many (`M -> N`) and runs forward across pipeline stages (`0` to `N-1`). Message lowering (`inference -> renderer`) is one-way, asynchronous, and runs in reverse (`N-1` to `0`).
3. Every transformer, pipeline, and macro expander holds zero per-session or per-request mutable state. One instance is safe to share across concurrent requests, tasks, threads, or actors.

### **2. Macro definition and builder independence**

1. A macro declares a component name, an ordered list of parameter definitions, optional description and metadata, and a synchronous or asynchronous handler that returns a single-rooted component subtree.
2. Schema synthesis does not depend on runtime type reflection. SDKs without runtime reflection (such as TypeScript, Dart, and Swift) accept explicit schema descriptors, code-generated metadata, or compile-time macros; SDKs with runtime introspection (such as Python) may also derive definitions from type annotations and docstrings. Both produce identical JSON Schema and enforce identical argument validation and coercion.
3. This feature does not depend on [`typesafe_builder_api`](typesafe_builder_api.blueprint.md) (`dependencies: []`). SDKs with typed builders accept and flatten `ComponentBuilderNode`; SDKs without typed builders provide a minimal component-subtree representation that upholds the same flattening, ID-allocation, and v1.0 `@catalogId` invariants.

### **3. Catalog hiding and prompt compaction**

1. In v1.0, `MacroExpander` places macros in a dedicated sidecar catalog (`"https://a2ui.org/catalogs/macros"` by default, matching the URI convention of other A2UI catalog IDs) and rejects collisions with any active input catalog. Callers combining multiple expanders in one pipeline pass distinct `catalogId` values.
2. Base catalog hiding runs through separate catalog-scoped pruning transformers (`ComponentPruningTransformer` and `FunctionPruningTransformer`, each accepting an optional `catalogId`) in the inference pipeline (`A2uiRequestProcessor` / `A2uiGenerator` `transformers`), not on `CatalogConfig` or `MacroExpander`. `TransformerPipeline.transformCatalogs` drops any resulting inference catalog left with zero components and zero catalog-declared functions at the end of the pipeline.
3. Prompt generators and skill generators omit empty component or function sections and omit component-oriented catalog `instructions` when an inference catalog has zero components.

### **4. Async expansion, deterministic flattening, and cancellation**

1. Independent sibling macro invocations in a component list run concurrently, while the output list preserves input slot order with collision-free component IDs.
2. Envelope mixins (`@accessibility`, `@checks`, `@metadata`) propagate from macro invocations onto their expanded root component, and nested macros expand recursively up to a depth cap of 16.
3. Expansion failures and cancellation always raise rather than emitting unexpanded macro components onto renderer surfaces.

### **5. Request processor and macro-safe streaming**

1. `A2uiRequestProcessor` validates inference output against `inferenceCatalogs` (deferring topology checks), lowers messages asynchronously outside any `RendererState` transaction, and commits lowered messages atomically to the renderer `RendererState` (with full schema and topology checks).
2. Streaming (`createStream` returning `AsyncResponseStream`) holds macro invocations until arguments are complete, avoids re-invoking macros for unchanged re-emitted components, commits and resyncs per block, and matches synchronous rejected-block behavior.
3. Synchronous `parseResponse` and `openStream` entry points are deprecated in favor of the async `processResponse` and `createStream` APIs; on SDKs that retain them during migration, calling them on a processor with a non-empty transformer pipeline fails loudly.

---

## **Detailed Description of Changes**

### **1. Transformer contracts and `TransformerPipeline`**

```mermaid
flowchart LR
    RC["Renderer Catalogs"] -->|"transformCatalogs (0 .. N-1)"| Pipe["TransformerPipeline<br/>[Stage 0 ... Stage N-1]"]
    Pipe --> IC["Inference Catalogs<br/>(Prompts, Examples, Parser)"]
    IC --> LLM["Model Output"]
    LLM -->|"transformToRenderer (N-1 .. 0, async)"| Pipe
    Pipe --> RM["Renderer Messages<br/>(Validated on RendererState)"]
```

```typescript
/** Single-catalog rule from a2ui_agent (keeps generic <C, F> where the SDK defines it). */
interface CatalogTransformer {
  transform(catalog: CatalogApi): CatalogApi;
}

/** Many-to-many catalog rule (M renderer catalogs -> N inference catalogs). */
interface MultiCatalogTransformer {
  transformCatalogs(catalogs: readonly CatalogApi[]): CatalogApi[];
}

/** Stateless async inference-to-renderer message lowering stage. */
interface MessageTransformer {
  /** Component names that streaming parsers must hold until complete (default: empty). */
  readonly streamingHeldComponents: ReadonlySet<string>;
  /** Asynchronously lowers inference messages into renderer messages (cooperative-token SDKs accept an optional cancellation token). */
  transformToRenderer(
    messages: readonly AgentToRendererMessage[],
  ): Promise<AgentToRendererMessage[]>;
}

/** Union (or marker interface in languages without union types) accepted as a stage in TransformerPipeline. */
type TransformerStage = CatalogTransformer | MultiCatalogTransformer | MessageTransformer;
```

1. Multi-catalog transformers (`MacroExpander`, `TransformerPipeline`) implement `MultiCatalogTransformer` rather than a 1-to-1 `transform(catalog)` method that fails in v1.0 whenever a sidecar catalog is added. Single-catalog `CatalogTransformer` stages adapt inside `TransformerPipeline` by applying `transform` to each catalog in order. If a stage implements both `CatalogTransformer` and `MultiCatalogTransformer`, `TransformerPipeline` calls `transformCatalogs`. Protocol-oriented SDKs (such as Swift) may unify `MultiCatalogTransformer` and `MessageTransformer` into one protocol with identity defaults provided the same pipeline semantics hold.
2. Only `transformToRenderer` is required for message transformation. No reverse renderer-to-inference method is required. SDKs migrating from earlier pre-pipeline implementations (such as Python's `transform_to_transport`) may retain a deprecated alias during migration.
3. `TransformerPipeline` implements both `MultiCatalogTransformer` and `MessageTransformer` over an ordered sequence of `TransformerStage` items (index `0` is outermost on the renderer side; index `N-1` is innermost on the inference side):
   1. `transformCatalogs(catalogs)` passes `catalogs` through every `MultiCatalogTransformer` or `CatalogTransformer` stage in forward order (`0` to `N-1`), then drops any resulting inference catalog that has zero components AND zero catalog-declared functions (built-in `@`-prefixed system functions such as `@index` do not count as catalog-declared functions).
   2. `transformToRenderer(messages)` awaits every `MessageTransformer` stage in reverse order (`N-1` to `0`).
   3. `streamingHeldComponents` is the union of `streamingHeldComponents` across all `MessageTransformer` stages.
   4. `CatalogConfig.transformers` accepts only single-catalog `CatalogTransformer` stages and rejects `MessageTransformer` stages (at compile time in statically typed SDKs or with an argument/type error at runtime) so message lowering is never silently skipped.
   5. Where an SDK still exposes legacy per-catalog `CatalogConfig.transformers`, they run during capability negotiation (`resolveCatalogs`) on renderer catalogs before `A2uiRequestProcessor` derives `inferenceCatalogs` (combining non-empty per-catalog transformers with `A2uiGenerator` `transformers` or a transformer factory is rejected; see §3).

### **2. Macro definition, subtree contract, and schema synthesis**

#### Subtree representation and deterministic flattening

When an SDK implements [`typesafe_builder_api`](typesafe_builder_api.blueprint.md), macro handlers return `ComponentBuilderNode` and reuse its two-pass flattener. When an SDK does not implement `typesafe_builder_api`, it provides a minimal immutable (and `Sendable` in Swift) subtree representation:

```typescript
/** External reference boundary: resolves to id verbatim, never prefixed, never emitted. */
interface ComponentRef {
  readonly id: string;
}

/** Collection template slot: flattens a MacroNode template (or uses a ComponentRef id verbatim) and emits { path, componentId }. */
interface DynamicChildList {
  readonly path: string;
  readonly template: MacroNode | ComponentRef;
}

/** Minimal single-rooted component subtree returned by a macro handler. */
interface MacroNode {
  readonly component: string;
  readonly id?: string;
  /** Target catalog URI emitted as @catalogId in v1.0. */
  readonly catalogId?: string;
  readonly accessibility?: Readonly<Record<string, unknown>>;
  readonly checks?: readonly Record<string, unknown>[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Component properties; values may nest MacroNode, ComponentRef, lists of them, DynamicChildList, or item objects containing them. */
  readonly properties: Readonly<Record<string, unknown>>;
}
```

Flattening a returned root node with `instanceId` and a `reservedIds` set follows four rules:

1. A handler MUST return a single root node (never a primitive, bare `ComponentRef`, empty sequence, or multiple roots); otherwise raise `A2uiValidationError`.
2. Let `scope = instanceId ?? root.id ?? "root"`. Pass 1 traverses the tree (including nested child slots inside item objects such as tab items) to reserve all namespaced explicit descendant IDs (`{scope}__{explicitId}`), all `ComponentRef` targets, and all caller-supplied `reservedIds`.
3. Pass 2 emits components in depth-first post-order (children before parent, root last). The root node's wire `id` is anchored to `instanceId` when provided. Explicit descendant IDs are namespaced as `{scope}__{explicitId}` (raising `A2uiValidationError` on duplicate or external collision). Auto-allocated descendant IDs follow `{scope}__{componentLower}_{counter}` with a 1-based counter per lowercased component name, skipping reserved IDs. A `DynamicChildList` whose `template` is a `ComponentRef` emits its `id` verbatim without prefixing or re-emitting.
4. In v1.0, every emitted non-macro primitive MUST carry its target catalog's `@catalogId` (and nested non-system function calls carry `catalogId`), either automatically through self-stamping v1.0 typed builders or via `MacroNode.catalogId`.

#### `MacroDefinition` and parameter schema synthesis

```typescript
interface MacroParameter {
  readonly name: string;
  /** Canonical parameter descriptor from the table below (or explicit JSON Schema). */
  readonly type: MacroParamType;
  readonly required: boolean;
  readonly defaultValue?: unknown;
  readonly description?: string;
}

/** Passed only on cooperative-cancellation SDKs (e.g. AbortSignal in TypeScript, CancellationSignal in Dart). */
interface MacroInvocationContext {
  readonly signal: NativeCancellationToken;
}

interface MacroDefinition {
  readonly name: string;
  readonly description?: string;
  /** Preserves declaration order for positional formats such as Express. */
  readonly parameters: readonly MacroParameter[];
  /** When true, mixes common_types.json#/$defs/Checkable into the synthesized v1.0 schema so inference validation accepts @checks. */
  readonly checkable?: boolean;
  /** Optional v1.0 schema/prompt metadata (valid UAX #31 identifiers; allowedChildren MUST NOT include "Surface"). */
  readonly allowedParents?: readonly string[];
  readonly allowedChildren?: readonly string[];
  /** Sync or async handler receiving coerced arguments and returning a single root node. */
  readonly handler: (
    args: Readonly<Record<string, unknown>>,
    context?: MacroInvocationContext,
  ) => MacroNode | Promise<MacroNode>;
}
```

On runtimes with ambient structured task cancellation (such as Swift and Python), handlers do not need a `context` parameter. On runtimes with strict concurrency (such as Swift 6), `MacroDefinition`, `MacroNode`, `MacroExpander`, and `TransformerPipeline` are `Sendable`, and handlers are `@Sendable` async functions taking strongly typed argument values when `a2ui_core` does not define standalone wire structs for every common type.

Every SDK supports these canonical parameter kinds for JSON Schema synthesis and pre-invocation argument validation and coercion, using the relative `$ref` prefix `"common_types.json#/$defs/"` (matching v1.0 catalog documents):

| Parameter kind                                                                                | Synthesized JSON Schema                                                                                                                                                         | Validation and coercion                                                                                                                                                                                                            |
| :-------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `integer`, `number`, `boolean`                                                      | `{"type": "<primitive>"}`                                                                                                                                                       | Strict primitive check: reject binding/call objects, non-finite numbers, and booleans for numeric types; `integer` requires a whole number with no fractional part.                                                                |
| `enum`                                                                                        | `{"enum": [...], "type"?: "<shared>"}`                                                                                                                                          | Must match a declared value exactly; coerces to native enum member when typed.                                                                                                                                                     |
| `child` (`ComponentRef`)                                                                      | `{"$ref": "common_types.json#/$defs/Child"}`                                                                                                                                    | Component ID string coerced to `ComponentRef`.                                                                                                                                                                                     |
| `childList` (`ChildList`)                                                                     | `{"$ref": "common_types.json#/$defs/ChildList"}`                                                                                                                                | Static ID array (`ComponentRef[]`) or template map (`{path, componentId}` coerced to `DynamicChildList`).                                                                                                                          |
| `DataBinding`, `FunctionCall`, `Action`, `CheckRule`, `AccessibilityAttributes`, `Extensions` | `{"$ref": "common_types.json#/$defs/<Type>"}`                                                                                                                                   | Validated against the v1.0 common type (`Action` uses canonical `{event}` or `{functionCall}` forms, matching `common_types.json#/$defs/Action`).                                                                                  |
| `DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`, `DynamicValue`       | `{"$ref": "common_types.json#/$defs/<DynamicType>"}`                                                                                                                            | Literal matching the branch type, `DataBinding` (`@path`), or `FunctionCall` (`@call`). On v1.0 `DynamicValue`, plain objects with bare `path` or `call` keys remain literal objects and are never coerced into bindings or calls. |
| `array`, `map`, `object`                                                                      | `{"type": "array", "items": ...}`, `{"type": "object", "additionalProperties": ...}`, `{"type": "object", "properties": ..., "required"?: ..., "additionalProperties"?: false}` | Recursively validates and coerces elements, values, or fields.                                                                                                                                                                     |

A parameter typed as a static-only list of children (such as `Sequence[ComponentRef]`) still synthesizes `{"$ref": "common_types.json#/$defs/ChildList"}` per the v1.0 protocol specification and rejects template maps with `A2uiValidationError` during argument coercion. SDKs that also support multi-type parameters synthesize `{"anyOf": [...]}` (and reflection-based SDKs normalize language-specific unions such as optional types or `int | float`).

#### Schema assembly and validation rules

1. A v1.0 `MacroDefinition` synthesizes an object schema matching `catalogs/basic/v1/catalog.json`: `{"type": "object", "properties": {"component": {"const": name}, ...}, "required": ["component", ...]}` plus optional `description`, `allowedParents`, and `allowedChildren`. Do NOT emit `"additionalProperties": false` on the component schema itself, because JSON Schema Draft 2020-12 `additionalProperties` cannot see sibling `allOf` branches (`ComponentCommon` in `agent_to_renderer.json` or `Checkable`); unknown properties are rejected by `agent_to_renderer.json`'s outer `"unevaluatedProperties": false`, core `PayloadValidator`, and runtime argument validation below. When `checkable` is `true`, wrap the object schema with `allOf: [{"$ref": "common_types.json#/$defs/Checkable"}, {...}]`. `allowedParents` and `allowedChildren` act as schema and prompt metadata on macros because inference validation defers topology and macros expand before renderer topology checks.
2. In v1.0, macro `name` MUST be a valid UAX #31 identifier and MUST NOT NFKC-normalize to `"Surface"` (SDKs without standard-library NFKC, such as Dart, check compatibility forms of `"Surface"` or use a core helper). Parameter names MUST be valid UAX #31 identifiers, MUST NOT start with `@`, and MUST NOT be `"id"` or `"component"`. Duplicate macro names within one `MacroExpander` are rejected. All of these violations raise `A2uiValidationError`.
3. Omitted optional parameters with `defaultValue` pass that default (cloned if mutable) to `handler` and may emit JSON Schema `"default"` when JSON-serializable. Explicit `null` on a non-nullable parameter fails validation with `A2uiValidationError` and does not trigger `defaultValue`. Undeclared non-envelope keys on a macro invocation raise `A2uiValidationError`.
4. Component envelope disambiguation follows [`a2ui_core.blueprint.md#component-envelope-keys`](../modules/a2ui_core.blueprint.md#component-envelope-keys). A v1.0 macro MAY declare a custom parameter named `catalogId`, `accessibility`, `checks`, or `metadata`: on an invocation of that macro, the bare key passes to the macro parameter while the `@`-prefixed key remains the envelope mixin. SDKs whose schema loader classifies bare keys by `$ref` type (such as TypeScript and Dart) must still treat a macro-declared bare parameter as a custom parameter rather than stripping it as a mixin.

### **3. `MacroExpander`, catalog hiding, prompt compaction, and `A2uiGenerator`**

```typescript
const DEFAULT_MACRO_CATALOG_ID = 'https://a2ui.org/catalogs/macros';

interface MacroExpanderOptions {
  /** Custom sidecar catalog ID (defaults to DEFAULT_MACRO_CATALOG_ID). */
  catalogId?: string;
  /** Optional sibling concurrency limit per transformToRenderer call (bounded default recommended; null for unbounded). */
  maxConcurrency?: number | null;
}

class MacroExpander implements MultiCatalogTransformer, MessageTransformer {
  constructor(macros: readonly MacroDefinition[], options?: MacroExpanderOptions);
  readonly macroCatalogId: string;
  readonly macroNames: readonly string[];
  readonly streamingHeldComponents: ReadonlySet<string>; // set of macroNames
  transformCatalogs(catalogs: readonly CatalogApi[]): CatalogApi[];
  /** Cooperative-token SDKs accept an optional cancellation token parameter. */
  transformToRenderer(
    messages: readonly AgentToRendererMessage[],
  ): Promise<AgentToRendererMessage[]>;
}

/** Optional catalog filter added to a2ui_agent's existing single-catalog pruners. */
interface CatalogPruningOptions {
  /** When set, prune only catalogs whose catalogId matches; when omitted, prune all catalogs. */
  catalogId?: string;
}

class ComponentPruningTransformer implements CatalogTransformer {
  constructor(allowedComponents: readonly string[] | null, options?: CatalogPruningOptions);
  readonly catalogId?: string;
  transform(catalog: CatalogApi): CatalogApi;
}

class FunctionPruningTransformer implements CatalogTransformer {
  constructor(allowedFunctions: readonly string[] | null, options?: CatalogPruningOptions);
  readonly catalogId?: string;
  transform(catalog: CatalogApi): CatalogApi;
}
```

#### `MacroExpander.transformCatalogs`

1. Validate that all input catalogs share one protocol family; otherwise raise `A2uiValidationError`.
2. If `macros` is empty, return a shallow copy of `catalogs`.
3. If any input catalog already has `catalogId == macroCatalogId`, raise `A2uiCatalogError`. Composing multiple `MacroExpander` stages in one `TransformerPipeline` requires a distinct `catalogId` per expander.
4. Append a standalone v1.0 sidecar catalog with `catalogId: macroCatalogId` (defaulting to `"https://a2ui.org/catalogs/macros"`), `protocolVersion: "1.0"`, the synthesized macro component definitions, and zero catalog-declared functions, and return the new list (returning `[sidecarMacroCatalog]` when `catalogs` is empty). `MacroExpander` does not prune input catalogs.

#### Catalog hiding and end-of-pipeline empty-catalog dropping

1. `ComponentPruningTransformer(allowedComponents, { catalogId? })` and `FunctionPruningTransformer(allowedFunctions, { catalogId? })` extend `a2ui_agent`'s `CatalogTransformer` pruners with an optional `catalogId` filter (using each SDK's idiomatic optional parameter or options style):
   1. When `catalogId` is omitted, the transformer prunes every input catalog.
   2. When `catalogId` is set, it prunes only catalogs whose `catalogId` matches and passes all other catalogs through unchanged.
2. Pruning for macro hiding MUST run in `A2uiRequestProcessor` or `A2uiGenerator` `transformers` (the inference layer), NOT in legacy per-catalog renderer transformers (`CatalogConfig.transformers`), which strip primitives from negotiated renderer catalogs and cause `RendererState` validation to reject expanded macro output. Where an SDK still exposes legacy per-catalog renderer transformers during deprecation or migration, combining non-empty per-catalog transformers with generator-level `transformers` (or a transformer factory) MUST fail loudly with an invalid-argument/value error.
3. After all `MultiCatalogTransformer` and `CatalogTransformer` stages run in forward order, `TransformerPipeline.transformCatalogs` drops any resulting inference catalog that has zero components AND zero catalog-declared functions (built-in `@`-prefixed system functions such as `@index` do not count as catalog-declared functions).
4. Running empty-catalog dropping at the end of the pipeline rather than mid-pipeline supports these compositions:
   1. Exclusive macro-only mode (`[ComponentPruningTransformer([]), FunctionPruningTransformer([]), MacroExpander([...])]`) drops fully pruned base catalogs so the model sees a single macro catalog with no multi-catalog overhead.
   2. Component-only hiding (`[ComponentPruningTransformer([]), MacroExpander([...])]`) keeps any base catalog that still declares functions so the model can still call them.
   3. Optional pre-1.0 (`v0.9` and `v0.9.1`) in-place merging works when pruners precede `MacroExpander`, because the pruned base catalog remains in the list until `MacroExpander` merges macro definitions into it.
5. `A2uiRequestProcessor` still raises `A2uiCatalogError` if zero inference catalogs remain after dropping empty catalogs.
6. Keeping pruning separate from `MacroExpander` gives two compositional benefits: multi-catalog pipelines can hide or restrict components and functions on one catalog via `catalogId` without affecting sibling catalogs, and multiple `MacroExpander` stages compose without a later expander pruning an earlier expander's sidecar catalog.

#### Prompt compaction and `A2uiGenerator` integration

1. When an inference catalog has zero components (for example, a function-only base catalog after `ComponentPruningTransformer([])`), format prompt generators and `SkillGenerator` (see [`skill_generator.blueprint.md`](skill_generator.blueprint.md)) MUST omit empty component or function sections, omit the catalog's top-level `instructions` prose (which describes hidden components), and exclude completely empty catalogs from multi-catalog guidance.
2. `A2uiGenerator` accepts optional `transformers` (a `TransformerStage` sequence or `TransformerPipeline`) applied in every `createProcessor(...)` call. Callers needing pipelines that vary with negotiated catalogs either supply a stateless `MultiCatalogTransformer` that adapts inside `transformCatalogs(activeCatalogs)`, construct `A2uiRequestProcessor` directly, or use an optional `transformerFactory(activeCatalogs)` (mutually exclusive with `transformers`) where an SDK provides one.
3. Prompt examples validate against `inferenceCatalogs` rather than negotiated renderer catalogs (using each SDK's native examples representation). Because catalog hiding can change which examples apply to a given renderer session, `A2uiGenerator` may optionally expose `filterExamplesToActiveCatalogs` (default `false`): when enabled, it validates examples eagerly against its registered catalogs at construction and keeps only the examples valid for each session's `inferenceCatalogs`. Ergonomic authoring and bundling of macro-aware prompt examples is tracked separately in [issue #4823](https://github.com/a2ui-project/a2ui/issues/4823).

### **4. Async expansion, envelope propagation, and cancellation**

#### Envelope inspection and catalog scoping

`transformToRenderer(messages)` operates purely on the input batch with zero state retained after returning:

1. Envelopes declaring an unsupported protocol version (such as v0.8) or a version outside the expander's target family raise `A2uiValidationError`. If `macros` is empty, return a shallow copy of `messages`.
2. Inspect `createSurface.components` and `updateComponents.components`. Track per-batch `createSurface.catalogId` by `surfaceId` (cleared by `deleteSurface`). When a v1.0 `createSurface` has `catalogId == macroCatalogId`, strip `catalogId` so the renderer surface is defaultless. All other envelopes pass through untouched.
3. A component `comp` matches a registered macro `M` on this expander iff `comp.component == M.name` and one of these scoping rules holds:
   1. `comp` carries `@catalogId`: `null` behaves as omitted; `""` or a non-string skips expansion; otherwise it matches iff `@catalogId == macroCatalogId`. Because v1.0 lowered primitives carry their target catalog's `@catalogId`, a wrapper macro emitting a same-named primitive is never re-expanded.
   2. `comp` omits `@catalogId` and `depth > 0`: matches (recursive nested macro expansion; emitted primitives carry `@catalogId` and hit rule 1).
   3. `comp` omits `@catalogId` and `depth == 0`: if `surfaceId` had a `createSurface` in this batch, matches iff that `createSurface.catalogId == macroCatalogId`; if `surfaceId` had no `createSurface` in this batch (standalone `updateComponents`), matches iff this expander did not configure a custom `catalogId` (a scoped expander skips unannotated updates for untracked surfaces).

#### Expansion invariants

1. Independent macro invocations in a component list execute concurrently, while the lowered component list preserves exact input slot order regardless of async completion order. SDKs may expose a constructor-level concurrency limit (`maxConcurrency`, where a bounded default is recommended, `null` opts out to unbounded execution, and an optional per-call override may be supported), still scoped per `transformToRenderer` invocation (holding no mutable cross-request event-loop state on the stateless expander) and acquired strictly around handler invocation (never across recursive nested expansion) so a limit of `1` cannot deadlock nested macros.
2. Flattening runs sequentially in input slot order against a shared set of all input component IDs and all IDs emitted by earlier siblings, so auto-allocated and explicit descendant IDs never collide across siblings.
3. Copy non-null envelope mixins from the macro invocation onto the expanded root component (the component with `id == instanceId`, or the last post-order component when `instanceId` is absent):
   1. `@accessibility`: shallow-merge maps with instance keys overriding macro root defaults.
   2. `@checks`: concatenate arrays as `[...rootChecks, ...instanceChecks]`.
   3. `@metadata`: shallow-merge top-level keys with instance winning; when both carry `extensions` maps, shallow-merge `extensions` with instance keys overriding macro root defaults.
   4. `@catalogId`: never copied from the macro invocation.
   5. Malformed envelope values (such as non-map `@accessibility`, non-array `@checks`, or invalid UAX #31 extension keys) are rejected with `A2uiValidationError` during inference and renderer validation (and by `MacroExpander` if validated standalone).
4. Macros may emit other macros (including themselves). Expansion repeats level-by-level until no matching macros remain, raising `A2uiRecursionError` if depth exceeds `16`. Emitting any component whose name NFKC-normalizes to `"Surface"` raises `A2uiValidationError`.

#### Errors and cancellation

1. Macro expansion failures always raise. `A2uiRecursionError` (checked before `A2uiValidationError`, which it subclasses) and `A2uiCatalogError` propagate unchanged. Argument coercion errors, invalid return shapes, protocol violations, and handler errors raise `A2uiValidationError` (wrapping non-`A2uiError` exceptions with the message and preserving the underlying cause where the SDK's error type supports one).
2. Cancellation is never caught or wrapped in `A2uiValidationError`:
   1. On structured-cancellation runtimes (Swift `withThrowingTaskGroup`, Python `asyncio`), sibling failure or caller cancellation cancels unfinished sibling tasks and waits for their cleanup before propagating.
   2. On cooperative-token runtimes (TypeScript `AbortSignal`, Dart `CancellationSignal`), `transformToRenderer`, `processResponse`, and `createStream` accept the SDK's idiomatic optional cancellation token, link a per-call child token (removing listeners in `finally`), forward it to handlers via `MacroInvocationContext`, abort siblings on failure or caller cancellation, fail fast without blocking on uncooperative handlers, and attach rejection handlers (`.catch(() => {})` or `.ignore()`) to remaining in-flight siblings so no unhandled rejection crashes the runtime.

### **5. Request processor and macro-safe streaming**

```typescript
interface A2uiRequestProcessorOptions {
  state?: RendererState;
  transformers?: readonly TransformerStage[] | TransformerPipeline;
}

interface AsyncResponseStream<PartT extends StreamPart = ResponsePart> {
  /** The renderer-view RendererState lowered messages are applied to. */
  readonly state: RendererState;
  readonly isInBlock: boolean;
  feed(chunk: string): Promise<PartT[]>;
  close(): Promise<PartT[]>;
}
```

1. `A2uiRequestProcessor` exposes its negotiated renderer catalogs (`activeCatalogs`, or `catalogs` in TypeScript), `inferenceCatalogs` (the output of `pipeline.transformCatalogs` after end-of-pipeline empty-catalog dropping, raising `A2uiCatalogError` if zero inference catalogs remain), and `pipeline` (empty `transformers: []` behaves as no pipeline). `promptSnippet`, example validation, and `parser` bind to `inferenceCatalogs`; `createState()` and `state` validation bind to negotiated renderer catalogs.
2. Synchronous entry points (`parseResponse`, `openStream`, Dart's `openContinuingStream`, and `StreamedAnswer`) are deprecated in favor of async `processResponse` and `createStream`. On SDKs that retain them during migration, calling them on a processor with a non-empty pipeline MUST fail loudly with an idiomatic state/runtime error (`A2uiStateError`, `StateError`, or `RuntimeError`) pointing to `processResponse` / `createStream`. Async-native SDKs (such as Swift) do not need synchronous entry points.
3. Whole-response `processResponse(content, options?)` uses two-state expand-then-commit:
   1. When no pipeline is configured, it behaves identically to non-pipeline response parsing.
   2. Otherwise, it validates each compiled block against a stateless inference state bound to `inferenceCatalogs` (unknown surfaces assumed, topology checks disabled, inheriting known surface default catalog IDs from `rendererState`, including `null` for v1.0 defaultless surfaces) and awaits `pipeline.transformToRenderer(messages)`. All compilation, inference validation, and async lowering finish before `rendererState` is mutated.
   3. Lowered blocks then commit synchronously and atomically inside a single `rendererState` transaction (or actor-isolated closure in Swift, with zero async suspension points inside), running full renderer schema and topology checks on all complete touched surfaces.
   4. If any `A2uiError` occurs during expansion or causes the commit transaction to roll back, `rendererState` remains unchanged and `partialResults` on the raised error (attached via each SDK's idiomatic mechanism, such as a wrapper error in Swift or `Expando` in Dart) contains only the `TextPart`s preceding the failure, never rolled-back `A2uiPart`s. Non-`A2uiError` exceptions (such as cancellation) propagate unchanged.
4. Streaming `createStream(options?)` returns an `AsyncResponseStream` (SDKs with separate strict/continuing stream types, such as Dart, also expose `createContinuingStream`). Calls to `feed()` and `close()` are sequential per stream; calling `feed()` after `close()` or a terminal failure raises a state/argument error. When a pipeline is configured, streaming MUST satisfy four observable invariants (implemented either via a stream wrapper or directly inside format streams):
   1. Hold macro calls until complete: streaming parsers MUST NOT progressively heal partial strings inside any call whose component name is in `pipeline.streamingHeldComponents`, MUST NOT emit a held component while any referenced variable is undefined or speculatively healed, and MUST buffer incomplete component objects in JSON streaming formats before lowering.
   2. No redundant re-lowering: within an open block, re-emitting a component whose inference structure is unchanged (compared by key-order-independent structural equality) MUST NOT re-invoke its macro. Dedup state resets on surface creation/deletion, block close, or provisional ID replacement.
   3. Per-block atomic commit and resync: each closed block commits its lowered messages and checks topology on `rendererState` atomically before any subsequent block (including one in the same input chunk) is parsed against the inference state, so surfaces created or deleted in block 1 are visible to block 2.
   4. Rejected-block parity: matches synchronous `ResponseStream` (`afterRejectedBlock` `"end"` vs `"continue"`, or `createStream` vs `createContinuingStream`). Only `A2uiError` converts to `ErrorPart` in continuing mode; non-`A2uiError` exceptions and cancellation end the stream and propagate. Under `"end"`, `partialResults` carries only the committed non-`ErrorPart` parts emitted during that failing `feed` or `close` call.

### **6. Optional extensions**

Neither extension below is required for core v1.0 macro conformance.

#### Wire compaction (`DefaultCatalogSimplifier`, optional)

```typescript
interface DefaultCatalogSimplifierOptions {
  /** Optional default catalog URI stamped onto defaultless createSurface messages and used to compact standalone updateComponents batches. */
  defaultCatalog?: string;
}

class DefaultCatalogSimplifier implements MessageTransformer {
  constructor(options?: DefaultCatalogSimplifierOptions);
  readonly defaultCatalog?: string;
  readonly streamingHeldComponents: ReadonlySet<string>; // empty
  transformToRenderer(
    messages: readonly AgentToRendererMessage[],
  ): Promise<AgentToRendererMessage[]>;
}
```

Stateless v1.0 lowering stamps `@catalogId` on every emitted component and `catalogId` on nested non-system function calls. An SDK may optionally provide `DefaultCatalogSimplifier`, a stateless `MessageTransformer` placed outermost on the renderer side of `TransformerPipeline` (index `0`, before `MacroExpander`, so it runs last during reverse message lowering). If `defaultCatalog` is provided, it MUST be a non-empty string (otherwise raise `A2uiValidationError`). For each v1.0 message batch, surface segments (a `createSurface` plus any following `updateComponents` for the same `surfaceId` before a later `createSurface` or `deleteSurface` for that surface) and standalone `updateComponents` messages behave as follows:

1. Compacting against a catalog URI `C` strips `@catalogId == C` from components (unless the component also has a bare `catalogId`) and strips `catalogId == C` from nested non-system `@call` objects (never descending into `@metadata` or bare `metadata`). Components and `@call` objects from other catalogs keep their explicit `@catalogId` and `catalogId` values.
2. If `createSurface.catalogId` is already a non-empty string `C`, preserve `createSurface.catalogId = C` (even when `defaultCatalog` is configured to a different URI, so multi-surface apps with explicit surface catalogs are unaffected) and compact the segment against `C` per rule 1.
3. If `createSurface.catalogId` is absent and `defaultCatalog` is configured, set `createSurface.catalogId = defaultCatalog` on the `createSurface` message (including component-less streaming `createSurface` chunks) and compact the segment against `defaultCatalog` per rule 1.
4. If `createSurface.catalogId` is absent and `defaultCatalog` is not configured, inspect the segment when it has at least one component, every component carries a non-empty `@catalogId`, and every nested non-system `@call` carries a non-empty `catalogId` (conservatively checking bare `metadata` in case a component declares a custom `metadata` property). Count occurrences across components and nested non-system `@call` objects (excluding `@metadata` and bare `metadata`), pick the most-used catalog ID `C` across single-catalog or multi-catalog surfaces (breaking ties deterministically by first appearance), hoist `createSurface.catalogId = C`, and compact the segment against `C` per rule 1 (leaving components and function calls from other catalogs stamped with their own catalog IDs).
5. For standalone `updateComponents` batches (with no preceding `createSurface` for that `surfaceId` in the batch): when `defaultCatalog` is configured, compact against `defaultCatalog` per rule 1 (callers setting `defaultCatalog` expect surfaces without an in-batch `createSurface` to use that default); when `defaultCatalog` is not configured, pass standalone `updateComponents` through unchanged so the stage stays stateless.
6. Non-v1.0 messages, explicit empty `createSurface.catalogId == ""`, `callRendererFunction`, and system `@`-prefixed functions pass through unchanged. Without `defaultCatalog`, streaming compaction inspects one batch at a time: a component-less `createSurface` chunk is not hoisted, and a multi-chunk surface hoists using only the catalog IDs present in the `createSurface` chunk while later standalone `updateComponents` chunks keep explicit `@catalogId`.

#### Pre-1.0 compatibility (`v0.9` and `v0.9.1`, optional)

SDKs that still support v0.9 or v0.9.1 catalogs may allow `MacroExpander` to target pre-1.0 surfaces:

1. `transformCatalogs` rejects more than one input catalog with `A2uiCatalogError` and merges synthesized macro schemas in place into the single input catalog (raising `A2uiCatalogError` on component name collision with existing components in that catalog). When `ComponentPruningTransformer` or `FunctionPruningTransformer` stages precede `MacroExpander` in `TransformerPipeline`, they prune the base catalog before merging, and end-of-pipeline empty-catalog dropping runs only after the merged catalog holds the macro components.
2. Synthesized schemas use `ComponentId` instead of `Child`; `accessibility` and `checks` remain bare envelope keys; `metadata`, `allowedParents`, `allowedChildren`, and `createSurface.catalogId` stripping do not apply.

---

## **Links**

1. [`a2ui_protocol.md` (v1.0)](../../specification/v1_0/docs/a2ui_protocol.md): v1.0 catalog schemas, `createSurface`, `updateComponents`, and common types.
2. [`a2ui_agent.blueprint.md`](../modules/a2ui_agent.blueprint.md): `CatalogTransformer`, `ComponentPruningTransformer`, `FunctionPruningTransformer`, `PromptGenerator`, `Parser`, `ResponseStream`, `A2uiGenerator`, and `A2uiRequestProcessor`.
3. [`a2ui_core.blueprint.md`](../modules/a2ui_core.blueprint.md): [Component Envelope Keys](../modules/a2ui_core.blueprint.md#component-envelope-keys), `CatalogApi`, and error hierarchy (`A2uiError`, `A2uiValidationError`, `A2uiCatalogError`, `A2uiRecursionError`).
4. [`typesafe_builder_api.blueprint.md`](typesafe_builder_api.blueprint.md): optional typed tree builder and two-pass flattener.
5. [`skill_generator.blueprint.md`](skill_generator.blueprint.md): `SkillGenerator` catalog skill synthesis.
6. [`conformance/agent/macros/macros.yaml`](../../conformance/agent/macros/macros.yaml) and [`conformance/agent/macros/README.md`](../../conformance/agent/macros/README.md): cross-language macro conformance suite.

---

## **Test Cases & Conformance**

> [!NOTE]
> The existing [`conformance/agent/macros/macros.yaml`](../../conformance/agent/macros/macros.yaml) predates this stateless v1.0 blueprint (it still exercises stateful `base_catalogs` auto-stamping, `surface_catalogs` overrides, `createSurface.catalogId` rewriting, `transform_to_inference`, `to_catalog`, and non-spec `Action` shorthands). Update `macros.yaml` to match the stateless v1.0 contract below as SDK implementations adopt this blueprint.

Cross-language conformance cases and SDK unit tests cover five areas:

1. Schema synthesis and catalog hiding: every parameter kind (including relative `common_types.json#/$defs/...` refs, static vs dynamic `childList`, `checkable` mixin, `DynamicValue` literal preservation, `null` vs default vs omitted, and rejection of undeclared non-envelope properties), duplicate macro names, v1.0 UAX #31 and `"Surface"` checks, sidecar `catalogId` collision, catalog-scoped `ComponentPruningTransformer` and `FunctionPruningTransformer` (omitted vs matching vs non-matching `catalogId`), end-of-pipeline dropping of inference catalogs with zero components and zero catalog-declared functions (ignoring built-in `@`-prefixed system functions such as `@index`), keeping function-only base catalogs when only components are pruned, `A2uiCatalogError` when zero inference catalogs remain, and prompt compaction on zero-component catalogs.
2. Expansion, flattening, and envelopes: root anchoring to `instanceId`, deterministic post-order flattening and `{scope}__{componentLower}_{counter}` / `{scope}__{explicitId}` IDs across concurrent siblings, `ComponentRef` and `DynamicChildList` boundaries, nested macro recursion up to depth 16 (`A2uiRecursionError`), `@accessibility`/`@checks`/`@metadata.extensions` merging, custom bare parameter shadowing, `@catalogId` never copied, and `createSurface.catalogId` stripping.
3. Concurrency, errors, and cancellation: concurrent sibling execution proof, deterministic input-order output despite out-of-order completion, `A2uiValidationError` / `A2uiRecursionError` / `A2uiCatalogError` propagation, and native or cooperative cancellation without swallowing, listener leaks, or unhandled rejections.
4. Pipeline, processor, and streaming: multi-stage forward catalog and reverse message ordering, exclusive macro-only pipelines (`[ComponentPruningTransformer([]), FunctionPruningTransformer([]), MacroExpander([...])]`) producing a single macro catalog, multi-catalog selective pruning by `catalogId`, multi-expander composition with distinct `catalogId`s without pruning earlier sidecar catalogs, `CatalogConfig` rejection of `MessageTransformer`, expand-then-commit atomic rollback with text-only `partialResults`, sync entry-point rejection, streaming hold on partial/unresolved macro calls, structural-equality deduplication, multi-block commit and inference-state resync, and rejected-block parity.
5. Optional extensions (when implemented): `DefaultCatalogSimplifier` cases (configured `defaultCatalog` stamping on component-less and populated `createSurface` messages, standalone `updateComponents` compaction, preservation of explicit `createSurface.catalogId`, most-used hoisting with first-appearance tie-breaking on single- and multi-catalog surfaces without `defaultCatalog`, and stateless pass-through of standalone `updateComponents` without `defaultCatalog`) and pre-1.0 single-catalog in-place merge cases (including preceding pruning stages before end-of-pipeline empty-catalog dropping).

---

## **Implementation Steps**

1. Add `TransformerStage`, `MultiCatalogTransformer`, `MessageTransformer`, and `TransformerPipeline` (with end-of-pipeline empty-catalog dropping) to the agent SDK's catalog transformer layer, add optional `catalogId` scoping to `ComponentPruningTransformer` and `FunctionPruningTransformer`, and guard `CatalogConfig` against `MessageTransformer` stages.
2. Implement `MacroDefinition`, the minimal `MacroNode` / `ComponentRef` / `DynamicChildList` subtree flattener (or connect `typesafe_builder_api` if present), parameter schema synthesis and coercion, and stateless `MacroExpander` with async sibling concurrency and idiomatic cancellation.
3. Update format prompt generators and `SkillGenerator` to compact zero-component catalogs, and wire `transformers` (and optional `filterExamplesToActiveCatalogs`) into `A2uiGenerator`.
4. Add `inferenceCatalogs`, `pipeline`, async `processResponse`, `createStream` (`AsyncResponseStream`), deprecation notices and guardrails on synchronous entry points (where they exist), and macro-safe streaming invariants to `A2uiRequestProcessor` and streaming parsers.
5. Add unit tests and run the updated [`conformance/agent/macros/macros.yaml`](../../conformance/agent/macros/macros.yaml) cases; optionally implement `DefaultCatalogSimplifier` or pre-1.0 compatibility if needed.
6. Add `macros` under `implemented_features` in `blueprints/codebases/<sdk>/codebase.blueprint.md` (pinned to the latest commit of this blueprint) and run `python3 blueprints/validate_blueprints.py`.
