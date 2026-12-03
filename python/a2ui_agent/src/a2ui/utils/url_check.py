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

"""Checks the URLs in a payload against a URL security policy before sending."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
import copy
from dataclasses import dataclass, field
import re
from typing import Any, Literal

from a2ui.core import (
    BASIC_CATALOG_URL_PROPERTIES,
    A2uiError,
    CatalogApi,
    DataModel,
    PermissiveUrlSecurityPolicy,
    UrlCheckInfo,
    UrlContext,
    UrlContextAnnotation,
    UrlPropertyMap,
    UrlSecurityPolicy,
    apply_url_security_policy,
    redact_url,
    url_context_of,
)
from a2ui.core.catalog import get_custom_envelope_properties
from a2ui.core.common import is_at_least_version

_Path = tuple[str | int, ...]

# A `~` that doesn't start `~0` or `~1`, which makes a data path invalid.
_BAD_POINTER_ESCAPE = re.compile(r"~(?![01])")

# How deep the search for list template children goes into a component.
_MAX_TEMPLATE_SCAN_DEPTH = 64


@dataclass(frozen=True)
class BlockedPayloadUrl:
    """A URL that the policy blocked, as `check_payload_urls` reports it.

    Attributes:
        message_index: Index of the message holding the URL in the payload:
            the component's message for a literal, or, for a bound value, the
            `createSurface` or `updateDataModel` message that wrote it.
        surface_id: The surface the URL appears on.
        property_name: The property holding the URL, as a path with `[]` for
            list items, such as `"url"`, `"items[].imageUrl"`, or
            `"theme.iconUrl"`.
        context: How the renderer uses the URL.
        redacted_url: The URL with its path, query, fragment, user info, and
            `data:` payload removed, any of which may carry data the URL was
            meant to leak. Safe to log.
        catalog_id: The catalog of the component or theme holding the URL,
            when known.
        component_id: The component holding the URL; None for the theme.
        component_type: The type of the component holding the URL, such as
            `"Image"`.
        data_path: The data model path the property is bound to, when the URL
            comes from the data model.
    """

    message_index: int
    surface_id: str
    property_name: str
    context: UrlContext
    redacted_url: str
    catalog_id: str | None = None
    component_id: str | None = None
    component_type: str | None = None
    data_path: str | None = None


@dataclass(frozen=True)
class PayloadUrlCheckResult:
    """The result of `check_payload_urls`.

    Attributes:
        messages: The messages to send. With `on_blocked="report"`, or when
            nothing is blocked, these are the payload's own message objects.
            With `on_blocked="strip"`, the messages that held a blocked URL
            are copies with each blocked value replaced by an empty string.
        blocked: Every blocked URL, in the order the replayed payload reaches
            it, each reported once. Empty when every URL passes.
    """

    messages: list[Any]
    blocked: list[BlockedPayloadUrl] = field(default_factory=list)


@dataclass(frozen=True)
class _UrlValue:
    """A value of a component that holds a URL or a binding to one."""

    value: Any
    context: UrlContext
    path: _Path


@dataclass(frozen=True)
class _LiveComponent:
    """A component the simulated surface holds, with its URL values."""

    message_index: int
    base_path: _Path
    component_id: str | None
    component_type: str
    catalog_id: str | None
    at_least_v10: bool
    template_child: bool
    url_values: tuple[_UrlValue, ...]


@dataclass(frozen=True)
class _DataWrite:
    """An accepted write to a surface's data model.

    Attributes:
        segments: The data path written, as `DataModel` parses it.
        message_index: The message that wrote it.
        location: Where the written value sits in that message.
    """

    segments: tuple[str, ...]
    message_index: int
    location: _Path


@dataclass
class _PayloadSurface:
    catalog_id: str | None = None
    data_model: DataModel = field(default_factory=DataModel)
    writes: list[_DataWrite] = field(default_factory=list)
    components: dict[str, _LiveComponent] = field(default_factory=dict)


def check_payload_urls(
    catalogs: Sequence[CatalogApi],
    payload: Any,
    *,
    policy: UrlSecurityPolicy | None = None,
    on_blocked: Literal["report", "strip"] = "report",
) -> PayloadUrlCheckResult:
    """Checks the URLs in a payload against a URL security policy before sending.

    The renderer applies its own policy whatever the agent does, so the check
    is an optional, earlier line: it lets an agent log, drop, or retry a
    response from a model that was prompted into putting data into a URL,
    before the payload leaves the agent.

    Which properties hold URLs comes from the catalogs: a property marked with
    `x-a2ui-url-context` (written by `url_property`), the built-in list for the
    basic catalogs' `Image`, `Video`, and `AudioPlayer`, and the policy's
    `url_properties` map, which wins over the catalog. The basic catalogs'
    `theme.iconUrl` is checked as `media`.

    The payload is replayed in message order, as the renderer applies it. A
    `createSurface` for a surface that already exists is ignored, and the
    messages for a deleted surface are skipped until it is created again. Each
    value is checked as the renderer resolves it:

    1. A literal string is checked when its component arrives.
    2. A data binding (`{"@path": ...}` in v1.0, `{"path": ...}` in v0.9) is
       checked against the value the payload's `createSurface.dataModel` and
       `updateDataModel` messages hold at that path when its component
       arrives, and again after each later update that writes to the path. A
       relative path resolves against the data model root.
    3. A relative binding of a list template child, a binding to a value the
       payload doesn't set, and a function call such as `formatString` can't
       be resolved without the renderer's state, so they are not checked here;
       the renderer checks them.

    Each component is checked against its catalog: in v1.0, the one its
    `@catalogId` names, if any; otherwise its surface's catalog from the
    payload's `createSurface`, or, for a surface the payload only updates, the
    first catalog that defines the component's type. When `catalogs` doesn't
    hold the catalog named, no other catalog's schema is used: only the
    properties that the built-in list or the policy's `url_properties` name
    for that catalog ID are checked.

    Args:
        catalogs: The active catalogs.
        payload: One message, or an iterable of messages, as parsed JSON
            objects. Messages that are not v0.9 or v1.0 surface messages are
            passed through unchecked.
        policy: The policy to check URLs against: the policy the renderer is
            configured with, or a stricter one. Defaults to
            `PermissiveUrlSecurityPolicy`, which applies only the built-in
            baseline checks.
        on_blocked: What to do with a blocked URL. `"report"` lists it and
            leaves the messages as they are. `"strip"` also replaces the URL
            with an empty string in a copy of the message that holds it: the
            component's message for a literal, or the message that wrote a
            bound value. The renderer's baseline blocks an empty URL, so the
            property resolves to unset, as it would after the renderer blocked
            the URL itself, and the message still matches the catalog's
            schema.

    Returns:
        The messages to send and the blocked URLs.

    Raises:
        ValueError: If `on_blocked` is not `"report"` or `"strip"`.
    """
    if on_blocked not in ("report", "strip"):
        raise ValueError(f"on_blocked must be 'report' or 'strip', not {on_blocked!r}.")
    active_policy: UrlSecurityPolicy = policy or PermissiveUrlSecurityPolicy()
    host_url_properties = getattr(active_policy, "url_properties", None)
    messages = _to_message_list(payload)
    template_children = _template_children(messages)
    surfaces: dict[str, _PayloadSurface] = {}
    deleted: set[str] = set()
    blocked: list[BlockedPayloadUrl] = []
    strip: list[tuple[int, _Path]] = []
    reported: set[tuple[int, _Path, str | None, str]] = set()

    def check(
        url: Any, context: UrlContext, found: BlockedPayloadUrl, path: _Path
    ) -> None:
        if not isinstance(url, str):
            return
        key = (found.message_index, path, found.component_id, found.property_name)
        if key in reported:
            return
        info = UrlCheckInfo(
            surface_id=found.surface_id,
            catalog_id=found.catalog_id,
            component_type=found.component_type,
            component_id=found.component_id,
            property_name=found.property_name,
        )
        if apply_url_security_policy(active_policy, url, context, info) is not None:
            return
        reported.add(key)
        blocked.append(
            BlockedPayloadUrl(
                message_index=found.message_index,
                surface_id=found.surface_id,
                property_name=found.property_name,
                context=context,
                redacted_url=redact_url(url),
                catalog_id=found.catalog_id,
                component_id=found.component_id,
                component_type=found.component_type,
                data_path=found.data_path,
            )
        )
        strip.append((found.message_index, path))

    def check_value(
        surface_id: str,
        surface: _PayloadSurface,
        component: _LiveComponent,
        url_value: _UrlValue,
    ) -> None:
        property_name = _property_name_of(url_value.path)
        binding = _binding_path(url_value.value, component.at_least_v10)
        if binding is None:
            check(
                url_value.value,
                url_value.context,
                _found(
                    component.message_index,
                    surface_id,
                    property_name,
                    catalog_id=component.catalog_id,
                    component_type=component.component_type,
                    component_id=component.component_id,
                ),
                component.base_path + url_value.path,
            )
            return
        data_path = _resolved_binding_path(binding, component.template_child)
        if data_path is None:
            return
        segments = _data_segments(data_path)
        source = _last_write(surface.writes, segments)
        if source is None:
            return
        check(
            _read_data(surface.data_model, data_path),
            url_value.context,
            _found(
                source.message_index,
                surface_id,
                property_name,
                catalog_id=component.catalog_id,
                component_type=component.component_type,
                component_id=component.component_id,
                data_path=data_path,
            ),
            source.location + segments[len(source.segments) :],
        )

    def add_components(
        surface_id: str,
        surface: _PayloadSurface,
        components: Any,
        message_index: int,
        base: _Path,
        at_least_v10: bool,
    ) -> None:
        if not isinstance(components, list):
            return
        for list_index, component in enumerate(components):
            if not isinstance(component, dict):
                continue
            if isinstance(component.get("id"), str):
                # An update replaces the component and the bindings it held.
                surface.components.pop(component["id"], None)
            live = _live_component(
                catalogs,
                host_url_properties,
                surface.catalog_id,
                component,
                message_index,
                base + (list_index,),
                at_least_v10,
                template_children.get(surface_id, set()),
            )
            if live is None:
                continue
            if live.component_id is not None and live.url_values:
                surface.components[live.component_id] = live
            for url_value in live.url_values:
                check_value(surface_id, surface, live, url_value)

    def recheck_bound_values(
        surface_id: str, surface: _PayloadSurface, written: tuple[str, ...]
    ) -> None:
        for component in list(surface.components.values()):
            for url_value in component.url_values:
                binding = _binding_path(url_value.value, component.at_least_v10)
                if binding is None:
                    continue
                data_path = _resolved_binding_path(binding, component.template_child)
                if data_path is None:
                    continue
                if _data_segments(data_path)[: len(written)] == written:
                    check_value(surface_id, surface, component, url_value)

    def live_surface(surface_id: str) -> _PayloadSurface | None:
        # A surface the payload never created was created by an earlier
        # payload: its catalog and data are unknown here.
        if surface_id in deleted:
            return None
        return surfaces.setdefault(surface_id, _PayloadSurface())

    for index, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        at_least_v10 = is_at_least_version(message.get("version"), "v1.0")
        create = message.get("createSurface")
        if isinstance(create, dict) and isinstance(create.get("surfaceId"), str):
            surface_id = create["surfaceId"]
            if surface_id in surfaces:
                # The renderer rejects a second `createSurface` for a surface.
                continue
            deleted.discard(surface_id)
            surface = _PayloadSurface()
            if isinstance(create.get("catalogId"), str):
                surface.catalog_id = create["catalogId"]
            surfaces[surface_id] = surface
            _apply_initial_data(surface, create.get("dataModel"), index)
            theme = create.get("theme")
            catalog_id = surface.catalog_id
            if (
                isinstance(theme, dict)
                and catalog_id is not None
                and catalog_id in BASIC_CATALOG_URL_PROPERTIES
            ):
                check(
                    theme.get("iconUrl"),
                    "media",
                    _found(index, surface_id, "theme.iconUrl", catalog_id=catalog_id),
                    ("createSurface", "theme", "iconUrl"),
                )
            add_components(
                surface_id,
                surface,
                create.get("components"),
                index,
                ("createSurface", "components"),
                at_least_v10,
            )
            continue
        update = message.get("updateComponents")
        if isinstance(update, dict) and isinstance(update.get("surfaceId"), str):
            target = live_surface(update["surfaceId"])
            if target is not None:
                add_components(
                    update["surfaceId"],
                    target,
                    update.get("components"),
                    index,
                    ("updateComponents", "components"),
                    at_least_v10,
                )
            continue
        data = message.get("updateDataModel")
        if isinstance(data, dict) and isinstance(data.get("surfaceId"), str):
            target = live_surface(data["surfaceId"])
            if target is not None:
                written = _apply_data_update(
                    target, data.get("path"), data.get("value"), index
                )
                if written is not None:
                    recheck_bound_values(data["surfaceId"], target, written)
            continue
        delete = message.get("deleteSurface")
        if isinstance(delete, dict) and isinstance(delete.get("surfaceId"), str):
            surfaces.pop(delete["surfaceId"], None)
            deleted.add(delete["surfaceId"])

    if on_blocked != "strip" or not strip:
        return PayloadUrlCheckResult(messages=messages, blocked=blocked)
    copies: dict[int, Any] = {}
    for index, path in strip:
        if index not in copies:
            copies[index] = copy.deepcopy(messages[index])
        _replace_at(copies[index], path, "")
    return PayloadUrlCheckResult(
        messages=[copies.get(i, m) for i, m in enumerate(messages)],
        blocked=blocked,
    )


def _found(
    message_index: int,
    surface_id: str,
    property_name: str,
    *,
    catalog_id: str | None = None,
    component_type: str | None = None,
    component_id: str | None = None,
    data_path: str | None = None,
) -> BlockedPayloadUrl:
    """Describes where a URL is, before the policy decides on it."""
    return BlockedPayloadUrl(
        message_index=message_index,
        surface_id=surface_id,
        property_name=property_name,
        context="media",
        redacted_url="",
        catalog_id=catalog_id,
        component_id=component_id,
        component_type=component_type,
        data_path=data_path,
    )


def _to_message_list(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, Iterable) and not isinstance(payload, (str, bytes, dict)):
        return list(payload)
    return [payload]


def _template_children(messages: list[Any]) -> dict[str, set[str]]:
    """Returns, per surface, the IDs of the components used as list templates.

    A template child is a component whose ID is the string `componentId` of
    an object inside any component of its surface in the payload. Its relative
    bindings resolve against the list item, which the payload can't tell.
    """
    found: dict[str, set[str]] = {}

    def collect(node: Any, into: set[str], depth: int) -> None:
        if depth > _MAX_TEMPLATE_SCAN_DEPTH:
            return
        if isinstance(node, dict):
            if isinstance(node.get("componentId"), str):
                into.add(node["componentId"])
            for child in node.values():
                collect(child, into, depth + 1)
        elif isinstance(node, list):
            for child in node:
                collect(child, into, depth + 1)

    for message in messages:
        if not isinstance(message, dict):
            continue
        for kind in ("createSurface", "updateComponents"):
            body = message.get(kind)
            if not isinstance(body, dict) or not isinstance(body.get("surfaceId"), str):
                continue
            components = body.get("components")
            if not isinstance(components, list):
                continue
            into = found.setdefault(body["surfaceId"], set())
            for component in components:
                if isinstance(component, dict):
                    for key, child in component.items():
                        if key != "id":
                            collect(child, into, 0)
    return found


def _live_component(
    catalogs: Sequence[CatalogApi],
    host_url_properties: UrlPropertyMap | None,
    surface_catalog_id: str | None,
    component: dict[str, Any],
    message_index: int,
    base_path: _Path,
    at_least_v10: bool,
    template_children: set[str],
) -> _LiveComponent | None:
    """Resolves a component's catalog and finds the values holding URLs."""
    component_type = component.get("component")
    if not isinstance(component_type, str):
        return None
    component_id = component.get("id")
    if not isinstance(component_id, str):
        component_id = None
    named_catalog_id = _component_catalog_id(
        component, at_least_v10, catalogs, surface_catalog_id, component_type
    )
    catalog = _find_catalog(catalogs, named_catalog_id, component_type)
    schema: Any
    defs: Mapping[str, Any]
    component_catalog_id: str | None
    if catalog is not None:
        component_catalog_id = catalog.id
        schema = catalog.resolved_component_schema(component_type)
        defs = _validation_defs(catalog)
    elif named_catalog_id is not None and all(
        c.id != named_catalog_id for c in catalogs
    ):
        # The component's catalog isn't one the agent holds. Its schema is
        # unknown, so only the properties the built-in list or the policy's
        # `url_properties` name for that catalog are checked.
        component_catalog_id, schema, defs = named_catalog_id, None, {}
    else:
        component_catalog_id = None
    url_values: list[_UrlValue] = []
    if component_catalog_id is not None:
        _walk_component(
            defs,
            schema,
            component,
            _url_property_overrides(
                component_catalog_id, component_type, host_url_properties
            ),
            lambda value, context, path: url_values.append(
                _UrlValue(value, context, path)
            ),
        )
    return _LiveComponent(
        message_index=message_index,
        base_path=base_path,
        component_id=component_id,
        component_type=component_type,
        catalog_id=component_catalog_id,
        at_least_v10=at_least_v10,
        template_child=component_id is not None and component_id in template_children,
        url_values=tuple(url_values),
    )


def _component_catalog_id(
    component: dict[str, Any],
    at_least_v10: bool,
    catalogs: Sequence[CatalogApi],
    surface_catalog_id: str | None,
    component_type: str,
) -> str | None:
    """Returns the ID of the catalog the renderer resolves a component in.

    From v1.0 a component may name its own catalog with `@catalogId`, or with
    the legacy bare `catalogId` unless its schema in the surface's catalog
    declares a `catalogId` property of its own. Otherwise, and before v1.0,
    it is the surface's catalog.
    """
    if not at_least_v10:
        return surface_catalog_id
    if "@catalogId" in component:
        named = component["@catalogId"]
    elif "catalogId" in component:
        surface_catalog = _find_catalog(catalogs, surface_catalog_id, component_type)
        if "catalogId" in get_custom_envelope_properties(
            surface_catalog, component_type
        ):
            return surface_catalog_id
        named = component["catalogId"]
    else:
        return surface_catalog_id
    return named if isinstance(named, str) else surface_catalog_id


def _find_catalog(
    catalogs: Sequence[CatalogApi], catalog_id: str | None, component_type: str
) -> CatalogApi | None:
    """Returns the catalog whose schema describes a component.

    A surface that names its catalog uses that catalog only; another catalog
    that happens to define the same type may mark different properties as
    URLs. Without a catalog ID (the surface was created by an earlier
    payload), the first catalog defining the type is used.
    """
    if catalog_id is not None:
        for catalog in catalogs:
            if catalog.id == catalog_id:
                return catalog if catalog.get_component(component_type) else None
        return None
    for catalog in catalogs:
        if catalog.get_component(component_type) is not None:
            return catalog
    return None


def _lookup(
    url_properties: Any, catalog_id: str, component_type: str
) -> Mapping[str, UrlContextAnnotation]:
    if not isinstance(url_properties, Mapping):
        return {}
    by_component = url_properties.get(catalog_id)
    if not isinstance(by_component, Mapping):
        return {}
    properties = by_component.get(component_type)
    return properties if isinstance(properties, Mapping) else {}


def _url_property_overrides(
    catalog_id: str, component_type: str, host: UrlPropertyMap | None
) -> tuple[Mapping[str, UrlContextAnnotation], Mapping[str, UrlContextAnnotation]]:
    """Returns the built-in and host URL properties of a component.

    Like the renderer, these mark top-level properties only. The built-in
    list applies where the schema has no mark; the host's map wins.
    """
    return (
        _lookup(BASIC_CATALOG_URL_PROPERTIES, catalog_id, component_type),
        _lookup(host, catalog_id, component_type),
    )


def _walk_component(
    defs: Mapping[str, Any],
    schema: Any,
    component: dict[str, Any],
    overrides: tuple[
        Mapping[str, UrlContextAnnotation], Mapping[str, UrlContextAnnotation]
    ],
    visit: Callable[[Any, UrlContext, _Path], None],
) -> None:
    """Calls `visit` with each value of the component that holds a URL."""
    built_in, host = overrides
    visited: set[_Path] = set()

    def visit_once(value: Any, context: UrlContext, path: _Path) -> None:
        # A property can appear in more than one `allOf` or `oneOf` branch.
        if path not in visited:
            visited.add(path)
            visit(value, context, path)

    top_level: dict[str, UrlContextAnnotation] = {}
    for name, context in built_in.items():
        if _declared_context(schema, name, defs) is None:
            top_level[name] = context
    top_level.update(host)
    for name, context in top_level.items():
        if name in component and context != "none":
            visit_once(component[name], context, (name,))
    _walk(schema, component, (), defs, set(top_level), visit_once, frozenset())


def _validation_defs(catalog: CatalogApi) -> Mapping[str, Any]:
    defs = catalog.validation_schema.get("$defs")
    return defs if isinstance(defs, Mapping) else {}


def _resolve(schema: Any, defs: Mapping[str, Any], seen: frozenset[str]) -> Any:
    ref = schema.get("$ref") if isinstance(schema, dict) else None
    if isinstance(ref, str) and ref.startswith("#/$defs/") and ref not in seen:
        return defs.get(ref[len("#/$defs/") :])
    return None


def _declared_context(
    schema: Any, name: str, defs: Mapping[str, Any]
) -> UrlContextAnnotation | None:
    """Returns the mark the schema puts on a top-level property, if any."""
    found: list[UrlContextAnnotation] = []

    def search(node: Any, seen: frozenset[str]) -> None:
        if not isinstance(node, dict) or found:
            return
        properties = node.get("properties")
        if isinstance(properties, dict) and name in properties:
            context = url_context_of(properties[name])
            if context is not None:
                found.append(context)
                return
        target = _resolve(node, defs, seen)
        if target is not None:
            search(target, seen | {node["$ref"]})
        for keyword in ("allOf", "anyOf", "oneOf"):
            branches = node.get(keyword)
            if isinstance(branches, list):
                for branch in branches:
                    search(branch, seen)

    search(schema, frozenset())
    return found[0] if found else None


def _walk(
    schema: Any,
    value: Any,
    path: _Path,
    defs: Mapping[str, Any],
    skip_top_level: set[str],
    visit: Callable[[Any, UrlContext, _Path], None],
    seen: frozenset[str],
) -> None:
    if not isinstance(schema, dict):
        return
    context = url_context_of(schema)
    if context is not None:
        if context != "none":
            visit(value, context, path)
        return
    target = _resolve(schema, defs, seen)
    if target is not None:
        _walk(target, value, path, defs, skip_top_level, visit, seen | {schema["$ref"]})
    for keyword in ("allOf", "anyOf", "oneOf"):
        branches = schema.get(keyword)
        if isinstance(branches, list):
            for branch in branches:
                _walk(branch, value, path, defs, skip_top_level, visit, seen)
    properties = schema.get("properties")
    if isinstance(properties, dict) and isinstance(value, dict):
        for name, prop in properties.items():
            if name not in value or (not path and name in skip_top_level):
                continue
            _walk(prop, value[name], path + (name,), defs, skip_top_level, visit, seen)
    if isinstance(value, dict):
        _walk_extra_keys(
            schema, value, path, defs, skip_top_level, visit, seen, properties
        )
    items = schema.get("items")
    if isinstance(items, dict) and isinstance(value, list):
        for i, item in enumerate(value):
            _walk(items, item, path + (i,), defs, skip_top_level, visit, seen)


def _walk_extra_keys(
    schema: dict[str, Any],
    value: dict[Any, Any],
    path: _Path,
    defs: Mapping[str, Any],
    skip_top_level: set[str],
    visit: Callable[[Any, UrlContext, _Path], None],
    seen: frozenset[str],
    properties: Any,
) -> None:
    """Walks the keys `properties` doesn't name with the schemas for them.

    A key matching a `patternProperties` pattern is walked with that pattern's
    schema; any other key with a schema-valued `additionalProperties`.
    """
    declared = properties if isinstance(properties, dict) else {}
    patterns = schema.get("patternProperties")
    pattern_schemas: list[tuple[re.Pattern[str], dict[str, Any]]] = []
    if isinstance(patterns, dict):
        for pattern, pattern_schema in patterns.items():
            if not isinstance(pattern, str) or not isinstance(pattern_schema, dict):
                continue
            try:
                pattern_schemas.append((re.compile(pattern), pattern_schema))
            except re.error:
                continue
    additional = schema.get("additionalProperties")
    for name, item in value.items():
        if (
            not isinstance(name, str)
            or name in declared
            or (not path and _is_envelope_key(name, skip_top_level))
        ):
            continue
        matched = [s for p, s in pattern_schemas if p.search(name)]
        for extra in matched or ([additional] if isinstance(additional, dict) else []):
            _walk(extra, item, path + (name,), defs, skip_top_level, visit, seen)


def _is_envelope_key(name: str, skip_top_level: set[str]) -> bool:
    """Whether a top-level component key is not walked with `additionalProperties`.

    These are the envelope (`id`, `component`, and `@`-prefixed keys) and the
    properties the built-in list or the host's map already checked.
    """
    return name in ("id", "component") or name.startswith("@") or name in skip_top_level


def _property_name_of(path: _Path) -> str:
    """Writes a path as `UrlCheckInfo.property_name` does: `items[].imageUrl`."""
    name = ""
    for segment in path:
        if isinstance(segment, int):
            name += "[]"
        else:
            name += f".{segment}" if name else segment
    return name


def _binding_path(value: Any, at_least_v10: bool) -> str | None:
    """Returns the path of a data binding, or None, by the renderer's rule.

    A binding is an object with a string `@path` in v1.0, or `path` in v0.9,
    and no `componentId` (which makes it a list template). Other keys are
    ignored.
    """
    if not isinstance(value, dict) or "componentId" in value:
        return None
    path = value.get("@path" if at_least_v10 else "path")
    return path if isinstance(path, str) else None


def _resolved_binding_path(binding: str, template_child: bool) -> str | None:
    """Resolves a binding path against the data model root.

    A list template child's relative path resolves against the list item,
    which the payload can't tell, so it returns None.
    """
    if template_child and not binding.startswith("/"):
        return None
    return DataModel.resolve_path(binding)


def _data_segments(path: str) -> tuple[str, ...]:
    """Splits a data path into segments as `DataModel` does."""
    return tuple(s.replace("~1", "/").replace("~0", "~") for s in path.split("/") if s)


def _last_write(
    writes: list[_DataWrite], segments: tuple[str, ...]
) -> _DataWrite | None:
    """Returns the last write that set the value at a data path, if any."""
    for write in reversed(writes):
        if segments[: len(write.segments)] == write.segments:
            return write
    return None


def _apply_initial_data(
    surface: _PayloadSurface, initial: Any, message_index: int
) -> None:
    """Sets a `createSurface.dataModel` key by key, as the renderer does.

    The renderer stops at the first key its data model rejects.
    """
    if not isinstance(initial, dict):
        return
    for key, value in initial.items():
        if not isinstance(key, str) or not key:
            continue
        pointer = "/" + key.replace("~", "~0").replace("/", "~1")
        if not _set_data(surface.data_model, pointer, value):
            return
        surface.writes.append(
            _DataWrite(
                _data_segments(pointer),
                message_index,
                ("createSurface", "dataModel", key),
            )
        )


def _apply_data_update(
    surface: _PayloadSurface, path: Any, value: Any, message_index: int
) -> tuple[str, ...] | None:
    """Applies an `updateDataModel` as the renderer's `DataModel` does.

    An update the renderer rejects (an invalid path, a forbidden key, a
    non-numeric segment on a list, a list index above its maximum) is skipped,
    so the values checked are the ones the renderer would hold.

    Returns:
        The segments of the path written, or None if the update was skipped.
    """
    if path is None or path == "":
        path = "/"
    if (
        not isinstance(path, str)
        or not path.startswith("/")
        or _BAD_POINTER_ESCAPE.search(path)
    ):
        return None
    if not _set_data(surface.data_model, path, value):
        return None
    segments = _data_segments(path)
    surface.writes.append(
        _DataWrite(segments, message_index, ("updateDataModel", "value"))
    )
    return segments


def _set_data(data_model: DataModel, path: str, value: Any) -> bool:
    """Sets a value, returning whether the data model accepted it."""
    try:
        data_model.set(path, value)
    except A2uiError:
        return False
    return True


def _read_data(data_model: DataModel, path: str) -> Any:
    try:
        return data_model.get(path)
    except A2uiError:
        return None


def _replace_at(root: Any, path: _Path, value: Any) -> None:
    """Replaces the value at a path, if it exists.

    A data path's segments are strings, so a numeric one indexes a list.
    """
    current = root
    for segment in path[:-1]:
        try:
            current = current[_index_for(current, segment)]
        except (KeyError, IndexError, TypeError, ValueError):
            return
    try:
        current[_index_for(current, path[-1])] = value
    except (IndexError, TypeError, ValueError):
        return


def _index_for(container: Any, segment: str | int) -> str | int:
    if isinstance(container, list) and isinstance(segment, str):
        return int(segment)
    return segment
