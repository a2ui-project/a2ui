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

import json
from typing import Any
import warnings

import httpx
import pytest

from a2ui.core import A2uiValidationError
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.inference_formats import to_message_models
from a2ui.inference_formats.experimental.decision import (
    Calibration,
    CatalogDecisionGraph,
    DecisionBackendError,
    DecisionBatch,
    DecisionQuestion,
    DecisionWireFormat,
    ExpressSurfaceSpec,
    JevHttpBackend,
    QuestionKind,
    SemanticType,
    StepZeroLogprobBackend,
    TextInputPart,
    classify_scalar,
    create_decision_backend,
    inspect_pointers,
    lower_for_transport,
)
from a2ui.transformers.macros import macro
from a2ui.utils import RendererState


def test_create_decision_backend_does_not_leak_jev_key_to_step0(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("JEV_API_KEY", "secret-jev-key")
    monkeypatch.delenv("A2UI_DECISION_AUTH", raising=False)
    monkeypatch.delenv("A2UI_DECISION_TOKEN", raising=False)

    backend = create_decision_backend(
        "step0",
        endpoint_url="http://localhost:8000/v1/completions",
        model="local-model",
    )
    assert isinstance(backend, StepZeroLogprobBackend)
    assert backend._auth is None


def test_jev_http_backend_validates_wire_format_and_parses_query_url() -> None:
    with pytest.raises(ValueError):
        JevHttpBackend(
            "https://example.invalid/v1/systemone",
            wire_format="not-a-wire-format",
        )

    backend = JevHttpBackend(
        "https://generativelanguage.googleapis.com/v1beta/decisions?alt=json",
        wire_format=DecisionWireFormat.AUTO,
    )
    assert backend._is_gemini_decisions() is True
    assert backend._is_systemone() is False


@pytest.mark.asyncio
async def test_native_jev_and_step0_include_text_input_parts() -> None:
    captured_native: dict[str, Any] = {}

    def native_handler(request: httpx.Request) -> httpx.Response:
        captured_native["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "answers": [{
                    "question_id": "q1",
                    "probabilities": {"yes": 0.9, "no": 0.1},
                }]
            },
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(native_handler)
    ) as client:
        backend = JevHttpBackend(
            "https://jev.invalid/decide",
            wire_format=DecisionWireFormat.JEV,
            client=client,
        )
        batch = DecisionBatch(
            state="Primary state",
            input_parts=(TextInputPart("Supplemental text"),),
            questions=(
                DecisionQuestion(
                    id="q1",
                    kind=QuestionKind.BOOLEAN,
                    prompt="Is this valid?",
                ),
            ),
        )
        answers = await backend.answer(batch)
        assert len(answers) == 1
        assert "Supplemental text" in captured_native["body"]["shared_context"]["state"]

    captured_step0: dict[str, Any] = {}

    def step0_handler(request: httpx.Request) -> httpx.Response:
        captured_step0["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "logprobs": {
                            "top_logprobs": [{"A": -0.1, "B": -2.3}],
                        }
                    }
                ]
            },
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(step0_handler)
    ) as client:
        step0 = StepZeroLogprobBackend(
            "http://localhost:8000/v1/completions",
            "local-model",
            client=client,
        )
        answers = await step0.answer(batch)
        assert len(answers) == 1
        assert "Supplemental text" in captured_step0["body"]["prompt"]


def test_calibration_scales_distribution_deterministically() -> None:
    probs = {"a": 0.8, "b": 0.2}
    sharper = Calibration(temperature=0.5).apply(probs)
    flatter = Calibration(temperature=2.0).apply(probs)
    assert sharper["a"] > probs["a"]
    assert flatter["a"] < probs["a"]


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
        create_decision_backend("mock")
    assert any(
        "[EXPERIMENTAL] create_decision_backend" in str(w.message) for w in caught
    )


def test_create_decision_backend_does_not_cross_send_adc_or_vendor_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("JEV_API_KEY", "jev-vendor-secret")
    monkeypatch.delenv("A2UI_DECISION_URL", raising=False)
    monkeypatch.delenv("A2UI_DECISION_AUTH", raising=False)
    monkeypatch.delenv("A2UI_DECISION_TOKEN", raising=False)

    # auth="adc" must not silently select the hosted TypeSafe URL.
    with pytest.raises(ValueError, match="A2UI_DECISION_URL"):
        create_decision_backend("jev", auth="adc")

    # Custom endpoint URL must not inherit the vendor key.
    custom = create_decision_backend(
        "jev", endpoint_url="https://internal.example.com/v1/systemone"
    )
    assert isinstance(custom, JevHttpBackend)
    assert custom._auth is None


@pytest.mark.asyncio
async def test_step_zero_logprob_keeps_max_and_raises_on_missing_logprobs() -> None:
    batch = DecisionBatch(
        state="Pick one",
        questions=(
            DecisionQuestion(
                id="q1",
                kind=QuestionKind.CHOICE,
                prompt="Choose",
                options=("alpha", "beta"),
            ),
        ),
    )

    def _max_handler(request: httpx.Request) -> httpx.Response:
        del request
        return httpx.Response(
            200,
            json={
                "choices": [{
                    "logprobs": {
                        "top_logprobs": [{" A": -0.1, " B": -2.5, "B": -3.0, "A": -3.5}]
                    }
                }]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(_max_handler)) as client:
        backend = StepZeroLogprobBackend(
            "https://step0.example.com/v1/completions",
            model="test-model",
            client=client,
        )
        (ans,) = await backend.answer(batch)
        assert ans.top()[0] == "alpha"
        assert ans.distribution.probabilities["alpha"] > 0.85

    def _null_logprobs_handler(request: httpx.Request) -> httpx.Response:
        del request
        return httpx.Response(200, json={"choices": [{"logprobs": None}]})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_null_logprobs_handler)
    ) as client:
        backend = StepZeroLogprobBackend(
            "https://step0.example.com/v1/completions",
            model="test-model",
            client=client,
        )
        with pytest.raises(DecisionBackendError, match="logprobs"):
            await backend.answer(batch)


@pytest.mark.asyncio
async def test_jev_backend_raises_on_omitted_answer_entries() -> None:
    batch = DecisionBatch(
        state="Service degraded",
        questions=(
            DecisionQuestion(
                id="gate:alert", kind=QuestionKind.BOOLEAN, prompt="Alert?"
            ),
        ),
    )
    for wire_fmt, body in (
        (DecisionWireFormat.SYSTEMONE, {"answers": {}}),
        (DecisionWireFormat.JEV, {"answers": []}),
        (DecisionWireFormat.GEMINI_DECISIONS, {"error": "overloaded"}),
    ):

        def _handler(
            request: httpx.Request, payload: dict[str, object] = body
        ) -> httpx.Response:
            del request
            return httpx.Response(200, json=payload)

        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler)) as client:
            backend = JevHttpBackend(
                "https://jev.example.com/v1/systemone",
                wire_format=wire_fmt,
                client=client,
            )
            with pytest.raises(DecisionBackendError, match="omitted answer"):
                await backend.answer(batch)


def test_semantic_types_avoids_sql_backtracking_and_prose_false_positives() -> None:
    import time

    from a2ui.inference_formats.experimental.decision import SemanticType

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
    from a2ui.core import Catalog
    from a2ui.core.basic_catalog import BasicCatalog

    shared_comp = BasicCatalog("1.0").components["Text"]
    comp_name = shared_comp.name
    cat_a = Catalog("https://a.example/v1", "1.0", components=[shared_comp])
    cat_b = Catalog("https://b.example/v1", "1.0", components=[shared_comp])
    graph = CatalogDecisionGraph([cat_a, cat_b])
    assert graph.get_component(comp_name) is None
    assert graph.get_component(("https://a.example/v1", comp_name)) is not None
    assert graph.get_component(("https://b.example/v1", comp_name)) is not None
