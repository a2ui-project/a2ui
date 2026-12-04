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
from a2ui.experimental.decision import MockDecisionModel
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
    sig1 = shape_signature(p1, action_ids=("ok",))
    sig2 = shape_signature(p2, action_ids=("ok",))
    sig3 = shape_signature(p3, action_ids=("ok",))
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
