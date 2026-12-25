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

"""Builds the catalogs a core conformance case runs against.

A case names its catalogs in several ways (`catalog`, `catalogs`,
`catalogPaths`, and the `catalogId` of the messages it sends). The SDK's own
basic catalogs stand in for the published basic catalog documents, since
they carry the function implementations.
"""

from __future__ import annotations

from collections.abc import Callable
import json
import os
from typing import Any

from a2ui.core.basic_catalog import v0_8, v0_9, v1_0
from a2ui.core.catalog import Catalog, CatalogApi
from a2ui.core.common import to_canonical_version

from .harness import CONFORMANCE_ROOT, resolve_catalog_id, resolve_protocol_version


basic_catalog = v0_9.BasicCatalog()


v08_catalog = v0_8.BasicCatalog()


v09_catalog = v0_9.BasicCatalog()


v10_catalog = v1_0.BasicCatalog()


ALL_CATALOGS = [basic_catalog, v08_catalog, v09_catalog, v10_catalog]


def _build_inline_catalog(
    spec: dict[str, Any],
    c_id: str,
    p_ver: str,
    action: str | None,
    forbid_unlisted_functions: bool = False,
) -> Any:
    c_comps = spec.get("components")
    c_theme = spec.get("theme")
    c_funcs = spec.get("functions")
    if c_comps or c_theme or c_funcs:
        c_schema: dict[str, Any] = {}
        if "$schema" in spec:
            c_schema["$schema"] = spec["$schema"]
        if "protocolVersion" in spec:
            c_schema["protocolVersion"] = spec["protocolVersion"]
        c_schema["catalogId"] = c_id
        if forbid_unlisted_functions and not c_funcs and "$defs" not in spec:
            c_schema["$defs"] = {"anyFunction": {"not": {}}}
        if c_comps:
            c_schema["components"] = c_comps
        if c_theme:
            c_schema["theme"] = c_theme
        if c_funcs:
            c_schema["functions"] = c_funcs
        if "$defs" in spec:
            c_schema["$defs"] = spec["$defs"]
        return Catalog.from_json(c_schema, catalog_id=c_id, protocol_version=p_ver)
    is_cap = action == "get_renderer_capabilities"
    default_comps = [] if is_cap else list(basic_catalog.components.values())
    return Catalog(catalog_id=c_id, protocol_version=p_ver, components=default_comps)


def _load_single_catalog_spec(
    case: dict[str, Any],
    catalogs_map: dict[str, Any],
    specified_catalogs: list[Any],
) -> None:
    cat_spec = case.get("catalog")
    if not isinstance(cat_spec, dict):
        return
    p_ver = resolve_protocol_version(case) or "v0.9"
    if "catalogSchema" in cat_spec:
        c_id = resolve_catalog_id(case) or f"catalog-{case.get('name')}"
        if c_id:
            cat = Catalog.from_json(
                cat_spec["catalogSchema"], catalog_id=c_id, protocol_version=p_ver
            )
            catalogs_map[c_id] = cat
            specified_catalogs.append(cat)
    elif "components" in cat_spec or "catalogId" in cat_spec:
        c_id = (
            cat_spec.get("catalogId")
            or resolve_catalog_id(case)
            or f"catalog-{case.get('name')}"
        )
        cat = _build_inline_catalog(
            cat_spec,
            c_id,
            p_ver,
            case.get("action"),
            forbid_unlisted_functions=True,
        )
        catalogs_map[c_id] = cat
        specified_catalogs.append(cat)


def _load_catalogs_list_spec(
    case: dict[str, Any],
    version: str,
    catalogs_map: dict[str, Any],
    specified_catalogs: list[Any],
) -> None:
    catalogs_list = case.get("catalogs")
    if not isinstance(catalogs_list, list):
        return
    for item in catalogs_list:
        if not isinstance(item, dict):
            continue
        if "catalogSchema" in item:
            c_schema = item["catalogSchema"]
            c_id = c_schema.get("catalogId") or item.get("catalogId")
            p_ver = (
                item.get("protocolVersion") or c_schema.get("protocolVersion") or "v0.9"
            )
            if c_id:
                cat = Catalog.from_json(
                    c_schema, catalog_id=c_id, protocol_version=p_ver
                )
                catalogs_map[c_id] = cat
                specified_catalogs.append(cat)
        elif "catalogId" in item:
            c_id = item["catalogId"]
            p_ver = item.get("protocolVersion") or version
            cat = _build_inline_catalog(item, c_id, p_ver, case.get("action"))
            catalogs_map[c_id] = cat
            specified_catalogs.append(cat)


def _basic_catalog_for_version(p_ver: str) -> Any:
    """The SDK basic catalog for a protocol version; v0.9 serves v0.9.1."""
    return {"0.8": v08_catalog, "1.0": v10_catalog}.get(
        to_canonical_version(p_ver), v09_catalog
    )


def _load_catalog_paths_spec(
    case: dict[str, Any],
    catalogs_map: dict[str, Any],
    specified_catalogs: list[Any],
) -> None:
    paths = case.get("catalogPaths")
    if not isinstance(paths, list):
        return
    basic_ids = {
        v10_catalog.catalog_id,
        v09_catalog.catalog_id,
        v08_catalog.catalog_id,
    }
    p_ver = resolve_protocol_version(case) or "v0.9"
    for p in paths:
        full_p = os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", p))
        if not os.path.exists(full_p):
            raise FileNotFoundError(
                f"catalogPaths entry '{p}' does not exist (resolved to {full_p})"
            )
        with open(full_p, "r", encoding="utf-8") as f:
            c_json = json.load(f)
        c_id = c_json.get("catalogId") or c_json.get("id") or "test-catalog"
        norm_p = p.replace("\\", "/")
        if c_id in basic_ids or "basic/catalog.json" in norm_p or "basic/v" in norm_p:
            matching_basic = _basic_catalog_for_version(p_ver)
            specified_catalogs.append(matching_basic)
            catalogs_map[c_id] = matching_basic
            continue
        cat = Catalog.from_json(c_json, catalog_id=c_id, protocol_version=p_ver)
        specified_catalogs.append(cat)
        if c_id != "test-catalog":
            test_cat = Catalog.from_json(
                c_json, catalog_id="test-catalog", protocol_version=p_ver
            )
            catalogs_map["test-catalog"] = test_cat
            specified_catalogs.append(test_cat)


def _collect_case_messages(case: dict[str, Any]) -> list[Any]:
    raw_msgs = case.get("messages") or ([case["payload"]] if "payload" in case else [])
    messages: list[Any] = list(raw_msgs) if isinstance(raw_msgs, list) else [raw_msgs]
    for step in case.get("steps") or []:
        msgs = step.get("messages") or step.get("payload")
        if isinstance(msgs, list):
            messages.extend(msgs)
        elif isinstance(msgs, dict):
            messages.append(msgs)
    return messages


def _record_message_catalog_ids(
    item: dict[str, Any],
    scan_version: str | None,
    add_catalog_id: Callable[[str, str | None], None],
) -> None:
    for key in ("createSurface", "beginRendering"):
        sub = item.get(key)
        if isinstance(sub, dict) and "catalogId" in sub:
            add_catalog_id(sub["catalogId"], scan_version)


def _scan_messages_for_catalog_ids(
    messages: list[Any],
    is_catalog_error_case: bool,
    add_catalog_id: Callable[[str, str | None], None],
) -> None:
    scan_version: str | None = None
    stack: list[Any] = list(reversed(messages))
    while stack:
        item = stack.pop()
        if isinstance(item, list):
            stack.extend(reversed(item))
            continue
        if not isinstance(item, dict):
            continue
        if isinstance(item.get("version"), str):
            scan_version = item["version"]
        if "messages" in item:
            stack.append(item["messages"])
        if not is_catalog_error_case:
            _record_message_catalog_ids(item, scan_version, add_catalog_id)


def _base_catalogs_map(version: str) -> dict[str, Any]:
    catalogs_map: dict[str, Any] = {
        cat.catalog_id: cat for cat in ALL_CATALOGS if hasattr(cat, "catalog_id")
    }
    catalogs_map["basic"] = basic_catalog
    catalogs_map["standard"] = Catalog(
        catalog_id="standard",
        protocol_version="v0.9",
        components=list(basic_catalog.components.values()),
    )
    catalogs_map["v0.8:basic"] = v08_catalog
    catalogs_map["v0.9:basic"] = v09_catalog
    catalogs_map["v1.0:basic"] = v10_catalog
    if to_canonical_version(version) == "1.0":
        catalogs_map["basic"] = Catalog(
            catalog_id="basic",
            protocol_version="1.0",
            components=list(v10_catalog.components.values()),
            functions=list(v10_catalog.functions.values()),
        )
    return catalogs_map


def load_step_catalogs(step: dict[str, Any]) -> list[Any]:
    """Loads the catalogs a process_messages step adds with add_catalog."""
    return [load_catalog_path(p) for p in step.get("addCatalogPaths") or []]


def get_catalogs_for_test_case(case: dict[str, Any]) -> list[Any]:
    version = resolve_protocol_version(case) or "v0.9"
    cur_basic = _basic_catalog_for_version(version)
    catalogs_map = _base_catalogs_map(version)
    # A catalog a step adds is missing until that step runs, so nothing stands
    # in for it.
    step_catalog_ids = {
        c.catalog_id
        for step in case.get("steps") or []
        for c in load_step_catalogs(step)
    }

    def add_catalog_id(cat_id: str, ver: str | None = None) -> None:
        has_exact_id = any(
            getattr(c, "catalog_id", None) == cat_id for c in catalogs_map.values()
        )
        if not cat_id or cat_id in step_catalog_ids or has_exact_id:
            return
        catalogs_map[cat_id] = Catalog(
            catalog_id=cat_id,
            protocol_version=ver or version,
            components=list(cur_basic.components.values()),
        )

    specified_catalogs: list[Any] = []
    _load_single_catalog_spec(case, catalogs_map, specified_catalogs)
    _load_catalogs_list_spec(case, version, catalogs_map, specified_catalogs)
    _load_catalog_paths_spec(case, catalogs_map, specified_catalogs)

    expect_err = case.get("expectError")
    is_cat_err = isinstance(expect_err, dict) and expect_err.get("category") in (
        "CatalogError",
        "A2uiCatalogError",
    )
    _scan_messages_for_catalog_ids(
        _collect_case_messages(case), is_cat_err, add_catalog_id
    )
    if case.get("action") == "get_renderer_capabilities" and specified_catalogs:
        return specified_catalogs
    extra = [
        c
        for c in catalogs_map.values()
        if c not in specified_catalogs and c != cur_basic
    ]
    return specified_catalogs + [cur_basic] + extra


def load_catalog_path(path: str) -> CatalogApi:
    """Loads a catalogPaths entry as the catalog built for its own protocol version.

    The published basic catalogs map to the SDK's basic catalogs, which carry
    the function implementations. Any other file is built from its JSON, for
    the protocol version it declares.
    """
    full_p = os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", path))
    with open(full_p, "r", encoding="utf-8") as f:
        c_json = json.load(f)
    c_id = c_json.get("catalogId")
    for sdk_cat in (v08_catalog, v09_catalog, v10_catalog):
        if c_id == sdk_cat.catalog_id:
            return sdk_cat
    protocol_version = c_json.get("protocolVersion")
    canonical_version = to_canonical_version(protocol_version)
    if not canonical_version:
        raise ValueError(
            "Valid protocolVersion is required in catalog JSON, got"
            f" {protocol_version!r}"
        )
    return Catalog.from_json(
        c_json,
        catalog_id=c_id,
        protocol_version=canonical_version,
    )
