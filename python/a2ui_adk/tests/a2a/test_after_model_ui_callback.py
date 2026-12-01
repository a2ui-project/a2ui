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

"""Tests for `a2ui.adk.a2a.make_after_model_ui_callback`."""

from __future__ import annotations

import asyncio
import math
from typing import Any
from unittest.mock import MagicMock, patch

from a2a import types as a2a_types
from google.adk.a2a.converters import part_converter as adk_part_converter
from google.adk.models.llm_response import LlmResponse
from google.genai import types as genai_types
import pytest

from a2ui.a2a import create_a2ui_part, create_a2ui_parts, get_a2ui_messages
from a2ui.adk import A2uiProcessorStore
from a2ui.adk.a2a import (
    A2uiEventConverter,
    AfterModelUiContext,
    make_after_model_ui_callback,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.core.schema.v1_0 import (
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
)
from a2ui.inference_formats.direct_json import DirectJsonFormatFactory
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState

from ..a2a_test_helpers import is_text_part, part_text


def _callback_context(
    session_id: str = "sess-1",
    *,
    invocation_id: str | None = "inv-1",
) -> MagicMock:
    ctx = MagicMock()
    ctx.session.id = session_id
    ctx.invocation_id = invocation_id
    return ctx


def _valid_v1_messages(
    surface_id: str, catalog_id: str, text: str = "Summary card"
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
async def test_after_model_callback_appends_a2ui_parts_and_roundtrips_via_event_converter() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    store = A2uiProcessorStore()
    store.set("sess-1", processor)

    seen_contexts: list[AfterModelUiContext] = []

    async def producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        seen_contexts.append(ctx)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_after_model_ui_callback(producer, a2ui_processor=store)

    original_parts = [genai_types.Part(text="Here is your flight summary.")]
    llm_response = LlmResponse(
        content=genai_types.Content(role="model", parts=list(original_parts)),
        partial=False,
    )
    cb_ctx = _callback_context("sess-1", invocation_id="inv/42")

    updated = await callback(cb_ctx, llm_response)

    assert updated is not None
    assert updated is not llm_response
    # Original response and its parts list were not mutated.
    assert llm_response.content is not None
    assert llm_response.content.parts == original_parts

    assert updated.content is not None
    assert updated.content.parts is not None
    assert len(updated.content.parts) == 3
    assert updated.content.parts[0].text == "Here is your flight summary."
    assert state.get_surface("model_surface_inv_42") is not None

    assert len(seen_contexts) == 1
    assert seen_contexts[0].text == "Here is your flight summary."
    assert seen_contexts[0].surface_id == "model_surface_inv_42"
    assert seen_contexts[0].active_catalogs == (catalog,)

    # Round-trip through A2uiEventConverter (both default streaming Express and non-streaming).
    event_converter = A2uiEventConverter(a2ui_processor=store.get)
    inv_ctx = MagicMock()
    inv_ctx.invocation_id = "inv/42"
    inv_ctx.session.id = "sess-1"
    inv_ctx.session.state = {}
    event = MagicMock(partial=False, branch=None, author="agent")

    converted: list[a2a_types.Part] = []
    with patch(
        "google.adk.a2a.converters.event_converter.convert_event_to_a2a_events"
    ) as mock_base:
        mock_base.side_effect = lambda *args: (
            [converted.extend(args[4](p)) for p in updated.content.parts or ()] and []
        )
        event_converter(event, inv_ctx)

    assert len(converted) == 3
    assert is_text_part(converted[0])
    assert part_text(converted[0]) == "Here is your flight summary."
    a2ui_messages = get_a2ui_messages(converted[1:])
    assert len(a2ui_messages) == 2
    assert a2ui_messages[0]["createSurface"]["surfaceId"] == "model_surface_inv_42"
    assert a2ui_messages[1]["updateComponents"]["components"][0]["text"] == (
        "Summary card"
    )


@pytest.mark.asyncio
async def test_after_model_callback_filters_thought_parts_and_concatenates_text() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])
    seen_texts: list[str] = []

    def producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        seen_texts.append(ctx.text)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_after_model_ui_callback(producer, a2ui_processor=processor)

    # Thought part contains delimited A2UI, which must NOT trigger has_format_content.
    llm_response = LlmResponse(
        content=genai_types.Content(
            role="model",
            parts=[
                genai_types.Part(text="<a2ui>draft</a2ui>", thought=True),
                genai_types.Part(text="Hello "),
                genai_types.Part(
                    inline_data=genai_types.Blob(mime_type="image/png", data=b"png")
                ),
                genai_types.Part(text="world."),
            ],
        )
    )
    updated = await callback(_callback_context(), llm_response)

    assert seen_texts == ["Hello world."]
    assert updated is not None
    assert updated.content is not None
    assert updated.content.parts is not None
    assert len(updated.content.parts) == 6
    assert updated.content.parts[0].thought is True
    assert updated.content.parts[2].inline_data is not None


@pytest.mark.asyncio
async def test_after_model_callback_skips_partial_error_empty_and_thought_only() -> (
    None
):
    called = False

    def producer(ctx: AfterModelUiContext) -> None:
        nonlocal called
        called = True
        return None

    callback = make_after_model_ui_callback(producer)

    responses = [
        LlmResponse(
            content=genai_types.Content(
                role="model", parts=[genai_types.Part(text="chunk")]
            ),
            partial=True,
        ),
        LlmResponse(
            content=genai_types.Content(
                role="model", parts=[genai_types.Part(text="err")]
            ),
            error_code="SAFETY",
        ),
        LlmResponse(content=None),
        LlmResponse(content=genai_types.Content(role="model", parts=[])),
        LlmResponse(
            content=genai_types.Content(
                role="model", parts=[genai_types.Part(text="   ")]
            )
        ),
        LlmResponse(
            content=genai_types.Content(
                role="model",
                parts=[genai_types.Part(text="internal reasoning", thought=True)],
            )
        ),
    ]

    for resp in responses:
        assert await callback(_callback_context(), resp) is None
    assert called is False


@pytest.mark.asyncio
async def test_after_model_callback_skips_function_call_existing_a2ui_and_delimited_text() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    express_processor = A2uiRequestProcessor([catalog])
    json_processor = A2uiRequestProcessor(
        [catalog], format_factory=DirectJsonFormatFactory()
    )

    called = False

    def producer(ctx: AfterModelUiContext) -> None:
        nonlocal called
        called = True
        return None

    # 1. Response with function_call part
    callback = make_after_model_ui_callback(producer, a2ui_processor=express_processor)
    fc_response = LlmResponse(
        content=genai_types.Content(
            role="model",
            parts=[
                genai_types.Part(text="Checking weather..."),
                genai_types.Part(
                    function_call=genai_types.FunctionCall(
                        name="get_weather", args={"city": "Seattle"}
                    )
                ),
            ],
        )
    )
    assert await callback(_callback_context(), fc_response) is None

    # 2. Response already carrying A2UI inline_data part
    a2ui_part = adk_part_converter.convert_a2a_part_to_genai_part(
        create_a2ui_part(
            {
                "version": "1.0",
                "createSurface": {"surfaceId": "s1", "catalogId": catalog.catalog_id},
            },
            version=ProtocolVersion.V1_0,
        )
    )
    assert a2ui_part is not None
    existing_a2ui_response = LlmResponse(
        content=genai_types.Content(
            role="model",
            parts=[genai_types.Part(text="Here is the UI."), a2ui_part],
        )
    )
    assert await callback(_callback_context(), existing_a2ui_response) is None

    # 3. Response carrying delimited Express A2UI text
    delimited_express = LlmResponse(
        content=genai_types.Content(
            role="model",
            parts=[
                genai_types.Part(
                    text=(
                        'Here you go:\n<a2ui>\nsurface("main")\nroot ='
                        ' Text("Hi")\n</a2ui>'
                    )
                )
            ],
        )
    )
    assert await callback(_callback_context(), delimited_express) is None

    # 4. Response carrying delimited Direct JSON A2UI text
    json_callback = make_after_model_ui_callback(
        producer, a2ui_processor=json_processor
    )
    delimited_json = LlmResponse(
        content=genai_types.Content(
            role="model",
            parts=[
                genai_types.Part(
                    text='UI:\n<a2ui-json>[{"version": "1.0"}]</a2ui-json>'
                )
            ],
        )
    )
    assert await json_callback(_callback_context(), delimited_json) is None
    assert called is False


@pytest.mark.asyncio
async def test_after_model_callback_skips_when_processor_store_returns_none() -> None:
    called = False

    def producer(ctx: AfterModelUiContext) -> None:
        nonlocal called
        called = True
        return None

    store = A2uiProcessorStore()
    callback = make_after_model_ui_callback(producer, a2ui_processor=store)
    resp = LlmResponse(
        content=genai_types.Content(role="model", parts=[genai_types.Part(text="Hi")])
    )

    assert await callback(_callback_context("missing-session"), resp) is None
    assert called is False


@pytest.mark.asyncio
async def test_after_model_callback_validates_stateless_and_rolls_back_stateful(
    caplog: pytest.LogCaptureFixture,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Some prose")]
        )
    )

    # Stateless processor rejects invalid payload via validate_payload.
    stateless_processor = A2uiRequestProcessor([catalog])
    stateless_cb = make_after_model_ui_callback(
        lambda ctx: _dangling_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=stateless_processor,
    )
    with caplog.at_level("WARNING"):
        assert await stateless_cb(_callback_context(), resp) is None
    assert "Rejected invalid A2UI payload" in caplog.text

    # Stateful processor rolls back RendererState on topology failure.
    state = RendererState([catalog])
    stateful_processor = A2uiRequestProcessor([catalog], state=state)
    stateful_cb = make_after_model_ui_callback(
        lambda ctx: _dangling_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=stateful_processor,
    )
    caplog.clear()
    with caplog.at_level("WARNING"):
        assert (
            await stateful_cb(_callback_context(invocation_id="bad_turn"), resp) is None
        )
    assert state.get_surface("model_surface_bad_turn") is None
    assert "Rejected invalid A2UI payload" in caplog.text


@pytest.mark.asyncio
async def test_after_model_callback_surface_id_fallback_and_collision_handling() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    callback = make_after_model_ui_callback(
        lambda ctx: _valid_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=processor,
    )
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Answer")]
        )
    )

    u1 = await callback(_callback_context(invocation_id=None), resp)
    u2 = await callback(_callback_context(invocation_id="   "), resp)

    assert u1 is not None and u2 is not None
    assert state.get_surface("model_surface_turn") is not None
    assert state.get_surface("model_surface_turn_2") is not None


@pytest.mark.asyncio
async def test_after_model_callback_works_without_processor_store() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    seen: list[Any] = []

    def producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        seen.append((ctx.active_catalogs, ctx.surface_id))
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_after_model_ui_callback(producer, surface_id_prefix="prose")
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Plain prose")]
        )
    )
    updated = await callback(_callback_context(invocation_id="t1"), resp)

    assert seen == [(None, "prose_t1")]
    assert updated is not None
    assert updated.content is not None
    assert updated.content.parts is not None
    assert len(updated.content.parts) == 3
    a2a_parts = [
        adk_part_converter.convert_genai_part_to_a2a_part(p)
        for p in updated.content.parts[1:]
    ]
    assert len(
        create_a2ui_parts(_valid_v1_messages("prose_t1", catalog.catalog_id))
    ) == (len([p for p in a2a_parts if p is not None]))


@pytest.mark.asyncio
async def test_after_model_callback_timeout_and_error_policies(
    caplog: pytest.LogCaptureFixture,
) -> None:
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Plain prose")]
        )
    )

    async def slow_producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        await asyncio.sleep(0.2)
        return []

    abstain_timeout_cb = make_after_model_ui_callback(
        slow_producer, timeout_seconds=0.01, on_producer_error="abstain"
    )
    with caplog.at_level("WARNING"):
        assert await abstain_timeout_cb(_callback_context(), resp) is None
    assert "TimeoutError" in caplog.text

    raise_timeout_cb = make_after_model_ui_callback(
        slow_producer, timeout_seconds=0.01, on_producer_error="raise"
    )
    with pytest.raises(TimeoutError):
        await raise_timeout_cb(_callback_context(), resp)

    def failing_producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        raise RuntimeError("prose producer crashed")

    abstain_err_cb = make_after_model_ui_callback(
        failing_producer, on_producer_error="abstain"
    )
    caplog.clear()
    with caplog.at_level("WARNING"):
        assert await abstain_err_cb(_callback_context(), resp) is None
    assert "RuntimeError" in caplog.text

    raise_err_cb = make_after_model_ui_callback(
        failing_producer, on_producer_error="raise"
    )
    with pytest.raises(RuntimeError, match="prose producer crashed"):
        await raise_err_cb(_callback_context(), resp)


def test_after_model_callback_validates_factory_arguments() -> None:
    for bad_timeout in (0, -0.5, math.nan, math.inf, False, "1.0"):
        with pytest.raises(ValueError, match="timeout_seconds"):
            make_after_model_ui_callback(
                lambda ctx: None,
                timeout_seconds=bad_timeout,  # type: ignore[arg-type]
            )
    with pytest.raises(ValueError, match="on_producer_error"):
        make_after_model_ui_callback(
            lambda ctx: None,
            on_producer_error="ignore",  # type: ignore[arg-type]
        )


def test_after_model_callback_warns_about_a_shared_processor_with_state(
    caplog: pytest.LogCaptureFixture,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    with caplog.at_level("WARNING"):
        make_after_model_ui_callback(
            lambda ctx: None, a2ui_processor=A2uiRequestProcessor([catalog])
        )
        make_after_model_ui_callback(
            lambda ctx: None, a2ui_processor=A2uiProcessorStore()
        )
    assert "every conversation shares that state" not in caplog.text

    stateful = A2uiRequestProcessor([catalog], state=RendererState([catalog]))
    with caplog.at_level("WARNING"):
        make_after_model_ui_callback(lambda ctx: None, a2ui_processor=stateful)
    assert (
        "make_after_model_ui_callback got one processor for every request"
        in caplog.text
    )


@pytest.mark.asyncio
async def test_after_model_callback_concurrent_async_producers_allocate_distinct_surface_ids() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    entered = 0
    both_entered = asyncio.Event()
    seen_ids: list[str] = []

    async def producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        nonlocal entered
        seen_ids.append(ctx.surface_id)
        entered += 1
        if entered == 2:
            both_entered.set()
        await asyncio.wait_for(both_entered.wait(), timeout=2.0)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_after_model_ui_callback(producer, a2ui_processor=processor)
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Parallel branch output")]
        )
    )

    u1, u2 = await asyncio.gather(
        callback(_callback_context(invocation_id="shared-inv"), resp),
        callback(_callback_context(invocation_id="shared-inv"), resp),
    )

    assert u1 is not None and u2 is not None
    assert set(seen_ids) == {
        "model_surface_shared_inv",
        "model_surface_shared_inv_2",
    }
    assert state.get_surface("model_surface_shared_inv") is not None
    assert state.get_surface("model_surface_shared_inv_2") is not None

    # Failed producers release their reservation so a later turn can use the ID.
    attempts = 0
    retry_ids: list[str] = []

    async def fail_then_succeed(
        ctx: AfterModelUiContext,
    ) -> list[AgentToRendererMessage]:
        nonlocal attempts
        attempts += 1
        retry_ids.append(ctx.surface_id)
        if attempts == 1:
            raise RuntimeError("transient")
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    retry_cb = make_after_model_ui_callback(
        fail_then_succeed, a2ui_processor=processor, on_producer_error="abstain"
    )
    assert await retry_cb(_callback_context(invocation_id="retry"), resp) is None
    assert await retry_cb(_callback_context(invocation_id="retry"), resp) is not None
    assert retry_ids == ["model_surface_retry", "model_surface_retry"]


@pytest.mark.asyncio
@pytest.mark.parametrize("use_stateless_processor", [False, True])
async def test_after_model_callback_stateless_and_no_store_allocate_distinct_surface_ids(
    use_stateless_processor: bool,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor_store = (
        A2uiRequestProcessor([catalog]) if use_stateless_processor else None
    )
    seen_ids: list[str] = []

    async def producer(ctx: AfterModelUiContext) -> list[AgentToRendererMessage]:
        seen_ids.append(ctx.surface_id)
        await asyncio.sleep(0)
        return _valid_v1_messages(ctx.surface_id, catalog.catalog_id)

    callback = make_after_model_ui_callback(producer, a2ui_processor=processor_store)
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Repeated response")]
        )
    )

    u1 = await callback(_callback_context(invocation_id="same"), resp)
    u2, u3 = await asyncio.gather(
        callback(_callback_context(invocation_id="same"), resp),
        callback(_callback_context(invocation_id="same"), resp),
    )

    assert u1 is not None and u2 is not None and u3 is not None
    assert len(set(seen_ids)) == 3
    assert seen_ids[0] == "model_surface_same"
    assert set(seen_ids[1:]) == {
        "model_surface_same_2",
        "model_surface_same_3",
    }


@pytest.mark.asyncio
async def test_after_model_callback_does_not_commit_state_when_part_conversion_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    monkeypatch.setattr(
        "a2ui.adk.a2a.after_model_ui_callback._messages_to_genai_parts",
        lambda _messages: [],
    )
    callback = make_after_model_ui_callback(
        lambda ctx: _valid_v1_messages(ctx.surface_id, catalog.catalog_id),
        a2ui_processor=processor,
    )
    resp = LlmResponse(
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Prose")]
        )
    )
    assert await callback(_callback_context(invocation_id="empty_conv"), resp) is None
    assert state.surface_ids == []


def test_after_model_callback_warns_when_processor_is_none(
    caplog: pytest.LogCaptureFixture,
) -> None:
    with caplog.at_level("WARNING"):
        make_after_model_ui_callback(lambda ctx: None)
    assert "a2ui_processor=None" in caplog.text
