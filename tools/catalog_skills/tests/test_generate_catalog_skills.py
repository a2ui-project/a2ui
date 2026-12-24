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

"""Unit tests for tools/catalog_skills/generate_catalog_skills.py."""

from __future__ import annotations

import ast
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest

from a2ui.agent import FileSystemCatalogProvider, validate_payload

TOOL_DIR = Path(__file__).resolve().parent.parent
if str(TOOL_DIR) not in sys.path:
    sys.path.insert(0, str(TOOL_DIR))

import generate_catalog_skills as gen  # noqa: E402

REPO_ROOT = TOOL_DIR.parent.parent


def _extract_python_validation_snippet(markdown: str) -> str:
    match = re.search(r"```python\n(.*?)\n```", markdown, re.DOTALL)
    assert match is not None, "Expected Python validation snippet in generated skill."
    return match.group(1)


class GenerateCatalogSkillsTest(unittest.TestCase):
    """Tests reusable catalog skill generation, schema inlining, and sync checks."""

    def test_foundation_skill_is_freestanding_and_contains_all_schemas(self) -> None:
        spec = gen.CatalogSkillSpec(
            name="a2ui-foundation",
            catalog_path=REPO_ROOT / "catalogs/foundation/v1/catalog.json",
        )
        skill = gen.generate_catalog_skill(spec)
        markdown = skill.to_markdown()

        self.assertEqual(skill.name, "a2ui-foundation")
        self.assertEqual(skill.filename, "a2ui-foundation/SKILL.md")
        self.assertIn("---BEGIN A2UI JSON SCHEMA---", markdown)
        self.assertIn("### Agent to Renderer Schema:", markdown)
        self.assertIn("### Common Types Schema:", markdown)
        self.assertIn("### Catalog Schema:", markdown)
        self.assertIn("---END A2UI JSON SCHEMA---", markdown)

        # Verify every component and function in the foundation catalog is listed.
        raw_catalog = json.loads(
            (REPO_ROOT / "catalogs/foundation/v1/catalog.json").read_text(
                encoding="utf-8"
            )
        )
        for comp_name in raw_catalog["components"]:
            self.assertIn(f"| `{comp_name}` |", markdown)
        for fn_name in raw_catalog["functions"]:
            self.assertIn(f"| `{fn_name}` |", markdown)

        # Verify formatString nested interpolation guidance is accurate (not contradictory).
        self.assertNotIn(
            "never nest `${...}` inside another `${...}` expression", markdown
        )
        self.assertIn("nested `${...}` wrappers are valid", markdown)

        # Verify catalog instructions are emitted under Catalog guidelines.
        self.assertIn("### Catalog guidelines", markdown)

        # Verify validationResult note is emitted for catalogs with validationResult functions.
        self.assertIn("**Note (`validationResult`):**", markdown)
        self.assertIn("catalog_definition.json", markdown)
        self.assertIn("`result.valid`", markdown)

        # Verify no trailing whitespace on any line (required by skills_lint).
        for idx, line in enumerate(markdown.splitlines(), start=1):
            self.assertEqual(line, line.rstrip(), f"Trailing whitespace on line {idx}")

    def test_standalone_foundation_derives_clean_name_without_override(self) -> None:
        spec = gen.CatalogSkillSpec(
            name=None,
            catalog_path=REPO_ROOT / "catalogs/foundation/v1/catalog.json",
        )
        skill = gen.generate_catalog_skill(spec)
        self.assertEqual(skill.name, "a2ui-foundation")
        self.assertEqual(skill.filename, "a2ui-foundation/SKILL.md")

    def test_default_output_location_is_inside_catalog_directory(self) -> None:
        spec = gen.CatalogSkillSpec(
            name="a2ui-foundation",
            catalog_path=REPO_ROOT / "catalogs/foundation/v1/catalog.json",
        )
        self.assertEqual(
            gen.resolve_skill_export_dir(spec),
            REPO_ROOT / "catalogs/foundation/v1/skills",
        )

    def test_uses_public_a2ui_facades_only(self) -> None:
        source = (TOOL_DIR / "generate_catalog_skills.py").read_text(encoding="utf-8")
        tree = ast.parse(source)
        allowed_roots = {"a2ui.agent", "a2ui.core"}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                if node.module == "a2ui" or node.module.startswith("a2ui."):
                    self.assertIn(
                        node.module,
                        allowed_roots,
                        f"Deep internal import banned by AGENTS.md: {node.module}",
                    )
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "a2ui" or alias.name.startswith("a2ui."):
                        self.assertIn(alias.name, allowed_roots)

    def test_regenerate_command_uses_uv_package_flag(self) -> None:
        self.assertIn("--package a2ui-agent-sdk", gen.REGENERATE_COMMAND)
        self.assertIn(
            "tools/catalog_skills/generate_catalog_skills.py", gen.REGENERATE_COMMAND
        )

    def test_validation_snippet_handles_allof_catalogs(self) -> None:
        # Basic v1 catalog puts Button/TextField properties inside allOf branches.
        basic_path = REPO_ROOT / "catalogs/basic/v1/catalog.json"
        basic_skill = gen.generate_catalog_skill(
            gen.CatalogSkillSpec(name=None, catalog_path=basic_path)
        )
        snippet = _extract_python_validation_snippet(basic_skill.content)

        # Execute the generated snippet against a real Basic v1 payload using Button + TextField.
        login_example = json.loads(
            (REPO_ROOT / "catalogs/basic/v1/examples/login-form.json").read_text(
                encoding="utf-8"
            )
        )
        messages = (
            login_example["messages"]
            if isinstance(login_example, dict) and "messages" in login_example
            else login_example
        )
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            (tmp_dir / "catalog.json").write_text(
                basic_path.read_text(encoding="utf-8"), encoding="utf-8"
            )
            (tmp_dir / "payload.json").write_text(
                json.dumps(messages), encoding="utf-8"
            )
            patched = snippet.replace(
                "Path('catalog.json')", f"Path({str(tmp_dir / 'catalog.json')!r})"
            ).replace(
                "Path('payload.json')", f"Path({str(tmp_dir / 'payload.json')!r})"
            )
            exec(compile(patched, "<option-a-snippet>", "exec"), {})

    def test_rejects_pre_v1_target_catalogs(self) -> None:
        basic_v09 = REPO_ROOT / "catalogs/basic/v0_9/catalog.json"
        with self.assertRaises(ValueError):
            gen.generate_catalog_skill(
                gen.CatalogSkillSpec(
                    name="a2ui-basic-v09",
                    catalog_path=basic_v09,
                    protocol_version="0.9",
                )
            )

    def test_extract_and_validate_follow_local_defs_in_allof(self) -> None:
        catalog_doc = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://example.com/catalogs/mixin/v1/catalog.json",
            "protocolVersion": "1.0",
            "catalogId": "https://example.com/catalogs/mixin/v1/catalog.json",
            "$defs": {
                "LayoutCommon": {
                    "type": "object",
                    "properties": {"weight": {"type": "number"}},
                },
                "anyComponent": {"oneOf": [{"$ref": "#/components/Text"}]},
                "anyFunction": {"oneOf": []},
            },
            "components": {
                "Text": {
                    "type": "object",
                    "allOf": [
                        {"$ref": "#/$defs/LayoutCommon"},
                        {
                            "type": "object",
                            "properties": {
                                "component": {"const": "Text"},
                                "text": {
                                    "$ref": "common_types.json#/$defs/DynamicString"
                                },
                            },
                            "required": ["component", "text"],
                        },
                    ],
                }
            },
        }
        payload = [{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": catalog_doc["catalogId"],
                "components": [
                    {"id": "root", "component": "Text", "text": "Hi", "weight": 2}
                ],
            },
        }]
        with tempfile.TemporaryDirectory() as tmp:
            cat_path = Path(tmp) / "catalog.json"
            cat_path.write_text(json.dumps(catalog_doc), encoding="utf-8")
            catalog = FileSystemCatalogProvider(str(cat_path)).load()
            self.assertEqual(gen.validate_strict_properties(catalog, payload), [])
            skill = gen.generate_catalog_skill(
                gen.CatalogSkillSpec(name="a2ui-mixin", catalog_path=cat_path)
            )
            self.assertIn("`weight`", skill.content)

    def test_option_a_snippet_follows_local_defs_in_allof(self) -> None:
        catalog_doc = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://example.com/catalogs/mixin/v1/catalog.json",
            "protocolVersion": "1.0",
            "catalogId": "https://example.com/catalogs/mixin/v1/catalog.json",
            "$defs": {
                "LayoutCommon": {
                    "type": "object",
                    "properties": {"weight": {"type": "number"}},
                },
                "anyComponent": {"oneOf": [{"$ref": "#/components/Text"}]},
                "anyFunction": {"oneOf": []},
            },
            "components": {
                "Text": {
                    "type": "object",
                    "allOf": [
                        {"$ref": "#/$defs/LayoutCommon"},
                        {
                            "type": "object",
                            "properties": {
                                "component": {"const": "Text"},
                                "text": {
                                    "$ref": "common_types.json#/$defs/DynamicString"
                                },
                            },
                            "required": ["component", "text"],
                        },
                    ],
                }
            },
        }
        payload = [{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": catalog_doc["catalogId"],
                "components": [
                    {"id": "root", "component": "Text", "text": "Hi", "weight": 2}
                ],
            },
        }]
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            cat_path = tmp_dir / "catalog.json"
            cat_path.write_text(json.dumps(catalog_doc), encoding="utf-8")
            (tmp_dir / "payload.json").write_text(json.dumps(payload), encoding="utf-8")
            skill = gen.generate_catalog_skill(
                gen.CatalogSkillSpec(name="a2ui-mixin", catalog_path=cat_path)
            )
            snippet = _extract_python_validation_snippet(skill.content)
            patched = snippet.replace(
                "Path('catalog.json')", f"Path({str(cat_path)!r})"
            ).replace(
                "Path('payload.json')", f"Path({str(tmp_dir / 'payload.json')!r})"
            )
            exec(compile(patched, "<option-a-mixin-snippet>", "exec"), {})

    def test_sample_value_handles_circular_defs(self) -> None:
        defs = {
            "Node": {
                "type": "object",
                "properties": {"next": {"$ref": "#/$defs/Node"}},
                "required": ["next"],
            }
        }
        value = gen._sample_value_for_schema({"$ref": "#/$defs/Node"}, defs)
        self.assertIsInstance(value, dict)

    def test_synthesize_examples_button_child_without_text(self) -> None:
        catalog_doc = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "https://example.com/catalogs/btn/v1/catalog.json",
            "protocolVersion": "1.0",
            "catalogId": "https://example.com/catalogs/btn/v1/catalog.json",
            "$defs": {
                "anyComponent": {
                    "oneOf": [
                        {"$ref": "#/components/Column"},
                        {"$ref": "#/components/Button"},
                        {"$ref": "#/components/Label"},
                    ]
                },
                "anyFunction": {"oneOf": []},
            },
            "components": {
                "Column": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Column"},
                        "children": {"$ref": "common_types.json#/$defs/ChildList"},
                    },
                    "required": ["component", "children"],
                },
                "Button": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Button"},
                        "child": {"$ref": "common_types.json#/$defs/ComponentId"},
                        "action": {"$ref": "common_types.json#/$defs/Action"},
                    },
                    "required": ["component", "child", "action"],
                },
                "Label": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Label"},
                        "title": {"$ref": "common_types.json#/$defs/DynamicString"},
                    },
                    "required": ["component", "title"],
                },
            },
        }
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "catalog.json"
            p.write_text(json.dumps(catalog_doc), encoding="utf-8")
            skill = gen.generate_catalog_skill(
                gen.CatalogSkillSpec(name="a2ui-btn", catalog_path=p)
            )
            self.assertIn('"component": "Label"', skill.content)

    def test_validation_result_note_omitted_when_unused(self) -> None:
        spec = gen.CatalogSkillSpec(
            name=None,
            catalog_path=REPO_ROOT / "catalogs/vegachart/v1/catalog.json",
        )
        skill = gen.generate_catalog_skill(spec)
        self.assertNotIn("**Note (`validationResult`):**", skill.content)

    def test_synthesized_examples_are_catalog_agnostic(self) -> None:
        # 1. Custom typography $defs name (not TypographyToken) resolves via schema.
        # 2. Numeric checkable component does not emit dangling /form/email @checks.
        # 3. Text-less catalog with TextField updates /form/email (not /user/name) in Example 2.
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)

            custom_text_catalog = {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "$id": "https://example.com/catalogs/custom_text/v1/catalog.json",
                "protocolVersion": "1.0",
                "title": "Custom Text Catalog",
                "catalogId": "https://example.com/catalogs/custom_text/v1/catalog.json",
                "$defs": {
                    "CustomTypeScale": {
                        "type": "string",
                        "enum": ["custom-heading", "custom-body"],
                    },
                    "anyComponent": {
                        "oneOf": [
                            {"$ref": "#/components/Column"},
                            {"$ref": "#/components/Text"},
                            {"$ref": "#/components/RatingInput"},
                        ]
                    },
                    "anyFunction": {"oneOf": [{"$ref": "#/functions/required"}]},
                },
                "components": {
                    "Column": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Column"},
                            "children": {"$ref": "common_types.json#/$defs/ChildList"},
                        },
                        "required": ["component", "children"],
                    },
                    "Text": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Text"},
                            "text": {"$ref": "common_types.json#/$defs/DynamicString"},
                            "textStyle": {"$ref": "#/$defs/CustomTypeScale"},
                        },
                        "required": ["component", "text"],
                    },
                    "RatingInput": {
                        "type": "object",
                        "allOf": [
                            {"$ref": "common_types.json#/$defs/Checkable"},
                            {
                                "type": "object",
                                "properties": {
                                    "component": {"const": "RatingInput"},
                                    "value": {
                                        "$ref": "common_types.json#/$defs/DynamicNumber"
                                    },
                                },
                                "required": ["component", "value"],
                            },
                        ],
                    },
                },
                "functions": {
                    "required": {
                        "type": "object",
                        "returnType": "validationResult",
                        "properties": {
                            "@call": {"const": "required"},
                            "args": {
                                "type": "object",
                                "properties": {
                                    "value": {
                                        "$ref": "common_types.json#/$defs/DynamicValue"
                                    }
                                },
                                "required": ["value"],
                                "additionalProperties": False,
                            },
                        },
                        "required": ["@call", "args"],
                    }
                },
            }
            p1 = tmp_dir / "custom_text.json"
            p1.write_text(json.dumps(custom_text_catalog), encoding="utf-8")
            s1 = gen.generate_catalog_skill(
                gen.CatalogSkillSpec(name="a2ui-custom-text", catalog_path=p1)
            )
            self.assertIn('"textStyle": "custom-heading"', s1.content)
            self.assertNotIn("/form/email", s1.content)

            # Text-less catalog with checkable DynamicString input.
            no_text_catalog = {
                "$schema": "https://json-schema.org/draft/2020-12/schema",
                "$id": "https://example.com/catalogs/form_only/v1/catalog.json",
                "protocolVersion": "1.0",
                "title": "Form Only Catalog",
                "catalogId": "https://example.com/catalogs/form_only/v1/catalog.json",
                "$defs": {
                    "anyComponent": {
                        "oneOf": [
                            {"$ref": "#/components/Column"},
                            {"$ref": "#/components/TextField"},
                        ]
                    },
                    "anyFunction": {"oneOf": [{"$ref": "#/functions/required"}]},
                },
                "components": {
                    "Column": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Column"},
                            "children": {"$ref": "common_types.json#/$defs/ChildList"},
                        },
                        "required": ["component", "children"],
                    },
                    "TextField": {
                        "type": "object",
                        "allOf": [
                            {"$ref": "common_types.json#/$defs/Checkable"},
                            {
                                "type": "object",
                                "properties": {
                                    "component": {"const": "TextField"},
                                    "label": {
                                        "$ref": "common_types.json#/$defs/DynamicString"
                                    },
                                    "value": {
                                        "$ref": "common_types.json#/$defs/DynamicString"
                                    },
                                },
                                "required": ["component", "label"],
                            },
                        ],
                    },
                },
                "functions": custom_text_catalog["functions"],
            }
            p2 = tmp_dir / "form_only.json"
            p2.write_text(json.dumps(no_text_catalog), encoding="utf-8")
            s2 = gen.generate_catalog_skill(
                gen.CatalogSkillSpec(name="a2ui-form-only", catalog_path=p2)
            )
            self.assertIn('"path": "/form/email"', s2.content)
            self.assertNotIn('"path": "/user/name"', s2.content)

    def test_reusable_across_other_catalogs(self) -> None:
        catalogs = [
            ("a2ui-basic", REPO_ROOT / "catalogs/basic/v1/catalog.json"),
            ("a2ui-mcp", REPO_ROOT / "catalogs/mcp/v1/catalog.json"),
            ("a2ui-vegachart", REPO_ROOT / "catalogs/vegachart/v1/catalog.json"),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            for expected_name, catalog_path in catalogs:
                spec = gen.CatalogSkillSpec(name=None, catalog_path=catalog_path)
                skill = gen.generate_catalog_skill(spec)
                self.assertEqual(skill.name, expected_name)
                drifts = gen.check_or_write_skills(
                    [spec], output_dir=out_dir, check=False
                )
                self.assertEqual(drifts, [])
                written = out_dir / skill.filename
                self.assertTrue(written.is_file())
                self.assertEqual(
                    gen.check_or_write_skills([spec], output_dir=out_dir, check=True),
                    [],
                )

    def test_curated_examples_are_validated_and_embedded(self) -> None:
        example_path = REPO_ROOT / "catalogs/basic/v1/examples/login-form.json"
        spec = gen.CatalogSkillSpec(
            name="a2ui-basic",
            catalog_path=REPO_ROOT / "catalogs/basic/v1/catalog.json",
            example_paths=(example_path,),
        )
        skill = gen.generate_catalog_skill(spec)
        self.assertIn("#### Example 1: Login form", skill.content)

    def test_check_detects_missing_and_stale_files(self) -> None:
        spec = gen.CatalogSkillSpec(
            name="a2ui-vegachart",
            catalog_path=REPO_ROOT / "catalogs/vegachart/v1/catalog.json",
        )
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            # Missing file -> drift reported.
            missing_drifts = gen.check_or_write_skills(
                [spec], output_dir=out_dir, check=True
            )
            self.assertEqual(len(missing_drifts), 1)
            self.assertIn("Missing generated skill file", missing_drifts[0])

            # Write fresh file -> check passes.
            gen.check_or_write_skills([spec], output_dir=out_dir, check=False)
            self.assertEqual(
                gen.check_or_write_skills([spec], output_dir=out_dir, check=True),
                [],
            )

            # Mutate file -> drift reported with diff.
            target = out_dir / "a2ui-vegachart/SKILL.md"
            target.write_text(
                target.read_text(encoding="utf-8") + "\nSTALE\n",
                encoding="utf-8",
            )
            stale_drifts = gen.check_or_write_skills(
                [spec], output_dir=out_dir, check=True
            )
            self.assertEqual(len(stale_drifts), 1)
            self.assertIn("Out-of-date skill file", stale_drifts[0])

    def test_validate_strict_properties_catches_undeclared_keys(self) -> None:
        catalog = FileSystemCatalogProvider(
            str(REPO_ROOT / "catalogs/foundation/v1/catalog.json")
        ).load()
        payload = [{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": catalog.catalog_id,
                "components": [{
                    "id": "root",
                    "component": "Text",
                    "text": "Hello",
                    "variant": "h1",  # Leftover Basic catalog prop!
                }],
            },
        }]
        # Standard validate_payload accepts extra properties for forward-compat,
        # while validate_strict_properties catches them.
        validate_payload([catalog], payload)
        errors = gen.validate_strict_properties(catalog, payload)
        self.assertEqual(len(errors), 1)
        self.assertIn("variant", errors[0])

    def test_foundation_manifest_skill_embeds_curated_examples_and_guidelines(
        self,
    ) -> None:
        specs = gen.load_manifest(gen.DEFAULT_MANIFEST_PATH)
        foundation_spec = next((s for s in specs if s.name == "a2ui-foundation"), None)
        self.assertIsNotNone(foundation_spec)
        assert foundation_spec is not None
        self.assertGreaterEqual(len(foundation_spec.example_paths), 2)

        markdown = gen.generate_catalog_skill(foundation_spec).to_markdown()
        self.assertIn("### Catalog guidelines", markdown)
        guidelines_section = markdown.split("### Catalog guidelines", 1)[1].split(
            "### Components", 1
        )[0]
        for anchor in (
            "areComponentsValid",
            "selectedValues",
            "leadingAvatar",
            "lightMode",
        ):
            self.assertIn(
                anchor,
                guidelines_section,
                f"Expected {anchor!r} in Catalog guidelines section",
            )
        self.assertIn("#### Example 1: Validated form and selection", markdown)
        self.assertIn("#### Example 2: Filter chips and list", markdown)

        # Slice strictly to the examples section so assertions cannot be satisfied by
        # the Components table or inlined catalog schema.
        examples_section = markdown.split("### Validated JSON examples", 1)[1].split(
            "## Dev-time validation", 1
        )[0]
        json_blocks = re.findall(
            r"```json\n(.*?)\n```", examples_section, flags=re.DOTALL
        )
        self.assertEqual(len(json_blocks), len(foundation_spec.example_paths))

        all_messages = [msg for block in json_blocks for msg in json.loads(block)]
        all_components = [
            comp
            for msg in all_messages
            for key in ("createSurface", "updateComponents")
            for comp in (msg.get(key) or {}).get("components") or []
        ]

        # 1. Button gated by not(areComponentsValid(...)) and omitting `selected`.
        self.assertTrue(
            any(
                c.get("component") == "Button"
                and "selected" not in c
                and isinstance(c.get("disabled"), dict)
                and c["disabled"].get("@call") == "not"
                and ((c["disabled"].get("args") or {}).get("value") or {}).get("@call")
                == "areComponentsValid"
                for c in all_components
            )
        )

        def _resolve_pointer(data_model: dict[str, object], pointer: str) -> object:
            cur: object = data_model
            for seg in pointer.lstrip("/").split("/"):
                if not seg:
                    continue
                if isinstance(cur, dict) and seg in cur:
                    cur = cur[seg]
                else:
                    return None
            return cur

        # 2. OptionSelector and SegmentedButton with bound selectedValues resolving to list[str].
        surface_models = {
            msg["createSurface"]["surfaceId"]: (
                msg["createSurface"].get("dataModel") or {}
            )
            for msg in all_messages
            if "createSurface" in msg
        }
        surface_components = [
            (
                msg[key]["surfaceId"],
                comp,
            )
            for msg in all_messages
            for key in ("createSurface", "updateComponents")
            if key in msg
            for comp in msg[key].get("components") or []
        ]
        for comp_name in ("OptionSelector", "SegmentedButton"):
            matches = [
                (sid, c)
                for sid, c in surface_components
                if c.get("component") == comp_name
                and isinstance(c.get("selectedValues"), dict)
                and isinstance(c["selectedValues"].get("@path"), str)
            ]
            self.assertTrue(
                matches,
                f"Expected {comp_name} with bound selectedValues in curated examples",
            )
            for sid, comp in matches:
                resolved = _resolve_pointer(
                    surface_models.get(sid, {}), comp["selectedValues"]["@path"]
                )
                self.assertIsInstance(
                    resolved,
                    list,
                    f"Expected {comp_name}.selectedValues dataModel entry to be a list",
                )
                assert isinstance(resolved, list)
                self.assertTrue(all(isinstance(item, str) for item in resolved))
        # 3. Presence-based toggle `selected` on both Button and IconButton.
        for comp_name in ("Button", "IconButton"):
            self.assertTrue(
                any(
                    c.get("component") == comp_name
                    and isinstance(c.get("selected"), dict)
                    and "@path" in c["selected"]
                    for c in all_components
                ),
                f"Expected toggle {comp_name} with bound selected in curated examples",
            )
        # 4. Chips covering both filter-single (top-level value) and filter-multiple (option selected).
        self.assertTrue(
            any(
                c.get("component") == "Chips"
                and c.get("variant") == "filter-single"
                and isinstance(c.get("value"), dict)
                and "@path" in c["value"]
                for c in all_components
            )
        )
        self.assertTrue(
            any(
                c.get("component") == "Chips"
                and c.get("variant") == "filter-multiple"
                and "value" not in c
                and any(
                    isinstance(opt.get("selected"), dict) and "@path" in opt["selected"]
                    for opt in c.get("options") or []
                )
                for c in all_components
            )
        )
        # 5. List with literal items and leadingAvatar.
        self.assertTrue(
            any(
                c.get("component") == "List"
                and isinstance(c.get("items"), list)
                and any("leadingAvatar" in item for item in c["items"])
                for c in all_components
            )
        )
        # 6. CustomColor hex object on a component color property.
        self.assertTrue(
            any(
                isinstance(val, dict)
                and isinstance(val.get("lightMode"), str)
                and val["lightMode"].startswith("#")
                for c in all_components
                for val in c.values()
            )
        )
        # 7. Incremental updateDataModel message retained in curated examples.
        self.assertTrue(any("updateDataModel" in msg for msg in all_messages))

    def test_checked_in_manifest_skills_are_in_sync(self) -> None:
        specs = gen.load_manifest(gen.DEFAULT_MANIFEST_PATH)
        self.assertGreaterEqual(len(specs), 1)
        drifts = gen.check_or_write_skills(specs, check=True)
        self.assertEqual(drifts, [], "\n".join(drifts))


if __name__ == "__main__":
    unittest.main()
