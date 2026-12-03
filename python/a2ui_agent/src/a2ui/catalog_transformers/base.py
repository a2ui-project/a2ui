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

"""Abstract base classes for stateless catalog and async message transformers."""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Sequence

from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage

__all__ = [
    "CatalogMessageTransformer",
    "CatalogTransformer",
    "MessageTransformer",
]


class CatalogTransformer(ABC):
    """A stateless rule applied to one or more catalogs before they reach a prompt or validator.

    A transformer returns new catalogs and leaves the ones it was given
    unchanged. Single-catalog transformers implement ``transform(catalog)``;
    multi-catalog transformers (such as ``MacroExpander`` or
    ``TransformerPipeline``) may override ``transform_catalogs(catalogs)``.
    """

    @abstractmethod
    def transform(self, catalog: CatalogApi) -> CatalogApi:
        """Returns the transformed catalog.

        Args:
            catalog: The catalog to transform. It is not modified.

        Returns:
            A new catalog.
        """

    def transform_catalogs(self, catalogs: Sequence[CatalogApi]) -> list[CatalogApi]:
        """Transforms a sequence of catalogs into the resulting inference catalogs.

        Defaults to applying ``transform`` to each catalog in order.
        """
        return [self.transform(catalog) for catalog in catalogs]


class MessageTransformer:
    """Stateless async bidirectional transformer between inference-level and transport-level A2UI messages.

    Subclasses override ``transform_to_transport`` (and optionally
    ``transform_to_inference``, which defaults to an identity pass-through).
    Because message transformation is async-first, transformers can
    perform I/O (such as hydrating entities or expanding ``async def`` macros)
    without separate sync/async method pairs.
    """

    @property
    def has_message_transforms(self) -> bool:
        """Whether this transformer actively rewrites messages (defaults to True)."""
        return True

    @property
    def streaming_held_components(self) -> frozenset[str]:
        """Component names that streaming parsers must not progressively heal or emit with unresolved forward refs."""
        return frozenset()

    async def transform_to_transport(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        """Asynchronously lowers inference-level messages into transport-level wire messages."""
        return list(messages)

    async def transform_to_inference(
        self, messages: Sequence[AgentToRendererMessage]
    ) -> list[AgentToRendererMessage]:
        """Asynchronously lifts transport-level messages into inference-level messages (defaults to identity)."""
        return list(messages)


class CatalogMessageTransformer(CatalogTransformer, MessageTransformer):
    """Unified stateless transformer coupling catalog schema transformation with async bidirectional message lowering."""
