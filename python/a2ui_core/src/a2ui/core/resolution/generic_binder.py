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

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from enum import Enum
from functools import cache, partial
import json
import math
from typing import Any, Callable, Final

from ..common import Subscription
from ..common.events import enqueue_or_run
from ..schema._dynamic_types import (
    dynamic_literal_kinds,
    is_function_call_branch,
    is_ref,
)
from ..schema.common_types_schema import get_all_dynamic_type_names
from ..schema.v1_0 import ValidationResult
from ..security.url_schema import url_context_of
from ..security.url_security_policy import (
    UrlCheckInfo,
    UrlContext,
    UrlContextAnnotation,
    is_url_context_annotation,
)
from .component_context import ComponentContext
from .validation_result_coercion import coerce_dynamic_boolean


class BehaviorType(str, Enum):
    """Runtime behavior type classification for component properties."""

    DYNAMIC = "DYNAMIC"
    ACTION = "ACTION"
    STRUCTURAL = "STRUCTURAL"
    CHECKABLE = "CHECKABLE"
    STATIC = "STATIC"
    OBJECT = "OBJECT"
    ARRAY = "ARRAY"


@dataclass(frozen=True)
class BehaviorNode:
    """Represents a classification node in the schema behavior tree.

    A DYNAMIC or STATIC node may carry the `url_context` its schema declares
    with `x-a2ui-url-context`, in which case the binder passes every resolved
    value through the surface's URL security policy.

    An OBJECT node may carry `catchall`: the behavior of the keys its
    `properties` don't name, from `additionalProperties`. It is set only when
    that behavior holds a URL, so that URLs in map values are filtered too.

    A DYNAMIC node may carry `container`: the ARRAY or OBJECT behavior from a
    union with `DataBinding` or `FunctionCall` (such as `boundEmbeds` or
    `boundImages`), so resolved containers still have their nested URLs checked.
    """

    type: BehaviorType
    shape: dict[str, BehaviorNode] | None = None
    element: BehaviorNode | None = None
    is_boolean: bool = False
    is_string: bool = False
    url_context: UrlContextAnnotation | None = None
    catchall: BehaviorNode | None = None
    container: BehaviorNode | None = None


def _coerce_dynamic_string(value: Any) -> Any:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "-Infinity" if value < 0 else "Infinity"
        if value == 0:
            return "0"
        s = str(value)
        if "e+" in s:
            mantissa, exp_str = s.split("e+")
            exp = int(exp_str)
            if exp < 21:
                sign = "-" if mantissa.startswith("-") else ""
                digits = mantissa.lstrip("-").replace(".", "")
                return f"{sign}{digits}{'0' * (exp + 1 - len(digits))}"
            return s
        if "e-" in s:
            mantissa, exp_str = s.split("e-")
            exp = int(exp_str)
            if exp <= 6:
                sign = "-" if mantissa.startswith("-") else ""
                digits = mantissa.lstrip("-").replace(".", "")
                return f"{sign}0.{'0' * (exp - 1)}{digits}"
            return f"{mantissa}e-{exp}"
        return s[:-2] if s.endswith(".0") else s
    if isinstance(value, int):
        return str(value)
    if isinstance(value, (dict, list)):
        try:
            return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
        except (TypeError, ValueError):
            return value
    return value


CHECKABLE_REF_NAMES: Final[frozenset[str]] = frozenset({"Checkable", "CheckRule"})
ACTION_REF_NAMES: Final[frozenset[str]] = frozenset({"Action"})
STRUCTURAL_REF_NAMES: Final[frozenset[str]] = frozenset({
    "ChildList",
    "ComponentId",
    "Child",
    "TemplateChildList",
})


@cache
def _dynamic_ref_names() -> frozenset[str]:
    """Returns the defs that bind to dynamic values.

    These are `DataBinding` and `FunctionCall` plus every dynamic value def
    (e.g. `DynamicString`) identified structurally in the generated
    common_types schemas.
    """
    return frozenset({"DataBinding", "FunctionCall"}) | get_all_dynamic_type_names()


def _extract_ref_name(ref: str | None) -> str:
    """Extracts target definition name from a $ref URI or pointer."""
    if not ref or not isinstance(ref, str):
        return ""
    hash_idx = ref.rfind("#")
    target = ref[hash_idx + 1 :] if hash_idx != -1 else ref
    parts = [p for p in target.split("/") if p]
    return parts[-1] if parts else ""


def _localize_branch_refs(node: Any) -> Any:
    """Rewrites the `$ref`s of a union branch as local `#/$defs/<name>` pointers.

    Catalogs may reference shared types across documents (e.g.
    `common_types.json#/$defs/DataBinding`); dynamic unions are recognized by
    local refs.
    """
    if isinstance(node, list):
        return [_localize_branch_refs(item) for item in node]
    if not isinstance(node, dict):
        return node
    return {
        k: (
            f"#/$defs/{_extract_ref_name(v)}"
            if k == "$ref" and isinstance(v, str)
            else _localize_branch_refs(v)
        )
        for k, v in node.items()
    }


def _is_dynamic_def(def_schema: Any) -> bool:
    """Returns whether a def is a dynamic value union (e.g. `DynamicDate`).

    Such a def accepts a `DataBinding`, a `FunctionCall`, and literal values.
    """
    if not isinstance(def_schema, Mapping):
        return False
    items = def_schema.get("oneOf", def_schema.get("anyOf"))
    if not isinstance(items, list):
        return False
    return dynamic_literal_kinds(_localize_branch_refs(items)) is not None


_SPECIAL_BEHAVIORS: Final[frozenset[BehaviorType]] = frozenset({
    BehaviorType.CHECKABLE,
    BehaviorType.ACTION,
    BehaviorType.STRUCTURAL,
    BehaviorType.DYNAMIC,
})

_ACCESSIBILITY_BEHAVIOR: Final[BehaviorNode] = BehaviorNode(
    BehaviorType.OBJECT,
    shape={
        "label": BehaviorNode(BehaviorType.DYNAMIC, is_string=True),
        "description": BehaviorNode(BehaviorType.DYNAMIC, is_string=True),
        "live": BehaviorNode(BehaviorType.STATIC),
        "hidden": BehaviorNode(BehaviorType.DYNAMIC, is_boolean=True),
    },
)
"""The behavior of the `AccessibilityAttributes` mixin."""


def _with_envelope_mixin_behaviors(
    shape: dict[str, BehaviorNode],
) -> dict[str, BehaviorNode]:
    """Adds the behaviors of the envelope mixins a component doesn't declare.

    These are `accessibility` (below v1.0, or a legacy v1.0 payload), and the
    v1.0 `@accessibility` and `@checks`, under which `MessageProcessor` stores
    a v1.0 component's accessibility attributes and check rules.

    A component that declares its own `accessibility` keeps that behavior, so
    a custom property of that name is bound as the component declares it.
    """
    result = dict(shape)
    result.setdefault("accessibility", _ACCESSIBILITY_BEHAVIOR)
    result.setdefault("@accessibility", _ACCESSIBILITY_BEHAVIOR)
    result.setdefault("@checks", BehaviorNode(BehaviorType.CHECKABLE))
    return result


# The behaviors whose values the URL security policy can filter.
_URL_BEHAVIORS: Final[frozenset[BehaviorType]] = frozenset({
    BehaviorType.DYNAMIC,
    BehaviorType.STATIC,
})


def _has_url_node(node: BehaviorNode | None) -> bool:
    """Whether a behavior tree marks any value as a URL."""
    if node is None:
        return False
    if node.type in _URL_BEHAVIORS:
        return (
            node.url_context is not None and node.url_context != "none"
        ) or _has_url_node(node.container)
    if node.type == BehaviorType.ARRAY:
        return _has_url_node(node.element)
    if node.type == BehaviorType.OBJECT:
        return any(
            _has_url_node(child) for child in (node.shape or {}).values()
        ) or _has_url_node(node.catchall)
    return False


def _merge_url_value_nodes(old: BehaviorNode, new: BehaviorNode) -> BehaviorNode:
    url_context = _stricter_url_context(new.url_context, old.url_context)
    container = (
        _merge_keeping_urls(old.container, new.container)
        if new.container is not None and old.container is not None
        else (new.container or old.container)
    )
    if new.type == BehaviorType.STATIC and old.type == BehaviorType.DYNAMIC:
        # A branch that only adds keywords such as `description` keeps the
        # property bindable.
        return replace(old, url_context=url_context, container=container)
    is_boolean = old.is_boolean or new.is_boolean
    is_string = not is_boolean and (old.is_string or new.is_string)
    return replace(
        new,
        is_boolean=is_boolean,
        is_string=is_string,
        url_context=url_context,
        container=container,
    )


def _merge_object_nodes(old: BehaviorNode, new: BehaviorNode) -> BehaviorNode:
    shape = dict(old.shape or {})
    for key, child in (new.shape or {}).items():
        shape[key] = _merge_keeping_urls(shape.get(key), child)
    catchall = (
        _merge_keeping_urls(old.catchall, new.catchall)
        if new.catchall is not None and old.catchall is not None
        else (new.catchall or old.catchall)
    )
    return replace(new, shape=shape, catchall=catchall)


def _merge_array_nodes(old: BehaviorNode, new: BehaviorNode) -> BehaviorNode:
    element = (
        _merge_keeping_urls(old.element, new.element)
        if new.element is not None
        else old.element
    )
    return replace(new, element=element)


def _merge_keeping_urls(old: BehaviorNode | None, new: BehaviorNode) -> BehaviorNode:
    """Merges two behaviors of one property: `new` wins, URL marks are kept.

    Used where `allOf` branches or union variants describe the same
    property, so that a mark in one of them is never lost.
    """
    if old is None:
        return new
    if new.type in _URL_BEHAVIORS and old.type in _URL_BEHAVIORS:
        return _merge_url_value_nodes(old, new)
    if new.type == BehaviorType.OBJECT and old.type == BehaviorType.OBJECT:
        return _merge_object_nodes(old, new)
    if new.type == BehaviorType.ARRAY and old.type == BehaviorType.ARRAY:
        return _merge_array_nodes(old, new)
    if _has_url_node(old) and not _has_url_node(new):
        return old
    return new


# How strict each URL context is, for merging marks on one property.
_URL_CONTEXT_STRICTNESS: Final[dict[str, int]] = {
    "none": 0,
    "media": 1,
    "navigation": 2,
    "embed": 3,
}


def _stricter_url_context(
    a: UrlContextAnnotation | None, b: UrlContextAnnotation | None
) -> UrlContextAnnotation | None:
    """Returns the stricter of two marks: embed > navigation > media > none."""
    if a is None or b is None:
        return a or b
    return a if _URL_CONTEXT_STRICTNESS[a] >= _URL_CONTEXT_STRICTNESS[b] else b


def _union_url_context(nodes: list[BehaviorNode]) -> UrlContextAnnotation | None:
    """Returns the strictest URL context the value branches of a union declare."""
    found: UrlContextAnnotation | None = None
    for node in nodes:
        if node.type in _URL_BEHAVIORS:
            found = _stricter_url_context(found, node.url_context)
    return found


def _url_catchall(
    schema: dict[str, Any],
    defs: Mapping[str, Any],
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode | None:
    """Returns the `additionalProperties` behavior of an object schema when it
    holds a URL, or None."""
    additional = schema.get("additionalProperties")
    if not isinstance(additional, dict):
        return None
    node = classify_schema_behavior(additional, defs, seen=seen)
    return node if _has_url_node(node) else None


def _merge_all_of_branch(
    branch: Any,
    defs: Mapping[str, Any],
    merged_shape: dict[str, BehaviorNode],
) -> BehaviorNode | None:
    """Merges one allOf branch into merged_shape and returns any special BehaviorNode."""
    if not isinstance(branch, dict):
        return None
    if _extract_ref_name(branch.get("$ref")) == "Checkable":
        merged_shape["checks"] = BehaviorNode(BehaviorType.CHECKABLE)
        merged_shape["@checks"] = BehaviorNode(BehaviorType.CHECKABLE)
        return BehaviorNode(BehaviorType.CHECKABLE)
    node = classify_schema_behavior(branch, defs)
    if node.type == BehaviorType.OBJECT and node.shape:
        merged_shape.update(node.shape)
        return None
    return node if node.type in _SPECIAL_BEHAVIORS else None


def _merge_shape_properties(
    merged_shape: dict[str, BehaviorNode],
    props: Mapping[str, Any],
    defs: Mapping[str, Any],
    seen: frozenset[str],
) -> None:
    for key, val in props.items():
        if isinstance(val, dict):
            merged_shape[key] = _merge_keeping_urls(
                merged_shape.get(key), classify_schema_behavior(val, defs, seen=seen)
            )


def _classify_all_of(
    schema: dict[str, Any],
    defs: Mapping[str, Any],
    all_of: list[Any],
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode | None:
    """Classifies an allOf combiner into a merged OBJECT or special BehaviorNode."""
    merged_shape: dict[str, BehaviorNode] = {}
    merged_catchall: BehaviorNode | None = None
    merged_non_object: BehaviorNode | None = None
    found_object = False
    for branch in all_of:
        if not isinstance(branch, dict):
            continue
        node = classify_schema_behavior(branch, defs, seen=seen)
        if node.type == BehaviorType.OBJECT and node.shape is not None:
            found_object = True
            for key, child in node.shape.items():
                merged_shape[key] = _merge_keeping_urls(merged_shape.get(key), child)
            if node.catchall is not None:
                merged_catchall = _merge_keeping_urls(merged_catchall, node.catchall)
        elif _extract_ref_name(branch.get("$ref")) == "Checkable":
            merged_shape["checks"] = BehaviorNode(BehaviorType.CHECKABLE)
            merged_shape["@checks"] = BehaviorNode(BehaviorType.CHECKABLE)
            merged_non_object = merged_non_object or BehaviorNode(
                BehaviorType.CHECKABLE
            )
        else:
            merged_non_object = _merge_keeping_urls(merged_non_object, node)

    own_props = schema.get("properties")
    if isinstance(own_props, dict):
        found_object = True
        _merge_shape_properties(merged_shape, own_props, defs, seen)
    own_catchall = _url_catchall(schema, defs, seen=seen)
    if own_catchall is not None:
        found_object = True
        merged_catchall = _merge_keeping_urls(merged_catchall, own_catchall)
    if (
        "checks" in merged_shape
        and merged_shape["checks"].type == BehaviorType.CHECKABLE
    ):
        merged_shape.setdefault("@checks", BehaviorNode(BehaviorType.CHECKABLE))
    if (
        merged_non_object is not None
        and merged_non_object.type != BehaviorType.CHECKABLE
        and (
            merged_non_object.type in _SPECIAL_BEHAVIORS
            or (not found_object and not merged_shape)
        )
    ):
        return merged_non_object
    if found_object or merged_shape:
        return BehaviorNode(
            BehaviorType.OBJECT, shape=merged_shape, catchall=merged_catchall
        )
    return merged_non_object


def _is_neutral_dynamic_branch(localized_branch: dict[str, Any]) -> bool:
    return is_ref(localized_branch, "DataBinding") or is_function_call_branch(
        localized_branch
    )


def _is_boolean_literal_branch(branch: dict[str, Any]) -> bool:
    branch_type = branch.get("type")
    if branch_type == "boolean":
        return True
    if isinstance(branch_type, list):
        return "boolean" in branch_type and all(
            t in ("boolean", "null") for t in branch_type
        )
    return False


def _is_string_literal_branch(branch: dict[str, Any]) -> bool:
    branch_type = branch.get("type")
    if branch_type == "string":
        return True
    if isinstance(branch_type, list):
        return "string" in branch_type and all(
            t in ("string", "null") for t in branch_type
        )
    return False


def _merge_url_containers(
    branch_nodes: list[BehaviorNode],
) -> BehaviorNode | None:
    """Merges URL-bearing ARRAY or OBJECT variants in a union, if any."""
    for kind in (BehaviorType.ARRAY, BehaviorType.OBJECT):
        matching = [node for node in branch_nodes if node.type == kind]
        if any(_has_url_node(node) for node in matching):
            merged: BehaviorNode | None = None
            for node in matching:
                merged = _merge_keeping_urls(merged, node)
            return merged
    return None


def _classify_dynamic_union(
    dynamic_branches: list[tuple[dict[str, Any], BehaviorNode]],
    non_null_literals: list[dict[str, Any]],
    url_context: UrlContextAnnotation | None,
    container: BehaviorNode | None,
) -> BehaviorNode:
    has_boolean_dynamic = any(n.is_boolean for _, n in dynamic_branches)
    has_non_boolean_dynamic = any(
        not n.is_boolean and not _is_neutral_dynamic_branch(loc)
        for loc, n in dynamic_branches
    )
    if (
        not has_non_boolean_dynamic
        and (
            has_boolean_dynamic
            or any(_is_boolean_literal_branch(b) for b in non_null_literals)
        )
        and all(_is_boolean_literal_branch(b) for b in non_null_literals)
    ):
        return BehaviorNode(
            BehaviorType.DYNAMIC,
            is_boolean=True,
            url_context=url_context,
            container=container,
        )

    has_string_dynamic = any(n.is_string for _, n in dynamic_branches)
    has_non_string_dynamic = any(
        not n.is_string and not _is_neutral_dynamic_branch(loc)
        for loc, n in dynamic_branches
    )
    if (
        not has_non_string_dynamic
        and (
            has_string_dynamic
            or any(_is_string_literal_branch(b) for b in non_null_literals)
        )
        and all(_is_string_literal_branch(b) for b in non_null_literals)
    ):
        return BehaviorNode(
            BehaviorType.DYNAMIC,
            is_string=True,
            url_context=url_context,
            container=container,
        )

    return BehaviorNode(
        BehaviorType.DYNAMIC, url_context=url_context, container=container
    )


def _classify_combiners(
    schema: dict[str, Any],
    defs: Mapping[str, Any],
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode | None:
    """Classifies oneOf/anyOf/allOf combiners into a BehaviorNode if recognized."""
    one_of = schema.get("oneOf")
    any_of = schema.get("anyOf")
    branches = (one_of if isinstance(one_of, list) else []) + (
        any_of if isinstance(any_of, list) else []
    )
    branch_nodes: list[BehaviorNode] = []
    dynamic_branches: list[tuple[dict[str, Any], BehaviorNode]] = []
    non_null_literals: list[dict[str, Any]] = []
    for branch in branches:
        if not isinstance(branch, dict):
            continue
        node = classify_schema_behavior(branch, defs, seen=seen)
        branch_nodes.append(node)
        if node.type in _SPECIAL_BEHAVIORS:
            if node.type != BehaviorType.DYNAMIC:
                return node
            dynamic_branches.append((_localize_branch_refs(branch), node))
        elif branch.get("type") != "null":
            non_null_literals.append(branch)

    url_context = _union_url_context(branch_nodes)
    container = _merge_url_containers(branch_nodes)
    if dynamic_branches:
        return _classify_dynamic_union(
            dynamic_branches, non_null_literals, url_context, container
        )
    if url_context is not None:
        # A URL branch next to `null` or a literal type.
        return BehaviorNode(BehaviorType.STATIC, url_context=url_context)
    if container is not None:
        return container

    all_of = schema.get("allOf")
    if isinstance(all_of, list):
        return _classify_all_of(schema, defs, all_of, seen=seen)

    return None


def _classify_container(
    schema: dict[str, Any],
    defs: Mapping[str, Any],
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode | None:
    """Classifies object or array schemas into structured BehaviorNodes."""
    schema_type = schema.get("type")
    if schema_type == "array" or "items" in schema:
        items = schema.get("items")
        elem_node = (
            classify_schema_behavior(items, defs, seen=seen)
            if isinstance(items, dict)
            else BehaviorNode(BehaviorType.STATIC)
        )
        if elem_node.type == BehaviorType.CHECKABLE:
            return BehaviorNode(BehaviorType.CHECKABLE)
        return BehaviorNode(BehaviorType.ARRAY, element=elem_node)

    if schema_type == "object" or "properties" in schema:
        props = schema.get("properties")
        if isinstance(props, dict):
            if "componentId" in props and ("path" in props or "dataBinding" in props):
                return BehaviorNode(BehaviorType.STRUCTURAL)
            if "explicitList" in props or "template" in props:
                return BehaviorNode(BehaviorType.STRUCTURAL)
            if "condition" in props:
                return BehaviorNode(BehaviorType.CHECKABLE)
            shape = {
                k: classify_schema_behavior(v, defs, seen=seen)
                for k, v in props.items()
                if isinstance(v, dict)
            }
            if "checks" in shape and shape["checks"].type == BehaviorType.CHECKABLE:
                shape.setdefault("@checks", BehaviorNode(BehaviorType.CHECKABLE))
            return BehaviorNode(
                BehaviorType.OBJECT,
                shape=shape,
                catchall=_url_catchall(schema, defs, seen=seen),
            )
        catchall = _url_catchall(schema, defs, seen=seen)
        if catchall is not None:
            return BehaviorNode(BehaviorType.OBJECT, shape={}, catchall=catchall)

    return None


def classify_schema_behavior(
    schema: Any,
    defs: Mapping[str, Any] | None = None,
    *,
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode:
    """Classifies a JSON Schema dictionary into a runtime BehaviorNode.

    A value node (DYNAMIC or STATIC) whose schema declares
    `x-a2ui-url-context` carries that context.

    Args:
        schema: The schema to classify.
        defs: The `$defs` that `$ref`s resolve against. Defaults to the
            schema's own `$defs`.
    """
    node = _classify_schema_shape(schema, defs, seen=seen)
    url_context = url_context_of(schema)
    if url_context is None:
        return node
    if node.type in _URL_BEHAVIORS:
        return replace(
            node, url_context=_stricter_url_context(url_context, node.url_context)
        )
    if node.type == BehaviorType.ARRAY:
        # A mark on a list applies to its items.
        element = node.element or BehaviorNode(BehaviorType.STATIC)
        if element.type in _URL_BEHAVIORS:
            return replace(
                node,
                element=replace(
                    element,
                    url_context=_stricter_url_context(url_context, element.url_context),
                ),
            )
    return node


def _classify_schema_shape(
    schema: Any,
    defs: Mapping[str, Any] | None = None,
    *,
    seen: frozenset[str] = frozenset(),
) -> BehaviorNode:
    """Classifies a schema, ignoring its `x-a2ui-url-context` annotation."""
    if not isinstance(schema, dict):
        return BehaviorNode(BehaviorType.STATIC)
    if defs is None:
        own_defs = schema.get("$defs")
        defs = own_defs if isinstance(own_defs, Mapping) else {}

    ref = schema.get("$ref")
    if isinstance(ref, str):
        ref_name = _extract_ref_name(ref)
        if ref_name in CHECKABLE_REF_NAMES:
            return BehaviorNode(BehaviorType.CHECKABLE)
        if ref_name in ACTION_REF_NAMES:
            return BehaviorNode(BehaviorType.ACTION)
        if ref_name in STRUCTURAL_REF_NAMES:
            return BehaviorNode(BehaviorType.STRUCTURAL)
        if ref_name in _dynamic_ref_names():
            return BehaviorNode(
                BehaviorType.DYNAMIC,
                is_boolean=(ref_name == "DynamicBoolean"),
                is_string=(ref_name == "DynamicString"),
            )
        # A catalog-defined dynamic def (e.g. `DynamicDate`) is recognized by
        # the shape of the def it references.
        if "$defs/" in ref and ref_name in defs:
            target = defs[ref_name]
            if _is_dynamic_def(target):
                return BehaviorNode(
                    BehaviorType.DYNAMIC,
                    is_boolean=(ref_name == "DynamicBoolean"),
                    is_string=(ref_name == "DynamicString"),
                    url_context=url_context_of(target),
                )
            if ref.startswith("#/$defs/") and ref_name not in seen:
                return classify_schema_behavior(target, defs, seen=seen | {ref_name})

    combiner = _classify_combiners(schema, defs, seen=seen)
    if combiner is not None:
        return combiner

    container = _classify_container(schema, defs, seen=seen)
    if container is not None:
        return container

    return BehaviorNode(BehaviorType.STATIC)


def _schema_defs(catalog: Any, schema: Any) -> dict[str, Any]:
    """Returns the defs that a component schema's `$ref`s resolve against.

    These are the catalog's defs, overridden by the schema's own `$defs`.
    """
    defs: dict[str, Any] = {}
    catalog_defs = getattr(catalog, "defs", None)
    if isinstance(catalog_defs, Mapping):
        defs.update(catalog_defs)
    own_defs = schema.get("$defs") if isinstance(schema, Mapping) else None
    if isinstance(own_defs, Mapping):
        defs.update(own_defs)
    return defs


def _classify_value_fallback(
    key: str, val: Any, at_least_v10: bool = False
) -> BehaviorNode:
    """Fallback classification derived dynamically from property key and value shapes."""
    if (
        key in ("checks", "@checks")
        and isinstance(val, list)
        and (
            key == "@checks"
            or not val
            or (isinstance(val[0], dict) and "condition" in val[0])
        )
    ):
        return BehaviorNode(BehaviorType.CHECKABLE)

    if isinstance(val, dict):
        if "condition" in val:
            return BehaviorNode(BehaviorType.CHECKABLE)
        if "componentId" in val and ("path" in val or "dataBinding" in val):
            return BehaviorNode(BehaviorType.STRUCTURAL)
        if at_least_v10:
            if "@path" in val or "@call" in val:
                return BehaviorNode(BehaviorType.DYNAMIC)
        else:
            if "path" in val or "call" in val:
                return BehaviorNode(BehaviorType.DYNAMIC)
        # Like each branch of the spec's `Action`, an inline action has `event`
        # or `functionCall` as its only key.
        if len(val) == 1 and ("event" in val or "functionCall" in val):
            return BehaviorNode(BehaviorType.ACTION)
        shape = {
            k: _classify_value_fallback(k, v, at_least_v10=at_least_v10)
            for k, v in val.items()
        }
        if key in ("@accessibility", "accessibility"):
            if "hidden" in shape and shape["hidden"].type == BehaviorType.DYNAMIC:
                shape["hidden"] = BehaviorNode(BehaviorType.DYNAMIC, is_boolean=True)
            for str_key in ("label", "description"):
                if str_key in shape and shape[str_key].type == BehaviorType.DYNAMIC:
                    shape[str_key] = BehaviorNode(BehaviorType.DYNAMIC, is_string=True)
        return BehaviorNode(BehaviorType.OBJECT, shape=shape)

    if isinstance(val, list):
        elem = (
            _classify_value_fallback("", val[0], at_least_v10=at_least_v10)
            if val
            else BehaviorNode(BehaviorType.STATIC)
        )
        return BehaviorNode(BehaviorType.ARRAY, element=elem)

    if isinstance(val, str) and "${" in val:
        return BehaviorNode(BehaviorType.DYNAMIC)

    return BehaviorNode(BehaviorType.STATIC)


class GenericBinder:
    """Headless Python equivalent of the client-side GenericBinder.

    Provides schema-driven reactive synchronization of component properties
    against the active DataModel, two-way setter generation, and CheckRule validation.
    """

    def __init__(
        self,
        context: ComponentContext,
        schema: dict[str, Any] | None = None,
        expand_templates: bool = False,
    ):
        self.context = context
        self.expand_templates = expand_templates
        self.data_listeners: list[Subscription] = []
        self.listeners: set[Callable[[dict[str, Any]], None]] = set()
        self.current_props: dict[str, Any] = {}
        self.comp_unsub: Callable[[], None] | None = None
        self._action_closures: dict[str, tuple[Any, Callable[..., Any]]] = {}

        resolved_schema = schema
        cat = context.component_model.catalog
        if resolved_schema is None and cat is not None:
            resolve_fn = getattr(cat, "resolved_component_schema", None)
            if callable(resolve_fn):
                resolved_schema = resolve_fn(context.component_model.type)
            if resolved_schema is None and hasattr(cat, "get_component"):
                comp_api = cat.get_component(context.component_model.type)
                if comp_api is not None:
                    resolved_schema = getattr(comp_api, "schema", None)
            if isinstance(resolved_schema, type) and hasattr(
                resolved_schema, "model_json_schema"
            ):
                resolved_schema = resolved_schema.model_json_schema()

        self.behavior_tree = (
            classify_schema_behavior(
                resolved_schema, _schema_defs(cat, resolved_schema)
            )
            if isinstance(resolved_schema, dict)
            else BehaviorNode(BehaviorType.OBJECT, shape={})
        )
        if self.behavior_tree.type != BehaviorType.OBJECT:
            self.behavior_tree = BehaviorNode(BehaviorType.OBJECT, shape={})
        self.behavior_tree = replace(
            self.behavior_tree,
            shape=_with_envelope_mixin_behaviors(self.behavior_tree.shape or {}),
        )
        self.behavior_tree = _with_url_property_overrides(self.behavior_tree, context)

        sub = self.context.component_model.on_updated.subscribe(
            lambda _: self._rebuild_all_bindings()
        )
        self.comp_unsub = sub.unsubscribe

        self._rebuild_all_bindings()

    @property
    def metadata(self) -> dict[str, Any] | None:
        """Returns the component's metadata object (defensive copy), or None."""
        return self.context.metadata

    @property
    def extensions(self) -> dict[str, Any] | None:
        """Returns the component's metadata extensions dictionary (defensive copy), or None."""
        return self.context.extensions

    @property
    def snapshot(self) -> dict[str, Any]:
        """Returns the current snapshot of resolved properties."""
        return self.current_props

    def _rebuild_all_bindings(self) -> None:
        for listener in self.data_listeners:
            listener.unsubscribe()
        self.data_listeners = []

        raw_props = self.context.component_model.properties or {}
        shape = self.behavior_tree.shape or {}

        resolved_props = self._bind_object(
            raw_props, shape, [], is_sync=False, catchall_of=self.behavior_tree
        )
        self.current_props = resolved_props
        self._notify()

    def _bind_object(
        self,
        val_obj: dict[str, Any],
        shape: dict[str, BehaviorNode],
        path: list[str],
        is_sync: bool,
        catchall_of: BehaviorNode | None = None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = {}

        ordered_items = sorted(
            val_obj.items(),
            key=lambda kv: (0 if kv[0] in ("checks", "@checks") else 1),
        )
        for k, v in ordered_items:
            catchall = (
                catchall_of.catchall
                if catchall_of is not None
                and (path or (k not in ("id", "component") and not k.startswith("@")))
                else None
            )
            child_behavior = (
                shape.get(k)
                or catchall
                or _classify_value_fallback(
                    k, v, at_least_v10=self.context.data_context.at_least_v10
                )
            )
            if (
                child_behavior.type == BehaviorType.STATIC
                and child_behavior.url_context is not None
            ):
                # A URL property listed outside the schema may still be bound.
                fallback = _classify_value_fallback(
                    k, v, at_least_v10=self.context.data_context.at_least_v10
                )
                if fallback.type == BehaviorType.DYNAMIC:
                    child_behavior = replace(
                        fallback, url_context=child_behavior.url_context
                    )
            result[k] = self._resolve_and_bind(
                v, child_behavior, result, k, [*path, k], is_sync
            )

        self._generate_two_way_setters(val_obj, shape, result)
        return result

    def _generate_two_way_setters(
        self,
        val_obj: dict[str, Any],
        shape: dict[str, BehaviorNode],
        result: dict[str, Any],
    ) -> None:
        candidate_keys = set(shape.keys()) | set(val_obj.keys())
        for k in candidate_keys:
            if k.startswith("@"):
                continue
            behavior = shape.get(k)
            raw_val = val_obj.get(k)
            is_dynamic = (
                behavior is not None and behavior.type == BehaviorType.DYNAMIC
            ) or (
                raw_val is not None
                and _classify_value_fallback(
                    k,
                    raw_val,
                    at_least_v10=self.context.data_context.at_least_v10,
                ).type
                == BehaviorType.DYNAMIC
            )
            if is_dynamic and k:
                setter_name = f"set{k[0].upper() + k[1:]}"
                result[setter_name] = self._create_setter(raw_val)

    def _create_setter(self, raw_val: Any) -> Callable[[Any], None]:
        def setter(new_value: Any) -> None:
            if isinstance(raw_val, dict):
                binding_key = (
                    "@path" if self.context.data_context.at_least_v10 else "path"
                )
                path_val = raw_val.get(binding_key)
                if isinstance(path_val, str) and (
                    self.context.data_context.at_least_v10
                    or "componentId" not in raw_val
                ):
                    self.context.data_context.set(path_val, new_value)

        return setter

    def _resolve_and_bind(
        self,
        value: Any,
        behavior: BehaviorNode,
        parent_dict: dict[str, Any],
        key: str,
        path: list[str],
        is_sync: bool,
    ) -> Any:
        if value is None and not (
            behavior.type == BehaviorType.DYNAMIC and behavior.is_boolean
        ):
            return None

        if behavior.type == BehaviorType.DYNAMIC:
            return self._bind_dynamic_value(
                value,
                path,
                is_sync,
                is_boolean=behavior.is_boolean,
                is_string=behavior.is_string,
                url_context=behavior.url_context,
                container=behavior.container,
            )

        if behavior.type == BehaviorType.ACTION:
            return self._bind_action(value, path)

        if behavior.type == BehaviorType.STRUCTURAL:
            return (
                self._bind_structural_template(value, path, is_sync)
                if self.expand_templates and isinstance(value, dict)
                else value
            )

        if behavior.type == BehaviorType.CHECKABLE:
            return self._bind_checkable(value, parent_dict, path, is_sync)

        if behavior.type == BehaviorType.ARRAY:
            return self._bind_array(value, behavior, path, is_sync)

        if behavior.type == BehaviorType.OBJECT and isinstance(value, dict):
            return self._bind_object(
                value, behavior.shape or {}, path, is_sync, catchall_of=behavior
            )

        static_url_context = _active_url_context(behavior.url_context)
        if behavior.type == BehaviorType.STATIC and static_url_context is not None:
            return self._filter_url(value, path, static_url_context)

        return value

    def _bind_array(
        self,
        value: Any,
        behavior: BehaviorNode,
        path: list[str],
        is_sync: bool,
    ) -> Any:
        elem_behavior = behavior.element or BehaviorNode(BehaviorType.STATIC)
        if not isinstance(value, list):
            if elem_behavior.type in _URL_BEHAVIORS and _has_url_node(elem_behavior):
                # A single value where a list of URLs is expected is checked too.
                return self._resolve_and_bind(
                    value, elem_behavior, {}, path[-1] if path else "", path, is_sync
                )
            return None if _has_url_node(elem_behavior) else value
        if elem_behavior.type in _URL_BEHAVIORS and _has_url_node(elem_behavior):
            result: list[Any] = []
            for i, item in enumerate(value):
                resolved = self._resolve_and_bind(
                    item, elem_behavior, {}, str(i), [*path, str(i)], is_sync
                )
                if resolved is None and item is not None:
                    continue
                result.append(resolved)
            return result
        return [
            self._resolve_and_bind(
                item, elem_behavior, {}, str(i), [*path, str(i)], is_sync
            )
            for i, item in enumerate(value)
        ]

    def _bind_structural_template(
        self, value: dict[str, Any], path: list[str], is_sync: bool
    ) -> Any:
        template_obj = value.get("template") if "template" in value else value
        if not isinstance(template_obj, dict) or "componentId" not in template_obj:
            return value
        comp_id = template_obj.get("componentId")
        template_path = (
            template_obj.get("path")
            if self.context.data_context.at_least_v10
            else template_obj.get("path") or template_obj.get("dataBinding")
        )
        if not isinstance(comp_id, str) or not isinstance(template_path, str):
            return value
        binding_expr = (
            {"@path": template_path}
            if self.context.data_context.at_least_v10
            else {"path": template_path}
        )

        def map_items(arr: Any) -> list[dict[str, Any]]:
            if not isinstance(arr, list):
                return []
            list_ctx = self.context.data_context.nested(template_path)
            return [
                {
                    "id": comp_id,
                    "basePath": list_ctx.nested(str(i)).path.rstrip("/") or "/",
                }
                for i in range(len(arr))
            ]

        def on_change(new_val: Any) -> None:
            self._update_deep_value(path, map_items(new_val))
            self._notify()

        bound = self.context.data_context.subscribe_dynamic_value(
            binding_expr, on_change
        )
        if not is_sync:
            self.data_listeners.append(bound)
        else:
            bound.unsubscribe()
        return map_items(bound.value)

    def _update_deep_value(self, path: list[str], new_value: Any) -> None:
        if not path:
            return
        curr: Any = self.current_props
        for seg in path[:-1]:
            if isinstance(curr, list) and seg.isdigit():
                idx = int(seg)
                if idx < len(curr):
                    curr = curr[idx]
                    continue
                return
            if isinstance(curr, dict) and seg in curr:
                curr = curr[seg]
                continue
            return
        last = path[-1]
        if isinstance(curr, list) and last.isdigit():
            idx = int(last)
            if idx < len(curr):
                curr[idx] = new_value
        elif isinstance(curr, dict):
            curr[last] = new_value

    def _bind_dynamic_value(
        self,
        value: Any,
        path: list[str],
        is_sync: bool,
        *,
        is_boolean: bool = False,
        is_string: bool = False,
        url_context: UrlContextAnnotation | None = None,
        container: BehaviorNode | None = None,
    ) -> Any:
        if container is not None and (
            (container.type == BehaviorType.ARRAY and isinstance(value, list))
            or (
                container.type == BehaviorType.OBJECT
                and isinstance(value, dict)
                and not self._is_dynamic_expr(value)
            )
        ):
            return self._resolve_and_bind(
                value, container, {}, path[-1] if path else "", path, is_sync
            )

        coerce: Callable[[Any], Any]
        active_url_context = _active_url_context(url_context)
        if is_boolean:
            coerce = coerce_dynamic_boolean
        elif active_url_context is not None:
            coerce = partial(
                self._filter_url, path=path, url_context=active_url_context
            )
        elif container is not None:
            coerce = partial(self._filter_container, behavior=container, path=path)
        elif is_string:
            coerce = _coerce_dynamic_string
        else:
            coerce = _identity

        def on_change(new_val: Any) -> None:
            self._update_deep_value(path, coerce(new_val))
            self._notify()

        bound = self.context.data_context.subscribe_dynamic_value(value, on_change)
        if not is_sync:
            self.data_listeners.append(bound)
        else:
            bound.unsubscribe()
        return coerce(bound.value)

    def _is_dynamic_expr(self, value: dict[str, Any]) -> bool:
        if self.context.data_context.at_least_v10:
            return "@path" in value or "@call" in value
        return "path" in value or "call" in value

    def _filter_container(
        self, value: Any, behavior: BehaviorNode, path: list[str]
    ) -> Any:
        """Applies URL filtering to a data-bound array or object container."""
        if value is None:
            return None
        if behavior.type == BehaviorType.ARRAY:
            elem = behavior.element or BehaviorNode(BehaviorType.STATIC)
            if not isinstance(value, list):
                if elem.type in _URL_BEHAVIORS and _has_url_node(elem):
                    return self._filter_container(value, elem, path)
                return None if _has_url_node(elem) else value
            elem_ctx = (
                _active_url_context(elem.url_context)
                if elem.type in _URL_BEHAVIORS
                else None
            )
            if elem_ctx is not None:
                return self._filter_url(value, path, elem_ctx)
            return [
                self._filter_container(item, elem, [*path, str(i)])
                for i, item in enumerate(value)
            ]
        if behavior.type == BehaviorType.OBJECT:
            if not isinstance(value, dict):
                return value
            shape = behavior.shape or {}
            filtered: dict[str, Any] = {}
            for k, v in value.items():
                child = shape.get(k) or behavior.catchall
                filtered[k] = (
                    self._filter_container(v, child, [*path, k])
                    if child is not None and _has_url_node(child)
                    else v
                )
            return filtered
        if behavior.type in _URL_BEHAVIORS:
            active_ctx = _active_url_context(behavior.url_context)
            if active_ctx is not None:
                return self._filter_url(value, path, active_ctx)
            if behavior.container is not None:
                return self._filter_container(value, behavior.container, path)
        return value

    def _filter_url(self, value: Any, path: list[str], url_context: UrlContext) -> Any:
        """Passes a resolved value of a URL property through the URL policy.

        Components receive the result and don't check it again, which keeps
        a rewritten URL (such as a proxy URL) from being checked against the
        allowlist a second time.

        Args:
            value: The resolved value.
            path: Path of the property within the component's props.
            url_context: How the component uses the URL.

        Returns:
            The URL to use, None when a string URL is blocked, or the original
            value when it is not a string. A list (such as a data-bound
            `DynamicStringList`) is filtered item by item, omitting blocked
            string elements while checking strings inside mixed arrays.
        """
        if value is None:
            return None
        if isinstance(value, list):
            result: list[Any] = []
            for index, item in enumerate(value):
                if isinstance(item, str):
                    allowed = self._filter_url(item, [*path, str(index)], url_context)
                    if allowed is not None:
                        result.append(allowed)
                elif isinstance(item, list):
                    result.append(
                        self._filter_url(item, [*path, str(index)], url_context)
                    )
                else:
                    result.append(item)
            return result
        if not isinstance(value, str):
            return value
        return self.context.sanitize_url(
            value, url_context, UrlCheckInfo(property_name=_property_name_of(path))
        )

    def _bind_action(self, value: Any, path: list[str]) -> Callable[..., Any]:
        cache_key = "/".join(path)
        cached = self._action_closures.get(cache_key)
        if cached is not None and cached[0] == value:
            return cached[1]

        def closure(metadata: dict[str, Any] | None = None) -> Any:
            if isinstance(value, dict):
                fc = (
                    value["functionCall"]
                    if isinstance(value.get("functionCall"), dict)
                    else value
                )
                call_name = fc.get("@call") or fc.get("call")
                if isinstance(call_name, str):
                    # Runs as an action: a local function that raises is an
                    # EXECUTION_ERROR, and user activation applies. The
                    # closure returns the result's current value, None while
                    # an agent function's answer is pending.
                    result = self.context.data_context.resolve_action(value)
                    if hasattr(result, "subscribe") and callable(result.subscribe):
                        return result.peek() if hasattr(result, "peek") else None
                    return result
            resolved = self.context.data_context.resolve_action(value)
            return self.context.dispatch_action(resolved, metadata=metadata)

        self._action_closures[cache_key] = (value, closure)
        return closure

    @staticmethod
    def _process_rule_val(
        val: Any,
        explicit_rule_msg: str | None = None,
        fallback_msg: str = "Validation failed",
    ) -> dict[str, Any]:
        is_obj = False
        if isinstance(val, dict):
            is_obj = "severity" in val or "code" in val
            raw = dict(val)
        elif hasattr(val, "valid"):
            is_obj = True
            raw = {
                k: getattr(val, k)
                for k in ("valid", "code", "message", "severity")
                if hasattr(val, k)
            }
        else:
            raw = {"valid": bool(val)}

        if "valid" in raw:
            # Only `True` passes; pydantic would read "true" or "yes" as True.
            raw["valid"] = raw["valid"] is True

        if explicit_rule_msg is not None:
            raw["message"] = explicit_rule_msg
        elif not raw.get("message"):
            raw["message"] = fallback_msg

        try:
            vr = ValidationResult.model_validate(raw)
            dumped = vr.model_dump(exclude_none=True)
        except Exception:
            dumped = {
                "valid": False,
                "message": explicit_rule_msg or fallback_msg or "Validation failed",
            }

        if not dumped.get("valid") and "severity" not in dumped:
            dumped["severity"] = "error"
        dumped["_is_obj"] = is_obj
        return dumped

    @staticmethod
    def _compute_validation_summary(
        rule_results: list[dict[str, Any] | None],
    ) -> tuple[bool, list[str], list[dict[str, Any]], dict[str, Any]]:
        # A rule whose condition waits for an agent call (None) does not
        # fail while it is pending.
        failed_rules = [r for r in rule_results if r is not None and not r["valid"]]
        error_rules = [r for r in failed_rules if r.get("severity", "error") == "error"]
        is_valid = len(error_rules) == 0
        validation_errors = [r["message"] for r in error_rules if r.get("message")]
        validation_results = [
            {k: v for k, v in r.items() if k != "_is_obj"} for r in failed_rules
        ]
        if not failed_rules:
            return (
                is_valid,
                validation_errors,
                validation_results,
                {"valid": True},
            )
        first_res = {k: v for k, v in failed_rules[0].items() if k != "_is_obj"}
        if not failed_rules[0].get("_is_obj"):
            first_res.pop("severity", None)
        return is_valid, validation_errors, validation_results, first_res

    def _bind_checkable(
        self,
        value: Any,
        parent_dict: dict[str, Any],
        path: list[str],
        is_sync: bool,
    ) -> Any:
        rules = value if isinstance(value, list) else []
        rule_results: list[dict[str, Any] | None] = [
            {"valid": True, "message": "", "severity": "error"} for _ in rules
        ]
        parent_path = path[:-1]

        def _apply_validation_state(reactive: bool) -> None:
            (
                is_valid,
                validation_errors,
                validation_results,
                validation_result,
            ) = self._compute_validation_summary(rule_results)
            parent_dict["isValid"] = is_valid
            parent_dict["validationErrors"] = validation_errors
            parent_dict["validationResults"] = validation_results
            parent_dict["validationResult"] = validation_result
            if reactive:
                self._update_deep_value([*parent_path, "isValid"], is_valid)
                self._update_deep_value(
                    [*parent_path, "validationErrors"], validation_errors
                )
                self._update_deep_value(
                    [*parent_path, "validationResults"], validation_results
                )
                self._update_deep_value(
                    [*parent_path, "validationResult"], validation_result
                )
                self._notify()

        for idx, rule in enumerate(rules):
            condition = rule
            rule_msg: str | None = None
            if isinstance(rule, dict):
                condition = rule.get("condition", rule)
                if isinstance(rule.get("message"), str):
                    rule_msg = rule["message"]

            # An explicit rule message overrides the message a condition
            # function returns. A path-bound check reads a result the agent or
            # application wrote, whose message carries the finding, so there
            # the rule message is only the fallback.
            explicit_msg = None if self._is_path_bound(condition) else rule_msg
            fallback_msg = rule_msg or "Validation failed"

            def rule_result(
                state: Any, exp_msg: str | None, fb_msg: str
            ) -> dict[str, Any] | None:
                # A condition waiting for an agent call has no result yet.
                # Once the call settles the rule is evaluated; a call that
                # failed leaves the condition None, which fails the rule.
                if state.pending:
                    return None
                return self._process_rule_val(state.value, exp_msg, fb_msg)

            def make_on_state(
                i: int, exp_msg: str | None, fb_msg: str
            ) -> Callable[[Any, bool], None]:
                def on_state(state: Any, _value_changed: bool) -> None:
                    rule_results[i] = rule_result(state, exp_msg, fb_msg)
                    _apply_validation_state(reactive=True)

                return on_state

            bound = self.context.data_context.subscribe_dynamic_state(
                condition, make_on_state(idx, explicit_msg, fallback_msg)
            )
            if not is_sync:
                self.data_listeners.append(bound)
            else:
                bound.unsubscribe()

            rule_results[idx] = rule_result(bound.value, explicit_msg, fallback_msg)

        _apply_validation_state(reactive=False)
        return value

    def _is_path_bound(self, condition: Any) -> bool:
        """Whether a check condition is a data binding rather than a call."""
        if not isinstance(condition, dict):
            return False
        if self.context.data_context.at_least_v10:
            return isinstance(condition.get("@path"), str) and "@call" not in condition
        return isinstance(condition.get("path"), str) and "call" not in condition

    def _notify(self) -> None:
        enqueue_or_run(self._flush_notify)

    def _flush_notify(self) -> None:
        for listener in list(self.listeners):
            try:
                listener(self.current_props)
            except Exception:
                pass

    def subscribe(self, listener: Callable[[dict[str, Any]], None]) -> Subscription:
        """Registers a listener to receive resolved updates to the component properties."""
        self.listeners.add(listener)
        listener(self.current_props)
        return Subscription(lambda: self.listeners.discard(listener))

    def dispose(self) -> None:
        """Cleans up all active subscriptions."""
        if self.comp_unsub is not None:
            self.comp_unsub()
            self.comp_unsub = None
        for listener in self.data_listeners:
            listener.unsubscribe()
        self.data_listeners = []
        self.listeners.clear()
        self._action_closures.clear()


def _identity(value: Any) -> Any:
    return value


def _active_url_context(
    annotation: UrlContextAnnotation | None,
) -> UrlContext | None:
    """Returns the URL context an annotation names, or None for `none` or nothing."""
    if annotation is None or annotation == "none":
        return None
    return annotation


def _property_name_of(path: list[str]) -> str:
    """Writes a property path as `UrlCheckInfo.property_name` does.

    The path is dotted, with `[]` for list items, such as `items[].imageUrl`.
    """
    name = ""
    for segment in path:
        if segment.isdigit():
            name += "[]"
        else:
            name += f".{segment}" if name else segment
    return name


def _lookup_url_properties(
    url_properties: Any, catalog_id: str | None, component_type: str
) -> Mapping[str, UrlContextAnnotation] | None:
    if not isinstance(url_properties, Mapping) or catalog_id is None:
        return None
    by_component = url_properties.get(catalog_id)
    if not isinstance(by_component, Mapping):
        return None
    properties = by_component.get(component_type)
    return properties if isinstance(properties, Mapping) else None


def _apply_url_property_override(
    shape: dict[str, BehaviorNode],
    catchall: BehaviorNode | None,
    component_type: str,
    prop: str,
    url_context: Any,
) -> None:
    if not is_url_context_annotation(url_context):
        raise ValueError(
            f"Invalid URL context {url_context!r} for {component_type}.{prop}:"
            " use 'media', 'navigation', 'embed', or 'none'."
        )
    node = shape.get(prop) or catchall or BehaviorNode(BehaviorType.STATIC)
    if node.type == BehaviorType.ARRAY:
        elem = node.element or BehaviorNode(BehaviorType.STATIC)
        if elem.type in _URL_BEHAVIORS:
            shape[prop] = replace(node, element=replace(elem, url_context=url_context))
        return
    if node.type in _URL_BEHAVIORS:
        shape[prop] = replace(node, url_context=url_context)


def _with_url_property_overrides(
    tree: BehaviorNode, context: ComponentContext
) -> BehaviorNode:
    """Applies the host's `UrlSecurityPolicy.url_properties` overrides.

    Entries in `UrlSecurityPolicy.url_properties` win over the catalog schema.
    Only top-level properties resolved as values (DYNAMIC, STATIC, or ARRAY of
    those) can be marked.

    Returns:
        `tree` itself when nothing applies, or an updated copy.
    """
    model = context.component_model
    catalog_id = getattr(model.catalog, "catalog_id", None)
    policy = getattr(context.data_context.surface, "url_security_policy", None)
    host = _lookup_url_properties(
        getattr(policy, "url_properties", None), catalog_id, model.type
    )
    if not host:
        return tree

    shape = dict(tree.shape or {})
    for prop, url_context in host.items():
        _apply_url_property_override(
            shape, tree.catchall, model.type, prop, url_context
        )
    return replace(tree, shape=shape)
