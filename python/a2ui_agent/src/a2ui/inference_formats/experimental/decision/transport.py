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

"""Transport lowering bridging `@macro` and Client-Side Templates.

When `renderer_state` is passed to `lower_for_transport`, validated lowered
messages are atomically committed into that state (rolling back on error).
When `renderer_state` is omitted, validation runs statelessly via
`validate_payload`.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.transformers.macros import MacroExpander
from a2ui.utils import RendererState, validate_payload
from a2ui.utils._experimental import experimental


def _macro_name(fn: Callable[..., Any]) -> str | None:
    """Returns the registered A2UI macro name for `fn`, if decorated."""
    meta = getattr(fn, "__a2ui_macro__", None)
    if meta is not None and isinstance(getattr(meta, "name", None), str):
        return str(meta.name)
    return None


def _active_macros(
    transport_catalogs: Sequence[CatalogApi],
    macros: Sequence[Callable[..., Any]],
    *,
    macro_catalog_id: str | None = None,
) -> list[Callable[..., Any]]:
    """Filters out `@macro` functions shadowed by components in `transport_catalogs`.

    Shadowing is scoped by `(catalog_id, component_name)`: when `macro_catalog_id`
    is provided, a macro is only shadowed if a transport catalog with that same
    `catalog_id` defines the component name.
    """
    if not macros:
        return []
    if macro_catalog_id is not None:
        same_catalog_names = {
            comp_name
            for catalog in transport_catalogs
            if catalog.catalog_id == macro_catalog_id
            for comp_name in catalog.components
        }
        return [fn for fn in macros if (_macro_name(fn) not in same_catalog_names)]
    transport_names = {
        comp_name for catalog in transport_catalogs for comp_name in catalog.components
    }
    return [fn for fn in macros if (_macro_name(fn) not in transport_names)]


def _record_message_surface_catalog(
    dumped: Mapping[str, Any],
    default_cid: str | None,
    known: dict[str, str | None],
    seen_lifecycle: set[str],
) -> None:
    """Infers pre-batch `default_cid` only for surfaces updated before create/delete."""
    create_op = dumped.get("createSurface")
    if isinstance(create_op, Mapping):
        sid = create_op.get("surfaceId")
        if isinstance(sid, str):
            seen_lifecycle.add(sid)
        return
    delete_op = dumped.get("deleteSurface")
    if isinstance(delete_op, Mapping):
        sid = delete_op.get("surfaceId")
        if isinstance(sid, str):
            seen_lifecycle.add(sid)
        return
    update_op = dumped.get("updateComponents")
    if not isinstance(update_op, Mapping) or default_cid is None:
        return
    sid = update_op.get("surfaceId")
    if isinstance(sid, str) and sid not in known and sid not in seen_lifecycle:
        known[sid] = default_cid


def _seed_surface_catalogs(
    messages: Sequence[AgentToRendererMessage],
    transport_catalogs: Sequence[CatalogApi],
    surface_catalogs: Mapping[str, str | None] | None,
    renderer_state: RendererState | None = None,
) -> dict[str, str | None]:
    """Builds a pre-batch surface-to-catalog map covering `renderer_state` and bare updates."""
    known: dict[str, str | None] = {}
    if renderer_state is not None:
        for sid in renderer_state.surface_ids:
            surf = renderer_state.get_surface(sid)
            known[sid] = (
                surf.default_catalog.catalog_id
                if surf is not None and surf.default_catalog is not None
                else None
            )
    if surface_catalogs:
        known.update(surface_catalogs)
    default_cid = (
        transport_catalogs[0].catalog_id if len(transport_catalogs) == 1 else None
    )
    seen_lifecycle: set[str] = set()
    for msg in messages:
        dumped = msg.model_dump(by_alias=True, exclude_none=True)
        _record_message_surface_catalog(dumped, default_cid, known, seen_lifecycle)
    return known


@experimental
def build_inference_catalogs(
    transport_catalogs: Sequence[CatalogApi],
    *,
    macros: Sequence[Callable[..., Any]] = (),
    macro_catalog_id: str | None = None,
) -> list[CatalogApi]:
    """Builds inference catalogs combining `transport_catalogs` and non-shadowed `@macro`s."""
    active = _active_macros(
        transport_catalogs, macros, macro_catalog_id=macro_catalog_id
    )
    if not active:
        return list(transport_catalogs)
    scoped = MacroExpander(
        active,
        catalog_id=macro_catalog_id,
        base_catalogs=transport_catalogs,
        on_error="raise",
    )
    return list(scoped.transform_catalogs(transport_catalogs))


@experimental
def lower_for_transport(
    messages: Sequence[AgentToRendererMessage],
    *,
    transport_catalogs: Sequence[CatalogApi],
    macros: Sequence[Callable[..., Any]] = (),
    macro_catalog_id: str | None = None,
    surface_catalogs: Mapping[str, str | None] | None = None,
    renderer_state: RendererState | None = None,
) -> list[AgentToRendererMessage]:
    """Lowers `@macro` components and validates the result, applying it to `renderer_state` when one is given (rolled back on failure)."""
    known_surfaces = _seed_surface_catalogs(
        messages, transport_catalogs, surface_catalogs, renderer_state=renderer_state
    )
    active = _active_macros(
        transport_catalogs, macros, macro_catalog_id=macro_catalog_id
    )
    lowered: list[AgentToRendererMessage] = list(messages)
    sidecar_cid: str | None = None
    if active:
        scoped = MacroExpander(
            active,
            catalog_id=macro_catalog_id,
            base_catalogs=transport_catalogs,
            on_error="raise",
        )
        sidecar_cid = scoped.macro_catalog_id
        lowered = list(
            scoped.transform_to_transport(lowered, surface_catalogs=known_surfaces)
        )
    if renderer_state is not None:
        with renderer_state.transaction():
            touched = renderer_state.apply(lowered)
            renderer_state.check_topology(touched)
    else:
        transport_ids = {c.catalog_id for c in transport_catalogs}
        fallback_cid = (
            transport_catalogs[0].catalog_id if len(transport_catalogs) == 1 else None
        )
        non_null_surfaces: dict[str, str] = {}
        for sid, cid in known_surfaces.items():
            if cid is None:
                continue
            if (
                sidecar_cid is not None
                and cid == sidecar_cid
                and cid not in transport_ids
            ):
                if fallback_cid is not None:
                    non_null_surfaces[sid] = fallback_cid
            else:
                non_null_surfaces[sid] = cid
        validate_payload(
            transport_catalogs,
            lowered,
            surface_catalog_ids=non_null_surfaces or None,
        )
    return lowered
