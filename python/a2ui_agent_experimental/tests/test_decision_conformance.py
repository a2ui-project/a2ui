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

"""Model-free conformance runner for `conformance/experimental/decision/*.yaml`."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import yaml

from a2ui.core import A2uiError, Catalog
from a2ui.experimental.decision import (
    Calibration,
    CatalogDecisionGraph,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModelError,
    DecisionQuestion,
    ExpressSurfaceSpec,
    MockDecisionModel,
    QuestionKind,
    answer_from_distribution,
    ask,
    choice,
    invoke_decision_model,
    score,
    yes_no,
)
from a2ui.experimental.decision.binder import (
    ExpressSurfaceTemplate,
    ToolPointerBinder,
)
from a2ui.experimental.decision.cascade import (
    CascadeConfig,
    DecisionCascadeRouter,
)
from a2ui.experimental.decision.gated import (
    GatedTemplateEvaluator,
    GatedTemplateSpec,
)
from a2ui.experimental.decision.payload import (
    DefaultSecretFilter,
    PointerSummary,
    inspect_pointers,
    redact_payload,
)
from a2ui.experimental.decision.prose import (
    DeterministicMockExtractor,
    ExtractedField,
    FieldType,
    ProseSurfaceUpgrader,
    ProseTemplateSpec,
    TypedFieldSpec,
)
from a2ui.experimental.decision.rpc import (
    NamedPredicateSpec,
    SessionRateLimiter,
    build_predicate_agent_functions,
)
from a2ui.utils import RendererState

_REPO_ROOT = Path(__file__).resolve().parents[3]
_SUITE_DIR = _REPO_ROOT / "conformance" / "experimental" / "decision"


def _load_cases(filename: str) -> list[Any]:
    raw = yaml.safe_load((_SUITE_DIR / filename).read_text(encoding="utf-8"))
    assert isinstance(raw, list) and raw, f"{filename} must be a non-empty list"
    return [pytest.param(case, id=f"{filename}::{case['name']}") for case in raw]


@dataclass(frozen=True)
class _SimpleTemplateSpec:
    id: str
    description: str
    catalog_id: str | None = None


async def _run_kernel_ask(case: dict[str, Any]) -> None:
    model = MockDecisionModel(scripted_answers=case["scripted"])
    questions: dict[str, Any] = {}
    for q_name, spec in case["questions"].items():
        kind = spec["kind"]
        if kind == "yes_no":
            questions[q_name] = yes_no(spec["prompt"])
        elif kind == "choice":
            questions[q_name] = choice(
                spec["prompt"],
                spec["options"],
                allow_none=spec.get("allow_none", True),
            )
        elif kind == "score":
            questions[q_name] = score(spec["prompt"], spec["levels"])
        else:
            pytest.fail(f"Unknown question kind: {kind!r}")

    answers = await ask(model, case["state"], **questions)
    for q_name, exp in case["expect"].items():
        ans = answers[q_name]
        top_label, top_prob = ans.top()
        assert top_label == exp["top_label"]
        if "yes_min" in exp:
            assert ans.yes >= exp["yes_min"]
        if "confidence_min" in exp:
            assert top_prob >= exp["confidence_min"]
        if "expected_value_min" in exp:
            assert ans.expected is not None
            assert ans.expected >= exp["expected_value_min"]


def _run_kernel_calibration(case: dict[str, Any]) -> None:
    cal = Calibration(temperature=case["temperature"])
    calibrated = cal.apply(case["raw_probabilities"])
    q_spec = case["question"]
    question = DecisionQuestion(
        id=q_spec["id"],
        kind=QuestionKind(q_spec["kind"]),
        prompt=q_spec["prompt"],
    )
    ans = answer_from_distribution(question, DecisionDistribution(calibrated))
    exp = case["expect"]
    assert ans.top()[0] == exp["top_label"]
    assert ans.yes > exp["yes_gt"]
    assert sum(calibrated.values()) == pytest.approx(exp["prob_sum"])


def _run_kernel_catalog_graph(case: dict[str, Any]) -> None:
    catalogs = [Catalog.from_json(doc) for doc in case["catalogs"]]
    graph = CatalogDecisionGraph(catalogs)
    exp = case["expect"]
    assert graph.protocol_version.value == exp["protocol_version"]
    assert graph.surface_catalog_id == exp["surface_catalog_id"]
    if exp.get("bare_lookup_card_is_null"):
        assert graph.get_component("Card") is None
    for comp_exp in exp["qualified_components"]:
        node = graph.get_component((comp_exp["catalog_id"], comp_exp["name"]))
        assert node is not None
        assert node.is_container is comp_exp["is_container"]
        assert node.has_action_slot is comp_exp["has_action_slot"]
        if "allowed_parents" in comp_exp:
            assert list(node.allowed_parents) == comp_exp["allowed_parents"]
        if "allowed_children" in comp_exp:
            assert list(node.allowed_children) == comp_exp["allowed_children"]
        actual_slots = {s.name: s.kind.value for s in node.slots}
        for slot_name, slot_kind in comp_exp["slot_kinds"].items():
            assert actual_slots[slot_name] == slot_kind


async def _run_kernel_invoke_errors(case: dict[str, Any]) -> None:
    batch = DecisionBatch(
        state="test",
        questions=(
            DecisionQuestion(
                id="q1",
                kind=QuestionKind.CHOICE,
                prompt="Pick one",
                options=("a", "b"),
                allow_none=False,
            ),
        ),
    )
    for sub in case["cases"]:
        mode = sub["mode"]
        if mode == "missing_answer":

            async def _missing(_b: DecisionBatch) -> list[DecisionAnswer]:
                return []

            model = _missing
        elif mode == "invalid_option":

            async def _invalid(_b: DecisionBatch) -> list[DecisionAnswer]:
                return [
                    DecisionAnswer(
                        question_id="q1",
                        distribution=DecisionDistribution({"bogus": 1.0}),
                    )
                ]

            model = _invalid
        elif mode == "backend_exception":

            async def _boom(_b: DecisionBatch) -> list[DecisionAnswer]:
                raise RuntimeError("backend down")

            model = _boom
        else:
            pytest.fail(f"Unknown error mode: {mode!r}")

        with pytest.raises(DecisionModelError) as exc_info:
            await invoke_decision_model(model, batch)
        assert exc_info.value.code == sub["expect_code"]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("kernel.yaml"))
async def test_decision_kernel_conformance(case: dict[str, Any]) -> None:
    op = case["operation"]
    if op == "ask":
        await _run_kernel_ask(case)
    elif op == "calibration":
        _run_kernel_calibration(case)
    elif op == "catalog_graph":
        _run_kernel_catalog_graph(case)
    elif op == "invoke_errors":
        await _run_kernel_invoke_errors(case)
    else:
        pytest.fail(f"Unknown kernel operation: {op!r}")


@pytest.mark.parametrize("case", _load_cases("payload.yaml"))
def test_decision_payload_conformance(case: dict[str, Any]) -> None:
    op = case["operation"]
    if op == "inspect_pointers":
        summaries = {p.path: p for p in inspect_pointers(case["payload"])}
        for ptr, exp in case["expect_pointers"].items():
            assert ptr in summaries, f"Missing pointer {ptr}"
            assert summaries[ptr].value_type == exp["value_type"]
            assert summaries[ptr].semantic_type.value == exp["semantic_type"]
    elif op == "redact_and_inspect":
        exclude = case.get("exclude", ())
        summaries = {
            p.path: p for p in inspect_pointers(case["payload"], exclude=exclude)
        }
        for ptr in case["expect_present_pointers"]:
            assert ptr in summaries
        for ptr in case["expect_absent_pointers"]:
            assert ptr not in summaries
        redacted = redact_payload(case["payload"], exclude=exclude)
        assert redacted == case["expect_redacted"]
    elif op == "secret_filter":
        flt = DefaultSecretFilter(
            extra_keys=case.get("extra_keys", ()),
            allowlist=case.get("allowlist", ()),
        )
        for check in case["checks"]:
            summary = PointerSummary(
                path=check["path"],
                value_type="string",
            )
            assert flt(summary) is check["expect_secret"]
    else:
        pytest.fail(f"Unknown payload operation: {op!r}")


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("cascade.yaml"))
async def test_decision_cascade_conformance(case: dict[str, Any]) -> None:
    assert case["operation"] == "route"
    config = CascadeConfig(**case.get("config", {}))
    templates = [
        _SimpleTemplateSpec(
            id=t["id"],
            description=t["description"],
            catalog_id=t.get("catalog_id"),
        )
        for t in case.get("templates", ())
    ]
    model = MockDecisionModel(scripted_answers=case["scripted"])
    router = DecisionCascadeRouter(model, templates=templates, config=config)
    catalogs = [Catalog.from_json(doc) for doc in case["catalogs"]]
    decision = await router.route(case["prompt"], catalogs)

    exp = case["expect"]
    assert decision.tier.value == exp["tier"]
    actual_tid = decision.template.id if decision.template is not None else None
    assert actual_tid == exp["template_id"]
    if "catalog_count" in exp:
        assert len(decision.catalogs) == exp["catalog_count"]
    if "kept_components" in exp:
        kept = set(decision.catalogs[0].components.keys())
        for comp in exp["kept_components"]:
            assert comp in kept
        for comp in exp.get("dropped_components", ()):
            assert comp not in kept


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("binder.yaml"))
async def test_decision_binder_conformance(case: dict[str, Any]) -> None:
    op = case["operation"]
    catalog = Catalog.from_json(case["catalog"])
    model = MockDecisionModel(scripted_answers=case["scripted"])
    state = RendererState([catalog])

    if op == "bind_express_template":
        t = case["template"]
        spec = ExpressSurfaceSpec(
            id=t["id"],
            description=t["description"],
            catalog_id=t["catalog_id"],
            required_paths=tuple(t.get("required_paths", ())),
            dsl=t["dsl"],
        )
        template = ExpressSurfaceTemplate(spec, catalogs=[catalog])
        binder = ToolPointerBinder(
            model,
            transport_catalogs=[catalog],
            surface_templates=[template],
        )
    elif op == "bind_component_target":
        binder = ToolPointerBinder(
            model,
            transport_catalogs=[catalog],
            component_targets=[case["component_target"]],
        )
    else:
        pytest.fail(f"Unknown binder operation: {op!r}")

    result = await binder.bind_tool_output(
        case["intent"],
        case["tool_name"],
        case["tool_output"],
        surface_id=case["surface_id"],
        renderer_state=state,
    )
    exp = case["expect"]
    assert result.abstained is exp["abstained"]
    assert state.surface_catalogs == exp["committed_surface_catalogs"]
    if not exp["abstained"]:
        assert result.target_id == exp["target_id"]
        surface = state.get_surface(exp["surface_id"])
        assert surface is not None
        data = surface.data_model.get("/") or {}
        for key in exp.get("data_model_has_keys", ()):
            assert key in data
        for key in exp.get("data_model_absent_keys", ()):
            assert key not in data
        if "root_component" in exp:
            root = surface.components_model.get("root")
            assert root is not None
            assert root.type == exp["root_component"]
            for k, v in exp.get("root_props", {}).items():
                assert root.properties[k] == v


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("rpc.yaml"))
async def test_decision_rpc_conformance(case: dict[str, Any]) -> None:
    op = case["operation"]
    if op == "validate_predicate_specs":
        for bad_name in case["invalid_names"]:
            with pytest.raises(ValueError):
                NamedPredicateSpec(name=bad_name, question_prompt="Valid prompt?")
        for good_name in case["valid_names"]:
            spec = NamedPredicateSpec(name=good_name, question_prompt="Valid prompt?")
            assert spec.name == good_name
    elif op == "invoke_predicate":
        pred = case["predicate"]
        spec = NamedPredicateSpec(
            name=pred["name"],
            question_prompt=pred["question_prompt"],
            max_input_length=pred.get("max_input_length", 2000),
        )
        model = MockDecisionModel(scripted_answers=case["scripted"])
        limiter = SessionRateLimiter(max_calls=10, window_seconds=60.0)
        fns = build_predicate_agent_functions(
            model,
            [spec],
            session_id="sess_1",
            rate_limiter=limiter,
        )
        assert len(fns) == 1
        assert fns[0].handler is not None
        res = await fns[0].handler({"value": case["input_value"]}, None)
        assert res is case["expect_result"]
    elif op == "rate_limiter":
        current_time = 0.0
        limiter = SessionRateLimiter(
            max_calls=case["max_calls"],
            window_seconds=case["window_seconds"],
            clock=lambda: current_time,
        )
        for step in case["steps"]:
            current_time = float(step["now"])
            if step["expect_allowed"]:
                limiter.acquire(step["session_id"])
            else:
                with pytest.raises(A2uiError) as exc_info:
                    limiter.acquire(step["session_id"])
                assert exc_info.value.code == step["expect_error_code"]
    else:
        pytest.fail(f"Unknown rpc operation: {op!r}")


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("gated.yaml"))
async def test_decision_gated_conformance(case: dict[str, Any]) -> None:
    assert case["operation"] == "evaluate_gated"
    catalog = Catalog.from_json(case["catalog"])
    spec = GatedTemplateSpec(
        id=case["template_id"],
        description="Test gated template",
        catalog_id=catalog.catalog_id,
        components=tuple(case["components"]),
    )
    model = MockDecisionModel(scripted_answers=case["scripted"])
    evaluator = GatedTemplateEvaluator(
        model,
        transport_catalogs=[catalog],
        templates=[spec],
    )
    state = RendererState([catalog])
    result = await evaluator.evaluate(
        case["template_id"],
        case["intent"],
        case["payload"],
        surface_id=case["surface_id"],
        renderer_state=state,
    )

    exp = case["expect"]
    assert result.abstained is exp["abstained"]
    surface = state.get_surface(case["surface_id"])
    assert surface is not None
    actual_ids = set(surface.components_model.keys)
    for cid in exp["kept_component_ids"]:
        assert cid in actual_ids
        comp = surface.components_model.get(cid)
        assert comp is not None
        extensions = (comp.metadata or {}).get("extensions") or {}
        for ext_name in exp.get("stripped_extensions", ()):
            assert ext_name not in extensions
    for cid in exp["pruned_component_ids"]:
        assert cid not in actual_ids
    root = surface.components_model.get("root")
    assert root is not None
    assert root.properties["children"] == exp["root_children"]


class _CountingMockExtractor(DeterministicMockExtractor):
    """Wraps `DeterministicMockExtractor` to count `extract()` invocations."""

    def __init__(self, scripted_fields: dict[str, ExtractedField]) -> None:
        super().__init__(scripted_fields)
        self.call_count = 0

    async def extract(self, *args: Any, **kwargs: Any) -> Any:
        self.call_count += 1
        return await super().extract(*args, **kwargs)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _load_cases("prose.yaml"))
async def test_decision_prose_conformance(case: dict[str, Any]) -> None:
    assert case["operation"] == "upgrade_prose"
    catalog = Catalog.from_json(case["catalog"])
    t = case["template"]
    fields = tuple(
        TypedFieldSpec(
            path=f["path"],
            field_type=FieldType(f["field_type"]),
            description=f["description"],
            required=f.get("required", True),
        )
        for f in t["fields"]
    )
    surface_spec = ExpressSurfaceSpec(
        id=t["id"],
        description=t["description"],
        catalog_id=t["catalog_id"],
        dsl=t["dsl"],
    )
    template = ProseTemplateSpec(
        id=t["id"],
        description=t["description"],
        surface=surface_spec,
        fields=fields,
    )
    scripted_fields = {
        path: ExtractedField(
            path=path,
            value=entry["value"],
            found=True,
            confidence=entry.get("confidence", 0.99),
            source_span=entry.get("source_span"),
        )
        for path, entry in case.get("extracted_fields", {}).items()
    }
    extractor = _CountingMockExtractor(scripted_fields)
    model = MockDecisionModel(scripted_answers=case["scripted"])
    upgrader = ProseSurfaceUpgrader(
        model,
        extractor,
        transport_catalogs=[catalog],
        templates=[template],
    )
    state = RendererState([catalog])
    result = await upgrader.upgrade(
        case["prose"],
        user_query=case.get("user_query", ""),
        surface_id=case["surface_id"],
        renderer_state=state,
    )

    exp = case["expect"]
    assert result.abstained is exp["abstained"]
    if "extractor_calls" in exp:
        assert extractor.call_count == exp["extractor_calls"]
    if exp["abstained"]:
        assert state.surface_catalogs == {}
        if "reason_contains" in exp:
            assert exp["reason_contains"] in result.reason.lower()
    else:
        assert result.template_id == exp["template_id"]
        surface = state.get_surface(case["surface_id"])
        assert surface is not None
        assert (surface.data_model.get("/") or {}) == exp["data_model"]
