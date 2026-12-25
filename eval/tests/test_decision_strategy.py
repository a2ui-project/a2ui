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

"""Unit tests for the composed `decision` eval strategy and compare_strategies CLI."""

from __future__ import annotations

from pathlib import Path
import sys
from typing import Any

from inspect_ai.dataset import MemoryDataset, Sample
import pytest

from a2ui_eval.runner import SUPPORTED_STRATEGIES, validate_strategy
from a2ui_eval.strategies import STRATEGY_OPTION_KEYS, get_solver
import main as eval_main
import tasks

BIN_DIR = Path(__file__).resolve().parents[1] / "bin"
if str(BIN_DIR) not in sys.path:
    sys.path.insert(0, str(BIN_DIR))

import compare_strategies  # noqa: E402
import report_evals  # noqa: E402


def test_decision_strategy_registered_and_valid() -> None:
    assert "decision" in SUPPORTED_STRATEGIES
    assert "strategy_options" in STRATEGY_OPTION_KEYS
    validate_strategy("decision")
    solvers = get_solver(
        "decision", "1.0", strategy_options={"decision_backend": "mock"}
    )
    assert len(solvers) == 3


def test_tasks_accept_strategy_options_on_v1_0_and_v0_9_1(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        tasks,
        "load_a2ui_dataset",
        lambda **_: MemoryDataset(samples=[Sample(input="test", target="test")]),
    )
    t1 = tasks.a2ui_v1_0_eval(
        strategy="decision",
        dataset="decision_v1_0",
        strategy_options={"decision_backend": "mock"},
    )
    assert t1 is not None
    t09 = tasks.a2ui_v0_9_1_eval(
        strategy="express", dataset="core_v0_9_1", strategy_options=None
    )
    assert t09 is not None


def test_report_evals_strategy_summary_and_compare_table() -> None:
    fake_log = {
        "samples": [{
            "scores": {
                "a2ui_scorer": {"value": 1.0},
                "measured_model_graded_qa": {"value": "C"},
            },
            "metadata": {
                "decision_backend": "gemini",
                "decision_model_id": "gemini-decision-1",
                "decision_latency_ms": 220.0,
                "decision_calls": 2,
                "decision_fallback": False,
                "inference_input_tokens": 1700,
                "inference_output_tokens": 800,
                "inference_duration_seconds": 8.5,
            },
        }]
    }
    summary = report_evals.strategy_summary(fake_log)
    assert summary["algorithmic_pass_rate"] == 1.0
    assert summary["combined_pass_rate"] == 1.0
    assert summary["fallback_rate"] == 0.0
    assert summary["median_input_tokens"] == 1700.0
    assert summary["median_output_tokens"] == 800.0
    assert summary["median_duration_seconds"] == 8.5
    assert summary["round_trips_per_surface"] == 2.0

    fallback_log = {
        "samples": [
            {"scores": {}, "metadata": {"decision_fallback": True}},
            {"scores": {}, "metadata": {"decision_fallback": False}},
        ]
    }
    assert report_evals.strategy_summary(fallback_log)["fallback_rate"] == 0.5
    table = compare_strategies.render_markdown_table([{
        "version": "1.0",
        "strategy": "decision",
        "model": "google/gemini-3.6-flash",
        "dataset": "decision_v1_0",
        "decision_backend": "gemini",
        "total_samples": 1,
        "algorithmic_pass_rate": 1.0,
        "judge_pass_rate": 1.0,
        "combined_pass_rate": 1.0,
        "median_input_tokens": 1700.0,
        "median_output_tokens": 800.0,
        "median_duration_seconds": 8.5,
        "median_decision_latency_ms": 220.0,
        "cached": False,
    }])
    assert (
        "| `decision` | `1.0` | `google/gemini-3.6-flash` | `decision_v1_0` |"
        " `gemini` |"
        in table
    )


def test_decision_fallback_prefix_detection_and_degraded_metadata() -> None:
    from types import SimpleNamespace

    from a2ui.experimental.decision.format import SynthesisResult
    from a2ui_eval.strategies import decision as decision_mod

    fake_log = {
        "samples": [
            {
                "scores": {
                    "a2ui_scorer": {"value": 1.0},
                    "measured_model_graded_qa": {"value": "C"},
                },
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_fallback": True,
                    "decision_degraded": False,
                    "decision_uncovered_capabilities": ["DateTimeInput"],
                    "decision_sufficiency_probability": 0.9,
                },
            },
            {
                "scores": {
                    "a2ui_scorer": {"value": 1.0},
                    "measured_model_graded_qa": {"value": "C"},
                },
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_fallback": False,
                    "decision_degraded": True,
                    "decision_uncovered_capabilities": ["Modal"],
                    "decision_sufficiency_probability": 0.4,
                },
            },
        ]
    }
    summary = report_evals.strategy_summary(fake_log)
    assert summary["fallback_rate"] == 0.5
    for tier in ("fallback_full_catalog", "fallback_pruned_catalog"):
        st = SimpleNamespace(metadata={})
        decision_mod._record_decision_metadata(
            st,
            "gemini",
            "gemini-decision-1",
            [
                SynthesisResult(
                    messages=(),
                    tier=tier,
                    decision_calls=1,
                    decision_latency_ms=42.0,
                )
            ],
        )
        assert st.metadata["decision_fallback"] is True
        assert st.metadata["decision_tier"] == tier


def test_express_fallback_includes_original_user_request(monkeypatch: Any) -> None:
    import asyncio
    from types import SimpleNamespace

    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.experimental.decision.format import DecisionBlock
    from a2ui_eval.strategies import decision as decision_mod

    captured_messages: list[Any] = []

    class _FakeModel:

        async def generate(self, messages: list[Any]) -> Any:
            captured_messages.extend(messages)
            return SimpleNamespace(completion='<a2ui>\nroot = Text("ok")\n</a2ui>')

    monkeypatch.setattr(decision_mod, "get_model", lambda: _FakeModel())
    fake_state = SimpleNamespace(
        input_text="Build a flight booker with departure DateTimeInput and seat picker",
        metadata={"allowed_surface_ids": ["main"]},
    )
    basic = BasicCatalog("v1.0")
    fallback = decision_mod._make_express_fallback(fake_state, [basic])  # type: ignore[arg-type]
    block = DecisionBlock(
        surface_id="main",
        intent="Book a flight",
        payload={"origin": "SFO"},
    )
    asyncio.run(fallback(block, [basic]))
    assert len(captured_messages) == 2
    sys_content = str(captured_messages[0].content)
    user_content = str(captured_messages[1].content)
    assert "main" in sys_content
    assert (
        "Build a flight booker with departure DateTimeInput and seat picker"
        in user_content
    )
    assert "Book a flight" in user_content
    assert '"origin": "SFO"' in user_content


def test_build_eval_set_kwargs_forwards_eval_wide_cache() -> None:
    import main as eval_main

    parser = eval_main._build_arg_parser()
    uncached_args = parser.parse_args([])
    cached_args = parser.parse_args(["--cache-generations"])

    uncached_kwargs = eval_main._build_eval_set_kwargs(
        tasks=[],
        model="google/gemini-3.6-flash",
        args=uncached_args,
        runtime=eval_main.resolve_runtime_settings(uncached_args),
    )
    cached_kwargs = eval_main._build_eval_set_kwargs(
        tasks=[],
        model="google/gemini-3.6-flash",
        args=cached_args,
        runtime=eval_main.resolve_runtime_settings(cached_args),
    )

    assert "cache" not in uncached_kwargs
    assert cached_kwargs["cache"] is True


def test_express_fallback_accumulates_usage(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    from types import SimpleNamespace

    from a2ui.core.basic_catalog import BasicCatalog
    from a2ui.experimental.decision.format import DecisionBlock
    from a2ui_eval.shared import utils as utils_mod
    from a2ui_eval.strategies import decision as decision_mod

    usage_state = {
        "input": 100,
        "output": 40,
        "cache_read": 10,
        "cache_write": 0,
        "reasoning": 5,
    }

    def fake_sample_usage() -> dict[str, Any]:
        return {
            "mock/model": SimpleNamespace(
                input_tokens=usage_state["input"],
                output_tokens=usage_state["output"],
                input_tokens_cache_read=usage_state["cache_read"],
                input_tokens_cache_write=usage_state["cache_write"],
                reasoning_tokens=usage_state["reasoning"],
            )
        }

    class _FakeModel:

        async def generate(self, messages: list[Any], **kwargs: Any) -> Any:
            del messages, kwargs
            usage_state["input"] += 250
            usage_state["output"] += 80
            usage_state["cache_read"] += 20
            usage_state["reasoning"] += 15
            return SimpleNamespace(
                completion='<a2ui>\nroot = Text("ok")\n</a2ui>', time=1.25
            )

    monkeypatch.setattr(utils_mod, "sample_model_usage", fake_sample_usage)
    monkeypatch.setattr(decision_mod, "get_model", lambda: _FakeModel())

    fake_state = SimpleNamespace(
        model="mock/model",
        input_text="Render a dashboard",
        metadata={
            "allowed_surface_ids": ["main"],
            "inference_input_tokens": 110,
            "inference_output_tokens": 40,
            "inference_cached_tokens": 10,
            "inference_reasoning_tokens": 5,
            "inference_duration_seconds": 0.5,
        },
    )
    basic = BasicCatalog("v1.0")
    fallback = decision_mod._make_express_fallback(
        fake_state, [basic]  # type: ignore[arg-type]
    )
    block = DecisionBlock(surface_id="main", intent="Dashboard", payload={"a": 1})
    asyncio.run(fallback(block, [basic]))

    assert fake_state.metadata["inference_input_tokens"] == 380
    assert fake_state.metadata["inference_output_tokens"] == 120
    assert fake_state.metadata["inference_cached_tokens"] == 30
    assert fake_state.metadata["inference_reasoning_tokens"] == 20
    assert fake_state.metadata["inference_duration_seconds"] == pytest.approx(1.75)


def test_synthesize_completion_propagates_decision_model_error_and_records_metadata() -> (
    None
):
    import asyncio
    from types import SimpleNamespace

    from a2ui.agent import A2uiCompilationParseError
    from a2ui.experimental.decision import DecisionModelError
    from a2ui.experimental.decision.format import SynthesisResult
    from a2ui_eval.strategies import decision as decision_mod

    class _FakeParser:

        def __init__(self, exc: Exception) -> None:
            self._exc = exc

        async def parse_response_async(self, *args: Any, **kwargs: Any) -> Any:
            del args, kwargs
            await self._synth_ref.synthesize(None)
            raise self._exc

    class _FakeSynthesizer:

        async def synthesize(self, *args: Any, **kwargs: Any) -> SynthesisResult:
            del args, kwargs
            return SynthesisResult(
                messages=(),
                tier="template",
                template_id="status_card",
                decision_calls=1,
                decision_latency_ms=42.5,
            )

    class _FakeFormat:

        def __init__(self, exc: Exception) -> None:
            self.synthesizer = _FakeSynthesizer()
            self._parser = _FakeParser(exc)
            self._parser._synth_ref = self.synthesizer  # type: ignore[attr-defined]

        def create_parser(self) -> _FakeParser:
            return self._parser

    # 1. DecisionModelError must propagate while still recording metadata.
    state_err = SimpleNamespace(metadata={})
    with pytest.raises(DecisionModelError, match="HTTP 503"):
        asyncio.run(
            decision_mod._synthesize_completion(
                state_err,  # type: ignore[arg-type]
                "<a2ui>{}</a2ui>",
                format_obj=_FakeFormat(DecisionModelError("HTTP 503")),  # type: ignore[arg-type]
                backend_kind="gemini",
                model_id="gemini-decision-1",
                version="1.0",
                resolved_catalog_path="",
                allowed_surface_ids=["main"],
                options=None,
                renderer_state=None,
            )
        )
    assert state_err.metadata["decision_backend"] == "gemini"
    assert state_err.metadata["decision_model_id"] == "gemini-decision-1"
    assert state_err.metadata["decision_calls"] == 1
    assert state_err.metadata["decision_latency_ms"] == 42.5
    assert state_err.metadata["decision_tier"] == "template"
    assert state_err.metadata["decision_template_id"] == "status_card"

    # 2. A2uiError (parse/validation error) returns a retryable _CompileResult.
    state_parse = SimpleNamespace(metadata={})
    res = asyncio.run(
        decision_mod._synthesize_completion(
            state_parse,  # type: ignore[arg-type]
            "<a2ui>{bad}</a2ui>",
            format_obj=_FakeFormat(A2uiCompilationParseError("bad json", "{bad}")),  # type: ignore[arg-type]
            backend_kind="gemini",
            model_id="gemini-decision-1",
            version="1.0",
            resolved_catalog_path="",
            allowed_surface_ids=["main"],
            options=None,
            renderer_state=None,
        )
    )
    assert not res.ok
    assert "bad json" in (res.error or "")
    assert state_parse.metadata["decision_backend"] == "gemini"


def test_compile_decision_payload_recreates_state_and_format_per_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio
    from types import SimpleNamespace

    from inspect_ai.model import (
        ChatCompletionChoice,
        ChatMessageAssistant,
        ModelName,
        ModelOutput,
    )
    from inspect_ai.solver import TaskState

    from a2ui_eval.strategies import decision as decision_mod

    seen_formats: list[Any] = []
    seen_renderers: list[Any] = []
    attempt_count = 0

    class _FakeDecisionFormat:

        def __init__(self, *args: Any, **kwargs: Any) -> None:
            del args, kwargs

    async def fake_synthesize(
        state: TaskState,
        completion: str,
        *,
        format_obj: Any,
        renderer_state: Any,
        **kwargs: Any,
    ) -> Any:
        del state, completion, kwargs
        nonlocal attempt_count
        attempt_count += 1
        seen_formats.append(format_obj)
        seen_renderers.append(renderer_state)
        if attempt_count == 1:
            return decision_mod._CompileResult(error="first attempt failed")
        return decision_mod._CompileResult(
            formatted="<a2ui-json>[]</a2ui-json>", compiled_jsons=[]
        )

    async def fake_generate(state: TaskState, **kwargs: Any) -> TaskState:
        del kwargs
        state.output = ModelOutput(
            model="mock/model",
            choices=[
                ChatCompletionChoice(
                    message=ChatMessageAssistant(content="<a2ui>{}</a2ui>")
                )
            ],
        )
        return state

    monkeypatch.setattr(decision_mod, "DecisionFormat", _FakeDecisionFormat)
    monkeypatch.setattr(decision_mod, "_synthesize_completion", fake_synthesize)
    monkeypatch.setattr(
        decision_mod, "create_decision_model", lambda _: SimpleNamespace(model="mock")
    )
    monkeypatch.setattr(
        decision_mod,
        "_seed_renderer_state",
        lambda catalogs, initial_state: object(),
    )

    state = TaskState(
        model=ModelName("mock/model"),
        sample_id=1,
        epoch=1,
        input="Show card",
        messages=[],
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "initial_state": [{"createSurface": {"surfaceId": "main"}}],
        },
        output=ModelOutput(
            model="mock/model",
            choices=[
                ChatCompletionChoice(
                    message=ChatMessageAssistant(content="<a2ui>{}</a2ui>")
                )
            ],
        ),
    )

    solver = decision_mod.compile_decision_payload(
        "1.0", decision_backend="mock", max_validation_retries=1
    )
    asyncio.run(solver(state, fake_generate))

    assert attempt_count == 2
    assert seen_formats[0] is not seen_formats[1]
    assert seen_renderers[0] is not seen_renderers[1]


def test_generate_markdown_summary_renders_decision_path_and_latency_columns() -> None:
    log_data = {
        "eval": {
            "task": "a2ui_v1_0_eval",
            "model": "google/gemini-3.6-flash",
            "metadata": {"version": "1.0", "strategy": "decision"},
        },
        "samples": [{
            "id": "hostHealth",
            "metadata": {
                "name": "hostHealth",
                "decision_backend": "gemini",
                "decision_tier": "template",
                "decision_template_id": "status_card",
                "decision_latency_ms": 125.4,
            },
            "scores": {
                "a2ui_scorer": {"value": 1.0},
                "measured_model_graded_qa": {"value": "C"},
            },
        }],
    }
    markdown = report_evals.generate_markdown_summary(log_data, 100.0, 90.0)
    assert "| Path | Decision ms | Status |" in markdown
    assert "| template · status_card | 125.4ms | PASS |" in markdown


def test_parse_strategy_options_cli_helper() -> None:
    assert eval_main.parse_strategy_options(
        ["decision_backend=gemini", "foo=bar=baz"]
    ) == {"decision_backend": "gemini", "foo": "bar=baz"}
    assert eval_main.parse_strategy_options(None) == {}
    with pytest.raises(ValueError, match="expected 'key=value'"):
        eval_main.parse_strategy_options(["missing_equals"])


def test_r2_backend_info_and_eager_solver_validation() -> None:
    from types import SimpleNamespace

    from a2ui_eval.strategies import decision as decision_mod
    from a2ui_eval.strategies import get_solver

    backend = SimpleNamespace(backend_kind="step0", model_id="step0-v2")
    assert decision_mod._backend_info(backend, "STEP0") == ("step0", "step0-v2")

    with pytest.raises(ValueError, match="protocol version 1.0"):
        decision_mod.decision_solver("0.9.1", decision_backend="mock")

    with pytest.raises(ValueError, match="Unknown decision strategy option"):
        get_solver(
            "decision",
            "1.0",
            strategy_options={"decision_backend": "mock", "bogus_key": "1"},
        )


def test_r2_partially_cached_summary_and_compare_grouping(monkeypatch: Any) -> None:
    mixed_log = {
        "samples": [
            {
                "scores": {},
                "metadata": {
                    "inference_input_tokens": 0,
                    "inference_output_tokens": 0,
                    "inference_duration_seconds": 0.0,
                },
            },
            {
                "scores": {},
                "metadata": {
                    "inference_input_tokens": 0,
                    "inference_output_tokens": 0,
                    "inference_duration_seconds": 0.0,
                },
            },
            {
                "scores": {},
                "metadata": {
                    "inference_input_tokens": 500,
                    "inference_output_tokens": 200,
                    "inference_duration_seconds": 2.5,
                },
            },
        ]
    }
    mixed = report_evals.strategy_summary(mixed_log)
    assert mixed["cached"] is True
    assert mixed["median_input_tokens"] == 500.0
    assert mixed["median_output_tokens"] == 200.0
    assert mixed["median_duration_seconds"] == 2.5

    # Grouping keeps models/datasets separate and preserves None strategy for hooks.
    logs = {
        "a.eval": {
            "eval": {
                "model": "m1",
                "task_args": {"dataset": "core_v1_0"},
                "metadata": {"version": "1.0"},
            },
            "samples": [{
                "scores": {},
                "metadata": {"decision_backend": "gemini", "decision_latency_ms": 50.0},
            }],
        },
        "b.eval": {
            "eval": {
                "model": "m2",
                "task_args": {"dataset": "decision_v1_0"},
                "metadata": {"version": "1.0"},
            },
            "samples": [{
                "scores": {},
                "metadata": {"decision_backend": "gemini", "decision_latency_ms": 80.0},
            }],
        },
    }
    monkeypatch.setattr(compare_strategies, "load_log_data", lambda p: logs[p])
    rows = compare_strategies.summarize_log_groups(["a.eval", "b.eval"])
    assert len(rows) == 2
    assert {(r["model"], r["dataset"]) for r in rows} == {
        ("m1", "core_v1_0"),
        ("m2", "decision_v1_0"),
    }
    assert all(r["decision_backend"] == "gemini" for r in rows)
    assert all(r["median_decision_latency_ms"] is not None for r in rows)


def test_compile_decision_payload_skips_expect_no_ui_samples() -> None:
    """H1: expect_no_ui samples return early without overwriting plain text."""
    import asyncio

    from inspect_ai.model import (
        ChatCompletionChoice,
        ChatMessageAssistant,
        ChatMessageUser,
        ModelName,
        ModelOutput,
    )
    from inspect_ai.solver import TaskState

    from a2ui_eval.strategies.decision import compile_decision_payload

    solver_fn = compile_decision_payload("1.0", decision_backend="mock")
    state = TaskState(
        model=ModelName("google/gemini-3.6-flash"),
        sample_id="no_ui",
        epoch=1,
        input="What is 2+2?",
        messages=[ChatMessageUser(content="What is 2+2?")],
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "assertions": {"expect_no_ui": True},
        },
        output=ModelOutput(
            model="google/gemini-3.6-flash",
            choices=[
                ChatCompletionChoice(
                    message=ChatMessageAssistant(content="The answer is 4.")
                )
            ],
        ),
    )

    async def unused_generate(s: TaskState, **kwargs: Any) -> TaskState:
        raise AssertionError("generate should not be called for expect_no_ui")

    result_state = asyncio.run(solver_fn(state, unused_generate))
    assert result_state.output.completion == "The answer is 4."
    assert result_state.metadata["validation_retries_used"] == 0
    assert "compiled_messages" not in result_state.metadata


def test_compile_fallback_express_allows_replacement_when_surface_exists() -> None:
    """H2: Tier-3 Express fallback compiles raw blocks without pre-validating initial_state."""
    from a2ui.agent import ExpressFormat, to_message_dicts
    from a2ui_eval.runner import build_catalogs_and_examples
    from a2ui_eval.strategies.decision import _compile_fallback_express

    catalog_path = str(
        Path(__file__).resolve().parents[2] / "catalogs/basic/v1/catalog.json"
    )
    catalogs, _ = build_catalogs_and_examples(catalog_path, "1.0", None)
    fmt = ExpressFormat(catalogs, surface_id="main", version="1.0")
    express_reply = '<a2ui>\nroot = Text("Updated")\n</a2ui>'
    msgs = _compile_fallback_express(fmt, express_reply)
    dicts = to_message_dicts(msgs)
    assert len(dicts) >= 1
    assert any("createSurface" in d for d in dicts)


def test_decision_solver_builds_backend_once_and_normalizes_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M2 & L1: backend is created once per solver and 'v1.0' normalizes to '1.0'."""
    from a2ui.experimental.decision import MockDecisionModel
    from a2ui_eval.strategies import decision as decision_mod

    created: list[str | None] = []

    def fake_create(kind: str | None = None) -> MockDecisionModel:
        created.append(kind)
        return MockDecisionModel()

    monkeypatch.setattr(decision_mod, "create_decision_model", fake_create)
    solvers = decision_mod.decision_solver("v1.0", decision_backend="mock")
    assert len(solvers) == 3
    assert created == ["mock"]

    # L9: _backend_info normalizes env var casing.
    monkeypatch.setenv("A2UI_DECISION_BACKEND", "  Mock  ")
    kind, model_id = decision_mod._backend_info(MockDecisionModel(), None)
    assert kind == "mock"
    assert model_id


def test_strategy_summary_and_compare_strategies_3_stage_and_cli_hygiene(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M4, L2, L7: 3-stage scorers, log deduplication, and exit code 1 on empty paths."""
    import compare_strategies
    import report_evals

    three_stage_log = {
        "eval": {
            "model": "google/gemini-3.6-flash",
            "task_args": {"dataset": "cuj_v1_0"},
            "metadata": {"version": "1.0", "strategy": "decision"},
        },
        "samples": [
            {
                "scores": {
                    "stage1_schema_scorer": {"value": 1.0},
                    "stage2_assertions_scorer": {"value": 1.0},
                    "stage3_rubric_judge": {"value": 1.0},
                },
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_latency_ms": 100.0,
                    "decision_calls": 1,
                    "inference_input_tokens": 800,
                    "inference_output_tokens": 200,
                    "inference_duration_seconds": 1.5,
                },
            },
            {
                "scores": {
                    "stage1_schema_scorer": {"value": 1.0},
                    "stage2_assertions_scorer": {"value": 0.0},
                    "stage3_rubric_judge": {"value": 0.0},
                },
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_latency_ms": 140.0,
                    "decision_calls": 2,
                    "inference_input_tokens": 900,
                    "inference_output_tokens": 300,
                    "inference_duration_seconds": 2.5,
                },
            },
        ],
    }
    summary = report_evals.strategy_summary(three_stage_log)
    assert summary["algorithmic_pass_rate"] == 0.5
    assert summary["judge_pass_rate"] == 0.5
    assert summary["combined_pass_rate"] == 0.5
    assert summary["round_trips_per_surface"] == 1.5

    # L2: overlapping directory + file paths are deduplicated.
    sub = tmp_path / "logs"
    sub.mkdir()
    log_file = sub / "run.eval"
    log_file.write_text("{}", encoding="utf-8")
    found = compare_strategies.find_eval_logs([str(sub), str(log_file)])
    assert len(found) == 1

    # L7: exit code 1 when no .eval files match.
    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    assert compare_strategies.main([str(empty_dir)]) == 1


def test_main_rejects_unpaired_decision_multi_strategy_without_dataset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M4: main() rejects pairing decision with other strategies without --dataset."""
    import main as eval_main

    monkeypatch.setattr(
        sys,
        "argv",
        ["main.py", "--strategies", "decision,express"],
    )
    with pytest.raises(ValueError, match="requires an explicit --dataset.*cuj_v1_0"):
        eval_main.main()


def test_empty_express_fallback_raises_a2ui_error() -> None:
    """M1: _compile_fallback_express raises A2uiError when no <a2ui> block compiles."""
    from a2ui.agent import ExpressFormat
    from a2ui.core import A2uiError
    from a2ui_eval.runner import build_catalogs_and_examples
    from a2ui_eval.strategies.decision import _compile_fallback_express

    catalog_path = str(
        Path(__file__).resolve().parents[2] / "catalogs/basic/v1/catalog.json"
    )
    catalogs, _ = build_catalogs_and_examples(catalog_path, "1.0", None)
    fmt = ExpressFormat(catalogs, surface_id="main", version="1.0")
    with pytest.raises(A2uiError, match="produced no A2UI messages"):
        _compile_fallback_express(fmt, "Sorry, I cannot render that.")


def test_record_decision_metadata_skips_zero_stats_on_empty_results() -> None:
    """Empty results do not stamp 0.0 latency / 0 calls and preserve prior outcomes."""
    from types import SimpleNamespace

    from a2ui_eval.strategies.decision import _record_decision_metadata

    state = SimpleNamespace(
        metadata={
            "decision_tier": "template",
            "decision_template_id": "status_card",
            "decision_fallback": True,
        }
    )
    _record_decision_metadata(state, "gemini", "gemini-decision-1", [])  # type: ignore[arg-type]
    assert state.metadata["decision_backend"] == "gemini"
    assert "decision_latency_ms" not in state.metadata
    assert "decision_calls" not in state.metadata
    assert state.metadata["decision_tier"] == "template"
    assert state.metadata["decision_template_id"] == "status_card"
    assert state.metadata["decision_fallback"] is True


def test_compare_strategies_separates_specialist_formats(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def log(strategy: str, fmt: str, score: float) -> dict[str, Any]:
        return {
            "eval": {
                "model": "mock/model",
                "metadata": {"strategy": strategy, "subagent_format": fmt},
            },
            "samples": [{
                "scores": {
                    "stage1_schema_scorer": {"value": score},
                    "stage2_assertions_scorer": {"value": score},
                    "stage3_rubric_judge": {"value": score},
                },
            }],
        }

    logs = {
        "a.eval": log("subagent_tool", "direct_json", 0.0),
        "b.eval": log("subagent_tool", "express", 1.0),
        "c.eval": log("direct", "direct_json", 0.0),
        "d.eval": log("direct", "express", 1.0),
    }
    monkeypatch.setattr(compare_strategies, "load_log_data", logs.__getitem__)
    rows = compare_strategies.summarize_log_groups(list(logs))
    assert len(rows) == 3
    assert {
        (r["strategy"], r["subagent_format"], r["combined_pass_rate"]) for r in rows
    } == {
        ("subagent_tool", "direct_json", 0.0),
        ("subagent_tool", "express", 1.0),
        ("direct", None, 0.5),
    }
    table = compare_strategies.render_markdown_table(rows)
    assert "`subagent_tool (direct_json)`" in table
    assert "`subagent_tool (express)`" in table


def test_summarize_log_groups_separates_decision_model_ids(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Logs with different decision_model_id or run slices stay separate and render cleanly."""
    import compare_strategies

    logs = {
        "m1.eval": {
            "eval": {
                "model": "google/gemini-3.6-flash",
                "task_args": {"dataset": "decision_v1_0"},
                "metadata": {"version": "1.0", "strategy": "decision"},
            },
            "samples": [{
                "scores": {},
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_model_id": "decision-v1",
                    "decision_latency_ms": 40.0,
                },
            }],
        },
        "m2.eval": {
            "eval": {
                "model": "google/gemini-3.6-flash",
                "task_args": {"dataset": "decision_v1_0"},
                "metadata": {"version": "1.0", "strategy": "decision"},
            },
            "samples": [{
                "scores": {},
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_model_id": "decision-v2",
                    "decision_latency_ms": 80.0,
                },
            }],
        },
        "m1_smoke.eval": {
            "eval": {
                "model": "google/gemini-3.6-flash",
                "task_args": {"dataset": "decision_v1_0"},
                "metadata": {
                    "version": "1.0",
                    "strategy": "decision",
                    "tags": "smoke",
                    "max_validation_retries": 2,
                },
            },
            "samples": [{
                "scores": {},
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_model_id": "decision-v1",
                    "decision_latency_ms": 50.0,
                },
            }],
        },
        "m1_dup.eval": {
            "eval": {
                "model": "google/gemini-3.6-flash",
                "task_args": {"dataset": "decision_v1_0"},
                "metadata": {"version": "1.0", "strategy": "decision"},
            },
            "samples": [{
                "scores": {},
                "metadata": {
                    "decision_backend": "gemini",
                    "decision_model_id": "decision-v1",
                    "decision_latency_ms": 60.0,
                },
            }],
        },
    }
    monkeypatch.setattr(compare_strategies, "load_log_data", lambda p: logs[p])
    rows = compare_strategies.summarize_log_groups(
        ["m1.eval", "m2.eval", "m1_smoke.eval", "m1_dup.eval"]
    )
    assert len(rows) == 3
    assert {r["decision_model_id"] for r in rows} == {"decision-v1", "decision-v2"}
    assert any(r["tags"] == "smoke" and r["max_validation_retries"] == 2 for r in rows)
    captured = capsys.readouterr()
    assert "aggregating 2 .eval files" in captured.err

    table = compare_strategies.render_markdown_table(rows)
    assert "`gemini (decision-v1)`" in table
    assert "`gemini (decision-v2)`" in table


def test_decision_url_rejects_credentials_query_and_fragment() -> None:
    """decision_url rejects userinfo, query params, and fragments upfront."""
    import main as eval_main
    import tasks as eval_tasks
    from a2ui_eval.strategies import validate_decision_url

    assert (
        validate_decision_url("https://decision.example.com:8443/v1/decide")
        == "https://decision.example.com:8443/v1/decide"
    )
    for bad_url in (
        "https://user:secret@decision.example.com/v1/decide",
        "https://decision.example.com/v1/decide?api_key=secret",
        "https://decision.example.com/v1/decide#token=secret",
    ):
        with pytest.raises(ValueError, match="A2UI_DECISION_AUTH"):
            validate_decision_url(bad_url)
        with pytest.raises(ValueError, match="A2UI_DECISION_AUTH"):
            eval_main.parse_strategy_options([f"decision_url={bad_url}"])
        with pytest.raises(ValueError, match="A2UI_DECISION_AUTH"):
            eval_tasks.build_task(
                active_version="1.0",
                default_catalog_path="catalogs/basic/v1/catalog.json",
                grading_model="google/gemini-3.6-flash",
                strategy="decision",
                dataset=None,
                strategy_options={"decision_url": bad_url},
            )


def test_main_scopes_strategy_options_and_rejects_unknown_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M6 & M7: strategy_options are validated upfront and scoped per strategy."""
    import main as eval_main

    # Unknown key for non-decision strategy raises immediately.
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "main.py",
            "--strategies",
            "express",
            "--strategy-option",
            "decision_backend=mock",
        ],
    )
    with pytest.raises(ValueError, match="Unknown --strategy-option"):
        eval_main.main()

    # In a paired run, decision_* options go only to decision, not express.
    parser = eval_main._build_arg_parser()
    args = parser.parse_args([
        "--dataset",
        "decision_v1_0",
        "--strategies",
        "decision,express",
        "--strategy-option",
        "decision_backend=mock",
        "--strategy-option",
        "decision_model=custom-m",
    ])
    captured: list[tuple[str, dict[str, Any]]] = []

    def fake_task(**kwargs: Any) -> Any:
        captured.append((kwargs["strategy"], kwargs))
        return object()

    monkeypatch.setattr(eval_main, "_task_function", lambda _v: fake_task)
    runtime = eval_main.resolve_runtime_settings(args)
    parsed_opts = eval_main.parse_strategy_options(args.strategy_options)
    eval_main._build_single_task(
        "express",
        "1.0",
        ["decision_v1_0"],
        args=args,
        grading_model="google/gemini-3.6-flash",
        runtime=runtime,
        tags=None,
        parsed_strategy_options=parsed_opts,
    )
    eval_main._build_single_task(
        "decision",
        "1.0",
        ["decision_v1_0"],
        args=args,
        grading_model="google/gemini-3.6-flash",
        runtime=runtime,
        tags=None,
        parsed_strategy_options=parsed_opts,
    )
    assert "strategy_options" not in captured[0][1]
    assert captured[1][1]["strategy_options"] == {
        "decision_backend": "mock",
        "decision_model": "custom-m",
    }


def test_decision_system_prompt_and_compile_happy_path_end_to_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M8 & L1: real decision_system_prompt + compile_decision_payload happy path."""
    import asyncio
    import json as json_mod
    from types import SimpleNamespace

    from inspect_ai.model import (
        ChatCompletionChoice,
        ChatMessageAssistant,
        ChatMessageSystem,
        ChatMessageUser,
        ModelName,
        ModelOutput,
    )
    from inspect_ai.solver import TaskState

    from a2ui_eval.strategies import decision as decision_mod

    class _FakeFallbackModel:
        name = "google/gemini-3.6-flash"

        async def generate(self, messages: list[Any], **kwargs: Any) -> Any:
            del messages, kwargs
            return SimpleNamespace(
                completion='<a2ui>\nroot = Text("prod-1: healthy")\n</a2ui>',
                time=0.25,
            )

    monkeypatch.setattr(decision_mod, "get_model", lambda: _FakeFallbackModel())

    state = TaskState(
        model=ModelName("google/gemini-3.6-flash"),
        sample_id="happy",
        epoch=1,
        input="Show server health",
        messages=[ChatMessageUser(content="Show server health")],
        metadata={
            "catalog": "catalogs/basic/v1/catalog.json",
            "system_prompt": "Keep summaries concise.",
            "allowed_surface_ids": ["main"],
            "initial_state": [
                {
                    "version": "1.0",
                    "createSurface": {
                        "surfaceId": "main",
                        "catalogId": (
                            "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
                        ),
                    },
                },
                {
                    "version": "1.0",
                    "updateComponents": {
                        "surfaceId": "main",
                        "components": [
                            {"id": "root", "component": "Text", "text": "Old"}
                        ],
                    },
                },
            ],
        },
        output=ModelOutput(
            model="google/gemini-3.6-flash",
            choices=[
                ChatCompletionChoice(
                    message=ChatMessageAssistant(
                        content=(
                            "Here is the status:\n\n<a2ui>\n"
                            + json_mod.dumps({
                                "surfaceId": "main",
                                "intent": "Display server health summary",
                                "payload": {"host": "prod-1", "status": "healthy"},
                            })
                            + "\n</a2ui>"
                        )
                    )
                )
            ],
        ),
    )

    async def unused_generate(s: TaskState, **kwargs: Any) -> TaskState:
        raise AssertionError("generate should not be called on clean first attempt")

    prompt_solver = decision_mod.decision_system_prompt("1.0")
    asyncio.run(prompt_solver(state, unused_generate))
    assert isinstance(state.messages[0], ChatMessageSystem)
    assert "Keep summaries concise." in str(state.messages[0].content)
    assert "<a2ui>" in str(state.messages[0].content)

    compile_solver = decision_mod.compile_decision_payload(
        "1.0", decision_backend="mock"
    )
    asyncio.run(compile_solver(state, unused_generate))
    assert state.metadata["compile_status"] == "clean"
    assert state.metadata["compiled_messages"]
    assert "<a2ui-json>" in (state.output.completion or "")
    assert "Here is the status:" in (state.output.completion or "")
    assert state.metadata["decision_backend"] == "mock"
    assert state.metadata["decision_calls"] >= 1
