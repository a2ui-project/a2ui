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

from collections.abc import Sequence
import logging
from typing import Literal, overload

from a2ui.catalog_transformers import (
    TransformerPipeline,
    TransformerStage,
)
from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiValidationError,
    CatalogApi,
)
from a2ui.core.common import to_protocol_version
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_format import InferenceFormat, InferenceFormatFactory
from a2ui.inference_formats.express import ExpressFormatFactory
from a2ui.parser import (
    A2uiCompilationError,
    A2uiPart,
    AsyncResponseStream,
    Parser,
    RawA2uiPart,
    RawResponsePart,
    ResponsePart,
    ResponseStream,
    StreamPart,
    TextPart,
    to_message_models,
)
from a2ui.utils import RendererState, validate_payload
from a2ui.utils.renderer_state import _create_stateless_state

from ._streaming import (
    AsyncTransformingResponseStream,
    SyncToAsyncResponseStream,
    _build_inference_state,
)

__all__ = [
    "A2uiRequestProcessor",
]

logger = logging.getLogger(__name__)


class A2uiRequestProcessor:
    """Central request processor facade unifying multi-catalog capability resolution, prompt rendering, parser creation, transformer lowering, and validation."""

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        format_factory: InferenceFormatFactory | None = None,
        *,
        state: RendererState | None = None,
        transformers: Sequence[TransformerStage] | TransformerPipeline | None = None,
        _filter_invalid_examples: bool = False,
    ):
        """Initializes A2uiRequestProcessor, resolving active catalogs, applying transformers, and instantiating validator and format strategy.

        Args:
            catalogs: List of active negotiated transport Catalog instances.
            examples: Optional list of prompt example turns.
            format_factory: Format factory for instantiating format strategies (defaults to ExpressFormatFactory).
            state: The renderer state a canvas agent keeps for the
                conversation. `process_response`, `create_stream`, and the
                deprecated `parse_response` / `open_stream` methods use it when
                a call passes none. Without one, each call checks the response
                against a new state, as a chat agent wants. A processor bound
                to a state serves only that conversation.
            transformers: Optional stateless inference-layer catalog/message
                transformers (such as ``MacroExpander`` or
                ``ComponentPruningTransformer``) applied between inference and
                transport. A processor with a non-empty transformer pipeline
                must be invoked via the async ``process_response`` /
                ``create_stream`` methods; for synchronous catalog-only
                pruning, pass transformers on ``CatalogConfig`` instead.
            _filter_invalid_examples: Internal (used by `A2uiGenerator`): drop
                example turns invalid against the inference catalogs instead of
                raising.

        Raises:
            A2uiCatalogError: If no active catalogs are provided, or if `state`
                holds other catalogs.
            A2uiValidationError: If any prompt example fails validation against the inference catalogs.
        """
        if not catalogs:
            raise A2uiCatalogError("At least one active catalog is required.")
        self._active_catalogs = list(catalogs)
        self._pipeline: TransformerPipeline | None = None
        if transformers is not None:
            pipeline = (
                transformers
                if isinstance(transformers, TransformerPipeline)
                else TransformerPipeline(transformers)
            )
            if pipeline.transformers:
                self._pipeline = pipeline

        self._inference_catalogs = (
            self._pipeline.transform_catalogs(self._active_catalogs)
            if self._pipeline is not None
            else list(self._active_catalogs)
        )
        if not self._inference_catalogs:
            raise A2uiCatalogError(
                "Transformer pipeline produced zero inference catalogs."
            )

        self._examples = (
            [list(turn) for turn in examples] if examples is not None else None
        )
        if self._examples is not None:
            if _filter_invalid_examples:
                kept: list[list[AgentToRendererMessage]] = []
                for turn in self._examples:
                    try:
                        validate_payload(self._inference_catalogs, turn)
                    except (A2uiValidationError, A2uiCatalogError) as exc:
                        logger.debug(
                            "Filtered out example turn incompatible with active"
                            " inference catalogs: %s",
                            exc,
                        )
                        continue
                    kept.append(turn)
                self._examples = kept or None
            else:
                for turn in self._examples:
                    validate_payload(self._inference_catalogs, turn)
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

    @property
    def active_catalogs(self) -> list[CatalogApi]:
        """Returns the list of active negotiated transport Catalog instances for this processor."""
        return list(self._active_catalogs)

    @property
    def inference_catalogs(self) -> list[CatalogApi]:
        """Returns the list of inference Catalog instances exposed to prompts and the inference parser."""
        return list(self._inference_catalogs)

    @property
    def pipeline(self) -> TransformerPipeline | None:
        """Returns the configured stateless transformer pipeline, or None when none is configured."""
        return self._pipeline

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
        it to `process_response` or `create_stream` (or the deprecated
        `parse_response` / `open_stream`) on every turn.
        """
        return RendererState(self._active_catalogs)

    def _compile_raw_block(
        self, raw_content: str, *, is_final: bool
    ) -> list[AgentToRendererMessage]:
        try:
            compiled = self.parser.compile(raw_content, is_final=is_final)
        except A2uiError:
            raise
        except Exception as e:
            raise A2uiCompilationError(
                f"Failed to compile A2UI block: {e}", raw_content
            ) from e
        return to_message_models(compiled)

    def _resolve_transport_state(
        self, state: RendererState | None, *, assume_unknown_surfaces: bool
    ) -> RendererState:
        target = self._resolve_state(state)
        if target is not None:
            return target
        if assume_unknown_surfaces:
            return _create_stateless_state(self._active_catalogs)
        return RendererState(self._active_catalogs)

    def _unwrap_parts(self, content: str, wrapped: bool) -> list[RawResponsePart]:
        if wrapped:
            return self.parser.unwrap(content)
        return [RawResponsePart(part=RawA2uiPart(a2ui_raw=content), is_final=True)]

    def _make_inference_state(self, transport_state: RendererState) -> RendererState:
        """Builds a stateless inference state inheriting known surface catalog bindings."""
        return _build_inference_state(self._inference_catalogs, transport_state)

    @staticmethod
    def _commit_staged_parts(
        transport_state: RendererState,
        staged: Sequence[TextPart | tuple[list[AgentToRendererMessage], bool]],
    ) -> list[ResponsePart]:
        """Atomically applies staged transport messages and validates topology without awaits."""
        response_parts: list[ResponsePart] = []
        touched: dict[str, None] = {}
        incomplete: set[str] = set()

        with transport_state.transaction():
            try:
                for item in staged:
                    if isinstance(item, TextPart):
                        response_parts.append(item)
                        continue
                    lowered, is_final = item
                    if not lowered:
                        continue
                    block_touched = transport_state.apply(lowered)
                    response_parts.append(A2uiPart(a2ui=lowered))
                    touched.update(dict.fromkeys(block_touched))
                    if not is_final:
                        incomplete.update(block_touched)
            except A2uiError as e:
                setattr(e, "partial_results", response_parts)
                raise
            try:
                complete = [s for s in touched if s not in incomplete]
                if complete:
                    transport_state.check_topology(complete)
            except A2uiError as e:
                setattr(
                    e,
                    "partial_results",
                    [p for p in response_parts if isinstance(p, TextPart)],
                )
                raise
            transport_state.mark_checked(incomplete)
        return response_parts

    def parse_response(
        self,
        content: str,
        wrapped: bool = True,
        *,
        state: RendererState | None = None,
        assume_unknown_surfaces: bool = False,
    ) -> list[ResponsePart]:
        """Synchronously parses and validates an LLM response into ResponseParts.

        Deprecated:
            Prefer ``await process_response(...)``. ``parse_response`` only
            supports processors without a transformer pipeline
            (``pipeline is None``). For synchronous catalog-only pruning, pass
            catalog transformers to ``CatalogConfig(catalog, transformers=...)``.

        Args:
            content: The response text.
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the response against and apply
                it to. Defaults to the state bound to the processor. With
                neither, the response is checked on its own, against a new
                state.
            assume_unknown_surfaces: When True and no ``state`` is bound or
                supplied, updates to surfaces not created in this response are
                validated statelessly (matching ``validate_payload``) rather
                than rejected for missing ``createSurface``.

        Raises:
            A2uiCatalogError: If the state holds other catalogs than the
                processor.
            RuntimeError: If the processor has a transformer pipeline
                configured (use ``await process_response(...)`` instead).
        """
        if self._pipeline is not None:
            raise RuntimeError(
                "This processor has a transformer pipeline configured; use"
                " 'await processor.process_response(...)' instead of"
                " synchronous 'parse_response(...)' (or pass catalog-only"
                " transformers to CatalogConfig(catalog, transformers=...)"
                " for synchronous use)."
            )
        target = self._resolve_state(state)
        if target is None and assume_unknown_surfaces:
            target = _create_stateless_state(self._active_catalogs)
        return self.parser.parse_response(content, wrapped, state=target)

    async def process_response(
        self,
        content: str,
        wrapped: bool = True,
        *,
        state: RendererState | None = None,
        assume_unknown_surfaces: bool = False,
    ) -> list[ResponsePart]:
        """Asynchronously parses, lowers through configured transformers/macros, and validates an LLM response.

        Args:
            content: The response text.
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the response against and apply
                it to. Defaults to the state bound to the processor. With
                neither, the response is checked on its own, against a new
                state.
            assume_unknown_surfaces: When True and no ``state`` is bound or
                supplied, updates to surfaces not created in this response are
                validated statelessly (matching ``validate_payload``) rather
                than rejected for missing ``createSurface``.

        Raises:
            A2uiCatalogError: If the state holds other catalogs than the
                processor.
            A2uiError: If parsing, macro lowering, or transport validation
                fails.
        """
        if self._pipeline is None:
            return self.parse_response(
                content,
                wrapped,
                state=state,
                assume_unknown_surfaces=assume_unknown_surfaces,
            )

        transport_state = self._resolve_transport_state(
            state, assume_unknown_surfaces=assume_unknown_surfaces
        )
        inference_state = self._make_inference_state(transport_state)
        staged: list[TextPart | tuple[list[AgentToRendererMessage], bool]] = []
        partial_parts: list[ResponsePart] = []

        # Compile, inference-validate, and asynchronously lower all blocks BEFORE
        # entering ``transport_state.transaction()`` so concurrent coroutines
        # sharing a bound ``RendererState`` never interleave transaction undo logs.
        try:
            for raw_part in self._unwrap_parts(content, wrapped):
                if isinstance(raw_part.part, TextPart):
                    staged.append(raw_part.part)
                    partial_parts.append(raw_part.part)
                elif isinstance(raw_part.part, RawA2uiPart):
                    raw_models = self._compile_raw_block(
                        raw_part.part.a2ui_raw, is_final=raw_part.is_final
                    )
                    inference_state.apply(raw_models)
                    lowered = (
                        await self._pipeline.transform_to_transport(raw_models)
                        if self._pipeline.has_message_transforms
                        else raw_models
                    )
                    staged.append((lowered, raw_part.is_final))
        except A2uiError as e:
            # No block has been checked against the transport state yet, so only
            # the text before the failure is a valid partial result.
            setattr(e, "partial_results", partial_parts)
            raise
        return self._commit_staged_parts(transport_state, staged)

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
        """Opens a synchronous stream that reads one LLM response chunk by chunk.

        Deprecated:
            Prefer ``create_stream(...)``. ``open_stream`` only supports
            processors without a transformer pipeline (``pipeline is None``).
            For synchronous catalog-only pruning, pass catalog transformers to
            ``CatalogConfig(catalog, transformers=...)``.

        Args:
            wrapped: False if the whole response is one block, without tags.
            state: The renderer state to check the response against and apply
                it to, as for `process_response`.
            after_rejected_block: Whether to read past a rejected block, as
                for `Parser.open_stream`.

        Raises:
            A2uiCatalogError: If the state holds other catalogs than the
                processor.
            NotImplementedError: If the format cannot be read incrementally.
            RuntimeError: If the processor has a transformer pipeline
                configured (use ``create_stream`` instead).
        """
        if self._pipeline is not None:
            raise RuntimeError(
                "This processor has a transformer pipeline configured; use"
                " 'processor.create_stream(...)' instead of synchronous"
                " 'open_stream(...)' (or pass catalog-only transformers to"
                " CatalogConfig(catalog, transformers=...) for synchronous"
                " use)."
            )
        target = self._resolve_state(state)
        return self.parser.open_stream(
            wrapped=wrapped, state=target, after_rejected_block=after_rejected_block
        )

    @overload
    def create_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end"] = "end",
    ) -> AsyncResponseStream[ResponsePart]:
        ...

    @overload
    def create_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"],
    ) -> AsyncResponseStream[StreamPart]:
        ...

    def create_stream(
        self,
        *,
        wrapped: bool = True,
        state: RendererState | None = None,
        after_rejected_block: Literal["end", "continue"] = "end",
    ) -> AsyncResponseStream[StreamPart]:
        """Creates an asynchronous stream supporting configured transformers and ``async def`` macros."""
        target = self._resolve_state(state)
        if self._pipeline is None:
            inner = self.parser.open_stream(
                wrapped=wrapped, state=target, after_rejected_block=after_rejected_block
            )
            return SyncToAsyncResponseStream(inner)
        transport_state = (
            target if target is not None else RendererState(self._active_catalogs)
        )
        return AsyncTransformingResponseStream(
            self.parser,
            wrapped=wrapped,
            transport_state=transport_state,
            inference_catalogs=self._inference_catalogs,
            pipeline=self._pipeline,
            after_rejected_block=after_rejected_block,
        )

    def _resolve_state(self, state: RendererState | None) -> RendererState | None:
        if state is None:
            return self._state
        self._check_state(state)
        return state

    def accepts_state(self, state: RendererState) -> bool:
        """Whether the processor can check responses against a renderer state.

        A state is accepted when it holds the processor's active transport catalogs,
        in the same order, since the order decides which catalog a surface
        resolves to. A state made with `create_state` is always accepted.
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
