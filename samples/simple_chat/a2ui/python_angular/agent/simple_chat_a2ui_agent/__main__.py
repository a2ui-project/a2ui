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

"""Runs the A2UI chat agent."""

from __future__ import annotations

import os

from dotenv import load_dotenv
from simple_chat_text_only import GeminiAssistant, create_app, load_system_prompt
import uvicorn

from .a2ui import UI_INSTRUCTIONS, A2uiAssistant, ChatA2ui

PORT = 8002


def main() -> None:
    load_dotenv()
    api_key = os.environ.get("GEMINI_API_KEY", "")
    if not api_key:
        print("GEMINI_API_KEY is not set: the chat will ask for it.")
    assistant = None
    if api_key:
        a2ui = ChatA2ui()
        # The prototype's prompt first: who the assistant is and what it knows.
        # Then how it uses UI, and the agent SDK's description of the catalog.
        system_prompt = "\n\n---\n\n".join(
            [load_system_prompt(), UI_INSTRUCTIONS, a2ui.prompt_snippet]
        )
        assistant = A2uiAssistant(GeminiAssistant(api_key, system_prompt), a2ui)
    uvicorn.run(create_app(assistant), host="127.0.0.1", port=PORT)


if __name__ == "__main__":
    main()
