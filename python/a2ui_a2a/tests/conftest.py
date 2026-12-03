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

"""Pytest configuration for the a2ui_a2a tests.

Loads a2ui_core's `conformance_case_runner.py`, which the conformance harness
imports by name. That module is a test helper rather than part of a package,
and tests run with `--import-mode=importlib`, so it is loaded by path.
"""

from __future__ import annotations

from collections.abc import Generator
import importlib.util
import json
import os
from pathlib import Path
import sys
from typing import Any

import pytest

# The name python/a2ui_core/tests/conftest.py registers the runner under in
# `sys.modules`, so that a run of several suites loads it once.
_CASE_RUNNER_MODULE = "a2ui_core_tests_conformance_case_runner"
_CASE_RUNNER_PATH = (
    Path(__file__).parents[2] / "a2ui_core" / "tests" / "conformance_case_runner.py"
)


def _load_case_runner() -> None:
    """Registers a2ui_core's `conformance_case_runner.py` in `sys.modules`."""
    if _CASE_RUNNER_MODULE in sys.modules:
        return
    spec = importlib.util.spec_from_file_location(
        _CASE_RUNNER_MODULE, _CASE_RUNNER_PATH
    )
    if spec is None or spec.loader is None or not _CASE_RUNNER_PATH.is_file():
        raise FileNotFoundError(
            "The conformance tests need a2ui_core's case runner at"
            f" {_CASE_RUNNER_PATH}."
        )
    module = importlib.util.module_from_spec(spec)
    sys.modules[_CASE_RUNNER_MODULE] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        del sys.modules[_CASE_RUNNER_MODULE]
        raise


_load_case_runner()

_CONFORMANCE_TEST_NAME = "test_a2a_integration_conformance"
_SUITE_NAME = "extensions/a2a/a2a_integration.yaml"


def _extract_case_identity(item: pytest.Item) -> tuple[str, str] | None:
    """Returns `(suite, case_name)` for a parameterized conformance item."""
    if getattr(item, "originalname", None) != _CONFORMANCE_TEST_NAME:
        return None
    callspec = getattr(item, "callspec", None)
    params = getattr(callspec, "params", None)
    if not isinstance(params, dict):
        return None
    case_name = params.get("name")
    if not isinstance(case_name, str) or not case_name:
        return None
    return _SUITE_NAME, case_name


def _append_manifest_record(
    suite: str, case_name: str, status: str, reason: str | None = None
) -> None:
    """Appends one executed-case record when `A2UI_CONFORMANCE_MANIFEST_DIR` is set."""
    manifest_dir = os.environ.get("A2UI_CONFORMANCE_MANIFEST_DIR")
    if not manifest_dir:
        return
    os.makedirs(manifest_dir, exist_ok=True)
    manifest_path = Path(manifest_dir) / f"python-a2a-{os.getpid()}.jsonl"
    record: dict[str, str] = {
        "harness": "python-a2a",
        "suite": suite,
        "case": case_name,
        "status": status,
    }
    if reason:
        record["reason"] = reason
    with manifest_path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record) + "\n")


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
