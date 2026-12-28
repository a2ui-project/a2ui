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

"""Bidirectional wire-to-AST deserialization for A2UI typesafe builders."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
import json
from typing import TYPE_CHECKING, Any, Literal, Protocol, TypeAlias
import warnings

from pydantic import BaseModel, ValidationError

from a2ui.core import A2uiValidationError
from a2ui.core.schema.v0_9 import (
    DataBinding as _CoreDataBindingV09,
    FunctionCall as _CoreFunctionCallV09,
)
from a2ui.core.schema.v1_0 import (
    DataBinding as _CoreDataBindingV10,
    FunctionCall as _CoreFunctionCallV10,
)

from .base_node import ComponentBuilderNode, ComponentRef, UnknownComponent
from .child import DESERIALIZE_CONTEXT_KEY
from .open_enum import OPEN_ENUM_KEY

if TYPE_CHECKING:
    from .tree import ComponentTree

_ENVELOPE_KEYS = frozenset({
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
    "callRendererFunction",
    "callFunction",
    "agentFunctionResponse",
    "beginRendering",
    "surfaceUpdate",
    "dataModelUpdate",
})

_V0_8_ENVELOPE_KEYS = frozenset({
    "beginRendering",
    "surfaceUpdate",
    "dataModelUpdate",
})

_VERSION_FAMILIES: dict[str, frozenset[str]] = {
    "0.9": frozenset({"0.9", "v0.9", "0.9.1", "v0.9.1"}),
    "1.0": frozenset({"1.0", "v1.0"}),
}

_UNSUPPORTED_VERSIONS = frozenset({"0.8", "v0.8"})


class _DeserializeAbort(Exception):
    """Internal abort signal bypassing Pydantic's ``ValueError`` union fallback."""

    def __init__(self, error: A2uiValidationError) -> None:
        super().__init__(str(error))
        self.error = error


class CatalogModuleProtocol(Protocol):
    """Structural type for a generated builder catalog module."""

    @property
    def CATALOG_COMPONENTS(self) -> Mapping[str, type[ComponentBuilderNode]]:
        ...


CatalogEntry: TypeAlias = (
    CatalogModuleProtocol
    | Mapping[str, type[ComponentBuilderNode]]
    | Mapping[str, Mapping[str, type[ComponentBuilderNode]]]
    | type[ComponentBuilderNode]
)

CatalogRegistryInput: TypeAlias = CatalogEntry | Sequence[CatalogEntry]


@dataclass
class _CatalogRegistry:
    """Multi-catalog lookup table mapping ``(catalog_id, component_name)`` to builder classes."""

    by_catalog: dict[str, dict[str, type[ComponentBuilderNode]]] = field(
        default_factory=dict
    )
    unscoped_by_name: dict[str, list[type[ComponentBuilderNode]]] = field(
        default_factory=dict
    )

    def register(
        self,
        comp_name: str,
        cls: type[ComponentBuilderNode],
        *,
        catalog_id: str | None = None,
    ) -> None:
        if catalog_id:
            self.by_catalog.setdefault(catalog_id, {})[comp_name] = cls
        else:
            bucket = self.unscoped_by_name.setdefault(comp_name, [])
            if cls not in bucket:
                bucket.append(cls)

    def _unscoped_candidates(self, comp_name: str) -> list[type[ComponentBuilderNode]]:
        candidates: list[type[ComponentBuilderNode]] = []
        for catalog_map in self.by_catalog.values():
            cls = catalog_map.get(comp_name)
            if cls is not None and cls not in candidates:
                candidates.append(cls)
        for cls in self.unscoped_by_name.get(comp_name, ()):
            if cls not in candidates:
                candidates.append(cls)
        return candidates

    def lookup(
        self,
        comp_name: str,
        *,
        effective_catalog_id: str | None,
    ) -> tuple[type[ComponentBuilderNode] | None, str | None]:
        """Resolves ``(component_class, failure_reason)`` for a wire component."""
        if effective_catalog_id is not None:
            catalog_map = self.by_catalog.get(effective_catalog_id)
            if catalog_map is None:
                return (
                    None,
                    f"Catalog {effective_catalog_id!r} is not registered.",
                )
            cls = catalog_map.get(comp_name)
            if cls is None:
                return (
                    None,
                    (
                        f"Unknown component {comp_name!r} (not defined in catalog"
                        f" {effective_catalog_id!r})."
                    ),
                )
            return cls, None

        candidates = self._unscoped_candidates(comp_name)
        if not candidates:
            return None, f"Unknown component {comp_name!r}."
        if len(candidates) > 1:
            return (
                None,
                (
                    f"Component {comp_name!r} is defined in multiple catalogs; specify"
                    " '@catalogId' or surface 'catalogId' to disambiguate."
                ),
            )
        return candidates[0], None


def _component_name_of(cls: type[ComponentBuilderNode]) -> str:
    field_info = cls.model_fields.get("component")
    default = field_info.default if field_info is not None else None
    if isinstance(default, str) and default:
        return default
    raise A2uiValidationError(
        f"Builder class {cls.__name__!r} does not declare a non-empty 'component'"
        " discriminator default."
    )


def _ingest_registry_entry(registry: _CatalogRegistry, entry: Any) -> None:
    if isinstance(entry, type) and issubclass(entry, ComponentBuilderNode):
        comp_name = _component_name_of(entry)
        cid = getattr(entry, "_default_catalog_id", None)
        registry.register(
            comp_name,
            entry,
            catalog_id=cid if isinstance(cid, str) and cid else None,
        )
        return

    if hasattr(entry, "CATALOG_COMPONENTS"):
        comps = getattr(entry, "CATALOG_COMPONENTS")
        if not isinstance(comps, Mapping):
            raise A2uiValidationError(
                "Catalog module 'CATALOG_COMPONENTS' must be a mapping."
            )
        raw_cid = getattr(entry, "CATALOG_ID", None)
        mod_cid = raw_cid if isinstance(raw_cid, str) and raw_cid else None
        for name, cls in comps.items():
            if not isinstance(name, str) or not name:
                raise A2uiValidationError(
                    f"Catalog component name must be a non-empty string, got {name!r}."
                )
            if not (isinstance(cls, type) and issubclass(cls, ComponentBuilderNode)):
                raise A2uiValidationError(
                    f"Catalog component {name!r} must be a ComponentBuilderNode"
                    " subclass."
                )
            if mod_cid is not None:
                entry_cid: str | None = mod_cid
            else:
                cls_cid = getattr(cls, "_default_catalog_id", None)
                entry_cid = cls_cid if isinstance(cls_cid, str) and cls_cid else None
            registry.register(name, cls, catalog_id=entry_cid)
        return

    if isinstance(entry, Mapping):
        for key, val in entry.items():
            if isinstance(val, Mapping):
                if not isinstance(key, str) or not key:
                    raise A2uiValidationError(
                        "Catalog registry catalog_id keys must be non-empty strings,"
                        f" got {key!r}."
                    )
                for name, cls in val.items():
                    if not isinstance(name, str) or not name:
                        raise A2uiValidationError(
                            "Catalog component names must be non-empty strings,"
                            f" got {name!r}."
                        )
                    if not (
                        isinstance(cls, type) and issubclass(cls, ComponentBuilderNode)
                    ):
                        raise A2uiValidationError(
                            f"Catalog component {name!r} must be a"
                            " ComponentBuilderNode subclass."
                        )
                    registry.register(name, cls, catalog_id=key)
            elif isinstance(val, type) and issubclass(val, ComponentBuilderNode):
                if not isinstance(key, str) or not key:
                    raise A2uiValidationError(
                        "Catalog component names must be non-empty strings,"
                        f" got {key!r}."
                    )
                raw_cid = getattr(val, "_default_catalog_id", None)
                cid = raw_cid if isinstance(raw_cid, str) and raw_cid else None
                registry.register(key, val, catalog_id=cid)
            else:
                raise A2uiValidationError(
                    f"Unsupported catalog registry mapping entry for {key!r}:"
                    f" {type(val).__name__}."
                )
        return

    if isinstance(entry, Sequence) and not isinstance(entry, (str, bytes, bytearray)):
        for item in entry:
            _ingest_registry_entry(registry, item)
        return

    raise A2uiValidationError(
        f"Unsupported catalog registry entry: {type(entry).__name__}."
    )


def _build_registry(catalogs: CatalogRegistryInput) -> _CatalogRegistry:
    registry = _CatalogRegistry()
    _ingest_registry_entry(registry, catalogs)
    return registry


def _to_plain_dict(item: Any) -> Any:
    if isinstance(item, BaseModel):
        return item.model_dump(by_alias=True, exclude_none=True)
    if isinstance(item, Mapping):
        return dict(item)
    return item


def _check_envelope_version(
    envelope: Mapping[str, Any], expected_family: str | None
) -> None:
    raw_version = envelope.get("version")
    if raw_version is None:
        return
    if not isinstance(raw_version, str):
        raise A2uiValidationError(
            f"Envelope 'version' must be a string, got {type(raw_version).__name__}."
        )
    if raw_version in _UNSUPPORTED_VERSIONS:
        raise A2uiValidationError(
            f"A2UI {raw_version!r} envelopes are not supported by the builder"
            " deserializer."
        )
    if expected_family is None:
        return
    accepted = _VERSION_FAMILIES.get(expected_family)
    if accepted is not None and raw_version not in accepted:
        raise A2uiValidationError(
            f"Envelope version {raw_version!r} does not match expected protocol"
            f" version {expected_family!r}."
        )


def _validate_component_list(
    raw_components: Any,
    *,
    by_id: dict[str, dict[str, Any]],
    allow_replace_existing: bool,
) -> None:
    if not isinstance(raw_components, Sequence) or isinstance(
        raw_components, (str, bytes, bytearray)
    ):
        raise A2uiValidationError("Expected 'components' to be a sequence of objects.")
    seen_in_batch: set[str] = set()
    for index, raw in enumerate(raw_components):
        item = _to_plain_dict(raw)
        if not isinstance(item, dict):
            raise A2uiValidationError(
                f"Component at index {index} must be an object, got"
                f" {type(raw).__name__}."
            )
        comp_id = item.get("id")
        if not isinstance(comp_id, str) or not comp_id:
            raise A2uiValidationError(
                f"Component at index {index} must have a non-empty string 'id'."
            )
        comp_name = item.get("component")
        if not isinstance(comp_name, str) or not comp_name:
            raise A2uiValidationError(
                f"Component {comp_id!r} must have a non-empty string 'component'."
            )
        if comp_id in seen_in_batch or (
            not allow_replace_existing and comp_id in by_id
        ):
            raise A2uiValidationError(
                f"Duplicate component id {comp_id!r} in component list."
            )
        seen_in_batch.add(comp_id)
        by_id[comp_id] = item


def _extract_payload(
    payload: Any,
    *,
    surface_id_filter: str | None,
    expected_family: str | None,
) -> tuple[dict[str, dict[str, Any]], str | None, str | None]:
    """Normalizes wire input into ``(by_id, surface_id, surface_catalog_id)``."""
    data = payload
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except json.JSONDecodeError as exc:
            raise A2uiValidationError(f"Invalid JSON payload: {exc}") from exc

    data = _to_plain_dict(data)

    if isinstance(data, dict):
        if any(k in data for k in _ENVELOPE_KEYS):
            return _extract_from_envelopes(
                [data],
                surface_id_filter=surface_id_filter,
                expected_family=expected_family,
            )
        if "component" in data or "id" in data:
            by_id: dict[str, dict[str, Any]] = {}
            _validate_component_list([data], by_id=by_id, allow_replace_existing=False)
            return by_id, surface_id_filter, None
        raise A2uiValidationError(
            "Expected an A2UI message envelope or component object, got keys:"
            f" {sorted(data)}."
        )

    if isinstance(data, Sequence) and not isinstance(data, (str, bytes, bytearray)):
        items = [_to_plain_dict(entry) for entry in data]
        if not items:
            return {}, surface_id_filter, None
        has_envelopes = any(
            isinstance(item, dict) and any(k in item for k in _ENVELOPE_KEYS)
            for item in items
        )
        has_components = any(
            isinstance(item, dict)
            and ("component" in item or "id" in item)
            and not any(k in item for k in _ENVELOPE_KEYS)
            for item in items
        )
        if has_envelopes and has_components:
            raise A2uiValidationError(
                "Cannot mix A2UI message envelopes and raw component objects in the"
                " same sequence."
            )
        if has_envelopes:
            return _extract_from_envelopes(
                items,
                surface_id_filter=surface_id_filter,
                expected_family=expected_family,
            )
        by_id = {}
        _validate_component_list(items, by_id=by_id, allow_replace_existing=False)
        return by_id, surface_id_filter, None

    raise A2uiValidationError(
        f"Unsupported payload type for deserialize: {type(data).__name__}."
    )


def _select_surface_id(
    body: Any,
    *,
    envelope_key: str,
    surface_id_filter: str | None,
    seen_surfaces: set[str],
) -> str | None:
    """Validates an envelope body and ``surfaceId``, returning ``None`` if filtered out."""
    if not isinstance(body, Mapping):
        raise A2uiValidationError(f"{envelope_key!r} body must be an object.")
    sid = body.get("surfaceId")
    if not isinstance(sid, str) or not sid:
        raise A2uiValidationError(
            f"{envelope_key!r} requires a non-empty string 'surfaceId'."
        )
    if surface_id_filter is not None and sid != surface_id_filter:
        return None
    seen_surfaces.add(sid)
    if len(seen_surfaces) > 1:
        raise A2uiValidationError(
            "Payload contains envelopes for multiple surfaces"
            f" ({sorted(seen_surfaces)}); pass 'surface_id' to select one."
        )
    return sid


def _extract_from_envelopes(
    envelopes: Sequence[Any],
    *,
    surface_id_filter: str | None,
    expected_family: str | None,
) -> tuple[dict[str, dict[str, Any]], str | None, str | None]:
    by_id: dict[str, dict[str, Any]] = {}
    seen_surfaces: set[str] = set()
    active_surface_id: str | None = surface_id_filter
    active_catalog_id: str | None = None

    for index, raw_env in enumerate(envelopes):
        if not isinstance(raw_env, dict):
            raise A2uiValidationError(
                f"Message envelope at index {index} must be an object, got"
                f" {type(raw_env).__name__}."
            )
        if any(k in raw_env for k in _V0_8_ENVELOPE_KEYS):
            raise A2uiValidationError(
                "A2UI v0.8 envelopes are not supported by the builder deserializer."
            )
        matched_env_keys = [k for k in _ENVELOPE_KEYS if k in raw_env]
        if len(matched_env_keys) > 1:
            raise A2uiValidationError(
                f"Message envelope at index {index} must contain at most one message"
                f" key, got {sorted(matched_env_keys)}."
            )
        _check_envelope_version(raw_env, expected_family)

        if "createSurface" in raw_env:
            body = raw_env["createSurface"]
            sid = _select_surface_id(
                body,
                envelope_key="createSurface",
                surface_id_filter=surface_id_filter,
                seen_surfaces=seen_surfaces,
            )
            if sid is None:
                continue
            active_surface_id = sid
            by_id.clear()
            raw_cid = body.get("catalogId")
            if raw_cid is not None and (not isinstance(raw_cid, str) or not raw_cid):
                raise A2uiValidationError(
                    "'createSurface.catalogId' must be a non-empty string."
                )
            active_catalog_id = raw_cid
            if "components" in body and body["components"] is not None:
                _validate_component_list(
                    body["components"], by_id=by_id, allow_replace_existing=False
                )
            continue

        if "updateComponents" in raw_env:
            body = raw_env["updateComponents"]
            sid = _select_surface_id(
                body,
                envelope_key="updateComponents",
                surface_id_filter=surface_id_filter,
                seen_surfaces=seen_surfaces,
            )
            if sid is None:
                continue
            active_surface_id = sid
            if "components" not in body or body["components"] is None:
                raise A2uiValidationError(
                    "'updateComponents' requires a non-null 'components' list."
                )
            _validate_component_list(
                body["components"], by_id=by_id, allow_replace_existing=True
            )
            continue

        if "deleteSurface" in raw_env:
            body = raw_env["deleteSurface"]
            sid = _select_surface_id(
                body,
                envelope_key="deleteSurface",
                surface_id_filter=surface_id_filter,
                seen_surfaces=seen_surfaces,
            )
            if sid is None:
                continue
            active_surface_id = sid
            by_id.clear()
            active_catalog_id = None
            continue

        if any(
            k in raw_env
            for k in (
                "updateDataModel",
                "callRendererFunction",
                "callFunction",
                "agentFunctionResponse",
            )
        ):
            continue

        raise A2uiValidationError(
            f"Unsupported message envelope at index {index} with keys"
            f" {sorted(raw_env)}."
        )

    return by_id, active_surface_id, active_catalog_id


def _validate_lenient_expression_extras(
    node: ComponentBuilderNode,
    *,
    is_v1_0: bool,
) -> None:
    """Rejects contradictory wire expression extras on direct DataBinding/FunctionCall slots.

    Builder ``Dynamic*`` and ``CheckRule`` aliases enforce these guards via
    ``Annotated`` validators, while direct ``DataBinding`` slots (such as
    ``Icon.name`` or custom builder fields) re-export ``a2ui_core``'s
    ``DataBinding`` directly and need the same lenient-mode guard here.
    """
    seen: set[int] = set()

    def _walk(val: Any) -> None:
        if val is None or isinstance(val, (str, bytes, bytearray, int, float, bool)):
            return
        if isinstance(val, ComponentBuilderNode):
            return
        obj_id = id(val)
        if obj_id in seen:
            return
        seen.add(obj_id)

        if is_v1_0:
            if isinstance(val, (_CoreDataBindingV10, _CoreFunctionCallV10)):
                extras = getattr(val, "model_extra", None)
                if extras:
                    reserved = sorted(
                        k
                        for k in extras
                        if k.startswith("@") and not k.startswith("@@")
                    )
                    if reserved:
                        kind = (
                            "DataBinding"
                            if isinstance(val, _CoreDataBindingV10)
                            else "FunctionCall"
                        )
                        raise _DeserializeAbort(
                            A2uiValidationError(
                                f"Failed to deserialize component {node.id!r}"
                                f" ({node.component!r}): {kind} cannot contain"
                                f" reserved '@' keys: {', '.join(reserved)}."
                            )
                        )
        else:
            if isinstance(val, _CoreDataBindingV09):
                extras = getattr(val, "model_extra", None)
                if extras and "call" in extras:
                    raise _DeserializeAbort(
                        A2uiValidationError(
                            f"Failed to deserialize component {node.id!r}"
                            f" ({node.component!r}): DataBinding cannot also"
                            " contain 'call'."
                        )
                    )
            elif isinstance(val, _CoreFunctionCallV09):
                extras = getattr(val, "model_extra", None)
                if extras and "path" in extras:
                    raise _DeserializeAbort(
                        A2uiValidationError(
                            f"Failed to deserialize component {node.id!r}"
                            f" ({node.component!r}): FunctionCall cannot also"
                            " contain 'path'."
                        )
                    )

        if isinstance(val, BaseModel):
            for field_name in type(val).model_fields:
                _walk(getattr(val, field_name, None))
            if val.model_extra:
                for extra_val in val.model_extra.values():
                    _walk(extra_val)
        elif isinstance(val, Mapping):
            for item in val.values():
                _walk(item)
        elif isinstance(val, Sequence):
            for item in val:
                _walk(item)

    for field_name in type(node).model_fields:
        _walk(getattr(node, field_name, None))


class _DeserializeSession:
    """Single-pass memoized DFS resolver threaded through ``Child`` validators."""

    def __init__(
        self,
        *,
        by_id: Mapping[str, dict[str, Any]],
        registry: _CatalogRegistry,
        surface_catalog_id: str | None,
        strict: bool,
        is_v1_0: bool,
    ) -> None:
        self._by_id = by_id
        self._registry = registry
        self._surface_catalog_id = surface_catalog_id
        self._strict = strict
        self._is_v1_0 = is_v1_0
        self._active_stack: list[str] = []
        self._active_set: set[str] = set()
        self.resolved: dict[str, ComponentBuilderNode] = {}
        self.referenced_ids: set[str] = set()
        self.fallback_reasons: dict[str, None] = {}
        self._extra_mode: Literal["allow", "forbid"] = "forbid" if strict else "allow"
        ctx: dict[str, Any] = {DESERIALIZE_CONTEXT_KEY: self}
        if not strict:
            ctx[OPEN_ENUM_KEY] = True
        self._context = ctx

    def _effective_catalog_id(self, raw: Mapping[str, Any]) -> str | None:
        if not self._is_v1_0:
            return self._surface_catalog_id
        if "@catalogId" in raw:
            at_cid = raw["@catalogId"]
            if not isinstance(at_cid, str) or not at_cid:
                raise _DeserializeAbort(
                    A2uiValidationError(
                        f"Component {raw.get('id')!r} has invalid '@catalogId':"
                        f" {at_cid!r}."
                    )
                )
            return at_cid
        if self._surface_catalog_id is not None:
            return self._surface_catalog_id
        return None

    def resolve_child_id(self, component_id: str) -> ComponentBuilderNode:
        if not component_id:
            raise ValueError("Child component reference ID must be a non-empty string.")
        if component_id in self._by_id:
            self.referenced_ids.add(component_id)
            return self.resolve_node(component_id)
        return ComponentRef(id=component_id)

    def resolve_node(self, component_id: str) -> ComponentBuilderNode:
        if component_id in self._active_set:
            start = self._active_stack.index(component_id)
            cycle_path = " -> ".join([*self._active_stack[start:], component_id])
            raise _DeserializeAbort(
                A2uiValidationError(
                    f"Circular reference detected in component hierarchy: {cycle_path}."
                )
            )
        cached = self.resolved.get(component_id)
        if cached is not None:
            return cached

        raw = self._by_id[component_id]
        comp_name = raw["component"]
        effective_cid = self._effective_catalog_id(raw)
        target_cls, reason = self._registry.lookup(
            comp_name, effective_catalog_id=effective_cid
        )
        if target_cls is None:
            if self._strict:
                raise _DeserializeAbort(
                    A2uiValidationError(
                        f"Failed to deserialize component {component_id!r}: {reason}"
                    )
                )
            if reason is not None:
                self.fallback_reasons[reason] = None
            target_cls = UnknownComponent

        self._active_stack.append(component_id)
        self._active_set.add(component_id)
        try:
            node = target_cls.model_validate(
                raw,
                context=self._context,
                extra=("allow" if target_cls is UnknownComponent else self._extra_mode),
            )
        except ValidationError as exc:
            raise _DeserializeAbort(
                A2uiValidationError(
                    f"Failed to deserialize component {component_id!r} ({comp_name!r}):"
                    f" {exc}"
                )
            ) from exc
        finally:
            self._active_stack.pop()
            self._active_set.remove(component_id)

        if not self._strict and target_cls is not UnknownComponent:
            _validate_lenient_expression_extras(node, is_v1_0=self._is_v1_0)

        # Preserve wire absence of v1.0 `@catalogId` so deserialized unstamped
        # components (including aliased/proxy catalogs) round-trip without
        # injecting the builder class's self-stamp default.
        if (
            self._is_v1_0
            and target_cls is not UnknownComponent
            and "@catalogId" not in raw
        ):
            cat_field = target_cls.model_fields.get("catalog_id")
            if (
                cat_field is not None
                and (cat_field.serialization_alias or cat_field.alias) == "@catalogId"
                and (
                    "catalogId" not in raw or cat_field.validation_alias == "@catalogId"
                )
            ):
                object.__setattr__(node, "catalog_id", None)
                node.model_fields_set.discard("catalog_id")

        self.resolved[component_id] = node
        return node


def deserialize_component_tree(
    payload: Any,
    catalogs: CatalogRegistryInput,
    *,
    root_id: str | None = None,
    surface_id: str | None = None,
    catalog_id: str | None = None,
    strict: bool = False,
    version: str | None = None,
    _warning_stacklevel: int = 2,
) -> ComponentTree:
    """Deserializes flat A2UI wire components or message envelopes into a ``ComponentTree``.

    Args:
        payload: JSON string, flat component sequence, single component object,
            or one or more ``createSurface`` / ``updateComponents`` envelopes
            (dicts or typed ``a2ui_core`` models).
        catalogs: Catalog module(s), component-class mapping(s), or
            ``ComponentBuilderNode`` subclass(es) used to resolve components.
        root_id: Optional explicit primary root component ID.
        surface_id: Optional surface ID filter for multi-surface envelope batches.
        catalog_id: Optional explicit catalog ID that overrides
            ``createSurface.catalogId`` for unstamped components (and supplies
            the catalog ID when no ``createSurface`` envelope is present). A
            component's own v1.0 ``"@catalogId"`` still takes highest
            precedence: ``@catalogId`` > ``catalog_id`` >
            ``createSurface.catalogId``.
        strict: When ``True``, rejects unknown components, unknown enum values,
            unknown extra properties, and ambiguous unscoped component names.
            Defaults to ``False`` (forward-compatible lenient parsing; emits a
            deduplicated ``UserWarning`` whenever falling back to
            ``UnknownComponent``).
        version: Optional protocol version family (``"0.9"`` or ``"1.0"``) used
            to validate envelope versions and v1.0 ``@catalogId`` resolution.

    Returns:
        A ``ComponentTree`` with resolved typed nodes, preserving wire IDs for
        lossless mutation and re-flattening.
    """
    from .tree import ComponentTree

    if root_id is not None and (not isinstance(root_id, str) or not root_id):
        raise A2uiValidationError("'root_id' must be a non-empty string.")
    if surface_id is not None and (not isinstance(surface_id, str) or not surface_id):
        raise A2uiValidationError("'surface_id' must be a non-empty string.")
    if catalog_id is not None and (not isinstance(catalog_id, str) or not catalog_id):
        raise A2uiValidationError("'catalog_id' must be a non-empty string.")

    expected_family: str | None = None
    if version is not None:
        if not isinstance(version, str):
            raise A2uiValidationError(
                f"Unsupported builder protocol version {version!r}; expected '0.9'"
                " or '1.0'."
            )
        if version in _VERSION_FAMILIES["1.0"]:
            expected_family = "1.0"
        elif version in _VERSION_FAMILIES["0.9"]:
            expected_family = "0.9"
        else:
            raise A2uiValidationError(
                f"Unsupported builder protocol version {version!r}; expected '0.9'"
                " or '1.0'."
            )

    registry = _build_registry(catalogs)
    by_id, extracted_surface_id, extracted_catalog_id = _extract_payload(
        payload,
        surface_id_filter=surface_id,
        expected_family=expected_family,
    )
    effective_surface_id = (
        surface_id if surface_id is not None else extracted_surface_id
    )
    effective_catalog_id = (
        catalog_id if catalog_id is not None else extracted_catalog_id
    )

    if not by_id:
        if root_id is not None:
            raise A2uiValidationError(
                f"Root component {root_id!r} not found in empty payload."
            )
        return ComponentTree(
            root=None,
            surface_id=effective_surface_id,
            dangling_components=(),
            catalog_id=effective_catalog_id,
        )

    session = _DeserializeSession(
        by_id=by_id,
        registry=registry,
        surface_catalog_id=effective_catalog_id,
        strict=strict,
        is_v1_0=expected_family != "0.9",
    )

    try:
        for comp_id in by_id:
            session.resolve_node(comp_id)
    except _DeserializeAbort as abort:
        raise abort.error from abort.__cause__

    for reason in session.fallback_reasons:
        warnings.warn(
            f"Falling back to UnknownComponent: {reason}",
            UserWarning,
            stacklevel=_warning_stacklevel,
        )

    zero_in_degree = [
        comp_id for comp_id in by_id if comp_id not in session.referenced_ids
    ]

    primary_root_id: str | None
    if root_id is not None:
        if root_id not in session.resolved:
            raise A2uiValidationError(
                f"Root component {root_id!r} not found in payload."
            )
        primary_root_id = root_id
    elif "root" in zero_in_degree:
        primary_root_id = "root"
    elif len(zero_in_degree) == 1:
        primary_root_id = zero_in_degree[0]
    else:
        primary_root_id = None

    root_node = (
        session.resolved[primary_root_id] if primary_root_id is not None else None
    )
    dangling = [
        session.resolved[comp_id]
        for comp_id in zero_in_degree
        if comp_id != primary_root_id
    ]
    return ComponentTree(
        root=root_node,
        surface_id=effective_surface_id,
        dangling_components=dangling,
        catalog_id=effective_catalog_id,
    )
