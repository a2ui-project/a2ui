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

"""Unit tests for eval diagnostics: compile_status, Stage 1 taxonomy,
token buckets, --score-all-stage3, and mutated_catalog expansion."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from inspect_ai.model import ChatMessageUser, ModelName, ModelOutput
from inspect_ai.scorer import Target
from inspect_ai.solver import TaskState
import pytest

from a2ui_eval.scorers import (
    STAGE12_PASSED_KEY,
    classify_stage1_failure,
    stage1_schema_scorer,
    stage3_rubric_judge,
)
from a2ui_eval.strategies.format import _CompileResult, compile_format_payload

EVAL_ROOT = Path(__file__).resolve().parent.parent


def _load_module(name: str, rel_path: str):
    spec = importlib.util.spec_from_file_location(name, EVAL_ROOT / rel_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


report_evals = _load_module("report_evals_diag", "bin/report_evals.py")
expand_cases = _load_module("expand_cases_diag", "bin/expand_cases.py")


def _make_state(completion: str, metadata: dict | None = None) -> TaskState:
    state = TaskState(
        model=ModelName("google/gemini-3.6-flash"),
        sample_id="s1",
        epoch=1,
        input="Show summary",
        messages=[ChatMessageUser(content="Show summary")],
        metadata=metadata or {"catalog": "catalogs/basic/v1/catalog.json"},
    )
    state.output = ModelOutput.from_content("google/gemini-3.6-flash", completion)
    return state


@pytest.mark.asyncio
@pytest.mark.parametrize(
    (
        "attempts",
        "max_retries",
        "expected_status",
        "expected_first_valid",
        "expected_retries",
    ),
    [
        (
            [
                _CompileResult(
                    formatted="<a2ui-json>[]</a2ui-json>",
                    compiled_jsons=[{"version": "1.0"}],
                )
            ],
            1,
            "clean",
            True,
            0,
        ),
        (
            [
                _CompileResult(error="syntax error"),
                _CompileResult(
                    formatted="<a2ui-json>[]</a2ui-json>",
                    compiled_jsons=[{"version": "1.0"}],
                ),
            ],
            1,
            "repaired",
            False,
            1,
        ),
        (
            [_CompileResult(error="bad"), _CompileResult(error="still bad")],
            1,
            "failed",
            False,
            1,
        ),
    ],
)
async def test_compile_format_payload_records_compile_status(
    attempts: list[_CompileResult],
    max_retries: int,
    expected_status: str,
    expected_first_valid: bool,
    expected_retries: int,
) -> None:
    state = _make_state("initial output")
    solver_fn = compile_format_payload(
        "express", "1.0", max_validation_retries=max_retries
    )

    async def fake_generate(st: TaskState) -> TaskState:
        st.output = ModelOutput.from_content("google/gemini-3.6-flash", "retry output")
        return st

    with patch(
        "a2ui_eval.strategies.format._attempt_compile",
        AsyncMock(side_effect=attempts),
    ):
        out = await solver_fn(state, fake_generate)

    assert out.metadata["compile_status"] == expected_status
    assert out.metadata["first_attempt_valid"] is expected_first_valid
    assert out.metadata["validation_retries_used"] == expected_retries


@pytest.mark.parametrize(
    ("err", "expect_no_ui", "expected"),
    [
        ("Missing sentinel block", False, "syntax"),
        ("JSON schema validation error: unknown component Foo", False, "schema"),
        ("Duplicate component id 'root' found in graph", False, "graph"),
        ("deleteSurface referenced unknown surface 's1'", False, "lifecycle"),
        ("Any error", True, "lifecycle"),
    ],
)
def test_classify_stage1_failure(err: str, expect_no_ui: bool, expected: str) -> None:
    assert classify_stage1_failure(err, expect_no_ui=expect_no_ui) == expected


@pytest.mark.asyncio
async def test_stage1_attaches_failure_category_and_one_shot_metadata() -> None:
    scorer_fn = stage1_schema_scorer(version="1.0")
    bad_state = _make_state(
        "Compilation/validation failed: Duplicate component id 'c1'\nRaw output:\n{}",
        metadata={"catalog": "catalogs/basic/v1/catalog.json"},
    )
    res = await scorer_fn(bad_state, Target("t"))
    assert res.value == 0.0
    assert res.metadata["stage1_failure_category"] == "graph"
    assert res.metadata["one_shot_pass"] is False


@pytest.mark.asyncio
async def test_stage3_score_all_grades_even_when_stage12_failed() -> None:
    state = _make_state(
        "partial output",
        metadata={
            STAGE12_PASSED_KEY: False,
            "rubric_criteria": [{"id": "c1", "check": "Shows title"}],
        },
    )
    fake_model = MagicMock()
    fake_model.generate = AsyncMock(
        return_value=MagicMock(
            completion=json.dumps(
                {"criteria": [{"id": "c1", "pass": True, "reason": "ok"}]}
            )
        )
    )
    with patch("a2ui_eval.scorers.get_model", return_value=fake_model):
        # Default short-circuits without calling model
        s_default = stage3_rubric_judge(
            model="google/gemini-3.6-flash", score_all=False
        )
        r_default = await s_default(state, Target("t"))
        assert r_default.value == 0.0
        assert fake_model.generate.call_count == 0

        # score_all=True grades despite Stage 1/2 failure
        s_all = stage3_rubric_judge(model="google/gemini-3.6-flash", score_all=True)
        r_all = await s_all(state, Target("t"))
        assert r_all.value == 1.0
        assert fake_model.generate.call_count == 1


def test_report_evals_oneshot_failure_breakdown_and_token_buckets() -> None:
    samples = [
        {
            "id": "1",
            "input": "short prompt",
            "metadata": {
                "compile_status": "clean",
                "inference_input_tokens": 1200,
            },
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
        {
            "id": "2",
            "input": "long single-turn prompt",
            "metadata": {
                "compile_status": "repaired",
                "inference_input_tokens": 12000,
            },
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
        {
            "id": "3",
            "input": [
                {"role": "user", "content": "turn 1"},
                {"role": "assistant", "content": "reply 1"},
                {"role": "user", "content": "turn 2"},
            ],
            "metadata": {
                "compile_status": "failed",
                "inference_input_tokens": 9500,
            },
            "scores": {
                "stage1_schema_scorer": {
                    "value": 0.0,
                    "metadata": {"stage1_failure_category": "lifecycle"},
                },
                "stage2_assertions_scorer": {"value": 0.0},
                "stage3_rubric_judge": {"value": 0.0},
            },
        },
    ]
    diag = report_evals.compute_oneshot_and_failure_stats(samples)
    assert diag["one_shot_passed"] == 1
    assert diag["one_shot_rate"] == pytest.approx(1 / 3)
    assert diag["compile_status_counts"] == {"clean": 1, "repaired": 1, "failed": 1}
    assert diag["stage1_failure_breakdown"] == {
        "syntax": 0,
        "schema": 0,
        "graph": 0,
        "lifecycle": 1,
    }

    buckets = report_evals.compute_input_token_buckets(samples, threshold=8192)
    assert buckets["single_turn_le_8k"]["rate"] == pytest.approx(1.0)
    assert buckets["single_turn_gt_8k"]["rate"] == pytest.approx(1.0)
    assert buckets["multi_turn_gt_8k"]["rate"] == pytest.approx(0.0)
    assert buckets["multi_turn_le_8k"]["total"] == 0


def test_mutated_catalog_schema_and_mutation() -> None:
    base_path = EVAL_ROOT.parent / "catalogs" / "basic" / "v1" / "catalog.json"
    base = json.loads(base_path.read_text(encoding="utf-8"))
    mutated = expand_cases.build_mutated_catalog_schema(base)
    assert (
        mutated.get("catalogId") == expand_cases.MUTATED_CATALOG_ID
        or mutated.get("$id") == expand_cases.MUTATED_CATALOG_ID
    )

    text_comp = mutated["components"]["Text"]
    all_props: set[str] = set()
    for sub in text_comp.get("allOf", [text_comp]):
        all_props.update((sub.get("properties") or {}).keys())
    assert "content" in all_props
    assert "text" not in all_props
    assert "variant" not in all_props

    # Nested properties (e.g. ChoicePicker options.items.properties.label -> caption)
    cp_comp = mutated["components"]["ChoicePicker"]
    opt_props: set[str] = set()
    for sub in cp_comp.get("allOf", [cp_comp]):
        opts = (sub.get("properties") or {}).get("options")
        if isinstance(opts, dict) and isinstance(opts.get("items"), dict):
            opt_props.update((opts["items"].get("properties") or {}).keys())
    assert "caption" in opt_props
    assert "label" not in opt_props

    mutated_file = EVAL_ROOT / "datasets" / "catalogs" / "mutated_basic_v1.json"
    assert mutated_file.exists()
    assert json.loads(mutated_file.read_text(encoding="utf-8")) == mutated

    sample = {
        "name": "demo",
        "catalog": "catalogs/basic/v1/catalog.json",
        "examples": ["eval/examples/example_eval_case.json"],
        "messages": [{"role": "user", "content": "hi"}],
        "target": "t",
        "assertions": {"required_components": ["Text"]},
    }
    derived = expand_cases.mutate_mutated_catalog(sample, "v1_0")
    assert derived is not None
    assert derived["name"] == "demo__mutated_catalog"
    assert "examples" not in derived
    assert derived["catalogs"] == [{"path": expand_cases.MUTATED_CATALOG_REL_PATH}]
    assert derived["assertions"]["catalog_ids"] == [expand_cases.MUTATED_CATALOG_ID]

    stateful_sample = {**sample, "initial_state": [{"version": "1.0"}]}
    assert expand_cases.mutate_mutated_catalog(stateful_sample, "v1_0") is None

    multi_cat_sample = {
        "name": "multi",
        "catalogs": [
            {"path": "catalogs/basic/v1/catalog.json"},
            {"path": "catalogs/mcp/v1/catalog.json"},
        ],
        "messages": [{"role": "user", "content": "hi"}],
        "target": "t",
    }
    assert expand_cases.mutate_mutated_catalog(multi_cat_sample, "v1_0") is None
