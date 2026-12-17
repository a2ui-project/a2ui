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

"""Public facade for decision-model tool output pointer binding."""

from __future__ import annotations

from ._express import ExpressSurfaceTemplate
from ._prompt import BindingState, StateFormatter, format_binding_state
from ._targets import SurfaceTemplate
from .binder import BinderConfig, BindResult, PointerInspector, ToolPointerBinder

__all__ = [
    "BindResult",
    "BinderConfig",
    "BindingState",
    "ExpressSurfaceTemplate",
    "PointerInspector",
    "StateFormatter",
    "SurfaceTemplate",
    "ToolPointerBinder",
    "format_binding_state",
]
