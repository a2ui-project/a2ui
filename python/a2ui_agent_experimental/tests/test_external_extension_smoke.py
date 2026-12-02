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

"""End-to-end third-party smoke test using only public A2UI SDK APIs.

This module intentionally lives outside `a2ui.*` namespaces and avoids any
import from `a2ui.experimental.decision`, `a2ui.adk`, or private `a2ui.*`
internals. It builds a toy tool-to-UI binder and a toy prose-to-UI upgrader
exclusively from public `a2ui.utils`, `a2ui.transformers.macros`, and
`a2ui.inference_formats` APIs to prove framework-agnostic third-party extension
ergonomics end to end.
"""

from __future__ import annotations

import ast
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, Literal

from a2ui.builder.v1_0 import Card, Column, DynamicString, Text
from a2ui.core import CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats import to_message_dicts, to_message_models
from a2ui.inference_formats.express import ExpressCompiler
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import RendererState, validate_payload
from a2ui.utils.experimental import (
    CatalogSchemaInspector,
    resolve_default_catalog_id,
)


@macro(allowed_parents=("Surface", "Column"))
def ToyMetricCard(
    label: DynamicString,
    value: str,
    status: Literal["ok", "warn"] = "ok",
) -> Card:
    """Third-party macro displaying a single metric."""
    return Card(
        child=Column(
            children=[
                Text(text=label, variant="caption"),
                Text(text=f"{value} [{status}]"),
            ]
        )
    )


class _ToyExternalToolBinder:
    """Standalone third-party binder built solely on public A2UI APIs."""

    def __init__(
        self,
        transport_catalogs: Sequence[CatalogApi],
        macro_fn: Callable[..., Any],
        macro_catalog_id: str,
    ) -> None:
        self._macro_fn = macro_fn
        self._macro_catalog_id = macro_catalog_id
        self._transport_catalogs = tuple(transport_catalogs)
        self._expander = MacroExpander(
            [macro_fn],
            catalog_id=macro_catalog_id,
            base_catalogs=self._transport_catalogs,
            on_error="raise",
        )
        self._inference_catalogs = self._expander.transform_catalogs(
            self._transport_catalogs
        )
        self._inspectors = CatalogSchemaInspector.for_catalogs(self._inference_catalogs)
        macro_inspector = self._inspectors[self._macro_catalog_id]
        self._macro_name = macro_inspector.component_names()[0]
        self._default_cid = resolve_default_catalog_id(self._transport_catalogs)

    def produce(
        self,
        tool_response: Any,
        *,
        surface_id: str,
        renderer_state: RendererState | None = None,
    ) -> list[Any] | None:
        if not isinstance(tool_response, Mapping):
            return None
        macro_inspector = self._inspectors[self._macro_catalog_id]
        props: dict[str, Any] = {}
        for info in macro_inspector.component_property_infos(self._macro_name):
            if info.name not in tool_response:
                if info.required:
                    return None
                continue
            if info.kind == "data_value":
                props[info.name] = {"@path": f"/{info.name}"}
            elif info.kind == "enum" and info.enum_values:
                raw = tool_response[info.name]
                if raw in info.enum_values:
                    props[info.name] = raw
            elif info.kind == "literal":
                props[info.name] = tool_response[info.name]

        assert self._macro_name in macro_inspector.component_names()
        assert macro_inspector.allowed_parents(self._macro_name) == (
            "Surface",
            "Column",
        )

        surface_cid = self._default_cid or self._transport_catalogs[0].catalog_id
        raw_msgs = to_message_models([
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": surface_id,
                    "catalogId": surface_cid,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": surface_id,
                    "components": [{
                        "id": "root",
                        "component": self._macro_name,
                        "@catalogId": self._macro_catalog_id,
                        **props,
                    }],
                },
            },
            {
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": surface_id,
                    "path": "/",
                    "value": dict(tool_response),
                },
            },
        ])
        surface_catalogs = (
            renderer_state.surface_catalogs if renderer_state is not None else None
        )
        transformed = list(
            self._expander.transform_to_transport(
                raw_msgs, surface_catalogs=surface_catalogs
            )
        )
        if renderer_state is not None:
            renderer_state.commit(transformed)
        else:
            validate_payload(self._transport_catalogs, transformed)
        return transformed


class _ToyExternalProseUpgrader:
    """Standalone third-party prose upgrader built solely on public A2UI APIs."""

    def __init__(self, transport_catalogs: Sequence[CatalogApi]) -> None:
        self._transport_catalogs = tuple(transport_catalogs)
        self._compiler = ExpressCompiler(self._transport_catalogs)

    def produce(
        self,
        text: str,
        *,
        surface_id: str,
        renderer_state: RendererState | None = None,
    ) -> list[Any] | None:
        if "STATUS:" not in text:
            return None
        status_value = text.split("STATUS:", 1)[1].strip()
        compiled = list(
            self._compiler.compile(
                "root = Card(Column([Text($/headline), Text($/status)]))",
                surface_id=surface_id,
            )
        )
        compiled.extend(
            to_message_models([{
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": surface_id,
                    "path": "/",
                    "value": {
                        "headline": "System Status",
                        "status": status_value,
                    },
                },
            }])
        )
        if renderer_state is not None:
            renderer_state.commit(compiled)
        else:
            validate_payload(self._transport_catalogs, compiled)
        return compiled


_ALLOWED_A2UI_FACADES = frozenset({
    "a2ui.builder.v1_0",
    "a2ui.core",
    "a2ui.core.basic_catalog",
    "a2ui.core.schema",
    "a2ui.inference_formats",
    "a2ui.inference_formats.express",
    "a2ui.processor",
    "a2ui.transformers.macros",
    "a2ui.utils",
    "a2ui.utils.experimental",
})


def test_smoke_file_uses_no_a2ui_decision_adk_or_private_imports() -> None:
    import importlib

    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"), filename=__file__)
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            assert not node.module.startswith("google.adk")
            if node.module == "a2ui" or node.module.startswith("a2ui."):
                assert (
                    node.module in _ALLOWED_A2UI_FACADES
                ), f"Deep or disallowed A2UI import: {node.module}"
                mod = importlib.import_module(node.module)
                public_all = set(getattr(mod, "__all__", ()))
                for alias in node.names:
                    assert not alias.name.startswith(
                        "_"
                    ), f"Private symbol import: {node.module}.{alias.name}"
                    assert (
                        alias.name in public_all
                    ), f"Symbol {alias.name!r} is not in {node.module}.__all__"
        elif isinstance(node, ast.Import):
            for alias in node.names:
                assert not alias.name.startswith("google.adk")
                if alias.name == "a2ui" or alias.name.startswith("a2ui."):
                    assert (
                        alias.name in _ALLOWED_A2UI_FACADES
                    ), f"Deep or disallowed A2UI import: {alias.name}"


def test_third_party_tool_binder_and_prose_upgrader_end_to_end() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([basic])

    # 1. Third-party tool-to-UI binder using public macro and commit helpers.
    toy_binder = _ToyExternalToolBinder([basic], ToyMetricCard, "urn:thirdparty:macros")
    tool_msgs = toy_binder.produce(
        {"label": "CPU Load", "value": "42%", "status": "ok"},
        surface_id="ext_tool_fc_1",
        renderer_state=state,
    )
    assert tool_msgs is not None
    wire_msgs = to_message_dicts(tool_msgs)
    comp_types = [
        c["component"] for c in wire_msgs[1]["updateComponents"]["components"]
    ]
    assert "ToyMetricCard" not in comp_types
    assert "Card" in comp_types
    assert state.get_surface("ext_tool_fc_1") is not None

    # 2. Third-party prose upgrader using ExpressCompiler and commit helpers.
    toy_upgrader = _ToyExternalProseUpgrader([basic])
    prose_msgs = toy_upgrader.produce(
        "All checks passed. STATUS: Healthy",
        surface_id="ext_prose_inv_9",
        renderer_state=state,
    )
    assert prose_msgs is not None
    prose_wire = to_message_dicts(prose_msgs)
    assert len(prose_wire) >= 2
    assert prose_wire[-1]["updateDataModel"]["value"]["status"] == "Healthy"
    assert state.get_surface("ext_prose_inv_9") is not None
