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

"""Which test module runs each core action, and the cases Python cannot pass.

Mirrors `dart/a2ui_core/test/conformance/suite_registry.dart`, routing by action
so newly added `conformance/core/*.yaml` suites using existing actions are
discovered automatically without editing this file.
"""

from __future__ import annotations

_ACTIONS = "test_actions_conformance.py"
_AGENT_FUNCTION_ROUTING = "test_agent_function_routing_conformance.py"
_CATALOG = "test_catalog_conformance.py"
_COMMON_TYPES = "test_common_types_conformance.py"
_DATA_MODEL = "test_data_model_conformance.py"
_EXPRESSIONS = "test_expressions_conformance.py"
_FUNCTIONS = "test_functions_conformance.py"
_MESSAGE_PROCESSOR = "test_message_processor_conformance.py"
_MESSAGE_PROCESSOR_SCALING = "test_message_processor_scaling_conformance.py"
_MULTI_CATALOG = "test_multi_catalog_conformance.py"
_NODE_RESOLUTION = "test_node_resolution_conformance.py"
_RPC = "test_rpc_conformance.py"
_VALIDATOR = "test_validator_conformance.py"


# Maps each conformance case `action` to the test module in this directory that
# runs it. Suites in `conformance/core/*.yaml` are discovered automatically;
# `test_suite_registry.py` checks that every runnable case's action has an owner
# here (or in `SUITE_ACTION_OVERRIDES`) and that every module checks its
# handlers cover the actions routed to it.
ACTION_OWNERS: dict[str, str] = {
    "agent_to_renderer_schema": _COMMON_TYPES,
    "common_types_schema": _COMMON_TYPES,
    "data_model": _DATA_MODEL,
    "derive": _CATALOG,
    "dispatch_action": _ACTIONS,
    "evaluate_function": _FUNCTIONS,
    "from_json": _CATALOG,
    "get_renderer_capabilities": _MESSAGE_PROCESSOR,
    "get_renderer_data_model": _MESSAGE_PROCESSOR,
    "handle_rpc": _RPC,
    "measure_growth": _MESSAGE_PROCESSOR_SCALING,
    "parse_expression_template": _EXPRESSIONS,
    "process_messages": _MESSAGE_PROCESSOR,
    "resolve_nodes": _NODE_RESOLUTION,
    "resolve_path": _MESSAGE_PROCESSOR,
    "round_trip": _CATALOG,
    "route_agent_function": _AGENT_FUNCTION_ROUTING,
    "select_catalog": _MULTI_CATALOG,
    "to_json": _CATALOG,
    "validate": _VALIDATOR,
    "validate_common_type": _COMMON_TYPES,
    "validation_schema": _CATALOG,
}


# Per-suite overrides for actions whose execution context differs across suites
# (for example, `resolve_path` runs against DataContext in `data_context.yaml`
# and against MessageProcessor in `message_processor_v0_9.yaml`).
SUITE_ACTION_OVERRIDES: dict[tuple[str, str], str] = {
    ("core/data_context.yaml", "resolve_path"): _DATA_MODEL,
}


def owner_for_case(rel_path: str, action: object) -> str | None:
    """The test module file name that owns `(rel_path, action)`, if known."""
    if not isinstance(action, str):
        return None
    override = SUITE_ACTION_OVERRIDES.get((rel_path, action))
    if override is not None:
        return override
    return ACTION_OWNERS.get(action)


# Suites the core library cannot meaningfully execute, with the reason for each.
UNRUNNABLE_SUITES: dict[str, str] = {
    "core/accessibility.yaml": (
        "Accessibility attributes are applied by the UI framework renderers"
        " (Lit, React, Angular, Flutter, SwiftUI), which the core library does"
        " not have access to. Pending v1.0 catalogs for those renderers."
    ),
    "core/adapter_conformance.yaml": (
        "Adapter conformance cases render a surface with a UI framework"
        " (Lit, React, Angular, Flutter, SwiftUI), which the core library"
        " does not have; the framework adapter harnesses run them."
    ),
}


# Individual `<suite>#<case>` entries that use an optional feature or key the
# Python core SDK does not implement. Checked before `assert_known_keys` and
# recorded as `skipped` with their reason.
UNSUPPORTED: dict[str, str] = {
    "core/message_processor_v1_0.yaml#test_v10_call_validation_config_relaxes_strict_processor": (
        "Per-call validationConfig on process_messages is an optional"
        " renderer-app feature not implemented by the Python core SDK."
    ),
    "core/message_processor_v1_0.yaml#test_v10_call_validation_config_tightens_permissive_processor": (
        "Per-call validationConfig on process_messages is an optional"
        " renderer-app feature not implemented by the Python core SDK."
    ),
    "core/message_processor_v1_0.yaml#test_v10_call_validation_config_leaves_out_rules_as_strict": (
        "Per-call validationConfig on process_messages is an optional"
        " renderer-app feature not implemented by the Python core SDK."
    ),
    # The suite offers this case and
    # test_agent_routing_cancelled_call_is_sent_again_on_unrelated_change as
    # alternatives; a core runs the one that fits its data model.
    "core/agent_function_routing.yaml#test_agent_routing_cancelled_call_is_sent_again_when_its_value_is_rewritten": (
        "The data model does not notify subscribers when a path is set to an"
        " equal value, so the binding does not re-evaluate; the rule is covered"
        " by test_agent_routing_cancelled_call_is_sent_again_on_unrelated_change."
    ),
}


# Individual `<suite>#<case>` entries that exercise a real behavioural gap in
# the Python core SDK. Executed strictly and recorded as `xfailed`.
EXPECTED_FAILURES: dict[str, str] = {
    "core/validator_v0_8.yaml#test_v08_topology_plain_string_property_not_treated_as_child_ref": (
        "Python core v0.8 topology checks read a string property as a child"
        " reference when it names a component on the surface."
    ),
    "core/validator_v0_8.yaml#test_v08_topology_plain_string_property_does_not_close_cycle": (
        "Python core v0.8 topology checks read a string property as a child"
        " reference when it names a component on the surface."
    ),
}
