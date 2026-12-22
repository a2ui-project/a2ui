# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Auto-generated. Do not edit manually.
from __future__ import annotations
from typing import Annotated, Any
from pydantic import BaseModel, Field, ConfigDict
from ...schema.v1_0.common_types import StrictBaseModel, DataBinding, DynamicBoolean, DynamicNumber, DynamicString, DynamicValue, FunctionCall, FunctionCommon, IndexSystemFunction
from ...schema._json_schema import KEEP_ANY_OF_MARKER, SchemaKeywords
from ...catalog.functions import FunctionApi


class RequiredArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: Any = Field(..., description="The value to check.")


class RequiredApi(FunctionApi):
    name = "required"
    schema = RequiredArgs
    return_type = "validationResult"
    description = "Checks that the value is not null, undefined, or empty."


class RegexArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicString = Field(...)
    pattern: str = Field(
        ...,
        description=(
            "The regular expression to search for in the value. Uses the A2UI regex"
            " dialect: a portable subset of ECMAScript pattern syntax in Unicode mode"
            " with no flags. Matching is case-sensitive, '.' excludes line terminators,"
            " and '^' and '$' match only at the ends of the value. Backreferences,"
            " lookbehind, named groups and '\\p{...}' are not allowed. Patterns longer"
            " than 256 code points or that could backtrack catastrophically are"
            " rejected."
        ),
    )


class RegexApi(FunctionApi):
    name = "regex"
    schema = RegexArgs
    return_type = "validationResult"
    description = "Checks that the value matches a regular expression string."


class LengthArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {
                "anyOf": [{"required": ["min"]}, {"required": ["max"]}],
                "unevaluatedProperties": False,
                KEEP_ANY_OF_MARKER: True,
            },
            drop=("additionalProperties",),
        ),
    )
    value: str | list[Any] | DataBinding | FunctionCall = Field(
        ..., description="The string or array whose length to check."
    )
    min: Annotated[int, Field(ge=0)] | None = Field(
        default=None, description="The minimum allowed length."
    )
    max: Annotated[int, Field(ge=0)] | None = Field(
        default=None, description="The maximum allowed length."
    )


class LengthApi(FunctionApi):
    name = "length"
    schema = LengthArgs
    return_type = "validationResult"
    description = "Checks string or array length constraints."


class NumericArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {
                "anyOf": [{"required": ["min"]}, {"required": ["max"]}],
                "unevaluatedProperties": False,
                KEEP_ANY_OF_MARKER: True,
            },
            drop=("additionalProperties",),
        ),
    )
    value: DynamicNumber = Field(...)
    min: float | None = Field(default=None, description="The minimum allowed value.")
    max: float | None = Field(default=None, description="The maximum allowed value.")


class NumericApi(FunctionApi):
    name = "numeric"
    schema = NumericArgs
    return_type = "validationResult"
    description = "Checks numeric range constraints."


class EmailArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicString = Field(...)


class EmailApi(FunctionApi):
    name = "email"
    schema = EmailArgs
    return_type = "validationResult"
    description = "Checks that the value is a valid email address."


class FormatStringArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicString = Field(...)


class FormatStringApi(FunctionApi):
    name = "formatString"
    schema = FormatStringArgs
    return_type = "string"
    description = (
        "Performs string interpolation of data model values and other functions in the"
        " catalog functions list and returns the resulting string. The value string can"
        " contain interpolated expressions in the `${expression}` format. Supported"
        " expression types include: JSON Pointer paths to the data model (e.g.,"
        " `${/absolute/path}` or `${relative/path}`), and renderer-side function calls"
        " (e.g., `${now()}`). Function arguments must be named (e.g.,"
        " `${formatDate(value:${/currentDate}, format:'MM-dd')}`). To include a literal"
        " `${` sequence, escape it as `\\${`."
    )


class FormatNumberArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicNumber = Field(..., description="The number to format.")
    decimals: DynamicNumber | None = Field(
        default=None,
        description=(
            "Optional. The number of decimal places to show, truncated to an integer"
            " and clamped to 0 through 100. When omitted, shows up to three fraction"
            " digits, or up to three significant digits for values with absolute"
            " magnitude below 0.001."
        ),
    )
    grouping: DynamicBoolean | None = Field(
        default=None,
        description=(
            "Optional. If true, uses locale-specific grouping separators (e.g."
            " '1,000'). If false, returns raw digits (e.g. '1000'). Defaults to true."
        ),
    )


class FormatNumberApi(FunctionApi):
    name = "formatNumber"
    schema = FormatNumberArgs
    return_type = "string"
    description = "Formats a number with the specified grouping and decimal precision."


class FormatCurrencyArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicNumber = Field(..., description="The monetary amount.")
    currency: DynamicString = Field(
        ..., description="The ISO 4217 currency code (e.g., 'USD', 'EUR')."
    )
    decimals: DynamicNumber | None = Field(
        default=None,
        description=(
            "Optional. The number of decimal places to show, truncated to an integer"
            " and clamped to 0 through 100. Defaults to the ISO 4217 minor-unit digits"
            " for the currency (e.g., 2 for USD, 0 for JPY, 3 for BHD)."
        ),
    )
    grouping: DynamicBoolean | None = Field(
        default=None,
        description=(
            "Optional. If true, uses locale-specific grouping separators (e.g."
            " '1,000'). If false, returns raw digits (e.g. '1000'). Defaults to true."
        ),
    )


class FormatCurrencyApi(FunctionApi):
    name = "formatCurrency"
    schema = FormatCurrencyArgs
    return_type = "string"
    description = "Formats a number as a currency string."


class FormatDateArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicValue = Field(..., description="The date to format.")
    format: DynamicString = Field(
        ...,
        description=(
            "A Unicode TR35 date pattern string.\n\nToken Reference:\n- Year: 'yy'"
            " (26), 'yyyy' (2026)\n- Month: 'M' (1), 'MM' (01), 'MMM' (Jan), 'MMMM'"
            " (January)\n- Day: 'd' (1), 'dd' (01), 'E' (Tue), 'EEEE' (Tuesday)\n- Hour"
            " (12h): 'h' (1-12), 'hh' (01-12) - requires 'a' for AM/PM\n- Hour (24h):"
            " 'H' (0-23), 'HH' (00-23) - Military Time\n- Minute: 'mm' (00-59)\n-"
            " Second: 'ss' (00-59)\n- Period: 'a' (AM/PM)\n\nExamples:\n- 'MMM dd,"
            " yyyy' -> 'Jan 16, 2026'\n- 'HH:mm' -> '14:30' (Military)\n- 'h:mm a' ->"
            " '2:30 PM'\n- 'EEEE, d MMMM' -> 'Friday, 16 January'"
        ),
    )


class FormatDateApi(FunctionApi):
    name = "formatDate"
    schema = FormatDateArgs
    return_type = "string"
    description = "Formats a timestamp into a string using a pattern."


class PluralizeArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicNumber = Field(
        ..., description="The numeric value used to determine the plural category."
    )
    zero: DynamicString | None = Field(
        default=None, description="String for the 'zero' category (e.g., 0 items)."
    )
    one: DynamicString | None = Field(
        default=None, description="String for the 'one' category (e.g., 1 item)."
    )
    two: DynamicString | None = Field(
        default=None,
        description="String for the 'two' category (used in Arabic, Welsh, etc.).",
    )
    few: DynamicString | None = Field(
        default=None,
        description=(
            "String for the 'few' category (e.g., small groups in Slavic languages)."
        ),
    )
    many: DynamicString | None = Field(
        default=None,
        description=(
            "String for the 'many' category (e.g., large groups in various languages)."
        ),
    )
    other: DynamicString = Field(
        ..., description="The default/fallback string (used for general plural cases)."
    )


class PluralizeApi(FunctionApi):
    name = "pluralize"
    schema = PluralizeArgs
    return_type = "string"
    description = (
        "Returns a localized string based on the count. Explicit 'zero' (when value is"
        " 0), 'one' (when value is 1), and 'two' (when value is 2) arguments take"
        " precedence when provided; otherwise resolves the Common Locale Data"
        " Repository (CLDR) plural category (zero, one, two, few, many, other)."
        " Requires an 'other' fallback. For English, just use 'one' and 'other'."
    )


class OpenUrlArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    url: (
        Annotated[str, SchemaKeywords({"format": "uri"})] | DataBinding | FunctionCall
    ) = Field(..., description="The URL to open.")


class OpenUrlApi(FunctionApi):
    name = "openUrl"
    schema = OpenUrlArgs
    return_type = "void"
    requires_user_activation = True
    description = (
        "Opens the specified URL in a browser or handler (requires user activation)."
        " This function has no return value."
    )


class AndArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    values: Annotated[list[DynamicBoolean], Field(min_length=2)] = Field(
        ..., description="The list of boolean values to evaluate."
    )


class AndApi(FunctionApi):
    name = "and"
    schema = AndArgs
    return_type = "boolean"
    description = "Performs a logical AND operation on a list of boolean values."


class OrArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    values: Annotated[list[DynamicBoolean], Field(min_length=2)] = Field(
        ..., description="The list of boolean values to evaluate."
    )


class OrApi(FunctionApi):
    name = "or"
    schema = OrArgs
    return_type = "boolean"
    description = "Performs a logical OR operation on a list of boolean values."


class NotArgs(StrictBaseModel):
    model_config = ConfigDict(
        populate_by_name=True,
        json_schema_extra=SchemaKeywords(
            {"unevaluatedProperties": False}, drop=("additionalProperties",)
        ),
    )
    value: DynamicBoolean = Field(..., description="The boolean value to negate.")


class NotApi(FunctionApi):
    name = "not"
    schema = NotArgs
    return_type = "boolean"
    description = "Performs a logical NOT operation on a boolean value."
