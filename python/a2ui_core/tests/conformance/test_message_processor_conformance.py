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

"""Runs the message processor cases.

The `process_messages`, `get_renderer_capabilities`,
`get_renderer_data_model` and `resolve_path` cases of
`core/message_processor_v0_8.yaml`, `core/message_processor_v0_9.yaml`,
`core/message_processor_v1_0.yaml`, `core/add_catalog.yaml`,
`core/composition_constraints.yaml` and `core/reserved_keys.yaml`. Their
`validate` cases run in `test_validator_conformance.py`.
"""

from __future__ import annotations

from typing import Any

import pytest

from a2ui.core.processing import CapabilitiesOptions, MessageProcessor
from a2ui.core.schema import ProtocolVersion

from .catalogs import get_catalogs_for_test_case
from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    current_case_key,
    module_cases,
    resolve_protocol_version,
    run_conformance_case,
)
from .processing_cases import (
    validate_process_messages_case,
    validate_resolve_path_case,
)


_CAPABILITIES_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalog",
    "catalogs",
    "expect",
    "protocolVersion",
})


_CAPABILITIES_ARGS_KEYS: frozenset[str] = frozenset({
    "componentEnvelopeRef",
    "includeInlineCatalogs",
    "version",
    "versions",
})


def validate_capabilities_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _CAPABILITIES_CASE_KEYS, "case key")
    assert "expect" in case, "capabilities case requires 'expect'"
    catalogs = get_catalogs_for_test_case(case)
    processor = MessageProcessor(catalogs)
    args = case.get("args") or {}
    assert_known_keys(args, _CAPABILITIES_ARGS_KEYS, "args key")
    raw_versions = args.get("versions") or (
        [args["version"]]
        if "version" in args
        else [resolve_protocol_version(case) or "v0.9"]
    )
    p_versions = [
        ProtocolVersion(v) if v in ProtocolVersion._value2member_map_ else v
        for v in raw_versions
    ]
    opts = CapabilitiesOptions(
        versions=p_versions,
        include_inline_catalogs=bool(args.get("includeInlineCatalogs", False)),
        component_envelope_ref=args.get(
            "componentEnvelopeRef", "common_types.json#/$defs/ComponentCommon"
        ),
    )
    caps = processor.get_renderer_capabilities(opts)
    expected = case.get("expect", {})
    assert caps == expected


_GET_DATA_MODEL_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalogPaths",
    "expect",
    "messages",
    "payload",
    "protocolVersion",
    "steps",
})


_GET_DATA_MODEL_ARGS_KEYS: frozenset[str] = frozenset({
    "version",
})


_GET_DATA_MODEL_STEP_KEYS: frozenset[str] = frozenset({
    "messages",
    "payload",
})


def _feed_renderer_data_model_messages(
    processor: MessageProcessor, case: dict[str, Any]
) -> None:
    steps = case.get("steps")
    if steps:
        for idx, step in enumerate(steps):
            assert_known_keys(step, _GET_DATA_MODEL_STEP_KEYS, f"steps[{idx}] key")
            msgs = step.get("messages") or step.get("payload")
            assert msgs, f"Step {idx} has no messages or payload"
            processor.process_messages(msgs)
        return
    msgs = case.get("messages") or ([case["payload"]] if "payload" in case else [])
    assert msgs, "get_renderer_data_model case has no messages or payload"
    processor.process_messages(msgs)


def validate_get_renderer_data_model_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _GET_DATA_MODEL_CASE_KEYS, "case key")
    assert "expect" in case, "get_renderer_data_model case requires 'expect'"
    processor = MessageProcessor(get_catalogs_for_test_case(case))
    _feed_renderer_data_model_messages(processor, case)
    args = case.get("args") or {}
    assert_known_keys(args, _GET_DATA_MODEL_ARGS_KEYS, "args key")
    ver = args.get("version") or resolve_protocol_version(case)
    res = processor.get_renderer_data_model(ver)
    expected = case.get("expect")
    if expected is None:
        assert res is None
    elif isinstance(expected, dict):
        assert res == (expected["data"] if "data" in expected else expected)
    else:
        pytest.fail(f"Unexpected expect value {expected!r} in {current_case_key()}")


HANDLERS: dict[str, Handler] = {
    "get_renderer_capabilities": validate_capabilities_case,
    "get_renderer_data_model": validate_get_renderer_data_model_case,
    "process_messages": validate_process_messages_case,
    "resolve_path": validate_resolve_path_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
