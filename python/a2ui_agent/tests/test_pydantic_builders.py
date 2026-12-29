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

"""Tests for the Python authoring surface of the fluent builders.

Wire-format parity is covered by the language-agnostic conformance suite. What
is tested here is the part that suite cannot express, because it is specific to
this SDK: what the type checker rejects, what Pydantic rejects at runtime, and
the graph behaviours (ID allocation, slot boundaries, shared children) that the
child serializer is responsible for.
"""

import pytest
from pydantic import BaseModel, ValidationError

from a2ui.builder.v0_9 import (
    OPEN_ENUM_CONTEXT,
    AccessibilityAttributes,
    Action,
    ActionEvent,
    CheckRule,
    ComponentBuilderNode,
    ComponentRef,
    ComponentTree,
    DataBinding,
    DynamicBoolean,
    DynamicChildList,
    DynamicNumber,
    DynamicString,
    FunctionCall,
    IdAllocator,
    flatten_component_tree,
)
from a2ui.core.schema.v0_9 import (
    CreateSurface,
    CreateSurfaceMessage,
    UpdateComponents,
    UpdateComponentsMessage,
)
from a2ui.builder.v0_9 import (
    OpenUrl,
    Regex,
    Required,
    Button,
    Card,
    Column,
    List,
    Text,
    Image,
    Icon,
    TextField,
)


# =============================================================================
# Model basics
# =============================================================================


def test_pydantic_inheritance():
    """Verifies that builder nodes and supporting types are Pydantic BaseModels."""
    text = Text(text="Hello world")
    assert isinstance(text, BaseModel)
    assert isinstance(text, ComponentBuilderNode)
    assert text.component == "Text"
    assert text.component_name == "Text"

    action = Action(event=ActionEvent(name="click"))
    assert isinstance(action, BaseModel)

    binding = DataBinding(path="/user/name")
    assert isinstance(binding, BaseModel)
    assert binding.path == "/user/name"


def test_strict_authoring_validation_rejects_typos():
    """Verifies that direct instantiation with misspelled attributes raises ValidationError."""
    with pytest.raises(ValidationError) as exc_info:
        Text(text="Hello", vairant="h1")  # typo: vairant instead of variant
    assert "vairant" in str(exc_info.value)
    assert "extra_forbidden" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        Button(child=Text(text="Save"), lable="Save")  # typo: lable instead of label
    assert "lable" in str(exc_info.value)


def test_missing_required_parameters_rejected():
    """Verifies that omitting required parameters raises ValidationError."""
    with pytest.raises(ValidationError) as exc_info:
        Text()  # missing required 'text'
    assert "text" in str(exc_info.value)
    assert "missing" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        Button(
            action=Action(event=ActionEvent(name="click"))
        )  # missing required 'child'
    assert "child" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        Icon()  # missing required 'name'
    assert "name" in str(exc_info.value)


def test_arbitrary_objects_rejected():
    """Verifies that arbitrary un-serializable objects cannot be assigned to builder models."""

    class CustomArbitraryObject:
        pass

    with pytest.raises(ValidationError):
        Text(text=CustomArbitraryObject())  # type: ignore

    with pytest.raises(ValidationError):
        Button(
            child=CustomArbitraryObject(),  # type: ignore
            action=Action(event=ActionEvent(name="click")),
        )


def test_assignment_validation_rejects_invalid_mutations():
    """Verifies that assigning invalid values to an existing model raises ValidationError."""
    t = Text(text="Valid Text", variant="h1")

    with pytest.raises(ValidationError):
        t.variant = "unrecognized_variant"  # type: ignore

    with pytest.raises(ValidationError):
        t.text = 12345  # type: ignore

    assert t.variant == "h1"
    assert t.text == "Valid Text"


# =============================================================================
# Enums: strict when authoring, open when parsing
# =============================================================================


def test_strict_enums_reject_unknown_variants():
    """Verifies that unrecognized enum string variants raise ValidationError."""
    assert Text(text="Standard Heading", variant="h1").variant == "h1"
    assert (
        Button(
            child=Text(text="Click"),
            action=Action(event=ActionEvent(name="click")),
            variant="primary",
        ).variant
        == "primary"
    )

    with pytest.raises(ValidationError) as exc_info:
        Text(text="Custom Display", variant="display-super-large")
    assert "variant" in str(exc_info.value)
    assert "literal_error" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        Button(
            child=Text(text="Click"),
            action=Action(event=ActionEvent(name="click")),
            variant="brand-gradient",
        )
    assert "variant" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        Image(url="https://example.com/img.png", fit="custom-smart-crop")
    assert "fit" in str(exc_info.value)


def test_lenient_context_accepts_forward_compatible_enum_values():
    """Verifies that parsing with a lenient context preserves values from newer catalogs.

    Dropping or rejecting an unrecognized variant on the parse path would lose
    information that a newer client understood perfectly well. Authoring stays
    strict, which is why this is a context flag rather than a wider annotation.
    """
    payload = {"component": "Text", "text": "Hi", "variant": "displayLarge"}

    with pytest.raises(ValidationError):
        Text.model_validate(payload)

    parsed = Text.model_validate(payload, context=OPEN_ENUM_CONTEXT)
    assert parsed.variant == "displayLarge"

    # Known values are unaffected by the relaxation.
    assert (
        Text.model_validate(
            {"component": "Text", "text": "Hi", "variant": "h1"},
            context=OPEN_ENUM_CONTEXT,
        ).variant
        == "h1"
    )


# =============================================================================
# Actions
# =============================================================================


def test_action_requires_exactly_one_branch():
    """Verifies the spec's oneOf between a server event and a client function call."""
    with pytest.raises(ValidationError) as exc_info:
        Action()
    assert "exactly one" in str(exc_info.value)

    with pytest.raises(ValidationError):
        Action(
            event=ActionEvent(name="save"),
            function_call=OpenUrl(url="https://example.com"),
        )


def test_action_event_and_context_serialization():
    """Verifies event actions and that bindings inside a context map serialize."""
    assert Action(event=ActionEvent(name="simple_event")).model_dump(
        by_alias=True, exclude_none=True
    ) == {"event": {"name": "simple_event"}}

    with_context = Action(
        event=ActionEvent(
            name="server_action",
            context={
                "server": "db1",
                "port": 5432,
                "user": DataBinding(path="/session/uid"),
            },
        )
    )
    assert with_context.model_dump(by_alias=True, exclude_none=True) == {
        "event": {
            "name": "server_action",
            "context": {
                "server": "db1",
                "port": 5432,
                "user": {"path": "/session/uid"},
            },
        }
    }


def test_function_call_action_uses_wire_key():
    """Verifies the client-function branch emits 'functionCall', the key the spec requires."""
    action = Action(function_call=OpenUrl(url="https://a2ui.org"))
    assert action.model_dump(by_alias=True, exclude_none=True) == {
        "functionCall": {"call": "openUrl", "args": {"url": "https://a2ui.org"}}
    }


# =============================================================================
# Flattening: IDs, slot boundaries, shared children
# =============================================================================


def test_direct_node_serialization():
    """Verifies that node.flatten() serializes subtrees directly."""
    layout = Card(
        child=Column(
            children=[
                Text(text="Title", variant="h2"),
                Button(
                    child=Text(text="Submit"),
                    action=Action(event=ActionEvent(name="submit")),
                ),
            ]
        )
    )

    comps = layout.flatten()
    assert len(comps) == 5
    comp_types = [c["component"] for c in comps]
    assert "Card" in comp_types
    assert "Column" in comp_types
    assert "Text" in comp_types
    assert "Button" in comp_types

    prefixed_comps = layout.flatten(prefix="macro_test")
    assert any("macro_test" in c["id"] for c in prefixed_comps)


def test_children_are_emitted_before_their_parent():
    """Verifies depth-first post-order, so every reference resolves to an earlier sibling."""
    comps = flatten_component_tree(
        Card(
            id="outer",
            child=Column(id="inner", children=[Text(id="leaf", text="x")]),
        )
    )
    assert [c["id"] for c in comps] == ["outer__leaf", "outer__inner", "outer"]

    seen: set[str] = set()
    for comp in comps:
        for key in ("child", "children"):
            if key not in comp:
                continue
            refs = comp[key] if isinstance(comp[key], list) else [comp[key]]
            assert all(ref in seen for ref in refs)
        seen.add(comp["id"])


def test_id_collision_prevention():
    """Verifies that auto-generated sequential IDs never collide with user-provided IDs.

    Allocation happens lazily during serialization, so an explicit ID declared
    later in the tree would collide with an earlier auto-allocated one. A scan
    pass reserves every author-supplied ID before allocation begins.
    """
    tree = Column(
        id="root",
        children=[
            Text(id="text_1", text="Explicit text_1"),
            Text(text="Auto-allocated text"),
        ],
    )
    ids = [c["id"] for c in flatten_component_tree(tree)]
    assert len(ids) == len(set(ids)), f"Duplicate IDs detected: {ids}"
    assert "root__text_1" in ids
    assert "root__text_2" in ids

    # The collision-prone ordering: the auto-allocated node comes first.
    reordered = Column(
        id="root",
        children=[
            Text(text="Auto-allocated text"),
            Text(id="text_1", text="Explicit text_1"),
        ],
    )
    reordered_ids = [c["id"] for c in flatten_component_tree(reordered)]
    assert len(reordered_ids) == len(set(reordered_ids)), reordered_ids
    assert "root__text_1" in reordered_ids


def test_component_ref_is_referenced_not_redefined():
    """Verifies slot boundaries keep their address and are never emitted or namespaced."""
    comps = flatten_component_tree(
        Column(id="wrapper", children=[ComponentRef(id="already_on_surface")])
    )
    assert [c["id"] for c in comps] == ["wrapper"]
    assert comps[0]["children"] == ["already_on_surface"]


def test_shared_child_is_emitted_once_and_referenced_twice():
    """Verifies that the same node object in two slots is one component, not two."""
    shared = Text(id="shared", text="Reused")
    comps = flatten_component_tree(Column(id="wrapper", children=[shared, shared]))
    assert [c["id"] for c in comps] == ["wrapper__shared", "wrapper"]
    assert comps[1]["children"] == ["wrapper__shared", "wrapper__shared"]


def test_dynamic_child_list_emits_a_component_id_reference():
    """Verifies the spec shape, where the template is an ordinary sibling component."""
    comps = flatten_component_tree(
        Column(
            id="feed",
            children=DynamicChildList(
                path="posts", template=Card(id="tpl", child=Text(text="t"))
            ),
        )
    )
    assert comps[-1]["children"] == {"path": "posts", "componentId": "feed__tpl"}
    # The reference resolves: the template really is in the emitted list.
    assert "feed__tpl" in {c["id"] for c in comps}


def test_template_scopes_keep_relative_and_absolute_paths_distinct():
    """Verifies relative item-scoped paths and absolute root paths are preserved verbatim."""
    comps = flatten_component_tree(
        List(
            id="employee_list",
            children=DynamicChildList(
                path="/employees",
                template=Column(
                    id="card",
                    children=[
                        Text(id="name_text", text=DataBinding(path="name")),
                        Text(id="company_text", text=DataBinding(path="/company")),
                    ],
                ),
            ),
        )
    )
    by_id = {c["id"]: c for c in comps}
    assert by_id["employee_list__name_text"]["text"] == {"path": "name"}
    assert by_id["employee_list__company_text"]["text"] == {"path": "/company"}


def test_serialization_aliases_are_honoured():
    """Verifies snake_case fields reach the wire under their camelCase alias."""
    comp = flatten_component_tree(
        TextField(id="zip", label="ZIP", validation_regexp="^[0-9]{5}$")
    )[0]
    assert comp["validationRegexp"] == "^[0-9]{5}$"
    assert "validation_regexp" not in comp


def test_aliased_fields_can_be_parsed_from_camel_case_wire_format():
    """Verifies models with alias can parse their wire camelCase dictionaries."""
    field = TextField.model_validate({
        "component": "TextField",
        "label": "ZIP",
        "validationRegexp": "^[0-9]{5}$",
    })
    assert field.validation_regexp == "^[0-9]{5}$"


def test_checks_serialize_on_checkable_components():
    """Verifies CheckRule reaches the wire via a component's checks slot."""
    comp = flatten_component_tree(
        TextField(
            id="zip",
            label="ZIP",
            checks=[
                CheckRule(
                    condition=Regex(
                        value=DataBinding(path="/user/zip"), pattern="^[0-9]{5}$"
                    ),
                    message="ZIP code must be 5 digits",
                )
            ],
        )
    )[0]
    assert comp["checks"] == [{
        "condition": {
            "call": "regex",
            "args": {"value": {"path": "/user/zip"}, "pattern": "^[0-9]{5}$"},
        },
        "message": "ZIP code must be 5 digits",
    }]


def test_check_condition_accepts_any_dynamic_boolean():
    """Verifies CheckRule.condition accepts bool literals, DataBindings, and FunctionCalls."""
    dump = lambda r: r.model_dump(by_alias=True, exclude_none=True)

    assert dump(CheckRule(condition=True, message="m"))["condition"] is True
    assert dump(CheckRule(condition=DataBinding(path="/agreed"), message="m"))[
        "condition"
    ] == {"path": "/agreed"}
    assert dump(CheckRule(condition=Required(value="x"), message="m"))["condition"] == {
        "call": "required",
        "args": {"value": "x"},
    }


def test_shared_builder_models_extend_core_models():
    """Verifies shared builder models are core models (or typed subclasses of them) and do not emit unset defaults."""
    from a2ui.core.schema.v0_9 import (
        AccessibilityAttributes as CoreAccessibilityAttributes,
        ActionEvent as CoreActionEvent,
        CheckRule as CoreCheckRule,
        DataBinding as CoreDataBinding,
        FunctionCall as CoreFunctionCall,
    )

    assert issubclass(AccessibilityAttributes, CoreAccessibilityAttributes)
    assert issubclass(ActionEvent, CoreActionEvent)
    assert issubclass(CheckRule, CoreCheckRule)
    assert DataBinding is CoreDataBinding
    assert FunctionCall is CoreFunctionCall

    assert DataBinding(path="user/name").path == "user/name"
    assert DataBinding(path="/user/name").path == "/user/name"

    call = FunctionCall(call="validateEmail")
    assert call.return_type is None
    assert "return_type" not in call.model_fields_set
    assert call.model_dump(by_alias=True, exclude_none=True) == {
        "call": "validateEmail"
    }

    typed = FunctionCall(call="itemCount", returnType="number")
    assert typed.model_dump(by_alias=True, exclude_none=True) == {
        "call": "itemCount",
        "returnType": "number",
    }

    assert (
        CheckRule(condition=FunctionCall(call="isValid"), message="Invalid.").message
        == "Invalid."
    )
    assert (
        CheckRule(
            condition=DataBinding(path="/form/agreed"), message="Required."
        ).message
        == "Required."
    )


def test_locally_defined_models_still_serialize_as_core_models():
    """Verifies locally defined Action and DynamicChildList serialize into valid core wire schemas."""
    from pydantic import TypeAdapter

    from a2ui.core.schema.v0_9 import (
        Action as CoreAction,
        ActionEventWrapper,
        ActionFunctionCallWrapper,
        TemplateChildList,
    )

    action_adapter = TypeAdapter(CoreAction)

    event_form = Action(event=ActionEvent(name="save")).model_dump(
        by_alias=True, exclude_none=True
    )
    assert event_form == {"event": {"name": "save"}}
    assert isinstance(action_adapter.validate_python(event_form), ActionEventWrapper)

    call_form = Action(function_call=FunctionCall(call="closeModal")).model_dump(
        by_alias=True, exclude_none=True
    )
    assert call_form == {"functionCall": {"call": "closeModal"}}
    assert isinstance(
        action_adapter.validate_python(call_form), ActionFunctionCallWrapper
    )

    for degenerate in (
        {},
        {"event": {"name": "s"}, "functionCall": {"call": "c"}},
    ):
        with pytest.raises(ValidationError):
            action_adapter.validate_python(degenerate)
    for degenerate_kwargs in (
        {},
        {"event": ActionEvent(name="s"), "function_call": FunctionCall(call="c")},
    ):
        with pytest.raises(ValidationError):
            Action(**degenerate_kwargs)

    tree = Column(
        id="list",
        children=DynamicChildList(
            path="/feed/posts",
            template=Text(id="row", text=DataBinding(path="title")),
        ),
    )
    flattened = flatten_component_tree(tree)
    column = next(c for c in flattened if c["component"] == "Column")
    TemplateChildList.model_validate(column["children"])


def test_bare_model_dump_keeps_children_nested():
    """Verifies a builder tree stays inspectable outside a flatten pass."""
    tree = Card(id="c", child=Text(id="t", text="Hi"))
    dumped = tree.model_dump(by_alias=True, exclude_none=True)
    assert dumped["child"] == {
        "component": "Text",
        "id": "t",
        "text": "Hi",
    }


def test_v09_generated_builders_omit_unauthored_defaults_and_preserve_schema_metadata():
    """v0.9 builders omit unauthored defaults (including falsy/aliased ones), emit explicit values, and retain JSON Schema defaults."""
    from a2ui.builder.v0_9 import (
        ChoicePicker,
        ChoicePickerOption,
        DateTimeInput,
        Slider,
    )

    assert Text(text="Hi").variant is None
    assert "variant" not in flatten_component_tree(Text(id="t", text="Hi"))[0]
    assert Text.model_json_schema()["properties"]["variant"]["default"] == "body"
    # Explicit value equal to schema default is preserved on the wire.
    assert flatten_component_tree(Text(id="t", text="Hi", variant="body")) == [
        {"component": "Text", "id": "t", "text": "Hi", "variant": "body"}
    ]
    # Explicit falsy empty string is preserved on the wire.
    assert flatten_component_tree(Text(id="empty", text=""))[0]["text"] == ""

    # Falsy defaults stay None when unauthored, serialize when explicit, and persist in JSON schema.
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
    dt_unset_flat = flatten_component_tree(dt)[0]
    assert "enableDate" not in dt_unset_flat
    assert "enableTime" not in dt_unset_flat
    dt_explicit_flat = flatten_component_tree(
        DateTimeInput(id="dt", value="2026-01-01", enable_date=False, enable_time=False)
    )[0]
    assert dt_explicit_flat["enableDate"] is False
    assert dt_explicit_flat["enableTime"] is False
    dt_props = DateTimeInput.model_json_schema()["properties"]
    assert dt_props["enableDate"]["default"] is False
    assert dt_props["enableTime"]["default"] is False

    # Core envelope fields with documented defaults omit unset values and emit explicit False.
    cs_unset = CreateSurface(surface_id="s1", catalog_id="c1")
    assert cs_unset.send_data_model is None
    assert "sendDataModel" not in cs_unset.model_dump(by_alias=True, exclude_none=True)
    cs_false = CreateSurface(surface_id="s1", catalog_id="c1", send_data_model=False)
    assert cs_false.model_dump(by_alias=True, exclude_none=True)["sendDataModel"] is (
        False
    )


# =============================================================================
# Trees and envelopes
# =============================================================================


def test_component_tree_methods():
    """Verifies ComponentTree flatten and JSON serialization."""
    card = Card(child=Text(text="Tree Test"))
    tree = ComponentTree(root=card, surface_id="s1")
    assert tree.surface_id == "s1"
    assert len(tree.flatten()) == 2
    assert tree.to_json() is not None


def test_message_envelope_packaging_with_flattened_tree():
    """Verifies packaging flattened builder trees directly into core message envelopes."""
    root_col = Column(children=[Text(text="Status")])
    components = root_col.flatten()

    create_msg = CreateSurfaceMessage(
        create_surface=CreateSurface(
            surface_id="my-surface",
            catalog_id="org.a2ui.basic",
        )
    )
    update_msg = UpdateComponentsMessage(
        update_components=UpdateComponents(
            surface_id="my-surface",
            components=components,
        )
    )

    create_dump = create_msg.model_dump(by_alias=True, exclude_none=True)
    update_dump = update_msg.model_dump(by_alias=True, exclude_none=True)

    assert create_dump["createSurface"]["surfaceId"] == "my-surface"
    assert create_dump["createSurface"]["catalogId"] == "org.a2ui.basic"
    assert update_dump["updateComponents"]["surfaceId"] == "my-surface"
    assert len(update_dump["updateComponents"]["components"]) == 2
    assert create_dump["version"] in ("v0.9", "v0.9.1")
    assert update_dump["version"] in ("v0.9", "v0.9.1")


def test_dynamic_types_reject_coerced_primitives():
    """Verifies Dynamic* types enforce strict primitives without implicit coercion."""

    class DummyModel(BaseModel):
        s: DynamicString
        n: DynamicNumber
        b: DynamicBoolean

    # Valid strictly typed literals
    valid = DummyModel(s="valid_str", n=42, b=True)
    assert valid.s == "valid_str"
    assert valid.n == 42
    assert valid.b is True

    valid_float = DummyModel(s="valid_str", n=3.14, b=False)
    assert valid_float.n == 3.14

    # String passed to DynamicNumber must be rejected (no string-to-number coercion)
    with pytest.raises(ValidationError):
        DummyModel(s="ok", n="100", b=True)  # type: ignore[arg-type]

    # String passed to DynamicBoolean must be rejected (no string-to-bool coercion)
    with pytest.raises(ValidationError):
        DummyModel(s="ok", n=1, b="true")  # type: ignore[arg-type]

    # Integer passed to DynamicBoolean must be rejected (no int-to-bool coercion)
    with pytest.raises(ValidationError):
        DummyModel(s="ok", n=1, b=1)  # type: ignore[arg-type]


def test_open_enum_context_naming():
    """Verifies OPEN_ENUM_CONTEXT accepts unknown enum values."""
    # Authoring rejects invalid variant
    with pytest.raises(ValidationError):
        Text(text="Hi", variant="future_variant")  # type: ignore[arg-type]

    # OPEN_ENUM_CONTEXT allows future variant during parsing
    parsed = Text.model_validate(
        {"component": "Text", "text": "Hi", "variant": "future_variant"},
        context=OPEN_ENUM_CONTEXT,
    )
    assert parsed.variant == "future_variant"


# =============================================================================
# Item models and function calls
# =============================================================================


def test_tab_item_and_choice_option_models():
    """Verifies typed item models resolve nested children through the Child serializer."""
    from a2ui.builder.v0_9 import (
        ChoicePickerOption,
        ChoicePicker,
        TabItem,
        Tabs,
    )

    tabs_comp = Tabs(
        id="my_tabs",
        tabs=[
            TabItem(title="Tab 1", child=Text(id="tab1_txt", text="First Tab Content")),
            TabItem(
                title="Tab 2",
                child=Button(
                    id="tab2_btn",
                    child=Text(text="Click"),
                    action=Action(event=ActionEvent(name="click")),
                ),
            ),
        ],
    )
    comps = flatten_component_tree(tabs_comp)
    assert len(comps) == 4
    tabs_wire = next(c for c in comps if c["id"] == "my_tabs")
    assert tabs_wire["tabs"][0]["child"] == "my_tabs__tab1_txt"
    assert tabs_wire["tabs"][0]["title"] == "Tab 1"
    assert tabs_wire["tabs"][1]["child"] == "my_tabs__tab2_btn"

    picker = ChoicePicker(
        id="my_picker",
        value=["opt1"],
        options=[
            ChoicePickerOption(label="Option 1", value="opt1"),
            ChoicePickerOption(label="Option 2", value="opt2"),
        ],
    )
    picker_comps = flatten_component_tree(picker)
    assert len(picker_comps) == 1
    assert picker_comps[0]["options"][0] == {"label": "Option 1", "value": "opt1"}
    assert picker_comps[0]["options"][1] == {"label": "Option 2", "value": "opt2"}


def test_typed_function_call_classes():
    """Verifies typed FunctionCall classes carry their call name and args."""
    fn_obj = OpenUrl(url="https://example.com")
    assert isinstance(fn_obj, FunctionCall)
    assert isinstance(fn_obj, OpenUrl)
    assert fn_obj.call == "openUrl"
    assert fn_obj.args == {"url": "https://example.com"}
    assert fn_obj.model_dump(by_alias=True, exclude_none=True) == {
        "call": "openUrl",
        "args": {"url": "https://example.com"},
    }


# =============================================================================
# Static typing
# =============================================================================


def test_static_typechecker_compiler_rejections():
    """Verifies that a static type checker halts on invalid builder syntax."""
    try:
        import mypy.api
    except ImportError:
        pytest.skip("mypy is not installed in the environment")

    preamble = "from a2ui.builder.v0_9 import Action, ActionEvent, Button, Text\n"

    valid_code = (
        'b = Button(child=Text(text="Hi"),'
        ' action=Action(event=ActionEvent(name="click")))'
    )
    ok_report, _, ok_status = mypy.api.run(["-c", preamble + valid_code])
    assert ok_status == 0, f"{valid_code}\n{ok_report}"

    cases = [
        (
            (
                'b = Button(child=Text(text="Hi"),'
                ' action=Action(event=ActionEvent(name="click")),'
                ' variant="invalid_variant")'
            ),
            'Argument "variant" to "Button" has incompatible type',
        ),
        (
            (
                'b = Button(child=Text(text="Hi"),'
                ' action=Action(event=ActionEvent(name="click")), lable="Save")'
            ),
            'Unexpected keyword argument "lable" for "Button"',
        ),
        (
            (
                'b = Button(child="not_a_component",'
                ' action=Action(event=ActionEvent(name="click")))'
            ),
            'Argument "child" to "Button" has incompatible type',
        ),
    ]

    for code, expected in cases:
        report, _, exit_status = mypy.api.run(["-c", preamble + code])
        assert exit_status != 0, code
        assert expected in report, f"{code}\n{report}"


def test_accessibility_attributes_match_the_v0_9_1_schema():
    """Verifies shared AccessibilityAttributes supports v0.9.1 fields and omits unset v1.0 fields."""
    import json
    import pathlib

    from a2ui.core.schema.v0_9 import (
        AccessibilityAttributes as CoreAccessibilityAttributes,
    )

    assert issubclass(AccessibilityAttributes, CoreAccessibilityAttributes)

    repo_root = next(
        p
        for p in pathlib.Path(__file__).resolve().parents
        if (p / "specification").is_dir()
    )
    schema_path = repo_root / "specification/v0_9_1/json/common_types.json"
    schema = json.loads(schema_path.read_text())

    versioned = set(schema["$defs"]["AccessibilityAttributes"]["properties"])
    actual = set(AccessibilityAttributes.model_fields)

    assert versioned <= actual, f"missing from the model: {sorted(versioned - actual)}"
    assert (
        actual - versioned == set()
    ), f"unexpected extra fields: {sorted(actual - versioned)}"

    dumped = AccessibilityAttributes(label="Save").model_dump(
        by_alias=True, exclude_none=True
    )
    assert dumped == {"label": "Save"}

    call = FunctionCall(call="localizedLabel", args={"key": "save"})
    attr = AccessibilityAttributes(label=call)
    assert attr.label.call == call.call
    assert attr.label.args == call.args
    # DynamicString infers the return type on validation, but an inferred value
    # is not written to the wire.
    assert attr.label.return_type == "string"
    assert attr.model_dump(by_alias=True, exclude_none=True)["label"] == {
        "call": "localizedLabel",
        "args": {"key": "save"},
    }


def test_multi_root_flattening_and_collision_avoidance():
    """Multi-root sequences with root_id=None get distinct scopes and avoid reserved, explicit, and ComponentRef IDs."""
    from a2ui.core import A2uiValidationError

    # 1. Anonymous roots get distinct root_0/root_1 scopes and deduplicate shared DAG children.
    shared = Text(text="Shared")
    multi = flatten_component_tree([Card(child=shared), Card(child=shared)])
    ids = [c["id"] for c in multi]
    assert len(ids) == len(set(ids)) == 3
    assert "root_0" in ids and "root_1" in ids

    # 2. Synthesized anonymous root IDs skip reserved_ids, explicit sibling IDs, and ComponentRef IDs.
    with_reserved = flatten_component_tree(
        [Text(text="A"), Text(text="B")],
        reserved_ids={"root_0"},
    )
    assert [c["id"] for c in with_reserved] == ["root_1", "root_2"]

    with_explicit_clash = flatten_component_tree(
        [Text(id="root_1", text="A"), Text(text="B")]
    )
    assert [c["id"] for c in with_explicit_clash] == ["root_1", "root_2"]

    with_ref_clash = flatten_component_tree([
        Card(child=ComponentRef(id="root_1")),
        Card(child=Text(text="B")),
    ])
    ref_ids = [c["id"] for c in with_ref_clash]
    assert "root_1" not in ref_ids
    assert len(ref_ids) == len(set(ref_ids)) == 3

    # 2b. A nested ComponentRef (or child explicit ID) that matches a tentative
    # root_<n> scope shifts that root before Pass 1, so auto-allocated and
    # explicit siblings never collide under a stale scope.
    shifted = flatten_component_tree([
        Card(child=ComponentRef(id="root_1")),
        Column(children=[Text(text="auto"), Text(id="text_1", text="explicit")]),
    ])
    shifted_ids = [c["id"] for c in shifted]
    assert len(shifted_ids) == len(set(shifted_ids))
    assert "root_1" not in shifted_ids
    assert "root_2__text_1" in shifted_ids
    assert "root_2__text_2" in shifted_ids

    child_id_matches_scope = flatten_component_tree([
        Card(child=Text(id="root_1", text="A")),
        Column(children=[Text(text="auto"), Text(id="text_1", text="explicit")]),
    ])
    child_ids = [c["id"] for c in child_id_matches_scope]
    assert child_ids == [
        "root_0__root_1",
        "root_0",
        "root_1__text_2",
        "root_1__text_1",
        "root_1",
    ]

    # Reserved IDs are checked against the final (shifted) scope, not a stale one.
    final_scope = flatten_component_tree(
        [Card(child=ComponentRef(id="root_1")), Card(child=Text(id="x", text="B"))],
        reserved_ids={"root_1__x"},
    )
    assert "root_2__x" in [c["id"] for c in final_scope]

    # 3. Duplicate explicit IDs and collisions with reserved_ids/ComponentRef raise A2uiValidationError.
    with pytest.raises(A2uiValidationError, match="Duplicate explicit component id"):
        flatten_component_tree(
            Column(children=[Text(id="dup", text="A"), Text(id="dup", text="B")])
        )
    with pytest.raises(A2uiValidationError, match="Duplicate explicit component id"):
        flatten_component_tree([Text(id="dup", text="A"), Text(id="dup", text="B")])
    with pytest.raises(A2uiValidationError, match="collides with a reserved"):
        flatten_component_tree(Text(id="taken", text="A"), reserved_ids={"taken"})
    with pytest.raises(A2uiValidationError, match="collides with a reserved"):
        flatten_component_tree(
            Column(
                id="box",
                children=[ComponentRef(id="box__x"), Text(id="x", text="A")],
            )
        )
    with pytest.raises(A2uiValidationError, match="Duplicate explicit component id"):
        flatten_component_tree(
            Card(id="same", child=Text(id="same", text="A")),
            preserve_ids=True,
        )

    # 3b. IdAllocator distinguishes external collisions from duplicate explicit IDs.
    allocator = IdAllocator("s", external_ids={"s__ext"})
    with pytest.raises(A2uiValidationError, match="collides with a reserved"):
        allocator.allocate("Text", preferred_id="ext")
    assert allocator.allocate("Text", preferred_id="mine") == "s__mine"
    with pytest.raises(A2uiValidationError, match="Duplicate explicit component id"):
        allocator.allocate("Text", preferred_id="mine")

    # 4. ComponentRef and reserved_ids reserve IDs in Pass 1 so auto-allocated children avoid them.
    comps_with_ref = flatten_component_tree(
        Column(
            id="box",
            children=[ComponentRef(id="box__text_1"), Text(text="Fresh")],
        )
    )
    emitted_ids = [c["id"] for c in comps_with_ref]
    assert "box__text_1" not in emitted_ids
    assert "box__text_2" in emitted_ids

    comps_reserved = flatten_component_tree(
        Card(id="m1", child=Text(text="Inner")),
        reserved_ids={"m1__text_1"},
    )
    assert [c["id"] for c in comps_reserved] == ["m1__text_2", "m1"]

    # 5. Root with explicit id matching auto-allocated stem does not spuriously burn _1.
    no_burn = flatten_component_tree(
        Card(id="text_1", child=Text(text="auto")), root_id="m1"
    )
    assert [c["id"] for c in no_burn] == ["m1__text_1", "m1"]


def test_component_tree_roundtrip_and_dag_order_independence():
    """ComponentTree preserves explicit IDs verbatim, handles empty trees, and deduplicates shared nodes in any order."""
    from a2ui.builder.v0_9 import basic as v0_9_basic

    shared_leaf = Text(id="leaf_shared", text="Shared")
    tree = ComponentTree(
        root=Card(id="root", child=Column(id="root__col", children=[shared_leaf])),
        dangling_components=[
            Card(id="orphan_card", child=shared_leaf),
            Text(text="Anon orphan"),
        ],
        surface_id="s1",
        catalog_id=v0_9_basic.CATALOG_ID,
    )
    assert tree.catalog_id == v0_9_basic.CATALOG_ID
    tree_flat = tree.flatten()
    tree_ids = [c["id"] for c in tree_flat]
    assert "root__col" in tree_ids
    assert "root__root__col" not in tree_ids
    assert tree_ids.count("leaf_shared") == 1
    assert "orphan_card" in tree_ids
    assert len(tree_ids) == len(set(tree_ids)) == 5

    # Shared DAG node appearing as both a child and a later root entry deduplicates cleanly in either order.
    leaf = Text(id="leaf", text="Hi")
    card_first = ComponentTree(
        root=Card(id="r", child=leaf), dangling_components=[leaf]
    ).flatten()
    leaf_first = flatten_component_tree(
        [leaf, Card(id="r", child=leaf)], preserve_ids=True
    )
    assert [c["id"] for c in card_first] == ["leaf", "r"]
    assert [c["id"] for c in leaf_first] == ["leaf", "r"]

    # Empty ComponentTree and dangling-only ComponentTree.
    assert ComponentTree(root=None).flatten() == []
    dangling_only = ComponentTree(
        root=None,
        dangling_components=[Text(id="a", text="A"), Text(id="b", text="B")],
    )
    assert [c["id"] for c in dangling_only.flatten()] == ["a", "b"]


def test_required_nullable_serialization_and_v09_basic_catalog_parity():
    """Required nullable None serializes as JSON null while respecting exclude/include/exclude_unset, and basic catalog matches schema."""
    from typing import Literal, Optional

    from pydantic import Field

    import a2ui.builder.v0_9 as builder_v0_9
    from a2ui.builder.v0_9 import (
        CheckBox,
        ComponentBuilderNode,
        FormatString,
        Icon,
        Slider,
        Tabs,
        basic as v0_9_basic,
    )
    from a2ui.builder.v1_0 import Text as TextV1_0

    class NullableWidget(ComponentBuilderNode):
        component: Literal["NullableWidget"] = "NullableWidget"
        note: Optional[str]
        secret: Optional[str] = Field(exclude=True)
        optional_hint: Optional[str] = None

    widget = NullableWidget(id="nw1", note=None, secret=None)
    flat_nullable = flatten_component_tree(widget)
    assert flat_nullable == [{"component": "NullableWidget", "id": "nw1", "note": None}]
    assert "note" not in widget.model_dump(exclude_none=True, exclude={"note"})
    assert widget.model_dump(exclude_none=True, include={"component"}) == {
        "component": "NullableWidget"
    }
    unset_widget = NullableWidget.model_construct(
        _fields_set={"component"}, component="NullableWidget", note=None
    )
    assert "note" not in unset_widget.model_dump(exclude_none=True, exclude_unset=True)
    assert "note" in NullableWidget.model_json_schema(mode="serialization").get(
        "properties", {}
    )
    assert "text" in TextV1_0.model_json_schema(mode="serialization").get(
        "properties", {}
    )

    with pytest.raises(ValidationError):
        Text(text=123)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=True)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckBox(label="ok", value=1)  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Tabs(tabs=[])
    with pytest.raises(ValidationError):
        Icon(name=FormatString(value="star"))  # type: ignore[arg-type]

    assert v0_9_basic.CATALOG_ID.endswith("catalog.json")
    assert v0_9_basic.CATALOG_COMPONENTS["Text"] is Text
    assert "DynamicString" in builder_v0_9.__all__
    assert "OPEN_ENUM_CONTEXT" in v0_9_basic.__all__


def test_v09_return_typed_function_calls_runtime_and_mypy():
    """Verifies return-typed FunctionCall enforcement at runtime and under mypy --strict for v0.9."""
    import a2ui.builder.v0_9 as builder_v0_9
    from a2ui.builder.v0_9 import (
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
        VoidFunctionCall,
    )
    from a2ui.core.schema import v0_9 as schema_v0_9

    assert issubclass(FormatString, StringFunctionCall)
    assert issubclass(FormatString, FunctionCall)
    assert issubclass(OpenUrl, VoidFunctionCall)
    assert issubclass(OpenUrl, FunctionCall)
    assert issubclass(Required, BooleanFunctionCall)
    assert issubclass(And, BooleanFunctionCall)
    assert not hasattr(builder_v0_9, "ValidationResultFunctionCall")

    # Valid placements (including AccessibilityAttributes, ActionEvent, ObjectFunctionCall, core coercion)
    fmt_text = Text(text=FormatString(value="Hi"))
    assert fmt_text.text == FormatString(value="Hi")
    flat = flatten_component_tree(fmt_text)
    assert flat[0]["text"] == {"call": "formatString", "args": {"value": "Hi"}}
    assert "_declared_return_type" not in flat[0]["text"]
    assert "returnType" not in flat[0]["text"]

    inferred_text = Text(text=FunctionCall(call="customStr"))
    assert isinstance(inferred_text.text, FunctionCall)
    assert inferred_text.text.return_type == "string"
    assert flatten_component_tree(inferred_text)[0]["text"] == {"call": "customStr"}
    assert Text(text=AnyFunctionCall(call="dyn")).text is not None
    assert Action(function_call=OpenUrl(url="https://example.com")) is not None
    assert CheckRule(condition=Required(value="x"), message="req") is not None
    assert (
        CheckRule(condition=And(values=[Required(value="x")]), message="req")
        is not None
    )
    assert Slider(max=10, value=NumberFunctionCall(call="score")) is not None
    assert (
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=ArrayFunctionCall(call="selected"),
        )
        is not None
    )
    assert AccessibilityAttributes(label=FormatString(value="Submit")) is not None
    assert (
        ActionEvent(
            name="submit",
            context={
                "s": FormatString(value="ok"),
                "o": ObjectFunctionCall(call="meta"),
                "a": AnyFunctionCall(call="dyn"),
            },
        )
        is not None
    )
    assert FormatDate(value=FormatString(value="2026-01-01"), format="yyyy") is not None
    # Core schema instances coerce cleanly into builder models
    assert (
        Text(
            text="hi", accessibility=schema_v0_9.AccessibilityAttributes(label="Title")
        )
        is not None
    )
    assert (
        TextField(
            label="Email",
            checks=[schema_v0_9.CheckRule(condition=True, message="ok")],
        )
        is not None
    )

    # Invalid return-type placements rejected at runtime (components, CheckRule, A11y, ActionEvent, nested fn args)
    with pytest.raises(ValidationError):
        Text(text=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=FormatString(value="5"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        Slider(max=10, value=And(values=[True]))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckBox(label="ok", value=FormatString(value="true"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ChoicePicker(
            options=[ChoicePickerOption(label="A", value="a")],
            value=FormatString(value="a"),  # type: ignore[arg-type]
        )
    with pytest.raises(ValidationError):
        CheckRule(condition=OpenUrl(url="https://example.com"), message="bad")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        CheckRule(condition=FormatString(value="bad"), message="bad")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        AccessibilityAttributes(label=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        ActionEvent(
            name="submit",
            context={"bad": OpenUrl(url="https://example.com")},  # type: ignore[dict-item]
        )
    with pytest.raises(ValidationError):
        ActionEvent(
            name="x",
            context={"k": FunctionCall(call="f", returnType="void")},
        )
    with pytest.raises(ValidationError):
        TextField(
            label="Email",
            checks=[
                schema_v0_9.CheckRule(
                    condition=OpenUrl(url="https://example.com"), message="m"
                )
            ],
        )
    with pytest.raises(ValidationError):
        FormatDate(value=OpenUrl(url="https://example.com"), format="yyyy")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        FormatString(value=OpenUrl(url="https://example.com"))  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        And(values=[FormatString(value="hi")])  # type: ignore[list-item]
    with pytest.raises(ValidationError):
        Text(text=FunctionCall(call="itemCount", returnType="number"))
    # Explicit returnType="any" violates v0.9 DynamicString JSON Schema const:"string"
    with pytest.raises(ValidationError):
        Text(text=FunctionCall(call="dyn", returnType="any"))
    with pytest.raises(ValidationError):
        Text(text=AnyFunctionCall(call="dyn", returnType="any"))
    with pytest.raises(ValidationError):
        Text.model_validate({
            "component": "Text",
            "text": {"call": "itemCount", "returnType": "number"},
        })

    # Static type-checker verification under --strict
    try:
        import mypy.api
    except ImportError:
        pytest.skip("mypy is not installed in the environment")

    preamble = (
        "from a2ui.builder.v0_9 import (\n"
        "    AccessibilityAttributes, Action, ActionEvent, And, AnyFunctionCall,\n"
        "    BooleanFunctionCall, CheckBox, CheckRule, ChoicePicker,\n"
        "    ChoicePickerOption, FormatDate, FormatString, FunctionCall,\n"
        "    ObjectFunctionCall, OpenUrl, Required, Slider, Text,\n"
        ")\n"
    )
    valid_snippet = (
        'fc = FunctionCall(call="custom")\n'
        "def accept_any(fn: FunctionCall) -> None: ...\n"
        "accept_any(fc)\n"
        'Text(text=FormatString(value="Hi"))\n'
        "Text(text=fc)\n"
        'Text(text=AnyFunctionCall(call="dyn"))\n'
        'Action(function_call=OpenUrl(url="https://example.com"))\n'
        'CheckRule(condition=Required(value="x"), message="m")\n'
        'CheckRule(condition=And(values=[Required(value="x")]), message="m")\n'
        'AccessibilityAttributes(label=FormatString(value="Submit"))\n'
        'ActionEvent(name="x", context={"o": ObjectFunctionCall(call="m")})\n'
        'FormatDate(value=FormatString(value="2026-01-01"), format="yyyy")\n'
    )
    ok_report, _, ok_status = mypy.api.run(["--strict", "-c", preamble + valid_snippet])
    assert ok_status == 0, ok_report

    invalid_cases = [
        'Text(text=OpenUrl(url="https://example.com"))',
        'Slider(max=10, value=FormatString(value="5"))',
        "Slider(max=10, value=And(values=[True]))",
        'CheckBox(label="ok", value=FormatString(value="true"))',
        (
            'ChoicePicker(options=[ChoicePickerOption(label="A", value="a")],'
            ' value=FormatString(value="a"))'
        ),
        'CheckRule(condition=OpenUrl(url="https://example.com"), message="m")',
        'CheckRule(condition=FormatString(value="hi"), message="m")',
        'AccessibilityAttributes(label=OpenUrl(url="https://example.com"))',
        'ActionEvent(name="x", context={"k": OpenUrl(url="https://example.com")})',
        'FormatDate(value=OpenUrl(url="https://example.com"), format="yyyy")',
    ]
    for code in invalid_cases:
        report, _, status = mypy.api.run(["--strict", "-c", preamble + code])
        assert status != 0 and (
            "[arg-type]" in report or "[dict-item]" in report
        ), f"Expected mypy [arg-type]/[dict-item] rejection for: {code}\n{report}"
