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

"""Runs one conformance case the same way in the core, A2A and ADK harnesses.

The core (`python/a2ui_core/tests/conformance/`), A2A
(`python/a2ui_a2a/tests/conformance/`) and ADK
(`python/a2ui_adk/tests/conformance/`) harnesses each build a `CaseRunner`
from the cases they skip or expect to fail, and pass every case through
`CaseRunner.run` with a handler per action.

This module is a test helper rather than part of a package. Each of those test
suites' `conftest.py` loads it by path under the `sys.modules` name
`a2ui_core_tests_conformance_case_runner`, so they share one copy, and one
`UnknownConformanceKeyError`. Import it by that name.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
import os
from typing import Any

import pytest
import yaml


CASE_METADATA_KEYS: frozenset[str] = frozenset({
    "name",
    "description",
    "features",
})
"""Keys every case may have whatever its action."""


Handler = Callable[[dict[str, Any]], None]
"""Runs one case of an action and raises if the SDK disagrees with it."""


class UnknownConformanceKeyError(AssertionError):
    """Raised when a conformance YAML case contains an unrecognized key.

    It fails a case even when the case is an expected failure, so a key the
    harness does not read is never counted as a known gap.
    """


_current_case_key: str = ""


def case_key(suite: str, case_name: str) -> str:
    """The `<suite>#<case>` key that registries and error messages use."""
    return f"{suite}#{case_name}"


def current_case_key() -> str:
    """The `<suite>#<case>` key of the case running now, for error messages."""
    return _current_case_key


def set_current_case_key(key: str) -> None:
    """Records the `<suite>#<case>` key of the case about to run."""
    global _current_case_key
    _current_case_key = key


def assert_known_keys(
    obj: Mapping[str, Any],
    allowed: frozenset[str],
    where: str,
    case_key: str | None = None,
) -> None:
    """Raises `UnknownConformanceKeyError` for the first key not in `allowed`."""
    if not isinstance(obj, Mapping):
        target = case_key or _current_case_key or "<unknown>"
        raise UnknownConformanceKeyError(
            f"Expected mapping for {where} in {target}, got {type(obj).__name__}"
        )
    target = case_key or _current_case_key or str(obj.get("name", "<unknown>"))
    for key in obj:
        if key not in allowed:
            raise UnknownConformanceKeyError(f"Unknown {where} '{key}' in {target}")


def _has_nested_key_path(obj: Mapping[str, Any], dotted_path: str) -> bool:
    cur: Any = obj
    for segment in dotted_path.split("."):
        if not isinstance(cur, Mapping) or segment not in cur:
            return False
        cur = cur[segment]
    return cur is not None


@dataclass(frozen=True)
class CaseRunner:
    """The cases one harness skips or expects to fail, and how it runs a case.

    Attributes:
      unrunnable_suites: Suites the harness cannot run at all, mapped to the
        reason each of their cases is recorded as skipped.
      unsupported: Entries that use a feature the SDK does not implement,
        mapped to the reason each matching case is recorded as skipped. An
        entry is a `<suite>#<case>` key, an action, or `<action>.<key path>`,
        which matches a case of that action whose dotted key path is set.
      expected_failures: `<suite>#<case>` keys of cases that exercise a known
        gap, mapped to the reason. They run, must fail, and are recorded as
        xfailed.
      harness: Names the harness in the error for an action with no handler.
      missing_handler_hint: Follows that error, to say where to add a handler.
    """

    unrunnable_suites: Mapping[str, str] = field(default_factory=dict)
    unsupported: Mapping[str, str] = field(default_factory=dict)
    expected_failures: Mapping[str, str] = field(default_factory=dict)
    harness: str = "Python"
    missing_handler_hint: str = ""

    def _unsupported_entries(
        self, suite: str, case: Mapping[str, Any]
    ) -> Iterable[tuple[str, str]]:
        """Yields the `unsupported` entries that match a case, in priority order."""
        key = case_key(suite, str(case.get("name", "")))
        if key in self.unsupported:
            yield key, self.unsupported[key]
        action = str(case.get("action", ""))
        if action in self.unsupported:
            yield action, self.unsupported[action]
        prefix = f"{action}."
        for entry, reason in self.unsupported.items():
            if entry.startswith(prefix) and _has_nested_key_path(
                case, entry[len(prefix) :]
            ):
                yield entry, reason

    def skip_reason(self, suite: str, case: Mapping[str, Any]) -> str | None:
        """Why a case is skipped, or None if it runs."""
        if suite in self.unrunnable_suites:
            return self.unrunnable_suites[suite]
        for _, reason in self._unsupported_entries(suite, case):
            return reason
        return None

    def run(
        self,
        test_id: str,
        suite: str,
        case: dict[str, Any],
        handlers: Mapping[str, Handler],
    ) -> None:
        """Runs one case with the handler for its action.

        A case in `unrunnable_suites` or matching `unsupported` is skipped with
        its reason. A case in `expected_failures` must fail, and is recorded as
        xfailed; one that passes fails the test. An unknown key fails a case
        either way.
        """
        key = case_key(suite, str(case.get("name", "")))
        previous = current_case_key()
        set_current_case_key(key)
        try:
            reason = self.skip_reason(suite, case)
            if reason is not None:
                pytest.skip(reason)

            action = case.get("action")
            if not action or not isinstance(action, str):
                pytest.fail(f"Test case '{test_id}' missing required 'action' field.")

            handler = handlers.get(action)
            if handler is None:
                message = (
                    f"Action '{action}' has no handler for {suite} in the"
                    f" {self.harness} harness."
                )
                if self.missing_handler_hint:
                    message += f" {self.missing_handler_hint}"
                raise UnknownConformanceKeyError(message)

            if key in self.expected_failures:
                try:
                    handler(case)
                except UnknownConformanceKeyError:
                    raise
                except (Exception, pytest.fail.Exception):
                    pytest.xfail(self.expected_failures[key])
                pytest.fail(f"Expected failure '{key}' passed unexpectedly.")
            else:
                handler(case)
        finally:
            set_current_case_key(previous)

    def unused_entries(
        self, loaded: Iterable[tuple[str, Mapping[str, Any]]]
    ) -> list[str]:
        """Problems with the registries, given every `(suite, case)` on disk.

        Reports entries that match no case, and cases that are both unsupported
        and expected to fail. Empty when every entry is in use.
        """
        loaded = list(loaded)
        loaded_suites = {suite for suite, _ in loaded}
        loaded_keys = {
            case_key(suite, str(case.get("name", ""))) for suite, case in loaded
        }
        matched_unsupported = {
            entry
            for suite, case in loaded
            for entry, _ in self._unsupported_entries(suite, case)
        }
        problems: list[str] = []
        unused_suites = sorted(set(self.unrunnable_suites) - loaded_suites)
        if unused_suites:
            problems.append(f"Unused UNRUNNABLE_SUITES entries: {unused_suites}")
        unused_unsupported = sorted(set(self.unsupported) - matched_unsupported)
        if unused_unsupported:
            problems.append(f"Unused UNSUPPORTED entries: {unused_unsupported}")
        unused_xfails = sorted(set(self.expected_failures) - loaded_keys)
        if unused_xfails:
            problems.append(f"Unused EXPECTED_FAILURES entries: {unused_xfails}")
        skipped_keys = {
            case_key(suite, str(case.get("name", "")))
            for suite, case in loaded
            if self.skip_reason(suite, case) is not None
        }
        overlap = sorted(
            (skipped_keys | set(self.unsupported)) & set(self.expected_failures)
        )
        if overlap:
            problems.append(f"Cases both skipped and EXPECTED_FAILURES: {overlap}")
        return problems


def _find_repo_root() -> str | None:
    """Returns the first ancestor of this file that has a `specification` directory."""
    current = os.path.dirname(os.path.abspath(__file__))
    while True:
        if os.path.isdir(os.path.join(current, "specification")):
            return current
        parent = os.path.dirname(current)
        if parent == current:
            return None
        current = parent


def load_named_cases(suite: str) -> list[tuple[str, dict[str, Any]]]:
    """Loads a suite under `conformance/` as `(case name, case)` pairs."""
    root = _find_repo_root()
    if not root:
        raise FileNotFoundError(
            f"Could not locate repository root for conformance file: {suite}"
        )
    with open(os.path.join(root, "conformance", suite), "r", encoding="utf-8") as f:
        cases = yaml.safe_load(f)
    assert isinstance(cases, list) and cases, f"No cases loaded from {suite}"
    return [(case["name"], case) for case in cases]
