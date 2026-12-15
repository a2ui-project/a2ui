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

"""Tests for the combined Stage 1/2 + judge pass rate in report_evals.py."""

import os
import sys
from typing import Any

import pytest

# Add bin directory to path to import report_evals
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../bin")))
from report_evals import (  # pylint: disable=wrong-import-position
    _extract_inference_time,
    compute_input_token_buckets,
    compute_oneshot_and_failure_stats,
    compute_prompt_level_stats,
    extract_accuracy,
    extract_stage1_accuracy,
    generate_markdown_summary,
    print_results_summary,
)


def _sample(name: str, a2ui: float, judge: str | None) -> dict[str, Any]:
    scores: dict[str, Any] = {"a2ui_scorer": {"value": a2ui}}
    if judge is not None:
        scores["measured_model_graded_qa"] = {"value": judge}
    return {"id": name, "metadata": {"name": name}, "scores": scores}


_FOUR_SAMPLES = [
    _sample("pass-1", 1.0, "C"),
    _sample("pass-2", 1.0, "C"),
    _sample("pass-3", 1.0, "C"),
    _sample("partial-judge", 1.0, "P"),
]

# Stage 1 accuracy alone would be 1.0 here; the combined rule must win.
_STAGE1_ONLY_RESULTS = {"scores": [{"metrics": {"accuracy": {"value": 1.0}}}]}


def test_extract_accuracy_combines_stage12_and_judge() -> None:
    log_data = {"results": _STAGE1_ONLY_RESULTS, "samples": _FOUR_SAMPLES}
    assert extract_accuracy(log_data) == 0.75


def test_extract_accuracy_counts_stage1_failure_as_fail() -> None:
    log_data = {
        "results": _STAGE1_ONLY_RESULTS,
        "samples": [_sample("ok", 1.0, "C"), _sample("invalid", 0.0, "C")],
    }
    assert extract_accuracy(log_data) == 0.5


def test_extract_accuracy_matches_summaries() -> None:
    log_data = {
        "eval": {"task": "t", "model": "m"},
        "results": _STAGE1_ONLY_RESULTS,
        "samples": _FOUR_SAMPLES,
    }
    accuracy = extract_accuracy(log_data)
    markdown = generate_markdown_summary(log_data, accuracy * 100, 50.0)
    assert "| partial-judge | PASS | P | N/A | FAIL |" in markdown
    assert markdown.count("| PASS |\n") == 3


def test_print_results_summary_counts_match_extract_accuracy(
    capsys: pytest.CaptureFixture[str],
) -> None:
    log_data = {"results": _STAGE1_ONLY_RESULTS, "samples": _FOUR_SAMPLES}
    print_results_summary(log_data)
    out = capsys.readouterr().out
    assert "default         : 3/4 passed (75.00%)" in out
    assert extract_accuracy(log_data) == 0.75


def test_extract_accuracy_falls_back_without_samples() -> None:
    log_data: dict[str, Any] = {
        "results": {"scores": [{"metrics": {"accuracy": {"value": 0.85}}}]}
    }
    assert extract_accuracy(log_data) == 0.85
    log_data["samples"] = []
    assert extract_accuracy(log_data) == 0.85


def test_extract_accuracy_falls_back_when_only_one_scorer_ran() -> None:
    log_data = {
        "results": {"scores": [{"metrics": {"accuracy": {"value": 0.4}}}]},
        "samples": [_sample("a", 1.0, None), _sample("b", 1.0, None)],
    }
    assert extract_accuracy(log_data) == 0.4


def test_extract_accuracy_no_scores_still_raises() -> None:
    with pytest.raises(ValueError, match="No scores found in log file."):
        extract_accuracy({"results": {"scores": []}})
    with pytest.raises(ValueError, match="No scores found in log file."):
        extract_accuracy({"samples": [_sample("a", 1.0, None)]})


def test_extract_accuracy_no_accuracy_metric_still_raises() -> None:
    with pytest.raises(ValueError, match="Could not find accuracy metric in log file."):
        extract_accuracy({"results": {"scores": [{"metrics": {}}]}})
    with pytest.raises(ValueError, match="Could not find accuracy metric in log file."):
        extract_accuracy(
            {"results": {"scores": [{"metrics": {"accuracy": {"value": None}}}]}}
        )


def _three_stage_sample(
    sample_id: str,
    s1: float,
    s2: float,
    s3: Any,
    *,
    parse_error: bool = False,
    include_s3: bool = True,
) -> dict[str, Any]:
    scores: dict[str, Any] = {
        "stage1_schema_scorer": {"value": s1},
        "stage2_assertions_scorer": {"value": s2},
    }
    if include_s3:
        scores["stage3_rubric_judge"] = {
            "value": s3,
            "metadata": {"judge_parse_error": parse_error},
        }
    return {"id": sample_id, "metadata": {"name": sample_id}, "scores": scores}


def test_three_stage_dual_schema_accuracy_and_stage1_rate() -> None:
    samples = [
        _three_stage_sample("p1", 1.0, 1.0, 1.0),
        _three_stage_sample("p2", 1.0, 0.0, 0.0),
        _three_stage_sample("p3", 1.0, 1.0, 0.0),
        _three_stage_sample("p4", 0.0, 0.0, 0.0),
    ]
    log_data = {"results": _STAGE1_ONLY_RESULTS, "samples": samples}
    assert extract_stage1_accuracy(log_data) == 0.75
    assert extract_accuracy(log_data) == 0.25


def test_extract_accuracy_refuses_fallback_when_stage3_missing() -> None:
    samples = [
        _three_stage_sample("p1", 1.0, 1.0, 1.0),
        _three_stage_sample("p2", 1.0, 1.0, None, include_s3=False),
    ]
    log_data = {"results": _STAGE1_ONLY_RESULTS, "samples": samples}
    with pytest.raises(ValueError, match="missing Stage 3 scores"):
        extract_accuracy(log_data)


def test_prompt_level_ci_uses_unique_prompts_not_raw_epochs() -> None:
    samples = []
    for i in range(30):
        # 24 prompts pass all 3 epochs, 6 fail all 3 epochs (mean=0.8)
        val = 1.0 if i < 24 else 0.0
        for _ in range(3):
            samples.append(_three_stage_sample(f"prompt_{i}", 1.0, 1.0, val))
    stats = compute_prompt_level_stats(samples)
    assert stats["n_prompts"] == 30
    assert stats["max_epochs"] == 3
    assert stats["mean"] == pytest.approx(0.8)
    assert stats["pass_all_epochs"] == pytest.approx(0.8)
    # Prompt-level SE for n=30 is > 0.07; raw n=90 would wrongly be ~0.042.
    assert stats["stderr"] > 0.07


def test_extract_inference_time_ignores_judge_duration() -> None:
    sample_only_judge = {
        "id": "s1",
        "metadata": {"name": "s1", "evaluation_duration_seconds": 9.99},
        "scores": {
            "stage1_schema_scorer": {"value": 1.0},
            "stage2_assertions_scorer": {"value": 1.0},
            "stage3_rubric_judge": {"value": 1.0},
        },
    }
    assert _extract_inference_time(sample_only_judge) is None
    md = generate_markdown_summary(
        {"eval": {"task": "t", "model": "m"}, "samples": [sample_only_judge]},
        100.0,
        90.0,
    )
    assert "| s1 | PASS | PASS | N/A | PASS |" in md

    sample_with_inference = {
        **sample_only_judge,
        "metadata": {
            "name": "s1",
            "evaluation_duration_seconds": 9.99,
            "inference_duration_seconds": 2.34,
        },
    }
    assert _extract_inference_time(sample_with_inference) == pytest.approx(2.34)


def test_compute_oneshot_and_failure_stats_direct() -> None:
    samples = [
        {
            "id": "s1",
            "metadata": {"compile_status": "clean"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
        {
            "id": "s2",
            "metadata": {"compile_status": "repaired"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
        {
            "id": "s3",
            "metadata": {
                "compile_status": "failed",
                "stage1_failure_category": "graph",
            },
            "scores": {
                "stage1_schema_scorer": {"value": 0.0},
                "stage2_assertions_scorer": {"value": 0.0},
                "stage3_rubric_judge": {"value": 0.0},
            },
        },
    ]
    diag = compute_oneshot_and_failure_stats(samples)
    assert diag["total"] == 3
    assert diag["one_shot_passed"] == 1
    assert diag["compile_status_counts"] == {"clean": 1, "repaired": 1, "failed": 1}
    assert diag["stage1_failure_breakdown"] == {
        "syntax": 0,
        "schema": 0,
        "graph": 1,
        "lifecycle": 0,
    }
    assert diag["stage1_failure_subbuckets"] == {}


def test_stage1_failure_subbuckets_reported(
    capsys: pytest.CaptureFixture[str],
) -> None:
    samples = [{
        "id": "uax1",
        "metadata": {
            "name": "uax1",
            "compile_status": "failed",
            "stage1_failure_category": "schema",
            "stage1_failure_subbucket": "invalid_identifier",
        },
        "scores": {
            "stage1_schema_scorer": {
                "value": 0.0,
                "metadata": {
                    "stage1_failure_category": "schema",
                    "stage1_failure_subbucket": "invalid_identifier",
                },
            },
            "stage2_assertions_scorer": {"value": 0.0},
            "stage3_rubric_judge": {"value": 0.0},
        },
    }]
    diag = compute_oneshot_and_failure_stats(samples)
    assert diag["stage1_failure_breakdown"]["schema"] == 1
    assert diag["stage1_failure_subbuckets"] == {"invalid_identifier": 1}

    log_data = {"eval": {"task": "t", "model": "m"}, "samples": samples}
    print_results_summary(log_data)
    assert "invalid_identifier=1" in capsys.readouterr().out
    md = generate_markdown_summary(log_data, 0.0, 90.0)
    assert "`invalid_identifier=1`" in md


def test_compute_input_token_buckets_excludes_grading_model_fallback() -> None:
    samples = [
        {
            "id": "explicit",
            "metadata": {"first_attempt_input_tokens": 2000},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
        {
            "id": "fallback",
            "metadata": {},
            "model_usage": {
                "google/gemini-eval": {
                    "input_tokens": 1500,
                    "input_tokens_cache_read": 500,
                },
                "google/gemini-judge": {"input_tokens": 9000},
            },
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {"value": 1.0},
            },
        },
    ]
    buckets = compute_input_token_buckets(
        samples, threshold=8192, grading_model="google/gemini-judge"
    )
    assert buckets["single_turn_le_8k"] == {"passed": 2, "total": 2, "rate": 1.0}
    assert buckets["single_turn_gt_8k"]["total"] == 0

    md = generate_markdown_summary(
        {
            "eval": {
                "task": "t",
                "model": "m",
                "metadata": {"grading_model": "google/gemini-judge"},
            },
            "samples": samples,
        },
        100.0,
        85.0,
    )
    assert "| `single_turn_le_8k` | 2 | 2 | 100.0% |" in md


def test_redact_details_hides_assertions_and_judge_reasoning(
    capsys: pytest.CaptureFixture[str],
) -> None:
    samples = [
        {
            "id": "s1_uax",
            "metadata": {
                "name": "s1_uax",
                "stage1_failure_category": "schema",
                "stage1_failure_subbucket": "invalid_identifier",
            },
            "scores": {
                "stage1_schema_scorer": {
                    "value": 0.0,
                    "explanation": "Component id 'hero-card' secret prompt detail",
                    "metadata": {
                        "stage1_failure_category": "schema",
                        "stage1_failure_subbucket": "invalid_identifier",
                    },
                },
                "stage2_assertions_scorer": {"value": 0.0},
                "stage3_rubric_judge": {
                    "value": 0.0,
                    "explanation": (
                        "Skipped LLM judge because Stage 1/2 validation failed."
                    ),
                },
            },
        },
        {
            "id": "s2_assert",
            "metadata": {"name": "s2_assert"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {
                    "value": 0.0,
                    "explanation": (
                        "Stage 2 assertions failed: Missing required data values:"
                        " SECRET_INVOICE_999"
                    ),
                },
                "stage3_rubric_judge": {
                    "value": 0.0,
                    "explanation": (
                        "Skipped LLM judge because Stage 1/2 validation failed."
                    ),
                },
            },
        },
        {
            "id": "s3_rubric",
            "metadata": {"name": "s3_rubric"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {
                    "value": 0.0,
                    "explanation": (
                        "Stage 3 rubric failed (0/1 criteria): [secret_crit]"
                        " Confidential rubric criterion text"
                    ),
                },
            },
        },
        {
            "id": "s3_parse",
            "metadata": {"name": "s3_parse"},
            "scores": {
                "stage1_schema_scorer": {"value": 1.0},
                "stage2_assertions_scorer": {"value": 1.0},
                "stage3_rubric_judge": {
                    "value": "N",
                    "explanation": "Judge returned malformed JSON: SECRET_RAW",
                    "metadata": {"judge_parse_error": True},
                },
            },
        },
    ]
    log_data = {"eval": {"task": "t", "model": "m"}, "samples": samples}

    print_results_summary(log_data, redact_details=True)
    out = capsys.readouterr().out
    assert "stage=1, bucket=schema/invalid_identifier" in out
    assert "stage=2, bucket=assertions" in out
    assert "stage=3, bucket=rubric" in out
    assert "stage=3, bucket=judge_parse_error" in out
    for leaked in (
        "SECRET_INVOICE_999",
        "Confidential rubric criterion text",
        "secret_crit",
        "SECRET_RAW",
        "secret prompt detail",
    ):
        assert leaked not in out

    md = generate_markdown_summary(log_data, 0.0, 90.0, redact_details=True)
    assert "- `s1_uax`: stage=1, bucket=schema/invalid_identifier" in md
    assert "- `s2_assert`: stage=2, bucket=assertions" in md
    assert "- `s3_rubric`: stage=3, bucket=rubric" in md
    assert "- `s3_parse`: stage=3, bucket=judge_parse_error" in md
    for leaked in (
        "SECRET_INVOICE_999",
        "Confidential rubric criterion text",
        "secret_crit",
        "SECRET_RAW",
        "secret prompt detail",
    ):
        assert leaked not in md
