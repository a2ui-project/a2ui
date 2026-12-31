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

"""ExpressFormat accepts "v1.0", the spelling its docstrings use, as well as the wire value "1.0"."""

import pytest

from a2ui.core.basic_catalog import BasicCatalog
from a2ui.inference_formats.express import ExpressFormat


@pytest.mark.parametrize("version", ["1.0", "v1.0", None])
def test_v1_0_spellings_compile(version):
    fmt = ExpressFormat(catalogs=[BasicCatalog("1.0")], surface_id="s", version=version)
    parts = fmt.create_parser().parse_response(
        '<a2ui>\nroot = Text(text="hello")\n</a2ui>\n'
    )
    messages = next(p.a2ui for p in parts if getattr(p, "a2ui", None))
    assert messages[0].version == "1.0"
