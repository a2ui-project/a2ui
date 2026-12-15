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

"""Unit tests for the ergonomic ask() helper, question builders, and DecisionAnswer.pick()."""

from __future__ import annotations

import asyncio
import copy
import inspect
import pickle
from unittest import mock
import warnings

import pytest

from a2ui.core import A2uiValidationError
from a2ui.experimental.decision import (
    ConversationTurn,
    DecisionAnswer,
    DecisionAnswers,
    DecisionBatch,
    DecisionDistribution,
    DecisionModelError,
    MockDecisionModel,
    QuestionKind,
    QuestionSpec,
    TextInputPart,
    ask,
    choice,
    invoke_decision_model,
    score,
    yes_no,
)


@pytest.mark.asyncio
async def test_ask_with_state_string_and_all_question_builders() -> None:
    seen_batches: list[DecisionBatch] = []
    mock = MockDecisionModel(
        scripted_answers={
            "needs_ui": 0.92,
            "template": ("order_status", 0.88),
            "urgency": {"low": 0.1, "medium": 0.2, "high": 0.7},
        }
    )

    async def recording_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        seen_batches.append(batch)
        return list(await mock(batch))

    answers = await ask(
        recording_model,
        "Where is my order #42?",
        instructions="Prefer templates when confident.",
        conversation=(ConversationTurn(role="user", content="Hi"),),
        input_parts=(TextInputPart(text="order #42"),),
        needs_ui=yes_no(
            "Does this need UI?",
            yes_text="A visual card helps",
            no_text="Plain text is enough",
        ),
        template=choice(
            "Which template fits?",
            ["host_health", "order_status"],
            option_texts=["Host metrics", "Order tracking"],
        ),
        urgency=score("How urgent?", ["low", "medium", "high"]),
    )

    assert isinstance(answers, DecisionAnswers)
    assert list(answers.keys()) == ["needs_ui", "template", "urgency"]
    assert len(answers) == 3
    assert answers.needs_ui.yes == pytest.approx(0.92)
    assert answers["needs_ui"] is answers.needs_ui
    assert answers.template.pick(min_probability=0.8) == "order_status"
    assert answers.urgency.pick() == "high"
    assert answers.urgency.expected is not None

    assert len(seen_batches) == 1
    batch = seen_batches[0]
    assert batch.state == "Where is my order #42?"
    assert batch.shared_context == {}
    assert batch.instructions == "Prefer templates when confident."
    assert len(batch.conversation) == 1
    assert len(batch.input_parts) == 1
    assert batch.questions[0].context["yes"] == "A visual card helps"
    assert batch.questions[0].context["no"] == "Plain text is enough"
    assert batch.questions[1].kind is QuestionKind.CHOICE
    assert batch.questions[2].kind is QuestionKind.SCORE


@pytest.mark.asyncio
async def test_ask_with_mapping_context_none_and_question_named_model() -> None:
    seen: list[DecisionBatch] = []
    mock = MockDecisionModel(scripted_answers={"model": ("gemini", 0.9)})

    async def recording(batch: DecisionBatch) -> list[DecisionAnswer]:
        seen.append(batch)
        return list(await mock(batch))

    answers = await ask(
        recording,
        {"intent": "choose"},
        model=choice("Which model?", ["gemini", "other"], allow_none=False),
    )
    assert answers.model.pick() == "gemini"
    assert seen[0].state is None
    assert seen[0].shared_context == {"intent": "choose"}

    answers_none = await ask(
        recording,
        model=choice("Which model?", ["gemini", "other"], allow_none=False),
    )
    assert answers_none.model.pick() == "gemini"
    assert seen[1].state is None
    assert seen[1].shared_context == {}


@pytest.mark.asyncio
async def test_ask_emits_single_experimental_warning_and_enforces_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def slow_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        await asyncio.sleep(0.2)
        return []

    async def fast_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        return [
            DecisionAnswer(
                question_id="ok",
                distribution=DecisionDistribution({"yes": 0.8, "no": 0.2}),
            )
        ]

    monkeypatch.delenv("A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS", raising=False)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        spec = yes_no("Proceed?")
        await ask(fast_model, "hello", ok=spec)
    exp_warnings = [w for w in caught if "[EXPERIMENTAL]" in str(w.message)]
    assert len(exp_warnings) == 1

    with pytest.raises(DecisionModelError, match="timed out"):
        await ask(slow_model, "hello", timeout_seconds=0.01, ok=yes_no("Proceed?"))


@pytest.mark.asyncio
async def test_ask_and_builder_validation_errors() -> None:
    mock = MockDecisionModel()

    with pytest.raises(A2uiValidationError, match="at least one keyword question"):
        await ask(mock, "hello")

    with pytest.raises(TypeError, match="context_or_state"):
        await ask(mock, 123, ok=yes_no("Ok?"))  # type: ignore[arg-type]

    for reserved in ("keys", "get", "items", "values", "_hidden"):
        with pytest.raises(A2uiValidationError, match="reserved"):
            await ask(mock, "hello", **{reserved: yes_no("Ok?")})

    with pytest.raises(A2uiValidationError, match="QuestionSpec"):
        await ask(mock, "hello", bad="not a spec")  # type: ignore[arg-type]

    with pytest.raises(A2uiValidationError, match="non-empty string"):
        yes_no("   ")

    with pytest.raises(A2uiValidationError, match="sequence of strings"):
        choice("Pick", "abc")

    with pytest.raises(A2uiValidationError, match="sequence of strings"):
        score("Rate", "123")

    with pytest.raises(A2uiValidationError, match="reserved when allow_none=True"):
        choice("Pick", ["a", "none"])

    answers = DecisionAnswers({})
    with pytest.raises(AttributeError):
        _ = answers.missing
    with pytest.raises(KeyError):
        _ = answers["missing"]


def test_decision_answer_pick_thresholds_none_margins_and_validation() -> None:
    none_ans = DecisionAnswer(
        question_id="q",
        distribution=DecisionDistribution({"none": 0.8, "a": 0.2}),
    )
    assert none_ans.pick() is None

    empty_ans = DecisionAnswer(
        question_id="q",
        distribution=DecisionDistribution({}),
    )
    assert empty_ans.pick() is None

    ans = DecisionAnswer(
        question_id="q",
        distribution=DecisionDistribution({"a": 0.51, "b": 0.49}, top_logit_margin=2.5),
    )
    assert ans.pick(min_probability=0.5) == "a"
    assert ans.pick(min_probability=0.6) is None

    assert ans.pick(min_margin=0.2) is None
    assert ans.pick(min_margin=0.01) == "a"

    assert ans.pick(min_logit_margin=2.0) == "a"
    assert ans.pick(min_logit_margin=3.0) is None
    no_logit = DecisionAnswer(
        question_id="q",
        distribution=DecisionDistribution(
            {"a": 0.99, "b": 0.01}, top_logit_margin=None
        ),
    )
    assert no_logit.pick(min_logit_margin=0.1) is None

    tied = DecisionAnswer(
        question_id="q",
        distribution=DecisionDistribution({"first": 0.5, "second": 0.5}),
    )
    assert tied.pick() == "first"

    for kwargs in (
        {"min_probability": True},
        {"min_probability": -0.1},
        {"min_probability": 1.1},
        {"min_probability": float("nan")},
        {"min_margin": False},
        {"min_margin": 1.5},
        {"min_margin": float("nan")},
        {"min_logit_margin": True},
        {"min_logit_margin": -0.5},
        {"min_logit_margin": float("inf")},
    ):
        with pytest.raises(A2uiValidationError):
            ans.pick(**kwargs)  # type: ignore[arg-type]

    with pytest.raises(A2uiValidationError, match="at least two levels"):
        QuestionSpec(kind=QuestionKind.SCORE, prompt="Rate", options=("only",))


@pytest.mark.asyncio
async def test_ask_round2_hardening_copy_pickle_register_and_pick_nan_abstain() -> None:
    # QuestionSpec and DecisionQuestion reject bare strings, empty strings, and non-strings.
    with pytest.raises(A2uiValidationError, match="sequence of strings"):
        QuestionSpec(kind=QuestionKind.CHOICE, prompt="Pick", options="abc")  # type: ignore[arg-type]
    with pytest.raises(A2uiValidationError, match="non-empty string"):
        choice("Pick", ["", "a"])
    with pytest.raises(A2uiValidationError, match="non-empty string"):
        choice("Pick", [1, 2])  # type: ignore[list-item]

    # ask() allows 'register', rejects QuestionSpec as instructions, and supports state + shared_context.
    seen: list[DecisionBatch] = []
    mock = MockDecisionModel(scripted_answers={"register": 0.8})

    async def recording(batch: DecisionBatch) -> list[DecisionAnswer]:
        seen.append(batch)
        return list(await mock(batch))

    ans_map = await ask(
        recording,
        "state text",
        shared_context={"tenant": "acme"},
        register=yes_no("Register user?"),
    )
    assert ans_map.register.yes == pytest.approx(0.8)
    assert seen[0].state == "state text"
    assert seen[0].shared_context == {"tenant": "acme"}

    # copy / deepcopy / pickle do not recurse infinitely.
    assert copy.copy(ans_map).register.yes == pytest.approx(0.8)
    assert copy.deepcopy(ans_map).register.yes == pytest.approx(0.8)
    assert pickle.loads(pickle.dumps(ans_map)).register.yes == pytest.approx(0.8)

    with pytest.raises(A2uiValidationError, match="instructions"):
        await ask(
            recording,
            "hi",
            instructions=yes_no("Clear?"),  # type: ignore[arg-type]
            ok=yes_no("Ok?"),
        )
    with pytest.raises(A2uiValidationError, match="not both"):
        await ask(recording, {"a": 1}, shared_context={"b": 2}, ok=yes_no("Ok?"))

    # DecisionDistribution rejects non-finite probabilities and top_logit_margin.
    with pytest.raises(A2uiValidationError, match="finite"):
        DecisionDistribution({"a": float("nan"), "b": 0.4})
    with pytest.raises(A2uiValidationError, match="finite"):
        DecisionDistribution({"a": 0.6, "b": float("nan")})
    with pytest.raises(A2uiValidationError, match="top_logit_margin"):
        DecisionDistribution({"a": 0.9, "b": 0.1}, top_logit_margin=float("nan"))
    assert (
        DecisionAnswer("q", DecisionDistribution({"a": 0.0, "b": 0.0})).pick() is None
    )
    literal_none = DecisionAnswer(
        "q", DecisionDistribution({"none": 0.95, "mild": 0.04, "severe": 0.01})
    )
    assert literal_none.pick() is None
    assert literal_none.pick(abstain_label=None) == "none"


@pytest.mark.asyncio
@pytest.mark.parametrize("p_yes", [0.3, 0.0])
async def test_mock_keeps_lone_key_boolean_mappings(p_yes: float) -> None:
    answers_model = MockDecisionModel(scripted_answers={"gate": {"yes": p_yes}})
    scripted_model = MockDecisionModel(scripted={"gate": {"yes": p_yes}})
    no_only_model = MockDecisionModel(scripted_answers={"gate": {"no": 1.0 - p_yes}})

    for model in (answers_model, scripted_model, no_only_model):
        answers = await ask(model, "state", gate=yes_no("Show UI?"))
        assert answers.gate.yes == pytest.approx(p_yes)


@pytest.mark.asyncio
async def test_experimental_coroutine_functions_stay_coroutine_functions() -> None:
    assert inspect.iscoroutinefunction(ask)
    assert inspect.iscoroutinefunction(invoke_decision_model)

    mocked_ask = mock.create_autospec(ask)
    await mocked_ask(MockDecisionModel(), "state", gate=yes_no("Show UI?"))
    mocked_ask.assert_awaited_once()


@pytest.mark.asyncio
async def test_ask_rejects_non_mapping_shared_context_and_negative_or_bool_probs() -> (
    None
):
    model = MockDecisionModel()
    with pytest.raises(A2uiValidationError, match="shared_context"):
        await ask(
            model,
            "state",
            shared_context="not-a-mapping",  # type: ignore[arg-type]
            ok=yes_no("Ok?"),
        )
    with pytest.raises(A2uiValidationError, match="bool"):
        DecisionDistribution({"yes": True})  # type: ignore[dict-item]
    with pytest.raises(A2uiValidationError, match="finite"):
        DecisionDistribution({"a": 0.9, "b": -0.1})
    with pytest.raises(A2uiValidationError, match="str"):
        DecisionDistribution({"a": "0.9"})  # type: ignore[dict-item]
    with pytest.raises(A2uiValidationError, match="top_logit_margin"):
        DecisionDistribution({"a": 0.9}, top_logit_margin="2.0")  # type: ignore[arg-type]
    with pytest.raises(A2uiValidationError, match="question_id"):
        DecisionAnswer(["q"], DecisionDistribution({"yes": 0.9}))  # type: ignore[arg-type]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("spec", "probs", "expected_code"),
    [
        (choice("Pick", ["a", "b"]), {"bogus": 1.0}, "DECISION_INVALID_OPTION"),
        (choice("Pick", ["a", "b"]), {"a": 2.0, "b": 1.0}, "DECISION_CONTRACT_ERROR"),
        (yes_no("Ok?"), {"yes": 5.0}, "DECISION_CONTRACT_ERROR"),
        (yes_no("Ok?"), {"yes": float("nan")}, "DECISION_CONTRACT_ERROR"),
        (choice("Pick", ["a", "b"]), {"a": "0.9"}, "DECISION_CONTRACT_ERROR"),
    ],
)
async def test_ask_rejects_invalid_model_distributions(
    spec: QuestionSpec,
    probs: dict[str, object],
    expected_code: str,
) -> None:
    async def bad_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        return [DecisionAnswer(batch.questions[0].id, DecisionDistribution(probs))]

    with pytest.raises(DecisionModelError) as exc_info:
        await ask(bad_model, "state", q=spec)
    assert exc_info.value.code == expected_code


@pytest.mark.asyncio
async def test_ask_normalizes_boolean_and_computes_score_expected() -> None:
    async def raw_model(batch: DecisionBatch) -> list[DecisionAnswer]:
        by_id = {q.id: q for q in batch.questions}
        return [
            DecisionAnswer(
                by_id["flag"].id,
                DecisionDistribution({"yes": 0.8}, top_logit_margin=1.5),
            ),
            DecisionAnswer(
                by_id["rating"].id,
                DecisionDistribution({"lo": 0.0, "hi": 1.0}),
            ),
        ]

    answers = await ask(
        raw_model,
        "state",
        flag=yes_no("Show?"),
        rating=score("Rate", ["lo", "hi"]),
    )
    assert answers.flag.distribution.probabilities == {
        "yes": pytest.approx(0.8),
        "no": pytest.approx(0.2),
    }
    assert answers.flag.distribution.top_logit_margin == pytest.approx(1.5)
    assert answers.rating.expected == pytest.approx(1.0)


@pytest.mark.asyncio
async def test_invoke_decision_model_reports_contract_errors_not_backend_errors() -> (
    None
):
    def sync_model(_batch: DecisionBatch) -> list[DecisionAnswer]:
        return []

    with pytest.raises(DecisionModelError) as sync_exc:
        await ask(sync_model, "state", ok=yes_no("Ok?"))  # type: ignore[arg-type]
    assert sync_exc.value.code == "DECISION_CONTRACT_ERROR"

    async def invalid_dist_model(_batch: DecisionBatch) -> list[DecisionAnswer]:
        return [
            DecisionAnswer(
                "ok", DecisionDistribution({"yes": True})  # type: ignore[dict-item]
            )
        ]

    with pytest.raises(DecisionModelError) as dist_exc:
        await ask(invalid_dist_model, "state", ok=yes_no("Ok?"))
    assert dist_exc.value.code == "DECISION_CONTRACT_ERROR"

    async def bypassed_unhashable_qid_model(
        _batch: DecisionBatch,
    ) -> list[DecisionAnswer]:
        bad = object.__new__(DecisionAnswer)
        object.__setattr__(bad, "question_id", ["ok"])
        object.__setattr__(bad, "distribution", DecisionDistribution({"yes": 1.0}))
        object.__setattr__(bad, "expected", None)
        return [bad]

    with pytest.raises(DecisionModelError) as qid_exc:
        await ask(bypassed_unhashable_qid_model, "state", ok=yes_no("Ok?"))
    assert qid_exc.value.code == "DECISION_CONTRACT_ERROR"
