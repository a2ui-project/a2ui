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

"""Decision-model evaluator for gated A2UI v1.0 templates."""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
import json
import math
import time
from typing import Any
import uuid

from a2ui.core import (
    A2uiCatalogError,
    A2uiValidationError,
    CatalogApi,
)
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import to_message_models
from a2ui.utils import RendererState, validate_payload

from .. import (
    DecisionAnswer,
    DecisionBatch,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    PointerSummary,
    QuestionKind,
)
from .._internal import (
    _compose_secret_filter,
    _escape_control_chars,
    _quote_prompt_value,
    _to_jsonable,
    _validate_unit_interval,
    merge_over_defaults,
)
from .._warnings import experimental
from ..binder._slots import resolve_json_pointer
from ..catalog_graph import _build_catalog_decision_graph
from ..models import _coerce_decision_payload
from ..payload_inspector import (
    _inspect_pointers,
    _redact_payload,
    _redact_payload_with_status,
)
from ..runtime import _invoke_decision_model
from .models import (
    GatedTemplateResult,
    GatedTemplateSpec,
    GateDecisionRecord,
    GateSpec,
    VariantGroupSpec,
)
from .pruner import _extract_gates_and_variants, _prune_components

DEFAULT_MIN_CONFIDENCE = 0.65
DEFAULT_MAX_PAIRS = 400
DEFAULT_MAX_VALUES_CHARS = 4000
_ARRAY_PAYLOAD_KEY = "items"
_TRUNCATED_SUFFIX = "... [truncated]"


@dataclass(frozen=True)
class _PreparedTemplate:
    """Validated template spec with pre-extracted gates and variant groups."""

    spec: GatedTemplateSpec
    gates: tuple[GateSpec, ...]
    variants: tuple[VariantGroupSpec, ...]


def _normalize_payload(payload: Any) -> dict[str, Any] | None:
    """Normalizes a mapping, sequence, or JSON string into a root data dict."""
    if isinstance(payload, str):
        try:
            payload = _coerce_decision_payload(payload)
        except (TypeError, ValueError, A2uiValidationError):
            return None
    if isinstance(payload, Mapping):
        normalized = _to_jsonable(dict(payload))
        return dict(normalized) if isinstance(normalized, Mapping) else dict(payload)
    if isinstance(payload, Sequence) and not isinstance(
        payload, (str, bytes, bytearray, memoryview)
    ):
        normalized_seq = _to_jsonable(list(payload))
        return {
            _ARRAY_PAYLOAD_KEY: (
                list(normalized_seq)
                if isinstance(normalized_seq, Sequence)
                and not isinstance(normalized_seq, (str, bytes, bytearray))
                else list(payload)
            )
        }
    return None


def _format_state_text(
    intent: str,
    pointers: Sequence[PointerSummary],
    data_model: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    is_secret: Callable[[PointerSummary], bool] | None = None,
    max_values_chars: int = DEFAULT_MAX_VALUES_CHARS,
) -> str:
    """Formats explicit `DecisionBatch.state` text for gate and variant scoring."""
    lines = [f"Intent: {_quote_prompt_value(intent.strip())}", "Payload:"]
    for ptr in pointers:
        extra = (
            f", keys={[_quote_prompt_value(k) for k in ptr.element_keys]}"
            if ptr.element_keys
            else ""
        )
        lines.append(
            f"- {_quote_prompt_value(ptr.path)}"
            f" ({ptr.value_type}/{ptr.semantic_type},"
            f" label={_quote_prompt_value(ptr.label)}{extra})"
        )
    # Include redacted scalar values so boolean gates can reason about payload content.
    redacted = _redact_payload(
        data_model,
        exclude=exclude,
        mutable_paths=mutable_paths,
        is_secret=is_secret,
    )
    if redacted:
        raw_values = json.dumps(redacted, ensure_ascii=False)
        values_line = f"Values: {_escape_control_chars(raw_values)}"
        if len(values_line) > max_values_chars:
            if max_values_chars > len(_TRUNCATED_SUFFIX):
                values_line = (
                    f"{values_line[: max_values_chars - len(_TRUNCATED_SUFFIX)]}"
                    f"{_TRUNCATED_SUFFIX}"
                )
            else:
                values_line = _TRUNCATED_SUFFIX[:max_values_chars]
        lines.append(values_line)
    return "\n".join(lines)


def _build_template_questions(
    prepared: _PreparedTemplate,
    *,
    template_index: int | None = None,
) -> tuple[list[DecisionQuestion], dict[tuple[str, str], str]]:
    """Builds `QuestionKind.BOOLEAN` gate and `QuestionKind.CHOICE` variant questions.

    When `template_index` is provided (during `select_and_evaluate`), uses
    unambiguous positional IDs (`gate:<t_idx>:<g_idx>` / `variant:<t_idx>:<v_idx>`)
    so template, component, or group IDs containing `:` can never collide.
    Returns `(questions, id_map)` where `id_map` maps `("gate", component_id)`
    and `("variant", group_name)` to the emitted question ID.
    """
    questions: list[DecisionQuestion] = []
    id_map: dict[tuple[str, str], str] = {}
    for g_idx, gate in enumerate(prepared.gates):
        qid = (
            f"gate:{template_index}:{g_idx}"
            if template_index is not None
            else f"gate:{gate.component_id}"
        )
        id_map[("gate", gate.component_id)] = qid
        questions.append(
            DecisionQuestion(
                id=qid,
                kind=QuestionKind.BOOLEAN,
                prompt=gate.condition,
            )
        )
    for v_idx, group in enumerate(prepared.variants):
        qid = (
            f"variant:{template_index}:{v_idx}"
            if template_index is not None
            else f"variant:{group.group}"
        )
        id_map[("variant", group.group)] = qid
        questions.append(
            DecisionQuestion(
                id=qid,
                kind=QuestionKind.CHOICE,
                prompt=group.prompt,
                options=tuple(opt.name for opt in group.options),
                option_texts=tuple(
                    f"{opt.name}: {opt.description}" for opt in group.options
                ),
                allow_none=group.allow_none,
            )
        )
    return questions, id_map


def _evaluate_gate_answers(
    gates: Sequence[GateSpec],
    qid_map: Mapping[tuple[str, str], str],
    answer_map: Mapping[str, DecisionAnswer],
    pruned_ids: set[str],
    records: list[GateDecisionRecord],
) -> None:
    """Scores boolean gates and records kept/pruned component IDs."""
    for gate in gates:
        qid = qid_map[("gate", gate.component_id)]
        ans = answer_map.get(qid)
        if ans is None:
            raise DecisionModelError(f"Decision model omitted answer for '{qid}'.")
        yes_prob = float(ans.yes)
        keep = math.isfinite(yes_prob) and yes_prob >= gate.threshold
        if not keep:
            pruned_ids.add(gate.component_id)
        records.append(
            GateDecisionRecord(
                kind="gate",
                target=gate.component_id,
                chosen="keep" if keep else "prune",
                probability=yes_prob,
                kept_component_ids=(gate.component_id,) if keep else (),
                pruned_component_ids=() if keep else (gate.component_id,),
            )
        )


def _evaluate_variant_group(
    group: VariantGroupSpec,
    qid_map: Mapping[tuple[str, str], str],
    answer_map: Mapping[str, DecisionAnswer],
    pruned_ids: set[str],
    records: list[GateDecisionRecord],
) -> str | None:
    """Evaluates one variant group, returning an abstention reason if strict fails."""
    qid = qid_map[("variant", group.group)]
    ans = answer_map.get(qid)
    if ans is None:
        raise DecisionModelError(f"Decision model omitted answer for '{qid}'.")
    chosen, prob = ans.top()
    below_conf = not math.isfinite(prob) or prob < group.min_confidence
    valid_names = {opt.name for opt in group.options}
    if (
        chosen
        and chosen not in valid_names
        and not (chosen == "none" and group.allow_none)
    ):
        raise DecisionModelError(
            f"Decision model chose unknown variant {chosen!r} for '{qid}'.",
            code="DECISION_INVALID_OPTION",
        )
    if not chosen or (chosen == "none" and group.allow_none) or below_conf:
        if not group.allow_none:
            return (
                f"variant group '{group.group}' fell below min_confidence"
                f" ({prob:.3f} < {group.min_confidence:.3f})"
                if below_conf
                else f"variant group '{group.group}' had no selected option"
            )
        all_group_ids = tuple(opt.component_id for opt in group.options)
        pruned_ids.update(all_group_ids)
        records.append(
            GateDecisionRecord(
                kind="variant",
                target=group.group,
                chosen="none",
                probability=prob,
                kept_component_ids=(),
                pruned_component_ids=all_group_ids,
            )
        )
        return None

    kept_ids = tuple(opt.component_id for opt in group.options if opt.name == chosen)
    dropped_ids = tuple(opt.component_id for opt in group.options if opt.name != chosen)
    pruned_ids.update(dropped_ids)
    records.append(
        GateDecisionRecord(
            kind="variant",
            target=group.group,
            chosen=chosen,
            probability=prob,
            kept_component_ids=kept_ids,
            pruned_component_ids=dropped_ids,
        )
    )
    return None


@experimental
class GatedTemplateEvaluator:
    """Evaluates boolean region gates and named variants on A2UI v1.0 templates."""

    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        transport_catalogs: Sequence[CatalogApi],
        templates: Sequence[GatedTemplateSpec] = (),
        min_confidence: float = DEFAULT_MIN_CONFIDENCE,
        max_pairs: int = DEFAULT_MAX_PAIRS,
        max_values_chars: int = DEFAULT_MAX_VALUES_CHARS,
        is_secret: Callable[[PointerSummary], bool] | None = None,
    ) -> None:
        """Initializes the evaluator with validated v1.0 transport catalogs.

        Args:
            decision_model: Async decision model callable.
            transport_catalogs: A2UI v1.0 catalogs used for template validation.
            templates: Optional pre-registered `GatedTemplateSpec` instances.
            min_confidence: Minimum winning probability for template selection.
            max_pairs: Maximum pointer-summary pairs included in prompts.
            max_values_chars: Maximum character budget for pointer summaries.
            is_secret: Optional custom secret predicate composed additively with
                the built-in `a2ui.experimental.decision.payload.DefaultSecretFilter`.
                To allowlist specific keys normally treated as secret, pass an
                `a2ui.experimental.decision.payload.DefaultSecretFilter(allowlist=...)`
                directly instead of a bare predicate.
        """
        if not callable(decision_model):
            raise TypeError("GatedTemplateEvaluator requires a callable DecisionModel.")
        if not transport_catalogs:
            raise ValueError("transport_catalogs must be non-empty.")
        min_confidence = _validate_unit_interval(min_confidence, name="min_confidence")
        if (
            isinstance(max_pairs, bool)
            or not isinstance(max_pairs, int)
            or max_pairs < 1
        ):
            raise ValueError(f"max_pairs must be >= 1, got {max_pairs}.")
        if (
            isinstance(max_values_chars, bool)
            or not isinstance(max_values_chars, int)
            or max_values_chars < 1
        ):
            raise ValueError(
                "max_values_chars must be a positive integer, got"
                f" {max_values_chars!r}."
            )

        self._decision_model = decision_model
        self._transport_catalogs = tuple(transport_catalogs)
        self._catalog_graph = _build_catalog_decision_graph(self._transport_catalogs)
        if self._catalog_graph.protocol_version is not ProtocolVersion.V1_0:
            raise A2uiCatalogError(
                "GatedTemplateEvaluator requires v1.0 transport catalogs, got"
                f" {self._catalog_graph.protocol_version.value!r}."
            )
        self._wire_version = self._catalog_graph.protocol_version.value.lstrip("v")
        self._min_confidence = min_confidence
        self._max_pairs = max_pairs
        self._max_values_chars = max_values_chars
        self._is_secret = _compose_secret_filter(is_secret)
        transport_ids = {c.catalog_id for c in self._transport_catalogs}
        self._templates: dict[str, _PreparedTemplate] = {}
        for spec in templates:
            if spec.id in self._templates:
                raise A2uiCatalogError(f"Duplicate gated template id '{spec.id}'.")
            if spec.catalog_id is not None and spec.catalog_id not in transport_ids:
                raise A2uiCatalogError(
                    f"Gated template {spec.id!r}: unknown catalog_id"
                    f" {spec.catalog_id!r}."
                )
            gates, variants = _extract_gates_and_variants(spec.components)
            for group in variants:
                for opt in group.options:
                    if not isinstance(opt.name, str) or not opt.name.strip():
                        raise A2uiValidationError(
                            f"Gated template {spec.id!r}: variant option name in"
                            f" group {group.group!r} must be non-empty."
                        )
                    if opt.name == "none":
                        raise A2uiValidationError(
                            f"Gated template {spec.id!r}: variant option name 'none'"
                            f" in group {group.group!r} is reserved."
                        )
            self._templates[spec.id] = _PreparedTemplate(
                spec=spec, gates=gates, variants=variants
            )

    def template_ids(self) -> tuple[str, ...]:
        """Returns registered template IDs in registration order."""
        return tuple(self._templates.keys())

    async def evaluate(
        self,
        template_id: str,
        intent: str,
        payload: Any,
        *,
        surface_id: str | None = None,
        exclude: Collection[str] = (),
        mutable_paths: Collection[str] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> GatedTemplateResult:
        """Evaluates all gates and variants on a named `template_id` in one batch."""
        prepared = self._templates.get(template_id)
        if prepared is None:
            raise A2uiCatalogError(f"Unknown gated template '{template_id}'.")

        data_model = _normalize_payload(payload)
        if data_model is None:
            return GatedTemplateResult(
                template_id=template_id,
                abstained=True,
                reason="empty or non-structured payload",
            )

        effective_surface_id = surface_id or f"gated_{uuid.uuid4().hex[:12]}"
        pointers = _inspect_pointers(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )
        questions, qid_map = _build_template_questions(prepared)
        answer_map: dict[str, DecisionAnswer] = {}
        calls = 0
        if questions:
            state_text = _format_state_text(
                intent,
                pointers,
                data_model,
                exclude=exclude,
                mutable_paths=mutable_paths,
                is_secret=self._is_secret,
                max_values_chars=self._max_values_chars,
            )
            answers = await _invoke_decision_model(
                self._decision_model,
                DecisionBatch(state=state_text, questions=tuple(questions)),
                timeout_seconds=timeout_seconds,
            )
            answer_map = {ans.question_id: ans for ans in answers}
            calls = 1

        return self._apply_answers(
            prepared,
            answer_map=answer_map,
            qid_map=qid_map,
            data_model=data_model,
            surface_id=effective_surface_id,
            exclude=exclude,
            mutable_paths=mutable_paths,
            decision_calls=calls,
            renderer_state=renderer_state,
        )

    def _resolve_selected_template(
        self,
        answer_map: Mapping[str, DecisionAnswer],
        eligible_by_id: Mapping[str, _PreparedTemplate],
        calls: int,
    ) -> tuple[_PreparedTemplate | None, GatedTemplateResult | None]:
        """Resolves `select:template` into a winning template or an abstention."""
        select_ans = answer_map.get("select:template")
        if select_ans is None:
            raise DecisionModelError(
                "Decision model omitted answer for 'select:template'."
            )
        choice, prob = select_ans.top()
        if not choice or choice == "none":
            return None, GatedTemplateResult(
                abstained=True,
                reason="template selection chose none",
                decision_calls=calls,
            )
        if not math.isfinite(prob) or prob < self._min_confidence:
            return None, GatedTemplateResult(
                template_id=choice,
                abstained=True,
                reason=(
                    f"template confidence {prob:.3f} below min_confidence"
                    f" {self._min_confidence:.3f}"
                ),
                decision_calls=calls,
            )
        winner = eligible_by_id.get(choice)
        if winner is None:
            raise DecisionModelError(
                f"Decision model selected ineligible or unknown template {choice!r}.",
                code="DECISION_INVALID_OPTION",
            )
        return winner, None

    async def _run_winner_gate_batch(
        self,
        state_text: str,
        winner_questions: Sequence[DecisionQuestion],
        answer_map: dict[str, DecisionAnswer],
        *,
        timeout_seconds: float | None,
    ) -> int:
        """Runs the second-stage gate/variant batch when selection was split."""
        if not winner_questions:
            return 1
        second_answers = await _invoke_decision_model(
            self._decision_model,
            DecisionBatch(state=state_text, questions=tuple(winner_questions)),
            timeout_seconds=timeout_seconds,
        )
        for ans in second_answers:
            answer_map[ans.question_id] = ans
        return 2

    async def _score_selection_batches(
        self,
        state_text: str,
        eligible: Sequence[_PreparedTemplate],
        *,
        timeout_seconds: float | None,
    ) -> tuple[
        _PreparedTemplate | None,
        GatedTemplateResult | None,
        dict[str, DecisionAnswer],
        dict[tuple[str, str], str],
        int,
    ]:
        """Runs 1 combined batch or 2 split batches for template selection and gating."""
        deadline = (
            time.monotonic() + timeout_seconds if timeout_seconds is not None else None
        )
        select_q = DecisionQuestion(
            id="select:template",
            kind=QuestionKind.CHOICE,
            prompt="Select the best gated UI template for this payload, or none.",
            options=tuple(p.spec.id for p in eligible),
            option_texts=tuple(f"{p.spec.id}: {p.spec.description}" for p in eligible),
            allow_none=True,
        )
        eligible_by_id = {p.spec.id: p for p in eligible}
        questions_by_tid: dict[str, list[DecisionQuestion]] = {}
        qid_maps_by_tid: dict[str, dict[tuple[str, str], str]] = {}
        for t_idx, prep in enumerate(eligible):
            qs, qmap = _build_template_questions(prep, template_index=t_idx)
            questions_by_tid[prep.spec.id] = qs
            qid_maps_by_tid[prep.spec.id] = qmap
        all_gate_questions = [q for p in eligible for q in questions_by_tid[p.spec.id]]
        total_pairs = len(select_q.candidates()) + sum(
            len(q.candidates()) for q in all_gate_questions
        )
        split_calls = total_pairs > self._max_pairs
        first_questions = (
            (select_q,) if split_calls else (select_q, *all_gate_questions)
        )
        answers = await _invoke_decision_model(
            self._decision_model,
            DecisionBatch(state=state_text, questions=first_questions),
            timeout_seconds=timeout_seconds,
        )
        answer_map = {ans.question_id: ans for ans in answers}
        winner, abstention = self._resolve_selected_template(
            answer_map, eligible_by_id, 1
        )
        if abstention is not None or winner is None:
            return None, abstention, answer_map, {}, 1

        calls = 1
        if split_calls:
            winner_questions = questions_by_tid.get(winner.spec.id, ())
            remaining_timeout: float | None = None
            if deadline is not None and winner_questions:
                remaining_timeout = deadline - time.monotonic()
                if remaining_timeout <= 0.0:
                    raise DecisionModelError(
                        "Decision timeout exhausted before evaluating winning"
                        f" template {winner.spec.id!r}.",
                        code="DECISION_TIMEOUT",
                    )
            calls = await self._run_winner_gate_batch(
                state_text,
                winner_questions,
                answer_map,
                timeout_seconds=remaining_timeout,
            )
        return winner, None, answer_map, qid_maps_by_tid[winner.spec.id], calls

    async def select_and_evaluate(
        self,
        intent: str,
        payload: Any,
        *,
        surface_id: str | None = None,
        exclude: Collection[str] = (),
        mutable_paths: Collection[str] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> GatedTemplateResult:
        """Selects the best gated template and evaluates its gates and variants.

        Combines `select:template` with all candidate gate/variant questions in
        1 model call when total `(question, candidate)` pairs <= `max_pairs`,
        or splits into 2 calls otherwise.
        """
        if not self._templates:
            return GatedTemplateResult(
                abstained=True, reason="no gated templates registered"
            )

        data_model = _normalize_payload(payload)
        if data_model is None:
            return GatedTemplateResult(
                abstained=True, reason="empty or non-structured payload"
            )

        effective_surface_id = surface_id or f"gated_{uuid.uuid4().hex[:12]}"
        redacted_data, truncated = _redact_payload_with_status(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )
        if truncated:
            return GatedTemplateResult(
                abstained=True,
                reason="payload shared-reference redaction budget exhausted",
            )
        eligible = [
            prep
            for prep in self._templates.values()
            if all(
                resolve_json_pointer(redacted_data, path)[0]
                for path in prep.spec.required_paths
            )
        ]
        if not eligible:
            return GatedTemplateResult(
                abstained=True, reason="no eligible gated templates for payload"
            )

        pointers = _inspect_pointers(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )
        state_text = _format_state_text(
            intent,
            pointers,
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
            max_values_chars=self._max_values_chars,
        )
        winner, abstention, answer_map, qid_map, calls = (
            await self._score_selection_batches(
                state_text, eligible, timeout_seconds=timeout_seconds
            )
        )
        if abstention is not None or winner is None:
            assert abstention is not None
            return abstention

        return self._apply_answers(
            winner,
            answer_map=answer_map,
            qid_map=qid_map,
            data_model=data_model,
            surface_id=effective_surface_id,
            exclude=exclude,
            mutable_paths=mutable_paths,
            decision_calls=calls,
            renderer_state=renderer_state,
        )

    def _apply_answers(
        self,
        prepared: _PreparedTemplate,
        *,
        answer_map: Mapping[str, DecisionAnswer],
        qid_map: Mapping[tuple[str, str], str],
        data_model: Mapping[str, Any],
        surface_id: str,
        exclude: Collection[str],
        mutable_paths: Collection[str],
        decision_calls: int,
        renderer_state: RendererState | None,
    ) -> GatedTemplateResult:
        """Interprets gate/variant answers, prunes components, and transforms wire output."""
        pruned_ids: set[str] = set()
        records: list[GateDecisionRecord] = []

        _evaluate_gate_answers(prepared.gates, qid_map, answer_map, pruned_ids, records)
        for group in prepared.variants:
            abstain_reason = _evaluate_variant_group(
                group, qid_map, answer_map, pruned_ids, records
            )
            if abstain_reason is not None:
                return GatedTemplateResult(
                    template_id=prepared.spec.id,
                    decisions=tuple(records),
                    decision_calls=decision_calls,
                    abstained=True,
                    reason=abstain_reason,
                )

        catalog_id = (
            prepared.spec.catalog_id
            if prepared.spec.catalog_id is not None
            else self._catalog_graph.surface_catalog_id
        )
        surviving, final_pruned = _prune_components(
            prepared.spec.components,
            pruned_ids,
            graph=self._catalog_graph,
            surface_catalog_id=catalog_id,
        )
        if not surviving:
            return GatedTemplateResult(
                template_id=prepared.spec.id,
                pruned_component_ids=final_pruned,
                decisions=tuple(records),
                decision_calls=decision_calls,
                abstained=True,
                reason="root component lost a required child after pruning",
            )

        safe_data, truncated = _redact_payload_with_status(
            data_model,
            exclude=exclude,
            mutable_paths=mutable_paths,
            is_secret=self._is_secret,
        )
        if truncated:
            return GatedTemplateResult(
                template_id=prepared.spec.id,
                pruned_component_ids=final_pruned,
                decisions=tuple(records),
                decision_calls=decision_calls,
                abstained=True,
                reason="payload shared-reference redaction budget exhausted",
            )
        if prepared.spec.default_data:
            safe_data = merge_over_defaults(prepared.spec.default_data, safe_data)
        create_surface_op: dict[str, Any] = {"surfaceId": surface_id}
        if catalog_id is not None:
            create_surface_op["catalogId"] = catalog_id
        if prepared.spec.send_data_model:
            create_surface_op["sendDataModel"] = True
        raw_dicts: list[dict[str, Any]] = []
        if (
            renderer_state is not None
            and renderer_state.get_surface(surface_id) is not None
        ):
            raw_dicts.append({
                "version": self._wire_version,
                "deleteSurface": {"surfaceId": surface_id},
            })
        raw_dicts.extend([
            {
                "version": self._wire_version,
                "createSurface": create_surface_op,
            },
            {
                "version": self._wire_version,
                "updateComponents": {
                    "surfaceId": surface_id,
                    "components": surviving,
                },
            },
            {
                "version": self._wire_version,
                "updateDataModel": {
                    "surfaceId": surface_id,
                    "path": "/",
                    "value": safe_data,
                },
            },
        ])
        raw_messages = list(to_message_models(raw_dicts))
        if renderer_state is not None:
            renderer_state.commit(raw_messages)
        else:
            validate_payload(self._transport_catalogs, raw_messages)
        kept_all = tuple(
            str(c["id"]) for c in surviving if isinstance(c.get("id"), str)
        )
        return GatedTemplateResult(
            messages=raw_messages,
            template_id=prepared.spec.id,
            kept_component_ids=kept_all,
            pruned_component_ids=final_pruned,
            decisions=tuple(records),
            decision_calls=decision_calls,
            abstained=False,
            reason="",
        )
