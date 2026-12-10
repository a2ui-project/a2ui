# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Stdlib-only strategy reporting hooks for eval summary and comparison CLIs.

Kept free of `inspect_ai` and `a2ui` imports so standalone CLI scripts such as
`eval/bin/run_ci_evals.py` and `eval/bin/report_evals.py` can run under system
Python without activating the eval virtualenv.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
import statistics
from typing import Any

SampleColumn = tuple[str, Callable[[Mapping[str, Any]], str]]

_DECISION_METADATA_KEYS: tuple[str, ...] = (
    "decision_backend",
    "decision_model_id",
    "decision_latency_ms",
    "decision_calls",
    "decision_fallback",
    "decision_tier",
    "decision_template_id",
)


def _has_decision_metadata(samples: Sequence[Mapping[str, Any]]) -> bool:
    """Returns True when any sample carries decision strategy metadata."""
    for sample in samples:
        meta = sample.get("metadata") or {}
        if any(meta.get(key) is not None for key in _DECISION_METADATA_KEYS):
            return True
    return False


def _first_meta_str(samples: Sequence[Mapping[str, Any]], key: str) -> str | None:
    """Returns the first truthy string value for `key` in sample metadata."""
    for sample in samples:
        val = (sample.get("metadata") or {}).get(key)
        if val:
            return str(val)
    return None


def _numeric_meta(samples: Sequence[Mapping[str, Any]], key: str) -> list[float]:
    """Collects non-null numeric metadata values for `key` across `samples`."""
    values: list[float] = []
    for sample in samples:
        val = (sample.get("metadata") or {}).get(key)
        if val is not None:
            values.append(float(val))
    return values


def decision_summarize_samples(
    samples: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Extracts decision-specific aggregate metrics for `report_evals.strategy_summary`."""
    if not samples or not _has_decision_metadata(samples):
        return {}

    decision_lats = _numeric_meta(samples, "decision_latency_ms")
    decision_calls = _numeric_meta(samples, "decision_calls")
    fallback_count = sum(
        1 for s in samples if (s.get("metadata") or {}).get("decision_fallback")
    )
    return {
        "median_decision_latency_ms": (
            statistics.median(decision_lats) if decision_lats else None
        ),
        "round_trips_per_surface": (
            statistics.mean(decision_calls) if decision_calls else None
        ),
        "fallback_rate": fallback_count / len(samples),
        "decision_backend": _first_meta_str(samples, "decision_backend"),
        "decision_model_id": _first_meta_str(samples, "decision_model_id"),
    }


def decision_group_variant(samples: Sequence[Mapping[str, Any]]) -> str | None:
    """Returns the decision backend name used by `samples`, if any."""
    for sample in samples:
        backend = (sample.get("metadata") or {}).get("decision_backend")
        if backend:
            return str(backend)
    return None


def _format_decision_path(sample: Mapping[str, Any]) -> str:
    """Formats the `Path` column cell from `decision_tier` and `decision_template_id`."""
    meta = sample.get("metadata") or {}
    tier = meta.get("decision_tier") or "-"
    template_id = meta.get("decision_template_id") or "-"
    return f"{tier} · {template_id}"


def _format_decision_ms(sample: Mapping[str, Any]) -> str:
    """Formats the `Decision ms` column cell from `decision_latency_ms`."""
    meta = sample.get("metadata") or {}
    dec_ms = meta.get("decision_latency_ms")
    return f"{float(dec_ms):.1f}ms" if dec_ms is not None else "-"


def decision_sample_columns(
    samples: Sequence[Mapping[str, Any]],
) -> list[tuple[str, Callable[[Mapping[str, Any]], str]]]:
    """Returns extra markdown summary columns when `samples` carry decision metadata."""
    if not any(
        (s.get("metadata") or {}).get("decision_tier")
        or (s.get("metadata") or {}).get("decision_template_id")
        or (s.get("metadata") or {}).get("decision_backend")
        or (s.get("metadata") or {}).get("decision_latency_ms") is not None
        for s in samples
    ):
        return []
    return [
        ("Path", _format_decision_path),
        ("Decision ms", _format_decision_ms),
    ]


@dataclass(frozen=True)
class StrategyReportHooks:
    """Optional strategy-specific hooks for eval summary and comparison reports."""

    summarize_samples: (
        Callable[[Sequence[Mapping[str, Any]]], dict[str, Any]] | None
    ) = None
    group_variant: Callable[[Sequence[Mapping[str, Any]]], str | None] | None = None
    sample_columns: (
        Callable[[Sequence[Mapping[str, Any]]], Sequence[SampleColumn]] | None
    ) = None


STRATEGY_REPORT_HOOKS: dict[str, StrategyReportHooks] = {
    "decision": StrategyReportHooks(
        summarize_samples=decision_summarize_samples,
        group_variant=decision_group_variant,
        sample_columns=decision_sample_columns,
    ),
}


def _matching_report_hooks(strategy: str | None) -> Sequence[StrategyReportHooks]:
    """Returns the report hooks applicable to `strategy` (or all hooks if unset)."""
    if strategy is not None:
        hook = STRATEGY_REPORT_HOOKS.get(strategy)
        return (hook,) if hook is not None else ()
    return tuple(STRATEGY_REPORT_HOOKS.values())


def collect_strategy_summary(
    samples: Sequence[Mapping[str, Any]],
    strategy: str | None = None,
) -> dict[str, Any]:
    """Collects strategy-specific aggregate summary fields for `samples`."""
    merged: dict[str, Any] = {}
    for hook in _matching_report_hooks(strategy):
        if hook.summarize_samples is not None:
            merged.update(hook.summarize_samples(samples))
    return merged


def collect_sample_columns(
    samples: Sequence[Mapping[str, Any]],
    strategy: str | None = None,
) -> list[SampleColumn]:
    """Collects extra markdown summary columns contributed by strategy hooks."""
    columns: list[SampleColumn] = []
    for hook in _matching_report_hooks(strategy):
        if hook.sample_columns is not None:
            columns.extend(hook.sample_columns(samples))
    return columns


def collect_group_variant(
    samples: Sequence[Mapping[str, Any]],
    strategy: str | None = None,
) -> str | None:
    """Returns an optional strategy-defined grouping variant label for `samples`."""
    for hook in _matching_report_hooks(strategy):
        if hook.group_variant is not None:
            variant = hook.group_variant(samples)
            if variant:
                return variant
    return None


__all__ = [
    "STRATEGY_REPORT_HOOKS",
    "SampleColumn",
    "StrategyReportHooks",
    "collect_group_variant",
    "collect_sample_columns",
    "collect_strategy_summary",
    "decision_group_variant",
    "decision_sample_columns",
    "decision_summarize_samples",
]
