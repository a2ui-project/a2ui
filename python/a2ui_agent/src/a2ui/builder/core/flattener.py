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

"""Converts hierarchical builder nodes into the flat A2UI wire component list."""

from __future__ import annotations

from collections.abc import Sequence, Set as AbstractSet
from typing import Any, Optional, Union

from a2ui.core import A2uiValidationError

from .base_node import ComponentBuilderNode, ComponentRef
from .child import FlattenContext, dump_component, emit_component
from .id_allocator import IdAllocator


def _next_unused_root_id(start_index: int, taken: AbstractSet[str]) -> str:
    """Returns the first ``root_<n>`` (starting at ``start_index``) not in ``taken``."""
    idx = start_index
    while f"root_{idx}" in taken:
        idx += 1
    return f"root_{idx}"


def _collect_unscoped_ids(
    roots: Sequence[ComponentBuilderNode], *, preserve_ids: bool
) -> set[str]:
    """Returns the IDs that land on the wire unscoped: ``ComponentRef`` IDs and,
    with ``preserve_ids``, explicit node IDs.

    Runs a throwaway scan so anonymous roots can pick final ``root_<n>`` scopes
    before Pass 1 reserves descendant IDs under them. Errors are left for Pass 1
    to raise.
    """
    scan = FlattenContext(prefix="", preserve_ids=preserve_ids)
    for index, node in enumerate(roots):
        if isinstance(node, ComponentRef):
            if node.id:
                scan.external_ids.add(node.id)
            continue
        scan.prefix = f"\x00{index}"
        scan.root_node_id = id(node)
        scan.error = None
        emit_component(node, scan)
    unscoped = set(scan.external_ids)
    if preserve_ids:
        unscoped.update(scan.seen_explicit)
    return unscoped


def _flatten_root_entries(
    entries: Sequence[tuple[ComponentBuilderNode, Optional[str], str]],
    *,
    reserved_ids: Optional[AbstractSet[str]] = None,
    preserve_ids: bool = False,
) -> list[dict[str, Any]]:
    """Flattens one or more root entries inside a shared two-pass context.

    Each entry is ``(node, root_id, scope_prefix)``. ``root_id`` is the final
    wire ID of the root (``None`` lets the allocator choose one), and
    ``scope_prefix`` is the final scope its descendants are namespaced under.
    Both must be decided before this call so Pass 1 reservations match Pass 2.
    """
    reserved: set[str] = set(reserved_ids) if reserved_ids else set()
    external_ids: set[str] = set(reserved_ids) if reserved_ids else set()
    seen_explicit: set[str] = set()
    visited: set[int] = set()

    # Pass 1: reserve explicit IDs and ComponentRef IDs across all roots.
    for node, root_id, scope_prefix in entries:
        if isinstance(node, ComponentRef):
            if node.id:
                reserved.add(node.id)
                external_ids.add(node.id)
            continue
        if id(node) in visited:
            continue
        if root_id:
            if root_id in seen_explicit:
                raise A2uiValidationError(
                    f"Duplicate explicit component id {root_id!r}."
                )
            seen_explicit.add(root_id)
            reserved.add(root_id)
        scan = FlattenContext(
            prefix=scope_prefix,
            reserved=reserved,
            external_ids=external_ids,
            seen_explicit=seen_explicit,
            preserve_ids=preserve_ids,
            visited=visited,
            root_node_id=id(node),
        )
        emit_component(node, scan)
        if scan.error is not None:
            raise scan.error

    collisions = seen_explicit & external_ids
    if collisions:
        first = sorted(collisions)[0]
        raise A2uiValidationError(
            f"Explicit component id {first!r} collides with a reserved or"
            " referenced component id."
        )

    # Pass 2: allocate and emit every root in post-order with shared DAG state.
    base_allocator = IdAllocator(
        scope_prefix="root",
        existing_ids=reserved,
        preserve_ids=preserve_ids,
        external_ids=external_ids,
    )
    components: list[dict[str, Any]] = []
    assigned: dict[int, str] = {}

    for node, root_id, scope_prefix in entries:
        if isinstance(node, ComponentRef):
            continue
        key = id(node)
        if key in assigned:
            continue
        scoped_allocator = base_allocator._with_scope(scope_prefix)
        if root_id:
            resolved_root_id = root_id
            scoped_allocator._claim(resolved_root_id)
        else:
            resolved_root_id = scoped_allocator.allocate(node.component)
        context = FlattenContext(
            prefix=scope_prefix,
            allocator=scoped_allocator,
            reserved=reserved,
            external_ids=external_ids,
            seen_explicit=seen_explicit,
            preserve_ids=preserve_ids,
            components=components,
            assigned=assigned,
        )
        assigned[key] = resolved_root_id

        # dump_component emits the root's descendants first, so the root lands last.
        payload = dump_component(node, resolved_root_id, context)
        if context.error is not None:
            raise context.error
        components.append(payload)

    return components


def flatten_component_tree(
    root: Union[ComponentBuilderNode, Sequence[ComponentBuilderNode]],
    root_id: Optional[str] = None,
    *,
    reserved_ids: Optional[AbstractSet[str]] = None,
    preserve_ids: bool = False,
) -> list[dict[str, Any]]:
    """Flattens a builder subtree (or sequence of roots) into post-order A2UI component dicts."""
    if isinstance(root, Sequence) and not isinstance(
        root, (str, bytes, ComponentBuilderNode)
    ):
        # Every unscoped wire ID must be known before anonymous roots pick their
        # ``root_<n>`` IDs, so Pass 1 reserves descendants under the final scopes.
        taken_scopes: set[str] = set(reserved_ids) if reserved_ids else set()
        if not root_id and any(
            not isinstance(item, ComponentRef) and not item.id for item in root
        ):
            taken_scopes.update(_collect_unscoped_ids(root, preserve_ids=preserve_ids))
        for item in root:
            if item.id:
                taken_scopes.add(item.id)
        entries: list[tuple[ComponentBuilderNode, Optional[str], str]] = []
        for index, item in enumerate(root):
            item_id = item.id
            if root_id:
                scope_prefix = f"{root_id}_{index}"
                entries.append((item, scope_prefix, scope_prefix))
            elif item_id:
                entries.append((item, item_id, item_id))
            else:
                anonymous_id = _next_unused_root_id(index, taken_scopes)
                taken_scopes.add(anonymous_id)
                entries.append((item, anonymous_id, anonymous_id))
        return _flatten_root_entries(
            entries,
            reserved_ids=reserved_ids,
            preserve_ids=preserve_ids,
        )

    if isinstance(root, ComponentRef):
        # Already on the surface; there is nothing to emit.
        return []

    prefix = root_id or root.id or "root"
    return _flatten_root_entries(
        [(root, root_id or root.id, prefix)],
        reserved_ids=reserved_ids,
        preserve_ids=preserve_ids,
    )
