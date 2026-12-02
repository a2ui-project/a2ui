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
from a2ui.core import A2uiCatalogError, A2uiError, A2uiValidationError, Catalog
from a2ui.core.schema.v1_0 import DynamicString
from a2ui.inference_formats import to_message_models
from a2ui.parser import to_message_dicts
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import (
    CatalogSchemaInspector,
    RendererState,
    commit_or_validate_messages,
    seed_surface_catalogs,
    validate_payload,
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

    # on_collision="shadow_same_catalog" with catalog_id=None shadows across all base catalogs.
    global_expander = MacroExpander(
        [ShadowedCard, AlertCard],
        base_catalogs=[cat],
        on_collision="shadow_same_catalog",
    )
    global_cats = global_expander.transform_catalogs([cat])
    assert len(global_cats) == 2
    sidecar = global_cats[1]
    assert "AlertCard" in sidecar.components
    assert "Card" not in sidecar.components

    # shadow_same_catalog scoped to a different catalog_id does NOT shadow `Card` in basic catalog.
    scoped_expander = MacroExpander(
        [ShadowedCard],
        catalog_id="https://example.com/custom-macros",
        base_catalogs=[cat],
        on_collision="shadow_same_catalog",
    )
    scoped_cats = scoped_expander.transform_catalogs([cat])
    assert any(
        c.catalog_id == "https://example.com/custom-macros" and "Card" in c.components
        for c in scoped_cats
    )

    # shadow_any_base scoped to a sidecar catalog_id DOES shadow `Card` from base catalogs.
    any_base_expander = MacroExpander(
        [ShadowedCard, AlertCard],
        catalog_id="https://example.com/custom-macros",
        base_catalogs=[cat],
        on_collision="shadow_any_base",
    )
    any_base_cats = any_base_expander.transform_catalogs([cat])
    any_base_sidecar = next(
        c for c in any_base_cats if c.catalog_id == "https://example.com/custom-macros"
    )
    assert "AlertCard" in any_base_sidecar.components
    assert "Card" not in any_base_sidecar.components

    # Scoped to the same catalog_id shadows `Card` without raising.
    same_cat_expander = MacroExpander(
        [ShadowedCard, AlertCard],
        catalog_id=cat.catalog_id,
        base_catalogs=[cat],
        on_collision="shadow_same_catalog",
    )
    same_cats = same_cat_expander.transform_catalogs([cat])
    assert len(same_cats) == 1
    assert "AlertCard" in same_cats[0].components

    with pytest.raises(ValueError, match="on_collision"):
        MacroExpander([AlertCard], on_collision="ignore")  # type: ignore[arg-type]


def test_macro_expander_shadow_runtime_with_and_without_passthrough() -> None:
    cat = _basic_v1_catalog()

    @macro("Card")
    def ShadowedCard(title: DynamicString) -> Text:
        return Text(text=title)

    # Without passthrough_components: base `Card` shadows macro `Card` at both
    # schema time (including empty transform_catalogs) and runtime.
    shadowed_expander = MacroExpander(
        [ShadowedCard],
        base_catalogs=[cat],
        on_collision="shadow_any_base",
    )
    assert shadowed_expander.transform_catalogs([]) == []

    base_card_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [
                    {"id": "root", "component": "Card", "child": "t1"},
                    {"id": "t1", "component": "Text", "text": "Base"},
                ],
            },
        },
    ])
    lowered_shadowed = to_message_dicts(
        shadowed_expander.transform_to_transport(base_card_msgs)
    )
    comps = lowered_shadowed[1]["updateComponents"]["components"]
    assert comps[0]["component"] == "Card"
    assert comps[0]["child"] == "t1"

    # With passthrough_components pruning `Card`: macro `Card` is NOT shadowed,
    # appears in transform_catalogs([]) and expands at runtime.
    pruned_expander = MacroExpander(
        [ShadowedCard],
        base_catalogs=[cat],
        passthrough_components=["Text"],
        on_collision="shadow_any_base",
    )
    empty_cats = pruned_expander.transform_catalogs([])
    assert len(empty_cats) == 1
    assert "Card" in empty_cats[0].components
    pruned_cats = pruned_expander.transform_catalogs([cat])
    assert len(pruned_cats) == 2
    assert "Card" not in pruned_cats[0].components
    assert "Card" in pruned_cats[1].components

    macro_card_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s2", "catalogId": cat.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s2",
                "components": [
                    {
                        "id": "root",
                        "component": "Card",
                        "@catalogId": pruned_expander.macro_catalog_id,
                        "title": "Expanded",
                    },
                ],
            },
        },
    ])
    lowered_pruned = to_message_dicts(
        pruned_expander.transform_to_transport(macro_card_msgs)
    )
    pruned_comps = lowered_pruned[1]["updateComponents"]["components"]
    assert len(pruned_comps) == 1
    assert pruned_comps[0]["id"] == "root"
    assert pruned_comps[0]["component"] == "Text"
    assert pruned_comps[0]["text"] == "Expanded"

    # With passthrough_components retaining `Card`: base `Card` still shadows
    # macro `Card` at both schema time and runtime.
    retained_expander = MacroExpander(
        [ShadowedCard],
        base_catalogs=[cat],
        passthrough_components=["Card", "Text"],
        on_collision="shadow_any_base",
    )
    assert retained_expander.transform_catalogs([]) == []
    lowered_retained = to_message_dicts(
        retained_expander.transform_to_transport(base_card_msgs)
    )
    retained_comps = lowered_retained[1]["updateComponents"]["components"]
    assert retained_comps[0]["component"] == "Card"
    assert retained_comps[0]["child"] == "t1"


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
        on_collision="shadow_any_base",
    )

    # Stateless transform + validate
    seeded = seed_surface_catalogs(msgs, catalogs=[cat])
    transformed = expander.transform_to_transport(msgs, surface_catalogs=seeded)
    assert (
        commit_or_validate_messages(
            transformed, catalogs=[cat], surface_catalog_ids=seeded
        )
        is None
    )

    # Stateful atomic commit
    state = RendererState([cat])
    seeded_stateful = seed_surface_catalogs(msgs, catalogs=[cat], renderer_state=state)
    transformed_stateful = expander.transform_to_transport(
        msgs, surface_catalogs=seeded_stateful
    )
    assert (
        commit_or_validate_messages(
            transformed_stateful, catalogs=[cat], renderer_state=state
        )
        is None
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
    # surface from surface_catalog_ids before validate_payload replays the batch.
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
        msgs, catalogs=[cat], surface_catalog_ids={"s_existing": cat.catalog_id}
    )
    assert "s_new" not in seeded
    assert seeded["s_existing"] == cat.catalog_id
    assert seeded["s_bare"] == cat.catalog_id


def test_seed_surface_catalogs_populated_state_and_defaultless_surface() -> None:
    cat = _basic_v1_catalog()
    state = RendererState([cat])
    state.apply([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s_default",
                "catalogId": cat.catalog_id,
            },
        },
        {"version": "1.0", "createSurface": {"surfaceId": "s_defaultless"}},
    ])

    update_msgs = to_message_models([
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s_defaultless",
                "components": [{
                    "id": "root",
                    "component": "Text",
                    "@catalogId": cat.catalog_id,
                    "text": "Explicit",
                }],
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

    seeded = seed_surface_catalogs(update_msgs, catalogs=[cat], renderer_state=state)
    assert seeded["s_default"] == cat.catalog_id
    assert "s_defaultless" in seeded
    assert seeded["s_defaultless"] is None
    assert seeded["s_bare"] == cat.catalog_id


def test_stateless_commit_or_validate_preserves_defaultless_surface() -> None:
    cat = _basic_v1_catalog()
    annotated = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s_defaultless",
            "components": [{
                "id": "root",
                "component": "Text",
                "@catalogId": cat.catalog_id,
                "text": "Explicit",
            }],
        },
    }])
    unannotated = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s_defaultless",
            "components": [{"id": "root", "component": "Text", "text": "Missing"}],
        },
    }])

    assert (
        commit_or_validate_messages(
            annotated,
            catalogs=[cat],
            surface_catalog_ids={"s_defaultless": None},
        )
        is None
    )

    with pytest.raises(A2uiValidationError):
        commit_or_validate_messages(
            unannotated,
            catalogs=[cat],
            surface_catalog_ids={"s_defaultless": None},
        )

    # Also verify catalogless nested function calls fail on a defaultless surface.
    fn_cat = Catalog.from_json({
        "catalogId": "https://example.com/fn/v1",
        "protocolVersion": "1.0",
        "components": {},
        "functions": {
            "echo": {
                "allowedCallers": "agentOnly",
                "args": {
                    "type": "object",
                    "properties": {
                        "label": {"$ref": "common_types.json#/$defs/DynamicString"}
                    },
                },
            },
            "greet": {
                "allowedCallers": "agentOnly",
                "args": {"type": "object", "properties": {}},
            },
        },
    })
    fn_call = {
        "version": "1.0",
        "callRendererFunction": {
            "functionCallId": "fc1",
            "surfaceId": "s_defaultless",
            "callFunction": {
                "@call": "echo",
                "catalogId": fn_cat.catalog_id,
                "args": {"label": {"@call": "greet"}},
            },
        },
    }
    with pytest.raises(A2uiValidationError, match="has no default catalog"):
        validate_payload(
            [fn_cat], [fn_call], surface_catalog_ids={"s_defaultless": None}
        )


def test_two_turn_sidecar_macro_uses_expander_surface_catalogs_separately_from_renderer_state() -> (
    None
):
    cat = _basic_v1_catalog()
    sidecar_cid = "https://example.com/sidecar"
    expander = MacroExpander(
        [AlertCard],
        catalog_id=sidecar_cid,
        base_catalogs=[cat],
        on_error="raise",
    )
    state = RendererState([cat])

    # Turn 1: createSurface targets sidecar_cid + unannotated AlertCard.
    turn1 = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": sidecar_cid},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [{
                    "id": "root",
                    "component": "AlertCard",
                    "title": "Turn 1",
                }],
            },
        },
    ])
    expanded_turn1 = expander.transform_to_transport(turn1)
    assert expander.surface_catalogs["s1"] == sidecar_cid
    commit_or_validate_messages(expanded_turn1, catalogs=[cat], renderer_state=state)
    surf = state.get_surface("s1")
    assert surf is not None
    assert surf.default_catalog is not None
    assert surf.default_catalog.catalog_id == cat.catalog_id

    # Turn 2: RendererState holds the transport default catalog, while
    # expander.surface_catalogs preserves the sidecar catalog ID.
    turn2 = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{
                "id": "root",
                "component": "AlertCard",
                "title": "Turn 2",
            }],
        },
    }])
    expanded_turn2 = expander.transform_to_transport(
        turn2, surface_catalogs=expander.surface_catalogs
    )
    commit_or_validate_messages(expanded_turn2, catalogs=[cat], renderer_state=state)
    dumped = to_message_dicts(expanded_turn2)
    comp_types = [c["component"] for c in dumped[0]["updateComponents"]["components"]]
    assert "AlertCard" not in comp_types
    assert "Card" in comp_types


def test_allowed_parents_children_v1_only_and_validates_identifiers() -> None:
    with pytest.raises(ValueError, match="valid component identifiers"):

        @macro(allowed_parents=("not a component!",))
        def BadParent(title: str) -> Card:
            return Card(child=Text(text=title))

    meta = getattr(AlertCard, "__a2ui_macro__")
    v1_schema = meta.to_json_schema(use_v1_0=True)
    v09_schema = meta.to_json_schema(use_v1_0=False)
    assert v1_schema.get("allowedParents") == ["Column"]
    assert "allowedParents" not in v09_schema
    assert "allowedChildren" not in v09_schema
