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

"""Runs `core/rpc_functions.yaml`: renderer and agent function calls."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import pytest

from a2ui.core.catalog import Catalog
from a2ui.core.processing import MessageProcessor, MessageProcessorOptions
from a2ui.core.resolution import DataContext
from a2ui.core.state import ComponentModel, SurfaceModel

from .catalogs import v10_catalog
from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    current_case_key,
    module_cases,
    run_conformance_case,
)


_HANDLE_RPC_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalog",
    "expect",
    "expectError",
    "protocolVersion",
})


_HANDLE_RPC_ARGS_KEYS: frozenset[str] = frozenset({
    "afterCall",
    "catalogId",
    "catalogVersion",
    "dataModel",
    "functionMetadata",
    "inboundResponse",
    "lateInboundResponse",
    "message",
    "outboundCall",
    "outboundListener",
    "secondOutboundCall",
    "surfaceId",
    "uiActionFallbackScenario",
    "uiBindingScenario",
    "userActivationPresent",
})


_HANDLE_RPC_EXPECT_KEYS: frozenset[str] = frozenset({
    "correlatedCallId",
    "dataModel",
    "error",
    "inFlightError",
    "initialValue",
    "lateResponseIgnored",
    "outboundCall",
    "resolvedValue",
    "response",
    "result",
    "siblings",
    "surfaceError",
    "validationResult",
})


_UI_BINDING_SCENARIO_KEYS: frozenset[str] = frozenset({
    "catalogId",
    "component",
    "components",
    "inboundResponseError",
    "inboundResponseValue",
    "localFunctions",
    "observe",
    "surfaceId",
})


_UI_ACTION_FALLBACK_SCENARIO_KEYS: frozenset[str] = frozenset({
    "actionPayload",
    "catalogId",
    "inboundResponseError",
    "inboundResponseValue",
    "localFunctions",
    "surfaceId",
})


def _make_mock_rpc_executor(name: str) -> Callable[..., Any]:
    def execute(fn_args: dict[str, Any], *extra_args: Any, **_kwargs: Any) -> Any:
        if name == "playMedia":
            return {"playing": True, "timestamp": 0}
        if name == "openExternalUrl":
            return {"opened": True}
        if name == "syncState":
            return None
        if name == "failingFunction":
            raise RuntimeError("An error occurred during function execution.")
        if name == "calculateTax":
            amount = (fn_args or {}).get("amount", 0)
            return amount * 0.1
        if name == "echoArgs":
            return dict(fn_args or {})
        if name == "renderTemplate":
            return v10_catalog.functions["formatString"].execute(fn_args, *extra_args)
        if name == "tagValue":
            return f"tagged:{fn_args['value']}"
        if name == "secretRendererOnly":
            return "SECRET"
        if name == "agentSecret":
            return "AGENT_OK"
        return None

    return execute


def _build_rpc_mock_functions(
    fn_metadata: dict[str, Any], default_cat_id: str
) -> dict[str, list[Any]]:
    from a2ui.core.catalog import FunctionImplementation

    funcs_by_cat: dict[str, list[FunctionImplementation]] = {}
    for fn_name, meta in fn_metadata.items():
        allowed = meta.get("allowedCallers", "rendererOrAgent")
        requires_activation = meta.get("requiresUserActivation", False)
        fn_schema = meta.get("schema") or meta.get("parameters") or {"type": "object"}
        target_cat_id = meta.get("catalogId") or default_cat_id
        funcs_by_cat.setdefault(target_cat_id, []).append(
            FunctionImplementation(
                name=fn_name,
                return_type=meta.get("returnType", "any"),
                schema=fn_schema,
                execute=_make_mock_rpc_executor(fn_name),
                allowed_callers=allowed,
                requires_user_activation=requires_activation,
            )
        )
    return funcs_by_cat


def _start_rpc_outbound_call(processor: MessageProcessor, spec: dict[str, Any]) -> Any:
    from a2ui.core.rpc import CallOptions
    from a2ui.core.schema.v1_0.common_types import FunctionCall

    call_fn = spec["callFunction"]
    call_name = call_fn.get("@call") or call_fn.get("call")
    return processor.call_agent_function(
        surface_id=spec["surfaceId"],
        call=FunctionCall(
            call=call_name,
            catalogId=call_fn.get("catalogId")
            or "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
            args=call_fn.get("args"),
        ),
        options=CallOptions(
            function_call_id=spec["functionCallId"],
            version="1.0",
            timeout_ms=spec.get("timeoutMs"),
        ),
    )


def _run_rpc_outbound_success(
    outbound_call: dict[str, Any],
    inbound_response: dict[str, Any],
    expect_dict: dict[str, Any],
    processor: MessageProcessor,
) -> None:
    correlated_id = expect_dict.get("correlatedCallId")
    if correlated_id is not None:
        assert (
            inbound_response["agentFunctionResponse"]["functionCallId"] == correlated_id
        )
    fut = _start_rpc_outbound_call(processor, outbound_call)
    processor.process_messages(inbound_response)
    assert fut.done()
    assert fut.result() == expect_dict.get("result")


def _assert_late_response_ignored(
    args: dict[str, Any],
    expect_dict: dict[str, Any],
    processor: MessageProcessor,
    outbound_messages: list[dict[str, Any]],
    captured_renderer_errors: list[dict[str, Any]],
) -> None:
    late_resp = args.get("lateInboundResponse")
    if not late_resp:
        return
    before_outbound = len(outbound_messages)
    before_errors = len(captured_renderer_errors)
    processor.process_messages(late_resp)
    if expect_dict.get("lateResponseIgnored"):
        assert len(outbound_messages) == before_outbound
        assert len(captured_renderer_errors) == before_errors
        assert not processor.rpc._pending_agent_calls


def _run_rpc_outbound_error(
    args: dict[str, Any],
    outbound_call: dict[str, Any],
    inbound_response: Any,
    expected_err: dict[str, Any],
    expect_dict: dict[str, Any],
    processor: MessageProcessor,
    outbound_messages: list[dict[str, Any]],
    captured_renderer_errors: list[dict[str, Any]],
) -> None:
    import asyncio

    from a2ui.core.exceptions import A2uiRpcError

    if args.get("outboundListener") is False:
        with pytest.raises(A2uiRpcError) as exc_info:
            _start_rpc_outbound_call(processor, outbound_call)
        assert exc_info.value.code == expected_err.get("code", "NO_LISTENER")
    elif "secondOutboundCall" in args:

        async def _expect_duplicate() -> None:
            pending = _start_rpc_outbound_call(processor, outbound_call)
            with pytest.raises(A2uiRpcError) as exc_info:
                _start_rpc_outbound_call(processor, args["secondOutboundCall"])
            assert exc_info.value.code == expected_err.get("code", "DUPLICATE")
            pending.cancel()

        asyncio.run(_expect_duplicate())
    elif inbound_response:

        async def _expect_inbound_error() -> None:
            pending = _start_rpc_outbound_call(processor, outbound_call)
            processor.process_messages(inbound_response)
            with pytest.raises(A2uiRpcError) as exc_info:
                await pending
            if "code" in expected_err:
                assert exc_info.value.code == expected_err["code"]
            if "message" in expected_err:
                assert expected_err["message"] in str(exc_info.value)

        asyncio.run(_expect_inbound_error())
    elif args.get("afterCall") == "cancel":

        async def _expect_cancelled() -> None:
            pending = _start_rpc_outbound_call(processor, outbound_call)
            processor.rpc.cancel_surface_calls(outbound_call.get("surfaceId"))
            with pytest.raises(A2uiRpcError) as exc_info:
                await pending
            assert exc_info.value.code == expected_err.get("code", "CANCELLED")

        asyncio.run(_expect_cancelled())
    elif args.get("afterCall") == "dispose":

        async def _expect_disposed() -> None:
            pending = _start_rpc_outbound_call(processor, outbound_call)
            processor.rpc.dispose()
            with pytest.raises(A2uiRpcError) as in_flight_exc:
                await pending
            expected_in_flight = (expect_dict.get("inFlightError") or {}).get(
                "code", "CANCELLED"
            )
            assert in_flight_exc.value.code == expected_in_flight
            with pytest.raises(A2uiRpcError) as exc_info:
                _start_rpc_outbound_call(processor, outbound_call)
            assert exc_info.value.code == expected_err.get("code", "DISPOSED")
            _assert_late_response_ignored(
                args,
                expect_dict,
                processor,
                outbound_messages,
                captured_renderer_errors,
            )

        asyncio.run(_expect_disposed())
    elif "timeoutMs" in outbound_call:

        async def _expect_timeout() -> None:
            with pytest.raises(A2uiRpcError) as exc_info:
                await _start_rpc_outbound_call(processor, outbound_call)
            assert exc_info.value.code == expected_err.get("code", "TIMEOUT")
            _assert_late_response_ignored(
                args,
                expect_dict,
                processor,
                outbound_messages,
                captured_renderer_errors,
            )

        asyncio.run(_expect_timeout())
    else:
        pytest.fail(f"Unhandled outboundCall error scenario in {current_case_key()}")


def _assert_outbound_call_agent_message(
    outbound_messages: list[dict[str, Any]], expected_outbound: dict[str, Any]
) -> str:
    call_msgs = [m for m in outbound_messages if "callAgentFunction" in m]
    assert (
        len(call_msgs) == 1
    ), f"Expected 1 outbound callAgentFunction message, got {call_msgs}"
    outbound = call_msgs[0]
    assert outbound.get("version") == expected_outbound.get("version")
    actual_call = outbound["callAgentFunction"]
    expected_call = expected_outbound["callAgentFunction"]
    assert actual_call.get("surfaceId") == expected_call.get("surfaceId")
    assert actual_call.get("callFunction") == expected_call.get("callFunction")
    call_id = actual_call.get("functionCallId")
    assert isinstance(call_id, str) and call_id
    return call_id


def _build_scenario_local_functions(
    local_funcs_spec: dict[str, Any] | None,
) -> list[Any]:
    from a2ui.core.catalog import FunctionImplementation

    if not isinstance(local_funcs_spec, dict):
        return []
    funcs: list[FunctionImplementation[Any]] = []
    for fn_name, spec in local_funcs_spec.items():
        ret_type = spec.get("returnType", "any")
        set_data = (spec.get("effect") or {}).get("setData")

        def _make_exec(sd: dict[str, Any] | None) -> Callable[..., Any]:
            def _exec(
                _args: dict[str, Any], ctx: DataContext, _abort: Any = None
            ) -> Any:
                if isinstance(sd, dict) and isinstance(sd.get("path"), str):
                    ctx.set(sd["path"], sd.get("value"))
                return None

            return _exec

        funcs.append(
            FunctionImplementation(
                name=fn_name,
                return_type=ret_type,
                schema={"type": "object"},
                execute=_make_exec(set_data),
            )
        )
    return funcs


def _find_node_by_id(node: Any, component_id: str) -> Any:
    from a2ui.core.resolution import is_component_node

    if node is None:
        return None
    if is_component_node(node) and node.component_id == component_id:
        return node
    if is_component_node(node):
        for val in node.props.values():
            found = _find_node_by_id(val, component_id)
            if found is not None:
                return found
    elif isinstance(node, list):
        for item in node:
            found = _find_node_by_id(item, component_id)
            if found is not None:
                return found
    elif isinstance(node, dict):
        for val in node.values():
            found = _find_node_by_id(val, component_id)
            if found is not None:
                return found
    return None


def _assert_surface_error(
    surface_errors: list[dict[str, Any]],
    expected_err: dict[str, Any] | None,
    outbound_call_id: str,
) -> None:
    if expected_err is None:
        return
    assert surface_errors, "Expected a surfaceError to be emitted, got none"
    actual = surface_errors[0]
    if "code" in expected_err:
        assert actual.get("code") == expected_err["code"]
    if "functionCallId" in expected_err:
        exp_id = (
            outbound_call_id
            if expected_err["functionCallId"] == "$outboundCallId"
            else expected_err["functionCallId"]
        )
        assert actual.get("functionCallId") == exp_id


def _run_ui_binding_scenario(
    scenario: dict[str, Any],
    expected: dict[str, Any],
    processor: MessageProcessor,
    outbound_messages: list[dict[str, Any]],
) -> None:
    import asyncio
    from a2ui.core.resolution import NodeResolver, ResolvedBinding
    from a2ui.core.state import ComponentModel

    assert_known_keys(scenario, _UI_BINDING_SCENARIO_KEYS, "args.uiBindingScenario key")
    surface_id = scenario["surfaceId"]
    scenario_cat_id = scenario["catalogId"]
    local_funcs = _build_scenario_local_functions(scenario.get("localFunctions"))
    scenario_cat = Catalog(
        catalog_id=scenario_cat_id,
        protocol_version="1.0",
        components=list(v10_catalog.components.values()),
        functions=local_funcs,
    )
    processor.catalogs = [*processor.catalogs, scenario_cat]
    processor.rpc.catalogs = [*processor.rpc.catalogs, scenario_cat]

    async def _run() -> None:
        processor.process_messages({
            "version": "1.0",
            "createSurface": {
                "surfaceId": surface_id,
                "catalogId": scenario_cat_id,
            },
        })
        surface = processor.model.get_surface(surface_id)
        assert surface is not None
        surface_errors: list[dict[str, Any]] = []
        surface.on_error.subscribe(surface_errors.append)

        raw_comps = (
            scenario["components"]
            if isinstance(scenario.get("components"), list)
            else ([scenario["component"]] if "component" in scenario else [])
        )
        for raw_comp in raw_comps:
            comp = dict(raw_comp)
            comp_id = comp.pop("id")
            comp_type = comp.pop("component")
            surface.components_model.add_component(
                ComponentModel(comp_id, comp_type, scenario_cat, comp)
            )

        resolver = NodeResolver(surface, scenario_cat)
        try:
            for _ in range(5):
                await asyncio.sleep(0)
            root = resolver.root
            assert root is not None, "Expected root ComponentNode to be mounted"
            obs_spec = scenario.get("observe") or {}
            obs_id = obs_spec.get("componentId", "root")
            obs_prop = obs_spec.get("property", "text")
            obs_node = _find_node_by_id(root, obs_id)
            assert obs_node is not None, f"Observed component '{obs_id}' not found"

            if "initialValue" in expected:
                initial_binding = obs_node.props.get(obs_prop)
                initial_val = (
                    initial_binding.value
                    if isinstance(initial_binding, ResolvedBinding)
                    else initial_binding
                )
                assert initial_val == expected.get("initialValue")

            call_id = _assert_outbound_call_agent_message(
                outbound_messages, expected["outboundCall"]
            )
            resp_payload: dict[str, Any] = {"functionCallId": call_id}
            if "inboundResponseError" in scenario:
                resp_payload["error"] = scenario["inboundResponseError"]
            else:
                resp_payload["value"] = scenario.get("inboundResponseValue")

            processor.process_messages({
                "version": "1.0",
                "agentFunctionResponse": resp_payload,
            })
            for _ in range(5):
                await asyncio.sleep(0)

            obs_node = _find_node_by_id(resolver.root, obs_id)
            assert obs_node is not None

            if "resolvedValue" in expected:
                resolved_binding = obs_node.props.get(obs_prop)
                resolved_val = (
                    resolved_binding.value
                    if isinstance(resolved_binding, ResolvedBinding)
                    else resolved_binding
                )
                assert resolved_val == expected.get("resolvedValue")

            if isinstance(expected.get("siblings"), dict):
                for sib_id, sib_props in expected["siblings"].items():
                    sib_node = _find_node_by_id(resolver.root, sib_id)
                    assert sib_node is not None, f"Sibling '{sib_id}' not found"
                    for prop_k, prop_v in sib_props.items():
                        raw_p = sib_node.props.get(prop_k)
                        actual_p = (
                            raw_p.value if isinstance(raw_p, ResolvedBinding) else raw_p
                        )
                        assert actual_p == prop_v

            if isinstance(expected.get("validationResult"), dict):
                exp_vr = expected["validationResult"]
                if "valid" in exp_vr:
                    assert obs_node.is_valid == exp_vr["valid"]
                if "message" in exp_vr:
                    first_msg = (
                        obs_node.validation_results[0].get("message")
                        if obs_node.validation_results
                        else (
                            obs_node.validation_errors[0]
                            if obs_node.validation_errors
                            else None
                        )
                    )
                    assert first_msg == exp_vr["message"]
                if "severity" in exp_vr:
                    assert obs_node.validation_results, "expected a validation result"
                    assert (
                        obs_node.validation_results[0].get("severity")
                        == exp_vr["severity"]
                    )
                if "errors" in exp_vr:
                    assert obs_node.validation_errors == exp_vr["errors"]

            _assert_surface_error(surface_errors, expected.get("surfaceError"), call_id)
        finally:
            resolver.dispose()
            surface.dispose()

    asyncio.run(_run())


def _run_ui_action_fallback_scenario(
    scenario: dict[str, Any],
    expected: dict[str, Any],
    processor: MessageProcessor,
    outbound_messages: list[dict[str, Any]],
) -> None:
    import asyncio
    import inspect

    assert_known_keys(
        scenario,
        _UI_ACTION_FALLBACK_SCENARIO_KEYS,
        "args.uiActionFallbackScenario key",
    )
    surface_id = scenario["surfaceId"]
    scenario_cat_id = scenario["catalogId"]
    local_funcs = _build_scenario_local_functions(scenario.get("localFunctions"))
    scenario_cat = Catalog(
        catalog_id=scenario_cat_id,
        protocol_version="1.0",
        components=[],
        functions=local_funcs,
    )
    processor.catalogs = [*processor.catalogs, scenario_cat]
    processor.rpc.catalogs = [*processor.rpc.catalogs, scenario_cat]

    async def _run() -> None:
        processor.process_messages({
            "version": "1.0",
            "createSurface": {
                "surfaceId": surface_id,
                "catalogId": scenario_cat_id,
            },
        })
        surface = processor.model.get_surface(surface_id)
        assert surface is not None
        surface_errors: list[dict[str, Any]] = []
        surface.on_error.subscribe(surface_errors.append)
        context = DataContext(surface=surface, path="/")
        try:
            action_res = context.resolve_action(scenario["actionPayload"])
            for _ in range(5):
                await asyncio.sleep(0)
            call_id = _assert_outbound_call_agent_message(
                outbound_messages, expected["outboundCall"]
            )
            resp_payload: dict[str, Any] = {"functionCallId": call_id}
            if "inboundResponseError" in scenario:
                resp_payload["error"] = scenario["inboundResponseError"]
            else:
                resp_payload["value"] = scenario.get("inboundResponseValue")

            processor.process_messages({
                "version": "1.0",
                "agentFunctionResponse": resp_payload,
            })
            for _ in range(5):
                await asyncio.sleep(0)

            if "result" in expected:
                if hasattr(action_res, "peek") and callable(action_res.peek):
                    result = action_res.peek()
                elif inspect.isawaitable(action_res):
                    result = await action_res
                else:
                    result = action_res
                assert result == expected.get("result")

            if "dataModel" in expected:
                assert surface.data_model.get("/") == expected["dataModel"]

            _assert_surface_error(surface_errors, expected.get("surfaceError"), call_id)
        finally:
            surface.dispose()

    asyncio.run(_run())


def validate_handle_rpc_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _HANDLE_RPC_CASE_KEYS, "case key")
    args = case.get("args", {})
    assert_known_keys(args, _HANDLE_RPC_ARGS_KEYS, "args key")
    expect_dict = case.get("expect") or {}
    assert_known_keys(expect_dict, _HANDLE_RPC_EXPECT_KEYS, "expect key")

    message = args.get("message")
    outbound_call = args.get("outboundCall")
    inbound_response = args.get("inboundResponse")
    fn_metadata = args.get("functionMetadata", {})
    user_activation = bool(args.get("userActivationPresent", False))

    cat_id, cat_version = _resolve_rpc_catalog_info(args, message, outbound_call, case)
    funcs_by_cat = _build_rpc_mock_functions(fn_metadata, cat_id)
    catalogs = _build_rpc_catalogs(cat_id, cat_version, funcs_by_cat)
    outbound_messages: list[dict[str, Any]] = []
    captured_renderer_errors: list[dict[str, Any]] = []
    has_listener = args.get("outboundListener", True) is not False
    processor = MessageProcessor(
        catalogs=catalogs,
        options=MessageProcessorOptions(
            outbound_listener=(
                (lambda msg: outbound_messages.append(msg)) if has_listener else None
            ),
            error_handler=lambda msg: captured_renderer_errors.append(msg),
        ),
    )
    _setup_rpc_surface_if_needed(args, catalogs[0], catalogs, cat_version, processor)

    handled = False
    if message:
        _verify_rpc_inbound_message(
            message, case, processor, user_activation, captured_renderer_errors
        )
        handled = True

    has_err = bool(case.get("expectError") or expect_dict.get("error"))
    if outbound_call and inbound_response and not has_err:
        _run_rpc_outbound_success(
            outbound_call, inbound_response, expect_dict, processor
        )
        handled = True
    elif outbound_call and has_err:
        expected_err = case.get("expectError") or expect_dict.get("error") or {}
        _run_rpc_outbound_error(
            args,
            outbound_call,
            inbound_response,
            expected_err,
            expect_dict,
            processor,
            outbound_messages,
            captured_renderer_errors,
        )
        handled = True

    if "uiBindingScenario" in args:
        _run_ui_binding_scenario(
            args["uiBindingScenario"], expect_dict, processor, outbound_messages
        )
        handled = True

    if "uiActionFallbackScenario" in args:
        _run_ui_action_fallback_scenario(
            args["uiActionFallbackScenario"],
            expect_dict,
            processor,
            outbound_messages,
        )
        handled = True

    if not handled:
        pytest.fail(f"No handle_rpc scenario branch matched in {current_case_key()}")


def _resolve_rpc_catalog_info(
    args: dict[str, Any],
    message: Any,
    outbound_call: Any,
    case: dict[str, Any],
) -> tuple[str, str]:
    cat_id = args.get("catalogId")
    if not cat_id and isinstance(message, dict) and "callRendererFunction" in message:
        msg_cat_id = (
            message.get("callRendererFunction", {})
            .get("callFunction", {})
            .get("catalogId")
        )
        expect_err_msg = (
            case.get("expect", {})
            .get("response", {})
            .get("rendererFunctionResponse", {})
            .get("error", {})
            .get("message", "")
        )
        if "Catalog not found" not in expect_err_msg:
            cat_id = msg_cat_id
    if not cat_id and isinstance(outbound_call, dict):
        cat_id = outbound_call.get("callFunction", {}).get("catalogId")
    cat_spec = case.get("catalog") if isinstance(case.get("catalog"), dict) else {}
    cat_version = (
        args.get("catalogVersion")
        or cat_spec.get("protocolVersion")
        or case.get("protocolVersion")
        or "1.0"
    )
    return cat_id or "basic", cat_version


def _build_rpc_catalogs(
    cat_id: str, cat_version: str, funcs_by_cat: dict[str, list[Any]]
) -> list[Catalog]:
    primary_funcs = list(funcs_by_cat.get(cat_id, []))
    fn_names = {f.name for f in primary_funcs}
    if cat_id == "basic":
        for bf in v10_catalog.functions.values():
            if bf.name not in fn_names:
                primary_funcs.append(bf)
    cat = Catalog(
        catalog_id=cat_id,
        protocol_version=cat_version,
        components=[],
        functions=primary_funcs,
    )
    catalogs: list[Catalog] = [cat]
    for extra_cat_id, extra_funcs in funcs_by_cat.items():
        if extra_cat_id == cat_id:
            continue
        merged_extra = list(extra_funcs)
        if extra_cat_id == "basic":
            extra_names = {f.name for f in merged_extra}
            for bf in v10_catalog.functions.values():
                if bf.name not in extra_names:
                    merged_extra.append(bf)
        catalogs.append(
            Catalog(
                catalog_id=extra_cat_id,
                protocol_version=cat_version,
                components=[],
                functions=merged_extra,
            )
        )
    if not any(c.catalog_id == "basic" for c in catalogs):
        catalogs.append(
            Catalog(
                catalog_id="basic",
                protocol_version=cat_version,
                components=[],
                functions=list(v10_catalog.functions.values()),
            )
        )
    return catalogs


def _setup_rpc_surface_if_needed(
    args: dict[str, Any],
    cat: Catalog,
    catalogs: list[Catalog],
    cat_version: str,
    processor: MessageProcessor,
) -> None:
    setup_sid = args.get("surfaceId")
    if not setup_sid or not isinstance(setup_sid, str):
        return
    setup_surface = SurfaceModel(
        surface_id=setup_sid,
        default_catalog=cat,
        available_catalogs={c.catalog_id: c for c in catalogs},
        protocol_version=cat_version,
    )
    if isinstance(args.get("dataModel"), dict):
        setup_surface.data_model.set("/", args["dataModel"])
    processor.model.add_surface(setup_surface)


def _assert_rpc_response_payload(
    responses: list[Any], expect_resp: dict[str, Any] | None
) -> None:
    if expect_resp is None:
        assert len(responses) == 0
        return
    assert len(responses) == 1
    actual = responses[0]
    assert actual.get("version") == expect_resp.get("version")
    actual_rf = actual.get("rendererFunctionResponse", {})
    expected_rf = expect_resp.get("rendererFunctionResponse", {})
    assert actual_rf.get("functionCallId") == expected_rf.get("functionCallId")
    if "value" in expected_rf:
        assert actual_rf.get("value") == expected_rf.get("value")
    if "error" in expected_rf:
        actual_err = actual_rf.get("error", {})
        assert actual_err.get("code") == expected_rf["error"].get("code")
        if "message" in expected_rf["error"]:
            assert expected_rf["error"]["message"] in actual_err.get("message", "")


def _verify_rpc_inbound_message(
    message: Any,
    case: dict[str, Any],
    processor: MessageProcessor,
    user_activation: bool,
    captured_renderer_errors: list[dict[str, Any]],
) -> None:
    import asyncio
    from a2ui.core.processing import ExecutionContext

    expect_dict = case.get("expect") or {}
    expect_err = case.get("expectError") or expect_dict.get("error")
    if expect_err:
        with assert_raises(expect_err, captured_renderer_errors):
            processor.process_messages(message)
    elif "response" in expect_dict:
        responses = asyncio.run(
            processor.process_messages_async(
                message,
                context=ExecutionContext(is_user_activated=user_activation),
            )
        )
        _assert_rpc_response_payload(responses, expect_dict["response"])
        if expect_dict["response"] is None:
            # An ignored message: no surface error and no pending calls.
            assert not captured_renderer_errors
            assert not processor.rpc._pending_agent_calls
    else:
        pytest.fail(
            "Inbound handle_rpc case requires expectError, expect.error, or"
            f" expect.response in {current_case_key()}"
        )


HANDLERS: dict[str, Handler] = {
    "handle_rpc": validate_handle_rpc_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
