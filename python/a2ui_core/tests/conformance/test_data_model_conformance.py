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

"""Runs the data model cases: `core/data_model.yaml` and the `resolve_path`
cases of `core/data_context.yaml`.

The `validate` cases of `core/data_model_pointers.yaml` and
`core/data_deletion.yaml` run in `test_validator_conformance.py`.
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

from a2ui.core.state import DataModel

from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    current_case_key,
    module_cases,
    run_conformance_case,
)
from .processing_cases import validate_resolve_path_case


_DATA_MODEL_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "expect",
    "initial",
    "steps",
    "watch",
})


_DATA_MODEL_STEP_KEYS_BY_OP: dict[str, frozenset[str]] = {
    "get": frozenset({
        "op",
        "path",
        "expect",
        "expect_absent",
        "expect_type",
        "expect_error",
        "expectError",
        "expect_notified",
        "expect_values",
    }),
    "set": frozenset({
        "op",
        "path",
        "value",
        "expect_error",
        "expectError",
        "expect_notified",
        "expect_values",
    }),
    "delete": frozenset({
        "op",
        "path",
        "expect_error",
        "expectError",
        "expect_notified",
        "expect_values",
    }),
    "dispose": frozenset({
        "op",
        "expect_error",
        "expectError",
        "expect_notified",
        "expect_values",
    }),
    "mutate_input": frozenset({
        "op",
        "path",
        "value",
        "expect_error",
        "expectError",
        "expect_notified",
        "expect_values",
    }),
}


def _assert_data_model_observer_expectations(
    idx: int, step: dict[str, Any], observers: list[Any]
) -> None:
    if "expect_notified" in step:
        expected_notified = step["expect_notified"]
        actual_notified = [
            obs.path for obs in observers for _ in range(obs.change_count)
        ]
        assert sorted(actual_notified) == sorted(expected_notified), (
            f"Step {idx} ({step.get('op')}) expect_notified mismatch:"
            f" got {actual_notified}, expected {expected_notified}"
        )

    if "expect_values" in step:
        for v_path, exp_val in step["expect_values"].items():
            obs = next((o for o in observers if o.path == v_path), None)
            assert obs is not None, f"Path '{v_path}' in expect_values is not watched"
            assert obs.current_value == exp_val, (
                f"Step {idx} ({step.get('op')}) expect_values mismatch for"
                f" '{v_path}': got {obs.current_value}, expected {exp_val}"
            )


def validate_data_model_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _DATA_MODEL_CASE_KEYS, "case key")
    model = DataModel(initial_data=case.get("initial"))

    class _Observer:

        def __init__(self, path: str):
            self.path = path
            self.change_count = 0
            self.current_value = model.get(path)

        def on_change(self, val: Any) -> None:
            self.change_count += 1
            self.current_value = val

    observers: list[_Observer] = []
    for p in case.get("watch") or []:
        obs = _Observer(p)
        model.subscribe(p, obs.on_change)
        observers.append(obs)

    steps = case.get("steps") or []
    assert steps or "expect" in case, "data_model case requires 'steps' or 'expect'"
    input_state: dict[str, Any] = {"last_set_value": None}
    for idx, step in enumerate(steps):
        op = step.get("op")
        allowed_step_keys = _DATA_MODEL_STEP_KEYS_BY_OP.get(str(op))
        if allowed_step_keys is None:
            pytest.fail(f"Unknown data_model op '{op}' in {current_case_key()}")
        assert_known_keys(step, allowed_step_keys, f"steps[{idx}] ({op}) key")
        for obs in observers:
            obs.change_count = 0

        expect_err = step.get("expect_error") or step.get("expectError")
        if expect_err:
            with assert_raises(expect_err):
                _apply_data_model_op(model, step, input_state)
            continue

        _apply_data_model_op(model, step, input_state)
        _assert_data_model_observer_expectations(idx, step, observers)

    if "expect" in case:
        assert model.get("/") == case["expect"]


_DATA_MODEL_GET_EXPECT_KEYS = (
    "expect",
    "expect_absent",
    "expect_type",
    "expect_notified",
    "expect_values",
    "expect_error",
)


def _apply_data_model_get(model: Any, step: dict[str, Any]) -> None:
    step_path = step.get("path", "")
    assert any(
        k in step for k in _DATA_MODEL_GET_EXPECT_KEYS
    ), "data_model 'get' step requires an expectation"
    actual = model.get(step_path)
    if step.get("expect_absent") is True:
        assert actual is None, f"Expected path '{step_path}' to be absent, got {actual}"
    if "expect_type" in step:
        exp_type = step["expect_type"]
        expected_cls = (
            list if exp_type == "list" else (dict if exp_type == "object" else None)
        )
        if expected_cls is None:
            pytest.fail(f"Unknown expect_type '{exp_type}' in {current_case_key()}")
        assert isinstance(actual, expected_cls), (
            f"Expected path '{step_path}' to be {expected_cls.__name__},"
            f" got {type(actual)}"
        )
    if "expect" in step:
        assert actual == step["expect"], (
            f"Get at path '{step_path}' mismatch: got {actual}, expected"
            f" {step['expect']}"
        )


def _mutate_in_place(target: Any, path: str, value: Any) -> None:
    tokens = [t.replace("~1", "/").replace("~0", "~") for t in path.split("/") if t]
    if not tokens or target is None:
        return
    curr = target
    for token in tokens[:-1]:
        curr = curr[int(token)] if isinstance(curr, list) else curr[token]
    last = tokens[-1]
    if isinstance(curr, list):
        curr[int(last)] = value
    elif isinstance(curr, dict):
        curr[last] = value


def _apply_data_model_op(
    model: Any,
    step: dict[str, Any],
    input_state: dict[str, Any] | None = None,
) -> None:
    op = step.get("op")
    step_path = step.get("path", "")
    if op == "get":
        _apply_data_model_get(model, step)
    elif op == "set":
        caller_value = copy.deepcopy(step.get("value"))
        if input_state is not None:
            input_state["last_set_value"] = caller_value
        model.set(step_path, caller_value)
    elif op == "mutate_input":
        if input_state is not None:
            _mutate_in_place(
                input_state.get("last_set_value"), step_path, step.get("value")
            )
    elif op == "delete":
        model.set(step_path, None)
    elif op == "dispose":
        model.dispose()
    else:
        raise ValueError(f"Unknown data_model op: {op}")


HANDLERS: dict[str, Handler] = {
    "data_model": validate_data_model_case,
    "resolve_path": validate_resolve_path_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
