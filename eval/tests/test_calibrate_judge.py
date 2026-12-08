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
import http.client
import importlib.util
import io
import json
from pathlib import Path
import urllib.error
import urllib.request

import pytest
import yaml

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
    assert metrics["coverage"] == pytest.approx(0.8)
    assert metrics["parse_errors"] == 1
    assert metrics["exact_match"] == pytest.approx(0.75)
    assert metrics["exact_match_including_errors"] == pytest.approx(0.6)
    assert metrics["per_format_bias_pp"] == {"direct": 0.0, "express": 50.0}
    assert metrics["max_format_bias_spread_pp"] == pytest.approx(50.0)
    assert metrics["median_latency_seconds"] == pytest.approx(0.55)
    assert metrics["cohens_kappa_ci95"] is not None
    assert metrics["exact_match_ci95"] is not None
    assert metrics["max_format_bias_spread_pp_ci95"] is not None
    assert metrics["cohens_kappa_ci95"][0] <= metrics["cohens_kappa_ci95"][1]
    assert metrics["exact_match_ci95"][0] <= metrics["exact_match_ci95"][1]
    assert (
        metrics["max_format_bias_spread_pp_ci95"][0]
        <= metrics["max_format_bias_spread_pp_ci95"][1]
    )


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
    assert metrics["max_format_bias_spread_pp"] is None


def test_format_submission_hides_raw_completion_when_compiled_present() -> None:
    rec_with_compiled = {
        "prompt": "Show a card",
        "completion": '---a2ui_JSON---\n[{"createSurface": {}}]',
        "compiled_messages": [{"createSurface": {"surfaceId": "main"}}],
        "rubric_criteria": [{"id": "c1", "check": "Shows a card"}],
    }
    prompt = calibrate_judge._build_judge_prompt(rec_with_compiled)
    assert "---a2ui_JSON---" not in prompt
    assert '"createSurface"' in prompt

    rec_empty_compiled = {
        "prompt": "Say hello",
        "completion": "Hello there!",
        "compiled_messages": [],
        "rubric_criteria": [{"id": "c1", "check": "Says hello"}],
    }
    prompt_no_ui = calibrate_judge._build_judge_prompt(rec_empty_compiled)
    assert "Hello there!" in prompt_no_ui


def test_parse_checklist_json_direct_and_fenced_with_stray_braces() -> None:
    bare = '{"criteria": [{"id": "c1", "pass": true}]}'
    assert calibrate_judge._parse_checklist_json(bare, ["c1"]) is True

    fenced_with_noise = (
        'Note: {not json}\n```json\n{"criteria": [{"id": "c1", "pass": false}]}\n```'
    )
    assert calibrate_judge._parse_checklist_json(fenced_with_noise, ["c1"]) is False
    assert calibrate_judge._parse_checklist_json('{"criteria": []}', ["c1"]) is None

    # Unfenced prose with inline braces must fail to parse, matching production
    # `_parse_judge_json` NOANSWER behavior.
    unfenced_prose = (
        'Here is my verdict: {"criteria": [{"id": "c1", "pass": true}]} Thanks!'
    )
    assert calibrate_judge._parse_checklist_json(unfenced_prose, ["c1"]) is None


def test_post_decisions_sync_builds_request_and_parses_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, object] = {}

    class _FakeResp:

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps({"answers": {"q_0": {"noul": 0.9}}}).encode("utf-8")

    def fake_urlopen(req: urllib.request.Request, timeout: float = 30.0) -> _FakeResp:
        captured["url"] = req.full_url
        captured["api_key"] = req.get_header("X-goog-api-key")
        captured["body"] = json.loads(req.data.decode("utf-8"))
        captured["timeout"] = timeout
        return _FakeResp()

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    out = calibrate_judge._post_decisions_sync({"model": "gemini-decision-1"}, "k123")
    assert out == {"answers": {"q_0": {"noul": 0.9}}}
    assert captured["url"] == calibrate_judge.DECISIONS_API_URL
    assert captured["api_key"] == "k123"
    assert captured["body"] == {"model": "gemini-decision-1"}


def test_score_with_decision_backend_happy_path_and_hides_format(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    captured_payload: dict[str, object] = {}

    def fake_post(payload: dict, api_key: str, timeout: float = 30.0) -> dict:
        captured_payload.update(payload)
        assert api_key == "test-key"
        return {"answers": {"q_0": {"noul": 0.92}, "q_1": {"noul": 0.75}}}

    monkeypatch.setattr(calibrate_judge, "_post_decisions_sync", fake_post)
    rec = {
        "sample_id": "s1",
        "prompt": "Show weather",
        "completion": "<a2ui>raw express syntax</a2ui>",
        "compiled_messages": [{"createSurface": {"surfaceId": "main"}}],
        "rubric_criteria": [
            {"id": "c1", "check": "Shows weather"},
            {"id": "c2", "check": "Uses valid surface"},
        ],
    }
    res = asyncio.run(
        calibrate_judge._score_with_decision_backend(rec, "google/gemini-decision-1")
    )
    assert res["overall_pass"] is True
    assert res["criterion_verdicts"] == {"c1": True, "c2": True}
    assert captured_payload["model"] == "gemini-decision-1"
    assert "<a2ui>" not in str(captured_payload["input"])
    assert '"createSurface"' in str(captured_payload["input"])


def test_score_with_decision_backend_fatal_http_raises_and_transient_marks_api_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    rec = {
        "sample_id": "s1",
        "prompt": "p",
        "completion": "c",
        "compiled_messages": [],
        "rubric_criteria": [{"id": "c1", "check": "ok"}],
    }

    def raise_403(payload: dict, api_key: str, timeout: float = 30.0) -> dict:
        raise urllib.error.HTTPError(
            calibrate_judge.DECISIONS_API_URL,
            403,
            "Forbidden",
            hdrs={},  # type: ignore[arg-type]
            fp=io.BytesIO(b"permission denied"),
        )

    monkeypatch.setattr(calibrate_judge, "_post_decisions_sync", raise_403)
    with pytest.raises(urllib.error.HTTPError):
        asyncio.run(
            calibrate_judge._score_with_decision_backend(rec, "gemini-decision-1")
        )

    def raise_503(payload: dict, api_key: str, timeout: float = 30.0) -> dict:
        raise urllib.error.HTTPError(
            calibrate_judge.DECISIONS_API_URL,
            503,
            "Unavailable",
            hdrs={},  # type: ignore[arg-type]
            fp=io.BytesIO(b"overloaded"),
        )

    monkeypatch.setattr(calibrate_judge, "_post_decisions_sync", raise_503)
    res = asyncio.run(
        calibrate_judge._score_with_decision_backend(rec, "gemini-decision-1")
    )
    assert res["overall_pass"] is None
    assert res["error_kind"] == "api_error"

    def raise_incomplete(payload: dict, api_key: str, timeout: float = 30.0) -> dict:
        raise http.client.IncompleteRead(b'{"partial":')

    monkeypatch.setattr(calibrate_judge, "_post_decisions_sync", raise_incomplete)
    res_inc = asyncio.run(
        calibrate_judge._score_with_decision_backend(rec, "gemini-decision-1")
    )
    assert res_inc["overall_pass"] is None
    assert res_inc["error_kind"] == "api_error"

    def raise_bad_json(payload: dict, api_key: str, timeout: float = 30.0) -> dict:
        raise json.JSONDecodeError("Expecting value", "<html>", 0)

    monkeypatch.setattr(calibrate_judge, "_post_decisions_sync", raise_bad_json)
    res_json = asyncio.run(
        calibrate_judge._score_with_decision_backend(rec, "gemini-decision-1")
    )
    assert res_json["overall_pass"] is None
    assert "error_kind" not in res_json


def test_spike_gates_fail_on_single_strategy_or_errors() -> None:
    single_strategy = [
        {"sample_id": "s1", "strategy": "direct", "human_overall_pass": True},
        {"sample_id": "s2", "strategy": "direct", "human_overall_pass": False},
    ]

    async def fake_scorer(rec: dict, model: str) -> dict:
        return {
            "sample_id": rec["sample_id"],
            "overall_pass": rec["human_overall_pass"],
            "latency_seconds": 0.1,
        }

    metrics = asyncio.run(
        calibrate_judge.evaluate_judge_backend(
            single_strategy, backend="decision", scorer_fn=fake_scorer
        )
    )
    assert metrics["max_format_bias_spread_pp"] is None
    assert metrics["spike_gates"]["format_bias_pass"] is False

    multi_strategy = [
        {"sample_id": "s1", "strategy": "direct", "human_overall_pass": True},
        {"sample_id": "s2", "strategy": "express", "human_overall_pass": False},
        {"sample_id": "s3", "strategy": "decision", "human_overall_pass": True},
    ]

    async def parse_error_scorer(rec: dict, model: str) -> dict:
        if rec["sample_id"] == "s3":
            return {"sample_id": "s3", "overall_pass": None, "latency_seconds": 0.1}
        return {
            "sample_id": rec["sample_id"],
            "overall_pass": rec["human_overall_pass"],
            "latency_seconds": 0.1,
        }

    m_parse = asyncio.run(
        calibrate_judge.evaluate_judge_backend(
            multi_strategy, backend="decision", scorer_fn=parse_error_scorer
        )
    )
    assert m_parse["parse_errors"] == 1
    assert not any(m_parse["spike_gates"].values())

    async def api_error_scorer(rec: dict, model: str) -> dict:
        if rec["sample_id"] == "s3":
            return {
                "sample_id": "s3",
                "overall_pass": None,
                "error_kind": "api_error",
                "latency_seconds": 0.1,
            }
        return {
            "sample_id": rec["sample_id"],
            "overall_pass": rec["human_overall_pass"],
            "latency_seconds": 0.1,
        }

    m_api = asyncio.run(
        calibrate_judge.evaluate_judge_backend(
            multi_strategy, backend="decision", scorer_fn=api_error_scorer
        )
    )
    assert m_api["api_errors"] == 1
    assert not any(m_api["spike_gates"].values())


def test_load_calibration_golden_validates_invariants(tmp_path: Path) -> None:
    base_record = {
        "sample_id": "s1",
        "strategy": "direct",
        "prompt": "Show a card",
        "completion": "ok",
        "compiled_messages": [],
        "rubric_criteria": [{"id": "c1", "check": "Shows a card"}],
        "human_verdicts": {"c1": True},
        "human_overall_pass": True,
    }

    dup_path = tmp_path / "dup.yaml"
    dup_path.write_text(
        yaml.safe_dump([base_record, dict(base_record)]), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="Duplicate sample_id"):
        calibrate_judge.load_calibration_golden(dup_path)

    bad_keys = dict(base_record, human_verdicts={"other": True})
    keys_path = tmp_path / "keys.yaml"
    keys_path.write_text(yaml.safe_dump([bad_keys]), encoding="utf-8")
    with pytest.raises(ValueError, match="do not match rubric_criteria"):
        calibrate_judge.load_calibration_golden(keys_path)

    bad_overall = dict(base_record, human_overall_pass=False)
    overall_path = tmp_path / "overall.yaml"
    overall_path.write_text(yaml.safe_dump([bad_overall]), encoding="utf-8")
    with pytest.raises(ValueError, match="inconsistent with human_verdicts"):
        calibrate_judge.load_calibration_golden(overall_path)

    dup_crit = dict(
        base_record,
        rubric_criteria=[
            {"id": "c1", "check": "Shows a card"},
            {"id": "c1", "check": "Duplicate ID"},
        ],
    )
    crit_path = tmp_path / "dup_crit.yaml"
    crit_path.write_text(yaml.safe_dump([dup_crit]), encoding="utf-8")
    with pytest.raises(ValueError, match="duplicate rubric_criteria IDs"):
        calibrate_judge.load_calibration_golden(crit_path)


def test_main_returns_nonzero_when_nothing_evaluated(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    golden = tmp_path / "g.yaml"
    golden.write_text(
        yaml.safe_dump([{
            "sample_id": "s1",
            "strategy": "direct",
            "prompt": "p",
            "completion": "c",
            "compiled_messages": [],
            "rubric_criteria": [{"id": "c1", "check": "ok"}],
            "human_verdicts": {"c1": True},
            "human_overall_pass": True,
        }]),
        encoding="utf-8",
    )

    async def fail_all(records: list, **kwargs: object) -> dict:
        return {
            "total_records": len(records),
            "evaluated": 0,
            "parse_errors": 0,
            "api_errors": len(records),
            "cohens_kappa": 0.0,
            "exact_match": 0.0,
            "median_latency_seconds": 0.0,
            "per_format_bias_pp": {},
            "max_format_bias_spread_pp": None,
        }

    monkeypatch.setattr(calibrate_judge, "evaluate_judge_backend", fail_all)
    rc = calibrate_judge.main(["--golden", str(golden)])
    assert rc == 1


def test_compute_calibration_metrics_per_criterion_and_bootstrap_determinism() -> None:
    records = [
        {
            "sample_id": "s1",
            "strategy": "direct",
            "human_verdicts": {"c1": True, "c2": True},
            "human_overall_pass": True,
        },
        {
            "sample_id": "s2",
            "strategy": "direct",
            "human_verdicts": {"c1": True, "c2": False},
            "human_overall_pass": False,
        },
        {
            "sample_id": "s3",
            "strategy": "express",
            "human_verdicts": {"c1": False, "c2": False},
            "human_overall_pass": False,
        },
        {
            "sample_id": "s4",
            "strategy": "express",
            "human_verdicts": {"c1": True, "c2": True},
            "human_overall_pass": True,
        },
    ]
    preds = [
        {
            "sample_id": "s1",
            "overall_pass": True,
            "criterion_verdicts": {"c1": True, "c2": True},
            "latency_seconds": 0.2,
        },
        {
            "sample_id": "s2",
            "overall_pass": False,
            "criterion_verdicts": {"c1": True, "c2": False},
            "latency_seconds": 0.2,
        },
        {
            "sample_id": "s3",
            "overall_pass": False,
            "criterion_verdicts": {"c1": False, "c2": True},  # 1 criterion miss
            "latency_seconds": 0.2,
        },
        {
            "sample_id": "s4",
            "overall_pass": None,
            "error_kind": "api_error",
            "latency_seconds": 0.2,
        },
    ]
    m1 = calibrate_judge.compute_calibration_metrics(
        records, preds, bootstrap_samples=200, bootstrap_seed=42
    )
    m2 = calibrate_judge.compute_calibration_metrics(
        records, preds, bootstrap_samples=200, bootstrap_seed=42
    )
    assert m1 == m2
    assert m1["coverage"] == pytest.approx(0.75)
    assert m1["exact_match"] == pytest.approx(1.0)
    assert m1["exact_match_including_errors"] == pytest.approx(0.75)
    assert m1["total_criteria"] == 8
    assert m1["evaluated_criteria"] == 6
    assert m1["criterion_exact_match"] == pytest.approx(5 / 6, abs=1e-4)
    assert m1["criterion_cohens_kappa"] == pytest.approx(
        calibrate_judge.compute_cohens_kappa(
            [True, True, True, False, False, False],
            [True, True, True, False, False, True],
        ),
        abs=1e-4,
    )


def test_compute_calibration_metrics_zero_evaluated_schema() -> None:
    records = [{
        "sample_id": "s1",
        "strategy": "direct",
        "human_verdicts": {"c1": True},
        "human_overall_pass": True,
    }]
    preds = [{
        "sample_id": "s1",
        "overall_pass": None,
        "error_kind": "api_error",
        "latency_seconds": 0.1,
    }]
    metrics = calibrate_judge.compute_calibration_metrics(records, preds)
    assert metrics["evaluated"] == 0
    assert metrics["coverage"] == 0.0
    assert metrics["exact_match_including_errors"] == 0.0
    assert metrics["cohens_kappa_ci95"] is None
    assert metrics["exact_match_ci95"] is None
    assert metrics["max_format_bias_spread_pp_ci95"] is None
    assert metrics["total_criteria"] == 1
    assert metrics["evaluated_criteria"] == 0
    assert metrics["criterion_cohens_kappa"] is None
    assert metrics["criterion_exact_match"] is None
