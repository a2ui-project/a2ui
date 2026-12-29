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

"""Runs `conformance/agent/catalog_transformer.yaml`."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import pytest

from .catalog_harness import CASE_KEYS, catalog_config, expect_catalog
from .conformance_helpers import (
    assert_known_keys,
    case_params,
    load_conformance_yaml,
)

transformer_cases = load_conformance_yaml("agent/catalog_transformer.yaml")


def test_catalog_transformer_suite_is_not_empty() -> None:
    assert transformer_cases


@pytest.mark.parametrize(
    "suite, case",
    case_params("agent/catalog_transformer.yaml", transformer_cases),
)
def test_catalog_transformer_conformance(suite: str, case: Mapping[str, Any]) -> None:
    del suite
    assert case["action"] == "transform_catalog"
    assert_known_keys(case, CASE_KEYS, "transform_catalog case")
    catalog = catalog_config(case["args"]).transformed_catalog
    expect_catalog(catalog, case["expect"])
