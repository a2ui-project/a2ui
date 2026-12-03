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

"""Runs `core/functions.yaml` and `core/index_function.yaml`: the basic
catalog functions and the `@index` system function.
"""

from __future__ import annotations

import sys
from typing import Any

import pytest

from a2ui.core.exceptions import A2uiCatalogError, A2uiExpressionError
from a2ui.core.resolution import DataContext
from a2ui.core.state import DataModel, SurfaceModel

from .catalogs import (
    get_catalogs_for_test_case,
    load_catalog_path,
    normalize_version,
    v09_catalog,
)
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
from .processing_cases import validate_pure_validation_case


class _RaisingSurfaceModel(SurfaceModel):
    """A surface that raises evaluation errors rather than dispatching them.

    A surface reports a failed function call as an error payload, which drops
    the exception class. Re-raising the exception being handled lets a case
    check the error category.
    """

    def dispatch_error(self, error: dict[str, Any]) -> None:
        code = error.get("code")
        message = str(error.get("message") or "")
        if code == "CATALOG_ERROR":
            raise A2uiCatalogError(message)
        if code in ("EXPRESSION_ERROR", "EXECUTION_ERROR"):
            raise A2uiExpressionError(message)
        exc = sys.exc_info()[1]
        if exc is None:
            super().dispatch_error(error)
            return
        raise exc


_EVALUATE_FUNCTION_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalogId",
    "catalogPaths",
    "dataModel",
    "expect",
    "expect_error",
    "expectError",
    "function",
    "locale",
    "protocolVersion",
    "surface",
    "useBasicCatalog",
})


_EVALUATE_FUNCTION_SURFACE_KEYS: frozenset[str] = frozenset({
    "catalogId",
})


def _evaluate_function_on_surface(case: dict[str, Any]) -> Any:
    """Evaluates the case's function as a call on a surface (the `surface` block).

    The surface is built for the case's protocolVersion. Its available catalogs
    are the catalogPaths entries built for that version, and its default
    catalog is the one `surface.catalogId` names, if any. The call goes through
    the SDK's catalog resolution, naming the case's call-level `catalogId`.
    """
    assert_known_keys(case["surface"], _EVALUATE_FUNCTION_SURFACE_KEYS, "surface key")
    version = case["protocolVersion"]
    available = {
        cat.catalog_id: cat
        for cat in (load_catalog_path(p) for p in case["catalogPaths"])
        if normalize_version(cat.protocol_version) == normalize_version(version)
    }
    default_id = case["surface"].get("catalogId")
    default_cat = available[default_id] if default_id else None
    surface = _RaisingSurfaceModel(
        surface_id="main",
        default_catalog=default_cat,
        available_catalogs=available,
        data_model=DataModel(case.get("dataModel") or {}),
        protocol_version=version,
    )
    surface.locale = case.get("locale", "en-US")
    context = DataContext(surface=surface, path="/")
    call_key = "@call" if context.at_least_v10 else "call"
    call: dict[str, Any] = {call_key: case["function"], "args": case["args"]}
    if "catalogId" in case:
        call["catalogId"] = case["catalogId"]
    return context.resolve_dynamic_value(call)


def _evaluate_function_standalone(case: dict[str, Any]) -> Any:
    func_name = case["function"]
    args = case["args"]
    catalogs = get_catalogs_for_test_case(case)
    default_cat = catalogs[0] if catalogs else v09_catalog
    surface = SurfaceModel(
        surface_id="main",
        default_catalog=default_cat,
        data_model=DataModel(case.get("dataModel") or {}),
    )
    surface.locale = case.get("locale", "en-US")
    context = DataContext(surface=surface, path="/")
    functions = getattr(default_cat, "functions", None)
    if functions and func_name in functions:
        fn = functions[func_name]
        if getattr(fn, "execute_func", None) is not None:
            return fn.execute_func(args, context)
        return fn.execute(args, context)
    return context.resolve_dynamic_value({"call": func_name, "args": args})


def validate_evaluate_function_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _EVALUATE_FUNCTION_CASE_KEYS, "case key")
    assert (
        "expect" in case or "expectError" in case or "expect_error" in case
    ), "evaluate_function case requires 'expect' or 'expectError'"
    expect_error = case.get("expectError") or case.get("expect_error")
    runner = (
        _evaluate_function_on_surface
        if "surface" in case
        else _evaluate_function_standalone
    )
    if expect_error:
        with assert_raises(expect_error):
            runner(case)
    else:
        assert runner(case) == case.get("expect")


HANDLERS: dict[str, Handler] = {
    "evaluate_function": validate_evaluate_function_case,
    "validate": validate_pure_validation_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
