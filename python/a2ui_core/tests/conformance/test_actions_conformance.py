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

"""Runs `core/actions.yaml`: resolving and dispatching component actions."""

from __future__ import annotations

import copy
from typing import Any

import pytest

from a2ui.core.exceptions import A2uiValidationError
from a2ui.core.resolution import DataContext
from a2ui.core.state import DataModel, SurfaceModel

from .catalogs import get_catalogs_for_test_case, v09_catalog
from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    module_cases,
    run_conformance_case,
)


_DISPATCH_ACTION_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "actionPayload",
    "catalog",
    "catalogPaths",
    "catalogs",
    "dataModel",
    "expectDataModel",
    "expectDispatched",
    "expectError",
    "metadata",
    "protocolVersion",
    "scope",
    "sourceComponentId",
    "surfaceId",
    "useBasicCatalog",
    "userActivation",
})


_EXPECT_DISPATCHED_KEYS: frozenset[str] = frozenset({
    "catalogId",
    "context",
    "hasTimestamp",
    "metadata",
    "name",
    "sourceComponentId",
    "surfaceId",
    "timestampIso8601",
    "userMessage",
})


def _assert_dispatched_action_event(
    case: dict[str, Any],
    expect_dispatched: dict[str, Any] | None,
    dispatched: list[dict[str, Any]],
) -> None:
    if "expectDispatched" in case and expect_dispatched is None:
        assert len(dispatched) == 0, f"Expected no dispatched event, got {dispatched}"
        return
    if expect_dispatched is None:
        return
    assert_known_keys(
        expect_dispatched, _EXPECT_DISPATCHED_KEYS, "expectDispatched key"
    )
    assert len(dispatched) >= 1, "Expected action to be dispatched, but none was"
    actual = dispatched[0]
    for key in (
        "name",
        "context",
        "userMessage",
        "surfaceId",
        "sourceComponentId",
        "metadata",
    ):
        if key in expect_dispatched:
            assert actual.get(key) == expect_dispatched[key]
    if expect_dispatched.get("hasTimestamp") or expect_dispatched.get(
        "timestampIso8601"
    ):
        assert isinstance(actual.get("timestamp"), str) and bool(
            actual.get("timestamp")
        )


def _build_dispatch_action_catalog(case: dict[str, Any]) -> Any:
    from a2ui.core.catalog import FunctionImplementation

    catalogs = get_catalogs_for_test_case(case)
    base_cat = catalogs[0] if catalogs else v09_catalog

    def _inc_counter(args: dict[str, Any], ctx: Any = None, _sig: Any = None) -> None:
        target_path = args.get("path", "/count")
        step = args.get("step", 1)
        curr = ctx.data_model.get(target_path) or 0
        ctx.data_model.set(target_path, curr + step)

    def _fail_action(_args: dict[str, Any], _ctx: Any = None, _sig: Any = None) -> None:
        raise RuntimeError("Action execution failed")

    default_cat = copy.copy(base_cat)
    default_cat.functions = dict(getattr(base_cat, "functions", {}) or {})
    default_cat.functions["incrementCounter"] = FunctionImplementation(
        name="incrementCounter",
        return_type="void",
        schema={
            "type": "object",
            "properties": {"path": {"type": "string"}, "step": {"type": "number"}},
        },
        execute=_inc_counter,
    )
    default_cat.functions["failingAction"] = FunctionImplementation(
        name="failingAction",
        return_type="void",
        schema={"type": "object", "properties": {}},
        execute=_fail_action,
    )
    return default_cat


def validate_dispatch_action_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _DISPATCH_ACTION_CASE_KEYS, "case key")
    assert (
        "expectError" in case or "expectDispatched" in case or "expectDataModel" in case
    ), "dispatch_action case requires an expectation"
    action_payload = case["actionPayload"]
    surface_id = case.get("surfaceId", "main")
    source_comp_id = case.get("sourceComponentId", "test_comp")
    user_activation = bool(case.get("userActivation", True))
    expect_error = case.get("expectError")

    default_cat = _build_dispatch_action_catalog(case)
    data_model = DataModel(case.get("dataModel") or {})
    surface = SurfaceModel(
        surface_id=surface_id,
        default_catalog=default_cat,
        data_model=data_model,
        protocol_version=default_cat.protocol_version,
    )
    dispatched: list[dict[str, Any]] = []
    surface_errors: list[dict[str, Any]] = []
    captured_renderer_errors: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda evt: dispatched.append(evt))

    raw_ver = str(getattr(default_cat, "protocol_version", "v0.9") or "v0.9")
    ver = raw_ver if raw_ver.startswith("v") else f"v{raw_ver}"

    def _on_surf_err(err: dict[str, Any]) -> None:
        surface_errors.append(err)
        captured_renderer_errors.append({"version": ver, "error": dict(err)})

    surface.on_error.subscribe(_on_surf_err)
    context = DataContext(surface=surface, path=case.get("scope") or "/")

    if expect_error:
        with assert_raises(expect_error, captured_renderer_errors):
            resolved = context.resolve_action(
                action_payload, is_user_activated=user_activation
            )
            if isinstance(resolved, dict):
                surface.dispatch_action(
                    resolved,
                    source_component_id=source_comp_id,
                    metadata=case.get("metadata"),
                )
            if surface_errors:
                err = surface_errors[-1]
                raise A2uiValidationError(
                    err.get("message", "Invalid action"),
                    code=err.get("code"),
                    surface_id=err.get("surfaceId"),
                )
    else:
        resolved = context.resolve_action(
            action_payload, is_user_activated=user_activation
        )
        if isinstance(resolved, dict):
            surface.dispatch_action(
                resolved,
                source_component_id=source_comp_id,
                metadata=case.get("metadata"),
            )
        _assert_dispatched_action_event(case, case.get("expectDispatched"), dispatched)
        if case.get("expectDataModel") is not None:
            assert data_model.get("/") == case["expectDataModel"]


HANDLERS: dict[str, Handler] = {
    "dispatch_action": validate_dispatch_action_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
