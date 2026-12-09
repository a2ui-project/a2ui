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

"""Single-batch UI gate, routing tier selector, and catalog pruning router."""

from __future__ import annotations

from collections import OrderedDict, deque
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
import math
from typing import (
    Any,
    Generic,
    Literal,
    Protocol,
    TypeAlias,
    TypeVar,
    overload,
    runtime_checkable,
)

from a2ui.catalog_transformers import ComponentPruningTransformer
from a2ui.core import A2uiCatalogError, CatalogApi, to_protocol_version
from a2ui.core.schema import ProtocolVersion

from .. import (
    CatalogDecisionGraph,
    ComponentNodeSpec,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    InputPart,
    QuestionKind,
    SlotKind,
)
from .._internal import _WireEnum
from .._warnings import experimental
from ..catalog_graph import _build_catalog_decision_graph
from ..runtime import _invoke_decision_model

_NodeKey: TypeAlias = tuple[int, str]
_MAX_GRAPH_CACHE_ENTRIES = 64

RouteReason: TypeAlias = Literal[
    "",
    "needs_ui_below_threshold",
    "tight_budget_no_templates",
    "tight_budget_template",
    "tight_budget_below_template_threshold",
    "catalog_exceeds_max_components",
    "batch_exceeds_max_questions",
    "pruned_catalog_empty",
    "selected_pruned_catalog",
    "tier_distribution_empty",
    "selected_template",
    "selected_sandbox_app",
    "selected_full_catalog",
]


@runtime_checkable
class SurfaceTemplateSpec(Protocol):
    """Minimal structural protocol for templates registered with `DecisionCascadeRouter`."""

    @property
    def id(self) -> str:
        """Stable unique identifier used as the decision candidate label."""

    @property
    def description(self) -> str:
        """Short natural-language description shown to the decision model."""

    @property
    def catalog_id(self) -> str | None:
        """Optional target catalog identifier required to render this template."""


TemplateT = TypeVar("TemplateT", bound=SurfaceTemplateSpec)


class CascadeTier(_WireEnum):
    """Execution tier selected by `DecisionCascadeRouter`."""

    TEXT_ONLY = "text_only"
    TEMPLATE = "template"
    PRUNED_CATALOG = "pruned_catalog"
    FULL_CATALOG = "full_catalog"
    SANDBOX_APP = "sandbox_app"


class CascadeBatchFormatter(Protocol):
    """Hook for customizing the `DecisionBatch` constructed by `DecisionCascadeRouter`."""

    def __call__(
        self,
        *,
        prompt: str,
        catalogs: Sequence[CatalogApi],
        graph: CatalogDecisionGraph | None,
        templates: Sequence[SurfaceTemplateSpec],
        config: CascadeConfig,
        latency_budget_ms: float | None,
        allow_sandbox_app: bool,
        include_tier: bool,
        include_prune: bool,
        context: Mapping[str, Any] | None,
        conversation: Sequence[ConversationTurn],
        input_parts: Sequence[InputPart],
    ) -> DecisionBatch:
        """Builds the `DecisionBatch` evaluated for a single `route()` call."""


def _validate_unit_interval(name: str, value: float) -> None:
    """Validates that `value` is finite and lies in `[0.0, 1.0]`."""
    if not math.isfinite(value) or not (0.0 <= value <= 1.0):
        raise ValueError(f"{name} must be in [0.0, 1.0], got {value}.")


@dataclass(frozen=True)
class CascadeConfig:
    """Thresholds and bounds controlling `DecisionCascadeRouter.route`.

    Attributes:
        needs_ui_threshold: Minimum `gate:needs_ui` probability to render a UI.
        tight_budget_ms: Latency budget below which only `TEMPLATE` or
            `TEXT_ONLY` routes are allowed.
        template_min_confidence: Minimum `route:template` probability required
            to select `TEMPLATE` (applies to both tight-budget and normal-budget
            routing).
        prune_threshold: Minimum `prune:<cid_idx>:<comp_name>` probability to
            keep a component before closure and floor inclusion.
        max_components: Maximum total components across catalogs eligible for
            per-component pruning questions.
        max_questions: Optional cap on total questions in the routing batch.
            When adding `prune:*` questions would exceed this cap, pruning
            questions are omitted and `PRUNED_CATALOG` falls back to
            `FULL_CATALOG`.
        layout_floor: Optional explicit sequence of component names always
            preserved when present in a catalog during pruning. Defaults to
            `None`, which derives a catalog-agnostic structural floor from
            `ComponentNodeSpec` metadata (highest-scored Surface-eligible
            `CHILD_LIST` container, `CHILD` wrapper, string-bearing leaf, and
            action-capable component). Pass `()` to disable the floor.
        batch_formatter: Optional callable overriding the default English
            `DecisionBatch` state and question builder.
    """

    needs_ui_threshold: float = 0.50
    tight_budget_ms: float = 500.0
    template_min_confidence: float = 0.70
    prune_threshold: float = 0.25
    max_components: int = 128
    max_questions: int | None = None
    layout_floor: tuple[str, ...] | None = None
    batch_formatter: CascadeBatchFormatter | None = None

    def __post_init__(self) -> None:
        _validate_unit_interval("needs_ui_threshold", self.needs_ui_threshold)
        _validate_unit_interval("template_min_confidence", self.template_min_confidence)
        _validate_unit_interval("prune_threshold", self.prune_threshold)
        if not math.isfinite(self.tight_budget_ms) or self.tight_budget_ms < 0.0:
            raise ValueError(
                f"tight_budget_ms must be non-negative, got {self.tight_budget_ms}."
            )
        if self.max_components < 1:
            raise ValueError(f"max_components must be >= 1, got {self.max_components}.")
        if self.max_questions is not None and self.max_questions < 1:
            raise ValueError(
                f"max_questions must be >= 1 when set, got {self.max_questions}."
            )
        if self.layout_floor is not None:
            if isinstance(self.layout_floor, (str, bytes)):
                raise TypeError(
                    "CascadeConfig.layout_floor must be a sequence of component names,"
                    " not a string."
                )
            object.__setattr__(self, "layout_floor", tuple(self.layout_floor))
        if self.batch_formatter is not None and not callable(self.batch_formatter):
            raise TypeError(
                "CascadeConfig.batch_formatter must be callable when provided."
            )


@dataclass(frozen=True)
class RouteDecision(Generic[TemplateT]):
    """Routing decision returned by `DecisionCascadeRouter.route`.

    Attributes:
        tier: Selected `CascadeTier`.
        catalogs: Catalogs to pass downstream (pruned for `PRUNED_CATALOG`,
            original for `FULL_CATALOG`/`TEMPLATE`/`SANDBOX_APP`, empty for
            `TEXT_ONLY`).
        template_id: Selected template `id` when `tier` is
            `CascadeTier.TEMPLATE`.
        template: Selected template object when `tier` is
            `CascadeTier.TEMPLATE`.
        needs_ui_probability: Calibrated probability of `gate:needs_ui`.
        tier_confidence: Confidence score associated with the selected route.
        template_confidence: Confidence score of `template` when selected.
        reason: Short machine-readable explanation of the routing decision.
        answers: Raw `DecisionAnswer` tuple returned by the decision model.
    """

    tier: CascadeTier
    catalogs: tuple[CatalogApi, ...] = ()
    template_id: str | None = None
    template: TemplateT | None = None
    needs_ui_probability: float = 0.0
    tier_confidence: float = 0.0
    template_confidence: float = 0.0
    reason: RouteReason = ""
    answers: tuple[DecisionAnswer, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        object.__setattr__(self, "tier", CascadeTier(self.tier))
        object.__setattr__(self, "catalogs", tuple(self.catalogs))
        object.__setattr__(self, "answers", tuple(self.answers))


def _rank_candidates(
    candidates: Sequence[str], probabilities: Mapping[str, float]
) -> list[tuple[str, float]]:
    """Ranks `candidates` by descending finite probability with deterministic tie-break."""
    indexed: list[tuple[int, str, float, float]] = []
    for idx, name in enumerate(candidates):
        raw = float(probabilities.get(name, 0.0))
        sort_score = round(-raw, 6) if math.isfinite(raw) else float("inf")
        indexed.append((idx, name, raw, sort_score))
    indexed.sort(key=lambda item: (item[3], item[0]))
    return [(name, prob) for _, name, prob, _ in indexed]


def _best_scored_key(
    candidates: Iterable[_NodeKey],
    scores: Mapping[_NodeKey, float],
    decl_index: Mapping[_NodeKey, int],
    *,
    preferred_cid_idx: int | None = None,
    preferred_kept: set[_NodeKey] | None = None,
) -> _NodeKey | None:
    """Returns the highest-scoring node key with deterministic tie-breaking."""
    items = list(candidates)
    if not items:
        return None
    return min(
        items,
        key=lambda key: (
            0 if preferred_kept is not None and key in preferred_kept else 1,
            round(-scores.get(key, 0.0), 6),
            0 if preferred_cid_idx is not None and key[0] == preferred_cid_idx else 1,
            decl_index[key],
        ),
    )


def _format_cascade_state(
    prompt: str,
    catalogs: Sequence[CatalogApi],
    templates: Sequence[SurfaceTemplateSpec],
    latency_budget_ms: float | None,
    allow_sandbox_app: bool,
) -> str:
    """Formats the default English `DecisionBatch.state` string for cascade routing."""
    catalog_summary = ", ".join(
        f"{cat.catalog_id} ({len(cat.components)} components)" for cat in catalogs
    )
    parts = [
        f"User request: {prompt}",
        f"Catalogs: {catalog_summary}",
        f"Registered templates: {len(templates)}",
        f"Sandbox app allowed: {allow_sandbox_app}",
    ]
    if latency_budget_ms is not None:
        parts.append(f"Latency budget (ms): {latency_budget_ms:.1f}")
    return "\n".join(parts)


def _build_tier_options(
    has_templates: bool, allow_sandbox_app: bool
) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Builds ordered `route:tier` options and parallel descriptions."""
    entries: list[tuple[str, str]] = []
    if has_templates:
        entries.append((
            CascadeTier.TEMPLATE.value,
            "Match a pre-registered UI surface template directly.",
        ))
    entries.append((
        CascadeTier.PRUNED_CATALOG.value,
        "Generate a UI surface with a pruned component subset.",
    ))
    entries.append((
        CascadeTier.FULL_CATALOG.value,
        "Generate a UI surface with the full component catalogs.",
    ))
    if allow_sandbox_app:
        entries.append((
            CascadeTier.SANDBOX_APP.value,
            "Launch an interactive sandbox app beyond standard components.",
        ))
    return tuple(k for k, _ in entries), tuple(d for _, d in entries)


def _build_prune_questions(
    catalogs: Sequence[CatalogApi], graph: CatalogDecisionGraph
) -> list[DecisionQuestion]:
    """Builds `prune:<cid_idx>:<comp_name>` boolean questions per component."""
    questions: list[DecisionQuestion] = []
    for cid_idx, catalog in enumerate(catalogs):
        for comp_name in catalog.components:
            spec = graph.get_component_by_key((catalog.catalog_id, comp_name))
            desc = spec.description if spec is not None and spec.description else ""
            prompt = (
                f"Keep component '{comp_name}' ({desc}) for this UI?"
                if desc
                else f"Keep component '{comp_name}' for this UI?"
            )
            questions.append(
                DecisionQuestion(
                    id=f"prune:{cid_idx}:{comp_name}",
                    kind=QuestionKind.BOOLEAN,
                    prompt=prompt,
                )
            )
    return questions


def _build_cascade_batch(
    *,
    prompt: str,
    catalogs: Sequence[CatalogApi],
    graph: CatalogDecisionGraph | None,
    templates: Sequence[SurfaceTemplateSpec],
    config: CascadeConfig,
    latency_budget_ms: float | None,
    allow_sandbox_app: bool,
    include_tier: bool,
    include_prune: bool,
    context: Mapping[str, Any] | None,
    conversation: Sequence[ConversationTurn],
    input_parts: Sequence[InputPart],
) -> DecisionBatch:
    """Constructs the default single `DecisionBatch` evaluated by `route()`."""
    del config
    questions: list[DecisionQuestion] = [
        DecisionQuestion(
            id="gate:needs_ui",
            kind=QuestionKind.BOOLEAN,
            prompt=(
                "Does this request benefit from a visual UI surface over plain text?"
            ),
            context={
                "yes": "Structured or interactive UI improves clarity or usability.",
                "no": "A plain text response answers the request directly.",
            },
        )
    ]
    if include_tier:
        tier_options, tier_texts = _build_tier_options(
            bool(templates), allow_sandbox_app
        )
        questions.append(
            DecisionQuestion(
                id="route:tier",
                kind=QuestionKind.CHOICE,
                prompt="Which rendering tier best fits this request?",
                options=tier_options,
                option_texts=tier_texts,
                allow_none=False,
            )
        )
    if templates:
        questions.append(
            DecisionQuestion(
                id="route:template",
                kind=QuestionKind.CHOICE,
                prompt="Which registered UI surface template matches this request?",
                options=tuple(t.id for t in templates),
                option_texts=tuple(t.description for t in templates),
                allow_none=True,
            )
        )
    if include_prune and graph is not None:
        questions.extend(_build_prune_questions(catalogs, graph))
    state = _format_cascade_state(
        prompt, catalogs, templates, latency_budget_ms, allow_sandbox_app
    )
    return DecisionBatch(
        shared_context=dict(context) if context is not None else {},
        questions=tuple(questions),
        state=state,
        conversation=tuple(conversation),
        input_parts=tuple(input_parts),
    )


def _index_answers(
    answers: Sequence[DecisionAnswer],
    expected_ids: Sequence[str],
) -> dict[str, DecisionAnswer]:
    """Maps model answers by question ID and fails loudly if any are missing."""
    by_id = {ans.question_id: ans for ans in answers}
    missing = [qid for qid in expected_ids if qid not in by_id]
    if missing:
        raise DecisionModelError(
            f"Decision model omitted answers for questions: {missing}."
        )
    return by_id


def _is_surface_eligible(spec: ComponentNodeSpec | None) -> bool:
    """Returns whether a component may sit directly at the surface root."""
    if spec is None or not spec.allowed_parents:
        return True
    return "Surface" in spec.allowed_parents


def _edge_allowed(
    parent_spec: ComponentNodeSpec | None,
    parent_name: str,
    child_spec: ComponentNodeSpec | None,
    child_name: str,
) -> bool:
    """Returns whether `parent_name` may contain `child_name` under catalog rules."""
    if (
        child_spec is not None
        and child_spec.allowed_parents
        and parent_name not in child_spec.allowed_parents
    ):
        return False
    if (
        parent_spec is not None
        and parent_spec.allowed_children
        and child_name not in parent_spec.allowed_children
    ):
        return False
    return True


def _build_parent_to_children_edges(
    all_keys: Sequence[_NodeKey],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    keys_by_name: Mapping[str, list[_NodeKey]],
) -> dict[_NodeKey, list[_NodeKey]]:
    """Builds allowed parent-to-child adjacency lists across all active catalogs."""
    children_by_parent: dict[_NodeKey, list[_NodeKey]] = {key: [] for key in all_keys}
    for child_key in all_keys:
        child_spec = specs.get(child_key)
        if child_spec is None or not child_spec.allowed_parents:
            continue
        child_name = child_key[1]
        for parent_name in child_spec.allowed_parents:
            for parent_key in keys_by_name.get(parent_name, ()):
                if _edge_allowed(
                    specs.get(parent_key), parent_name, child_spec, child_name
                ):
                    children_by_parent[parent_key].append(child_key)
    return children_by_parent


def _compute_surface_distances(
    all_keys: Sequence[_NodeKey],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    keys_by_name: Mapping[str, list[_NodeKey]],
) -> dict[_NodeKey, int]:
    """Computes shortest parent-chain distances to a `"Surface"`-eligible root."""
    children_by_parent = _build_parent_to_children_edges(all_keys, specs, keys_by_name)
    distances: dict[_NodeKey, int] = {
        key: 0 for key in all_keys if _is_surface_eligible(specs.get(key))
    }
    queue: deque[_NodeKey] = deque(distances)
    while queue:
        parent_key = queue.popleft()
        next_dist = distances[parent_key] + 1
        for child_key in children_by_parent[parent_key]:
            if child_key not in distances:
                distances[child_key] = next_dist
                queue.append(child_key)
    return distances


def _kept_reaching_surface(
    kept: set[_NodeKey],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
) -> set[_NodeKey]:
    """Returns the subset of `kept` connected to a `"Surface"`-eligible root."""
    reaching = {key for key in kept if _is_surface_eligible(specs.get(key))}
    queue: deque[_NodeKey] = deque(reaching)
    while queue:
        parent_key = queue.popleft()
        parent_spec = specs.get(parent_key)
        parent_name = parent_key[1]
        for child_key in kept:
            if child_key in reaching:
                continue
            child_spec = specs.get(child_key)
            if _edge_allowed(parent_spec, parent_name, child_spec, child_key[1]):
                reaching.add(child_key)
                queue.append(child_key)
    return reaching


def _valid_upward_parents(
    curr_key: _NodeKey,
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    keys_by_name: Mapping[str, list[_NodeKey]],
    dist_to_surface: Mapping[_NodeKey, int],
) -> list[_NodeKey]:
    """Returns valid parents of `curr_key` strictly closer to `"Surface"`."""
    curr_spec = specs.get(curr_key)
    if curr_spec is None:
        return []
    curr_dist = dist_to_surface[curr_key]
    curr_name = curr_key[1]
    result: list[_NodeKey] = []
    for parent_name in curr_spec.allowed_parents:
        for parent_key in keys_by_name.get(parent_name, ()):
            if (
                parent_key in dist_to_surface
                and dist_to_surface[parent_key] < curr_dist
                and _edge_allowed(
                    specs.get(parent_key), parent_name, curr_spec, curr_name
                )
            ):
                result.append(parent_key)
    return result


def _trace_upward_path(
    start: _NodeKey,
    kept: set[_NodeKey],
    reaching: set[_NodeKey],
    keys_by_name: Mapping[str, list[_NodeKey]],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    scores: Mapping[_NodeKey, float],
    decl_index: Mapping[_NodeKey, int],
    dist_to_surface: Mapping[_NodeKey, int],
) -> tuple[list[_NodeKey], bool]:
    """Traces best-scored upward parents from `start` until reaching a root."""
    curr = start
    path: list[_NodeKey] = []
    while curr not in reaching and not _is_surface_eligible(specs.get(curr)):
        candidates = _valid_upward_parents(curr, specs, keys_by_name, dist_to_surface)
        best_parent = _best_scored_key(
            candidates,
            scores,
            decl_index,
            preferred_cid_idx=curr[0],
            preferred_kept=kept,
        )
        if best_parent is None:
            return path, False
        path.append(best_parent)
        curr = best_parent
    return path, True


def _close_upward(
    kept: set[_NodeKey],
    all_keys: Sequence[_NodeKey],
    keys_by_name: Mapping[str, list[_NodeKey]],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    scores: Mapping[_NodeKey, float],
    decl_index: Mapping[_NodeKey, int],
    dist_to_surface: Mapping[_NodeKey, int],
) -> bool:
    """Closes `kept` upward along `allowed_parents` to a `"Surface"`-eligible root."""
    added = False
    reaching = _kept_reaching_surface(kept, specs)
    for key in all_keys:
        if key not in kept or key in reaching or key not in dist_to_surface:
            continue
        path, reached = _trace_upward_path(
            key,
            kept,
            reaching,
            keys_by_name,
            specs,
            scores,
            decl_index,
            dist_to_surface,
        )
        if not reached:
            continue
        newly_reaching = [node for node in (*path, key) if node not in reaching]
        for node in path:
            if node not in kept:
                kept.add(node)
                added = True
        queue: deque[_NodeKey] = deque(newly_reaching)
        reaching.update(newly_reaching)
        while queue:
            parent_key = queue.popleft()
            parent_spec = specs.get(parent_key)
            parent_name = parent_key[1]
            for child_key in kept:
                if child_key not in reaching and _edge_allowed(
                    parent_spec, parent_name, specs.get(child_key), child_key[1]
                ):
                    reaching.add(child_key)
                    queue.append(child_key)
    return added


def _valid_children_for(
    parent_key: _NodeKey,
    parent_spec: ComponentNodeSpec,
    keys_by_name: Mapping[str, list[_NodeKey]],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
) -> list[_NodeKey]:
    """Returns mutually valid children in `parent_spec.allowed_children`."""
    parent_name = parent_key[1]
    result: list[_NodeKey] = []
    for child_name in parent_spec.allowed_children:
        for child_key in keys_by_name.get(child_name, ()):
            if _edge_allowed(
                parent_spec, parent_name, specs.get(child_key), child_name
            ):
                result.append(child_key)
    return result


def _close_downward(
    kept: set[_NodeKey],
    all_keys: Sequence[_NodeKey],
    keys_by_name: Mapping[str, list[_NodeKey]],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    scores: Mapping[_NodeKey, float],
    decl_index: Mapping[_NodeKey, int],
) -> bool:
    """Ensures kept containers with `allowed_children` retain their top valid child."""
    added = False
    for key in all_keys:
        if key not in kept:
            continue
        spec = specs.get(key)
        if spec is None or not spec.allowed_children:
            continue
        valid_children = _valid_children_for(key, spec, keys_by_name, specs)
        if not valid_children or any(ch in kept for ch in valid_children):
            continue
        top_child = _best_scored_key(
            valid_children, scores, decl_index, preferred_cid_idx=key[0]
        )
        if top_child is not None:
            kept.add(top_child)
            added = True
    return added


def _has_string_slot(spec: ComponentNodeSpec) -> bool:
    """Returns whether `spec` exposes a string-valued data or literal slot."""
    return any(
        slot.kind in (SlotKind.DATA_VALUE, SlotKind.LITERAL_PRIMITIVE)
        and slot.value_type == "string"
        for slot in spec.slots
    )


def _derive_structural_floor(
    all_keys: Sequence[_NodeKey],
    specs: Mapping[_NodeKey, ComponentNodeSpec | None],
    scores: Mapping[_NodeKey, float],
    decl_index: Mapping[_NodeKey, int],
) -> set[_NodeKey]:
    """Derives a catalog-agnostic structural floor from `ComponentNodeSpec` metadata."""
    child_list_roots: list[_NodeKey] = []
    child_wrapper_roots: list[_NodeKey] = []
    string_leaves: list[_NodeKey] = []
    action_nodes: list[_NodeKey] = []
    for key in all_keys:
        spec = specs.get(key)
        if spec is None:
            continue
        if _is_surface_eligible(spec):
            if any(slot.kind is SlotKind.CHILD_LIST for slot in spec.slots):
                child_list_roots.append(key)
            if any(slot.kind is SlotKind.CHILD for slot in spec.slots):
                child_wrapper_roots.append(key)
        if not spec.is_container and _has_string_slot(spec):
            string_leaves.append(key)
        if spec.has_action_slot:
            action_nodes.append(key)

    floor: set[_NodeKey] = set()
    for bucket in (
        child_list_roots,
        child_wrapper_roots,
        string_leaves,
        action_nodes,
    ):
        winner = _best_scored_key(bucket, scores, decl_index)
        if winner is not None:
            floor.add(winner)
    return floor


_NO_PARENT_SENTINEL = "\x00__no_parent__"


def _has_explicit_empty_hint(schema: Any, key: str) -> bool:
    """Returns whether `schema` or any of its `allOf` branches declares `key: []`."""
    if not isinstance(schema, Mapping):
        return False
    direct = schema.get(key)
    if isinstance(direct, list) and len(direct) == 0:
        return True
    all_of = schema.get("allOf")
    if isinstance(all_of, Sequence) and not isinstance(all_of, (str, bytes)):
        return any(_has_explicit_empty_hint(sub, key) for sub in all_of)
    return False


def _validate_route_catalogs(catalogs: Sequence[CatalogApi]) -> None:
    """Validates `catalogs` for `DecisionCascadeRouter.route`, rejecting v0.8 and mismatches."""
    seen_ids: set[str] = set()
    versions: set[ProtocolVersion] = set()
    for cat in catalogs:
        if cat.catalog_id in seen_ids:
            raise A2uiCatalogError(f"Duplicate catalog_id {cat.catalog_id!r}.")
        seen_ids.add(cat.catalog_id)
        ver = to_protocol_version(cat.protocol_version)
        if ver == ProtocolVersion.V0_8:
            raise A2uiCatalogError(
                "DecisionCascadeRouter does not support deprecated A2UI v0.8"
                f" catalogs (got {cat.catalog_id!r}); use v0.9 or later."
            )
        versions.add(ver)
    if len(versions) > 1:
        raise A2uiCatalogError(
            "All catalogs passed to DecisionCascadeRouter.route must share a"
            f" single protocol version, got {sorted(v.value for v in versions)}."
        )
    sole_version = next(iter(versions))
    if len(catalogs) > 1 and sole_version != ProtocolVersion.V1_0:
        raise A2uiCatalogError(
            f"Multiple catalogs require A2UI v1.0, got {sole_version.value}."
        )


def _prune_catalogs(
    catalogs: Sequence[CatalogApi],
    graph: CatalogDecisionGraph,
    answers: Mapping[str, DecisionAnswer],
    config: CascadeConfig,
) -> tuple[CatalogApi, ...] | None:
    """Applies joint cross-catalog pruning, closure, and orphan removal.

    Returns `None` when no `"Surface"`-eligible root survives after pruning.
    """
    all_keys: list[_NodeKey] = []
    decl_index: dict[_NodeKey, int] = {}
    keys_by_name: dict[str, list[_NodeKey]] = {}
    scores: dict[_NodeKey, float] = {}
    specs: dict[_NodeKey, ComponentNodeSpec | None] = {}

    for cid_idx, catalog in enumerate(catalogs):
        for comp_name, comp_obj in catalog.components.items():
            key: _NodeKey = (cid_idx, comp_name)
            decl_index[key] = len(all_keys)
            all_keys.append(key)
            keys_by_name.setdefault(comp_name, []).append(key)
            scores[key] = answers[f"prune:{cid_idx}:{comp_name}"].yes
            spec = graph.get_component_by_key((catalog.catalog_id, comp_name))
            raw_schema = getattr(comp_obj, "schema", None)
            if spec is not None and _has_explicit_empty_hint(
                raw_schema, "allowedParents"
            ):
                spec = replace(spec, allowed_parents=(_NO_PARENT_SENTINEL,))
            if spec is not None and _has_explicit_empty_hint(
                raw_schema, "allowedChildren"
            ):
                spec = replace(spec, allowed_children=(_NO_PARENT_SENTINEL,))
            specs[key] = spec

    kept: set[_NodeKey] = {
        key for key in all_keys if scores[key] >= config.prune_threshold
    }
    if config.layout_floor is None:
        kept.update(_derive_structural_floor(all_keys, specs, scores, decl_index))
    else:
        floor_names = set(config.layout_floor)
        kept.update(key for key in all_keys if key[1] in floor_names)

    dist_to_surface = _compute_surface_distances(all_keys, specs, keys_by_name)
    for _ in range(len(all_keys) + 1):
        changed_up = _close_upward(
            kept, all_keys, keys_by_name, specs, scores, decl_index, dist_to_surface
        )
        changed_down = _close_downward(
            kept, all_keys, keys_by_name, specs, scores, decl_index
        )
        if not changed_up and not changed_down:
            break

    kept &= _kept_reaching_surface(kept, specs)
    if not any(_is_surface_eligible(specs.get(key)) for key in kept):
        return None

    pruned_catalogs: list[CatalogApi] = []
    for cid_idx, catalog in enumerate(catalogs):
        ordered_kept = [name for name in catalog.components if (cid_idx, name) in kept]
        if not ordered_kept and not catalog.functions:
            continue
        pruned_catalogs.append(
            ComponentPruningTransformer(ordered_kept).transform(catalog)
        )
    return tuple(pruned_catalogs)


@experimental
class DecisionCascadeRouter(Generic[TemplateT]):
    """Single-batch cascade router gating UI rendering, tier selection, and pruning."""

    @overload
    def __init__(
        self: DecisionCascadeRouter[SurfaceTemplateSpec],
        decision_model: DecisionModel,
        *,
        config: CascadeConfig | None = None,
    ) -> None:
        ...

    @overload
    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        templates: Sequence[TemplateT],
        config: CascadeConfig | None = None,
    ) -> None:
        ...

    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        templates: Sequence[TemplateT] = (),
        config: CascadeConfig | None = None,
    ) -> None:
        """Initializes the cascade router.

        Args:
            decision_model: Async callable answering the routing batch.
            templates: Registered surface templates implementing
                `SurfaceTemplateSpec`.
            config: Threshold and pruning configuration. Defaults to
                `CascadeConfig()`.

        Raises:
            TypeError: If `decision_model` is not callable.
            ValueError: If `templates` contains duplicate template IDs or the
                reserved `'none'` ID.
        """
        if not callable(decision_model):
            raise TypeError("DecisionCascadeRouter requires a callable DecisionModel.")
        seen_ids: set[str] = set()
        template_tuple = tuple(templates)
        for tmpl in template_tuple:
            if tmpl.id == "none":
                raise ValueError(
                    "Template id 'none' is reserved for no-template selection."
                )
            if tmpl.id in seen_ids:
                raise ValueError(f"Duplicate template id {tmpl.id!r}.")
            seen_ids.add(tmpl.id)
        self._decision_model = decision_model
        self._templates = template_tuple
        self._templates_by_id: dict[str, TemplateT] = {
            tmpl.id: tmpl for tmpl in template_tuple
        }
        self._config = config if config is not None else CascadeConfig()
        self._graph_cache: OrderedDict[tuple[int, ...], CatalogDecisionGraph] = (
            OrderedDict()
        )

    def _get_or_build_graph(
        self, catalogs: Sequence[CatalogApi]
    ) -> CatalogDecisionGraph:
        """Returns a cached `CatalogDecisionGraph` for `catalogs` without warning."""
        cache_key = tuple(id(cat) for cat in catalogs)
        cached = self._graph_cache.get(cache_key)
        if cached is not None:
            self._graph_cache.move_to_end(cache_key)
            return cached
        graph = _build_catalog_decision_graph(catalogs)
        self._graph_cache[cache_key] = graph
        if len(self._graph_cache) > _MAX_GRAPH_CACHE_ENTRIES:
            self._graph_cache.popitem(last=False)
        return graph

    def _select_template(
        self,
        active_templates: Sequence[TemplateT],
        answer: DecisionAnswer,
    ) -> tuple[TemplateT | None, float]:
        """Selects the winning registered template or returns `(None, none_prob)`."""
        candidates = tuple(t.id for t in active_templates) + ("none",)
        ranked = _rank_candidates(candidates, answer.distribution.probabilities)
        winner_id, winner_prob = ranked[0]
        if winner_id == "none" or not math.isfinite(winner_prob) or winner_prob <= 0.0:
            return None, winner_prob if math.isfinite(winner_prob) else 0.0
        return self._templates_by_id[winner_id], winner_prob

    def _resolve_tight_budget(
        self,
        catalogs: Sequence[CatalogApi],
        active_templates: Sequence[TemplateT],
        answer_map: Mapping[str, DecisionAnswer],
        needs_ui_prob: float,
        answers: tuple[DecisionAnswer, ...],
    ) -> RouteDecision[TemplateT]:
        """Restricts tight-budget routing to `TEMPLATE` (>= threshold) or `TEXT_ONLY`."""
        if not active_templates:
            return RouteDecision(
                tier=CascadeTier.TEXT_ONLY,
                catalogs=(),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=1.0,
                reason="tight_budget_no_templates",
                answers=answers,
            )
        tmpl, tmpl_prob = self._select_template(
            active_templates, answer_map["route:template"]
        )
        if tmpl is not None and tmpl_prob >= self._config.template_min_confidence:
            return RouteDecision(
                tier=CascadeTier.TEMPLATE,
                catalogs=tuple(catalogs),
                template_id=tmpl.id,
                template=tmpl,
                needs_ui_probability=needs_ui_prob,
                tier_confidence=tmpl_prob,
                template_confidence=tmpl_prob,
                reason="tight_budget_template",
                answers=answers,
            )
        return RouteDecision(
            tier=CascadeTier.TEXT_ONLY,
            catalogs=(),
            needs_ui_probability=needs_ui_prob,
            tier_confidence=1.0 - (tmpl_prob if tmpl is not None else 0.0),
            reason="tight_budget_below_template_threshold",
            answers=answers,
        )

    def _resolve_pruned_tier(
        self,
        catalogs: Sequence[CatalogApi],
        graph: CatalogDecisionGraph | None,
        answer_map: Mapping[str, DecisionAnswer],
        needs_ui_prob: float,
        tier_prob: float,
        answers: tuple[DecisionAnswer, ...],
        *,
        exceeds_max_components: bool,
        exceeds_max_questions: bool,
    ) -> RouteDecision[TemplateT]:
        """Executes `PRUNED_CATALOG` or falls back to `FULL_CATALOG` above caps."""
        if exceeds_max_components:
            return RouteDecision(
                tier=CascadeTier.FULL_CATALOG,
                catalogs=tuple(catalogs),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=tier_prob,
                reason="catalog_exceeds_max_components",
                answers=answers,
            )
        if exceeds_max_questions or graph is None:
            return RouteDecision(
                tier=CascadeTier.FULL_CATALOG,
                catalogs=tuple(catalogs),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=tier_prob,
                reason="batch_exceeds_max_questions",
                answers=answers,
            )
        pruned_catalogs = _prune_catalogs(catalogs, graph, answer_map, self._config)
        if pruned_catalogs is None or not any(
            cat.components for cat in pruned_catalogs
        ):
            return RouteDecision(
                tier=CascadeTier.FULL_CATALOG,
                catalogs=tuple(catalogs),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=tier_prob,
                reason="pruned_catalog_empty",
                answers=answers,
            )
        return RouteDecision(
            tier=CascadeTier.PRUNED_CATALOG,
            catalogs=pruned_catalogs,
            needs_ui_probability=needs_ui_prob,
            tier_confidence=tier_prob,
            reason="selected_pruned_catalog",
            answers=answers,
        )

    def _resolve_normal_budget(
        self,
        catalogs: Sequence[CatalogApi],
        graph: CatalogDecisionGraph | None,
        active_templates: Sequence[TemplateT],
        batch: DecisionBatch,
        answer_map: Mapping[str, DecisionAnswer],
        needs_ui_prob: float,
        answers: tuple[DecisionAnswer, ...],
        *,
        exceeds_max_components: bool,
        exceeds_max_questions: bool,
    ) -> RouteDecision[TemplateT]:
        """Selects the winning normal-budget tier and applies pruning if chosen."""
        tier_question = next(q for q in batch.questions if q.id == "route:tier")
        ranked_tiers = _rank_candidates(
            tier_question.options, answer_map["route:tier"].distribution.probabilities
        )
        chosen_tier, tier_prob = ranked_tiers[0]
        if not math.isfinite(tier_prob) or tier_prob <= 0.0:
            return RouteDecision(
                tier=CascadeTier.FULL_CATALOG,
                catalogs=tuple(catalogs),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=0.0,
                reason="tier_distribution_empty",
                answers=answers,
            )

        if chosen_tier == CascadeTier.TEMPLATE.value:
            tmpl, tmpl_prob = self._select_template(
                active_templates, answer_map["route:template"]
            )
            if tmpl is not None and tmpl_prob >= self._config.template_min_confidence:
                return RouteDecision(
                    tier=CascadeTier.TEMPLATE,
                    catalogs=tuple(catalogs),
                    template_id=tmpl.id,
                    template=tmpl,
                    needs_ui_probability=needs_ui_prob,
                    tier_confidence=tier_prob,
                    template_confidence=tmpl_prob,
                    reason="selected_template",
                    answers=answers,
                )
            chosen_tier, tier_prob = next(
                (t, p) for t, p in ranked_tiers if t != CascadeTier.TEMPLATE.value
            )
            if not math.isfinite(tier_prob) or tier_prob <= 0.0:
                return RouteDecision(
                    tier=CascadeTier.FULL_CATALOG,
                    catalogs=tuple(catalogs),
                    needs_ui_probability=needs_ui_prob,
                    tier_confidence=0.0,
                    reason="tier_distribution_empty",
                    answers=answers,
                )

        if chosen_tier == CascadeTier.PRUNED_CATALOG.value:
            return self._resolve_pruned_tier(
                catalogs,
                graph,
                answer_map,
                needs_ui_prob,
                tier_prob,
                answers,
                exceeds_max_components=exceeds_max_components,
                exceeds_max_questions=exceeds_max_questions,
            )
        if chosen_tier == CascadeTier.SANDBOX_APP.value:
            return RouteDecision(
                tier=CascadeTier.SANDBOX_APP,
                catalogs=tuple(catalogs),
                needs_ui_probability=needs_ui_prob,
                tier_confidence=tier_prob,
                reason="selected_sandbox_app",
                answers=answers,
            )
        return RouteDecision(
            tier=CascadeTier.FULL_CATALOG,
            catalogs=tuple(catalogs),
            needs_ui_probability=needs_ui_prob,
            tier_confidence=tier_prob,
            reason="selected_full_catalog",
            answers=answers,
        )

    async def route(
        self,
        prompt: str,
        catalogs: Sequence[CatalogApi],
        *,
        latency_budget_ms: float | None = None,
        allow_sandbox_app: bool = False,
        context: Mapping[str, Any] | None = None,
        conversation: Sequence[ConversationTurn] = (),
        input_parts: Sequence[InputPart] = (),
        timeout_seconds: float | None = None,
    ) -> RouteDecision[TemplateT]:
        """Evaluates UI gating, tier routing, and component pruning in one batch.

        Args:
            prompt: User prompt or turn intent text.
            catalogs: Validated catalogs available for the turn.
            latency_budget_ms: Optional turn-level latency budget in
                milliseconds. Restricts tight budgets (`< tight_budget_ms`) to
                `TEMPLATE` or `TEXT_ONLY` without shortening `timeout_seconds`.
            allow_sandbox_app: Whether `CascadeTier.SANDBOX_APP` may be selected.
            context: Optional structured context dictionary forwarded to
                `DecisionBatch.shared_context` (for example active surface or
                domain metadata).
            conversation: Optional multi-turn conversation history forwarded to
                `DecisionBatch.conversation`.
            input_parts: Optional multimodal input parts forwarded to
                `DecisionBatch.input_parts`.
            timeout_seconds: Optional explicit timeout in seconds enforced by
                `invoke_decision_model`. Defaults to `None` (no extra timeout).

        Returns:
            A `RouteDecision` describing the selected tier, catalogs, and
            optional template.

        Raises:
            ValueError: If `catalogs` is empty, `latency_budget_ms` is
                non-positive, or `timeout_seconds` is non-positive.
            A2uiCatalogError: If `catalogs` contains duplicate catalog IDs,
                unsupported v0.8 catalogs, mixed protocol versions, or
                multiple pre-v1.0 catalogs.
            DecisionModelError: If the decision model fails or omits answers.
        """
        if not catalogs:
            raise ValueError(
                "DecisionCascadeRouter.route requires at least one catalog."
            )
        if latency_budget_ms is not None:
            if not math.isfinite(latency_budget_ms) or latency_budget_ms <= 0.0:
                raise ValueError(
                    f"latency_budget_ms must be positive, got {latency_budget_ms}."
                )
        if timeout_seconds is not None:
            if not math.isfinite(timeout_seconds) or timeout_seconds <= 0.0:
                raise ValueError(
                    f"timeout_seconds must be positive, got {timeout_seconds}."
                )

        _validate_route_catalogs(catalogs)

        active_catalog_ids = {cat.catalog_id for cat in catalogs}
        active_templates = tuple(
            tmpl
            for tmpl in self._templates
            if tmpl.catalog_id is None or tmpl.catalog_id in active_catalog_ids
        )

        tight_budget = (
            latency_budget_ms is not None
            and latency_budget_ms < self._config.tight_budget_ms
        )
        include_tier = not tight_budget
        base_question_count = (
            1 + (1 if include_tier else 0) + (1 if active_templates else 0)
        )
        total_components = sum(len(cat.components) for cat in catalogs)
        exceeds_max_components = total_components > self._config.max_components
        exceeds_max_questions = (
            self._config.max_questions is not None
            and (base_question_count + total_components) > self._config.max_questions
        )
        include_prune = (
            not tight_budget
            and not exceeds_max_components
            and not exceeds_max_questions
        )

        graph: CatalogDecisionGraph | None = None
        if include_prune:
            graph = self._get_or_build_graph(catalogs)

        formatter = self._config.batch_formatter or _build_cascade_batch
        batch = formatter(
            prompt=prompt,
            catalogs=catalogs,
            graph=graph,
            templates=active_templates,
            config=self._config,
            latency_budget_ms=latency_budget_ms,
            allow_sandbox_app=allow_sandbox_app,
            include_tier=include_tier,
            include_prune=include_prune,
            context=context,
            conversation=conversation,
            input_parts=input_parts,
        )
        if not isinstance(batch, DecisionBatch):
            raise ValueError(
                "batch_formatter must return a DecisionBatch, got"
                f" {type(batch).__name__}."
            )
        expected_kinds: dict[str, QuestionKind] = {
            "gate:needs_ui": QuestionKind.BOOLEAN
        }
        if include_tier:
            expected_kinds["route:tier"] = QuestionKind.CHOICE
        if active_templates:
            expected_kinds["route:template"] = QuestionKind.CHOICE
        if include_prune:
            for cid_idx, catalog in enumerate(catalogs):
                for comp_name in catalog.components:
                    expected_kinds[f"prune:{cid_idx}:{comp_name}"] = (
                        QuestionKind.BOOLEAN
                    )
        by_id = {q.id: q for q in batch.questions}
        missing_qids = [qid for qid in expected_kinds if qid not in by_id]
        if missing_qids:
            raise ValueError(
                "batch_formatter returned a DecisionBatch missing required"
                f" question IDs: {missing_qids}."
            )
        for qid, expected_kind in expected_kinds.items():
            actual_kind = by_id[qid].kind
            if actual_kind is not expected_kind:
                raise ValueError(
                    f"batch_formatter question {qid!r} must have kind"
                    f" {expected_kind.value!r}, got {actual_kind.value!r}."
                )
        if include_tier:
            allowed_tiers = {
                CascadeTier.PRUNED_CATALOG.value,
                CascadeTier.FULL_CATALOG.value,
            }
            if active_templates:
                allowed_tiers.add(CascadeTier.TEMPLATE.value)
            if allow_sandbox_app:
                allowed_tiers.add(CascadeTier.SANDBOX_APP.value)
            tier_opts = set(by_id["route:tier"].options)
            invalid_opts = sorted(tier_opts - allowed_tiers)
            if invalid_opts:
                raise ValueError(
                    "batch_formatter question 'route:tier' contains disallowed"
                    f" tier options: {invalid_opts}."
                )
            if not (tier_opts - {CascadeTier.TEMPLATE.value}):
                raise ValueError(
                    "batch_formatter question 'route:tier' must include at least"
                    " one non-'template' fallback tier option."
                )
        answers = await _invoke_decision_model(
            self._decision_model, batch, timeout_seconds=timeout_seconds
        )
        answer_map = _index_answers(answers, [q.id for q in batch.questions])

        needs_ui_prob = answer_map["gate:needs_ui"].yes
        if (
            not math.isfinite(needs_ui_prob)
            or needs_ui_prob < self._config.needs_ui_threshold
        ):
            safe_prob = needs_ui_prob if math.isfinite(needs_ui_prob) else 0.0
            return RouteDecision(
                tier=CascadeTier.TEXT_ONLY,
                catalogs=(),
                needs_ui_probability=safe_prob,
                tier_confidence=1.0 - safe_prob,
                reason="needs_ui_below_threshold",
                answers=answers,
            )

        if tight_budget:
            return self._resolve_tight_budget(
                catalogs, active_templates, answer_map, needs_ui_prob, answers
            )

        return self._resolve_normal_budget(
            catalogs,
            graph,
            active_templates,
            batch,
            answer_map,
            needs_ui_prob,
            answers,
            exceeds_max_components=exceeds_max_components,
            exceeds_max_questions=exceeds_max_questions,
        )


@experimental
def build_cascade_batch(
    *,
    prompt: str,
    catalogs: Sequence[CatalogApi],
    graph: CatalogDecisionGraph | None,
    templates: Sequence[SurfaceTemplateSpec],
    config: CascadeConfig,
    latency_budget_ms: float | None,
    allow_sandbox_app: bool,
    include_tier: bool,
    include_prune: bool,
    context: Mapping[str, Any] | None,
    conversation: Sequence[ConversationTurn],
    input_parts: Sequence[InputPart],
) -> DecisionBatch:
    """Builds the default `DecisionCascadeRouter` routing `DecisionBatch`.

    Custom `CascadeBatchFormatter` implementations can wrap this helper to
    append extra questions while preserving every required cascade question.
    """
    return _build_cascade_batch(
        prompt=prompt,
        catalogs=catalogs,
        graph=graph,
        templates=templates,
        config=config,
        latency_budget_ms=latency_budget_ms,
        allow_sandbox_app=allow_sandbox_app,
        include_tier=include_tier,
        include_prune=include_prune,
        context=context,
        conversation=conversation,
        input_parts=input_parts,
    )


def _prune_catalogs_from_answers(
    catalogs: Sequence[CatalogApi],
    answers: Sequence[DecisionAnswer],
    config: CascadeConfig | None = None,
) -> tuple[CatalogApi, ...] | None:
    """Internal undecorated helper for `prune_catalogs_from_answers`."""
    if not catalogs:
        return None
    _validate_route_catalogs(catalogs)
    answer_map = {ans.question_id: ans for ans in answers}
    for cid_idx, catalog in enumerate(catalogs):
        for comp_name in catalog.components:
            if f"prune:{cid_idx}:{comp_name}" not in answer_map:
                return None
    cfg = config if config is not None else CascadeConfig()
    graph = _build_catalog_decision_graph(catalogs)
    return _prune_catalogs(catalogs, graph, answer_map, cfg)


@experimental
def prune_catalogs_from_answers(
    catalogs: Sequence[CatalogApi],
    answers: Sequence[DecisionAnswer],
    config: CascadeConfig | None = None,
) -> tuple[CatalogApi, ...] | None:
    """Prunes `catalogs` using `prune:<cid_idx>:<comp_name>` answers in `answers`.

    Returns `None` when `catalogs` is empty, any expected `prune:*` answer is
    absent, or pruning leaves no `"Surface"`-eligible root.
    """
    return _prune_catalogs_from_answers(catalogs, answers, config)
