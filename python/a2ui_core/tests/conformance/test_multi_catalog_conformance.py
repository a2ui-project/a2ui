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

"""Runs `select_catalog` cases from `core/multi_catalog.yaml`.

`validate` cases in `core/multi_catalog.yaml` run in
`test_validator_conformance.py`.
"""

from __future__ import annotations

from typing import Any

import pytest

from a2ui.core.catalog import Catalog, CatalogApi
from a2ui.core.common import to_canonical_version
from a2ui.core.exceptions import A2uiCatalogError
from a2ui.core.resolution import DataContext
from a2ui.core.state import ComponentModel, SurfaceModel

from .errors import assert_raises
from .harness import (
    CASE_METADATA_KEYS,
    Handler,
    assert_handlers_cover,
    assert_known_keys,
    case_ids,
    current_case_key,
    module_cases,
    run_conformance_case,
)


_SELECT_CATALOG_CASE_KEYS: frozenset[str] = CASE_METADATA_KEYS | frozenset({
    "action",
    "args",
    "catalog",
    "expectError",
    "expectSelected",
})


_SELECT_CATALOG_ARGS_KEYS: frozenset[str] = frozenset({
    "catalogs",
    "components",
    "functionCall",
    "surface",
})


_SELECT_CATALOG_SURFACE_KEYS: frozenset[str] = frozenset({
    "defaultCatalogId",
    "id",
    "supportedCatalogIds",
})


_SELECT_CATALOG_FUNCTION_CALL_KEYS: frozenset[str] = frozenset({
    "@call",
    "args",
    "call",
    "catalogId",
})


def _build_select_catalog_surface(
    args: dict[str, Any], surface_args: dict[str, Any]
) -> tuple[str, CatalogApi, dict[str, CatalogApi], SurfaceModel]:
    s_id = surface_args.get("id", "main_surface")
    default_cat_id = surface_args.get("defaultCatalogId", "basic")

    catalogs_dict: dict[str, CatalogApi] = {}
    if "catalogs" in args and isinstance(args["catalogs"], dict):
        for cat_id, cat_def in args["catalogs"].items():
            p_ver = cat_def.get("protocolVersion", "1.0")
            catalogs_dict[cat_id] = Catalog(
                catalog_id=cat_id,
                protocol_version=p_ver,
            )
    else:
        for cat_id in surface_args.get("supportedCatalogIds", [default_cat_id]):
            catalogs_dict[cat_id] = Catalog(
                catalog_id=cat_id,
                protocol_version="1.0",
            )

    default_cat = catalogs_dict.get(
        default_cat_id,
        Catalog(catalog_id=default_cat_id, protocol_version="1.0"),
    )
    surface = SurfaceModel(
        surface_id=s_id,
        default_catalog=default_cat,
        available_catalogs=catalogs_dict,
    )
    return s_id, default_cat, catalogs_dict, surface


def _select_catalog_for_components(
    components: dict[str, Any],
    s_id: str,
    default_cat: CatalogApi,
    catalogs_dict: dict[str, CatalogApi],
    surface: SurfaceModel,
    check_version_mismatch: bool,
) -> str | None:
    last_selected: str | None = None
    for c_id, c_data in components.items():
        comp_cat_id = c_data.get("catalogId")
        if comp_cat_id:
            if comp_cat_id not in catalogs_dict:
                raise A2uiCatalogError(
                    f"Catalog '{comp_cat_id}' is not supported by surface '{s_id}'."
                )
            comp_cat = catalogs_dict[comp_cat_id]
            if check_version_mismatch:
                def_ver = getattr(default_cat, "protocol_version", None)
                cat_ver = getattr(comp_cat, "protocol_version", None)
                if (
                    def_ver
                    and cat_ver
                    and (to_canonical_version(def_ver) or def_ver)
                    != (to_canonical_version(cat_ver) or cat_ver)
                ):
                    raise A2uiCatalogError(
                        f"Component '{c_id}' catalog protocol version {cat_ver}"
                        f" mismatches default catalog protocol version {def_ver}."
                    )
        else:
            comp_cat = default_cat
        last_selected = comp_cat.catalog_id
        comp_model = ComponentModel(
            c_id, c_data.get("component", "Box"), catalog=comp_cat
        )
        surface.components_model.add_component(comp_model)
    return last_selected


def _run_select_catalog_error_case(
    args: dict[str, Any],
    s_id: str,
    default_cat: Any,
    catalogs_dict: dict[str, Any],
    surface: SurfaceModel,
) -> None:
    def_ver = getattr(default_cat, "protocol_version", None)
    for cat_id, cat in catalogs_dict.items():
        cat_ver = getattr(cat, "protocol_version", None)
        if (
            def_ver
            and cat_ver
            and (to_canonical_version(def_ver) or def_ver)
            != (to_canonical_version(cat_ver) or cat_ver)
        ):
            raise A2uiCatalogError(
                f"Protocol version mismatch: cannot mix catalog '{cat_id}'"
                f" ({cat_ver}) with surface version {def_ver}."
            )

    if "components" in args:
        _select_catalog_for_components(
            args["components"],
            s_id,
            default_cat,
            catalogs_dict,
            surface,
            check_version_mismatch=True,
        )
    elif "functionCall" in args:
        fn_call = args["functionCall"]
        ctx = DataContext(surface=surface, path="/")
        ctx._execute_function(
            fn_call.get("@call") or fn_call["call"],
            fn_call.get("args", {}),
            catalog_id=fn_call.get("catalogId"),
        )


def validate_select_catalog_case(case: dict[str, Any]) -> None:
    assert_known_keys(case, _SELECT_CATALOG_CASE_KEYS, "case key")
    assert (
        "expectError" in case or "expectSelected" in case
    ), "select_catalog case requires 'expectError' or 'expectSelected'"
    args = case.get("args", {})
    assert_known_keys(args, _SELECT_CATALOG_ARGS_KEYS, "args key")
    surface_args = args.get("surface", {})
    assert_known_keys(surface_args, _SELECT_CATALOG_SURFACE_KEYS, "args.surface key")
    if isinstance(args.get("functionCall"), dict):
        assert_known_keys(
            args["functionCall"],
            _SELECT_CATALOG_FUNCTION_CALL_KEYS,
            "args.functionCall key",
        )

    s_id, default_cat, catalogs_dict, surface = _build_select_catalog_surface(
        args, surface_args
    )
    expect_err = case.get("expectError")

    if expect_err:
        with assert_raises(expect_err):
            _run_select_catalog_error_case(
                args, s_id, default_cat, catalogs_dict, surface
            )
    elif "components" in args:
        last_selected = _select_catalog_for_components(
            args["components"],
            s_id,
            default_cat,
            catalogs_dict,
            surface,
            check_version_mismatch=False,
        )
        assert last_selected == case["expectSelected"]
    elif "functionCall" in args:
        fn_cat_id = args["functionCall"].get("catalogId")
        if fn_cat_id:
            if fn_cat_id not in catalogs_dict:
                raise A2uiCatalogError(f"Catalog not found: {fn_cat_id}")
            selected = catalogs_dict[fn_cat_id].catalog_id
        else:
            assert surface.default_catalog is not None
            selected = surface.default_catalog.catalog_id
        assert selected == case["expectSelected"]
    else:
        pytest.fail(
            "select_catalog case requires 'components' or 'functionCall' in"
            f" {current_case_key()}"
        )


HANDLERS: dict[str, Handler] = {
    "select_catalog": validate_select_catalog_case,
}
CASES = module_cases(__file__)


def test_handlers_cover_suite_actions() -> None:
    assert_handlers_cover(__file__, HANDLERS)


@pytest.mark.parametrize("test_id, rel_path, case", CASES, ids=case_ids(CASES))
def test_conformance_suite(test_id: str, rel_path: str, case: dict[str, Any]) -> None:
    run_conformance_case(test_id, rel_path, case, HANDLERS)
