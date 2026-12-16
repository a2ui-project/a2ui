#!/usr/bin/env python3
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

"""Generates freestanding dev-time A2UI JSON catalog skills from catalog schemas.

Each generated skill uses the A2UI Python Agent SDK (`FileSystemCatalogProvider`,
`DirectJsonFormat`, `SkillGenerator`, `Skill`, `SkillSet`, and `validate_payload`)
to bundle the authoritative protocol and catalog JSON schemas with dev-time
authoring, adaptation/migration, and validation guidance.

By default, each catalog skill is written inside its catalog directory under
`<catalog-dir>/skills/<skill-name>/SKILL.md` (for example,
`catalogs/foundation/v1/skills/a2ui-foundation/SKILL.md`), keeping external
partner-facing skills next to their `catalog.json` rather than in the repo's
top-level `skills/` directory.

Usage:
    # Regenerate all checked-in catalog skills declared in tools/catalog_skills/catalog_skills.json:
    uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py

    # Check that checked-in catalog skills match the current schemas (used in CI):
    uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py --check

    # Generate a freestanding skill for any catalog JSON file:
    uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py \\
        --catalog catalogs/basic/v1/catalog.json \\
        --output-dir /tmp/my_skills
"""

from __future__ import annotations

import argparse
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import difflib
import json
from pathlib import Path
import sys
from typing import Any

from a2ui.agent import (
    DirectJsonFormat,
    FileSystemCatalogProvider,
    Skill,
    SkillGenerator,
    SkillSet,
    validate_payload,
)
from a2ui.core import CatalogApi

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_MANIFEST_PATH = Path(__file__).resolve().parent / "catalog_skills.json"
REGENERATE_COMMAND = (
    "uv run --package a2ui-agent-sdk python"
    " tools/catalog_skills/generate_catalog_skills.py"
)
MAX_DIFF_LINES = 80
_SCHEMA_BLOCK_START = "---BEGIN A2UI JSON SCHEMA---"
_SCHEMA_BLOCK_END = "---END A2UI JSON SCHEMA---"

_V1_ENVELOPE_KEYS = frozenset({
    "id",
    "component",
    "@catalogId",
    "@accessibility",
    "@metadata",
})
_V0_9_ENVELOPE_KEYS = frozenset({
    "id",
    "component",
    "accessibility",
})
_INLINE_ENUM_LIMIT = 8
_EXCLUDED_DEFS = frozenset({"anyComponent", "anyFunction"})


@dataclass(frozen=True)
class CatalogSkillSpec:
    """Configuration for one generated catalog skill."""

    name: str | None
    catalog_path: Path
    description: str | None = None
    protocol_version: str | None = None
    example_paths: tuple[Path, ...] = ()
    output_path: Path | None = None


def _is_v1_or_later(protocol_version: str) -> bool:
    parts = [int(p) for p in protocol_version.lstrip("v").split(".") if p.isdigit()]
    return bool(parts) and parts[0] >= 1


def _wire_version(protocol_version: str) -> str:
    bare = protocol_version.lstrip("v")
    return bare if _is_v1_or_later(protocol_version) else f"v{bare}"


def _display_version(protocol_version: str) -> str:
    return f"v{protocol_version.lstrip('v')}"


def _strip_ref_name(ref: str) -> str:
    if "#/$defs/" in ref:
        return ref.split("#/$defs/")[-1]
    if "#/definitions/" in ref:
        return ref.split("#/definitions/")[-1]
    return ref


def _extract_component_info(
    schema: Mapping[str, Any],
) -> tuple[dict[str, Any], list[str], bool]:
    """Extracts merged properties, required keys, and Checkable flag from a component schema."""
    props: dict[str, Any] = {}
    required: list[str] = []
    is_checkable = False

    def _visit(node: Any) -> None:
        nonlocal is_checkable
        if not isinstance(node, Mapping):
            return
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.endswith("/Checkable"):
            is_checkable = True
        node_props = node.get("properties")
        if isinstance(node_props, Mapping):
            for key, val in node_props.items():
                props.setdefault(str(key), val)
        node_req = node.get("required")
        if isinstance(node_req, Sequence) and not isinstance(node_req, str):
            for item in node_req:
                item_str = str(item)
                if item_str not in required:
                    required.append(item_str)
        all_of = node.get("allOf")
        if isinstance(all_of, Sequence) and not isinstance(all_of, str):
            for sub in all_of:
                _visit(sub)

    _visit(schema)
    if "@checks" in props or "checks" in props:
        is_checkable = True
    return props, required, is_checkable


def _summarize_object_item_shape(item_schema: Mapping[str, Any]) -> str:
    """Formats a compact inline object summary like `{headline*, supportingText, ...}`."""
    item_props = item_schema.get("properties")
    if not isinstance(item_props, Mapping) or not item_props:
        return "object"
    req_set = set(item_schema.get("required") or ())
    fields = [f"{k}*" if k in req_set else str(k) for k in item_props]
    return "{" + ", ".join(fields) + "}"


def _summarize_property_type(prop_schema: Any) -> str:
    """Returns a concise human-readable type annotation for a component property."""
    if not isinstance(prop_schema, Mapping):
        return ""
    ref = prop_schema.get("$ref")
    if isinstance(ref, str):
        return _strip_ref_name(ref)
    enum_vals = prop_schema.get("enum")
    if isinstance(enum_vals, list) and enum_vals:
        if len(enum_vals) <= _INLINE_ENUM_LIMIT:
            return "|".join(str(v) for v in enum_vals)
        return f"enum[{len(enum_vals)}]"
    prop_type = prop_schema.get("type")
    if prop_type == "array":
        items = prop_schema.get("items")
        if isinstance(items, Mapping):
            if items.get("type") == "object" and isinstance(
                items.get("properties"), Mapping
            ):
                return f"[{_summarize_object_item_shape(items)}]"
            item_summary = _summarize_property_type(items)
            if item_summary:
                return f"[{item_summary}]"
        return "array"
    for comb in ("oneOf", "anyOf"):
        branches = prop_schema.get(comb)
        if isinstance(branches, list) and branches:
            parts: list[str] = []
            for branch in branches:
                summary = _summarize_property_type(branch)
                if summary and summary not in parts:
                    parts.append(summary)
            if parts:
                return " | ".join(parts)
    if isinstance(prop_type, str):
        return prop_type
    if isinstance(prop_type, list):
        return "|".join(str(t) for t in prop_type)
    return ""


def _escape_md_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ")


def _render_components_table(catalog_doc: Mapping[str, Any]) -> str:
    components = catalog_doc.get("components")
    if not isinstance(components, Mapping) or not components:
        return ""

    lines = [
        "### Components",
        "",
        (
            "Each component object uses `id`, `component`, the properties declared"
            " below, and optional protocol envelope keys (`@catalogId`,"
            " `@accessibility`, `@metadata`, plus `@checks` where marked `Checkable`)."
            " Required fields are listed in the second column; `*` inside inline item"
            " objects marks required item fields. Type notation: `ChildList` accepts"
            ' either an array of component IDs or a `{"componentId", "path"}`'
            " template; `[...]` without `| DataBinding` requires a literal JSON array"
            ' (never a template or `{"@path": ...}`); `[...] | DataBinding` accepts'
            ' either a literal array or `{"@path": ...}`.'
        ),
        "",
        "| Component | Required | Optional properties and types |",
        "| --- | --- | --- |",
    ]
    for comp_name, comp_schema in components.items():
        if not isinstance(comp_schema, Mapping):
            continue
        props, req_list, is_checkable = _extract_component_info(comp_schema)
        req_props = [k for k in req_list if k != "component"]
        opt_props = [
            k
            for k in props
            if k not in ("component", "id", "@checks") and k not in req_props
        ]

        req_parts: list[str] = []
        for k in req_props:
            hint = _summarize_property_type(props.get(k))
            req_parts.append(f"`{k}` ({hint})" if hint else f"`{k}`")
        req_cell = ", ".join(req_parts) if req_parts else "None"

        opt_parts: list[str] = []
        for k in opt_props:
            hint = _summarize_property_type(props.get(k))
            opt_parts.append(f"`{k}` ({hint})" if hint else f"`{k}`")
        if is_checkable:
            opt_parts.append("`@checks` (Checkable)")
        allowed_parents = comp_schema.get("allowedParents")
        if isinstance(allowed_parents, list):
            opt_parts.append(
                f"allowedParents: {', '.join(str(p) for p in allowed_parents)}"
            )
        allowed_children = comp_schema.get("allowedChildren")
        if isinstance(allowed_children, list):
            opt_parts.append(
                f"allowedChildren: {', '.join(str(c) for c in allowed_children)}"
            )
        opt_cell = ", ".join(opt_parts) if opt_parts else "None"

        lines.append(
            f"| `{_escape_md_cell(str(comp_name))}`"
            f" | {_escape_md_cell(req_cell)}"
            f" | {_escape_md_cell(opt_cell)} |"
        )
    return "\n".join(lines)


def _render_functions_table(
    catalog_doc: Mapping[str, Any], *, is_v1: bool = True
) -> str:
    functions = catalog_doc.get("functions")
    if not isinstance(functions, Mapping) or not functions:
        return ""

    call_key = "@call" if is_v1 else "call"
    checks_key = "@checks" if is_v1 else "checks"
    has_validation_result = False

    lines = [
        "### Functions",
        "",
        (
            f'Invoke functions as `{{"{call_key}": "<name>", "args": {{...}}}}`.'
            " Functions marked `User action only` have `requiresUserActivation: true`"
            " and must only appear inside an `Action` `functionCall`."
        ),
        "",
        "| Function | Required args | Optional args | Return | Notes |",
        "| --- | --- | --- | --- | --- |",
    ]
    for fn_name, fn_schema in functions.items():
        if not isinstance(fn_schema, Mapping):
            continue
        props = fn_schema.get("properties")
        args_schema = props.get("args") if isinstance(props, Mapping) else None
        raw_arg_props = (
            args_schema.get("properties") if isinstance(args_schema, Mapping) else None
        )
        arg_props: Mapping[str, Any] = (
            raw_arg_props if isinstance(raw_arg_props, Mapping) else {}
        )
        arg_req = (
            list(args_schema.get("required") or ())
            if isinstance(args_schema, Mapping)
            else []
        )
        req_cell = ", ".join(f"`{k}`" for k in arg_req) if arg_req else "None"
        opt_keys = [k for k in arg_props if k not in arg_req]
        opt_cell = ", ".join(f"`{k}`" for k in opt_keys) if opt_keys else "None"
        ret = str(fn_schema.get("returnType", "any"))
        if ret == "validationResult":
            has_validation_result = True

        notes: list[str] = []
        if fn_schema.get("requiresUserActivation"):
            notes.append("User action only (`Action.functionCall`)")
        allowed_callers = fn_schema.get("allowedCallers")
        if isinstance(allowed_callers, str):
            notes.append(f"callers: `{allowed_callers}`")
        if isinstance(args_schema, Mapping) and isinstance(
            args_schema.get("anyOf"), list
        ):
            any_keys = [
                "/".join(str(r) for r in branch.get("required", []))
                for branch in args_schema["anyOf"]
                if isinstance(branch, Mapping) and branch.get("required")
            ]
            if any_keys:
                notes.append(
                    f"at least one of: {', '.join(f'`{k}`' for k in any_keys)}"
                )
        notes_cell = "; ".join(notes) if notes else ""

        lines.append(
            f"| `{_escape_md_cell(str(fn_name))}`"
            f" | {_escape_md_cell(req_cell)}"
            f" | {_escape_md_cell(opt_cell)}"
            f" | `{_escape_md_cell(ret)}`"
            f" | {_escape_md_cell(notes_cell)} |"
        )
    if has_validation_result:
        lines.extend([
            "",
            (
                "> **Note (`validationResult`):** Functions returning"
                " `validationResult` evaluate to `{valid: boolean, message?: string,"
                ' code?: string, severity?: "error" | "warning" | "info"}` (defined'
                " in `catalog_definition.json`). Renderers automatically coerce"
                f" `validationResult` inside `{checks_key}.condition` (where"
                " `CheckRule.message` overrides `result.message` on a function call)"
                " and to `result.valid` when passed into `DynamicBoolean` properties"
                " or boolean combinators (`and`, `or`, `not`)."
            ),
        ])
    return "\n".join(lines)


def _render_shared_defs(catalog_doc: Mapping[str, Any]) -> str:
    defs = catalog_doc.get("$defs")
    if not isinstance(defs, Mapping):
        return ""
    user_defs = {
        str(k): v
        for k, v in defs.items()
        if str(k) not in _EXCLUDED_DEFS and isinstance(v, Mapping)
    }
    if not user_defs:
        return ""

    lines = [
        "### Shared definitions and tokens",
        "",
        "Use only the exact token strings or value shapes defined in `$defs` below:",
        "",
    ]
    for def_name, def_schema in user_defs.items():
        desc = str(def_schema.get("description", "")).strip()
        enum_vals = def_schema.get("enum")
        pattern = def_schema.get("pattern")
        if isinstance(enum_vals, list) and enum_vals:
            tokens = ", ".join(f"`{v}`" for v in enum_vals)
            lines.append(f"- `{def_name}` ({len(enum_vals)} values): {tokens}")
        elif isinstance(pattern, str):
            suffix = f" ({desc})" if desc else ""
            lines.append(f"- `{def_name}`: string matching `{pattern}`{suffix}")
        elif def_schema.get("type") == "object" and isinstance(
            def_schema.get("properties"), Mapping
        ):
            shape = _summarize_object_item_shape(def_schema)
            suffix = f" — {desc}" if desc else ""
            lines.append(f"- `{def_name}`: object `{shape}`{suffix}")
        else:
            summary = _summarize_property_type(def_schema)
            detail = f"`{summary}`" if summary else ""
            if detail and desc:
                lines.append(f"- `{def_name}` ({detail}): {desc}")
            elif desc:
                lines.append(f"- `{def_name}`: {desc}")
            elif detail:
                lines.append(f"- `{def_name}`: {detail}")
    return "\n".join(lines)


def validate_strict_properties(
    catalog: CatalogApi,
    messages: Sequence[Mapping[str, Any]],
) -> list[str]:
    """Checks that no component in `messages` contains properties undeclared in `catalog`.

    v1.0 catalog schemas leave `additionalProperties` open on component objects
    for forward compatibility, so standard JSON Schema validation does not catch
    leftover properties from other catalogs (for example Basic's `variant` on a
    Foundation `Text`). This check flags any undeclared component keys.
    """
    catalog_doc = catalog.to_json()
    components_schema = catalog_doc.get("components")
    if not isinstance(components_schema, Mapping):
        return []
    is_v1 = _is_v1_or_later(catalog.protocol_version)
    base_envelope = _V1_ENVELOPE_KEYS if is_v1 else _V0_9_ENVELOPE_KEYS

    allowed_by_comp: dict[str, set[str]] = {}
    for comp_name, comp_schema in components_schema.items():
        if not isinstance(comp_schema, Mapping):
            continue
        props, _, is_checkable = _extract_component_info(comp_schema)
        allowed = set(base_envelope) | set(props.keys())
        if is_checkable:
            allowed.add("@checks" if is_v1 else "checks")
        allowed_by_comp[str(comp_name)] = allowed

    errors: list[str] = []
    for msg_idx, msg in enumerate(messages):
        if not isinstance(msg, Mapping):
            continue
        for envelope_key in ("createSurface", "updateComponents"):
            body = msg.get(envelope_key)
            if not isinstance(body, Mapping):
                continue
            comp_list = body.get("components")
            if not isinstance(comp_list, Sequence) or isinstance(comp_list, str):
                continue
            for comp in comp_list:
                if not isinstance(comp, Mapping):
                    continue
                comp_type = comp.get("component")
                comp_id = comp.get("id", "<unknown>")
                if not isinstance(comp_type, str):
                    continue
                if comp_type not in allowed_by_comp:
                    errors.append(
                        f"messages[{msg_idx}].{envelope_key}.components[{comp_id}]:"
                        f" component '{comp_type}' is not defined in catalog"
                        f" '{catalog.catalog_id}'."
                    )
                    continue
                extra = sorted(set(comp.keys()) - allowed_by_comp[comp_type])
                if extra:
                    errors.append(
                        f"messages[{msg_idx}].{envelope_key}.components[{comp_id}]"
                        f" ({comp_type}): undeclared property(ies): {', '.join(extra)}."
                    )
    return errors


def _sample_value_for_schema(
    prop_schema: Any,
    defs: Mapping[str, Any],
    *,
    prop_name: str = "",
) -> Any:
    """Produces a minimal valid literal value for a required catalog property."""
    if not isinstance(prop_schema, Mapping):
        return "Example"
    if "const" in prop_schema:
        return prop_schema["const"]
    if isinstance(prop_schema.get("enum"), list) and prop_schema["enum"]:
        return prop_schema["enum"][0]
    ref = prop_schema.get("$ref")
    if isinstance(ref, str):
        name = _strip_ref_name(ref)
        if name == "DynamicString":
            return (
                "https://example.com/image.png"
                if "url" in prop_name.lower()
                else "Example text"
            )
        if name == "DynamicNumber":
            return 1
        if name == "DynamicBoolean":
            return True
        if name == "DynamicStringList":
            return ["option_a"]
        if name == "DynamicValue":
            return {"example": True}
        if name == "ChildList":
            return []
        if name == "Action":
            return {"event": {"name": "submit"}}
        if name in defs:
            return _sample_value_for_schema(defs[name], defs, prop_name=prop_name)
    for comb in ("oneOf", "anyOf"):
        branches = prop_schema.get(comb)
        if isinstance(branches, list) and branches:
            for branch in branches:
                if isinstance(branch, Mapping) and _strip_ref_name(
                    str(branch.get("$ref", ""))
                ) not in ("DataBinding", "FunctionCall"):
                    return _sample_value_for_schema(branch, defs, prop_name=prop_name)
            return _sample_value_for_schema(branches[0], defs, prop_name=prop_name)
    ptype = prop_schema.get("type")
    if ptype == "string":
        if "url" in prop_name.lower():
            return "https://example.com"
        return "example"
    if ptype in ("number", "integer"):
        return 1
    if ptype == "boolean":
        return True
    if ptype == "array":
        items = prop_schema.get("items")
        if isinstance(items, Mapping):
            return [_sample_value_for_schema(items, defs, prop_name=prop_name)]
        return []
    if ptype == "object":
        obj: dict[str, Any] = {}
        item_props = prop_schema.get("properties")
        item_reqs = prop_schema.get("required") or ()
        if isinstance(item_props, Mapping):
            for req_key in item_reqs:
                obj[str(req_key)] = _sample_value_for_schema(
                    item_props.get(req_key), defs, prop_name=str(req_key)
                )
        return obj
    return "Example"


def _synthesize_examples(catalog: CatalogApi) -> list[tuple[str, list[dict[str, Any]]]]:
    """Synthesizes minimal SDK-validated JSON examples directly from any catalog schema."""
    catalog_doc = catalog.to_json()
    components = catalog_doc.get("components")
    functions = catalog_doc.get("functions") or {}
    defs = catalog_doc.get("$defs") or {}
    if not isinstance(components, Mapping) or not components:
        return []

    is_v1 = _is_v1_or_later(catalog.protocol_version)
    version_value = _wire_version(catalog.protocol_version)
    path_key = "@path" if is_v1 else "path"
    call_key = "@call" if is_v1 else "call"
    checks_key = "@checks" if is_v1 else "checks"

    comp_meta: dict[str, tuple[dict[str, Any], list[str], bool]] = {
        str(name): _extract_component_info(schema)
        for name, schema in components.items()
        if isinstance(schema, Mapping)
    }

    def _find_childlist_prop(name: str) -> str | None:
        props, _, _ = comp_meta[name]
        for pk, pv in props.items():
            if isinstance(pv, Mapping) and str(pv.get("$ref", "")).endswith(
                "/ChildList"
            ):
                return pk
        return None

    # Find a layout container (preferring Column, then Card, then any component with ChildList).
    container_name = next(
        (
            c
            for c in ("Column", "Card", "Row")
            if c in comp_meta and _find_childlist_prop(c)
        ),
        next((c for c in comp_meta if _find_childlist_prop(c)), None),
    )

    examples: list[tuple[str, list[dict[str, Any]]]] = []

    if container_name is None:
        # Single-component or non-container catalog (for example VegaChart or McpApp).
        first_comp = next(iter(comp_meta))
        props, req_list, _ = comp_meta[first_comp]
        node: dict[str, Any] = {"id": "root", "component": first_comp}
        for req in req_list:
            if req != "component":
                node[req] = _sample_value_for_schema(
                    props.get(req), defs, prop_name=req
                )
        if is_v1:
            msg: list[dict[str, Any]] = [{
                "version": version_value,
                "createSurface": {
                    "surfaceId": "main",
                    "catalogId": catalog.catalog_id,
                    "components": [node],
                },
            }]
        else:
            msg = [
                {
                    "version": version_value,
                    "createSurface": {
                        "surfaceId": "main",
                        "catalogId": catalog.catalog_id,
                    },
                },
                {
                    "version": version_value,
                    "updateComponents": {
                        "surfaceId": "main",
                        "components": [node],
                    },
                },
            ]
        validate_payload([catalog], msg)
        strict_errors = validate_strict_properties(catalog, msg)
        if strict_errors:
            raise ValueError("; ".join(strict_errors))
        examples.append(("Minimal surface", msg))
        return examples

    child_prop = _find_childlist_prop(container_name)
    assert child_prop is not None

    # Build Example 1: single-message createSurface with container + text + action + dataModel.
    children_ids: list[str] = []
    child_nodes: list[dict[str, Any]] = []
    data_model: dict[str, Any] = {}

    if "Text" in comp_meta:
        text_props, _, _ = comp_meta["Text"]
        text_node: dict[str, Any] = {
            "id": "heading_text",
            "component": "Text",
        }
        if "formatString" in functions:
            text_node["text"] = {
                call_key: "formatString",
                "args": {"value": "Welcome, ${/user/name}"},
            }
            data_model["user"] = {"name": "Alex"}
        else:
            text_node["text"] = {path_key: "/user/name"}
            data_model["user"] = {"name": "Alex"}
        if "textStyle" in text_props:
            text_node["textStyle"] = _sample_value_for_schema(
                text_props["textStyle"], defs, prop_name="textStyle"
            )
        children_ids.append("heading_text")
        child_nodes.append(text_node)

    # Pick a checkable input component if present (preferring TextField).
    checkable_name = next(
        (c for c in ("TextField",) if c in comp_meta and comp_meta[c][2]),
        next((c for c, (_, _, chk) in comp_meta.items() if chk), None),
    )
    if checkable_name is not None:
        in_props, in_req, _ = comp_meta[checkable_name]
        input_node: dict[str, Any] = {
            "id": "email_input",
            "component": checkable_name,
        }
        for req in in_req:
            if req != "component":
                input_node[req] = _sample_value_for_schema(
                    in_props.get(req), defs, prop_name=req
                )
        if "label" in in_props:
            input_node["label"] = "Email address"
        if "value" in in_props:
            val_type = _summarize_property_type(in_props.get("value"))
            if "DynamicString" in val_type:
                input_node["value"] = {path_key: "/form/email"}
                data_model.setdefault("form", {})["email"] = ""
        if "placeholder" in in_props:
            input_node["placeholder"] = "name@example.com"
        if "required" in functions and input_node.get("value") == {
            path_key: "/form/email"
        }:
            input_node[checks_key] = [{
                "condition": {
                    call_key: "required",
                    "args": {"value": {path_key: "/form/email"}},
                },
                "message": "Email is required.",
            }]
        children_ids.append("email_input")
        child_nodes.append(input_node)

    # Pick an action button component if present.
    if "Button" in comp_meta:
        btn_props, btn_req, _ = comp_meta["Button"]
        btn_node: dict[str, Any] = {
            "id": "submit_button",
            "component": "Button",
        }
        for req in btn_req:
            if req != "component":
                btn_node[req] = _sample_value_for_schema(
                    btn_props.get(req), defs, prop_name=req
                )
        if "labelText" in btn_props:
            btn_node["labelText"] = "Continue"
        if "action" in btn_props:
            action_context: dict[str, Any] = {}
            if "form" in data_model:
                action_context["email"] = {path_key: "/form/email"}
            btn_node["action"] = {
                "event": {
                    "name": "submit_form",
                    **({"context": action_context} if action_context else {}),
                }
            }
        # If Button requires a child component (for example Basic catalog's `child`), add it.
        if "child" in btn_req and "Text" in comp_meta:
            btn_node["child"] = "submit_button_label"
            children_ids.append("submit_button")
            child_nodes.append(btn_node)
            child_nodes.append({
                "id": "submit_button_label",
                "component": "Text",
                "text": "Continue",
            })
        else:
            children_ids.append("submit_button")
            child_nodes.append(btn_node)

    if not children_ids:
        # Fallback leaf component
        leaf = next((c for c in comp_meta if c != container_name), container_name)
        leaf_props, leaf_req, _ = comp_meta[leaf]
        leaf_node: dict[str, Any] = {"id": "item_1", "component": leaf}
        for req in leaf_req:
            if req != "component":
                leaf_node[req] = _sample_value_for_schema(
                    leaf_props.get(req), defs, prop_name=req
                )
        children_ids.append("item_1")
        child_nodes.append(leaf_node)

    root_node: dict[str, Any] = {
        "id": "root",
        "component": container_name,
        child_prop: children_ids,
    }
    all_components = [root_node, *child_nodes]

    if is_v1:
        create_body: dict[str, Any] = {
            "surfaceId": "main",
            "catalogId": catalog.catalog_id,
            "components": all_components,
        }
        if data_model:
            create_body["dataModel"] = data_model
        example_1: list[dict[str, Any]] = [
            {"version": version_value, "createSurface": create_body}
        ]
    else:
        example_1 = [
            {
                "version": version_value,
                "createSurface": {
                    "surfaceId": "main",
                    "catalogId": catalog.catalog_id,
                },
            },
            {
                "version": version_value,
                "updateComponents": {
                    "surfaceId": "main",
                    "components": all_components,
                },
            },
        ]
        if data_model:
            example_1.append({
                "version": version_value,
                "updateDataModel": {
                    "surfaceId": "main",
                    "value": data_model,
                },
            })

    validate_payload([catalog], example_1)
    strict_errors = validate_strict_properties(catalog, example_1)
    if strict_errors:
        raise ValueError("; ".join(strict_errors))
    examples.append(("Complete surface with data binding and action", example_1))

    # Build Example 2: incremental update sequence (updateDataModel).
    update_target: tuple[str, Any] | None = None
    if isinstance(data_model.get("user"), Mapping) and "name" in data_model["user"]:
        update_target = ("/user/name", "Jordan")
    elif isinstance(data_model.get("form"), Mapping) and "email" in data_model["form"]:
        update_target = ("/form/email", "alex@example.com")

    if update_target is not None:
        target_path, target_value = update_target
        example_2: list[dict[str, Any]] = [{
            "version": version_value,
            "updateDataModel": {
                "surfaceId": "main",
                "path": target_path,
                "value": target_value,
            },
        }]
        validate_payload(
            [catalog],
            example_2,
            surface_catalog_ids={"main": catalog.catalog_id},
        )
        examples.append(
            ("Incremental data model update on an existing surface", example_2)
        )

    return examples


def _load_validated_examples(
    catalog: CatalogApi,
    example_paths: Sequence[Path],
) -> list[tuple[str, list[dict[str, Any]]]]:
    """Loads and validates curated example JSON files against `catalog`."""
    loaded: list[tuple[str, list[dict[str, Any]]]] = []
    for path in example_paths:
        raw = json.loads(path.read_text(encoding="utf-8"))
        messages = (
            raw["messages"] if isinstance(raw, dict) and "messages" in raw else raw
        )
        if not isinstance(messages, list):
            messages = [messages]
        validate_payload([catalog], messages)
        strict_errors = validate_strict_properties(catalog, messages)
        if strict_errors:
            raise ValueError(
                f"Example '{path}' failed strict property check:"
                f" {'; '.join(strict_errors)}"
            )
        title = path.stem.replace("_", " ").replace("-", " ").capitalize()
        loaded.append((title, messages))
    return loaded


def _render_examples_section(
    examples: Sequence[tuple[str, list[dict[str, Any]]]],
) -> str:
    if not examples:
        return ""
    blocks = ["### Validated JSON examples", ""]
    for idx, (title, messages) in enumerate(examples, start=1):
        blocks.append(f"#### Example {idx}: {title}")
        blocks.append("")
        blocks.append("```json")
        blocks.append(json.dumps(messages, indent=2))
        blocks.append("```")
        blocks.append("")
    return "\n".join(blocks).rstrip()


def _extract_schema_inner(text: str) -> str:
    """Extracts the body inside a `---BEGIN/END A2UI JSON SCHEMA---` block."""
    start = text.index(_SCHEMA_BLOCK_START) + len(_SCHEMA_BLOCK_START)
    end = text.index(_SCHEMA_BLOCK_END, start)
    return text[start:end].strip()


def _combine_schema_blocks(base_rules: str, catalog_instructions: str) -> str:
    """Combines protocol and catalog schema blocks into one authoritative block."""
    protocol_inner = _extract_schema_inner(base_rules)
    catalog_inner = _extract_schema_inner(catalog_instructions)
    return (
        f"{_SCHEMA_BLOCK_START}\n\n"
        f"{protocol_inner}\n\n"
        f"{catalog_inner}\n\n"
        f"{_SCHEMA_BLOCK_END}"
    )


def _build_skill_content(
    catalog: CatalogApi,
    examples: Sequence[tuple[str, list[dict[str, Any]]]],
    *,
    schema_block: str,
) -> str:
    """Builds the freestanding dev-time Markdown content for a catalog skill."""
    catalog_doc = catalog.to_json()
    title = str(catalog_doc.get("title") or catalog.catalog_id)
    description = str(catalog_doc.get("description") or "").strip()
    protocol_version = catalog.protocol_version
    is_v1 = _is_v1_or_later(protocol_version)
    version_wire = _wire_version(protocol_version)
    path_key = "@path" if is_v1 else "path"
    call_key = "@call" if is_v1 else "call"
    checks_key = "@checks" if is_v1 else "checks"
    a11y_key = "@accessibility" if is_v1 else "accessibility"

    components_count = len(catalog_doc.get("components") or {})
    functions_count = len(catalog_doc.get("functions") or {})
    defs_count = len(
        [k for k in catalog_doc.get("$defs") or {} if k not in _EXCLUDED_DEFS]
    )

    sections: list[str] = []

    # 1. Overview
    overview_lines = [
        f"# {title} — Dev-Time Authoring and Migration Skill",
        "",
        (
            "Use this skill at development time to author new A2UI JSON payloads"
            f" conforming to **{title}** or to adapt existing A2UI payloads (from older"
            " protocol versions, earlier versions of this catalog, or other catalogs)"
            " so they conform to this catalog."
        ),
        "",
        f"- **Catalog ID:** `{catalog.catalog_id}`",
        (
            f"- **Protocol version:** `{protocol_version}` (wire `version` field:"
            f' `"{version_wire}"`)'
        ),
        (
            f"- **Catalog contents:** {components_count} component(s),"
            f" {functions_count} function(s), {defs_count} shared definition(s)"
        ),
    ]
    if description:
        overview_lines.append(f"- **Description:** {description}")
    overview_lines.extend([
        (
            "- **Output format:** Standard A2UI JSON only (a JSON array of A2UI"
            " agent-to-renderer message objects, or a single message object when"
            " requested). Do not emit A2UI Express, Elemental, Atom, or other DSL"
            " formats. Do not wrap JSON in `<a2ui-json>` runtime tags unless the user"
            " explicitly asks for runtime streaming tags."
        ),
        (
            "- **Freestanding:** All required JSON Schemas (agent-to-renderer envelope,"
            " pruned common types, and full catalog schema) are inlined at the end of"
            " this document."
        ),
    ])
    sections.append("\n".join(overview_lines))

    # 2. Authoring New A2UI JSON
    authoring_lines = [
        "## Authoring new A2UI JSON",
        "",
        "Follow these rules whenever you author payloads from scratch:",
        "",
        '1. **Message envelope:** Every message object has `"version":'
        f' "{version_wire}"` and exactly one message key (`createSurface`,'
        " `updateComponents`, `updateDataModel`, `deleteSurface`"
        + (", `callRendererFunction`, or `agentFunctionResponse`" if is_v1 else "")
        + ").",
        "2. **Surface creation:** Set `createSurface.surfaceId` to a unique string"
        " among active surfaces and set `createSurface.catalogId` to the exact catalog"
        f" ID `{catalog.catalog_id}`. Never invent a placeholder URL."
        + (
            " In v1.0, `createSurface` may include initial `components` and `dataModel`"
            " inline (the renderer applies `dataModel` first, then `components`), or"
            " you can send separate `updateDataModel` and `updateComponents` messages"
            " after `createSurface`. Do not include `theme` on `createSurface`."
            if is_v1
            else ""
        ),
        (
            "3. **Component tree and ordering:** Every newly created surface must"
            ' define a component with `"id": "root"` (never use `"component":'
            ' "Surface"`, which is reserved). Put `"root"` first in `components`, and'
            " list every parent component before the child components it references."
            " When a component wraps or anchors another via a `ComponentId` property"
            " (such as `child` or `trigger`), place the wrapper in the enclosing"
            " container's `children` list and declare the wrapper before the"
            " component it references."
        ),
        "4. **Component IDs and integrity:**"
        + (
            " Component IDs (and every `ComponentId` reference in fields such as"
            " `children`, `child`, `trigger`, `actions`, and template `componentId`)"
            " must be valid UAX #31 identifiers: letters, digits, and underscores, not"
            " starting with a digit (`header_row` and `submitBtn` are valid;"
            " `header-row`, `1st_item`, and `card.1` are rejected)."
            if is_v1
            else " Every referenced component ID must exist in the surface."
        )
        + " Every component in a surface creation payload must be reachable from"
        " `root`, with no dangling references and no cycles.",
        f"5. **Flat component properties only:** Put `id`, `component`, declared"
        f" properties from this catalog, and optional protocol envelope keys ("
        + (
            "`@catalogId`, `@accessibility`, `@metadata`, plus `@checks` only on"
            " `Checkable` components"
            if is_v1
            else "`accessibility`, plus `checks` only on `Checkable` components"
        )
        + ") directly on the component object. Never include undeclared properties; the"
        " catalog JSON Schema leaves `additionalProperties` open on component objects"
        " for forward compatibility, so unvalidated extra properties will silently"
        " pass basic schema checks while being ignored or rejected by strict"
        " renderers.",
        "6. **Dynamic values, bindings, and functions:** Dynamic properties accept"
        f' either a literal value, a data binding `{{"{path_key}": "/pointer"}}`, or a'
        f' function call `{{"{call_key}": "fnName", "args": {{...}}}}`.'
        + (
            " Plain objects inside `DynamicValue` cannot use unescaped single-`@` keys;"
            ' escape a literal leading `@` by doubling it (`"@@key"` -> `"@key"`).'
            if is_v1
            else ""
        )
        + " `${...}` interpolation works only inside `formatString.args.value`"
        " (when `formatString` is declared in the catalog), not inside plain string"
        " properties or other functions' string arguments (wrap an argument in"
        " `formatString` if it needs interpolation). Inside `${...}`, call functions"
        " by bare name with named arguments (for example"
        " `${formatNumber(value:${/count})}`), never `${@call(...)}`; nested"
        " `${...}` wrappers are valid inside `formatString` for explicit bindings"
        " and chained function calls (for example `${upper(${now()})}`), and do not"
        " invent `+`"
        f' operators. Prefer structured JSON `{{"{call_key}": "..."}}` objects for'
        " function calls and nested compositions whenever a property or argument"
        " accepts a dynamic value.",
        "7. **Child lists, templates, and literal arrays:** Only properties typed"
        ' `ChildList` accept a static array of component IDs (`["item_a", "item_b"]`)'
        ' or a dynamic template (`{"componentId": "row_tpl", "path": "/items"}` —'
        " note bare `path`, not `@path`). Properties typed as a plain array (`[{...}]`"
        " without `ChildList` or `| DataBinding` in the Components table) require a"
        " literal JSON array; never pass a `ChildList` template or a"
        f' `{{"{path_key}": ...}}` binding to them. To render repeated UI from a'
        " `dataModel` array, attach a `ChildList` template to a container whose"
        " property is typed `ChildList`. Inside a template, relative paths"
        f' (`{{"{path_key}": "title"}}`) resolve against each item'
        + (
            ', and `{"@call": "@index"}` (with optional `args.offset`) is valid only'
            " inside a template."
            if is_v1
            else "."
        ),
        "8. **Data updates:** In `updateDataModel`, `path` is a bare JSON Pointer"
        ' string (omit or set `"/"` for the root data model)'
        + (
            ', and `value` is required (set `"value": null` to delete the key at'
            " `path`)."
            if is_v1
            else "."
        ),
        '9. **Actions and user activation:** `Action` properties take either `{"event":'
        ' {"name": "...", "context": {...}}}` (with optional `userMessage` in v1.0) or'
        ' `{"functionCall": {"'
        + call_key
        + '": "...", "args": {...}}}`. Functions with `requiresUserActivation: true`'
        " may only be invoked from an `Action` `functionCall`, never from reactive"
        " component properties or `callRendererFunction`.",
    ]
    sections.append("\n".join(authoring_lines))

    # 3. Adapting or Migrating Existing Content
    migration_lines = [
        "## Adapting or migrating existing A2UI content",
        "",
        (
            "When given A2UI JSON authored against an older protocol version (v0.8,"
            " v0.9, v0.9.1), an older version of this catalog, or a different catalog"
            " (such as the Basic catalog or a custom catalog), apply both passes below."
        ),
        "",
        "### Pass 1: Upgrade protocol wire format to "
        + _display_version(protocol_version),
        "",
        "| Source construct | Required target form (`" + version_wire + "`) |",
        "| --- | --- |",
        (
            '| Missing `version` (v0.8) or `"v0.9"` / `"v0.9.1"` | `"version":'
            f' "{version_wire}"` on every message |'
        ),
        (
            "| v0.8 `beginRendering` / `surfaceUpdate` / `dataModelUpdate` |"
            " `createSurface` / `updateComponents` / `updateDataModel` (plain JSON"
            " object in `value` instead of typed `valueString`/`valueMap` entries) |"
        ),
        (
            '| v0.8 nested wrapper `{"id": "x", "component": {"Text": {...}}}` | Flat'
            ' object `{"id": "x", "component": "Text", ...}` |'
        ),
        (
            '| v0.8 literal wrappers `{"literalString": "Hi"}`, `{"literalNumber": 5}`,'
            ' `{"literalBoolean": true}` | Direct JSON literals `"Hi"`, `5`, `true` |'
        ),
    ]
    if is_v1:
        migration_lines.extend([
            (
                '| v0.8 / v0.9 `{"path": "/a/b"}` in a dynamic value | `{"@path":'
                ' "/a/b"}` |'
            ),
            (
                '| v0.9 `{"call": "fn", "args": {...}}` | `{"@call": "fn", "args":'
                " {...}}` (keep `catalogId` unprefixed if present) |"
            ),
            (
                "| v0.9 `accessibility` and `checks` at component root |"
                " `@accessibility` and `@checks` (`id` and `component` stay"
                " unprefixed) |"
            ),
            (
                "| `createSurface.theme` (v0.9) | Remove `theme`; express visual intent"
                " with this catalog's own color/shape/typography properties where"
                " available |"
            ),
            (
                "| `updateDataModel` omitting `value` (v0.9 key deletion) | Set"
                ' `"value": null` explicitly |'
            ),
            (
                "| Non-UAX #31 IDs (`user-card`, `1st_row`) | Rename to UAX #31"
                " (`user_card`, `row_1`) and update every referencing field"
                " (`children`, `child`, `trigger`, `actions`, `componentId`) |"
            ),
            "",
            (
                '**Do not blindly find-and-replace `"path"` or `"call"` across the'
                " whole payload.** Keep bare keys in these positions:"
            ),
            "",
            (
                '1. `ChildList` template objects: `{"componentId": "item_tpl", "path":'
                ' "/items"}`.'
            ),
            "2. `updateDataModel.path` message parameter.",
            (
                "3. Function argument keys literally named `path` (such as `setValue`,"
                " `toggleValue`, or `adjustValue` `args.path`)."
            ),
            (
                "4. `createSurface.catalogId`, `FunctionCall.catalogId`,"
                " `createSurface.metadata`, and plain data values inside `dataModel` or"
                " `updateDataModel.value`."
            ),
        ])
    migration_lines.extend([
        "",
        (
            "### Pass 2: Adapt components, properties, tokens, and functions to this"
            " catalog"
        ),
        "",
        (
            "1. **Set `catalogId`:** Replace `createSurface.catalogId` with"
            f" `{catalog.catalog_id}` and remove obsolete component-level `@catalogId`"
            " overrides unless intentionally mixing catalogs."
        ),
        (
            "2. **Map component types:** Check every `component` name against the"
            " **Components** table below. Replace components that were renamed, split,"
            " or restructured in this catalog (for example, check whether buttons use a"
            " text property versus a child `Text` component, whether cards take"
            " `children` versus `child`, whether lists take inline `items` versus"
            " `children`, how dialogs/modals declare"
            " `open`/`trigger`/`children`/`actions`, and how selection or date/time"
            " pickers are split across components)."
        ),
        "3. **Rewrite properties and strip leftovers:** For each component, rename"
        " properties to the exact names in this catalog and **delete every property"
        " from the source catalog that does not exist in this catalog's schema** (such"
        " as removed `variant`, `fit`, `axis`, `child`, `name`, or `steps` fields)."
        " Move image alt text or accessibility hints into `"
        + a11y_key
        + "` if the target component has no dedicated description field.",
        (
            "4. **Convert tokens and enum values:** Map colors, typography roles,"
            " shapes, spacing, and icon names to the exact values in **Shared"
            " definitions and tokens** (or the valid custom format pattern, if the"
            " catalog defines one). Never leave bare unprefixed names when the schema"
            " requires prefixed tokens."
        ),
        "5. **Map function calls and checks:** Verify every `"
        + call_key
        + "` name and its `args` keys against the **Functions** table below. Ensure `"
        + checks_key
        + "` appears only on components marked `Checkable`, and ensure"
        " `requiresUserActivation: true` functions appear only inside"
        " `Action.functionCall`.",
        (
            "6. **Verify topology and schema:** Re-check that `root` exists, parents"
            " precede children, all component IDs resolve, no orphan components remain"
            " after refactoring (for example after collapsing child label components"
            " into an inline property), and validate using the instructions in"
            " **Dev-time validation**."
        ),
    ])
    sections.append("\n".join(migration_lines))

    # 4. Catalog Reference (dynamically generated from catalog.json)
    ref_parts = [f"## Catalog reference: {title}"]
    instructions = catalog_doc.get("instructions")
    if isinstance(instructions, str) and instructions.strip():
        ref_parts.append("### Catalog guidelines\n\n" + instructions.strip())
    comp_table = _render_components_table(catalog_doc)
    if comp_table:
        ref_parts.append(comp_table)
    fn_table = _render_functions_table(catalog_doc, is_v1=is_v1)
    if fn_table:
        ref_parts.append(fn_table)
    defs_section = _render_shared_defs(catalog_doc)
    if defs_section:
        ref_parts.append(defs_section)
    examples_section = _render_examples_section(examples)
    if examples_section:
        ref_parts.append(examples_section)
    sections.append("\n\n".join(ref_parts))

    envelope_keys = sorted(_V1_ENVELOPE_KEYS if is_v1 else _V0_9_ENVELOPE_KEYS)
    envelope_set_literal = "{" + ", ".join(repr(k) for k in envelope_keys) + "}"
    option_b_envelope_prose = (
        "`id`, `@catalogId`, `@accessibility`, `@metadata` (plus `@checks` on"
        " `Checkable` components)"
        if is_v1
        else "`id`, `accessibility` (plus `checks` on `Checkable` components)"
    )
    option_b_fn_prose = (
        'Every function call object (`{"@call": ...}`) whose `@call` is not'
        ' `"@index"` against `catalog.json#/$defs/anyFunction`.'
        if is_v1
        else (
            'Every function call object (`{"call": ...}`) against'
            " `catalog.json#/$defs/anyFunction`."
        )
    )

    # 5. Dev-time validation
    validation_lines = [
        "## Dev-time validation",
        "",
        (
            "Always validate authored or migrated JSON before finishing. Prefer an A2UI"
            " SDK when one is available for the project's language; otherwise validate"
            " directly against the three inlined JSON Schemas with a Draft 2020-12 JSON"
            " Schema library."
        ),
        "",
        "### Option A: Validate with an A2UI SDK (recommended when available)",
        "",
        (
            "The official A2UI agent SDKs validate message envelopes, catalog component"
            " schemas, catalog function schemas, UAX #31 component IDs, reachability"
            " from `root`, reference resolution, and `@index` template scoping in one"
            " call:"
        ),
        "",
        (
            "- **Python (`pip install a2ui-agent-sdk`):** `FileSystemCatalogProvider`"
            " (or `InMemoryCatalogProvider`) and `validate_payload` from `a2ui.agent`."
        ),
        (
            "- **TypeScript (`npm install @a2ui/agent`):** `FileSystemCatalogProvider`"
            " (or `InMemoryCatalogProvider`) and `validatePayload` from `@a2ui/agent`."
        ),
        (
            "- **Dart (`dart pub add a2ui_agent`):** `FileSystemCatalogProvider` (or"
            " `InMemoryCatalogProvider`) and `validatePayload` from"
            " `package:a2ui_agent/a2ui_agent.dart`."
        ),
        "",
        (
            "Python example (including an extra strict check for undeclared component"
            " properties):"
        ),
        "",
        "```python",
        "import json",
        "from pathlib import Path",
        "from a2ui.agent import InMemoryCatalogProvider, validate_payload",
        "",
        "catalog_doc = json.loads(Path('catalog.json').read_text(encoding='utf-8'))",
        "payload = json.loads(Path('payload.json').read_text(encoding='utf-8'))",
        "catalog = InMemoryCatalogProvider(catalog_doc).load()",
        "validate_payload([catalog], payload)",
        "",
        "# Optional strict check: reject properties not declared on each component.",
        f"envelope = {envelope_set_literal}",
        "",
        "def declared_keys(schema):",
        "    keys = set(envelope)",
        "    stack = [schema]",
        "    while stack:",
        "        node = stack.pop()",
        "        if not isinstance(node, dict):",
        "            continue",
        "        keys.update(node.get('properties', ()))",
        "        if str(node.get('$ref', '')).endswith('/Checkable'):",
        f"            keys.add({checks_key!r})",
        "        stack.extend(node.get('allOf') or ())",
        "    return keys",
        "",
        "for msg in payload:",
        "    for key in ('createSurface', 'updateComponents'):",
        "        for comp in (msg.get(key) or {}).get('components') or []:",
        "            spec = catalog_doc['components'][comp['component']]",
        "            allowed = declared_keys(spec)",
        "            extra = set(comp) - allowed",
        (
            "            assert not extra, f\"{comp['id']} ({comp['component']}): extra"
            ' keys {sorted(extra)}"'
        ),
        "```",
        "",
        (
            "### Option B: Validate with a JSON Schema Draft 2020-12 library (any"
            " language)"
        ),
        "",
        (
            "If an A2UI SDK is not available in your language, extract the three JSON"
            " objects from the **Authoritative JSON Schemas** section below"
            " (`agent_to_renderer.json`, `common_types.json`, and `catalog.json`) and"
            " validate in two layers using any Draft 2020-12 validator (for example"
            " `ajv` with `--spec=draft2020` and `ajv-formats` in Node.js, or"
            " `jsonschema.Draft202012Validator` + `referencing.Registry` in Python):"
        ),
        "",
        (
            "1. **Message envelope check:** Register `common_types.json` by its `$id`,"
            " then validate each message object in the payload array against"
            " `agent_to_renderer.json`."
        ),
        (
            "2. **Catalog component and function checks:** Because"
            " `agent_to_renderer.json` is catalog-agnostic, also validate:"
        ),
        (
            "   - Every component object in `createSurface.components` and"
            " `updateComponents.components` against `catalog.json#/$defs/anyComponent`"
            " (with `common_types.json` registered; note that `catalog.json` uses"
            " relative `common_types.json#/$defs/...` references, so either register"
            " `common_types.json` at the URI resolved relative to `catalog.json`'s"
            " `$id` or alias `catalog.json`'s `$id` into the same base URL as"
            f" `common_types.json`). Allow only {option_b_envelope_prose} in addition"
            " to that component's declared `properties` (including those inside `allOf`"
            " branches), and reject undeclared keys."
        ),
        f"   - {option_b_fn_prose}",
        "3. **Structural checks beyond JSON Schema:** Verify that:",
        (
            '   - Every created surface defines a component with `"id": "root"` and'
            ' lists parents before children (with `"root"` first).'
        ),
        (
            "   - Every component `id` is a valid UAX #31 identifier"
            " (`^[\\p{XID_Start}_][\\p{XID_Continue}]*$`)."
        ),
        (
            "   - Every `ComponentId` / `ChildList` reference points to an existing"
            " component, every component is reachable from `root`, and there are no"
            " cycles."
        ),
        (
            '   - `{"@call": "@index"}` appears only inside components rendered via a'
            " `ChildList` template."
        ),
        (
            "   - Functions with `requiresUserActivation: true` appear only inside"
            " `Action.functionCall`."
        ),
    ]
    sections.append("\n".join(validation_lines))

    # 6. Authoritative Inlined JSON Schemas (from a2ui.agent DirectJsonFormat / SkillGenerator)
    schema_lines = [
        "## Authoritative JSON schemas",
        "",
        (
            "The exact protocol envelope schema, pruned common types schema, and"
            " catalog schema below are generated directly from the A2UI Agent SDK"
            " (`DirectJsonFormat` / `SkillGenerator`) and are the final authority for"
            " every property, enum, and constraint."
        ),
        "",
        "<!-- prettier-ignore-start -->",
        schema_block,
        "<!-- prettier-ignore-end -->",
    ]
    sections.append("\n".join(schema_lines))

    body = "\n\n".join(sections)
    # Strip trailing whitespace on every line so skills_lint passes cleanly.
    cleaned_lines = [line.rstrip() for line in body.splitlines()]
    return "\n".join(cleaned_lines).strip() + "\n"


def generate_catalog_skill(spec: CatalogSkillSpec) -> Skill:
    """Generates a freestanding dev-time `Skill` object for `spec` using `a2ui.agent`."""
    catalog = FileSystemCatalogProvider(
        str(spec.catalog_path),
        protocol_version=spec.protocol_version,
    ).load()

    # Use DirectJsonFormat + SkillGenerator from the public a2ui.agent facade to derive
    # default skill naming and assemble the authoritative protocol + catalog schema block.
    fmt = DirectJsonFormat([catalog])
    skill_gen = SkillGenerator(fmt)
    base_skill = skill_gen.generate_catalog_skill(
        catalog=catalog,
        name=spec.name,
        description=spec.description,
        include_examples=False,
    )
    schema_block = _combine_schema_blocks(
        fmt.prompt_generator.generate_base_rules(),
        base_skill.content,
    )

    catalog_doc = catalog.to_json()
    title = str(catalog_doc.get("title") or base_skill.name)
    description = spec.description or (
        f"Author new A2UI {_display_version(catalog.protocol_version)} JSON payloads"
        f" for {title} and adapt or migrate existing A2UI payloads from older protocol"
        " versions or other catalogs at development time."
    )

    if spec.example_paths:
        examples = _load_validated_examples(catalog, spec.example_paths)
    else:
        examples = _synthesize_examples(catalog)

    content = _build_skill_content(catalog, examples, schema_block=schema_block)

    return Skill(
        name=base_skill.name,
        description=description,
        content=content,
        metadata={
            "catalog_id": catalog.catalog_id,
            "protocol_version": catalog.protocol_version,
            "generated_by": "tools/catalog_skills/generate_catalog_skills.py",
        },
        filename=f"{base_skill.name}/SKILL.md",
    )


def load_manifest(
    manifest_path: Path,
    repo_root: Path = REPO_ROOT,
) -> list[CatalogSkillSpec]:
    """Loads registered catalog skill specs from a JSON manifest file."""
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = data.get("skills")
    if not isinstance(entries, list):
        raise ValueError(f"Manifest '{manifest_path}' must contain a 'skills' list.")

    specs: list[CatalogSkillSpec] = []
    for entry in entries:
        if not isinstance(entry, Mapping):
            raise ValueError(f"Invalid manifest entry in '{manifest_path}': {entry!r}")
        catalog_path = repo_root / str(entry["catalog"])
        example_paths = tuple(repo_root / str(p) for p in entry.get("examples") or ())
        output_rel = entry.get("output")
        output_path = (repo_root / str(output_rel)) if output_rel else None
        specs.append(
            CatalogSkillSpec(
                name=entry.get("name"),
                catalog_path=catalog_path,
                description=entry.get("description"),
                protocol_version=entry.get("protocol_version"),
                example_paths=example_paths,
                output_path=output_path,
            )
        )
    return specs


def resolve_skill_export_dir(
    spec: CatalogSkillSpec,
    output_dir: Path | None = None,
) -> Path:
    """Returns the skills root directory where `spec` is exported by default.

    Unless overridden by `output_dir`, skills live inside their catalog directory
    under `<catalog-dir>/skills/` (so partner-facing catalog skills stay next to
    `catalog.json` rather than in the repo's top-level `skills/` directory).
    """
    if output_dir is not None:
        return output_dir
    return spec.catalog_path.parent / "skills"


def check_or_write_skills(
    specs: Sequence[CatalogSkillSpec],
    *,
    output_dir: Path | None = None,
    check: bool,
) -> list[str]:
    """Generates skills for `specs` and either writes them or verifies they are up to date.

    Returns a list of human-readable drift messages (empty when all checked files match).
    """
    drifts: list[str] = []
    export_sets: dict[Path, SkillSet] = {}
    custom_outputs: list[tuple[Path, str]] = []

    for spec in specs:
        skill = generate_catalog_skill(spec)
        expected = skill.to_markdown()
        if spec.output_path is not None:
            target_path = spec.output_path
        else:
            export_root = resolve_skill_export_dir(spec, output_dir)
            target_path = export_root / skill.filename

        if check:
            if not target_path.is_file():
                drifts.append(f"Missing generated skill file: {target_path}")
                continue
            current = target_path.read_text(encoding="utf-8")
            if current != expected:
                diff_lines = list(
                    difflib.unified_diff(
                        current.splitlines(),
                        expected.splitlines(),
                        fromfile=str(target_path),
                        tofile=f"{target_path} (expected)",
                        lineterm="",
                    )
                )
                snippet = "\n".join(diff_lines[:MAX_DIFF_LINES])
                if len(diff_lines) > MAX_DIFF_LINES:
                    snippet += (
                        f"\n... ({len(diff_lines) - MAX_DIFF_LINES} more diff lines)"
                    )
                drifts.append(f"Out-of-date skill file: {target_path}\n{snippet}")
        else:
            if spec.output_path is not None:
                custom_outputs.append((target_path, expected))
            else:
                export_root = resolve_skill_export_dir(spec, output_dir)
                export_sets.setdefault(export_root, SkillSet()).add(skill)

    if not check:
        for export_root, export_set in export_sets.items():
            if len(export_set) > 0:
                export_set.export_to_directory(str(export_root))
        for path, text in custom_outputs:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")

    return drifts


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Generate freestanding dev-time A2UI JSON skills from catalog schemas."
        ),
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=DEFAULT_MANIFEST_PATH,
        help=(
            "JSON manifest of checked-in catalog skills (ignored when --catalog is"
            " set)."
        ),
    )
    parser.add_argument(
        "--catalog",
        type=Path,
        default=None,
        help="Path to a single catalog.json to generate a skill for (standalone mode).",
    )
    parser.add_argument(
        "--name",
        type=str,
        default=None,
        help="Override skill name in standalone --catalog mode.",
    )
    parser.add_argument(
        "--description",
        type=str,
        default=None,
        help="Override skill frontmatter description in standalone --catalog mode.",
    )
    parser.add_argument(
        "--protocol-version",
        type=str,
        default=None,
        help=(
            "Protocol version override (needed for catalogs that omit protocolVersion)."
        ),
    )
    parser.add_argument(
        "--example",
        dest="examples",
        action="append",
        type=Path,
        default=[],
        help="Curated example JSON file to validate and embed (repeatable).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help=(
            "Optional root directory override where <skill-name>/SKILL.md packages"
            " are written (defaults to <catalog-dir>/skills/ next to each"
            " catalog.json)."
        ),
    )
    parser.add_argument(
        "--only",
        action="append",
        default=[],
        help="In manifest mode, restrict generation/check to the named skill(s).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Exit 1 if any generated skill file on disk differs from fresh output.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parse_args(argv)

    if args.catalog is not None:
        specs = [
            CatalogSkillSpec(
                name=args.name,
                catalog_path=args.catalog,
                description=args.description,
                protocol_version=args.protocol_version,
                example_paths=tuple(args.examples),
            )
        ]
    else:
        specs = load_manifest(args.manifest)
        if args.only:
            wanted = set(args.only)
            specs = [s for s in specs if s.name in wanted]
            if not specs:
                print(
                    f"No manifest entries matched --only {sorted(wanted)}.",
                    file=sys.stderr,
                )
                return 1

    drifts = check_or_write_skills(
        specs,
        output_dir=args.output_dir,
        check=args.check,
    )
    if args.check:
        if drifts:
            for item in drifts:
                print(item, file=sys.stderr)
            print(
                f"\nCatalog skills are out of date. Run:\n  {REGENERATE_COMMAND}",
                file=sys.stderr,
            )
            return 1
        print(f"All {len(specs)} catalog skill(s) are up to date.")
        return 0

    if args.output_dir is not None:
        print(f"Generated {len(specs)} catalog skill(s) in {args.output_dir}.")
    else:
        destinations = ", ".join(
            str(s.output_path or resolve_skill_export_dir(s)) for s in specs
        )
        print(f"Generated {len(specs)} catalog skill(s) in {destinations}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
