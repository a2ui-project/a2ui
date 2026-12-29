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

"""A2UI chat agent: the text-only chat, with UI the model generates."""

from .a2ui import (
    CHAT_CATALOG_ID,
    UI_INSTRUCTIONS,
    A2uiAssistant,
    ChatA2ui,
    chat_catalog,
    join_continuation,
)

__all__ = [
    "A2uiAssistant",
    "CHAT_CATALOG_ID",
    "ChatA2ui",
    "UI_INSTRUCTIONS",
    "chat_catalog",
    "join_continuation",
]
