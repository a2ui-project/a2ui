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

from .models import (
    ConversationTurn,
    DecisionAnswer,
    DecisionBatch,
    DecisionModel,
    DecisionQuestion,
    InputPart,
    QuestionKind,
    _as_option_tuple,
    _validate_question_fields,
)
from .runtime import _invoke_decision_model

_RESERVED_ANSWER_NAMES = frozenset({"get", "items", "keys", "values"})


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
        object.__setattr__(
            self, "options", _as_option_tuple(self.options, param_name="options")
        )
        object.__setattr__(
            self,
            "option_texts",
            _as_option_tuple(self.option_texts, param_name="option_texts"),
        )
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
        if name.startswith("_"):
            raise AttributeError(
                f"{type(self).__name__!r} object has no attribute {name!r}"
            )
        answers: dict[str, DecisionAnswer] = object.__getattribute__(self, "_answers")
        if name in answers:
            return answers[name]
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
    shared_context: Mapping[str, Any] | None = None,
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
        shared_context: Optional shared context mapping when `context_or_state`
            is a state string or `None`.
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
        TypeError: If `context_or_state` is not `None`, `str`, or `Mapping`, or
            if `conversation` or `input_parts` is a bare string.
        ValueError: If `timeout_seconds` is non-positive, boolean, or
            non-finite.
        A2uiValidationError: If `instructions` is not a string, `shared_context`
            is not a `Mapping` or is supplied twice, no questions are provided,
            any value is not a `QuestionSpec`, or any question name is reserved
            on `DecisionAnswers`.
        DecisionModelError: If `model` fails, times out, or returns invalid answers.
    """
    if instructions is not None and not isinstance(instructions, str):
        raise A2uiValidationError(
            "ask() instructions must be a string or None, got"
            f" {type(instructions).__name__}."
        )
    if shared_context is not None and not isinstance(shared_context, Mapping):
        raise A2uiValidationError(
            "ask() shared_context must be a Mapping or None, got"
            f" {type(shared_context).__name__}."
        )
    if context_or_state is None:
        state: str | None = None
        resolved_context: dict[str, Any] = (
            dict(shared_context) if shared_context is not None else {}
        )
    elif isinstance(context_or_state, str):
        state = context_or_state
        resolved_context = dict(shared_context) if shared_context is not None else {}
    elif isinstance(context_or_state, Mapping):
        if shared_context is not None:
            raise A2uiValidationError(
                "Pass shared_context either positionally or as a keyword, not both."
            )
        state = None
        resolved_context = dict(context_or_state)
    else:
        raise TypeError(
            "context_or_state must be a str, Mapping, or None,"
            f" got {type(context_or_state).__name__}."
        )

    if not questions:
        raise A2uiValidationError("ask() requires at least one keyword question.")

    built_questions: list[DecisionQuestion] = []
    for name, spec in questions.items():
        if name.startswith("_") or name in _RESERVED_ANSWER_NAMES:
            raise A2uiValidationError(
                f"Question name {name!r} is reserved on DecisionAnswers."
            )
        if not isinstance(spec, QuestionSpec):
            raise A2uiValidationError(
                f"Question {name!r} must be a QuestionSpec, got {type(spec).__name__}."
            )
        built_questions.append(spec.to_question(name))

    if isinstance(conversation, (str, bytes, bytearray)):
        raise TypeError("ask() conversation must be a sequence, not a string.")
    if isinstance(input_parts, (str, bytes, bytearray)):
        raise TypeError("ask() input_parts must be a sequence, not a string.")

    batch = DecisionBatch(
        shared_context=resolved_context,
        questions=tuple(built_questions),
        state=state,
        instructions=instructions,
        conversation=tuple(conversation),
        input_parts=tuple(input_parts),
    )
    answers = await _invoke_decision_model(
        model, batch, timeout_seconds=timeout_seconds
    )
    return DecisionAnswers({ans.question_id: ans for ans in answers})
