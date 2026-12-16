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

"""Unit tests for scripts/generate_catalog_skills.py."""

from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest

from a2ui.agent import FileSystemCatalogProvider, validate_payload

from scripts import generate_catalog_skills as gen

REPO_ROOT = Path(__file__).resolve().parent.parent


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

        # Verify no trailing whitespace on any line (required by skills_lint).
        for idx, line in enumerate(markdown.splitlines(), start=1):
            self.assertEqual(line, line.rstrip(), f"Trailing whitespace on line {idx}")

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

    def test_checked_in_manifest_skills_are_in_sync(self) -> None:
        specs = gen.load_manifest(gen.DEFAULT_MANIFEST_PATH)
        self.assertGreaterEqual(len(specs), 1)
        drifts = gen.check_or_write_skills(
            specs, output_dir=gen.DEFAULT_OUTPUT_DIR, check=True
        )
        self.assertEqual(drifts, [], "\n".join(drifts))


if __name__ == "__main__":
    unittest.main()
