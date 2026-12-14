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

"""Metadata extraction and deterministic component-graph pruning for gated templates."""

from __future__ import annotations

from collections import deque
from collections.abc import Collection, Mapping, Sequence
import copy
from typing import Any, TypeGuard

from a2ui.core import A2uiCatalogError

from .._warnings import experimental
from ..catalog_graph import CatalogDecisionGraph
from ..models import ComponentNodeSpec, SlotKind
from .models import (
    GATE_EXTENSION_KEY,
    VARIANT_EXTENSION_KEY,
    GateSpec,
    VariantGroupSpec,
    VariantOption,
)

_ROOT_ID = "root"
_REQUIRED_SINGLE_CHILD_KEYS: tuple[str, ...] = ("child", "trigger", "content")


def _get_extensions(component: Mapping[str, Any]) -> Mapping[str, Any]:
    """Returns the `@metadata.extensions` mapping for `component`, or empty."""
    metadata = component.get("@metadata")
    if not isinstance(metadata, Mapping):
        return {}
    extensions = metadata.get("extensions")
    if not isinstance(extensions, Mapping):
        return {}
    return extensions


def _require_non_empty_ext_str(
    comp_id: str, ext_key: str, field_name: str, raw: Any
) -> str:
    """Validates a required non-blank string field on a gate/variant extension."""
    if not isinstance(raw, str) or not raw.strip():
        raise A2uiCatalogError(
            f"Component '{comp_id}' '{ext_key}.{field_name}' must be a"
            " non-empty string."
        )
    return raw.strip()


def _parse_unit_float(comp_id: str, ext_key: str, field_name: str, raw: Any) -> float:
    """Validates a numeric extension field in `[0.0, 1.0]`."""
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise A2uiCatalogError(
            f"Component '{comp_id}' '{ext_key}.{field_name}' must be a number."
        )
    value = float(raw)
    if not (0.0 <= value <= 1.0):
        raise A2uiCatalogError(
            f"Component '{comp_id}' '{ext_key}.{field_name}' must be in"
            f" [0.0, 1.0], got {value}."
        )
    return value


def _parse_gate_extension(comp_id: str, raw: Any) -> GateSpec:
    """Validates and parses one `a2ui_gate` extension dict."""
    if not isinstance(raw, Mapping):
        raise A2uiCatalogError(
            f"Component '{comp_id}' has invalid '{GATE_EXTENSION_KEY}' extension:"
            " expected a mapping."
        )
    condition = _require_non_empty_ext_str(
        comp_id, GATE_EXTENSION_KEY, "condition", raw.get("condition")
    )
    threshold = _parse_unit_float(
        comp_id, GATE_EXTENSION_KEY, "threshold", raw.get("threshold", 0.5)
    )
    return GateSpec(
        component_id=comp_id,
        condition=condition,
        threshold=threshold,
    )


def _parse_variant_extension(
    comp_id: str, raw: Any
) -> tuple[str, str, str, str | None, bool, float]:
    """Validates and parses one `a2ui_variant` extension dict."""
    if not isinstance(raw, Mapping):
        raise A2uiCatalogError(
            f"Component '{comp_id}' has invalid '{VARIANT_EXTENSION_KEY}' extension:"
            " expected a mapping."
        )
    group = _require_non_empty_ext_str(
        comp_id, VARIANT_EXTENSION_KEY, "group", raw.get("group")
    )
    name = _require_non_empty_ext_str(
        comp_id, VARIANT_EXTENSION_KEY, "name", raw.get("name")
    )
    description = _require_non_empty_ext_str(
        comp_id, VARIANT_EXTENSION_KEY, "description", raw.get("description")
    )
    prompt_raw = raw.get("prompt")
    if prompt_raw is not None and (
        not isinstance(prompt_raw, str) or not prompt_raw.strip()
    ):
        raise A2uiCatalogError(
            f"Component '{comp_id}' '{VARIANT_EXTENSION_KEY}.prompt' must be a"
            " non-empty string when provided."
        )
    allow_none_raw = raw.get("allowNone", False)
    if not isinstance(allow_none_raw, bool):
        raise A2uiCatalogError(
            f"Component '{comp_id}' '{VARIANT_EXTENSION_KEY}.allowNone' must be a bool."
        )
    min_conf = _parse_unit_float(
        comp_id,
        VARIANT_EXTENSION_KEY,
        "minConfidence",
        raw.get("minConfidence", 0.0),
    )
    return (
        group,
        name,
        description,
        prompt_raw.strip() if isinstance(prompt_raw, str) else None,
        allow_none_raw,
        min_conf,
    )


def _merge_variant_group_meta(
    group: str,
    meta_by_group: dict[str, tuple[str | None, bool, float]],
    prompt: str | None,
    allow_none: bool,
    min_conf: float,
) -> None:
    """Merges and checks consistency of variant-group metadata."""
    existing_meta = meta_by_group.get(group)
    if existing_meta is None:
        meta_by_group[group] = (prompt, allow_none, min_conf)
        return
    prev_prompt, prev_allow_none, prev_min_conf = existing_meta
    if prev_allow_none != allow_none:
        raise A2uiCatalogError(
            f"Variant group '{group}' has conflicting 'allowNone' settings."
        )
    if prev_min_conf != min_conf:
        raise A2uiCatalogError(
            f"Variant group '{group}' has conflicting 'minConfidence' settings."
        )
    if prev_prompt is not None and prompt is not None and prev_prompt != prompt:
        raise A2uiCatalogError(
            f"Variant group '{group}' has conflicting 'prompt' settings."
        )
    if prev_prompt is None and prompt is not None:
        meta_by_group[group] = (prompt, prev_allow_none, prev_min_conf)


def _register_variant_option(
    comp_id: str,
    raw_variant: Any,
    options_by_group: dict[str, list[VariantOption]],
    meta_by_group: dict[str, tuple[str | None, bool, float]],
) -> None:
    """Parses and registers one component's `a2ui_variant` declaration."""
    group, name, desc, prompt, allow_none, min_conf = _parse_variant_extension(
        comp_id, raw_variant
    )
    existing_options = options_by_group.setdefault(group, [])
    if any(opt.name == name for opt in existing_options):
        raise A2uiCatalogError(
            f"Duplicate variant name '{name}' in variant group '{group}'."
        )
    _merge_variant_group_meta(group, meta_by_group, prompt, allow_none, min_conf)
    existing_options.append(
        VariantOption(component_id=comp_id, name=name, description=desc)
    )


def _build_variant_groups(
    options_by_group: Mapping[str, Sequence[VariantOption]],
    meta_by_group: Mapping[str, tuple[str | None, bool, float]],
) -> tuple[VariantGroupSpec, ...]:
    """Finalizes and validates all declared variant groups."""
    variant_groups: list[VariantGroupSpec] = []
    for group, options in options_by_group.items():
        prompt, allow_none, min_conf = meta_by_group[group]
        if len(options) < 2 and not allow_none:
            raise A2uiCatalogError(
                f"Variant group '{group}' must define at least 2 options unless"
                " allowNone=True."
            )
        variant_groups.append(
            VariantGroupSpec(
                group=group,
                prompt=prompt or f"Select the best variant for '{group}'.",
                options=tuple(options),
                allow_none=allow_none,
                min_confidence=min_conf,
            )
        )
    return tuple(variant_groups)


def _extract_component_id(comp: Mapping[str, Any], seen_ids: set[str]) -> str:
    """Validates and records a component's unique non-empty string ID."""
    comp_id = comp.get("id")
    if not isinstance(comp_id, str) or not comp_id:
        raise A2uiCatalogError("Every template component must have a string 'id'.")
    if comp_id in seen_ids:
        raise A2uiCatalogError(f"Duplicate component id '{comp_id}' in template.")
    seen_ids.add(comp_id)
    return comp_id


def _extract_gates_and_variants(
    components: Sequence[Mapping[str, Any]],
) -> tuple[tuple[GateSpec, ...], tuple[VariantGroupSpec, ...]]:
    """Internal undecorated implementation of `extract_gates_and_variants`."""
    seen_ids: set[str] = set()
    gates: list[GateSpec] = []
    variant_options_by_group: dict[str, list[VariantOption]] = {}
    variant_meta_by_group: dict[str, tuple[str | None, bool, float]] = {}

    for comp in components:
        comp_id = _extract_component_id(comp, seen_ids)
        extensions = _get_extensions(comp)
        has_gate = GATE_EXTENSION_KEY in extensions
        has_variant = VARIANT_EXTENSION_KEY in extensions
        if not has_gate and not has_variant:
            continue
        if comp_id == _ROOT_ID:
            raise A2uiCatalogError(
                f"Root component '{_ROOT_ID}' cannot carry '{GATE_EXTENSION_KEY}' or"
                f" '{VARIANT_EXTENSION_KEY}'."
            )
        if has_gate and has_variant:
            raise A2uiCatalogError(
                f"Component '{comp_id}' cannot declare both '{GATE_EXTENSION_KEY}' and"
                f" '{VARIANT_EXTENSION_KEY}'."
            )
        if has_gate:
            gates.append(_parse_gate_extension(comp_id, extensions[GATE_EXTENSION_KEY]))
        else:
            _register_variant_option(
                comp_id,
                extensions[VARIANT_EXTENSION_KEY],
                variant_options_by_group,
                variant_meta_by_group,
            )

    if _ROOT_ID not in seen_ids:
        raise A2uiCatalogError(f"Gated template must contain a '{_ROOT_ID}' component.")

    return tuple(gates), _build_variant_groups(
        variant_options_by_group, variant_meta_by_group
    )


def _is_non_str_sequence(value: Any) -> TypeGuard[Sequence[Any]]:
    """Returns True if `value` is a Sequence other than `str` or `bytes`."""
    return isinstance(value, Sequence) and not isinstance(value, (str, bytes))


def _children_slot_ids(children: Any) -> list[str]:
    """Returns child IDs referenced by a `children` list or template object."""
    if _is_non_str_sequence(children):
        return [item for item in children if isinstance(item, str)]
    if isinstance(children, Mapping):
        tmpl_id = children.get("componentId")
        if isinstance(tmpl_id, str):
            return [tmpl_id]
    return []


def _named_child_array_ids(items: Any, child_key: str) -> list[str]:
    """Returns child IDs referenced by a `NAMED_CHILD_ARRAY` slot."""
    if not _is_non_str_sequence(items):
        return []
    return [
        str(entry[child_key])
        for entry in items
        if isinstance(entry, Mapping) and isinstance(entry.get(child_key), str)
    ]


def _lookup_node_spec(
    comp: Mapping[str, Any],
    graph: CatalogDecisionGraph | None,
    surface_catalog_id: str | None,
) -> ComponentNodeSpec | None:
    """Resolves `comp`'s `ComponentNodeSpec` from `graph`, if available."""
    if graph is None:
        return None
    comp_type = comp.get("component")
    if not isinstance(comp_type, str):
        return None
    comp_cid = comp.get("@catalogId") or comp.get("catalogId") or surface_catalog_id
    if isinstance(comp_cid, str) and comp_cid:
        spec = graph.get_component_by_key((comp_cid, comp_type))
        if spec is not None:
            return spec
    return graph.get_component(comp_type)


def _child_ids_of(
    comp: Mapping[str, Any],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> list[str]:
    """Returns all direct child component IDs referenced by `comp`."""
    spec = _lookup_node_spec(comp, graph, surface_catalog_id)
    if spec is not None:
        refs: list[str] = []
        for slot in spec.slots:
            if slot.kind is SlotKind.CHILD:
                val = comp.get(slot.name)
                if isinstance(val, str):
                    refs.append(val)
            elif slot.kind is SlotKind.CHILD_LIST:
                refs.extend(_children_slot_ids(comp.get(slot.name)))
            elif slot.kind is SlotKind.NAMED_CHILD_ARRAY:
                refs.extend(
                    _named_child_array_ids(
                        comp.get(slot.name), slot.child_id_key or "child"
                    )
                )
        return refs

    refs = [
        val
        for key in _REQUIRED_SINGLE_CHILD_KEYS
        if isinstance((val := comp.get(key)), str)
    ]
    refs.extend(_children_slot_ids(comp.get("children")))
    refs.extend(_named_child_array_ids(comp.get("tabs"), "child"))
    return refs


def _strip_gate_metadata(comp: dict[str, Any]) -> None:
    """Removes `a2ui_gate` and `a2ui_variant` from `@metadata.extensions` in place."""
    metadata = comp.get("@metadata")
    if not isinstance(metadata, dict):
        return
    extensions = metadata.get("extensions")
    if not isinstance(extensions, dict):
        return
    extensions.pop(GATE_EXTENSION_KEY, None)
    extensions.pop(VARIANT_EXTENSION_KEY, None)
    if not extensions:
        metadata.pop("extensions", None)
    if not metadata:
        comp.pop("@metadata", None)


def _clean_children_slot(
    comp: dict[str, Any],
    pruned: set[str],
    *,
    slot_name: str = "children",
    required: bool = True,
) -> bool:
    """Filters a `CHILD_LIST` slot in place; returns True if `comp` must be pruned."""
    children = comp.get(slot_name)
    if _is_non_str_sequence(children):
        comp[slot_name] = [
            cid for cid in children if not (isinstance(cid, str) and cid in pruned)
        ]
        return False
    if isinstance(children, Mapping):
        tmpl_id = children.get("componentId")
        if isinstance(tmpl_id, str) and tmpl_id in pruned:
            if required:
                return True
            comp.pop(slot_name, None)
        return False
    return False


def _clean_named_child_array_slot(
    comp: dict[str, Any],
    pruned: set[str],
    *,
    slot_name: str = "tabs",
    child_key: str = "child",
    required: bool = True,
) -> bool:
    """Filters a `NAMED_CHILD_ARRAY` slot in place; returns True if `comp` must be pruned."""
    items = comp.get(slot_name)
    if not _is_non_str_sequence(items):
        return False
    remaining = [
        entry
        for entry in items
        if not (
            isinstance(entry, Mapping)
            and isinstance(entry.get(child_key), str)
            and entry[child_key] in pruned
        )
    ]
    if not remaining:
        if required:
            return True
        comp.pop(slot_name, None)
        return False
    comp[slot_name] = remaining
    return False


def _clean_parent_references(
    comp: dict[str, Any],
    pruned: set[str],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> bool:
    """Cleans references to `pruned` IDs on `comp`; returns True if `comp` must be pruned."""
    spec = _lookup_node_spec(comp, graph, surface_catalog_id)
    if spec is not None:
        for slot in spec.slots:
            if slot.kind is SlotKind.CHILD:
                val = comp.get(slot.name)
                if isinstance(val, str) and val in pruned:
                    if slot.required:
                        return True
                    comp.pop(slot.name, None)
            elif slot.kind is SlotKind.CHILD_LIST:
                if _clean_children_slot(
                    comp, pruned, slot_name=slot.name, required=slot.required
                ):
                    return True
            elif slot.kind is SlotKind.NAMED_CHILD_ARRAY:
                if _clean_named_child_array_slot(
                    comp,
                    pruned,
                    slot_name=slot.name,
                    child_key=slot.child_id_key or "child",
                    required=slot.required,
                ):
                    return True
        return False

    for key in _REQUIRED_SINGLE_CHILD_KEYS:
        val = comp.get(key)
        if isinstance(val, str) and val in pruned:
            return True
    if _clean_children_slot(comp, pruned):
        return True
    return _clean_named_child_array_slot(comp, pruned)


def _cascade_pruned_ids(
    copies: Sequence[dict[str, Any]],
    pruned: set[str],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> None:
    """Propagates pruning upward until fixed point when parents lose required children."""
    changed = True
    while changed:
        changed = False
        for comp in copies:
            comp_id = comp.get("id")
            if not isinstance(comp_id, str) or comp_id in pruned:
                continue
            if _clean_parent_references(
                comp, pruned, graph=graph, surface_catalog_id=surface_catalog_id
            ):
                pruned.add(comp_id)
                changed = True


def _reachable_from_root(
    by_id: Mapping[str, Mapping[str, Any]],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> set[str]:
    """Returns component IDs reachable via BFS from `root`."""
    if _ROOT_ID not in by_id:
        return set()
    reachable: set[str] = {_ROOT_ID}
    queue: deque[str] = deque([_ROOT_ID])
    while queue:
        cid = queue.popleft()
        for child_id in _child_ids_of(
            by_id[cid], graph=graph, surface_catalog_id=surface_catalog_id
        ):
            if child_id in by_id and child_id not in reachable:
                reachable.add(child_id)
                queue.append(child_id)
    return reachable


def _prune_components(
    components: Sequence[Mapping[str, Any]],
    pruned_ids: Collection[str],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> tuple[list[dict[str, Any]], tuple[str, ...]]:
    """Internal undecorated implementation of `prune_components`."""
    copies: list[dict[str, Any]] = [copy.deepcopy(dict(c)) for c in components]
    all_ids = [str(c["id"]) for c in copies if isinstance(c.get("id"), str)]
    pruned: set[str] = set(pruned_ids)
    _cascade_pruned_ids(
        copies, pruned, graph=graph, surface_catalog_id=surface_catalog_id
    )

    if _ROOT_ID in pruned:
        return [], tuple(all_ids)

    by_id: dict[str, dict[str, Any]] = {
        str(c["id"]): c
        for c in copies
        if isinstance(c.get("id"), str) and str(c["id"]) not in pruned
    }
    reachable = _reachable_from_root(
        by_id, graph=graph, surface_catalog_id=surface_catalog_id
    )

    surviving: list[dict[str, Any]] = []
    final_pruned: list[str] = []
    for comp in copies:
        comp_id = str(comp.get("id", ""))
        if comp_id in reachable:
            _strip_gate_metadata(comp)
            surviving.append(comp)
        else:
            final_pruned.append(comp_id)

    return surviving, tuple(final_pruned)


@experimental
def extract_gates_and_variants(
    components: Sequence[Mapping[str, Any]],
) -> tuple[tuple[GateSpec, ...], tuple[VariantGroupSpec, ...]]:
    """Extracts and validates all `a2ui_gate` and `a2ui_variant` declarations.

    Raises:
        A2uiCatalogError: If `root` is missing or gated, if a component declares
            both a gate and a variant, if duplicate component or variant names
            occur, or if any extension dict is malformed.
    """
    return _extract_gates_and_variants(components)


@experimental
def prune_components(
    components: Sequence[Mapping[str, Any]],
    pruned_ids: Collection[str],
    *,
    graph: CatalogDecisionGraph | None = None,
    surface_catalog_id: str | None = None,
) -> tuple[list[dict[str, Any]], tuple[str, ...]]:
    """Prunes `pruned_ids`, cascades upward/downward, and strips gate metadata.

    When `graph` is provided, derives child slots, required-child checks, and
    named child arrays directly from catalog schemas. Otherwise falls back to
    BasicCatalog child keys (`child`, `trigger`, `content`, `children`, `tabs`).
    Unreachable descendants are dropped via BFS from `root`.

    Returns:
        `(surviving_components, all_pruned_ids)`. If `root` loses a required
        child during upward cascade, returns `([], all_component_ids)`.
    """
    return _prune_components(
        components,
        pruned_ids,
        graph=graph,
        surface_catalog_id=surface_catalog_id,
    )
