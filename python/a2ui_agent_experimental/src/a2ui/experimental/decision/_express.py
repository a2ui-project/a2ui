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

"""Shared single-surface Express compilation and default-merging helpers."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from a2ui.core import A2uiCatalogError
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats import to_message_dicts, to_message_models
from a2ui.inference_formats.express import ExpressCompiler


def merge_over_defaults(
    defaults: Mapping[str, Any], data: Mapping[str, Any]
) -> dict[str, Any]:
    """Returns `data` merged over `defaults`, recursing into nested mappings."""
    merged: dict[str, Any] = dict(defaults)
    for key, value in data.items():
        default = merged.get(key)
        if isinstance(default, Mapping) and isinstance(value, Mapping):
            merged[key] = merge_over_defaults(default, value)
        else:
            merged[key] = value
    return merged


def _operations(message: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Returns the operation payloads of a message that name a surface."""
    return [
        value
        for value in message.values()
        if isinstance(value, dict) and "surfaceId" in value
    ]


def compile_single_surface_express(
    compiler: ExpressCompiler,
    dsl: str,
    *,
    surface_id: str,
    template_id: str,
    label: str = "Express surface template",
) -> list[dict[str, Any]]:
    """Compiles `dsl` into message dicts, enforcing a single surface targeting `surface_id`."""
    messages = to_message_dicts(compiler.compile(dsl, surface_id=surface_id))
    declared = {op["surfaceId"] for msg in messages for op in _operations(msg)}
    if len(declared) > 1:
        raise A2uiCatalogError(
            f"{label} {template_id!r} must define one surface, but defines"
            f" {sorted(declared)}."
        )
    create_count = sum(
        1 for msg in messages if isinstance(msg.get("createSurface"), Mapping)
    )
    delete_count = sum(
        1 for msg in messages if isinstance(msg.get("deleteSurface"), Mapping)
    )
    if create_count != 1 or delete_count != 0:
        raise A2uiCatalogError(
            f"{label} {template_id!r} must emit exactly one createSurface and no"
            f" deleteSurface operations (got createSurface={create_count},"
            f" deleteSurface={delete_count})."
        )
    for message in messages:
        for operation in _operations(message):
            operation["surfaceId"] = surface_id
    return messages


def render_single_surface_express(
    compiler: ExpressCompiler,
    dsl: str,
    *,
    surface_id: str,
    data_model: Mapping[str, Any],
    template_id: str,
    label: str = "Express surface template",
) -> list[AgentToRendererMessage]:
    """Compiles `dsl` for `surface_id` and appends an `updateDataModel` merged over defaults."""
    messages = compile_single_surface_express(
        compiler,
        dsl,
        surface_id=surface_id,
        template_id=template_id,
        label=label,
    )
    defaults: Mapping[str, Any] = {}
    for message in messages:
        create = message.get("createSurface")
        if isinstance(create, Mapping) and isinstance(create.get("dataModel"), Mapping):
            defaults = create["dataModel"]
    messages.append({
        "version": "1.0",
        "updateDataModel": {
            "surfaceId": surface_id,
            "path": "/",
            "value": merge_over_defaults(defaults, data_model),
        },
    })
    return list(to_message_models(messages))
