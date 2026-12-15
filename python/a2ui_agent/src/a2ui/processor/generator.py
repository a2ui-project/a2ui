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

"""Agent-level generator negotiating A2uiRequestProcessor instances per renderer capabilities."""

from __future__ import annotations

from collections.abc import Callable, Sequence

from a2ui.catalog_transformers import (
    TransformerPipeline,
    TransformerStage,
)
from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.core.schema import A2uiRendererCapabilities, AgentToRendererMessage
from a2ui.inference_format import InferenceFormatFactory
from a2ui.inference_formats.express import ExpressFormatFactory
from a2ui.utils import RendererState, resolve_catalogs

from .catalog_config import CatalogConfig
from .processor import A2uiRequestProcessor

__all__ = [
    "A2uiGenerator",
    "TransformerFactory",
]

TransformerFactory = Callable[
    [Sequence[CatalogApi]],
    Sequence[TransformerStage] | TransformerPipeline | None,
]


class A2uiGenerator:
    """Agent-level generator holding agent-supported catalogs and returning A2uiRequestProcessor instances per request renderer capabilities.

    Attributes:
        catalogs: Master list of CatalogConfig objects supported by the agent.
        examples: Optional list of few-shot example turns shared across sessions.
        factory: Default InferenceFormatFactory used when instantiating processors.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogConfig],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        inference_format_factory: InferenceFormatFactory | None = None,
        *,
        accepts_inline_catalogs: bool = False,
        transformers: Sequence[TransformerStage] | TransformerPipeline | None = None,
        transformer_factory: TransformerFactory | None = None,
    ):
        """Initializes A2uiGenerator with supported catalog configurations, format factory, and optional inference-layer transformers.

        Args:
            catalogs: List of supported CatalogConfig configurations.
            examples: Optional list of prompt example turns.
            inference_format_factory: Optional default InferenceFormatFactory (defaults to ExpressFormatFactory).
            accepts_inline_catalogs: Whether inline catalogs sent in renderer capabilities become active.
            transformers: Optional stateless inference-layer transformers (e.g.
                ``MacroExpander``, ``ComponentPruningTransformer``) applied in
                ``create_processor``. Mutually exclusive with
                ``transformer_factory``.
            transformer_factory: Optional callable receiving the negotiated transport
                catalogs and returning session-specific transformers. Mutually exclusive
                with ``transformers``.

        Raises:
            ValueError: If both ``transformers`` and ``transformer_factory`` are
                provided, or if any entry in ``catalogs`` sets non-empty
                ``CatalogConfig.transformers`` together with non-empty
                ``transformers`` or ``transformer_factory``.
        """
        if transformers is not None and transformer_factory is not None:
            raise ValueError(
                "Pass either 'transformers' or 'transformer_factory', not both."
            )
        self.catalogs = list(catalogs)
        self.examples = (
            [list(turn) for turn in examples] if examples is not None else None
        )
        self.factory: InferenceFormatFactory = (
            inference_format_factory
            if inference_format_factory is not None
            else ExpressFormatFactory()
        )
        self.accepts_inline_catalogs = accepts_inline_catalogs
        pipeline: TransformerPipeline | None = None
        if transformers is not None:
            candidate = (
                transformers
                if isinstance(transformers, TransformerPipeline)
                else TransformerPipeline(transformers)
            )
            if candidate.transformers:
                pipeline = candidate
        self._transformers: TransformerPipeline | None = pipeline
        self._transformer_factory: TransformerFactory | None = transformer_factory
        if (
            self._transformers is not None or self._transformer_factory is not None
        ) and any(cfg.transformers for cfg in self.catalogs):
            raise ValueError(
                "CatalogConfig.transformers cannot be combined with generator-level"
                " 'transformers' or 'transformer_factory', because"
                " CatalogConfig.transformers rewrites transport catalogs while the"
                " pipeline rewrites inference catalogs. Pass catalog-scoped pruning"
                " transformers (catalog_id=...) in A2uiGenerator(transformers=...)"
                " instead."
            )

    @property
    def transformers(self) -> TransformerPipeline | None:
        """Returns the configured inference-layer transformer pipeline, if any."""
        return self._transformers

    def create_processor(
        self,
        renderer_capabilities: A2uiRendererCapabilities,
        inference_format_factory: InferenceFormatFactory | None = None,
        *,
        state: RendererState | None = None,
    ) -> A2uiRequestProcessor:
        """Creates an A2uiRequestProcessor bound to the specified renderer capabilities.

        Args:
            renderer_capabilities: Capabilities sent by the client renderer. Must not be None:
                a processor is negotiated for one renderer, so a request without capabilities
                is a catalog error here, although resolve_catalogs accepts one.
            inference_format_factory: Optional override format factory for this processor.
            state: The renderer state a canvas agent keeps for the
                conversation, bound to the processor so that its
                `process_response`, `create_stream`, and deprecated
                `parse_response` / `open_stream` methods use it.

        Returns:
            Pre-negotiated client-bound A2uiRequestProcessor instance.

        Raises:
            A2uiCatalogError: If renderer_capabilities is None, no catalog can be
                resolved, or `state` holds other catalogs than the resolved ones.
            A2uiValidationError: If renderer_capabilities or prompt examples are invalid.
        """
        if renderer_capabilities is None:
            raise A2uiCatalogError(
                "Renderer capabilities are required to create a request processor."
            )
        active_catalogs = resolve_catalogs(
            self.catalogs,
            renderer_capabilities,
            accepts_inline_catalogs=self.accepts_inline_catalogs,
        )
        factory = (
            inference_format_factory
            if inference_format_factory is not None
            else self.factory
        )
        session_transformers = (
            self._transformer_factory(tuple(active_catalogs))
            if self._transformer_factory is not None
            else self._transformers
        )
        return A2uiRequestProcessor(
            catalogs=active_catalogs,
            examples=self.examples,
            format_factory=factory,
            state=state,
            transformers=session_transformers,
        )
