# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Catalog-agnostic component decision graph built on `CatalogSchemaInspector`."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from a2ui.core import A2uiValidationError, CatalogApi
from a2ui.core.schema import ProtocolVersion
from a2ui.utils.experimental import (
    CatalogSchemaInspector,
    PropertyInfo,
    PropertyKind,
)

from ._warnings import experimental
from .models import ComponentKey, ComponentNodeSpec, ComponentSlot, SlotKind

_PROPERTY_KIND_TO_SLOT_KIND: Mapping[PropertyKind, SlotKind] = {
    "child": SlotKind.CHILD,
    "child_list": SlotKind.CHILD_LIST,
    "named_child_array": SlotKind.NAMED_CHILD_ARRAY,
    "action": SlotKind.ACTION,
    "enum": SlotKind.STATIC_ENUM,
    "data_value": SlotKind.DATA_VALUE,
    "literal": SlotKind.LITERAL_PRIMITIVE,
    "structured": SlotKind.STRUCTURED,
}

_CONTAINER_SLOT_KINDS = frozenset({
    SlotKind.CHILD,
    SlotKind.CHILD_LIST,
    SlotKind.NAMED_CHILD_ARRAY,
})


def _slot_from_property_info(info: PropertyInfo) -> ComponentSlot:
    """Converts a public `PropertyInfo` descriptor into a `ComponentSlot`."""
    enum_values = tuple(info.enum_values) if info.enum_values else ()
    return ComponentSlot(
        name=info.name,
        kind=_PROPERTY_KIND_TO_SLOT_KIND[info.kind],
        required=info.required,
        value_type=info.value_type,
        is_integer=info.is_integer,
        enum_values=enum_values,
        child_id_key=info.child_id_key,
        description=info.description or "",
    )


def _extract_component_spec(
    inspector: CatalogSchemaInspector, comp_name: str
) -> ComponentNodeSpec:
    """Builds a `ComponentNodeSpec` from `inspector` for `comp_name`."""
    slot_tuple = tuple(
        _slot_from_property_info(info)
        for info in inspector.component_property_infos(comp_name)
    )
    return ComponentNodeSpec(
        name=comp_name,
        catalog_id=inspector.catalog_id,
        description=inspector.component_description(comp_name) or "",
        slots=slot_tuple,
        is_container=any(s.kind in _CONTAINER_SLOT_KINDS for s in slot_tuple),
        has_action_slot=any(s.kind is SlotKind.ACTION for s in slot_tuple),
        allowed_parents=inspector.allowed_parents(comp_name),
        allowed_children=inspector.allowed_children(comp_name),
    )


@experimental
class CatalogDecisionGraph:
    """Catalog-agnostic component decision graph.

    Attributes:
        protocol_version: A2UI `ProtocolVersion` shared by the catalogs.
        surface_catalog_id: Default catalog ID for single-catalog surfaces,
            explicit `default_catalog_id` when supplied, or None when multiple
            catalogs are combined without one.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        *,
        default_catalog_id: str | None = None,
    ) -> None:
        """Initializes a catalog decision graph from one or more catalogs.

        Args:
            catalogs: Validated catalogs sharing a single protocol version.
            default_catalog_id: Optional surface default catalog ID used to
                resolve bare component names when multiple catalogs are present.
        """
        self._init_from_catalogs(catalogs, default_catalog_id=default_catalog_id)

    def _init_from_catalogs(
        self,
        catalogs: Sequence[CatalogApi],
        *,
        default_catalog_id: str | None = None,
    ) -> None:
        """Populates graph state without re-triggering `@experimental`."""
        inspectors: Mapping[str, CatalogSchemaInspector] = (
            CatalogSchemaInspector.for_catalogs(catalogs)
        )
        if default_catalog_id is not None and default_catalog_id not in inspectors:
            raise A2uiValidationError(
                f"default_catalog_id {default_catalog_id!r} is not among the"
                f" provided catalogs: {sorted(inspectors)}."
            )
        self._catalogs: tuple[CatalogApi, ...] = tuple(catalogs)
        self.protocol_version: ProtocolVersion = next(
            iter(inspectors.values())
        ).protocol_version
        self.surface_catalog_id: str | None = (
            default_catalog_id
            if default_catalog_id is not None
            else (next(iter(inspectors)) if len(inspectors) == 1 else None)
        )

        self._components_by_key: dict[ComponentKey, ComponentNodeSpec] = {}
        for catalog_id, inspector in inspectors.items():
            for comp_name in inspector.component_names():
                spec = _extract_component_spec(inspector, comp_name)
                self._components_by_key[(catalog_id, comp_name)] = spec

    def get_component(self, name: str | ComponentKey) -> ComponentNodeSpec | None:
        """Returns the `ComponentNodeSpec` for `name` or `(catalog_id, name)`, or None.

        In A2UI v1.0, bare component names resolve only against the surface's
        default catalog (`surface_catalog_id`). When multiple catalogs are
        combined without `default_catalog_id`, bare-name lookup returns None
        and callers must pass a qualified `(catalog_id, name)` tuple.

        Args:
            name: Bare component type name or qualified `(catalog_id, name)` key.

        Returns:
            The matching `ComponentNodeSpec`, or None if absent or if a bare
            name is requested with no default catalog configured.
        """
        if isinstance(name, tuple):
            return self._components_by_key.get(name)
        if self.surface_catalog_id is None:
            return None
        return self._components_by_key.get((self.surface_catalog_id, name))

    def get_component_by_key(self, key: ComponentKey) -> ComponentNodeSpec | None:
        """Returns the `ComponentNodeSpec` for qualified `(catalog_id, name)`."""
        return self._components_by_key.get(key)

    @property
    def catalogs(self) -> tuple[CatalogApi, ...]:
        """The validated catalogs backing this decision graph."""
        return self._catalogs

    def root_candidates(self) -> tuple[ComponentNodeSpec, ...]:
        """Returns all registered component specs eligible as a surface root."""
        return tuple(self._components_by_key.values())

    def declared_functions(self, catalog_id: str | None = None) -> tuple[str, ...]:
        """Returns declared function names from backing catalogs, preserving order.

        Args:
            catalog_id: Optional catalog ID to filter functions to a single
                catalog. When omitted, functions from all registered catalogs
                are returned.

        Returns:
            Deduplicated tuple of declared function names in registration order.
        """
        catalogs = (
            tuple(c for c in self._catalogs if c.catalog_id == catalog_id)
            if catalog_id is not None
            else self._catalogs
        )
        names: dict[str, None] = {}
        for catalog in catalogs:
            for fn_name in catalog.functions:
                names.setdefault(fn_name, None)
        return tuple(names)


def _build_catalog_decision_graph(
    catalogs: Sequence[CatalogApi],
    *,
    default_catalog_id: str | None = None,
) -> CatalogDecisionGraph:
    """Internal undecorated factory for `CatalogDecisionGraph`."""
    graph = object.__new__(CatalogDecisionGraph)
    graph._init_from_catalogs(catalogs, default_catalog_id=default_catalog_id)
    return graph
