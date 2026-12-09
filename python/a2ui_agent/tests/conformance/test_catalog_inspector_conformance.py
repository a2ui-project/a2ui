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

"""Conformance runner for `conformance/agent/experimental/catalog_inspector.yaml`."""

from __future__ import annotations

from typing import Any

import pytest

from a2ui.utils.experimental import (
    CatalogSchemaInspector,
    PropertyInfo,
    resolve_default_catalog_id,
)

from .conformance_helpers import (
    assert_known_keys,
    case_params,
    load_conformance_yaml,
)
from .format_harness import (
    CASE_METADATA_KEYS,
    assert_raises,
    setup_catalog_from_document,
)

SUITE = "agent/experimental/catalog_inspector.yaml"
CASES = load_conformance_yaml(SUITE)

_CASE_KEYS = CASE_METADATA_KEYS | frozenset({
    "action",
    "operation",
    "component",
    "property",
    "method",
    "expect",
    "expectError",
    "expect_error",
})

_EXPECT_KEYS = frozenset({
    "catalog_id",
    "protocol_version",
    "component_names",
    "catalog_ids",
    "default_catalog_id",
    "components",
})

_COMPONENT_EXPECT_KEYS = frozenset({
    "description",
    "properties",
    "required",
    "is_checkable",
    "custom_envelope_properties",
    "allowed_parents",
    "allowed_children",
    "property_infos",
})

_PROPERTY_INFO_KEYS = frozenset({
    "name",
    "required",
    "kind",
    "value_type",
    "is_integer",
    "description",
    "enum_values",
    "child_id_key",
    "label_key",
})


def _assert_property_info(
    actual: PropertyInfo, prop_name: str, expected: dict[str, Any]
) -> None:
    assert_known_keys(expected, _PROPERTY_INFO_KEYS, f"property_infos.{prop_name}")
    assert actual.name == expected.get("name", prop_name)
    if "required" in expected:
        assert actual.required is expected["required"]
    if "kind" in expected:
        assert actual.kind == expected["kind"]
    if "value_type" in expected:
        assert actual.value_type == expected["value_type"]
    if "is_integer" in expected:
        assert actual.is_integer is expected["is_integer"]
    if "description" in expected:
        assert actual.description == expected["description"]
    if "enum_values" in expected:
        exp_enum = expected["enum_values"]
        assert (
            list(actual.enum_values) if actual.enum_values is not None else None
        ) == exp_enum
    if "child_id_key" in expected:
        assert actual.child_id_key == expected["child_id_key"]
    if "label_key" in expected:
        assert actual.label_key == expected["label_key"]


def _assert_component_expectations(
    inspector: CatalogSchemaInspector,
    comp_name: str,
    expected: dict[str, Any],
) -> None:
    assert_known_keys(expected, _COMPONENT_EXPECT_KEYS, f"components.{comp_name}")
    if "description" in expected:
        assert inspector.component_description(comp_name) == expected["description"]
    if "properties" in expected:
        assert list(inspector.component_properties(comp_name)) == expected["properties"]
    if "required" in expected:
        assert inspector.component_required(comp_name) == frozenset(
            expected["required"]
        )
    if "is_checkable" in expected:
        assert inspector.is_checkable(comp_name) is expected["is_checkable"]
    if "custom_envelope_properties" in expected:
        assert inspector.custom_envelope_properties(comp_name) == frozenset(
            expected["custom_envelope_properties"]
        )
    if "allowed_parents" in expected:
        assert list(inspector.allowed_parents(comp_name)) == expected["allowed_parents"]
    if "allowed_children" in expected:
        assert (
            list(inspector.allowed_children(comp_name)) == expected["allowed_children"]
        )
    if "property_infos" in expected:
        by_name = {
            info.name: info for info in inspector.component_property_infos(comp_name)
        }
        for prop_name, prop_expect in expected["property_infos"].items():
            assert (
                prop_name in by_name
            ), f"Missing PropertyInfo for {comp_name}.{prop_name}"
            _assert_property_info(by_name[prop_name], prop_name, prop_expect)
            assert inspector.property_info(comp_name, prop_name) == by_name[prop_name]


def _resolve_lookup_component_method(
    inspector: CatalogSchemaInspector, method: str
) -> Any:
    dispatch = {
        "component_description": inspector.component_description,
        "component_properties": inspector.component_properties,
        "component_required": inspector.component_required,
        "component_property_infos": inspector.component_property_infos,
        "is_checkable": inspector.is_checkable,
        "custom_envelope_properties": inspector.custom_envelope_properties,
        "allowed_parents": inspector.allowed_parents,
        "allowed_children": inspector.allowed_children,
    }
    return dispatch[method]


@pytest.mark.parametrize("suite, test_case", case_params(SUITE, CASES))
def test_catalog_inspector_conformance(suite: str, test_case: dict[str, Any]) -> None:
    """Runs `conformance/agent/experimental/catalog_inspector.yaml`."""
    del suite
    assert test_case.get("action") == "catalog_inspector"
    assert_known_keys(test_case, _CASE_KEYS, "catalog_inspector case")

    op = test_case["operation"]
    expect_err = test_case.get("expect_error") or test_case.get("expectError")

    if op == "inspect":
        catalog = setup_catalog_from_document(test_case["catalog"])
        if expect_err is not None:
            with assert_raises(expect_err):
                CatalogSchemaInspector(catalog)
            return
        inspector = CatalogSchemaInspector(catalog)
        expected = test_case["expect"]
        assert_known_keys(expected, _EXPECT_KEYS, "catalog_inspector expect")
        if "catalog_id" in expected:
            assert inspector.catalog_id == expected["catalog_id"]
        if "protocol_version" in expected:
            assert inspector.protocol_version == expected["protocol_version"]
        if "component_names" in expected:
            assert list(inspector.component_names()) == expected["component_names"]
        for comp_name, comp_expect in expected.get("components", {}).items():
            _assert_component_expectations(inspector, comp_name, comp_expect)
        return

    if op == "for_catalogs":
        catalogs = [setup_catalog_from_document(c) for c in test_case["catalogs"]]
        if expect_err is not None:
            with assert_raises(expect_err):
                CatalogSchemaInspector.for_catalogs(catalogs)
            return
        inspectors = CatalogSchemaInspector.for_catalogs(catalogs)
        expected = test_case["expect"]
        assert_known_keys(expected, _EXPECT_KEYS, "catalog_inspector expect")
        assert list(inspectors.keys()) == expected["catalog_ids"]
        return

    if op == "resolve_default_catalog_id":
        catalogs = [setup_catalog_from_document(c) for c in test_case["catalogs"]]
        if expect_err is not None:
            with assert_raises(expect_err):
                resolve_default_catalog_id(catalogs)
            return
        expected = test_case["expect"]
        assert_known_keys(expected, _EXPECT_KEYS, "catalog_inspector expect")
        assert resolve_default_catalog_id(catalogs) == expected["default_catalog_id"]
        return

    if op == "lookup_component":
        catalog = setup_catalog_from_document(test_case["catalog"])
        inspector = CatalogSchemaInspector(catalog)
        method_fn = _resolve_lookup_component_method(inspector, test_case["method"])
        component = test_case["component"]
        if expect_err is not None:
            with assert_raises(expect_err):
                method_fn(component)
            return
        pytest.fail("lookup_component expects expect_error")

    if op == "lookup_property":
        catalog = setup_catalog_from_document(test_case["catalog"])
        inspector = CatalogSchemaInspector(catalog)
        component = test_case["component"]
        prop = test_case["property"]
        if expect_err is not None:
            with assert_raises(expect_err):
                inspector.property_info(component, prop)
            return
        pytest.fail("lookup_property expects expect_error")

    pytest.fail(f"Unknown catalog_inspector operation: {op!r}")
