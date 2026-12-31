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

"""Parser reading `<a2ui>` JSON `DecisionBlock`s and synthesizing A2UI messages."""

from __future__ import annotations

import asyncio
from collections.abc import Coroutine, Mapping, Sequence
from contextlib import ExitStack
import json
from typing import TYPE_CHECKING, Any, TypeVar

from a2ui.agent import (
    A2uiCompilationParseError,
    A2uiCompilationValidationError,
    A2uiPart,
    Parser,
    RawA2uiPart,
    RawResponsePart,
    RendererState,
    ResponsePart,
    TextPart,
    to_message_dicts,
)
from a2ui.core import A2uiError, A2uiParseError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.parser import JSON_PAYLOAD_START_RE, BlockLexer

from .._warnings import experimental
from .block import DecisionBlock

if TYPE_CHECKING:
    from .pipeline import ComposedDecisionSynthesizer, FallbackFn

A2UI_OPEN_TAG = "<a2ui>"
A2UI_CLOSE_TAG = "</a2ui>"

_T = TypeVar("_T")


def _run_sync(coro: Coroutine[Any, Any, _T], method: str) -> _T:
    """Runs `coro` with `asyncio.run` unless an event loop is already running."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    coro.close()
    raise RuntimeError(
        f"DecisionParser.{method}() cannot run inside a running event loop;"
        f" await DecisionParser.{method}_async() instead."
    )


def parse_blocks(raw: str) -> list[DecisionBlock]:
    """Parses one JSON object, or a JSON array of objects, into `DecisionBlock`s.

    Raises:
        A2uiCompilationParseError: If `raw` is not valid JSON.
        A2uiCompilationValidationError: If an object is not a valid block.
    """
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise A2uiCompilationParseError(
            f"Invalid DecisionBlock JSON: {exc.msg}",
            raw,
            line=exc.lineno,
            column=exc.colno,
            help_message="Write one strict JSON object per <a2ui> block.",
        ) from exc
    items = data if isinstance(data, list) else [data]
    blocks: list[DecisionBlock] = []
    for item in items:
        try:
            blocks.append(DecisionBlock.from_mapping(item))
        except (TypeError, ValueError) as exc:
            raise A2uiCompilationValidationError(
                f"Invalid DecisionBlock: {exc}",
                raw,
                help_message="Each block needs 'surfaceId' and 'intent'.",
            ) from exc
    return blocks


def decompile_to_blocks(
    messages: Sequence[AgentToRendererMessage | Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Summarizes A2UI messages as the `DecisionBlock` JSON that would show them.

    The summary is lossy: it keeps surface IDs, root data models, and
    deletions, and drops component layouts, which the engine chooses.
    """
    blocks: dict[str, dict[str, Any]] = {}
    for message in to_message_dicts(messages):
        for op_name in ("deleteSurface", "createSurface", "updateDataModel"):
            body = message.get(op_name)
            if isinstance(body, Mapping) and isinstance(body.get("surfaceId"), str):
                _summarize_operation(blocks, op_name, body)
    return list(blocks.values())


def _apply_pointer_update(payload: dict[str, Any], path: str, value: Any) -> None:
    """Applies one non-root RFC 6901 `updateDataModel` path onto `payload`."""
    raw_segments = path.lstrip("/").split("/")
    segments = [seg.replace("~1", "/").replace("~0", "~") for seg in raw_segments]
    if not segments:
        return
    cursor: dict[str, Any] = payload
    for seg in segments[:-1]:
        nxt = cursor.get(seg)
        if not isinstance(nxt, dict):
            nxt = {}
            cursor[seg] = nxt
        cursor = nxt
    leaf = segments[-1]
    if value is None:
        cursor.pop(leaf, None)
    else:
        cursor[leaf] = value


def _summarize_operation(
    blocks: dict[str, dict[str, Any]], op_name: str, body: Mapping[str, Any]
) -> None:
    """Folds one message operation into the per-surface block summaries."""
    sid = body["surfaceId"]
    if op_name == "deleteSurface":
        blocks[sid] = {"surfaceId": sid, "delete": True}
        return
    if op_name == "createSurface":
        replaced = bool(blocks.get(sid, {}).get("delete"))
        raw_dm = body.get("dataModel")
        entry: dict[str, Any] = {
            "surfaceId": sid,
            "intent": f"Show {sid}",
            "payload": dict(raw_dm) if isinstance(raw_dm, Mapping) else {},
        }
        if replaced:
            entry["replace"] = True
        blocks[sid] = entry
        return
    entry = blocks.setdefault(
        sid, {"surfaceId": sid, "intent": f"Show {sid}", "payload": {}}
    )
    if op_name == "updateDataModel":
        path = body.get("path")
        value = body.get("value")
        if path in (None, "", "/"):
            entry["payload"] = dict(value) if isinstance(value, Mapping) else {}
        elif isinstance(path, str) and path.startswith("/"):
            _apply_pointer_update(entry.setdefault("payload", {}), path, value)


@experimental
class DecisionParser(Parser):
    """Reads `<a2ui>` JSON `DecisionBlock`s and synthesizes A2UI v1.0 messages.

    Synthesis calls an async decision model, so async callers use
    `compile_async()` and `parse_response_async()`. The synchronous
    `compile()` and `parse_response()` run them with `asyncio.run()` and raise
    `RuntimeError` inside a running event loop.
    """

    def __init__(self, synthesizer: ComposedDecisionSynthesizer) -> None:
        """Initializes the parser around a `ComposedDecisionSynthesizer`."""
        self._synthesizer = synthesizer
        self._lexer = BlockLexer(
            open_tag=A2UI_OPEN_TAG,
            close_tag=A2UI_CLOSE_TAG,
            string_delimiters={'"'},
            single_line_comments=set(),
            payload_start_pattern=JSON_PAYLOAD_START_RE,
        )

    @property
    def catalogs(self) -> list[CatalogApi]:
        """The active transport catalogs in priority order."""
        return list(self._synthesizer.catalogs)

    @property
    def synthesizer(self) -> ComposedDecisionSynthesizer:
        """The synthesizer that turns blocks into messages."""
        return self._synthesizer

    def has_format_content(self, content: str, complete: bool = False) -> bool:
        """Checks whether `content` holds a `DecisionBlock` JSON block."""
        return any(
            isinstance(p.part, RawA2uiPart) and (not complete or p.is_final)
            for p in self.unwrap(content)
        )

    def wrap(self, blocks: Sequence[RawResponsePart]) -> str:
        """Wraps text and raw blocks into one tagged response string."""
        pieces: list[str] = []
        for block in blocks:
            inner = block.part if isinstance(block, RawResponsePart) else block
            if isinstance(inner, TextPart):
                pieces.append(inner.text)
            elif isinstance(inner, RawA2uiPart):
                pieces.append(f"{A2UI_OPEN_TAG}\n{inner.a2ui_raw}\n{A2UI_CLOSE_TAG}")
        return "\n".join(pieces)

    def unwrap(self, content: str) -> list[RawResponsePart]:
        """Splits a response into text and raw `<a2ui>` JSON blocks."""
        return self._lexer.tokenize(content)

    async def compile_async(
        self,
        raw: str,
        *,
        renderer_state: RendererState | None = None,
        fallback_fn: FallbackFn | None = None,
    ) -> list[AgentToRendererMessage]:
        """Parses and synthesizes every `DecisionBlock` in one raw block.

        Args:
            raw: The JSON text of one `<a2ui>` block.
            renderer_state: Optional state each block's messages are committed
                to. Without it, messages are validated statelessly.
            fallback_fn: Optional per-turn Tier 3 fallback override forwarded
                to `ComposedDecisionSynthesizer.synthesize`.
        """
        messages: list[AgentToRendererMessage] = []
        blocks = parse_blocks(raw)
        with ExitStack() as stack:
            if renderer_state is not None:
                stack.enter_context(renderer_state.transaction())
            stack.enter_context(self._synthesizer.transaction())
            for block in blocks:
                result = await self._synthesizer.synthesize(
                    block, renderer_state=renderer_state, fallback_fn=fallback_fn
                )
                messages.extend(result.messages)
        return messages

    def compile(
        self, format_content: str, *, is_final: bool = True
    ) -> list[AgentToRendererMessage]:
        """Synchronously compiles one block; a truncated block compiles to nothing.

        Raises:
            RuntimeError: If called inside a running event loop.
        """
        if not is_final:
            return []
        return _run_sync(self.compile_async(format_content), "compile")

    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        """Summarizes messages as `DecisionBlock` JSON (see `decompile_to_blocks`)."""
        blocks = decompile_to_blocks(a2ui_payload)
        return json.dumps(blocks[0] if len(blocks) == 1 else blocks, indent=2)

    async def parse_response_async(
        self,
        content: str,
        wrapped: bool = True,
        *,
        state: RendererState | None = None,
        fallback_fn: FallbackFn | None = None,
    ) -> list[ResponsePart]:
        """Parses a whole response, synthesizing each block in order.

        All blocks are committed to the state together: if any block fails,
        the state is left as it was. A block cut off before its closing tag
        raises `A2uiParseError`.

        Args:
            content: The response text.
            wrapped: False if the whole response is one untagged block.
            state: The state to commit to; a new one when None.
            fallback_fn: Optional per-turn Tier 3 fallback override forwarded
                to `compile_async`.

        Raises:
            A2uiError: If a block cannot be read or synthesized. The error's
                `partial_results` holds the parts before the failing block.
        """
        target = state if state is not None else self._empty_state()
        raw_parts = (
            self.unwrap(content)
            if wrapped
            else [RawResponsePart(part=RawA2uiPart(a2ui_raw=content), is_final=True)]
        )
        parts: list[ResponsePart] = []
        with target.transaction(), self._synthesizer.transaction():
            try:
                for raw_part in raw_parts:
                    if isinstance(raw_part.part, TextPart):
                        parts.append(raw_part.part)
                    elif isinstance(raw_part.part, RawA2uiPart):
                        if not raw_part.is_final:
                            raise A2uiParseError(
                                "The response ended inside an unclosed A2UI block,"
                                " before its closing tag."
                            )
                        messages = await self.compile_async(
                            raw_part.part.a2ui_raw,
                            renderer_state=target,
                            fallback_fn=fallback_fn,
                        )
                        parts.append(A2uiPart(a2ui=messages))
            except A2uiError as exc:
                setattr(exc, "partial_results", parts)
                raise
        return parts

    def parse_response(
        self,
        content: str,
        wrapped: bool = True,
        *,
        state: RendererState | None = None,
    ) -> list[ResponsePart]:
        """Synchronously runs `parse_response_async`.

        Raises:
            RuntimeError: If called inside a running event loop.
        """
        return _run_sync(
            self.parse_response_async(content, wrapped, state=state),
            "parse_response",
        )


__all__ = [
    "A2UI_CLOSE_TAG",
    "A2UI_OPEN_TAG",
    "DecisionParser",
    "decompile_to_blocks",
    "parse_blocks",
]
