#!/usr/bin/env python3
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

"""Calibrates Stage 3 judges against a human-labeled golden dataset.

Computes Cohen's kappa, Exact Match rate, per-format bias delta (difference
between judge pass rate and human pass rate per strategy), and median latency
for both standard LLM judges and the experimental ``gemini-decision-1``
decision-model judge spike (D5).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path
import statistics
import sys
import time
from typing import Any, Awaitable, Callable
import urllib.request

import jsonschema
import yaml

EVAL_ROOT = Path(__file__).resolve().parent.parent
CALIBRATION_DIR = EVAL_ROOT / "datasets" / "calibration"
DEFAULT_GOLDEN = CALIBRATION_DIR / "calibration_golden_v1.yaml"
SCHEMA_PATH = CALIBRATION_DIR / "calibration_schema.json"

DEFAULT_LLM_JUDGE = "google/gemini-3.6-flash"
DEFAULT_DECISION_JUDGE = "gemini-decision-1"

# Go/No-Go thresholds for the D5 decision-model judge spike.
SPIKE_KAPPA_MIN = 0.70
SPIKE_EXACT_MATCH_MIN = 0.80
SPIKE_MAX_BIAS_PP = 5.0


def load_calibration_golden(
    path: Path = DEFAULT_GOLDEN,
    schema_path: Path = SCHEMA_PATH,
) -> list[dict[str, Any]]:
    """Loads and validates a human-labeled golden calibration YAML file."""
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    jsonschema.validate(instance=data, schema=schema)
    return data


def compute_cohens_kappa(human: list[bool], predicted: list[bool]) -> float:
    """Computes binary Cohen's kappa between human and predicted verdicts."""
    if len(human) != len(predicted) or not human:
        raise ValueError("human and predicted lists must be non-empty and equal length")
    n = len(human)
    tp = sum(1 for h, p in zip(human, predicted) if h and p)
    tn = sum(1 for h, p in zip(human, predicted) if not h and not p)
    fp = sum(1 for h, p in zip(human, predicted) if not h and p)
    fn = sum(1 for h, p in zip(human, predicted) if h and not p)

    po = (tp + tn) / n
    p_yes_h = (tp + fn) / n
    p_yes_p = (tp + fp) / n
    pe = (p_yes_h * p_yes_p) + ((1.0 - p_yes_h) * (1.0 - p_yes_p))
    if abs(1.0 - pe) < 1e-12:
        return 1.0 if abs(1.0 - po) < 1e-12 else 0.0
    return (po - pe) / (1.0 - pe)


def compute_calibration_metrics(
    records: list[dict[str, Any]],
    predictions: list[dict[str, Any]],
) -> dict[str, Any]:
    """Computes Cohen's kappa, exact match, per-format bias delta, and latency.

    Each entry in ``predictions`` must contain:
      - ``sample_id``: matching record sample_id
      - ``overall_pass``: bool | None (None indicates parse error)
      - ``latency_seconds``: float
    """
    pred_by_id = {p["sample_id"]: p for p in predictions}
    human_labels: list[bool] = []
    pred_labels: list[bool] = []
    latencies: list[float] = []
    parse_errors = 0

    by_strategy: dict[str, dict[str, list[bool]]] = {}
    for rec in records:
        sid = rec["sample_id"]
        pred = pred_by_id.get(sid)
        if pred is None or pred.get("overall_pass") is None:
            parse_errors += 1
            continue
        h = bool(rec["human_overall_pass"])
        p = bool(pred["overall_pass"])
        human_labels.append(h)
        pred_labels.append(p)
        latencies.append(float(pred.get("latency_seconds") or 0.0))
        strat = str(rec["strategy"])
        bucket = by_strategy.setdefault(strat, {"human": [], "pred": []})
        bucket["human"].append(h)
        bucket["pred"].append(p)

    evaluated = len(human_labels)
    if evaluated == 0:
        return {
            "total_records": len(records),
            "evaluated": 0,
            "parse_errors": parse_errors,
            "cohens_kappa": 0.0,
            "exact_match": 0.0,
            "median_latency_seconds": 0.0,
            "per_format_bias_pp": {},
            "max_format_bias_spread_pp": 0.0,
        }

    exact_match = (
        sum(1 for h, p in zip(human_labels, pred_labels) if h == p) / evaluated
    )
    kappa = compute_cohens_kappa(human_labels, pred_labels)

    per_format_bias_pp: dict[str, float] = {}
    for strat, bucket in sorted(by_strategy.items()):
        h_rate = sum(bucket["human"]) / len(bucket["human"])
        p_rate = sum(bucket["pred"]) / len(bucket["pred"])
        per_format_bias_pp[strat] = round((p_rate - h_rate) * 100.0, 2)

    bias_vals = list(per_format_bias_pp.values())
    spread = round(max(bias_vals) - min(bias_vals), 2) if len(bias_vals) >= 2 else 0.0

    return {
        "total_records": len(records),
        "evaluated": evaluated,
        "parse_errors": parse_errors,
        "cohens_kappa": round(kappa, 4),
        "exact_match": round(exact_match, 4),
        "median_latency_seconds": round(statistics.median(latencies), 4),
        "per_format_bias_pp": per_format_bias_pp,
        "max_format_bias_spread_pp": spread,
    }


def _build_judge_prompt(record: dict[str, Any]) -> str:
    criteria_lines = "\n".join(
        f'- "{c["id"]}": {c["check"]}' for c in record["rubric_criteria"]
    )
    payload_str = (
        json.dumps(record["compiled_messages"], indent=2)
        if record["compiled_messages"]
        else "(no compiled UI messages)"
    )
    return (
        "Evaluate the assistant output against each atomic criterion.\nRespond ONLY"
        ' with JSON: {"criteria": [{"id": ..., "pass":'
        f" true|false}}]}}\n\n[USER PROMPT]\n{record['prompt']}\n\n[ASSISTANT"
        f" COMPLETION]\n{record['completion']}\n\n[COMPILED A2UI"
        f" PAYLOAD]\n{payload_str}\n\n[CRITERIA]\n{criteria_lines}\n"
    )


def _parse_checklist_json(text: str, expected_ids: list[str]) -> bool | None:
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end < start:
        return None
    try:
        parsed = json.loads(text[start : end + 1])
    except ValueError:
        return None
    items = parsed.get("criteria") if isinstance(parsed, dict) else None
    if not isinstance(items, list):
        return None
    verdicts = {
        str(item.get("id")): bool(item.get("pass"))
        for item in items
        if isinstance(item, dict)
        and "id" in item
        and isinstance(item.get("pass"), bool)
    }
    if any(cid not in verdicts for cid in expected_ids):
        return None
    return all(verdicts[cid] for cid in expected_ids)


async def _score_with_llm(record: dict[str, Any], model_name: str) -> dict[str, Any]:
    from inspect_ai.model import get_model  # noqa: PLC0415

    model = get_model(model_name)
    prompt = _build_judge_prompt(record)
    expected_ids = [c["id"] for c in record["rubric_criteria"]]
    t0 = time.monotonic()
    resp = await model.generate(prompt)
    elapsed = time.monotonic() - t0
    overall = _parse_checklist_json(resp.completion or "", expected_ids)
    return {
        "sample_id": record["sample_id"],
        "overall_pass": overall,
        "latency_seconds": elapsed,
    }


DECISIONS_API_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"


def _post_decisions_sync(
    payload: dict[str, Any], api_key: str, timeout: float = 30.0
) -> dict[str, Any]:
    req = urllib.request.Request(
        DECISIONS_API_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


async def _score_with_decision_backend(
    record: dict[str, Any],
    model_name: str,
    *,
    threshold: float = 0.5,
) -> dict[str, Any]:
    """D5 spike scorer calling the public Gemini Decisions API (/v1beta/decisions).

    Evaluates all atomic binary rubric criteria in a single batched `noul`
    decision request with zero output tokens.
    """
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY (or GOOGLE_API_KEY) is required for --judge-backend"
            " decision"
        )
    payload_str = (
        json.dumps(record["compiled_messages"], indent=2)
        if record["compiled_messages"]
        else "(no compiled UI messages)"
    )
    shared_input = (
        f"[USER PROMPT]\n{record['prompt']}\n\n"
        f"[ASSISTANT COMPLETION]\n{record['completion']}\n\n"
        f"[COMPILED A2UI PAYLOAD]\n{payload_str}\n"
    )
    questions = {
        f"q_{idx}": {
            "type": "noul",
            "instructions": (
                "Evaluate whether the assistant output satisfies this requirement:"
                f" {c['check']}"
            ),
            "criteria": {
                "true_description": (
                    "The assistant output fully satisfies this requirement."
                ),
                "false_description": (
                    "The assistant output fails, violates, or omits this requirement."
                ),
            },
        }
        for idx, c in enumerate(record["rubric_criteria"])
    }
    req_body = {
        "model": model_name.removeprefix("google/"),
        "input": shared_input,
        "questions": questions,
    }
    t0 = time.monotonic()
    try:
        resp = await asyncio.to_thread(_post_decisions_sync, req_body, api_key)
    except Exception:  # pylint: disable=broad-exception-caught
        return {
            "sample_id": record["sample_id"],
            "overall_pass": None,
            "latency_seconds": time.monotonic() - t0,
        }
    elapsed = time.monotonic() - t0
    answers = resp.get("answers") if isinstance(resp, dict) else None
    if not isinstance(answers, dict):
        return {
            "sample_id": record["sample_id"],
            "overall_pass": None,
            "latency_seconds": elapsed,
        }
    verdicts: list[bool] = []
    for qid in questions:
        ans = answers.get(qid)
        if not isinstance(ans, dict) or not isinstance(ans.get("noul"), (int, float)):
            return {
                "sample_id": record["sample_id"],
                "overall_pass": None,
                "latency_seconds": elapsed,
            }
        verdicts.append(float(ans["noul"]) >= threshold)
    return {
        "sample_id": record["sample_id"],
        "overall_pass": all(verdicts),
        "latency_seconds": elapsed,
    }


async def evaluate_judge_backend(
    records: list[dict[str, Any]],
    *,
    backend: str = "llm",
    model_name: str | None = None,
    scorer_fn: Callable[[dict[str, Any], str], Awaitable[dict[str, Any]]] | None = None,
    max_concurrency: int = 8,
) -> dict[str, Any]:
    """Runs the selected judge backend across all golden calibration records."""
    resolved_model = model_name or (
        DEFAULT_DECISION_JUDGE if backend == "decision" else DEFAULT_LLM_JUDGE
    )
    fn = scorer_fn or (
        _score_with_decision_backend if backend == "decision" else _score_with_llm
    )
    sem = asyncio.Semaphore(max_concurrency)

    async def sem_fn(rec: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            return await fn(rec, resolved_model)

    predictions = await asyncio.gather(*(sem_fn(rec) for rec in records))
    metrics = compute_calibration_metrics(records, list(predictions))
    metrics["backend"] = backend
    metrics["model"] = resolved_model
    if backend == "decision":
        metrics["spike_gates"] = {
            "kappa_pass": metrics["cohens_kappa"] >= SPIKE_KAPPA_MIN,
            "exact_match_pass": metrics["exact_match"] >= SPIKE_EXACT_MATCH_MIN,
            "format_bias_pass": (
                metrics["max_format_bias_spread_pp"] <= SPIKE_MAX_BIAS_PP
            ),
        }
    return metrics


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Calibrate Stage 3 A2UI eval judges against a human-labeled golden set."
        )
    )
    parser.add_argument(
        "--golden",
        type=Path,
        default=DEFAULT_GOLDEN,
        help="Path to the golden calibration YAML file.",
    )
    parser.add_argument(
        "--judge-backend",
        choices=("llm", "decision"),
        default="llm",
        help="Judge backend to evaluate ('llm' or D5 spike 'decision').",
    )
    parser.add_argument(
        "--grading-model",
        type=str,
        default=None,
        help=(
            "Override judge model name (default: google/gemini-3.6-flash or"
            " gemini-decision-1)."
        ),
    )
    parser.add_argument(
        "--json-out",
        type=Path,
        default=None,
        help="Optional path to write JSON calibration metrics.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    records = load_calibration_golden(args.golden)
    metrics = asyncio.run(
        evaluate_judge_backend(
            records,
            backend=args.judge_backend,
            model_name=args.grading_model,
        )
    )
    output = json.dumps(metrics, indent=2)
    print(output)
    if args.json_out:
        args.json_out.write_text(output + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
