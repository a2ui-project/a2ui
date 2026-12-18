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

"""Unit tests for the catalog-agnostic `a2ui.experimental.decision.format` pipeline."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
import json
from pathlib import Path
from typing import Any

import pytest

from a2ui.agent import (
    A2uiCompilationError,
    A2uiPart,
    ComponentPruningTransformer,
    FileSystemCatalogProvider,
    RendererState,
    TextPart,
    macro,
    to_message_dicts,
)
from a2ui.builder.v1_0 import Action, Button, Column, DynamicString, Image, Row, Text
from a2ui.core import A2uiParseError, A2uiValidationError, CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import AgentToRendererMessage
from a2ui.experimental.decision import (
    ActionSpec,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionQuestion,
    MockDecisionModel,
    QuestionKind,
    answer_from_distribution,
)
from a2ui.experimental.decision.binder import BinderConfig
from a2ui.experimental.decision.cascade import CascadeConfig
from a2ui.experimental.decision.format import (
    CatalogPreset,
    ComposedDecisionSynthesizer,
    DecisionBlock,
    DecisionFormat,
    DecisionFormatConfig,
    DecisionFormatFactory,
    DecisionParser,
    DecisionPromptGenerator,
    DecisionRenderTool,
    PlanCache,
    SynthesisResult,
)
from a2ui.experimental.decision.gated import GatedTemplateSpec

pytestmark = pytest.mark.filterwarnings("ignore::UserWarning")

REPO_ROOT = Path(__file__).resolve().parents[3]
MCP_CATALOG_PATH = REPO_ROOT / "catalogs" / "mcp" / "v1" / "catalog.json"
SECRET = "sk-live-0123456789"


@macro()
def Headline(text: DynamicString, subtitle: DynamicString | None = None) -> Column:
    """Shows a heading with an optional subtitle."""
    children: list[Any] = [Text(text=text)]
    if subtitle is not None:
        children.append(Text(text=subtitle))
    return Column(children=children)


@macro()
def FactList(values: list[DynamicString], labels: list[str] | None = None) -> Column:
    """Lists labeled facts, one row per value."""
    rows: list[Any] = []
    for idx, value in enumerate(values):
        label = labels[idx] if labels is not None and idx < len(labels) else ""
        rows.append(Row(children=[Text(text=label), Text(text=value)]))
    return Column(children=rows)


@macro()
def ActionRow(actions: list[Action], labels: list[str] | None = None) -> Row:
    """Shows one button per action."""
    names = list(labels or [])
    return Row(
        children=[
            Button(
                child=Text(text=names[idx] if idx < len(names) else "Go"),
                action=action,
            )
            for idx, action in enumerate(actions)
        ]
    )


@macro()
def Gallery(url: DynamicString) -> Row:
    """Shows one picture."""
    return Row(children=[Image(url=url)])


_GATE = {"extensions": {"a2ui_gate": {"condition": "Does the user need buttons?"}}}

SUMMARY = GatedTemplateSpec(
    id="summary",
    description="A headline with labeled facts and optional action buttons.",
    components=(
        {"id": "root", "component": "Column", "children": ["head", "facts", "acts"]},
        {"id": "head", "component": "Headline"},
        {"id": "facts", "component": "FactList"},
        {"id": "acts", "component": "ActionRow", "@metadata": _GATE},
    ),
)
GALLERY = GatedTemplateSpec(
    id="gallery",
    description="A picture gallery.",
    components=(
        {"id": "root", "component": "Column", "children": ["pics"]},
        {"id": "pics", "component": "Gallery"},
    ),
)


def _basic() -> CatalogApi:
    return BasicCatalog("v1.0")


def _preset(catalog: CatalogApi) -> CatalogPreset:
    return CatalogPreset(
        catalog_id=catalog.catalog_id,
        macros=(Headline, FactList, ActionRow, Gallery),
        templates=(SUMMARY, GALLERY),
        required_primitives={
            "Headline": frozenset({"Column", "Text"}),
            "FactList": frozenset({"Column", "Row", "Text"}),
            "ActionRow": frozenset({"Row", "Button", "Text"}),
            "Gallery": frozenset({"Row", "Image"}),
        },
    )


def _mcp() -> CatalogApi:
    return FileSystemCatalogProvider(str(MCP_CATALOG_PATH)).load()


def _default_score(question: DecisionQuestion) -> DecisionDistribution:
    """Says yes to booleans (except `need:*` capability gates) and picks first choice."""
    if question.kind is QuestionKind.BOOLEAN:
        if question.id.startswith("need:"):
            return DecisionDistribution({"yes": 0.1, "no": 0.9})
        return DecisionDistribution({"yes": 0.9, "no": 0.1})
    candidates = question.candidates()
    rest = 0.1 / max(1, len(candidates) - 1)
    return DecisionDistribution(
        {c: 0.9 if i == 0 else rest for i, c in enumerate(candidates)}
    )


def _model(answers: Mapping[str, Any] | None = None) -> MockDecisionModel:
    """Scripts answers by question ID and defaults the rest via `_default_score`."""
    return MockDecisionModel(
        scripted_answers=dict(answers or {}), scorer=_default_score
    )


def _template_model(answers: Mapping[str, Any] | None = None) -> MockDecisionModel:
    return _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": ("summary", 0.9),
        **(answers or {}),
    })


def _mcp_model(
    target: str, answers: Mapping[str, Any] | None = None
) -> MockDecisionModel:
    return _model({
        "select:target": (target, 0.9),
        f"bind:{target}:htmlContent": "/html",
        **(answers or {}),
    })


def _dicts(messages: Sequence[AgentToRendererMessage]) -> list[dict[str, Any]]:
    return to_message_dicts(list(messages))


def _components(result: SynthesisResult) -> list[dict[str, Any]]:
    for msg in _dicts(result.messages):
        body = msg.get("updateComponents") or msg.get("createSurface") or {}
        if body.get("components"):
            return list(body["components"])
    return []


def _data_value(result: SynthesisResult) -> Any:
    for msg in _dicts(result.messages):
        if "updateDataModel" in msg:
            return msg["updateDataModel"]["value"]
    return None


def _all_prompt_text(model: MockDecisionModel) -> str:
    chunks: list[str] = []
    for batch in model.batches:
        chunks.append(batch.state or "")
        chunks.append(json.dumps(batch.shared_context, default=str))
        for q in batch.questions:
            chunks.extend([q.prompt, *q.options, *q.option_texts])
    return "\n".join(chunks)


def _profile_block(**overrides: Any) -> DecisionBlock:
    raw: dict[str, Any] = {
        "surfaceId": "profile",
        "intent": "Show the engineer's profile",
        "title": "Profile",
        "payload": {"name": "Ada", "role": "Engineer", "apiKey": SECRET},
    }
    raw.update(overrides)
    return DecisionBlock.from_mapping(raw)


def _route_template_options(batch: DecisionBatch) -> tuple[str, ...]:
    question = next(q for q in batch.questions if q.id == "route:template")
    return question.options


@pytest.mark.asyncio
async def test_preset_synthesis_uses_at_most_two_decision_calls() -> None:
    basic = _basic()
    model = _template_model()
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)]
    )

    result = await synth.synthesize(
        _profile_block(actions={"edit": "Edit profile"}),
        renderer_state=RendererState([basic]),
    )

    assert result.tier == "template"
    assert result.template_id == "summary"
    assert result.decision_calls == len(model.batches) == 2
    assert result.decision_calls <= 2
    assert result.decision_latency_ms >= 0.0
    # Call 1 kept the per-component prune questions out of the batch.
    assert not any(q.id.startswith("prune:") for q in model.batches[0].questions)
    # Call 2 combined the gate question with every slot question.
    call2_ids = {q.id for q in model.batches[1].questions}
    assert "gate:0" in call2_ids
    assert any(qid.startswith("slot:") for qid in call2_ids)
    types = {c["component"] for c in _components(result)}
    assert types <= set(basic.components)
    assert {"Button", "Row", "Text"} <= types
    keys = [next(k for k in m if k != "version") for m in _dicts(result.messages)]
    assert keys == ["createSurface", "updateComponents", "updateDataModel"]
    assert all(m["version"] == "1.0" for m in _dicts(result.messages))


@pytest.mark.asyncio
async def test_closed_gate_and_unbindable_slot_prune_components() -> None:
    basic = _basic()
    model = _template_model({"gate:0": 0.05})
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)]
    )

    result = await synth.synthesize(_profile_block(actions={"edit": "Edit"}))

    assert result.tier == "template"
    assert "Button" not in {c["component"] for c in _components(result)}


@pytest.mark.asyncio
async def test_zero_config_mcp_app_binds_through_template_catalogs() -> None:
    mcp = _mcp()
    target = f"{mcp.catalog_id}:McpApp"
    model = _mcp_model(target)
    synth = ComposedDecisionSynthesizer(model, catalogs=[mcp])

    result = await synth.synthesize(
        DecisionBlock.from_mapping({
            "surfaceId": "app",
            "intent": "Run the demo app",
            "payload": {"html": "<p>hello</p>", "appTitle": "Demo"},
        })
    )

    assert result.tier == "direct_binding"
    assert result.template_id == target
    assert result.decision_calls == 1
    (root,) = _components(result)
    assert root["component"] == "McpApp"
    assert root["htmlContent"] == {"@path": "/html"}
    assert "allowedTools" not in root


@pytest.mark.asyncio
async def test_pruned_catalog_drops_presets_missing_required_primitives() -> None:
    basic = _basic()
    pruned = ComponentPruningTransformer(
        [name for name in basic.components if name != "Image"]
    ).transform(basic)
    model = _template_model()
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[pruned], presets=[_preset(pruned)]
    )

    assert synth.template_ids == ("summary",)
    result = await synth.synthesize(_profile_block())

    assert result.tier == "template"
    assert _route_template_options(model.batches[0]) == ("summary",)


@pytest.mark.asyncio
async def test_text_only_route_escalates_to_direct_binding() -> None:
    basic, mcp = _basic(), _mcp()
    target = f"{mcp.catalog_id}:McpApp"
    model = _mcp_model(target, {"gate:needs_ui": 0.1})
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic, mcp],
        presets=[_preset(basic)],
        config=DecisionFormatConfig(
            cascade_config=CascadeConfig(needs_ui_threshold=0.5)
        ),
    )

    result = await synth.synthesize(
        DecisionBlock.from_mapping({
            "surfaceId": "app",
            "intent": "Run the demo app",
            "payload": {"html": "<p>hello</p>"},
        })
    )

    assert result.tier == "direct_binding"
    assert result.decision_calls == 2
    assert _components(result)[0]["component"] == "McpApp"


@pytest.mark.asyncio
async def test_text_only_route_without_tier_two_or_three_raises() -> None:
    basic = _basic()
    synth = ComposedDecisionSynthesizer(
        _model({"gate:needs_ui": 0.1}),
        catalogs=[basic],
        presets=[_preset(basic)],
        config=DecisionFormatConfig(
            cascade_config=CascadeConfig(needs_ui_threshold=0.5)
        ),
    )

    with pytest.raises(A2uiCompilationError, match="profile"):
        await synth.synthesize(_profile_block())


@pytest.mark.asyncio
async def test_plan_cache_emits_data_only_update_with_zero_calls() -> None:
    basic = _basic()
    state = RendererState([basic])
    model = _template_model()
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)]
    )
    await synth.synthesize(_profile_block(), renderer_state=state)
    calls_before = len(model.batches)

    result = await synth.synthesize(
        _profile_block(payload={"name": "Grace", "role": "Admiral", "apiKey": SECRET}),
        renderer_state=state,
    )

    assert result.tier == "cached"
    assert result.cached is True
    assert result.decision_calls == 0
    assert len(model.batches) == calls_before
    (msg,) = _dicts(result.messages)
    assert msg["version"] == "1.0"
    assert msg["updateDataModel"]["value"]["name"] == "Grace"
    assert SECRET not in json.dumps(msg)
    surface = state.get_surface("profile")
    assert surface is not None and surface.data_model.get("/name") == "Grace"


@pytest.mark.asyncio
async def test_replace_and_shape_change_bypass_the_plan_cache() -> None:
    basic = _basic()
    state = RendererState([basic])
    synth = ComposedDecisionSynthesizer(
        _template_model(), catalogs=[basic], presets=[_preset(basic)]
    )
    await synth.synthesize(_profile_block(), renderer_state=state)

    replaced = await synth.synthesize(
        _profile_block(replace=True), renderer_state=state
    )
    reshaped = await synth.synthesize(
        _profile_block(payload={"name": "Ada", "team": "Compilers"}),
        renderer_state=state,
    )

    assert replaced.tier == reshaped.tier == "template"
    assert "deleteSurface" in _dicts(replaced.messages)[0]
    assert "deleteSurface" in _dicts(reshaped.messages)[0]


@pytest.mark.asyncio
async def test_delete_block_emits_delete_surface_and_clears_cache() -> None:
    basic = _basic()
    state = RendererState([basic])
    synth = ComposedDecisionSynthesizer(
        _template_model(), catalogs=[basic], presets=[_preset(basic)]
    )
    await synth.synthesize(_profile_block(), renderer_state=state)

    result = await synth.synthesize(
        DecisionBlock.from_mapping({"surfaceId": "profile", "delete": True}),
        renderer_state=state,
    )

    assert result.tier == "delete"
    assert result.decision_calls == 0
    assert _dicts(result.messages) == [
        {"version": "1.0", "deleteSurface": {"surfaceId": "profile"}}
    ]
    assert state.get_surface("profile") is None
    assert synth.plan_cache.get("profile") is None


@pytest.mark.asyncio
async def test_secrets_and_excluded_paths_never_reach_prompts_or_data() -> None:
    basic = _basic()
    model = _template_model()
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)]
    )

    result = await synth.synthesize(
        _profile_block(
            payload={
                "name": "Ada",
                "password": "hunter2",
                "apiKey": SECRET,
                "internalNote": "do-not-show",
            },
            exclude=["/internalNote"],
        )
    )

    prompts = _all_prompt_text(model)
    emitted = json.dumps(_dicts(result.messages))
    for leaked in (SECRET, "hunter2", "do-not-show", "/apiKey", "/password"):
        assert leaked not in prompts
        assert leaked not in emitted
    assert _data_value(result)["name"] == "Ada"


@pytest.mark.asyncio
async def test_fallback_dsl_compiles_with_express() -> None:
    basic = _basic()
    model = _model()
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        config=DecisionFormatConfig(enable_direct_catalog_binding=False),
    )

    result = await synth.synthesize(
        DecisionBlock.from_mapping({
            "surfaceId": "note",
            "intent": "Show a note",
            "fallbackDsl": 'root = Column([t])\nt = Text("hi")',
        })
    )

    assert result.tier == "fallback_dsl"
    assert result.decision_calls == 0
    assert {c["component"] for c in _components(result)} == {"Column", "Text"}
    assert _dicts(result.messages)[0]["createSurface"]["surfaceId"] == "note"


@pytest.mark.asyncio
async def test_fallback_fn_receives_full_catalogs_by_default() -> None:
    basic = _basic()
    seen: list[tuple[CatalogApi, ...]] = []

    async def fallback(
        block: DecisionBlock, catalogs: Sequence[CatalogApi]
    ) -> Sequence[AgentToRendererMessage]:
        seen.append(tuple(catalogs))
        return _note_messages(block.surface_id, basic.catalog_id)

    synth = ComposedDecisionSynthesizer(
        _model({"route:tier": ("full_catalog", 0.9), "route:template": ("none", 0.9)}),
        catalogs=[basic],
        presets=[_preset(basic)],
        fallback_fn=fallback,
        config=DecisionFormatConfig(enable_direct_catalog_binding=False),
    )

    result = await synth.synthesize(_profile_block())

    assert result.tier == "fallback_full_catalog"
    assert result.decision_calls == 1
    assert seen == [(basic,)]


@pytest.mark.asyncio
async def test_fallback_fn_receives_pruned_catalogs_when_pruning_enabled() -> None:
    basic = _basic()
    seen: list[tuple[CatalogApi, ...]] = []

    async def fallback(
        block: DecisionBlock, catalogs: Sequence[CatalogApi]
    ) -> Sequence[AgentToRendererMessage]:
        seen.append(tuple(catalogs))
        return _note_messages(block.surface_id, basic.catalog_id)

    def score(question: DecisionQuestion) -> DecisionDistribution:
        if question.id.startswith("prune:"):
            yes = 0.9 if question.id.endswith((":Column", ":Text")) else 0.05
            return DecisionDistribution({"yes": yes, "no": 1.0 - yes})
        return _default_score(question)

    model = MockDecisionModel(
        scripted_answers={"gate:needs_ui": 0.9, "route:tier": ("pruned_catalog", 0.9)},
        scorer=score,
    )
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        fallback_fn=fallback,
        config=DecisionFormatConfig(
            enable_direct_catalog_binding=False,
            cascade_config=CascadeConfig(needs_ui_threshold=0.0),
        ),
    )

    result = await synth.synthesize(_profile_block())

    assert result.tier == "fallback_pruned_catalog"
    assert result.decision_calls == 1
    (pruned,) = seen[0]
    assert pruned.catalog_id == basic.catalog_id
    assert {"Column", "Text"} <= set(pruned.components) < set(basic.components)


@pytest.mark.asyncio
async def test_compile_async_runs_inside_a_running_event_loop() -> None:
    basic = _basic()
    fmt = DecisionFormat([basic], _template_model(), presets=[_preset(basic)])
    parser = fmt.create_parser()
    raw = json.dumps({
        "surfaceId": "profile",
        "intent": "Show the profile",
        "payload": {"name": "Ada", "role": "Engineer"},
    })

    messages = await parser.compile_async(raw)

    assert isinstance(parser, DecisionParser)
    assert "createSurface" in to_message_dicts(messages)[0]
    with pytest.raises(RuntimeError, match="compile_async"):
        parser.compile(raw)


@pytest.mark.asyncio
async def test_parse_response_async_commits_blocks_and_keeps_text() -> None:
    basic = _basic()
    state = RendererState([basic])
    parser = DecisionFormat(
        [basic], _template_model(), presets=[_preset(basic)]
    ).create_parser()
    block = {"surfaceId": "profile", "intent": "Show it", "payload": {"name": "Ada"}}

    parts = await parser.parse_response_async(
        f"Here you go.\n<a2ui>\n{json.dumps(block)}\n</a2ui>", state=state
    )

    assert isinstance(parts[0], TextPart)
    assert isinstance(parts[1], A2uiPart) and parts[1].a2ui
    assert state.get_surface("profile") is not None


@pytest.mark.asyncio
async def test_parse_response_async_rejects_unclosed_block_and_rolls_back() -> None:
    basic = _basic()
    state = RendererState([basic])
    parser = DecisionFormat(
        [basic], _template_model(), presets=[_preset(basic)]
    ).create_parser()
    block = {"surfaceId": "profile", "intent": "Show it", "payload": {"name": "Ada"}}

    with pytest.raises(A2uiParseError, match="ended inside") as excinfo:
        await parser.parse_response_async(
            f'First.\n<a2ui>\n{json.dumps(block)}\n</a2ui>\nSecond.\n<a2ui>\n{{"surfaceId": "p"',
            state=state,
        )

    partial = getattr(excinfo.value, "partial_results")
    assert [type(p) for p in partial] == [TextPart, A2uiPart, TextPart]
    assert state.surface_ids == []


def test_sync_compile_bridges_with_asyncio_run_without_a_loop() -> None:
    basic = _basic()
    parser = DecisionFormat(
        [basic], _template_model(), presets=[_preset(basic)]
    ).create_parser()

    messages = parser.compile(
        json.dumps({"surfaceId": "p", "intent": "Show", "payload": {"name": "Ada"}})
    )

    assert to_message_dicts(messages)[0]["createSurface"]["surfaceId"] == "p"
    assert parser.compile('{"surfaceId": "p"', is_final=False) == []


def test_invalid_block_json_raises_compilation_error() -> None:
    basic = _basic()
    parser = DecisionFormat([basic], _model(), presets=[_preset(basic)]).create_parser()

    with pytest.raises(A2uiCompilationError):
        parser.compile("{not json")
    with pytest.raises(A2uiCompilationError):
        parser.compile('{"intent": "missing surface id"}')


@pytest.mark.asyncio
async def test_failed_commit_rolls_back_renderer_state_atomically() -> None:
    basic = _basic()
    no_buttons = ComponentPruningTransformer(
        [name for name in basic.components if name != "Button"]
    ).transform(basic)
    state = RendererState([no_buttons])
    synth = ComposedDecisionSynthesizer(
        _template_model(), catalogs=[basic], presets=[_preset(basic)]
    )
    first = await synth.synthesize(_profile_block(), renderer_state=state)
    assert first.tier == "template"
    before = sorted(state.get_surface("profile").components_model.keys)  # type: ignore[union-attr]

    before_plan = synth.plan_cache.get("profile")
    assert before_plan is not None

    with pytest.raises(A2uiValidationError):
        await synth.synthesize(
            _profile_block(actions={"edit": "Edit"}, replace=True), renderer_state=state
        )

    surface = state.get_surface("profile")
    assert surface is not None
    assert sorted(surface.components_model.keys) == before
    assert synth.plan_cache.get("profile") == before_plan
    # The expander's surface tracking rolled back too, so the next turn succeeds.
    again = await synth.synthesize(_profile_block(replace=True), renderer_state=state)
    assert again.tier == "template"


def test_rejects_pre_v1_catalogs() -> None:
    with pytest.raises(ValueError, match="v1.0"):
        ComposedDecisionSynthesizer(_model(), catalogs=[BasicCatalog("v0.9")])
    with pytest.raises(ValueError, match="v1.0"):
        DecisionFormatFactory(_model()).create_format([BasicCatalog("v0.9")])


def test_prompt_generator_is_catalog_agnostic_and_states_rules() -> None:
    basic = _basic()
    fmt = DecisionFormatFactory(_model(), presets=[_preset(basic)]).create_format(
        [basic], examples=[_note_messages("note", basic.catalog_id)]
    )
    prompt = fmt.prompt_generator.generate()

    assert isinstance(fmt.prompt_generator, DecisionPromptGenerator)
    assert '"delete": true' in prompt
    assert 'starts with "/"' in prompt
    assert '"surfaceId": "note"' in prompt
    for name in basic.components:
        assert f'"{name}"' not in prompt


@pytest.mark.asyncio
async def test_render_tool_declares_schema_and_synthesizes() -> None:
    basic = _basic()
    synth = ComposedDecisionSynthesizer(
        _template_model(), catalogs=[basic], presets=[_preset(basic)]
    )
    tool = DecisionRenderTool(synth)

    declaration = tool.declaration()
    result = await tool(surfaceId="t1", intent="Show", payload={"name": "Ada"})

    assert declaration["name"] == "render_ui"
    assert "surfaceId" in declaration["parameters"]["properties"]
    assert result["tier"] == "template"
    assert result["messages"][0]["createSurface"]["surfaceId"] == "t1"


def test_running_loop_guard_on_parse_response() -> None:
    basic = _basic()
    parser = DecisionFormat(
        [basic], _template_model(), presets=[_preset(basic)]
    ).create_parser()

    async def call_sync() -> None:
        parser.parse_response("<a2ui>{}</a2ui>")

    with pytest.raises(RuntimeError, match="parse_response_async"):
        asyncio.run(call_sync())


def test_array_pointer_expansion_and_form_numeric_pairing() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    def answer_all(batch: Any) -> list[Any]:
        from a2ui.experimental.decision import (
            DecisionDistribution,
            QuestionKind,
            answer_from_distribution,
        )

        out = []
        for q in batch.questions:
            if q.kind is QuestionKind.BOOLEAN:
                yes_p = 0.1 if q.id.startswith("need:") else 0.9
                out.append(
                    answer_from_distribution(
                        q,
                        DecisionDistribution(
                            probabilities={"yes": yes_p, "no": 1.0 - yes_p}
                        ),
                    )
                )
            else:
                pick = "feed" if "feed" in q.options else q.options[0]
                out.append(
                    answer_from_distribution(
                        q, DecisionDistribution(probabilities={pick: 0.9})
                    )
                )
        return out

    async def model(batch: Any) -> list[Any]:
        return answer_all(batch)

    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    block = DecisionBlock(
        surface_id="s1",
        intent="Show ski resorts",
        payload={
            "resorts": [
                {"id": "sb", "name": "Snowbird", "elevation": "11,000 ft"},
                {"id": "al", "name": "Alta", "elevation": "10,500 ft"},
            ]
        },
        labels={"/resorts/0/name": "Resort Name"},
    )
    res = asyncio.run(synth.synthesize(block))
    assert res.tier == "template"
    dumped = to_message_dicts(res.messages)
    comps = dumped[1]["updateComponents"]["components"]
    list_comps = [c for c in comps if c["component"] == "List"]
    # Object array uses a native ChildList template bound to /resorts.
    assert list_comps and isinstance(list_comps[0]["children"], dict)
    assert list_comps[0]["children"]["path"] == "/resorts"
    assert "componentId" in list_comps[0]["children"]
    texts = [c.get("text") for c in comps if c["component"] == "Text"]
    assert "Resort Name" in texts
    assert {"@path": "name"} in texts
    assert {"@path": "elevation"} in texts
    # Multi-turn variable-length update hits PlanCache with 0 decision calls.
    turn2 = DecisionBlock(
        surface_id="s1",
        intent="Show ski resorts",
        payload={
            "resorts": [
                {"id": "sb", "name": "Snowbird", "elevation": "11,000 ft"},
                {"id": "al", "name": "Alta", "elevation": "10,500 ft"},
                {"id": "br", "name": "Brighton", "elevation": "10,500 ft"},
            ]
        },
        labels={"/resorts/0/name": "Resort Name"},
    )
    res2 = asyncio.run(synth.synthesize(turn2))
    assert res2.cached is True
    assert res2.decision_calls == 0


def test_multicatalog_call1_routes_to_tier2_direct_binding() -> None:
    from a2ui.experimental.decision import (
        DecisionDistribution,
        QuestionKind,
        answer_from_distribution,
    )
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    mcp = _mcp()

    async def model(batch: Any) -> list[Any]:
        out = []
        for q in batch.questions:
            if q.kind is QuestionKind.BOOLEAN:
                yes_p = 0.1 if q.id.startswith("need:") else 0.9
                out.append(
                    answer_from_distribution(
                        q,
                        DecisionDistribution(
                            probabilities={"yes": yes_p, "no": 1.0 - yes_p}
                        ),
                    )
                )
            else:
                direct_opts = [o for o in q.options if o.startswith("__direct__:")]
                pick = direct_opts[0] if direct_opts else q.options[0]
                out.append(
                    answer_from_distribution(
                        q, DecisionDistribution(probabilities={pick: 0.9})
                    )
                )
        return out

    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic, mcp], presets=[BASIC_CATALOG_PRESET]
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1",
                intent="Launch MCP weather chart app",
                payload={
                    "resourceUri": "ui://weather/chart",
                    "serverId": "weather-mcp",
                },
            )
        )
    )
    assert res.tier == "direct_binding"
    assert res.decision_calls <= 2
    dumped = to_message_dicts(res.messages)
    assert dumped[0]["createSurface"]["catalogId"] == mcp.catalog_id


def test_call1_split_mass_stays_in_tier1_when_sufficient() -> None:
    basic = _basic()
    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": {"summary": 0.52, "gallery": 0.44, "none": 0.04},
        "fit:preset_sufficient": 0.9,
    })

    async def fallback_fn(_block: DecisionBlock, _cats: Sequence[CatalogApi]) -> Any:
        raise AssertionError("fallback_fn must not run on sufficient split-mass turn")

    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)], fallback_fn=fallback_fn
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1",
                intent="Show account summary",
                payload={"name": "Ada", "status": "Active"},
            )
        )
    )
    assert res.tier == "template"
    assert res.template_id == "summary"
    assert res.degraded is False
    assert res.sufficiency_probability == pytest.approx(0.9)


def test_call1_uncovered_capability_routes_to_tier3_despite_high_template_score() -> (
    None
):
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    fallback_called = False

    async def fallback_fn(
        block: DecisionBlock, _cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        nonlocal fallback_called
        fallback_called = True
        return _note_messages(block.surface_id, basic.catalog_id)

    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": ("form", 0.85),
        "fit:preset_sufficient": 0.9,
        "need:0:DateTimeInput": 0.9,
    })
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        fallback_fn=fallback_fn,
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1",
                intent="Book a flight with departure date picker",
                payload={"origin": "SFO", "destination": "JFK"},
            )
        )
    )
    assert fallback_called is True
    assert res.tier == "fallback_full_catalog"
    assert "DateTimeInput" in res.uncovered_capabilities
    assert res.degraded is False


def test_call1_route_template_none_abstention_skips_tier1() -> None:
    basic = _basic()
    fallback_called = False

    async def fallback_fn(
        block: DecisionBlock, _cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        nonlocal fallback_called
        fallback_called = True
        return _note_messages(block.surface_id, basic.catalog_id)

    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": {"none": 0.65, "summary": 0.35},
        "fit:preset_sufficient": 0.9,
    })
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[_preset(basic)], fallback_fn=fallback_fn
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1",
                intent="Render custom canvas",
                payload={"note": "hi"},
            )
        )
    )
    assert fallback_called is True
    assert res.tier == "fallback_full_catalog"


def test_call1_option_b_prune_catches_per_archetype_gap_and_prunes_fallback_catalogs() -> (
    None
):
    from a2ui.experimental.decision.cascade import CascadeConfig
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    received_catalogs: list[Sequence[CatalogApi]] = []

    async def fallback_fn(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        received_catalogs.append(cats)
        return _note_messages(block.surface_id, basic.catalog_id)

    def option_b_scorer(q: DecisionQuestion) -> DecisionDistribution:
        if q.id == "prune:0:ChoicePicker":
            return DecisionDistribution({"yes": 0.92, "no": 0.08})
        if q.id == "prune:0:Text":
            return DecisionDistribution({"yes": 0.9, "no": 0.1})
        if q.id.startswith("prune:"):
            return DecisionDistribution({"yes": 0.05, "no": 0.95})
        return _default_score(q)

    model = MockDecisionModel(
        scripted_answers={
            "gate:needs_ui": 0.95,
            "route:tier": ("template", 0.9),
            "route:template": ("form", 0.85),
            "fit:preset_sufficient": 0.9,
        },
        scorer=option_b_scorer,
    )
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        config=DecisionFormatConfig(
            cascade_config=CascadeConfig(needs_ui_threshold=0.0, max_questions=None)
        ),
        fallback_fn=fallback_fn,
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1",
                intent="Survey with multiple-choice picker",
                payload={"question": "Favorite color"},
            )
        )
    )
    assert res.tier == "fallback_pruned_catalog"
    assert "ChoicePicker" in res.uncovered_capabilities
    assert received_catalogs
    assert len(received_catalogs[0][0].components) < len(basic.components)


def test_call1_d3_best_effort_degraded_tier1_skips_plan_cache() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": ("form", 0.85),
        "fit:preset_sufficient": 0.9,
        "need:0:DateTimeInput": 0.9,
    })
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        fallback_fn=None,
    )
    block = DecisionBlock(
        surface_id="s1",
        intent="Book a flight with departure date",
        payload={"origin": "SFO"},
    )
    first = asyncio.run(synth.synthesize(block))
    assert first.tier == "template"
    assert first.degraded is True
    assert first.uncovered_capabilities == ("DateTimeInput",)
    second = asyncio.run(synth.synthesize(block))
    assert second.tier == "template"
    assert second.cached is False
    assert second.degraded is True


def test_call1_non_finite_scores_and_config_validation() -> None:
    with pytest.raises(ValueError, match="sufficiency_threshold"):
        DecisionFormatConfig(sufficiency_threshold=1.5)
    with pytest.raises(ValueError, match="sufficient_template_floor"):
        DecisionFormatConfig(sufficient_template_floor=float("nan"))
    with pytest.raises(ValueError, match="uncovered_capability_threshold"):
        DecisionFormatConfig(uncovered_capability_threshold=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="max_capability_questions"):
        DecisionFormatConfig(max_capability_questions=-1)

    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    legacy_model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": ("form", 0.85),
    })
    synth = ComposedDecisionSynthesizer(
        legacy_model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        config=DecisionFormatConfig(enable_sufficiency_gate=False),
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(
                surface_id="s1", intent="Simple form", payload={"name": "Ada"}
            )
        )
    )
    assert res.tier == "template"
    assert res.degraded is False
    assert res.sufficiency_probability is None


def test_per_turn_fallback_fn_override_on_synthesizer_and_parser() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("template", 0.9),
        "route:template": ("form", 0.85),
        "fit:preset_sufficient": 0.2,
    })
    calls: list[str] = []

    async def default_fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        calls.append("default")
        return _note_messages(block.surface_id, cats[0].catalog_id)

    async def turn_fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        calls.append("turn")
        return _note_messages(block.surface_id, cats[0].catalog_id)

    # 1. Per-turn fallback_fn overrides the instance default on synthesize().
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        fallback_fn=default_fb,
    )
    res = asyncio.run(
        synth.synthesize(
            DecisionBlock(surface_id="s1", intent="Custom", payload={"a": 1}),
            fallback_fn=turn_fb,
        )
    )
    assert res.tier == "fallback_full_catalog"
    assert res.degraded is False
    assert calls == ["turn"]

    # 2. Per-turn fallback_fn via DecisionParser.parse_response_async() enables
    #    Tier 3 even when DecisionFormat was constructed with fallback_fn=None.
    fmt = DecisionFormat(
        [basic], model, presets=[BASIC_CATALOG_PRESET], fallback_fn=None
    )
    parser = fmt.create_parser()
    raw = '<a2ui>{"surfaceId": "s2", "intent": "Custom", "payload": {"a": 1}}</a2ui>'
    parts = asyncio.run(parser.parse_response_async(raw, fallback_fn=turn_fb))
    assert any(isinstance(p, A2uiPart) and p.a2ui for p in parts)
    assert calls == ["turn", "turn"]


def _detail_template(catalog_id: str) -> GatedTemplateSpec:
    return GatedTemplateSpec(
        id="detail",
        description="Simple detail text",
        catalog_id=catalog_id,
        components=({"id": "root", "component": "Text"},),
    )


def _note_messages(surface_id: str, catalog_id: str) -> list[Mapping[str, Any]]:
    return [
        {
            "version": "1.0",
            "createSurface": {"surfaceId": surface_id, "catalogId": catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": surface_id,
                "components": [{"id": "root", "component": "Text", "text": "Note"}],
            },
        },
        {
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": surface_id,
                "path": "/",
                "value": {"note": "hi"},
            },
        },
    ]


@pytest.mark.asyncio
async def test_parse_response_async_rolls_back_plan_cache_and_expander_atomically() -> (
    None
):
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    async def model(batch: DecisionBatch) -> list[DecisionAnswer]:
        from a2ui.experimental.decision import DecisionDistribution, QuestionKind

        out: list[DecisionAnswer] = []
        for q in batch.questions:
            if q.kind is QuestionKind.BOOLEAN:
                yes_p = 0.1 if q.id.startswith("need:") else 0.9
                out.append(
                    answer_from_distribution(
                        q,
                        DecisionDistribution(
                            probabilities={"yes": yes_p, "no": 1.0 - yes_p}
                        ),
                    )
                )
            else:
                pick = "detail" if "detail" in q.options else q.options[0]
                out.append(
                    answer_from_distribution(
                        q, DecisionDistribution(probabilities={pick: 0.9})
                    )
                )
        return out

    fmt = DecisionFormat([basic], model, presets=[BASIC_CATALOG_PRESET])
    parser = fmt.create_parser()
    state = RendererState([basic])

    # Turn 0: commit shape A on s1.
    turn0 = (
        '<a2ui>{"surfaceId": "s1", "intent": "Show user", "payload": {"name":'
        ' "Ada"}}</a2ui>'
    )
    await parser.parse_response_async(turn0, state=state)
    plan_after_turn0 = fmt.synthesizer.plan_cache.get("s1")
    assert plan_after_turn0 is not None

    # Turn 1: Block 1 replaces s1 with shape B, then Block 2 fails to parse.
    turn1 = (
        '<a2ui>{"surfaceId": "s1", "intent": "Show city", "payload": {"city": "NYC",'
        ' "zip": "10001"}}</a2ui><a2ui>{not valid json</a2ui>'
    )
    with pytest.raises(A2uiCompilationError):
        await parser.parse_response_async(turn1, state=state)

    # PlanCache and RendererState must both be rolled back to Turn 0 (shape A).
    assert fmt.synthesizer.plan_cache.get("s1") == plan_after_turn0
    # Turn 2 sending shape B must NOT falsely hit PlanCache.
    res = await fmt.synthesizer.synthesize(
        DecisionBlock(
            surface_id="s1",
            intent="Show city",
            payload={"city": "NYC", "zip": "10001"},
        ),
        renderer_state=state,
    )
    assert res.cached is False
    assert res.tier == "template"


@pytest.mark.asyncio
async def test_custom_is_secret_probes_ancestor_paths() -> None:
    basic = _basic()
    seen_states: list[str] = []

    async def recording_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        seen_states.append(batch.state or "")
        return await _model({
            "route:template": ("detail", 0.9),
            "slot:0:text": ("/name", 0.9),
        })(batch)

    synth = ComposedDecisionSynthesizer(
        recording_model,
        catalogs=[basic],
        templates=[_detail_template(basic.catalog_id)],
        config=DecisionFormatConfig(
            binder_config=BinderConfig(
                is_secret=lambda ptr: ptr.key == "private_bundle"
            )
        ),
    )
    res = await synth.synthesize(
        DecisionBlock(
            surface_id="s1",
            intent="Show user",
            payload={
                "name": "Ada",
                "private_bundle": {"note": "top-secret-value"},
            },
        )
    )
    assert res.tier == "template"
    assert all("top-secret-value" not in s for s in seen_states)
    assert all("private_bundle" not in s for s in seen_states)
    dumped = json.dumps(to_message_dicts(res.messages))
    assert "top-secret-value" not in dumped
    assert "private_bundle" not in dumped


@pytest.mark.asyncio
async def test_plan_cache_misses_on_label_action_or_scalar_array_changes() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    async def model(batch: DecisionBatch) -> list[DecisionAnswer]:
        from a2ui.experimental.decision import DecisionDistribution, QuestionKind

        out: list[DecisionAnswer] = []
        for q in batch.questions:
            if q.kind is QuestionKind.BOOLEAN:
                yes_p = 0.1 if q.id.startswith("need:") else 0.9
                out.append(
                    answer_from_distribution(
                        q,
                        DecisionDistribution(
                            probabilities={"yes": yes_p, "no": 1.0 - yes_p}
                        ),
                    )
                )
            else:
                pick = "detail" if "detail" in q.options else q.options[0]
                out.append(
                    answer_from_distribution(
                        q, DecisionDistribution(probabilities={pick: 0.9})
                    )
                )
        return out

    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    b1 = DecisionBlock(
        surface_id="s1",
        intent="Show user",
        payload={"name": "Ada"},
        labels={"/name": "Full Name"},
        actions=(ActionSpec(id="save", label="Save", context={"n": "/name"}),),
    )
    r1 = await synth.synthesize(b1)
    assert r1.cached is False

    # Changing block.labels must miss PlanCache.
    b2 = DecisionBlock(
        surface_id="s1",
        intent="Show user",
        payload={"name": "Grace"},
        labels={"/name": "Display Name"},
        actions=(ActionSpec(id="save", label="Save", context={"n": "/name"}),),
    )
    r2 = await synth.synthesize(b2)
    assert r2.cached is False

    # Changing action label or context must miss PlanCache.
    b3 = DecisionBlock(
        surface_id="s1",
        intent="Show user",
        payload={"name": "Grace"},
        labels={"/name": "Display Name"},
        actions=(ActionSpec(id="save", label="Confirm", context={"n": "/name"}),),
    )
    r3 = await synth.synthesize(b3)
    assert r3.cached is False

    # Statically unrolled scalar arrays mark reactive=False and do not cache.
    b_arr = DecisionBlock(
        surface_id="s_arr",
        intent="Show items",
        payload={"items": ["One", "Two"]},
    )
    r_arr1 = await synth.synthesize(b_arr)
    assert r_arr1.cached is False
    r_arr2 = await synth.synthesize(
        DecisionBlock(
            surface_id="s_arr",
            intent="Show items",
            payload={"items": ["One", "Two", "Three", "Four"]},
        )
    )
    assert r_arr2.cached is False


@pytest.mark.asyncio
async def test_call1_honors_explicit_full_catalog_route_tier() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("full_catalog", 0.95),
        "route:template": ("detail", 0.60),
        "fit:preset_sufficient": 0.60,
    })
    called: list[str] = []

    async def fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        called.append(block.surface_id)
        return _note_messages(block.surface_id, cats[0].catalog_id)

    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        presets=[BASIC_CATALOG_PRESET],
        fallback_fn=fb,
    )
    res = await synth.synthesize(
        DecisionBlock(surface_id="s1", intent="Custom view", payload={"a": "b"})
    )
    assert res.tier == "fallback_full_catalog"
    assert called == ["s1"]


@pytest.mark.asyncio
async def test_tier3_fallback_receives_redacted_block_payload() -> None:
    basic = _basic()
    seen_payloads: list[Mapping[str, Any]] = []

    async def fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        seen_payloads.append(dict(block.payload))
        return _note_messages(block.surface_id, cats[0].catalog_id)

    synth = ComposedDecisionSynthesizer(
        _model({}),
        catalogs=[basic],
        config=DecisionFormatConfig(enable_direct_catalog_binding=False),
        fallback_fn=fb,
    )
    await synth.synthesize(
        DecisionBlock(
            surface_id="s1",
            intent="Fallback view",
            payload={
                "name": "Ada",
                "apiKey": "sk-secret-123",
                "internal": "hidden",
            },
            exclude=("/internal",),
        )
    )
    assert len(seen_payloads) == 1
    assert seen_payloads[0]["name"] == "Ada"
    assert "apiKey" not in seen_payloads[0]
    assert "internal" not in seen_payloads[0]


@pytest.mark.asyncio
async def test_form_text_only_numeric_only_and_filters_option_labels() -> None:
    basic = _basic()
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    def make_model(target_archetype: str) -> Any:
        async def model(batch: DecisionBatch) -> list[DecisionAnswer]:
            from a2ui.experimental.decision import DecisionDistribution, QuestionKind

            out: list[DecisionAnswer] = []
            for q in batch.questions:
                if q.kind is QuestionKind.BOOLEAN:
                    yes_p = 0.1 if q.id.startswith("need:") else 0.9
                    out.append(
                        answer_from_distribution(
                            q,
                            DecisionDistribution(
                                probabilities={"yes": yes_p, "no": 1.0 - yes_p}
                            ),
                        )
                    )
                else:
                    pick = (
                        target_archetype
                        if target_archetype in q.options
                        else q.options[0]
                    )
                    out.append(
                        answer_from_distribution(
                            q, DecisionDistribution(probabilities={pick: 0.9})
                        )
                    )
            return out

        return model

    # 1. Text-only form must NOT emit bogus numeric inputs or Sliders.
    synth_form = ComposedDecisionSynthesizer(
        make_model("form"), catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    res_text = await synth_form.synthesize(
        DecisionBlock(
            surface_id="s_text",
            intent="Edit contact",
            payload={"name": "Ada", "email": "ada@example.com"},
        )
    )
    comps_text = to_message_dicts(res_text.messages)[1]["updateComponents"][
        "components"
    ]
    assert not any(c["component"] == "Slider" for c in comps_text)
    tfs_text = [c for c in comps_text if c["component"] == "TextField"]
    assert len(tfs_text) == 2
    assert all(c.get("variant") != "number" for c in tfs_text)

    # 2. Numbers-only form emits TextField(variant="number") and no bogus text fields.
    res_num = await synth_form.synthesize(
        DecisionBlock(
            surface_id="s_num",
            intent="Edit scores",
            payload={"age": 30, "score": 95},
        )
    )
    comps_num = to_message_dicts(res_num.messages)[1]["updateComponents"]["components"]
    assert not any(c["component"] == "Slider" for c in comps_num)
    tfs_num = [c for c in comps_num if c["component"] == "TextField"]
    assert len(tfs_num) == 2
    assert all(c.get("variant") == "number" for c in tfs_num)

    # 3. Filters with bound DynamicStringList populates ChoicePicker options.
    synth_feed = ComposedDecisionSynthesizer(
        make_model("feed"), catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    res_filters = await synth_feed.synthesize(
        DecisionBlock(
            surface_id="s_filt",
            intent="Filter articles",
            payload={"categories": ["Tech", "Design"]},
        )
    )
    comps_filt = to_message_dicts(res_filters.messages)[1]["updateComponents"][
        "components"
    ]
    pickers = [c for c in comps_filt if c["component"] == "ChoicePicker"]
    assert pickers and [o["value"] for o in pickers[0]["options"]] == [
        "Tech",
        "Design",
    ]


@pytest.mark.asyncio
async def test_decision_format_factory_shares_plan_cache() -> None:
    basic = _basic()
    cache = PlanCache()
    model = _model({"route:template": ("detail", 0.9), "slot:0:text": ("/name", 0.9)})
    factory = DecisionFormatFactory(
        model,
        templates=[_detail_template(basic.catalog_id)],
        plan_cache=cache,
    )
    fmt1 = factory.create_format([basic])
    r1 = await fmt1.synthesizer.synthesize(
        DecisionBlock(surface_id="s1", intent="Show", payload={"name": "Ada"})
    )
    assert r1.cached is False

    fmt2 = factory.create_format([basic])
    r2 = await fmt2.synthesizer.synthesize(
        DecisionBlock(surface_id="s1", intent="Show", payload={"name": "Grace"})
    )
    assert r2.cached is True
    assert r2.decision_calls == 0


@pytest.mark.asyncio
async def test_required_paths_two_call_ceiling_and_full_catalog_not_pruned() -> None:
    basic = _basic()

    # 1. GatedTemplateSpec.required_paths skips Call 2 when missing.
    req_tmpl = GatedTemplateSpec(
        id="needs_metric",
        description="Requires /metric",
        catalog_id=basic.catalog_id,
        components=({"id": "root", "component": "Text"},),
        required_paths=("/metric",),
    )
    calls = 0

    async def counting_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        nonlocal calls
        calls += 1
        return await _model({
            "route:tier": ("template", 0.9),
            "route:template": ("needs_metric", 0.9),
            "fit:preset_sufficient": 0.9,
        })(batch)

    async def fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        return _note_messages(block.surface_id, cats[0].catalog_id)

    synth_req = ComposedDecisionSynthesizer(
        counting_model,
        catalogs=[basic],
        templates=[req_tmpl],
        config=DecisionFormatConfig(enable_direct_catalog_binding=False),
        fallback_fn=fb,
    )
    res_req = await synth_req.synthesize(
        DecisionBlock(surface_id="s1", intent="Show", payload={"other": "val"})
    )
    assert res_req.tier == "fallback_full_catalog"
    assert calls == 1

    # 2. FULL_CATALOG route is not pruned even when prune:* answers exist.
    seen_cats: list[Sequence[CatalogApi]] = []

    async def capture_fb(
        block: DecisionBlock, cats: Sequence[CatalogApi]
    ) -> list[Mapping[str, Any]]:
        seen_cats.append(cats)
        return _note_messages(block.surface_id, cats[0].catalog_id)

    full_model = _model({
        "gate:needs_ui": 0.95,
        "route:tier": ("full_catalog", 0.95),
        "route:template": ("none", 0.9),
        "prune:0:Text": 0.95,
    })
    synth_full = ComposedDecisionSynthesizer(
        full_model,
        catalogs=[basic],
        templates=[_detail_template(basic.catalog_id)],
        config=DecisionFormatConfig(
            cascade_config=CascadeConfig(needs_ui_threshold=0.0, max_questions=64),
            enable_direct_catalog_binding=False,
        ),
        fallback_fn=capture_fb,
    )
    res_full = await synth_full.synthesize(
        DecisionBlock(surface_id="s2", intent="Full", payload={"a": "b"})
    )
    assert res_full.tier == "fallback_full_catalog"
    assert len(seen_cats) == 1
    assert set(seen_cats[0][0].components) == set(basic.components)


@pytest.mark.asyncio
async def test_third_party_macro_list_str_binds_normally() -> None:
    basic = _basic()
    from typing import Annotated

    from a2ui.builder.v1_0 import Column, Text

    @macro(allowed_parents=("Surface", "Column", "Card"))  # type: ignore[untyped-decorator]
    def tag_list(
        tags: Annotated[list[str] | None, "Plain string tags."] = None,
    ) -> Column:
        return Column(children=[Text(text=t) for t in tags or ()])

    tmpl = GatedTemplateSpec(
        id="tags_view",
        description="Shows tags",
        catalog_id=basic.catalog_id,
        components=({"id": "root", "component": "TagList"},),
    )
    model = _model({
        "route:tier": ("template", 0.9),
        "route:template": ("tags_view", 0.9),
        "fit:preset_sufficient": 0.9,
        "slot:0:tags": ("/tags", 0.9),
    })
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        templates=[tmpl],
        macros=[tag_list],
    )
    # Standalone macros= must not suppress Tier 2 eligibility for the catalog.
    assert basic.catalog_id in synth._non_preset_ids
    res = await synth.synthesize(
        DecisionBlock(
            surface_id="s1",
            intent="Show tags",
            payload={"tags": ["alpha", "beta"]},
        )
    )
    assert res.tier == "template"
    comps = to_message_dicts(res.messages)[1]["updateComponents"]["components"]
    texts = [c.get("text") for c in comps if c["component"] == "Text"]
    assert texts == ["alpha", "beta"]


@pytest.mark.asyncio
async def test_r2_object_array_special_keys_are_rfc6901_escaped() -> None:
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    model = _model({
        "route:tier": ("template", 0.95),
        "route:template": ("feed", 0.95),
        "fit:preset_sufficient": 0.95,
        "gate:0": 0.05,
        "gate:1": 0.05,
        "gate:2": 0.05,
        "slot:5:items:0": 0.95,
    })
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    res = await synth.synthesize(
        DecisionBlock(
            surface_id="s1",
            intent="Show special-key items",
            payload={"items": [{"price/month": 10, "/status": "ok", "~est": "5m"}]},
        )
    )
    assert res.tier == "template"
    dumped = to_message_dicts(res.messages)
    update = [
        m["updateComponents"]["components"] for m in dumped if "updateComponents" in m
    ][0]
    paths = [
        c["text"]["@path"]
        for c in update
        if c.get("component") == "Text"
        and isinstance(c.get("text"), dict)
        and "@path" in c["text"]
    ]
    assert "price~1month" in paths
    assert "~1status" in paths
    assert "~0est" in paths


def test_r2_decompile_handles_replacement_inline_data_and_non_root_updates() -> None:
    from a2ui.agent import to_message_models
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    parser = DecisionFormat(
        [basic], _model(), presets=[BASIC_CATALOG_PRESET]
    ).create_parser()
    raw_json = parser.decompile(
        to_message_models([
            {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": BASIC_CATALOG_PRESET.catalog_id,
                    "dataModel": {"inline": 1, "drop_me": "bye"},
                },
            },
            {
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": "s1",
                    "path": "/user/name",
                    "value": "Ada",
                },
            },
            {
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": "s1",
                    "path": "/drop_me",
                    "value": None,
                },
            },
        ])
    )
    block = json.loads(raw_json)
    assert block["surfaceId"] == "s1"
    assert block.get("replace") is True
    assert "delete" not in block
    assert block["payload"] == {"inline": 1, "user": {"name": "Ada"}}


@pytest.mark.asyncio
async def test_r2_filters_binds_available_options_and_skips_empty_picker() -> None:
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    model = _model({
        "route:tier": ("template", 0.95),
        "route:template": ("feed", 0.95),
        "fit:preset_sufficient": 0.95,
        "gate:0": 0.05,
        "gate:1": 0.95,
        "gate:2": 0.05,
        "slot:4:selected": ("/selected", 0.95),
        "slot:4:option_labels": ("/categories", 0.95),
        "slot:5:items:0": 0.95,
    })
    synth = ComposedDecisionSynthesizer(
        model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    res = await synth.synthesize(
        DecisionBlock(
            surface_id="f1",
            intent="Filter items by category",
            payload={
                "selected": [],
                "categories": ["Open", "Closed", "Pending"],
                "items": [{"name": "A"}],
            },
        )
    )
    dumped = to_message_dicts(res.messages)
    update = [
        m["updateComponents"]["components"] for m in dumped if "updateComponents" in m
    ][0]
    pickers = [c for c in update if c.get("component") == "ChoicePicker"]
    assert len(pickers) == 1
    assert [opt["value"] for opt in pickers[0]["options"]] == [
        "Open",
        "Closed",
        "Pending",
    ]


@pytest.mark.asyncio
async def test_r2_action_named_none_on_optional_slot_and_result_error_variant() -> None:
    from a2ui.experimental.decision.presets.basic import BASIC_CATALOG_PRESET

    basic = _basic()
    # Optional action slot with action ID 'none' must not crash DecisionQuestion.
    form_model = _model({
        "route:tier": ("template", 0.95),
        "route:template": ("form", 0.95),
        "fit:preset_sufficient": 0.95,
    })
    form_synth = ComposedDecisionSynthesizer(
        form_model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    form_res = await form_synth.synthesize(
        DecisionBlock(
            surface_id="form1",
            intent="Edit profile",
            payload={"name": "Ada"},
            actions=(ActionSpec(id="none", label="Do nothing"),),
        )
    )
    assert form_res.tier == "template"

    # Result archetype must allow selecting 'error' status via a2ui_variant.
    err_model = _model({
        "route:tier": ("template", 0.95),
        "route:template": ("result", 0.95),
        "fit:preset_sufficient": 0.95,
        "variant:0": ("error", 0.95),
    })
    err_synth = ComposedDecisionSynthesizer(
        err_model, catalogs=[basic], presets=[BASIC_CATALOG_PRESET]
    )
    err_res = await err_synth.synthesize(
        DecisionBlock(
            surface_id="res1",
            intent="Payment failed with error",
            payload={"title": "Payment Failed", "message": "Card declined"},
        )
    )
    assert err_res.tier == "template"
    dumped = to_message_dicts(err_res.messages)
    update = [
        m["updateComponents"]["components"] for m in dumped if "updateComponents" in m
    ][0]
    icons = [c.get("name") for c in update if c.get("component") == "Icon"]
    assert "error" in icons


@pytest.mark.asyncio
async def test_r2_unmet_required_paths_falls_through_to_tier2_with_sufficiency_gate() -> (
    None
):
    basic = _basic()
    tmpl = GatedTemplateSpec(
        id="needs_metric",
        description="Shows a metric",
        catalog_id=basic.catalog_id,
        components=({"id": "root", "component": "Text"},),
        required_paths=("/metric",),
    )
    model = _model({
        "route:tier": ("template", 0.95),
        "route:template": ("needs_metric", 0.95),
        "fit:preset_sufficient": 0.95,
    })
    synth = ComposedDecisionSynthesizer(
        model,
        catalogs=[basic],
        templates=[tmpl],
        config=DecisionFormatConfig(enable_sufficiency_gate=True),
    )
    res = await synth.synthesize(
        DecisionBlock(
            surface_id="m1",
            intent="Show greeting",
            payload={"other": "hello"},
        )
    )
    assert res.tier == "direct_binding"


@pytest.mark.asyncio
async def test_r2_synthesize_hot_path_emits_zero_experimental_warnings() -> None:
    import warnings

    basic = _basic()
    synth = ComposedDecisionSynthesizer(
        _template_model(), catalogs=[basic], presets=[_preset(basic)]
    )
    block = _profile_block()
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        res = await synth.synthesize(block)
    assert res.tier == "template"
    exp_warnings = [
        f"{w.filename}:{w.lineno}: {w.message}"
        for w in caught
        if "[EXPERIMENTAL]" in str(w.message)
    ]
    assert exp_warnings == []
