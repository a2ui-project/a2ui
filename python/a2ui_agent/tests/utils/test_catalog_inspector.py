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

"""Unit tests for `CatalogSchemaInspector`, `PropertyInfo`, and `resolve_default_catalog_id`."""

from __future__ import annotations

import subprocess
import sys

import pytest

from a2ui.core import A2uiCatalogError, Catalog
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
import a2ui.utils as a2ui_utils
from a2ui.utils.experimental import (
    CatalogSchemaInspector,
    PropertyInfo,
    resolve_default_catalog_id,
)


def _sample_v1_catalog(catalog_id: str = "https://example.com/cat/v1") -> Catalog:
    return Catalog.from_json({
        "catalogId": catalog_id,
        "protocolVersion": "1.0",
        "components": {
            "Card": {
                "type": "object",
                "description": "A container card.",
                "allowedParents": ["Column"],
                "allowedChildren": ["Text", "Button"],
                "properties": {
                    "child": {"$ref": "common_types.json#/$defs/ComponentId"},
                    "children": {"$ref": "common_types.json#/$defs/ChildList"},
                    "tabs": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string"},
                                "child": {
                                    "$ref": "common_types.json#/$defs/ComponentId"
                                },
                            },
                            "required": ["title", "child"],
                        },
                    },
                    "action": {"$ref": "common_types.json#/$defs/Action"},
                    "variant": {"type": "string", "enum": ["elevated", "outlined"]},
                    "label": {"$ref": "common_types.json#/$defs/DynamicString"},
                    "count": {"type": "integer"},
                    "extra": {"type": "object"},
                },
                "required": ["child"],
            }
        },
    })


def test_property_info_classifies_all_kinds() -> None:
    cat = _sample_v1_catalog()
    inspector = CatalogSchemaInspector(cat)

    assert inspector.catalog_id == "https://example.com/cat/v1"
    assert inspector.protocol_version is ProtocolVersion.V1_0
    assert inspector.component_names() == ("Card",)
    assert inspector.component_description("Card") == "A container card."
    assert inspector.allowed_parents("Card") == ("Column",)
    assert inspector.allowed_children("Card") == ("Text", "Button")

    by_name: dict[str, PropertyInfo] = {
        info.name: info for info in inspector.component_property_infos("Card")
    }
    assert by_name["child"].kind == "child"
    assert by_name["child"].required is True
    assert by_name["children"].kind == "child_list"
    assert by_name["tabs"].kind == "named_child_array"
    assert by_name["tabs"].child_id_key == "child"
    assert by_name["tabs"].label_key == "title"
    assert by_name["action"].kind == "action"
    assert by_name["variant"].kind == "enum"
    assert by_name["variant"].enum_values == ("elevated", "outlined")
    assert by_name["label"].kind == "data_value"
    assert by_name["label"].value_type == "string"
    assert by_name["count"].kind == "literal"
    assert by_name["count"].value_type == "number"
    assert by_name["count"].is_integer is True
    assert by_name["extra"].kind == "structured"
    assert inspector.property_info("Card", "variant") == by_name["variant"]


def test_for_catalogs_rejects_empty_and_mixed_versions() -> None:
    with pytest.raises(A2uiCatalogError):
        CatalogSchemaInspector.for_catalogs([])

    c1 = _sample_v1_catalog("https://example.com/cat/a")
    c2 = _sample_v1_catalog("https://example.com/cat/b")
    inspectors = CatalogSchemaInspector.for_catalogs([c1, c2])
    assert list(inspectors.keys()) == [
        "https://example.com/cat/a",
        "https://example.com/cat/b",
    ]
    assert resolve_default_catalog_id([c1]) == "https://example.com/cat/a"
    assert resolve_default_catalog_id([c1, c2]) is None

    v09 = Catalog.from_json({
        "catalogId": "https://example.com/cat/v09",
        "protocolVersion": "0.9",
        "components": {"Box": {"type": "object", "properties": {}}},
    })
    with pytest.raises(A2uiCatalogError):
        CatalogSchemaInspector.for_catalogs([c1, v09])


def test_unknown_component_raises_key_error_and_undocumented_returns_none() -> None:
    cat = Catalog.from_json({
        "catalogId": "https://example.com/cat/v1",
        "protocolVersion": "1.0",
        "components": {
            "Bare": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "Bare"},
                    "title": {"type": "string"},
                },
                "required": ["id", "component", "title"],
            }
        },
    })
    inspector = CatalogSchemaInspector(cat)
    assert inspector.component_description("Bare") is None
    assert inspector.component_properties("Bare") == ("title",)
    assert inspector.allowed_parents("Bare") == ()
    assert inspector.allowed_children("Bare") == ()
    assert inspector.is_checkable("Bare") is False
    assert inspector.custom_envelope_properties("Bare") == frozenset()

    for call in (
        lambda: inspector.component_description("Missing"),
        lambda: inspector.component_properties("Missing"),
        lambda: inspector.component_required("Missing"),
        lambda: inspector.component_property_infos("Missing"),
        lambda: inspector.is_checkable("Missing"),
        lambda: inspector.custom_envelope_properties("Missing"),
        lambda: inspector.allowed_parents("Missing"),
        lambda: inspector.allowed_children("Missing"),
    ):
        with pytest.raises(KeyError):
            call()
    with pytest.raises(KeyError):
        inspector.property_info("Bare", "does_not_exist")


def test_property_classification_edge_cases() -> None:
    cat = Catalog.from_json({
        "catalogId": "https://example.com/cat/edge/v1",
        "protocolVersion": "1.0",
        "components": {
            "Widget": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "Widget"},
                    "@checks": {
                        "type": "array",
                        "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                    },
                    "metadata": {"type": "string"},
                    "multiDynamic": {
                        "oneOf": [
                            {"$ref": "common_types.json#/$defs/DynamicString"},
                            {"$ref": "common_types.json#/$defs/DynamicNumber"},
                        ]
                    },
                    "nullableInt": {"type": ["integer", "null"]},
                    "allOfInt": {"allOf": [{"type": "integer"}, {"minimum": 0}]},
                    "boundAllOfInt": {
                        "oneOf": [
                            {"allOf": [{"type": ["integer", "null"]}]},
                            {"$ref": "common_types.json#/$defs/DataBinding"},
                        ]
                    },
                    "flattenedAction": {
                        "oneOf": [
                            {
                                "type": "object",
                                "properties": {"event": {"type": "object"}},
                                "required": ["event"],
                            },
                            {
                                "type": "object",
                                "properties": {"functionCall": {"type": "object"}},
                                "required": ["functionCall"],
                            },
                        ]
                    },
                    "notAnAction": {
                        "oneOf": [{
                            "type": "object",
                            "properties": {
                                "event": {"type": "string"},
                                "other": {"type": "string"},
                            },
                        }]
                    },
                },
            }
        },
    })
    inspector = CatalogSchemaInspector(cat)

    # Structural and standard envelope keys are excluded, while custom
    # envelope-named properties (here `metadata: string`) are retained.
    props = inspector.component_properties("Widget")
    assert "id" not in props
    assert "component" not in props
    assert "@checks" not in props
    assert "checks" not in props
    assert "metadata" in props
    assert inspector.custom_envelope_properties("Widget") == frozenset({"metadata"})
    assert inspector.is_checkable("Widget") is True

    by_name = {info.name: info for info in inspector.component_property_infos("Widget")}
    assert by_name["multiDynamic"].kind == "data_value"
    assert by_name["multiDynamic"].value_type == "any"
    assert by_name["nullableInt"].kind == "literal"
    assert by_name["nullableInt"].value_type == "number"
    assert by_name["nullableInt"].is_integer is True
    assert by_name["allOfInt"].kind == "literal"
    assert by_name["allOfInt"].value_type == "number"
    assert by_name["allOfInt"].is_integer is True
    assert by_name["boundAllOfInt"].kind == "data_value"
    assert by_name["boundAllOfInt"].value_type == "number"
    assert by_name["boundAllOfInt"].is_integer is True
    assert by_name["flattenedAction"].kind == "action"
    assert by_name["notAnAction"].kind == "structured"


def test_real_v1_basic_catalog_inspection() -> None:
    basic = BasicCatalog("1.0")
    inspector = CatalogSchemaInspector(basic)

    assert inspector.protocol_version is ProtocolVersion.V1_0
    assert inspector.catalog_id == basic.catalog_id

    structural_keys = {
        "component",
        "id",
        "catalogId",
        "checks",
        "accessibility",
        "metadata",
        "@catalogId",
        "@checks",
        "@accessibility",
        "@metadata",
    }
    names = inspector.component_names()
    assert {"Text", "Button", "Column", "Tabs", "TextField", "Slider"} <= set(names)
    for comp_name in names:
        props = set(inspector.component_properties(comp_name))
        custom = inspector.custom_envelope_properties(comp_name)
        assert not (props & (structural_keys - custom)), (
            f"Unexpected structural keys on {comp_name}:"
            f" {props & (structural_keys - custom)}"
        )

    assert inspector.property_info("Text", "text").kind == "data_value"
    assert inspector.property_info("Text", "text").value_type == "string"
    assert inspector.property_info("Button", "child").kind == "child"
    assert inspector.property_info("Button", "action").kind == "action"
    assert inspector.property_info("Column", "children").kind == "child_list"
    tabs_info = inspector.property_info("Tabs", "tabs")
    assert tabs_info.kind == "named_child_array"
    assert tabs_info.child_id_key == "child"
    assert tabs_info.label_key == "title"
    assert inspector.is_checkable("TextField") is True
    assert inspector.property_info("TextField", "value").kind == "data_value"
    assert inspector.property_info("TextField", "value").value_type == "string"
    assert inspector.property_info("Slider", "value").kind == "data_value"
    assert inspector.property_info("Slider", "value").value_type == "number"


@pytest.mark.parametrize(
    "snippet",
    [
        "import a2ui.transformers.macros; import a2ui.utils",
        "import a2ui.utils; import a2ui.transformers.macros",
        "import a2ui.inference_formats._shared.schema_helper; import a2ui.utils",
    ],
)
def test_cold_import_order_has_no_cycle(snippet: str) -> None:
    proc = subprocess.run(
        [sys.executable, "-c", snippet],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"Cold import failed: {proc.stderr}"


@pytest.mark.parametrize("version", ["0.9", "1.0"])
def test_icon_name_classifies_as_bindable_data_value_with_enum_values(
    version: str,
) -> None:
    inspector = CatalogSchemaInspector(BasicCatalog(version))
    icon_name = inspector.property_info("Icon", "name")
    assert icon_name.kind == "data_value"
    assert icon_name.enum_values is not None
    assert "accountCircle" in icon_name.enum_values


def test_v0_8_catalog_rejected_by_catalog_schema_inspector() -> None:
    with pytest.raises(A2uiCatalogError, match="v0.8"):
        CatalogSchemaInspector(BasicCatalog("0.8"))


def test_resolve_default_catalog_id_emits_experimental_warning() -> None:
    cat = BasicCatalog("1.0")
    with pytest.warns(UserWarning, match="EXPERIMENTAL"):
        assert resolve_default_catalog_id([cat]) == cat.catalog_id


def test_experimental_symbols_not_reexported_on_stable_utils() -> None:
    for name in (
        "CatalogSchemaInspector",
        "PropertyInfo",
        "PropertyKind",
        "PropertyValueType",
        "resolve_default_catalog_id",
    ):
        assert name not in a2ui_utils.__all__
        assert not hasattr(a2ui_utils, name)


def test_for_catalogs_emits_single_experimental_warning() -> None:
    c1 = _sample_v1_catalog("https://example.com/cat/1")
    c2 = _sample_v1_catalog("https://example.com/cat/2")
    with pytest.warns(UserWarning, match="EXPERIMENTAL") as record:
        inspectors = CatalogSchemaInspector.for_catalogs([c1, c2])
    assert len(inspectors) == 2
    assert len(record) == 1


def test_component_required_excludes_structural_envelope_properties() -> None:
    cat = Catalog.from_json({
        "catalogId": "https://example.com/cat/req",
        "protocolVersion": "1.0",
        "components": {
            "Badge": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "Badge"},
                    "label": {"type": "string"},
                },
                "required": ["id", "component", "label"],
            }
        },
    })
    inspector = CatalogSchemaInspector(cat)
    assert inspector.component_required("Badge") == frozenset({"label"})


def test_integer_and_open_enum_union_classification() -> None:
    cat = Catalog.from_json({
        "catalogId": "https://example.com/cat/unions",
        "protocolVersion": "1.0",
        "$defs": {
            "CustomToken": {"type": "object", "properties": {"key": {"type": "string"}}}
        },
        "components": {
            "Widget": {
                "type": "object",
                "properties": {
                    "nullable_int": {"oneOf": [{"type": "integer"}, {"type": "null"}]},
                    "mixed_int_str": {
                        "oneOf": [{"type": "integer"}, {"type": "string"}]
                    },
                    "mixed_int_num": {
                        "anyOf": [{"type": "integer"}, {"type": "number"}]
                    },
                    "nullable_enum": {
                        "oneOf": [{"enum": ["a", "b"]}, {"type": "null"}]
                    },
                    "open_enum_str": {
                        "oneOf": [{"enum": ["a", "b"]}, {"type": "string"}]
                    },
                    "open_enum_ref": {
                        "anyOf": [
                            {"enum": ["a", "b"]},
                            {"$ref": "#/$defs/CustomToken"},
                        ]
                    },
                },
            }
        },
    })
    inspector = CatalogSchemaInspector(cat)
    assert inspector.property_info("Widget", "nullable_int").is_integer is True
    assert inspector.property_info("Widget", "mixed_int_str").is_integer is False
    assert inspector.property_info("Widget", "mixed_int_num").is_integer is False
    assert inspector.property_info("Widget", "nullable_enum").kind == "enum"
    assert inspector.property_info("Widget", "open_enum_str").kind != "enum"
    assert inspector.property_info("Widget", "open_enum_ref").kind != "enum"
