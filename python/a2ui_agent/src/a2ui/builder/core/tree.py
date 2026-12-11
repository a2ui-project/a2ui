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

"""In-memory hierarchy container for A2UI builder component trees."""

from __future__ import annotations

from collections.abc import Sequence
import json
from typing import Any

from .base_node import ComponentBuilderNode
from .flattener import _flatten_root_entries


class ComponentTree:
    """Transport-agnostic container holding a primary root, dangling subtrees, and surface metadata."""

    def __init__(
        self,
        root: ComponentBuilderNode | None = None,
        surface_id: str | None = None,
        *,
        dangling_components: Sequence[ComponentBuilderNode] = (),
        catalog_id: str | None = None,
    ):
        self.root = root
        self.dangling_components: list[ComponentBuilderNode] = list(dangling_components)
        self.surface_id = surface_id
        self.catalog_id = catalog_id

    def flatten(self) -> list[dict[str, Any]]:
        """Serializes the primary root and dangling subtrees into flat component dicts.

        Explicit component IDs on nodes inside a ``ComponentTree`` are preserved
        verbatim so deserialized or explicitly addressed wire trees round-trip
        without double-prefixing.
        """
        entries: list[tuple[ComponentBuilderNode, str | None, str]] = []
        base_prefix = self.root.id if self.root and self.root.id else "root"
        if self.root is not None:
            entries.append((self.root, self.root.id or "root", base_prefix))
        for item in self.dangling_components:
            entries.append((item, item.id, item.id or base_prefix))
        if not entries:
            return []
        return _flatten_root_entries(entries, preserve_ids=True)

    def to_json(self, indent: int | None = None) -> str:
        """Serializes the component list into a JSON string."""
        return json.dumps(self.flatten(), indent=indent)
