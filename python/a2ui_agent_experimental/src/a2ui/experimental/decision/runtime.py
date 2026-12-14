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

"""Production runtime helpers for invoking and calibrating `DecisionModel` callables."""

from __future__ import annotations

import asyncio
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
import inspect
import json
import math
from pathlib import Path
from typing import Any

from a2ui.core import A2uiValidationError

from ._warnings import experimental
from .models import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    QuestionKind,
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
    if total <= 1.0 + 1e-6:
        return filtered
    return {c: val / total for c, val in filtered.items()}


def _require_valid_weight(value: Any, *, label: str) -> float:
    """Validates a single candidate weight is a finite non-negative float."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise A2uiValidationError(
            f"{label}: probability weight must be a finite non-negative number,"
            f" got {value!r}."
        )
    parsed = float(value)
    if not math.isfinite(parsed) or parsed < 0.0:
        raise A2uiValidationError(
            f"{label}: probability weight must be finite and >= 0.0, got {value!r}."
        )
    return parsed


@experimental
@dataclass(frozen=True)
class Calibration:
    """Per-model temperature scaling for answer distributions.

    Callers apply it with `apply` to the answer distributions a model
    returns; `invoke_decision_model` and `ask` do not apply it. Each probability is raised to the power ``1 / temperature`` and the
    distribution is renormalized, which divides the log-probabilities by
    the temperature. A temperature of 1.0 leaves distributions unchanged.
    """

    temperature: float = 1.0

    def __post_init__(self) -> None:
        if (
            isinstance(self.temperature, bool)
            or not isinstance(self.temperature, (int, float))
            or not math.isfinite(self.temperature)
            or self.temperature <= 0.0
        ):
            raise A2uiValidationError(
                "Calibration temperature must be a finite positive number,"
                f" got {self.temperature!r}."
            )
        object.__setattr__(self, "temperature", float(self.temperature))

    @classmethod
    def load(cls, path: Path, *, profile_key: str) -> Calibration:
        """Loads the profile for `profile_key` from a JSON file.

        The file maps profile keys to objects such as ``{"temperature": 4.0}``.
        A missing entry returns the identity calibration.

        Raises:
            OSError: If the file cannot be read.
            A2uiValidationError: If the file is not a JSON object of profile
                objects or a temperature is not positive.
        """
        profiles = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(profiles, Mapping):
            raise A2uiValidationError(
                f"Calibration file {path} must hold a JSON object."
            )
        profile = profiles.get(profile_key)
        if profile is None:
            return cls()
        if not isinstance(profile, Mapping):
            raise A2uiValidationError(
                f"Calibration profile {profile_key!r} in {path} must be an object."
            )
        raw_temp = profile.get("temperature", 1.0)
        if isinstance(raw_temp, bool) or not isinstance(raw_temp, (int, float)):
            raise A2uiValidationError(
                f"Calibration temperature for {profile_key!r} in {path} must be"
                f" a positive number, got {raw_temp!r}."
            )
        return cls(temperature=float(raw_temp))

    def apply(self, probabilities: Mapping[str, float]) -> dict[str, float]:
        """Returns `probabilities` scaled by this calibration's temperature."""
        mass = sum(p for p in probabilities.values() if math.isfinite(p) and p > 0.0)
        if mass <= 0.0:
            return dict(probabilities)
        target_mass = min(mass, 1.0)
        if self.temperature == 1.0 and mass <= 1.0:
            return dict(probabilities)
        max_p = max(p for p in probabilities.values() if math.isfinite(p) and p > 0.0)
        inv_temp = 1.0 / self.temperature
        scaled = {
            option: (p / max_p) ** inv_temp if math.isfinite(p) and p > 0.0 else 0.0
            for option, p in probabilities.items()
        }
        total = sum(scaled.values())
        if total <= 0.0:
            return dict(probabilities)
        return {option: value / total * target_mass for option, value in scaled.items()}


def _boolean_answer(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Normalizes a yes/no distribution into ``{"yes": p, "no": 1 - p}``."""
    raw = dist.probabilities
    has_yes = "yes" in raw
    has_no = "no" in raw
    if not has_yes and not has_no:
        raise A2uiValidationError(
            f"Question {question.id!r}: boolean distribution must include"
            " 'yes' or 'no'."
        )
    yes = (
        _require_valid_weight(raw["yes"], label=f"Question {question.id!r}")
        if has_yes
        else 0.0
    )
    no = (
        _require_valid_weight(raw["no"], label=f"Question {question.id!r}")
        if has_no
        else 0.0
    )
    if has_yes and not has_no and yes <= 1.0:
        p_yes = yes
    elif has_no and not has_yes and no <= 1.0:
        p_yes = 1.0 - no
    else:
        total = yes + no
        if not math.isfinite(total) or total <= 0.0:
            raise A2uiValidationError(
                f"Question {question.id!r}: boolean distribution has zero total mass."
            )
        p_yes = yes / total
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
        _require_valid_weight(
            dist.probabilities.get(level, 0.0), label=f"Question {question.id!r}"
        )
        for level in question.options
    ]
    total = sum(weights)
    if not math.isfinite(total) or total <= 0.0:
        raise A2uiValidationError(
            f"Question {question.id!r}: score distribution has zero total mass."
        )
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


def _answer_from_distribution(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Internal undecorated implementation of `answer_from_distribution`."""
    if question.kind is QuestionKind.BOOLEAN:
        return _boolean_answer(question, dist)
    if question.kind is QuestionKind.SCORE:
        return _score_answer(question, dist)
    return DecisionAnswer(question_id=question.id, distribution=dist)


@experimental
def answer_from_distribution(
    question: DecisionQuestion, dist: DecisionDistribution
) -> DecisionAnswer:
    """Converts a candidate distribution into the `DecisionAnswer` for `question`.

    `CHOICE` answers keep the distribution as returned (over the options plus
    ``"none"`` when `allow_none`); `BOOLEAN` answers are normalized to
    ``{"yes": p, "no": 1 - p}``; `SCORE` answers are normalized over the
    levels and carry ``expected = sum(p_i * i)``.
    """
    return _answer_from_distribution(question, dist)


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
        raise A2uiValidationError(
            "timeout_seconds must be a finite positive number, got"
            f" {timeout_seconds!r}."
        )
    return float(timeout_seconds)


def _validate_and_normalize_answer(
    question: DecisionQuestion,
    answer: DecisionAnswer,
) -> DecisionAnswer:
    """Validates a model's `DecisionAnswer` against `question` and normalizes it."""
    dist = answer.distribution
    if not isinstance(dist, DecisionDistribution):
        raise DecisionModelError(
            f"Question {question.id!r}: answer.distribution must be a"
            f" DecisionDistribution, got {type(dist).__name__}.",
            code="DECISION_CONTRACT_ERROR",
        )
    if dist.top_logit_margin is not None and (
        isinstance(dist.top_logit_margin, bool)
        or not isinstance(dist.top_logit_margin, (int, float))
        or not math.isfinite(dist.top_logit_margin)
    ):
        raise DecisionModelError(
            f"Question {question.id!r}: top_logit_margin must be a finite number"
            f" or None, got {dist.top_logit_margin!r}.",
            code="DECISION_CONTRACT_ERROR",
        )
    allowed = set(question.candidates())
    total = 0.0
    for label, prob in dist.probabilities.items():
        if label not in allowed:
            raise DecisionModelError(
                f"Question {question.id!r}: unknown candidate {label!r};"
                f" expected one of {list(question.candidates())}.",
                code="DECISION_INVALID_OPTION",
            )
        if (
            isinstance(prob, bool)
            or not isinstance(prob, (int, float))
            or not math.isfinite(prob)
            or prob < 0.0
            or prob > 1.0
        ):
            raise DecisionModelError(
                f"Question {question.id!r}: probability for {label!r} must be a"
                f" finite number in [0.0, 1.0], got {prob!r}.",
                code="DECISION_CONTRACT_ERROR",
            )
        total += float(prob)
    if not math.isfinite(total):
        raise DecisionModelError(
            f"Question {question.id!r}: probability sum {total!r} is not finite.",
            code="DECISION_CONTRACT_ERROR",
        )
    if total > 1.0:
        normalized_probs = {
            label: float(prob) / total for label, prob in dist.probabilities.items()
        }
        dist = DecisionDistribution(
            probabilities=normalized_probs,
            calibrated=dist.calibrated,
            top_logit_margin=dist.top_logit_margin,
        )
    try:
        return _answer_from_distribution(question, dist)
    except A2uiValidationError as exc:
        raise DecisionModelError(
            str(exc),
            code="DECISION_CONTRACT_ERROR",
            cause=exc,
        ) from exc


async def _invoke_decision_model(
    decision_model: DecisionModel,
    batch: DecisionBatch,
    *,
    timeout_seconds: float | None = None,
) -> tuple[DecisionAnswer, ...]:
    """Internal undecorated implementation of `invoke_decision_model`."""
    effective_timeout = _validate_timeout(timeout_seconds)
    try:
        coro = decision_model(batch)
    except (DecisionModelError, asyncio.CancelledError):
        raise
    except A2uiValidationError as exc:
        raise DecisionModelError(
            f"Decision model returned invalid data: {exc}",
            code="DECISION_CONTRACT_ERROR",
            cause=exc,
        ) from exc
    except Exception as exc:
        raise DecisionModelError(
            f"Decision model invocation failed: {exc}",
            code="DECISION_BACKEND_ERROR",
            cause=exc,
        ) from exc

    if not inspect.isawaitable(coro):
        raise DecisionModelError(
            f"Decision model must return an awaitable, got {type(coro).__name__}.",
            code="DECISION_CONTRACT_ERROR",
        )

    try:
        if effective_timeout is not None:
            raw_answers = await asyncio.wait_for(coro, timeout=effective_timeout)
        else:
            raw_answers = await coro
    except asyncio.TimeoutError as exc:
        msg = (
            f"Decision model timed out after {effective_timeout}s."
            if effective_timeout is not None
            else "Decision model timed out."
        )
        raise DecisionModelError(msg, code="DECISION_TIMEOUT", cause=exc) from exc
    except (DecisionModelError, asyncio.CancelledError):
        raise
    except A2uiValidationError as exc:
        raise DecisionModelError(
            f"Decision model returned invalid data: {exc}",
            code="DECISION_CONTRACT_ERROR",
            cause=exc,
        ) from exc
    except Exception as exc:
        raise DecisionModelError(
            f"Decision model invocation failed: {exc}",
            code="DECISION_BACKEND_ERROR",
            cause=exc,
        ) from exc

    if isinstance(raw_answers, (str, bytes, bytearray)) or not isinstance(
        raw_answers, Iterable
    ):
        raise DecisionModelError(
            "Decision model must return an iterable of DecisionAnswer objects,"
            f" got {type(raw_answers).__name__}.",
            code="DECISION_CONTRACT_ERROR",
        )

    try:
        items = list(raw_answers)
    except (DecisionModelError, asyncio.CancelledError):
        raise
    except A2uiValidationError as exc:
        raise DecisionModelError(
            f"Decision model returned invalid data: {exc}",
            code="DECISION_CONTRACT_ERROR",
            cause=exc,
        ) from exc
    except Exception as exc:
        raise DecisionModelError(
            f"Decision model failed while iterating answers: {exc}",
            code="DECISION_BACKEND_ERROR",
            cause=exc,
        ) from exc

    questions_by_id = {q.id: q for q in batch.questions}
    by_id: dict[str, DecisionAnswer] = {}
    for item in items:
        if not isinstance(item, DecisionAnswer):
            raise DecisionModelError(
                "Decision model returned non-DecisionAnswer item:"
                f" {type(item).__name__}.",
                code="DECISION_CONTRACT_ERROR",
            )
        if not isinstance(item.question_id, str):
            raise DecisionModelError(
                "Decision model returned non-string question_id:"
                f" {type(item.question_id).__name__}.",
                code="DECISION_CONTRACT_ERROR",
            )
        question = questions_by_id.get(item.question_id)
        if question is None:
            raise DecisionModelError(
                f"Decision model returned unexpected question_id {item.question_id!r}.",
                code="DECISION_CONTRACT_ERROR",
            )
        if item.question_id in by_id:
            raise DecisionModelError(
                f"Decision model returned duplicate answer for {item.question_id!r}.",
                code="DECISION_CONTRACT_ERROR",
            )
        by_id[item.question_id] = _validate_and_normalize_answer(question, item)

    missing = set(questions_by_id) - set(by_id)
    if missing:
        raise DecisionModelError(
            f"Decision model omitted answers for questions: {sorted(missing)}.",
            code="DECISION_CONTRACT_ERROR",
        )
    return tuple(by_id[q.id] for q in batch.questions)


@experimental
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
        Validated tuple of `DecisionAnswer` objects aligned 1:1 with
        `batch.questions`.

    Raises:
        ValueError: If `timeout_seconds` is not positive and finite.
        DecisionModelError: If the model fails, times out, or returns answers
            whose types or question IDs do not match `batch`.
    """
    return await _invoke_decision_model(
        decision_model, batch, timeout_seconds=timeout_seconds
    )
