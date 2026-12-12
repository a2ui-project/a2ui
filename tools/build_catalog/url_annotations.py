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

"""Checks that catalog properties holding URLs carry `x-a2ui-url-context`.

Renderers check a component property against the URL security policy only
when the catalog marks it with `x-a2ui-url-context` (`media`, `navigation`, or
`embed`). A property whose name looks like a URL but holds something else is
marked `"none"`. This module finds component properties whose names look like
URLs (`url`, `uri`, `href`, `src`, `*Url`, `*URL`, `*Uri`, `*URI`, `*_url`,
`*_uri`) and carry no mark.

Run it as a script to check catalog files; it exits with status 1 when any
property is unmarked or a mark has an unknown value:

    python3 tools/build_catalog/url_annotations.py catalogs
"""

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

URL_CONTEXT_KEYWORD = "x-a2ui-url-context"
URL_CONTEXT_VALUES = frozenset({"media", "navigation", "embed", "none"})

# The published basic catalogs carry no marks. Renderers treat these
# properties as `media` through a built-in list keyed by catalog ID, so they
# count as marked in catalogs with these IDs.
_BASIC_COMPONENT_URL_PROPERTIES = {
    "Image": {"url": "media"},
    "Video": {"url": "media", "posterUrl": "media"},
    "AudioPlayer": {"url": "media"},
}
BUILT_IN_URL_PROPERTIES: dict[str, dict[str, dict[str, str]]] = {
    "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json": (
        _BASIC_COMPONENT_URL_PROPERTIES
    ),
    "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json": (
        _BASIC_COMPONENT_URL_PROPERTIES
    ),
}

_URL_LIKE_NAME = re.compile(
    r"^(?:url|uri|href|src)\Z|(?<=[A-Za-z0-9])(?:Url|URL|Uri|URI)\Z|_(?:url|uri)\Z"
)
_NON_STRING_TYPES = frozenset(
    {"object", "array", "number", "integer", "boolean", "null"}
)
_UNSUPPORTED_URL_KEYWORDS = (
    "patternProperties",
    "unevaluatedProperties",
    "prefixItems",
)
_SCHEMA_MAP_KEYWORDS = frozenset(
    {"properties", "$defs", "definitions", "dependentSchemas", "patternProperties"}
)
_DATA_KEYWORDS = frozenset({"const", "enum", "default", "examples"})


def looks_like_url_property(name: str) -> bool:
    """Returns whether a property name looks like it holds a URL.

    Args:
      name: The property name.
    """
    return bool(_URL_LIKE_NAME.search(name))


def _may_hold_string(schema: Any) -> bool:
    """Returns whether a property schema may hold a string.

    A schema that only declares non-string types (`object`, `array`, and so
    on) can't hold a URL. Everything else, including `$ref`s such as
    `DynamicString` and unions, is treated as possibly holding one.
    """
    if not isinstance(schema, dict):
        return True
    declared = schema.get("type")
    if isinstance(declared, str):
        return declared not in _NON_STRING_TYPES
    if isinstance(declared, list) and declared:
        return any(
            not isinstance(t, str) or t not in _NON_STRING_TYPES for t in declared
        )
    return True


def _contains_url_mark(
    schema: Any,
    catalog: dict[str, Any] | None = None,
    depth: int = 0,
    is_map: bool = False,
    visited: set[str] | None = None,
) -> bool:
    """Returns whether a schema holds a non-`none` `x-a2ui-url-context` anywhere inside it."""
    if depth > 64:
        return False
    if isinstance(schema, list):
        return any(
            _contains_url_mark(item, catalog, depth + 1, False, visited)
            for item in schema
        )
    if not isinstance(schema, dict):
        return False
    if (
        not is_map
        and URL_CONTEXT_KEYWORD in schema
        and schema[URL_CONTEXT_KEYWORD] != "none"
    ):
        return True
    if not is_map and catalog is not None:
        ref = schema.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/"):
            seen = visited if visited is not None else set()
            if ref not in seen:
                next_seen = seen | {ref}
                target = _resolve_local_ref(catalog, ref)
                if _contains_url_mark(target, catalog, depth + 1, False, next_seen):
                    return True
    return any(
        (is_map or keyword not in _DATA_KEYWORDS)
        and _contains_url_mark(
            value,
            catalog,
            depth + 1,
            not is_map and keyword in _SCHEMA_MAP_KEYWORDS,
            visited,
        )
        for keyword, value in schema.items()
    )


def _has_url_context(
    catalog: dict[str, Any],
    schema: Any,
    seen: set[str] | None = None,
) -> bool:
    """Returns whether `schema` (or a local `$ref`/combinator branch) carries `x-a2ui-url-context`."""
    if not isinstance(schema, dict):
        return False
    if URL_CONTEXT_KEYWORD in schema:
        return True
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/"):
        visited = seen if seen is not None else set()
        if ref not in visited:
            target = _resolve_local_ref(catalog, ref)
            if _has_url_context(catalog, target, visited | {ref}):
                return True
    for keyword in ("allOf", "anyOf", "oneOf"):
        branches = schema.get(keyword)
        if isinstance(branches, list) and any(
            _has_url_context(catalog, branch, seen) for branch in branches
        ):
            return True
    return False


def _resolve_local_ref(root: dict[str, Any], ref: str) -> Any:
    """Resolves a `#/...` JSON pointer in the catalog, or returns None."""
    if not ref.startswith("#/"):
        return None
    current: Any = root
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict) and part in current:
            current = current[part]
        elif (
            isinstance(current, list)
            and part.isascii()
            and part.isdigit()
            and int(part) < len(current)
        ):
            current = current[int(part)]
        else:
            return None
    return current


def _catalog_id(catalog: dict[str, Any]) -> Any:
    """Returns the ID a catalog declares: `catalogId`, else `$id`."""
    catalog_id = catalog.get("catalogId")
    return catalog.get("$id") if catalog_id is None else catalog_id


def find_url_annotation_problems(catalog: dict[str, Any]) -> list[str]:
    """Lists the component properties of a catalog with a missing or bad mark.

    Walks every component's properties, following local `$ref`s, `allOf`,
    `anyOf`, `oneOf`, nested object `properties`, and array `items`. A
    property is reported when its name looks like a URL, its schema may hold a
    string, and it has no `x-a2ui-url-context`, unless the built-in list for
    the catalog's ID covers it. A mark with a value other than `media`,
    `navigation`, `embed`, or `none` is reported wherever it appears, and so
    is any mark under `patternProperties`, `unevaluatedProperties`, or
    `prefixItems`, which catalog loaders reject.

    Args:
      catalog: The catalog document.

    Returns:
      One message per problem, such as
      `ProductCard.imageUrl: no x-a2ui-url-context`, in document order.
    """
    components = catalog.get("components")
    if not isinstance(components, dict):
        return []
    catalog_id = _catalog_id(catalog)
    built_in = (
        BUILT_IN_URL_PROPERTIES.get(catalog_id, {})
        if isinstance(catalog_id, str)
        else {}
    )
    problems: list[str] = []

    # Each `$ref` is followed once per component, under the first path that
    # reaches it. Following it again on every path would repeat its problems
    # and take time exponential in the depth of shared definitions.
    def walk(schema: Any, component: str, path: str, seen: set[str]) -> None:
        if not isinstance(schema, dict):
            return
        if URL_CONTEXT_KEYWORD in schema:
            mark = schema[URL_CONTEXT_KEYWORD]
            if not isinstance(mark, str) or mark not in URL_CONTEXT_VALUES:
                label = f"{component}.{path}" if path else component
                report(
                    label,
                    f"{label}: unknown {URL_CONTEXT_KEYWORD} value {json.dumps(mark)}",
                )
        ref = schema.get("$ref")
        if isinstance(ref, str) and ref not in seen:
            seen.add(ref)
            walk(_resolve_local_ref(catalog, ref), component, path, seen)
        for keyword in ("allOf", "anyOf", "oneOf"):
            branches = schema.get(keyword)
            if isinstance(branches, list):
                for branch in branches:
                    walk(branch, component, path, seen)
        properties = schema.get("properties")
        if isinstance(properties, dict):
            for name, prop in properties.items():
                prop_path = f"{path}.{name}" if path else name
                check(prop, component, prop_path, name)
                walk(prop, component, prop_path, seen)
        items = schema.get("items")
        if isinstance(items, dict):
            walk(items, component, f"{path}[]", seen)
        for keyword in _UNSUPPORTED_URL_KEYWORDS:
            if _contains_url_mark(
                schema.get(keyword), catalog, 0, keyword == "patternProperties"
            ):
                label = (
                    f"{component}.{path}.{keyword}"
                    if path
                    else f"{component}.{keyword}"
                )
                report(
                    label,
                    f"{label}: {URL_CONTEXT_KEYWORD} is not supported under {keyword}",
                )

    reported: set[str] = set()

    def report(key: str, message: str) -> None:
        if key not in reported:
            reported.add(key)
            problems.append(message)

    def check(prop: Any, component: str, path: str, name: str) -> None:
        label = f"{component}.{path}"
        if _has_url_context(catalog, prop):
            return
        if not looks_like_url_property(name) or not _may_hold_string(prop):
            return
        if path in built_in.get(component, {}):
            return
        report(label, f"{label}: no {URL_CONTEXT_KEYWORD}")

    for component, schema in components.items():
        walk(schema, component, "", set())

    # Shared definitions may hold a bad or unsupported mark that no component path reaches.
    def scan_definitions(
        value: Any, label: str, depth: int, is_map: bool = False
    ) -> None:
        if depth > 64:
            return
        if isinstance(value, list):
            for i, item in enumerate(value):
                scan_definitions(item, f"{label}[{i}]", depth + 1)
            return
        if not isinstance(value, dict):
            return
        if not is_map and URL_CONTEXT_KEYWORD in value:
            mark = value[URL_CONTEXT_KEYWORD]
            if not isinstance(mark, str) or mark not in URL_CONTEXT_VALUES:
                report(
                    label,
                    f"{label}: unknown {URL_CONTEXT_KEYWORD} value {json.dumps(mark)}",
                )
        for key, child in value.items():
            if not is_map and key in _DATA_KEYWORDS:
                continue
            if not is_map and key in _UNSUPPORTED_URL_KEYWORDS:
                if _contains_url_mark(
                    child, catalog, 0, key == "patternProperties"
                ):
                    report(
                        f"{label}.{key}",
                        f"{label}.{key}: {URL_CONTEXT_KEYWORD} is not supported under"
                        f" {key}",
                    )
            else:
                scan_definitions(
                    child,
                    f"{label}.{key}",
                    depth + 1,
                    not is_map and key in _SCHEMA_MAP_KEYWORDS,
                )

    for key in ("$defs", "definitions"):
        if isinstance(catalog.get(key), dict):
            scan_definitions(catalog[key], key, 0, True)
    return problems


def add_built_in_url_marks(catalog: Any) -> None:
    """Writes the built-in URL marks into a basic catalog document, in place.

    Does nothing for a document whose ID has no built-in list, and keeps any
    mark a property already has.

    Args:
      catalog: The catalog document.
    """
    if not isinstance(catalog, dict):
        return
    catalog_id = _catalog_id(catalog)
    built_in = (
        BUILT_IN_URL_PROPERTIES.get(catalog_id) if isinstance(catalog_id, str) else None
    )
    components = catalog.get("components")
    if not built_in or not isinstance(components, dict):
        return
    for component, marks in built_in.items():
        schema = components.get(component)
        for branch in [
            schema,
            *(schema.get("allOf", []) if isinstance(schema, dict) else []),
        ]:
            properties = branch.get("properties") if isinstance(branch, dict) else None
            if not isinstance(properties, dict):
                continue
            for name, mark in marks.items():
                prop = properties.get(name)
                if isinstance(prop, dict):
                    prop.setdefault(URL_CONTEXT_KEYWORD, mark)
    defs = catalog.get("$defs")
    theme = defs.get("theme") if isinstance(defs, dict) else None
    theme_props = theme.get("properties") if isinstance(theme, dict) else None
    icon_url = theme_props.get("iconUrl") if isinstance(theme_props, dict) else None
    if isinstance(icon_url, dict):
        icon_url.setdefault(URL_CONTEXT_KEYWORD, "media")


def _catalog_files(paths: list[Path]) -> list[Path]:
    """Expands directories into the `catalog.json` files under them."""
    files: list[Path] = []
    for path in paths:
        if path.is_dir():
            files.extend(sorted(path.rglob("catalog.json")))
        else:
            files.append(path)
    return files


def main(argv: list[str] | None = None) -> int:
    """Checks catalog files and returns the exit status."""
    parser = argparse.ArgumentParser(
        description=(
            "Fail when a component property whose name looks like a URL has no"
            f" {URL_CONTEXT_KEYWORD} annotation."
        )
    )
    parser.add_argument(
        "paths",
        nargs="+",
        type=Path,
        help="Catalog files, or directories to search for catalog.json files.",
    )
    args = parser.parse_args(argv)

    failed = False
    for file in _catalog_files(args.paths):
        problems = find_url_annotation_problems(
            json.loads(file.read_text(encoding="utf-8"))
        )
        for problem in problems:
            print(f"{file}: {problem}")
        failed = failed or bool(problems)
    if failed:
        print(
            f"\nMark each URL property with {URL_CONTEXT_KEYWORD} (media, navigation,"
            ' or embed), or with "none" if it does not hold a URL.'
        )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
