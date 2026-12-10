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

"""Multi-turn structural shape caching for data-only surface updates."""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from ..models import ActionSpec
from ..payload import PointerSummary


_UNSET: object = object()


def shape_signature(
    pointers: Sequence[PointerSummary],
    *,
    actions: Sequence[ActionSpec] = (),
    mutable_paths: Sequence[str] = (),
    layout: Sequence[str] = (),
    labels: Mapping[str, str] | None = None,
) -> tuple[Any, ...]:
    """Computes a stable structural signature for a payload and block hints.

    Two turns with identical pointer paths, value types, semantic types,
    display labels, sample pointers, element keys, actions, mutable paths,
    layout hints, and label overrides share the same signature, allowing a
    data-only `updateDataModel` without re-running decision models.
    """
    for name, seq in (("mutable_paths", mutable_paths), ("layout", layout)):
        if isinstance(seq, (str, bytes, bytearray)):
            raise TypeError(
                f"{name} must be a sequence of strings, not a single string."
            )
    ptr_sig = tuple(
        sorted(
            (
                p.path,
                p.value_type,
                str(p.semantic_type),
                p.label,
                tuple(sorted(p.element_keys)),
                tuple(sorted(p.sample_pointers)),
            )
            for p in pointers
        )
    )
    action_sig = tuple(
        (a.id, a.label, tuple(sorted(a.context.items()))) for a in actions
    )
    label_sig = tuple(sorted(labels.items())) if labels else ()
    return (
        ptr_sig,
        action_sig,
        tuple(sorted(set(mutable_paths))),
        tuple(layout),
        label_sig,
    )


@dataclass(frozen=True)
class CachedPlan:
    """Cached layout metadata for one surface ID."""

    surface_id: str
    catalog_id: str | None
    template_id: str | None
    signature: tuple[Any, ...]


class PlanCache:
    """Bounded per-session LRU cache mapping `surfaceId` to its last `CachedPlan`."""

    def __init__(self, *, max_entries: int = 64) -> None:
        if max_entries < 1:
            raise ValueError("PlanCache.max_entries must be >= 1.")
        self._max_entries = max_entries
        self._entries: OrderedDict[str, CachedPlan] = OrderedDict()

    def get(self, surface_id: str) -> CachedPlan | None:
        """Returns the cached plan for `surface_id`, or None."""
        entry = self._entries.get(surface_id)
        if entry is not None:
            self._entries.move_to_end(surface_id)
        return entry

    def matches(
        self,
        surface_id: str,
        signature: tuple[Any, ...],
        *,
        catalog_id: str | None | object = _UNSET,
    ) -> CachedPlan | None:
        """Returns the cached plan if `surface_id` exists and matches `signature` and `catalog_id`."""
        entry = self._entries.get(surface_id)
        if entry is None or entry.signature != signature:
            return None
        if catalog_id is not _UNSET and entry.catalog_id != catalog_id:
            return None
        self._entries.move_to_end(surface_id)
        return entry

    def put(self, plan: CachedPlan) -> None:
        """Stores `plan`, evicting the least-recently-used entry if full."""
        self._entries[plan.surface_id] = plan
        self._entries.move_to_end(plan.surface_id)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def invalidate(self, surface_id: str) -> None:
        """Removes `surface_id` from the cache if present."""
        self._entries.pop(surface_id, None)

    def clear(self) -> None:
        """Clears all cached plans."""
        self._entries.clear()

    @contextmanager
    def transaction(self) -> Iterator[PlanCache]:
        """Runs a block against cached plans, rolling back on error.

        Transactions nest safely so multi-block parser commits can roll back
        `PlanCache` atomically alongside `RendererState` and `MacroExpander`.
        """
        snapshot = OrderedDict(self._entries)
        try:
            yield self
        except BaseException:
            self._entries = snapshot
            raise
