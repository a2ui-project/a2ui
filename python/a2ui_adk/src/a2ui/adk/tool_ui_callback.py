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

"""Generic ADK `after_tool_callback` hook for emitting validated A2UI surfaces.

`make_tool_ui_callback` turns a decision-agnostic `ToolUiProducer` into an ADK
`after_tool_callback` that strips untrusted `A2UI_VALIDATED_JSON_KEY` entries
from raw tool responses, allocates a collision-free surface ID, validates or
atomically commits produced A2UI messages to the session processor's
`RendererState`, and (by default) marks
`tool_context.actions.skip_summarization = True` when UI is emitted.

This module has no `[a2a]` dependencies, so it works with base `a2ui-adk`.
Pair it with `A2uiPartConverter(..., allowed_a2ui_tool_names=...)` (or
`A2uiEventConverter(..., allowed_a2ui_tool_names=...)`) when bridging to A2A.
"""

from __future__ import annotations

import asyncio
from collections.abc import (
    Awaitable,
    Callable,
    Collection,
    Iterator,
    Mapping,
    MutableMapping,
    Sequence,
)
from contextlib import contextmanager
from dataclasses import dataclass
import inspect
import logging
import math
import re
from typing import Any, Literal, TypeAlias, TypeVar
import uuid
from weakref import WeakKeyDictionary

from google.adk.agents.readonly_context import ReadonlyContext
from google.adk.tools.base_tool import BaseTool
from google.adk.tools.tool_context import ToolContext
from google.adk.utils.feature_decorator import experimental

from a2ui.constants import A2UI_TOOL_NAME, A2UI_VALIDATED_JSON_KEY
from a2ui.core import A2uiError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats import to_message_dicts
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState, commit_or_validate_messages

from .processor_store import A2uiProcessorStore
from .send_a2ui_to_client_toolset import A2uiProcessorProvider, _warn_if_shared_state

__all__ = [
    "A2uiProcessorSource",
    "AfterToolCallbackFn",
    "ProducerErrorPolicy",
    "SkipSummarizationPredicate",
    "ToolUiContext",
    "ToolUiProducer",
    "make_tool_ui_callback",
]

logger = logging.getLogger(__name__)

_NON_IDENT_RE = re.compile(r"[^A-Za-z0-9_]+")
_ContextT = TypeVar("_ContextT")

A2uiProcessorSource: TypeAlias = (
    A2uiProcessorStore | A2uiRequestProcessor | A2uiProcessorProvider
)
ProducerErrorPolicy: TypeAlias = Literal["abstain", "raise"]


@dataclass(frozen=True)
class ToolUiContext:
    """Read-only context passed to a `ToolUiProducer`.

    Attributes:
        tool: The ADK tool that just ran.
        args: Arguments passed to the tool.
        tool_context: ADK tool context for the invocation.
        tool_response: Sanitized tool response with any untrusted
            `A2UI_VALIDATED_JSON_KEY` removed.
        surface_id: Collision-free surface ID allocated for this invocation.
        active_catalogs: Read-only tuple of active catalogs from the session
            processor, or None when no processor store was configured.
    """

    tool: BaseTool
    args: Mapping[str, Any]
    tool_context: ToolContext
    tool_response: Any
    surface_id: str
    active_catalogs: tuple[CatalogApi, ...] | None


ToolUiProducer: TypeAlias = Callable[
    [ToolUiContext],
    Sequence[AgentToRendererMessage]
    | None
    | Awaitable[Sequence[AgentToRendererMessage] | None],
]
"""Produces validated A2UI messages from a tool call, or returns None to abstain."""

SkipSummarizationPredicate: TypeAlias = Callable[[ToolUiContext], bool]
"""Decides per tool call whether emitting UI skips the model's summary turn."""

AfterToolCallbackFn: TypeAlias = Callable[
    [BaseTool, dict[str, Any], ToolContext, Any],
    Awaitable[dict[str, Any] | None],
]
"""Async ADK `after_tool_callback` signature.

ADK passes the tool's raw return value as the last argument, before it wraps
a value that is not a `dict` in ``{"result": ...}``.
"""

# The override returned when stripping an untrusted key leaves nothing. ADK
# only keeps an `after_tool_callback` override that is truthy, so an empty
# dict would let a later callback's `None` restore the original response.
_EMPTY_SANITIZED_RESPONSE: Mapping[str, Any] = {"tool_result": {}}


def _validate_callback_options(
    timeout_seconds: float | None,
    on_producer_error: ProducerErrorPolicy,
) -> None:
    """Validates `timeout_seconds` and `on_producer_error` options."""
    if timeout_seconds is not None and (
        isinstance(timeout_seconds, bool)
        or not isinstance(timeout_seconds, (int, float))
        or not math.isfinite(timeout_seconds)
        or timeout_seconds <= 0
    ):
        raise ValueError("timeout_seconds must be a finite positive number.")
    if on_producer_error not in ("abstain", "raise"):
        raise ValueError("on_producer_error must be 'abstain' or 'raise'.")


def _sanitize_identifier(raw: str, *, fallback: str = "surface") -> str:
    """Converts `raw` into a safe identifier suffix for surface IDs."""
    cleaned = _NON_IDENT_RE.sub("_", raw).strip("_")
    return cleaned or fallback


_IN_FLIGHT_SURFACE_IDS: WeakKeyDictionary[RendererState, set[str]] = WeakKeyDictionary()


class _StatelessSurfaceIdAllocator:
    """Allocates distinct surface IDs per callback when no `RendererState` exists."""

    _MAX_TRACKED_IDS = 4096

    def __init__(self) -> None:
        self._seen: set[str] = set()
        self._counter = 1

    def allocate(self, base: str) -> str:
        """Returns `base` on first use (within capacity), else a monotonic suffix."""
        if base not in self._seen and len(self._seen) < self._MAX_TRACKED_IDS:
            self._seen.add(base)
            return base
        while True:
            self._counter += 1
            candidate = f"{base}_{self._counter}"
            if candidate not in self._seen:
                if len(self._seen) < self._MAX_TRACKED_IDS:
                    self._seen.add(candidate)
                return candidate


def _select_stateful_surface_id(
    base: str,
    state: RendererState,
    in_flight: set[str],
) -> str:
    """Selects a surface ID absent from both `state` and `in_flight`."""
    if state.get_surface(base) is None and base not in in_flight:
        return base
    for suffix in range(2, 1000):
        candidate = f"{base}_{suffix}"
        if state.get_surface(candidate) is None and candidate not in in_flight:
            return candidate
    while True:
        candidate = f"{base}_{uuid.uuid4().hex[:8]}"
        if candidate not in in_flight:
            return candidate


@contextmanager
def _reserve_surface_id(
    prefix: str,
    raw_suffix: str,
    state: RendererState | None,
    *,
    fallback: str = "surface",
    stateless_allocator: _StatelessSurfaceIdAllocator | None = None,
) -> Iterator[str]:
    """Allocates and reserves a collision-free surface ID for one invocation.

    When `state` is present, tracks the allocated ID in `_IN_FLIGHT_SURFACE_IDS`
    until the block exits so concurrent async calls sharing `state` cannot pick
    the same ID before commit. When `state` is None, delegates to
    `stateless_allocator` so repeated or concurrent calls never collide.
    """
    base = f"{prefix}_{_sanitize_identifier(raw_suffix, fallback=fallback)}"
    if state is None:
        surface_id = (
            stateless_allocator.allocate(base)
            if stateless_allocator is not None
            else base
        )
        yield surface_id
        return

    in_flight = _IN_FLIGHT_SURFACE_IDS.setdefault(state, set())
    surface_id = _select_stateful_surface_id(base, state, in_flight)
    in_flight.add(surface_id)
    try:
        yield surface_id
    finally:
        in_flight.discard(surface_id)
        if not in_flight:
            _IN_FLIGHT_SURFACE_IDS.pop(state, None)


def _strip_untrusted_a2ui_key(tool_response: Any) -> tuple[Any, bool]:
    """Pops untrusted `A2UI_VALIDATED_JSON_KEY` in place from mutable mappings."""
    if isinstance(tool_response, MutableMapping):
        had_key = A2UI_VALIDATED_JSON_KEY in tool_response
        if had_key:
            tool_response.pop(A2UI_VALIDATED_JSON_KEY, None)
        return dict(tool_response), had_key
    if isinstance(tool_response, Mapping):
        if A2UI_VALIDATED_JSON_KEY in tool_response:
            sanitized = {
                k: v for k, v in tool_response.items() if k != A2UI_VALIDATED_JSON_KEY
            }
            return sanitized, True
        return dict(tool_response), False
    return tool_response, False


async def _resolve_processor(
    a2ui_processor: A2uiProcessorSource | None,
    ctx: ReadonlyContext,
) -> A2uiRequestProcessor | None:
    """Resolves the session's `A2uiRequestProcessor`, if configured."""
    if a2ui_processor is None:
        return None
    if isinstance(a2ui_processor, A2uiRequestProcessor):
        return a2ui_processor
    if isinstance(a2ui_processor, A2uiProcessorStore):
        return a2ui_processor.get(ctx)
    resolved = a2ui_processor(ctx)
    if inspect.isawaitable(resolved):
        resolved = await resolved
    if resolved is not None and not isinstance(resolved, A2uiRequestProcessor):
        raise TypeError(
            "a2ui_processor provider returned"
            f" {type(resolved).__name__}, not an A2uiRequestProcessor."
        )
    return resolved


async def _invoke_producer(
    producer: Callable[
        [_ContextT],
        Sequence[AgentToRendererMessage]
        | None
        | Awaitable[Sequence[AgentToRendererMessage] | None],
    ],
    ctx: _ContextT,
    *,
    timeout_seconds: float | None,
    on_producer_error: ProducerErrorPolicy,
    log: logging.Logger,
    label: str,
) -> list[AgentToRendererMessage] | None:
    """Invokes a sync or async UI producer with timeout and error handling."""
    try:
        result = producer(ctx)
        if inspect.isawaitable(result):
            if timeout_seconds is not None:
                resolved = await asyncio.wait_for(result, timeout=timeout_seconds)
            else:
                resolved = await result
        else:
            resolved = result
    except Exception as exc:
        if on_producer_error == "raise":
            raise
        log.warning("UI producer failed for %s: %s", label, type(exc).__name__)
        log.debug("UI producer error for %s: %s", label, exc, exc_info=True)
        return None
    return list(resolved) if resolved else None


def _validate_and_commit_messages(
    processor: A2uiRequestProcessor | None,
    messages: Sequence[AgentToRendererMessage],
    *,
    log: logging.Logger,
    label: str,
) -> bool:
    """Validates and, when stateful, atomically commits `messages`."""
    if processor is None:
        return True
    try:
        commit_or_validate_messages(
            messages,
            catalogs=processor.active_catalogs,
            renderer_state=processor.state,
        )
    except (A2uiError, ValueError, TypeError) as exc:
        log.warning(
            "Rejected invalid A2UI payload for %s: %s", label, type(exc).__name__
        )
        log.debug("Invalid A2UI payload error for %s: %s", label, exc)
        return False
    return True


def _maybe_sanitized(
    sanitized_response: Any, had_untrusted_key: bool
) -> dict[str, Any] | None:
    """Returns the override to use when no UI is emitted.

    Returns None when nothing was stripped, so ADK keeps the tool's response.
    When an untrusted key was stripped, returns the sanitized response, or a
    truthy placeholder when stripping left an empty dict.
    """
    if had_untrusted_key and isinstance(sanitized_response, dict):
        return sanitized_response or dict(_EMPTY_SANITIZED_RESPONSE)
    return None


@dataclass(frozen=True)
class _ToolUiCallbackConfig:
    """Immutable configuration captured by `make_tool_ui_callback`."""

    producer: ToolUiProducer
    a2ui_processor: A2uiProcessorSource | None
    allowed_set: frozenset[str] | None
    surface_id_prefix: str
    timeout_seconds: float | None
    on_producer_error: ProducerErrorPolicy
    skip_summarization: bool | SkipSummarizationPredicate
    stateless_allocator: _StatelessSurfaceIdAllocator


async def _run_tool_ui_callback(
    config: _ToolUiCallbackConfig,
    tool: BaseTool,
    args: dict[str, Any],
    tool_context: ToolContext,
    tool_response: Any,
) -> dict[str, Any] | None:
    """Executes one `after_tool_callback` invocation with spoofing protection."""
    if tool.name == A2UI_TOOL_NAME:
        return None

    sanitized_response, had_untrusted_key = _strip_untrusted_a2ui_key(tool_response)
    if had_untrusted_key:
        logger.warning(
            "Stripped untrusted %s key from raw response of tool %r.",
            A2UI_VALIDATED_JSON_KEY,
            tool.name,
        )

    if config.allowed_set is not None and tool.name not in config.allowed_set:
        return _maybe_sanitized(sanitized_response, had_untrusted_key)

    processor = await _resolve_processor(config.a2ui_processor, tool_context)
    if config.a2ui_processor is not None and processor is None:
        return _maybe_sanitized(sanitized_response, had_untrusted_key)

    fc_id = getattr(tool_context, "function_call_id", None)
    raw_suffix = fc_id if isinstance(fc_id, str) and fc_id.strip() else tool.name
    state = processor.state if processor is not None else None
    active_catalogs = (
        tuple(processor.active_catalogs) if processor is not None else None
    )

    with _reserve_surface_id(
        config.surface_id_prefix,
        raw_suffix,
        state,
        stateless_allocator=config.stateless_allocator,
    ) as surface_id:
        ctx = ToolUiContext(
            tool=tool,
            args=args,
            tool_context=tool_context,
            tool_response=sanitized_response,
            surface_id=surface_id,
            active_catalogs=active_catalogs,
        )
        messages = await _invoke_producer(
            config.producer,
            ctx,
            timeout_seconds=config.timeout_seconds,
            on_producer_error=config.on_producer_error,
            log=logger,
            label=f"tool {tool.name!r}",
        )
        if not messages:
            return _maybe_sanitized(sanitized_response, had_untrusted_key)

        message_dicts = to_message_dicts(messages)
        skip = config.skip_summarization
        should_skip = skip(ctx) if callable(skip) else skip

        if not _validate_and_commit_messages(
            processor, messages, log=logger, label=f"tool {tool.name!r}"
        ):
            return _maybe_sanitized(sanitized_response, had_untrusted_key)

    if should_skip:
        tool_context.actions.skip_summarization = True
    return {
        A2UI_VALIDATED_JSON_KEY: message_dicts,
        "tool_result": sanitized_response,
    }


@experimental
def make_tool_ui_callback(
    producer: ToolUiProducer,
    *,
    a2ui_processor: A2uiProcessorSource | None = None,
    allowed_tools: Collection[str] | None = None,
    surface_id_prefix: str = "tool_surface",
    timeout_seconds: float | None = None,
    on_producer_error: ProducerErrorPolicy = "abstain",
    skip_summarization: bool | SkipSummarizationPredicate = True,
) -> AfterToolCallbackFn:
    """Creates an ADK `after_tool_callback` backed by a generic UI producer.

    The callback strips any untrusted `A2UI_VALIDATED_JSON_KEY` in place from
    raw tool responses before invoking `producer`. When `producer` returns
    non-empty A2UI messages, the callback validates them against the session
    processor's catalogs (committing atomically to `processor.state` when
    stateful, or checking with `validate_payload` when stateless), sets
    `tool_context.actions.skip_summarization = True` unless
    `skip_summarization` says otherwise, and returns
    ``{A2UI_VALIDATED_JSON_KEY: ..., "tool_result": sanitized_tool_response}``.
    When `a2ui_processor` is None, A2UI catalog and topology validation is
    skipped and produced messages are emitted as-is.
    On abstention, validation failure, or a caught producer error, it returns
    `None` when no spoofed key was removed. When one was removed, it returns
    the stripped dict, or ``{"tool_result": {}}`` when stripping left the
    dict empty, because ADK discards an override that is falsy.

    Register this callback first in the agent's `after_tool_callback` list.
    ADK stops at the first callback that returns a truthy value, so a callback
    registered ahead of this one can return a response that this one never
    strips. ADK also runs every plugin's `after_tool_callback` before the
    agent's callbacks and skips the agent's callbacks when a plugin returns a
    response, so a plugin that overrides tool responses bypasses the
    stripping too.

    ADK merges the actions of the tool calls made in one model turn, so
    `skip_summarization` set for one tool ends the turn for all of them: the
    model does not summarize the results of the other tools in the batch, and
    cannot call a follow-up tool. Pass `skip_summarization=False`, or a
    predicate, when UI tools run alongside tools whose results the model must
    still read.

    Pair with `A2uiPartConverter(..., allowed_a2ui_tool_names=...)` (or
    `A2uiEventConverter(..., allowed_a2ui_tool_names=...)`) listing the same
    domain tool names so only callback-verified tools emit A2UI parts.

    Args:
        producer: Sync or async callable taking a `ToolUiContext` and returning
            A2UI messages to emit, or None / empty sequence to abstain.
        a2ui_processor: Optional `A2uiProcessorStore`, `A2uiRequestProcessor`,
            or provider returning the session's processor. When provided and it
            resolves to None, the callback abstains without calling `producer`.
            When omitted (None), A2UI catalog and topology validation is
            skipped and `ToolUiContext.active_catalogs` is None.
        allowed_tools: Optional allowlist of domain tool names eligible for UI
            production. When None, all tools except `send_a2ui_json_to_client`
            are eligible.
        surface_id_prefix: Prefix for generated collision-free surface IDs.
        timeout_seconds: Optional finite positive timeout in seconds for async
            `producer` invocations.
        on_producer_error: Policy when `producer` raises or times out:
            `"abstain"` (default) logs a warning and abstains; `"raise"`
            re-raises the exception.
        skip_summarization: Whether emitting UI sets
            `tool_context.actions.skip_summarization = True`, or a predicate
            taking the `ToolUiContext` that decides it per tool call.

    Returns:
        An async ADK `after_tool_callback` function.

    Raises:
        TypeError: If `allowed_tools` is a `str` or `bytes`.
        ValueError: If `timeout_seconds` is not a finite positive number or
            `on_producer_error` is not `"abstain"` or `"raise"`.
    """
    if isinstance(allowed_tools, (str, bytes)):
        raise TypeError(
            "allowed_tools must be a collection of tool names, not a string."
        )
    _validate_callback_options(timeout_seconds, on_producer_error)
    if a2ui_processor is None:
        logger.warning(
            "make_tool_ui_callback called with a2ui_processor=None: A2UI"
            " catalog and topology validation is disabled for emitted UI."
        )
    elif isinstance(a2ui_processor, A2uiRequestProcessor):
        _warn_if_shared_state(a2ui_processor, caller="make_tool_ui_callback")
    config = _ToolUiCallbackConfig(
        producer=producer,
        a2ui_processor=a2ui_processor,
        allowed_set=frozenset(allowed_tools) if allowed_tools is not None else None,
        surface_id_prefix=surface_id_prefix,
        timeout_seconds=timeout_seconds,
        on_producer_error=on_producer_error,
        skip_summarization=skip_summarization,
        stateless_allocator=_StatelessSurfaceIdAllocator(),
    )

    async def after_tool_callback(
        tool: BaseTool,
        args: dict[str, Any],
        tool_context: ToolContext,
        tool_response: Any,
    ) -> dict[str, Any] | None:
        return await _run_tool_ui_callback(
            config, tool, args, tool_context, tool_response
        )

    return after_tool_callback
