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

"""Catalog-agnostic decision inference format.

The conversational model writes compact `DecisionBlock` JSON, and
`ComposedDecisionSynthesizer` turns it into A2UI v1.0 messages for any
catalog: optional `CatalogPreset` templates first, then direct binding onto
catalog components, then an Express or caller fallback.
"""

from __future__ import annotations

from .block import CatalogPreset, ComponentSlotHints, DecisionBlock
from .format import DecisionFormat, DecisionFormatFactory
from .parser import DecisionParser
from .pipeline import (
    ComposedDecisionSynthesizer,
    DecisionFormatConfig,
    FallbackFn,
    SynthesisResult,
    default_cascade_config,
)
from .plan_cache import CachedPlan, PlanCache, shape_signature
from .prompt import DecisionPromptGenerator
from .tool import DecisionRenderTool

__all__ = [
    "CachedPlan",
    "CatalogPreset",
    "ComponentSlotHints",
    "ComposedDecisionSynthesizer",
    "DecisionBlock",
    "DecisionFormat",
    "DecisionFormatConfig",
    "DecisionFormatFactory",
    "DecisionParser",
    "DecisionPromptGenerator",
    "DecisionRenderTool",
    "FallbackFn",
    "PlanCache",
    "SynthesisResult",
    "default_cascade_config",
    "shape_signature",
]
