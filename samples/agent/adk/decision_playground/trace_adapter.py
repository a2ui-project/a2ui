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

"""Serializes Wave 1 decision runs into `schemaVersion: 1` inspector traces."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import json
from typing import Any

from a2ui.experimental.decision import (
    DecisionAnswer,
    DecisionQuestion,
    QuestionKind,
)
from a2ui.experimental.decision.synthesizer import (
    DecisionRecord,
    LayoutPlan,
    PlannedBlock,
)
from modes import RenderMode, RenderOutcome
from recording_backend import RecordedBatchCall, flatten_recorded_calls


def _extract_surface_components(
    messages: Sequence[Mapping[str, Any]],
) -> list[Mapping[str, Any]]:
    """Collects component dictionaries from `createSurface` or `updateComponents`."""
    found: list[Mapping[str, Any]] = []
    for msg in messages:
        for key in ("createSurface", "updateComponents"):
            body = msg.get(key)
            if isinstance(body, Mapping) and isinstance(body.get("components"), list):
                found.extend(c for c in body["components"] if isinstance(c, Mapping))
    return found


def _component_type_name(comp: Mapping[str, Any]) -> str:
    """Extracts the component type name from a v1.0 or v0.9 component dictionary."""
    raw = comp.get("component")
    if isinstance(raw, str):
        return raw
    if isinstance(raw, Mapping) and raw:
        return str(next(iter(raw.keys())))
    return ""


def _serialize_planned_block(
    planned: PlannedBlock,
    components: Sequence[Mapping[str, Any]],
    *,
    all_prefixes: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Serializes one `PlannedBlock` for `DecisionOutputStage.layoutPlan.blocks`."""
    base_id = planned.id_prefix or planned.block_id
    prefix = f"{base_id}_"
    longer_sibling_prefixes = tuple(
        p for p in all_prefixes if len(p) > len(prefix) and p.startswith(prefix)
    )
    longer_sibling_bases = frozenset(p[:-1] for p in longer_sibling_prefixes)
    matching = [
        c
        for c in components
        if isinstance(c.get("id"), str)
        and (c["id"] == base_id or c["id"].startswith(prefix))
        and c["id"] not in longer_sibling_bases
        and not c["id"].startswith(longer_sibling_prefixes)
    ]
    comp_name = (
        _component_type_name(matching[0]) if matching else ""
    ) or planned.pattern
    child_ids = [str(c["id"]) for c in matching[1:] if isinstance(c.get("id"), str)]
    pointers = list(planned.bindings.pointers())
    slots = {
        slot_name: list(binding.pointers())
        for slot_name, binding in planned.bindings.slots.items()
        if binding.bound
    }
    knob_summary = ", ".join(f"{k}={v}" for k, v in planned.variant_knobs.items())
    return {
        "blockId": planned.block_id,
        "pattern": planned.pattern,
        "component": comp_name,
        "pointer": ", ".join(pointers),
        "label": knob_summary or planned.block_id,
        "role": planned.block_id,
        "children": child_ids,
        "probability": float(planned.probability),
        "variantKnobs": dict(planned.variant_knobs),
        "slots": slots,
    }


def _serialize_layout_plan(
    plan: LayoutPlan,
    surface_id: str,
    fit_score: float | None,
    messages: Sequence[Mapping[str, Any]],
    *,
    fallback_components: Sequence[Mapping[str, Any]] = (),
) -> dict[str, Any]:
    """Serializes `LayoutPlan` for `DecisionOutputStage.layoutPlan`."""
    components = _extract_surface_components(messages) or list(fallback_components)
    root_comp = next((c for c in components if c.get("id") == "root"), None)
    root_container = (
        _component_type_name(root_comp) if root_comp is not None else ""
    ) or "Column"
    title = str(plan.page.title.literal or plan.page.title.pointer or "")
    summary = str(plan.page.subtitle.literal or plan.page.subtitle.pointer or "")
    effective_fit = float(
        plan.fit_score if plan.fit_score is not None else (fit_score or 0.0)
    )
    all_prefixes = frozenset(f"{b.id_prefix or b.block_id}_" for b in plan.blocks)
    return {
        "surfaceId": surface_id,
        "family": plan.family,
        "archetype": plan.archetype,
        "rootContainer": root_container,
        "title": title,
        "summary": summary,
        "confidence": float(plan.confidence),
        "fitScore": effective_fit,
        "stakes": float(plan.stakes),
        "urgency": float(plan.urgency),
        "actionsAllowed": bool(plan.actions_allowed),
        "blocks": [
            _serialize_planned_block(b, components, all_prefixes=all_prefixes)
            for b in plan.blocks
        ],
    }


def _serialize_decision_record(rec: DecisionRecord) -> dict[str, Any]:
    """Serializes one synthesizer `DecisionRecord` for Stage 3 probability bars."""
    question = rec.question
    is_bool = question.kind is QuestionKind.BOOLEAN
    if rec.answer is not None:
        winner, winner_prob = rec.answer.top()
        ranked = sorted(
            rec.answer.distribution.probabilities.items(),
            key=lambda item: item[1],
            reverse=True,
        )
    else:
        winner, winner_prob = "", 0.0
        ranked = []
    return {
        "questionId": question.id,
        "kind": "boolean" if is_bool else "categorical",
        "winner": winner,
        "winnerProb": round(winner_prob, 4),
        "threshold": round(rec.threshold, 4) if rec.threshold is not None else None,
        "outcome": rec.outcome or ("selected" if not is_bool else "pass"),
        "pruned": rec.outcome == "pruned",
        "probabilities": [
            {"option": opt, "prob": round(prob, 4)} for opt, prob in ranked
        ],
    }


def _wire_format_for_backend(backend_kind: str) -> str:
    """Maps a playground adapter kind to `DecisionInputStage.wireFormat`."""
    mapping = {
        "gemini": "gemini_decisions",
        "systemone": "systemone",
        "jev": "jev",
        "step0": "step0",
    }
    return mapping.get(backend_kind, "in_process")


def _serialize_question(
    question: DecisionQuestion, *, pruned: bool = False
) -> dict[str, Any]:
    """Serializes one `DecisionQuestion` for Stage 2."""
    is_bool = question.kind is QuestionKind.BOOLEAN
    opt_map = dict(zip(question.options, question.option_texts, strict=False))
    return {
        "id": question.id,
        "kind": "boolean" if is_bool else "categorical",
        "prompt": question.prompt,
        "options": [
            {"value": opt, "description": opt_map.get(opt, "")}
            for opt in question.candidates()
            if not is_bool
        ],
        "trueDescription": str(question.context.get("yes", "")),
        "falseDescription": str(question.context.get("no", "")),
        "pruned": pruned,
    }


def _serialize_answer_record(
    question: DecisionQuestion, answer: DecisionAnswer
) -> dict[str, Any]:
    """Serializes one `(question, answer)` pair for Stage 3 probability bars."""
    is_bool = question.kind is QuestionKind.BOOLEAN
    winner, winner_prob = answer.top()
    passed = (winner == "yes" and winner_prob >= 0.5) if is_bool else True
    ranked = sorted(
        answer.distribution.probabilities.items(),
        key=lambda item: item[1],
        reverse=True,
    )
    return {
        "questionId": question.id,
        "kind": "boolean" if is_bool else "categorical",
        "winner": winner,
        "winnerProb": round(winner_prob, 4),
        "threshold": 0.5 if is_bool else None,
        "outcome": ("pass" if passed else "fail") if is_bool else "selected",
        "pruned": False,
        "probabilities": [
            {"option": opt, "prob": round(prob, 4)} for opt, prob in ranked
        ],
    }


def _build_wire_request_preview(
    *,
    backend_kind: str,
    model_id: str,
    wire_format: str,
    calls: Sequence[RecordedBatchCall],
) -> dict[str, Any]:
    """Reconstructs a JSON-serializable wire request summary from recorded batches."""
    return {
        "backendKind": backend_kind,
        "wireFormat": wire_format,
        "model": model_id,
        "batches": [
            {
                "state": call.batch.state,
                "questionCount": len(call.batch.questions),
                "questions": [_serialize_question(q) for q in call.batch.questions],
            }
            for call in calls
        ],
    }


def _build_decision_stages(
    outcome: RenderOutcome,
    calls: Sequence[RecordedBatchCall],
    *,
    backend_kind: str,
    model_id: str,
    endpoint_url: str | None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None, float | None, int | None]:
    """Builds Stage 2 (`decisionInput`) and Stage 3 (`decisionOutput`) dicts."""
    if not calls and not outcome.cache_hit and outcome.layout_plan is None:
        return None, None, None, None
    questions, answers, total_ms, state_text = flatten_recorded_calls(calls)
    answer_by_id = {ans.question_id: ans for ans in answers}
    pruned_ids: set[str] = set()
    if outcome.decision_trace:
        records = [_serialize_decision_record(rec) for rec in outcome.decision_trace]
        trace_ids = {rec.question.id for rec in outcome.decision_trace}
        pruned_ids = {q.id for q in questions if q.id not in trace_ids} | {
            rec.question.id for rec in outcome.decision_trace if rec.outcome == "pruned"
        }
    else:
        records = [
            _serialize_answer_record(q, answer_by_id[q.id])
            for q in questions
            if q.id in answer_by_id
        ]
    wire_format = _wire_format_for_backend(backend_kind)
    layout_plan_dict = (
        _serialize_layout_plan(
            outcome.layout_plan,
            outcome.surface_id,
            outcome.fit_score,
            outcome.messages,
            fallback_components=outcome.surface_components,
        )
        if outcome.layout_plan is not None
        else None
    )
    decision_input = {
        "backendKind": backend_kind,
        "modelId": model_id,
        "endpointUrl": endpoint_url,
        "wireFormat": wire_format,
        "decisionCalls": len(calls),
        "cacheHit": outcome.cache_hit,
        "shapeSignature": outcome.shape_signature,
        "contextJson": state_text,
        "questionCount": len(questions),
        "questions": [
            _serialize_question(q, pruned=q.id in pruned_ids) for q in questions
        ],
        "wireRequest": (
            _build_wire_request_preview(
                backend_kind=backend_kind,
                model_id=model_id,
                wire_format=wire_format,
                calls=calls,
            )
            if calls
            else None
        ),
    }
    decision_output = {
        "stage": outcome.stage,
        "confidence": round(outcome.confidence, 4),
        "fitScore": (
            round(outcome.fit_score, 4) if outcome.fit_score is not None else None
        ),
        "selectedTemplateId": outcome.selected_template_id,
        "fallbackSource": outcome.fallback_source,
        "fallbackReason": outcome.fallback_reason,
        "operation": outcome.operation,
        "records": records,
        "layoutPlan": layout_plan_dict,
        "rawAnswers": [
            {
                "id": ans.question_id,
                "kind": (
                    "boolean"
                    if ans.question_id
                    in {q.id for q in questions if q.kind is QuestionKind.BOOLEAN}
                    else "categorical"
                ),
                "probabilities": dict(ans.distribution.probabilities),
            }
            for ans in answers
        ],
    }
    return decision_input, decision_output, round(total_ms, 2), len(calls)


def _message_kinds(messages: Sequence[Mapping[str, Any]]) -> list[str]:
    """Extracts top-level A2UI message operation names from wire dicts."""
    kinds: list[str] = []
    for msg in messages:
        for key in msg:
            if key != "version":
                kinds.append(key)
    return kinds


def build_candidate_trace(
    outcome: RenderOutcome,
    calls: Sequence[RecordedBatchCall],
    *,
    backend_kind: str,
    model_id: str,
    endpoint_url: str | None = None,
) -> dict[str, Any]:
    """Builds one `CandidateTrace` entry matching `types/inspector.ts`."""
    decision_input, decision_output, decision_ms, decision_calls = (
        _build_decision_stages(
            outcome,
            calls,
            backend_kind=backend_kind,
            model_id=model_id,
            endpoint_url=endpoint_url,
        )
    )
    msg_list = [dict(m) for m in outcome.messages]
    llm_stage2 = (
        {
            "promptPreview": outcome.llm_prompt_preview,
            "rawReply": outcome.llm_raw_reply,
            "retries": outcome.llm_retries,
        }
        if outcome.llm_prompt_preview is not None
        else None
    )
    return {
        "mode": outcome.mode.value,
        "surfaceId": outcome.surface_id,
        "ok": outcome.ok,
        "error": outcome.error,
        "metrics": {
            "backend": backend_kind if (calls or outcome.cache_hit) else "llm",
            "modelId": model_id if (calls or outcome.cache_hit) else None,
            "llmCalls": outcome.llm_calls,
            "totalLatencyMs": round(outcome.total_latency_ms, 2),
            "decisionLatencyMs": decision_ms,
            "decisionCalls": decision_calls,
            "promptTokens": outcome.prompt_tokens,
            "outputTokens": outcome.output_tokens,
            "cacheHit": outcome.cache_hit,
        },
        "decisionInput": decision_input,
        "decisionOutput": decision_output,
        "llmStage2": llm_stage2,
        "wireOutput": {
            "surfaceId": outcome.surface_id,
            "operation": outcome.operation,
            "messageCount": len(msg_list),
            "messageKinds": _message_kinds(msg_list),
            "messages": msg_list,
            "decompiledExpress": outcome.decompiled_express,
        },
    }


def build_turn_trace(
    *,
    turn: int,
    query: str,
    active_mode: RenderMode,
    compare: bool,
    stage1_source: str,
    tool_name: str | None,
    payload: Any,
    candidates: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Builds a top-level `schemaVersion: 1` `PlaygroundTurnTrace` payload."""
    raw_text = (
        json.dumps(payload, indent=2, default=str) if payload is not None else query
    )
    return {
        "schemaVersion": 1,
        "turn": turn,
        "query": query,
        "compare": compare,
        "activeMode": active_mode.value,
        "stage1": {
            "source": stage1_source,
            "model": None,
            "llmCalls": 0,
            "latencyMs": 0.0,
            "promptTokens": 0,
            "outputTokens": 0,
            "rawText": raw_text,
            "toolName": tool_name,
            "toolArgs": None,
            "block": {
                "intent": query,
                "payload": payload,
                "surfaceId": "main",
                "title": None,
                "summary": None,
                "layout": None,
                "region": None,
                "operation": None,
                "mutablePaths": [],
                "actions": [],
            },
            "error": None,
        },
        "candidates": [dict(c) for c in candidates],
    }
