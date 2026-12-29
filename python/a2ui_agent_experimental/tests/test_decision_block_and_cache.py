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

"""Unit tests for Wave 1 DecisionBlock, CatalogPreset, PlanCache, and McpApp binder fix."""

from __future__ import annotations

from pathlib import Path

import pytest

from a2ui.agent import FileSystemCatalogProvider
from a2ui.core import Catalog
from a2ui.experimental.decision import ActionSpec, MockDecisionModel
from a2ui.experimental.decision.binder import ToolPointerBinder
from a2ui.experimental.decision.format import (
    CachedPlan,
    CatalogPreset,
    DecisionBlock,
    PlanCache,
    shape_signature,
)
from a2ui.experimental.decision.payload import inspect_pointers

REPO_ROOT = Path(__file__).resolve().parents[3]
MCP_CATALOG_PATH = REPO_ROOT / "catalogs" / "mcp" / "v1" / "catalog.json"


def test_decision_block_from_mapping_normalizes_fields() -> None:
    block = DecisionBlock.from_mapping({
        "surfaceId": "inc_1",
        "intent": "Inspect checkout latency",
        "title": "Incident 1",
        "payload": {"service": "checkout", "p99Ms": 840},
        "actions": {
            "ack": {"label": "Acknowledge", "context": {"svc": "service"}},
            "close": "Close",
        },
        "mutablePaths": ["service"],
        "exclude": ["/internalId"],
        "labels": {"p99Ms": "p99 (ms)"},
        "layout": ["facts:service,p99Ms"],
    })
    assert block.surface_id == "inc_1"
    assert block.mutable_paths == ("/service",)
    assert block.exclude == ("/internalId",)
    assert block.labels["/p99Ms"] == "p99 (ms)"
    assert [a.id for a in block.actions] == ["ack", "close"]
    assert block.actions[0].context == {"svc": "/service"}


def test_decision_block_delete_surface() -> None:
    block = DecisionBlock.from_mapping({"surfaceId": "s1", "delete": True})
    assert block.delete is True
    assert block.surface_id == "s1"


def test_decision_block_rejects_bad_pointers() -> None:
    with pytest.raises(ValueError, match="exclude"):
        DecisionBlock.from_mapping({
            "surfaceId": "s1",
            "intent": "Show",
            "payload": {},
            "exclude": ["no_leading_slash"],
        })
    with pytest.raises(ValueError, match="newlines"):
        DecisionBlock.from_mapping({
            "surfaceId": "s1",
            "intent": "Show",
            "payload": {},
            "exclude": ["/a\nb"],
        })


def test_catalog_preset_requires_catalog_id() -> None:
    with pytest.raises(ValueError, match="catalog_id"):
        CatalogPreset(catalog_id="  ")
    preset = CatalogPreset(
        catalog_id="urn:example:catalog",
        required_primitives={"Facts": frozenset({"List", "Text"})},
    )
    assert preset.required_primitives["Facts"] == frozenset({"List", "Text"})


def test_plan_cache_hit_miss_and_eviction() -> None:
    cache = PlanCache(max_entries=2)
    p1 = inspect_pointers({"a": "hello", "n": 1})
    p2 = inspect_pointers({"a": "world", "n": 2})
    p3 = inspect_pointers({"a": "world", "n": 2, "extra": True})
    sig1 = shape_signature(p1, actions=(ActionSpec(id="ok", label="OK"),))
    sig2 = shape_signature(p2, actions=(ActionSpec(id="ok", label="OK"),))
    sig3 = shape_signature(p3, actions=(ActionSpec(id="ok", label="OK"),))
    assert sig1 == sig2
    assert sig1 != sig3

    plan1 = CachedPlan(
        surface_id="s1", catalog_id="c1", template_id="detail", signature=sig1
    )
    cache.put(plan1)
    assert cache.matches("s1", sig2) == plan1
    assert cache.matches("s1", sig3) is None

    cache.put(CachedPlan("s2", "c1", "form", sig3))
    cache.put(CachedPlan("s3", "c1", "feed", sig3))
    assert cache.get("s1") is None
    cache.invalidate("s2")
    assert cache.get("s2") is None


def test_mcp_app_bindable_via_public_tool_pointer_binder() -> None:
    mcp_catalog = FileSystemCatalogProvider(str(MCP_CATALOG_PATH)).load()
    binder = ToolPointerBinder(
        MockDecisionModel(),
        transport_catalogs=[mcp_catalog],
        template_catalogs=[mcp_catalog.catalog_id],
    )
    assert f"{mcp_catalog.catalog_id}:McpApp" in binder.target_keys()


def test_action_context_rejects_invalid_falsy_values() -> None:
    with pytest.raises(ValueError, match="context"):
        DecisionBlock.from_mapping({
            "surfaceId": "main",
            "intent": "Submit form",
            "actions": {"submit": {"label": "Submit", "context": []}},
        })


@pytest.mark.parametrize(
    ("raw_block", "match"),
    [
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "actions": {"go": {"label": "Go", "context": {"x": None}}},
            },
            "context",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "actions": {"go": {"label": "Go", "context": {"y": True}}},
            },
            "context",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "actions": {"go": {"label": "Go", "context": {123: "/a"}}},
            },
            "context key",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "actions": {"go": {"label": ["Go"]}},
            },
            "label",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "labels": {None: "Title"},
            },
            "labels",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "labels": {"/a": ["a", "b"]},
            },
            "labels",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": 123,
            },
            "intent",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "title": ["Not a string"],
            },
            "title",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "summary": 42,
            },
            "summary",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "layout": ["facts:a", 123],
            },
            "layout",
        ),
        (
            {
                "surfaceId": "s1",
                "intent": "Show",
                "fallbackDsl": {"dsl": True},
            },
            "fallbackDsl",
        ),
    ],
)
def test_decision_block_rejects_non_string_coercion(
    raw_block: dict[str, object], match: str
) -> None:
    with pytest.raises(ValueError, match=match):
        DecisionBlock.from_mapping(raw_block)


def test_decision_block_rejects_non_bool_flags_and_explicit_falsy_surface_id() -> None:
    with pytest.raises(ValueError, match="delete"):
        DecisionBlock.from_mapping({
            "surfaceId": "s1",
            "intent": "Show",
            "delete": "false",
            "payload": {"a": 1},
        })
    with pytest.raises(ValueError, match="delete"):
        DecisionBlock.from_mapping({
            "surfaceId": "s1",
            "intent": "Show",
            "delete": "0",
        })
    with pytest.raises(ValueError, match="replace"):
        DecisionBlock.from_mapping({
            "surfaceId": "s1",
            "intent": "Show",
            "replace": "false",
        })
    with pytest.raises(ValueError, match="surfaceId"):
        DecisionBlock.from_mapping({
            "surfaceId": "",
            "surface_id": "fallback",
            "intent": "Show",
        })


def test_shape_signature_sensitivity_and_order_invariance() -> None:
    p_label_a = inspect_pointers({"p99Ms": 840}, labels={"/p99Ms": "p99 (ms)"})
    p_label_b = inspect_pointers({"p99Ms": 840}, labels={"/p99Ms": "Checkout Latency"})
    assert shape_signature(p_label_a) != shape_signature(p_label_b)

    p_img_0 = inspect_pointers(
        {
            "photos": [
                {"imageUrl": "https://example.com/a.png", "name": "A"},
            ]
        }
    )
    p_img_1 = inspect_pointers({
        "photos": [
            {"imageUrl": "", "name": "A"},
            {"imageUrl": "https://example.com/b.png", "name": "B"},
        ]
    })
    assert shape_signature(p_img_0) != shape_signature(p_img_1)

    p_keys_ab = inspect_pointers({"items": [{"a": 1, "b": 2}]})
    p_keys_ba = inspect_pointers({"items": [{"b": 2, "a": 1}]})
    assert shape_signature(p_keys_ab) == shape_signature(p_keys_ba)

    base = inspect_pointers({"x": 1, "y": 2})
    sig_approve = shape_signature(
        base, actions=(ActionSpec(id="act", label="Approve", context={"v": "/x"}),)
    )
    sig_reject = shape_signature(
        base, actions=(ActionSpec(id="act", label="Reject", context={"v": "/x"}),)
    )
    sig_ctx = shape_signature(
        base, actions=(ActionSpec(id="act", label="Approve", context={"v": "/y"}),)
    )
    assert sig_approve != sig_reject
    assert sig_approve != sig_ctx

    assert shape_signature(base, mutable_paths=("/x", "/x")) == shape_signature(
        base, mutable_paths=("/x",)
    )


def test_plan_cache_matches_checks_catalog_id_and_does_not_promote_misses() -> None:
    cache = PlanCache(max_entries=2)
    sig_a = shape_signature(inspect_pointers({"a": 1}))
    sig_b = shape_signature(inspect_pointers({"b": "x"}))
    plan_s1 = CachedPlan(
        surface_id="s1", catalog_id="cat_1", template_id="t1", signature=sig_a
    )
    plan_s2 = CachedPlan(
        surface_id="s2", catalog_id="cat_1", template_id="t2", signature=sig_a
    )
    cache.put(plan_s1)
    cache.put(plan_s2)

    # Miss on s1 (wrong signature and wrong catalog_id) must not promote s1.
    assert cache.matches("s1", sig_b) is None
    assert cache.matches("s1", sig_a, catalog_id="cat_2") is None
    assert cache.matches("s1", sig_a, catalog_id="cat_1") == plan_s1

    # s2 is now LRU; a miss on s2 must not promote it ahead of s1.
    assert cache.matches("s2", sig_b) is None
    cache.put(
        CachedPlan(
            surface_id="s3", catalog_id="cat_1", template_id="t3", signature=sig_a
        )
    )
    assert cache.get("s2") is None
    assert cache.get("s1") == plan_s1


def test_structured_slot_components_rejected_unless_supported_slot_exists() -> None:
    custom_catalog = Catalog.from_json(
        {
            "catalogId": "urn:test:structured",
            "protocolVersion": "1.0",
            "components": {
                "OnlyOptionalStructured": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "OnlyOptionalStructured"},
                        "config": {
                            "type": "object",
                            "properties": {"flag": {"type": "boolean"}},
                        },
                    },
                    "required": ["component"],
                },
                "RequiredStructured": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "RequiredStructured"},
                        "title": {"type": "string"},
                        "config": {
                            "type": "object",
                            "properties": {"flag": {"type": "boolean"}},
                        },
                    },
                    "required": ["component", "title", "config"],
                },
            },
        },
        protocol_version="1.0",
    )
    binder = ToolPointerBinder(
        MockDecisionModel(),
        transport_catalogs=[custom_catalog],
        template_catalogs=[custom_catalog.catalog_id],
    )
    assert (
        f"{custom_catalog.catalog_id}:OnlyOptionalStructured"
        not in binder.target_keys()
    )
    assert f"{custom_catalog.catalog_id}:RequiredStructured" not in binder.target_keys()


@pytest.mark.asyncio
async def test_mcp_app_end_to_end_bind_tool_output_skips_optional_structured() -> None:
    mcp_catalog = FileSystemCatalogProvider(str(MCP_CATALOG_PATH)).load()
    target_key = f"{mcp_catalog.catalog_id}:McpApp"
    model = MockDecisionModel()
    binder = ToolPointerBinder(
        model,
        transport_catalogs=[mcp_catalog],
        template_catalogs=[mcp_catalog.catalog_id],
    )
    result = await binder.bind_tool_output(
        "Render the interactive chart app",
        "fetch_mcp_app",
        {"html": "<html><body>Hi</body></html>", "title": "Chart App"},
    )
    assert not result.abstained
    assert result.target_id == target_key
    dumped = [m.model_dump(by_alias=True, exclude_none=True) for m in result.messages]
    update_msgs = [m["updateComponents"] for m in dumped if "updateComponents" in m]
    assert len(update_msgs) == 1
    root = update_msgs[0]["components"][0]
    assert root["component"] == "McpApp"
    assert root["htmlContent"] == {"@path": "/html"}
    for structured_prop in (
        "allowedTools",
        "allowedFunctions",
        "data",
        "csp",
        "permissions",
    ):
        assert structured_prop not in root


def test_shape_signature_rejects_bare_string_sequences() -> None:
    ptrs = inspect_pointers({"ab": 1})
    with pytest.raises(TypeError, match="mutable_paths"):
        shape_signature(ptrs, mutable_paths="/ab")
    with pytest.raises(TypeError, match="layout"):
        shape_signature(ptrs, layout="facts")


def test_plan_cache_matches_distinguishes_explicit_none_catalog_id() -> None:
    cache = PlanCache()
    sig = shape_signature(inspect_pointers({"a": 1}))
    single_cat = CachedPlan(
        "s1", catalog_id="urn:cat:a", template_id="t1", signature=sig
    )
    cache.put(single_cat)

    assert cache.matches("s1", sig) == single_cat
    assert cache.matches("s1", sig, catalog_id="urn:cat:a") == single_cat
    assert cache.matches("s1", sig, catalog_id=None) is None

    multi_cat = CachedPlan("s2", catalog_id=None, template_id="t2", signature=sig)
    cache.put(multi_cat)
    assert cache.matches("s2", sig) == multi_cat
    assert cache.matches("s2", sig, catalog_id=None) == multi_cat
    assert cache.matches("s2", sig, catalog_id="urn:cat:a") is None


def test_binder_skips_optional_structured_slot_with_empty_enum_branch() -> None:
    custom_catalog = Catalog.from_json(
        {
            "catalogId": "urn:test:opt-structured-enum",
            "protocolVersion": "1.0",
            "components": {
                "Widget": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Widget"},
                        "title": {"$ref": "common_types.json#/$defs/DynamicString"},
                        "mode": {
                            "enum": ["", "auto"],
                            "oneOf": [
                                {"enum": ["", "auto"]},
                                {
                                    "type": "object",
                                    "properties": {"custom": {"type": "string"}},
                                },
                            ],
                        },
                    },
                    "required": ["component", "title"],
                }
            },
        },
        protocol_version="1.0",
    )
    binder = ToolPointerBinder(
        MockDecisionModel(),
        transport_catalogs=[custom_catalog],
        template_catalogs=[custom_catalog.catalog_id],
    )
    assert f"{custom_catalog.catalog_id}:Widget" in binder.target_keys()
