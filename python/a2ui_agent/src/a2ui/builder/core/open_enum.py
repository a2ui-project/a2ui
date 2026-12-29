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

"""Catalog enum validator: strict ``Literal`` during authoring, open ``str`` when ``OPEN_ENUM_CONTEXT`` is set."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import (
    GetCoreSchemaHandler,
    ValidationError,
    ValidationInfo,
    ValidatorFunctionWrapHandler,
)
from pydantic_core import CoreSchema, core_schema

OPEN_ENUM_KEY = "a2ui.open_enums"

OPEN_ENUM_CONTEXT: Mapping[str, Any] = {OPEN_ENUM_KEY: True}
"""Pass as ``model_validate(..., context=OPEN_ENUM_CONTEXT)`` to accept unknown enum values."""


def _validate_open_enum(
    value: Any,
    handler: ValidatorFunctionWrapHandler,
    info: ValidationInfo,
) -> Any:
    try:
        return handler(value)
    except ValidationError:
        context = info.context
        open_enums = isinstance(context, Mapping) and (
            context.get(OPEN_ENUM_KEY) or context.get("a2ui.lenient_enums")
        )
        if open_enums and isinstance(value, str):
            return value
        raise


class _OpenEnumMetadata:
    """Pydantic metadata keeping strict ``Literal`` validation/schema with open string serialization."""

    __slots__ = ()

    def __get_pydantic_core_schema__(
        self, source_type: Any, handler: GetCoreSchemaHandler
    ) -> CoreSchema:
        inner = handler(source_type)
        # Only relax string Literal schemas; non-string literals (e.g. int/bool)
        # must stay strictly typed and never accept arbitrary strings.
        is_str_literal = inner.get("type") == "literal" and all(
            isinstance(v, str) for v in inner.get("expected", ())
        )
        if not is_str_literal:
            return inner
        # Use a ``str`` serializer on string Literal schemas so leniently parsed
        # unknown enum values inside Unions (e.g. ``Icon.name``) serialize
        # cleanly without emitting ``PydanticSerializationUnexpectedValue``.
        return core_schema.with_info_wrap_validator_function(
            _validate_open_enum,
            inner,
            serialization=core_schema.simple_ser_schema("str"),
        )

    def __repr__(self) -> str:
        return "OPEN_ENUM"


OPEN_ENUM = _OpenEnumMetadata()
"""``Annotated`` metadata preserving static ``Literal`` checking and JSON Schema while allowing open runtime parsing and warning-free serialization."""
