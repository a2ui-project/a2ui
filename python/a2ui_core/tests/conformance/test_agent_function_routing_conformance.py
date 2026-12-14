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

"""Runs `core/agent_function_routing.yaml`: routing calls to agent functions."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import json
from typing import Any

import pytest

from a2ui.core.catalog import Catalog, FunctionApi
from a2ui.core.common import to_canonical_version, to_protocol_version
from a2ui.core.processing import MessageProcessor, MessageProcessorOptions
from a2ui.core.resolution import ComponentContext, DataContext, GenericBinder
from a2ui.core.state import ComponentModel

from .catalogs import v09_catalog, v10_catalog
from .harness import (
    Handler,
    assert_handlers_cover,
    case_ids,
    module_cases,
    run_conformance_case,
)


def _routing_catalogs(case: dict[str, Any], version: str) -> list[Catalog]:
    """Builds the catalogs of a `route_agent_function` case.

    `localFunctions` take the SDK's basic catalog implementations for the
    case's protocol version. `agentFunctions` are declared with their argument
    schema and no implementation, so they are schema-only.
    """
    basic = v10_catalog if to_canonical_version(version) == "1.0" else v09_catalog
    catalogs = []
    for spec in case.get("catalogs") or []:
        functions: list[Any] = [
            basic.functions[name] for name in spec.get("localFunctions") or []
        ]
        for name, declaration in (spec.get("agentFunctions") or {}).items():
            functions.append(
                FunctionApi(
                    name=name,
                    schema=declaration["args"],
                    return_type=declaration.get("returnType", "any"),
                    requires_user_activation=declaration.get(
                        "requiresUserActivation", False
                    ),
                    allowed_callers=declaration.get("allowedCallers", "rendererOnly"),
                )
            )
        catalogs.append(Catalog(spec["catalogId"], version, [], functions))
    return catalogs


async def _flush_async_work() -> None:
    """Lets the callbacks of settled futures, and those they schedule, run."""
    for _ in range(5):
        await asyncio.sleep(0)


async def _run_route_agent_function_case(case: dict[str, Any]) -> None:
    version = case["protocolVersion"]
    wire_version = to_protocol_version(version).value
    surface_spec = case.get("surface") or {}
    outbound: list[dict[str, Any]] = []
    processor = MessageProcessor(
        _routing_catalogs(case, version),
        options=MessageProcessorOptions(
            outbound_listener=(
                None
                if surface_spec.get("outboundListener") is False
                else outbound.append
            ),
        ),
    )
    create_surface: dict[str, Any] = {"surfaceId": "main"}
    if "catalogId" in surface_spec:
        create_surface["catalogId"] = surface_spec["catalogId"]
    processor.process_messages(
        [{"version": wire_version, "createSurface": create_surface}]
    )
    surface = processor.model.get_surface("main")
    assert surface is not None
    if case.get("dataModel") is not None:
        surface.data_model.set("/", case["dataModel"])

    errors: list[dict[str, Any]] = []
    surface.on_error.subscribe(errors.append)
    actions: list[dict[str, Any]] = []
    surface.on_action.subscribe(actions.append)
    context = DataContext(surface, "/")
    # Current values of the binding and check evaluations, in order.
    values: list[Any] = []
    evaluations: list[Callable[[], Any]] = []
    disposables: list[Callable[[], None]] = []
    outbound_seen = 0
    errors_seen = 0
    actions_seen = 0
    try:
        for index, step in enumerate(case.get("steps") or []):
            label = f"step {index}"
            if "evaluate" in step:
                kind = step.get("as", "binding")
                if kind == "action":
                    context.resolve_action({"functionCall": step["evaluate"]})
                elif kind == "event":
                    # As the generic binder runs a component's event action.
                    resolved = context.resolve_action(
                        {"event": step["evaluate"]}, is_user_activated=True
                    )
                    surface.dispatch_action(resolved, "probe")
                elif kind == "check":
                    probe_id = f"probe_{len(evaluations)}"
                    comp = ComponentModel(
                        probe_id,
                        "Probe",
                        surface.default_catalog or processor.catalogs[0],
                        {
                            "checks": [{
                                "condition": step["evaluate"],
                                "message": "Check failed",
                            }]
                        },
                    )
                    surface.components_model.add_component(comp)
                    binder = GenericBinder(ComponentContext(comp, context))
                    disposables.append(binder.dispose)
                    evaluations.append(lambda b=binder: b.current_props.get("isValid"))
                else:
                    slot = len(values)
                    values.append(None)

                    def _on_change(value: Any, slot: int = slot) -> None:
                        values[slot] = value

                    sub = context.subscribe_dynamic_value(step["evaluate"], _on_change)
                    values[slot] = sub.value
                    disposables.append(sub.unsubscribe)
                    evaluations.append(lambda s=slot: values[s])
            elif "respond" in step:
                response = dict(step["respond"])
                call_index = response.pop("call")
                calls = [m for m in outbound if "callAgentFunction" in m]
                call_id = calls[call_index]["callAgentFunction"]["functionCallId"]
                processor.process_messages([{
                    "version": "1.0",
                    "agentFunctionResponse": {"functionCallId": call_id, **response},
                }])
            elif "updateData" in step:
                surface.data_model.set(
                    step["updateData"]["path"], step["updateData"]["value"]
                )
            elif step.get("cancelSurfaceCalls") is True:
                processor.rpc.cancel_surface_calls("main")
            elif step.get("deleteSurface") is True:
                processor.process_messages(
                    [{"version": wire_version, "deleteSurface": {"surfaceId": "main"}}]
                )
            else:
                pytest.fail(
                    f"{label}: a step needs 'evaluate', 'respond', 'updateData',"
                    " 'cancelSurfaceCalls' or 'deleteSurface'."
                )
            await _flush_async_work()

            sent = outbound[outbound_seen:]
            outbound_seen = len(outbound)
            for message in sent:
                assert "callAgentFunction" in message, f"{label}: unexpected {message}"
                assert message["callAgentFunction"]["surfaceId"] == "main", label
            sent_payloads = [m["callAgentFunction"]["callFunction"] for m in sent]
            expected_payloads = step.get("expectOutbound", [])
            if step.get("outboundInAnyOrder"):
                sent_payloads = sorted(sent_payloads, key=_canonical_json)
                expected_payloads = sorted(expected_payloads, key=_canonical_json)
            assert (
                sent_payloads == expected_payloads
            ), f"{label}: outbound callFunction payloads"

            reported = errors[errors_seen:]
            errors_seen = len(errors)
            expected_errors = step.get("expectErrors", [])
            assert len(reported) == len(
                expected_errors
            ), f"{label}: reported {reported}"
            for actual, expected in zip(reported, expected_errors):
                assert actual["code"] == expected["code"], f"{label}: {actual}"
                if "message" in expected:
                    assert (
                        expected["message"] in actual["message"]
                    ), f"{label}: {actual}"

            dispatched = actions[actions_seen:]
            actions_seen = len(actions)
            assert [
                {
                    key: action[key]
                    for key in ("name", "context", "userMessage")
                    if key in action
                }
                for action in dispatched
            ] == step.get("expectActions", []), f"{label}: dispatched actions"

            if "expectValues" in step:
                assert [read() for read in evaluations] == step[
                    "expectValues"
                ], f"{label}: values"
    finally:
        for dispose in disposables:
            dispose()


def _canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True)


def validate_route_agent_function_case(case: dict[str, Any]) -> None:
    """Runs a `route_agent_function` case.

    Function calls are evaluated on surface `main`, created through a
    `MessageProcessor`, and the `callAgentFunction` messages it sends are
    answered with `agentFunctionResponse`. A `binding` subscribes to the call
    as a dynamic value, as a component binding does; a `check` subscribes to it
    as the condition of a check rule, as the generic binder does; an `action`
    resolves it as the `functionCall` of an action, within a user activation;
    an `event` resolves an event action within a user activation and dispatches
    it, as the generic binder does for a component's action.
    """
    asyncio.run(_run_route_agent_function_case(case))


HANDLERS: dict[str, Handler] = {
    "route_agent_function": validate_route_agent_function_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
