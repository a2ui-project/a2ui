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

"""Tests for .github/scripts/release_version.py."""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import release_notes  # noqa: E402
import release_version as rv  # noqa: E402


def _git_env() -> dict[str, str]:
    """Isolates git subprocesses from host global and system config."""
    env = dict(os.environ)
    env["GIT_CONFIG_GLOBAL"] = "/dev/null"
    env["GIT_CONFIG_NOSYSTEM"] = "1"
    return env


def _run_git(cwd: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        env=_git_env(),
        capture_output=True,
        text=True,
        check=True,
    )


def _repo_root() -> str:
    return _run_git(
        os.path.dirname(__file__), "rev-parse", "--show-toplevel"
    ).stdout.strip()


def _pkg(name: str) -> rv.Package:
    return rv.PACKAGES[name]


class ManifestLoadTest(unittest.TestCase):

    def test_release_order_matches_manifest_python_packages(self):
        manifest_path = os.path.join(_repo_root(), release_notes.MANIFEST_PATH)
        specs = [
            spec
            for spec in release_notes.load_manifest(manifest_path)
            if spec.ecosystem == "python"
        ]
        ordered_specs = release_notes.topological_order(specs)
        self.assertEqual(
            [pkg.pypi_name for pkg in rv.RELEASE_ORDER],
            [spec.name for spec in ordered_specs],
        )
        for pkg, spec in zip(rv.RELEASE_ORDER, ordered_specs):
            self.assertEqual(pkg.directory, spec.paths[0].rstrip("/"))
            self.assertEqual(pkg.changelog_path, spec.changelog)
            self.assertEqual(pkg.tag_prefix, spec.tag_prefix)

    def test_load_packages_filters_python_and_sorts_topologically(self):
        manifest = {
            "packages": [
                {
                    "id": "npm-only",
                    "ecosystem": "npm",
                    "name": "@a2ui/example",
                    "paths": ["typescript/example/"],
                    "changelog": "typescript/example/CHANGELOG.md",
                    "tag": "npm/example/v{version}",
                },
                {
                    "id": "pkg-b",
                    "ecosystem": "python",
                    "name": "pkg-b",
                    "paths": ["python/pkg_b/"],
                    "changelog": "python/pkg_b/CHANGELOG.md",
                    "tag": "python/pkg-b/v{version}",
                    "internal_deps": ["pkg-a"],
                },
                {
                    "id": "pkg-a",
                    "ecosystem": "python",
                    "name": "pkg-a",
                    "paths": ["python/pkg_a/"],
                    "changelog": "python/pkg_a/CHANGELOG.md",
                    "tag": "python/pkg-a/v{version}",
                    "internal_deps": [],
                },
            ]
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "release_packages.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(manifest, handle)
            loaded = rv.load_packages(path)
        self.assertEqual([p.pypi_name for p in loaded], ["pkg-a", "pkg-b"])
        self.assertEqual(loaded[0].directory, "python/pkg_a")
        self.assertEqual(loaded[1].tag_for("1.2.3"), "python/pkg-b/v1.2.3")


class ParseAndBumpTest(unittest.TestCase):

    def test_parse_version(self):
        self.assertEqual(rv.parse_version("1.2.3"), (1, 2, 3))
        self.assertEqual(rv.parse_version("0.0.0"), (0, 0, 0))
        self.assertEqual(rv.parse_version("10.20.30"), (10, 20, 30))

    def test_parse_version_rejects_non_release_versions(self):
        for bad in ("1.2", "1.2.3.4", "v1.2.3", "1.2.3rc1", "1.2.3.dev4", ""):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                rv.parse_version(bad)

    def test_bump_patch(self):
        self.assertEqual(rv.bump_version("0.1.1", "patch"), "0.1.2")

    def test_bump_minor_resets_patch(self):
        self.assertEqual(rv.bump_version("0.1.9", "minor"), "0.2.0")

    def test_bump_major_resets_minor_and_patch(self):
        self.assertEqual(rv.bump_version("1.4.7", "major"), "2.0.0")

    def test_bump_rejects_unknown_level(self):
        with self.assertRaises(ValueError):
            rv.bump_version("1.0.0", "huge")


class TagTest(unittest.TestCase):

    def test_tag_names_do_not_collide_between_packages(self):
        tags = [pkg.tag_for("1.2.3") for pkg in rv.RELEASE_ORDER]
        self.assertEqual(len(tags), len(set(tags)))
        for pkg in rv.RELEASE_ORDER:
            for other in rv.RELEASE_ORDER:
                if pkg is not other:
                    self.assertFalse(pkg.tag_for("1.2.3").startswith(other.tag_prefix))

    def test_versions_from_tags_ignores_other_packages_and_junk(self):
        core = _pkg("a2ui-core")
        agent = _pkg("a2ui-agent-sdk")
        tags = [
            core.tag_for("0.1.1"),
            core.tag_for("0.2.0"),
            agent.tag_for("0.6.0"),
            "v0.9",
            f"{core.tag_prefix}not-a-version",
            "",
        ]
        self.assertEqual(rv.versions_from_tags(core, tags), ["0.1.1", "0.2.0"])
        self.assertEqual(rv.versions_from_tags(agent, tags), ["0.6.0"])


class CurrentVersionTest(unittest.TestCase):
    """Exercises git-tag and changelog version derivation in a throwaway repo."""

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.repo = self.temp_dir.name
        _run_git(self.repo, "init", "-q")
        _run_git(self.repo, "config", "user.email", "test@example.com")
        _run_git(self.repo, "config", "user.name", "Test")
        with open(os.path.join(self.repo, "f.txt"), "w", encoding="utf-8") as handle:
            handle.write("x")
        _run_git(self.repo, "add", ".")
        _run_git(self.repo, "commit", "-q", "-m", "initial")

    def tearDown(self):
        self.temp_dir.cleanup()

    def _write_changelog(self, pkg: rv.Package, content: str) -> None:
        path = os.path.join(self.repo, pkg.changelog_path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(content)

    def test_defaults_to_zero_when_no_tag_or_changelog_exists(self):
        self.assertEqual(rv.current_version(_pkg("a2ui-core"), self.repo), "0.0.0")

    def test_falls_back_to_newest_changelog_heading_when_no_tag_exists(self):
        core = _pkg("a2ui-core")
        self._write_changelog(
            core,
            "# Changelog\n\n## 0.2.0 (2026-11-17)\n\n- Entry.\n\n## 0.1.1\n\n- Old.\n",
        )
        self.assertEqual(rv.current_version(core, self.repo), "0.2.0")

    def test_tag_takes_precedence_over_changelog_heading(self):
        core = _pkg("a2ui-core")
        self._write_changelog(core, "# Changelog\n\n## 0.3.0\n\n- Upcoming.\n")
        _run_git(self.repo, "tag", core.tag_for("0.2.0"))
        self.assertEqual(rv.current_version(core, self.repo), "0.2.0")

    def test_reads_the_highest_tag_not_the_most_recent(self):
        core = _pkg("a2ui-core")
        for version in ("0.1.2", "0.2.0", "0.1.9"):
            _run_git(self.repo, "tag", core.tag_for(version))
        self.assertEqual(rv.current_version(core, self.repo), "0.2.0")

    def test_compares_numerically_not_lexically(self):
        core = _pkg("a2ui-core")
        for version in ("0.9.0", "0.10.0"):
            _run_git(self.repo, "tag", core.tag_for(version))
        self.assertEqual(rv.current_version(core, self.repo), "0.10.0")

    def test_packages_do_not_see_each_others_tags(self):
        _run_git(self.repo, "tag", _pkg("a2ui-agent-sdk").tag_for("9.9.9"))
        self.assertEqual(rv.current_version(_pkg("a2ui-core"), self.repo), "0.0.0")

    def test_list_tags_ignores_non_conforming_tags(self):
        core = _pkg("a2ui-core")
        _run_git(self.repo, "tag", core.tag_for("0.1.1"))
        _run_git(self.repo, "tag", core.tag_for("0.1.2"))
        _run_git(self.repo, "tag", f"{core.tag_prefix}0.2.0-alpha")
        _run_git(self.repo, "tag", f"{core.tag_prefix}next")
        self.assertEqual(
            rv.list_tags(core, self.repo),
            [core.tag_for("0.1.2"), core.tag_for("0.1.1")],
        )


class SpecifierTest(unittest.TestCase):

    def test_satisfies_within_range(self):
        self.assertTrue(rv.satisfies("0.1.2", ">=0.1.1,<0.2.0"))
        self.assertTrue(rv.satisfies("0.1.1", ">=0.1.1,<0.2.0"))
        self.assertTrue(rv.satisfies("0.1.99", ">=0.1.1,<0.2.0"))

    def test_satisfies_outside_range(self):
        self.assertFalse(rv.satisfies("0.2.0", ">=0.1.1,<0.2.0"))
        self.assertFalse(rv.satisfies("0.1.0", ">=0.1.1,<0.2.0"))
        self.assertFalse(rv.satisfies("1.0.0", ">=0.1.1,<0.2.0"))

    def test_satisfies_all_supported_operators(self):
        self.assertTrue(rv.satisfies("1.0.0", "==1.0.0"))
        self.assertFalse(rv.satisfies("1.0.1", "==1.0.0"))
        self.assertTrue(rv.satisfies("1.0.1", "!=1.0.0"))
        self.assertFalse(rv.satisfies("1.0.0", "!=1.0.0"))
        self.assertTrue(rv.satisfies("1.0.0", "<=1.0.0"))
        self.assertFalse(rv.satisfies("1.0.1", "<=1.0.0"))

    def test_satisfies_rejects_unparseable_and_unsupported_specifier(self):
        with self.assertRaises(ValueError):
            rv.satisfies("1.0.0", "anything")
        with self.assertRaises(ValueError):
            rv.satisfies("1.0.0", "~=1.0.0")


class DependencySpecifiersTest(unittest.TestCase):

    ADK_PYPROJECT = textwrap.dedent("""\
        [project]
        name = "a2ui-adk"
        dependencies = [
          "a2ui-agent-sdk>0.8.0",
          "google-adk>=1.28.1",
        ]

        [project.optional-dependencies]
        a2a = [
          "a2ui-a2a[extra]>=0.1.0 ; python_version >= '3.10'",
          "google-adk[a2a]>=1.28.1",
        ]
        """)

    def test_reads_required_dependencies(self):
        self.assertEqual(
            rv.dependency_specifiers(self.ADK_PYPROJECT, "a2ui-agent-sdk"), [">0.8.0"]
        )

    def test_reads_optional_dependencies_without_extras_or_markers(self):
        self.assertEqual(
            rv.dependency_specifiers(self.ADK_PYPROJECT, "a2ui-a2a"), [">=0.1.0"]
        )

    def test_missing_dependency_yields_nothing(self):
        self.assertEqual(rv.dependency_specifiers(self.ADK_PYPROJECT, "a2ui-core"), [])

    def test_unversioned_dependency_yields_empty_specifier(self):
        pyproject = '[project]\nname = "x"\ndependencies = ["a2ui-core"]\n'
        self.assertEqual(rv.dependency_specifiers(pyproject, "a2ui-core"), [""])

    def test_empty_specifier_is_always_satisfied(self):
        self.assertTrue(rv.satisfies("0.0.1", ""))

    def test_exclusive_lower_bound(self):
        self.assertFalse(rv.satisfies("0.8.0", ">0.8.0"))
        self.assertTrue(rv.satisfies("0.9.0", ">0.8.0"))


class DependentConstraintTest(unittest.TestCase):

    def test_agent_release_must_satisfy_the_integration_pins(self):
        adk = _pkg("a2ui-adk")
        error = rv.check_dependent_constraint(
            _pkg("a2ui-agent-sdk"), "0.8.0", adk, DependencySpecifiersTest.ADK_PYPROJECT
        )
        self.assertIsNotNone(error)
        self.assertIn("a2ui-agent-sdk 0.8.0 falls outside", error)
        self.assertIn(adk.pyproject_path, error)

    def test_optional_dependency_pins_are_checked(self):
        error = rv.check_dependent_constraint(
            _pkg("a2ui-a2a"),
            "0.0.1",
            _pkg("a2ui-adk"),
            DependencySpecifiersTest.ADK_PYPROJECT,
        )
        self.assertIsNotNone(error)
        self.assertIn("a2ui-a2a>=0.1.0", error)

    def test_version_inside_the_pin_passes(self):
        self.assertIsNone(
            rv.check_dependent_constraint(
                _pkg("a2ui-agent-sdk"),
                "0.9.0",
                _pkg("a2ui-adk"),
                DependencySpecifiersTest.ADK_PYPROJECT,
            )
        )

    def test_package_that_is_not_a_dependency_passes(self):
        self.assertIsNone(
            rv.check_dependent_constraint(
                _pkg("a2ui-core"),
                "9.0.0",
                _pkg("a2ui-adk"),
                DependencySpecifiersTest.ADK_PYPROJECT,
            )
        )


class DependenciesReleasedTest(unittest.TestCase):

    def _check(self, released, co_released=()):
        return rv.check_dependencies_released(
            _pkg("a2ui-adk"),
            DependencySpecifiersTest.ADK_PYPROJECT,
            co_released,
            lambda package: released.get(package.pypi_name),
        )

    def test_released_dependencies_inside_the_pins_pass(self):
        self.assertEqual(
            self._check({"a2ui-agent-sdk": "0.9.0", "a2ui-a2a": "0.1.0"}), []
        )

    def test_unreleased_dependency_is_reported(self):
        problems = self._check({"a2ui-agent-sdk": "0.9.0"})
        self.assertEqual(len(problems), 1)
        self.assertIn("a2ui-a2a, which has not been released yet", problems[0])

    def test_released_dependency_outside_the_pin_is_reported(self):
        problems = self._check({"a2ui-agent-sdk": "0.8.0", "a2ui-a2a": "0.1.0"})
        self.assertEqual(len(problems), 1)
        self.assertIn("requires a2ui-agent-sdk>0.8.0", problems[0])
        self.assertIn("latest release of a2ui-agent-sdk is 0.8.0", problems[0])

    def test_dependencies_released_in_the_same_run_are_skipped(self):
        self.assertEqual(
            self._check({}, co_released=("a2ui-agent-sdk", "a2ui-a2a")), []
        )


class RealPinsTest(unittest.TestCase):
    """Guards real repository dependency pins against drifting out of reach."""

    def test_internal_dependency_pins_are_satisfiable(self):
        root = _repo_root()
        for dependent in rv.RELEASE_ORDER:
            pyproject_path = os.path.join(root, dependent.pyproject_path)
            with open(pyproject_path, encoding="utf-8") as handle:
                pyproject = handle.read()
            for dep_id in dependent.spec.internal_deps:
                dep = _pkg(dep_id)
                with self.subTest(dependent=dependent.pypi_name, dep=dep.pypi_name):
                    specifiers = rv.dependency_specifiers(pyproject, dep.pypi_name)
                    self.assertTrue(
                        specifiers, f"{dependent.pypi_name} must pin {dep.pypi_name}"
                    )
                    current = rv.current_version(dep, root)
                    candidates = [current] + [
                        rv.bump_version(current, level) for level in rv.VALID_BUMPS
                    ]
                    for specifier in specifiers:
                        self.assertTrue(
                            any(rv.satisfies(v, specifier) for v in candidates),
                            f"no {dep.pypi_name} version in {candidates} satisfies"
                            f" {specifier}",
                        )


class ParseSelectionTest(unittest.TestCase):

    def test_all_selects_every_package_in_dependency_order(self):
        self.assertEqual(rv.parse_selection("all"), list(rv.RELEASE_ORDER))

    def test_single_package(self):
        self.assertEqual(rv.parse_selection("a2ui-a2a"), [_pkg("a2ui-a2a")])

    def test_list_is_ordered_by_dependency_and_deduplicated(self):
        self.assertEqual(
            rv.parse_selection(" a2ui-adk , a2ui-core,a2ui-adk"),
            [_pkg("a2ui-core"), _pkg("a2ui-adk")],
        )

    def test_unknown_package_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "unknown package.*a2ui-nope"):
            rv.parse_selection("a2ui-core,a2ui-nope")

    def test_empty_selection_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "no package selected"):
            rv.parse_selection(" , ")

    def test_command_line_rejects_unknown_package(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as exit_:
            rv.main(["plan", "--package", "both"])
        self.assertEqual(exit_.exception.code, 2)
        self.assertIn("unknown package(s) both", err.getvalue())


class PlanTest(unittest.TestCase):

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.repo_root = self.temp_dir.name
        _run_git(self.repo_root, "init", "-b", "main")
        _run_git(self.repo_root, "config", "user.name", "Test")
        _run_git(self.repo_root, "config", "user.email", "test@test.local")
        _run_git(self.repo_root, "commit", "--allow-empty", "-m", "Initial")
        self.head_sha = _run_git(self.repo_root, "rev-parse", "HEAD").stdout.strip()

        _run_git(self.repo_root, "tag", _pkg("a2ui-core").tag_for("0.2.0"))
        _run_git(self.repo_root, "tag", _pkg("a2ui-agent-sdk").tag_for("0.7.0"))

        self._write_changelog(
            "a2ui-core",
            "# Changelog\n\n## 0.2.1\n\n<!-- release-notes: a2ui-core 0.2.1 range"
            f" python/a2ui-core/v0.2.0..{self.head_sha} -->\n\n- Fix validator edge"
            " case.\n\n## 0.2.0\n\n- Old.\n",
        )
        self._write_changelog(
            "a2ui-agent-sdk",
            "# Changelog\n\n## 0.8.0\n\n- Add streaming support.\n\n## 0.7.0\n\n-"
            " Old.\n",
        )
        self._write_changelog(
            "a2ui-a2a",
            "# Changelog\n\n## 0.1.0\n\n- Initial release.\n",
        )
        self._write_changelog(
            "a2ui-adk",
            "# Changelog\n\n## 0.1.0\n\n- Initial release.\n",
        )
        self._write_changelog(
            "a2ui-agent-experimental",
            "# Changelog\n\n## 0.1.0\n\n- Initial release.\n",
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def _write_changelog(self, pkg_name: str, content: str) -> None:
        path = os.path.join(self.repo_root, _pkg(pkg_name).changelog_path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(content)

    def test_derives_versions_from_headings_without_bump(self):
        """Mixed bump levels (patch + minor) succeed in one release run."""
        plan = rv.build_plan("a2ui-agent-sdk,a2ui-core", self.repo_root)
        self.assertEqual(
            [(e["pypi_name"], e["version"]) for e in plan],
            [("a2ui-core", "0.2.1"), ("a2ui-agent-sdk", "0.8.0")],
        )

    def test_all_follows_dependency_order(self):
        plan = rv.build_plan("all", self.repo_root)
        self.assertEqual(
            [entry["pypi_name"] for entry in plan],
            [
                "a2ui-core",
                "a2ui-agent-sdk",
                "a2ui-a2a",
                "a2ui-adk",
                "a2ui-agent-experimental",
            ],
        )

    def test_agent_experimental_bootstrap_version_from_zero(self):
        entry = rv.build_plan("a2ui-agent-experimental", self.repo_root, bump="minor")[
            0
        ]
        self.assertEqual(entry["directory"], _pkg("a2ui-agent-experimental").directory)
        self.assertEqual(entry["version"], "0.1.0")
        self.assertEqual(entry["tag"], "python/a2ui-agent-experimental/v0.1.0")

    def test_notes_delegates_to_read_section_and_strips_html_comments(self):
        entry = rv.build_plan("a2ui-core", self.repo_root)[0]
        self.assertEqual(entry["notes"], "- Fix validator edge case.")
        self.assertNotIn("<!--", entry["notes"])
        self.assertEqual(entry["tag"], _pkg("a2ui-core").tag_for("0.2.1"))
        self.assertEqual(entry["directory"], _pkg("a2ui-core").directory)

    def test_bump_crosscheck_passes_when_matching(self):
        entry = rv.build_plan("a2ui-core", self.repo_root, bump="patch")[0]
        self.assertEqual(entry["version"], "0.2.1")
        # Untagged brand-new package starts from 0.0.0 -> minor gives 0.1.0.
        a2a_entry = rv.build_plan("a2ui-a2a", self.repo_root, bump="minor")[0]
        self.assertEqual(a2a_entry["version"], "0.1.0")

    def test_bump_crosscheck_fails_on_mismatch(self):
        with self.assertRaisesRegex(ValueError, "does not match --bump minor"):
            rv.build_plan("a2ui-core", self.repo_root, bump="minor")

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = rv.main([
                "plan",
                "--package",
                "a2ui-core",
                "--bump",
                "minor",
                "--repo-root",
                self.repo_root,
            ])
        self.assertEqual(code, 1)
        self.assertIn("does not match --bump minor", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_missing_newer_heading_fails_cleanly(self):
        self._write_changelog("a2ui-core", "# Changelog\n\n## 0.2.0\n\n- Old.\n")
        with self.assertRaises(ValueError) as ctx:
            rv.build_plan("a2ui-core", self.repo_root)
        self.assertIn("a2ui-core", str(ctx.exception))
        self.assertIn("python/a2ui_core/CHANGELOG.md", str(ctx.exception))

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = rv.main(
                ["plan", "--package", "a2ui-core", "--repo-root", self.repo_root]
            )
        self.assertEqual(code, 1)
        self.assertIn("a2ui-core", err.getvalue())
        self.assertIn("python/a2ui_core/CHANGELOG.md", err.getvalue())
        self.assertIn("no '## X.Y.Z' heading newer than 0.2.0", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_multiple_headings_above_tag_fail_in_plan(self):
        self._write_changelog(
            "a2ui-core",
            "# Changelog\n\n## 0.2.2\n\n- B.\n\n## 0.2.1\n\n- A.\n\n## 0.2.0\n\n"
            "- Old.\n",
        )
        with self.assertRaises(ValueError) as ctx:
            rv.build_plan("a2ui-core", self.repo_root)
        self.assertIn("0.2.2, 0.2.1", str(ctx.exception))
        self.assertIn("a2ui-core", str(ctx.exception))

    def test_empty_section_fails_via_read_section(self):
        self._write_changelog(
            "a2ui-core", "# Changelog\n\n## 0.2.1\n\n## 0.2.0\n\n- Old.\n"
        )
        with self.assertRaises(release_notes.ReleaseNotesError):
            rv.build_plan("a2ui-core", self.repo_root)

    def test_cli_writes_output_file(self):
        out_path = os.path.join(self.repo_root, "plan.json")
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = rv.main([
                "plan",
                "--package",
                "a2ui-core",
                "--output",
                out_path,
                "--repo-root",
                self.repo_root,
            ])
        self.assertEqual(code, 0, err.getvalue())
        with open(out_path, encoding="utf-8") as handle:
            data = json.load(handle)
        self.assertEqual(data[0]["version"], "0.2.1")


class CheckCommandTest(unittest.TestCase):

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.repo_root = self.temp_dir.name
        _run_git(self.repo_root, "init", "-b", "main")
        _run_git(self.repo_root, "config", "user.name", "Test")
        _run_git(self.repo_root, "config", "user.email", "test@test.local")
        _run_git(self.repo_root, "commit", "--allow-empty", "-m", "Initial")
        self.head_sha = _run_git(self.repo_root, "rev-parse", "HEAD").stdout.strip()
        _run_git(self.repo_root, "tag", _pkg("a2ui-core").tag_for("0.2.0"))
        _run_git(self.repo_root, "tag", _pkg("a2ui-agent-sdk").tag_for("0.7.0"))

        pyprojects = {
            "a2ui-core": '[project]\nname = "a2ui-core"\n',
            "a2ui-agent-sdk": (
                '[project]\nname = "a2ui-agent-sdk"\ndependencies = [\n'
                '  "a2ui-core>=0.2.0,<0.3.0",\n]\n'
            ),
            "a2ui-a2a": (
                '[project]\nname = "a2ui-a2a"\ndependencies = [\n'
                '  "a2a-sdk>=0.3.0,<0.4.0",\n  "a2ui-agent-sdk>0.7.0",\n]\n'
            ),
            "a2ui-adk": (
                '[project]\nname = "a2ui-adk"\ndependencies = [\n'
                '  "a2ui-agent-sdk>0.7.0",\n]\n'
                "[project.optional-dependencies]\n"
                'a2a = ["a2ui-a2a>=0.1.0", "google-adk[a2a]>=1.28.1"]\n'
            ),
            "a2ui-agent-experimental": (
                '[project]\nname = "a2ui-agent-experimental"\ndependencies = [\n'
                '  "a2ui-core>=0.2.0",\n  "a2ui-agent-sdk>0.7.0",\n]\n'
            ),
        }
        changelogs = {
            "a2ui-core": (
                "# Changelog\n\n## 0.2.1\n\n- Something new.\n\n## 0.2.0\n\n- Old.\n"
            ),
            "a2ui-agent-sdk": (
                "# Changelog\n\n## 0.7.1\n\n- Something new.\n\n## 0.7.0\n\n- Old.\n"
            ),
            "a2ui-a2a": "# Changelog\n\n## 0.1.0\n\n- Initial release.\n",
            "a2ui-adk": "# Changelog\n\n## 0.1.0\n\n- Initial release.\n",
            "a2ui-agent-experimental": (
                "# Changelog\n\n## 0.1.0\n\n- Initial release.\n"
            ),
        }
        for name, content in pyprojects.items():
            pkg = _pkg(name)
            self._write(pkg.pyproject_path, content)
            self._write(pkg.changelog_path, changelogs[name])

    def _write(self, relative_path: str, content: str) -> None:
        path = os.path.join(self.repo_root, relative_path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(content)

    def _tag(self, tag: str) -> None:
        _run_git(self.repo_root, "tag", tag)

    def tearDown(self):
        self.temp_dir.cleanup()

    def _run(self, args: list[str]) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = rv.main(
                ["check", *args, "--skip-env-checks", "--repo-root", self.repo_root]
            )
        return code, out.getvalue(), err.getvalue()

    def test_single_package_heading_derived_without_bump_or_version(self):
        code, out, err = self._run(["--package", "a2ui-core"])
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-core 0.2.1", out)

    def test_single_package_with_version_success(self):
        code, out, err = self._run(["--package", "a2ui-core", "--version", "0.2.1"])
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-core 0.2.1", out)

    def test_single_package_with_matching_bump_success(self):
        code, out, err = self._run(["--package", "a2ui-core", "--bump", "patch"])
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-core 0.2.1", out)

    def test_single_package_with_mismatched_bump_errors(self):
        code, _, err = self._run(["--package", "a2ui-core", "--bump", "minor"])
        self.assertEqual(code, 1)
        self.assertIn("does not match --bump minor", err)

    def test_multi_package_heading_derived_supports_mixed_bumps(self):
        self._write(
            _pkg("a2ui-agent-sdk").changelog_path,
            "# Changelog\n\n## 0.8.0\n\n- Feature.\n\n## 0.7.0\n\n- Old.\n",
        )
        code, out, err = self._run(["--package", "a2ui-core,a2ui-agent-sdk"])
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-core 0.2.1", out)
        self.assertIn("Preflight checks passed for a2ui-agent-sdk 0.8.0", out)

    def test_both_packages_with_version_errors(self):
        code, _, err = self._run(
            ["--package", "a2ui-core,a2ui-agent-sdk", "--version", "0.2.1"]
        )
        self.assertEqual(code, 2)
        self.assertIn("--version cannot be used with more than one package", err)

    def test_version_and_bump_together_errors(self):
        code, _, err = self._run(
            ["--package", "a2ui-core", "--version", "0.2.1", "--bump", "patch"]
        )
        self.assertEqual(code, 2)
        self.assertIn("specify either --version or --bump, not both", err)

    def test_usage_errors_are_reported_before_environment_checks(self):
        out, err = io.StringIO(), io.StringIO()
        with (
            mock.patch.dict(os.environ, {"GITHUB_ACTIONS": ""}),
            mock.patch.object(rv, "check_environment") as env_check,
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = rv.main([
                "check",
                "--package",
                "a2ui-core",
                "--version",
                "0.2.1",
                "--bump",
                "patch",
                "--repo-root",
                self.repo_root,
            ])
        self.assertEqual(code, 2)
        env_check.assert_not_called()

    def test_environment_checks_are_skipped_in_github_actions(self):
        out, err = io.StringIO(), io.StringIO()
        with (
            mock.patch.dict(os.environ, {"GITHUB_ACTIONS": "true"}),
            mock.patch.object(rv, "check_environment") as env_check,
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = rv.main([
                "check",
                "--package",
                "a2ui-core",
                "--version",
                "0.2.1",
                "--repo-root",
                self.repo_root,
            ])
        self.assertEqual(code, 0)
        env_check.assert_not_called()

    def test_verify_release_rejects_unreleased_heading(self):
        self._write(
            _pkg("a2ui-core").changelog_path,
            "# Changelog\n\n## Unreleased\n\n## 0.2.1\n\n- Entry.\n\n## 0.2.0\n\n-"
            " Old.\n",
        )
        code, _, err = self._run(["--package", "a2ui-core", "--version", "0.2.1"])
        self.assertEqual(code, 1)
        self.assertIn("## Unreleased", err)

    def test_verify_release_rejects_missing_section(self):
        code, _, err = self._run(["--package", "a2ui-core", "--version", "0.2.9"])
        self.assertEqual(code, 1)
        self.assertIn("no '## 0.2.9' section found", err)

    def test_verify_release_rejects_existing_tag(self):
        code, _, err = self._run(["--package", "a2ui-core", "--version", "0.2.0"])
        self.assertEqual(code, 1)
        self.assertIn("already exists", err)

    def test_check_rejects_intermediate_heading_even_with_explicit_version(self):
        self._write(
            _pkg("a2ui-core").changelog_path,
            "# Changelog\n\n## 0.2.2\n\n- B.\n\n## 0.2.1\n\n- A.\n\n## 0.2.0\n\n"
            "- Old.\n",
        )
        code, _, err = self._run(["--package", "a2ui-core", "--version", "0.2.2"])
        self.assertEqual(code, 1)
        self.assertIn("0.2.2, 0.2.1", err)

    def test_verify_release_warns_on_carried_marker(self):
        self._write(
            _pkg("a2ui-core").changelog_path,
            "# Changelog\n\n## 0.2.1\n\n"
            f"{release_notes.CARRIED_MARKER}\n- Entry.\n\n## 0.2.0\n\n- Old.\n",
        )
        code, out, err = self._run(["--package", "a2ui-core", "--version", "0.2.1"])
        self.assertEqual(code, 0)
        self.assertIn("Preflight checks passed for a2ui-core 0.2.1", out)
        self.assertIn("warning:", err)
        self.assertIn("carried-notes marker", err)

    def test_catches_pin_violation(self):
        self._write(
            _pkg("a2ui-core").changelog_path,
            "# Changelog\n\n## 0.3.0\n\n- Breaking.\n\n## 0.2.0\n\n- Old.\n",
        )
        self._write(
            _pkg("a2ui-agent-sdk").changelog_path,
            "# Changelog\n\n## 0.8.0\n\n- Feature.\n\n## 0.7.0\n\n- Old.\n",
        )
        code, out, err = self._run(
            ["--package", "a2ui-core,a2ui-agent-sdk", "--bump", "minor"]
        )
        self.assertEqual(code, 1)
        self.assertIn("falls outside the a2ui-core>=0.2.0,<0.3.0 range", err)
        self.assertIn("Preflight checks passed for a2ui-agent-sdk 0.8.0", out)

    def test_all_packages_success(self):
        code, out, err = self._run(["--package", "all"])
        self.assertEqual(code, 0, err)
        for name, version in (
            ("a2ui-core", "0.2.1"),
            ("a2ui-agent-sdk", "0.7.1"),
            ("a2ui-a2a", "0.1.0"),
            ("a2ui-adk", "0.1.0"),
            ("a2ui-agent-experimental", "0.1.0"),
        ):
            self.assertIn(f"Preflight checks passed for {name} {version}", out)

    def test_experimental_needs_a_released_agent_sdk_inside_its_pin(self):
        code, _, err = self._run(["--package", "a2ui-agent-experimental"])
        self.assertEqual(code, 1)
        self.assertIn("requires a2ui-agent-sdk>0.7.0", err)
        self.assertIn("latest release of a2ui-agent-sdk is 0.7.0", err)

        self._tag(_pkg("a2ui-agent-sdk").tag_for("0.8.0"))
        code, out, err = self._run(
            ["--package", "a2ui-agent-experimental", "--bump", "minor"]
        )
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-agent-experimental 0.1.0", out)

    def test_first_integration_release_checks_pin(self):
        self._write(
            _pkg("a2ui-a2a").changelog_path,
            "# Changelog\n\n## 0.0.1\n\n- Too low.\n",
        )
        code, _, err = self._run(["--package", "all"])
        self.assertEqual(code, 1)
        self.assertIn("a2ui-a2a 0.0.1 falls outside the a2ui-a2a>=0.1.0 range", err)

    def test_integration_needs_a_released_agent_sdk_inside_its_pin(self):
        code, _, err = self._run(["--package", "a2ui-a2a"])
        self.assertEqual(code, 1)
        self.assertIn("requires a2ui-agent-sdk>0.7.0", err)
        self.assertIn("latest release of a2ui-agent-sdk is 0.7.0", err)

    def test_integration_needs_its_unreleased_dependency(self):
        self._tag(_pkg("a2ui-agent-sdk").tag_for("0.8.0"))
        code, _, err = self._run(["--package", "a2ui-adk"])
        self.assertEqual(code, 1)
        self.assertIn("a2ui-a2a, which has not been released yet", err)

    def test_plan_marks_dependencies_as_released_in_the_same_run(self):
        plan = os.path.join(self.repo_root, "release-plan.json")
        with open(plan, "w", encoding="utf-8") as handle:
            json.dump(
                [
                    {"pypi_name": "a2ui-agent-sdk", "version": "0.8.0"},
                    {"pypi_name": "a2ui-a2a", "version": "0.1.0"},
                ],
                handle,
            )
        code, out, err = self._run(
            ["--package", "a2ui-a2a", "--version", "0.1.0", "--plan", plan]
        )
        self.assertEqual(code, 0, err)
        self.assertIn("Preflight checks passed for a2ui-a2a 0.1.0", out)

    def test_invalid_version_fails_gracefully(self):
        code, _, err = self._run(["--package", "a2ui-core", "--version", "invalid"])
        self.assertEqual(code, 1)
        self.assertIn("invalid version 'invalid'", err)


class CheckEnvironmentTest(unittest.TestCase):
    """Runs the environment checks against a real clone of a local remote."""

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        base = self.temp_dir.name
        self.remote_url = os.path.join(base, "a2ui-project", "a2ui.git")
        self.repo_root = os.path.join(base, "work")
        os.makedirs(self.repo_root)
        _run_git(base, "init", "--bare", "-b", "main", self.remote_url)
        _run_git(self.repo_root, "init", "-b", "main")
        _run_git(self.repo_root, "config", "user.name", "Test")
        _run_git(self.repo_root, "config", "user.email", "test@test.local")
        for pkg in rv.RELEASE_ORDER:
            self._write(pkg.pyproject_path, "[project]\n")
        _run_git(self.repo_root, "add", ".")
        _run_git(self.repo_root, "commit", "-m", "Initial")
        _run_git(self.repo_root, "remote", "add", "origin", self.remote_url)
        _run_git(self.repo_root, "push", "origin", "main")

        self.gh_installed = True
        self.gh_auth_rc = 0
        self.gh_push = "true"
        self.git_identity_unset = False

    def tearDown(self):
        self.temp_dir.cleanup()

    def _write(self, relative_path: str, content: str) -> None:
        path = os.path.join(self.repo_root, relative_path)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(content)

    def _fake_run(self, cmd, **kwargs):
        def result(returncode=0, stdout="", stderr=""):
            return subprocess.CompletedProcess(cmd, returncode, stdout, stderr)

        if cmd[0] == "gh":
            if cmd[1] == "auth":
                return result(self.gh_auth_rc)
            if cmd[1] == "api":
                return result(stdout=self.gh_push + "\n")
            raise AssertionError(f"unexpected gh call {cmd}")
        if self.git_identity_unset and cmd[:2] == ["git", "config"]:
            return result(1)
        kwargs.setdefault("env", _git_env())
        return subprocess.run(cmd, **kwargs)

    def _check(self, cwd=None):
        return rv.check_environment(
            self.repo_root,
            cwd=cwd,
            run=self._fake_run,
            which=lambda name: f"/usr/bin/{name}" if self.gh_installed else None,
        )

    def test_clean_checkout_in_sync_with_main_passes(self):
        report = self._check(cwd=self.repo_root)
        self.assertEqual(report.errors, [])
        self.assertEqual(report.warnings, [])
        self.assertEqual(report.remote, "origin")

    def test_not_an_a2ui_checkout_is_fatal(self):
        os.remove(os.path.join(self.repo_root, _pkg("a2ui-core").pyproject_path))
        report = self._check()
        self.assertTrue(report.fatal)
        self.assertEqual(len(report.errors), 1)
        self.assertIn("is not an a2ui checkout", report.errors[0])
        self.assertIn("Action needed", report.errors[0])

    def test_running_from_a_subdirectory_only_warns(self):
        subdir = os.path.join(self.repo_root, "python")
        report = self._check(cwd=subdir)
        self.assertEqual(report.errors, [])
        self.assertEqual(len(report.warnings), 1)
        self.assertIn("not the repository root", report.warnings[0])

    def test_unset_git_identity_is_an_error(self):
        self.git_identity_unset = True
        report = self._check()
        self.assertTrue(any("git config user.name" in e for e in report.errors))
        self.assertTrue(any("git config user.email" in e for e in report.errors))

    def test_missing_gh_is_an_error(self):
        self.gh_installed = False
        report = self._check()
        self.assertTrue(any("is not installed" in e for e in report.errors))

    def test_unauthenticated_gh_is_an_error(self):
        self.gh_auth_rc = 1
        report = self._check()
        self.assertTrue(any("not authenticated" in e for e in report.errors))

    def test_no_write_access_is_an_error(self):
        self.gh_push = "false"
        report = self._check()
        self.assertTrue(any("no write access" in e for e in report.errors))

    def test_uncommitted_change_to_a_tracked_file_is_an_error(self):
        self._write(_pkg("a2ui-core").pyproject_path, "[project]\nname = 'edited'\n")
        report = self._check()
        self.assertEqual(len(report.errors), 1)
        self.assertIn("uncommitted changes", report.errors[0])

    def test_untracked_files_are_ignored(self):
        self._write("python/a2ui_core/.venv/marker", "")
        report = self._check()
        self.assertEqual(report.errors, [])

    def test_local_commit_not_on_main_is_an_error(self):
        self._write(
            _pkg("a2ui-agent-sdk").pyproject_path, "[project]\ndependencies = []\n"
        )
        _run_git(self.repo_root, "commit", "-am", "Widen the pin locally")
        report = self._check()
        self.assertEqual(len(report.errors), 1)
        self.assertIn("differ from origin/main", report.errors[0])

    def test_changes_outside_the_packages_are_ignored(self):
        self._write("docs/notes.md", "local notes\n")
        _run_git(self.repo_root, "add", ".")
        _run_git(self.repo_root, "commit", "-m", "Unrelated local commit")
        report = self._check()
        self.assertEqual(report.errors, [])

    def test_canonical_remote_is_found_by_url_not_name(self):
        _run_git(self.repo_root, "remote", "rename", "origin", "upstream")
        _run_git(
            self.repo_root,
            "remote",
            "add",
            "origin",
            "https://github.com/someone/a2ui.git",
        )
        report = self._check()
        self.assertEqual(report.remote, "upstream")
        self.assertEqual(report.errors, [])

    def test_missing_canonical_remote_is_an_error(self):
        _run_git(self.repo_root, "remote", "remove", "origin")
        report = self._check()
        self.assertIsNone(report.remote)
        self.assertTrue(any("no git remote points at" in e for e in report.errors))


class CheckCommandEnvironmentTest(unittest.TestCase):
    """How `check` reports environment problems, without the network."""

    def _main(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with (
            mock.patch.dict(os.environ, {"GITHUB_ACTIONS": ""}),
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = rv.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_outside_a_git_checkout_fails_without_a_traceback(self):
        not_a_repo = subprocess.CalledProcessError(128, ["git", "rev-parse"])
        with mock.patch.object(rv, "_git", side_effect=not_a_repo):
            code, _, err = self._main(["check", "--package", "a2ui-core"])
        self.assertEqual(code, 1)
        self.assertIn("is not inside a git checkout", err)
        self.assertNotIn("Traceback", err)

    def test_repo_root_outside_a_git_checkout_fails_without_a_traceback(self):
        with tempfile.TemporaryDirectory() as plain_dir:
            code, out, err = self._main([
                "check",
                "--package",
                "a2ui-core,a2ui-agent-sdk",
                "--repo-root",
                plain_dir,
            ])
        self.assertEqual(code, 1)
        self.assertIn("is not inside a git checkout", err)
        self.assertNotIn("Traceback", err)
        self.assertEqual(out, "")

    def test_other_repository_stops_before_package_checks(self):
        with tempfile.TemporaryDirectory() as other:
            _run_git(other, "init")
            code, out, err = self._main([
                "check",
                "--package",
                "a2ui-core,a2ui-agent-sdk",
                "--repo-root",
                other,
            ])
        self.assertEqual(code, 1)
        self.assertIn("is not an a2ui checkout", err)
        self.assertEqual(out, "")


class SubcommandsTest(unittest.TestCase):

    def test_tag_subcommand_works_outside_git_repo(self):
        out, err = io.StringIO(), io.StringIO()
        with (
            tempfile.TemporaryDirectory() as plain_dir,
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(err),
        ):
            code = rv.main([
                "tag",
                "--package",
                "a2ui-core",
                "--version",
                "1.2.3",
                "--repo-root",
                plain_dir,
            ])
        self.assertEqual(code, 0, err.getvalue())
        self.assertEqual(out.getvalue().strip(), _pkg("a2ui-core").tag_for("1.2.3"))

    def test_current_and_next_subcommands(self):
        with tempfile.TemporaryDirectory() as repo:
            _run_git(repo, "init", "-q")
            _run_git(repo, "config", "user.name", "Test")
            _run_git(repo, "config", "user.email", "test@test.local")
            _run_git(repo, "commit", "--allow-empty", "-m", "init")
            _run_git(repo, "tag", _pkg("a2ui-core").tag_for("0.4.0"))

            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = rv.main(
                    ["current", "--package", "a2ui-core", "--repo-root", repo]
                )
            self.assertEqual(code, 0, err.getvalue())
            self.assertEqual(out.getvalue().strip(), "0.4.0")

            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = rv.main([
                    "next",
                    "--package",
                    "a2ui-core",
                    "--bump",
                    "minor",
                    "--repo-root",
                    repo,
                ])
            self.assertEqual(code, 0, err.getvalue())
            lines = out.getvalue().strip().splitlines()
            self.assertEqual(lines, ["0.5.0", _pkg("a2ui-core").tag_for("0.5.0")])

    def test_notes_and_cut_changelog_subcommands_are_removed(self):
        for removed in ("notes", "cut-changelog"):
            with self.subTest(command=removed):
                err = io.StringIO()
                with (
                    contextlib.redirect_stderr(err),
                    self.assertRaises(SystemExit) as exit_,
                ):
                    rv.main([removed, "--package", "a2ui-core"])
                self.assertEqual(exit_.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
