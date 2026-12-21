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

"""Runs `conformance/agent/catalog_provider.yaml`."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import pytest

from a2ui.core import CatalogApi
from a2ui.processor import FileSystemCatalogProvider, InMemoryCatalogProvider

from .catalog_harness import (
    CASE_KEYS,
    ERROR_CATEGORIES,
    EXPECT_ERROR_KEYS,
    expect_catalog,
)
from .conformance_helpers import (
    assert_known_keys,
    case_params,
    get_conformance_path,
    load_conformance_yaml,
)

provider_cases = load_conformance_yaml("agent/catalog_provider.yaml")


def test_catalog_provider_suite_is_not_empty() -> None:
    assert provider_cases


@pytest.mark.parametrize(
    "suite, case",
    case_params("agent/catalog_provider.yaml", provider_cases),
)
def test_catalog_provider_conformance(suite: str, case: Mapping[str, Any]) -> None:
    del suite
    assert case["action"] == "provide_catalog"
    assert_known_keys(case, CASE_KEYS, "provide_catalog case")
    args = case["args"]

    def provide() -> CatalogApi:
        provider_type = args.get("provider", "file_system")
        if provider_type == "file_system":
            return FileSystemCatalogProvider(
                get_conformance_path(args["path"]),
                protocol_version=args.get("protocol_version"),
                catalog_id=args.get("catalog_id"),
            ).load()
        if provider_type == "in_memory":
            return InMemoryCatalogProvider(
                args["catalog"],
                protocol_version=args.get("protocol_version"),
                catalog_id=args.get("catalog_id"),
            ).load()
        raise ValueError(f"Unknown provider: {provider_type}")

    if "expect_error" in case:
        assert_known_keys(case["expect_error"], EXPECT_ERROR_KEYS, "expect_error")
        with pytest.raises(
            ERROR_CATEGORIES[case["expect_error"]["category"]],
            match=case["expect_error"].get("message"),
        ):
            provide()
        return

    catalog = provide()
    expect_catalog(catalog, case["expect"])
