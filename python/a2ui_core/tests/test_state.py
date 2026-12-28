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

import sys
from typing import Any

import pytest

from a2ui.core.state import (
    ComponentModel,
    DataModel,
    EventSource,
    Signal,
    SurfaceComponentsModel,
    SurfaceModel,
    SurfaceGroupModel,
    validate_recursion_and_paths,
)
from a2ui.core.exceptions import (
    A2uiCatalogError,
    A2uiDataError,
    A2uiRecursionError,
    A2uiStateError,
    A2uiValidationError,
)
from a2ui.core.basic_catalog import BasicCatalog

dummy_catalog = BasicCatalog("0.9")


def test_component_model_lifecycle():
    events: list[ComponentModel] = []
    comp = ComponentModel("c1", "Button", dummy_catalog, {"label": "Click"})

    comp.on_updated.subscribe(lambda c: events.append(c))

    assert comp.properties == {"label": "Click"}
    assert comp.component_tree == {
        "id": "c1",
        "component": "Button",
        "label": "Click",
    }

    comp.properties = {"label": "Submit", "disabled": True}
    assert len(events) == 1
    assert events[0].properties == {"label": "Submit", "disabled": True}

    comp.dispose()


def test_component_model_get_child_references():
    comp = ComponentModel(
        "c1",
        "Container",
        dummy_catalog,
        {
            "singleChild": "child1",
            "childrenList": ["child2", "child3"],
            "nestedObj": {"componentId": "child4"},
            "tabs": [{"child": "tab1"}, {"child": "tab2"}],
        },
    )

    refs = list(comp.get_child_references())
    ref_ids = [r[0] for r in refs]

    assert "child1" in ref_ids
    assert "child2" in ref_ids
    assert "child3" in ref_ids
    assert "child4" in ref_ids
    assert "tab1" in ref_ids
    assert "tab2" in ref_ids


def test_component_model_get_child_references_with_typed_references():
    from a2ui.core.schema.common_types import (
        SingleReference,
        TemplateChildList,
        ComponentId,
    )

    comp = ComponentModel(
        "c1",
        "CustomLayout",
        dummy_catalog,
        {
            "customSlot": SingleReference("slot1"),
            "items": TemplateChildList(
                componentId=ComponentId("template1"), path="/items"
            ),
        },
    )

    refs = list(comp.get_child_references())
    ref_ids = [r[0] for r in refs]

    assert "slot1" in ref_ids
    assert "template1" in ref_ids


def test_component_model_get_child_references_with_custom_schema():
    from a2ui.core.catalog import Catalog, ComponentApi

    custom_cat = Catalog(
        catalog_id="https://a2ui.org/custom-slots",
        protocol_version="1.0",
        components=[
            ComponentApi(
                name="SplitPane",
                schema={
                    "type": "object",
                    "properties": {
                        "leftPane": {"$ref": "common_types.json#/$defs/ComponentId"},
                        "rightPane": {"$ref": "common_types.json#/$defs/ComponentId"},
                        "title": {"type": "string"},
                    },
                },
            )
        ],
        functions=[],
    )

    comp = ComponentModel(
        "p1",
        "SplitPane",
        custom_cat,
        {
            "leftPane": "side_nav",
            "rightPane": "main_content",
            "title": "My Split View",
        },
    )

    refs = list(comp.get_child_references())
    ref_ids = [r[0] for r in refs]

    assert "side_nav" in ref_ids
    assert "main_content" in ref_ids
    assert "My Split View" not in ref_ids


def test_surface_components_model_duplicate_reject():
    scm = SurfaceComponentsModel()
    c1 = ComponentModel("c1", "Text", dummy_catalog, {"text": "Hello"})
    scm.add_component(c1)

    assert scm.get("c1") == c1

    with pytest.raises(ValueError, match="already exists"):
        scm.add_component(ComponentModel("c1", "Image", dummy_catalog, {}))

    scm.remove_component("c1")
    assert scm.get("c1") is None
    scm.dispose()


def test_surface_model_action_and_error_dispatch():
    actions: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []

    surface = SurfaceModel("main", dummy_catalog)
    surface.on_action.subscribe(lambda act: actions.append(act))
    surface.on_error.subscribe(lambda err: errors.append(err))

    surface.dispatch_action({"name": "click", "context": {"x": 1}}, "btn1")
    assert len(actions) == 1
    assert actions[0]["name"] == "click"
    assert actions[0]["surfaceId"] == "main"
    assert actions[0]["sourceComponentId"] == "btn1"
    assert "catalogId" not in actions[0]

    # Explicit catalogId on the action payload is ignored; catalogId is derived
    # solely from the source component's catalog.
    surface.dispatch_action({"name": "submit", "catalogId": "custom_cat"}, "btn2")
    assert len(actions) == 2
    assert actions[1]["name"] == "submit"
    assert "catalogId" not in actions[1]

    surface.dispatch_action(
        {"event": {"name": "save", "catalogId": "another_cat"}}, "btn3"
    )
    assert len(actions) == 3
    assert actions[2]["name"] == "save"
    assert "catalogId" not in actions[2]

    # Action with non-dict event payload or missing name does not emit
    surface.dispatch_action({"event": "custom_string_event"}, "btn4")
    assert len(actions) == 3

    surface.dispatch_action({"name": ""}, "btn5")
    assert len(actions) == 3

    surface.dispatch_action("not_a_dict", "btn6")  # type: ignore[arg-type]
    assert len(actions) == 3

    # functionCall actions and unwrapped call actions must not emit on_action
    surface.dispatch_action(
        {"functionCall": {"call": "submitOrder", "args": {"id": 1}}}, "btn_fc"
    )
    assert len(actions) == 3

    surface.dispatch_action({"call": "submitOrder", "args": {"id": 1}}, "btn_call")
    assert len(actions) == 3

    # Context explicitly None normalizes to empty dict
    surface.dispatch_action({"name": "reset", "context": None}, "btn7")
    assert len(actions) == 4
    assert actions[3]["name"] == "reset"
    assert actions[3]["context"] == {}

    surface.dispatch_error({"code": "ERR_1", "message": "Failed"})
    assert len(errors) == 1
    assert errors[0]["code"] == "ERR_1"
    assert errors[0]["surfaceId"] == "main"

    surface.dispose()


def test_surface_model_dispatch_action_component_catalog_id():
    from a2ui.core import Catalog

    cat_a = Catalog(catalog_id="cat_a", protocol_version="1.0", components={})
    cat_b = Catalog(catalog_id="cat_b", protocol_version="1.0", components={})

    surface = SurfaceModel(
        "s1",
        default_catalog=cat_a,
        available_catalogs={"cat_b": cat_b},
        protocol_version="1.0",
    )
    surface.components_model.add_component(
        ComponentModel("default_btn", "Button", cat_a, {})
    )
    surface.components_model.add_component(
        ComponentModel("custom_btn", "Button", cat_b, {})
    )

    actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(actions.append)

    surface.dispatch_action({"event": {"name": "tap_default"}}, "default_btn")
    surface.dispatch_action({"event": {"name": "tap_custom"}}, "custom_btn")
    surface.dispatch_action(
        {
            "event": {
                "name": "tap_ignores_event_catalog_id",
                "catalogId": "override_cat",
            }
        },
        "custom_btn",
    )

    assert len(actions) == 3
    assert "catalogId" not in actions[0]
    assert actions[1]["catalogId"] == "cat_b"
    assert actions[2]["catalogId"] == "cat_b"

    # Defaultless v1.0 surface emits the source component's catalogId.
    defaultless = SurfaceModel(
        "s2",
        default_catalog=None,
        available_catalogs={"cat_b": cat_b},
        protocol_version="1.0",
    )
    defaultless.components_model.add_component(
        ComponentModel("b_btn", "Button", cat_b, {})
    )
    defaultless_actions: list[dict[str, Any]] = []
    defaultless.on_action.subscribe(defaultless_actions.append)

    defaultless.dispatch_action({"event": {"name": "tap_b"}}, "b_btn")
    assert len(defaultless_actions) == 1
    assert defaultless_actions[0]["catalogId"] == "cat_b"

    surface.dispose()
    defaultless.dispose()


def test_surface_group_model_unsubscription():
    group = SurfaceGroupModel()
    actions: list[dict[str, Any]] = []
    group.on_action.subscribe(lambda act: actions.append(act))

    s1 = SurfaceModel("s1", dummy_catalog)
    group.add_surface(s1)

    s1.dispatch_action({"name": "a1"}, "c1")
    assert len(actions) == 1

    group.delete_surface("s1")
    # Dispatching on deleted surface should no longer forward to group
    s1.dispatch_action({"name": "a2"}, "c1")
    assert len(actions) == 1

    group.dispose()


def test_event_source():
    source = EventSource()
    emitted = []

    sub = source.subscribe(lambda x: emitted.append(x))
    source.emit("first")
    assert emitted == ["first"]

    sub.unsubscribe()
    source.emit("second")
    assert emitted == ["first"]  # Unsubscribed, so no second entry


def test_component_model():
    comp = ComponentModel("comp_1", "Text", dummy_catalog, {"text": "Hello"})
    assert comp.id == "comp_1"
    assert comp.type == "Text"
    assert comp.properties == {"text": "Hello"}

    updated = []
    comp.on_updated.subscribe(lambda c: updated.append(c.properties["text"]))

    comp.properties = {"text": "World"}
    assert updated == ["World"]

    expected_tree = {"id": "comp_1", "component": "Text", "text": "World"}
    assert comp.component_tree == expected_tree


def test_component_tree_keeps_type_property_apart_from_component_type():
    chart = ComponentModel(
        "chart1", "Chart", dummy_catalog, {"type": "pie", "title": "Sales"}
    )
    assert chart.component_tree == {
        "id": "chart1",
        "component": "Chart",
        "type": "pie",
        "title": "Sales",
    }


def test_component_model_validate():
    comp = ComponentModel("c1", "Text", dummy_catalog, {"text": "Hello"})
    assert comp.validate() is None

    invalid_comp = ComponentModel("c2", "Text", dummy_catalog, {})
    with pytest.raises(A2uiValidationError) as exc_info:
        invalid_comp.validate()
    assert exc_info.value.details


def test_component_model_validate_keeps_component_type_over_component_property():
    comp = ComponentModel(
        "c1", "Text", dummy_catalog, {"text": "Hello", "component": "Bogus"}
    )
    assert comp.validate() is None


def test_validate_components_update_atomic():
    from a2ui.core.exceptions import A2uiValidationError
    from a2ui.core.validation import ValidationConfig

    scm = SurfaceComponentsModel()
    root_comp = ComponentModel("root", "Text", dummy_catalog, {"text": "Original Root"})
    scm.add_component(root_comp)

    invalid_comp = ComponentModel("root", "Text", dummy_catalog, {})

    with pytest.raises(A2uiValidationError):
        scm.validate_components_update(
            [invalid_comp], root_id="root", config=ValidationConfig()
        )

    assert scm.get("root").properties == {"text": "Original Root"}


def test_validate_components_update_aggregates_errors():
    from a2ui.core.exceptions import A2uiValidationError
    from a2ui.core.validation import ValidationConfig

    scm = SurfaceComponentsModel()
    comp1 = ComponentModel("c1", "Text", dummy_catalog, {})
    comp2 = ComponentModel("c2", "Text", dummy_catalog, {})

    with pytest.raises(A2uiValidationError) as exc_info:
        scm.validate_components_update(
            [comp1, comp2],
            root_id="c1",
            config=ValidationConfig(allow_orphan_components=True),
        )

    err = exc_info.value
    assert len(err.details) == 2


def test_surface_components_model():
    scm = SurfaceComponentsModel()
    comp = ComponentModel("comp_1", "Text", dummy_catalog, {"text": "Hello"})

    created = []
    scm.on_created.subscribe(lambda c: created.append(c.id))

    scm.add_component(comp)
    assert created == ["comp_1"]
    assert scm.get("comp_1") is comp

    deleted = []
    scm.on_deleted.subscribe(lambda cid: deleted.append(cid))
    scm.remove_component("comp_1")
    assert deleted == ["comp_1"]
    assert scm.get("comp_1") is None


# ==============================================================================
# DataModel & Signal Python-Specific Tests
# ==============================================================================


def test_signal_reactivity():
    sig = Signal(10)
    assert sig.value == 10
    assert repr(sig) == "Signal(10)"

    emitted = []
    sub = sig.subscribe(lambda val: emitted.append(val))
    # Initially calls listener with 10
    assert emitted == [10]

    sig.value = 20
    assert sig.value == 20
    assert emitted == [10, 20]

    # Assigning identical value should not re-emit
    sig.value = 20
    assert emitted == [10, 20]

    sub.unsubscribe()
    sig.value = 30
    assert emitted == [10, 20]


def test_data_model_set_fluent_chaining():
    dm = DataModel()
    res = dm.set("/a", 1).set("/b", 2).delete("/a")
    assert res is dm
    assert dm.get("/b") == 2
    assert dm.get("/a") is None


def test_data_model_has_path_forbidden_keys():
    dm = DataModel()
    for seg in ("__proto__", "constructor", "prototype"):
        with pytest.raises(A2uiDataError, match=f"Forbidden path segment '{seg}'"):
            dm.has_path(f"/{seg}")


def test_data_model_stores_defensive_copies():
    raw_dict = {"item": [1, 2, 3]}
    dm = DataModel(raw_dict)
    assert dm.get("/") == raw_dict
    assert dm.get("/") is not raw_dict

    obj = {"inner": "val"}
    dm.set("/obj", obj)
    assert dm.get("/obj") == obj
    assert dm.get("/obj") is not obj

    arr = [10, 20]
    dm.set("/arr", arr)
    assert dm.get("/arr") == arr
    assert dm.get("/arr") is not arr


@pytest.mark.parametrize(
    ("initial", "path"),
    [
        ({}, "/newArray/10001"),
        ({"user": None}, "/user/items/10001"),
        ({"items": ["a"]}, "/items/5/10001"),
        ({"map": {}}, "/map/10001/10002"),
    ],
)
def test_data_model_set_excessive_index_leaves_state_unchanged(
    initial: dict[str, Any], path: str
):
    model = DataModel(initial)
    notifications: list[Any] = []
    model.subscribe("/", notifications.append)

    with pytest.raises(A2uiDataError, match="exceeds maximum supported index"):
        model.set(path, "x")

    assert model.get("/") == initial
    assert notifications == []


def test_data_model_set_allows_large_numeric_key_on_existing_dict():
    model = DataModel({"map": {}})
    model.set("/map/10001", "x")
    assert model.get("/map/10001") == "x"


def _huge_numeric_segment() -> str:
    return "9" * (sys.get_int_max_str_digits() + 1)


@pytest.mark.parametrize(
    ("initial", "path_template"),
    [
        ({"items": ["a"]}, "/items/{huge}"),
        ({"items": []}, "/items/{huge}"),
        ({}, "/newArray/{huge}"),
        ({"items": ["a"]}, "/items/5/{huge}"),
    ],
)
def test_data_model_huge_numeric_index_raises_data_error_on_set(
    initial: dict[str, Any], path_template: str
) -> None:
    huge = _huge_numeric_segment()
    path = path_template.format(huge=huge)
    model = DataModel(initial)
    notifications: list[Any] = []
    model.subscribe("/", notifications.append)

    with pytest.raises(A2uiDataError, match="exceeds maximum supported index"):
        model.set(path, "x")

    assert model.get("/") == initial
    assert notifications == []


def test_data_model_huge_numeric_index_safe_on_read_delete_and_subscribe() -> None:
    huge = _huge_numeric_segment()

    empty_model = DataModel({"items": []})
    assert empty_model.get(f"/items/{huge}") is None
    assert empty_model.has_path(f"/items/{huge}") is False
    empty_model.delete(f"/items/{huge}")
    assert empty_model.get("/items") == []

    model = DataModel({"items": ["a"], "map": {}})
    assert model.get(f"/items/{huge}") is None
    assert model.has_path(f"/items/{huge}") is False
    assert model.get("/items/0\n") is None
    assert model.has_path("/items/0\n") is False
    with pytest.raises(A2uiDataError, match="non-numeric segment"):
        model.set("/items/0\n", "x")

    model.delete(f"/items/{huge}")
    model.set(f"/items/{huge}", None)
    assert model.get("/items") == ["a"]

    seen: list[Any] = []
    sub = model.subscribe(f"/items/{huge}", seen.append)
    assert sub.value is None
    # Mutate ancestor path so both old_values and _trigger_cascade evaluate the watched path.
    model.set("/items", ["a", "b"])
    assert seen == []
    sub.unsubscribe()

    model.set(f"/map/{huge}", "ok")
    assert model.has_path(f"/map/{huge}") is True
    assert model.get(f"/map/{huge}") == "ok"


def test_data_model_get_and_has_path_support_lists_larger_than_max_array_index() -> (
    None
):
    items = [None] * 10_002
    items[10_001] = "target"
    model = DataModel({"items": items})

    assert model.has_path("/items/10001") is True
    assert model.get("/items/10001") == "target"
    assert model.has_path("/items/10002") is False
    assert model.get("/items/10002") is None


def test_message_processor_update_data_model_huge_index_raises_data_error() -> None:
    from a2ui.core import MessageProcessor

    huge = _huge_numeric_segment()
    path = f"/items/{huge}"
    catalog = BasicCatalog("1.0")
    processor = MessageProcessor([catalog])
    processor.process_messages([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "catalogId": catalog.catalog_id},
        },
        {
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": "s1",
                "path": "/items",
                "value": ["a"],
            },
        },
    ])

    with pytest.raises(A2uiDataError, match="exceeds maximum supported index") as exc:
        processor.process_messages([{
            "version": "1.0",
            "updateDataModel": {
                "surfaceId": "s1",
                "path": path,
                "value": "x",
            },
        }])

    assert exc.value.surface_id == "s1"
    assert exc.value.path == path
    assert processor.model.get_surface("s1").data_model.get("/items") == ["a"]


def test_exception_hierarchy_normalization():
    from a2ui.core.exceptions import (
        A2uiError,
        A2uiValidationError,
        A2uiIntegrityError,
        A2uiRecursionError,
        RpcErrorCode,
    )

    assert issubclass(A2uiIntegrityError, A2uiValidationError)
    assert issubclass(A2uiRecursionError, A2uiValidationError)
    assert issubclass(A2uiValidationError, A2uiError)

    expected_codes = {
        "INVALID_FUNCTION_CALL",
        "EXECUTION_ERROR",
        "UNKNOWN_FUNCTION",
        "UNKNOWN_ERROR",
        "CANCELLED",
        "TIMEOUT",
        "DISPOSED",
        "NO_LISTENER",
        "DUPLICATE",
        "TOO_MANY_PENDING",
    }
    actual_codes = {member.value for member in RpcErrorCode}
    assert actual_codes == expected_codes


def test_package_root_and_resolution_exports():
    import a2ui.core
    import a2ui.core.resolution

    for name in a2ui.core.__all__:
        assert hasattr(a2ui.core, name), f"Missing export {name} in a2ui.core"

    for name in [
        "ResolvedBinding",
        "WritableBinding",
        "is_writable",
        "ComponentContext",
        "DataContext",
        "GenericBinder",
        "MissingDataBindingWarning",
    ]:
        assert hasattr(
            a2ui.core.resolution, name
        ), f"Missing export {name} in a2ui.core.resolution"

    # Verify ResolvedBinding and WritableBinding behavior
    rb = a2ui.core.resolution.ResolvedBinding("val")
    assert rb.value == "val"
    assert not a2ui.core.resolution.is_writable(rb)

    assigned = []
    wb = a2ui.core.resolution.WritableBinding(
        "val", lambda v: assigned.append(v), "/path"
    )
    assert wb.value == "val"
    assert wb.path == "/path"
    assert a2ui.core.resolution.is_writable(wb)
    wb.set("new_val")
    assert assigned == ["new_val"]

    # Verify __slots__ prevents arbitrary attributes
    with pytest.raises(AttributeError):
        rb.undeclared = True  # type: ignore[attr-defined]

    with pytest.raises(AttributeError):
        wb.undeclared = True  # type: ignore[attr-defined]


def test_resolved_binding_equality():
    """Verifies value-based equality for ResolvedBinding and WritableBinding."""
    from a2ui.core.resolution import ResolvedBinding, WritableBinding, is_writable

    rb1 = ResolvedBinding("hello")
    rb2 = ResolvedBinding("hello")
    rb3 = ResolvedBinding("world")

    assert rb1 == rb2
    assert rb1 != rb3
    assert rb1 != "hello"

    setter1 = lambda v: None
    setter2 = lambda v: None
    wb1 = WritableBinding("hello", setter1, "/path/1")
    wb2 = WritableBinding("hello", setter2, "/path/1")
    wb3 = WritableBinding("hello", setter1, "/path/2")
    wb4 = WritableBinding("world", setter1, "/path/1")

    # Writable bindings with same value and same path are equal regardless of setter closure
    assert wb1 == wb2
    assert wb1 != wb3
    assert wb1 != wb4
    assert wb1 != "hello"

    # ResolvedBinding and WritableBinding are not equal even with the same value
    assert rb1 != wb1
    assert wb1 != rb1

    # Generic type narrowing with is_writable
    int_rb: ResolvedBinding[int] = WritableBinding(42, lambda v: None, "/val")
    if is_writable(int_rb):
        # Type checker should recognize int_rb as WritableBinding[int]
        assert int_rb.value == 42
        assert int_rb.path == "/val"


def test_surface_model_initialization_and_catalogs():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", default_catalog=cat, root_id="custom_root")

    assert surface.root_id == "custom_root"
    assert surface.catalog is cat
    assert cat.id in surface.available_catalogs
    assert surface.available_catalogs[cat.id] is cat


def test_surface_model_resolve_catalog():
    default = BasicCatalog("1.0")
    other = BasicCatalog("0.9")
    surface = SurfaceModel(
        "s1", default_catalog=default, available_catalogs={other.id: other}
    )

    assert surface.resolve_catalog(None) is default
    assert surface.resolve_catalog(default.id) is default
    assert surface.resolve_catalog(other.id) is other
    with pytest.raises(A2uiCatalogError, match="Catalog not found: missing"):
        surface.resolve_catalog("missing")
    # An empty catalogId names a catalog too; it does not mean the default.
    with pytest.raises(A2uiCatalogError, match="^Catalog not found: $"):
        surface.resolve_catalog("")


def test_surface_model_resolve_catalog_without_default():
    cat = BasicCatalog("1.0")
    surface = SurfaceModel(
        "s1",
        default_catalog=None,
        available_catalogs={cat.id: cat},
        protocol_version="1.0",
    )

    assert surface.resolve_catalog(cat.id) is cat
    with pytest.raises(
        A2uiCatalogError,
        match=(
            "^Function call 'f' names no catalogId and surface s1 has no default"
            " catalogId.$"
        ),
    ):
        surface.resolve_catalog(None, subject="Function call 'f'")


def test_surface_model_add_catalog_validation():
    from a2ui.core.catalog import Catalog

    cat1 = Catalog(catalog_id="cat1", protocol_version="1.0", components=[])
    surface = SurfaceModel("s1", default_catalog=cat1, protocol_version="1.0")

    late = Catalog(catalog_id="late", protocol_version="1.0", components=[])
    surface.add_catalog(late)
    assert surface.available_catalogs["late"] is late

    # Re-adding the identical instance is a no-op.
    surface.add_catalog(late)
    surface.add_catalog(cat1)

    # A different instance with an existing ID is rejected.
    with pytest.raises(A2uiCatalogError, match="already has a different catalog"):
        surface.add_catalog(
            Catalog(catalog_id="cat1", protocol_version="1.0", components=[])
        )
    with pytest.raises(A2uiCatalogError, match="already has a different catalog"):
        surface.add_catalog(
            Catalog(catalog_id="late", protocol_version="1.0", components=[])
        )

    # An incompatible protocol version is rejected.
    with pytest.raises(A2uiCatalogError, match="Protocol version mismatch"):
        surface.add_catalog(
            Catalog(catalog_id="old_v09", protocol_version="0.9", components=[])
        )


def test_surface_model_dispatch_warning_and_error():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", default_catalog=cat)

    warnings_received: list[dict[str, Any]] = []
    surface.on_warning.subscribe(lambda w: warnings_received.append(w))
    surface.dispatch_warning({"code": "TEST_WARN", "message": "caution"})
    assert len(warnings_received) == 1
    assert warnings_received[0]["code"] == "TEST_WARN"
    assert warnings_received[0]["surfaceId"] == "s1"

    errors_received: list[dict[str, Any]] = []
    surface.on_error.subscribe(lambda e: errors_received.append(e))
    # Foreign surfaceId should be overwritten to surface.id
    surface.dispatch_error({"code": "ERR", "surfaceId": "other_surface"})
    assert len(errors_received) == 1
    assert errors_received[0]["surfaceId"] == "s1"

    # Non-dict error and warning payloads raise TypeError
    with pytest.raises(TypeError, match="Expected error payload to be a dict, got str"):
        surface.dispatch_error("not_a_dict")  # type: ignore[arg-type]

    with pytest.raises(
        TypeError, match="Expected warning payload to be a dict, got int"
    ):
        surface.dispatch_warning(123)  # type: ignore[arg-type]


def test_surface_model_dispatch_action_payload_handling():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", default_catalog=cat)

    actions_received: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda a: actions_received.append(a))

    # Non-dict payload is dropped without emitting
    surface.dispatch_action("invalid", "c1")  # type: ignore[arg-type]
    assert len(actions_received) == 0

    # String userMessage is preserved
    surface.dispatch_action({"name": "submit", "userMessage": "hello agent"}, "c1")
    assert len(actions_received) == 1
    assert actions_received[0]["name"] == "submit"
    assert actions_received[0]["userMessage"] == "hello agent"

    # Non-string userMessage is not coerced to string
    surface.dispatch_action({"name": "reset", "userMessage": {"not": "a string"}}, "c1")
    assert len(actions_received) == 2
    assert "userMessage" not in actions_received[1]


def test_surface_model_disposal():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", default_catalog=cat)
    comp = ComponentModel("c1", "Text", cat, {"text": "initial"})
    surface.components_model.add_component(comp)

    actions: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    metadata_events: list[Any] = []
    data_events: list[Any] = []
    comp_updates: list[ComponentModel] = []
    created_events: list[ComponentModel] = []
    deleted_events: list[str] = []

    surface.on_action.subscribe(lambda a: actions.append(a))
    surface.on_error.subscribe(lambda e: errors.append(e))
    surface.on_warning.subscribe(lambda w: warnings.append(w))
    surface.on_metadata_changed.subscribe(lambda m: metadata_events.append(m))
    surface.data_model.subscribe("/key", lambda v: data_events.append(v))
    comp.on_updated.subscribe(lambda c: comp_updates.append(c))
    surface.components_model.on_created.subscribe(lambda c: created_events.append(c))
    surface.components_model.on_deleted.subscribe(
        lambda cid: deleted_events.append(cid)
    )

    surface.dispose()

    assert len(surface.components_model) == 0
    assert deleted_events == ["c1"]
    deleted_events.clear()

    # Dispatches after dispose() must not reach any pre-disposal subscriber.
    surface.dispatch_action({"name": "click"}, "c1")
    surface.dispatch_error({"code": "ERR", "message": "boom"})
    surface.dispatch_warning({"code": "WARN", "message": "careful"})
    surface.set_extension("theme", "dark")
    surface.data_model.set("/key", "updated")
    comp.properties = {"text": "changed"}
    surface.components_model.add_component(ComponentModel("c2", "Text", cat, {}))
    surface.components_model.remove_component("c2")
    surface.components_model.remove_component("c1")

    assert actions == []
    assert errors == []
    assert warnings == []
    assert metadata_events == []
    assert data_events == []
    assert comp_updates == []
    assert created_events == []
    assert deleted_events == []

    # Subscriptions registered after disposal can be unsubscribed cleanly.
    post_actions: list[dict[str, Any]] = []
    sub = surface.on_action.subscribe(lambda a: post_actions.append(a))
    sub.unsubscribe()
    surface.dispatch_action({"name": "after_unsub"}, "c1")
    assert post_actions == []


def test_surface_components_model_membership_and_storage():
    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)
    assert scm.default_catalog is cat

    c1 = ComponentModel("c1", "Text", cat, {"text": "hello"})
    c2 = ComponentModel("c2", "Button", cat, {"label": "click"})
    scm.add_component(c1)
    scm.add_component(c2)

    assert len(scm) == 2
    assert "c1" in scm
    assert "c2" in scm
    assert "c3" not in scm
    assert scm.get_all() == {"c1": c1, "c2": c2}


def test_surface_components_model_duplicate_rejection():
    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(ComponentModel("c1", "Text", cat, {}))

    with pytest.raises(A2uiStateError, match="already exists"):
        scm.add_component(ComponentModel("c1", "Text", cat, {}))
    with pytest.raises(A2uiStateError, match="already exists"):
        scm.insert_component(0, ComponentModel("c1", "Text", cat, {}))


def test_surface_components_model_insert_component_at_a_position():
    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)
    created: list[str] = []
    scm.on_created.subscribe(lambda c: created.append(c.id))
    keys = scm.keys
    scm.add_component(ComponentModel("a", "Text", cat, {}))
    scm.add_component(ComponentModel("c", "Text", cat, {}))

    inserted = ComponentModel("b", "Text", cat, {"text": "hello"})
    scm.insert_component(1, inserted)
    scm.insert_component(0, ComponentModel("first", "Text", cat, {}))
    scm.insert_component(99, ComponentModel("last", "Text", cat, {}))

    # The view taken before the inserts sees them.
    assert list(keys) == ["first", "a", "b", "c", "last"]
    assert scm.get("b") is inserted
    assert created == ["a", "c", "b", "first", "last"]
    # An inserted component is tracked like an added one.
    scm.remove_component("b")
    assert list(keys) == ["first", "a", "c", "last"]


def test_surface_components_model_child_references():
    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)
    c1 = ComponentModel("c1", "Text", cat, {"text": "hello"})
    scm.add_component(c1)

    assert scm.get_child_references("c1") == []
    assert scm.get_child_ids("c1") == []


@pytest.mark.parametrize("version", ["0.9", "1.0"])
def test_surface_components_model_leaf_prop_naming_a_component_is_not_a_child(
    version,
):
    # From v0.9 the catalog declares every child with a $ref; Icon declares none.
    cat = BasicCatalog(version)
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(ComponentModel("root", "Row", cat, {"children": ["mail"]}))
    scm.add_component(ComponentModel("mail", "Row", cat, {"children": ["mail_icon"]}))
    scm.add_component(ComponentModel("mail_icon", "Icon", cat, {"name": "mail"}))

    assert scm.get_child_references("mail_icon") == []
    scm.validate_topology()


def test_surface_components_model_cycle_detection_ignores_orphans():
    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)
    # root connected to c1
    scm.add_component(ComponentModel("root", "Box", cat, {"child": "c1"}))
    scm.add_component(ComponentModel("c1", "Text", cat, {"text": "hello"}))
    # orphan component disconnected from root
    scm.add_component(ComponentModel("orphan", "Text", cat, {"text": "unreachable"}))

    # detect_cycles should validate topology without raising A2uiIntegrityError for orphan
    visited = scm.detect_cycles()
    assert "root" in visited
    assert "c1" in visited


def test_surface_components_model_max_depth_enforcement():
    from a2ui.core.validation import ValidationConfig

    cat = BasicCatalog("0.9")
    chain_scm = SurfaceComponentsModel(default_catalog=cat)
    chain_scm.add_component(ComponentModel("root", "Box", cat, {"child": "node1"}))
    chain_scm.add_component(ComponentModel("node1", "Box", cat, {"child": "node2"}))
    chain_scm.add_component(ComponentModel("node2", "Text", cat, {"text": "leaf"}))

    with pytest.raises(A2uiRecursionError, match="logical depth > 1"):
        chain_scm.detect_cycles(ValidationConfig(root_id="root", max_depth=1))
    visited_chain = chain_scm.detect_cycles(
        ValidationConfig(root_id="root", max_depth=5)
    )
    assert len(visited_chain) == 3


def _nest_calls(depth: int, call_key: str) -> dict[str, Any]:
    """Returns `depth` function calls, each nested in the args of the one before."""
    value: dict[str, Any] = {call_key: "leaf", "args": {}}
    for _ in range(depth - 1):
        value = {call_key: "wrap", "args": {"value": value}}
    return value


def _nest_objects(depth: int) -> dict[str, Any]:
    """Returns `depth` plain objects, each nested in the one before."""
    value: dict[str, Any] = {}
    for _ in range(depth - 1):
        value = {"nested": value}
    return value


@pytest.mark.parametrize("call_key", ["call", "@call"])
def test_validate_recursion_and_paths_bounds_nested_calls_by_global_depth(
    call_key: str,
):
    # Function call nesting has no limit of its own.
    validate_recursion_and_paths(_nest_calls(6, call_key))
    # Each call adds two levels, the call and its args, so the args of the 25th
    # call are at depth 49 and those of the 26th at depth 51.
    validate_recursion_and_paths(_nest_calls(25, call_key))
    with pytest.raises(A2uiRecursionError, match="Global recursion limit exceeded"):
        validate_recursion_and_paths(_nest_calls(26, call_key))


def test_validate_recursion_and_paths_checks_siblings_of_function_call():
    function_call = {"call": "now", "args": {}}

    validate_recursion_and_paths(
        {"functionCall": function_call, "sibling": _nest_objects(50)}
    )
    with pytest.raises(A2uiRecursionError, match="Global recursion limit exceeded"):
        validate_recursion_and_paths(
            {"functionCall": function_call, "sibling": _nest_objects(51)}
        )
    with pytest.raises(A2uiValidationError, match="Invalid path syntax"):
        validate_recursion_and_paths(
            {"functionCall": function_call, "sibling": {"path": "/bad/~2"}}
        )
    with pytest.raises(A2uiValidationError, match="Invalid path syntax"):
        validate_recursion_and_paths(
            {"functionCall": function_call, "sibling": [{"@path": "/bad/~2"}]}
        )

    # The function call itself is still checked.
    with pytest.raises(A2uiRecursionError, match="Global recursion limit exceeded"):
        validate_recursion_and_paths(
            {"functionCall": _nest_calls(26, "call"), "sibling": {}}
        )
    with pytest.raises(A2uiValidationError, match="Invalid path syntax"):
        validate_recursion_and_paths(
            {"functionCall": {"call": "now", "args": {"v": {"path": "/bad/~2"}}}}
        )


@pytest.mark.parametrize(
    "bad_start_depth",
    [-1, -100, True, False, 1.5, float("nan"), float("inf"), "0"],
)
def test_validate_recursion_and_paths_validates_start_depth(bad_start_depth: Any):
    with pytest.raises(ValueError, match="start_depth must be a non-negative integer"):
        validate_recursion_and_paths({}, start_depth=bad_start_depth)


def test_validate_recursion_and_paths_start_depth_shifts_bound():
    validate_recursion_and_paths("leaf", start_depth=50)
    with pytest.raises(A2uiRecursionError, match="Global recursion limit exceeded"):
        validate_recursion_and_paths({"nested": "x"}, start_depth=50)


def test_surface_components_model_collection_helpers_and_topology():
    from a2ui.core.validation import ValidationConfig
    from a2ui.core.exceptions import A2uiIntegrityError

    cat = BasicCatalog("0.9")
    scm = SurfaceComponentsModel(default_catalog=cat)

    # Empty topology validation is a no-op
    scm.validate_topology()
    assert scm.validate_references() == []

    root = ComponentModel("root", "Box", cat, {"child": "child1"})
    child1 = ComponentModel("child1", "Text", cat, {"text": "hello"})
    orphan = ComponentModel("orphan", "Text", cat, {"text": "orphan"})

    scm.add_component(root)
    scm.add_component(child1)
    scm.add_component(orphan)

    assert scm.has("root") is True
    assert scm.has("missing") is False
    assert scm.size == 3
    assert set(scm.keys) == {"root", "child1", "orphan"}
    assert set(scm.values) == {root, child1, orphan}
    assert dict(scm.entries) == {"root": root, "child1": child1, "orphan": orphan}
    assert scm.components_map["root"] is root

    # detect_cycles isolates cycle/depth detection and allows orphans
    visited = scm.detect_cycles()
    assert visited == {"root", "child1"}

    # validate_topology enforces orphan check by default
    with pytest.raises(A2uiIntegrityError, match="orphan"):
        scm.validate_topology()

    # validate_references returns error list without raising
    errs = scm.validate_references()
    assert len(errs) == 1
    assert "orphan" in str(errs[0])

    # Relaxed orphan option passes
    scm.validate_topology(ValidationConfig(allow_orphan_components=True))
    assert scm.validate_references(ValidationConfig(allow_orphan_components=True)) == []

    # detect_cycles accepts ValidationConfig with custom root_id
    assert scm.detect_cycles(ValidationConfig(root_id="child1")) == {"child1"}

    # Missing root is still caught even when allow_dangling_references=True
    missing_root_scm = SurfaceComponentsModel(default_catalog=cat)
    missing_root_scm.add_component(
        ComponentModel("not_root", "Box", cat, {"child": "dangling_child"})
    )
    with pytest.raises(A2uiIntegrityError, match="Missing root component"):
        missing_root_scm.validate_topology(
            ValidationConfig(
                allow_dangling_references=True, allow_orphan_components=True
            )
        )


def test_uax31_identifier_helpers():
    from a2ui.core.common import assert_uax31_identifier, is_valid_uax31_identifier
    from a2ui.core.exceptions import A2uiCatalogError

    assert is_valid_uax31_identifier("validName_1") is True
    assert is_valid_uax31_identifier("@index") is False
    assert is_valid_uax31_identifier("@index", allow_leading_at=True) is True
    assert is_valid_uax31_identifier("@@index", allow_leading_at=True) is False
    assert is_valid_uax31_identifier("123invalid") is False
    assert is_valid_uax31_identifier("invalid-name") is False
    assert is_valid_uax31_identifier("") is False

    assert_uax31_identifier("validName_1", "component identifier")
    with pytest.raises(A2uiCatalogError, match="Invalid UAX #31 function identifier"):
        assert_uax31_identifier("@index", "function identifier")
    assert_uax31_identifier("@index", "function identifier", allow_leading_at=True)
    with pytest.raises(A2uiCatalogError, match="Invalid UAX #31 function identifier"):
        assert_uax31_identifier("bad-fn!", "function identifier")


def test_composition_constraints_surface_and_multiple_parents():
    from a2ui.core.catalog import Catalog
    from a2ui.core.exceptions import A2uiIntegrityError, A2uiValidationError
    from a2ui.core.processing import MessageProcessor, MessageProcessorOptions
    from a2ui.core.validation import (
        RELAXED_VALIDATION,
        STRICT_VALIDATION,
        ValidationConfig,
    )

    catalog = Catalog.from_json(
        {
            "catalogId": "custom",
            "protocolVersion": "1.0",
            "components": {
                "Box": {
                    "type": "object",
                    "properties": {
                        "children": {"$ref": "#/$defs/ChildList"},
                    },
                },
                "Card": {
                    "type": "object",
                    "allowedParents": ["Box"],
                    "properties": {
                        "children": {"$ref": "#/$defs/ChildList"},
                    },
                },
                "Header": {
                    "type": "object",
                    "allowedParents": ["Box"],
                },
            },
        },
        catalog_id="custom",
        protocol_version="1.0",
    )

    # 1. Container rewritten to drop a child: unreferenced non-root component is
    # not checked against "Surface" when orphans are allowed (default/relaxed).
    for options in (
        None,
        MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    ):
        proc = MessageProcessor([catalog], options=options)
        proc.process_messages([
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": "custom",
                    "components": [
                        {"id": "root", "component": "Box", "children": ["h"]},
                        {"id": "h", "component": "Header"},
                    ],
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s1",
                    "components": [
                        {"id": "root", "component": "Box", "children": []},
                    ],
                },
            },
        ])
        surface = proc.model.get_surface("s1")
        assert surface is not None
        assert surface.components_model.get("root").properties == {"children": []}
        assert surface.components_model.get("h").type == "Header"

    # In strict mode, the dropped child is reported as an orphan by topology
    # validation rather than failing UNALLOWED_PARENT against "Surface".
    strict_proc = MessageProcessor(
        [catalog],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    strict_proc.process_messages([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": "custom",
            "components": [
                {"id": "root", "component": "Box", "children": ["h"]},
                {"id": "h", "component": "Header"},
            ],
        },
    }])
    with pytest.raises(A2uiIntegrityError, match="not reachable from 'root'"):
        strict_proc.process_messages([{
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [
                    {"id": "root", "component": "Box", "children": []},
                ],
            },
        }])

    # 2. Root component referenced by another component is still checked against
    # "Surface" (for both default "root" and a custom root_id).
    proc_root_ref = MessageProcessor([catalog])
    with pytest.raises(
        A2uiValidationError,
        match=(
            r"Component 'root' \(Card\) cannot be placed under parent 'Surface'"
            r" \(Surface\)"
        ),
    ) as exc_info:
        proc_root_ref.process_messages([{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "s1",
                "catalogId": "custom",
                "components": [
                    {"id": "root", "component": "Card"},
                    {"id": "box", "component": "Box", "children": ["root"]},
                ],
            },
        }])
    assert any(d.code == "UNALLOWED_PARENT" for d in exc_info.value.details)

    scm_custom_root = SurfaceComponentsModel(default_catalog=catalog)
    with pytest.raises(
        A2uiValidationError,
        match=(
            r"Component 'main_root' \(Card\) cannot be placed under parent 'Surface'"
            r" \(Surface\)"
        ),
    ):
        scm_custom_root.validate_components_update(
            [
                ComponentModel("main_root", "Card", catalog, {}),
                ComponentModel("box", "Box", catalog, {"children": ["main_root"]}),
            ],
            config=ValidationConfig(
                root_id="main_root",
                allow_orphan_components=True,
            ),
        )

    # 3. Component with multiple parents checks every parent edge regardless of
    # component order.
    for children_order in (
        [
            {"id": "root", "component": "Box", "children": ["card", "b"]},
            {"id": "card", "component": "Card", "children": ["h"]},
            {"id": "b", "component": "Box", "children": ["h"]},
            {"id": "h", "component": "Header"},
        ],
        [
            {"id": "root", "component": "Box", "children": ["b", "card"]},
            {"id": "b", "component": "Box", "children": ["h"]},
            {"id": "card", "component": "Card", "children": ["h"]},
            {"id": "h", "component": "Header"},
        ],
    ):
        proc_multi = MessageProcessor([catalog])
        with pytest.raises(
            A2uiValidationError,
            match=(
                r"Component 'h' \(Header\) cannot be placed under parent 'card'"
                r" \(Card\)"
            ),
        ) as exc_info:
            proc_multi.process_messages([{
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": "custom",
                    "components": children_order,
                },
            }])
        assert any(d.code == "UNALLOWED_PARENT" for d in exc_info.value.details)


def test_component_model_and_surface_model_metadata_api():
    from a2ui.core.resolution import ComponentContext, GenericBinder

    v10_cat = BasicCatalog("1.0")
    comp = ComponentModel(
        "c1",
        "Text",
        v10_cat,
        {"text": "Hello"},
        metadata={"extensions": {"a": 1}},
    )
    assert comp.metadata == {"extensions": {"a": 1}}
    assert comp.extensions == {"a": 1}
    assert "metadata" not in comp.properties
    assert comp.component_tree == {
        "id": "c1",
        "component": "Text",
        "text": "Hello",
        "@metadata": {"extensions": {"a": 1}},
    }

    # Defensive copy check
    mutated = comp.metadata
    assert mutated is not None
    mutated["extensions"]["a"] = 999
    assert comp.extensions == {"a": 1}

    comp_events: list[Any] = []
    comp.on_metadata_changed.subscribe(lambda m: comp_events.append(m))

    # Identical update does not emit
    comp.metadata = {"extensions": {"a": 1}}
    assert comp_events == []

    # set_extension with explicit None value keeps the key
    comp.set_extension("b", None)
    assert comp.metadata == {"extensions": {"a": 1, "b": None}}
    assert len(comp_events) == 1

    # remove_extension removes keys and clears metadata when last key is removed
    comp.remove_extension("a")
    assert comp.metadata == {"extensions": {"b": None}}
    comp.remove_extension("b")
    assert comp.metadata is None
    assert comp.extensions is None
    assert comp_events[-1] is None

    # Invalid UAX 31 extension key raises A2uiValidationError
    with pytest.raises(A2uiValidationError, match="invalid_identifier|UAX"):
        comp.set_extension("bad-key!", 1)

    surface = SurfaceModel(
        "s1",
        v10_cat,
        metadata={"extensions": {"surfaceTheme": "dark"}},
    )
    assert surface.metadata == {"extensions": {"surfaceTheme": "dark"}}
    assert surface.extensions == {"surfaceTheme": "dark"}

    surf_events: list[Any] = []
    surface.on_metadata_changed.subscribe(lambda m: surf_events.append(m))
    surface.set_extension("mode", "compact")
    assert surface.extensions == {"surfaceTheme": "dark", "mode": "compact"}
    assert len(surf_events) == 1

    surface.remove_extension("surfaceTheme")
    surface.remove_extension("mode")
    assert surface.metadata is None
    assert surf_events[-1] is None

    # ComponentContext and GenericBinder expose metadata; binder.subscribe only fires on props changes
    surface.components_model.add_component(comp)
    ctx = ComponentContext.from_surface(surface, "c1")
    binder = GenericBinder(ctx)
    assert ctx.metadata is None
    assert binder.metadata is None

    binder_updates: list[Any] = []
    binder.subscribe(lambda props: binder_updates.append((props, binder.metadata)))
    initial_binder_updates = len(binder_updates)
    comp.set_extension("badge", "new")
    assert ctx.metadata == {"extensions": {"badge": "new"}}
    assert binder.metadata == {"extensions": {"badge": "new"}}
    assert len(binder_updates) == initial_binder_updates
    binder.dispose()

    # Boolean vs integer type distinction in metadata and properties equality
    comp_bool_events: list[Any] = []
    comp.on_metadata_changed.subscribe(lambda m: comp_bool_events.append(m))
    comp.set_extension("flag", 1)
    assert len(comp_bool_events) == 1
    comp.set_extension("flag", True)
    assert len(comp_bool_events) == 2
    assert comp.extensions["flag"] is True
    assert type(comp.extensions["flag"]) is bool

    prop_bool_events: list[Any] = []
    comp.apply_update({"count": 1}, comp.metadata)
    comp.on_updated.subscribe(lambda c: prop_bool_events.append(c.properties))
    comp.apply_update({"count": True}, comp.metadata)
    assert len(prop_bool_events) == 1
    assert comp.properties["count"] is True
    assert type(comp.properties["count"]) is bool

    # dispatch_action merges call-site metadata over payload metadata
    dispatched: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched.append(act))
    surface.dispatch_action(
        {
            "event": {"name": "click"},
            "metadata": {"extensions": {"fromPayload": 1, "shared": "payload"}},
        },
        "c1",
        metadata={"extensions": {"fromCall": 2, "shared": "call"}},
    )
    assert dispatched[-1]["metadata"] == {
        "extensions": {"fromPayload": 1, "fromCall": 2, "shared": "call"}
    }

    # Empty action metadata envelopes normalize and omit "metadata" from action_event
    surface.dispatch_action(
        {"event": {"name": "click"}, "metadata": {"extensions": {}}},
        "c1",
        metadata={},
    )
    assert "metadata" not in dispatched[-1]

    # M2: {"extensions": None} raises A2uiValidationError and empty dicts normalize to None
    with pytest.raises(A2uiValidationError, match="dictionary"):
        comp.metadata = {"extensions": None}
    comp.metadata = {}
    assert comp.metadata is None
    comp.metadata = {"extensions": {}}
    assert comp.metadata is None

    # M3: ComponentContext.dispatch_action does not double-invoke dispatch callbacks raising TypeError
    invocations = 0

    def failing_dispatch(action_payload, source_id, metadata=None):
        nonlocal invocations
        invocations += 1
        raise TypeError("listener internal type error")

    custom_ctx = ComponentContext(
        comp,
        ctx.data_context,
        surface.components_model,
        dispatch_action_callback=failing_dispatch,
    )
    with pytest.raises(TypeError, match="listener internal type error"):
        custom_ctx.dispatch_action(
            {"event": {"name": "click"}}, metadata={"extensions": {"k": 1}}
        )
    assert invocations == 1

    # H5: apply_update updates both properties and metadata before emitting, and coalesces GenericBinder
    binder2 = GenericBinder(ctx)
    observed_states: list[tuple[Any, Any]] = []
    comp.on_updated.subscribe(
        lambda _: observed_states.append(("updated", comp.properties, comp.metadata))
    )
    comp.on_metadata_changed.subscribe(
        lambda m: observed_states.append(("metadata", comp.properties, m))
    )
    binder2_emissions: list[tuple[Any, Any]] = []
    binder2.subscribe(lambda p: binder2_emissions.append((p, binder2.metadata)))
    observed_states.clear()
    binder2_emissions.clear()

    comp.apply_update({"text": "Updated"}, {"extensions": {"atomic": True}})
    assert len(observed_states) == 2
    assert observed_states[0] == (
        "updated",
        {"text": "Updated"},
        {"extensions": {"atomic": True}},
    )
    assert observed_states[1] == (
        "metadata",
        {"text": "Updated"},
        {"extensions": {"atomic": True}},
    )
    assert len(binder2_emissions) == 1
    assert binder2_emissions[0][0]["text"] == "Updated"
    assert binder2_emissions[0][1] == {"extensions": {"atomic": True}}
    binder2.dispose()


def test_component_tree_writes_at_metadata_when_schema_declares_optional_metadata():
    from a2ui.core.catalog import Catalog

    cat = Catalog.from_json(
        {
            "catalogId": "tree-cat",
            "components": {
                "Note": {
                    "type": "object",
                    "properties": {
                        "text": {"type": "string"},
                        "metadata": {"type": "string"},
                    },
                },
            },
        },
        protocol_version="1.0",
    )
    comp = ComponentModel(
        "c1", "Note", cat, {"text": "Hi"}, metadata={"extensions": {"a": 1}}
    )
    # The component omits its own `metadata`, so a bare key would be read back
    # as that property.
    assert comp.component_tree == {
        "id": "c1",
        "component": "Note",
        "text": "Hi",
        "@metadata": {"extensions": {"a": 1}},
    }
    comp.validate()


def test_validate_components_update_writes_at_catalog_id_for_non_default_catalog():
    from a2ui.core.catalog import Catalog
    from a2ui.core.validation import ValidationConfig

    def label_catalog(cat_id: str, extra: dict[str, Any]) -> Catalog:
        return Catalog.from_json(
            {
                "catalogId": cat_id,
                "components": {
                    "Label": {
                        "type": "object",
                        "properties": {"text": {"type": "string"}, **extra},
                    },
                },
            },
            protocol_version="1.0",
        )

    main = label_catalog("main-cat", {})
    other = label_catalog("other-cat", {"catalogId": {"type": "integer"}})
    model = SurfaceComponentsModel(default_catalog=main)
    # The routing catalog ID isn't validated as the `catalogId: integer`
    # property the component omits.
    model.validate_components_update(
        [ComponentModel("root", "Label", other, {"text": "Hi"})],
        config=ValidationConfig(),
    )


def test_batch_clears_pending_on_callback_exception() -> None:
    from a2ui.core.common.events import batch, enqueue_or_run

    called: list[str] = []

    def failing() -> None:
        called.append("failing")
        raise RuntimeError("boom")

    def stale() -> None:
        called.append("stale")

    def later() -> None:
        called.append("later")

    with pytest.raises(RuntimeError, match="boom"):
        with batch():
            enqueue_or_run(failing)
            enqueue_or_run(stale)

    with batch():
        enqueue_or_run(later)

    assert called == ["failing", "later"]


def test_validation_config_root_id_defaults_to_none() -> None:
    from a2ui.core import RELAXED_VALIDATION, STRICT_VALIDATION, ValidationConfig

    assert ValidationConfig().root_id is None
    assert STRICT_VALIDATION.root_id is None
    assert RELAXED_VALIDATION.root_id is None


def test_validate_components_update_explicit_root_overrides_surface_root_id() -> None:
    from a2ui.core import A2uiIntegrityError, ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    config = ValidationConfig(root_id="root")

    scm.validate_components_update(
        [ComponentModel("root", "Text", cat, {"text": "Hi"})],
        root_id="custom_root",
        config=config,
    )

    with pytest.raises(A2uiIntegrityError):
        scm.validate_components_update(
            [ComponentModel("custom_root", "Text", cat, {"text": "Hi"})],
            root_id="custom_root",
            config=config,
        )


@pytest.mark.parametrize("use_strict_preset", [False, True])
def test_validate_components_update_omitted_root_id_uses_surface_root_id(
    use_strict_preset: bool,
) -> None:
    from a2ui.core import A2uiIntegrityError, STRICT_VALIDATION, ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    config = STRICT_VALIDATION if use_strict_preset else ValidationConfig()

    scm.validate_components_update(
        [ComponentModel("custom_root", "Text", cat, {"text": "Hi"})],
        root_id="custom_root",
        config=config,
    )

    with pytest.raises(A2uiIntegrityError):
        scm.validate_components_update(
            [ComponentModel("root", "Text", cat, {"text": "Hi"})],
            root_id="custom_root",
            config=config,
        )


def test_message_processor_explicit_root_id_overrides_v08_surface_root() -> None:
    from a2ui.core import (
        A2uiIntegrityError,
        MessageProcessor,
        MessageProcessorOptions,
        STRICT_VALIDATION,
        ValidationConfig,
    )

    cat = BasicCatalog("0.8")
    begin_rendering = {
        "beginRendering": {
            "surfaceId": "s1",
            "root": "custom_root",
            "catalogId": cat.catalog_id,
        }
    }
    root_update = {
        "surfaceUpdate": {
            "surfaceId": "s1",
            "components": [{
                "id": "root",
                "component": {"Text": {"text": {"literalString": "Hi"}}},
            }],
        }
    }
    custom_root_update = {
        "surfaceUpdate": {
            "surfaceId": "s1",
            "components": [{
                "id": "custom_root",
                "component": {"Text": {"text": {"literalString": "Hi"}}},
            }],
        }
    }

    override_processor = MessageProcessor(
        [cat],
        options=MessageProcessorOptions(
            validation_config=ValidationConfig(root_id="root")
        ),
    )
    override_processor.process_messages([begin_rendering, root_update])

    override_reject_processor = MessageProcessor(
        [cat],
        options=MessageProcessorOptions(
            validation_config=ValidationConfig(root_id="root")
        ),
    )
    with pytest.raises(A2uiIntegrityError):
        override_reject_processor.process_messages(
            [begin_rendering, custom_root_update]
        )

    strict_processor = MessageProcessor(
        [cat],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    strict_processor.process_messages([begin_rendering, custom_root_update])


def _header_allowed_parents_catalog() -> Any:
    from a2ui.core import Catalog

    return Catalog.from_json(
        {
            "catalogId": "custom",
            "components": {
                "Box": {
                    "type": "object",
                    "properties": {"children": {"$ref": "#/$defs/ChildList"}},
                },
                "Header": {"type": "object", "allowedParents": ["Box"]},
            },
        },
        catalog_id="custom",
        protocol_version="1.0",
    )


def test_validate_components_update_surface_parent_rule_follows_explicit_root_id() -> (
    None
):
    from a2ui.core import ValidationConfig

    catalog = _header_allowed_parents_catalog()
    scm = SurfaceComponentsModel(default_catalog=catalog)
    config = ValidationConfig(root_id="root", allow_orphan_components=True)

    scm.validate_components_update(
        [
            ComponentModel("root", "Box", catalog, {}),
            ComponentModel("custom_root", "Header", catalog, {}),
        ],
        root_id="custom_root",
        config=config,
    )
    with pytest.raises(A2uiValidationError) as exc_info:
        scm.validate_components_update(
            [ComponentModel("root", "Header", catalog, {})],
            root_id="custom_root",
            config=config,
        )
    assert any(d.code == "UNALLOWED_PARENT" for d in exc_info.value.details)


def test_deferred_validate_components_update_surface_parent_rule_follows_explicit_root_id() -> (
    None
):
    from a2ui.core import ValidationConfig

    catalog = _header_allowed_parents_catalog()
    config = ValidationConfig(
        root_id="root",
        allow_dangling_references=True,
        allow_orphan_components=True,
        allow_missing_root=True,
    )
    scm = SurfaceComponentsModel(default_catalog=catalog)

    def apply_batch(batch: list[ComponentModel]) -> None:
        scm.validate_components_update(
            batch,
            root_id="custom_root",
            config=config,
        )
        for comp in batch:
            scm.add_component(comp)
        scm.components_update_applied(batch)

    apply_batch([ComponentModel("root", "Box", catalog, {})])
    apply_batch([ComponentModel("custom_root", "Header", catalog, {})])
    with pytest.raises(A2uiValidationError) as exc_info:
        scm.validate_components_update(
            [ComponentModel("root", "Header", catalog, {})],
            root_id="custom_root",
            config=config,
        )
    assert any(d.code == "UNALLOWED_PARENT" for d in exc_info.value.details)


def test_detect_cycles_and_validate_topology_default_to_root_when_config_root_id_is_none() -> (
    None
):
    from a2ui.core import ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(ComponentModel("root", "Text", cat, {"text": "Hi"}))

    assert scm.detect_cycles(ValidationConfig()) == {"root"}
    scm.validate_topology(ValidationConfig())
    assert scm.validate_references(ValidationConfig()) == []


def test_detect_cycles_visits_root_first_under_allow_missing_root() -> None:
    from a2ui.core import RELAXED_VALIDATION

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(ComponentModel("root", "Column", cat, {"children": ["child1"]}))
    scm.add_component(ComponentModel("child1", "Column", cat, {"children": ["root"]}))

    with pytest.raises(A2uiRecursionError, match="'root'"):
        scm.detect_cycles(RELAXED_VALIDATION)

    absent_root_scm = SurfaceComponentsModel(default_catalog=cat)
    absent_root_scm.add_component(
        ComponentModel("b", "Column", cat, {"children": ["a"]})
    )
    absent_root_scm.add_component(
        ComponentModel("a", "Column", cat, {"children": ["b"]})
    )

    with pytest.raises(A2uiRecursionError, match="'a'"):
        absent_root_scm.detect_cycles(RELAXED_VALIDATION)


def test_surface_model_add_catalog() -> None:
    from a2ui.core import Catalog

    default_cat = Catalog(catalog_id="cat1", protocol_version="1.0", components=[])
    extra_cat = Catalog(catalog_id="extra", protocol_version="1.0", components=[])
    surface = SurfaceModel("s1", default_cat)

    with pytest.raises(A2uiCatalogError, match="Catalog not found: extra"):
        surface.resolve_catalog("extra")

    surface.add_catalog(extra_cat)

    assert surface.available_catalogs["extra"] is extra_cat
    assert surface.resolve_catalog("extra") is extra_cat


def test_max_expanded_nodes_exports() -> None:
    from a2ui.core import MAX_EXPANDED_NODES as core_max
    from a2ui.core.state import MAX_EXPANDED_NODES as state_max
    from a2ui.core.validation import MAX_EXPANDED_NODES as val_max

    assert core_max == 10_000
    assert state_max == core_max
    assert val_max == core_max


def test_validate_topology_rejects_depth_12_dag_bomb() -> None:
    from a2ui.core import ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(
        ComponentModel(
            "root", "Column", cat, {"children": ["L11", "L11", "L11", "L11"]}
        )
    )
    for i in range(11, 1, -1):
        nxt = f"L{i - 1:02d}"
        scm.add_component(
            ComponentModel(
                f"L{i:02d}", "Column", cat, {"children": [nxt, nxt, nxt, nxt]}
            )
        )
    scm.add_component(
        ComponentModel(
            "L01", "Column", cat, {"children": ["leaf", "leaf", "leaf", "leaf"]}
        )
    )
    scm.add_component(ComponentModel("leaf", "Text", cat, {"text": "x"}))

    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        scm.validate_topology(ValidationConfig(max_depth=12))


def test_validate_topology_enforces_exact_max_expanded_nodes_boundary() -> None:
    from a2ui.core import ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    # root -> [c1, c1], c1 -> [leaf, leaf] => 1 + 2 * (1 + 2 * 1) = 7 expanded nodes
    scm.add_component(ComponentModel("root", "Column", cat, {"children": ["c1", "c1"]}))
    scm.add_component(
        ComponentModel("c1", "Column", cat, {"children": ["leaf", "leaf"]})
    )
    scm.add_component(ComponentModel("leaf", "Text", cat, {"text": "x"}))

    scm.validate_topology(ValidationConfig(max_expanded_nodes=7))
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        scm.validate_topology(ValidationConfig(max_expanded_nodes=6))


def test_validate_topology_counts_dangling_placeholders_and_missing_root() -> None:
    from a2ui.core import ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    # L2 -> [L1, L1], L1 -> [missing, missing] => 1 + 2 * (1 + 2 * 1) = 7 expanded nodes
    scm.add_component(ComponentModel("L2", "Column", cat, {"children": ["L1", "L1"]}))
    scm.add_component(
        ComponentModel("L1", "Column", cat, {"children": ["missing", "missing"]})
    )

    scm.validate_topology(
        ValidationConfig(
            allow_missing_root=True,
            allow_dangling_references=True,
            max_expanded_nodes=7,
        )
    )
    with pytest.raises(
        A2uiRecursionError, match="Expanded component tree limit exceeded"
    ):
        scm.validate_topology(
            ValidationConfig(
                allow_missing_root=True,
                allow_dangling_references=True,
                max_expanded_nodes=6,
            )
        )


@pytest.mark.parametrize("bad", [0, -1, True, False, 1.5])
def test_validation_config_rejects_invalid_max_expanded_nodes(bad: Any) -> None:
    from pydantic import ValidationError

    from a2ui.core import ValidationConfig

    with pytest.raises(ValidationError):
        ValidationConfig(max_expanded_nodes=bad)


@pytest.mark.parametrize("bad", [0, -1, True, False, 1.5])
def test_validate_topology_rejects_invalid_max_expanded_nodes_via_model_construct(
    bad: Any,
) -> None:
    from a2ui.core import ValidationConfig

    cat = BasicCatalog("1.0")
    scm = SurfaceComponentsModel(default_catalog=cat)
    scm.add_component(ComponentModel("root", "Text", cat, {"text": "x"}))

    cfg = ValidationConfig.model_construct(max_expanded_nodes=bad)
    with pytest.raises(
        ValueError, match="max_expanded_nodes must be a positive integer"
    ):
        scm.validate_topology(cfg)


def test_leaf_first_deep_chain_under_relaxed_validation_no_recursion_error() -> None:
    from a2ui.core import MessageProcessor, MessageProcessorOptions
    from a2ui.core.validation import RELAXED_VALIDATION

    cat = BasicCatalog("1.0")
    comps: list[dict[str, Any]] = [{"id": "n00000", "component": "Text", "text": "x"}]
    comps.extend(
        {"id": f"n{i:05d}", "component": "Card", "child": f"n{i - 1:05d}"}
        for i in range(1, 5_000)
    )
    processor = MessageProcessor(
        [cat],
        options=MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    )
    processor.process_messages([{
        "version": "1.0",
        "createSurface": {"surfaceId": "s", "catalogId": cat.catalog_id},
    }])
    processor.process_messages([{
        "version": "1.0",
        "updateComponents": {"surfaceId": "s", "components": comps},
    }])
    surface = processor.model.get_surface("s")
    assert surface is not None
    assert surface.components_model.size == 5_000
