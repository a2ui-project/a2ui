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

from __future__ import annotations

from collections.abc import AsyncIterable, Iterable, Mapping, Sequence
import logging
from typing import Any, Protocol

from a2a.types import Message
from a2a.types import Part
from pydantic import BaseModel

from a2ui.constants import A2UI_CLOSE_TAG
from a2ui.constants import A2UI_OPEN_TAG
from a2ui.core import A2uiCatalogError
from a2ui.core import to_protocol_version
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import to_message_dicts
from a2ui.inference_formats.direct_json import read_json
from a2ui.parser import A2uiPart
from a2ui.parser import AsyncResponseStream
from a2ui.parser import BlockLexer
from a2ui.parser import JSON_PAYLOAD_START_RE
from a2ui.parser import Parser
from a2ui.parser import RawA2uiPart
from a2ui.parser import ResponsePart
from a2ui.parser import ResponseStream
from a2ui.parser import TextPart
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState
from a2ui.utils import to_version_number

from . import _compat

logger = logging.getLogger(__name__)

MIME_TYPE_KEY = "mimeType"
A2UI_MIME_TYPE = "application/a2ui+json"
DEPRECATED_A2UI_MIME_TYPE = "application/json+a2ui"


class A2uiDataPartView(Protocol):
    """The data and metadata of an A2UI data Part, as `get_a2ui_datapart` returns.

    On a2a-sdk 0.3 it is the Part's `DataPart`. On 1.x it is a read-only copy:
    changing its dicts doesn't change the Part.
    """

    @property
    def data(self) -> dict[str, Any]:
        """The A2UI message."""
        ...

    @property
    def metadata(self) -> dict[str, Any] | None:
        """The Part's metadata, such as its `mimeType`."""
        ...


_BLOCK_LEXER = BlockLexer(
    open_tag=A2UI_OPEN_TAG,
    close_tag=A2UI_CLOSE_TAG,
    # JSON strings are double-quoted only and JSON has no comments, so an
    # apostrophe or `#` in a block never hides its close tag.
    string_delimiters={'"'},
    single_line_comments=set(),
    # When the open tag is missing, the block starts at the first line that
    # opens a JSON array or object.
    payload_start_pattern=JSON_PAYLOAD_START_RE,
)


def _wire_version(version: ProtocolVersion | str) -> str | None:
    """Returns the `version` a message of a protocol version carries, if any.

    v0.8 messages carry no `version`, and a version this SDK doesn't define
    has no known wire form, so both give `None`.
    """
    try:
        protocol_version = to_protocol_version(version)
    except ValueError:
        return None
    if protocol_version is ProtocolVersion.V0_8:
        return None
    return str(protocol_version.value)


def create_a2ui_part(
    a2ui_data: dict[str, Any], version: ProtocolVersion | str | None = None
) -> Part:
    """Creates an A2A Part containing A2UI data.

    Args:
        a2ui_data: The A2UI data dictionary. It isn't modified.
        version: The A2UI version: a `ProtocolVersion`, or a version string with
            or without a leading "v". Defaults to the message's own `version`
            field. Without either, or for v0.8 and v0.9, the part uses the
            deprecated MIME type. For v0.9 and later, a message without a
            `version` field gets the one this version requires, such as
            `"v0.9"` or `"1.0"`. A message's own `version` field is kept.

    Returns:
        An A2A Part with a DataPart containing the A2UI data.
    """
    if version is None and isinstance(a2ui_data.get("version"), str):
        version = a2ui_data["version"]
    mime_type = A2UI_MIME_TYPE
    if version is None or to_version_number(version) in ("0.8", "0.9"):
        mime_type = DEPRECATED_A2UI_MIME_TYPE

    if version is not None and "version" not in a2ui_data:
        wire_version = _wire_version(version)
        if wire_version is not None:
            a2ui_data = {"version": wire_version, **a2ui_data}

    return _compat.make_data_part(
        a2ui_data,
        metadata={
            MIME_TYPE_KEY: mime_type,
        },
    )


def is_a2ui_part(part: Part) -> bool:
    """Checks if an A2A Part contains A2UI data.

    Args:
        part: The A2A Part to check.

    Returns:
        True if the part contains A2UI data, False otherwise.
    """
    if part is None or not _compat.is_data_part(part):
        return False
    return _compat.part_metadata(part).get(MIME_TYPE_KEY) in (
        A2UI_MIME_TYPE,
        DEPRECATED_A2UI_MIME_TYPE,
    ) or _compat.part_media_type(part) in (A2UI_MIME_TYPE, DEPRECATED_A2UI_MIME_TYPE)


def get_a2ui_datapart(part: Part) -> A2uiDataPartView | None:
    """Extracts the data view containing A2UI data from an A2A Part, if present.

    On a2a-sdk 0.3 this is the inner `DataPart`. On 1.x it is a read-only copy
    with `data` and `metadata` dicts, whose metadata has the Part's
    `media_type` as its `mimeType` when it has none, so existing readers keep
    working. Use `get_a2ui_data` to read just the payload.

    Args:
        part: The A2A Part to extract A2UI data from.

    Returns:
        The data view containing A2UI data if present, None otherwise. On 1.x a
        Part whose data isn't a JSON object has none.
    """
    if not is_a2ui_part(part):
        return None
    view: A2uiDataPartView | None = _compat.data_part_view(part)
    return view


def get_a2ui_data(part: Part) -> dict[str, Any] | None:
    """Extracts the Python-native A2UI payload from an A2A Part, if present.

    Args:
        part: The A2A Part to extract A2UI data from.

    Returns:
        The A2UI message if the Part is an A2UI data Part holding a JSON
        object, None otherwise.
    """
    if not is_a2ui_part(part):
        return None
    return _compat.data_part_dict(part)


def get_a2ui_messages(source: Message | Iterable[Part]) -> list[dict[str, Any]]:
    """Returns the A2UI messages that an A2A message's A2UI parts carry.

    Each A2UI `DataPart` carries one A2UI message, such as a renderer's
    `action` or `callAgentFunction`. Parts that aren't A2UI are skipped, so
    compare the count with the message's parts to tell whether it holds
    anything else.

    Args:
        source: An A2A `Message`, or its parts.

    Returns:
        The A2UI messages, in the order of the parts.
    """
    parts = source.parts if isinstance(source, Message) else source
    messages: list[dict[str, Any]] = []
    for part in parts:
        data = get_a2ui_data(part)
        if data is not None:
            messages.append(data)
    return messages


def create_a2ui_parts(
    messages: Iterable[BaseModel | Mapping[str, Any]],
    version: ProtocolVersion | str | None = None,
) -> list[Part]:
    """Wraps A2UI messages, such as the replies of an RPC handler, as A2A parts.

    Use it for the replies of `RendererToAgentMessageProcessor`:

    ```python
    result = await processor.process_message(message)
    parts = create_a2ui_parts(result.replies)
    ```

    Args:
        messages: The A2UI messages, as schema models or as parsed JSON.
            Models are serialized as by `to_message_dicts`: JSON-ready, by
            wire alias, with only the fields that were set (which keeps a
            `value` of `None` in an `agentFunctionResponse`), plus the
            model's `version` for v0.9 and later.
        version: The A2UI version, as for `create_a2ui_part`. Defaults to
            each message's own `version` field.

    Returns:
        One A2UI part per message, in order.
    """
    parts: list[Part] = []
    for message in messages:
        if isinstance(message, BaseModel):
            # Serialized as `to_message_dicts` does, which takes only
            # agent-to-renderer models.
            data = message.model_dump(mode="json", by_alias=True, exclude_unset=True)
            msg_version = getattr(message, "version", None)
            if msg_version == "v0.8":
                data.pop("version", None)
            elif isinstance(msg_version, str) and "version" not in data:
                data = {"version": msg_version, **data}
        else:
            data = dict(message)
        parts.append(create_a2ui_part(data, version=version))
    return parts


def to_a2a_parts(
    response_parts: Sequence[ResponsePart],
    version: ProtocolVersion | str | None = None,
) -> list[Part]:
    """Converts parsed response parts into A2A Parts.

    Text becomes a `TextPart`, and each A2UI message becomes its own
    `DataPart`. Empty text is dropped.

    Args:
        response_parts: The parts from `A2uiRequestProcessor.process_response`,
            `Parser.parse_response`, `AsyncResponseStream.feed`, or
            `ResponseStream.feed`.
        version: The A2UI protocol version to tag the data parts with.

    Returns:
        The A2A Parts, in the order of the response.
    """
    parts: list[Part] = []
    for part in response_parts:
        if isinstance(part, TextPart) and part.text:
            parts.append(_compat.make_text_part(part.text))
        elif isinstance(part, A2uiPart):
            for message in to_message_dicts(part.a2ui):
                parts.append(create_a2ui_part(message, version=version))
    return parts


def _validate_parser_and_state(
    parser: Parser | A2uiRequestProcessor,
    state: RendererState | None,
    *,
    require_sync: bool,
) -> None:
    """Validates caller-supplied parser/processor and state before parsing LLM output."""
    if not isinstance(parser, (A2uiRequestProcessor, Parser)):
        raise TypeError(
            "Expected 'parser' to be an A2uiRequestProcessor or Parser, got"
            f" {type(parser).__name__}."
        )
    if isinstance(parser, A2uiRequestProcessor):
        if require_sync and parser.pipeline is not None:
            raise RuntimeError(
                "parse_content_to_parts() cannot run a processor transformer"
                " pipeline synchronously; use 'await"
                " process_content_to_parts(...)' instead (or pass catalog-only"
                " transformers to CatalogConfig(catalog, transformers=...)"
                " for synchronous use)."
            )
        if state is not None and not parser.accepts_state(state):
            raise A2uiCatalogError(
                "The renderer state does not match the processor's active"
                " transport catalogs."
            )


def parse_content_to_parts(
    content: str,
    parser: Parser | A2uiRequestProcessor,
    fallback_text: str | None = None,
    version: ProtocolVersion | str | None = None,
    *,
    state: RendererState | None = None,
) -> list[Part]:
    """Synchronously parses a whole LLM response into A2A Parts, dropping invalid A2UI.

    Deprecated:
        When passing an `A2uiRequestProcessor`, prefer
        `await process_content_to_parts(...)`. `parse_content_to_parts` only
        supports processors without a transformer pipeline (`pipeline is None`)
        or a raw `Parser`. When passed a processor with a non-empty transformer
        pipeline, raises `RuntimeError` directing the caller to
        `await process_content_to_parts(...)` (or `CatalogConfig` for
        synchronous catalog-only pruning).

    The response is checked against `state`, or against the processor's bound
    state (or a new renderer state when there is none). If it fails to parse or
    validate, the error is logged and no parts are returned, so use
    `to_a2a_parts` with `A2uiRequestProcessor.process_response` to handle the
    error instead.

    Args:
        content: The LLM response content, potentially containing A2UI delimiters.
        parser: The `A2uiRequestProcessor` or `Parser` instance used to extract
          and validate format parts.
        fallback_text: Optional text to return if no parts are successfully
          created.
        version: The A2UI version, as for `create_a2ui_part`.
        state: The renderer state a canvas agent keeps for the conversation.
          The response is checked against it and, if it passes, applied to it,
          so a response may update a surface from an earlier turn.

    Returns:
        A list of A2A Part objects (TextPart and/or DataPart).

    Raises:
        TypeError: If `parser` is neither an `A2uiRequestProcessor` nor a `Parser`.
        RuntimeError: If `parser` is an `A2uiRequestProcessor` with a
          transformer pipeline configured.
        A2uiCatalogError: If `parser` is an `A2uiRequestProcessor` and `state`
          holds catalogs that do not match the processor's active catalogs.
    """
    _validate_parser_and_state(parser, state, require_sync=True)
    parts: list[Part] = []
    try:
        parts = to_a2a_parts(parser.parse_response(content, state=state), version)
    except Exception as e:
        # The error may quote the response, so its text is only logged at
        # debug level.
        logger.warning("Failed to parse A2UI response: %s", type(e).__name__)
        logger.debug("A2UI response parse error: %s", e)

    if not parts and fallback_text:
        parts.append(_compat.make_text_part(fallback_text))

    return parts


async def process_content_to_parts(
    content: str,
    parser: Parser | A2uiRequestProcessor,
    fallback_text: str | None = None,
    version: ProtocolVersion | str | None = None,
    *,
    state: RendererState | None = None,
) -> list[Part]:
    """Asynchronously processes an LLM response into A2A Parts, dropping invalid A2UI.

    When passed an `A2uiRequestProcessor`, awaits `parser.process_response(...)`
    so its full async transformer pipeline (including sync and `async def`
    macros in `MacroExpander`) runs before transport validation. When passed a
    raw `Parser`, parses directly without transformer pipelines. Like
    `parse_content_to_parts`, logs and drops invalid A2UI, returning
    `fallback_text` if provided and no parts were produced.

    Args:
        content: The LLM response content, potentially containing A2UI delimiters.
        parser: The `A2uiRequestProcessor` or `Parser` used to parse, lower,
          and validate the response.
        fallback_text: Optional text to return if no parts are successfully
          created.
        version: The A2UI version, as for `create_a2ui_part`.
        state: Optional renderer state overriding `parser.state` (for an
          `A2uiRequestProcessor`) or validating against canvas state.

    Returns:
        A list of A2A Part objects (TextPart and/or DataPart).

    Raises:
        TypeError: If `parser` is neither an `A2uiRequestProcessor` nor a `Parser`.
        A2uiCatalogError: If `parser` is an `A2uiRequestProcessor` and `state`
          holds catalogs that do not match the processor's active catalogs.
    """
    _validate_parser_and_state(parser, state, require_sync=False)
    parts: list[Part] = []
    try:
        response_parts = (
            await parser.process_response(content, state=state)
            if isinstance(parser, A2uiRequestProcessor)
            else parser.parse_response(content, state=state)
        )
        parts = to_a2a_parts(response_parts, version)
    except Exception as e:
        # The error may quote the response, so its text is only logged at
        # debug level.
        logger.warning("Failed to parse A2UI response: %s", type(e).__name__)
        logger.debug("A2UI response parse error: %s", e)

    if not parts and fallback_text:
        parts.append(_compat.make_text_part(fallback_text))

    return parts


def extract_a2ui_json_to_parts(
    content: str,
    fallback_text: str | None = None,
    version: ProtocolVersion | str | None = None,
) -> list[Part]:
    """Extracts conversational text and `<a2ui-json>` blocks into A2A Parts.

    Splits `<a2ui-json>` blocks from an LLM response without requiring a
    configured `Catalog` or `Parser`, wrapping each JSON message dictionary in
    an A2A `DataPart` without schema or surface-state validation. A block that
    is unclosed, is not JSON, or is not a JSON object or array of objects is
    logged and skipped. Use `parse_content_to_parts` when a `Parser` is
    available.

    Args:
        content: The LLM response content, potentially containing `<a2ui-json>`
            delimiters.
        fallback_text: Optional text to return if no parts are successfully
            created.
        version: The A2UI version, as for `create_a2ui_part`.

    Returns:
        A list of A2A Part objects (TextPart and/or DataPart).
    """
    parts: list[Part] = []
    try:
        for raw_part in _BLOCK_LEXER.tokenize(content):
            if isinstance(raw_part.part, TextPart):
                if raw_part.part.text:
                    parts.append(_compat.make_text_part(raw_part.part.text))
            elif isinstance(raw_part.part, RawA2uiPart):
                if not raw_part.is_final:
                    logger.warning("Skipping unclosed A2UI JSON block.")
                    continue
                try:
                    data = read_json(raw_part.part.a2ui_raw)
                    for message in to_message_dicts(data):
                        parts.append(create_a2ui_part(message, version=version))
                except Exception as e:
                    logger.warning(
                        "Failed to parse A2UI block JSON: %s", type(e).__name__
                    )
                    logger.debug("A2UI block JSON parse error: %s", e)
    except Exception as e:
        logger.warning("Failed to parse A2UI response: %s", type(e).__name__)
        logger.debug("A2UI response parse error: %s", e)

    if not parts and fallback_text:
        parts.append(_compat.make_text_part(fallback_text))

    return parts


async def stream_response_to_parts(
    stream: ResponseStream[ResponsePart] | AsyncResponseStream[ResponsePart],
    token_stream: AsyncIterable[str],
    version: ProtocolVersion | str | None = None,
) -> AsyncIterable[Part]:
    """Reads a stream of LLM tokens into A2A Parts incrementally.

    Accepts either an asynchronous `AsyncResponseStream` (from
    `A2uiRequestProcessor.create_stream`, supporting configured pipelines and
    `async def` macros) or a synchronous `ResponseStream` (from
    `Parser.open_stream` or the deprecated `A2uiRequestProcessor.open_stream`).
    Each token is fed to the stream, and the stream is closed
    after the last token, so text still held back is emitted and a block left
    open raises.

    Args:
        stream: The sync or async stream that reads the response. The state it
            was opened with is the one the response is checked against.
        token_stream: An async iterable of strings (tokens).
        version: The A2UI version, as for `create_a2ui_part`.

    Yields:
        A2A Part objects as they are discovered in the stream.
    """
    if isinstance(stream, AsyncResponseStream):
        async for token in token_stream:
            for part in to_a2a_parts(await stream.feed(token), version):
                yield part
        for part in to_a2a_parts(await stream.close(), version):
            yield part
        return

    async for token in token_stream:
        for part in to_a2a_parts(stream.feed(token), version):
            yield part
    for part in to_a2a_parts(stream.close(), version):
        yield part
