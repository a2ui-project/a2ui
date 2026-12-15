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

"""Optional wire-compaction message transformer for v1.0 catalog defaults."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from a2ui.core.catalog import is_system_function_name
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.parser import to_message_dicts
from a2ui.utils import to_version_number

from .base import MessageTransformer

__all__ = [
    "DefaultCatalogSimplifier",
]

_V1_0_NUMBER = to_version_number(ProtocolVersion.V1_0)


def _is_v1_0_message(msg_dict: dict[str, Any]) -> bool:
    raw_ver = msg_dict.get("version")
    return isinstance(raw_ver, str) and to_version_number(raw_ver) == _V1_0_NUMBER


def _collect_nested_function_catalog_ids(
    val: Any,
    seen: set[str],
    *,
    is_root: bool = False,
) -> bool:
    """Collects ``catalogId`` values from non-system ``@call`` dicts; returns False if any is missing."""
    if isinstance(val, dict):
        fn_name = val.get("@call")
        if (
            not is_root
            and isinstance(fn_name, str)
            and not is_system_function_name(fn_name)
        ):
            fn_cid = val.get("catalogId")
            if not isinstance(fn_cid, str) or not fn_cid:
                return False
            seen.add(fn_cid)

        for k, child_val in val.items():
            # Unlike stripping, collection still inspects legacy bare `metadata`:
            # it may be a custom property holding a `@call`, so hoisting stays
            # conservative.
            if is_root and k in ("id", "component", "@catalogId", "@metadata"):
                continue
            if not _collect_nested_function_catalog_ids(child_val, seen):
                return False
        return True

    if isinstance(val, list):
        return all(_collect_nested_function_catalog_ids(item, seen) for item in val)

    return True


def _strip_nested_function_catalog_ids(
    val: Any,
    default_cid: str,
    *,
    is_root: bool = False,
) -> bool:
    """Strips redundant ``catalogId == default_cid`` from non-system ``@call`` dicts; returns whether modified."""
    modified = False
    if isinstance(val, dict):
        fn_name = val.get("@call")
        if (
            not is_root
            and isinstance(fn_name, str)
            and fn_name
            and not is_system_function_name(fn_name)
            and val.get("catalogId") == default_cid
        ):
            del val["catalogId"]
            modified = True

        for k, child_val in val.items():
            # Extension metadata (`@metadata` or legacy `metadata`) stays opaque.
            if is_root and k in (
                "id",
                "component",
                "@catalogId",
                "@metadata",
                "metadata",
            ):
                continue
            if _strip_nested_function_catalog_ids(child_val, default_cid):
                modified = True
    elif isinstance(val, list):
        for item in val:
            if _strip_nested_function_catalog_ids(item, default_cid):
                modified = True
    return modified


def _strip_redundant_from_components(components: list[Any], default_cid: str) -> bool:
    """Strips ``@catalogId == default_cid`` (when bare ``catalogId`` is absent) and matching nested function ``catalogId``s."""
    modified = False
    for comp in components:
        if not isinstance(comp, dict):
            continue
        if comp.get("@catalogId") == default_cid and "catalogId" not in comp:
            del comp["@catalogId"]
            modified = True
        if _strip_nested_function_catalog_ids(comp, default_cid, is_root=True):
            modified = True
    return modified


def _find_hoistable_catalog_id(
    segment_entries: Sequence[tuple[int, list[Any]]],
) -> str | None:
    """Returns the sole catalog URI if every component and non-system ``@call`` in the segment agrees."""
    seen_cids: set[str] = set()
    for _, comps in segment_entries:
        for comp in comps:
            if not isinstance(comp, dict) or "catalogId" in comp:
                return None
            comp_cid = comp.get("@catalogId")
            if not isinstance(comp_cid, str) or not comp_cid:
                return None
            seen_cids.add(comp_cid)
            if not _collect_nested_function_catalog_ids(comp, seen_cids, is_root=True):
                return None
            if len(seen_cids) > 1:
                return None
    return next(iter(seen_cids)) if len(seen_cids) == 1 else None


class DefaultCatalogSimplifier(MessageTransformer):
    """Compacts redundant per-component and per-function catalog IDs on v1.0 surfaces.

    Because v1.0 generated builders and ``MacroExpander`` self-stamp explicit
    ``@catalogId`` / ``catalogId`` attributes so multi-catalog surfaces work
    without shared state, single-catalog v1.0 payloads can contain repeated
    catalog URIs on every component. Adding ``DefaultCatalogSimplifier()`` to a
    ``TransformerPipeline`` (before ``MacroExpander``, i.e. closer to transport)
    compacts outbound v1.0 batches without changing semantics:

    1. When a v1.0 ``createSurface`` has an explicit non-empty ``catalogId``,
       any component ``@catalogId`` (without a conflicting bare ``catalogId``)
       or nested non-system ``@call`` ``catalogId`` in that surface segment
       matching ``createSurface.catalogId`` is stripped.
    2. When a v1.0 ``createSurface`` omits ``catalogId`` (defaultless surface)
       and every component and non-system function call in that surface segment
       carries the exact same non-empty catalog URI (and no component carries a
       bare ``catalogId``), that URI is hoisted onto ``createSurface.catalogId``
       and the now-redundant per-component and per-function catalog IDs are
       stripped.
    3. Multi-catalog defaultless surfaces, non-v1.0 envelopes, explicit empty
       ``createSurface.catalogId=""``, standalone ``updateComponents`` without a
       preceding ``createSurface`` in the batch, and ``callRendererFunction``
       messages are passed through untouched.

    Streaming note: ``DefaultCatalogSimplifier`` is stateless and inspects only
    the message batch passed to each ``transform_to_transport`` call. Under
    ``A2uiRequestProcessor.create_stream()``, a component-less ``createSurface``
    chunk is not hoisted, and a single-catalog initial chunk of a multi-catalog
    surface may hoist its catalog onto ``createSurface.catalogId`` while later
    cross-catalog chunks retain their explicit ``@catalogId`` annotations.
    """

    async def transform_to_transport(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        if not messages:
            return []

        msg_dicts: list[dict[str, Any]] = to_message_dicts(messages)
        modified_indices: set[int] = set()

        for idx, msg_dict in enumerate(msg_dicts):
            if not _is_v1_0_message(msg_dict):
                continue
            cs = msg_dict.get("createSurface")
            if not isinstance(cs, dict):
                continue
            surface_id = cs.get("surfaceId")
            if not isinstance(surface_id, str):
                continue

            # Collect component lists belonging to this surface segment.
            segment_entries: list[tuple[int, list[Any]]] = []
            cs_comps = cs.get("components")
            if isinstance(cs_comps, list) and cs_comps:
                segment_entries.append((idx, cs_comps))

            for later_idx in range(idx + 1, len(msg_dicts)):
                later = msg_dicts[later_idx]
                if not _is_v1_0_message(later):
                    continue
                later_cs = later.get("createSurface")
                if (
                    isinstance(later_cs, dict)
                    and later_cs.get("surfaceId") == surface_id
                ):
                    break
                later_ds = later.get("deleteSurface")
                if (
                    isinstance(later_ds, dict)
                    and later_ds.get("surfaceId") == surface_id
                ):
                    break
                later_uc = later.get("updateComponents")
                if (
                    isinstance(later_uc, dict)
                    and later_uc.get("surfaceId") == surface_id
                ):
                    uc_comps = later_uc.get("components")
                    if isinstance(uc_comps, list) and uc_comps:
                        segment_entries.append((later_idx, uc_comps))

            if not segment_entries:
                continue

            existing_cid = cs.get("catalogId")
            if existing_cid is not None:
                if isinstance(existing_cid, str) and existing_cid:
                    for entry_idx, comps in segment_entries:
                        if _strip_redundant_from_components(comps, existing_cid):
                            modified_indices.add(entry_idx)
                continue

            # Defaultless createSurface: hoist iff all components & non-system calls agree.
            sole_cid = _find_hoistable_catalog_id(segment_entries)
            if sole_cid is not None:
                cs["catalogId"] = sole_cid
                modified_indices.add(idx)
                for entry_idx, comps in segment_entries:
                    if _strip_redundant_from_components(comps, sole_cid):
                        modified_indices.add(entry_idx)

        return [
            type(orig).model_validate(msg_dicts[i]) if i in modified_indices else orig
            for i, orig in enumerate(messages)
        ]
