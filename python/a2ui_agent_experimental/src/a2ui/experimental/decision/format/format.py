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

"""`InferenceFormat` and factory for the catalog-agnostic decision format."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any

from a2ui.agent import InferenceFormat, InferenceFormatFactory
from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage

from .. import ComponentKey, DecisionModel
from .._warnings import experimental
from ..gated import GatedTemplateSpec
from .block import CatalogPreset
from .parser import DecisionParser
from .pipeline import ComposedDecisionSynthesizer, DecisionFormatConfig, FallbackFn
from .plan_cache import PlanCache
from .prompt import DecisionPromptGenerator


@experimental
class DecisionFormat(InferenceFormat):
    """Inference format in which the model writes `DecisionBlock` JSON.

    Works with any A2UI v1.0 catalogs. Catalog-specific layouts come only from
    the optional `presets`, `templates`, and `macros`. Parsers created by one
    format share its `ComposedDecisionSynthesizer`, and with it the plan cache
    and macro surface tracking of one session.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        decision_model: DecisionModel,
        *,
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        presets: Sequence[CatalogPreset] = (),
        templates: Sequence[GatedTemplateSpec] = (),
        macros: Sequence[Callable[..., Any]] = (),
        config: DecisionFormatConfig | None = None,
        fallback_fn: FallbackFn | None = None,
        component_targets: Sequence[ComponentKey | str] | None = None,
        plan_cache: PlanCache | None = None,
    ) -> None:
        """Initializes the format; see `ComposedDecisionSynthesizer` for arguments.

        Raises:
            ValueError: If `catalogs` is empty or contains a pre-1.0 catalog.
        """
        self._synthesizer = ComposedDecisionSynthesizer(
            decision_model,
            catalogs=catalogs,
            presets=presets,
            templates=templates,
            macros=macros,
            config=config,
            fallback_fn=fallback_fn,
            component_targets=component_targets,
            plan_cache=plan_cache,
        )
        self._prompt_generator = DecisionPromptGenerator(
            self._synthesizer.catalogs, examples
        )

    @property
    def synthesizer(self) -> ComposedDecisionSynthesizer:
        """The synthesizer shared by this format's parsers."""
        return self._synthesizer

    @property
    def prompt_generator(self) -> DecisionPromptGenerator:
        """The catalog-agnostic `DecisionBlock` prompt generator."""
        return self._prompt_generator

    def create_parser(self) -> DecisionParser:
        """Creates a `DecisionParser` backed by this format's synthesizer."""
        return DecisionParser(self._synthesizer)


@experimental
class DecisionFormatFactory(InferenceFormatFactory):
    """Creates a `DecisionFormat` for the catalogs of each request.

    Note:
        `A2uiRequestProcessor.parse_response()` invokes `Parser.parse_response()`
        synchronously, which raises `RuntimeError` inside a running asyncio
        event loop (such as ADK, A2A, or FastAPI). Async callers should obtain
        the `DecisionParser` from `format.create_parser()` and await
        `DecisionParser.parse_response_async()` directly.
    """

    def __init__(
        self,
        decision_model: DecisionModel,
        *,
        presets: Sequence[CatalogPreset] = (),
        templates: Sequence[GatedTemplateSpec] = (),
        macros: Sequence[Callable[..., Any]] = (),
        config: DecisionFormatConfig | None = None,
        fallback_fn: FallbackFn | None = None,
        component_targets: Sequence[ComponentKey | str] | None = None,
        plan_cache: PlanCache | None = None,
    ) -> None:
        """Stores the options passed to every `DecisionFormat` it creates.

        Args:
            decision_model: Async decision model callable.
            presets: Optional catalog presets forwarded to `DecisionFormat`.
            templates: Optional caller templates forwarded to `DecisionFormat`.
            macros: Optional caller macros forwarded to `DecisionFormat`.
            config: Optional `DecisionFormatConfig`.
            fallback_fn: Optional Tier 3 fallback generator.
            component_targets: Optional explicit Tier 2 component targets.
            plan_cache: Optional `PlanCache` shared across formats created by
                this factory so multi-turn callers preserve cached plans.
        """
        if not callable(decision_model):
            raise TypeError("DecisionFormatFactory requires a callable model.")
        self._decision_model = decision_model
        self._presets = tuple(presets)
        self._templates = tuple(templates)
        self._macros = tuple(macros)
        self._config = config
        self._fallback_fn = fallback_fn
        self._component_targets = (
            tuple(component_targets) if component_targets is not None else None
        )
        self._plan_cache = plan_cache

    def create_format(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
    ) -> DecisionFormat:
        """Creates a `DecisionFormat` for `catalogs`.

        Presets whose catalog is not among `catalogs` are ignored.
        """
        return DecisionFormat(
            catalogs,
            self._decision_model,
            examples=examples,
            presets=self._presets,
            templates=self._templates,
            macros=self._macros,
            config=self._config,
            fallback_fn=self._fallback_fn,
            component_targets=self._component_targets,
            plan_cache=self._plan_cache,
        )


__all__ = ["DecisionFormat", "DecisionFormatFactory"]
