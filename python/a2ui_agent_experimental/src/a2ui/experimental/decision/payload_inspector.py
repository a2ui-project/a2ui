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
from typing import Any, Literal, cast

from ._warnings import experimental
from .models import SemanticType
from .semantic_types import (
    BasicEnglishTypeClassifier,
    PointerTypeClassifier,
    _split_key_tokens,
    humanize_key,
)

_DEFAULT_CLASSIFIER = BasicEnglishTypeClassifier()

PointerValueType = Literal["string", "number", "boolean", "array", "object"]

_FALLBACK_KEY_TYPES: Mapping[str, str] = {
    "name": "name",
    "rating": "rating",
    "stars": "rating",
    "score": "rating",
    "amount": "currency",
    "price": "currency",
    "pricefrom": "currency",
    "fee": "currency",
    "cost": "currency",
    "total": "currency",
    "status": "status",
    "state": "status",
    "health": "status",
    "arrives": "date",
    "date": "date",
    "due": "date",
    "skipforward": "duration",
    "uptimehours": "integer",
    "duration": "duration",
    "about": "long_text",
    "description": "long_text",
    "summary": "long_text",
    "body": "long_text",
}
_FALLBACK_IMAGE_ELEMENT_KEYS: frozenset[str] = frozenset(
    {"url", "image", "photo", "thumbnail", "avatar"}
)

# Keys that `a2ui.core`'s `DataModel` rejects in a JSON Pointer. A binding to
# a path through one of them fails on the renderer, so they are neither
# offered as pointers nor kept in a redacted payload.
_FORBIDDEN_POINTER_KEYS: frozenset[str] = frozenset(
    {"__proto__", "constructor", "prototype"}
)


def _infer_image_key_hint(low_key: str) -> str | None:
    """Returns a framing key hint if `low_key` names an image role."""
    for token in ("logo", "icon", "avatar", "photo", "image"):
        if token in low_key:
            return token
    return None


def _infer_fallback_semantics(
    key: str,
    value_type: PointerValueType,
    raw_hints: Mapping[str, Any],
) -> tuple[SemanticType, dict[str, Any]]:
    """Infers fallback semantic type and hints from `key` and coarse `value_type`."""
    hints = dict(raw_hints)
    if value_type in {"array", "object", "boolean"}:
        return SemanticType(value_type), hints
    low = key.lower()
    img_hint = _infer_image_key_hint(low)
    if img_hint is not None:
        hints.setdefault("keyHint", img_hint)
        return SemanticType.IMAGE_URL, hints
    mapped = _FALLBACK_KEY_TYPES.get(low)
    if mapped is not None:
        hints.setdefault("keyHint", low)
        if mapped == "long_text":
            hints.setdefault("wordCount", 36)
            hints.setdefault("length", "blurb")
        return SemanticType(mapped), hints
    if value_type == "number":
        return SemanticType.NUMBER, hints
    return SemanticType.STRING, hints


def _infer_fallback_array_elements(
    path: str,
    element_keys: tuple[str, ...],
    sample_pointers: tuple[str, ...],
) -> tuple[dict[str, SemanticType], tuple[str, ...]]:
    """Infers element semantic types and image sample pointers from `element_keys`."""
    elem_sem: dict[str, SemanticType] = {}
    samples = list(sample_pointers)
    for ek in element_keys:
        is_img = ek.lower() in _FALLBACK_IMAGE_ELEMENT_KEYS
        elem_sem[ek] = SemanticType.IMAGE_URL if is_img else SemanticType.STRING
        sample_path = f"{path}/0/{ek}"
        if is_img and sample_path not in samples:
            samples.append(sample_path)
    return elem_sem, tuple(samples)


@dataclass(frozen=True)
class PointerSummary:
    """Structural summary of a bindable JSON Pointer path in a data payload.

    `value_type` is the coarse JSON type; `semantic_type` and the fields after
    it are the semantic view the archetype grammar binds slots against. They
    default so callers that only know the coarse type keep working.

    Attributes:
        path: RFC 6901 JSON Pointer path in the payload.
        value_type: Coarse JSON value type at `path`.
        cardinality: Number of elements for containers, or 1 for scalars.
        element_keys: Escaped field names observed across object elements of an
            array.
        sample_type_by_key: Coarse value type for each key in `element_keys`.
        mutable_hint: Whether the pointer or a parent path is user-editable.
        semantic_type: Fine-grained `SemanticType` classification for `path`.
        hints: Detector hints such as `wordCount`, `unit`, `currency`, `min`,
            and `max`.
        key: Last pointer segment, unescaped; derived from `path` when empty.
        label: Humanized display label derived from `key`.
        parent: Parent JSON Pointer (``""`` for top-level keys); derived when
            None.
        element_semantic_types: Mapping from array element key to its
            `SemanticType`.
        sample_pointers: Element-level pointers offered to single-value slots,
            such as ``"/photos/0/url"``.
    """

    path: str
    value_type: PointerValueType
    cardinality: int
    element_keys: tuple[str, ...] = ()
    sample_type_by_key: dict[str, str] = field(default_factory=dict, hash=False)
    mutable_hint: bool = False
    semantic_type: str = field(default=cast(str, None))
    hints: Mapping[str, Any] = field(default_factory=dict, hash=False)
    key: str = ""
    label: str = ""
    parent: str | None = None
    element_semantic_types: Mapping[str, str] = field(default_factory=dict, hash=False)
    sample_pointers: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        was_unlabeled = not self.label
        semantic_type_unset = self.semantic_type is None
        object.__setattr__(self, "element_keys", tuple(self.element_keys))
        object.__setattr__(self, "sample_type_by_key", dict(self.sample_type_by_key))
        object.__setattr__(self, "hints", dict(self.hints))
        object.__setattr__(
            self,
            "semantic_type",
            SemanticType.STRING
            if semantic_type_unset
            else _coerce_semantic_type(self.semantic_type),
        )
        object.__setattr__(
            self,
            "element_semantic_types",
            {
                k: _coerce_semantic_type(v)
                for k, v in self.element_semantic_types.items()
            },
        )
        object.__setattr__(self, "sample_pointers", tuple(self.sample_pointers))
        if not self.key or self.parent is None:
            parent, key = split_pointer(self.path)
            if not self.key:
                object.__setattr__(self, "key", key)
            if self.parent is None:
                object.__setattr__(self, "parent", parent)
        if was_unlabeled:
            self._apply_fallback_defaults(infer_semantic_type=semantic_type_unset)

    def _apply_fallback_defaults(self, *, infer_semantic_type: bool = True) -> None:
        """Populates fallback semantics and humanized label on value-less summaries."""
        if infer_semantic_type and self.semantic_type is SemanticType.STRING:
            sem_type, hints = _infer_fallback_semantics(
                self.key, self.value_type, self.hints
            )
            object.__setattr__(self, "semantic_type", sem_type)
            object.__setattr__(self, "hints", hints)
        if (
            self.value_type == "array"
            and self.element_keys
            and not self.element_semantic_types
        ):
            elem_sem, samples = _infer_fallback_array_elements(
                self.path, self.element_keys, self.sample_pointers
            )
            object.__setattr__(self, "element_semantic_types", elem_sem)
            object.__setattr__(self, "sample_pointers", samples)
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
        raise ValueError(f"semantic_type must be a non-empty string, got {value!r}.")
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
    is_mutable: bool,
    classifier: PointerTypeClassifier = _DEFAULT_CLASSIFIER,
) -> PointerSummary:
    """Builds a PointerSummary for an array node without recursing into indices."""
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
    return PointerSummary(
        path=path,
        value_type="array",
        cardinality=len(items),
        element_keys=tuple(element_keys),
        sample_type_by_key=sample_type_by_key,
        mutable_hint=is_mutable,
        semantic_type=sem_type,
        key=unescaped_key,
        label=humanize_key(unescaped_key),
        element_semantic_types=element_semantic_types,
        sample_pointers=sample_pointers,
    )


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
_GROUP_SUBTITLE_KEYS: frozenset[str] = frozenset({"description", "subtitle", "summary"})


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
    summary: PointerSummary, mapping_items: Sequence[Mapping[str, Any]], inner_key: str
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
        summary.element_semantic_types.get(k) in _NON_WRAPPER_ELEMENT_TYPES
        for k in other_keys
    )


def _detect_group_inner_key(
    items: Sequence[Any], summary: PointerSummary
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
            and _is_group_wrapper_summary(summary, mapping_items, c)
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
    """Evaluates `secret_filter` against a candidate group label/subtitle key.

    The probe carries the semantic type `classifier` assigns to `value`, so a
    semantic `secret_filter` sees the same pointer `inspect_pointers` offers.
    """
    check = secret_filter if secret_filter is not None else is_secret_pointer
    esc_key = _escape_pointer_segment(key)
    sem_type, hints = classifier.classify_scalar(value, key, siblings=siblings)
    probe = PointerSummary(
        path=f"{parent_path}/{idx}/{esc_key}",
        value_type=_classify_value_type(value) or "string",
        cardinality=1,
        semantic_type=sem_type,
        hints=hints,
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


def _pick_group_subtitle_key(
    elem: Mapping[str, Any],
    inner_key: str,
    label_key: str | None,
    *,
    parent_path: str = "",
    idx: int = 0,
    classifier: PointerTypeClassifier = _DEFAULT_CLASSIFIER,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> str | None:
    """Chooses an optional short subtitle/description key from a group element."""
    for key, val in elem.items():
        skey = str(key)
        if (
            skey != label_key
            and skey.lower() in _GROUP_SUBTITLE_KEYS
            and _is_group_text_scalar(val)
            and _is_group_key_usable(
                skey,
                elem,
                inner_key,
                parent_path=parent_path,
                idx=idx,
                classifier=classifier,
                secret_filter=secret_filter,
                exclude=exclude,
            )
        ):
            return skey
    return None


def _summarize_grouped_sections(
    path: str,
    items: Sequence[Any],
    inner_key: str,
    is_mutable: bool,
    classifier: PointerTypeClassifier,
    *,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> list[PointerSummary]:
    """Builds `PointerSummary` entries for non-empty inner mapping arrays under `path`."""
    sections: list[PointerSummary] = []
    esc_inner = _escape_pointer_segment(inner_key)
    for idx, elem in enumerate(items):
        if not isinstance(elem, Mapping):
            continue
        inner_val = elem.get(inner_key)
        if not _is_mapping_sequence(inner_val):
            continue
        section_path = f"{path}/{idx}/{esc_inner}"
        base = _summarize_array(
            section_path, cast(Sequence[Any], inner_val), is_mutable, classifier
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
        subtitle_key = _pick_group_subtitle_key(
            elem,
            inner_key,
            label_key,
            parent_path=path,
            idx=idx,
            classifier=classifier,
            secret_filter=secret_filter,
            exclude=exclude,
        )
        hints: dict[str, str] = {
            **base.hints,
            "groupParent": path,
            "groupIndex": str(idx),
            "groupInnerKey": esc_inner,
        }
        sec_label = base.label
        if label_key is not None:
            esc_lbl = _escape_pointer_segment(label_key)
            lbl_val = str(elem[label_key]).strip()
            hints["groupLabelKey"] = esc_lbl
            hints["groupLabelPointer"] = f"{path}/{idx}/{esc_lbl}"
            hints["groupLabel"] = lbl_val
            sec_label = lbl_val
        if subtitle_key is not None:
            esc_sub = _escape_pointer_segment(subtitle_key)
            hints["groupSubtitlePointer"] = f"{path}/{idx}/{esc_sub}"
            hints["groupSubtitle"] = str(elem[subtitle_key]).strip()
        sections.append(
            replace(base, hints=hints, label=sec_label, parent=f"{path}/{idx}")
        )
    return sections


def _summarize_mapping_node(
    path: str,
    value: Mapping[str, Any],
    raw_key: str,
    is_mutable: bool,
) -> PointerSummary:
    """Builds a `PointerSummary` for a nested mapping (empty or non-empty)."""
    sem_type = SemanticType.OBJECT if value else SemanticType.EMPTY
    return PointerSummary(
        path=path,
        value_type="object",
        cardinality=len(value),
        mutable_hint=is_mutable,
        semantic_type=sem_type,
        key=raw_key,
        label=humanize_key(raw_key),
    )


def _append_sequence_pointers(
    path: str,
    value: Sequence[Any],
    is_mutable: bool,
    out: list[PointerSummary],
    *,
    classifier: PointerTypeClassifier,
    detect_groups: bool,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> None:
    """Appends `PointerSummary` entries for `value`, including grouped section arrays."""
    parent_summary = _summarize_array(path, value, is_mutable, classifier)
    inner_key = (
        _detect_group_inner_key(value, parent_summary) if detect_groups else None
    )
    sections = (
        _summarize_grouped_sections(
            path,
            value,
            inner_key,
            is_mutable,
            classifier,
            secret_filter=secret_filter,
            exclude=exclude,
        )
        if inner_key is not None
        else []
    )
    if inner_key is not None and sections:
        parent_hints = {
            **parent_summary.hints,
            "hasGroupedSections": "true",
            "groupInnerKey": _escape_pointer_segment(inner_key),
        }
        out.append(replace(parent_summary, hints=parent_hints))
        out.extend(sections)
        return
    out.append(parent_summary)


_MAX_INSPECT_DEPTH = 32


def _traverse_mapping(
    node: Mapping[str, Any],
    prefix: str,
    mutable_set: set[str],
    out: list[PointerSummary],
    *,
    classifier: PointerTypeClassifier,
    detect_groups: bool,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
    depth: int = 0,
) -> None:
    """Recursively walks `node` and appends `PointerSummary` entries to `out`."""
    if depth >= _MAX_INSPECT_DEPTH:
        return
    for raw_key, value in node.items():
        raw_key_str = str(raw_key)
        if not raw_key_str or raw_key_str in _FORBIDDEN_POINTER_KEYS:
            continue
        path = f"{prefix}/{_escape_pointer_segment(raw_key_str)}"
        is_mutable = _is_mutable_path(path, mutable_set)
        if isinstance(value, Mapping):
            out.append(_summarize_mapping_node(path, value, raw_key_str, is_mutable))
            if value:
                _traverse_mapping(
                    value,
                    path,
                    mutable_set,
                    out,
                    classifier=classifier,
                    detect_groups=detect_groups,
                    secret_filter=secret_filter,
                    exclude=exclude,
                    depth=depth + 1,
                )
            continue
        if isinstance(value, Sequence) and not isinstance(
            value, (str, bytes, bytearray)
        ):
            _append_sequence_pointers(
                path,
                value,
                is_mutable,
                out,
                classifier=classifier,
                detect_groups=detect_groups,
                secret_filter=secret_filter,
                exclude=exclude,
            )
            continue
        scalar_type = _classify_value_type(value)
        if scalar_type is None:
            continue
        sem_type, hints = classifier.classify_scalar(value, raw_key_str, siblings=node)
        out.append(
            PointerSummary(
                path=path,
                value_type=scalar_type,
                cardinality=1,
                mutable_hint=is_mutable,
                semantic_type=sem_type,
                hints=hints,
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
    return {str(p) for p in paths}


def _inspect_payload_pointers(
    payload: Mapping[str, Any],
    *,
    mutable_paths: Collection[str] = (),
    classifier: PointerTypeClassifier | None = None,
    detect_groups: bool = True,
    secret_filter: Callable[[PointerSummary], bool] | None = None,
    exclude: Collection[str] = (),
) -> list[PointerSummary]:
    """Undecorated core pointer extractor shared by `inspect_payload_pointers` and `inspect_pointers`."""
    mutable_set = _validate_path_collection(mutable_paths, "mutable_paths")
    active_classifier = classifier if classifier is not None else _DEFAULT_CLASSIFIER
    active_secret_filter = (
        secret_filter if secret_filter is not None else is_secret_pointer
    )
    results: list[PointerSummary] = []
    _traverse_mapping(
        payload,
        "",
        mutable_set,
        results,
        classifier=active_classifier,
        detect_groups=detect_groups,
        secret_filter=active_secret_filter,
        exclude=exclude,
    )
    return results


@experimental
def inspect_payload_pointers(
    payload: Mapping[str, Any],
    *,
    mutable_paths: Collection[str] = (),
    classifier: PointerTypeClassifier | None = None,
    detect_groups: bool = True,
) -> list[PointerSummary]:
    """Extracts RFC 6901 JSON Pointer summaries from a structured data payload.

    Args:
        payload: Root mapping representing the surface data model.
        mutable_paths: JSON Pointer paths (or parent prefixes) that are
            user-editable.
        classifier: Optional `PointerTypeClassifier` overriding the default
            `BasicEnglishTypeClassifier`.
        detect_groups: Whether to synthesize section pointers for arrays of
            grouped mapping objects (default `True`).

    Returns:
        A list of `PointerSummary` entries in traversal order.
    """
    return _inspect_payload_pointers(
        payload,
        mutable_paths=mutable_paths,
        classifier=classifier,
        detect_groups=detect_groups,
    )


_SECRET_EXACT_TOKENS = frozenset({
    "ssn",
    "iban",
    "secret",
    "secrets",
    "authorization",
    "credential",
    "credentials",
    "passwd",
    "passphrase",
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
_SECRET_SUFFIX_TOKENS = frozenset({
    "password",
    "passwords",
    "secret",
    "secrets",
    "cookie",
    "cookies",
})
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
    ("api", "key"),
    ("api", "keys"),
    ("private", "key"),
    ("private", "keys"),
    ("access", "key"),
    ("access", "keys"),
    ("secret", "key"),
    ("secret", "keys"),
    ("session", "id"),
    ("session", "cookie"),
    ("auth", "cookie"),
    ("set", "cookie"),
    ("card", "number"),
    ("credit", "card"),
    ("auth", "header"),
    ("password", "confirm"),
    ("password", "confirmation"),
    ("password", "hash"),
    ("password", "digest"),
})


def _is_secret_key_name(key: str) -> bool:
    """Returns whether `key` names a credential or sensitive identifier using whole-token matching."""
    tokens = _split_key_tokens(key)
    if not tokens:
        return False
    if any(tok in _SECRET_EXACT_TOKENS for tok in tokens):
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
    return any(path == ex or path.startswith(f"{ex}/") for ex in exclude)


def _is_excluded_array_element(
    array_path: str, element_key: str, exclude: Collection[str]
) -> bool:
    """Returns whether `element_key` under `array_path` is excluded by `exclude`."""
    return _is_excluded_path(
        f"{array_path}/0/{element_key}", exclude
    ) or _is_excluded_path(f"{array_path}/{element_key}", exclude)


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
    kept_key_set = set(kept_keys)
    return replace(
        ptr,
        sample_pointers=kept_samples,
        element_keys=kept_keys,
        sample_type_by_key={
            k: v for k, v in ptr.sample_type_by_key.items() if k in kept_key_set
        },
        element_semantic_types={
            k: v for k, v in ptr.element_semantic_types.items() if k in kept_key_set
        },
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
            value_type=cast(PointerValueType, ptr.sample_type_by_key.get(k, "string")),
            cardinality=1,
            semantic_type=ptr.element_semantic_types.get(k, SemanticType.STRING),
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
            PointerSummary(path=sp, value_type="string", cardinality=1)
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

    def _is_allowlisted_path(self, ptr: PointerSummary) -> bool:
        return any(
            ptr.path == p or ptr.path.startswith(f"{p}/") for p in self._allowlist_paths
        )

    def __call__(self, ptr: PointerSummary) -> bool:
        if self._is_allowlisted_path(ptr):
            return False
        if self._segment_is_secret(ptr.key):
            return True
        if ptr.path and ptr.path != "/":
            return any(
                self._segment_is_secret(_unescape_pointer_segment(seg))
                for seg in ptr.path.lstrip("/").split("/")
            )
        return False


def _without_non_mutable_secrets(
    pointers: Sequence[PointerSummary],
    *,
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
        cleaned.append(
            _filter_array_secret_keys(
                p,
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
    exclude_set = _validate_path_collection(exclude, "exclude")
    mutable_set = _validate_path_collection(mutable_paths, "mutable_paths")
    return tuple(
        _without_non_mutable_secrets(
            _with_labels(
                _without_excluded(
                    _inspect_payload_pointers(
                        data,
                        mutable_paths=mutable_set,
                        classifier=classifier,
                        detect_groups=detect_groups,
                        secret_filter=is_secret,
                        exclude=exclude_set,
                    ),
                    exclude_set,
                ),
                dict(labels) if labels else {},
            ),
            secret_filter=is_secret,
            explicit_mutable_paths=mutable_set,
        )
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

    def drops_field(
        self,
        path: str,
        key: str,
        value: Any,
        array_path: str | None,
        siblings: Mapping[str, Any] | None = None,
    ) -> bool:
        """Returns whether the mapping field at `path` is left out.

        Args:
            path: JSON Pointer of the field.
            key: Unescaped key of the field.
            value: Value of the field.
            array_path: JSON Pointer of the array whose element holds the
                field, or None when the field is not directly in an array
                element.
            siblings: Mapping that holds the field, passed to the classifier
                for sibling-aware rules.
        """
        if not key or key in _FORBIDDEN_POINTER_KEYS:
            return True
        if _is_excluded_path(path, self.exclude):
            return True
        esc_key = _escape_pointer_segment(key)
        if array_path is not None and _is_excluded_array_column(
            array_path, esc_key, self.exclude
        ):
            return True
        if path in self.explicit_mutable_paths:
            return False
        if array_path is not None and (
            f"{array_path}/{esc_key}" in self.explicit_mutable_paths
            or f"{array_path}/0/{esc_key}" in self.explicit_mutable_paths
        ):
            return False
        raw_type = _classify_value_type(value)
        sem_type: str
        hints: Mapping[str, Any] = {}
        cardinality = 1
        if raw_type == "object":
            sem_type = SemanticType.OBJECT if value else SemanticType.EMPTY
            cardinality = len(value)
        elif raw_type == "array":
            sem_type = SemanticType.ARRAY if value else SemanticType.EMPTY
            cardinality = len(value)
        elif raw_type is not None:
            # Match the semantic type `inspect_pointers` gives this scalar, so
            # a semantic `is_secret` drops the same fields in both functions.
            sem_type, hints = self.classifier.classify_scalar(
                value, key, siblings=siblings
            )
        else:
            sem_type = SemanticType.EMPTY
        probe = PointerSummary(
            path=path,
            value_type=raw_type or "string",
            cardinality=cardinality,
            semantic_type=sem_type,
            hints=hints,
            key=key,
            label=humanize_key(key),
        )
        return self.is_secret(probe)


def _redact_value(
    value: Any, path: str, rules: _RedactionRules, array_path: str | None = None
) -> Any:
    """Copies `value`, leaving out the fields that `rules` drops."""
    if isinstance(value, Mapping):
        kept: dict[str, Any] = {}
        for raw_key, child in value.items():
            key = str(raw_key)
            child_path = f"{path}/{_escape_pointer_segment(key)}"
            if not rules.drops_field(
                child_path, key, child, array_path, siblings=value
            ):
                kept[key] = _redact_value(child, child_path, rules)
        return kept
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        # An excluded element becomes None rather than being removed, so the
        # indices of the elements after it stay the same.
        return [
            (
                None
                if _is_excluded_path(f"{path}/{idx}", rules.exclude)
                else _redact_value(item, f"{path}/{idx}", rules, array_path=path)
            )
            for idx, item in enumerate(value)
        ]
    return value


@experimental
def redact_payload(
    data: Mapping[str, Any],
    *,
    exclude: Collection[str] = (),
    mutable_paths: Collection[str] = (),
    is_secret: Callable[[PointerSummary], bool] | None = None,
    classifier: PointerTypeClassifier | None = None,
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
        TypeError: If `exclude` or `mutable_paths` is a string.
    """
    rules = _RedactionRules(
        exclude=frozenset(_validate_path_collection(exclude, "exclude")),
        explicit_mutable_paths=frozenset(
            _validate_path_collection(mutable_paths, "mutable_paths")
        ),
        is_secret=is_secret if is_secret is not None else is_secret_pointer,
        classifier=classifier if classifier is not None else _DEFAULT_CLASSIFIER,
    )
    redacted: dict[str, Any] = _redact_value(data, "", rules)
    return redacted
