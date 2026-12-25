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

"""Conformance harness for `conformance/extensions/a2a/a2a_integration.yaml`."""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

from a2a.server.agent_execution import RequestContext
import pytest

from a2ui.a2a import (
    create_a2ui_part,
    get_a2ui_agent_extension,
    get_a2ui_datapart,
    get_a2ui_extension_uri,
    is_a2ui_part,
    try_activate_a2ui_extension,
)
from a2ui.a2a._compat import make_data_part

from a2ui.a2a.extension import _select_newest_a2ui_extension
from a2ui.core.common import to_protocol_version

# Loaded by path and registered under this name by ../conftest.py.
from a2ui_core_tests_conformance_case_runner import (
    CASE_METADATA_KEYS,
    CaseRunner,
    Handler,
    assert_known_keys,
    load_named_cases,
)


def _params_dict(params: object) -> dict:
    """Reads AgentExtension params as a plain dict on 0.3 and 1.x."""
    if not params:
        return {}
    from google.protobuf.message import Message

    if isinstance(params, Message):
        from google.protobuf.json_format import MessageToDict

        return MessageToDict(params)
    return dict(params)


SUITE = "extensions/a2a/a2a_integration.yaml"

# Actions or `<action>.<key path>` entries that this harness does not implement,
# mapped to the reason each matching case is recorded as skipped.
UNSUPPORTED: dict[str, str] = {}

# `<suite>#<case>` entries that exercise a known gap, executed strictly as xfail.
EXPECTED_FAILURES: dict[str, str] = {}

RUNNER = CaseRunner(
    unsupported=UNSUPPORTED,
    expected_failures=EXPECTED_FAILURES,
    harness="Python A2A",
)

_KNOWN_KEYS: dict[str, frozenset[str]] = {
    "case": CASE_METADATA_KEYS | frozenset({"action", "args", "expect"}),
    "create_a2ui_part.args": frozenset({"data", "version"}),
    "create_a2ui_part.expect": frozenset({"mimeType"}),
    "is_a2ui_part.args": frozenset({"mimeType"}),
    "try_activate_extension.args": frozenset({"uris"}),
    "get_extension.args": frozenset({
        "version",
        "acceptsInlineCatalogs",
        "supportedCatalogIds",
    }),
    "get_extension.expect": frozenset({"uri", "params"}),
    "try_activate.args": frozenset({"requested", "advertised"}),
    "try_activate.expect": frozenset({"activated", "version"}),
    "select_newest.args": frozenset({"requested", "advertised"}),
    "select_newest.expect": frozenset({"newest"}),
}


def _run_create_a2ui_part(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    expect = test_case["expect"]
    assert_known_keys(args, _KNOWN_KEYS["create_a2ui_part.args"], "args key")
    assert_known_keys(expect, _KNOWN_KEYS["create_a2ui_part.expect"], "expect key")

    part = create_a2ui_part(args["data"], version=args.get("version"))
    assert is_a2ui_part(part)
    data_part = get_a2ui_datapart(part)
    assert data_part is not None
    assert data_part.metadata is not None
    assert data_part.metadata.get("mimeType") == expect["mimeType"]


def _run_is_a2ui_part(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    assert_known_keys(args, _KNOWN_KEYS["is_a2ui_part.args"], "args key")
    expect = test_case["expect"]
    assert isinstance(expect, bool)

    part = make_data_part({}, metadata={"mimeType": args["mimeType"]})
    assert is_a2ui_part(part) == expect


def _run_try_activate_extension(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    assert_known_keys(args, _KNOWN_KEYS["try_activate_extension.args"], "args key")
    expect = test_case["expect"]
    assert isinstance(expect, bool)

    context = MagicMock(spec=RequestContext)
    context.requested_extensions = args["uris"]
    context.add_activated_extension = MagicMock()

    card = MagicMock()
    extensions = []
    for ver in ("0.8", "0.9", "1.0"):
        ext = MagicMock()
        ext.uri = get_a2ui_extension_uri(ver)
        extensions.append(ext)
    card.capabilities.extensions = extensions

    result_version = try_activate_a2ui_extension(context, card)
    assert (result_version is not None) == expect
    if expect:
        context.add_activated_extension.assert_called_once()
    else:
        context.add_activated_extension.assert_not_called()


def _run_get_extension(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    expect = test_case["expect"]
    assert_known_keys(args, _KNOWN_KEYS["get_extension.args"], "args key")
    assert_known_keys(expect, _KNOWN_KEYS["get_extension.expect"], "expect key")

    kwargs: dict[str, Any] = {}
    if args.get("acceptsInlineCatalogs") is not None:
        kwargs["accepts_inline_catalogs"] = args["acceptsInlineCatalogs"]
    if args.get("supportedCatalogIds") is not None:
        kwargs["supported_catalog_ids"] = args["supportedCatalogIds"]

    ext = get_a2ui_agent_extension(args["version"], **kwargs)
    assert ext.uri == expect["uri"]
    if expect["params"] is None:
        # a2a-sdk 0.3 leaves params as None; on 1.x it is an empty Struct.
        assert not ext.params
    else:
        assert _params_dict(ext.params) == expect["params"]


def _run_try_activate(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    expect = test_case["expect"]
    assert_known_keys(args, _KNOWN_KEYS["try_activate.args"], "args key")
    assert_known_keys(expect, _KNOWN_KEYS["try_activate.expect"], "expect key")

    context = MagicMock(spec=RequestContext)
    context.requested_extensions = args["requested"]
    context.add_activated_extension = MagicMock()

    card = MagicMock()
    extensions = []
    for uri in args["advertised"]:
        ext = MagicMock()
        ext.uri = uri
        extensions.append(ext)
    card.capabilities.extensions = extensions

    result_version = try_activate_a2ui_extension(context, card)
    if expect["activated"] is None:
        assert result_version is None
        context.add_activated_extension.assert_not_called()
    else:
        # The YAML is shared across SDKs and names the version as a string;
        # the Python helper returns the matching ProtocolVersion.
        assert result_version == to_protocol_version(expect["version"])
        context.add_activated_extension.assert_called_once_with(expect["activated"])


def _run_select_newest(test_case: dict[str, Any]) -> None:
    assert_known_keys(test_case, _KNOWN_KEYS["case"], "case key")
    args = test_case.get("args", {})
    expect = test_case["expect"]
    assert_known_keys(args, _KNOWN_KEYS["select_newest.args"], "args key")
    assert_known_keys(expect, _KNOWN_KEYS["select_newest.expect"], "expect key")

    result = _select_newest_a2ui_extension(args["requested"], args["advertised"])
    assert result == expect["newest"]


HANDLERS: dict[str, Handler] = {
    "create_a2ui_part": _run_create_a2ui_part,
    "get_extension": _run_get_extension,
    "is_a2ui_part": _run_is_a2ui_part,
    "select_newest": _run_select_newest,
    "try_activate": _run_try_activate,
    "try_activate_extension": _run_try_activate_extension,
}

cases_a2a_integration = load_named_cases(SUITE)


def test_unsupported_and_expected_failures_are_used() -> None:
    """Every UNSUPPORTED and EXPECTED_FAILURES entry must match at least one case."""
    problems = RUNNER.unused_entries((SUITE, case) for _, case in cases_a2a_integration)
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize(
    "name, test_case",
    cases_a2a_integration,
    ids=[c[0] for c in cases_a2a_integration],
)
def test_a2a_integration_conformance(name: str, test_case: dict[str, Any]) -> None:
    RUNNER.run(f"{SUITE}::{name}", SUITE, test_case, HANDLERS)
