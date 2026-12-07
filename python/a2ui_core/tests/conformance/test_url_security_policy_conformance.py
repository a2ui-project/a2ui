# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Runs `core/url_security_policy.yaml` against Python's URL security policy."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from ..url_security_policy_runner import (
    run_url_policy_check_case,
    run_url_policy_entries_case,
    run_url_policy_resolution_case,
    run_url_redact_case,
)
from .harness import (
    CONFORMANCE_ROOT,
    Handler,
    assert_handlers_cover,
    case_ids,
    module_cases,
    run_conformance_case,
)


def _handle_url_policy_resolution(case: dict[str, Any]) -> None:
    run_url_policy_resolution_case(case, Path(CONFORMANCE_ROOT))


HANDLERS: dict[str, Handler] = {
    "url_policy_check": run_url_policy_check_case,
    "url_policy_entries": run_url_policy_entries_case,
    "url_policy_resolution": _handle_url_policy_resolution,
    "url_redact": run_url_redact_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
