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

"""A2UI Macros (Programmatic Components and Typesafe Builders)."""

from a2ui.transformers.macros.expander import MacroExpander
from a2ui.transformers.macros.lowering import build_inference_catalogs, lower_messages
from a2ui.transformers.macros.macro import (
    MacroParameterSpec,
    MacroSpec,
    get_macro_spec,
    macro,
)

__all__ = [
    "MacroExpander",
    "MacroParameterSpec",
    "MacroSpec",
    "build_inference_catalogs",
    "get_macro_spec",
    "lower_messages",
    "macro",
]
