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

"""Runs `core/message_processor_scaling.yaml`, whose cases time an operation.

They are marked `performance`, so they run only under
`uv run pytest -m performance` (see `../timing_harness.py`).
"""

from __future__ import annotations

from collections.abc import Callable
import json
from typing import Any

import pytest

from a2ui.core.processing import MessageProcessor, MessageProcessorOptions
from a2ui.core.validation import RELAXED_VALIDATION

from .catalogs import load_catalog_path
from .harness import (
    CASE_METADATA_KEYS,
    TIMING_ACTIONS,
    assert_known_keys,
    case_ids,
    module_cases,
    set_current_case_key,
)


_MEASURE_GROWTH_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalogPaths",
    "max_ratio",
    "operation",
    "payload",
    "protocolVersion",
    "sizes",
})


_TIMING_ARGS_KEYS: frozenset[str] = frozenset({
    "validation_config",
})


def _timed_processing(
    case: dict[str, Any],
) -> Callable[[str], Callable[[], object]]:
    """Returns how a `process_messages` timing case prepares a timed run.

    The catalogs are built and the payload decoded before the timing starts.
    Each timed run creates a processor and hands it every message in one
    `process_messages` call.
    """
    assert_known_keys(case, _MEASURE_GROWTH_CASE_KEYS, "case key")
    assert_known_keys(case["args"], _TIMING_ARGS_KEYS, "args key")
    catalogs = [load_catalog_path(p) for p in case["catalogPaths"]]
    config = {"none": None, "relaxed": RELAXED_VALIDATION}[
        case["args"]["validation_config"]
    ]
    options = MessageProcessorOptions(validation_config=config)

    def prepare(payload: str) -> Callable[[], object]:
        messages = json.loads(payload)
        return lambda: MessageProcessor(catalogs, options=options).process_messages(
            messages
        )

    return prepare


CASES = module_cases(__file__)


def test_timing_cases_have_handlers() -> None:
    """Every timing case is one `test_conformance_timing` can run.

    The timing cases run only under `-m performance`, so this check runs with
    the other tests to catch a case the harness cannot run.
    """
    assert CASES, "No timing cases found under conformance/core."
    for test_id, _, case in CASES:
        assert case.get("action") in TIMING_ACTIONS, test_id
        assert (case.get("action"), case.get("operation")) == (
            "measure_growth",
            "process_messages",
        ), f"{test_id}: the core harness has no handler for this timing case."
        _timed_processing(case)


@pytest.mark.performance
@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_timing(
    test_id: str, rel_path: str, case: dict[str, Any], timing: Any
) -> None:
    """Runs a `measure_growth` case of `core/message_processor_scaling.yaml`."""
    set_current_case_key(f"{rel_path}#{case.get('name', '')}")
    assert case["action"] == "measure_growth", test_id
    assert case["operation"] == "process_messages", test_id
    timing.measure_growth(case, _timed_processing(case))
