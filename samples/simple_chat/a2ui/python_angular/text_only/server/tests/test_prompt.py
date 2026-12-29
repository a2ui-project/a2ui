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

from simple_chat_text_only import load_system_prompt
from simple_chat_text_only.prompt import PROTOTYPE_DIR


def test_reads_the_prototype_documents_in_order():
    prompt = load_system_prompt()

    documents = prompt.split("\n\n---\n\n")
    assert documents[0].startswith("# Chat assistant in general")
    assert documents[1].startswith("# Just shining")
    landing_pages = sorted(
        p.name for p in (PROTOTYPE_DIR / "domain/landing_pages").glob("*.md")
    )
    # One document per landing page and product card, without the READMEs.
    assert len(documents) == 2 + 2 * (len(landing_pages) - 1)
    assert "README" not in prompt
