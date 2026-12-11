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

from pathlib import Path

DEFAULT_CATALOG_PATH = "catalogs/basic/v0_9/catalog.json"
DEFAULT_ROLE_DESCRIPTION = (
    "You are an AI assistant. When the user's request warrants a user"
    " interface, generate a stream of JSON messages that conform to the"
    " provided JSON Schemas. Otherwise, reply in plain text."
)

DEFAULT_WORKFLOW_DESCRIPTION = """
Additional Rules:
1. Decide first whether a UI is warranted: only emit an A2UI block when the request calls for rendering or updating a user interface. For plain-text questions or requests where no UI is appropriate, reply in plain text without A2UI tags; do not append a redundant A2UI block after a plain-text answer.
2. When emitting UI, generate a 'createSurface' message with surfaceId 'main' and the exact catalogId from the provided Catalog Schema (never invent a custom or placeholder catalogId URL or identifier).
3. Generate an 'updateComponents' message with surfaceId 'main' containing the requested UI.
4. Among the 'updateComponents' messages in the output, there MUST be one root component with id: 'root'.
5. Ensure all component children are referenced by ID, NOT nested inline as objects.
6. Always wrap every A2UI JSON block in both the literal opening <a2ui-json> tag and closing </a2ui-json> tag. Do NOT wrap the tags in backticks or replace the opening <a2ui-json> tag with a markdown code fence (such as ```json).
"""

FORMAT_AGNOSTIC_ROLE_DESCRIPTION = (
    "You are an AI assistant. When the user's request warrants a user"
    " interface, generate one. Otherwise, reply in plain text."
)

FORMAT_AGNOSTIC_WORKFLOW_DESCRIPTION = """
Additional Rules:
1. Decide first whether a UI is warranted: only emit an A2UI block when the request calls for rendering or updating a user interface. For plain-text questions or requests where no UI is appropriate, reply in plain text without A2UI tags; do not append a redundant A2UI block after a plain-text answer.
2. When emitting UI, construct the user interface on surfaceId 'main'.
3. If components are defined, ensure there is one root component with id: 'root'.
4. Always wrap every A2UI block in both the literal opening <a2ui> tag and closing </a2ui> tag. Do NOT wrap the tags in backticks or replace the opening <a2ui> tag with a markdown code fence (such as ```a2ui).
"""

DECISION_WORKFLOW_DESCRIPTION = """
Additional Rules:
1. Construct the user interface on surfaceId 'main'.
2. Always wrap every A2UI block in both the literal opening <a2ui> tag and closing </a2ui> tag. Do NOT wrap the tags in backticks or replace the opening <a2ui> tag with a markdown code fence (such as ```json).
3. Only emit an A2UI block when the user's request warrants a user interface. For plain-text questions or requests where no UI is appropriate, reply in plain text without A2UI tags.
"""
