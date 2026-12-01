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

"""Adapter that makes an Express template a `ToolPointerBinder` surface template."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats import to_message_dicts, to_message_models
from a2ui.inference_formats.experimental.decision import (
    ExpressSurfaceSpec,
    build_inference_catalogs,
)
from a2ui.inference_formats.express import ExpressCompiler
from a2ui.utils._experimental import experimental

# The surface ID used to check a template when it is registered.
_PROBE_SURFACE_ID = "express_surface_template_probe"


def _merge_over_defaults(
    defaults: Mapping[str, Any], data: Mapping[str, Any]
) -> dict[str, Any]:
    """Returns `data` merged over `defaults`, recursing into nested mappings."""
    merged: dict[str, Any] = dict(defaults)
    for key, value in data.items():
        default = merged.get(key)
        if isinstance(default, Mapping) and isinstance(value, Mapping):
            merged[key] = _merge_over_defaults(default, value)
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


@experimental
class ExpressSurfaceTemplate:
    """A `SurfaceTemplate` that compiles an Express `.a2ui` template.

    The template's `surface("...")` header, if it has one, is replaced by the
    surface ID the binder asks for, so each tool call gets its own surface.
    Defaults the template sets with `$/path = value` stay in the data model
    under the tool output.
    """

    def __init__(
        self,
        spec: ExpressSurfaceSpec,
        *,
        catalogs: Sequence[CatalogApi],
        macros: Sequence[Callable[..., Any]] = (),
        macro_catalog_id: str | None = None,
    ) -> None:
        """Checks the template by compiling it once.

        Args:
            spec: The Express template and the description, catalog and
                required paths that go with it.
            catalogs: The v1.0 catalogs the renderer accepts, as given to the
                binder's `transport_catalogs`.
            macros: The `@macro` components the template may use, as given to
                the binder's `macros`.
            macro_catalog_id: The catalog ID of the macros, as given to the
                binder's `macro_catalog_id`.

        Raises:
            A2uiCatalogError: If `spec.catalog_id` names no catalog in
                `catalogs`, or the template defines more than one surface.
            ExpressCompilerError: If the template does not compile.
        """
        self._spec = spec
        inference_catalogs = build_inference_catalogs(
            catalogs, macros=macros, macro_catalog_id=macro_catalog_id
        )
        compile_catalogs: Sequence[CatalogApi] = inference_catalogs
        if spec.catalog_id is not None:
            matching = [
                c for c in inference_catalogs if c.catalog_id == spec.catalog_id
            ]
            if not matching:
                raise A2uiCatalogError(
                    f"Express surface template {spec.id!r}: unknown catalog_id"
                    f" {spec.catalog_id!r}."
                )
            # The macros live in a catalog of their own, which the template
            # needs alongside the one it names.
            transport_ids = {c.catalog_id for c in catalogs}
            macro_catalogs = [
                c for c in inference_catalogs if c.catalog_id not in transport_ids
            ]
            compile_catalogs = [*matching, *macro_catalogs]
        self._compiler = ExpressCompiler(compile_catalogs)
        self._compile(_PROBE_SURFACE_ID)

    @property
    def id(self) -> str:
        """Stable identifier, unique among a binder's templates."""
        return self._spec.id

    @property
    def description(self) -> str:
        """Short description the decision model matches a tool output against."""
        return self._spec.description

    @property
    def required_paths(self) -> tuple[str, ...]:
        """JSON Pointer paths the payload must have for the template to apply."""
        return self._spec.required_paths

    def _compile(self, surface_id: str) -> list[dict[str, Any]]:
        """Compiles the template into message dicts that target `surface_id`."""
        messages = to_message_dicts(
            self._compiler.compile(self._spec.dsl, surface_id=surface_id)
        )
        declared = {op["surfaceId"] for msg in messages for op in _operations(msg)}
        if len(declared) > 1:
            raise A2uiCatalogError(
                f"Express surface template {self._spec.id!r} must define one"
                f" surface, but defines {sorted(declared)}."
            )
        for message in messages:
            for operation in _operations(message):
                operation["surfaceId"] = surface_id
        return messages

    def render(
        self, surface_id: str, data_model: Mapping[str, Any]
    ) -> list[AgentToRendererMessage]:
        """Returns the v1.0 messages that show `data_model` on `surface_id`.

        Args:
            surface_id: The surface to create.
            data_model: The redacted tool output to show.
        """
        messages = self._compile(surface_id)
        defaults: Mapping[str, Any] = {}
        for message in messages:
            create = message.get("createSurface")
            if isinstance(create, Mapping) and isinstance(
                create.get("dataModel"), Mapping
            ):
                defaults = create["dataModel"]
        messages.append({
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": surface_id,
                "path": "/",
                "value": _merge_over_defaults(defaults, data_model),
            },
        })
        return list(to_message_models(messages))
