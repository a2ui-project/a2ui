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

"""Unit tests for eval/bin/calibrate_judge.py and calibration golden schema."""

from __future__ import annotations

import asyncio
import importlib.util
from pathlib import Path

import pytest

EVAL_ROOT = Path(__file__).resolve().parent.parent
CALIBRATE_PATH = EVAL_ROOT / "bin" / "calibrate_judge.py"
GOLDEN_PATH = EVAL_ROOT / "datasets" / "calibration" / "calibration_golden_v1.yaml"

_spec = importlib.util.spec_from_file_location("calibrate_judge", CALIBRATE_PATH)
assert _spec is not None and _spec.loader is not None
calibrate_judge = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(calibrate_judge)


def _is_encrypted_ciphertext(path: Path) -> bool:
    raw = path.read_bytes()
    return raw.startswith(b"U2FsdGVkX1") or b"\x00" in raw[:64]


def test_cohens_kappa_perfect_agreement() -> None:
    human = [True, True, False, False, True, False]
    assert calibrate_judge.compute_cohens_kappa(human, human) == pytest.approx(1.0)


def test_cohens_kappa_chance_and_partial() -> None:
    human = [True, True, False, False]
    pred = [True, False, True, False]
    assert calibrate_judge.compute_cohens_kappa(human, pred) == pytest.approx(0.0)


def test_compute_calibration_metrics_bias_and_parse_errors() -> None:
    records = [
        {"sample_id": "s1", "strategy": "direct", "human_overall_pass": True},
        {"sample_id": "s2", "strategy": "direct", "human_overall_pass": False},
        {"sample_id": "s3", "strategy": "express", "human_overall_pass": True},
        {"sample_id": "s4", "strategy": "express", "human_overall_pass": False},
        {"sample_id": "s5", "strategy": "decision", "human_overall_pass": True},
    ]
    preds = [
        {"sample_id": "s1", "overall_pass": True, "latency_seconds": 0.4},
        {"sample_id": "s2", "overall_pass": False, "latency_seconds": 0.6},
        {"sample_id": "s3", "overall_pass": True, "latency_seconds": 0.5},
        {
            "sample_id": "s4",
            "overall_pass": True,
            "latency_seconds": 0.7,
        },  # +50pp bias on express
        {
            "sample_id": "s5",
            "overall_pass": None,
            "latency_seconds": 0.2,
        },  # parse error
    ]
    metrics = calibrate_judge.compute_calibration_metrics(records, preds)
    assert metrics["total_records"] == 5
    assert metrics["evaluated"] == 4
    assert metrics["parse_errors"] == 1
    assert metrics["exact_match"] == pytest.approx(0.75)
    assert metrics["per_format_bias_pp"] == {"direct": 0.0, "express": 50.0}
    assert metrics["max_format_bias_spread_pp"] == pytest.approx(50.0)
    assert metrics["median_latency_seconds"] == pytest.approx(0.55)


def test_evaluate_judge_backend_decision_spike_gates() -> None:
    records = [
        {
            "sample_id": f"s{i}",
            "strategy": "direct" if i < 2 else "decision",
            "prompt": "p",
            "completion": "c",
            "compiled_messages": [],
            "rubric_criteria": [{"id": "c1", "check": "ok"}],
            "human_verdicts": {"c1": i % 2 == 0},
            "human_overall_pass": i % 2 == 0,
        }
        for i in range(4)
    ]

    async def fake_scorer(rec: dict, model: str) -> dict:
        assert model == calibrate_judge.DEFAULT_DECISION_JUDGE
        return {
            "sample_id": rec["sample_id"],
            "overall_pass": rec["human_overall_pass"],
            "latency_seconds": 0.12,
        }

    metrics = asyncio.run(
        calibrate_judge.evaluate_judge_backend(
            records, backend="decision", scorer_fn=fake_scorer
        )
    )
    assert metrics["backend"] == "decision"
    assert metrics["spike_gates"] == {
        "kappa_pass": True,
        "exact_match_pass": True,
        "format_bias_pass": True,
    }


def test_calibration_golden_v1_validates_against_schema() -> None:
    if not GOLDEN_PATH.exists():
        pytest.fail("calibration_golden_v1.yaml is missing")
    if _is_encrypted_ciphertext(GOLDEN_PATH):
        pytest.skip("Transcrypt is locked; skipping golden schema validation.")
    records = calibrate_judge.load_calibration_golden(GOLDEN_PATH)
    assert len(records) == 50
    strategies = {r["strategy"] for r in records}
    assert {"direct", "express", "decision"}.issubset(strategies)


def test_parse_checklist_json_with_conversational_wrapper() -> None:
    wrapped = (
        'Sure, here is the evaluation:\n```json\n{"criteria": [{"id": "c1", "pass":'
        " true}]}\n```\nHope that helps!"
    )
    assert calibrate_judge._parse_checklist_json(wrapped, ["c1"]) is True


def test_compute_calibration_metrics_handles_none_latency() -> None:
    records = [{"sample_id": "s1", "strategy": "direct", "human_overall_pass": True}]
    preds = [{"sample_id": "s1", "overall_pass": True, "latency_seconds": None}]
    metrics = calibrate_judge.compute_calibration_metrics(records, preds)
    assert metrics["median_latency_seconds"] == pytest.approx(0.0)
