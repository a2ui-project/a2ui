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

"""Pytest configuration for the a2ui_agent conformance tests."""

from __future__ import annotations

from collections.abc import Generator, Sequence
import json
import os
from pathlib import Path
from typing import Any

import pytest

from .test_scaling_conformance import SCALING_SKIP_REASON


def _extract_case_identity(item: pytest.Item) -> tuple[str, str] | None:
    """Returns `(suite, case_name)` for a parameterized conformance item."""
    callspec = getattr(item, "callspec", None)
    params = getattr(callspec, "params", None)
    if not isinstance(params, dict):
        return None
    suite = params.get("suite")
    if not isinstance(suite, str) or not suite:
        return None
    normalized_suite = suite.replace("\\", "/")
    name = params.get("name")
    if isinstance(name, str) and name:
        return normalized_suite, name
    case = params.get("case") or params.get("test_case")
    if isinstance(case, dict):
        case_name = case.get("id") or case.get("name")
        if isinstance(case_name, str) and case_name:
            return normalized_suite, case_name
    else:
        case_id = getattr(case, "id", None) or getattr(case, "name", None)
        if isinstance(case_id, str) and case_id:
            return normalized_suite, case_id
    return None


_MANIFEST_RECORDS: dict[tuple[str, str], dict[str, tuple[str, str | None]]] = {}


def _combine_outcomes(
    outcomes: dict[str, tuple[str, str | None]],
) -> tuple[str, str | None]:
    """Combines per-version outcomes into a single `(status, reason)` pair."""
    for target in ("failed", "xfailed"):
        for status, reason in outcomes.values():
            if status == target:
                return status, reason
    for status, reason in outcomes.values():
        if status == "skipped" and not reason:
            return "skipped", None
    if any(status == "passed" for status, _ in outcomes.values()):
        return "passed", None
    for _, reason in outcomes.values():
        if reason:
            return "skipped", reason
    return "skipped", None


def _extract_version_key(item: pytest.Item) -> str:
    callspec = getattr(item, "callspec", None)
    params = getattr(callspec, "params", None)
    if isinstance(params, dict) and isinstance(params.get("version"), str):
        return params["version"]
    return "default"


def _append_manifest_record(
    suite: str,
    case_name: str,
    status: str,
    reason: str | None = None,
    version_key: str = "default",
) -> None:
    """Records one executed-case outcome when `A2UI_CONFORMANCE_MANIFEST_DIR` is set."""
    manifest_dir = os.environ.get("A2UI_CONFORMANCE_MANIFEST_DIR")
    if not manifest_dir:
        return
    os.makedirs(manifest_dir, exist_ok=True)
    # One file per process: pytest-xdist workers each write their own, and
    # check_executed_cases.py combines records for a case across files.
    worker = os.environ.get("PYTEST_XDIST_WORKER", "main")
    manifest_path = Path(manifest_dir) / f"python-agent-{worker}-{os.getpid()}.jsonl"
    case_outcomes = _MANIFEST_RECORDS.setdefault((suite, case_name), {})
    case_outcomes[version_key] = (status, reason)
    lines: list[str] = []
    for (rec_suite, rec_case), outcomes in _MANIFEST_RECORDS.items():
        merged_status, merged_reason = _combine_outcomes(outcomes)
        record: dict[str, str] = {
            "harness": "python-agent",
            "suite": rec_suite,
            "case": rec_case,
            "status": merged_status,
        }
        if merged_reason:
            record["reason"] = merged_reason
        lines.append(json.dumps(record))
    manifest_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _extract_skip_reason(report: pytest.TestReport) -> str | None:
    """Extracts a human-readable skip or xfail reason from a pytest TestReport."""
    wasxfail = getattr(report, "wasxfail", None)
    if wasxfail is not None:
        return (
            wasxfail.strip() if isinstance(wasxfail, str) and wasxfail.strip() else None
        )
    longrepr = getattr(report, "longrepr", None)
    if isinstance(longrepr, tuple) and len(longrepr) >= 3:
        raw = str(longrepr[2]).strip()
    elif longrepr:
        raw = str(longrepr).strip()
    else:
        return None
    if raw == "Skipped":
        return None
    text = raw.removeprefix("Skipped:").strip()
    return text or None


def _report_status_and_reason(
    report: pytest.TestReport,
) -> tuple[str, str | None]:
    """Maps a pytest TestReport to `(status, reason)` for the manifest."""
    wasxfail = getattr(report, "wasxfail", None)
    if wasxfail is not None:
        if report.outcome == "skipped":
            return "xfailed", _extract_skip_reason(report)
        return "failed", None
    if report.outcome == "skipped":
        return "skipped", _extract_skip_reason(report)
    if report.outcome == "passed":
        return "passed", None
    return "failed", None


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(
    item: pytest.Item, call: pytest.CallInfo[Any]
) -> Generator[None, Any, None]:
    """Records executed conformance test outcomes to the manifest JSONL file."""
    outcome = yield
    report: pytest.TestReport = outcome.get_result()
    if (
        call.excinfo is not None
        and type(call.excinfo.value).__name__ == "UnknownConformanceKeyError"
    ):
        if hasattr(report, "wasxfail"):
            delattr(report, "wasxfail")
        report.outcome = "failed"
    if report.when != "call" and not (
        report.when == "setup" and report.outcome != "passed"
    ):
        return
    identity = _extract_case_identity(item)
    if identity is None:
        return
    status, reason = _report_status_and_reason(report)
    _append_manifest_record(
        identity[0],
        identity[1],
        status,
        reason,
        version_key=_extract_version_key(item),
    )


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Applies version-qualified `KNOWN_GAPS` markers (`<case>::<version>`)."""
    from .format_harness import KNOWN_GAPS

    if not KNOWN_GAPS:
        return
    for item in items:
        identity = _extract_case_identity(item)
        if identity is None:
            continue
        suite, case_name = identity
        version_key = _extract_version_key(item)
        reason = KNOWN_GAPS.get(
            f"{suite}::{case_name}::{version_key}"
        ) or KNOWN_GAPS.get(f"{case_name}::{version_key}")
        if reason:
            item.add_marker(pytest.mark.xfail(reason=reason, strict=True))


def pytest_deselected(items: Sequence[pytest.Item]) -> None:
    """Records deselected performance timing cases as skipped in the manifest."""
    for item in items:
        if getattr(item, "originalname", None) != "test_scaling_conformance":
            continue
        identity = _extract_case_identity(item)
        if identity is None:
            continue
        _append_manifest_record(
            identity[0],
            identity[1],
            "skipped",
            SCALING_SKIP_REASON,
        )
