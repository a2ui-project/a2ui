# Developer Guide: Extending A2UI with the Public APIs

This guide shows third-party developers how to extend A2UI using the public extension APIs in `a2ui-agent-sdk`. You do not need to subclass internal framework classes or import private modules. Instead, you write plain Python functions and call small, typed public helpers from any web service, CLI, or agent framework.

The guide is organized by skill level. Start with the table below to jump straight to the API that matches your goal.

## Which API Should You Use?

| Your Goal                                                            | Skill Level    | Public API                                                                               | Required Package              |
| -------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------- | ----------------------------- |
| Commit or validate A2UI messages atomically                          | Beginner       | `commit_or_validate_messages`, `seed_surface_catalogs`                                   | `a2ui-agent-sdk`              |
| Define reusable composite components and transform them to wire JSON | Intermediate   | `@macro`, `MacroExpander(..., on_collision=...)`                                         | `a2ui-agent-sdk`              |
| Inspect any catalog's components, properties, slots, and actions     | Advanced       | `CatalogSchemaInspector` (`@experimental`), `PropertyInfo`, `resolve_default_catalog_id` | `a2ui-agent-sdk`              |
| Ship your own extension as an independent Python package             | Library Author | Public package exports over `a2ui-core` and `a2ui-agent-sdk`                             | `a2ui-core`, `a2ui-agent-sdk` |

## Installation

```bash
pip install a2ui-agent-sdk
```

`a2ui-agent-sdk` has no dependency on any specific agent framework, transport, or LLM client SDK.

## Level 1: Validate and Commit A2UI Messages Atomically

Any Python service, CLI, or agent framework (such as LangGraph, CrewAI, or a custom LLM loop) can validate candidate A2UI messages and commit them atomically to a `RendererState` with `seed_surface_catalogs` and `commit_or_validate_messages`:

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import to_message_dicts, to_message_models
from a2ui.utils import (
    RendererState,
    commit_or_validate_messages,
    seed_surface_catalogs,
)

# Run inside your own web endpoint or custom agent loop.
catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
state = RendererState(catalogs)

candidate_messages = list(
    to_message_models([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "status_1",
                "catalogId": catalogs[0].catalog_id,
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "status_1",
                "components": [
                    {"id": "root", "component": "Text", "text": "Ready"},
                ],
            },
        },
    ])
)

# Validate and commit candidate messages atomically (rolls back on error).
seeded = seed_surface_catalogs(
    candidate_messages, catalogs=catalogs, renderer_state=state
)
commit_or_validate_messages(
    candidate_messages,
    catalogs=catalogs,
    renderer_state=state,
    surface_catalog_ids=seeded,
)

# Serialize to wire JSON dicts for your transport (SSE, WebSocket, HTTP, etc.).
json_payload = to_message_dicts(candidate_messages)
```

Pass `renderer_state=None` if you want stateless payload validation without mutating a session's `RendererState`.

> **Tip:** If a tool response can contain sensitive fields such as API keys, tokens, or passwords, strip them before placing data into `updateDataModel` (for example, using `redact_payload` from `a2ui-agent-experimental` or your own field filter).

## Level 2: Build Reusable UI Components with Macros

Writing raw `Card` and `Column` dictionaries gets repetitive when your app uses domain layouts like metric tiles, alert banners, or approval forms. With `@macro`, you define a typed Python component once, inspect it through the same synthetic catalog path as regular components, and transform it into standard transport components that any A2UI renderer supports.

The macro and commit APIs split cleanly into two responsibilities:

- `@macro(allowed_parents=..., allowed_children=...)` registers a Python function as a macro component with optional placement hints.
- `MacroExpander(..., catalog_id=..., base_catalogs=..., on_error="raise", on_collision="shadow_any_base")` builds synthetic inference catalogs (`transform_catalogs` / `to_catalog`) and expands macro components into transport components (`transform_to_transport`).
- `seed_surface_catalogs(...)` and `commit_or_validate_messages(...)` in `a2ui.utils` handle multi-turn surface catalog seeding and atomic `RendererState` commits (or stateless `validate_payload` checks) for both macro and non-macro callers.

```python
from typing import Literal

from a2ui.builder.v1_0 import Card, Column, DynamicString, Text
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import to_message_models
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import (
    CatalogSchemaInspector,
    RendererState,
    commit_or_validate_messages,
    seed_surface_catalogs,
)

MACRO_CATALOG_ID = "urn:example:metrics"


@macro(allowed_parents=("Surface", "Column"))
def MetricCard(
    label: DynamicString,
    value: str,
    status: Literal["ok", "warn"] = "ok",
) -> Card:
  """Displays a single metric with a status badge."""
  return Card(
      child=Column(
          children=[
              Text(text=label, variant="caption"),
              Text(text=f"{value} [{status}]"),
          ]
      )
  )


# 1. Build inference catalogs via MacroExpander (shadows colliding base names).
transport_catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
expander = MacroExpander(
    [MetricCard],
    catalog_id=MACRO_CATALOG_ID,
    base_catalogs=transport_catalogs,
    on_error="raise",
    on_collision="shadow_any_base",
)
inference_catalogs = expander.transform_catalogs(transport_catalogs)

# 2. Inspect macro metadata through the same catalog path as regular components.
macro_inspector = CatalogSchemaInspector.for_catalogs(inference_catalogs)[
    MACRO_CATALOG_ID
]
for prop in macro_inspector.component_property_infos("MetricCard"):
  print(f"{prop.name}: kind={prop.kind}, required={prop.required}")
# Output:
# label: kind=data_value, required=True
# value: kind=literal, required=True
# status: kind=enum, required=False

# 3. Emit a message using the macro, transform it, and commit atomically.
raw_messages = to_message_models([
    {
        "version": "1.0",
        "createSurface": {
            "surfaceId": "metrics_1",
            "catalogId": transport_catalogs[0].catalog_id,
        },
    },
    {
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "metrics_1",
            "components": [
                {
                    "id": "root",
                    "component": "MetricCard",
                    "@catalogId": MACRO_CATALOG_ID,
                    "label": {"@path": "/label"},
                    "value": "42%",
                    "status": "ok",
                }
            ],
        },
    },
    {
        "version": "1.0",
        "updateDataModel": {
            "surfaceId": "metrics_1",
            "path": "/",
            "value": {"label": "CPU Load"},
        },
    },
])

state = RendererState(transport_catalogs)
seeded = seed_surface_catalogs(
    raw_messages, catalogs=transport_catalogs, renderer_state=state
)
transformed = expander.transform_to_transport(
    raw_messages, surface_catalogs=seeded
)
commit_or_validate_messages(
    transformed,
    catalogs=transport_catalogs,
    renderer_state=state,
    surface_catalog_ids=seeded,
)
```

## Level 3: Inspect Any Catalog Dynamically

If you are building a generic UI synthesizer, form generator, or new inference format, your code must handle any catalog the host provides. Today, `CatalogSchemaInspector` (marked `@experimental` in `a2ui.utils`) gives you a typed view over catalog JSON Schemas; it is scheduled to be superseded by canonical `CatalogModel` / `ComponentDefinition` in `a2ui-core`.

```python
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.utils import CatalogSchemaInspector, resolve_default_catalog_id

catalogs = [BasicCatalog(ProtocolVersion.V1_0)]
inspectors = CatalogSchemaInspector.for_catalogs(catalogs)
default_cid = resolve_default_catalog_id(catalogs)
assert default_cid is not None

inspector = inspectors[default_cid]
print("Components:", inspector.component_names())

for info in inspector.component_property_infos("Button"):
  print(
      f"Button.{info.name}: kind={info.kind}, "
      f"required={info.required}, enum={info.enum_values}"
  )

print("TextField checkable:", inspector.is_checkable("TextField"))
print("Card allowed parents:", inspector.allowed_parents("Card"))
```

`CatalogSchemaInspector.for_catalogs` also validates that the catalog list is non-empty, has no duplicate IDs, and does not mix protocol versions.

### `PropertyKind` Reference

Every property returned by `component_property_infos` is classified into one of eight `PropertyKind` values:

| `PropertyKind`      | Meaning                                                                  | Extra `PropertyInfo` Fields |
| ------------------- | ------------------------------------------------------------------------ | --------------------------- |
| `child`             | Single child component ID slot (for example, `Card.child`)               | `description`               |
| `child_list`        | List or template of child component IDs (for example, `Column.children`) | `description`               |
| `named_child_array` | Array of objects linking labels to child IDs (for example, `Tabs.tabs`)  | `child_id_key`, `label_key` |
| `action`            | Client event or function call trigger (for example, `Button.action`)     | `description`               |
| `enum`              | Constrained set of allowed literal values (for example, `Text.variant`)  | `enum_values`, `value_type` |
| `data_value`        | Dynamic value that accepts a `@path` data binding or literal             | `value_type`, `is_integer`  |
| `literal`           | Static scalar value (string, number, integer, or boolean)                | `value_type`, `is_integer`  |
| `structured`        | Nested object or array property not matching the kinds above             | `value_type`                |

## Packaging Your Own Extension

If you want to publish a reusable A2UI extension package (on PyPI or an internal index), follow the same boundaries that `a2ui-agent-experimental` uses:

1. Declare only `a2ui-core` and `a2ui-agent-sdk` in your `dependencies` in `pyproject.toml`. Keep your core logic independent of specific agent frameworks, transports, and LLM client SDKs.
2. Import only from public package exports (such as `a2ui.core`, `a2ui.core.basic_catalog`, `a2ui.core.schema`, `a2ui.builder.v1_0`, `a2ui.processor`, `a2ui.utils`, `a2ui.transformers.macros`, `a2ui.inference_formats`, and `a2ui.inference_formats.express`). Avoid importing any module whose name starts with an underscore.
3. Add an `ast`-based unit test that fails CI if any file imports private `a2ui._*` modules or loads framework/transport dependencies.

```toml
[project]
name = "acme-a2ui-charts"
version = "0.1.0"
dependencies = [
    "a2ui-core>=0.7.0",
    "a2ui-agent-sdk>0.12.1",
]
```

For a complete working reference, see [test_external_extension_smoke.py](a2ui_agent_experimental/tests/test_external_extension_smoke.py). It builds a standalone tool binder and prose upgrader using only these public APIs.
