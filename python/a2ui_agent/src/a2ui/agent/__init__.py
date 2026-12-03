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

"""Unified public facade for the A2UI Python Agent SDK.

Re-exports the primary agent coordination, inference format, transformer,
validation, skill generation, and RPC contracts from a single entry point,
matching `@a2ui/agent` in TypeScript and `package:a2ui_agent/a2ui_agent.dart`
in Dart.
"""

from __future__ import annotations

from a2ui.catalog_transformers import (
    CatalogTransformer,
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.inference_format import InferenceFormat, InferenceFormatFactory
from a2ui.inference_formats import (
    DirectJsonFormat,
    DirectJsonFormatFactory,
    DirectJsonParser,
    ExpressFormat,
    ExpressFormatFactory,
    ExpressParser,
    ExpressResponseStream,
)
from a2ui.inference_formats.direct_json import (
    DirectJsonDecompiler,
    DirectJsonResponseStream,
)
from a2ui.inference_formats.express import (
    DEFAULT_EXPRESS_PROGRESSIVE_KEYS,
    ExpressDecompiler,
)
from a2ui.parser import (
    A2uiCompilationError,
    A2uiCompilationParseError,
    A2uiCompilationValidationError,
    A2uiPart,
    ErrorPart,
    Parser,
    RawA2uiPart,
    RawResponsePart,
    ResponsePart,
    ResponseStream,
    StreamPart,
    TextPart,
    to_message_dicts,
    to_message_models,
)
from a2ui.processor import (
    A2uiGenerator,
    A2uiRequestProcessor,
    CatalogConfig,
    CatalogProvider,
    FileSystemCatalogProvider,
    InMemoryCatalogProvider,
)
from a2ui.prompt import PromptGenerator, assemble_instructions
from a2ui.rpc import (
    ActionCallback,
    DEFAULT_RENDERER_CALL_TIMEOUT,
    ErrorCallback,
    ProcessResult,
    RendererFunctionCalls,
    RendererFunctionResponseCallback,
    RendererFunctionResponseInput,
    RendererToAgentMessageInput,
    RendererToAgentMessageProcessor,
)
from a2ui.skill import Skill, SkillGenerator, SkillSet
from a2ui.transformers import MacroExpander, macro
from a2ui.utils import (
    RendererState,
    agent_callable_functions,
    read_renderer_capabilities,
    resolve_catalogs,
    validate_payload,
)

__all__ = [
    "A2uiCompilationError",
    "A2uiCompilationParseError",
    "A2uiCompilationValidationError",
    "A2uiGenerator",
    "A2uiPart",
    "A2uiRequestProcessor",
    "ActionCallback",
    "CatalogConfig",
    "CatalogProvider",
    "CatalogTransformer",
    "ComponentPruningTransformer",
    "DEFAULT_EXPRESS_PROGRESSIVE_KEYS",
    "DEFAULT_RENDERER_CALL_TIMEOUT",
    "DirectJsonDecompiler",
    "DirectJsonFormat",
    "DirectJsonFormatFactory",
    "DirectJsonParser",
    "DirectJsonResponseStream",
    "ErrorCallback",
    "ErrorPart",
    "ExpressDecompiler",
    "ExpressFormat",
    "ExpressFormatFactory",
    "ExpressParser",
    "ExpressResponseStream",
    "FileSystemCatalogProvider",
    "FunctionPruningTransformer",
    "InMemoryCatalogProvider",
    "InferenceFormat",
    "InferenceFormatFactory",
    "MacroExpander",
    "Parser",
    "ProcessResult",
    "PromptGenerator",
    "RawA2uiPart",
    "RawResponsePart",
    "RendererFunctionCalls",
    "RendererFunctionResponseCallback",
    "RendererFunctionResponseInput",
    "RendererState",
    "RendererToAgentMessageInput",
    "RendererToAgentMessageProcessor",
    "ResponsePart",
    "ResponseStream",
    "Skill",
    "SkillGenerator",
    "SkillSet",
    "StreamPart",
    "TextPart",
    "agent_callable_functions",
    "assemble_instructions",
    "macro",
    "read_renderer_capabilities",
    "resolve_catalogs",
    "to_message_dicts",
    "to_message_models",
    "validate_payload",
]
