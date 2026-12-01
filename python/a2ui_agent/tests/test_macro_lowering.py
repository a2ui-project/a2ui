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

"""Unit tests for `@macro` hierarchy hints, `MacroExpander(on_collision=)`, and `a2ui.utils` commit helpers."""

from __future__ import annotations

import pytest

from a2ui.builder.v1_0.catalogs.basic import Card, Column, Text
from a2ui.core import A2uiCatalogError, A2uiError, Catalog
from a2ui.core.schema.v1_0 import DynamicString
from a2ui.inference_formats import to_message_models
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import (
    CatalogSchemaInspector,
    RendererState,
    commit_or_validate_messages,
    seed_surface_catalogs,
)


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


def test_macro_hierarchy_hints_emitted_in_to_catalog() -> None:
    cat = MacroExpander([AlertCard]).to_catalog()
    inspector = CatalogSchemaInspector(cat)
    assert inspector.allowed_parents("AlertCard") == ("Column",)
    assert inspector.allowed_children("AlertCard") == ("Text",)
    infos = {
        info.name: info for info in inspector.component_property_infos("AlertCard")
    }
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


def test_macro_expander_on_collision_shadow_and_raise() -> None:
    cat = _basic_v1_catalog()

    @macro("Card")
    def ShadowedCard(title: DynamicString) -> Text:
        return Text(text=title)

    # Default on_collision="raise" rejects same-catalog augmentation collisions.
    with pytest.raises(A2uiCatalogError, match="collides"):
        MacroExpander(
            [ShadowedCard],
            catalog_id=cat.catalog_id,
            base_catalogs=[cat],
        ).transform_catalogs([cat])

    # on_collision="shadow" with catalog_id=None shadows across all base catalogs.
    global_expander = MacroExpander(
        [ShadowedCard, AlertCard],
        base_catalogs=[cat],
        on_collision="shadow",
    )
    global_cats = global_expander.transform_catalogs([cat])
    assert len(global_cats) == 2
    sidecar = global_cats[1]
    assert "AlertCard" in sidecar.components
    assert "Card" not in sidecar.components

    # Scoped to a different catalog_id does NOT shadow `Card` in basic catalog.
    scoped_expander = MacroExpander(
        [ShadowedCard],
        catalog_id="https://example.com/custom-macros",
        base_catalogs=[cat],
        on_collision="shadow",
    )
    scoped_cats = scoped_expander.transform_catalogs([cat])
    assert any(
        c.catalog_id == "https://example.com/custom-macros" and "Card" in c.components
        for c in scoped_cats
    )

    # Scoped to the same catalog_id shadows `Card` without raising.
    same_cat_expander = MacroExpander(
        [ShadowedCard, AlertCard],
        catalog_id=cat.catalog_id,
        base_catalogs=[cat],
        on_collision="shadow",
    )
    same_cats = same_cat_expander.transform_catalogs([cat])
    assert len(same_cats) == 1
    assert "AlertCard" in same_cats[0].components

    with pytest.raises(ValueError, match="on_collision"):
        MacroExpander([AlertCard], on_collision="ignore")  # type: ignore[arg-type]


def test_macro_transform_and_commit_or_validate_atomic_and_stateless() -> None:
    cat = _basic_v1_catalog()
    macro_cid = "https://example.com/macros"
    msgs = to_message_models([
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
                    "@catalogId": macro_cid,
                    "title": "Heads up",
                }],
            },
        },
    ])

    expander = MacroExpander(
        [AlertCard],
        catalog_id=macro_cid,
        base_catalogs=[cat],
        on_error="raise",
        on_collision="shadow",
    )

    # Stateless transform + validate
    seeded = seed_surface_catalogs(msgs, catalogs=[cat])
    transformed = expander.transform_to_transport(msgs, surface_catalogs=seeded)
    stateless = commit_or_validate_messages(
        transformed, catalogs=[cat], surface_catalog_ids=seeded
    )
    assert len(stateless) == 2

    # Stateful atomic commit
    state = RendererState([cat])
    seeded_stateful = seed_surface_catalogs(msgs, catalogs=[cat], renderer_state=state)
    transformed_stateful = expander.transform_to_transport(
        msgs, surface_catalogs=seeded_stateful
    )
    commit_or_validate_messages(
        transformed_stateful, catalogs=[cat], renderer_state=state
    )
    assert state.get_surface("s1") is not None

    # Invalid update rolls back RendererState cleanly.
    bad_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s_bad", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s_bad",
                "components": [
                    {"id": "root", "component": "Card", "child": "missing_child"}
                ],
            },
        },
    ])
    with pytest.raises(A2uiError):
        commit_or_validate_messages(bad_msgs, catalogs=[cat], renderer_state=state)
    assert state.get_surface("s_bad") is None


def test_seed_surface_catalogs_respects_create_and_delete_lifecycle() -> None:
    cat = _basic_v1_catalog()
    # A surface created or deleted within the batch should not get a synthetic
    # pre-batch catalog entry, nor should deleteSurface erase a pre-existing
    # surface from surface_catalogs before validate_payload replays the batch.
    msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s_new", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s_new",
                "components": [{"id": "root", "component": "Text", "text": "Hi"}],
            },
        },
        {"version": "1.0", "deleteSurface": {"surfaceId": "s_existing"}},
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s_existing",
                "components": [{"id": "root", "component": "Text", "text": "Gone"}],
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s_bare",
                "components": [{"id": "root", "component": "Text", "text": "Bare"}],
            },
        },
    ])
    seeded = seed_surface_catalogs(
        msgs, catalogs=[cat], surface_catalogs={"s_existing": cat.catalog_id}
    )
    assert "s_new" not in seeded
    assert seeded["s_existing"] == cat.catalog_id
    assert seeded["s_bare"] == cat.catalog_id
