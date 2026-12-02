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

"""Unit tests for `@macro` hierarchy hints, `MacroExpander`, and `RendererState.commit`."""

from __future__ import annotations

import pytest

from a2ui.builder.v1_0 import Card, Column, Text
from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiIntegrityError,
    A2uiValidationError,
    Catalog,
)
from a2ui.core.schema.v1_0 import DynamicString
from a2ui.inference_formats import to_message_models
from a2ui.parser import to_message_dicts
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import RendererState, validate_payload
from a2ui.utils.experimental import CatalogSchemaInspector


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
    # None is treated as an empty tuple.
    @macro(allowed_parents=None, allowed_children=None)
    def _NoneHints(title: DynamicString) -> Text:
        return Text(text=title)

    meta = getattr(_NoneHints, "__a2ui_macro__")
    assert meta.allowed_parents == ()
    assert meta.allowed_children == ()

    # "Surface" is allowed in allowed_parents but rejected in allowed_children.
    @macro(allowed_parents=("Surface", "Column"))
    def _TopLevel(title: DynamicString) -> Text:
        return Text(text=title)

    assert getattr(_TopLevel, "__a2ui_macro__").allowed_parents == ("Surface", "Column")

    with pytest.raises(ValueError, match="Surface"):

        @macro(allowed_children=("Surface",))
        def _SurfaceChild(title: DynamicString) -> Text:
            return Text(text=title)

    with pytest.raises(TypeError):

        @macro(allowed_parents="Column")  # type: ignore[arg-type]
        def _BadParent(title: DynamicString) -> Text:
            return Text(text=title)

    with pytest.raises(TypeError, match="must be strings"):

        @macro(allowed_parents=(123,))  # type: ignore[arg-type]
        def _NonStringParent(title: DynamicString) -> Text:
            return Text(text=title)

    with pytest.raises(ValueError):

        @macro(allowed_children=("",))
        def _BadChild(title: DynamicString) -> Text:
            return Text(text=title)


def test_macro_expander_same_catalog_collision_raises() -> None:
    cat = _basic_v1_catalog()

    @macro("Card")
    def CollidingCard(title: DynamicString) -> Text:
        return Text(text=title)

    with pytest.raises(A2uiCatalogError, match="collides"):
        MacroExpander(
            [CollidingCard],
            catalog_id=cat.catalog_id,
            base_catalogs=[cat],
        ).transform_catalogs([cat])


def test_macro_transform_and_renderer_state_commit_and_rollback() -> None:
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
    )

    # Stateless transform + validate
    transformed = expander.transform_to_transport(msgs)
    validate_payload([cat], transformed)

    # Stateful atomic commit
    state = RendererState([cat])
    transformed_stateful = expander.transform_to_transport(msgs)
    touched = state.commit(transformed_stateful)
    assert touched == ["s1"]
    assert state.get_surface("s1") is not None
    assert state.surface_catalogs == {"s1": cat.catalog_id}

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
        state.commit(bad_msgs)
    assert state.get_surface("s_bad") is None
    assert "s_bad" not in state.surface_catalogs


def test_renderer_state_surface_catalogs_tracks_default_and_defaultless_surfaces() -> (
    None
):
    cat = _basic_v1_catalog()
    state = RendererState([cat])
    state.commit([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s_default",
                "catalogId": cat.catalog_id,
            },
        },
        {"version": "1.0", "createSurface": {"surfaceId": "s_defaultless"}},
    ])
    assert state.surface_catalogs == {
        "s_default": cat.catalog_id,
        "s_defaultless": None,
    }


def test_validate_payload_preserves_defaultless_surface() -> None:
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

    validate_payload([cat], annotated, surface_catalog_ids={"s_defaultless": None})

    with pytest.raises(A2uiValidationError):
        validate_payload(
            [cat], unannotated, surface_catalog_ids={"s_defaultless": None}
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


def test_two_turn_sidecar_macro_tracks_surface_catalogs_separately_from_renderer_state() -> (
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
    state.commit(expanded_turn1)
    assert state.surface_catalogs["s1"] == cat.catalog_id

    # Turn 2: omit surface_catalogs so expander uses and updates its instance tracking.
    turn2 = to_message_models([
        {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s2", "catalogId": sidecar_cid},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s2",
                "components": [{
                    "id": "root",
                    "component": "AlertCard",
                    "title": "Turn 2",
                }],
            },
        },
    ])
    expanded_turn2 = expander.transform_to_transport(turn2)
    assert "s1" not in expander.surface_catalogs
    assert expander.surface_catalogs["s2"] == sidecar_cid
    state.commit(expanded_turn2)

    # Turn 3: unannotated update on s2 still expands cleanly.
    turn3 = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s2",
            "components": [{
                "id": "root",
                "component": "AlertCard",
                "title": "Turn 3",
            }],
        },
    }])
    expanded_turn3 = expander.transform_to_transport(turn3)
    state.commit(expanded_turn3)
    dumped = to_message_dicts(expanded_turn3)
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


def test_macro_expander_transaction_rolls_back_with_rejected_renderer_state_commit() -> (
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

    # Turn 1: create s1 targeting sidecar_cid and expand AlertCard.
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
    with expander.transaction():
        expanded_turn1 = expander.transform_to_transport(turn1)
        state.commit(expanded_turn1)
    assert expander.surface_catalogs == {"s1": sidecar_cid}
    assert state.surface_catalogs == {"s1": cat.catalog_id}

    # Turn 2: deletes s1, then targets unknown surface s9 so state.commit rejects it.
    turn2_bad = to_message_models([
        {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s9",
                "components": [{
                    "id": "root",
                    "component": "Text",
                    "text": "Missing surface",
                }],
            },
        },
    ])
    with pytest.raises(A2uiIntegrityError):
        with expander.transaction():
            expanded_turn2 = expander.transform_to_transport(turn2_bad)
            state.commit(expanded_turn2)

    # Both expander and renderer state roll back to Turn 1.
    assert expander.surface_catalogs == {"s1": sidecar_cid}
    assert state.surface_catalogs == {"s1": cat.catalog_id}

    # Turn 3: unannotated AlertCard update on s1 still expands and commits cleanly.
    turn3 = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{
                "id": "root",
                "component": "AlertCard",
                "title": "Turn 3",
            }],
        },
    }])
    with expander.transaction():
        expanded_turn3 = expander.transform_to_transport(turn3)
        state.commit(expanded_turn3)
    dumped = to_message_dicts(expanded_turn3)
    comp_types = [c["component"] for c in dumped[0]["updateComponents"]["components"]]
    assert "AlertCard" not in comp_types
    assert "Card" in comp_types


def test_transform_to_transport_is_atomic_on_mid_batch_error_and_nested_transactions() -> (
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

    expander.transform_to_transport(
        to_message_models([{
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": sidecar_cid},
        }])
    )
    assert expander.surface_catalogs == {"s1": sidecar_cid}

    # Mid-batch error after deleteSurface must not mutate _surface_catalogs.
    bad_batch = to_message_models([
        {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [{
                    "id": "root",
                    "component": "AlertCard",
                    "catalogId": sidecar_cid,
                    # Missing required 'title' parameter triggers expansion error.
                }],
            },
        },
    ])
    with pytest.raises(A2uiError):
        expander.transform_to_transport(bad_batch)
    assert expander.surface_catalogs == {"s1": sidecar_cid}

    # Nested transactions isolate inner rollbacks while keeping outer updates.
    with expander.transaction():
        expander.transform_to_transport(
            to_message_models([{
                "version": "1.0",
                "createSurface": {"surfaceId": "s2", "catalogId": sidecar_cid},
            }])
        )
        with pytest.raises(RuntimeError, match="inner boom"):
            with expander.transaction():
                expander.transform_to_transport(
                    to_message_models([
                        {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
                    ])
                )
                assert "s1" not in expander.surface_catalogs
                raise RuntimeError("inner boom")
        assert expander.surface_catalogs == {"s1": sidecar_cid, "s2": sidecar_cid}
    assert expander.surface_catalogs == {"s1": sidecar_cid, "s2": sidecar_cid}
