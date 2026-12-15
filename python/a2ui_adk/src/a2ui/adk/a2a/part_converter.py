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

"""Module for the A2UI Part Converter.

This module provides the `A2uiPartConverter` which acts as a processor-aware GenAI to A2A
part converter. It handles both tool-based A2UI (via the `send_a2ui_json_to_client` tool response)
and text-based A2UI (read with the processor's inference format), validating the structures
against the processor's catalogs and the renderer state bound to it.

Key Components:
  * `A2uiPartConverter`: A processor-aware GenAI to A2A part converter.

Usage Example:

  Typically used internally by the A2uiEventConverter or manually configured for custom part conversions:

  ```python
  converter = A2uiPartConverter(processor)
  a2a_parts = converter.convert(genai_part)
  ```
"""

from __future__ import annotations

import logging

from a2a import types as a2a_types
from google.adk.a2a.converters import part_converter
from google.adk.utils.feature_decorator import experimental
from google.genai import types as genai_types

from a2ui import constants
from a2ui.a2a import create_a2ui_part, parse_content_to_parts
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState

logger = logging.getLogger(__name__)


@experimental
class A2uiPartConverter:
    """A processor-aware GenAI to A2A part converter.

    This converter handles both tool-based A2UI (via `send_a2ui_json_to_client`)
    and synchronous text-based A2UI (via the format's delimiter tags). The
    processor supplies everything it needs: the parser for its inference format,
    the catalogs that text-based A2UI is validated against, and the
    `RendererState` bound to it, if any, which text-based A2UI is checked
    against and applied to. Each part is labeled with its message's protocol
    version.

    Because ADK's part converter hook is synchronous, text-based A2UI conversion
    only supports processors without a transformer pipeline
    (`processor.pipeline is None`; pass catalog-only pruning transformers to
    `CatalogConfig` for synchronous use). When using processor-level pipelines
    such as `MacroExpander`, deliver UI via `SendA2uiToClientToolset` (which
    awaits `processor.process_response()` before producing the tool response).

    Args:
        processor: The request processor for the client's catalogs.
        bypass_tool_check: If True, bypass tool validation.
        fallback_text: Optional text to fall back on if parsing fails.
        assume_unknown_surfaces: If True, check each conversion call against a
            fresh `RendererState(..., assume_unknown_surfaces=True)` so
            stateless converters accept incremental updates to surfaces created
            in earlier turns without retaining state across calls. Cannot be
            True when `processor.state` is already set; pass
            `assume_unknown_surfaces` to `RendererState` instead.
    """

    def __init__(
        self,
        processor: A2uiRequestProcessor,
        *,
        bypass_tool_check: bool = False,
        fallback_text: str | None = None,
        assume_unknown_surfaces: bool = False,
    ):
        if assume_unknown_surfaces and processor.state is not None:
            raise ValueError(
                "assume_unknown_surfaces cannot be True when processor already"
                " has a RendererState bound to it; pass assume_unknown_surfaces"
                " to RendererState instead."
            )
        self._processor = processor
        self._bypass_tool_check = bypass_tool_check
        self._fallback_text = fallback_text
        self._assume_unknown_surfaces = assume_unknown_surfaces
        self._parser = processor.parser
        self._state = processor.state

    def _state_for_call(self) -> RendererState | None:
        if self._state is not None:
            return self._state
        if self._assume_unknown_surfaces:
            return RendererState(
                self._processor.active_catalogs,
                assume_unknown_surfaces=True,
            )
        return None

    def _parse_text_to_parts(self, content: str) -> list[a2a_types.Part]:
        if self._processor.pipeline is not None:
            raise RuntimeError(
                "A2uiPartConverter cannot run a processor transformer pipeline"
                " synchronously because ADK's part converter hook is"
                " synchronous. Use SendA2uiToClientToolset to deliver A2UI"
                " payloads when processor transformers or MacroExpander are"
                " configured (or pass catalog-only transformers to"
                " CatalogConfig for synchronous use)."
            )
        return parse_content_to_parts(
            content,
            parser=self._processor,
            fallback_text=self._fallback_text,
            state=self._state_for_call(),
        )

    def convert(self, part: genai_types.Part) -> list[a2a_types.Part]:
        """Converts a GenAI part to A2A parts, with A2UI validation.

        Args:
            part: The GenAI part to convert.

        Returns:
            A list of A2A parts.

        Raises:
            RuntimeError: If `part` contains text-based A2UI content and the
                processor is configured with a transformer pipeline (such as
                `MacroExpander`), which cannot run inside ADK's synchronous
                part converter hook.
        """
        # 1. Handle Tool Responses (FunctionResponse)
        if function_response := part.function_response:
            is_send_a2ui_json_to_client_response = (
                function_response.name == constants.A2UI_TOOL_NAME
            )

            if is_send_a2ui_json_to_client_response or self._bypass_tool_check:
                response_dict = function_response.response or {}

                if constants.A2UI_TOOL_ERROR_KEY in response_dict:
                    # The error may quote the payload, so it is only logged at
                    # debug level.
                    logger.warning("A2UI tool call failed.")
                    logger.debug(
                        "A2UI tool error: %s",
                        response_dict[constants.A2UI_TOOL_ERROR_KEY],
                    )
                    return []

                if (
                    isinstance(response_dict, dict)
                    and constants.A2UI_VALIDATED_JSON_KEY in response_dict
                ):
                    json_data = response_dict.get(constants.A2UI_VALIDATED_JSON_KEY)
                    if json_data:
                        return [create_a2ui_part(message) for message in json_data]

                if is_send_a2ui_json_to_client_response:
                    logger.info("No result in A2UI tool response")
                    return []

            if function_response.response:
                result = function_response.response.get("result")
                if isinstance(result, str) and self._parser.has_format_content(result):
                    return self._parse_text_to_parts(result)

        # 2. Handle Tool Calls (FunctionCall) - Skip sending to client
        if (
            function_call := part.function_call
        ) and function_call.name == constants.A2UI_TOOL_NAME:
            return []

        # 3. Handle Text-based A2UI (TextPart)
        if (text := part.text) and not part.thought:
            if self._parser.has_format_content(text):
                return self._parse_text_to_parts(text)

        # 4. Default conversion for other parts
        converted_part = part_converter.convert_genai_part_to_a2a_part(part)
        return [converted_part] if converted_part else []
