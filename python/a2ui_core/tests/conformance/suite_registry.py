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

"""Which test module runs each core suite, and the cases Python cannot pass.

Mirrors `dart/a2ui_core/test/conformance/suite_registry.dart`.
"""

from __future__ import annotations


# Maps each `conformance/core/*.yaml` suite to the test module in this
# directory that runs it. Every suite on disk is either listed here or in
# UNRUNNABLE_SUITES; `test_suite_registry.py` checks both, and each module
# checks that it has a handler for every action its suites use.
CORE_SUITES: dict[str, str] = {
    "core/actions.yaml": "test_actions_conformance.py",
    "core/add_catalog.yaml": "test_message_processor_conformance.py",
    "core/agent_function_routing.yaml": "test_agent_function_routing_conformance.py",
    "core/agent_to_renderer.yaml": "test_common_types_conformance.py",
    "core/catalog.yaml": "test_catalog_conformance.py",
    "core/common_types.yaml": "test_common_types_conformance.py",
    "core/composition_constraints.yaml": "test_message_processor_conformance.py",
    "core/data_context.yaml": "test_data_model_conformance.py",
    "core/data_deletion.yaml": "test_data_model_conformance.py",
    "core/data_model.yaml": "test_data_model_conformance.py",
    "core/data_model_pointers.yaml": "test_data_model_conformance.py",
    "core/error_responses.yaml": "test_validator_conformance.py",
    "core/expressions.yaml": "test_expressions_conformance.py",
    "core/functions.yaml": "test_functions_conformance.py",
    "core/index_function.yaml": "test_functions_conformance.py",
    "core/message_processor_scaling.yaml": (
        "test_message_processor_scaling_conformance.py"
    ),
    "core/message_processor_v0_8.yaml": "test_message_processor_conformance.py",
    "core/message_processor_v0_9.yaml": "test_message_processor_conformance.py",
    "core/message_processor_v1_0.yaml": "test_message_processor_conformance.py",
    "core/multi_catalog.yaml": "test_multi_catalog_conformance.py",
    "core/node_resolution.yaml": "test_node_resolution_conformance.py",
    "core/reserved_keys.yaml": "test_message_processor_conformance.py",
    "core/rpc_functions.yaml": "test_rpc_conformance.py",
    "core/validation_result.yaml": "test_validator_conformance.py",
    "core/validator_v0_8.yaml": "test_validator_conformance.py",
    "core/validator_v0_9.yaml": "test_validator_conformance.py",
    "core/validator_v1_0.yaml": "test_validator_conformance.py",
}


def suites_for_module(module: str) -> list[str]:
    """The suites `CORE_SUITES` assigns to a test module file name."""
    return sorted(suite for suite, owner in CORE_SUITES.items() if owner == module)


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
