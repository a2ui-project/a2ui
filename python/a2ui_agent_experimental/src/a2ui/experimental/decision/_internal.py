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

"""Shared internal utilities for `a2ui.experimental.decision` tracks."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from enum import Enum
import json
import math
import re
from typing import Any

from a2ui.core import (
    A2uiCatalogError,
    A2uiValidationError,
    CatalogApi,
    to_protocol_version,
)
from a2ui.core.schema import ProtocolVersion

_RFC6901_POINTER_RE = re.compile(r"^(/([^~/]|~[01])*)*$")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")


class _WireEnum(str, Enum):
    """String enum whose `str()`, `format()`, and `hash()` follow the wire value.

    Since Python 3.11, `format()` on a plain `(str, Enum)` member returns
    `ClassName.MEMBER`, which would break f-string keys such as
    ``f"{query.task}:{query.prompt}"`` used by decision models.
    """

    def __str__(self) -> str:
        return str.__str__(self)

    def __format__(self, format_spec: str) -> str:
        return str.__format__(str(self), format_spec)

    def __hash__(self) -> int:
        return str.__hash__(self)


def _validate_unit_interval(value: float, *, name: str) -> float:
    """Validates that `value` is a finite number in `[0.0, 1.0]`, rejecting `bool`."""
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
        or not (0.0 <= value <= 1.0)
    ):
        raise ValueError(
            f"{name} must be a finite number in [0.0, 1.0], got {value!r}."
        )
    return float(value)


def _compose_secret_filter(
    is_secret: Callable[[Any], bool] | None,
) -> Callable[[Any], bool] | None:
    """Composes a custom `is_secret` predicate additively with `is_secret_pointer`.

    `DefaultSecretFilter` instances are returned as-is so explicit allowlists
    remain effective; any other custom callable is OR-ed with `is_secret_pointer`
    so callers adding one extra secret key never silently expose default secrets.
    """
    if is_secret is None:
        return None
    from .payload_inspector import DefaultSecretFilter, is_secret_pointer

    if isinstance(is_secret, DefaultSecretFilter):
        return is_secret
    return lambda ptr: is_secret_pointer(ptr) or bool(is_secret(ptr))


def _quote_prompt_value(value: Any) -> str:
    """Quotes `value` as a single-line JSON string, escaping control and Unicode line separators."""
    raw = json.dumps(str(value), ensure_ascii=False)
    return _CONTROL_CHAR_RE.sub(lambda m: f"\\u{ord(m.group(0)):04x}", raw)


def _validate_rfc6901_pointer(ptr: Any, *, label: str) -> str:
    """Validates that `ptr` is a non-empty RFC 6901 JSON Pointer starting with '/'."""
    if (
        not isinstance(ptr, str)
        or not ptr.startswith("/")
        or not _RFC6901_POINTER_RE.match(ptr)
    ):
        raise A2uiValidationError(
            f"{label} must be a valid RFC 6901 JSON Pointer starting with '/',"
            f" got {ptr!r}."
        )
    return ptr


def _require_v1_0_catalogs(catalogs: Sequence[CatalogApi], *, owner: str) -> None:
    """Raises `A2uiCatalogError` if any catalog does not target A2UI v1.0."""
    for catalog in catalogs:
        ver = to_protocol_version(catalog.protocol_version)
        if ver != ProtocolVersion.V1_0:
            raise A2uiCatalogError(
                f"{owner} requires A2UI v1.0 catalogs, got"
                f" {catalog.catalog_id!r} ({ver.value})."
            )
