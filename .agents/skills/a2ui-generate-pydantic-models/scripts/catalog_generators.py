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

"""Pydantic v2 code generators for Basic Catalog definitions (components, function_apis, styles)."""

import os
from typing import Any
from engine import PydanticCodegen, _docstring_literal, _is_docstring_safe, python_literal
from utils import (
    FILE_HEADER,
    extract_exported_symbols,
    find_common_refs,
    get_base_common_symbols,
    get_schema_dependencies,
    to_pascal_case,
    to_snake_case,
    topological_sort_defs,
    version_to_underscore,
)


def _style_owned_theme_def(catalog_data: dict[str, Any]) -> str | None:
    """Returns the `$defs` key (`'theme'` or `'Theme'`) owned by `styles.py`, if any.

    A theme def that an entry or another `$defs` entry references stays in
    `components.py`.

    Raises:
        ValueError: If an entry or another `$defs` entry references lowercase
            `$defs.theme`, which `Catalog.from_json` always reads as the
            catalog theme.
    """
    styles_spec = catalog_data.get("styles")
    if isinstance(styles_spec, dict) and styles_spec:
        return None
    defs = catalog_data.get("$defs", {})
    for key in ("theme", "Theme"):
        if not isinstance(defs.get(key), dict):
            continue
        users = [
            catalog_data.get("components"),
            catalog_data.get("functions"),
            *(v for k, v in defs.items() if k != key),
        ]
        if key not in get_schema_dependencies(users):
            return key
        if key == "theme":
            raise ValueError(
                "An entry or another $defs entry references $defs.theme, which"
                " Catalog reserves for the catalog theme, so the generator"
                " cannot model it as a def."
            )
    return None


def generate_basic_catalog_components(
    version: str,
    catalog_data: dict[str, Any],
    common_data: dict[str, Any] | None = None,
) -> str:
    """Generates components.py content.

    With common types (v0.9 and later), the models follow the specification
    closely enough that `Catalog.validation_schema` and `Catalog.to_json`
    derive the specification's schemas from them. Without them (v0.8), the
    models keep the document's nested objects, so `Catalog.to_json` rebuilds
    the v0.8 document.
    """
    codegen = PydanticCodegen(version)
    spec_faithful = bool(common_data)
    codegen.schema_defaults = spec_faithful
    codegen.spec_fidelity = spec_faithful
    # Without common types (v0.8), the models keep what the catalog document
    # says about its nested objects, so `Catalog.to_json` rebuilds it.
    codegen.document_fidelity = not spec_faithful
    dir_name = version_to_underscore(version)
    common_defs = common_data.get("$defs", {}) if common_data else {}
    common_def_names = set(common_defs.keys())
    all_defs = dict(common_defs)
    all_defs.update(catalog_data.get("$defs", {}))

    referenced_common = find_common_refs(
        catalog_data, common_def_names, common_defs=common_defs
    )
    base_symbols = set(get_base_common_symbols())
    common_imports_set = (referenced_common & common_def_names) | (
        base_symbols & (common_def_names | base_symbols)
    )
    common_imports = sorted(list(common_imports_set))

    import_lines = [f"    {ci}," for ci in common_imports]
    common_module_path = (
        f"...schema.{dir_name}.common_types"
        if common_data
        else "...schema.common_types"
    )
    common_import_stmt = (
        f"from {common_module_path} import (\n" + "\n".join(import_lines) + "\n)"
    )

    names = []
    defs = catalog_data.get("$defs", {})
    style_theme_def = _style_owned_theme_def(catalog_data)
    custom_leaf_defs = {
        k: v
        for k, v in defs.items()
        if k not in ("anyComponent", "anyFunction", "CatalogComponentCommon")
        and k != style_theme_def
        and k not in common_def_names
        and isinstance(v, dict)
    }
    reserved_symbols: set[str] = set(common_imports_set) | {
        "CatalogComponentCommon",
        "AnyComponent",
        "BASIC_COMPONENTS",
    }
    styles_spec = catalog_data.get("styles")
    if isinstance(styles_spec, dict) and styles_spec:
        reserved_symbols.update({"Styles", "Theme"})
    elif style_theme_def is not None:
        reserved_symbols.add("Theme")
    sorted_leaf_defs = topological_sort_defs(custom_leaf_defs)
    for def_name in sorted_leaf_defs:
        sym = to_pascal_case(def_name)
        while sym in reserved_symbols:
            sym = f"{sym}Def"
        reserved_symbols.add(sym)
        codegen.local_def_symbols[def_name] = sym
    if custom_leaf_defs:
        codegen.used_helpers.add("CatalogDef")

    comp_blocks = [
        (
            f"{FILE_HEADER}\n"
            "from typing import Annotated, Any, Literal\n"
            "from pydantic import BaseModel, Field, ConfigDict\n"
            f"{common_import_stmt}\n"
            "from ...catalog.components import ModelComponentApi"
        ),
    ]

    leaf_def_blocks = []
    for def_name in sorted_leaf_defs:
        def_spec = custom_leaf_defs[def_name]
        py_sym = codegen.local_def_symbols[def_name]
        base_py_type = codegen.with_published_keywords(
            codegen.map_json_type_to_python(def_name, def_spec), def_spec
        )
        field_kwargs: list[str] = []
        if "description" in def_spec:
            field_kwargs.append(
                f"description={python_literal(def_spec['description'])}"
            )
        if "default" in def_spec:
            field_kwargs.append(
                "json_schema_extra={'default':"
                f" {python_literal(def_spec['default'])}}}"
            )
        annotations = []
        if field_kwargs:
            annotations.append(f"Field({', '.join(field_kwargs)})")
        annotations.append(f"CatalogDef({python_literal(def_name)})")
        leaf_def_blocks.append(
            f"{py_sym} = Annotated[{base_py_type}, {', '.join(annotations)}]"
        )
        names.append(py_sym)

    has_catalog_common = "CatalogComponentCommon" in defs
    base_comp_class = (
        "CatalogComponentCommon" if has_catalog_common else "ComponentCommon"
    )
    if has_catalog_common:
        comp_blocks.append(
            codegen.compile_object_def(
                "CatalogComponentCommon",
                defs["CatalogComponentCommon"],
                base_class="ComponentCommon",
            )
        )
        names.append("CatalogComponentCommon")

    any_comp_def = defs.get("anyComponent", {})
    allowed_union_components = set()
    if "oneOf" in any_comp_def:
        for it in any_comp_def["oneOf"]:
            if isinstance(it, dict) and "$ref" in it:
                ref_name = it["$ref"].split("/")[-1]
                allowed_union_components.add(f"{ref_name}Component")

    # Dynamically extract all properties defined in the base class hierarchy from the schema
    inherited_props: set[str] = {"id"}
    if "ComponentCommon" in all_defs and isinstance(all_defs["ComponentCommon"], dict):
        inherited_props.update(all_defs["ComponentCommon"].get("properties", {}).keys())
    if "CatalogComponentCommon" in all_defs and isinstance(
        all_defs["CatalogComponentCommon"], dict
    ):
        inherited_props.update(
            all_defs["CatalogComponentCommon"].get("properties", {}).keys()
        )

    components = catalog_data.get("components", {})
    comp_names = []
    component_defs = []
    for cname, cschema in components.items():
        comp_class_name = f"{cname}Component"
        comp_names.append(comp_class_name)
        props = dict(cschema.get("properties", {}))
        req = list(cschema.get("required", []))
        description = cschema.get("description", "")
        # Common types models the component composes, such as `Checkable`,
        # which become base classes when the models follow the spec.
        mixins: list[str] = []
        mixin_props: set[str] = set()
        if "allOf" in cschema:
            for sub_item in cschema["allOf"]:
                if isinstance(sub_item, dict):
                    if "$ref" in sub_item:
                        ref_key = sub_item["$ref"].split("/")[-1]
                        if (
                            ref_key not in ("ComponentCommon", "CatalogComponentCommon")
                            and ref_key in all_defs
                        ):
                            resolved_def = all_defs[ref_key]
                            if spec_faithful and ref_key in common_def_names:
                                mixins.append(ref_key)
                                mixin_props.update(resolved_def.get("properties", {}))
                                continue
                            props.update(resolved_def.get("properties", {}))
                            req.extend(resolved_def.get("required", []))
                    else:
                        props.update(sub_item.get("properties", {}))
                        req.extend(sub_item.get("required", []))
                        description = description or sub_item.get("description", "")

        # Identify discriminator property from schema if present (e.g. const: cname or enum: [cname])
        discriminator_keys = {
            k
            for k, v in props.items()
            if isinstance(v, dict)
            and (v.get("const") == cname or v.get("enum") == [cname])
        } or {"component"}
        discriminator_prop = sorted(discriminator_keys)[0]

        bases = ", ".join([base_comp_class, *mixins])
        lines = [f"class {comp_class_name}({bases}):"]
        if spec_faithful and description:
            if not _is_docstring_safe(description):
                raise ValueError(
                    f"Description of {cname} would not round-trip as a docstring:"
                    f" {description!r}"
                )
            lines.append(f"    {_docstring_literal(description)}")
        lines.append(f'    {discriminator_prop}: Literal["{cname}"] = "{cname}"')
        if mixins:
            # Pydantic merges the bases' configs in order, so a mixin the spec
            # leaves open would otherwise open the component.
            lines.append('    model_config = ConfigDict(extra="forbid")')

        skip_keys = inherited_props | discriminator_keys | mixin_props
        filtered_props = {k: v for k, v in props.items() if k not in skip_keys}
        codegen.name_context = cname
        lines.extend(codegen.compile_properties(filtered_props, req))
        component_defs.append("\n".join(lines))

    inline_names = []
    processed_inline = set()
    while len(processed_inline) < len(codegen.inline_objects):
        current_batch = [
            (k, v)
            for k, v in list(codegen.inline_objects.items())
            if k not in processed_inline
        ]
        for iname, ispec in current_batch:
            processed_inline.add(iname)
            inline_names.append(iname)
            codegen.name_context = iname.removesuffix("Item")
            prev_skip = codegen.skip_component_property
            codegen.skip_component_property = False
            try:
                comp_blocks.append(codegen.compile_object_def(iname, ispec))
            finally:
                codegen.skip_component_property = prev_skip

    comp_blocks.extend(leaf_def_blocks)
    comp_blocks.extend(component_defs)
    names.extend(inline_names)
    names.extend(comp_names)

    union_comp_names = [
        c
        for c in comp_names
        if not allowed_union_components or c in allowed_union_components
    ]
    union_str = " | ".join(union_comp_names) if union_comp_names else "Any"
    any_comp_lines = [
        f'AnyComponent = Annotated[{union_str}, Field(..., discriminator="component")]'
    ]
    names.append("AnyComponent")

    api_names = []
    api_lines = []
    for cname in comp_names:
        base = cname.replace("Component", "")
        const_name = f"{to_snake_case(base).upper()}_COMPONENT_API"
        api_lines.append(f"{const_name} = ModelComponentApi({cname})")
        api_names.append(const_name)

    basic_comp_lines = ["BASIC_COMPONENTS = ["]
    for aname in api_names:
        basic_comp_lines.append(f"    {aname},")
    basic_comp_lines.append("]")
    names.append("BASIC_COMPONENTS")
    names.extend(api_names)

    tail_sections = [
        "\n".join(any_comp_lines),
        "\n\n".join(api_lines),
        "\n".join(basic_comp_lines),
    ]
    comp_blocks.append("\n\n".join(tail_sections))
    if codegen.used_helpers:
        comp_blocks[0] += "\n" + _helpers_import(codegen.used_helpers)
    return "\n\n\n".join(b.strip() for b in comp_blocks if b.strip()) + "\n"


def _helpers_import(helpers: set[str]) -> str:
    """Returns the import of the JSON schema helpers generated code uses."""
    return f"from ...schema._json_schema import {', '.join(sorted(helpers))}"


def generate_basic_catalog_functions(
    version: str,
    catalog_data: dict[str, Any],
    common_data: dict[str, Any] | None = None,
) -> str:
    """Generates function_apis.py content.

    With common types (v0.9 and later), the models follow the specification
    closely enough that `Catalog.validation_schema` and `Catalog.to_json`
    derive the specification's schemas from them. Without them (v0.8), the
    models keep the document's nested objects, so `Catalog.to_json` rebuilds
    the v0.8 document.
    """
    codegen = PydanticCodegen(version)
    spec_faithful = bool(common_data)
    codegen.schema_defaults = spec_faithful
    codegen.spec_fidelity = spec_faithful
    dir_name = version_to_underscore(version)
    common_defs = common_data.get("$defs", {}) if common_data else {}
    common_def_names = set(common_defs.keys())
    func_blocks = []

    names = []
    functions = catalog_data.get("functions", {})
    defs = catalog_data.get("$defs", {})
    any_func_def = defs.get("anyFunction", {})
    allowed_funcs = set()
    if "oneOf" in any_func_def:
        for it in any_func_def["oneOf"]:
            if isinstance(it, dict) and "$ref" in it:
                ref_name = it["$ref"].split("/")[-1]
                allowed_funcs.add(ref_name)

    api_func_names = []
    for fname, fschema in functions.items():
        fprops = dict(fschema.get("properties", {}))
        if "allOf" in fschema:
            for sub_item in fschema["allOf"]:
                if isinstance(sub_item, dict):
                    fprops.update(sub_item.get("properties", {}))
        args_schema = fprops.get("args", {})
        args_props = dict(args_schema.get("properties", {}))
        args_req = list(args_schema.get("required", []))
        if "allOf" in args_schema:
            for sub_item in args_schema["allOf"]:
                if isinstance(sub_item, dict):
                    args_props.update(sub_item.get("properties", {}))
                    args_req.extend(sub_item.get("required", []))

        args_class_name = "None"
        if args_props:
            args_class_name = f"{to_pascal_case(fname)}Args"
            func_blocks.append(
                codegen.compile_object_def(
                    args_class_name,
                    {"properties": args_props, "required": args_req},
                    json_schema_extra=(
                        _args_schema_keywords(fname, args_schema)
                        if spec_faithful
                        else None
                    ),
                )
            )

        func_class_name = f"{to_pascal_case(fname)}Api"
        ret_type_val = fschema.get("returnType")
        if isinstance(ret_type_val, dict):
            ret_type_val = ret_type_val.get("const") or (
                ret_type_val.get("enum", [None])[0]
            )
        if not ret_type_val:
            ret_prop = fprops.get("returnType")
            if isinstance(ret_prop, str):
                ret_type_val = ret_prop
            elif isinstance(ret_prop, dict):
                ret_type_val = ret_prop.get("const") or (
                    ret_prop.get("enum", [None])[0]
                )
        if not ret_type_val:
            ret_type_val = "boolean"

        requires_user_activation = fschema.get("requiresUserActivation")
        if requires_user_activation is None:
            req_act_prop = fprops.get("requiresUserActivation")
            if isinstance(req_act_prop, bool):
                requires_user_activation = req_act_prop
            elif isinstance(req_act_prop, dict):
                const_val = req_act_prop.get("const")
                if const_val is not None:
                    requires_user_activation = const_val
                else:
                    enum_val = req_act_prop.get("enum")
                    requires_user_activation = (
                        enum_val[0]
                        if isinstance(enum_val, list) and enum_val
                        else False
                    )

        func_class_lines = [
            f"class {func_class_name}(FunctionApi):",
            f'    name = "{fname}"',
            f"    schema = {args_class_name}",
            f'    return_type = "{ret_type_val}"',
        ]
        if requires_user_activation:
            func_class_lines.append("    requires_user_activation = True")
        if spec_faithful and "description" in fschema:
            func_class_lines.append(
                f"    description = {python_literal(fschema['description'])}"
            )
        func_blocks.append("\n".join(func_class_lines))
        names.append(func_class_name)
        if not allowed_funcs or fname in allowed_funcs:
            api_func_names.append(func_class_name)

    body_text = "\n\n\n".join(b.strip() for b in func_blocks if b.strip())
    referenced_common = find_common_refs(
        functions, common_def_names, common_defs=common_defs
    )
    used_imports = ["StrictBaseModel"] + sorted(list(referenced_common))

    common_module_path = (
        f"...schema.{dir_name}.common_types"
        if common_data
        else "...schema.common_types"
    )
    typing_names = ["Any"] + [
        name for name in ("Annotated", "Literal") if f"{name}[" in body_text
    ]
    helpers = set(codegen.used_helpers)
    if "SchemaKeywords(" in body_text:
        helpers.add("SchemaKeywords")
    if "KEEP_ANY_OF_MARKER" in body_text:
        helpers.add("KEEP_ANY_OF_MARKER")
    helpers_line = f"{_helpers_import(helpers)}\n" if helpers else ""
    header = (
        f"{FILE_HEADER}\nfrom typing import {', '.join(sorted(typing_names))}\nfrom"
        " pydantic import BaseModel, Field, ConfigDict\nfrom"
        f" {common_module_path} import {', '.join(used_imports)}\n{helpers_line}from"
        " ...catalog.functions import FunctionApi\n\n\n"
    )

    return header + body_text + "\n"


def _args_schema_keywords(fname: str, args_schema: dict[str, Any]) -> str | None:
    """Returns the `json_schema_extra` of a function's args model, if needed.

    The args model closes the object with `additionalProperties: false`; the
    specification may close it with `unevaluatedProperties` instead or add an
    `anyOf` of required properties, which the model then declares with
    `SchemaKeywords`. The `anyOf` is kept as is, since its branches may
    overlap.

    Raises:
        ValueError: If the args schema uses a keyword the model cannot carry.
    """
    supported = {"type", "properties", "required", "additionalProperties"}
    object_keys = {"unevaluatedProperties", "anyOf"}
    unsupported = set(args_schema) - supported - object_keys
    if unsupported or args_schema.get("type", "object") != "object":
        raise ValueError(
            f"Unsupported args schema keywords for {fname}: {sorted(unsupported)}"
        )
    if args_schema.get("additionalProperties", False) is not False or (
        args_schema.get("unevaluatedProperties", False) is not False
    ):
        raise ValueError(f"The args of {fname} must be closed: {args_schema}")
    keywords = {k: args_schema[k] for k in args_schema if k in object_keys}
    if not keywords:
        return None
    items = [f"{python_literal(k)}: {python_literal(v)}" for k, v in keywords.items()]
    if "anyOf" in keywords:
        items.append("KEEP_ANY_OF_MARKER: True")
    drop = (
        ', drop=("additionalProperties",)'
        if "unevaluatedProperties" in keywords
        and "additionalProperties" not in args_schema
        else ""
    )
    return f"SchemaKeywords({{{', '.join(items)}}}{drop})"


def generate_basic_catalog_styles(
    version: str,
    catalog_data: dict[str, Any],
    spec_fidelity: bool = False,
) -> str | None:
    """Generates styles.py content when the catalog owns a styles or theme schema.

    Args:
        version: The protocol version.
        catalog_data: The catalog document.
        spec_fidelity: Whether the theme model keeps the specification's
            keywords (for example `format`), so its schema matches it.
    """
    defs = catalog_data.get("$defs", {})
    styles_spec = catalog_data.get("styles")
    style_theme_def = _style_owned_theme_def(catalog_data)

    if not styles_spec and style_theme_def is None:
        return None

    codegen = PydanticCodegen(version)
    codegen.schema_defaults = spec_fidelity
    codegen.spec_fidelity = spec_fidelity
    body_blocks: list[str] = []
    if styles_spec and isinstance(styles_spec, dict):
        # v0.8 styles: map of style name to schema definition (e.g. font, primaryColor)
        styles_props_schema = {
            "type": "object",
            "properties": styles_spec,
            "description": (
                styles_spec.get("description", "")
                if isinstance(styles_spec, dict)
                else ""
            ),
        }
        body_blocks.append(
            codegen.compile_object_def(
                "Styles", styles_props_schema, base_class="BaseModel"
            )
        )
        body_blocks.append("Theme = Styles")
    elif style_theme_def is not None:
        body_blocks.append(codegen.compile_object_def("Theme", defs[style_theme_def]))

    body_text = "\n\n\n".join(b.strip() for b in body_blocks if b.strip())
    typing_imports = ["Any"]
    if "Annotated[" in body_text:
        typing_imports.insert(0, "Annotated")
    header_lines = [
        FILE_HEADER,
        f"from typing import {', '.join(typing_imports)}",
        "from pydantic import BaseModel, Field, ConfigDict",
        "from ...schema.common_types import StrictBaseModel",
    ]
    if codegen.used_helpers:
        header_lines.append(_helpers_import(codegen.used_helpers).strip())

    return "\n".join(header_lines) + "\n\n\n" + body_text + "\n"


def _common_types_uris(node: Any) -> set[str]:
    """Returns the documents that a catalog's common types references name."""
    uris: set[str] = set()
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and "common_types.json#" in ref:
            uris.add(ref.partition("#")[0])
        for value in node.values():
            uris |= _common_types_uris(value)
    elif isinstance(node, list):
        for item in node:
            uris |= _common_types_uris(item)
    return uris


def _document_arguments(
    catalog_data: dict[str, Any], has_theme: bool
) -> list[tuple[str, str]]:
    """Returns the `Catalog` arguments of a catalog document's top-level fields.

    `Catalog.to_json` assembles the document from the models and these
    fields, so the basic catalog needs no copy of its published document.

    Raises:
        ValueError: If the document's common types references name more than
            one document, or its unions are not the unions of its entries.
    """
    if not catalog_data:
        return []
    args: list[tuple[str, str]] = [
        ("schema_dialect", python_literal(catalog_data.get("$schema")))
    ]
    for key, name in (("$id", "schema_id"), ("title", "title")):
        if key in catalog_data:
            args.append((name, python_literal(catalog_data[key])))
    if "description" in catalog_data:
        args.append(("description", python_literal(catalog_data["description"])))
    args.append((
        "declared_protocol_version",
        python_literal(catalog_data.get("protocolVersion")),
    ))
    if "catalogId" not in catalog_data:
        args.append(("declares_catalog_id", "False"))
    if "instructions" in catalog_data:
        args.append(("instructions", python_literal(catalog_data["instructions"])))
    uris = _common_types_uris(catalog_data)
    if len(uris) > 1:
        raise ValueError(f"Common types references name several documents: {uris}")
    if uris and uris != {"common_types.json"}:
        args.append(("common_types_uri", python_literal(uris.pop())))
    defs = catalog_data.get("$defs", {})
    if has_theme:
        location = (
            "theme"
            if "theme" in catalog_data
            else "styles"
            if "styles" in catalog_data
            else "$defs"
        )
        args.append(("theme_location", python_literal(location)))
    unions = []
    for union_name, prefix in (
        ("anyComponent", "#/components/"),
        ("anyFunction", "#/functions/"),
    ):
        if union_name not in defs:
            continue
        entries = catalog_data.get(
            "components" if union_name == "anyComponent" else "functions", {}
        )
        expected: dict[str, Any] = (
            {"oneOf": [{"$ref": f"{prefix}{name}"} for name in entries]}
            if entries
            else {"not": {}}
        )
        if entries and union_name == "anyComponent":
            expected["discriminator"] = {"propertyName": "component"}
        if defs[union_name] != expected:
            raise ValueError(f"{union_name} does not list the catalog's entries.")
        unions.append(f"{python_literal(union_name)}: None")
    args.append(("union_defs", "{" + ", ".join(unions) + "}"))
    return args


def generate_basic_catalog_index(
    version: str,
    out_dir: str,
    comp_code: str,
    func_code: str,
    style_code: str | None,
    catalog_data: dict[str, Any] | None = None,
) -> str:
    """Generates __init__.py content for a version basic_catalog directory.

    Args:
        version: The protocol version.
        out_dir: The output directory of the basic catalog package.
        comp_code: The generated components module.
        func_code: The generated function APIs module.
        style_code: The generated styles module, if any.
        catalog_data: The catalog document. When given, `BasicCatalog` passes
            its top-level fields (`$schema`, `$id`, `title`, `description`,
            `protocolVersion`, `instructions`, where it writes its theme,
            its unions and the document its common types references point
            into) to `Catalog`, so `Catalog.to_json` rebuilds the document
            from the models.
    """
    dir_name = version_to_underscore(version)
    comp_symbols = extract_exported_symbols(comp_code)
    comp_exports = [
        s
        for s in comp_symbols
        if s != "CatalogComponentCommon" and not s.startswith("_")
    ]
    comp_import_lines = [f"    {name}," for name in comp_exports]

    func_symbols = extract_exported_symbols(func_code) if func_code else []
    api_func_names = [s for s in func_symbols if s.endswith("Api")]
    func_import_lines = [f"    {name}," for name in api_func_names]

    style_symbols = extract_exported_symbols(style_code) if style_code else []
    has_theme = "Theme" in style_symbols or "Styles" in style_symbols

    has_func_impls = (
        os.path.exists(os.path.join(out_dir, "function_impls.py"))
        or os.path.exists(os.path.join(os.path.dirname(out_dir), "function_impls.py"))
    ) and bool(func_code)
    shared_impls = not os.path.exists(
        os.path.join(out_dir, "function_impls.py")
    ) and os.path.exists(os.path.join(os.path.dirname(out_dir), "function_impls.py"))

    cat_init = [FILE_HEADER]
    if shared_impls and has_func_impls:
        cat_init.extend(["from typing import Any", ""])
    else:
        cat_init.append("")
    if comp_import_lines:
        cat_init.extend([
            "from .components import (",
            "\n".join(comp_import_lines),
            ")",
        ])
    if func_import_lines:
        cat_init.extend([
            "from .function_apis import (",
            "\n".join(func_import_lines),
            ")",
        ])

    if has_theme:
        if "Styles" in style_symbols:
            cat_init.append("from .styles import Styles, Theme")
        else:
            cat_init.append("from .styles import Theme")
    if has_func_impls and not shared_impls:
        cat_init.extend([
            "from .function_impls import (",
            "    BASIC_FUNCTION_IMPLEMENTATIONS,",
            "    create_basic_catalog_functions,",
            ")",
        ])

    functions_arg = (
        "create_basic_catalog_functions(locale=locale)" if has_func_impls else "[]"
    )
    theme_arg_line = "            theme_model=Theme,\n" if has_theme else ""
    lazy_func_import = (
        "        from ..function_impls import create_basic_catalog_functions\n"
        if (shared_impls and has_func_impls)
        else ""
    )
    document_lines = "".join(
        f"            {name}={value},\n"
        for name, value in _document_arguments(catalog_data or {}, has_theme)
    )

    cat_init.extend([
        (
            f"from ...schema.{dir_name}.constants import PROTOCOL_VERSION,"
            " PROTOCOL_BASE_URL"
        ),
        "from ...catalog import Catalog, ModelComponentApi, FunctionImplementation",
        "",
        "",
        "def _basic_catalog_id(protocol_version: str) -> str:",
        "    if protocol_version == 'v0.8':",
        '        return f"{PROTOCOL_BASE_URL}/v0_8/standard_catalog_definition.json"',
        (
            "    ver_dir = protocol_version if protocol_version.startswith('v') else"
            ' f"v{protocol_version}"'
        ),
        "    return (",
        (
            "        f\"{PROTOCOL_BASE_URL}/{ver_dir.replace('.',"
            " '_')}/catalogs/basic/catalog.json\""
        ),
        "    )",
        "",
        "",
        "class BasicCatalog(Catalog[ModelComponentApi, FunctionImplementation]):",
        "",
        "    def __init__(self, locale: str | None = None):",
        f"{lazy_func_import}        super().__init__(",
        "            catalog_id=_basic_catalog_id(PROTOCOL_VERSION),",
        "            protocol_version=PROTOCOL_VERSION,",
        "            components=BASIC_COMPONENTS,",
        f"            functions={functions_arg},",
        f"{theme_arg_line}{document_lines}        )",
        "",
        "",
    ])

    if shared_impls and has_func_impls:
        cat_init.extend([
            "def __getattr__(name: str) -> Any:",
            "    if name == 'BASIC_FUNCTION_IMPLEMENTATIONS':",
            "        from ..function_impls import create_basic_catalog_functions",
            "        return create_basic_catalog_functions(PROTOCOL_VERSION)",
            "    if name == 'create_basic_catalog_functions':",
            "        from .. import function_impls",
            "        return getattr(function_impls, name)",
            (
                "    raise AttributeError(f'module {__name__!r} has no attribute"
                " {name!r}')"
            ),
            "",
            "",
        ])

    func_impl_exports = (
        ["BASIC_FUNCTION_IMPLEMENTATIONS", "create_basic_catalog_functions"]
        if has_func_impls
        else []
    )
    theme_exports = [s for s in style_symbols if s in ("Theme", "Styles")]
    all_cat_exports = list(
        dict.fromkeys(
            comp_exports
            + api_func_names
            + theme_exports
            + func_impl_exports
            + ["BasicCatalog"]
        )
    )
    all_lines = [f'    "{name}",' for name in all_cat_exports]
    cat_init.extend([
        "__all__ = [",
        "\n".join(all_lines),
        "]",
        "",
    ])
    return "\n".join(cat_init)
