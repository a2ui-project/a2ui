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

"""Slot questions of `ToolPointerBinder` and the decoding of their answers."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import math
import re
from typing import Any

from a2ui.experimental.decision import (
    ActionSpec,
    ComponentSlot,
    DecisionAnswer,
    DecisionModelError,
    DecisionQuestion,
    PointerSummary,
    QuestionKind,
    SlotKind,
)

from .._internal import _quote_prompt_value
from ._targets import TargetSpec

# An array index in a JSON Pointer (RFC 6901, section 4): ASCII digits with no
# leading zero, as `a2ui.core`'s `DataModel` reads it.
_ARRAY_INDEX_RE = re.compile(r"0|[1-9][0-9]*", re.ASCII)

# The option that leaves an optional enum slot unset when the enum has a
# "none" value of its own, so the question's implicit "none" cannot be used.
_ENUM_OMIT_OPTION = "(unset)"


def _is_sequence(value: Any) -> bool:
    """Returns whether `value` is a sequence other than a string or bytes."""
    return isinstance(value, Sequence) and not isinstance(
        value, (str, bytes, bytearray)
    )


def _step_json_pointer(current: Any, segment: str) -> tuple[bool, Any]:
    """Advances one unescaped RFC 6901 segment over a mapping or sequence."""
    if isinstance(current, Mapping):
        return (True, current[segment]) if segment in current else (False, None)
    if _is_sequence(current) and _ARRAY_INDEX_RE.fullmatch(segment):
        idx = int(segment)
        if idx < len(current):
            return True, current[idx]
    return False, None


def resolve_json_pointer(data: Any, pointer: str) -> tuple[bool, Any]:
    """Resolves an RFC 6901 JSON Pointer against `data`, returning `(found, value)`.

    As in `a2ui.core`'s `DataModel`, both ``""`` and ``"/"`` address the root.
    """
    if not pointer or pointer == "/":
        return True, data
    if not pointer.startswith("/"):
        return False, None
    current: Any = data
    for raw_seg in pointer[1:].split("/"):
        seg = raw_seg.replace("~1", "/").replace("~0", "~")
        found, current = _step_json_pointer(current, seg)
        if not found:
            return False, None
    return True, current


def _is_integer_value(value: Any) -> bool:
    """Returns True if `value` is an int (not bool) or an integral float."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and value.is_integer()


def _is_string_list_pointer(ptr: PointerSummary, data_model: Mapping[str, Any]) -> bool:
    """Returns whether `ptr` addresses an array whose elements are all strings."""
    if ptr.element_keys:
        return False
    found, value = resolve_json_pointer(data_model, ptr.path)
    return found and _is_sequence(value) and all(isinstance(el, str) for el in value)


def _matches_enum_value(value: Any, enum_values: Sequence[Any]) -> bool:
    """Returns whether `value` matches an entry in `enum_values` with strict type equality."""
    return any(type(value) is type(e) and value == e for e in enum_values)


def _pointer_matches_slot(
    ptr: PointerSummary,
    slot: ComponentSlot,
    data_model: Mapping[str, Any],
    *,
    integer_only: bool,
) -> bool:
    """Returns whether `ptr` is type-compatible with `slot`."""
    if slot.enum_values:
        found, val = resolve_json_pointer(data_model, ptr.path)
        if not found or not _matches_enum_value(val, slot.enum_values):
            return False
    expected = slot.value_type
    if expected in (None, "any"):
        return ptr.value_type != "object"
    if ptr.value_type != expected:
        return False
    if expected == "array":
        # The only array slot is a string list (`DynamicStringList`).
        return _is_string_list_pointer(ptr, data_model)
    if expected == "number":
        found, val = resolve_json_pointer(data_model, ptr.path)
        if (
            not found
            or isinstance(val, bool)
            or not isinstance(val, (int, float))
            or not math.isfinite(val)
        ):
            return False
        if integer_only:
            return _is_integer_value(val)
        return True
    return True


def _compatible_pointers(
    slot: ComponentSlot,
    pointers: Sequence[PointerSummary],
    data_model: Mapping[str, Any],
    *,
    integer_only: bool = False,
) -> list[tuple[str, str]]:
    """Collects `(path, description)` pairs compatible with `slot`."""
    matches: list[tuple[str, str]] = []
    seen_paths: set[str] = set()
    for ptr in pointers:
        if _pointer_matches_slot(ptr, slot, data_model, integer_only=integer_only):
            seen_paths.add(ptr.path)
            matches.append((
                ptr.path,
                (
                    f"{_quote_prompt_value(ptr.path)} ({ptr.semantic_type},"
                    f" label={_quote_prompt_value(ptr.label)})"
                ),
            ))
    if (
        slot.kind is SlotKind.DATA_VALUE
        and slot.value_type in ("string", "any", None)
        and not slot.enum_values
    ):
        for ptr in pointers:
            for sample_path in ptr.sample_pointers:
                if sample_path not in seen_paths:
                    seen_paths.add(sample_path)
                    matches.append((
                        sample_path,
                        f"{_quote_prompt_value(sample_path)} (sample image_url)",
                    ))
    return matches


def _build_pointer_slot_question(
    qid: str,
    node_name: str,
    target: TargetSpec,
    slot: ComponentSlot,
    desc_suffix: str,
    pointers: Sequence[PointerSummary],
    data_model: Mapping[str, Any],
) -> tuple[DecisionQuestion | None, bool]:
    """Builds a `CHOICE` question binding a data or literal primitive slot to a pointer."""
    integer_only = slot.name in target.integer_slots
    matches = _compatible_pointers(
        slot, pointers, data_model, integer_only=integer_only
    )
    if slot.kind is SlotKind.DATA_VALUE and slot.enum_values:
        seen = {opt for opt, _ in matches}
        for val in slot.enum_values:
            label = str(val)
            if label not in seen:
                seen.add(label)
                matches.append((label, f"{label} (static enum)"))
    if not matches:
        return None, not slot.required
    options = tuple(opt for opt, _ in matches)
    option_texts = tuple(text for _, text in matches)
    if "none" in options:
        allow_none = False
        if not slot.required:
            omit = _enum_omit_option(options)
            options += (omit,)
            option_texts += ("leave this property unset",)
    else:
        allow_none = not slot.required
    return (
        DecisionQuestion(
            id=qid,
            kind=QuestionKind.CHOICE,
            prompt=(
                f"Bind payload pointer for '{slot.name}' of '{node_name}'.{desc_suffix}"
            ),
            options=options,
            option_texts=option_texts,
            allow_none=allow_none,
        ),
        True,
    )


def _enum_omit_option(enum_values: Sequence[str]) -> str:
    """Returns an option label for "leave unset" that is not an enum value."""
    option = _ENUM_OMIT_OPTION
    while option in enum_values:
        option += "_"
    return option


def _build_enum_slot_question(
    qid: str, node_name: str, slot: ComponentSlot, desc_suffix: str
) -> DecisionQuestion:
    """Builds the `CHOICE` question that picks a `STATIC_ENUM` slot's value.

    A question's implicit "none" option means "leave the slot unset". When
    the enum has a "none" value of its own, the question offers that value
    as an ordinary option and, for an optional slot, a separate option that
    leaves the slot unset.
    """
    prompt = f"Select enum value for '{slot.name}' of '{node_name}'.{desc_suffix}"
    enum_strs = tuple(str(v) for v in slot.enum_values)
    if "none" not in enum_strs:
        return DecisionQuestion(
            id=qid,
            kind=QuestionKind.CHOICE,
            prompt=prompt,
            options=enum_strs,
            allow_none=not slot.required,
        )
    options = enum_strs
    option_texts: tuple[str, ...] = ()
    if not slot.required:
        options += (_enum_omit_option(enum_strs),)
        option_texts = enum_strs + ("leave this property unset",)
    return DecisionQuestion(
        id=qid,
        kind=QuestionKind.CHOICE,
        prompt=prompt,
        options=options,
        option_texts=option_texts,
        allow_none=False,
    )


def slot_question_id(target: TargetSpec, slot: ComponentSlot) -> str:
    """Returns the ID of the question that binds `slot` of `target`."""
    return f"bind:{target.target_key}:{slot.name}"


def build_slot_question(
    target: TargetSpec,
    slot: ComponentSlot,
    pointers: Sequence[PointerSummary],
    data_model: Mapping[str, Any],
    actions: Sequence[ActionSpec],
) -> tuple[DecisionQuestion | None, bool]:
    """Builds a `DecisionQuestion` for one component slot.

    Returns:
        `(question, eligible)`. `eligible` is False when a required slot has
        no valid candidate options.
    """
    node_name = target.node.name if target.node is not None else target.target_key
    qid = slot_question_id(target, slot)
    desc_suffix = f" ({slot.description})" if slot.description else ""

    if slot.kind is SlotKind.LITERAL_PRIMITIVE and slot.value_type == "boolean":
        return (
            DecisionQuestion(
                id=qid,
                kind=QuestionKind.BOOLEAN,
                prompt=(
                    f"Should boolean parameter '{slot.name}' of '{node_name}' be true?"
                    f"{desc_suffix}"
                ),
            ),
            True,
        )

    if slot.kind is SlotKind.STATIC_ENUM:
        if not slot.enum_values:
            return None, not slot.required
        return _build_enum_slot_question(qid, node_name, slot, desc_suffix), True

    if slot.kind is SlotKind.ACTION:
        if not actions:
            return None, not slot.required
        return (
            DecisionQuestion(
                id=qid,
                kind=QuestionKind.CHOICE,
                prompt=(
                    f"Select action for '{slot.name}' of '{node_name}'.{desc_suffix}"
                ),
                options=tuple(a.id for a in actions),
                option_texts=tuple(f"{a.id}: {a.label}" for a in actions),
                allow_none=not slot.required,
            ),
            True,
        )

    if slot.kind is SlotKind.STRUCTURED and not slot.required:
        return None, True

    return _build_pointer_slot_question(
        qid, node_name, target, slot, desc_suffix, pointers, data_model
    )


def _build_action_wire_value(action: ActionSpec) -> dict[str, Any]:
    """Serializes an `ActionSpec` into an A2UI v1.0 `Action` event dict."""
    event: dict[str, Any] = {"name": action.id}
    if action.context:
        event["context"] = {k: {"@path": v} for k, v in action.context.items()}
    return {"event": event}


def _decode_literal_primitive(
    target: TargetSpec,
    slot: ComponentSlot,
    chosen_path: str,
    data_model: Mapping[str, Any],
) -> tuple[bool, Any]:
    """Extracts a validated literal primitive value from `data_model` at `chosen_path`."""
    found, value = resolve_json_pointer(data_model, chosen_path)
    if not found:
        return False, None
    if slot.enum_values and not _matches_enum_value(value, slot.enum_values):
        return False, None
    if slot.value_type == "string":
        return (isinstance(value, str), value)
    if slot.value_type == "number":
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            return False, None
        if slot.name in target.integer_slots:
            if not _is_integer_value(value):
                return False, None
            return True, int(value)
        return True, value
    return False, None


def _decode_boolean_answer(
    question: DecisionQuestion, answer: DecisionAnswer, threshold: float
) -> bool:
    """Reads a `BOOLEAN` answer, rejecting one with no probability mass.

    Raises:
        DecisionModelError: If the answer gives neither "yes" nor "no" a
            positive probability.
    """
    probabilities = answer.distribution.probabilities
    yes_prob = probabilities.get("yes", 0.0)
    no_prob = probabilities.get("no", 0.0)
    if (
        not math.isfinite(yes_prob)
        or not math.isfinite(no_prob)
        or (yes_prob <= 0.0 and no_prob <= 0.0)
    ):
        raise DecisionModelError(
            f"Decision model gave no 'yes' or 'no' probability for '{question.id}'.",
            code="DECISION_CONTRACT_ERROR",
        )
    return answer.yes >= threshold


def _omission_option(slot: ComponentSlot, question: DecisionQuestion) -> str | None:
    """Returns the option of `question` that leaves `slot` unset, if any."""
    if question.allow_none:
        return "none"
    if slot.enum_values and not slot.required:
        enum_strs = tuple(str(v) for v in slot.enum_values)
        option = _enum_omit_option(enum_strs)
        if option in question.options:
            return option
    return None


def decode_slot_answer(
    target: TargetSpec,
    slot: ComponentSlot,
    question: DecisionQuestion | None,
    answer: DecisionAnswer | None,
    data_model: Mapping[str, Any],
    action_by_id: Mapping[str, ActionSpec],
    *,
    boolean_threshold: float,
) -> tuple[bool, bool, Any]:
    """Decodes one slot answer into `(ok, has_value, bound_value)`.

    `ok` is False when a required slot gets no value.

    Args:
        target: The target that owns `slot`.
        slot: The slot to bind.
        question: The question asked for the slot, or None when none was.
        answer: The model's answer to `question`, or None when there is none.
        data_model: The tool output that pointers resolve against.
        action_by_id: The actions available to bind, by ID.
        boolean_threshold: The "yes" probability at or above which a boolean
            slot is true.

    Raises:
        DecisionModelError: If the answer picks an option the question did
            not offer, or a boolean answer has no probability mass.
    """
    unset = (not slot.required), False, None
    if question is None or answer is None:
        return unset

    if question.kind is QuestionKind.BOOLEAN:
        return True, True, _decode_boolean_answer(question, answer, boolean_threshold)

    chosen, prob = answer.top()
    if (
        not chosen
        or not math.isfinite(prob)
        or prob <= 0.0
        or chosen == _omission_option(slot, question)
    ):
        return unset
    if chosen not in question.options:
        raise DecisionModelError(
            f"Decision model chose {chosen!r} for '{question.id}', which is not"
            " one of the offered options.",
            code="DECISION_INVALID_OPTION",
        )

    if slot.kind is SlotKind.STATIC_ENUM:
        raw_map = target.enum_value_map.get(slot.name)
        val = raw_map.get(chosen, chosen) if raw_map is not None else chosen
        return True, True, val

    if slot.kind is SlotKind.ACTION:
        action = action_by_id.get(chosen)
        if action is None:
            return unset
        return True, True, _build_action_wire_value(action)

    if slot.kind is SlotKind.DATA_VALUE:
        raw_map = target.enum_value_map.get(slot.name)
        if raw_map is not None and chosen in raw_map and not chosen.startswith("/"):
            return True, True, raw_map[chosen]
        return True, True, {"@path": chosen}

    ok, literal_val = _decode_literal_primitive(target, slot, chosen, data_model)
    if not ok:
        return unset
    return True, True, literal_val
