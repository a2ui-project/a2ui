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

"""Tests for the unified `a2ui.agent` public facade package."""

from __future__ import annotations

import a2ui.agent as agent
from a2ui.catalog_transformers import CatalogTransformer
from a2ui.inference_format import InferenceFormat, InferenceFormatFactory
from a2ui.inference_formats.direct_json import (
    DirectJsonDecompiler,
    DirectJsonFormatFactory,
    DirectJsonResponseStream,
)
from a2ui.inference_formats.express import (
    DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ExpressDecompiler,
    ExpressFormatFactory,
    ExpressResponseStream,
)
from a2ui.parser import (
    A2uiCompilationError,
    A2uiCompilationParseError,
    A2uiCompilationValidationError,
    Parser,
    ResponseStream,
    to_message_dicts,
    to_message_models,
)
from a2ui.processor import (
    A2uiGenerator,
    A2uiRequestProcessor,
    CatalogConfig,
    CatalogProvider,
)
from a2ui.prompt import PromptGenerator
from a2ui.rpc import (
    ActionCallback,
    ErrorCallback,
    RendererFunctionCalls,
    RendererFunctionResponseCallback,
    RendererFunctionResponseInput,
    RendererToAgentMessageInput,
    RendererToAgentMessageProcessor,
)
from a2ui.skill import SkillGenerator
from a2ui.transformers import MacroExpander, macro
from a2ui.utils import RendererState, validate_payload


def test_agent_facade_is_package_with_clean_all() -> None:
    assert hasattr(agent, "__path__"), "a2ui.agent must be a package"
    assert agent.__all__ == sorted(set(agent.__all__))
    assert all(not name.startswith("_") for name in agent.__all__)
    public_attrs = {
        name
        for name in vars(agent)
        if not name.startswith("_") and name != "annotations"
    }
    assert public_attrs == set(agent.__all__)


def test_agent_facade_exports_core_contracts_by_identity() -> None:
    expected = {
        "A2uiCompilationError": A2uiCompilationError,
        "A2uiCompilationParseError": A2uiCompilationParseError,
        "A2uiCompilationValidationError": A2uiCompilationValidationError,
        "A2uiGenerator": A2uiGenerator,
        "A2uiRequestProcessor": A2uiRequestProcessor,
        "ActionCallback": ActionCallback,
        "CatalogConfig": CatalogConfig,
        "CatalogProvider": CatalogProvider,
        "CatalogTransformer": CatalogTransformer,
        "DEFAULT_EXPRESS_PROGRESSIVE_KEYS": DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
        "DirectJsonDecompiler": DirectJsonDecompiler,
        "DirectJsonFormatFactory": DirectJsonFormatFactory,
        "DirectJsonResponseStream": DirectJsonResponseStream,
        "ErrorCallback": ErrorCallback,
        "ExpressDecompiler": ExpressDecompiler,
        "ExpressFormatFactory": ExpressFormatFactory,
        "ExpressResponseStream": ExpressResponseStream,
        "InferenceFormat": InferenceFormat,
        "InferenceFormatFactory": InferenceFormatFactory,
        "MacroExpander": MacroExpander,
        "Parser": Parser,
        "PromptGenerator": PromptGenerator,
        "RendererFunctionCalls": RendererFunctionCalls,
        "RendererFunctionResponseCallback": RendererFunctionResponseCallback,
        "RendererFunctionResponseInput": RendererFunctionResponseInput,
        "RendererState": RendererState,
        "RendererToAgentMessageInput": RendererToAgentMessageInput,
        "RendererToAgentMessageProcessor": RendererToAgentMessageProcessor,
        "ResponseStream": ResponseStream,
        "SkillGenerator": SkillGenerator,
        "macro": macro,
        "to_message_dicts": to_message_dicts,
        "to_message_models": to_message_models,
        "validate_payload": validate_payload,
    }
    for name, obj in expected.items():
        assert name in agent.__all__, f"Missing {name!r} from a2ui.agent.__all__"
        assert getattr(agent, name) is obj


def test_agent_facade_does_not_reexport_a2ui_core() -> None:
    for name in agent.__all__:
        obj = getattr(agent, name)
        mod = getattr(obj, "__module__", "") or ""
        assert not mod.startswith(
            "a2ui.core"
        ), f"a2ui.agent.{name} leaks a2ui.core symbol from {mod}"
