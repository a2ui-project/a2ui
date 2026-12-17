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

"""The system prompt, read from the prototype's documents."""

from __future__ import annotations

from pathlib import Path

# The prototype is the only place the chat blueprint and the domain knowledge
# are written; this server reads them from there rather than copying them.
PROTOTYPE_DIR = Path(__file__).resolve().parents[5] / "prototype"


def load_system_prompt(prototype_dir: Path = PROTOTYPE_DIR) -> str:
    """Reads the system prompt: how to guide the user, then the domain
    knowledge, then every landing page and every product card."""

    def products_in(folder: str) -> list[Path]:
        # A folder's README describes the folder, not a product.
        return sorted(
            path
            for path in (prototype_dir / "domain" / folder).glob("*.md")
            if path.name != "README.md"
        )

    documents = [
        prototype_dir / "blueprints" / "conversation.md",
        prototype_dir / "domain" / "just_shining.md",
        *products_in("landing_pages"),
        *products_in("product_cards"),
    ]
    return "\n\n---\n\n".join(path.read_text(encoding="utf-8") for path in documents)
