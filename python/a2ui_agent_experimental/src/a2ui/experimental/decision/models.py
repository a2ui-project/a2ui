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

"""Data models and configuration types for local decision-model A2UI synthesis."""

from __future__ import annotations

import base64
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
import json
import math
from typing import Any, Literal, TypeAlias

from a2ui.core import A2uiError, A2uiValidationError
from a2ui.utils.experimental import PropertyValueType

from ._internal import _WireEnum, _validate_rfc6901_pointer
from ._warnings import experimental


class QuestionKind(_WireEnum):
    """Answer shape of a `DecisionQuestion`.

    `CHOICE` yields a distribution over named options, `BOOLEAN` a calibrated
    yes probability, and `SCORE` an expected value over ordered levels.
    """

    CHOICE = "choice"
    BOOLEAN = "boolean"
    SCORE = "score"


class SemanticType(_WireEnum):
    """Semantic classification of a payload pointer's value.

    Decision strategies and binding heuristics match slots against these types.
    Detection lives in the payload inspector; this enum is the shared
    vocabulary of well-known string constants.
    """

    # Text
    STRING = "string"
    LONG_TEXT = "long_text"
    MARKDOWN = "markdown"
    CODE = "code"
    NAME = "name"
    TITLE = "title"
    IDENTIFIER = "identifier"
    # Contact and links
    EMAIL = "email"
    PHONE = "phone"
    URL = "url"
    IMAGE_URL = "image_url"
    VIDEO_URL = "video_url"
    AUDIO_URL = "audio_url"
    DOCUMENT_URL = "document_url"
    # Time
    DATE = "date"
    TIME = "time"
    DATETIME = "datetime"
    DURATION = "duration"
    RELATIVE_TIME = "relative_time"
    DATE_RANGE = "date_range"
    # Quantity
    NUMBER = "number"
    INTEGER = "integer"
    COUNT = "count"
    CURRENCY = "currency"
    PERCENT = "percent"
    RATIO = "ratio"
    QUANTITY = "quantity"
    RATING = "rating"
    BOUNDED = "bounded"
    # State
    ENUM = "enum"
    STATUS = "status"
    BOOLEAN = "boolean"
    COLOR = "color"
    # Places and geography
    ADDRESS = "address"
    LOCATION = "location"
    PLACE_NAME = "place_name"
    COUNTRY = "country"
    REGION = "region"
    TIMEZONE = "timezone"
    LANGUAGE = "language"
    LOCALE = "locale"
    DISTANCE = "distance"
    # Structure
    ARRAY = "array"
    OBJECT = "object"
    EMPTY = "empty"
    # Composite objects
    MEDIA_OBJECT = "media_object"
    MONEY_OBJECT = "money_object"


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant {token!r} is not allowed.")


def _coerce_decision_payload(payload: Any) -> Mapping[str, Any] | Sequence[Any]:
    """Undecorated internal implementation of `coerce_decision_payload`."""
    if isinstance(payload, (bytes, bytearray, memoryview)):
        raise A2uiValidationError(
            "Payload must be a JSON object (Mapping), array (Sequence), or JSON"
            f" string, got {type(payload).__name__}."
        )
    if isinstance(payload, str):
        try:
            decoded = json.loads(payload, parse_constant=_reject_json_constant)
        except (ValueError, RecursionError) as exc:
            raise A2uiValidationError(
                f"Payload string is not valid JSON: {exc}"
            ) from exc
        if isinstance(decoded, str):
            raise A2uiValidationError(
                "Payload must be a JSON object (Mapping) or array (Sequence), got"
                " a JSON string."
            )
        return _coerce_decision_payload(decoded)
    if isinstance(payload, Mapping):
        return payload
    if isinstance(payload, Sequence):
        return payload
    raise A2uiValidationError(
        "Payload must be a JSON object (Mapping) or array (Sequence), got"
        f" {type(payload).__name__}."
    )


@experimental
def coerce_decision_payload(payload: Any) -> Mapping[str, Any] | Sequence[Any]:
    """Coerces a mapping, sequence, or JSON string into a structured decision payload.

    ADK tool callbacks sometimes pass a JSON string (or an already-parsed list)
    than a parsed object. This helper decodes such strings so callers do not
    have to.

    Args:
        payload: A mapping, a non-string sequence, or a JSON-encoded string
            of either.

    Returns:
        The payload as a `Mapping` or a non-string `Sequence`.

    Raises:
        A2uiValidationError: If the payload is not valid JSON or (after
            decoding) is neither a mapping nor a non-string sequence.
    """
    return _coerce_decision_payload(payload)


ComponentKey: TypeAlias = tuple[str, str]
MediaModality: TypeAlias = Literal["image", "audio", "video", "document"]
MediaResolution: TypeAlias = Literal["low", "medium", "high", "ultra_high"]

_ALLOWED_MEDIA_URI_SCHEMES = ("https://", "gs://")
_DEFAULT_MAX_INLINE_BYTES = 20_971_520


@dataclass(frozen=True)
class TextInputPart:
    """Plain text input part for multimodal decision batches."""

    text: str


@dataclass(frozen=True)
class MediaInputPart:
    """Multimodal input part (image, audio, video, or document) for a decision batch.

    Exactly one of `data_b64` or `uri` must be provided. Inline base64 payloads
    are bounded by `max_inline_bytes`, and URIs are restricted to `https://`
    and `gs://`.
    """

    modality: MediaModality
    mime_type: str
    data_b64: str | None = None
    uri: str | None = None
    resolution: MediaResolution | None = None
    max_inline_bytes: int = _DEFAULT_MAX_INLINE_BYTES

    def __post_init__(self) -> None:
        if not self.mime_type or not self.mime_type.strip():
            raise A2uiValidationError("MediaInputPart.mime_type must be non-empty.")
        if (self.data_b64 is None) == (self.uri is None):
            raise A2uiValidationError(
                "MediaInputPart requires exactly one of data_b64 or uri."
            )
        if self.uri is not None:
            if not self.uri.startswith(_ALLOWED_MEDIA_URI_SCHEMES):
                raise A2uiValidationError(
                    "MediaInputPart.uri must use an https:// or gs:// scheme."
                )
        if self.data_b64 is not None:
            if self.max_inline_bytes <= 0:
                raise A2uiValidationError(
                    "MediaInputPart.max_inline_bytes must be positive."
                )
            max_b64_chars = ((self.max_inline_bytes + 2) // 3) * 4
            if len(self.data_b64) > max_b64_chars:
                raise A2uiValidationError(
                    f"MediaInputPart inline base64 length ({len(self.data_b64)} chars)"
                    f" exceeds max_inline_bytes ({self.max_inline_bytes})."
                )
            try:
                decoded = base64.b64decode(self.data_b64, validate=True)
            except Exception as exc:
                raise A2uiValidationError(
                    "MediaInputPart.data_b64 must be valid base64."
                ) from exc
            if len(decoded) > self.max_inline_bytes:
                raise A2uiValidationError(
                    f"MediaInputPart inline payload ({len(decoded)} bytes) exceeds"
                    f" max_inline_bytes ({self.max_inline_bytes})."
                )


InputPart: TypeAlias = TextInputPart | MediaInputPart


class SlotKind(_WireEnum):
    """Semantic classification of a component property slot in a catalog schema."""

    CHILD = "child"
    CHILD_LIST = "child_list"
    NAMED_CHILD_ARRAY = "named_child_array"
    DATA_VALUE = "data_value"
    LITERAL_PRIMITIVE = "literal_primitive"
    STATIC_ENUM = "static_enum"
    ACTION = "action"
    STRUCTURED = "structured"


@dataclass(frozen=True)
class ComponentSlot:
    """Metadata describing a single bindable or structural slot on a component.

    Attributes:
        name: Property name on the component schema.
        kind: Structural or data-binding category of the slot.
        required: Whether the component schema requires this property.
        value_type: Coarse value type for `DATA_VALUE`, `LITERAL_PRIMITIVE`, or
            `STRUCTURED` slots, when applicable.
        is_integer: Whether a numeric slot requires integer values.
        enum_values: Allowed typed literal values for `STATIC_ENUM` slots, or
            known static-enum branch values on `DATA_VALUE`, `LITERAL_PRIMITIVE`,
            or `STRUCTURED` slots (for example `Icon.name`).
        child_id_key: Object key holding the child component ID for
            `NAMED_CHILD_ARRAY` slots.
        description: Human-readable property description from the catalog.
    """

    name: str
    kind: SlotKind
    required: bool
    value_type: PropertyValueType | None = None
    is_integer: bool = False
    enum_values: tuple[Any, ...] = ()
    child_id_key: str | None = None
    description: str = ""


@dataclass(frozen=True)
class ComponentNodeSpec:
    """Catalog-derived structural specification for a single A2UI component.

    Attributes:
        name: Component type name in the catalog.
        catalog_id: Identifier of the catalog defining this component.
        description: Human-readable component summary from the catalog schema.
        slots: Bindable and structural property slots on the component.
        is_container: Whether the component has child component slots.
        has_action_slot: Whether the component has an `ACTION` slot.
        allowed_parents: Component names (or ``"Surface"``) declared in
            `allowedParents`, or empty if unconstrained.
        allowed_children: Component names declared in `allowedChildren`, or
            empty if unconstrained.
    """

    name: str
    catalog_id: str
    description: str
    slots: tuple[ComponentSlot, ...]
    is_container: bool = False
    has_action_slot: bool = False
    allowed_parents: tuple[str, ...] = ()
    allowed_children: tuple[str, ...] = ()

    def get_slot(self, name: str) -> ComponentSlot | None:
        """Returns the `ComponentSlot` matching `name` (ignoring index brackets)."""
        base_name = name.split("[", 1)[0]
        for slot in self.slots:
            if slot.name == base_name or slot.name == name:
                return slot
        return None


@dataclass(frozen=True, eq=True)
class DecisionDistribution:
    """Probability distribution returned by a decision model.

    Attributes:
        probabilities: Candidate option IDs mapped to their probabilities.
        calibrated: Whether the probabilities are temperature-calibrated.
        top_logit_margin: Logit margin between the top two candidates, when
            known.
    """

    probabilities: dict[str, float] = field(hash=False)
    calibrated: bool = True
    top_logit_margin: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.probabilities, Mapping):
            raise A2uiValidationError(
                "DecisionDistribution.probabilities must be a mapping, got"
                f" {type(self.probabilities).__name__}."
            )
        parsed: dict[str, float] = {}
        for k, v in self.probabilities.items():
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                raise A2uiValidationError(
                    f"Probability for {k!r} must be a finite non-negative number,"
                    f" not {type(v).__name__} ({v!r})."
                )
            val = float(v)
            if not math.isfinite(val) or val < 0.0:
                raise A2uiValidationError(
                    f"Probability for {k!r} must be finite and >= 0.0, got {v!r}."
                )
            parsed[str(k)] = val
        object.__setattr__(self, "probabilities", parsed)
        if self.top_logit_margin is not None:
            if isinstance(self.top_logit_margin, bool) or not isinstance(
                self.top_logit_margin, (int, float)
            ):
                raise A2uiValidationError(
                    "DecisionDistribution.top_logit_margin must be a finite number"
                    f" or None, got {self.top_logit_margin!r}."
                )
            margin = float(self.top_logit_margin)
            if not math.isfinite(margin):
                raise A2uiValidationError(
                    "DecisionDistribution.top_logit_margin must be finite, got"
                    f" {self.top_logit_margin!r}."
                )
            object.__setattr__(self, "top_logit_margin", margin)

    def top_choice(self) -> tuple[str, float]:
        """Returns the highest-probability candidate and its score, or ('', 0.0)."""
        if not self.probabilities:
            return ("", 0.0)
        return max(self.probabilities.items(), key=lambda item: item[1])

    def normalized_entropy(self) -> float:
        """Computes normalized Shannon entropy in [0.0, 1.0] over candidates."""
        k = len(self.probabilities)
        if k <= 1:
            return 0.0
        if any(not math.isfinite(p) or p < 0.0 for p in self.probabilities.values()):
            return 0.0
        positive = [p for p in self.probabilities.values() if p > 0.0]
        if not positive:
            return 0.0
        max_p = max(positive)
        scaled = [p / max_p for p in positive]
        total = sum(scaled)
        entropy = -sum(q * math.log(q) for val in scaled if (q := val / total) > 0.0)
        return min(max(entropy / math.log(k), 0.0), 1.0)


def _as_option_tuple(values: Sequence[str], *, param_name: str) -> tuple[str, ...]:
    """Converts a non-string sequence of option labels into a tuple."""
    if isinstance(values, (str, bytes, bytearray)):
        raise A2uiValidationError(
            f"{param_name} must be a sequence of strings, not a single string."
        )
    return tuple(values)


def _validate_question_fields(
    *,
    label: str,
    kind: QuestionKind,
    options: tuple[str, ...],
    option_texts: tuple[str, ...],
    allow_none: bool,
) -> None:
    """Validates question options and kind invariants shared by questions and specs."""
    for opt in options:
        if not isinstance(opt, str) or not opt.strip():
            raise A2uiValidationError(
                f"{label}: every option must be a non-empty string, got {opt!r}."
            )
    if len(set(options)) != len(options):
        raise A2uiValidationError(f"{label}: options must not contain duplicates.")
    if kind is QuestionKind.CHOICE and allow_none and "none" in options:
        raise A2uiValidationError(
            f"{label}: option 'none' is reserved when allow_none=True."
        )
    if option_texts and len(option_texts) != len(options):
        raise A2uiValidationError(
            f"{label}: option_texts must be empty or match options in length."
        )
    if kind is QuestionKind.BOOLEAN and options:
        raise A2uiValidationError(f"{label}: boolean questions take no options.")
    if kind is QuestionKind.CHOICE and not options:
        raise A2uiValidationError(f"{label}: choice questions need options.")
    if kind is QuestionKind.SCORE and len(options) < 2:
        raise A2uiValidationError(f"{label}: score questions need at least two levels.")


def _validate_pick_bound(
    value: float,
    *,
    name: str,
    upper: float | None = None,
) -> float:
    """Validates a finite non-boolean numeric threshold for `DecisionAnswer.pick`."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise A2uiValidationError(f"{name} must be a finite number, got {value!r}.")
    parsed = float(value)
    if not math.isfinite(parsed) or parsed < 0.0:
        raise A2uiValidationError(
            f"{name} must be a finite number >= 0.0, got {value!r}."
        )
    if upper is not None and parsed > upper:
        raise A2uiValidationError(f"{name} must be <= {upper}, got {value!r}.")
    return parsed


@dataclass(frozen=True)
class DecisionQuestion:
    """One question in a `DecisionBatch`.

    Attributes:
        id: Stable identifier such as ``"gate:needs_ui"``,
            ``"route:tier"``, or ``"slot:card.title"``. The prefix
            before the first colon names the logical task group.
        kind: The answer shape.
        prompt: The question text with ``{placeholders}`` already filled.
        options: `CHOICE`: option ids; `BOOLEAN`: empty; `SCORE`: level
            labels in order.
        option_texts: Optional descriptions parallel to `options`.
        context: Extra context a decision model may show the model.
        allow_none: `CHOICE` only; adds an implicit ``"none"`` option.
    """

    id: str
    kind: QuestionKind
    prompt: str
    options: tuple[str, ...] = ()
    option_texts: tuple[str, ...] = ()
    context: dict[str, Any] = field(default_factory=dict, hash=False)
    allow_none: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id:
            raise A2uiValidationError("DecisionQuestion.id must be a non-empty string.")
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
            label=f"Question {self.id!r}",
            kind=self.kind,
            options=self.options,
            option_texts=self.option_texts,
            allow_none=self.allow_none,
        )

    @property
    def task(self) -> str:
        """The task prefix named by `id` (the segment before the first ``':'``)."""
        return self.id.split(":", 1)[0]

    def candidates(self) -> tuple[str, ...]:
        """The labels a decision model scores: options, ``yes``/``no``, or levels."""
        if self.kind is QuestionKind.BOOLEAN:
            return ("yes", "no")
        if self.kind is QuestionKind.CHOICE and self.allow_none:
            return self.options + ("none",)
        return self.options


@dataclass(frozen=True)
class DecisionAnswer:
    """A decision model's answer to one `DecisionQuestion`.

    Attributes:
        question_id: The id of the question answered.
        distribution: `CHOICE` and `SCORE`: over the options; `BOOLEAN`:
            ``{"yes": p, "no": 1 - p}``.
        expected: `SCORE` only: ``sum(p_i * i)`` over level indices.
    """

    question_id: str
    distribution: DecisionDistribution
    expected: float | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.question_id, str) or not self.question_id.strip():
            raise A2uiValidationError(
                "DecisionAnswer.question_id must be a non-empty string, got"
                f" {self.question_id!r}."
            )
        if not isinstance(self.distribution, DecisionDistribution):
            raise A2uiValidationError(
                "DecisionAnswer.distribution must be a DecisionDistribution, got"
                f" {type(self.distribution).__name__}."
            )
        if self.expected is not None:
            if isinstance(self.expected, bool) or not isinstance(
                self.expected, (int, float)
            ):
                raise A2uiValidationError(
                    "DecisionAnswer.expected must be a finite number or None, got"
                    f" {self.expected!r}."
                )
            exp = float(self.expected)
            if not math.isfinite(exp):
                raise A2uiValidationError(
                    f"DecisionAnswer.expected must be finite, got {self.expected!r}."
                )
            object.__setattr__(self, "expected", exp)

    @property
    def yes(self) -> float:
        """The yes probability of a `BOOLEAN` answer (0.0 when absent)."""
        return self.distribution.probabilities.get("yes", 0.0)

    def top(self) -> tuple[str, float]:
        """The highest-probability option and its probability."""
        return self.distribution.top_choice()

    def pick(
        self,
        *,
        min_probability: float = 0.0,
        min_margin: float = 0.0,
        min_logit_margin: float | None = None,
        abstain_label: str | None = "none",
    ) -> str | None:
        """Returns the chosen candidate label, or None when abstaining or below bounds.

        Args:
            min_probability: Minimum top-candidate probability in ``[0.0, 1.0]``.
            min_margin: Minimum probability gap ``top_prob - second_prob`` in
                ``[0.0, 1.0]``.
            min_logit_margin: Optional minimum ``distribution.top_logit_margin``
                (``>= 0.0``). Fails closed (returns ``None``) when the model did
                not populate ``top_logit_margin`` or returned a non-finite value.
            abstain_label: Candidate label treated as abstention (defaults to
                ``"none"``). Pass ``None`` when ``"none"`` is a literal option or
                rubric level.

        Returns:
            The winning candidate label, or ``None`` when the distribution is
            empty/non-finite/all-zero, matches `abstain_label`, or fails a
            confidence threshold.

        Raises:
            A2uiValidationError: If any threshold is non-finite, boolean, or out
                of bounds.
        """
        min_prob = _validate_pick_bound(
            min_probability, name="min_probability", upper=1.0
        )
        min_prob_margin = _validate_pick_bound(min_margin, name="min_margin", upper=1.0)
        min_logit = (
            _validate_pick_bound(min_logit_margin, name="min_logit_margin")
            if min_logit_margin is not None
            else None
        )
        raw_probs = self.distribution.probabilities
        if not raw_probs or any(
            not math.isfinite(p) or p < 0.0 for p in raw_probs.values()
        ):
            return None
        top_label, top_prob = self.top()
        if (
            not top_label
            or (abstain_label is not None and top_label == abstain_label)
            or top_prob <= 0.0
            or top_prob < min_prob
        ):
            return None
        if min_prob_margin > 0.0:
            probs = sorted(raw_probs.values(), reverse=True)
            prob_margin = probs[0] - probs[1] if len(probs) >= 2 else probs[0]
            if not math.isfinite(prob_margin) or prob_margin < min_prob_margin:
                return None
        if min_logit is not None:
            logit_margin = self.distribution.top_logit_margin
            if (
                logit_margin is None
                or not math.isfinite(logit_margin)
                or logit_margin < min_logit
            ):
                return None
        return top_label


@dataclass(frozen=True)
class ConversationTurn:
    """One turn in a multi-turn conversation supplied to a decision model.

    Attributes:
        role: Speaker role (for example ``"user"`` or ``"assistant"``).
        content: Plain-text content of the turn.
    """

    role: str
    content: str

    def __post_init__(self) -> None:
        if not isinstance(self.role, str) or not self.role.strip():
            raise A2uiValidationError(
                "ConversationTurn.role must be a non-empty string."
            )
        if not isinstance(self.content, str):
            raise TypeError("ConversationTurn.content must be a string.")


@dataclass(frozen=True)
class DecisionBatch:
    """All speculative questions for one surface, answered in one call.

    Attributes:
        shared_context: Context dictionary shared by all questions in the batch.
        questions: Ordered tuple of questions to answer.
        state: Optional explicit caller-formatted state string.
        instructions: Optional system or task instructions for the decision
            model.
        conversation: Optional multi-turn conversation history preceding the
            current decision batch.
        input_parts: Optional ordered multimodal input parts for models that
            support media inputs.
    """

    shared_context: dict[str, Any] = field(default_factory=dict, hash=False)
    questions: tuple[DecisionQuestion, ...] = ()
    state: str | None = None
    instructions: str | None = None
    conversation: tuple[ConversationTurn, ...] = ()
    input_parts: tuple[InputPart, ...] = ()

    def __post_init__(self) -> None:
        for field_name, val in (
            ("questions", self.questions),
            ("conversation", self.conversation),
            ("input_parts", self.input_parts),
        ):
            if isinstance(val, (str, bytes, bytearray)):
                raise TypeError(
                    f"DecisionBatch.{field_name} must be a sequence, not a string."
                )
        context_dict = dict(self.shared_context)
        object.__setattr__(self, "shared_context", context_dict)
        object.__setattr__(self, "questions", tuple(self.questions))
        object.__setattr__(self, "conversation", tuple(self.conversation))
        object.__setattr__(self, "input_parts", tuple(self.input_parts))
        seen: set[str] = set()
        for question in self.questions:
            if question.id in seen:
                raise A2uiValidationError(
                    f"Duplicate question id {question.id!r} in batch."
                )
            seen.add(question.id)

    def pair_count(self) -> int:
        """Returns the number of (question, candidate) pairs in this batch."""
        return sum(len(q.candidates()) for q in self.questions)


DecisionModel: TypeAlias = Callable[
    [DecisionBatch], Awaitable[Sequence[DecisionAnswer]]
]


class ActionStyle(_WireEnum):
    """Presentational emphasis of an action button."""

    PRIMARY = "primary"
    SECONDARY = "secondary"
    DESTRUCTIVE = "destructive"


_ACTION_OPTION_KEYS = frozenset({"label", "scope", "key", "context", "style"})


def _action_pointer(action_id: str, name: str, value: Any) -> str:
    """Validates one JSON Pointer used in an action's options."""
    if not isinstance(value, str) or not value.startswith("/"):
        raise A2uiValidationError(
            f"Action {action_id!r}: {name} must be a JSON Pointer starting with"
            f" '/', got {value!r}."
        )
    return value


def _action_context(action_id: str, raw: Any) -> dict[str, str]:
    """Validates an action's ``context`` map of names to JSON Pointers."""
    if raw is None:
        return {}
    if not isinstance(raw, Mapping):
        raise A2uiValidationError(
            f"Action {action_id!r}: context must be an object, got {raw!r}."
        )
    return {
        str(name): _action_pointer(action_id, f"context[{name!r}]", pointer)
        for name, pointer in raw.items()
    }


def _action_style(action_id: str, raw: Any) -> ActionStyle | None:
    """Parses an action's optional ``style`` into an `ActionStyle`."""
    if raw is None:
        return None
    try:
        return ActionStyle(raw)
    except ValueError:
        choices = ", ".join(repr(s.value) for s in ActionStyle)
        raise A2uiValidationError(
            f"Action {action_id!r}: style must be one of {choices}, got {raw!r}."
        ) from None


@dataclass(frozen=True)
class ActionSpec:
    """One action button declared for a decision-bound surface.

    Attributes:
        id: Event name the agent receives when the action fires.
        label: Button text; presentational only.
        context: Event context, as non-blank names mapped to RFC 6901 JSON Pointers.
        style: Optional presentational emphasis.
    """

    id: str
    label: str
    scope: str | None = None
    key: str | None = None
    context: Mapping[str, str] = field(default_factory=dict, hash=False)
    style: ActionStyle | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise A2uiValidationError("Action id must be a non-empty string.")
        if not isinstance(self.label, str) or not self.label.strip():
            raise A2uiValidationError(
                f"Action {self.id!r}: label must be a non-empty string."
            )
        if self.scope is not None:
            _validate_rfc6901_pointer(self.scope, label=f"Action {self.id!r}: scope")
        if not isinstance(self.context, Mapping):
            raise A2uiValidationError(
                f"Action {self.id!r}: context must be a mapping, got"
                f" {type(self.context).__name__}."
            )
        cleaned_context: dict[str, str] = {}
        for ctx_key, ctx_ptr in self.context.items():
            if not isinstance(ctx_key, str) or not ctx_key.strip():
                raise A2uiValidationError(
                    f"Action {self.id!r}: context key must be a non-empty string,"
                    f" got {ctx_key!r}."
                )
            cleaned_context[ctx_key] = _validate_rfc6901_pointer(
                ctx_ptr, label=f"Action {self.id!r}: context pointer for {ctx_key!r}"
            )
        object.__setattr__(self, "context", dict(cleaned_context))

    @classmethod
    def from_block_value(
        cls, action_id: str, value: str | Mapping[str, Any]
    ) -> ActionSpec:
        """Builds an `ActionSpec` from one entry of the block's ``actions`` map.

        Args:
            action_id: The map key, used as the event name.
            value: Either the label string, or an options object with
                ``label`` (required) and optional ``scope``, ``key``,
                ``context``, and ``style``.

        Raises:
            A2uiValidationError: If the id or label is empty, the value is
                neither a string nor an object, an option key is unknown, or
                an option value is malformed.
        """
        if isinstance(value, str):
            return cls(id=action_id, label=value)
        if not isinstance(value, Mapping):
            raise A2uiValidationError(
                f"Action {action_id!r}: value must be a label string or an"
                f" options object, got {type(value).__name__}."
            )
        unknown = sorted(set(value) - _ACTION_OPTION_KEYS)
        if unknown:
            raise A2uiValidationError(
                f"Action {action_id!r}: unknown option keys {unknown}; allowed"
                f" keys are {sorted(_ACTION_OPTION_KEYS)}."
            )
        label = value.get("label")
        if not isinstance(label, str) or not label.strip():
            raise A2uiValidationError(
                f"Action {action_id!r}: label is required and must be a non-empty"
                " string."
            )
        scope = value.get("scope")
        key = value.get("key")
        return cls(
            id=action_id,
            label=label,
            scope=None if scope is None else _action_pointer(action_id, "scope", scope),
            key=None if key is None else str(key),
            context=_action_context(action_id, value.get("context")),
            style=_action_style(action_id, value.get("style")),
        )


@dataclass(frozen=True)
class ExpressSurfaceSpec:
    """One registered Express template surface shared by cascade routing and binding.

    Attributes:
        id: Stable unique identifier used as the decision candidate label.
        description: Short natural-language description shown to the decision
            model so it can match user intent or tool output to this template.
        dsl: A2UI Express DSL source for this template.
        catalog_id: Optional target catalog identifier used to compile `dsl`.
        required_paths: RFC 6901 JSON Pointer paths required in the payload.
    """

    id: str
    description: str
    dsl: str
    catalog_id: str | None = None
    required_paths: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise A2uiValidationError(
                "ExpressSurfaceSpec.id must be a non-empty string."
            )
        if not isinstance(self.description, str) or not self.description.strip():
            raise A2uiValidationError(
                f"ExpressSurfaceSpec {self.id!r}: description must be a non-empty"
                " string."
            )
        if not isinstance(self.dsl, str) or not self.dsl.strip():
            raise A2uiValidationError(
                f"ExpressSurfaceSpec {self.id!r}: dsl must be a non-empty string."
            )
        if self.catalog_id is not None and (
            not isinstance(self.catalog_id, str) or not self.catalog_id.strip()
        ):
            raise A2uiValidationError(
                f"ExpressSurfaceSpec {self.id!r}: catalog_id must be a non-empty"
                f" string or None, got {self.catalog_id!r}."
            )
        if not isinstance(self.required_paths, Sequence) or isinstance(
            self.required_paths, (str, bytes, bytearray)
        ):
            raise A2uiValidationError(
                "ExpressSurfaceSpec.required_paths must be a sequence of JSON"
                f" Pointers, got {type(self.required_paths).__name__}."
            )
        validated_paths = [
            _validate_rfc6901_pointer(
                ptr, label=f"ExpressSurfaceSpec {self.id!r}: required_paths entry"
            )
            for ptr in self.required_paths
        ]
        object.__setattr__(self, "required_paths", tuple(validated_paths))


DecisionErrorCode: TypeAlias = Literal[
    "DECISION_MODEL_ERROR",
    "DECISION_TIMEOUT",
    "DECISION_BACKEND_ERROR",
    "DECISION_CONTRACT_ERROR",
    "DECISION_INVALID_OPTION",
]


class DecisionModelError(A2uiError):
    """Raised when a decision model fails, times out, or returns invalid answers.

    Attributes:
        code: Structured machine-readable error code.
        cause: The underlying exception, when there is one.
    """

    def __init__(
        self,
        message: str,
        *,
        code: DecisionErrorCode = "DECISION_MODEL_ERROR",
        cause: BaseException | None = None,
    ) -> None:
        super().__init__(message, code=code)
        self.cause = cause
