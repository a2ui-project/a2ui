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

"""Python-specific unit and integration tests for A2UI Macros.

Cross-language macro expansion, parameter coercion, schema synthesis, catalog
scoping, and error semantics are covered by ``conformance/agent/macros/macros.yaml``.
"""

import asyncio
from collections.abc import Mapping
import contextvars
import copy
from enum import Enum, IntEnum
import functools
import inspect
import json
import logging
from typing import Annotated, Any, Literal, Optional, Sequence

from pydantic import BaseModel, Field
import pytest

from a2ui.builder import v1_0 as builder_v1_0
from a2ui.builder.v0_9 import (
    Action,
    Card,
    Column,
    ComponentBuilderNode,
    DynamicString,
    Row,
    Text,
)
from a2ui.catalog_transformers import ComponentPruningTransformer
from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiRecursionError,
    A2uiValidationError,
    Catalog,
    CatalogApi,
    MessageProcessor,
    MessageProcessorOptions,
    PayloadValidator,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import v0_8 as schema_v0_8
from a2ui.core.schema.v0_9 import (
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
)
from a2ui.core.schema.v1_0 import (
    AgentFunctionResponse as AgentFunctionResponseV10,
    AgentFunctionResponseMessage as AgentFunctionResponseMessageV10,
    CreateSurface as CreateSurfaceV10,
    CreateSurfaceMessage as CreateSurfaceMessageV10,
    DeleteSurface as DeleteSurfaceV10,
    DeleteSurfaceMessage as DeleteSurfaceMessageV10,
    UpdateComponents as UpdateComponentsV10,
    UpdateComponentsMessage as UpdateComponentsMessageV10,
    UpdateDataModel as UpdateDataModelV10,
    UpdateDataModelMessage as UpdateDataModelMessageV10,
)
from a2ui.inference_formats.direct_json import DirectJsonFormat
from a2ui.inference_formats.express import ExpressFormat
from a2ui.parser import to_message_dicts
from a2ui.transformers.macros import MacroExpander, macro


def make_test_catalog(
    components: Optional[dict[str, Any]] = None,
) -> CatalogApi:
    if components is None:
        return BasicCatalog("0.9.1")
    return Catalog.from_json(
        catalog_schema={"catalogId": "test", "components": components},
        protocol_version="0.9.1",
        catalog_id="test",
    )


def test_macro_decorator_and_schema_synthesis():
    @macro(description="A user summary card.")
    def profile_card(name: str, age: int, is_admin: bool = False) -> Card:
        """User profile card."""
        return Card(
            child=Column(
                children=[
                    Text(text=name, variant="h2"),
                    Text(text=f"Age: {age}", variant="caption"),
                ]
            )
        )

    meta = profile_card.__a2ui_macro__
    assert meta is not None
    assert meta.name == "ProfileCard"
    assert meta.description == "A user summary card."

    schema = meta.to_json_schema()
    assert schema["type"] == "object"
    assert schema["properties"]["name"]["type"] == "string"
    assert schema["properties"]["age"]["type"] == "integer"
    assert schema["properties"]["is_admin"]["type"] == "boolean"
    assert schema["required"] == ["name", "age"]


def test_macro_docstring_parameter_parsing():
    @macro
    def MetricCard(
        title: str,
        value: int,
        unit: str = "items",
    ) -> Card:
        """Dashboard metric counter.

        Args:
            title: Title label of the metric.
            value: Numerical counter value.
            unit: Optional unit label.
        """
        return Card(child=Column(children=[Text(text=title), Text(text=str(value))]))

    meta = MetricCard.__a2ui_macro__
    assert meta is not None
    assert meta.name == "MetricCard"
    assert meta.description == "Dashboard metric counter."
    assert meta.parameters["title"].description == "Title label of the metric."
    assert meta.parameters["title"].required is True
    assert meta.parameters["value"].description == "Numerical counter value."
    assert meta.parameters["value"].required is True
    assert meta.parameters["unit"].description == "Optional unit label."
    assert meta.parameters["unit"].required is False

    schema = meta.to_json_schema()
    assert schema["properties"]["title"]["description"] == "Title label of the metric."
    assert schema["properties"]["value"]["type"] == "integer"
    assert schema["required"] == ["title", "value"]


def test_macro_sphinx_docstring_parsing():
    @macro
    def SphinxItem(title: str, count: int) -> Card:
        """Card item documented with Sphinx style.

        :param title: The title of the item.
        :param count: Quantity in stock.
        :type count: int
        :return: A Card component.
        """
        return Card(child=Text(text=f"{title}: {count}"))

    meta = SphinxItem.__a2ui_macro__
    assert meta is not None
    assert meta.description == "Card item documented with Sphinx style."
    assert meta.parameters["title"].description == "The title of the item."
    assert meta.parameters["count"].description == "Quantity in stock."
    schema = meta.to_json_schema()
    assert schema["properties"]["title"]["description"] == "The title of the item."
    assert schema["properties"]["count"]["description"] == "Quantity in stock."


def test_macro_naming_conventions_and_expander_defaults():
    @macro
    def employee_roster(team: str) -> Column:
        return Column(children=[Text(text=team)])

    assert employee_roster.__a2ui_macro__.name == "EmployeeRoster"

    @macro("CustomAlert")
    def alert_fn(msg: str) -> Card:
        return Card(child=Text(text=msg))

    assert alert_fn.__a2ui_macro__.name == "CustomAlert"
    assert MacroExpander().macros == []

    with pytest.raises(ValueError, match="is not decorated with @macro"):
        MacroExpander([lambda: None])


def test_python_enum_any_dict_and_custom_ref_prefix_schema():
    class ThemeEnum(Enum):
        LIGHT = "light"
        DARK = "dark"

    @macro
    def FlexibleMacro(
        dynamic_title: DynamicString,
        theme_enum: ThemeEnum,
        arbitrary_data: Any,
        metadata: dict[str, Any],
        raw_dict: dict,
        annotated_field: Annotated[str, Field(description="Field description")],
        annotated_str: Annotated[int, "Inline string description"],
    ) -> Card:
        """Macro testing Python Enum, Any, dict, Annotated, and custom ref_prefix."""
        return Card(child=Text(text="flexible"))

    meta = FlexibleMacro.__a2ui_macro__
    schema = meta.to_json_schema()
    props = schema["properties"]

    assert props["theme_enum"] == {
        "type": "string",
        "enum": ["light", "dark"],
    }
    assert props["arbitrary_data"] == {}
    assert props["metadata"] == {"type": "object"}
    assert props["raw_dict"] == {"type": "object"}
    assert props["annotated_field"] == {
        "type": "string",
        "description": "Field description",
    }
    assert props["annotated_str"] == {
        "type": "integer",
        "description": "Inline string description",
    }

    custom_prefix = "https://a2ui.org/specification/v0_9/common_types.json#/$defs/"
    custom_schema = meta.to_json_schema(ref_prefix=custom_prefix)
    assert (
        custom_schema["properties"]["dynamic_title"]["$ref"]
        == f"{custom_prefix}DynamicString"
    )


def test_v1_0_canonical_protocol_types_and_pep604_unions_schema():
    # Verify a local alias named 'name' does not collide with @macro's own locals
    name = builder_v1_0.DynamicString

    @macro
    def ComplexCardV10(
        title: str,
        dynamic_title: name,
        optional_title: builder_v1_0.DynamicString | None,
        metric: builder_v1_0.DynamicNumber,
        is_active: builder_v1_0.DynamicBoolean,
        tags: builder_v1_0.DynamicStringList,
        anything: builder_v1_0.DynamicValue,
        on_click: builder_v1_0.Action | None,
        checks: Sequence[builder_v1_0.CheckRule],
        accessibility: builder_v1_0.AccessibilityAttributes,
        footer: builder_v1_0.Child,
        items: builder_v1_0.ChildList,
        fn_call: builder_v1_0.FunctionCall,
        binding: builder_v1_0.DataBinding,
    ) -> builder_v1_0.Card:
        """v1.0 card testing protocol common types and PEP 604 unions."""
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    meta = ComplexCardV10.__a2ui_macro__
    assert meta.is_v1_0 is True
    props = meta.to_json_schema()["properties"]

    assert props["title"]["type"] == "string"
    assert props["dynamic_title"]["$ref"] == "common_types.json#/$defs/DynamicString"
    assert props["optional_title"]["$ref"] == "common_types.json#/$defs/DynamicString"
    assert props["metric"]["$ref"] == "common_types.json#/$defs/DynamicNumber"
    assert props["is_active"]["$ref"] == "common_types.json#/$defs/DynamicBoolean"
    assert props["tags"]["$ref"] == "common_types.json#/$defs/DynamicStringList"
    assert props["anything"]["$ref"] == "common_types.json#/$defs/DynamicValue"
    assert props["on_click"]["$ref"] == "common_types.json#/$defs/Action"
    assert props["checks"] == {
        "type": "array",
        "items": {"$ref": "common_types.json#/$defs/CheckRule"},
    }
    assert (
        props["accessibility"]["$ref"]
        == "common_types.json#/$defs/AccessibilityAttributes"
    )
    assert props["footer"]["$ref"] == "common_types.json#/$defs/Child"
    assert props["items"]["$ref"] == "common_types.json#/$defs/ChildList"
    assert props["fn_call"]["$ref"] == "common_types.json#/$defs/FunctionCall"
    assert props["binding"]["$ref"] == "common_types.json#/$defs/DataBinding"


@pytest.mark.asyncio
async def test_macro_component_subclass_and_direct_processor_coercion():
    @macro
    def CardWrapper(
        header: Optional[Row],
        card: Card,
        cards: Sequence[Card],
    ) -> Column:
        children: list[ComponentBuilderNode] = []
        if header:
            children.append(header)
        children.append(card)
        children.extend(cards)
        return Column(children=children)

    expander = MacroExpander([CardWrapper])
    expanded = await expander.processor.expand(
        "CardWrapper",
        {
            "header": "header_row_id",
            "card": "main_card_id",
            "cards": ["card_sub_1", "card_sub_2"],
        },
        instance_id="wrapper_root",
    )

    col = [c for c in expanded if c["component"] == "Column"][0]
    assert col["id"] == "wrapper_root"
    assert col["children"] == [
        "header_row_id",
        "main_card_id",
        "card_sub_1",
        "card_sub_2",
    ]


@pytest.mark.asyncio
async def test_direct_processor_type_errors_and_untyped_passthrough():
    @macro
    def StrictPanel(
        in_stock: bool,
        tags: list[str],
        seq_children: Sequence[builder_v1_0.Child],
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Row(
                children=list(seq_children)
                + [builder_v1_0.Text(text="Buy" if in_stock else "Out")]
            )
        )

    exp = MacroExpander([StrictPanel])
    with pytest.raises(TypeError, match="in_stock"):
        await exp.processor.expand(
            "StrictPanel",
            {
                "in_stock": {"@path": "/stock"},
                "tags": ["sale"],
                "seq_children": ["c1"],
            },
            instance_id="s1",
        )
    with pytest.raises(TypeError, match="tags"):
        await exp.processor.expand(
            "StrictPanel",
            {
                "in_stock": True,
                "tags": {"@path": "/tags"},
                "seq_children": ["c1"],
            },
            instance_id="s2",
        )
    # Plain Sequence[Child] (unlike ChildList) rejects DynamicChildList dicts
    with pytest.raises(TypeError, match="seq_children"):
        await exp.processor.expand(
            "StrictPanel",
            {
                "in_stock": True,
                "tags": ["sale"],
                "seq_children": {"path": "/items", "componentId": "tmpl"},
            },
            instance_id="s3",
        )
    with pytest.raises(TypeError, match="weight"):
        await exp.processor.expand(
            "StrictPanel",
            {
                "in_stock": True,
                "tags": ["sale"],
                "seq_children": ["c1"],
                "weight": 2.0,
            },
            instance_id="s4",
        )

    # Untyped parameter passes raw v1.0 binding dict through to the builder node
    @macro
    def UnannotatedV10Text(content):
        return builder_v1_0.Text(text=content)

    unann_out = await MacroExpander([UnannotatedV10Text]).processor.expand(
        "UnannotatedV10Text",
        {"content": {"@path": "/headline"}},
        instance_id="u1",
    )
    assert unann_out[0]["text"] == {"@path": "/headline"}


def test_macro_catalog_pruning_and_ref_localization():
    @macro
    def MiniBadge(label: DynamicString) -> Card:
        return Card(child=Text(text=label))

    v09_prefix = "https://a2ui.org/specification/v0_9/common_types.json#/$defs/"
    base_cat = make_test_catalog({
        "Button": {"type": "object", "properties": {"variant": {"type": "string"}}},
        "Card": {"type": "object", "properties": {"child": {"type": "string"}}},
        "Text": {
            "type": "object",
            "properties": {"text": {"$ref": f"{v09_prefix}DynamicString"}},
        },
    })
    base_schema = copy.deepcopy(base_cat.validation_schema)

    expander = MacroExpander([MiniBadge])
    inference_cat = expander.transform_to_inference_catalog(base_cat)
    assert (
        inference_cat.validation_schema["components"]["MiniBadge"]["properties"][
            "label"
        ]["$ref"]
        == "#/$defs/DynamicString"
    )
    assert base_cat.validation_schema == base_schema

    pruned_cat = ComponentPruningTransformer(["MiniBadge", "Text"]).transform(
        inference_cat
    )
    schema = pruned_cat.validation_schema
    assert set(schema["components"]) == {"MiniBadge", "Text"}
    assert {ref["$ref"] for ref in schema["$defs"]["anyComponent"]["oneOf"]} == {
        "#/components/MiniBadge",
        "#/components/Text",
    }


@pytest.mark.asyncio
async def test_envelope_inputs_not_mutated_and_failure_logs_error(caplog):
    @macro
    def FailingMacro(bad_arg: str) -> Card:
        raise RuntimeError("Something exploded inside macro expansion")

    fail_msg = UpdateComponentsMessage(
        version="v0.9.1",
        updateComponents=UpdateComponents(
            surfaceId="main",
            components=[{"component": "FailingMacro", "id": "fail_1", "bad_arg": "x"}],
        ),
    )
    # Default on_error="raise" surfaces expansion failures
    with pytest.raises(A2uiValidationError, match="Something exploded"):
        await MacroExpander([FailingMacro]).transform_to_transport([fail_msg])

    with caplog.at_level(logging.ERROR):
        result = await MacroExpander(
            [FailingMacro], on_error="passthrough"
        ).transform_to_transport([fail_msg])
    assert result[0].update_components.components[0]["component"] == "FailingMacro"
    assert any(
        "Failed to expand macro 'FailingMacro'" in rec.message for rec in caplog.records
    )

    @macro
    def StatusBadge(status: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=status),
            accessibility=builder_v1_0.AccessibilityAttributes(description="Default"),
            extensions={"macroMeta": {"source": "StatusBadge"}},
        )

    a11y_input = {"label": "Server status badge"}
    meta_input = {"extensions": {"telemetry": {"traceId": "t1"}}}
    expander = MacroExpander([StatusBadge])
    # Calling to_catalog() must not disable macro expansion on basic catalog surfaces
    _ = expander.to_catalog()
    _ = await expander.transform_to_transport([
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="main",
                components=[{
                    "component": "StatusBadge",
                    "id": "b1",
                    "status": "ok",
                    "@accessibility": a11y_input,
                    "@metadata": meta_input,
                }],
            ),
        )
    ])
    assert a11y_input == {"label": "Server status badge"}
    assert meta_input == {"extensions": {"telemetry": {"traceId": "t1"}}}


def _v10_update(components: list[dict[str, Any]]) -> UpdateComponentsMessageV10:
    return UpdateComponentsMessageV10(
        version="1.0",
        updateComponents=UpdateComponentsV10(surfaceId="main", components=components),
    )


_CHECK_RULE_V10 = {"condition": {"@path": "/form/valid"}, "message": "Invalid"}


@pytest.mark.asyncio
async def test_v10_envelope_fields_merge_onto_expanded_root_as_at_keys():
    @macro
    def StatusBadge(status: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=status),
            accessibility=builder_v1_0.AccessibilityAttributes(description="Default"),
            extensions={"macroMeta": {"source": "StatusBadge"}},
        )

    expected_a11y = {"description": "Default", "label": "Server status badge"}
    expected_meta = {
        "extensions": {
            "macroMeta": {"source": "StatusBadge"},
            "telemetry": {"traceId": "t1"},
        }
    }
    envelope_inputs = {
        "accessibility": {"label": "Server status badge"},
        "metadata": {"extensions": {"telemetry": {"traceId": "t1"}}},
        "checks": [_CHECK_RULE_V10],
    }
    expander = MacroExpander([StatusBadge], on_error="raise")

    # The `@` keys and the legacy bare keys both lower to `@` keys on the root.
    for prefix in ("@", ""):
        out = await expander.transform_to_transport([
            _v10_update([{
                "component": "StatusBadge",
                "id": "b1",
                "status": "ok",
                **{f"{prefix}{k}": v for k, v in envelope_inputs.items()},
            }])
        ])
        by_id = {c["id"]: c for c in out[0].update_components.components}
        root = by_id["b1"]
        assert root["component"] == "Card"
        assert root["@accessibility"] == expected_a11y
        assert root["@metadata"] == expected_meta
        assert root["@checks"] == [_CHECK_RULE_V10]
        assert not {"accessibility", "metadata", "checks", "catalogId"} & root.keys()

    # The `@` key wins over a legacy bare key on the same instance.
    out = await expander.transform_to_transport([
        _v10_update([{
            "component": "StatusBadge",
            "id": "b2",
            "status": "ok",
            "@accessibility": {"label": "New"},
            "accessibility": {"label": "Legacy"},
        }])
    ])
    root = {c["id"]: c for c in out[0].update_components.components}["b2"]
    assert root["@accessibility"] == {"description": "Default", "label": "New"}
    assert "accessibility" not in root


@pytest.mark.asyncio
async def test_v10_declared_bare_param_is_not_an_envelope_field():
    @macro
    def Tagged(text: str, metadata: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"{text}:{metadata}")

    out = await MacroExpander([Tagged], on_error="raise").transform_to_transport([
        _v10_update([{
            "component": "Tagged",
            "id": "t1",
            "text": "hi",
            "metadata": "m1",
            "@metadata": {"extensions": {"trace": {"id": "x"}}},
        }])
    ])
    (root,) = out[0].update_components.components
    assert root["text"] == "hi:m1"
    assert root["@metadata"] == {"extensions": {"trace": {"id": "x"}}}
    assert "metadata" not in root


@pytest.mark.asyncio
async def test_v10_macro_catalog_id_dual_read_and_primitive_stamping():
    basic_cid = BasicCatalog("1.0").catalog_id
    brand_cid = "https://example.com/brand.json"

    @macro
    def BrandBadge(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    expander = MacroExpander(
        [BrandBadge],
        catalog_id=brand_cid,
        on_error="raise",
    )
    for cid_key in ("@catalogId", "catalogId"):
        out = await expander.transform_to_transport([
            _v10_update([{
                "id": "b1",
                "component": "BrandBadge",
                cid_key: brand_cid,
                "label": "Hi",
            }])
        ])
        comps = out[0].update_components.components
        assert [c["component"] for c in comps] == ["Text", "Card"]
        for comp in comps:
            assert comp["@catalogId"] == basic_cid
            assert "catalogId" not in comp

    # A legacy bare catalogId does not override the `@catalogId` scope.
    out = await expander.transform_to_transport([
        _v10_update([{
            "id": "b2",
            "component": "BrandBadge",
            "@catalogId": "https://example.com/other.json",
            "catalogId": brand_cid,
            "label": "Hi",
        }])
    ])
    assert out[0].update_components.components[0]["component"] == "BrandBadge"


@pytest.mark.asyncio
async def test_v09_envelope_fields_stay_bare_on_expanded_root():
    @macro
    def Panel(title: str) -> Card:
        return Card(child=Text(text=title))

    check_rule = {"condition": True, "message": "Required"}
    out = await MacroExpander([Panel], on_error="raise").transform_to_transport([
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="main",
                components=[{
                    "component": "Panel",
                    "id": "p1",
                    "title": "Hello",
                    "accessibility": {"label": "Panel"},
                    "checks": [check_rule],
                    "metadata": {"extensions": {"x": {}}},
                }],
            ),
        )
    ])
    root = {c["id"]: c for c in out[0].update_components.components}["p1"]
    assert root["component"] == "Card"
    assert root["accessibility"] == {"label": "Panel"}
    assert root["checks"] == [check_rule]
    assert "metadata" not in root
    assert not {k for k in root if k.startswith("@")}


@pytest.mark.asyncio
async def test_scoped_logging_and_stateless_immutability(caplog):
    brand_cid = "https://example.com/brand_macros.json"

    @macro
    def BrandBadge(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    scoped_expander = MacroExpander([BrandBadge], catalog_id=brand_cid)
    standalone_msg = UpdateComponentsMessageV10(
        version="1.0",
        updateComponents=UpdateComponentsV10(
            surfaceId="untracked_surface",
            components=[
                {
                    "id": "b_untracked",
                    "component": "BrandBadge",
                    "label": "Skipped",
                },
                {
                    "id": "empty_cid",
                    "component": "BrandBadge",
                    "@catalogId": "",
                    "label": "Empty",
                },
                {
                    "id": "int_cid",
                    "component": "BrandBadge",
                    "@catalogId": 123,
                    "label": "Int",
                },
            ],
        ),
    )
    caplog.clear()
    with caplog.at_level(logging.DEBUG):
        out = await scoped_expander.transform_to_transport([standalone_msg])
    assert len(out[0].update_components.components) == 3
    warning_msgs = [r.message for r in caplog.records if r.levelno == logging.WARNING]
    debug_msgs = [r.message for r in caplog.records if r.levelno == logging.DEBUG]
    assert any("empty_cid" in m and "invalid catalogId ''" in m for m in warning_msgs)
    assert any("int_cid" in m and "invalid catalogId 123" in m for m in warning_msgs)
    assert not any("b_untracked" in m for m in warning_msgs)
    assert any("b_untracked" in m and "untracked_surface" in m for m in debug_msgs)

    # Stateless expander retains no per-surface state across calls
    first = await scoped_expander.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(surfaceId="main", catalogId=brand_cid),
        ),
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="main",
                components=[{"id": "root", "component": "BrandBadge", "label": "Ok"}],
            ),
        ),
    ])
    assert first[0].create_surface.catalog_id is None
    assert [c["component"] for c in first[1].update_components.components] == [
        "Text",
        "Card",
    ]
    # A subsequent standalone update without createSurface or @catalogId is skipped on a scoped expander
    second = await scoped_expander.transform_to_transport([
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="main",
                components=[{"id": "root", "component": "BrandBadge", "label": "Next"}],
            ),
        )
    ])
    assert second[0].update_components.components[0]["component"] == "BrandBadge"


@pytest.mark.asyncio
async def test_v09_deferred_nested_and_cyclic_component_nodes():
    class InnerBadgeNode(ComponentBuilderNode):
        component: Literal["InnerBadge"] = "InnerBadge"
        label: str

    @macro
    def InnerBadge(label: str) -> Text:
        return Text(text=f"Badge: {label}")

    @macro
    def OuterPanel(title: str) -> Card:
        return Card(
            child=Column(children=[Text(text=title), InnerBadgeNode(label=title)])
        )

    lowered = await MacroExpander([InnerBadge, OuterPanel]).transform_to_transport([
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="main",
                components=[{"component": "OuterPanel", "id": "p1", "title": "Prod"}],
            ),
        )
    ])
    comps = lowered[0].update_components.components
    assert [c["component"] for c in comps] == ["Text", "Text", "Column", "Card"]

    class DeferredCycleNode(ComponentBuilderNode):
        component: Literal["DeferredCycle"] = "DeferredCycle"
        label: str

    @macro
    def DeferredCycle(label: str) -> Card:
        return Card(child=DeferredCycleNode(label=label))

    with pytest.raises(A2uiRecursionError):
        await MacroExpander([DeferredCycle]).transform_to_transport([
            UpdateComponentsMessage(
                version="v0.9.1",
                updateComponents=UpdateComponents(
                    surfaceId="main",
                    components=[{
                        "id": "root",
                        "component": "DeferredCycle",
                        "label": "loop",
                    }],
                ),
            )
        ])


def _define_macro_with_unresolved_hint() -> Any:
    """Module-level helper whose string annotation must not resolve from caller locals."""

    @macro
    def UnresolvedHintCard(x: "CallerFrameShadowType") -> builder_v1_0.Card:  # noqa: F821
        return builder_v1_0.Card(child=builder_v1_0.Text(text=str(x)))

    return UnresolvedHintCard


@pytest.mark.asyncio
async def test_python_version_detection_mixing_and_decorator_name_validation(caplog):
    with pytest.raises(A2uiValidationError, match="mixes A2UI v0.9 and v1.0"):

        @macro
        def MixedSignature(on_click: Action) -> builder_v1_0.Card:
            return builder_v1_0.Card(child=builder_v1_0.Text(text="x"))

    @macro
    def MixedAnnotationAndBody(label: str) -> Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))  # type: ignore[return-value]

    with pytest.raises(
        A2uiValidationError, match="returned v1.0 builder nodes, expected v0.9"
    ):
        await MacroExpander([MixedAnnotationAndBody]).processor.expand(
            "MixedAnnotationAndBody", {"label": "hi"}, instance_id="m1"
        )

    @macro
    def MixedSubtree(label: str):
        return builder_v1_0.Card(child=Text(text=label))

    with pytest.raises(A2uiValidationError, match="returned mixed A2UI v0.9 and v1.0"):
        await MacroExpander([MixedSubtree]).processor.expand(
            "MixedSubtree", {"label": "hi"}, instance_id="m2"
        )

    @macro
    def V09Only(label: str) -> Card:
        return Card(child=Text(text=label))

    @macro
    def V10Only(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    with pytest.raises(A2uiValidationError, match="cannot mix"):
        MacroExpander([V09Only, V10Only])

    with pytest.raises(A2uiValidationError, match="cannot mix"):
        MacroExpander([V09Only], protocol_version="1.0")

    class CustomV10Card(builder_v1_0.ComponentBuilderNode):
        component: Literal["CustomV10Card"] = "CustomV10Card"
        label: str

    class CustomV09Card(ComponentBuilderNode):
        component: Literal["CustomV09Card"] = "CustomV09Card"
        label: str

    @macro
    def SubclassV10Macro(label: str) -> CustomV10Card:
        return CustomV10Card(label=label)

    @macro
    def SubclassV09Macro(label: str) -> CustomV09Card:
        return CustomV09Card(label=label)

    assert SubclassV10Macro.__a2ui_macro__.target_version == "1.0"
    assert MacroExpander([SubclassV10Macro]).to_catalog().protocol_version == "1.0"
    assert SubclassV09Macro.__a2ui_macro__.target_version == "0.9"
    assert MacroExpander([SubclassV09Macro]).to_catalog().protocol_version == "0.9.1"

    def _build_v10_helper(content):
        return builder_v1_0.Card(child=builder_v1_0.Text(text=content))

    @macro
    def DelegatingV10Macro(content):
        return _build_v10_helper(content)

    assert DelegatingV10Macro.__a2ui_macro__.target_version is None
    delegating_exp = MacroExpander([DelegatingV10Macro], protocol_version="1.0")
    assert delegating_exp.to_catalog().protocol_version == "1.0"
    delegating_out = await delegating_exp.processor.expand(
        "DelegatingV10Macro",
        {"content": {"@path": "/delegated"}},
        instance_id="d1",
    )
    assert delegating_out[0]["text"] == {"@path": "/delegated"}

    v10_base = Catalog.from_json(
        catalog_schema=BasicCatalog("1.0").validation_schema,
        protocol_version="1.0",
        catalog_id=BasicCatalog("1.0").catalog_id,
    )
    assert (
        MacroExpander([DelegatingV10Macro])
        .transform_catalogs([v10_base])[-1]
        .protocol_version
        == "1.0"
    )

    # Decorator-time validation for v1.0 macros and export-time validation for untyped macros
    with pytest.raises(A2uiValidationError, match="reserved"):

        @macro
        def Surface(title: str) -> builder_v1_0.Card:
            return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    with pytest.raises(A2uiValidationError, match="reserved"):

        @macro(name="Ｓurface")
        def FullwidthSurface(title: str) -> builder_v1_0.Card:
            return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    with pytest.raises(A2uiValidationError, match="valid Unicode identifier"):

        @macro(name="123-invalid!")
        def InvalidMacro(title: str) -> builder_v1_0.Card:
            return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    @macro(name="Surface")
    def NeutralSurface(title: str):
        return title

    with pytest.raises(A2uiValidationError, match="reserved"):
        MacroExpander([NeutralSurface], protocol_version="1.0")
    with pytest.raises(A2uiValidationError, match="reserved"):
        MacroExpander([NeutralSurface]).transform_catalogs([v10_base])

    # Caller frame variable must not leak into enclosing @macro annotation resolution
    CallerFrameShadowType = int  # noqa: F841
    with caplog.at_level(logging.WARNING):
        unresolved_macro = _define_macro_with_unresolved_hint()
    assert unresolved_macro.__a2ui_macro__.parameters["x"].type_hint is Any
    assert (
        "Could not resolve type annotations for macro 'UnresolvedHintCard'"
        in caplog.text
    )


@pytest.mark.asyncio
async def test_macro_parser_parse_response():
    """Verifies ExpressFormat v0.9.1 parsing and macro lowering end-to-end."""

    @macro
    def UserInfoCard(name: str, role: str = "Engineer") -> Card:
        return Card(
            child=Column(
                children=[
                    Text(text=name, variant="h3"),
                    Text(text=role, variant="caption"),
                ]
            )
        )

    expander = MacroExpander([UserInfoCard])
    inference_cat = expander.transform_to_inference_catalog(BasicCatalog("0.9.1"))
    fmt = ExpressFormat(
        catalogs=[inference_cat], surface_id="test_surf", version="v0.9.1"
    )

    llm_output = (
        "Here is the requested user profile card:\n"
        "<a2ui>\n"
        'root = UserInfoCard(name="Alice Smith", role="Tech Lead")\n'
        "</a2ui>\n"
        "Let me know if you need any adjustments."
    )

    parts = fmt.create_parser().parse_response(llm_output)
    assert len(parts) == 3
    assert "Here is the requested user profile card:" in parts[0].text
    assert parts[1].a2ui is not None
    assert "Let me know if you need any adjustments." in parts[2].text

    lowered_messages = await expander.transform_to_transport(parts[1].a2ui)
    components = [
        c
        for msg in lowered_messages
        if isinstance(msg, UpdateComponentsMessage)
        for c in msg.update_components.components
    ]
    comp_names = [c["component"] for c in components]
    assert "UserInfoCard" not in comp_names
    assert "Card" in comp_names
    assert "Text" in comp_names
    text_contents = [c.get("text") for c in components if c["component"] == "Text"]
    assert "Alice Smith" in text_contents
    assert "Tech Lead" in text_contents


@pytest.mark.asyncio
async def test_v1_0_express_format_end_to_end_with_macros():
    @macro
    def HeroBanner(
        headline: builder_v1_0.DynamicString,
        cta_label: str,
        on_cta: builder_v1_0.Action,
    ) -> builder_v1_0.Card:
        """Hero banner with dynamic headline and CTA button."""
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=headline, variant="body"),
                    builder_v1_0.Button(
                        child=builder_v1_0.Text(text=cta_label),
                        action=on_cta,
                        variant="primary",
                    ),
                ]
            )
        )

    base_cat = Catalog.from_json(
        catalog_schema=BasicCatalog("1.0").validation_schema,
        protocol_version="1.0",
        catalog_id=BasicCatalog("1.0").catalog_id,
    )
    expander = MacroExpander([HeroBanner])
    inf_cats = expander.transform_catalogs([base_cat])
    assert inf_cats[-1].protocol_version == "1.0"

    fmt = ExpressFormat(
        catalogs=inf_cats,
        surface_id="main",
        version="1.0",
    )
    llm_output = (
        "<a2ui>\n"
        "root = HeroBanner(\n"
        "  headline=$/hero/headline,\n"
        '  cta_label="Launch",\n'
        '  on_cta={event: {name: "launch_clicked", userMessage: "Launch now"}}\n'
        ")\n"
        "</a2ui>"
    )
    parts = fmt.create_parser().parse_response(llm_output)
    raw_msgs = parts[0].a2ui
    assert raw_msgs is not None

    lowered = await expander.transform_to_transport(raw_msgs)
    create_msgs = [m for m in lowered if isinstance(m, CreateSurfaceMessageV10)]
    assert len(create_msgs) == 1
    comps = create_msgs[0].create_surface.components
    assert comps is not None
    comp_types = [c["component"] for c in comps]
    assert "HeroBanner" not in comp_types
    assert comp_types == ["Text", "Text", "Button", "Column", "Card"]
    assert comps[-1]["id"] == "root"

    btn = [c for c in comps if c["component"] == "Button"][0]
    assert btn["action"] == {
        "event": {
            "name": "launch_clicked",
            "userMessage": "Launch now",
        }
    }


@pytest.mark.asyncio
async def test_v1_0_mixable_catalogs_foo_bar_baz_macro_with_express():
    foo_cid = "https://example.com/catalogs/foo/v1/catalog.json"
    bar_cid = "https://example.com/catalogs/bar/v1/catalog.json"
    common_ref = "https://a2ui.org/specification/v1_0/json/common_types.json#/$defs/"

    foo_catalog = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": foo_cid,
            "components": {
                "FooPanel": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "FooPanel"},
                        "id": {"type": "string"},
                        "children": {"$ref": f"{common_ref}ChildList"},
                    },
                    "required": ["component", "id", "children"],
                },
                "FooHeader": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "FooHeader"},
                        "id": {"type": "string"},
                        "title": {"$ref": f"{common_ref}DynamicString"},
                    },
                    "required": ["component", "id", "title"],
                },
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [
                        {"$ref": "#/components/FooPanel"},
                        {"$ref": "#/components/FooHeader"},
                    ],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=foo_cid,
    )

    bar_catalog = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": bar_cid,
            "components": {
                "BarBadge": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "BarBadge"},
                        "id": {"type": "string"},
                        "tag": {"type": "string"},
                    },
                    "required": ["component", "id", "tag"],
                },
                "BarAction": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "BarAction"},
                        "id": {"type": "string"},
                        "label": {"type": "string"},
                        "action": {"$ref": f"{common_ref}Action"},
                    },
                    "required": ["component", "id", "label", "action"],
                },
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [
                        {"$ref": "#/components/BarBadge"},
                        {"$ref": "#/components/BarAction"},
                    ],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=bar_cid,
    )

    class FooPanel(builder_v1_0.ComponentBuilderNode):
        component: Literal["FooPanel"] = "FooPanel"
        catalog_id: str | None = foo_cid
        children: builder_v1_0.ChildList

    class FooHeader(builder_v1_0.ComponentBuilderNode):
        component: Literal["FooHeader"] = "FooHeader"
        catalog_id: str | None = foo_cid
        title: builder_v1_0.DynamicString

    class BarAction(builder_v1_0.ComponentBuilderNode):
        component: Literal["BarAction"] = "BarAction"
        catalog_id: str | None = bar_cid
        label: str
        action: builder_v1_0.Action

    @macro
    def BazMacro(
        title: builder_v1_0.DynamicString,
        cta_label: str,
        on_cta: builder_v1_0.Action,
    ) -> FooPanel:
        """Composite card combining FooCatalog layout/header with BarCatalog action."""
        return FooPanel(
            children=[
                FooHeader(title=title),
                BarAction(label=cta_label, action=on_cta),
            ]
        )

    expander = MacroExpander([BazMacro])
    macro_catalog = expander.to_catalog()
    assert macro_catalog.protocol_version == "1.0"

    fmt = ExpressFormat(
        catalogs=[foo_catalog, bar_catalog, macro_catalog],
        surface_id="main",
    )
    assert "BazMacro" in fmt.prompt_generator.generate()

    llm_output = (
        "<a2ui>\n"
        'surface("main")\n'
        'top_header = FooHeader("Overview")\n'
        'status_badge = BarBadge("LIVE")\n'
        "summary_card = BazMacro(\n"
        "  title=$/release/headline,\n"
        '  cta_label="Deploy",\n'
        '  on_cta={event: {name: "deploy_clicked", userMessage: "Deploy release"}}\n'
        ")\n"
        "root = FooPanel([top_header, status_badge, summary_card])\n"
        "</a2ui>"
    )
    parts = fmt.create_parser().parse_response(llm_output)
    raw_msgs = parts[0].a2ui
    assert raw_msgs is not None

    lowered = await expander.transform_to_transport(raw_msgs)
    create_msgs = [m for m in lowered if isinstance(m, CreateSurfaceMessageV10)]
    assert len(create_msgs) == 1
    assert create_msgs[0].create_surface.catalog_id is None

    comps = create_msgs[0].create_surface.components
    assert comps is not None
    by_id = {c["id"]: c for c in comps}

    assert "BazMacro" not in {c["component"] for c in comps}
    for comp in comps:
        assert "@catalogId" in comp
        assert comp["@catalogId"] != macro_catalog.catalog_id

    assert by_id["top_header"]["@catalogId"] == foo_cid
    assert by_id["status_badge"]["@catalogId"] == bar_cid
    assert by_id["root"]["@catalogId"] == foo_cid
    assert by_id["summary_card"]["component"] == "FooPanel"
    assert by_id["summary_card"]["@catalogId"] == foo_cid
    assert by_id["summary_card__fooheader_1"]["@catalogId"] == foo_cid
    assert by_id["summary_card__fooheader_1"]["title"] == {"@path": "/release/headline"}
    assert by_id["summary_card__baraction_1"]["@catalogId"] == bar_cid
    assert by_id["summary_card__baraction_1"]["action"] == {
        "event": {
            "name": "deploy_clicked",
            "userMessage": "Deploy release",
        }
    }

    mp = MessageProcessor(
        [foo_catalog, bar_catalog],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered]
    )


@pytest.mark.asyncio
async def test_v1_0_transform_catalogs_and_sidecar_basic_catalog_end_to_end():
    """Verifies sidecar macros mixing BasicCatalog('1.0') and custom catalogs lower cleanly for MessageProcessor."""
    basic_cat = BasicCatalog("1.0")
    foo_cid = "https://example.com/catalogs/foo/v1/catalog.json"
    common_ref = "https://a2ui.org/specification/v1_0/json/common_types.json#/$defs/"

    foo_catalog = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": foo_cid,
            "components": {
                "FooBanner": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "FooBanner"},
                        "id": {"type": "string"},
                        "headline": {"$ref": f"{common_ref}DynamicString"},
                    },
                    "required": ["component", "id", "headline"],
                },
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [{"$ref": "#/components/FooBanner"}],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=foo_cid,
    )

    class FooCatalogNode(builder_v1_0.ComponentBuilderNode, catalog_id=foo_cid):
        pass

    class FooBanner(FooCatalogNode):
        component: Literal["FooBanner"] = "FooBanner"
        headline: builder_v1_0.DynamicString

    @macro
    def ProductCard(
        title: builder_v1_0.DynamicString,
        price: str,
        on_buy: builder_v1_0.Action,
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    FooBanner(headline=title),
                    builder_v1_0.Text(text=price, variant="caption"),
                    builder_v1_0.Button(
                        child=builder_v1_0.Text(text="Buy"),
                        action=on_buy,
                        variant="primary",
                    ),
                ]
            )
        )

    # 1. Recommended transform_catalogs([basic_cat, foo_catalog]) setup
    expander = MacroExpander([ProductCard])
    inf_catalogs = expander.transform_catalogs([basic_cat, foo_catalog])
    assert len(inf_catalogs) == 3
    fmt = ExpressFormat(catalogs=inf_catalogs, surface_id="shop")

    llm_output = (
        "<a2ui>\n"
        'surface("shop")\n'
        "item_card = ProductCard(\n"
        "  title=$/product/name,\n"
        '  price="$49",\n'
        '  on_buy={event: {name: "buy_clicked", userMessage: "Buy item"}}\n'
        ")\n"
        "root = Column([item_card])\n"
        "</a2ui>"
    )
    parts = fmt.create_parser().parse_response(llm_output)
    lowered = await expander.transform_to_transport(parts[0].a2ui)

    mp = MessageProcessor(
        [basic_cat, foo_catalog],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered]
    )

    # 2. Pure basic-catalog + sidecar macro catalog setup ([basic_cat, expander.to_catalog()])
    @macro
    def SimpleNotice(msg: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=msg))

    basic_expander = MacroExpander([SimpleNotice])
    sidecar_fmt = ExpressFormat(
        catalogs=[basic_cat, basic_expander.to_catalog()],
        surface_id="notice_surf",
    )
    sidecar_parts = sidecar_fmt.create_parser().parse_response(
        '<a2ui>\nroot = SimpleNotice(msg="Ready")\n</a2ui>'
    )
    sidecar_lowered = await basic_expander.transform_to_transport(sidecar_parts[0].a2ui)
    mp_basic = MessageProcessor(
        [basic_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp_basic.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in sidecar_lowered]
    )


@pytest.mark.asyncio
async def test_v1_0_catalog_submodels_and_noncanonical_unions_with_express():
    """Verifies TabItem, ChoicePickerOption, IconNameSvgPath, ActionEvent, and unions synthesize schemas and coerce nested wire payloads."""

    @macro
    def TabbedSelector(
        tabs: Sequence[builder_v1_0.TabItem],
        options: Sequence[builder_v1_0.ChoicePickerOption],
        icon: builder_v1_0.IconName | builder_v1_0.IconNameSvgPath,
        evt: builder_v1_0.ActionEvent,
        size: Literal["sm", "lg"] | builder_v1_0.DataBinding,
        counts: Sequence[int] | builder_v1_0.DataBinding,
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Icon(name=icon),
                    builder_v1_0.Tabs(tabs=tabs),
                    builder_v1_0.ChoicePicker(
                        options=options,
                        value=["opt_a"],
                    ),
                    builder_v1_0.Button(
                        child=builder_v1_0.Text(text=f"Run ({size}, {counts})"),
                        action=builder_v1_0.Action(event=evt),
                    ),
                ]
            )
        )

    basic_cat = BasicCatalog("1.0")
    expander = MacroExpander([TabbedSelector])
    inf_catalogs = expander.transform_catalogs([basic_cat])
    macro_schema = inf_catalogs[-1].to_json()["components"]["TabbedSelector"]
    props = macro_schema["properties"]

    # Sub-model schemas and non-canonical union oneOf schemas
    assert props["tabs"]["type"] == "array"
    assert props["tabs"]["items"]["properties"]["child"] == {
        "$ref": "common_types.json#/$defs/Child"
    }
    assert props["options"]["type"] == "array"
    assert props["options"]["items"]["properties"]["label"] == {
        "$ref": "common_types.json#/$defs/DynamicString"
    }
    assert "anyOf" in props["icon"]
    assert "anyOf" in props["size"]
    assert "anyOf" in props["counts"]
    assert props["counts"]["anyOf"][0] == {
        "type": "array",
        "items": {"type": "integer"},
    }

    fmt = ExpressFormat(catalogs=inf_catalogs, surface_id="submodels")
    llm_output = (
        '<a2ui>\ntab_body = Text("Overview tab content")\nroot = TabbedSelector(\n '
        ' tabs=[{title: "Overview", child: tab_body}],\n  options=[{label:'
        ' "Option A", value: "opt_a"}],\n  icon={svgPath: "M10 20v-6h4v6h5v-8h3L12'
        ' 3 2 12h3v8z"},\n  evt={name: "confirm", userMessage: "Confirm'
        ' selection"},\n  size=$/ui/size,\n  counts=[1, 2, 3]\n)\n</a2ui>'
    )
    parts = fmt.create_parser().parse_response(llm_output)
    lowered = await expander.transform_to_transport(parts[0].a2ui)

    mp = MessageProcessor(
        [basic_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered]
    )

    # Also verify Direct JSON / wire coercion of nested @path bindings inside sub-models
    direct_lowered = await expander.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(
                surfaceId="submodels_json",
                catalogId=basic_cat.catalog_id,
                components=[
                    {
                        "id": "tab_body",
                        "component": "Text",
                        "text": "Overview tab content",
                    },
                    {
                        "id": "root",
                        "component": "TabbedSelector",
                        "@catalogId": expander.macro_catalog_id,
                        "tabs": [{
                            "title": {"@path": "/tabs/firstTitle"},
                            "child": "tab_body",
                        }],
                        "options": [
                            {"label": {"@path": "/opts/aLabel"}, "value": "opt_a"}
                        ],
                        "icon": {"svgPath": "M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"},
                        "evt": {
                            "name": "confirm",
                            "userMessage": "Confirm selection",
                            "context": {"tab": {"@path": "/tabs/active"}},
                        },
                        "size": {"@path": "/ui/size"},
                        "counts": {"@path": "/ui/counts"},
                    },
                ],
            ),
        )
    ])
    mp_json = MessageProcessor(
        [basic_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp_json.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in direct_lowered]
    )


@pytest.mark.asyncio
async def test_macro_edge_cases_parameters_name_any_dict_and_single_root():
    """Covers declared 'parameters' arg, Any dict preservation, sibling macro non-hijacking, on_error, anyComponent boundaries, and single-root checks."""

    # 1. Macro declaring a parameter literally named 'parameters' (c021)
    @macro
    def QueryCard(parameters: dict[str, Any]) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=f"limit={parameters['limit']}")
        )

    q_out = await MacroExpander([QueryCard]).processor.expand(
        "QueryCard",
        {"parameters": {"limit": 25}},
        instance_id="q1",
    )
    assert q_out[0]["text"] == "limit=25"

    # 2. Untyped / Any dict with 'template' or extra keys stays a plain dict (c022)
    @macro
    def PayloadEcho(config: Any) -> builder_v1_0.Card:
        assert isinstance(config, dict)
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=config.get("template", "other"))
        )

    echo_exp = MacroExpander([PayloadEcho])
    assert (
        await echo_exp.processor.expand(
            "PayloadEcho",
            {"config": {"template": "welcome", "subject": "Hi"}},
            instance_id="e1",
        )
    )[0]["text"] == "welcome"
    assert (
        await echo_exp.processor.expand(
            "PayloadEcho",
            {"config": {"path": "/items", "componentId": "row", "extra": True}},
            instance_id="e2",
        )
    )[0]["text"] == "other"

    # 3. Sibling macro named 'Text' does not hijack builder_v1_0.Text on a defaultless surface (c023)
    basic_cat = BasicCatalog("1.0")
    brand_cid = "https://example.com/brand_macros.json"

    @macro(name="Text")
    def BrandText(text: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=f"[Brand] {text}"))

    @macro
    def BannerMacro(headline: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=headline))

    scoped = MacroExpander(
        [BrandText, BannerMacro],
        catalog_id=brand_cid,
    )
    lowered_defaultless = await scoped.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(surfaceId="s_def"),
        ),
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="s_def",
                components=[{
                    "id": "root",
                    "component": "BannerMacro",
                    "@catalogId": brand_cid,
                    "headline": "Plain text inside BannerMacro",
                }],
            ),
        ),
    ])
    lowered_comps = lowered_defaultless[1].update_components.components
    assert [c["component"] for c in lowered_comps] == ["Text", "Card"]
    assert lowered_comps[0]["text"] == "Plain text inside BannerMacro"

    # 4. on_error validation and raise policy (c025)
    with pytest.raises(ValueError, match="Invalid on_error"):
        MacroExpander([BannerMacro], on_error="ignore")  # type: ignore[arg-type]

    @macro
    def BrokenMultiRoot(label: str):
        return [builder_v1_0.Text(text=label), builder_v1_0.Text(text="two")]

    strict_exp = MacroExpander([BrokenMultiRoot], on_error="raise")
    with pytest.raises(A2uiValidationError, match="single root ComponentBuilderNode"):
        await strict_exp.transform_to_transport([
            UpdateComponentsMessageV10(
                version="1.0",
                updateComponents=UpdateComponentsV10(
                    surfaceId="s1",
                    components=[{
                        "id": "root",
                        "component": "BrokenMultiRoot",
                        "label": "bad",
                    }],
                ),
            )
        ])

    @macro
    def BrokenStrReturn(label: str):
        return label

    with pytest.raises(TypeError, match="must return a ComponentBuilderNode"):
        await MacroExpander([BrokenStrReturn], protocol_version="1.0").processor.expand(
            "BrokenStrReturn", {"label": "oops"}, instance_id="r1"
        )

    # 5. $defs.anyComponent empty-catalog and full-pruning boundary cases (c026)
    empty_v10_cat = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": "https://example.com/empty.json",
            "components": {},
            "$defs": {
                "anyComponent": {"not": {}},
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id="https://example.com/empty.json",
    )
    aug_from_empty = MacroExpander([BannerMacro]).transform_to_inference_catalog(
        empty_v10_cat
    )
    assert aug_from_empty.to_json()["$defs"]["anyComponent"] == {
        "oneOf": [{"$ref": "#/components/BannerMacro"}],
        "discriminator": {"propertyName": "component"},
    }

    pruned_to_empty = MacroExpander(
        [], passthrough_components=[], protocol_version="1.0"
    ).transform_to_inference_catalog(basic_cat)
    assert pruned_to_empty.to_json()["$defs"]["anyComponent"] == {"not": {}}

    # 6. Order-independence of to_catalog() after transform_to_inference_catalog (c019)
    @macro
    def VersionNeutralMacro(content):
        return builder_v1_0.Card(child=builder_v1_0.Text(text=content))

    neutral_exp = MacroExpander([VersionNeutralMacro])
    assert neutral_exp.to_catalog().protocol_version == "0.9.1"
    _ = neutral_exp.transform_to_inference_catalog(basic_cat)
    assert neutral_exp.to_catalog().protocol_version == "0.9.1"


@pytest.mark.asyncio
async def test_v10_unannotated_primitives_across_third_and_macro_default_surfaces():
    basic_cid = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
    brand_cid = "https://example.com/brand.json"
    theme_cid = "https://example.com/theme.json"
    charts_cid = "https://example.com/charts.json"

    basic_cat = Catalog.from_json(
        catalog_schema=BasicCatalog("1.0").validation_schema,
        protocol_version="1.0",
        catalog_id=basic_cid,
    )
    brand_cat = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": brand_cid,
            "components": {
                "BrandBox": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "BrandBox"},
                        "id": {"type": "string"},
                        "child": {
                            "$ref": (
                                "https://a2ui.org/specification/v1_0/json/"
                                "common_types.json#/$defs/Child"
                            )
                        },
                    },
                    "required": ["component", "id", "child"],
                }
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [{"$ref": "#/components/BrandBox"}],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=brand_cid,
    )
    theme_cat = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": theme_cid,
            "components": {
                "ThemeShell": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "ThemeShell"},
                        "id": {"type": "string"},
                        "child": {
                            "$ref": (
                                "https://a2ui.org/specification/v1_0/json/"
                                "common_types.json#/$defs/Child"
                            )
                        },
                    },
                    "required": ["component", "id", "child"],
                }
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [{"$ref": "#/components/ThemeShell"}],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=theme_cid,
    )
    charts_cat = Catalog.from_json(
        catalog_schema={
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "protocolVersion": "1.0",
            "catalogId": charts_cid,
            "components": {
                "SparkChart": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "SparkChart"},
                        "id": {"type": "string"},
                        "series": {"type": "string"},
                    },
                    "required": ["component", "id", "series"],
                }
            },
            "$defs": {
                "anyComponent": {
                    "oneOf": [{"$ref": "#/components/SparkChart"}],
                    "discriminator": {"propertyName": "component"},
                },
                "anyFunction": {"not": {}},
            },
        },
        protocol_version="1.0",
        catalog_id=charts_cid,
    )

    class BrandBox(builder_v1_0.ComponentBuilderNode, catalog_id=brand_cid):
        component: Literal["BrandBox"] = "BrandBox"
        child: builder_v1_0.Child

    brand_macros_cid = "https://example.com/brand_macros.json"

    class InnerBadgeScopedNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["InnerBadgeScoped"] = "InnerBadgeScoped"
        label: str

    @macro(name="Text")
    def BrandText(text: str, variant: str = "body") -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=BrandBox(
                child=builder_v1_0.Text(
                    text=f"[Brand] {text}",
                    variant=variant,  # type: ignore[arg-type]
                )
            )
        )

    @macro
    def InnerBadgeScoped(label: str) -> BrandBox:
        return BrandBox(
            child=builder_v1_0.Text(text=f"Scoped Badge: {label}", variant="caption")
        )

    @macro
    def OuterPanelScoped(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=title, variant="body"),
                    InnerBadgeScopedNode(label=title, catalog_id=brand_macros_cid),
                ]
            )
        )

    @macro
    def UnannotatedBrandCard(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=BrandBox(child=builder_v1_0.Text(text=title)))

    # Sharing a transport catalog ID with a v1.0 MacroExpander is rejected by transform_catalogs
    colliding_exp = MacroExpander([BrandText], catalog_id=brand_cid)
    with pytest.raises(A2uiCatalogError, match="collides with an active transport"):
        colliding_exp.transform_catalogs([basic_cat, brand_cat])

    scoped_exp = MacroExpander(
        [BrandText, InnerBadgeScoped, OuterPanelScoped, UnannotatedBrandCard],
        catalog_id=brand_macros_cid,
        on_error="raise",
    )
    inf_cats = scoped_exp.transform_catalogs([basic_cat, brand_cat, theme_cat])
    assert len(inf_cats) == 4

    mp = MessageProcessor(
        [basic_cat, brand_cat, theme_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )

    # 1. Third-catalog default surface (s_theme): self-stamped primitives do not recurse
    lowered_theme = await scoped_exp.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(surfaceId="s_theme", catalogId=theme_cid),
        ),
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="s_theme",
                components=[{
                    "id": "root",
                    "component": "OuterPanelScoped",
                    "@catalogId": brand_macros_cid,
                    "title": "ThemeTitle",
                }],
            ),
        ),
    ])
    theme_comps = lowered_theme[1].update_components.components
    assert [c["component"] for c in theme_comps] == [
        "Text",
        "Text",
        "BrandBox",
        "Column",
        "Card",
    ]
    assert not any(str(c.get("text", "")).startswith("[Brand]") for c in theme_comps)
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered_theme]
    )

    # 2. Macro-catalog default surface (s_brand): strips createSurface.catalogId and expands cleanly
    lowered_brand = await scoped_exp.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(
                surfaceId="s_brand", catalogId=brand_macros_cid
            ),
        ),
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="s_brand",
                components=[
                    {
                        "id": "root",
                        "component": "Column",
                        "@catalogId": basic_cid,
                        "children": ["t1", "c1"],
                    },
                    {
                        "id": "t1",
                        "component": "Text",
                        "text": "BrandDefault",
                    },
                    {
                        "id": "c1",
                        "component": "UnannotatedBrandCard",
                        "title": "UnannotatedCard",
                    },
                ],
            ),
        ),
    ])
    assert lowered_brand[0].create_surface.catalog_id is None
    brand_by_id = {c["id"]: c for c in lowered_brand[1].update_components.components}
    assert brand_by_id["t1"]["component"] == "Card"
    assert brand_by_id["t1"]["@catalogId"] == basic_cid
    assert brand_by_id["t1__text_1"]["text"] == "[Brand] BrandDefault"
    assert brand_by_id["c1"]["component"] == "Card"
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered_brand]
    )

    # 3. Unscoped sidecar macro catalog on non-basic default surface (s_charts)
    class InnerSidecarNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["InnerSidecar"] = "InnerSidecar"
        label: str

    @macro
    def InnerSidecar(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"Sidecar: {label}")

    @macro
    def OuterSidecar(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=title),
                    InnerSidecarNode(label=title),
                ]
            )
        )

    @macro(name="Text")
    def SidecarText(text: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=f"[Sidecar] {text}"))

    sidecar_exp = MacroExpander(
        [SidecarText, InnerSidecar, OuterSidecar],
        on_error="raise",
    )
    sidecar_inf = sidecar_exp.transform_catalogs([basic_cat, charts_cat])
    assert len(sidecar_inf) == 3

    lowered_charts = await sidecar_exp.transform_to_transport([
        CreateSurfaceMessageV10(
            version="1.0",
            createSurface=CreateSurfaceV10(surfaceId="s_charts", catalogId=charts_cid),
        ),
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="s_charts",
                components=[{
                    "id": "root",
                    "component": "OuterSidecar",
                    "@catalogId": sidecar_exp.macro_catalog_id,
                    "title": "Revenue",
                }],
            ),
        ),
    ])
    charts_comps = lowered_charts[1].update_components.components
    assert [c["component"] for c in charts_comps] == ["Text", "Text", "Column", "Card"]
    assert all(c["@catalogId"] == basic_cid for c in charts_comps)
    mp_charts = MessageProcessor(
        [basic_cat, charts_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp_charts.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered_charts]
    )

    # 4. Bare scoped same-name macro expands cleanly at depth 0
    bare_scoped = MacroExpander([SidecarText], catalog_id=brand_cid, on_error="raise")
    lowered_bare = await bare_scoped.transform_to_transport([
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="s_bare",
                components=[{
                    "id": "root",
                    "component": "Text",
                    "@catalogId": brand_cid,
                    "text": "NoBaseCatalogs",
                }],
            ),
        )
    ])
    assert [c["component"] for c in lowered_bare[0].update_components.components] == [
        "Text",
        "Card",
    ]


@pytest.mark.asyncio
async def test_v10_extensions_schema_and_coercion():
    class ExtSubModel(BaseModel):
        title: str
        ext: builder_v1_0.Extensions | None = None

    @macro
    def ExtCard(
        ext: Annotated[
            builder_v1_0.Extensions | None, Field(description="Optional extension map")
        ] = None,
        nested: ExtSubModel | None = None,
    ) -> builder_v1_0.Card:
        label = "none"
        if ext and "ns" in ext:
            label = str(ext["ns"])
        elif nested and nested.ext and "ns" in nested.ext:
            label = f"{nested.title}:{nested.ext['ns']}"
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=label),
            extensions=ext,
        )

    assert ExtCard.__a2ui_macro__.target_version == "1.0"

    @macro
    def ExtensionsOnlyMacro(ext: builder_v1_0.Extensions):
        return builder_v1_0.Card(child=builder_v1_0.Text(text="ext"), extensions=ext)

    assert ExtensionsOnlyMacro.__a2ui_macro__.target_version == "1.0"
    exp = MacroExpander([ExtCard, ExtensionsOnlyMacro], on_error="raise")
    cat = exp.to_catalog()
    assert cat.protocol_version == "1.0"
    props = cat.to_json()["components"]["ExtCard"]["properties"]
    assert props["ext"] == {
        "$ref": "common_types.json#/$defs/Extensions",
        "description": "Optional extension map",
    }
    assert props["nested"]["properties"]["ext"] == {
        "$ref": "common_types.json#/$defs/Extensions"
    }
    val_props = cat.validation_schema["components"]["ExtCard"]["properties"]
    assert val_props["ext"]["$ref"] == "#/$defs/Extensions"
    assert "Extensions" in cat.validation_schema["$defs"]

    raw_ext = {"ns": {"@path": "/uncoerced_in_extension"}}
    out = await exp.processor.expand(
        "ExtCard",
        {"ext": raw_ext},
        instance_id="e1",
        protocol_version="1.0",
    )
    assert out[-1]["@metadata"]["extensions"] == raw_ext

    out_nested = await exp.processor.expand(
        "ExtCard",
        {"nested": {"title": "Sub", "ext": {"ns": {"flag": True}}}},
        instance_id="e2",
        protocol_version="1.0",
    )
    assert out_nested[0]["text"] == "Sub:{'flag': True}"


@pytest.mark.asyncio
async def test_v10_union_branch_type_error_fallback_and_typed_dict_coercion():
    class ScalarBranch(BaseModel):
        payload: int

    class DictBranch(BaseModel):
        payload: dict[str, builder_v1_0.DynamicString]

    @macro
    def UnionAndDictMacro(
        choice: ScalarBranch | DictBranch,
        fallback_tab: builder_v1_0.TabItem | dict[str, Any],
        slots: dict[str, builder_v1_0.Child],
        labels: dict[str, builder_v1_0.DynamicString],
        actions: Mapping[str, builder_v1_0.Action],
        tabs: dict[str, builder_v1_0.TabItem],
    ) -> builder_v1_0.Card:
        assert isinstance(choice, DictBranch)
        assert isinstance(choice.payload["headline"], builder_v1_0.DataBinding)
        assert isinstance(slots["primary"], builder_v1_0.ComponentRef)
        assert labels["static"] == "Ready"
        assert isinstance(labels["bound"], builder_v1_0.DataBinding)
        assert isinstance(actions["go"], builder_v1_0.Action)
        assert actions["go"].event is not None
        assert actions["go"].event.name == "submit"
        assert isinstance(tabs["main"], builder_v1_0.TabItem)
        assert isinstance(tabs["main"].child, builder_v1_0.ComponentRef)
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    slots["primary"],
                    tabs["main"].child,
                    builder_v1_0.Text(
                        text=choice.payload["headline"],
                    ),
                    builder_v1_0.Text(
                        text=str(type(fallback_tab).__name__),
                    ),
                ]
            )
        )

    exp = MacroExpander([UnionAndDictMacro], on_error="raise")
    cat_props = exp.to_catalog().to_json()["components"]["UnionAndDictMacro"][
        "properties"
    ]
    assert cat_props["actions"] == {
        "type": "object",
        "additionalProperties": {
            "$ref": "common_types.json#/$defs/Action",
        },
    }

    # ScalarBranch.payload raises TypeError on a dict; DictBranch succeeds cleanly
    expanded = await exp.processor.expand(
        "UnionAndDictMacro",
        {
            "choice": {"payload": {"headline": {"@path": "/headline"}}},
            "fallback_tab": {"title": {"not_a_string": 1}, "custom": True},
            "slots": {"primary": "ext_slot_1"},
            "labels": {"static": "Ready", "bound": {"@path": "/status"}},
            "actions": {"go": "submit"},
            "tabs": {"main": {"title": "Overview", "child": "ext_tab_body"}},
        },
        instance_id="u1",
        protocol_version="1.0",
    )
    assert expanded[0]["text"] == {"@path": "/headline"}
    assert expanded[1]["text"] == "dict"

    # Invalid / wrong-version dicts passed to DataBinding, FunctionCall, or DynamicString raise TypeError
    @macro
    def StrictDynamicMacro(
        label: builder_v1_0.DynamicString,
        binding: builder_v1_0.DataBinding | None = None,
        fn_call: builder_v1_0.FunctionCall | None = None,
    ) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    strict_exp = MacroExpander([StrictDynamicMacro], on_error="raise")
    for bad_args in (
        {"label": {"foo": "bar"}},
        {"label": {"path": "/v09_style_binding"}},
        {"label": "ok", "binding": {"path": "/v09_style_binding"}},
        {"label": "ok", "fn_call": {"call": "v09_style_call"}},
    ):
        with pytest.raises(TypeError, match="got dict"):
            await strict_exp.processor.expand(
                "StrictDynamicMacro",
                bad_args,
                instance_id="s1",
                protocol_version="1.0",
            )


@pytest.mark.asyncio
async def test_self_stamping_builder_respects_custom_catalog_id_property():
    """Verifies a v1.0 builder with class catalog_id emits @catalogId alongside a custom catalogId property."""
    custom_cid = "https://example.com/custom_badge_cat.json"

    class CatalogBadge(builder_v1_0.ComponentBuilderNode, catalog_id=custom_cid):
        component: Literal["CatalogBadge"] = "CatalogBadge"
        catalog_id_2: str = Field(alias="catalogId")

    @macro
    def CustomBadgeMacro(val: str) -> CatalogBadge:
        return CatalogBadge(catalogId=val)

    exp = MacroExpander([CustomBadgeMacro], protocol_version="1.0")
    out = await exp.transform_to_transport([
        _v10_update_surface(
            "s1",
            {"id": "b1", "component": "CustomBadgeMacro", "val": "custom-prop-val"},
        )
    ])
    prim = out[0].update_components.components[0]
    assert prim["@catalogId"] == custom_cid
    assert prim["catalogId"] == "custom-prop-val"


@pytest.mark.asyncio
async def test_macro_expander_reserves_existing_sibling_ids():
    """Auto-allocated macro descendants never collide with sibling component IDs in the same message."""
    basic = BasicCatalog("1.0")

    @macro
    def Badge(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    exp = MacroExpander([Badge])

    msg = CreateSurfaceMessageV10.model_validate({
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "components": [
                {
                    "id": "root",
                    "component": "Column",
                    "@catalogId": basic.catalog_id,
                    "children": ["m1", "m1__text_1"],
                },
                {
                    "id": "m1",
                    "component": "Badge",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "New",
                },
                {
                    "id": "m1__text_1",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "Existing sibling",
                },
            ],
        },
    })

    lowered = await exp.transform_to_transport([msg])
    comps = to_message_dicts(lowered)[0]["createSurface"]["components"]
    ids = [c["id"] for c in comps]
    assert len(ids) == len(set(ids))
    assert "m1__text_1" in ids
    assert "m1__text_2" in ids
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(to_message_dicts(lowered))


@pytest.mark.asyncio
async def test_stateless_expander_edge_cases_v09_scoped_bundled_v10_and_empty_catalog_id():
    """Covers empty catalog_id rejection, stateless transform_catalogs, bundled v1.0 createSurface, and v0.9 scoped matching."""
    with pytest.raises(ValueError, match="catalog_id"):
        MacroExpander([], catalog_id="")
    with pytest.raises(ValueError, match="catalog_id"):
        MacroExpander([], catalog_id="   ")

    # 1. Stateless transform_catalogs on a version-neutral expander does not lock version.
    @macro
    def NeutralTile(label: str):
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    neutral = MacroExpander([NeutralTile])
    assert neutral.to_catalog().protocol_version == "0.9.1"
    v10_cats = neutral.transform_catalogs([BasicCatalog("1.0")])
    assert len(v10_cats) == 2
    assert neutral.to_catalog().protocol_version == "0.9.1"
    v09_cats = neutral.transform_catalogs([BasicCatalog("0.9.1")])
    assert len(v09_cats) == 1

    # 2. Bundled v1.0 createSurface with catalogId == macro_catalog_id strips catalogId AND expands inline components.
    @macro
    def V10Banner(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    v10_exp = MacroExpander([V10Banner])
    bundled = CreateSurfaceMessageV10.model_validate({
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": v10_exp.macro_catalog_id,
            "components": [{"id": "root", "component": "V10Banner", "title": "Hi"}],
        },
    })
    bundled_wire = to_message_dicts(await v10_exp.transform_to_transport([bundled]))
    assert "catalogId" not in bundled_wire[0]["createSurface"]
    comps = bundled_wire[0]["createSurface"]["components"]
    assert any(c["component"] == "Card" for c in comps)
    assert all(c["component"] != "V10Banner" for c in comps)
    MessageProcessor(
        [BasicCatalog("1.0")],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    ).process_messages(bundled_wire)

    # 3. v0.9 scoped MacroExpander matches in-batch createSurface catalogId and skips mismatched or standalone updates.
    @macro
    def V09Banner(title: str) -> Card:
        return Card(child=Text(text=title))

    v09_cid = BasicCatalog("0.9.1").catalog_id
    scoped_v09 = MacroExpander([V09Banner], catalog_id=v09_cid)
    matching = await scoped_v09.transform_to_transport([
        CreateSurfaceMessage(
            version="v0.9.1",
            createSurface=CreateSurface(surfaceId="s1", catalogId=v09_cid),
        ),
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="s1",
                components=[{"id": "root", "component": "V09Banner", "title": "Match"}],
            ),
        ),
    ])
    assert any(
        c["component"] == "Card" for c in matching[1].update_components.components
    )

    mismatched = await scoped_v09.transform_to_transport([
        CreateSurfaceMessage(
            version="v0.9.1",
            createSurface=CreateSurface(
                surfaceId="s2", catalogId="https://example.com/other.json"
            ),
        ),
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="s2",
                components=[{"id": "root", "component": "V09Banner", "title": "Skip"}],
            ),
        ),
    ])
    assert mismatched[1].update_components.components[0]["component"] == "V09Banner"

    standalone = await scoped_v09.transform_to_transport([
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="s3",
                components=[{"id": "root", "component": "V09Banner", "title": "Skip"}],
            ),
        ),
    ])
    assert standalone[0].update_components.components[0]["component"] == "V09Banner"


@pytest.mark.asyncio
async def test_v10_none_values_preserved_on_modified_create_surface_and_v08_rejected():
    """Explicit None fields survive lowering on modified envelopes, and v0.8 envelopes are still rejected."""

    @macro
    def SimpleTag(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    exp = MacroExpander([SimpleTag])

    # Explicit None on a MODIFIED CreateSurface exercises to_message_dicts(msg)[0]
    # (model_dump(exclude_none=True) would strip catalogId/dataModel/sendDataModel).
    cs_msg = CreateSurfaceMessageV10(
        version="1.0",
        createSurface=CreateSurfaceV10(
            surfaceId="main",
            catalogId=None,
            dataModel=None,
            sendDataModel=None,
            components=[{
                "id": "root",
                "component": "SimpleTag",
                "@catalogId": exp.macro_catalog_id,
                "label": "hi",
            }],
        ),
    )
    del_msg = UpdateDataModelMessageV10(
        version="1.0",
        updateDataModel=UpdateDataModelV10(
            surfaceId="main",
            path="/keep",
            value=None,
        ),
    )
    fn_resp = AgentFunctionResponseMessageV10(
        version="1.0",
        agentFunctionResponse=AgentFunctionResponseV10(
            functionCallId="call_1",
            value=None,
        ),
    )

    lowered = await exp.transform_to_transport([cs_msg, del_msg, fn_resp])
    assert len(lowered) == 3
    assert lowered[0].create_surface.components[0]["component"] == "Text"
    assert lowered[0].create_surface.catalog_id is None
    assert "catalog_id" in lowered[0].create_surface.model_fields_set
    assert lowered[0].create_surface.data_model is None
    assert "data_model" in lowered[0].create_surface.model_fields_set
    assert lowered[0].create_surface.send_data_model is None
    assert "send_data_model" in lowered[0].create_surface.model_fields_set
    assert lowered[1].update_data_model.value is None
    assert "value" in lowered[1].update_data_model.model_fields_set
    assert lowered[2].agent_function_response.value is None
    assert "value" in lowered[2].agent_function_response.model_fields_set

    # v0.8 envelopes must still be rejected even though to_message_dicts pops "version".
    v08_begin = schema_v0_8.BeginRenderingMessage(
        beginRendering=schema_v0_8.BeginRendering(surfaceId="s0", root="r0")
    )
    v08_update = schema_v0_8.SurfaceUpdateMessage(
        surfaceUpdate=schema_v0_8.SurfaceUpdate(
            surfaceId="s0",
            components=[
                schema_v0_8.SurfaceUpdateComponentsItem(
                    id="r0", component={"Text": {"text": {"literalString": "hi"}}}
                )
            ],
        )
    )
    for v08_msg in (v08_begin, v08_update):
        with pytest.raises(A2uiValidationError, match="0.8"):
            await exp.transform_to_transport([v08_msg])
        with pytest.raises(A2uiValidationError, match="0.8"):
            await MacroExpander([], protocol_version="0.9.1").transform_to_transport(
                [v08_msg]
            )


@pytest.mark.asyncio
async def test_bare_component_ref_return_duplicate_names_and_non_callable_rejected():
    """Bare ComponentRef roots, sequence-of-ComponentRef roots, duplicate names, and non-callables fail cleanly."""

    @macro
    def RefOnly(slot: builder_v1_0.Child) -> builder_v1_0.ComponentBuilderNode:
        return slot

    @macro
    def RefList(
        slot: builder_v1_0.Child,
    ) -> Sequence[builder_v1_0.ComponentBuilderNode]:
        return [slot]

    exp = MacroExpander([RefOnly, RefList])
    for name in ("RefOnly", "RefList"):
        with pytest.raises(A2uiValidationError, match="ComponentRef"):
            await exp.transform_to_transport([
                UpdateComponentsMessageV10(
                    version="1.0",
                    updateComponents=UpdateComponentsV10(
                        surfaceId="main",
                        components=[
                            {"id": "r1", "component": name, "slot": "existing"}
                        ],
                    ),
                )
            ])

    # Under on_error="passthrough", bare ComponentRef root logs and stays unexpanded.
    pt_exp = MacroExpander([RefOnly], on_error="passthrough")
    pt_out = await pt_exp.transform_to_transport([
        UpdateComponentsMessageV10(
            version="1.0",
            updateComponents=UpdateComponentsV10(
                surfaceId="main",
                components=[{"id": "r1", "component": "RefOnly", "slot": "existing"}],
            ),
        )
    ])
    assert pt_out[0].update_components.components[0]["component"] == "RefOnly"

    @macro(name="Dup")
    def first(text: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=text)

    @macro(name="Dup")
    def second(text: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=text)

    @macro
    def my_card(text: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=text)

    @macro
    def MyCard(text: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=text)

    with pytest.raises(A2uiValidationError, match="Duplicate macro name 'Dup'"):
        MacroExpander([first, second])
    with pytest.raises(A2uiValidationError, match="Duplicate macro name 'Dup'"):
        MacroExpander([first, first])
    with pytest.raises(A2uiValidationError, match="Duplicate macro name 'MyCard'"):
        MacroExpander([my_card, MyCard])
    with pytest.raises(TypeError, match="int"):
        MacroExpander([123])  # type: ignore[list-item]


@pytest.mark.asyncio
async def test_literal_bool_enum_coercion_annotated_precedence_and_union_schemas():
    """Fixes Literal/Enum schemas & union coercion, Annotated precedence, deduplicated anyOf, and Child|DataBinding."""

    class Priority(IntEnum):
        LOW = 1
        HIGH = 2

    class Severity(IntEnum):
        INFO = 1
        CRITICAL = 3

    class Tone(Enum):
        INFO = "info"
        WARN = "warn"

    class FlagEnum(Enum):
        YES = True
        NO = False

    class ScaleEnum(Enum):
        HALF = 0.5
        FULL = 1.0

    class EmptyEnum(Enum):
        pass

    class ModelWithEnum(BaseModel):
        tone: Tone

    class ModelWithStr(BaseModel):
        tone: str

    @macro
    def RichSchemaMacro(
        flag: Literal[True, False],
        int_lit: Literal[1, 2],
        mixed_lit: Literal[True, 1],
        enum_lit: Literal[Tone.INFO, Tone.WARN],
        priority: Priority,
        tone: Tone,
        flag_enum: FlagEnum,
        scale_enum: ScaleEnum,
        annotated_param: Annotated[str, Field(description="FROM_ANNOTATED")],
        str_or_binding: str | builder_v1_0.DataBinding,
        child_or_binding: builder_v1_0.Child | builder_v1_0.DataBinding,
        child_list_or_binding: builder_v1_0.ChildList | builder_v1_0.DataBinding,
        multi_child_or_binding: (
            builder_v1_0.Text | builder_v1_0.Card | builder_v1_0.DataBinding
        ),
        dyn_str_or_int: builder_v1_0.DynamicString | int,
        num_union_or_binding: int | float | builder_v1_0.DataBinding,
        int_or_float: int | float,
        tone_or_str: Tone | str = Tone.INFO,
        priority_or_bool: Priority | bool = Priority.LOW,
        opt_tone: Tone | None = None,
        tone_or_lit: Tone | Literal["auto"] = Tone.INFO,
        tone_or_dict: Tone | dict[str, Any] = Tone.INFO,
        tone_or_list: Tone | list[Any] = Tone.INFO,
        tone_or_binding: Tone | builder_v1_0.DataBinding = Tone.INFO,
        priority_or_severity: Priority | Severity = Priority.LOW,
        priorities: list[Priority] = (),  # type: ignore[assignment]
        tone_map: dict[str, Tone] = {},  # type: ignore[assignment]
        model_union: ModelWithEnum | ModelWithStr | None = None,
        model_or_dict: ModelWithEnum | dict[str, Any] | None = None,
    ) -> builder_v1_0.Text:
        """Rich macro.

        Args:
            annotated_param: FROM_DOCSTRING
        """
        assert isinstance(priority, Priority)
        assert isinstance(tone, Tone)
        assert enum_lit is Tone.INFO
        assert isinstance(flag_enum, FlagEnum)
        assert isinstance(scale_enum, ScaleEnum)
        assert isinstance(str_or_binding, builder_v1_0.DataBinding)
        assert isinstance(child_or_binding, builder_v1_0.ComponentRef)
        assert child_or_binding.id == "c1"
        assert tone_or_str == "custom"
        assert priority_or_bool is True
        assert opt_tone is None
        assert tone_or_lit == "auto"
        assert tone_or_dict == {"k": 1}
        assert tone_or_list == ["a"]
        assert isinstance(tone_or_binding, builder_v1_0.DataBinding)
        assert isinstance(priority_or_severity, Severity)
        assert priority_or_severity is Severity.INFO
        assert all(isinstance(p, Priority) for p in priorities)
        assert all(isinstance(v, Tone) for v in tone_map.values())
        assert isinstance(model_union, ModelWithStr)
        assert model_or_dict == {"tone": "fallback"}
        return builder_v1_0.Text(
            text=f"{flag}:{priority.name}:{tone.value}:{annotated_param}"
        )

    exp = MacroExpander([RichSchemaMacro], protocol_version="1.0")
    props = exp.to_catalog().to_json()["components"]["RichSchemaMacro"]["properties"]
    assert props["flag"] == {"type": "boolean", "enum": [True, False]}
    assert props["int_lit"] == {"type": "integer", "enum": [1, 2]}
    assert props["mixed_lit"] == {"enum": [True, 1]}
    assert props["enum_lit"] == {"type": "string", "enum": ["info", "warn"]}
    assert props["priority"] == {"type": "integer", "enum": [1, 2]}
    assert props["tone"] == {"type": "string", "enum": ["info", "warn"]}
    assert props["flag_enum"] == {"type": "boolean", "enum": [True, False]}
    assert props["scale_enum"] == {"type": "number", "enum": [0.5, 1.0]}
    assert props["annotated_param"]["description"] == "FROM_ANNOTATED"

    # Exact deduplicated anyOf schemas (no duplicate refs, no integer+number overlap).
    assert props["str_or_binding"] == {
        "anyOf": [
            {"type": "string"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
        ]
    }
    assert props["child_or_binding"] == {
        "anyOf": [
            {"$ref": "common_types.json#/$defs/Child"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
        ]
    }
    assert props["child_list_or_binding"] == {
        "anyOf": [
            {"$ref": "common_types.json#/$defs/ChildList"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
        ]
    }
    assert props["multi_child_or_binding"] == {
        "anyOf": [
            {"$ref": "common_types.json#/$defs/Child"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
        ]
    }
    assert props["dyn_str_or_int"] == {
        "anyOf": [
            {"type": "string"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
            {"$ref": "common_types.json#/$defs/FunctionCall"},
            {"type": "integer"},
        ]
    }
    assert props["num_union_or_binding"] == {
        "anyOf": [
            {"type": "number"},
            {"$ref": "common_types.json#/$defs/DataBinding"},
        ]
    }
    assert props["int_or_float"] == {"type": "number"}

    valid_args = {
        "flag": True,
        "int_lit": 2,
        "mixed_lit": True,
        "enum_lit": "info",
        "priority": 2,
        "tone": "warn",
        "flag_enum": True,
        "scale_enum": 0.5,
        "annotated_param": "ok",
        "str_or_binding": {"@path": "/x"},
        "child_or_binding": "c1",
        "child_list_or_binding": ["c1"],
        "multi_child_or_binding": "c1",
        "dyn_str_or_int": 7,
        "num_union_or_binding": 3.5,
        "int_or_float": 2,
        "tone_or_str": "custom",
        "priority_or_bool": True,
        "opt_tone": None,
        "tone_or_lit": "auto",
        "tone_or_dict": {"k": 1},
        "tone_or_list": ["a"],
        "tone_or_binding": builder_v1_0.DataBinding(path="/t"),
        "priority_or_severity": Severity.INFO,
        "priorities": [1, 2],
        "tone_map": {"a": "info", "b": "warn"},
        "model_union": {"tone": "non_enum_str"},
        "model_or_dict": {"tone": "fallback"},
    }
    expanded = await exp.expand_macro("RichSchemaMacro", valid_args, instance_id="r1")
    assert expanded[0]["text"] == "True:HIGH:warn:ok"

    # Reject bool passed for IntEnum (True == 1 in Python) and int passed for bool Enum.
    with pytest.raises(A2uiValidationError, match="invalid enum value"):
        await exp.expand_macro("RichSchemaMacro", {**valid_args, "priority": True})
    with pytest.raises(A2uiValidationError, match="invalid enum value"):
        await exp.expand_macro("RichSchemaMacro", {**valid_args, "flag_enum": 1})
    with pytest.raises(A2uiValidationError, match="invalid enum value"):
        await exp.expand_macro("RichSchemaMacro", {**valid_args, "tone_or_lit": "nope"})
    # Literal[EnumMember, ...] only admits the listed members.
    with pytest.raises(A2uiValidationError, match="invalid enum value"):
        await exp.expand_macro("RichSchemaMacro", {**valid_args, "enum_lit": "bogus"})

    # Overlapping union values validate against the synthesized anyOf schema.
    validator = PayloadValidator(exp.to_catalog())
    validator.validate_component({
        "id": "root",
        "component": "RichSchemaMacro",
        **{
            k: v
            for k, v in valid_args.items()
            if v is not None and not isinstance(v, (Enum, BaseModel))
        },
        "tone_or_str": "info",
        "priority_or_severity": 1,
        "model_union": {"tone": "info"},
    })

    # Empty Enum fails schema synthesis cleanly.
    @macro
    def BadEmptyEnum(e: EmptyEnum) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=str(e))

    with pytest.raises(A2uiValidationError, match="at least one value"):
        MacroExpander([BadEmptyEnum], protocol_version="1.0").to_catalog()


@pytest.mark.asyncio
async def test_public_macro_expander_inspection_and_single_macro_helpers():
    """Verifies public macro_names, has_macro, and expand_macro APIs (including nesting and errors)."""

    class InnerTagNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["InnerTag"] = "InnerTag"
        label: str

    @macro
    def InnerTag(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"inner:{label}")

    @macro
    def OuterWrap(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=InnerTagNode(label=label))

    @macro
    def SyncHello(name: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"hi {name}")

    @macro
    def Neutral(name: str):
        return builder_v1_0.Text(text=name)

    exp = MacroExpander([SyncHello, OuterWrap, InnerTag])
    assert exp.macro_names == ("SyncHello", "OuterWrap", "InnerTag")
    assert exp.has_macro("SyncHello")
    assert not exp.has_macro("Missing")

    sync_out = await exp.expand_macro("SyncHello", {"name": "Ada"}, instance_id="s1")
    assert sync_out == [{
        "component": "Text",
        "id": "s1",
        "@catalogId": builder_v1_0.basic.CATALOG_ID,
        "text": "hi Ada",
    }]

    # Nested macro expansion works recursively via expand_macro.
    nested_out = await exp.expand_macro("OuterWrap", {"label": "ok"}, instance_id="o1")
    assert [c["component"] for c in nested_out] == ["Text", "Card"]
    assert nested_out[0]["text"] == "inner:ok"

    # Unknown macro raises A2uiValidationError (never raw KeyError).
    with pytest.raises(A2uiValidationError, match="Unknown macro"):
        await exp.expand_macro("Missing", {})

    # Nested macro failures raise from expand_macro even under on_error="passthrough".
    @macro
    def FailingInner(label: str) -> builder_v1_0.Text:
        raise ValueError("inner boom")

    class FailingInnerNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["FailingInner"] = "FailingInner"
        label: str

    @macro
    def OuterOfFailing(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=FailingInnerNode(label=label))

    lenient = MacroExpander([OuterOfFailing, FailingInner], on_error="passthrough")
    with pytest.raises(A2uiValidationError, match="inner boom"):
        await lenient.expand_macro("OuterOfFailing", {"label": "x"})

    # Nested v1.0 envelope fields survive when the version is inferred from annotations.
    class A11yInnerNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["A11yInner"] = "A11yInner"
        label: str

    @macro
    def A11yInner(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    @macro
    def A11yOuter(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=A11yInnerNode(
                label=label,
                accessibility=builder_v1_0.AccessibilityAttributes(label="Inner"),
            )
        )

    inferred = MacroExpander([A11yOuter, A11yInner])
    out = await inferred.expand_macro("A11yOuter", {"label": "x"}, instance_id="a1")
    inner_text = next(c for c in out if c["component"] == "Text")
    assert inner_text["@accessibility"] == {"label": "Inner"}
    assert "accessibility" not in inner_text

    # Explicit protocol_version is validated against _target_family even for version-neutral macros.
    pinned = MacroExpander([Neutral], protocol_version="1.0")
    with pytest.raises(A2uiValidationError, match="Cannot expand macro"):
        await pinned.expand_macro("Neutral", {"name": "x"}, protocol_version="0.9")


@pytest.mark.asyncio
async def test_v10_macros_declaring_checks_and_accessibility_work_in_express_and_direct_json():
    """Macros declaring required/optional checks and accessibility params work end-to-end across Express, Direct JSON, and MessageProcessor."""
    basic = BasicCatalog("1.0")

    @macro
    def FormCard(
        label: str, checks: Sequence[builder_v1_0.CheckRule]
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.TextField(
                label=label,
                value=builder_v1_0.DataBinding(path="/input"),
                checks=list(checks),
            )
        )

    @macro
    def OptionalFormCard(
        label: str, checks: Sequence[builder_v1_0.CheckRule] = ()
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.TextField(
                label=label,
                value=builder_v1_0.DataBinding(path="/opt"),
                checks=list(checks) if checks else None,
            )
        )

    @macro
    def CheckableOptionalCard(
        label: str, checks: Sequence[builder_v1_0.CheckRule] = ()
    ) -> builder_v1_0.TextField:
        return builder_v1_0.TextField(
            label=label,
            value=builder_v1_0.DataBinding(path="/coexist"),
            checks=list(checks) if checks else None,
        )

    @macro
    def IntChecksField(label: str, checks: int) -> builder_v1_0.TextField:
        return builder_v1_0.TextField(
            label=f"{label}:{checks}",
            value=builder_v1_0.DataBinding(path="/int"),
        )

    @macro
    def A11yCard(
        title: str, accessibility: builder_v1_0.AccessibilityAttributes
    ) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Text(text=title),
            accessibility=accessibility,
        )

    exp = MacroExpander(
        [FormCard, OptionalFormCard, CheckableOptionalCard, IntChecksField, A11yCard]
    )
    inf_catalogs = exp.transform_catalogs([basic])

    # 1. Express end-to-end: required checks (both map literal and ?required syntax),
    # optional checks (?required syntax and omitted), and accessibility param.
    express_fmt = ExpressFormat(catalogs=inf_catalogs, surface_id="main")
    prompt = express_fmt.prompt_generator.generate()
    assert "A11yCard(title (static), accessibility (static))" in prompt

    express_parts = express_fmt.create_parser().parse_response(
        '<a2ui>\nsurface("main")\nf1 = FormCard(label="Email", checks=[{condition:'
        ' $/ok, message: "Required"}])\nf1q = FormCard("EmailQ", ?required($/ok,'
        ' "ReqQ"))\nf1kw = FormCard(label="EmailKW", checks=[?required($/ok,'
        ' "ReqKW")])\nf2 = OptionalFormCard("Nick", ?required($/ok, "OptQ"))\nf2_empty'
        ' = OptionalFormCard("Bare")\na1 = A11yCard(title="Status",'
        ' accessibility={label: "Status card"})\nroot = Column([f1, f1q, f1kw, f2,'
        " f2_empty, a1])\n</a2ui>"
    )
    assert express_parts[0].a2ui is not None
    lowered_express = await exp.transform_to_transport(express_parts[0].a2ui)
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(to_message_dicts(lowered_express))

    by_id = {c["id"]: c for c in lowered_express[0].create_surface.components}
    for fid, expected_msg in (
        ("f1", "Required"),
        ("f1q", "ReqQ"),
        ("f1kw", "ReqKW"),
        ("f2", "OptQ"),
    ):
        assert by_id[fid]["component"] == "Card"
        assert "@checks" not in by_id[fid]
        tf = by_id[by_id[fid]["child"]]
        assert tf["component"] == "TextField"
        assert len(tf["@checks"]) == 1
        assert tf["@checks"][0]["message"] == expected_msg

    assert "@checks" not in by_id[by_id["f2_empty"]["child"]]
    assert by_id["a1"]["component"] == "Card"
    assert by_id["a1"]["@accessibility"] == {"label": "Status card"}

    # 2. Direct JSON end-to-end: required checks, OptionalFormCard with @checks /
    # bare checks / omitted checks, coexistence of bare checks + @checks,
    # explicit "@checks": None preserving default (), and non-CheckRule checks: int.
    dj_fmt = DirectJsonFormat(catalogs=inf_catalogs)
    dj_payload = json.dumps([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "dj",
            "components": [
                {
                    "id": "root",
                    "component": "Column",
                    "@catalogId": basic.catalog_id,
                    "children": ["f1", "o_at", "o_none", "a1"],
                },
                {
                    "id": "f1",
                    "component": "FormCard",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "Email",
                    "checks": [{"condition": {"@path": "/ok"}, "message": "Required"}],
                },
                {
                    "id": "o_at",
                    "component": "OptionalFormCard",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "WithAtChecks",
                    "@checks": [
                        {"condition": {"@path": "/ok"}, "message": "FromAtChecks"}
                    ],
                },
                {
                    "id": "o_none",
                    "component": "OptionalFormCard",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "NoChecks",
                },
                {
                    "id": "a1",
                    "component": "A11yCard",
                    "@catalogId": exp.macro_catalog_id,
                    "title": "Status",
                    "accessibility": {"label": "Status card"},
                },
            ],
        },
    }])
    dj_parts = dj_fmt.create_parser().parse_response(
        f"<a2ui-json>\n{dj_payload}\n</a2ui-json>"
    )
    assert dj_parts[0].a2ui is not None
    lowered_dj = await exp.transform_to_transport(dj_parts[0].a2ui)
    mp_dj = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp_dj.process_messages(to_message_dicts(lowered_dj))

    dj_by_id = {c["id"]: c for c in lowered_dj[0].create_surface.components}
    assert dj_by_id[dj_by_id["f1"]["child"]]["@checks"] == [
        {"condition": {"@path": "/ok"}, "message": "Required"}
    ]
    assert "@checks" not in dj_by_id["o_at"]
    assert dj_by_id[dj_by_id["o_at"]["child"]]["@checks"] == [
        {"condition": {"@path": "/ok"}, "message": "FromAtChecks"}
    ]
    assert "@checks" not in dj_by_id[dj_by_id["o_none"]["child"]]
    assert dj_by_id["a1"]["@accessibility"] == {"label": "Status card"}

    # 3. Direct MacroExpander edge cases for @checks consumption:
    # (a) "@checks": None preserves default () on OptionalFormCard;
    # (b) bare "checks" + "@checks" coexistence binds param AND propagates @checks;
    # (c) non-CheckRule checks: int + "@checks" propagates @checks to root.
    edge_msg = UpdateComponentsMessageV10(
        version="1.0",
        updateComponents=UpdateComponentsV10(
            surfaceId="dj",
            components=[
                {
                    "id": "null_at",
                    "component": "OptionalFormCard",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "NullAt",
                    "@checks": None,
                },
                {
                    "id": "coexist",
                    "component": "CheckableOptionalCard",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "Both",
                    "checks": [{"condition": {"@path": "/a"}, "message": "Param"}],
                    "@checks": [{"condition": {"@path": "/b"}, "message": "Envelope"}],
                },
                {
                    "id": "int_checks",
                    "component": "IntChecksField",
                    "@catalogId": exp.macro_catalog_id,
                    "label": "Count",
                    "checks": 3,
                    "@checks": [{"condition": {"@path": "/c"}, "message": "EnvOnly"}],
                },
            ],
        ),
    )
    edge_lowered = await exp.transform_to_transport([edge_msg])
    edge_by_id = {c["id"]: c for c in edge_lowered[0].update_components.components}
    assert "@checks" not in edge_by_id[edge_by_id["null_at"]["child"]]
    assert [c["message"] for c in edge_by_id["coexist"]["@checks"]] == [
        "Param",
        "Envelope",
    ]
    assert edge_by_id["int_checks"]["label"] == "Count:3"
    assert [c["message"] for c in edge_by_id["int_checks"]["@checks"]] == ["EnvOnly"]

    # 4. Express edge cases: a parameter after required custom `checks`, `_` in the
    # checks slot, and error paths.
    @macro
    def HintedForm(
        label: str,
        checks: Sequence[builder_v1_0.CheckRule],
        hint: str = "",
    ) -> builder_v1_0.TextField:
        return builder_v1_0.TextField(
            label=f"{label}|{hint}",
            value=builder_v1_0.DataBinding(path="/h"),
            checks=list(checks),
        )

    @macro
    def DefaultRuleCard(
        label: str,
        checks: Sequence[builder_v1_0.CheckRule] = (
            builder_v1_0.CheckRule(
                condition=builder_v1_0.DataBinding(path="/d"), message="Default"
            ),
        ),
    ) -> builder_v1_0.TextField:
        return builder_v1_0.TextField(
            label=label,
            value=builder_v1_0.DataBinding(path="/d"),
            checks=list(checks),
        )

    exp2 = MacroExpander(
        [HintedForm, DefaultRuleCard, FormCard, OptionalFormCard, IntChecksField]
    )
    fmt2 = ExpressFormat(catalogs=exp2.transform_catalogs([basic]), surface_id="e")
    parser2 = fmt2.create_parser()
    ok = parser2.parse_response(
        '<a2ui>\nsurface("e")\nh1 = HintedForm("Email", ?required($/ok, "Req"),'
        ' "you@x")\nh2 = HintedForm("Email", "you@y", ?required($/ok, "Req2"))\nh3'
        ' = FormCard(label="Skip", checks=_, ?required($/ok, "Req3"))\nroot ='
        " Column([h1, h2, h3])\n</a2ui>"
    )
    comps = {c["id"]: c for c in ok[0].a2ui[0].create_surface.components}
    assert comps["h1"]["hint"] == "you@x"
    assert comps["h2"]["hint"] == "you@y"
    assert comps["h2"]["checks"][0]["message"] == "Req2"
    assert comps["h3"]["checks"][0]["message"] == "Req3"

    with pytest.raises(A2uiError, match="CheckRule"):
        parser2.parse_response(
            '<a2ui>\nsurface("e")\nroot = IntChecksField("C", 3,'
            ' ?required($/ok, "R"))\n</a2ui>'
        )
    with pytest.raises(A2uiError, match="checks"):
        parser2.parse_response(
            '<a2ui>\nsurface("e")\nroot = FormCard("E", checks=[{condition: $/ok,'
            ' message: "M"}], ?required($/ok, "R"))\n</a2ui>'
        )
    with pytest.raises(A2uiError, match="checks"):
        parser2.parse_response(
            '<a2ui>\nsurface("e")\nroot = OptionalFormCard("E", checks=[{condition:'
            ' $/ok, message: "M"}], ?required($/ok, "R"))\n</a2ui>'
        )

    # Omitted optional checks keep a non-empty default (not None).
    default_lowered = await exp2.transform_to_transport(
        parser2.parse_response(
            '<a2ui>\nsurface("e")\nroot = DefaultRuleCard("D")\n</a2ui>'
        )[0].a2ui
    )
    root = default_lowered[0].create_surface.components[0]
    assert [c["message"] for c in root["@checks"]] == ["Default"]


def _v10_create_surface(
    surface_id: str,
    catalog_id: str | None = None,
    *components: dict[str, Any],
) -> CreateSurfaceMessageV10:
    return CreateSurfaceMessageV10(
        version="1.0",
        createSurface=CreateSurfaceV10(
            surfaceId=surface_id,
            catalogId=catalog_id,
            components=list(components) if components else None,
        ),
    )


def _v10_update_surface(
    surface_id: str, *components: dict[str, Any]
) -> UpdateComponentsMessageV10:
    return UpdateComponentsMessageV10(
        version="1.0",
        updateComponents=UpdateComponentsV10(
            surfaceId=surface_id,
            components=list(components),
        ),
    )


@pytest.mark.asyncio
async def test_async_macros_parallel_execution_and_deterministic_order():
    """Verifies sibling async macros run concurrently and match sync output regardless of finish order."""
    started_a1 = asyncio.Event()
    started_a2 = asyncio.Event()
    a2_finished = asyncio.Event()

    @macro
    async def AsyncBadge(label: str) -> builder_v1_0.Card:
        if label == "First":
            started_a1.set()
            await asyncio.wait_for(started_a2.wait(), timeout=2.0)
            await asyncio.wait_for(a2_finished.wait(), timeout=2.0)
        else:
            started_a2.set()
            await asyncio.wait_for(started_a1.wait(), timeout=2.0)
            a2_finished.set()
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=f"Title: {label}"),
                    builder_v1_0.Text(text=f"Sub: {label}", variant="caption"),
                ]
            )
        )

    @macro(name="AsyncBadge")
    def SyncBadge(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=f"Title: {label}"),
                    builder_v1_0.Text(text=f"Sub: {label}", variant="caption"),
                ]
            )
        )

    @macro
    def SyncDivider(tag: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"Divider: {tag}")

    async_expander = MacroExpander([AsyncBadge, SyncDivider], on_error="raise")
    sync_expander = MacroExpander([SyncBadge, SyncDivider], on_error="raise")

    msg = _v10_update_surface(
        "main",
        {"id": "a1", "component": "AsyncBadge", "label": "First"},
        {"id": "mid", "component": "SyncDivider", "tag": "middle"},
        {"id": "a2", "component": "AsyncBadge", "label": "Second"},
        {"id": "plain", "component": "Text", "text": "Untouched"},
    )

    async_out = await async_expander.transform_to_transport([msg])
    sync_out = await sync_expander.transform_to_transport([msg])

    async_comps = async_out[0].update_components.components
    sync_comps = sync_out[0].update_components.components
    assert async_comps == sync_comps
    assert [c["id"] for c in async_comps] == [
        "a1__text_1",
        "a1__text_2",
        "a1__column_1",
        "a1",
        "mid",
        "a2__text_1",
        "a2__text_2",
        "a2__column_1",
        "a2",
        "plain",
    ]


@pytest.mark.asyncio
async def test_async_macros_max_concurrency_bounds_nested_non_deadlock_and_validation():
    """Verifies max_concurrency caps parallelism, avoids nested deadlocks, and rejects invalid inputs."""
    active = 0
    peak = 0
    reached_cap = asyncio.Event()

    @macro
    async def CappedMacro(idx: int) -> builder_v1_0.Text:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 2:
            reached_cap.set()
        try:
            await asyncio.wait_for(reached_cap.wait(), timeout=2.0)
            await asyncio.sleep(0)
            return builder_v1_0.Text(text=f"item-{idx}")
        finally:
            active -= 1

    expander = MacroExpander([CappedMacro], on_error="raise")
    msg = _v10_update_surface(
        "main",
        *[{"id": f"m{i}", "component": "CappedMacro", "idx": i} for i in range(5)],
    )

    out = await expander.transform_to_transport([msg], max_concurrency=2)
    assert peak == 2
    assert [c["text"] for c in out[0].update_components.components] == [
        f"item-{i}" for i in range(5)
    ]

    class InnerAsyncNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["InnerAsync"] = "InnerAsync"
        label: str

    @macro
    async def InnerAsync(label: str) -> builder_v1_0.Text:
        await asyncio.sleep(0)
        return builder_v1_0.Text(text=f"inner:{label}")

    @macro
    async def OuterAsync(label: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        return builder_v1_0.Card(child=InnerAsyncNode(label=label))

    nested_expander = MacroExpander([InnerAsync, OuterAsync], on_error="raise")
    nested_msg = _v10_update_surface(
        "main", {"id": "o1", "component": "OuterAsync", "label": "ok"}
    )
    nested_out = await asyncio.wait_for(
        nested_expander.transform_to_transport([nested_msg], max_concurrency=1),
        timeout=2.0,
    )
    nested_comps = nested_out[0].update_components.components
    assert [c["component"] for c in nested_comps] == ["Text", "Card"]
    assert nested_comps[0]["text"] == "inner:ok"

    for bad_val in (0, -1, 1.5, True, False):
        with pytest.raises(ValueError, match="max_concurrency"):
            await expander.transform_to_transport(
                [msg], max_concurrency=bad_val  # type: ignore[arg-type]
            )


@pytest.mark.asyncio
async def test_async_macros_cancel_siblings_on_failure_and_propagate_cancellation():
    """Verifies failing sibling cancels in-flight peers and CancelledError never falls back to passthrough."""
    slow_started = asyncio.Event()
    slow_cancelled = asyncio.Event()

    @macro
    async def SlowMacro(label: str) -> builder_v1_0.Text:
        slow_started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            slow_cancelled.set()
            raise
        return builder_v1_0.Text(text=label)

    @macro
    async def FailingMacro(label: str) -> builder_v1_0.Text:
        await asyncio.wait_for(slow_started.wait(), timeout=2.0)
        raise RuntimeError(f"boom:{label}")

    strict_expander = MacroExpander([SlowMacro, FailingMacro], on_error="raise")
    fail_msg = _v10_update_surface(
        "main",
        {"id": "slow1", "component": "SlowMacro", "label": "wait"},
        {"id": "fail1", "component": "FailingMacro", "label": "now"},
    )
    with pytest.raises(A2uiValidationError, match="boom:now"):
        await strict_expander.transform_to_transport([fail_msg])
    assert slow_cancelled.is_set()

    # Structural error (A2uiCatalogError) also cancels sibling even under on_error="passthrough"
    slow_started.clear()
    slow_cancelled.clear()

    @macro
    async def RaisesCatalogErrorAsync() -> builder_v1_0.Text:
        await asyncio.wait_for(slow_started.wait(), timeout=2.0)
        raise A2uiCatalogError("missing transport catalog")

    passthrough_expander = MacroExpander(
        [SlowMacro, RaisesCatalogErrorAsync],
        on_error="passthrough",
    )
    struct_msgs = [
        _v10_update_surface(
            "s_def",
            {"id": "slow2", "component": "SlowMacro", "label": "wait"},
            {"id": "unk1", "component": "RaisesCatalogErrorAsync"},
        ),
    ]
    with pytest.raises(A2uiCatalogError, match="missing transport catalog"):
        await passthrough_expander.transform_to_transport(struct_msgs)
    assert slow_cancelled.is_set()

    # External task cancellation propagates even under on_error="passthrough"
    slow_started.clear()
    slow_cancelled.clear()
    cancel_msg = _v10_update_surface(
        "main", {"id": "slow3", "component": "SlowMacro", "label": "hang"}
    )
    outer_task = asyncio.create_task(
        passthrough_expander.transform_to_transport([cancel_msg])
    )
    await asyncio.wait_for(slow_started.wait(), timeout=2.0)
    outer_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await outer_task
    assert slow_cancelled.is_set()

    # External cancellation arriving during sibling-failure drain must not be swallowed
    drain_started = asyncio.Event()
    drain_finished = asyncio.Event()

    @macro
    async def SlowCleanup() -> builder_v1_0.Text:
        slow_started.set()
        try:
            await asyncio.Event().wait()
        finally:
            drain_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                drain_finished.set()
        return builder_v1_0.Text(text="never")

    @macro
    async def FastFail() -> builder_v1_0.Text:
        await asyncio.wait_for(slow_started.wait(), timeout=2.0)
        raise RuntimeError("fast-fail")

    slow_started.clear()
    drain_exp = MacroExpander([SlowCleanup, FastFail], on_error="raise")
    drain_task = asyncio.create_task(
        drain_exp.transform_to_transport([
            _v10_update_surface(
                "main",
                {"id": "s1", "component": "SlowCleanup"},
                {"id": "f1", "component": "FastFail"},
            )
        ])
    )
    await asyncio.wait_for(drain_started.wait(), timeout=2.0)
    drain_task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await drain_task
    assert drain_finished.is_set()


@pytest.mark.asyncio
async def test_async_callable_shapes_partials_and_sync_to_async_nesting():
    """Verifies async callable objects, functools.partial, coroutine/future returns, and sync-to-async nesting."""

    @macro
    async def AsyncFuncMacro(title: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=title)

    class AsyncCallableMacro:

        async def __call__(self, title: str) -> builder_v1_0.Text:
            """Callable async macro.

            Args:
                title: Display title.
            """
            return builder_v1_0.Text(text=title)

    async def _base_async(title: str, prefix: str = "P") -> builder_v1_0.Text:
        """Partial base async macro.

        Args:
            title: Display title.
        """
        return builder_v1_0.Text(text=f"{prefix}:{title}")

    callable_macro = macro(AsyncCallableMacro())
    partial_macro = macro(functools.partial(_base_async, prefix="TAG"))

    # Bound partial kwargs must be omitted from LLM schema
    assert callable_macro.__a2ui_macro__.name == "AsyncCallableMacro"
    assert callable_macro.__a2ui_macro__.description == "Callable async macro."
    assert partial_macro.__a2ui_macro__.name == "BaseAsync"
    assert partial_macro.__a2ui_macro__.description == "Partial base async macro."
    partial_props = partial_macro.__a2ui_macro__.to_json_schema()["properties"]
    assert list(partial_props.keys()) == ["title"]
    assert partial_props["title"]["description"] == "Display title."

    @macro
    def ReturnsCoroutineMacro(title: str):
        async def _inner() -> builder_v1_0.Text:
            return builder_v1_0.Text(text=f"coro:{title}")

        return _inner()

    @macro
    def ReturnsFutureMacro(title: str):
        fut: asyncio.Future[builder_v1_0.Text] = (
            asyncio.get_running_loop().create_future()
        )
        fut.set_result(builder_v1_0.Text(text=f"fut:{title}"))
        return fut

    class DeferredAsyncLeafNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["AsyncFuncMacro"] = "AsyncFuncMacro"
        title: str

    @macro
    def SyncWrapper(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=DeferredAsyncLeafNode(title=title))

    async_exp = MacroExpander(
        [
            AsyncFuncMacro,
            callable_macro,
            partial_macro,
            ReturnsCoroutineMacro,
            ReturnsFutureMacro,
            SyncWrapper,
        ],
        on_error="raise",
    )
    ok_msg = _v10_update_surface(
        "main",
        {"id": "c1", "component": "AsyncCallableMacro", "title": "obj"},
        {"id": "c2", "component": "BaseAsync", "title": "part"},
        {"id": "c3", "component": "SyncWrapper", "title": "nested"},
        {"id": "c4", "component": "ReturnsCoroutineMacro", "title": "raw"},
        {"id": "c5", "component": "ReturnsFutureMacro", "title": "done"},
    )
    out = await async_exp.transform_to_transport([ok_msg])
    comps = out[0].update_components.components
    assert [(c["id"], c["component"], c.get("text")) for c in comps] == [
        ("c1", "Text", "obj"),
        ("c2", "Text", "TAG:part"),
        ("c3__asyncfuncmacro_1", "Text", "nested"),
        ("c3", "Card", None),
        ("c4", "Text", "coro:raw"),
        ("c5", "Text", "fut:done"),
    ]

    # LLM cannot override partial-bound kwargs
    with pytest.raises(A2uiValidationError, match="unexpected keyword argument"):
        await async_exp.transform_to_transport([
            _v10_update_surface(
                "main",
                {
                    "id": "hijack",
                    "component": "BaseAsync",
                    "title": "x",
                    "prefix": "HIJACK",
                },
            )
        ])


@pytest.mark.asyncio
async def test_async_macros_contextvars_and_recursion_limit():
    """Verifies ContextVar propagation into concurrent/nested async macros and async cycle protection."""
    request_id: contextvars.ContextVar[str] = contextvars.ContextVar(
        "request_id", default="unset"
    )

    class InnerCtxNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["InnerCtx"] = "InnerCtx"

    @macro
    async def InnerCtx() -> builder_v1_0.Text:
        await asyncio.sleep(0)
        return builder_v1_0.Text(text=f"inner:{request_id.get()}")

    @macro
    async def OuterCtx(tag: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=f"{tag}:{request_id.get()}"),
                    InnerCtxNode(),
                ]
            )
        )

    token = request_id.set("req-42")
    try:
        exp = MacroExpander([InnerCtx, OuterCtx], on_error="raise")
        msg = _v10_update_surface(
            "main",
            {"id": "o1", "component": "OuterCtx", "tag": "first"},
            {"id": "o2", "component": "OuterCtx", "tag": "second"},
        )
        out = await exp.transform_to_transport([msg])
        texts = [
            c["text"]
            for c in out[0].update_components.components
            if c["component"] == "Text"
        ]
        assert texts == [
            "first:req-42",
            "inner:req-42",
            "second:req-42",
            "inner:req-42",
        ]
    finally:
        request_id.reset(token)

    class AsyncCycleNode(builder_v1_0.ComponentBuilderNode):
        component: Literal["AsyncCycle"] = "AsyncCycle"
        label: str

    @macro
    async def AsyncCycle(label: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        return builder_v1_0.Card(child=AsyncCycleNode(label=label))

    cycle_exp = MacroExpander([AsyncCycle], on_error="passthrough")
    with pytest.raises(A2uiRecursionError) as exc_info:
        await cycle_exp.transform_to_transport([
            _v10_update_surface(
                "main", {"id": "root", "component": "AsyncCycle", "label": "loop"}
            )
        ])
    assert exc_info.value.__cause__ is None


@pytest.mark.asyncio
async def test_async_macros_in_batch_surface_lifecycle_and_stateless_concurrency():
    """Verifies in-batch createSurface/deleteSurface transitions and stateless concurrent calls on shared surface IDs."""
    cat_a = "https://example.com/macros_a.json"
    cat_b = "https://example.com/other.json"
    gate_a = asyncio.Event()
    gate_b = asyncio.Event()

    @macro
    async def ScopedTag(label: str, fail: bool = False) -> builder_v1_0.Text:
        if label == "surf_a":
            gate_a.set()
            await asyncio.wait_for(gate_b.wait(), timeout=2.0)
        elif label == "surf_b":
            gate_b.set()
            await asyncio.wait_for(gate_a.wait(), timeout=2.0)
        else:
            await asyncio.sleep(0)
        if fail:
            raise ValueError("mid-batch failure")
        return builder_v1_0.Text(text=f"expanded:{label}")

    exp = MacroExpander(
        [ScopedTag],
        catalog_id=cat_a,
        on_error="raise",
    )
    lifecycle_msgs = [
        _v10_create_surface("s1", cat_a),
        _v10_update_surface(
            "s1", {"id": "t1", "component": "ScopedTag", "label": "phase1"}
        ),
        DeleteSurfaceMessageV10(
            version="1.0", deleteSurface=DeleteSurfaceV10(surfaceId="s1")
        ),
        _v10_create_surface("s1", cat_b),
        _v10_update_surface(
            "s1", {"id": "t2", "component": "ScopedTag", "label": "phase2"}
        ),
    ]
    lowered = await exp.transform_to_transport(lifecycle_msgs)
    assert lowered[0].create_surface.catalog_id is None
    assert lowered[1].update_components.components[0]["component"] == "Text"
    assert lowered[1].update_components.components[0]["text"] == "expanded:phase1"
    assert lowered[3].create_surface.catalog_id == cat_b
    assert lowered[4].update_components.components[0]["component"] == "ScopedTag"

    # Mid-batch failure leaves no state behind on subsequent calls
    with pytest.raises(A2uiValidationError, match="mid-batch failure"):
        await exp.transform_to_transport([
            _v10_create_surface("s_failed", cat_a),
            _v10_update_surface(
                "s_failed",
                {
                    "id": "bad",
                    "component": "ScopedTag",
                    "label": "oops",
                    "fail": True,
                },
            ),
        ])
    follow_failed = await exp.transform_to_transport([
        _v10_update_surface(
            "s_failed", {"id": "t_chk", "component": "ScopedTag", "label": "x"}
        )
    ])
    assert follow_failed[0].update_components.components[0]["component"] == "ScopedTag"

    # Concurrent calls on identical surfaceId "shared" with different catalogs never interfere
    out_a, out_b, out_other = await asyncio.gather(
        exp.transform_to_transport([
            _v10_create_surface("shared", cat_a),
            _v10_update_surface(
                "shared", {"id": "ta", "component": "ScopedTag", "label": "surf_a"}
            ),
        ]),
        exp.transform_to_transport([
            _v10_create_surface("shared", cat_a),
            _v10_update_surface(
                "shared", {"id": "tb", "component": "ScopedTag", "label": "surf_b"}
            ),
        ]),
        exp.transform_to_transport([
            _v10_create_surface("shared", cat_b),
            _v10_update_surface(
                "shared", {"id": "tc", "component": "ScopedTag", "label": "other"}
            ),
        ]),
    )
    assert out_a[1].update_components.components[0]["text"] == "expanded:surf_a"
    assert out_b[1].update_components.components[0]["text"] == "expanded:surf_b"
    assert out_other[1].update_components.components[0]["component"] == "ScopedTag"


@pytest.mark.asyncio
async def test_async_macros_v09_v10_multicatalog_envelopes_passthrough_and_express():
    """Verifies v0.9, v1.0 multi-catalog stamping, envelope merging, passthrough, and Express end-to-end."""

    @macro
    async def V09AsyncCard(title: str) -> Card:
        await asyncio.sleep(0)
        return Card(child=Text(text=f"v09:{title}"))

    v09_exp = MacroExpander([V09AsyncCard], on_error="raise")
    v09_out = await v09_exp.transform_to_transport([
        UpdateComponentsMessage(
            version="v0.9.1",
            updateComponents=UpdateComponents(
                surfaceId="s09",
                components=[
                    {"id": "root", "component": "V09AsyncCard", "title": "Hello"}
                ],
            ),
        )
    ])
    v09_comps = v09_out[0].update_components.components
    assert [c["component"] for c in v09_comps] == ["Text", "Card"]
    assert v09_comps[0]["text"] == "v09:Hello"

    basic_cat = BasicCatalog("1.0")

    @macro
    async def AsyncHeroCard(
        name: str,
        should_fail: bool = False,
    ) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        if should_fail:
            raise RuntimeError("lookup failed")
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=f"Hero: {name}"),
                ]
            )
        )

    v10_exp = MacroExpander([AsyncHeroCard], on_error="passthrough")
    inf_catalogs = v10_exp.transform_catalogs([basic_cat])
    fmt = ExpressFormat(catalogs=inf_catalogs, surface_id="hero")
    parts = fmt.create_parser().parse_response(
        "<a2ui>\n"
        'surface("hero")\n'
        'h1 = AsyncHeroCard(name="Ada")\n'
        'h2 = AsyncHeroCard(name="Grace")\n'
        "root = Column([h1, h2])\n"
        "</a2ui>"
    )
    assert parts[0].a2ui is not None
    lowered_express = await v10_exp.transform_to_transport(parts[0].a2ui)
    mp = MessageProcessor(
        [basic_cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(
        [m.model_dump(by_alias=True, exclude_none=True) for m in lowered_express]
    )
    express_comps = lowered_express[0].create_surface.components
    assert express_comps is not None
    assert "AsyncHeroCard" not in {c["component"] for c in express_comps}
    assert {c.get("text") for c in express_comps if c["component"] == "Text"} == {
        "Hero: Ada",
        "Hero: Grace",
    }

    direct_out = await v10_exp.transform_to_transport([
        _v10_create_surface(
            "s_env",
            None,
            {
                "id": "good",
                "component": "AsyncHeroCard",
                "@catalogId": v10_exp.macro_catalog_id,
                "@accessibility": {"label": "Good hero"},
                "@metadata": {"extensions": {"trace": {"id": 1}}},
                "name": "Linus",
            },
            {
                "id": "bad",
                "component": "AsyncHeroCard",
                "@catalogId": v10_exp.macro_catalog_id,
                "name": "Broken",
                "should_fail": True,
            },
        )
    ])
    env_comps = direct_out[0].create_surface.components
    assert env_comps is not None
    by_id = {c["id"]: c for c in env_comps}
    assert by_id["good"]["component"] == "Card"
    assert by_id["good"]["@catalogId"] == basic_cat.catalog_id
    assert by_id["good"]["@accessibility"] == {"label": "Good hero"}
    assert by_id["good"]["@metadata"] == {"extensions": {"trace": {"id": 1}}}
    assert by_id["bad"]["component"] == "AsyncHeroCard"


@pytest.mark.asyncio
async def test_async_macros_edge_cases_slots_bound_method_rollback_and_mixed_passthrough():
    """Covers __slots__/bound-method callables, inherited docstrings, sync rollback, mixed passthrough, and async generators."""

    class BaseCallable:
        __slots__ = ()

        async def __call__(self, title: str) -> builder_v1_0.Text:
            """Inherited callable doc."""
            return builder_v1_0.Text(text=title)

    class SlotsCallable(BaseCallable):
        __slots__ = ("_prefix",)

        def __init__(self, prefix: str) -> None:
            self._prefix = prefix

        async def __call__(self, title: str) -> builder_v1_0.Text:
            await asyncio.sleep(0)
            return builder_v1_0.Text(text=f"{self._prefix}:{title}")

    class Service:

        async def render_item(self, title: str) -> builder_v1_0.Text:
            """Bound method doc."""
            await asyncio.sleep(0)
            return builder_v1_0.Text(text=f"svc:{title}")

    slots_obj = SlotsCallable("S")
    assert not hasattr(slots_obj, "__dict__")
    slots_macro = macro(slots_obj)
    bound_macro = macro(Service().render_item)
    assert slots_macro.__a2ui_macro__.description == "Inherited callable doc."
    assert bound_macro.__a2ui_macro__.description == "Bound method doc."

    @macro
    def SyncFail(label: str) -> builder_v1_0.Text:
        raise RuntimeError(f"sync-boom:{label}")

    @macro
    async def AsyncGen(label: str):
        yield builder_v1_0.Text(text=label)

    mixed_exp = MacroExpander(
        [slots_macro, bound_macro, SyncFail], on_error="passthrough"
    )
    mixed_out = await mixed_exp.transform_to_transport([
        _v10_update_surface(
            "main",
            {"id": "c1", "component": "SlotsCallable", "title": "ok"},
            {"id": "c2", "component": "RenderItem", "title": "hi"},
            {"id": "c3", "component": "SyncFail", "label": "nope"},
        )
    ])
    mixed_comps = mixed_out[0].update_components.components
    assert [(c["id"], c["component"], c.get("text")) for c in mixed_comps] == [
        ("c1", "Text", "S:ok"),
        ("c2", "Text", "svc:hi"),
        ("c3", "SyncFail", None),
    ]

    # Async generator function is rejected under on_error="raise"
    gen_exp = MacroExpander([AsyncGen], on_error="raise")
    with pytest.raises(A2uiValidationError, match="ComponentBuilderNode"):
        await gen_exp.transform_to_transport([
            _v10_update_surface(
                "main", {"id": "g1", "component": "AsyncGen", "label": "x"}
            )
        ])

    # Failing batch does not persist any surface state
    cat_a = "https://example.com/sync_cat_a.json"
    sync_exp = MacroExpander(
        [SyncFail],
        catalog_id=cat_a,
        on_error="raise",
    )
    with pytest.raises(A2uiValidationError, match="sync-boom"):
        await sync_exp.transform_to_transport([
            _v10_create_surface("s_sync_fail", cat_a),
            _v10_update_surface(
                "s_sync_fail", {"id": "f1", "component": "SyncFail", "label": "x"}
            ),
        ])
    follow = await sync_exp.transform_to_transport([
        _v10_update_surface(
            "s_sync_fail", {"id": "f2", "component": "SyncFail", "label": "y"}
        )
    ])
    assert follow[0].update_components.components[0]["component"] == "SyncFail"


@pytest.mark.asyncio
async def test_async_parallel_siblings_prevent_id_collisions():
    """Parallel async siblings coordinate emitted IDs sequentially during flattening."""
    started_a = asyncio.Event()
    started_b = asyncio.Event()

    @macro
    async def MacroA() -> builder_v1_0.Card:
        started_a.set()
        await asyncio.wait_for(started_b.wait(), timeout=2.0)
        return builder_v1_0.Card(child=builder_v1_0.Text(id="b__text_1", text="from-a"))

    @macro
    async def MacroB() -> builder_v1_0.Card:
        started_b.set()
        await asyncio.wait_for(started_a.wait(), timeout=2.0)
        return builder_v1_0.Card(child=builder_v1_0.Text(text="from-b"))

    @macro
    async def AnonymousCard(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    exp = MacroExpander([MacroA, MacroB, AnonymousCard])

    # 1. Distinct sibling IDs with `__`-prefix overlap (a -> a__b__text_1 vs a__b).
    overlap_msg = _v10_update_surface(
        "s1",
        {"id": "a", "component": "MacroA", "@catalogId": exp.macro_catalog_id},
        {"id": "a__b", "component": "MacroB", "@catalogId": exp.macro_catalog_id},
    )
    overlap_out = await exp.transform_to_transport([overlap_msg])
    overlap_ids = [c["id"] for c in overlap_out[0].update_components.components]
    assert len(overlap_ids) == len(set(overlap_ids)), f"Duplicate IDs: {overlap_ids}"
    assert "a__b__text_1" in overlap_ids
    assert "a__b__text_2" in overlap_ids

    # 2. Multiple sibling macros without explicit id (instance_id=None).
    anon_msg = _v10_update_surface(
        "s1",
        {
            "component": "AnonymousCard",
            "@catalogId": exp.macro_catalog_id,
            "label": "one",
        },
        {
            "component": "AnonymousCard",
            "@catalogId": exp.macro_catalog_id,
            "label": "two",
        },
    )
    anon_out = await exp.transform_to_transport([anon_msg])
    anon_ids = [c["id"] for c in anon_out[0].update_components.components]
    assert len(anon_ids) == len(set(anon_ids)), f"Duplicate IDs: {anon_ids}"


@pytest.mark.asyncio
async def test_callable_object_docstrings_and_wrapped_async_signature_composition():
    """Verifies callable-object class docstrings, partialmethod __call__, and wrapped async metadata."""

    class DocOnClass:
        """Class-level macro description.

        Args:
            label: Label from class docstring.
        """

        async def __call__(self, label: str) -> builder_v1_0.Text:
            return builder_v1_0.Text(text=label)

    class UndocumentedCallable:

        async def __call__(self, label: str) -> builder_v1_0.Text:
            return builder_v1_0.Text(text=label)

    class PartialMethodCallable:

        async def _render(self, prefix: str, label: str) -> builder_v1_0.Text:
            return builder_v1_0.Text(text=f"{prefix}:{label}")

        __call__ = functools.partialmethod(_render, "PM")

    class KeywordPartialMethodCallable:

        async def _render(self, label: str, prefix: str = "") -> builder_v1_0.Text:
            """Renders a prefixed label."""
            return builder_v1_0.Text(text=f"{prefix}:{label}")

        __call__ = functools.partialmethod(_render, prefix="KW")

    class AsyncSlotsCallable:
        __slots__ = ("tag",)

        def __init__(self, tag: str) -> None:
            self.tag = tag

        async def __call__(self, label: str, size: str = "md") -> builder_v1_0.Text:
            return builder_v1_0.Text(text=f"{self.tag}:{size}:{label}")

    class AsyncService:

        async def render_item(
            self, label: str, theme: str = "light"
        ) -> builder_v1_0.Text:
            return builder_v1_0.Text(text=f"{theme}:{label}")

    async def base_card(label: str, theme: str, size: str = "md") -> builder_v1_0.Text:
        return builder_v1_0.Text(text=f"{theme}:{size}:{label}")

    doc_macro = macro("DocClassMacro")(DocOnClass())
    undoc_macro = macro("UndocCallableMacro")(UndocumentedCallable())
    pm_macro = macro("PartialMethodMacro")(PartialMethodCallable())
    kw_pm_macro = macro("KeywordPartialMethodMacro")(KeywordPartialMethodCallable())
    slots_macro = macro("AsyncSlotsMacro")(AsyncSlotsCallable("S"))
    bound_macro = macro("AsyncBoundMacro")(AsyncService().render_item)
    dark_macro = macro("DarkCard")(functools.partial(base_card, theme="dark"))

    # Wrapped async callables must preserve coroutine-function status and filtered signature.
    for wrapped in (slots_macro, bound_macro, dark_macro):
        assert inspect.iscoroutinefunction(wrapped)

    assert list(inspect.signature(dark_macro).parameters) == ["label", "size"]
    assert list(inspect.signature(slots_macro).parameters) == ["label", "size"]
    assert list(inspect.signature(bound_macro).parameters) == ["label", "theme"]

    # Composing a wrapped macro via another partial or re-decorating preserves params & v1.0 type.
    large_dark = macro("LargeDarkCard")(functools.partial(dark_macro, size="lg"))
    aliased_bound = macro("AliasedBound")(bound_macro)
    assert inspect.iscoroutinefunction(large_dark)
    assert inspect.iscoroutinefunction(aliased_bound)
    assert list(inspect.signature(large_dark).parameters) == ["label"]

    exp = MacroExpander([
        doc_macro,
        undoc_macro,
        pm_macro,
        slots_macro,
        bound_macro,
        dark_macro,
        large_dark,
        aliased_bound,
    ])
    cat_json = exp.to_catalog().to_json()["components"]

    # Class docstring is used instead of object/type.__call__'s "Call self as a function."
    assert cat_json["DocClassMacro"]["description"] == "Class-level macro description."
    assert (
        cat_json["DocClassMacro"]["properties"]["label"]["description"]
        == "Label from class docstring."
    )
    assert "description" not in cat_json["UndocCallableMacro"]
    assert cat_json["PartialMethodMacro"]["properties"]["label"] == {"type": "string"}
    # The stdlib partialmethod docstring never leaks into the schema.
    assert "description" not in cat_json["PartialMethodMacro"]
    kw_props = (
        MacroExpander([kw_pm_macro])
        .to_catalog()
        .to_json()["components"]["KeywordPartialMethodMacro"]
    )
    assert kw_props["description"] == "Renders a prefixed label."
    assert "prefix" not in kw_props["properties"]
    kw_exp = MacroExpander([kw_pm_macro])
    assert (await kw_exp.expand_macro("KeywordPartialMethodMacro", {"label": "a"}))[0][
        "text"
    ] == "KW:a"
    with pytest.raises(A2uiValidationError):
        await kw_exp.expand_macro(
            "KeywordPartialMethodMacro", {"label": "a", "prefix": "HIJACK"}
        )
    assert list(cat_json["LargeDarkCard"]["properties"]) == ["component", "label"]
    assert list(cat_json["AliasedBound"]["properties"]) == [
        "component",
        "label",
        "theme",
    ]

    assert (await exp.expand_macro("PartialMethodMacro", {"label": "ok"}))[0][
        "text"
    ] == "PM:ok"
    assert (await exp.expand_macro("LargeDarkCard", {"label": "hi"}))[0][
        "text"
    ] == "dark:lg:hi"
    assert (await exp.expand_macro("AliasedBound", {"label": "yo"}))[0][
        "text"
    ] == "light:yo"


@pytest.mark.asyncio
async def test_async_external_cancellation_multi_sibling_and_passthrough_semaphore_release():
    """Covers external cancel across multiple siblings and semaphore release on passthrough error."""
    both_started = 0
    all_started = asyncio.Event()
    cancelled_ids: list[str] = []

    @macro
    async def Waiter(tag: str) -> builder_v1_0.Text:
        nonlocal both_started
        both_started += 1
        if both_started == 2:
            all_started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled_ids.append(tag)
            raise
        return builder_v1_0.Text(text=tag)

    cancel_exp = MacroExpander([Waiter])
    cancel_msg = _v10_update_surface(
        "s1",
        {
            "id": "w1",
            "component": "Waiter",
            "@catalogId": cancel_exp.macro_catalog_id,
            "tag": "1",
        },
        {
            "id": "w2",
            "component": "Waiter",
            "@catalogId": cancel_exp.macro_catalog_id,
            "tag": "2",
        },
    )
    task = asyncio.create_task(cancel_exp.transform_to_transport([cancel_msg]))
    await asyncio.wait_for(all_started.wait(), timeout=2.0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert sorted(cancelled_ids) == ["1", "2"]

    # max_concurrency=1 + on_error="passthrough": first sibling raises, semaphore releases cleanly.
    @macro
    async def SometimesFails(label: str) -> builder_v1_0.Text:
        if label == "boom":
            raise RuntimeError("boom")
        return builder_v1_0.Text(text=f"ok:{label}")

    pt_exp = MacroExpander([SometimesFails], on_error="passthrough")
    pt_msg = _v10_update_surface(
        "s1",
        {
            "id": "f1",
            "component": "SometimesFails",
            "@catalogId": pt_exp.macro_catalog_id,
            "label": "boom",
        },
        {
            "id": "f2",
            "component": "SometimesFails",
            "@catalogId": pt_exp.macro_catalog_id,
            "label": "good",
        },
    )
    pt_out = await pt_exp.transform_to_transport([pt_msg], max_concurrency=1)
    pt_by_id = {c["id"]: c for c in pt_out[0].update_components.components}
    assert pt_by_id["f1"]["component"] == "SometimesFails"
    assert pt_by_id["f2"]["component"] == "Text"
    assert pt_by_id["f2"]["text"] == "ok:good"


@pytest.mark.asyncio
async def test_async_cancellation_lets_sibling_cleanup_finish_and_stops_queued_siblings():
    """One outer cancel never interrupts a sibling's async cleanup; a failure stops queued siblings."""
    started = asyncio.Event()
    cleanup_done: list[str] = []

    @macro
    async def SlowCleanup(tag: str) -> builder_v1_0.Text:
        try:
            if tag == "slow":
                started.set()
            await asyncio.Event().wait()
        finally:
            if tag == "slow":
                # Async teardown that a second cancellation would abort.
                await asyncio.sleep(0.05)
                cleanup_done.append(tag)
        return builder_v1_0.Text(text=tag)

    exp = MacroExpander([SlowCleanup])
    msg = _v10_update_surface(
        "s1",
        {
            "id": "a",
            "component": "SlowCleanup",
            "@catalogId": exp.macro_catalog_id,
            "tag": "fast",
        },
        {
            "id": "b",
            "component": "SlowCleanup",
            "@catalogId": exp.macro_catalog_id,
            "tag": "slow",
        },
    )
    task = asyncio.create_task(exp.transform_to_transport([msg]))
    await asyncio.wait_for(started.wait(), timeout=2.0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert cleanup_done == ["slow"]

    # With max_concurrency=1, a failing sibling stops siblings still queued on the semaphore.
    ran: list[str] = []

    @macro
    async def Queued(tag: str) -> builder_v1_0.Text:
        ran.append(tag)
        if tag == "boom":
            raise RuntimeError("boom")
        return builder_v1_0.Text(text=tag)

    q_exp = MacroExpander([Queued])
    q_msg = _v10_update_surface(
        "s1",
        *[
            {
                "id": f"q{i}",
                "component": "Queued",
                "@catalogId": q_exp.macro_catalog_id,
                "tag": tag,
            }
            for i, tag in enumerate(["boom", "two", "three"])
        ],
    )
    with pytest.raises(A2uiValidationError, match="boom"):
        await q_exp.transform_to_transport([q_msg], max_concurrency=1)
    assert ran == ["boom"]


@pytest.mark.asyncio
async def test_enum_params_reject_members_of_other_enums():
    """A foreign IntEnum member equal by value is rejected, never converted."""

    class Priority(IntEnum):
        LOW = 1

    class Severity(IntEnum):
        INFO = 1

    @macro
    def Prioritized(priority: Priority) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=priority.name)

    exp = MacroExpander([Prioritized])
    with pytest.raises(A2uiValidationError, match="invalid enum value"):
        await exp.expand_macro("Prioritized", {"priority": Severity.INFO})
    out = await exp.expand_macro("Prioritized", {"priority": 1})
    assert out[0]["text"] == "LOW"
