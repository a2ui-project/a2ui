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

"""Strict Pydantic configuration shared by all builder models."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import (
    BaseModel,
    ConfigDict,
    SerializationInfo,
    SerializerFunctionWrapHandler,
    model_serializer,
)


_MISSING: Any = object()


class BuilderBaseModel(BaseModel):
    """Base model configuring strict validation for builder components and nested items."""

    model_config = ConfigDict(
        extra="forbid",
        arbitrary_types_allowed=False,
        validate_by_name=True,
    )

    # Omit return annotation so Pydantic preserves each subclass's serialization JSON schema.
    @model_serializer(mode="wrap")
    def _preserve_required_none(  # type: ignore[no-untyped-def]
        self,
        handler: SerializerFunctionWrapHandler,
        info: SerializationInfo,
    ):
        """Preserves explicit ``None`` values on required nullable fields during ``exclude_none=True`` dumps."""
        data: dict[str, Any] = handler(self)
        if not info.exclude_none:
            return data
        include = info.include
        exclude = info.exclude
        for name, field_info in type(self).model_fields.items():
            if not field_info.is_required() or field_info.exclude:
                continue
            if info.exclude_unset and name not in self.model_fields_set:
                continue
            if getattr(self, name, _MISSING) is not None:
                continue
            if include is not None:
                if isinstance(include, Mapping):
                    inc_val: Any = include.get(name)
                    if name not in include or inc_val is False:
                        continue
                elif name not in include:
                    continue
            if exclude is not None:
                if isinstance(exclude, Mapping):
                    exc_val: Any = exclude.get(name)
                    if exc_val is True:
                        continue
                elif name in exclude:
                    continue
            key = (
                (field_info.serialization_alias or field_info.alias or name)
                if info.by_alias
                else name
            )
            data[key] = None
        return data
