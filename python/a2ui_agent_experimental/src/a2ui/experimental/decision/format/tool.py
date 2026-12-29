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

"""Structured tool call exposing `ComposedDecisionSynthesizer`."""

from __future__ import annotations

from collections.abc import Mapping
import json
from typing import Any

from a2ui.agent import RendererState, to_message_dicts

from .._warnings import experimental
from .block import DecisionBlock
from .pipeline import ComposedDecisionSynthesizer, FallbackFn, SynthesisResult

_DEFAULT_NAME = "render_ui"
_DEFAULT_DESCRIPTION = (
    "Shows data to the user as an interactive UI surface. Describe what to"
    " show and what the user can do; the UI layout is chosen automatically."
)
_POINTER_LIST: dict[str, Any] = {
    "type": "array",
    "items": {"type": "string", "pattern": "^/"},
}

_PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "surfaceId": {
            "type": "string",
            "description": "Stable surface ID; reuse it to update the same surface.",
        },
        "intent": {
            "type": "string",
            "description": "One sentence describing the user's goal for this UI.",
        },
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "payload": {"type": "object", "description": "The data to show."},
        "actions": {
            "type": "object",
            "description": "Action ID to button label, or to {label, context}.",
        },
        "mutablePaths": {
            **_POINTER_LIST,
            "description": "JSON Pointers to values the user may edit.",
        },
        "exclude": {
            **_POINTER_LIST,
            "description": "JSON Pointers to values that must never be shown.",
        },
        "labels": {
            "type": "object",
            "description": "JSON Pointer to display label.",
            "additionalProperties": {"type": "string"},
        },
        "layout": {"type": "array", "items": {"type": "string"}},
        "replace": {"type": "boolean"},
        "delete": {
            "type": "boolean",
            "description": "True to remove the surface; only surfaceId is needed.",
        },
    },
    "required": ["surfaceId"],
}


@experimental
class DecisionRenderTool:
    """Function-calling tool that renders a `DecisionBlock` as A2UI messages.

    `declaration()` returns the tool's name, description, and catalog-agnostic
    JSON Schema parameters; `invoke()` synthesizes the surface.
    """

    def __init__(
        self,
        synthesizer: ComposedDecisionSynthesizer,
        *,
        name: str = _DEFAULT_NAME,
        description: str = _DEFAULT_DESCRIPTION,
        renderer_state: RendererState | None = None,
    ) -> None:
        """Initializes the tool.

        Args:
            synthesizer: The synthesizer that renders each call.
            name: The tool name shown to the model.
            description: The tool description shown to the model.
            renderer_state: Optional default state each call commits to.
        """
        if not name.strip():
            raise ValueError("DecisionRenderTool.name must be non-empty.")
        self._synthesizer = synthesizer
        self._name = name
        self._description = description
        self._renderer_state = renderer_state

    @property
    def name(self) -> str:
        """The tool name."""
        return self._name

    @property
    def description(self) -> str:
        """The tool description."""
        return self._description

    def declaration(self) -> dict[str, Any]:
        """Returns the function declaration: name, description, and parameters."""
        return {
            "name": self._name,
            "description": self._description,
            "parameters": json.loads(json.dumps(_PARAMETERS)),
        }

    async def invoke(
        self,
        arguments: Mapping[str, Any] | str,
        *,
        renderer_state: RendererState | None = None,
        fallback_fn: FallbackFn | None = None,
    ) -> SynthesisResult:
        """Synthesizes the surface described by the tool call arguments.

        Args:
            arguments: The call arguments as a mapping or a JSON string.
            renderer_state: Optional state overriding the tool's default.
            fallback_fn: Optional per-turn Tier 3 fallback override.

        Raises:
            ValueError: If the arguments are not a valid `DecisionBlock`.
        """
        raw = json.loads(arguments) if isinstance(arguments, str) else arguments
        if not isinstance(raw, Mapping):
            raise ValueError("DecisionRenderTool arguments must be a JSON object.")
        block = DecisionBlock.from_mapping(raw)
        state = renderer_state if renderer_state is not None else self._renderer_state
        return await self._synthesizer.synthesize(
            block, renderer_state=state, fallback_fn=fallback_fn
        )

    async def __call__(self, **arguments: Any) -> dict[str, Any]:
        """Runs `invoke` and returns a JSON-serializable tool result."""
        result = await self.invoke(arguments)
        raw_sid = (
            arguments.get("surfaceId")
            if "surfaceId" in arguments
            else arguments.get("surface_id")
        )
        surface_id = raw_sid.strip() if isinstance(raw_sid, str) else raw_sid
        return {
            "surfaceId": surface_id,
            "tier": result.tier,
            "messages": to_message_dicts(list(result.messages)),
        }


__all__ = ["DecisionRenderTool"]
