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
from a2ui.core import A2uiCatalogError, A2uiValidationError, CatalogApi
from a2ui.core.schema import (
    A2uiRendererCapabilities,
    AgentToRendererMessage,
    ProtocolVersion,
)
from a2ui.inference_format import InferenceFormatFactory
from a2ui.inference_formats.express import ExpressFormatFactory
from a2ui.parser import to_message_dicts
from a2ui.utils import RendererState, resolve_catalogs, validate_payload
from a2ui.utils._catalogs import release_line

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

_V0_8_ENVELOPE_KEYS = frozenset({
    "beginRendering",
    "surfaceUpdate",
    "dataModelUpdate",
    "deleteSurface",
})


def _example_turn_release_line(
    turn: Sequence[AgentToRendererMessage],
) -> ProtocolVersion | None:
    """Infers the protocol release line of an example turn."""
    msg_dicts = to_message_dicts(turn)
    if not msg_dicts:
        return None
    saw_v08 = False
    for msg in msg_dicts:
        ver = msg.get("version")
        if isinstance(ver, str) and ver:
            try:
                return release_line(ver)
            except (A2uiCatalogError, ValueError):
                return None
        if any(k in msg for k in _V0_8_ENVELOPE_KEYS):
            saw_v08 = True
    return ProtocolVersion.V0_8 if saw_v08 else None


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
        filter_examples_to_active_catalogs: bool = False,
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
            filter_examples_to_active_catalogs: When ``True``, validates every example
                turn eagerly in ``__init__`` against all registered catalogs (with static
                ``transformers`` applied) and filters ``examples`` per session in
                ``create_processor`` to only turns valid for the session's active
                inference catalogs. When ``transformer_factory`` is used, ``__init__``
                checks that each turn targets a registered protocol version and defers
                catalog/component validation to per-session filtering in
                ``create_processor`` (because inference catalogs depend on negotiated
                session capabilities). Defaults to ``False`` (strict per-session
                validation).

        Raises:
            ValueError: If both ``transformers`` and ``transformer_factory`` are
                provided, or if any entry in ``catalogs`` sets non-empty
                ``CatalogConfig.transformers`` together with non-empty
                ``transformers`` or ``transformer_factory``.
            A2uiCatalogError: If ``filter_examples_to_active_catalogs`` is ``True``
                with ``examples`` provided while no catalogs are registered, or if
                static ``transformers`` fail or produce zero inference catalogs.
            A2uiValidationError: If ``filter_examples_to_active_catalogs`` is ``True``
                and any example turn is invalid against the registered catalogs.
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
        self._filter_examples_to_active_catalogs = filter_examples_to_active_catalogs
        if self._filter_examples_to_active_catalogs and self.examples:
            if self._transformer_factory is None:
                self._validate_all_examples()
            else:
                self._validate_example_turn_versions()

    def _validate_example_turn_versions(self) -> None:
        """Checks that every example turn targets a protocol release line registered on this generator."""
        if not self.examples:
            return
        if not self.catalogs:
            raise A2uiCatalogError(
                "Cannot validate examples when no catalogs are registered on"
                " A2uiGenerator."
            )
        registered_lines = {
            release_line(cfg.transformed_catalog.protocol_version)
            for cfg in self.catalogs
        }
        for turn in self.examples:
            turn_line = _example_turn_release_line(turn)
            if turn_line is None or turn_line not in registered_lines:
                raise A2uiValidationError(
                    "Example turn targets a protocol version not registered on"
                    " A2uiGenerator."
                )

    def _validate_all_examples(self) -> None:
        """Eagerly validates configured examples against registered catalogs grouped by protocol version."""
        if not self.examples:
            return
        if not self.catalogs:
            raise A2uiCatalogError(
                "Cannot validate examples when no catalogs are registered on"
                " A2uiGenerator."
            )
        groups: dict[ProtocolVersion, list[CatalogApi]] = {}
        for cfg in self.catalogs:
            cat = cfg.transformed_catalog
            line = release_line(cat.protocol_version)
            groups.setdefault(line, []).append(cat)

        inference_groups: dict[ProtocolVersion, list[CatalogApi]] = {}
        for line, cats in groups.items():
            if self._transformers is not None and self._transformers.transformers:
                if line == ProtocolVersion.V1_0:
                    transformed = self._transformers.transform_catalogs(cats)
                    if not transformed:
                        raise A2uiCatalogError(
                            "Transformer pipeline produced zero inference catalogs."
                        )
                    inference_groups[line] = transformed
                else:
                    transformed_cats: list[CatalogApi] = []
                    for cat in cats:
                        transformed = self._transformers.transform_catalogs([cat])
                        if not transformed:
                            raise A2uiCatalogError(
                                "Transformer pipeline produced zero inference catalogs."
                            )
                        transformed_cats.extend(transformed)
                    inference_groups[line] = transformed_cats
            else:
                inference_groups[line] = cats

        sole_group = (
            next(iter(inference_groups.values()))
            if len(inference_groups) == 1
            else None
        )
        for turn in self.examples:
            if sole_group is not None:
                validate_payload(sole_group, turn)
                continue
            turn_line = _example_turn_release_line(turn)
            target = inference_groups.get(turn_line) if turn_line is not None else None
            if target is None:
                raise A2uiValidationError(
                    "Example turn targets a protocol version not registered on"
                    " A2uiGenerator."
                )
            validate_payload(target, turn)

    @property
    def transformers(self) -> TransformerPipeline | None:
        """Returns the configured inference-layer transformer pipeline, if any."""
        return self._transformers

    @property
    def filter_examples_to_active_catalogs(self) -> bool:
        """Whether examples are eagerly validated and filtered to active session catalogs."""
        return self._filter_examples_to_active_catalogs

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
            _filter_invalid_examples=(
                self._filter_examples_to_active_catalogs and self.examples is not None
            ),
        )
