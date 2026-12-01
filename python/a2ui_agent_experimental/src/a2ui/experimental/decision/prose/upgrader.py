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

from collections.abc import Callable, Collection, Mapping, Sequence
import math
import re
import time
from typing import Any, Literal

from a2ui.core import A2uiCatalogError, CatalogApi
from a2ui.utils import RendererState, commit_or_validate_messages, seed_surface_catalogs

from .. import (
    DecisionBatch,
    DecisionModel,
    DecisionModelError,
    DecisionQuestion,
    PointerSummary,
    QuestionKind,
    invoke_decision_model,
    redact_payload,
)
from .._internal import _validate_unit_interval
from .._types import AgentToRendererMessage
from .._warnings import experimental
from ..binder._express import ExpressSurfaceTemplate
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


_NUMBER_TOKEN_RE = re.compile(r"-?\d+(?:,\d{3})*(?:\.\d+)?")


def _is_grounded_in_prose(
    prose: str,
    span: str | None,
    *,
    field_type: FieldType,
    value: Any,
) -> bool:
    """Returns whether `span` appears in `prose` and supports `value`."""
    if not span or not span.strip():
        return False
    norm_span = " ".join(span.split()).lower()
    norm_prose = " ".join(prose.split()).lower()
    if norm_span not in norm_prose:
        return False
    if field_type is FieldType.TEXT and isinstance(value, str):
        norm_val = " ".join(value.split()).lower()
        return bool(norm_val) and norm_val in norm_span
    if field_type is FieldType.LIST_TEXT and isinstance(value, list):
        return all(
            isinstance(item, str)
            and bool(" ".join(item.split()).lower())
            and " ".join(item.split()).lower() in norm_span
            for item in value
        )
    if (
        field_type is FieldType.NUMBER
        and isinstance(value, (int, float))
        and not isinstance(value, bool)
    ):
        tokens = [float(tok.replace(",", "")) for tok in _NUMBER_TOKEN_RE.findall(span)]
        return any(
            math.isclose(tok, float(value), rel_tol=1e-6, abs_tol=1e-9)
            for tok in tokens
        )
    return True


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
        self._is_secret = is_secret
        self._templates: dict[str, ProseTemplateSpec] = {}
        self._express_templates: dict[str, ExpressSurfaceTemplate] = {}
        for tmpl in templates:
            if tmpl.id in self._templates:
                raise A2uiCatalogError(f"Duplicate ProseTemplateSpec id '{tmpl.id}'.")
            self._express_templates[tmpl.id] = ExpressSurfaceTemplate(
                tmpl.surface,
                catalogs=self._transport_catalogs,
            )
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
        answers = await invoke_decision_model(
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
        """Invokes `FieldExtractor`, honoring `on_extractor_error`."""
        try:
            extraction = await self._extractor.extract(
                cleaned_prose,
                template.fields,
                timeout_seconds=timeout_seconds,
            )
        except (FieldExtractionError, TimeoutError) as exc:
            if self._on_extractor_error == "abstain":
                return None, ProseUpgradeResult(
                    template_id=template.id,
                    abstained=True,
                    reason=f"extractor failed: {exc}",
                    gate_probability=gate_prob,
                    template_confidence=tmpl_prob,
                    decision_calls=1,
                )
            if isinstance(exc, FieldExtractionError):
                raise
            raise FieldExtractionError(f"Field extractor failed: {exc}") from exc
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

        safe_data = redact_payload(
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
        surface_id: str = "prose_surface",
        exclude: Collection[str] = (),
        renderer_state: RendererState | None = None,
        timeout_seconds: float | None = None,
    ) -> ProseUpgradeResult:
        """Evaluates `prose` and emits a validated A2UI v1.0 surface or abstains."""
        cleaned_prose = prose.strip()
        if not cleaned_prose:
            return ProseUpgradeResult(abstained=True, reason="empty prose input")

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
            surface_id=surface_id,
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
            self._express_templates[template.id].render(
                surface_id,
                data_model,
            )
        )
        seeded = seed_surface_catalogs(
            compiled,
            catalogs=self._transport_catalogs,
            renderer_state=renderer_state,
        )
        commit_or_validate_messages(
            compiled,
            catalogs=self._transport_catalogs,
            renderer_state=renderer_state,
            surface_catalog_ids=seeded,
        )
        return compiled
