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

"""Generic ADK `after_model_callback` hook for appending validated A2UI parts.

`make_after_model_ui_callback` turns a decision-agnostic `AfterModelUiProducer`
into an ADK `after_model_callback` that inspects completed non-thought text
responses, skips responses that already carry tool calls, A2UI inline data, or
delimited A2UI blocks, validates or atomically commits produced A2UI messages
to the session processor's `RendererState`, and returns a shallow copy of the
`LlmResponse` with converted A2UI GenAI parts appended.

This module requires the `a2a` extra (`pip install "a2ui-adk[a2a]"`).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
import logging
from typing import TypeAlias

from google.adk.a2a.converters import part_converter
from google.adk.agents.callback_context import CallbackContext
from google.adk.models.llm_response import LlmResponse
from google.adk.utils.feature_decorator import experimental
from google.genai import types as genai_types

from a2ui.a2a import create_a2ui_parts
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.processor import A2uiRequestProcessor

from ..send_a2ui_to_client_toolset import _warn_if_shared_state
from ..tool_ui_callback import (
    A2uiProcessorSource,
    ProducerErrorPolicy,
    _StatelessSurfaceIdAllocator,
    _invoke_producer,
    _reserve_surface_id,
    _resolve_processor,
    _validate_and_commit_messages,
    _validate_callback_options,
)
from ._rpc import genai_part_a2ui_messages

__all__ = [
    "AfterModelCallbackFn",
    "AfterModelUiContext",
    "AfterModelUiProducer",
    "make_after_model_ui_callback",
]

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AfterModelUiContext:
    """Read-only context passed to an `AfterModelUiProducer`.

    Attributes:
        callback_context: ADK callback context for the model turn.
        llm_response: Completed model response being inspected.
        text: Concatenated text from non-thought parts of `llm_response`.
        surface_id: Collision-free surface ID allocated for this turn.
        active_catalogs: Read-only tuple of active catalogs from the session
            processor, or None when no processor store was configured.
    """

    callback_context: CallbackContext
    llm_response: LlmResponse
    text: str
    surface_id: str
    active_catalogs: tuple[CatalogApi, ...] | None


AfterModelUiProducer: TypeAlias = Callable[
    [AfterModelUiContext],
    Sequence[AgentToRendererMessage]
    | None
    | Awaitable[Sequence[AgentToRendererMessage] | None],
]
"""Produces validated A2UI messages from model text, or returns None to abstain."""

AfterModelCallbackFn: TypeAlias = Callable[
    [CallbackContext, LlmResponse],
    Awaitable[LlmResponse | None],
]
"""Async ADK `after_model_callback` signature."""


def _extract_eligible_text(llm_response: LlmResponse) -> str | None:
    """Returns concatenated non-thought text if `llm_response` is eligible."""
    if llm_response.partial or llm_response.error_code:
        return None
    content = llm_response.content
    if content is None or not content.parts:
        return None
    if any(
        part.function_call is not None or bool(genai_part_a2ui_messages(part))
        for part in content.parts
    ):
        return None
    text = "".join(
        part.text for part in content.parts if part.text and not part.thought
    )
    return text if text.strip() else None


def _messages_to_genai_parts(
    messages: Sequence[AgentToRendererMessage],
) -> list[genai_types.Part]:
    """Converts validated A2UI messages into GenAI parts via ADK's A2A converter."""
    genai_parts: list[genai_types.Part] = []
    for a2a_part in create_a2ui_parts(messages):
        genai_part = part_converter.convert_a2a_part_to_genai_part(a2a_part)
        if genai_part is not None:
            genai_parts.append(genai_part)
    return genai_parts


@dataclass(frozen=True)
class _AfterModelUiCallbackConfig:
    """Immutable configuration captured by `make_after_model_ui_callback`."""

    producer: AfterModelUiProducer
    a2ui_processor: A2uiProcessorSource | None
    surface_id_prefix: str
    timeout_seconds: float | None
    on_producer_error: ProducerErrorPolicy
    stateless_allocator: _StatelessSurfaceIdAllocator


async def _run_after_model_ui_callback(
    config: _AfterModelUiCallbackConfig,
    callback_context: CallbackContext,
    llm_response: LlmResponse,
) -> LlmResponse | None:
    """Executes one `after_model_callback` invocation."""
    text = _extract_eligible_text(llm_response)
    if text is None:
        return None

    processor = await _resolve_processor(config.a2ui_processor, callback_context)
    if config.a2ui_processor is not None and processor is None:
        return None
    if processor is not None and processor.parser.has_format_content(text):
        return None

    inv_id = getattr(callback_context, "invocation_id", None)
    raw_suffix = inv_id if isinstance(inv_id, str) and inv_id.strip() else "turn"
    state = processor.state if processor is not None else None
    active_catalogs = (
        tuple(processor.active_catalogs) if processor is not None else None
    )

    with _reserve_surface_id(
        config.surface_id_prefix,
        raw_suffix,
        state,
        fallback="turn",
        stateless_allocator=config.stateless_allocator,
    ) as surface_id:
        ctx = AfterModelUiContext(
            callback_context=callback_context,
            llm_response=llm_response,
            text=text,
            surface_id=surface_id,
            active_catalogs=active_catalogs,
        )
        label = f"model response ({ctx.surface_id})"
        messages = await _invoke_producer(
            config.producer,
            ctx,
            timeout_seconds=config.timeout_seconds,
            on_producer_error=config.on_producer_error,
            log=logger,
            label=label,
        )
        if not messages:
            return None

        content = llm_response.content
        if content is None:
            return None

        a2ui_parts = _messages_to_genai_parts(messages)
        if not a2ui_parts:
            return None

        if not _validate_and_commit_messages(
            processor, messages, log=logger, label=label
        ):
            return None

    existing_parts = list(content.parts or ())
    updated_content = content.model_copy(
        update={"parts": [*existing_parts, *a2ui_parts]}
    )
    return llm_response.model_copy(update={"content": updated_content})


@experimental
def make_after_model_ui_callback(
    producer: AfterModelUiProducer,
    *,
    a2ui_processor: A2uiProcessorSource | None = None,
    surface_id_prefix: str = "model_surface",
    timeout_seconds: float | None = None,
    on_producer_error: ProducerErrorPolicy = "abstain",
) -> AfterModelCallbackFn:
    """Creates an ADK `after_model_callback` that appends validated A2UI parts.

    The callback skips partial streaming chunks, error responses, responses with
    `function_call` parts, responses already holding A2UI inline data or
    delimited A2UI text, and sessions where `a2ui_processor` resolves to None.
    When `producer` returns non-empty A2UI messages, the callback validates them
    against the session processor's catalogs (committing atomically to
    `processor.state` when stateful, or checking with `validate_payload` when
    stateless), converts them via `create_a2ui_parts` and ADK's A2A part
    converter, and returns a shallow copy of `llm_response` with the new A2UI
    parts appended after existing parts. When `a2ui_processor` is None, A2UI
    catalog and topology validation and the `has_format_content` guard are
    skipped and produced messages are emitted as-is.

    Args:
        producer: Sync or async callable taking an `AfterModelUiContext` and
            returning A2UI messages to append, or None / empty sequence to
            abstain.
        a2ui_processor: Optional `A2uiProcessorStore`, `A2uiRequestProcessor`,
            or provider returning the session's processor. When provided and it
            resolves to None, the callback abstains without calling `producer`.
            When omitted (None), A2UI catalog and topology validation and the
            `has_format_content` delimited-text guard are skipped, and
            `AfterModelUiContext.active_catalogs` is None.
        surface_id_prefix: Prefix for generated collision-free surface IDs.
        timeout_seconds: Optional finite positive timeout in seconds for async
            `producer` invocations.
        on_producer_error: Policy when `producer` raises or times out:
            `"abstain"` (default) logs a warning and abstains; `"raise"`
            re-raises the exception.

    Returns:
        An async ADK `after_model_callback` function.

    Raises:
        ValueError: If `timeout_seconds` is not a finite positive number or
            `on_producer_error` is not `"abstain"` or `"raise"`.
    """
    _validate_callback_options(timeout_seconds, on_producer_error)
    if a2ui_processor is None:
        logger.warning(
            "make_after_model_ui_callback called with a2ui_processor=None:"
            " A2UI catalog and topology validation is disabled for emitted UI."
        )
    elif isinstance(a2ui_processor, A2uiRequestProcessor):
        _warn_if_shared_state(a2ui_processor, caller="make_after_model_ui_callback")
    config = _AfterModelUiCallbackConfig(
        producer=producer,
        a2ui_processor=a2ui_processor,
        surface_id_prefix=surface_id_prefix,
        timeout_seconds=timeout_seconds,
        on_producer_error=on_producer_error,
        stateless_allocator=_StatelessSurfaceIdAllocator(),
    )

    async def after_model_callback(
        callback_context: CallbackContext,
        llm_response: LlmResponse,
    ) -> LlmResponse | None:
        return await _run_after_model_ui_callback(
            config, callback_context, llm_response
        )

    return after_model_callback
