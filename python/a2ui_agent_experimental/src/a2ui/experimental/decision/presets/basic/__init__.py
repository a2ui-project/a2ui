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

"""Built-in A2UI v1.0 Basic catalog preset (block macros and archetype templates)."""

from __future__ import annotations

from ...format import CatalogPreset
from .archetypes import BASIC_ARCHETYPE_TEMPLATES, BASIC_CATALOG_ID
from .blocks import (
    BASIC_BLOCK_MACROS,
    BASIC_BLOCK_REQUIRED_PRIMITIVES,
    BASIC_BLOCK_SLOT_HINTS,
)

BASIC_CATALOG_PRESET = CatalogPreset(
    catalog_id=BASIC_CATALOG_ID,
    macros=BASIC_BLOCK_MACROS,
    templates=BASIC_ARCHETYPE_TEMPLATES,
    required_primitives=BASIC_BLOCK_REQUIRED_PRIMITIVES,
    slot_hints=BASIC_BLOCK_SLOT_HINTS,
)

__all__ = [
    "BASIC_ARCHETYPE_TEMPLATES",
    "BASIC_BLOCK_MACROS",
    "BASIC_BLOCK_REQUIRED_PRIMITIVES",
    "BASIC_BLOCK_SLOT_HINTS",
    "BASIC_CATALOG_ID",
    "BASIC_CATALOG_PRESET",
]
