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

"""Protocol v0.9 data models, bindings, actions, and type aliases for A2UI builders.

Re-exports ``DataBinding`` from ``a2ui.core.schema.v0_9`` and defines
return-typed ``FunctionCall`` subclasses, ``AccessibilityAttributes``,
``ActionEvent``, ``CheckRule``, ``Action``, and ``DynamicChildList`` locally
for ergonomic, statically and runtime type-checked authoring.
"""

from __future__ import annotations

from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    ClassVar,
    Generic,
    Optional,
    Sequence,
    TypeAlias,
    Union,
)

from pydantic import (
    AfterValidator,
    AliasChoices,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    ValidationInfo,
    model_validator,
)
from typing_extensions import Self

from a2ui.core.schema.v0_9 import (
    AccessibilityAttributes as _CoreAccessibilityAttributes,
    ActionEvent as _CoreActionEvent,
    CheckRule as _CoreCheckRule,
    DataBinding as DataBinding,
    FunctionCall as _CoreFunctionCall,
)
from ..core.base_model import (
    PRESERVE_MODEL_EXTRA,
    BuilderBaseModel,
    PreservedExtraMixin,
)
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

if TYPE_CHECKING:
    from typing_extensions import TypeVar

    _ReturnT = TypeVar("_ReturnT", covariant=True, default=Any)

    class FunctionCall(_CoreFunctionCall, Generic[_ReturnT]):
        """Protocol FunctionCall parameterized by its static return type."""

        model_config = ConfigDict(populate_by_name=True)
        _declared_return_type: ClassVar[str | None] = None

    class StringFunctionCall(FunctionCall[StringReturn]):
        """A catalog FunctionCall returning a string value."""

        _declared_return_type: ClassVar[str | None] = "string"

    class NumberFunctionCall(FunctionCall[NumberReturn]):
        """A catalog FunctionCall returning a numeric value."""

        _declared_return_type: ClassVar[str | None] = "number"

    class BooleanFunctionCall(FunctionCall[BooleanReturn]):
        """A catalog FunctionCall returning a boolean value."""

        _declared_return_type: ClassVar[str | None] = "boolean"

    class ArrayFunctionCall(FunctionCall[ArrayReturn]):
        """A catalog FunctionCall returning an array value."""

        _declared_return_type: ClassVar[str | None] = "array"

    class ObjectFunctionCall(FunctionCall[ObjectReturn]):
        """A catalog FunctionCall returning an object value."""

        _declared_return_type: ClassVar[str | None] = "object"

    class VoidFunctionCall(FunctionCall[VoidReturn]):
        """A catalog FunctionCall with no return value (side-effect actions only)."""

        _declared_return_type: ClassVar[str | None] = "void"

    class AnyFunctionCall(FunctionCall[Any]):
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
    FunctionCall = _CoreFunctionCall

    class _TypedFunctionCall(_CoreFunctionCall):
        """Runtime base enforcing ``__init__`` Dynamic* argument types on generated function calls."""

        @classmethod
        def __pydantic_init_subclass__(cls, **kwargs: Any) -> None:
            super().__pydantic_init_subclass__(**kwargs)
            precompile_arg_adapters(cls)

        @model_validator(mode="after")
        def _validate_declared_args(self, info: ValidationInfo) -> Self:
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

    def _reject_call_in_binding(value: DataBinding) -> DataBinding:
        if value.model_extra and "call" in value.model_extra:
            raise ValueError("DataBinding cannot also contain 'call'.")
        return value

    def _reject_path_in_function_call(value: FunctionCall) -> FunctionCall:
        if value.model_extra and "path" in value.model_extra:
            raise ValueError("FunctionCall cannot also contain 'path'.")
        return value

    _DataBinding = Annotated[
        DataBinding,
        AfterValidator(_reject_call_in_binding),
        PRESERVE_MODEL_EXTRA,
    ]
    _GuardedFn = Annotated[
        FunctionCall,
        AfterValidator(_reject_path_in_function_call),
        PRESERVE_MODEL_EXTRA,
    ]

    _StringFn = Annotated[
        _GuardedFn,
        validate_function_return_type(
            frozenset({"string"}), infer_return_type="string"
        ),
    ]
    _NumberFn = Annotated[
        _GuardedFn,
        validate_function_return_type(
            frozenset({"number"}), infer_return_type="number"
        ),
    ]
    _BooleanFn = Annotated[
        _GuardedFn,
        validate_function_return_type(
            frozenset({"boolean"}), infer_return_type="boolean"
        ),
    ]
    _ArrayFn = Annotated[
        _GuardedFn,
        validate_function_return_type(frozenset({"array"}), infer_return_type="array"),
    ]
    NonVoidFunctionCall = Annotated[
        _GuardedFn,
        validate_function_return_type(
            frozenset({"string", "number", "boolean", "array", "object", "any"})
        ),
    ]
    _AnyFn = _GuardedFn


# Canonical Protocol Type Aliases
DynamicString = Union[StrictStr, _DataBinding, _StringFn]
DynamicNumber = Union[StrictInt, StrictFloat, _DataBinding, _NumberFn]
DynamicBoolean = Union[StrictBool, _DataBinding, _BooleanFn]
DynamicArray = Union[_DataBinding, _ArrayFn, Sequence[Any]]
DynamicStringList = Union[_DataBinding, _ArrayFn, Sequence[StrictStr]]
DynamicValue = Union[
    StrictStr,
    StrictInt,
    StrictFloat,
    StrictBool,
    _DataBinding,
    NonVoidFunctionCall,
    Sequence[Any],
]


class CheckRule(PreservedExtraMixin, _CoreCheckRule):
    """A single validation rule applied to an input component."""

    condition: DynamicBoolean = Field(...)

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        return coerce_core_model(cls, _CoreCheckRule, data)


class AccessibilityAttributes(PreservedExtraMixin, _CoreAccessibilityAttributes):
    """Attributes to enhance accessibility for assistive technologies."""

    label: DynamicString | None = Field(default=None)
    description: DynamicString | None = Field(default=None)

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        return coerce_core_model(cls, _CoreAccessibilityAttributes, data)


class ActionEvent(PreservedExtraMixin, _CoreActionEvent):
    """The event to dispatch to the server."""

    context: dict[str, DynamicValue] | None = Field(  # type: ignore[assignment]
        default=None
    )

    @model_validator(mode="before")
    @classmethod
    def _coerce_core(cls, data: Any) -> Any:
        return coerce_core_model(cls, _CoreActionEvent, data)


class Action(BuilderBaseModel):
    """Dispatches either a server ``event`` or a client ``function_call`` (mutually exclusive)."""

    event: Optional[ActionEvent] = None
    function_call: Optional[_AnyFn] = Field(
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


ChildList: TypeAlias = Union[Sequence[Child], DynamicChildList]

__all__ = [
    "AccessibilityAttributes",
    "Action",
    "ActionEvent",
    "AnyFunctionCall",
    "ArrayFunctionCall",
    "BooleanFunctionCall",
    "CheckRule",
    "ChildList",
    "DataBinding",
    "DynamicArray",
    "DynamicBoolean",
    "DynamicChildList",
    "DynamicNumber",
    "DynamicString",
    "DynamicStringList",
    "DynamicValue",
    "FunctionCall",
    "NonVoidFunctionCall",
    "NumberFunctionCall",
    "ObjectFunctionCall",
    "StringFunctionCall",
    "VoidFunctionCall",
]
