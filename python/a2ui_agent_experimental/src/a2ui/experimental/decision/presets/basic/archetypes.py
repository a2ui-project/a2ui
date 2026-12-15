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

"""Built-in A2UI v1.0 Basic catalog archetype templates composed from block macros."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from ...gated import GATE_EXTENSION_KEY, VARIANT_EXTENSION_KEY, GatedTemplateSpec

BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"


def _gate_meta(condition: str, *, threshold: float = 0.5) -> dict[str, Any]:
    """Builds an `@metadata.extensions` envelope with an `a2ui_gate` entry."""
    return {
        "extensions": {
            GATE_EXTENSION_KEY: {
                "condition": condition,
                "threshold": threshold,
            }
        }
    }


def _block(
    comp_id: str,
    macro_name: str,
    *,
    gate: str | None = None,
    variant_meta: Mapping[str, Any] | None = None,
    **props: Any,
) -> dict[str, Any]:
    """Constructs one macro component dict with an optional `a2ui_gate` or `a2ui_variant`."""
    comp: dict[str, Any] = {"id": comp_id, "component": macro_name, **props}
    if gate is not None:
        comp["@metadata"] = _gate_meta(gate)
    elif variant_meta is not None:
        comp["@metadata"] = {"extensions": {VARIANT_EXTENSION_KEY: dict(variant_meta)}}
    return comp


def _archetype(
    template_id: str,
    description: str,
    blocks: Sequence[Mapping[str, Any]],
) -> GatedTemplateSpec:
    """Wraps ordered block components inside a `Card(Column(...))` surface root."""
    child_ids = [str(block["id"]) for block in blocks]
    components: tuple[Mapping[str, Any], ...] = (
        {
            "id": "root",
            "component": "Card",
            "@catalogId": BASIC_CATALOG_ID,
            "child": "main_col",
        },
        {
            "id": "main_col",
            "component": "Column",
            "@catalogId": BASIC_CATALOG_ID,
            "children": child_ids,
        },
        *blocks,
    )
    return GatedTemplateSpec(
        id=template_id,
        description=description,
        catalog_id=BASIC_CATALOG_ID,
        components=components,
    )


BASIC_ARCHETYPE_TEMPLATES: tuple[GatedTemplateSpec, ...] = (
    _archetype(
        "feed",
        "Chronological or curated feed of items with optional banner, filters, and"
        " actions.",
        (
            _block(
                "banner",
                "Banner",
                gate=(
                    "Show an announcement or alert banner when a notice or status alert"
                    " is present."
                ),
            ),
            _block("headline", "Headline"),
            _block(
                "filters",
                "Filters",
                gate="Show search or filter controls when the feed supports filtering.",
            ),
            _block("collection", "Collection"),
            _block(
                "actions",
                "Actions",
                gate="Show action buttons when user actions are provided.",
            ),
        ),
    ),
    _archetype(
        "compare",
        "Side-by-side comparison of options with optional metrics, prose summary, and"
        " actions.",
        (
            _block("headline", "Headline"),
            _block("comparison", "Comparison"),
            _block(
                "facts",
                "Facts",
                gate=(
                    "Show structured comparison metrics when key-value facts are"
                    " present."
                ),
            ),
            _block(
                "prose",
                "Prose",
                gate=(
                    "Show narrative comparison commentary when summary prose is"
                    " present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate=(
                    "Show selection or follow-up action buttons when actions are"
                    " provided."
                ),
            ),
        ),
    ),
    _archetype(
        "dashboard",
        "Metrics and status dashboard with optional alert banner, key figures, tabs,"
        " list, and actions.",
        (
            _block(
                "banner",
                "Banner",
                gate=(
                    "Show an alert banner when degraded health, warnings, or errors are"
                    " present."
                ),
                tone="warning",
            ),
            _block("headline", "Headline"),
            _block("facts", "Facts"),
            _block(
                "groups",
                "Groups",
                gate=(
                    "Show tabbed breakdown sections when multiple categories or views"
                    " are present."
                ),
            ),
            _block(
                "collection",
                "Collection",
                gate=(
                    "Show a list of recent events or sub-items when list entries are"
                    " present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate="Show dashboard control actions when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "detail",
        "Single-entity detail view with headline, optional picture, key facts, prose,"
        " and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "picture",
                "Picture",
                gate="Show an image preview when a photo or media URL is present.",
            ),
            _block("facts", "Facts"),
            _block(
                "prose",
                "Prose",
                gate=(
                    "Show extended narrative description when long-form text is"
                    " present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate="Show entity actions when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "result",
        "Outcome summary displaying completion status, optional facts, prose notes, and"
        " actions.",
        (
            _block(
                "outcome_success",
                "Outcome",
                status="success",
                variant_meta={
                    "group": "outcome_status",
                    "name": "success",
                    "description": "Positive completion or success outcome.",
                    "prompt": "Which outcome status matches the result?",
                    "allowNone": False,
                },
            ),
            _block(
                "outcome_warning",
                "Outcome",
                status="warning",
                variant_meta={
                    "group": "outcome_status",
                    "name": "warning",
                    "description": "Warning or partial completion needing attention.",
                },
            ),
            _block(
                "outcome_error",
                "Outcome",
                status="error",
                variant_meta={
                    "group": "outcome_status",
                    "name": "error",
                    "description": "Failure or error outcome.",
                },
            ),
            _block(
                "outcome_info",
                "Outcome",
                status="info",
                variant_meta={
                    "group": "outcome_status",
                    "name": "info",
                    "description": "Neutral informational outcome.",
                },
            ),
            _block(
                "facts",
                "Facts",
                gate=(
                    "Show structured result details when key-value fields are present."
                ),
            ),
            _block(
                "prose",
                "Prose",
                gate="Show additional explanation when narrative notes are present.",
            ),
            _block(
                "actions",
                "Actions",
                gate="Show follow-up action buttons when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "confirm",
        "Confirmation prompt with optional warning banner, headline, key facts, prose,"
        " and actions.",
        (
            _block(
                "banner",
                "Banner",
                gate="Show a warning banner when the action has side effects or risks.",
                tone="warning",
            ),
            _block("headline", "Headline"),
            _block("facts", "Facts"),
            _block(
                "prose",
                "Prose",
                gate=(
                    "Show detailed terms or consequences when explanatory prose is"
                    " present."
                ),
            ),
            _block("actions", "Actions"),
        ),
    ),
    _archetype(
        "checkout",
        "Order review and checkout flow with items, total facts, optional input form,"
        " banner, and actions.",
        (
            _block("headline", "Headline"),
            _block("collection", "Collection"),
            _block("facts", "Facts"),
            _block(
                "form",
                "Form",
                gate=(
                    "Show editable shipping, promo, or payment fields when mutable"
                    " fields are present."
                ),
            ),
            _block(
                "banner",
                "Banner",
                gate=(
                    "Show a promotional or shipping notice banner when an alert is"
                    " present."
                ),
            ),
            _block("actions", "Actions"),
        ),
    ),
    _archetype(
        "form",
        "Structured input form with headline, optional guidance banner, editable"
        " fields, and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "banner",
                "Banner",
                gate=(
                    "Show an instructional or validation banner when guidance or"
                    " warnings are present."
                ),
            ),
            _block("form", "Form"),
            _block(
                "actions",
                "Actions",
                gate="Show form action buttons when external actions are provided.",
            ),
        ),
    ),
    _archetype(
        "settings",
        "Preferences and settings panel with headline, controls form, optional tabs,"
        " and actions.",
        (
            _block("headline", "Headline"),
            _block("form", "Form"),
            _block(
                "groups",
                "Groups",
                gate=(
                    "Show tabbed settings categories when multiple preference groups"
                    " are present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate="Show save or reset action buttons when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "guide",
        "Step-by-step guide with headline, optional overview prose, ordered steps,"
        " banner, and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "prose",
                "Prose",
                gate=(
                    "Show an introductory overview when background narrative is"
                    " present."
                ),
            ),
            _block("steps", "Steps"),
            _block(
                "banner",
                "Banner",
                gate=(
                    "Show a callout tip or warning banner when prerequisites or"
                    " cautions apply."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate=(
                    "Show follow-up action buttons when interactive steps are provided."
                ),
            ),
        ),
    ),
    _archetype(
        "article",
        "Long-form article view with headline, optional cover picture, prose body,"
        " facts, and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "picture",
                "Picture",
                gate="Show a cover image when a hero image URL is present.",
                variant="header",
            ),
            _block("prose", "Prose"),
            _block(
                "facts",
                "Facts",
                gate=(
                    "Show article metadata or key takeaways when structured attributes"
                    " are present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate="Show reader actions when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "timeline",
        "Chronological event log with headline, optional filters, timeline entries,"
        " prose, and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "filters",
                "Filters",
                gate="Show filter controls when timeline events can be filtered.",
            ),
            _block("timeline", "Timeline"),
            _block(
                "prose",
                "Prose",
                gate="Show a summary note when narrative commentary is present.",
            ),
            _block(
                "actions",
                "Actions",
                gate="Show follow-up actions when actions are provided.",
            ),
        ),
    ),
    _archetype(
        "location",
        "Place or venue summary with headline, optional photo, address/hours facts,"
        " prose, and actions.",
        (
            _block("headline", "Headline"),
            _block(
                "picture",
                "Picture",
                gate="Show a place photo or map preview when an image URL is present.",
            ),
            _block("facts", "Facts"),
            _block(
                "prose",
                "Prose",
                gate=(
                    "Show venue notes or directions when descriptive prose is present."
                ),
            ),
            _block(
                "actions",
                "Actions",
                gate=(
                    "Show location actions such as directions or booking when actions"
                    " are provided."
                ),
            ),
        ),
    ),
    _archetype(
        "chat",
        "Conversational thread with optional header, message conversation list,"
        " composer, and actions.",
        (
            _block(
                "headline",
                "Headline",
                gate=(
                    "Show a conversation header when a thread title or topic is"
                    " present."
                ),
            ),
            _block("conversation", "Conversation"),
            _block(
                "compose",
                "Compose",
                gate="Show a reply composer when the user can send messages.",
            ),
            _block(
                "actions",
                "Actions",
                gate="Show quick-reply or thread actions when actions are provided.",
            ),
        ),
    ),
)

__all__ = [
    "BASIC_ARCHETYPE_TEMPLATES",
    "BASIC_CATALOG_ID",
]
