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

"""Composable stateless pipeline chaining catalog and async message transformers."""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeAlias

from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage

from .base import (
    CatalogMessageTransformer,
    CatalogTransformer,
    MessageTransformer,
)

__all__ = [
    "TransformerPipeline",
    "TransformerStage",
]

TransformerStage: TypeAlias = CatalogTransformer | MessageTransformer


class TransformerPipeline(CatalogMessageTransformer):
    """Ordered, stateless composition of catalog and async message transformers.

    Stages follow a symmetric onion model from transport (outermost / index 0)
    to inference (innermost / last index):

    - ``transform_catalogs`` runs every ``CatalogTransformer`` stage in
      **forward** order (transport catalogs -> inference catalogs).
    - ``transform_to_transport`` runs every ``MessageTransformer`` stage in
      **reverse** order (lowering inference messages back down to transport).
    - ``transform_to_inference`` runs every ``MessageTransformer`` stage in
      **forward** order.
    """

    def __init__(self, transformers: Sequence[TransformerStage]) -> None:
        flattened: list[TransformerStage] = []
        for stage in transformers:
            if isinstance(stage, TransformerPipeline):
                flattened.extend(stage.transformers)
            elif isinstance(stage, (CatalogTransformer, MessageTransformer)):
                flattened.append(stage)
            else:
                raise TypeError(
                    "Pipeline stages must be CatalogTransformer or MessageTransformer"
                    f" instances, got {type(stage).__name__}."
                )
        self._transformers: tuple[TransformerStage, ...] = tuple(flattened)
        held: set[str] = set()
        has_msg = False
        for stage in self._transformers:
            if isinstance(stage, MessageTransformer):
                held.update(stage.streaming_held_components)
                if stage.has_message_transforms:
                    has_msg = True
        self._streaming_held: frozenset[str] = frozenset(held)
        self._has_message_transforms: bool = has_msg

    @property
    def transformers(self) -> tuple[TransformerStage, ...]:
        """The ordered stages in this pipeline."""
        return self._transformers

    @property
    def has_message_transforms(self) -> bool:
        """Whether at least one stage in this pipeline actively transforms messages."""
        return self._has_message_transforms

    @property
    def streaming_held_components(self) -> frozenset[str]:
        """Union of component names held from progressive healing across all message stages."""
        return self._streaming_held

    def transform(self, catalog: CatalogApi) -> CatalogApi:
        transformed = self.transform_catalogs([catalog])
        if len(transformed) != 1:
            raise A2uiCatalogError(
                "TransformerPipeline.transform(catalog) requires a 1-to-1 catalog"
                f" transformation, got {len(transformed)} catalogs; use"
                " transform_catalogs([...]) instead."
            )
        return transformed[0]

    def transform_catalogs(self, catalogs: Sequence[CatalogApi]) -> list[CatalogApi]:
        current = list(catalogs)
        for stage in self._transformers:
            if isinstance(stage, CatalogTransformer):
                current = stage.transform_catalogs(current)
        return [c for c in current if c.components or c.functions]

    async def transform_to_transport(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        current = list(messages)
        for stage in reversed(self._transformers):
            if isinstance(stage, MessageTransformer) and stage.has_message_transforms:
                current = await stage.transform_to_transport(current)
        return current

    async def transform_to_inference(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        current = list(messages)
        for stage in self._transformers:
            if isinstance(stage, MessageTransformer) and stage.has_message_transforms:
                current = await stage.transform_to_inference(current)
        return current
