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

"""Runs `core/node_resolution.yaml` with `node_resolution_runner.py`.

See `conformance/core/node_resolution.md` for the case contract.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from .harness import (
    CONFORMANCE_ROOT,
    Handler,
    assert_handlers_cover,
    case_ids,
    module_cases,
    run_conformance_case,
)
from .node_resolution_runner import run_node_resolution_case


def _validate_resolve_nodes_case(case: dict[str, Any]) -> None:
    run_node_resolution_case(case, Path(CONFORMANCE_ROOT))


HANDLERS: dict[str, Handler] = {
    "resolve_nodes": _validate_resolve_nodes_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
