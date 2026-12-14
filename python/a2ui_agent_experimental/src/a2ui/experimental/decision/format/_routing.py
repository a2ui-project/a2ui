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

"""Call-1 routing, sufficiency/capability gating, and sentinel resolution."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
import math
from types import MappingProxyType
from typing import Any, Literal

from a2ui.core import CatalogApi

from .. import (
    CatalogDecisionGraph,
    ComponentKey,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionQuestion,
    InputPart,
    QuestionKind,
)
from ..cascade import (
    CascadeBatchFormatter,
    CascadeConfig,
    CascadeTier,
    RouteDecision,
    SurfaceTemplateSpec,
)
from ..cascade.router import _build_cascade_batch
from ..gated import GatedTemplateSpec
from .block import ComponentSlotHints, DecisionBlock

_DIRECT_SENTINEL_PREFIX = "__direct__:"
_SUFFICIENCY_QID = "fit:preset_sufficient"
_NEED_QID_PREFIX = "need:"


@dataclass(frozen=True)
class ActivePreset:
    """A `CatalogPreset` filtered down to what the active catalog supports."""

    catalog_id: str
    macros: tuple[Callable[..., Any], ...]
    macro_names: frozenset[str]
    templates: tuple[GatedTemplateSpec, ...]
    required_primitives: Mapping[str, frozenset[str]] = field(
        default_factory=lambda: MappingProxyType({})
    )
    slot_hints: Mapping[str, ComponentSlotHints] = field(
        default_factory=lambda: MappingProxyType({})
    )


@dataclass(frozen=True)
class Call1Resolution:
    """Interpreted Call-1 routing outcome after sufficiency and capability gates."""

    action: Literal["template", "direct", "fallback", "escalate"]
    template: GatedTemplateSpec | None = None
    direct_target_key: str | None = None
    missing_keys: tuple[ComponentKey, ...] = ()
    sufficiency_probability: float | None = None


def route_prompt(block: DecisionBlock) -> str:
    """Returns the Call-1 routing prompt: the intent plus optional title."""
    return f"{block.intent} ({block.title})" if block.title else block.intent


def finite_yes(answer: DecisionAnswer | None) -> float:
    """Returns `answer.yes` when finite, else `0.0`."""
    if answer is None:
        return 0.0
    val = answer.yes
    return val if math.isfinite(val) else 0.0


def template_component_types(
    template: GatedTemplateSpec, default_catalog_id: str
) -> list[ComponentKey]:
    """Returns `(catalog_id, component_type)` for every template component."""
    pairs: list[ComponentKey] = []
    for comp in template.components:
        comp_type = comp.get("component")
        if not isinstance(comp_type, str):
            continue
        comp_cid = comp.get("@catalogId") or comp.get("catalogId")
        pairs.append((
            comp_cid if isinstance(comp_cid, str) and comp_cid else default_catalog_id,
            comp_type,
        ))
    return pairs


def compute_template_supported(
    template: GatedTemplateSpec,
    presets: Mapping[str, ActivePreset],
    default_catalog_id: str,
) -> frozenset[ComponentKey] | None:
    """Returns `(catalog_id, component_name)` pairs supported by `template`, or None when unknown."""
    target_cid = template.catalog_id or default_catalog_id
    preset = presets.get(target_cid)
    req_map = preset.required_primitives if preset is not None else {}
    supported: set[ComponentKey] = {
        (target_cid, prim) for prim in req_map.get(template.id, frozenset())
    }
    for cid, comp_type in template_component_types(template, target_cid):
        comp_preset = presets.get(cid)
        if comp_preset is not None and comp_type in comp_preset.macro_names:
            if comp_type not in comp_preset.required_primitives:
                return None
            supported.update(
                (cid, prim) for prim in comp_preset.required_primitives[comp_type]
            )
        else:
            supported.add((cid, comp_type))
    return frozenset(supported)


def compute_uncovered_capabilities(
    catalogs: Sequence[CatalogApi],
    templates: Sequence[GatedTemplateSpec],
    template_supported: Mapping[str, frozenset[ComponentKey] | None],
    default_catalog_id: str,
    max_questions: int,
) -> tuple[tuple[int, str, str], ...]:
    """Returns `(cid_idx, cid, comp_name)` for uncovered preset-catalog components."""
    if max_questions <= 0:
        return ()
    covered_by_cid: dict[str, set[str]] = {}
    unknown_cids: set[str] = set()
    for tmpl in templates:
        cid = tmpl.catalog_id or default_catalog_id
        supported = template_supported.get(tmpl.id)
        if supported is None:
            unknown_cids.add(cid)
            continue
        covered_by_cid.setdefault(cid, set())
        for supported_cid, comp_name in supported:
            covered_by_cid.setdefault(supported_cid, set()).add(comp_name)
    uncovered: list[tuple[int, str, str]] = []
    for cid_idx, catalog in enumerate(catalogs):
        if catalog.catalog_id in unknown_cids:
            continue
        covered = covered_by_cid.get(catalog.catalog_id)
        if covered is None:
            continue
        for comp_name in sorted(catalog.components):
            if comp_name not in covered:
                uncovered.append((cid_idx, catalog.catalog_id, comp_name))
                if len(uncovered) >= max_questions:
                    return tuple(uncovered)
    return tuple(uncovered)


def _component_description(
    schemas: Mapping[ComponentKey, Any], cid: str, comp_name: str
) -> str:
    raw_schema = schemas.get((cid, comp_name))
    raw_desc = (
        raw_schema.get("description") if isinstance(raw_schema, Mapping) else None
    )
    return (
        str(raw_desc).strip() if isinstance(raw_desc, str) and raw_desc.strip() else ""
    )


def build_direct_route_sentinels(
    target_keys: Sequence[str],
    schemas: Mapping[ComponentKey, Any],
) -> tuple[GatedTemplateSpec, ...]:
    """Builds Call-1 routing sentinels matching `ToolPointerBinder.target_keys()`."""
    sentinels: list[GatedTemplateSpec] = []
    for target_key in target_keys:
        cid, sep, comp_name = target_key.rpartition(":")
        if not sep or not cid or not comp_name or cid == "template":
            continue
        desc = _component_description(schemas, cid, comp_name) or (
            f"Render using custom component {comp_name} from {cid}."
        )
        sentinels.append(
            GatedTemplateSpec(
                id=f"{_DIRECT_SENTINEL_PREFIX}{cid}:{comp_name}",
                description=f"{comp_name}: {desc}",
                catalog_id=cid,
                components=(),
            )
        )
    return tuple(sentinels)


def build_sufficiency_questions(
    templates: Sequence[SurfaceTemplateSpec],
    uncovered: Sequence[tuple[int, str, str]],
    schemas: Mapping[ComponentKey, Any],
    *,
    include_prune: bool,
) -> list[DecisionQuestion]:
    """Builds `fit:preset_sufficient` and optional Option A `need:*` questions."""
    preset_templates = [
        t for t in templates if not t.id.startswith(_DIRECT_SENTINEL_PREFIX)
    ]
    if not preset_templates:
        return []
    summary = ", ".join(t.id for t in preset_templates)
    questions: list[DecisionQuestion] = [
        DecisionQuestion(
            id=_SUFFICIENCY_QID,
            kind=QuestionKind.BOOLEAN,
            prompt=(
                f"Can one of the registered layout presets ({summary}) satisfy"
                " all UI elements this request needs without custom layout or"
                " specialized widgets?"
            ),
        )
    ]
    if not include_prune:
        for cid_idx, cid, comp_name in uncovered:
            desc = _component_description(schemas, cid, comp_name)
            prompt = (
                f"Does this request specifically require '{comp_name}' ({desc})?"
                if desc
                else f"Does this request specifically require '{comp_name}'?"
            )
            questions.append(
                DecisionQuestion(
                    id=f"{_NEED_QID_PREFIX}{cid_idx}:{comp_name}",
                    kind=QuestionKind.BOOLEAN,
                    prompt=prompt,
                )
            )
    return questions


def wrap_batch_formatter(
    base_formatter: CascadeBatchFormatter | None,
    uncovered: Sequence[tuple[int, str, str]],
    schemas: Mapping[ComponentKey, Any],
) -> CascadeBatchFormatter:
    """Wraps a `CascadeBatchFormatter` to append sufficiency and capability gates."""
    inner = base_formatter or _build_cascade_batch

    def _formatter(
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
        batch = inner(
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
        extra = build_sufficiency_questions(
            templates, uncovered, schemas, include_prune=include_prune
        )
        if not extra:
            return batch
        existing_ids = {q.id for q in batch.questions}
        appended = tuple(q for q in extra if q.id not in existing_ids)
        return replace(batch, questions=(*batch.questions, *appended))

    return _formatter


def rank_route_template(
    answer: DecisionAnswer | None,
    option_ids: Sequence[str],
) -> tuple[str | None, float]:
    """Ranks `(*option_ids, 'none')` from `route:template`, returning `(winner, prob)`."""
    if answer is None:
        return None, 0.0
    probs = answer.distribution.probabilities
    candidates = (*option_ids, "none")
    best_id = max(
        candidates,
        key=lambda cid: (
            round(probs.get(cid, 0.0), 6)
            if math.isfinite(probs.get(cid, 0.0))
            else -1.0,
            -candidates.index(cid),
        ),
    )
    raw = probs.get(best_id, 0.0)
    prob = raw if math.isfinite(raw) else 0.0
    if best_id == "none" or prob <= 0.0:
        return None, 0.0
    return best_id, prob


def missing_capabilities(
    answer_map: Mapping[str, DecisionAnswer],
    best_template: GatedTemplateSpec | None,
    *,
    catalogs: Sequence[CatalogApi],
    template_supported: Mapping[str, frozenset[ComponentKey] | None],
    uncovered_capabilities: Sequence[tuple[int, str, str]],
    threshold: float,
) -> tuple[ComponentKey, ...]:
    """Computes `(catalog_id, comp_name)` pairs needed but missing from Tier 1."""
    if best_template is not None and template_supported.get(best_template.id) is None:
        return ()
    has_prune = any(qid.startswith("prune:") for qid in answer_map)
    if has_prune:
        supported = (
            template_supported.get(best_template.id) or frozenset()
            if best_template is not None
            else frozenset()
        )
        missing: list[ComponentKey] = []
        for cid_idx, catalog in enumerate(catalogs):
            for comp_name in sorted(catalog.components):
                score = finite_yes(answer_map.get(f"prune:{cid_idx}:{comp_name}"))
                if (
                    score >= threshold
                    and (catalog.catalog_id, comp_name) not in supported
                ):
                    missing.append((catalog.catalog_id, comp_name))
        return tuple(missing)
    return tuple(
        (cid, comp_name)
        for cid_idx, cid, comp_name in uncovered_capabilities
        if finite_yes(answer_map.get(f"{_NEED_QID_PREFIX}{cid_idx}:{comp_name}"))
        >= threshold
    )


def resolve_call1_outcome(
    route: RouteDecision[GatedTemplateSpec],
    *,
    route_template_ids: Sequence[str],
    direct_sentinel_ids: frozenset[str],
    templates_by_id: Mapping[str, GatedTemplateSpec],
    catalogs: Sequence[CatalogApi],
    template_supported: Mapping[str, frozenset[ComponentKey] | None],
    uncovered_capabilities: Sequence[tuple[int, str, str]],
    sufficiency_threshold: float,
    sufficient_template_floor: float,
    uncovered_capability_threshold: float,
    template_min_confidence: float,
) -> Call1Resolution:
    """Resolves Call-1 answers into template, direct, fallback, or escalate."""
    if route.tier is CascadeTier.TEXT_ONLY:
        return Call1Resolution(action="escalate")
    answer_map = {ans.question_id: ans for ans in route.answers}
    winner_id, winner_prob = rank_route_template(
        answer_map.get("route:template"), route_template_ids
    )
    if winner_id is not None and winner_id in direct_sentinel_ids:
        target_key = winner_id[len(_DIRECT_SENTINEL_PREFIX) :]
        return Call1Resolution(action="direct", direct_target_key=target_key)
    best_template = templates_by_id.get(winner_id) if winner_id is not None else None
    suff_ans = answer_map.get(_SUFFICIENCY_QID)
    suff_prob = finite_yes(suff_ans) if suff_ans is not None else None
    missing_keys = missing_capabilities(
        answer_map,
        best_template,
        catalogs=catalogs,
        template_supported=template_supported,
        uncovered_capabilities=uncovered_capabilities,
        threshold=uncovered_capability_threshold,
    )
    tier_ans = answer_map.get("route:tier")
    if tier_ans is not None:
        top_tier, top_tier_prob = tier_ans.top()
        if (
            math.isfinite(top_tier_prob)
            and top_tier_prob > 0.0
            and top_tier != CascadeTier.TEMPLATE.value
        ):
            return Call1Resolution(
                action="fallback",
                template=best_template,
                missing_keys=missing_keys,
                sufficiency_probability=suff_prob,
            )
    if missing_keys:
        return Call1Resolution(
            action="fallback",
            template=best_template,
            missing_keys=missing_keys,
            sufficiency_probability=suff_prob,
        )
    if best_template is not None:
        if (
            suff_prob is not None
            and suff_prob >= sufficiency_threshold
            and winner_prob >= sufficient_template_floor
        ):
            return Call1Resolution(
                action="template",
                template=best_template,
                sufficiency_probability=suff_prob,
            )
        if suff_prob is None and winner_prob >= template_min_confidence:
            return Call1Resolution(action="template", template=best_template)
    return Call1Resolution(
        action="fallback",
        template=best_template,
        sufficiency_probability=suff_prob,
    )
