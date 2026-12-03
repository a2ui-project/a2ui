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

"""Runs `core/expressions.yaml`: parsing and evaluating expression templates."""

from __future__ import annotations

import re
from typing import Any

import pytest

from a2ui.core.exceptions import A2uiError

from .errors import EXPECT_ERROR_KEYS
from .harness import (
    CASE_METADATA_KEYS,
    CATEGORY_TO_EXCEPTION,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    module_cases,
    run_conformance_case,
)
from .processing_cases import validate_pure_validation_case


_PARSE_EXPRESSION_TEMPLATE_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "expect",
    "expect_error",
    "expectError",
    "input",
})


def validate_parse_expression_template_case(case: dict[str, Any]) -> None:
    from a2ui.core.expressions.expression_parser import ExpressionParser

    assert_known_keys(case, _PARSE_EXPRESSION_TEMPLATE_CASE_KEYS, "case key")
    assert (
        "expect" in case or "expect_error" in case or "expectError" in case
    ), "parse_expression_template case requires 'expect' or 'expect_error'"
    input_str = case.get("input", "")
    expect_error = case.get("expect_error") or case.get("expectError")
    parser = ExpressionParser()

    if expect_error:
        assert_known_keys(expect_error, EXPECT_ERROR_KEYS, "expect_error key")
        cat = expect_error.get("category", "ParseError")
        msg = expect_error.get("message")
        expected_types = CATEGORY_TO_EXCEPTION.get(cat, (A2uiError, ValueError))
        with pytest.raises(expected_types) as exc_info:
            parser.parse(input_str)
        if msg:
            assert re.search(
                msg, str(exc_info.value)
            ), f"Expected message matching '{msg}', got '{exc_info.value}'"
        return

    result = parser.parse(input_str)

    # Join adjacent literal strings
    joined: list[Any] = []
    for part in result:
        if isinstance(part, str) and joined and isinstance(joined[-1], str):
            joined[-1] += part
        else:
            joined.append(part)
    joined = [p for p in joined if p != ""]

    expected = case.get("expect", [])
    assert joined == expected


HANDLERS: dict[str, Handler] = {
    "parse_expression_template": validate_parse_expression_template_case,
    "validate": validate_pure_validation_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
