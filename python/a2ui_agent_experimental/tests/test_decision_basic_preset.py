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

"""Unit tests for `a2ui.experimental.decision.presets.basic`."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from a2ui.agent import (
    FileSystemCatalogProvider,
    MacroExpander,
    to_message_dicts,
    to_message_models,
    validate_payload,
)
from a2ui.experimental.decision import CatalogDecisionGraph
from a2ui.experimental.decision.gated import (
    extract_gates_and_variants,
    prune_components,
)
from a2ui.experimental.decision.presets.basic import (
    BASIC_ARCHETYPE_TEMPLATES,
    BASIC_BLOCK_MACROS,
    BASIC_BLOCK_REQUIRED_PRIMITIVES,
    BASIC_CATALOG_ID,
    BASIC_CATALOG_PRESET,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
BASIC_CATALOG_PATH = REPO_ROOT / "catalogs" / "basic" / "v1" / "catalog.json"

EXPECTED_BLOCK_NAMES: tuple[str, ...] = (
    "Banner",
    "Headline",
    "Prose",
    "Facts",
    "Collection",
    "Comparison",
    "Form",
    "Groups",
    "Steps",
    "Timeline",
    "Outcome",
    "Actions",
    "Picture",
    "Filters",
    "Compose",
    "Conversation",
)

EXPECTED_ARCHETYPE_IDS: tuple[str, ...] = (
    "feed",
    "compare",
    "dashboard",
    "detail",
    "result",
    "confirm",
    "checkout",
    "form",
    "settings",
    "guide",
    "article",
    "timeline",
    "location",
    "chat",
)

_FULL_MACRO_CASES: dict[str, dict[str, Any]] = {
    "Banner": {
        "title": {"@path": "/alert/title"},
        "message": {"@path": "/alert/message"},
        "tone": "warning",
        "action": {"event": {"name": "dismiss", "context": {"id": "/alert/id"}}},
        "action_label": "Dismiss",
    },
    "Headline": {
        "title": {"@path": "/title"},
        "subtitle": {"@path": "/subtitle"},
        "kicker": "Section",
        "badge": {"@path": "/status"},
        "show_divider": True,
    },
    "Prose": {
        "body": {"@path": "/body"},
        "heading": "Summary",
        "caption": "Updated today",
    },
    "Facts": {
        "heading": "Metrics",
        "labels": ["Service", "Latency"],
        "values": [{"@path": "/service"}, {"@path": "/latency"}],
    },
    "Collection": {
        "title": "Recent Items",
        "items": [{"@path": "/items/0/name"}, {"@path": "/items/1/name"}],
        "labels": ["Primary", "Secondary"],
        "direction": "vertical",
    },
    "Comparison": {
        "title": "Plans",
        "options": [{"@path": "/plans/0/price"}, {"@path": "/plans/1/price"}],
        "labels": ["Basic", "Pro"],
    },
    "Form": {
        "title": "Edit Profile",
        "field_labels": ["Name", "Email"],
        "field_values": [{"@path": "/user/name"}, {"@path": "/user/email"}],
        "numeric_labels": ["Volume"],
        "numeric_values": [{"@path": "/user/volume"}],
        "toggle": {"@path": "/user/notify"},
        "toggle_label": "Notifications",
        "submit_action": {"event": {"name": "save_profile"}},
        "submit_label": "Save",
    },
    "Groups": {
        "title": "Sections",
        "group_titles": ["Overview", "Details"],
        "group_bodies": [{"@path": "/overview"}, {"@path": "/details"}],
    },
    "Steps": {
        "title": "Onboarding",
        "steps": ["Create account", {"@path": "/nextStep"}],
        "labels": ["Step 1", "Step 2"],
    },
    "Timeline": {
        "title": "Activity",
        "events": [{"@path": "/events/0/summary"}, {"@path": "/events/1/summary"}],
        "labels": ["10:00", "10:05"],
    },
    "Outcome": {
        "title": {"@path": "/outcome/title"},
        "status": "success",
        "summary": {"@path": "/outcome/summary"},
        "action": {"event": {"name": "continue"}},
        "action_label": "Continue",
    },
    "Actions": {
        "actions": [
            {"event": {"name": "approve", "userMessage": "Approve"}},
            {"event": {"name": "reject"}},
        ],
        "labels": ["Approve", "Reject"],
        "primary_first": True,
        "justify": "end",
    },
    "Picture": {
        "url": {"@path": "/image/url"},
        "description": {"@path": "/image/alt"},
        "caption": {"@path": "/image/caption"},
        "variant": "mediumFeature",
        "fit": "cover",
    },
    "Filters": {
        "query": {"@path": "/filter/query"},
        "query_label": "Search",
        "option_labels": ["Open", "Closed"],
        "selected": {"@path": "/filter/selected"},
        "multiple": True,
        "display_style": "chips",
    },
    "Compose": {
        "value": {"@path": "/draft"},
        "label": "Reply",
        "placeholder": "Write a reply...",
        "send_action": {"event": {"name": "send_reply"}},
        "send_label": "Send",
    },
    "Conversation": {
        "title": "Thread",
        "messages": [{"@path": "/messages/0/text"}, {"@path": "/messages/1/text"}],
        "senders": ["User", "Assistant"],
    },
}

_MINIMAL_MACRO_CASES: dict[str, dict[str, Any]] = {
    "Banner": {"title": {"@path": "/title"}},
    "Headline": {"title": {"@path": "/title"}, "show_divider": False},
    "Prose": {"body": {"@path": "/body"}},
    "Facts": {},
    "Collection": {},
    "Comparison": {},
    "Form": {},
    "Groups": {},
    "Steps": {},
    "Timeline": {},
    "Outcome": {"title": {"@path": "/title"}},
    "Actions": {},
    "Picture": {"url": {"@path": "/url"}},
    "Filters": {},
    "Compose": {},
    "Conversation": {},
}


def _load_basic_catalog() -> Any:
    return FileSystemCatalogProvider(str(BASIC_CATALOG_PATH)).load()


def test_preset_exports_and_catalog_metadata() -> None:
    assert BASIC_CATALOG_PRESET.catalog_id == BASIC_CATALOG_ID
    assert (
        BASIC_CATALOG_ID
        == "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
    )
    assert len(BASIC_BLOCK_MACROS) == 16
    assert len(BASIC_ARCHETYPE_TEMPLATES) == 14
    assert set(BASIC_BLOCK_REQUIRED_PRIMITIVES.keys()) == set(EXPECTED_BLOCK_NAMES)
    assert tuple(t.id for t in BASIC_ARCHETYPE_TEMPLATES) == EXPECTED_ARCHETYPE_IDS

    basic_catalog = _load_basic_catalog()
    macro_catalog = MacroExpander(
        BASIC_BLOCK_MACROS,
        catalog_id=BASIC_CATALOG_PRESET.catalog_id,
        base_catalogs=[basic_catalog],
    ).to_catalog()
    assert tuple(macro_catalog.components.keys()) == EXPECTED_BLOCK_NAMES

    valid_basic_primitives = set(basic_catalog.components.keys())
    for name, primitives in BASIC_BLOCK_REQUIRED_PRIMITIVES.items():
        assert primitives, f"Macro {name!r} must declare required primitives."
        assert primitives <= valid_basic_primitives, (
            f"Macro {name!r} declared unknown primitives:"
            f" {sorted(primitives - valid_basic_primitives)}"
        )


@pytest.mark.parametrize("macro_name", EXPECTED_BLOCK_NAMES)
def test_every_block_macro_expands_and_validates(macro_name: str) -> None:
    basic_catalog = _load_basic_catalog()
    expander = MacroExpander(
        BASIC_BLOCK_MACROS,
        catalog_id=BASIC_CATALOG_PRESET.catalog_id,
        base_catalogs=[basic_catalog],
        on_error="raise",
    )

    for label, props in (
        ("full", _FULL_MACRO_CASES[macro_name]),
        ("minimal", _MINIMAL_MACRO_CASES[macro_name]),
    ):
        messages = to_message_models([
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": BASIC_CATALOG_PRESET.catalog_id,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s1",
                    "components": [
                        {"id": "root", "component": macro_name, **props},
                    ],
                },
            },
        ])
        expanded = expander.transform_to_transport(messages)
        validate_payload([basic_catalog], expanded)

        dumped = to_message_dicts(expanded)
        emitted_types = {
            c["component"] for c in dumped[1]["updateComponents"]["components"]
        }
        assert macro_name not in emitted_types
        declared = BASIC_BLOCK_REQUIRED_PRIMITIVES[macro_name]
        assert emitted_types <= declared, (
            f"{macro_name} ({label}) emitted undeclared primitives:"
            f" {sorted(emitted_types - declared)}"
        )
        if label == "full":
            assert emitted_types == declared, (
                f"{macro_name} (full) emitted {sorted(emitted_types)}, expected"
                f" {sorted(declared)}"
            )


def test_macro_placement_hints_in_decision_graph() -> None:
    basic_catalog = _load_basic_catalog()
    augmented = MacroExpander(
        BASIC_BLOCK_MACROS,
        catalog_id=BASIC_CATALOG_PRESET.catalog_id,
        base_catalogs=[basic_catalog],
    ).transform_to_inference_catalog(basic_catalog)
    graph = CatalogDecisionGraph(
        [augmented], default_catalog_id=BASIC_CATALOG_PRESET.catalog_id
    )
    for name in EXPECTED_BLOCK_NAMES:
        spec = graph.get_component(name)
        assert spec is not None
        assert "Column" in spec.allowed_parents


@pytest.mark.parametrize(
    "template",
    BASIC_ARCHETYPE_TEMPLATES,
    ids=[t.id for t in BASIC_ARCHETYPE_TEMPLATES],
)
def test_archetype_templates_parse_prune_and_expand(template: Any) -> None:
    basic_catalog = _load_basic_catalog()
    expander = MacroExpander(
        BASIC_BLOCK_MACROS,
        catalog_id=BASIC_CATALOG_PRESET.catalog_id,
        base_catalogs=[basic_catalog],
        on_error="raise",
    )
    augmented = expander.transform_to_inference_catalog(basic_catalog)
    graph = CatalogDecisionGraph(
        [augmented], default_catalog_id=BASIC_CATALOG_PRESET.catalog_id
    )

    assert template.catalog_id == BASIC_CATALOG_PRESET.catalog_id
    gates, variants = extract_gates_and_variants(template.components)
    assert gates, f"Archetype {template.id!r} should expose optional gated blocks."
    if template.id == "result":
        assert [v.group for v in variants] == ["outcome_status"]
    else:
        assert not variants

    all_off_ids = [g.component_id for g in gates]
    non_default_variants = [opt.component_id for v in variants for opt in v.options[1:]]
    for mode, pruned_ids in (
        ("all_gates_off", [*all_off_ids, *non_default_variants]),
        ("all_gates_on", non_default_variants),
    ):
        kept, pruned = prune_components(
            template.components,
            pruned_ids,
            graph=graph,
            surface_catalog_id=BASIC_CATALOG_PRESET.catalog_id,
        )
        assert kept, f"Archetype {template.id!r} ({mode}) pruned everything."
        if mode == "all_gates_off":
            assert set(all_off_ids) <= set(pruned)
        else:
            assert set(pruned) == set(non_default_variants)

        main_col = next(c for c in kept if c["id"] == "main_col")
        assert main_col[
            "children"
        ], f"Archetype {template.id!r} ({mode}) left main_col empty."

        wire = to_message_models([
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": f"s_{template.id}",
                    "catalogId": BASIC_CATALOG_PRESET.catalog_id,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": f"s_{template.id}",
                    "components": kept,
                },
            },
        ])
        expanded = expander.transform_to_transport(wire)
        validate_payload([basic_catalog], expanded)
