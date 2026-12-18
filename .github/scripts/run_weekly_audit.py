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

"""Executes the Antigravity weekly compliance audit using the Google GenAI SDK."""

import inspect
import os
from pathlib import Path
import sys

_SCRIPTS_DIR = str(Path(__file__).resolve().parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from antigravity_client import poll_interaction  # noqa: E402


def main() -> None:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("GEMINI_API_KEY environment variable is not configured.")

    gh_token = os.environ.get("GITHUB_TOKEN")
    if not gh_token:
        raise ValueError("GITHUB_TOKEN environment variable is not configured.")

    from google import genai  # type: ignore[import-not-found]

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    ref_name = os.environ.get("GITHUB_REF_NAME", "main")

    prompt = inspect.cleandoc(f"""
        1. Clone the target repository: https://github.com/a2ui-project/a2ui (branch: {ref_name}).
        2. Find and execute the compliance audit skill at `.agents/skills/a2ui-audit/SKILL.md`.
        """)

    print("🚀 Launching Antigravity Agent interaction...")
    interaction = client.interactions.create(
        agent="antigravity-preview-05-2026",
        input=prompt,
        background=True,
        environment={
            "type": "remote",
            "network": {
                "allowlist": [
                    {
                        "domain": "api.github.com",
                        "transform": [{"Authorization": f"Bearer {gh_token}"}],
                    },
                    {
                        "domain": "github.com",
                        "transform": [{"Authorization": f"Bearer {gh_token}"}],
                    },
                ]
            },
        },
    )

    print(f"Interaction created! ID: {interaction.id}")

    # Poll for completion with a 30-second interval (max 60 minutes)
    interaction = poll_interaction(
        client,
        interaction,
        max_attempts=120,
        label="Audit interaction",
    )

    print("--- Audit Completed ---")
    print(interaction.output_text)

    if interaction.status != "completed":
        raise RuntimeError(f"Audit interaction ended with status: {interaction.status}")


if __name__ == "__main__":
    main()
