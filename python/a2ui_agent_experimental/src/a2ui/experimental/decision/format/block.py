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


def _normalize_pointer(raw: str, *, field_name: str, allow_bare: bool = False) -> str:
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


def _parse_actions(raw_actions: Any) -> tuple[ActionSpec, ...]:
    """Parses the `actions` mapping or list into typed `ActionSpec` records."""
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
            label = str(entry.get("label") or action_id).strip()
            raw_ctx = entry.get("context")
            if raw_ctx is None:
                raw_ctx = {}
            if not isinstance(raw_ctx, Mapping):
                raise ValueError(f"Action {action_id!r}: 'context' must be a mapping.")
            context = {
                str(k): _normalize_pointer(
                    str(v),
                    field_name=f"Action {action_id!r}: context[{k!r}]",
                    allow_bare=True,
                )
                for k, v in raw_ctx.items()
            }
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
    parsed = {
        _normalize_pointer(str(k), field_name="labels", allow_bare=True): str(v)
        for k, v in raw.items()
    }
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
        surface_id = raw.get("surfaceId") or raw.get("surface_id")
        if not isinstance(surface_id, str) or not surface_id.strip():
            raise ValueError("DecisionBlock requires a non-empty 'surfaceId'.")
        delete = bool(raw.get("delete", False))
        intent = str(raw.get("intent") or "").strip()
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
        title = str(raw["title"]).strip() if raw.get("title") is not None else None
        summary = (
            str(raw["summary"]).strip() if raw.get("summary") is not None else None
        )
        raw_layout = raw.get("layout")
        if raw_layout is None:
            layout: tuple[str, ...] = ()
        elif isinstance(raw_layout, Sequence) and not isinstance(
            raw_layout, (str, bytes)
        ):
            layout = tuple(str(x).strip() for x in raw_layout if str(x).strip())
        else:
            raise ValueError("layout: expected a list of layout brief strings.")
        fallback_dsl = (
            str(raw["fallbackDsl"]) if raw.get("fallbackDsl") is not None else None
        )
        return cls(
            surface_id=surface_id.strip(),
            intent=intent,
            payload=MappingProxyType(dict(payload_dict)),
            title=title or None,
            summary=summary or None,
            actions=_parse_actions(raw.get("actions")),
            mutable_paths=_parse_pointer_tuple(
                raw.get("mutablePaths"), field_name="mutablePaths", allow_bare=True
            ),
            exclude=_parse_pointer_tuple(
                raw.get("exclude"), field_name="exclude", allow_bare=False
            ),
            labels=_parse_labels(raw.get("labels")),
            layout=layout,
            replace=bool(raw.get("replace", False)),
            delete=False,
            fallback_dsl=fallback_dsl,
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

    def __post_init__(self) -> None:
        if not isinstance(self.catalog_id, str) or not self.catalog_id.strip():
            raise ValueError("CatalogPreset.catalog_id must be a non-empty string.")
