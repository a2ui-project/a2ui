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

"""Recording proxy and offline mock heuristics for the decision playground."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
import re
import time
from typing import Any

from a2ui.experimental.decision import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionQuestion,
    QuestionKind,
    answer_from_distribution,
)

_FACTUAL_TEXT_ONLY_CUES = ("capital of", "what is 2", "who wrote", "define ")
_VAGUE_COMPLAINT_CUES = ("broken", "bad", "sucks", "doesn't work", "fix it")


@dataclass(frozen=True)
class RecordedBatchCall:
    """One captured `DecisionModel` call exchange."""

    batch: DecisionBatch
    answers: tuple[DecisionAnswer, ...]
    latency_ms: float


class RecordingDecisionBackend:
    """Callable `DecisionModel` proxy that captures batches and answers."""

    def __init__(self, inner: DecisionModel) -> None:
        self._inner = inner
        self.calls: list[RecordedBatchCall] = []

    @property
    def backend_kind(self) -> str:
        return str(getattr(self._inner, "backend_kind", "custom"))

    @property
    def model_id(self) -> str:
        return str(getattr(self._inner, "model_id", "custom"))

    @property
    def endpoint_url(self) -> str | None:
        return getattr(self._inner, "endpoint_url", None)

    @property
    def capabilities(self) -> Any:
        return getattr(self._inner, "capabilities", None)

    async def __call__(
        self,
        batch: DecisionBatch,
    ) -> tuple[DecisionAnswer, ...]:
        start = time.perf_counter()
        answers = tuple(await self._inner(batch))
        elapsed_ms = (time.perf_counter() - start) * 1000.0
        server_ms = getattr(self._inner, "last_call_latency_ms", None)
        latency_ms = (
            float(server_ms) if isinstance(server_ms, (int, float)) else elapsed_ms
        )
        self.calls.append(
            RecordedBatchCall(batch=batch, answers=answers, latency_ms=latency_ms)
        )
        return answers

    async def aclose(self) -> None:
        close_fn = getattr(self._inner, "aclose", None)
        if callable(close_fn):
            await close_fn()

    async def __aenter__(self) -> RecordingDecisionBackend:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        del exc_type, exc, tb
        await self.aclose()


def _is_vague_complaint(state_low: str) -> bool:
    return len(state_low.strip()) < 16 or any(
        cue in state_low for cue in _VAGUE_COMPLAINT_CUES
    )


_CAMEL_BOUNDARY_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")


def _score_boolean_offline(state_low: str, question: DecisionQuestion) -> float:
    """Offline boolean heuristic so `mock` mode exercises pass and fail paths."""
    if question.id == "gate:needs_ui":
        return (
            0.15 if any(cue in state_low for cue in _FACTUAL_TEXT_ONLY_CUES) else 0.88
        )
    if question.id == "gate:has_structured_content":
        has_record = any(
            cue in state_low
            for cue in ("ord-", "prod-", "snowbird", "elevation", "cpu", "courier")
        )
        return 0.91 if has_record else 0.10
    if question.id.startswith("gate:"):
        target = f"{question.id} {question.prompt}".lower()
        if "rollback" in target:
            return (
                0.90 if ("degraded" in state_low or "critical" in state_low) else 0.12
            )
        if "postmortem" in target:
            return 0.88 if "postmortem #" in state_low else 0.14
        if "delay" in target or "refund" in target:
            return 0.89 if ("delayed" in state_low or "damaged" in state_low) else 0.11
        return 0.72
    if question.id.startswith("bind:") and question.id.endswith(":page_oncall"):
        return 0.91 if ("critical" in state_low or "spike" in state_low) else 0.18
    if question.id.startswith("prune:"):
        comp_name = question.id.rsplit(":", 1)[-1].lower()
        if comp_name in ("text", "card", "column", "row", "button"):
            return 0.80
        return 0.85 if comp_name in state_low else 0.10
    if question.id.startswith("predicate:"):
        return 0.18 if _is_vague_complaint(state_low) else 0.86
    return 0.65


def _candidate_tokens(cand: str) -> list[str]:
    """Extracts lowercase keyword tokens from an Express, macro, or variant key."""
    trimmed = cand.rsplit(":", 1)[-1]
    split_camel = _CAMEL_BOUNDARY_RE.sub(" ", trimmed)
    return [
        tok.lower()
        for tok in split_camel.replace("_", " ").replace("/", " ").split()
        if len(tok) > 2
    ]


def _best_keyword_candidate(
    state_low: str, candidates: Sequence[str]
) -> tuple[str, int]:
    """Returns `(best_candidate, hit_count)` for offline keyword matching."""
    best = candidates[0]
    best_hits = -1
    for cand in candidates:
        if cand == "none":
            continue
        tokens = _candidate_tokens(cand)
        hits = sum(1 for tok in tokens if tok in state_low)
        if hits > best_hits:
            best_hits = hits
            best = cand
    return best, best_hits


def _pick_synthesizer_choice(
    state_low: str, question: DecisionQuestion, candidates: Sequence[str]
) -> str | None:
    """Offline heuristic for `DecisionSynthesizer` grammar choice questions."""
    non_none = [c for c in candidates if c != "none"]
    if not non_none:
        return None
    qid = question.id
    if qid == "family":
        if (
            any(cue in state_low for cue in _FACTUAL_TEXT_ONLY_CUES)
            and "none" in candidates
        ):
            return "none"
        cue_map = (
            (("setting", "edit", "volume", "subtitle", "preference", "form"), "input"),
            (("transfer", "confirm", "rollback", "checkout", "wire"), "act"),
            (
                ("health", "metric", "cpu", "uptime", "monitor", "incident", "alert"),
                "monitor",
            ),
            (("resort", "snow", "list", "catalog", "browse", "compare"), "browse"),
        )
        for cues, target in cue_map:
            if target in non_none and any(cue in state_low for cue in cues):
                return target
        return "inspect" if "inspect" in non_none else non_none[0]
    if qid in ("stakes", "urgency"):
        high = any(
            cue in state_low
            for cue in (
                "critical",
                "degraded",
                "transfer",
                "rollback",
                "spike",
                "incident",
            )
        )
        if high and len(non_none) >= 3:
            return non_none[-2]
        return non_none[1] if len(non_none) > 1 else non_none[0]
    if qid.startswith(("archetype:", "knob:", "salience:", "instance:")):
        best, best_hits = _best_keyword_candidate(state_low, non_none)
        return best if best_hits > 0 else non_none[0]
    return None


def _score_choice_offline(
    state_low: str, question: DecisionQuestion
) -> dict[str, float]:
    """Offline choice heuristic matching template/target keywords."""
    candidates = question.candidates()
    if not candidates:
        return {}
    if len(candidates) == 1:
        return {candidates[0]: 1.0}
    synth_choice = _pick_synthesizer_choice(state_low, question, candidates)
    if synth_choice is not None:
        chosen = synth_choice
    else:
        best, best_hits = _best_keyword_candidate(state_low, candidates)
        if question.id == "route:tier":
            chosen = "template" if best_hits > 0 else "pruned_catalog"
            if chosen not in candidates:
                chosen = candidates[0]
        elif best_hits <= 0 and "none" in candidates:
            chosen = "none"
        else:
            chosen = best
    others = [c for c in candidates if c != chosen]
    rest = (0.12 / len(others)) if others else 0.0
    return {c: 0.88 if c == chosen else rest for c in candidates}


class PlaygroundMockBackend:
    """Offline callable `DecisionModel` with realistic pass/fail heuristics."""

    @property
    def backend_kind(self) -> str:
        return "mock"

    @property
    def model_id(self) -> str:
        return "playground-mock"

    async def __call__(
        self,
        batch: DecisionBatch,
    ) -> tuple[DecisionAnswer, ...]:
        state_low = (batch.state or "").lower()
        results: list[DecisionAnswer] = []
        for question in batch.questions:
            if question.kind is QuestionKind.BOOLEAN:
                yes_p = _score_boolean_offline(state_low, question)
                probs = {"yes": yes_p, "no": round(1.0 - yes_p, 6)}
            else:
                probs = _score_choice_offline(state_low, question)
            dist = DecisionDistribution(
                probabilities=probs,
                calibrated=True,
                top_logit_margin=2.0,
            )
            results.append(answer_from_distribution(question, dist))
        return tuple(results)

    async def aclose(self) -> None:
        pass

    async def __aenter__(self) -> PlaygroundMockBackend:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        del exc_type, exc, tb
        await self.aclose()


def flatten_recorded_calls(
    calls: Sequence[RecordedBatchCall],
) -> tuple[list[DecisionQuestion], list[DecisionAnswer], float, str]:
    """Flattens recorded batch calls into combined questions, answers, latency, and state."""
    questions: list[DecisionQuestion] = []
    answers: list[DecisionAnswer] = []
    total_ms = 0.0
    last_state = ""
    for call in calls:
        questions.extend(call.batch.questions)
        answers.extend(call.answers)
        total_ms += call.latency_ms
        if call.batch.state:
            last_state = call.batch.state
    return questions, answers, total_ms, last_state
