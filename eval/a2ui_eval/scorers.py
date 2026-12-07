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

"""Scorers for A2UI evaluation.

Scoring runs in three separate stages, in the order the scorers are listed on the
task:

1. `stage1_schema_scorer` compiles and validates the payload with the Python
   Agent SDK (or enforces plain-text replies on `expect_no_ui` samples) and
   records `state.metadata["a2ui_stage1_passed"]` plus Stage 1 failure taxonomy
   and one-shot telemetry.
2. `stage2_assertions_scorer` checks the dataset's deterministic `assertions`
   against the compiled messages and records `state.metadata["a2ui_stage12_passed"]`.
3. `stage3_rubric_judge` evaluates atomic binary `rubric_criteria` with an LLM
   judge (`1.0` / `0.0` / `NOANSWER`), gated on Stage 1 and 2 unless
   `score_all=True`.

Legacy `a2ui_scorer` and `measured_model_graded_qa` are retained for backward
compatibility.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
import json
import re
import time
from typing import Any, Literal

from inspect_ai.model import (
    ChatMessageAssistant,
    ChatMessageSystem,
    ChatMessageUser,
    ModelUsage,
    get_model,
)
from inspect_ai.model._model import sample_model_usage
from inspect_ai.scorer import (
    NOANSWER,
    Score,
    Scorer,
    Target,
    accuracy,
    model_graded_qa,
    scorer,
    stderr,
)
from inspect_ai.solver import TaskState

from .runner import (
    DEFAULT_PARSE_TIMEOUT_SEC,
    RunnerOptions,
    Stage2Assertions,
    parse_and_validate,
    runner_options_from_metadata,
)
from .shared.utils import GIT_ROOT

__all__ = [
    "GRADER_VERSION",
    "PayloadFacts",
    "STAGE12_PASSED_KEY",
    "STAGE1_PASSED_KEY",
    "STAGE2_PASSED_KEY",
    "SUBAGENT_TOOL_CALLED_KEY",
    "a2ui_scorer",
    "collect_payload_facts",
    "evaluate_stage2_assertions",
    "measured_model_graded_qa",
    "stage1_schema_scorer",
    "stage2_assertions_scorer",
    "stage3_rubric_judge",
]

GRADER_VERSION = "2.0"
"""Version identifier stamped onto Stage 3 judge metadata."""

STAGE1_PASSED_KEY = "a2ui_stage1_passed"
STAGE2_PASSED_KEY = "a2ui_stage2_passed"
STAGE12_PASSED_KEY = "a2ui_stage12_passed"
SUBAGENT_TOOL_CALLED_KEY = "subagent_tool_called"
"""Metadata keys shared across solver and staged scorers."""

_SENTINEL_BLOCK_RE = re.compile(r"<a2ui(?:-json)?\b[^>]*>", re.IGNORECASE)
_WHITESPACE_RE = re.compile(r"\s+")
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL | re.IGNORECASE)

_JUDGE_SKIPPED_AFTER_FAILURE = "Skipped LLM judge because Stage 1/2 validation failed."
_JUDGE_SKIPPED_NO_JUDGE = "Skipped LLM judge (--no-judge mode); Stage 1/2 passed."

BINARY_RUBRIC_SYSTEM_PROMPT = """You are an impartial UI evaluation judge for A2UI payloads.
Evaluate the assistant's output against every binary criterion in the checklist.

Rules:
1. Evaluate semantic outcome, not exact widget names, component IDs, or JSON Pointer paths, unless a criterion explicitly demands them.
2. Accept minor wording, capitalization, or formatting differences that preserve meaning.
3. Accept either Markdown headings or catalog heading variants, and either arrays or object maps for collections.
4. For each criterion, write concise reasoning BEFORE deciding `pass` (true or false).
5. Reply with valid JSON ONLY matching this exact schema:
{"criteria": [{"id": "<criterion id>", "reasoning": "<brief justification>", "pass": true}], "overall_pass": true}
Set `overall_pass` to true if and only if EVERY criterion has `"pass": true`."""


@dataclass
class PayloadFacts:
    """Names found in a compiled payload, checked against Stage 2 assertions.

    Attributes:
        component_types: Component names rendered in the payload.
        bound_paths: Data model paths bound or written by the payload.
        action_names: Action event or function call names in the payload.
        message_types: Top-level message types present in the payload.
        catalog_ids: Catalog identifiers referenced by the payload.
    """

    component_types: set[str] = field(default_factory=set)
    bound_paths: set[str] = field(default_factory=set)
    action_names: set[str] = field(default_factory=set)
    message_types: set[str] = field(default_factory=set)
    catalog_ids: set[str] = field(default_factory=set)
    data_values: list[str] = field(default_factory=list)


_PayloadFacts = PayloadFacts


def _collect_dict_facts(node: Mapping[str, Any], facts: _PayloadFacts) -> None:
    """Records the facts carried directly by one JSON object."""
    component = node.get("component")
    if isinstance(component, str):
        facts.component_types.add(component)
    elif isinstance(component, Mapping):
        # v0.8 shape: {"component": {"Button": {...}}}
        facts.component_types.update(str(k) for k in component)
    catalog_id = node.get("catalogId")
    if isinstance(catalog_id, str):
        facts.catalog_ids.add(catalog_id)
    for key in ("path", "@path"):
        path = node.get(key)
        if isinstance(path, str):
            facts.bound_paths.add(path)
    # Data written by the payload counts as bound: the `updateDataModel` path
    # and every nested key under it, and (v1.0) every key of the inline
    # `createSurface.dataModel`, which is where Express compiles `$/x = ...`.
    update = node.get("updateDataModel")
    if isinstance(update, Mapping):
        path_val = update.get("path") if isinstance(update.get("path"), str) else ""
        facts.bound_paths.update(_written_paths(path_val, update.get("value")))
        _collect_scalar_values(update.get("value"), facts.data_values)
    create = node.get("createSurface")
    if isinstance(create, Mapping):
        facts.bound_paths.update(_written_paths("", create.get("dataModel")))
        _collect_scalar_values(create.get("dataModel"), facts.data_values)
    for text_key in (
        "text",
        "content",
        "label",
        "caption",
        "title",
        "placeholder",
        "description",
        "value",
    ):
        val = node.get(text_key)
        if isinstance(val, (str, int, float, bool)):
            facts.data_values.append(str(val))
    _collect_action_names(node, facts)


def _collect_scalar_values(value: Any, out: list[str]) -> None:
    """Flattens scalar values inside a dataModel or updateDataModel payload."""
    if value is None:
        return
    if isinstance(value, (str, int, float, bool)):
        out.append(str(value))
        return
    if isinstance(value, Mapping):
        for child in value.values():
            _collect_scalar_values(child, out)
        return
    if isinstance(value, list):
        for item in value:
            _collect_scalar_values(item, out)


def _written_paths(prefix: str, value: Any) -> set[str]:
    """Returns `prefix` plus the path of every nested object key in `value`."""
    paths = {prefix} if prefix else set()
    if isinstance(value, Mapping):
        base = prefix.rstrip("/")
        for key, child in value.items():
            paths |= _written_paths(f"{base}/{key}", child)
    return paths


def _collect_action_names(node: Mapping[str, Any], facts: _PayloadFacts) -> None:
    """Records action names in their `event`, `functionCall` and `@call` forms."""
    event = node.get("event")
    if isinstance(event, Mapping) and isinstance(event.get("name"), str):
        facts.action_names.add(event["name"])
    function_call = node.get("functionCall")
    if isinstance(function_call, Mapping) and isinstance(
        function_call.get("call"), str
    ):
        facts.action_names.add(function_call["call"])
    at_call = node.get("@call")
    if isinstance(at_call, str):
        facts.action_names.add(at_call)


def _walk_payload(value: Any, facts: _PayloadFacts) -> None:
    """Recursively collects facts from nested objects, lists and JSON strings."""
    if isinstance(value, list):
        for item in value:
            _walk_payload(item, facts)
        return
    if isinstance(value, str):
        # Some formats keep a binding as a JSON string, e.g. '{"path": "/x"}'.
        if value.lstrip().startswith("{"):
            try:
                _walk_payload(json.loads(value), facts)
            except ValueError:
                pass
        return
    if isinstance(value, Mapping):
        _walk_mapping(value, facts)


def _walk_mapping(node: Mapping[str, Any], facts: _PayloadFacts) -> None:
    """Collects the facts of one object and recurses into its children.

    `updateDataModel.value` and `createSurface.dataModel` hold user data, not
    A2UI structure, so a data key that happens to be named `event`, `path` or
    `component` must not register as an action, binding or component.
    """
    _collect_dict_facts(node, facts)
    for key, child in node.items():
        if key == "updateDataModel" and isinstance(child, Mapping):
            child = {k: v for k, v in child.items() if k != "value"}
        elif key == "createSurface" and isinstance(child, Mapping):
            child = {k: v for k, v in child.items() if k != "dataModel"}
        _walk_payload(child, facts)


def collect_payload_facts(
    messages: Iterable[Mapping[str, Any]],
) -> PayloadFacts:
    """Collects component types, bindings, actions, message types and catalogs.

    The top-level keys of each message other than `version` are its message
    types (`createSurface`, `updateComponents`, `updateDataModel`,
    `deleteSurface`, ...). Everything else is found by walking the message
    tree, so inline children and v0.8/v0.9.1/v1.0 shapes are all covered.

    Args:
        messages: Compiled A2UI message dictionaries to inspect.

    Returns:
        A `PayloadFacts` instance containing the extracted sets.
    """
    facts = PayloadFacts()
    for message in messages:
        if not isinstance(message, Mapping):
            continue
        facts.message_types.update(k for k in message if k != "version")
        _walk_payload(message, facts)
    return facts


_collect_payload_facts = collect_payload_facts


def _check_assertion_set(
    label: str,
    expected: Iterable[str],
    actual: set[str],
    mode: Literal["required", "forbidden", "only"],
) -> str | None:
    """Compares one assertion field with the payload and describes a failure.

    Args:
        label: Plural noun for messages, e.g. "components".
        expected: The names listed by the assertion field.
        actual: The names found in the payload.
        mode: "required" fails on expected names that are absent, "forbidden"
            fails on expected names that are present, and "only" fails on
            found names that the assertion does not list.

    Returns:
        A human-readable failure, or None when the field is satisfied.
    """
    expected_set = set(expected)
    if not expected_set:
        return None
    if mode == "required":
        missing = expected_set - actual
        return f"Missing required {label}: {_fmt(missing)}" if missing else None
    if mode == "forbidden":
        present = expected_set & actual
        return f"Forbidden {label} present: {_fmt(present)}" if present else None
    unexpected = actual - expected_set
    if unexpected:
        return f"Unexpected {label}: {_fmt(unexpected)} (allowed: {_fmt(expected_set)})"
    return None


def _fmt(names: Iterable[str]) -> str:
    return ", ".join(sorted(names))


def _normalize_text(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", text).strip().lower()


_CURRENCY_COMMA_RE = re.compile(
    r"[$€£¥₹₩,]|\b(?:chf|usd|eur|gbp|r\$)\s*", re.IGNORECASE
)


def _normalize_numeric_token(text: str) -> str:
    return _normalize_text(_CURRENCY_COMMA_RE.sub("", text))


def _check_semantic_predicates(
    checks: Stage2Assertions, facts: PayloadFacts
) -> list[str]:
    """Checks format-agnostic Stage 2 predicates against extracted facts."""
    failures: list[str] = []
    for group in checks.requires_any_component:
        if not (set(group) & facts.component_types):
            failures.append(f"Missing any component from group: {_fmt(group)}")
    if checks.requires_action and not facts.action_names:
        failures.append("Missing required action: expected at least one action")
    if checks.required_data_values:
        corpus = "\n".join(_normalize_text(v) for v in facts.data_values)
        numeric_corpus = "\n".join(
            _normalize_numeric_token(v) for v in facts.data_values
        )
        missing = []
        for expected in checks.required_data_values:
            norm_exp = _normalize_text(expected)
            if norm_exp in corpus:
                continue
            num_exp = _normalize_numeric_token(expected)
            if num_exp and num_exp != norm_exp and num_exp in numeric_corpus:
                continue
            missing.append(expected)
        if missing:
            failures.append(f"Missing required data values: {_fmt(missing)}")
    return failures


def evaluate_stage2_assertions(
    messages: list[dict[str, Any]],
    assertions: Mapping[str, Any] | Stage2Assertions,
) -> list[str]:
    """Checks compiled A2UI messages against a sample's Stage 2 assertions.

    Args:
        messages: The compiled A2UI JSON messages (v0.9.1 or v1.0 shapes).
        assertions: A dataset `assertions` block or parsed `Stage2Assertions`.

    Returns:
        One human-readable string per failed assertion field; an empty list
        means every assertion passed (or none were given).
    """
    checks = (
        assertions
        if isinstance(assertions, Stage2Assertions)
        else Stage2Assertions.from_mapping(assertions)
    )
    if checks.is_empty:
        return []
    facts = _collect_payload_facts(messages)
    results = [
        _check_assertion_set(
            "components",
            checks.required_components,
            facts.component_types,
            "required",
        ),
        _check_assertion_set(
            "components",
            checks.forbidden_components,
            facts.component_types,
            "forbidden",
        ),
        _check_assertion_set(
            "bindings", checks.required_bindings, facts.bound_paths, "required"
        ),
        _check_assertion_set(
            "actions", checks.required_actions, facts.action_names, "required"
        ),
        _check_assertion_set(
            "message types", checks.message_types, facts.message_types, "only"
        ),
        _check_assertion_set(
            "catalog ids", checks.catalog_ids, facts.catalog_ids, "required"
        ),
    ]
    failures = [failure for failure in results if failure]
    failures.extend(_check_semantic_predicates(checks, facts))
    return failures


async def _compiled_answer_or_none(
    version: str,
    resolved_catalog_path: str,
    completion: str,
    options: RunnerOptions | None = None,
) -> str | None:
    """Parses a completion without validation and returns its JSON messages.

    Used after a failed validation so that the score's answer shows the
    compiled messages that failed, rather than the raw completion.
    """
    try:
        res_dict = await asyncio.to_thread(
            parse_and_validate,
            "direct_json",
            version,
            resolved_catalog_path,
            "main",
            completion,
            DEFAULT_PARSE_TIMEOUT_SEC,
            True,
            validate=False,
            options=options,
        )
    except Exception:  # pylint: disable=broad-exception-caught
        return None
    compiled_jsons = res_dict.get("compiled_jsons")
    return json.dumps(compiled_jsons, indent=2) if compiled_jsons else None


async def _stage1_messages(
    state: TaskState,
    answer_text: str,
    resolved_catalog_path: str,
    version: str,
) -> list[dict[str, Any]] | Score:
    """Runs Stage 1 and returns the compiled messages, or the failing Score.

    Reuses `state.metadata["compiled_messages"]` when a solver already
    validated the payload, so the runner is not called twice.
    """
    compiled = state.metadata.get("compiled_messages")
    if compiled:
        return list(compiled)
    options = runner_options_from_metadata(state.metadata, resolved_catalog_path)
    try:
        res_dict = await asyncio.to_thread(
            parse_and_validate,
            "direct_json",
            version,
            resolved_catalog_path,
            "main",
            answer_text,
            DEFAULT_PARSE_TIMEOUT_SEC,
            True,
            options=options,
        )
        messages = list(res_dict["compiled_jsons"])
        state.metadata["compiled_messages"] = messages
        return messages
    except Exception as e:  # pylint: disable=broad-exception-caught
        # A timeout would only repeat itself, so skip the parse-only retry.
        compiled_answer = (
            None
            if isinstance(e, TimeoutError)
            else await _compiled_answer_or_none(
                version, resolved_catalog_path, answer_text, options
            )
        )
        return _stage12_score(
            state, 0.0, answer=compiled_answer or answer_text, explanation=str(e)
        )


def _stage12_score(state: TaskState, value: float, **kwargs: Any) -> Score:
    """Builds the Stage 1/2 score and records its verdict for the judge."""
    state.metadata[STAGE12_PASSED_KEY] = value == 1.0
    return Score(value=value, **kwargs)


def _solver_failure_score(state: TaskState) -> Score | None:
    """Returns the failing Score when the solver produced no usable output."""
    if not state.output:
        return _stage12_score(
            state,
            0.0,
            explanation="No model output (generation failed or was interrupted)",
        )
    answer_text = state.output.completion or ""
    if answer_text.strip().startswith("Compilation/validation failed:"):
        # Keep the full (possibly multi-line) error, but drop the raw model
        # output and any traceback appended by the solver.
        head = (
            answer_text.strip()
            .split("\nRaw output:", 1)[0]
            .split("\nTraceback (most recent call last):", 1)[0]
        )
        detail = head.removeprefix("Compilation/validation failed:").strip()
        explanation = (
            f"Compilation/validation failed: {detail}"
            if detail
            else "Compilation/validation failed:"
        )
        return _stage12_score(
            state,
            0.0,
            answer=answer_text,
            explanation=explanation,
        )
    return None


def classify_stage1_failure(error_text: str, *, expect_no_ui: bool = False) -> str:
    """Classifies a Stage 1 failure into syntax, schema, graph, or lifecycle."""
    if expect_no_ui:
        return "lifecycle"
    low = (error_text or "").lower()
    if any(
        tok in low
        for tok in (
            "invalid a2ui message payload",
            "field required",
            "extra inputs are not permitted",
            "unrecognized component",
            "unrecognized function",
            "unknown component",
            "is not a valid property",
            "validation failed for component",
            "is not valid under any of the given schemas",
            "additional properties",
            "required property",
            "is not of type",
            "catalog_id",
            "catalog id",
        )
    ):
        return "schema"
    if "component with id" in low and "already exists" in low:
        return "graph"
    if any(
        tok in low
        for tok in (
            "already exists",
            "which does not exist",
            "non-existent surface",
            "nonexistent surface",
            "unknown surface",
            "surface not found",
            "surface lifecycle",
            "no beginrendering",
            "expected no ui",
            "disallowed message",
            "allowed_messages",
            "not in allowed_messages",
        )
    ):
        return "lifecycle"
    if any(
        tok in low
        for tok in (
            "duplicate id",
            "duplicate component",
            "missing root",
            "no root",
            "not reachable",
            "self-reference",
            "recursion limit",
            "dangling",
            "cycle",
            "circular",
            "unreferenced",
            "orphan",
            "child id",
            "unknown child",
        )
    ):
        return "graph"
    if any(
        tok in low
        for tok in (
            "schema",
            "catalog",
            "validation error",
            "invalid property",
            "not allowed",
        )
    ):
        return "schema"
    return "syntax"


def _attach_stage1_failure_metadata(
    state: TaskState, score_obj: Score, *, expect_no_ui: bool = False
) -> Score:
    category = classify_stage1_failure(
        score_obj.explanation or "", expect_no_ui=expect_no_ui
    )
    state.metadata["stage1_failure_category"] = category
    state.metadata["one_shot_pass"] = False
    state.metadata["compile_status"] = "failed"
    meta = dict(score_obj.metadata or {})
    meta["stage1_failure_category"] = category
    meta["one_shot_pass"] = False
    return Score(
        value=score_obj.value,
        answer=score_obj.answer,
        explanation=score_obj.explanation,
        metadata=meta,
    )


@scorer(metrics=[accuracy(), stderr()])
def stage1_schema_scorer(version: str) -> Scorer:
    """Stage 1 scorer: validates A2UI wire schema/topology or expect_no_ui.

    Records `state.metadata["a2ui_stage1_passed"]`, `stage1_failure_category`,
    `one_shot_pass`, and persists `state.metadata["compiled_messages"]` on
    fallback parses so Stage 2 always receives compiled messages.
    """

    async def score(
        state: TaskState, target: Target
    ) -> Score:  # pylint: disable=unused-argument
        assertions = Stage2Assertions.from_mapping(state.metadata.get("assertions"))
        if assertions.expect_no_ui:
            return _score_expect_no_ui(state)

        early = _solver_failure_score(state)
        if early is not None:
            state.metadata[STAGE1_PASSED_KEY] = False
            return _attach_stage1_failure_metadata(state, early)

        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        answer_text = state.output.completion or ""
        messages = await _stage1_messages(
            state, answer_text, resolved_catalog_path, version
        )
        if isinstance(messages, Score):
            state.metadata[STAGE1_PASSED_KEY] = False
            return _attach_stage1_failure_metadata(state, messages)
        state.metadata[STAGE1_PASSED_KEY] = True
        first_valid = state.metadata.get("first_attempt_valid")
        if first_valid is None:
            first_valid = state.metadata.get("subagent_pass_at_1", True)
        one_shot = bool(first_valid)
        state.metadata["one_shot_pass"] = one_shot
        return Score(
            value=1.0,
            answer=json.dumps(messages, indent=2),
            explanation="Valid A2UI payload",
            metadata={"one_shot_pass": one_shot},
        )

    return score


def _score_expect_no_ui(state: TaskState) -> Score:
    """Scores Stage 1 for negative samples expecting zero A2UI output."""
    if not state.output:
        state.metadata[STAGE1_PASSED_KEY] = False
        state.metadata[STAGE12_PASSED_KEY] = False
        return _attach_stage1_failure_metadata(
            state,
            Score(
                value=0.0,
                explanation="No model output (generation failed or was interrupted)",
            ),
            expect_no_ui=True,
        )
    completion = state.output.completion or ""
    if state.metadata.get(SUBAGENT_TOOL_CALLED_KEY):
        state.metadata[STAGE1_PASSED_KEY] = False
        state.metadata[STAGE12_PASSED_KEY] = False
        return _attach_stage1_failure_metadata(
            state,
            Score(
                value=0.0,
                answer=completion,
                explanation="Expected no UI, but a2ui_specialist tool was invoked.",
            ),
            expect_no_ui=True,
        )
    if _SENTINEL_BLOCK_RE.search(completion):
        state.metadata[STAGE1_PASSED_KEY] = False
        state.metadata[STAGE12_PASSED_KEY] = False
        return _attach_stage1_failure_metadata(
            state,
            Score(
                value=0.0,
                answer=completion,
                explanation="Expected no UI, but completion contained an A2UI block.",
            ),
            expect_no_ui=True,
        )
    state.metadata[STAGE1_PASSED_KEY] = True
    one_shot = bool(state.metadata.get("first_attempt_valid", True))
    state.metadata["one_shot_pass"] = one_shot
    return Score(
        value=1.0,
        answer=completion,
        explanation="No A2UI block emitted (expect_no_ui passed).",
        metadata={"one_shot_pass": one_shot},
    )


@scorer(metrics=[accuracy(), stderr()])
def stage2_assertions_scorer() -> Scorer:
    """Stage 2 scorer: evaluates deterministic strict and semantic assertions."""

    async def score(
        state: TaskState, target: Target
    ) -> Score:  # pylint: disable=unused-argument
        if state.metadata.get(STAGE1_PASSED_KEY) is False:
            state.metadata[STAGE2_PASSED_KEY] = False
            state.metadata[STAGE12_PASSED_KEY] = False
            return Score(
                value=0.0,
                explanation="Skipped Stage 2 assertions because Stage 1 failed.",
            )
        raw_assertions = state.metadata.get("assertions")
        checks = Stage2Assertions.from_mapping(raw_assertions)
        if checks.expect_no_ui:
            state.metadata[STAGE2_PASSED_KEY] = True
            state.metadata[STAGE12_PASSED_KEY] = True
            return Score(
                value=1.0,
                explanation="Stage 2 skipped (expect_no_ui passed Stage 1).",
            )
        messages = state.metadata.get("compiled_messages") or []
        failures = (
            evaluate_stage2_assertions(messages, checks) if raw_assertions else []
        )
        if failures:
            state.metadata[STAGE2_PASSED_KEY] = False
            state.metadata[STAGE12_PASSED_KEY] = False
            return Score(
                value=0.0,
                answer=json.dumps(messages, indent=2),
                explanation="Stage 2 assertions failed:\n"
                + "\n".join(f"- {f}" for f in failures),
            )
        state.metadata[STAGE2_PASSED_KEY] = True
        state.metadata[STAGE12_PASSED_KEY] = True
        return Score(
            value=1.0,
            answer=json.dumps(messages, indent=2) if messages else "",
            explanation="Stage 2 assertions passed"
            if raw_assertions
            else "No Stage 2 assertions configured",
        )

    return score


def _build_rubric_criteria(state: TaskState, target: Target) -> list[dict[str, str]]:
    """Returns atomic binary checklist criteria for a sample."""
    raw = state.metadata.get("rubric_criteria") or []
    criteria = [
        {"id": str(c["id"]), "check": str(c["check"])}
        for c in raw
        if isinstance(c, Mapping) and c.get("id") and c.get("check")
    ]
    if criteria:
        return criteria
    return [{"id": "target_intent", "check": target.text}]


def _parse_judge_json(
    raw_text: str, expected_ids: set[str] | None = None
) -> dict[str, Any] | None:
    """Parses structured JSON from a Stage 3 judge completion."""
    text = raw_text.strip()
    try:
        parsed = json.loads(text)
    except ValueError:
        fence = _JSON_FENCE_RE.search(text)
        if not fence:
            return None
        try:
            parsed = json.loads(fence.group(1).strip())
        except ValueError:
            return None
    if not isinstance(parsed, dict) or not isinstance(parsed.get("criteria"), list):
        return None
    items = parsed["criteria"]
    if not items:
        return None
    if not all(
        isinstance(item, dict) and isinstance(item.get("pass"), bool) for item in items
    ):
        return None
    if expected_ids:
        seen_ids = {str(item.get("id")) for item in items if item.get("id") is not None}
        if not expected_ids.issubset(seen_ids):
            return None
    return parsed


def _format_judge_prompt(state: TaskState, criteria: list[dict[str, str]]) -> str:
    """Builds the Stage 3 binary checklist user prompt."""
    compiled = state.metadata.get("compiled_messages")
    submission = (
        json.dumps(compiled, indent=2)
        if compiled
        else (state.output.completion if state.output else "")
    )
    criteria_lines = "\n".join(f"- [{c['id']}] {c['check']}" for c in criteria)
    return (
        f"## User Request\n{state.input_text}\n\n"
        f"## Submitted Output\n{submission}\n\n"
        f"## Binary Checklist Criteria\n{criteria_lines}\n\n"
        "Return JSON only."
    )


@scorer(metrics=[accuracy(), stderr()])
def stage3_rubric_judge(
    model: str | None = None,
    instructions: str | None = None,
    no_judge: bool = False,
    grader_version: str = GRADER_VERSION,
    score_all: bool = False,
) -> Scorer:
    """Stage 3 scorer: atomic binary checklist judge with NOANSWER fallback."""
    system_prompt = instructions or BINARY_RUBRIC_SYSTEM_PROMPT

    async def score(state: TaskState, target: Target) -> Score:
        stage12_failed = state.metadata.get(STAGE12_PASSED_KEY) is False
        if stage12_failed and (not score_all or no_judge):
            return Score(
                value=0.0,
                explanation=_JUDGE_SKIPPED_AFTER_FAILURE,
                metadata={"grader_version": grader_version},
            )
        if no_judge:
            return Score(
                value=1.0,
                explanation=_JUDGE_SKIPPED_NO_JUDGE,
                metadata={"judge_skipped": True, "grader_version": grader_version},
            )

        criteria = _build_rubric_criteria(state, target)
        user_prompt = _format_judge_prompt(state, criteria)
        judge_model = get_model(model)

        start_time = time.time()
        before_total_input, before_cached, before_output = _usage_totals(model)

        messages = [
            ChatMessageSystem(content=system_prompt),
            ChatMessageUser(content=user_prompt),
        ]
        parsed: dict[str, Any] | None = None
        last_completion = ""
        expected_ids = {c["id"] for c in criteria}
        for attempt in range(2):
            response = await judge_model.generate(messages)
            last_completion = response.completion or ""
            parsed = _parse_judge_json(last_completion, expected_ids=expected_ids)
            if parsed is not None:
                break
            if attempt == 0:
                messages.append(ChatMessageAssistant(content=last_completion))
                messages.append(
                    ChatMessageUser(
                        content=(
                            "Your previous reply was not valid JSON matching the"
                            " required schema. Reply with valid JSON only."
                        )
                    )
                )

        duration = time.time() - start_time
        after_total_input, after_cached, after_output = _usage_totals(model)
        state.metadata["evaluation_duration_seconds"] = duration
        state.metadata["evaluation_input_tokens"] = (
            after_total_input - before_total_input
        )
        state.metadata["evaluation_output_tokens"] = after_output - before_output
        state.metadata["evaluation_cached_tokens"] = after_cached - before_cached
        state.metadata["grader_version"] = grader_version

        if parsed is None:
            return Score(
                value=NOANSWER,
                explanation=(
                    "Judge returned malformed JSON after retry:"
                    f" {last_completion[:300]}"
                ),
                metadata={"judge_parse_error": True, "grader_version": grader_version},
            )

        criteria_results = parsed["criteria"]
        overall_pass = bool(criteria_results) and all(
            bool(c["pass"]) for c in criteria_results
        )
        explanation = "\n".join(
            f"[{'PASS' if c['pass'] else 'FAIL'}] {c.get('id', '?')}:"
            f" {c.get('reasoning', '')}"
            for c in criteria_results
        )
        return Score(
            value=1.0 if overall_pass else 0.0,
            explanation=explanation,
            metadata={
                "grader_version": grader_version,
                "criteria_results": criteria_results,
            },
        )

    return score


@scorer(metrics=[accuracy(), stderr()])
def a2ui_scorer(version: str) -> Scorer:
    """Scorer for A2UI evaluation using the Python Agent SDK.

    Stage 1 compiles and validates the `<a2ui-json>` payload with the Python
    runner, unless a solver already did so and left the result in
    `state.metadata["compiled_messages"]`. Stage 2 then checks the sample's
    `assertions` against the compiled messages. The verdict is stored in
    `state.metadata["a2ui_stage12_passed"]` so the judge scorer can skip
    payloads that already failed.

    Args:
        version: The schema version to load (e.g. '0.9.1' or '1.0').

    Returns:
        An Inspect Scorer that validates the response against the schema and integrity rules.
    """

    async def score(
        state: TaskState, target: Target
    ) -> Score:  # pylint: disable=unused-argument
        early = _solver_failure_score(state)
        if early is not None:
            return early

        resolved_catalog_path = str(GIT_ROOT / state.metadata["catalog"])
        answer_text = state.output.completion or ""
        messages = await _stage1_messages(
            state, answer_text, resolved_catalog_path, version
        )
        if isinstance(messages, Score):
            return messages
        answer = json.dumps(messages, indent=2)

        assertions = state.metadata.get("assertions")
        failures = (
            evaluate_stage2_assertions(messages, assertions) if assertions else []
        )
        if failures:
            return _stage12_score(
                state,
                0.0,
                answer=answer,
                explanation="Stage 2 assertions failed:\n"
                + "\n".join(f"- {f}" for f in failures),
            )
        explanation = "Valid A2UI payload"
        if assertions:
            explanation += "; Stage 2 assertions passed"
        return _stage12_score(state, 1.0, answer=answer, explanation=explanation)

    return score


def _usage_totals(model: str | None) -> tuple[int, int, int]:
    """Returns (total input, cached input, output) tokens used so far.

    Counts the named model, or every model in the sample when `model` is None
    (the judge then runs on the eval's default model).
    """
    usage = sample_model_usage()
    selected: list[ModelUsage] = (
        list(usage.values()) if model is None else [u for u in [usage.get(model)] if u]
    )
    cached = sum(
        (u.input_tokens_cache_read or 0) + (u.input_tokens_cache_write or 0)
        for u in selected
    )
    total_input = sum(u.input_tokens for u in selected) + cached
    output = sum(u.output_tokens for u in selected)
    return total_input, cached, output


@scorer(metrics=[accuracy(), stderr()])
def measured_model_graded_qa(
    model: str | None = None,
    instructions: str | None = None,
    no_judge: bool = False,
) -> Scorer:
    """Scorer that wraps model_graded_qa and records the token usage in metadata.

    The judge only runs when `a2ui_scorer` has recorded a passing Stage 1/2
    verdict in `state.metadata["a2ui_stage12_passed"]`; a failed verdict is
    graded "I" without calling the model.

    Args:
        model: The grading model, or None to grade with the eval's model.
        instructions: Grading instructions passed to `model_graded_qa`.
        no_judge: When True, never call the model: grade "C" when Stage 1/2
            passed (or did not run) and "I" when it failed.

    Returns:
        An Inspect Scorer producing "C", "P" or "I" grades.
    """
    base_scorer = (
        None if no_judge else model_graded_qa(model=model, instructions=instructions)
    )

    async def score(state: TaskState, target: Target) -> Score:
        if state.metadata.get(STAGE12_PASSED_KEY) is False:
            return Score(value="I", explanation=_JUDGE_SKIPPED_AFTER_FAILURE)
        if base_scorer is None:
            return Score(value="C", explanation=_JUDGE_SKIPPED_NO_JUDGE)

        start_time = time.time()
        before_total_input, before_cached, before_output = _usage_totals(model)

        result = await base_scorer(state, target)

        duration = time.time() - start_time
        after_total_input, after_cached, after_output = _usage_totals(model)

        state.metadata["evaluation_duration_seconds"] = duration
        state.metadata["evaluation_input_tokens"] = (
            after_total_input - before_total_input
        )
        state.metadata["evaluation_output_tokens"] = after_output - before_output
        state.metadata["evaluation_cached_tokens"] = after_cached - before_cached

        assert result is not None
        return result

    return score
