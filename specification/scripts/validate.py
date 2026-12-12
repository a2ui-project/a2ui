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


import copy
import os
import json
import subprocess
import glob
import sys
import shutil


def run_ajv(schema_path, data_paths, refs=None):
    """Runs ajv validate via subprocess. Batch validates multiple data paths."""
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
    # Try to find local ajv in root node_modules or specification/v0_9/test
    local_ajvs = [
        os.path.join(repo_root, "node_modules", ".bin", "ajv"),
        os.path.join(
            repo_root, "specification", "v0_9", "test", "node_modules", ".bin", "ajv"
        ),
    ]
    local_ajv = next((path for path in local_ajvs if os.path.exists(path)), None)

    if local_ajv:
        cmd = [
            local_ajv,
            "validate",
            "-s",
            schema_path,
            "--spec=draft2020",
            "--strict=false",
            "-c",
            "ajv-formats",
        ]
    else:
        # Fallback to yarn dlx with both packages
        cmd = [
            "yarn",
            "dlx",
            "--package=ajv-cli",
            "--package=ajv-formats",
            "ajv",
            "validate",
            "-s",
            schema_path,
            "--spec=draft2020",
            "--strict=false",
            "-c",
            "ajv-formats",
        ]

    if refs:
        for ref in refs:
            cmd.extend(["-r", ref])

    for data_path in data_paths:
        cmd.extend(["-d", data_path])

    result = subprocess.run(cmd, capture_output=True, text=True)
    return result.returncode == 0, result.stdout + result.stderr


def extend_catalog_with_custom_components(
    catalog_alias_path, custom_components, out_path
):
    """Writes a copy of the aliased catalog that also accepts the given custom components.

    Some examples showcase components that the host application registers on top of the basic
    catalog (for example a custom container component). Those examples declare the component
    names in a top-level `customComponents` list. Each declared component is accepted with the
    common component properties (`id`, `accessibility`, `weight`), a matching `component` name
    and any additional properties, while every other component and message stays strictly
    validated against the basic catalog.
    """
    with open(catalog_alias_path, "r") as f:
        catalog = json.load(f)

    components = catalog.setdefault("components", {})
    any_component = catalog.setdefault("$defs", {}).setdefault(
        "anyComponent", {"oneOf": []}
    )
    # Reuse the shared `$ref`s (ComponentCommon, CatalogComponentCommon) of an existing component
    # so the custom definitions follow the catalog's own conventions.
    common_refs = []
    for existing in components.values():
        common_refs = [item for item in existing.get("allOf", []) if "$ref" in item]
        if common_refs:
            break

    for name in custom_components:
        if name in components:
            continue
        components[name] = {
            "type": "object",
            "allOf": (
                common_refs
                + [{
                    "type": "object",
                    "properties": {"component": {"const": name}},
                    "required": ["component"],
                }]
            ),
        }
        any_component.setdefault("oneOf", []).append({"$ref": f"#/components/{name}"})

    with open(out_path, "w") as f:
        json.dump(catalog, f)
    return out_path


def validate_messages(root_schema, example_files, refs=None, temp_dir="temp_val"):
    """Validates a list of JSON files where each file contains a list of messages.

    Examples are batched per set of declared `customComponents` (see
    `extend_catalog_with_custom_components`), so canonical examples share one Ajv invocation
    against the basic catalog and each custom set gets its own extended catalog.
    """
    os.makedirs(temp_dir, exist_ok=True)
    refs = list(refs or [])
    # example -> (list of message paths, tuple of custom component names)
    file_map = []

    for example_file in sorted(example_files):
        with open(example_file, "r") as f:
            try:
                messages = json.load(f)
            except json.JSONDecodeError as e:
                print(
                    f"  Validating {os.path.basename(example_file)}...\n    [FAIL]"
                    f" Invalid JSON: {e}"
                )
                return False

        custom_components = ()
        if (
            isinstance(messages, dict)
            and "messages" in messages
            and isinstance(messages["messages"], list)
        ):
            declared = messages.get("customComponents", [])
            if not isinstance(declared, list) or not all(
                isinstance(name, str) for name in declared
            ):
                print(
                    f"  Validating {os.path.basename(example_file)}...\n    [FAIL]"
                    " `customComponents` must be a list of component names"
                )
                return False
            custom_components = tuple(sorted(declared))
            messages = messages["messages"]
        elif not isinstance(messages, list):
            messages = [messages]

        msg_paths = []
        for i, msg in enumerate(messages):
            temp_data_path = os.path.join(
                temp_dir, f"msg_{os.path.basename(example_file)}_{i}.json"
            )
            with open(temp_data_path, "w") as f:
                json.dump(msg, f)
            msg_paths.append(temp_data_path)

        file_map.append((example_file, msg_paths, custom_components))

    if not file_map:
        return True

    catalog_aliases = [ref for ref in refs if os.path.basename(ref) == "catalog.json"]

    # Validate all example messages of a group in a single batched Ajv invocation
    groups = sorted({custom for _, _, custom in file_map})
    for group_index, custom_components in enumerate(groups):
        group_refs = refs
        if custom_components:
            if not catalog_aliases:
                print(
                    "  [FAIL] `customComponents` is only supported for versions with a"
                    " catalog"
                )
                return False
            replacements = {}
            for alias_index, alias_path in enumerate(catalog_aliases):
                extended_path = os.path.join(
                    temp_dir, f"catalog_custom_{group_index}_{alias_index}.json"
                )
                extend_catalog_with_custom_components(
                    alias_path, custom_components, extended_path
                )
                replacements[alias_path] = extended_path
            group_refs = [replacements.get(ref, ref) for ref in refs]

        data_paths = [
            path
            for _, msg_paths, custom in file_map
            if custom == custom_components
            for path in msg_paths
        ]
        if not data_paths:
            continue
        is_valid, output = run_ajv(root_schema, data_paths, group_refs)
        if not is_valid:
            print(f"  [FAIL] Validation failed:")
            print(output.strip())
            return False

    for example_file, _, custom_components in file_map:
        suffix = ""
        if custom_components:
            suffix = f" (custom components: {', '.join(custom_components)})"
        print(f"  Validating {os.path.basename(example_file)}... [PASS]{suffix}")

    return True


def validate_example_icons(catalog_path, example_files):
    """Validates that any icon referenced in example files exists in the basic catalog."""
    if not os.path.exists(catalog_path):
        return True

    with open(catalog_path, "r") as f:
        catalog = json.load(f)

    valid_icons = set()
    icon_def = catalog.get("components", {}).get("Icon", {})
    if "allOf" in icon_def:
        for item in icon_def["allOf"]:
            props = item.get("properties", {})
            if "name" in props:
                for branch in props["name"].get("oneOf", []):
                    if "enum" in branch:
                        valid_icons.update(branch["enum"])
    elif "properties" in icon_def:
        props = icon_def["properties"]
        if "name" in props:
            for branch in props["name"].get("oneOf", []):
                if "enum" in branch:
                    valid_icons.update(branch["enum"])

    if not valid_icons:
        return True

    def resolve_path(data, path_str):
        parts = [p for p in path_str.strip("/").split("/") if p]
        cur = data
        for p in parts:
            if isinstance(cur, dict) and p in cur:
                cur = cur[p]
            elif isinstance(cur, list) and p.isdigit() and int(p) < len(cur):
                cur = cur[int(p)]
            else:
                return None
        return cur

    all_valid = True
    for example_file in sorted(example_files):
        with open(example_file, "r") as f:
            try:
                data = json.load(f)
            except Exception:
                continue

        messages = data if isinstance(data, list) else data.get("messages", [data])
        data_models = [
            m["updateDataModel"].get("value", {})
            for m in messages
            if isinstance(m, dict) and "updateDataModel" in m
        ]

        def check_element(elem):
            nonlocal all_valid
            if isinstance(elem, dict):
                if elem.get("component") == "Icon":
                    name = elem.get("name")
                    if isinstance(name, str):
                        if name not in valid_icons:
                            print(
                                f"  [FAIL] {os.path.basename(example_file)}: Invalid"
                                f" icon '{name}'. Must be defined in catalog."
                            )
                            all_valid = False
                    elif isinstance(name, dict) and ("@path" in name or "path" in name):
                        path_str = name["@path"] if "@path" in name else name["path"]
                        resolved_val = None
                        for dm in data_models:
                            val = resolve_path(dm, path_str)
                            if val is not None:
                                resolved_val = val
                                break
                        if resolved_val is None:
                            key = path_str.strip("/").split("/")[-1]

                            def deep_find(d):
                                if isinstance(d, dict):
                                    for k, v in d.items():
                                        if k == key and isinstance(v, str):
                                            return v
                                        res = deep_find(v)
                                        if res is not None:
                                            return res
                                elif isinstance(d, list):
                                    for x in d:
                                        res = deep_find(x)
                                        if res is not None:
                                            return res
                                return None

                            for dm in data_models:
                                resolved_val = deep_find(dm)
                                if resolved_val is not None:
                                    break

                        if (
                            isinstance(resolved_val, str)
                            and resolved_val not in valid_icons
                        ):
                            print(
                                f"  [FAIL] {os.path.basename(example_file)}: Bound icon"
                                f" '{path_str}' resolved to invalid icon"
                                f" '{resolved_val}'."
                            )
                            all_valid = False

                for v in elem.values():
                    check_element(v)
            elif isinstance(elem, list):
                for item in elem:
                    check_element(item)

        check_element(messages)

    if all_valid:
        print(
            f"  Validating example icons against {os.path.basename(catalog_path)}..."
            " [PASS]"
        )
    return all_valid


def merge_catalogs(catalogs):
    """Merges several catalog schemas into one document.

    The first catalog is the primary one and its top-level keys win. The
    components, functions and $defs of the other catalogs are added when the
    primary catalog does not define them, and the anyComponent and anyFunction
    unions are concatenated so the examples can mix the components and
    functions of every catalog of a surface.
    """
    merged = copy.deepcopy(catalogs[0])
    for catalog in catalogs[1:]:
        for section in ("components", "functions", "$defs"):
            for name, definition in catalog.get(section, {}).items():
                merged.setdefault(section, {}).setdefault(name, definition)
        for union in ("anyComponent", "anyFunction"):
            branches = list(merged.get("$defs", {}).get(union, {}).get("oneOf", []))
            seen = {json.dumps(branch, sort_keys=True) for branch in branches}
            for branch in catalog.get("$defs", {}).get(union, {}).get("oneOf", []):
                key = json.dumps(branch, sort_keys=True)
                if key not in seen:
                    seen.add(key)
                    branches.append(branch)
            if branches:
                merged.setdefault("$defs", {})[union] = {"oneOf": branches}
    return merged


def compare_schemas(subset_path, standard_path):
    """Compares that subset schema is a subset of standard schema.

    Allows object keys and string arrays to be subsets. For non-string arrays
    (e.g., arrays of objects), we enforce element-by-element equality in length
    and structure to simplify position-dependent matching.
    """
    print(
        f"  Comparing {os.path.basename(subset_path)} is a subset of"
        f" {os.path.basename(standard_path)}..."
    )
    try:
        with open(subset_path, "r") as f:
            subset = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError) as e:
        print(
            "    [FAIL] Error loading or parsing subset schema"
            f" '{os.path.basename(subset_path)}': {e}"
        )
        return False

    try:
        with open(standard_path, "r") as f:
            standard = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError) as e:
        print(
            "    [FAIL] Error loading or parsing standard schema"
            f" '{os.path.basename(standard_path)}': {e}"
        )
        return False

    success = True

    # Approved exceptions where subset is generic and standard is restrictive
    approved_exceptions = {
        "properties.surfaceUpdate.properties.components.items.properties.component.additionalProperties",
        "properties.beginRendering.properties.styles.additionalProperties",
    }

    def get_type_str(val):
        if isinstance(val, dict):
            return "object"
        if isinstance(val, list):
            return "array"
        return "primitive"

    def compare(sub, std, path=""):
        nonlocal success
        sub_type = get_type_str(sub)
        std_type = get_type_str(std)

        if sub_type != std_type:
            print(
                f"    [FAIL] Type mismatch at {path}: subset={sub_type},"
                f" standard={std_type}"
            )
            success = False
            return

        if sub_type == "object":
            for key in sub:
                new_path = f"{path}.{key}" if path else key
                if key not in std:
                    print(
                        f"    [FAIL] Key '{key}' in subset but missing in standard at"
                        f" {new_path}"
                    )
                    success = False
                else:
                    compare(sub[key], std[key], new_path)
        elif sub_type == "array":
            if all(isinstance(x, str) for x in sub) and all(
                isinstance(x, str) for x in std
            ):
                if not set(sub).issubset(set(std)):
                    print(
                        f"    [FAIL] String array is not a subset at {path}:"
                        f" subset={sub}, standard={std}"
                    )
                    success = False
            else:
                # For non-string arrays (e.g. arrays of objects like inside anyOf),
                # order and length typically matter for structure matching in this script.
                # To avoid complex matching, we enforce equality in length and structure.
                if len(sub) != len(std):
                    print(
                        f"    [FAIL] Array length mismatch at {path}:"
                        f" subset={len(sub)}, standard={len(std)}"
                    )
                    success = False
                else:
                    for i in range(len(sub)):
                        compare(sub[i], std[i], f"{path}[{i}]")
        elif sub_type == "primitive":
            if sub != std:
                if path in approved_exceptions:
                    return
                print(
                    f"    [FAIL] Value mismatch at {path}: subset={sub}, standard={std}"
                )
                success = False

    compare(subset, standard)
    if success:
        print("    [PASS] Subset comparison")
    return success


def write_catalog_aliases(catalog, schema_paths, temp_dir):
    """Writes aliased copies of the merged catalog for each schema base URI.

    For v0.9.1, common_types.json retains the v0.9 $id, so relative catalog.json
    references resolve under both v0_9_1 and v0_9.
    """
    alias_ids = []
    for schema_path in schema_paths:
        with open(schema_path, "r", encoding="utf-8") as f:
            schema_id = json.load(f)["$id"]
        alias_id = f"{schema_id.rsplit('/', 1)[0]}/catalog.json"
        if alias_id not in alias_ids:
            alias_ids.append(alias_id)

    alias_paths = []
    for index, alias_id in enumerate(alias_ids):
        aliased = dict(catalog)
        if "$id" in aliased:
            aliased["$id"] = alias_id
        alias_dir = os.path.join(temp_dir, f"catalog_alias_{index}")
        os.makedirs(alias_dir, exist_ok=True)
        alias_path = os.path.join(alias_dir, "catalog.json")
        with open(alias_path, "w", encoding="utf-8") as f:
            json.dump(aliased, f)
        alias_paths.append(alias_path)
    return alias_paths


def validate_catalog_parity(
    base_version, base_config, target_version, target_config, repo_root
):
    """Checks that a mirrored catalog and its example filename set match its base.

    Example file contents are intentionally not compared byte-for-byte because
    v0.9.1 examples may update their message version field independently of v0.9.
    """
    success = True
    base_catalog = os.path.join(repo_root, base_config["catalog"])
    target_catalog = os.path.join(repo_root, target_config["catalog"])
    with (
        open(base_catalog, "r", encoding="utf-8") as base_file,
        open(target_catalog, "r", encoding="utf-8") as target_file,
    ):
        if base_file.read() != target_file.read():
            print(
                f"  [FAIL] {target_config['catalog']} differs from"
                f" {base_config['catalog']}"
            )
            success = False

    base_examples = {
        os.path.basename(path)
        for path in glob.glob(os.path.join(repo_root, base_config["examples"]))
    }
    target_examples = {
        os.path.basename(path)
        for path in glob.glob(os.path.join(repo_root, target_config["examples"]))
    }
    missing = sorted(base_examples - target_examples)
    extra = sorted(target_examples - base_examples)
    if missing:
        print(
            f"  [FAIL] {target_version} is missing examples present in"
            f" {base_version}: {', '.join(missing)}"
        )
        success = False
    if extra:
        print(
            f"  [FAIL] {target_version} has extra examples not in"
            f" {base_version}: {', '.join(extra)}"
        )
        success = False

    if success:
        print(f"  [PASS] Catalog and example set match {base_version}")
    return success


def main():
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))

    overall_success = True

    # Configuration for versions
    configs = {
        "v0_8": {
            "root_schema": (
                "specification/v0_8/json/server_to_client_with_standard_catalog.json"
            ),
            "subset_schema": "specification/v0_8/json/server_to_client.json",
            "refs": [],
            "examples": "specification/v0_8/json/catalogs/basic/examples/*.json",
        },
        "v0_9": {
            "root_schema": "specification/v0_9/json/server_to_client.json",
            "catalog": "catalogs/basic/v0_9/catalog.json",
            "refs": [
                "specification/v0_9/json/common_types.json",
                "catalogs/basic/v0_9/catalog.json",
            ],
            "examples": "catalogs/basic/v0_9/examples/*.json",
        },
        "v0_9_1": {
            "root_schema": "specification/v0_9_1/json/server_to_client.json",
            "catalog": "catalogs/basic/v0_9_1/catalog.json",
            "refs": [
                "specification/v0_9_1/json/common_types.json",
                "catalogs/basic/v0_9_1/catalog.json",
            ],
            "examples": "catalogs/basic/v0_9_1/examples/*.json",
            "parity_with": "v0_9",
        },
        "v1_0": {
            "root_schema": "specification/v1_0/json/agent_to_renderer.json",
            "catalog": "specification/v1_0/catalogs/basic/catalog.json",
            "refs": [
                "specification/v1_0/json/common_types.json",
                "catalogs/basic/v1/catalog.json",
            ],
            "examples": "catalogs/basic/v1/examples/*.json",
        },
        # The MCP catalog extends a surface that also uses the basic catalog,
        # so its examples are validated against the union of the two catalogs.
        "mcp": {
            "root_schema": "specification/v1_0/json/agent_to_renderer.json",
            "catalog": "catalogs/basic/v1/catalog.json",
            "refs": [
                "specification/v1_0/json/common_types.json",
                "catalogs/mcp/v1/catalog.json",
                "catalogs/basic/v1/catalog.json",
            ],
            "examples": "catalogs/mcp/v1/examples/*.json",
        },
    }

    for version, config in configs.items():
        print(f"\n=== Validating {version} ===")

        version_temp_dir = os.path.join(repo_root, f"temp_val_{version}")
        if os.path.exists(version_temp_dir):
            shutil.rmtree(version_temp_dir)
        os.makedirs(version_temp_dir, exist_ok=True)

        root_schema = os.path.join(repo_root, config["root_schema"])
        if not os.path.exists(root_schema):
            print(f"Error: Root schema not found at {root_schema}")
            overall_success = False
            continue

        refs = []
        catalogs = []
        for ref in config["refs"]:
            ref_path = os.path.join(repo_root, ref)
            if ref.endswith("catalog.json"):
                with open(ref_path, "r") as f:
                    catalogs.append(json.load(f))
            else:
                refs.append(ref_path)

        if catalogs:
            # Alias the merged catalog under each schema's base URI so relative
            # catalog.json refs resolve when a schema shares another version's $id.
            catalog = merge_catalogs(catalogs)
            refs.extend(
                write_catalog_aliases(catalog, [root_schema, *refs], version_temp_dir)
            )

        example_pattern = os.path.join(repo_root, config["examples"])
        example_files = glob.glob(example_pattern)

        if "subset_schema" in config:
            subset_path = os.path.join(repo_root, config["subset_schema"])
            if not compare_schemas(subset_path, root_schema):
                overall_success = False

        if "catalog" in config:
            catalog_path = os.path.join(repo_root, config["catalog"])
            if not validate_example_icons(catalog_path, example_files):
                overall_success = False

        if "parity_with" in config:
            base_version = config["parity_with"]
            if not validate_catalog_parity(
                base_version, configs[base_version], version, config, repo_root
            ):
                overall_success = False

        if not example_files:
            print(f"No examples found for {version} matching {example_pattern}")
        else:
            if not validate_messages(
                root_schema, example_files, refs, version_temp_dir
            ):
                overall_success = False

        if os.path.exists(version_temp_dir):
            shutil.rmtree(version_temp_dir)

    if not overall_success:
        print("\nOverall Validation: FAILED")
        sys.exit(1)
    else:
        print("\nOverall Validation: PASSED")


if __name__ == "__main__":
    main()
