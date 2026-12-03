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

"""Which test module runs each core suite action, and the cases Python cannot pass.

Mirrors `dart/a2ui_core/test/conformance/suite_registry.dart`.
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


# Maps each `conformance/core/*.yaml` suite to the actions its cases use, and
# each action to the test module in this directory that runs those cases.
# Every suite on disk is either listed here or in UNRUNNABLE_SUITES, and the
# actions listed for a suite are exactly the ones its cases use;
# `test_suite_registry.py` checks both. Each module checks that its handlers
# are exactly the actions routed to it.
#
# An action runs in the module that owns the code it exercises, whichever
# suite the case comes from:
# - `validate` cases run in the validator module. Python has one `validate`
#   handler, which runs the payload validator, so every suite's `validate`
#   cases go there. Dart instead runs the `validate` cases of the expressions,
#   functions, index_function, multi_catalog, composition_constraints and
#   message_processor_v1_0 suites through its message processor test, and
#   those of data_deletion and data_model_pointers through its data model
#   test, because its runners for those files read their cases differently.
# - `process_messages` and `get_renderer_*` cases run in the message
#   processor module.
# - `resolve_path` cases run in the message processor module for the
#   message processor suites and in the data model module for
#   data_context.yaml, as in Dart.
# - Every other action belongs to one suite family and runs in its module.
CORE_SUITE_ACTIONS: dict[str, dict[str, str]] = {
    "core/actions.yaml": {"dispatch_action": _ACTIONS},
    "core/add_catalog.yaml": {"process_messages": _MESSAGE_PROCESSOR},
    "core/agent_function_routing.yaml": {
        "route_agent_function": _AGENT_FUNCTION_ROUTING
    },
    "core/agent_to_renderer.yaml": {"agent_to_renderer_schema": _COMMON_TYPES},
    "core/catalog.yaml": {
        "derive": _CATALOG,
        "from_json": _CATALOG,
        "round_trip": _CATALOG,
        "to_json": _CATALOG,
        "validation_schema": _CATALOG,
    },
    "core/common_types.yaml": {
        "common_types_schema": _COMMON_TYPES,
        "validate_common_type": _COMMON_TYPES,
    },
    "core/composition_constraints.yaml": {
        "process_messages": _MESSAGE_PROCESSOR,
        "validate": _VALIDATOR,
    },
    "core/data_context.yaml": {"resolve_path": _DATA_MODEL},
    "core/data_deletion.yaml": {"validate": _VALIDATOR},
    "core/data_model.yaml": {"data_model": _DATA_MODEL},
    "core/data_model_pointers.yaml": {"validate": _VALIDATOR},
    "core/error_responses.yaml": {"validate": _VALIDATOR},
    "core/expressions.yaml": {
        "parse_expression_template": _EXPRESSIONS,
        "validate": _VALIDATOR,
    },
    "core/functions.yaml": {
        "evaluate_function": _FUNCTIONS,
        "validate": _VALIDATOR,
    },
    "core/index_function.yaml": {"validate": _VALIDATOR},
    "core/message_processor_scaling.yaml": {
        "measure_growth": _MESSAGE_PROCESSOR_SCALING
    },
    "core/message_processor_v0_8.yaml": {
        "get_renderer_capabilities": _MESSAGE_PROCESSOR,
        "process_messages": _MESSAGE_PROCESSOR,
    },
    "core/message_processor_v0_9.yaml": {
        "get_renderer_capabilities": _MESSAGE_PROCESSOR,
        "get_renderer_data_model": _MESSAGE_PROCESSOR,
        "process_messages": _MESSAGE_PROCESSOR,
        "resolve_path": _MESSAGE_PROCESSOR,
    },
    "core/message_processor_v1_0.yaml": {
        "get_renderer_capabilities": _MESSAGE_PROCESSOR,
        "get_renderer_data_model": _MESSAGE_PROCESSOR,
        "process_messages": _MESSAGE_PROCESSOR,
        "validate": _VALIDATOR,
    },
    "core/multi_catalog.yaml": {
        "select_catalog": _MULTI_CATALOG,
        "validate": _VALIDATOR,
    },
    "core/node_resolution.yaml": {"resolve_nodes": _NODE_RESOLUTION},
    "core/reserved_keys.yaml": {
        "process_messages": _MESSAGE_PROCESSOR,
        "validate": _VALIDATOR,
    },
    "core/rpc_functions.yaml": {"handle_rpc": _RPC},
    "core/validation_result.yaml": {"validate": _VALIDATOR},
    "core/validator_v0_8.yaml": {"validate": _VALIDATOR},
    "core/validator_v0_9.yaml": {"validate": _VALIDATOR},
    "core/validator_v1_0.yaml": {"validate": _VALIDATOR},
}


def routes_for_module(module: str) -> set[tuple[str, str]]:
    """The (suite, action) pairs `CORE_SUITE_ACTIONS` routes to a module file name."""
    return {
        (suite, action)
        for suite, actions in CORE_SUITE_ACTIONS.items()
        for action, owner in actions.items()
        if owner == module
    }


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
