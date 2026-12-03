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

"""Deterministic ID allocator for generated component subtrees."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Optional

from a2ui.core import A2uiValidationError


class IdAllocator:
    """Deterministic allocator generating scoped component IDs.

    Args:
        scope_prefix: Prefix for auto-allocated IDs (``<scope>__<component>_<n>``)
            and, unless ``preserve_ids`` is set, for explicit IDs.
        existing_ids: IDs that auto-allocation must skip. An explicit ID may
            still resolve to one of them.
        preserve_ids: Whether explicit IDs are kept verbatim instead of being
            namespaced under ``scope_prefix``.
        external_ids: IDs owned outside this tree (for example ``ComponentRef``
            targets or caller-reserved IDs). Neither auto-allocation nor an
            explicit ID may resolve to one of them.
    """

    def __init__(
        self,
        scope_prefix: str = "c",
        existing_ids: Optional[Iterable[str]] = None,
        *,
        preserve_ids: bool = False,
        external_ids: Optional[Iterable[str]] = None,
    ):
        self.scope_prefix = scope_prefix
        self.preserve_ids = preserve_ids
        self.counters: dict[str, int] = {}
        self.existing_ids: set[str] = set(existing_ids) if existing_ids else set()
        self._claimed_ids: set[str] = set()
        self._external_ids: set[str] = set(external_ids) if external_ids else set()
        self.existing_ids.update(self._external_ids)

    def _with_scope(self, scope_prefix: str) -> IdAllocator:
        """Returns an allocator for ``scope_prefix`` sharing reserved and claimed IDs."""
        scoped = IdAllocator(scope_prefix=scope_prefix, preserve_ids=self.preserve_ids)
        scoped.existing_ids = self.existing_ids
        scoped._claimed_ids = self._claimed_ids
        scoped._external_ids = self._external_ids
        return scoped

    def _check_unclaimed(self, candidate: str, explicit_id: str) -> None:
        resolved = "" if candidate == explicit_id else f" (resolved to {candidate!r})"
        if candidate in self._external_ids:
            raise A2uiValidationError(
                f"Explicit component id {explicit_id!r}{resolved} collides with a"
                " reserved or referenced component id."
            )
        if candidate in self._claimed_ids:
            raise A2uiValidationError(
                f"Duplicate explicit component id {explicit_id!r}{resolved}."
            )

    def _claim(self, component_id: str) -> None:
        """Marks an already-resolved explicit component ID as claimed in this tree."""
        self._check_unclaimed(component_id, component_id)
        self._claimed_ids.add(component_id)
        self.existing_ids.add(component_id)

    def allocate(self, component_name: str, preferred_id: Optional[str] = None) -> str:
        """Returns the wire ID for a component, honoring an explicit ``preferred_id``.

        Raises:
            A2uiValidationError: If ``preferred_id`` resolves to an ID already
                claimed in this tree or owned externally.
        """
        if preferred_id:
            candidate = (
                preferred_id
                if self.preserve_ids
                else f"{self.scope_prefix}__{preferred_id}"
            )
            self._check_unclaimed(candidate, preferred_id)
            self._claimed_ids.add(candidate)
            self.existing_ids.add(candidate)
            return candidate
        prefix = component_name.lower()
        while True:
            self.counters[prefix] = self.counters.get(prefix, 0) + 1
            candidate = f"{self.scope_prefix}__{prefix}_{self.counters[prefix]}"
            if candidate not in self.existing_ids:
                self.existing_ids.add(candidate)
                self._claimed_ids.add(candidate)
                return candidate
