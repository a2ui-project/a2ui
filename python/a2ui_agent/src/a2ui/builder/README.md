# A2UI Python builder API

This package provides type-safe Python models for constructing A2UI component trees and generating protocol-compliant wire messages.

## Overview

A2UI represents interfaces as flat arrays of components, where parent components reference child components by string IDs. Writing this flat representation by hand or constructing dictionaries manually is error-prone.

The builder API allows developers and agents to author interfaces as nested Python objects. The library assigns component IDs, converts parent-child relationships into ID references, and serializes the tree into standard protocol envelopes.

## Core concepts

### Tree construction

Components are instantiated as Python objects. Containers accept child components through designated slot parameters:

```python
from a2ui.builder.v0_9 import Action, ActionEvent, Button, Card, Column, Text

tree = Card(
    child=Column(
        children=[
            Text(text="Account Overview", variant="h2"),
            Button(
                child=Text(text="View Details"),
                action=Action(event=ActionEvent(name="view_details", context={"accountId": "123"})),
            ),
        ]
    )
)
```

### Flattening and ID assignment

Calling `flatten_component_tree(tree)` or `tree.flatten()` converts the nested tree into a flat list of component dictionaries:

1. Assigns deterministic IDs to components without an explicit `id` (for example, `panel__text_1`), reserving author-supplied IDs first so allocation cannot collide with one.
2. Replaces nested child objects with their allocated ID strings.
3. Emits children before their parents, so every reference in the list resolves to a component that already appeared.

`node.flatten()` and `flatten_component_tree()` treat the input as a composable subtree (such as macro output) and namespace explicit child `id`s under the root prefix (`<scope>__<id>`). For a full wire surface whose explicit IDs must stay verbatim and round-trip without re-prefixing, wrap the root in `ComponentTree(root=...).flatten()` or pass `flatten_component_tree(node, preserve_ids=True)`.

The traversal itself is Pydantic's. Child resolution is attached to the `Child` slot type as a serializer rather than performed by a separate reflective walk over the object graph, so aliases, defaults, `exclude_none` and nested models behave exactly as they do everywhere else in Pydantic. The builder only supplies the ID allocator and the flat output list.

```python
components = tree.flatten()
```

### Packaging into message envelopes

Flattened component trees are packaged into standard A2UI server-to-client messages using models from `a2ui.core.schema.v0_9`:

```python
from a2ui.core.schema.v0_9 import (
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
)

# 1. Initial surface creation
messages = [
    CreateSurfaceMessage(
        create_surface=CreateSurface(
            surface_id="surface_main",
            catalog_id="https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json",
        )
    ),
    UpdateComponentsMessage(
        update_components=UpdateComponents(
            surface_id="surface_main",
            components=tree.flatten(),
        )
    ),
]

# 2. Updating an existing surface
update_message = UpdateComponentsMessage(
    update_components=UpdateComponents(
        surface_id="surface_main",
        components=tree.flatten(),
    )
)
```

### Protocol v1.0 builders

Protocol v1.0 components and models are available under `a2ui.builder.v1_0`. In v1.0:

- Components like `Button` take a `child: Child` component slot (e.g. `Text`), `TextField` supports `placeholder`, `Slider` supports `steps`, and `Video` supports `poster_url` (`posterUrl`).
- `DataBinding` serializes to `{"@path": "..."}` and `FunctionCall` to `{"@call": "..."}`.
- Generated catalog builders self-stamp their catalog: components emit `"@catalogId"` and non-system function calls emit `"catalogId"` set to the catalog's `CATALOG_ID`, so they work on multi-catalog surfaces without a surface default. Pass `catalog_id=None` to omit it, for example on a surface whose `createSurface.catalogId` already names the catalog.
- `CreateSurfaceMessage` allows direct bundling of initial `components` and `data_model`:

```python
from a2ui.builder.v1_0 import Action, ActionEvent, Button, Card, Column, DataBinding, Text, TextField
from a2ui.core.schema.v1_0 import CreateSurface, CreateSurfaceMessage

tree = Card(
    child=Column(
        children=[
            Text(text="Account Overview", variant="body", weight=1.0),
            TextField(label="Email", placeholder="user@example.com", value=DataBinding(path="/user/email")),
            Button(
                child=Text(text="Save"),
                action=Action(event=ActionEvent(name="save_profile", user_message="Profile saved")),
            ),
        ]
    )
)

# In v1.0, createSurface can bundle initial components directly:
message = CreateSurfaceMessage(
    create_surface=CreateSurface(
        surface_id="surface_main",
        catalog_id="https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
        components=tree.flatten(),
    )
)
```

### Data bindings

`DataBinding` constructs dynamic references to client data model paths. The path is emitted exactly as written, because the leading slash is meaningful:

- **Absolute** (`/user/status`) resolves from the root of the data model, wherever the component is rendered.
- **Relative** (`status`) resolves against the enclosing scope. A `DynamicChildList` template creates one scope per item, so a relative path addresses the current item.

```python
from a2ui.builder.v0_9 import DataBinding

status_text = Text(text=DataBinding(path="/user/status"), variant="caption")
```

> Because both forms are preserved, a template's children can bind to their own item with `DataBinding(path="title")` while still reaching global state with `DataBinding(path="/account/plan")`.

When serialized, this emits the standard binding object:

```json
{
  "path": "/user/status"
}
```

## Component and function builder reference

Generated catalog packages contain two categories of constructs: component builder classes and function builder helpers.

### Component builder classes

Component classes inherit from `ComponentBuilderNode` and define the properties specified in their catalog schema:

```python
from typing import Annotated, Literal, Optional, Sequence

from pydantic import Field

from a2ui.builder.v0_9 import (
    OPEN_ENUM,
    AccessibilityAttributes,
    Action,
    CheckRule,
    Child,
    ComponentBuilderNode,
)

ButtonVariant = Annotated[Literal["default", "primary", "borderless"], OPEN_ENUM]

class Button(ComponentBuilderNode):
    r"""Button component."""

    component: Literal["Button"] = "Button"
    accessibility: Optional[AccessibilityAttributes] = None
    weight: Optional[float] = None
    checks: Optional[Sequence[CheckRule]] = None
    child: Child
    variant: Optional[ButtonVariant] = Field(
        default=None, json_schema_extra={"default": "default"}
    )
    action: Action
```

Key characteristics:

- `component`: Literal string constant matching the catalog component identifier.
- Children: parameters annotated `Child` or `ChildList` accept nested `ComponentBuilderNode` instances, an external `ComponentRef`, or a `DynamicChildList` template. The annotation is what makes them resolve to ID references on the wire.
- Properties: primitive properties accept static values, `DataBinding` instances, or `FunctionCall` objects. Optional schema defaults stay `None` at runtime and are recorded in `json_schema_extra["default"]`, so unauthored defaults are omitted from wire payloads.
- Fields use Python `snake_case` names with a `serialization_alias` where the wire name differs, so `validation_regexp` emits as `validationRegexp`.
- On v1.0 builders, the component envelope fields keep their Python names (`catalog_id`, `accessibility`, `extensions`, `checks`) and serialize under the `@`-prefixed wire keys `@catalogId`, `@accessibility`, `@metadata` and `@checks`. Validation also accepts the bare keys of payloads written before the cutover.

### Function builder classes

Catalogs define client-evaluated functions (such as formatters, validators, and logical operators). The code generator emits one return-typed `FunctionCall` subclass per function (`StringFunctionCall`, `NumberFunctionCall`, `BooleanFunctionCall`, `ArrayFunctionCall`, `ObjectFunctionCall`, `VoidFunctionCall`, `AnyFunctionCall`, plus `ValidationResultFunctionCall` in v1.0) so static type checkers and Pydantic runtime validation catch mismatched return types:

```python
from typing import Any

from a2ui.builder.v1_0 import DynamicString, VoidFunctionCall

class OpenUrl(VoidFunctionCall):
    r"""Invokes catalog function openUrl."""

    def __init__(self, *, url: DynamicString, **kwargs: Any):
        super().__init__(call="openUrl", args={"url": url}, **kwargs)
```

An `Action` carries exactly one of a server event or a client function call, matching the spec's `oneOf`. Supplying both, or neither, raises a `ValidationError` at construction:

```python
from a2ui.builder.v1_0 import Action, ActionEvent

# Server event, with an optional context map.
action = Action(event=ActionEvent(name="open_site", context={"target": "docs"}))

# Client function call.
action = Action(function_call=OpenUrl(url="https://a2ui.org"))
```

## Inheritance and customization

### Extending standard components

You can subclass generated components to create domain-specific building blocks with preconfigured styling, accessibility, or defaults:

```python
from typing import Any
from a2ui.builder.v0_9 import Action, ActionEvent, Button, Text

class PrimaryActionButton(Button):
    """Button configured with primary styling and default event name."""

    variant: str = "primary"

    @classmethod
    def create(cls, label: str, event_name: str, **context: Any) -> "PrimaryActionButton":
        return cls(
            child=Text(text=label),
            action=Action(event=ActionEvent(name=event_name, context=context)),
            variant="primary",
        )
```

### Creating custom components

You can define custom components that are not in the official catalog schema by subclassing `ComponentBuilderNode`:

```python
from typing import Literal, Optional
from a2ui.builder.v0_9 import ComponentBuilderNode, Child

class MetricCard(ComponentBuilderNode):
    """Custom metric card component."""

    component: Literal["MetricCard"] = "MetricCard"
    label: str
    value: str
    trend: Optional[str] = None
    icon: Optional[Child] = None
```

Because `MetricCard` inherits from `ComponentBuilderNode` and annotates `icon` as `Child`:

- Any child component placed in `icon` is assigned an ID and replaced with an ID reference.
- No custom serialization code is required, or accepted: annotating the slot is the whole mechanism.
- It passes validation when nested inside standard containers (`Card`, `Column`, `Row`).

In A2UI v1.0 surfaces that mix multiple catalogs without a surface default `catalogId`, custom subclasses of `a2ui.builder.v1_0.ComponentBuilderNode` bind their catalog with the `catalog_id=` class keyword, as generated builders do, so every flattened instance emits `"@catalogId"` on the wire (pass `catalog_id=None` on an instance to opt out):

```python
from typing import Literal, Optional

from a2ui.builder.v1_0 import Child, ComponentBuilderNode

METRICS_CID = "https://example.com/catalogs/metrics/v1/catalog.json"


class MetricCard(ComponentBuilderNode, catalog_id=METRICS_CID):
    component: Literal["MetricCard"] = "MetricCard"
    label: str
    value: str
    icon: Optional[Child] = None
```

## Code generation

Everything under `v0_9/catalogs/` and `v1_0/catalogs/` is generated from the catalog JSON schema by the A2UI CLI (`dart/a2ui_cli`) and should never be edited by hand. Only the runtime in `core/`, `v0_9/`, and `v1_0/` is written directly.

To regenerate after a catalog change:

```sh
cd dart/a2ui_cli

# Protocol v0.9 / v0.9.1:
dart run bin/a2ui.dart codegen \
  --catalog ../../catalogs/basic/v0_9_1/catalog.json \
  --out ../../python/a2ui_agent/src/a2ui/builder/v0_9/catalogs/

# Protocol v1.0:
dart run bin/a2ui.dart codegen \
  --catalog ../../catalogs/basic/v1/catalog.json \
  --out ../../python/a2ui_agent/src/a2ui/builder/v1_0/catalogs/
```

Pointing `--out` at the directory lets the generator name the module from the catalog ID, which is how the committed filename and the generator stay in step. Passing an explicit `.py` path works too, and is how a catalog whose ID does not make a good module name is handled.

The generator makes a few naming decisions worth knowing, because they determine the public API a catalog exposes:

- **Enums** are named `<Component><Property>`, except where a single type is shared across components (`Row.justify` and `Column.justify` both yield `FlexJustify`). The same value set reached from two places produces one type, regardless of the order the catalog lists it in.
- **Item models** come from inline object schemas. An array property whose singular matches its parent is suffixed (`Tabs.tabs` gives `TabItem`); anything else is qualified by its parent (`ChoicePicker.options` gives `ChoicePickerOption`). A component slot nested inside one of these is annotated `Child` and resolves exactly like a direct slot.
- **Function classes** are the Pascal-case form of the catalog function name (`formatString` gives `FormatString`, `not` gives `Not`). A function is reached only through its class; the generator emits no lowercase alias beside it. Parameter names that collide with a Python keyword take a trailing underscore.
- **Name clashes** are resolved rather than allowed to shadow. `Icon.name` is a `oneOf` of an icon enum and a custom SVG object, both of which want the name `IconName`; the object becomes `IconNameSvgPath` after the property that distinguishes it.

Every branch of a `oneOf` is preserved. Narrowing a property to its most common branch would quietly reject payloads the catalog permits, so `Icon.name` is typed `IconName | IconNameSvgPath | DataBinding` rather than just the enum.

## Design decisions

### Pydantic owns serialization

No builder model defines a `to_dict()`. Field shape, aliases, defaults and null handling are Pydantic's, and the wire output is a plain `model_dump`; the only custom serializers keep required nullable fields (`None`) on the wire and shape v1.0 `extensions`.

The one thing Pydantic cannot express as a field rule is the tree-to-flat-list transformation, because a child both becomes an ID reference in its parent and a new entry in the output list. That is attached to the `Child` type as a `PlainSerializer`, with the ID allocator and output list carried in the serialization context.

The alternative, a reflective walk over `node.__dict__` outside Pydantic, has to reimplement everything Pydantic already does, and gets it subtly wrong: reading raw attribute names means serialization aliases are silently ignored, and each new nested model shape needs another `isinstance` branch.

### Authoring versus deserialization

`ComponentBuilderNode` uses `extra="forbid"` during authoring.

When writing UI code in Python, misspelled properties or unsupported attributes raise an immediate `ValidationError` during construction. This prevents bad payloads from reaching the network or failing silently on the client renderer.

For inbound wire inspection and mutation, each versioned package exposes `deserialize(...)` (returning a `ComponentTree`) and `UnknownComponent`:

```python
from a2ui.builder.v1_0 import Card, Column, Text, UnknownComponent, basic, deserialize

tree = deserialize(wire_messages, catalogs=basic)  # accepts JSON str, component list, or message envelopes
if isinstance(tree.root, Card) and isinstance(tree.root.child, Column):
    tree.root.child.children.append(Text(text="Added on server"))

# Re-flattening preserves all existing wire IDs verbatim while allocating
# collision-free IDs for newly inserted nodes.
updated_components = tree.flatten()
```

Key deserialization behaviors:

- **Explicit & multi-catalog resolution**: Pass `catalogs` explicitly (`catalogs=basic` or `catalogs=[basic, my_catalog]` — modules exposing `CATALOG_COMPONENTS`, mappings, or custom `ComponentBuilderNode` classes). In v1.0, components resolve by `(effective_catalog_id, component_name)`.
- **Forward-compatible lenient mode (default, `strict=False`)**: Unknown enum values are accepted via `OPEN_ENUM_CONTEXT`, unrecognized components become `UnknownComponent` (preserving all properties in `model_extra`), and unrecognized extra properties on known components survive field mutations and round-trip losslessly. Pass `strict=True` to reject all three with `A2uiValidationError`.
- **Graph integrity**: Shared child IDs preserve Python object identity (diamond DAGs deduplicate back to one wire component on `flatten()`), references absent from the payload become `ComponentRef(id=...)`, disconnected subtrees are collected in `tree.dangling_components`, and cycles raise `A2uiValidationError`.

### Enums: strict when authoring, open when parsing

Enum properties are strict `Literal[...]` sets carrying `OPEN_ENUM` metadata:

```python
TextVariant = Annotated[Literal["h1", "h2", "h3", "h4", "h5", "caption", "body"], OPEN_ENUM]
```

Authoring is unchanged by the metadata: a type checker strips `Annotated` and still sees the bare `Literal`, so `variant="primmary"` is rejected at edit time and again at runtime.

Parsing has the opposite requirement. A client may send a value from a newer catalog revision, and rejecting or dropping it loses information the sender had. Passing `OPEN_ENUM_CONTEXT` relaxes only that:

```python
from a2ui.builder.v0_9 import OPEN_ENUM_CONTEXT

Text.model_validate(payload, context=OPEN_ENUM_CONTEXT)
```

Widening the annotation to `Literal[...] | str` would serve parsing by giving up authoring strictness for everyone. Separating the two modes by context keeps both.

### Decoupled component trees

A subtree is authored without reference to any surface or transport. It can be built in isolation, handed to a sub-agent, returned from an MCP tool, or composed into a larger tree, and only acquires a surface when an envelope helper packages it. Nothing in the builder assumes a particular caller: an MCP server emitting a fixed layout and a macro runtime expanding a parameterised one use the same API.

A `ComponentTree` pairs a primary root with the subtrees that stand alone. Authoring rarely needs it, since a node is already a tree; it earns its place on the parsing side, where a payload does not always reduce to a single root. Its `surface_id` records where a parsed payload came from and is not consulted when authoring.

It deliberately knows nothing about envelopes. Message shape and the protocol version are version-specific, so packaging lives in the versioned `envelopes` module and returns typed message models rather than bare dictionaries.

### Nested model traversal

Components nested within item models (such as `TabItem` inside `Tabs`) or inside arbitrary mappings resolve through the same `Child` serializer as a direct slot. There is no special case: if a field is annotated `Child`, it resolves, wherever it sits.
