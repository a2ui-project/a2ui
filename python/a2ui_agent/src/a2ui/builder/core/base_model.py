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

from collections.abc import Mapping, Sequence, Set as AbstractSet
from typing import Any

from pydantic import (
    BaseModel,
    ConfigDict,
    GetCoreSchemaHandler,
    PrivateAttr,
    SerializationInfo,
    SerializerFunctionWrapHandler,
    TypeAdapter,
    model_serializer,
    model_validator,
)
from pydantic_core import CoreSchema, core_schema
from typing_extensions import Self


_MISSING: Any = object()
_ANY_ADAPTER: TypeAdapter[Any] = TypeAdapter(Any)


def _normalize_sequence_filter(filt: Any, seq_len: int) -> Any:
    """Normalizes negative integer keys in a sequence filter to match pydantic-core."""
    if filt is None or seq_len <= 0:
        return filt
    if isinstance(filt, Mapping):
        if not any(
            isinstance(k, int) and not isinstance(k, bool) and k < 0 for k in filt
        ):
            return filt
        normalized: dict[Any, Any] = {}
        for k, v in filt.items():
            norm_k = (
                k % seq_len
                if isinstance(k, int) and not isinstance(k, bool) and k < 0
                else k
            )
            normalized[norm_k] = v
        return normalized
    if isinstance(filt, AbstractSet):
        if not any(
            isinstance(k, int) and not isinstance(k, bool) and k < 0 for k in filt
        ):
            return filt
        return {
            (
                k % seq_len
                if isinstance(k, int) and not isinstance(k, bool) and k < 0
                else k
            )
            for k in filt
        }
    return filt


def _as_filter_mapping(filt: Any) -> dict[Any, Any]:
    if isinstance(filt, Mapping):
        return dict(filt)
    if isinstance(filt, AbstractSet):
        return {k: True for k in filt}
    return {}


def _merge_filter(all_val: Any, key_val: Any) -> Any:
    """Combines an ``__all__`` filter rule with a specific key rule, matching pydantic-core."""
    all_is_container = isinstance(all_val, (Mapping, AbstractSet))
    key_is_container = isinstance(key_val, (Mapping, AbstractSet))
    if not (all_is_container and key_is_container):
        return key_val
    merged = _as_filter_mapping(all_val)
    for k, v in _as_filter_mapping(key_val).items():
        if k in merged:
            merged[k] = _merge_filter(merged[k], v)
        else:
            merged[k] = v
    return merged


def _sub_include(include: Any, key: str | int) -> tuple[bool, Any]:
    """Returns ``(allowed, child_include)`` for ``key`` under Pydantic ``include``."""
    if include is None:
        return True, None
    if isinstance(include, Mapping):
        has_key = key in include
        has_all = "__all__" in include
        if not has_key and not has_all:
            return False, None
        if has_key and has_all:
            sub = _merge_filter(include["__all__"], include[key])
        elif has_key:
            sub = include[key]
        else:
            sub = include["__all__"]
        if sub is False:
            return False, None
        return True, (None if (sub is True or sub is ...) else sub)
    if key in include or "__all__" in include:
        return True, None
    return False, None


def _sub_exclude(exclude: Any, key: str | int) -> tuple[bool, Any]:
    """Returns ``(allowed, child_exclude)`` for ``key`` under Pydantic ``exclude``."""
    if exclude is None:
        return True, None
    if isinstance(exclude, Mapping):
        has_key = key in exclude
        has_all = "__all__" in exclude
        if not has_key and not has_all:
            return True, None
        if has_key and has_all:
            sub = _merge_filter(exclude["__all__"], exclude[key])
        elif has_key:
            sub = exclude[key]
        else:
            sub = exclude["__all__"]
        if sub is True or sub is ...:
            return False, None
        if sub is False:
            return True, None
        return True, sub
    if key in exclude or "__all__" in exclude:
        return False, None
    return True, None


def is_key_included(name: str | int, include: Any, exclude: Any) -> bool:
    """Returns whether ``name`` survives Pydantic ``include`` / ``exclude`` filters."""
    inc_ok, _ = _sub_include(include, name)
    if not inc_ok:
        return False
    exc_ok, _ = _sub_exclude(exclude, name)
    return exc_ok


def serialize_extra_value(value: Any, info: SerializationInfo) -> Any:
    """JSON-encodes an extra field value when ``info.mode == 'json'``."""
    if info.mode != "json":
        return value
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, BaseModel):
        return value.model_dump(
            mode="json",
            by_alias=info.by_alias,
            exclude_none=info.exclude_none,
            round_trip=info.round_trip,
            serialize_as_any=info.serialize_as_any,
        )
    return _ANY_ADAPTER.dump_python(
        value,
        mode="json",
        by_alias=info.by_alias,
        exclude_none=info.exclude_none,
        round_trip=info.round_trip,
        serialize_as_any=info.serialize_as_any,
    )


def _restore_nested_model_extras(
    obj: Any,
    dumped: Any,
    info: SerializationInfo,
    include: Any,
    exclude: Any,
    seen: set[int],
) -> None:
    """Restores lenient ``model_extra`` keys on nested non-``PreservedExtraMixin`` models."""
    if obj is None or isinstance(obj, (str, bytes, bytearray, int, float, bool)):
        return
    if isinstance(obj, PreservedExtraMixin):
        return

    obj_id = id(obj)
    if obj_id in seen:
        return

    if isinstance(obj, BaseModel):
        if not isinstance(dumped, dict):
            return
        seen.add(obj_id)
        try:
            extras = obj.model_extra
            if extras:
                for extra_key, extra_val in extras.items():
                    if extra_key in dumped:
                        continue
                    if not is_key_included(extra_key, include, exclude):
                        continue
                    dumped[extra_key] = serialize_extra_value(extra_val, info)
            for field_name, field_info in type(obj).model_fields.items():
                if field_info.exclude:
                    continue
                inc_ok, sub_inc = _sub_include(include, field_name)
                if not inc_ok:
                    continue
                exc_ok, sub_exc = _sub_exclude(exclude, field_name)
                if not exc_ok:
                    continue
                dump_key = (
                    (field_info.serialization_alias or field_info.alias or field_name)
                    if info.by_alias
                    else field_name
                )
                if dump_key not in dumped:
                    continue
                field_val = getattr(obj, field_name, _MISSING)
                if field_val is _MISSING or field_val is None:
                    continue
                _restore_nested_model_extras(
                    field_val, dumped[dump_key], info, sub_inc, sub_exc, seen
                )
        finally:
            seen.discard(obj_id)
        return

    if isinstance(obj, Mapping):
        if not isinstance(dumped, dict):
            return
        seen.add(obj_id)
        try:
            for key, val in obj.items():
                inc_ok, sub_inc = _sub_include(include, key)
                if not inc_ok:
                    continue
                exc_ok, sub_exc = _sub_exclude(exclude, key)
                if not exc_ok:
                    continue
                dumped_key = key if key in dumped else str(key)
                if dumped_key not in dumped:
                    continue
                _restore_nested_model_extras(
                    val, dumped[dumped_key], info, sub_inc, sub_exc, seen
                )
        finally:
            seen.discard(obj_id)
        return

    if isinstance(obj, Sequence) and isinstance(dumped, (list, tuple)):
        seen.add(obj_id)
        try:
            seq_len = len(obj)
            seq_include = _normalize_sequence_filter(include, seq_len)
            seq_exclude = _normalize_sequence_filter(exclude, seq_len)
            dumped_idx = 0
            for idx, item in enumerate(obj):
                inc_ok, sub_inc = _sub_include(seq_include, idx)
                if not inc_ok:
                    continue
                exc_ok, sub_exc = _sub_exclude(seq_exclude, idx)
                if not exc_ok:
                    continue
                if dumped_idx >= len(dumped):
                    break
                _restore_nested_model_extras(
                    item, dumped[dumped_idx], info, sub_inc, sub_exc, seen
                )
                dumped_idx += 1
        finally:
            seen.discard(obj_id)


class PreservedExtraMixin(BaseModel):
    """Mixin retaining leniently parsed extra wire fields across mutations, copies, ``delattr``, and dumps."""

    _preserved_extra: dict[str, Any] = PrivateAttr(default_factory=dict)

    def __delattr__(self, item: str) -> None:
        super().__delattr__(item)
        if type(self).model_config.get("extra") != "allow":
            if item in self._preserved_extra:
                self._preserved_extra = {
                    k: v for k, v in self._preserved_extra.items() if k != item
                }

    def model_copy(
        self,
        *,
        update: Mapping[str, Any] | None = None,
        deep: bool = False,
    ) -> Self:
        copied = super().model_copy(update=update, deep=deep)
        if type(copied).model_config.get("extra") != "allow":
            extras = (
                dict(copied.model_extra)
                if copied.model_extra is not None
                else dict(copied._preserved_extra)
            )
            if update and extras:
                declared = type(copied).model_fields
                updated_extra = False
                for key, val in update.items():
                    if key not in declared and key in extras:
                        extras[key] = val
                        vars(copied).pop(key, None)
                        updated_extra = True
                if updated_extra:
                    object.__setattr__(copied, "__pydantic_extra__", dict(extras))
            copied._preserved_extra = dict(extras)
        return copied

    @model_validator(mode="after")
    def _capture_preserved_extra(self) -> Self:
        """Retains extra wire fields parsed with ``extra='allow'`` across mutations."""
        if type(self).model_config.get("extra") == "allow":
            return self
        if self.model_extra is not None:
            self._preserved_extra = dict(self.model_extra)
        elif self._preserved_extra:
            # ``validate_assignment=True`` on ``extra='forbid'`` subclasses clears
            # ``__pydantic_extra__`` when a declared field is mutated; restore it.
            object.__setattr__(self, "__pydantic_extra__", dict(self._preserved_extra))
        return self

    def _append_preserved_extra(
        self, data: dict[str, Any], info: SerializationInfo
    ) -> dict[str, Any]:
        extras = (
            self.model_extra
            if type(self).model_config.get("extra") == "allow"
            else (
                self.model_extra
                if self.model_extra is not None
                else self._preserved_extra
            )
        )
        if extras:
            include = info.include
            exclude = info.exclude
            for extra_key, extra_val in extras.items():
                if extra_key in data:
                    continue
                if not is_key_included(extra_key, include, exclude):
                    continue
                data[extra_key] = serialize_extra_value(extra_val, info)

        seen: set[int] = {id(self)}
        for name, field_info in type(self).model_fields.items():
            if field_info.exclude:
                continue
            inc_ok, sub_inc = _sub_include(info.include, name)
            if not inc_ok:
                continue
            exc_ok, sub_exc = _sub_exclude(info.exclude, name)
            if not exc_ok:
                continue
            key = (
                (field_info.serialization_alias or field_info.alias or name)
                if info.by_alias
                else name
            )
            if key not in data:
                continue
            field_val = getattr(self, name, _MISSING)
            if field_val is _MISSING or field_val is None:
                continue
            _restore_nested_model_extras(
                field_val, data[key], info, sub_inc, sub_exc, seen
            )
        return data

    # Omit return annotation so Pydantic preserves each subclass's serialization JSON schema.
    @model_serializer(mode="wrap")
    def _serialize_preserved_extra(  # type: ignore[no-untyped-def]
        self,
        handler: SerializerFunctionWrapHandler,
        info: SerializationInfo,
    ):
        """Preserves leniently parsed extra fields (including ``None`` values) on dump."""
        return self._append_preserved_extra(handler(self), info)


class _PreserveModelExtraMetadata:
    """``Annotated`` metadata preserving lenient ``model_extra`` on dump without altering JSON Schema."""

    __slots__ = ()

    def __get_pydantic_core_schema__(
        self, source_type: Any, handler: GetCoreSchemaHandler
    ) -> CoreSchema:
        schema = handler(source_type)

        def _serialize(
            value: Any,
            nxt: SerializerFunctionWrapHandler,
            info: SerializationInfo,
        ) -> Any:
            data = nxt(value)
            extras = getattr(value, "model_extra", None)
            if isinstance(data, dict) and extras:
                include = info.include
                exclude = info.exclude
                for extra_key, extra_val in extras.items():
                    if extra_key in data:
                        continue
                    if not is_key_included(extra_key, include, exclude):
                        continue
                    data[extra_key] = serialize_extra_value(extra_val, info)
            return data

        return core_schema.no_info_after_validator_function(
            lambda value: value,
            schema,
            serialization=core_schema.wrap_serializer_function_ser_schema(
                _serialize,
                info_arg=True,
                schema=schema,
            ),
        )

    def __repr__(self) -> str:
        return "PRESERVE_MODEL_EXTRA"


PRESERVE_MODEL_EXTRA = _PreserveModelExtraMetadata()


class BuilderBaseModel(PreservedExtraMixin):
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
        """Preserves required nullable ``None`` values and leniently parsed extra fields."""
        data: dict[str, Any] = handler(self)
        if info.exclude_none:
            include = info.include
            exclude = info.exclude
            for name, field_info in type(self).model_fields.items():
                if not field_info.is_required() or field_info.exclude:
                    continue
                if info.exclude_unset and name not in self.model_fields_set:
                    continue
                if getattr(self, name, _MISSING) is not None:
                    continue
                if not is_key_included(name, include, exclude):
                    continue
                key = (
                    (field_info.serialization_alias or field_info.alias or name)
                    if info.by_alias
                    else name
                )
                data[key] = None
        return self._append_preserved_extra(data, info)
