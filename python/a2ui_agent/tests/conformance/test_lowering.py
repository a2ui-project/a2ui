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

"""Checks the v0.9 lowering tables in `lowering.py` against the suites."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path

from .conformance_helpers import get_conformance_path
from .conformance_helpers import load_conformance_yaml
from .lowering import V1_ONLY_CASES


def test_v1_only_cases_exist_in_suites():
    """Ensures every case name listed in `V1_ONLY_CASES` matches a live YAML case."""
    agent_root = Path(get_conformance_path("agent"))
    all_case_names: set[str] = set()
    for yaml_path in sorted(agent_root.rglob("*.yaml")):
        rel = f"agent/{yaml_path.relative_to(agent_root).as_posix()}"
        for case in load_conformance_yaml(rel):
            if isinstance(case, Mapping) and isinstance(case.get("name"), str):
                all_case_names.add(case["name"])
    missing = [name for name in V1_ONLY_CASES if name not in all_case_names]
    assert missing == [], f"Stale V1_ONLY_CASES entries: {missing}"
