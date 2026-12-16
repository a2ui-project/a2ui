---
feature_name: typesafe_builder_api
module_blueprints:
  - a2ui_agent
  - a2ui_core
dependencies: []
date_added: 2026-09-22
---

# Typesafe builder API feature blueprint

## Glossary

### Tree and IDs

| Term                           | Definition                                                                                                                                                                | Rules                                                                                                                                                                        |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Component node                 | Typed builder object with a fixed wire `component` discriminator and an optional explicit `id`.                                                                           | [Component nodes and `ComponentRef`](#component-nodes-and-componentref)                                                                                                      |
| `ComponentRef`                 | Wire-ID reference to an existing external surface component; emits its literal ID without emitting a component object and never targets an emitted node in the same tree. | [Component nodes and `ComponentRef`](#component-nodes-and-componentref)                                                                                                      |
| `UnknownComponent`             | Fallback component node preserving an unrecognized in-payload wire component and all of its properties verbatim.                                                          | [`UnknownComponent` versus `ComponentRef`](#unknowncomponent-versus-componentref)                                                                                            |
| `ComponentTree`                | Container holding an optional primary `root`, optional `dangling_components`, and originating `surface_id`/`catalog_id` metadata.                                         | [`ComponentTree` container](#componenttree-container)                                                                                                                        |
| `dangling_components`          | Unattached zero-in-degree subtrees held alongside `root` in a `ComponentTree`.                                                                                            | [`ComponentTree` container](#componenttree-container), [Root discovery and `dangling_components`](#root-discovery-and-dangling_components)                                   |
| Forest                         | Ordered sequence of multiple root nodes or `ComponentRef` entries passed to `flatten_component_tree`.                                                                     | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| Wire ID                        | Final non-empty string `id` written on a serialized component object and referenced by parent slots.                                                                      | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| Explicit ID and anonymous node | An explicit ID is an author-supplied or wire `id`; an anonymous node omits `id` and receives an auto-allocated wire ID.                                                   | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| `scope_prefix`                 | Prefix used to namespace auto-allocated IDs (`{scope_prefix}__{component_lower}_{counter}`) and, when `preserve_ids` is `false`, explicit descendant IDs.                 | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| `root_id`                      | Optional anchor overriding the root wire ID and `scope_prefix` during flattening, or selecting the primary `root` during deserialization.                                 | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids), [Root discovery and `dangling_components`](#root-discovery-and-dangling_components) |
| `reserved_ids`                 | Optional set of external wire IDs already on the surface that flattening must never allocate or collide with.                                                             | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| `preserve_ids`                 | Boolean keeping explicit descendant IDs verbatim instead of prefixing them with `scope_prefix`; `ComponentTree.flatten()` sets it to `true`.                              | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| External ID                    | Wire ID owned outside the current builder tree, coming from `reserved_ids` or a `ComponentRef` target.                                                                    | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |
| Two-pass reservation           | Flattening order where pass 1 reserves explicit IDs, `ComponentRef` targets, and `reserved_ids` before pass 2 allocates anonymous IDs and emits components.               | [Flattening, scoping, and deterministic IDs](#flattening-scoping-and-deterministic-ids)                                                                                      |

### Deserialization

| Term                    | Definition                                                                                                                                                                             | Rules                                                                                                                                                  |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lenient and strict mode | Default lenient mode (`strict=false`) preserves unknown enums, unknown components, and extra properties while still rejecting malformed known fields; `strict=true` rejects all three. | [Lenient versus strict catalog evolution](#lenient-versus-strict-catalog-evolution)                                                                    |
| Open enum               | Catalog string enum kept closed for authoring that preserves unrecognized wire strings during lenient deserialization.                                                                 | [Host-language design decisions](#host-language-design-decisions), [Lenient versus strict catalog evolution](#lenient-versus-strict-catalog-evolution) |
| `effective_catalog_id`  | Catalog ID used to look up a wire component: in v1.0 `component["@catalogId"]`, else the `catalog_id` argument, else `createSurface.catalogId` (pre-1.0 skips `@catalogId`).           | [Multi-catalog resolution](#multi-catalog-resolution)                                                                                                  |
| Ambiguous unscoped name | Wire component name with no `effective_catalog_id` that matches multiple distinct builder types across registered catalogs.                                                            | [Multi-catalog resolution](#multi-catalog-resolution)                                                                                                  |
| `referenced_ids`        | Set of in-payload component IDs referenced from typed child slots during deserialization.                                                                                              | [Schema-aware slot resolution, DAGs, and cycles](#schema-aware-slot-resolution-dags-and-cycles)                                                        |
| `zero_in_degree`        | In-payload component IDs absent from `referenced_ids`, in input order, forming candidate roots and `dangling_components`.                                                              | [Root discovery and `dangling_components`](#root-discovery-and-dangling_components)                                                                    |

### Types and functions

| Term                       | Definition                                                                                                                                                                                                  | Rules                                                                                              |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| Promoted item model        | Inline object schema inside a component property (such as `TabItem`, `ChoicePickerOption`, or `IconNameSvgPath`) emitted as a standalone named builder model so nested child slots flatten and deserialize. | [Catalog code generator contract (`dart/a2ui_cli`)](#catalog-code-generator-contract-darta2ui_cli) |
| Return kind                | One of the eight schema-declared `returnType` categories (`string`, `number`, `boolean`, `validationResult`, `array`, `object`, `any`, `void`) enforced by builders and never serialized in v1.0.           | [Return-typed catalog function calls](#return-typed-catalog-function-calls)                        |
| Return-typed function call | Generated catalog function builder typed by its return kind so value slots accept only compatible functions.                                                                                                | [Return-typed catalog function calls](#return-typed-catalog-function-calls)                        |
| Untyped `FunctionCall`     | Escape-hatch function call type for arbitrary or runtime-registered functions; assignable to every dynamic slot and `Action.functionCall`, and never self-stamps `catalogId`.                               | [Return-typed catalog function calls](#return-typed-catalog-function-calls)                        |
| Any-return top type        | Supertype accepted only by `Action.functionCall` that admits every function call, including `void`.                                                                                                         | [Return-typed catalog function calls](#return-typed-catalog-function-calls)                        |

### Catalog IDs and keys

| Term                    | Definition                                                                                                                                                                            | Rules                                                                                                                                             |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| Self-stamping           | Emitting `"@catalogId"` on generated v1.0 components and `"catalogId"` on generated v1.0 non-system catalog functions by default when the catalog schema has a non-empty `catalogId`. | [Catalog ID self-stamping, component envelope keys, and authoring models](#catalog-id-self-stamping-component-envelope-keys-and-authoring-models) |
| Message envelope        | Top-level A2UI protocol message object such as `createSurface`, `updateComponents`, or `deleteSurface`.                                                                               | [Entry point and accepted inputs](#entry-point-and-accepted-inputs)                                                                               |
| Component envelope keys | The `@`-prefixed protocol keys on v1.0 components: `@catalogId`, `@accessibility`, `@checks`, and `@metadata`.                                                                        | [Catalog ID self-stamping, component envelope keys, and authoring models](#catalog-id-self-stamping-component-envelope-keys-and-authoring-models) |

## Design goals and use cases

The A2UI wire format represents user interfaces as a flat array of sibling component objects linked by string IDs (`"child": "text_1"`, `"children": ["btn_1", "btn_2"]`). That flat layout suits streaming and incremental updates, but authoring flat JSON arrays by hand in application code is verbose and error-prone.

The Typesafe Builder API provides a typed authoring and wire-deserialization layer for constructing, inspecting, mutating, and serializing A2UI component trees:

1. Hierarchical readability: developers author UI layouts as nested component trees (for example, a `Card` containing a `Column` of `Text` and `Button` children), and the builder flattens the tree into the post-order component array required on the wire—or reconstructs a typed tree from flat wire payloads.
2. Early error detection: authoring mistakes (unknown component or property names, invalid enum values, wrong primitive types, mismatched function return types, invalid union combinations, or colliding component IDs) fail at compile time, construction time, or flattening time.
3. Idiomatic host design: each SDK uses standard constructs of its language without heavy wrapper frameworks.
4. Schema parity: wire output matches the formal JSON Schemas under [`specification/v1_0/json/`](../../specification/v1_0/json/) and catalog definitions under [`catalogs/`](../../catalogs/) and validates against `a2ui_core`.

> **SDD status:** This feature is optional and applies primarily to statically typed SDKs. Codebases that implement it declare `typesafe_builder_api` under `implemented_features` in their `codebase.blueprint.md`.

Unless explicitly noted in the pre-1.0 deltas section, this blueprint specifies A2UI v1.0. Identifiers below use generic conceptual names; each SDK spells them using host conventions (such as `camelCase` or `snake_case`) while always emitting the exact wire JSON keys from the protocol and catalog schemas.

### Use cases

```mermaid
flowchart LR
    Catalog["Catalog JSON Schema"] --> Gen["A2UI CLI Codegen"]
    Gen --> Models["Generated Catalog Models + Hand-Written Runtime"]
    Models --> Direct["Direct Server / Tool Code"]
    Models --> Macros["Macro Expansion"]
    Models --> Hybrid["Tree Inspection & Mutation"]
    Direct & Macros & Hybrid -->|"flatten()"| Envelopes["a2ui_core Message Envelopes"]
    Envelopes -->|"deserialize()"| Hybrid
```

1. Deterministic layouts without a language model: a server or tool builds a typed component tree in code, flattens it, and passes the result into `a2ui_core` message envelopes (`CreateSurfaceMessage`, `UpdateComponentsMessage`).
2. Parameterized fragments and macros: reusable builders construct subtrees and splice them into larger surfaces using root anchoring, scope prefixing, and collision avoidance against caller-reserved IDs.
3. Stateless multi-catalog composition: generated v1.0 catalog builders self-stamp their catalog ID (`@catalogId` on components, `catalogId` on catalog function calls), so fragments from multiple catalogs combine on surfaces without a default catalog ID.
4. Round-trip inspection and mutation: middleware deserializes flat wire components or message envelopes into a `ComponentTree`, inspects or mutates nodes with static typing, and re-flattens while keeping existing wire IDs verbatim.

### Non-normative illustration (Python v1.0)

The [Python reference implementation](../../python/a2ui_agent/src/a2ui/builder/) (generated via [`dart/a2ui_cli`](../../dart/a2ui_cli/)) illustrates v1.0 authoring:

```python
from a2ui.builder.v1_0 import (
    Action, ActionEvent, Button, Card, Column, DataBinding, FormatString, Text,
)
from a2ui.core.schema.v1_0 import CreateSurface, CreateSurfaceMessage

def build_order_card(order_id: str) -> CreateSurfaceMessage:
    tree = Card(
        id="root",
        child=Column(
            children=[
                Text(text=f"Order #{order_id}", variant="caption"),
                Text(text=FormatString(value="Status: ${/order/status}"), variant="body"),
                Button(
                    variant="primary",
                    child=Text(text="Refresh"),
                    action=Action(
                        event=ActionEvent(
                            name="refresh_order",
                            user_message="Refreshing order status",
                            context={"orderId": order_id, "status": DataBinding(path="/order/status")},
                        )
                    ),
                ),
            ]
        ),
    )
    return CreateSurfaceMessage(
        create_surface=CreateSurface(surface_id="main", components=tree.flatten())
    )
```

---

## Host-language design decisions

Before implementing this feature in a new language, settle four host-specific decisions:

1. Traversal, serialization, and deserialization strategy: generated components must not hand-write custom per-component traversal loops. Prefer an explicit two-pass walker in the runtime when the host serializer is 1:1 or reflection-free (generated nodes supply declarative property/slot descriptors for flattening and wire decoders receiving a shared slot-resolver callback for deserialization). Use contextual serializer and validator hooks when the host library carries mutable traversal state directly on field annotations.
2. Authoring idioms and validation timing: pick the host construct that gives named optional arguments and IDE completion without redundant wrapper functions (structs, immutable classes, or factory functions paired with same-named types in TypeScript so callers avoid `new` noise; tagged unions for mutually exclusive types like `Action`). Keep every accepted authoring form visible in static signatures without hidden runtime coercions. Structural and type errors fail at compile time where the host type system supports it, or at construction time in dynamically typed or structurally erased languages. Runtime-only value checks (numeric and array bounds, UAX #31 extension keys, literal-object key rules, non-finite numbers, ID collisions, and cycles) must fail before wire output leaves the builder, either eagerly at construction time or at `flatten()` time (idiomatic in languages with checked errors like Swift so nested tree literals stay free of `try`).
3. Core integration and packaging: flattened component arrays plug directly into `a2ui_core` message envelopes (`CreateSurfaceMessage`, `UpdateComponentsMessage`, `UpdateDataModelMessage`) without builder-only message wrappers. Audit `a2ui_core` message envelopes and shared models to verify they do not materialize unauthored defaults (such as `sendDataModel: false` or `AccessibilityAttributes.live: "off"`). Reuse `a2ui_core` wire models directly only when their shapes match builder authoring needs (skip direct reuse when `a2ui_core` models represent renderer-resolved bindings or schema-only validators); otherwise define builder models and verify flattened output passes `a2ui_core` schema validation. Keep hand-written runtime code separate from auto-generated catalog outputs (single-file or multi-file per host conventions) and expose versioned public facades.
4. Forward-compatible string enums: catalog string enums must stay closed for authoring so compilers and IDEs reject typos. To support lenient wire deserialization without weakening authoring safety, represent generated string enums so an opt-in lenient parser mode can preserve unrecognized strings from newer catalog revisions (for example, closed value structs or classes with static constants in Swift and Dart, annotated literals with a parser flag in Python, or branded string unions in TypeScript), rather than widening authoring types to plain `string`.

---

## Core flattening and tree contract

The core runtime is version-agnostic and catalog-agnostic.

### Component nodes and `ComponentRef`

Every concrete component builder carries a fixed wire `component` discriminator string (such as `"Card"`) and an optional explicit `id`.

`ComponentRef(id)` represents a component that already exists on the target surface outside the current builder tree:

1. `id` must be a non-empty string (empty string `""` raises a validation error).
2. It is assignable wherever a `Child` is accepted: single-child slots, elements of a `ChildList` sequence, child slots inside promoted item models (such as `TabItem.child`), and `DynamicChildList.template`.
3. During flattening it resolves to its literal `id` verbatim in parent slots, is never emitted into the output array, is never prefixed or renamed, and carries no wire `component` discriminator.
4. Flattening a standalone `ComponentRef` returns `[]`.

### Flattening, scoping, and deterministic IDs

The primary entry point is `flatten_component_tree(root, root_id, reserved_ids, preserve_ids)`, where `root_id` and `reserved_ids` are optional and `preserve_ids` defaults to `false`. Languages without union parameter types expose typed overloads or separate single-node and forest functions (for example, `flattenComponentTree` and `flattenComponentForest`). Component nodes may also expose an idiomatic `.flatten(...)` convenience delegating to the same operation with consistent parameter names. Flattening an empty sequence `[]` returns `[]`.

Parameters:

1. `root`: a single component node (or `ComponentRef`), or an ordered sequence of them (a forest).
2. `root_id`: optional non-empty anchor string for subtree or macro namespacing.
3. `reserved_ids`: optional set of external wire component IDs already present on the surface.
4. `preserve_ids`: boolean controlling explicit descendant IDs (default `false`). When `false`, explicit descendant IDs are scoped as `"{scope_prefix}__{node.id}"`. When `true`, explicit descendant IDs emit verbatim as `node.id`.

Scope and wire ID rules:

1. Wire IDs are always non-empty. Passing an empty string `""` for `ComponentRef.id`, `node.id`, or `root_id` raises a validation error.
2. Auto-allocated wire IDs follow `"{scope_prefix}__{component_lower}_{counter}"`: a double underscore (`__`), the ASCII-lowercased wire component name (for example, `TextField` becomes `textfield`), and a 1-based counter per `(scope_prefix, component_lower)` that skips any reserved ID.
3. Single root node: `scope_prefix` is `root_id`, else `root.id`, else `"root"`. The root's wire ID is `root_id`, else `root.id`, else auto-allocated under `scope_prefix` (for example, `flatten_component_tree(Divider())` produces `"root__divider_1"`). When `root_id` overrides an explicit `root.id`, the overridden `root.id` is ignored and not reserved.
4. Multi-root sequence (forest) with `root_id`: each entry at 0-based index `i` uses `"{root_id}_{i}"` as both wire ID and `scope_prefix`, overriding `item.id`; these synthesized IDs count as explicit root IDs for collision checking. `ComponentRef` entries emit nothing, register their ID as external, and keep their index position `i`.
5. Multi-root sequence (forest) without `root_id`: a root with an explicit `item.id` uses `item.id` as both wire ID and `scope_prefix`. An anonymous root picks the smallest integer `n >= i` such that `"root_{n}"` does not collide with `reserved_ids`, any scope already assigned to an earlier root, any root's explicit ID, any `ComponentRef` target in the forest, or (when `preserve_ids` is `true`) any explicit descendant ID in the forest, and uses `"root_{n}"` as both its wire ID and `scope_prefix`. `ComponentRef` entries emit nothing, register their ID as external, and keep their index position `i`.
6. `DynamicChildList.template` shares its enclosing root's `scope_prefix` and component counters rather than creating a nested scope.

Ordering and collision invariants:

1. Two-pass reservation before allocation: flattening runs in two passes (pass 1 reserves all explicit IDs for roots and resolved descendants, `ComponentRef` targets, and `reserved_ids`; pass 2 allocates anonymous IDs and emits wire components) so an earlier anonymous node never collides with a later explicit or external ID.
2. Deterministic traversal and post-order emission: traverse a component's child slots in catalog schema property declaration order (for example, `Modal.trigger` before `Modal.content`), and traverse child lists in index order. Allocate each node's wire ID pre-order before descending into its children (so `Card(child=Card(child=Text(...)))` assigns `root__card_1` to the outer `Card`, `root__card_2` to the inner `Card`, and `root__text_1` to `Text`), and append wire objects post-order so every descendant appears strictly before any parent that references it (`[root__text_1, root__card_2, root__card_1]`).
3. Explicit collision errors: raise a validation error (such as `A2uiValidationError`) if (a) two distinct emitted nodes resolve to the same explicit ID (siblings, multiple roots, or parent and child under `preserve_ids=true`), or (b) any emitted node's explicit ID resolves to an ID in `reserved_ids` or any `ComponentRef` target. Overlap between `reserved_ids` and `ComponentRef` targets is valid because both refer to external surface components.

### Graphs, cycles, and shared node instances

1. Acyclicity: component graphs must be acyclic. In reference-type languages where cyclic graphs can be constructed, flattening must reject cycles with a validation error rather than emitting a cyclic wire list that breaks post-order.
2. Shared external references: `ComponentRef` is the portable cross-language mechanism for referencing an existing external surface component from multiple slots (it never targets an emitted node inside the same tree, preserving collision rule 3(b)).
3. Reference-identity DAG deduplication: in reference-type hosts whose component nodes have distinct object identity (Python, TypeScript objects, non-`const` Dart classes, or reference-boxed node handles in Swift), placing the same node instance in multiple slots, or as both a child and a later root or `dangling_components` entry, allocates one wire ID on first visit (when `preserve_ids` is `false`, the first-encountered root's scope wins), emits the component once, and references that ID in every slot. Pure value-type hosts (such as unboxed Swift structs) have no object identity and treat each value occurrence as a distinct node; languages with compile-time constant canonicalization (such as Dart) must not declare `const` constructors on component nodes if they support identity-based DAG deduplication.

### `ComponentTree` container

`ComponentTree(root, dangling_components, surface_id, catalog_id)` holds an optional primary `root`, an optional ordered sequence of unattached subtrees (`dangling_components`, default empty), and optional originating metadata (`surface_id`, `catalog_id`) that is not consulted during flattening.

1. `tree.flatten()` flattens `root` (when present) followed by `dangling_components` in sequence order in one shared flattening call with `preserve_ids=true` (so reservation, collision checks, and reference-identity DAG deduplication span `root` and `dangling_components` together, and round-tripped wire trees do not double-prefix IDs such as `"root__col"`).
2. The tree's default `scope_prefix` is `root.id` if `root` is present with an explicit `id`, otherwise `"root"`. Anonymous descendants of `root` are auto-allocated under this `scope_prefix` (for example, `"root__text_1"` when `root` is anonymous or has `id="root"`, or `"{root.id}__text_1"` when `root` has another explicit `id`).
3. If `root` is present and anonymous, `ComponentTree` assigns it wire ID `"root"`, which counts as an explicit root ID under collision checking (matching the A2UI surface root convention; note the intentional distinction from `flatten_component_tree(Divider())` producing `"root__divider_1"` and `flatten_component_tree([Divider()])` producing `"root_0"`).
4. Each node in `dangling_components` keeps its explicit `id` verbatim (scoping its anonymous children under `item.id`). An anonymous node in `dangling_components` receives an auto-allocated wire ID under the tree's default `scope_prefix` and also scopes its anonymous children under that `scope_prefix`.
5. When `root` is absent and `dangling_components` is empty, `flatten()` returns `[]`.

---

## Bidirectional wire deserialization

Wire deserialization is the inverse of flattening: it reconstructs a strongly-typed, editable `ComponentTree` from flat wire components or message envelopes so middleware can inspect, mutate, and re-flatten payloads while preserving original wire IDs (`ComponentTree.flatten()` uses `preserve_ids=true`).

### Entry point and accepted inputs

The conceptual entry point is `deserialize(payload, catalogs, root_id, surface_id, catalog_id, strict)` (or an idiomatic `ComponentTree.fromWire(...)` factory), where every parameter after `payload` is optional and versioned facades default `catalogs` to that protocol version's Basic Catalog. Core runtimes expose a version-agnostic variant taking an explicit catalog registry and optional protocol version. Explicit `root_id`, `surface_id`, and `catalog_id` arguments must be non-empty strings when provided.

Accepted `payload` shapes:

1. A JSON string (malformed JSON raises a validation error).
2. A single wire component object or a flat sequence of component objects (an empty sequence returns an empty `ComponentTree`; duplicate component IDs within one flat list raise a validation error).
3. A single A2UI message envelope (plain object or typed `a2ui_core` message model) or a sequence of message envelopes (mixing raw component objects and message envelopes in one sequence raises a validation error):
   1. Reject unsupported v0.8 message envelopes (`beginRendering`, `surfaceUpdate`, `dataModelUpdate`, or `"version": "0.8"` / `"v0.8"`). When a message envelope specifies `version`, it must be a string matching the versioned facade: the v1.0 facade accepts `"1.0"` (and normalized `"v1.0"` where accepted by `a2ui_core`), pre-1.0 accepts `"v0.9"` or `"v0.9.1"`, and any non-string or mismatched `version` raises a validation error. Omitted `version` is tolerated on hand-constructed non-v0.8 objects.
   2. Reject surface-lifecycle and component message envelopes (`createSurface`, `updateComponents`, `deleteSurface`) targeting multiple distinct `surfaceId` values unless `surface_id` is supplied to filter to one surface. Non-component messages (`updateDataModel`, `callRendererFunction`, `agentFunctionResponse`) are ignored without contributing to multi-surface detection.
   3. `createSurface` requires a non-empty `surfaceId`, records `surface_id` and `catalog_id` (resetting prior accumulated components and `catalog_id` for that surface; a non-string or empty string `createSurface.catalogId` such as `""` raises a validation error when present, matching non-empty `@catalogId` and the `catalog_id` argument), and in v1.0 ingests any inline `components` (rejecting duplicate IDs within the same message).
   4. `updateComponents` requires a non-empty `surfaceId` and a `components` sequence, may appear without a preceding `createSurface`, and merges components in sequence order: a later message defining an existing `id` replaces the earlier definition, while duplicate IDs within a single message fail validation.
   5. `deleteSurface` requires a non-empty `surfaceId` and clears accumulated components and `catalog_id` for that surface.
4. Every wire component object must carry a non-empty string `id` and a non-empty string `component`.

### `UnknownComponent` versus `ComponentRef`

Deserialization preserves two orthogonal fallback concepts:

| Type               | In payload? | Represents                                                                                                    | Behavior on `flatten()`                                                               |
| :----------------- | :---------- | :------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------ |
| `UnknownComponent` | Yes         | Wire component with no matching builder type (unknown name, unregistered catalog, or ambiguous unscoped name) | Emits `component`, `id`, and all captured wire properties (including explicit `null`) |
| `ComponentRef`     | No          | Existing surface component referenced only by string ID in a typed child slot                                 | Emits its literal `id` string in the parent slot; never emits a component object      |

`UnknownComponent` requires a non-empty `component` name and never guesses which of its extra string fields are child IDs. Any known components in the payload referenced only by an `UnknownComponent` therefore have zero known incoming references and are preserved as strongly-typed subtrees in `ComponentTree.dangling_components`. `UnknownComponent` is assignable wherever a `Child` is accepted (and as a `ComponentTree` root or dangling subtree), carries an optional `id`, and emits its own `component` and `id` without letting captured extra properties shadow them.

### Multi-catalog resolution

Catalog registries map `(catalog_id, component_name)` pairs (plus any unscoped custom component types) to concrete builder types or decoders:

1. Compute `effective_catalog_id`: in v1.0, read `component["@catalogId"]` (a non-string or empty string raises a validation error), else the `catalog_id` argument, else `createSurface.catalogId`; in pre-1.0, use the `catalog_id` argument, else `createSurface.catalogId`.
2. When `effective_catalog_id` is present: look up strictly within that catalog. If the catalog is unregistered or does not define `component_name`, never fall back to a component with the same name in a different catalog—treat it as unknown (`UnknownComponent` in lenient mode, or raise a validation error when `strict` is `true`).
3. When `effective_catalog_id` is absent: resolve `component_name` across registered catalogs when exactly one distinct builder type matches; zero matches or an ambiguous unscoped name (matching multiple distinct builder types across catalogs) are treated as unknown (`UnknownComponent` when lenient, validation error when `strict` is `true`).
4. Preserve wire `@catalogId` presence on v1.0 deserialization: when a v1.0 wire component omits `"@catalogId"`, the resolved builder node preserves that wire absence (`catalog_id` cleared / `null`) rather than applying the type's default `CATALOG_ID`, so `tree.flatten()` round-trips unstamped wire payloads and aliased or proxy catalog registrations without injecting `"@catalogId"`. Wire components that carry `"@catalogId"` preserve their wire `"@catalogId"` verbatim; newly constructed authored nodes inserted into the tree still self-stamp their default `CATALOG_ID` as usual; `UnknownComponent` preserves its wire properties verbatim.

### Schema-aware slot resolution, DAGs, and cycles

1. Schema-aware resolution: only typed child slots (`Child`, `ChildList`, `DynamicChildList.template`, child slots inside promoted item models such as `TabItem.child`, and custom `Child` fields) resolve wire string IDs. Plain string fields (such as `Text.text`) never resolve as component references even if their value matches a component ID. An empty string `""` in a child slot raises a validation error.
2. Single-pass memoized DFS: traverse every component ID in the payload in input order with an active ancestor set and a memoized resolved map so every component validates at most once and cycles anywhere (including inside disconnected subtrees) fail immediately:
   1. An ID in the active ancestor set raises a validation error naming the cycle path.
   2. An already-resolved ID returns the cached node (including a child already visited earlier in post-order input). In reference-type hosts, returning the cached instance preserves shared object identity so diamond DAGs (nodes referenced from two or more parent slots) deduplicate back to one wire component on `flatten()`. Hosts without reference-type node identity (such as unboxed Swift structs) that want in-tree DAG round-tripping represent component nodes via reference-boxed handles, or reject multi-parent wire DAGs with a validation error rather than cloning duplicate IDs or misusing external `ComponentRef`.
   3. An ID absent from the payload resolves to `ComponentRef(id)`.
3. Track every resolved in-payload child edge in `referenced_ids` to obtain exact schema-aware incoming references across all slot names (`child`, `children`, `trigger`, `content`, `tabs[*].child`, `componentId`, and custom slots).
4. Wire `FunctionCall` deserialization: wire function calls inside `Dynamic*`, `CheckRule.condition`, and `Action.functionCall` deserialize into untyped `FunctionCall` instances preserving `call`, `args`, v1.0 `catalogId`, and pre-1.0 `returnType` verbatim (still enforcing pre-1.0 explicit `returnType` compatibility with the target slot, and leaving catalog function schema validation to `a2ui_core`). No generated `CATALOG_FUNCTIONS` decoder registry is required.

### Root discovery and `dangling_components`

Let `zero_in_degree` be all component IDs in the payload not present in `referenced_ids`, in input order:

1. Empty payload: return `ComponentTree(root=null, dangling_components=[], surface_id, catalog_id)` (raising a validation error if an explicit `root_id` was requested).
2. Primary `root` selection priority: (a) explicit `root_id` (must exist in the payload, else raise a validation error), (b) `"root"` if present in `zero_in_degree`, (c) the sole entry if `zero_in_degree` has length 1 (covering single-subtree updates and `flatten_component_tree` outputs), (d) absent (`null`) when multiple non-`"root"` zero-in-degree roots exist (multi-root incremental patch).
3. All remaining `zero_in_degree` nodes land in `dangling_components` in input order as nested subtrees.

### Lenient versus strict catalog evolution

Deserialization defaults to forward-compatible lenient mode (`strict=false`) without weakening authoring strictness:

| Wire condition                                                         | Authoring | `deserialize(..., strict=false)`                                                                                   | `deserialize(..., strict=true)` |
| :--------------------------------------------------------------------- | :-------- | :----------------------------------------------------------------------------------------------------------------- | :------------------------------ |
| Unknown string enum value                                              | Rejected  | Accepted via open-enum parser mode; preserved verbatim across mutations                                            | Rejected                        |
| Unknown component, unregistered catalog, or ambiguous unscoped name    | N/A       | Deserialized as `UnknownComponent` preserving all wire properties                                                  | Rejected                        |
| Unrecognized extra property on a known component or promoted item      | Rejected  | Captured and preserved across field mutations or copies (such as `copyWith`/spread) and `flatten()` (incl. `null`) | Rejected                        |
| Invalid type, missing required field, bounds error, cycle, or bad JSON | Rejected  | **Always rejected**                                                                                                | **Always rejected**             |

### Round-trip preservation

Calling `tree.flatten()` on a deserialized `ComponentTree` preserves component IDs verbatim (`preserve_ids=true`), component types, all known authored properties, exact v1.0 wire `@catalogId` presence or absence (see item 4 of [Multi-catalog resolution](#multi-catalog-resolution)), required nullable `null` values, leniently parsed unknown enum values, leniently captured extra properties (including explicit `null`), `UnknownComponent` nodes with all wire properties (including explicit `null`), `ComponentRef` targets, `surface_id`, and `catalog_id`, with two intentional normalizations:

1. Optional nullable properties and empty metadata: an explicit `null` on an optional nullable property may omit the wire key in hosts without a tri-state wrapper (see nullability rules below), and an empty `"@metadata": {}` object normalizes to unset `extensions` and is omitted on `flatten()`.
2. Array order: `tree.flatten()` emits deterministic post-order from `root` and `dangling_components`, preserving the ID-keyed component map rather than arbitrary input array order.

---

## Protocol v1.0 types, function calls, and component envelope keys

### Serialization parity with catalog JSON Schemas

1. Omitting unauthored optional defaults: in JSON Schema, `"default"` tells renderers what to assume when a key is absent; writers must not materialize unauthored defaults. Optional properties on generated builders and `a2ui_core` message envelopes must default to unset and be omitted from wire output unless explicitly authored. Explicitly authored values—including values equal to the schema default and falsy values (`false`, `0`, `""`, `[]`)—must be emitted. Generated code should preserve schema defaults in doc comments or runtime schema metadata.
2. Nullability rules:
   1. Required nullable properties (schema `required` plus `type: [..., "null"]`, a `{"type": "null"}` union branch, or `null` in `enum`) must accept `null` and serialize explicitly as `"<key>": null`.
   2. Optional non-nullable properties omit their wire key when unauthored (including `undefined` in TypeScript, or `nil`/`null` default optional parameters in Swift and Dart) and reject explicit JSON `null` during wire deserialization.
   3. Optional nullable properties omit their wire key when unauthored. In languages that distinguish absent from explicit `null` (such as TypeScript `undefined` vs `null`), explicit `null` serializes as `"<key>": null`; in languages whose optional parameters conflate absence and `null` (Python `Optional[T] = None`, Swift `T? = nil`, Dart `T?`), omitting the key on `null` is acceptable unless the SDK adds a tri-state wrapper.
3. Unknown properties: passing undeclared properties when authoring components or promoted item models is forbidden (lenient wire deserialization preserves unrecognized properties as specified above).
4. Verbatim data paths: `DataBinding` (`{"@path": "..."}`) and `DynamicChildList.path` preserve paths verbatim. A leading `/` is absolute from the data model root, a path without leading `/` is relative to the enclosing `DynamicChildList` scope, and `""` addresses the current scope per RFC 6901.

### Strict primitives, bounds, and `Dynamic*` types

1. No cross-kind primitive coercion: `Dynamic*` types enforce strict primitive matching (`DynamicString` rejects numbers and booleans; `DynamicNumber` rejects booleans and strings; `DynamicBoolean` rejects `0`, `1`, and strings; `DynamicStringList` rejects bare strings and non-string items).
2. Numbers and bounds: reject non-finite floats (`NaN`, `Infinity`, `-Infinity`). Schema `"type": "integer"` requires integral values (statically via host integer types where distinct, or via runtime `isInteger` checks in JavaScript/TypeScript); `"type": "number"` accepts integers and floats. Enforce `minimum`/`maximum` on numeric literals and `minItems`/`maxItems` on array literals on component and promoted item-model properties (bounds do not apply to `DataBinding` or `FunctionCall` expressions inside `Dynamic*` slots; SDKs may also enforce parameter bounds on generated functions). Schema-level conditional `anyOf` required-key groups (such as `Length`/`Numeric` requiring `min` or `max`) and JSON Schema string `format` keywords (`uri`, `date-time`) are validated by `a2ui_core` rather than required in builders.
3. Enums: string enums follow Decision 4; integer and boolean enums stay strictly closed; float enums may widen to a numeric type in host languages that forbid float literals (such as Python PEP 586).
4. Literal objects in `DynamicValue`: matching [`specification/v1_0/json/common_types.json`](../../specification/v1_0/json/common_types.json), a literal object branch inside `DynamicValue` rejects top-level keys matching `^@([^@]|$)` (bare `"@"` and single-`@`-prefixed keys such as `"@path"` and `"@call"`), permits `"@@"`-escaped keys, and rejects JSON `null` as a `DynamicValue` itself. In structurally typed languages (such as TypeScript), the literal-object type must explicitly forbid builder and function-call brand tags (for example, `readonly [BRAND]?: never`) so branded `VoidFunctionCall`, `DataBinding`, or component nodes cannot satisfy a generic record index signature.

### Return-typed catalog function calls

Every catalog function declares one of eight `returnType` kinds: `string`, `number`, `boolean`, `validationResult`, `array`, `object`, `any`, or `void`. Declared return kinds are builder type/validation metadata and are never serialized onto the wire (v1.0 wire `FunctionCall` has no `returnType` key).

To keep the type hierarchy sound across nominal, structural, and gradual type systems without a subtyping paradox (`VoidFunctionCall <: FunctionCall <: DynamicString`), separate three conceptual roles:

1. Any-return top type: accepts every function call, including `void`. Used only by `Action.functionCall`.
2. Return-typed categories: `string`, `number`, `boolean`, `validationResult` (assignable wherever `boolean` is expected, because v1.0 renderers coerce `ValidationResult` to its `valid` boolean), `array`, `object`, `any` (assignable to every dynamic slot), and `void` (side-effect actions only; excluded from value-producing slots).
3. Untyped escape-hatch `FunctionCall`: constructs calls to arbitrary or runtime-registered functions not generated by `a2ui_cli`, and is assignable to every dynamic slot and `Action.functionCall`. In sound nominal or structurally typed languages (Dart, Swift, TypeScript), the untyped escape hatch must be a sibling of typed calls (for example, implementing all return capability interfaces or carrying a dedicated brand), not a superclass of `VoidFunctionCall` or `NumberFunctionCall`. In structurally typed languages (TypeScript), brand function call types with a non-serializing tag so return kinds do not collapse into each other.

| Slot or model field              | Accepted values (static and validation)                                                                                                                                                         | Rejected function return kinds                                      |
| :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| `DynamicString`                  | `string`, `DataBinding`, `string` / `any` / untyped `FunctionCall`                                                                                                                              | `number`, `boolean`, `validationResult`, `array`, `object`, `void`  |
| `DynamicNumber`                  | finite `number`, `DataBinding`, `number` / `any` / untyped `FunctionCall`                                                                                                                       | `string`, `boolean`, `validationResult`, `array`, `object`, `void`  |
| `DynamicBoolean`                 | `boolean`, `DataBinding`, `boolean` / `validationResult` / `any` / untyped `FunctionCall`                                                                                                       | `string`, `number`, `array`, `object`, `void`                       |
| `DynamicStringList`              | `sequence<string>`, `DataBinding`, `array` / `any` / untyped `FunctionCall`                                                                                                                     | `string`, `number`, `boolean`, `validationResult`, `object`, `void` |
| `DynamicValue`                   | literal (`string`, finite `number`, `boolean`, `array`, literal object), `DataBinding`, any non-`void` or untyped `FunctionCall`                                                                | `void`                                                              |
| `CheckRule.condition`            | `DataBinding`, `boolean` / `validationResult` / `any` / untyped `FunctionCall` (literal booleans rejected; `CheckRule.message` is optional)                                                     | `string`, `number`, `array`, `object`, `void`                       |
| `AccessibilityAttributes`        | `label`: `DynamicString`; `description`: `DynamicString`; `hidden`: `DynamicBoolean`; `live`: closed enum (`"off" \| "polite" \| "assertive"`)                                                  | Per-field `Dynamic*` rules                                          |
| `ActionEvent`                    | `name`: `string`; `userMessage`: `DynamicString`; `context`: `map<string, DynamicValue>`                                                                                                        | Per-field rules (`void` rejected in `context`)                      |
| `Action.functionCall`            | Any `FunctionCall` (including `void`)                                                                                                                                                           | None                                                                |
| Typed catalog function arguments | Each flat parameter enforces its declared schema type (including nested `Dynamic*` return kinds); unconstrained parameters (`{}`, such as `Required.value`) accept any `DynamicValue` or `null` | Per-parameter rules                                                 |

Function serialization rules:

1. Generated catalog functions take flat named arguments and serialize them under `"args": {...}` (omitting unauthored optional arguments). When no arguments are supplied, a generated catalog function emits `"args": {}` if its schema requires `"args"` and omits `"args"` when optional. Untyped `FunctionCall` omits `"args"` when unauthored and emits `"args": {}` if explicitly authored as `{}`.
2. The protocol system function `@index` (`specification/v1_0/json/common_types.json#/$defs/IndexSystemFunction`) lives in the protocol schema rather than inside catalogs; callers invoke it through untyped `FunctionCall` (with `@call: "@index"`) or an optional hand-written `Index` helper in the v1.0 builder runtime.

### Catalog ID self-stamping, component envelope keys, and authoring models

1. Self-stamping (provenance exception to default omission): when a catalog schema defines a non-empty `catalogId`, generated v1.0 components stamp `"@catalogId": "<CATALOG_ID>"` and generated v1.0 non-system catalog functions stamp `"catalogId": "<CATALOG_ID>"` on the wire by default. `UnknownComponent`, untyped `FunctionCall`, `@`-prefixed system functions, and catalogs with an empty `catalogId` do not self-stamp.
2. Per-instance `catalog_id` opt-out and override:

   | Authored `catalog_id`                         | On the wire                                                                                                                                                                                                    |
   | :-------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Omitted (including `undefined` in TypeScript) | The type's default `CATALOG_ID`                                                                                                                                                                                |
   | Explicitly cleared (`null` / `None`)          | Key (`@catalogId` / `catalogId`) omitted, never `null` (explicit exception to optional-nullable `null` emission; v1.0 wire deserialization uses this cleared state when a wire component omits `"@catalogId"`) |
   | Non-empty string                              | That string                                                                                                                                                                                                    |
   | `""`                                          | Validation error                                                                                                                                                                                               |

3. Hand-written custom v1.0 types: custom v1.0 components and functions can bind a type-level default `catalogId` idiomatically (via base class, protocol extension, or factory) while preserving per-instance opt-out and override. Custom types without a bound default do not self-stamp.
4. Component envelope keys and extensions: authoring properties `catalog_id`, `accessibility`, `checks` (on checkable components), and `extensions` serialize strictly to `@catalogId`, `@accessibility`, `@checks`, and `@metadata: {"extensions": {...}}`. Every extension key must match the UAX #31 Unicode identifier pattern (`^[\p{XID_Start}_][\p{XID_Continue}]*$`) before serialization. If a catalog component declares its own bare property named `catalogId`, `accessibility`, `metadata`, `extensions`, or `checks`, codegen disambiguates the host field name and serializes it to the bare wire key without colliding with the `@`-prefixed component envelope key. During deserialization, accept an empty `"@metadata": {}` object as unset `extensions`.
5. `DynamicChildList(path, template)`: flattens `template` as a sibling component and serializes as `{"path": "<path>", "componentId": "<template_id>"}`.
6. `Action`: represents a mutually exclusive choice between `event: ActionEvent` (`{"event": ...}`) and `functionCall` (`{"functionCall": ...}`). In structurally typed unions (such as TypeScript), each branch excludes the opposite key (`functionCall?: never` / `event?: never`) so values containing both keys fail static checks.

### Pre-1.0 (v0.9 and v0.9.1) deltas

SDKs that also ship a pre-1.0 builder package apply eight deltas relative to v1.0:

1. Wire keys use bare `path`, `call`, `accessibility`, and `checks`; there is no `@metadata` component envelope key or `extensions` field and no `catalogId` field on components or `FunctionCall` (so pre-1.0 never self-stamps).
2. `AccessibilityAttributes` has only `label` and `description` (no `hidden` or `live`).
3. `ActionEvent` has only `name` and `context` (no `userMessage`).
4. Protocol system function `@index` does not exist.
5. `ValidationResult` does not exist: validation functions map to boolean-returning calls, and pre-1.0 facades do not export a validation-result function type.
6. `CheckRule.condition` accepts `DynamicBoolean` (including literal booleans), and `CheckRule.message` is required.
7. `DynamicValue` has no literal-object branch.
8. Wire `FunctionCall` carries an optional `returnType` key: unauthored `returnType` stays omitted on the wire; an explicit `returnType` that contradicts the target slot (including explicit `"any"` in a typed `Dynamic*` slot) or contradicts a typed function's declared return kind raises a validation error.

---

## Catalog code generator contract (`dart/a2ui_cli`)

[`dart/a2ui_cli`](../../dart/a2ui_cli/) is the shared cross-language code generator for catalog builders. Its [`CatalogAnalyzer`](../../dart/a2ui_cli/lib/src/analyzer/catalog_analyzer.dart) must parse catalog JSON Schemas into a language-agnostic `AnalysedCatalog` IR resolving canonical `$ref` types, `allOf` bounds, `oneOf`/`anyOf` branches (without adding `FunctionCall` to `DataBinding`-only unions such as `Icon.name`), nullability, inline object models, and function `returnKind`. Each target language adds an emitter under `dart/a2ui_cli/lib/src/emitters/<lang>/` meeting six requirements:

1. Generated header and isolation: stamp every generated file with a generated-file header naming the catalog ID and `a2ui_cli`, keep generated output(s) (single-file or multi-file per host conventions) separate from hand-written runtime code, and never edit generated outputs by hand.
2. Exports and metadata: export `CATALOG_ID` (string constant), all generated enums, promoted inline item models (`TabItem`, `ChoicePickerOption`, `IconNameSvgPath`), component types, return-typed function types, a catalog component lookup registry (or decoder table) keyed by wire component name for multi-catalog deserialization, and the versioned builder runtime facade (including `UnknownComponent` and `deserialize` where catalog modules re-export the runtime vocabulary).
3. Identifier sanitization: sanitize names colliding with host keywords, standard-library prelude types (such as `List` in Dart), enum member keywords (such as `"default"` in `Button.variant`), base-model members, and v1.0 component envelope keys or function keys (`catalogId`, `accessibility`, `metadata`, `extensions`, `checks`, `call`, `args`), while always emitting the exact catalog wire string. Strip leading `@` if emitting a system function type name while keeping the literal `"@..."` wire call name.
4. Optional defaults and bounds: emit optional schema defaults as unset/absent with schema defaults recorded in doc comments or runtime schema metadata; emit literal numeric and array bounds where supported.
5. Return-typed functions and v1.0 self-stamping: map all eight `A2uiReturnType` variants to their return-typed host representations (mapping `validationResult` to boolean on pre-1.0), and bind `CATALOG_ID` on v1.0 components and non-system functions when `catalogId` is non-empty.
6. Regeneration freshness: running `dart/a2ui_cli` against [`catalogs/basic/v1/catalog.json`](../../catalogs/basic/v1/catalog.json) (and [`catalogs/basic/v0_9_1/catalog.json`](../../catalogs/basic/v0_9_1/catalog.json) for pre-1.0) must produce output byte-for-byte identical to the committed generated file(s).

---

## Conformance, testing, and rollout

### Cross-language golden suite

Positive authoring and flattening cases live in [`conformance/agent/builder/builder.yaml`](../../conformance/agent/builder/builder.yaml) with goldens in [`conformance/agent/builder/golden/`](../../conformance/agent/builder/golden/) (see [`builder_suite.py`](../../python/a2ui_agent/tests/conformance/builder_suite.py)). Every conformance runner must verify three checks per case:

1. Golden equality: serialized message envelope lists match the golden JSON structurally. Both pre-1.0 and v1.0 goldens omit unauthored schema defaults, and v1.0 goldens include `@catalogId` self-stamping on generated components. `{call: ...}` AST entries in `builder.yaml` (such as under `functionCall` and `condition`) construct untyped `FunctionCall` instances, so they do not self-stamp `catalogId`.
2. `a2ui_core` schema and integrity validation: output passes `a2ui_core` validation, honoring per-case `validation:` relaxations (`allow_missing_root`, `allow_orphan_components`, `allow_dangling_references`) and pre-seeding the surface catalog on update-only cases.
3. Deserialization round-trip: deserializing each golden message envelope list and calling `tree.flatten()` reproduces the golden component map structurally (including exact wire `@catalogId` presence or absence on v1.0 components) while preserving `surface_id` and `catalog_id`.

### Local unit test coverage

Because the golden suite tests only valid positive trees, each SDK must maintain local unit tests (see [`test_pydantic_builders.py`](../../python/a2ui_agent/tests/test_pydantic_builders.py), [`test_pydantic_builders_v1_0.py`](../../python/a2ui_agent/tests/test_pydantic_builders_v1_0.py), and [`codegen_test.dart`](../../dart/a2ui_cli/test/codegen_test.dart)) covering the areas below. Where a compiled host type system enforces a rule statically (such as unknown properties, wrong primitive types, invalid `Action` unions, or mismatched function return types), verify via compile-time or static-type tests rather than unreachable runtime authoring tests.

| Verification area                              | Required checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| :--------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type strictness and bounds                     | Unknown properties, closed enums, non-coercing `Dynamic*` primitives, non-integral floats on integer properties (e.g. `1.5`), non-finite floats (`NaN`/`Infinity`), `minimum`/`maximum`/`minItems`/`maxItems`, `LiteralObject` `^@([^@]\|$)` keys, `Action` mutual exclusion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Defaults and nullability                       | Unauthored optional defaults omitted (including falsy `false`/`0` and renamed or component envelope keys); explicit values emitted; required nullable `null` emits JSON `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Flattening, IDs, and `ComponentTree`           | Two-pass reservation, `root_id` override (ignored `root.id`; same-type descendant starts at `_1`), multi-root `root_<n>` shifting, duplicate explicit ID and external (`reserved_ids`/`ComponentRef`) collision errors, empty-ID rejection, cycle rejection (reference hosts), identity DAG deduplication (reference hosts), `ComponentTree` empty/dangling/verbatim-ID behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Deserialization and round-tripping             | Message envelope ingestion (JSON string, flat list, single/multi-message `createSurface`/`updateComponents`/`deleteSurface`, non-component message skipping without multi-surface conflicts, empty `createSurface.catalogId` rejection, version matching/mismatch, v0.8 rejection, multi-surface filter), multi-catalog `@catalogId` disambiguation, cross-catalog isolation, and unstamped v1.0 `@catalogId` absence round-trip, wire `FunctionCall` deserialization (including pre-1.0 `returnType` slot checks), schema-aware slots (`Modal`, `Tabs`, `DynamicChildList`, custom `Child`, non-slot string immunity), diamond DAG identity (or multi-parent rejection on pure value-type hosts), direct/indirect/disconnected cycle rejection, `UnknownComponent` vs `ComponentRef`, root/dangling discovery, lenient vs `strict=true` (open enums, extra fields surviving mutation and `flatten()`, malformed known fields always failing), mutation + anonymous insertion + `a2ui_core` validation |
| Return-typed function calls                    | Static (and, where applicable, runtime) assignability across the full slot table (including `VoidFunctionCall` rejection in `DynamicValue`, v1.0 `ValidationResult` in `DynamicBoolean`/`CheckRule`, untyped `FunctionCall`, and pre-1.0 explicit `returnType` conflicts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| v1.0 self-stamping and component envelope keys | Default `@catalogId`/`catalogId` emission, per-instance opt-out (omitted, not `null`) and override (rejecting `""`), custom-type default binding, no stamping on `UnknownComponent`/system/empty/pre-1.0 types, `@`-prefixed component envelope keys, custom bare property disambiguation, UAX #31 extension keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Codegen parity and freshness                   | CLI analyzer/emitter coverage of all eight return kinds, `allOf` bounds, nullable branch bounds, non-string enums, keyword/prelude sanitization, `CATALOG_ID`, lookup registry/decoders, and byte-for-byte regeneration check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Rollout checklist

1. Audit `a2ui_core` message envelopes and shared models for unauthored-default omission and finalize the four host-language design decisions.
2. Implement the core flattening and deserialization runtime (`ComponentRef`, `UnknownComponent`, `flatten_component_tree`, `ComponentTree`, and multi-catalog `deserialize` with schema-aware slot resolution, cycle/DAG handling, and lenient/strict catalog evolution).
3. Implement the v1.0 protocol layer (and v0.9/v0.9.1 if supported) with strict `Dynamic*` types, return-typed function calls, self-stamping, component envelope keys, and versioned `deserialize` facades.
4. Add the language emitter under `dart/a2ui_cli/lib/src/emitters/<lang>/`, generate the basic catalog (including its component lookup registry/decoders), and verify byte-for-byte regeneration freshness.
5. Pass `conformance/agent/builder/builder.yaml` (flattening and deserialization round-trip), the local unit test matrix, and `python3 blueprints/validate_blueprints.py` after updating the codebase blueprint.
