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

"""Runs `core/common_types.yaml` and `core/agent_to_renderer.yaml`.

Both check the protocol schemas the SDK generates from its models: the
common types definitions, values validated against them, and the
agent-to-renderer message schema.
"""

from __future__ import annotations

import json
import os
from typing import Any

from pydantic import TypeAdapter
import pytest

from a2ui.core.exceptions import A2uiValidationError

from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    CONFORMANCE_ROOT,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    module_cases,
    resolve_protocol_version,
    run_conformance_case,
)


_SCHEMA_EXPORT_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "expectFile",
    "protocolVersion",
})


def validate_common_types_schema_case(case: dict[str, Any]) -> None:
    from a2ui.core.catalog import get_common_types_schema_json
    from a2ui.core.common import to_protocol_version

    assert_known_keys(case, _SCHEMA_EXPORT_CASE_KEYS, "case key")
    generated = json.loads(
        get_common_types_schema_json(
            to_protocol_version(resolve_protocol_version(case) or "")
        )
    )
    exp_path = os.path.join(CONFORMANCE_ROOT, "..", case["expectFile"])
    with open(exp_path, "r", encoding="utf-8") as f:
        expected = json.load(f)
    assert json.dumps(generated, indent=2, sort_keys=True) == json.dumps(
        expected, indent=2, sort_keys=True
    )


def validate_agent_to_renderer_schema_case(case: dict[str, Any]) -> None:
    from a2ui.core.common import to_protocol_version
    from a2ui.core.schema import get_agent_to_renderer_schema_json

    assert_known_keys(case, _SCHEMA_EXPORT_CASE_KEYS, "case key")
    generated = json.loads(
        get_agent_to_renderer_schema_json(
            to_protocol_version(resolve_protocol_version(case) or "")
        )
    )
    exp_path = os.path.join(CONFORMANCE_ROOT, "..", case["expectFile"])
    with open(exp_path, "r", encoding="utf-8") as f:
        expected = json.load(f)
    assert json.dumps(generated, indent=2, sort_keys=True) == json.dumps(
        expected, indent=2, sort_keys=True
    )


_VALIDATE_COMMON_TYPE_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "definition",
    "protocolVersion",
    "steps",
})


_VALIDATE_COMMON_TYPE_STEP_KEYS: frozenset[str] = frozenset({
    "expectError",
    "value",
})


def validate_common_type_case(case: dict[str, Any]) -> None:
    from pydantic import TypeAdapter, ValidationError

    from a2ui.core.schema import v0_9 as schema_v0_9, v1_0 as schema_v1_0

    assert_known_keys(case, _VALIDATE_COMMON_TYPE_CASE_KEYS, "case key")
    schema_packages = {
        "v0.9": schema_v0_9,
        "v0.9.1": schema_v0_9,
        "1.0": schema_v1_0,
        "v1.0": schema_v1_0,
    }
    p_ver = resolve_protocol_version(case)
    assert (
        p_ver in schema_packages
    ), f"validate_common_type does not support protocolVersion {p_ver!r}"
    schema_pkg = schema_packages[p_ver]
    definition = case["definition"]
    assert (
        definition in schema_pkg.COMMON_TYPES_DEFS
    ), f"'{definition}' is not a common types definition in {p_ver}"
    adapter: TypeAdapter[Any] = TypeAdapter(schema_pkg.COMMON_TYPES_DEFS[definition])

    assert case.get("steps"), "validate_common_type case requires non-empty 'steps'"
    for idx, step in enumerate(case["steps"]):
        assert_known_keys(step, _VALIDATE_COMMON_TYPE_STEP_KEYS, f"steps[{idx}] key")
        value = step["value"]
        expect_error = step.get("expectError")
        if expect_error:
            with assert_raises(expect_error):
                try:
                    adapter.validate_python(value)
                except ValidationError as exc:
                    raise A2uiValidationError(str(exc)) from exc
            continue
        validated = adapter.validate_python(value)
        # A valid value serializes back to the same JSON.
        assert (
            adapter.dump_python(
                validated, mode="json", by_alias=True, exclude_unset=True
            )
            == value
        )


HANDLERS: dict[str, Handler] = {
    "agent_to_renderer_schema": validate_agent_to_renderer_schema_case,
    "common_types_schema": validate_common_types_schema_case,
    "validate_common_type": validate_common_type_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
