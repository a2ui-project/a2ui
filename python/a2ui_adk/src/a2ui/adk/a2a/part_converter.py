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
from a2ui.core import remove_a2ui_thinking
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState

logger = logging.getLogger(__name__)


@experimental
class A2uiPartConverter:
    """A processor-aware GenAI to A2A part converter.

    This converter handles both tool-based A2UI (via `send_a2ui_json_to_client`)
    and text-based A2UI (via the format's delimiter tags). The processor
    supplies everything it needs: the parser for its inference format, the
    catalogs that text-based A2UI is validated against, and the
    `RendererState` bound to it, if any, which text-based A2UI is checked
    against and applied to. Each part is labeled with its message's protocol
    version. Unless `filter_thinking` is False, a thought loses its sentences
    about A2UI, as `remove_a2ui_thinking` removes them, since a client may show
    it to the user. A thought with nothing else in it is dropped.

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
        filter_thinking: Whether to remove the sentences about A2UI from
            thoughts. Turn it off for an agent whose users ask about code or
            JSON, whose thoughts about them would be removed too.
    """

    def __init__(
        self,
        processor: A2uiRequestProcessor,
        *,
        bypass_tool_check: bool = False,
        fallback_text: str | None = None,
        assume_unknown_surfaces: bool = False,
        filter_thinking: bool = True,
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
        self._filter_thinking = filter_thinking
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

    def convert(self, part: genai_types.Part) -> list[a2a_types.Part]:
        """Converts a GenAI part to A2A parts, with A2UI validation.

        Args:
            part: The GenAI part to convert.

        Returns:
            A list of A2A parts.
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
                    return parse_content_to_parts(
                        result,
                        parser=self._parser,
                        fallback_text=self._fallback_text,
                        state=self._state_for_call(),
                    )

        # 2. Handle Tool Calls (FunctionCall) - Skip sending to client
        if (
            function_call := part.function_call
        ) and function_call.name == constants.A2UI_TOOL_NAME:
            return []

        # 3. Handle Text-based A2UI (TextPart)
        if (text := part.text) and not part.thought:
            if self._parser.has_format_content(text):
                return parse_content_to_parts(
                    text,
                    parser=self._parser,
                    fallback_text=self._fallback_text,
                    state=self._state_for_call(),
                )

        # 4. Thoughts, which a client may show the user, without their
        # sentences about A2UI
        if self._filter_thinking and part.thought and part.text:
            shown = remove_a2ui_thinking(part.text)
            if not shown.strip():
                return []
            part = part.model_copy(update={"text": shown})

        # 5. Default conversion for other parts
        converted_part = part_converter.convert_genai_part_to_a2a_part(part)
        return [converted_part] if converted_part else []
