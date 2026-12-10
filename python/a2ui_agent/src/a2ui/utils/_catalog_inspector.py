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

"""Read-only typed catalog schema inspection for extensions and formats."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Literal, TypeAlias

from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.core.common import to_protocol_version
from a2ui.core.schema import ProtocolVersion

from ._catalogs import check_mixed_catalogs, surface_catalog_id
from ._experimental import _warn, experimental
from ._schema_helper import (
    CatalogSchemaHelper,
    _ordered_component_sub_schemas,
    is_action_slot,
)

__all__ = [
    "CatalogSchemaInspector",
    "PropertyInfo",
    "PropertyKind",
    "PropertyValueType",
    "resolve_default_catalog_id",
]

PropertyKind: TypeAlias = Literal[
    "child",
    "child_list",
    "named_child_array",
    "action",
    "enum",
    "data_value",
    "literal",
    "structured",
]

PropertyValueType: TypeAlias = Literal[
    "string",
    "number",
    "boolean",
    "array",
    "object",
    "any",
]

_EXCLUDED_PROPERTIES = frozenset({
    "component",
    "id",
    "catalogId",
    "checks",
    "accessibility",
    "metadata",
    "@catalogId",
    "@checks",
    "@accessibility",
    "@metadata",
})


_STANDARD_CATALOG_ID_DESCRIPTION = (
    "The catalog ID for this component, overriding any surface-level default catalogId."
)


@dataclass(frozen=True)
class PropertyInfo:
    """Experimental typed description of a single component or macro property.

    Part of the experimental `CatalogSchemaInspector` API; scheduled to be
    superseded by canonical `CatalogModel` / `ComponentDefinition` in `a2ui-core`.
    """

    name: str
    required: bool
    kind: PropertyKind
    value_type: PropertyValueType | None = None
    is_integer: bool = False
    description: str | None = None
    enum_values: tuple[Any, ...] | None = None
    child_id_key: str | None = None
    label_key: str | None = None


def _collect_refs(schema: Mapping[str, Any]) -> list[str]:
    """Collects `$ref` targets from `schema` and its combinator sub-schemas."""
    refs: list[str] = []
    direct_ref = schema.get("$ref")
    if isinstance(direct_ref, str):
        refs.append(direct_ref)
    for combinator in ("oneOf", "anyOf", "allOf"):
        sub_list = schema.get(combinator)
        if isinstance(sub_list, Sequence) and not isinstance(sub_list, (str, bytes)):
            for sub in sub_list:
                if isinstance(sub, Mapping):
                    refs.extend(_collect_refs(sub))
    return refs


def _ref_matches(refs: Sequence[str], suffixes: tuple[str, ...]) -> bool:
    """Returns whether any `$ref` string ends with one of `suffixes`."""
    for ref in refs:
        for suffix in suffixes:
            if ref == suffix or ref.endswith(f"/{suffix}"):
                return True
    return False


def _combinator_objects(
    schema: Mapping[str, Any],
    combinators: tuple[str, ...] = ("oneOf", "anyOf", "allOf"),
) -> list[Mapping[str, Any]]:
    """Returns dict sub-schemas inside `oneOf`, `anyOf`, and `allOf` combinators."""
    objs: list[Mapping[str, Any]] = []
    for combinator in combinators:
        sub_list = schema.get(combinator)
        if isinstance(sub_list, Sequence) and not isinstance(sub_list, (str, bytes)):
            for sub in sub_list:
                if isinstance(sub, Mapping):
                    objs.append(sub)
                    objs.extend(_combinator_objects(sub, combinators))
    return objs


def _is_child_list_schema(prop_schema: Mapping[str, Any], refs: Sequence[str]) -> bool:
    """Returns whether a property schema represents an A2UI `ChildList`."""
    if _ref_matches(refs, ("ChildList",)):
        return True
    for sub in _combinator_objects(prop_schema):
        props = sub.get("properties")
        if isinstance(props, Mapping) and "componentId" in props and "path" in props:
            return True
    return False


def _is_action_schema(prop_schema: Mapping[str, Any], refs: Sequence[str]) -> bool:
    """Returns whether a property schema represents an A2UI `Action`."""
    return _ref_matches(refs, ("Action",)) or is_action_slot(prop_schema)


def _find_label_key(
    items_props: Mapping[str, Any],
    required_keys: Any,
    child_id_key: str,
) -> str | None:
    """Selects the label/title key from an array item object schema."""
    req_set = (
        set(required_keys)
        if isinstance(required_keys, Sequence)
        and not isinstance(required_keys, (str, bytes))
        else set()
    )
    other_keys = [str(k) for k in items_props if str(k) != child_id_key]
    for key in other_keys:
        if key in req_set:
            return key
    for key in other_keys:
        sub = items_props.get(key)
        if isinstance(sub, Mapping) and (
            sub.get("type") == "string"
            or _ref_matches(_collect_refs(sub), ("DynamicString", "DataBinding"))
        ):
            return key
    return other_keys[0] if other_keys else None


def _classify_named_child_array(
    prop_name: str,
    prop_schema: Mapping[str, Any],
    is_required: bool,
    description: str | None,
) -> PropertyInfo | None:
    """Detects an array of objects containing a child `ComponentId` reference."""
    if prop_schema.get("type") != "array":
        return None
    items = prop_schema.get("items")
    if not isinstance(items, Mapping):
        return None
    items_props = items.get("properties")
    if not isinstance(items_props, Mapping):
        return None
    child_id_key: str | None = None
    for field_name, field_schema in items_props.items():
        if isinstance(field_schema, Mapping) and _ref_matches(
            _collect_refs(field_schema), ("ComponentId", "Child")
        ):
            child_id_key = str(field_name)
            break
    if child_id_key is None:
        return None
    label_key = _find_label_key(items_props, items.get("required", ()), child_id_key)
    return PropertyInfo(
        name=prop_name,
        required=is_required,
        kind="named_child_array",
        description=description,
        child_id_key=child_id_key,
        label_key=label_key,
    )


def _single_primitive_to_value_type(prim_type: Any) -> PropertyValueType | None:
    """Maps a single JSON Schema primitive `type` string to a normalized type name."""
    if prim_type == "string":
        return "string"
    if prim_type in ("number", "integer"):
        return "number"
    if prim_type == "boolean":
        return "boolean"
    if prim_type == "array":
        return "array"
    if prim_type == "object":
        return "object"
    return None


def _primitive_to_value_type(prim_type: Any) -> PropertyValueType | None:
    """Maps a JSON Schema primitive `type` string or nullable type list to a normalized name."""
    if isinstance(prim_type, str):
        return _single_primitive_to_value_type(prim_type)
    if isinstance(prim_type, Sequence) and not isinstance(prim_type, (str, bytes)):
        non_null = [t for t in prim_type if t != "null"]
        if not non_null:
            return None
        mapped = [_single_primitive_to_value_type(t) for t in non_null]
        if all(m is not None for m in mapped):
            unique = set(mapped)
            if len(unique) == 1:
                return next(iter(unique))
    return None


def _schema_primitive_value_type(
    prop_schema: Mapping[str, Any],
) -> PropertyValueType | None:
    """Resolves a normalized primitive type from `prop_schema` or its `allOf` sub-schemas."""
    direct = _primitive_to_value_type(prop_schema.get("type"))
    if direct is not None:
        return direct
    all_of_types = {
        t
        for sub in _combinator_objects(prop_schema, ("allOf",))
        for t in (_primitive_to_value_type(sub.get("type")),)
        if t is not None
    }
    if len(all_of_types) == 1:
        return next(iter(all_of_types))
    return None


def _type_is_integer(raw_type: Any) -> bool:
    """Returns whether a JSON Schema `type` value or nullable type list is `integer`."""
    if raw_type == "integer":
        return True
    if isinstance(raw_type, Sequence) and not isinstance(raw_type, (str, bytes)):
        non_null = [t for t in raw_type if t != "null"]
        return bool(non_null) and all(t == "integer" for t in non_null)
    return False


def _is_null_branch(schema: Mapping[str, Any]) -> bool:
    """Returns whether `schema` represents only JSON `null`."""
    if any(k in schema for k in ("$ref", "oneOf", "anyOf", "allOf", "enum")):
        return False
    return (schema.get("type") == "null" and "const" not in schema) or (
        "const" in schema and schema["const"] is None and "type" not in schema
    )


def _is_ignored_integer_union_branch(schema: Mapping[str, Any]) -> bool:
    """Returns whether a union branch is null or a DataBinding/FunctionCall wrapper."""
    if _is_null_branch(schema):
        return True
    ref = schema.get("$ref")
    return (
        isinstance(ref, str)
        and "type" not in schema
        and _ref_matches((ref,), ("DataBinding", "FunctionCall"))
    )


def _is_integer_schema(prop_schema: Mapping[str, Any]) -> bool:
    """Returns whether `prop_schema` strictly specifies `integer` (ignoring null/binding branches)."""
    if _type_is_integer(prop_schema.get("type")):
        return True
    all_of = prop_schema.get("allOf")
    if isinstance(all_of, Sequence) and not isinstance(all_of, (str, bytes)):
        if any(isinstance(sub, Mapping) and _is_integer_schema(sub) for sub in all_of):
            return True
    for combinator in ("oneOf", "anyOf"):
        branches = prop_schema.get(combinator)
        if not isinstance(branches, Sequence) or isinstance(branches, (str, bytes)):
            continue
        value_branches = [
            sub
            for sub in branches
            if isinstance(sub, Mapping) and not _is_ignored_integer_union_branch(sub)
        ]
        if value_branches and all(_is_integer_schema(sub) for sub in value_branches):
            return True
    return False


def _resolve_data_value_type(
    prop_schema: Mapping[str, Any], refs: Sequence[str]
) -> PropertyValueType | None:
    """Determines the data value type for a bindable `data_value` property."""
    ref_type_pairs: tuple[tuple[tuple[str, ...], PropertyValueType], ...] = (
        (("DynamicString",), "string"),
        (("DynamicNumber",), "number"),
        (("DynamicBoolean",), "boolean"),
        (("DynamicStringList",), "array"),
        (("DynamicValue",), "any"),
    )
    matched_types = {
        val_type
        for suffixes, val_type in ref_type_pairs
        if _ref_matches(refs, suffixes)
    }
    if matched_types:
        if len(matched_types) == 1:
            return next(iter(matched_types))
        return "any"
    if not _ref_matches(refs, ("DataBinding",)):
        return None
    direct = _primitive_to_value_type(prop_schema.get("type"))
    if direct is not None:
        return direct
    sub_types = {
        t
        for sub in _combinator_objects(prop_schema)
        for t in (_primitive_to_value_type(sub.get("type")),)
        if t is not None
    }
    if len(sub_types) == 1:
        return next(iter(sub_types))
    return "any"


def _extract_enum_values(
    prop_schema: Mapping[str, Any],
    helper_enum: Sequence[Any] | None = None,
) -> tuple[Any, ...] | None:
    """Extracts static enum values from helper metadata or direct schema."""
    if helper_enum:
        return tuple(helper_enum)
    direct = prop_schema.get("enum")
    if isinstance(direct, Sequence) and not isinstance(direct, (str, bytes)) and direct:
        return tuple(direct)
    return None


def _has_non_enum_branch(prop_schema: Mapping[str, Any]) -> bool:
    """Returns whether any `oneOf`/`anyOf` branch accepts a non-null, non-enum value."""
    for sub in _combinator_objects(prop_schema, ("oneOf", "anyOf")):
        if sub.get("enum") is not None or "const" in sub or _is_null_branch(sub):
            continue
        if (
            "$ref" in sub
            or sub.get("type") is not None
            or isinstance(sub.get("properties"), Mapping)
            or "items" in sub
        ):
            return True
    return False


def _classify_property_schema(
    prop_name: str,
    prop_schema: Mapping[str, Any],
    *,
    required: bool,
    helper_enum: Sequence[Any] | None = None,
) -> PropertyInfo:
    """Classifies a raw component or macro property JSON Schema into `PropertyInfo`."""
    raw_desc = prop_schema.get("description")
    description = str(raw_desc) if isinstance(raw_desc, str) and raw_desc else None
    refs = _collect_refs(prop_schema)
    if _is_child_list_schema(prop_schema, refs):
        return PropertyInfo(
            name=prop_name,
            required=required,
            kind="child_list",
            description=description,
        )
    named_array = _classify_named_child_array(
        prop_name, prop_schema, required, description
    )
    if named_array is not None:
        return named_array
    if _ref_matches(refs, ("ComponentId", "Child")):
        return PropertyInfo(
            name=prop_name, required=required, kind="child", description=description
        )
    if _is_action_schema(prop_schema, refs):
        return PropertyInfo(
            name=prop_name, required=required, kind="action", description=description
        )
    is_int = _is_integer_schema(prop_schema)
    enum_values = _extract_enum_values(prop_schema, helper_enum)
    value_type = _resolve_data_value_type(prop_schema, refs)
    if (
        enum_values is not None
        and value_type is None
        and not _has_non_enum_branch(prop_schema)
    ):
        return PropertyInfo(
            name=prop_name,
            required=required,
            kind="enum",
            description=description,
            enum_values=enum_values,
        )
    if value_type is not None:
        return PropertyInfo(
            name=prop_name,
            required=required,
            kind="data_value",
            value_type=value_type,
            is_integer=is_int,
            description=description,
            enum_values=enum_values,
        )
    prim_type = _schema_primitive_value_type(prop_schema)
    if prim_type in ("string", "number", "boolean"):
        return PropertyInfo(
            name=prop_name,
            required=required,
            kind="literal",
            value_type=prim_type,
            is_integer=is_int,
            description=description,
            enum_values=enum_values,
        )
    return PropertyInfo(
        name=prop_name,
        required=required,
        kind="structured",
        value_type=prim_type or "any",
        is_integer=is_int,
        description=description,
        enum_values=enum_values,
    )


def _extract_string_tuple(comp_schema: Mapping[str, Any], key: str) -> tuple[str, ...]:
    """Reads a tuple of strings from a component schema hierarchy hint key."""
    raw = comp_schema.get(key)
    if isinstance(raw, Sequence) and not isinstance(raw, (str, bytes)):
        return tuple(str(item) for item in raw)
    return ()


@experimental
class CatalogSchemaInspector:
    """Read-only typed inspector over a single A2UI `CatalogApi` schema.

    Experimental interim wrapper over JSON Schema. Will be superseded by
    canonical `CatalogModel` / `ComponentDefinition` in `a2ui-core`.
    """

    def __init__(self, catalog: CatalogApi) -> None:
        self._init_catalog(catalog)

    def _init_catalog(self, catalog: CatalogApi) -> None:
        self._protocol_version: ProtocolVersion = to_protocol_version(
            catalog.protocol_version
        )
        if self._protocol_version == ProtocolVersion.V0_8:
            raise A2uiCatalogError(
                "CatalogSchemaInspector does not support deprecated A2UI v0.8"
                f" catalogs (got {catalog.catalog_id!r}); use v0.9 or later."
            )
        self._catalog = catalog
        self._helper = CatalogSchemaHelper(catalog)
        self._property_info_cache: dict[str, tuple[PropertyInfo, ...]] = {}

    @classmethod
    def _construct(cls, catalog: CatalogApi) -> CatalogSchemaInspector:
        """Constructs an inspector without emitting a per-item experimental warning."""
        instance = cls.__new__(cls)
        instance._init_catalog(catalog)
        return instance

    @classmethod
    def for_catalogs(
        cls, catalogs: Sequence[CatalogApi]
    ) -> Mapping[str, CatalogSchemaInspector]:
        """Builds an ordered read-only map of inspectors for validated `catalogs`.

        Raises:
            TypeError: If `catalogs` is not a sequence of catalogs.
            A2uiCatalogError: If `catalogs` is empty, has duplicate IDs, targets
                deprecated v0.8 or mixed protocol versions, or mixes multiple
                catalogs before v1.0.
        """
        _warn(cls.__name__)
        checked = check_mixed_catalogs(catalogs)
        return MappingProxyType({c.catalog_id: cls._construct(c) for c in checked})

    @property
    def catalog_id(self) -> str:
        """The catalog's unique identifier."""
        return self._catalog.catalog_id

    @property
    def protocol_version(self) -> ProtocolVersion:
        """The normalized protocol version targeted by this catalog."""
        return self._protocol_version

    def _require_component(self, component_name: str) -> None:
        """Raises `KeyError` if `component_name` is not defined in this catalog."""
        if component_name not in self._helper.components:
            raise KeyError(
                f"Component '{component_name}' not found in catalog"
                f" '{self.catalog_id}'."
            )

    def component_names(self) -> tuple[str, ...]:
        """Returns declared component names in catalog order."""
        return tuple(self._helper.components.keys())

    def component_description(self, component_name: str) -> str | None:
        """Returns the component description, or `None` if undocumented.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        return self._helper.get_component_description(component_name)

    def _raw_property_map(self, component_name: str) -> dict[str, Mapping[str, Any]]:
        """Returns ordered inlined JSON Schema properties with own-property precedence."""
        if getattr(self._catalog, "_from_catalog_document", False):
            return {}
        comp_schema = self._helper.components.get(component_name)
        if not isinstance(comp_schema, dict):
            return {}
        ordered: dict[str, Mapping[str, Any]] = {}
        for sub in _ordered_component_sub_schemas(comp_schema):
            sub_props = sub.get("properties")
            if isinstance(sub_props, Mapping):
                for key, val in sub_props.items():
                    if key not in ordered and isinstance(val, Mapping):
                        ordered[str(key)] = val
        own_props = comp_schema.get("properties")
        if isinstance(own_props, Mapping):
            for key, val in own_props.items():
                if isinstance(val, Mapping):
                    ordered[str(key)] = val
        return ordered

    def component_properties(self, component_name: str) -> tuple[str, ...]:
        """Returns ordered non-structural property names for `component_name`.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        custom = self.custom_envelope_properties(component_name)
        excluded = _EXCLUDED_PROPERTIES - custom
        props = [
            prop
            for prop in self._helper.get_component_properties(component_name)
            if prop not in excluded
        ]
        if "catalogId" in custom and "catalogId" not in props:
            raw_keys = list(self._raw_property_map(component_name))
            after_catalog_id = set(raw_keys[raw_keys.index("catalogId") + 1 :])
            default_pos = (
                len(props) - 1
                if self.is_checkable(component_name)
                and "checks" not in custom
                and props
                and props[-1] == "checks"
                else len(props)
            )
            insert_at = next(
                (i for i, prop in enumerate(props) if prop in after_catalog_id),
                default_pos,
            )
            props.insert(insert_at, "catalogId")
        return tuple(props)

    def component_required(self, component_name: str) -> frozenset[str]:
        """Returns required non-structural property names for `component_name`.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        required = set(self._helper.get_component_required(component_name))
        comp_schema = self._helper.components.get(component_name)
        if isinstance(comp_schema, Mapping):
            direct_req = comp_schema.get("required")
            if isinstance(direct_req, Sequence) and not isinstance(
                direct_req, (str, bytes)
            ):
                required.update(str(r) for r in direct_req)
        excluded = _EXCLUDED_PROPERTIES - self.custom_envelope_properties(
            component_name
        )
        return frozenset(required - excluded)

    def component_property_infos(self, component_name: str) -> tuple[PropertyInfo, ...]:
        """Returns typed `PropertyInfo` descriptors for bindable properties of `component_name`.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        cached = self._property_info_cache.get(component_name)
        if cached is not None:
            return cached
        raw_props = self.component_properties(component_name)
        required_set = self.component_required(component_name)
        raw_map = self._raw_property_map(component_name)
        infos: list[PropertyInfo] = []
        for prop_name in raw_props:
            prop_schema = (
                raw_map[prop_name]
                if prop_name in raw_map
                else self._helper.get_property_schema(component_name, prop_name)
            )
            if not isinstance(prop_schema, Mapping):
                continue
            infos.append(
                _classify_property_schema(
                    prop_name,
                    prop_schema,
                    required=prop_name in required_set,
                    helper_enum=self._helper.get_property_enum(
                        component_name, prop_name
                    ),
                )
            )
        result = tuple(infos)
        self._property_info_cache[component_name] = result
        return result

    def property_info(self, component_name: str, property_name: str) -> PropertyInfo:
        """Returns the typed `PropertyInfo` for `property_name` on `component_name`.

        Raises:
            KeyError: If `component_name` or `property_name` is not found.
        """
        for info in self.component_property_infos(component_name):
            if info.name == property_name:
                return info
        raise KeyError(
            f"Property '{property_name}' not found on component '{component_name}'"
            f" in catalog '{self.catalog_id}'."
        )

    def is_checkable(self, component_name: str) -> bool:
        """Returns whether `component_name` supports validation checks.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        return self._helper.is_checkable(component_name)

    def custom_envelope_properties(self, component_name: str) -> frozenset[str]:
        """Returns envelope-named properties overridden as custom fields.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        custom = set(self._helper.get_custom_envelope_properties(component_name))
        catalog_id_schema = self._raw_property_map(component_name).get("catalogId")
        if (
            catalog_id_schema is not None
            and catalog_id_schema.get("description") != _STANDARD_CATALOG_ID_DESCRIPTION
        ):
            custom.add("catalogId")
        return frozenset(custom)

    def allowed_parents(self, component_name: str) -> tuple[str, ...]:
        """Returns declared `allowedParents` hints for `component_name`, or `()` if unset.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        comp_schema = self._helper.components.get(component_name)
        if not isinstance(comp_schema, Mapping):
            return ()
        return _extract_string_tuple(comp_schema, "allowedParents")

    def allowed_children(self, component_name: str) -> tuple[str, ...]:
        """Returns declared `allowedChildren` hints for `component_name`, or `()` if unset.

        Raises:
            KeyError: If `component_name` is not defined in this catalog.
        """
        self._require_component(component_name)
        comp_schema = self._helper.components.get(component_name)
        if not isinstance(comp_schema, Mapping):
            return ()
        return _extract_string_tuple(comp_schema, "allowedChildren")


@experimental
def resolve_default_catalog_id(catalogs: Sequence[CatalogApi]) -> str | None:
    """Experimental helper returning the single catalog's ID, or `None` when multiple catalogs are active."""
    checked = check_mixed_catalogs(catalogs)
    return surface_catalog_id(checked)
