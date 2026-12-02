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

"""Tests for the unified `a2ui.agent` facade and `a2ui.inference_formats` re-exports."""

from __future__ import annotations

import a2ui.agent as agent
import a2ui.inference_formats as inference_formats
import a2ui.transformers as transformers
from a2ui.inference_format import InferenceFormat, InferenceFormatFactory


def test_agent_facade_exports_core_contracts() -> None:
    expected = {
        "A2uiGenerator",
        "A2uiRequestProcessor",
        "A2uiTransformer",
        "CatalogConfig",
        "CatalogProvider",
        "CatalogTransformer",
        "DirectJsonFormatFactory",
        "ExpressFormatFactory",
        "InferenceFormat",
        "InferenceFormatFactory",
        "MacroExpander",
        "Parser",
        "PromptGenerator",
        "RendererFunctionCalls",
        "RendererState",
        "RendererToAgentMessageProcessor",
        "ResponseStream",
        "SkillGenerator",
        "macro",
        "to_message_dicts",
        "to_message_models",
    }
    exported = set(agent.__all__)
    assert expected.issubset(exported)
    for name in agent.__all__:
        assert hasattr(agent, name), f"Missing attribute {name!r} on a2ui.agent"


def test_inference_formats_reexports_abcs() -> None:
    assert "InferenceFormat" in inference_formats.__all__
    assert "InferenceFormatFactory" in inference_formats.__all__
    assert inference_formats.InferenceFormat is InferenceFormat
    assert inference_formats.InferenceFormatFactory is InferenceFormatFactory


def test_transformers_exports_unified_base_class() -> None:
    assert "A2uiTransformer" in transformers.__all__
    assert "CatalogTransformer" in transformers.__all__
    assert issubclass(transformers.MacroExpander, transformers.A2uiTransformer)
