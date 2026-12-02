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

"""Inference backends for local decision-model A2UI synthesis.

Every backend answers a whole `DecisionBatch` in one `answer` call, names
itself through `backend_kind` and a pinned `model_id`, declares its
`BackendCapabilities`, and applies a per-model `Calibration`. Failures and
timeouts raise `DecisionModelError`. The HTTP backends require `httpx` and
`a2ui-agent-experimental`.

Environment variables read by `create_decision_backend`:
- `A2UI_DECISION_BACKEND`: Backend kind ('mock', 'jev', 'gemini', 'systemone',
  'step0'). Required unless the kind is passed explicitly.
- `A2UI_DECISION_URL`: Default URL for remote backends.
- `A2UI_DECISION_MODEL`: Default model identifier.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time
from enum import Enum
from typing import Any, TypeAlias, TypeVar
import urllib.parse

import httpx

from a2ui.core import A2uiValidationError
from a2ui.experimental.decision import (
    Calibration,
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    InputPart,
    MediaInputPart,
    MockDecisionModel,
    QuestionKind,
    TextInputPart,
    answer_from_distribution,
)


class DecisionWireFormat(str, Enum):
    """Wire format spoken by a remote decision endpoint."""

    AUTO = "auto"
    JEV = "jev"
    SYSTEMONE = "systemone"
    GEMINI_DECISIONS = "gemini_decisions"


_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")
_TOKEN_RE = re.compile(r"[a-z0-9]+")

DEFAULT_TIMEOUT_SECONDS = 30.0
"""Default deadline, in seconds, for one backend request (and for fetching an
access token with ``gcloud``)."""

DEFAULT_TYPESAFE_MODEL = "jev-1.14.0"
"""Pinned TypeSafe model id; the bundled calibration was fitted on it."""

DEFAULT_GEMINI_DECISION_MODEL = "gemini-decision-1"
"""Pinned Google Gemini Decisions API model id."""

_DEFAULT_VERCEL_TYPESAFE_MODEL = "jev"

# Lifetime of a cached Application Default Credentials access token.
_ADC_TOKEN_TTL_SECONDS = 1800.0

_DEFAULT_TYPESAFE_SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone"
_DEFAULT_VERCEL_TYPESAFE_SYSTEMONE_URL = (
    "https://ai-gateway.vercel.sh/typesafe/v1/systemone"
)
_DEFAULT_GEMINI_DECISIONS_URL = (
    "https://generativelanguage.googleapis.com/v1beta/decisions"
)

_BUNDLED_CALIBRATION_PATH = Path(__file__).with_name("calibration_profiles.json")

_STEP_ZERO_LABELS: tuple[str, ...] = tuple("ABCDEFGHIJ")
_STEP_ZERO_MAX_CONCURRENCY = 16
_MAX_LOGIT_MARGIN = 100.0
_URL_IN_TEXT_RE = re.compile(r"[a-zA-Z][a-zA-Z0-9+.-]*://[^\s'\"<>]+")

_BackendT = TypeVar("_BackendT", bound="_AsyncClosable")
_T = TypeVar("_T")


AuthSpec: TypeAlias = str | Callable[[], str | Any] | None
"""``"adc"``, a bearer token, or a callable returning one."""


@dataclass(frozen=True)
class BackendCapabilities:
    """What a decision adapter can do, inspected optionally by planners.

    Attributes:
        two_stage: Whether the synthesizer should split a surface into two
            calls (family and archetype first, then the winning archetype's
            blocks). Adapters that pay per question, such as step-0 logprobs,
            set this to True.
        max_questions_per_call: Most questions one call accepts, or None when
            there is no limit.
    """

    two_stage: bool = False
    max_questions_per_call: int | None = None


def _sanitize_url(url: str) -> str:
    """Strips credentials, query parameters, and fragments from a URL."""
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError:
        base = url.split("?", 1)[0].split("#", 1)[0]
        scheme, sep, rest = base.partition("://")
        if sep:
            authority, slash, path = rest.partition("/")
            if "@" in authority:
                authority = authority.rsplit("@", 1)[-1]
            return f"{scheme}{sep}{authority}{slash}{path}"
        return base
    if not parsed.scheme or not parsed.netloc:
        return url.split("?", 1)[0].split("#", 1)[0]
    host = parsed.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    try:
        port = parsed.port
    except ValueError:
        port = None
    netloc = f"{host}:{port}" if port is not None else host
    return urllib.parse.urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))


def _sanitize_error_text(text: str) -> str:
    """Sanitizes any URLs embedded in an exception string."""
    return _URL_IN_TEXT_RE.sub(lambda match: _sanitize_url(match.group(0)), text)


sanitize_url = _sanitize_url
sanitize_error_text = _sanitize_error_text


def _consume_task_exception(task: asyncio.Task[Any]) -> None:
    """Consumes unhandled exceptions from abandoned background tasks."""
    if not task.cancelled():
        task.exception()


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


def _safe_optional_float(value: Any) -> float | None:
    """Converts `value` to a finite float, returning None for invalid or boolean values."""
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (ValueError, TypeError):
        return None
    return parsed if math.isfinite(parsed) else None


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


def _fill_missing_logits(
    logits: Mapping[str, float], candidates: Sequence[str]
) -> dict[str, float]:
    """Populates missing candidate logits with a low floor value."""
    present = [logits[c] for c in candidates if c in logits]
    floor = (min(present) - 10.0) if present else -20.0
    return {c: logits.get(c, floor) for c in candidates}


def _cap_logit_margin(value: float) -> float:
    """Clamps a logit margin to a finite value capped at `_MAX_LOGIT_MARGIN`."""
    if math.isnan(value):
        return 0.0
    if not math.isfinite(value):
        return _MAX_LOGIT_MARGIN if value > 0.0 else 0.0
    return min(_MAX_LOGIT_MARGIN, value)


def _softmax_with_margin(
    logits: Mapping[str, float],
    candidates: Sequence[str],
    *,
    temperature: float = 1.0,
) -> tuple[dict[str, float], float | None]:
    """Computes temperature-scaled softmax probabilities and top-2 logit margin."""
    if not candidates:
        return {}, 0.0
    full_logits = _fill_missing_logits(logits, candidates)
    z_sorted = sorted(full_logits.values(), reverse=True)
    margin = (
        _cap_logit_margin((z_sorted[0] - z_sorted[1]) / temperature)
        if len(z_sorted) >= 2
        else _MAX_LOGIT_MARGIN
    )
    z_max = z_sorted[0]
    exp_scores = {
        c: math.exp((z - z_max) / temperature) for c, z in full_logits.items()
    }
    total = sum(exp_scores.values())
    if total <= 0.0:
        return {c: 0.0 for c in candidates}, margin
    probs = {c: val / total for c, val in exp_scores.items()}
    return probs, margin


def _pointers_summary(
    context: Mapping[str, Any], label: str, *, max_pointers: int | None = 12
) -> str | None:
    """Formats the available payload pointers clause if present in `context`."""
    pointers = context.get("pointers")
    if isinstance(pointers, (list, tuple)) and pointers:
        pts = list(pointers)
        if max_pointers is not None and max_pointers > 0 and len(pts) > max_pointers:
            pts = pts[:max_pointers]
        return f"{label}: {', '.join(str(p) for p in pts)}"
    return None


def _validate_step_zero_candidates(candidates: Sequence[str]) -> None:
    """Raises `A2uiValidationError` when `candidates` exceeds the A-J label cap."""
    if len(candidates) > len(_STEP_ZERO_LABELS):
        raise A2uiValidationError(
            "StepZeroLogprobAdapter supports at most"
            f" {len(_STEP_ZERO_LABELS)} options (A-J), got {len(candidates)}."
        )


def _format_step_zero_prompt(
    question: DecisionQuestion,
    context: Mapping[str, Any],
    *,
    shared_prefix: str = "",
) -> str:
    """Formats one question into a single-character (A-J) step-0 prompt."""
    candidates = question.candidates()
    _validate_step_zero_candidates(candidates)
    labeled = [f"{_STEP_ZERO_LABELS[i]}: {cand}" for i, cand in enumerate(candidates)]
    lines: list[str] = []
    if shared_prefix:
        lines.append(shared_prefix)
    lines.append(f"Task: {question.task}")
    lines.append(f"Candidates: [{', '.join(labeled)}]")
    if context:
        lines.append(f"Context: {dict(context)}")
    lines.append(f"Intent: {question.prompt}")
    lines.append("Selection:")
    return "\n".join(lines)


def _match_step_zero_logprobs(
    candidates: Sequence[str], top_logprobs: Mapping[str, float]
) -> dict[str, float]:
    """Maps single-character label (`A`-`J`) or candidate token logprobs to option ids."""
    matched: dict[str, float] = {}
    norm_logprobs: dict[str, float] = {}
    for k, v in top_logprobs.items():
        nk = k.strip().lower()
        if nk not in norm_logprobs or v > norm_logprobs[nk]:
            norm_logprobs[nk] = v
    for idx, cand in enumerate(candidates):
        label = _STEP_ZERO_LABELS[idx]
        cand_clean = cand.strip()
        if label in top_logprobs:
            matched[cand] = top_logprobs[label]
        elif cand in top_logprobs:
            matched[cand] = top_logprobs[cand]
        elif cand_clean in top_logprobs:
            matched[cand] = top_logprobs[cand_clean]
        elif label.lower() in norm_logprobs:
            matched[cand] = norm_logprobs[label.lower()]
        elif cand_clean.lower() in norm_logprobs:
            matched[cand] = norm_logprobs[cand_clean.lower()]
    return matched


def _extract_http_error_detail(response: httpx.Response) -> str | None:
    """Extracts a human-readable error message from a JSON error response, if any."""
    try:
        body = response.json()
    except Exception:
        return None
    if not isinstance(body, Mapping):
        return None
    for key in ("error", "detail"):
        val = body.get(key)
        if isinstance(val, Mapping) and val.get("message"):
            msg = str(val["message"])
            code = val.get("code")
            if (
                isinstance(code, str)
                and code
                and not msg.lower().startswith(f"{code.lower()}:")
            ):
                return f"{code}: {msg}"
            return msg
        if isinstance(val, str) and val:
            return val
    return None


async def _post_json(
    endpoint_url: str,
    payload: Mapping[str, Any],
    *,
    client: httpx.AsyncClient,
    timeout_seconds: float,
    headers: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Sends an HTTP POST with JSON payload and returns the decoded JSON object."""
    hdrs = dict(headers) if headers else None
    response = await client.post(
        endpoint_url,
        json=payload,
        headers=hdrs,
        timeout=timeout_seconds,
        follow_redirects=False,
    )
    response.raise_for_status()
    decoded = response.json()
    if not isinstance(decoded, Mapping):
        raise ValueError(f"expected a JSON object, got {type(decoded).__name__}")
    return dict(decoded)


def _record_token_logprob(result: dict[str, float], token: Any, logprob: Any) -> None:
    """Inserts `token` and its stripped form into `result` with max finite `logprob`."""
    try:
        lp = float(logprob)
    except (TypeError, ValueError):
        return
    if not math.isfinite(lp):
        return
    token_str = str(token)
    if token_str not in result or lp > result[token_str]:
        result[token_str] = lp
    stripped = token_str.strip()
    if stripped and (stripped not in result or lp > result[stripped]):
        result[stripped] = lp


def _extract_chat_logprobs(logprobs_obj: Mapping[str, Any]) -> dict[str, float] | None:
    """Extracts chat-completion format `content[0].top_logprobs` if present."""
    content_list = logprobs_obj.get("content")
    if not isinstance(content_list, list) or not content_list:
        return None
    first_pos = content_list[0]
    if not isinstance(first_pos, Mapping):
        return None
    chat_top = first_pos.get("top_logprobs")
    if not isinstance(chat_top, list):
        return None
    result: dict[str, float] = {}
    for entry in chat_top:
        if isinstance(entry, Mapping) and "token" in entry and "logprob" in entry:
            _record_token_logprob(result, entry["token"], entry["logprob"])
    return result


def _extract_top_logprobs(data: Mapping[str, Any]) -> dict[str, float] | None:
    """Extracts token-to-logprob mappings from an OpenAI-compatible response."""
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        return None
    first_choice = choices[0]
    if not isinstance(first_choice, Mapping):
        return None
    logprobs_obj = first_choice.get("logprobs")
    if not isinstance(logprobs_obj, Mapping):
        return None

    chat_res = _extract_chat_logprobs(logprobs_obj)
    if chat_res is not None:
        return chat_res

    top_list = logprobs_obj.get("top_logprobs")
    if not isinstance(top_list, list) or not top_list:
        return None
    first_step = top_list[0]
    if not isinstance(first_step, Mapping):
        return None

    result: dict[str, float] = {}
    for token, logprob in first_step.items():
        _record_token_logprob(result, token, logprob)
    return result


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


def _resolve_calibration(
    calibration: Calibration | Path | None, *, backend_kind: str, model_id: str
) -> Calibration:
    """Returns `calibration`, a profile loaded from a path, or the bundled one."""
    if isinstance(calibration, Calibration):
        return calibration
    path = _BUNDLED_CALIBRATION_PATH if calibration is None else Path(calibration)
    return Calibration.load(path, profile_key=f"{backend_kind}/{model_id}")


def _question_context(
    question: DecisionQuestion, shared_context: Mapping[str, Any]
) -> dict[str, Any]:
    """Builds the context a per-question scorer shows the model for `question`.

    The context carries the batch's shared context, the question's own
    context, ``question_id`` and ``question_kind``, and candidate descriptions
    from `option_texts` (or the ``yes`` and ``no`` criteria texts in the
    question context for boolean questions).
    """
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


class _AsyncClosable:
    """Mixin giving a backend `aclose()` and `async with` support.

    Backends that own no resources inherit the no-op `aclose`; backends that
    hold an HTTP client override it.
    """

    async def aclose(self) -> None:
        """Releases resources owned by this backend. No-op by default."""

    async def aclose_current_loop(self) -> None:
        """Closes resources owned by the currently running event loop, if any."""

    async def __aenter__(self: _BackendT) -> _BackendT:
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()


class _HttpClientOwner(_AsyncClosable):
    """Mixin managing HTTP transport and ADC token caching for HTTP backends.

    When a caller passes a shared `httpx.AsyncClient`, all requests reuse it for
    connection pooling. Otherwise each request opens and closes a short-lived
    `httpx.AsyncClient` so callers using repeated `asyncio.run(...)` calls never
    leak sockets across closed event loops.
    """

    _client: httpx.AsyncClient | None
    _endpoint_url: str
    _auth: AuthSpec
    _timeout_seconds: float
    _adc_token: str | None
    _adc_expires_at: float
    _adc_lock: threading.Lock
    _adc_inflight: dict[asyncio.AbstractEventLoop, asyncio.Task[str | None]]
    _inflight_lock: threading.Lock

    @property
    def endpoint_url(self) -> str:
        """Sanitized HTTP endpoint URL queried by this backend."""
        return _sanitize_url(self._endpoint_url)

    def _init_http_client(
        self, client: httpx.AsyncClient | None, timeout_seconds: float
    ) -> None:
        self._client = client
        self._timeout_seconds = self._resolve_timeout(timeout_seconds)
        self._adc_token = None
        self._adc_expires_at = 0.0
        self._adc_lock = threading.Lock()
        self._adc_inflight = {}
        self._inflight_lock = threading.Lock()

    async def _resolve_auth_token(
        self, *, timeout_seconds: float | None = None
    ) -> str | None:
        """Resolves bearer token string from the configured auth argument."""
        auth_target = self._auth
        if auth_target is None:
            return None

        if auth_target == "adc":
            return await self._resolve_adc_token(
                self._endpoint_url, timeout_seconds=timeout_seconds
            )
        if callable(auth_target):
            effective_timeout = self._resolve_timeout(timeout_seconds)
            try:
                res = auth_target()
                if isinstance(res, Awaitable):
                    res = await asyncio.wait_for(res, timeout=effective_timeout)
            except asyncio.TimeoutError as exc:
                raise self._backend_error(
                    f"timed out resolving auth token after {effective_timeout:g} s",
                    self._endpoint_url,
                    exc,
                ) from exc
            except Exception as exc:
                raise self._backend_error(
                    f"auth callable failed: {_sanitize_error_text(str(exc))}",
                    self._endpoint_url,
                    exc,
                ) from exc
            if res == "adc":
                return await self._resolve_adc_token(
                    self._endpoint_url, timeout_seconds=effective_timeout
                )
            token_str = str(res).strip() if res else ""
            return token_str if token_str else None
        token_str = str(auth_target).strip()
        return token_str if token_str else None

    backend_kind: str
    model_id: str

    def _refresh_adc_token_sync(
        self, timeout_seconds: float | None = None
    ) -> str | None:
        """Refreshes the cached ADC token under a thread lock."""
        effective_timeout = self._resolve_timeout(timeout_seconds)
        with self._adc_lock:
            now = time.monotonic()
            if self._adc_token and now < self._adc_expires_at:
                return self._adc_token
            token = _get_adc_token_sync(effective_timeout)
            if token:
                self._adc_token = token
                self._adc_expires_at = now + _ADC_TOKEN_TTL_SECONDS
                return token
            return None

    async def _resolve_adc_token(
        self, endpoint_url: str, *, timeout_seconds: float | None = None
    ) -> str:
        """Returns this instance's cached ADC token using per-loop singleflight."""
        effective_timeout = self._resolve_timeout(timeout_seconds)
        now = time.monotonic()
        if self._adc_token and now < self._adc_expires_at:
            return self._adc_token
        loop = asyncio.get_running_loop()
        with self._inflight_lock:
            closed = [lp for lp in self._adc_inflight if lp.is_closed()]
            for lp in closed:
                self._adc_inflight.pop(lp, None)
            task = self._adc_inflight.get(loop)
            if task is None or task.done():

                async def _run_refresh() -> str | None:
                    try:
                        return await asyncio.to_thread(
                            self._refresh_adc_token_sync, effective_timeout
                        )
                    finally:
                        with self._inflight_lock:
                            if self._adc_inflight.get(loop) is task:
                                self._adc_inflight.pop(loop, None)

                task = loop.create_task(_run_refresh())
                task.add_done_callback(_consume_task_exception)
                self._adc_inflight[loop] = task
        try:
            token = await asyncio.wait_for(
                asyncio.shield(task),
                timeout=effective_timeout,
            )
        except asyncio.TimeoutError as exc:
            reason = f"timed out fetching ADC token after {effective_timeout:g} s"
            raise self._backend_error(reason, endpoint_url, exc) from exc
        if not token:
            cause = RuntimeError(
                "Application Default Credentials did not return an access token"
            )
            raise self._backend_error(
                f"failed: {cause}", endpoint_url, cause
            ) from cause
        return token

    def _resolve_timeout(self, timeout_seconds: float | None) -> float:
        """Returns the effective request timeout in seconds."""
        if timeout_seconds is None:
            return self._timeout_seconds
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0.0:
            raise ValueError(
                "timeout_seconds must be a finite positive number, got"
                f" {timeout_seconds!r}"
            )
        return float(timeout_seconds)

    async def _post(
        self,
        endpoint_url: str,
        payload: Mapping[str, Any],
        headers: Any,
        *,
        timeout_seconds: float | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> dict[str, Any]:
        """POSTs `payload` within the deadline and decodes the JSON reply.

        The deadline covers the whole request, including connection setup and
        reading the body.

        Raises:
            DecisionModelError: On a timeout, a transport or HTTP status
                error, or a body that is not JSON.
        """
        effective_timeout = self._resolve_timeout(timeout_seconds)
        active_client = client if client is not None else self._client
        if active_client is not None:
            request = _post_json(
                endpoint_url,
                payload,
                client=active_client,
                timeout_seconds=effective_timeout,
                headers=headers,
            )
            return await self._guard(
                request, endpoint_url, timeout_seconds=effective_timeout
            )
        async with httpx.AsyncClient(timeout=effective_timeout) as owned_client:
            request = _post_json(
                endpoint_url,
                payload,
                client=owned_client,
                timeout_seconds=effective_timeout,
                headers=headers,
            )
            return await self._guard(
                request, endpoint_url, timeout_seconds=effective_timeout
            )

    async def _guard(
        self,
        request: Awaitable[_T],
        endpoint_url: str,
        *,
        timeout_seconds: float | None = None,
    ) -> _T:
        """Awaits `request` under the deadline, mapping failures to one error type."""
        effective_timeout = self._resolve_timeout(timeout_seconds)
        try:
            return await asyncio.wait_for(request, timeout=effective_timeout)
        except (asyncio.TimeoutError, httpx.TimeoutException) as exc:
            reason = f"timed out after {effective_timeout:g} s"
            raise self._backend_error(reason, endpoint_url, exc) from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            phrase = exc.response.reason_phrase or ""
            detail = _extract_http_error_detail(exc.response)
            summary = f"HTTP {status} {phrase}".strip()
            if detail:
                summary = f"{summary}: {_sanitize_error_text(detail)}"
            raise self._backend_error(f"failed: {summary}", endpoint_url, exc) from exc
        except httpx.HTTPError as exc:
            detail = _sanitize_error_text(str(exc))
            raise self._backend_error(f"failed: {detail}", endpoint_url, exc) from exc
        except ValueError as exc:
            reason = f"returned a body that is not JSON: {exc}"
            raise self._backend_error(reason, endpoint_url, exc) from exc

    def _backend_error(
        self, reason: str, endpoint_url: str, cause: BaseException
    ) -> DecisionModelError:
        """Builds a `DecisionModelError` tagged with this adapter's kind and model."""
        safe_url = _sanitize_url(endpoint_url)
        return DecisionModelError(
            f"Decision adapter {self.backend_kind!r} (model {self.model_id!r})"
            f" request to {safe_url} {reason}",
            cause=cause,
        )


def _get_adc_token_sync(timeout_seconds: float) -> str | None:
    """Retrieves an access token from ADC, then from ``gcloud``, synchronously.

    Args:
        timeout_seconds: Deadline for the ADC refresh and ``gcloud``
            subprocess.

    Returns:
        The token, or None when neither source produced one.
    """
    try:
        import google.auth
        import google.auth.transport.requests

        base_request: Any = google.auth.transport.requests.Request()

        def _timeout_request(*args: Any, **kwargs: Any) -> Any:
            if kwargs.get("timeout") is None:
                kwargs["timeout"] = timeout_seconds
            return base_request(*args, **kwargs)

        creds: Any
        creds, _ = google.auth.default(
            scopes=["https://www.googleapis.com/auth/cloud-platform"]
        )
        creds.refresh(_timeout_request)
        if creds.token:
            return str(creds.token)
    except Exception:
        pass

    gcloud_path = shutil.which("gcloud")
    if not gcloud_path:
        return None
    try:
        res = subprocess.run(
            [gcloud_path, "auth", "print-access-token"],
            capture_output=True,
            text=True,
            timeout=timeout_seconds,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip()
    except Exception:
        pass

    return None


def _probability_margin(probabilities: Mapping[str, float]) -> float:
    """Computes log-ratio margin between the top two probabilities."""
    sorted_probs = sorted(probabilities.values(), reverse=True)
    if len(sorted_probs) < 2:
        return _MAX_LOGIT_MARGIN if sorted_probs and sorted_probs[0] > 0.0 else 0.0
    p0, p1 = sorted_probs[0], sorted_probs[1]
    if p0 <= 0.0:
        return 0.0
    return (
        _MAX_LOGIT_MARGIN
        if p1 <= 0.0
        else _cap_logit_margin(math.log(p0) - math.log(p1))
    )


def _apply_calibration(
    question: DecisionQuestion, answer: DecisionAnswer, calibration: Calibration
) -> DecisionAnswer:
    """Rescales `answer` by `calibration`, recomputing derived fields.

    The top logit margin is divided by the temperature, and a `SCORE`
    answer's expected level is recomputed from the rescaled levels.
    """
    raw = answer.distribution
    if calibration.temperature == 1.0 or not any(raw.probabilities.values()):
        return answer
    margin = raw.top_logit_margin
    scaled = DecisionDistribution(
        probabilities=calibration.apply(raw.probabilities),
        calibrated=True,
        top_logit_margin=(
            None
            if margin is None
            else _cap_logit_margin(margin / calibration.temperature)
        ),
    )
    return answer_from_distribution(question, scaled)


def _serialize_native_question(question: DecisionQuestion) -> dict[str, Any]:
    """Serializes one `DecisionQuestion` into a native Jev batch request item."""
    entry: dict[str, Any] = {
        "id": question.id,
        "kind": question.kind.value,
        "task": str(getattr(question.task, "value", question.task)),
        "prompt": question.prompt,
        "candidates": list(question.candidates()),
    }
    if question.options:
        entry["options"] = list(question.options)
    if question.option_texts:
        entry["option_texts"] = list(question.option_texts)
    if question.context:
        entry["context"] = dict(question.context)
    if question.kind is QuestionKind.CHOICE:
        entry["allow_none"] = question.allow_none
    return entry


def _extract_native_answer_entry(
    raw_answers: Any, question_id: str, index: int
) -> Mapping[str, Any] | None:
    """Finds the response object for `question_id` (or `index`) from `raw_answers`."""
    if isinstance(raw_answers, Mapping):
        item = raw_answers.get(question_id)
        return item if isinstance(item, Mapping) else None
    if not isinstance(raw_answers, list):
        return None
    for elem in raw_answers:
        if (
            isinstance(elem, Mapping)
            and elem.get("id", elem.get("question_id")) == question_id
        ):
            return elem
    indexed = raw_answers[index] if index < len(raw_answers) else None
    if isinstance(indexed, Mapping) and indexed.get(
        "id", indexed.get("question_id")
    ) in (None, question_id):
        return indexed
    return None


def _parse_native_question_answer(
    question: DecisionQuestion,
    entry: Mapping[str, Any],
    envelope: Mapping[str, Any],
) -> DecisionAnswer:
    """Builds a `DecisionAnswer` for `question` from a native Jev answer entry."""
    raw_probs = entry.get("probabilities")
    if not isinstance(raw_probs, Mapping) and "yes" in entry:
        p_yes = _safe_nonneg_float(entry["yes"])
        raw_probs = {"yes": p_yes, "no": max(0.0, 1.0 - p_yes)}
    probs_map = raw_probs if isinstance(raw_probs, Mapping) else {}
    candidates = question.candidates()
    probabilities = _normalize_probabilities(probs_map, candidates)
    calibrated = bool(entry.get("calibrated", envelope.get("calibrated", False)))
    raw_margin = entry.get("top_logit_margin", envelope.get("top_logit_margin"))
    top_logit_margin = _safe_optional_float(raw_margin)
    dist = DecisionDistribution(
        probabilities=probabilities,
        calibrated=calibrated,
        top_logit_margin=top_logit_margin,
    )
    expected_val = _safe_optional_float(entry.get("expected"))
    if (
        question.kind is QuestionKind.SCORE
        and expected_val is not None
        and sum(probabilities.values()) <= 0.0
    ):
        return DecisionAnswer(
            question_id=question.id,
            distribution=dist,
            expected=expected_val,
        )
    if candidates and sum(probabilities.values()) <= 0.0:
        raise ValueError(
            f"returned no usable probabilities for question '{question.id}'"
        )
    answer = answer_from_distribution(question, dist)
    if question.kind is QuestionKind.SCORE and expected_val is not None:
        return DecisionAnswer(
            question_id=question.id,
            distribution=answer.distribution,
            expected=expected_val,
        )
    return answer


def _format_batch_state(batch: DecisionBatch) -> str:
    """Combines instructions, conversation history, state, and shared_context."""
    sections: list[str] = []
    if batch.instructions:
        sections.append(f"Instructions: {batch.instructions}")
    if batch.conversation:
        history = "\n".join(f"{t.role}: {t.content}" for t in batch.conversation)
        sections.append(f"Conversation:\n{history}")
    if batch.state is not None:
        sections.append(batch.state)
    if batch.shared_context:
        sections.append(_build_systemone_state(batch.shared_context))
    return "\n\n".join(s for s in sections if s) or "(no context)"


def _build_systemone_state(shared_context: Mapping[str, Any]) -> str:
    """Formats `shared_context` into a non-empty `/v1/systemone` state string."""
    intent = shared_context.get("intent")
    intent_part = f"User intent: {intent}" if intent else None
    ptr_part = _pointers_summary(shared_context, "Payload data fields")
    parts = [p for p in (intent_part, ptr_part) if p]
    if not parts and shared_context:
        parts = [f"{k}: {v}" for k, v in shared_context.items()]
    return ". ".join(parts) if parts else "(no context)"


def _serialize_systemone_choice_criteria(
    question: DecisionQuestion,
) -> dict[str, str]:
    """Builds the candidate->description map for a `/v1/systemone` choice question."""
    desc_map: dict[str, str] = {}
    if question.option_texts:
        desc_map.update(
            (opt, str(txt))
            for opt, txt in zip(question.options, question.option_texts)
            if txt
        )
    cand_descs = question.context.get("candidate_descriptions")
    if isinstance(cand_descs, Mapping):
        desc_map.update((str(k), str(v)) for k, v in cand_descs.items() if v)
    return {
        c: (
            desc_map.get(c)
            or ("None of the above" if c == "none" else f"Candidate option: {c}")
        )
        for c in question.candidates()
    }


def _serialize_systemone_score_criteria(question: DecisionQuestion) -> list[str]:
    """Serializes level criteria for a `/v1/systemone` score question."""
    if question.option_texts and len(question.option_texts) == len(question.options):
        return [
            f"{lvl}: {txt}" if txt else str(lvl)
            for lvl, txt in zip(question.options, question.option_texts)
        ]
    return [str(lvl) for lvl in question.options]


def _serialize_systemone_question(
    question: DecisionQuestion, *, gemini_decisions: bool = False
) -> dict[str, Any]:
    """Serializes one `DecisionQuestion` into a `/v1/systemone` or `/v1beta/decisions` question spec."""
    if question.kind is QuestionKind.BOOLEAN:
        spec: dict[str, Any] = {
            "type": "noul",
            "instructions": question.prompt,
        }
        true_key = "true_description" if gemini_decisions else "true"
        false_key = "false_description" if gemini_decisions else "false"
        criteria = {
            target: str(question.context[src])
            for src, target in (("yes", true_key), ("no", false_key))
            if question.context.get(src)
        }
        if criteria:
            spec["criteria"] = criteria
        return spec
    if question.kind is QuestionKind.SCORE:
        return {
            "type": "score",
            "instructions": question.prompt,
            "criteria": _serialize_systemone_score_criteria(question),
        }
    return {
        "type": "choice",
        "instructions": question.prompt,
        "criteria": _serialize_systemone_choice_criteria(question),
    }


def _parse_systemone_boolean_probs(entry: Mapping[str, Any]) -> dict[str, float]:
    """Extracts `{"yes": p, "no": 1 - p}` from a `/v1/systemone` noul/boolean answer."""
    for key in ("noul", "probability", "yes"):
        if key in entry:
            p_yes = min(1.0, _safe_nonneg_float(entry[key]))
            return {"yes": p_yes, "no": max(0.0, 1.0 - p_yes)}
    raw_probs = entry.get("probabilities")
    if isinstance(raw_probs, Mapping):
        mapped = {
            "yes": raw_probs.get("yes", raw_probs.get("true", 0.0)),
            "no": raw_probs.get("no", raw_probs.get("false", 0.0)),
        }
        return _normalize_probabilities(mapped, ("yes", "no"))
    return {"yes": 0.0, "no": 0.0}


def _parse_systemone_score_probs(
    question: DecisionQuestion, entry: Mapping[str, Any]
) -> dict[str, float]:
    """Extracts level probabilities from a `/v1/systemone` score answer."""
    raw_probs = entry.get("probabilities")
    mapped: dict[str, Any] = {}
    if isinstance(raw_probs, Mapping):
        for idx, level in enumerate(question.options):
            if level in raw_probs:
                mapped[level] = raw_probs[level]
            elif str(idx) in raw_probs:
                mapped[level] = raw_probs[str(idx)]
            elif idx in raw_probs:
                mapped[level] = raw_probs[idx]
    elif isinstance(raw_probs, Sequence) and not isinstance(raw_probs, (str, bytes)):
        for idx, level in enumerate(question.options):
            if idx < len(raw_probs):
                mapped[level] = raw_probs[idx]
    return _normalize_probabilities(mapped, question.options)


def _parse_systemone_question_answer(
    question: DecisionQuestion,
    entry: Mapping[str, Any],
    envelope: Mapping[str, Any],
) -> DecisionAnswer:
    """Builds a `DecisionAnswer` for `question` from a `/v1/systemone` answer entry."""
    if question.kind is QuestionKind.BOOLEAN:
        probabilities = _parse_systemone_boolean_probs(entry)
    elif question.kind is QuestionKind.SCORE:
        probabilities = _parse_systemone_score_probs(question, entry)
    else:
        raw_probs = entry.get("probabilities")
        probs_map = raw_probs if isinstance(raw_probs, Mapping) else {}
        probabilities = _normalize_probabilities(probs_map, question.candidates())

    calibrated = (
        "confidence" in entry
        or "noul" in entry
        or bool(envelope.get("calibrated", True))
    )
    dist = DecisionDistribution(
        probabilities=probabilities,
        calibrated=calibrated,
        top_logit_margin=_probability_margin(probabilities),
    )
    score_val = _safe_optional_float(entry.get("score", entry.get("expected")))
    if (
        question.kind is QuestionKind.SCORE
        and score_val is not None
        and sum(probabilities.values()) <= 0.0
    ):
        return DecisionAnswer(
            question_id=question.id,
            distribution=dist,
            expected=score_val,
        )
    if question.candidates() and sum(probabilities.values()) <= 0.0:
        raise ValueError(
            f"returned no usable probabilities for question '{question.id}'"
        )
    return answer_from_distribution(question, dist)


def _single_candidate_answer(question: DecisionQuestion) -> DecisionAnswer:
    """Returns a deterministic `DecisionAnswer` for a `< 2` candidate choice."""
    cands = question.candidates()
    probs = {cands[0]: 1.0} if cands else {}
    return DecisionAnswer(
        question_id=question.id,
        distribution=DecisionDistribution(
            probabilities=probs,
            calibrated=True,
            top_logit_margin=_MAX_LOGIT_MARGIN if probs else 0.0,
        ),
    )


def _extract_systemone_answer_entry(
    answers_map: Mapping[str, Any],
    wire_id: str,
    question_id: str,
    *,
    allow_fallback_q: bool,
) -> Mapping[str, Any] | None:
    """Resolves a question's answer mapping from a systemone ``answers`` dictionary."""
    raw_entry = answers_map.get(wire_id)
    if not isinstance(raw_entry, Mapping) and wire_id != question_id:
        raw_entry = answers_map.get(question_id)
    if isinstance(raw_entry, Mapping):
        return raw_entry
    if allow_fallback_q:
        fallback_q = answers_map.get("q")
        if isinstance(fallback_q, Mapping):
            return fallback_q
    return None


def _serialize_gemini_input_parts(
    state_text: str, parts: Sequence[InputPart]
) -> list[dict[str, Any]]:
    """Serializes `state_text` and multimodal `parts` as Interactions `Content` JSON."""
    serialized: list[dict[str, Any]] = []
    if state_text:
        serialized.append({"type": "text", "text": state_text})
    for part in parts:
        if isinstance(part, TextInputPart):
            serialized.append({"type": "text", "text": part.text})
            continue
        entry: dict[str, Any] = {
            "type": part.modality,
            "mime_type": part.mime_type,
        }
        if part.uri is not None:
            entry["uri"] = part.uri
        elif part.data_b64 is not None:
            entry["data"] = part.data_b64
        if part.resolution is not None and part.modality in ("image", "video"):
            entry["resolution"] = part.resolution
        serialized.append(entry)
    return serialized


class JevDecisionAdapter(_HttpClientOwner):
    """HTTP backend for Jev and Gemini Decisions endpoints (native, ``/v1/systemone``, or ``/v1beta/decisions``).

    Sends a whole batch in one request. Supports `async with` to close the
    owned HTTP client on exit. ADC access tokens (``auth="adc"``) are cached
    per instance for 30 minutes.
    """

    capabilities: BackendCapabilities = BackendCapabilities(two_stage=False)

    def __init__(
        self,
        endpoint_url: str,
        *,
        wire_format: DecisionWireFormat | str = DecisionWireFormat.AUTO,
        model: str = "default",
        auth: AuthSpec = None,
        headers: Mapping[str, str] | None = None,
        client: httpx.AsyncClient | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        calibration: Calibration | Path | None = None,
    ) -> None:
        """Creates a Jev or Gemini Decisions HTTP backend.

        Args:
            endpoint_url: The native Jev endpoint, a ``/v1/systemone`` URL, or
                a ``/v1beta/decisions`` URL.
            wire_format: Request format; `AUTO` picks Gemini Decisions when
                the URL ends in ``/v1beta/decisions``, SystemOne when it ends
                in ``/v1/systemone``, and Jev otherwise.
            model: Model id sent on ``/v1/systemone`` or ``/v1beta/decisions``
                requests. The Vercel gateway's ``"default"`` maps to its
                ``"jev"`` model, and ``/v1beta/decisions`` ``"default"`` maps
                to `DEFAULT_GEMINI_DECISION_MODEL`.
            auth: ``"adc"``, a bearer token or API key, or a callable
                returning one.
            headers: Extra request headers.
            client: Caller-owned HTTP client; when omitted the backend owns
                one per event loop.
            timeout_seconds: Deadline for each request, and for fetching an
                ADC token with ``gcloud``.
            calibration: A `Calibration`, a profile file to load it from, or
                None for the bundled profile of ``<backend_kind>/<model>``.
        """
        self._endpoint_url = endpoint_url
        self._wire_format = DecisionWireFormat(wire_format).value
        if self._is_gemini_decisions():
            if model == "default":
                model = DEFAULT_GEMINI_DECISION_MODEL
            self.backend_kind = "gemini"
        else:
            if "ai-gateway.vercel.sh/typesafe" in endpoint_url.lower() and (
                model == "default"
            ):
                model = _DEFAULT_VERCEL_TYPESAFE_MODEL
            self.backend_kind = "jev"
        self.model_id = model
        self._supports_media = self._is_gemini_decisions()
        self.calibration = _resolve_calibration(
            calibration, backend_kind=self.backend_kind, model_id=model
        )
        self._auth = auth
        self._headers = dict(headers) if headers else None
        self._init_http_client(client, timeout_seconds)
        self._last_call_latency_ms: float | None = None

    @property
    def last_call_latency_ms(self) -> float | None:
        """Server-reported execution latency (in ms) from the last request, if any."""
        return self._last_call_latency_ms

    def _record_server_latency(self, data: Mapping[str, Any]) -> None:
        """Records server-reported `ms` or `model_ms` from `data` when present."""
        raw_ms = data.get("ms", data.get("model_ms"))
        val = _safe_nonneg_float(raw_ms) if raw_ms is not None else 0.0
        self._last_call_latency_ms = val if val > 0.0 else None

    @property
    def model(self) -> str:
        """The decision model identifier; the same as `model_id`."""
        return self.model_id

    def _is_systemone(self) -> bool:
        """Returns whether this backend uses the /v1/systemone wire format."""
        path = _url_path(self._endpoint_url)
        return self._wire_format == "systemone" or (
            self._wire_format == "auto" and path.endswith("/v1/systemone")
        )

    def _is_gemini_decisions(self) -> bool:
        """Returns whether this backend uses the Google Gemini Decisions API wire format."""
        path = _url_path(self._endpoint_url)
        return self._wire_format == DecisionWireFormat.GEMINI_DECISIONS.value or (
            self._wire_format == "auto" and path.endswith("/v1beta/decisions")
        )

    async def _build_headers(
        self, *, timeout_seconds: float | None = None
    ) -> dict[str, str]:
        """Constructs headers including Bearer or x-goog-api-key authentication."""
        headers = dict(self._headers or {})
        token = await self._resolve_auth_token(timeout_seconds=timeout_seconds)
        if not token:
            return headers
        lower_keys = {k.lower() for k in headers}
        if self._is_gemini_decisions() and self._auth != "adc":
            if "x-goog-api-key" not in lower_keys and "authorization" not in lower_keys:
                headers["x-goog-api-key"] = token
        elif "authorization" not in lower_keys:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def _check_media_support(self, batch: DecisionBatch) -> None:
        """Raises `DecisionModelError` if `batch` has media parts on an unsupported adapter."""
        if not self._supports_media and any(
            isinstance(part, MediaInputPart) for part in batch.input_parts
        ):
            raise DecisionModelError(
                f"Decision adapter {self.backend_kind!r} (model {self.model_id!r})"
                " does not support MediaInputPart inputs.",
            )

    def _check_safety_block(self, data: Mapping[str, Any]) -> None:
        """Raises `DecisionModelError` when the response carries a safety block reason."""
        feedback = data.get("promptFeedback")
        if not isinstance(feedback, Mapping):
            feedback = data.get("prompt_feedback")
        if not isinstance(feedback, Mapping):
            return
        reason = feedback.get("blockReason") or feedback.get("block_reason")
        if reason:
            raise self._backend_error(
                f"blocked by safety filter: {reason}",
                self._endpoint_url,
                ValueError(str(reason)),
            )

    def _build_systemone_input(
        self, batch: DecisionBatch, *, is_gemini: bool
    ) -> str | list[dict[str, Any]]:
        """Builds the `input` or `state` payload value for `/v1/systemone` or `/v1beta/decisions`."""
        state_text = _format_batch_state(batch)
        if not batch.input_parts:
            return state_text
        if not is_gemini:
            text_parts = [state_text] if state_text else []
            text_parts.extend(
                part.text
                for part in batch.input_parts
                if isinstance(part, TextInputPart) and part.text
            )
            return "\n".join(text_parts)
        return _serialize_gemini_input_parts(state_text, batch.input_parts)

    async def _answer_systemone(
        self,
        batch: DecisionBatch,
        *,
        timeout_seconds: float | None = None,
    ) -> tuple[DecisionAnswer, ...]:
        """Sends `batch` as one `/v1/systemone` or `/v1beta/decisions` request, short-circuiting 1-option choices."""
        is_gemini = self._is_gemini_decisions()
        wire_questions: dict[str, dict[str, Any]] = {}
        wire_id_by_index: dict[int, str] = {}
        for idx, q in enumerate(batch.questions):
            if q.kind is QuestionKind.CHOICE and len(q.candidates()) < 2:
                continue
            wire_id = f"q_{idx}" if is_gemini else q.id
            wire_id_by_index[idx] = wire_id
            wire_questions[wire_id] = _serialize_systemone_question(
                q, gemini_decisions=is_gemini
            )
        self._last_call_latency_ms = None
        data: Mapping[str, Any] = {}
        if wire_questions:
            effective_timeout = self._resolve_timeout(timeout_seconds)
            deadline = time.monotonic() + effective_timeout
            headers = await self._build_headers(timeout_seconds=effective_timeout)
            remaining = deadline - time.monotonic()
            if remaining <= 0.0:
                raise self._backend_error(
                    f"timed out after {effective_timeout:g} s",
                    self._endpoint_url,
                    asyncio.TimeoutError(),
                )
            context_key = "input" if is_gemini else "state"
            payload = {
                "model": self.model_id,
                context_key: self._build_systemone_input(batch, is_gemini=is_gemini),
                "questions": wire_questions,
            }
            data = await self._post(
                self._endpoint_url,
                payload,
                headers,
                timeout_seconds=remaining,
            )
            self._check_safety_block(data)
            self._record_server_latency(data)
        raw_answers = data.get("answers", {})
        answers_map = raw_answers if isinstance(raw_answers, Mapping) else {}
        allow_fallback_q = len(batch.questions) == 1
        results: list[DecisionAnswer] = []
        for idx, q in enumerate(batch.questions):
            if q.kind is QuestionKind.CHOICE and len(q.candidates()) < 2:
                results.append(_single_candidate_answer(q))
                continue
            entry = _extract_systemone_answer_entry(
                answers_map,
                wire_id_by_index[idx],
                q.id,
                allow_fallback_q=allow_fallback_q,
            )
            if entry is None:
                raise self._backend_error(
                    f"omitted answer for question '{q.id}'",
                    self._endpoint_url,
                    ValueError(f"missing answer for '{q.id}'"),
                )
            try:
                answer = _parse_systemone_question_answer(q, entry, data)
                results.append(_apply_calibration(q, answer, self.calibration))
            except (A2uiValidationError, ValueError) as exc:
                raise self._backend_error(
                    f"invalid answer for question '{q.id}': {exc}",
                    self._endpoint_url,
                    exc,
                ) from exc
        return tuple(results)

    async def _answer_native(
        self,
        batch: DecisionBatch,
        *,
        timeout_seconds: float | None = None,
    ) -> tuple[DecisionAnswer, ...]:
        """Sends `batch` as one native Jev request."""
        self._last_call_latency_ms = None
        extra_text = "\n".join(
            p.text for p in batch.input_parts if isinstance(p, TextInputPart) and p.text
        )
        shared_context: dict[str, Any] = (
            {"state": batch.state}
            if batch.state is not None
            else dict(batch.shared_context)
        )
        if extra_text:
            base_state = str(shared_context.get("state", ""))
            shared_context["state"] = f"{base_state}\n{extra_text}".strip()
        payload: dict[str, Any] = {
            "shared_context": shared_context,
            "questions": [_serialize_native_question(q) for q in batch.questions],
        }
        effective_timeout = self._resolve_timeout(timeout_seconds)
        deadline = time.monotonic() + effective_timeout
        headers = await self._build_headers(timeout_seconds=effective_timeout)
        remaining = deadline - time.monotonic()
        if remaining <= 0.0:
            raise self._backend_error(
                f"timed out after {effective_timeout:g} s",
                self._endpoint_url,
                asyncio.TimeoutError(),
            )
        data = await self._post(
            self._endpoint_url,
            payload,
            headers,
            timeout_seconds=remaining,
        )
        self._record_server_latency(data)
        raw_answers = data.get("answers", data.get("questions", ()))
        results: list[DecisionAnswer] = []
        for idx, q in enumerate(batch.questions):
            entry = _extract_native_answer_entry(raw_answers, q.id, idx)
            if entry is None:
                raise self._backend_error(
                    f"omitted answer for question '{q.id}'",
                    self._endpoint_url,
                    ValueError(f"missing answer for '{q.id}'"),
                )
            try:
                results.append(
                    _apply_calibration(
                        q,
                        _parse_native_question_answer(q, entry, data),
                        self.calibration,
                    )
                )
            except (A2uiValidationError, ValueError) as exc:
                raise self._backend_error(
                    f"invalid answer for question '{q.id}': {exc}",
                    self._endpoint_url,
                    exc,
                ) from exc
        return tuple(results)

    async def answer(
        self,
        batch: DecisionBatch,
        *,
        timeout_seconds: float | None = None,
    ) -> tuple[DecisionAnswer, ...]:
        """Sends `batch` as one request in the configured wire format.

        Raises:
            DecisionModelError: On unsupported media, a timeout, transport,
                safety block, or HTTP error.
        """
        self._check_media_support(batch)
        if not batch.questions:
            return ()
        if self._is_systemone() or self._is_gemini_decisions():
            return await self._answer_systemone(batch, timeout_seconds=timeout_seconds)
        return await self._answer_native(batch, timeout_seconds=timeout_seconds)

    async def __call__(self, batch: DecisionBatch) -> tuple[DecisionAnswer, ...]:
        return await self.answer(batch)


class GeminiDecisionAdapter(JevDecisionAdapter):
    """Callable DecisionModel adapter targeting Google Gemini /v1beta/decisions."""

    def __init__(
        self,
        endpoint_url: str = _DEFAULT_GEMINI_DECISIONS_URL,
        *,
        model: str = DEFAULT_GEMINI_DECISION_MODEL,
        **kwargs: Any,
    ) -> None:
        kwargs.setdefault("wire_format", DecisionWireFormat.GEMINI_DECISIONS)
        super().__init__(endpoint_url, model=model, **kwargs)


class StepZeroLogprobAdapter(_HttpClientOwner):
    """OpenAI-compatible step-0 top-logprob decision backend.

    Scores each question with its own one-token completion, sharing a prompt
    prefix so servers with prefix caching reuse it. Because each question
    costs a request, `capabilities.two_stage` is True. Supports `async with`
    to close the owned HTTP client on exit.
    """

    capabilities: BackendCapabilities = BackendCapabilities(two_stage=True)

    def __init__(
        self,
        endpoint_url: str,
        model: str,
        *,
        max_logprobs: int = 20,
        auth: AuthSpec = None,
        client: httpx.AsyncClient | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        calibration: Calibration | Path | None = None,
    ) -> None:
        """Creates a step-0 backend.

        Args:
            endpoint_url: A ``/v1/completions`` or ``/chat/completions`` URL.
            model: The model id sent on every request.
            max_logprobs: Most top logprobs requested per completion, 1 to 20.
            auth: ``"adc"``, a bearer token, or a callable returning one.
            client: Caller-owned HTTP client; when omitted the backend owns
                one per event loop.
            timeout_seconds: Deadline for each request, and for fetching an
                ADC token with ``gcloud``.
            calibration: A `Calibration`, a profile file to load it from, or
                None for the bundled profile of ``step0/<model>``.

        Raises:
            ValueError: If `max_logprobs` is outside [1, 20].
        """
        if not (1 <= max_logprobs <= 20):
            raise ValueError(f"max_logprobs must be in [1, 20], got {max_logprobs}")
        self._endpoint_url = endpoint_url
        self.backend_kind = "step0"
        self.model_id = model
        self.calibration = _resolve_calibration(
            calibration, backend_kind=self.backend_kind, model_id=model
        )
        self._max_logprobs = int(max_logprobs)
        self._auth = auth
        self._init_http_client(client, timeout_seconds)

    async def _build_headers(
        self, *, timeout_seconds: float | None = None
    ) -> dict[str, str] | None:
        """Builds optional Bearer authorization headers."""
        token = await self._resolve_auth_token(timeout_seconds=timeout_seconds)
        return {"Authorization": f"Bearer {token}"} if token else None

    def _completion_payload(self, prompt: str, num_logprobs: int) -> dict[str, Any]:
        """Builds a one-token completion request for the configured endpoint."""
        endpoint_path = _url_path(self._endpoint_url).lower()
        if not endpoint_path.endswith("/chat/completions"):
            return {
                "model": self.model_id,
                "prompt": prompt,
                "max_tokens": 1,
                "temperature": 0.0,
                "logprobs": num_logprobs,
            }
        return {
            "model": self.model_id,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Reply with ONLY the single uppercase letter (A-J)"
                        " of the best candidate."
                    ),
                },
                {"role": "user", "content": prompt},
            ],
            "max_tokens": 1,
            "temperature": 0.0,
            "logprobs": True,
            "top_logprobs": num_logprobs,
        }

    async def _score_question(
        self,
        question: DecisionQuestion,
        shared_context: Mapping[str, Any],
        headers: dict[str, str] | None,
        *,
        state_text: str | None = None,
        timeout_seconds: float | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> DecisionAnswer:
        """Scores one question from step-0 logprobs over ``A``-``J`` labels."""
        candidates = question.candidates()
        temperature = self.calibration.temperature
        calibrated = temperature != 1.0
        if not candidates:
            empty = DecisionDistribution(
                probabilities={}, calibrated=calibrated, top_logit_margin=0.0
            )
            return answer_from_distribution(question, empty)
        shared_prefix = (
            f"Shared state: {state_text}"
            if state_text is not None
            else f"Shared context: {dict(shared_context)}"
        )
        prompt = _format_step_zero_prompt(
            question,
            _question_context(question, shared_context),
            shared_prefix=shared_prefix,
        )
        num_logprobs = min(max(len(candidates), 5), self._max_logprobs)
        data = await self._post(
            self._endpoint_url,
            self._completion_payload(prompt, num_logprobs),
            headers,
            timeout_seconds=timeout_seconds,
            client=client,
        )
        top_logprobs = _extract_top_logprobs(data)
        if top_logprobs is None:
            raise self._backend_error(
                "returned no logprobs in completion response",
                self._endpoint_url,
                ValueError("missing logprobs"),
            )
        matched = _match_step_zero_logprobs(candidates, top_logprobs)
        if not matched:
            raise self._backend_error(
                "returned no candidate logprobs in completion response",
                self._endpoint_url,
                ValueError("no candidate logprobs matched"),
            )
        probabilities, top_logit_margin = _softmax_with_margin(
            matched, candidates, temperature=temperature
        )
        dist = DecisionDistribution(
            probabilities=probabilities,
            calibrated=calibrated,
            top_logit_margin=top_logit_margin,
        )
        return answer_from_distribution(question, dist)

    async def answer(
        self,
        batch: DecisionBatch,
        *,
        timeout_seconds: float | None = None,
    ) -> tuple[DecisionAnswer, ...]:
        """Scores every question concurrently with a shared prompt prefix.

        Raises:
            A2uiValidationError: If a question has more than ten candidates.
            DecisionModelError: On unsupported media, a timeout, transport,
                or HTTP error.
        """
        if any(isinstance(part, MediaInputPart) for part in batch.input_parts):
            raise DecisionModelError(
                f"Decision backend {self.backend_kind!r} (model {self.model_id!r})"
                " does not support MediaInputPart inputs.",
            )
        if not batch.questions:
            return ()
        for question in batch.questions:
            _validate_step_zero_candidates(question.candidates())
        effective_timeout = self._resolve_timeout(timeout_seconds)
        deadline = time.monotonic() + effective_timeout
        headers = await self._build_headers(timeout_seconds=effective_timeout)
        extra_text = "\n".join(
            p.text for p in batch.input_parts if isinstance(p, TextInputPart) and p.text
        )
        state_text = batch.state
        if extra_text:
            base = state_text or ""
            state_text = f"{base}\n{extra_text}".strip()
        semaphore = asyncio.Semaphore(_STEP_ZERO_MAX_CONCURRENCY)

        async def _run_batch(
            batch_client: httpx.AsyncClient | None,
        ) -> tuple[DecisionAnswer, ...]:
            async def _bounded_score(question: DecisionQuestion) -> DecisionAnswer:
                async with semaphore:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0.0:
                        raise self._backend_error(
                            f"timed out after {effective_timeout:g} s",
                            self._endpoint_url,
                            asyncio.TimeoutError(),
                        )
                    return await self._score_question(
                        question,
                        batch.shared_context,
                        headers,
                        state_text=state_text,
                        timeout_seconds=remaining,
                        client=batch_client,
                    )

            tasks = [asyncio.create_task(_bounded_score(q)) for q in batch.questions]
            try:
                return tuple(await asyncio.gather(*tasks))
            except BaseException:
                for task in tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                raise

        if self._client is not None:
            return await _run_batch(self._client)
        async with httpx.AsyncClient(timeout=effective_timeout) as batch_client:
            return await _run_batch(batch_client)

    async def __call__(self, batch: DecisionBatch) -> tuple[DecisionAnswer, ...]:
        return await self.answer(batch)


@dataclass(frozen=True)
class _BackendSettings:
    """Resolved arguments and environment for `create_decision_backend`."""

    kind: str
    url: str | None
    model: str | None
    auth: AuthSpec
    vendor_key: str | None
    calibration: Calibration | Path | None
    timeout_seconds: float


def _require_url(kind: str, url: str | None) -> str:
    """Returns `url`, or raises a ValueError naming the backend that needs it."""
    if not url:
        raise ValueError(
            f"{kind} backend requires an endpoint URL (pass endpoint_url or set"
            " A2UI_DECISION_URL)"
        )
    return url


def _default_jev_url_and_model(vendor_key: str | None) -> tuple[str | None, str]:
    """Resolves the hosted `/v1/systemone` URL and pinned model for a vendor key.

    Keys starting with ``vcp_`` select the Vercel gateway; other keys select
    TypeSafe with `DEFAULT_TYPESAFE_MODEL`. ``JEV_MODEL`` overrides the model.
    """
    jev_model = os.environ.get("JEV_MODEL")
    token = vendor_key.strip() if vendor_key else ""
    if not token or token == "adc":
        return None, jev_model or "default"
    if token.startswith("vcp_"):
        return (
            _DEFAULT_VERCEL_TYPESAFE_SYSTEMONE_URL,
            jev_model or _DEFAULT_VERCEL_TYPESAFE_MODEL,
        )
    return _DEFAULT_TYPESAFE_SYSTEMONE_URL, jev_model or DEFAULT_TYPESAFE_MODEL


_JEV_VENDOR_HOSTS = frozenset({"api.typesafe.ai", "ai-gateway.vercel.sh"})
_GEMINI_VENDOR_HOSTS = frozenset({"generativelanguage.googleapis.com"})


def _url_path(url: str) -> str:
    """Returns `url`'s path without trailing slashes, or `""` on malformed URLs."""
    try:
        return urllib.parse.urlsplit(url).path.rstrip("/")
    except ValueError:
        return ""


def _url_host_matches(url: str, hosts: frozenset[str]) -> bool:
    """Returns whether `url`'s lowercase hostname is in `hosts`."""
    try:
        host = urllib.parse.urlsplit(url).hostname
    except ValueError:
        return False
    return bool(host and host.lower() in hosts)


def _create_jev_backend(settings: _BackendSettings) -> JevDecisionAdapter:
    """Creates a `JevDecisionAdapter` configured for Jev, SystemOne, or Gemini Decisions."""
    use_hosted_default = settings.url is None and settings.auth is None
    default_url, default_model = (
        _default_jev_url_and_model(settings.vendor_key)
        if use_hosted_default
        else (None, DEFAULT_TYPESAFE_MODEL)
    )
    endpoint = _require_url(settings.kind, settings.url or default_url)
    effective_auth = settings.auth
    if (
        effective_auth is None
        and settings.vendor_key
        and _url_host_matches(endpoint, _JEV_VENDOR_HOSTS)
    ):
        effective_auth = settings.vendor_key
    if _url_path(endpoint).endswith("/v1beta/decisions"):
        return JevDecisionAdapter(
            endpoint,
            wire_format=DecisionWireFormat.GEMINI_DECISIONS,
            model=settings.model or DEFAULT_GEMINI_DECISION_MODEL,
            auth=effective_auth,
            timeout_seconds=settings.timeout_seconds,
            calibration=settings.calibration,
        )
    systemone = settings.kind == "systemone" or (
        _url_path(endpoint).endswith("/v1/systemone")
    )
    return JevDecisionAdapter(
        endpoint,
        wire_format=(
            DecisionWireFormat.SYSTEMONE if systemone else DecisionWireFormat.JEV
        ),
        model=settings.model or (default_model if systemone else "default"),
        auth=effective_auth,
        timeout_seconds=settings.timeout_seconds,
        calibration=settings.calibration,
    )


def _create_gemini_backend(settings: _BackendSettings) -> GeminiDecisionAdapter:
    """Creates a `GeminiDecisionAdapter` configured for the Gemini Decisions API."""
    use_hosted_default = (
        settings.url is None and settings.auth is None and bool(settings.vendor_key)
    )
    default_url = _DEFAULT_GEMINI_DECISIONS_URL if use_hosted_default else None
    default_model = (
        os.environ.get("GEMINI_DECISION_MODEL") or DEFAULT_GEMINI_DECISION_MODEL
    )
    endpoint = _require_url(settings.kind, settings.url or default_url)
    effective_auth = settings.auth
    if (
        effective_auth is None
        and settings.vendor_key
        and _url_host_matches(endpoint, _GEMINI_VENDOR_HOSTS)
    ):
        effective_auth = settings.vendor_key
    return GeminiDecisionAdapter(
        endpoint,
        model=settings.model or default_model,
        auth=effective_auth,
        timeout_seconds=settings.timeout_seconds,
        calibration=settings.calibration,
    )


def _create_step_zero_backend(settings: _BackendSettings) -> StepZeroLogprobAdapter:
    """Creates a `StepZeroLogprobAdapter` from resolved backend settings."""
    endpoint = _require_url("step0", settings.url)
    return StepZeroLogprobAdapter(
        endpoint,
        model=settings.model or "default",
        auth=settings.auth,
        timeout_seconds=settings.timeout_seconds,
        calibration=settings.calibration,
    )


def _create_mock_backend(settings: _BackendSettings) -> MockDecisionModel:
    """Creates a default `MockDecisionModel`."""
    del settings  # The mock takes no configuration from the factory.
    return MockDecisionModel()


_BACKEND_BUILDERS: dict[str, Callable[[_BackendSettings], DecisionModel]] = {
    "systemone": _create_jev_backend,
    "jev": _create_jev_backend,
    "gemini": _create_gemini_backend,
    "step0": _create_step_zero_backend,
    "mock": _create_mock_backend,
}


def _backend_choices() -> str:
    """Returns a comma-separated string of supported backend kind names."""
    return ", ".join(f"'{k}'" for k in _BACKEND_BUILDERS)


def create_decision_model(
    kind: str | None = None,
    *,
    endpoint_url: str | None = None,
    model: str | None = None,
    auth: AuthSpec = None,
    calibration: Calibration | Path | None = None,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> DecisionModel:
    """Creates a `DecisionModel` adapter from explicit arguments or the environment.

    There is no default backend: the kind must be passed or set in
    ``A2UI_DECISION_BACKEND``. The mock backend is used only when asked for.

    Args:
        kind: Backend kind ('systemone', 'jev', 'gemini', 'step0', or 'mock').
            When omitted, read from ``A2UI_DECISION_BACKEND``.
        endpoint_url: Endpoint for the HTTP adapters.
        model: Model identifier for remote adapters.
        auth: ``"adc"``, a bearer token or API key, or a callable returning one.
        calibration: A `Calibration`, a profile file, or None for the bundled
            profile of the adapter's kind and model.
        timeout_seconds: Deadline for each adapter request.

    Environment variables:
        A2UI_DECISION_BACKEND: 'systemone', 'jev', 'gemini', 'step0', or 'mock'.
        A2UI_DECISION_URL: Endpoint URL for HTTP adapters.
        A2UI_DECISION_MODEL: Model identifier for remote adapters.
        A2UI_DECISION_AUTH: 'adc' or a bearer token / API key.
        JEV_API_KEY / TYPESAFE_API_KEY: API key for hosted Jev
            (``/v1/systemone``); selects the hosted URL and pinned model.
        JEV_MODEL: Overrides the hosted Jev model id.
        GEMINI_API_KEY / GOOGLE_API_KEY: API key for the Google Gemini
            Decisions API (``/v1beta/decisions``); selects the public URL and
            pinned `DEFAULT_GEMINI_DECISION_MODEL`.
        GEMINI_DECISION_MODEL: Overrides the Gemini Decisions model id.

    Raises:
        ValueError: If no kind is configured, the kind is unknown, or the
            adapter needs a URL that is missing.
    """
    raw_kind = kind or os.environ.get("A2UI_DECISION_BACKEND")
    normalized = _normalize_backend_kind(raw_kind)
    if normalized is None:
        raise ValueError(
            "No decision backend is configured. Pass kind to"
            " create_decision_model or set A2UI_DECISION_BACKEND to one of"
            f" {_backend_choices()}."
        )
    builder = _BACKEND_BUILDERS.get(normalized)
    if builder is None:
        raise ValueError(
            f"Unknown decision backend type '{raw_kind}'. Choose from:"
            f" {_backend_choices()}."
        )
    if normalized == "gemini":
        vendor_key = os.environ.get("GEMINI_API_KEY") or os.environ.get(
            "GOOGLE_API_KEY"
        )
    elif normalized in (
        "jev",
        "systemone",
    ):
        vendor_key = os.environ.get("JEV_API_KEY") or os.environ.get("TYPESAFE_API_KEY")
    else:
        vendor_key = None
    env_kind = _normalize_backend_kind(os.environ.get("A2UI_DECISION_BACKEND"))
    same_family = env_kind in ("jev", "systemone") and normalized in (
        "jev",
        "systemone",
    )
    allow_generic_env = kind is None or env_kind == normalized or same_family
    settings = _BackendSettings(
        kind=normalized,
        url=endpoint_url
        or (os.environ.get("A2UI_DECISION_URL") if allow_generic_env else None),
        model=model
        or (os.environ.get("A2UI_DECISION_MODEL") if allow_generic_env else None),
        auth=(
            auth
            or (
                (
                    os.environ.get("A2UI_DECISION_AUTH")
                    or os.environ.get("A2UI_DECISION_TOKEN")
                )
                if allow_generic_env
                else None
            )
        ),
        vendor_key=vendor_key,
        calibration=calibration,
        timeout_seconds=timeout_seconds,
    )
    return builder(settings)


create_playground_model = create_decision_model


def _normalize_backend_kind(raw_kind: str | None) -> str | None:
    """Lower-cases a backend kind given as a string or enum; None stays None."""
    if not raw_kind:
        return None
    return str(getattr(raw_kind, "value", raw_kind)).strip().lower() or None


__all__ = [
    "DEFAULT_GEMINI_DECISION_MODEL",
    "DEFAULT_TIMEOUT_SECONDS",
    "DEFAULT_TYPESAFE_MODEL",
    "AuthSpec",
    "BackendCapabilities",
    "Calibration",
    "DecisionWireFormat",
    "GeminiDecisionAdapter",
    "JevDecisionAdapter",
    "MockDecisionModel",
    "StepZeroLogprobAdapter",
    "answer_from_distribution",
    "create_decision_model",
    "create_playground_model",
    "sanitize_error_text",
    "sanitize_url",
]
