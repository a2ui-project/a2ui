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

"""Shared helpers for the catalog suites in `conformance/agent/`.

The suites are written against the blueprint APIs, so a case runs against
`FileSystemCatalogProvider`, `InMemoryCatalogProvider`, `CatalogConfig`, the
transformers in `a2ui.catalog_transformers`, and `a2ui.utils.resolve_catalogs`
directly.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from a2ui.catalog_transformers import (
    CatalogTransformer,
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.core import A2uiCatalogError, A2uiValidationError, CatalogApi
from a2ui.core.common import to_protocol_version
from a2ui.processor import CatalogConfig, InMemoryCatalogProvider

from .conformance_helpers import assert_known_keys, load_conformance_json

CASE_KEYS = frozenset({
    "name",
    "description",
    "features",
    "action",
    "args",
    "expect",
    "expect_error",
})
EXPECT_ERROR_KEYS = frozenset({"category", "message"})
_CATALOG_EXPECT_KEYS = frozenset({
    "catalog_id",
    "protocol_version",
    "components",
    "functions",
})


def _transformer(spec: Mapping[str, Any]) -> CatalogTransformer:
    if "component_pruning" in spec:
        return ComponentPruningTransformer(spec["component_pruning"])
    if "function_pruning" in spec:
        return FunctionPruningTransformer(spec["function_pruning"])
    raise ValueError(f"Unknown transformer: {spec}")


def catalog_config(entry: str | Mapping[str, Any]) -> CatalogConfig:
    """Builds the catalog registration that a case describes.

    A catalog document without a `catalogId` takes its path as its id, and one
    without a `protocolVersion` runs under v0.9, the specification default for
    undeclared documents.
    """
    if isinstance(entry, str):
        entry = {"catalog": entry}
    path = entry["catalog"]
    document = load_conformance_json(path)
    catalog = InMemoryCatalogProvider(
        document,
        protocol_version=None if "protocolVersion" in document else "v0.9",
        catalog_id=None if "catalogId" in document else path,
    ).load()
    return CatalogConfig(
        catalog,
        transformers=[_transformer(spec) for spec in entry.get("transformers", [])],
    )


def expect_catalog(catalog: CatalogApi, expected: Mapping[str, Any]) -> None:
    """Checks a catalog against a case's expectations. Name lists are exhaustive."""
    assert_known_keys(expected, _CATALOG_EXPECT_KEYS, "expect.catalog")
    if "catalog_id" in expected:
        assert catalog.catalog_id == expected["catalog_id"]
    if "protocol_version" in expected:
        assert (
            to_protocol_version(catalog.protocol_version).value
            == expected["protocol_version"]
        )
    if "components" in expected:
        assert sorted(catalog.components) == sorted(set(expected["components"]))
    if "functions" in expected:
        assert sorted(catalog.functions) == sorted(set(expected["functions"]))


ERROR_CATEGORIES: dict[str, type[Exception]] = {
    "CatalogError": A2uiCatalogError,
    "ValidationError": A2uiValidationError,
}
