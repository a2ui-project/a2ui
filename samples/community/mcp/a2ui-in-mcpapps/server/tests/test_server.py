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

"""Tests for the a2ui-in-mcpapps MCP server tool results."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import pathlib
import sys
from types import ModuleType
from typing import Any
from unittest import mock

import mcp.types as mcp_types

SERVER_DIR = pathlib.Path(__file__).resolve().parent.parent
SERVER_PATH = SERVER_DIR / "server.py"
COUNTER_PAYLOAD = json.loads((SERVER_DIR / "simple_counter_a2ui.json").read_text())


def _load_server_module(
    generate_controls: Any = None,
    apply_revision: Any = None,
) -> ModuleType:
    stub = ModuleType("smart_editor_agent")
    stub.generate_controls = generate_controls or (lambda text, full_text: [])  # type: ignore[attr-defined]
    stub.apply_revision = apply_revision or (lambda orig, args: orig)  # type: ignore[attr-defined]

    spec = importlib.util.spec_from_file_location(
        "a2ui_in_mcpapps_server_under_test", SERVER_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    with mock.patch.dict(sys.modules, {"smart_editor_agent": stub}):
        spec.loader.exec_module(module)
    return module


def _call_tool(
    server: Any, name: str, arguments: dict[str, Any] | None = None
) -> mcp_types.CallToolResult:
    request = mcp_types.CallToolRequest(
        method="tools/call",
        params=mcp_types.CallToolRequestParams(name=name, arguments=arguments or {}),
    )
    handler = server.request_handlers[mcp_types.CallToolRequest]
    server_result = asyncio.run(handler(request))
    result = server_result.root
    assert isinstance(result, mcp_types.CallToolResult)
    return result


def test_get_basic_app_returns_structured_content() -> None:
    module = _load_server_module()
    server = module.create_server()

    result = _call_tool(server, "get_basic_app")

    assert result.isError is False
    assert result.structuredContent == {"a2ui": COUNTER_PAYLOAD}
    assert result.content == [
        mcp_types.TextContent(type="text", text="Initial counter UI")
    ]


def test_fetch_counter_a2ui_returns_structured_content() -> None:
    module = _load_server_module()
    server = module.create_server()

    result = _call_tool(server, "fetch_counter_a2ui")

    assert result.isError is False
    assert result.structuredContent == {"a2ui": COUNTER_PAYLOAD}
    assert result.content == [mcp_types.TextContent(type="text", text="Ping result UI")]


def test_increase_counter_increments_and_isolates_servers() -> None:
    module = _load_server_module()
    first_server = module.create_server()
    second_server = module.create_server()

    first = _call_tool(first_server, "increase_counter")
    second = _call_tool(first_server, "increase_counter")
    fresh = _call_tool(second_server, "increase_counter")

    for result, expected_count in [(first, 1), (second, 2), (fresh, 1)]:
        assert result.isError is False
        assert result.structuredContent == {
            "a2ui": [{
                "dataModelUpdate": {
                    "surfaceId": "ping-result",
                    "contents": [{"key": "counter", "valueNumber": expected_count}],
                }
            }]
        }
        assert result.content == [
            mcp_types.TextContent(
                type="text", text=f"Counter updated to {expected_count}"
            )
        ]


def test_smart_editor_get_controls_returns_structured_content() -> None:
    captured: list[tuple[str, str]] = []
    controls_payload = [{"beginRendering": {"surfaceId": "editor", "root": "r"}}]

    def fake_generate_controls(text: str, full_text: str) -> list[Any]:
        captured.append((text, full_text))
        return controls_payload

    module = _load_server_module(generate_controls=fake_generate_controls)
    server = module.create_server()

    result = _call_tool(
        server, "smart_editor_get_controls", {"text": "selected phrase"}
    )
    explicit = _call_tool(
        server,
        "smart_editor_get_controls",
        {
            "text": "selected phrase",
            "full_text": "whole paragraph with selected phrase",
        },
    )

    assert captured == [
        ("selected phrase", "selected phrase"),
        ("selected phrase", "whole paragraph with selected phrase"),
    ]
    assert result.isError is False
    assert result.structuredContent == {"a2ui": controls_payload}
    assert result.content == [
        mcp_types.TextContent(type="text", text="Editor controls generated")
    ]
    assert explicit.isError is False
    assert explicit.structuredContent == {"a2ui": controls_payload}


def test_non_a2ui_tools_omit_structured_content() -> None:
    module = _load_server_module(apply_revision=lambda orig, args: f"revised:{orig}")
    server = module.create_server()

    editor_app = _call_tool(server, "get_editor_app")
    assert editor_app.isError is False
    assert editor_app.structuredContent is None
    assert editor_app.content == [
        mcp_types.TextContent(type="text", text="Editor app opened")
    ]

    applied = _call_tool(server, "smart_editor_apply", {"original_text": "hello"})
    assert applied.isError is False
    assert applied.structuredContent is None
    assert applied.content == [mcp_types.TextContent(type="text", text="revised:hello")]


def test_unknown_tool_returns_error_result() -> None:
    module = _load_server_module()
    server = module.create_server()

    result = _call_tool(server, "does_not_exist")

    assert result.isError is True
