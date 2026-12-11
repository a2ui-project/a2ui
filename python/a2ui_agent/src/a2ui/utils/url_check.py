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
from dataclasses import dataclass, field, replace
from functools import cache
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
from a2ui.core.basic_catalog import v0_9, v1_0
from a2ui.core.catalog import get_custom_envelope_properties
from a2ui.core.common import is_at_least_version

_Path = tuple[str | int, ...]

# A `~` that doesn't start `~0` or `~1`, which makes a data path invalid.
_BAD_POINTER_ESCAPE = re.compile(r"~(?![01])")

# The common types the core binder treats as child lists.
_CHILD_LIST_REF_NAMES = frozenset(
    {"Child", "ChildList", "ComponentId", "TemplateChildList"}
)

# How strict a URL context is, for a property marked with more than one.
_CONTEXT_STRICTNESS: dict[str, int] = {"media": 0, "navigation": 1, "embed": 2}
_URL_CONTEXT_ANNOTATIONS = frozenset({"media", "navigation", "embed", "none"})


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
        function_name: The function the URL is passed to, such as `"openUrl"`
            for a literal `openUrl` URL in an action.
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
    function_name: str | None = None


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
    # The data path segments each URL value is bound to, or None for a value
    # that isn't a binding the check can resolve.
    bound_segments: tuple[tuple[str, ...] | None, ...] = ()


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


class _WriteIndex:
    """A surface's accepted data writes, indexed by data path.

    Finds the last write that set the value at a path in time proportional
    to the path's depth.
    """

    def __init__(self) -> None:
        self._children: dict[str, _WriteIndex] = {}
        # (order written, write) of the last write to exactly this path.
        self._last: tuple[int, _DataWrite] | None = None
        self._count = 0

    def append(self, write: _DataWrite) -> None:
        node = self
        for segment in write.segments:
            node = node._children.setdefault(segment, _WriteIndex())
        node._last = (self._count, write)
        self._count += 1

    def last_write(self, segments: tuple[str, ...]) -> _DataWrite | None:
        """Returns the last write at or above a data path, if any."""
        newest = self._last
        node: _WriteIndex | None = self
        for segment in segments:
            node = node._children.get(segment) if node is not None else None
            if node is None:
                break
            if node._last is not None and (newest is None or node._last[0] > newest[0]):
                newest = node._last
        return newest[1] if newest is not None else None


class _BindingIndex:
    """The bound URL values of a surface's components, indexed by data path.

    Lets a data update find the bindings it can change without walking every
    component. Entries of replaced components stay in the index; callers skip
    them.
    """

    def __init__(self) -> None:
        self._children: dict[str, _BindingIndex] = {}
        # (order added, component, index of the URL value)
        self._entries: list[tuple[int, _LiveComponent, int]] = []
        self._added = 0

    def add(self, component: _LiveComponent) -> None:
        for value_index, segments in enumerate(component.bound_segments):
            if segments is None:
                continue
            node = self
            for segment in segments:
                node = node._children.setdefault(segment, _BindingIndex())
            node._entries.append((self._added, component, value_index))
            self._added += 1

    def affected_by(self, written: tuple[str, ...]) -> list[tuple[_LiveComponent, int]]:
        """Returns the values bound at, above, or below a path, in order added."""
        found = list(self._entries)
        node: _BindingIndex | None = self
        for segment in written:
            node = node._children.get(segment) if node is not None else None
            if node is None:
                break
            found.extend(node._entries)
        if node is not None:
            pending = list(node._children.values())
            while pending:
                child = pending.pop()
                found.extend(child._entries)
                pending.extend(child._children.values())
        found.sort(key=lambda entry: entry[0])
        return [(component, value_index) for _, component, value_index in found]


@dataclass
class _PayloadSurface:
    catalog_id: str | None = None
    data_model: DataModel = field(default_factory=DataModel)
    writes: _WriteIndex = field(default_factory=_WriteIndex)
    components: dict[str, _LiveComponent] = field(default_factory=dict)
    component_meta: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    bindings: _BindingIndex = field(default_factory=_BindingIndex)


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
    `theme.iconUrl` is checked as `media`, and the literal URL of an `openUrl`
    call (such as a button action) as `navigation`.

    The payload is replayed in message order, as the renderer applies it. A
    `createSurface` for a surface the payload already created is ignored; one
    that follows updates to its surface is checked as a new surface, since the
    renderer applies it if the surface didn't exist. The messages for a
    deleted surface are skipped until it is created again. Each value is
    checked as the renderer resolves it:

    1. A literal string is checked when its component arrives.
    2. A data binding (`{"@path": ...}` in v1.0, `{"path": ...}` in v0.9) is
       checked against the value the payload's `createSurface.dataModel` and
       `updateDataModel` messages hold at that path when its component
       arrives, and again after each later update that writes to the path or
       inside it. A bound list is checked item by item. A relative path
       resolves against the data model root.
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
    schemas = _CatalogSchemas()
    template_children = _template_children(messages, catalogs, schemas)
    surfaces: dict[str, _PayloadSurface] = {}
    deleted: set[str] = set()
    # Surfaces the payload updates before (or without) creating them.
    implicit: set[str] = set()
    epochs: dict[str, int] = {}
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
        # The policy gets what the renderer passes it: a function such as
        # `openUrl` is checked with only the surface and function name.
        info = (
            UrlCheckInfo(surface_id=found.surface_id, function_name=found.function_name)
            if found.function_name is not None
            else UrlCheckInfo(
                surface_id=found.surface_id,
                catalog_id=found.catalog_id,
                component_type=found.component_type,
                component_id=found.component_id,
                property_name=found.property_name,
            )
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
                function_name=found.function_name,
            )
        )
        strip.append((found.message_index, path))

    def check_value(
        surface_id: str,
        surface: _PayloadSurface,
        component: _LiveComponent,
        url_value: _UrlValue,
        below: tuple[str, ...] = (),
    ) -> None:
        """Checks a URL value, or for a binding, the part of it under `below`.

        `below` is the data path, relative to the binding, that an update
        wrote; only the items of a bound list under it can have changed.
        """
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
        found_base = _found(
            0,
            surface_id,
            property_name,
            catalog_id=component.catalog_id,
            component_type=component.component_type,
            component_id=component.component_id,
            data_path=data_path,
        )
        value = _read_data(surface.data_model, data_path)
        path = url_value.path
        for segment in below:
            # Only list items of a bound value are URLs.
            if (
                not isinstance(value, list)
                or not (segment.isascii() and segment.isdigit())
                or int(segment) >= len(value)
            ):
                return
            value = value[int(segment)]
            path += (int(segment),)
        check_bound_value(
            surface,
            value,
            url_value.context,
            found_base,
            _data_segments(data_path) + below,
            path,
        )

    def check_bound_value(
        surface: _PayloadSurface,
        value: Any,
        context: UrlContext,
        found_base: BlockedPayloadUrl,
        segments: tuple[str, ...],
        path: _Path,
    ) -> None:
        if isinstance(value, list):
            # Like the renderer, a bound list of URLs is checked item by item.
            for index, item in enumerate(value):
                check_bound_value(
                    surface,
                    item,
                    context,
                    found_base,
                    segments + (str(index),),
                    path + (index,),
                )
            return
        source = surface.writes.last_write(segments)
        if source is None:
            return
        check(
            value,
            context,
            replace(
                found_base,
                message_index=source.message_index,
                property_name=_property_name_of(path),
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
            comp_id = component.get("id")
            prior_meta = (
                surface.component_meta.get(comp_id)
                if isinstance(comp_id, str)
                else None
            )
            if isinstance(comp_id, str):
                # An update replaces the component and the bindings it held.
                surface.components.pop(comp_id, None)
            effective_component = component
            if (
                not at_least_v10
                and not isinstance(component.get("component"), str)
                and prior_meta is not None
            ):
                effective_component = {**component, "component": prior_meta[0]}
            live = _live_component(
                catalogs,
                schemas,
                host_url_properties,
                surface.catalog_id,
                effective_component,
                message_index,
                base + (list_index,),
                at_least_v10,
                template_children.get((surface_id, epochs.get(surface_id, 0)), set()),
            )
            if live is None:
                continue
            if live.component_id is not None:
                surface.component_meta[live.component_id] = (
                    live.component_type,
                    live.catalog_id,
                )
            if live.component_id is not None and live.url_values:
                surface.components[live.component_id] = live
                surface.bindings.add(live)
            for url_value in live.url_values:
                check_value(surface_id, surface, live, url_value)
            for raw_url, path in _open_url_literals(component):
                if isinstance(raw_url, str):
                    check(
                        raw_url,
                        "navigation",
                        replace(
                            _found(
                                message_index,
                                surface_id,
                                _property_name_of(path),
                                catalog_id=live.catalog_id,
                                component_type=live.component_type,
                                component_id=live.component_id,
                            ),
                            function_name="openUrl",
                        ),
                        base + (list_index,) + path,
                    )
                else:
                    binding = _binding_path(raw_url, at_least_v10)
                    if binding is not None:
                        data_path = _resolved_binding_path(binding, live.template_child)
                        if data_path is not None:
                            bound_val = _get_data(surface.data_model, data_path)
                            if isinstance(bound_val, str):
                                segs = _data_segments(data_path)
                                write = surface.writes.last_write(segs)
                                check(
                                    bound_val,
                                    "navigation",
                                    replace(
                                        _found(
                                            write.message_index
                                            if write is not None
                                            else message_index,
                                            surface_id,
                                            _property_name_of(path),
                                            catalog_id=live.catalog_id,
                                            component_type=live.component_type,
                                            component_id=live.component_id,
                                            data_path=data_path,
                                        ),
                                        function_name="openUrl",
                                    ),
                                    (
                                        write.location + segs[len(write.segments) :]
                                        if write is not None
                                        else None
                                    ),
                                )

    def recheck_bound_values(
        surface_id: str, surface: _PayloadSurface, written: tuple[str, ...]
    ) -> None:
        # A write at, above, or below a bound path can change the bound
        # value, such as `/srcs/0` for a binding to `/srcs`.
        for component, value_index in surface.bindings.affected_by(written):
            if surface.components.get(component.component_id or "") is not component:
                continue
            bound = component.bound_segments[value_index] or ()
            check_value(
                surface_id,
                surface,
                component,
                component.url_values[value_index],
                written[len(bound) :],
            )

    def live_surface(surface_id: str) -> _PayloadSurface | None:
        # A surface the payload never created was created by an earlier
        # payload: its catalog and data are unknown here.
        if surface_id in deleted:
            return None
        if surface_id not in surfaces:
            surfaces[surface_id] = _PayloadSurface()
            implicit.add(surface_id)
        return surfaces[surface_id]

    for index, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        at_least_v10 = is_at_least_version(message.get("version"), "v1.0")
        create = message.get("createSurface")
        if isinstance(create, dict) and isinstance(create.get("surfaceId"), str):
            surface_id = create["surfaceId"]
            if surface_id in surfaces and surface_id not in implicit:
                # The renderer rejects a second `createSurface` for a surface.
                continue
            deleted.discard(surface_id)
            surface = _PayloadSurface()
            if surface_id in implicit:
                # The payload updated this surface before creating it. If the
                # surface is new, the renderer rejected those updates and
                # applies this message as a new surface, so it is checked as
                # one. If an earlier payload created it, the renderer rejects
                # this message and keeps the data and components the updates
                # sent, so they are kept here too, under this message's.
                implicit.discard(surface_id)
                epochs[surface_id] = epochs.get(surface_id, 0) + 1
                earlier = surfaces[surface_id]
                surface.data_model = earlier.data_model
                surface.writes = earlier.writes
                for kept in earlier.components.values():
                    surface.components[kept.component_id or ""] = kept
                    surface.bindings.add(kept)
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
            surface_id = delete["surfaceId"]
            surfaces.pop(surface_id, None)
            implicit.discard(surface_id)
            deleted.add(surface_id)
            epochs[surface_id] = epochs.get(surface_id, 0) + 1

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


def _open_url_literals(
    component: dict[str, Any],
) -> list[tuple[Any, _Path]]:
    """Finds the URLs (literal or data-bound) of `openUrl` calls in a component.

    Checks both `@call` and `call` keys (matching the core binder) and skips
    component envelope metadata keys (`id`, `component`, `@metadata`, `metadata`).

    Returns:
        Each URL value with its path in the component, such as
        `("action", "functionCall", "args", "url")`.
    """
    found: list[tuple[Any, _Path]] = []

    def visit(value: Any, path: _Path) -> None:
        if isinstance(value, dict):
            args = value.get("args")
            call_name = value.get("@call") or value.get("call")
            if call_name == "openUrl" and isinstance(args, dict):
                url = args.get("url")
                if isinstance(url, (str, dict)):
                    found.append((url, path + ("args", "url")))
            for key, child in value.items():
                if not path and key in ("id", "component", "@metadata", "metadata"):
                    continue
                visit(child, path + (key,))
        elif isinstance(value, list):
            for index, item in enumerate(value):
                visit(item, path + (index,))

    visit(component, ())
    return found


def _as_message_dict(item: Any) -> Any:
    if isinstance(item, dict):
        return item
    if hasattr(item, "model_dump"):
        return item.model_dump(by_alias=True, exclude_none=True)
    if isinstance(item, Mapping):
        return dict(item)
    return item


def _to_message_list(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return [_as_message_dict(m) for m in payload]
    if (
        isinstance(payload, Iterable)
        and not isinstance(payload, (str, bytes, Mapping))
        and not hasattr(payload, "model_dump")
    ):
        return [_as_message_dict(m) for m in payload]
    return [_as_message_dict(payload)]


def _template_children(
    messages: list[Any], catalogs: Sequence[CatalogApi], schemas: _CatalogSchemas
) -> dict[tuple[str, int], set[str]]:
    """Returns, per surface lifetime, the IDs of components used as list templates.

    A template child is a component whose ID is the `componentId` of a list
    template in a position its parent's schema declares as a child list. Its
    relative bindings resolve against the list item, which the payload can't
    tell. Surfaces are followed through `createSurface` and `deleteSurface` as
    in the check, so deleted surfaces are skipped, each lifetime stays
    isolated, and each component is read with its own catalog's schema; a
    component whose schema is unknown contributes nothing.
    """
    found: dict[tuple[str, int], set[str]] = {}
    surface_catalogs: dict[str, str | None] = {}
    live: set[str] = set()
    implicit: set[str] = set()
    deleted: set[str] = set()
    epochs: dict[str, int] = {}
    for message in messages:
        if not isinstance(message, dict):
            continue
        at_least_v10 = is_at_least_version(message.get("version"), "v1.0")
        create = message.get("createSurface")
        update = message.get("updateComponents")
        data = message.get("updateDataModel")
        delete = message.get("deleteSurface")
        if isinstance(create, dict) and isinstance(create.get("surfaceId"), str):
            surface_id = create["surfaceId"]
            if surface_id in live and surface_id not in implicit:
                continue
            deleted.discard(surface_id)
            if surface_id in implicit:
                # Checked as a new surface lifetime, as in `check_payload_urls`.
                implicit.discard(surface_id)
                epochs[surface_id] = epochs.get(surface_id, 0) + 1
            live.add(surface_id)
            catalog_id = create.get("catalogId")
            surface_catalogs[surface_id] = (
                catalog_id if isinstance(catalog_id, str) else None
            )
            body = create
        elif isinstance(update, dict) and isinstance(update.get("surfaceId"), str):
            surface_id = update["surfaceId"]
            if surface_id in deleted:
                continue
            if surface_id not in live:
                live.add(surface_id)
                implicit.add(surface_id)
            surface_catalogs.setdefault(surface_id, None)
            body = update
        elif isinstance(data, dict) and isinstance(data.get("surfaceId"), str):
            surface_id = data["surfaceId"]
            if surface_id not in deleted and surface_id not in live:
                live.add(surface_id)
                implicit.add(surface_id)
            continue
        elif isinstance(delete, dict) and isinstance(delete.get("surfaceId"), str):
            surface_id = delete["surfaceId"]
            live.discard(surface_id)
            implicit.discard(surface_id)
            surface_catalogs.pop(surface_id, None)
            deleted.add(surface_id)
            epochs[surface_id] = epochs.get(surface_id, 0) + 1
            continue
        else:
            continue
        components = body.get("components")
        if not isinstance(components, list):
            continue
        into = found.setdefault((surface_id, epochs.get(surface_id, 0)), set())
        for component in components:
            if not isinstance(component, dict):
                continue
            component_type = component.get("component")
            if not isinstance(component_type, str):
                continue
            catalog = _find_catalog(
                catalogs,
                _component_catalog_id(
                    component,
                    at_least_v10,
                    catalogs,
                    surface_catalogs[surface_id],
                    component_type,
                ),
                component_type,
            )
            if catalog is not None:
                _collect_template_ids(
                    schemas.component(catalog, component_type),
                    component,
                    schemas.defs(catalog),
                    frozenset(),
                    into,
                )
    return found


def _collect_template_ids(
    schema: Any,
    value: Any,
    defs: Mapping[str, Any],
    seen: frozenset[str],
    into: set[str],
) -> None:
    """Adds the `componentId` of each list template at a child list position.

    As the core binder reads a child list, the template is the value itself
    or its `template` key.
    """
    if not isinstance(schema, dict):
        return
    if _is_child_list(schema):
        template = value.get("template", value) if isinstance(value, dict) else None
        if (
            isinstance(template, dict)
            and isinstance(template.get("componentId"), str)
            and (
                isinstance(template.get("path"), str)
                or isinstance(template.get("dataBinding"), str)
            )
        ):
            into.add(template["componentId"])
        return
    target = _resolve(schema, defs, seen)
    if target is not None:
        _collect_template_ids(target, value, defs, seen | {schema["$ref"]}, into)
    for keyword in ("allOf", "anyOf", "oneOf"):
        branches = schema.get(keyword)
        if isinstance(branches, list):
            for branch in branches:
                _collect_template_ids(branch, value, defs, seen, into)
    properties = schema.get("properties")
    declared = properties if isinstance(properties, dict) else {}
    if isinstance(value, dict):
        additional = schema.get("additionalProperties")
        for name, child in value.items():
            if name in declared:
                _collect_template_ids(declared[name], child, defs, seen, into)
            elif isinstance(additional, dict):
                _collect_template_ids(additional, child, defs, seen, into)
    items = schema.get("items")
    if isinstance(items, dict) and isinstance(value, list):
        for item in value:
            _collect_template_ids(items, item, defs, seen, into)


def _is_child_list(schema: dict[str, Any]) -> bool:
    """Whether a schema node is a child list, as the core binder classifies it."""
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.rsplit("/", 1)[-1] in _CHILD_LIST_REF_NAMES:
        return True
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        return False
    return (
        (
            "componentId" in properties
            and ("path" in properties or "dataBinding" in properties)
        )
        or "explicitList" in properties
        or "template" in properties
    )


def _live_component(
    catalogs: Sequence[CatalogApi],
    schemas: _CatalogSchemas,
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
        schema = schemas.component(catalog, component_type)
        defs = schemas.defs(catalog, schema)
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
                catalog, component_catalog_id, component_type, host_url_properties
            ),
            lambda value, context, path: url_values.append(
                _UrlValue(value, context, path)
            ),
        )
    template_child = component_id is not None and component_id in template_children
    bound_segments: list[tuple[str, ...] | None] = []
    for url_value in url_values:
        binding = _binding_path(url_value.value, at_least_v10)
        data_path = (
            _resolved_binding_path(binding, template_child)
            if binding is not None
            else None
        )
        bound_segments.append(
            _data_segments(data_path) if data_path is not None else None
        )
    return _LiveComponent(
        message_index=message_index,
        base_path=base_path,
        component_id=component_id,
        component_type=component_type,
        catalog_id=component_catalog_id,
        at_least_v10=at_least_v10,
        template_child=template_child,
        url_values=tuple(url_values),
        bound_segments=tuple(bound_segments),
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


_BASIC_COMPONENT_URL_PROPERTIES: Mapping[str, Mapping[str, UrlContextAnnotation]] = (
    next(iter(BASIC_CATALOG_URL_PROPERTIES.values()))
)


@cache
def _basic_component_models() -> Mapping[type, str]:
    models: dict[type, str] = {}
    for module in (v0_9, v1_0):
        for component_type in _BASIC_COMPONENT_URL_PROPERTIES:
            model = getattr(module, f"{component_type}Component", None)
            if isinstance(model, type):
                models[model] = component_type
    return models


def _url_property_overrides(
    catalog: CatalogApi | None,
    catalog_id: str,
    component_type: str,
    host: UrlPropertyMap | None,
) -> tuple[Mapping[str, UrlContextAnnotation], Mapping[str, UrlContextAnnotation]]:
    """Returns the built-in and host URL properties of a component.

    Like the renderer, these mark top-level properties only. The built-in
    list applies where the schema has no mark, and follows basic component
    models into catalogs with other IDs; the host's map wins.
    """
    built_in = _lookup(BASIC_CATALOG_URL_PROPERTIES, catalog_id, component_type)
    if not built_in and catalog is not None:
        comp_api = catalog.get_component(component_type)
        model = getattr(comp_api, "model_class", None)
        basic_type = _basic_component_models().get(model) if model is not None else None
        if basic_type is not None:
            built_in = _BASIC_COMPONENT_URL_PROPERTIES[basic_type]
    return built_in, _lookup(host, catalog_id, component_type)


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
    found: dict[_Path, tuple[Any, UrlContext]] = {}

    def keep_strictest(value: Any, context: UrlContext, path: _Path) -> None:
        # A property can appear in more than one `allOf` or `oneOf` branch,
        # with different marks: the strictest one applies.
        previous = found.get(path)
        if (
            previous is None
            or _CONTEXT_STRICTNESS[context] > _CONTEXT_STRICTNESS[previous[1]]
        ):
            found[path] = (value, context)

    top_level: dict[str, UrlContextAnnotation] = {}
    for name, context in built_in.items():
        if _declared_context(schema, name, defs) is None:
            top_level[name] = context
    for name, context in host.items():
        if context not in _URL_CONTEXT_ANNOTATIONS:
            raise ValueError(
                f"Invalid URL context {context!r} for {name!r}: use 'media',"
                " 'navigation', 'embed', or 'none'."
            )
        top_level[name] = context
    for name, context in top_level.items():
        if name not in component or context == "none":
            continue
        value = component[name]
        if isinstance(value, list) and (
            schema is None or _is_array_property(schema, name, defs)
        ):
            for i, item in enumerate(value):
                found[(name, i)] = (item, context)
        else:
            found[(name,)] = (value, context)
    _walk(schema, component, (), defs, set(top_level), keep_strictest, frozenset())
    for path, (value, context) in found.items():
        visit(value, context, path)


class _CatalogSchemas:
    """Caches component schemas and `$defs` per catalog for one check.

    `CatalogApi.validation_schema` builds a deep copy on every read, which
    would otherwise run once per component.
    """

    def __init__(self) -> None:
        self._defs: dict[int, Mapping[str, Any]] = {}
        self._components: dict[tuple[int, str], Any] = {}

    def defs(self, catalog: CatalogApi, schema: Any = None) -> Mapping[str, Any]:
        key = id(catalog)
        if key not in self._defs:
            defs = catalog.validation_schema.get("$defs")
            self._defs[key] = defs if isinstance(defs, Mapping) else {}
        base = self._defs[key]
        own = schema.get("$defs") if isinstance(schema, Mapping) else None
        if isinstance(own, Mapping) and own:
            return {**base, **own}
        return base

    def component(self, catalog: CatalogApi, component_type: str) -> Any:
        key = (id(catalog), component_type)
        if key not in self._components:
            self._components[key] = catalog.resolved_component_schema(component_type)
        return self._components[key]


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


def _is_array_property(schema: Any, name: str, defs: Mapping[str, Any]) -> bool:
    """Whether a component's schema declares `name` as an array."""

    def is_array_schema(prop: Any, seen: frozenset[str]) -> bool:
        if not isinstance(prop, dict):
            return False
        if prop.get("type") == "array" or "items" in prop:
            return True
        target = _resolve(prop, defs, seen)
        if target is not None and is_array_schema(target, seen | {prop["$ref"]}):
            return True
        for keyword in ("allOf", "anyOf", "oneOf"):
            branches = prop.get(keyword)
            if isinstance(branches, list) and any(
                is_array_schema(branch, seen) for branch in branches
            ):
                return True
        return False

    def search(node: Any, seen: frozenset[str]) -> bool:
        if not isinstance(node, dict):
            return False
        properties = node.get("properties")
        if isinstance(properties, dict) and name in properties:
            if is_array_schema(properties[name], seen):
                return True
        target = _resolve(node, defs, seen)
        if target is not None and search(target, seen | {node["$ref"]}):
            return True
        for keyword in ("allOf", "anyOf", "oneOf"):
            branches = node.get(keyword)
            if isinstance(branches, list) and any(
                search(branch, seen) for branch in branches
            ):
                return True
        return False

    return search(schema, frozenset())


def _declared_properties(
    schema: Any, defs: Mapping[str, Any], seen: frozenset[str]
) -> set[str]:
    """Returns property names declared on `schema`, its `$ref`, and `allOf`."""
    if not isinstance(schema, dict):
        return set()
    names: set[str] = set()
    properties = schema.get("properties")
    if isinstance(properties, dict):
        names.update(properties.keys())
    target = _resolve(schema, defs, seen)
    if target is not None:
        names.update(_declared_properties(target, defs, seen | {schema["$ref"]}))
    all_of = schema.get("allOf")
    if isinstance(all_of, list):
        for branch in all_of:
            names.update(_declared_properties(branch, defs, seen))
    return names


def _walk(
    schema: Any,
    value: Any,
    path: _Path,
    defs: Mapping[str, Any],
    skip_top_level: set[str],
    visit: Callable[[Any, UrlContext, _Path], None],
    seen: frozenset[str],
    inherited_declared: frozenset[str] = frozenset(),
) -> None:
    if not isinstance(schema, dict):
        return
    context = url_context_of(schema)
    if context is not None:
        if context == "none":
            return
        if isinstance(value, list):
            # Like the renderer, a mark on a list applies to its items.
            for i, item in enumerate(value):
                visit(item, context, path + (i,))
        else:
            visit(value, context, path)
    declared = inherited_declared | _declared_properties(schema, defs, seen)
    target = _resolve(schema, defs, seen)
    if target is not None:
        _walk(
            target,
            value,
            path,
            defs,
            skip_top_level,
            visit,
            seen | {schema["$ref"]},
            declared,
        )
    all_of = schema.get("allOf")
    if isinstance(all_of, list):
        for branch in all_of:
            _walk(branch, value, path, defs, skip_top_level, visit, seen, declared)
    for keyword in ("anyOf", "oneOf"):
        branches = schema.get(keyword)
        if isinstance(branches, list):
            for branch in branches:
                _walk(
                    branch,
                    value,
                    path,
                    defs,
                    skip_top_level,
                    visit,
                    seen,
                    inherited_declared,
                )
    properties = schema.get("properties")
    if isinstance(properties, dict) and isinstance(value, dict):
        for name, prop in properties.items():
            if name not in value or (not path and name in skip_top_level):
                continue
            _walk(prop, value[name], path + (name,), defs, skip_top_level, visit, seen)
    if isinstance(value, dict):
        _walk_extra_keys(
            schema, value, path, defs, skip_top_level, visit, seen, declared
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
    declared: frozenset[str],
) -> None:
    """Walks keys not declared in `properties` with `additionalProperties`."""
    additional = schema.get("additionalProperties")
    if not isinstance(additional, dict):
        return
    for name, item in value.items():
        if (
            not isinstance(name, str)
            or name in declared
            or (not path and _is_envelope_key(name, skip_top_level))
        ):
            continue
        _walk(additional, item, path + (name,), defs, skip_top_level, visit, seen)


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
    if binding == ".":
        return "/"
    return DataModel.resolve_path(binding)


def _data_segments(path: str) -> tuple[str, ...]:
    """Splits a data path into segments as `DataModel` does."""
    return tuple(s.replace("~1", "/").replace("~0", "~") for s in path.split("/") if s)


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
