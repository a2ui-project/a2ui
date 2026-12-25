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

"""Compares evaluation results across inference strategies from Inspect AI eval logs."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
from typing import Any, Sequence

BIN_DIR = Path(__file__).parent.resolve()
EVAL_DIR = BIN_DIR.parent
for _path in (BIN_DIR, EVAL_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from a2ui_eval.report_hooks import collect_group_variant  # noqa: E402
from report_evals import extract_run_labels, load_log_data, strategy_summary  # noqa: E402


def find_eval_logs(paths: Sequence[str]) -> list[str]:
    """Finds all `.eval` log files from a sequence of file or directory paths.

    Args:
        paths: Sequence of `.eval` file paths or directory paths to scan.

    Returns:
        Sorted list of discovered `.eval` log file paths.
    """
    seen: set[Path] = set()
    eval_files: list[str] = []
    for raw_path in paths:
        path = Path(raw_path)
        candidates = (
            sorted(path.rglob("*.eval"))
            if path.is_dir()
            else ([path] if path.is_file() and path.suffix == ".eval" else [])
        )
        for child in candidates:
            resolved = child.resolve()
            if resolved not in seen:
                seen.add(resolved)
                eval_files.append(str(child))
    return sorted(eval_files)


def _extract_model_and_dataset(
    data: dict[str, Any], samples: Sequence[dict[str, Any]]
) -> tuple[str, str]:
    """Extracts `(model, dataset)` group identifiers from an eval log."""
    eval_spec = data.get("eval", {}) or {}
    task_args = eval_spec.get("task_args", {}) or {}
    model = str(eval_spec.get("model") or "unknown")
    raw_dataset = task_args.get("dataset")
    if raw_dataset:
        dataset = str(raw_dataset)
    else:
        ds_names = sorted({
            str((s.get("metadata") or {}).get("dataset"))
            for s in samples
            if (s.get("metadata") or {}).get("dataset")
        })
        dataset = ",".join(ds_names) if ds_names else "unknown"
    return model, dataset


def _extract_run_slice(
    data: dict[str, Any],
) -> tuple[str, str, str, int, bool]:
    """Extracts `(split, track, tags, max_validation_retries, no_judge)` from metadata."""
    eval_spec = data.get("eval", {}) or {}
    meta = eval_spec.get("metadata", {}) or {}
    split = str(meta.get("split") or "all")
    track = str(meta.get("track") or "all")
    raw_tags = meta.get("tags")
    if isinstance(raw_tags, str):
        tags_list = sorted({t.strip() for t in raw_tags.split(",") if t.strip()})
    elif isinstance(raw_tags, Sequence):
        tags_list = sorted({str(t).strip() for t in raw_tags if str(t).strip()})
    else:
        tags_list = []
    tags = ",".join(tags_list)
    max_validation_retries = int(meta.get("max_validation_retries") or 0)
    no_judge = bool(meta.get("no_judge") or False)
    return split, track, tags, max_validation_retries, no_judge


def summarize_log_groups(
    log_paths: Sequence[str],
) -> list[dict[str, Any]]:
    """Loads eval logs and groups summaries by strategy, model, dataset, and run slice.

    Args:
        log_paths: Sequence of `.eval` log file paths to load and aggregate.

    Returns:
        List of per-group summary dictionaries sorted by group key.
    """
    groups: dict[
        tuple[
            str,
            str | None,
            str | None,
            str | None,
            str,
            str,
            str,
            str,
            str,
            int,
            bool,
            str | None,
        ],
        list[dict[str, Any]],
    ] = {}
    group_files: dict[tuple[Any, ...], list[str]] = {}
    for path in log_paths:
        try:
            data = load_log_data(path)
        except Exception as e:  # pylint: disable=broad-exception-caught
            print(f"Warning: could not load {path}: {e}", file=sys.stderr)
            continue
        labels = extract_run_labels(data)
        version = labels.get("version") or "unknown"
        raw_strategy = labels.get("strategy")
        subagent_format = None
        if raw_strategy == "subagent_tool":
            spec = data.get("eval") or {}
            subagent_format = (spec.get("metadata") or {}).get("subagent_format") or (
                spec.get("task_args") or {}
            ).get("subagent_format")
        samples = data.get("samples") or []
        variant = collect_group_variant(samples, strategy=raw_strategy)
        decision_model_id = next(
            (
                str(val)
                for s in samples
                if (val := (s.get("metadata") or {}).get("decision_model_id"))
            ),
            None,
        )
        model, dataset = _extract_model_and_dataset(data, samples)
        split, track, tags, max_validation_retries, no_judge = _extract_run_slice(data)
        key = (
            version,
            raw_strategy,
            variant,
            decision_model_id,
            model,
            dataset,
            split,
            track,
            tags,
            max_validation_retries,
            no_judge,
            subagent_format,
        )
        group_files.setdefault(key, []).append(path)
        groups.setdefault(key, []).extend(
            {"scores": s.get("scores"), "metadata": s.get("metadata")} for s in samples
        )

    rows: list[dict[str, Any]] = []
    for key, samples in sorted(
        groups.items(),
        key=lambda kv: (
            kv[0][0],
            kv[0][1] or "",
            kv[0][2] or "",
            kv[0][3] or "",
            kv[0][4],
            kv[0][5],
            kv[0][6],
            kv[0][7],
            kv[0][8],
            kv[0][9],
            kv[0][10],
            kv[0][11] or "",
        ),
    ):
        (
            version,
            raw_strategy,
            variant,
            _decision_model_id,
            model,
            dataset,
            split,
            track,
            tags,
            max_validation_retries,
            no_judge,
            subagent_format,
        ) = key
        matched_files = group_files[key]
        if len(matched_files) > 1:
            print(
                f"Warning: aggregating {len(matched_files)} .eval files for"
                f" strategy={raw_strategy or 'unknown'} model={model}"
                f" dataset={dataset}; pass a dedicated --log-dir per"
                " comparison to avoid folding repeated runs.",
                file=sys.stderr,
            )
        synthetic_log = {
            "eval": {
                "model": model,
                "task_args": {"dataset": dataset},
                "metadata": {"version": version, "strategy": raw_strategy},
            },
            "samples": samples,
        }
        summary = strategy_summary(synthetic_log)
        rows.append({
            "version": version,
            "strategy": raw_strategy or "unknown",
            "model": model,
            "dataset": dataset,
            "split": split,
            "track": track,
            "tags": tags,
            "max_validation_retries": max_validation_retries,
            "no_judge": no_judge,
            "subagent_format": subagent_format,
            "decision_backend": variant,
            "decision_model_id": summary.get("decision_model_id"),
            "total_samples": summary["total_samples"],
            "algorithmic_pass_rate": summary["algorithmic_pass_rate"],
            "judge_pass_rate": summary["judge_pass_rate"],
            "combined_pass_rate": summary["combined_pass_rate"],
            "median_input_tokens": summary["median_input_tokens"],
            "median_output_tokens": summary["median_output_tokens"],
            "median_duration_seconds": summary["median_duration_seconds"],
            "median_decision_latency_ms": summary.get("median_decision_latency_ms"),
            "round_trips_per_surface": summary.get("round_trips_per_surface"),
            "fallback_rate": summary.get("fallback_rate", 0.0),
            "cached": summary["cached"],
        })
    return rows


def _fmt_opt(value: float | None, fmt: str) -> str:
    """Formats an optional numeric value or returns `-` when None."""
    return fmt.format(value) if value is not None else "-"


def _format_table_row(r: dict[str, Any]) -> str:
    """Formats one summary dict into a Markdown table row."""
    strategy = r["strategy"]
    if r.get("subagent_format"):
        strategy = f"{strategy} ({r['subagent_format']})"
    backend = r["decision_backend"]
    decision_model_id = r.get("decision_model_id")
    if backend and decision_model_id and decision_model_id != backend:
        backend_str = f"`{backend} ({decision_model_id})`"
    elif backend:
        backend_str = f"`{backend}`"
    else:
        backend_str = "-"
    model_str = f"`{r.get('model') or 'unknown'}`"
    dataset_str = f"`{r.get('dataset') or 'unknown'}`"
    in_tok_str = _fmt_opt(r["median_input_tokens"], "{:.0f}")
    out_tok_str = _fmt_opt(r["median_output_tokens"], "{:.0f}")
    dur_str = _fmt_opt(r["median_duration_seconds"], "{:.2f}s")
    dec_str = _fmt_opt(r["median_decision_latency_ms"], "{:.1f}ms")
    cached_str = "yes" if r["cached"] else "no"
    return (
        f"| `{strategy}` | `{r['version']}` | {model_str} |"
        f" {dataset_str} | {backend_str} |"
        f" {r['total_samples']} | {r['algorithmic_pass_rate'] * 100:.1f}% |"
        f" {r['judge_pass_rate'] * 100:.1f}% |"
        f" {r['combined_pass_rate'] * 100:.1f}% | {in_tok_str} |"
        f" {out_tok_str} | {dur_str} | {dec_str} | {cached_str} |"
    )


def render_markdown_table(rows: Sequence[dict[str, Any]]) -> str:
    """Formats comparison rows into a Markdown table.

    Args:
        rows: Sequence of group summary dictionaries from `summarize_log_groups`.

    Returns:
        Formatted Markdown comparison table string.
    """
    if not rows:
        return "No evaluation logs found."

    lines = [
        (
            "| Strategy | Version | Model | Dataset | Backend | Samples |"
            " S1/2 Pass | Judge C | Combined | In Tok | Out Tok | Duration |"
            " Decision ms | Cached |"
        ),
        (
            "| :--- | :---: | :--- | :--- | :---: | :---: | :---: | :---: |"
            " :---: | :---: | :---: | :---: | :---: | :---: |"
        ),
    ]
    lines.extend(_format_table_row(r) for r in rows)
    return "\n".join(lines)


def main(argv: Sequence[str] | None = None) -> int:
    """Runs the CLI entrypoint for `compare_strategies`.

    Args:
        argv: Optional sequence of CLI argument tokens.

    Returns:
        Process exit code (`0` on success).
    """
    parser = argparse.ArgumentParser(
        description=(
            "Compare evaluation results across strategies from Inspect AI eval logs."
        )
    )
    parser.add_argument(
        "paths",
        nargs="+",
        help="Path(s) to .eval log files or directories containing them.",
    )
    parser.add_argument(
        "--json",
        dest="json_out",
        type=str,
        default=None,
        help="Optional path to write comparison summary as JSON.",
    )
    args = parser.parse_args(argv)

    log_files = find_eval_logs(args.paths)
    if not log_files:
        print(f"No .eval files found in {args.paths}", file=sys.stderr)
        return 1

    rows = summarize_log_groups(log_files)
    table = render_markdown_table(rows)
    print(table)

    if args.json_out:
        os.makedirs(os.path.dirname(os.path.abspath(args.json_out)), exist_ok=True)
        with open(args.json_out, "w", encoding="utf-8") as f:
            json.dump(rows, f, indent=2)

    return 0


if __name__ == "__main__":
    sys.exit(main())
