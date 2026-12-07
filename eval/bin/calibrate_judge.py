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
import http.client
import json
import os
from pathlib import Path
import re
import statistics
import sys
import time
from typing import Any, Awaitable, Callable
import urllib.error
import urllib.request

import jsonschema
import yaml

EVAL_ROOT = Path(__file__).resolve().parent.parent
if str(EVAL_ROOT) not in sys.path:
    sys.path.insert(0, str(EVAL_ROOT))

from a2ui_eval.scorers import BINARY_RUBRIC_SYSTEM_PROMPT  # noqa: E402

CALIBRATION_DIR = EVAL_ROOT / "datasets" / "calibration"
DEFAULT_GOLDEN = CALIBRATION_DIR / "calibration_golden_v1.yaml"
SCHEMA_PATH = CALIBRATION_DIR / "calibration_schema.json"

DEFAULT_LLM_JUDGE = "google/gemini-3.6-flash"
DEFAULT_DECISION_JUDGE = "gemini-decision-1"

# Go/No-Go thresholds for the D5 decision-model judge spike.
SPIKE_KAPPA_MIN = 0.70
SPIKE_EXACT_MATCH_MIN = 0.80
SPIKE_MAX_BIAS_PP = 5.0

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)\s*```", re.DOTALL)
_FATAL_HTTP_CODES = frozenset({400, 401, 403, 404})


def load_calibration_golden(
    path: Path = DEFAULT_GOLDEN,
    schema_path: Path = SCHEMA_PATH,
) -> list[dict[str, Any]]:
    """Loads and validates a human-labeled golden calibration YAML file."""
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    jsonschema.validate(instance=data, schema=schema)

    seen_ids: set[str] = set()
    for rec in data:
        sid = str(rec["sample_id"])
        if sid in seen_ids:
            raise ValueError(f"Duplicate sample_id in calibration golden: {sid!r}")
        seen_ids.add(sid)

        criteria_ids = [str(c["id"]) for c in rec["rubric_criteria"]]
        if len(criteria_ids) != len(set(criteria_ids)):
            raise ValueError(
                f"Sample {sid!r} contains duplicate rubric_criteria IDs: {criteria_ids}"
            )
        expected_criteria = set(criteria_ids)
        verdict_keys = {str(k) for k in rec["human_verdicts"].keys()}
        if verdict_keys != expected_criteria:
            raise ValueError(
                f"Sample {sid!r} human_verdicts keys {sorted(verdict_keys)} do not"
                f" match rubric_criteria IDs {sorted(expected_criteria)}"
            )

        expected_overall = all(bool(v) for v in rec["human_verdicts"].values())
        if bool(rec["human_overall_pass"]) != expected_overall:
            raise ValueError(
                f"Sample {sid!r} human_overall_pass={rec['human_overall_pass']!r}"
                f" is inconsistent with human_verdicts={rec['human_verdicts']!r}"
            )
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
    api_errors = 0

    by_strategy: dict[str, dict[str, list[bool]]] = {}
    for rec in records:
        sid = rec["sample_id"]
        pred = pred_by_id.get(sid)
        if pred is None or pred.get("overall_pass") is None:
            if pred is not None and pred.get("error_kind") == "api_error":
                api_errors += 1
            else:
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
            "api_errors": api_errors,
            "cohens_kappa": 0.0,
            "exact_match": 0.0,
            "median_latency_seconds": 0.0,
            "per_format_bias_pp": {},
            "max_format_bias_spread_pp": None,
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
    spread = round(max(bias_vals) - min(bias_vals), 2) if len(bias_vals) >= 2 else None

    return {
        "total_records": len(records),
        "evaluated": evaluated,
        "parse_errors": parse_errors,
        "api_errors": api_errors,
        "cohens_kappa": round(kappa, 4),
        "exact_match": round(exact_match, 4),
        "median_latency_seconds": round(statistics.median(latencies), 4),
        "per_format_bias_pp": per_format_bias_pp,
        "max_format_bias_spread_pp": spread,
    }


def _format_submission(record: dict[str, Any]) -> str:
    """Formats the submission identically to production Stage 3 scoring.

    Uses compiled A2UI JSON messages when available so format-specific syntax
    wrappers (such as Express or Direct JSON fences) do not leak to the judge.
    Falls back to the raw assistant completion only when no UI was compiled.
    """
    compiled = record.get("compiled_messages")
    if compiled:
        return json.dumps(compiled, indent=2)
    return str(record.get("completion") or "")


def _build_judge_prompt(record: dict[str, Any]) -> str:
    criteria_lines = "\n".join(
        f"- [{c['id']}] {c['check']}" for c in record["rubric_criteria"]
    )
    submission = _format_submission(record)
    return (
        f"## User Request\n{record['prompt']}\n\n"
        f"## Submitted Output\n{submission}\n\n"
        f"## Binary Checklist Criteria\n{criteria_lines}\n\n"
        "Return JSON only."
    )


def _parse_checklist_json(text: str, expected_ids: list[str]) -> bool | None:
    stripped = text.strip()
    parsed: Any = None
    try:
        parsed = json.loads(stripped)
    except ValueError:
        fence = _JSON_FENCE_RE.search(stripped)
        if fence:
            try:
                parsed = json.loads(fence.group(1).strip())
            except ValueError:
                parsed = None
        if parsed is None:
            start = stripped.find("{")
            end = stripped.rfind("}")
            if start != -1 and end != -1 and end >= start:
                try:
                    parsed = json.loads(stripped[start : end + 1])
                except ValueError:
                    return None
    if not isinstance(parsed, dict):
        return None
    items = parsed.get("criteria")
    if not isinstance(items, list) or not items:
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
    from inspect_ai.model import (  # noqa: PLC0415
        ChatMessageAssistant,
        ChatMessageSystem,
        ChatMessageUser,
        get_model,
    )

    model = get_model(model_name)
    user_prompt = _build_judge_prompt(record)
    expected_ids = [c["id"] for c in record["rubric_criteria"]]
    messages = [
        ChatMessageSystem(content=BINARY_RUBRIC_SYSTEM_PROMPT),
        ChatMessageUser(content=user_prompt),
    ]
    t0 = time.monotonic()
    overall: bool | None = None
    for attempt in range(2):
        resp = await model.generate(messages)
        completion = resp.completion or ""
        overall = _parse_checklist_json(completion, expected_ids)
        if overall is not None:
            break
        if attempt == 0:
            messages.append(ChatMessageAssistant(content=completion))
            messages.append(
                ChatMessageUser(
                    content=(
                        "Your previous reply was not valid JSON matching the required"
                        " schema. Reply with valid JSON only."
                    )
                )
            )
    elapsed = time.monotonic() - t0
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
    submission = _format_submission(record)
    shared_input = (
        f"## User Request\n{record['prompt']}\n\n## Submitted Output\n{submission}\n"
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
    except urllib.error.HTTPError as exc:
        body = ""
        try:
            body = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:  # pylint: disable=broad-exception-caught
            pass
        print(
            f"[calibrate_judge] Decisions API HTTP {exc.code} for"
            f" {record['sample_id']}: {body}",
            file=sys.stderr,
        )
        if exc.code in _FATAL_HTTP_CODES:
            raise
        return {
            "sample_id": record["sample_id"],
            "overall_pass": None,
            "error_kind": "api_error",
            "latency_seconds": time.monotonic() - t0,
        }
    except (
        urllib.error.URLError,
        http.client.HTTPException,
        TimeoutError,
        OSError,
    ) as exc:
        print(
            "[calibrate_judge] Decisions API transport error for"
            f" {record['sample_id']}: {exc}",
            file=sys.stderr,
        )
        return {
            "sample_id": record["sample_id"],
            "overall_pass": None,
            "error_kind": "api_error",
            "latency_seconds": time.monotonic() - t0,
        }
    except (json.JSONDecodeError, ValueError) as exc:
        print(
            "[calibrate_judge] Decisions API malformed JSON response for"
            f" {record['sample_id']}: {exc}",
            file=sys.stderr,
        )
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
        clean_run = (
            metrics["evaluated"] > 0
            and metrics["parse_errors"] == 0
            and metrics["api_errors"] == 0
        )
        spread = metrics["max_format_bias_spread_pp"]
        metrics["spike_gates"] = {
            "kappa_pass": clean_run and metrics["cohens_kappa"] >= SPIKE_KAPPA_MIN,
            "exact_match_pass": (
                clean_run and metrics["exact_match"] >= SPIKE_EXACT_MATCH_MIN
            ),
            "format_bias_pass": (
                clean_run
                and len(metrics["per_format_bias_pp"]) >= 2
                and spread is not None
                and spread <= SPIKE_MAX_BIAS_PP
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
    return 0 if metrics["evaluated"] > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
