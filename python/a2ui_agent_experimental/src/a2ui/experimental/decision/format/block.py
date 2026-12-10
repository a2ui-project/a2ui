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

"""Shared contracts for the catalog-agnostic decision inference format."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
import re
from types import MappingProxyType
from typing import Any

from ..gated import GatedTemplateSpec
from ..models import ActionSpec, coerce_decision_payload

_RFC6901_POINTER_RE = re.compile(r"^/(?:[^~]|~[01])*$")
_BARE_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]*$")


def _normalize_pointer(raw: Any, *, field_name: str, allow_bare: bool = False) -> str:
    """Validates and normalizes an RFC 6901 JSON Pointer."""
    if not isinstance(raw, str) or not raw.strip():
        raise ValueError(f"{field_name}: expected non-empty JSON Pointer string.")
    if "\n" in raw or "\r" in raw:
        raise ValueError(f"{field_name}: pointer {raw!r} must not contain newlines.")
    if raw.startswith("/"):
        if not _RFC6901_POINTER_RE.match(raw):
            raise ValueError(f"{field_name}: invalid RFC 6901 JSON Pointer {raw!r}.")
        return raw
    if allow_bare and _BARE_KEY_RE.match(raw):
        return f"/{raw}"
    raise ValueError(
        f"{field_name}: expected a JSON Pointer starting with '/', got {raw!r}."
    )


def _parse_bool(raw: Any, *, field_name: str) -> bool:
    """Validates an optional boolean flag without coercing non-empty strings."""
    if raw is None:
        return False
    if isinstance(raw, bool):
        return raw
    raise ValueError(f"{field_name}: expected a boolean, got {raw!r}.")


def _parse_optional_str(raw: Any, *, field_name: str, strip: bool = True) -> str | None:
    """Validates an optional string field without stringifying other types."""
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValueError(f"{field_name}: expected a string, got {raw!r}.")
    if strip:
        return raw.strip() or None
    return raw


def _parse_actions(raw_actions: Any) -> tuple[ActionSpec, ...]:
    """Parses the `actions` mapping into typed `ActionSpec` records."""
    if raw_actions is None:
        return ()
    if isinstance(raw_actions, Mapping):
        specs: list[ActionSpec] = []
        for action_id, entry in raw_actions.items():
            if not isinstance(action_id, str) or not action_id.strip():
                raise ValueError("actions: action id must be a non-empty string.")
            if isinstance(entry, str):
                specs.append(ActionSpec(id=action_id, label=entry))
                continue
            if not isinstance(entry, Mapping):
                raise ValueError(
                    f"Action {action_id!r}: expected string label or mapping."
                )
            raw_label = entry.get("label")
            if raw_label is not None and not isinstance(raw_label, str):
                raise ValueError(
                    f"Action {action_id!r}: 'label' must be a string, got"
                    f" {raw_label!r}."
                )
            label = (raw_label or action_id).strip() or action_id.strip()
            raw_ctx = entry.get("context")
            if raw_ctx is None:
                raw_ctx = {}
            if not isinstance(raw_ctx, Mapping):
                raise ValueError(f"Action {action_id!r}: 'context' must be a mapping.")
            context: dict[str, str] = {}
            for k, v in raw_ctx.items():
                if not isinstance(k, str) or not k.strip():
                    raise ValueError(
                        f"Action {action_id!r}: context key must be a non-empty string."
                    )
                context[k] = _normalize_pointer(
                    v,
                    field_name=f"Action {action_id!r}: context[{k!r}]",
                    allow_bare=True,
                )
            specs.append(
                ActionSpec(
                    id=action_id,
                    label=label,
                    context=context,
                )
            )
        return tuple(specs)
    raise ValueError("actions: expected a mapping of action_id -> label or spec.")


def _parse_pointer_tuple(
    raw: Any, *, field_name: str, allow_bare: bool
) -> tuple[str, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, Sequence) or isinstance(raw, (str, bytes)):
        raise ValueError(f"{field_name}: expected a list of JSON Pointer strings.")
    return tuple(
        _normalize_pointer(item, field_name=field_name, allow_bare=allow_bare)
        for item in raw
    )


def _parse_labels(raw: Any) -> Mapping[str, str]:
    if raw is None:
        return MappingProxyType({})
    if not isinstance(raw, Mapping):
        raise ValueError("labels: expected a mapping of JSON Pointer -> label string.")
    parsed: dict[str, str] = {}
    for k, v in raw.items():
        pointer = _normalize_pointer(k, field_name="labels", allow_bare=True)
        if not isinstance(v, str):
            raise ValueError(f"labels[{k!r}]: expected a string label, got {v!r}.")
        parsed[pointer] = v
    return MappingProxyType(parsed)


@dataclass(frozen=True)
class DecisionBlock:
    """Compact intent and data block emitted by the conversational model.

    Separates what to display and act on from how components are laid out.
    """

    surface_id: str
    intent: str
    payload: Mapping[str, Any] = field(default_factory=lambda: MappingProxyType({}))
    title: str | None = None
    summary: str | None = None
    actions: tuple[ActionSpec, ...] = ()
    mutable_paths: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()
    labels: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))
    layout: tuple[str, ...] = ()
    replace: bool = False
    delete: bool = False
    fallback_dsl: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.surface_id, str) or not self.surface_id.strip():
            raise ValueError("DecisionBlock.surface_id must be a non-empty string.")
        if not self.delete and (
            not isinstance(self.intent, str) or not self.intent.strip()
        ):
            raise ValueError(
                "DecisionBlock.intent must be a non-empty string unless delete=True."
            )

    @classmethod
    def from_mapping(cls, raw: Mapping[str, Any]) -> DecisionBlock:
        """Parses a raw JSON mapping into a validated `DecisionBlock`."""
        if not isinstance(raw, Mapping):
            raise ValueError("DecisionBlock must be a JSON object.")
        surface_id = raw["surfaceId"] if "surfaceId" in raw else raw.get("surface_id")
        if not isinstance(surface_id, str) or not surface_id.strip():
            raise ValueError("DecisionBlock requires a non-empty 'surfaceId'.")
        delete = _parse_bool(raw.get("delete"), field_name="delete")
        raw_intent = raw.get("intent")
        if raw_intent is None:
            intent = ""
        elif isinstance(raw_intent, str):
            intent = raw_intent.strip()
        else:
            raise ValueError(f"intent: expected a string, got {raw_intent!r}.")
        if delete:
            return cls(surface_id=surface_id.strip(), intent=intent, delete=True)

        raw_payload = raw.get("payload")
        if raw_payload is None:
            payload_dict: Mapping[str, Any] = {}
        else:
            coerced = coerce_decision_payload(raw_payload)
            payload_dict = (
                coerced if isinstance(coerced, Mapping) else {"items": list(coerced)}
            )
        title = _parse_optional_str(raw.get("title"), field_name="title")
        summary = _parse_optional_str(raw.get("summary"), field_name="summary")
        raw_layout = raw.get("layout")
        if raw_layout is None:
            layout: tuple[str, ...] = ()
        elif isinstance(raw_layout, Sequence) and not isinstance(
            raw_layout, (str, bytes)
        ):
            layout_items: list[str] = []
            for item in raw_layout:
                if not isinstance(item, str):
                    raise ValueError(f"layout: expected string items, got {item!r}.")
                stripped = item.strip()
                if stripped:
                    layout_items.append(stripped)
            layout = tuple(layout_items)
        else:
            raise ValueError("layout: expected a list of layout brief strings.")
        fallback_dsl = _parse_optional_str(
            raw.get("fallbackDsl"), field_name="fallbackDsl", strip=False
        )
        return cls(
            surface_id=surface_id.strip(),
            intent=intent,
            payload=MappingProxyType(dict(payload_dict)),
            title=title,
            summary=summary,
            actions=_parse_actions(raw.get("actions")),
            mutable_paths=_parse_pointer_tuple(
                raw.get("mutablePaths"), field_name="mutablePaths", allow_bare=True
            ),
            exclude=_parse_pointer_tuple(
                raw.get("exclude"), field_name="exclude", allow_bare=False
            ),
            labels=_parse_labels(raw.get("labels")),
            layout=layout,
            replace=_parse_bool(raw.get("replace"), field_name="replace"),
            delete=False,
            fallback_dsl=fallback_dsl,
        )


@dataclass(frozen=True)
class ComponentSlotHints:
    """Declarative Tier-1 slot-binding hints for one preset component or macro.

    Attributes:
        derived_label_slots: Mapping of `label_slot_name -> source_slot_name`
            for `list[str]` slots whose labels are derived from a paired bound
            slot rather than bound as independent string-list pointers.
        numeric_as_string_slots: Names of `list[DynamicString]` slots that may
            also accept numeric payload pointers (for example, display-only
            key-value rows).
        array_template_slots: Mapping of
            `items_slot_name -> (path_slot, fields_slot, field_labels_slot)`
            indicating that selecting an object-array pointer for
            `items_slot_name` populates native collection template slots
            instead of statically unrolling per-index pointers.
    """

    derived_label_slots: Mapping[str, str] = field(
        default_factory=lambda: MappingProxyType({})
    )
    numeric_as_string_slots: frozenset[str] = frozenset()
    array_template_slots: Mapping[str, tuple[str, str, str | None]] = field(
        default_factory=lambda: MappingProxyType({})
    )


@dataclass(frozen=True)
class CatalogPreset:
    """Optional catalog-specific pack of `@macro` blocks and gated templates.

    Injected into `DecisionFormat` so the format engine itself stays
    catalog-agnostic.
    """

    catalog_id: str
    macros: tuple[Callable[..., Any], ...] = ()
    templates: tuple[GatedTemplateSpec, ...] = ()
    required_primitives: Mapping[str, frozenset[str]] = field(
        default_factory=lambda: MappingProxyType({})
    )
    slot_hints: Mapping[str, ComponentSlotHints] = field(
        default_factory=lambda: MappingProxyType({})
    )

    def __post_init__(self) -> None:
        if not isinstance(self.catalog_id, str) or not self.catalog_id.strip():
            raise ValueError("CatalogPreset.catalog_id must be a non-empty string.")
