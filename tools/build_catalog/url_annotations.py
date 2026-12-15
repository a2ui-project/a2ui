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

Renderers check a component or theme property against the URL security policy
only when the catalog marks it with `x-a2ui-url-context` (`media`, `navigation`,
or `embed`). A property whose name looks like a URL but holds something else is
marked `"none"`. This module finds component and theme properties whose names
look like URLs (`url`, `uri`, `href`, `src`, `*Url`, `*URL`, `*Uri`, `*URI`,
`*_url`, `*_uri`) and carry no mark.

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

_URL_LIKE_NAME = re.compile(
    r"^(?:url|uri|href|src)\Z|(?<=[A-Za-z0-9])(?:Url|URL|Uri|URI)\Z|_(?:url|uri)\Z"
)
_NON_STRING_TYPES = frozenset(
    {"object", "array", "number", "integer", "boolean", "null"}
)
_COMBINATOR_KEYWORDS = ("allOf", "anyOf", "oneOf")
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


def _ref_contains_url_mark(
    schema: dict[str, Any],
    catalog: dict[str, Any] | None,
    depth: int,
    visited: set[str] | None,
) -> bool:
    """Returns whether a local `$ref` on `schema` leads to a non-`none` URL mark."""
    if catalog is None:
        return False
    ref = schema.get("$ref")
    if not isinstance(ref, str) or not ref.startswith("#/"):
        return False
    seen = visited if visited is not None else set()
    if ref in seen:
        return False
    target = _resolve_local_ref(catalog, ref)
    return _contains_url_mark(target, catalog, depth + 1, False, seen | {ref})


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
    if not is_map:
        if URL_CONTEXT_KEYWORD in schema and schema[URL_CONTEXT_KEYWORD] != "none":
            return True
        if _ref_contains_url_mark(schema, catalog, depth, visited):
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


def _ref_has_url_context(
    catalog: dict[str, Any],
    schema: dict[str, Any],
    seen: set[str] | None,
) -> bool:
    """Returns whether a local `$ref` on `schema` carries `x-a2ui-url-context`."""
    ref = schema.get("$ref")
    if not isinstance(ref, str) or not ref.startswith("#/"):
        return False
    visited = seen if seen is not None else set()
    if ref in visited:
        return False
    target = _resolve_local_ref(catalog, ref)
    return _has_url_context(catalog, target, visited | {ref})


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
    if _ref_has_url_context(catalog, schema, seen):
        return True
    for keyword in _COMBINATOR_KEYWORDS:
        branches = schema.get(keyword)
        if isinstance(branches, list) and any(
            _has_url_context(catalog, branch, seen) for branch in branches
        ):
            return True
    return False


class _CatalogUrlChecker:
    """Walks a catalog document and collects URL annotation problems."""

    def __init__(self, catalog: dict[str, Any]) -> None:
        self._catalog = catalog
        self._problems: list[str] = []
        self._reported: set[str] = set()

    def check(self) -> list[str]:
        components = self._catalog.get("components")
        if isinstance(components, dict):
            for component, schema in components.items():
                self._walk(schema, component, "", set())
        defs = self._catalog.get("$defs")
        if isinstance(defs, dict) and isinstance(defs.get("theme"), dict):
            self._walk(defs["theme"], "theme", "", set())
        for key in ("$defs", "definitions"):
            if isinstance(self._catalog.get(key), dict):
                self._scan_definitions(self._catalog[key], key, 0, True)
        return self._problems

    def _report(self, key: str, message: str) -> None:
        if key not in self._reported:
            self._reported.add(key)
            self._problems.append(message)

    def _check_unknown_mark(self, schema: dict[str, Any], label: str) -> None:
        if URL_CONTEXT_KEYWORD not in schema:
            return
        mark = schema[URL_CONTEXT_KEYWORD]
        if not isinstance(mark, str) or mark not in URL_CONTEXT_VALUES:
            self._report(
                label,
                f"{label}: unknown {URL_CONTEXT_KEYWORD} value {json.dumps(mark)}",
            )

    def _check_unsupported_keywords(self, schema: dict[str, Any], prefix: str) -> None:
        for keyword in _UNSUPPORTED_URL_KEYWORDS:
            if _contains_url_mark(
                schema.get(keyword),
                self._catalog,
                0,
                keyword == "patternProperties",
            ):
                label = f"{prefix}.{keyword}"
                self._report(
                    label,
                    f"{label}: {URL_CONTEXT_KEYWORD} is not supported under {keyword}",
                )

    def _check_property(self, prop: Any, component: str, path: str, name: str) -> None:
        if _has_url_context(self._catalog, prop):
            return
        if not looks_like_url_property(name) or not _may_hold_string(prop):
            return
        label = f"{component}.{path}"
        self._report(label, f"{label}: no {URL_CONTEXT_KEYWORD}")

    # Each `$ref` is followed once per component, under the first path that
    # reaches it. Following it again on every path would repeat its problems
    # and take time exponential in the depth of shared definitions.
    def _walk(self, schema: Any, component: str, path: str, seen: set[str]) -> None:
        if not isinstance(schema, dict):
            return
        label = f"{component}.{path}" if path else component
        self._check_unknown_mark(schema, label)
        ref = schema.get("$ref")
        if isinstance(ref, str) and ref not in seen:
            seen.add(ref)
            self._walk(_resolve_local_ref(self._catalog, ref), component, path, seen)
        self._walk_combinators(schema, component, path, seen)
        self._walk_properties(schema, component, path, seen)
        self._walk_containers(schema, component, path, seen)
        self._check_unsupported_keywords(schema, label)

    def _walk_combinators(
        self, schema: dict[str, Any], component: str, path: str, seen: set[str]
    ) -> None:
        for keyword in _COMBINATOR_KEYWORDS:
            branches = schema.get(keyword)
            if isinstance(branches, list):
                for branch in branches:
                    self._walk(branch, component, path, seen)

    def _walk_properties(
        self, schema: dict[str, Any], component: str, path: str, seen: set[str]
    ) -> None:
        properties = schema.get("properties")
        if not isinstance(properties, dict):
            return
        for name, prop in properties.items():
            prop_path = f"{path}.{name}" if path else name
            self._check_property(prop, component, prop_path, name)
            self._walk(prop, component, prop_path, seen)

    def _walk_containers(
        self, schema: dict[str, Any], component: str, path: str, seen: set[str]
    ) -> None:
        items = schema.get("items")
        if isinstance(items, dict):
            self._walk(items, component, f"{path}[]", seen)
        additional = schema.get("additionalProperties")
        if isinstance(additional, dict):
            add_path = f"{path}.*" if path else "*"
            self._walk(additional, component, add_path, seen)

    # Shared definitions may hold a bad or unsupported mark that no component path reaches.
    def _scan_definitions(
        self, value: Any, label: str, depth: int, is_map: bool = False
    ) -> None:
        if depth > 64:
            return
        if isinstance(value, list):
            for i, item in enumerate(value):
                self._scan_definitions(item, f"{label}[{i}]", depth + 1)
            return
        if not isinstance(value, dict):
            return
        if not is_map:
            self._check_unknown_mark(value, label)
            self._check_unsupported_keywords(value, label)
        for key, child in value.items():
            if label == "$defs" and key == "theme":
                continue
            if not is_map and (
                key in _DATA_KEYWORDS or key in _UNSUPPORTED_URL_KEYWORDS
            ):
                continue
            self._scan_definitions(
                child,
                f"{label}.{key}",
                depth + 1,
                not is_map and key in _SCHEMA_MAP_KEYWORDS,
            )


def find_url_annotation_problems(catalog: dict[str, Any]) -> list[str]:
    """Lists the component and theme properties of a catalog with a missing or bad mark.

    Walks every component's properties and `$defs.theme`, following local
    `$ref`s, `allOf`, `anyOf`, `oneOf`, nested object `properties`, array
    `items`, and `additionalProperties`. A property is reported when its name
    looks like a URL, its schema may hold a string, and it has no
    `x-a2ui-url-context`. A mark with a value other than `media`, `navigation`,
    `embed`, or `none` is reported wherever it appears, and so is any mark
    under `patternProperties`, `unevaluatedProperties`, or `prefixItems`, which
    catalog loaders reject.

    Args:
      catalog: The catalog document.

    Returns:
      One message per problem, such as
      `ProductCard.imageUrl: no x-a2ui-url-context`, in document order.
    """
    return _CatalogUrlChecker(catalog).check()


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
            "Fail when a component or theme property whose name looks like a"
            f" URL has no {URL_CONTEXT_KEYWORD} annotation."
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
