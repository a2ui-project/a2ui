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

from collections import deque
from collections.abc import Callable, Iterable, Mapping, Sequence
import copy
from dataclasses import dataclass, field, replace
import re
from typing import Any, Literal

from a2ui.core import (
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
            for an `openUrl` call in an action.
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
            nothing is blocked, these are the payload's own message objects
            (preserving `AgentToRendererMessage` models or dicts as passed).
            With `on_blocked="strip"`, untouched messages remain the original
            objects, while messages that held a blocked URL are copies with
            each blocked value replaced by an empty string (or deleted for
            optional `theme` keys); Pydantic message models are re-validated
            into their original model type when possible.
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
    function_name: str | None = None


@dataclass(frozen=True)
class _StripAction:
    """A mutation to apply to a message copy when `on_blocked="strip"`."""

    message_index: int
    path: _Path
    delete: bool = False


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
    epoch: int = 0
    is_implicit: bool = False
    catalog_id: str | None = None
    data_model: DataModel = field(default_factory=DataModel)
    writes: _WriteIndex = field(default_factory=_WriteIndex)
    components: dict[str, _LiveComponent] = field(default_factory=dict)
    component_meta: dict[str, tuple[str, str | None]] = field(default_factory=dict)
    bindings: _BindingIndex = field(default_factory=_BindingIndex)


@dataclass
class _BranchGraph:
    epoch: int
    is_implicit: bool
    catalog_id: str | None = None
    static_edges: dict[str, set[str]] = field(default_factory=dict)
    template_edges: dict[str, set[str]] = field(default_factory=dict)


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

    Which properties hold URLs comes from the catalogs: component and theme
    properties marked with `x-a2ui-url-context` (written by `url_property` or
    declared in the catalog JSON schema, including the basic catalogs), and the
    policy's `url_properties` map, which wins over the catalog. Literal and
    data-bound URLs of `openUrl` calls (such as button actions) are checked as
    `navigation`.

    The payload is replayed in message order, as the renderer applies it. A
    `createSurface` for a surface the payload already created is ignored; one
    that follows updates to an unseen surface is tracked alongside the
    pre-existing implicit surface branch so neither renderer reading masks
    blocked URLs in the other. Messages for a deleted surface are skipped until
    it is created again. Each value is checked as the renderer resolves it:

    1. A literal string is checked when its component arrives.
    2. A data binding (`{"@path": ...}` in v1.0, `{"path": ...}` in v0.9) is
       checked against the value the payload's `createSurface.dataModel` and
       `updateDataModel` messages hold at that path when its component
       arrives, and again after each later update that writes to the path or
       inside it. A bound list is checked item by item. A relative path
       resolves against the data model root.
    3. A relative binding of a list template child (or its template-only
       descendants), a binding to a value the payload doesn't set, and a
       function call such as `formatString` can't be resolved without the
       renderer's state, so they are not checked here; the renderer checks
       them.

    Each component is checked against its catalog: in v1.0, the one its
    `@catalogId` names, if any; otherwise its surface's catalog from the
    payload's `createSurface`, or, for a surface the payload only updates, the
    first catalog that defines the component's type. When `catalogs` doesn't
    hold the catalog named, no other catalog's schema is used: only the
    properties that the policy's `url_properties` names for that catalog ID are
    checked.

    Args:
        catalogs: The active catalogs.
        payload: One message, or an iterable of messages, as parsed JSON
            objects or `AgentToRendererMessage` models. Messages that are not
            v0.9 or v1.0 surface messages are passed through unchecked.
        policy: The policy to check URLs against: the policy the renderer is
            configured with, or a stricter one. Defaults to
            `PermissiveUrlSecurityPolicy`, which applies only the built-in
            baseline checks.
        on_blocked: What to do with a blocked URL. `"report"` lists it and
            leaves the messages as they are. `"strip"` also replaces the URL
            with an empty string (or deletes optional `theme` keys) in a copy
            of the message that holds it: the component's message for a
            literal, or the message that wrote a bound value. The renderer's
            baseline blocks an empty URL, so the property resolves to unset, as
            it would after the renderer blocked the URL itself, and the message
            still matches the catalog's schema.

    Returns:
        The messages to send and the blocked URLs.

    Raises:
        ValueError: If `on_blocked` is not `"report"` or `"strip"`.
    """
    if on_blocked not in ("report", "strip"):
        raise ValueError(f"on_blocked must be 'report' or 'strip', not {on_blocked!r}.")
    checker = _PayloadUrlChecker(
        catalogs,
        policy or PermissiveUrlSecurityPolicy(),
        on_blocked,
    )
    return checker.check_payload(payload)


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


class _TemplateTracker:
    """Tracks template-only component IDs per `(surface_id, epoch)`.

    Follows surface lifetimes (`createSurface`, `updateComponents`,
    `updateDataModel`, `deleteSurface`) identically to `_PayloadUrlChecker`,
    including keeping an implicit pre-create branch alongside a fresh
    `createSurface` branch. For each branch, expands template roots via BFS
    over static child edges and excludes any component reachable outside a
    template (from `"root"` or any non-template parent).
    """

    def __init__(
        self, catalogs: Sequence[CatalogApi], schemas: _CatalogSchemas
    ) -> None:
        self._catalogs = catalogs
        self._schemas = schemas
        self._active: dict[str, list[_BranchGraph]] = {}
        self._all_graphs: dict[tuple[str, int], _BranchGraph] = {}
        self._deleted: set[str] = set()
        self._next_epoch: dict[str, int] = {}
        self._anon_counter = 0

    def scan(self, messages: list[Any]) -> dict[tuple[str, int], set[str]]:
        for message in messages:
            if isinstance(message, dict):
                self._scan_message(message)
        return {
            key: _resolve_template_only(graph)
            for key, graph in self._all_graphs.items()
        }

    def _alloc_epoch(self, surface_id: str) -> int:
        epoch = self._next_epoch.get(surface_id, 0)
        self._next_epoch[surface_id] = epoch + 1
        return epoch

    def _new_branch(
        self, surface_id: str, *, is_implicit: bool, catalog_id: str | None = None
    ) -> _BranchGraph:
        epoch = self._alloc_epoch(surface_id)
        graph = _BranchGraph(
            epoch=epoch, is_implicit=is_implicit, catalog_id=catalog_id
        )
        self._all_graphs[(surface_id, epoch)] = graph
        return graph

    def _live_branches(self, surface_id: str) -> list[_BranchGraph]:
        if surface_id in self._deleted:
            return []
        branches = self._active.get(surface_id)
        if not branches:
            branch = self._new_branch(surface_id, is_implicit=True)
            branches = [branch]
            self._active[surface_id] = branches
        return branches

    def _scan_message(self, message: dict[str, Any]) -> None:
        at_least_v10 = is_at_least_version(message.get("version"), "v1.0")
        create = message.get("createSurface")
        if isinstance(create, dict) and isinstance(create.get("surfaceId"), str):
            self._scan_create(create, at_least_v10)
            return
        update = message.get("updateComponents")
        if isinstance(update, dict) and isinstance(update.get("surfaceId"), str):
            for branch in self._live_branches(update["surfaceId"]):
                self._record_components(branch, update.get("components"), at_least_v10)
            return
        data = message.get("updateDataModel")
        if isinstance(data, dict) and isinstance(data.get("surfaceId"), str):
            self._live_branches(data["surfaceId"])
            return
        delete = message.get("deleteSurface")
        if isinstance(delete, dict) and isinstance(delete.get("surfaceId"), str):
            surface_id = delete["surfaceId"]
            self._active.pop(surface_id, None)
            self._deleted.add(surface_id)

    def _scan_create(self, create: dict[str, Any], at_least_v10: bool) -> None:
        surface_id = create["surfaceId"]
        existing = self._active.get(surface_id, [])
        if any(not b.is_implicit for b in existing):
            return
        self._deleted.discard(surface_id)
        catalog_id = create.get("catalogId")
        fresh = self._new_branch(
            surface_id,
            is_implicit=False,
            catalog_id=catalog_id if isinstance(catalog_id, str) else None,
        )
        self._active[surface_id] = [*existing, fresh]
        self._record_components(fresh, create.get("components"), at_least_v10)

    def _record_components(
        self, branch: _BranchGraph, components: Any, at_least_v10: bool
    ) -> None:
        if not isinstance(components, list):
            return
        for component in components:
            if not isinstance(component, dict):
                continue
            comp_id = component.get("id")
            node_key = comp_id if isinstance(comp_id, str) else self._next_anon_key()
            static_ids, template_ids = self._component_edges(
                component, branch.catalog_id, at_least_v10
            )
            branch.static_edges[node_key] = static_ids
            branch.template_edges[node_key] = template_ids

    def _next_anon_key(self) -> str:
        self._anon_counter += 1
        return f"\x00anon:{self._anon_counter}"

    def _component_edges(
        self,
        component: dict[str, Any],
        surface_catalog_id: str | None,
        at_least_v10: bool,
    ) -> tuple[set[str], set[str]]:
        component_type = component.get("component")
        if not isinstance(component_type, str):
            return set(), set()
        catalog = _find_catalog(
            self._catalogs,
            _component_catalog_id(
                component,
                at_least_v10,
                self._catalogs,
                surface_catalog_id,
                component_type,
            ),
            component_type,
        )
        if catalog is None:
            return set(), set()
        comp_schema = self._schemas.component(catalog, component_type)
        template_ids: set[str] = set()
        _collect_template_ids(
            comp_schema,
            component,
            self._schemas.defs(catalog, comp_schema),
            frozenset(),
            template_ids,
        )
        static_ids = _extract_static_refs(
            catalog, component_type, component, template_ids
        )
        return static_ids, template_ids


class _PayloadUrlChecker:
    """Replays an A2UI payload in message order to check and strip URLs."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        policy: UrlSecurityPolicy,
        on_blocked: Literal["report", "strip"],
    ) -> None:
        self._catalogs = catalogs
        self._policy = policy
        self._host_url_properties: UrlPropertyMap | None = getattr(
            policy, "url_properties", None
        )
        self._on_blocked = on_blocked
        self._schemas = _CatalogSchemas()
        self._template_children: dict[tuple[str, int], set[str]] = {}
        self._surfaces: dict[str, list[_PayloadSurface]] = {}
        self._deleted: set[str] = set()
        self._next_epoch: dict[str, int] = {}
        self._blocked: list[BlockedPayloadUrl] = []
        self._strip: list[_StripAction] = []
        self._reported: set[tuple[int, _Path, str | None, str]] = set()

    def check_payload(self, payload: Any) -> PayloadUrlCheckResult:
        originals = _to_original_messages(payload)
        normalized = [_as_message_dict(m) for m in originals]
        self._template_children = _TemplateTracker(self._catalogs, self._schemas).scan(
            normalized
        )
        for index, message in enumerate(normalized):
            if isinstance(message, dict):
                self._process_message(index, message)
        return self._build_result(originals, normalized)

    def _alloc_epoch(self, surface_id: str) -> int:
        epoch = self._next_epoch.get(surface_id, 0)
        self._next_epoch[surface_id] = epoch + 1
        return epoch

    def _live_branches(self, surface_id: str) -> list[_PayloadSurface]:
        # A surface the payload never created was created by an earlier
        # payload: its catalog and data are unknown here.
        if surface_id in self._deleted:
            return []
        branches = self._surfaces.get(surface_id)
        if not branches:
            branch = _PayloadSurface(
                epoch=self._alloc_epoch(surface_id), is_implicit=True
            )
            branches = [branch]
            self._surfaces[surface_id] = branches
        return branches

    def _process_message(self, index: int, message: dict[str, Any]) -> None:
        at_least_v10 = is_at_least_version(message.get("version"), "v1.0")
        create = message.get("createSurface")
        if isinstance(create, dict) and isinstance(create.get("surfaceId"), str):
            self._handle_create_surface(index, create, at_least_v10)
            return
        update = message.get("updateComponents")
        if isinstance(update, dict) and isinstance(update.get("surfaceId"), str):
            self._handle_update_components(index, update, at_least_v10)
            return
        data = message.get("updateDataModel")
        if isinstance(data, dict) and isinstance(data.get("surfaceId"), str):
            self._handle_update_data_model(index, data)
            return
        delete = message.get("deleteSurface")
        if isinstance(delete, dict) and isinstance(delete.get("surfaceId"), str):
            self._handle_delete_surface(delete)

    def _handle_create_surface(
        self, index: int, create: dict[str, Any], at_least_v10: bool
    ) -> None:
        surface_id = create["surfaceId"]
        existing = self._surfaces.get(surface_id, [])
        if any(not b.is_implicit for b in existing):
            # The renderer rejects a second `createSurface` for a surface.
            return
        self._deleted.discard(surface_id)
        catalog_id = create.get("catalogId")
        fresh = _PayloadSurface(
            epoch=self._alloc_epoch(surface_id),
            is_implicit=False,
            catalog_id=catalog_id if isinstance(catalog_id, str) else None,
        )
        # Keep any pre-existing implicit branch separate from the fresh
        # `createSurface` branch so a decoy `createSurface` cannot clobber
        # earlier surface state, catalog, or bound components.
        self._surfaces[surface_id] = [*existing, fresh]
        _apply_initial_data(fresh, create.get("dataModel"), index)
        self._check_theme(index, surface_id, fresh.catalog_id, create.get("theme"))
        self._add_components(
            surface_id,
            fresh,
            create.get("components"),
            index,
            ("createSurface", "components"),
            at_least_v10,
        )

    def _handle_update_components(
        self, index: int, update: dict[str, Any], at_least_v10: bool
    ) -> None:
        surface_id = update["surfaceId"]
        for target in self._live_branches(surface_id):
            self._add_components(
                surface_id,
                target,
                update.get("components"),
                index,
                ("updateComponents", "components"),
                at_least_v10,
            )

    def _handle_update_data_model(self, index: int, data: dict[str, Any]) -> None:
        surface_id = data["surfaceId"]
        for target in self._live_branches(surface_id):
            written = _apply_data_update(
                target, data.get("path"), data.get("value"), index
            )
            if written is not None:
                self._recheck_bound_values(surface_id, target, written)

    def _handle_delete_surface(self, delete: dict[str, Any]) -> None:
        surface_id = delete["surfaceId"]
        self._surfaces.pop(surface_id, None)
        self._deleted.add(surface_id)

    def _check_theme(
        self,
        index: int,
        surface_id: str,
        catalog_id: str | None,
        theme: Any,
    ) -> None:
        if not isinstance(theme, dict) or catalog_id is None:
            return
        catalog = _find_catalog_by_id(self._catalogs, catalog_id)
        if catalog is None:
            return
        theme_schema = getattr(catalog, "resolved_theme_schema", None) or getattr(
            catalog, "theme_schema", None
        )
        if not isinstance(theme_schema, dict) or not theme_schema:
            return
        required = _required_keys(theme_schema)
        defs = self._schemas.defs(catalog, theme_schema)
        found: dict[_Path, tuple[Any, UrlContext]] = {}
        _walk(
            theme_schema,
            theme,
            (),
            defs,
            set(),
            lambda v, ctx, p: _keep_strictest(found, v, ctx, p),
            frozenset(),
        )
        for path, (value, context) in found.items():
            delete_on_strip = (
                len(path) == 1 and isinstance(path[0], str) and path[0] not in required
            )
            self._check_url(
                value,
                context,
                _found(
                    index,
                    surface_id,
                    _property_name_of(("theme",) + path),
                    catalog_id=catalog_id,
                ),
                ("createSurface", "theme") + path,
                delete_on_strip=delete_on_strip,
            )

    def _add_components(
        self,
        surface_id: str,
        surface: _PayloadSurface,
        components: Any,
        message_index: int,
        base: _Path,
        at_least_v10: bool,
    ) -> None:
        if not isinstance(components, list):
            return
        templates = self._template_children.get((surface_id, surface.epoch), set())
        for list_index, component in enumerate(components):
            if not isinstance(component, dict):
                continue
            effective = self._prepare_component(surface, component, at_least_v10)
            live = _live_component(
                self._catalogs,
                self._schemas,
                self._host_url_properties,
                surface.catalog_id,
                effective,
                message_index,
                base + (list_index,),
                at_least_v10,
                templates,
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
                self._check_value(surface_id, surface, live, url_value)

    def _prepare_component(
        self,
        surface: _PayloadSurface,
        component: dict[str, Any],
        at_least_v10: bool,
    ) -> dict[str, Any]:
        comp_id = component.get("id")
        prior_meta = (
            surface.component_meta.get(comp_id) if isinstance(comp_id, str) else None
        )
        if isinstance(comp_id, str):
            # An update replaces the component and the bindings it held.
            surface.components.pop(comp_id, None)
        if (
            not at_least_v10
            and not isinstance(component.get("component"), str)
            and prior_meta is not None
        ):
            return {**component, "component": prior_meta[0]}
        return component

    def _recheck_bound_values(
        self,
        surface_id: str,
        surface: _PayloadSurface,
        written: tuple[str, ...],
    ) -> None:
        # A write at, above, or below a bound path can change the bound
        # value, such as `/srcs/0` for a binding to `/srcs`.
        for component, value_index in surface.bindings.affected_by(written):
            if surface.components.get(component.component_id or "") is not component:
                continue
            bound = component.bound_segments[value_index] or ()
            self._check_value(
                surface_id,
                surface,
                component,
                component.url_values[value_index],
                written[len(bound) :],
            )

    def _check_value(
        self,
        surface_id: str,
        surface: _PayloadSurface,
        component: _LiveComponent,
        url_value: _UrlValue,
        below: tuple[str, ...] = (),
    ) -> None:
        """Checks a URL value, or for a binding, the part of it under `below`."""
        property_name = _property_name_of(url_value.path)
        binding = _binding_path(url_value.value, component.at_least_v10)
        if binding is None:
            self._check_url(
                url_value.value,
                url_value.context,
                _found(
                    component.message_index,
                    surface_id,
                    property_name,
                    catalog_id=component.catalog_id,
                    component_type=component.component_type,
                    component_id=component.component_id,
                    function_name=url_value.function_name,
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
            function_name=url_value.function_name,
        )
        value, path = _descend_bound_list(
            _read_data(surface.data_model, data_path), url_value.path, below
        )
        if path is None:
            return
        self._check_bound_value(
            surface,
            value,
            url_value.context,
            found_base,
            _data_segments(data_path) + below,
            path,
        )

    def _check_bound_value(
        self,
        surface: _PayloadSurface,
        value: Any,
        context: UrlContext,
        found_base: BlockedPayloadUrl,
        segments: tuple[str, ...],
        path: _Path,
    ) -> None:
        if isinstance(value, list):
            if found_base.function_name is not None:
                return
            # Like the renderer, a bound list of URLs is checked item by item.
            for index, item in enumerate(value):
                self._check_bound_value(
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
        self._check_url(
            value,
            context,
            replace(
                found_base,
                message_index=source.message_index,
                property_name=_property_name_of(path),
            ),
            source.location + segments[len(source.segments) :],
        )

    def _check_url(
        self,
        url: Any,
        context: UrlContext,
        found: BlockedPayloadUrl,
        path: _Path,
        *,
        delete_on_strip: bool = False,
    ) -> None:
        if not isinstance(url, str):
            return
        key = (found.message_index, path, found.component_id, found.property_name)
        if key in self._reported:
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
        if apply_url_security_policy(self._policy, url, context, info) is not None:
            return
        self._reported.add(key)
        self._blocked.append(
            replace(found, context=context, redacted_url=redact_url(url))
        )
        self._strip.append(
            _StripAction(found.message_index, path, delete=delete_on_strip)
        )

    def _build_result(
        self, originals: list[Any], normalized: list[Any]
    ) -> PayloadUrlCheckResult:
        if self._on_blocked != "strip" or not self._strip:
            return PayloadUrlCheckResult(messages=originals, blocked=self._blocked)
        copies: dict[int, Any] = {}
        for action in self._strip:
            if action.message_index not in copies:
                copies[action.message_index] = copy.deepcopy(
                    normalized[action.message_index]
                )
            if action.delete:
                _delete_at(copies[action.message_index], action.path)
            else:
                _replace_at(copies[action.message_index], action.path, "")
        out = [
            _restore_message_type(originals[i], copies[i])
            if i in copies
            else originals[i]
            for i in range(len(originals))
        ]
        return PayloadUrlCheckResult(messages=out, blocked=self._blocked)


def _restore_message_type(original: Any, stripped_dict: Any) -> Any:
    """Re-validates a stripped dict into the original Pydantic model when possible."""
    if hasattr(original, "model_validate"):
        try:
            return type(original).model_validate(stripped_dict)
        except Exception:
            return stripped_dict
    return stripped_dict


def _descend_bound_list(
    value: Any, path: _Path, below: tuple[str, ...]
) -> tuple[Any, _Path | None]:
    """Walks `below` numeric list segments inside a bound list value."""
    for segment in below:
        if (
            not isinstance(value, list)
            or not (segment.isascii() and segment.isdigit())
            or int(segment) >= len(value)
        ):
            return None, None
        value = value[int(segment)]
        path += (int(segment),)
    return value, path


def _found(
    message_index: int,
    surface_id: str,
    property_name: str,
    *,
    catalog_id: str | None = None,
    component_type: str | None = None,
    component_id: str | None = None,
    data_path: str | None = None,
    function_name: str | None = None,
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
        function_name=function_name,
    )


def _open_url_values(component: dict[str, Any]) -> list[tuple[Any, _Path]]:
    """Finds the URLs (literal or data-bound) of `openUrl` calls in a component.

    Checks both `@call` and `call` keys (matching the core binder) and skips
    component envelope metadata keys (`id`, `component`, `@metadata`, `metadata`).
    """
    found: list[tuple[Any, _Path]] = []
    _visit_open_url(component, (), found)
    return found


def _visit_open_url(value: Any, path: _Path, found: list[tuple[Any, _Path]]) -> None:
    if isinstance(value, dict):
        call_name = value.get("@call") or value.get("call")
        args = value.get("args")
        if call_name == "openUrl" and isinstance(args, dict):
            url = args.get("url")
            if isinstance(url, (str, dict)):
                found.append((url, path + ("args", "url")))
        for key, child in value.items():
            if not path and key in ("id", "component", "@metadata", "metadata"):
                continue
            _visit_open_url(child, path + (key,), found)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _visit_open_url(item, path + (index,), found)


def _as_message_dict(item: Any) -> Any:
    if isinstance(item, dict):
        return item
    if hasattr(item, "model_dump"):
        return item.model_dump(by_alias=True, exclude_none=True)
    if isinstance(item, Mapping):
        return dict(item)
    return item


def _to_original_messages(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return list(payload)
    if (
        isinstance(payload, Iterable)
        and not isinstance(payload, (str, bytes, Mapping))
        and not hasattr(payload, "model_dump")
    ):
        return list(payload)
    return [payload]


def _bfs(seeds: Iterable[str], edges: Mapping[str, set[str]]) -> set[str]:
    visited: set[str] = set()
    queue: deque[str] = deque()
    for seed in seeds:
        if seed not in visited:
            visited.add(seed)
            queue.append(seed)
    while queue:
        node = queue.popleft()
        for child in edges.get(node, ()):
            if child not in visited:
                visited.add(child)
                queue.append(child)
    return visited


def _resolve_template_only(graph: _BranchGraph) -> set[str]:
    """Returns component IDs reachable only from list templates in `graph`."""
    template_roots: set[str] = set()
    for targets in graph.template_edges.values():
        template_roots.update(targets)
    if not template_roots:
        return set()
    in_template = _bfs(template_roots, graph.static_edges)
    non_template_roots: set[str] = {"root"}
    for parent, children in graph.static_edges.items():
        if parent not in in_template:
            non_template_roots.update(children)
    outside_template = _bfs(non_template_roots, graph.static_edges)
    return in_template - outside_template


def _extract_static_refs(
    catalog: CatalogApi,
    component_type: str,
    component: dict[str, Any],
    template_ids: set[str],
) -> set[str]:
    ref_spec = (
        catalog.get_component_ref_spec(component_type)
        if hasattr(catalog, "get_component_ref_spec")
        else None
    )
    if ref_spec is None or not (ref_spec.single_refs or ref_spec.list_refs):
        return set()
    static_ids: set[str] = set()
    for ref_id, prop_path in ref_spec.extract_child_references(component):
        if prop_path.endswith(".componentId") and ref_id in template_ids:
            continue
        static_ids.add(ref_id)
    return static_ids


def _extract_template_id(value: Any) -> str | None:
    template = value.get("template", value) if isinstance(value, dict) else None
    if not isinstance(template, dict):
        return None
    comp_id = template.get("componentId")
    has_binding = isinstance(template.get("path"), str) or isinstance(
        template.get("dataBinding"), str
    )
    return comp_id if isinstance(comp_id, str) and has_binding else None


def _collect_template_ids(
    schema: Any,
    value: Any,
    defs: Mapping[str, Any],
    seen: frozenset[str],
    into: set[str],
) -> None:
    """Adds the `componentId` of each list template at a child list position."""
    if not isinstance(schema, dict):
        return
    if _is_child_list(schema):
        comp_id = _extract_template_id(value)
        if comp_id is not None:
            into.add(comp_id)
        return
    for sub, next_seen in _iter_subschemas(schema, defs, seen):
        _collect_template_ids(sub, value, defs, next_seen, into)
    _collect_template_ids_children(schema, value, defs, seen, into)


def _collect_template_ids_children(
    schema: dict[str, Any],
    value: Any,
    defs: Mapping[str, Any],
    seen: frozenset[str],
    into: set[str],
) -> None:
    if isinstance(value, dict):
        properties = schema.get("properties")
        declared = properties if isinstance(properties, dict) else {}
        additional = schema.get("additionalProperties")
        for name, child in value.items():
            sub = declared.get(
                name, additional if isinstance(additional, dict) else None
            )
            if sub is not None:
                _collect_template_ids(sub, child, defs, seen, into)
    items = schema.get("items")
    if isinstance(items, dict) and isinstance(value, list):
        for item in value:
            _collect_template_ids(items, item, defs, seen, into)


def _iter_subschemas(
    schema: dict[str, Any], defs: Mapping[str, Any], seen: frozenset[str]
) -> Iterable[tuple[Any, frozenset[str]]]:
    target = _resolve(schema, defs, seen)
    if target is not None:
        yield target, seen | {schema["$ref"]}
    for keyword in ("allOf", "anyOf", "oneOf"):
        branches = schema.get(keyword)
        if isinstance(branches, list):
            for branch in branches:
                yield branch, seen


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
    component_catalog_id, schema, defs = _resolve_component_schema(
        catalogs, schemas, surface_catalog_id, component, component_type, at_least_v10
    )
    url_values: list[_UrlValue] = []
    if component_catalog_id is not None:
        _walk_component(
            defs,
            schema,
            component,
            _host_url_overrides(
                host_url_properties, component_catalog_id, component_type
            ),
            lambda value, context, path: url_values.append(
                _UrlValue(value, context, path)
            ),
        )
    for raw_url, path in _open_url_values(component):
        url_values.append(
            _UrlValue(raw_url, "navigation", path, function_name="openUrl")
        )
    template_child = component_id is not None and component_id in template_children
    bound_segments = tuple(
        _bound_segments_for(uv.value, at_least_v10, template_child) for uv in url_values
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
        bound_segments=bound_segments,
    )


def _resolve_component_schema(
    catalogs: Sequence[CatalogApi],
    schemas: _CatalogSchemas,
    surface_catalog_id: str | None,
    component: dict[str, Any],
    component_type: str,
    at_least_v10: bool,
) -> tuple[str | None, Any, Mapping[str, Any]]:
    named_catalog_id = _component_catalog_id(
        component, at_least_v10, catalogs, surface_catalog_id, component_type
    )
    catalog = _find_catalog(catalogs, named_catalog_id, component_type)
    if catalog is not None:
        schema = schemas.component(catalog, component_type)
        return catalog.id, schema, schemas.defs(catalog, schema)
    if named_catalog_id is not None and all(c.id != named_catalog_id for c in catalogs):
        # The component's catalog isn't one the agent holds. Its schema is
        # unknown, so only the properties the policy's `url_properties` names
        # for that catalog are checked.
        return named_catalog_id, None, {}
    return None, None, {}


def _bound_segments_for(
    value: Any, at_least_v10: bool, template_child: bool
) -> tuple[str, ...] | None:
    binding = _binding_path(value, at_least_v10)
    if binding is None:
        return None
    data_path = _resolved_binding_path(binding, template_child)
    return _data_segments(data_path) if data_path is not None else None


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


def _find_catalog_by_id(
    catalogs: Sequence[CatalogApi], catalog_id: str
) -> CatalogApi | None:
    for catalog in catalogs:
        if catalog.id == catalog_id:
            return catalog
    return None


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
        catalog = _find_catalog_by_id(catalogs, catalog_id)
        if catalog is not None and catalog.get_component(component_type) is not None:
            return catalog
        return None
    for catalog in catalogs:
        if catalog.get_component(component_type) is not None:
            return catalog
    return None


def _host_url_overrides(
    url_properties: UrlPropertyMap | None, catalog_id: str, component_type: str
) -> dict[str, UrlContextAnnotation]:
    """Returns validated host URL property overrides for a component."""
    if not isinstance(url_properties, Mapping):
        return {}
    by_component = url_properties.get(catalog_id)
    if not isinstance(by_component, Mapping):
        return {}
    properties = by_component.get(component_type)
    if not isinstance(properties, Mapping):
        return {}
    validated: dict[str, UrlContextAnnotation] = {}
    for name, context in properties.items():
        if context not in _URL_CONTEXT_ANNOTATIONS:
            raise ValueError(
                f"Invalid URL context {context!r} for {name!r}: use 'media',"
                " 'navigation', 'embed', or 'none'."
            )
        validated[name] = context
    return validated


def _keep_strictest(
    found: dict[_Path, tuple[Any, UrlContext]],
    value: Any,
    context: UrlContext,
    path: _Path,
) -> None:
    """Keeps the strictest URL context for a path across schema branches."""
    previous = found.get(path)
    if (
        previous is None
        or _CONTEXT_STRICTNESS[context] > _CONTEXT_STRICTNESS[previous[1]]
    ):
        found[path] = (value, context)


def _walk_component(
    defs: Mapping[str, Any],
    schema: Any,
    component: dict[str, Any],
    host_overrides: Mapping[str, UrlContextAnnotation],
    visit: Callable[[Any, UrlContext, _Path], None],
) -> None:
    """Calls `visit` with each value of the component that holds a URL."""
    found: dict[_Path, tuple[Any, UrlContext]] = {}
    for name, context in host_overrides.items():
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
    _walk(
        schema,
        component,
        (),
        defs,
        set(host_overrides),
        lambda v, ctx, p: _keep_strictest(found, v, ctx, p),
        frozenset(),
    )
    for path, (value, context) in found.items():
        visit(value, context, path)


def _resolve(schema: Any, defs: Mapping[str, Any], seen: frozenset[str]) -> Any:
    ref = schema.get("$ref") if isinstance(schema, dict) else None
    if isinstance(ref, str) and ref.startswith("#/$defs/") and ref not in seen:
        return defs.get(ref[len("#/$defs/") :])
    return None


def _required_keys(schema: dict[str, Any]) -> set[str]:
    req = schema.get("required")
    if isinstance(req, list):
        return {k for k in req if isinstance(k, str)}
    return set()


def _is_array_schema(prop: Any, defs: Mapping[str, Any], seen: frozenset[str]) -> bool:
    if not isinstance(prop, dict):
        return False
    if prop.get("type") == "array" or "items" in prop:
        return True
    return any(
        _is_array_schema(sub, defs, next_seen)
        for sub, next_seen in _iter_subschemas(prop, defs, seen)
    )


def _is_array_property(
    schema: Any, name: str, defs: Mapping[str, Any], seen: frozenset[str] = frozenset()
) -> bool:
    """Whether a component's schema declares `name` as an array."""
    if not isinstance(schema, dict):
        return False
    properties = schema.get("properties")
    if isinstance(properties, dict) and name in properties:
        if _is_array_schema(properties[name], defs, seen):
            return True
    return any(
        _is_array_property(sub, name, defs, next_seen)
        for sub, next_seen in _iter_subschemas(schema, defs, seen)
    )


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


def _emit_url_context(
    schema: dict[str, Any],
    value: Any,
    path: _Path,
    visit: Callable[[Any, UrlContext, _Path], None],
) -> None:
    context = url_context_of(schema)
    if context is None or context == "none":
        return
    if isinstance(value, list):
        # Like the renderer, a mark on a list applies to its items.
        for i, item in enumerate(value):
            visit(item, context, path + (i,))
    else:
        visit(value, context, path)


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
    # Never early-return on `context == "none"`: nested `$ref`, combiners,
    # `properties`, or `items` may carry stricter URL marks.
    _emit_url_context(schema, value, path, visit)
    declared = inherited_declared | _declared_properties(schema, defs, seen)
    _walk_combiners(
        schema,
        value,
        path,
        defs,
        skip_top_level,
        visit,
        seen,
        declared,
        inherited_declared,
    )
    if isinstance(value, dict):
        _walk_properties(schema, value, path, defs, skip_top_level, visit, seen)
        _walk_extra_keys(
            schema, value, path, defs, skip_top_level, visit, seen, declared
        )
    items = schema.get("items")
    if isinstance(items, dict) and isinstance(value, list):
        for i, item in enumerate(value):
            _walk(items, item, path + (i,), defs, skip_top_level, visit, seen)


def _walk_combiners(
    schema: dict[str, Any],
    value: Any,
    path: _Path,
    defs: Mapping[str, Any],
    skip_top_level: set[str],
    visit: Callable[[Any, UrlContext, _Path], None],
    seen: frozenset[str],
    declared: frozenset[str],
    inherited_declared: frozenset[str],
) -> None:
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


def _walk_properties(
    schema: dict[str, Any],
    value: dict[Any, Any],
    path: _Path,
    defs: Mapping[str, Any],
    skip_top_level: set[str],
    visit: Callable[[Any, UrlContext, _Path], None],
    seen: frozenset[str],
) -> None:
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        return
    for name, prop in properties.items():
        if name not in value or (not path and name in skip_top_level):
            continue
        _walk(prop, value[name], path + (name,), defs, skip_top_level, visit, seen)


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
    properties the host's map already checked.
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


def _delete_at(root: Any, path: _Path) -> None:
    """Deletes a dict key at `path`, if it exists."""
    current = root
    for segment in path[:-1]:
        try:
            current = current[_index_for(current, segment)]
        except (KeyError, IndexError, TypeError, ValueError):
            return
    if isinstance(current, dict) and path[-1] in current:
        del current[path[-1]]


def _index_for(container: Any, segment: str | int) -> str | int:
    if isinstance(container, list) and isinstance(segment, str):
        return int(segment)
    return segment
