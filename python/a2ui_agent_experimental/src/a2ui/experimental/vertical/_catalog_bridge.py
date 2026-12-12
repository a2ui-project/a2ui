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

"""Public-API catalog and message helpers for `a2ui.experimental.vertical`.

Built exclusively on public facades of `a2ui-core` and `a2ui-agent-sdk`
(`CatalogApi`, `CatalogSchemaInspector`, `resolve_default_catalog_id`,
`to_message_dicts`, and `to_protocol_version`).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from a2ui.core import A2uiCatalogError, CatalogApi, to_protocol_version
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.inference_formats import to_message_dicts
from a2ui.utils.experimental import (
    CatalogSchemaInspector,
    PropertyInfo,
    resolve_default_catalog_id,
)

A2UI_INFERENCE_OPEN_TAG = "<a2ui>"
A2UI_INFERENCE_CLOSE_TAG = "</a2ui>"

_VERSION_ORDER: dict[ProtocolVersion, int] = {
    ProtocolVersion.V0_8: 80,
    ProtocolVersion.V0_9: 90,
    ProtocolVersion.V0_9_1: 91,
    ProtocolVersion.V1_0: 100,
}

_MESSAGE_OPS = (
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
    "callRendererFunction",
    "beginRendering",
    "surfaceUpdate",
    "dataModelUpdate",
)


def is_at_least_v1_0(version: str | ProtocolVersion) -> bool:
    """Returns True if `version` is A2UI v1.0 or later."""
    pv = (
        version
        if isinstance(version, ProtocolVersion)
        else to_protocol_version(version)
    )
    return _VERSION_ORDER.get(pv, 0) >= _VERSION_ORDER[ProtocolVersion.V1_0]


def validate_catalogs(catalogs: Sequence[CatalogApi]) -> list[CatalogApi]:
    """Validates `catalogs` via `CatalogSchemaInspector.for_catalogs` and returns them as a list."""
    # `for_catalogs` enforces non-empty, unique catalog IDs, single protocol
    # version, no v0.8, and no multi-catalog before v1.0.
    CatalogSchemaInspector.for_catalogs(catalogs)
    return list(catalogs)


def catalogs_protocol_version(catalogs: Sequence[CatalogApi]) -> str:
    """Returns the canonical wire protocol version string for `catalogs`."""
    if not catalogs:
        raise A2uiCatalogError("At least one catalog is required.")
    return to_protocol_version(catalogs[0].protocol_version).value


def default_surface_catalog_id(catalogs: Sequence[CatalogApi]) -> str | None:
    """Returns the single catalog's ID, or `None` when multiple catalogs are active."""
    return resolve_default_catalog_id(catalogs)


def _merge_component_props(
    comp_schema: Mapping[str, Any], defs: Mapping[str, Any]
) -> dict[str, dict[str, Any]]:
    """Collects raw property schemas from `properties` and `allOf` branches."""
    merged: dict[str, dict[str, Any]] = {}

    def _visit(node: Any, depth: int = 0) -> None:
        if not isinstance(node, Mapping) or depth > 8:
            return
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            target = defs.get(ref[len("#/$defs/") :])
            if isinstance(target, Mapping):
                _visit(target, depth + 1)
        all_of = node.get("allOf")
        if isinstance(all_of, list):
            for sub in all_of:
                _visit(sub, depth + 1)
        props = node.get("properties")
        if isinstance(props, Mapping):
            for k, v in props.items():
                if isinstance(v, Mapping):
                    merged[str(k)] = dict(v)

    _visit(comp_schema)
    return merged


def _resolve_local_ref(schema: Any, defs: Mapping[str, Any]) -> Any:
    """Resolves a local `#/$defs/...` reference if present."""
    depth = 0
    cur = schema
    while isinstance(cur, Mapping) and depth < 8:
        ref = cur.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            target = defs.get(ref[len("#/$defs/") :])
            if isinstance(target, Mapping):
                cur = target
                depth += 1
                continue
        break
    return cur


def is_action_schema(schema: Any) -> bool:
    """Returns True if `schema` represents an A2UI `Action` slot."""
    if not isinstance(schema, Mapping):
        return False
    ref = schema.get("$ref")
    if isinstance(ref, str) and (ref == "Action" or ref.endswith("/Action")):
        return True
    props = schema.get("properties")
    if isinstance(props, Mapping) and "event" in props and "functionCall" in props:
        return True
    for combinator in ("oneOf", "anyOf", "allOf"):
        subs = schema.get(combinator)
        if isinstance(subs, list) and any(is_action_schema(sub) for sub in subs):
            return True
    return False


class VerticalCatalogView:
    """Read-only view over one `CatalogApi` backed by `CatalogSchemaInspector` and `to_json()`."""

    def __init__(self, catalog: CatalogApi, inspector: CatalogSchemaInspector) -> None:
        self.catalog_model = catalog
        self.inspector = inspector
        self.catalog_id = inspector.catalog_id
        self.protocol_version = inspector.protocol_version
        raw_doc = catalog.to_json()
        self.catalog: Mapping[str, Any] = (
            raw_doc if isinstance(raw_doc, Mapping) else {}
        )
        raw_defs = self.catalog.get("$defs")
        self._defs: Mapping[str, Any] = (
            raw_defs if isinstance(raw_defs, Mapping) else {}
        )
        raw_components = self.catalog.get("components")
        self.components: Mapping[str, Any] = (
            raw_components if isinstance(raw_components, Mapping) else {}
        )
        raw_functions = self.catalog.get("functions")
        self.functions: Mapping[str, Any] = (
            raw_functions if isinstance(raw_functions, Mapping) else {}
        )
        self._comp_props_cache: dict[str, dict[str, dict[str, Any]]] = {}
        self._prop_info_map_cache: dict[str, dict[str, PropertyInfo]] = {}

    @property
    def component_properties(self) -> dict[str, list[str]]:
        """Map from component name to ordered non-structural property names."""
        return {
            name: list(self.inspector.component_properties(name))
            for name in self.inspector.component_names()
        }

    @property
    def function_properties(self) -> dict[str, list[str]]:
        """Map from function name to ordered argument property names."""
        return {
            str(name): self.get_function_properties(str(name))
            for name in self.functions
        }

    def _raw_comp_props(self, comp_name: str) -> dict[str, dict[str, Any]]:
        cached = self._comp_props_cache.get(comp_name)
        if cached is not None:
            return cached
        comp_schema = self.components.get(comp_name)
        merged = (
            _merge_component_props(comp_schema, self._defs)
            if isinstance(comp_schema, Mapping)
            else {}
        )
        self._comp_props_cache[comp_name] = merged
        return merged

    def _prop_info_map(self, comp_name: str) -> dict[str, PropertyInfo]:
        cached = self._prop_info_map_cache.get(comp_name)
        if cached is not None:
            return cached
        if comp_name not in self.components:
            return {}
        info_map = {
            info.name: info
            for info in self.inspector.component_property_infos(comp_name)
        }
        self._prop_info_map_cache[comp_name] = info_map
        return info_map

    def get_component_properties(self, comp_name: str) -> list[str]:
        if comp_name not in self.components:
            return []
        return list(self.inspector.component_properties(comp_name))

    def get_component_required(self, comp_name: str) -> list[str]:
        if comp_name not in self.components:
            return []
        return sorted(self.inspector.component_required(comp_name))

    def get_component_description(self, comp_name: str) -> str | None:
        if comp_name not in self.components:
            return None
        return self.inspector.component_description(comp_name)

    def is_checkable(self, comp_name: str) -> bool:
        if comp_name not in self.components:
            return False
        return self.inspector.is_checkable(comp_name)

    def allowed_parents(self, comp_name: str) -> tuple[str, ...]:
        if comp_name not in self.components:
            return ()
        return self.inspector.allowed_parents(comp_name)

    def get_property_info(self, comp_name: str, prop_name: str) -> PropertyInfo | None:
        return self._prop_info_map(comp_name).get(prop_name)

    def get_property_schema(
        self, comp_name: str, prop_name: str
    ) -> dict[str, Any] | None:
        raw = self._raw_comp_props(comp_name).get(prop_name)
        return dict(raw) if raw is not None else None

    def get_property_enum(self, comp_name: str, prop_name: str) -> list[Any] | None:
        info = self.get_property_info(comp_name, prop_name)
        if info is not None and info.enum_values:
            return list(info.enum_values)
        return None

    def resolve_item_schema(
        self, schema: Mapping[str, Any] | None
    ) -> dict[str, Any] | None:
        if not isinstance(schema, Mapping):
            return None
        resolved = _resolve_local_ref(schema, self._defs)
        if not isinstance(resolved, Mapping):
            return None
        items = resolved.get("items")
        if isinstance(items, Mapping):
            resolved_items = _resolve_local_ref(items, self._defs)
            return (
                dict(resolved_items)
                if isinstance(resolved_items, Mapping)
                else dict(items)
            )
        for combinator in ("oneOf", "anyOf", "allOf"):
            subs = resolved.get(combinator)
            if isinstance(subs, list):
                for sub in subs:
                    found = self.resolve_item_schema(sub)
                    if found is not None:
                        return found
        return None

    def resolve_property_schema(
        self, schema: Mapping[str, Any] | None, prop_name: str
    ) -> dict[str, Any] | None:
        if not isinstance(schema, Mapping):
            return None
        resolved = _resolve_local_ref(schema, self._defs)
        if not isinstance(resolved, Mapping):
            return None
        props = resolved.get("properties")
        if isinstance(props, Mapping) and prop_name in props:
            sub = _resolve_local_ref(props[prop_name], self._defs)
            return dict(sub) if isinstance(sub, Mapping) else None
        for combinator in ("oneOf", "anyOf", "allOf"):
            subs = resolved.get(combinator)
            if isinstance(subs, list):
                for sub in subs:
                    found = self.resolve_property_schema(sub, prop_name)
                    if found is not None:
                        return found
        return None

    def _function_args_schema(self, fn_name: str) -> Mapping[str, Any]:
        fn_schema = self.functions.get(fn_name)
        if not isinstance(fn_schema, Mapping):
            return {}
        props = fn_schema.get("properties")
        if isinstance(props, Mapping):
            args = props.get("args")
            if isinstance(args, Mapping):
                resolved = _resolve_local_ref(args, self._defs)
                return resolved if isinstance(resolved, Mapping) else args
        # Shorthand function schemas (e.g. {"properties": {"url": ...}})
        if isinstance(props, Mapping) and "call" not in props and "@call" not in props:
            return fn_schema
        return {}

    def get_function_properties(self, fn_name: str) -> list[str]:
        args_schema = self._function_args_schema(fn_name)
        props = args_schema.get("properties")
        if not isinstance(props, Mapping):
            return []
        raw_names = [str(k) for k in props.keys()]

        def _sort_key(item: tuple[int, str]) -> tuple[int, int]:
            idx, name = item
            ps = props.get(name)
            pos = (
                ps.get("positionalIndex", 999)
                if isinstance(ps, Mapping)
                and isinstance(ps.get("positionalIndex"), int)
                else 999
            )
            return (pos, idx)

        return [name for _, name in sorted(enumerate(raw_names), key=_sort_key)]

    def get_function_required(self, fn_name: str) -> list[str]:
        args_schema = self._function_args_schema(fn_name)
        req = args_schema.get("required")
        if isinstance(req, Sequence) and not isinstance(req, (str, bytes)):
            return [str(r) for r in req]
        return []

    def get_function_property_schema(
        self, fn_name: str, prop_name: str
    ) -> dict[str, Any] | None:
        args_schema = self._function_args_schema(fn_name)
        props = args_schema.get("properties")
        if isinstance(props, Mapping) and isinstance(props.get(prop_name), Mapping):
            return dict(props[prop_name])
        return None

    def get_function_description(self, fn_name: str) -> str | None:
        fn_schema = self.functions.get(fn_name)
        if isinstance(fn_schema, Mapping):
            desc = fn_schema.get("description")
            if isinstance(desc, str) and desc:
                return desc
        return None

    def get_function_return_type(self, fn_name: str) -> str | None:
        fn_schema = self.functions.get(fn_name)
        if not isinstance(fn_schema, Mapping):
            return None
        direct = fn_schema.get("returnType")
        if isinstance(direct, str) and direct:
            return direct
        props = fn_schema.get("properties")
        if isinstance(props, Mapping):
            ret = props.get("returnType")
            if isinstance(ret, Mapping):
                const = ret.get("const")
                if isinstance(const, str) and const:
                    return const
                enum = ret.get("enum")
                if (
                    isinstance(enum, list)
                    and len(enum) == 1
                    and isinstance(enum[0], str)
                ):
                    return enum[0]
        return None


def build_catalog_views(
    catalogs: Sequence[CatalogApi],
) -> dict[str, VerticalCatalogView]:
    """Builds an ordered map of `VerticalCatalogView`s for validated `catalogs`."""
    inspectors = CatalogSchemaInspector.for_catalogs(catalogs)
    return {
        c.catalog_id: VerticalCatalogView(c, inspectors[c.catalog_id]) for c in catalogs
    }


def catalogs_defining(
    views: Mapping[str, VerticalCatalogView],
    kind: Literal["component", "function"],
    name: str,
) -> list[str]:
    """Returns catalog IDs defining component or function `name`."""
    return [
        cat_id
        for cat_id, view in views.items()
        if name in (view.components if kind == "component" else view.functions)
    ]


@dataclass(frozen=True)
class CoalescedMessage:
    """Single A2UI wire message paired with its operation key and surface default catalog ID."""

    operation: str
    message: dict[str, Any]
    surface_catalog_id: str | None


def coalesce_surface_messages(
    payload: (
        Sequence[AgentToRendererMessage | Mapping[str, Any]]
        | AgentToRendererMessage
        | Mapping[str, Any]
    ),
) -> list[CoalescedMessage]:
    """Normalizes a payload into `CoalescedMessage` entries tracking surface default catalog IDs."""
    if isinstance(payload, Mapping) or not isinstance(payload, Sequence):
        raw_list = to_message_dicts([payload])
    else:
        raw_list = to_message_dicts(payload)

    surface_catalogs: dict[str, str | None] = {}
    result: list[CoalescedMessage] = []
    for msg in raw_list:
        op = next((k for k in _MESSAGE_OPS if k in msg), "")
        if not op:
            continue
        body = msg.get(op)
        surf_id = (
            body.get("surfaceId")
            if isinstance(body, Mapping) and isinstance(body.get("surfaceId"), str)
            else None
        )
        if op in ("createSurface", "beginRendering") and surf_id is not None:
            cat_id = (
                body.get("catalogId")
                if isinstance(body, Mapping) and isinstance(body.get("catalogId"), str)
                else None
            )
            surface_catalogs[surf_id] = cat_id
        surf_cat = surface_catalogs.get(surf_id) if surf_id is not None else None
        result.append(
            CoalescedMessage(
                operation=op,
                message=msg,
                surface_catalog_id=surf_cat,
            )
        )
        if op == "deleteSurface" and surf_id is not None:
            surface_catalogs.pop(surf_id, None)
    return result
