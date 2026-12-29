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

"""Unit and round-trip tests for Phase 2 bidirectional AST deserialization (#2524)."""

from __future__ import annotations

from datetime import date
import inspect
import json
import types
from typing import Annotated, Any, Literal, Optional
import warnings

from pydantic import BaseModel, Field, TypeAdapter, ValidationError
import pytest

from a2ui.builder import v0_9 as b09, v1_0 as b10
from a2ui.builder.core import deserialize_component_tree
from a2ui.builder.v1_0 import (
    OPEN_ENUM,
    OPEN_ENUM_CONTEXT,
    AccessibilityAttributes,
    Action,
    ActionEvent,
    BuilderBaseModel,
    Button,
    Card,
    CheckRule,
    Child,
    Column,
    ComponentBuilderNode,
    ComponentRef,
    DataBinding,
    DynamicChildList,
    FormatString,
    FunctionCall,
    Icon,
    IconNameSvgPath,
    Modal,
    OpenUrl,
    Required,
    Row,
    TabItem,
    Tabs,
    Text,
    TextField,
    UnknownComponent,
    basic as basic_v1_0,
    deserialize,
    flatten_component_tree,
)
from a2ui.core import A2uiValidationError
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import v0_9 as schema_v0_9, v1_0 as schema_v1_0
from a2ui.utils import validate_payload

BASIC_V1_CID = basic_v1_0.CATALOG_ID
CHARTS_CID = "https://example.com/catalogs/charts/v1/catalog.json"
METRICS_CID = "https://example.com/catalogs/metrics/v1/catalog.json"


def _index_by_id(components: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {c["id"]: c for c in components}


# =============================================================================
# 1. Input Shapes, Envelopes, and Version / Surface Validation
# =============================================================================


def test_deserialize_accepts_json_string_single_dict_flat_list_and_core_models() -> (
    None
):
    card = Card(id="root", child=Text(id="title", text="Hello"))
    flat = card.flatten()

    # Flat list
    t_list = deserialize(flat, catalogs=basic_v1_0)
    assert isinstance(t_list.root, Card)
    assert isinstance(t_list.root.child, Text)
    assert t_list.root.child.text == "Hello"
    assert _index_by_id(t_list.flatten()) == _index_by_id(flat)

    # JSON string (positional catalogs argument)
    t_json = deserialize(json.dumps(flat), basic_v1_0)
    assert isinstance(t_json.root, Card)
    assert _index_by_id(t_json.flatten()) == _index_by_id(flat)

    # Single component dict
    t_single = deserialize(
        {"id": "solo", "component": "Text", "text": "Only one"}, catalogs=basic_v1_0
    )
    assert isinstance(t_single.root, Text)
    assert t_single.root.id == "solo"
    assert t_single.dangling_components == []

    # Empty list -> empty ComponentTree
    t_empty = deserialize([], catalogs=basic_v1_0)
    assert t_empty.root is None
    assert t_empty.dangling_components == []
    assert t_empty.flatten() == []

    # Typed a2ui_core v1.0 CreateSurfaceMessage with inline components
    cs_msg = schema_v1_0.CreateSurfaceMessage(
        create_surface=schema_v1_0.CreateSurface(
            surface_id="dash",
            catalog_id=BASIC_V1_CID,
            components=flat,
        )
    )
    t_cs = deserialize(cs_msg, catalogs=basic_v1_0)
    assert t_cs.surface_id == "dash"
    assert t_cs.catalog_id == BASIC_V1_CID
    assert isinstance(t_cs.root, Card)
    assert _index_by_id(t_cs.flatten()) == _index_by_id(flat)

    # Typed a2ui_core v0.9 [CreateSurfaceMessage, UpdateComponentsMessage]
    v09_card = b09.Card(id="root", child=b09.Text(id="t1", text="Legacy"))
    v09_flat = v09_card.flatten()
    v09_msgs = [
        schema_v0_9.CreateSurfaceMessage(
            create_surface=schema_v0_9.CreateSurface(
                surface_id="s09",
                catalog_id=b09.basic.CATALOG_ID,
            )
        ),
        schema_v0_9.UpdateComponentsMessage(
            update_components=schema_v0_9.UpdateComponents(
                surface_id="s09",
                components=v09_flat,
            )
        ),
    ]
    t_09 = b09.deserialize(v09_msgs, b09.basic)
    assert t_09.surface_id == "s09"
    assert t_09.catalog_id == b09.basic.CATALOG_ID
    assert isinstance(t_09.root, b09.Card)
    assert isinstance(t_09.root.child, b09.Text)
    assert t_09.root.child.text == "Legacy"


def test_multi_message_merging_data_model_skip_and_delete_surface() -> None:
    messages: list[dict[str, Any]] = [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": BASIC_V1_CID,
                "components": [
                    {"id": "t1", "component": "Text", "text": "v1"},
                    {"id": "root", "component": "Card", "child": "t1"},
                ],
            },
        },
        {
            "version": "1.0",
            "updateDataModel": {"surfaceId": "main", "path": "/k", "value": 1},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "main",
                "components": [{"id": "t1", "component": "Text", "text": "v2"}],
            },
        },
    ]
    tree = deserialize(messages, catalogs=basic_v1_0)
    assert isinstance(tree.root, Card)
    assert isinstance(tree.root.child, Text)
    assert tree.root.child.text == "v2"

    # deleteSurface clears previously accumulated components
    deleted = deserialize(
        [
            *messages,
            {"version": "1.0", "deleteSurface": {"surfaceId": "main"}},
        ],
        catalogs=basic_v1_0,
    )
    assert deleted.root is None
    assert deleted.dangling_components == []
    assert deleted.catalog_id is None


def test_multi_surface_envelopes_require_surface_id_filter() -> None:
    envelopes = [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s1",
                "components": [{"id": "root", "component": "Text", "text": "One"}],
            },
        },
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s2",
                "components": [{"id": "root", "component": "Text", "text": "Two"}],
            },
        },
    ]
    with pytest.raises(A2uiValidationError, match="multiple surfaces"):
        deserialize(envelopes, catalogs=basic_v1_0)

    tree_s2 = deserialize(envelopes, catalogs=basic_v1_0, surface_id="s2")
    assert tree_s2.surface_id == "s2"
    assert isinstance(tree_s2.root, Text)
    assert tree_s2.root.text == "Two"


def test_invalid_inputs_version_mismatch_and_structural_errors() -> None:
    with pytest.raises(A2uiValidationError, match="Invalid JSON"):
        deserialize("{not valid json", catalogs=basic_v1_0)

    with pytest.raises(A2uiValidationError, match="v0.8 envelopes"):
        deserialize(
            {"beginRendering": {"surfaceId": "s1", "root": "root"}}, catalogs=basic_v1_0
        )

    with pytest.raises(A2uiValidationError, match="does not match expected protocol"):
        b10.deserialize(
            {
                "version": "v0.9",
                "updateComponents": {"surfaceId": "s1", "components": []},
            },
            catalogs=basic_v1_0,
        )

    with pytest.raises(A2uiValidationError, match="does not match expected protocol"):
        b09.deserialize(
            {
                "version": "1.0",
                "updateComponents": {"surfaceId": "s1", "components": []},
            },
            catalogs=b09.basic,
        )

    with pytest.raises(A2uiValidationError, match="non-empty string 'id'"):
        deserialize(
            [{"id": "", "component": "Text", "text": "hi"}], catalogs=basic_v1_0
        )

    with pytest.raises(A2uiValidationError, match="non-empty string 'component'"):
        deserialize([{"id": "t1", "component": "", "text": "hi"}], catalogs=basic_v1_0)

    with pytest.raises(A2uiValidationError, match="Duplicate component id"):
        deserialize(
            [
                {"id": "t1", "component": "Text", "text": "a"},
                {"id": "t1", "component": "Text", "text": "b"},
            ],
            catalogs=basic_v1_0,
        )

    with pytest.raises(A2uiValidationError, match="Root component 'missing'"):
        deserialize(
            [{"id": "t1", "component": "Text", "text": "hi"}],
            catalogs=basic_v1_0,
            root_id="missing",
        )

    with pytest.raises(A2uiValidationError, match="empty payload"):
        deserialize([], catalogs=basic_v1_0, root_id="root")


# =============================================================================
# 3. Schema-Aware Slot Resolution (Modal, Tabs, DynamicChildList, Custom)
# =============================================================================


def test_schema_aware_slots_across_modal_tabs_templates_and_custom_nodes() -> None:
    class MetricCard(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["MetricCard"] = "MetricCard"
        label: str
        icon: Optional[Child] = None

    original = Column(
        id="root",
        children=[
            Modal(
                id="m1",
                trigger=Button(
                    id="open_btn",
                    child=Text(id="open_lbl", text="Open"),
                    action=Action(event=ActionEvent(name="open")),
                ),
                content=Text(id="modal_body", text="Details"),
            ),
            Tabs(
                id="tabs1",
                tabs=[
                    TabItem(title="Tab A", child=Text(id="tab_a", text="Alpha")),
                    TabItem(title="Tab B", child=Text(id="tab_b", text="Beta")),
                ],
            ),
            Row(
                id="dyn_row",
                children=DynamicChildList(
                    path="/items",
                    template=MetricCard(
                        id="item_tpl",
                        label="Revenue",
                        icon=Icon(id="item_icon", name="star"),
                    ),
                ),
            ),
            # Text whose literal string equals another component's ID must NOT resolve as Child!
            Text(id="literal_id_text", text="modal_body"),
        ],
    )
    flat = original.flatten()

    tree = deserialize(flat, catalogs=[basic_v1_0, MetricCard])
    assert isinstance(tree.root, Column)
    assert tree.dangling_components == []
    assert isinstance(tree.root.children, list)
    modal, tabs, dyn_row, literal_txt = tree.root.children

    assert isinstance(modal, Modal)
    assert isinstance(modal.trigger, Button)
    assert isinstance(modal.trigger.child, Text)
    assert modal.trigger.child.text == "Open"
    assert isinstance(modal.content, Text)
    assert modal.content.text == "Details"

    assert isinstance(tabs, Tabs)
    assert isinstance(tabs.tabs[0].child, Text)
    assert tabs.tabs[0].child.text == "Alpha"
    assert isinstance(tabs.tabs[1].child, Text)
    assert tabs.tabs[1].child.text == "Beta"

    assert isinstance(dyn_row, Row)
    assert isinstance(dyn_row.children, DynamicChildList)
    assert dyn_row.children.path == "/items"
    assert isinstance(dyn_row.children.template, MetricCard)
    assert isinstance(dyn_row.children.template.icon, Icon)
    assert dyn_row.children.template.icon.name == "star"

    assert isinstance(literal_txt, Text)
    assert literal_txt.text == "modal_body"

    assert _index_by_id(tree.flatten()) == _index_by_id(flat)


def test_authoring_still_rejects_raw_strings_in_child_slots() -> None:
    with pytest.raises(ValidationError):
        Card(child="text_1")  # type: ignore[arg-type]

    with pytest.raises(A2uiValidationError):
        deserialize(
            [
                {"id": "root", "component": "Column", "children": "not_a_list"},
            ],
            catalogs=basic_v1_0,
        )


# =============================================================================
# 4. Graph Topology: Diamond DAGs, Cycles, Dangling Refs, Root Discovery
# =============================================================================


def test_diamond_dag_preserves_shared_identity_and_round_trips_once() -> None:
    shared_badge = Text(id="badge", text="VIP")
    tree_in = Column(
        id="root",
        children=[
            Card(id="left", child=shared_badge),
            Card(id="right", child=shared_badge),
        ],
    )
    flat = tree_in.flatten()
    assert sum(1 for c in flat if c["id"] == "root__badge") == 1

    tree_out = deserialize(flat, catalogs=basic_v1_0)
    assert isinstance(tree_out.root, Column)
    assert isinstance(tree_out.root.children, list)
    left, right = tree_out.root.children
    assert isinstance(left, Card)
    assert isinstance(right, Card)
    assert isinstance(left.child, Text)
    assert left.child is right.child
    assert left.child.id == "root__badge"

    reflatten = tree_out.flatten()
    assert sum(1 for c in reflatten if c["id"] == "root__badge") == 1
    assert _index_by_id(reflatten) == _index_by_id(flat)


def test_cycles_raise_validation_error_including_disconnected_cycles() -> None:
    # Self-cycle
    with pytest.raises(A2uiValidationError, match="Circular reference"):
        deserialize(
            [{"id": "c1", "component": "Card", "child": "c1"}], catalogs=basic_v1_0
        )

    # Mutual cycle
    with pytest.raises(A2uiValidationError, match="Circular reference"):
        deserialize(
            [
                {"id": "c1", "component": "Card", "child": "c2"},
                {"id": "c2", "component": "Card", "child": "c1"},
            ],
            catalogs=basic_v1_0,
        )

    # Disconnected cycle alongside valid root
    with pytest.raises(A2uiValidationError, match="Circular reference"):
        deserialize(
            [
                {"id": "root", "component": "Text", "text": "OK"},
                {"id": "a", "component": "Card", "child": "b"},
                {"id": "b", "component": "Card", "child": "a"},
            ],
            catalogs=basic_v1_0,
        )


def test_dangling_slot_reference_resolves_to_component_ref() -> None:
    wire = [
        {"id": "root", "component": "Card", "child": "existing_header"},
    ]
    tree = deserialize(wire, catalogs=basic_v1_0)
    assert isinstance(tree.root, Card)
    assert isinstance(tree.root.child, ComponentRef)
    assert tree.root.child.id == "existing_header"
    assert tree.dangling_components == []

    # Re-flattening emits only Card referencing "existing_header" (never emits ComponentRef)
    reflatten = tree.flatten()
    assert len(reflatten) == 1
    assert reflatten[0]["id"] == "root"
    assert reflatten[0]["child"] == "existing_header"

    # Empty child reference ID raises
    with pytest.raises(A2uiValidationError, match="non-empty string"):
        deserialize(
            [{"id": "root", "component": "Card", "child": ""}], catalogs=basic_v1_0
        )

    # DynamicChildList referencing an external template resolves to ComponentRef
    dyn_wire = [{
        "id": "list_1",
        "component": "Row",
        "children": {"path": "/items", "componentId": "external_tpl"},
    }]
    dyn_tree = deserialize(dyn_wire, catalogs=basic_v1_0)
    assert isinstance(dyn_tree.root, Row)
    assert isinstance(dyn_tree.root.children, DynamicChildList)
    assert isinstance(dyn_tree.root.children.template, ComponentRef)
    assert dyn_tree.root.children.template.id == "external_tpl"
    dyn_flat = dyn_tree.flatten()
    assert len(dyn_flat) == 1
    assert dyn_flat[0]["children"] == {
        "path": "/items",
        "componentId": "external_tpl",
    }


def test_root_discovery_single_non_root_multi_root_and_dangling_subtrees() -> None:
    # 1. Single anonymous flatten output ("root__card_1") becomes primary root
    flat = flatten_component_tree(Card(child=Text(text="Auto")))
    tree = deserialize(flat, catalogs=basic_v1_0)
    assert isinstance(tree.root, Card)
    assert tree.root.id == "root__card_1"
    assert tree.dangling_components == []

    # 2. Canonical "root" + nested dangling subtree
    wire_with_dangling = [
        {"id": "t_root", "component": "Text", "text": "Main"},
        {"id": "root", "component": "Card", "child": "t_root"},
        {"id": "t_orphan", "component": "Text", "text": "Orphan"},
        {"id": "card_orphan", "component": "Card", "child": "t_orphan"},
    ]
    tree2 = deserialize(wire_with_dangling, catalogs=basic_v1_0)
    assert isinstance(tree2.root, Card)
    assert tree2.root.id == "root"
    assert len(tree2.dangling_components) == 1
    orphan = tree2.dangling_components[0]
    assert isinstance(orphan, Card)
    assert orphan.id == "card_orphan"
    assert isinstance(orphan.child, Text)
    assert orphan.child.id == "t_orphan"
    assert len(tree2.flatten()) == 4

    # 3. Multi-root patch with no "root" -> root is None, all roots in dangling_components
    # Unstamped components preserve wire absence of @catalogId losslessly!
    patch = [
        {"id": "a", "component": "Text", "text": "A"},
        {"id": "b", "component": "Text", "text": "B"},
    ]
    tree3 = deserialize(patch, catalogs=basic_v1_0)
    assert tree3.root is None
    assert [n.id for n in tree3.dangling_components] == ["a", "b"]
    assert all(n.catalog_id is None for n in tree3.dangling_components)
    assert _index_by_id(tree3.flatten()) == _index_by_id(patch)

    # 4. Explicit root_id selects a specific root from a multi-root patch
    tree4 = deserialize(patch, catalogs=basic_v1_0, root_id="b")
    assert isinstance(tree4.root, Text)
    assert tree4.root.id == "b"
    assert [n.id for n in tree4.dangling_components] == ["a"]


def test_unknown_container_preserves_known_children_in_dangling_components() -> None:
    wire = [
        {
            "id": "root",
            "component": "FutureAccordion",
            "title": "Section",
            "child": "known_text",
            "nullableHint": None,
        },
        {"id": "known_text", "component": "Text", "text": "Inside accordion"},
    ]
    tree = deserialize(wire, catalogs=basic_v1_0)
    assert isinstance(tree.root, UnknownComponent)
    assert tree.root.component == "FutureAccordion"
    assert tree.root.id == "root"
    assert tree.root.model_extra == {
        "title": "Section",
        "child": "known_text",
        "nullableHint": None,
    }
    assert len(tree.dangling_components) == 1
    child = tree.dangling_components[0]
    assert isinstance(child, Text)
    assert child.id == "known_text"
    child.text = "Edited inside accordion"

    reflatten = _index_by_id(tree.flatten())
    assert reflatten["root"] == {
        "component": "FutureAccordion",
        "id": "root",
        "title": "Section",
        "child": "known_text",
        "nullableHint": None,
    }
    assert reflatten["known_text"]["text"] == "Edited inside accordion"

    # Deleting an extra field on UnknownComponent does not resurrect it on later mutation
    delattr(tree.root, "nullableHint")
    tree.root.id = "root_renamed"
    assert "nullableHint" not in tree.flatten()[0]


# =============================================================================
# 5. Multi-Catalog v1.0 Resolution & Disambiguation
# =============================================================================


def test_multi_catalog_v1_0_disambiguation_and_isolation() -> None:
    class ChartCard(ComponentBuilderNode, catalog_id=CHARTS_CID):
        component: Literal["Card"] = "Card"
        series: list[float]

    class Sparkline(ComponentBuilderNode, catalog_id=CHARTS_CID):
        component: Literal["Sparkline"] = "Sparkline"
        values: list[int]

    class CustomBareCatalogIdProp(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["CatalogBadge"] = "CatalogBadge"
        catalog_id_prop: str = Field(alias="catalogId")

    wire = [
        {
            "id": "basic_txt",
            "component": "Text",
            "@catalogId": BASIC_V1_CID,
            "text": "Summary",
        },
        {
            "id": "basic_card",
            "component": "Card",
            "@catalogId": BASIC_V1_CID,
            "child": "basic_txt",
        },
        {
            "id": "chart_card",
            "component": "Card",
            "@catalogId": CHARTS_CID,
            "series": [1.0, 2.5, 3.0],
        },
        {
            "id": "badge",
            "component": "CatalogBadge",
            "@catalogId": METRICS_CID,
            "catalogId": "display-only-value",
        },
        {
            "id": "root",
            "component": "Column",
            "@catalogId": BASIC_V1_CID,
            "children": ["basic_card", "chart_card", "badge"],
        },
    ]
    tree = deserialize(
        wire,
        catalogs=[basic_v1_0, ChartCard, Sparkline, CustomBareCatalogIdProp],
    )
    assert isinstance(tree.root, Column)
    assert isinstance(tree.root.children, list)
    c_basic, c_chart, c_badge = tree.root.children
    assert isinstance(c_basic, Card)
    assert isinstance(c_chart, ChartCard)
    assert c_chart.series == [1.0, 2.5, 3.0]
    assert isinstance(c_badge, CustomBareCatalogIdProp)
    assert c_badge.catalog_id_prop == "display-only-value"
    assert c_badge.catalog_id == METRICS_CID

    # Component naming CHARTS_CID with a component name only in BASIC must NOT fall back to BASIC!
    wrong_cat = [
        {"id": "root", "component": "Text", "@catalogId": CHARTS_CID, "text": "No"}
    ]
    lenient = deserialize(wrong_cat, catalogs=[basic_v1_0, ChartCard])
    assert isinstance(lenient.root, UnknownComponent)
    with pytest.raises(A2uiValidationError, match="not defined in catalog"):
        deserialize(wrong_cat, catalogs=[basic_v1_0, ChartCard], strict=True)

    # Unregistered catalog ID -> UnknownComponent in lenient, error in strict
    unknown_cat = [{
        "id": "root",
        "component": "Text",
        "@catalogId": "https://unknown.example/cat.json",
        "text": "Hi",
    }]
    assert isinstance(
        deserialize(unknown_cat, catalogs=basic_v1_0).root, UnknownComponent
    )
    with pytest.raises(A2uiValidationError, match="not registered"):
        deserialize(unknown_cat, catalogs=basic_v1_0, strict=True)

    # Ambiguous unscoped component name across 2 catalogs -> UnknownComponent lenient, error strict
    ambig = [{"id": "root", "component": "Card", "child": "x"}]
    assert isinstance(
        deserialize(ambig, catalogs=[basic_v1_0, ChartCard]).root,
        UnknownComponent,
    )
    with pytest.raises(A2uiValidationError, match="multiple catalogs"):
        deserialize(ambig, catalogs=[basic_v1_0, ChartCard], strict=True)

    # Disambiguated via surface createSurface.catalogId
    scoped_env = {
        "version": "1.0",
        "createSurface": {
            "surfaceId": "charts_s",
            "catalogId": CHARTS_CID,
            "components": [{"id": "root", "component": "Card", "series": [4.0]}],
        },
    }
    scoped_tree = deserialize(scoped_env, catalogs=[basic_v1_0, ChartCard])
    assert isinstance(scoped_tree.root, ChartCard)
    assert scoped_tree.root.series == [4.0]

    # Explicit nested {catalog_id: {name: cls}} mapping also works
    nested_reg = deserialize(
        scoped_env,
        catalogs={CHARTS_CID: {"Card": ChartCard}},
    )
    assert isinstance(nested_reg.root, ChartCard)


# =============================================================================
# 6. Catalog Evolution: Open Enums, Extra Fields, Mutations & Strict Mode
# =============================================================================


def test_lenient_vs_strict_open_enums_extra_fields_and_mutation_survival() -> None:
    wire = [
        {
            "id": "t1",
            "component": "Text",
            "text": "Hello",
            "variant": "futureDisplayHero",
            "futureProp": {"nested": True},
            "futureNull": None,
        },
        {
            "id": "root",
            "component": "Tabs",
            "tabs": [{
                "title": "Home",
                "child": "t1",
                "futureTabBadge": "NEW",
            }],
        },
    ]

    tree = deserialize(wire, catalogs=basic_v1_0)
    assert isinstance(tree.root, Tabs)
    tab0 = tree.root.tabs[0]
    assert tab0.model_extra == {"futureTabBadge": "NEW"}
    assert isinstance(tab0.child, Text)
    txt = tab0.child
    assert txt.variant == "futureDisplayHero"
    assert txt.model_extra == {"futureProp": {"nested": True}, "futureNull": None}

    # Mutating a declared field preserves both open-enum variant and extra wire fields!
    txt.text = "Updated Hello"
    assert txt.variant == "futureDisplayHero"
    assert txt.model_extra == {"futureProp": {"nested": True}, "futureNull": None}

    # Authoring typo assignment is STILL forbidden!
    with pytest.raises(ValidationError):
        txt.nonexistent_typo = "boom"  # type: ignore[attr-defined]

    reflatten = _index_by_id(tree.flatten())
    assert reflatten["t1"]["text"] == "Updated Hello"
    assert reflatten["t1"]["variant"] == "futureDisplayHero"
    assert reflatten["t1"]["futureProp"] == {"nested": True}
    assert reflatten["t1"]["futureNull"] is None
    assert reflatten["root"]["tabs"][0]["futureTabBadge"] == "NEW"

    # strict=True rejects unknown enum, unknown extra field, and unknown component
    with pytest.raises(A2uiValidationError):
        deserialize(
            [{"id": "t1", "component": "Text", "text": "hi", "variant": "futureHero"}],
            catalogs=basic_v1_0,
            strict=True,
        )
    with pytest.raises(A2uiValidationError):
        deserialize(
            [{"id": "t1", "component": "Text", "text": "hi", "futureProp": 1}],
            catalogs=basic_v1_0,
            strict=True,
        )
    with pytest.raises(A2uiValidationError):
        deserialize(
            [{"id": "u1", "component": "UnknownBox"}],
            catalogs=basic_v1_0,
            strict=True,
        )


def test_malformed_known_component_always_raises_even_in_lenient_mode() -> None:
    # Wrong type for Text.text (int instead of DynamicString)
    with pytest.raises(A2uiValidationError, match="Failed to deserialize component"):
        deserialize(
            [{"id": "t1", "component": "Text", "text": 123}], catalogs=basic_v1_0
        )

    # Missing required field Text.text
    with pytest.raises(A2uiValidationError, match="Failed to deserialize component"):
        deserialize([{"id": "t1", "component": "Text"}], catalogs=basic_v1_0)


# =============================================================================
# 7. Mutation + New Anonymous Children + Full v1.0 Protocol Feature Round-Trip
# =============================================================================


def test_mutate_deserialized_tree_insert_anonymous_nodes_and_validate_core() -> None:
    original = Card(
        id="root",
        accessibility=AccessibilityAttributes(
            label="Profile", hidden=False, live="polite"
        ),
        extensions={"customFlag": True},
        child=Column(
            id="main_col",
            children=[
                Text(
                    id="greeting",
                    text=FormatString(value="Hi ${/name}"),
                    variant="caption",
                ),
                Icon(id="svg_icon", name=IconNameSvgPath(svg_path="M0 0 L10 10")),
                TextField(
                    id="email_in",
                    label="Email",
                    value=DataBinding(path="/form/email"),
                    checks=[
                        CheckRule(
                            condition=Required(value=DataBinding(path="/form/email")),
                            message="Required",
                        )
                    ],
                ),
                Button(
                    id="go_btn",
                    child=Text(id="go_lbl", text="Open"),
                    action=Action(function_call=OpenUrl(url="https://example.com")),
                ),
                Button(
                    id="save_btn",
                    child=Text(id="save_lbl", text="Save"),
                    action=Action(
                        event=ActionEvent(
                            name="save",
                            user_message="Saving",
                            context={"meta": {"@@literal": 1}},
                        )
                    ),
                ),
            ],
        ),
    )
    msg = schema_v1_0.CreateSurfaceMessage(
        create_surface=schema_v1_0.CreateSurface(
            surface_id="profile",
            components=original.flatten(),
        )
    )

    tree = deserialize(msg, catalogs=basic_v1_0)
    assert isinstance(tree.root, Card)
    assert tree.root.extensions == {"customFlag": True}
    assert tree.root.accessibility is not None
    assert tree.root.accessibility.live == "polite"

    col = tree.root.child
    assert isinstance(col, Column)
    assert isinstance(col.children, list)
    greeting = col.children[0]
    assert isinstance(greeting, Text)
    assert isinstance(greeting.text, FunctionCall)
    assert greeting.text.call == "formatString"

    # Mutate existing node and append a brand-new anonymous node
    greeting.text = "Welcome back"
    col.children.append(Text(text="Newly appended"))

    updated_components = tree.flatten()
    by_id = _index_by_id(updated_components)

    # All original wire IDs stay verbatim (zero double-prefixing!)
    for orig_id in (
        "root",
        "root__main_col",
        "root__greeting",
        "root__svg_icon",
        "root__email_in",
        "root__go_btn",
        "root__go_lbl",
        "root__save_btn",
        "root__save_lbl",
    ):
        assert orig_id in by_id
    assert by_id["root__greeting"]["text"] == "Welcome back"
    assert len(updated_components) == len(original.flatten()) + 1

    # Validate the mutated, re-flattened payload against a2ui_core!
    updated_msg = schema_v1_0.CreateSurfaceMessage(
        create_surface=schema_v1_0.CreateSurface(
            surface_id="profile",
            components=updated_components,
        )
    )
    validate_payload([BasicCatalog("1.0")], [updated_msg])


# =============================================================================
# 10. Hardening Edge Cases (Child slots, Abort unwinding, Envelopes, delattr, Open Enums)
# =============================================================================


def test_inline_dict_in_child_slot_rejected_lenient_and_strict() -> None:
    """Wire Child slots accept only component ID strings, never inline component dicts."""
    wire_card = [{
        "id": "root",
        "component": "Card",
        "child": {"id": "inline_t", "component": "Text", "text": "No"},
    }]
    for strict_mode in (False, True):
        with pytest.raises(A2uiValidationError, match="component ID string"):
            deserialize(wire_card, catalogs=basic_v1_0, strict=strict_mode)

    wire_col = [{
        "id": "root",
        "component": "Column",
        "children": [{"id": "inline_t", "component": "Text", "text": "No"}],
    }]
    for strict_mode in (False, True):
        with pytest.raises(A2uiValidationError):
            deserialize(wire_col, catalogs=basic_v1_0, strict=strict_mode)

    # Optional[Child] still allows explicit None on the wire.
    class OptChildBox(ComponentBuilderNode):
        component: Literal["OptChildBox"] = "OptChildBox"
        icon: Optional[Child] = None

    parsed_none = deserialize(
        [{"id": "b1", "component": "OptChildBox", "icon": None}],
        catalogs=[basic_v1_0, OptChildBox],
    )
    assert isinstance(parsed_none.root, OptChildBox)
    assert parsed_none.root.icon is None


def test_cycle_in_child_or_str_union_and_clean_deep_cycle_error() -> None:
    """_DeserializeAbort prevents union swallowing of cycles and avoids nested error onions."""

    class FlexibleSlot(ComponentBuilderNode):
        component: Literal["FlexibleSlot"] = "FlexibleSlot"
        content: Child | str

    # Cycle inside a `Child | str` union must NOT fall back to the `str` branch.
    with pytest.raises(A2uiValidationError, match="Circular reference.*a -> b -> a"):
        deserialize(
            [
                {"id": "a", "component": "FlexibleSlot", "content": "b"},
                {"id": "b", "component": "FlexibleSlot", "content": "a"},
            ],
            catalogs=[basic_v1_0, FlexibleSlot],
        )

    # Deep cycle raises a single clean Circular reference error (not wrapped per depth).
    with pytest.raises(A2uiValidationError) as exc_info:
        deserialize(
            [
                {"id": "n1", "component": "Card", "child": "n2"},
                {"id": "n2", "component": "Card", "child": "n3"},
                {"id": "n3", "component": "Card", "child": "n4"},
                {"id": "n4", "component": "Card", "child": "n1"},
            ],
            catalogs=basic_v1_0,
        )
    msg = str(exc_info.value)
    assert (
        "Circular reference detected in component hierarchy: n1 -> n2 -> n3 -> n4"
        " -> n1."
        in msg
    )
    assert "Failed to deserialize component" not in msg


def test_envelope_validation_multi_key_delete_surface_update_components_and_v08() -> (
    None
):
    """Rejects multi-key envelopes, invalid deleteSurface, missing updateComponents.components, and v0.8 version."""
    # Multi-key envelope rejected
    with pytest.raises(A2uiValidationError, match="at most one message key"):
        deserialize(
            {
                "version": "v1.0",
                "createSurface": {"surfaceId": "s1"},
                "updateComponents": {"surfaceId": "s1", "components": []},
            },
            catalogs=basic_v1_0,
        )

    # deleteSurface missing or empty surfaceId rejected identically to createSurface/updateComponents
    for bad_delete in (
        {"version": "v1.0", "deleteSurface": {}},
        {"version": "v1.0", "deleteSurface": {"surfaceId": ""}},
        {"version": "v1.0", "deleteSurface": {"surfaceId": 123}},
    ):
        with pytest.raises(
            A2uiValidationError,
            match="'deleteSurface' requires a non-empty string 'surfaceId'",
        ):
            deserialize(bad_delete, catalogs=basic_v1_0)

    # updateComponents requires present, non-None 'components'
    for bad_update in (
        {"version": "v1.0", "updateComponents": {"surfaceId": "s1"}},
        {
            "version": "v1.0",
            "updateComponents": {"surfaceId": "s1", "components": None},
        },
    ):
        with pytest.raises(
            A2uiValidationError,
            match="'updateComponents' requires a non-null 'components'",
        ):
            deserialize(bad_update, catalogs=basic_v1_0)

    # v0.8 version string rejected even when version=None
    for v08_ver in ("0.8", "v0.8"):
        with pytest.raises(A2uiValidationError, match="not supported"):
            deserialize_component_tree(
                {"version": v08_ver, "createSurface": {"surfaceId": "s1"}},
                catalogs=basic_v1_0,
            )


def test_delattr_on_extra_fields_does_not_resurrect_across_mutations() -> None:
    """Deleting leniently parsed extra attributes on known components or TabItem stays deleted."""
    wire = [
        {
            "id": "root",
            "component": "Tabs",
            "extraTabsFlag": "keep_then_delete",
            "tabs": [{
                "title": "First",
                "child": "t1",
                "tabBadge": "beta",
            }],
        },
        {
            "id": "t1",
            "component": "Text",
            "text": "Hello",
            "futureA": 1,
            "futureB": 2,
        },
    ]
    tree = deserialize(wire, catalogs=basic_v1_0)
    assert isinstance(tree.root, Tabs)
    tab = tree.root.tabs[0]
    assert isinstance(tab, TabItem)
    child = tab.child
    assert isinstance(child, Text)

    # Delete one extra on known component, mutate a declared field, verify deleted stays gone & sibling survives
    delattr(child, "futureA")
    child.text = "Updated"
    flat_mid = _index_by_id(tree.flatten())
    assert "futureA" not in flat_mid["t1"]
    assert flat_mid["t1"]["futureB"] == 2
    assert flat_mid["t1"]["text"] == "Updated"

    # Delete remaining extra on known component AND extra on TabItem + mutate declared fields
    delattr(child, "futureB")
    child.text = "Updated again"
    delattr(tab, "tabBadge")
    tab.title = "Renamed"
    delattr(tree.root, "extraTabsFlag")

    flat_final = _index_by_id(tree.flatten())
    assert "futureA" not in flat_final["t1"]
    assert "futureB" not in flat_final["t1"]
    assert "extraTabsFlag" not in flat_final["root"]
    assert flat_final["root"]["tabs"][0] == {"title": "Renamed", "child": "t1"}

    # Shallow model_copy() + delattr on the copy must not mutate the original's preserved extras.
    orig_tree = deserialize(
        [{"id": "orig", "component": "Text", "text": "Original", "extra": "keep"}],
        catalogs=basic_v1_0,
    )
    orig = orig_tree.root
    assert isinstance(orig, Text)
    copied = orig.model_copy()
    delattr(copied, "extra")
    orig.text = "Updated"
    assert flatten_component_tree(orig)[0]["extra"] == "keep"
    assert flatten_component_tree(orig)[0]["text"] == "Updated"
    assert "extra" not in flatten_component_tree(copied)[0]


def test_catalog_override_unscoped_lookup_and_registry_input_validation() -> None:
    """Overriding a catalog entry does not cause false unscoped ambiguity; invalid args/keys fail cleanly."""

    class CustomText(ComponentBuilderNode, catalog_id=BASIC_V1_CID):
        component: Literal["Text"] = "Text"
        text: str
        emphasis: str | None = None

    # Override basic's Text in BASIC_V1_CID — unscoped lookup must resolve cleanly to CustomText!
    overridden = deserialize(
        [{"id": "t1", "component": "Text", "text": "Hi", "emphasis": "strong"}],
        catalogs=[basic_v1_0, {BASIC_V1_CID: {"Text": CustomText}}],
        strict=True,
    )
    assert isinstance(overridden.root, CustomText)
    assert overridden.root.emphasis == "strong"

    # JSON scalar payloads report decoded type name (NoneType / int), not 'str'.
    with pytest.raises(A2uiValidationError, match="NoneType"):
        deserialize("null", catalogs=basic_v1_0)
    with pytest.raises(A2uiValidationError, match="int"):
        deserialize("123", catalogs=basic_v1_0)

    # Empty explicit surface_id or catalog_id rejected.
    with pytest.raises(
        A2uiValidationError, match="'surface_id' must be a non-empty string"
    ):
        deserialize([], catalogs=basic_v1_0, surface_id="")
    with pytest.raises(
        A2uiValidationError, match="'catalog_id' must be a non-empty string"
    ):
        deserialize([], catalogs=basic_v1_0, catalog_id="")

    # Invalid / empty catalog registry mapping keys rejected.
    with pytest.raises(A2uiValidationError, match="non-empty strings"):
        deserialize([], catalogs={"": {"Text": Text}})
    with pytest.raises(A2uiValidationError, match="non-empty strings"):
        deserialize([], catalogs={BASIC_V1_CID: {"": Text}})
    with pytest.raises(A2uiValidationError, match="non-empty strings"):
        deserialize([], catalogs={"": Text})


def test_icon_open_enum_flatten_emits_zero_warnings_and_preserves_schema() -> None:
    """Lenient open enum on Union field (Icon.name) flattens without PydanticSerializationUnexpectedValue."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        tree = deserialize(
            [
                {"id": "i1", "component": "Icon", "name": "futureIcon"},
                {"id": "i2", "component": "Icon", "name": {"svgPath": "M0 0 L5 5"}},
                {"id": "i3", "component": "Icon", "name": {"@path": "/ui/icon"}},
            ],
            catalogs=basic_v1_0,
        )
        flat = tree.flatten()

    user_warnings = [w for w in caught if issubclass(w.category, UserWarning)]
    assert user_warnings == [], [str(w.message) for w in user_warnings]

    by_id = _index_by_id(flat)
    assert by_id["i1"]["name"] == "futureIcon"
    assert by_id["i2"]["name"] == {"svgPath": "M0 0 L5 5"}
    assert by_id["i3"]["name"] == {"@path": "/ui/icon"}

    # Strict authoring still rejects unknown Icon.name and JSON schema retains enum values.
    with pytest.raises(ValidationError):
        Icon(name="futureIcon")  # type: ignore[arg-type]
    name_variants = Icon.model_json_schema()["properties"]["name"]["anyOf"]
    enum_branch = next(b for b in name_variants if "enum" in b)
    assert "home" in enum_branch["enum"]
    assert "futureIcon" not in enum_branch["enum"]


# =============================================================================
# 11. Decisions D2, D4, D6 & Blueprint Alignment
# =============================================================================


def test_d2_preserve_wire_absence_of_catalog_id_and_aliased_proxy_catalogs() -> None:
    """Unstamped v1.0 wire components preserve catalog_id absence; new nodes still self-stamp."""
    # 1. Explicit catalog_id=None tree round-trips byte-for-byte without injecting @catalogId.
    unstamped_wire = Card(
        id="root",
        catalog_id=None,
        child=Column(
            id="col",
            catalog_id=None,
            children=[Text(id="t1", catalog_id=None, text="Hi")],
        ),
    ).flatten()
    assert all("@catalogId" not in c for c in unstamped_wire)

    tree = deserialize(unstamped_wire, catalogs=basic_v1_0)
    assert isinstance(tree.root, Card)
    assert tree.root.catalog_id is None
    assert isinstance(tree.root.child, Column)
    assert tree.root.child.catalog_id is None
    assert isinstance(tree.root.child.children, list)
    t1 = tree.root.child.children[0]
    assert isinstance(t1, Text)
    assert t1.catalog_id is None
    assert _index_by_id(tree.flatten()) == _index_by_id(unstamped_wire)

    # Mutating a deserialized unstamped node preserves absence of @catalogId.
    t1.text = "Edited"
    assert t1.catalog_id is None
    by_id_mut = _index_by_id(tree.flatten())
    assert "@catalogId" not in by_id_mut["root__t1"]
    assert by_id_mut["root__t1"]["text"] == "Edited"

    # Newly authored nodes inserted into the deserialized tree STILL self-stamp BASIC_V1_CID!
    tree.root.child.children.append(Text(text="Brand new"))
    by_id_appended = _index_by_id(tree.flatten())
    assert "@catalogId" not in by_id_appended["root"]
    assert "@catalogId" not in by_id_appended["root__col"]
    assert "@catalogId" not in by_id_appended["root__t1"]
    new_comp = next(c for c in by_id_appended.values() if c.get("text") == "Brand new")
    assert new_comp["@catalogId"] == BASIC_V1_CID

    # 2. Aliased / proxy catalog mapping with createSurface.catalogId preserves absence
    # instead of corrupting components with BASIC_V1_CID!
    proxy_cid = "https://proxy.example.com/catalogs/basic-mirror/v1/catalog.json"
    proxy_env = {
        "version": "1.0",
        "createSurface": {
            "surfaceId": "proxy_s",
            "catalogId": proxy_cid,
            "components": [
                {"id": "t1", "component": "Text", "text": "Mirrored"},
                {"id": "root", "component": "Card", "child": "t1"},
            ],
        },
    }
    proxy_tree = deserialize(
        proxy_env, catalogs={proxy_cid: basic_v1_0.CATALOG_COMPONENTS}, strict=True
    )
    assert proxy_tree.catalog_id == proxy_cid
    assert isinstance(proxy_tree.root, Card)
    assert proxy_tree.root.catalog_id is None
    assert isinstance(proxy_tree.root.child, Text)
    assert proxy_tree.root.child.catalog_id is None
    proxy_flat = _index_by_id(proxy_tree.flatten())
    assert proxy_flat == {
        "t1": {"id": "t1", "component": "Text", "text": "Mirrored"},
        "root": {"id": "root", "component": "Card", "child": "t1"},
    }

    # 3. Wire components WITH explicit @catalogId preserve it verbatim.
    stamped_wire = Card(id="root", child=Text(id="t1", text="Stamped")).flatten()
    stamped_tree = deserialize(stamped_wire, catalogs=basic_v1_0, strict=True)
    assert isinstance(stamped_tree.root, Card)
    assert stamped_tree.root.catalog_id == BASIC_V1_CID
    assert _index_by_id(stamped_tree.flatten()) == _index_by_id(stamped_wire)


def test_d4_no_legacy_bare_catalog_id_fallback_empty_surface_cid_and_empty_metadata() -> (
    None
):
    """Drops legacy bare catalogId lookup fallback, rejects empty createSurface.catalogId, accepts empty @metadata."""

    class CatalogBadge(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["CatalogBadge"] = "CatalogBadge"
        catalog_id_prop: str = Field(alias="catalogId")

    # 1. Custom component with bare `"catalogId": BASIC_V1_CID` and NO `@catalogId`
    # resolves cleanly as CatalogBadge (NOT misrouted to BASIC_V1_CID!).
    wire_badge = [{
        "id": "badge",
        "component": "CatalogBadge",
        "catalogId": BASIC_V1_CID,
    }]
    tree = deserialize(wire_badge, catalogs=[basic_v1_0, CatalogBadge], strict=True)
    assert isinstance(tree.root, CatalogBadge)
    assert tree.root.catalog_id_prop == BASIC_V1_CID
    assert tree.root.catalog_id is None
    assert _index_by_id(tree.flatten()) == _index_by_id(wire_badge)

    # 2. Empty string createSurface.catalogId is rejected with A2uiValidationError.
    with pytest.raises(
        A2uiValidationError,
        match="'createSurface.catalogId' must be a non-empty string",
    ):
        deserialize(
            {
                "version": "1.0",
                "createSurface": {"surfaceId": "s1", "catalogId": ""},
            },
            catalogs=basic_v1_0,
        )

    # 3. Valid empty `"@metadata": {}` deserializes cleanly as unset extensions (even under strict=True).
    empty_meta_wire = [
        {"id": "t1", "component": "Text", "text": "Hi", "@metadata": {}},
    ]
    for strict in (False, True):
        meta_tree = deserialize(empty_meta_wire, catalogs=basic_v1_0, strict=strict)
        assert isinstance(meta_tree.root, Text)
        assert meta_tree.root.extensions is None
        assert meta_tree.root.model_extra in (None, {})
        assert "@metadata" not in meta_tree.flatten()[0]

    # Non-empty unknown @metadata keys still fail strict=True.
    with pytest.raises(A2uiValidationError):
        deserialize(
            [{
                "id": "t1",
                "component": "Text",
                "text": "Hi",
                "@metadata": {"unexpected": 1},
            }],
            catalogs=basic_v1_0,
            strict=True,
        )


def test_d6_nested_model_extras_and_contradictory_binding_guards() -> None:
    """Lenient extras on AccessibilityAttributes, ActionEvent, CheckRule survive mutation/flatten; contradictory @path+@call fails."""
    # 1. v1.0 lenient extras (including None) on @accessibility, action.event, and @checks.
    wire_v1 = [
        {
            "id": "btn_lbl",
            "component": "Text",
            "text": "Submit",
            "@accessibility": {
                "label": "Submit form",
                "futureA11yHint": "shortcut-enter",
                "futureA11yNull": None,
            },
        },
        {
            "id": "btn",
            "component": "Button",
            "child": "btn_lbl",
            "action": {
                "event": {
                    "name": "submit",
                    "userMessage": "Submitting",
                    "futureEventMeta": {"priority": 1},
                    "futureEventNull": None,
                }
            },
        },
        {
            "id": "email",
            "component": "TextField",
            "label": "Email",
            "value": {"@path": "/email"},
            "@checks": [{
                "condition": {"@path": "/emailValid"},
                "message": "Invalid",
                "futureSeverity": "warning",
                "futureCheckNull": None,
            }],
        },
        {
            "id": "root",
            "component": "Column",
            "children": ["email", "btn"],
        },
    ]
    tree = deserialize(wire_v1, catalogs=basic_v1_0)
    assert isinstance(tree.root, Column)
    assert isinstance(tree.root.children, list)
    email_node, btn_node = tree.root.children
    assert isinstance(email_node, TextField)
    assert isinstance(btn_node, Button)
    assert isinstance(btn_node.child, Text)

    a11y = btn_node.child.accessibility
    assert isinstance(a11y, AccessibilityAttributes)
    assert a11y.model_extra == {
        "futureA11yHint": "shortcut-enter",
        "futureA11yNull": None,
    }

    ev = btn_node.action.event
    assert isinstance(ev, ActionEvent)
    assert ev.model_extra == {
        "futureEventMeta": {"priority": 1},
        "futureEventNull": None,
    }

    assert email_node.checks is not None
    chk = email_node.checks[0]
    assert isinstance(chk, CheckRule)
    assert chk.model_extra == {
        "futureSeverity": "warning",
        "futureCheckNull": None,
    }

    # Mutate declared fields on all three nested models + copy + delattr on copy!
    a11y_copy = a11y.model_copy()
    delattr(a11y_copy, "futureA11yHint")
    assert "futureA11yHint" not in a11y_copy.model_dump(
        by_alias=True, exclude_none=True
    )
    assert a11y_copy.model_dump(by_alias=True, exclude_none=True)["futureA11yNull"] is (
        None
    )

    a11y.label = "Send now"
    ev.name = "submit_v2"
    chk.message = "Must be valid"

    flat = _index_by_id(tree.flatten())
    assert flat["btn_lbl"]["@accessibility"] == {
        "label": "Send now",
        "futureA11yHint": "shortcut-enter",
        "futureA11yNull": None,
    }
    assert flat["btn"]["action"]["event"] == {
        "name": "submit_v2",
        "userMessage": "Submitting",
        "futureEventMeta": {"priority": 1},
        "futureEventNull": None,
    }
    assert flat["email"]["@checks"] == [{
        "condition": {"@path": "/emailValid"},
        "message": "Must be valid",
        "futureSeverity": "warning",
        "futureCheckNull": None,
    }]

    # Deleting an extra on the original stays deleted on flatten.
    delattr(chk, "futureSeverity")
    assert "futureSeverity" not in _index_by_id(tree.flatten())["email"]["@checks"][0]

    # strict=True rejects extras on @accessibility, action.event, and @checks.
    with pytest.raises(A2uiValidationError):
        deserialize([wire_v1[0]], catalogs=basic_v1_0, strict=True)
    with pytest.raises(A2uiValidationError):
        deserialize(
            [
                {"id": "lbl", "component": "Text", "text": "Go"},
                {
                    "id": "b",
                    "component": "Button",
                    "child": "lbl",
                    "action": {"event": {"name": "go", "futureExtra": 1}},
                },
            ],
            catalogs=basic_v1_0,
            strict=True,
        )
    with pytest.raises(A2uiValidationError):
        deserialize([wire_v1[2]], catalogs=basic_v1_0, strict=True)

    # Authoring remains strictly extra="forbid" on all three nested models.
    with pytest.raises(ValidationError):
        AccessibilityAttributes(label="Hi", futureExtra=1)  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        ActionEvent(name="go", futureExtra=1)  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        CheckRule(condition=DataBinding(path="/ok"), futureExtra=1)  # type: ignore[call-arg]

    # 2. v0.9 lenient extras (including None) on accessibility, action.event, and checks.
    wire_v09 = [
        {
            "id": "lbl",
            "component": "Text",
            "text": "Go",
            "accessibility": {"label": "Go", "futureNull": None, "futureFlag": True},
        },
        {
            "id": "b",
            "component": "Button",
            "child": "lbl",
            "action": {"event": {"name": "go", "futureEventNull": None}},
            "checks": [{"condition": True, "message": "ok", "futureCheckNull": None}],
        },
    ]
    tree09 = b09.deserialize(wire_v09, catalogs=b09.basic)
    flat09 = _index_by_id(tree09.flatten())
    assert flat09["lbl"]["accessibility"] == {
        "label": "Go",
        "futureNull": None,
        "futureFlag": True,
    }
    assert flat09["b"]["action"]["event"] == {"name": "go", "futureEventNull": None}
    assert flat09["b"]["checks"] == [
        {"condition": True, "message": "ok", "futureCheckNull": None}
    ]
    with pytest.raises(A2uiValidationError):
        b09.deserialize(wire_v09, catalogs=b09.basic, strict=True)

    # 3. Contradictory {"@path": "/x", "@call": "foo"} and reserved '@' extras fail deserialization!
    for bad_expr in (
        {"@path": "/x", "@call": "foo"},
        {"@path": "/x", "@bogus": 1},
        {"@call": "foo", "@bogus": 1},
    ):
        for strict in (False, True):
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [{"id": "t1", "component": "Text", "text": bad_expr}],
                    catalogs=basic_v1_0,
                    strict=strict,
                )
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [
                        {"id": "l", "component": "Text", "text": "Go"},
                        {
                            "id": "b",
                            "component": "Button",
                            "child": "l",
                            "action": {
                                "event": {"name": "go", "context": {"k": bad_expr}}
                            },
                        },
                    ],
                    catalogs=basic_v1_0,
                    strict=strict,
                )
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [{
                        "id": "f",
                        "component": "TextField",
                        "label": "F",
                        "value": "",
                        "@checks": [{"condition": bad_expr}],
                    }],
                    catalogs=basic_v1_0,
                    strict=strict,
                )

    # Direct DataBinding slot also rejects contradictory @path + @call!
    class BoundNode(ComponentBuilderNode):
        component: Literal["BoundNode"] = "BoundNode"
        binding: DataBinding

    with pytest.raises(A2uiValidationError):
        deserialize(
            [{
                "id": "bn",
                "component": "BoundNode",
                "binding": {"@path": "/x", "@call": "foo"},
            }],
            catalogs=[basic_v1_0, BoundNode],
        )

    # v0.9 contradictory {"path": "/x", "call": "foo"} also fails lenient deserialization!
    for strict in (False, True):
        with pytest.raises(A2uiValidationError):
            b09.deserialize(
                [{
                    "id": "t1",
                    "component": "Text",
                    "text": {"path": "/x", "call": "foo"},
                }],
                catalogs=b09.basic,
                strict=strict,
            )


# =============================================================================
# 12. Review Fixes & Edge-Case Hardening
# =============================================================================


def test_v10_data_binding_identity_and_direct_slot_contradiction_guards() -> None:
    """v1_0.DataBinding is core_v1_0.DataBinding while Icon.name & BoundNode still reject contradictory bindings."""
    assert b10.DataBinding is schema_v1_0.DataBinding
    assert b09.DataBinding is schema_v0_9.DataBinding
    assert b09.FunctionCall is schema_v0_9.FunctionCall

    core_binding = schema_v1_0.DataBinding(path="/x")
    assert isinstance(core_binding, b10.DataBinding)
    assert Text(text=core_binding).text is core_binding

    # Direct DataBinding slots (Icon.name on both v1.0 and v0.9) reject contradictory expressions.
    for bad_v1_expr in (
        {"@path": "/x", "@call": "foo"},
        {"@path": "/x", "@extra": 1},
    ):
        for strict in (False, True):
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [{"id": "i1", "component": "Icon", "name": bad_v1_expr}],
                    catalogs=basic_v1_0,
                    strict=strict,
                )

    for strict in (False, True):
        with pytest.raises(A2uiValidationError):
            b09.deserialize(
                [{
                    "id": "i1",
                    "component": "Icon",
                    "name": {"path": "/x", "call": "foo"},
                }],
                catalogs=b09.basic,
                strict=strict,
            )


def test_catalog_id_argument_precedence_over_create_surface_and_under_component_stamp() -> (
    None
):
    """Precedence is component @catalogId > explicit catalog_id arg > createSurface.catalogId."""

    class ChartCard(ComponentBuilderNode, catalog_id=CHARTS_CID):
        component: Literal["Card"] = "Card"
        series: list[float]

    # 1. Explicit catalog_id overrides createSurface.catalogId for unstamped components.
    env = {
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": BASIC_V1_CID,
            "components": [
                {"id": "root", "component": "Card", "series": [1.0, 2.0]},
            ],
        },
    }
    tree_override = deserialize(
        env,
        catalogs=[basic_v1_0, ChartCard],
        catalog_id=CHARTS_CID,
        strict=True,
    )
    assert tree_override.catalog_id == CHARTS_CID
    assert isinstance(tree_override.root, ChartCard)
    assert tree_override.root.series == [1.0, 2.0]

    # 2. A component's own @catalogId still takes precedence over explicit catalog_id=.
    stamped_env = {
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s2",
            "catalogId": BASIC_V1_CID,
            "components": [
                {
                    "id": "t1",
                    "component": "Text",
                    "@catalogId": BASIC_V1_CID,
                    "text": "Hi",
                },
                {
                    "id": "basic_card",
                    "component": "Card",
                    "@catalogId": BASIC_V1_CID,
                    "child": "t1",
                },
                {"id": "chart_card", "component": "Card", "series": [3.0]},
                {
                    "id": "root",
                    "component": "Column",
                    "@catalogId": BASIC_V1_CID,
                    "children": ["basic_card", "chart_card"],
                },
            ],
        },
    }
    tree_mixed = deserialize(
        stamped_env,
        catalogs=[basic_v1_0, ChartCard],
        catalog_id=CHARTS_CID,
        strict=True,
    )
    assert tree_mixed.catalog_id == CHARTS_CID
    assert isinstance(tree_mixed.root, Column)
    assert isinstance(tree_mixed.root.children, list)
    assert isinstance(tree_mixed.root.children[0], Card)
    assert isinstance(tree_mixed.root.children[1], ChartCard)
    assert tree_mixed.root.children[1].series == [3.0]

    # 3. Explicit catalog_id resolves a flat component list without createSurface.
    flat_tree = deserialize(
        [{"id": "root", "component": "Card", "series": [5.0]}],
        catalogs=[basic_v1_0, ChartCard],
        catalog_id=CHARTS_CID,
        strict=True,
    )
    assert flat_tree.catalog_id == CHARTS_CID
    assert isinstance(flat_tree.root, ChartCard)
    assert flat_tree.root.series == [5.0]


def test_generated_catalog_modules_export_unknown_component_not_deserialize() -> None:
    """Generated catalog modules export UnknownComponent and do not re-export Basic-only deserialize."""
    assert "UnknownComponent" in b10.basic.__all__
    assert "UnknownComponent" in b09.basic.__all__
    assert "deserialize" not in b10.basic.__all__
    assert "deserialize" not in b09.basic.__all__
    assert not hasattr(b10.basic, "deserialize")
    assert not hasattr(b09.basic, "deserialize")


def test_lenient_extras_survive_on_function_call_data_binding_and_model_copy_update() -> (
    None
):
    """Lenient extra fields (including None) on FunctionCall & DataBinding round-trip; model_copy(update=...) syncs extras."""
    # 1. v1.0 FunctionCall & DataBinding lenient extras (including None) round-trip cleanly.
    wire_v1 = [
        {
            "id": "t_fn",
            "component": "Text",
            "text": {
                "@call": "formatString",
                "args": {"value": "Hi"},
                "futureFnOpt": "fast",
                "futureFnNull": None,
            },
        },
        {
            "id": "t_db",
            "component": "Text",
            "text": {
                "@path": "/user/name",
                "futureDbOpt": True,
                "futureDbNull": None,
            },
        },
        {"id": "root", "component": "Column", "children": ["t_fn", "t_db"]},
    ]
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        tree_v1 = deserialize(wire_v1, catalogs=basic_v1_0)
        flat_v1 = _index_by_id(tree_v1.flatten())
    assert not [w for w in caught if issubclass(w.category, UserWarning)]
    assert flat_v1["t_fn"]["text"] == {
        "@call": "formatString",
        "args": {"value": "Hi"},
        "futureFnOpt": "fast",
        "futureFnNull": None,
    }
    assert flat_v1["t_db"]["text"] == {
        "@path": "/user/name",
        "futureDbOpt": True,
        "futureDbNull": None,
    }

    # Mutating a declared field on v1.0 FunctionCall preserves its lenient extras.
    assert isinstance(tree_v1.root, Column)
    assert isinstance(tree_v1.root.children, list)
    t_fn_node = tree_v1.root.children[0]
    assert isinstance(t_fn_node, Text)
    assert isinstance(t_fn_node.text, FunctionCall)
    t_fn_node.text.call = "formatTitle"
    assert _index_by_id(tree_v1.flatten())["t_fn"]["text"] == {
        "@call": "formatTitle",
        "args": {"value": "Hi"},
        "futureFnOpt": "fast",
        "futureFnNull": None,
    }

    # strict=True still rejects extras on FunctionCall and DataBinding.
    with pytest.raises(A2uiValidationError):
        deserialize([wire_v1[0]], catalogs=basic_v1_0, strict=True)
    with pytest.raises(A2uiValidationError):
        deserialize([wire_v1[1]], catalogs=basic_v1_0, strict=True)

    # 2. v0.9 FunctionCall & DataBinding lenient extras (including None) round-trip cleanly.
    wire_v09 = [
        {
            "id": "t_fn",
            "component": "Text",
            "text": {
                "call": "formatString",
                "args": {"value": "Hi"},
                "futureFnOpt": "fast",
                "futureFnNull": None,
            },
        },
        {
            "id": "t_db",
            "component": "Text",
            "text": {
                "path": "/user/name",
                "futureDbOpt": True,
                "futureDbNull": None,
            },
        },
        {"id": "root", "component": "Column", "children": ["t_fn", "t_db"]},
    ]
    with warnings.catch_warnings(record=True) as caught09:
        warnings.simplefilter("always")
        tree_v09 = b09.deserialize(wire_v09, catalogs=b09.basic)
        flat_v09 = _index_by_id(tree_v09.flatten())
    assert not [w for w in caught09 if issubclass(w.category, UserWarning)]
    assert flat_v09["t_fn"]["text"] == {
        "call": "formatString",
        "args": {"value": "Hi"},
        "futureFnOpt": "fast",
        "futureFnNull": None,
    }
    assert flat_v09["t_db"]["text"] == {
        "path": "/user/name",
        "futureDbOpt": True,
        "futureDbNull": None,
    }

    # 3. model_copy(update={extra_key: new_val}) + subsequent mutation does not revert extra_key.
    orig_tree = deserialize(
        [{"id": "t1", "component": "Text", "text": "Hi", "extra": {"k": 1}}],
        catalogs=basic_v1_0,
    )
    orig = orig_tree.root
    assert isinstance(orig, Text)
    copied = orig.model_copy(update={"extra": {"k": 99}})
    copied.text = "Changed"
    assert flatten_component_tree(copied)[0]["extra"] == {"k": 99}
    assert flatten_component_tree(orig)[0]["extra"] == {"k": 1}


def test_v10_metadata_envelope_validation_and_lenient_merge() -> None:
    """Rejects malformed @metadata and unknown @metadata keys in strict mode; preserves & merges them in lenient mode."""
    # Non-object @metadata and null @metadata.extensions are always rejected (even in lenient mode).
    for bad_meta in ("not-an-object", 123, None, ["list"], {"extensions": None}):
        for strict in (False, True):
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [{
                        "id": "t1",
                        "component": "Text",
                        "text": "Hi",
                        "@metadata": bad_meta,
                    }],
                    catalogs=basic_v1_0,
                    strict=strict,
                )

    # Unknown sibling keys alongside @metadata.extensions fail strict=True and authoring,
    # and round-trip losslessly (including across with_extension) in lenient mode!
    mixed_meta_wire = [{
        "id": "t1",
        "component": "Text",
        "text": "Hi",
        "@metadata": {"extensions": {"a": 1}, "futureMeta": "x"},
    }]
    with pytest.raises(A2uiValidationError):
        deserialize(mixed_meta_wire, catalogs=basic_v1_0, strict=True)
    with pytest.raises(ValidationError):
        Text.model_validate(mixed_meta_wire[0])

    lenient_tree = deserialize(mixed_meta_wire, catalogs=basic_v1_0, strict=False)
    assert isinstance(lenient_tree.root, Text)
    assert lenient_tree.root.extensions == {"a": 1}
    assert _index_by_id(lenient_tree.flatten())["t1"]["@metadata"] == {
        "extensions": {"a": 1},
        "futureMeta": "x",
    }

    # Mutating text and calling with_extension preserves futureMeta cleanly.
    lenient_tree.root.text = "Updated"
    lenient_tree.root.with_extension("b", 2)
    assert _index_by_id(lenient_tree.flatten())["t1"]["@metadata"] == {
        "extensions": {"a": 1, "b": 2},
        "futureMeta": "x",
    }

    # Lenient @metadata with only unknown key + with_extension + model_dump(exclude_none=False).
    only_extra_tree = deserialize(
        [{
            "id": "t2",
            "component": "Text",
            "text": "Hi",
            "@metadata": {"futureMeta": "only"},
        }],
        catalogs=basic_v1_0,
    )
    assert isinstance(only_extra_tree.root, Text)
    assert only_extra_tree.root.model_dump(by_alias=True)["@metadata"] == {
        "futureMeta": "only"
    }
    only_extra_tree.root.with_extension("foo", 1)
    assert _index_by_id(only_extra_tree.flatten())["t2"]["@metadata"] == {
        "futureMeta": "only",
        "extensions": {"foo": 1},
    }


def test_open_enum_non_string_literal_and_deserializer_parameter_edge_cases() -> None:
    """OPEN_ENUM only relaxes string Literals; deserializer validates root_id/version/bytearray and lifecycle edges."""
    # 1. OPEN_ENUM must NOT coerce strings into non-string Literal enums.
    IntEnum = Annotated[Literal[1, 2, 3], OPEN_ENUM]

    class IntEnumModel(BuilderBaseModel):
        level: Optional[IntEnum] = None

    assert IntEnumModel(level=2).level == 2
    assert IntEnumModel(level=None).model_dump() == {"level": None}
    with pytest.raises(ValidationError):
        IntEnumModel.model_validate({"level": "four"}, context=OPEN_ENUM_CONTEXT)

    # 2. Non-string / empty root_id, non-string version, and bytearray payloads raise A2uiValidationError.
    for bad_root in ("", 123, []):
        with pytest.raises(
            A2uiValidationError, match="'root_id' must be a non-empty string"
        ):
            deserialize(
                [{"id": "t1", "component": "Text", "text": "Hi"}],
                catalogs=basic_v1_0,
                root_id=bad_root,  # type: ignore[arg-type]
            )
    with pytest.raises(
        A2uiValidationError, match="Unsupported builder protocol version"
    ):
        deserialize_component_tree(
            [],
            catalogs=basic_v1_0,
            version=[],  # type: ignore[arg-type]
        )
    with pytest.raises(A2uiValidationError, match="Unsupported payload type"):
        deserialize(bytearray(b"abc"), catalogs=basic_v1_0)

    # 3. root_id pointing to a child node keeps parent in dangling_components and flattens without duplication.
    child_root_tree = deserialize(
        [
            {"id": "child", "component": "Text", "text": "Hi"},
            {"id": "parent", "component": "Card", "child": "child"},
        ],
        catalogs=basic_v1_0,
        root_id="child",
    )
    assert isinstance(child_root_tree.root, Text)
    assert child_root_tree.root.id == "child"
    assert [n.id for n in child_root_tree.dangling_components] == ["parent"]
    assert len(child_root_tree.flatten()) == 2

    # 4. surface_id matching no envelopes returns an empty tree for that surface.
    no_match = deserialize(
        [{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s1",
                "components": [{"id": "t1", "component": "Text", "text": "Hi"}],
            },
        }],
        catalogs=basic_v1_0,
        surface_id="s2",
    )
    assert no_match.root is None
    assert no_match.surface_id == "s2"
    assert no_match.catalog_id is None

    # 5. createSurface -> deleteSurface -> createSurface resets and rebuilds cleanly.
    recreated = deserialize(
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": CHARTS_CID,
                    "components": [{"id": "old", "component": "Text", "text": "Old"}],
                },
            },
            {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": BASIC_V1_CID,
                    "components": [{"id": "new", "component": "Text", "text": "New"}],
                },
            },
        ],
        catalogs=basic_v1_0,
    )
    assert recreated.catalog_id == BASIC_V1_CID
    assert isinstance(recreated.root, Text)
    assert recreated.root.id == "new"
    assert recreated.root.text == "New"

    # 6. Catalog module without CATALOG_ID falls back to each component's _default_catalog_id.
    class Widget(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["Widget"] = "Widget"
        title: str

    mod = types.ModuleType("custom_no_cid")
    mod.CATALOG_COMPONENTS = {"Widget": Widget}  # type: ignore[attr-defined]
    mod_tree = deserialize(
        [{
            "id": "w1",
            "component": "Widget",
            "@catalogId": METRICS_CID,
            "title": "KPI",
        }],
        catalogs=mod,  # type: ignore[arg-type]
        strict=True,
    )
    assert isinstance(mod_tree.root, Widget)
    assert mod_tree.root.title == "KPI"

    # 7. ChildResolver runtime_checkable check ignores non-conforming context objects.
    with pytest.raises(ValidationError):
        Card.model_validate(
            {"component": "Card", "id": "c1", "child": "t1"},
            context={"a2ui.deserialize": object()},
        )


def test_dynamic_union_ordering_preserves_lenient_extras_across_v10_and_v09() -> None:
    """DataBinding and FunctionCall extras survive inside DynamicValue, DynamicStringList, and DynamicArray."""
    for mod, pkey, ckey in (
        (b10, "@path", "@call"),
        (b09, "path", "call"),
    ):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            # Button.action.event.context uses DynamicValue
            btn_tree = mod.deserialize(
                [
                    {"id": "lbl", "component": "Text", "text": "Go"},
                    {
                        "id": "btn",
                        "component": "Button",
                        "child": "lbl",
                        "action": {
                            "event": {
                                "name": "go",
                                "context": {
                                    "k_db": {
                                        pkey: "/ctx",
                                        "futureCtx": 1,
                                        "futureCtxNull": None,
                                    },
                                    "k_fn": {
                                        ckey: "formatString",
                                        "args": {"value": "hi"},
                                        "futureFn": "ok",
                                        "futureFnNull": None,
                                    },
                                },
                            }
                        },
                    },
                ],
                catalogs=mod.basic,
            )
            flat_btn = _index_by_id(btn_tree.flatten())
            assert flat_btn["btn"]["action"]["event"]["context"]["k_db"] == {
                pkey: "/ctx",
                "futureCtx": 1,
                "futureCtxNull": None,
            }
            assert flat_btn["btn"]["action"]["event"]["context"]["k_fn"] == {
                ckey: "formatString",
                "args": {"value": "hi"},
                "futureFn": "ok",
                "futureFnNull": None,
            }

            # ChoicePicker.value uses DynamicStringList
            cp_tree = mod.deserialize(
                [{
                    "id": "cp",
                    "component": "ChoicePicker",
                    "options": [{"label": "A", "value": "a"}],
                    "value": {
                        pkey: "/selected",
                        "futureSel": "multi",
                        "futureNull": None,
                    },
                }],
                catalogs=mod.basic,
            )
            assert _index_by_id(cp_tree.flatten())["cp"]["value"] == {
                pkey: "/selected",
                "futureSel": "multi",
                "futureNull": None,
            }

            # DynamicArray via TypeAdapter
            ta_arr: TypeAdapter[Any] = TypeAdapter(mod.DynamicArray)
            arr_db = ta_arr.validate_python(
                {pkey: "/items", "futureArr": True, "futureNull": None},
                extra="allow",
            )
            assert ta_arr.dump_python(arr_db, by_alias=True, exclude_none=True) == {
                pkey: "/items",
                "futureArr": True,
                "futureNull": None,
            }
            arr_fn = ta_arr.validate_python(
                {ckey: "getItems", "futureArrFn": 2, "futureNull": None},
                extra="allow",
            )
            assert ta_arr.dump_python(arr_fn, by_alias=True, exclude_none=True) == {
                ckey: "getItems",
                "futureArrFn": 2,
                "futureNull": None,
            }

        assert not [w for w in caught if issubclass(w.category, UserWarning)]


def test_bare_data_binding_slots_and_nested_containers_preserve_lenient_extras() -> (
    None
):
    """Icon.name (v1.0 & v0.9) and custom bare DataBinding/list/dict slots preserve extras across flatten and JSON dumps."""
    for mod, pkey in ((b10, "@path"), (b09, "path")):
        icon_tree = mod.deserialize(
            [{
                "id": "i1",
                "component": "Icon",
                "name": {pkey: "/icon", "futureHint": "solid", "futureNull": None},
            }],
            catalogs=mod.basic,
        )
        expected_name = {pkey: "/icon", "futureHint": "solid", "futureNull": None}
        assert _index_by_id(icon_tree.flatten())["i1"]["name"] == expected_name
        assert icon_tree.root is not None
        assert (
            icon_tree.root.model_dump(mode="json", by_alias=True, exclude_none=True)[
                "name"
            ]
            == expected_name
        )
        assert (
            json.loads(
                icon_tree.root.model_dump_json(by_alias=True, exclude_none=True)
            )["name"]
            == expected_name
        )

    class SubExtra(BaseModel):
        a: int = 1
        b: str | None = None

    class CustomBindingHolder(ComponentBuilderNode):
        component: Literal["CustomBindingHolder"] = "CustomBindingHolder"
        single: DataBinding
        items: list[DataBinding]
        mapping: dict[str, DataBinding]

    db1 = DataBinding.model_validate(
        {
            "@path": "/d1",
            "when": date(2026, 12, 16),
            "sub": SubExtra(),
            "keep": "yes",
            "secret": "no",
            "nullVal": None,
        },
        extra="allow",
    )
    db2 = DataBinding.model_validate(
        {"@path": "/d2", "keep": "yes2", "secret": "no2"},
        extra="allow",
    )
    holder = CustomBindingHolder(
        id="h1",
        single=db1,
        items=[db1, db2, db1],  # shared reference restored on each element
        mapping={"m1": db1, "m2": db2},
    )

    expected_db1_json = {
        "@path": "/d1",
        "when": "2026-12-16",
        "sub": {"a": 1},
        "keep": "yes",
        "secret": "no",
        "nullVal": None,
    }
    dumped_json = holder.model_dump(mode="json", by_alias=True, exclude_none=True)
    assert dumped_json["single"] == expected_db1_json
    assert dumped_json["items"] == [
        expected_db1_json,
        {"@path": "/d2", "keep": "yes2", "secret": "no2"},
        expected_db1_json,
    ]
    assert dumped_json["mapping"] == {
        "m1": expected_db1_json,
        "m2": {"@path": "/d2", "keep": "yes2", "secret": "no2"},
    }
    assert (
        json.loads(holder.model_dump_json(by_alias=True, exclude_none=True))["single"]
        == expected_db1_json
    )

    # include / exclude (including '__all__' and sequence index shifting) are honored.
    dumped_excl_all = holder.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={
            "items": {"__all__": {"secret": True}},
            "mapping": {"__all__": {"secret": True}},
        },
    )
    assert "secret" not in dumped_excl_all["items"][0]
    assert "secret" not in dumped_excl_all["items"][1]
    assert dumped_excl_all["items"][0]["keep"] == "yes"
    assert dumped_excl_all["items"][1]["keep"] == "yes2"
    assert "secret" not in dumped_excl_all["mapping"]["m1"]

    dumped_excl_idx = holder.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={"items": {0: True}},
    )
    assert len(dumped_excl_idx["items"]) == 2
    assert dumped_excl_idx["items"][0] == {
        "@path": "/d2",
        "keep": "yes2",
        "secret": "no2",
    }
    assert dumped_excl_idx["items"][1]["keep"] == "yes"


def test_pre_cutover_bare_metadata_sibling_keys_and_custom_bare_metadata_prop() -> None:
    """Pre-cutover bare metadata validates sibling keys while custom bare metadata properties stay untouched."""
    # Pre-cutover bare metadata with null extensions is rejected in both strict and lenient mode.
    for strict in (False, True):
        with pytest.raises(A2uiValidationError):
            deserialize(
                [{
                    "id": "t1",
                    "component": "Text",
                    "text": "Hi",
                    "metadata": {"extensions": None},
                }],
                catalogs=basic_v1_0,
                strict=strict,
            )

    # Unknown sibling keys alongside bare metadata.extensions fail strict=True and authoring,
    # and preserve both extensions and extra keys in lenient mode.
    bare_mixed = [{
        "id": "t1",
        "component": "Text",
        "text": "Hi",
        "metadata": {"extensions": {"a": 1}, "futureMeta": "x"},
    }]
    with pytest.raises(A2uiValidationError):
        deserialize(bare_mixed, catalogs=basic_v1_0, strict=True)
    with pytest.raises(ValidationError):
        Text.model_validate(bare_mixed[0])

    lenient_tree = deserialize(bare_mixed, catalogs=basic_v1_0, strict=False)
    assert isinstance(lenient_tree.root, Text)
    assert lenient_tree.root.extensions == {"a": 1}
    assert lenient_tree.root.model_extra == {"metadata": {"futureMeta": "x"}}
    flat = _index_by_id(lenient_tree.flatten())["t1"]
    assert flat["@metadata"] == {"extensions": {"a": 1}}
    assert flat["metadata"] == {"futureMeta": "x"}

    # Custom component with its own bare `metadata` property remains completely untouched.
    class CustomBareMeta(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["CustomBareMeta"] = "CustomBareMeta"
        metadata_2: str = Field(alias="metadata")

    custom_tree = deserialize(
        [{
            "id": "c1",
            "component": "CustomBareMeta",
            "@catalogId": METRICS_CID,
            "metadata": "custom-string-value",
        }],
        catalogs=[basic_v1_0, CustomBareMeta],
        strict=True,
    )
    assert isinstance(custom_tree.root, CustomBareMeta)
    assert custom_tree.root.metadata_2 == "custom-string-value"
    assert _index_by_id(custom_tree.flatten())["c1"]["metadata"] == (
        "custom-string-value"
    )


def test_lenient_unknown_component_fallback_emits_deduplicated_user_warnings() -> None:
    """Lenient fallback to UnknownComponent emits deduplicated UserWarnings pointing to caller; valid payloads emit none."""
    # 1. v0.9 unregistered surface catalog across multiple distinct components -> 1 deduplicated warning.
    rizzcharts_cid = "https://example.com/catalogs/rizzcharts/v0_9/catalog.json"
    rizz_envelopes = [
        {
            "version": "v0.9",
            "createSurface": {"surfaceId": "s1", "catalogId": rizzcharts_cid},
        },
        {
            "version": "v0.9",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [
                    {"id": "t1", "component": "Text", "text": "Sales"},
                    {"id": "c1", "component": "Chart", "data": [1, 2, 3]},
                    {"id": "card1", "component": "Card", "child": "t1"},
                    {"id": "root", "component": "Column", "children": ["card1", "c1"]},
                ],
            },
        },
    ]
    with warnings.catch_warnings(record=True) as caught_unreg:
        warnings.simplefilter("always")
        rizz_tree = b09.deserialize(rizz_envelopes, catalogs=b09.basic)
    unreg_warnings = [w for w in caught_unreg if issubclass(w.category, UserWarning)]
    assert len(unreg_warnings) == 1
    assert "Falling back to UnknownComponent" in str(unreg_warnings[0].message)
    assert "not registered" in str(unreg_warnings[0].message)
    assert unreg_warnings[0].filename == __file__
    assert isinstance(rizz_tree.root, UnknownComponent)
    assert len(rizz_tree.dangling_components) == 3
    assert all(isinstance(n, UnknownComponent) for n in rizz_tree.dangling_components)

    # 2. Ambiguous multi-catalog lookup in lenient mode emits UserWarning matching "multiple catalogs".
    class ChartCard(ComponentBuilderNode, catalog_id=CHARTS_CID):
        component: Literal["Card"] = "Card"
        series: list[float]

    with warnings.catch_warnings(record=True) as caught_ambig:
        warnings.simplefilter("always")
        ambig_tree = deserialize(
            [
                {"id": "a", "component": "Card", "child": "x"},
                {"id": "b", "component": "Card", "child": "y"},
            ],
            catalogs=[basic_v1_0, ChartCard],
        )
    ambig_warnings = [w for w in caught_ambig if issubclass(w.category, UserWarning)]
    assert len(ambig_warnings) == 1
    assert "multiple catalogs" in str(ambig_warnings[0].message)
    assert ambig_warnings[0].filename == __file__
    assert all(isinstance(n, UnknownComponent) for n in ambig_tree.dangling_components)

    # 3. Unknown component name in a registered catalog emits UserWarning matching "Unknown component".
    with warnings.catch_warnings(record=True) as caught_unk:
        warnings.simplefilter("always")
        unk_tree = deserialize(
            [
                {
                    "id": "u1",
                    "component": "FutureWidget",
                    "@catalogId": BASIC_V1_CID,
                    "label": "A",
                },
                {
                    "id": "u2",
                    "component": "FutureWidget",
                    "@catalogId": BASIC_V1_CID,
                    "label": "B",
                },
            ],
            catalogs=basic_v1_0,
        )
    unk_warnings = [w for w in caught_unk if issubclass(w.category, UserWarning)]
    assert len(unk_warnings) == 1
    assert "Unknown component" in str(unk_warnings[0].message)
    assert "not defined in catalog" in str(unk_warnings[0].message)
    assert unk_warnings[0].filename == __file__
    assert all(isinstance(n, UnknownComponent) for n in unk_tree.dangling_components)

    # Direct deserialize_component_tree stacklevel also points to caller.
    with warnings.catch_warnings(record=True) as caught_direct:
        warnings.simplefilter("always")
        deserialize_component_tree(
            [{"id": "u3", "component": "FutureDirect"}],
            catalogs=basic_v1_0,
            version="1.0",
        )
    direct_warnings = [w for w in caught_direct if issubclass(w.category, UserWarning)]
    assert len(direct_warnings) == 1
    assert "Unknown component" in str(direct_warnings[0].message)
    assert direct_warnings[0].filename == __file__

    # 4. Valid known payloads (including lenient open enum on Icon.name & extra properties) emit ZERO warnings.
    with warnings.catch_warnings(record=True) as caught_valid:
        warnings.simplefilter("always")
        valid_tree = deserialize(
            [
                {
                    "id": "i1",
                    "component": "Icon",
                    "name": "futureIcon",
                    "futureFlag": True,
                },
                {"id": "root", "component": "Card", "child": "i1"},
            ],
            catalogs=basic_v1_0,
        )
        valid_tree.flatten()
    valid_warnings = [w for w in caught_valid if issubclass(w.category, UserWarning)]
    assert valid_warnings == [], [str(w.message) for w in valid_warnings]


def test_nested_extras_negative_sequence_indices_and_merged_all_filters() -> None:
    """Negative sequence indices and mixed __all__ + key filters match pydantic-core without leaking extras."""

    class DataListComp(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["DataListComp"] = "DataListComp"
        items: list[DataBinding]

    class NestedMapComp(ComponentBuilderNode, catalog_id=METRICS_CID):
        component: Literal["NestedMapComp"] = "NestedMapComp"
        groups: list[dict[str, DataBinding]]

    list_tree = deserialize(
        [{
            "id": "dl1",
            "component": "DataListComp",
            "@catalogId": METRICS_CID,
            "items": [
                {"@path": "/0", "from0": "ZERO", "a": 1, "b": 2},
                {"@path": "/1", "from1": "ONE", "a": 10, "b": 20},
            ],
        }],
        catalogs=[basic_v1_0, DataListComp],
        strict=False,
    )
    assert isinstance(list_tree.root, DataListComp)

    # Negative index exclude ({-2: True} drops index 0) must not stamp index 0's extras onto index 1.
    dumped_neg_exc = list_tree.root.model_dump(
        by_alias=True, exclude_none=True, exclude={"items": {-2: True}}
    )
    assert dumped_neg_exc["items"] == [
        {"@path": "/1", "from1": "ONE", "a": 10, "b": 20}
    ]

    # Negative index include ({-1: True} and set {-1}) keeps index 1's extras intact.
    for neg_inc in ({-1: True}, {-1}):
        dumped_neg_inc = list_tree.root.model_dump(
            by_alias=True, exclude_none=True, include={"items": neg_inc}
        )
        assert dumped_neg_inc["items"] == [
            {"@path": "/1", "from1": "ONE", "a": 10, "b": 20}
        ]

    # Mixed set + Mapping on __all__ and specific key in exclude unions both rules.
    dumped_mixed_exc = list_tree.root.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={"items": {"__all__": {"a": True}, 0: {"b"}}},
    )
    assert dumped_mixed_exc["items"] == [
        {"@path": "/0", "from0": "ZERO"},
        {"@path": "/1", "from1": "ONE", "b": 20},
    ]

    # Specific key sub-rule overrides __all__: True in exclude (matching pydantic-core).
    dumped_override_exc = list_tree.root.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={"items": {"__all__": True, 0: {"a": True}}},
    )
    assert dumped_override_exc["items"] == [{"@path": "/0", "from0": "ZERO", "b": 2}]

    # Mixed set + Mapping on __all__ and specific key in include unions both rules.
    dumped_mixed_inc = list_tree.root.model_dump(
        by_alias=True,
        exclude_none=True,
        include={"items": {"__all__": {"path", "a"}, 0: {"b": True}}},
    )
    assert dumped_mixed_inc["items"] == [
        {"@path": "/0", "a": 1, "b": 2},
        {"@path": "/1", "a": 10},
    ]

    # Deeply nested Mapping merge for __all__ + specific key does not shallow-overwrite inner dicts.
    nested_tree = deserialize(
        [{
            "id": "nm1",
            "component": "NestedMapComp",
            "@catalogId": METRICS_CID,
            "groups": [
                {"k": {"@path": "/0", "x": 1, "y": 2, "z": 3}},
                {"k": {"@path": "/1", "x": 10, "y": 20, "z": 30}},
            ],
        }],
        catalogs=[basic_v1_0, NestedMapComp],
        strict=False,
    )
    assert isinstance(nested_tree.root, NestedMapComp)
    dumped_nested_exc = nested_tree.root.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={"groups": {"__all__": {"k": {"x": True}}, 0: {"k": {"y": True}}}},
    )
    assert dumped_nested_exc["groups"] == [
        {"k": {"@path": "/0", "z": 3}},
        {"k": {"@path": "/1", "y": 20, "z": 30}},
    ]

    # Pydantic's documented `...` (Ellipsis) sentinel works identically to True in include/exclude.
    dumped_ellipsis_inc = list_tree.root.model_dump(
        by_alias=True, exclude_none=True, include={"items": {1: ...}}
    )
    assert dumped_ellipsis_inc["items"] == [
        {"@path": "/1", "from1": "ONE", "a": 10, "b": 20}
    ]
    dumped_ellipsis_exc = list_tree.root.model_dump(
        by_alias=True,
        exclude_none=True,
        exclude={"items": {0: ..., 1: {"a": ...}}},
    )
    assert dumped_ellipsis_exc["items"] == [{"@path": "/1", "from1": "ONE", "b": 20}]


def test_both_at_metadata_and_bare_metadata_present_together() -> None:
    """Normalizes and validates bare metadata even when @metadata is also present in the same dict."""
    # 1. Empty @metadata + bare metadata with sibling extra key: reject in strict, preserve in lenient.
    empty_at_with_bare_extra = [{
        "id": "t1",
        "component": "Text",
        "text": "Hi",
        "@metadata": {},
        "metadata": {"extensions": {"a": 1}, "future": 1},
    }]
    with pytest.raises(A2uiValidationError):
        deserialize(empty_at_with_bare_extra, catalogs=basic_v1_0, strict=True)
    lenient_1 = deserialize(empty_at_with_bare_extra, catalogs=basic_v1_0, strict=False)
    assert isinstance(lenient_1.root, Text)
    assert lenient_1.root.extensions == {"a": 1}
    assert lenient_1.root.model_extra == {"metadata": {"future": 1}}

    # 2. Empty @metadata (or non-empty @metadata) + bare metadata with null extensions: always rejected.
    for at_meta in ({}, {"extensions": {"a": 1}}, {"future": 1}):
        for strict in (False, True):
            with pytest.raises(A2uiValidationError):
                deserialize(
                    [{
                        "id": "t2",
                        "component": "Text",
                        "text": "Hi",
                        "@metadata": at_meta,
                        "metadata": {"extensions": None},
                    }],
                    catalogs=basic_v1_0,
                    strict=strict,
                )

    # 3. Extra-only @metadata + bare metadata with extensions and extra sibling: nothing silently dropped.
    extra_at_with_bare = [{
        "id": "t3",
        "component": "Text",
        "text": "Hi",
        "@metadata": {"future": 1},
        "metadata": {"extensions": {"a": 1}, "dropped": 2},
    }]
    with pytest.raises(A2uiValidationError):
        deserialize(extra_at_with_bare, catalogs=basic_v1_0, strict=True)
    lenient_3 = deserialize(extra_at_with_bare, catalogs=basic_v1_0, strict=False)
    assert isinstance(lenient_3.root, Text)
    assert lenient_3.root.extensions == {"a": 1}
    assert lenient_3.root.model_extra == {
        "@metadata": {"future": 1},
        "metadata": {"dropped": 2},
    }

    # 4. Both @metadata.extensions and bare metadata.extensions: @metadata wins, bare metadata stays extra.
    both_ext = [{
        "id": "t4",
        "component": "Text",
        "text": "Hi",
        "@metadata": {"extensions": {"a": 1}},
        "metadata": {"extensions": {"b": 2}, "future": 1},
    }]
    with pytest.raises(A2uiValidationError):
        deserialize(both_ext, catalogs=basic_v1_0, strict=True)
    lenient_4 = deserialize(both_ext, catalogs=basic_v1_0, strict=False)
    assert isinstance(lenient_4.root, Text)
    assert lenient_4.root.extensions == {"a": 1}
    assert lenient_4.root.model_extra == {
        "metadata": {"extensions": {"b": 2}, "future": 1}
    }


def test_deserialize_requires_explicit_catalogs_with_no_basic_default() -> None:
    """deserialize and deserialize_component_tree require catalogs with no implicit Basic Catalog default."""
    wire_v1 = [{"id": "t1", "component": "Text", "text": "Hi"}]
    wire_v09 = [{"id": "t1", "component": "Text", "text": "Hi"}]

    # Omitting catalogs raises TypeError across core and both versioned facades.
    with pytest.raises(TypeError, match="catalogs"):
        b10.deserialize(wire_v1)  # type: ignore[call-arg]
    with pytest.raises(TypeError, match="catalogs"):
        b09.deserialize(wire_v09)  # type: ignore[call-arg]
    with pytest.raises(TypeError, match="catalogs"):
        deserialize_component_tree(wire_v1)  # type: ignore[call-arg]

    # inspect.signature confirms catalogs is required (POSITIONAL_OR_KEYWORD, no default).
    for fn in (b10.deserialize, b09.deserialize, deserialize_component_tree):
        param = inspect.signature(fn).parameters["catalogs"]
        assert param.kind is inspect.Parameter.POSITIONAL_OR_KEYWORD
        assert param.default is inspect.Parameter.empty

    # Both positional and keyword forms work cleanly.
    pos_v1 = b10.deserialize(wire_v1, basic_v1_0)
    kw_v1 = b10.deserialize(wire_v1, catalogs=basic_v1_0)
    assert isinstance(pos_v1.root, Text) and isinstance(kw_v1.root, Text)
    assert pos_v1.root.text == kw_v1.root.text == "Hi"

    pos_v09 = b09.deserialize(wire_v09, b09.basic)
    kw_v09 = b09.deserialize(wire_v09, catalogs=b09.basic)
    assert isinstance(pos_v09.root, b09.Text) and isinstance(kw_v09.root, b09.Text)
    assert pos_v09.root.text == kw_v09.root.text == "Hi"

    pos_core = deserialize_component_tree(wire_v1, basic_v1_0, version="1.0")
    kw_core = deserialize_component_tree(wire_v1, catalogs=basic_v1_0, version="1.0")
    assert isinstance(pos_core.root, Text) and isinstance(kw_core.root, Text)
    assert pos_core.root.text == kw_core.root.text == "Hi"
