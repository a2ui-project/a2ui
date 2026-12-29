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

# Auto-generated. Do not edit manually.
from __future__ import annotations
from collections.abc import Mapping, Sequence
from enum import Enum
from typing import Any

# Versioned schema namespaces
from . import v0_8
from . import v0_9
from . import v1_0


# Multi-version Protocol Version Enum
class A2uiProtocolVersion(str, Enum):
    V0_8 = "v0.8"
    V0_9 = "v0.9"
    V0_9_1 = "v0.9.1"
    V1_0 = "1.0"


ProtocolVersion = A2uiProtocolVersion

# Re-exports from primary schema namespace for backwards compatibility
from .v0_9.common_types import *
from .v0_9.constants import *
# The envelope names (`AgentToRendererMessage`, `A2uiMessage` and the like)
# are left out: the multi-version unions below define them.
from .v0_9.server_to_client import (
    A2uiMessageListWrapper,
    Component,
    ComponentsList,
    CreateSurface,
    CreateSurfaceMessage,
    DeleteSurface,
    DeleteSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
    UpdateDataModel,
    UpdateDataModelMessage,
)
from .v0_9.client_to_server import (
    A2uiClientActionMessage,
    A2uiClientDataModel,
    A2uiClientMessageList,
    A2uiClientMessageListWrapper,
    A2uiClientUserActionMessage,
    A2uiGenericError,
    A2uiRendererActionMessage,
    A2uiRendererError,
    A2uiRendererErrorMessage,
    A2uiValidationError,
    ActionPayload,
)
from .v0_9.client_capabilities import (
    A2uiClientCapabilities,
    Catalog,
    FunctionDefinition,
    InlineCatalog,
    V09Capabilities,
    V0_9Capabilities,
)

# Multi-version envelope unions (v1.0+ primary terminology)
AgentToRendererMessage = (
    v0_8.ServerToClientMessage
    | v0_9.ServerToClientMessage
    | v1_0.AgentToRendererMessage
)

AgentToRendererMessageListWrapper = (
    v0_8.A2uiMessageListWrapper
    | v0_9.A2uiMessageListWrapper
    | v1_0.AgentToRendererMessageListWrapper
)

AgentToRendererMessagePayload = (
    AgentToRendererMessageListWrapper
    | Sequence[AgentToRendererMessage]
    | AgentToRendererMessage
    | Mapping[str, Any]
    | Sequence[Mapping[str, Any]]
)

RendererToAgentMessage = (
    v0_8.ClientToServerMessage
    | v0_9.ClientToServerMessage
    | v1_0.RendererToAgentMessage
)

RendererToAgentMessageListWrapper = (
    v0_8.A2uiClientMessageListWrapper
    | v0_9.A2uiClientMessageListWrapper
    | v1_0.RendererToAgentMessageListWrapper
)

RendererToAgentMessagePayload = (
    RendererToAgentMessageListWrapper
    | Sequence[RendererToAgentMessage]
    | RendererToAgentMessage
    | Mapping[str, Any]
    | Sequence[Mapping[str, Any]]
)

A2uiRendererCapabilities = (
    v0_8.A2uiClientCapabilities
    | v0_9.A2uiClientCapabilities
    | v1_0.A2uiRendererCapabilities
    | Mapping[str, Any]
)

# Aliases for cross-version consistency
ServerToClientMessage = AgentToRendererMessage
ClientToServerMessage = RendererToAgentMessage
A2uiMessage = AgentToRendererMessage
A2uiClientMessage = RendererToAgentMessage
ServerToClientMessageListWrapper = AgentToRendererMessageListWrapper
ClientToServerMessageListWrapper = RendererToAgentMessageListWrapper
ServerToClientMessagePayload = AgentToRendererMessagePayload
ClientToServerMessagePayload = RendererToAgentMessagePayload
A2uiRendererAction = v0_9.A2uiRendererAction
A2uiClientAction = A2uiRendererAction
A2uiClientUserAction = A2uiRendererAction

from .agent_to_renderer_schema import (
    get_agent_to_renderer_schema_json,
    get_agent_to_renderer_schema_map,
)
from .common_types_schema import (
    get_common_types_schema_json,
    get_common_types_schema_map,
)

__all__ = [
    "A2uiClientAction",
    "A2uiClientActionMessage",
    "A2uiClientCapabilities",
    "A2uiClientDataModel",
    "A2uiClientMessage",
    "A2uiClientMessageList",
    "A2uiClientMessageListWrapper",
    "A2uiClientUserAction",
    "A2uiClientUserActionMessage",
    "A2uiGenericError",
    "A2uiMessage",
    "A2uiMessageListWrapper",
    "A2uiProtocolVersion",
    "A2uiRendererAction",
    "A2uiRendererActionMessage",
    "A2uiRendererCapabilities",
    "A2uiRendererError",
    "A2uiRendererErrorMessage",
    "A2uiValidationError",
    "AccessibilityAttributes",
    "Action",
    "ActionEvent",
    "ActionEventWrapper",
    "ActionFunctionCallWrapper",
    "ActionPayload",
    "AgentToRendererMessage",
    "AgentToRendererMessageListWrapper",
    "AgentToRendererMessagePayload",
    "CATALOG_COMPONENTS_KEY",
    "COMMON_TYPES_DEFS",
    "Catalog",
    "CheckRule",
    "Checkable",
    "Child",
    "ChildList",
    "ClientToServerMessage",
    "ClientToServerMessageListWrapper",
    "ClientToServerMessagePayload",
    "Component",
    "ComponentCommon",
    "ComponentId",
    "ComponentReference",
    "ComponentsList",
    "CreateSurface",
    "CreateSurfaceMessage",
    "DataBinding",
    "DeleteSurface",
    "DeleteSurfaceMessage",
    "DynamicBoolean",
    "DynamicNumber",
    "DynamicString",
    "DynamicStringList",
    "DynamicValue",
    "FunctionCall",
    "FunctionDefinition",
    "InlineCatalog",
    "ListReference",
    "MSG_TYPE_ACTION",
    "MSG_TYPE_CREATE_SURFACE",
    "MSG_TYPE_DELETE_SURFACE",
    "MSG_TYPE_ERROR",
    "MSG_TYPE_UPDATE_COMPONENTS",
    "MSG_TYPE_UPDATE_DATA_MODEL",
    "MSG_TYPE_USER_ACTION",
    "PROTOCOL_BASE_URL",
    "PROTOCOL_VERSION",
    "PROTOCOL_VERSION_TYPE",
    "ProtocolVersion",
    "ROOT_ID",
    "RendererToAgentMessage",
    "RendererToAgentMessageListWrapper",
    "RendererToAgentMessagePayload",
    "STYLES_KEY",
    "SUPPORTED_PROTOCOL_VERSIONS",
    "SURFACE_ID_KEY",
    "ServerToClientMessage",
    "ServerToClientMessageListWrapper",
    "ServerToClientMessagePayload",
    "SingleReference",
    "SpecBaseModel",
    "StrictBaseModel",
    "THEME_KEY",
    "TemplateChildList",
    "UpdateComponents",
    "UpdateComponentsMessage",
    "UpdateDataModel",
    "UpdateDataModelMessage",
    "V09Capabilities",
    "V0_9Capabilities",
    "get_agent_to_renderer_schema_json",
    "get_agent_to_renderer_schema_map",
    "get_common_types_schema_json",
    "get_common_types_schema_map",
    "v0_8",
    "v0_9",
    "v1_0",
]
