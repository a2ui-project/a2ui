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
import json
from typing import Any, TypeAlias

from a2ui.experimental.decision import ActionSpec, PointerSummary

from .._internal import _quote_prompt_value
from .._warnings import experimental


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


def _format_binding_state(state: BindingState) -> str:
    """Internal undecorated implementation of `format_binding_state`."""
    lines = [
        f"Intent: {_quote_prompt_value(state.intent.strip())}",
        f"Tool: {_quote_prompt_value(state.source_name)}",
    ]
    lines.extend(
        f"{_quote_prompt_value(key)}: {_quote_prompt_value(value)}"
        for key, value in state.context.items()
    )
    lines.append("Pointers:")
    for ptr in state.pointers:
        extra = (
            f", keys={json.dumps(list(ptr.element_keys), ensure_ascii=False)}"
            if ptr.element_keys
            else ""
        )
        lines.append(
            f"- {_quote_prompt_value(ptr.path)} ({ptr.value_type}/{ptr.semantic_type},"
            f" label={_quote_prompt_value(ptr.label)}{extra})"
        )
    if state.actions:
        action_list = ", ".join(
            f"{_quote_prompt_value(a.id)} ({_quote_prompt_value(a.label)})"
            for a in state.actions
        )
        lines.append(f"Actions: {action_list}")
    return "\n".join(lines)


@experimental
def format_binding_state(state: BindingState) -> str:
    """Formats `state` as English text: the default `StateFormatter`."""
    return _format_binding_state(state)
