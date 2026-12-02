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
from a2ui.experimental.decision import ExpressSurfaceSpec
from a2ui.inference_formats.express import ExpressCompiler
from a2ui.transformers.macros import MacroExpander

from .._express import (
    compile_single_surface_express,
    render_single_surface_express,
)
from .._internal import _require_v1_0_catalogs
from .._warnings import experimental
from ._targets import validate_macro_registration

# The surface ID used to check a template when it is registered.
_PROBE_SURFACE_ID = "express_surface_template_probe"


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
        _require_v1_0_catalogs(catalogs, owner="ExpressSurfaceTemplate")
        self._spec = spec
        base_component_names = {name for cat in catalogs for name in cat.components}
        unshadowed_macros = [
            fn
            for fn in macros
            if validate_macro_registration(fn) not in base_component_names
        ]
        if unshadowed_macros:
            inference_catalogs: list[CatalogApi] = MacroExpander(
                unshadowed_macros,
                catalog_id=macro_catalog_id,
                base_catalogs=catalogs,
                on_error="raise",
            ).transform_catalogs(catalogs)
        else:
            inference_catalogs = list(catalogs)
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
            # needs alongside the one it names (without duplicating `matching`).
            transport_ids = {c.catalog_id for c in catalogs}
            matched_ids = {c.catalog_id for c in matching}
            macro_catalogs = [
                c
                for c in inference_catalogs
                if c.catalog_id not in transport_ids and c.catalog_id not in matched_ids
            ]
            compile_catalogs = [*matching, *macro_catalogs]
        self._compiler = ExpressCompiler(compile_catalogs)
        compile_single_surface_express(
            self._compiler,
            self._spec.dsl,
            surface_id=_PROBE_SURFACE_ID,
            template_id=self._spec.id,
        )

    @property
    def id(self) -> str:
        """Stable identifier, unique among a binder's templates."""
        return self._spec.id

    @property
    def description(self) -> str:
        """Short description the decision model matches a tool output against."""
        return self._spec.description

    @property
    def catalog_id(self) -> str | None:
        """Optional target catalog identifier required to render this template."""
        return self._spec.catalog_id

    @property
    def required_paths(self) -> tuple[str, ...]:
        """JSON Pointer paths the payload must have for the template to apply."""
        return self._spec.required_paths

    def render(
        self, surface_id: str, data_model: Mapping[str, Any]
    ) -> list[AgentToRendererMessage]:
        """Returns the v1.0 messages that show `data_model` on `surface_id`.

        Args:
            surface_id: The surface to create.
            data_model: The redacted tool output to show.
        """
        return render_single_surface_express(
            self._compiler,
            self._spec.dsl,
            surface_id=surface_id,
            data_model=data_model,
            template_id=self._spec.id,
        )
