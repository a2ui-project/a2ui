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

"""The state text `ToolPointerBinder` shows the decision model."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, TypeAlias

from a2ui.inference_formats.experimental.decision import ActionSpec, PointerSummary


@dataclass(frozen=True)
class BindingState:
    """What a `StateFormatter` turns into the decision model's state text.

    Attributes:
        intent: User intent or task description for the turn.
        source_name: Name of the tool that produced the payload, or of the
            macro being filled.
        pointers: The payload's bindable JSON Pointers.
        actions: Actions available to bind onto `Action` slots.
        context: Extra context the caller passed to the binder, such as user
            preferences or a locale.
    """

    intent: str
    source_name: str
    pointers: tuple[PointerSummary, ...]
    actions: tuple[ActionSpec, ...] = ()
    context: Mapping[str, Any] = field(default_factory=dict)


StateFormatter: TypeAlias = Callable[[BindingState], str]
"""Formats a `BindingState` into the `DecisionBatch.state` text."""


def format_binding_state(state: BindingState) -> str:
    """Formats `state` as English text: the default `StateFormatter`."""
    lines = [
        f"Intent: {state.intent.strip()}",
        f"Tool: {state.source_name}",
    ]
    lines.extend(f"{key}: {value}" for key, value in state.context.items())
    lines.append("Pointers:")
    for ptr in state.pointers:
        extra = f", keys={list(ptr.element_keys)}" if ptr.element_keys else ""
        lines.append(
            f"- {ptr.path} ({ptr.value_type}/{ptr.semantic_type},"
            f" label={ptr.label}{extra})"
        )
    if state.actions:
        action_list = ", ".join(f"{a.id} ({a.label})" for a in state.actions)
        lines.append(f"Actions: {action_list}")
    return "\n".join(lines)
