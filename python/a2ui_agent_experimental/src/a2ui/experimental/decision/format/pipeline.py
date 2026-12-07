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
3. Tier 1 routes the turn with `DecisionCascadeRouter` (call 1) and, when an
   optional preset or caller template wins, answers its gates, variants, and
   slot bindings in one combined `DecisionBatch` (call 2).
4. Tier 2 binds the payload directly onto components of catalogs without a
   preset through `ToolPointerBinder`.
5. Tier 3 compiles the block's `fallback_dsl` with Express or calls the
   caller's fallback generator.

Nothing here names a catalog component: every layout comes from presets,
templates, or catalog schemas supplied by the caller.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import ExitStack
from dataclasses import dataclass, field, replace
import json
import math
import time
from types import MappingProxyType
from typing import Any, Literal, TypeAlias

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
    ActionSpec,
    Calibration,
    CatalogDecisionGraph,
    ComponentKey,
    ComponentNodeSpec,
    ComponentSlot,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionQuestion,
    InputPart,
    PointerSummary,
    QuestionKind,
    SlotKind,
    answer_from_distribution,
    invoke_decision_model,
)
from .._warnings import experimental
from ..binder import BinderConfig, ToolPointerBinder
from ..cascade import (
    CascadeBatchFormatter,
    CascadeConfig,
    CascadeTier,
    DecisionCascadeRouter,
    RouteDecision,
    SurfaceTemplateSpec,
    build_cascade_batch,
    prune_catalogs_from_answers,
)
from ..gated import (
    GatedTemplateSpec,
    GateSpec,
    VariantGroupSpec,
    extract_gates_and_variants,
    prune_components,
)
from ..payload import (
    DefaultSecretFilter,
    inspect_pointers,
    is_secret_pointer,
    redact_payload,
)
from .block import CatalogPreset, DecisionBlock
from .plan_cache import CachedPlan, PlanCache, shape_signature

_WIRE_VERSION = "1.0"
_ROOT_PATH = "/"
_MAX_LIST_CANDIDATES = 12
_MAX_ARRAY_EXPANDED_ITEMS = 24
_DIRECT_SENTINEL_PREFIX = "__direct__:"
_MAX_VALUES_CHARS = 4000
_TRUNCATED_SUFFIX = "... [truncated]"
_INCLUDE_THRESHOLD = 0.5
_STRUCTURAL_SLOT_KINDS = frozenset(
    {SlotKind.CHILD, SlotKind.CHILD_LIST, SlotKind.NAMED_CHILD_ARRAY}
)
# Value types of the v1.0 common `Dynamic*` binding types, keyed by type name.
_DYNAMIC_VALUE_TYPES: Mapping[str, str] = {
    "DynamicString": "string",
    "DynamicNumber": "number",
    "DynamicBoolean": "boolean",
    "DynamicStringList": "array",
}
_ACTION_TYPE_NAME = "Action"

TIER_DELETE = "delete"
TIER_CACHED = "cached"
TIER_TEMPLATE = "template"
TIER_DIRECT = "direct_binding"
TIER_FALLBACK_DSL = "fallback_dsl"
TIER_FALLBACK_FULL = "fallback_full_catalog"
TIER_FALLBACK_PRUNED = "fallback_pruned_catalog"

FallbackFn: TypeAlias = Callable[
    [DecisionBlock, Sequence[CatalogApi]],
    Awaitable[Sequence[AgentToRendererMessage]],
]

_SlotMode: TypeAlias = Literal[
    "pointer",
    "literal",
    "action",
    "boolean",
    "enum",
    "pointer_list",
    "action_list",
    "labels",
    "missing",
]


def default_cascade_config() -> CascadeConfig:
    """Returns the call 1 routing config: no UI gate, no per-component pruning.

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
        cascade_config: Optional call 1 routing config. Defaults to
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
                answer_from_distribution(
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
class _TurnContext:
    """Redacted data, pointers, and prompt state shared by every tier."""

    block: DecisionBlock
    data: dict[str, Any]
    pointers: tuple[PointerSummary, ...]
    actions: Mapping[str, ActionSpec]
    signature: tuple[Any, ...]
    state_text: str


@dataclass(frozen=True)
class _ActivePreset:
    """A `CatalogPreset` filtered down to what the active catalog supports."""

    catalog_id: str
    macros: tuple[Callable[..., Any], ...]
    macro_names: frozenset[str]
    templates: tuple[GatedTemplateSpec, ...]
    required_primitives: Mapping[str, frozenset[str]] = field(
        default_factory=lambda: MappingProxyType({})
    )


@dataclass(frozen=True)
class _Call1Resolution:
    """Interpreted Call 1 routing outcome after sufficiency and capability gates."""

    action: Literal["template", "direct", "fallback", "escalate"]
    template: GatedTemplateSpec | None = None
    missing_keys: tuple[tuple[str, str], ...] = ()
    sufficiency_probability: float | None = None


@dataclass(frozen=True)
class _SlotPlan:
    """How one unset slot of one template component is bound in call 2."""

    comp_index: int
    slot: ComponentSlot
    mode: _SlotMode
    questions: tuple[DecisionQuestion, ...] = ()
    candidates: tuple[str, ...] = ()
    labels: tuple[str, ...] = ()
    enum_values: Mapping[str, Any] = field(default_factory=dict)
    integer: bool = False


@dataclass(frozen=True)
class _Bound:
    """A decoded slot value, the labels of its list items, and its reactivity."""

    value: Any
    labels: tuple[str, ...] = ()
    reactive: bool = True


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


def _template_component_types(
    template: GatedTemplateSpec, default_catalog_id: str
) -> list[tuple[str, str]]:
    """Returns `(catalog_id, component_type)` for every template component."""
    pairs: list[tuple[str, str]] = []
    for comp in template.components:
        comp_type = comp.get("component")
        if not isinstance(comp_type, str):
            continue
        comp_cid = comp.get("@catalogId") or comp.get("catalogId")
        pairs.append(
            (
                comp_cid
                if isinstance(comp_cid, str) and comp_cid
                else default_catalog_id,
                comp_type,
            )
        )
    return pairs


def _filter_preset(
    preset: CatalogPreset, base_names: Mapping[str, frozenset[str]]
) -> _ActivePreset:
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
            for cid, comp_type in _template_component_types(bound, preset.catalog_id)
        )
        if renderable:
            templates.append(bound)
    kept_keys = macro_names | {t.id for t in templates}
    filtered_primitives = MappingProxyType(
        {key: frozenset(prims) for key, prims in required.items() if key in kept_keys}
    )
    return _ActivePreset(
        catalog_id=preset.catalog_id,
        macros=tuple(macros),
        macro_names=frozenset(macro_names),
        templates=tuple(templates),
        required_primitives=filtered_primitives,
    )


def _compose_secret_filter(
    custom: Callable[[PointerSummary], bool] | None,
) -> Callable[[PointerSummary], bool] | None:
    """ORs a custom secret predicate with `is_secret_pointer`."""
    if custom is None or isinstance(custom, DefaultSecretFilter):
        return custom

    def check(ptr: PointerSummary) -> bool:
        return is_secret_pointer(ptr) or bool(custom(ptr))

    return check


def _quote(value: str) -> str:
    """Quotes `value` as a JSON string so it cannot break prompt structure."""
    return json.dumps(value, ensure_ascii=False)


def _format_state(
    block: DecisionBlock, pointers: Sequence[PointerSummary], data: Mapping[str, Any]
) -> str:
    """Formats the call 2 `DecisionBatch.state` text from redacted data only."""
    lines = [f"Intent: {_quote(block.intent)}"]
    if block.title:
        lines.append(f"Title: {_quote(block.title)}")
    if block.summary:
        lines.append(f"Summary: {_quote(block.summary)}")
    if block.layout:
        lines.append(f"Layout hints: {json.dumps(list(block.layout))}")
    if block.actions:
        lines.append(
            "Actions: "
            + ", ".join(f"{_quote(a.id)} ({_quote(a.label)})" for a in block.actions)
        )
    lines.append("Payload pointers:")
    mutable_set = frozenset(block.mutable_paths)
    for ptr in pointers:
        mut = ", mutable=true" if ptr.path in mutable_set else ""
        lines.append(
            f"- {_quote(ptr.path)} ({ptr.value_type}/{ptr.semantic_type},"
            f" label={_quote(ptr.label)}{mut})"
        )
    values = json.dumps(data, ensure_ascii=False, default=str)
    if len(values) > _MAX_VALUES_CHARS:
        values = (
            values[: _MAX_VALUES_CHARS - len(_TRUNCATED_SUFFIX)] + _TRUNCATED_SUFFIX
        )
    lines.append(f"Values: {values}")
    return "\n".join(lines)


def _route_prompt(block: DecisionBlock) -> str:
    """Returns the call 1 routing prompt: the intent plus optional title."""
    return f"{block.intent} ({block.title})" if block.title else block.intent


def _resolve_pointer(data: Any, pointer: str) -> tuple[bool, Any]:
    """Resolves an RFC 6901 JSON Pointer against `data`."""
    if pointer in ("", _ROOT_PATH):
        return True, data
    current = data
    for raw in pointer[1:].split("/"):
        seg = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(current, Mapping) and seg in current:
            current = current[seg]
        elif isinstance(current, list) and seg.isdigit() and int(seg) < len(current):
            current = current[int(seg)]
        else:
            return False, None
    return True, current


def _find_property_schema(schema: Any, name: str) -> Mapping[str, Any] | None:
    """Finds the property schema `name` in `schema` or its `allOf` branches."""
    if not isinstance(schema, Mapping):
        return None
    props = schema.get("properties")
    if isinstance(props, Mapping) and isinstance(props.get(name), Mapping):
        found: Mapping[str, Any] = props[name]
        return found
    for branch in schema.get("allOf") or ():
        nested = _find_property_schema(branch, name)
        if nested is not None:
            return nested
    return None


def _ref_type_name(schema: Any) -> str | None:
    """Returns the last segment of a `$ref`, such as `DynamicString`."""
    if isinstance(schema, Mapping) and isinstance(schema.get("$ref"), str):
        return str(schema["$ref"]).rsplit("/", 1)[-1]
    return None


def _array_item_kind(prop: Mapping[str, Any] | None) -> tuple[str, str | None]:
    """Classifies an array property's items as pointers, actions, or labels."""
    items = prop.get("items") if prop is not None else None
    if not isinstance(items, Mapping):
        return "", None
    type_name = _ref_type_name(items)
    if type_name == _ACTION_TYPE_NAME:
        return "action_list", None
    if type_name is not None and type_name in _DYNAMIC_VALUE_TYPES:
        return "pointer_list", _DYNAMIC_VALUE_TYPES[type_name]
    if items.get("type") == "string":
        return "labels", None
    return "", None


def _pointer_matches(ptr: PointerSummary, value_type: str | None, data: Any) -> bool:
    """Returns whether `ptr` can bind a slot of `value_type`."""
    if ptr.value_type == "object":
        return False
    if value_type in (None, "any"):
        return ptr.value_type != "array"
    if ptr.value_type != value_type:
        return False
    if value_type == "array":
        found, value = _resolve_pointer(data, ptr.path)
        return found and all(isinstance(item, str) for item in value or ())
    return True


def _pointer_option_text(ptr: PointerSummary, *, mutable: bool = False) -> str:
    mut = ", mutable=true" if mutable else ""
    return f"{_quote(ptr.path)} ({ptr.semantic_type}, label={_quote(ptr.label)}{mut})"


def _action_wire_value(action: ActionSpec) -> dict[str, Any]:
    """Serializes `action` into an A2UI v1.0 `Action` event value."""
    event: dict[str, Any] = {"name": action.id}
    if action.context:
        event["context"] = {k: {"@path": v} for k, v in action.context.items()}
    return {"event": event}


def _choice(question: DecisionQuestion, answers: Mapping[str, DecisionAnswer]) -> str:
    """Returns the chosen option of a `CHOICE` answer, or "" for none."""
    answer = answers.get(question.id)
    if answer is None:
        return ""
    chosen, prob = answer.top()
    if chosen not in question.options or not math.isfinite(prob) or prob <= 0.0:
        return ""
    return chosen


def _included(
    question: DecisionQuestion, answers: Mapping[str, DecisionAnswer]
) -> bool:
    answer = answers.get(question.id)
    return (
        answer is not None
        and math.isfinite(answer.yes)
        and answer.yes >= _INCLUDE_THRESHOLD
    )


def _decode_literal(plan: _SlotPlan, path: str, data: Any) -> _Bound | None:
    """Copies the literal string or number at `path` for a literal slot."""
    found, value = _resolve_pointer(data, path)
    if not found or isinstance(value, bool):
        return None
    if plan.slot.value_type == "string" and isinstance(value, str):
        return _Bound(value, reactive=False)
    if plan.slot.value_type == "number" and isinstance(value, (int, float)):
        if not math.isfinite(value):
            return None
        if plan.integer:
            return _Bound(int(value), reactive=False) if value == int(value) else None
        return _Bound(value, reactive=False)
    return None


def _expand_array_candidate(
    path: str, label: str, data: Any, block_labels: Mapping[str, str]
) -> list[tuple[str, str]] | None:
    """Expands an array pointer into `(leaf_path, display_label)` pairs, or None."""
    found, value = _resolve_pointer(data, path)
    if not found or not isinstance(value, list):
        return None
    expanded: list[tuple[str, str]] = []
    for idx, elem in enumerate(value):
        if isinstance(elem, (str, int, float)) and not isinstance(elem, bool):
            elem_path = f"{path}/{idx}"
            elem_label = block_labels.get(elem_path) or f"{label} {idx + 1}"
            expanded.append((elem_path, elem_label))
        elif isinstance(elem, Mapping):
            scalar_keys = [
                k
                for k, v in elem.items()
                if isinstance(k, str)
                and isinstance(v, (str, int, float))
                and not isinstance(v, bool)
            ]
            non_id = [k for k in scalar_keys if k.lower() != "id"]
            keys = non_id or scalar_keys
            for key in keys:
                escaped = key.replace("~", "~0").replace("/", "~1")
                elem_path = f"{path}/{idx}/{escaped}"
                elem_label = block_labels.get(elem_path) or f"{label} {idx + 1}: {key}"
                expanded.append((elem_path, elem_label))
        if len(expanded) >= _MAX_ARRAY_EXPANDED_ITEMS:
            break
    return expanded[:_MAX_ARRAY_EXPANDED_ITEMS]


def _decode_list(
    plan: _SlotPlan, answers: Mapping[str, DecisionAnswer], ctx: _TurnContext
) -> _Bound | None:
    """Decodes per-item include questions of a pointer or action list slot."""
    values: list[Any] = []
    labels: list[str] = []
    for question, candidate, label in zip(
        plan.questions, plan.candidates, plan.labels, strict=True
    ):
        if not _included(question, answers):
            continue
        if plan.mode == "pointer_list":
            expanded = _expand_array_candidate(
                candidate, label, ctx.data, ctx.block.labels
            )
            if expanded is not None:
                for leaf_path, leaf_label in expanded:
                    labels.append(leaf_label)
                    values.append({"@path": leaf_path})
                continue
        labels.append(label)
        values.append(
            {"@path": candidate} if plan.mode == "pointer_list" else candidate
        )
    if not values:
        return None
    return _Bound(values, labels=tuple(labels))


def _decode_slot(
    plan: _SlotPlan, answers: Mapping[str, DecisionAnswer], ctx: _TurnContext
) -> _Bound | None:
    """Decodes one slot plan into a bound value, or None when left unset."""
    if plan.mode in ("missing", "labels"):
        return None
    if plan.mode in ("pointer_list", "action_list"):
        bound = _decode_list(plan, answers, ctx)
        if bound is None or plan.mode == "pointer_list":
            return bound
        return replace(
            bound, value=[_action_wire_value(ctx.actions[a]) for a in bound.value]
        )
    question = plan.questions[0]
    if plan.mode == "boolean":
        return _Bound(_included(question, answers))
    chosen = _choice(question, answers)
    if not chosen:
        return None
    if plan.mode == "pointer":
        return _Bound({"@path": chosen})
    if plan.mode == "action":
        action = ctx.actions[chosen]
        return _Bound(_action_wire_value(action), labels=(action.label,))
    if plan.mode == "enum":
        return _Bound(plan.enum_values.get(chosen, chosen))
    return _decode_literal(plan, chosen, ctx.data)


def _is_reactive_value(value: Any) -> bool:
    """Returns whether a binder value follows the data model (pointers, actions)."""
    if isinstance(value, Mapping):
        return "@path" in value or "event" in value
    if isinstance(value, list):
        return all(_is_reactive_value(item) for item in value)
    return isinstance(value, bool)


def _gate_pruned_ids(
    gates: Sequence[GateSpec], answers: Mapping[str, DecisionAnswer]
) -> set[str]:
    """Returns the IDs of gated components whose gate stayed closed."""
    pruned: set[str] = set()
    for idx, gate in enumerate(gates):
        answer = answers.get(f"gate:{idx}")
        yes = answer.yes if answer is not None else 0.0
        if not math.isfinite(yes) or yes < gate.threshold:
            pruned.add(gate.component_id)
    return pruned


def _variant_winner(
    group: VariantGroupSpec, answer: DecisionAnswer | None
) -> str | None:
    """Returns the winning option name, or None when the group shows no option.

    A group that may not abstain falls back to its most likely option.
    """
    names = [opt.name for opt in group.options]
    probs = answer.distribution.probabilities if answer is not None else {}
    chosen, prob = answer.top() if answer is not None else ("", 0.0)
    if chosen in names and math.isfinite(prob) and prob >= group.min_confidence:
        return chosen
    if group.allow_none:
        return None
    return max(names, key=lambda n: probs.get(n, 0.0))


def _variant_pruned_ids(
    groups: Sequence[VariantGroupSpec], answers: Mapping[str, DecisionAnswer]
) -> set[str]:
    """Returns the IDs of the variant options that lost their group's choice."""
    pruned: set[str] = set()
    for idx, group in enumerate(groups):
        winner = _variant_winner(group, answers.get(f"variant:{idx}"))
        pruned.update(opt.component_id for opt in group.options if opt.name != winner)
    return pruned


def _gate_questions(
    gates: Sequence[GateSpec], groups: Sequence[VariantGroupSpec]
) -> list[DecisionQuestion]:
    """Builds `BOOLEAN` gate and `CHOICE` variant questions with positional IDs."""
    questions = [
        DecisionQuestion(
            id=f"gate:{idx}", kind=QuestionKind.BOOLEAN, prompt=gate.condition
        )
        for idx, gate in enumerate(gates)
    ]
    for idx, group in enumerate(groups):
        questions.append(
            DecisionQuestion(
                id=f"variant:{idx}",
                kind=QuestionKind.CHOICE,
                prompt=group.prompt,
                options=tuple(opt.name for opt in group.options),
                option_texts=tuple(
                    f"{opt.name}: {opt.description}" for opt in group.options
                ),
                allow_none=group.allow_none,
            )
        )
    return questions


def _merge_defaults(
    defaults: Mapping[str, Any], data: Mapping[str, Any]
) -> dict[str, Any]:
    """Shallow-merges `data` over template `defaults`."""
    return {**dict(defaults), **dict(data)}


def _message_keys(messages: Sequence[AgentToRendererMessage]) -> set[str]:
    return {
        key for msg in to_message_dicts(messages) for key in msg if key != "version"
    }


_SUFFICIENCY_QID = "fit:preset_sufficient"
_NEED_QID_PREFIX = "need:"


def _finite_yes(answer: DecisionAnswer | None) -> float:
    """Returns `answer.yes` when finite, else `0.0`."""
    if answer is None:
        return 0.0
    val = answer.yes
    return val if math.isfinite(val) else 0.0


def _compute_template_supported(
    template: GatedTemplateSpec,
    presets: Mapping[str, _ActivePreset],
    default_catalog_id: str,
) -> frozenset[str]:
    """Returns primitive component names supported by `template`."""
    target_cid = template.catalog_id or default_catalog_id
    preset = presets.get(target_cid)
    req_map = preset.required_primitives if preset is not None else {}
    supported: set[str] = set(req_map.get(template.id, frozenset()))
    for cid, comp_type in _template_component_types(template, target_cid):
        comp_preset = presets.get(cid)
        if comp_preset is not None and comp_type in comp_preset.macro_names:
            supported.update(
                comp_preset.required_primitives.get(comp_type, frozenset())
            )
        else:
            supported.add(comp_type)
    return frozenset(supported)


def _compute_uncovered_capabilities(
    catalogs: Sequence[CatalogApi],
    templates: Sequence[GatedTemplateSpec],
    template_supported: Mapping[str, frozenset[str]],
    default_catalog_id: str,
    max_questions: int,
) -> tuple[tuple[int, str, str], ...]:
    """Returns `(cid_idx, cid, comp_name)` for uncovered preset-catalog components."""
    if max_questions <= 0:
        return ()
    covered_by_cid: dict[str, set[str]] = {}
    for tmpl in templates:
        cid = tmpl.catalog_id or default_catalog_id
        covered_by_cid.setdefault(cid, set()).update(
            template_supported.get(tmpl.id, frozenset())
        )
    uncovered: list[tuple[int, str, str]] = []
    for cid_idx, catalog in enumerate(catalogs):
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


def _build_sufficiency_questions(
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


def _wrap_batch_formatter(
    base_formatter: CascadeBatchFormatter | None,
    uncovered: Sequence[tuple[int, str, str]],
    schemas: Mapping[ComponentKey, Any],
) -> CascadeBatchFormatter:
    """Wraps a `CascadeBatchFormatter` to append sufficiency and capability gates."""
    inner = base_formatter or build_cascade_batch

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
        extra = _build_sufficiency_questions(
            templates, uncovered, schemas, include_prune=include_prune
        )
        if not extra:
            return batch
        existing_ids = {q.id for q in batch.questions}
        appended = tuple(q for q in extra if q.id not in existing_ids)
        return replace(batch, questions=(*batch.questions, *appended))

    return _formatter


def _rank_route_template(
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
        self._presets = self._activate_presets(presets, macros)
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
            c.catalog_id for c in self._catalogs if c.catalog_id not in self._presets
        )
        direct_sentinels = (
            self._build_direct_route_sentinels()
            if self._templates and self._config.enable_direct_catalog_binding
            else ()
        )
        self._direct_sentinel_ids = frozenset(s.id for s in direct_sentinels)
        self._route_template_ids = tuple(
            t.id for t in (*self._templates, *direct_sentinels)
        )
        self._template_supported: dict[str, frozenset[str]] = {
            t.id: _compute_template_supported(
                t, self._presets, self._default_catalog_id
            )
            for t in self._templates
        }
        self._uncovered_capabilities = _compute_uncovered_capabilities(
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
                batch_formatter=_wrap_batch_formatter(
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
        self._binder: ToolPointerBinder | None = None

    def _build_direct_route_sentinels(self) -> tuple[GatedTemplateSpec, ...]:
        """Builds call-1 routing sentinels for bindable non-preset catalog components."""
        sentinels: list[GatedTemplateSpec] = []
        for cat in self._catalogs:
            cid = cat.catalog_id
            if cid not in self._non_preset_ids:
                continue
            for comp_name in sorted(cat.components):
                node = self._graph.get_component_by_key((cid, comp_name))
                if node is None or not any(
                    s.kind not in _STRUCTURAL_SLOT_KINDS for s in node.slots
                ):
                    continue
                raw_schema = self._schemas.get((cid, comp_name))
                raw_desc = (
                    raw_schema.get("description")
                    if isinstance(raw_schema, Mapping)
                    else None
                )
                desc = (
                    str(raw_desc).strip()
                    if isinstance(raw_desc, str) and raw_desc.strip()
                    else f"Render using custom component {comp_name} from {cid}."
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
        """IDs of the templates eligible for call 1 routing, in order."""
        return tuple(self._templates_by_id)

    def _activate_presets(
        self,
        presets: Sequence[CatalogPreset],
        macros: Sequence[Callable[..., Any]],
    ) -> dict[str, _ActivePreset]:
        """Filters presets for active catalogs and folds in caller macros."""
        base_names = {
            cat.catalog_id: frozenset(cat.components) for cat in self._catalogs
        }
        active: dict[str, _ActivePreset] = {}
        for preset in presets:
            if preset.catalog_id not in base_names:
                continue
            if preset.catalog_id in active:
                raise ValueError(f"Duplicate preset for catalog {preset.catalog_id!r}.")
            active[preset.catalog_id] = _filter_preset(preset, base_names)
        if macros:
            cid = self._default_catalog_id
            prior = active.get(cid)
            names = frozenset(_macro_name(fn) for fn in macros)
            active[cid] = _ActivePreset(
                catalog_id=cid,
                macros=(*(prior.macros if prior else ()), *macros),
                macro_names=(prior.macro_names if prior else frozenset()) | names,
                templates=prior.templates if prior else (),
                required_primitives=(
                    prior.required_primitives if prior else MappingProxyType({})
                ),
            )
        return active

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
        """Builds one in-place `MacroExpander` per preset catalog with macros."""
        expanders: dict[str, MacroExpander] = {}
        for cid, preset in self._presets.items():
            if preset.macros:
                expanders[cid] = MacroExpander(
                    list(preset.macros),
                    catalog_id=cid,
                    base_catalogs=self._catalogs,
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
                `renderer_state` and macro surface tracking are rolled back.
            DecisionModelError: If the decision model fails.
        """
        if not isinstance(block, DecisionBlock):
            raise TypeError("synthesize() requires a DecisionBlock.")
        if block.delete:
            return self._delete(block, renderer_state)
        ctx = self._prepare(block)
        cached = self._try_cache(ctx, renderer_state)
        if cached is not None:
            return cached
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
        direct = await self._try_direct(ctx, renderer_state, run)
        if direct is not None:
            return direct
        return await self._fallback(
            ctx, route, renderer_state, run, fallback_fn=fallback_fn
        )

    def _missing_capabilities(
        self,
        answer_map: Mapping[str, DecisionAnswer],
        best_template: GatedTemplateSpec | None,
    ) -> tuple[tuple[str, str], ...]:
        """Computes `(catalog_id, comp_name)` pairs needed but missing from Tier 1."""
        threshold = self._config.uncovered_capability_threshold
        has_prune = any(qid.startswith("prune:") for qid in answer_map)
        if has_prune:
            supported = (
                self._template_supported.get(best_template.id, frozenset())
                if best_template is not None
                else frozenset()
            )
            missing: list[tuple[str, str]] = []
            for cid_idx, catalog in enumerate(self._catalogs):
                for comp_name in sorted(catalog.components):
                    score = _finite_yes(answer_map.get(f"prune:{cid_idx}:{comp_name}"))
                    if score >= threshold and comp_name not in supported:
                        missing.append((catalog.catalog_id, comp_name))
            return tuple(missing)
        return tuple(
            (cid, comp_name)
            for cid_idx, cid, comp_name in self._uncovered_capabilities
            if _finite_yes(answer_map.get(f"{_NEED_QID_PREFIX}{cid_idx}:{comp_name}"))
            >= threshold
        )

    def _resolve_call1_outcome(
        self, route: RouteDecision[GatedTemplateSpec]
    ) -> _Call1Resolution:
        """Resolves Call 1 answers into template, direct, fallback, or escalate."""
        if route.tier is CascadeTier.TEXT_ONLY:
            return _Call1Resolution(action="escalate")
        answer_map = {ans.question_id: ans for ans in route.answers}
        winner_id, winner_prob = _rank_route_template(
            answer_map.get("route:template"), self._route_template_ids
        )
        if winner_id is not None and winner_id in self._direct_sentinel_ids:
            return _Call1Resolution(action="direct")
        best_template = (
            self._templates_by_id.get(winner_id) if winner_id is not None else None
        )
        suff_ans = answer_map.get(_SUFFICIENCY_QID)
        suff_prob = _finite_yes(suff_ans) if suff_ans is not None else None
        missing_keys = self._missing_capabilities(answer_map, best_template)
        if missing_keys:
            return _Call1Resolution(
                action="fallback",
                template=best_template,
                missing_keys=missing_keys,
                sufficiency_probability=suff_prob,
            )
        if best_template is not None:
            if (
                suff_prob is not None
                and suff_prob >= self._config.sufficiency_threshold
                and winner_prob >= self._config.sufficient_template_floor
            ):
                return _Call1Resolution(
                    action="template",
                    template=best_template,
                    sufficiency_probability=suff_prob,
                )
            if (
                suff_prob is None
                and winner_prob >= self._cascade_config.template_min_confidence
            ):
                return _Call1Resolution(action="template", template=best_template)
        return _Call1Resolution(
            action="fallback",
            template=best_template,
            sufficiency_probability=suff_prob,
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
        ctx: _TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        fallback_fn: FallbackFn | None = None,
    ) -> SynthesisResult:
        """Dispatches Tier 1, Tier 2, Tier 3, or D3 degraded Tier 1 after Call 1."""
        res = self._resolve_call1_outcome(route)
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
        if res.action in ("direct", "escalate") or any(
            cid in self._non_preset_ids for cid, _ in res.missing_keys
        ):
            direct = await self._try_direct(ctx, renderer_state, run)
            if direct is not None:
                return direct
        if res.action == "fallback" and not self._has_tier3_handler(
            ctx.block, fallback_fn
        ):
            if res.template is not None:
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

    def _prepare(self, block: DecisionBlock) -> _TurnContext:
        """Redacts the payload and inspects its pointers once per turn."""
        data: dict[str, Any] = dict(block.payload)
        if block.title and "title" not in data:
            data["title"] = block.title
        if block.summary and "summary" not in data:
            data["summary"] = block.summary
        safe = redact_payload(
            data,
            exclude=block.exclude,
            mutable_paths=block.mutable_paths,
            is_secret=self._is_secret,
        )
        pointers = inspect_pointers(
            data,
            exclude=block.exclude,
            mutable_paths=block.mutable_paths,
            labels=dict(block.labels) or None,
            is_secret=self._is_secret,
        )
        signature = shape_signature(
            pointers,
            action_ids=[a.id for a in block.actions],
            mutable_paths=block.mutable_paths,
            layout=block.layout,
        )
        return _TurnContext(
            block=block,
            data=safe,
            pointers=tuple(pointers),
            actions={a.id: a for a in block.actions},
            signature=signature,
            state_text=_format_state(block, pointers, safe),
        )

    def _finalize(
        self,
        messages: Sequence[AgentToRendererMessage],
        renderer_state: RendererState | None,
    ) -> list[AgentToRendererMessage]:
        """Expands macros and commits or validates atomically.

        Macro surface tracking and `renderer_state` both roll back when the
        commit or validation fails.
        """
        lowered = list(messages)
        with ExitStack() as stack:
            for expander in self._expanders:
                stack.enter_context(expander.transaction())
                lowered = expander.transform_to_transport(lowered)
            if renderer_state is not None:
                renderer_state.commit(lowered)
            else:
                validate_payload(self._catalogs, lowered)
        return lowered

    def _delete(
        self, block: DecisionBlock, renderer_state: RendererState | None
    ) -> SynthesisResult:
        """Emits `deleteSurface` and forgets the cached plan."""
        self._plan_cache.invalidate(block.surface_id)
        messages = to_message_models(
            [
                {
                    "version": _WIRE_VERSION,
                    "deleteSurface": {"surfaceId": block.surface_id},
                }
            ]
        )
        held = (
            renderer_state is not None
            and renderer_state.get_surface(block.surface_id) is not None
        )
        lowered = self._finalize(messages, renderer_state if held else None)
        return SynthesisResult(messages=tuple(lowered), tier=TIER_DELETE)

    def _try_cache(
        self, ctx: _TurnContext, renderer_state: RendererState | None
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
            _merge_defaults(template.default_data, ctx.data)
            if template is not None
            else ctx.data
        )
        messages = to_message_models(
            [
                {
                    "version": _WIRE_VERSION,
                    "updateDataModel": {
                        "surfaceId": sid,
                        "path": _ROOT_PATH,
                        "value": value,
                    },
                }
            ]
        )
        lowered = self._finalize(messages, renderer_state)
        return SynthesisResult(
            messages=tuple(lowered),
            tier=TIER_CACHED,
            template_id=plan.template_id,
            cached=True,
        )

    async def _route(
        self, ctx: _TurnContext, run: _RunStats
    ) -> RouteDecision[GatedTemplateSpec]:
        """Runs call 1: cascade routing over the transport catalogs."""
        started = time.perf_counter()
        route = await self._router.route(
            _route_prompt(ctx.block),
            self._catalogs,
            timeout_seconds=self._config.timeout_seconds,
        )
        run.record(started)
        return route

    async def _try_template(
        self,
        route: RouteDecision[GatedTemplateSpec],
        ctx: _TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
    ) -> SynthesisResult | None:
        """Runs Tier 1 call 2 when call 1 selected a template."""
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
        ctx: _TurnContext,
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
        messages = to_message_models(
            [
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
                        "value": _merge_defaults(template.default_data, ctx.data),
                    },
                },
            ]
        )
        lowered = self._finalize(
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
        self, ctx: _TurnContext, catalog_id: str | None, target: str | None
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
        self, template: GatedTemplateSpec, ctx: _TurnContext, run: _RunStats
    ) -> _TemplateOutcome | None:
        """Answers gates, variants, and slots in one batch and prunes the template."""
        cid = template.catalog_id or self._default_catalog_id
        gates, groups = extract_gates_and_variants(template.components)
        plans = self._plan_template_slots(template, cid, ctx)
        questions = _gate_questions(gates, groups)
        questions.extend(q for plan in plans for q in plan.questions)
        answers = await self._ask(questions, ctx, run) if questions else {}
        bound, failed = self._decode_components(template, plans, answers, ctx)
        pruned_ids = _gate_pruned_ids(gates, answers) | _variant_pruned_ids(
            groups, answers
        )
        surviving, _ = prune_components(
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
        ctx: _TurnContext,
        run: _RunStats,
    ) -> dict[str, DecisionAnswer]:
        """Runs call 2: one combined gate, variant, and slot batch."""
        started = time.perf_counter()
        answers = await invoke_decision_model(
            self._model,
            DecisionBatch(questions=tuple(questions), state=ctx.state_text),
            timeout_seconds=self._config.timeout_seconds,
        )
        run.record(started)
        return {ans.question_id: ans for ans in answers}

    def _node_for(
        self, comp: Mapping[str, Any], surface_cid: str
    ) -> tuple[ComponentNodeSpec | None, str]:
        comp_type = comp.get("component")
        raw_cid = comp.get("@catalogId") or comp.get("catalogId")
        cid = raw_cid if isinstance(raw_cid, str) and raw_cid else surface_cid
        if not isinstance(comp_type, str):
            return None, cid
        return self._graph.get_component_by_key((cid, comp_type)), cid

    def _plan_template_slots(
        self, template: GatedTemplateSpec, surface_cid: str, ctx: _TurnContext
    ) -> list[_SlotPlan]:
        """Plans a binding for every slot the template leaves unset."""
        plans: list[_SlotPlan] = []
        for idx, comp in enumerate(template.components):
            node, cid = self._node_for(comp, surface_cid)
            if node is None:
                continue
            preset = self._presets.get(cid)
            is_macro = preset is not None and node.name in preset.macro_names
            schema = self._schemas.get((cid, node.name))
            has_numeric_list = any(
                s.kind is SlotKind.STRUCTURED
                and _array_item_kind(_find_property_schema(schema, s.name))
                == ("pointer_list", "number")
                for s in node.slots
            )
            for slot in node.slots:
                if slot.name in comp or slot.kind in _STRUCTURAL_SLOT_KINDS:
                    continue
                plan = self._plan_slot(
                    idx,
                    slot,
                    is_macro,
                    schema,
                    ctx,
                    allow_numeric_as_string=not has_numeric_list,
                )
                if plan is not None:
                    plans.append(plan)
        return plans

    def _plan_slot(
        self,
        idx: int,
        slot: ComponentSlot,
        is_macro: bool,
        schema: Any,
        ctx: _TurnContext,
        *,
        allow_numeric_as_string: bool = True,
    ) -> _SlotPlan | None:
        """Plans how one slot is bound, or returns None to leave it unset."""
        qid = f"slot:{idx}:{slot.name}"
        if slot.kind is SlotKind.ACTION:
            return self._action_plan(idx, slot, qid, ctx)
        if slot.kind is SlotKind.DATA_VALUE:
            return self._pointer_plan(idx, slot, qid, "pointer", ctx)
        if slot.kind is SlotKind.LITERAL_PRIMITIVE:
            if slot.value_type == "boolean":
                return _boolean_plan(idx, slot, qid) if slot.required else None
            if not slot.required and not is_macro:
                return None
            return self._pointer_plan(idx, slot, qid, "literal", ctx)
        if slot.kind is SlotKind.STATIC_ENUM:
            return _enum_plan(idx, slot, qid) if slot.required else None
        if slot.kind is SlotKind.STRUCTURED:
            prop = _find_property_schema(schema, slot.name)
            return self._list_plan(
                idx,
                slot,
                qid,
                prop,
                ctx,
                allow_numeric_as_string=allow_numeric_as_string,
            )
        return None

    def _pointer_plan(
        self,
        idx: int,
        slot: ComponentSlot,
        qid: str,
        mode: _SlotMode,
        ctx: _TurnContext,
    ) -> _SlotPlan | None:
        matches = [
            p for p in ctx.pointers if _pointer_matches(p, slot.value_type, ctx.data)
        ]
        if not matches:
            return _missing(idx, slot)
        mutable_set = frozenset(ctx.block.mutable_paths)
        question = DecisionQuestion(
            id=qid,
            kind=QuestionKind.CHOICE,
            prompt=f"Which payload pointer fills '{slot.name}'?{_desc(slot)}",
            options=tuple(p.path for p in matches),
            option_texts=tuple(
                _pointer_option_text(p, mutable=p.path in mutable_set) for p in matches
            ),
            allow_none=not slot.required,
        )
        return _SlotPlan(
            comp_index=idx,
            slot=slot,
            mode=mode,
            questions=(question,),
            integer=slot.is_integer,
        )

    def _action_plan(
        self, idx: int, slot: ComponentSlot, qid: str, ctx: _TurnContext
    ) -> _SlotPlan | None:
        actions = ctx.block.actions
        if not actions:
            return _missing(idx, slot)
        question = DecisionQuestion(
            id=qid,
            kind=QuestionKind.CHOICE,
            prompt=f"Which action fires from '{slot.name}'?{_desc(slot)}",
            options=tuple(a.id for a in actions),
            option_texts=tuple(f"{a.id}: {a.label}" for a in actions),
            allow_none=not slot.required,
        )
        return _SlotPlan(
            comp_index=idx, slot=slot, mode="action", questions=(question,)
        )

    def _list_plan(
        self,
        idx: int,
        slot: ComponentSlot,
        qid: str,
        prop: Mapping[str, Any] | None,
        ctx: _TurnContext,
        *,
        allow_numeric_as_string: bool = True,
    ) -> _SlotPlan | None:
        """Plans one include question per pointer or action of a list slot."""
        kind, value_type = _array_item_kind(prop)
        if kind == "labels":
            return _SlotPlan(comp_index=idx, slot=slot, mode="labels")
        items = _list_items(
            kind,
            value_type,
            ctx,
            allow_numeric_as_string=allow_numeric_as_string,
        )
        if not items:
            return _missing(idx, slot)
        questions = tuple(
            DecisionQuestion(
                id=f"{qid}:{k}",
                kind=QuestionKind.BOOLEAN,
                prompt=f"Include {text} in '{slot.name}'?{_desc(slot)}",
            )
            for k, (_, _, text) in enumerate(items)
        )
        return _SlotPlan(
            comp_index=idx,
            slot=slot,
            mode="pointer_list" if kind == "pointer_list" else "action_list",
            questions=questions,
            candidates=tuple(item[0] for item in items),
            labels=tuple(item[1] for item in items),
        )

    def _decode_components(
        self,
        template: GatedTemplateSpec,
        plans: Sequence[_SlotPlan],
        answers: Mapping[str, DecisionAnswer],
        ctx: _TurnContext,
    ) -> tuple[dict[str, dict[str, _Bound]], set[str]]:
        """Decodes slot answers per component ID and lists unbindable components."""
        bound: dict[str, dict[str, _Bound]] = {}
        failed: set[str] = set()
        for plan in plans:
            comp_id = str(template.components[plan.comp_index].get("id"))
            value = _decode_slot(plan, answers, ctx)
            if value is not None:
                bound.setdefault(comp_id, {})[plan.slot.name] = value
        for plan in plans:
            comp_id = str(template.components[plan.comp_index].get("id"))
            slots = bound.setdefault(comp_id, {})
            if plan.mode == "labels":
                labels = _sibling_labels(slots, plan.slot.name)
                if labels is not None:
                    slots[plan.slot.name] = _Bound(list(labels))
            if plan.slot.required and plan.slot.name not in slots:
                failed.add(comp_id)
        return bound, failed

    def _direct_binder(self) -> ToolPointerBinder | None:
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
        return self._binder

    async def _try_direct(
        self,
        ctx: _TurnContext,
        renderer_state: RendererState | None,
        run: _RunStats,
    ) -> SynthesisResult | None:
        """Runs Tier 2: zero-config binding onto catalog components."""
        binder = self._direct_binder()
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
        if all(_is_reactive_value(v) for v in result.bindings.values()):
            catalog_id = (result.target_id or "").rpartition(":")[0] or None
            self._remember(ctx, catalog_id, result.target_id)
        return self._result(result.messages, TIER_DIRECT, result.target_id, run)

    async def _fallback(
        self,
        ctx: _TurnContext,
        route: RouteDecision[GatedTemplateSpec] | None,
        renderer_state: RendererState | None,
        run: _RunStats,
        *,
        resolution: _Call1Resolution | None = None,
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
            return self._finish_fallback(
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
        if route is None and self._config.cascade_config is not None:
            route = await self._route(ctx, run)
        active: Sequence[CatalogApi] = self._catalogs
        pruned = False
        if route is not None:
            if route.tier is CascadeTier.PRUNED_CATALOG and route.catalogs:
                active = route.catalogs
                pruned = True
            else:
                diverted = prune_catalogs_from_answers(
                    self._catalogs, route.answers, self._cascade_config
                )
                if diverted:
                    active = diverted
                    pruned = True
        produced = await active_fallback(block, active)
        return self._finish_fallback(
            to_message_models(list(produced)),
            TIER_FALLBACK_PRUNED if pruned else TIER_FALLBACK_FULL,
            block,
            renderer_state,
            run,
            uncovered_capabilities=missing_names,
            sufficiency_probability=suff_prob,
        )

    def _finish_fallback(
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
        lowered = self._finalize(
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


def _desc(slot: ComponentSlot) -> str:
    return f" ({slot.description})" if slot.description else ""


def _missing(idx: int, slot: ComponentSlot) -> _SlotPlan | None:
    """Marks a required slot unbindable; leaves an optional one unset."""
    return (
        _SlotPlan(comp_index=idx, slot=slot, mode="missing") if slot.required else None
    )


def _boolean_plan(idx: int, slot: ComponentSlot, qid: str) -> _SlotPlan:
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.BOOLEAN,
        prompt=f"Should '{slot.name}' be true?{_desc(slot)}",
    )
    return _SlotPlan(comp_index=idx, slot=slot, mode="boolean", questions=(question,))


def _enum_plan(idx: int, slot: ComponentSlot, qid: str) -> _SlotPlan | None:
    if not slot.enum_values:
        return _missing(idx, slot)
    values = {str(v): v for v in slot.enum_values}
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.CHOICE,
        prompt=f"Which value fits '{slot.name}'?{_desc(slot)}",
        options=tuple(values),
        allow_none=False,
    )
    return _SlotPlan(
        comp_index=idx,
        slot=slot,
        mode="enum",
        questions=(question,),
        enum_values=values,
    )


def _array_candidate_option(
    ptr: PointerSummary, data: Any
) -> tuple[str, str, str] | None:
    """Formats one whole-array candidate for a pointer list slot."""
    found, value = _resolve_pointer(data, ptr.path)
    if not found or not isinstance(value, list) or not value:
        return None
    if ptr.element_keys:
        keys = ", ".join(k for k in ptr.element_keys if k.lower() != "id") or ", ".join(
            ptr.element_keys
        )
        desc = f"list of {len(value)} items ({keys})"
    else:
        desc = f"list of {len(value)} items"
    return (
        ptr.path,
        ptr.label,
        f"{_quote(ptr.path)} ({desc}, label={_quote(ptr.label)})",
    )


def _list_items(
    kind: str,
    value_type: str | None,
    ctx: _TurnContext,
    *,
    allow_numeric_as_string: bool = True,
) -> list[tuple[str, str, str]]:
    """Returns `(candidate, label, option text)` for a pointer or action list."""
    if kind == "pointer_list":
        mutable_set = frozenset(ctx.block.mutable_paths)
        items: list[tuple[str, str, str]] = []
        for p in ctx.pointers:
            matches = _pointer_matches(p, value_type, ctx.data) or (
                allow_numeric_as_string
                and value_type == "string"
                and p.value_type == "number"
            )
            if matches:
                items.append(
                    (
                        p.path,
                        p.label,
                        _pointer_option_text(p, mutable=p.path in mutable_set),
                    )
                )
            elif p.value_type == "array" and value_type in (None, "any", "string"):
                arr_opt = _array_candidate_option(p, ctx.data)
                if arr_opt is not None:
                    items.append(arr_opt)
            if len(items) >= _MAX_LIST_CANDIDATES:
                break
        return items[:_MAX_LIST_CANDIDATES]
    if kind == "action_list":
        return [(a.id, a.label, f"{a.id}: {a.label}") for a in ctx.block.actions]
    return []


def _sibling_labels(
    slots: Mapping[str, _Bound], slot_name: str = ""
) -> tuple[str, ...] | None:
    """Returns the labels of the matching bound list slot for `slot_name`."""
    if slot_name.endswith("_labels"):
        prefix = slot_name[: -len("_labels")]
        paired = slots.get(f"{prefix}_values")
        if paired is not None and isinstance(paired.value, list) and paired.labels:
            return paired.labels
    lists = [b for b in slots.values() if isinstance(b.value, list) and b.labels]
    return lists[0].labels if len(lists) == 1 else None


__all__ = [
    "ComposedDecisionSynthesizer",
    "DecisionFormatConfig",
    "FallbackFn",
    "SynthesisResult",
    "default_cascade_config",
]
