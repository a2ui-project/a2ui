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

"""Runs `remove_a2ui_thinking` cases from `core/thinking.yaml`."""

from __future__ import annotations

from typing import Any

import pytest

from a2ui.core import remove_a2ui_thinking

from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    module_cases,
    run_conformance_case,
)


_REMOVE_A2UI_THINKING_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "expect",
    "input",
})


def validate_remove_a2ui_thinking_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _REMOVE_A2UI_THINKING_CASE_KEYS, "case key")
    assert remove_a2ui_thinking(case["input"]) == case["expect"]


HANDLERS: dict[str, Handler] = {
    "remove_a2ui_thinking": validate_remove_a2ui_thinking_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
