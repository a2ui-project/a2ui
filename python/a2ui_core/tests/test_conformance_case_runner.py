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

"""Unit tests for the shared conformance_case_runner module."""

from __future__ import annotations

import pytest

from .conformance_case_runner import (
    CaseRunner,
    UnknownConformanceKeyError,
    assert_known_keys,
    current_case_key,
)


def test_assert_known_keys_accepts_allowed_and_rejects_unknown_or_non_mapping() -> None:
    assert_known_keys({"a": 1, "b": 2}, frozenset({"a", "b"}), "args", case_key="s#c")

    with pytest.raises(UnknownConformanceKeyError, match="Unknown args 'c' in s#c"):
        assert_known_keys({"a": 1, "c": 3}, frozenset({"a"}), "args", case_key="s#c")

    with pytest.raises(
        UnknownConformanceKeyError, match="Expected mapping for args in s#c, got list"
    ):
        assert_known_keys([], frozenset({"a"}), "args", case_key="s#c")  # type: ignore[arg-type]


def test_skip_reason_matches_suite_case_action_and_dotted_path() -> None:
    runner = CaseRunner(
        unrunnable_suites={"s/unrunnable.yaml": "suite reason"},
        unsupported={
            "s/a.yaml#exact": "case reason",
            "skipped_action": "action reason",
            "act.args.nested": "path reason",
        },
        expected_failures={},
        harness="test",
    )

    assert runner.skip_reason("s/unrunnable.yaml", {"name": "c"}) == "suite reason"
    assert runner.skip_reason("s/a.yaml", {"name": "exact"}) == "case reason"
    assert (
        runner.skip_reason("s/a.yaml", {"name": "other", "action": "skipped_action"})
        == "action reason"
    )
    assert (
        runner.skip_reason(
            "s/a.yaml",
            {"name": "other", "action": "act", "args": {"nested": True}},
        )
        == "path reason"
    )
    assert (
        runner.skip_reason(
            "s/a.yaml",
            {"name": "other", "action": "act", "args": {"nested": None}},
        )
        is None
    )


def test_run_handles_skips_missing_handlers_xfails_and_resets_case_key() -> None:
    runner = CaseRunner(
        unrunnable_suites={},
        unsupported={"s.yaml#skip_me": "not implemented"},
        expected_failures={"s.yaml#xfail_me": "known bug"},
        harness="test",
        missing_handler_hint="Add a handler.",
    )
    assert current_case_key() == ""

    with pytest.raises(pytest.skip.Exception, match="not implemented"):
        runner.run("s.yaml::skip_me", "s.yaml", {"name": "skip_me"}, {})
    assert current_case_key() == ""

    with pytest.raises(pytest.fail.Exception, match="missing required 'action'"):
        runner.run("s.yaml::no_act", "s.yaml", {"name": "no_act"}, {})
    assert current_case_key() == ""

    with pytest.raises(UnknownConformanceKeyError, match="Add a handler."):
        runner.run("s.yaml::c", "s.yaml", {"name": "c", "action": "unknown"}, {})
    assert current_case_key() == ""

    with pytest.raises(pytest.xfail.Exception, match="known bug"):
        runner.run(
            "s.yaml::xfail_me",
            "s.yaml",
            {"name": "xfail_me", "action": "act"},
            {"act": lambda _c: (_ for _ in ()).throw(RuntimeError("boom"))},
        )
    assert current_case_key() == ""

    with pytest.raises(UnknownConformanceKeyError, match="Unknown args 'bad'"):
        runner.run(
            "s.yaml::xfail_me",
            "s.yaml",
            {"name": "xfail_me", "action": "act", "bad": 1},
            {
                "act": lambda c: assert_known_keys(
                    c, frozenset({"name", "action"}), "args"
                )
            },
        )
    assert current_case_key() == ""

    with pytest.raises(pytest.fail.Exception, match="passed unexpectedly"):
        runner.run(
            "s.yaml::xfail_me",
            "s.yaml",
            {"name": "xfail_me", "action": "act"},
            {"act": lambda _c: None},
        )
    assert current_case_key() == ""


def test_unused_entries_reports_unused_and_skip_vs_xfail_overlap() -> None:
    runner = CaseRunner(
        unrunnable_suites={"s/unused.yaml": "unused"},
        unsupported={
            "s/a.yaml#unused_case": "unused",
            "skipped_act": "skip action",
        },
        expected_failures={
            "s/a.yaml#masked": "also skipped by action",
            "s/a.yaml#unused_xfail": "unused",
        },
        harness="test",
    )
    problems = runner.unused_entries([
        ("s/a.yaml", {"name": "masked", "action": "skipped_act"}),
    ])
    assert any("Unused UNRUNNABLE_SUITES" in p for p in problems)
    assert any("Unused UNSUPPORTED" in p for p in problems)
    assert any("Unused EXPECTED_FAILURES" in p for p in problems)
    assert any("Cases both skipped and EXPECTED_FAILURES" in p for p in problems)
