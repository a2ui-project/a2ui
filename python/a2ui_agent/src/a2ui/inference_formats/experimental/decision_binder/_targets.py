# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Binding targets of `ToolPointerBinder`: surface templates, macros and CSTs."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

from a2ui.core import A2uiCatalogError
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats._shared import build_catalog_helpers
from a2ui.inference_formats.experimental.decision import (
    CatalogDecisionGraph,
    ComponentNodeSpec,
    SlotKind,
)

_FORBIDDEN_MACRO_REFS: tuple[str, ...] = (
    "Child",
    "ComponentId",
    "ChildList",
    "CheckRule",
    "AccessibilityAttributes",
    "FunctionCall",
    "Extensions",
)
# Envelope properties of every component. The binder sets them itself, so a
# macro cannot take them as parameters.
_RESERVED_MACRO_PARAMETERS = frozenset({"component", "id"})

SUPPORTED_SLOT_KINDS = frozenset({
    SlotKind.DATA_VALUE,
    SlotKind.LITERAL_PRIMITIVE,
    SlotKind.STATIC_ENUM,
    SlotKind.ACTION,
})


@runtime_checkable
class SurfaceTemplate(Protocol):
    """A whole-surface target that renders a data model into A2UI messages.

    The template can come from any authoring format, such as an Express
    template (`ExpressSurfaceTemplate`), the typed builders, or message
    dictionaries written by hand.
    """

    @property
    def id(self) -> str:
        """Stable identifier, unique among a binder's templates."""
        ...

    @property
    def description(self) -> str:
        """Short description the decision model matches a tool output against."""
        ...

    @property
    def required_paths(self) -> Sequence[str]:
        """JSON Pointer paths the payload must have for the template to apply."""
        ...

    def render(
        self, surface_id: str, data_model: Mapping[str, Any]
    ) -> Sequence[AgentToRendererMessage]:
        """Returns the v1.0 messages that show `data_model` on `surface_id`.

        Every message must target `surface_id`. The messages may use the
        binder's `@macro` components, which the binder expands before it
        validates them.

        Args:
            surface_id: The surface to create.
            data_model: The redacted tool output to show.
        """
        ...


@dataclass(frozen=True)
class TargetSpec:
    """One target the decision model can select: a template, macro, or CST."""

    target_key: str
    kind: Literal["template", "component"]
    description: str
    template: SurfaceTemplate | None = None
    node: ComponentNodeSpec | None = None
    is_macro: bool = False
    integer_slots: frozenset[str] = frozenset()
    enum_value_map: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)


def make_template_target(template: SurfaceTemplate) -> TargetSpec:
    """Wraps a `SurfaceTemplate` into a `TargetSpec`."""
    return TargetSpec(
        target_key=f"template:{template.id}",
        kind="template",
        description=f"{template.id}: {template.description}",
        template=template,
    )


def _ref_ends_with(ref: str, suffixes: tuple[str, ...]) -> str | None:
    """Returns the matching suffix if `$ref` targets any forbidden definition."""
    for suffix in suffixes:
        if ref == suffix or ref.endswith(f"/{suffix}"):
            return suffix
    return None


def _combinator_subschemas(schema: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """Returns mapping sub-schemas nested inside `oneOf`, `anyOf`, or `allOf`."""
    subs: list[Mapping[str, Any]] = []
    for combinator in ("oneOf", "anyOf", "allOf"):
        raw = schema.get(combinator)
        if isinstance(raw, Sequence) and not isinstance(raw, (str, bytes)):
            subs.extend(item for item in raw if isinstance(item, Mapping))
    return subs


def _forbidden_schema_reason(schema: Mapping[str, Any]) -> str | None:
    """Returns an error reason if a macro parameter schema uses an unsupported type."""
    direct_ref = schema.get("$ref")
    if isinstance(direct_ref, str):
        hit = _ref_ends_with(direct_ref, _FORBIDDEN_MACRO_REFS)
        if hit is not None:
            return f"unsupported $ref '{hit}'"
    schema_type = schema.get("type")
    if schema_type == "object":
        return "nested object/model parameter"
    if schema_type == "array":
        return "array/list parameter (use DynamicStringList for bindable string lists)"
    for sub in _combinator_subschemas(schema):
        nested_reason = _forbidden_schema_reason(sub)
        if nested_reason is not None:
            return nested_reason
    return None


def validate_macro_registration(fn: Callable[..., Any]) -> str:
    """Validates `@macro` parameter schemas at registration time.

    Returns:
        The macro's component name.

    Raises:
        A2uiCatalogError: If `fn` is not a `@macro`, takes a reserved `id` or
            `component` parameter, or declares unsupported `Child`,
            `ChildList`, `CheckRule`, or nested model parameters.
    """
    meta = getattr(fn, "__a2ui_macro__", None)
    if meta is None or not isinstance(getattr(meta, "name", None), str):
        raise A2uiCatalogError(f"Macro target {fn!r} must be decorated with @macro.")
    macro_name = str(meta.name)
    parameters = getattr(meta, "parameters", None)
    if isinstance(parameters, Mapping):
        reserved = sorted(_RESERVED_MACRO_PARAMETERS.intersection(parameters))
        if reserved:
            raise A2uiCatalogError(
                f"Macro '{macro_name}' takes reserved parameter(s)"
                f" {', '.join(repr(name) for name in reserved)}, which"
                " ToolPointerBinder sets itself and cannot bind."
            )
    schema = meta.to_json_schema(use_v1_0=True)
    props = schema.get("properties", {})
    if isinstance(props, Mapping):
        for param_name, param_schema in props.items():
            if not isinstance(param_schema, Mapping):
                continue
            reason = _forbidden_schema_reason(param_schema)
            if reason is not None:
                raise A2uiCatalogError(
                    f"Macro '{macro_name}' parameter '{param_name}' is not supported"
                    f" by ToolPointerBinder ({reason})."
                )
    return macro_name


def missing_required_slot_names(
    graph: CatalogDecisionGraph, node: ComponentNodeSpec
) -> tuple[str, ...]:
    """Returns required schema properties on `node` that are not classified slots."""
    helper = build_catalog_helpers(graph.catalogs).get(node.catalog_id)
    if helper is None:
        return ()
    slot_names = {slot.name for slot in node.slots}
    required = set(helper.get_component_required(node.name)) - {"component", "id"}
    return tuple(sorted(required - slot_names))


def validate_macro_node_slots(
    graph: CatalogDecisionGraph, macro_name: str, node: ComponentNodeSpec
) -> None:
    """Validates that a registered macro exposes bindable data or action slots."""
    for slot in node.slots:
        if slot.kind not in SUPPORTED_SLOT_KINDS:
            raise A2uiCatalogError(
                f"Macro '{macro_name}' slot '{slot.name}' has unsupported kind"
                f" '{slot.kind.value}'."
            )
    missing_required = missing_required_slot_names(graph, node)
    if missing_required:
        raise A2uiCatalogError(
            f"Macro '{macro_name}' has required properties with unsupported slot"
            f" schemas: {', '.join(missing_required)}."
        )
    has_bindable = any(
        slot.kind in (SlotKind.DATA_VALUE, SlotKind.ACTION)
        or (slot.kind is SlotKind.LITERAL_PRIMITIVE and slot.value_type != "boolean")
        for slot in node.slots
    )
    if not has_bindable:
        raise A2uiCatalogError(
            f"Macro '{macro_name}' must declare at least one Dynamic* data,"
            " primitive string/number, or Action parameter for ToolPointerBinder."
        )


def _read_enum_value_map(
    helper: Any,
    comp_name: str,
    slot_name: str,
    prop_schema: Mapping[str, Any],
) -> dict[str, Any] | None:
    """Reads string-to-native enum values for one `STATIC_ENUM` slot."""
    raw_enum = helper.get_property_enum(comp_name, slot_name) or prop_schema.get("enum")
    if isinstance(raw_enum, Sequence) and not isinstance(raw_enum, (str, bytes)):
        return {str(val): val for val in raw_enum}
    return None


def _extract_slot_schema_hints(
    graph: CatalogDecisionGraph, node: ComponentNodeSpec
) -> tuple[frozenset[str], dict[str, dict[str, Any]]]:
    """Reads integer-type flags and raw enum values for `node`'s slots."""
    helper = build_catalog_helpers(graph.catalogs).get(node.catalog_id)
    if helper is None:
        return frozenset(), {}
    integer_slots: set[str] = set()
    enum_value_map: dict[str, dict[str, Any]] = {}
    for slot in node.slots:
        prop_schema = helper.get_property_schema(node.name, slot.name)
        if not isinstance(prop_schema, Mapping):
            continue
        if (
            slot.kind is SlotKind.LITERAL_PRIMITIVE
            and prop_schema.get("type") == "integer"
        ):
            integer_slots.add(slot.name)
        if slot.kind is SlotKind.STATIC_ENUM:
            mapped = _read_enum_value_map(helper, node.name, slot.name, prop_schema)
            if mapped is not None:
                enum_value_map[slot.name] = mapped
    return frozenset(integer_slots), enum_value_map


def make_component_target(
    graph: CatalogDecisionGraph,
    node: ComponentNodeSpec,
    *,
    is_macro: bool,
) -> TargetSpec:
    """Wraps a `ComponentNodeSpec` into a `TargetSpec`."""
    integer_slots, enum_value_map = _extract_slot_schema_hints(graph, node)
    desc = node.description.strip() or node.name
    return TargetSpec(
        target_key=f"{node.catalog_id}:{node.name}",
        kind="component",
        description=f"{node.name}: {desc}",
        node=node,
        is_macro=is_macro,
        integer_slots=integer_slots,
        enum_value_map=enum_value_map,
    )


def is_bindable_component(graph: CatalogDecisionGraph, node: ComponentNodeSpec) -> bool:
    """Returns whether every slot of a catalog component can be bound."""
    if not node.slots or node.is_container:
        return False
    if not all(slot.kind in SUPPORTED_SLOT_KINDS for slot in node.slots):
        return False
    return not missing_required_slot_names(graph, node)
