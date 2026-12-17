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

"""Tests for the A2UI Protocol v1.0 Python fluent builder SDK."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError
import pytest

from a2ui.builder.v1_0 import (
    OPEN_ENUM_CONTEXT,
    AccessibilityAttributes,
    Action,
    ActionEvent,
    And,
    AudioPlayer,
    Button,
    Card,
    CheckBox,
    CheckRule,
    ChoicePicker,
    ChoicePickerOption,
    Column,
    ComponentBuilderNode,
    DataBinding,
    DateTimeInput,
    Divider,
    DynamicChildList,
    DynamicNumber,
    DynamicString,
    Email,
    Extensions,
    FormatCurrency,
    FormatDate,
    FormatNumber,
    FormatString,
    FunctionCall,
    Icon,
    Image,
    Length,
    List,
    Modal,
    Numeric,
    OpenUrl,
    Regex,
    Required,
    Row,
    Slider,
    StringFunctionCall,
    TabItem,
    Tabs,
    Text,
    TextField,
    Video,
    basic as basic_catalog,
    flatten_component_tree,
    set_surface_extensions,
)
from a2ui.core.schema.v1_0 import (
    ComponentCommonMetadata,
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponentsMessage,
)


class _FetchUrl(StringFunctionCall):
    """A function whose wire argument keys need dart/a2ui_cli `toSnakeCase`."""

    def __init__(
        self,
        *,
        base_url: DynamicString,
        user_id: DynamicString,
        max_length: DynamicNumber,
        **kwargs: Any,
    ):
        super().__init__(
            call="fetchUrl",
            args={"baseURL": base_url, "userID": user_id, "max-length": max_length},
            **kwargs,
        )


def test_v1_0_pydantic_inheritance() -> None:
    """Verifies that v1.0 builder nodes and supporting models are Pydantic BaseModels."""
    text = Text(text="Hello v1.0")
    assert isinstance(text, BaseModel)
    assert isinstance(text, ComponentBuilderNode)
    assert text.component == "Text"

    action = Action(event=ActionEvent(name="click"))
    assert isinstance(action, BaseModel)

    binding = DataBinding(path="/user/name")
    assert isinstance(binding, BaseModel)
    assert binding.path == "/user/name"
    assert binding.model_dump(by_alias=True) == {"@path": "/user/name"}


def test_v1_0_strict_validation_rejects_typos() -> None:
    """Verifies that direct instantiation with invalid or misspelled attributes raises ValidationError."""
    with pytest.raises(ValidationError) as exc_info:
        Text(text="Hello", vairant="body")
    assert "vairant" in str(exc_info.value)
    assert "extra_forbidden" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        TextField(label="Name", placholder="Type here")
    assert "placholder" in str(exc_info.value)


def test_v1_0_data_binding_serialization() -> None:
    """Verifies that v1.0 DataBinding serializes using the '@path' wire alias."""
    binding = DataBinding(path="/items/selected")
    dumped = binding.model_dump(by_alias=True, exclude_none=True)
    assert dumped == {"@path": "/items/selected"}


def test_v1_0_function_call_serialization() -> None:
    """Verifies that v1.0 FunctionCall serializes using the '@call' wire alias."""
    fc = FunctionCall(call="formatString", args={"value": "Hello ${/user/name}"})
    dumped = fc.model_dump(by_alias=True, exclude_none=True)
    assert dumped == {
        "@call": "formatString",
        "args": {"value": "Hello ${/user/name}"},
    }

    helper = FormatString(value="Hello ${/user/name}")
    assert isinstance(helper, FunctionCall)
    assert FormatString.model_fields["catalog_id"].default == basic_catalog.CATALOG_ID
    expected_stamped = {
        "@call": "formatString",
        "catalogId": basic_catalog.CATALOG_ID,
        "args": {"value": "Hello ${/user/name}"},
    }
    assert helper.model_dump(by_alias=True, exclude_none=True) == expected_stamped
    assert helper.model_dump(by_alias=True, exclude_unset=True) == expected_stamped

    class StampedStringFn(StringFunctionCall, catalog_id=basic_catalog.CATALOG_ID):
        pass

    validated = StampedStringFn.model_validate({
        "@call": "formatString",
        "args": {"value": "Hello ${/user/name}"},
    })
    assert validated.catalog_id == basic_catalog.CATALOG_ID
    assert validated.model_dump(by_alias=True, exclude_none=True) == expected_stamped
    assert validated.model_dump(by_alias=True, exclude_unset=True) == expected_stamped

    for opt_out in (
        FormatString(value="Hello", catalog_id=None),
        FormatString(value="Hello", catalogId=None),
    ):
        assert opt_out.catalog_id is None
        assert opt_out.model_dump(by_alias=True, exclude_none=True) == {
            "@call": "formatString",
            "args": {"value": "Hello"},
        }
        assert opt_out.model_dump(by_alias=True, exclude_unset=True) == {
            "@call": "formatString",
            "args": {"value": "Hello"},
        }

    for custom in (
        FormatString(value="Hello", catalog_id="https://custom.org/cat.json"),
        FormatString(value="Hello", catalogId="https://custom.org/cat.json"),
    ):
        assert custom.model_dump(by_alias=True, exclude_none=True) == {
            "@call": "formatString",
            "catalogId": "https://custom.org/cat.json",
            "args": {"value": "Hello"},
        }

    # Opting out of catalogId still rejects other explicit nulls.
    with pytest.raises(ValidationError):
        StampedStringFn.model_validate(
            {"@call": "formatString", "args": None, "catalogId": None}
        )

    # A subclass can reset an inherited stamp back to None.
    class UnstampedFn(StampedStringFn, catalog_id=None):
        pass

    assert UnstampedFn.model_fields["catalog_id"].default is None
    unstamped = UnstampedFn.model_validate(
        {"@call": "formatString", "args": {"value": "x"}}
    )
    assert "catalogId" not in unstamped.model_dump(by_alias=True, exclude_none=True)


def test_v1_0_action_event_and_function_call() -> None:
    """Verifies that v1.0 Action handles mutually exclusive events and function calls."""
    event_action = Action(
        event=ActionEvent(name="submit", user_message="Submitting data")
    )
    event_dump = event_action.model_dump(by_alias=True, exclude_none=True)
    assert event_dump == {
        "event": {
            "name": "submit",
            "userMessage": "Submitting data",
        }
    }

    fn_action = Action(function_call=OpenUrl(url="https://a2ui.org"))
    fn_dump = fn_action.model_dump(by_alias=True, exclude_none=True)
    assert fn_dump == {
        "functionCall": {
            "@call": "openUrl",
            "catalogId": basic_catalog.CATALOG_ID,
            "args": {"url": "https://a2ui.org"},
        }
    }

    with pytest.raises(ValidationError, match="Action requires exactly one"):
        Action()

    with pytest.raises(ValidationError, match="Action requires exactly one"):
        Action(
            event=ActionEvent(name="evt"),
            function_call=OpenUrl(url="https://example.com"),
        )


def test_v1_0_action_event_with_data_binding_context_and_message() -> None:
    """Verifies that ActionEvent context and user_message correctly accept builder DataBinding and FunctionCall."""
    action = Action(
        event=ActionEvent(
            name="select_item",
            user_message=FormatString(value="Selected item ${/selected/id}"),
            context={
                "itemId": DataBinding(path="/selected/id"),
                "format": "compact",
            },
        )
    )
    dumped = action.model_dump(by_alias=True, exclude_none=True)
    assert dumped == {
        "event": {
            "name": "select_item",
            "userMessage": {
                "@call": "formatString",
                "catalogId": basic_catalog.CATALOG_ID,
                "args": {"value": "Selected item ${/selected/id}"},
            },
            "context": {
                "itemId": {"@path": "/selected/id"},
                "format": "compact",
            },
        }
    }


def test_v1_0_accessibility_attributes_attached_to_component() -> None:
    """Verifies v1.0 AccessibilityAttributes attached to builder components emit correctly on flattening."""
    acc = AccessibilityAttributes(
        label="Dismiss alert dialog",
        live="assertive",
        hidden=False,
    )
    dumped_acc = acc.model_dump(by_alias=True, exclude_none=True)
    assert dumped_acc == {
        "label": "Dismiss alert dialog",
        "live": "assertive",
        "hidden": False,
    }

    text = Text(
        id="dismiss_text",
        text="Dismiss",
        accessibility=acc,
    )
    flat = flatten_component_tree(text)
    assert len(flat) == 1
    assert flat[0]["component"] == "Text"
    assert flat[0]["@accessibility"] == dumped_acc
    assert "accessibility" not in flat[0]
    assert Text.model_validate(flat[0]).accessibility == acc


def test_v1_0_component_catalog_id_and_extensions() -> None:
    """Verifies default self-stamping catalog_id, opt-out, custom catalog_id, and extensions."""
    default_text = Text(id="default_text", text="Self-stamped")
    default_flat = flatten_component_tree(default_text)
    assert default_flat[0]["@catalogId"] == basic_catalog.CATALOG_ID

    opt_out_text = Text(id="opt_out_text", text="Unannotated", catalog_id=None)
    opt_out_flat = flatten_component_tree(opt_out_text)
    assert "@catalogId" not in opt_out_flat[0]

    text = Text(
        id="custom_text",
        text="Special",
        catalog_id="https://custom.org/catalog.json",
        extensions={"custom_ext": {"key": "value"}},
    )
    flat = flatten_component_tree(text)
    assert len(flat) == 1
    assert flat[0]["@catalogId"] == "https://custom.org/catalog.json"
    assert flat[0]["@metadata"] == {"extensions": {"custom_ext": {"key": "value"}}}
    assert "catalogId" not in flat[0]
    assert "metadata" not in flat[0]
    meta = ComponentCommonMetadata.model_validate(flat[0]["@metadata"])
    assert meta.extensions == {"custom_ext": {"key": "value"}}

    round_tripped = Text.model_validate(flat[0])
    assert round_tripped.extensions == {"custom_ext": {"key": "value"}}

    with pytest.raises(ValidationError, match="Unicode identifiers"):
        Text(text="Bad ext", extensions={"invalid-key!": 1})

    # metadata property and fluent with_extension helper
    fluent = Text(id="fluent_text", text="Fluent")
    fluent.metadata = {"extensions": {"a": 1}}
    fluent = fluent.with_extension("b", "two")
    assert fluent.metadata == {"extensions": {"a": 1, "b": "two"}}
    assert fluent.extensions == {"a": 1, "b": "two"}
    flat_fluent = flatten_component_tree(fluent)
    assert flat_fluent[0]["@metadata"] == {"extensions": {"a": 1, "b": "two"}}

    with pytest.raises(ValidationError):
        fluent.with_extension("bad-key!", 2)

    # set_surface_extensions on CreateSurfaceMessage and raw dicts
    create_msg = CreateSurfaceMessage.model_validate({
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": (
                "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
            ),
            "components": flat_fluent,
        },
    })
    updated_msgs = set_surface_extensions(
        [create_msg], surface_id="s1", extensions={"surfaceExt": {"theme": "dark"}}
    )
    assert updated_msgs[0].create_surface.metadata is not None
    assert updated_msgs[0].create_surface.metadata.extensions == {
        "surfaceExt": {"theme": "dark"}
    }

    raw_updated = set_surface_extensions(
        [create_msg.model_dump(by_alias=True, exclude_none=True)],
        surface_id="s1",
        extensions={"surfaceExt": {"theme": "light"}},
    )
    assert raw_updated[0]["createSurface"]["metadata"] == {
        "extensions": {"surfaceExt": {"theme": "light"}}
    }

    with pytest.raises(ValidationError):
        set_surface_extensions(
            [create_msg], surface_id="s1", extensions={"bad-key!": 1}
        )


@pytest.mark.parametrize("prefix", ["@", ""], ids=["at-prefixed", "legacy-bare"])
def test_v1_0_envelope_validation_accepts_at_prefixed_and_bare_keys(
    prefix: str,
) -> None:
    """Verifies builders validate both `@`-prefixed and legacy bare envelope keys."""
    tf = TextField.model_validate({
        "component": "TextField",
        "id": "name",
        "label": "Name",
        "value": {"@path": "/name"},
        f"{prefix}catalogId": "https://custom.org/catalog.json",
        f"{prefix}accessibility": {"label": "Your name"},
        f"{prefix}metadata": {"extensions": {"ext": 1}},
        f"{prefix}checks": [
            {
                "condition": {
                    "@call": "required",
                    "args": {"value": {"@path": "/name"}},
                }
            }
        ],
    })
    assert tf.catalog_id == "https://custom.org/catalog.json"
    assert tf.accessibility is not None
    assert tf.accessibility.label == "Your name"
    assert tf.extensions == {"ext": 1}
    assert len(tf.checks or []) == 1

    dumped = tf.model_dump(by_alias=True, exclude_none=True)
    assert dumped["@catalogId"] == "https://custom.org/catalog.json"
    assert dumped["@accessibility"] == {"label": "Your name"}
    assert dumped["@metadata"] == {"extensions": {"ext": 1}}
    assert len(dumped["@checks"]) == 1
    assert not {"catalogId", "accessibility", "metadata", "checks"} & dumped.keys()


def test_v1_0_components_specific_to_v1_0() -> None:
    """Verifies component additions introduced in Protocol v1.0."""
    tf = TextField(
        label="Username",
        value=DataBinding(path="/username"),
        placeholder="Enter your username",
        variant="shortText",
        weight=1.5,
        checks=[
            CheckRule(condition=Required(value=DataBinding(path="/username"))),
            CheckRule(
                condition=Length(value=DataBinding(path="/username"), min=3, max=20),
                message="Username must be 3-20 characters",
            ),
        ],
    )
    assert tf.placeholder == "Enter your username"
    assert tf.weight == 1.5
    assert len(tf.checks or []) == 2
    dumped_tf = tf.model_dump(by_alias=True, exclude_none=True)
    assert dumped_tf["placeholder"] == "Enter your username"
    assert "checks" not in dumped_tf
    assert dumped_tf["@checks"] == [
        {
            "condition": {
                "@call": "required",
                "catalogId": basic_catalog.CATALOG_ID,
                "args": {"value": {"@path": "/username"}},
            }
        },
        {
            "condition": {
                "@call": "length",
                "catalogId": basic_catalog.CATALOG_ID,
                "args": {"value": {"@path": "/username"}, "min": 3, "max": 20},
            },
            "message": "Username must be 3-20 characters",
        },
    ]

    slider = Slider(min=0.0, max=100.0, value=50.0, steps=10.0)
    assert slider.steps == 10.0

    video = Video(
        url="https://example.com/video.mp4",
        poster_url="https://example.com/poster.jpg",
    )
    dumped_video = video.model_dump(by_alias=True, exclude_none=True)
    assert dumped_video["posterUrl"] == "https://example.com/poster.jpg"

    btn = Button(
        child=Text(text="Save Profile"),
        variant="primary",
        action=Action(event=ActionEvent(name="save")),
    )
    assert isinstance(btn.child, Text)


def test_v1_0_dynamic_child_list_template_flattening() -> None:
    """Verifies that dynamic child list templating flattens correctly in v1.0."""
    dyn_list = List(
        id="item_list",
        children=DynamicChildList(
            path="/users",
            template=Text(text=DataBinding(path="name")),
        ),
    )
    flat = flatten_component_tree(dyn_list, root_id="item_list")
    assert len(flat) == 2

    template_comp = flat[0]
    parent_list = flat[1]

    assert template_comp["component"] == "Text"
    assert template_comp["text"] == {"@path": "name"}

    assert parent_list["component"] == "List"
    assert parent_list["id"] == "item_list"
    assert parent_list["children"] == {
        "path": "/users",
        "componentId": template_comp["id"],
    }


def test_v1_0_standard_catalog_functions() -> None:
    """Verifies standard catalog function builders produce valid FunctionCall instances."""
    fc_req = Required(value=DataBinding(path="/field"))
    assert fc_req.call == "required"
    assert fc_req.model_dump(by_alias=True, exclude_none=True) == {
        "@call": "required",
        "catalogId": basic_catalog.CATALOG_ID,
        "args": {"value": {"@path": "/field"}},
    }

    fc_regex = Regex(value=DataBinding(path="/code"), pattern="^[A-Z]{3}$")
    assert fc_regex.call == "regex"

    fc_num = Numeric(value=DataBinding(path="/count"))
    assert fc_num.call == "numeric"

    fc_email = Email(value=DataBinding(path="/email"))
    assert fc_email.call == "email"

    fc_cur = FormatCurrency(value=100.5, currency="USD")
    assert fc_cur.call == "formatCurrency"

    fc_date = FormatDate(value="2026-10-08", format="YYYY-MM-DD")
    assert fc_date.call == "formatDate"

    fc_num_fmt = FormatNumber(value=1234.56, decimals=2)
    assert fc_num_fmt.call == "formatNumber"


def test_v1_0_various_catalog_components() -> None:
    """Verifies various basic catalog components instantiate cleanly."""
    audio = AudioPlayer(url="https://example.com/audio.mp3", description="Podcast")
    assert audio.component == "AudioPlayer"

    checkbox = CheckBox(label="Agree", value=True)
    assert checkbox.component == "CheckBox"

    picker = ChoicePicker(
        options=[ChoicePickerOption(label="Option 1", value="1")],
        value=["1"],
    )
    assert picker.component == "ChoicePicker"

    dt = DateTimeInput(value="2026-10-08", enable_date=True)
    assert dt.component == "DateTimeInput"

    divider = Divider(axis="horizontal")
    assert divider.component == "Divider"

    icon = Icon(name="check")
    assert icon.component == "Icon"

    img = Image(url="https://example.com/img.png", fit="cover")
    assert img.component == "Image"

    modal = Modal(
        trigger=Button(
            child=Text(text="Open"),
            action=Action(event=ActionEvent(name="open_modal")),
        ),
        content=Text(text="Modal body"),
    )
    assert modal.component == "Modal"

    row = Row(children=[Text(text="Left"), Text(text="Right")])
    assert row.component == "Row"

    tabs = Tabs(tabs=[TabItem(title="Tab 1", child=Text(text="Content 1"))])
    assert tabs.component == "Tabs"


def test_v1_0_end_to_end_flatten_and_wire_validation() -> None:
    """Builds a complex v1.0 UI tree, flattens it, and verifies validation against v1.0 message envelopes."""
    tree = Card(
        id="main_card",
        child=Column(
            children=[
                Text(text="User Settings", variant="body", weight=1.0),
                TextField(
                    label="Email",
                    placeholder="user@example.com",
                    value=DataBinding(path="/profile/email"),
                    checks=[
                        CheckRule(
                            condition=Required(value=DataBinding(path="/profile/email"))
                        ),
                        CheckRule(
                            condition=Email(value=DataBinding(path="/profile/email"))
                        ),
                    ],
                ),
                Slider(min=0.0, max=10.0, value=5.0, steps=1.0),
                Video(
                    url="https://example.com/intro.mp4",
                    poster_url=DataBinding(path="/profile/avatar"),
                ),
                Button(
                    child=Text(text="Save Changes"),
                    variant="primary",
                    action=Action(
                        event=ActionEvent(
                            name="submit_profile",
                            user_message="Saved user profile",
                            context={"source": "settings_dialog"},
                        )
                    ),
                ),
            ]
        ),
    )

    flat = flatten_component_tree(tree, root_id="main_card")
    assert isinstance(flat, list)
    assert len(flat) == 8

    # Root component must be Card with ID "main_card"
    card_dict = flat[-1]
    assert card_dict["component"] == "Card"
    assert card_dict["id"] == "main_card"

    # Verify that DataBinding has '@path'
    tf_dict = next(c for c in flat if c["component"] == "TextField")
    assert tf_dict["value"] == {"@path": "/profile/email"}
    assert tf_dict["placeholder"] == "user@example.com"

    # Verify Video posterUrl
    video_dict = next(c for c in flat if c["component"] == "Video")
    assert video_dict["posterUrl"] == {"@path": "/profile/avatar"}

    # Test 1: Direct bundling in v1.0 CreateSurfaceMessage
    create_msg = CreateSurfaceMessage.model_validate({
        "version": "1.0",
        "createSurface": {
            "surfaceId": "settings_surface",
            "catalogId": (
                "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
            ),
            "components": flat,
            "dataModel": {"profile": {"email": "test@example.com"}},
        },
    })
    assert create_msg.create_surface.components is not None
    assert len(create_msg.create_surface.components) == 8

    # Test 2: Incremental update in v1.0 UpdateComponentsMessage
    update_msg = UpdateComponentsMessage.model_validate({
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "settings_surface",
            "components": flat,
        },
    })
    assert len(update_msg.update_components.components) == 8


def test_v1_0_open_enum_validation() -> None:
    """Verifies OPEN_ENUM handling for v1.0 catalog enums."""
    with pytest.raises(ValidationError):
        Text.model_validate(
            {"component": "Text", "text": "Hi", "variant": "futureVariant"}
        )

    # Tolerates unknown future enum value under OPEN_ENUM_CONTEXT
    lenient = Text.model_validate(
        {"component": "Text", "text": "Hi", "variant": "futureVariant"},
        context=OPEN_ENUM_CONTEXT,
    )
    assert lenient.variant == "futureVariant"  # type: ignore[comparison-overlap]

    # Parses wire @path bindings and @call function calls under model_validate
    bound_text = Text.model_validate(
        {
            "component": "Text",
            "text": {"@path": "/x"},
            "variant": "futureVariant",
        },
        context=OPEN_ENUM_CONTEXT,
    )
    assert bound_text.text == DataBinding(path="/x")
    assert bound_text.variant == "futureVariant"  # type: ignore[comparison-overlap]

    called_text = Text.model_validate(
        {
            "component": "Text",
            "text": {"@call": "formatString", "args": {"value": "Hi ${/x}"}},
        },
        context=OPEN_ENUM_CONTEXT,
    )
    assert called_text.text == FunctionCall(
        call="formatString", args={"value": "Hi ${/x}"}
    )


def test_v1_0_custom_subclass_default_catalog_id_preserves_wire_alias() -> None:
    """Verifies class-level default catalog_id on custom subclasses serializes as @catalogId."""
    custom_cid = "https://example.com/catalogs/custom/v1/catalog.json"

    class CustomBadge(ComponentBuilderNode):
        component: Literal["CustomBadge"] = "CustomBadge"
        catalog_id: str | None = custom_cid
        label: str

    flat = flatten_component_tree(CustomBadge(id="b1", label="NEW"))
    assert flat == [{
        "component": "CustomBadge",
        "id": "b1",
        "@catalogId": custom_cid,
        "label": "NEW",
    }]
    parsed = CustomBadge.model_validate({
        "component": "CustomBadge",
        "id": "b2",
        "catalogId": "https://example.com/other.json",
        "label": "ALT",
    })
    assert parsed.catalog_id == "https://example.com/other.json"
    parsed_at = CustomBadge.model_validate({
        "component": "CustomBadge",
        "id": "b3",
        "@catalogId": "https://example.com/at.json",
        "label": "AT",
    })
    assert parsed_at.catalog_id == "https://example.com/at.json"

    # Base ComponentBuilderNode FieldInfo remains None and unmutated
    assert ComponentBuilderNode.model_fields["catalog_id"].default is None

    # Class keyword catalog_id=... propagates cleanly to subclasses and preserves custom aliases
    class FooCatalogNode(ComponentBuilderNode, catalog_id=custom_cid):
        pass

    class FooTile(FooCatalogNode):
        component: Literal["FooTile"] = "FooTile"
        subtitle: str = Field(default="sub", serialization_alias="subTitle")

    ext_hint: Extensions = {"analytics": {"view": "tile"}}
    tile = FooTile(id="t1", extensions=ext_hint)
    assert flatten_component_tree(tile) == [{
        "component": "FooTile",
        "id": "t1",
        "@catalogId": custom_cid,
        "@metadata": {"extensions": {"analytics": {"view": "tile"}}},
        "subTitle": "sub",
    }]

    # Precedence: @-prefixed keys are checked before legacy bare keys in AliasChoices
    # (so passing both consumes @catalogId and rejects the legacy duplicate bare key),
    # and subclasses with disambiguated custom fields (e.g. metadata_2, catalog_id_2, accessibility_2)
    # preserve both the custom bare wire keys and the @-prefixed envelope mixins.
    with pytest.raises(ValidationError) as exc_info:
        CustomBadge.model_validate({
            "component": "CustomBadge",
            "id": "b4",
            "@catalogId": "https://example.com/at-wins.json",
            "catalogId": "https://example.com/bare-loses.json",
            "label": "WIN",
        })
    assert exc_info.value.errors()[0]["loc"] == ("catalogId",)

    class CustomEnvelopeProps(ComponentBuilderNode):
        component: Literal["CustomEnvelopeProps"] = "CustomEnvelopeProps"
        metadata_2: str = Field(alias="metadata")
        catalog_id_2: str | None = Field(default=None, alias="catalogId")
        accessibility_2: str | None = Field(default=None, alias="accessibility")
        extensions_2: str | None = Field(default=None, alias="extensions")

    custom_node = CustomEnvelopeProps.model_validate({
        "component": "CustomEnvelopeProps",
        "id": "cep1",
        "metadata": "custom-meta",
        "catalogId": "custom-cat",
        "accessibility": "custom-a11y",
        "extensions": "custom-ext",
        "@catalogId": custom_cid,
        "@accessibility": {"label": "A11y label"},
        "@metadata": {"extensions": {"trace": {"step": 1}}},
    })
    assert custom_node.metadata_2 == "custom-meta"
    assert custom_node.catalog_id_2 == "custom-cat"
    assert custom_node.accessibility_2 == "custom-a11y"
    assert custom_node.extensions_2 == "custom-ext"
    assert custom_node.catalog_id == custom_cid
    assert custom_node.accessibility == AccessibilityAttributes(label="A11y label")
    assert custom_node.extensions == {"trace": {"step": 1}}
    assert flatten_component_tree(custom_node) == [{
        "component": "CustomEnvelopeProps",
        "id": "cep1",
        "@catalogId": custom_cid,
        "@accessibility": {"label": "A11y label"},
        "@metadata": {"extensions": {"trace": {"step": 1}}},
        "metadata": "custom-meta",
        "catalogId": "custom-cat",
        "accessibility": "custom-a11y",
        "extensions": "custom-ext",
    }]


def test_v10_basic_catalog_constraints_registry_and_strict_dynamic_types():
    """Verifies v1.0 basic catalog schema parity (Slider.steps, DateTimeInput.min/max, Tabs, Icon, registry)."""
    from a2ui.builder.v1_0 import basic as v1_0_basic

    assert v1_0_basic.CATALOG_ID == (
        "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
    )
    assert v1_0_basic.CATALOG_COMPONENTS["Slider"] is v1_0_basic.Slider
    assert v1_0_basic.CATALOG_COMPONENTS["DateTimeInput"] is v1_0_basic.DateTimeInput
    assert "Extensions" in v1_0_basic.__all__
    assert "set_surface_extensions" in v1_0_basic.__all__
    assert "OPEN_ENUM_CONTEXT" in v1_0_basic.__all__

    # Slider.steps enforces integer >= 1
    valid_slider = v1_0_basic.Slider(max=10, value=5, steps=2)
    assert valid_slider.steps == 2
    with pytest.raises(ValidationError):
        v1_0_basic.Slider(max=10, value=5, steps=0)
    with pytest.raises(ValidationError):
        v1_0_basic.Slider(max=10, value=5, steps=1.5)  # type: ignore[arg-type]

    # DateTimeInput.min and max are DynamicString (not Any)
    dt = v1_0_basic.DateTimeInput(
        value="2026-01-01",
        min="2025-01-01",
        max=DataBinding(path="/maxDate"),
    )
    assert dt.min == "2025-01-01"
    with pytest.raises(ValidationError):
        v1_0_basic.DateTimeInput(value="2026-01-01", min=123)  # type: ignore[arg-type]

    # Tabs.tabs enforces min_length=1
    with pytest.raises(ValidationError):
        v1_0_basic.Tabs(tabs=[])

    # Icon.name rejects FunctionCall
    with pytest.raises(ValidationError):
        v1_0_basic.Icon(
            name=v1_0_basic.FormatString(value="check")  # type: ignore[arg-type]
        )


def test_v10_return_typed_function_calls_runtime_and_mypy():
    """Verifies return-typed FunctionCall enforcement at runtime and under mypy --strict for v1.0."""
    from a2ui.builder.v1_0 import (
        AccessibilityAttributes,
        ActionEvent,
        And,
        AnyFunctionCall,
        ArrayFunctionCall,
        BooleanFunctionCall,
        CheckBox,
        ChoicePicker,
        ChoicePickerOption,
        FormatDate,
        FormatString,
        NumberFunctionCall,
        ObjectFunctionCall,
        OpenUrl,
        Required,
        Slider,
        StringFunctionCall,
        TextField,
        ValidationResultFunctionCall,
        VoidFunctionCall,
    )
    from a2ui.core.schema import v1_0 as schema_v1_0

    assert issubclass(FormatString, StringFunctionCall)
    assert issubclass(FormatString, FunctionCall)
    assert issubclass(OpenUrl, VoidFunctionCall)
    assert issubclass(OpenUrl, FunctionCall)
    assert issubclass(Required, ValidationResultFunctionCall)
    assert issubclass(Required, BooleanFunctionCall)
    assert issubclass(And, BooleanFunctionCall)

    # Valid placements
    fmt_text = Text(text=FormatString(value="Hi"))
    assert fmt_text.text == FormatString(value="Hi")
    flat = flatten_component_tree(fmt_text)
    assert flat[0]["text"] == {
        "@call": "formatString",
        "catalogId": basic_catalog.CATALOG_ID,
        "args": {"value": "Hi"},
    }
    assert "_declared_return_type" not in flat[0]["text"]

    assert Text(text=FunctionCall(call="customStr")).text is not None
    assert Text(text=AnyFunctionCall(call="dyn")).text is not None
    assert Action(function_call=OpenUrl(url="https://example.com")) is not None
    assert Action(function_call=FormatString(value="hi")) is not None
    assert CheckRule(condition=Required(value="x")) is not None
    assert CheckRule(condition=And(values=[Required(value="x")])) is not None
    assert Slider(max=10, value=NumberFunctionCall(call="score")) is not None
    idx_slider = Slider(max=10, value=FunctionCall(call="@index"))
    assert flatten_component_tree(idx_slider)[0]["value"] == {"@call": "@index"}
    idx_event = ActionEvent(name="pick", context={"i": FunctionCall(call="@index")})
    assert idx_event.model_dump(by_alias=True, exclude_none=True)["context"] == {
        "i": {"@call": "@index"}
    }
    idx_event_with_args = ActionEvent(
        name="pick", context={"i": FunctionCall(call="@index", args={"offset": 1})}
    )
    assert idx_event_with_args.model_dump(by_alias=True, exclude_none=True)[
        "context"
    ] == {"i": {"@call": "@index", "args": {"offset": 1}}}
    assert (
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=ArrayFunctionCall(call="selected"),
        )
        is not None
    )
    assert (
        AccessibilityAttributes(
            label=FormatString(value="Submit"),
            hidden=And(values=[True]),
        )
        is not None
    )
    assert (
        ActionEvent(
            name="submit",
            user_message=FormatString(value="Submitted"),
            context={
                "s": FormatString(value="ok"),
                "o": ObjectFunctionCall(call="meta"),
                "a": AnyFunctionCall(call="dyn"),
            },
        )
        is not None
    )
    assert FormatDate(value=FormatString(value="2026-01-01"), format="yyyy") is not None
    assert Length(value="abc") is not None
    assert Length(value=["a", "b"]) is not None
    assert Length(value=FormatString(value="hi")) is not None
    assert Length(value=ArrayFunctionCall(call="items")) is not None
    assert Length(value=DataBinding(path="/x")) is not None
    assert Length(value=FunctionCall(call="custom")) is not None
    assert Length(value=AnyFunctionCall(call="dyn")) is not None
    assert Required(value=None) is not None
    assert Required(value={"a": 1}) is not None
    assert Required(value=FormatString(value="hi")) is not None
    assert Required(value=DataBinding(path="/x")) is not None
    assert Required(value=FunctionCall(call="custom")) is not None
    # Core schema instances coerce cleanly into builder models
    assert (
        Text(
            text="hi", accessibility=schema_v1_0.AccessibilityAttributes(label="Title")
        )
        is not None
    )
    assert (
        TextField(
            label="Email",
            value="",
            checks=[schema_v1_0.CheckRule(condition=DataBinding(path="/ok"))],
        )
        is not None
    )

    # Invalid placements rejected at runtime
    with pytest.raises(ValidationError):
        Text(text=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Text(text=Required(value="x"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Text(text=NumberFunctionCall(call="n"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Text(text=ArrayFunctionCall(call="a"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Text(text=ObjectFunctionCall(call="o"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=FormatString(value="5"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=And(values=[True]))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=Required(value="x"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=ArrayFunctionCall(call="a"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=ObjectFunctionCall(call="o"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckBox(label="ok", value=FormatString(value="true"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckBox(label="ok", value=NumberFunctionCall(call="n"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckBox(label="ok", value=ObjectFunctionCall(call="o"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=FormatString(value="a"),  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=Required(value="x"),  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=NumberFunctionCall(call="n"),  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=ObjectFunctionCall(call="o"),  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        CheckRule(condition=True)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckRule(condition=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckRule(condition=FormatString(value="bad"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        TextField(
            label="Email",
            value="",
            checks=[
                schema_v1_0.CheckRule(condition=OpenUrl(url="https://example.com"))
            ],
        )
    with pytest.raises(ValidationError):
        Action(
            event=schema_v1_0.ActionEvent(
                name="x", context={"k": OpenUrl(url="https://example.com")}
            )
        )
    with pytest.raises(ValidationError):
        AccessibilityAttributes(label=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        AccessibilityAttributes(hidden=FormatString(value="true"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ActionEvent(name="x", user_message=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ActionEvent(
            name="x",
            context={"bad": OpenUrl(url="https://example.com")},  # type: ignore[dict-item]
        )
    with pytest.raises(ValidationError):
        FormatDate(value=OpenUrl(url="https://example.com"), format="yyyy")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        FormatString(value=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        And(values=[FormatString(value="hi")])  # type: ignore[list-item]
    with pytest.raises(ValidationError):
        Length(value=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Length(value=And(values=[True]))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Length(value=NumberFunctionCall(call="n"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Length(value=ObjectFunctionCall(call="o"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Required(value=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]

    try:
        import mypy.api
    except ImportError:
        pytest.skip("mypy is not installed in the environment")

    preamble = (
        "from a2ui.builder.v1_0 import (\n"
        "    AccessibilityAttributes, Action, ActionEvent, And, AnyFunctionCall,\n"
        "    ArrayFunctionCall, BooleanFunctionCall, CheckBox, CheckRule,\n"
        "    ChoicePicker, ChoicePickerOption, DataBinding, FormatDate,\n"
        "    FormatString, FunctionCall, Length, NumberFunctionCall,\n"
        "    ObjectFunctionCall, OpenUrl, Required, Slider, Text,\n"
        ")\n"
    )
    valid_snippet = (
        'fc = FunctionCall(call="custom")\ndef accept_any(fn: FunctionCall) -> None:'
        " ...\ndef accept_bool(fn: BooleanFunctionCall) -> None:"
        ' ...\naccept_any(fc)\naccept_bool(Required(value="x"))\nText(text=FormatString(value="Hi"))\nText(text=fc)\nText(text=AnyFunctionCall(call="dyn"))\nAction(function_call=OpenUrl(url="https://example.com"))\nCheckRule(condition=Required(value="x"))\nCheckRule(condition=And(values=[Required(value="x")]))\nAccessibilityAttributes(label=FormatString(value="Submit"),'
        ' hidden=And(values=[True]))\nActionEvent(name="x",'
        ' user_message=FormatString(value="ok"), context={"o":'
        ' ObjectFunctionCall(call="m")})\nFormatDate(value=FormatString(value="2026-01-01"),'
        ' format="yyyy")\n'
        'Length(value="abc")\n'
        'Length(value=["a"])\n'
        'Length(value=FormatString(value="hi"))\n'
        'Length(value=ArrayFunctionCall(call="items"))\n'
        'db = DataBinding.model_validate({"@path": "/x"})\n'
        "Length(value=db)\n"
        "Length(value=fc)\n"
        'Length(value=AnyFunctionCall(call="dyn"))\n'
        "Required(value=None)\n"
        'Required(value={"a": 1})\n'
        'Required(value=FormatString(value="hi"))\n'
        "Required(value=db)\n"
        "Required(value=fc)\n"
    )
    ok_report, _, ok_status = mypy.api.run(["--strict", "-c", preamble + valid_snippet])
    assert ok_status == 0, ok_report

    invalid_cases = [
        'Text(text=OpenUrl(url="https://example.com"))',
        'Text(text=Required(value="x"))',
        'Slider(max=10, value=FormatString(value="5"))',
        "Slider(max=10, value=And(values=[True]))",
        'CheckBox(label="ok", value=FormatString(value="true"))',
        (
            'ChoicePicker(options=[ChoicePickerOption(label="A", value="a")],'
            ' value=FormatString(value="a"))'
        ),
        'CheckRule(condition=OpenUrl(url="https://example.com"))',
        'CheckRule(condition=FormatString(value="hi"))',
        'AccessibilityAttributes(label=OpenUrl(url="https://example.com"))',
        'AccessibilityAttributes(hidden=FormatString(value="true"))',
        'ActionEvent(name="x", user_message=OpenUrl(url="https://example.com"))',
        'ActionEvent(name="x", context={"k": OpenUrl(url="https://example.com")})',
        'FormatDate(value=OpenUrl(url="https://example.com"), format="yyyy")',
        'Length(value=OpenUrl(url="https://example.com"))',
        "Length(value=And(values=[True]))",
        'Length(value=NumberFunctionCall(call="n"))',
        'Length(value=ObjectFunctionCall(call="o"))',
        'Required(value=OpenUrl(url="https://example.com"))',
    ]
    for code in invalid_cases:
        report, _, status = mypy.api.run(["--strict", "-c", preamble + code])
        assert status != 0 and (
            "[arg-type]" in report or "[dict-item]" in report
        ), f"Expected mypy [arg-type]/[dict-item] rejection for: {code}\n{report}"


def test_v10_typed_function_call_edge_cases():
    """Explicit returnType conflicts, inherited __init__, coercion, snake-case keys, and userMessage null."""
    from a2ui.builder.v0_9 import FormatString as FormatStringV09
    from a2ui.builder.v0_9 import OpenUrl as OpenUrlV09

    # In v0.9, explicit returnType contradicting the declared return type is rejected.
    with pytest.raises(ValidationError, match="returnType"):
        FormatStringV09(value="hi", returnType="number")
    with pytest.raises(ValidationError, match="returnType"):
        OpenUrlV09(url="https://example.com", returnType="string")
    assert FormatStringV09(value="hi", returnType="string").return_type == "string"

    # In v1.0, FunctionCall has no wire returnType field so passing returnType= fails as an extra field.
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        FormatString(value="hi", returnType="number")

    # A thin subclass inherits its parent's __init__ argument validation.
    class MyLength(Length):
        pass

    with pytest.raises(ValidationError, match="Invalid argument"):
        MyLength(value="abc", min="not-a-number")

    # Coercible arguments are stored in their validated form.
    coerced = Length(value="abc", min="3")
    assert coerced.args["min"] == 3

    # Wire argument keys map to generated snake_case parameters like
    # dart/a2ui_cli `toSnakeCase` (acronyms, hyphens), so they are validated.
    good = {"base_url": "https://x", "user_id": "u", "max_length": 3}
    for bad_param in good:
        with pytest.raises(ValidationError, match="Invalid argument"):
            _FetchUrl(**{**good, bad_param: [object()]})
    fetched = _FetchUrl(**good)
    assert fetched.args["max-length"] == 3

    # Coerced list elements are stored as models, so they serialize as wire JSON.
    both = And(values=[{"@path": "/a"}, {"@path": "/b"}])
    assert all(isinstance(v, DataBinding) for v in both.args["values"])
    assert both.model_dump(by_alias=True, exclude_none=True)["args"]["values"] == [
        {"@path": "/a"},
        {"@path": "/b"},
    ]

    # Explicit null userMessage is rejected like the core ActionEvent.
    with pytest.raises(ValidationError, match="userMessage"):
        ActionEvent.model_validate({"name": "x", "userMessage": None})
    with pytest.raises(ValidationError):
        Action.model_validate({"event": {"name": "x", "userMessage": None}})
    assert (
        ActionEvent.model_validate({"name": "x", "userMessage": "hi"}).user_message
        == "hi"
    )


def test_local_typed_function_call_resolves_annotations_under_future_annotations(
    caplog: pytest.LogCaptureFixture,
):
    """Locally-defined FunctionCall subclasses under postponed annotations validate args and don't poison cache."""
    from a2ui.builder.v1_0 import StringFunctionCall

    # 1. Local alias resolved via enclosing frame inside the defining function.
    from a2ui.builder.v1_0 import DynamicString as LocalDynStr

    class LocalGreet(StringFunctionCall):

        def __init__(self, *, name: LocalDynStr, **kwargs: Any):
            super().__init__(call="localGreet", args={"name": name}, **kwargs)

    assert LocalGreet(name="Ada").args == {"name": "Ada"}
    assert LocalGreet(name=FormatString(value="Hi")).args is not None
    with pytest.raises(ValidationError, match="Invalid argument"):
        LocalGreet(name=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]

    # 2. Local subclass returned from a factory still validates after factory exits.
    def make_local_fn() -> Any:
        from a2ui.builder.v1_0 import DynamicString as FactoryDynStr

        class FactoryGreet(StringFunctionCall):

            def __init__(self, *, label: FactoryDynStr, **kwargs: Any):
                super().__init__(call="factoryGreet", args={"label": label}, **kwargs)

        return FactoryGreet

    returned_cls = make_local_fn()
    assert returned_cls(label="OK").args == {"label": "OK"}
    with pytest.raises(ValidationError, match="Invalid argument"):
        returned_cls(label=OpenUrl(url="https://example.com"))

    # 3. Unresolved forward ref logs a warning and is NOT permanently cached as {}.
    class DeferredFn(StringFunctionCall):

        def __init__(self, *, value: _LaterDefinedDynStr, **kwargs: Any):  # type: ignore[name-defined]
            super().__init__(call="deferredFn", args={"value": value}, **kwargs)

    with caplog.at_level("WARNING", logger="a2ui.builder.core.function_call"):
        assert DeferredFn(value="before").args == {"value": "before"}
    assert any(
        "Could not resolve type annotations" in r.message for r in caplog.records
    )

    # Once the forward reference enters scope, subsequent instantiations validate it!
    _LaterDefinedDynStr = DynamicString
    assert DeferredFn(value="after").args == {"value": "after"}
    with pytest.raises(ValidationError, match="Invalid argument"):
        DeferredFn(value=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]


def test_v10_generated_builders_omit_unauthored_defaults_and_preserve_schema_metadata():
    """v1.0 builders omit unauthored defaults (including falsy/aliased ones), emit explicit values, and retain JSON Schema defaults."""
    assert Text(text="Hi").variant is None
    assert "variant" not in flatten_component_tree(Text(id="t", text="Hi"))[0]
    assert (
        flatten_component_tree(Text(id="t", text="Hi", variant="body"))[0]["variant"]
        == "body"
    )
    assert Text.model_json_schema()["properties"]["variant"]["default"] == "body"
    # Explicit falsy empty string is preserved on the wire.
    assert flatten_component_tree(Text(id="empty", text=""))[0]["text"] == ""

    slider = Slider(id="s", max=10, value=5)
    assert slider.min is None
    assert "min" not in flatten_component_tree(slider)[0]
    assert flatten_component_tree(Slider(id="s", max=10, value=5, min=0))[0]["min"] == 0
    assert Slider.model_json_schema()["properties"]["min"]["default"] == 0

    picker = ChoicePicker(
        id="p", options=[ChoicePickerOption(label="A", value="a")], value=["a"]
    )
    assert picker.filterable is None
    assert picker.display_style is None
    picker_flat = flatten_component_tree(picker)[0]
    assert "filterable" not in picker_flat
    assert "displayStyle" not in picker_flat
    explicit_picker_flat = flatten_component_tree(
        ChoicePicker(
            id="p",
            options=[ChoicePickerOption(label="A", value="a")],
            value=[],
            filterable=False,
            display_style="checkbox",
        )
    )[0]
    assert explicit_picker_flat["value"] == []
    assert explicit_picker_flat["filterable"] is False
    assert explicit_picker_flat["displayStyle"] == "checkbox"
    picker_props = ChoicePicker.model_json_schema()["properties"]
    assert picker_props["filterable"]["default"] is False
    assert picker_props["displayStyle"]["default"] == "checkbox"

    dt = DateTimeInput(id="dt", value="2026-01-01")
    assert dt.enable_date is None and dt.enable_time is None
    dt_flat = flatten_component_tree(
        DateTimeInput(id="dt", value="2026-01-01", enable_date=False)
    )[0]
    assert dt_flat["enableDate"] is False
    assert "enableTime" not in dt_flat
    dt_props = DateTimeInput.model_json_schema()["properties"]
    assert dt_props["enableDate"]["default"] is False
    assert dt_props["enableTime"]["default"] is False

    # AccessibilityAttributes.live and CreateSurface.send_data_model omit unset values and emit explicit values.
    a11y_unset = AccessibilityAttributes(label="Title")
    assert a11y_unset.live is None
    assert "live" not in a11y_unset.model_dump(by_alias=True, exclude_none=True)
    a11y_off = AccessibilityAttributes(label="Title", live="off")
    assert a11y_off.model_dump(by_alias=True, exclude_none=True)["live"] == "off"

    cs_unset = CreateSurface(surface_id="s1")
    assert cs_unset.send_data_model is None
    assert "sendDataModel" not in cs_unset.model_dump(by_alias=True, exclude_none=True)
    cs_false = CreateSurface(surface_id="s1", send_data_model=False)
    assert cs_false.model_dump(by_alias=True, exclude_none=True)["sendDataModel"] is (
        False
    )


def test_v10_catalog_id_stamping_exclude_unset_mutation_inheritance_and_forward_refs():
    """Verifies @catalogId/catalogId semantics across exclude_unset, copy, assignment, subclassing, and forward refs."""
    from a2ui.builder.v1_0 import NumberFunctionCall, basic as basic_catalog

    # 1. exclude_unset=True emits default @catalogId / catalogId, and omits when catalog_id=None.
    t = Text(text="hi")
    assert t.model_dump(by_alias=True, exclude_unset=True) == {
        "@catalogId": basic_catalog.CATALOG_ID,
        "text": "hi",
    }
    t_opt_out = Text(text="hi", catalog_id=None)
    assert t_opt_out.model_dump(by_alias=True, exclude_unset=True) == {"text": "hi"}
    assert "@catalogId" not in t_opt_out.model_dump(by_alias=True)

    f = FormatString(value="hi")
    assert f.model_dump(by_alias=True, exclude_unset=True) == {
        "@call": "formatString",
        "args": {"value": "hi"},
        "catalogId": basic_catalog.CATALOG_ID,
    }
    f_opt_out = FormatString(value="hi", catalog_id=None)
    assert f_opt_out.model_dump(by_alias=True, exclude_unset=True) == {
        "@call": "formatString",
        "args": {"value": "hi"},
    }
    assert "catalogId" not in f_opt_out.model_dump(by_alias=True)

    # 2. model_copy(update={"catalog_id": None}) never emits null @catalogId / catalogId.
    t_copied = t.model_copy(update={"catalog_id": None})
    assert t_copied.catalog_id is None
    assert t_copied.model_dump(by_alias=True, exclude_unset=True) == {"text": "hi"}
    assert "@catalogId" not in t_copied.model_dump(by_alias=True, exclude_none=True)
    assert "catalog_id" not in t_copied.model_dump(exclude_unset=True)

    f_copied = f.model_copy(update={"catalog_id": None})
    assert f_copied.catalog_id is None
    assert f_copied.model_dump(by_alias=True, exclude_unset=True) == {
        "@call": "formatString",
        "args": {"value": "hi"},
    }
    assert "catalogId" not in f_copied.model_dump(by_alias=True, exclude_none=True)
    assert "catalog_id" not in f_copied.model_dump(exclude_unset=True)

    # 3. Assignment mutation (t.catalog_id = None, f.catalog_id = None) validates & strips cleanly.
    t.catalog_id = None
    assert "catalog_id" not in t.model_fields_set
    assert t.model_dump(by_alias=True, exclude_unset=True) == {"text": "hi"}
    f.catalog_id = None
    assert "catalog_id" not in f.model_fields_set
    assert f.model_dump(by_alias=True, exclude_unset=True) == {
        "@call": "formatString",
        "args": {"value": "hi"},
    }
    with pytest.raises(ValidationError):
        f.args = {"value": OpenUrl(url="https://example.com")}

    # 4. Custom subclass default inheritance (kwarg and field default) + catalog_id=None reset.
    custom_cid = "https://example.com/catalogs/custom/v1/catalog.json"

    class CustomNodeBase(ComponentBuilderNode):
        component: Literal["CustomNodeBase"] = "CustomNodeBase"
        catalog_id: str | None = custom_cid

    class CustomNodeChild(CustomNodeBase):
        title: str

    class CustomNodeReset(CustomNodeChild, catalog_id=None):
        pass

    child = CustomNodeChild(title="ok")
    assert child.catalog_id == custom_cid
    assert child.model_dump(by_alias=True, exclude_unset=True)["@catalogId"] == (
        custom_cid
    )
    reset = CustomNodeReset(title="ok")
    assert reset.catalog_id is None
    assert "@catalogId" not in reset.model_dump(by_alias=True, exclude_unset=True)

    class CustomFnBase(StringFunctionCall):
        catalog_id: str | None = custom_cid

    class CustomFnChild(CustomFnBase):
        pass

    class CustomFnReset(CustomFnChild, catalog_id=None):
        pass

    fn_child = CustomFnChild(call="customFmt")
    assert fn_child.catalog_id == custom_cid
    assert fn_child.model_dump(by_alias=True, exclude_unset=True)["catalogId"] == (
        custom_cid
    )
    fn_reset = CustomFnReset(call="customFmt")
    assert fn_reset.catalog_id is None
    assert "catalogId" not in fn_reset.model_dump(by_alias=True, exclude_unset=True)

    # 5. Forward-ref _TypedFunctionCall subclass under `from __future__ import annotations`.
    class ForwardRefFn(StringFunctionCall, catalog_id=custom_cid):
        meta: _LaterDefinedMeta | None = None

    class _LaterDefinedMeta(BaseModel):
        tag: str

    ForwardRefFn.model_rebuild(
        _types_namespace={"_LaterDefinedMeta": _LaterDefinedMeta}
    )
    fwd = ForwardRefFn(call="fwd", meta=_LaterDefinedMeta(tag="ok"))
    assert fwd.catalog_id == custom_cid
    assert fwd.model_dump(by_alias=True, exclude_unset=True)["catalogId"] == custom_cid

    # 6. Untyped FunctionCall and custom @-prefixed system functions are never self-stamped.
    raw_fc = FunctionCall(call="untypedFn")
    assert raw_fc.catalog_id is None
    assert raw_fc.model_dump(by_alias=True, exclude_unset=True) == {
        "@call": "untypedFn"
    }

    class CustomSystemIndex(NumberFunctionCall):

        def __init__(self, **kwargs: Any):
            super().__init__(call="@index", **kwargs)

    sys_idx = CustomSystemIndex()
    assert sys_idx.catalog_id is None
    assert sys_idx.model_dump(by_alias=True, exclude_unset=True) == {"@call": "@index"}
    assert "catalogId" not in sys_idx.model_dump(by_alias=True, exclude_none=True)

    # 7. Nested model_copy(update={"catalog_id": None}) omits catalogId when embedded in parent models.
    f_nested = FormatString(value="hi").model_copy(update={"catalog_id": None})
    assert "catalog_id" not in f_nested.model_fields_set
    assert Text(text=f_nested).model_dump(by_alias=True, exclude_unset=True)[
        "text"
    ] == {
        "@call": "formatString",
        "args": {"value": "hi"},
    }
    assert Action(function_call=f_nested).model_dump(by_alias=True, exclude_unset=True)[
        "functionCall"
    ] == {
        "@call": "formatString",
        "args": {"value": "hi"},
    }

    # 8. validate_assignment=True on zero-arg stamped & unstamped _TypedFunctionCall.
    class ZeroArgStampedFn(StringFunctionCall, catalog_id=custom_cid):
        pass

    z = ZeroArgStampedFn(call="zero")
    assert z.args is None
    z.call = "other"
    assert z.call == "other"
    z.catalog_id = None
    assert z.catalog_id is None
    assert z.model_dump(by_alias=True, exclude_unset=True) == {"@call": "other"}
    with pytest.raises(ValidationError):
        z.args = None

    s = StringFunctionCall(call="foo")
    assert s.catalog_id is None
    s.args = {"a": 2}
    assert s.args == {"a": 2}
    s.call = "bar"
    assert s.call == "bar"
    s.catalog_id = None
    assert s.catalog_id is None
    assert "catalogId" not in s.model_dump(by_alias=True, exclude_unset=True)
    with pytest.raises(ValidationError):
        s.args = None

    f_strict = FormatString(value="hi")
    with pytest.raises(ValidationError):
        f_strict.args = None

    # 9. Bare subclass catalog_id=None reset works even after inspecting parent __annotations__ / MagicMock(spec=...).
    from unittest.mock import MagicMock

    _ = MagicMock(spec=ComponentBuilderNode)
    _ = ComponentBuilderNode.__annotations__
    _ = CustomNodeBase.__annotations__

    class BareNodeReset(Text, catalog_id=None):
        pass

    assert BareNodeReset.model_fields["catalog_id"].default is None
    bare_node = BareNodeReset(text="plain")
    assert bare_node.catalog_id is None
    assert "@catalogId" not in bare_node.model_dump(by_alias=True, exclude_unset=True)

    _ = MagicMock(spec=FormatString)
    _ = FormatString.__annotations__

    class BareFnReset(FormatString, catalog_id=None):
        pass

    assert BareFnReset.model_fields["catalog_id"].default is None
    bare_fn = BareFnReset(value="plain")
    assert bare_fn.catalog_id is None
    assert "catalogId" not in bare_fn.model_dump(by_alias=True, exclude_unset=True)

    # 10. Empty string catalog_id="" is rejected everywhere (instances, model_validate, assignment, class kwargs/defaults).
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        Text(text="hi", catalog_id="")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        Text.model_validate({"component": "Text", "text": "hi", "@catalogId": ""})
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        FormatString(value="hi", catalog_id="")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        StringFunctionCall.model_validate(
            {"@call": "formatString", "args": {"value": "hi"}, "catalogId": ""}
        )
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        FunctionCall(call="custom", catalog_id="")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        FunctionCall.model_validate({"@call": "custom", "catalogId": ""})
    t_assign = Text(text="hi")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        t_assign.catalog_id = ""
    f_assign = FormatString(value="hi")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        f_assign.catalog_id = ""
    raw_assign = FunctionCall(call="custom")
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        raw_assign.catalog_id = ""
    with pytest.raises(ValueError, match="catalog_id must not be empty"):

        class _BadNodeKwarg(ComponentBuilderNode, catalog_id=""):
            component: Literal["_BadNodeKwarg"] = "_BadNodeKwarg"

    with pytest.raises(ValueError, match="catalog_id must not be empty"):

        class _BadNodeDefault(ComponentBuilderNode):
            component: Literal["_BadNodeDefault"] = "_BadNodeDefault"
            catalog_id: str | None = ""

    with pytest.raises(ValueError, match="catalog_id must not be empty"):

        class _BadFnKwarg(StringFunctionCall, catalog_id=""):
            pass

    with pytest.raises(ValueError, match="catalog_id must not be empty"):

        class _BadFnDefault(StringFunctionCall):
            catalog_id: str | None = ""

    class _EmptyFactoryNode(ComponentBuilderNode):
        component: Literal["_EmptyFactoryNode"] = "_EmptyFactoryNode"
        catalog_id: str | None = Field(default_factory=lambda: "")

    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        _EmptyFactoryNode()

    class _EmptyFactoryFn(StringFunctionCall):
        catalog_id: str | None = Field(default_factory=lambda: "")

    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        _EmptyFactoryFn(call="fn")

    # 11. Uniform catalog_id=None opt-out across ALL FunctionCall / _TypedFunctionCall classes (omitted on wire, never null).
    from a2ui.core.schema.v1_0 import FunctionCall as CoreFunctionCall

    for unstamped_call in (
        FunctionCall(call="custom", catalog_id=None),
        FunctionCall(call="@index", catalog_id=None),
        StringFunctionCall(call="customStr", catalog_id=None),
        CustomFnReset(call="resetFn", catalog_id=None),
        CustomSystemIndex(catalog_id=None),
    ):
        assert isinstance(unstamped_call, CoreFunctionCall)
        assert unstamped_call.catalog_id is None
        assert "catalogId" not in unstamped_call.model_dump(
            by_alias=True, exclude_none=True
        )
        assert "catalogId" not in unstamped_call.model_dump(
            by_alias=True, exclude_unset=True
        )
        assert "catalogId" not in unstamped_call.model_dump(by_alias=True)

    # Other explicit nulls (e.g. args=None) remain rejected on untyped FunctionCall too.
    with pytest.raises(ValidationError):
        FunctionCall(call="custom", args=None)
    with pytest.raises(ValidationError):
        FunctionCall(call="custom", catalog_id=None, args=None)

    # Core schema FunctionCall instances still coerce cleanly into builder FunctionCall slots.
    core_fc = CoreFunctionCall(call="coreCustom")
    assert Text(text=core_fc).model_dump(by_alias=True, exclude_none=True)["text"] == {
        "@call": "coreCustom"
    }
    assert Action(function_call=core_fc).model_dump(by_alias=True, exclude_none=True)[
        "functionCall"
    ] == {"@call": "coreCustom"}
    # Core schema FunctionCall with empty catalogId is rejected on builder coercion.
    with pytest.raises(ValidationError, match="catalog_id must not be empty"):
        Text(text=CoreFunctionCall(call="coreBad", catalogId=""))
