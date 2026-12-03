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

"""Catalog-agnostic three-tier synthesis pipeline for `DecisionBlock` turns.

The pipeline resolves each block in order:

1. `delete: true` emits `deleteSurface`.
2. A `PlanCache` hit with an unchanged payload shape emits a data-only
   `updateDataModel` without calling the decision model.
3. Tier 1 routes the turn with `DecisionCascadeRouter` (Call 1) and, when an
   optional preset or caller template wins, answers its gates, variants, and
   slot bindings in one combined `DecisionBatch` (Call 2).
4. Tier 2 binds the payload directly onto components of catalogs without a
   preset through `ToolPointerBinder`.
5. Tier 3 compiles the block's `fallback_dsl` with Express or calls the
   caller's fallback generator.

Nothing here names a catalog component: every layout comes from presets,
templates, or catalog schemas supplied by the caller.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
import json
import math
import time
from types import MappingProxyType
from typing import Any, TypeAlias

from a2ui.agent import (
    A2uiCompilationError,
    ExpressFormat,
    MacroExpander,
    RendererState,
    to_message_dicts,
    to_message_models,
    validate_payload,
)
from a2ui.core import CatalogApi, to_protocol_version
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion

from .. import (
    Calibration,
    CatalogDecisionGraph,
    ComponentKey,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionQuestion,
)
from .._internal import _compose_secret_filter, merge_over_defaults
from .._warnings import experimental
from ..binder import BinderConfig, ToolPointerBinder
from ..binder._slots import resolve_json_pointer
from ..cascade import (
    CascadeConfig,
    CascadeTier,
    DecisionCascadeRouter,
    RouteDecision,
)
from ..cascade.router import _prune_catalogs_from_answers
from ..gated import GatedTemplateSpec
from ..gated.pruner import _extract_gates_and_variants, _prune_components
from ..payload_inspector import _inspect_pointers, _redact_payload
from ..runtime import _answer_from_distribution, _invoke_decision_model
from ._routing import (
    ActivePreset,
    Call1Resolution,
    build_direct_route_sentinels,
    compute_template_supported,
    compute_uncovered_capabilities,
    resolve_call1_outcome,
    route_prompt,
    template_component_types,
    wrap_batch_formatter,
)
from ._slots import (
    TurnContext,
    decode_components,
    format_state,
    gate_pruned_ids,
    gate_questions,
    is_reactive_value,
    plan_template_slots,
    variant_pruned_ids,
)
from .block import CatalogPreset, ComponentSlotHints, DecisionBlock
from .plan_cache import CachedPlan, PlanCache, shape_signature

_WIRE_VERSION = "1.0"
_ROOT_PATH = "/"
_MAX_DECISION_CALLS = 2

TIER_DELETE = "delete"
TIER_CACHED = "cached"
TIER_TEMPLATE = "template"
TIER_DIRECT = "direct_binding"
TIER_FALLBACK_DSL = "fallback_dsl"
TIER_FALLBACK_FULL = "fallback_full_catalog"
TIER_FALLBACK_PRUNED = "fallback_pruned_catalog"

FallbackFn: TypeAlias = Callable[
    [DecisionBlock, Sequence[CatalogApi]],
    Awaitable[Sequence[AgentToRendererMessage | Mapping[str, Any]]],
]


def default_cascade_config() -> CascadeConfig:
    """Returns the Call-1 routing config: no UI gate, no per-component pruning.

    `needs_ui_threshold=0.0` keeps a `DecisionBlock` turn from routing to
    text only, and `max_questions=2` omits the `prune:*` questions, so a
    pruned-catalog route falls back to the full catalogs.
    """
    return CascadeConfig(needs_ui_threshold=0.0, max_questions=2)


def _validate_unit_float(name: str, value: float) -> None:
    if isinstance(value, bool) or not math.isfinite(value) or not 0.0 <= value <= 1.0:
        raise ValueError(f"{name} must be a finite float in [0.0, 1.0], got {value!r}.")


@dataclass(frozen=True)
class DecisionFormatConfig:
    """Tuning knobs for `ComposedDecisionSynthesizer`.

    Attributes:
        calibration: Optional temperature scaling applied to every answer
            distribution the decision model returns.
        cascade_config: Optional Call-1 routing config. Defaults to
            `default_cascade_config()`. Supply a config that allows
            per-component pruning to hand pruned catalogs to `fallback_fn`.
        binder_config: Optional `BinderConfig` for Tier 2 direct binding.
            Its `is_secret` predicate also filters Tier 1 pointers.
        enable_cache: Whether unchanged payload shapes reuse the last layout
            through a data-only `updateDataModel`.
        enable_direct_catalog_binding: Whether Tier 2 binds payloads directly
            onto components of catalogs without a preset.
        fallback_to_express: Whether a block's `fallback_dsl` is compiled
            with Express in Tier 3.
        timeout_seconds: Optional timeout for each decision model call.
        enable_sufficiency_gate: Whether Call 1 appends `fit:preset_sufficient`
            and uncovered-capability gates to distinguish split-mass preset
            ambiguity from missing catalog capabilities.
        sufficiency_threshold: Minimum `fit:preset_sufficient` probability to
            stay in Tier 1.
        sufficient_template_floor: Minimum `route:template` top-1 probability
            when `fit:preset_sufficient` passes.
        uncovered_capability_threshold: Minimum `need:*` or `prune:*`
            probability for an uncovered component to divert away from Tier 1.
        max_capability_questions: Maximum Option A `need:*` questions appended
            to Call 1 (`0` disables `need:*` while keeping `fit:preset_sufficient`).
    """

    calibration: Calibration | None = None
    cascade_config: CascadeConfig | None = None
    binder_config: BinderConfig | None = None
    enable_cache: bool = True
    enable_direct_catalog_binding: bool = True
    fallback_to_express: bool = True
    timeout_seconds: float | None = None
    enable_sufficiency_gate: bool = True
    sufficiency_threshold: float = 0.50
    sufficient_template_floor: float = 0.30
    uncovered_capability_threshold: float = 0.80
    max_capability_questions: int = 16

    def __post_init__(self) -> None:
        if self.timeout_seconds is not None and (
            isinstance(self.timeout_seconds, bool)
            or not math.isfinite(self.timeout_seconds)
            or self.timeout_seconds <= 0.0
        ):
            raise ValueError(
                f"timeout_seconds must be positive, got {self.timeout_seconds!r}."
            )
        _validate_unit_float("sufficiency_threshold", self.sufficiency_threshold)
        _validate_unit_float(
            "sufficient_template_floor", self.sufficient_template_floor
        )
        _validate_unit_float(
            "uncovered_capability_threshold", self.uncovered_capability_threshold
        )
        if (
            isinstance(self.max_capability_questions, bool)
            or not isinstance(self.max_capability_questions, int)
            or self.max_capability_questions < 0
        ):
            raise ValueError(
                "max_capability_questions must be a non-negative int, got"
                f" {self.max_capability_questions!r}."
            )


@dataclass(frozen=True)
class SynthesisResult:
    """Outcome of synthesizing one `DecisionBlock`.

    Attributes:
        messages: Validated A2UI v1.0 transport messages.
        tier: Resolution path: `"delete"`, `"cached"`, `"template"`,
            `"direct_binding"`, `"fallback_dsl"`, `"fallback_full_catalog"`,
            or `"fallback_pruned_catalog"`.
        template_id: Winning template or binder target ID, when any.
        cached: Whether the messages came from a `PlanCache` hit.
        decision_calls: Number of decision model calls made.
        decision_latency_ms: Wall time spent in decision model calls.
        degraded: Whether Tier 1 ran as a best-effort fallback because no
            Tier 3 handler was configured after Call 1 flagged missing
            capabilities or low sufficiency.
        uncovered_capabilities: Component names flagged as needed by Call 1
            but missing from the active preset or winning template.
        sufficiency_probability: Calibrated probability of
            `fit:preset_sufficient` when evaluated in Call 1.
    """

    messages: tuple[AgentToRendererMessage, ...]
    tier: str
    template_id: str | None = None
    cached: bool = False
    decision_calls: int = 0
    decision_latency_ms: float = 0.0
    degraded: bool = False
    uncovered_capabilities: tuple[str, ...] = ()
    sufficiency_probability: float | None = None


class _CalibratedModel:
    """Decision model wrapper applying `Calibration` to every distribution."""

    def __init__(self, model: DecisionModel, calibration: Calibration) -> None:
        self._model = model
        self._calibration = calibration

    async def __call__(self, batch: DecisionBatch) -> Sequence[DecisionAnswer]:
        answers = await self._model(batch)
        by_id = {q.id: q for q in batch.questions}
        calibrated: list[DecisionAnswer] = []
        for ans in answers:
            if not isinstance(ans, DecisionAnswer):
                calibrated.append(ans)
                continue
            question = by_id.get(ans.question_id)
            if question is None:
                calibrated.append(ans)
                continue
            dist = ans.distribution
            calibrated.append(
                _answer_from_distribution(
                    question,
                    DecisionDistribution(
                        probabilities=self._calibration.apply(dist.probabilities),
                        calibrated=True,
                        top_logit_margin=dist.top_logit_margin,
                    ),
                )
            )
        return tuple(calibrated)


@dataclass
class _RunStats:
    """Decision call count and latency accumulated over one synthesis."""

    calls: int = 0
    latency_ms: float = 0.0

    def record(self, started: float, calls: int = 1) -> None:
        self.calls += calls
        self.latency_ms += (time.perf_counter() - started) * 1000.0


@dataclass(frozen=True)
class _TemplateOutcome:
    """Surviving bound components of the winning template."""

    catalog_id: str
    components: list[dict[str, Any]]
    reactive: bool


def _require_v1_catalogs(catalogs: Sequence[CatalogApi]) -> tuple[CatalogApi, ...]:
    """Validates that `catalogs` is non-empty, unique, and targets A2UI v1.0."""
    if not catalogs:
        raise ValueError("ComposedDecisionSynthesizer requires at least one catalog.")
    seen: set[str] = set()
    for catalog in catalogs:
        version = to_protocol_version(catalog.protocol_version)
        if version is not ProtocolVersion.V1_0:
            raise ValueError(
                "DecisionFormat supports only A2UI v1.0 catalogs, but"
                f" {catalog.catalog_id!r} targets {catalog.protocol_version}."
            )
        if catalog.catalog_id in seen:
            raise ValueError(f"Duplicate catalog_id {catalog.catalog_id!r}.")
        seen.add(catalog.catalog_id)
    return tuple(catalogs)


def _macro_name(fn: Callable[..., Any]) -> str:
    """Returns the component name a `@macro` function registers."""
    try:
        names = list(
            MacroExpander([fn], protocol_version="1.0").to_catalog().components
        )
    except Exception as exc:
        raise ValueError(f"Preset macro {fn!r} is not a v1.0 @macro: {exc}") from exc
    if not names:
        raise ValueError(f"Preset macro {fn!r} is not decorated with @macro.")
    return names[0]


def _filter_preset(
    preset: CatalogPreset, base_names: Mapping[str, frozenset[str]]
) -> ActivePreset:
    """Drops preset macros and templates the active base catalog cannot render."""
    available = base_names[preset.catalog_id]
    required = preset.required_primitives
    macros: list[Callable[..., Any]] = []
    macro_names: set[str] = set()
    for fn in preset.macros:
        name = _macro_name(fn)
        if frozenset(required.get(name, frozenset())) <= available:
            macros.append(fn)
            macro_names.add(name)
    templates: list[GatedTemplateSpec] = []
    for template in preset.templates:
        bound = (
            template
            if template.catalog_id is not None
            else replace(template, catalog_id=preset.catalog_id)
        )
        if not frozenset(required.get(template.id, frozenset())) <= available:
            continue
        renderable = all(
            comp_type in base_names.get(cid, frozenset())
            or (cid == preset.catalog_id and comp_type in macro_names)
            for cid, comp_type in template_component_types(bound, preset.catalog_id)
        )
        if renderable:
            templates.append(bound)
    kept_keys = macro_names | {t.id for t in templates}
    filtered_primitives = MappingProxyType(
        {key: frozenset(prims) for key, prims in required.items() if key in kept_keys}
    )
    filtered_hints: Mapping[str, ComponentSlotHints] = MappingProxyType(
        dict(preset.slot_hints)
    )
    return ActivePreset(
        catalog_id=preset.catalog_id,
        macros=tuple(macros),
        macro_names=frozenset(macro_names),
        templates=tuple(templates),
        required_primitives=filtered_primitives,
        slot_hints=filtered_hints,
    )


def _message_keys(messages: Sequence[AgentToRendererMessage]) -> set[str]:
    return {
        key for msg in to_message_dicts(messages) for key in msg if key != "version"
    }


def _with_replacement_delete(
    messages: list[AgentToRendererMessage],
    surface_id: str,
    renderer_state: RendererState | None,
) -> list[AgentToRendererMessage]:
    """Prefixes `deleteSurface` when re-creating a surface the state holds."""
    if renderer_state is None or renderer_state.get_surface(surface_id) is None:
        return messages
    keys = _message_keys(messages)
    if "createSurface" not in keys or "deleteSurface" in keys:
        return messages
    delete = to_message_models(
        [{"version": _WIRE_VERSION, "deleteSurface": {"surfaceId": surface_id}}]
    )
    return [*delete, *messages]


@experimental
class ComposedDecisionSynthesizer:
    """Synthesizes A2UI v1.0 surfaces from `DecisionBlock`s for any catalog.

    Composes `DecisionCascadeRouter`, gated templates, `@macro` expansion, and
    `ToolPointerBinder`. Catalog-specific layouts come only from optional
    `CatalogPreset`s, caller templates, and macros. One instance owns its
    `PlanCache` and macro surface tracking, so use one per session.
    """

    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        catalogs: Sequence[CatalogApi],
        presets: Sequence[CatalogPreset] = (),
        templates: Sequence[GatedTemplateSpec] = (),
        macros: Sequence[Callable[..., Any]] = (),
        config: DecisionFormatConfig | None = None,
        fallback_fn: FallbackFn | None = None,
        component_targets: Sequence[ComponentKey | str] | None = None,
        plan_cache: PlanCache | None = None,
    ) -> None:
        """Initializes the synthesizer and prepares presets for the catalogs.

        Args:
            decision_model: Async decision model answering routing and binding
                batches.
            catalogs: A2UI v1.0 transport catalogs the renderer accepts.
            presets: Optional catalog presets. A preset whose catalog is not
                active is ignored; its macros and templates whose
                `required_primitives` the active catalog lacks are dropped.
            templates: Optional caller templates. A template without a
                `catalog_id` targets the first catalog.
            macros: Optional caller `@macro`s added to the first catalog.
            config: Optional `DecisionFormatConfig`.
            fallback_fn: Optional async generator used in Tier 3 when the
                block has no `fallback_dsl`.
            component_targets: Optional explicit Tier 2 component targets,
                replacing the default of every bindable component in catalogs
                without a preset.
            plan_cache: Optional `PlanCache` to share; a new one by default.

        Raises:
            TypeError: If `decision_model` is not callable.
            ValueError: If `catalogs` is empty, has duplicate IDs, or contains
                a pre-1.0 catalog, if two presets target one catalog, or if a
                preset macro is not a v1.0 `@macro`.
        """
        if not callable(decision_model):
            raise TypeError("ComposedDecisionSynthesizer requires a callable model.")
        self._catalogs = _require_v1_catalogs(catalogs)
        self._config = config if config is not None else DecisionFormatConfig()
        self._model: DecisionModel = (
            _CalibratedModel(decision_model, self._config.calibration)
            if self._config.calibration is not None
            else decision_model
        )
        self._fallback_fn = fallback_fn
        self._component_targets = (
            tuple(component_targets) if component_targets is not None else None
        )
        self._plan_cache = plan_cache if plan_cache is not None else PlanCache()
        self._is_secret = _compose_secret_filter(
            self._config.binder_config.is_secret
            if self._config.binder_config is not None
            else None
        )
        self._default_catalog_id = self._catalogs[0].catalog_id
        self._presets, self._preset_catalog_ids = self._activate_presets(
            presets, macros
        )
        self._macro_names_by_cid: Mapping[str, frozenset[str]] = {
            cid: p.macro_names for cid, p in self._presets.items()
        }
        self._slot_hints_by_cid: Mapping[str, Mapping[str, ComponentSlotHints]] = {
            cid: p.slot_hints for cid, p in self._presets.items()
        }
        self._templates = self._collect_templates(templates)
        self._templates_by_id = {t.id: t for t in self._templates}
        self._expanders, inference_catalogs = self._build_expanders()
        surface_cid = next(iter(self._presets), self._default_catalog_id)
        self._graph = CatalogDecisionGraph(
            inference_catalogs, default_catalog_id=surface_cid
        )
        self._schemas: dict[ComponentKey, Any] = {
            (cat.catalog_id, name): schema
            for cat in inference_catalogs
            for name, schema in (cat.to_json().get("components") or {}).items()
        }
        self._non_preset_ids = tuple(
            c.catalog_id
            for c in self._catalogs
            if c.catalog_id not in self._preset_catalog_ids
        )
        self._binder: ToolPointerBinder | None = None
        self._target_binders: dict[str, ToolPointerBinder] = {}
        direct_binder = (
            self._direct_binder()
            if self._templates and self._config.enable_direct_catalog_binding
            else None
        )
        direct_sentinels = (
            build_direct_route_sentinels(direct_binder.target_keys(), self._schemas)
            if direct_binder is not None
            else ()
        )
        self._direct_sentinel_ids = frozenset(s.id for s in direct_sentinels)
        self._route_template_ids = tuple(
            t.id for t in (*self._templates, *direct_sentinels)
        )
        self._template_supported: dict[str, frozenset[ComponentKey] | None] = {
            t.id: compute_template_supported(t, self._presets, self._default_catalog_id)
            for t in self._templates
        }
        self._uncovered_capabilities = compute_uncovered_capabilities(
            self._catalogs,
            self._templates,
            self._template_supported,
            self._default_catalog_id,
            self._config.max_capability_questions,
        )
        base_cascade = self._config.cascade_config or default_cascade_config()
        self._cascade_config = (
            replace(
                base_cascade,
                batch_formatter=wrap_batch_formatter(
                    base_cascade.batch_formatter,
                    self._uncovered_capabilities,
                    self._schemas,
                ),
            )
            if self._templates and self._config.enable_sufficiency_gate
            else base_cascade
        )
        self._router: DecisionCascadeRouter[GatedTemplateSpec] = DecisionCascadeRouter(
            self._model,
            templates=(*self._templates, *direct_sentinels),
            config=self._cascade_config,
        )

    @property
    def catalogs(self) -> tuple[CatalogApi, ...]:
        """The A2UI v1.0 transport catalogs."""
        return self._catalogs

    @property
    def plan_cache(self) -> PlanCache:
        """The plan cache used for data-only updates."""
        return self._plan_cache

    @property
    def template_ids(self) -> tuple[str, ...]:
        """IDs of the templates eligible for Call-1 routing, in order."""
        return tuple(self._templates_by_id)

    @contextmanager
    def transaction(self) -> Iterator[ComposedDecisionSynthesizer]:
        """Runs a block against `PlanCache` state atomically.

        If the block raises an exception, cached plans roll back to their
        pre-block snapshot. Transactions nest safely.
        """
        with self._plan_cache.transaction():
            yield self

    def _activate_presets(
        self,
        presets: Sequence[CatalogPreset],
        macros: Sequence[Callable[..., Any]],
    ) -> tuple[dict[str, ActivePreset], frozenset[str]]:
        """Filters presets for active catalogs and folds in caller macros."""
        base_names = {
            cat.catalog_id: frozenset(cat.components) for cat in self._catalogs
        }
        active: dict[str, ActivePreset] = {}
        preset_cids: set[str] = set()
        for preset in presets:
            if preset.catalog_id not in base_names:
                continue
            if preset.catalog_id in active:
                raise ValueError(f"Duplicate preset for catalog {preset.catalog_id!r}.")
            active[preset.catalog_id] = _filter_preset(preset, base_names)
            preset_cids.add(preset.catalog_id)
        if macros:
            cid = self._default_catalog_id
            prior = active.get(cid)
            names = frozenset(_macro_name(fn) for fn in macros)
            active[cid] = ActivePreset(
                catalog_id=cid,
                macros=(*(prior.macros if prior else ()), *macros),
                macro_names=(prior.macro_names if prior else frozenset()) | names,
                templates=prior.templates if prior else (),
                required_primitives=(
                    prior.required_primitives if prior else MappingProxyType({})
                ),
                slot_hints=prior.slot_hints if prior else MappingProxyType({}),
            )
        return active, frozenset(preset_cids)

    def _collect_templates(
        self, templates: Sequence[GatedTemplateSpec]
    ) -> tuple[GatedTemplateSpec, ...]:
        """Combines preset and caller templates, rejecting duplicate IDs."""
        collected = [t for p in self._presets.values() for t in p.templates]
        collected.extend(
            t
            if t.catalog_id is not None
            else replace(t, catalog_id=self._default_catalog_id)
            for t in templates
        )
        seen: set[str] = set()
        for template in collected:
            if template.id in seen:
                raise ValueError(f"Duplicate template id {template.id!r}.")
            seen.add(template.id)
        return tuple(collected)

    def _build_expanders(self) -> tuple[tuple[MacroExpander, ...], list[CatalogApi]]:
        """Builds one in-place `MacroExpander` per catalog with macros."""
        expanders: dict[str, MacroExpander] = {}
        for cid, preset in self._presets.items():
            if preset.macros:
                expanders[cid] = MacroExpander(
                    list(preset.macros),
                    catalog_id=cid,
                    on_error="raise",
                )
        inference = [
            expanders[cat.catalog_id].transform_to_inference_catalog(cat)
            if cat.catalog_id in expanders
            else cat
            for cat in self._catalogs
        ]
        return tuple(expanders.values()), inference

    async def synthesize(
        self,
        block: DecisionBlock,
        *,
        renderer_state: RendererState | None = None,
        fallback_fn: FallbackFn | None = None,
    ) -> SynthesisResult:
        """Synthesizes validated A2UI v1.0 messages for `block`.

        Args:
            block: The parsed decision block.
            renderer_state: Optional state the messages are validated against
                and committed to atomically. Without it, the messages are
                validated statelessly.
            fallback_fn: Optional per-turn Tier 3 fallback override. When
                supplied, it takes precedence over the `fallback_fn` configured
                on the synthesizer so callers reusing one instance across turns
                can close over per-turn context such as the original user
                request.

        Returns:
            The `SynthesisResult` of the first tier that produced a surface.

        Raises:
            A2uiCompilationError: If no tier produced a surface.
            A2uiValidationError: If the synthesized messages fail validation;
                `renderer_state`, `PlanCache`, and macro surface tracking roll back.
            DecisionModelError: If the decision model fails.
        """
        if not isinstance(block, DecisionBlock):
            raise TypeError("synthesize() requires a DecisionBlock.")
        if block.delete:
            return await self._delete(block, renderer_state)
        ctx = self._prepare(block)
        cached = await self._try_cache(ctx, renderer_state)
        if cached is not None:
            return cached
        with self._plan_cache.transaction():
            self._plan_cache.invalidate(block.surface_id)
            run = _RunStats()
            route: RouteDecision[GatedTemplateSpec] | None = None
            if self._templates:
                route = await self._route(ctx, run)
                if self._config.enable_sufficiency_gate:
                    return await self._dispatch_gated_route(
                        route, ctx, renderer_state, run, fallback_fn=fallback_fn
                    )
                result = await self._try_template(route, ctx, renderer_state, run)
                if result is not None:
                    return result
            if run.calls < _MAX_DECISION_CALLS:
                direct = await self._try_direct(ctx, renderer_state, run)
                if direct is not None:
                    return direct
            return await self._fallback(
                ctx, route, renderer_state, run, fallback_fn=fallback_fn
            )

    def _has_tier3_handler(
        self, block: DecisionBlock, fallback_fn: FallbackFn | None = None
    ) -> bool:
        effective_fallback = (
            fallback_fn if fallback_fn is not None else self._fallback_fn
        )
        return bool(
            (block.fallback_dsl and self._config.fallback_to_express)
            or effective_fallback is not None
        )

    async def _dispatch_gated_route(
        self,
        route: RouteDecision[GatedTemplateSpec],
        ctx: TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        fallback_fn: FallbackFn | None = None,
    ) -> SynthesisResult:
        """Dispatches Tier 1, Tier 2, Tier 3, or D3 degraded Tier 1 after Call 1."""
        res = resolve_call1_outcome(
            route,
            route_template_ids=self._route_template_ids,
            direct_sentinel_ids=self._direct_sentinel_ids,
            templates_by_id=self._templates_by_id,
            catalogs=self._catalogs,
            template_supported=self._template_supported,
            uncovered_capabilities=self._uncovered_capabilities,
            sufficiency_threshold=self._config.sufficiency_threshold,
            sufficient_template_floor=self._config.sufficient_template_floor,
            uncovered_capability_threshold=self._config.uncovered_capability_threshold,
            template_min_confidence=self._cascade_config.template_min_confidence,
        )
        if res.action == "template" and res.template is not None:
            bound = await self._render_template(
                res.template,
                ctx,
                renderer_state,
                run,
                sufficiency_probability=res.sufficiency_probability,
            )
            if bound is not None:
                return bound
        if run.calls < _MAX_DECISION_CALLS and (
            res.action in ("template", "direct", "escalate")
            or any(cid in self._non_preset_ids for cid, _ in res.missing_keys)
        ):
            direct = await self._try_direct(
                ctx,
                renderer_state,
                run,
                target_key=res.direct_target_key,
            )
            if direct is not None:
                return direct
        if (
            run.calls < _MAX_DECISION_CALLS
            and res.action == "fallback"
            and not self._has_tier3_handler(ctx.block, fallback_fn)
            and res.template is not None
        ):
            missing_names = tuple(comp for _, comp in res.missing_keys)
            degraded = await self._render_template(
                res.template,
                ctx,
                renderer_state,
                run,
                degraded=True,
                uncovered_capabilities=missing_names,
                sufficiency_probability=res.sufficiency_probability,
            )
            if degraded is not None:
                return degraded
        return await self._fallback(
            ctx,
            route,
            renderer_state,
            run,
            resolution=res,
            fallback_fn=fallback_fn,
        )

    def _prepare(self, block: DecisionBlock) -> TurnContext:
        """Redacts the payload and inspects its pointers once per turn."""
        data: dict[str, Any] = dict(block.payload)
        if block.title and "title" not in data:
            data["title"] = block.title
        if block.summary and "summary" not in data:
            data["summary"] = block.summary
        safe = _redact_payload(
            data,
            exclude=block.exclude,
            mutable_paths=block.mutable_paths,
            is_secret=self._is_secret,
        )
        pointers = _inspect_pointers(
            data,
            exclude=block.exclude,
            mutable_paths=block.mutable_paths,
            labels=dict(block.labels) or None,
            is_secret=self._is_secret,
        )
        signature = shape_signature(
            pointers,
            actions=block.actions,
            mutable_paths=block.mutable_paths,
            layout=block.layout,
            labels=block.labels,
        )
        return TurnContext(
            block=block,
            data=safe,
            pointers=tuple(pointers),
            actions={a.id: a for a in block.actions},
            signature=signature,
            state_text=format_state(block, pointers, safe),
        )

    def _capture_transport_create_catalog_ids(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> dict[int, tuple[str, str]]:
        """Records `(surface_id, catalog_id)` for v1.0 `createSurface` messages naming a transport catalog."""
        transport_cids = {c.catalog_id for c in self._catalogs}
        captured: dict[int, tuple[str, str]] = {}
        for idx, msg in enumerate(messages):
            cs = getattr(msg, "create_surface", None)
            sid = getattr(cs, "surface_id", None) if cs is not None else None
            cid = getattr(cs, "catalog_id", None) if cs is not None else None
            if isinstance(sid, str) and isinstance(cid, str) and cid in transport_cids:
                captured[idx] = (sid, cid)
        return captured

    @staticmethod
    def _restore_transport_create_catalog_ids(
        messages: list[AgentToRendererMessage],
        captured: dict[int, tuple[str, str]],
    ) -> list[AgentToRendererMessage]:
        """Restores transport `createSurface.catalogId` stripped by in-place preset expanders."""
        restored = list(messages)
        for idx, (sid, cid) in captured.items():
            if idx >= len(restored):
                continue
            msg = restored[idx]
            cs = getattr(msg, "create_surface", None)
            if (
                cs is not None
                and getattr(cs, "surface_id", None) == sid
                and getattr(cs, "catalog_id", None) is None
            ):
                restored[idx] = msg.model_copy(
                    update={"create_surface": cs.model_copy(update={"catalog_id": cid})}
                )
        return restored

    async def _finalize(
        self,
        messages: Sequence[AgentToRendererMessage],
        renderer_state: RendererState | None,
    ) -> list[AgentToRendererMessage]:
        """Expands macros and commits or validates atomically.

        `renderer_state` rolls back when the commit or validation fails.
        """
        lowered = list(messages)
        transport_create_cids = self._capture_transport_create_catalog_ids(lowered)
        for expander in self._expanders:
            lowered = await expander.transform_to_transport(lowered)
        if transport_create_cids:
            lowered = self._restore_transport_create_catalog_ids(
                lowered, transport_create_cids
            )
        if renderer_state is not None:
            renderer_state.commit(lowered)
        else:
            validate_payload(self._catalogs, lowered)
        return lowered

    async def _delete(
        self, block: DecisionBlock, renderer_state: RendererState | None
    ) -> SynthesisResult:
        """Emits `deleteSurface` and forgets the cached plan."""
        self._plan_cache.invalidate(block.surface_id)
        messages = to_message_models([{
            "version": _WIRE_VERSION,
            "deleteSurface": {"surfaceId": block.surface_id},
        }])
        held = (
            renderer_state is not None
            and renderer_state.get_surface(block.surface_id) is not None
        )
        lowered = await self._finalize(messages, renderer_state if held else None)
        return SynthesisResult(messages=tuple(lowered), tier=TIER_DELETE)

    async def _try_cache(
        self, ctx: TurnContext, renderer_state: RendererState | None
    ) -> SynthesisResult | None:
        """Emits a data-only `updateDataModel` when the payload shape is unchanged."""
        sid = ctx.block.surface_id
        if not self._config.enable_cache or ctx.block.replace:
            return None
        plan = self._plan_cache.matches(sid, ctx.signature)
        if plan is None:
            return None
        if renderer_state is not None and renderer_state.get_surface(sid) is None:
            return None
        template = self._templates_by_id.get(plan.template_id or "")
        value = (
            merge_over_defaults(template.default_data, ctx.data)
            if template is not None
            else ctx.data
        )
        messages = to_message_models([{
            "version": _WIRE_VERSION,
            "updateDataModel": {
                "surfaceId": sid,
                "path": _ROOT_PATH,
                "value": value,
            },
        }])
        lowered = await self._finalize(messages, renderer_state)
        return SynthesisResult(
            messages=tuple(lowered),
            tier=TIER_CACHED,
            template_id=plan.template_id,
            cached=True,
        )

    async def _route(
        self, ctx: TurnContext, run: _RunStats
    ) -> RouteDecision[GatedTemplateSpec]:
        """Runs Call 1: cascade routing over the transport catalogs."""
        started = time.perf_counter()
        route = await self._router.route(
            route_prompt(ctx.block),
            self._catalogs,
            timeout_seconds=self._config.timeout_seconds,
        )
        run.record(started)
        return route

    async def _try_template(
        self,
        route: RouteDecision[GatedTemplateSpec],
        ctx: TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
    ) -> SynthesisResult | None:
        """Runs Tier 1 Call 2 when Call 1 selected a template."""
        template = route.template
        if (
            route.tier is not CascadeTier.TEMPLATE
            or template is None
            or template.id in self._direct_sentinel_ids
        ):
            return None
        return await self._render_template(template, ctx, renderer_state, run)

    async def _render_template(
        self,
        template: GatedTemplateSpec,
        ctx: TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        degraded: bool = False,
        uncovered_capabilities: tuple[str, ...] = (),
        sufficiency_probability: float | None = None,
    ) -> SynthesisResult | None:
        """Binds `template` in Call 2, commits atomically, and updates `PlanCache`."""
        outcome = await self._bind_template(template, ctx, run)
        if outcome is None:
            return None
        sid = ctx.block.surface_id
        create: dict[str, Any] = {"surfaceId": sid, "catalogId": outcome.catalog_id}
        if template.send_data_model:
            create["sendDataModel"] = True
        messages = to_message_models([
            {"version": _WIRE_VERSION, "createSurface": create},
            {
                "version": _WIRE_VERSION,
                "updateComponents": {
                    "surfaceId": sid,
                    "components": outcome.components,
                },
            },
            {
                "version": _WIRE_VERSION,
                "updateDataModel": {
                    "surfaceId": sid,
                    "path": _ROOT_PATH,
                    "value": merge_over_defaults(template.default_data, ctx.data),
                },
            },
        ])
        lowered = await self._finalize(
            _with_replacement_delete(messages, sid, renderer_state), renderer_state
        )
        if outcome.reactive and not degraded:
            self._remember(ctx, outcome.catalog_id, template.id)
        return self._result(
            lowered,
            TIER_TEMPLATE,
            template.id,
            run,
            degraded=degraded,
            uncovered_capabilities=uncovered_capabilities,
            sufficiency_probability=sufficiency_probability,
        )

    def _remember(
        self, ctx: TurnContext, catalog_id: str | None, target: str | None
    ) -> None:
        if self._config.enable_cache:
            self._plan_cache.put(
                CachedPlan(
                    surface_id=ctx.block.surface_id,
                    catalog_id=catalog_id,
                    template_id=target,
                    signature=ctx.signature,
                )
            )

    @staticmethod
    def _result(
        messages: Sequence[AgentToRendererMessage],
        tier: str,
        template_id: str | None,
        run: _RunStats,
        *,
        degraded: bool = False,
        uncovered_capabilities: tuple[str, ...] = (),
        sufficiency_probability: float | None = None,
    ) -> SynthesisResult:
        return SynthesisResult(
            messages=tuple(messages),
            tier=tier,
            template_id=template_id,
            decision_calls=run.calls,
            decision_latency_ms=run.latency_ms,
            degraded=degraded,
            uncovered_capabilities=uncovered_capabilities,
            sufficiency_probability=sufficiency_probability,
        )

    async def _bind_template(
        self, template: GatedTemplateSpec, ctx: TurnContext, run: _RunStats
    ) -> _TemplateOutcome | None:
        """Answers gates, variants, and slots in one batch and prunes the template."""
        if template.required_paths:
            merged_data = merge_over_defaults(template.default_data, ctx.data)
            for req_path in template.required_paths:
                found, _ = resolve_json_pointer(merged_data, req_path)
                if not found:
                    return None
        cid = template.catalog_id or self._default_catalog_id
        gates, groups = _extract_gates_and_variants(template.components)
        plans = plan_template_slots(
            template,
            cid,
            ctx,
            graph=self._graph,
            schemas=self._schemas,
            macro_names_by_cid=self._macro_names_by_cid,
            slot_hints_by_cid=self._slot_hints_by_cid,
        )
        questions = gate_questions(gates, groups)
        questions.extend(q for plan in plans for q in plan.questions)
        answers = await self._ask(questions, ctx, run) if questions else {}
        bound, failed = decode_components(template, plans, answers, ctx)
        pruned_ids = gate_pruned_ids(gates, answers) | variant_pruned_ids(
            groups, answers
        )
        surviving, _ = _prune_components(
            template.components,
            pruned_ids | failed,
            graph=self._graph,
            surface_catalog_id=cid,
        )
        if not surviving:
            return None
        reactive = True
        for comp in surviving:
            for name, value in bound.get(str(comp.get("id")), {}).items():
                comp.setdefault(name, value.value)
                reactive = reactive and value.reactive
        return _TemplateOutcome(catalog_id=cid, components=surviving, reactive=reactive)

    async def _ask(
        self,
        questions: Sequence[DecisionQuestion],
        ctx: TurnContext,
        run: _RunStats,
    ) -> dict[str, DecisionAnswer]:
        """Runs Call 2: one combined gate, variant, and slot batch."""
        started = time.perf_counter()
        answers = await _invoke_decision_model(
            self._model,
            DecisionBatch(questions=tuple(questions), state=ctx.state_text),
            timeout_seconds=self._config.timeout_seconds,
        )
        run.record(started)
        return {ans.question_id: ans for ans in answers}

    def _direct_binder(self, target_key: str | None = None) -> ToolPointerBinder | None:
        """Returns the lazily built Tier 2 binder, or None when disabled."""
        if not self._config.enable_direct_catalog_binding:
            return None
        if self._component_targets is None and not self._non_preset_ids:
            return None
        if self._binder is None:
            self._binder = ToolPointerBinder(
                self._model,
                transport_catalogs=self._catalogs,
                component_targets=self._component_targets,
                template_catalogs=(
                    () if self._component_targets is not None else self._non_preset_ids
                ),
                config=self._config.binder_config,
            )
        if target_key is not None and target_key in self._binder.target_keys():
            if len(self._binder.target_keys()) == 1:
                return self._binder
            cached = self._target_binders.get(target_key)
            if cached is None:
                cid, sep, comp_name = target_key.rpartition(":")
                if sep and cid and comp_name:
                    cached = ToolPointerBinder(
                        self._model,
                        transport_catalogs=self._catalogs,
                        component_targets=((cid, comp_name),),
                        config=self._config.binder_config,
                    )
                    self._target_binders[target_key] = cached
            if cached is not None:
                return cached
        return self._binder

    async def _try_direct(
        self,
        ctx: TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        target_key: str | None = None,
    ) -> SynthesisResult | None:
        """Runs Tier 2: zero-config binding onto catalog components."""
        binder = self._direct_binder(target_key=target_key)
        if binder is None or not binder.target_keys():
            return None
        block = ctx.block
        started = time.perf_counter()
        result = await binder.bind_tool_output(
            block.intent,
            block.title or block.surface_id,
            ctx.data,
            actions=block.actions,
            surface_id=block.surface_id,
            exclude=block.exclude,
            mutable_paths=block.mutable_paths,
            labels=dict(block.labels) or None,
            renderer_state=renderer_state,
            timeout_seconds=self._config.timeout_seconds,
        )
        run.record(started, calls=result.decision_calls)
        if result.abstained:
            return None
        if all(is_reactive_value(v) for v in result.bindings.values()):
            catalog_id = (result.target_id or "").rpartition(":")[0] or None
            self._remember(ctx, catalog_id, result.target_id)
        return self._result(result.messages, TIER_DIRECT, result.target_id, run)

    async def _fallback(
        self,
        ctx: TurnContext,
        route: RouteDecision[GatedTemplateSpec] | None,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        resolution: Call1Resolution | None = None,
        fallback_fn: FallbackFn | None = None,
    ) -> SynthesisResult:
        """Runs Tier 3: `fallback_dsl` through Express, then `fallback_fn`."""
        block = ctx.block
        missing_names = (
            tuple(comp for _, comp in resolution.missing_keys)
            if resolution is not None
            else ()
        )
        suff_prob = (
            resolution.sufficiency_probability if resolution is not None else None
        )
        if block.fallback_dsl and self._config.fallback_to_express:
            parser = ExpressFormat(
                self._catalogs, surface_id=block.surface_id
            ).create_parser()
            messages = to_message_models(list(parser.compile(block.fallback_dsl)))
            return await self._finish_fallback(
                messages,
                TIER_FALLBACK_DSL,
                block,
                renderer_state,
                run,
                uncovered_capabilities=missing_names,
                sufficiency_probability=suff_prob,
            )
        active_fallback = fallback_fn if fallback_fn is not None else self._fallback_fn
        if active_fallback is None:
            raise A2uiCompilationError(
                "No preset template, direct catalog binding, or fallback produced"
                f" a surface for {block.surface_id!r}.",
                json.dumps({"surfaceId": block.surface_id, "intent": block.intent}),
                help_message=(
                    "Register a CatalogPreset or templates, provide fallbackDsl, or"
                    " configure fallback_fn."
                ),
            )
        if (
            route is None
            and self._config.cascade_config is not None
            and run.calls < _MAX_DECISION_CALLS
        ):
            route = await self._route(ctx, run)
        active: Sequence[CatalogApi] = self._catalogs
        pruned = False
        if route is not None:
            if route.tier is CascadeTier.PRUNED_CATALOG and route.catalogs:
                active = route.catalogs
                pruned = True
            elif route.tier is not CascadeTier.FULL_CATALOG:
                diverted = _prune_catalogs_from_answers(
                    self._catalogs, route.answers, self._cascade_config
                )
                if diverted:
                    active = diverted
                    pruned = True
        redacted_block = replace(block, payload=MappingProxyType(ctx.data))
        produced = await active_fallback(redacted_block, active)
        return await self._finish_fallback(
            to_message_models(list(produced)),
            TIER_FALLBACK_PRUNED if pruned else TIER_FALLBACK_FULL,
            block,
            renderer_state,
            run,
            uncovered_capabilities=missing_names,
            sufficiency_probability=suff_prob,
        )

    async def _finish_fallback(
        self,
        messages: list[AgentToRendererMessage],
        tier: str,
        block: DecisionBlock,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        uncovered_capabilities: tuple[str, ...] = (),
        sufficiency_probability: float | None = None,
    ) -> SynthesisResult:
        lowered = await self._finalize(
            _with_replacement_delete(messages, block.surface_id, renderer_state),
            renderer_state,
        )
        return self._result(
            lowered,
            tier,
            None,
            run,
            uncovered_capabilities=uncovered_capabilities,
            sufficiency_probability=sufficiency_probability,
        )


__all__ = [
    "ComposedDecisionSynthesizer",
    "DecisionFormatConfig",
    "FallbackFn",
    "SynthesisResult",
    "default_cascade_config",
]
