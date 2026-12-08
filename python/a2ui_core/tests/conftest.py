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

"""Pytest configuration for the a2ui_core tests.

Exposes the `timing` fixture of `timing_harness.py`, and loads
`conformance_case_runner.py` for the conformance harness. Tests run with
`--import-mode=importlib`, which leaves this directory off `sys.path`, so both
modules are loaded by path.
"""

from __future__ import annotations

from collections.abc import Generator, Sequence
import importlib.util
import json
import os
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

import pytest

# The names the helper modules are registered under in `sys.modules`. Other
# test suites that load them use the same names, so each is loaded once.
_HARNESS_MODULE = "a2ui_core_tests_timing_harness"
_CASE_RUNNER_MODULE = "a2ui_core_tests_conformance_case_runner"
_CONFORMANCE_TEST_NAMES = frozenset({
    "test_conformance_suite",
    "test_conformance_timing",
})


def _load_helper(module_name: str, file_name: str) -> ModuleType:
    """Returns the helper module `file_name` in this directory, loading it once."""
    module = sys.modules.get(module_name)
    if module is None:
        path = Path(__file__).with_name(file_name)
        spec = importlib.util.spec_from_file_location(module_name, path)
        assert spec is not None and spec.loader is not None, path
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            del sys.modules[module_name]
            raise
    return module


timing = _load_helper(_HARNESS_MODULE, "timing_harness.py").timing
# Registered here so the conformance harness can import it by name.
_load_helper(_CASE_RUNNER_MODULE, "conformance_case_runner.py")


def _extract_case_identity(item: pytest.Item) -> tuple[str, str] | None:
    """Returns `(suite, case_name)` for a parameterized conformance item."""
    if getattr(item, "originalname", None) not in _CONFORMANCE_TEST_NAMES:
        return None
    callspec = getattr(item, "callspec", None)
    params = getattr(callspec, "params", None)
    if not isinstance(params, dict):
        return None
    rel_path = params.get("rel_path")
    case = params.get("case")
    if not isinstance(rel_path, str) or not isinstance(case, dict):
        return None
    case_name = case.get("name")
    if not isinstance(case_name, str) or not case_name:
        return None
    return rel_path.replace("\\", "/"), case_name


def _append_manifest_record(
    suite: str, case_name: str, status: str, reason: str | None = None
) -> None:
    """Appends one executed-case record when `A2UI_CONFORMANCE_MANIFEST_DIR` is set."""
    manifest_dir = os.environ.get("A2UI_CONFORMANCE_MANIFEST_DIR")
    if not manifest_dir:
        return
    os.makedirs(manifest_dir, exist_ok=True)
    # One file per process: pytest-xdist workers each write their own, and
    # check_executed_cases.py combines records for a case across files.
    worker = os.environ.get("PYTEST_XDIST_WORKER", "main")
    manifest_path = Path(manifest_dir) / f"python-core-{worker}-{os.getpid()}.jsonl"
    record: dict[str, str] = {
        "harness": "python-core",
        "suite": suite,
        "case": case_name,
        "status": status,
    }
    if reason:
        record["reason"] = reason
    with manifest_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record) + "\n")


def _extract_skip_reason(report: pytest.TestReport) -> str:
    """Extracts a human-readable skip or xfail reason from a pytest TestReport."""
    wasxfail = getattr(report, "wasxfail", None)
    if isinstance(wasxfail, str) and wasxfail.strip():
        return wasxfail.strip()
    if wasxfail is not None:
        return "expected failure"
    longrepr = getattr(report, "longrepr", None)
    if isinstance(longrepr, tuple) and len(longrepr) >= 3:
        text = str(longrepr[2]).removeprefix("Skipped: ").strip()
        return text or "skipped"
    if longrepr:
        return str(longrepr).removeprefix("Skipped: ").strip() or "skipped"
    return "skipped"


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
    del call
    outcome = yield
    report: pytest.TestReport = outcome.get_result()
    if report.when != "call" and not (
        report.when == "setup" and report.outcome != "passed"
    ):
        return
    identity = _extract_case_identity(item)
    if identity is None:
        return
    status, reason = _report_status_and_reason(report)
    _append_manifest_record(identity[0], identity[1], status, reason)


def pytest_deselected(items: Sequence[pytest.Item]) -> None:
    """Records deselected performance timing cases as skipped in the manifest."""
    for item in items:
        if getattr(item, "originalname", None) != "test_conformance_timing":
            continue
        identity = _extract_case_identity(item)
        if identity is None:
            continue
        _append_manifest_record(
            identity[0],
            identity[1],
            "skipped",
            "performance: runs in the performance job",
        )
