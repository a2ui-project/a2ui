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

"""Unit tests for the standalone Wave 1 decision playground sample."""

from __future__ import annotations

from collections.abc import Sequence
import json
from typing import Any

from a2a.server.agent_execution import RequestContext
from a2a.types import DataPart, Message, MessageSendParams, Part, Role
import pytest

from a2ui.experimental.decision import (
    DecisionAnswer,
    DecisionBatch,
    DecisionQuestion,
    QuestionKind,
)
from a2ui.experimental.decision.rpc import SessionRateLimiter
from agent import PlaygroundAgent
from agent_executor import PlaygroundAgentExecutor, _extract_incoming_parts
from modes import PLAYGROUND_TRACE_MIME_TYPE, LlmToolTurn, LlmTurn, RenderMode
from recording_backend import PlaygroundMockBackend, RecordingDecisionBackend
from renderers import PlaygroundRenderers
from surfaces import EXPRESS_TEMPLATES, RPC_PREDICATE_CATALOG_ID


class _FakeLlmCaller:
    """Deterministic `LlmCaller` for testing express/direct/compare baselines."""

    def __init__(self, reply: str | dict[str, str]) -> None:
        self._reply = reply
        self.calls: int = 0
        self.instruction_keys: list[str] = []

    async def __call__(
        self,
        *,
        instruction_key: str,
        instruction: str,
        user_text: str,
        session_id: str | None,
    ) -> LlmTurn:
        del instruction, user_text, session_id
        self.calls += 1
        self.instruction_keys.append(instruction_key)
        if isinstance(self._reply, dict):
            mode_prefix = instruction_key.split(":", 1)[0]
            text = self._reply.get(mode_prefix, next(iter(self._reply.values())))
        else:
            text = self._reply
        return LlmTurn(
            text=text,
            prompt_tokens=100,
            output_tokens=40,
            latency_ms=12.0,
        )

    async def call_with_tools(
        self,
        *,
        instruction_key: str,
        instruction: str,
        user_text: str,
        session_id: str | None,
        tools: Sequence[Any],
    ) -> LlmToolTurn:
        del instruction_key, instruction, user_text, session_id, tools
        return LlmToolTurn()


class _FakeEventQueue:
    """Captures A2A events enqueued by `PlaygroundAgentExecutor`."""

    def __init__(self) -> None:
        self.events: list[Any] = []

    async def enqueue_event(self, event: Any) -> None:
        self.events.append(event)


def _make_agent(
    *,
    llm: _FakeLlmCaller | None = None,
    rate_limiter: SessionRateLimiter | None = None,
) -> PlaygroundAgent:
    renderers = PlaygroundRenderers(
        backend=PlaygroundMockBackend(),
        llm=llm,
        rate_limiter=rate_limiter,
    )
    return PlaygroundAgent(renderers, initial_mode=RenderMode.CASCADE)


@pytest.mark.asyncio
async def test_cascade_factual_prompt_routes_to_text_only() -> None:
    agent = _make_agent()
    result = await agent.handle_text_turn(
        "What is the capital of France?",
        context_id="ctx-1",
        include_trace=True,
    )
    assert result.messages
    assert result.trace is not None
    assert result.trace["schemaVersion"] == 1
    assert result.trace["activeMode"] == "cascade"
    candidate = result.trace["candidates"][0]
    assert candidate["mode"] == "cascade"
    assert candidate["decisionOutput"]["stage"] == "abstain_fallback"
    assert candidate["decisionOutput"]["fallbackReason"] == "needs_ui_below_threshold"
    assert candidate["decisionInput"]["questions"]


@pytest.mark.asyncio
async def test_cascade_dashboard_prompt_routes_to_template() -> None:
    agent = _make_agent()
    result = await agent.handle_text_turn(
        "Show host health dashboard metrics",
        context_id="ctx-2",
        include_trace=True,
    )
    assert result.trace is not None
    candidate = result.trace["candidates"][0]
    assert candidate["decisionOutput"]["stage"] == "template_select"
    assert candidate["decisionInput"]["backendKind"] == "mock"
    assert any("createSurface" in m for m in result.messages)


@pytest.mark.asyncio
async def test_budget_command_updates_settings_and_rejects_invalid() -> None:
    agent = _make_agent()
    ok_res = await agent.handle_text_turn(
        "/budget 300", context_id="ctx-3", include_trace=True
    )
    assert agent.get_settings("ctx-3").budget_ms == 300.0
    assert ok_res.trace is not None

    bad_res = await agent.handle_text_turn(
        "/budget -5", context_id="ctx-3", include_trace=True
    )
    assert agent.get_settings("ctx-3").budget_ms == 300.0
    assert bad_res.trace is not None
    assert bad_res.trace["candidates"][0]["ok"] is False

    off_res = await agent.handle_text_turn(
        "/budget off", context_id="ctx-3", include_trace=True
    )
    assert agent.get_settings("ctx-3").budget_ms is None
    assert off_res.trace is not None


@pytest.mark.asyncio
async def test_binder_tool_host_redacts_api_key_in_wire_and_trace() -> None:
    agent = _make_agent()
    await agent.handle_text_turn("/mode binder", context_id="ctx-4", include_trace=True)
    result = await agent.handle_text_turn(
        "/tool host", context_id="ctx-4", include_trace=True
    )
    assert result.trace is not None
    assert result.trace["activeMode"] == "binder"
    records = result.trace["candidates"][0]["decisionOutput"]["records"]
    assert isinstance(records[0]["probabilities"], list)
    assert "option" in records[0]["probabilities"][0]
    assert "prob" in records[0]["probabilities"][0]
    wire_json = json.dumps(result.messages)
    assert "sk_demo_" not in wire_json
    assert "apiKey" not in wire_json
    stage4_json = json.dumps(result.trace["candidates"][0]["wireOutput"]["messages"])
    assert "sk_demo_" not in stage4_json
    assert "apiKey" not in stage4_json
    stage1_json = json.dumps(result.trace["stage1"])
    assert "sk_demo_" not in stage1_json
    assert "apiKey" not in stage1_json
    assert any("updateDataModel" in m for m in result.messages)


@pytest.mark.asyncio
async def test_tool_command_preserves_non_binder_mode() -> None:
    fake_llm = _FakeLlmCaller(
        '[{"version": "1.0", "createSurface": {"surfaceId": "turn-1-direct",'
        ' "catalogId":'
        ' "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"}}]'
    )
    agent = _make_agent(llm=fake_llm)
    await agent.handle_text_turn(
        "/mode direct", context_id="ctx-direct", include_trace=True
    )
    res = await agent.handle_text_turn(
        "/tool resort", context_id="ctx-direct", include_trace=True
    )
    assert agent.get_settings("ctx-direct").mode is RenderMode.DIRECT
    assert res.trace is not None
    assert res.trace["activeMode"] == "direct"
    assert fake_llm.calls == 1


@pytest.mark.asyncio
async def test_binder_tool_resort_binds_without_llm() -> None:
    agent = _make_agent()
    await agent.handle_text_turn("/mode binder", context_id="ctx-5", include_trace=True)
    result = await agent.handle_text_turn(
        "/tool resort", context_id="ctx-5", include_trace=True
    )
    assert result.trace is not None
    candidate = result.trace["candidates"][0]
    assert candidate["metrics"]["llmCalls"] == 0
    assert any("createSurface" in m for m in result.messages)


@pytest.mark.asyncio
async def test_backend_step0_without_url_rolls_back_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("STEP0_URL", raising=False)
    monkeypatch.delenv("A2UI_DECISION_URL", raising=False)
    agent = _make_agent()
    res = await agent.handle_text_turn(
        "/backend step0", context_id="ctx-6", include_trace=True
    )
    assert agent.get_settings("ctx-6").backend_kind == "mock"
    assert res.trace is not None
    assert res.trace["candidates"][0]["ok"] is False
    assert "A2UI_DECISION_URL" in (res.trace["candidates"][0]["error"] or "")


@pytest.mark.asyncio
async def test_backend_jev_does_not_inherit_gemini_env_vars(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("A2UI_DECISION_BACKEND", "gemini")
    monkeypatch.setenv(
        "A2UI_DECISION_URL",
        "https://generativelanguage.googleapis.com/v1beta/decisions",
    )
    monkeypatch.setenv("A2UI_DECISION_MODEL", "gemini-decision-1")
    monkeypatch.setenv("A2UI_DECISION_AUTH", "gemini-key")
    monkeypatch.setenv("JEV_API_KEY", "jev-test-key")
    monkeypatch.delenv("JEV_URL", raising=False)
    monkeypatch.delenv("JEV_MODEL", raising=False)

    agent = _make_agent()
    res = await agent.handle_text_turn(
        "/backend jev", context_id="ctx-jev", include_trace=True
    )
    assert res.trace is not None
    assert res.trace["candidates"][0]["ok"] is True
    assert agent._renderers.model_id != "gemini-decision-1"
    assert "generativelanguage" not in (agent._renderers.endpoint_url or "")


@pytest.mark.asyncio
async def test_rpc_form_and_predicate_pass_fail_and_rate_limit() -> None:
    limiter = SessionRateLimiter(max_calls=2, window_seconds=60.0)
    agent = _make_agent(rate_limiter=limiter)

    form_res = await agent.handle_text_turn(
        "/form bug", context_id="ctx-rpc", include_trace=True
    )
    assert form_res.trace is not None
    assert form_res.trace["activeMode"] == "rpc"
    assert any("createSurface" in m for m in form_res.messages)

    pass_call = {
        "version": "1.0",
        "callAgentFunction": {
            "surfaceId": "main",
            "functionCallId": "call-pass",
            "callFunction": {
                "@call": "is_specific_bug_report",
                "catalogId": RPC_PREDICATE_CATALOG_ID,
                "args": {
                    "value": (
                        "Crash on empty payload. Steps: 1. Open app 2. Click submit."
                        " Expected: validation error. Actual: unhandled TypeError."
                    ),
                },
            },
        },
    }
    pass_res = await agent.handle_rpc_messages(
        [pass_call], context_id="ctx-rpc", include_trace=True
    )
    assert len(pass_res.messages) == 1
    pass_body = pass_res.messages[0]["agentFunctionResponse"]
    assert pass_body["functionCallId"] == "call-pass"
    assert pass_body["value"] is True
    assert pass_res.trace is not None
    assert pass_res.trace["candidates"][0]["decisionInput"]["questions"]

    fail_call = {
        "version": "1.0",
        "callAgentFunction": {
            "surfaceId": "main",
            "functionCallId": "call-fail",
            "callFunction": {
                "@call": "is_specific_bug_report",
                "catalogId": RPC_PREDICATE_CATALOG_ID,
                "args": {"value": "broken"},
            },
        },
    }
    fail_res = await agent.handle_rpc_messages(
        [fail_call], context_id="ctx-rpc", include_trace=True
    )
    fail_body = fail_res.messages[0]["agentFunctionResponse"]
    assert fail_body["functionCallId"] == "call-fail"
    assert fail_body["value"] is False

    limited_call = {
        "version": "1.0",
        "callAgentFunction": {
            "surfaceId": "main",
            "functionCallId": "call-limited",
            "callFunction": {
                "@call": "is_specific_bug_report",
                "catalogId": RPC_PREDICATE_CATALOG_ID,
                "args": {"value": "third call"},
            },
        },
    }
    limited_res = await agent.handle_rpc_messages(
        [limited_call], context_id="ctx-rpc", include_trace=True
    )
    limited_body = limited_res.messages[0]["agentFunctionResponse"]
    assert limited_body["error"]["code"] == "RATE_LIMITED"


@pytest.mark.asyncio
async def test_executor_handles_call_agent_function_and_ignores_use_streaming() -> None:
    agent = _make_agent()
    executor = PlaygroundAgentExecutor(agent)
    queue = _FakeEventQueue()

    msg = Message(
        message_id="msg-1",
        context_id="ctx-exec",
        role=Role.user,
        metadata={"a2uiPlaygroundInspector": True},
        parts=[
            Part(root=DataPart(data={"useStreaming": False})),
            Part(
                root=DataPart(
                    data={
                        "version": "1.0",
                        "callAgentFunction": {
                            "surfaceId": "main",
                            "functionCallId": "rpc-1",
                            "callFunction": {
                                "@call": "is_specific_bug_report",
                                "catalogId": RPC_PREDICATE_CATALOG_ID,
                                "args": {
                                    "value": (
                                        "Crash on load. Steps: Open page and click"
                                        " reload twice. Expected: loads cleanly."
                                        " Actual: spinner hangs."
                                    ),
                                },
                            },
                        },
                    }
                )
            ),
        ],
    )
    ctx = RequestContext(
        request=MessageSendParams(message=msg),
        task_id="task-1",
        context_id="ctx-exec",
    )

    rpc_msgs, text_q, pasted = _extract_incoming_parts(list(msg.parts))
    assert len(rpc_msgs) == 1
    assert text_q == ""
    assert pasted is None

    await executor.execute(ctx, queue)  # type: ignore[arg-type]
    status_events = [e for e in queue.events if hasattr(e, "status")]
    assert status_events
    final_msg = status_events[-1].status.message
    assert final_msg is not None
    data_parts = [p.root for p in final_msg.parts if isinstance(p.root, DataPart)]
    assert any("agentFunctionResponse" in p.data for p in data_parts)
    trace_parts = [
        p
        for p in data_parts
        if (p.metadata or {}).get("mimeType") == PLAYGROUND_TRACE_MIME_TYPE
    ]
    assert len(trace_parts) == 1
    assert trace_parts[0].data["schemaVersion"] == 1


@pytest.mark.asyncio
async def test_compare_runs_cascade_express_and_direct() -> None:
    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.inference_formats.direct_json import DirectJsonFormat
    from a2ui.inference_formats.express import ExpressFormat
    from a2ui.parser import RawA2uiPart, RawResponsePart

    cat = BasicCatalog("v1.0")
    direct_json = json.dumps([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "turn-1-direct",
                "catalogId": cat.catalog_id,
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "turn-1-direct",
                "components": [{
                    "id": "root",
                    "component": "Text",
                    "text": "Host metrics",
                }],
            },
        },
    ])
    wrapped_direct = (
        DirectJsonFormat([cat])
        .create_parser()
        .wrap([RawResponsePart(part=RawA2uiPart(a2ui_raw=direct_json), is_final=True)])
    )
    wrapped_express = (
        ExpressFormat([cat])
        .create_parser()
        .wrap([
            RawResponsePart(
                part=RawA2uiPart(a2ui_raw='root = Text(text="Host metrics")'),
                is_final=True,
            )
        ])
    )
    fake_llm = _FakeLlmCaller({
        "express": wrapped_express,
        "direct": wrapped_direct,
    })
    agent = _make_agent(llm=fake_llm)
    await agent.handle_text_turn("/compare", context_id="ctx-cmp", include_trace=True)
    res = await agent.handle_text_turn(
        "Show host metrics", context_id="ctx-cmp", include_trace=True
    )
    assert res.trace is not None
    assert res.trace["compare"] is True
    candidates = res.trace["candidates"]
    modes = [c["mode"] for c in candidates]
    assert modes == ["cascade", "express", "direct"]
    assert all(c["ok"] for c in candidates), candidates
    assert candidates[0]["decisionInput"]["wireRequest"] is not None
    assert candidates[1]["llmStage2"] is not None
    assert candidates[2]["llmStage2"] is not None


def test_all_express_templates_compile_cleanly() -> None:
    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.inference_formats.express import ExpressCompiler

    compiler = ExpressCompiler([BasicCatalog("v1.0")])
    for spec in EXPRESS_TEMPLATES:
        compiled = list(compiler.compile(spec.dsl, surface_id="main"))
        assert compiled, f"Template {spec.id} produced no messages"


@pytest.mark.asyncio
async def test_recording_decision_backend_captures_batch_and_answers() -> None:
    inner = PlaygroundMockBackend()
    recorder = RecordingDecisionBackend(inner)
    batch = DecisionBatch(
        state="Show host metrics",
        questions=(
            DecisionQuestion(
                id="gate:needs_ui",
                kind=QuestionKind.BOOLEAN,
                prompt="Does this request benefit from a UI?",
            ),
        ),
    )
    answers = await recorder(batch)
    assert len(answers) == 1
    assert isinstance(answers[0], DecisionAnswer)
    assert len(recorder.calls) == 1
    assert recorder.calls[0].batch is batch
    assert recorder.calls[0].answers == tuple(answers)


@pytest.mark.asyncio
async def test_gated_mode_keeps_and_prunes_regions_across_presets() -> None:
    agent = _make_agent()

    degraded = await agent.handle_text_turn(
        "/gated incident_degraded", context_id="ctx-gated", include_trace=True
    )
    assert degraded.trace is not None
    assert degraded.trace["activeMode"] == "gated"
    degraded_ids = {
        c["id"] for c in degraded.messages[1]["updateComponents"]["components"]
    }
    assert "rollback_alert" in degraded_ids
    assert "postmortem_card" not in degraded_ids
    assert "metrics_detailed" in degraded_ids
    assert "metrics_compact" not in degraded_ids

    healthy = await agent.handle_text_turn(
        "/gated incident_healthy", context_id="ctx-gated", include_trace=True
    )
    healthy_update = next(m for m in healthy.messages if "updateComponents" in m)
    healthy_ids = {c["id"] for c in healthy_update["updateComponents"]["components"]}
    assert "rollback_alert" not in healthy_ids
    assert "postmortem_card" in healthy_ids
    assert "metrics_compact" in healthy_ids
    assert "metrics_detailed" not in healthy_ids


@pytest.mark.asyncio
async def test_binder_macro_incident_tool_lowers_to_basic_catalog() -> None:
    agent = _make_agent()
    await agent.handle_text_turn("/mode binder", context_id="ctx-macro")
    res = await agent.handle_text_turn(
        "/tool incident", context_id="ctx-macro", include_trace=True
    )
    assert res.trace is not None
    assert res.trace["activeMode"] == "binder"
    comp_types = [
        c["component"] for c in res.messages[1]["updateComponents"]["components"]
    ]
    assert "IncidentAlertCard" not in comp_types
    assert "Card" in comp_types
    assert "Button" in comp_types


@pytest.mark.asyncio
async def test_prose_mode_upgrades_structured_prose_and_abstains_on_unstructured() -> (
    None
):
    agent = _make_agent()

    upgraded = await agent.handle_text_turn(
        "/prose order", context_id="ctx-prose", include_trace=True
    )
    assert upgraded.trace is not None
    assert upgraded.trace["activeMode"] == "prose"
    data_msgs = [
        m["updateDataModel"]["value"]
        for m in upgraded.messages
        if "updateDataModel" in m
    ]
    assert len(data_msgs) == 1
    assert data_msgs[0]["orderId"] == "ORD-8492"

    abstained = await agent.handle_text_turn(
        "/prose unstructured", context_id="ctx-prose", include_trace=True
    )
    assert abstained.trace is not None
    assert abstained.trace["activeMode"] == "prose"
    assert (
        abstained.trace["candidates"][0]["decisionOutput"]["stage"]
        == "abstain_fallback"
    )


@pytest.mark.asyncio
async def test_mock_backend_single_candidate_choice_sums_to_one() -> None:
    backend = PlaygroundMockBackend()
    batch = DecisionBatch(
        state="Only one option",
        questions=(
            DecisionQuestion(
                id="select:only",
                kind=QuestionKind.CHOICE,
                prompt="Pick one",
                options=("sole_option",),
                allow_none=False,
            ),
        ),
    )
    answers = await backend(batch)
    assert answers[0].distribution.probabilities == {"sole_option": 1.0}


@pytest.mark.asyncio
async def test_gated_mode_pasted_json_uses_neutral_intent() -> None:
    agent = _make_agent()
    await agent.handle_text_turn("/mode gated", context_id="ctx-gated-paste")
    res = await agent.handle_text_turn(
        "",
        context_id="ctx-gated-paste",
        pasted_payload={
            "service": "checkout-api",
            "status": "healthy",
            "cpu": "20%",
            "errorRate": "0.01%",
            "postmortemNote": "",
        },
        include_trace=True,
    )
    assert res.trace is not None
    candidate = res.trace["candidates"][0]
    context_json = candidate["decisionInput"]["contextJson"]
    assert 'Intent: "Render payload"' in context_json
    assert "requiring detailed metrics and rollback" not in context_json
    records = {r["questionId"]: r for r in candidate["decisionOutput"]["records"]}
    gate_fails = [
        qid
        for qid, rec in records.items()
        if qid.startswith("gate:") and rec["outcome"] == "fail"
    ]
    assert (
        gate_fails
    ), f"Expected offline gate pruning on healthy payload, got {records}"


@pytest.mark.asyncio
async def test_moved_http_adapters_callable_conversation_sanitization_and_step0() -> (
    None
):
    import httpx
    from a2ui.experimental.decision import (
        Calibration,
        ConversationTurn,
        DecisionModelError,
        MediaInputPart,
    )
    from adapters import (
        DecisionWireFormat,
        GeminiDecisionAdapter,
        JevDecisionAdapter,
        StepZeroLogprobAdapter,
        create_playground_model,
    )

    seen_bodies: list[dict[str, Any]] = []

    def gemini_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_bodies.append(body)
        if body.get("input") == "trigger-error":
            return httpx.Response(
                502,
                json={
                    "error": {
                        "message": (
                            "upstream failed at"
                            " https://example.invalid/v1beta/decisions?key=TOP_SECRET"
                        )
                    }
                },
            )
        return httpx.Response(200, json={"answers": {"q_0": {"noul": 0.9}}})

    q = DecisionQuestion(id="gate", kind=QuestionKind.BOOLEAN, prompt="Needs UI?")
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(gemini_handler)
    ) as client:
        gemini = GeminiDecisionAdapter(
            "https://generativelanguage.googleapis.com/v1beta/decisions",
            auth="test-key",
            client=client,
        )
        answers = await gemini(
            DecisionBatch(
                instructions="Prefer cards.",
                conversation=(ConversationTurn(role="user", content="Show weather"),),
                state="current turn",
                questions=(q,),
            )
        )
        assert len(answers) == 1
        assert "Instructions: Prefer cards." in seen_bodies[-1]["input"]
        assert "user: Show weather" in seen_bodies[-1]["input"]

        with pytest.raises(DecisionModelError) as exc_info:
            await gemini(DecisionBatch(state="trigger-error", questions=(q,)))
        assert "TOP_SECRET" not in str(exc_info.value)

    # Query-string routing & auth callable exception wrapping on JevDecisionAdapter.
    jev_routed = create_playground_model(
        "jev",
        endpoint_url="https://example.invalid/v1/systemone?alt=json",
        auth="k",
    )
    assert isinstance(jev_routed, JevDecisionAdapter)
    assert jev_routed._wire_format == DecisionWireFormat.SYSTEMONE.value

    def bad_auth() -> str:
        raise RuntimeError("vault unavailable")

    jev_bad_auth = JevDecisionAdapter(
        "https://example.invalid/v1/systemone", auth=bad_auth
    )
    with pytest.raises(DecisionModelError, match="vault unavailable"):
        await jev_bad_auth(DecisionBatch(state="hi", questions=(q,)))

    img = MediaInputPart(
        modality="image", mime_type="image/png", uri="https://example.com/a.png"
    )
    with pytest.raises(DecisionModelError, match="MediaInputPart"):
        await jev_routed(DecisionBatch(input_parts=(img,), questions=(q,)))

    # StepZeroLogprobAdapter: empty match raises DecisionModelError, margin scales by 1/T.
    def step0_empty(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"choices": [{"logprobs": {"top_logprobs": [{"The": -0.1}]}}]},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(step0_empty)) as client:
        step0 = StepZeroLogprobAdapter(
            "http://localhost:8000/v1/completions",
            model="test-step0",
            calibration=Calibration(temperature=2.0),
            client=client,
        )
        with pytest.raises(DecisionModelError, match="no candidate logprobs"):
            await step0(DecisionBatch(state="hi", questions=(q,)))


@pytest.mark.asyncio
async def test_synthesizer_mode_alias_layout_plan_and_plan_cache_hit() -> None:
    agent = _make_agent()
    alias_res = await agent.handle_text_turn(
        "/mode decision", context_id="ctx-synth", include_trace=True
    )
    assert agent.get_settings("ctx-synth").mode is RenderMode.SYNTHESIZER
    assert alias_res.trace is not None
    assert alias_res.trace["activeMode"] == "synthesizer"

    first = await agent.handle_text_turn(
        "/tool host", context_id="ctx-synth", include_trace=True
    )
    assert first.trace is not None
    assert first.trace["activeMode"] == "synthesizer"
    cand1 = first.trace["candidates"][0]
    assert cand1["ok"] is True
    assert cand1["mode"] == "synthesizer"
    assert cand1["metrics"]["llmCalls"] == 0
    assert cand1["metrics"]["cacheHit"] is False
    assert cand1["decisionInput"]["shapeSignature"]
    layout_plan = cand1["decisionOutput"]["layoutPlan"]
    assert layout_plan is not None
    assert layout_plan["surfaceId"] == "main"
    assert layout_plan["archetype"]
    assert layout_plan["blocks"]
    wire_json = json.dumps(first.messages)
    assert "sk_demo_" not in wire_json
    assert "apiKey" not in wire_json

    # Switching backend preserves PlanCache (entries keyed by model_id) and
    # repeating the same shape on the same backend hits the cache with 0 calls.
    cache_before = agent._renderers._plan_cache
    await agent._renderers.set_backend("mock")
    assert agent._renderers._plan_cache is cache_before

    second = await agent.handle_text_turn(
        "/tool host", context_id="ctx-synth", include_trace=True
    )
    assert second.trace is not None
    cand2 = second.trace["candidates"][0]
    assert cand2["ok"] is True
    assert cand2["metrics"]["cacheHit"] is True
    assert cand2["metrics"]["decisionCalls"] == 0
    assert cand2["decisionInput"]["cacheHit"] is True
    plan2 = cand2["decisionOutput"]["layoutPlan"]
    assert plan2 is not None
    # Cache hits preserve real committed component types rather than pattern names.
    assert [b["component"] for b in plan2["blocks"]] == [
        b["component"] for b in layout_plan["blocks"]
    ]

    # Overwriting 'main' in another mode invalidates cached synthesizer state so
    # returning to synthesizer mode emits a fresh createSurface (cacheHit=False).
    await agent.handle_text_turn("/mode gated", context_id="ctx-synth")
    await agent.handle_text_turn("/mode synthesizer", context_id="ctx-synth")
    third = await agent.handle_text_turn(
        "/tool host", context_id="ctx-synth", include_trace=True
    )
    assert third.trace is not None
    cand3 = third.trace["candidates"][0]
    assert cand3["metrics"]["cacheHit"] is False
    assert any("createSurface" in m for m in third.messages)


def test_recording_backend_forwards_capabilities() -> None:
    from a2ui_decision_adapters import BackendCapabilities

    class _CapModel:
        capabilities = BackendCapabilities(two_stage=True, max_questions_per_call=8)

        async def __call__(self, batch: DecisionBatch) -> tuple[DecisionAnswer, ...]:
            del batch
            return ()

    rec = RecordingDecisionBackend(_CapModel())
    assert rec.capabilities == BackendCapabilities(
        two_stage=True, max_questions_per_call=8
    )


@pytest.mark.asyncio
async def test_synthesizer_mode_sanitizes_backend_error_credentials() -> None:
    from a2ui.experimental.decision import DecisionErrorCode, DecisionModelError

    class _FailingModel:
        backend_kind = "gemini"
        model_id = "gemini-decision-1"

        async def __call__(self, batch: DecisionBatch) -> tuple[DecisionAnswer, ...]:
            del batch
            raise DecisionModelError(
                "HTTP 502 from https://example.invalid/v1beta/decisions?key=SECRET_XYZ",
                code=DecisionErrorCode.UNAVAILABLE,
            )

    agent = PlaygroundAgent(
        PlaygroundRenderers(backend=_FailingModel()),
        initial_mode=RenderMode.SYNTHESIZER,
    )
    res = await agent.handle_text_turn(
        "/tool host", context_id="ctx-synth-err", include_trace=True
    )
    assert res.trace is not None
    cand = res.trace["candidates"][0]
    assert cand["ok"] is False
    assert "SECRET_XYZ" not in (cand["error"] or "")
    assert "SECRET_XYZ" not in json.dumps(res.messages)


def test_serialize_planned_block_excludes_longer_sibling_prefixes() -> None:
    from a2ui.experimental.decision.synthesizer import (
        BlockBindings,
        PlannedBlock,
        SlotBinding,
    )
    from trace_adapter import _serialize_planned_block

    short_block = PlannedBlock(
        block_id="facts",
        pattern="facts",
        id_prefix="facts",
        bindings=BlockBindings(slots={"items": SlotBinding(pointer="/cpu")}),
    )
    long_block = PlannedBlock(
        block_id="facts_extra",
        pattern="facts",
        id_prefix="facts_extra",
        bindings=BlockBindings(slots={"items": SlotBinding(pointer="/uptime")}),
    )
    components = [
        {"id": "facts", "component": "Column"},
        {"id": "facts_row_0", "component": "Row"},
        {"id": "facts_extra", "component": "Column"},
        {"id": "facts_extra_row_0", "component": "Row"},
    ]
    all_prefixes = frozenset({"facts_", "facts_extra_"})
    short_out = _serialize_planned_block(
        short_block, components, all_prefixes=all_prefixes
    )
    long_out = _serialize_planned_block(
        long_block, components, all_prefixes=all_prefixes
    )
    assert short_out["children"] == ["facts_row_0"]
    assert long_out["children"] == ["facts_extra_row_0"]


@pytest.mark.asyncio
async def test_finite_margins_sanitized_endpoints_and_env_isolation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    import math
    import httpx
    from a2ui.experimental.decision import Calibration, DecisionModelError
    from a2ui_decision_adapters import (
        JevDecisionAdapter,
        StepZeroLogprobAdapter,
        create_playground_model,
    )
    from a2ui_decision_adapters.adapters import (
        _MAX_LOGIT_MARGIN,
        _apply_calibration,
        _probability_margin,
        _single_candidate_answer,
    )

    assert _probability_margin({"only": 1.0}) == _MAX_LOGIT_MARGIN
    assert _probability_margin({"a": 1.0, "b": 0.0}) == _MAX_LOGIT_MARGIN
    single_q = DecisionQuestion(
        id="q-single",
        kind=QuestionKind.CHOICE,
        prompt="Only choice",
        options=("only",),
    )
    single_ans = _single_candidate_answer(single_q)
    assert single_ans.distribution.top_logit_margin == _MAX_LOGIT_MARGIN
    scaled = _apply_calibration(single_q, single_ans, Calibration(temperature=0.05))
    assert scaled.distribution.top_logit_margin is not None
    assert math.isfinite(scaled.distribution.top_logit_margin)
    assert scaled.distribution.top_logit_margin <= _MAX_LOGIT_MARGIN

    jev = JevDecisionAdapter(
        "https://user:secret@example.invalid/v1/systemone?key=SECRET",
        auth="k",
    )
    step0 = StepZeroLogprobAdapter(
        "https://user:secret@example.invalid/v1/completions?token=SECRET",
        model="m",
    )
    assert "secret" not in jev.endpoint_url
    assert "SECRET" not in jev.endpoint_url
    assert "secret" not in step0.endpoint_url
    assert "SECRET" not in step0.endpoint_url

    monkeypatch.setenv("A2UI_DECISION_BACKEND", "gemini")
    monkeypatch.setenv("A2UI_DECISION_URL", "https://gemini.invalid/v1beta/decisions")
    monkeypatch.setenv("A2UI_DECISION_MODEL", "gemini-custom")
    monkeypatch.setenv("A2UI_DECISION_AUTH", "gemini-secret-key")
    monkeypatch.setenv("JEV_API_KEY", "jev-vendor-key")
    switched_jev = create_playground_model("jev")
    assert isinstance(switched_jev, JevDecisionAdapter)
    assert switched_jev.endpoint_url != "https://gemini.invalid/v1beta/decisions"
    assert switched_jev.model_id != "gemini-custom"
    assert switched_jev._auth != "gemini-secret-key"

    # StepZeroLogprobAdapter auth timeout, sanitized error, and shared batch client.
    async def hanging_auth() -> str:
        await asyncio.sleep(5)
        return "never"

    step0_timeout = StepZeroLogprobAdapter(
        "https://example.invalid/v1/completions",
        model="m",
        auth=hanging_auth,
        timeout_seconds=0.05,
    )
    q_yesno = DecisionQuestion(
        id="q1",
        kind=QuestionKind.CHOICE,
        prompt="Pick",
        options=("a", "b"),
    )
    with pytest.raises(DecisionModelError, match="timed out resolving auth token"):
        await step0_timeout(DecisionBatch(state="s", questions=(q_yesno,)))

    created_clients: list[int] = []
    real_async_client = httpx.AsyncClient
    mock_transport = httpx.MockTransport(
        lambda _req: httpx.Response(
            200,
            json={
                "choices": [{"logprobs": {"top_logprobs": [{"A": -0.1, "B": -1.2}]}}]
            },
        )
    )

    def _counting_client(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        created_clients.append(1)
        kwargs.setdefault("transport", mock_transport)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", _counting_client)
    step0_shared = StepZeroLogprobAdapter(
        "https://example.invalid/v1/completions", model="m"
    )
    q2 = DecisionQuestion(
        id="q2", kind=QuestionKind.CHOICE, prompt="Pick 2", options=("a", "b")
    )
    answers = await step0_shared(DecisionBatch(state="s", questions=(q_yesno, q2)))
    assert len(answers) == 2
    assert len(created_clients) == 1


@pytest.mark.asyncio
async def test_client_actions_pasted_action_json_and_malformed_rpc() -> None:
    agent = _make_agent()
    executor = PlaygroundAgentExecutor(agent)
    await agent.handle_text_turn("/mode rpc", context_id="ctx-act")

    # Pasted JSON containing an arbitrary `"action"` field must go through binder, not button action.
    res_paste = await agent.handle_text_turn(
        "",
        context_id="ctx-act",
        pasted_payload={"action": "deploy", "api_key": "SECRET_TOKEN_999"},
        include_trace=True,
    )
    assert res_paste.trace is not None
    assert res_paste.trace["stage1"]["source"] == "pasted_json"

    # Real v1.0 action event emits status card without resetting active surfaces or calling /form bug.
    class _Queue:

        def __init__(self) -> None:
            self.events: list[Any] = []

        async def enqueue_event(self, evt: Any) -> None:
            self.events.append(evt)

    msg = Message(
        message_id="m-action",
        context_id="ctx-act-btn",
        task_id="t-action",
        role=Role.user,
        parts=[
            Part(
                root=DataPart(
                    data={
                        "version": "1.0",
                        "action": {
                            "name": "submit_bug",
                            "surfaceId": "main",
                            "sourceComponentId": "btn_submit",
                            "timestamp": "2026-12-02T00:00:00Z",
                            "context": {"apiKey": "SECRET"},
                        },
                    }
                )
            ),
        ],
    )
    ctx = RequestContext(request=MessageSendParams(message=msg))
    queue = _Queue()
    await executor.execute(ctx, queue)  # type: ignore[arg-type]
    status_msgs = [e.status.message for e in queue.events if getattr(e, "status", None)]
    assert status_msgs
    data_parts = [
        p.root.data for p in status_msgs[-1].parts if isinstance(p.root, DataPart)
    ]
    created_surfaces = [
        d["createSurface"]["surfaceId"] for d in data_parts if "createSurface" in d
    ]
    assert any(sid.endswith("-status") for sid in created_surfaces)
    assert "main" not in created_surfaces

    # Malformed callAgentFunction yields INVALID_ARGUMENTS response instead of crashing.
    bad_rpc = {
        "callAgentFunction": {
            "functionCallId": "bad-call-1",
            "surfaceId": "main",
            "callFunction": {"@call": "is_specific_bug_report", "args": {}},
        }
    }
    res_rpc = await agent.handle_rpc_messages(
        [{
            "callAgentFunction": {**bad_rpc["callAgentFunction"], "token": "TOP_SECRET"}
        }],
        context_id="ctx-rpc-err",
        include_trace=True,
    )
    assert res_rpc.messages
    err_resp = res_rpc.messages[0]["agentFunctionResponse"]["error"]
    assert err_resp["code"] == "INVALID_ARGUMENTS"
    assert res_rpc.trace is not None
    assert "TOP_SECRET" not in json.dumps(res_rpc.trace["stage1"]["block"]["payload"])


@pytest.mark.asyncio
async def test_session_backend_isolation_catalog_cache_key_and_prose_vertex(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sys
    import types
    from a2ui.core.basic_catalog import BasicCatalog

    agent = _make_agent()
    monkeypatch.delenv("JEV_API_KEY", raising=False)
    monkeypatch.delenv("TYPESAFE_API_KEY", raising=False)
    monkeypatch.setenv("A2UI_DECISION_BACKEND", "jev")
    monkeypatch.setenv("A2UI_DECISION_URL", "https://jev.invalid/v1/systemone")
    monkeypatch.setenv("A2UI_DECISION_AUTH", "jev-key")
    res_s1 = await agent.handle_text_turn(
        "/backend jev", context_id="ctx-s1", include_trace=True
    )
    assert res_s1.trace is not None
    assert res_s1.trace["candidates"][0]["ok"] is True
    res_s2 = await agent.handle_text_turn(
        "/help", context_id="ctx-s2", include_trace=True
    )
    assert res_s2.trace is not None
    assert agent._renderers.backend_info("ctx-s1")[0] == "jev"
    assert agent._renderers.backend_info("ctx-s2")[0] == "mock"

    # Distinct equal-sized component subsets must produce distinct instruction_key hashes.
    fake_llm = _FakeLlmCaller('root = Text(text="ok")')
    renderers = PlaygroundRenderers(llm=fake_llm)
    full_cat = BasicCatalog("v1.0")
    names = sorted(full_cat.components)
    cat_a = full_cat.copy_with(components=[full_cat.components[n] for n in names[:3]])
    cat_b = full_cat.copy_with(components=[full_cat.components[n] for n in names[3:6]])
    await renderers._run_format_llm(
        "p1",
        mode=RenderMode.EXPRESS,
        catalogs=[cat_a],
        surface_id="s1",
        session_id="s",
        stage="archetype",
        confidence=1.0,
        extra_summary="",
        start=0.0,
    )
    await renderers._run_format_llm(
        "p2",
        mode=RenderMode.EXPRESS,
        catalogs=[cat_b],
        surface_id="s2",
        session_id="s",
        stage="archetype",
        confidence=1.0,
        extra_summary="",
        start=0.0,
    )
    assert len(fake_llm.instruction_keys) == 2
    assert fake_llm.instruction_keys[0] != fake_llm.instruction_keys[1]

    # Vertex AI prose extractor reuses one genai.Client and honors GOOGLE_GENAI_USE_VERTEXAI=TRUE.
    constructed: list[dict[str, Any]] = []
    closed_count = 0

    class FakeAio:

        async def aclose(self) -> None:
            nonlocal closed_count
            closed_count += 1

        class models:  # noqa: N801

            @staticmethod
            async def generate_content(**_: Any) -> Any:
                return types.SimpleNamespace(text="{}")

    class FakeClient:

        def __init__(self, **kwargs: Any) -> None:
            constructed.append(kwargs)
            self.aio = FakeAio()

    fake_google = types.ModuleType("google")
    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = FakeClient  # type: ignore[attr-defined]
    fake_types = types.ModuleType("google.genai.types")
    fake_types.GenerateContentConfig = lambda **kw: kw  # type: ignore[attr-defined]
    fake_types.ThinkingConfig = lambda **kw: kw  # type: ignore[attr-defined]
    fake_google.genai = fake_genai  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)
    monkeypatch.setitem(sys.modules, "google.genai.types", fake_types)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    monkeypatch.setenv("GOOGLE_GENAI_USE_VERTEXAI", "TRUE")

    _, grounded1 = renderers._build_prose_extractor(backend_kind="jev")
    _, grounded2 = renderers._build_prose_extractor(backend_kind="jev")
    assert grounded1 is True and grounded2 is True
    assert constructed == [{"vertexai": True}]
    await renderers.aclose()
    assert closed_count == 1


@pytest.mark.asyncio
async def test_compare_express_and_direct_surface_ids_validate() -> None:
    import re
    import types
    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.core.schema import ProtocolVersion
    from a2ui.experimental.decision import MockDecisionModel
    from a2ui.utils import validate_payload

    catalog = BasicCatalog(ProtocolVersion.V1_0)

    async def fake_llm(
        *,
        instruction_key: str,
        instruction: str,
        user_text: str,
        session_id: str | None,
    ) -> Any:
        del instruction, session_id
        match = re.search(r"Render surface '([^']+)'", user_text)
        assert match is not None
        sid = match.group(1)
        if instruction_key.startswith("direct:"):
            payload = [
                {
                    "version": "1.0",
                    "createSurface": {
                        "surfaceId": sid,
                        "catalogId": catalog.catalog_id,
                    },
                },
                {
                    "version": "1.0",
                    "updateComponents": {
                        "surfaceId": sid,
                        "components": [
                            {"id": "root", "component": "Text", "text": f"Direct {sid}"}
                        ],
                    },
                },
            ]
            return types.SimpleNamespace(
                text=f"<a2ui-json>\n{json.dumps(payload)}\n</a2ui-json>",
                prompt_tokens=10,
                output_tokens=10,
            )
        return types.SimpleNamespace(
            text='<a2ui>\nroot = Text(text="Express")\n</a2ui>',
            prompt_tokens=10,
            output_tokens=10,
        )

    renderers = PlaygroundRenderers(backend=MockDecisionModel(), llm=fake_llm)
    agent = PlaygroundAgent(renderers)
    await agent.handle_text_turn("/compare", context_id="ctx-cmp")
    res = await agent.handle_text_turn(
        "What is the capital of France?",
        context_id="ctx-cmp",
        include_trace=True,
    )
    assert res.trace is not None
    assert all(c["ok"] for c in res.trace["candidates"])
    created = [
        m["createSurface"]["surfaceId"] for m in res.messages if "createSurface" in m
    ]
    assert created == ["turn-1-cascade", "turn-1-express", "turn-1-direct"]
    assert len(set(created)) == 3
    validate_payload([catalog], res.messages)

    # Direct reply targeting the wrong surfaceId is rejected.
    async def wrong_direct_llm(**_: Any) -> Any:
        payload = [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "wrong-sid",
                    "catalogId": catalog.catalog_id,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "wrong-sid",
                    "components": [{"id": "root", "component": "Text", "text": "Oops"}],
                },
            },
        ]
        return types.SimpleNamespace(
            text=f"<a2ui-json>\n{json.dumps(payload)}\n</a2ui-json>",
            prompt_tokens=10,
            output_tokens=10,
        )

    bad_renderers = PlaygroundRenderers(
        backend=MockDecisionModel(), llm=wrong_direct_llm
    )
    outcome, _ = await bad_renderers.run_baseline(
        "hello", mode=RenderMode.DIRECT, surface_id="turn-1-direct"
    )
    assert outcome.ok is False
    assert outcome.fallback_reason == "parse_error"
    assert "wrong-sid" in (outcome.error or "")


@pytest.mark.asyncio
async def test_multi_turn_session_validates_in_single_renderer_state() -> None:
    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.core.schema import ProtocolVersion
    from a2ui.utils import RendererState

    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    agent = _make_agent()

    for prompt in (
        "/help",
        "/trace",
        "What is the capital of France?",
        "Show host health dashboard",
        "/help",
        "/trace",
    ):
        res = await agent.handle_text_turn(prompt, context_id="ctx-multi")
        state.commit(res.messages)

    assert "main" in state.surface_catalogs


@pytest.mark.asyncio
async def test_custom_gemini_decision_url_does_not_leak_vendor_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx
    from a2ui.experimental.decision import DecisionBatch, DecisionQuestion, QuestionKind
    from renderers import _build_gemini_backend

    seen_headers: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append({k.lower(): v for k, v in request.headers.items()})
        return httpx.Response(
            200,
            json={"answers": {"q1": {"probabilities": {"a": 0.8, "b": 0.2}}}},
        )

    monkeypatch.setenv("GEMINI_API_KEY", "REAL-GEMINI-KEY")
    monkeypatch.setenv("GEMINI_DECISION_URL", "http://127.0.0.1:9999/v1beta/decisions")
    monkeypatch.delenv("A2UI_DECISION_BACKEND", raising=False)
    monkeypatch.delenv("A2UI_DECISION_AUTH", raising=False)
    monkeypatch.delenv("A2UI_DECISION_TOKEN", raising=False)

    backend = _build_gemini_backend()
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        backend._client = client  # type: ignore[attr-defined]
        await backend.answer(
            DecisionBatch(
                state="test",
                questions=(
                    DecisionQuestion(
                        id="q1",
                        kind=QuestionKind.CHOICE,
                        prompt="Pick",
                        options=("a", "b"),
                    ),
                ),
            )
        )
    assert seen_headers
    assert "x-goog-api-key" not in seen_headers[0]
    assert "authorization" not in seen_headers[0]


@pytest.mark.asyncio
async def test_step_zero_single_token_logprob_keeps_sharp_distribution() -> None:
    import httpx
    from adapters import StepZeroLogprobAdapter
    from a2ui.experimental.decision import DecisionBatch, DecisionQuestion, QuestionKind

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"choices": [{"logprobs": {"top_logprobs": [{"A": -0.0001}]}}]},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = StepZeroLogprobAdapter(
            "http://127.0.0.1:8000/v1/completions",
            model="step0-test",
            client=client,
        )
        answers = await adapter.answer(
            DecisionBatch(
                state="test",
                questions=(
                    DecisionQuestion(
                        id="q1",
                        kind=QuestionKind.CHOICE,
                        prompt="Pick widget",
                        options=("card", "table", "chart"),
                    ),
                ),
            )
        )
    probs = answers[0].distribution.probabilities
    assert probs["card"] > 0.9
    assert (answers[0].distribution.top_logit_margin or 0.0) > 5.0


@pytest.mark.asyncio
async def test_empty_choice_probabilities_raise_decision_model_error_and_fail_cascade() -> (
    None
):
    import httpx
    from adapters import JevDecisionAdapter
    from a2ui.experimental.decision import (
        DecisionBatch,
        DecisionModelError,
        DecisionQuestion,
        QuestionKind,
    )

    q = DecisionQuestion(
        id="select:q1",
        kind=QuestionKind.CHOICE,
        prompt="Pick",
        options=("a", "b"),
    )
    batch = DecisionBatch(state="test", questions=(q,))

    for url, body in (
        ("http://127.0.0.1:9000/v1/systemone", {"answers": {"select:q1": {}}}),
        (
            "http://127.0.0.1:9000/v1/systemone",
            {"answers": {"select:q1": {"probabilities": {}}}},
        ),
        (
            "http://127.0.0.1:9000/v1/decisions",
            {"answers": [{"id": "select:q1"}]},
        ),
        (
            "http://127.0.0.1:9000/v1/decisions",
            {"answers": [{"id": "select:q1", "probabilities": {}}]},
        ),
    ):
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _req, _body=body: httpx.Response(200, json=_body)
            )
        ) as client:
            adapter = JevDecisionAdapter(url, client=client)
            with pytest.raises(DecisionModelError, match="no usable probabilities"):
                await adapter.answer(batch)

    # End-to-end in PlaygroundRenderers: empty choice probabilities produce ok=False status card.
    def systemone_empty_choice(request: httpx.Request) -> httpx.Response:
        req_body = json.loads(request.content.decode("utf-8"))
        answers: dict[str, Any] = {}
        for q_item in req_body.get("questions", []):
            qid = q_item["id"]
            if q_item.get("type") == "noul":
                answers[qid] = {"noul": 0.9}
            else:
                answers[qid] = {"probabilities": {}}
        return httpx.Response(200, json={"answers": answers})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(systemone_empty_choice)
    ) as client:
        adapter = JevDecisionAdapter(
            "http://127.0.0.1:9000/v1/systemone", client=client
        )
        renderers = PlaygroundRenderers(backend=adapter)
        outcome, _ = await renderers.run_cascade(
            "Show host health dashboard for prod-1 cpu spike",
            surface_id="main",
        )
    assert outcome.ok is False
    assert outcome.error is not None


@pytest.mark.asyncio
async def test_pasted_json_with_version_and_action_not_misclassified() -> None:
    from a2a.types import DataPart, Part
    from agent_executor import _extract_incoming_request

    pasted = {"version": "2.4.1", "action": "rollback", "service": "checkout"}
    rpc, actions, text, payload = _extract_incoming_request(
        [Part(root=DataPart(data=pasted))]
    )
    assert rpc == []
    assert actions == []
    assert text == ""
    assert payload == pasted


@pytest.mark.asyncio
async def test_runtime_draining_closes_retired_backends_and_rotated_prose_clients(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sys
    import types

    closed_backends: list[str] = []

    class _ClosableBackend:
        backend_kind = "mock"
        model_id = "closable"
        endpoint_url = None

        def __init__(self, tag: str) -> None:
            self._tag = tag

        async def answer(self, batch: Any, **_: Any) -> tuple[Any, ...]:
            del batch
            return ()

        async def aclose(self) -> None:
            closed_backends.append(self._tag)

    renderers = PlaygroundRenderers()
    b1 = _ClosableBackend("b1")
    renderers._session_backends["s1"] = b1  # type: ignore[assignment]
    renderers.release_session("s1")
    assert b1 in renderers._retired_backends
    await renderers.drain_retired_backends()
    assert closed_backends == ["b1"]
    assert renderers._retired_backends == []

    # Rotating prose genai.Client retires the old client and awaits aio.aclose() on drain.
    closed_prose: list[dict[str, Any]] = []

    class _FakeAio:

        def __init__(self, cfg: dict[str, Any]) -> None:
            self._cfg = cfg

        async def aclose(self) -> None:
            closed_prose.append(self._cfg)

    class _FakeClient:

        def __init__(self, **kwargs: Any) -> None:
            self.aio = _FakeAio(kwargs)

    fake_google = types.ModuleType("google")
    fake_genai = types.ModuleType("google.genai")
    fake_genai.Client = _FakeClient  # type: ignore[attr-defined]
    fake_google.genai = fake_genai  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "google", fake_google)
    monkeypatch.setitem(sys.modules, "google.genai", fake_genai)

    renderers._get_prose_genai_client(use_vertexai=False, api_key="key-1")
    renderers._get_prose_genai_client(use_vertexai=False, api_key="key-2")
    assert len(renderers._retired_prose_clients) == 1
    await renderers.drain_retired_backends()
    assert closed_prose == [{"api_key": "key-1"}]
    await renderers.aclose()
    assert closed_prose == [{"api_key": "key-1"}, {"api_key": "key-2"}]
