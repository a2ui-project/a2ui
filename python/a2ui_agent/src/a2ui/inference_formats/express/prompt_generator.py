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

"""Prompt compiler for A2UI Express.

Compiles A2UI catalog schemas into compact plain-text signatures and
instruction blocks.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import json
import re
from typing import Any, Literal

from a2ui.core import CatalogApi
from a2ui.core.common import is_at_least_version
from a2ui.core.schema import AgentToRendererMessage, ProtocolVersion
from a2ui.inference_formats._shared import (
    CatalogSchemaHelper,
    build_catalog_helpers,
    catalogs_defining,
    combinator_subschemas,
    common_def_name,
    normalize_prompt_example_messages,
    surface_catalog_id,
)
from a2ui.prompt import PromptGenerator
from a2ui.utils.agent_callable import agent_callable_functions

# Envelope keys of the messages a JSON example may hold to be decompiled.
_EXAMPLE_MESSAGE_KEYS = (
    "createSurface",
    "updateComponents",
    "updateDataModel",
    "deleteSurface",
    "callFunction",
    "callRendererFunction",
)

_EVENT_RULE_V1_0 = (
    "8. Action events: represent server-side actions using the Event helper,"
    " `Event(name, context?, userMessage=...)`:\n"
    '   Event("save_deal", {rep: $/form/rep})\n'
    '   Event("reply", userMessage="Replying now")\n'
    '   Event("save_deal", {rep: $/form/rep}, userMessage=$/form/summary)\n'
    "   The context map is optional. Pass `userMessage=` as a keyword"
    " argument (a string, `$path` binding, or function call) to set the"
    " message shown on the user's behalf when the event fires."
)

_EVENT_RULE_PRE_V1_0 = (
    "8. Action events: represent server-side actions using the Event helper:\n"
    '   Event("save_deal", {rep: $/form/rep})'
)

_EXPRESS_RULES_PREFIX = r'''# A2UI Express DSL Output Contract

When your response includes a user interface, output it using A2UI Express. You may include conversational text around A2UI Express blocks, or reply in plain text when no user interface is needed.

IMPORTANT: You MUST always surround the entire A2UI Express block with the literal sentinel tags `<a2ui>` and `</a2ui>` (always include both the opening and closing tags; do NOT wrap the tags in backticks or replace the opening tag with a markdown code fence such as ```a2ui).

The host compiler will compile your A2UI Express output into the correct JSON envelopes automatically.

## Grammar Rules

1. Component constructors can be assigned to variables or nested inline inside parent component arguments:
   header = ComponentA(prop1="val1")
   root = ComponentB([header, ComponentC("Click", action=Event("submit"))])

   Keyword arguments (`param=value`) and positional arguments with `_` placeholders are supported. Use `_` (or keyword arguments on component/function calls) to skip optional positional arguments; never pass `null` as a placeholder.

   Variable names MUST start with a letter or underscore, and only contain letters, digits, and underscores.

2. The interface tree must have a single entry point assigned to the reserved variable 'root'.

3. Primitives:
   - Strings: Quoted with `"` or `"""`. Support for `\n`, `\t`, `\\`, and `\"` escapes.
     Raw Strings: Prefaced by `r` (e.g., `r"..."` or `r"""..."""`), with no escape processing.
     For code or long multi-line text, write a raw triple-quoted string inline as the argument. Nothing inside it is escaped, and it must never contain `"""` or end with `"` (use a standard `"""..."""` string with `\"` and `\\` escapes instead):
     snippet = ComponentA(r"""if (ok) {
       log("saved\n");
     }""")
   - Numbers: write as integers or decimals, e.g., 42
   - Booleans: write true or false
   - Null values: write null
   - Dates & Times: Values for date-time inputs (e.g. in DateTimeInput) must strictly use RFC 3339 format with a timezone offset (e.g. "2026-03-14T00:00:00Z").

4. Lists: represent as arrays, e.g., [child1, child2].

5. Maps: represent as key-value blocks, e.g., {title: "Overview", child: contentCol}. Map keys are always literal strings (dynamic variable resolution is not supported for keys).

6. Data bindings: prefix absolute paths in the data model with '$', e.g., $/user/firstName.
   Prefix relative list scopes with '$', e.g., $firstName.
   A lone '$' represents an empty relative path which resolves to the root of the current context (e.g. inside a template, representing the entire item itself).

7. Logic and validation: prefix client check rules with '?', e.g., ?required or ?regex("^[0-9]{5}$"). To specify a custom error message for validation failures, append it as an extra string argument, e.g. ?regex("^[0-9]{5}$", "Postal code must be 5 digits"). Use `_` to skip optional positional arguments before the message (never pass `null`).'''

_EXPRESS_RULES_SUFFIX = r"""9. Nested functions: call client functions directly using catalog signatures, for example myFunction("value").

10. Data model population: Assign a value directly to an absolute data path (e.g. $/path/to/key = "value") to populate or initialize values inside the shared dataModel. The value can be a primitive, array, or map.

11. Dynamic list templates: If a component expects a template child list, represent it using the _template helper:
    _template($/path/to/list, itemTemplate)
    And define the template component variable on another line, utilizing relative path references prefixed with $:
    itemTemplate = Image($url)

12. To delete a user interface surface, output the standalone `deleteSurface(surfaceId)` command (no variable assignment):
    deleteSurface("dashboard-surface-1")

13. Static properties: Arguments annotated with '(static)' in the signatures below MUST be defined as literal values or arrays inline. You CANNOT use a dynamic data binding path (prefixed by $) for these arguments.

14. Required actions: Parameters named 'action' (or annotated in component signatures) are strictly required. You must pass a valid Event (e.g. Event("click")) or function call. If no specific action is described in the user request, you must provide a dummy click event like Event("click") instead of passing null or omitting the parameter.

15. Surface targeting: Output `surface(surfaceId)` to target a surface. A scope that defines `root` creates a new surface; to update an existing surface (including `root`), pass `update=true`:
    surface("dashboard-surface-1")
    root = ComponentA(...)
    # Update an existing surface:
    surface("dashboard-surface-1", update=true)
    root = ..."""

_CREATE_SURFACE_RULE = (
    "Surface targeting: Output `surface(surfaceId)` to target a surface."
    " A scope that defines `root` creates a new surface:\n"
    'surface("dashboard-surface-1")\n'
    "root = ComponentA(...)"
)

_UPDATE_SURFACE_RULE = (
    "Surface targeting: Output `surface(surfaceId, update=true)` to update an"
    " existing surface (including `root`), or `surface(surfaceId)` when"
    " updating components without defining `root`:\n"
    'surface("dashboard-surface-1", update=true)'
)

_DATA_SURFACE_RULE = (
    "Surface targeting: Output `surface(surfaceId)` to specify or target a"
    " user interface surface:\n"
    'surface("dashboard-surface-1")'
)

EXPRESS_RULES = (
    f"{_EXPRESS_RULES_PREFIX}\n\n{_EVENT_RULE_V1_0}\n\n{_EXPRESS_RULES_SUFFIX}"
).replace("\r\n", "\n")

_EXPRESS_RULES_PRE_V1_0 = (
    f"{_EXPRESS_RULES_PREFIX}\n\n{_EVENT_RULE_PRE_V1_0}\n\n{_EXPRESS_RULES_SUFFIX}"
).replace("\r\n", "\n")

# Rule 15's example line. `generate_base_rules` replaces its placeholder name
# with a component the active catalogs define.
_ROOT_EXAMPLE_LINE = "root = ComponentA(...)"


def _example_root_component(catalogs: Sequence[CatalogApi]) -> str | None:
    """Picks the component that rule 15's `root = ...(...)` example names.

    The name is read from the catalogs, so the example never shows a component
    the model can't use. It is the first component that holds a single child
    reference, as a container such as a card does, or else the first
    component.

    Args:
        catalogs: The active catalogs, in order.

    Returns:
        The component name, or None if the catalogs define no component.
    """
    for catalog in catalogs:
        for name in catalog.components:
            spec = catalog.component_ref_map.get(name)
            if spec is not None and spec.single_refs:
                return name
    for catalog in catalogs:
        for name in catalog.components:
            return name
    return None


def _multi_catalog_rules(helpers: Mapping[str, CatalogSchemaHelper]) -> str:
    """Builds the rules that explain how to use several catalogs.

    The rules are written from the catalog IDs and the names each catalog
    defines, so they hold for any catalogs.

    Args:
        helpers: The schema helpers keyed by catalog ID, in catalog order.

    Returns:
        The rules, as a markdown section.
    """
    catalog_ids = list(helpers)
    example_id = catalog_ids[-1]
    listing = "\n".join(f"- `{cat_id}`" for cat_id in catalog_ids)
    rules = [
        "## Multiple Catalogs",
        "",
        (
            "Several component catalogs are active. Each is identified by its"
            " catalog ID, and the signatures below are grouped by catalog:"
        ),
        listing,
        "",
        (
            "16. A surface has no catalog of its own: do not name a catalog on a"
            " `surface` line. Each component and function call, including checks,"
            " actions, nested function calls and inline child components, is"
            " found by its name in whichever catalog defines it."
        ),
        "",
        (
            "17. When several catalogs define the same component or function"
            " name, you MUST say which one you mean: add a `catalogId` keyword"
            " argument to the component or function call, or a `{catalogId: ...}`"
            " argument to a check. Do not add `catalogId` to any other name:"
        ),
        f'    widget = ComponentName(..., catalogId="{example_id}")',
        f'    action = functionName(..., catalogId="{example_id}")',
        f'    ?checkName(..., {{catalogId: "{example_id}"}})',
    ]
    shared = []
    kinds: tuple[tuple[Literal["component", "function"], str], ...] = (
        ("component", "Component"),
        ("function", "Function"),
    )
    for kind, label in kinds:
        names = {
            name
            for helper in helpers.values()
            for name in (helper.components if kind == "component" else helper.functions)
        }
        for name in sorted(names):
            defining = catalogs_defining(helpers, kind, name)
            if len(defining) > 1:
                ids = ", ".join(f"`{cat_id}`" for cat_id in defining)
                shared.append(f"- {label} `{name}`: {ids}")
    if shared:
        rules.extend([
            "",
            "These names are defined in several catalogs and need a `catalogId`:",
            *shared,
        ])
    return "\n".join(rules)


def _is_object_or_ref_schema(sub: Any) -> bool:
    """Returns whether `sub` is a schema declaring an object, `$ref`, or combinator."""
    if not isinstance(sub, dict):
        return False
    return (
        "$ref" in sub
        or sub.get("type") == "object"
        or isinstance(sub.get("properties"), dict)
        or any(k in sub for k in ("allOf", "oneOf", "anyOf"))
    )


def _is_direct_binding_prop_schema(
    prop_schema: dict[str, Any], path_key: str = "@path"
) -> bool:
    """Returns whether `prop_schema` directly declares a dynamic or data-binding shape."""
    ref = prop_schema.get("$ref")
    if isinstance(ref, str) and (
        "DataBinding" in ref or "Dynamic" in ref or "ChildList" in ref
    ):
        return True
    if prop_schema.get("type") not in (None, "object"):
        return False
    props = prop_schema.get("properties")
    reqs = prop_schema.get("required")
    if not isinstance(props, dict) or not isinstance(reqs, list):
        return False
    keys = set(props)
    if keys == {path_key} and path_key in reqs:
        return True
    return keys == {"componentId", "path"} and {"componentId", "path"} <= set(reqs)


def _schema_allows_databinding(
    prop_schema: Any,
    path_key: str = "@path",
    visited: set[int] | None = None,
) -> bool:
    """Helper to check if a JSON schema allows data binding (DynamicString/DataBinding, etc)."""
    if not isinstance(prop_schema, dict):
        return False
    if visited is None:
        visited = set()
    obj_id = id(prop_schema)
    if obj_id in visited:
        return False
    visited.add(obj_id)
    if _is_direct_binding_prop_schema(prop_schema, path_key):
        return True
    return any(
        _schema_allows_databinding(sub, path_key, visited)
        for sub in combinator_subschemas(prop_schema)
    )


def _get_schema_enum(
    prop_schema: Any, visited: set[int] | None = None
) -> list[str] | None:
    """Helper to recursively find enum definitions inside a JSON schema."""
    if not isinstance(prop_schema, dict):
        return None
    if visited is None:
        visited = set()
    obj_id = id(prop_schema)
    if obj_id in visited:
        return None
    visited.add(obj_id)
    if isinstance(prop_schema.get("enum"), list):
        return [str(x) for x in prop_schema["enum"]]
    for sub in combinator_subschemas(prop_schema):
        enum_val = _get_schema_enum(sub, visited)
        if enum_val:
            return enum_val
    return None


def _has_wire_envelope_properties(
    s: dict[str, Any], path_key: str = "@path", call_key: str = "@call"
) -> bool:
    """Returns whether `s['properties']` has the shape of a protocol wire envelope."""
    props = s.get("properties")
    reqs = s.get("required")
    if not isinstance(props, dict) or not isinstance(reqs, list):
        return False
    keys = set(props)
    req_set = set(reqs)
    if keys == {path_key} and path_key in req_set:
        return True
    if keys == {"componentId", "path"} and {"componentId", "path"} <= req_set:
        return True
    if call_key == "@call":
        if "@call" in keys and "@call" in req_set:
            return True
    elif "call" in keys and bool(keys & {"args", "returnType"}) and "call" in req_set:
        return True
    if keys in ({"event"}, {"functionCall"}):
        key = next(iter(keys))
        return key in req_set and _is_object_or_ref_schema(props[key])
    return False


def _is_protocol_wire_envelope(
    s: dict[str, Any],
    path_key: str = "@path",
    call_key: str = "@call",
    visited: set[int] | None = None,
) -> bool:
    """Returns whether an object schema is an A2UI protocol wire envelope."""
    if not isinstance(s, dict):
        return False
    if common_def_name(s.get("$ref")) is not None:
        return True
    if visited is None:
        visited = set()
    obj_id = id(s)
    if obj_id in visited:
        return False
    visited.add(obj_id)
    all_of = s.get("allOf")
    if isinstance(all_of, list) and any(
        isinstance(sub, dict)
        and _is_protocol_wire_envelope(sub, path_key, call_key, visited)
        for sub in all_of
    ):
        return True
    return _has_wire_envelope_properties(s, path_key, call_key)


def _merge_all_of_properties(
    s: dict[str, Any],
    visited: set[int],
    path_key: str = "@path",
    call_key: str = "@call",
) -> dict[str, Any] | None:
    """Merges object properties across an `allOf` schema and its own `properties`."""
    all_of = s.get("allOf")
    if not isinstance(all_of, list):
        return None
    merged_props: dict[str, Any] = {}
    for sub in all_of:
        sub_props = _resolve_object_properties(sub, path_key, call_key, visited)
        if sub_props:
            merged_props.update(sub_props)
    own_props = s.get("properties")
    if isinstance(own_props, dict):
        merged_props.update(own_props)
    return merged_props if merged_props else None


def _resolve_object_properties(
    schema: Any,
    path_key: str = "@path",
    call_key: str = "@call",
    visited: set[int] | None = None,
) -> dict[str, Any] | None:
    """Resolves the property map of an object schema, including combinators."""
    if not isinstance(schema, dict):
        return None
    if visited is None:
        visited = set()
    obj_id = id(schema)
    if obj_id in visited:
        return None
    visited.add(obj_id)
    try:
        if _is_protocol_wire_envelope(schema, path_key, call_key):
            return None
        merged = _merge_all_of_properties(schema, visited, path_key, call_key)
        if merged is not None:
            return merged
        props = schema.get("properties")
        if schema.get("type") in ("object", None) and isinstance(props, dict) and props:
            return props
        for sub in combinator_subschemas(schema, ("oneOf", "anyOf")):
            resolved = _resolve_object_properties(sub, path_key, call_key, visited)
            if resolved:
                return resolved
        return None
    finally:
        visited.remove(obj_id)


def _direct_structured_property(
    schema: dict[str, Any],
    path_key: str = "@path",
    call_key: str = "@call",
) -> tuple[Literal["object", "array"], dict[str, Any]] | None:
    """Resolves a direct object or array-of-objects structured property."""
    props = schema.get("properties")
    if schema.get("type") in ("object", None) and isinstance(props, dict) and props:
        return ("object", props)
    if schema.get("type") == "array" and isinstance(schema.get("items"), dict):
        item_props = _resolve_object_properties(schema["items"], path_key, call_key)
        if item_props:
            return ("array", item_props)
    return None


def _resolve_structured_property(
    schema: Any,
    path_key: str = "@path",
    call_key: str = "@call",
    visited: set[int] | None = None,
) -> tuple[Literal["object", "array"], dict[str, Any]] | None:
    """Resolves whether a property schema represents a map or list of maps."""
    if not isinstance(schema, dict):
        return None
    if visited is None:
        visited = set()
    obj_id = id(schema)
    if obj_id in visited or _is_protocol_wire_envelope(schema, path_key, call_key):
        return None
    if isinstance(schema.get("allOf"), list):
        obj_props = _resolve_object_properties(schema, path_key, call_key)
        if obj_props:
            return ("object", obj_props)
    visited.add(obj_id)
    try:
        direct = _direct_structured_property(schema, path_key, call_key)
        if direct is not None:
            return direct
        for sub in combinator_subschemas(schema):
            resolved = _resolve_structured_property(sub, path_key, call_key, visited)
            if resolved:
                return resolved
        return None
    finally:
        visited.remove(obj_id)


def _format_component_arg_label(
    prop_name: str,
    is_required: bool,
    p_schema: dict[str, Any] | None,
    path_key: str = "@path",
) -> str:
    """Formats one component signature argument with optionality and static/ID suffix."""
    arg_label = f"{prop_name}{'' if is_required else '?'}"
    ref = p_schema.get("$ref") if isinstance(p_schema, dict) else None
    if isinstance(ref, str) and "ComponentId" in ref:
        return f"{arg_label} (component ID)"
    if not _schema_allows_databinding(p_schema, path_key):
        return f"{arg_label} (static)"
    return arg_label


def _format_sub_key_lines(properties: Mapping[str, Any]) -> str:
    """Formats nested map keys and their descriptions as bullet lines."""
    lines: list[str] = []
    for sub_k, sub_v in properties.items():
        desc = sub_v.get("description", "") if isinstance(sub_v, Mapping) else ""
        desc_suffix = f" - {desc}" if desc else ""
        lines.append(f"    * {sub_k}{desc_suffix}")
    return "\n".join(lines)


def _append_structured_keys(
    prop_name: str,
    detail: str | None,
    structured: tuple[Literal["object", "array"], dict[str, Any]],
) -> str:
    """Appends nested map or list-of-maps key descriptions to a property detail line."""
    kind, sub_props = structured
    sub_keys = _format_sub_key_lines(sub_props)
    if kind == "object":
        return (
            f"{detail}\n    Map keys:\n{sub_keys}"
            if detail
            else f"  - {prop_name}: Map with keys:\n{sub_keys}"
        )
    return (
        f"{detail}\n    List of maps keys:\n{sub_keys}"
        if detail
        else f"  - {prop_name}: List of maps with keys:\n{sub_keys}"
    )


def _format_component_property_detail(
    prop_name: str,
    p_schema: dict[str, Any] | None,
    path_key: str = "@path",
    call_key: str = "@call",
) -> str | None:
    """Formats the bullet detail line (and nested map keys) for a component property."""
    if not isinstance(p_schema, dict):
        return None
    p_desc = p_schema.get("description")
    enum_vals = _get_schema_enum(p_schema)
    line_parts: list[str] = []
    if p_desc:
        line_parts.append(str(p_desc))
    if enum_vals:
        enum_vals_str = ", ".join(f"'{v}'" for v in enum_vals)
        line_parts.append(f"Must be one of: {enum_vals_str}")
    detail = f"  - {prop_name}: {' '.join(line_parts)}" if line_parts else None

    if not enum_vals:
        structured = _resolve_structured_property(p_schema, path_key, call_key)
        if structured is not None:
            return _append_structured_keys(prop_name, detail, structured)
    return detail


_COMMON_PROPERTIES_INTRO = (
    "Properties shared across components (listed in component signatures"
    " below when supported; component-specific notes override these):"
)

_ComponentSignatureEntry = tuple[
    str, str | None, list[str], list[tuple[str, str]], frozenset[str]
]


def _common_component_property_details(
    comp_entries: Sequence[_ComponentSignatureEntry],
) -> dict[str, str]:
    """Returns property details shared by a strict majority of components.

    When a catalog has at least two components, any `(prop_name, detail)` pair
    emitted by strictly more than half of the components is promoted to the
    Common Component Properties section, unless another component declares
    `prop_name` without a detail (which would otherwise falsely inherit the
    common note). Because each component emits at most one detail per property
    name, at most one detail can reach strict majority for any property name.
    """
    total = len(comp_entries)
    if total < 2:
        return {}
    counts: dict[tuple[str, str], int] = {}
    undocumented_props: set[str] = set()
    for _, _, _, prop_details, undocumented in comp_entries:
        undocumented_props.update(undocumented)
        for prop_name, detail in prop_details:
            key = (prop_name, detail)
            counts[key] = counts.get(key, 0) + 1
    return {
        prop_name: detail
        for (prop_name, detail), count in sorted(counts.items())
        if count * 2 > total and prop_name not in undocumented_props
    }


def _renderer_call_rule(callable_fns: Sequence[str]) -> str:
    """Formats the Express grammar rule for standalone renderer function calls."""
    formatted = ", ".join(f"`{name}`" for name in callable_fns)
    return (
        "To have the renderer run a function right away, output the call as a"
        " standalone command (no variable assignment):\n"
        f"{callable_fns[0]}(...)\n"
        f"Only these functions can be called this way: {formatted}."
    )


def _strip_rule_prefix(rule: str) -> str:
    match = re.match(r"^(\d+\. )", rule)
    if not match:
        return rule
    prefix_len = len(match.group(1))
    return re.sub(rf"\n {{{prefix_len}}}", "\n", rule[prefix_len:])


def _renumber_rules(text: str) -> str:
    """Renumbers all numbered rule paragraphs sequentially starting from 1."""
    rule_index = 0

    def _replace(match: re.Match[str]) -> str:
        nonlocal rule_index
        rule_index += 1
        old_prefix = match.group(1)
        body = match.group(2)
        new_prefix = f"{rule_index}. "
        if len(old_prefix) != len(new_prefix):
            body = re.sub(
                rf"\n {{{len(old_prefix)}}}",
                "\n" + (" " * len(new_prefix)),
                body,
            )
        return f"{new_prefix}{body}"

    return re.sub(
        r"(?<=\n\n)(\d+\. )([^\n]*(?:\n(?!\n)[^\n]*)*)",
        _replace,
        text,
    )


@dataclass(frozen=True, slots=True)
class _ExpressCatalogFeatures:
    """Grammar features actually referenced by the active inference catalogs."""

    has_data_bindings: bool
    has_checks: bool
    has_actions: bool
    has_functions: bool
    has_templates: bool


_DATA_BINDING_COMMON_DEFS = frozenset({
    "AccessibilityAttributes",
    "Action",
    "CheckRule",
    "Checkable",
    "ChildList",
    "DataBinding",
    "DynamicChildList",
    "FunctionCall",
    "LogicExpression",
})


def _scan_property_schema_features(
    schema: Any,
    *,
    path_key: str,
    call_key: str,
    visited: set[int],
    found: dict[str, bool],
) -> None:
    """Recursively detects Express grammar features used within a property schema."""
    if not isinstance(schema, dict):
        return
    obj_id = id(schema)
    if obj_id in visited:
        return
    visited.add(obj_id)

    def_name = common_def_name(schema.get("$ref"))
    if def_name is not None:
        if def_name in _DATA_BINDING_COMMON_DEFS or def_name.startswith("Dynamic"):
            found["data_bindings"] = True
        if def_name in ("ChildList", "DynamicChildList"):
            found["templates"] = True
        if def_name == "Action":
            found["actions"] = True
        if def_name in ("CheckRule", "Checkable"):
            found["checks"] = True

    props = schema.get("properties")
    reqs = schema.get("required")
    if isinstance(props, dict) and isinstance(reqs, list):
        keys = set(props)
        req_set = set(reqs)
        if keys == {path_key} and path_key in req_set:
            found["data_bindings"] = True
        if keys == {"componentId", "path"} and {"componentId", "path"} <= req_set:
            found["data_bindings"] = True
            found["templates"] = True
        if keys in ({"event"}, {"functionCall"}):
            key = next(iter(keys))
            if key in req_set and _is_object_or_ref_schema(props[key]):
                found["actions"] = True
                found["data_bindings"] = True
        if {"condition", "message"} <= keys and {"condition", "message"} <= req_set:
            found["checks"] = True
            found["data_bindings"] = True
        if call_key in req_set and keys <= {
            call_key,
            "args",
            "catalogId",
            "returnType",
        }:
            found["data_bindings"] = True

    for sub in combinator_subschemas(schema):
        _scan_property_schema_features(
            sub, path_key=path_key, call_key=call_key, visited=visited, found=found
        )
    if isinstance(props, dict):
        for sub in props.values():
            _scan_property_schema_features(
                sub, path_key=path_key, call_key=call_key, visited=visited, found=found
            )
    items = schema.get("items")
    if isinstance(items, dict):
        _scan_property_schema_features(
            items, path_key=path_key, call_key=call_key, visited=visited, found=found
        )
    elif isinstance(items, list):
        for sub in items:
            _scan_property_schema_features(
                sub, path_key=path_key, call_key=call_key, visited=visited, found=found
            )
    addl = schema.get("additionalProperties")
    if isinstance(addl, dict):
        _scan_property_schema_features(
            addl, path_key=path_key, call_key=call_key, visited=visited, found=found
        )


def _function_return_type(func_schema: Mapping[str, Any]) -> str | None:
    """Returns the declared return type of a catalog function schema, if any."""
    rt = func_schema.get("returnType")
    if isinstance(rt, str):
        return rt
    props = func_schema.get("properties")
    if isinstance(props, Mapping):
        rt_prop = props.get("returnType")
        if isinstance(rt_prop, Mapping):
            rt_const = rt_prop.get("const")
            if isinstance(rt_const, str):
                return rt_const
    return None


def _detect_catalog_features(
    helpers: Mapping[str, CatalogSchemaHelper],
) -> _ExpressCatalogFeatures:
    """Derives which optional Express grammar rules the active catalogs can actually use."""
    found = {
        "data_bindings": False,
        "checks": False,
        "actions": False,
        "functions": False,
        "templates": False,
    }
    for helper in helpers.values():
        if helper.functions:
            found["functions"] = True
            for func_schema in helper.functions.values():
                if isinstance(func_schema, dict):
                    if _function_return_type(func_schema) in (
                        "validationResult",
                        "boolean",
                    ):
                        found["checks"] = True
                    args_schema = func_schema.get("properties", {}).get("args")
                    if isinstance(args_schema, dict):
                        _scan_property_schema_features(
                            args_schema,
                            path_key=helper.path_key,
                            call_key=helper.call_key,
                            visited=set(),
                            found=found,
                        )
        for comp_name in helper.component_properties:
            if helper.is_checkable(comp_name):
                found["checks"] = True
                found["data_bindings"] = True
            for prop_name in helper.get_component_properties(comp_name):
                p_schema = helper.get_property_schema(comp_name, prop_name)
                _scan_property_schema_features(
                    p_schema,
                    path_key=helper.path_key,
                    call_key=helper.call_key,
                    visited=set(),
                    found=found,
                )
    return _ExpressCatalogFeatures(
        has_data_bindings=found["data_bindings"],
        has_checks=found["checks"],
        has_actions=found["actions"],
        has_functions=found["functions"],
        has_templates=found["templates"],
    )


def _filter_express_rules(
    allowed_messages: Sequence[str] | None,
    callable_fns: Sequence[str] = (),
    *,
    rules_source: str = EXPRESS_RULES,
    features: _ExpressCatalogFeatures | None = None,
    has_system_functions: bool = False,
) -> str:
    """Filters Express rules to only the rules for allowed message types and active catalog features."""
    rules_source = rules_source.replace("\r\n", "\n")
    if allowed_messages is None:
        creates = updates = components = data = delete = call_renderer = True
    else:
        allowed = set(allowed_messages)
        creates = "createSurface" in allowed or "CreateSurfaceMessage" in allowed
        updates = "updateComponents" in allowed or "UpdateComponentsMessage" in allowed
        components = creates or updates
        data = "updateDataModel" in allowed or "UpdateDataModelMessage" in allowed
        delete = "deleteSurface" in allowed or "DeleteSurfaceMessage" in allowed
        call_renderer = (
            "callRendererFunction" in allowed
            or "CallRendererFunctionMessage" in allowed
        )

    include_bindings = features is None or features.has_data_bindings
    include_checks = features is None or features.has_checks
    include_actions = features is None or features.has_actions
    include_templates = features is None or features.has_templates
    include_functions = (
        features is None
        or features.has_functions
        or (features.has_templates and has_system_functions)
    )

    contract, _, rules_block = rules_source.partition("## Grammar Rules\n\n")
    raw_rules = re.split(r"\n\n(?=\d+\. )", rules_block.strip())
    rule_bodies = [_strip_rule_prefix(r) for r in raw_rules]
    # rule_bodies indices (0-based, matching rules 1..15):
    # 0: components, 1: root, 2..4: primitives/lists/maps, 5: data bindings,
    # 6: checks, 7: actions/Event, 8: nested functions, 9: dataModel,
    # 10: template, 11: deleteSurface, 12: static props, 13: required actions,
    # 14: surface
    selected: list[str] = []
    if components:
        selected.append(rule_bodies[0])
    if creates:
        selected.append(rule_bodies[1])
    selected.extend(rule_bodies[2:5])
    if include_bindings:
        selected.append(rule_bodies[5])
    if components and include_checks:
        selected.append(rule_bodies[6])
    if components and include_actions:
        selected.append(rule_bodies[7])
    if components and include_functions:
        selected.append(rule_bodies[8])
    if data:
        selected.append(rule_bodies[9])
    if components and include_templates:
        selected.append(rule_bodies[10])
    if delete:
        selected.append(rule_bodies[11])
    if call_renderer and callable_fns:
        selected.append(_renderer_call_rule(callable_fns))
    if components:
        selected.append(rule_bodies[12])
        if include_actions:
            selected.append(rule_bodies[13])
    if creates and updates:
        selected.append(rule_bodies[14])
    elif creates:
        selected.append(_CREATE_SURFACE_RULE)
    elif updates:
        selected.append(_UPDATE_SURFACE_RULE)
    elif data:
        selected.append(_DATA_SURFACE_RULE)

    out = [f"{contract}## Grammar Rules"]
    for idx, body in enumerate(selected, start=1):
        prefix = f"{idx}. "
        indented = re.sub(r"\n(?!\n)", "\n" + (" " * len(prefix)), body)
        out.append(f"{prefix}{indented}")
    return "\n\n".join(out)


class ExpressPromptGenerator(PromptGenerator):
    """Generates system prompt contracts guiding models to produce A2UI Express.

    Compiles component catalog structures and logic helper catalogs into standard
    positional signatures, reducing prompt token utilization.
    """

    def __init__(
        self,
        catalogs: Sequence[CatalogApi],
        examples: Sequence[Sequence[AgentToRendererMessage]] | None = None,
        allowed_messages: Sequence[str] | None = None,
        *,
        version: str | None = None,
    ):
        from .decompiler import ExpressDecompiler
        from a2ui.inference_formats._shared import (
            catalogs_protocol_version,
            check_mixed_catalogs,
        )

        checked = check_mixed_catalogs(catalogs)
        self._catalogs = list(checked)
        self._examples = [list(t) for t in examples] if examples is not None else None
        self._allowed_messages = (
            list(allowed_messages) if allowed_messages is not None else None
        )
        self._version = version or catalogs_protocol_version(checked)
        self._helpers = build_catalog_helpers(self._catalogs, self._version)
        self._decompiler = ExpressDecompiler(self._catalogs, version=self._version)

    @property
    def catalogs(self) -> list[CatalogApi]:
        """A copy of the catalogs configured on this prompt generator."""
        return list(self._catalogs)

    @property
    def helpers(self) -> dict[str, CatalogSchemaHelper]:
        """Schema helpers for the format's catalogs, keyed by catalog ID."""
        return self._helpers

    def generate_base_rules(self, allowed_messages: Sequence[str] | None = None) -> str:
        """Returns the core syntax contract and grammar rules for A2UI Express."""
        effective_allowed = (
            allowed_messages if allowed_messages is not None else self._allowed_messages
        )
        callable_fns = (
            agent_callable_functions(self.catalogs)
            if is_at_least_version(self._version, ProtocolVersion.V1_0)
            else []
        )
        source_rules = (
            EXPRESS_RULES
            if is_at_least_version(self._version, ProtocolVersion.V1_0)
            else _EXPRESS_RULES_PRE_V1_0
        ).replace("\r\n", "\n")
        features = _detect_catalog_features(self.helpers)
        has_system_functions = any(
            bool(h.system_functions) for h in self.helpers.values()
        )
        all_features_active = (
            features.has_data_bindings
            and features.has_checks
            and features.has_actions
            and features.has_functions
            and features.has_templates
        )
        base = (
            source_rules
            if effective_allowed is None and not callable_fns and all_features_active
            else _filter_express_rules(
                effective_allowed,
                callable_fns,
                rules_source=source_rules,
                features=features,
                has_system_functions=has_system_functions,
            )
        )
        root_component = _example_root_component(self.catalogs)
        if root_component is not None:
            base = base.replace(_ROOT_EXAMPLE_LINE, f"root = {root_component}(...)")
        allowed_set = set(effective_allowed) if effective_allowed is not None else None

        def allows(*messages: str) -> bool:
            return allowed_set is None or any(m in allowed_set for m in messages)

        component_messages = (
            "createSurface",
            "CreateSurfaceMessage",
            "updateComponents",
            "UpdateComponentsMessage",
        )
        data_messages = ("updateDataModel", "UpdateDataModelMessage")
        prompt = base
        non_empty_helpers = {
            cid: h
            for cid, h in self.helpers.items()
            if h.component_properties or h.function_properties
        }
        if len(non_empty_helpers) > 1 and allows(*component_messages, *data_messages):
            prompt = _renumber_rules(
                f"{base}\n\n{_multi_catalog_rules(non_empty_helpers)}"
            )
        sections = [prompt]
        if allows(*component_messages) and features.has_templates:
            system_functions = self._generate_system_function_signatures()
            if system_functions:
                sections.append(system_functions)
        return "\n\n".join(sections)

    def _generate_system_function_signatures(self) -> str:
        """Lists the system functions of the target version, such as `@index`.

        System functions are defined by the protocol rather than a catalog, so
        they are listed once, in the same signature format as catalog
        functions, and only for a version that defines them.

        Returns:
            The section, or an empty string if the version defines none.
        """
        h = next(iter(self.helpers.values()), None)
        if h is None or not h.system_functions:
            return ""
        sigs = self._format_function_signatures(h, sorted(h.system_functions))
        return (
            "## System Functions\n\nThese functions are defined by the A2UI"
            " protocol, not by a catalog. Call them by their `@` name, like any"
            " function, and never add a `catalogId` to them:\n"
            f"{sigs}"
        )

    def generate_catalog_instructions(
        self,
        include_schema: bool = True,
        catalog: Any | None = None,
    ) -> str:
        """Assembles positional signatures and instructions for one or all catalogs."""
        if not include_schema:
            return ""
        if catalog is not None:
            return self._catalog_description(include_schema=True, catalog=catalog)
        active_catalogs = self.catalogs
        if len(active_catalogs) <= 1:
            return self._catalog_description(include_schema=True)
        sections = []
        for cat in active_catalogs:
            desc = self._catalog_description(include_schema=True, catalog=cat)
            if desc:
                sections.append(f"# Catalog `{cat.catalog_id}`\n\n{desc}")
        return "\n\n".join(sections)

    def generate_examples(
        self, catalog: Any | None = None, validate: bool = False
    ) -> str:
        """Formats few-shot Express DSL examples."""
        if not self._examples:
            return ""
        active_catalogs = list(self.catalogs)
        if catalog is not None:
            active_catalogs = [
                catalog,
                *(c for c in active_catalogs if c is not catalog),
            ]
        from a2ui.inference_formats._shared import to_message_dicts
        from a2ui.utils import validate_payload

        blocks = []
        for turn in self._examples:
            if validate:
                validate_payload(active_catalogs, to_message_dicts(turn))
            dsl = self.decompile(turn)
            blocks.append(self.wrap_decompiled_blocks([dsl]))
        return "\n\n".join(blocks)

    def _build_component_signatures(
        self,
        helper: CatalogSchemaHelper | None = None,
    ) -> tuple[list[str], str]:
        """Compiles component definitions into common property details and signatures.

        Returns:
            A `(common_details, signatures)` tuple where `common_details` holds
            alphabetically sorted shared property bullet blocks and `signatures`
            holds the plain-text multi-line list of component signatures.
        """
        h = helper or next(iter(self.helpers.values()), None)
        if not h:
            return [], ""
        comp_entries: list[_ComponentSignatureEntry] = []
        for name in sorted(h.component_properties.keys()):
            props = h.get_component_properties(name)
            reqs = h.get_component_required(name)
            comp_desc = h.get_component_description(name)

            ordered_args: list[str] = []
            prop_details: list[tuple[str, str]] = []
            undocumented: set[str] = set()
            for p in props:
                p_schema = h.get_property_schema(name, p)
                ordered_args.append(
                    _format_component_arg_label(
                        p, p in reqs, p_schema, path_key=h.path_key
                    )
                )
                detail = _format_component_property_detail(
                    p, p_schema, path_key=h.path_key, call_key=h.call_key
                )
                if detail:
                    prop_details.append((p, detail))
                else:
                    undocumented.add(p)
            comp_entries.append(
                (name, comp_desc, ordered_args, prop_details, frozenset(undocumented))
            )

        common_details = _common_component_property_details(comp_entries)
        signatures: list[str] = []
        for name, comp_desc, ordered_args, prop_details, _ in comp_entries:
            sig = f"• {name}({', '.join(ordered_args)})"
            if comp_desc:
                desc_indented = comp_desc.replace("\n", "\n    ")
                sig += f"\n  - Description: {desc_indented}"
            kept_details = [
                detail for p, detail in prop_details if common_details.get(p) != detail
            ]
            if kept_details:
                sig += "\n" + "\n".join(kept_details)
            signatures.append(sig)
        return list(common_details.values()), "\n".join(signatures)

    def _generate_function_signatures(
        self, helper: CatalogSchemaHelper | None = None
    ) -> str:
        """Compiles function definitions into clean signatures.

        Returns:
            A plain-text multi-line list of function signatures.
        """
        h = helper or next(iter(self.helpers.values()), None)
        if not h:
            return ""
        return self._format_function_signatures(h, sorted(h.function_properties))

    @staticmethod
    def _format_function_signatures(
        h: CatalogSchemaHelper, names: Sequence[str]
    ) -> str:
        """Writes one signature, with its descriptions, for each named function."""
        signatures = []
        for name in names:
            props = h.get_function_properties(name)
            reqs = h.get_function_required(name)

            # Retrieve function-level description
            f_desc = h.get_function_description(name)

            ordered_args = []
            prop_details = []

            func_schema = h.functions.get(name) or h.system_functions.get(name, {})
            args_properties = (
                func_schema.get("properties", {}).get("args", {}).get("properties", {})
            )

            for p in props:
                is_req = p in reqs
                opt_suffix = "" if is_req else "?"
                ordered_args.append(f"{p}{opt_suffix}")

                p_schema = args_properties.get(p, {})
                p_desc = (
                    p_schema.get("description") if isinstance(p_schema, dict) else None
                )
                if p_desc:
                    prop_details.append(f"  - {p}: {p_desc}")

            sig = f"• {name}({', '.join(ordered_args)})"
            if f_desc:
                desc_indented = f_desc.replace("\n", "\n    ")
                sig += f"\n  - Description: {desc_indented}"
            if prop_details:
                sig += "\n" + "\n".join(prop_details)
            signatures.append(sig)
        return "\n".join(signatures)

    def _build_schema_prompt(self) -> str:
        return self.generate_catalog_instructions(include_schema=True)

    def _catalog_description(
        self, include_schema: bool = True, catalog: Any | None = None
    ) -> str:
        """Assembles the system prompt component catalog signatures block.

        Args:
            include_schema: Whether to include the schema description.
            catalog: Optional catalog override to render signatures for.

        Returns:
            The rendered LLM instructions string block containing positional signatures.
        """
        if not include_schema:
            return ""

        h = (
            self.helpers.get(catalog.catalog_id)
            or CatalogSchemaHelper(catalog, self._version)
            if catalog
            else next(iter(self.helpers.values()), None)
        )
        common_prop_lines, comp_sigs = self._build_component_signatures(helper=h)
        func_sigs = self._generate_function_signatures(helper=h)
        catalog_instructions = h.catalog.get("instructions", "") if h else ""

        # Translate json examples in catalog instructions into A2UI Express DSL.
        # An example in a catalog's instructions belongs to that catalog.
        if catalog_instructions and comp_sigs and h:
            instructions_catalog_id = h.catalog_model.catalog_id
            pattern = r"```json\s*\n(.*?)\n```"
            catalog_instructions = re.sub(
                pattern,
                lambda match: self._replace_json_block_in_instructions(
                    match, instructions_catalog_id
                ),
                catalog_instructions,
                flags=re.DOTALL,
            )

        sections: list[str] = []
        if common_prop_lines:
            common_lines_str = "\n".join(common_prop_lines)
            sections.append(
                "## Common Component Properties\n\n"
                f"{_COMMON_PROPERTIES_INTRO}\n"
                f"{common_lines_str}"
            )
        if comp_sigs:
            sections.append(
                "## Positional Component Signatures\n\nUse these exact positional"
                " signatures to instantiate components. Do not output property"
                f" keys:\n{comp_sigs}"
            )
        if func_sigs:
            sections.append(
                "## Positional Function Signatures\n\nUse these exact positional"
                " signatures to instantiate check rules or logic"
                f" functions:\n{func_sigs}"
            )
        if catalog_instructions and comp_sigs:
            sections.append(f"## Catalog Instructions\n\n{catalog_instructions}")
        return "\n\n".join(sections)

    def decompile(self, a2ui_payload: Sequence[AgentToRendererMessage]) -> str:
        """Decompiles structured A2UI payload messages into Express DSL."""
        return self._decompiler.decompile(a2ui_payload)

    def wrap_decompiled_blocks(self, blocks: list[str]) -> str:
        """Encloses decompiled DSL code blocks in markdown code fences and sentinel tags."""
        return self._decompiler.wrap_decompiled_blocks(blocks)

    def _decompile_example_messages(
        self, json_content: str, default_catalog_id: str | None = None
    ) -> str | None:
        """Decompiles a JSON example payload into one Express block."""
        try:
            parsed = json.loads(json_content)
            messages = [parsed] if isinstance(parsed, dict) else parsed
            if not isinstance(messages, list) or not messages:
                return None
            if not all(
                isinstance(msg, dict) and any(k in msg for k in _EXAMPLE_MESSAGE_KEYS)
                for msg in messages
            ):
                return None
            return self.decompile(
                normalize_prompt_example_messages(
                    messages,
                    version=self._version,
                    default_catalog_id=(
                        default_catalog_id or surface_catalog_id(self.catalogs)
                    ),
                )
            )
        except Exception:
            return None

    def _replace_json_block_in_instructions(
        self, match: re.Match[str], catalog_id: str
    ) -> str:
        dsl = self._decompile_example_messages(match.group(1).strip(), catalog_id)
        if dsl is None:
            return str(match.group(0))
        return f"```\n{self.wrap_decompiled_blocks([dsl])}\n```"

    def _decompile_example_json(self, json_content: str) -> str | None:
        dsl = self._decompile_example_messages(json_content)
        return None if dsl is None else self.wrap_decompiled_blocks([dsl])

    def _replace_json_block(self, match: re.Match[str]) -> str:
        res = self._decompile_example_json(match.group(1).strip())
        return res if res is not None else str(match.group(0))

    def _replace_begin_end_block(self, match: re.Match[str]) -> str:
        name = match.group(1)
        res = self._decompile_example_json(match.group(2).strip())
        if res is None:
            return str(match.group(0))
        return f"---BEGIN {name}---\n{res}\n---END {name}---"

    def transform_examples(self, raw_examples_markdown: str) -> str:
        """Transforms JSON blocks in raw markdown into Express DSL syntax."""
        triple_backticks = chr(96) * 3
        pattern = rf"{triple_backticks}json\s*\n(.*?)\n{triple_backticks}"
        result = re.sub(
            pattern,
            self._replace_json_block,
            raw_examples_markdown,
            flags=re.DOTALL,
        )
        begin_end_pattern = r"---BEGIN ([^\n]+)---\n(.*?)\n---END \1---"
        return re.sub(
            begin_end_pattern,
            self._replace_begin_end_block,
            result,
            flags=re.DOTALL,
        )
