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

"""Catalog-agnostic system prompt contract for `DecisionBlock` responses."""

from __future__ import annotations

from collections.abc import Sequence
import json

from a2ui.agent import PromptGenerator
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage

from .._warnings import experimental
from .parser import A2UI_CLOSE_TAG, A2UI_OPEN_TAG, decompile_to_blocks

_BASE_RULES = f"""\
## A2UI Decision Blocks

To show a UI, write one JSON object between {A2UI_OPEN_TAG} and {A2UI_CLOSE_TAG}.
Describe what to show and what the user can do. Do not write components or
layouts: a decision engine picks them from the renderer's catalogs.

Fields:
- "surfaceId" (string, required): a stable ID. Reuse it to update the same surface.
- "intent" (string, required): one sentence describing the user's goal for this UI.
- "title", "summary" (strings, optional): short heading and description.
- "payload" (object): the data to show, as plain JSON.
- "actions" (object): action ID to button label, or to
  {{"label": "...", "context": {{"name": "/pointer"}}}}.
- "mutablePaths" (list): JSON Pointers to values the user may edit.
- "exclude" (list): JSON Pointers to values that must never be shown.
- "labels" (object): JSON Pointer to display label.
- "layout" (list of strings, optional): short layout hints.
- "replace" (boolean): true to pick a new layout instead of only updating data.
- "delete" (boolean): true to remove the surface. Only "surfaceId" is needed.

Rules:
1. Every JSON Pointer starts with "/" (RFC 6901), for example "/order/total".
2. To remove a surface, write {{"surfaceId": "...", "delete": true}}.
3. Never put passwords, API keys, tokens, or other secrets in "payload".
4. Never name components or write component trees.
5. Write strict JSON: double-quoted keys and strings, no comments, no trailing commas.
"""


@experimental
class DecisionPromptGenerator(PromptGenerator):
    """Emits the compact `DecisionBlock` prompt contract for any catalogs.

    The contract carries no catalog schemas, so its size does not grow with
    the catalogs.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
    ) -> None:
        """Initializes the generator.

        Args:
            catalogs: The catalogs the agent renders with.
            examples: Optional example turns as A2UI messages, shown as the
                `DecisionBlock`s that would produce them.
        """
        self._catalogs = list(catalogs)
        self._examples = [list(turn) for turn in examples or ()]

    @property
    def catalogs(self) -> list[CatalogApi]:
        """The catalogs the generator describes, in order."""
        return list(self._catalogs)

    def generate_base_rules(self) -> str:
        """Returns the `DecisionBlock` contract and its pointer and delete rules."""
        return _BASE_RULES

    def generate_examples(
        self,
        catalog: CatalogApi | None = None,
        validate: bool = False,
    ) -> str:
        """Returns the example turns as wrapped `DecisionBlock` JSON."""
        del catalog, validate
        rendered: list[str] = []
        for turn in self._examples:
            for block in decompile_to_blocks(turn):
                rendered.append(
                    f"{A2UI_OPEN_TAG}\n{json.dumps(block, indent=2)}\n{A2UI_CLOSE_TAG}"
                )
        return "\n\n".join(rendered)


__all__ = ["DecisionPromptGenerator"]
