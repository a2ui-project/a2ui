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

"""JSON Pointer payload inspector for local decision-model A2UI synthesis."""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import lru_cache
import re
from types import MappingProxyType
from typing import Any, Literal, cast

from a2ui.core import A2uiValidationError

from ._warnings import experimental
from .models import SemanticType
from .semantic_types import (
    BasicEnglishTypeClassifier,
    PointerTypeClassifier,
    _split_key_tokens,
    humanize_key,
)

_DEFAULT_CLASSIFIER = BasicEnglishTypeClassifier()
_LETTER_DIGIT_SPLIT_RE = re.compile(r"([A-Za-z])([0-9])|([0-9])([A-Za-z])")

__all__ = [
    "DefaultSecretFilter",
    "PointerSummary",
    "PointerValueType",
    "inspect_pointers",
    "is_secret_pointer",
    "redact_payload",
    "split_pointer",
]

PointerValueType = Literal["string", "number", "boolean", "array", "object"]

# Keys that `a2ui.core`'s `DataModel` rejects in a JSON Pointer. A binding to
# a path through one of them fails on the renderer, so they are neither
# offered as pointers nor kept in a redacted payload.
_FORBIDDEN_POINTER_KEYS: frozenset[str] = frozenset(
    {"__proto__", "constructor", "prototype"}
)


@dataclass(frozen=True)
class PointerSummary:
    """Structural summary of a bindable JSON Pointer path in a data payload.

    `value_type` is the coarse JSON type; `semantic_type` and the fields after
    it carry the semantic classification and label for slot binding. They
    default so callers that only know the coarse type keep working.

    Attributes:
        path: RFC 6901 JSON Pointer path in the payload.
        value_type: Coarse JSON value type at `path`.
        element_keys: Escaped field names observed across object elements of an
            array.
        semantic_type: Fine-grained `SemanticType` classification for `path`.
        key: Last pointer segment, unescaped; derived from `path` when empty.
        label: Humanized display label derived from `key`.
        sample_pointers: Element-level pointers offered to single-value slots,
            such as ``"/photos/0/url"``.
    """

    path: str
    value_type: PointerValueType
    cardinality: int = 0
    element_keys: tuple[str, ...] = ()
    sample_type_by_key: Mapping[str, str] = field(default_factory=dict, hash=False)
    semantic_type: str = field(default=cast(str, None))
    mutable_hint: bool = False
    hints: Mapping[str, Any] = field(default_factory=dict, hash=False)
    parent: str | None = None
    key: str = ""
    label: str = ""
    sample_pointers: tuple[str, ...] = ()
    element_semantic_types: Mapping[str, str] = field(default_factory=dict, hash=False)

    def __post_init__(self) -> None:
        semantic_type_unset = self.semantic_type is None
        object.__setattr__(self, "element_keys", tuple(self.element_keys))
        object.__setattr__(self, "sample_type_by_key", dict(self.sample_type_by_key))
        object.__setattr__(
            self,
            "semantic_type",
            SemanticType.STRING
            if semantic_type_unset
            else _coerce_semantic_type(self.semantic_type),
        )
        object.__setattr__(self, "hints", dict(self.hints))
        object.__setattr__(self, "sample_pointers", tuple(self.sample_pointers))
        object.__setattr__(
            self, "element_semantic_types", dict(self.element_semantic_types)
        )
        parent_path, key = split_pointer(self.path)
        if self.parent is None:
            object.__setattr__(self, "parent", parent_path or None)
        if not self.key:
            object.__setattr__(self, "key", key)
        if not self.label:
            object.__setattr__(self, "label", humanize_key(self.key))


def _escape_pointer_segment(key: str) -> str:
    """Escapes a single JSON object key for an RFC 6901 JSON Pointer."""
    return key.replace("~", "~0").replace("/", "~1")


def _unescape_pointer_segment(segment: str) -> str:
    """Reverses `_escape_pointer_segment` for a single pointer segment."""
    return segment.replace("~1", "/").replace("~0", "~")


def split_pointer(path: str) -> tuple[str, str]:
    """Splits a JSON Pointer into its parent pointer and unescaped last key.

    ``"/a/b~1c"`` becomes ``("/a", "b/c")``; a relative key such as ``"name"``
    becomes ``("", "name")``; the root pointer ``""`` becomes ``("", "")``.

    Args:
        path: RFC 6901 JSON Pointer or relative key string.

    Returns:
        A ``(parent_pointer, unescaped_last_key)`` pair.
    """
    if "/" not in path:
        return "", _unescape_pointer_segment(path)
    parent, _, last = path.rpartition("/")
    return parent, _unescape_pointer_segment(last)


def _is_json_value(value: Any) -> bool:
    """Returns whether `value` is a JSON-compatible scalar, mapping, or sequence."""
    return (
        value is None
        or isinstance(value, (bool, int, float, str, Mapping))
        or (isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)))
    )


def _normalize_pointer_path(path: str) -> str:
    """Normalizes a JSON Pointer path by stripping trailing slashes while keeping '/' as root."""
    text = str(path)
    if text.startswith("/"):
        return text.rstrip("/") or "/"
    return text


def _classify_value_type(value: Any) -> PointerValueType | None:
    """Classifies a Python runtime value into an A2UI JSON Pointer value type."""
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, Mapping):
        return "object"
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return "array"
    return None


def _is_mutable_path(path: str, mutable_paths: set[str]) -> bool:
    """Returns whether `path` or any of its parent prefixes is in `mutable_paths`."""
    if not mutable_paths:
        return False
    if "" in mutable_paths or "/" in mutable_paths or path in mutable_paths:
        return True
    for candidate in mutable_paths:
        prefix = candidate.rstrip("/")
        if prefix and path.startswith(f"{prefix}/"):
            return True
    return False


def _record_element_mapping(
    item: Mapping[str, Any],
    element_keys: list[str],
    seen_keys: set[str],
    sample_type_by_key: dict[str, str],
    values_by_key: dict[str, list[Any]],
    siblings_by_key: dict[str, list[Mapping[str, Any]]],
) -> None:
    """Records RFC 6901-escaped keys, coarse types, and column values from a dict item."""
    for raw_key, raw_val in item.items():
        raw_key_str = str(raw_key)
        if not raw_key_str or raw_key_str in _FORBIDDEN_POINTER_KEYS:
            continue
        key = _escape_pointer_segment(raw_key_str)
        if key not in seen_keys:
            seen_keys.add(key)
            element_keys.append(key)
        if key not in sample_type_by_key:
            val_type = _classify_value_type(raw_val)
            if val_type is not None:
                sample_type_by_key[key] = val_type
        values_by_key.setdefault(key, []).append(raw_val)
        siblings_by_key.setdefault(key, []).append(item)


def _first_image_index(items: Sequence[Any], raw_field: str | None = None) -> int:
    """Returns the first index in `items` holding a non-empty string URL (or 0)."""
    for idx, item in enumerate(items):
        candidate = (
            item.get(raw_field)
            if raw_field is not None and isinstance(item, Mapping)
            else item
        )
        if isinstance(candidate, str) and candidate.strip():
            return idx
    return 0


def _coerce_semantic_type(value: str | SemanticType) -> str:
    """Returns a `SemanticType` member when `value` matches one, else the non-empty string."""
    if isinstance(value, SemanticType):
        return value
    if not isinstance(value, str) or not value.strip():
        raise A2uiValidationError(
            f"semantic_type must be a non-empty string, got {value!r}."
        )
    try:
        return SemanticType(value)
    except ValueError:
        return value


def _compute_element_semantics(
    path: str,
    items: Sequence[Any],
    unescaped_key: str,
    element_keys: Sequence[str],
    values_by_key: Mapping[str, Sequence[Any]],
    siblings_by_key: Mapping[str, Sequence[Mapping[str, Any]]],
    classifier: PointerTypeClassifier,
) -> tuple[dict[str, str], tuple[str, ...]]:
    """Computes `element_semantic_types` and `sample_pointers` for an array node."""
    element_semantic_types: dict[str, str] = {}
    sample_pointers: list[str] = []
    for key in element_keys:
        raw_field = _unescape_pointer_segment(key)
        sem = classifier.classify_array_field(
            values_by_key.get(key, ()),
            raw_field,
            siblings_per_item=siblings_by_key.get(key),
        )
        element_semantic_types[key] = _coerce_semantic_type(sem)
        if sem == SemanticType.IMAGE_URL:
            sample_idx = _first_image_index(items, raw_field)
            sample_pointers.append(f"{path}/{sample_idx}/{key}")

    if not element_keys and items:
        scalar_sem = classifier.classify_array_field(items, unescaped_key)
        if scalar_sem == SemanticType.IMAGE_URL:
            sample_idx = _first_image_index(items)
            sample_pointers.append(f"{path}/{sample_idx}")

    return element_semantic_types, tuple(sample_pointers)


def _summarize_array(
    path: str,
    items: Sequence[Any],
    classifier: PointerTypeClassifier = _DEFAULT_CLASSIFIER,
) -> tuple[PointerSummary, dict[str, str], dict[str, str]]:
    """Builds a PointerSummary and element metadata for an array node."""
    element_keys: list[str] = []
    seen_keys: set[str] = set()
    sample_type_by_key: dict[str, str] = {}
    values_by_key: dict[str, list[Any]] = {}
    siblings_by_key: dict[str, list[Mapping[str, Any]]] = {}
    for item in items:
        if isinstance(item, Mapping):
            _record_element_mapping(
                item,
                element_keys,
                seen_keys,
                sample_type_by_key,
                values_by_key,
                siblings_by_key,
            )

    _, unescaped_key = split_pointer(path)
    element_semantic_types, sample_pointers = _compute_element_semantics(
        path,
        items,
        unescaped_key,
        element_keys,
        values_by_key,
        siblings_by_key,
        classifier,
    )
    sem_type = SemanticType.ARRAY if items else SemanticType.EMPTY
    summary = PointerSummary(
        path=path,
        value_type="array",
        cardinality=len(items),
        element_keys=tuple(element_keys),
        sample_type_by_key=sample_type_by_key,
        semantic_type=sem_type,
        key=unescaped_key,
        label=humanize_key(unescaped_key),
        sample_pointers=sample_pointers,
        element_semantic_types=element_semantic_types,
    )
    return summary, sample_type_by_key, element_semantic_types


_GROUP_LABEL_PRIORITY: tuple[str, ...] = (
    "title",
    "name",
    "category",
    "section",
    "heading",
    "group",
    "label",
    "type",
    "subject",
)


def _is_mapping_sequence(value: Any) -> bool:
    """Returns whether `value` is a non-empty sequence containing mapping items."""
    return (
        isinstance(value, Sequence)
        and not isinstance(value, (str, bytes, bytearray))
        and any(isinstance(el, Mapping) for el in value)
    )


def _is_sequence_or_missing(elem: Mapping[str, Any], key: str) -> bool:
    """Returns whether `key` is absent or holds a non-string sequence in `elem`."""
    if key not in elem:
        return True
    val = elem[key]
    return isinstance(val, Sequence) and not isinstance(val, (str, bytes, bytearray))


_NON_WRAPPER_ELEMENT_TYPES: frozenset[SemanticType] = frozenset({
    SemanticType.IMAGE_URL,
    SemanticType.MEDIA_OBJECT,
    SemanticType.CURRENCY,
    SemanticType.RATING,
    SemanticType.OBJECT,
})


def _is_group_wrapper_summary(
    summary: PointerSummary,
    mapping_items: Sequence[Mapping[str, Any]],
    inner_key: str,
    element_semantic_types: Mapping[str, str],
) -> bool:
    """Returns whether `summary` represents section headers wrapping nested item arrays."""
    esc_inner = _escape_pointer_segment(inner_key)
    other_keys = [k for k in summary.element_keys if k != esc_inner]
    if len(other_keys) > 4:
        return False
    if any(
        isinstance(el.get(k), Mapping)
        for el in mapping_items
        for k in el
        if str(k) != inner_key
    ):
        return False
    return not any(
        element_semantic_types.get(k) in _NON_WRAPPER_ELEMENT_TYPES for k in other_keys
    )


def _detect_group_inner_key(
    items: Sequence[Any],
    summary: PointerSummary,
    element_semantic_types: Mapping[str, str],
) -> str | None:
    """Finds a nested array-of-mappings key when `items` represents grouped sections."""
    mapping_items = [el for el in items if isinstance(el, Mapping)]
    if not mapping_items:
        return None
    candidates: list[str] = []
    for el in mapping_items:
        for key, val in el.items():
            skey = str(key)
            if not skey or skey in _FORBIDDEN_POINTER_KEYS:
                continue
            if _is_mapping_sequence(val) and skey not in candidates:
                candidates.append(skey)
    return next(
        (
            c
            for c in candidates
            if all(_is_sequence_or_missing(el, c) for el in mapping_items)
            and _is_group_wrapper_summary(
                summary, mapping_items, c, element_semantic_types
            )
        ),
        None,
    )


def _is_group_text_scalar(val: Any) -> bool:
    """Returns whether `val` is a non-empty string usable as a section label."""
    return isinstance(val, str) and bool(val.strip())


def _is_group_key_secret(
    key: str,
    value: Any,
    *,
    parent_path: str,
    idx: int,
    siblings: Mapping[str, Any],
    classifier: PointerTypeClassifier,
    secret_filter: Callable[[PointerSummary], bool] | None,
) -> bool:
    """Evaluates `secret_filter` against a candidate group label key.

    The probe carries the semantic type `classifier` assigns to `value`, so a
    semantic `secret_filter` sees the same pointer `inspect_pointers` offers.
    """
    check = secret_filter if secret_filter is not None else is_secret_pointer
    esc_key = _escape_pointer_segment(key)
    sem_type = classifier.classify_scalar(value, key, siblings=siblings)
    probe = PointerSummary(
        path=f"{parent_path}/{idx}/{esc_key}",
        value_type=_classify_value_type(value) or "string",
        semantic_type=sem_type,
        key=key,
        label=humanize_key(key),
    )
    return check(probe)


def _is_group_key_usable(
    key: str,
    elem: Mapping[str, Any],
    inner_key: str,
    *,
    parent_path: str,
    idx: int,
    classifier: PointerTypeClassifier,
    secret_filter: Callable[[PointerSummary], bool] | None,
    exclude: Collection[str],
) -> bool:
    """Returns whether `key` of group element `elem` may label its section.

    A key is unusable when it is empty, the inner array key, a key a JSON
    Pointer cannot address, excluded (as a field or an array column), or
    secret.
    """
    if not key or key == inner_key or key in _FORBIDDEN_POINTER_KEYS:
        return False
    esc_key = _escape_pointer_segment(key)
    if exclude and (
        _is_excluded_path(f"{parent_path}/{idx}/{esc_key}", exclude)
        or _is_excluded_array_column(parent_path, esc_key, exclude)
    ):
        return False
    return not _is_group_key_secret(
        key,
        elem.get(key),
        parent_path=parent_path,
        idx=idx,
        siblings=elem,
        classifier=classifier,
        secret_filter=secret_filter,
    )


def _pick_group_label_key(
    elem: Mapping[str, Any],
    inner_key: str,
    *,
    parent_path: str = "",
    idx: int = 0,
    classifier: PointerTypeClassifier = _DEFAULT_CLASSIFIER,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> str | None:
    """Chooses the best scalar label key from one group element mapping."""
    usable = [
        str(k)
        for k in elem
        if _is_group_key_usable(
            str(k),
            elem,
            inner_key,
            parent_path=parent_path,
            idx=idx,
            classifier=classifier,
            secret_filter=secret_filter,
            exclude=exclude,
        )
    ]
    lower_map = {k.lower(): k for k in usable}
    for pref in _GROUP_LABEL_PRIORITY:
        orig = lower_map.get(pref)
        if orig is not None and _is_group_text_scalar(elem.get(orig)):
            return orig
    for skey in usable:
        low = skey.lower()
        if low != "id" and not low.endswith("id"):
            if _is_group_text_scalar(elem.get(skey)):
                return skey
    return None


def _summarize_grouped_sections(
    path: str,
    items: Sequence[Any],
    inner_key: str,
    classifier: PointerTypeClassifier,
    *,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> list[tuple[PointerSummary, dict[str, str], dict[str, str]]]:
    """Builds `PointerSummary` entries and element metadata for inner mapping arrays."""
    esc_inner = _escape_pointer_segment(inner_key)
    if exclude and _is_excluded_array_column(path, esc_inner, exclude):
        return []
    sections: list[tuple[PointerSummary, dict[str, str], dict[str, str]]] = []
    for idx, elem in enumerate(items):
        if not isinstance(elem, Mapping):
            continue
        inner_val = elem.get(inner_key)
        if not _is_mapping_sequence(inner_val):
            continue
        section_path = f"{path}/{idx}/{esc_inner}"
        base, sample_types, elem_sems = _summarize_array(
            section_path, cast(Sequence[Any], inner_val), classifier
        )
        label_key = _pick_group_label_key(
            elem,
            inner_key,
            parent_path=path,
            idx=idx,
            classifier=classifier,
            secret_filter=secret_filter,
            exclude=exclude,
        )
        sec_label = base.label
        sec_hints = dict(base.hints)
        sec_hints["groupParent"] = path
        sec_hints["groupIndex"] = str(idx)
        sec_hints["groupInnerKey"] = esc_inner
        if label_key is not None:
            esc_lbl = _escape_pointer_segment(label_key)
            lbl_val = str(elem[label_key]).strip()
            sec_hints["groupLabelKey"] = esc_lbl
            sec_hints["groupLabelPointer"] = f"{path}/{idx}/{esc_lbl}"
            sec_hints["groupLabel"] = lbl_val
            sec_label = lbl_val
        for sub_cand in ("subtitle", "description", "summary"):
            if (
                sub_cand != label_key
                and sub_cand in elem
                and isinstance(elem[sub_cand], str)
                and elem[sub_cand].strip()
                and _is_group_key_usable(
                    sub_cand,
                    elem,
                    inner_key,
                    parent_path=path,
                    idx=idx,
                    classifier=classifier,
                    secret_filter=secret_filter,
                    exclude=exclude,
                )
            ):
                esc_sub = _escape_pointer_segment(sub_cand)
                sec_hints["groupSubtitlePointer"] = f"{path}/{idx}/{esc_sub}"
                sec_hints["groupSubtitle"] = elem[sub_cand].strip()
                break
        sections.append((
            replace(base, label=sec_label, hints=sec_hints, parent=f"{path}/{idx}"),
            sample_types,
            elem_sems,
        ))
    return sections


def _summarize_mapping_node(
    path: str,
    value: Mapping[str, Any],
    raw_key: str,
) -> PointerSummary:
    """Builds a `PointerSummary` for a nested mapping (empty or non-empty)."""
    sem_type = SemanticType.OBJECT if value else SemanticType.EMPTY
    return PointerSummary(
        path=path,
        value_type="object",
        semantic_type=sem_type,
        key=raw_key,
        label=humanize_key(raw_key),
    )


def _append_sequence_pointers(
    path: str,
    value: Sequence[Any],
    out: list[PointerSummary],
    array_meta: dict[str, tuple[dict[str, str], dict[str, str]]],
    *,
    classifier: PointerTypeClassifier,
    detect_groups: bool,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> None:
    """Appends `PointerSummary` entries for `value`, including grouped section arrays."""
    parent_summary, sample_types, elem_sems = _summarize_array(path, value, classifier)
    array_meta[parent_summary.path] = (sample_types, elem_sems)
    inner_key = (
        _detect_group_inner_key(value, parent_summary, elem_sems)
        if detect_groups
        else None
    )
    sections = (
        _summarize_grouped_sections(
            path,
            value,
            inner_key,
            classifier,
            secret_filter=secret_filter,
            exclude=exclude,
        )
        if inner_key is not None
        else []
    )
    out.append(parent_summary)
    for sec_summary, sec_sample_types, sec_elem_sems in sections:
        array_meta[sec_summary.path] = (sec_sample_types, sec_elem_sems)
        out.append(sec_summary)


_MAX_INSPECT_DEPTH = 32
_MAX_INSPECT_POINTERS = 4096


def _traverse_mapping(
    node: Mapping[str, Any],
    prefix: str,
    out: list[PointerSummary],
    array_meta: dict[str, tuple[dict[str, str], dict[str, str]]],
    *,
    classifier: PointerTypeClassifier,
    detect_groups: bool,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
    depth: int = 0,
    seen: frozenset[int] = frozenset(),
) -> None:
    """Recursively walks `node` and appends `PointerSummary` entries to `out`."""
    if (
        depth >= _MAX_INSPECT_DEPTH
        or id(node) in seen
        or len(out) >= _MAX_INSPECT_POINTERS
    ):
        return
    next_seen = seen | {id(node)}
    for raw_key, value in node.items():
        if len(out) >= _MAX_INSPECT_POINTERS:
            return
        raw_key_str = str(raw_key)
        if not raw_key_str or raw_key_str in _FORBIDDEN_POINTER_KEYS:
            continue
        path = f"{prefix}/{_escape_pointer_segment(raw_key_str)}"
        if isinstance(value, Mapping):
            out.append(_summarize_mapping_node(path, value, raw_key_str))
            if value and id(value) not in next_seen:
                _traverse_mapping(
                    value,
                    path,
                    out,
                    array_meta,
                    classifier=classifier,
                    detect_groups=detect_groups,
                    secret_filter=secret_filter,
                    exclude=exclude,
                    depth=depth + 1,
                    seen=next_seen,
                )
            continue
        if isinstance(value, Sequence) and not isinstance(
            value, (str, bytes, bytearray)
        ):
            _append_sequence_pointers(
                path,
                value,
                out,
                array_meta,
                classifier=classifier,
                detect_groups=detect_groups,
                secret_filter=secret_filter,
                exclude=exclude,
            )
            continue
        scalar_type = _classify_value_type(value)
        if scalar_type is None:
            continue
        sem_type = classifier.classify_scalar(value, raw_key_str, siblings=node)
        scalar_hints: dict[str, Any] = {}
        if isinstance(value, str):
            words = value.split()
            scalar_hints["wordCount"] = len(words)
            char_len = len(value)
            scalar_hints["length"] = (
                "short" if char_len <= 30 else ("medium" if char_len <= 140 else "long")
            )
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            key_tokens = tuple(
                t.lower()
                for t in re.findall(
                    r"[A-Z]+(?=[A-Z][a-z]|\b)|[A-Z]?[a-z]+|\d+", raw_key_str
                )
            )
            for bound_key in ("min", "max"):
                bval = node.get(bound_key)
                if isinstance(bval, (int, float)) and not isinstance(bval, bool):
                    scalar_hints[bound_key] = bval
            curr_val = node.get("currency")
            if isinstance(curr_val, str) and curr_val.strip():
                scalar_hints["currency"] = curr_val.strip().upper()
            if sem_type == SemanticType.CURRENCY:
                scalar_hints["keyHint"] = "_".join(key_tokens)
            if len(key_tokens) >= 2 and key_tokens[-1] in ("hours", "hrs", "hr"):
                scalar_hints["unit"] = "hrs"
                scalar_hints["keyHint"] = key_tokens[-1]
            elif (
                isinstance(value, float)
                and -1.0 <= value <= 1.0
                and sem_type == SemanticType.NUMBER
            ):
                ratio_tokens = {
                    "cpu",
                    "mem",
                    "memory",
                    "ram",
                    "disk",
                    "load",
                    "usage",
                    "utilization",
                    "util",
                    "rate",
                    "ratio",
                    "delta",
                    "change",
                    "error",
                    "errors",
                    "hit",
                    "miss",
                    "saturation",
                    "occupancy",
                    "capacity",
                }
                joined_key = "_".join(key_tokens)
                if any(tok in ratio_tokens for tok in key_tokens):
                    scalar_hints["format"] = "percent"
                    scalar_hints["scale"] = 100
                    scalar_hints["keyHint"] = joined_key
        out.append(
            PointerSummary(
                path=path,
                value_type=scalar_type,
                semantic_type=sem_type,
                hints=scalar_hints,
                key=raw_key_str,
                label=humanize_key(raw_key_str),
            )
        )


def _validate_path_collection(paths: Collection[str], param_name: str) -> set[str]:
    """Validates `paths` is a non-string collection of JSON Pointer strings."""
    if isinstance(paths, (str, bytes, bytearray)):
        raise TypeError(
            f"{param_name} must be a collection of JSON Pointer paths, not a string."
        )
    return {_normalize_pointer_path(p) for p in paths}


def _inspect_payload_pointers(
    payload: Mapping[str, Any],
    *,
    classifier: PointerTypeClassifier | None = None,
    detect_groups: bool = True,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> tuple[list[PointerSummary], dict[str, tuple[dict[str, str], dict[str, str]]]]:
    """Extracts unfiltered pointers and internal per-array element metadata."""
    active_classifier = classifier if classifier is not None else _DEFAULT_CLASSIFIER
    active_secret_filter = (
        secret_filter if secret_filter is not None else is_secret_pointer
    )
    results: list[PointerSummary] = []
    array_meta: dict[str, tuple[dict[str, str], dict[str, str]]] = {}
    _traverse_mapping(
        payload,
        "",
        results,
        array_meta,
        classifier=active_classifier,
        detect_groups=detect_groups,
        secret_filter=active_secret_filter,
        exclude=exclude,
    )
    return results, array_meta


_SECRET_EXACT_TOKENS = frozenset({
    "ssn",
    "iban",
    "secret",
    "secrets",
    "authorization",
    "bearer",
    "jwt",
    "csrf",
    "credential",
    "credentials",
    "passwd",
    "pwd",
    "passcode",
    "passphrase",
    "totp",
    "hmac",
    "dsn",
    "sid",
    "apikey",
    "apikeys",
    "accesskey",
    "accesskeys",
    "privatekey",
    "privatekeys",
    "secretkey",
    "secretkeys",
    "sessionid",
    "authtoken",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "bearertoken",
    "csrftoken",
    "clientsecret",
    "authheader",
    "cvv",
    "cvc",
})
_SECRET_STANDALONE_TOKENS = frozenset({
    "pass",
    "pin",
    "signature",
})
_SECRET_SUFFIX_TOKENS = frozenset({
    "pin",
    "password",
    "passwords",
    "secret",
    "secrets",
    "cookie",
    "cookies",
})
_PASSWORD_METADATA_TOKENS = frozenset({
    "hint",
    "hints",
    "policy",
    "policies",
    "strength",
    "length",
    "rule",
    "rules",
    "requirement",
    "requirements",
    "required",
    "enabled",
    "set",
})
_AUTH_FLAG_SUFFIXES = frozenset({
    "enabled",
    "disabled",
    "required",
    "configured",
    "enrolled",
    "sent",
    "active",
})
_AUTH_FLAG_EXACT_TOKENS = frozenset({"mfa", "otp"})
_BOOLEAN_FLAG_PREFIXES = frozenset({
    "has",
    "is",
    "require",
    "requires",
    "allow",
    "allows",
    "enable",
    "enabled",
    "use",
    "uses",
})
_BENIGN_TOKEN_PREFIXES = frozenset({
    "page",
    "next",
    "prev",
    "previous",
    "cursor",
    "continuation",
    "design",
    "style",
    "theme",
    "color",
    "font",
    "spacing",
    "max",
    "min",
    "total",
    "input",
    "output",
    "prompt",
    "completion",
    "cached",
    "used",
    "remaining",
    "budget",
    "limit",
    "count",
})
_SECRET_TOKENS_PLURAL_PREFIXES = frozenset({
    "auth",
    "access",
    "refresh",
    "api",
    "secret",
    "session",
    "bearer",
    "csrf",
    "oauth",
    "id",
    "jwt",
    "reset",
    "verify",
    "verification",
    "recovery",
    "invite",
})
_SECRET_TOKEN_PAIRS = frozenset({
    ("access", "key"),
    ("access", "keys"),
    ("api", "key"),
    ("api", "keys"),
    ("api", "signature"),
    ("auth", "code"),
    ("auth", "cookie"),
    ("auth", "header"),
    ("auth", "signature"),
    ("backup", "code"),
    ("backup", "codes"),
    ("card", "number"),
    ("connection", "string"),
    ("credit", "card"),
    ("database", "url"),
    ("db", "url"),
    ("hmac", "signature"),
    ("jwt", "signature"),
    ("mfa", "code"),
    ("pass", "code"),
    ("password", "confirm"),
    ("password", "confirmation"),
    ("password", "digest"),
    ("password", "hash"),
    ("pin", "code"),
    ("pin", "codes"),
    ("pin", "number"),
    ("pin", "numbers"),
    ("private", "key"),
    ("private", "keys"),
    ("recovery", "code"),
    ("recovery", "codes"),
    ("request", "signature"),
    ("routing", "number"),
    ("secret", "key"),
    ("secret", "keys"),
    ("security", "code"),
    ("session", "cookie"),
    ("session", "id"),
    ("set", "cookie"),
    ("social", "security"),
    ("account", "number"),
    ("ssh", "key"),
    ("ssh", "keys"),
    ("verification", "code"),
    ("verification", "codes"),
    ("webhook", "signature"),
})


def _secret_key_tokens(key: str) -> tuple[str, ...]:
    """Splits `key` into lowercase tokens, separating embedded digit runs for secret matching."""
    tokens: list[str] = []
    for base in _split_key_tokens(key):
        spaced = _LETTER_DIGIT_SPLIT_RE.sub(
            lambda m: f"{m.group(1) or m.group(3)} {m.group(2) or m.group(4)}", base
        )
        for part in spaced.split():
            if part and not part.isdigit():
                tokens.append(part)
    return tuple(tokens)


def _is_password_secret(tokens: tuple[str, ...]) -> bool:
    """Returns whether `tokens` contains a non-metadata `password` credential token."""
    if not any(tok in ("password", "passwords") for tok in tokens):
        return False
    if len(tokens) == 2 and tokens[0] in _BOOLEAN_FLAG_PREFIXES:
        return False
    for idx, tok in enumerate(tokens):
        if tok in ("password", "passwords"):
            nxt = tokens[idx + 1] if idx + 1 < len(tokens) else None
            if nxt not in _PASSWORD_METADATA_TOKENS:
                return True
    return False


def _is_auth_flag(tokens: tuple[str, ...]) -> bool:
    """Returns whether `tokens` is a non-secret boolean/state flag for `mfa`/`otp`."""
    return (len(tokens) >= 2 and tokens[-1] in _AUTH_FLAG_SUFFIXES) or (
        len(tokens) == 2 and tokens[0] in _BOOLEAN_FLAG_PREFIXES
    )


@lru_cache(maxsize=2048)
def _is_secret_key_name(key: str) -> bool:
    """Returns whether `key` names a credential or sensitive identifier using whole-token matching."""
    tokens = _secret_key_tokens(key)
    if not tokens:
        return False
    if len(tokens) == 1 and tokens[0] in _SECRET_STANDALONE_TOKENS:
        return True
    if any(tok in _SECRET_EXACT_TOKENS for tok in tokens):
        return True
    if any(tok in _AUTH_FLAG_EXACT_TOKENS for tok in tokens) and not _is_auth_flag(
        tokens
    ):
        return True
    if _is_password_secret(tokens):
        return True
    last = tokens[-1]
    if last == "token":
        if len(tokens) == 1 or tokens[-2] not in _BENIGN_TOKEN_PREFIXES:
            return True
    elif last == "tokens":
        if len(tokens) >= 2 and tokens[-2] in _SECRET_TOKENS_PLURAL_PREFIXES:
            return True
    elif last in _SECRET_SUFFIX_TOKENS:
        if not (len(tokens) == 2 and tokens[0] in _BOOLEAN_FLAG_PREFIXES):
            return True
    for idx in range(len(tokens) - 1):
        if (tokens[idx], tokens[idx + 1]) in _SECRET_TOKEN_PAIRS:
            return True
    return False


def _path_has_secret_segment(path: str) -> bool:
    """Returns whether any segment in RFC 6901 `path` names a secret key."""
    if not path or path == "/":
        return False
    for raw_seg in path.lstrip("/").split("/"):
        if _is_secret_key_name(_unescape_pointer_segment(raw_seg)):
            return True
    return False


def is_secret_pointer(ptr: PointerSummary) -> bool:
    """Whether `ptr` names a credential or identity number that facts must not show."""
    return _is_secret_key_name(ptr.key) or _path_has_secret_segment(ptr.path)


def _is_excluded_path(path: str, exclude: Collection[str]) -> bool:
    """Returns whether `path` equals or is nested under any entry in `exclude`."""
    norm_path = _normalize_pointer_path(path)
    for raw_ex in exclude:
        ex = _normalize_pointer_path(raw_ex)
        if ex == "/" or norm_path == ex or norm_path.startswith(f"{ex}/"):
            return True
    return False


def _is_excluded_array_element(
    array_path: str, element_key: str, exclude: Collection[str]
) -> bool:
    """Returns whether `element_key` under `array_path` is excluded by `exclude`."""
    return _is_excluded_array_column(array_path, element_key, exclude)


def _is_excluded_array_sample(
    array_path: str, sample_pointer: str, exclude: Collection[str]
) -> bool:
    """Returns whether `sample_pointer` under `array_path` is excluded by `exclude`."""
    if _is_excluded_path(sample_pointer, exclude):
        return True
    prefix = f"{array_path}/"
    if sample_pointer.startswith(prefix):
        idx, sep, col = sample_pointer[len(prefix) :].partition("/")
        if sep and idx.isdigit() and col:
            return _is_excluded_array_element(array_path, col, exclude)
    return False


def _filter_array_sample_pointers(
    ptr: PointerSummary, exclude: Collection[str]
) -> PointerSummary:
    """Filters excluded subpaths out of an array pointer's element keys and samples."""
    kept_samples = tuple(
        sp
        for sp in ptr.sample_pointers
        if not _is_excluded_array_sample(ptr.path, sp, exclude)
    )
    kept_keys = tuple(
        k
        for k in ptr.element_keys
        if not _is_excluded_array_element(ptr.path, k, exclude)
    )
    if len(kept_samples) == len(ptr.sample_pointers) and len(kept_keys) == len(
        ptr.element_keys
    ):
        return ptr
    return replace(
        ptr,
        sample_pointers=kept_samples,
        element_keys=kept_keys,
    )


def _without_excluded(
    pointers: Sequence[PointerSummary], exclude: Collection[str]
) -> tuple[PointerSummary, ...]:
    """Drops pointers and `sample_pointers` equal to or nested under `exclude`."""
    if not exclude:
        return tuple(pointers)
    return tuple(
        _filter_array_sample_pointers(p, exclude)
        for p in pointers
        if not _is_excluded_path(p.path, exclude)
    )


def _sample_column_key(array_path: str, sample_pointer: str) -> str | None:
    """Extracts the escaped element column key from `f'{array_path}/{idx}/{col}'`, if any."""
    prefix = f"{array_path}/"
    if not sample_pointer.startswith(prefix):
        return None
    idx, sep, col = sample_pointer[len(prefix) :].partition("/")
    if sep and idx.isdigit() and col:
        return col
    return None


def _filter_array_secret_keys(
    ptr: PointerSummary,
    *,
    sample_types: Mapping[str, str] = MappingProxyType({}),
    element_semantic_types: Mapping[str, str] = MappingProxyType({}),
    secret_filter: Callable[[PointerSummary], bool] = is_secret_pointer,
    explicit_mutable_paths: Collection[str] = (),
) -> PointerSummary:
    """Filters secret keys out of an array pointer's element keys and samples."""
    if not ptr.element_keys and not ptr.sample_pointers:
        return ptr
    explicit_set = set(explicit_mutable_paths)
    kept_keys: list[str] = []
    for k in ptr.element_keys:
        if f"{ptr.path}/{k}" in explicit_set or f"{ptr.path}/0/{k}" in explicit_set:
            kept_keys.append(k)
            continue
        unescaped = _unescape_pointer_segment(k)
        elem_probe = PointerSummary(
            path=f"{ptr.path}/0/{k}",
            value_type=cast(PointerValueType, sample_types.get(k, "string")),
            semantic_type=element_semantic_types.get(k, SemanticType.STRING),
            key=unescaped,
            label=humanize_key(unescaped),
        )
        if not secret_filter(elem_probe):
            kept_keys.append(k)

    kept_key_set = set(kept_keys)
    kept_samples: list[str] = []
    for sp in ptr.sample_pointers:
        col = _sample_column_key(ptr.path, sp)
        if col is not None:
            if col in kept_key_set:
                kept_samples.append(sp)
            continue
        if sp in explicit_set or not secret_filter(
            PointerSummary(path=sp, value_type="string")
        ):
            kept_samples.append(sp)

    kept_keys_tuple = tuple(kept_keys)
    kept_samples_tuple = tuple(kept_samples)
    if len(kept_keys_tuple) == len(ptr.element_keys) and len(kept_samples_tuple) == len(
        ptr.sample_pointers
    ):
        return ptr
    return replace(
        ptr,
        element_keys=kept_keys_tuple,
        sample_pointers=kept_samples_tuple,
        sample_type_by_key={
            k: v for k, v in ptr.sample_type_by_key.items() if k in kept_key_set
        },
        element_semantic_types={
            k: v for k, v in ptr.element_semantic_types.items() if k in kept_key_set
        },
    )


def _has_token_subsequence(tokens: tuple[str, ...], seq: tuple[str, ...]) -> bool:
    """Returns whether `seq` appears contiguously inside `tokens`."""
    n = len(seq)
    if n == 0 or n > len(tokens):
        return False
    return any(tokens[i : i + n] == seq for i in range(len(tokens) - n + 1))


class DefaultSecretFilter:
    """Token-based secret pointer filter with optional extra keys and allowlist."""

    def __init__(
        self,
        *,
        extra_keys: Collection[str] = (),
        allowlist: Collection[str] = (),
    ) -> None:
        validated_extra = _validate_path_collection(extra_keys, "extra_keys")
        validated_allow = _validate_path_collection(allowlist, "allowlist")
        self._extra_token_seqs: tuple[tuple[str, ...], ...] = tuple(
            toks for key in validated_extra if (toks := _split_key_tokens(key))
        )
        self._allowlist_paths = frozenset(
            entry.rstrip("/") or "/"
            for entry in validated_allow
            if entry.startswith("/")
        )
        self._allowlist_keys = frozenset(
            entry for entry in validated_allow if not entry.startswith("/")
        )

    def _segment_is_secret(self, segment: str) -> bool:
        """Returns whether one unescaped pointer `segment` names a secret.

        An allowlisted key clears only its own segment, so an allowlisted
        ancestor does not expose a secret field nested under it.
        """
        if segment in self._allowlist_keys:
            return False
        if _is_secret_key_name(segment):
            return True
        if self._extra_token_seqs:
            seg_tokens = _split_key_tokens(segment)
            return any(
                _has_token_subsequence(seg_tokens, seq)
                for seq in self._extra_token_seqs
            )
        return False

    def __call__(self, ptr: PointerSummary) -> bool:
        if ptr.path in self._allowlist_paths:
            return False
        if ptr.path and ptr.path != "/":
            segments = [
                _unescape_pointer_segment(seg)
                for seg in ptr.path.lstrip("/").split("/")
                if seg
            ]
            start = max(
                (
                    len([s for s in p.lstrip("/").split("/") if s])
                    for p in self._allowlist_paths
                    if ptr.path.startswith(f"{p}/")
                ),
                default=0,
            )
            return any(self._segment_is_secret(seg) for seg in segments[start:])
        return self._segment_is_secret(ptr.key)


def _without_non_mutable_secrets(
    pointers: Sequence[PointerSummary],
    *,
    array_meta: Mapping[str, tuple[dict[str, str], dict[str, str]]] = MappingProxyType(
        {}
    ),
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    explicit_mutable_paths: Collection[str] = (),
) -> tuple[PointerSummary, ...]:
    """Strips secret pointers unless explicitly listed in `explicit_mutable_paths`."""
    check_secret = secret_filter if secret_filter is not None else is_secret_pointer
    explicit_set = set(explicit_mutable_paths)
    cleaned: list[PointerSummary] = []
    for p in pointers:
        if p.path not in explicit_set and check_secret(p):
            continue
        sample_types, elem_sems = array_meta.get(p.path, ({}, {}))
        cleaned.append(
            _filter_array_secret_keys(
                p,
                sample_types=sample_types,
                element_semantic_types=elem_sems,
                secret_filter=check_secret,
                explicit_mutable_paths=explicit_set,
            )
        )
    return tuple(cleaned)


def _with_labels(
    pointers: Sequence[PointerSummary], labels: Mapping[str, str] | None
) -> tuple[PointerSummary, ...]:
    """Overrides `PointerSummary.label` for pointers named in `labels`."""
    if not labels:
        return tuple(pointers)
    return tuple(
        replace(p, label=labels[p.path]) if p.path in labels else p for p in pointers
    )


def _inspect_pointers(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    labels: Mapping[str, str] | None = None,
    classifier: PointerTypeClassifier | None = None,
    is_secret: Callable[[PointerSummary], bool] | None = None,
    detect_groups: bool = True,
) -> tuple[PointerSummary, ...]:
    """Undecorated internal implementation of `inspect_pointers`."""
    if not isinstance(data, Mapping):
        raise TypeError(f"data must be a mapping, got {type(data).__name__}.")
    exclude_set = _validate_path_collection(exclude, "exclude")
    mutable_set = _validate_path_collection(mutable_paths, "mutable_paths")
    raw_pointers, array_meta = _inspect_payload_pointers(
        data,
        classifier=classifier,
        detect_groups=detect_groups,
        secret_filter=is_secret,
        exclude=exclude_set,
    )
    if mutable_set:
        raw_pointers = [
            replace(
                p,
                mutable_hint=(
                    p.path in mutable_set
                    or "/" in mutable_set
                    or any(p.path.startswith(f"{m}/") for m in mutable_set if m != "/")
                ),
            )
            for p in raw_pointers
        ]
    return tuple(
        _without_non_mutable_secrets(
            _with_labels(
                _without_excluded(raw_pointers, exclude_set),
                dict(labels) if labels else {},
            ),
            array_meta=array_meta,
            secret_filter=is_secret,
            explicit_mutable_paths=mutable_set,
        )
    )


@experimental
def inspect_pointers(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    labels: Mapping[str, str] | None = None,
    classifier: PointerTypeClassifier | None = None,
    is_secret: Callable[[PointerSummary], bool] | None = None,
    detect_groups: bool = True,
) -> tuple[PointerSummary, ...]:
    """Inspects `data` into filtered, labeled, secret-redacted `PointerSummary` entries."""
    return _inspect_pointers(
        data,
        exclude=exclude,
        mutable_paths=mutable_paths,
        labels=labels,
        classifier=classifier,
        is_secret=is_secret,
        detect_groups=detect_groups,
    )


def _is_excluded_array_column(
    array_path: str, element_key: str, exclude: Collection[str]
) -> bool:
    """Returns whether `exclude` names `element_key` as a column of `array_path`.

    A column is named as ``"<array>/<key>"`` or through its first element,
    ``"<array>/0/<key>"``. Excluding the first element itself
    (``"<array>/0"``) names no column: the other elements keep their fields.
    """
    if _is_excluded_path(f"{array_path}/{element_key}", exclude):
        return True
    first_element = f"{array_path}/0/"
    return _is_excluded_path(
        f"{first_element}{element_key}",
        [ex for ex in exclude if ex.startswith(first_element)],
    )


@dataclass(frozen=True)
class _RedactionRules:
    """The filters `redact_payload` applies, shared with `inspect_pointers`."""

    exclude: frozenset[str]
    explicit_mutable_paths: frozenset[str]
    is_secret: Callable[[PointerSummary], bool]
    classifier: PointerTypeClassifier = _DEFAULT_CLASSIFIER

    def drops_non_secret_field(
        self,
        path: str,
        key: str,
        value: Any,
        array_path: str | None,
    ) -> bool:
        """Returns whether `path` is dropped for non-secret structural/exclusion rules."""
        if not key or key in _FORBIDDEN_POINTER_KEYS:
            return True
        if not _is_json_value(value):
            return True
        if _is_excluded_path(path, self.exclude):
            return True
        esc_key = _escape_pointer_segment(key)
        if array_path is not None and _is_excluded_array_column(
            array_path, esc_key, self.exclude
        ):
            return True
        return False

    def drops_secret_field(
        self,
        path: str,
        key: str,
        value: Any,
        array_path: str | None,
        siblings: Mapping[str, Any] | None = None,
    ) -> bool:
        """Returns whether a structurally valid field at `path` is hidden as a secret."""
        if path in self.explicit_mutable_paths:
            return False
        esc_key = _escape_pointer_segment(key)
        if array_path is not None and (
            f"{array_path}/{esc_key}" in self.explicit_mutable_paths
            or f"{array_path}/0/{esc_key}" in self.explicit_mutable_paths
        ):
            return False
        raw_type = _classify_value_type(value)
        sem_type: str
        if raw_type == "object":
            sem_type = SemanticType.OBJECT if value else SemanticType.EMPTY
        elif raw_type == "array":
            sem_type = SemanticType.ARRAY if value else SemanticType.EMPTY
        elif raw_type is not None:
            # Match the semantic type `inspect_pointers` gives this scalar, so
            # a semantic `is_secret` drops the same fields in both functions.
            sem_type = self.classifier.classify_scalar(value, key, siblings=siblings)
        else:
            sem_type = SemanticType.EMPTY
        probe = PointerSummary(
            path=path,
            value_type=raw_type or "string",
            semantic_type=sem_type,
            key=key,
            label=humanize_key(key),
        )
        return self.is_secret(probe)


_MAX_REDACT_CONTAINERS = _MAX_INSPECT_POINTERS
_MAX_REDACT_SEQUENCE_DEPTH = _MAX_INSPECT_DEPTH


def _redact_value(
    value: Any,
    path: str,
    rules: _RedactionRules,
    array_path: str | None = None,
    *,
    depth: int = 0,
    seq_depth: int = 0,
    seen: frozenset[int] = frozenset(),
    ever_seen: set[int] | None = None,
    shared_budget: list[int] | None = None,
    truncated: list[bool] | None = None,
) -> Any:
    """Copies `value`, leaving out excluded and unallowed secret fields."""
    if ever_seen is None:
        ever_seen = set()
    if shared_budget is None:
        shared_budget = [_MAX_REDACT_CONTAINERS]
    if truncated is None:
        truncated = [False]
    if isinstance(value, Mapping):
        if depth >= _MAX_INSPECT_DEPTH or id(value) in seen:
            return {}
        if id(value) in ever_seen:
            if shared_budget[0] <= 0:
                truncated[0] = True
                return {}
            shared_budget[0] -= 1
        else:
            ever_seen.add(id(value))
        next_seen = seen | {id(value)}
        kept: dict[str, Any] = {}
        for raw_key, child in value.items():
            key = str(raw_key)
            child_path = f"{path}/{_escape_pointer_segment(key)}"
            if rules.drops_non_secret_field(child_path, key, child, array_path):
                continue
            if rules.drops_secret_field(
                child_path, key, child, array_path, siblings=value
            ):
                if isinstance(child, Mapping) and child:
                    pruned = _redact_value(
                        child,
                        child_path,
                        rules,
                        depth=depth + 1,
                        seq_depth=seq_depth,
                        seen=next_seen,
                        ever_seen=ever_seen,
                        shared_budget=shared_budget,
                        truncated=truncated,
                    )
                    if pruned:
                        kept[key] = pruned
                continue
            kept[key] = _redact_value(
                child,
                child_path,
                rules,
                depth=depth + 1,
                seq_depth=seq_depth,
                seen=next_seen,
                ever_seen=ever_seen,
                shared_budget=shared_budget,
                truncated=truncated,
            )
        return kept
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        if (
            depth >= _MAX_INSPECT_DEPTH
            or seq_depth >= _MAX_REDACT_SEQUENCE_DEPTH
            or id(value) in seen
        ):
            return []
        if id(value) in ever_seen:
            if shared_budget[0] <= 0:
                truncated[0] = True
                return []
            shared_budget[0] -= 1
        else:
            ever_seen.add(id(value))
        next_seen = seen | {id(value)}
        # An excluded or non-JSON element becomes None rather than being removed,
        # so the indices of the elements after it stay the same.
        return [
            (
                None
                if _is_excluded_path(f"{path}/{idx}", rules.exclude)
                or not _is_json_value(item)
                else _redact_value(
                    item,
                    f"{path}/{idx}",
                    rules,
                    array_path=path,
                    depth=depth,
                    seq_depth=seq_depth + 1,
                    seen=next_seen,
                    ever_seen=ever_seen,
                    shared_budget=shared_budget,
                    truncated=truncated,
                )
            )
            for idx, item in enumerate(value)
        ]
    return value if _is_json_value(value) else None


def _redact_payload_with_status(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    is_secret: Callable[[PointerSummary], bool] | None = None,
    classifier: PointerTypeClassifier | None = None,
) -> tuple[dict[str, Any], bool]:
    """Undecorated helper returning `(redacted_copy, shared_budget_exhausted)`."""
    if not isinstance(data, Mapping):
        raise TypeError(f"data must be a mapping, got {type(data).__name__}.")
    rules = _RedactionRules(
        exclude=frozenset(_validate_path_collection(exclude, "exclude")),
        explicit_mutable_paths=frozenset(
            _validate_path_collection(mutable_paths, "mutable_paths")
        ),
        is_secret=is_secret if is_secret is not None else is_secret_pointer,
        classifier=classifier if classifier is not None else _DEFAULT_CLASSIFIER,
    )
    truncated = [False]
    redacted: dict[str, Any] = _redact_value(data, "", rules, truncated=truncated)
    return redacted, truncated[0]


def _redact_payload(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    is_secret: Callable[[PointerSummary], bool] | None = None,
    classifier: PointerTypeClassifier | None = None,
) -> dict[str, Any]:
    """Undecorated internal implementation of `redact_payload`."""
    redacted, _ = _redact_payload_with_status(
        data,
        exclude=exclude,
        mutable_paths=mutable_paths,
        is_secret=is_secret,
        classifier=classifier,
    )
    return redacted


@experimental
def redact_payload(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    is_secret: Callable[[PointerSummary], bool] | None = None,
    classifier: PointerTypeClassifier | None = None,
    on_budget_exhausted: Literal["truncate", "raise"] = "truncate",
) -> dict[str, Any]:
    """Copies `data` without the fields that `inspect_pointers` hides.

    Use it on a payload before sending it to a renderer as a data model, with
    the same `exclude`, `mutable_paths`, `is_secret` and `classifier` that
    were given to `inspect_pointers`: every pointer that function offers
    resolves in the copy, and no excluded or secret field is in the copy.

    A field is left out when its key is empty, when its path is in or under
    `exclude`, when `exclude` names it as a column of the array that holds it
    (``"/items/email"`` or ``"/items/0/email"``), when `is_secret` reports it
    and `mutable_paths` lists neither its exact path nor its array column
    (``"/items/password"`` or ``"/items/0/password"``), or when its key is
    one a JSON Pointer cannot address on a renderer (``__proto__``,
    ``constructor``, ``prototype``). An excluded array element
    (``"/items/0"``) becomes None, so the indices of the other elements do
    not change, and those elements keep their fields.
    Tuples and other sequences are copied as lists.

    Args:
        data: Root mapping of the payload.
        exclude: JSON Pointer paths to leave out, with everything under them.
        mutable_paths: JSON Pointer paths that are user-editable. A secret
            field is kept only when its exact path or its array column is
            listed.
        is_secret: Reports whether a pointer names a secret. Defaults to
            `is_secret_pointer`.
        classifier: Assigns the semantic type `is_secret` sees for each
            scalar field.

    Returns:
        A redacted deep copy of `data`'s mappings and sequences.

    Raises:
        TypeError: If `data` is not a mapping, or if `exclude` or
            `mutable_paths` is a string.
    """
    if on_budget_exhausted not in ("truncate", "raise"):
        raise ValueError(
            "on_budget_exhausted must be 'truncate' or 'raise', got"
            f" {on_budget_exhausted!r}."
        )
    redacted, truncated = _redact_payload_with_status(
        data,
        exclude=exclude,
        mutable_paths=mutable_paths,
        is_secret=is_secret,
        classifier=classifier,
    )
    if truncated and on_budget_exhausted == "raise":
        raise A2uiValidationError(
            "Payload shared-reference redaction budget exhausted."
        )
    return redacted
