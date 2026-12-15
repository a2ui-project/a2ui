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

"""Handlers for cases that feed messages to a `MessageProcessor`.

`validate`, `process_messages` and `resolve_path` cases appear in several
suites, so their handlers and the surface-state assertions they share live
here rather than in one test module.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from a2ui.core.common import is_at_least_version
from a2ui.core.exceptions import A2uiValidationError
from a2ui.core.processing import (
    ExecutionContext,
    MessageProcessor,
    MessageProcessorOptions,
)
from a2ui.core.resolution import ComponentContext, DataContext, GenericBinder
from a2ui.core.schema import ProtocolVersion
from a2ui.core.state import SurfaceModel
from a2ui.core.validation import RELAXED_VALIDATION, STRICT_VALIDATION, ValidationConfig

from .catalogs import basic_catalog, get_catalogs_for_test_case, load_step_catalogs
from .errors import assert_raises
from .harness import CASE_METADATA_KEYS, assert_known_keys


def _normalize_prop_value(raw_val: Any) -> Any:
    if isinstance(raw_val, list):
        return [
            item.component_id if hasattr(item, "component_id") else item
            for item in raw_val
        ]
    if hasattr(raw_val, "component_id"):
        return raw_val.component_id
    return raw_val


def _assert_surface_validation_fields(
    s_id: str, s_exp: dict[str, Any], surface: Any
) -> None:
    for val_field in (
        "validationResult",
        "validationResults",
        "isValid",
        "validationErrors",
    ):
        if val_field in s_exp:
            resolved_nodes = _resolve_surface_components(surface)
            field_exp = s_exp[val_field]
            for c_id, exp_v in field_exp.items():
                node_info = resolved_nodes.get(c_id)
                assert (
                    node_info is not None
                ), f"Component node '{c_id}' missing from surface '{s_id}'"
                actual_v = node_info["props"].get(val_field)
                assert actual_v == exp_v, (
                    f"{val_field} mismatch for '{c_id}': got {actual_v!r},"
                    f" expected {exp_v!r}"
                )


def _indexed_suffix_for_path(data_path: str) -> str | None:
    parts = [p for p in data_path.strip("/").split("/") if p]
    return parts[-1] if parts and parts[-1].isdigit() else None


def _extract_template_binding(p_val: Any) -> tuple[str, str] | None:
    if not isinstance(p_val, dict) or "componentId" not in p_val:
        return None
    raw_tpl_path = p_val.get("path")
    if not isinstance(raw_tpl_path, str):
        return None
    return p_val["componentId"], raw_tpl_path


def _resolve_template_children(
    surface: Any,
    ctx: Any,
    props: dict[str, Any],
    resolve_one: Callable[[str, str, str], None],
) -> None:
    for p_val in list(props.values()):
        tpl_info = _extract_template_binding(p_val)
        if tpl_info is None:
            continue
        tpl_comp_id, raw_tpl_path = tpl_info
        tpl_path = ctx.data_context.resolve_path(raw_tpl_path)
        arr = surface.data_model.get(tpl_path)
        if not isinstance(arr, list):
            continue
        base_tpl_path = tpl_path.rstrip("/")
        for i in range(len(arr)):
            scoped_path = f"{base_tpl_path}/{i}"
            resolve_one(tpl_comp_id, scoped_path, f"{tpl_comp_id}_{i}")
            resolve_one(tpl_comp_id, scoped_path, f"{tpl_comp_id}-[{scoped_path}]")


def _resolve_surface_components(surface: Any) -> dict[str, dict[str, Any]]:
    resolved: dict[str, dict[str, Any]] = {}

    def _resolve_one(comp_id: str, data_path: str, instance_key: str) -> None:
        if instance_key in resolved:
            return
        comp = surface.components_model.get(comp_id)
        if not comp:
            return
        ctx = ComponentContext.from_surface(
            surface, comp_id, data_model_base_path=data_path
        )
        binder = GenericBinder(ctx)
        props = dict(binder.current_props)
        binder.dispose()

        _resolve_template_children(surface, ctx, props, _resolve_one)

        idx_suffix = _indexed_suffix_for_path(data_path)
        if idx_suffix:
            for child_id, _ in comp.get_child_references(
                set(surface.components_model.keys)
            ):
                _resolve_one(child_id, data_path, f"{child_id}_{idx_suffix}")
                _resolve_one(child_id, data_path, f"{child_id}-[{data_path}]")

        resolved[instance_key] = {
            "type": comp.type,
            "props": props,
        }

    for comp_id, _ in list(surface.components_model.entries):
        _resolve_one(comp_id, "/", comp_id)

    return resolved


_SURFACE_STATE_EXPECT_KEYS: frozenset[str] = frozenset({
    "surfaces",
})


_SURFACE_EXPECT_KEYS: frozenset[str] = frozenset({
    "components",
    "dataModel",
    "exists",
    "isValid",
    "metadata",
    "sendDataModel",
    "theme",
    "validationErrors",
    "validationResult",
    "validationResults",
})


def _expected_component_items(comps_expected: Any) -> list[tuple[Any, Any]]:
    if isinstance(comps_expected, dict):
        return list(comps_expected.items())
    if isinstance(comps_expected, list):
        return [(c.get("id"), c) for c in comps_expected if isinstance(c, dict)]
    return []


def _prop_value_matches(norm_val: Any, p_val: Any) -> bool:
    if norm_val == p_val:
        return True
    return (
        isinstance(norm_val, int)
        and not isinstance(norm_val, bool)
        and isinstance(p_val, str)
        and str(norm_val) == p_val
    )


def _assert_single_component_state(
    s_id: str,
    c_id: Any,
    c_exp: Any,
    surface: Any,
    resolved_nodes: dict[str, dict[str, Any]],
) -> None:
    comp = surface.components_model.get(c_id)
    node_info = resolved_nodes.get(c_id)
    assert (
        comp is not None or node_info is not None
    ), f"Component '{c_id}' missing from surface '{s_id}'"
    if not isinstance(c_exp, dict):
        return
    c_type = comp.type if comp else (node_info["type"] if node_info else "")
    if "component" in c_exp:
        assert c_type == c_exp["component"]
    is_at_least_v10 = bool(
        surface.protocol_version
        and is_at_least_version(surface.protocol_version, ProtocolVersion.V1_0)
    )
    node_props = node_info["props"] if node_info else {}
    skip_keys = {"id", "component", "@metadata"}
    if not is_at_least_v10:
        if "metadata" in c_exp and comp is not None:
            assert comp.metadata is None
    elif "@metadata" in c_exp:
        # On v1.0, `@metadata` is always envelope metadata and a bare
        # `metadata` is always a component property, whatever the component
        # ended up with.
        assert comp is not None
        assert comp.metadata == c_exp["@metadata"]
    if not node_info:
        return
    for p_key, p_val in c_exp.items():
        if p_key in skip_keys:
            continue
        norm_val = _normalize_prop_value(node_props.get(p_key))
        assert _prop_value_matches(norm_val, p_val), (
            f"Property '{p_key}' mismatch on component '{c_id}':"
            f" got {norm_val!r}, expected {p_val!r}"
        )


def _assert_surface_components_state(
    s_id: str, comps_expected: Any, surface: Any
) -> None:
    comp_items = _expected_component_items(comps_expected)
    resolved_nodes = _resolve_surface_components(surface)
    for c_id, c_exp in comp_items:
        _assert_single_component_state(s_id, c_id, c_exp, surface, resolved_nodes)
    if isinstance(comps_expected, list) and all(
        surface.components_model.get(c_id) is not None for c_id, _ in comp_items
    ):
        assert len(surface.components_model.keys) == len(comp_items), (
            f"Surface '{s_id}' component count mismatch: expected"
            f" {len(comp_items)}, got {len(surface.components_model.keys)}"
        )


def _assert_single_surface_state(
    processor: MessageProcessor, s_id: str, s_exp: dict[str, Any]
) -> None:
    assert_known_keys(s_exp, _SURFACE_EXPECT_KEYS, f"expect.surfaces.{s_id} key")
    surface = processor.model.get_surface(s_id)
    if s_exp.get("exists") is False:
        assert surface is None
        return
    assert surface is not None
    if "theme" in s_exp:
        assert surface.theme == s_exp["theme"]
    if "metadata" in s_exp:
        assert surface.metadata == s_exp["metadata"]
    if "sendDataModel" in s_exp:
        assert surface.send_data_model == s_exp["sendDataModel"]
    if "dataModel" in s_exp:
        assert surface.data_model.get("/") == s_exp["dataModel"]
    if "components" in s_exp:
        _assert_surface_components_state(s_id, s_exp["components"], surface)
    _assert_surface_validation_fields(s_id, s_exp, surface)


def _assert_expected_surface_state(
    processor: MessageProcessor, expected: dict[str, Any]
) -> None:
    assert_known_keys(expected, _SURFACE_STATE_EXPECT_KEYS, "expect key")
    for s_id, s_exp in (expected.get("surfaces") or {}).items():
        _assert_single_surface_state(processor, s_id, s_exp)


def _run_pure_validation_step_with_error(
    processor: MessageProcessor, messages: Any
) -> None:
    errors: list[dict[str, Any]] = []
    for s in processor.model.surfaces.values():
        s.on_error.subscribe(lambda err: errors.append(err))
    processor.process_messages(messages)
    for s in processor.model.surfaces.values():
        s.on_error.subscribe(lambda err: errors.append(err))
        _resolve_surface_components(s)
    if errors:
        err = errors[0]
        raise A2uiValidationError(
            err.get("message", "Expression error"),
            code=err.get("code"),
            path=err.get("path"),
            surface_id=err.get("surfaceId"),
        )


_VALIDATE_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "catalogPaths",
    "catalogs",
    "expect",
    "expect_error",
    "expectError",
    "messages",
    "payload",
    "protocolVersion",
    "steps",
    "strictMode",
})


_VALIDATE_STEP_KEYS: frozenset[str] = frozenset({
    "expect",
    "expect_error",
    "expectError",
    "message",
    "messages",
    "payload",
})


def _step_messages(step: dict[str, Any], idx: int) -> Any:
    messages = step.get("messages") or step.get("payload")
    if not messages and "message" in step:
        messages = [step["message"]]
    assert (
        messages or "addCatalogPaths" in step
    ), f"Step {idx} has no messages or payload"
    return messages


def _step_expect_error(
    step: dict[str, Any], case: dict[str, Any], is_last: bool
) -> Any:
    err = step.get("expectError") or step.get("expect_error")
    if err or not is_last:
        return err
    return case.get("expectError") or case.get("expect_error")


def validate_pure_validation_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _VALIDATE_CASE_KEYS, "case key")
    catalogs = get_catalogs_for_test_case(case)
    val_config = (
        RELAXED_VALIDATION if case.get("strictMode") is False else STRICT_VALIDATION
    )
    processor = MessageProcessor(
        catalogs, options=MessageProcessorOptions(validation_config=val_config)
    )
    captured_renderer_errors: list[dict[str, Any]] = []
    processor.model.on_error.subscribe(lambda msg: captured_renderer_errors.append(msg))

    has_steps = "steps" in case
    steps = case["steps"] if has_steps else [case]
    assert steps, "validate case must have at least one step"

    for idx, step in enumerate(steps):
        if has_steps:
            assert_known_keys(step, _VALIDATE_STEP_KEYS, f"steps[{idx}] key")
        messages = _step_messages(step, idx)
        is_last = idx == len(steps) - 1
        expect_error = _step_expect_error(step, case, is_last)
        if expect_error:
            captured_renderer_errors.clear()
            with assert_raises(expect_error, captured_renderer_errors):
                _run_pure_validation_step_with_error(processor, messages)
        else:
            processor.process_messages(messages)
            expected = step.get("expect") or (case.get("expect") if is_last else None)
            if expected:
                _assert_expected_surface_state(processor, expected)


# The flags a case's `validationConfig` may set (`validationConfig` in
# conformance/conformance_schema.json), with the ValidationConfig field each
# sets. A flag the case leaves out is False.
_CASE_VALIDATION_FLAGS = {
    "allowOrphanComponents": "allow_orphan_components",
    "allowDanglingReferences": "allow_dangling_references",
    "allowMissingRoot": "allow_missing_root",
    "allowUnknownElements": "allow_unknown_elements",
}


def _case_validation_config(flags: dict[str, bool]) -> ValidationConfig:
    """Builds the ValidationConfig a case's `validationConfig` flags describe."""
    assert_known_keys(flags, frozenset(_CASE_VALIDATION_FLAGS), "validationConfig key")
    return ValidationConfig(
        **{_CASE_VALIDATION_FLAGS[name]: value for name, value in flags.items()}
    )


_PROCESS_MESSAGES_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "catalogPaths",
    "catalogs",
    "expect",
    "expectError",
    "messages",
    "options",
    "payload",
    "protocolVersion",
    "steps",
    "strict_mode",
    "strictMode",
    "validationConfig",
})


_PROCESS_MESSAGES_STEP_KEYS: frozenset[str] = frozenset({
    "addCatalogPaths",
    "expect",
    "expectError",
    "message",
    "messages",
    "payload",
    "validationConfig",
})


def _process_messages_validation_config(
    case: dict[str, Any],
) -> ValidationConfig | None:
    if "validationConfig" in case:
        # The case sets its checks, so they don't depend on this harness.
        return _case_validation_config(case["validationConfig"])
    is_strict = bool(
        case.get("strictMode")
        or case.get("strict_mode")
        or case.get("options", {}).get("strict_mode")
    )
    return STRICT_VALIDATION if is_strict else None


def _run_process_messages_step(
    processor: MessageProcessor,
    messages: Any,
    expect_error: Any,
    expected: dict[str, Any],
    captured_renderer_errors: list[dict[str, Any]],
    added_catalogs: list[Any] | None = None,
    call_config: ValidationConfig | None = None,
) -> None:
    def run_step() -> None:
        for catalog in added_catalogs or []:
            processor.add_catalog(catalog)
        if messages:
            context = (
                ExecutionContext(validation_config=call_config)
                if call_config is not None
                else None
            )
            processor.process_messages(messages, context)

    if expect_error:
        captured_renderer_errors.clear()
        with assert_raises(expect_error, captured_renderer_errors):
            run_step()
    else:
        run_step()
        _assert_expected_surface_state(processor, expected)


def validate_process_messages_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _PROCESS_MESSAGES_CASE_KEYS, "case key")
    catalogs = get_catalogs_for_test_case(case)
    val_config = _process_messages_validation_config(case)
    processor = MessageProcessor(
        catalogs, options=MessageProcessorOptions(validation_config=val_config)
    )
    captured_renderer_errors: list[dict[str, Any]] = []
    processor.model.on_error.subscribe(lambda msg: captured_renderer_errors.append(msg))

    messages = case.get("messages") or (
        [case["payload"]] if "payload" in case else None
    )
    if messages:
        _run_process_messages_step(
            processor,
            messages,
            case.get("expectError"),
            case.get("expect", {}),
            captured_renderer_errors,
        )
        return

    steps = case.get("steps", [])
    assert steps, "process_messages case must have messages, payload, or steps"
    for idx, step in enumerate(steps):
        assert_known_keys(step, _PROCESS_MESSAGES_STEP_KEYS, f"steps[{idx}] key")
        step_msgs = _step_messages(step, idx)
        is_last = step is steps[-1]
        expect_error = step.get("expectError") or (
            case.get("expectError") if is_last else None
        )
        expected = step.get("expect") or (case.get("expect", {}) if is_last else {})
        _run_process_messages_step(
            processor,
            step_msgs,
            expect_error,
            expected,
            captured_renderer_errors,
            added_catalogs=load_step_catalogs(step),
            # A step's validationConfig applies to that call only.
            call_config=(
                _case_validation_config(step["validationConfig"])
                if "validationConfig" in step
                else None
            ),
        )


_RESOLVE_PATH_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalog",
    "expect",
})


_RESOLVE_PATH_ARGS_KEYS: frozenset[str] = frozenset({
    "context_path",
    "contextPath",
    "path",
})


def validate_resolve_path_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _RESOLVE_PATH_CASE_KEYS, "case key")
    assert "expect" in case, "resolve_path case requires 'expect'"
    args = case.get("args", {})
    assert_known_keys(args, _RESOLVE_PATH_ARGS_KEYS, "args key")
    path = args.get("path", "")
    context_path = args.get("contextPath") or args.get("context_path")
    surface = SurfaceModel(surface_id="dummy", default_catalog=basic_catalog)
    ctx = DataContext(surface=surface, path=context_path or "/")
    res = ctx.resolve_path(path)
    expected = case.get("expect")
    if isinstance(expected, dict) and "result" in expected:
        assert res == expected["result"]
    elif expected is not None:
        assert res == expected
