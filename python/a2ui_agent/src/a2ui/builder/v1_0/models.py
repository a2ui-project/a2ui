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

"""Protocol v1.0 data models, bindings, actions, and type aliases for A2UI builders.

Re-exports ``DataBinding`` and ``Extensions`` from ``a2ui.core.schema.v1_0``,
defines return-typed ``FunctionCall`` subclasses, ``AccessibilityAttributes``,
``ActionEvent``, and ``CheckRule`` with static and runtime return-type
enforcement, and provides ``ComponentBuilderNode``, ``Action``, and
``DynamicChildList`` for ergonomic authoring.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import copy
import inspect
import sys
from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    ClassVar,
    Generic,
    TypeAlias,
)

from pydantic import (
    AfterValidator,
    AliasChoices,
    AliasPath,
    ConfigDict,
    Field,
    PydanticUndefinedAnnotation,
    SerializationInfo,
    SerializerFunctionWrapHandler,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    ValidationInfo,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)
from typing_extensions import Self

from a2ui.core.schema.v1_0 import (
    AccessibilityAttributes as _CoreAccessibilityAttributes,
    ActionEvent as _CoreActionEvent,
    CheckRule as _CoreCheckRule,
    ComponentCommonMetadata,
    CreateSurfaceMetadata,
    DataBinding as DataBinding,
    Extensions as Extensions,
    FunctionCall as _CoreFunctionCall,
    LiteralObject,
)
from ..core.base_model import (
    PRESERVE_MODEL_EXTRA,
    BuilderBaseModel,
    PreservedExtraMixin,
    is_key_included,
    serialize_extra_value,
)
from ..core.base_node import ComponentBuilderNode as CoreComponentBuilderNode
from ..core.child import Child
from ..core.function_call import (
    ArrayReturn,
    BooleanReturn,
    NumberReturn,
    ObjectReturn,
    StringReturn,
    ValueReturn,
    VoidReturn,
    coerce_core_model,
    precompile_arg_adapters,
    validate_function_return_type,
    validate_typed_function_args,
)

_UNSET_CATALOG_ID: Any = object()

# From v1.0 the `ComponentCommon` envelope mixins serialize under `@`-prefixed
# wire keys. Validation also accepts the bare keys of pre-cutover payloads.
_CATALOG_ID_SERIALIZATION_ALIAS = "@catalogId"


def _catalog_id_validation_alias() -> AliasChoices:
    return AliasChoices("@catalogId", "catalogId")


def _defines_own_catalog_id(cls: type[Any]) -> bool:
    if "catalog_id" in cls.__dict__:
        return True
    if sys.version_info >= (3, 14):
        import annotationlib

        own_annotations = annotationlib.get_annotations(
            cls, format=annotationlib.Format.FORWARDREF
        )
    else:
        own_annotations = inspect.get_annotations(cls)
    return "catalog_id" in own_annotations


def _catalog_id_dump_key(model_cls: type[Any], by_alias: bool) -> str:
    if not by_alias:
        return "catalog_id"
    cat_field = model_cls.model_fields.get("catalog_id")
    if cat_field is None:
        return "catalog_id"
    return cat_field.serialization_alias or cat_field.alias or "catalog_id"


def _validate_non_empty_catalog_id(value: str | None) -> str | None:
    if value == "":
        raise ValueError("catalog_id must not be empty.")
    return value


def _validate_default_catalog_id(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not value:
        raise ValueError("catalog_id must not be empty.")
    return value


def _reject_reserved_at_extras(model: Any, model_name: str) -> None:
    extras = getattr(model, "model_extra", None)
    if not extras:
        return
    reserved = sorted(k for k in extras if k.startswith("@") and not k.startswith("@@"))
    if reserved:
        raise ValueError(
            f"{model_name} cannot contain reserved '@' keys: {', '.join(reserved)}."
        )


class ComponentBuilderNode(CoreComponentBuilderNode):
    """Base class for A2UI Protocol v1.0 component builders with envelope attributes.

    Custom catalog builders may bind a default ``catalogId`` once on a shared
    base class via ``class FooCatalogNode(ComponentBuilderNode, catalog_id=FOO_CID): ...``.

    The envelope attributes serialize as ``@catalogId``, ``@accessibility`` and
    ``@metadata``, and validation accepts both those keys and their bare forms.
    """

    _default_catalog_id: ClassVar[str | None] = None

    catalog_id: str | None = Field(
        default=None,
        serialization_alias=_CATALOG_ID_SERIALIZATION_ALIAS,
        validation_alias=_catalog_id_validation_alias(),
    )
    accessibility: AccessibilityAttributes | None = Field(
        default=None,
        serialization_alias="@accessibility",
        validation_alias=AliasChoices("@accessibility", "accessibility"),
    )
    extensions: Extensions | None = Field(
        default=None,
        serialization_alias="@metadata",
        validation_alias=AliasChoices(
            "extensions",
            AliasPath("@metadata", "extensions"),
            AliasPath("metadata", "extensions"),
        ),
    )

    def __init_subclass__(
        cls,
        *,
        catalog_id: str | None = _UNSET_CATALOG_ID,
        **kwargs: Any,
    ) -> None:
        super().__init_subclass__(**kwargs)
        if catalog_id is not _UNSET_CATALOG_ID:
            cls._default_catalog_id = _validate_default_catalog_id(catalog_id)

    @classmethod
    def __pydantic_init_subclass__(
        cls,
        *,
        catalog_id: str | None = _UNSET_CATALOG_ID,
        **kwargs: Any,
    ) -> None:
        super().__pydantic_init_subclass__(**kwargs)
        if catalog_id is not _UNSET_CATALOG_ID:
            cls._default_catalog_id = _validate_default_catalog_id(catalog_id)

        custom_wire_aliases = {
            f.alias or f.serialization_alias
            for name, f in cls.model_fields.items()
            if name not in ("catalog_id", "accessibility", "extensions")
            and (f.alias or f.serialization_alias) is not None
        }

        needs_rebuild = False

        cat_field = cls.model_fields.get("catalog_id")
        if cat_field is not None:
            new_field = copy.copy(cat_field)
            cat_changed = False

            defines_own_field = _defines_own_catalog_id(cls)
            if defines_own_field and isinstance(new_field.default, str):
                _validate_default_catalog_id(new_field.default)
            if defines_own_field and catalog_id is _UNSET_CATALOG_ID:
                if isinstance(new_field.default, str) or new_field.default is None:
                    cls._default_catalog_id = new_field.default
            inherited_cid = cls._default_catalog_id
            if not defines_own_field and new_field.default != inherited_cid:
                new_field.default = inherited_cid
                cat_changed = True

            if new_field.alias is None:
                expected_cat_val_alias: str | AliasChoices = (
                    _CATALOG_ID_SERIALIZATION_ALIAS
                    if "catalogId" in custom_wire_aliases
                    else _catalog_id_validation_alias()
                )
                if new_field.validation_alias is None or (
                    "catalogId" in custom_wire_aliases
                    and new_field.validation_alias != expected_cat_val_alias
                ):
                    new_field.validation_alias = expected_cat_val_alias
                    cat_changed = True
                if new_field.serialization_alias is None:
                    new_field.serialization_alias = _CATALOG_ID_SERIALIZATION_ALIAS
                    cat_changed = True

            if cat_changed:
                cls.model_fields["catalog_id"] = new_field
                needs_rebuild = True

        if "accessibility" in custom_wire_aliases:
            a11y_field = cls.model_fields.get("accessibility")
            if (
                a11y_field is not None
                and a11y_field.validation_alias != "@accessibility"
            ):
                new_a11y = copy.copy(a11y_field)
                new_a11y.validation_alias = "@accessibility"
                cls.model_fields["accessibility"] = new_a11y
                needs_rebuild = True

        if "metadata" in custom_wire_aliases or "extensions" in custom_wire_aliases:
            ext_field = cls.model_fields.get("extensions")
            choices: list[str | AliasPath] = []
            if "extensions" not in custom_wire_aliases:
                choices.append("extensions")
            choices.append(AliasPath("@metadata", "extensions"))
            if "metadata" not in custom_wire_aliases:
                choices.append(AliasPath("metadata", "extensions"))
            at_only_ext_alias: str | AliasPath | AliasChoices = (
                choices[0] if len(choices) == 1 else AliasChoices(*choices)
            )
            if (
                ext_field is not None
                and ext_field.validation_alias != at_only_ext_alias
            ):
                new_ext = copy.copy(ext_field)
                new_ext.validation_alias = at_only_ext_alias
                cls.model_fields["extensions"] = new_ext
                needs_rebuild = True

        if needs_rebuild:
            try:
                cls.model_rebuild(force=True, raise_errors=True)
            except PydanticUndefinedAnnotation:
                cls.model_rebuild(force=True, raise_errors=False)

    @model_validator(mode="before")
    @classmethod
    def _normalize_metadata(cls, data: Any) -> Any:
        """Validates v1.0 ``@metadata`` (and pre-cutover ``metadata``) envelopes and separates lenient extra keys."""
        if not isinstance(data, Mapping):
            return data
        ext_field = cls.model_fields.get("extensions")
        val_alias = ext_field.validation_alias if ext_field is not None else None
        bare_meta_path = AliasPath("metadata", "extensions")
        accepts_bare_meta = (
            bare_meta_path in val_alias.choices
            if isinstance(val_alias, AliasChoices)
            else val_alias == bare_meta_path
        )
        meta_keys = ("@metadata", "metadata") if accepts_bare_meta else ("@metadata",)
        if not any(k in data for k in meta_keys):
            return data

        accepts_extensions_key = (
            isinstance(val_alias, AliasChoices) and "extensions" in val_alias.choices
        )
        extensions_supplied = accepts_extensions_key and "extensions" in data
        cleaned: dict[str, Any] | None = None

        for meta_key in meta_keys:
            if meta_key not in data:
                continue
            meta = data[meta_key]
            if not isinstance(meta, Mapping):
                if meta_key == "@metadata":
                    raise ValueError("'@metadata' must be an object.")
                continue
            if "extensions" in meta and meta["extensions"] is None:
                raise ValueError(f"'{meta_key}.extensions' must not be null.")
            if not meta:
                if cleaned is None:
                    cleaned = dict(data)
                cleaned.pop(meta_key, None)
                continue
            if "extensions" in meta and not extensions_supplied:
                extra_meta = {k: v for k, v in meta.items() if k != "extensions"}
                if extra_meta:
                    if accepts_extensions_key:
                        if cleaned is None:
                            cleaned = dict(data)
                        cleaned["extensions"] = meta["extensions"]
                        cleaned[meta_key] = extra_meta
                    else:
                        raise ValueError(
                            f"{meta_key!r} contains unexpected keys:"
                            f" {', '.join(sorted(extra_meta))}."
                        )
                extensions_supplied = True

        return cleaned if cleaned is not None else data

    @field_validator("catalog_id")
    @classmethod
    def _reject_empty_catalog_id(cls, value: str | None) -> str | None:
        return _validate_non_empty_catalog_id(value)

    @model_validator(mode="after")
    def _sync_catalog_id_fields_set(self) -> Self:
        _validate_non_empty_catalog_id(self.catalog_id)
        cat_field = type(self).model_fields.get("catalog_id")
        default_cid = cat_field.default if cat_field is not None else None
        if (
            isinstance(default_cid, str)
            and "catalog_id" not in self.model_fields_set
            and self.catalog_id == default_cid
        ):
            self.model_fields_set.add("catalog_id")
        elif self.catalog_id is None:
            self.model_fields_set.discard("catalog_id")
        return self

    def model_copy(
        self,
        *,
        update: Mapping[str, Any] | None = None,
        deep: bool = False,
    ) -> Self:
        copied = super().model_copy(update=update, deep=deep)
        if copied.catalog_id is None:
            copied.model_fields_set.discard("catalog_id")
        return copied

    # Omit return annotation so Pydantic preserves each subclass's serialization JSON schema.
    @model_serializer(mode="wrap")
    def _preserve_required_none(  # type: ignore[no-untyped-def]
        self,
        handler: SerializerFunctionWrapHandler,
        info: SerializationInfo,
    ):
        data: dict[str, Any] = super()._preserve_required_none(handler, info)
        if self.catalog_id is None:
            key = _catalog_id_dump_key(type(self), info.by_alias)
            if key in data and data[key] is None:
                data.pop(key, None)
        if info.by_alias and is_key_included("@metadata", info.include, info.exclude):
            extras = (
                self.model_extra
                if self.model_extra is not None
                else self._preserved_extra
            )
            extra_meta = extras.get("@metadata") if extras else None
            if isinstance(extra_meta, Mapping):
                serialized_extra = serialize_extra_value(dict(extra_meta), info)
                existing_meta = data.get("@metadata")
                if isinstance(existing_meta, dict):
                    merged = dict(serialized_extra)
                    merged.update(existing_meta)
                    data["@metadata"] = merged
                elif existing_meta is None:
                    data["@metadata"] = dict(serialized_extra)
        return data

    @field_serializer("extensions")
    def _serialize_extensions(
        self, value: dict[str, Any] | None
    ) -> dict[str, Any] | None:
        if value is None:
            return None
        return {"extensions": value}

    @property
    def metadata(self) -> dict[str, Any] | None:
        """Returns the component's metadata envelope, or None when empty."""
        if self.extensions is None:
            return None
        return {"extensions": dict(self.extensions)}

    @metadata.setter
    def metadata(self, metadata: dict[str, Any] | None) -> None:
        """Replaces the component's metadata envelope after validating UAX #31 keys."""
        if metadata is None:
            self.extensions = None
            return
        validated = ComponentCommonMetadata.model_validate(metadata)
        self.extensions = dict(validated.extensions) if validated.extensions else None

    def with_extension(self, key: str, value: Any) -> Self:
        """Attaches or updates a single extension key on the component."""
        validated = ComponentCommonMetadata.model_validate(
            {"extensions": {**(self.extensions or {}), key: value}}
        )
        self.extensions = dict(validated.extensions) if validated.extensions else None
        return self


def set_surface_extensions(
    messages: Sequence[Any],
    *,
    surface_id: str | None = None,
    extensions: dict[str, Any] | None,
) -> list[Any]:
    """Attaches ``metadata.extensions`` to the matching ``createSurface`` message(s).

    Args:
        messages: Sequence of A2UI v1.0 message models or message dicts.
        surface_id: Optional surface ID filter. If omitted, updates all
            ``createSurface`` messages in ``messages``.
        extensions: Extension map (validated for UAX 31 keys), or ``None`` to clear.

    Returns:
        A new list of messages with ``metadata`` updated on matching ``createSurface``
        entries.
    """
    validated_meta = (
        CreateSurfaceMetadata(extensions=dict(extensions)) if extensions else None
    )
    result: list[Any] = []
    for msg in messages:
        create_surface = getattr(msg, "create_surface", None)
        if create_surface is not None:
            if surface_id is None or create_surface.surface_id == surface_id:
                updated_cs = create_surface.model_copy(
                    update={"metadata": validated_meta}
                )
                result.append(msg.model_copy(update={"create_surface": updated_cs}))
            else:
                result.append(msg)
        elif isinstance(msg, dict) and isinstance(msg.get("createSurface"), dict):
            cs = msg["createSurface"]
            if surface_id is None or cs.get("surfaceId") == surface_id:
                new_cs = dict(cs)
                if validated_meta is not None and validated_meta.extensions:
                    new_cs["metadata"] = {"extensions": dict(validated_meta.extensions)}
                else:
                    new_cs.pop("metadata", None)
                result.append({**msg, "createSurface": new_cs})
            else:
                result.append(msg)
        else:
            result.append(msg)
    return result


if TYPE_CHECKING:
    from typing_extensions import TypeVar

    _ReturnT = TypeVar("_ReturnT", covariant=True, default=Any)

    class FunctionCall(_CoreFunctionCall, Generic[_ReturnT]):
        """Protocol FunctionCall parameterized by its static return type."""

        model_config = ConfigDict(populate_by_name=True)
        _declared_return_type: ClassVar[str | None] = None
        call: str
        args: dict[str, Any] | None = None
        catalog_id: str | None = None

    class _TypedFunctionCall(FunctionCall[_ReturnT]):
        """Static base mirroring runtime declarative ``catalog_id=`` stamping."""

        _default_catalog_id: ClassVar[str | None] = None

        def __init_subclass__(
            cls,
            *,
            catalog_id: str | None = _UNSET_CATALOG_ID,
            **kwargs: Any,
        ) -> None:
            ...

    class StringFunctionCall(_TypedFunctionCall[StringReturn]):
        """A catalog FunctionCall returning a string value."""

        _declared_return_type: ClassVar[str | None] = "string"

    class NumberFunctionCall(_TypedFunctionCall[NumberReturn]):
        """A catalog FunctionCall returning a numeric value."""

        _declared_return_type: ClassVar[str | None] = "number"

    class BooleanFunctionCall(_TypedFunctionCall[BooleanReturn]):
        """A catalog FunctionCall returning a boolean value."""

        _declared_return_type: ClassVar[str | None] = "boolean"

    class ValidationResultFunctionCall(BooleanFunctionCall):
        """A catalog FunctionCall returning a validation result."""

        _declared_return_type: ClassVar[str | None] = "validationResult"

    class ArrayFunctionCall(_TypedFunctionCall[ArrayReturn]):
        """A catalog FunctionCall returning an array value."""

        _declared_return_type: ClassVar[str | None] = "array"

    class ObjectFunctionCall(_TypedFunctionCall[ObjectReturn]):
        """A catalog FunctionCall returning an object value."""

        _declared_return_type: ClassVar[str | None] = "object"

    class VoidFunctionCall(_TypedFunctionCall[VoidReturn]):
        """A catalog FunctionCall with no return value (side-effect actions only)."""

        _declared_return_type: ClassVar[str | None] = "void"

    class AnyFunctionCall(_TypedFunctionCall[Any]):
        """A catalog FunctionCall returning an arbitrary dynamic value."""

        _declared_return_type: ClassVar[str | None] = "any"

    _StringFn: TypeAlias = FunctionCall[StringReturn]
    _NumberFn: TypeAlias = FunctionCall[NumberReturn]
    _BooleanFn: TypeAlias = FunctionCall[BooleanReturn]
    _ArrayFn: TypeAlias = FunctionCall[ArrayReturn]
    NonVoidFunctionCall: TypeAlias = FunctionCall[ValueReturn]
    _AnyFn: TypeAlias = FunctionCall[Any]
    _DataBinding: TypeAlias = DataBinding

else:

    class FunctionCall(PreservedExtraMixin, _CoreFunctionCall):
        """A2UI v1.0 builder FunctionCall allowing ``catalog_id=None`` opt-out and rejecting empty ``catalog_id=""``."""

        model_config = ConfigDict(validate_assignment=True)

        @model_validator(mode="before")
        @classmethod
        def _reject_explicit_nulls(cls, data: Any, info: ValidationInfo) -> Any:
            data = coerce_core_model(cls, _CoreFunctionCall, data)
            if not isinstance(data, dict):
                return super()._reject_explicit_nulls(data)
            check_data = (
                {info.field_name: data[info.field_name]}
                if info.field_name is not None and info.field_name in data
                else data
            )
            filtered = {
                k: v
                for k, v in check_data.items()
                if not (k in ("catalog_id", "catalogId") and v is None)
            }
            if len(filtered) != len(check_data):
                super()._reject_explicit_nulls(filtered)
                return data
            super()._reject_explicit_nulls(check_data)
            return data

        @field_validator("catalog_id")
        @classmethod
        def _reject_empty_catalog_id(cls, value: str | None) -> str | None:
            return _validate_non_empty_catalog_id(value)

        @model_validator(mode="after")
        def _sync_catalog_id_fields_set(self) -> Self:
            _validate_non_empty_catalog_id(self.catalog_id)
            _reject_reserved_at_extras(self, "FunctionCall")
            if self.catalog_id is None:
                self.model_fields_set.discard("catalog_id")
            return self

        def model_copy(
            self,
            *,
            update: Mapping[str, Any] | None = None,
            deep: bool = False,
        ) -> Self:
            copied = super().model_copy(update=update, deep=deep)
            if copied.catalog_id is None:
                copied.model_fields_set.discard("catalog_id")
            return copied

        # Omit return annotation so Pydantic preserves each subclass's serialization JSON schema.
        @model_serializer(mode="wrap")
        def _strip_none_catalog_id(  # type: ignore[no-untyped-def]
            self,
            handler: SerializerFunctionWrapHandler,
            info: SerializationInfo,
        ):
            data: dict[str, Any] = handler(self)
            if self.catalog_id is None:
                key = _catalog_id_dump_key(type(self), info.by_alias)
                if key in data and data[key] is None:
                    data.pop(key, None)
            return self._append_preserved_extra(data, info)

    class _TypedFunctionCall(FunctionCall):
        """Runtime base supporting declarative ``catalog_id=`` stamping and ``__init__`` Dynamic* arg validation."""

        _default_catalog_id: ClassVar[str | None] = None

        def __init_subclass__(
            cls,
            *,
            catalog_id: str | None = _UNSET_CATALOG_ID,
            **kwargs: Any,
        ) -> None:
            super().__init_subclass__(**kwargs)
            if catalog_id is not _UNSET_CATALOG_ID:
                cls._default_catalog_id = _validate_default_catalog_id(catalog_id)

        @classmethod
        def __pydantic_init_subclass__(
            cls,
            *,
            catalog_id: str | None = _UNSET_CATALOG_ID,
            **kwargs: Any,
        ) -> None:
            super().__pydantic_init_subclass__(**kwargs)
            if catalog_id is not _UNSET_CATALOG_ID:
                cls._default_catalog_id = _validate_default_catalog_id(catalog_id)
            cat_field = cls.model_fields.get("catalog_id")
            if cat_field is not None:
                new_field = copy.copy(cat_field)
                cat_changed = False
                defines_own = _defines_own_catalog_id(cls)
                if defines_own and isinstance(new_field.default, str):
                    _validate_default_catalog_id(new_field.default)
                if defines_own and catalog_id is _UNSET_CATALOG_ID:
                    if isinstance(new_field.default, str) or new_field.default is None:
                        cls._default_catalog_id = new_field.default
                inherited = cls._default_catalog_id
                if not defines_own and new_field.default != inherited:
                    new_field.default = inherited
                    cat_changed = True
                if (
                    new_field.alias is None
                    and new_field.serialization_alias is None
                    and new_field.validation_alias is None
                ):
                    new_field.alias = "catalogId"
                    new_field.validation_alias = "catalogId"
                    new_field.serialization_alias = "catalogId"
                    cat_changed = True
                if cat_changed:
                    cls.model_fields["catalog_id"] = new_field
                    try:
                        cls.model_rebuild(force=True, raise_errors=True)
                    except PydanticUndefinedAnnotation:
                        cls.model_rebuild(force=True, raise_errors=False)
            precompile_arg_adapters(cls)

        @model_validator(mode="after")
        def _validate_declared_args(self, info: ValidationInfo) -> Self:
            _validate_non_empty_catalog_id(self.catalog_id)
            cat_field = type(self).model_fields.get("catalog_id")
            default_cid = cat_field.default if cat_field is not None else None
            if (
                isinstance(default_cid, str)
                and "catalog_id" not in self.model_fields_set
                and self.catalog_id == default_cid
            ):
                self.model_fields_set.add("catalog_id")
            elif self.catalog_id is None:
                self.model_fields_set.discard("catalog_id")
            return validate_typed_function_args(self, info.context)

    class StringFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning a string value."""

        _declared_return_type: ClassVar[str | None] = "string"

    class NumberFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning a numeric value."""

        _declared_return_type: ClassVar[str | None] = "number"

    class BooleanFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning a boolean value."""

        _declared_return_type: ClassVar[str | None] = "boolean"

    class ValidationResultFunctionCall(BooleanFunctionCall):
        """A catalog FunctionCall returning a validation result."""

        _declared_return_type: ClassVar[str | None] = "validationResult"

    class ArrayFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning an array value."""

        _declared_return_type: ClassVar[str | None] = "array"

    class ObjectFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning an object value."""

        _declared_return_type: ClassVar[str | None] = "object"

    class VoidFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall with no return value (side-effect actions only)."""

        _declared_return_type: ClassVar[str | None] = "void"

    class AnyFunctionCall(_TypedFunctionCall):
        """A catalog FunctionCall returning an arbitrary dynamic value."""

        _declared_return_type: ClassVar[str | None] = "any"

    def _reject_reserved_extra_keys(value: DataBinding) -> DataBinding:
        _reject_reserved_at_extras(value, "DataBinding")
        return value

    _DataBinding = Annotated[
        DataBinding,
        AfterValidator(_reject_reserved_extra_keys),
        PRESERVE_MODEL_EXTRA,
    ]

    _StringFn = Annotated[
        FunctionCall, validate_function_return_type(frozenset({"string"}))
    ]
    _NumberFn = Annotated[
        FunctionCall, validate_function_return_type(frozenset({"number"}))
    ]
    _BooleanFn = Annotated[
        FunctionCall,
        validate_function_return_type(frozenset({"boolean", "validationResult"})),
    ]
    _ArrayFn = Annotated[
        FunctionCall, validate_function_return_type(frozenset({"array"}))
    ]
    NonVoidFunctionCall = Annotated[
        FunctionCall,
        validate_function_return_type(
            frozenset({
                "string",
                "number",
                "boolean",
                "array",
                "object",
                "validationResult",
                "any",
            })
        ),
    ]
    _AnyFn = FunctionCall


# Canonical Protocol Type Aliases
DynamicString = StrictStr | _DataBinding | _StringFn
DynamicNumber = StrictInt | StrictFloat | _DataBinding | _NumberFn
DynamicBoolean = StrictBool | _DataBinding | _BooleanFn
DynamicArray = _DataBinding | _ArrayFn | Sequence[Any]
DynamicStringList = _DataBinding | _ArrayFn | Sequence[StrictStr]
DynamicValue = (
    StrictStr
    | StrictInt
    | StrictFloat
    | StrictBool
    | LiteralObject
    | _DataBinding
    | NonVoidFunctionCall
    | Sequence[Any]
)


class CheckRule(PreservedExtraMixin, _CoreCheckRule):
    """A single validation check rule applied to an input component.

    Enforces that ``condition`` is a ``DataBinding`` or a boolean/validationResult
    ``FunctionCall`` (or untyped/``any`` ``FunctionCall``).
    """

    model_config = ConfigDict(populate_by_name=True)
    condition: _DataBinding | _BooleanFn = Field(
        ...,
        description=(
            "Path or function call evaluating to a structured validation result"
            " object or a boolean."
        ),
    )

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        return coerce_core_model(cls, _CoreCheckRule, data)


class AccessibilityAttributes(PreservedExtraMixin, _CoreAccessibilityAttributes):
    """Attributes to enhance accessibility for assistive technologies or model understanding."""

    model_config = ConfigDict(populate_by_name=True)
    label: DynamicString | None = Field(default=None)
    description: DynamicString | None = Field(default=None)
    hidden: DynamicBoolean | None = Field(default=None)

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        return coerce_core_model(cls, _CoreAccessibilityAttributes, data)


class ActionEvent(PreservedExtraMixin, _CoreActionEvent):
    """The event to dispatch to the agent."""

    model_config = ConfigDict(populate_by_name=True)
    user_message: DynamicString | None = Field(
        default=None,
        serialization_alias="userMessage",
        validation_alias=AliasChoices("user_message", "userMessage"),
    )
    context: dict[str, DynamicValue] | None = Field(  # type: ignore[assignment]
        default=None
    )

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        data = coerce_core_model(cls, _CoreActionEvent, data)
        # ``user_message`` uses split aliases, so ``SpecBaseModel`` cannot see
        # the wire key; reject an explicit null like the core model does.
        if isinstance(data, dict):
            for key in ("userMessage", "user_message"):
                if key in data and data[key] is None:
                    raise ValueError(f"{key!r} must not be null.")
        return data


ComponentBuilderNode.model_rebuild()


class Action(BuilderBaseModel):
    """Dispatches either an agent ``event`` or a renderer/agent ``function_call`` (mutually exclusive)."""

    event: ActionEvent | None = None
    function_call: _AnyFn | None = Field(
        default=None,
        serialization_alias="functionCall",
        validation_alias=AliasChoices("function_call", "functionCall"),
    )

    @model_validator(mode="after")
    def _require_exactly_one_branch(self) -> Action:
        if (self.event is None) == (self.function_call is None):
            raise ValueError(
                "Action requires exactly one of 'event' or 'function_call'."
            )
        return self


class DynamicChildList(BuilderBaseModel):
    """Repeats ``template`` for each item in the data model array at ``path``.

    During flattening, ``template`` is emitted as a sibling component and
    replaced by its allocated ``componentId`` on the wire. ``path`` may be
    absolute (``/items``) or relative to an enclosing template scope.
    """

    path: str = Field(
        validation_alias=AliasChoices("path", "data_model_path", "dataModelPath"),
    )
    template: Child = Field(
        serialization_alias="componentId",
        validation_alias=AliasChoices("template", "componentId"),
    )


ChildList: TypeAlias = Sequence[Child] | DynamicChildList

__all__ = [
    "AccessibilityAttributes",
    "Action",
    "ActionEvent",
    "AnyFunctionCall",
    "ArrayFunctionCall",
    "BooleanFunctionCall",
    "CheckRule",
    "ChildList",
    "ComponentBuilderNode",
    "DataBinding",
    "DynamicArray",
    "DynamicBoolean",
    "DynamicChildList",
    "DynamicNumber",
    "DynamicString",
    "DynamicStringList",
    "DynamicValue",
    "Extensions",
    "FunctionCall",
    "NonVoidFunctionCall",
    "NumberFunctionCall",
    "ObjectFunctionCall",
    "StringFunctionCall",
    "ValidationResultFunctionCall",
    "VoidFunctionCall",
    "set_surface_extensions",
]
