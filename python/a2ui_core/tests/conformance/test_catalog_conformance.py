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

"""Runs `core/catalog.yaml`: loading, deriving and serializing catalogs."""

from __future__ import annotations

import glob
import json
import os
from typing import Any

import pytest
import yaml

from a2ui.core.basic_catalog import v0_8, v0_9, v1_0
from a2ui.core.catalog import Catalog, CatalogApi
from a2ui.core.common import to_canonical_version
from a2ui.core.exceptions import A2uiValidationError
from a2ui.core.validation import PayloadValidator

from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    CONFORMANCE_ROOT,
    CORE_DIR,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    module_cases,
    resolve_catalog_id,
    resolve_protocol_version,
    run_conformance_case,
)


def _collect_refs(node: Any) -> list[str]:
    """Every `$ref` value in a schema, in document order."""
    if isinstance(node, dict):
        refs = [node["$ref"]] if isinstance(node.get("$ref"), str) else []
        for value in node.values():
            refs.extend(_collect_refs(value))
        return refs
    if isinstance(node, list):
        return [ref for item in node for ref in _collect_refs(item)]
    return []


def _assert_self_contained(schema: dict[str, Any]) -> None:
    """Asserts that every `$ref` in the schema resolves within the schema."""
    refs = _collect_refs(schema)
    assert refs, "Catalog schema contains no references at all."
    for ref in refs:
        assert ref.startswith("#"), f"Reference '{ref}' leaves the catalog document."
        target: Any = schema
        for token in ref[1:].split("/")[1:]:
            token = token.replace("~1", "/").replace("~0", "~")
            assert (
                isinstance(target, dict) and token in target
            ), f"Reference '{ref}' does not resolve within the catalog document."
            target = target[token]


# The `expect` keys a from_json case may use (FromJsonExpect in
# conformance/conformance_schema.json). An unknown key fails the case rather
# than being silently ignored.
_FROM_JSON_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "catalogFile",
    "catalogId",
    "catalogPath",
    "catalogSchema",
    "expect",
    "expectError",
    "protocolVersion",
    "schema",
})


_FROM_JSON_EXPECT_KEYS = frozenset({
    "catalogId",
    "componentMetadata",
    "components",
    "functions",
    "invalidComponents",
    "matchesBuiltinCatalog",
    "protocolVersion",
    "selfContained",
    "theme",
    "validComponents",
})


# Component fields every component carries, which `matchesBuiltinCatalog`
# ignores when it compares component shapes.
_COMPONENT_ENVELOPE_FIELDS = frozenset({"id", "component"})


def _resolve_local_ref(document: dict[str, Any], ref: str) -> Any:
    """The node a local `#/...` reference points to within `document`."""
    target: Any = document
    for token in ref[1:].split("/")[1:]:
        target = target[token.replace("~1", "/").replace("~0", "~")]
    return target


def _schema_shape(
    document: dict[str, Any], schema: Any, seen: frozenset[str] = frozenset()
) -> tuple[set[str], set[str]]:
    """The property and required names a component schema declares.

    Merges the members of an `allOf` and follows local references, so a
    schema that composes the component envelope with its own properties
    yields the same names as one that lists them all directly.
    """
    properties: set[str] = set()
    required: set[str] = set()
    if not isinstance(schema, dict):
        return properties, required
    properties |= set(schema.get("properties") or {})
    required |= set(schema.get("required") or [])
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.startswith("#") and ref not in seen:
        props, req = _schema_shape(
            document, _resolve_local_ref(document, ref), seen | {ref}
        )
        properties |= props
        required |= req
    for member in schema.get("allOf") or []:
        props, req = _schema_shape(document, member, seen)
        properties |= props
        required |= req
    return properties, required


def _component_shapes(catalog: CatalogApi) -> dict[str, dict[str, list[str]]]:
    """Each component's property and required names, without the envelope."""
    document = catalog.validation_schema
    shapes = {}
    for name, schema in (document.get("components") or {}).items():
        properties, required = _schema_shape(document, schema)
        shapes[name] = {
            "properties": sorted(properties - _COMPONENT_ENVELOPE_FIELDS),
            "required": sorted(required - _COMPONENT_ENVELOPE_FIELDS),
        }
    return shapes


def _function_signatures(catalog: CatalogApi) -> dict[str, dict[str, Any]]:
    """Each catalog function's returnType, allowedCallers and activation.

    Protocol system functions such as `@index`, which a built-in catalog
    registers for evaluation but which are not catalog functions, are left out.
    """
    return {
        name: {
            "returnType": fn.return_type,
            "allowedCallers": fn.allowed_callers,
            "requiresUserActivation": fn.requires_user_activation,
        }
        for name, fn in catalog.functions.items()
        if not name.startswith("@")
    }


def _assert_matches_builtin_catalog(loaded: CatalogApi) -> None:
    """Asserts that a loaded catalog is equivalent to the SDK's own one.

    Implements `matchesBuiltinCatalog` (FromJsonExpect in
    conformance/conformance_schema.json) and skips the case when the SDK has
    no implementation of a catalog with the loaded catalogId.
    """
    builtin = sdk_catalog(loaded.catalog_id)
    if builtin is None:
        pytest.skip(f"The SDK has no built-in catalog {loaded.catalog_id!r}.")
    assert loaded.catalog_id == builtin.catalog_id
    assert to_canonical_version(str(loaded.protocol_version)) == to_canonical_version(
        str(builtin.protocol_version)
    ), "protocolVersion mismatch"
    assert _component_shapes(loaded) == _component_shapes(builtin), "Component mismatch"
    assert _function_signatures(loaded) == _function_signatures(
        builtin
    ), "Function mismatch"


def _assert_from_json_expectations(cat: CatalogApi, expected: dict[str, Any]) -> None:
    assert_known_keys(expected, _FROM_JSON_EXPECT_KEYS, "expect key")
    if "catalogId" in expected:
        assert cat.catalog_id == expected["catalogId"]
    if "protocolVersion" in expected:
        assert cat.protocol_version == expected["protocolVersion"]
    if isinstance(expected.get("components"), (list, dict)):
        for comp_name in expected["components"]:
            assert cat.get_component(comp_name) is not None
    if isinstance(expected.get("functions"), list):
        for fn_name in expected["functions"]:
            assert cat.get_function(fn_name) is not None
    if isinstance(expected.get("componentMetadata"), dict):
        for comp_name, exp_meta in expected["componentMetadata"].items():
            comp_api = cat.get_component(comp_name)
            assert comp_api is not None
            assert comp_api.metadata == exp_meta
    if expected.get("selfContained"):
        _assert_self_contained(cat.validation_schema)
    if expected.get("matchesBuiltinCatalog"):
        _assert_matches_builtin_catalog(cat)
    _assert_from_json_component_samples(cat, expected)


def _assert_from_json_component_samples(
    cat: CatalogApi, expected: dict[str, Any]
) -> None:
    if "validComponents" not in expected and "invalidComponents" not in expected:
        return
    validator = PayloadValidator(cat)
    for component in expected.get("validComponents", []):
        validator.validate_component(component)
    for component in expected.get("invalidComponents", []):
        with pytest.raises(A2uiValidationError):
            validator.validate_component(component)


def validate_from_json_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _FROM_JSON_CASE_KEYS, "case key")
    c_path = case.get("catalogPath")
    if c_path:
        full_p = os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", c_path))
        with open(full_p, "r", encoding="utf-8") as f:
            c_schema = json.load(f)
    else:
        c_schema = (
            case.get("catalogSchema")
            or case.get("catalog")
            or case.get("schema")
            or case
        )
    c_id = resolve_catalog_id(case) or (c_schema.get("catalogId") if c_path else None)
    p_ver = resolve_protocol_version(case)
    expect_err = case.get("expectError")

    if expect_err:
        with assert_raises(expect_err):
            Catalog.from_json(c_schema, catalog_id=c_id, protocol_version=p_ver)
    else:
        cat = Catalog.from_json(c_schema, catalog_id=c_id, protocol_version=p_ver)
        _assert_from_json_expectations(cat, case.get("expect", {}))


# The `expect` keys a `derive` case may use (`DeriveExpect` in
# conformance_schema.json).
_DERIVE_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalog",
    "catalogFile",
    "catalogId",
    "catalogPath",
    "catalogSchema",
    "expect",
    "expectError",
    "protocolVersion",
    "schema",
})


_DERIVE_ARGS_KEYS: frozenset[str] = frozenset({
    "catalogId",
    "components",
    "functions",
    "instructions",
})


_DERIVE_EXPECT_KEYS = frozenset({
    "absentKeys",
    "catalogId",
    "components",
    "functions",
    "instructions",
    "protocolVersion",
    "theme",
})


def _derive_entries(
    args: dict[str, Any], document: dict[str, Any], kind: str
) -> list[Any] | None:
    # A map with one key is a new entry, built by loading it into a
    # catalog of the source's version.
    listed = args.get(kind)
    if listed is None:
        return None
    picked: list[Any] = []
    for item in listed:
        if isinstance(item, str):
            picked.append(item)
            continue
        [(name, definition)] = item.items()
        holder = Catalog.from_json({
            "catalogId": "conformance:derive-entries",
            "protocolVersion": document.get("protocolVersion"),
            kind: {name: definition},
        })
        picked.append(getattr(holder, kind)[name])
    return picked


def _assert_derived_catalog(derived: CatalogApi, expected: dict[str, Any]) -> None:
    assert_known_keys(expected, _DERIVE_EXPECT_KEYS, "expect key")
    out = derived.to_json()
    if "catalogId" in expected:
        assert derived.catalog_id == expected["catalogId"]
    if "protocolVersion" in expected:
        assert to_canonical_version(derived.protocol_version) == to_canonical_version(
            expected["protocolVersion"]
        )
    for kind in ("components", "functions"):
        if kind not in expected:
            continue
        listed = expected[kind]
        assert sorted(getattr(derived, kind)) == sorted(listed), f"{kind} mismatch"
        if isinstance(listed, dict):
            for name, definition in listed.items():
                assert normalize_set_keywords(
                    out[kind][name]
                ) == normalize_set_keywords(definition), f"{kind} '{name}' differs"
    if "theme" in expected:
        assert normalize_set_keywords(out.get("theme")) == normalize_set_keywords(
            expected["theme"]
        )
    if "instructions" in expected:
        assert out.get("instructions") == expected["instructions"]
    for key in expected.get("absentKeys", []):
        assert key not in out, f"Expected to_json() to carry no '{key}'"


def validate_derive_case(case: dict[str, Any]) -> None:
    """Runs a `derive` case.

    Loads the source catalog with `from_json`, derives a catalog from it, and
    checks the derived catalog and its `to_json()` document.
    """
    assert_known_keys(case, _DERIVE_CASE_KEYS, "case key")
    assert (
        "expect" in case or "expectError" in case
    ), "derive case requires 'expect' or 'expectError'"
    document, _ = _load_case_catalog(case)
    source = Catalog.from_json(document)
    args = case["args"]
    assert_known_keys(args, _DERIVE_ARGS_KEYS, "args key")

    def derive() -> CatalogApi:
        return source.derive(
            catalog_id=args["catalogId"],
            components=_derive_entries(args, document, "components"),
            functions=_derive_entries(args, document, "functions"),
            instructions=args.get("instructions"),
        )

    if "expectError" in case:
        with assert_raises(case["expectError"]):
            derive()
        return

    _assert_derived_catalog(derive(), case["expect"])


def normalize_set_keywords(node: Any) -> Any:
    """Sorts the values of keywords whose order has no meaning.

    `enum` values and `required` names form sets. The generated models may
    emit them in another order, for example because `typing` caches `Literal`
    unions regardless of their values' order.
    """
    if isinstance(node, list):
        return [normalize_set_keywords(item) for item in node]
    if not isinstance(node, dict):
        return node
    normalized = {key: normalize_set_keywords(value) for key, value in node.items()}
    for keyword in ("enum", "required"):
        # Inside `properties`, a property with this name holds a schema object.
        values = normalized.get(keyword)
        if isinstance(values, list):
            normalized[keyword] = sorted(values, key=json.dumps)
    return normalized


def sdk_catalog(catalog_id: Any) -> CatalogApi | None:
    """Returns the SDK's own implementation of a published catalog, if any.

    The SDK implements the basic catalog of each protocol version with
    generated models. A catalog with any other id has no such implementation.
    """
    from a2ui.core.basic_catalog import v0_8, v0_9, v1_0

    for module in (v0_8, v0_9, v1_0):
        catalog = module.BasicCatalog()
        if catalog.catalog_id == catalog_id:
            return catalog
    return None


def _load_case_catalog(case: dict[str, Any]) -> tuple[Any, str | None]:
    """Returns the catalog document of a case and the path it was read from."""
    c_path = case.get("catalogPath") or case.get("catalogFile")
    if c_path:
        full_p = os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", c_path))
        with open(full_p, "r", encoding="utf-8") as f:
            return json.load(f), c_path
    return (
        case.get("catalogSchema") or case.get("catalog") or case.get("schema") or case
    ), None


_VALIDATION_SCHEMA_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "catalogFile",
    "catalogId",
    "catalogPath",
    "catalogSchema",
    "expectError",
    "expectFile",
    "protocolVersion",
    "schema",
})


def validate_validation_schema_case(case: dict[str, Any]) -> None:
    """Runs a `validation_schema` case against its golden artifact.

    `catalog.validation_schema` must equal the JSON file that `expectFile`
    names, ignoring object key order, which Python dicts ignore already, and
    the order of `enum` values and `required` names.
    """
    assert_known_keys(case, _VALIDATION_SCHEMA_CASE_KEYS, "case key")
    p_ver = resolve_protocol_version(case)
    c_schema, _ = _load_case_catalog(case)
    c_id = (
        resolve_catalog_id(case)
        or (c_schema.get("catalogId") if isinstance(c_schema, dict) else None)
        or "https://a2ui.org/catalogs/basic"
    )
    # The catalog is always loaded with `from_json`, a `catalogPath` too, even
    # when the SDK implements that catalog itself.
    expect_err = case.get("expectError")
    if expect_err:
        with assert_raises(expect_err):
            Catalog.from_json(
                c_schema, catalog_id=c_id, protocol_version=p_ver
            ).validation_schema
        return
    cat = Catalog.from_json(c_schema, catalog_id=c_id, protocol_version=p_ver)

    expect_file = case.get("expectFile")
    assert expect_file, "validation_schema cases require expectFile or expectError"
    golden_path = os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", expect_file))
    with open(golden_path, "r", encoding="utf-8") as f:
        expected = json.load(f)
    assert normalize_set_keywords(cat.validation_schema) == normalize_set_keywords(
        expected
    ), f"validation_schema differs from {expect_file}"


_ROUND_TRIP_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "catalog",
    "catalogFile",
    "catalogId",
    "catalogPath",
    "catalogSchema",
    "protocolVersion",
    "schema",
})


def validate_round_trip_case(case: dict[str, Any]) -> None:
    """Runs a `round_trip` case: `from_json(c).to_json()` equals `c`.

    The document is always loaded with `from_json`, even when the SDK
    implements the catalog itself. A case-level `catalogId` overrides a
    document that declares none, and must not appear in the output. The
    comparison ignores key order, which Python dicts ignore already, and the
    order of `enum` and `required`.
    """
    assert_known_keys(case, _ROUND_TRIP_CASE_KEYS, "case key")
    document, _ = _load_case_catalog(case)
    p_ver = resolve_protocol_version(case)
    c_id = resolve_catalog_id(case)

    out = Catalog.from_json(document, catalog_id=c_id, protocol_version=p_ver).to_json()
    assert normalize_set_keywords(out) == normalize_set_keywords(document)

    again = Catalog.from_json(out, catalog_id=c_id, protocol_version=p_ver).to_json()
    assert normalize_set_keywords(again) == normalize_set_keywords(out)


def builtin_catalog(name: str, protocol_version: str | None) -> CatalogApi | None:
    """Returns the SDK's own implementation of a named catalog, if any.

    The SDK implements the basic catalog of v0.8, v0.9 and v1.0.
    """
    if name != "basic" or protocol_version is None:
        return None
    modules = {"0.8": v0_8, "0.9": v0_9, "1.0": v1_0}
    module = modules.get(to_canonical_version(protocol_version))
    return module.BasicCatalog() if module is not None else None


_TO_JSON_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "builtinCatalog",
    "catalog",
    "catalogFile",
    "catalogId",
    "catalogPath",
    "catalogSchema",
    "expectFile",
    "protocolVersion",
    "schema",
})


def validate_to_json_case(case: dict[str, Any]) -> None:
    """Runs a `to_json` case: `catalog.to_json()` equals `expectFile`.

    A `builtinCatalog` case serializes the SDK's own implementation for the
    case's protocol version, and is skipped if the SDK has none. Other cases
    load `catalogPath` or `catalog` with `from_json`. The comparison ignores
    key order and the order of `enum` and `required`.
    """
    assert_known_keys(case, _TO_JSON_CASE_KEYS, "case key")
    p_ver = resolve_protocol_version(case)
    builtin_name = case.get("builtinCatalog")
    if builtin_name:
        cat = builtin_catalog(builtin_name, p_ver)
        if cat is None:
            pytest.skip(f"The SDK has no built-in {builtin_name} catalog for {p_ver}.")
    else:
        document, _ = _load_case_catalog(case)
        cat = Catalog.from_json(
            document, catalog_id=resolve_catalog_id(case), protocol_version=p_ver
        )

    expect_file = case["expectFile"]
    with open(
        os.path.abspath(os.path.join(CONFORMANCE_ROOT, "../", expect_file)),
        "r",
        encoding="utf-8",
    ) as f:
        expected = json.load(f)
    assert normalize_set_keywords(cat.to_json()) == normalize_set_keywords(
        expected
    ), f"to_json differs from {expect_file}"


def test_catalog_conformance_covers_published_catalogs() -> None:
    """Every published catalog has a from_json selfContained case in catalog.yaml."""
    repo_root = os.path.abspath(os.path.join(CONFORMANCE_ROOT, ".."))
    published = sorted(
        os.path.relpath(path, repo_root).replace(os.sep, "/")
        for pattern in (
            "specification/*/catalogs/*/catalog.json",
            "catalogs/*/v*/catalog.json",
        )
        for path in glob.glob(os.path.join(repo_root, pattern))
    )
    assert published, f"No published catalogs found under {repo_root}"
    with open(os.path.join(CORE_DIR, "catalog.yaml"), "r", encoding="utf-8") as f:
        cases = yaml.safe_load(f)
    covered = {
        case["catalogPath"]
        for case in cases
        if case.get("action") == "from_json"
        and "catalogPath" in case
        and (case.get("expect") or {}).get("selfContained") is True
    }
    missing = [path for path in published if path not in covered]
    assert not missing, (
        "Published catalogs without a from_json selfContained case in"
        f" conformance/core/catalog.yaml: {missing}"
    )


HANDLERS: dict[str, Handler] = {
    "derive": validate_derive_case,
    "from_json": validate_from_json_case,
    "round_trip": validate_round_trip_case,
    "to_json": validate_to_json_case,
    "validation_schema": validate_validation_schema_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
