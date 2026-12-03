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

"""Checks that every core suite has a runner, and records the ones Python skips.

The cases of `UNRUNNABLE_SUITES` run here, so they are reported as skipped
with their reason rather than silently left out.
"""

from __future__ import annotations

import os
from typing import Any

import pytest

from .harness import (
    CASE_METADATA_KEYS,
    CORE_DIR,
    assert_known_keys,
    case_ids,
    discover_core_suites,
    load_suite,
    run_conformance_case,
)
from .node_resolution_runner import UnknownConformanceKeyError
from .suite_registry import (
    CORE_SUITES,
    EXPECTED_FAILURES,
    UNRUNNABLE_SUITES,
    UNSUPPORTED,
)


UNRUNNABLE_CASES = [
    loaded for suite in sorted(UNRUNNABLE_SUITES) for loaded in load_suite(suite)[0]
]


def test_all_suites_load() -> None:
    """Every conformance suite parses into a list of named test cases."""
    suites = discover_core_suites()
    errors = [error for suite in suites for error in load_suite(suite)[1]]
    if not suites:
        errors.append(f"No conformance suites found under {CORE_DIR}")
    assert not errors, "Conformance suites failed to load:\n" + "\n".join(errors)


def test_every_suite_has_a_runner() -> None:
    """Every `core/*.yaml` suite is in CORE_SUITES or UNRUNNABLE_SUITES, not both."""
    on_disk = set(discover_core_suites())
    registered = set(CORE_SUITES)
    unrunnable = set(UNRUNNABLE_SUITES)
    assert not registered & unrunnable, sorted(registered & unrunnable)
    unregistered = sorted(on_disk - registered - unrunnable)
    assert not unregistered, (
        f"Suites with no runner: {unregistered}. Add each to CORE_SUITES in"
        " suite_registry.py, or to UNRUNNABLE_SUITES with a reason."
    )
    stale = sorted((registered | unrunnable) - on_disk)
    assert not stale, f"Registered suites that do not exist: {stale}"


def test_every_runner_module_exists() -> None:
    """Every module CORE_SUITES names is a test module in this directory."""
    here = os.path.dirname(__file__)
    missing = sorted(
        {m for m in CORE_SUITES.values() if not os.path.isfile(os.path.join(here, m))}
    )
    assert not missing, f"CORE_SUITES names missing modules: {missing}"


def test_unsupported_and_expected_failures_are_used() -> None:
    """Every UNRUNNABLE_SUITES, UNSUPPORTED, and EXPECTED_FAILURES entry matches a case."""
    loaded = [c for suite in discover_core_suites() for c in load_suite(suite)[0]]
    loaded_suites = {rel_path for _, rel_path, _ in loaded}
    loaded_keys = {f"{rel_path}#{case.get('name')}" for _, rel_path, case in loaded}
    unused_suites = sorted(set(UNRUNNABLE_SUITES) - loaded_suites)
    assert not unused_suites, f"Unused UNRUNNABLE_SUITES entries: {unused_suites}"
    unused_unsupported = sorted(set(UNSUPPORTED) - loaded_keys)
    assert not unused_unsupported, f"Unused UNSUPPORTED entries: {unused_unsupported}"
    unused_xfails = sorted(set(EXPECTED_FAILURES) - loaded_keys)
    assert not unused_xfails, f"Unused EXPECTED_FAILURES entries: {unused_xfails}"
    overlap = sorted(set(UNSUPPORTED) & set(EXPECTED_FAILURES))
    assert not overlap, f"Cases both UNSUPPORTED and EXPECTED_FAILURES: {overlap}"


def test_action_without_handler_fails() -> None:
    """A case whose action its module has no handler for fails rather than passing."""
    case = {"name": "stray", "action": "resolve_nodes"}
    with pytest.raises(UnknownConformanceKeyError, match="resolve_nodes"):
        run_conformance_case(
            "core/data_model.yaml::stray", "core/data_model.yaml", case, {}
        )


def test_expected_failure_does_not_swallow_unknown_keys() -> None:
    """An unknown key fails an expected-failure case instead of counting as xfail."""
    rel_path, case_name = next(iter(EXPECTED_FAILURES)).split("#", 1)
    bad_case = {"name": case_name, "action": "validate", "unexpectedBogusKey": True}

    def strict_handler(case: dict[str, Any]) -> None:
        assert_known_keys(case, CASE_METADATA_KEYS | {"action"}, "case key")

    with pytest.raises(UnknownConformanceKeyError, match="unexpectedBogusKey"):
        run_conformance_case(
            f"{rel_path}::{case_name}",
            rel_path,
            bad_case,
            {"validate": strict_handler},
        )


@pytest.mark.parametrize(
    "test_id, rel_path, case", UNRUNNABLE_CASES, ids=case_ids(UNRUNNABLE_CASES)
)
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    """Records each case of a suite the core library cannot run as skipped."""
    run_conformance_case(test_id, rel_path, case, {})
