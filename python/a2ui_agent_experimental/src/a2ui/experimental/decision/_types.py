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

"""Internal shared protocol message type aliases composed from public schema barrels."""

from __future__ import annotations

from typing import TypeAlias

from a2ui.core.schema.v0_8 import ServerToClientMessage as _V08Message
from a2ui.core.schema.v0_9 import ServerToClientMessage as _V09Message
from a2ui.core.schema.v1_0 import AgentToRendererMessage as _V10Message

AgentToRendererMessage: TypeAlias = _V08Message | _V09Message | _V10Message
