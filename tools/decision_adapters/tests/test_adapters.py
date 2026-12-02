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

"""Unit and hardening tests for `a2ui_decision_adapters`."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from typing import Any

import httpx
import pytest

from a2ui.experimental.decision import (
    DecisionBatch,
    DecisionModelError,
    DecisionQuestion,
    MockDecisionModel,
    QuestionKind,
)
from a2ui_decision_adapters import (
    BackendCapabilities,
    DecisionWireFormat,
    GeminiDecisionAdapter,
    JevDecisionAdapter,
    StepZeroLogprobAdapter,
    create_decision_model,
    create_playground_model,
    sanitize_error_text,
    sanitize_url,
)
from a2ui_decision_adapters import adapters as adapters_mod


def _sample_batch() -> DecisionBatch:
    return DecisionBatch(
        shared_context={"intent": "Show host metrics"},
        questions=(
            DecisionQuestion(
                id="family",
                kind=QuestionKind.CHOICE,
                prompt="Pick family",
                options=("monitor", "inspect"),
            ),
            DecisionQuestion(
                id="gate:headline",
                kind=QuestionKind.BOOLEAN,
                prompt="Include headline?",
            ),
        ),
    )


def test_capabilities_defaults_match_adapter_profiles() -> None:
    jev = JevDecisionAdapter("https://api.typesafe.ai/v1/systemone")
    gemini = GeminiDecisionAdapter()
    step0 = StepZeroLogprobAdapter("https://llm.local/v1/completions", model="m")
    assert jev.capabilities == BackendCapabilities(two_stage=False)
    assert gemini.capabilities == BackendCapabilities(two_stage=False)
    assert step0.capabilities == BackendCapabilities(two_stage=True)


def test_sanitize_url_and_error_text_cover_all_schemes_and_malformed_hosts() -> None:
    # M3: non-HTTP schemes embedded in error messages must also be scrubbed.
    err = (
        "proxy failed for socks5://user:secret@proxy.internal:1080/p?token=abc#frag"
        " and https://u:p@api.example.com/v1?key=xyz"
    )
    cleaned = sanitize_error_text(err)
    assert "secret" not in cleaned
    assert "token=abc" not in cleaned
    assert "key=xyz" not in cleaned
    assert "socks5://proxy.internal:1080/p" in cleaned
    assert "https://api.example.com/v1" in cleaned

    # M5: malformed IPv6 brackets must not raise ValueError and must drop creds/query.
    malformed = "https://user:pw@bad[host]/v1/systemone?api_key=secret#frag"
    cleaned_malformed = sanitize_url(malformed)
    assert "pw" not in cleaned_malformed
    assert "secret" not in cleaned_malformed
    assert "frag" not in cleaned_malformed
    assert "bad[host]/v1/systemone" in cleaned_malformed


@pytest.mark.asyncio
async def test_http_error_detail_urls_are_sanitized() -> None:
    # M4: URLs inside JSON error bodies must be sanitized before raising.
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401,
            request=request,
            json={
                "error": {
                    "code": "UNAUTHENTICATED",
                    "message": (
                        "bad token for https://user:pw@api.example.com/v1?k=secret"
                    ),
                }
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        adapter = JevDecisionAdapter(
            "https://api.typesafe.ai/v1/systemone",
            client=client,
        )
        with pytest.raises(DecisionModelError) as exc_info:
            await adapter(_sample_batch())
    msg = str(exc_info.value)
    assert "UNAUTHENTICATED" in msg
    assert "pw" not in msg
    assert "secret" not in msg
    assert "https://api.example.com/v1" in msg


@pytest.mark.asyncio
async def test_adc_refresh_is_singleflight_per_event_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # M2: concurrent callers awaiting an ADC refresh share one worker thread call.
    calls = 0
    call_lock = threading.Lock()
    entered = threading.Event()
    release = threading.Event()

    def fake_adc_sync(timeout: float) -> str:
        nonlocal calls
        del timeout
        with call_lock:
            calls += 1
        entered.set()
        release.wait(timeout=2.0)
        return "adc-token-123"

    monkeypatch.setattr(adapters_mod, "_get_adc_token_sync", fake_adc_sync)

    adapter = JevDecisionAdapter(
        "https://api.typesafe.ai/v1/systemone",
        auth="adc",
    )

    t1 = asyncio.create_task(adapter._resolve_adc_token(adapter.endpoint_url))
    await asyncio.to_thread(entered.wait, 1.0)
    t2 = asyncio.create_task(adapter._resolve_adc_token(adapter.endpoint_url))
    t3 = asyncio.create_task(adapter._resolve_adc_token(adapter.endpoint_url))
    await asyncio.sleep(0.02)
    release.set()

    tokens = await asyncio.gather(t1, t2, t3)
    assert tokens == ["adc-token-123", "adc-token-123", "adc-token-123"]
    assert calls == 1


@pytest.mark.asyncio
async def test_step_zero_cancels_sibling_tasks_on_first_failure() -> None:
    # M1: when one step-0 request fails, sibling tasks are cancelled cleanly.
    cancelled_events = 0
    started = 0

    class _SlowThenFailTransport(httpx.AsyncBaseTransport):

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            nonlocal cancelled_events, started
            started += 1
            body = json.loads(request.content.decode("utf-8"))
            if "Pick family" in body["prompt"]:
                return httpx.Response(500, request=request, json={"error": "boom"})
            try:
                await asyncio.sleep(5.0)
            except asyncio.CancelledError:
                cancelled_events += 1
                raise
            return httpx.Response(200, request=request, json={})

    async with httpx.AsyncClient(transport=_SlowThenFailTransport()) as client:
        adapter = StepZeroLogprobAdapter(
            "https://llm.local/v1/completions",
            model="test-model",
            client=client,
        )
        t0 = time.monotonic()
        with pytest.raises(DecisionModelError):
            await adapter(_sample_batch())
        elapsed = time.monotonic() - t0
    assert elapsed < 2.0
    assert cancelled_events >= 1


@pytest.mark.asyncio
async def test_jev_systemone_and_gemini_adapters_roundtrip() -> None:
    seen_payloads: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_payloads.append(body)
        if request.url.path.endswith("/v1beta/decisions"):
            return httpx.Response(
                200,
                request=request,
                json={
                    "answers": {
                        "q_0": {
                            "probabilities": {
                                "monitor": 0.85,
                                "inspect": 0.10,
                                "none": 0.05,
                            }
                        },
                        "q_1": {"noul": 0.9},
                    },
                    "ms": 12.5,
                },
            )
        return httpx.Response(
            200,
            request=request,
            json={
                "answers": {
                    "family": {"probabilities": {"monitor": 0.9, "inspect": 0.1}},
                    "gate:headline": {"noul": 0.8},
                }
            },
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        jev = JevDecisionAdapter(
            "https://api.typesafe.ai/v1/systemone",
            wire_format=DecisionWireFormat.SYSTEMONE,
            client=client,
        )
        jev_answers = await jev(_sample_batch())
        assert [a.question_id for a in jev_answers] == ["family", "gate:headline"]
        assert jev_answers[0].top()[0] == "monitor"
        assert jev_answers[1].yes == pytest.approx(0.8)

        gemini = GeminiDecisionAdapter(client=client, auth="test-api-key")
        gem_answers = await gemini(_sample_batch())
        assert [a.question_id for a in gem_answers] == ["family", "gate:headline"]
        assert gem_answers[0].top()[0] == "monitor"
        assert gemini.last_call_latency_ms == pytest.approx(12.5)


def test_create_decision_model_factory_and_alias(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for env_key in (
        "A2UI_DECISION_BACKEND",
        "A2UI_DECISION_URL",
        "A2UI_DECISION_MODEL",
        "A2UI_DECISION_AUTH",
        "A2UI_DECISION_TOKEN",
        "JEV_API_KEY",
        "TYPESAFE_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
    ):
        monkeypatch.delenv(env_key, raising=False)

    assert create_playground_model is create_decision_model
    with pytest.raises(ValueError, match="A2UI_DECISION_BACKEND"):
        create_decision_model()

    mock = create_decision_model("mock")
    assert isinstance(mock, MockDecisionModel)

    monkeypatch.setenv("JEV_API_KEY", "ts_test_key")
    jev = create_decision_model("jev")
    assert isinstance(jev, JevDecisionAdapter)
    assert jev.backend_kind == "jev"

    monkeypatch.setenv("GEMINI_API_KEY", "gem_test_key")
    gem = create_decision_model("gemini")
    assert isinstance(gem, GeminiDecisionAdapter)
    assert gem.backend_kind == "gemini"


@pytest.mark.asyncio
async def test_systemone_score_only_and_invalid_probs_error_wrapping() -> None:
    score_q = DecisionQuestion(
        id="stakes",
        kind=QuestionKind.SCORE,
        prompt="Rate stakes",
        options=("0", "1", "2", "3"),
    )

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        if body.get("state") == "score-only":
            return httpx.Response(200, json={"answers": {"stakes": {"score": 1.5}}})
        return httpx.Response(200, json={"answers": {"stakes": {"probabilities": {}}}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = JevDecisionAdapter(
            "https://api.typesafe.ai/v1/systemone",
            auth="k",
            client=client,
        )
        answers = await adapter(DecisionBatch(state="score-only", questions=(score_q,)))
        assert answers[0].expected == pytest.approx(1.5)

        with pytest.raises(DecisionModelError, match="invalid answer"):
            await adapter(DecisionBatch(state="empty-probs", questions=(score_q,)))


def test_malformed_bracketed_url_handled_safely_in_factory() -> None:
    adapter = create_decision_model(
        "jev",
        endpoint_url="https://bad[host]/v1/systemone",
        auth="k",
    )
    assert isinstance(adapter, JevDecisionAdapter)
