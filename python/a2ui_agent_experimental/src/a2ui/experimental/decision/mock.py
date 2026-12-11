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

"""Deterministic offline `MockDecisionModel` for tests and local evaluation."""

from __future__ import annotations

from collections.abc import Callable, Mapping
import math
import re
from typing import Any, TypeAlias

from ._warnings import experimental
from .models import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionQuestion,
    QuestionKind,
)
from .runtime import (
    _answer_from_distribution,
    _boolean_answer,
    _normalize_probabilities,
    _score_answer,
)

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")

ScriptedAnswerSpec: TypeAlias = (
    DecisionAnswer | float | str | tuple[str, float] | Mapping[str, float]
)


def _tokenize(text: str) -> set[str]:
    """Splits camelCase, PascalCase, and punctuation into lowercase tokens."""
    expanded = _CAMEL_BOUNDARY_RE.sub(r"\1 \2", text)
    return set(_TOKEN_RE.findall(expanded.lower()))


def _extract_context_tokens(context: Mapping[str, Any]) -> set[str]:
    """Extracts searchable lowercase tokens from a query context dictionary."""
    tokens: set[str] = set()
    for key, value in context.items():
        tokens.update(_tokenize(str(key)))
        if isinstance(value, str):
            tokens.update(_tokenize(value))
        elif isinstance(value, (list, tuple, set)):
            for item in value:
                tokens.update(_tokenize(str(item)))
        elif isinstance(value, Mapping):
            for sub_k, sub_v in value.items():
                tokens.update(_tokenize(str(sub_k)))
                tokens.update(_tokenize(str(sub_v)))
    return tokens


def _score_candidate(
    candidate: str,
    prompt_lower: str,
    prompt_tokens: set[str],
    context_tokens: set[str],
) -> float:
    """Computes a deterministic relevance score for a candidate."""
    cand_lower = candidate.lower()
    cand_tokens = _tokenize(candidate)
    score = 0.0
    if cand_lower and cand_lower in prompt_lower:
        score += 4.0
    for tok in cand_tokens:
        if tok in prompt_tokens:
            score += 2.0
        elif len(tok) >= 4 and any(
            pt.startswith(tok) or tok.startswith(pt)
            for pt in prompt_tokens
            if len(pt) >= 4
        ):
            score += 1.5
        if tok in context_tokens:
            score += 1.0
    return score


def _question_context(
    question: DecisionQuestion, shared_context: Mapping[str, Any]
) -> dict[str, Any]:
    """Builds the context a per-question scorer shows the model for `question`."""
    context: dict[str, Any] = {
        **shared_context,
        **question.context,
        "question_id": question.id,
        "question_kind": str(question.kind),
    }
    descriptions: dict[str, str] = {}
    if question.option_texts:
        descriptions = dict(zip(question.options, question.option_texts))
    elif question.kind is QuestionKind.BOOLEAN:
        descriptions = {
            label: str(question.context[label])
            for label in ("yes", "no")
            if label in question.context
        }
    if descriptions:
        context["candidate_descriptions"] = descriptions
    return context


_BOOLEAN_COMPLEMENT = {"yes": "no", "no": "yes"}


def _mapping_probabilities(
    question: DecisionQuestion, raw_probs: Mapping[str, Any]
) -> dict[str, float]:
    """Converts a scripted probability mapping into candidate probabilities.

    A boolean mapping with a single ``"yes"`` or ``"no"`` key gives that
    label's probability, and the other label gets the remainder. Without this,
    ``{"yes": 0.3}`` would renormalize to a certain yes and ``{"yes": 0.0}``
    to no answer at all.
    """
    if question.kind is QuestionKind.BOOLEAN and len(raw_probs) == 1:
        ((label, value),) = raw_probs.items()
        other = _BOOLEAN_COMPLEMENT.get(str(label))
        if (
            other is not None
            and not isinstance(value, bool)
            and isinstance(value, (int, float))
            and math.isfinite(value)
        ):
            p_label = min(max(float(value), 0.0), 1.0)
            return {str(label): p_label, other: 1.0 - p_label}
    return _normalize_probabilities(raw_probs, question.candidates())


def _choice_option_probabilities(
    chosen: str, probability: float, candidates: tuple[str, ...]
) -> dict[str, float]:
    """Assigns `probability` to `chosen` and distributes the remainder evenly."""
    if chosen not in candidates:
        raise ValueError(f"Scripted option {chosen!r} is not among {candidates}.")
    if (
        isinstance(probability, bool)
        or not isinstance(probability, (int, float))
        or not math.isfinite(probability)
        or not (0.0 <= probability <= 1.0)
    ):
        raise ValueError(
            "Scripted option probability must be finite and in [0.0, 1.0],"
            f" got {probability!r}."
        )
    prob = float(probability)
    others = [c for c in candidates if c != chosen]
    if not others:
        return {chosen: 1.0}
    rest = (1.0 - prob) / len(others)
    return {c: prob if c == chosen else rest for c in candidates}


def _score_expected_probabilities(
    expected: float, levels: tuple[str, ...]
) -> dict[str, float]:
    """Constructs a level distribution whose expected index equals `expected`."""
    if (
        isinstance(expected, bool)
        or not isinstance(expected, (int, float))
        or not math.isfinite(expected)
    ):
        raise ValueError(
            f"Scripted score expected value must be a finite number, got {expected!r}."
        )
    top = len(levels) - 1
    clamped = min(max(float(expected), 0.0), float(top))
    low = min(int(math.floor(clamped)), top)
    high = min(low + 1, top)
    weight_high = clamped - low
    probs = {level: 0.0 for level in levels}
    probs[levels[low]] += 1.0 - weight_high
    probs[levels[high]] += weight_high
    return probs


@experimental
class MockDecisionModel:
    """Deterministic offline `DecisionModel` callable for tests and local evaluation.

    Answers come from, in order: `scripted_answers` by question id, the
    `scorer` callback, `scripted` distributions, and a keyword heuristic.
    Every batch answered is appended to `batches`.
    """

    def __init__(
        self,
        scripted: Mapping[str, Mapping[str, float]] | None = None,
        *,
        scripted_answers: Mapping[str, ScriptedAnswerSpec] | None = None,
        scorer: Callable[[DecisionQuestion], DecisionDistribution] | None = None,
        calibrated: bool = True,
        default_logit_margin: float = 2.5,
        model_id: str = "mock",
    ) -> None:
        """Creates a mock decision model.

        Args:
            scripted: Distributions keyed by question id, by task, or by
                ``"<task>:<prompt>"``.
            scripted_answers: Answers keyed by question id: a
                `DecisionAnswer`; a chosen option (probability 0.9); an
                ``(option, probability)`` pair; a full distribution; or a
                number, which is a boolean's yes probability or a score's
                expected level.
            scorer: Callback that returns the distribution for a question.
            calibrated: The `calibrated` flag on every distribution.
            default_logit_margin: The top logit margin on every distribution.
            model_id: Optional identifier for diagnostics.
        """
        self._scripted: dict[str, dict[str, float]] = (
            {k: dict(v) for k, v in scripted.items()} if scripted else {}
        )
        self._scripted_answers: dict[str, ScriptedAnswerSpec] = (
            dict(scripted_answers) if scripted_answers else {}
        )
        self._scorer = scorer
        self._calibrated = calibrated
        self._default_logit_margin = float(default_logit_margin)
        self.model_id = model_id
        self.batches: list[DecisionBatch] = []

    def _distribution(self, probabilities: Mapping[str, float]) -> DecisionDistribution:
        return DecisionDistribution(
            probabilities=dict(probabilities),
            calibrated=self._calibrated,
            top_logit_margin=self._default_logit_margin,
        )

    def _lookup_scripted_entry(
        self, question: DecisionQuestion
    ) -> dict[str, float] | None:
        """Finds a matching probability dict in `self._scripted`, if any."""
        task = question.task
        for key in (question.id, f"{task}:{question.prompt}", str(task)):
            if key in self._scripted:
                return self._scripted[key]
        return None

    def _scripted_probabilities(
        self,
        question: DecisionQuestion,
        spec: float | str | tuple[str, float] | Mapping[str, float],
    ) -> dict[str, float]:
        """Converts a non-`DecisionAnswer` scripted spec into probabilities."""
        candidates = question.candidates()
        if isinstance(spec, Mapping):
            return _mapping_probabilities(question, spec)
        if isinstance(spec, tuple):
            if len(spec) != 2:
                raise ValueError(
                    "Scripted tuple answer must be (option, probability),"
                    f" got length {len(spec)}."
                )
            return _choice_option_probabilities(str(spec[0]), spec[1], candidates)
        if isinstance(spec, str):
            return _choice_option_probabilities(spec, 0.9, candidates)
        if question.kind is QuestionKind.BOOLEAN:
            if (
                isinstance(spec, bool)
                or not isinstance(spec, (int, float))
                or not math.isfinite(spec)
            ):
                raise ValueError(
                    f"Scripted boolean probability must be finite, got {spec!r}."
                )
            p_yes = min(max(float(spec), 0.0), 1.0)
            return {"yes": p_yes, "no": 1.0 - p_yes}
        if question.kind is QuestionKind.SCORE:
            return _score_expected_probabilities(spec, question.options)
        raise ValueError(
            f"Numeric scripted_answers value {spec!r} requires boolean or"
            f" score question, got {question.kind}."
        )

    def _answer_question(
        self, question: DecisionQuestion, shared_context: Mapping[str, Any]
    ) -> DecisionAnswer:
        """Answers one question; see the class docstring for the precedence."""
        spec = self._scripted_answers.get(question.id)
        if isinstance(spec, DecisionAnswer):
            if spec.question_id != question.id:
                raise ValueError(
                    f"Scripted DecisionAnswer.question_id {spec.question_id!r}"
                    f" does not match question {question.id!r}."
                )
            return spec
        if spec is not None:
            probs = self._scripted_probabilities(question, spec)
            return _answer_from_distribution(question, self._distribution(probs))
        if self._scorer is not None:
            scored = self._scorer(question)
            normalized = _normalize_probabilities(
                scored.probabilities, question.candidates()
            )
            return _answer_from_distribution(
                question,
                DecisionDistribution(
                    probabilities=normalized,
                    calibrated=scored.calibrated,
                    top_logit_margin=scored.top_logit_margin,
                ),
            )
        scripted_entry = self._lookup_scripted_entry(question)
        if scripted_entry is not None:
            probs = _mapping_probabilities(question, scripted_entry)
            return _answer_from_distribution(question, self._distribution(probs))
        return self._heuristic_answer(question, shared_context)

    def _heuristic_answer(
        self, question: DecisionQuestion, shared_context: Mapping[str, Any]
    ) -> DecisionAnswer:
        """Computes a deterministic fallback answer for an unscripted question."""
        if question.kind is QuestionKind.BOOLEAN:
            return _boolean_answer(
                question, self._distribution({"yes": 0.5, "no": 0.5})
            )
        if question.kind is QuestionKind.SCORE:
            midpoint = (len(question.options) - 1) / 2.0
            probs = _score_expected_probabilities(midpoint, question.options)
            return _score_answer(question, self._distribution(probs))
        context = _question_context(question, shared_context)
        probs = self._heuristic_probabilities(
            question.prompt, question.candidates(), context
        )
        return _answer_from_distribution(question, self._distribution(probs))

    def _heuristic_probabilities(
        self, prompt: str, candidates: tuple[str, ...], context: Mapping[str, Any]
    ) -> dict[str, float]:
        """Scores candidates by keyword overlap with the prompt and context."""
        if len(candidates) <= 1:
            return {c: 1.0 for c in candidates}
        prompt_lower = prompt.lower()
        prompt_tokens = _tokenize(prompt)
        context_tokens = _extract_context_tokens(context)
        n = len(candidates)
        raw_scores = [
            (
                candidate,
                _score_candidate(candidate, prompt_lower, prompt_tokens, context_tokens)
                + (n - idx) * 0.01,
            )
            for idx, candidate in enumerate(candidates)
        ]
        best_candidate, _ = max(raw_scores, key=lambda item: item[1])
        weights = {
            candidate: (
                9.0 * (1.0 + score)
                if candidate == best_candidate
                else (1.0 + score * 0.1) / (n - 1)
            )
            for candidate, score in raw_scores
        }
        return _normalize_probabilities(weights, candidates)

    async def __call__(self, batch: DecisionBatch) -> list[DecisionAnswer]:
        """Records `batch` on `batches` and answers every question in order."""
        self.batches.append(batch)
        effective_context: dict[str, Any] = dict(batch.shared_context)
        if batch.state is not None:
            effective_context["state"] = batch.state
        if batch.instructions is not None:
            effective_context["instructions"] = batch.instructions
        if batch.conversation:
            effective_context["conversation"] = [
                f"{turn.role}: {turn.content}" for turn in batch.conversation
            ]
        return [self._answer_question(q, effective_context) for q in batch.questions]
