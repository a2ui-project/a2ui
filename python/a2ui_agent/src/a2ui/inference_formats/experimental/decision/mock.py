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

"""Calibration, invocation helpers, and deterministic mock decision model."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass
import json
import math
from pathlib import Path
import re
from typing import Any, TypeAlias

from a2ui.utils._experimental import experimental

from .models import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    QuestionKind,
)

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")

ScriptedAnswerSpec: TypeAlias = (
    DecisionAnswer | float | str | tuple[str, float] | Mapping[str, float]
)


def _safe_nonneg_float(value: Any) -> float:
    """Converts `value` to a finite non-negative float, returning 0.0 on invalid input."""
    if isinstance(value, bool):
        return 0.0
    try:
        parsed = float(value)
    except (ValueError, TypeError):
        return 0.0
    if not math.isfinite(parsed) or parsed <= 0.0:
        return 0.0
    return parsed


def _normalize_probabilities(
    raw_probs: Mapping[str, Any],
    candidates: tuple[str, ...],
) -> dict[str, float]:
    """Filters candidate probabilities and normalizes weights when sum > 1.0."""
    if not candidates:
        return {}
    filtered = {c: _safe_nonneg_float(raw_probs.get(c, 0.0)) for c in candidates}
    total = sum(filtered.values())
    if total <= 0.0:
        return {c: 0.0 for c in candidates}
    raw_total = sum(_safe_nonneg_float(v) for v in raw_probs.values())
    if total <= 1.0 and raw_total <= 1.0 + 1e-6:
        return filtered
    return {c: val / total for c, val in filtered.items()}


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


@dataclass(frozen=True)
class Calibration:
    """Per-model temperature scaling applied to every answer distribution.

    Each probability is raised to the power ``1 / temperature`` and the
    distribution is renormalized, which divides the log-probabilities by
    the temperature. A temperature of 1.0 leaves distributions unchanged.
    """

    temperature: float = 1.0

    def __post_init__(self) -> None:
        if not math.isfinite(self.temperature) or self.temperature <= 0.0:
            raise ValueError(
                f"Calibration temperature must be positive, got {self.temperature}."
            )

    @classmethod
    def load(cls, path: Path, *, profile_key: str) -> Calibration:
        """Loads the profile for `profile_key` from a JSON file.

        The file maps profile keys to objects such as ``{"temperature": 4.0}``.
        A missing entry returns the identity calibration.

        Raises:
            OSError: If the file cannot be read.
            ValueError: If the file is not a JSON object of profile objects
                or a temperature is not positive.
        """
        profiles = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(profiles, Mapping):
            raise ValueError(f"Calibration file {path} must hold a JSON object.")
        profile = profiles.get(profile_key)
        if profile is None:
            return cls()
        if not isinstance(profile, Mapping):
            raise ValueError(
                f"Calibration profile {profile_key!r} in {path} must be an object."
            )
        return cls(temperature=float(profile.get("temperature", 1.0)))

    def apply(self, probabilities: Mapping[str, float]) -> dict[str, float]:
        """Returns `probabilities` scaled by this calibration's temperature."""
        if self.temperature == 1.0:
            return dict(probabilities)
        max_p = max(
            (p for p in probabilities.values() if math.isfinite(p) and p > 0.0),
            default=0.0,
        )
        if max_p <= 0.0:
            return dict(probabilities)
        inv_temp = 1.0 / self.temperature
        scaled = {
            option: (p / max_p) ** inv_temp if math.isfinite(p) and p > 0.0 else 0.0
            for option, p in probabilities.items()
        }
        total = sum(scaled.values())
        if total <= 0.0:
            return dict(probabilities)
        return {option: value / total for option, value in scaled.items()}


def _boolean_answer(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Normalizes a yes/no distribution into ``{"yes": p, "no": 1 - p}``."""
    yes = dist.probabilities.get("yes", 0.0)
    total = yes + dist.probabilities.get("no", 0.0)
    p_yes = yes / total if total > 0.0 else 0.0
    return DecisionAnswer(
        question_id=question.id,
        distribution=DecisionDistribution(
            probabilities={"yes": p_yes, "no": 1.0 - p_yes},
            calibrated=dist.calibrated,
            top_logit_margin=dist.top_logit_margin,
        ),
    )


def _score_answer(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Normalizes a level distribution and computes its expected level index."""
    weights = [
        max(dist.probabilities.get(level, 0.0), 0.0) for level in question.options
    ]
    total = sum(weights)
    if total <= 0.0:
        return DecisionAnswer(question_id=question.id, distribution=dist)
    probs = {level: w / total for level, w in zip(question.options, weights)}
    expected = sum(p * idx for idx, p in enumerate(probs.values()))
    return DecisionAnswer(
        question_id=question.id,
        distribution=DecisionDistribution(
            probabilities=probs,
            calibrated=dist.calibrated,
            top_logit_margin=dist.top_logit_margin,
        ),
        expected=expected,
    )


def answer_from_distribution(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Converts a candidate distribution into the `DecisionAnswer` for `question`.

    `CHOICE` answers keep the distribution as returned (over the options plus
    ``"none"`` when `allow_none`); `BOOLEAN` answers are normalized to
    ``{"yes": p, "no": 1 - p}``; `SCORE` answers are normalized over the
    levels and carry ``expected = sum(p_i * i)``.
    """
    if question.kind is QuestionKind.BOOLEAN:
        return _boolean_answer(question, dist)
    if question.kind is QuestionKind.SCORE:
        return _score_answer(question, dist)
    return DecisionAnswer(question_id=question.id, distribution=dist)


def _validate_timeout(timeout_seconds: float | None) -> float | None:
    """Validates an optional positive finite timeout in seconds."""
    if timeout_seconds is None:
        return None
    if (
        isinstance(timeout_seconds, bool)
        or not isinstance(timeout_seconds, (int, float))
        or not math.isfinite(timeout_seconds)
        or timeout_seconds <= 0.0
    ):
        raise ValueError(
            "timeout_seconds must be a finite positive number, got"
            f" {timeout_seconds!r}."
        )
    return float(timeout_seconds)


async def invoke_decision_model(
    decision_model: DecisionModel,
    batch: DecisionBatch,
    *,
    timeout_seconds: float | None = None,
) -> tuple[DecisionAnswer, ...]:
    """Invokes a `DecisionModel` callable with optional timeout and validation.

    Args:
        decision_model: Async callable mapping a `DecisionBatch` to answers.
        batch: The batch of questions to answer.
        timeout_seconds: Optional per-call timeout enforced via
            `asyncio.wait_for`.

    Returns:
        Validated tuple of `DecisionAnswer` objects matching `batch.questions`.

    Raises:
        ValueError: If `timeout_seconds` is not positive and finite.
        DecisionModelError: If the model times out, raises `DecisionModelError`,
            or returns answers whose count or question IDs do not match `batch`.
    """
    effective_timeout = _validate_timeout(timeout_seconds)
    try:
        coro = decision_model(batch)
        if effective_timeout is not None:
            raw_answers = await asyncio.wait_for(coro, timeout=effective_timeout)
        else:
            raw_answers = await coro
    except asyncio.TimeoutError as exc:
        raise DecisionModelError(
            f"Decision model timed out after {effective_timeout}s.",
            cause=exc,
        ) from exc

    answers = tuple(raw_answers)
    expected_ids = {q.id for q in batch.questions}
    answer_ids = {a.question_id for a in answers}
    missing = expected_ids - answer_ids
    if missing:
        raise DecisionModelError(
            f"Decision model omitted answers for questions: {sorted(missing)}."
        )
    return answers


def _choice_option_probabilities(
    chosen: str, probability: float, candidates: tuple[str, ...]
) -> dict[str, float]:
    """Assigns `probability` to `chosen` and distributes the remainder evenly."""
    if chosen not in candidates:
        raise ValueError(f"Scripted option {chosen!r} is not among {candidates}.")
    others = [c for c in candidates if c != chosen]
    if not others:
        return {chosen: 1.0}
    rest = max(0.0, 1.0 - probability) / len(others)
    return {c: probability if c == chosen else rest for c in candidates}


def _score_expected_probabilities(
    expected: float, levels: tuple[str, ...]
) -> dict[str, float]:
    """Constructs a level distribution whose expected index equals `expected`."""
    top = len(levels) - 1
    clamped = min(max(expected, 0.0), float(top))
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
            return _normalize_probabilities(spec, candidates)
        if isinstance(spec, tuple):
            return _choice_option_probabilities(
                str(spec[0]), float(spec[1]), candidates
            )
        if isinstance(spec, str):
            return _choice_option_probabilities(spec, 0.9, candidates)
        if question.kind is QuestionKind.BOOLEAN:
            p_yes = min(max(float(spec), 0.0), 1.0)
            return {"yes": p_yes, "no": 1.0 - p_yes}
        if question.kind is QuestionKind.SCORE:
            return _score_expected_probabilities(float(spec), question.options)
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
            return spec
        if spec is not None:
            probs = self._scripted_probabilities(question, spec)
            return answer_from_distribution(question, self._distribution(probs))
        if self._scorer is not None:
            return answer_from_distribution(question, self._scorer(question))
        scripted_entry = self._lookup_scripted_entry(question)
        if scripted_entry is not None:
            probs = _normalize_probabilities(scripted_entry, question.candidates())
            return answer_from_distribution(question, self._distribution(probs))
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
        return answer_from_distribution(question, self._distribution(probs))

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
