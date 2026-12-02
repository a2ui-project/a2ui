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

"""Protocol-versioned wire helpers shared by the decision synthesizer modules.

These are pure functions with no dependency on the synthesizer, so the
pattern expander and layout planner can emit wire forms without importing it.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import Enum
from typing import Any

from a2ui.core.schema import ProtocolVersion

A2UI_OPEN_TAG = "<a2ui>"
A2UI_CLOSE_TAG = "</a2ui>"


def protocol_version_str(protocol_version: ProtocolVersion | str) -> str:
    """Returns the canonical wire version string for `protocol_version`.

    `ProtocolVersion` inherits from `(str, Enum)` in Python 3.10+, where
    `str(ProtocolVersion.V1_0)` can render as `'A2uiProtocolVersion.V1_0'`
    rather than `'1.0'`. Always extract `.value` for enum instances.
    """
    if isinstance(protocol_version, Enum):
        return str(protocol_version.value)
    return str(protocol_version)


def is_v10(protocol_version: ProtocolVersion | str) -> bool:
    """Returns whether `protocol_version` targets A2UI v1.0 or later.

    Args:
        protocol_version: A2UI `ProtocolVersion` or version string (for example,
            ``ProtocolVersion.V1_0``, ``"v1.0"``, or ``"0.9"``).

    Returns:
        Whether `protocol_version` is in the 1.x major series.
    """
    clean = protocol_version_str(protocol_version).lstrip("v")
    return clean == "1" or clean.startswith("1.")


def envelope_key(name: str, at_least_v10: bool) -> str:
    """Returns the wire key for a component envelope mixin property.

    Args:
        name: Bare mixin name, such as ``"catalogId"`` or ``"checks"``.
        at_least_v10: Whether the component targets A2UI v1.0 or later.

    Returns:
        ``f"@{name}"`` for v1.0 and later, otherwise `name`.
    """
    return f"@{name}" if at_least_v10 else name


def make_data_binding(path: str, *, is_v10: bool) -> dict[str, Any]:
    """Creates a protocol-versioned A2UI DataBinding dictionary.

    Args:
        path: RFC 6901 JSON Pointer path in the surface data model.
        is_v10: Whether to format the binding for protocol version 1.0 or later.

    Returns:
        A dictionary using ``"@path"`` for v1.0 and later, or ``"path"`` before
        v1.0.
    """
    return {"@path": path} if is_v10 else {"path": path}


def make_function_call(
    name: str, args: Mapping[str, Any], *, is_v10: bool
) -> dict[str, Any]:
    """Creates a protocol-versioned A2UI catalog function call dictionary.

    Args:
        name: Catalog function name to invoke.
        args: Named arguments passed to the catalog function.
        is_v10: Whether to format the call for protocol version 1.0 or later.

    Returns:
        A dictionary using ``"@call"`` for v1.0 and later, or ``"call"`` before
        v1.0.
    """
    call_key = "@call" if is_v10 else "call"
    return {call_key: name, "args": dict(args)}
