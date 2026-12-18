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

"""A2UI Protocol v0.9 typesafe builder models and wire packaging helpers."""

from __future__ import annotations

from typing import Any

from ..core import (
    OPEN_ENUM,
    OPEN_ENUM_CONTEXT,
    BuilderBaseModel,
    CatalogRegistryInput,
    Child,
    ComponentBuilderNode,
    ComponentRef,
    ComponentTree,
    IdAllocator,
    UnknownComponent,
    deserialize_component_tree,
    flatten_component_tree,
)
from .models import (
    AccessibilityAttributes,
    Action,
    ActionEvent,
    AnyFunctionCall,
    ArrayFunctionCall,
    BooleanFunctionCall,
    CheckRule,
    ChildList,
    DataBinding,
    DynamicArray,
    DynamicBoolean,
    DynamicChildList,
    DynamicNumber,
    DynamicString,
    DynamicStringList,
    DynamicValue,
    FunctionCall,
    NonVoidFunctionCall,
    NumberFunctionCall,
    ObjectFunctionCall,
    StringFunctionCall,
    VoidFunctionCall,
)
from . import catalogs as catalogs
from .catalogs import basic as basic
from .catalogs.basic import (
    And,
    AudioPlayer,
    Button,
    ButtonVariant,
    Card,
    CheckBox,
    ChoicePicker,
    ChoicePickerDisplayStyle,
    ChoicePickerOption,
    ChoicePickerVariant,
    Column,
    DateTimeInput,
    Divider,
    DividerAxis,
    Email,
    FlexAlign,
    FlexJustify,
    FormatCurrency,
    FormatDate,
    FormatNumber,
    FormatString,
    Icon,
    IconName,
    IconNameSvgPath,
    Image,
    ImageFit,
    ImageVariant,
    Length,
    List,
    ListAlign,
    ListDirection,
    ListListStyle,
    Modal,
    Not,
    Numeric,
    OpenUrl,
    Or,
    Pluralize,
    Regex,
    Required,
    Row,
    Slider,
    TabItem,
    Tabs,
    Text,
    TextField,
    TextFieldVariant,
    TextVariant,
    Video,
)


def deserialize(
    payload: Any,
    catalogs: CatalogRegistryInput,
    *,
    root_id: str | None = None,
    surface_id: str | None = None,
    catalog_id: str | None = None,
    strict: bool = False,
) -> ComponentTree:
    """Deserializes an A2UI v0.9 / v0.9.1 wire payload or message envelope(s) into a ``ComponentTree``.

    Pass ``catalogs`` explicitly (e.g., ``basic`` or a custom catalog
    registry). When ``catalog_id`` is supplied, it overrides any
    ``createSurface.catalogId`` from the payload (and provides the catalog ID
    when no ``createSurface`` envelope is present). In lenient mode
    (``strict=False``), emits a deduplicated ``UserWarning`` whenever falling
    back to ``UnknownComponent``.
    """
    return deserialize_component_tree(
        payload,
        catalogs=catalogs,
        root_id=root_id,
        surface_id=surface_id,
        catalog_id=catalog_id,
        strict=strict,
        version="0.9",
        _warning_stacklevel=3,
    )


__all__ = [
    "OPEN_ENUM",
    "OPEN_ENUM_CONTEXT",
    "AccessibilityAttributes",
    "Action",
    "ActionEvent",
    "And",
    "AnyFunctionCall",
    "ArrayFunctionCall",
    "AudioPlayer",
    "BooleanFunctionCall",
    "BuilderBaseModel",
    "Button",
    "ButtonVariant",
    "Card",
    "CatalogRegistryInput",
    "CheckBox",
    "CheckRule",
    "Child",
    "ChildList",
    "ChoicePicker",
    "ChoicePickerDisplayStyle",
    "ChoicePickerOption",
    "ChoicePickerVariant",
    "Column",
    "ComponentBuilderNode",
    "ComponentRef",
    "ComponentTree",
    "DataBinding",
    "DateTimeInput",
    "Divider",
    "DividerAxis",
    "DynamicArray",
    "DynamicBoolean",
    "DynamicChildList",
    "DynamicNumber",
    "DynamicString",
    "DynamicStringList",
    "DynamicValue",
    "Email",
    "FlexAlign",
    "FlexJustify",
    "FormatCurrency",
    "FormatDate",
    "FormatNumber",
    "FormatString",
    "FunctionCall",
    "Icon",
    "IconName",
    "IconNameSvgPath",
    "IdAllocator",
    "Image",
    "ImageFit",
    "ImageVariant",
    "Length",
    "List",
    "ListAlign",
    "ListDirection",
    "ListListStyle",
    "Modal",
    "NonVoidFunctionCall",
    "Not",
    "NumberFunctionCall",
    "Numeric",
    "ObjectFunctionCall",
    "OpenUrl",
    "Or",
    "Pluralize",
    "Regex",
    "Required",
    "Row",
    "Slider",
    "StringFunctionCall",
    "TabItem",
    "Tabs",
    "Text",
    "TextField",
    "TextFieldVariant",
    "TextVariant",
    "UnknownComponent",
    "Video",
    "VoidFunctionCall",
    "basic",
    "catalogs",
    "deserialize",
    "flatten_component_tree",
]
