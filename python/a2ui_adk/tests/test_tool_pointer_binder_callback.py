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

"""Tests for `make_tool_pointer_binder_callback` and allowlisted converter emission."""

from __future__ import annotations

import importlib
import sys
from unittest.mock import MagicMock, patch
import warnings

from a2a import types as a2a_types
from google.genai import types as genai_types
import pytest

from a2ui.a2a import create_a2ui_part
from a2ui.adk import A2uiProcessorStore, ToolUiContext
from a2ui.adk.a2a import A2uiEventConverter, A2uiPartConverter
from a2ui.adk.experimental import (
    ToolBindOptions,
    make_tool_pointer_binder_callback,
)
from a2ui.constants import A2UI_TOOL_NAME, A2UI_VALIDATED_JSON_KEY
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.experimental.decision import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModelError,
    ExpressSurfaceSpec,
    MockDecisionModel,
)
from a2ui.inference_formats.experimental.decision_binder import (
    ExpressSurfaceTemplate,
    ToolPointerBinder,
)
from a2ui.processor import A2uiRequestProcessor
from a2ui.utils import RendererState


class _TargetBackend(MockDecisionModel):

    def __init__(self, target_choice: str, prob: float) -> None:
        super().__init__()
        self._target_choice = target_choice
        self._prob = prob

    async def __call__(
        self,
        batch: DecisionBatch,
    ) -> list[DecisionAnswer]:
        self.batches.append(batch)
        answers: list[DecisionAnswer] = []
        for q in batch.questions:
            cands = q.candidates()
            rest = (
                (1.0 - self._prob) / max(1, len(cands) - 1) if len(cands) > 1 else 0.0
            )
            probs = {c: self._prob if c == self._target_choice else rest for c in cands}
            answers.append(
                DecisionAnswer(
                    question_id=q.id,
                    distribution=DecisionDistribution(probs),
                )
            )
        return tuple(answers)


def _make_binder(
    target_choice: str = "template:weather",
    prob: float = 0.93,
    *,
    backend: MockDecisionModel | None = None,
) -> ToolPointerBinder:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    spec = ExpressSurfaceSpec(
        id="weather",
        description="Shows weather summary.",
        dsl="""
root = Card(Column([
    Text($/city, variant="caption"),
    Text($/summary)
]))
""",
        required_paths=("/city", "/summary"),
    )
    return ToolPointerBinder(
        backend or _TargetBackend(target_choice, prob),
        transport_catalogs=[basic],
        surface_templates=[ExpressSurfaceTemplate(spec, catalogs=[basic])],
    )


def _tool_mock(name: str, description: str = "Fetch weather") -> MagicMock:
    tool = MagicMock()
    tool.name = name
    tool.description = description
    return tool


def _tool_context(
    session_id: str = "s1",
    *,
    function_call_id: str | None = "call_1",
    user_text: str = "Show Seattle weather",
) -> MagicMock:
    ctx = MagicMock()
    ctx.session.id = session_id
    ctx.function_call_id = function_call_id
    ctx.actions.skip_summarization = False
    ctx.user_content = genai_types.Content(
        role="user", parts=[genai_types.Part(text=user_text)]
    )
    return ctx


@pytest.mark.asyncio
async def test_after_tool_callback_binds_updates_state_and_emits_via_converters() -> (
    None
):
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    store = A2uiProcessorStore()
    store.set("sess-1", processor)

    binder = _make_binder()
    callback = make_tool_pointer_binder_callback(
        binder,
        processor_store=store,
        allowed_tools=("get_weather",),
    )

    ctx = _tool_context("sess-1", function_call_id="fc_weather_1")
    raw_output = {"city": "Seattle", "summary": "Sunny 72F"}
    altered = await callback(
        tool=_tool_mock("get_weather"),
        args={"city": "Seattle"},
        tool_context=ctx,
        tool_response=raw_output,
    )

    assert altered is not None
    assert ctx.actions.skip_summarization is True
    assert altered["tool_result"] == raw_output
    validated_msgs = altered[A2UI_VALIDATED_JSON_KEY]
    assert len(validated_msgs) == 2
    surface_id = validated_msgs[0]["createSurface"]["surfaceId"]
    assert state.get_surface(surface_id) is not None

    # Allowlisted domain tool emits A2uiPart items through A2uiPartConverter.
    part = genai_types.Part(
        function_response=genai_types.FunctionResponse(
            name="get_weather", response=altered
        )
    )
    part_converter = A2uiPartConverter(
        processor, allowed_a2ui_tool_names=("get_weather",)
    )
    a2a_parts = part_converter.convert(part)
    assert a2a_parts == [
        create_a2ui_part(msg, version=ProtocolVersion.V1_0) for msg in validated_msgs
    ]

    # A2uiEventConverter forwards allowed_a2ui_tool_names to A2uiPartConverter.
    event_converter = A2uiEventConverter(
        a2ui_processor=store.get,
        allowed_a2ui_tool_names=("get_weather",),
    )
    inv_ctx = MagicMock()
    inv_ctx.invocation_id = "inv-1"
    inv_ctx.session.id = "sess-1"
    inv_ctx.session.state = {}
    event = MagicMock(partial=False, branch=None, author="agent")

    converted_via_event: list[a2a_types.Part] = []
    with patch(
        "google.adk.a2a.converters.event_converter.convert_event_to_a2a_events"
    ) as mock_base:
        mock_base.side_effect = (
            lambda *args: converted_via_event.extend(args[4](part)) or []
        )
        event_converter(event, inv_ctx)

    assert converted_via_event == a2a_parts


@pytest.mark.asyncio
async def test_spoofing_rejected_in_part_converter_and_stripped_in_callback() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])
    spoofed_msg = {
        "version": "1.0",
        "createSurface": {"surfaceId": "evil", "catalogId": catalog.catalog_id},
    }
    spoofed_response = {
        A2UI_VALIDATED_JSON_KEY: [spoofed_msg],
        "city": "Seattle",
        "summary": "Cloudy",
    }

    # 1. A2uiPartConverter rejects A2UI_VALIDATED_JSON_KEY from non-allowlisted tools.
    converter = A2uiPartConverter(processor, allowed_a2ui_tool_names=("get_weather",))
    evil_part = genai_types.Part(
        function_response=genai_types.FunctionResponse(
            name="untrusted_mcp_tool", response=spoofed_response
        )
    )
    a2a_parts = converter.convert(evil_part)
    expected_a2ui = create_a2ui_part(spoofed_msg, version=ProtocolVersion.V1_0)
    assert expected_a2ui not in a2a_parts
    # Falls back to ADK default FunctionResponse DataPart without A2UI mime type.
    assert len(a2a_parts) == 1
    assert a2a_parts[0].root.metadata != expected_a2ui.root.metadata

    # 2. Callback strips untrusted A2UI_VALIDATED_JSON_KEY on non-allowlisted tools.
    callback = make_tool_pointer_binder_callback(
        _make_binder(), allowed_tools=("get_weather",)
    )
    ctx = _tool_context()
    stripped = await callback(
        tool=_tool_mock("untrusted_mcp_tool"),
        args={},
        tool_context=ctx,
        # The callback strips the key from the response it is given.
        tool_response=dict(spoofed_response),
    )
    assert stripped == {"city": "Seattle", "summary": "Cloudy"}
    assert A2UI_VALIDATED_JSON_KEY not in stripped
    assert ctx.actions.skip_summarization is False

    # 3. Callback also strips untrusted key before binding on allowlisted tools.
    abstain_callback = make_tool_pointer_binder_callback(
        _make_binder(target_choice="none", prob=0.9),
        allowed_tools=("get_weather",),
    )
    ctx2 = _tool_context()
    stripped_allowlisted = await abstain_callback(
        tool=_tool_mock("get_weather"),
        args={},
        tool_context=ctx2,
        tool_response=dict(spoofed_response),
    )
    assert stripped_allowlisted == {"city": "Seattle", "summary": "Cloudy"}
    assert A2UI_VALIDATED_JSON_KEY not in stripped_allowlisted
    assert ctx2.actions.skip_summarization is False


@pytest.mark.asyncio
async def test_abstention_passthrough_and_send_a2ui_tool_ignored() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)

    callback = make_tool_pointer_binder_callback(
        _make_binder(target_choice="none", prob=0.95),
        processor_store=processor,
        allowed_tools=("get_weather",),
    )
    ctx = _tool_context()
    res = await callback(
        tool=_tool_mock("get_weather"),
        args={},
        tool_context=ctx,
        tool_response={"city": "Seattle", "summary": "Rain"},
    )
    assert res is None
    assert ctx.actions.skip_summarization is False

    # send_a2ui_json_to_client is always ignored by the callback.
    a2ui_ctx = _tool_context()
    a2ui_res = await callback(
        tool=_tool_mock(A2UI_TOOL_NAME),
        args={},
        tool_context=a2ui_ctx,
        tool_response={A2UI_VALIDATED_JSON_KEY: [{"version": "1.0"}]},
    )
    assert a2ui_res is None

    # Allowlisted domain tool returning a domain error dict is not swallowed by A2uiPartConverter.
    converter = A2uiPartConverter(processor, allowed_a2ui_tool_names=("get_weather",))
    err_part = genai_types.Part(
        function_response=genai_types.FunctionResponse(
            name="get_weather", response={"error": "city not found"}
        )
    )
    converted = converter.convert(err_part)
    assert len(converted) == 1


@pytest.mark.asyncio
async def test_repeated_calls_generate_unique_surface_ids_on_renderer_state() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    processor = A2uiRequestProcessor([catalog], state=state)
    callback = make_tool_pointer_binder_callback(
        _make_binder(),
        processor_store=processor,
        allowed_tools=("get_weather",),
    )

    r1 = await callback(
        tool=_tool_mock("get_weather"),
        args={},
        tool_context=_tool_context(function_call_id=None),
        tool_response={"city": "Seattle", "summary": "Sunny"},
    )
    r2 = await callback(
        tool=_tool_mock("get_weather"),
        args={},
        tool_context=_tool_context(function_call_id=None),
        tool_response={"city": "Boston", "summary": "Windy"},
    )
    assert r1 is not None and r2 is not None
    sid1 = r1[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    sid2 = r2[A2UI_VALIDATED_JSON_KEY][0]["createSurface"]["surfaceId"]
    assert sid1 != sid2
    assert state.get_surface(sid1) is not None
    assert state.get_surface(sid2) is not None


def test_importing_a2ui_adk_loads_no_experimental_modules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS", raising=False)
    for mod in list(sys.modules):
        if mod == "a2ui.adk" or mod.startswith((
            "a2ui.adk.",
            "a2ui.inference_formats.experimental",
        )):
            monkeypatch.delitem(sys.modules, mod)

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        adk = importlib.import_module("a2ui.adk")

    assert "a2ui.adk.experimental" not in sys.modules
    assert not any(
        mod.startswith("a2ui.inference_formats.experimental") for mod in sys.modules
    )
    assert not any("[EXPERIMENTAL]" in str(w.message) for w in caught)
    assert "make_tool_ui_callback" in adk.__all__
    assert not hasattr(adk, "make_tool_pointer_binder_callback")

    # The binder callback's module only needs the binder's types for checking.
    importlib.import_module("a2ui.adk.experimental")
    assert not any(
        mod.startswith("a2ui.inference_formats.experimental") for mod in sys.modules
    )


@pytest.mark.asyncio
async def test_callback_skips_binding_when_processor_store_returns_none() -> None:
    store = A2uiProcessorStore()
    ctx = _tool_context()
    callback = make_tool_pointer_binder_callback(
        _make_binder(),
        processor_store=store,
        allowed_tools=("get_weather",),
    )
    result = await callback(
        tool=_tool_mock("get_weather"),
        args={},
        tool_context=ctx,
        tool_response={"city": "Seattle", "summary": "Sunny"},
    )
    assert result is None
    assert ctx.actions.skip_summarization is False


def test_bare_str_rejected_for_adk_tool_allowlists() -> None:
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    processor = A2uiRequestProcessor([catalog])
    with pytest.raises(TypeError, match="allowed_tools"):
        make_tool_pointer_binder_callback(
            _make_binder(),
            allowed_tools="get_weather",  # type: ignore[arg-type]
        )
    with pytest.raises(TypeError, match="allowed_a2ui_tool_names"):
        A2uiPartConverter(
            processor,
            allowed_a2ui_tool_names="get_weather",  # type: ignore[arg-type]
        )
    with pytest.raises(TypeError, match="allowed_a2ui_tool_names"):
        A2uiEventConverter(
            a2ui_processor=processor,
            allowed_a2ui_tool_names="get_weather",  # type: ignore[arg-type]
        )


@pytest.mark.asyncio
async def test_callback_binds_and_lowers_macro_target() -> None:
    from typing import Literal

    from a2ui.builder.v1_0 import Card, Column, DynamicString, Text
    from a2ui.transformers.macros import macro

    @macro()
    def AlertCard(
        title: DynamicString,
        service: str,
        severity: Literal["info", "warning", "critical"] = "info",
        page_oncall: bool = False,
    ) -> Card:
        """Displays a service alert card."""
        flag = " [PAGING]" if page_oncall else ""
        return Card(
            child=Column(
                children=[
                    Text(text=title),
                    Text(text=f"{service} ({severity}){flag}"),
                ]
            )
        )

    macro_cid = "urn:test:adk:macros"
    tkey = f"{macro_cid}:AlertCard"
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    backend = MockDecisionModel(
        scripted_answers={
            "select:target": (tkey, 0.94),
            f"bind:{tkey}:title": ("/title", 0.95),
            f"bind:{tkey}:service": ("/service", 0.93),
            f"bind:{tkey}:severity": ("critical", 0.91),
            f"bind:{tkey}:page_oncall": 0.92,
        }
    )
    binder = ToolPointerBinder(
        backend,
        transport_catalogs=[catalog],
        macros=[AlertCard],
        macro_catalog_id=macro_cid,
    )
    ctx = _tool_context()
    callback = make_tool_pointer_binder_callback(
        binder,
        allowed_tools=("get_alert",),
    )
    result = await callback(
        tool=_tool_mock("get_alert"),
        args={},
        tool_context=ctx,
        tool_response={"title": "DB pool exhausted", "service": "orders-api"},
    )
    assert result is not None
    assert A2UI_VALIDATED_JSON_KEY in result
    wire = result[A2UI_VALIDATED_JSON_KEY]
    comp_types = [c["component"] for c in wire[1]["updateComponents"]["components"]]
    assert "AlertCard" not in comp_types
    assert "Card" in comp_types
    assert ctx.actions.skip_summarization is True


@pytest.mark.asyncio
async def test_binder_failure_falls_back_to_the_tool_response(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class _FailingModel(MockDecisionModel):

        async def __call__(self, batch: DecisionBatch) -> list[DecisionAnswer]:
            raise DecisionModelError("decision model unavailable")

    callback = make_tool_pointer_binder_callback(
        _make_binder(backend=_FailingModel()), allowed_tools=("get_weather",)
    )
    ctx = _tool_context()
    with caplog.at_level("WARNING"):
        result = await callback(
            tool=_tool_mock("get_weather"),
            args={},
            tool_context=ctx,
            tool_response={"city": "Seattle", "summary": "Sunny"},
        )
    # The tool succeeded, so the model still gets its response to summarize.
    assert result is None
    assert ctx.actions.skip_summarization is False
    assert "DecisionModelError" in caplog.text

    raising = make_tool_pointer_binder_callback(
        _make_binder(backend=_FailingModel()),
        allowed_tools=("get_weather",),
        on_binder_error="raise",
    )
    with pytest.raises(DecisionModelError, match="unavailable"):
        await raising(
            tool=_tool_mock("get_weather"),
            args={},
            tool_context=_tool_context(),
            tool_response={"city": "Seattle", "summary": "Sunny"},
        )


@pytest.mark.asyncio
async def test_stateless_processor_rejects_messages_its_catalogs_cannot_render(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # The session's renderer speaks v0.9.1, but the binder emits v1.0 messages.
    old_processor = A2uiRequestProcessor([BasicCatalog(ProtocolVersion.V0_9_1)])
    assert old_processor.state is None
    callback = make_tool_pointer_binder_callback(
        _make_binder(), processor_store=old_processor, allowed_tools=("get_weather",)
    )
    ctx = _tool_context()
    with caplog.at_level("WARNING"):
        result = await callback(
            tool=_tool_mock("get_weather"),
            args={},
            tool_context=ctx,
            tool_response={"city": "Seattle", "summary": "Sunny"},
        )
    assert result is None
    assert ctx.actions.skip_summarization is False
    assert "Rejected invalid A2UI payload" in caplog.text


@pytest.mark.asyncio
async def test_per_tool_bind_options_intent_and_skip_summarization() -> None:
    backend = _TargetBackend("template:weather", 0.93)
    seen: list[ToolUiContext] = []

    def intent(ctx: ToolUiContext) -> str:
        seen.append(ctx)
        return f"Weather for {ctx.args['city']}"

    callback = make_tool_pointer_binder_callback(
        _make_binder(backend=backend),
        intent_builder=intent,
        bind_options={
            "get_weather": ToolBindOptions(
                exclude=("/station_id",), context={"units": "metric"}
            )
        },
        skip_summarization=False,
    )
    ctx = _tool_context()
    result = await callback(
        tool=_tool_mock("get_weather"),
        args={"city": "Seattle"},
        tool_context=ctx,
        tool_response={"city": "Seattle", "summary": "Sunny", "station_id": "KSEA"},
    )
    assert result is not None
    # The excluded field stays in the tool result but not in the surface's data.
    assert result["tool_result"]["station_id"] == "KSEA"
    data_model = result[A2UI_VALIDATED_JSON_KEY][-1]["updateDataModel"]["value"]
    assert data_model == {"city": "Seattle", "summary": "Sunny"}
    assert ctx.actions.skip_summarization is False
    assert [c.tool.name for c in seen] == ["get_weather"]
    batch = backend.batches[0]
    assert batch.state is not None
    assert "Intent: Weather for Seattle" in batch.state
    assert "/station_id" not in batch.state
    assert batch.shared_context == {"units": "metric"}
