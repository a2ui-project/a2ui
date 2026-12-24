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

import json
from typing import Any, Literal
from pydantic import BaseModel, Field, ValidationError
import pytest
from a2ui.core.catalog import (
    Catalog,
    CatalogApi,
    ComponentApi,
    FunctionApi,
    FunctionImplementation,
    ModelComponentApi,
    get_common_types_schema_json,
    get_common_types_schema_map,
)
from a2ui.core.common import to_protocol_version
from a2ui.core.schema import ProtocolVersion
from a2ui.core.exceptions import A2uiCatalogError, A2uiValidationError
from a2ui.core.validation import PayloadValidator, ValidationConfig
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.basic_catalog.v1_0 import BasicCatalog as BasicCatalogV1_0
from a2ui.core.schema.v0_9.constants import PROTOCOL_VERSION


class _TestValidatorHelper:

    def __init__(self, catalog: CatalogApi):
        self.validator = PayloadValidator(catalog=catalog)

    def validate_component(self, comp_or_list: Any) -> None:
        comps = comp_or_list if isinstance(comp_or_list, list) else [comp_or_list]
        all_errors = []
        for c in comps:
            try:
                self.validator.validate_component(c)
            except A2uiValidationError as e:
                all_errors.extend(e.details)
        if all_errors:
            summary = "\n".join(
                f"{detail.path}: {detail.message}" for detail in all_errors
            )
            raise A2uiValidationError(summary, details=all_errors)

    def validate_components(self, components: Any) -> None:
        self.validate_component(components)

    def validate_function(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        return self.validator.validate_function(name, args)

    def validate_theme(self, theme: dict[str, Any]) -> None:
        self.validator.validate_theme(theme)


def _val(catalog: CatalogApi) -> _TestValidatorHelper:
    return _TestValidatorHelper(catalog)


# ==============================================================================
# 1. Catalog Initialization & Metadata
# ==============================================================================


def test_catalog_initialization_with_models():
    class EmptyModel(BaseModel):
        pass

    cat = Catalog(
        catalog_id="https://a2ui.org/model-init",
        protocol_version=PROTOCOL_VERSION,
        components=[ModelComponentApi(EmptyModel, "Empty")],
        functions=[],
    )
    assert cat.protocol_version == PROTOCOL_VERSION
    assert cat.catalog_id == "https://a2ui.org/model-init"


def test_catalog_initialization_requires_version():
    with pytest.raises(
        TypeError,
        match="protocol_version",
    ):
        Catalog(
            catalog_id="https://a2ui.org/no-version",
            components=[],
            functions=[],
        )  # type: ignore[call-arg]

    with pytest.raises(
        ValueError,
        match="protocol_version must be provided",
    ):
        Catalog(
            catalog_id="https://a2ui.org/no-version",
            protocol_version="",
            components=[],
            functions=[],
        )


def test_catalog_from_json_defaults_undeclared_version():
    # catalog_definition.json defaults protocolVersion to 0.9; the catalog
    # targets it, but `to_json` does not write a version the document lacks.
    schema = {
        "catalogId": "https://a2ui.org/spec/catalog.json",
        "components": {},
    }
    catalog = Catalog.from_json(schema)
    assert catalog.protocol_version == "0.9"
    assert "protocolVersion" not in catalog.to_json()


# ==============================================================================
# 2. Component Validation & Properties Handling (Pydantic ModelComponentApi)
# ==============================================================================


def test_component_validation_with_models():
    class ButtonComp(BaseModel):
        id: str
        component: Literal["Button"] = "Button"
        label: str

    cat = Catalog(
        catalog_id="https://a2ui.org/model",
        protocol_version=PROTOCOL_VERSION,
        components=[ModelComponentApi(ButtonComp, "Button")],
        functions=[],
    )

    # 1. Test validate_components Valid
    _val(cat).validate_components(
        [{"id": "b1", "component": "Button", "label": "Click"}]
    )

    # 2. Test validate_components Invalid missing label
    with pytest.raises((ValidationError, ValueError)) as exc_info:
        _val(cat).validate_components([{"id": "b1", "component": "Button"}])
    error_msg = str(exc_info.value)
    assert "label" in error_msg
    assert (
        "Field required" in error_msg
        or "missing" in error_msg.lower()
        or "is a required property" in error_msg
    )


def test_additional_properties_handling_with_models():
    class DefaultBox(BaseModel):
        component: Literal["DefaultBox"] = "DefaultBox"

    class AllowBox(BaseModel):
        model_config = {"extra": "allow"}
        component: Literal["AllowBox"] = "AllowBox"

    class ForbidBox(BaseModel):
        model_config = {"extra": "forbid"}
        component: Literal["ForbidBox"] = "ForbidBox"

    cat = Catalog(
        catalog_id="https://a2ui.org/model-extra",
        protocol_version=PROTOCOL_VERSION,
        components=[
            ModelComponentApi(DefaultBox, "DefaultBox"),
            ModelComponentApi(AllowBox, "AllowBox"),
            ModelComponentApi(ForbidBox, "ForbidBox"),
        ],
        functions=[],
    )

    # 1. Permits extra properties when extra is default/ignore or allow
    _val(cat).validate_components(
        [{"id": "b1", "component": "DefaultBox", "extraProp": 123}]
    )
    _val(cat).validate_components(
        [{"id": "b2", "component": "AllowBox", "extraProp": 456}]
    )

    # 2. Rejects extra properties when extra is forbid
    with pytest.raises(
        (ValidationError, ValueError),
        match="Additional properties are not allowed",
    ):
        _val(cat).validate_components(
            [{"id": "b3", "component": "ForbidBox", "extraProp": 789}]
        )


@pytest.mark.xfail(
    strict=True,
    reason=(
        "PayloadValidator checks model components with Pydantic model_validate,"
        " which ignores json_schema_extra={'unevaluatedProperties': False}."
    ),
)
def test_unevaluated_properties_handling_with_models():
    class DefaultBox(BaseModel):
        component: Literal["DefaultBox"] = "DefaultBox"

    class AllowBox(BaseModel):
        model_config = {"json_schema_extra": {"unevaluatedProperties": True}}
        component: Literal["AllowBox"] = "AllowBox"

    class ForbidBox(BaseModel):
        model_config = {"json_schema_extra": {"unevaluatedProperties": False}}
        component: Literal["ForbidBox"] = "ForbidBox"

    cat = Catalog(
        catalog_id="https://a2ui.org/model-unevaluated",
        protocol_version=PROTOCOL_VERSION,
        components=[
            ModelComponentApi(DefaultBox, "DefaultBox"),
            ModelComponentApi(AllowBox, "AllowBox"),
            ModelComponentApi(ForbidBox, "ForbidBox"),
        ],
        functions=[],
    )

    # 1. Permits extra properties when unevaluatedProperties is True or default
    _val(cat).validate_components(
        [{"id": "b1", "component": "DefaultBox", "extraProp": 123}]
    )
    _val(cat).validate_components(
        [{"id": "b2", "component": "AllowBox", "extraProp": 456}]
    )

    # 2. Rejects extra properties when unevaluatedProperties is False
    with pytest.raises(
        (ValidationError, ValueError),
        match="Additional properties are not allowed|Unevaluated properties",
    ):
        _val(cat).validate_components(
            [{"id": "b3", "component": "ForbidBox", "extraProp": 789}]
        )


def test_unrecognized_type_and_mismatched_properties_with_models():

    class CardComp(BaseModel):
        id: str
        component: Literal["Card"] = "Card"
        elevation: int = Field(..., description="Shadow elevation")

        model_config = {"extra": "forbid"}

    catalog = Catalog(
        catalog_id="https://a2ui.org/model-extended",
        protocol_version=PROTOCOL_VERSION,
        components=[ModelComponentApi(CardComp, "Card")],
        functions=[],
    )

    # 1. Unrecognized Component Type
    with pytest.raises(
        A2uiValidationError, match="Unrecognized component type 'NonExistent'"
    ):
        _val(catalog).validate_components([{"id": "c1", "component": "NonExistent"}])

    # 2. Unrecognized Properties (extra=forbid)
    with pytest.raises((ValidationError, ValueError)) as exc_info:
        _val(catalog).validate_components([{
            "id": "c1",
            "component": "Card",
            "elevation": 1,
            "extraProperty": "garbage",
        }])
    assert (
        "extra_forbidden" in str(exc_info.value)
        or "extra" in str(exc_info.value).lower()
        or "additional properties" in str(exc_info.value).lower()
    )

    # 3. Mismatched Property Type (Elevation as String instead of Integer)
    with pytest.raises((ValidationError, ValueError)) as exc_info:
        _val(catalog).validate_components(
            [{"id": "c1", "component": "Card", "elevation": "high"}]
        )
    assert (
        "int_parsing" in str(exc_info.value) or "integer" in str(exc_info.value).lower()
    )


# ==============================================================================
# 3. Function Registration & Validation (Pydantic BaseModel schemas)
# ==============================================================================


def test_function_validation_with_models():
    class CustomArgs(BaseModel):
        query: str
        limit: int

    catalog = Catalog(
        protocol_version=PROTOCOL_VERSION,
        catalog_id="https://a2ui.org/func-test",
        functions=[FunctionApi("search", schema=CustomArgs)],
    )
    val = _val(catalog)
    val.validate_function("search", {"query": "hello", "limit": 10})
    with pytest.raises(A2uiValidationError):
        val.validate_function("search", {"query": "hello", "limit": "not-an-int"})


def test_validate_function_returns_coerced_model_args():
    class SearchArgs(BaseModel):
        query: str
        limit: int = 20
        offset: int = 0

    catalog = Catalog(
        protocol_version=PROTOCOL_VERSION,
        catalog_id="https://a2ui.org/func-coerce-test",
        functions=[FunctionApi("search", schema=SearchArgs)],
    )
    val = _val(catalog)
    # Int string should be coerced to int, and offset default should be populated
    res = val.validate_function("search", {"query": "hello", "limit": "50"})
    assert res == {"query": "hello", "limit": 50, "offset": 0}


def test_nested_function_validation_with_models():
    class SearchArgs(BaseModel):
        query: str

    class SearchButton(BaseModel):
        id: str
        component: Literal["SearchButton"] = "SearchButton"
        onSearch: dict[str, Any]

    catalog = Catalog(
        protocol_version=PROTOCOL_VERSION,
        catalog_id="https://a2ui.org/nested-func-test",
        components=[ModelComponentApi(SearchButton)],
        functions=[FunctionApi("doSearch", schema=SearchArgs)],
    )
    val = _val(catalog)
    val.validate_components([{
        "id": "b1",
        "component": "SearchButton",
        "onSearch": {"call": "doSearch", "args": {"query": "test"}},
    }])
    with pytest.raises(A2uiValidationError):
        val.validate_components([{
            "id": "b1",
            "component": "SearchButton",
            "onSearch": {"call": "doSearch", "args": {"query": 12345}},
        }])


def _v10_nested_call_catalog() -> Catalog:
    class SearchArgs(BaseModel):
        model_config = {"extra": "forbid"}
        query: str

    class SearchButton(BaseModel):
        id: str
        component: Literal["SearchButton"] = "SearchButton"
        onSearch: dict[str, Any]

    return Catalog(
        protocol_version="1.0",
        catalog_id="https://a2ui.org/v10-nested-func-test",
        components=[ModelComponentApi(SearchButton)],
        functions=[FunctionApi("doSearch", schema=SearchArgs)],
    )


def _v10_nested_call_errors(
    validator: PayloadValidator, call: dict[str, Any]
) -> list[str]:
    try:
        validator.validate_component(
            {"id": "b1", "component": "SearchButton", "onSearch": call}
        )
    except A2uiValidationError as e:
        return [d.code for d in e.details]
    return []


def test_v10_nested_calls_fully_checked_by_default():
    catalog = _v10_nested_call_catalog()
    val = PayloadValidator(catalog=catalog)

    assert not _v10_nested_call_errors(
        val, {"@call": "doSearch", "args": {"query": "test"}}
    )
    assert not _v10_nested_call_errors(
        val,
        {
            "@call": "doSearch",
            "catalogId": catalog.catalog_id,
            "args": {"query": "test"},
        },
    )
    assert "unrecognized_function" in _v10_nested_call_errors(
        val, {"@call": "noSuchFn", "args": {}}
    )
    assert "type_mismatch" in _v10_nested_call_errors(
        val, {"@call": "doSearch", "args": {"query": 12345}}
    )
    assert "extra_field" in _v10_nested_call_errors(
        val, {"@call": "doSearch", "args": {"query": "x", "bogus": 1}}
    )
    # A call nested in another call's args is checked too.
    assert "unrecognized_function" in _v10_nested_call_errors(
        val,
        {
            "@call": "doSearch",
            "args": {"query": {"@call": "noSuchFn", "args": {}}},
        },
    )
    # A call naming another catalog runs there, so only its identifiers are
    # checked.
    assert not _v10_nested_call_errors(
        val,
        {
            "@call": "anyFn",
            "catalogId": "https://other.example/c",
            "args": {"a": 1},
        },
    )
    assert "invalid_identifier" in _v10_nested_call_errors(
        val, {"@call": "any-fn", "catalogId": "https://other.example/c"}
    )
    # An empty catalogId names a catalog too (one that never exists), so it
    # is not this catalog.
    assert not _v10_nested_call_errors(
        val, {"@call": "noSuchFn", "catalogId": "", "args": {}}
    )


def _v10_nested_call_error_details(
    validator: PayloadValidator, call: dict[str, Any]
) -> list[tuple[str, str]]:
    try:
        validator.validate_component(
            {"id": "b1", "component": "SearchButton", "onSearch": call}
        )
    except A2uiValidationError as e:
        return [(d.path, d.code) for d in e.details]
    return []


def test_v10_nested_call_errors_are_located_in_the_component():
    val = PayloadValidator(catalog=_v10_nested_call_catalog())

    assert _v10_nested_call_error_details(
        val, {"@call": "doSearch", "args": {"query": 12345}}
    ) == [("components.b1.onSearch.args.query", "type_mismatch")]
    assert (
        "components.b1.onSearch.args.query",
        "unrecognized_function",
    ) in _v10_nested_call_error_details(
        val,
        {
            "@call": "doSearch",
            "args": {"query": {"@call": "noSuchFn", "args": {}}},
        },
    )
    assert _v10_nested_call_error_details(
        val, {"@call": "any-fn", "catalogId": "https://other.example/c"}
    ) == [("components.b1.onSearch", "invalid_identifier")]


def test_v10_nested_call_with_non_string_catalog_id_is_a_type_error():
    val = PayloadValidator(catalog=_v10_nested_call_catalog())

    for bad_id in (0, False, 5):
        assert _v10_nested_call_error_details(
            val, {"@call": "noSuchFn", "catalogId": bad_id, "args": {}}
        ) == [("components.b1.onSearch.catalogId", "type_mismatch")]


def test_v10_index_call_naming_a_catalog_is_rejected():
    catalog = _v10_nested_call_catalog()
    assert _v10_nested_call_error_details(
        PayloadValidator(catalog=catalog),
        {"@call": "@index", "catalogId": catalog.catalog_id},
    ) == [("components.b1.onSearch.catalogId", "extra_field")]


def _v10_closed_tag_catalog() -> Catalog:
    """A v1.0 catalog whose `Tag` schema is closed and declares no envelope."""
    return Catalog.from_json(
        {
            "catalogId": "https://a2ui.org/closed-tags",
            "components": {
                "Tag": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "additionalProperties": False,
                }
            },
            "functions": {},
        },
        protocol_version="1.0",
    )


def _component_error_details(
    val: PayloadValidator, comp: dict[str, Any]
) -> list[tuple[str, str]]:
    try:
        val.validate_component(comp)
    except A2uiValidationError as e:
        return [(d.path, d.code) for d in e.details]
    return []


def test_v10_closed_component_schema_accepts_envelope_keys():
    # catalogId and metadata belong to the v1.0 component envelope
    # (ComponentCommon), not to the component's own properties.
    catalog = _v10_closed_tag_catalog()
    val = PayloadValidator(catalog=catalog)
    tag = {"id": "t1", "component": "Tag", "label": "x"}

    assert not _component_error_details(val, {**tag, "catalogId": catalog.catalog_id})
    assert not _component_error_details(
        val, {**tag, "metadata": {"extensions": {"vendor": 1}}}
    )
    # Other unknown keys are still rejected.
    assert _component_error_details(val, {**tag, "bogus": 1}) == [
        ("components.t1", "extra_field")
    ]


def test_v10_stripped_catalog_id_must_still_be_a_string():
    val = PayloadValidator(catalog=_v10_closed_tag_catalog())

    for bad_id in (5, None, False):
        assert _component_error_details(
            val, {"id": "t1", "component": "Tag", "label": "x", "catalogId": bad_id}
        ) == [("components.t1.catalogId", "type_mismatch")]


def test_v10_component_schema_declaring_catalog_id_still_sees_it():
    catalog = Catalog.from_json(
        {
            "catalogId": "https://a2ui.org/pinned-tags",
            "components": {
                "Tag": {
                    "type": "object",
                    "properties": {"catalogId": {"const": "pinned"}},
                    "additionalProperties": False,
                }
            },
            "functions": {},
        },
        protocol_version="1.0",
    )
    val = PayloadValidator(catalog=catalog)

    assert not _component_error_details(
        val, {"id": "t1", "component": "Tag", "catalogId": "pinned"}
    )
    assert [
        path
        for path, _ in _component_error_details(
            val, {"id": "t1", "component": "Tag", "catalogId": "other"}
        )
    ] == ["components.t1.catalogId"]


def test_before_v10_catalog_id_is_not_an_envelope_key():
    catalog = Catalog.from_json(
        {
            "catalogId": "https://a2ui.org/closed-tags-v09",
            "components": {
                "Tag": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "additionalProperties": False,
                }
            },
            "functions": {},
        },
        protocol_version=PROTOCOL_VERSION,
    )

    assert _component_error_details(
        PayloadValidator(catalog=catalog),
        {"id": "t1", "component": "Tag", "catalogId": catalog.catalog_id},
    ) == [("components.t1", "extra_field")]


def test_v10_model_component_without_envelope_fields_accepts_envelope_keys():
    class TagModel(BaseModel):
        model_config = {"extra": "forbid"}
        id: str
        component: Literal["Tag"] = "Tag"
        label: str

    catalog = Catalog(
        catalog_id="https://a2ui.org/model-tags",
        protocol_version="1.0",
        components=[ModelComponentApi(TagModel, "Tag")],
        functions=[],
    )
    val = PayloadValidator(catalog=catalog)
    tag = {"id": "t1", "component": "Tag", "label": "x"}

    assert not _component_error_details(
        val,
        {**tag, "catalogId": catalog.catalog_id, "metadata": {"extensions": {}}},
    )
    assert _component_error_details(val, {**tag, "catalogId": 5}) == [
        ("components.t1.catalogId", "type_mismatch")
    ]


def test_v10_call_with_empty_name_is_rejected():
    val = PayloadValidator(catalog=_v10_nested_call_catalog())

    assert _v10_nested_call_error_details(val, {"@call": ""}) == [
        ("components.b1.onSearch", "invalid_identifier")
    ]
    # Also when the call runs in a catalog this validator can't see.
    assert _v10_nested_call_error_details(
        val, {"@call": "", "catalogId": "https://other.example/c"}
    ) == [("components.b1.onSearch", "invalid_identifier")]


def test_v10_call_with_non_object_args_is_rejected():
    # The call envelope types `args` as an object, so the check doesn't depend
    # on the catalog the call runs in.
    val = PayloadValidator(catalog=_v10_nested_call_catalog())

    for call in [
        {"@call": "doSearch", "args": 123},
        {"@call": "fn", "catalogId": "https://other.example/c", "args": 123},
        {"@call": "fn", "catalogId": "https://other.example/c", "args": ["x"]},
        {"@call": "@index", "args": 123},
    ]:
        details = _v10_nested_call_error_details(val, call)
        assert len(details) == 1 and details[0][0] == "components.b1.onSearch", call


def test_v10_calls_in_unknown_component_type_are_still_checked():
    # Allowing an unknown component type leaves its properties unchecked, but
    # the function calls in them still run, so they are checked as usual.
    val = PayloadValidator(
        catalog=_v10_nested_call_catalog(),
        config=ValidationConfig(allow_unknown_elements=True),
    )

    def details(call: dict[str, Any]) -> list[tuple[str, str]]:
        try:
            val.validate_component({"id": "w1", "component": "Widget", "prop": call})
        except A2uiValidationError as e:
            return [(d.path, d.code) for d in e.details]
        return []

    assert not details({"@call": "doSearch", "args": {"query": "test"}})
    assert not details({"@call": "@index"})
    assert details({"@call": "@index", "catalogId": "https://a2ui.org/x"}) == [
        ("components.w1.prop.catalogId", "extra_field")
    ]
    assert details({"@call": "doSearch", "args": {"query": 12345}}) == [
        ("components.w1.prop.args.query", "type_mismatch")
    ]
    assert details({"@call": "doSearch", "args": {"bad-arg": "x"}})


def test_v10_component_naming_a_catalog_leaves_its_catalogless_calls_unjudged():
    # A call that names no catalogId runs in the surface default catalog,
    # which a component that names a catalogId need not belong to, so only
    # the call's identifiers are checked.
    catalog = _v10_nested_call_catalog()
    val = PayloadValidator(catalog=catalog)

    def details(call: dict[str, Any]) -> list[tuple[str, str]]:
        try:
            val.validate_component({
                "id": "b1",
                "component": "SearchButton",
                "catalogId": catalog.catalog_id,
                "onSearch": call,
            })
        except A2uiValidationError as e:
            return [(d.path, d.code) for d in e.details]
        return []

    assert not details({"@call": "noSuchFn", "args": {}})
    assert not details({"@call": "doSearch", "args": {"query": 12345}})
    assert details({"@call": "doSearch", "args": {"bad-arg": "x"}}) == [
        ("components.b1.onSearch.args.bad-arg", "invalid_identifier")
    ]
    # A call that names this catalog still runs here.
    assert details({"@call": "noSuchFn", "catalogId": catalog.catalog_id}) == [
        ("components.b1.onSearch", "unrecognized_function")
    ]
    # Reserved system functions are still checked against their definition.
    assert details({"@call": "@foo"}) == [
        ("components.b1.onSearch", "unrecognized_function")
    ]
    offset_errors = details({"@call": "@index", "args": {"offset": "one"}})
    assert offset_errors
    assert all(
        path.startswith("components.b1.onSearch.args.offset")
        for path, _ in offset_errors
    )
    # A call nested in @index's args is judged the same way.
    assert not details({"@call": "@index", "args": {"offset": {"@call": "noSuchFn"}}})
    assert details({
        "@call": "@index",
        "args": {"offset": {"@call": "f", "args": {"bad-arg": 1}}},
    }) == [("components.b1.onSearch.args.offset.args.bad-arg", "invalid_identifier")]


def test_v10_generated_basic_json_catalog_judges_only_calls_it_runs():
    # The generated basic schema embeds the published `FunctionCall`, which on
    # its own would tie every call to the basic catalog's functions.
    catalog = Catalog.from_json(
        BasicCatalogV1_0().catalog_schema, protocol_version="1.0"
    )
    val = PayloadValidator(catalog=catalog)

    def errors(text: Any) -> list[tuple[str, str]]:
        try:
            val.validate_component({"id": "t1", "component": "Text", "text": text})
        except A2uiValidationError as e:
            return [(d.path, d.code) for d in e.details]
        return []

    other = "https://other.example/c"
    assert not errors({"@call": "shout", "catalogId": other, "args": {"x": 1}})
    assert not errors({"@call": "formatString", "catalogId": other, "args": {}})
    assert errors({"@call": "noSuchFn"}) == [
        ("components.t1.text", "unrecognized_function")
    ]
    assert errors({"@call": "noSuchFn", "catalogId": catalog.catalog_id}) == [
        ("components.t1.text", "unrecognized_function")
    ]
    assert errors({
        "@call": "shout",
        "catalogId": other,
        "args": {"v": {"@call": "noSuchFn"}},
    }) == [("components.t1.text.args.v", "unrecognized_function")]
    assert errors({"@call": "@index", "args": {"offset": 1}}) == []
    assert errors({"@call": "@index", "catalogId": catalog.catalog_id}) == [
        ("components.t1.text.catalogId", "extra_field")
    ]
    # The envelope is still checked.
    assert ("components.t1.text", "invalid_value") in errors(
        {"@call": "formatString", "args": {"value": "hi"}, "bogus": 1}
    )

    # In a component that names a catalog, a call that names none runs in the
    # surface default, so this catalog doesn't judge it.
    val.validate_component({
        "id": "t1",
        "component": "Text",
        "catalogId": catalog.catalog_id,
        "text": {"@call": "shout", "args": {"value": 3}},
    })


def test_theme_validation_with_models():
    class TestTheme(BaseModel):
        primary: str = Field(..., pattern="^#[0-9A-F]{6}$")

    cat = Catalog(
        catalog_id="https://a2ui.org/model",
        protocol_version=PROTOCOL_VERSION,
        components=[],
        functions=[],
        theme_schema=TestTheme.model_json_schema(),
    )

    # 1. Test Valid Theme
    _val(cat).validate_theme({"primary": "#00FF00"})

    # 2. Test Invalid Theme raises A2uiValidationError
    with pytest.raises(A2uiValidationError) as exc_info:
        _val(cat).validate_theme({"primary": "blue"})
    error_msg = str(exc_info.value)
    assert "primary" in error_msg
    assert "does not match" in error_msg.lower()


# ==============================================================================
# 4. Mixed Spec Interoperability
# ==============================================================================


def test_seamless_mixed_catalogs():
    # Pydantic model for Component A
    class ModelCompA(BaseModel):
        id: str
        component: Literal["CompA"] = "CompA"
        message: str

    # Raw JSON schema dict for Component B
    dict_comp_b = {
        "type": "object",
        "properties": {
            "id": {"type": "string"},
            "component": {"const": "CompB"},
            "count": {"type": "integer"},
        },
        "required": ["id", "component", "count"],
        "additionalProperties": False,
    }

    # Instantiate single unified Catalog containing both
    catalog = Catalog(
        protocol_version=PROTOCOL_VERSION,
        catalog_id="https://a2ui.org/mixed-test",
        components=[
            ModelComponentApi(ModelCompA),
            ComponentApi("CompB", dict_comp_b),
        ],
        functions=[],
    )

    validator = _val(catalog)

    # 1. Validate payload conforming to ModelComponentApi
    validator.validate_component({"id": "a1", "component": "CompA", "message": "hello"})

    # 2. Validate payload conforming to ComponentApi
    validator.validate_component({"id": "b1", "component": "CompB", "count": 42})

    # 3. Mismatched property in ModelComponentApi raises error
    with pytest.raises((ValidationError, ValueError)):
        validator.validate_component(
            {"id": "a2", "component": "CompA"}
        )  # missing message

    # 4. Mismatched property in ComponentApi raises error
    with pytest.raises((ValidationError, ValueError)):
        validator.validate_component(
            {"id": "b2", "component": "CompB", "count": "not-an-int"}
        )


# ==============================================================================
# 5. BasicCatalog & Version Submodules
# ==============================================================================


def test_basic_catalog_initialization():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    assert catalog.protocol_version == PROTOCOL_VERSION
    assert "https://a2ui.org/specification" in catalog.catalog_id

    # Test shared factory with different versions
    assert BasicCatalog("0.8").protocol_version == "v0.8"
    assert BasicCatalog("0.9").protocol_version == "v0.9"
    assert BasicCatalog("1.0").protocol_version == "1.0"

    with pytest.raises(TypeError):
        BasicCatalog()  # type: ignore[call-arg]


def test_catalog_v1_0_additions():
    cat = Catalog(
        catalog_id="https://a2ui.org/v10-spec",
        protocol_version="1.0",
    )
    assert cat.id == "https://a2ui.org/v10-spec"


def test_basic_catalog_version_submodules():
    from a2ui.core.basic_catalog import v1_0, v0_9, v0_8

    cat_v10 = v1_0.BasicCatalog()
    assert cat_v10.protocol_version == "1.0"

    cat_v09 = v0_9.BasicCatalog()
    assert cat_v09.protocol_version == "v0.9"

    cat_v08 = v0_8.BasicCatalog()
    assert cat_v08.protocol_version == "v0.8"


def test_validation_config_defaults():
    from a2ui.core.validation import (
        RELAXED_VALIDATION,
        STRICT_VALIDATION,
        ValidationConfig,
    )

    config = ValidationConfig()
    assert config.allow_unknown_elements is False
    assert STRICT_VALIDATION.allow_unknown_elements is False
    assert RELAXED_VALIDATION.allow_unknown_elements is True


def test_mixed_catalog_validation():
    from a2ui.core.state import ComponentModel, SurfaceComponentsModel
    from a2ui.core.validation import ValidationConfig

    cat_a = Catalog.from_json({
        "catalogId": "cat-a",
        "protocolVersion": "1.0",
        "components": {
            "CompA": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "CompA"},
                    "text": {"type": "string"},
                },
                "required": ["id", "component", "text"],
            }
        },
    })

    cat_b = Catalog.from_json({
        "catalogId": "cat-b",
        "protocolVersion": "1.0",
        "components": {
            "CompB": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "component": {"const": "CompB"},
                    "count": {"type": "integer"},
                },
                "required": ["id", "component", "count"],
            }
        },
    })

    c1 = ComponentModel("c1", "CompA", cat_a, {"text": "hello"})
    c2 = ComponentModel("c2", "CompB", cat_b, {"count": 42})
    components_model = SurfaceComponentsModel()

    components_model.validate_components_update(
        [c1, c2],
        root_id="c1",
        config=ValidationConfig(allow_orphan_components=True),
    )


# ==============================================================================
# 6. Dynamic Schema & Reference Inlining Tests
# ==============================================================================


def test_query_json_pointer():
    from a2ui.core.catalog.catalog import _query_json_pointer

    doc = {
        "$defs": {
            "Item": {"type": "string"},
            "escaped/name~prop": "value",
        }
    }
    assert _query_json_pointer(doc, "#/$defs/Item") == {"type": "string"}
    assert _query_json_pointer(doc, "#/$defs/escaped~1name~0prop") == "value"
    assert _query_json_pointer(doc, "#/$defs/NonExistent") is None
    assert _query_json_pointer(doc, "invalid_pointer") is None


def test_inline_local_refs():
    from a2ui.core import inline_local_refs

    root_catalog = {
        "$defs": {
            "CatalogComponentCommon": {"properties": {"weight": {"type": "number"}}},
            "CircularRef": {"$ref": "#/$defs/CircularRef"},
        }
    }

    schema = {
        "$ref": "#/$defs/CatalogComponentCommon",
        "properties": {"text": {"type": "string"}},
        "preserved": {"$ref": "#/$defs/ComponentId"},
    }

    inlined = inline_local_refs(schema, root_catalog)

    # CatalogComponentCommon properties should be merged into inlined schema
    assert inlined["properties"]["weight"] == {"type": "number"}
    assert inlined["properties"]["text"] == {"type": "string"}
    # Preserved type refs should not be resolved
    assert inlined["preserved"] == {"$ref": "#/$defs/ComponentId"}

    # Circular ref should not stack overflow
    circular_inlined = inline_local_refs({"$ref": "#/$defs/CircularRef"}, root_catalog)
    assert circular_inlined == {"$ref": "#/$defs/CircularRef"}


def test_load_preserved_type_refs():
    from a2ui.core.catalog.catalog import load_preserved_type_refs, PRESERVED_TYPE_REFS

    type_refs = load_preserved_type_refs()
    assert isinstance(type_refs, set)
    assert "ComponentId" in type_refs
    assert "ChildList" in type_refs
    assert "Action" in type_refs
    assert "DataBinding" in type_refs
    assert PRESERVED_TYPE_REFS == type_refs


def test_computed_catalog_schema():
    comp = ComponentApi(
        "Text", {"type": "object", "properties": {"text": {"type": "string"}}}
    )
    fn = FunctionApi("openUrl", return_type="any", schema={"type": "object"})

    cat = Catalog(
        catalog_id="https://a2ui.org/computed-catalog",
        protocol_version="1.0",
        components=[comp],
        functions=[fn],
        theme_schema={"primaryColor": "#000"},
        instructions="Sample instructions",
    )

    schema = cat.validation_schema

    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["catalogId"] == "https://a2ui.org/computed-catalog"
    assert schema["instructions"] == "Sample instructions"
    assert "Text" in schema["components"]
    assert "openUrl" in schema["functions"]
    # v1.0 catalogs do not carry a theme schema.
    assert "theme" not in schema["$defs"]
    assert schema["$defs"]["anyComponent"] == {
        "oneOf": [{"$ref": "#/components/Text"}],
        "discriminator": {"propertyName": "component"},
    }
    assert schema["$defs"]["anyFunction"] == {
        "oneOf": [{"$ref": "#/functions/openUrl"}],
    }

    v09_cat = Catalog(
        catalog_id="https://a2ui.org/computed-catalog-v09",
        protocol_version="0.9",
        components=[comp],
        functions=[fn],
        theme_schema={"primaryColor": "#000"},
    )
    assert v09_cat.validation_schema["$defs"]["theme"] == {"primaryColor": "#000"}


def test_catalog_from_json_preserves_custom_defs():
    """Verifies that custom $defs in raw JSON catalog schema are preserved in Catalog and catalog_schema."""
    catalog_json = {
        "catalogId": "https://a2ui.org/catalogs/custom",
        "protocolVersion": "1.0",
        "$defs": {
            "CustomType": {
                "type": "string",
                "enum": ["primary", "secondary"],
            }
        },
        "components": {
            "Badge": {
                "type": "object",
                "properties": {
                    "component": {"const": "Badge"},
                    "variant": {"$ref": "#/$defs/CustomType"},
                },
                "required": ["component", "variant"],
            }
        },
    }
    cat = Catalog.from_json(catalog_json)
    assert "CustomType" in cat.defs
    assert cat.defs["CustomType"] == {
        "type": "string",
        "enum": ["primary", "secondary"],
    }
    schema = cat.validation_schema
    assert "$defs" in schema
    assert "CustomType" in schema["$defs"]


def test_collect_defs_refs_nested_subpath():
    from a2ui.core.catalog.catalog import _collect_defs_refs

    refs: set[str] = set()
    node = {
        "items": {"$ref": "#/$defs/TemplateChildList/properties/componentId"},
        "other": {"$ref": "#/$defs/SimpleDef"},
        "nested": [{"$ref": "#/$defs/NestedDef/items"}],
    }
    _collect_defs_refs(node, refs)
    assert refs == {"TemplateChildList", "SimpleDef", "NestedDef"}


def test_is_valid_uax31_identifier():
    from a2ui.core.catalog.catalog import is_valid_uax31_identifier

    # Empty string
    assert not is_valid_uax31_identifier("")

    # Valid ASCII
    assert is_valid_uax31_identifier("foo")
    assert is_valid_uax31_identifier("_foo")
    assert is_valid_uax31_identifier("foo_1")

    # Valid Unicode (\p{XID_Start} / \p{XID_Continue})
    assert is_valid_uax31_identifier("café")
    assert is_valid_uax31_identifier("변수")
    assert is_valid_uax31_identifier("alpha_α")

    # Single leading @ rejected by default, accepted with allow_leading_at=True
    assert not is_valid_uax31_identifier("@index")
    assert not is_valid_uax31_identifier("@custom")
    assert is_valid_uax31_identifier("@index", allow_leading_at=True)
    assert is_valid_uax31_identifier("@custom", allow_leading_at=True)

    # Bare "@"
    assert not is_valid_uax31_identifier("@")
    assert not is_valid_uax31_identifier("@", allow_leading_at=True)

    # Invalid symbols and leading digits
    assert not is_valid_uax31_identifier("foo-bar")
    assert not is_valid_uax31_identifier("1foo")
    assert not is_valid_uax31_identifier("foo.bar")
    assert not is_valid_uax31_identifier("@@index")
    assert not is_valid_uax31_identifier("@@index", allow_leading_at=True)

    # Keyword names (valid syntactic identifiers)
    assert is_valid_uax31_identifier("class")
    assert is_valid_uax31_identifier("def")


def test_validate_function_rejects_non_dict_args():
    class SearchParams(BaseModel):
        query: str
        limit: int = 10

    catalog = Catalog(
        catalog_id="test_cat",
        protocol_version="1.0",
        components=[],
        functions=[
            FunctionImplementation(
                name="search",
                return_type="array",
                schema=SearchParams,
                execute=lambda args, ctx, abort: [],
            )
        ],
    )
    val = PayloadValidator(catalog=catalog)

    # Valid dictionary args
    res = val.validate_function("search", {"query": "apple", "limit": 25})
    assert res == {"query": "apple", "limit": 25}

    # Reject list args as type_mismatch
    with pytest.raises(A2uiValidationError) as exc_info:
        val.validate_function("search", ["apple", 25])  # type: ignore
    assert exc_info.value.details[0].code == "type_mismatch"

    # Reject primitive args
    with pytest.raises(A2uiValidationError) as exc_info:
        val.validate_function("search", 12345)  # type: ignore
    assert exc_info.value.details[0].code == "type_mismatch"


def test_validate_function_non_string_arg_key_defensive():
    class NoopParams(BaseModel):
        pass

    catalog = Catalog(
        catalog_id="test_cat",
        protocol_version="1.0",
        components=[],
        functions=[
            FunctionImplementation(
                name="noop",
                return_type="string",
                schema=NoopParams,
                execute=lambda args, ctx, abort: "",
            )
        ],
    )
    val = PayloadValidator(catalog=catalog)

    # Non-string dictionary key
    with pytest.raises(A2uiValidationError) as exc_info:
        val.validate_function("noop", {123: "val"})  # type: ignore
    assert exc_info.value.details[0].code == "invalid_identifier"


def test_catalog_missing_protocol_version_raises_catalog_error():
    with pytest.raises(A2uiCatalogError, match="protocol_version must be provided"):
        Catalog(catalog_id="test_cat", protocol_version="")


# ==============================================================================
# 11. Common Types Schema Resolution
# ==============================================================================


@pytest.mark.parametrize(
    "version",
    [ProtocolVersion.V0_9, ProtocolVersion.V0_9_1, ProtocolVersion.V1_0],
)
def test_get_common_types_schema_map_and_json_agree(version):
    # Content is checked against the specification by core/common_types.yaml,
    # which reads the JSON form only.
    schema_json = get_common_types_schema_json(version)
    assert json.loads(schema_json) == get_common_types_schema_map(version)


def test_get_common_types_schema_supported_versions():
    res_09 = get_common_types_schema_map(ProtocolVersion.V0_9)
    assert res_09["$id"] == "https://a2ui.org/specification/v0_9/common_types.json"
    # v0.9.1 publishes v0.9's common types unchanged.
    assert get_common_types_schema_map(ProtocolVersion.V0_9_1) == res_09

    res_10 = get_common_types_schema_map(ProtocolVersion.V1_0)
    assert res_10["$id"] == "https://a2ui.org/specification/v1_0/common_types.json"


@pytest.mark.parametrize(
    ("version", "expected"),
    [
        ("0.8", ProtocolVersion.V0_8),
        ("v0.9", ProtocolVersion.V0_9),
        ("0.9.1", ProtocolVersion.V0_9_1),
        ("1.0", ProtocolVersion.V1_0),
        ("1.0.0", ProtocolVersion.V1_0),
        ("1.0.0-beta.1", ProtocolVersion.V1_0),
        (ProtocolVersion.V1_0, ProtocolVersion.V1_0),
    ],
)
def test_to_protocol_version(version, expected):
    assert to_protocol_version(version) is expected


@pytest.mark.parametrize("version", ["", "invalid_version", "1.1", "0.9.2"])
def test_to_protocol_version_rejects_unknown_versions(version):
    with pytest.raises(ValueError, match="Unknown protocol version"):
        to_protocol_version(version)


@pytest.mark.parametrize(
    "getter", [get_common_types_schema_map, get_common_types_schema_json]
)
def test_get_common_types_schema_unsupported_versions(getter):
    # v0.8 has no common_types.json
    with pytest.raises(A2uiCatalogError, match="common_types schema is not available"):
        getter(ProtocolVersion.V0_8)


def test_get_common_types_schema_map_returns_deepcopy():
    res1 = get_common_types_schema_map(ProtocolVersion.V1_0)
    res1["$defs"]["MutatedKey"] = {"type": "string"}

    res2 = get_common_types_schema_map(ProtocolVersion.V1_0)
    assert "MutatedKey" not in res2["$defs"]
    assert "MutatedKey" not in get_common_types_schema_json(ProtocolVersion.V1_0)


def test_catalog_from_json_determines_common_types_automatically():
    catalog_schema = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "catalogId": "test_auto_common_types",
        "protocolVersion": "1.0",
        "components": {
            "CustomCard": {
                "type": "object",
                "properties": {
                    "component": {"const": "CustomCard"},
                    "items": {"$ref": "common_types.json#/$defs/ChildList"},
                },
                "required": ["component"],
            }
        },
    }

    catalog = Catalog.from_json(catalog_schema)
    assert catalog.protocol_version == "1.0"
    reconstructed = catalog.validation_schema
    # The external reference should be rewritten to local #/$defs/...
    card_props = reconstructed["components"]["CustomCard"]["properties"]
    assert card_props["items"]["$ref"] == "#/$defs/ChildList"
    # ChildList should be populated automatically into $defs from common_types_schema
    assert "ChildList" in reconstructed["$defs"]


_INLINE_METADATA = {
    "type": "object",
    "description": "Optional component-level metadata for vendor extensions.",
    "properties": {
        "extensions": {
            "$ref": "#/$defs/Extensions",
            "description": (
                "Optional extension metadata. Keys MUST be Unicode identifiers"
                " (UAX #31). Keys starting with 'a2ui_' are reserved for"
                " official extensions."
            ),
        }
    },
    "additionalProperties": False,
}


def test_v1_0_catalogs_inline_component_metadata():
    """Nested objects stay inline, as in the specification, not as helper defs."""
    json_catalog = Catalog.from_json({
        "catalogId": "test_inline_metadata",
        "protocolVersion": "1.0",
        "components": {
            "Card": {
                "allOf": [{"$ref": "common_types.json#/$defs/ComponentCommon"}],
                "properties": {"component": {"const": "Card"}},
                "required": ["component"],
            }
        },
    }).validation_schema
    basic_catalog = BasicCatalogV1_0().validation_schema

    assert (
        json_catalog["components"]["Card"]["properties"]["@metadata"]
        == _INLINE_METADATA
    )
    assert "ComponentCommonMetadata" not in json_catalog["$defs"]
    assert "Extensions" in json_catalog["$defs"]
    # As in the specification, v1.0 basic catalog components leave
    # `ComponentCommon`, and so its metadata, to the message envelope.
    assert "@metadata" not in basic_catalog["components"]["Text"]["properties"]
    assert "metadata" not in basic_catalog["components"]["Text"]["properties"]
    assert "ComponentCommonMetadata" not in basic_catalog["$defs"]
    # No internal schema-generation marker leaks into a published catalog.
    for schema in (
        json_catalog,
        basic_catalog,
        BasicCatalog(ProtocolVersion.V0_9).validation_schema,
    ):
        assert '"x-a2ui-' not in json.dumps(schema).replace('"x-a2ui-url-context"', "")


def test_v08_basic_catalog_schema_structure():
    """v0.8 basic catalog schema produces a valid catalog document."""
    from a2ui.core.basic_catalog import v0_8

    cat = v0_8.BasicCatalog()
    schema = cat.validation_schema
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert "https://a2ui.org/specification/v0_8" in schema["catalogId"]
    assert "Text" in schema["components"]
    assert "Button" in schema["components"]


def test_catalog_schema_caching():
    """catalog_schema caches the generated schema and returns independent copies."""
    from a2ui.core.basic_catalog import v0_9

    cat = v0_9.BasicCatalog()
    s1 = cat.validation_schema
    s2 = cat.validation_schema
    assert s1 == s2
    assert s1 is not s2
    s1["mutated"] = True
    assert "mutated" not in cat.validation_schema


def test_custom_component_recursive_model_inlining():
    """Recursive nested models do not crash schema generation and remain in $defs."""
    from pydantic import BaseModel
    from a2ui.core.catalog import ModelComponentApi
    from a2ui.core.schema.v0_9.common_types import ComponentCommon

    class TreeNode(BaseModel):
        val: str
        children: list["TreeNode"] | None = None

    class TreeComponent(ComponentCommon):
        component: str = "Tree"
        root: TreeNode

    TreeNode.model_rebuild()

    comp = ModelComponentApi(TreeComponent, "Tree")
    cat = Catalog(
        catalog_id="https://example.com/tree",
        protocol_version="v0.9",
        components=[comp],
    )
    schema = cat.validation_schema
    assert "TreeNode" in schema.get("$defs", {})
    assert "Tree" in schema["components"]


def test_concrete_component_subclassing_discriminator():
    """Subclassing a concrete component model sets the new discriminator."""
    from a2ui.core.catalog import ModelComponentApi
    from a2ui.core.basic_catalog.v0_9 import ButtonComponent

    class SpecialButton(ButtonComponent):
        badge: str

    comp = ModelComponentApi(SpecialButton, "SpecialButton")
    cat = Catalog(
        catalog_id="https://example.com/special",
        protocol_version="v0.9",
        components=[comp],
    )
    schema = cat.validation_schema
    comp_schema = schema["components"]["SpecialButton"]
    assert comp_schema["properties"]["component"] == {"const": "SpecialButton"}
    assert "Button" not in schema.get("$defs", {})


def test_custom_model_collision_with_common_type_rejected():
    """A custom nested model whose name collides with a common type raises A2uiCatalogError."""
    from pydantic import BaseModel
    from a2ui.core.catalog import ModelComponentApi
    from a2ui.core.schema.v0_9.common_types import ComponentCommon

    class Action(BaseModel):
        custom_field: str

    class CollidingComp(ComponentCommon):
        component: str = "CollidingComp"
        action: Action

    comp = ModelComponentApi(CollidingComp, "CollidingComp")
    cat = Catalog(
        catalog_id="https://example.com/colliding",
        protocol_version="v0.9",
        components=[comp],
    )
    with pytest.raises(A2uiCatalogError, match="collides with built-in common type"):
        _ = cat.validation_schema


def test_function_api_description_fallback():
    """FunctionApi preserves class-level description when not explicitly provided."""
    from a2ui.core.basic_catalog.v0_9 import RequiredApi

    api = RequiredApi("required")
    assert api.description == "Checks that the value is not null, undefined, or empty."

    api_override = RequiredApi("required", description="Overridden description")
    assert api_override.description == "Overridden description"


def test_from_json_reads_inline_function_definitions():
    """The v0.9 inline catalog form lists functions as definitions."""
    catalog = Catalog.from_json(
        {
            "catalogId": "inline",
            "components": {},
            "functions": [{
                "name": "shout",
                "description": "Upper-cases a string.",
                "parameters": {
                    "type": "object",
                    "properties": {"value": {"type": "string"}},
                },
                "returnType": "string",
            }],
        },
        protocol_version="0.9",
    )

    fn = catalog.get_function("shout")
    assert fn is not None
    assert fn.return_type == "string"
    assert "name" not in fn.schema
    assert fn.schema["parameters"]["properties"] == {"value": {"type": "string"}}


@pytest.mark.parametrize(
    "functions, message",
    [
        ("shout", "must be an object or a list of definitions"),
        ({"shout": "string"}, "function 'shout' must be a JSON schema object"),
        (["shout"], "function definition 0 must be an object"),
        ([{"returnType": "string"}], "function definition 0 is missing"),
        ([{"name": ""}], "function definition 0 is missing"),
    ],
)
def test_from_json_rejects_malformed_functions(functions, message):
    with pytest.raises(A2uiCatalogError, match=message):
        Catalog.from_json(
            {"catalogId": "inline", "components": {}, "functions": functions},
            protocol_version="0.9",
        )


def test_v10_catalog_rejects_at_prefixed_function_names():
    """@-prefixed function names are reserved for system functions in v1.0+."""
    with pytest.raises(A2uiCatalogError, match="Invalid UAX #31 function identifier"):
        Catalog(
            catalog_id="https://a2ui.org/v10-reserved-fn",
            protocol_version="1.0",
            functions=[FunctionApi(name="@index", return_type="number")],
        )

    with pytest.raises(A2uiCatalogError, match="Invalid UAX #31 function identifier"):
        Catalog.from_json({
            "catalogId": "https://a2ui.org/v10-reserved-fn",
            "protocolVersion": "1.0",
            "functions": {"@index": {"returnType": "number"}},
        })


def test_v10_catalog_accepts_ref_and_combiner_parameters():
    """Parameters defined with $ref or combiners are not treated as shorthand maps."""
    cat = Catalog.from_json({
        "catalogId": "https://a2ui.org/v10-ref-fn",
        "protocolVersion": "1.0",
        "functions": {
            "refFunc": {
                "parameters": {"$ref": "#/$defs/MyArgs"},
                "returnType": "string",
            },
            "oneOfFunc": {
                "parameters": {"oneOf": [{"type": "string"}, {"type": "number"}]},
                "returnType": "string",
            },
            "allOfFunc": {
                "parameters": {
                    "allOf": [
                        {"properties": {"validArg": {"type": "string"}}},
                    ]
                },
                "returnType": "string",
            },
        },
    })
    assert "refFunc" in cat.functions
    assert "oneOfFunc" in cat.functions
    assert "allOfFunc" in cat.functions

    with pytest.raises(A2uiCatalogError, match="Invalid UAX #31 argument identifier"):
        Catalog.from_json({
            "catalogId": "https://a2ui.org/v10-invalid-param",
            "protocolVersion": "1.0",
            "functions": {
                "badFunc": {
                    "parameters": {
                        "allOf": [{"properties": {"123bad": {"type": "string"}}}]
                    },
                    "returnType": "string",
                },
            },
        })


def test_v10_validate_function_checks_nested_call_envelope_only():
    """A nested call in a v1.0 Dynamic* argument may name another catalog.

    It runs in the catalog it names, so the argument schema checks only its
    envelope; the caller's nested-call walk checks it against that catalog.
    """
    cat = Catalog.from_json({
        "catalogId": "https://example.com/describe.json",
        "protocolVersion": "1.0",
        "functions": {
            "describe": {
                "type": "object",
                "returnType": "string",
                "properties": {
                    "@call": {"const": "describe"},
                    "args": {
                        "type": "object",
                        "properties": {
                            "text": {"$ref": "common_types.json#/$defs/DynamicString"}
                        },
                        "additionalProperties": False,
                    },
                },
                "required": ["@call"],
            },
        },
    })
    validator = PayloadValidator(cat)
    validator.validate_function(
        "describe",
        {
            "text": {
                "@call": "formatString",
                "catalogId": (
                    "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
                ),
                "args": {"value": "hi"},
            }
        },
    )
    with pytest.raises(A2uiValidationError):
        validator.validate_function(
            "describe", {"text": {"@call": "formatString", "bogus": 1}}
        )


def _v10_single_component_catalog(comp_schema: dict[str, Any]) -> Catalog:
    return Catalog.from_json(
        {"catalogId": "envelope-test-cat", "components": {"Widget": comp_schema}},
        protocol_version="1.0",
    )


@pytest.mark.parametrize(
    "combiner",
    ["allOf", "anyOf", "oneOf"],
)
def test_get_custom_envelope_properties_reads_combiner_branches(combiner: str):
    from a2ui.core.catalog import get_custom_envelope_properties

    # The v1.0 `ComponentDefinition` only allows `oneOf`/`anyOf` inside an
    # `allOf` member.
    cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {"text": {"type": "string"}},
        "allOf": [{
            combiner: [
                {"properties": {"metadata": {"type": "string"}}},
                {"properties": {"catalogId": {"type": "integer"}}},
            ],
        }],
    })
    assert get_custom_envelope_properties(cat, "Widget") == frozenset(
        {"metadata", "catalogId"}
    )


def test_get_custom_envelope_properties_reads_local_def_in_one_of_branch():
    from a2ui.core.catalog import get_custom_envelope_properties

    cat = Catalog.from_json(
        {
            "catalogId": "envelope-test-cat",
            "$defs": {
                "PagedMixin": {"properties": {"metadata": {"type": "string"}}},
            },
            "components": {
                "Widget": {
                    "type": "object",
                    "allOf": [{"oneOf": [{"$ref": "#/$defs/PagedMixin"}]}],
                },
            },
        },
        protocol_version="1.0",
    )
    assert get_custom_envelope_properties(cat, "Widget") == frozenset({"metadata"})


def test_get_custom_envelope_properties_scopes_visited_defs_per_branch():
    """A local def reached from two branches is classified with each branch's `required`."""
    from a2ui.core.catalog import get_custom_envelope_properties

    cat = Catalog.from_json(
        {
            "catalogId": "envelope-test-cat",
            "$defs": {
                "Shared": {
                    "properties": {
                        "checks": {
                            "type": "array",
                            "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                        }
                    }
                },
            },
            "components": {
                "Widget": {
                    "type": "object",
                    "allOf": [{
                        "oneOf": [
                            {"$ref": "#/$defs/Shared"},
                            {
                                "allOf": [{"$ref": "#/$defs/Shared"}],
                                "required": ["checks"],
                            },
                        ]
                    }],
                },
            },
        },
        protocol_version="1.0",
    )
    # The second branch requires `checks`, which makes it a custom property.
    assert "checks" in get_custom_envelope_properties(cat, "Widget")


_EXTENSIONS_ONLY_METADATA = {
    "type": "object",
    "properties": {"extensions": {"type": "object"}},
}


@pytest.mark.parametrize(
    ("props", "expected_custom"),
    [
        # An inlined ComponentCommon: `id` beside the standard shapes.
        (
            {
                "id": {"type": "string"},
                "catalogId": {"type": "string"},
                "metadata": _EXTENSIONS_ONLY_METADATA,
            },
            frozenset(),
        ),
        # `id` beside other shapes: the component's own properties.
        (
            {
                "id": {"type": "string"},
                "catalogId": {"type": "integer"},
                "metadata": {"type": "string"},
            },
            frozenset({"catalogId", "metadata"}),
        ),
        # The standard shapes without `id`: the component's own properties.
        (
            {
                "catalogId": {"type": "string"},
                "metadata": _EXTENSIONS_ONLY_METADATA,
            },
            frozenset({"catalogId", "metadata"}),
        ),
    ],
)
def test_get_custom_envelope_properties_inline_mixin_needs_inline_id(
    props: dict[str, Any], expected_custom: frozenset[str]
):
    from a2ui.core.catalog import get_custom_envelope_properties

    cat = _v10_single_component_catalog({"type": "object", "properties": props})
    assert get_custom_envelope_properties(cat, "Widget") == expected_custom


def test_get_custom_envelope_properties_ignores_spec_description_without_inline_id():
    from a2ui.core.catalog import get_custom_envelope_properties

    cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {
            "catalogId": {
                "type": "string",
                "description": (
                    "The catalog ID for this component, overriding any"
                    " surface-level default catalogId."
                ),
            },
        },
    })
    assert get_custom_envelope_properties(cat, "Widget") == frozenset({"catalogId"})


def test_payload_validator_keeps_custom_property_declared_in_one_of_beside_any_of():
    # `metadata` is only declared in the `oneOf` that sits beside an `anyOf`.
    cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {"text": {"type": "string"}},
        "allOf": [{
            "oneOf": [{
                "properties": {"metadata": {"type": "string"}},
                "required": ["metadata"],
            }],
            "anyOf": [{"properties": {"catalogId": {"type": "string"}}}],
        }],
        "required": ["component"],
    })
    PayloadValidator(cat, config=ValidationConfig()).validate_component({
        "id": "root",
        "component": "Widget",
        "text": "Hi",
        "metadata": "page-2",
        "catalogId": "page-catalog",
        "@metadata": {"extensions": {"trace": "t1"}},
    })


def test_custom_accessibility_and_required_checks_without_inline_id():
    from a2ui.core.catalog import (
        get_custom_envelope_properties,
        is_component_checkable,
    )

    cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {
            "component": {"const": "Widget"},
            "accessibility": {
                "$ref": "common_types.json#/$defs/AccessibilityAttributes"
            },
            "checks": {
                "type": "array",
                "items": {"$ref": "common_types.json#/$defs/CheckRule"},
            },
        },
        "required": ["component", "accessibility", "checks"],
    })
    assert get_custom_envelope_properties(cat, "Widget") == frozenset(
        {"accessibility", "checks"}
    )
    assert not is_component_checkable(cat, "Widget")
    PayloadValidator(cat, config=ValidationConfig()).validate_component({
        "id": "root",
        "component": "Widget",
        "accessibility": {"label": "Email field"},
        "checks": [{"condition": {"@path": "/valid"}, "message": "Invalid"}],
    })

    # When `id` is inlined alongside bare accessibility and checks is optional,
    # both remain standard mixins.
    inlined_cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {
            "id": {"type": "string"},
            "accessibility": {
                "$ref": "common_types.json#/$defs/AccessibilityAttributes"
            },
            "checks": {
                "type": "array",
                "items": {"$ref": "common_types.json#/$defs/CheckRule"},
            },
        },
        "required": ["id"],
    })
    assert get_custom_envelope_properties(inlined_cat, "Widget") == frozenset()
    assert is_component_checkable(inlined_cat, "Widget")

    # Isolated optional bare accessibility (and bare metadata ref) without inline id
    # are custom; optional bare checks without id remains the Checkable mixin.
    opt_cat = _v10_single_component_catalog({
        "type": "object",
        "properties": {
            "component": {"const": "Widget"},
            "accessibility": {
                "$ref": "common_types.json#/$defs/AccessibilityAttributes"
            },
            "metadata": {"$ref": "common_types.json#/$defs/ComponentCommonMetadata"},
            "checks": {
                "type": "array",
                "items": {"$ref": "common_types.json#/$defs/CheckRule"},
            },
        },
        "required": ["component"],
    })
    assert get_custom_envelope_properties(opt_cat, "Widget") == frozenset(
        {"accessibility", "metadata"}
    )
    assert is_component_checkable(opt_cat, "Widget")
    PayloadValidator(opt_cat, config=ValidationConfig()).validate_component({
        "id": "root",
        "component": "Widget",
        "accessibility": {"label": "Custom a11y"},
        "@accessibility": {"label": "Envelope a11y"},
    })

    # Required bare envelope properties remain custom even when `id` is inlined,
    # and `required` split across parent/sibling `allOf` blocks is respected.
    allof_req_cat = _v10_single_component_catalog({
        "type": "object",
        "allOf": [{
            "properties": {
                "id": {"type": "string"},
                "component": {"const": "Widget"},
                "accessibility": {
                    "$ref": "common_types.json#/$defs/AccessibilityAttributes"
                },
                "metadata": _EXTENSIONS_ONLY_METADATA,
                "catalogId": {"type": "string"},
                "checks": {
                    "type": "array",
                    "items": {"$ref": "common_types.json#/$defs/CheckRule"},
                },
            }
        }],
        "required": [
            "component",
            "accessibility",
            "metadata",
            "catalogId",
            "checks",
        ],
    })
    assert get_custom_envelope_properties(allof_req_cat, "Widget") == frozenset(
        {"accessibility", "metadata", "catalogId", "checks"}
    )
    assert not is_component_checkable(allof_req_cat, "Widget")
    PayloadValidator(allof_req_cat, config=ValidationConfig()).validate_component({
        "id": "root",
        "component": "Widget",
        "accessibility": {"label": "Req"},
        "metadata": {"extensions": {"k": 1}},
        "catalogId": "my-cat",
        "checks": [{"condition": {"@path": "/ok"}, "message": "Req"}],
    })
