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

"""Data models for decision-model prose-to-surface upgrade."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
import re
from typing import TYPE_CHECKING, Any

from a2ui.core import A2uiError
from a2ui.core.schema import AgentToRendererMessage

from .. import ExpressSurfaceSpec
from .._internal import _WireEnum, _validate_unit_interval

if TYPE_CHECKING:
    from ..binder import SurfaceTemplate

_FLAT_POINTER_RE = re.compile(r"^/[^/]+$")


class FieldType(_WireEnum):
    """Flat field types supported by `FieldExtractor` and `ProseSurfaceUpgrader`."""

    TEXT = "text"
    NUMBER = "number"
    DATE = "date"
    TIME = "time"
    DATETIME = "datetime"
    DURATION = "duration"
    BOOLEAN = "boolean"
    LIST_TEXT = "list_text"
    LIST_DATE = "list_date"


@dataclass(frozen=True)
class TypedFieldSpec:
    """Typed flat field extracted from prose into a template's data model.

    `path` must be a single-segment RFC 6901 JSON Pointer (for example,
    `"/orderId"` or `"/uptimeHours"`). Nested object paths are rejected in v1.
    """

    path: str
    field_type: FieldType
    description: str
    required: bool = True

    def __post_init__(self) -> None:
        if not _FLAT_POINTER_RE.match(self.path):
            raise ValueError(
                "TypedFieldSpec.path must be a single-segment JSON Pointer"
                f" (e.g. '/field'), got {self.path!r}."
            )
        if not self.description.strip():
            raise ValueError(
                f"TypedFieldSpec '{self.path}' requires a non-empty description."
            )

    @property
    def key(self) -> str:
        """Returns the RFC 6901 unescaped top-level data model key."""
        return self.path[1:].replace("~1", "/").replace("~0", "~")


@dataclass(frozen=True)
class ProseTemplateSpec:
    """Pairs a surface template (`SurfaceTemplate` or `ExpressSurfaceSpec`) with its flat typed extraction schema."""

    id: str
    description: str
    surface: ExpressSurfaceSpec | SurfaceTemplate
    fields: tuple[TypedFieldSpec, ...]

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("ProseTemplateSpec.id must be non-empty.")
        if self.id.strip() == "none":
            raise ValueError(
                "ProseTemplateSpec.id cannot be 'none' (reserved for abstention)."
            )
        if not self.fields:
            raise ValueError(
                f"ProseTemplateSpec '{self.id}' must declare at least one"
                " TypedFieldSpec."
            )
        seen: set[str] = set()
        for f in self.fields:
            if f.path in seen:
                raise ValueError(
                    f"Duplicate field path '{f.path}' in ProseTemplateSpec '{self.id}'."
                )
            seen.add(f.path)


@dataclass(frozen=True)
class ExtractedField:
    """One extracted field value with optional confidence and grounding metadata."""

    path: str
    value: Any = None
    found: bool = True
    confidence: float = 1.0
    p_null: float = 0.0
    truncated: bool = False
    needs_review: bool = False
    source_span: str | None = None


@dataclass(frozen=True)
class ExtractionResult:
    """Output of a `FieldExtractor.extract(...)` call."""

    fields: Mapping[str, ExtractedField] = field(default_factory=dict)
    latency_ms: float = 0.0
    model_id: str = ""


@dataclass(frozen=True)
class ExtractionThresholds:
    """Guardrail thresholds that prevent ungrounded or uncertain values from rendering."""

    min_field_confidence: float = 0.7
    max_p_null: float = 0.5
    reject_truncated: bool = True
    reject_needs_review: bool = True
    require_grounded_span: bool = True

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "min_field_confidence",
            _validate_unit_interval(
                self.min_field_confidence, name="min_field_confidence"
            ),
        )
        object.__setattr__(
            self,
            "max_p_null",
            _validate_unit_interval(self.max_p_null, name="max_p_null"),
        )


class FieldExtractionError(A2uiError):
    """Raised when a `FieldExtractor` fails or returns malformed output."""

    DEFAULT_CODE = "FIELD_EXTRACTION_ERROR"

    def __init__(self, message: str, *, code: str = DEFAULT_CODE) -> None:
        super().__init__(message, code=code)


@dataclass(frozen=True)
class ProseUpgradeResult:
    """Outcome of upgrading a plain prose response into a companion A2UI surface."""

    messages: list[AgentToRendererMessage] = field(default_factory=list)
    template_id: str | None = None
    extracted_data: Mapping[str, Any] = field(default_factory=dict)
    abstained: bool = False
    reason: str = ""
    gate_probability: float = 0.0
    template_confidence: float = 0.0
    decision_calls: int = 0
    extraction_latency_ms: float = 0.0
