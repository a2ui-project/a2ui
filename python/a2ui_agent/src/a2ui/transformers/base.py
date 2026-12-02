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

"""Base class for composable catalog and message transformers."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from a2ui.core import CatalogApi
from a2ui.core.schema import AgentToRendererMessage

__all__ = [
    "A2uiTransformer",
]


class A2uiTransformer:
    """Composable catalog and message transformer for `A2uiRequestProcessor`.

    Subclasses override `transform_catalogs`, `transform_messages`, or both. Both
    methods default to identity pass-through so message-only or catalog-only
    transformers override only the hook they need.
    """

    def transform_catalogs(
        self,
        catalogs: Sequence[CatalogApi],
    ) -> list[CatalogApi]:
        """Transforms transport catalogs into inference catalogs."""
        return list(catalogs)

    def transform_messages(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
    ) -> list[AgentToRendererMessage]:
        """Transforms parsed inference messages into transport messages."""
        del surface_catalogs
        return list(messages)
