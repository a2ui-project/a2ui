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
from typing import Any

import pytest

from . import lowering as lowering_mod
from .conformance_helpers import get_conformance_path
from .conformance_helpers import load_conformance_yaml
from .lowering import SUITE_VERSIONS
from .lowering import V1_ONLY_CASES
from .lowering import suite_version_params
from .lowering import targets_pre_v1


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


@pytest.mark.parametrize(
    ("protocol_version", "expected"),
    [
        ("0.8", True),
        ("v0.8", True),
        ("0.9", True),
        ("v0.9", True),
        ("0.9.1", True),
        ("v0.9.1", True),
        ("1.0", False),
        ("v1.0", False),
        (None, False),
    ],
)
@pytest.mark.parametrize("in_args", [True, False])
def test_targets_pre_v1(
    protocol_version: str | None,
    expected: bool,
    in_args: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Detects pre-1.0 catalogs whether declared under `args` or top-level `catalogs`."""
    monkeypatch.setattr(
        lowering_mod,
        "case_catalog_version",
        lambda source: (
            source.get("catalogs", [{}])[0].get("protocolVersion")
            if isinstance(source.get("catalogs"), list)
            else None
        ),
    )
    catalog_entry: dict[str, Any] = {}
    if protocol_version is not None:
        catalog_entry["protocolVersion"] = protocol_version
    case: dict[str, Any] = (
        {"args": {"catalogs": [catalog_entry]}}
        if in_args
        else {"catalogs": [catalog_entry]}
    )
    assert targets_pre_v1(case) is expected


def test_suite_version_params_filters_pre_v1_and_preserves_marks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Omits `v0.9-lowered` for pre-1.0 cases, formats ids, and keeps pytest marks."""
    monkeypatch.setattr(
        lowering_mod,
        "case_catalog_version",
        lambda source: (
            source["catalogs"][0].get("protocolVersion")
            if source.get("catalogs")
            else None
        ),
    )
    v1_mark = pytest.mark.skip(reason="v1 skip")
    v09_mark = pytest.mark.xfail(reason="v0.9 xfail")
    params = [
        pytest.param(
            "agent/suite.yaml",
            {"name": "v1_case", "args": {"catalogs": [{"protocolVersion": "1.0"}]}},
            marks=v1_mark,
            id="agent/suite.yaml::v1_case",
        ),
        pytest.param(
            "agent/suite.yaml",
            {"name": "v09_case", "catalogs": [{"protocolVersion": "0.9"}]},
            marks=v09_mark,
            id="agent/suite.yaml::v09_case",
        ),
    ]

    expanded = suite_version_params(params)

    assert [(p.id, p.values[2], [m.mark for m in p.marks]) for p in expanded] == [
        ("agent/suite.yaml::v1_case-v1.0", SUITE_VERSIONS[0], [v1_mark.mark]),
        ("agent/suite.yaml::v1_case-v0.9-lowered", SUITE_VERSIONS[1], [v1_mark.mark]),
        ("agent/suite.yaml::v09_case-v1.0", SUITE_VERSIONS[0], [v09_mark.mark]),
    ]
