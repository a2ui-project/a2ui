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
    ACTION_OWNERS,
    EXPECTED_FAILURES,
    SUITE_ACTION_OVERRIDES,
    UNRUNNABLE_SUITES,
    UNSUPPORTED,
    owner_for_case,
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
    """Every runnable case's action has an owner, and every UNRUNNABLE_SUITES entry exists."""
    on_disk = set(discover_core_suites())
    unrunnable = set(UNRUNNABLE_SUITES)
    stale_suites = sorted(unrunnable - on_disk)
    assert not stale_suites, f"UNRUNNABLE_SUITES that do not exist: {stale_suites}"

    missing_owners: set[tuple[str, str]] = set()
    used_actions: set[str] = set()
    used_pairs: set[tuple[str, str]] = set()
    for suite in sorted(on_disk - unrunnable):
        for _, rel_path, case in load_suite(suite)[0]:
            action = case.get("action")
            if not isinstance(action, str):
                missing_owners.add((rel_path, repr(action)))
                continue
            used_pairs.add((rel_path, action))
            if owner_for_case(rel_path, action) is None:
                missing_owners.add((rel_path, action))
            elif (rel_path, action) not in SUITE_ACTION_OVERRIDES:
                used_actions.add(action)

    assert not missing_owners, (
        f"Cases with no owner module: {sorted(missing_owners)}. Add each action"
        " to ACTION_OWNERS in suite_registry.py, or add the suite to"
        " UNRUNNABLE_SUITES with a reason."
    )
    unused_actions = sorted(set(ACTION_OWNERS) - used_actions)
    assert not unused_actions, f"Unused ACTION_OWNERS entries: {unused_actions}"
    unused_overrides = sorted(set(SUITE_ACTION_OVERRIDES) - used_pairs)
    assert (
        not unused_overrides
    ), f"Unused SUITE_ACTION_OVERRIDES entries: {unused_overrides}"


def test_every_runner_module_exists() -> None:
    """Every module in ACTION_OWNERS and SUITE_ACTION_OVERRIDES exists here."""
    here = os.path.dirname(__file__)
    modules = set(ACTION_OWNERS.values()) | set(SUITE_ACTION_OVERRIDES.values())
    missing = sorted({m for m in modules if not os.path.isfile(os.path.join(here, m))})
    assert not missing, f"suite_registry names missing modules: {missing}"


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


def test_expected_failure_does_not_swallow_unknown_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An unknown key fails an expected-failure case instead of counting as xfail."""
    rel_path, case_name = "core/synthetic.yaml", "synthetic_xfail"
    monkeypatch.setitem(
        EXPECTED_FAILURES, f"{rel_path}#{case_name}", "synthetic expected failure"
    )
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
