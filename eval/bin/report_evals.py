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

"""Report results from an Inspect AI eval log file."""

import argparse
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
from typing import Any

EVAL_DIR = Path(__file__).resolve().parents[1]
if str(EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(EVAL_DIR))

from a2ui_eval.report_hooks import (  # noqa: E402
    collect_sample_columns,
    collect_strategy_summary,
)

STAGE1_SCORER = "stage1_schema_scorer"
STAGE2_SCORER = "stage2_assertions_scorer"
STAGE3_SCORER = "stage3_rubric_judge"

# Legacy 2-scorer names preserved for dual-schema reading of archived logs.
A2UI_SCORER = "a2ui_scorer"
JUDGE_SCORER = "measured_model_graded_qa"


def stage1_passed(sample: dict[str, Any]) -> bool:
    """True when Stage 1 passed (3-stage `stage1_schema_scorer` or legacy `a2ui_scorer`)."""
    scores = sample.get("scores", {}) or {}
    if STAGE1_SCORER in scores:
        return (scores.get(STAGE1_SCORER) or {}).get("value") == 1.0
    return (scores.get(A2UI_SCORER) or {}).get("value") == 1.0


def stage2_passed(sample: dict[str, Any]) -> bool:
    """True when Stage 2 passed (3-stage `stage2_assertions_scorer` or legacy `a2ui_scorer`)."""
    scores = sample.get("scores", {}) or {}
    if STAGE2_SCORER in scores:
        return (scores.get(STAGE2_SCORER) or {}).get("value") == 1.0
    return (scores.get(A2UI_SCORER) or {}).get("value") == 1.0


def a2ui_scorer_passed(sample: dict[str, Any]) -> bool:
    """True when Stage 1 and Stage 2 both passed."""
    return stage1_passed(sample) and stage2_passed(sample)


def is_judge_parse_error(sample: dict[str, Any]) -> bool:
    """True when Stage 3 recorded a malformed-JSON parse error."""
    scores = sample.get("scores", {}) or {}
    s3 = scores.get(STAGE3_SCORER) or {}
    meta = s3.get("metadata") or {}
    return bool(meta.get("judge_parse_error")) or s3.get("value") == "N"


def judge_grade(sample: dict[str, Any]) -> Any:
    """The sample's Stage 3 grade (`1.0`/`0.0`/`N` or legacy `"C"`/`"P"`/`"I"`)."""
    scores = sample.get("scores", {}) or {}
    if STAGE3_SCORER in scores:
        val = (scores.get(STAGE3_SCORER) or {}).get("value", "N/A")
        if val == 1.0:
            return "PASS"
        if val == 0.0:
            return "FAIL"
        return val
    return (scores.get(JUDGE_SCORER, {}) or {}).get("value", "N/A")


def judge_passed(sample: dict[str, Any]) -> bool:
    """True when Stage 3 passed (`1.0` in 3-stage or `"C"` in legacy 2-stage)."""
    scores = sample.get("scores", {}) or {}
    if STAGE3_SCORER in scores:
        return (scores.get(STAGE3_SCORER) or {}).get("value") == 1.0
    return (scores.get(JUDGE_SCORER) or {}).get("value") == "C"


def sample_passed(sample: dict[str, Any]) -> bool:
    """A sample passes when Stage 1, Stage 2, and Stage 3 all passed."""
    return a2ui_scorer_passed(sample) and judge_passed(sample)


def _has_stage3_score(sample: dict[str, Any]) -> bool:
    scores = sample.get("scores", {}) or {}
    return STAGE3_SCORER in scores or JUDGE_SCORER in scores


def _has_both_scores(sample: dict[str, Any]) -> bool:
    """Returns True when `sample` carries both `a2ui_scorer` and judge scores."""
    scores = sample.get("scores", {}) or {}
    has_3stage = (
        STAGE1_SCORER in scores and STAGE2_SCORER in scores and STAGE3_SCORER in scores
    )
    has_legacy = A2UI_SCORER in scores and JUDGE_SCORER in scores
    return has_3stage or has_legacy


def _extract_inference_time(sample: dict[str, Any]) -> float | None:
    """Extracts model inference duration, never falling back to judge duration."""
    for event in sample.get("events", []):
        if event.get("event") == "model":
            duration = event.get("working_time") or event.get("duration")
            if duration is not None:
                return float(duration)
    meta_dur = (sample.get("metadata") or {}).get("inference_duration_seconds")
    return float(meta_dur) if meta_dur is not None else None


def compute_prompt_level_stats(
    samples: list[dict[str, Any]],
) -> dict[str, Any]:
    """Computes prompt-level mean, stderr, 95% CI half-width, and pass^k."""
    by_prompt: dict[str, list[bool]] = {}
    for idx, sample in enumerate(samples):
        key = str(
            sample.get("id")
            or (sample.get("metadata") or {}).get("name")
            or f"sample_{idx}"
        )
        by_prompt.setdefault(key, []).append(sample_passed(sample))

    n_prompts = len(by_prompt)
    if n_prompts == 0:
        return {
            "n_prompts": 0,
            "max_epochs": 0,
            "mean": 0.0,
            "stderr": 0.0,
            "ci95_half_width": 0.0,
            "pass_all_epochs": None,
        }

    prompt_means = [sum(outcomes) / len(outcomes) for outcomes in by_prompt.values()]
    mean = statistics.mean(prompt_means)
    se = statistics.stdev(prompt_means) / math.sqrt(n_prompts) if n_prompts > 1 else 0.0
    max_epochs = max(len(outcomes) for outcomes in by_prompt.values())
    pass_all_epochs = (
        sum(1 for outcomes in by_prompt.values() if all(outcomes)) / n_prompts
        if max_epochs > 1
        else None
    )
    return {
        "n_prompts": n_prompts,
        "max_epochs": max_epochs,
        "mean": mean,
        "stderr": se,
        "ci95_half_width": 1.96 * se,
        "pass_all_epochs": pass_all_epochs,
    }


def compute_oneshot_and_failure_stats(
    samples: list[dict[str, Any]],
) -> dict[str, Any]:
    """Computes one-shot success, compile_status counts, and Stage 1 failure buckets."""
    compile_counts = {"clean": 0, "repaired": 0, "failed": 0}
    failure_buckets = {"syntax": 0, "schema": 0, "graph": 0, "lifecycle": 0}
    failure_subbuckets: dict[str, int] = {}
    one_shot_passed = 0
    total = len(samples)

    for s in samples:
        meta = s.get("metadata") or {}
        status = meta.get("compile_status")
        if status in compile_counts:
            compile_counts[status] += 1
        elif stage1_passed(s):
            first_ok = meta.get("first_attempt_valid")
            if first_ok is None:
                first_ok = meta.get("subagent_pass_at_1", True)
            compile_counts["clean" if first_ok else "repaired"] += 1
        else:
            compile_counts["failed"] += 1

        first_default = meta.get("first_attempt_valid")
        if first_default is None:
            first_default = meta.get("subagent_pass_at_1", True)
        is_clean = status == "clean" if status is not None else bool(first_default)
        if is_clean and sample_passed(s):
            one_shot_passed += 1

        if not stage1_passed(s):
            s1_meta = ((s.get("scores") or {}).get(STAGE1_SCORER) or {}).get(
                "metadata"
            ) or {}
            cat = s1_meta.get("stage1_failure_category") or meta.get(
                "stage1_failure_category"
            )
            if cat in failure_buckets:
                failure_buckets[cat] += 1
            else:
                failure_buckets["syntax"] += 1
            sub = s1_meta.get("stage1_failure_subbucket") or meta.get(
                "stage1_failure_subbucket"
            )
            if isinstance(sub, str) and sub:
                failure_subbuckets[sub] = failure_subbuckets.get(sub, 0) + 1

    return {
        "total": total,
        "one_shot_passed": one_shot_passed,
        "one_shot_rate": (one_shot_passed / total) if total else 0.0,
        "compile_status_counts": compile_counts,
        "stage1_failure_breakdown": failure_buckets,
        "stage1_failure_subbuckets": failure_subbuckets,
    }


def _extract_input_tokens(
    sample: dict[str, Any], *, grading_model: str | None = None
) -> int | None:
    meta = sample.get("metadata") or {}
    for key in ("first_attempt_input_tokens", "inference_input_tokens"):
        val = meta.get(key)
        if isinstance(val, (int, float)):
            return int(val)
    usage = sample.get("model_usage") or {}
    resolved_grading = grading_model or meta.get("grading_model")
    if isinstance(usage, dict):
        total = 0
        for model_name, u in usage.items():
            if not isinstance(u, dict):
                continue
            if resolved_grading and model_name == resolved_grading and len(usage) > 1:
                continue
            total += int(u.get("input_tokens") or 0)
            total += int(u.get("input_tokens_cache_read") or 0)
            total += int(u.get("input_tokens_cache_write") or 0)
        if total > 0:
            return total
    return None


def _is_multi_turn_sample(sample: dict[str, Any]) -> bool:
    meta = sample.get("metadata") or {}
    if meta.get("cuj_category") == "multi_turn_edit":
        return True
    inp = sample.get("input")
    if isinstance(inp, list):
        user_turns = sum(
            1 for m in inp if isinstance(m, dict) and m.get("role") == "user"
        )
        return user_turns > 1 or len(inp) > 2
    return False


def compute_input_token_buckets(
    samples: list[dict[str, Any]],
    *,
    threshold: int = 8192,
    grading_model: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Slices sample pass rate by input token count (<=threshold vs >threshold) and turn depth."""
    buckets: dict[str, dict[str, int]] = {
        "single_turn_le_8k": {"passed": 0, "total": 0},
        "single_turn_gt_8k": {"passed": 0, "total": 0},
        "multi_turn_le_8k": {"passed": 0, "total": 0},
        "multi_turn_gt_8k": {"passed": 0, "total": 0},
    }
    for s in samples:
        tokens = _extract_input_tokens(s, grading_model=grading_model)
        if tokens is None:
            continue
        turn_prefix = "multi_turn" if _is_multi_turn_sample(s) else "single_turn"
        size_suffix = "gt_8k" if tokens > threshold else "le_8k"
        key = f"{turn_prefix}_{size_suffix}"
        buckets[key]["total"] += 1
        if sample_passed(s):
            buckets[key]["passed"] += 1

    out: dict[str, dict[str, Any]] = {}
    for key, counts in buckets.items():
        tot = counts["total"]
        out[key] = {
            "passed": counts["passed"],
            "total": tot,
            "rate": (counts["passed"] / tot) if tot else None,
        }
    return out


def extract_stage1_accuracy(log_data: dict[str, Any]) -> float:
    """Extracts the Stage 1 pass rate from parsed log data."""
    samples = log_data.get("samples") or []
    if samples:
        return sum(1 for s in samples if stage1_passed(s)) / len(samples)
    return extract_accuracy(log_data)


def extract_accuracy(log_data: dict[str, Any]) -> float:
    """Extracts the end-to-end pass rate from parsed JSON log data.

    Supports both 3-stage (`stage1_schema_scorer`, `stage2_assertions_scorer`,
    `stage3_rubric_judge`) and legacy 2-stage (`a2ui_scorer`,
    `measured_model_graded_qa`) logs. Never falls back to `scores[0]` when any
    sample is missing a Stage 3 score or recorded a judge parse error.
    """
    samples = log_data.get("samples") or []
    if samples:
        has_multi_stage = any(
            any(
                k in (s.get("scores") or {})
                for k in (STAGE1_SCORER, STAGE2_SCORER, STAGE3_SCORER, JUDGE_SCORER)
            )
            for s in samples
        )
        if has_multi_stage:
            if not all(_has_both_scores(s) for s in samples):
                raise ValueError(
                    "One or more samples are missing Stage 3 scores; refusing"
                    " to fall back to Stage 1 accuracy."
                )
            return sum(1 for s in samples if sample_passed(s)) / len(samples)

    scores = log_data.get("results", {}).get("scores", [])
    if not scores:
        raise ValueError("No scores found in log file.")

    metrics = scores[0].get("metrics", {})
    accuracy_obj = metrics.get("accuracy") or {}
    accuracy = accuracy_obj.get("value")

    if accuracy is None:
        raise ValueError("Could not find accuracy metric in log file.")

    return float(accuracy)


def extract_run_labels(log_data: dict[str, Any]) -> dict[str, str | None]:
    """Extracts the protocol version and strategy of an eval log.

    The values come from the task metadata, falling back to the task arguments.

    Args:
        log_data: Dictionary containing parsed evaluation log data.

    Returns:
        A dictionary with 'version' and 'strategy' keys. A value is None
        when the log does not record it.
    """
    eval_spec = log_data.get("eval", {}) or {}
    task_args = eval_spec.get("task_args", {}) or {}
    metadata = eval_spec.get("metadata", {}) or {}
    return {
        "version": metadata.get("version"),
        "strategy": metadata.get("strategy") or task_args.get("strategy"),
    }


def format_run_label(log_data: dict[str, Any]) -> str:
    """Formats a short label such as 'version=1.0, strategy=direct'."""
    labels = extract_run_labels(log_data)
    return ", ".join(f"{key}={value}" for key, value in labels.items() if value)


def _format_redacted_failure(sample: dict[str, Any]) -> str:
    """Formats a failure line with only stage and failure bucket for public CI."""
    scores = sample.get("scores", {}) or {}
    meta = sample.get("metadata") or {}
    parts: list[str] = []

    if not stage1_passed(sample):
        if STAGE1_SCORER in scores:
            s1_meta = (scores.get(STAGE1_SCORER) or {}).get("metadata") or {}
            cat = (
                s1_meta.get("stage1_failure_category")
                or meta.get("stage1_failure_category")
                or "syntax"
            )
            sub = s1_meta.get("stage1_failure_subbucket") or meta.get(
                "stage1_failure_subbucket"
            )
            bucket = f"{cat}/{sub}" if isinstance(sub, str) and sub else str(cat)
            parts.append(f"stage=1, bucket={bucket}")
        else:
            parts.append("stage=1/2, bucket=algorithmic")
    elif not stage2_passed(sample):
        parts.append("stage=2, bucket=assertions")

    if not judge_passed(sample):
        qa_score = (
            scores.get(STAGE3_SCORER)
            if STAGE3_SCORER in scores
            else scores.get(JUDGE_SCORER, {})
        ) or {}
        qa_expl = str(qa_score.get("explanation") or "")
        if is_judge_parse_error(sample):
            parts.append("stage=3, bucket=judge_parse_error")
        elif not (parts and qa_expl.startswith("Skipped LLM judge")):
            parts.append("stage=3, bucket=rubric")

    return "; ".join(parts) if parts else "stage=unknown, bucket=unknown"


def print_results_summary(
    log_data: dict[str, Any], *, redact_details: bool = False
) -> None:
    """Prints a summary of the evaluation results for each sample grouped by dataset.

    Args:
        log_data: Dictionary containing parsed evaluation log data.
        redact_details: When True, omits assertion values, validator messages,
            and judge reasoning so encrypted dataset content does not appear in
            public CI logs.
    """
    samples = log_data.get("samples", [])
    print("\n=== Evaluation Results Summary ===")
    run_label = format_run_label(log_data)
    if run_label:
        print(f"Run: {run_label}")

    # Group by dataset
    datasets: dict[str, list[dict[str, Any]]] = {}
    for sample in samples:
        d_name = sample.get("metadata", {}).get("dataset") or "default"
        datasets.setdefault(d_name, []).append(sample)

    all_durations = []
    dataset_stats: dict[str, dict[str, int]] = {}

    for d_name, d_samples in datasets.items():
        total = len(d_samples)
        passed = 0
        print(f"\n--- Dataset: {d_name} ---")
        for sample in d_samples:
            name = (
                sample.get("metadata", {}).get("name") or f"Sample {sample.get('id')}"
            )
            scores = sample.get("scores", {}) or {}

            # Algorithmic validity (Stage 1/2)
            a2ui_score = (
                scores.get(STAGE1_SCORER)
                if not stage1_passed(sample) and STAGE1_SCORER in scores
                else scores.get(STAGE2_SCORER)
                if STAGE2_SCORER in scores
                else scores.get(A2UI_SCORER, {})
            ) or {}
            a2ui_passed = a2ui_scorer_passed(sample)
            a2ui_str = "PASS" if a2ui_passed else "FAIL"

            # Judging results (Stage 3)
            qa_score = (
                scores.get(STAGE3_SCORER)
                if STAGE3_SCORER in scores
                else scores.get(JUDGE_SCORER, {})
            ) or {}
            qa_val = judge_grade(sample)

            inference_time = _extract_inference_time(sample)
            inference_time_str = (
                f"{inference_time:.2f}s" if inference_time is not None else "N/A"
            )

            passed_sample = sample_passed(sample)
            if passed_sample:
                passed += 1

            print(
                f"{name:<25} | Algorithmic: {a2ui_str:<4} | Judging: {str(qa_val):<4} |"
                f" Inference Time: {inference_time_str}"
            )

            if not passed_sample:
                if redact_details:
                    print(
                        f"  [Failure]: {_format_redacted_failure(sample)}"
                        " (see encrypted eval-logs artifact for details)"
                    )
                else:
                    if not a2ui_passed:
                        print("  [Algorithmic Failure Reason]:")
                        expl = (
                            a2ui_score.get("explanation") or "No explanation provided."
                        )
                        for line in str(expl).splitlines():
                            print(f"    {line}")
                    if not judge_passed(sample):
                        print(f"  [Judging Failure Reason (Grade {qa_val})]:")
                        expl = qa_score.get("explanation") or "No explanation provided."
                        for line in str(expl).splitlines():
                            print(f"    {line}")

            if inference_time is not None:
                all_durations.append(float(inference_time))

        dataset_stats[d_name] = {"passed": passed, "total": total}

    print("\n==================================")
    print("Dataset Summary:")
    for d_name, stats in dataset_stats.items():
        pct = (stats["passed"] / stats["total"] * 100) if stats["total"] else 0.0
        print(f"  {d_name:<16}: {stats['passed']}/{stats['total']} passed ({pct:.2f}%)")

    stats = compute_prompt_level_stats(samples)
    if stats["n_prompts"] > 0:
        ci_line = (
            f"Prompt-Level Pass Rate: {stats['mean'] * 100:.1f}%"
            f" ± {stats['ci95_half_width'] * 100:.1f}% (95% CI, n={stats['n_prompts']})"
        )
        if stats["pass_all_epochs"] is not None:
            ci_line += (
                f" | pass^{stats['max_epochs']}: {stats['pass_all_epochs'] * 100:.1f}%"
            )
        print(ci_line)
    parse_errors = sum(1 for s in samples if is_judge_parse_error(s))
    if parse_errors:
        print(f"Judge Parse Errors: {parse_errors}/{len(samples)}")
    diag = compute_oneshot_and_failure_stats(samples)
    if diag["total"] > 0:
        cc = diag["compile_status_counts"]
        fb = diag["stage1_failure_breakdown"]
        print(
            f"One-Shot Success: {diag['one_shot_passed']}/{diag['total']}"
            f" ({diag['one_shot_rate'] * 100:.1f}%) | Compile: clean={cc['clean']},"
            f" repaired={cc['repaired']}, failed={cc['failed']}"
        )
        if any(fb.values()):
            sub = diag.get("stage1_failure_subbuckets") or {}
            sub_str = (
                " (" + ", ".join(f"{k}={v}" for k, v in sorted(sub.items())) + ")"
                if sub
                else ""
            )
            print(
                f"Stage 1 Failures: syntax={fb['syntax']}, schema={fb['schema']},"
                f" graph={fb['graph']}, lifecycle={fb['lifecycle']}{sub_str}"
            )
    if all_durations:
        avg_duration = statistics.mean(all_durations)
        med_duration = statistics.median(all_durations)
        print(
            f"Inference Time - Average: {avg_duration:.2f}s | Median:"
            f" {med_duration:.2f}s"
        )
    print("==================================")


def _numeric_metadata_values(samples: list[dict[str, Any]], key: str) -> list[float]:
    """Collects non-null numeric metadata values for `key` across `samples`."""
    values: list[float] = []
    for sample in samples:
        raw = (sample.get("metadata") or {}).get(key)
        if raw is not None:
            values.append(float(raw))
    return values


def _median_unless_cached(values: list[float], cached: bool) -> float | None:
    """Returns `statistics.median(values)` when non-empty and not `cached`."""
    if not values or cached:
        return None
    return statistics.median(values)


def _empty_strategy_summary() -> dict[str, Any]:
    """Returns the zeroed `strategy_summary` dictionary for an empty log."""
    return {
        "total_samples": 0,
        "algorithmic_pass_rate": 0.0,
        "judge_pass_rate": 0.0,
        "combined_pass_rate": 0.0,
        "median_input_tokens": None,
        "median_output_tokens": None,
        "median_duration_seconds": None,
        "cached": False,
    }


def strategy_summary(log_data: dict[str, Any]) -> dict[str, Any]:
    """Computes aggregate performance metrics for a strategy run.

    Args:
        log_data: Parsed Inspect AI evaluation log dictionary.

    Returns:
        Dictionary of pass rates, median token counts, latencies, and any
        strategy-contributed summary fields.
    """
    samples = log_data.get("samples") or []
    total = len(samples)
    if not total:
        return _empty_strategy_summary()

    labels = extract_run_labels(log_data)
    a2ui_pass_cnt = sum(1 for s in samples if a2ui_scorer_passed(s))
    judge_pass_cnt = sum(1 for s in samples if judge_passed(s))
    both_pass_cnt = sum(1 for s in samples if sample_passed(s))

    inputs = _numeric_metadata_values(samples, "inference_input_tokens")
    cached = bool(inputs and any(tok == 0.0 for tok in inputs))
    uncached_samples = (
        [
            s
            for s in samples
            if (s.get("metadata") or {}).get("inference_input_tokens") not in (0, 0.0)
        ]
        if cached
        else samples
    )
    uncached_inputs = _numeric_metadata_values(
        uncached_samples, "inference_input_tokens"
    )
    uncached_outputs = _numeric_metadata_values(
        uncached_samples, "inference_output_tokens"
    )
    uncached_durations = _numeric_metadata_values(
        uncached_samples, "inference_duration_seconds"
    )

    summary: dict[str, Any] = {
        "total_samples": total,
        "algorithmic_pass_rate": a2ui_pass_cnt / total,
        "judge_pass_rate": judge_pass_cnt / total,
        "combined_pass_rate": both_pass_cnt / total,
        "median_input_tokens": (
            statistics.median(uncached_inputs) if uncached_inputs else None
        ),
        "median_output_tokens": (
            statistics.median(uncached_outputs) if uncached_outputs else None
        ),
        "median_duration_seconds": (
            statistics.median(uncached_durations) if uncached_durations else None
        ),
        "cached": cached,
    }
    summary.update(collect_strategy_summary(samples, strategy=labels.get("strategy")))
    return summary


def generate_markdown_summary(
    log_data: dict[str, Any],
    accuracy_percentage: float,
    threshold: float,
    *,
    stage1_percentage: float | None = None,
    stage1_threshold: float = 0.0,
    redact_details: bool = False,
) -> str:
    """Generates a markdown summary of the evaluation results.

    Args:
        log_data: Dictionary containing parsed evaluation log data.
        accuracy_percentage: Pass percentage achieved in the evaluation.
        threshold: Minimum pass percentage required by CI.
        stage1_percentage: Optional Stage 1 pass percentage.
        stage1_threshold: Minimum Stage 1 pass percentage required by CI.
        redact_details: When True, omits assertion values, validator messages,
            and judge reasoning so encrypted dataset content does not appear in
            public CI issues.

    Returns:
        A formatted markdown string summarizing evaluation performance.
    """
    eval_spec = log_data.get("eval", {}) or {}
    task_name = eval_spec.get("task", "Unknown Task")
    model_name = eval_spec.get("model", "Unknown Model")
    labels = extract_run_labels(log_data)
    run_label = format_run_label(log_data)

    stage1_ok = (
        True
        if stage1_percentage is None or stage1_threshold <= 0.0
        else stage1_percentage >= stage1_threshold
    )
    status_str = "PASS" if (accuracy_percentage >= threshold and stage1_ok) else "FAIL"

    lines = []
    heading = f"### Evaluation Summary: {task_name}"
    if run_label:
        heading += f" ({run_label})"
    lines.append(heading)
    lines.append(f"- **Status**: {status_str}")
    if labels["version"]:
        lines.append(f"- **Protocol Version**: `{labels['version']}`")
    if labels["strategy"]:
        lines.append(f"- **Strategy**: `{labels['strategy']}`")
    lines.append(f"- **Model**: `{model_name}`")
    lines.append(
        f"- **Pass Percentage**: `{accuracy_percentage:.2f}%` (Threshold:"
        f" `{threshold:.2f}%`)"
    )
    if stage1_percentage is not None and stage1_threshold > 0.0:
        lines.append(
            f"- **Stage 1 Pass Percentage**: `{stage1_percentage:.2f}%`"
            f" (Threshold: `{stage1_threshold:.2f}%`)"
        )
    lines.append("")

    samples = log_data.get("samples", []) or []
    stats = compute_prompt_level_stats(samples)
    if stats["n_prompts"] > 0:
        ci_text = (
            f"`{stats['mean'] * 100:.1f}% ± {stats['ci95_half_width'] * 100:.1f}%`"
            f" (95% CI, `n={stats['n_prompts']}`)"
        )
        if stats["pass_all_epochs"] is not None:
            ci_text += (
                f", `pass^{stats['max_epochs']}={stats['pass_all_epochs'] * 100:.1f}%`"
            )
        lines.append(f"- **Prompt-Level CI**: {ci_text}")
    parse_errors = sum(1 for s in samples if is_judge_parse_error(s))
    if parse_errors:
        lines.append(f"- **Judge Parse Errors**: `{parse_errors}`")
    lines.append("")

    # Dataset performance summary table
    datasets: dict[str, list[dict[str, Any]]] = {}
    for sample in samples:
        d_name = sample.get("metadata", {}).get("dataset") or "default"
        datasets.setdefault(d_name, []).append(sample)

    if any(k != "default" for k in datasets.keys()):
        lines.append("#### Dataset Performance Summary")
        lines.append(
            "| Dataset Name | Total Samples | Stage 1 Pass Rate | Stage 2 Pass"
            " Rate | Judging Pass Rate | Dataset Pass Rate |"
        )
        lines.append("| :--- | :---: | :---: | :---: | :---: | :---: |")

        for d_name, d_samples in datasets.items():
            total = len(d_samples)
            s1_pass_cnt = sum(1 for s in d_samples if stage1_passed(s))
            s2_pass_cnt = sum(1 for s in d_samples if stage2_passed(s))
            qa_pass_cnt = sum(1 for s in d_samples if judge_passed(s))
            both_pass_cnt = sum(1 for s in d_samples if sample_passed(s))
            s1_pct = (s1_pass_cnt / total * 100) if total else 0.0
            s2_pct = (s2_pass_cnt / total * 100) if total else 0.0
            qa_pct = (qa_pass_cnt / total * 100) if total else 0.0
            both_pct = (both_pass_cnt / total * 100) if total else 0.0
            lines.append(
                f"| `{d_name}` | {total} | {s1_pct:.1f}% | {s2_pct:.1f}% |"
                f" {qa_pct:.1f}% | {both_pct:.1f}% |"
            )
        lines.append("")

    diag = compute_oneshot_and_failure_stats(samples)
    if diag["total"] > 0:
        cc = diag["compile_status_counts"]
        fb = diag["stage1_failure_breakdown"]
        lines.append("#### One-Shot & Stage 1 Diagnostics")
        lines.append(
            f"- **One-Shot Success**: {diag['one_shot_passed']}/{diag['total']}"
            f" ({diag['one_shot_rate'] * 100:.1f}%) — compile status:"
            f" `clean={cc['clean']}`, `repaired={cc['repaired']}`,"
            f" `failed={cc['failed']}`"
        )
        if any(fb.values()):
            sub = diag.get("stage1_failure_subbuckets") or {}
            sub_str = (
                " (sub-buckets: "
                + ", ".join(f"`{k}={v}`" for k, v in sorted(sub.items()))
                + ")"
                if sub
                else ""
            )
            lines.append(
                f"- **Stage 1 Failure Breakdown**: `syntax={fb['syntax']}`,"
                f" `schema={fb['schema']}`, `graph={fb['graph']}`,"
                f" `lifecycle={fb['lifecycle']}`{sub_str}"
            )
        task_meta = eval_spec.get("metadata") or {}
        task_args = eval_spec.get("task_args") or {}
        grading_model = task_meta.get("grading_model") or task_args.get("grading_model")
        token_buckets = compute_input_token_buckets(
            samples, grading_model=grading_model
        )
        non_empty = {k: v for k, v in token_buckets.items() if v["total"] > 0}
        if non_empty:
            lines.append("")
            lines.append("| Input Token Bucket | Passed | Total | Pass Rate |")
            lines.append("| :--- | :---: | :---: | :---: |")
            for b_name, b_stats in non_empty.items():
                rate_str = f"{b_stats['rate'] * 100:.1f}%"
                lines.append(
                    f"| `{b_name}` | {b_stats['passed']} | {b_stats['total']} |"
                    f" {rate_str} |"
                )
        lines.append("")

    extra_columns = collect_sample_columns(samples, strategy=labels.get("strategy"))

    lines.append("#### Sample Results")
    headers = [
        "Sample / Task",
        "Algorithmic",
        "Judging",
        "Inference Time",
        *(header for header, _ in extra_columns),
        "Status",
    ]
    alignments = [":---", *(":---:" for _ in headers[1:])]
    lines.append("| " + " | ".join(headers) + " |")
    lines.append("| " + " | ".join(alignments) + " |")

    failures = []

    for sample in samples:
        name = sample.get("metadata", {}).get("name") or f"Sample {sample.get('id')}"
        scores = sample.get("scores", {}) or {}

        a2ui_score = (
            scores.get(STAGE1_SCORER)
            if not stage1_passed(sample) and STAGE1_SCORER in scores
            else scores.get(STAGE2_SCORER)
            if STAGE2_SCORER in scores
            else scores.get(A2UI_SCORER, {})
        ) or {}
        a2ui_passed = a2ui_scorer_passed(sample)
        a2ui_str = "PASS" if a2ui_passed else "FAIL"

        qa_score = (
            scores.get(STAGE3_SCORER)
            if STAGE3_SCORER in scores
            else scores.get(JUDGE_SCORER, {})
        ) or {}
        qa_val = judge_grade(sample)

        inference_time = _extract_inference_time(sample)
        inference_time_str = (
            f"{inference_time:.2f}s" if inference_time is not None else "N/A"
        )

        passed_sample = sample_passed(sample)
        sample_status_str = "PASS" if passed_sample else "FAIL"

        cells = [
            name,
            a2ui_str,
            str(qa_val),
            inference_time_str,
            *(formatter(sample) for _, formatter in extra_columns),
            sample_status_str,
        ]
        lines.append("| " + " | ".join(cells) + " |")

        if not passed_sample:
            failures.append((
                sample,
                name,
                a2ui_passed,
                a2ui_score.get("explanation"),
                judge_passed(sample),
                qa_val,
                qa_score.get("explanation"),
            ))

    lines.append("")

    if failures:
        lines.append("#### Failure Details")
        if redact_details:
            lines.append(
                "_Detailed assertion values and judge reasoning are omitted from"
                " public CI output; inspect the encrypted `eval-logs` artifact"
                " for full traces._"
            )
            lines.append("")
            for sample, name, *_ in failures:
                lines.append(f"- `{name}`: {_format_redacted_failure(sample)}")
            lines.append("")
        else:
            for (
                _sample,
                name,
                a2ui_passed,
                a2ui_expl,
                j_passed,
                qa_val,
                qa_expl,
            ) in failures:
                lines.append(f"##### {name}")
                if not a2ui_passed:
                    lines.append("- **Algorithmic Failure Reason**:")
                    if a2ui_expl:
                        for line in str(a2ui_expl).strip().splitlines():
                            lines.append(f"  > {line}")
                    else:
                        lines.append("  > No explanation provided.")
                if not j_passed:
                    lines.append(f"- **Judging Failure Reason (Grade {qa_val})**:")
                    if qa_expl:
                        for line in str(qa_expl).strip().splitlines():
                            lines.append(f"  > {line}")
                    else:
                        lines.append("  > No explanation provided.")
                lines.append("")

    return "\n".join(lines)


def load_log_data(log_path: str) -> dict[str, Any]:
    """Loads and parses Inspect AI evaluation log JSON data using inspect log dump.

    Args:
        log_path: Path to the .eval log file.

    Returns:
        A dictionary containing parsed evaluation log data.
    """
    dump_cmd = ["uv", "run", "inspect", "log", "dump", log_path]
    dump_output = subprocess.check_output(dump_cmd, text=True)
    result: dict[str, Any] = json.loads(dump_output)
    return result


def main() -> None:
    """Main entrypoint for reporting evaluation results."""
    parser = argparse.ArgumentParser(
        description="Report results from an Inspect AI eval log file."
    )
    parser.add_argument("log", type=str, help="Path to the .eval log file.")
    parser.add_argument(
        "--redact-details",
        action="store_true",
        help="Omit failure explanations and judge reasoning (stage and bucket only).",
    )
    args = parser.parse_args()

    if not os.path.exists(args.log):
        print(f"Error: Log file not found: {args.log}", file=sys.stderr)
        sys.exit(1)

    print(f"Processing log file: {args.log}")

    try:
        log_data = load_log_data(args.log)
        print_results_summary(log_data, redact_details=args.redact_details)
        accuracy = extract_accuracy(log_data)
        percentage = accuracy * 100
        print(f"Pass percentage: {percentage:.2f}%")
        sys.exit(0)
    except (subprocess.CalledProcessError, ValueError) as e:
        print(f"Error processing log file: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
