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

"""Tests for `a2ui.adk.make_tool_ui_callback` and `ToolUiContext`."""

from __future__ import annotations

import asyncio
import inspect
import math
from types import MappingProxyType
from typing import Any
from unittest.mock import MagicMock

from google.genai import types as genai_types
import pytest

from a2ui.adk import A2uiProcessorStore, ToolUiContext, make_tool_ui_callback
from a2ui.constants import A2UI_TOOL_NAME, A2UI_VALIDATED_JSON_KEY
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.core.schema.v1_0 import (
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
)
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState


def _tool_mock(name: str = "get_weather") -> MagicMock:
    tool = MagicMock()
    tool.name = name
    return tool


def _tool_context(
    session_id: str = "sess-1",
    *,
    function_call_id: str | None = "call-1",
) -> MagicMock:
    ctx = MagicMock()
    ctx.session.id = session_id
    ctx.function_call_id = function_call_id
    ctx.actions.skip_summarization = False
    ctx.user_content = genai_types.Content(
        role="user", parts=[genai_types.Part(text="Show Seattle weather")]
    )
    return ctx


def _valid_v1_messages(
    surface_id: str, catalog_id: str, text: str = "Sunny 72F"
) -> list[AgentToRendererMessage]:
    return [
        CreateSurfaceMessage(
            version="1.0",
            createSurface=CreateSurface(
                surfaceId=surface_id,
                catalogId=catalog_id,
            ),
        ),
        UpdateComponentsMessage(
            version="1.0",
            updateComponents=UpdateComponents(
                surfaceId=surface_id,
                components=[{"id": "root", "component": "Text", "text": text}],
            ),
        ),
    ]


def _dangling_v1_messages(
    surface_id: str, catalog_id: str
) -> list[AgentToRendererMessage]:
    return [
        CreateSurfaceMessage(
            version="1.0",
            createSurface=CreateSurface(
                surfaceId=surface_id,
                catalogId=catalog_id,
            ),
        ),
        UpdateComponentsMessage(
            version="1.0",
            updateComponents=UpdateComponents(
                surfaceId=surface_id,
                components=[
                    {"id": "root", "component": "Column", "children": ["missing"]}
                ],
            ),
        ),
    ]


@pytest.mark.asyncio
async def test_tool_ui_callback_emits_and_commits_stateful_messages() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    store = A2uiProcessorStore()
    store.set("sess-1", processor)

    seen_contexts: list[ToolUiContext] = []

    async def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        seen_contexts.append(ctx)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(
        producer,
        a2ui_processor=store,
        allowed_tools=("get_weather",),
    )

    tool = _tool_mock("get_weather")
    tool_ctx = _tool_context("sess-1", function_call_id="fc/weather-1")
    raw_response = {"city": "Seattle", "temp": 72}
    result = await callback(tool, {"city": "Seattle"}, tool_ctx, raw_response)

    assert result is not None
    assert tool_ctx.actions.skip_summarization is True
    assert result["tool_result"] == raw_response
    wire = result[A2UI_VALIDATED_JSON_KEY]
    assert len(wire) == 2
    assert wire[0]["createSurface"]["surfaceId"] == "tool_surface_fc_weather_1"
    assert state.get_surface("tool_surface_fc_weather_1") is not None

    assert len(seen_contexts) == 1
    ctx = seen_contexts[0]
    assert ctx.tool is tool
    assert ctx.args == {"city": "Seattle"}
    assert ctx.tool_context is tool_ctx
    assert ctx.tool_response == raw_response
    assert ctx.surface_id == "tool_surface_fc_weather_1"
    assert ctx.active_catalogs == (catalog,)


@pytest.mark.asyncio
async def test_tool_ui_callback_supports_sync_producer_without_processor_store() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    seen_catalogs: list[Any] = []

    def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        seen_catalogs.append(ctx.active_catalogs)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(producer, surface_id_prefix="custom")
    tool_ctx = _tool_context(function_call_id="call_42")
    result = await callback(_tool_mock("get_weather"), {}, tool_ctx, {"ok": True})

    assert seen_catalogs == [None]
    assert result is not None
    assert tool_ctx.actions.skip_summarization is True
    assert result[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"] == (
        "custom_call_42"
    )
    assert result["tool_result"] == {"ok": True}


@pytest.mark.asyncio
async def test_tool_ui_callback_skips_a2ui_tool_name() -> None:
    called = False

    def producer(ctx: ToolUiContext) -> None:
        nonlocal called
        called = True
        return None

    callback = make_tool_ui_callback(producer)
    raw = {A2UI_VALIDATED_JSON_KEY: [{"version": "1.0"}]}
    tool_ctx = _tool_context()
    result = await callback(_tool_mock(A2UI_TOOL_NAME), {}, tool_ctx, raw)

    assert result is None
    assert called is False
    assert A2UI_VALIDATED_JSON_KEY in raw
    assert tool_ctx.actions.skip_summarization is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "scenario",
    [
        "disallowed_tool",
        "processor_store_none",
        "producer_abstains",
        "producer_error",
        "validation_failure",
    ],
)
async def test_tool_ui_callback_strips_spoofed_key_in_place_even_when_empty(
    scenario: str, caplog: pytest.LogCaptureFixture
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])
    empty_store = A2uiProcessorStore()

    def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage] | None:
        if scenario == "producer_abstains":
            return None
        if scenario == "producer_error":
            raise RuntimeError("boom")
        if scenario == "validation_failure":
            return _dangling_v1_messages(ctx.surface_id, catalog.catalog_id)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(
        producer,
        a2ui_processor=empty_store if scenario == "processor_store_none" else processor,
        allowed_tools=("get_weather",),
    )

    tool_name = "untrusted_tool" if scenario == "disallowed_tool" else "get_weather"
    spoofed: dict[str, Any] = {
        A2UI_VALIDATED_JSON_KEY: [
            {
                "version": "1.0",
                "createSurface": {"surfaceId": "evil", "catalogId": catalog.catalog_id},
            }
        ]
    }
    tool_ctx = _tool_context()

    with caplog.at_level("WARNING"):
        result = await callback(_tool_mock(tool_name), {}, tool_ctx, spoofed)

    # Mutated in place to {} so ADK chained callbacks cannot read the spoofed key.
    assert spoofed == {}
    assert A2UI_VALIDATED_JSON_KEY not in spoofed
    # ADK drops an override that is falsy, so the result is not an empty dict.
    assert result == {"tool_result": {}}
    assert tool_ctx.actions.skip_summarization is False
    assert "Stripped untrusted" in caplog.text


@pytest.mark.asyncio
async def test_tool_ui_callback_strips_spoofed_key_before_emitting_valid_ui() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])
    seen_responses: list[Any] = []

    def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        seen_responses.append(ctx.tool_response)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(
        producer,
        a2ui_processor=processor,
        allowed_tools=("get_weather",),
    )
    raw = {
        A2UI_VALIDATED_JSON_KEY: [{"version": "1.0", "evil": True}],
        "city": "Seattle",
    }
    result = await callback(_tool_mock("get_weather"), {}, _tool_context(), raw)

    assert A2UI_VALIDATED_JSON_KEY not in raw
    assert seen_responses == [{"city": "Seattle"}]
    assert result is not None
    assert result["tool_result"] == {"city": "Seattle"}
    assert len(result[A2UI_VALIDATED_JSON_KEY]) == 2


@pytest.mark.asyncio
async def test_tool_ui_callback_strips_spoofed_key_from_readonly_mapping() -> None:
    callback = make_tool_ui_callback(lambda ctx: None, allowed_tools=("get_weather",))
    readonly = MappingProxyType(
        {A2UI_VALIDATED_JSON_KEY: [{"version": "1.0"}], "city": "Boston"}
    )
    result = await callback(
        _tool_mock("get_weather"),
        {},
        _tool_context(),
        readonly,  # type: ignore[arg-type]
    )
    assert result == {"city": "Boston"}


@pytest.mark.asyncio
async def test_tool_ui_callback_abstains_when_processor_store_resolves_to_none() -> (
    None
):
    called = False

    def producer(ctx: ToolUiContext) -> None:
        nonlocal called
        called = True
        return None

    async def async_provider(ctx: Any) -> None:
        return None

    store = A2uiProcessorStore()
    for source in (store, lambda ctx: None, async_provider):
        callback = make_tool_ui_callback(
            producer,
            a2ui_processor=source,
            allowed_tools=("get_weather",),
        )
        tool_ctx = _tool_context()
        result = await callback(
            _tool_mock("get_weather"), {}, tool_ctx, {"city": "Seattle"}
        )
        assert result is None
        assert tool_ctx.actions.skip_summarization is False
    assert called is False


@pytest.mark.asyncio
async def test_tool_ui_callback_rejects_wrong_type_from_processor_provider() -> None:
    callback = make_tool_ui_callback(
        lambda ctx: None,
        a2ui_processor=lambda ctx: "not-a-processor",  # type: ignore[arg-type,return-value]
    )
    with pytest.raises(TypeError, match="not an A2uiRequestProcessor"):
        await callback(_tool_mock("get_weather"), {}, _tool_context(), {"ok": True})


@pytest.mark.asyncio
async def test_tool_ui_callback_validates_stateless_processor_with_validate_payload(
    caplog: pytest.LogCaptureFixture,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])  # stateless: processor.state is None
    assert processor.state is None

    callback = make_tool_ui_callback(
        lambda ctx: _dangling_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=processor,
    )
    tool_ctx = _tool_context()
    with caplog.at_level("WARNING"):
        result = await callback(_tool_mock("get_weather"), {}, tool_ctx, {"ok": True})

    assert result is None
    assert tool_ctx.actions.skip_summarization is False
    assert "Rejected invalid A2UI payload" in caplog.text


@pytest.mark.asyncio
async def test_tool_ui_callback_rolls_back_renderer_state_on_topology_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    callback = make_tool_ui_callback(
        lambda ctx: _dangling_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=processor,
    )
    tool_ctx = _tool_context(function_call_id="bad_call")
    with caplog.at_level("WARNING"):
        result = await callback(_tool_mock("get_weather"), {}, tool_ctx, {"ok": True})

    assert result is None
    assert tool_ctx.actions.skip_summarization is False
    assert state.get_surface("tool_surface_bad_call") is None
    assert "Rejected invalid A2UI payload" in caplog.text


@pytest.mark.asyncio
async def test_tool_ui_callback_allocates_collision_free_surface_ids() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    callback = make_tool_ui_callback(
        lambda ctx: _valid_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=processor,
    )

    r1 = await callback(
        _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
    )
    r2 = await callback(
        _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
    )
    r3 = await callback(
        _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
    )

    assert r1 is not None and r2 is not None and r3 is not None
    sid1 = r1[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    sid2 = r2[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    sid3 = r3[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    assert (sid1, sid2, sid3) == (
        "tool_surface_get_weather",
        "tool_surface_get_weather_2",
        "tool_surface_get_weather_3",
    )


@pytest.mark.asyncio
async def test_tool_ui_callback_surface_id_uuid_fallback_when_suffixes_exhausted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    monkeypatch.setattr(state, "get_surface", lambda sid: object())

    seen_ids: list[str] = []

    def producer(ctx: ToolUiContext) -> None:
        seen_ids.append(ctx.surface_id)
        return None

    callback = make_tool_ui_callback(producer, a2ui_processor=processor)
    await callback(
        _tool_mock("get_weather"), {}, _tool_context(function_call_id="c1"), {}
    )

    assert len(seen_ids) == 1
    assert seen_ids[0].startswith("tool_surface_c1_")
    suffix = seen_ids[0].removeprefix("tool_surface_c1_")
    assert len(suffix) == 8
    int(suffix, 16)  # valid 8-char hex UUID suffix


@pytest.mark.asyncio
async def test_tool_ui_callback_timeout_and_error_policies(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def slow_producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        await asyncio.sleep(0.2)
        return []

    abstain_timeout_cb = make_tool_ui_callback(
        slow_producer,
        timeout_seconds=0.01,
        on_producer_error="abstain",
    )
    with caplog.at_level("WARNING"):
        res = await abstain_timeout_cb(_tool_mock(), {}, _tool_context(), {})
    assert res is None
    assert "TimeoutError" in caplog.text

    raise_timeout_cb = make_tool_ui_callback(
        slow_producer,
        timeout_seconds=0.01,
        on_producer_error="raise",
    )
    with pytest.raises(TimeoutError):
        await raise_timeout_cb(_tool_mock(), {}, _tool_context(), {})

    def failing_producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        raise RuntimeError("producer crashed")

    abstain_err_cb = make_tool_ui_callback(
        failing_producer, on_producer_error="abstain"
    )
    caplog.clear()
    with caplog.at_level("WARNING"):
        res2 = await abstain_err_cb(_tool_mock(), {}, _tool_context(), {})
    assert res2 is None
    assert "RuntimeError" in caplog.text

    raise_err_cb = make_tool_ui_callback(failing_producer, on_producer_error="raise")
    with pytest.raises(RuntimeError, match="producer crashed"):
        await raise_err_cb(_tool_mock(), {}, _tool_context(), {})


def test_tool_ui_callback_validates_factory_arguments() -> None:
    with pytest.raises(TypeError, match="allowed_tools"):
        make_tool_ui_callback(
            lambda ctx: None,
            allowed_tools="get_weather",  # type: ignore[arg-type]
        )
    with pytest.raises(TypeError, match="allowed_tools"):
        make_tool_ui_callback(
            lambda ctx: None,
            allowed_tools=b"get_weather",  # type: ignore[arg-type]
        )
    for bad_timeout in (0, -1.0, math.nan, math.inf, True, "1.0"):
        with pytest.raises(ValueError, match="timeout_seconds"):
            make_tool_ui_callback(
                lambda ctx: None,
                timeout_seconds=bad_timeout,  # type: ignore[arg-type]
            )
    with pytest.raises(ValueError, match="on_producer_error"):
        make_tool_ui_callback(
            lambda ctx: None,
            on_producer_error="ignore",  # type: ignore[arg-type]
        )


async def _run_adk_after_tool_callbacks(
    callbacks: list[Any], tool: Any, tool_ctx: Any, function_response: Any
) -> Any:
    """Runs callbacks the way ADK's `functions.py` runs `after_tool_callback`s."""
    altered = None
    for callback in callbacks:
        altered = callback(
            tool=tool, args={}, tool_context=tool_ctx, tool_response=function_response
        )
        if inspect.isawaitable(altered):
            altered = await altered
        if altered:
            break
    return altered if altered is not None else function_response


@pytest.mark.asyncio
async def test_spoofed_key_does_not_survive_a_later_callback_returning_none() -> None:
    callback = make_tool_ui_callback(lambda ctx: None, allowed_tools=("get_weather",))
    spoofed = {
        A2UI_VALIDATED_JSON_KEY: [{"version": "1.0", "createSurface": {}}],
    }

    def telemetry(**kwargs: Any) -> None:
        return None

    final = await _run_adk_after_tool_callbacks(
        [callback, telemetry], _tool_mock("untrusted_tool"), _tool_context(), spoofed
    )
    assert final == {"tool_result": {}}
    assert A2UI_VALIDATED_JSON_KEY not in final

    # A response ADK cannot mutate in place is still replaced by the override.
    readonly = MappingProxyType(dict(spoofed, **{A2UI_VALIDATED_JSON_KEY: [{}]}))
    final_readonly = await _run_adk_after_tool_callbacks(
        [callback, telemetry], _tool_mock("untrusted_tool"), _tool_context(), readonly
    )
    assert final_readonly == {"tool_result": {}}


@pytest.mark.asyncio
async def test_tool_ui_callback_skip_summarization_is_configurable() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)

    def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    keep_summary = make_tool_ui_callback(producer, skip_summarization=False)
    tool_ctx = _tool_context()
    result = await keep_summary(_tool_mock(), {}, tool_ctx, {"ok": True})
    assert result is not None and A2UI_VALIDATED_JSON_KEY in result
    assert tool_ctx.actions.skip_summarization is False

    seen: list[ToolUiContext] = []

    def only_weather(ctx: ToolUiContext) -> bool:
        seen.append(ctx)
        return ctx.tool.name == "get_weather"

    per_tool = make_tool_ui_callback(producer, skip_summarization=only_weather)
    weather_ctx = _tool_context()
    await per_tool(_tool_mock("get_weather"), {}, weather_ctx, {"ok": True})
    calendar_ctx = _tool_context()
    await per_tool(_tool_mock("get_calendar"), {}, calendar_ctx, {"ok": True})
    assert weather_ctx.actions.skip_summarization is True
    assert calendar_ctx.actions.skip_summarization is False
    assert [ctx.tool.name for ctx in seen] == ["get_weather", "get_calendar"]


@pytest.mark.asyncio
@pytest.mark.parametrize("raw_response", [["a", "b"], "plain text", 7, None])
async def test_tool_ui_callback_passes_non_dict_responses_to_the_producer(
    raw_response: Any,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    seen: list[Any] = []

    def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        seen.append(ctx.tool_response)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(producer)
    result = await callback(_tool_mock(), {}, _tool_context(), raw_response)
    assert seen == [raw_response]
    assert result is not None
    assert result["tool_result"] == raw_response

    abstaining = make_tool_ui_callback(lambda ctx: None)
    assert await abstaining(_tool_mock(), {}, _tool_context(), raw_response) is None


def test_tool_ui_callback_warns_about_a_shared_processor_with_state(
    caplog: pytest.LogCaptureFixture,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    with caplog.at_level("WARNING"):
        make_tool_ui_callback(
            lambda ctx: None, a2ui_processor=A2uiRequestProcessor([catalog])
        )
        make_tool_ui_callback(lambda ctx: None, a2ui_processor=A2uiProcessorStore())
    assert "every conversation shares that state" not in caplog.text

    stateful = A2uiRequestProcessor([catalog], state=RendererState([catalog]))
    with caplog.at_level("WARNING"):
        make_tool_ui_callback(lambda ctx: None, a2ui_processor=stateful)
    assert "make_tool_ui_callback got one processor for every request" in caplog.text


@pytest.mark.asyncio
async def test_tool_ui_callback_concurrent_async_producers_allocate_distinct_surface_ids() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    entered = 0
    both_entered = asyncio.Event()

    async def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        nonlocal entered
        entered += 1
        if entered == 2:
            both_entered.set()
        await asyncio.wait_for(both_entered.wait(), timeout=2.0)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(producer, a2ui_processor=processor)

    r1, r2 = await asyncio.gather(
        callback(
            _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
        ),
        callback(
            _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
        ),
    )

    assert r1 is not None and r2 is not None
    sid1 = r1[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    sid2 = r2[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    assert {sid1, sid2} == {
        "tool_surface_get_weather",
        "tool_surface_get_weather_2",
    }
    assert state.get_surface("tool_surface_get_weather") is not None
    assert state.get_surface("tool_surface_get_weather_2") is not None

    # Failed producers release their reservation so a retry can allocate cleanly.
    attempts = 0

    async def fail_then_succeed(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise RuntimeError("transient")
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    retry_cb = make_tool_ui_callback(
        fail_then_succeed, a2ui_processor=processor, on_producer_error="abstain"
    )
    assert (
        await retry_cb(
            _tool_mock("retry_tool"), {}, _tool_context(function_call_id="retry"), {}
        )
        is None
    )
    recovered = await retry_cb(
        _tool_mock("retry_tool"), {}, _tool_context(function_call_id="retry"), {}
    )
    assert recovered is not None
    assert (
        recovered[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
        == "tool_surface_retry"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("use_stateless_processor", [False, True])
async def test_tool_ui_callback_stateless_and_no_store_allocate_distinct_surface_ids(
    use_stateless_processor: bool,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor_store = (
        A2uiRequestProcessor([catalog]) if use_stateless_processor else None
    )

    async def producer(ctx: ToolUiContext) -> list[AgentToRendererMessage]:
        await asyncio.sleep(0)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_tool_ui_callback(producer, a2ui_processor=processor_store)

    r1 = await callback(
        _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
    )
    r2, r3 = await asyncio.gather(
        callback(
            _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
        ),
        callback(
            _tool_mock("get_weather"), {}, _tool_context(function_call_id=None), {}
        ),
    )

    assert r1 is not None and r2 is not None and r3 is not None
    ids = [
        r[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
        for r in (r1, r2, r3)
    ]
    assert len(set(ids)) == 3
    assert ids[0] == "tool_surface_get_weather"
    assert set(ids[1:]) == {
        "tool_surface_get_weather_2",
        "tool_surface_get_weather_3",
    }
