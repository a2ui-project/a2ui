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

"""Tests for the catalog schema crawler shared by the compact inference formats."""

import pytest

from a2ui.core import Catalog
from a2ui.inference_formats._shared import CatalogSchemaHelper


@pytest.fixture
def helper() -> CatalogSchemaHelper:
    catalog = Catalog.from_json(
        {
            "catalogId": "test",
            "components": {
                "CustomButton": {
                    "type": "object",
                    "description": "A test button component.",
                    "properties": {
                        "label": {"type": "string"},
                        "action": {"$ref": "common_types.json#/$defs/Action"},
                        "children": {"$ref": "common_types.json#/$defs/ChildList"},
                        "child": {"$ref": "common_types.json#/$defs/Child"},
                    },
                }
            },
            "functions": {
                "testFunc": {
                    "type": "object",
                    "description": "A test function.",
                    "properties": {
                        "args": {
                            "type": "object",
                            "properties": {
                                "param1": {
                                    "type": "string",
                                    "description": "Param 1",
                                }
                            },
                        }
                    },
                }
            },
        },
        protocol_version="v0.9",
    )
    return CatalogSchemaHelper(catalog)


def test_descriptions(helper):
    assert helper.get_component_description("CustomButton") == (
        "A test button component."
    )
    assert helper.get_function_description("testFunc") == "A test function."


@pytest.mark.parametrize(
    "prop, expected",
    [("action", "Action"), ("children", "ChildList"), ("child", "Child")],
)
def test_property_type_comes_from_the_schema_ref(helper, prop, expected):
    assert helper.get_property_type("CustomButton", prop) == expected


def test_function_property_schema(helper):
    assert helper.get_function_property_schema("testFunc", "param1") == {
        "type": "string",
        "description": "Param 1",
    }


def test_property_in_a_combinator_wins_over_additional_properties(helper):
    action = {"$ref": "common_types.json#/$defs/Action"}
    item = {
        "type": "object",
        "allOf": [{"properties": {"action": action}}],
        "additionalProperties": {"type": "string"},
    }

    assert helper.resolve_property_schema(item, "action") == action
    assert helper.resolve_property_schema(item, "other") == {"type": "string"}


def test_unsupported_catalog_type_raises():
    with pytest.raises(TypeError):
        CatalogSchemaHelper("invalid_catalog_type")  # type: ignore[arg-type]


@pytest.fixture
def inheriting_helper() -> CatalogSchemaHelper:
    catalog = Catalog.from_json({
        "catalogId": "inheriting",
        "protocolVersion": "1.0",
        "components": {
            "Base": {
                "type": "object",
                "properties": {
                    "component": {"const": "Base"},
                    "mode": {"type": "string", "enum": ["a", "b"]},
                    "size": {"type": "string", "enum": ["s", "m"]},
                    "label": {"type": "string"},
                },
                "required": ["component"],
            },
            "Derived": {
                "type": "object",
                "allOf": [
                    {"$ref": "#/components/Base"},
                    {"$ref": "common_types.json#/$defs/Checkable"},
                ],
                "properties": {
                    "component": {"const": "Derived"},
                    "mode": {"type": "string"},
                    "size": {"type": "string", "enum": ["l"]},
                    "label": {"$ref": "common_types.json#/$defs/ComponentId"},
                    "checks": {
                        "type": "array",
                        "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                    },
                    "extra": {"type": "string"},
                },
                "required": ["component"],
            },
        },
    })
    return CatalogSchemaHelper(catalog)


def test_own_property_definition_wins_over_inherited_one(inheriting_helper):
    assert inheriting_helper.get_property_enum("Derived", "mode") is None
    assert inheriting_helper.get_property_enum("Derived", "size") == ["l"]
    assert inheriting_helper.get_property_type("Derived", "label") == "Child"
    assert inheriting_helper.get_property_enum("Base", "mode") == ["a", "b"]


def test_inherited_property_order_lists_checks_once_and_last(inheriting_helper):
    assert inheriting_helper.get_component_properties("Derived") == [
        "mode",
        "size",
        "label",
        "extra",
        "checks",
    ]
    assert inheriting_helper.is_checkable("Derived")


_V0_9_COMMON_TYPES = "https://a2ui.org/specification/v0_9/common_types.json"


@pytest.fixture
def nested_mixin_helper() -> CatalogSchemaHelper:
    catalog = Catalog.from_json({
        "catalogId": "nested_mixin",
        "protocolVersion": "v0.9",
        "$defs": {
            "MaterialComponentCommon": {
                "allOf": [
                    {"$ref": f"{_V0_9_COMMON_TYPES}#/$defs/ComponentCommon"},
                    {
                        "type": "object",
                        "properties": {
                            "weight": {"type": "number"},
                            "style": {
                                "type": "string",
                                "enum": ["flat", "raised"],
                            },
                        },
                    },
                ]
            }
        },
        "components": {
            "MaterialText": {
                "type": "object",
                "allOf": [
                    {"$ref": "#/$defs/MaterialComponentCommon"},
                    {
                        "type": "object",
                        "properties": {
                            "component": {"const": "MaterialText"},
                            "text": {"type": "string"},
                            "usageHint": {
                                "type": "string",
                                "enum": ["h1", "body"],
                            },
                        },
                        "required": ["component", "text"],
                    },
                ],
            },
            "MaterialHeading": {
                "type": "object",
                "allOf": [
                    {"$ref": "#/$defs/MaterialComponentCommon"},
                    {
                        "type": "object",
                        "properties": {
                            "component": {"const": "MaterialHeading"},
                            "text": {"type": "string"},
                            "style": {"type": "string", "enum": ["display"]},
                        },
                        "required": ["component", "text"],
                    },
                ],
                "properties": {
                    "weight": {"$ref": f"{_V0_9_COMMON_TYPES}#/$defs/ComponentId"},
                },
            },
        },
    })
    return CatalogSchemaHelper(catalog)


def test_nested_local_mixin_properties_follow_component_properties(
    nested_mixin_helper,
):
    assert nested_mixin_helper.get_component_properties("MaterialText") == [
        "text",
        "usageHint",
        "weight",
        "style",
    ]
    assert nested_mixin_helper.get_component_required("MaterialText") == [
        "component",
        "text",
    ]
    assert nested_mixin_helper.get_property_schema("MaterialText", "weight") == {
        "type": "number"
    }
    assert nested_mixin_helper.get_property_enum("MaterialText", "style") == [
        "flat",
        "raised",
    ]
    assert nested_mixin_helper.accepts_number(
        nested_mixin_helper.get_property_schema("MaterialText", "weight")
    )


def test_own_definition_wins_over_nested_local_mixin(nested_mixin_helper):
    assert nested_mixin_helper.get_component_properties("MaterialHeading") == [
        "text",
        "style",
        "weight",
    ]
    assert nested_mixin_helper.get_property_enum("MaterialHeading", "style") == [
        "display"
    ]
    assert nested_mixin_helper.get_property_type("MaterialHeading", "weight") == "Child"


@pytest.fixture
def envelope_helper() -> CatalogSchemaHelper:
    catalog = Catalog.from_json({
        "catalogId": "envelope",
        "protocolVersion": "1.0",
        "components": {
            # Inlines the v1.0 `@`-prefixed envelope mixin properties.
            "AtInline": {
                "type": "object",
                "properties": {
                    "component": {"const": "AtInline"},
                    "label": {"type": "string"},
                    "@catalogId": {"type": "string"},
                    "@accessibility": {
                        "$ref": "common_types.json#/$defs/AccessibilityAttributes"
                    },
                    "@metadata": {"type": "object"},
                    "@checks": {
                        "type": "array",
                        "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                    },
                },
                "required": ["component"],
            },
            # Declares the checks mixin inline as a bare array of check rules.
            "BareChecks": {
                "type": "object",
                "properties": {
                    "component": {"const": "BareChecks"},
                    "checks": {
                        "type": "array",
                        "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                    },
                    "label": {"type": "string"},
                },
                "required": ["component"],
            },
            # Declares custom properties named after the envelope mixins.
            "Custom": {
                "type": "object",
                "properties": {
                    "component": {"const": "Custom"},
                    "metadata": {"type": "string"},
                    "accessibility": {"type": "boolean"},
                    "checks": {"type": "integer"},
                    "catalogId": {"type": "string"},
                },
                "required": ["component"],
            },
        },
    })
    return CatalogSchemaHelper(catalog)


def test_at_prefixed_envelope_properties_are_not_dsl_parameters(envelope_helper):
    assert envelope_helper.get_component_properties("AtInline") == ["label", "checks"]
    assert envelope_helper.is_checkable("AtInline")
    assert envelope_helper.get_custom_envelope_properties("AtInline") == frozenset()


def test_bare_standard_checks_property_makes_the_component_checkable(
    envelope_helper,
):
    assert envelope_helper.get_component_properties("BareChecks") == [
        "label",
        "checks",
    ]
    assert envelope_helper.is_checkable("BareChecks")
    assert envelope_helper.get_custom_envelope_properties("BareChecks") == frozenset()


def test_custom_properties_named_after_envelope_mixins_are_ordinary(
    envelope_helper,
):
    assert envelope_helper.get_component_properties("Custom") == [
        "metadata",
        "accessibility",
        "checks",
        "catalogId",
    ]
    assert not envelope_helper.is_checkable("Custom")
    assert envelope_helper.get_custom_envelope_properties("Custom") == frozenset(
        {"metadata", "accessibility", "checks", "catalogId"}
    )


def test_inline_id_and_required_checks_parity_with_core():
    """Verifies CatalogSchemaHelper matches a2ui_core mixin vs custom envelope classification."""
    catalog = Catalog.from_json({
        "catalogId": "parity",
        "protocolVersion": "1.0",
        "components": {
            # Non-string catalogId alongside inline id must stay custom.
            "NonStringCatalogIdWithId": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "NonStringCatalogIdWithId"},
                    "catalogId": {"type": "integer"},
                    "accessibility": {
                        "$ref": "common_types.json#/$defs/AccessibilityAttributes"
                    },
                },
                "required": ["id", "component"],
            },
            # Bare catalogId with spec description but no inline id must stay custom.
            "SpecDescCatalogIdNoId": {
                "type": "object",
                "properties": {
                    "component": {"const": "SpecDescCatalogIdNoId"},
                    "catalogId": {
                        "type": "string",
                        "description": (
                            "The catalog ID for this component, overriding any"
                            " surface-level default catalogId."
                        ),
                    },
                    "accessibility": {
                        "$ref": "common_types.json#/$defs/AccessibilityAttributes"
                    },
                },
                "required": ["component"],
            },
            # Required bare checks (including via enclosing allOf required) is custom, not Checkable.
            "RequiredChecks": {
                "type": "object",
                "allOf": [{
                    "properties": {
                        "component": {"const": "RequiredChecks"},
                        "label": {"type": "string"},
                        "checks": {
                            "type": "array",
                            "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                        },
                    }
                }],
                "required": ["component", "label", "checks"],
            },
        },
    })
    helper = CatalogSchemaHelper(catalog)

    assert helper.get_custom_envelope_properties(
        "NonStringCatalogIdWithId"
    ) == frozenset({"catalogId"})
    assert helper.get_component_properties("NonStringCatalogIdWithId") == ["catalogId"]

    assert helper.get_custom_envelope_properties("SpecDescCatalogIdNoId") == frozenset(
        {"catalogId", "accessibility"}
    )
    assert helper.get_component_properties("SpecDescCatalogIdNoId") == [
        "catalogId",
        "accessibility",
    ]

    assert not helper.is_checkable("RequiredChecks")
    assert helper.get_custom_envelope_properties("RequiredChecks") == frozenset(
        {"checks"}
    )
    assert helper.has_custom_check_rules("RequiredChecks")
    assert helper.get_component_properties("RequiredChecks") == ["label", "checks"]
