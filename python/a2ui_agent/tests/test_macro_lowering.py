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

"""Unit tests for `MacroSpec`, `get_macro_spec`, `build_inference_catalogs`, and `lower_messages`."""

from __future__ import annotations

import pytest

from a2ui.builder.v1_0.catalogs.basic import Card, Column, Text
from a2ui.core import A2uiError, Catalog
from a2ui.core.schema.v1_0 import DynamicString
from a2ui.inference_formats import to_message_models
from a2ui.transformers.macros import (
    build_inference_catalogs,
    get_macro_spec,
    lower_messages,
    macro,
)
from a2ui.utils import RendererState


def _basic_v1_catalog() -> Catalog:
    return Catalog.from_json({
        "catalogId": "https://a2ui.org/catalogs/basic/v1",
        "protocolVersion": "1.0",
        "components": {
            "Card": {
                "type": "object",
                "properties": {
                    "child": {"$ref": "common_types.json#/$defs/ComponentId"},
                },
                "required": ["child"],
            },
            "Column": {
                "type": "object",
                "properties": {
                    "children": {"$ref": "common_types.json#/$defs/ChildList"},
                },
                "required": ["children"],
            },
            "Text": {
                "type": "object",
                "properties": {
                    "text": {"$ref": "common_types.json#/$defs/DynamicString"},
                },
                "required": ["text"],
            },
        },
    })


@macro(allowed_parents=("Column",), allowed_children=("Text",))
def AlertCard(title: DynamicString, count: int = 1) -> Card:
    """Displays an alert summary."""
    return Card(child=Column(children=[Text(text=title)]))


def test_get_macro_spec_and_property_infos() -> None:
    assert get_macro_spec(lambda x: x) is None
    spec = get_macro_spec(AlertCard)
    assert spec is not None
    assert spec.name == "AlertCard"
    assert spec.description == "Displays an alert summary."
    assert spec.allowed_parents == ("Column",)
    assert spec.allowed_children == ("Text",)
    assert spec.parameters["title"].required is True
    assert spec.parameters["count"].required is False

    infos = {info.name: info for info in spec.property_infos(use_v1_0=True)}
    assert infos["title"].kind == "data_value"
    assert infos["title"].value_type == "string"
    assert infos["count"].kind == "literal"
    assert infos["count"].is_integer is True


def test_macro_hierarchy_validation() -> None:
    with pytest.raises(TypeError):

        @macro(allowed_parents="Column")  # type: ignore[arg-type]
        def _BadParent(title: DynamicString) -> Text:
            return Text(text=title)

    with pytest.raises(ValueError):

        @macro(allowed_children=("",))
        def _BadChild(title: DynamicString) -> Text:
            return Text(text=title)


def test_build_inference_catalogs_shadowing_scoped_and_global() -> None:
    cat = _basic_v1_catalog()

    @macro("Card")
    def ShadowedCard(title: DynamicString) -> Text:
        return Text(text=title)

    global_cats = build_inference_catalogs([cat], macros=[ShadowedCard, AlertCard])
    all_names = {name for c in global_cats for name in c.components}
    assert "AlertCard" in all_names
    assert len(global_cats) == 2

    # Scoped to a different catalog_id does NOT shadow `Card` in basic catalog.
    scoped_cats = build_inference_catalogs(
        [cat],
        macros=[ShadowedCard],
        macro_catalog_id="https://example.com/custom-macros",
    )
    assert any(
        c.catalog_id == "https://example.com/custom-macros" and "Card" in c.components
        for c in scoped_cats
    )


def test_lower_messages_stateless_and_transactional_rollback() -> None:
    cat = _basic_v1_catalog()
    valid_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [{
                    "id": "root",
                    "component": "AlertCard",
                    "title": "High CPU",
                }],
            },
        },
    ])

    stateless = lower_messages(valid_msgs, transport_catalogs=[cat], macros=[AlertCard])
    assert len(stateless) == 2

    state = RendererState([cat])
    committed = lower_messages(
        valid_msgs,
        transport_catalogs=[cat],
        macros=[AlertCard],
        renderer_state=state,
    )
    assert len(committed) == 2
    assert state.get_surface("s1") is not None

    # Broken topology rolls back cleanly and leaves state intact.
    bad_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s2", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s2",
                "components": [
                    {"id": "root", "component": "Card", "child": "missing_child"}
                ],
            },
        },
    ])
    with pytest.raises(A2uiError):
        lower_messages(bad_msgs, transport_catalogs=[cat], renderer_state=state)
    assert state.get_surface("s2") is None
    assert state.get_surface("s1") is not None
