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

"""Matches the errors an SDK raises against a case's `expectError`.

The suites state errors with language-agnostic categories and one SDK's
wording; the helpers here map categories to exception classes and accept
the phrasings the Python SDK uses for the same condition.
"""

from __future__ import annotations

import contextlib
import re
from typing import Any

from pydantic import TypeAdapter
import pytest

from a2ui.core.common import is_at_least_version
from a2ui.core.exceptions import A2uiError
from a2ui.core.schema import ProtocolVersion
from a2ui.core.schema.v0_9 import ClientToServerMessage
from a2ui.core.schema.v1_0 import RendererToAgentMessage

from .harness import CATEGORY_TO_EXCEPTION, assert_known_keys


def _error_message_matches(expected: str, actual: str) -> bool:
    """Whether an expected error message matches an emitted one.

    The suites state a message in one SDK's wording; the alternations below
    reconcile the phrasing the other SDKs use for the same condition.
    """
    exp_m = expected.lower().replace('"', "'").replace("','", "', '")
    act_m = actual.lower().replace('"', "'").replace("','", "', '")
    if exp_m in act_m:
        return True
    return (
        (
            "not of type" in exp_m
            and any(t in act_m for t in ("input should be", "type_mismatch", "must be"))
        )
        or (
            "is a required property" in exp_m
            and any(t in act_m for t in ("field required", "missing"))
        )
        or ("non-dict" in exp_m and ("primitive" in act_m or "non-dict" in act_m))
        or ("orphan" in exp_m and ("orphan" in act_m or "not reachable" in act_m))
        or ("circular" in exp_m and ("circular" in act_m or "self-reference" in act_m))
    )


def _assert_renderer_error_message(
    exp_re: dict[str, Any], err_obj: dict[str, Any]
) -> None:
    if "message" not in exp_re or not exp_re["message"]:
        return
    assert _error_message_matches(
        str(exp_re["message"]), str(err_obj.get("message") or "")
    ), (
        f"rendererError.message expected '{exp_re['message']}' in"
        f" '{err_obj.get('message')}'"
    )


def _renderer_error_path_matches(
    expected: str, actual: Any, err_details: list[Any]
) -> bool:
    """Whether an emitted `rendererError.error.path` matches the expected one.

    A missing required field is reported at the field in Python and at the
    component in the other SDKs, so the parent pointer of a `missing_field`
    detail is accepted as well.
    """
    if actual == expected:
        return True
    if not isinstance(actual, str):
        return False
    for d in err_details:
        if getattr(d, "code", None) != "missing_field":
            continue
        m = re.match(r"^'([^']+)' is a required property", getattr(d, "message", ""))
        if m and actual == f"{expected}/{m.group(1)}":
            return True
    return False


EXPECT_ERROR_KEYS: frozenset[str] = frozenset({
    "category",
    "code",
    "details",
    "functionCallId",
    "message",
    "path",
    "rendererError",
    "surfaceId",
})


_EXPECT_ERROR_DETAIL_KEYS: frozenset[str] = frozenset({
    "code",
    "message",
    "path",
    "surfaceId",
})


_RENDERER_ERROR_ENVELOPE_KEYS: frozenset[str] = frozenset({
    "version",
    "error",
})


_RENDERER_ERROR_BODY_KEYS: frozenset[str] = frozenset({
    "code",
    "functionCallId",
    "message",
    "path",
    "surfaceId",
})


def _assert_renderer_error(
    exp_re: dict[str, Any],
    captured_renderer_errors: list[dict[str, Any]] | None,
    err_details: list[Any] | None = None,
) -> None:
    if "error" in exp_re:
        assert_known_keys(exp_re, _RENDERER_ERROR_ENVELOPE_KEYS, "rendererError key")
        assert_known_keys(
            exp_re["error"], _RENDERER_ERROR_BODY_KEYS, "rendererError.error key"
        )
    else:
        assert_known_keys(exp_re, _RENDERER_ERROR_BODY_KEYS, "rendererError key")
    assert (
        captured_renderer_errors
    ), f"Expected rendererError {exp_re!r} to be emitted, but none was captured."
    msg = captured_renderer_errors[-1]
    ver = str(msg.get("version") or "v0.9")
    schema_cls = (
        RendererToAgentMessage
        if is_at_least_version(ver, ProtocolVersion.V1_0)
        else ClientToServerMessage
    )
    TypeAdapter(schema_cls).validate_python(msg)
    if "version" in exp_re:
        assert msg.get("version") == exp_re["version"], (
            f"rendererError.version expected {exp_re['version']!r},"
            f" got {msg.get('version')!r}"
        )
    # The expectation is an envelope (`version` + `error`); older cases state
    # the error fields at the top level.
    exp_err = exp_re.get("error", exp_re)
    err_obj = msg.get("error") or {}
    for key in ("code", "surfaceId", "functionCallId"):
        if key in exp_err:
            assert err_obj.get(key) == exp_err[key], (
                f"rendererError.{key} expected {exp_err[key]!r}, got"
                f" {err_obj.get(key)!r}"
            )
    if "path" in exp_err:
        assert _renderer_error_path_matches(
            exp_err["path"], err_obj.get("path"), err_details or []
        ), (
            f"rendererError.path expected {exp_err['path']!r}, got"
            f" {err_obj.get('path')!r}"
        )
    if "functionCallId" in exp_err and "surfaceId" not in exp_err:
        assert err_obj.get("surfaceId") is None, (
            "rendererError.surfaceId expected to be absent for a function call"
            f" error, got {err_obj.get('surfaceId')!r}"
        )
    _assert_renderer_error_message(exp_err, err_obj)


def _candidate_detail_paths(d: Any) -> list[str]:
    paths = [d.path]
    if getattr(d, "code", None) == "missing_field":
        m = re.match(r"^'([^']+)' is a required property", getattr(d, "message", ""))
        if m:
            paths.append(f"{d.path}.{m.group(1)}" if d.path else m.group(1))
    return paths


def _detail_path_matches(d: Any, exp_path_val: str | None) -> bool:
    from a2ui.core.processing.format_pydantic_error import to_json_pointer

    if exp_path_val is None:
        return True
    for actual_path in _candidate_detail_paths(d):
        if actual_path == exp_path_val or to_json_pointer(
            actual_path
        ) == to_json_pointer(exp_path_val):
            return True
        if actual_path.startswith("components."):
            rel = ".".join(actual_path.split(".")[2:])
            if rel == exp_path_val or to_json_pointer(rel) == exp_path_val:
                return True
    return False


def _detail_matches_expected(d: Any, exp_d: dict[str, Any]) -> bool:
    if not _detail_path_matches(d, exp_d.get("path")):
        return False
    exp_code = exp_d.get("code")
    code_ok = (
        exp_code is None
        or d.code == exp_code
        or (
            exp_code == "invalid_value"
            and d.code in ("type_mismatch", "unrecognized_component")
        )
    )
    if not code_ok:
        return False
    exp_msg = exp_d.get("message")
    return exp_msg is None or exp_msg.lower() in d.message.lower()


def _assert_error_details_list(
    expected_details: list[Any], err_details: list[Any]
) -> None:
    for exp_d in expected_details:
        if isinstance(exp_d, dict):
            assert_known_keys(
                exp_d, _EXPECT_ERROR_DETAIL_KEYS, "expectError.details[] key"
            )
            assert any(
                _detail_matches_expected(d, exp_d) for d in err_details
            ), f"Expected detail {exp_d!r} not found in {err_details!r}"


def _assert_error_scalar_fields(
    expect_error: dict[str, Any], exc_val: Any, err_details: list[Any]
) -> None:
    if expect_error.get("code"):
        expected_code = expect_error["code"]
        detail_codes = [d.code for d in err_details]
        exc_code = getattr(exc_val, "code", None)
        assert (
            expected_code in detail_codes
            or expected_code == exc_code
            or expected_code in str(exc_val)
        ), f"Expected error code '{expected_code}' not found"
    if expect_error.get("path") is not None:
        exp_path = expect_error["path"]
        exc_path = getattr(exc_val, "path", None)
        detail_paths = [d.path for d in err_details]
        assert exc_path == exp_path or exp_path in detail_paths, (
            f"Expected error path {exp_path!r}, got path={exc_path!r},"
            f" details={detail_paths!r}"
        )


def _assert_error_dict_expectations(
    expect_error: dict[str, Any],
    exc_val: Any,
    captured_renderer_errors: list[dict[str, Any]] | None,
) -> None:
    err_details = getattr(exc_val, "details", []) or []
    _assert_error_scalar_fields(expect_error, exc_val, err_details)
    if expect_error.get("surfaceId") is not None:
        exp_sid = expect_error["surfaceId"]
        exc_sid = getattr(exc_val, "surface_id", None)
        detail_sids = [getattr(d, "surface_id", None) for d in err_details]
        assert (
            exc_sid == exp_sid or exp_sid in detail_sids
        ), f"Expected error surfaceId {exp_sid!r}, got surface_id={exc_sid!r}"
    if expect_error.get("functionCallId") is not None:
        assert (
            getattr(exc_val, "function_call_id", None) == expect_error["functionCallId"]
        )
    if isinstance(expect_error.get("details"), list):
        _assert_error_details_list(expect_error["details"], err_details)
    if isinstance(expect_error.get("rendererError"), dict):
        _assert_renderer_error(
            expect_error["rendererError"], captured_renderer_errors, err_details
        )


def _assert_exception_code(exc: Any, expected_code: str) -> None:
    err_details = getattr(exc, "details", [])
    err_code = getattr(exc, "code", None)
    in_details = bool(err_details) and any(
        getattr(d, "code", None) == expected_code for d in err_details
    )
    assert (
        err_code == expected_code or expected_code in str(exc) or in_details
    ), f"Expected error code '{expected_code}' not found in exception '{exc}'"


def _exception_matches_expected_message(exc: Any, message: str) -> bool:
    msg_norm = message.lower()
    err_details = getattr(exc, "details", [])
    detail_msgs = (
        " ".join(d.message for d in err_details).lower() if err_details else ""
    )
    err_str = f"{str(exc).lower()} {detail_msgs}"
    if _error_message_matches(message, err_str):
        return True
    if err_details and any(message in d.message for d in err_details):
        return True
    if re.search(message, str(exc)):
        return True
    return _fuzzy_error_message_matches(msg_norm, err_str)


def _fuzzy_error_message_matches(msg_norm: str, err_str: str) -> bool:
    if "additional properties are not allowed" in msg_norm:
        return "extra" in err_str
    if "was unexpected" in msg_norm:
        return "unrecognized" in err_str or "unexpected" in err_str
    if "cannot contain child" in msg_norm:
        return "cannot contain child" in err_str
    if "cannot be placed under parent" in msg_norm:
        return "cannot be placed under parent" in err_str
    if "protocol version mismatch" in msg_norm or "mismatched protocol" in msg_norm:
        return (
            "mismatched protocol" in err_str or "protocol version mismatch" in err_str
        )
    return False


@contextlib.contextmanager
def assert_raises(
    expect_error: Any,
    captured_renderer_errors: list[dict[str, Any]] | None = None,
):
    if isinstance(expect_error, dict):
        assert_known_keys(expect_error, EXPECT_ERROR_KEYS, "expectError key")
        category = expect_error.get("category")
        message = expect_error.get("message", "")
        expected_class = CATEGORY_TO_EXCEPTION.get(category, (A2uiError, ValueError))
    else:
        expected_class = (A2uiError, ValueError)
        message = str(expect_error)

    with pytest.raises(expected_class) as excinfo:
        yield

    if isinstance(expect_error, dict) and expect_error.get("code"):
        _assert_exception_code(excinfo.value, expect_error["code"])

    if message:
        assert _exception_matches_expected_message(
            excinfo.value, message
        ), f"Expected error '{message}' not found in exception '{excinfo.value}'"

    if isinstance(expect_error, dict):
        _assert_error_dict_expectations(
            expect_error, excinfo.value, captured_renderer_errors
        )
