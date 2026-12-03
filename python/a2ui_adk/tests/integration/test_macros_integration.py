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

"""End-to-end ADK + A2A integration tests for multi-catalog macros, async retries, streaming, and RPC."""

from __future__ import annotations

import asyncio
from typing import Any, Literal
from unittest.mock import MagicMock

from a2a.server.agent_execution import RequestContext
from a2a.server.events.event_queue import EventQueue
from a2a.types import Message, TaskStatusUpdateEvent

try:
    from a2a.types import MessageSendParams
except ImportError:  # a2a-sdk 1.x
    MessageSendParams = None  # type: ignore[misc,assignment]
from google.adk.a2a.executor.a2a_agent_executor import A2aAgentExecutor
from google.adk.a2a.executor.config import A2aAgentExecutorConfig
from google.adk.agents.invocation_context import InvocationContext
from google.adk.agents.llm_agent import LlmAgent
from google.adk.events.event import Event
from google.adk.runners import InMemoryRunner
from google.genai import types as genai_types
import pytest

from a2ui.a2a import create_a2ui_part, get_a2ui_messages, is_a2ui_part
from a2ui.adk import (
    A2uiEventConverter,
    A2uiInstruction,
    A2uiPartConverter,
    SendA2uiToClientToolset,
    a2ui_rpc_callback,
)
from a2ui.builder import v0_9 as builder_v0_9
from a2ui.builder import v1_0 as builder_v1_0
from a2ui.catalog_transformers import (
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.constants import A2UI_TOOL_ERROR_KEY, A2UI_TOOL_NAME, A2UI_VALIDATED_JSON_KEY
from a2ui.core import (
    AgentFunction,
    Catalog,
    MessageProcessor,
    MessageProcessorOptions,
    RELAXED_VALIDATION,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion, v1_0 as schema_v1_0
from a2ui.inference_formats import DirectJsonFormatFactory
from a2ui.processor import A2uiGenerator, A2uiRequestProcessor, CatalogConfig
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import RendererState

from ..a2a_test_helpers import (
    IS_A2A_V1,
    data_part_dict,
    make_text_part,
    part_text,
    user_role,
)
from .scripted_llm import ScriptedLlm, make_function_call_response, make_text_response

_APP = "macro_integration_app"
_USER = "macro_integration_user"
_MUSIC_CATALOG_ID = "https://example.com/catalogs/music/v1/catalog.json"
_PAYLOAD_ARG = SendA2uiToClientToolset._SendA2uiJsonToClientTool.A2UI_PAYLOAD_ARG_NAME


def _make_music_catalog(
    *, agent_functions: list[AgentFunction] | None = None
) -> Catalog:
    schema: dict[str, Any] = {
        "catalogId": _MUSIC_CATALOG_ID,
        "protocolVersion": "1.0",
        "components": {
            "VinylCover": {
                "type": "object",
                "properties": {
                    "component": {"const": "VinylCover"},
                    "album": {"type": "string"},
                },
                "required": ["component", "album"],
                "additionalProperties": False,
            },
        },
        "functions": {},
    }
    cat = Catalog.from_json(schema, protocol_version=ProtocolVersion.V1_0)
    if agent_functions:
        return cat.copy_with(agent_functions=agent_functions)
    return cat


class _VinylCover(builder_v1_0.ComponentBuilderNode, catalog_id=_MUSIC_CATALOG_ID):
    component: Literal["VinylCover"] = "VinylCover"
    album: str


def _v10_caps(*catalog_ids: str) -> schema_v1_0.A2uiRendererCapabilities:
    return schema_v1_0.A2uiRendererCapabilities(
        v1_0=schema_v1_0.V10Capabilities(supported_catalog_ids=list(catalog_ids))
    )


def _make_a2a_request_context(
    parts: list[Any], *, message_id: str = "msg-1"
) -> RequestContext:
    message = Message(
        message_id=message_id,
        role=user_role(),
        parts=parts,
    )
    if MessageSendParams is not None:
        return RequestContext(request=MessageSendParams(message=message))
    from a2a.server.context import ServerCallContext
    from a2a.types import SendMessageRequest

    return RequestContext(
        call_context=ServerCallContext(),
        request=SendMessageRequest(message=message),
    )


async def _drain_queue(event_queue: EventQueue) -> list[Any]:
    events: list[Any] = []
    while not event_queue.queue.empty():
        if IS_A2A_V1:
            events.append(await event_queue.dequeue_event())
        else:
            events.append(await event_queue.dequeue_event(no_wait=True))
    return events


@pytest.mark.asyncio
async def test_adk_toolset_async_macro_hiding_mode_and_self_correction_retry():
    """SendA2uiToClientToolset executes async def macros in hiding mode and surfaces on_error='raise' for LLM self-correction."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    async def AlbumCard(album: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        if album == "INVALID":
            raise ValueError("Album cannot be INVALID")
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=album),
                    _VinylCover(album=album),
                ]
            )
        )

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([AlbumCard]),
        ],
    )
    processor = generator.create_processor(
        _v10_caps(basic.catalog_id, music.catalog_id)
    )
    toolset = SendA2uiToClientToolset(a2ui_enabled=True, a2ui_processor=processor)

    # First call triggers async macro ValueError -> returned as tool error for LLM retry;
    # second call succeeds and returns lowered multi-catalog primitives.
    llm = ScriptedLlm(
        responses=[
            make_function_call_response(
                A2UI_TOOL_NAME,
                {_PAYLOAD_ARG: 'surface("s1")\nroot = AlbumCard("INVALID")'},
            ),
            make_function_call_response(
                A2UI_TOOL_NAME,
                {_PAYLOAD_ARG: 'surface("s1")\nroot = AlbumCard("Kind of Blue")'},
            ),
        ]
    )
    agent = LlmAgent(
        name="music_agent",
        model=llm,
        instruction="Build album cards using the available A2UI tool.",
        tools=[toolset],
    )
    runner = InMemoryRunner(agent=agent, app_name=_APP)
    executor = A2aAgentExecutor(
        runner=runner,
        config=A2aAgentExecutorConfig(
            event_converter=A2uiEventConverter(a2ui_processor=processor)
        ),
    )

    queue = EventQueue()
    await executor.execute(
        _make_a2a_request_context([make_text_part("Show Kind of Blue")]), queue
    )
    events = await _drain_queue(queue)

    # LLM was invoked twice (initial failure + self-corrected retry) and received compacted macro prompt
    assert len(llm.requests) == 2
    sys_inst = str(llm.requests[0].config.system_instruction)
    assert "AlbumCard(" in sys_inst
    assert "VinylCover(" not in sys_inst

    # Verify the second LLM request received the tool error response for self-correction
    retry_tool_errors = [
        part.function_response.response[A2UI_TOOL_ERROR_KEY]
        for content in llm.requests[1].contents
        for part in content.parts or []
        if part.function_response
        and part.function_response.name == A2UI_TOOL_NAME
        and part.function_response.response
        and A2UI_TOOL_ERROR_KEY in part.function_response.response
    ]
    assert len(retry_tool_errors) == 1
    assert "Album cannot be INVALID" in str(retry_tool_errors[0])

    # Delivered A2A DataParts contain lowered Card/Column/Text/VinylCover (no AlbumCard!)
    a2ui_messages: list[dict[str, Any]] = []
    for ev in events:
        if isinstance(ev, TaskStatusUpdateEvent) and ev.status.message:
            for part in ev.status.message.parts:
                if is_a2ui_part(part):
                    a2ui_messages.append(data_part_dict(part))
    assert a2ui_messages
    delivered_comps = [
        comp
        for msg in a2ui_messages
        for body in msg.values()
        if isinstance(body, dict)
        for comp in body.get("components", [])
    ]
    assert not any(c.get("component") == "AlbumCard" for c in delivered_comps)
    assert any(
        c.get("component") == "VinylCover" and c.get("album") == "Kind of Blue"
        for c in delivered_comps
    )
    assert any(
        c.get("component") == "Text" and c.get("text") == "Kind of Blue"
        for c in delivered_comps
    )

    mp = MessageProcessor(
        [basic, music],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(a2ui_messages)


@pytest.mark.asyncio
async def test_adk_text_based_converters_support_pruning_and_reject_async_macros():
    """CatalogConfig pruning stays sync in ADK converters; processor pipelines stream plain text and raise RuntimeError on text-based A2UI."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    # 1. CatalogConfig pruning (pipeline is None) works end-to-end across A2uiInstruction,
    # A2uiPartConverter, and streaming A2uiEventConverter.
    pruned_cfg = CatalogConfig(
        basic,
        transformers=[ComponentPruningTransformer(["Column", "Text"])],
    )
    pruned_gen = A2uiGenerator(catalogs=[pruned_cfg])
    state = RendererState([pruned_cfg.transformed_catalog])
    pruned_proc = pruned_gen.create_processor(_v10_caps(basic.catalog_id), state=state)
    assert pruned_proc.pipeline is None
    inst = A2uiInstruction("You show metrics.", a2ui_processor=pruned_proc)
    llm = ScriptedLlm(
        responses=[
            make_text_response(
                'Here is the metric:\n<a2ui>\nsurface("dash")\n'
                'metric = Text("Latency: 12ms")\n'
                "root = Column([metric])\n</a2ui>"
            )
        ]
    )
    agent = LlmAgent(name="metric_agent", model=llm, instruction=inst)
    runner = InMemoryRunner(agent=agent, app_name=_APP)
    session = await runner.session_service.create_session(app_name=_APP, user_id=_USER)
    adk_events: list[Event] = []
    async for ev in runner.run_async(
        user_id=_USER,
        session_id=session.id,
        new_message=genai_types.Content(
            role="user", parts=[genai_types.Part(text="Show latency")]
        ),
    ):
        adk_events.append(ev)

    sys_inst = str(llm.requests[0].config.system_instruction)
    assert "Column(" in sys_inst
    assert "Card(" not in sys_inst

    converter = A2uiPartConverter(pruned_proc)
    text_parts = [
        part
        for ev in adk_events
        if ev.content and ev.content.parts
        for part in ev.content.parts
        if part.text
    ]
    assert len(text_parts) == 1
    a2a_parts = converter.convert(text_parts[0])
    turn1_msgs = get_a2ui_messages(a2a_parts)
    assert turn1_msgs
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    )
    mp.process_messages(turn1_msgs)
    assert "dash" in state.surface_ids

    # Streaming A2uiEventConverter updates existing "dash" surface in Turn 2
    event_converter = A2uiEventConverter(a2ui_processor=lambda _ctx: pruned_proc)
    inv_ctx = InvocationContext(
        invocation_id="inv-stream-2",
        agent=agent,
        session=session,
        session_service=runner.session_service,
    )

    chunks = [
        "Updating: ",
        '<a2ui>\nsurface("dash")\n',
        'metric = Text("Latency: 9ms")\n',
        "</a2ui>",
    ]
    streamed_msgs: list[dict[str, Any]] = []
    for chunk in chunks:
        partial_ev = Event(
            author="metric_agent",
            partial=True,
            content=genai_types.Content(
                role="model", parts=[genai_types.Part(text=chunk)]
            ),
        )
        for a2a_ev in event_converter(
            partial_ev, inv_ctx, task_id="task-1", context_id="ctx-1"
        ):
            if isinstance(a2a_ev, TaskStatusUpdateEvent) and a2a_ev.status.message:
                streamed_msgs.extend(get_a2ui_messages(a2a_ev.status.message.parts))

    final_ev = Event(
        author="metric_agent",
        partial=False,
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="".join(chunks))]
        ),
    )
    for a2a_ev in event_converter(
        final_ev, inv_ctx, task_id="task-1", context_id="ctx-1"
    ):
        if isinstance(a2a_ev, TaskStatusUpdateEvent) and a2a_ev.status.message:
            streamed_msgs.extend(get_a2ui_messages(a2a_ev.status.message.parts))

    assert streamed_msgs
    assert not any("createSurface" in m for m in streamed_msgs)
    mp.process_messages(streamed_msgs)
    surface = mp.model.get_surface("dash")
    assert surface is not None
    surface.components_model.validate_components_update([], config=STRICT_VALIDATION)

    # 2. Macro-configured processor: A2uiEventConverter streams plain text cleanly (e.g.
    # alongside SendA2uiToClientToolset), while synchronous text-based <a2ui> conversion
    # raises RuntimeError directing callers to async APIs / SendA2uiToClientToolset.
    @macro
    def MetricTile(label: str, value: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(text=label),
                    builder_v1_0.Text(text=value),
                ]
            )
        )

    macro_proc = A2uiGenerator(
        catalogs=[CatalogConfig(basic)],
        transformers=[MacroExpander([MetricTile])],
    ).create_processor(_v10_caps(basic.catalog_id))

    macro_event_converter = A2uiEventConverter(a2ui_processor=macro_proc)
    partial_plain_ev = Event(
        author="metric_agent",
        partial=True,
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Checking metrics...")]
        ),
    )
    plain_a2a_events = macro_event_converter(
        partial_plain_ev, inv_ctx, task_id="task-2", context_id="ctx-2"
    )
    assert plain_a2a_events
    assert macro_event_converter._streams == {}
    emitted_texts = [
        part_text(p)
        for ev in plain_a2a_events
        if isinstance(ev, TaskStatusUpdateEvent) and ev.status.message
        for p in ev.status.message.parts
    ]
    assert "Checking metrics..." in emitted_texts

    final_plain_ev = Event(
        author="metric_agent",
        partial=False,
        content=genai_types.Content(
            role="model", parts=[genai_types.Part(text="Checking metrics... Done.")]
        ),
    )
    final_plain_events = macro_event_converter(
        final_plain_ev, inv_ctx, task_id="task-2", context_id="ctx-2"
    )
    assert final_plain_events
    assert macro_event_converter._streams == {}

    # A2uiEventConverter raises RuntimeError when an <a2ui> text event arrives on a macro processor
    a2ui_text_ev = Event(
        author="metric_agent",
        partial=False,
        content=genai_types.Content(
            role="model",
            parts=[
                genai_types.Part(
                    text=(
                        '<a2ui>\nsurface("dash")\nroot = MetricTile("Latency",'
                        ' "12ms")\n</a2ui>'
                    )
                )
            ],
        ),
    )
    with pytest.raises(RuntimeError, match="SendA2uiToClientToolset"):
        macro_event_converter(
            a2ui_text_ev, inv_ctx, task_id="task-3", context_id="ctx-3"
        )

    # Generic non-A2UI tool FunctionResponse returning <a2ui> in response["result"]
    generic_tool_part = genai_types.Part(
        function_response=genai_types.FunctionResponse(
            name="custom_tool",
            response={
                "result": (
                    '<a2ui>\nsurface("tool_surf")\n'
                    'root = Column([Text("From tool")])\n</a2ui>'
                )
            },
        )
    )
    pruned_tool_parts = converter.convert(generic_tool_part)
    assert any(
        c.get("component") == "Text" and c.get("text") == "From tool"
        for msg in get_a2ui_messages(pruned_tool_parts)
        for body in msg.values()
        if isinstance(body, dict)
        for c in body.get("components", [])
    )

    macro_part_converter = A2uiPartConverter(macro_proc)
    with pytest.raises(RuntimeError, match="SendA2uiToClientToolset"):
        macro_part_converter.convert(generic_tool_part)

    # Processor-level catalog-only pipeline also rejects sync text conversion under Option B.
    pipeline_pruned_proc = A2uiGenerator(
        catalogs=[CatalogConfig(basic)],
        transformers=[ComponentPruningTransformer(["Column", "Text"])],
    ).create_processor(_v10_caps(basic.catalog_id))
    assert pipeline_pruned_proc.pipeline is not None
    with pytest.raises(RuntimeError, match="CatalogConfig"):
        A2uiPartConverter(pipeline_pruned_proc).convert(generic_tool_part)
    with pytest.raises(RuntimeError, match="SendA2uiToClientToolset"):
        macro_part_converter.convert(
            genai_types.Part(
                text=(
                    '<a2ui>\nsurface("dash")\nroot = MetricTile("Latency",'
                    ' "12ms")\n</a2ui>'
                )
            )
        )


@pytest.mark.asyncio
async def test_adk_rpc_callback_uses_active_transport_catalogs_under_exclusive_macro_hiding():
    """a2ui_rpc_callback answers callAgentFunction using active_catalogs even when macros hide all base components/functions."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    async def _lookup_album(args: dict[str, Any]) -> str:
        return f"Album #{args['id']}: Kind of Blue"

    music = _make_music_catalog(
        agent_functions=[
            AgentFunction(
                "lookupAlbum",
                handler=_lookup_album,
                return_type="string",
                schema={
                    "type": "object",
                    "properties": {"id": {"type": "string"}},
                    "required": ["id"],
                    "additionalProperties": False,
                },
            )
        ]
    )

    @macro
    def AlbumCard(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([AlbumCard]),
        ],
    )
    processor = generator.create_processor(
        _v10_caps(basic.catalog_id, music.catalog_id)
    )
    # Inference catalogs contain ONLY the macro catalog, while active_catalogs retain music + lookupAlbum
    assert [c.catalog_id for c in processor.inference_catalogs] == ["macros"]

    llm = ScriptedLlm(responses=[make_text_response("LLM should not run for RPC")])
    agent = LlmAgent(
        name="rpc_macro_agent",
        model=llm,
        instruction=A2uiInstruction("Music agent.", a2ui_processor=processor),
        before_agent_callback=a2ui_rpc_callback(
            catalogs=lambda _ctx: processor.active_catalogs
        ),
    )
    runner = InMemoryRunner(agent=agent, app_name=_APP)
    executor = A2aAgentExecutor(
        runner=runner,
        config=A2aAgentExecutorConfig(
            event_converter=A2uiEventConverter(a2ui_processor=processor)
        ),
    )

    call_msg = {
        "version": "1.0",
        "callAgentFunction": {
            "surfaceId": "s1",
            "functionCallId": "fc-1",
            "callFunction": {
                "@call": "lookupAlbum",
                "catalogId": _MUSIC_CATALOG_ID,
                "args": {"id": "42"},
            },
        },
    }
    queue = EventQueue()
    await executor.execute(
        _make_a2a_request_context([create_a2ui_part(call_msg)]), queue
    )
    events = await _drain_queue(queue)

    # RPC answered deterministically without calling the LLM
    assert len(llm.requests) == 0
    replies = [
        msg
        for ev in events
        if isinstance(ev, TaskStatusUpdateEvent) and ev.status.message
        for msg in get_a2ui_messages(ev.status.message.parts)
        if "agentFunctionResponse" in msg
    ]
    assert len(replies) == 1
    assert replies[0]["agentFunctionResponse"]["functionCallId"] == "fc-1"
    assert replies[0]["agentFunctionResponse"]["value"] == "Album #42: Kind of Blue"


@pytest.mark.asyncio
async def test_adk_toolset_bound_state_multi_turn_rollback_and_concurrent_calls():
    """Bound RendererState with async macros supports multi-turn updates, rollback on failure, and concurrent tool calls without undo-log corruption."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    slow_started = asyncio.Event()
    release_slow = asyncio.Event()

    @macro
    async def AsyncPanel(title: str) -> builder_v1_0.Card:
        if title == "FAIL_FAST":
            raise ValueError("fast macro error")
        if title == "SLOW_FAIL":
            slow_started.set()
            await release_slow.wait()
            raise ValueError("slow macro error")
        await asyncio.sleep(0)
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    state = RendererState([basic])
    proc = A2uiRequestProcessor(
        catalogs=[basic],
        state=state,
        transformers=[MacroExpander([AsyncPanel])],
    )
    tool = SendA2uiToClientToolset._SendA2uiJsonToClientTool(proc)

    def _ctx() -> Any:
        ctx = MagicMock()
        ctx.state = {}
        ctx.actions = MagicMock(skip_summarization=False)
        return ctx

    # 1. Turn 1 creates "s1"
    ctx1 = _ctx()
    res1 = await tool.run_async(
        args={
            _PAYLOAD_ARG: (
                'surface("s1")\npanel = AsyncPanel("V1")\nroot = Column([panel])'
            )
        },
        tool_context=ctx1,
    )
    assert A2UI_VALIDATED_JSON_KEY in res1
    assert ctx1.actions.skip_summarization is True
    assert "s1" in state.surface_ids

    # 2. Turn 2 fails macro -> rolls back cleanly without harming "s1"
    ctx2 = _ctx()
    res2 = await tool.run_async(
        args={_PAYLOAD_ARG: 'surface("s_bad")\nroot = AsyncPanel("FAIL_FAST")'},
        tool_context=ctx2,
    )
    assert A2UI_TOOL_ERROR_KEY in res2
    assert "fast macro error" in res2[A2UI_TOOL_ERROR_KEY]
    assert ctx2.actions.skip_summarization is False
    assert state.surface_ids == ["s1"]

    # 3. Turn 3 updates existing "s1"
    ctx3 = _ctx()
    res3 = await tool.run_async(
        args={_PAYLOAD_ARG: 'surface("s1")\npanel = AsyncPanel("V2")'},
        tool_context=ctx3,
    )
    assert A2UI_VALIDATED_JSON_KEY in res3
    assert any(
        c.get("component") == "Text" and c.get("text") == "V2"
        for m in res3[A2UI_VALIDATED_JSON_KEY]
        for body in m.values()
        if isinstance(body, dict)
        for c in body.get("components", [])
    )

    # 4. Concurrent tool calls sharing bound RendererState: slow failing call must NOT roll back fast succeeding call
    async def _run_slow_fail() -> Any:
        return await tool.run_async(
            args={
                _PAYLOAD_ARG: 'surface("s_slow_bad")\nroot = AsyncPanel("SLOW_FAIL")'
            },
            tool_context=_ctx(),
        )

    async def _run_fast_ok() -> Any:
        await slow_started.wait()
        result = await tool.run_async(
            args={_PAYLOAD_ARG: 'surface("s_good")\nroot = AsyncPanel("GOOD")'},
            tool_context=_ctx(),
        )
        release_slow.set()
        return result

    slow_res, fast_res = await asyncio.gather(_run_slow_fail(), _run_fast_ok())
    assert A2UI_TOOL_ERROR_KEY in slow_res
    assert A2UI_VALIDATED_JSON_KEY in fast_res
    assert "s_good" in state.surface_ids
    assert "s_slow_bad" not in state.surface_ids


@pytest.mark.asyncio
async def test_adk_toolset_unterminated_payload_rejection_stateless_updates_and_v09():
    """Toolset rejects unterminated Express strings/comments and broken Direct JSON, supports stateless macro updates, and works with v0.9 macros."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    async def NoteCard(body: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=body))

    express_proc = A2uiRequestProcessor(
        catalogs=[basic],
        transformers=[MacroExpander([NoteCard])],
    )
    express_tool = SendA2uiToClientToolset._SendA2uiJsonToClientTool(express_proc)

    def _ctx() -> Any:
        ctx = MagicMock()
        ctx.state = {}
        ctx.actions = MagicMock(skip_summarization=False)
        return ctx

    # 1. Unterminated string literal must NOT bypass syntax/topology validation
    ctx_str = _ctx()
    res_str = await express_tool.run_async(
        args={
            _PAYLOAD_ARG: (
                'surface("s1")\nroot = Column([a, b])\na = Text("ok")\nb ='
                ' Text("unterminated'
            )
        },
        tool_context=ctx_str,
    )
    assert A2UI_TOOL_ERROR_KEY in res_str
    assert A2UI_VALIDATED_JSON_KEY not in res_str
    assert ctx_str.actions.skip_summarization is False

    # 2. Unclosed block comment must NOT bypass validation
    ctx_cmt = _ctx()
    res_cmt = await express_tool.run_async(
        args={
            _PAYLOAD_ARG: (
                'surface("s1")\nroot = Column([a, b])\na = Text("ok")\n/* unclosed'
            )
        },
        tool_context=ctx_cmt,
    )
    assert A2UI_TOOL_ERROR_KEY in res_cmt
    assert A2UI_VALIDATED_JSON_KEY not in res_cmt

    # 3. Multi-block payload where block 2 has an unterminated string must fail
    ctx_multi = _ctx()
    res_multi = await express_tool.run_async(
        args={
            _PAYLOAD_ARG: (
                '<a2ui>\nsurface("s1")\nroot = Text("ok")\n</a2ui>\n'
                '<a2ui>\nsurface("s2")\nroot = Text("unterminated\n</a2ui>'
            )
        },
        tool_context=ctx_multi,
    )
    assert A2UI_TOOL_ERROR_KEY in res_multi
    assert A2UI_VALIDATED_JSON_KEY not in res_multi

    # 4. Direct JSON unwrapped payload with unterminated string reports a JSON error, not an unclosed tag error
    dj_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
    )
    dj_tool = SendA2uiToClientToolset._SendA2uiJsonToClientTool(dj_proc)
    res_dj = await dj_tool.run_async(
        args={_PAYLOAD_ARG: '[{"version": "1.0", "createSurface": {"surfaceId": "s1'},
        tool_context=_ctx(),
    )
    assert A2UI_TOOL_ERROR_KEY in res_dj
    assert "unclosed <a2ui-json>" not in res_dj[A2UI_TOOL_ERROR_KEY].lower()

    # 5. Stateless toolset (state=None) accepts update-only payload targeting an existing surface with a macro
    res_update = await express_tool.run_async(
        args={_PAYLOAD_ARG: 'surface("existing")\nchild_note = NoteCard("Updated")'},
        tool_context=_ctx(),
    )
    assert A2UI_VALIDATED_JSON_KEY in res_update
    assert any(
        c.get("component") == "Text" and c.get("text") == "Updated"
        for m in res_update[A2UI_VALIDATED_JSON_KEY]
        for body in m.values()
        if isinstance(body, dict)
        for c in body.get("components", [])
    )

    # 6. v0.9 macro parity end-to-end via SendA2uiToClientToolset
    basic_v09 = BasicCatalog(ProtocolVersion.V0_9_1)

    @macro
    async def V09Note(body: str) -> builder_v0_9.Card:
        return builder_v0_9.Card(child=builder_v0_9.Text(text=body))

    v09_proc = A2uiRequestProcessor(
        catalogs=[basic_v09],
        transformers=[MacroExpander([V09Note])],
    )
    v09_tool = SendA2uiToClientToolset._SendA2uiJsonToClientTool(v09_proc)
    res_v09 = await v09_tool.run_async(
        args={_PAYLOAD_ARG: 'surface("s09")\nroot = V09Note("Hello v0.9")'},
        tool_context=_ctx(),
    )
    assert A2UI_VALIDATED_JSON_KEY in res_v09
    assert any(
        c.get("component") == "Text" and c.get("text") == "Hello v0.9"
        for m in res_v09[A2UI_VALIDATED_JSON_KEY]
        for body in m.values()
        if isinstance(body, dict)
        for c in body.get("components", [])
    )
