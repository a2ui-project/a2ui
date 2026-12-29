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

"""Decision-gated prose-to-surface upgrader for A2UI v1.0."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Collection, Mapping, Sequence
from datetime import date, datetime
import math
import re
import time
from typing import Any, Literal
import unicodedata
import uuid

from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.core.schema import AgentToRendererMessage
from a2ui.inference_formats import to_message_models
from a2ui.utils import RendererState, validate_payload

from .. import (
    DecisionBatch,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    ExpressSurfaceSpec,
    PointerSummary,
    QuestionKind,
)
from .._internal import (
    _compose_secret_filter,
    _require_v1_0_catalogs,
    _validate_unit_interval,
)
from .._warnings import experimental
from ..binder._express import ExpressSurfaceTemplate
from ..binder._targets import SurfaceTemplate
from ..payload_inspector import _redact_payload
from ..runtime import _invoke_decision_model
from .extractors import FieldExtractor
from .models import (
    ExtractedField,
    ExtractionResult,
    ExtractionThresholds,
    FieldExtractionError,
    FieldType,
    ProseTemplateSpec,
    ProseUpgradeResult,
    TypedFieldSpec,
)

DEFAULT_GATE_THRESHOLD = 0.5
DEFAULT_MIN_TEMPLATE_CONFIDENCE = 0.65
_PROBE_SURFACE_ID = "prose_surface_template_probe"


_NUMBER_TOKEN_RE = re.compile(
    r"(?<![\w.,-])(?:-(?=\d|\.\d))?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)(?!\w|\.\d|,\d|-\d|:\d)"
)
_NEGATION_WORDS = frozenset({
    "not",
    "never",
    "neither",
    "nor",
    "nothing",
    "without",
    "cannot",
    "isn't",
    "aren't",
    "wasn't",
    "weren't",
    "didn't",
    "doesn't",
    "don't",
    "can't",
    "won't",
    "hasn't",
    "haven't",
    "hadn't",
    "shouldn't",
    "wouldn't",
    "couldn't",
})
_CLAUSE_SPLIT_RE = re.compile(r"[,;.!]")
_WORD_TOKEN_RE = re.compile(r"[A-Za-z]+(?:['\u2019]t)?|\d+")
_DURATION_JOINER_RE = re.compile(r"^(?:\s*,\s*|\s+and\s+|\s+)$", re.IGNORECASE)
_DISTANCE_CUE_RE = re.compile(
    r"\b(?:walk|walked|walking|drive|drove|driving|run|ran|running|distance|"
    r"north|south|east|west|away|tall|high|wide|long|deep|elevation|altitude|"
    r"meters?|metres?)\b",
    re.IGNORECASE,
)
_ISO_DURATION_TOTAL_RE = re.compile(
    r"^P"
    r"(?:(\d+(?:\.\d+)?)W)?"
    r"(?:(\d+(?:\.\d+)?)D)?"
    r"(?:T"
    r"(?:(\d+(?:\.\d+)?)H)?"
    r"(?:(\d+(?:\.\d+)?)M)?"
    r"(?:(\d+(?:\.\d+)?)S)?"
    r")?$",
    re.IGNORECASE,
)
_SPAN_DURATION_TOKEN_RE = re.compile(
    r"(?<!\w)(\d+(?:\.\d+)?)"
    r"(?:"
    r"\s*(weeks?|wks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)"
    r"|([wdhms])"
    r")(?!\w)",
    re.IGNORECASE,
)
_UNIT_TO_SECONDS = {
    "w": 604800.0,
    "wk": 604800.0,
    "wks": 604800.0,
    "week": 604800.0,
    "weeks": 604800.0,
    "d": 86400.0,
    "day": 86400.0,
    "days": 86400.0,
    "h": 3600.0,
    "hr": 3600.0,
    "hrs": 3600.0,
    "hour": 3600.0,
    "hours": 3600.0,
    "m": 60.0,
    "min": 60.0,
    "mins": 60.0,
    "minute": 60.0,
    "minutes": 60.0,
    "s": 1.0,
    "sec": 1.0,
    "secs": 1.0,
    "second": 1.0,
    "seconds": 1.0,
}


def _has_preceding_negation(
    prefix: str,
    *,
    matched_text: str = "",
    window: int = 3,
) -> bool:
    """Returns whether the same-clause token window before a match negates it."""
    clause = _CLAUSE_SPLIT_RE.split(prefix)[-1]
    tokens = [
        tok.replace("\u2019", "'").lower() for tok in _WORD_TOKEN_RE.findall(clause)
    ][-window:]
    if not tokens:
        return False
    if any(tok in _NEGATION_WORDS for tok in tokens):
        return True
    for i in range(len(tokens) - 1):
        if tokens[i] == "no" and tokens[i + 1] == "longer":
            return True
    if tokens[-1] == "no":
        # Treat "Invoice No 4471" / "Order No A4471" / "Order No #12" as a
        # number/code label rather than negation.
        stripped = matched_text.lstrip()
        if stripped and (stripped[0] == "#" or any(ch.isdigit() for ch in stripped)):
            return False
        return True
    return False


_BOOL_TRUE_RE = re.compile(
    r"\b(?:yes|true|enabled|active|confirmed|approved|available|paid|"
    r"completed|verified)\b",
    re.IGNORECASE,
)
_BOOL_EXPLICIT_FALSE_RE = re.compile(
    r"\b(?:false|disabled|inactive|denied|rejected|unavailable|unpaid|"
    r"canceled|cancelled|unconfirmed|unverified|failed)\b",
    re.IGNORECASE,
)
_BOOL_FALSE_RE = re.compile(
    r"\b(?:no|false|disabled|inactive|denied|rejected|unavailable|unpaid|"
    r"canceled|cancelled|unconfirmed|unverified|failed|not|none|never|cannot|"
    r"neither|nor|nothing|"
    r"(?:isn|aren|wasn|weren|didn|doesn|don|can|won|hasn|haven|hadn|"
    r"shouldn|wouldn|couldn)['\u2019]t)\b",
    re.IGNORECASE,
)
_BOOL_KV_OR_STANDALONE_NO_RE = re.compile(
    r"(?:^|[:?]\s*)\b(?:no|none|never)\b(?:\s*[.!?]?\s*$)",
    re.IGNORECASE,
)
_ISO_DATE_RE = re.compile(r"(?<!\w)(\d{4}-\d{2}-\d{2})(?:(?=[Tt]\d{2}:\d{2})|(?!\w))")
_SLASH_DATE_RE = re.compile(r"(?<!\w)(\d{1,2})/(\d{1,2})/(\d{4})(?!\w)")
_MONTH_NAMES = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}
_NAMED_DATE_RE = re.compile(
    r"\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b"
    r"|\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9}),?\s+(\d{4})\b"
)
_TIME_TOKEN_RE = re.compile(
    r"(?:(?<![\w+-])|(?<=\d{4}-\d{2}-\d{2}[Tt]))"
    r"(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?"
    r"(?:(?=[Zz](?!\w)|[+-]\d{2}:?\d{2})|(?!\w))"
)


def _normalize_text(text: str) -> str:
    """Normalizes `text` with NFKC and collapsed single spaces."""
    return " ".join(unicodedata.normalize("NFKC", text).split())


def _token_boundary_search(
    haystack: str, needle: str, *, ignore_case: bool = False
) -> re.Match[str] | None:
    """Searches `haystack` for `needle` bounded by non-word/non-hyphen characters."""
    if not needle:
        return None
    prefix = r"(?<![\w-])" if re.match(r"\w", needle[0]) else ""
    suffix = r"(?![\w-])" if re.match(r"\w", needle[-1]) else ""
    flags = re.IGNORECASE if ignore_case else 0
    return re.search(f"{prefix}{re.escape(needle)}{suffix}", haystack, flags)


def _extract_dates_from_span(span: str) -> set[date]:
    """Parses ISO, slash, and named-month dates appearing in `span`."""
    found: set[date] = set()
    for match in _ISO_DATE_RE.finditer(span):
        try:
            found.add(date.fromisoformat(match.group(1)))
        except ValueError:
            pass
    for match in _SLASH_DATE_RE.finditer(span):
        first, second, y = int(match.group(1)), int(match.group(2)), int(match.group(3))
        if first > 12:
            # Unambiguous DD/MM/YYYY format.
            m, d = second, first
        else:
            m, d = first, second
        try:
            found.add(date(y, m, d))
        except ValueError:
            pass
    for match in _NAMED_DATE_RE.finditer(span):
        if match.group(1):
            mon = _MONTH_NAMES.get(match.group(1).lower())
            day_i, year_i = int(match.group(2)), int(match.group(3))
        else:
            mon = _MONTH_NAMES.get(match.group(5).lower())
            day_i, year_i = int(match.group(4)), int(match.group(6))
        if mon is not None:
            try:
                found.add(date(year_i, mon, day_i))
            except ValueError:
                pass
    return found


def _date_matches_span(value: str, norm_span: str) -> bool:
    """Returns whether ISO date `value` is grounded in `norm_span`."""
    val_norm = _normalize_text(value)
    try:
        target = date.fromisoformat(val_norm)
    except ValueError:
        return False
    if _token_boundary_search(norm_span, val_norm, ignore_case=True) is not None:
        return True
    return target in _extract_dates_from_span(norm_span)


def _parse_time_match(match: re.Match[str]) -> tuple[int, int, int | None] | None:
    """Parses and validates a `_TIME_TOKEN_RE` match into `(hour, minute, second)`."""
    h = int(match.group(1))
    m = int(match.group(2))
    s = int(match.group(3)) if match.group(3) is not None else None
    ampm = (match.group(4) or "").lower()
    if ampm:
        if not (1 <= h <= 12):
            return None
        if ampm == "pm" and h < 12:
            h += 12
        elif ampm == "am" and h == 12:
            h = 0
    elif not (0 <= h <= 23):
        return None
    if not (0 <= m <= 59):
        return None
    if s is not None and not (0 <= s <= 59):
        return None
    return (h, m, s)


def _time_matches_span(
    value: str,
    norm_span: str,
    *,
    norm_prose: str | None = None,
    span_bounds: tuple[int, int] | None = None,
) -> bool:
    """Returns whether time `value` matches a validated time token overlapping `norm_span`."""
    val_norm = _normalize_text(value)
    val_match = _TIME_TOKEN_RE.fullmatch(val_norm)
    if val_match is None:
        return False
    target = _parse_time_match(val_match)
    if target is None:
        return False
    target_h, target_m, target_s = target
    if norm_prose is not None and span_bounds is not None:
        start, end = span_bounds
        candidates = [
            match
            for match in _TIME_TOKEN_RE.finditer(norm_prose)
            if match.start() < end and match.end() > start
        ]
    else:
        candidates = list(_TIME_TOKEN_RE.finditer(norm_span))
    for match in candidates:
        parsed = _parse_time_match(match)
        if parsed is None:
            continue
        h, m, s = parsed
        if (h, m) != (target_h, target_m):
            continue
        if target_s is not None and s is not None:
            if s == target_s:
                return True
        elif target_s is not None:
            if target_s == 0:
                return True
        elif s is not None:
            if s == 0:
                return True
        else:
            return True
    return False


def _datetime_matches_span(
    value: str,
    norm_span: str,
    *,
    norm_prose: str | None = None,
    span_bounds: tuple[int, int] | None = None,
) -> bool:
    """Returns whether ISO datetime `value` is grounded in `norm_span`."""
    val_norm = _normalize_text(value)
    try:
        dt = datetime.fromisoformat(
            val_norm.replace("Z", "+00:00").replace("z", "+00:00")
        )
    except ValueError:
        return False
    if dt.date() not in _extract_dates_from_span(norm_span):
        return False
    if norm_prose is not None and span_bounds is not None:
        start, end = span_bounds
        clause_start = 0
        for punct in _CLAUSE_SPLIT_RE.finditer(norm_prose, 0, start):
            clause_start = punct.end()
        next_punct = _CLAUSE_SPLIT_RE.search(norm_prose, end)
        clause_end = next_punct.start() if next_punct is not None else len(norm_prose)
        clause_text = norm_prose[clause_start:clause_end]
        has_context_time = _TIME_TOKEN_RE.search(clause_text) is not None
    else:
        has_context_time = _TIME_TOKEN_RE.search(norm_span) is not None
    if has_context_time or dt.hour != 0 or dt.minute != 0 or dt.second != 0:
        return _time_matches_span(
            f"{dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}",
            norm_span,
            norm_prose=norm_prose,
            span_bounds=span_bounds,
        )
    return True


def _duration_matches_span(value: str, norm_span: str) -> bool:
    """Returns whether duration `value` is grounded in `norm_span`."""
    val_norm = _normalize_text(value)
    iso = _ISO_DURATION_TOTAL_RE.match(val_norm)
    is_duration_shaped = (iso is not None and any(iso.groups())) or (
        _SPAN_DURATION_TOKEN_RE.fullmatch(val_norm) is not None
    )
    if (
        is_duration_shaped
        and _token_boundary_search(norm_span, val_norm, ignore_case=True) is not None
    ):
        return True
    if iso is None or not any(iso.groups()):
        return False
    iso_seconds = (
        float(iso.group(1) or 0.0) * 604800.0
        + float(iso.group(2) or 0.0) * 86400.0
        + float(iso.group(3) or 0.0) * 3600.0
        + float(iso.group(4) or 0.0) * 60.0
        + float(iso.group(5) or 0.0)
    )
    has_distance_cue = _DISTANCE_CUE_RE.search(norm_span) is not None
    span_tokens = [
        m
        for m in _SPAN_DURATION_TOKEN_RE.finditer(norm_span)
        if not (
            has_distance_cue and m.group(3) is not None and m.group(3).lower() == "m"
        )
    ]
    if not span_tokens:
        return False
    # Group only contiguous compound duration phrases (e.g. "2 hours 30 minutes",
    # "1h 30m", "2 days, 4 hours", "1 hour and 30 minutes"), never summing
    # disjoint tokens across alternatives or separate items.
    groups: list[list[re.Match[str]]] = [[span_tokens[0]]]
    for match in span_tokens[1:]:
        prev = groups[-1][-1]
        gap = norm_span[prev.end() : match.start()]
        if _DURATION_JOINER_RE.match(gap):
            groups[-1].append(match)
        else:
            groups.append([match])
    for group in groups:
        phrase_seconds = sum(
            float(m.group(1)) * _UNIT_TO_SECONDS[(m.group(2) or m.group(3)).lower()]
            for m in group
        )
        if math.isclose(iso_seconds, phrase_seconds, rel_tol=1e-6, abs_tol=1e-6):
            return True
    return False


def _text_grounded_without_negation(
    norm_prose: str, norm_span: str, norm_val: str
) -> bool:
    """Matches `norm_val` in `norm_span` case-sensitively with token boundaries and negation check."""
    if not norm_val:
        return False
    span_match = _token_boundary_search(norm_span, norm_val)
    if span_match is None:
        return False
    if _has_preceding_negation(
        norm_span[: span_match.start()], matched_text=norm_val, window=1
    ):
        return False
    prose_span_match = _token_boundary_search(norm_prose, norm_span)
    if prose_span_match is None:
        return False
    val_start_in_prose = prose_span_match.start() + span_match.start()
    if _has_preceding_negation(
        norm_prose[:val_start_in_prose], matched_text=norm_val, window=1
    ):
        return False
    return True


def _boolean_false_grounded(norm_span: str) -> bool:
    """Returns whether `norm_span` explicitly supports `False` without double negation."""
    for match in _BOOL_EXPLICIT_FALSE_RE.finditer(norm_span):
        if not _has_preceding_negation(
            norm_span[: match.start()], matched_text=match.group(0), window=3
        ):
            return True
    if _BOOL_KV_OR_STANDALONE_NO_RE.search(norm_span) is not None:
        return True
    for true_match in _BOOL_TRUE_RE.finditer(norm_span):
        if _has_preceding_negation(
            norm_span[: true_match.start()], matched_text=true_match.group(0), window=3
        ):
            return True
    return False


def _is_grounded_in_prose(
    prose: str,
    span: str | None,
    *,
    field_type: FieldType,
    value: Any,
) -> bool:
    """Returns whether `span` appears in `prose` on token boundaries and supports `value`."""
    if not span or not span.strip():
        return False
    norm_span = _normalize_text(span)
    norm_prose = _normalize_text(prose)
    prose_span_match = _token_boundary_search(norm_prose, norm_span)
    if prose_span_match is None:
        return False
    span_bounds = (prose_span_match.start(), prose_span_match.end())
    if field_type is FieldType.TEXT and isinstance(value, str):
        return _text_grounded_without_negation(
            norm_prose, norm_span, _normalize_text(value)
        )
    if field_type is FieldType.LIST_TEXT and isinstance(value, list):
        return bool(value) and all(
            isinstance(item, str)
            and _text_grounded_without_negation(
                norm_prose, norm_span, _normalize_text(item)
            )
            for item in value
        )
    if (
        field_type is FieldType.NUMBER
        and isinstance(value, (int, float))
        and not isinstance(value, bool)
    ):
        tokens = [
            float(match.group(0).replace(",", ""))
            for match in _NUMBER_TOKEN_RE.finditer(norm_prose)
            if match.start() >= span_bounds[0] and match.end() <= span_bounds[1]
        ]
        return any(
            math.isclose(tok, float(value), rel_tol=1e-6, abs_tol=1e-9)
            for tok in tokens
        )
    if field_type is FieldType.BOOLEAN and isinstance(value, bool):
        if value:
            true_match = _BOOL_TRUE_RE.search(norm_span)
            if true_match is None:
                return False
            # Restrict contradiction checks to the clause containing the positive token.
            clause_start = 0
            for punct in _CLAUSE_SPLIT_RE.finditer(norm_span, 0, true_match.start()):
                clause_start = punct.end()
            next_punct = _CLAUSE_SPLIT_RE.search(norm_span, true_match.end())
            clause_end = (
                next_punct.start() if next_punct is not None else len(norm_span)
            )
            if _BOOL_FALSE_RE.search(norm_span[clause_start:clause_end]) is not None:
                return False
            if _has_preceding_negation(
                norm_span[: true_match.start()],
                matched_text=true_match.group(0),
                window=3,
            ):
                return False
            val_start_in_prose = prose_span_match.start() + true_match.start()
            if _has_preceding_negation(
                norm_prose[:val_start_in_prose],
                matched_text=true_match.group(0),
                window=3,
            ):
                return False
            return True
        return _boolean_false_grounded(norm_span)
    if field_type is FieldType.DATE and isinstance(value, str):
        return _date_matches_span(value, norm_span)
    if field_type is FieldType.LIST_DATE and isinstance(value, list):
        return bool(value) and all(
            isinstance(item, str) and _date_matches_span(item, norm_span)
            for item in value
        )
    if field_type is FieldType.TIME and isinstance(value, str):
        return _time_matches_span(
            value, norm_span, norm_prose=norm_prose, span_bounds=span_bounds
        )
    if field_type is FieldType.DATETIME and isinstance(value, str):
        return _datetime_matches_span(
            value, norm_span, norm_prose=norm_prose, span_bounds=span_bounds
        )
    if field_type is FieldType.DURATION and isinstance(value, str):
        return _duration_matches_span(value, norm_span)
    return False


def _matches_field_type(field_type: FieldType, value: Any) -> bool:
    """Validates that `value` matches the declared flat `FieldType`."""
    if value is None:
        return False
    if field_type is FieldType.NUMBER:
        return (
            isinstance(value, (int, float))
            and not isinstance(value, bool)
            and math.isfinite(value)
        )
    if field_type is FieldType.BOOLEAN:
        return isinstance(value, bool)
    if field_type in (FieldType.LIST_TEXT, FieldType.LIST_DATE):
        return isinstance(value, list) and all(isinstance(item, str) for item in value)
    return isinstance(value, str) and bool(value.strip())


def _field_failure_reason(
    spec: TypedFieldSpec,
    extracted: ExtractedField | None,
    prose: str,
    thresholds: ExtractionThresholds,
) -> str | None:
    """Returns a failure reason if `extracted` fails any guard, or None if valid."""
    if extracted is None or not extracted.found or extracted.value is None:
        return f"missing field '{spec.path}'"
    if thresholds.reject_truncated and extracted.truncated:
        return f"field '{spec.path}' was truncated"
    if thresholds.reject_needs_review and extracted.needs_review:
        return f"field '{spec.path}' flagged needs_review"
    if not math.isfinite(extracted.p_null) or extracted.p_null >= thresholds.max_p_null:
        return (
            f"field '{spec.path}' p_null {extracted.p_null:.3f}"
            f" >= {thresholds.max_p_null:.3f}"
        )
    if (
        not math.isfinite(extracted.confidence)
        or extracted.confidence < thresholds.min_field_confidence
    ):
        return (
            f"field '{spec.path}' confidence {extracted.confidence:.3f}"
            f" < {thresholds.min_field_confidence:.3f}"
        )
    if not _matches_field_type(spec.field_type, extracted.value):
        return f"field '{spec.path}' value type mismatch for '{spec.field_type.value}'"
    if thresholds.require_grounded_span and not _is_grounded_in_prose(
        prose,
        extracted.source_span,
        field_type=spec.field_type,
        value=extracted.value,
    ):
        return f"field '{spec.path}' source_span is not grounded in prose"
    return None


@experimental
class ProseSurfaceUpgrader:
    """Upgrades plain LLM prose into a validated companion A2UI v1.0 surface.

    Runs one decision batch (`gate:has_structured_content` + `select:template`)
    followed by a typed `FieldExtractor` pass. Abstains cleanly (returning prose
    only) whenever the gate fails, no template matches, or any required field
    fails confidence, null-probability, truncation, review, or grounding guards.
    """

    def __init__(
        self,
        decision_model: DecisionModel,
        extractor: FieldExtractor,
        *,
        transport_catalogs: Sequence[CatalogApi],
        templates: Sequence[ProseTemplateSpec],
        gate_threshold: float = DEFAULT_GATE_THRESHOLD,
        min_template_confidence: float = DEFAULT_MIN_TEMPLATE_CONFIDENCE,
        extraction_thresholds: ExtractionThresholds | None = None,
        on_extractor_error: Literal["abstain", "raise"] = "raise",
        is_secret: Callable[[PointerSummary], bool] | None = None,
    ) -> None:
        """Initializes the upgrader with validated v1.0 transport catalogs.

        Args:
            decision_model: Async decision model callable.
            extractor: Typed `FieldExtractor` used after template selection.
            transport_catalogs: A2UI v1.0 catalogs used for template compilation
                and payload validation.
            templates: Registered `ProseTemplateSpec` templates.
            gate_threshold: Minimum probability for `gate:has_structured_content`.
            min_template_confidence: Minimum probability for `select:template`.
            extraction_thresholds: Optional per-field extraction guards.
            on_extractor_error: Either `"raise"` or `"abstain"`.
            is_secret: Optional custom secret predicate composed additively with
                the built-in `a2ui.experimental.decision.payload.DefaultSecretFilter`.
                To allowlist specific keys normally treated as secret, pass an
                `a2ui.experimental.decision.payload.DefaultSecretFilter(allowlist=...)`
                directly instead of a bare predicate.
        """
        if not callable(decision_model):
            raise TypeError("ProseSurfaceUpgrader requires a callable DecisionModel.")
        if not transport_catalogs:
            raise ValueError("transport_catalogs must be non-empty.")
        if not templates:
            raise ValueError("templates must be non-empty.")
        if on_extractor_error not in ("abstain", "raise"):
            raise ValueError(
                "on_extractor_error must be 'abstain' or 'raise', got"
                f" {on_extractor_error!r}."
            )
        gate_threshold = _validate_unit_interval(gate_threshold, name="gate_threshold")
        min_template_confidence = _validate_unit_interval(
            min_template_confidence, name="min_template_confidence"
        )
        _require_v1_0_catalogs(transport_catalogs, owner="ProseSurfaceUpgrader")

        self._decision_model = decision_model
        self._extractor = extractor
        self._transport_catalogs = tuple(transport_catalogs)
        self._gate_threshold = gate_threshold
        self._min_template_confidence = min_template_confidence
        self._thresholds = (
            extraction_thresholds
            if extraction_thresholds is not None
            else ExtractionThresholds()
        )
        self._on_extractor_error: Literal["abstain", "raise"] = on_extractor_error
        self._is_secret = _compose_secret_filter(is_secret)
        self._templates: dict[str, ProseTemplateSpec] = {}
        self._surface_templates: dict[str, SurfaceTemplate] = {}
        for tmpl in templates:
            if tmpl.id in self._templates:
                raise A2uiCatalogError(f"Duplicate ProseTemplateSpec id '{tmpl.id}'.")
            if isinstance(tmpl.surface, ExpressSurfaceSpec):
                self._surface_templates[tmpl.id] = ExpressSurfaceTemplate(
                    tmpl.surface,
                    catalogs=self._transport_catalogs,
                )
            else:
                self._surface_templates[tmpl.id] = tmpl.surface
            self._templates[tmpl.id] = tmpl

    def template_ids(self) -> tuple[str, ...]:
        """Returns registered prose template IDs in registration order."""
        return tuple(self._templates.keys())

    async def _gate_and_select_template(
        self,
        cleaned_prose: str,
        user_query: str,
        timeout_seconds: float | None,
    ) -> tuple[ProseTemplateSpec | None, ProseUpgradeResult | None, float, float]:
        """Runs the gate and template-selection batch, returning a template or abstention."""
        state_text = (
            f"User Query: {user_query.strip()}\nResponse:\n{cleaned_prose}"
            if user_query.strip()
            else cleaned_prose
        )
        templates_list = tuple(self._templates.values())
        gate_q = DecisionQuestion(
            id="gate:has_structured_content",
            kind=QuestionKind.BOOLEAN,
            prompt=(
                "Does this response contain specific, concrete structured record"
                " values rather than general advice, definitions, or conversation?"
            ),
        )
        select_q = DecisionQuestion(
            id="select:template",
            kind=QuestionKind.CHOICE,
            prompt=(
                "Select the matching UI template for the concrete record in this"
                " response, or none."
            ),
            options=tuple(t.id for t in templates_list),
            option_texts=tuple(f"{t.id}: {t.description}" for t in templates_list),
            allow_none=True,
        )
        answers = await _invoke_decision_model(
            self._decision_model,
            DecisionBatch(state=state_text, questions=(gate_q, select_q)),
            timeout_seconds=timeout_seconds,
        )
        answer_map = {ans.question_id: ans for ans in answers}
        gate_ans = answer_map.get("gate:has_structured_content")
        select_ans = answer_map.get("select:template")
        if gate_ans is None or select_ans is None:
            raise DecisionModelError(
                "Decision model omitted 'gate:has_structured_content' or"
                " 'select:template'."
            )

        gate_prob = float(gate_ans.yes)
        choice, tmpl_prob = select_ans.top()
        template, reason, chosen_id = self._check_gate_and_choice(
            gate_prob, choice, tmpl_prob
        )
        if reason is not None:
            return (
                None,
                ProseUpgradeResult(
                    template_id=chosen_id,
                    abstained=True,
                    reason=reason,
                    gate_probability=gate_prob,
                    template_confidence=tmpl_prob,
                    decision_calls=1,
                ),
                gate_prob,
                tmpl_prob,
            )
        return template, None, gate_prob, tmpl_prob

    def _check_gate_and_choice(
        self, gate_prob: float, choice: str, tmpl_prob: float
    ) -> tuple[ProseTemplateSpec | None, str | None, str | None]:
        """Validates gate probability and chosen template against thresholds."""
        if not math.isfinite(gate_prob) or gate_prob < self._gate_threshold:
            return (
                None,
                (
                    f"structured-content gate {gate_prob:.3f} below"
                    f" gate_threshold {self._gate_threshold:.3f}"
                ),
                None,
            )
        if not choice or choice == "none":
            return None, "template selection chose none", None
        if not math.isfinite(tmpl_prob) or tmpl_prob < self._min_template_confidence:
            return (
                None,
                (
                    f"template confidence {tmpl_prob:.3f} below"
                    f" min_template_confidence {self._min_template_confidence:.3f}"
                ),
                choice,
            )
        template = self._templates.get(choice)
        if template is None:
            return None, f"unknown template choice '{choice}'", None
        return template, None, choice

    async def _run_extractor(
        self,
        template: ProseTemplateSpec,
        cleaned_prose: str,
        *,
        gate_prob: float,
        tmpl_prob: float,
        timeout_seconds: float | None,
    ) -> tuple[ExtractionResult | None, ProseUpgradeResult | None]:
        """Invokes `FieldExtractor`, enforcing deadlines and `on_extractor_error`."""
        error: FieldExtractionError | None = None
        extraction: Any = None
        try:
            coro = self._extractor.extract(
                cleaned_prose,
                template.fields,
                timeout_seconds=timeout_seconds,
            )
            if timeout_seconds is not None:
                extraction = await asyncio.wait_for(coro, timeout=timeout_seconds)
            else:
                extraction = await coro
        except asyncio.CancelledError:
            raise
        except (asyncio.TimeoutError, TimeoutError) as exc:
            error = FieldExtractionError(
                f"Field extractor timed out after {timeout_seconds}s.",
                code="FIELD_EXTRACTION_TIMEOUT",
            )
            error.__cause__ = exc
        except FieldExtractionError as exc:
            error = exc
        except Exception as exc:
            error = FieldExtractionError(f"Field extractor failed: {exc}")
            error.__cause__ = exc

        if error is None and (
            not isinstance(extraction, ExtractionResult)
            or not isinstance(extraction.fields, Mapping)
            or not all(
                isinstance(v, ExtractedField) for v in extraction.fields.values()
            )
        ):
            error = FieldExtractionError(
                "Field extractor must return an ExtractionResult with a fields"
                f" mapping of ExtractedField values, got {type(extraction).__name__}."
            )
        if error is None and extraction is not None:
            for field_key, entry in extraction.fields.items():
                if not isinstance(entry.found, bool):
                    error = FieldExtractionError(
                        f"ExtractedField '{field_key}': found must be bool, got"
                        f" {type(entry.found).__name__}."
                    )
                    break
                if entry.source_span is not None and not isinstance(
                    entry.source_span, str
                ):
                    error = FieldExtractionError(
                        f"ExtractedField '{field_key}': source_span must be str or"
                        f" None, got {type(entry.source_span).__name__}."
                    )
                    break
                for metric_name, metric_val in (
                    ("confidence", entry.confidence),
                    ("p_null", entry.p_null),
                ):
                    if (
                        isinstance(metric_val, bool)
                        or not isinstance(metric_val, (int, float))
                        or not math.isfinite(metric_val)
                        or not (0.0 <= metric_val <= 1.0)
                    ):
                        error = FieldExtractionError(
                            f"ExtractedField '{field_key}': {metric_name} must be a"
                            f" finite number in [0.0, 1.0], got {metric_val!r}."
                        )
                        break
                if error is not None:
                    break

        if error is not None:
            if self._on_extractor_error == "abstain":
                return None, ProseUpgradeResult(
                    template_id=template.id,
                    abstained=True,
                    reason=f"extractor failed: {error}",
                    gate_probability=gate_prob,
                    template_confidence=tmpl_prob,
                    decision_calls=1,
                )
            raise error
        return extraction, None

    def _validate_and_redact_fields(
        self,
        template: ProseTemplateSpec,
        extraction: ExtractionResult,
        cleaned_prose: str,
        exclude: Collection[str],
    ) -> tuple[dict[str, Any] | None, str | None]:
        """Applies field guards and secret redaction, returning `(data, failure)`."""
        extracted_data: dict[str, Any] = {}
        for spec in template.fields:
            ef = extraction.fields.get(spec.path)
            failure = _field_failure_reason(spec, ef, cleaned_prose, self._thresholds)
            if failure is not None:
                if spec.required:
                    return None, failure
                continue
            assert ef is not None
            extracted_data[spec.key] = ef.value

        safe_data = _redact_payload(
            extracted_data, exclude=exclude, is_secret=self._is_secret
        )
        safe_paths = {f"/{k.replace('~', '~0').replace('/', '~1')}" for k in safe_data}
        missing_required = [
            path
            for path in (
                *(s.path for s in template.fields if s.required),
                *template.surface.required_paths,
            )
            if path not in safe_paths
        ]
        if missing_required:
            return None, f"required field redacted or missing: '{missing_required[0]}'"
        return safe_data, None

    async def upgrade(
        self,
        prose: str,
        *,
        user_query: str = "",
        surface_id: str | None = None,
        exclude: Collection[str] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> ProseUpgradeResult:
        """Evaluates `prose` and emits a validated A2UI v1.0 surface or abstains."""
        cleaned_prose = prose.strip()
        if not cleaned_prose:
            return ProseUpgradeResult(abstained=True, reason="empty prose input")
        if surface_id is not None and (
            not isinstance(surface_id, str) or not surface_id.strip()
        ):
            raise ValueError("surface_id must be a non-empty string or None.")
        resolved_surface_id = (
            surface_id.strip()
            if surface_id is not None
            else f"prose_{uuid.uuid4().hex[:12]}"
        )

        deadline = (
            time.monotonic() + timeout_seconds if timeout_seconds is not None else None
        )
        (
            template,
            abstention,
            gate_prob,
            tmpl_prob,
        ) = await self._gate_and_select_template(
            cleaned_prose, user_query, timeout_seconds
        )
        if abstention is not None or template is None:
            assert abstention is not None
            return abstention

        remaining_timeout: float | None = None
        if deadline is not None:
            remaining_timeout = deadline - time.monotonic()
            if remaining_timeout <= 0.0:
                exc = FieldExtractionError(
                    f"ProseSurfaceUpgrader timed out after {timeout_seconds}s"
                    " before field extraction.",
                    code="FIELD_EXTRACTION_TIMEOUT",
                )
                if self._on_extractor_error == "abstain":
                    return ProseUpgradeResult(
                        template_id=template.id,
                        abstained=True,
                        reason=f"extractor failed: {exc}",
                        gate_probability=gate_prob,
                        template_confidence=tmpl_prob,
                        decision_calls=1,
                    )
                raise exc

        extraction, extract_abstention = await self._run_extractor(
            template,
            cleaned_prose,
            gate_prob=gate_prob,
            tmpl_prob=tmpl_prob,
            timeout_seconds=remaining_timeout,
        )
        if extract_abstention is not None or extraction is None:
            assert extract_abstention is not None
            return extract_abstention

        safe_data, failure = self._validate_and_redact_fields(
            template, extraction, cleaned_prose, exclude
        )
        if failure is not None or safe_data is None:
            return ProseUpgradeResult(
                template_id=template.id,
                abstained=True,
                reason=failure or "field validation failed",
                gate_probability=gate_prob,
                template_confidence=tmpl_prob,
                decision_calls=1,
                extraction_latency_ms=extraction.latency_ms,
            )

        compiled = self._compile_and_lower(
            template,
            safe_data,
            surface_id=resolved_surface_id,
            renderer_state=renderer_state,
        )
        return ProseUpgradeResult(
            messages=compiled,
            template_id=template.id,
            extracted_data=safe_data,
            abstained=False,
            reason="",
            gate_probability=gate_prob,
            template_confidence=tmpl_prob,
            decision_calls=1,
            extraction_latency_ms=extraction.latency_ms,
        )

    def _compile_and_lower(
        self,
        template: ProseTemplateSpec,
        data_model: Mapping[str, Any],
        *,
        surface_id: str,
        renderer_state: RendererState | None,
    ) -> list[AgentToRendererMessage]:
        compiled = list(
            self._surface_templates[template.id].render(
                surface_id,
                data_model,
            )
        )
        if (
            renderer_state is not None
            and renderer_state.get_surface(surface_id) is not None
            and not any(
                getattr(msg, "delete_surface", None) is not None for msg in compiled
            )
        ):
            delete_msg = to_message_models(
                [{"version": "1.0", "deleteSurface": {"surfaceId": surface_id}}]
            )
            compiled = [*delete_msg, *compiled]
        if renderer_state is not None:
            renderer_state.commit(compiled)
        else:
            validate_payload(self._transport_catalogs, compiled)
        return compiled
