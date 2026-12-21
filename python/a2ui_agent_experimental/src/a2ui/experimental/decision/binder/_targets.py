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
import inspect
from typing import Any, Literal, Protocol, runtime_checkable

from a2ui.core import A2uiCatalogError, A2uiValidationError
from a2ui.experimental.decision import (
    CatalogDecisionGraph,
    ComponentNodeSpec,
    SlotKind,
)
from a2ui.transformers.macros import MacroExpander
from a2ui.utils.experimental import CatalogSchemaInspector

from a2ui.core.schema import AgentToRendererMessage
from ..cascade import SurfaceTemplateSpec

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
class SurfaceTemplate(SurfaceTemplateSpec, Protocol):
    """A whole-surface target that renders a data model into A2UI messages.

    Inherits `id`, `description`, and `catalog_id` from `SurfaceTemplateSpec`
    so templates can be registered directly with both `DecisionCascadeRouter`
    and `ToolPointerBinder`.
    """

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


_SUPPORTED_MACRO_PROPERTY_KINDS: frozenset[str] = frozenset(
    {"data_value", "literal", "enum", "action"}
)


def macro_component_name(fn: Callable[..., Any]) -> str:
    """Extracts a v1.0 `@macro` function's registered component name without flat-slot checks."""
    try:
        macro_catalog = MacroExpander([fn], protocol_version="1.0").to_catalog()
    except (ValueError, A2uiValidationError) as exc:
        raise A2uiCatalogError(
            f"Macro target {fn!r} must be decorated with @macro: {exc}"
        ) from exc
    if not macro_catalog.components:
        raise A2uiCatalogError(f"Macro target {fn!r} must be decorated with @macro.")
    return next(iter(macro_catalog.components))


def validate_macro_registration(fn: Callable[..., Any]) -> str:
    """Validates `@macro` parameter schemas at registration time.

    Returns:
        The macro's component name.

    Raises:
        A2uiCatalogError: If `fn` is not a `@macro`, takes a reserved `id` or
            `component` parameter, or declares unsupported `Child`,
            `ChildList`, `CheckRule`, or nested model parameters.
    """
    try:
        macro_catalog = MacroExpander([fn], protocol_version="1.0").to_catalog()
    except (ValueError, A2uiValidationError) as exc:
        raise A2uiCatalogError(
            f"Macro target {fn!r} must be decorated with @macro: {exc}"
        ) from exc
    if not macro_catalog.components:
        raise A2uiCatalogError(f"Macro target {fn!r} must be decorated with @macro.")
    macro_name = next(iter(macro_catalog.components))
    sig_params = inspect.signature(fn).parameters
    reserved = sorted(_RESERVED_MACRO_PARAMETERS.intersection(sig_params))
    if reserved:
        raise A2uiCatalogError(
            f"Macro '{macro_name}' takes reserved parameter(s)"
            f" {', '.join(repr(name) for name in reserved)}, which"
            " ToolPointerBinder sets itself and cannot bind."
        )
    inspector = CatalogSchemaInspector(macro_catalog)
    for info in inspector.component_property_infos(macro_name):
        if info.kind not in _SUPPORTED_MACRO_PROPERTY_KINDS:
            raise A2uiCatalogError(
                f"Macro '{macro_name}' parameter '{info.name}' is not supported"
                f" by ToolPointerBinder (unsupported kind '{info.kind}')."
            )
    return macro_name


def missing_required_slot_names(
    graph: CatalogDecisionGraph, node: ComponentNodeSpec
) -> tuple[str, ...]:
    """Returns required schema properties on `node` that are not classified slots."""
    del graph
    return tuple(
        sorted(
            slot.name
            for slot in node.slots
            if slot.required
            and slot.kind not in SUPPORTED_SLOT_KINDS
            and slot.name not in _RESERVED_MACRO_PARAMETERS
        )
    )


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


def _extract_slot_schema_hints(
    graph: CatalogDecisionGraph, node: ComponentNodeSpec
) -> tuple[frozenset[str], dict[str, dict[str, Any]]]:
    """Reads integer-type flags and validated raw enum values for `node`'s slots."""
    del graph
    integer_slots: set[str] = set()
    enum_value_map: dict[str, dict[str, Any]] = {}
    for slot in node.slots:
        if slot.kind not in SUPPORTED_SLOT_KINDS:
            continue
        if slot.kind is SlotKind.LITERAL_PRIMITIVE and slot.is_integer:
            integer_slots.add(slot.name)
        if slot.enum_values:
            mapping: dict[str, Any] = {}
            for val in slot.enum_values:
                label = str(val)
                if not label.strip():
                    raise A2uiCatalogError(
                        f"Component '{node.name}' slot '{slot.name}' has an empty"
                        f" or whitespace enum value {val!r}."
                    )
                if label in mapping:
                    raise A2uiCatalogError(
                        f"Component '{node.name}' slot '{slot.name}' has colliding"
                        f" stringified enum values {mapping[label]!r} and {val!r}."
                    )
                mapping[label] = val
            enum_value_map[slot.name] = mapping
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
    """Returns whether a catalog component's slots are bindable (skipping optional structured slots)."""
    if not node.slots or node.is_container:
        return False
    has_supported = False
    for slot in node.slots:
        if slot.kind in SUPPORTED_SLOT_KINDS:
            has_supported = True
            continue
        if slot.kind is SlotKind.STRUCTURED and not slot.required:
            continue
        return False
    return has_supported and not missing_required_slot_names(graph, node)
