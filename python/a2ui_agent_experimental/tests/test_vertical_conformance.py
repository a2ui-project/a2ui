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

"""Conformance suite runner for `a2ui.experimental.vertical`.

Executes all five `conformance/agent/vertical/*.yaml` suites against
`VerticalFormat` in both `v1.0` and `v0.9-lowered` modes.
"""

from __future__ import annotations

from collections.abc import Mapping
import copy
import json
from pathlib import Path
from typing import Any

import pytest
import yaml

from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiIntegrityError,
    A2uiParseError,
    A2uiValidationError,
    Catalog,
    CatalogApi,
)
from a2ui.experimental.vertical import VerticalFormat, VerticalParser
from a2ui.inference_formats import to_message_dicts
from a2ui.parser import A2uiPart, ErrorPart, RawA2uiPart, RawResponsePart, TextPart
from a2ui.utils import validate_payload

_REPO_ROOT = Path(__file__).resolve().parents[3]
_CONFORMANCE_ROOT = _REPO_ROOT / "conformance"
_DEFAULT_CATALOG = "test_data/catalogs/simplified_catalog_v1_0.json"

_SUITE_VERSIONS = ("v1.0", "v0.9-lowered")

_V1_ONLY_CASES: frozenset[str] = frozenset({
    "test_compile_vertical_event_user_message",
    "test_decompile_vertical_event_user_message",
    "test_vertical_snippet_teaches_event_user_message_from_v1_0",
    "test_compile_vertical_multi_catalog_resolution",
    "test_decompile_vertical_multi_catalog_disambiguation",
    "test_compile_vertical_component_extensions",
    "test_compile_vertical_standalone_call_renderer_function",
    "test_decompile_vertical_call_renderer_function",
    "test_vertical_snippet_names_agent_callable_functions_in_v1_0",
    "test_compile_vertical_invalid_extension_key_is_a_validation_error",
    "test_compile_vertical_system_function_index_is_a_validation_error",
})

_ERROR_CATEGORIES: dict[str, type[BaseException]] = {
    "ParseError": A2uiParseError,
    "ValidationError": A2uiValidationError,
    "CatalogError": A2uiCatalogError,
    "IntegrityError": A2uiIntegrityError,
}

_RESERVED_TO_V09 = {"@path": "path", "@call": "call"}
_RESERVED_TO_V10 = {"path": "@path", "call": "@call"}


def _load_yaml(rel_path: str) -> list[dict[str, Any]]:
    path = _CONFORMANCE_ROOT / rel_path
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert isinstance(data, list)
    return data


def _load_json(rel_path: str) -> dict[str, Any]:
    path = _CONFORMANCE_ROOT / rel_path
    return json.loads(path.read_text(encoding="utf-8"))


def _swap_version(v: Any) -> Any:
    if v in ("1.0", "v1.0"):
        return "v0.9"
    if v == "v0.9":
        return "1.0"
    return v


def _rename_keys(node: Any, *, lower: bool) -> Any:
    if isinstance(node, list):
        return [_rename_keys(x, lower=lower) for x in node]
    if isinstance(node, dict):
        is_template = "componentId" in node
        key_map = _RESERVED_TO_V09 if lower else _RESERVED_TO_V10
        return {
            (k if is_template else key_map.get(k, k)): _rename_keys(v, lower=lower)
            for k, v in node.items()
        }
    return node


def _replace_child_refs(node: Any) -> Any:
    if isinstance(node, list):
        return [_replace_child_refs(x) for x in node]
    if isinstance(node, dict):
        return {
            k: (
                v[: -len("#/$defs/Child")] + "#/$defs/ComponentId"
                if k == "$ref" and isinstance(v, str) and v.endswith("#/$defs/Child")
                else _replace_child_refs(v)
            )
            for k, v in node.items()
        }
    return node


def _lower_catalog_doc(doc: Mapping[str, Any], default_id: str) -> dict[str, Any]:
    proto = str(doc.get("protocolVersion", "1.0"))
    if not proto.removeprefix("v").startswith("1."):
        out = copy.deepcopy(dict(doc))
        out.setdefault("catalogId", default_id)
        return out
    out = _replace_child_refs(copy.deepcopy(dict(doc)))
    out["protocolVersion"] = "0.9"
    out.setdefault("catalogId", default_id)
    funcs = out.get("functions")
    if isinstance(funcs, dict):
        lowered_funcs: dict[str, Any] = {}
        for fn_name, fn_val in funcs.items():
            if isinstance(fn_val, dict):
                fn_copy = dict(fn_val)
                fn_copy.pop("allowedCallers", None)
                fn_copy.pop("requiresUserActivation", None)
                if fn_copy.get("returnType") == "validationResult":
                    fn_copy["returnType"] = "boolean"
                props = fn_copy.get("properties")
                if isinstance(props, dict):
                    props_copy = dict(props)
                    if "@call" in props_copy:
                        props_copy["call"] = props_copy.pop("@call")
                    ret_prop = props_copy.get("returnType")
                    if (
                        isinstance(ret_prop, dict)
                        and ret_prop.get("const") == "validationResult"
                    ):
                        props_copy["returnType"] = {"const": "boolean"}
                    fn_copy["properties"] = props_copy
                req = fn_copy.get("required")
                if isinstance(req, list):
                    fn_copy["required"] = ["call" if r == "@call" else r for r in req]
                lowered_funcs[str(fn_name)] = fn_copy
            else:
                lowered_funcs[str(fn_name)] = fn_val
        out["functions"] = lowered_funcs
    defs = out.get("$defs")
    if isinstance(defs, dict):
        any_fn = defs.get("anyFunction")
        if isinstance(any_fn, dict):
            disc = any_fn.get("discriminator")
            if isinstance(disc, dict) and disc.get("propertyName") == "@call":
                disc["propertyName"] = "call"
    return out


def _resolve_catalog(entry: Any, *, lower: bool) -> CatalogApi:
    if isinstance(entry, Mapping) and "catalog" in entry:
        entry = entry["catalog"]
    if isinstance(entry, str):
        doc = _load_json(entry)
        default_id = Path(entry).stem
    elif isinstance(entry, Mapping):
        doc = dict(entry)
        default_id = "inline"
    else:
        raise TypeError(f"Unsupported catalog entry: {entry!r}")
    if lower:
        doc = _lower_catalog_doc(doc, default_id)
    else:
        doc = dict(doc)
        doc.setdefault("catalogId", default_id)
    proto = str(doc.get("protocolVersion", "0.9" if lower else "1.0"))
    return Catalog.from_json(doc, protocol_version=proto)


def _catalogs_from_args(args: Mapping[str, Any], *, lower: bool) -> list[CatalogApi]:
    if "catalogs" in args and isinstance(args["catalogs"], list):
        return [_resolve_catalog(c, lower=lower) for c in args["catalogs"]]
    entry = args.get("catalog", _DEFAULT_CATALOG)
    return [_resolve_catalog(entry, lower=lower)]


def _should_skip_v09(case: Mapping[str, Any]) -> bool:
    name = str(case.get("name", ""))
    if name in _V1_ONLY_CASES:
        return True
    args = case.get("args", {})
    if isinstance(args.get("catalogs"), list) and len(args["catalogs"]) > 1:
        return True
    cat_entry = args.get("catalog")
    if isinstance(cat_entry, Mapping):
        proto = str(cat_entry.get("protocolVersion", "1.0"))
        if proto in ("0.8", "v0.8", "0.9", "v0.9"):
            return True
    return False


def _lower_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    lowered: list[dict[str, Any]] = []
    for raw in messages:
        msg = _rename_keys(copy.deepcopy(raw), lower=True)
        msg["version"] = _swap_version(msg.get("version"))
        if isinstance(msg.get("createSurface"), dict):
            cs = dict(msg["createSurface"])
            comps = cs.pop("components", None)
            surf_id = cs.get("surfaceId")
            lowered.append({"version": msg["version"], "createSurface": cs})
            if comps is not None:
                lowered.append({
                    "version": msg["version"],
                    "updateComponents": {
                        "surfaceId": surf_id,
                        "components": comps,
                    },
                })
        else:
            lowered.append(msg)
    return lowered


def _lift_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    lifted: list[dict[str, Any]] = []
    i = 0
    while i < len(messages):
        msg = _rename_keys(copy.deepcopy(messages[i]), lower=False)
        msg["version"] = _swap_version(msg.get("version"))
        if (
            isinstance(msg.get("createSurface"), dict)
            and i + 1 < len(messages)
            and isinstance(messages[i + 1].get("updateComponents"), dict)
            and messages[i + 1]["updateComponents"].get("surfaceId")
            == msg["createSurface"].get("surfaceId")
        ):
            upd = _rename_keys(
                copy.deepcopy(messages[i + 1]["updateComponents"]), lower=False
            )
            msg["createSurface"]["components"] = upd["components"]
            lifted.append(msg)
            i += 2
            continue
        lifted.append(msg)
        i += 1
    return lifted


def _part_to_dict(part: Any, *, lift: bool) -> dict[str, Any]:
    if isinstance(part, TextPart):
        return {"text": part.text}
    if isinstance(part, A2uiPart):
        msgs = to_message_dicts(part.a2ui)
        return {"a2ui": _lift_messages(msgs) if lift else msgs}
    if isinstance(part, ErrorPart):
        return {"error": str(part.error)}
    raise AssertionError(f"Unexpected part: {part!r}")


def _raw_part_to_dict(raw: RawResponsePart) -> dict[str, Any]:
    if isinstance(raw.part, TextPart):
        return {"text": raw.part.text}
    assert isinstance(raw.part, RawA2uiPart)
    d: dict[str, Any] = {"a2ui_raw": raw.part.a2ui_raw}
    if not raw.is_final:
        d["is_final"] = False
    return d


def _resolve_pointer(doc: Any, pointer: str) -> Any:
    cur = doc
    for seg in pointer.lstrip("/").split("/"):
        cur = cur[int(seg)] if isinstance(cur, list) else cur[seg]
    return cur


def _delete_pointer(doc: Any, pointer: str) -> None:
    parts = pointer.lstrip("/").split("/")
    cur = doc
    for seg in parts[:-1]:
        cur = cur[int(seg)] if isinstance(cur, list) else cur[seg]
    del cur[int(parts[-1]) if isinstance(cur, list) else parts[-1]]


def _make_format(args: Mapping[str, Any], *, lower: bool) -> VerticalFormat:
    catalogs = _catalogs_from_args(args, lower=lower)
    return VerticalFormat(
        catalogs,
        allowed_messages=args.get("allowed_messages"),
        surface_id=str(args.get("surface_id", "default_surface")),
    )


def _make_parser(args: Mapping[str, Any], *, lower: bool) -> VerticalParser:
    return _make_format(args, lower=lower).create_parser()


def _assert_error(spec: Mapping[str, Any]) -> Any:
    cat = spec.get("category")
    exc_type = _ERROR_CATEGORIES.get(str(cat), A2uiError)
    return pytest.raises(exc_type)


_COMPILER_CASES = _load_yaml("agent/vertical/compiler.yaml")
_DECOMPILER_CASES = _load_yaml("agent/vertical/decompiler.yaml")
_PARSER_CASES = _load_yaml("agent/vertical/response_parser.yaml")
_STREAMING_CASES = _load_yaml("agent/vertical/response_streaming.yaml")
_PROMPT_CASES = _load_yaml("agent/vertical/prompt_generator.yaml")


@pytest.mark.parametrize("version", _SUITE_VERSIONS)
@pytest.mark.parametrize("case", _COMPILER_CASES, ids=lambda c: c["name"])
def test_vertical_compiler_conformance(case: dict[str, Any], version: str) -> None:
    lower = version == "v0.9-lowered"
    if lower and _should_skip_v09(case):
        pytest.skip("v1.0-only conformance case")
    parser = _make_parser(case["args"], lower=lower)
    if "expect_error" in case:
        with _assert_error(case["expect_error"]):
            msgs = parser.compile(case["input"])
            validate_payload(parser.catalogs, msgs)
        return
    msgs = parser.compile(case["input"])
    validate_payload(parser.catalogs, msgs)
    compiled = to_message_dicts(msgs)
    if lower:
        compiled = _lift_messages(compiled)
    for ptr in case.get("expect_present", ()):
        assert _resolve_pointer(compiled, ptr) not in (None, "")
        _delete_pointer(compiled, ptr)
    assert compiled == case["expect"]


@pytest.mark.parametrize("version", _SUITE_VERSIONS)
@pytest.mark.parametrize("case", _DECOMPILER_CASES, ids=lambda c: c["name"])
def test_vertical_decompiler_conformance(case: dict[str, Any], version: str) -> None:
    lower = version == "v0.9-lowered"
    if lower and _should_skip_v09(case):
        pytest.skip("v1.0-only conformance case")
    parser = _make_parser(case["args"], lower=lower)
    messages = _lower_messages(case["messages"]) if lower else case["messages"]
    dsl = parser.decompile(messages)
    assert dsl
    recompiled = to_message_dicts(parser.compile(dsl))
    if lower:
        recompiled = _lift_messages(recompiled)
    assert recompiled == case["messages"]


@pytest.mark.parametrize("version", _SUITE_VERSIONS)
@pytest.mark.parametrize("case", _PARSER_CASES, ids=lambda c: c["name"])
def test_vertical_response_parser_conformance(
    case: dict[str, Any], version: str
) -> None:
    lower = version == "v0.9-lowered"
    if lower and _should_skip_v09(case):
        pytest.skip("v1.0-only conformance case")
    parser = _make_parser(case["args"], lower=lower)
    action = case["action"]
    if action == "unwrap":
        actual = [_raw_part_to_dict(p) for p in parser.unwrap(case["input"])]
        assert actual == case["expect"]
    elif action == "parse_response":
        parts = parser.parse_response(case["input"])
        actual = [_part_to_dict(p, lift=lower) for p in parts]
        assert actual == case["expect"]
    else:
        raise AssertionError(f"Unsupported action: {action}")


@pytest.mark.parametrize("version", _SUITE_VERSIONS)
@pytest.mark.parametrize("case", _STREAMING_CASES, ids=lambda c: c["name"])
def test_vertical_streaming_conformance(case: dict[str, Any], version: str) -> None:
    lower = version == "v0.9-lowered"
    if lower and _should_skip_v09(case):
        pytest.skip("v1.0-only conformance case")
    args = case["args"]
    parser = _make_parser(args, lower=lower)
    stream = parser.open_stream(
        wrapped=args.get("wrapped", True),
        after_rejected_block=args.get("after_rejected_block", "end"),
    )
    for step in case["steps"]:
        parts = stream.feed(step["input"])
        assert [_part_to_dict(p, lift=lower) for p in parts] == step["expect"]
        if "expect_in_block" in step:
            assert stream.is_in_block == step["expect_in_block"]
    if "expect_error" in case:
        with _assert_error(case["expect_error"]):
            stream.close()
        return
    closed = stream.close()
    assert [_part_to_dict(p, lift=lower) for p in closed] == case.get(
        "expect_close", []
    )


@pytest.mark.parametrize("version", _SUITE_VERSIONS)
@pytest.mark.parametrize("case", _PROMPT_CASES, ids=lambda c: c["name"])
def test_vertical_prompt_generator_conformance(
    case: dict[str, Any], version: str
) -> None:
    lower = version == "v0.9-lowered"
    if lower and _should_skip_v09(case):
        pytest.skip("v1.0-only conformance case")
    fmt = _make_format(case["args"], lower=lower)
    prompt = fmt.prompt_generator.generate()
    for needle in case.get("expect_contains", ()):
        assert needle in prompt
    for needle in case.get("expect_not_contains", ()):
        assert needle not in prompt
