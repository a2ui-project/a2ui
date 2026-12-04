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

Resolves paths and protocol versions, discovers suites, assigns their cases to
test modules through `suite_registry.owner_for_case`, and runs one case with
the handler a module registers for its action.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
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

from .node_resolution_runner import UnknownConformanceKeyError
from .suite_registry import (
    EXPECTED_FAILURES,
    UNRUNNABLE_SUITES,
    UNSUPPORTED,
    owner_for_case,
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


CASE_METADATA_KEYS: frozenset[str] = frozenset({
    "name",
    "description",
    "features",
})


_CURRENT_CASE_KEY: str = ""


def assert_known_keys(
    obj: Mapping[str, Any],
    allowed: frozenset[str],
    where: str,
    case_key: str | None = None,
) -> None:
    target = case_key or _CURRENT_CASE_KEY or str(obj.get("name", "<unknown>"))
    for key in obj:
        if key not in allowed:
            raise UnknownConformanceKeyError(f"Unknown {where} '{key}' in {target}")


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


def current_case_key() -> str:
    """The `<suite>#<case>` key of the case running now, for error messages."""
    return _CURRENT_CASE_KEY


def set_current_case_key(case_key: str) -> None:
    """Records the `<suite>#<case>` key of the case about to run."""
    global _CURRENT_CASE_KEY
    _CURRENT_CASE_KEY = case_key


Handler = Callable[[dict[str, Any]], None]
"""Runs one case of an action and raises if the SDK disagrees with it."""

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


def module_cases(module_file: str) -> list[ConformanceCase]:
    """The cases of every discovered suite whose `(suite, action)` belongs to `module_file`."""
    module = os.path.basename(module_file)
    cases: list[ConformanceCase] = []
    for suite in discover_core_suites():
        if suite in UNRUNNABLE_SUITES:
            continue
        for test_id, rel_path, case in load_suite(suite)[0]:
            if owner_for_case(rel_path, case.get("action")) == module:
                cases.append((test_id, rel_path, case))
    return cases


def case_ids(cases: list[ConformanceCase]) -> list[str]:
    """The pytest ids of loaded cases."""
    return [test_id for test_id, _, _ in cases]


def assert_handlers_cover(module_file: str, handlers: Mapping[str, Handler]) -> None:
    """Checks that a module has a handler for each action its suites use.

    A handler no case uses fails too, so the table stays an exact record of
    what the module runs.
    """
    actions = {str(case.get("action")) for _, _, case in module_cases(module_file)}
    module = os.path.basename(module_file)
    missing = sorted(actions - set(handlers))
    assert not missing, f"{module} has no handler for actions {missing}"
    unused = sorted(set(handlers) - actions)
    assert not unused, f"{module} has handlers no case uses: {unused}"


def run_conformance_case(
    test_id: str,
    rel_path: str,
    case: dict[str, Any],
    handlers: Mapping[str, Handler],
) -> None:
    """Runs one case with the handler for its action.

    A case in `UNRUNNABLE_SUITES` or `UNSUPPORTED` is skipped with its reason.
    A case in `EXPECTED_FAILURES` must fail, and is recorded as xfailed; one
    that passes fails the test. An unknown key fails a case either way.
    """
    case_key = f"{rel_path}#{case.get('name', '')}"
    set_current_case_key(case_key)

    ver = resolve_protocol_version(case)
    if ver and ver not in SUPPORTED_PROTOCOL_VERSIONS:
        pytest.fail(
            f"Test case '{test_id}' specifies unsupported protocol version '{ver}'."
        )

    if rel_path in UNRUNNABLE_SUITES:
        pytest.skip(UNRUNNABLE_SUITES[rel_path])

    if case_key in UNSUPPORTED:
        pytest.skip(UNSUPPORTED[case_key])

    action = case.get("action")
    if not action or not isinstance(action, str):
        pytest.fail(f"Test case '{test_id}' missing required 'action' field.")

    handler = handlers.get(action)
    if handler is None:
        raise UnknownConformanceKeyError(
            f"Action '{action}' has no handler for {rel_path} in the core Python"
            " harness. Add one to the module ACTION_OWNERS assigns the action to,"
            " or add the suite to UNRUNNABLE_SUITES with a reason."
        )

    if case_key in EXPECTED_FAILURES:
        try:
            handler(case)
        except UnknownConformanceKeyError:
            raise
        except (Exception, pytest.fail.Exception):
            pytest.xfail(EXPECTED_FAILURES[case_key])
        pytest.fail(f"Expected failure '{case_key}' passed unexpectedly.")
    else:
        handler(case)
