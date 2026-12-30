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

from typing import Any
from unittest.mock import MagicMock

import pytest

from a2ui.core.basic_catalog import BasicCatalog, v0_9, v1_0
from a2ui.core.basic_catalog.v1_0.function_impls import _adapt_ast_part_for_v10
from a2ui.core.catalog import Catalog, FunctionImplementation
from a2ui.core.resolution import (
    ComponentContext,
    DataContext,
    GenericBinder,
    MissingDataBindingWarning,
    coerce_dynamic_boolean,
)
from a2ui.core.schema.v0_9.common_types import DynamicString, StrictBaseModel
from a2ui.core.state import ComponentModel, DataModel, SurfaceModel


class _OrderArgs(StrictBaseModel):
    """Arguments of the test-only submit functions, as written in a payload."""

    orderId: DynamicString


def test_component_context_from_surface():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, theme={"primaryColor": "#123456"})
    c1 = ComponentModel("c1", "Button", cat, {"label": "Click"})
    surface.components_model.add_component(c1)

    ctx = ComponentContext.from_surface(surface, "c1")
    assert ctx.theme == {"primaryColor": "#123456"}
    assert ctx.component_model.id == "c1"

    actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: actions.append(act))

    ctx.dispatch_action({"name": "submit"})
    assert len(actions) == 1
    assert actions[0]["name"] == "submit"
    assert actions[0]["sourceComponentId"] == "c1"

    with pytest.raises(ValueError, match="Component not found"):
        ComponentContext.from_surface(surface, "missing")

    surface.dispose()


def test_component_context_dispatch_action_callback_signatures(monkeypatch):
    import inspect

    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    c1 = ComponentModel("c1", "Button", cat, {"label": "Click"})
    surface.components_model.add_component(c1)
    data_ctx = DataContext(surface=surface)
    meta = {"extensions": {"trace_id": "abc"}}

    recorded: list[tuple[str, Any, str, Any]] = []

    def two_arg(act: dict[str, Any], cid: str) -> None:
        recorded.append(("two_arg", act, cid, None))

    def three_arg(
        act: dict[str, Any], cid: str, metadata: dict[str, Any] | None = None
    ) -> None:
        recorded.append(("three_arg", act, cid, metadata))

    def var_args(*args: Any) -> None:
        recorded.append(("var_args", args[0], args[1], args[2]))

    def kw_only(
        act: dict[str, Any], cid: str, *, metadata: dict[str, Any] | None = None
    ) -> None:
        recorded.append(("kw_only", act, cid, metadata))

    def var_kwargs(act: dict[str, Any], cid: str, **kwargs: Any) -> None:
        recorded.append(("var_kwargs", act, cid, kwargs.get("metadata")))

    for cb in (two_arg, three_arg, var_args, kw_only, var_kwargs):
        ctx = ComponentContext(
            c1, data_ctx, surface.components_model, dispatch_action_callback=cb
        )
        ctx.dispatch_action({"name": "tap"}, metadata=meta)

    assert recorded == [
        ("two_arg", {"name": "tap"}, "c1", None),
        ("three_arg", {"name": "tap"}, "c1", meta),
        ("var_args", {"name": "tap"}, "c1", meta),
        ("kw_only", {"name": "tap"}, "c1", meta),
        ("var_kwargs", {"name": "tap"}, "c1", meta),
    ]

    # Callables where inspect.signature raises ValueError or TypeError fall back to 2-arg call.
    fallback_calls: list[tuple[dict[str, Any], str]] = []

    def uninspectable(act: dict[str, Any], cid: str) -> None:
        fallback_calls.append((act, cid))

    for exc_cls in (ValueError, TypeError):
        monkeypatch.setattr(
            inspect,
            "signature",
            lambda _fn, _exc=exc_cls: (_ for _ in ()).throw(_exc("no signature")),
        )
        ctx = ComponentContext(
            c1,
            data_ctx,
            surface.components_model,
            dispatch_action_callback=uninspectable,
        )
        ctx.dispatch_action({"name": "tap"}, metadata=meta)

    assert fallback_calls == [({"name": "tap"}, "c1"), ({"name": "tap"}, "c1")]
    surface.dispose()


def test_data_context_resolve_action():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    surface.data_model.set("/username", "Alice")

    ctx = DataContext(surface=surface)

    # Resolve event action containing dynamic context binding
    action = {
        "event": {
            "name": "save",
            "context": {"user": {"path": "/username"}},
            "userMessage": {"path": "/username"},
        }
    }
    res = ctx.resolve_action(action)
    assert res == {
        "event": {
            "name": "save",
            "context": {"user": "Alice"},
            "userMessage": "Alice",
        }
    }

    # Resolve direct name action containing dynamic context binding and userMessage
    direct_action = {
        "name": "saveDirect",
        "context": {"user": {"path": "/username"}},
        "userMessage": {"path": "/username"},
    }
    direct_res = ctx.resolve_action(direct_action)
    assert direct_res == {
        "name": "saveDirect",
        "context": {"user": "Alice"},
        "userMessage": "Alice",
    }

    # Resolve function call action (wrapped and unwrapped)
    func_act = {"functionCall": {"path": "/username"}}
    assert ctx.resolve_action(func_act) == "Alice"

    unwrapped_func_act = {
        "call": "formatString",
        "args": {"value": {"path": "/username"}},
    }
    # formatString with value returns the string
    assert ctx.resolve_action(unwrapped_func_act) == "Alice"

    surface.dispose()


def test_data_context_missing_binding_warning():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    ctx = DataContext(surface)
    with pytest.warns(MissingDataBindingWarning, match="does not physically exist"):
        val = ctx.resolve_dynamic_value({"path": "/missing/pointer"})
    assert val is None


def test_generic_binder_reactive_checks():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    surface.data_model.set("/score", 50)

    c1 = ComponentModel(
        "c1",
        "NumberInput",
        cat,
        {
            "value": {"path": "/score"},
            "checks": [{
                "condition": {"path": "/score"},
                "message": "Score must be non-zero",
            }],
        },
    )
    surface.components_model.add_component(c1)

    ctx = ComponentContext.from_surface(surface, "c1")
    binder = GenericBinder(ctx)

    props_history: list[dict[str, Any]] = []
    binder.subscribe(lambda p: props_history.append(p))

    assert binder.current_props["value"] == 50
    assert binder.current_props["isValid"] is True

    # Mutating score to 0 should reactively trigger check failure
    surface.data_model.set("/score", 0)
    assert binder.current_props["value"] == 0
    assert binder.current_props["isValid"] is False
    assert "Score must be non-zero" in binder.current_props["validationErrors"]

    binder.dispose()
    surface.dispose()


def test_data_context_relative_scoping():
    data_model = DataModel()
    data_model.set("/users/0/name", "Alice")
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, data_model=data_model)

    root_ctx = DataContext(surface, path="/")
    nested_ctx = root_ctx.nested("users/0")
    assert nested_ctx.path == "/users/0/"
    assert nested_ctx.resolve_dynamic_value({"path": "name"}) == "Alice"


def test_resolve_dynamic_values():
    data_model = DataModel({"user": {"name": "Bob", "age": 25}})
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")

    # 1. Literal
    assert ctx.resolve_dynamic_value("hello") == "hello"
    assert ctx.resolve_dynamic_value(42) == 42

    # 2. Data Pointer Path
    assert ctx.resolve_dynamic_value({"path": "user/name"}) == "Bob"
    assert ctx.resolve_dynamic_value({"path": "/user/age"}) == 25

    # 3. Nested elements resolution
    mixed_properties = {
        "title": "Welcome",
        "user_name": {"path": "user/name"},
        "score": 100,
    }
    resolved = ctx.resolve_dynamic_value(mixed_properties)
    assert resolved == {"title": "Welcome", "user_name": "Bob", "score": 100}


def test_string_interpolation_format_string():
    from a2ui.core.basic_catalog import BasicCatalog

    data_model = DataModel({"user": {"name": "Charlie"}})
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")

    # Test basic formatString execution
    expr = {"call": "formatString", "args": {"value": "Hello ${user/name}!"}}

    resolved = ctx.resolve_dynamic_value(expr)
    assert resolved == "Hello Charlie!"


def test_string_interpolation_with_escapes():
    from a2ui.core.basic_catalog import BasicCatalog

    data_model = DataModel({"user": {"name": "Charlie"}})
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")

    # Escaped block resolving to literal string
    expr = {
        "call": "formatString",
        "args": {"value": r"Keep \${escaped} as literal and resolve ${user/name}"},
    }

    resolved = ctx.resolve_dynamic_value(expr)
    assert resolved == "Keep ${escaped} as literal and resolve Charlie"


def test_generic_binder_reactive_property_changes():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"item": {"title": "Original"}})
    comp = ComponentModel("text_1", "Text", cat, {"text": {"path": "item/title"}})
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    binder = GenericBinder(context)
    assert binder.current_props["text"] == "Original"

    # Mutate data model
    data_model.set("/item/title", "Mutated")
    assert binder.current_props["text"] == "Mutated"

    binder.dispose()


def test_generic_binder_checks_validation():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"checkbox_state": False})
    comp = ComponentModel(
        "btn_1",
        "Button",
        cat,
        {
            "checks": [{
                "condition": {"path": "/checkbox_state"},
                "message": "You must check the box!",
            }]
        },
    )
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    binder = GenericBinder(context)

    # Initial: State is False, so check fails
    assert binder.current_props["isValid"] is False
    assert binder.current_props["validationErrors"] == ["You must check the box!"]

    # Update state to True
    data_model.set("/checkbox_state", True)
    assert binder.current_props["isValid"] is True
    assert binder.current_props["validationErrors"] == []

    binder.dispose()


def test_generic_binder_path_bound_check_keeps_data_model_message():
    """A path-bound ValidationResult keeps its own message; the rule message
    is the fallback. (An evaluated check gives the rule message precedence.)"""
    cat = BasicCatalog("1.0")
    data_model = DataModel({
        "check": {
            "valid": False,
            "code": "FROM_DATA",
            "message": "Message from the data model",
        }
    })
    comp = ComponentModel(
        "field_1",
        "TextField",
        cat,
        {
            "label": "Field",
            "checks": [{
                "condition": {"@path": "/check"},
                "message": "Rule fallback message",
            }],
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model, protocol_version="1.0")
    binder = GenericBinder(ComponentContext(comp, DataContext(surface, path="/")))

    assert binder.current_props["validationErrors"] == ["Message from the data model"]

    data_model.set("/check", {"valid": False})
    assert binder.current_props["validationErrors"] == ["Rule fallback message"]

    data_model.set("/check", False)
    assert binder.current_props["validationErrors"] == ["Rule fallback message"]

    binder.dispose()
    from a2ui.core.expressions.expression_parser import ExpressionParser

    parser = ExpressionParser()

    assert parser.parse("hello world") == ["hello world"]
    assert parser.parse("hello ${foo}") == ["hello ", {"path": "foo"}]
    assert parser.parse("${true} ${false} ${null}") == [True, " ", False, " "]
    assert parser.parse('${${"nested"}}') == ["nested"]


def test_generic_binder_check_fails_on_non_boolean_valid():
    """A check whose result has a non-boolean `valid` fails, like in Dart and Swift."""
    cat = BasicCatalog("1.0")
    data_model = DataModel({"check": {"valid": "true"}})
    comp = ComponentModel(
        "field_1",
        "TextField",
        cat,
        {
            "label": "Field",
            "checks": [{
                "condition": {"@path": "/check"},
                "message": "Rule fallback message",
            }],
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model, protocol_version="1.0")
    binder = GenericBinder(ComponentContext(comp, DataContext(surface, path="/")))

    assert binder.current_props["isValid"] is False
    assert binder.current_props["validationErrors"] == ["Rule fallback message"]

    data_model.set("/check", {"valid": "yes"})
    assert binder.current_props["isValid"] is False
    assert binder.current_props["validationErrors"] == ["Rule fallback message"]

    data_model.set("/check", {"valid": 1})
    assert binder.current_props["isValid"] is False
    assert binder.current_props["validationErrors"] == ["Rule fallback message"]

    binder.dispose()


def test_expression_parser_function_calls():
    from a2ui.core.expressions.expression_parser import ExpressionParser

    parser = ExpressionParser()

    parsed = parser.parse("sum is ${add(a: 10, b: 20)}")
    assert parsed == [
        "sum is ",
        {"call": "add", "args": {"a": 10, "b": 20}, "returnType": "any"},
    ]


def test_expression_parser_parse_errors():
    from a2ui.core.exceptions import A2uiExpressionError
    from a2ui.core.expressions.expression_parser import ExpressionParser

    parser = ExpressionParser()

    with pytest.raises(A2uiExpressionError, match="Unclosed interpolation"):
        parser.parse("hello ${world")

    with pytest.raises(A2uiExpressionError, match="Expected '\\)'"):
        parser.parse("${add(a: 1, b: 2}")

    with pytest.raises(A2uiExpressionError, match="Max recursion depth reached"):
        parser.parse("deep", ExpressionParser.MAX_DEPTH + 1)


def test_string_interpolation_complex_execution():
    data_model = DataModel({"a": 10, "b": 20})

    class MockCatalog(Catalog):

        def __init__(self):
            super().__init__("mock", "v0_9_1", [], [])
            from a2ui.core.basic_catalog.v0_9.function_impls import (
                _format_string,
            )

            self.functions["add"] = lambda args, context, abort_signal=None: (
                args["a"] + args["b"]
            )
            self.functions["formatString"] = lambda args, context, abort_signal=None: (
                _format_string(args, context)
            )

    cat1 = MockCatalog()
    surface = SurfaceModel("s1", cat1, data_model=data_model)
    ctx = DataContext(surface, path="/")
    expr = {
        "call": "formatString",
        "args": {"value": "Calculated: ${add(a: 5, b: 7)}"},
    }

    resolved = ctx.resolve_dynamic_value(expr)
    assert resolved == "Calculated: 12"


def test_subscribe_dynamic_value_chained_functions():
    data_model = DataModel({"user": {"name": "   charlie   "}})

    class StringFunctionsCatalog(Catalog):

        def __init__(self):
            super().__init__("string", "v0_9_1", [], [])
            self.functions["trim"] = lambda args, context, abort_signal=None: (
                args.get("value", "").strip()
                if isinstance(args.get("value", ""), str)
                else args.get("value", "")
            )
            self.functions["capitalize"] = lambda args, context, abort_signal=None: (
                args.get("value", "").capitalize()
                if isinstance(args.get("value", ""), str)
                else args.get("value", "")
            )

    cat2 = StringFunctionsCatalog()
    surface = SurfaceModel("s1", cat2, data_model=data_model)
    ctx = DataContext(surface, path="/")

    # Chained expression: Capitalize(Trim(DataModelSubscription(path: /user/name)))
    chained_expr = {
        "call": "capitalize",
        "args": {"value": {"call": "trim", "args": {"value": {"path": "/user/name"}}}},
    }

    changes: list[str] = []
    sub = ctx.subscribe_dynamic_value(
        chained_expr, lambda new_val: changes.append(new_val)
    )
    assert sub.value == "Charlie"

    # Mutate data model; should reactively re-evaluate the whole chained function stack
    data_model.set("/user/name", "   alice   ")
    assert changes == ["Alice"]

    sub.unsubscribe()


def test_subscribe_dynamic_value_streaming_function():
    import threading
    from a2ui.core.common.events import Signal, AbortSignal

    class StreamingFunctionsCatalog(Catalog):

        def __init__(self):
            super().__init__("stream", "v0_9_1", [], [])
            self.functions["metronome"] = self._metronome

        def _metronome(
            self,
            args: dict[str, Any],
            context: Any,
            abort_signal: AbortSignal | None = None,
        ) -> Any:
            interval = args.get("interval", 0.01)
            stream = Signal("tick 0")
            count = [1]
            stopped = [False]

            def _tick():
                if not stopped[0] and count[0] <= 3:
                    stream.value = f"tick {count[0]}"
                    count[0] += 1
                    if count[0] <= 3:
                        timer = threading.Timer(interval, _tick)
                        timer.start()

            timer = threading.Timer(interval, _tick)
            timer.start()

            if abort_signal:
                abort_signal.add_event_listener(
                    "abort", lambda: stopped.__setitem__(0, True)
                )

            return stream

    data_model = DataModel()
    cat3 = StreamingFunctionsCatalog()
    surface = SurfaceModel("s1", cat3, data_model=data_model)
    ctx = DataContext(surface, path="/")

    expr = {"call": "metronome", "args": {"interval": 0.01}}

    emitted: list[str] = []
    received_event = threading.Event()

    def _on_change(val: str) -> None:
        if val not in emitted:
            emitted.append(val)
        if len(emitted) >= 3:
            received_event.set()

    sub = ctx.subscribe_dynamic_value(expr, _on_change)
    if sub.value:
        emitted.append(sub.value)
    assert sub.value == "tick 0"

    received_event.wait(timeout=2.0)
    sub.unsubscribe()

    assert len(emitted) >= 3
    assert emitted[:3] == ["tick 0", "tick 1", "tick 2"]


def test_data_context_expression_error_dispatching():
    errors: list[dict[str, Any]] = []

    class FailingCatalog(v0_9.BasicCatalog):

        def get_function(self, name: str) -> Any:
            if name == "buggy_fn":
                return lambda args, ctx, abort: 1 / 0
            return super().get_function(name)

    cat4 = FailingCatalog()
    surface = SurfaceModel("s1", cat4)
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    # Calling function that raises DivisionByZero
    res = ctx.resolve_dynamic_value({"call": "buggy_fn"})
    assert res is None
    assert len(errors) == 1
    assert errors[0]["code"] == "EXPRESSION_ERROR"
    assert errors[0]["expression"] == "buggy_fn"
    assert "division by zero" in errors[0]["message"].lower()


def test_data_context_v10_nested_validators_feed_logical_functions():
    """The v1.0 specification's enable-when-valid example, resolved through
    DataContext: ``and(required(terms), or(required(email), required(phone)))``.

    The argument schema is checked against the call as written, where each
    operand is a ``{"@call": ...}``, and the resolved ``ValidationResult``
    values reach ``and``/``or`` without being re-validated as booleans."""
    from a2ui.core.basic_catalog import v1_0

    errors: list[dict[str, Any]] = []
    surface = SurfaceModel("s1", v1_0.BasicCatalog(), data_model=DataModel({}))
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    def required(path: str) -> dict[str, Any]:
        return {"@call": "required", "args": {"value": {"@path": path}}}

    enabled = {
        "@call": "and",
        "args": {
            "values": [
                required("/terms"),
                {
                    "@call": "or",
                    "args": {"values": [required("/email"), required("/phone")]},
                },
            ]
        },
    }

    assert ctx.resolve_dynamic_value(enabled) is False
    surface.data_model.set("/terms", True)
    assert ctx.resolve_dynamic_value(enabled) is False
    surface.data_model.set("/email", "a@b.c")
    assert ctx.resolve_dynamic_value(enabled) is True
    surface.data_model.set("/email", "")
    surface.data_model.set("/phone", "555")
    assert ctx.resolve_dynamic_value(enabled) is True
    assert ctx.resolve_dynamic_value(
        {"@call": "not", "args": {"value": required("/email")}}
    )
    assert errors == []


def _required(value: Any) -> dict[str, Any]:
    return {"@call": "required", "args": {"value": value}}


def test_data_context_v10_coerces_validation_result_to_dynamic_boolean():
    """From v1.0 a ``ValidationResult`` resolved into a ``DynamicBoolean``
    argument is read by its validity, in every function, not only in
    ``and``/``or``/``not``: a dict is truthy, so ``formatNumber`` would
    otherwise group when ``grouping`` is a failing validation."""
    from a2ui.core.basic_catalog import v1_0

    errors: list[dict[str, Any]] = []
    surface = SurfaceModel("s1", v1_0.BasicCatalog(), data_model=DataModel({}))
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    def format_number(grouping: Any) -> dict[str, Any]:
        return {
            "@call": "formatNumber",
            "args": {"value": 1234, "decimals": 0, "grouping": grouping},
        }

    assert ctx.resolve_dynamic_value(format_number(_required(""))) == "1234"
    assert ctx.resolve_dynamic_value(format_number(_required("x"))) == "1,234"
    assert errors == []


def test_data_context_v10_coerces_validation_result_in_document_function():
    """The coercion follows a function schema read from a catalog document,
    where a ``DynamicBoolean`` is a ``$ref`` into the common types."""
    from a2ui.core.catalog import FunctionImplementation

    seen: list[dict[str, Any]] = []

    def echo(args: dict[str, Any], *_: Any) -> dict[str, Any]:
        seen.append(args)
        return args

    schema = {
        "type": "object",
        "properties": {
            "on": {"$ref": "common_types.json#/$defs/DynamicBoolean"},
            "all": {
                "type": "array",
                "items": {"$ref": "common_types.json#/$defs/DynamicBoolean"},
            },
            "payload": {"$ref": "common_types.json#/$defs/DynamicValue"},
        },
        "required": ["on"],
    }
    catalog = Catalog(
        catalog_id="custom",
        protocol_version="1.0",
        functions=[
            FunctionImplementation(
                name="echo", return_type="object", schema=schema, execute=echo
            )
        ],
    )
    errors: list[dict[str, Any]] = []
    surface = SurfaceModel(
        "s1",
        catalog,
        data_model=DataModel({"result": {"valid": False, "message": "no"}}),
    )
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    result = ctx.resolve_dynamic_value({
        "@call": "echo",
        "args": {
            "on": {"@path": "/result"},
            "all": [{"@path": "/result"}, True],
            "payload": {"@path": "/result"},
        },
    })

    assert errors == []
    assert result == {
        "on": False,
        "all": [False, True],
        "payload": {"valid": False, "message": "no"},
    }


def test_data_context_v10_coerces_validation_result_in_optional_list():
    """An optional ``list[DynamicBoolean]`` field is coerced item by item,
    like a required one."""
    from pydantic import Field

    from a2ui.core.catalog import FunctionImplementation
    from a2ui.core.schema.v1_0 import DynamicBoolean, StrictBaseModel

    class NestedFlags(StrictBaseModel):
        inner: DynamicBoolean | None = Field(default=None)

    class FlagsArgs(StrictBaseModel):
        flags: list[DynamicBoolean] | None = Field(default=None)
        flag: DynamicBoolean | None = Field(default=None)
        nested: NestedFlags | None = Field(default=None)

    seen: list[dict[str, Any]] = []

    def echo(args: dict[str, Any], *_: Any) -> dict[str, Any]:
        seen.append(args)
        return args

    catalog = Catalog(
        catalog_id="custom",
        protocol_version="1.0",
        functions=[
            FunctionImplementation(
                name="echo",
                return_type="object",
                schema=FlagsArgs,
                execute=echo,
            )
        ],
    )
    surface = SurfaceModel(
        "s1",
        catalog,
        data_model=DataModel({"bad": {"valid": False}, "good": {"valid": True}}),
    )
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    result = ctx.resolve_dynamic_value({
        "@call": "echo",
        "args": {
            "flags": [{"@path": "/bad"}, True],
            "flag": {"@path": "/good"},
            "nested": {"inner": {"@path": "/bad"}},
        },
    })

    assert errors == []
    assert result == {
        "flags": [False, True],
        "flag": True,
        "nested": {"inner": False},
    }


def test_data_context_v09_coerces_valid_objects_in_dynamic_boolean():
    """In v0.9 as in v1.0, a ``ValidationResult`` object resolved into a
    ``DynamicBoolean`` argument is coerced by its ``valid`` boolean."""
    catalog = v0_9.BasicCatalog()
    surface = SurfaceModel(
        "s1", catalog, data_model=DataModel({"flag": {"valid": False}})
    )
    ctx = DataContext(surface, path="/")

    assert (
        ctx.resolve_dynamic_value({"call": "not", "args": {"value": {"path": "/flag"}}})
        is True
    )


def test_dynamic_boolean_coercion_table_for_properties_and_arguments():
    """Verifies ``coerce_dynamic_boolean`` across every row of the coercion
    table for both component property resolution and function arguments."""
    from a2ui.core.basic_catalog import v1_0
    from a2ui.core.catalog import ComponentApi
    from a2ui.core.schema.v1_0.common_types import DynamicValue

    cases: list[tuple[Any, bool]] = [
        (True, True),
        (False, False),
        ({"valid": True}, True),
        ({"valid": False, "message": "Invalid"}, False),
        ("true", True),
        ("True", True),
        ("TRUE", True),
        ("false", False),
        ("FALSE", False),
        ("hello", False),
        ("", False),
        ("1", False),
        (1, True),
        (-2, True),
        (0.5, True),
        (0, False),
        (0.0, False),
        (float("nan"), False),
        (None, False),
        ({}, False),
        ({"other": 1}, False),
        ({"valid": "yes"}, False),
        ([], False),
        ([True], False),
    ]

    for raw, expected in cases:
        assert coerce_dynamic_boolean(raw) is expected, f"Failed for {raw!r}"

    catalog = v1_0.BasicCatalog()
    surface = SurfaceModel("s1", catalog, data_model=DataModel({"flag": True}))
    comp = ComponentModel(
        "c1",
        "CheckBox",
        catalog,
        {"label": "Flag", "value": {"@path": "/flag"}},
    )
    surface.components_model.add_component(comp)
    comp_ctx = ComponentContext.from_surface(surface, "c1")
    binder = GenericBinder(comp_ctx)
    ctx = DataContext(surface, path="/")

    for raw, expected in cases:
        surface.data_model.set("/flag", raw)
        assert binder.snapshot["value"] is expected, f"Property failed for {raw!r}"
        if isinstance(raw, float) and raw != raw:
            continue
        assert ctx.resolve_dynamic_value(
            {"@call": "not", "args": {"value": {"@path": "/flag"}}}
        ) is (not expected), f"Argument failed for {raw!r}"

    class _PolymorphicBox(StrictBaseModel):
        id: str
        component: str
        any_val: DynamicValue

    custom_cat = Catalog(
        "custom", "1.0", components=[ComponentApi("PolyBox", _PolymorphicBox)]
    )
    poly_surface = SurfaceModel("s2", custom_cat, data_model=DataModel({"v": "hello"}))
    poly_comp = ComponentModel(
        "p1", "PolyBox", custom_cat, {"any_val": {"@path": "/v"}}
    )
    poly_surface.components_model.add_component(poly_comp)
    poly_binder = GenericBinder(ComponentContext.from_surface(poly_surface, "p1"))
    assert poly_binder.snapshot["any_val"] == "hello"
    poly_surface.data_model.set("/v", 42)
    assert poly_binder.snapshot["any_val"] == 42


def test_data_context_validates_arguments_as_written():
    """An argument the schema does not declare is rejected before resolution."""
    from a2ui.core.basic_catalog import v1_0

    errors: list[dict[str, Any]] = []
    surface = SurfaceModel("s1", v1_0.BasicCatalog(), data_model=DataModel({}))
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    result = ctx.resolve_dynamic_value(
        {"@call": "not", "args": {"value": True, "bogus": {"@path": "/x"}}}
    )

    assert result is None
    assert len(errors) == 1
    assert errors[0]["code"] == "EXPRESSION_ERROR"
    assert errors[0]["expression"] == "not"
    assert "bogus" in errors[0]["message"]


def test_data_context_index_function_on_surface_without_default_catalog():
    """@index belongs to no catalog, so it runs without a default catalog."""
    surface = SurfaceModel("s1", None, protocol_version="1.0")
    ctx = DataContext(surface, path="/items/2")

    value = ctx.resolve_dynamic_value({"@call": "@index", "args": {"offset": 1}})

    assert value == 3


@pytest.mark.parametrize("catalog_id", ["any-id", "", None, 5])
def test_data_context_system_function_naming_catalog_is_expression_error(
    catalog_id: Any,
):
    """A v1.0 system call that names a catalog, with any value, is not run."""
    errors: list[dict[str, Any]] = []
    surface = SurfaceModel("s1", BasicCatalog("1.0"))
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/items/2")

    value = ctx.resolve_dynamic_value({"@call": "@index", "catalogId": catalog_id})

    assert value is None
    assert len(errors) == 1
    assert errors[0]["code"] == "EXPRESSION_ERROR"
    assert errors[0]["expression"] == "@index"
    assert "must not name a catalogId" in errors[0]["message"]


def test_data_context_system_function_without_catalog_id_still_runs():
    """Only a present catalogId key makes a system call malformed."""
    errors: list[dict[str, Any]] = []
    surface = SurfaceModel("s1", BasicCatalog("1.0"))
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/items/2")

    assert ctx.resolve_dynamic_value({"@call": "@index"}) == 2
    assert errors == []


def _allowed_callers_context(
    allowed_callers: str,
) -> tuple[DataContext, list[str], list[dict[str, Any]]]:
    """A v1.0 context whose catalog has a `lookup` function with the given
    `allowedCallers`, and the calls that reached its body and the errors the
    surface reported."""
    calls: list[str] = []
    errors: list[dict[str, Any]] = []

    def lookup(args: dict[str, Any], ctx: Any, abort: Any) -> str:
        calls.append("lookup")
        return "secret"

    fn = FunctionImplementation(
        name="lookup",
        return_type="string",
        execute=lookup,
        allowed_callers=allowed_callers,  # type: ignore[arg-type]
    )
    surface = SurfaceModel(
        "s1", Catalog("test", protocol_version="1.0", functions=[fn])
    )
    surface.on_error.subscribe(lambda err: errors.append(err))
    return DataContext(surface, path="/"), calls, errors


def test_data_context_refuses_agent_only_function_in_binding_and_action():
    """An agentOnly function is restricted to agent-initiated
    callRendererFunction, so a binding or an action that calls it is reported
    as an EXPRESSION_ERROR and its body never runs."""
    ctx, calls, errors = _allowed_callers_context("agentOnly")

    assert ctx.resolve_dynamic_value({"@call": "lookup", "args": {}}) is None
    assert ctx.resolve_action({"functionCall": {"@call": "lookup", "args": {}}}) is None

    assert calls == []
    assert [(e["code"], e["expression"]) for e in errors] == [
        ("EXPRESSION_ERROR", "lookup"),
        ("EXPRESSION_ERROR", "lookup"),
    ]
    for err in errors:
        assert "cannot be called by renderer (allowedCallers is agentOnly)" in (
            err["message"]
        )


def test_data_context_runs_renderer_or_agent_function_in_binding_and_action():
    ctx, calls, errors = _allowed_callers_context("rendererOrAgent")

    assert ctx.resolve_dynamic_value({"@call": "lookup", "args": {}}) == "secret"
    assert (
        ctx.resolve_action({"functionCall": {"@call": "lookup", "args": {}}})
        == "secret"
    )

    assert calls == ["lookup", "lookup"]
    assert errors == []


def test_surface_model_protocol_version():
    """The protocol version defaults to the default catalog's, else is explicit."""
    from a2ui.core.basic_catalog import v1_0

    assert SurfaceModel("s1", v1_0.BasicCatalog()).protocol_version == (
        v1_0.BasicCatalog().protocol_version
    )
    no_default = SurfaceModel("s2", None, protocol_version="1.0")
    assert no_default.default_catalog is None
    assert no_default.protocol_version == "1.0"
    assert no_default.available_catalogs == {}


def test_data_context_catalog_and_missing_function_error_dispatch():
    errors: list[dict[str, Any]] = []
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    surface.on_error.subscribe(lambda err: errors.append(err))
    ctx = DataContext(surface, path="/")

    # 1. Non-existent function name in catalog
    res1 = ctx.resolve_dynamic_value({"call": "nonExistentFunction"})
    assert res1 is None
    assert len(errors) == 1
    assert errors[0]["code"] == "EXPRESSION_ERROR"
    assert errors[0]["expression"] == "nonExistentFunction"
    assert "Unrecognized function" in errors[0]["message"]

    # 2. Non-existent catalog ID (a call names its own catalog from v1.0)
    v10_surface = SurfaceModel("s3", BasicCatalog("1.0"))
    v10_surface.on_error.subscribe(lambda err: errors.append(err))
    res2 = DataContext(v10_surface, path="/").resolve_dynamic_value({
        "@call": "formatString",
        "catalogId": "unknown_catalog_id",
        "args": {"value": "test"},
    })
    assert res2 is None
    assert len(errors) == 2
    assert errors[1]["code"] == "CATALOG_ERROR"
    assert "Catalog not found" in errors[1]["message"]

    # 3. Function missing in catalog implementation
    class MissingFnCatalog(v0_9.BasicCatalog):

        def get_function(self, name: str) -> Any:
            return None

    mock_surface = SurfaceModel("s2", MissingFnCatalog())
    mock_errors: list[dict[str, Any]] = []
    mock_surface.on_error.subscribe(lambda err: mock_errors.append(err))
    mock_ctx = DataContext(mock_surface, path="/")
    res3 = mock_ctx.resolve_dynamic_value({
        "call": "formatString",
        "args": {"value": "test"},
    })
    assert res3 is None
    assert len(mock_errors) == 1
    assert mock_errors[0]["code"] == "EXPRESSION_ERROR"
    assert "not found in catalog" in mock_errors[0]["message"]


def test_generic_binder_two_way_setters():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"form": {"firstName": "Alice"}})
    comp = ComponentModel(
        "input_1",
        "TextInput",
        cat,
        {"value": {"path": "/form/firstName"}},
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dynamic_schema = {
        "type": "object",
        "properties": {
            "value": {"$ref": "common_types.json#/$defs/DynamicString"},
        },
    }
    binder = GenericBinder(context, schema=dynamic_schema)

    assert binder.current_props["value"] == "Alice"
    assert "setValue" in binder.current_props
    assert callable(binder.current_props["setValue"])

    # Call generated two-way setter
    binder.current_props["setValue"]("Bob")
    assert data_model.get("/form/firstName") == "Bob"
    assert binder.current_props["value"] == "Bob"
    binder.dispose()


def test_generic_binder_action_closure():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"user": {"id": "u123", "role": "admin"}})
    comp = ComponentModel(
        "btn_submit",
        "Button",
        cat,
        {
            "onClick": {
                "event": {
                    "name": "submit_form",
                    "context": {"userId": {"path": "/user/id"}},
                }
            }
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    action_schema = {
        "type": "object",
        "properties": {
            "onClick": {"$ref": "common_types.json#/$defs/Action"},
        },
    }
    binder = GenericBinder(context, schema=action_schema)

    assert "onClick" in binder.current_props
    assert callable(binder.current_props["onClick"])

    # Invoke action closure
    binder.current_props["onClick"]()
    assert len(dispatched_actions) == 1
    assert dispatched_actions[0]["name"] == "submit_form"
    assert dispatched_actions[0]["context"] == {"userId": "u123"}
    assert dispatched_actions[0]["sourceComponentId"] == "btn_submit"
    binder.dispose()


def test_generic_binder_action_closure_returns_dispatch_result():
    cat = BasicCatalog("0.9")
    comp = ComponentModel(
        "btn_submit",
        "Button",
        cat,
        {"onClick": {"event": {"name": "submit_form"}}},
    )
    surface = SurfaceModel("s1", cat)
    ctx = DataContext(surface, path="/")
    captured = []

    def custom_dispatch(action: dict[str, Any], component_id: str) -> str:
        captured.append((action, component_id))
        return "dispatched_result"

    context = ComponentContext(comp, ctx, dispatch_action_callback=custom_dispatch)
    binder = GenericBinder(
        context,
        schema={"properties": {"onClick": {"$ref": "common_types.json#/$defs/Action"}}},
    )
    result = binder.current_props["onClick"]()
    assert result == "dispatched_result"
    assert len(captured) == 1
    binder.dispose()


def test_generic_binder_function_call_action_closure():
    executed_calls: list[dict[str, Any]] = []

    def mock_submit(args: dict[str, Any]) -> str:
        executed_calls.append(args)
        return "order_placed"

    from a2ui.core.catalog import FunctionImplementation

    func_impl = FunctionImplementation(
        name="submitOrder",
        execute=mock_submit,
        # The argument schema describes the call as written, so a bound
        # argument is a DynamicString, not a plain string.
        schema=_OrderArgs,
        return_type="string",
    )
    cat = BasicCatalog("0.9")
    cat.functions["submitOrder"] = func_impl
    data_model = DataModel({"order": {"id": "ORD-123"}})
    comp = ComponentModel(
        "btn_order",
        "Button",
        cat,
        {
            "onClick": {
                "functionCall": {
                    "call": "submitOrder",
                    "args": {"orderId": {"path": "/order/id"}},
                }
            }
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    action_schema = {
        "type": "object",
        "properties": {
            "onClick": {"$ref": "common_types.json#/$defs/Action"},
        },
    }
    binder = GenericBinder(context, schema=action_schema)

    # Invoking action closure should execute catalog function locally with resolved args
    # and MUST NOT emit an on_action event.
    res = binder.current_props["onClick"]()
    assert res == "order_placed"
    assert len(executed_calls) == 1
    assert executed_calls[0] == {"orderId": "ORD-123"}
    assert len(dispatched_actions) == 0

    binder.dispose()


def test_generic_binder_unwrapped_call_action_closure():
    executed_calls: list[dict[str, Any]] = []

    def mock_submit(args: dict[str, Any]) -> str:
        executed_calls.append(args)
        return "direct_done"

    from a2ui.core.catalog import FunctionImplementation

    func_impl = FunctionImplementation(
        name="submitDirect",
        execute=mock_submit,
        schema=_OrderArgs,
        return_type="string",
    )
    cat = BasicCatalog("0.9")
    cat.functions["submitDirect"] = func_impl
    data_model = DataModel({"order": {"id": "ORD-456"}})
    comp = ComponentModel(
        "btn_direct",
        "Button",
        cat,
        {
            "onClick": {
                "call": "submitDirect",
                "args": {"orderId": {"path": "/order/id"}},
            }
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    action_schema = {
        "type": "object",
        "properties": {
            "onClick": {"$ref": "common_types.json#/$defs/Action"},
        },
    }
    binder = GenericBinder(context, schema=action_schema)

    res = binder.current_props["onClick"]()
    assert res == "direct_done"
    assert len(executed_calls) == 1
    assert executed_calls[0] == {"orderId": "ORD-456"}
    assert len(dispatched_actions) == 0

    binder.dispose()


def test_generic_binder_direct_name_action_with_user_message():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"msg": "Feedback submitted"})
    comp = ComponentModel(
        "btn_feedback",
        "Button",
        cat,
        {
            "onClick": {
                "name": "sendFeedback",
                "userMessage": {"path": "/msg"},
            }
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    action_schema = {
        "type": "object",
        "properties": {
            "onClick": {"$ref": "common_types.json#/$defs/Action"},
        },
    }
    binder = GenericBinder(context, schema=action_schema)

    binder.current_props["onClick"]()
    assert len(dispatched_actions) == 1
    assert dispatched_actions[0]["name"] == "sendFeedback"
    assert dispatched_actions[0]["userMessage"] == "Feedback submitted"

    binder.dispose()


def test_generic_binder_schema_driven_custom_checkable_property():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"username": ""})
    comp = ComponentModel(
        "username_input",
        "CustomInput",
        cat,
        {
            "customValidators": [{
                "condition": {
                    "call": "required",
                    "args": {"value": {"path": "/username"}},
                },
                "message": "Username is required",
            }]
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    custom_schema = {
        "type": "object",
        "properties": {
            "customValidators": {
                "type": "array",
                "items": {"$ref": "common_types.json#/$defs/CheckRule"},
            }
        },
    }
    binder = GenericBinder(context, schema=custom_schema)

    # Note: Property name is customValidators, NOT 'checks'
    assert binder.current_props["isValid"] is False
    assert binder.current_props["validationErrors"] == ["Username is required"]
    assert binder.current_props["validationResult"]["valid"] is False

    data_model.set("/username", "valid_user")
    assert binder.current_props["isValid"] is True
    assert binder.current_props["validationErrors"] == []
    binder.dispose()


def test_generic_binder_empty_key_property_does_not_crash_setter_generation():
    cat = BasicCatalog("0.9")
    data_model = DataModel()
    comp = ComponentModel(
        "comp_empty_key",
        "CustomComp",
        cat,
        {"": {"path": "/empty"}},
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    # Should not raise IndexError on empty key
    binder = GenericBinder(context)
    assert "" in binder.current_props
    binder.dispose()


def test_generic_binder_nested_checkable_does_not_pollute_root_props():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"form": {"field": "valid"}})
    comp = ComponentModel(
        "nested_form",
        "FormComp",
        cat,
        {
            "topLevel": "safe",
            "section": {
                "fieldVal": {"path": "/form/field"},
                "checks": [{
                    "condition": {
                        "call": "required",
                        "args": {"value": {"path": "/form/field"}},
                    },
                    "message": "Field required",
                }],
            },
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    binder = GenericBinder(context)
    # Root props should not be polluted by section's internal properties
    assert binder.current_props["topLevel"] == "safe"
    assert "fieldVal" not in binder.current_props
    assert binder.current_props["section"]["isValid"] is True

    # Mutate the nested dynamic property value
    data_model.set("/form/field", "updated_value")
    # Verify the nested property is updated and root remains unpolluted
    assert binder.current_props["section"]["fieldVal"] == "updated_value"
    assert "fieldVal" not in binder.current_props
    binder.dispose()


def test_generic_binder_nested_list_dynamic_update():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"items": ["initial"]})
    comp = ComponentModel(
        "list_comp",
        "ListComp",
        cat,
        {"items": [{"path": "/items/0"}]},
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    binder = GenericBinder(context)
    assert binder.current_props["items"][0] == "initial"

    data_model.set("/items/0", "updated")
    assert binder.current_props["items"][0] == "updated"
    assert "0" not in binder.current_props
    binder.dispose()


def test_generic_binder_binds_action_inside_list_item():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"card": {"id": "c1"}})
    comp = ComponentModel(
        "carousel",
        "Carousel",
        cat,
        {
            "items": [{
                "name": "first",
                "action": {
                    "event": {
                        "name": "open_card",
                        "context": {"cardId": {"path": "/card/id"}},
                    }
                },
            }]
        },
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    schema = {
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "action": {"$ref": "common_types.json#/$defs/Action"},
                    },
                },
            },
        },
    }
    binder = GenericBinder(context, schema=schema)

    item = binder.current_props["items"][0]
    assert item["name"] == "first"
    assert callable(item["action"])

    item["action"]()
    assert len(dispatched_actions) == 1
    assert dispatched_actions[0]["name"] == "open_card"
    assert dispatched_actions[0]["context"] == {"cardId": "c1"}
    assert dispatched_actions[0]["sourceComponentId"] == "carousel"
    binder.dispose()


def test_generic_binder_keeps_undeclared_values_with_an_event_key_as_plain_values():
    cat = BasicCatalog("0.9")
    comp = ComponentModel(
        "select",
        "Select",
        cat,
        {
            "label": "Pick",
            "event": "picked",
            "functionCall": "pick",
            "selected": {"label": "Red", "event": "red"},
            "options": [
                {"label": "Red", "event": "red"},
                {"label": "Blue", "functionCall": "blue"},
            ],
        },
    )
    surface = SurfaceModel("s1", cat)
    context = ComponentContext(comp, DataContext(surface, path="/"))

    binder = GenericBinder(context, schema={"type": "object", "properties": {}})

    assert binder.current_props["label"] == "Pick"
    assert binder.current_props["event"] == "picked"
    assert binder.current_props["functionCall"] == "pick"
    assert binder.current_props["selected"] == {"label": "Red", "event": "red"}
    assert binder.current_props["options"] == [
        {"label": "Red", "event": "red"},
        {"label": "Blue", "functionCall": "blue"},
    ]
    binder.dispose()


def test_generic_binder_binds_undeclared_inline_actions():
    cat = BasicCatalog("0.9")
    comp = ComponentModel(
        "select",
        "Select",
        cat,
        {
            "onPick": {"event": {"name": "picked"}},
            "onRun": {"functionCall": {"call": "now", "args": {}}},
        },
    )
    surface = SurfaceModel("s1", cat)
    context = ComponentContext(comp, DataContext(surface, path="/"))
    dispatched_actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(lambda act: dispatched_actions.append(act))

    binder = GenericBinder(context, schema={"type": "object", "properties": {}})

    assert callable(binder.current_props["onRun"])
    binder.current_props["onPick"]()
    assert [action["name"] for action in dispatched_actions] == ["picked"]
    binder.dispose()


def test_data_context_resolve_action_resolves_user_message():
    cat = BasicCatalog("0.9")
    data_model = DataModel({"inputMsg": "Hello Agent"})
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")

    action = {
        "event": {
            "name": "send",
            "context": {"x": 10},
            "userMessage": {"path": "/inputMsg"},
        }
    }
    resolved = ctx.resolve_action(action)
    assert resolved["event"]["userMessage"] == "Hello Agent"
    assert resolved["event"]["context"]["x"] == 10

    dispatched = []
    surface.on_action.subscribe(lambda a: dispatched.append(a))
    surface.dispatch_action(resolved, "btn1")
    assert len(dispatched) == 1
    assert dispatched[0]["name"] == "send"
    assert dispatched[0]["userMessage"] == "Hello Agent"
    assert dispatched[0]["context"]["x"] == 10


def test_data_context_deduplicated_on_warning_and_warnings_warn():
    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    surface_warnings: list[dict[str, Any]] = []
    surface.on_warning.subscribe(lambda w: surface_warnings.append(w))

    ctx = DataContext(surface, path="/")
    nested_ctx = ctx.nested("items/0")

    with pytest.warns(MissingDataBindingWarning):
        assert ctx.resolve_dynamic_value({"path": "/missing/field"}) is None
    assert len(surface_warnings) == 1
    assert surface_warnings[0]["code"] == "MISSING_DATA_BINDING"
    assert surface_warnings[0]["path"] == "/missing/field"
    assert surface_warnings[0]["surfaceId"] == "s1"

    # Second resolution of same path still emits Python warning, but surface.on_warning is deduplicated
    with pytest.warns(MissingDataBindingWarning):
        assert nested_ctx.resolve_dynamic_value({"path": "/missing/field"}) is None
    assert len(surface_warnings) == 1

    # Different missing path via subscribe_dynamic_value emits both
    with pytest.warns(MissingDataBindingWarning):
        sub = ctx.subscribe_dynamic_value({"path": "/another/missing"}, lambda _: None)
        sub.unsubscribe()
    assert len(surface_warnings) == 2
    assert surface_warnings[1]["path"] == "/another/missing"


def test_data_context_max_function_call_args_limit():
    from a2ui.core.validation.payload_validator import MAX_FUNCTION_CALL_ARGS

    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(lambda e: errors.append(e))

    ctx = DataContext(surface, path="/")
    too_many_args = {f"arg_{i}": i for i in range(MAX_FUNCTION_CALL_ARGS + 1)}
    res = ctx.resolve_dynamic_value({"call": "formatString", "args": too_many_args})
    assert res is None
    assert len(errors) == 1
    assert "exceeds maximum allowed arguments count" in errors[0]["message"]


def test_data_context_execute_function_exceeds_max_args():
    from a2ui.core.exceptions import A2uiExpressionError
    from a2ui.core.validation.payload_validator import MAX_FUNCTION_CALL_ARGS

    cat = BasicCatalog("0.9")
    surface = SurfaceModel("s1", cat)
    ctx = DataContext(surface, path="/")

    errors_dispatched: list[dict[str, Any]] = []
    surface.on_error.subscribe(lambda e: errors_dispatched.append(e))

    oversized_args = {f"arg_{i}": i for i in range(MAX_FUNCTION_CALL_ARGS + 1)}
    result = ctx._execute_function("dummy_fn", oversized_args)
    assert result is None

    assert len(errors_dispatched) == 1
    assert errors_dispatched[0]["code"] == "EXPRESSION_ERROR"
    assert "exceeds maximum allowed arguments count" in errors_dispatched[0]["message"]
    assert errors_dispatched[0]["surfaceId"] == "s1"

    # When surface has no error dispatcher, it re-raises
    ctx.surface = None  # type: ignore[assignment]
    with pytest.raises(
        A2uiExpressionError, match="exceeds maximum allowed arguments count"
    ):
        ctx._execute_function("dummy_fn", oversized_args)


def test_generic_binder_v10_literal_path_no_setter():
    # In v1.0, {"path": "/x"} is literal data and must not get a setter writing to /x
    from a2ui.core.basic_catalog.v1_0 import BasicCatalog as BasicCatalogV10

    cat = BasicCatalogV10()
    data_model = DataModel({"x": "initial"})
    comp = ComponentModel(
        "custom1",
        "CustomCard",
        cat,
        {"details": {"path": "/x"}},
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    ctx = DataContext(surface, path="/")
    context = ComponentContext(comp, ctx)

    schema = {
        "type": "object",
        "properties": {
            "details": {"type": "object"},
        },
    }
    binder = GenericBinder(context, schema=schema)
    assert "setDetails" not in binder.current_props
    binder.dispose()


def test_adapt_ast_part_for_v10_preserves_arg_names():
    from a2ui.core.basic_catalog.v1_0.function_impls import (
        _adapt_ast_part_for_v10,
    )

    part = {
        "call": "myFunction",
        "args": {
            "path": "/x",
            "nested": {"path": "/y"},
        },
    }
    adapted = _adapt_ast_part_for_v10(part)
    assert adapted == {
        "@call": "myFunction",
        "args": {
            "path": "/x",
            "nested": {"@path": "/y"},
        },
    }


def test_generic_binder_binds_catalog_defined_dynamic_defs():
    """A `$ref` to a catalog-defined dynamic def (e.g. `DynamicDate`) binds."""
    cat = BasicCatalog("0.9")
    data_model = DataModel({"form": {"date": {"year": 2024, "month": 5, "day": 1}}})
    comp = ComponentModel(
        "picker", "DatePicker", cat, {"value": {"path": "/form/date"}}
    )
    surface = SurfaceModel("s1", cat, data_model=data_model)
    context = ComponentContext(comp, DataContext(surface, path="/"))

    common_types = "https://a2ui.org/specification/v0_9/common_types.json"
    date_schema = {
        "type": "object",
        "properties": {"value": {"$ref": "#/$defs/DynamicDate"}},
        "$defs": {
            "DynamicDate": {
                "oneOf": [
                    {
                        "type": "object",
                        "properties": {"year": {"type": "integer"}},
                    },
                    {"$ref": f"{common_types}#/$defs/DataBinding"},
                    {
                        "allOf": [
                            {"$ref": f"{common_types}#/$defs/FunctionCall"},
                            {"properties": {"returnType": {"const": "object"}}},
                        ]
                    },
                ]
            }
        },
    }
    binder = GenericBinder(context, schema=date_schema)

    assert binder.current_props["value"] == {"year": 2024, "month": 5, "day": 1}
    assert callable(binder.current_props.get("setValue"))
    binder.dispose()


def _boom(args: dict[str, Any], ctx: Any = None, abort: Any = None) -> Any:
    raise RuntimeError("boom")


def _action_button(
    action: dict[str, Any],
) -> tuple[GenericBinder, SurfaceModel]:
    from a2ui.core.basic_catalog import v1_0

    cat = v1_0.BasicCatalog()
    cat.functions["boom"] = FunctionImplementation(name="boom", execute=_boom)
    surface = SurfaceModel("s1", cat)
    comp = ComponentModel("b1", "Button", cat, {"child": "t", "action": action})
    return (
        GenericBinder(ComponentContext(comp, DataContext(surface, "/"))),
        surface,
    )


def test_generic_binder_action_closure_classifies_local_errors_as_execution():
    """A local function that raises in an action closure is an EXECUTION_ERROR."""
    binder, surface = _action_button({"functionCall": {"@call": "boom", "args": {}}})
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)

    assert binder.current_props["action"]() is None
    assert [e["code"] for e in errors] == ["EXECUTION_ERROR"]


def test_event_action_local_error_is_execution_error():
    binder, surface = _action_button(
        {
            "event": {
                "name": "go",
                "context": {"x": {"@call": "boom", "args": {}}},
            }
        }
    )
    errors: list[dict[str, Any]] = []
    actions: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)
    surface.on_action.subscribe(actions.append)

    binder.current_props["action"]()
    assert [e["code"] for e in errors] == ["EXECUTION_ERROR"]
    assert actions == []


@pytest.mark.asyncio
async def test_generic_binder_action_closure_returns_no_pending_object():
    import asyncio

    binder, surface = _action_button(
        {"functionCall": {"@call": "remoteFn", "args": {}}}
    )
    loop = asyncio.get_running_loop()
    surface.agent_function_caller = lambda call: loop.create_future()

    result = binder.current_props["action"]()
    assert result is None, "the closure returns the current value, not a signal"


@pytest.mark.asyncio
async def test_agent_rpc_error_dispatches_expression_error_with_function_call_id():
    import asyncio
    from a2ui.core.exceptions import A2uiRpcError

    binder, surface = _action_button(
        {"functionCall": {"@call": "remoteFn", "args": {}}}
    )
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[Any] = loop.create_future()
    surface.agent_function_caller = lambda call: fut

    assert binder.current_props["action"]() is None
    fut.set_exception(
        A2uiRpcError(
            "Agent function error [EXECUTION_ERROR]: remote boom",
            function_call_id="call-test-123",
            code="EXECUTION_ERROR",
        )
    )
    for _ in range(5):
        await asyncio.sleep(0)

    assert len(errors) == 1
    assert errors[0]["code"] == "EXPRESSION_ERROR"
    assert errors[0]["functionCallId"] == "call-test-123"
    assert "surfaceId" not in errors[0]
    assert errors[0]["expression"] == "remoteFn"
    binder.dispose()


def test_v10_format_string_template_calls_inherit_catalog_and_preserve_index():
    basic_cat = v1_0.BasicCatalog()
    surface = SurfaceModel(
        "s1",
        default_catalog=None,
        available_catalogs={basic_cat.catalog_id: basic_cat},
        protocol_version="1.0",
    )
    surface.data_model.set("/", {"items": ["alpha", "beta"]})
    ctx = DataContext(surface, path="/items/1", index=1)
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)

    res = ctx.resolve_dynamic_value({
        "@call": "formatString",
        "catalogId": basic_cat.catalog_id,
        "args": {
            "value": (
                "Item ${@index()}:"
                " ${pluralize(value: 2, one: 'drop', other: 'drops')}"
                " (${not(value: not(value: true))})"
            )
        },
    })
    assert res == "Item 1: drops (true)"
    assert errors == []

    # Even when the surface defines a non-matching default catalog, template calls
    # follow the catalog that formatString resolved to.
    custom_default = Catalog("custom-default", protocol_version="1.0")
    mixed_surface = SurfaceModel(
        "s-mixed",
        default_catalog=custom_default,
        available_catalogs={
            custom_default.catalog_id: custom_default,
            basic_cat.catalog_id: basic_cat,
        },
        protocol_version="1.0",
    )
    mixed_ctx = DataContext(mixed_surface, path="/")
    mixed_errors: list[dict[str, Any]] = []
    mixed_surface.on_error.subscribe(mixed_errors.append)
    assert (
        mixed_ctx.resolve_dynamic_value({
            "@call": "formatString",
            "catalogId": basic_cat.catalog_id,
            "args": {
                "value": "Count: ${pluralize(value: 2, one: 'drop', other: 'drops')}"
            },
        })
        == "Count: drops"
    )
    assert mixed_errors == []

    scoped_ctx = ctx.with_active_catalog_id(basic_cat.catalog_id)
    assert scoped_ctx.active_catalog_id == basic_cat.catalog_id
    assert scoped_ctx.index == 1
    assert ctx.active_catalog_id is None

    # Defensive parent attribute lookup when parent is a stub/mock without active_catalog_id.
    stub_ctx = DataContext(surface, path="/")
    stub_ctx.parent = object()  # type: ignore[assignment]
    assert stub_ctx.active_catalog_id is None
    stub_ctx.parent = MagicMock()
    assert stub_ctx.active_catalog_id is None
    assert (
        stub_ctx.resolve_dynamic_value(
            {"@call": "fn", "catalogId": "missing-cat", "args": {}}
        )
        is None
    )

    # An inner active catalog scope stops ancestor _active_catalog lookup.
    rpc_only_cat = Catalog(
        "rpc-only-cat",
        protocol_version="1.0",
        functions=[
            FunctionImplementation(
                name="rpcHelper",
                execute=lambda args, context=None, *_: "from-rpc",
            )
        ],
    )
    rpc_scoped = mixed_ctx.with_active_catalog_id("rpc-only-cat", catalog=rpc_only_cat)
    inner_scoped = rpc_scoped.nested("/sub", index=0).with_active_catalog_id(
        custom_default.catalog_id, catalog=custom_default
    )
    mixed_errors.clear()
    assert (
        inner_scoped.resolve_dynamic_value(
            {"@call": "rpcHelper", "catalogId": "rpc-only-cat", "args": {}}
        )
        is None
    )
    assert len(mixed_errors) == 1
    assert mixed_errors[0]["code"] == "CATALOG_ERROR"

    assert _adapt_ast_part_for_v10(
        {
            "@call": "fn",
            "catalogId": "explicit-cat",
            "args": {"x": {"path": "/a"}},
            "returnType": "any",
        },
        "inherited-cat",
    ) == {
        "@call": "fn",
        "catalogId": "explicit-cat",
        "args": {"x": {"@path": "/a"}},
    }


def test_direct_data_binding_and_function_call_schemas() -> None:
    """Direct DataBinding and FunctionCall property schemas resolve dynamically."""
    cat = Catalog(
        "direct-cat",
        protocol_version="1.0",
        functions=[
            FunctionImplementation(
                name="shout",
                execute=lambda args, context=None, *_: f"{args['label']}!",
            )
        ],
    )
    surface = SurfaceModel("s1", cat, protocol_version="1.0")
    surface.data_model.set("/name", "Ada")
    comp = ComponentModel(
        "c1",
        "Probe",
        cat,
        {
            "binding": {"@path": "/name"},
            "computed": {"@call": "shout", "args": {"label": {"@path": "/name"}}},
        },
    )
    surface.components_model.add_component(comp)
    schema = {
        "type": "object",
        "properties": {
            "binding": {"$ref": "common_types.json#/$defs/DataBinding"},
            "computed": {"$ref": "common_types.json#/$defs/FunctionCall"},
        },
    }
    binder = GenericBinder(
        ComponentContext(comp, DataContext(surface, path="/")),
        schema=schema,
        expand_templates=True,
    )
    assert binder.current_props["binding"] == "Ada"
    assert binder.current_props["computed"] == "Ada!"
    binder.current_props["setBinding"]("Grace")
    assert surface.data_model.get("/name") == "Grace"
    assert binder.current_props["binding"] == "Grace"
    assert binder.current_props["computed"] == "Grace!"
    binder.dispose()


def test_constrained_function_call_and_boolean_union() -> None:
    """allOf-constrained FunctionCall branches resolve dynamically and coerce booleans."""
    cat = Catalog(
        "constrained-cat",
        protocol_version="1.0",
        functions=[
            FunctionImplementation(
                name="is_ready",
                execute=lambda args, context=None, *_: bool(args.get("ready")),
            )
        ],
    )
    surface = SurfaceModel("s1", cat, protocol_version="1.0")
    surface.data_model.set("/ready", True)
    surface.data_model.set("/validation", {"valid": False, "message": "No"})
    constrained_fn_schema = {
        "allOf": [
            {"$ref": "common_types.json#/$defs/FunctionCall"},
            {"properties": {"returnType": {"const": "boolean"}}},
        ]
    }
    comp = ComponentModel(
        "c1",
        "Probe",
        cat,
        {
            "direct": {
                "@call": "is_ready",
                "args": {"ready": {"@path": "/ready"}},
                "returnType": "boolean",
            },
            "flag": {"@path": "/validation"},
            "computed_flag": {
                "@call": "is_ready",
                "args": {"ready": {"@path": "/ready"}},
                "returnType": "boolean",
            },
        },
    )
    surface.components_model.add_component(comp)
    schema = {
        "type": "object",
        "properties": {
            "direct": constrained_fn_schema,
            "flag": {
                "oneOf": [
                    {"type": "boolean"},
                    constrained_fn_schema,
                ]
            },
            "computed_flag": {
                "oneOf": [
                    {"type": "boolean"},
                    {"$ref": "common_types.json#/$defs/DataBinding"},
                    constrained_fn_schema,
                ]
            },
        },
    }
    binder = GenericBinder(
        ComponentContext(comp, DataContext(surface, path="/")),
        schema=schema,
        expand_templates=True,
    )
    assert binder.current_props["direct"] is True
    assert binder.current_props["flag"] is False
    assert binder.current_props["computed_flag"] is True
    surface.data_model.set("/ready", False)
    assert binder.current_props["direct"] is False
    assert binder.current_props["computed_flag"] is False
    binder.dispose()


def test_v10_child_list_template_uses_path_only() -> None:
    """v1.0 ChildList templates resolve plain path and ignore non-spec @path."""
    cat = Catalog("tpl-cat", protocol_version="1.0")
    surface = SurfaceModel("s1", cat, protocol_version="1.0")
    surface.data_model.set("/items", [{"label": "A"}, {"label": "B"}])
    schema = {
        "type": "object",
        "properties": {
            "children": {"$ref": "common_types.json#/$defs/ChildList"},
            "invalidChildren": {"$ref": "common_types.json#/$defs/ChildList"},
        },
    }
    comp = ComponentModel(
        "c1",
        "Container",
        cat,
        {
            "children": {"componentId": "row", "path": "/items"},
            "invalidChildren": {"componentId": "row", "@path": "/items"},
        },
    )
    surface.components_model.add_component(comp)
    binder = GenericBinder(
        ComponentContext(comp, DataContext(surface, path="/")),
        schema=schema,
        expand_templates=True,
    )
    assert binder.current_props["children"] == [
        {"id": "row", "basePath": "/items/0"},
        {"id": "row", "basePath": "/items/1"},
    ]
    assert binder.current_props["invalidChildren"] == {
        "componentId": "row",
        "@path": "/items",
    }
    binder.dispose()


def test_data_model_cascade_coalesces_binder_and_node_updates() -> None:
    """Updating a parent path coalesces multi-binding notifications into one update."""
    from a2ui.core.resolution import NodeResolver

    cat = Catalog.from_json(
        {
            "catalogId": "cascade-cat",
            "components": {
                "Pair": {
                    "type": "object",
                    "properties": {
                        "first": {"$ref": "common_types.json#/$defs/DynamicString"},
                        "second": {"$ref": "common_types.json#/$defs/DynamicString"},
                    },
                },
            },
        },
        protocol_version="1.0",
    )
    surface = SurfaceModel("s1", cat, protocol_version="1.0")
    surface.data_model.set("/form", {"a": "A1", "b": "B1"})
    comp = ComponentModel(
        "root",
        "Pair",
        cat,
        {
            "first": {"@path": "/form/a"},
            "second": {"@path": "/form/b"},
        },
    )
    surface.components_model.add_component(comp)

    binder = GenericBinder(ComponentContext(comp, DataContext(surface, path="/")))
    binder_updates: list[tuple[Any, Any]] = []
    binder.subscribe(
        lambda props: binder_updates.append((props.get("first"), props.get("second")))
    )
    assert binder_updates == [("A1", "B1")]
    binder_updates.clear()

    resolver = NodeResolver(surface)
    root = resolver.root
    assert root is not None
    assert (root.props["first"].value, root.props["second"].value) == ("A1", "B1")
    node_updates: list[tuple[Any, Any]] = []
    root.on_updated.subscribe(
        lambda _: node_updates.append(
            (root.props["first"].value, root.props["second"].value)
        )
    )

    surface.data_model.set("/form", {"a": "A2", "b": "B2"})

    assert binder_updates == [("A2", "B2")]
    assert node_updates == [("A2", "B2")]
    binder.dispose()
    resolver.dispose()


@pytest.mark.parametrize(("version", "call_key"), [("0.9", "call"), ("1.0", "@call")])
def test_node_resolver_format_string_updates_when_template_data_changes(
    version: str, call_key: str
) -> None:
    from a2ui.core.resolution import NodeResolver

    catalog = BasicCatalog(version)
    surface = SurfaceModel("s1", catalog, protocol_version=version)
    surface.data_model.set("/name", "Ada")
    component = ComponentModel(
        "root",
        "Text",
        catalog,
        {
            "text": {
                call_key: "formatString",
                "args": {"value": "Hello ${/name}"},
            },
        },
    )
    surface.components_model.add_component(component)
    resolver = NodeResolver(surface)
    root = resolver.root
    assert root is not None
    assert root.props["text"].value == "Hello Ada"

    surface.data_model.set("/name", "Bob")

    assert root.props["text"].value == "Hello Bob"
    resolver.dispose()
    surface.dispose()


@pytest.mark.parametrize(
    ("version", "call_key", "path_key"),
    [("0.9", "call", "path"), ("1.0", "@call", "@path")],
)
def test_node_resolver_format_string_tracks_paths_in_bound_template(
    version: str, call_key: str, path_key: str
) -> None:
    from a2ui.core.resolution import NodeResolver

    catalog = BasicCatalog(version)
    surface = SurfaceModel("s1", catalog, protocol_version=version)
    surface.data_model.set("/name", "Ada")
    surface.data_model.set("/greeting", "Good morning")
    surface.data_model.set("/template", "Hello ${/name}")
    component = ComponentModel(
        "root",
        "Text",
        catalog,
        {
            "text": {
                call_key: "formatString",
                "args": {"value": {path_key: "/template"}},
            },
        },
    )
    surface.components_model.add_component(component)
    resolver = NodeResolver(surface)
    root = resolver.root
    assert root is not None
    assert root.props["text"].value == "Hello Ada"

    surface.data_model.set("/name", "Bob")
    assert root.props["text"].value == "Hello Bob"

    surface.data_model.set("/template", "Hi ${/greeting}")
    assert root.props["text"].value == "Hi Good morning"
    surface.data_model.set("/greeting", "Welcome")
    assert root.props["text"].value == "Hi Welcome"
    resolver.dispose()
    surface.dispose()


def test_generic_binder_dynamic_string_coercion_primitives_and_edge_cases() -> None:
    """DynamicString coerces primitives and edge-case floats while preserving None/containers."""
    cat = Catalog("coerce-cat", protocol_version="1.0")
    surface = SurfaceModel("s1", cat, protocol_version="1.0")
    schema = {
        "type": "object",
        "properties": {
            "text": {"$ref": "common_types.json#/$defs/DynamicString"},
            "nullableInline": {
                "oneOf": [
                    {"type": "string"},
                    {"type": "null"},
                    {"$ref": "common_types.json#/$defs/DataBinding"},
                ]
            },
            "nullableDynamic": {
                "oneOf": [
                    {"$ref": "common_types.json#/$defs/DynamicString"},
                    {"type": "null"},
                ]
            },
            "allOfRefined": {
                "allOf": [
                    {"$ref": "common_types.json#/$defs/DynamicValue"},
                    {"$ref": "common_types.json#/$defs/DynamicString"},
                ]
            },
            "mixedDynamicFirst": {
                "oneOf": [
                    {"$ref": "common_types.json#/$defs/DynamicString"},
                    {"$ref": "common_types.json#/$defs/DynamicNumber"},
                ]
            },
            "mixedNumberFirst": {
                "oneOf": [
                    {"$ref": "common_types.json#/$defs/DynamicNumber"},
                    {"$ref": "common_types.json#/$defs/DynamicString"},
                ]
            },
            "mixedLiteral": {
                "oneOf": [
                    {"$ref": "common_types.json#/$defs/DynamicString"},
                    {"type": "number"},
                ]
            },
        },
    }

    surface.data_model.set("/val", True)
    surface.data_model.set("/nullable", 7)
    surface.data_model.set("/allof", False)
    surface.data_model.set("/num", 42)
    surface.data_model.set("/a11yLabel", True)
    surface.data_model.set("/a11yDesc", 3.5)

    comp = ComponentModel(
        "c1",
        "Probe",
        cat,
        {
            "text": {"@path": "/val"},
            "nullableInline": {"@path": "/nullable"},
            "nullableDynamic": {"@path": "/nullable"},
            "allOfRefined": {"@path": "/allof"},
            "mixedDynamicFirst": {"@path": "/num"},
            "mixedNumberFirst": {"@path": "/num"},
            "mixedLiteral": {"@path": "/num"},
            "@accessibility": {
                "label": {"@path": "/a11yLabel"},
                "description": {"@path": "/a11yDesc"},
            },
        },
    )
    surface.components_model.add_component(comp)

    binder = GenericBinder(
        ComponentContext(comp, DataContext(surface, path="/")),
        schema=schema,
    )

    assert binder.snapshot["text"] == "true"
    assert binder.snapshot["nullableInline"] == "7"
    assert binder.snapshot["nullableDynamic"] == "7"
    assert binder.snapshot["allOfRefined"] == "false"
    # Mixed unions must not coerce numeric values into strings.
    assert binder.snapshot["mixedDynamicFirst"] == 42
    assert binder.snapshot["mixedNumberFirst"] == 42
    assert binder.snapshot["mixedLiteral"] == 42
    assert binder.snapshot["@accessibility"]["label"] == "true"
    assert binder.snapshot["@accessibility"]["description"] == "3.5"

    cases: list[tuple[Any, Any]] = [
        (False, "false"),
        (0, "0"),
        (0.0, "0"),
        (-0.0, "0"),
        (1.0, "1"),
        (-42, "-42"),
        (3.14, "3.14"),
        (1e-5, "0.00001"),
        (-1e-5, "-0.00001"),
        (1.23e-5, "0.0000123"),
        (1e-6, "0.000001"),
        (1e-7, "1e-7"),
        (-1e-7, "-1e-7"),
        (float("nan"), "NaN"),
        (float("inf"), "Infinity"),
        (float("-inf"), "-Infinity"),
        (1e19, "10000000000000000000"),
        (1.23456789e20, "123456789000000000000"),
        (1e21, "1e+21"),
        (1e25, "1e+25"),
        (-1e25, "-1e+25"),
        (None, None),
        ({"nested": 1}, '{"nested":1}'),
        ([1, 2], "[1,2]"),
    ]
    for raw, expected in cases:
        # Reset through a sentinel so Python's `False == 0 == 0.0` equality does
        # not suppress data_model change notifications between consecutive cases.
        surface.data_model.set("/val", "__reset__")
        surface.data_model.set("/val", raw)
        assert binder.snapshot["text"] == expected

    # Reactive updates on @accessibility coerce to strings.
    surface.data_model.set("/a11yLabel", 404)
    surface.data_model.set("/a11yDesc", False)
    assert binder.snapshot["@accessibility"]["label"] == "404"
    assert binder.snapshot["@accessibility"]["description"] == "false"

    binder.dispose()
    surface.dispose()


def test_node_resolver_halts_dag_bomb_at_max_nodes_and_emits_once() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-dag-cap", cat)
    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)
    resolver = NodeResolver(surface, cat, max_nodes=25)

    cm = surface.components_model
    cm.add_component(ComponentModel("leaf", "Text", cat, {"text": "x"}))
    cm.add_component(
        ComponentModel(
            "L01", "Column", cat, {"children": ["leaf", "leaf", "leaf", "leaf"]}
        )
    )
    for i in range(2, 12):
        prev = f"L{i - 1:02d}"
        cm.add_component(
            ComponentModel(
                f"L{i:02d}", "Column", cat, {"children": [prev, prev, prev, prev]}
            )
        )
    cm.add_component(
        ComponentModel(
            "root", "Column", cat, {"children": ["L11", "L11", "L11", "L11"]}
        )
    )

    assert resolver.active_node_count == 25
    assert [e["code"] for e in errors if e.get("code") == "MAX_NODES_EXCEEDED"] == [
        "MAX_NODES_EXCEEDED"
    ]

    resolver.dispose()
    surface.dispose()


def test_node_resolver_caps_dynamic_template_and_recovers() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-template-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=6)

    surface.data_model.set("/items", [{"v": f"item-{i}"} for i in range(20)])
    cm = surface.components_model
    cm.add_component(ComponentModel("item-comp", "Text", cat, {"text": {"@path": "v"}}))
    cm.add_component(
        ComponentModel(
            "root",
            "Column",
            cat,
            {"children": {"componentId": "item-comp", "path": "/items"}},
        )
    )

    # root (1) + 5 children = 6 active nodes
    assert resolver.active_node_count == 6
    assert resolver.root is not None
    assert len(resolver.root.props["children"]) == 5
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == ["MAX_NODES_EXCEEDED"]

    # Shrink below max_nodes -> episode resets; growing past max_nodes emits once more.
    surface.data_model.set("/items", [{"v": "only-one"}])
    assert resolver.active_node_count == 2
    assert len(resolver.root.props["children"]) == 1

    surface.data_model.set("/items", [{"v": f"again-{i}"} for i in range(10)])
    assert resolver.active_node_count == 6
    assert len([c for c in errors if c == "MAX_NODES_EXCEEDED"]) == 2

    resolver.dispose()
    surface.dispose()


def test_node_resolver_replace_and_upgrade_at_max_nodes() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-replace-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=2)

    cm = surface.components_model
    # root + pending c1 = 2 nodes (at cap).
    cm.add_component(ComponentModel("root", "Card", cat, {"child": "c1"}))
    assert resolver.active_node_count == 2
    assert errors == []

    # Upgrade pending c1 -> resolved Text in place without false cap error.
    cm.add_component(ComponentModel("c1", "Text", cat, {"text": "first"}))
    assert resolver.active_node_count == 2
    assert errors == []
    assert resolver.root is not None
    assert resolver.root.props["child"].component_id == "c1"
    assert resolver.root.props["child"].state == "resolved"

    # Swap root's child from c1 to c2 while at max_nodes = 2.
    cm.add_component(ComponentModel("c2", "Text", cat, {"text": "second"}))
    root_model = cm.get("root")
    assert root_model is not None
    root_model.properties = {"child": "c2"}
    assert resolver.active_node_count == 2
    assert errors == []
    assert resolver.root.props["child"].component_id == "c2"
    assert resolver.root.props["child"].state == "resolved"

    resolver.dispose()
    surface.dispose()


def test_node_resolver_preserves_trailing_children_when_prepending_at_max_nodes() -> (
    None
):
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-prepend-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=4)

    cm = surface.components_model
    for cid in ("a", "b", "c", "d"):
        cm.add_component(ComponentModel(cid, "Text", cat, {"text": cid.upper()}))
    cm.add_component(
        ComponentModel("root", "Column", cat, {"children": ["a", "c", "d"]})
    )

    assert resolver.active_node_count == 4
    assert errors == []

    root_model = cm.get("root")
    assert root_model is not None
    root_model.properties = {"children": ["b", "a", "c", "d"]}
    assert resolver.active_node_count == 4
    assert resolver.root is not None
    assert [n.component_id for n in resolver.root.props["children"]] == ["a", "c", "d"]
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == ["MAX_NODES_EXCEEDED"]

    resolver.dispose()
    surface.dispose()


def test_node_resolver_omits_capped_single_and_nested_refs_without_leaking_ids() -> (
    None
):
    from a2ui.core import NodeResolver
    from a2ui.core.resolution import is_component_node

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-nested-cap", cat)
    resolver = NodeResolver(surface, cat, max_nodes=2)

    cm = surface.components_model
    cm.add_component(ComponentModel("t1", "Text", cat, {"text": "one"}))
    cm.add_component(ComponentModel("t2", "Text", cat, {"text": "two"}))
    cm.add_component(
        ComponentModel(
            "root",
            "Tabs",
            cat,
            {
                "tabs": [
                    {"title": "First", "child": "t1"},
                    {"title": "Second", "child": "t2"},
                ]
            },
        )
    )

    assert resolver.active_node_count == 2
    assert resolver.root is not None
    tabs = resolver.root.props["tabs"]
    assert len(tabs) == 2
    assert is_component_node(tabs[0]["child"])
    assert "child" not in tabs[1]

    resolver.dispose()
    surface.dispose()

    # Single ref capped at max_nodes=1 omits 'child' instead of leaking raw string ID.
    surface_single = SurfaceModel("surf-single-cap", cat)
    resolver_single = NodeResolver(surface_single, cat, max_nodes=1)
    surface_single.components_model.add_component(
        ComponentModel("c1", "Text", cat, {"text": "one"})
    )
    surface_single.components_model.add_component(
        ComponentModel("root", "Card", cat, {"child": "c1"})
    )
    assert resolver_single.active_node_count == 1
    assert resolver_single.root is not None
    assert "child" not in resolver_single.root.props
    resolver_single.dispose()
    surface_single.dispose()


@pytest.mark.parametrize("bad", [0, -1, True, False, 1.5])
def test_node_resolver_rejects_invalid_max_nodes(bad: Any) -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-invalid-cap", cat)
    with pytest.raises(ValueError):
        NodeResolver(surface, cat, max_nodes=bad)
    surface.dispose()


def test_node_resolver_recovers_truncated_sibling_when_list_shrinks() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-rows-footer", cat)
    resolver = NodeResolver(surface, cat, max_nodes=8)
    cm = surface.components_model
    cm.add_component(ComponentModel("row", "Text", cat, {"text": {"@path": "v"}}))
    cm.add_component(ComponentModel("footer", "Text", cat, {"text": "footer"}))
    cm.add_component(
        ComponentModel(
            "rows",
            "List",
            cat,
            {"children": {"componentId": "row", "path": "/rows"}},
        )
    )
    surface.data_model.set("/rows", [{"v": "x"}] * 20)
    cm.add_component(
        ComponentModel("root", "Column", cat, {"children": ["rows", "footer"]})
    )

    assert resolver.active_node_count == 8
    assert resolver.root is not None
    assert [c.component_id for c in resolver.root.props["children"]] == ["rows"]

    # Shrink /rows so footer fits again; root must recover parity with a fresh resolver.
    surface.data_model.set("/rows", [{"v": "x"}] * 3)
    fresh = NodeResolver(surface, cat, max_nodes=8)
    assert resolver.active_node_count == fresh.active_node_count == 6
    assert fresh.root is not None
    assert (
        [c.component_id for c in resolver.root.props["children"]]
        == [c.component_id for c in fresh.root.props["children"]]
        == ["rows", "footer"]
    )

    fresh.dispose()
    resolver.dispose()
    surface.dispose()


def test_node_resolver_recovers_moved_child_between_parents_at_cap() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-move-at-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=4)
    cm = surface.components_model
    cm.add_component(ComponentModel("c1", "Text", cat, {"text": "moved"}))
    cm.add_component(ComponentModel("A", "Column", cat, {"children": ["c1"]}))
    cm.add_component(ComponentModel("B", "Column", cat, {"children": []}))
    cm.add_component(ComponentModel("root", "Column", cat, {"children": ["A", "B"]}))
    assert resolver.active_node_count == 4
    assert errors == []

    # Move c1 from A to B with B updated first while at cap=4.
    b_model = cm.get("B")
    a_model = cm.get("A")
    assert b_model is not None and a_model is not None
    b_model.properties = {"children": ["c1"]}
    a_model.properties = {"children": []}

    fresh = NodeResolver(surface, cat, max_nodes=4)
    assert resolver.active_node_count == fresh.active_node_count == 4
    assert resolver.root is not None and fresh.root is not None
    res_a, res_b = resolver.root.props["children"]
    fresh_a, fresh_b = fresh.root.props["children"]
    assert (
        [c.component_id for c in res_a.props["children"]]
        == [c.component_id for c in fresh_a.props["children"]]
        == []
    )
    assert (
        [c.component_id for c in res_b.props["children"]]
        == [c.component_id for c in fresh_b.props["children"]]
        == ["c1"]
    )
    fresh.dispose()

    # Recovery to exact cap (nothing truncated) resets the episode flag so a new overflow reports.
    errors_before = len([c for c in errors if c == "MAX_NODES_EXCEEDED"])
    cm.add_component(ComponentModel("c2", "Text", cat, {"text": "extra"}))
    a_model.properties = {"children": ["c2"]}
    assert len([c for c in errors if c == "MAX_NODES_EXCEEDED"]) == errors_before + 1

    resolver.dispose()
    surface.dispose()


def test_node_resolver_emits_once_across_repeated_over_cap_updates() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-repeated-over-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=6)
    cm = surface.components_model
    cm.add_component(ComponentModel("row", "Text", cat, {"text": {"@path": "v"}}))
    cm.add_component(
        ComponentModel(
            "root",
            "Column",
            cat,
            {"children": {"componentId": "row", "path": "/rows"}},
        )
    )

    for count in (8, 9, 7, 10, 8, 9):
        surface.data_model.set("/rows", [{"v": f"r-{i}"} for i in range(count)])

    assert resolver.active_node_count == 6
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == ["MAX_NODES_EXCEEDED"]

    # Recover to exact cap (root + 5 rows = 6) with nothing omitted -> episode resets.
    surface.data_model.set("/rows", [{"v": f"r-{i}"} for i in range(5)])
    assert resolver.active_node_count == 6
    surface.data_model.set("/rows", [{"v": f"r-{i}"} for i in range(8)])
    assert len([c for c in errors if c == "MAX_NODES_EXCEEDED"]) == 2

    resolver.dispose()
    surface.dispose()


def test_node_resolver_does_not_reset_limit_during_nested_materialize() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-depth-guard", cat)
    errors: list[str] = []
    cm = surface.components_model
    cm.add_component(ComponentModel("a", "Text", cat, {"text": "a"}))
    cm.add_component(ComponentModel("b", "Text", cat, {"text": "b"}))
    cm.add_component(ComponentModel("c", "Text", cat, {"text": "c"}))

    resolver = NodeResolver(surface, cat, max_nodes=2)

    def on_error(err: dict[str, Any]) -> None:
        errors.append(err.get("code", ""))
        if err.get("code") == "MAX_NODES_EXCEEDED" and cm.get("a") is not None:
            # Synchronously delete 'a' while _materialize_depth > 0.
            cm.remove_component("a")

    surface.on_error.subscribe(on_error)
    cm.add_component(
        ComponentModel("root", "Column", cat, {"children": ["a", "b", "c"]})
    )

    # Even though 'a' was deleted mid-materialize, only one MAX_NODES_EXCEEDED is emitted.
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == ["MAX_NODES_EXCEEDED"]

    resolver.dispose()
    surface.dispose()


def test_node_resolver_caps_cyclic_placeholder_at_max_nodes_one() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-cyclic-cap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=1)
    surface.components_model.add_component(
        ComponentModel("root", "Card", cat, {"child": "root"})
    )

    assert resolver.active_node_count == 1
    assert resolver.root is not None
    assert "child" not in resolver.root.props
    assert "MAX_NODES_EXCEEDED" in errors
    assert "CYCLIC_REFERENCE" not in errors

    resolver.dispose()
    surface.dispose()


def test_node_resolver_defaults_to_max_expanded_nodes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from a2ui.core import MAX_EXPANDED_NODES, NodeResolver
    from a2ui.core.resolution import node_resolver as node_resolver_mod

    assert node_resolver_mod.MAX_EXPANDED_NODES == MAX_EXPANDED_NODES == 10_000
    monkeypatch.setattr(node_resolver_mod, "MAX_EXPANDED_NODES", 3)

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-default-cap", cat)
    resolver = NodeResolver(surface, cat)
    cm = surface.components_model
    for i in range(5):
        cm.add_component(ComponentModel(f"c{i}", "Text", cat, {"text": str(i)}))
    cm.add_component(
        ComponentModel("root", "Column", cat, {"children": [f"c{i}" for i in range(5)]})
    )

    assert resolver.active_node_count == 3
    resolver.dispose()
    surface.dispose()


def test_node_resolver_preserves_nested_tabs_children_across_rematerialize_at_cap() -> (
    None
):
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-tabs-preserve", cat)
    resolver = NodeResolver(surface, cat, max_nodes=3)
    cm = surface.components_model
    cm.add_component(ComponentModel("t1", "Text", cat, {"text": "one"}))
    cm.add_component(ComponentModel("t2", "Text", cat, {"text": "two"}))
    cm.add_component(ComponentModel("t3", "Text", cat, {"text": "three"}))
    cm.add_component(
        ComponentModel(
            "root",
            "Tabs",
            cat,
            {
                "tabs": [
                    {"title": "First", "child": "t1"},
                    {"title": "Second", "child": "t2"},
                ]
            },
        )
    )

    assert resolver.active_node_count == 3
    assert resolver.root is not None
    orig_t1 = resolver.root.props["tabs"][0]["child"]
    orig_t2 = resolver.root.props["tabs"][1]["child"]

    # Swapping tab 0 (t1 -> t3) at cap=3 triggers stale-edge planning; t2 must stay intact.
    root_model = cm.get("root")
    assert root_model is not None
    root_model.properties = {
        "tabs": [
            {"title": "Third", "child": "t3"},
            {"title": "Second", "child": "t2"},
        ]
    }
    assert resolver.active_node_count == 3
    tabs = resolver.root.props["tabs"]
    assert orig_t1.disposed
    assert tabs[0]["child"].component_id == "t3"
    assert tabs[1]["child"] is orig_t2 and not orig_t2.disposed

    resolver.dispose()
    surface.dispose()


def test_node_resolver_defers_stale_edge_planning_below_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-defer-planning", cat)
    resolver = NodeResolver(surface, cat, max_nodes=10)
    cm = surface.components_model
    cm.add_component(ComponentModel("a", "Text", cat, {"text": "a"}))
    cm.add_component(ComponentModel("b", "Text", cat, {"text": "b"}))
    cm.add_component(ComponentModel("root", "Column", cat, {"children": ["a"]}))

    def fail_if_called(*args: Any, **kwargs: Any) -> set[str]:
        raise AssertionError("_collect_planned_edge_keys should not run below cap")

    monkeypatch.setattr(resolver, "_collect_planned_edge_keys", fail_if_called)
    root_model = cm.get("root")
    assert root_model is not None
    root_model.properties = {"children": ["a", "b"]}
    assert resolver.active_node_count == 3

    resolver.dispose()
    surface.dispose()


def test_node_resolver_replaces_stale_children_with_container_below_cap_without_spurious_error() -> (
    None
):
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-container-swap", cat)
    errors: list[str] = []
    surface.on_error.subscribe(lambda err: errors.append(err.get("code", "")))
    resolver = NodeResolver(surface, cat, max_nodes=4)
    cm = surface.components_model
    cm.add_component(ComponentModel("old_a", "Text", cat, {"text": "old a"}))
    cm.add_component(ComponentModel("old_b", "Text", cat, {"text": "old b"}))
    cm.add_component(ComponentModel("x1", "Text", cat, {"text": "x1"}))
    cm.add_component(ComponentModel("x2", "Text", cat, {"text": "x2"}))
    cm.add_component(ComponentModel("x", "Column", cat, {"children": ["x1", "x2"]}))
    cm.add_component(
        ComponentModel("root", "Column", cat, {"children": ["old_a", "old_b"]})
    )

    assert resolver.active_node_count == 3
    assert errors == []

    # Replace [old_a, old_b] with [x] where x -> [x1, x2] (final active count == 4 == max_nodes).
    # While x materializes before old_a/old_b are cleaned up, it transiently hits max_nodes=4;
    # post-recovery resolves x1/x2 cleanly and must not emit a spurious MAX_NODES_EXCEEDED error.
    root_model = cm.get("root")
    assert root_model is not None
    root_model.properties = {"children": ["x"]}

    assert resolver.active_node_count == 4
    assert resolver.root is not None
    root_children = resolver.root.props["children"]
    assert [c.component_id for c in root_children] == ["x"]
    assert [c.component_id for c in root_children[0].props["children"]] == ["x1", "x2"]
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == []

    resolver.dispose()
    surface.dispose()


def test_node_resolver_defers_node_limit_until_all_pending_parents_materialize() -> (
    None
):
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-pending-batch", cat)
    errors: list[tuple[str, int]] = []
    resolver = NodeResolver(surface, cat, max_nodes=6)
    cm = surface.components_model
    cm.add_component(ComponentModel("p1", "Column", cat, {"children": ["comp"]}))
    cm.add_component(ComponentModel("p2", "Column", cat, {"children": ["comp"]}))
    cm.add_component(ComponentModel("root", "Column", cat, {"children": ["p1", "p2"]}))
    cm.add_component(ComponentModel("leaf1", "Text", cat, {"text": "l1"}))
    cm.add_component(ComponentModel("leaf2", "Text", cat, {"text": "l2"}))

    assert resolver.active_node_count == 5

    def on_error(err: dict[str, Any]) -> None:
        if err.get("code") == "MAX_NODES_EXCEEDED":
            # Count how many of p1/p2 still hold pending placeholders when the error fires.
            assert resolver.root is not None
            p_nodes = resolver.root.props["children"]
            pending_count = sum(
                1
                for p in p_nodes
                for c in p.props.get("children", [])
                if c.state == "pending"
            )
            errors.append((err["code"], pending_count))

    surface.on_error.subscribe(on_error)
    cm.add_component(
        ComponentModel("comp", "Column", cat, {"children": ["leaf1", "leaf2"]})
    )

    assert len(errors) == 1
    assert errors[0] == ("MAX_NODES_EXCEEDED", 0)
    assert resolver.active_node_count == 6

    resolver.dispose()
    surface.dispose()


def test_node_resolver_prunes_disposed_truncated_parent_in_finalize() -> None:
    from a2ui.core import NodeResolver

    cat = BasicCatalog("1.0")
    surface = SurfaceModel("surf-prune-disposed", cat)
    errors: list[str] = []
    resolver = NodeResolver(surface, cat, max_nodes=3)
    cm = surface.components_model
    cm.add_component(ComponentModel("c1", "Text", cat, {"text": "1"}))
    cm.add_component(ComponentModel("c2", "Text", cat, {"text": "2"}))
    cm.add_component(ComponentModel("a", "Column", cat, {"children": ["c1"]}))
    cm.add_component(ComponentModel("root", "Column", cat, {"children": ["a"]}))

    assert resolver.active_node_count == 3

    def on_error(err: dict[str, Any]) -> None:
        code = err.get("code", "")
        errors.append(code)
        if code == "UNKNOWN_COMPONENT_TYPE":
            root_model = cm.get("root")
            assert root_model is not None
            root_model.properties = {"children": ["c1", "c2"]}

    surface.on_error.subscribe(on_error)
    # Adding an unknown component followed by a second child in `a` triggers
    # UNKNOWN_COMPONENT_TYPE mid-loop, which disposes `a` and fills max_nodes=3
    # via `root -> [c1, c2]`. The remaining iteration of `a`'s loop must not
    # re-insert disposed `a` into _truncated_parents or emit MAX_NODES_EXCEEDED.
    cm.add_component(ComponentModel("bad", "DoesNotExist", cat, {}))
    a_model = cm.get("a")
    assert a_model is not None
    a_model.properties = {"children": ["bad", "c2"]}

    assert resolver.active_node_count == 3
    assert [c for c in errors if c == "MAX_NODES_EXCEEDED"] == []
    assert not resolver._truncated_parents

    resolver.dispose()
    surface.dispose()
