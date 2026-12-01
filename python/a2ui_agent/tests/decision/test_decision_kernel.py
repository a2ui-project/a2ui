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

"""Unit tests for the shared experimental decision kernel."""

from __future__ import annotations

import asyncio
from pathlib import Path
import time
from typing import Any
import warnings

import pytest

from a2ui.core import A2uiValidationError, Catalog
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.inference_formats.experimental.decision import (
    Calibration,
    CatalogDecisionGraph,
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModelError,
    DecisionQuestion,
    DefaultSecretFilter,
    ExpressSurfaceSpec,
    MockDecisionModel,
    PointerSummary,
    QuestionKind,
    SemanticType,
    answer_from_distribution,
    classify_scalar,
    inspect_pointers,
    invoke_decision_model,
    lower_for_transport,
    redact_payload,
)
from a2ui.parser import to_message_models
from a2ui.transformers.macros import macro
from a2ui.utils import RendererState


@pytest.mark.asyncio
async def test_custom_callable_decision_model_and_invoke_helper() -> None:
    q = DecisionQuestion(id="gate", kind=QuestionKind.BOOLEAN, prompt="Needs UI?")
    batch = DecisionBatch(
        shared_context={"intent": "show weather"},
        state="user asked for local forecast",
        instructions="Prefer UI for structured forecasts.",
        conversation=(
            ConversationTurn(role="user", content="Hi"),
            ConversationTurn(role="assistant", content="How can I help?"),
            ConversationTurn(role="user", content="What's the weather?"),
        ),
        questions=(q,),
    )
    seen_batches: list[DecisionBatch] = []

    async def custom_model(b: DecisionBatch) -> list[DecisionAnswer]:
        seen_batches.append(b)
        return [
            answer_from_distribution(
                b.questions[0],
                DecisionDistribution(probabilities={"yes": 0.9, "no": 0.1}),
            )
        ]

    answers = await invoke_decision_model(custom_model, batch, timeout_seconds=2.0)
    assert len(answers) == 1
    assert answers[0].yes == pytest.approx(0.9)
    assert seen_batches[0].state == "user asked for local forecast"
    assert seen_batches[0].shared_context == {"intent": "show weather"}
    assert seen_batches[0].instructions == "Prefer UI for structured forecasts."
    assert len(seen_batches[0].conversation) == 3


@pytest.mark.asyncio
async def test_invoke_decision_model_enforces_timeout_and_missing_answers() -> None:
    q = DecisionQuestion(id="gate", kind=QuestionKind.BOOLEAN, prompt="Needs UI?")
    batch = DecisionBatch(questions=(q,))

    async def slow_model(_: DecisionBatch) -> list[DecisionAnswer]:
        await asyncio.sleep(0.5)
        return []

    with pytest.raises(DecisionModelError, match="timed out"):
        await invoke_decision_model(slow_model, batch, timeout_seconds=0.02)

    async def empty_model(_: DecisionBatch) -> list[DecisionAnswer]:
        return []

    with pytest.raises(DecisionModelError, match="omitted answers"):
        await invoke_decision_model(empty_model, batch)

    with pytest.raises(ValueError, match="timeout_seconds"):
        await invoke_decision_model(empty_model, batch, timeout_seconds=0.0)


@pytest.mark.asyncio
async def test_mock_decision_model_callable_scripting_and_context() -> None:
    q_bool = DecisionQuestion(id="gate", kind=QuestionKind.BOOLEAN, prompt="Show UI?")
    q_choice = DecisionQuestion(
        id="tpl",
        kind=QuestionKind.CHOICE,
        prompt="Pick template",
        options=("weather", "flight"),
    )
    q_score = DecisionQuestion(
        id="fit",
        kind=QuestionKind.SCORE,
        prompt="Fit score",
        options=("low", "mid", "high"),
    )
    model = MockDecisionModel(
        scripted_answers={"gate": 0.85, "tpl": ("weather", 0.92), "fit": 1.5}
    )
    batch = DecisionBatch(
        shared_context={"topic": "weather"},
        conversation=(ConversationTurn(role="user", content="Show forecast"),),
        questions=(q_bool, q_choice, q_score),
    )
    answers = await model(batch)
    assert len(model.batches) == 1
    assert answers[0].yes == pytest.approx(0.85)
    assert answers[1].top() == ("weather", pytest.approx(0.92))
    assert answers[2].expected == pytest.approx(1.5)


def test_conversation_turn_validation() -> None:
    turn = ConversationTurn(role="user", content="hello")
    assert turn.role == "user"
    with pytest.raises(A2uiValidationError, match="role"):
        ConversationTurn(role="  ", content="hello")


def test_calibration_scales_distribution_and_loads_profile(tmp_path: Path) -> None:
    probs = {"a": 0.8, "b": 0.2}
    sharper = Calibration(temperature=0.5).apply(probs)
    flatter = Calibration(temperature=2.0).apply(probs)
    assert sharper["a"] > probs["a"]
    assert flatter["a"] < probs["a"]

    profile_path = tmp_path / "profiles.json"
    profile_path.write_text('{"custom/v1": {"temperature": 0.25}}', encoding="utf-8")
    loaded = Calibration.load(profile_path, profile_key="custom/v1")
    assert loaded.temperature == pytest.approx(0.25)
    assert Calibration.load(profile_path, profile_key="missing").temperature == 1.0


def test_classify_scalar_and_long_camel_case_api_key_redaction() -> None:
    sem, _ = classify_scalar("https://example.com/photo.png", key="avatarUrl")
    assert sem is SemanticType.IMAGE_URL

    long_secret = "sk_live_" + ("a" * 80)
    pointers = inspect_pointers({
        "title": "Dashboard",
        "apiKey": long_secret,
        "api-key": long_secret,
        "userApiKey": long_secret,
    })
    paths = {p.path for p in pointers}
    assert "/title" in paths
    assert "/apiKey" not in paths
    assert "/api-key" not in paths
    assert "/userApiKey" not in paths


def test_lower_for_transport_with_renderer_state_runs_topology_and_rolls_back() -> None:
    basic = BasicCatalog("v1.0")
    state = RendererState([basic])
    invalid_messages = to_message_models([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "broken",
                "catalogId": basic.catalog_id,
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "broken",
                "components": [
                    {"id": "root", "component": "Column", "children": ["missing_id"]}
                ],
            },
        },
    ])

    with pytest.raises(A2uiValidationError):
        lower_for_transport(
            invalid_messages,
            transport_catalogs=[basic],
            renderer_state=state,
        )
    assert state.get_surface("broken") is None


def test_bare_str_rejected_for_macro_constraints_and_express_surface_spec() -> None:
    with pytest.raises(TypeError, match="allowed_parents"):

        @macro(allowed_parents="Column")  # type: ignore[arg-type]
        def _BadParents(title: str) -> list[dict[str, Any]]:
            return [{"id": "root", "component": "Text", "text": title}]

    with pytest.raises(TypeError, match="allowed_children"):

        @macro(allowed_children="Text")  # type: ignore[arg-type]
        def _BadChildren(title: str) -> list[dict[str, Any]]:
            return [{"id": "root", "component": "Text", "text": title}]

    with pytest.raises(TypeError, match="required_paths"):
        ExpressSurfaceSpec(
            id="card",
            description="Card",
            dsl='root = Text("hi")',
            required_paths="/title",  # type: ignore[arg-type]
        )


def test_kernel_entry_points_emit_experimental_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS", raising=False)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        MockDecisionModel()
    assert any("[EXPERIMENTAL] MockDecisionModel" in str(w.message) for w in caught)


def test_semantic_types_avoids_sql_backtracking_and_prose_false_positives() -> None:
    start = time.perf_counter()
    ptrs = inspect_pointers({
        "bio": "select" + (" " * 2000) + "x",
        "message": "Let me know when you arrive",
        "title": "From Paris with Love",
        "postalCode": "94103",
    })
    elapsed = time.perf_counter() - start
    assert elapsed < 0.5
    by_path = {p.path: p for p in ptrs}
    assert by_path["/bio"].semantic_type is not SemanticType.CODE
    assert by_path["/message"].semantic_type is not SemanticType.CODE
    assert by_path["/title"].semantic_type is not SemanticType.CODE
    assert by_path["/postalCode"].semantic_type is not SemanticType.CODE


def test_payload_inspector_redaction_precision_nesting_arrays_and_group_labels() -> (
    None
):
    ptrs = inspect_pointers({
        "businessName": "Acme Corp",
        "tokenCount": 512,
        "passwordHint": "Pet name",
        "secretary": "Dana",
        "accessToken": "tok_secret_1",
        "apiKeys": {"stripe": "sk_live_1"},
        "secrets": {"github": "ghp_x"},
        "authorization": "Bearer abc",
        "privateKey": "-----BEGIN PRIVATE KEY-----",
        "users": [{"name": "Alice", "password": "pw", "sessionId": "sid_1"}],
        "accounts": [{"apiKey": "sk_live_SECRET", "items": [{"x": 1}]}],
    })
    paths = {p.path for p in ptrs}
    assert "/businessName" in paths
    assert "/tokenCount" in paths
    assert "/passwordHint" in paths
    assert "/secretary" in paths
    assert "/accessToken" not in paths
    assert "/apiKeys/stripe" not in paths
    assert "/secrets/github" not in paths
    assert "/authorization" not in paths
    assert "/privateKey" not in paths

    by_path = {p.path: p for p in ptrs}
    assert "password" not in by_path["/users"].element_keys
    assert "sessionId" not in by_path["/users"].element_keys
    assert "name" in by_path["/users"].element_keys
    assert by_path["/accounts/0/items"].label != "sk_live_SECRET"
    assert by_path["/accounts/0/items"].hints.get("groupLabel") != "sk_live_SECRET"


def test_catalog_decision_graph_returns_none_for_ambiguous_bare_name() -> None:
    shared_comp = BasicCatalog("1.0").components["Text"]
    comp_name = shared_comp.name
    cat_a = Catalog("https://a.example/v1", "1.0", components=[shared_comp])
    cat_b = Catalog("https://b.example/v1", "1.0", components=[shared_comp])
    graph = CatalogDecisionGraph([cat_a, cat_b])
    assert graph.get_component(comp_name) is None
    assert graph.get_component(("https://a.example/v1", comp_name)) is not None
    assert graph.get_component(("https://b.example/v1", comp_name)) is not None


def test_catalog_decision_graph_preserves_structured_slots_and_raw_schema() -> None:
    from a2ui.inference_formats.experimental.decision import SlotKind

    graph = CatalogDecisionGraph([BasicCatalog("v1.0")])
    cp = graph.get_component("ChoicePicker")
    assert cp is not None
    opt_slot = cp.get_slot("options")
    assert opt_slot is not None
    assert opt_slot.kind is SlotKind.STRUCTURED
    assert opt_slot.required is True
    assert opt_slot.value_type == "array"
    assert opt_slot.schema.get("type") == "array"
    assert f"{SlotKind.CHILD}" == "child"


def test_media_input_part_and_decision_question_validation() -> None:
    from a2ui.inference_formats.experimental.decision import MediaInputPart

    with pytest.raises(A2uiValidationError, match="base64 length"):
        MediaInputPart(
            modality="image",
            mime_type="image/png",
            data_b64="A" * 100,
            max_inline_bytes=8,
        )
    with pytest.raises(A2uiValidationError, match="duplicates"):
        DecisionQuestion(
            id="q:dup",
            kind=QuestionKind.CHOICE,
            prompt="Pick",
            options=("a", "a"),
        )
    with pytest.raises(A2uiValidationError, match="reserved"):
        DecisionQuestion(
            id="q:none",
            kind=QuestionKind.CHOICE,
            prompt="Pick",
            options=("a", "none"),
            allow_none=True,
        )


def test_payload_inspector_pluggable_classifier_secret_filter_and_single_warning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from collections.abc import Mapping, Sequence
    from a2ui.inference_formats.experimental.decision import (
        DefaultSecretFilter,
        PointerSummary,
    )

    with pytest.raises(TypeError, match="mutable_paths"):
        inspect_pointers({"title": "Hi", "api_key": "sk-1"}, mutable_paths="/title")  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="exclude"):
        inspect_pointers({"title": "Hi"}, exclude="/title")  # type: ignore[arg-type]

    class _CustomClassifier:

        def classify_scalar(
            self,
            value: Any,
            key: str = "",
            *,
            siblings: Mapping[str, Any] | None = None,
        ) -> tuple[str, Mapping[str, Any]]:
            del value, siblings
            if key == "ticker":
                return "ticker_symbol", {"exchange": "NASDAQ"}
            return SemanticType.STRING, {}

        def classify_array_field(
            self,
            values: Sequence[Any],
            key: str = "",
            *,
            siblings_per_item: Sequence[Mapping[str, Any]] | None = None,
        ) -> str:
            del values, siblings_per_item
            return "ticker_symbol" if key == "ticker" else SemanticType.STRING

    custom_filter = DefaultSecretFilter(extra_keys=("badge",), allowlist=("/token",))
    ptrs = inspect_pointers(
        {"ticker": "GOOG", "badgeId": "secret-badge", "token": "public-tok"},
        classifier=_CustomClassifier(),
        is_secret=custom_filter,
        detect_groups=False,
    )
    by_path = {p.path: p for p in ptrs}
    assert by_path["/ticker"].semantic_type == "ticker_symbol"
    assert "/badgeId" not in by_path
    assert "/token" in by_path
    assert (
        PointerSummary(
            path="/x", value_type="string", cardinality=1, semantic_type="icd10_code"
        ).semantic_type
        == "icd10_code"
    )

    monkeypatch.delenv("A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS", raising=False)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        inspect_pointers({"title": "Hello"})
    exp_warnings = [w for w in caught if "[EXPERIMENTAL]" in str(w.message)]
    assert len(exp_warnings) == 1


def test_semantic_types_price_min_and_bounded_number_range() -> None:
    sem_min, _ = classify_scalar(10, "priceMin")
    assert sem_min is SemanticType.CURRENCY

    sem_out, _ = classify_scalar(80, "humidity", siblings={"min": 15, "max": 25})
    assert sem_out is not SemanticType.BOUNDED

    sem_in, _ = classify_scalar(20, "humidity", siblings={"min": 15, "max": 25})
    assert sem_in is SemanticType.BOUNDED


def test_macro_dedup_and_transport_multiturn_and_qualified_shadowing() -> None:
    from a2ui.builder.v1_0 import Card, Column, DynamicString, Text
    from a2ui.core.schema import ProtocolVersion
    from a2ui.inference_formats.experimental.decision import build_inference_catalogs
    from a2ui.inference_formats.express import ExpressFormat

    @macro(
        allowed_parents=("Column", "Column", "Card"), allowed_children=("Text", "Text")
    )
    def ProductTile(title: DynamicString, sku: str) -> Card:
        """Displays a product tile."""
        return Card(child=Column(children=[Text(text=title), Text(text=sku)]))

    assert ProductTile.__a2ui_macro__.allowed_parents == ("Column", "Card")
    assert ProductTile.__a2ui_macro__.allowed_children == ("Text",)

    with pytest.raises(ValueError, match="non-empty strings"):

        @macro(allowed_parents=("",))
        def _EmptyParent(title: str) -> list[dict[str, Any]]:
            return [{"id": "root", "component": "Text", "text": title}]

    basic = BasicCatalog("v1.0")
    inf = build_inference_catalogs(
        [basic], macros=[ProductTile], macro_catalog_id="urn:test:macros"
    )
    parser = ExpressFormat(inf).create_parser()
    state = RendererState([basic])

    turn1 = lower_for_transport(
        parser.compile('root = Column(children=[ProductTile(title="A", sku="1")])'),
        transport_catalogs=[basic],
        macros=[ProductTile],
        macro_catalog_id="urn:test:macros",
        renderer_state=state,
    )
    assert turn1
    turn2 = lower_for_transport(
        parser.compile(
            'surface("main", update=true)\n'
            'root = Column(children=[ProductTile(title="B", sku="2")])'
        ),
        transport_catalogs=[basic],
        macros=[ProductTile],
        macro_catalog_id="urn:test:macros",
        renderer_state=state,
    )
    assert turn2

    # Unrelated transport catalog sharing bare name ProductTile does not drop macro_catalog_id.
    cst_catalog = Catalog.from_json(
        {
            "catalogId": "urn:test:cst",
            "components": {
                "ProductTile": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "sku": {"type": "string"},
                    },
                }
            },
        },
        protocol_version="v1.0",
    )
    qualified_msgs = to_message_models([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": basic.catalog_id},
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [{
                    "id": "root",
                    "component": "ProductTile",
                    "@catalogId": "urn:test:macros",
                    "title": {"@path": "/name"},
                    "sku": "1",
                }],
            },
        },
    ])
    lowered = lower_for_transport(
        qualified_msgs,
        transport_catalogs=[basic, cst_catalog],
        macros=[ProductTile],
        macro_catalog_id="urn:test:macros",
    )
    dumped = [m.model_dump(by_alias=True, exclude_none=True) for m in lowered]
    comp_types = [c["component"] for c in dumped[1]["updateComponents"]["components"]]
    assert "Card" in comp_types
    assert "ProductTile" not in comp_types


def test_inspect_pointers_exclude_filters_array_sample_pointers() -> None:
    payload = {
        "items": [
            {"name": "First", "photo": ""},
            {"name": "Second", "photo": "https://example.com/pic.png"},
        ]
    }
    ptrs = {p.path: p for p in inspect_pointers(payload, exclude={"/items/photo"})}
    items = ptrs["/items"]
    assert "photo" not in items.element_keys
    assert "name" in items.element_keys
    assert all(not sp.endswith("/photo") for sp in items.sample_pointers)


def test_inspect_pointers_mutable_paths_secret_redaction() -> None:
    payload = {
        "apiKey": "sk-top",
        "account": {
            "name": "Acme",
            "apiKey": "sk-nested",
            "users": [{"name": "Alice", "apiKey": "sk-array"}],
        },
    }
    slash_ptrs = {p.path: p for p in inspect_pointers(payload, mutable_paths={"/"})}
    assert "/apiKey" not in slash_ptrs
    assert "/account/apiKey" not in slash_ptrs

    parent_ptrs = {
        p.path: p for p in inspect_pointers(payload, mutable_paths={"/account"})
    }
    assert parent_ptrs["/account/name"].mutable_hint is True
    assert "/account/apiKey" not in parent_ptrs
    assert "apiKey" not in parent_ptrs["/account/users"].element_keys
    assert "name" in parent_ptrs["/account/users"].element_keys

    explicit_ptrs = {
        p.path: p for p in inspect_pointers(payload, mutable_paths={"/account/apiKey"})
    }
    assert "/account/apiKey" in explicit_ptrs
    assert explicit_ptrs["/account/apiKey"].mutable_hint is True

    with pytest.raises(TypeError, match="mutable_paths"):
        inspect_pointers(payload, mutable_paths="")


def test_inspect_pointers_array_secret_filter_honors_allowlist_and_extra_keys() -> None:
    payload = {
        "users": [{"name": "Alice", "token": "public-id", "badge": "secret-badge"}]
    }
    secret_filter = DefaultSecretFilter(allowlist=("token",), extra_keys=("badge",))
    ptrs = {p.path: p for p in inspect_pointers(payload, is_secret=secret_filter)}
    users = ptrs["/users"]
    assert "token" in users.element_keys
    assert "badge" not in users.element_keys
    assert all(not sp.endswith("/badge") for sp in users.sample_pointers)


def test_inspect_pointers_skips_empty_string_keys() -> None:
    payload = {
        "": "root-empty",
        "ok": 1,
        "sections": [
            {"": [{"x": 1}], "title": "A"},
        ],
        "labeled": [
            {"": "EmptyLabel", "items": [{"x": 1}]},
        ],
    }
    ptrs = inspect_pointers(payload)
    paths = [p.path for p in ptrs]
    assert "/" not in paths
    assert "/ok" in paths
    assert all(not p.endswith("/") for p in paths)
    for p in ptrs:
        lbl_ptr = p.hints.get("groupLabelPointer", "")
        assert not lbl_ptr.endswith("/")


def test_normalize_probabilities_ignores_non_candidate_mass() -> None:
    model = MockDecisionModel(scripted={"q": {"a": 0.3, "b": 0.3, "x": 0.41}})
    batch = DecisionBatch(
        questions=(
            DecisionQuestion(
                id="q",
                kind=QuestionKind.CHOICE,
                prompt="Pick one",
                options=("a", "b"),
                allow_none=False,
            ),
        )
    )
    answers = asyncio.run(invoke_decision_model(model, batch))
    probs = answers[0].distribution.probabilities
    assert probs["a"] == pytest.approx(0.3)
    assert probs["b"] == pytest.approx(0.3)


def _resolves(data: Any, pointer: str) -> bool:
    current = data
    for segment in pointer[1:].split("/"):
        key = segment.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict) and key in current:
            current = current[key]
        elif isinstance(current, list) and key.isdecimal() and int(key) < len(current):
            current = current[int(key)]
        else:
            return False
    return True


def test_redact_payload_keeps_what_inspect_pointers_offers_and_drops_the_rest() -> None:
    payload = {
        "name": "Ada",
        "api_key": "k",
        "auth": {"token": "t", "scheme": "bearer"},
        "secret_question": {"hint": "pet"},
        # A tuple is walked like a list.
        "users": (
            {"name": "Ada", "password": "pw", "email": "a@example.com"},
            {"name": "Bob", "password": "pw", "email": "b@example.com"},
        ),
        "rows": [{"id": 1}, {"id": 2}, {"id": 3}],
        "photos": [{"url": "https://example.com/1.png", "internal": "x"}],
        "__proto__": {"polluted": True},
        "constructor": "c",
    }
    options: list[dict[str, Any]] = [
        {},
        {"exclude": ("/users/email", "/rows/1", "/photos/0/internal")},
        {"mutable_paths": ("/",)},
        {"mutable_paths": ("/api_key", "/auth")},
        {"is_secret": lambda ptr: ptr.key == "email"},
    ]
    for kwargs in options:
        redacted = redact_payload(payload, **kwargs)
        for ptr in inspect_pointers(payload, **kwargs):
            assert _resolves(redacted, ptr.path), (kwargs, ptr.path)
            for sample in ptr.sample_pointers:
                assert _resolves(redacted, sample), (kwargs, sample)
        assert "__proto__" not in redacted and "constructor" not in redacted

    assert redact_payload(payload) == {
        "name": "Ada",
        "auth": {"scheme": "bearer"},
        "users": [
            {"name": "Ada", "email": "a@example.com"},
            {"name": "Bob", "email": "b@example.com"},
        ],
        "rows": [{"id": 1}, {"id": 2}, {"id": 3}],
        "photos": [{"url": "https://example.com/1.png", "internal": "x"}],
    }

    excluded = redact_payload(
        payload, exclude=("/users/email", "/rows/1", "/photos/0/internal")
    )
    assert excluded["users"] == [{"name": "Ada"}, {"name": "Bob"}]
    # The excluded element is blanked, so the indices after it do not shift.
    assert excluded["rows"] == [{"id": 1}, None, {"id": 3}]
    assert excluded["photos"] == [{"url": "https://example.com/1.png"}]

    # A secret is kept only when its exact path is listed as mutable.
    explicit = redact_payload(payload, mutable_paths=("/api_key", "/auth"))
    assert explicit["api_key"] == "k"
    assert explicit["auth"] == {"scheme": "bearer"}
    assert "api_key" not in redact_payload(payload, mutable_paths=("/",))

    custom = redact_payload(payload, is_secret=lambda ptr: ptr.key == "email")
    assert custom["api_key"] == "k"
    assert custom["users"][0] == {"name": "Ada", "password": "pw"}

    with pytest.raises(TypeError, match="exclude"):
        redact_payload(payload, exclude="/name")  # type: ignore[arg-type]


def test_inspect_pointers_skips_keys_a_renderer_cannot_address() -> None:
    pointers = inspect_pointers({
        "constructor": {"name": "x"},
        "prototype": "p",
        "rows": [{"__proto__": 1, "id": 2}],
    })
    assert [p.path for p in pointers] == ["/rows"]
    assert pointers[0].element_keys == ("id",)


def test_round2_runtime_validation_alignment_and_calibration(tmp_path: Path) -> None:
    q_bool = DecisionQuestion(id="b", kind=QuestionKind.BOOLEAN, prompt="Ok?")
    q_score = DecisionQuestion(
        id="s", kind=QuestionKind.SCORE, prompt="Rate", options=("low", "mid", "high")
    )
    # Lone yes in [0, 1] is preserved, not inflated to 1.0.
    lone = answer_from_distribution(q_bool, DecisionDistribution({"yes": 0.3}))
    assert lone.yes == pytest.approx(0.3)
    assert lone.distribution.probabilities["no"] == pytest.approx(0.7)

    for bad_bool in ({}, {"yes": -1.0, "no": 2.0}, {"yes": float("nan"), "no": 0.5}):
        with pytest.raises(A2uiValidationError):
            answer_from_distribution(q_bool, DecisionDistribution(bad_bool))

    for bad_score in ({}, {"low": float("nan"), "mid": 0.5, "high": 0.5}):
        with pytest.raises(A2uiValidationError):
            answer_from_distribution(q_score, DecisionDistribution(bad_score))

    # invoke_decision_model aligns order, rejects duplicates/unknowns, wraps errors.
    q1 = DecisionQuestion(id="q1", kind=QuestionKind.BOOLEAN, prompt="One?")
    q2 = DecisionQuestion(id="q2", kind=QuestionKind.BOOLEAN, prompt="Two?")
    a1 = DecisionAnswer("q1", DecisionDistribution({"yes": 0.8, "no": 0.2}))
    a2 = DecisionAnswer("q2", DecisionDistribution({"yes": 0.2, "no": 0.8}))
    batch = DecisionBatch(questions=(q1, q2))

    async def reversed_model(_b: DecisionBatch) -> list[DecisionAnswer]:
        return [a2, a1]

    aligned = asyncio.run(invoke_decision_model(reversed_model, batch))
    assert [a.question_id for a in aligned] == ["q1", "q2"]

    async def dup_model(_b: DecisionBatch) -> list[DecisionAnswer]:
        return [a1, a1, a2]

    with pytest.raises(DecisionModelError, match="duplicate"):
        asyncio.run(invoke_decision_model(dup_model, batch))

    async def unknown_model(_b: DecisionBatch) -> list[DecisionAnswer]:
        return [a1, a2, DecisionAnswer("extra", DecisionDistribution({"yes": 1.0}))]

    with pytest.raises(DecisionModelError, match="unexpected"):
        asyncio.run(invoke_decision_model(unknown_model, batch))

    async def boom_model(_b: DecisionBatch) -> list[DecisionAnswer]:
        raise RuntimeError("boom")

    with pytest.raises(DecisionModelError, match="boom"):
        asyncio.run(invoke_decision_model(boom_model, batch))

    async def internal_timeout_model(_b: DecisionBatch) -> list[DecisionAnswer]:
        raise asyncio.TimeoutError()

    with pytest.raises(DecisionModelError, match=r"^Decision model timed out\.$"):
        asyncio.run(invoke_decision_model(internal_timeout_model, batch))

    # Calibration rejects bool and null JSON temperature; MockDecisionModel validates tuples.
    with pytest.raises(ValueError, match="positive"):
        Calibration(temperature=True)  # type: ignore[arg-type]
    bad_cal = tmp_path / "cal.json"
    bad_cal.write_text('{"p": {"temperature": null}}', encoding="utf-8")
    with pytest.raises(ValueError, match="positive"):
        Calibration.load(bad_cal, profile_key="p")

    q_choice = DecisionQuestion(
        id="c", kind=QuestionKind.CHOICE, prompt="Pick", options=("a", "b")
    )
    for bad_spec in (("a", 1.5), ("a", -0.5), ("a",)):
        m = MockDecisionModel(scripted_answers={"c": bad_spec})  # type: ignore[dict-item]
        with pytest.raises(ValueError):
            asyncio.run(m(DecisionBatch(questions=(q_choice,))))

    # DecisionBatch guards bare strings and supports hash().
    assert isinstance(hash(DecisionBatch()), int)
    with pytest.raises(TypeError, match="conversation"):
        DecisionBatch(conversation="hello")  # type: ignore[arg-type]


def test_round2_secret_redaction_semantic_types_catalog_and_transport() -> None:
    # Separator-free secret keys redacted; benign tokens/cookieConsent/hasPassword kept.
    ptrs = {
        p.path: p
        for p in inspect_pointers({
            "apikey": "sk1",
            "APIKEY": "sk2",
            "x_apikey": "sk3",
            "maxTokens": 4096,
            "total_tokens": 120,
            "nextPageToken": "cursor1",
            "designTokens": {"primary": "#fff"},
            "cookieConsent": True,
            "hasPassword": True,
        })
    }
    for leaked in ("/apikey", "/APIKEY", "/x_apikey"):
        assert leaked not in ptrs
    for kept in (
        "/maxTokens",
        "/total_tokens",
        "/nextPageToken",
        "/designTokens",
        "/designTokens/primary",
        "/cookieConsent",
        "/hasPassword",
    ):
        assert kept in ptrs

    # DefaultSecretFilter multi-word extra_keys, bare string rejection, prefix allowlist, group labels.
    with pytest.raises(TypeError, match="extra_keys"):
        DefaultSecretFilter(extra_keys="badge")
    multi_filter = DefaultSecretFilter(extra_keys=("badge_id",))
    multi_ptrs = {
        p.path: p
        for p in inspect_pointers(
            {"userId": "u1", "orderId": "o1", "badgeId": "b1", "name": "Alice"},
            is_secret=multi_filter,
        )
    }
    assert "/userId" in multi_ptrs and "/orderId" in multi_ptrs
    assert "/badgeId" not in multi_ptrs

    grp_ptrs = inspect_pointers(
        {"groups": [{"badge": "SECRET-999", "items": [{"x": 1}]}]},
        is_secret=DefaultSecretFilter(extra_keys=("badge",)),
    )
    for p in grp_ptrs:
        assert p.label != "SECRET-999"
        assert p.hints.get("groupLabel") != "SECRET-999"

    # Semantic-type array filter + index>0 sample sync + explicit mutable array column.
    sem_ptrs = {
        p.path: p
        for p in inspect_pointers(
            {"people": [{"contact": "bob@example.com", "name": "Bob"}]},
            is_secret=lambda p: p.semantic_type == SemanticType.EMAIL,
        )
    }
    assert "contact" not in sem_ptrs["/people"].element_keys

    photo_ptrs = {
        p.path: p
        for p in inspect_pointers(
            {"items": [{"photo": ""}, {"photo": "https://example.com/p.png"}]},
            is_secret=lambda p: p.path == "/items/0/photo",
        )
    }
    assert "photo" not in photo_ptrs["/items"].element_keys
    assert photo_ptrs["/items"].sample_pointers == ()

    mut_arr = {
        p.path: p
        for p in inspect_pointers(
            {"users": [{"name": "Alice", "apiKey": "sk-1"}]},
            mutable_paths={"/users/0/apiKey"},
        )
    }
    assert "apiKey" in mut_arr["/users"].element_keys

    # SQL / class prose false positives and durationMin.
    for prose in (
        "Select an option from the dropdown",
        "Delete items from your cart",
        "Update your profile from settings",
        "Insert coin into slot",
        "class notes for Monday",
    ):
        sem, _ = classify_scalar(prose)
        assert sem is not SemanticType.CODE, f"Misclassified as CODE: {prose!r}"
    assert classify_scalar("SELECT id FROM users")[0] is SemanticType.CODE
    assert classify_scalar(30, "durationMin") == (
        SemanticType.DURATION,
        {"unit": "minutes", "keyHint": "min"},
    )
    assert classify_scalar(15, "cookTimeMin")[0] is SemanticType.DURATION
    assert classify_scalar(100, "priceMin")[0] is SemanticType.CURRENCY

    # CatalogDecisionGraph deep-copies prop_schema.
    basic = BasicCatalog("v1.0")
    graph = CatalogDecisionGraph([basic])
    opt = graph.get_component("ChoicePicker")
    assert opt is not None
    opt_slot = opt.get_slot("options")
    assert opt_slot is not None
    opt_slot.schema["items"]["_MUTATION_TEST"] = True
    backing = graph._helpers[basic.catalog_id].get_property_schema(
        "ChoicePicker", "options"
    )
    assert "_MUTATION_TEST" not in backing["items"]

    # Transport [updateComponents, deleteSurface] on defaultless v1.0 surface.
    from a2ui.builder.v1_0 import Card, Column, DynamicString, Text

    @macro()
    def MiniTile(title: DynamicString) -> Card:
        """Displays a mini tile."""
        return Card(child=Column(children=[Text(text=title)]))

    state = RendererState([basic])
    state.apply(
        to_message_models([{"version": "1.0", "createSurface": {"surfaceId": "s4"}}])
    )
    turn2_msgs = to_message_models([
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s4",
                "components": [{
                    "id": "root",
                    "component": "MiniTile",
                    "@catalogId": "urn:test:macros",
                    "title": "Hi",
                }],
            },
        },
        {"version": "1.0", "deleteSurface": {"surfaceId": "s4"}},
    ])
    lowered = lower_for_transport(
        turn2_msgs,
        transport_catalogs=[basic],
        macros=[MiniTile],
        macro_catalog_id="urn:test:macros",
        renderer_state=state,
    )
    assert len(lowered) == 2


def test_trust_boundary_redaction_and_linear_regex_guards() -> None:
    import time
    from a2ui.inference_formats.experimental.decision import PointerSummary

    # H1: Group labels respect semantic is_secret and exclude filters.
    sem_ptrs = inspect_pointers(
        {"groups": [{"contact": "bob@example.com", "items": [{"x": 1}]}]},
        is_secret=lambda p: p.semantic_type == SemanticType.EMAIL,
    )
    sem_sec = next(p for p in sem_ptrs if p.path == "/groups/0/items")
    assert sem_sec.label != "bob@example.com"
    assert "groupLabel" not in sem_sec.hints

    ex_ptrs = inspect_pointers(
        {"groups": [{"title": "Jane Roe", "items": [{"x": 1}]}]},
        exclude={"/groups/title"},
    )
    ex_sec = next(p for p in ex_ptrs if p.path == "/groups/0/items")
    assert ex_sec.label != "Jane Roe"
    assert "groupLabel" not in ex_sec.hints

    # H2 & H3: Linear-time regexes on blank-line runs and long uppercase keys.
    start = time.perf_counter()
    inspect_pointers({"note": "a" + "\n" * 16000 + "a"})
    assert time.perf_counter() - start < 0.5

    start = time.perf_counter()
    inspect_pointers({"A" * 2000: {f"k{i}": i for i in range(50)}})
    assert time.perf_counter() - start < 0.5

    # H4: DefaultSecretFilter key allowlist does not exempt secret descendants.
    allow_ptrs = {
        p.path: p
        for p in inspect_pointers(
            {"token": {"displayName": "Public", "apiKey": "sk_1", "password": "pw"}},
            is_secret=DefaultSecretFilter(allowlist=("token",)),
        )
    }
    assert "/token/displayName" in allow_ptrs
    assert "/token/apiKey" not in allow_ptrs
    assert "/token/password" not in allow_ptrs

    # H5: Marking an array mutable keeps secret columns redacted.
    arr_ptrs = {
        p.path: p
        for p in inspect_pointers(
            {"users": [{"name": "Alice", "apiKey": "sk-1", "password": "pw"}]},
            mutable_paths={"/users"},
        )
    }
    assert arr_ptrs["/users"].element_keys == ("name",)

    # M2 & M3: Dotted, colon-delimited, and numbered secret keys are redacted.
    flat_ptrs = {
        p.path
        for p in inspect_pointers({
            "title": "ok",
            "auth.token": "t",
            "user.password": "p",
            "db:password": "p2",
            "apiKey2": "sk-2",
            "password2": "pw-2",
        })
    }
    assert "/title" in flat_ptrs
    for secret in (
        "/auth.token",
        "/user.password",
        "/db:password",
        "/apiKey2",
        "/password2",
    ):
        assert secret not in flat_ptrs

    # M7: PointerSummary uses coarse value_type without a diverging key table.
    p_num = PointerSummary(
        path="/count", value_type="number", cardinality=1, label="Count"
    )
    assert p_num.semantic_type is SemanticType.NUMBER
    p_img = PointerSummary(path="/imageCount", value_type="number", cardinality=1)
    assert p_img.semantic_type is SemanticType.NUMBER

    # M8: Media file extensions take precedence over framing key hints.
    assert (
        classify_scalar("https://example.com/intro.mp4", key="heroVideo")[0]
        is SemanticType.VIDEO_URL
    )
    assert (
        classify_scalar("https://example.com/theme.mp3", key="coverAudio")[0]
        is SemanticType.AUDIO_URL
    )


def test_runtime_models_catalog_and_transport_edge_cases() -> None:
    import math
    from a2ui.builder.v1_0 import Card, Column, DynamicString, Text
    from a2ui.core import Catalog
    from a2ui.inference_formats.experimental.decision import (
        SlotKind,
        ask,
        coerce_decision_payload,
        yes_no,
    )

    # H6: MockDecisionModel preserves lone yes/no boolean mappings.
    q_bool = DecisionQuestion(id="b", kind=QuestionKind.BOOLEAN, prompt="Ok?")
    ans1 = asyncio.run(
        MockDecisionModel(scripted_answers={"b": {"yes": 0.3}})(
            DecisionBatch(questions=(q_bool,))
        )
    )[0]
    assert ans1.yes == pytest.approx(0.3)
    ans2 = asyncio.run(
        MockDecisionModel(scripted_answers={"b": {"yes": 0.0}})(
            DecisionBatch(questions=(q_bool,))
        )
    )[0]
    assert ans2.yes == pytest.approx(0.0)

    # M14: Lone "no" boolean path, duplicate batch IDs, pair_count, coerce_decision_payload.
    lone_no = answer_from_distribution(q_bool, DecisionDistribution({"no": 0.3}))
    assert lone_no.yes == pytest.approx(0.7)
    with pytest.raises(A2uiValidationError):
        DecisionBatch(questions=(q_bool, q_bool))
    assert DecisionBatch(questions=(q_bool,)).pair_count() == 2
    assert coerce_decision_payload('{"a": 1}') == {"a": 1}

    # H7: normalized_entropy handles extreme weights without math domain error.
    for dist in (
        {"a": 1e-200, "b": 1e200},
        {"a": 1e308, "b": 1e308},
        {"a": float("inf"), "b": 0.5},
        {"a": -0.5, "b": 0.5},
    ):
        e = DecisionDistribution(dist).normalized_entropy()
        assert 0.0 <= e <= 1.0 and math.isfinite(e)

    # H9 & M1: pick() rejects negative probabilities; DecisionDistribution rejects bools.
    neg_ans = DecisionAnswer("q", DecisionDistribution({"a": 0.4, "b": -0.8}))
    assert neg_ans.pick(min_margin=0.9) is None
    assert neg_ans.pick() is None
    with pytest.raises(A2uiValidationError):
        DecisionDistribution({"yes": True, "no": False})

    # M9 & M11: ask() rejects non-Mapping shared_context; generator errors are wrapped.
    with pytest.raises(A2uiValidationError, match="shared_context"):
        asyncio.run(ask(MockDecisionModel(), "state", shared_context=yes_no("Bad?"), q=yes_no("Q?")))  # type: ignore[arg-type]

    def failing_iter() -> Any:
        yield DecisionAnswer("b", DecisionDistribution({"yes": 0.8, "no": 0.2}))
        raise RuntimeError("mid-stream failure")

    async def gen_model(_b: DecisionBatch) -> Any:
        return failing_iter()

    with pytest.raises(DecisionModelError, match="mid-stream failure"):
        asyncio.run(
            invoke_decision_model(gen_model, DecisionBatch(questions=(q_bool,)))
        )

    # M6 & M14: CatalogDecisionGraph delegates action slot detection to _shared.is_action_slot.
    cat = Catalog.from_json(
        {
            "catalogId": "urn:test:events",
            "components": {
                "ScheduleCard": {
                    "type": "object",
                    "properties": {
                        "item": {
                            "oneOf": [
                                {
                                    "type": "object",
                                    "properties": {
                                        "event": {"type": "string"},
                                        "date": {"type": "string"},
                                    },
                                    "required": ["event", "date"],
                                },
                                {"type": "string"},
                            ]
                        },
                        "onTrigger": {
                            "type": "object",
                            "properties": {"event": {"type": "object"}},
                            "required": ["event"],
                        },
                    },
                }
            },
        },
        protocol_version="v1.0",
    )
    graph = CatalogDecisionGraph([cat])
    assert ("urn:test:events", "ScheduleCard") in graph.components_by_key()
    comp = graph.get_component("ScheduleCard")
    assert comp is not None
    assert comp.get_slot("item") is not None
    assert comp.get_slot("item").kind is not SlotKind.ACTION  # type: ignore[union-attr]
    assert comp.get_slot("onTrigger") is not None
    assert comp.get_slot("onTrigger").kind is SlotKind.ACTION  # type: ignore[union-attr]

    # H8: Stateless lower_for_transport maps macro_catalog_id in surface_catalogs.
    basic = BasicCatalog("v1.0")

    @macro()
    def MiniTile2(title: DynamicString) -> Card:
        """Displays a mini tile."""
        return Card(child=Column(children=[Text(text=title)]))

    msgs = to_message_models([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "root", "component": "MiniTile2", "title": "Hello"}],
        },
    }])
    lowered = lower_for_transport(
        msgs,
        transport_catalogs=[basic],
        macros=[MiniTile2],
        macro_catalog_id="urn:test:macros",
        surface_catalogs={"s1": "urn:test:macros"},
    )
    dumped = [m.model_dump(by_alias=True, exclude_none=True) for m in lowered]
    comp_types = [c["component"] for c in dumped[0]["updateComponents"]["components"]]
    assert "Card" in comp_types
    assert "MiniTile2" not in comp_types
