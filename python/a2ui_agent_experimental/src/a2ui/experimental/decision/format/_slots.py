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

"""Tier-1 slot planning, gate/variant batch construction, and answer decoding."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
import json
import math
from typing import Any, Literal, TypeAlias

from .. import (
    ActionSpec,
    CatalogDecisionGraph,
    ComponentKey,
    ComponentNodeSpec,
    ComponentSlot,
    DecisionAnswer,
    DecisionQuestion,
    PointerSummary,
    QuestionKind,
    SlotKind,
)
from .._internal import _quote_prompt_value
from ..binder._slots import _enum_omit_option, resolve_json_pointer
from ..gated import GatedTemplateSpec, GateSpec, VariantGroupSpec
from .block import ComponentSlotHints, DecisionBlock

_MAX_LIST_CANDIDATES = 12
_MAX_ARRAY_EXPANDED_ITEMS = 24
_MAX_VALUES_CHARS = 4000
_TRUNCATED_SUFFIX = "... [truncated]"
_INCLUDE_THRESHOLD = 0.5
_STRUCTURAL_SLOT_KINDS = frozenset(
    {SlotKind.CHILD, SlotKind.CHILD_LIST, SlotKind.NAMED_CHILD_ARRAY}
)
# Value types of the v1.0 common `Dynamic*` binding types, keyed by type name.
_DYNAMIC_VALUE_TYPES: Mapping[str, str] = {
    "DynamicString": "string",
    "DynamicNumber": "number",
    "DynamicBoolean": "boolean",
    "DynamicStringList": "array",
}
_ACTION_TYPE_NAME = "Action"

SlotMode: TypeAlias = Literal[
    "pointer",
    "literal",
    "action",
    "boolean",
    "enum",
    "pointer_list",
    "action_list",
    "string_list",
    "labels",
    "missing",
]


@dataclass(frozen=True)
class TurnContext:
    """Redacted data, pointers, and prompt state shared by every tier."""

    block: DecisionBlock
    data: dict[str, Any]
    pointers: tuple[PointerSummary, ...]
    actions: Mapping[str, ActionSpec]
    signature: tuple[Any, ...]
    state_text: str


@dataclass(frozen=True)
class SlotPlan:
    """How one unset slot of one template component is bound in Call 2."""

    comp_index: int
    slot: ComponentSlot
    mode: SlotMode
    questions: tuple[DecisionQuestion, ...] = ()
    candidates: tuple[str, ...] = ()
    labels: tuple[str, ...] = ()
    enum_values: Mapping[str, Any] = field(default_factory=dict)
    integer: bool = False
    label_source_slot: str | None = None
    array_template_target: tuple[str, str, str | None] | None = None
    omit_option: str | None = None


@dataclass(frozen=True)
class BoundSlot:
    """A decoded slot value, the labels of its list items, and its reactivity."""

    value: Any
    labels: tuple[str, ...] = ()
    reactive: bool = True
    selected_paths: tuple[str, ...] = ()


def format_state(
    block: DecisionBlock, pointers: Sequence[PointerSummary], data: Mapping[str, Any]
) -> str:
    """Formats the Call-2 `DecisionBatch.state` text from redacted data only."""
    lines = [f"Intent: {_quote_prompt_value(block.intent)}"]
    if block.title:
        lines.append(f"Title: {_quote_prompt_value(block.title)}")
    if block.summary:
        lines.append(f"Summary: {_quote_prompt_value(block.summary)}")
    if block.layout:
        lines.append(f"Layout hints: {json.dumps(list(block.layout))}")
    if block.actions:
        lines.append(
            "Actions: "
            + ", ".join(
                f"{_quote_prompt_value(a.id)} ({_quote_prompt_value(a.label)})"
                for a in block.actions
            )
        )
    lines.append("Payload pointers:")
    mutable_set = frozenset(block.mutable_paths)
    for ptr in pointers:
        mut = ", mutable=true" if ptr.path in mutable_set else ""
        lines.append(
            f"- {_quote_prompt_value(ptr.path)} ({ptr.value_type}/{ptr.semantic_type},"
            f" label={_quote_prompt_value(ptr.label)}{mut})"
        )
    values = json.dumps(data, ensure_ascii=False, default=str)
    if len(values) > _MAX_VALUES_CHARS:
        values = (
            values[: _MAX_VALUES_CHARS - len(_TRUNCATED_SUFFIX)] + _TRUNCATED_SUFFIX
        )
    lines.append(f"Values: {values}")
    return "\n".join(lines)


def _find_property_schema(schema: Any, name: str) -> Mapping[str, Any] | None:
    """Finds the property schema `name` in `schema` or its `allOf` branches."""
    if not isinstance(schema, Mapping):
        return None
    props = schema.get("properties")
    if isinstance(props, Mapping) and isinstance(props.get(name), Mapping):
        found: Mapping[str, Any] = props[name]
        return found
    for branch in schema.get("allOf") or ():
        nested = _find_property_schema(branch, name)
        if nested is not None:
            return nested
    return None


def _ref_type_name(schema: Any) -> str | None:
    """Returns the last segment of a `$ref`, such as `DynamicString`."""
    if isinstance(schema, Mapping) and isinstance(schema.get("$ref"), str):
        return str(schema["$ref"]).rsplit("/", 1)[-1]
    return None


def _array_item_kind(prop: Mapping[str, Any] | None) -> tuple[str, str | None]:
    """Classifies an array property's items as pointers, actions, or string lists."""
    items = prop.get("items") if prop is not None else None
    if not isinstance(items, Mapping):
        return "", None
    type_name = _ref_type_name(items)
    if type_name == _ACTION_TYPE_NAME:
        return "action_list", None
    if type_name is not None and type_name in _DYNAMIC_VALUE_TYPES:
        return "pointer_list", _DYNAMIC_VALUE_TYPES[type_name]
    if items.get("type") == "string":
        return "string_list", "array"
    return "", None


def _pointer_matches(ptr: PointerSummary, value_type: str | None, data: Any) -> bool:
    """Returns whether `ptr` can bind a slot of `value_type`."""
    if ptr.value_type == "object":
        return False
    if value_type in (None, "any"):
        return ptr.value_type != "array"
    if ptr.value_type != value_type:
        return False
    if value_type == "array":
        found, value = resolve_json_pointer(data, ptr.path)
        return (
            found
            and isinstance(value, list)
            and all(isinstance(item, str) for item in value)
        )
    return True


def _pointer_option_text(ptr: PointerSummary, *, mutable: bool = False) -> str:
    mut = ", mutable=true" if mutable else ""
    return (
        f"{_quote_prompt_value(ptr.path)} ({ptr.semantic_type},"
        f" label={_quote_prompt_value(ptr.label)}{mut})"
    )


def _action_wire_value(action: ActionSpec) -> dict[str, Any]:
    """Serializes `action` into an A2UI v1.0 `Action` event value."""
    event: dict[str, Any] = {"name": action.id}
    if action.context:
        event["context"] = {k: {"@path": v} for k, v in action.context.items()}
    return {"event": event}


def _choice(question: DecisionQuestion, answers: Mapping[str, DecisionAnswer]) -> str:
    """Returns the chosen option of a `CHOICE` answer, or "" for none."""
    answer = answers.get(question.id)
    if answer is None:
        return ""
    chosen, prob = answer.top()
    if chosen not in question.options or not math.isfinite(prob) or prob <= 0.0:
        return ""
    return chosen


def _included(
    question: DecisionQuestion, answers: Mapping[str, DecisionAnswer]
) -> bool:
    answer = answers.get(question.id)
    return (
        answer is not None
        and math.isfinite(answer.yes)
        and answer.yes >= _INCLUDE_THRESHOLD
    )


def _desc(slot: ComponentSlot) -> str:
    return f" ({slot.description})" if slot.description else ""


def _missing(idx: int, slot: ComponentSlot) -> SlotPlan | None:
    """Marks a required slot unbindable; leaves an optional one unset."""
    return (
        SlotPlan(comp_index=idx, slot=slot, mode="missing") if slot.required else None
    )


def _boolean_plan(idx: int, slot: ComponentSlot, qid: str) -> SlotPlan:
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.BOOLEAN,
        prompt=f"Should '{slot.name}' be true?{_desc(slot)}",
    )
    return SlotPlan(comp_index=idx, slot=slot, mode="boolean", questions=(question,))


def _enum_plan(idx: int, slot: ComponentSlot, qid: str) -> SlotPlan | None:
    if not slot.enum_values:
        return _missing(idx, slot)
    values = {str(v): v for v in slot.enum_values}
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.CHOICE,
        prompt=f"Which value fits '{slot.name}'?{_desc(slot)}",
        options=tuple(values),
        allow_none=False,
    )
    return SlotPlan(
        comp_index=idx,
        slot=slot,
        mode="enum",
        questions=(question,),
        enum_values=values,
    )


def _array_candidate_option(
    ptr: PointerSummary, data: Any
) -> tuple[str, str, str] | None:
    """Formats one whole-array candidate for a pointer list slot."""
    found, value = resolve_json_pointer(data, ptr.path)
    if not found or not isinstance(value, list) or not value:
        return None
    if ptr.element_keys:
        raw_keys = [k for k in ptr.element_keys if k.lower() != "id"] or list(
            ptr.element_keys
        )
        keys = ", ".join(_quote_prompt_value(k) for k in raw_keys)
        desc = f"list of {len(value)} items ({keys})"
    else:
        desc = f"list of {len(value)} items"
    return (
        ptr.path,
        ptr.label,
        (
            f"{_quote_prompt_value(ptr.path)} ({desc},"
            f" label={_quote_prompt_value(ptr.label)})"
        ),
    )


def _list_items(
    kind: str,
    value_type: str | None,
    ctx: TurnContext,
    *,
    allow_numeric_as_string: bool = False,
) -> list[tuple[str, str, str]]:
    """Returns `(candidate, label, option text)` for a pointer or action list."""
    if kind == "pointer_list":
        mutable_set = frozenset(ctx.block.mutable_paths)
        items: list[tuple[str, str, str]] = []
        for p in ctx.pointers:
            matches = _pointer_matches(p, value_type, ctx.data) or (
                allow_numeric_as_string
                and value_type == "string"
                and p.value_type == "number"
            )
            if matches:
                items.append((
                    p.path,
                    p.label,
                    _pointer_option_text(p, mutable=p.path in mutable_set),
                ))
            elif p.value_type == "array" and value_type in (None, "any", "string"):
                arr_opt = _array_candidate_option(p, ctx.data)
                if arr_opt is not None:
                    items.append(arr_opt)
            if len(items) >= _MAX_LIST_CANDIDATES:
                break
        return items[:_MAX_LIST_CANDIDATES]
    if kind == "action_list":
        return [
            (
                a.id,
                a.label,
                f"{_quote_prompt_value(a.id)}: {_quote_prompt_value(a.label)}",
            )
            for a in ctx.block.actions
        ]
    return []


def _pointer_plan(
    idx: int,
    slot: ComponentSlot,
    qid: str,
    mode: SlotMode,
    ctx: TurnContext,
    *,
    value_type_override: str | None = None,
) -> SlotPlan | None:
    expected_type = (
        value_type_override if value_type_override is not None else slot.value_type
    )
    matches = [p for p in ctx.pointers if _pointer_matches(p, expected_type, ctx.data)]
    if not matches:
        return _missing(idx, slot)
    mutable_set = frozenset(ctx.block.mutable_paths)
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.CHOICE,
        prompt=f"Which payload pointer fills '{slot.name}'?{_desc(slot)}",
        options=tuple(p.path for p in matches),
        option_texts=tuple(
            _pointer_option_text(p, mutable=p.path in mutable_set) for p in matches
        ),
        allow_none=not slot.required,
    )
    return SlotPlan(
        comp_index=idx,
        slot=slot,
        mode=mode,
        questions=(question,),
        integer=slot.is_integer,
    )


def _action_plan(
    idx: int, slot: ComponentSlot, qid: str, ctx: TurnContext
) -> SlotPlan | None:
    actions = ctx.block.actions
    if not actions:
        return _missing(idx, slot)
    options = tuple(a.id for a in actions)
    option_texts = tuple(
        f"{_quote_prompt_value(a.id)}: {_quote_prompt_value(a.label)}" for a in actions
    )
    allow_none = not slot.required
    omit_option: str | None = None
    if allow_none and "none" in options:
        omit_option = _enum_omit_option(options)
        options = (*options, omit_option)
        option_texts = (*option_texts, "Leave unset (no action)")
        allow_none = False
    question = DecisionQuestion(
        id=qid,
        kind=QuestionKind.CHOICE,
        prompt=f"Which action fires from '{slot.name}'?{_desc(slot)}",
        options=options,
        option_texts=option_texts,
        allow_none=allow_none,
    )
    return SlotPlan(
        comp_index=idx,
        slot=slot,
        mode="action",
        questions=(question,),
        omit_option=omit_option,
    )


def _list_plan(
    idx: int,
    slot: ComponentSlot,
    qid: str,
    prop: Mapping[str, Any] | None,
    ctx: TurnContext,
    *,
    hints: ComponentSlotHints | None,
) -> SlotPlan | None:
    """Plans one include question per pointer or action of a list slot."""
    if hints is not None and slot.name in hints.derived_label_slots:
        return SlotPlan(
            comp_index=idx,
            slot=slot,
            mode="labels",
            label_source_slot=hints.derived_label_slots[slot.name],
        )
    kind, value_type = _array_item_kind(prop)
    if kind == "string_list":
        return _pointer_plan(
            idx, slot, qid, "string_list", ctx, value_type_override="array"
        )
    allow_numeric = hints is not None and slot.name in hints.numeric_as_string_slots
    items = _list_items(
        kind,
        value_type,
        ctx,
        allow_numeric_as_string=allow_numeric,
    )
    if not items:
        return _missing(idx, slot)
    questions = tuple(
        DecisionQuestion(
            id=f"{qid}:{k}",
            kind=QuestionKind.BOOLEAN,
            prompt=f"Include {text} in '{slot.name}'?{_desc(slot)}",
        )
        for k, (_, _, text) in enumerate(items)
    )
    template_target = (
        hints.array_template_slots.get(slot.name) if hints is not None else None
    )
    return SlotPlan(
        comp_index=idx,
        slot=slot,
        mode="pointer_list" if kind == "pointer_list" else "action_list",
        questions=questions,
        candidates=tuple(item[0] for item in items),
        labels=tuple(item[1] for item in items),
        array_template_target=template_target,
    )


def _plan_slot(
    idx: int,
    slot: ComponentSlot,
    is_macro: bool,
    schema: Any,
    ctx: TurnContext,
    *,
    hints: ComponentSlotHints | None,
) -> SlotPlan | None:
    """Plans how one slot is bound, or returns None to leave it unset."""
    qid = f"slot:{idx}:{slot.name}"
    if slot.kind is SlotKind.ACTION:
        return _action_plan(idx, slot, qid, ctx)
    if slot.kind is SlotKind.DATA_VALUE:
        return _pointer_plan(idx, slot, qid, "pointer", ctx)
    if slot.kind is SlotKind.LITERAL_PRIMITIVE:
        if slot.value_type == "boolean":
            return _boolean_plan(idx, slot, qid) if slot.required else None
        if not slot.required and not is_macro:
            return None
        return _pointer_plan(idx, slot, qid, "literal", ctx)
    if slot.kind is SlotKind.STATIC_ENUM:
        return _enum_plan(idx, slot, qid) if slot.required else None
    if slot.kind is SlotKind.STRUCTURED:
        prop = _find_property_schema(schema, slot.name)
        return _list_plan(idx, slot, qid, prop, ctx, hints=hints)
    return None


def _managed_template_slots(hints: ComponentSlotHints | None) -> frozenset[str]:
    if hints is None:
        return frozenset()
    managed: set[str] = set()
    for path_slot, fields_slot, labels_slot in hints.array_template_slots.values():
        managed.add(path_slot)
        managed.add(fields_slot)
        if labels_slot is not None:
            managed.add(labels_slot)
    return frozenset(managed)


def plan_template_slots(
    template: GatedTemplateSpec,
    surface_cid: str,
    ctx: TurnContext,
    *,
    graph: CatalogDecisionGraph,
    schemas: Mapping[ComponentKey, Any],
    macro_names_by_cid: Mapping[str, frozenset[str]],
    slot_hints_by_cid: Mapping[str, Mapping[str, ComponentSlotHints]],
) -> list[SlotPlan]:
    """Plans a binding for every slot the template leaves unset."""
    plans: list[SlotPlan] = []
    for idx, comp in enumerate(template.components):
        comp_type = comp.get("component")
        raw_cid = comp.get("@catalogId") or comp.get("catalogId")
        cid = raw_cid if isinstance(raw_cid, str) and raw_cid else surface_cid
        if not isinstance(comp_type, str):
            continue
        node: ComponentNodeSpec | None = graph.get_component_by_key((cid, comp_type))
        if node is None:
            continue
        is_macro = node.name in macro_names_by_cid.get(cid, frozenset())
        schema = schemas.get((cid, node.name))
        hints = slot_hints_by_cid.get(cid, {}).get(node.name)
        managed = _managed_template_slots(hints)
        for slot in node.slots:
            if (
                slot.name in comp
                or slot.kind in _STRUCTURAL_SLOT_KINDS
                or slot.name in managed
            ):
                continue
            plan = _plan_slot(idx, slot, is_macro, schema, ctx, hints=hints)
            if plan is not None:
                plans.append(plan)
    return plans


def _decode_literal(plan: SlotPlan, path: str, data: Any) -> BoundSlot | None:
    """Copies the literal string or number at `path` for a literal slot."""
    found, value = resolve_json_pointer(data, path)
    if not found or isinstance(value, bool):
        return None
    if plan.slot.value_type == "string" and isinstance(value, str):
        return BoundSlot(value, reactive=False)
    if plan.slot.value_type == "number" and isinstance(value, (int, float)):
        if not math.isfinite(value):
            return None
        if plan.integer:
            return (
                BoundSlot(int(value), reactive=False) if value == int(value) else None
            )
        return BoundSlot(value, reactive=False)
    return None


def _extract_object_array_fields(
    path: str, data: Any, block_labels: Mapping[str, str]
) -> tuple[list[str], list[str]] | None:
    """Extracts `(relative_field_names, display_labels)` for an array of objects."""
    found, value = resolve_json_pointer(data, path)
    if not found or not isinstance(value, list) or not value:
        return None
    if not all(isinstance(elem, Mapping) for elem in value):
        return None
    scalar_keys: list[str] = []
    seen: set[str] = set()
    for elem in value:
        for k, v in elem.items():
            if (
                isinstance(k, str)
                and k not in seen
                and isinstance(v, (str, int, float))
                and not isinstance(v, bool)
            ):
                seen.add(k)
                scalar_keys.append(k)
    non_id = [k for k in scalar_keys if k.lower() != "id"]
    keys = non_id or scalar_keys
    if not keys:
        return None
    escaped_keys: list[str] = []
    labels: list[str] = []
    for key in keys:
        if not key:
            continue
        escaped = key.replace("~", "~0").replace("/", "~1")
        lbl = (
            block_labels.get(f"{path}/0/{escaped}")
            or block_labels.get(f"{path}/{escaped}")
            or key.replace("_", " ").strip().title()
        )
        escaped_keys.append(escaped)
        labels.append(lbl)
    if not escaped_keys:
        return None
    return escaped_keys, labels


def _expand_array_candidate(
    path: str, label: str, data: Any, block_labels: Mapping[str, str]
) -> list[tuple[str, str]] | None:
    """Expands an array pointer into `(leaf_path, display_label)` pairs, or None."""
    found, value = resolve_json_pointer(data, path)
    if not found or not isinstance(value, list):
        return None
    expanded: list[tuple[str, str]] = []
    for idx, elem in enumerate(value):
        if isinstance(elem, (str, int, float)) and not isinstance(elem, bool):
            elem_path = f"{path}/{idx}"
            elem_label = block_labels.get(elem_path) or f"{label} {idx + 1}"
            expanded.append((elem_path, elem_label))
        elif isinstance(elem, Mapping):
            scalar_keys = [
                k
                for k, v in elem.items()
                if isinstance(k, str)
                and isinstance(v, (str, int, float))
                and not isinstance(v, bool)
            ]
            non_id = [k for k in scalar_keys if k.lower() != "id"]
            keys = non_id or scalar_keys
            for key in keys:
                escaped = key.replace("~", "~0").replace("/", "~1")
                elem_path = f"{path}/{idx}/{escaped}"
                elem_label = block_labels.get(elem_path) or f"{label} {idx + 1}: {key}"
                expanded.append((elem_path, elem_label))
        if len(expanded) >= _MAX_ARRAY_EXPANDED_ITEMS:
            break
    return expanded[:_MAX_ARRAY_EXPANDED_ITEMS]


def _decode_list(
    plan: SlotPlan, answers: Mapping[str, DecisionAnswer], ctx: TurnContext
) -> BoundSlot | None:
    """Decodes per-item include questions of a pointer or action list slot."""
    values: list[Any] = []
    labels: list[str] = []
    selected_paths: list[str] = []
    expanded_any = False
    for question, candidate, label in zip(
        plan.questions, plan.candidates, plan.labels, strict=True
    ):
        if not _included(question, answers):
            continue
        selected_paths.append(candidate)
        if plan.mode == "pointer_list":
            expanded = _expand_array_candidate(
                candidate, label, ctx.data, ctx.block.labels
            )
            if expanded is not None:
                expanded_any = True
                for leaf_path, leaf_label in expanded:
                    labels.append(leaf_label)
                    values.append({"@path": leaf_path})
                continue
        labels.append(label)
        values.append(
            {"@path": candidate} if plan.mode == "pointer_list" else candidate
        )
    if not values:
        return None
    return BoundSlot(
        values,
        labels=tuple(labels),
        reactive=not expanded_any,
        selected_paths=tuple(selected_paths),
    )


def _decode_slot(
    plan: SlotPlan, answers: Mapping[str, DecisionAnswer], ctx: TurnContext
) -> BoundSlot | None:
    """Decodes one slot plan into a bound value, or None when left unset."""
    if plan.mode in ("missing", "labels"):
        return None
    if plan.mode in ("pointer_list", "action_list"):
        bound = _decode_list(plan, answers, ctx)
        if bound is None or plan.mode == "pointer_list":
            return bound
        return replace(
            bound, value=[_action_wire_value(ctx.actions[a]) for a in bound.value]
        )
    question = plan.questions[0]
    if plan.mode == "boolean":
        return BoundSlot(_included(question, answers))
    chosen = _choice(question, answers)
    if not chosen or (plan.omit_option is not None and chosen == plan.omit_option):
        return None
    if plan.mode == "pointer":
        return BoundSlot({"@path": chosen}, selected_paths=(chosen,))
    if plan.mode == "string_list":
        found, value = resolve_json_pointer(ctx.data, chosen)
        if (
            not found
            or not isinstance(value, list)
            or not all(isinstance(el, str) for el in value)
        ):
            return None
        return BoundSlot(list(value), reactive=False, selected_paths=(chosen,))
    if plan.mode == "action":
        action = ctx.actions[chosen]
        return BoundSlot(_action_wire_value(action), labels=(action.label,))
    if plan.mode == "enum":
        return BoundSlot(plan.enum_values.get(chosen, chosen))
    return _decode_literal(plan, chosen, ctx.data)


def _derive_labels(
    slots: Mapping[str, BoundSlot],
    source_slot_name: str,
    ctx: TurnContext,
) -> BoundSlot | None:
    """Derives literal labels from the declared `source_slot_name`, never falling through."""
    paired = slots.get(source_slot_name)
    if paired is None:
        return None
    if isinstance(paired.value, list) and paired.labels:
        return BoundSlot(list(paired.labels), reactive=paired.reactive)
    if isinstance(paired.value, Mapping) and isinstance(paired.value.get("@path"), str):
        found, raw_val = resolve_json_pointer(ctx.data, str(paired.value["@path"]))
        if (
            found
            and isinstance(raw_val, list)
            and raw_val
            and all(isinstance(item, str) for item in raw_val)
        ):
            return BoundSlot(list(raw_val), reactive=False)
    return None


def decode_components(
    template: GatedTemplateSpec,
    plans: Sequence[SlotPlan],
    answers: Mapping[str, DecisionAnswer],
    ctx: TurnContext,
) -> tuple[dict[str, dict[str, BoundSlot]], set[str]]:
    """Decodes slot answers per component ID and lists unbindable components."""
    bound: dict[str, dict[str, BoundSlot]] = {}
    failed: set[str] = set()
    array_template_satisfied: set[tuple[str, str]] = set()
    for plan in plans:
        comp_id = str(template.components[plan.comp_index].get("id"))
        value = _decode_slot(plan, answers, ctx)
        if value is None:
            continue
        if plan.array_template_target is not None and len(value.selected_paths) == 1:
            array_path = value.selected_paths[0]
            extracted = _extract_object_array_fields(
                array_path, ctx.data, ctx.block.labels
            )
            if extracted is not None:
                fields, field_labels = extracted
                path_slot, fields_slot, labels_slot = plan.array_template_target
                comp_slots = bound.setdefault(comp_id, {})
                comp_slots[path_slot] = BoundSlot(array_path, reactive=True)
                comp_slots[fields_slot] = BoundSlot(fields, reactive=True)
                if labels_slot is not None:
                    comp_slots[labels_slot] = BoundSlot(field_labels, reactive=True)
                array_template_satisfied.add((comp_id, plan.slot.name))
                continue
        bound.setdefault(comp_id, {})[plan.slot.name] = value
    for plan in plans:
        comp_id = str(template.components[plan.comp_index].get("id"))
        slots = bound.setdefault(comp_id, {})
        if plan.mode == "labels" and plan.label_source_slot is not None:
            derived = _derive_labels(slots, plan.label_source_slot, ctx)
            if derived is not None:
                slots[plan.slot.name] = derived
        if (
            plan.slot.required
            and plan.slot.name not in slots
            and (comp_id, plan.slot.name) not in array_template_satisfied
        ):
            failed.add(comp_id)
    return bound, failed


def is_reactive_value(value: Any) -> bool:
    """Returns whether a binder value follows the data model (pointers, actions)."""
    if isinstance(value, Mapping):
        return "@path" in value or "event" in value
    if isinstance(value, list):
        return all(is_reactive_value(item) for item in value)
    return isinstance(value, bool)


def gate_pruned_ids(
    gates: Sequence[GateSpec], answers: Mapping[str, DecisionAnswer]
) -> set[str]:
    """Returns the IDs of gated components whose gate stayed closed."""
    pruned: set[str] = set()
    for idx, gate in enumerate(gates):
        answer = answers.get(f"gate:{idx}")
        yes = answer.yes if answer is not None else 0.0
        if not math.isfinite(yes) or yes < gate.threshold:
            pruned.add(gate.component_id)
    return pruned


def _variant_winner(
    group: VariantGroupSpec, answer: DecisionAnswer | None
) -> str | None:
    """Returns the winning option name, or None when the group shows no option."""
    names = [opt.name for opt in group.options]
    probs = answer.distribution.probabilities if answer is not None else {}
    chosen, prob = answer.top() if answer is not None else ("", 0.0)
    if chosen in names and math.isfinite(prob) and prob >= group.min_confidence:
        return chosen
    if group.allow_none:
        return None
    return max(names, key=lambda n: probs.get(n, 0.0))


def variant_pruned_ids(
    groups: Sequence[VariantGroupSpec], answers: Mapping[str, DecisionAnswer]
) -> set[str]:
    """Returns the IDs of the variant options that lost their group's choice."""
    pruned: set[str] = set()
    for idx, group in enumerate(groups):
        winner = _variant_winner(group, answers.get(f"variant:{idx}"))
        pruned.update(opt.component_id for opt in group.options if opt.name != winner)
    return pruned


def gate_questions(
    gates: Sequence[GateSpec], groups: Sequence[VariantGroupSpec]
) -> list[DecisionQuestion]:
    """Builds `BOOLEAN` gate and `CHOICE` variant questions with positional IDs."""
    questions = [
        DecisionQuestion(
            id=f"gate:{idx}", kind=QuestionKind.BOOLEAN, prompt=gate.condition
        )
        for idx, gate in enumerate(gates)
    ]
    for idx, group in enumerate(groups):
        questions.append(
            DecisionQuestion(
                id=f"variant:{idx}",
                kind=QuestionKind.CHOICE,
                prompt=group.prompt,
                options=tuple(opt.name for opt in group.options),
                option_texts=tuple(
                    f"{opt.name}: {opt.description}" for opt in group.options
                ),
                allow_none=group.allow_none,
            )
        )
    return questions
