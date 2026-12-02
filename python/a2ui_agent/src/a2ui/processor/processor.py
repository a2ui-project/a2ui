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

"""Central request processor facade for A2UI agents."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Literal, cast, overload

from pydantic import BaseModel

from a2ui.core import A2uiCatalogError, A2uiError, CatalogApi
from a2ui.core.common import to_protocol_version
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_format import InferenceFormat, InferenceFormatFactory
from a2ui.inference_formats.express import ExpressFormatFactory
from a2ui.parser import (
    A2uiPart,
    ErrorPart,
    Parser,
    ResponsePart,
    ResponseStream,
    StreamPart,
    TextPart,
)
from a2ui.transformers.base import A2uiTransformer
from a2ui.utils import RendererState, to_version_number, validate_payload
from a2ui.utils._catalogs import check_catalogs

__all__ = [
    "A2uiRequestProcessor",
]


def _apply_catalog_transformers(
    catalogs: Sequence[CatalogApi],
    transformers: Sequence[A2uiTransformer],
) -> list[CatalogApi]:
    """Folds `transform_catalogs` forward across `transformers` and checks validity."""
    current = list(catalogs)
    for transformer in transformers:
        current = list(transformer.transform_catalogs(current))
    return check_catalogs(current)


def _record_pre_transform_surfaces(
    messages: Sequence[AgentToRendererMessage],
    surface_catalogs: dict[str, str | None],
) -> None:
    """Updates `surface_catalogs` from pre-transform createSurface/deleteSurface."""
    for msg in messages:
        dumped: Mapping[str, Any] = (
            msg.model_dump(by_alias=True, exclude_none=True)
            if isinstance(msg, BaseModel)
            else cast(Mapping[str, Any], msg)
        )
        create_op = dumped.get("createSurface")
        if isinstance(create_op, Mapping):
            sid = create_op.get("surfaceId")
            if isinstance(sid, str):
                cid = create_op.get("catalogId")
                surface_catalogs[sid] = cid if isinstance(cid, str) else None
            continue
        delete_op = dumped.get("deleteSurface")
        if isinstance(delete_op, Mapping):
            sid = delete_op.get("surfaceId")
            if isinstance(sid, str):
                surface_catalogs.pop(sid, None)


def _run_message_transformers(
    messages: Sequence[AgentToRendererMessage],
    transformers: Sequence[A2uiTransformer],
    surface_catalogs: Mapping[str, str | None],
) -> list[AgentToRendererMessage]:
    """Folds `transform_messages` in reverse transformer order."""
    current = list(messages)
    for transformer in reversed(transformers):
        current = list(
            transformer.transform_messages(current, surface_catalogs=surface_catalogs)
        )
    return current


def _build_inference_state(
    inference_catalogs: Sequence[CatalogApi],
    transport_state: RendererState,
    known_inference_surfaces: Mapping[str, str | None],
) -> RendererState:
    """Creates an inference-side `RendererState` seeded with known surfaces."""
    inference_state = RendererState(inference_catalogs)
    version = to_version_number(
        to_protocol_version(inference_catalogs[0].protocol_version)
    )
    seed_map: dict[str, str | None] = {}
    for sid in transport_state.surface_ids:
        surf = transport_state.get_surface(sid)
        seed_map[sid] = (
            surf.default_catalog.catalog_id
            if surf is not None and surf.default_catalog is not None
            else None
        )
    seed_map.update(known_inference_surfaces)
    seed_messages: list[dict[str, Any]] = []
    for sid, cid in seed_map.items():
        op: dict[str, Any] = {"surfaceId": sid}
        if cid is not None:
            op["catalogId"] = cid
        seed_messages.append({"version": version, "createSurface": op})
    if seed_messages:
        inference_state.apply(seed_messages)
    return inference_state


class _TransformingResponseStream(ResponseStream[StreamPart]):
    """Wraps a format `ResponseStream` to transform and validate each `A2uiPart`."""

    def __init__(
        self,
        *,
        inner: ResponseStream[StreamPart],
        transport_state: RendererState,
        transformers: tuple[A2uiTransformer, ...],
        surface_catalogs: dict[str, str | None],
        after_rejected_block: Literal["end", "continue"],
    ) -> None:
        self._inner = inner
        self._transport_state = transport_state
        self._transformers = transformers
        self._surface_catalogs = surface_catalogs
        self._after_rejected_block = after_rejected_block
        self._touched: dict[str, None] = {}
        self._ended = False

    @property
    def state(self) -> RendererState:
        return self._transport_state

    @property
    def is_in_block(self) -> bool:
        return not self._ended and self._inner.is_in_block

    def _transform_part(
        self, part: StreamPart, emitted: list[StreamPart]
    ) -> StreamPart:
        if not isinstance(part, A2uiPart):
            return part
        snapshot = dict(self._surface_catalogs)
        try:
            transformed = _run_message_transformers(
                part.a2ui, self._transformers, snapshot
            )
            with self._transport_state.transaction():
                touched = self._transport_state.apply(transformed)
            _record_pre_transform_surfaces(part.a2ui, snapshot)
            self._surface_catalogs.clear()
            self._surface_catalogs.update(snapshot)
            self._touched.update(dict.fromkeys(touched))
            return A2uiPart(a2ui=transformed)
        except A2uiError as err:
            if self._after_rejected_block == "continue":
                return ErrorPart(error=err)
            self._ended = True
            setattr(err, "partial_results", emitted)
            raise

    def _process_parts(self, parts: Sequence[StreamPart]) -> list[StreamPart]:
        emitted: list[StreamPart] = []
        for part in parts:
            emitted.append(self._transform_part(part, emitted))
        return emitted

    def feed(self, chunk: str) -> list[StreamPart]:
        if self._ended:
            raise ValueError("The response stream has ended.")
        try:
            parts = self._inner.feed(chunk)
        except A2uiError as err:
            self._ended = True
            partial = getattr(err, "partial_results", ())
            if partial:
                setattr(err, "partial_results", self._process_parts(partial))
            raise
        return self._process_parts(parts)

    def close(self) -> list[StreamPart]:
        if self._ended:
            return []
        self._ended = True
        try:
            parts = self._inner.close()
        except A2uiError as err:
            partial = getattr(err, "partial_results", ())
            if partial:
                setattr(err, "partial_results", self._process_parts(partial))
            raise
        emitted = self._process_parts(parts)
        if self._touched:
            try:
                self._transport_state.check_topology(self._touched)
            except A2uiError as err:
                if self._after_rejected_block == "continue":
                    emitted.append(ErrorPart(error=err))
                    return emitted
                setattr(
                    err,
                    "partial_results",
                    [p for p in emitted if isinstance(p, TextPart)],
                )
                raise
        return emitted


class A2uiRequestProcessor:
    """Central request processor facade unifying multi-catalog capability resolution, prompt rendering, parser creation, and validation."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        format_factory: InferenceFormatFactory | None = None,
        *,
        state: RendererState | None = None,
        transformers: Sequence[A2uiTransformer] | None = None,
    ):
        """Initializes A2uiRequestProcessor, resolving active catalogs and instantiating validator and format strategy.

        Args:
            catalogs: List of active transport Catalog instances.
            examples: Optional list of prompt example turns.
            format_factory: Format factory for instantiating format strategies (defaults to ExpressFormatFactory).
            state: The renderer state a canvas agent keeps for the
                conversation. `parse_response` and `open_stream` use it when
                a call passes none. Without one, each call checks the response
                against a new state, as a chat agent wants. A processor bound
                to a state serves only that conversation.
            transformers: Optional sequence of composable `A2uiTransformer`
                instances. `transform_catalogs` runs in forward order to build
                `inference_catalogs` for prompting and parsing;
                `transform_messages` runs in reverse order before committing
                to the transport `RendererState`.

        Raises:
            A2uiCatalogError: If no active catalogs are provided, if `state`
                holds other catalogs, or if a transformer produces invalid or
                incompatible catalogs.
            A2uiValidationError: If any prompt example fails validation against the active catalogs.
        """
        if not catalogs:
            raise A2uiCatalogError("At least one active catalog is required.")
        self._active_catalogs = list(catalogs)
        self._transformers: tuple[A2uiTransformer, ...] = (
            tuple(transformers) if transformers else ()
        )
        self._inference_catalogs = (
            _apply_catalog_transformers(self._active_catalogs, self._transformers)
            if self._transformers
            else list(self._active_catalogs)
        )
        self._examples = (
            [list(turn) for turn in examples] if examples is not None else None
        )
        if self._examples:
            for turn in self._examples:
                validate_payload(self._active_catalogs, turn)
        factory = (
            format_factory if format_factory is not None else ExpressFormatFactory()
        )
        self._format: InferenceFormat = factory.create_format(
            catalogs=self._inference_catalogs,
            examples=self._examples,
        )
        self._parser: Parser | None = None
        self._check_state(state)
        self._state = state
        self._inference_surface_catalogs: dict[str, str | None] = {}

    @property
    def active_catalogs(self) -> list[CatalogApi]:
        """Returns the list of active negotiated transport Catalog instances."""
        return list(self._active_catalogs)

    @property
    def inference_catalogs(self) -> list[CatalogApi]:
        """Returns the catalogs exposed to the inference format after `transform_catalogs`."""
        return list(self._inference_catalogs)

    @property
    def transformers(self) -> tuple[A2uiTransformer, ...]:
        """Returns the configured `A2uiTransformer` chain in registration order."""
        return self._transformers

    @property
    def examples(self) -> list[list[AgentToRendererMessage]] | None:
        """Returns the ordered list of prompt example turns."""
        if self._examples is None:
            return None
        return [list(turn) for turn in self._examples]

    @property
    def format(self) -> InferenceFormat:
        """Returns the InferenceFormat bound to this processor."""
        return self._format

    @property
    def state(self) -> RendererState | None:
        """The renderer state bound to this processor, if any."""
        return self._state

    @property
    def prompt_snippet(self) -> str:
        """Format-specific system prompt instruction snippet."""
        return self._format.prompt_generator.generate()

    @property
    def parser(self) -> Parser:
        """The parser for the format, bound to the inference catalogs.

        A parser holds no state, so the processor creates one and reuses it.
        """
        if self._parser is None:
            self._parser = self._format.create_parser()
        return self._parser

    def create_state(self) -> RendererState:
        """Creates an empty renderer state that holds the active transport catalogs.

        A canvas agent keeps the state for the whole conversation and passes
        it to `parse_response` or `open_stream` on every turn.
        """
        return RendererState(self._active_catalogs)

    def parse_response(
        self,
        content: str,
        wrapped: bool = True,
        *,
        state: RendererState | None = None,
    ) -> list[ResponsePart]:
        """Parses and validates the LLM response into ResponseParts.

        Args:
            content: The response text.
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the response against and apply
                it to. Defaults to the state bound to the processor. With
                neither, the response is checked on its own, against a new
                state.

        Raises:
            A2uiCatalogError: If the state holds other catalogs than the
                processor.
        """
        target = self._resolve_state(state)
        if not self._transformers:
            return self.parser.parse_response(content, wrapped, state=target)
        return self._parse_with_transformers(content, wrapped, target)

    def _parse_with_transformers(
        self,
        content: str,
        wrapped: bool,
        target: RendererState | None,
    ) -> list[ResponsePart]:
        transport_state = target if target is not None else self.create_state()
        known = (
            self._inference_surface_catalogs
            if target is not None and target is self._state
            else {}
        )
        inference_state = _build_inference_state(
            self._inference_catalogs, transport_state, known
        )
        parsed = self.parser.parse_response(content, wrapped, state=inference_state)
        working_surfaces = dict(known)
        response_parts: list[ResponsePart] = []
        touched: dict[str, None] = {}
        with transport_state.transaction():
            try:
                for part in parsed:
                    if isinstance(part, TextPart):
                        response_parts.append(part)
                        continue
                    transformed = _run_message_transformers(
                        part.a2ui, self._transformers, working_surfaces
                    )
                    _record_pre_transform_surfaces(part.a2ui, working_surfaces)
                    block_touched = transport_state.apply(transformed)
                    touched.update(dict.fromkeys(block_touched))
                    response_parts.append(A2uiPart(a2ui=transformed))
            except A2uiError as err:
                setattr(err, "partial_results", response_parts)
                raise
            try:
                if touched:
                    transport_state.check_topology(touched)
            except A2uiError as err:
                setattr(
                    err,
                    "partial_results",
                    [p for p in response_parts if isinstance(p, TextPart)],
                )
                raise
        if target is not None and target is self._state:
            self._inference_surface_catalogs.clear()
            self._inference_surface_catalogs.update(working_surfaces)
        return response_parts

    @overload
    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end"] = "end",
    ) -> ResponseStream[ResponsePart]:
        ...

    @overload
    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"],
    ) -> ResponseStream[StreamPart]:
        ...

    def open_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> ResponseStream[StreamPart]:
        """Opens a stream that reads one LLM response chunk by chunk.

        Args:
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the response against and apply
                it to, as for `parse_response`.
            after_rejected_block: Whether to read past a rejected block, as
                for `Parser.open_stream`.

        Raises:
            A2uiCatalogError: If the state holds other catalogs than the
                processor.
            NotImplementedError: If the format cannot be read incrementally.
        """
        target = self._resolve_state(state)
        if not self._transformers:
            return self.parser.open_stream(
                wrapped=wrapped,
                state=target,
                after_rejected_block=after_rejected_block,
            )
        transport_state = target if target is not None else self.create_state()
        surface_map = (
            self._inference_surface_catalogs
            if target is not None and target is self._state
            else {}
        )
        inference_state = _build_inference_state(
            self._inference_catalogs, transport_state, surface_map
        )
        inner = self.parser.open_stream(
            wrapped=wrapped,
            state=inference_state,
            after_rejected_block=after_rejected_block,
        )
        return _TransformingResponseStream(
            inner=inner,
            transport_state=transport_state,
            transformers=self._transformers,
            surface_catalogs=surface_map,
            after_rejected_block=after_rejected_block,
        )

    def _resolve_state(self, state: RendererState | None) -> RendererState | None:
        if state is None:
            return self._state
        self._check_state(state)
        return state

    def accepts_state(self, state: RendererState) -> bool:
        """Whether the processor can check responses against a renderer state.

        A state is accepted when it holds the processor's active catalogs, in
        the same order, since the order decides which catalog a surface
        resolves to. A state made with `create_state` is always accepted. An
        agent that keeps a state per conversation calls this to tell whether
        the state still fits the request's catalogs, and makes a new one with
        `create_state` when it doesn't.
        """
        return _catalog_keys(state.catalogs) == _catalog_keys(self._active_catalogs)

    def _check_state(self, state: RendererState | None) -> None:
        if state is None or self.accepts_state(state):
            return
        raise A2uiCatalogError(
            f"The renderer state holds catalogs {_catalog_keys(state.catalogs)},"
            " but the processor's active catalogs are"
            f" {_catalog_keys(self._active_catalogs)}."
        )


def _catalog_keys(catalogs: Sequence[CatalogApi]) -> list[tuple[str, str]]:
    """The id and normalized protocol version of each catalog, in order."""
    return [
        (c.catalog_id, to_protocol_version(c.protocol_version).value) for c in catalogs
    ]
