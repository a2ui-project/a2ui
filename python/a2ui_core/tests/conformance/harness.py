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

"""Shared runner for the core conformance suites in `conformance/core/`.

Resolves paths and protocol versions, loads suites, assigns their cases to
test modules by suite and action through `suite_registry.CORE_SUITE_ACTIONS`,
and runs one case with the handler a module registers for its action. Skips,
expected failures and unknown keys are handled by the `CaseRunner` all Python
harnesses share (see `../conformance_case_runner.py`).
"""

from __future__ import annotations

from collections.abc import Mapping
import functools
import os
from typing import Any

import pytest
import yaml

from a2ui.core.exceptions import (
    A2uiCatalogError,
    A2uiDataError,
    A2uiExpressionError,
    A2uiIntegrityError,
    A2uiParseError,
    A2uiRecursionError,
    A2uiStateError,
    A2uiValidationError,
)

# Loaded by path and registered under this name by ../conftest.py.
from a2ui_core_tests_conformance_case_runner import (  # noqa: F401 (re-exported)
    CASE_METADATA_KEYS,
    CaseRunner,
    Handler,
    UnknownConformanceKeyError,
    assert_known_keys,
    current_case_key,
    set_current_case_key,
)
from .suite_registry import (
    EXPECTED_FAILURES,
    UNRUNNABLE_SUITES,
    UNSUPPORTED,
    routes_for_module,
)


CATEGORY_TO_EXCEPTION = {
    "ParseError": (A2uiParseError, A2uiExpressionError),
    "ValidationError": (A2uiValidationError,),
    "CatalogError": (A2uiCatalogError,),
    "IntegrityError": (A2uiIntegrityError, A2uiRecursionError),
    "RecursionError": (A2uiRecursionError,),
    "DataError": (A2uiDataError,),
    "StateError": (A2uiStateError,),
    "ExpressionError": (A2uiExpressionError,),
}


SUPPORTED_PROTOCOL_VERSIONS = {
    "v0.8",
    "v0.9",
    "v0.9.1",
    "v1.0",
    "0.8",
    "0.9",
    "0.9.1",
    "1.0",
}


RUNNER = CaseRunner(
    unrunnable_suites=UNRUNNABLE_SUITES,
    unsupported=UNSUPPORTED,
    expected_failures=EXPECTED_FAILURES,
    harness="core Python",
    missing_handler_hint=(
        "Route the action to a module in CORE_SUITE_ACTIONS and add a handler"
        " there, or add the suite to UNRUNNABLE_SUITES with a reason."
    ),
)
"""Runs core cases, skipping or expecting failure as `suite_registry` says."""


# Actions that time an operation rather than check what it returns. Their cases
# run in `test_conformance_timing`, which is marked `performance` and so runs
# only under `uv run pytest -m performance` (see timing_harness.py).
TIMING_ACTIONS = {"measure_growth", "measure_overhead"}


# Root core conformance directory resolution
CONFORMANCE_ROOT = os.environ.get(
    "CONFORMANCE_ROOT",
    os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../conformance")),
)


CORE_DIR = os.path.join(CONFORMANCE_ROOT, "core")


def find_yaml_files(dir_path: str) -> list[str]:
    results = []
    if not os.path.exists(dir_path):
        return results
    for root, _, files in os.walk(dir_path):
        for file in files:
            if file.endswith(".yaml") or file.endswith(".yml"):
                results.append(os.path.join(root, file))
    return sorted(results)


def _protocol_version_from_catalogs_list(catalogs: Any) -> str | None:
    if not isinstance(catalogs, list):
        return None
    for cat in catalogs:
        if isinstance(cat, dict) and cat.get("protocolVersion"):
            return str(cat["protocolVersion"])
    return None


def _protocol_version_from_catalog_id(cat_id: str) -> str:
    if "v08" in cat_id or "v0_8" in cat_id:
        return "v0.8"
    if "v09" in cat_id or "v0_9" in cat_id:
        return "v0.9"
    if "v10" in cat_id or "v1_0" in cat_id or "v1.0" in cat_id:
        return "1.0"
    return "v0.9"


def resolve_protocol_version(case: dict[str, Any]) -> str | None:
    if case.get("protocolVersion"):
        return str(case["protocolVersion"])
    cat_spec = case.get("catalog") if isinstance(case.get("catalog"), dict) else {}
    if cat_spec.get("protocolVersion"):
        return str(cat_spec["protocolVersion"])
    c_schema = (
        case.get("catalogSchema") if isinstance(case.get("catalogSchema"), dict) else {}
    )
    if c_schema.get("protocolVersion"):
        return str(c_schema["protocolVersion"])
    from_list = _protocol_version_from_catalogs_list(case.get("catalogs"))
    if from_list:
        return from_list
    cat_id = str(
        case.get("catalogId")
        or cat_spec.get("catalogId")
        or c_schema.get("catalogId")
        or ""
    )
    return _protocol_version_from_catalog_id(cat_id)


def resolve_catalog_id(case: dict[str, Any]) -> str | None:
    cat_spec = case.get("catalog") if isinstance(case.get("catalog"), dict) else {}
    c_schema = (
        cat_spec.get("catalogSchema")
        if isinstance(cat_spec.get("catalogSchema"), dict)
        else {}
    )
    return (
        case.get("catalogId") or cat_spec.get("catalogId") or c_schema.get("catalogId")
    )


ConformanceCase = tuple[str, str, dict[str, Any]]
"""A loaded case: its pytest id (`<suite>::<name>`), its suite, and the case."""


@functools.cache
def load_suite(rel_path: str) -> tuple[tuple[ConformanceCase, ...], tuple[str, ...]]:
    """Loads one suite into its cases and the problems found while loading it.

    Problems are collected rather than raised so that a single malformed suite
    does not abort collection of every other case. `test_all_suites_load`
    reports them.
    """
    file_path = os.path.join(CONFORMANCE_ROOT, rel_path)
    try:
        with open(file_path, "r", encoding="utf-8") as f:
            data = yaml.safe_load(f)
    except Exception as err:
        return (), (f"{rel_path}: failed to parse: {err}",)
    if not isinstance(data, list):
        return (), (
            f"{rel_path}: expected a list of test cases, got {type(data).__name__}",
        )
    cases: list[ConformanceCase] = []
    errors: list[str] = []
    for index, case in enumerate(data):
        if not isinstance(case, dict):
            errors.append(f"{rel_path}: entry {index} is not a mapping")
            continue
        name = case.get("name")
        if not name:
            errors.append(f"{rel_path}: entry {index} has no 'name'")
            continue
        cases.append((f"{rel_path}::{name}", rel_path, case))
    return tuple(cases), tuple(errors)


def discover_core_suites() -> list[str]:
    """Every `core/*.yaml` suite on disk, relative to the conformance root."""
    return [
        os.path.relpath(path, CONFORMANCE_ROOT).replace(os.sep, "/")
        for path in find_yaml_files(CORE_DIR)
    ]


def module_actions(module_file: str) -> set[str]:
    """The actions `CORE_SUITE_ACTIONS` routes to a test module, from any suite."""
    return {action for _, action in routes_for_module(os.path.basename(module_file))}


def module_cases(module_file: str) -> list[ConformanceCase]:
    """The cases whose suite and action `CORE_SUITE_ACTIONS` routes to a test module."""
    routes = routes_for_module(os.path.basename(module_file))
    cases: list[ConformanceCase] = []
    for suite in sorted({suite for suite, _ in routes}):
        cases.extend(
            loaded
            for loaded in load_suite(suite)[0]
            if (suite, str(loaded[2].get("action"))) in routes
        )
    return cases


def case_ids(cases: list[ConformanceCase]) -> list[str]:
    """The pytest ids of loaded cases."""
    return [test_id for test_id, _, _ in cases]


def assert_handlers_cover(module_file: str, handlers: Mapping[str, Handler]) -> None:
    """Checks that a module's handlers are exactly the actions routed to it.

    A handler for an action no suite routes to the module fails too, so the
    table stays an exact record of what the module runs.
    """
    actions = module_actions(module_file)
    module = os.path.basename(module_file)
    missing = sorted(actions - set(handlers))
    assert not missing, f"{module} has no handler for actions {missing}"
    unused = sorted(set(handlers) - actions)
    assert not unused, f"{module} has handlers for actions not routed to it: {unused}"


def run_conformance_case(
    test_id: str,
    rel_path: str,
    case: dict[str, Any],
    handlers: Mapping[str, Handler],
) -> None:
    """Runs one case with the handler for its action.

    Fails a case that names a protocol version Python does not know, then
    hands it to `RUNNER`: a case in `UNRUNNABLE_SUITES` or `UNSUPPORTED` is
    skipped with its reason; a case in `EXPECTED_FAILURES` must fail, and is
    recorded as xfailed; an unknown key fails a case either way.
    """
    set_current_case_key(f"{rel_path}#{case.get('name', '')}")
    ver = resolve_protocol_version(case)
    if ver and ver not in SUPPORTED_PROTOCOL_VERSIONS:
        pytest.fail(
            f"Test case '{test_id}' specifies unsupported protocol version '{ver}'."
        )
    RUNNER.run(test_id, rel_path, case, handlers)
