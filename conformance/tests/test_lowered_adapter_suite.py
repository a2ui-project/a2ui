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

"""Tests that the lowered v0.9 adapter suite is up to date."""

from pathlib import Path
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(REPO_ROOT / "conformance" / "scripts"))

import lower_adapter_suite  # noqa: E402


def test_lowered_adapter_suite_up_to_date() -> None:
    """Verifies that conformance/adapter/adapter_conformance_v0_9.yaml matches lower_adapter_suite.py."""
    lower_adapter_suite.main(check=True)


def test_strip_v10_accessibility_preserves_components_and_references() -> None:
    """Keeps components with only v1.0 accessibility fields so child, view-tree, and cross-step references stay valid."""
    case: dict[str, Any] = {
        "name": "accessibility_child_and_cross_step",
        "description": (
            "Verifies AccessibilityAttributes (label, description, live, hidden)."
        ),
        "protocolVersion": "1.0",
        "steps": [
            {
                "op": "process_messages",
                "messages": [{
                    "version": "1.0",
                    "createSurface": {
                        "surfaceId": "s1",
                        "catalogId": lower_adapter_suite.V10_BASIC_CATALOG_ID,
                        "components": [
                            {
                                "id": "root",
                                "component": "Card",
                                "child": "hidden_body",
                                "@accessibility": {"hidden": True},
                            },
                            {
                                "id": "hidden_body",
                                "component": "Column",
                                "children": ["live_status", "mixed_btn"],
                                "@accessibility": {"hidden": True},
                            },
                            {
                                "id": "live_status",
                                "component": "Text",
                                "text": "Syncing",
                                "@accessibility": {"live": "polite"},
                            },
                            {
                                "id": "mixed_btn",
                                "component": "Button",
                                "child": "mixed_btn_text",
                                "@accessibility": {
                                    "label": "Save",
                                    "description": "Saves draft",
                                    "live": "assertive",
                                    "hidden": False,
                                },
                            },
                            {
                                "id": "mixed_btn_text",
                                "component": "Text",
                                "text": "Save",
                            },
                        ],
                    },
                }],
                "expectViewTree": {
                    "id": "root",
                    "type": "Card",
                    "children": [{
                        "id": "hidden_body",
                        "type": "Column",
                        "children": [
                            {"id": "live_status", "type": "Text"},
                            {"id": "mixed_btn", "type": "Button"},
                        ],
                    }],
                },
                "expectAccessibilityTree": {
                    "root": {"hidden": True},
                    "hidden_body": {"hidden": True},
                    "live_status": {"live": "polite"},
                    "mixed_btn": {
                        "label": "Save",
                        "description": "Saves draft",
                        "live": "assertive",
                        "hidden": False,
                        "role": "button",
                    },
                },
            },
            {
                "op": "process_messages",
                "messages": [{
                    "version": "1.0",
                    "updateComponents": {
                        "surfaceId": "s1",
                        "components": [{
                            "id": "live_status",
                            "component": "Text",
                            "text": "Done",
                            "@accessibility": {"live": "assertive"},
                        }],
                    },
                }],
                "expectAccessibilityTree": {
                    "live_status": {"live": "assertive"},
                },
            },
        ],
    }

    lowered = lower_adapter_suite.lower_case(case)
    assert lowered is not None
    assert (
        lowered["description"]
        == "Verifies AccessibilityAttributes (label, description)."
    )

    step0 = lowered["steps"][0]
    update_msg = step0["messages"][1]["updateComponents"]
    components_by_id = {c["id"]: c for c in update_msg["components"]}

    # All components and references (root, child slot, children list, expectViewTree) remain intact.
    assert set(components_by_id) == {
        "root",
        "hidden_body",
        "live_status",
        "mixed_btn",
        "mixed_btn_text",
    }
    assert components_by_id["root"]["child"] == "hidden_body"
    assert "accessibility" not in components_by_id["root"]
    assert components_by_id["hidden_body"]["children"] == [
        "live_status",
        "mixed_btn",
    ]
    assert "accessibility" not in components_by_id["hidden_body"]
    assert "accessibility" not in components_by_id["live_status"]
    assert components_by_id["mixed_btn"]["accessibility"] == {
        "label": "Save",
        "description": "Saves draft",
    }
    assert step0["expectViewTree"] == case["steps"][0]["expectViewTree"]
    assert step0["expectAccessibilityTree"] == {
        "mixed_btn": {
            "label": "Save",
            "description": "Saves draft",
            "role": "button",
        }
    }

    # Step 2 keeps its updated component without accessibility and drops the emptied expectAccessibilityTree.
    step1 = lowered["steps"][1]
    step1_comp = step1["messages"][0]["updateComponents"]["components"][0]
    assert step1_comp == {
        "id": "live_status",
        "component": "Text",
        "text": "Done",
    }
    assert "expectAccessibilityTree" not in step1
