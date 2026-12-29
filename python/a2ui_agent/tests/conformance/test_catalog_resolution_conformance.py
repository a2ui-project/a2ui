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

"""Runs `conformance/agent/catalog_resolution.yaml`."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import pytest

from a2ui.core import CatalogApi
from a2ui.utils import resolve_catalogs

from .catalog_harness import (
    CASE_KEYS,
    ERROR_CATEGORIES,
    EXPECT_ERROR_KEYS,
    catalog_config,
    expect_catalog,
)
from .conformance_helpers import (
    assert_known_keys,
    case_params,
    load_conformance_yaml,
)

_RESOLVE_EXPECT_KEYS = frozenset({"active_catalog_ids", "catalogs"})

resolution_cases = load_conformance_yaml("agent/catalog_resolution.yaml")


def test_catalog_resolution_suite_is_not_empty() -> None:
    assert resolution_cases


@pytest.mark.parametrize(
    "suite, case",
    case_params("agent/catalog_resolution.yaml", resolution_cases),
)
def test_catalog_resolution_conformance(suite: str, case: Mapping[str, Any]) -> None:
    del suite
    assert case["action"] == "resolve_catalogs"
    assert_known_keys(case, CASE_KEYS, "resolve_catalogs case")
    args = case["args"]

    def resolve() -> list[CatalogApi]:
        return resolve_catalogs(
            [catalog_config(entry) for entry in args["catalogs"]],
            args.get("renderer_capabilities"),
            accepts_inline_catalogs=args.get("accepts_inline_catalogs", False),
        )

    if "expect_error" in case:
        assert_known_keys(case["expect_error"], EXPECT_ERROR_KEYS, "expect_error")
        with pytest.raises(
            ERROR_CATEGORIES[case["expect_error"]["category"]],
            match=case["expect_error"].get("message"),
        ):
            resolve()
        return

    catalogs = resolve()
    expect = case["expect"]
    assert_known_keys(expect, _RESOLVE_EXPECT_KEYS, "resolve_catalogs expect")
    catalog_ids = [catalog.catalog_id for catalog in catalogs]
    assert sorted(catalog_ids) == sorted(expect["active_catalog_ids"])
    by_id = {catalog.catalog_id: catalog for catalog in catalogs}
    for expected in expect.get("catalogs", []):
        expect_catalog(by_id[expected["catalog_id"]], expected)
