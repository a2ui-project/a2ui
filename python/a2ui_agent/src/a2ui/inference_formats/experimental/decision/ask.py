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

"""Ergonomic direct-caller helpers for the experimental decision kernel."""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from a2ui.core import A2uiValidationError
from a2ui.utils._experimental import experimental

from .mock import invoke_decision_model
from .models import (
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionModel,
    DecisionQuestion,
    InputPart,
    QuestionKind,
    _validate_question_fields,
)


def _as_option_tuple(values: Sequence[str], *, param_name: str) -> tuple[str, ...]:
    """Converts a non-string sequence of option labels into a tuple."""
    if isinstance(values, (str, bytes, bytearray)):
        raise A2uiValidationError(
            f"{param_name} must be a sequence of strings, not a single string."
        )
    return tuple(values)


@dataclass(frozen=True)
class QuestionSpec:
    """ID-free specification for one question passed to `ask()`.

    Attributes:
        kind: The answer shape (`BOOLEAN`, `CHOICE`, or `SCORE`).
        prompt: Non-empty natural-language question prompt.
        options: Candidate option labels (`CHOICE`) or ordered levels (`SCORE`).
        option_texts: Optional descriptions parallel to `options`.
        context: Extra per-question context dictionary.
        allow_none: `CHOICE` only; adds an implicit ``"none"`` candidate.
    """

    kind: QuestionKind
    prompt: str
    options: tuple[str, ...] = ()
    option_texts: tuple[str, ...] = ()
    context: Mapping[str, Any] = field(default_factory=dict, hash=False)
    allow_none: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.prompt, str) or not self.prompt.strip():
            raise A2uiValidationError("QuestionSpec.prompt must be a non-empty string.")
        object.__setattr__(self, "kind", QuestionKind(self.kind))
        object.__setattr__(self, "options", tuple(self.options))
        object.__setattr__(self, "option_texts", tuple(self.option_texts))
        object.__setattr__(self, "context", dict(self.context))
        _validate_question_fields(
            label="QuestionSpec",
            kind=self.kind,
            options=self.options,
            option_texts=self.option_texts,
            allow_none=self.allow_none,
        )

    def to_question(self, question_id: str) -> DecisionQuestion:
        """Materializes this specification into a `DecisionQuestion` with `question_id`."""
        return DecisionQuestion(
            id=question_id,
            kind=self.kind,
            prompt=self.prompt,
            options=self.options,
            option_texts=self.option_texts,
            context=dict(self.context),
            allow_none=self.allow_none,
        )


def yes_no(
    prompt: str,
    *,
    yes_text: str | None = None,
    no_text: str | None = None,
    context: Mapping[str, Any] | None = None,
) -> QuestionSpec:
    """Builds a boolean (`yes`/`no`) `QuestionSpec` for `ask()`.

    Args:
        prompt: Natural-language yes/no question.
        yes_text: Optional description of the ``"yes"`` candidate.
        no_text: Optional description of the ``"no"`` candidate.
        context: Optional extra per-question context.

    Returns:
        A validated `QuestionSpec` with `QuestionKind.BOOLEAN`.
    """
    ctx: dict[str, Any] = dict(context) if context else {}
    if yes_text is not None:
        ctx["yes"] = yes_text
    if no_text is not None:
        ctx["no"] = no_text
    return QuestionSpec(
        kind=QuestionKind.BOOLEAN,
        prompt=prompt,
        context=ctx,
        allow_none=False,
    )


def choice(
    prompt: str,
    options: Sequence[str],
    *,
    option_texts: Sequence[str] = (),
    allow_none: bool = True,
    context: Mapping[str, Any] | None = None,
) -> QuestionSpec:
    """Builds a multiple-choice `QuestionSpec` for `ask()`.

    Args:
        prompt: Natural-language selection question.
        options: Non-empty sequence of unique candidate option IDs.
        option_texts: Optional descriptions parallel to `options`.
        allow_none: Whether to include an implicit ``"none"`` abstention option.
        context: Optional extra per-question context.

    Returns:
        A validated `QuestionSpec` with `QuestionKind.CHOICE`.
    """
    return QuestionSpec(
        kind=QuestionKind.CHOICE,
        prompt=prompt,
        options=_as_option_tuple(options, param_name="options"),
        option_texts=_as_option_tuple(option_texts, param_name="option_texts"),
        context=dict(context) if context else {},
        allow_none=allow_none,
    )


def score(
    prompt: str,
    levels: Sequence[str],
    *,
    option_texts: Sequence[str] = (),
    context: Mapping[str, Any] | None = None,
) -> QuestionSpec:
    """Builds an ordinal rubric-scoring `QuestionSpec` for `ask()`.

    Args:
        prompt: Natural-language scoring question.
        levels: Ordered sequence of at least two unique rubric level labels.
        option_texts: Optional descriptions parallel to `levels`.
        context: Optional extra per-question context.

    Returns:
        A validated `QuestionSpec` with `QuestionKind.SCORE`.
    """
    return QuestionSpec(
        kind=QuestionKind.SCORE,
        prompt=prompt,
        options=_as_option_tuple(levels, param_name="levels"),
        option_texts=_as_option_tuple(option_texts, param_name="option_texts"),
        context=dict(context) if context else {},
        allow_none=False,
    )


class DecisionAnswers(Mapping[str, DecisionAnswer]):
    """Immutable named-answer mapping supporting both dict and attribute lookup."""

    __slots__ = ("_answers",)

    def __init__(self, answers: Mapping[str, DecisionAnswer]) -> None:
        self._answers = dict(answers)

    def __getitem__(self, key: str) -> DecisionAnswer:
        return self._answers[key]

    def __iter__(self) -> Iterator[str]:
        return iter(self._answers)

    def __len__(self) -> int:
        return len(self._answers)

    def __getattr__(self, name: str) -> DecisionAnswer:
        if name in self._answers:
            return self._answers[name]
        raise AttributeError(
            f"{type(self).__name__!r} object has no attribute {name!r}"
        )

    def __repr__(self) -> str:
        return f"DecisionAnswers({self._answers!r})"


@experimental
async def ask(
    model: DecisionModel,
    context_or_state: str | Mapping[str, Any] | None = None,
    /,
    *,
    instructions: str | None = None,
    conversation: Sequence[ConversationTurn] = (),
    input_parts: Sequence[InputPart] = (),
    timeout_seconds: float | None = None,
    **questions: QuestionSpec,
) -> DecisionAnswers:
    """Asks one or more named decision questions in a single model call.

    Args:
        model: Async `DecisionModel` callable to invoke.
        context_or_state: Optional caller state string (sets `DecisionBatch.state`),
            shared context mapping (sets `DecisionBatch.shared_context`), or None.
        instructions: Optional system or task instructions for the decision model.
        conversation: Optional multi-turn conversation history.
        input_parts: Optional ordered multimodal input parts.
        timeout_seconds: Optional timeout forwarded to `invoke_decision_model`.
        **questions: Named `QuestionSpec` instances created via `yes_no()`,
            `choice()`, or `score()`. Keyword names become `DecisionQuestion.id`.

    Returns:
        A `DecisionAnswers` mapping preserving question order and supporting
        both ``answers["name"]`` and ``answers.name`` access.

    Raises:
        TypeError: If `context_or_state` is not `None`, `str`, or `Mapping`.
        A2uiValidationError: If no questions are provided, any value is not a
            `QuestionSpec`, or any question name starts with ``"_"`` or collides
            with a `DecisionAnswers` attribute.
        DecisionModelError: If `model` fails, times out, or returns invalid answers.
    """
    if context_or_state is None:
        state: str | None = None
        shared_context: dict[str, Any] = {}
    elif isinstance(context_or_state, str):
        state = context_or_state
        shared_context = {}
    elif isinstance(context_or_state, Mapping):
        state = None
        shared_context = dict(context_or_state)
    else:
        raise TypeError(
            "context_or_state must be a str, Mapping, or None,"
            f" got {type(context_or_state).__name__}."
        )

    if not questions:
        raise A2uiValidationError("ask() requires at least one keyword question.")

    built_questions: list[DecisionQuestion] = []
    for name, spec in questions.items():
        if name.startswith("_") or hasattr(DecisionAnswers, name):
            raise A2uiValidationError(
                f"Question name {name!r} is reserved on DecisionAnswers."
            )
        if not isinstance(spec, QuestionSpec):
            raise A2uiValidationError(
                f"Question {name!r} must be a QuestionSpec, got {type(spec).__name__}."
            )
        built_questions.append(spec.to_question(name))

    batch = DecisionBatch(
        shared_context=shared_context,
        questions=tuple(built_questions),
        state=state,
        instructions=instructions,
        conversation=tuple(conversation),
        input_parts=tuple(input_parts),
    )
    answers = await invoke_decision_model(model, batch, timeout_seconds=timeout_seconds)
    by_id = {ans.question_id: ans for ans in answers}
    return DecisionAnswers({q.id: by_id[q.id] for q in batch.questions})
