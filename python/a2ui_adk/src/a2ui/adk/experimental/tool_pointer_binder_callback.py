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

"""ADK `after_tool_callback` that binds tool outputs with `ToolPointerBinder`.

A thin adapter over `a2ui.adk.make_tool_ui_callback`: the generic callback
strips untrusted keys, picks the surface ID, and validates and commits the
messages, while this module only turns a tool call into a
`ToolPointerBinder.bind_tool_output` call.
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, TypeAlias

from google.adk.utils.feature_decorator import experimental

from a2ui.core.schema import AgentToRendererMessage

from ..processor_store import A2uiProcessorStore
from ..send_a2ui_to_client_toolset import A2uiProcessorProvider
from ..tool_ui_callback import (
    AfterToolCallbackFn,
    SkipSummarizationPredicate,
    ToolUiContext,
    make_tool_ui_callback,
)

if TYPE_CHECKING:
    from a2ui.inference_formats.experimental.decision import ActionSpec
    from a2ui.inference_formats.experimental.decision_binder import ToolPointerBinder
    from a2ui.processor import A2uiRequestProcessor

__all__ = [
    "ActionsProvider",
    "IntentBuilder",
    "ToolBindOptions",
    "make_tool_pointer_binder_callback",
]

IntentBuilder: TypeAlias = Callable[[ToolUiContext], str]
"""Builds the intent text of a tool call for the decision model."""

ActionsProvider: TypeAlias = Callable[[ToolUiContext], Sequence["ActionSpec | str"]]
"""Supplies the actions a tool call's surface may bind."""


@dataclass(frozen=True)
class ToolBindOptions:
    """Per-tool options passed to `ToolPointerBinder.bind_tool_output`.

    Attributes:
        exclude: JSON Pointer paths left out of binding and of the surface's
            data model.
        mutable_paths: JSON Pointer paths marked user-editable.
        labels: Display label overrides keyed by JSON Pointer.
        context: Extra context passed to the binder's state formatter.
    """

    exclude: Collection[str] = ()
    mutable_paths: Collection[str] = ()
    labels: Mapping[str, str] | None = None
    context: Mapping[str, Any] = field(default_factory=dict)


_DEFAULT_BIND_OPTIONS = ToolBindOptions()


def _default_intent(ctx: ToolUiContext) -> str:
    """Returns the user's text, else the tool's description, else its name."""
    user_content = getattr(ctx.tool_context, "user_content", None)
    parts = getattr(user_content, "parts", None)
    if isinstance(parts, Sequence) and not isinstance(parts, (str, bytes)):
        texts = [
            text.strip()
            for text in (getattr(part, "text", None) for part in parts)
            if isinstance(text, str) and text.strip()
        ]
        if texts:
            return " ".join(texts)
    description = getattr(ctx.tool, "description", None)
    if isinstance(description, str) and description.strip():
        return description.strip()
    return ctx.tool.name


@experimental
def make_tool_pointer_binder_callback(
    binder: ToolPointerBinder,
    *,
    processor_store: (
        A2uiProcessorStore | A2uiRequestProcessor | A2uiProcessorProvider | None
    ) = None,
    allowed_tools: Collection[str] | None = None,
    surface_id_prefix: str = "tool_surface",
    intent_builder: IntentBuilder | None = None,
    actions_provider: ActionsProvider | None = None,
    bind_options: Mapping[str, ToolBindOptions] | None = None,
    timeout_seconds: float | None = None,
    on_binder_error: Literal["abstain", "raise"] = "abstain",
    skip_summarization: bool | SkipSummarizationPredicate = True,
) -> AfterToolCallbackFn:
    """Creates an ADK `after_tool_callback` backed by `ToolPointerBinder`.

    The callback is `make_tool_ui_callback` with a producer that calls
    `binder.bind_tool_output`, so everything that function documents applies:
    stripping of untrusted `A2UI_VALIDATED_JSON_KEY` values, registration
    order, validation against the session processor, and the effect of
    `skip_summarization` on parallel tool calls. When `binder` abstains, the
    tool's response passes through for the model to summarize.

    Args:
        binder: `ToolPointerBinder` used to bind tool outputs.
        processor_store: Optional `A2uiProcessorStore`, `A2uiRequestProcessor`,
            or provider returning the session's processor.
        allowed_tools: Optional allowlist of domain tool names eligible for
            binding. When None, all tools except `send_a2ui_json_to_client`
            are eligible.
        surface_id_prefix: Prefix for generated surface IDs.
        intent_builder: Optional callable building the intent text from the
            `ToolUiContext`. By default the intent is the user's text, else
            the tool's description, else its name.
        actions_provider: Optional callable supplying the actions the surface
            may bind.
        bind_options: Optional `ToolBindOptions` keyed by tool name, such as
            the paths to exclude from one tool's output.
        timeout_seconds: Optional deadline in seconds for each decision model
            call the binder makes.
        on_binder_error: Policy when binding raises, such as a decision model
            failure: `"abstain"` (default) logs a warning and lets the model
            summarize the tool's response; `"raise"` re-raises the exception.
        skip_summarization: Whether emitting UI sets
            `tool_context.actions.skip_summarization = True`, or a predicate
            taking the `ToolUiContext` that decides it per tool call.

    Returns:
        An async ADK `after_tool_callback` function.

    Raises:
        TypeError: If `allowed_tools` is a `str` or `bytes`.
        ValueError: If `on_binder_error` is not `"abstain"` or `"raise"`.
    """
    options_by_tool = dict(bind_options or {})

    async def bind(ctx: ToolUiContext) -> Sequence[AgentToRendererMessage] | None:
        options = options_by_tool.get(ctx.tool.name, _DEFAULT_BIND_OPTIONS)
        intent = (intent_builder or _default_intent)(ctx)
        actions = actions_provider(ctx) if actions_provider is not None else ()
        result = await binder.bind_tool_output(
            intent,
            ctx.tool.name,
            ctx.tool_response,
            actions=actions,
            surface_id=ctx.surface_id,
            exclude=options.exclude,
            mutable_paths=options.mutable_paths,
            labels=options.labels,
            context=options.context,
            timeout_seconds=timeout_seconds,
        )
        return None if result.abstained else result.messages

    return make_tool_ui_callback(
        bind,
        processor_store=processor_store,
        allowed_tools=allowed_tools,
        surface_id_prefix=surface_id_prefix,
        on_producer_error=on_binder_error,
        skip_summarization=skip_summarization,
    )
