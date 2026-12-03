# A2UI macros (`MacroExpander`)

Macros let developers expose high-level, domain-specific UI components to language models while lowering them to standard A2UI primitive components on the server before sending messages to the renderer.

Rather than binding to one syntax or inference format, macros work as a catalog and message transformer through [`MacroExpander`](expander.py).

## Overview

When models author raw A2UI component trees directly, recurring UI patterns can take many lines of nested components, bindings, and actions. With [`@macro`](macro.py), a Python function defines a reusable composite component once:

1. At prompt time, `MacroExpander` exposes JSON Schema definitions for registered macros so inference formats (`ExpressFormat`, `DirectJsonFormat`, `ElementalFormat`) can include them in prompts and validate model output.
2. At transport time, `await MacroExpander.transform_to_transport(...)` purely and asynchronously expands macro invocations in outbound messages (`createSurface`, `updateComponents`, `surfaceUpdate`) into flat primitive component lists. The client renderer only needs to know the underlying primitive catalogs.

## Defining macros with `@macro`

The `@macro` decorator inspects a function's type annotations and docstring to synthesize a catalog component schema and coerce incoming wire arguments into typed builder objects. Every macro must return a single root `ComponentBuilderNode` tree.

```python
from a2ui.builder.v1_0 import Action, Button, Card, Column, DynamicString, Text
from a2ui.transformers.macros import macro


@macro
def ProductCard(
    title: DynamicString,
    price: str,
    on_buy: Action,
    in_stock: bool = True,
) -> Card:
    """Renders a product showcase card.

    Args:
        title: Display name of the product.
        price: Formatted price string.
        on_buy: Action triggered when the user clicks buy.
        in_stock: Whether the item is available for purchase.
    """
    return Card(
        child=Column(
            children=[
                Text(text=title, variant="body"),
                Text(text=price, variant="caption"),
                Button(
                    child=Text(text="Buy Now" if in_stock else "Out of Stock"),
                    action=on_buy,
                    variant="primary",
                ),
            ]
        )
    )
```

Both `a2ui.builder.v1_0` and `a2ui.builder.v0_9` are supported. Each macro and `MacroExpander` targets one protocol family (`1.0` or `0.9`); mixing v0.9 and v1.0 types, catalogs, or returned builder nodes raises `A2uiValidationError`. In v1.0, macro names must be valid UAX #31 identifiers and cannot use the reserved name `Surface`.

When a standalone v1.0 macro uses only version-neutral annotations (such as `str`, `int`, or `Child`), pass `protocol_version="1.0"` to `MacroExpander(...)`. Without v1.0 builder types or `protocol_version="1.0"`, `to_catalog()` defaults to `"0.9.1"`.

### Parameter type mapping

`@macro` maps Python type annotations to A2UI JSON Schema definitions and coerces incoming model arguments before calling the Python function:

| Python annotation                                                                                      | Synthesized JSON Schema                                                        | Runtime coercion                                                                                                                                                                                |
| :----------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `str`, `int`, `float`, `bool`                                                                          | `string`, `integer`, `number`, `boolean`                                       | Passed through as primitives (dict bindings rejected).                                                                                                                                          |
| `Literal[...]` or `Enum`                                                                               | `enum` schema (with inferred JSON Schema type)                                 | Validated against declared values (invalid values and bool-as-int are rejected); `Enum` and `Literal[EnumMember, ...]` wire values are coerced into `Enum` members.                             |
| `Child`, `ComponentBuilderNode`, or component subclass                                                 | `common_types.json#/$defs/Child` (v1.0) or `ComponentId` (v0.9)                | Component ID string coerced to `ComponentRef(id=...)`.                                                                                                                                          |
| `ChildList`, `DynamicChildList`, or `Sequence[Child]`                                                  | `common_types.json#/$defs/ChildList`                                           | ID lists coerced to `list[ComponentRef]`; `{"path": ..., "componentId": ...}` coerced to `DynamicChildList` when typed as `ChildList` or `DynamicChildList`.                                    |
| `Action`                                                                                               | `common_types.json#/$defs/Action`                                              | Coerces `"event_name"`, `{"event": "name", ...}`, `{"name": ..., "userMessage": ..., "context": ...}`, `{"@call": ...}` (v1.0) / `{"call": ...}` (v0.9), and full `Action` dicts into `Action`. |
| `DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicStringList`, `DataBinding`, `FunctionCall` | Corresponding `common_types.json#/$defs/...` ref                               | Coerces `{"@path": "/..."}` and `{"@call": "...", "args": ...}` in v1.0 (`{"path": "/..."}` and `{"call": "...", "args": ...}` in v0.9) into `DataBinding` and `FunctionCall`.                  |
| `DynamicValue`                                                                                         | `common_types.json#/$defs/DynamicValue`                                        | Coerces `@path` / `@call` in v1.0 (`path` / `call` in v0.9); in v1.0, plain `{"path": ...}` and `{"call": ...}` maps remain untouched as `LiteralObject` values.                                |
| `CheckRule` or `Sequence[CheckRule]`                                                                   | `common_types.json#/$defs/CheckRule` (or array)                                | Coerced to `CheckRule` instances.                                                                                                                                                               |
| `AccessibilityAttributes`                                                                              | `common_types.json#/$defs/AccessibilityAttributes`                             | Coerced to `AccessibilityAttributes` when declared on the macro signature; otherwise merged onto the expanded root component (see [Envelope fields](#envelope-fields-on-macro-instances)).      |
| `Extensions` (v1.0)                                                                                    | `common_types.json#/$defs/Extensions`                                          | Passed through as an extension map without directive coercion.                                                                                                                                  |
| `dict[str, V]` or `Mapping[str, V]`                                                                    | `object` (with `additionalProperties` schema when `V` is not `Any`)            | Recursively coerces dictionary values against `V` when `V` is not `Any`.                                                                                                                        |
| Catalog sub-models (`TabItem`, `ChoicePickerOption`, `IconNameSvgPath`, `ActionEvent`, `BaseModel`)    | Object schema from `model_fields` (or `array` when wrapped in `Sequence[...]`) | Nested wire fields (`Child` IDs, `@path`, `@call`, and aliases) are coerced before validating the Pydantic model.                                                                               |
| Non-canonical unions (`Literal[...] \| DataBinding`, `IconName \| IconNameSvgPath`)                    | `anyOf` across deduplicated member schemas                                     | Coerced against matching union branches.                                                                                                                                                        |

### Envelope fields on macro instances

A macro instance component can carry the component envelope fields `accessibility`, `checks`, and (from v1.0) `metadata`. `transform_to_transport` does not pass them to the macro function. Instead it merges them onto the expanded root component: `accessibility` and `metadata` merge with any value the root already has (including `metadata.extensions`), and `checks` are appended to the root's checks.

From v1.0, these keys carry an `@` prefix on the wire (`@accessibility`, `@checks`, `@metadata`, `@catalogId`), and the expanded root receives the `@` keys. For payloads written before the prefix, the expander also reads the bare keys, unless the macro declares a parameter of that name; a declared bare name is an ordinary macro argument, and only the `@` key is the envelope field. In v0.9, `accessibility` and `checks` stay bare, and `metadata` is dropped.

The instance's `catalogId` (`@catalogId` in v1.0) selects the macro catalog and is not copied onto the expanded root. Generated v1.0 builder components and non-system catalog functions self-stamp their own `@catalogId` / `catalogId` directly when flattened.

### Docstring and `Annotated` parameter descriptions

`@macro` reads Google-style (`Args:`), Sphinx-style (`:param name: description`), and `typing.Annotated` descriptions (`Annotated[str, Field(description="...")]` or `Annotated[str, "..."]`). An `Annotated` description takes precedence over docstring text, and undocumented parameters omit `description` from the generated schema.

## Integrating with inference formats

### Recommended: `A2uiGenerator` and `A2uiRequestProcessor`

Pass `MacroExpander` (alongside optional catalog/message transformers) directly into `A2uiGenerator(transformers=[...])` or `A2uiRequestProcessor(transformers=[...])`. The processor handles catalog transformation, prompt generation, inference validation, async macro lowering (`await processor.process_response(...)` / `processor.create_stream(...)`), and transactional transport validation automatically:

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.processor import A2uiGenerator, CatalogConfig
from a2ui.transformers.macros import MacroExpander

expander = MacroExpander([ProductCard])
generator = A2uiGenerator(
    catalogs=[CatalogConfig(BasicCatalog("1.0"))],
    transformers=[expander],
)
processor = generator.create_processor(renderer_capabilities)
parts = await processor.process_response(llm_output)
```

### Mixable catalogs in v1.0 (`transform_catalogs` and sidecar catalogs)

In A2UI v1.0, a surface can mix components from multiple catalogs by tagging each component with its `@catalogId`. Pass your transport catalogs through `expander.transform_catalogs([...])`. In v1.0, `transform_catalogs` appends the standalone macro sidecar catalog (and rejects any transport catalog whose `catalog_id` collides with `expander.macro_catalog_id`); in v0.9, it augments the single catalog in place.

Generated v1.0 builder components (`a2ui.builder.v1_0.Card`, `Text`, `Button`, etc.) and non-system catalog functions (`FormatString`, `Required`, etc.) automatically self-stamp their owning `@catalogId` / `catalogId`. For custom catalogs, pass `catalog_id=...` when subclassing `ComponentBuilderNode` to stamp that catalog URI across a family of builder classes. When `createSurface.catalogId` names the macro sidecar catalog, `transform_to_transport` strips it to produce a defaultless v1.0 surface where every lowered primitive already carries its own explicit `@catalogId`.

```python
from typing import Literal

from a2ui.builder.v1_0 import (
    Action,
    Card,
    ChildList,
    ComponentBuilderNode,
    DynamicString,
    Text,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.inference_formats.express import ExpressFormat
from a2ui.parser import A2uiPart
from a2ui.transformers.macros import MacroExpander, macro

FOO_CID = "https://example.com/catalogs/foo/v1/catalog.json"
BAR_CID = "https://example.com/catalogs/bar/v1/catalog.json"


class FooCatalogNode(ComponentBuilderNode, catalog_id=FOO_CID):
    pass


class BarCatalogNode(ComponentBuilderNode, catalog_id=BAR_CID):
    pass


class FooPanel(FooCatalogNode):
    component: Literal["FooPanel"] = "FooPanel"
    children: ChildList


class FooHeader(FooCatalogNode):
    component: Literal["FooHeader"] = "FooHeader"
    title: DynamicString


class BarAction(BarCatalogNode):
    component: Literal["BarAction"] = "BarAction"
    label: str
    action: Action


@macro
def BazMacro(
    title: DynamicString,
    subtitle: str,
    cta_label: str,
    on_cta: Action,
) -> Card:
    """Combines BasicCatalog, FooCatalog, and BarCatalog components."""
    return Card(
        child=FooPanel(
            children=[
                FooHeader(title=title),
                Text(text=subtitle, variant="caption"),
                BarAction(label=cta_label, action=on_cta),
            ]
        )
    )


# 1. Transform transport catalogs into inference catalogs (appends macro sidecar)
basic_catalog = BasicCatalog("1.0")
expander = MacroExpander([BazMacro])
inference_catalogs = expander.transform_catalogs(
    [basic_catalog, foo_catalog, bar_catalog]
)

# 2. Build the inference format with the resulting catalogs
fmt = ExpressFormat(catalogs=inference_catalogs, surface_id="main")
system_prompt = fmt.prompt_generator.generate()

# 3. Parse and validate model output against the inference catalogs
parts = fmt.create_parser().parse_response(llm_output)

# 4. Lower macro components into Basic, Foo, and Bar primitives for the renderer
transport_messages = [
    msg
    for part in parts
    if isinstance(part, A2uiPart)
    for msg in await expander.transform_to_transport(part.a2ui)
]
```

When `fmt` receives multiple v1.0 catalogs, unique component names (`FooHeader`, `BarAction`, `BazMacro`) resolve to their owning `catalogId` without `catalogId=` at every call site in the DSL. After `transform_to_transport`, `BazMacro` is replaced by `Card` and `Text` (self-stamped with `basic_catalog.catalog_id`), `FooPanel` and `FooHeader` (`FOO_CID`), and `BarAction` (`BAR_CID`), so the client renderer only needs `basic_catalog`, `foo_catalog`, and `bar_catalog`.

When chaining multiple sidecar `MacroExpander` instances across the same message stream, pass a distinct `catalog_id` to each expander so their sidecar catalogs do not share the default `macros` identifier.

### v0.9 single-catalog surfaces (`transform_to_inference_catalog`)

In A2UI v0.9 (where a surface binds a single catalog), augment that base catalog directly in place with `transform_to_inference_catalog` (in v1.0, always use `transform_catalogs` above so macros live in their own sidecar catalog):

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.inference_formats.express import ExpressFormat
from a2ui.parser import A2uiPart
from a2ui.transformers.macros import MacroExpander

base_catalog = BasicCatalog("0.9.1")
# ProductCard here is written with `a2ui.builder.v0_9` builders.
expander = MacroExpander([ProductCard])
inference_catalog = expander.transform_to_inference_catalog(base_catalog)

fmt = ExpressFormat([inference_catalog], surface_id="main")
system_prompt = fmt.prompt_generator.generate()

parts = fmt.create_parser().parse_response(llm_output)
transport_messages = [
    msg
    for part in parts
    if isinstance(part, A2uiPart)
    for msg in await expander.transform_to_transport(part.a2ui)
]
```

### Streaming with a scoped expander

`processor.create_stream()` lowers each streamed batch on its own, and `MacroExpander` only reads `createSurface.catalogId` from the batch it lowers. A scoped `MacroExpander(catalog_id=...)` that relies on the surface's `catalogId` (rather than a per-component `@catalogId`, which v1.0 Express and Direct JSON write for every macro) can therefore miss macros in batches after the one holding `createSurface`. Prefer an unscoped expander when streaming, or use `process_response`.

### Component-to-catalog resolution

`MacroExpander` is pure and stateless across calls. During `await transform_to_transport(...)`, it determines whether a component invokes a registered macro as follows:

1. In v1.0:
   - An explicit non-empty catalog ID on the component takes precedence: `@catalogId` is read first, and a legacy bare `catalogId` is read only when the macro declares no parameter of that name (`null` behaves like omitting it, while an empty string or non-string logs a warning and leaves the component unexpanded).
   - A component with an explicit `@catalogId` expands if and only if `@catalogId == expander.macro_catalog_id`.
   - At `depth > 0` (nested inside another macro's output), unannotated components matching a registered macro name expand recursively (catching cycles via `max_depth`); self-stamping v1.0 primitive builders carry their own `@catalogId` and are never mistaken for macros.
   - At `depth == 0`, an unannotated component expands if a `createSurface` in the same batch set `catalogId == expander.macro_catalog_id` (which `MacroExpander` strips to produce a defaultless v1.0 surface), or if no `createSurface` for that surface appears in the batch and `expander.catalog_id is None` (unscoped expander).
2. In v0.9, builders and components do not carry `@catalogId`, so macros must use names distinct from the base primitives they emit. An unscoped `MacroExpander` expands all registered macro names; a scoped `MacroExpander(catalog_id=...)` expands at `depth == 0` only when a `createSurface` in the same batch sets `catalogId == expander.catalog_id` (and expands nested macro outputs at `depth > 0`).

### Filtering base primitives and functions (`ComponentPruningTransformer`, `FunctionPruningTransformer`)

By default, all base catalog components and functions remain visible to the model alongside your macros. To prune or hide base catalogs on the inference side without modifying transport validation, place `ComponentPruningTransformer` and/or `FunctionPruningTransformer` (optionally scoped with `catalog_id=...`) before `MacroExpander` in `A2uiRequestProcessor(transformers=...)`:

```python
from a2ui.catalog_transformers import (
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.processor import A2uiRequestProcessor

basic = BasicCatalog("1.0")

# Expose macros plus Button only (keeping basic catalog functions):
processor = A2uiRequestProcessor(
    catalogs=[basic],
    transformers=[
        ComponentPruningTransformer(["Button"], catalog_id=basic.catalog_id),
        MacroExpander([ProductCard]),
    ],
)

# Expose only macros (zero base components and zero base functions):
processor = A2uiRequestProcessor(
    catalogs=[basic],
    transformers=[
        ComponentPruningTransformer([], catalog_id=basic.catalog_id),
        FunctionPruningTransformer([], catalog_id=basic.catalog_id),
        MacroExpander([ProductCard]),
    ],
)
```

At the end of `TransformerPipeline.transform_catalogs`, any inference catalog pruned down to zero components and zero catalog-declared functions is dropped automatically, keeping prompts and skills focused solely on the remaining catalogs. Note that pruning for macro hiding belongs in `A2uiRequestProcessor(transformers=...)` rather than `CatalogConfig(transformers=...)`, because `CatalogConfig` mutates the transport catalog used to validate expanded macro output.

### Error handling (`on_error`)

By default (`on_error="raise"`), if a macro fails argument coercion or raises a runtime exception during `await transform_to_transport(...)`, `MacroExpander` raises `A2uiValidationError` immediately so agent validation and retry loops can recover cleanly. Pass `on_error="passthrough"` to log the error and retain the unexpanded component instead:

```python
expander = MacroExpander([ProductCard], on_error="passthrough")
```

Structural errors (`A2uiRecursionError`, `A2uiCatalogError`, and protocol-version or reserved-name `A2uiValidationError`) always raise regardless of `on_error`.

### Inspecting and expanding individual macros

`MacroExpander` also exposes public inspection and direct-expansion helpers for tooling and tests:

- `expander.macro_names`: tuple of registered macro names in registration order.
- `expander.has_macro(name)`: returns whether `name` is registered.
- `await expander.expand_macro(name, args, *, instance_id=None, protocol_version=None)`: asynchronously expands a single registered sync or async macro (and any nested macros it emits) into flat component dicts, raising `A2uiValidationError` on unknown macros, protocol mismatches, argument coercion errors, or runtime failures.

### Stateless sharing across sessions

`MacroExpander` holds no mutable per-session or per-surface state, so a single configured instance can be safely shared across concurrent requests, agents, and tenants without cloning or passing surface maps on each call.

### Async and parallel macros

Macros that perform I/O (such as hydrating an entity identifier into live API metadata, pricing, or media URLs) can be defined as `async def` functions and expanded concurrently via `await expander.transform_to_transport(...)`:

```python
@macro
async def ArtistBadge(artist_name: str) -> Card:
    """Hydrates an artist name into a card asynchronously."""
    profile = await lookup_artist(artist_name)
    return Card(child=Text(text=f"{profile.name} ({profile.era})"))


expander = MacroExpander([ArtistBadge], max_concurrency=16)  # default 16; None for unbounded
transport_messages = await expander.transform_to_transport(
    messages,
    max_concurrency=8,  # optional per-call override of expander.max_concurrency
)
```

Synchronous and `async def` macros can be mixed in the same `MacroExpander` (synchronous macros run inline on the event loop without thread offloading). Envelopes in `messages` run sequentially so `createSurface` and `deleteSurface` transitions within a batch take effect in order, while sibling macro invocations within each message execute concurrently and reassemble in input order.
