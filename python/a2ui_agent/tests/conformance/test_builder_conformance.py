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

"""Conformance tests running ``conformance/agent/builder/builder.yaml`` against golden files and schema validation."""

from __future__ import annotations

import os
from typing import Any

import pytest

from a2ui.builder import v0_9 as builder_v0_9, v1_0 as builder_v1_0
from a2ui.core.common import to_canonical_version

from .builder_suite import GOLDEN_DIR, Case, load_cases, run_case, validate_payload
from .conformance_helpers import case_params

SUITE = "agent/builder/builder.yaml"
CASES = load_cases()


@pytest.mark.parametrize("suite, case", case_params(SUITE, CASES))
def test_matches_golden(suite: str, case: Case) -> None:
    """The builder emits exactly the recorded wire payload."""
    del suite
    assert run_case(case) == case.load_golden(), case.description


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.id)
def test_golden_is_spec_valid(case: Case) -> None:
    """The recorded payload passes the validator the agent SDK uses at runtime."""
    validate_payload(case.load_golden(), case)


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.id)
def test_golden_round_trips_via_deserialize(case: Case) -> None:
    """Deserializing each golden envelope list reproduces components, surface_id, and catalog_id losslessly."""
    golden = case.load_golden()
    is_v1 = to_canonical_version(case.version) == "1.0"
    deser = builder_v1_0.deserialize if is_v1 else builder_v0_9.deserialize
    catalog = builder_v1_0.basic if is_v1 else builder_v0_9.basic

    expected_components: list[dict[str, Any]] = []
    for env in golden:
        if "createSurface" in env and env["createSurface"].get("components"):
            expected_components.extend(env["createSurface"]["components"])
        if "updateComponents" in env and env["updateComponents"].get("components"):
            expected_components.extend(env["updateComponents"]["components"])
    expected_by_id = {c["id"]: c for c in expected_components}

    for strict in (False, True):
        tree = deser(golden, catalogs=catalog, strict=strict)
        assert tree.surface_id == case.surface_id
        assert tree.catalog_id == case.catalog_id
        reflatten = tree.flatten()
        assert len(reflatten) == len(expected_components)
        assert {c["id"]: c for c in reflatten} == expected_by_id


def test_suite_covers_every_golden() -> None:
    """No golden file is orphaned by a case being renamed or removed."""
    on_disk: set[str] = set()
    for dirpath, _dirnames, filenames in os.walk(GOLDEN_DIR):
        for fname in filenames:
            if fname.endswith(".json"):
                rel = os.path.relpath(os.path.join(dirpath, fname), GOLDEN_DIR)
                on_disk.add(rel.replace(os.sep, "/"))
    declared = {case.golden for case in CASES}
    assert on_disk == declared
