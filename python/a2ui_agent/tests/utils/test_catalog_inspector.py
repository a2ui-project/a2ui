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
from a2ui.utils import (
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
    assert inspector.protocol_version == "1.0"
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


def test_unknown_component_error_and_empty_defaults() -> None:
    inspector = CatalogSchemaInspector(_sample_v1_catalog())
    assert inspector.component_description("Missing") is None
    assert inspector.component_properties("Missing") == ()
    assert inspector.component_required("Missing") == frozenset()
    assert inspector.is_checkable("Missing") is False
    assert inspector.custom_envelope_properties("Missing") == frozenset()
    assert inspector.allowed_parents("Missing") == ()
    assert inspector.allowed_children("Missing") == ()

    with pytest.raises(KeyError):
        inspector.component_property_infos("Missing")
    with pytest.raises(KeyError):
        inspector.property_info("Card", "does_not_exist")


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
