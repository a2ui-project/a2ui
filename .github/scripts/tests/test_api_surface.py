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

"""Tests for .github/scripts/api_surface.py."""

import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import unittest
from unittest import mock
import urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import api_surface as apis  # noqa: E402
import release_notes as rn  # noqa: E402


def _git_env() -> dict[str, str]:
    env = dict(os.environ)
    env["GIT_CONFIG_GLOBAL"] = "/dev/null"
    env["GIT_CONFIG_NOSYSTEM"] = "1"
    env["GIT_AUTHOR_NAME"] = "Test"
    env["GIT_AUTHOR_EMAIL"] = "test@example.com"
    env["GIT_COMMITTER_NAME"] = "Test"
    env["GIT_COMMITTER_EMAIL"] = "test@example.com"
    return env


def _run_git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=cwd,
        env=_git_env(),
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


class _TempGitRepo:
    """Helper to create an isolated temporary git repository for tests."""

    def __init__(self, tmp_dir: str):
        self.root = Path(tmp_dir)
        _run_git(self.root, "init", "-b", "main")

    def write(self, rel_path: str, content: str) -> None:
        target = self.root / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(textwrap.dedent(content), encoding="utf-8")

    def remove(self, rel_path: str) -> None:
        (self.root / rel_path).unlink()

    def commit(self, message: str) -> str:
        _run_git(self.root, "add", "-A")
        _run_git(self.root, "commit", "-m", message)
        return _run_git(self.root, "rev-parse", "HEAD")

    def tag(self, name: str) -> None:
        _run_git(self.root, "tag", name)


class _BytesResponse(io.BytesIO):

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _make_tarball(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as archive:
        for name, content in files.items():
            encoded = content.encode("utf-8")
            info = tarfile.TarInfo(name=name)
            info.size = len(encoded)
            archive.addfile(info, io.BytesIO(encoded))
    return buf.getvalue()


def _spec(**overrides) -> rn.PackageSpec:
    base = dict(
        id="web_core",
        ecosystem="npm",
        name="@a2ui/web_core",
        paths=("typescript/core/web_core/",),
        exclude=("typescript/core/web_core/tests/", "**/*.test.ts", "**/*.md"),
        changelog="typescript/core/web_core/CHANGELOG.md",
        tag="npm/web_core/v{version}",
        internal_deps=(),
        pre_1_0_feature_bump="minor",
        auto_tag=True,
    )
    base.update(overrides)
    return rn.PackageSpec(**base)


class TypeScriptDtsDiffTest(unittest.TestCase):

    def test_removal_narrowing_optional_addition_and_unknown(self):
        before_dts = {
            "src/index.d.ts": textwrap.dedent("""\
                // Line comment with fake export class Ignored {}
                /* Block comment with export function nope(): void; */
                export declare class Surface {
                    readonly id: string;
                    catalog: string;
                    dispose(force?: boolean): void;
                    render(node: string | number, mode?: string): string;
                    process(input: Foo): Bar;
                    private _secret: string;
                }
                export declare function parse(text: string): string;
                export type Mode = "fast" | "safe";
                export declare enum Status {
                    Ok = "ok",
                    Err = "err"
                }
                export declare class LegacyHelper {
                    run(): void;
                }
                """),
        }
        after_dts = {
            "src/index.d.ts": textwrap.dedent("""\
                export declare class Surface {
                    readonly id: string;
                    defaultCatalog: string;
                    dispose(force: boolean, reason: string): void;
                    render(node: string, mode?: string): string;
                    process(input: Baz): Bar;
                }
                export declare function parse(text: string, strict?: boolean): string;
                export type Mode = "fast";
                export declare enum Status {
                    Ok = "ok",
                    Err = "error"
                }
                export declare class NewWidget {
                    mount(): void;
                }
                """),
        }

        before_syms = apis.parse_dts_tree(before_dts)
        after_syms = apis.parse_dts_tree(after_dts)
        removed, changed, added = apis._diff_symbol_maps(
            before_syms, after_syms, check_param_names=False
        )

        # Private fields ignored; removed parent collapses its child methods.
        removed_names = [item["symbol"] for item in removed]
        self.assertEqual(removed_names, ["LegacyHelper", "Surface.catalog"])

        # Newly added parent collapses its child methods; new member on existing
        # class is reported.
        added_names = [item["symbol"] for item in added]
        self.assertEqual(added_names, ["NewWidget", "Surface.defaultCatalog"])

        by_sym = {item["symbol"]: item for item in changed}
        # Optional param made required + required param added -> breaking True.
        self.assertIs(by_sym["Surface.dispose"]["breaking"], True)
        # Parameter union narrowed (string | number -> string) -> breaking True.
        self.assertIs(by_sym["Surface.render"]["breaking"], True)
        # Opaque custom type Foo -> Baz -> breaking "unknown".
        self.assertEqual(by_sym["Surface.process"]["breaking"], "unknown")
        # Optional parameter added at end -> breaking False.
        self.assertIs(by_sym["parse"]["breaking"], False)
        # Type alias union narrowed ("fast" | "safe" -> "fast") -> breaking True.
        self.assertIs(by_sym["Mode"]["breaking"], True)
        # Enum member value changed -> breaking True.
        self.assertIs(by_sym["Status.Err"]["breaking"], True)

    def test_param_removed_and_export_list_aliasing(self):
        before = apis.parse_dts_content(
            textwrap.dedent("""\
                declare function send(a: string, b: number): void;
                declare const VERSION: string;
                export { send as dispatch, VERSION };
                """),
            "src/index.d.ts",
        )
        after = apis.parse_dts_content(
            textwrap.dedent("""\
                declare function send(a: string): void;
                declare const VERSION: number;
                export { send as dispatch, VERSION };
                """),
            "src/index.d.ts",
        )
        removed, changed, added = apis._diff_symbol_maps(before, after)
        self.assertEqual(removed, [])
        self.assertEqual(added, [])
        by_sym = {item["symbol"]: item for item in changed}
        # Param removed -> breaking True.
        self.assertIs(by_sym["dispatch"]["breaking"], True)
        # Disjoint primitive string -> number -> breaking True.
        self.assertIs(by_sym["VERSION"]["breaking"], True)

    def test_ts_param_widening_and_return_widening(self):
        before = apis.parse_dts_content(
            textwrap.dedent("""\
                export declare function widenParam(x: string): string;
                export declare function widenReturn(x: string): string;
                export declare function renameParam(oldName: string): void;
                """),
            "src/index.d.ts",
        )
        after = apis.parse_dts_content(
            textwrap.dedent("""\
                export declare function widenParam(x: string | number): string;
                export declare function widenReturn(x: string): string | undefined;
                export declare function renameParam(newName: string): void;
                """),
            "src/index.d.ts",
        )
        _, changed, _ = apis._diff_symbol_maps(before, after, check_param_names=False)
        by_sym = {item["symbol"]: item for item in changed}
        self.assertIs(by_sym["widenParam"]["breaking"], False)
        self.assertIs(by_sym["widenReturn"]["breaking"], True)
        self.assertIs(by_sym["renameParam"]["breaking"], False)

    def test_ts_property_optionality_and_readonly_changes(self):
        before = apis.parse_dts_content(
            textwrap.dedent("""\
                export interface Config {
                    optToReq?: string;
                    reqToOpt: string;
                    mutToReadonly: string;
                    readonly roToMut: string;
                }
                """),
            "src/index.d.ts",
        )
        after = apis.parse_dts_content(
            textwrap.dedent("""\
                export interface Config {
                    optToReq: string;
                    reqToOpt?: string;
                    readonly mutToReadonly: string;
                    roToMut: string;
                }
                """),
            "src/index.d.ts",
        )
        _, changed, _ = apis._diff_symbol_maps(before, after)
        by_sym = {item["symbol"]: item for item in changed}
        self.assertIs(by_sym["Config.optToReq"]["breaking"], True)
        self.assertIs(by_sym["Config.reqToOpt"]["breaking"], True)
        self.assertIs(by_sym["Config.mutToReadonly"]["breaking"], True)
        self.assertIs(by_sym["Config.roToMut"]["breaking"], False)

    def test_versioned_subpaths_detect_v1_0_modifications_and_removals(self):
        shared_dts = textwrap.dedent("""\
            export interface Action {
                name: string;
            }
            export type Mode = "fast" | "safe";
            """)
        before_dts = {
            "src/index.d.ts": "export declare const ROOT_FLAG: boolean;\n",
            "src/v0_8/types/primitives.d.ts": shared_dts,
            "src/v0_9/schema/common-types.d.ts": shared_dts,
            "src/v1_0/schema/common-types.d.ts": shared_dts,
            "src/0.8/surface.d.ts": (
                "export declare class Surface { render(): void; }\n"
            ),
        }
        after_modified_dts = {
            "src/index.d.ts": "export declare const ROOT_FLAG: boolean;\n",
            "src/v0_8/types/primitives.d.ts": shared_dts,
            "src/v0_9/schema/common-types.d.ts": shared_dts,
            "src/v1_0/schema/common-types.d.ts": textwrap.dedent("""\
                export interface Action {
                    name: number;
                }
                export type Mode = "fast";
                """),
            "src/0.8/surface.d.ts": (
                "export declare class Surface { render(): void; }\n"
            ),
        }
        before_syms = apis.parse_dts_tree(before_dts)
        self.assertIn("ROOT_FLAG", before_syms)
        self.assertIn("v0_8:Action", before_syms)
        self.assertIn("v0_9:Action", before_syms)
        self.assertIn("v1_0:Action", before_syms)
        self.assertIn("0.8:Surface", before_syms)

        removed, changed, added = apis._diff_symbol_maps(
            before_syms, apis.parse_dts_tree(after_modified_dts)
        )
        self.assertEqual(removed, [])
        self.assertEqual(added, [])
        by_sym = {item["symbol"]: item for item in changed}
        self.assertEqual(sorted(by_sym), ["v1_0:Action.name", "v1_0:Mode"])
        self.assertIs(by_sym["v1_0:Action.name"]["breaking"], True)
        self.assertIs(by_sym["v1_0:Mode"]["breaking"], True)

        # Removing v1_0 Action (and deleting 0.8 Surface) while v0_8/v0_9 keep
        # Action must report v1_0:Action and 0.8:Surface as removed and collapse
        # their child members.
        after_removed_dts = {
            "src/index.d.ts": "export declare const ROOT_FLAG: boolean;\n",
            "src/v0_8/types/primitives.d.ts": shared_dts,
            "src/v0_9/schema/common-types.d.ts": shared_dts,
            "src/v1_0/schema/common-types.d.ts": (
                'export type Mode = "fast" | "safe";\n'
            ),
        }
        removed_2, changed_2, added_2 = apis._diff_symbol_maps(
            before_syms, apis.parse_dts_tree(after_removed_dts)
        )
        self.assertEqual(changed_2, [])
        self.assertEqual(added_2, [])
        self.assertEqual(
            [item["symbol"] for item in removed_2], ["0.8:Surface", "v1_0:Action"]
        )


class NpmTarballAndFallbackTest(unittest.TestCase):

    def test_fetch_npm_tarball_extracts_dts_and_skips_tests(self):
        tgz = _make_tarball({
            "package/package.json": json.dumps({"name": "@a2ui/web_core"}),
            "package/src/index.d.ts": "export declare function hello(): void;\n",
            "package/src/index.test.d.ts": (
                "export declare function testOnly(): void;\n"
            ),
            "package/test/helper.d.ts": "export declare function helperOnly(): void;\n",
            "package/src/test/inner.d.ts": (
                "export declare function innerOnly(): void;\n"
            ),
            "package/dist/extra.d.ts": "export declare const X: number;\n",
        })
        meta_url = "https://registry.npmjs.org/@a2ui%2Fweb_core/0.15.0"
        tarball_url = "https://registry.npmjs.org/@a2ui/web_core/-/web_core-0.15.0.tgz"

        def fake_fetch(url: str):
            if url == meta_url:
                return _BytesResponse(
                    json.dumps({"dist": {"tarball": tarball_url}}).encode()
                )
            if url == tarball_url:
                return _BytesResponse(tgz)
            raise urllib.error.HTTPError(url, 404, "not found", {}, None)

        dts = apis.fetch_npm_tarball_dts(_spec(), "0.15.0", fetch=fake_fetch)
        self.assertIsNotNone(dts)
        self.assertEqual(sorted(dts.keys()), ["extra.d.ts", "src/index.d.ts"])

    def test_npm_tarball_used_for_published_tag_anchor(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "typescript/core/web_core/package.json",
                json.dumps({"name": "@a2ui/web_core", "version": "0.15.0"}),
            )
            repo.write("typescript/core/web_core/src/index.ts", "export const a = 1;\n")
            repo.commit("initial")
            repo.tag("npm/web_core/v0.15.0")
            repo.write(
                "typescript/core/web_core/src/index.ts",
                "export const a = 1;\nexport const b = 2;\n",
            )
            # Pre-populate HEAD dist/ so HEAD doesn't need yarn.
            repo.write(
                "typescript/core/web_core/dist/src/index.d.ts",
                "export declare const a: number;\nexport declare const b: number;\n",
            )
            head = repo.commit("feat: add b")

            tgz = _make_tarball({
                "package/src/index.d.ts": "export declare const a: number;\n",
            })
            meta_url = "https://registry.npmjs.org/@a2ui%2Fweb_core/0.15.0"
            tarball_url = (
                "https://registry.npmjs.org/@a2ui/web_core/-/web_core-0.15.0.tgz"
            )

            def fake_fetch(url: str):
                if url == meta_url:
                    return _BytesResponse(
                        json.dumps({"dist": {"tarball": tarball_url}}).encode()
                    )
                if url == tarball_url:
                    return _BytesResponse(tgz)
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)

            with mock.patch.object(apis, "_run_yarn_build", return_value=True):
                result = apis.diff_package_surface(
                    _spec(),
                    "npm/web_core/v0.15.0",
                    head,
                    repo.root,
                    fetch=fake_fetch,
                )

            self.assertEqual(result["status"], "ok")
            self.assertIsNone(result["reason"])
            self.assertEqual(result["removed"], [])
            self.assertEqual(result["changed"], [])
            self.assertEqual([item["symbol"] for item in result["added"]], ["b"])

    def test_anchor_build_failed_degrades_with_approx_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "typescript/core/web_core/src/surface.ts", "export const a = 1;\n"
            )
            repo.write("typescript/core/web_core/tests/surface.test.ts", "// test\n")
            base = repo.commit("base")
            repo.write(
                "typescript/core/web_core/src/surface.ts", "export const a = 2;\n"
            )
            repo.write("typescript/core/web_core/src/helper.test.ts", "// src test\n")
            repo.write("typescript/core/web_core/tests/surface.test.ts", "// test 2\n")
            repo.write("typescript/core/web_core/README.md", "# docs\n")
            head = repo.commit("change")

            def failing_fetch(url: str):
                raise urllib.error.HTTPError(url, 404, "not found", {}, None)

            with mock.patch.object(apis, "_build_ts_in_worktree", return_value=None):
                result = apis.diff_package_surface(
                    _spec(), base, head, repo.root, fetch=failing_fetch
                )

            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["reason"], "anchor_build_failed")
            self.assertEqual(result["removed"], [])
            self.assertEqual(result["changed"], [])
            self.assertEqual(result["added"], [])
            self.assertEqual(
                result["public_files_changed_approx"],
                ["typescript/core/web_core/src/surface.ts"],
            )

    def test_tarball_404_falls_back_to_worktree_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "typescript/core/web_core/package.json",
                json.dumps({"name": "@a2ui/web_core", "version": "0.15.0"}),
            )
            repo.write("typescript/core/web_core/src/index.ts", "export const a = 1;\n")
            repo.commit("initial")
            repo.tag("npm/web_core/v0.15.0")
            repo.write(
                "typescript/core/web_core/dist/src/index.d.ts",
                "export declare function greet(name: string, loud?: boolean):"
                " string;\n",
            )
            head = repo.commit("add optional param")

            def not_found(url: str):
                raise urllib.error.HTTPError(url, 404, "not found", {}, None)

            baseline_dts = {
                "src/index.d.ts": (
                    "export declare function greet(name: string): string;\n"
                )
            }
            with (
                mock.patch.object(
                    apis, "_build_ts_in_worktree", return_value=baseline_dts
                ) as wt_mock,
                mock.patch.object(apis, "_run_yarn_build", return_value=True),
            ):
                result = apis.diff_package_surface(
                    _spec(), "npm/web_core/v0.15.0", head, repo.root, fetch=not_found
                )

            wt_mock.assert_called_once()
            self.assertEqual(result["status"], "ok")
            self.assertEqual(len(result["changed"]), 1)
            self.assertIs(result["changed"][0]["breaking"], False)

    def test_until_build_failure_does_not_use_stale_dist(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "typescript/core/web_core/package.json",
                json.dumps({"name": "@a2ui/web_core", "version": "0.15.0"}),
            )
            repo.write("typescript/core/web_core/src/index.ts", "export const a = 1;\n")
            repo.commit("initial")
            repo.tag("npm/web_core/v0.15.0")
            repo.write("typescript/core/web_core/src/index.ts", "export const a = 2;\n")
            # Stale dist/ left over from an earlier commit must NOT be trusted.
            repo.write(
                "typescript/core/web_core/dist/src/index.d.ts",
                "export declare const a: number;\n",
            )
            head = repo.commit("change")

            tgz = _make_tarball({
                "package/src/index.d.ts": "export declare const a: number;\n",
            })
            meta_url = "https://registry.npmjs.org/@a2ui%2Fweb_core/0.15.0"
            tarball_url = (
                "https://registry.npmjs.org/@a2ui/web_core/-/web_core-0.15.0.tgz"
            )

            def fake_fetch(url: str):
                if url == meta_url:
                    return _BytesResponse(
                        json.dumps({"dist": {"tarball": tarball_url}}).encode()
                    )
                if url == tarball_url:
                    return _BytesResponse(tgz)
                raise urllib.error.HTTPError(url, 404, "nf", {}, None)

            with (
                mock.patch.object(apis, "_run_yarn_build", return_value=False),
                mock.patch.object(apis, "_build_ts_in_worktree", return_value=None),
            ):
                result = apis.diff_package_surface(
                    _spec(), "npm/web_core/v0.15.0", head, repo.root, fetch=fake_fetch
                )

            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["reason"], "anchor_build_failed")

    def test_fetch_npm_tarball_rejects_untrusted_urls_and_oversized_payload(self):
        meta_url = "https://registry.npmjs.org/@a2ui%2Fweb_core/0.15.0"
        for bad_url in (
            "file:///etc/passwd",
            "http://registry.npmjs.org/@a2ui/web_core/-/web_core-0.15.0.tgz",
            "https://evil.example.com/pkg.tgz",
        ):
            fetched_urls: list[str] = []

            def fake_fetch(url: str, bad: str = bad_url):
                fetched_urls.append(url)
                if url == meta_url:
                    return _BytesResponse(
                        json.dumps({"dist": {"tarball": bad}}).encode()
                    )
                raise AssertionError(f"must not fetch untrusted URL: {url}")

            self.assertIsNone(
                apis.fetch_npm_tarball_dts(_spec(), "0.15.0", fetch=fake_fetch)
            )
            self.assertEqual(fetched_urls, [meta_url])

        tarball_url = "https://registry.npmjs.org/@a2ui/web_core/-/web_core-0.15.0.tgz"

        def big_fetch(url: str):
            if url == meta_url:
                return _BytesResponse(
                    json.dumps({"dist": {"tarball": tarball_url}}).encode()
                )
            return _BytesResponse(b"x" * 64)

        with mock.patch.object(apis, "MAX_TARBALL_BYTES", 32):
            self.assertIsNone(
                apis.fetch_npm_tarball_dts(_spec(), "0.15.0", fetch=big_fetch)
            )

    def test_worktree_cleanup_runs_remove_with_timeout_and_prune(self):
        calls: list[tuple[list[str], int | None]] = []

        def fake_run(cmd, **kwargs):
            calls.append((list(cmd), kwargs.get("timeout")))
            if cmd[:3] == ["git", "worktree", "add"]:
                raise subprocess.TimeoutExpired(cmd, 60)
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(apis.subprocess, "run", side_effect=fake_run),
        ):
            result = apis._build_ts_in_worktree(
                _spec(), "HEAD", Path(tmp), (_spec(),), 30
            )

        self.assertIsNone(result)
        cmds = [c[0][:3] for c in calls]
        self.assertEqual(
            cmds,
            [
                ["git", "worktree", "add"],
                ["git", "worktree", "remove"],
                ["git", "worktree", "prune"],
            ],
        )
        for _, timeout in calls:
            self.assertEqual(timeout, apis.WORKTREE_TIMEOUT_SECONDS)


class PythonAstDiffTest(unittest.TestCase):

    def _py_spec(self) -> rn.PackageSpec:
        return _spec(
            id="a2ui-core",
            ecosystem="python",
            name="a2ui-core",
            paths=("python/a2ui_core/",),
            exclude=("python/a2ui_core/tests/", "**/*.md"),
            changelog="python/a2ui_core/CHANGELOG.md",
            tag="python/a2ui-core/v{version}",
        )

    def test_all_exports_and_signature_classifications(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                from a2ui.core.impl import (
                    Surface,
                    add_required,
                    add_optional,
                    narrow_param,
                    opaque_change,
                    removed_export,
                )

                __all__ = [
                    "Surface",
                    "add_required",
                    "add_optional",
                    "narrow_param",
                    "opaque_change",
                    "removed_export",
                ]
                """,
            )
            repo.write(
                "python/a2ui_core/src/a2ui/core/impl.py",
                """\
                class Surface:
                    id: str

                    def render(self, node: str) -> str:
                        return node

                    def _private_helper(self) -> None:
                        pass

                def add_required(x: str) -> None:
                    pass

                def add_optional(x: str) -> None:
                    pass

                def narrow_param(x: str | int) -> None:
                    pass

                def opaque_change(x: CustomA) -> None:
                    pass

                def removed_export() -> None:
                    pass

                def _internal_fn() -> None:
                    pass
                """,
            )
            base = repo.commit("base")

            # Now modify __all__ (remove removed_export, add new_export) and signatures.
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                from a2ui.core.impl import (
                    Surface,
                    add_required,
                    add_optional,
                    narrow_param,
                    opaque_change,
                    new_export,
                )

                __all__ = [
                    "Surface",
                    "add_required",
                    "add_optional",
                    "narrow_param",
                    "opaque_change",
                    "new_export",
                ]
                """,
            )
            repo.write(
                "python/a2ui_core/src/a2ui/core/impl.py",
                """\
                class Surface:
                    id: str
                    title: str = ""

                    def render(self, node: str, *, strict: bool = False) -> str:
                        return node

                def add_required(x: str, y: int) -> None:
                    pass

                def add_optional(x: str, y: int = 0) -> None:
                    pass

                def narrow_param(x: str) -> None:
                    pass

                def opaque_change(x: CustomB) -> None:
                    pass

                def removed_export() -> None:
                    pass

                def new_export(val: str) -> str:
                    return val
                """,
            )
            head = repo.commit("update")

            result = apis.diff_package_surface(self._py_spec(), base, head, repo.root)
            self.assertEqual(result["status"], "ok")
            self.assertIsNone(result["reason"])

            # removed_export is still in impl.py, but removed from __all__!
            self.assertEqual(
                [item["symbol"] for item in result["removed"]], ["removed_export"]
            )
            self.assertEqual(
                [item["symbol"] for item in result["added"]],
                ["Surface.title", "new_export"],
            )

            by_sym = {item["symbol"]: item for item in result["changed"]}
            self.assertIs(by_sym["add_required"]["breaking"], True)
            self.assertIs(by_sym["add_optional"]["breaking"], False)
            self.assertIs(by_sym["Surface.render"]["breaking"], False)
            self.assertIs(by_sym["narrow_param"]["breaking"], True)
            self.assertEqual(by_sym["opaque_change"]["breaking"], "unknown")

    def test_module_without_all_exposes_non_underscore_defs(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write("python/a2ui_core/src/pkg/__init__.py", "")
            repo.write(
                "python/a2ui_core/src/pkg/mod.py",
                """\
                def public_fn(a: int) -> int:
                    return a

                def _hidden_fn(a: int) -> int:
                    return a
                """,
            )
            base = repo.commit("base")
            repo.write(
                "python/a2ui_core/src/pkg/mod.py",
                """\
                def public_fn(a: int, *, required_kw: str) -> int:
                    return a

                def _hidden_fn() -> None:
                    pass
                """,
            )
            head = repo.commit("head")

            result = apis.diff_package_surface(self._py_spec(), base, head, repo.root)
            self.assertEqual(result["status"], "ok")
            self.assertEqual(
                [(c["symbol"], c["breaking"]) for c in result["changed"]],
                [("public_fn", True)],
            )

    def test_python_param_rename_and_removal_are_breaking(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                def rename_me(old_arg: int) -> None:
                    pass

                def shrink_me(a: int, b: int) -> None:
                    pass

                __all__ = ["rename_me", "shrink_me"]
                """,
            )
            base = repo.commit("base")
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                def rename_me(new_arg: int) -> None:
                    pass

                def shrink_me(a: int) -> None:
                    pass

                __all__ = ["rename_me", "shrink_me"]
                """,
            )
            head = repo.commit("breaking")
            result = apis.diff_package_surface(self._py_spec(), base, head, repo.root)
            by_sym = {c["symbol"]: c for c in result["changed"]}
            self.assertIs(by_sym["rename_me"]["breaking"], True)
            self.assertIs(by_sym["shrink_me"]["breaking"], True)

    def test_python_class_annassign_default_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                class Config:
                    timeout: int = 5
                    retries: int
                    label: int
                    delay: int = 1

                __all__ = ["Config"]
                """,
            )
            base = repo.commit("base")
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                """\
                class Config:
                    timeout: int
                    retries: int = 3
                    label: str = "x"
                    delay: int = 2

                __all__ = ["Config"]
                """,
            )
            head = repo.commit("update defaults")
            result = apis.diff_package_surface(self._py_spec(), base, head, repo.root)
            self.assertEqual(result["status"], "ok")
            by_sym = {c["symbol"]: c for c in result["changed"]}
            self.assertEqual(
                sorted(by_sym),
                ["Config.label", "Config.retries", "Config.timeout"],
            )
            # Default removed (timeout: int = 5 -> timeout: int) -> breaking True.
            self.assertIs(by_sym["Config.timeout"]["breaking"], True)
            self.assertEqual(
                by_sym["Config.timeout"]["before"], "Config.timeout: int = ..."
            )
            self.assertEqual(by_sym["Config.timeout"]["after"], "Config.timeout: int")
            # Default added (retries: int -> retries: int = 3) -> breaking False.
            self.assertIs(by_sym["Config.retries"]["breaking"], False)
            # Default added with disjoint type change -> breaking True.
            self.assertIs(by_sym["Config.label"]["breaking"], True)

    def test_relative_module_beyond_package_root_clamps(self):
        self.assertEqual(
            apis._resolve_relative_module("pkg.mod", False, 5, "target"),
            "target",
        )
        self.assertEqual(
            apis._resolve_relative_module("pkg.mod", False, 5, None),
            "",
        )


class DartAndSwiftDegradedModeTest(unittest.TestCase):

    def test_dart_resolves_src_exports_one_level_deep(self):
        dart_spec = _spec(
            id="dart-a2ui_core",
            ecosystem="pub",
            name="a2ui_core",
            paths=("dart/a2ui_core/",),
            exclude=("dart/a2ui_core/test/", "**/*.md"),
            changelog="dart/a2ui_core/CHANGELOG.md",
            tag="dart/a2ui_core/v{version}",
        )
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "dart/a2ui_core/lib/a2ui_core.dart",
                """\
                library;

                export 'src/core/catalog.dart';
                export 'src/core/surface.dart'
                    show SurfaceModel;
                // export 'src/core/commented.dart';
                export 'package:meta/meta.dart';
                """,
            )
            repo.write("dart/a2ui_core/lib/src/core/catalog.dart", "class Catalog {}\n")
            repo.write(
                "dart/a2ui_core/lib/src/core/surface.dart", "class SurfaceModel {}\n"
            )
            repo.write(
                "dart/a2ui_core/lib/src/core/commented.dart", "class Commented {}\n"
            )
            repo.write(
                "dart/a2ui_core/lib/src/core/internal.dart", "class Internal {}\n"
            )
            repo.write("dart/a2ui_core/test/catalog_test.dart", "void main() {}\n")
            base = repo.commit("base")

            repo.write(
                "dart/a2ui_core/lib/src/core/catalog.dart",
                "class Catalog { int x = 1; }\n",
            )
            repo.write(
                "dart/a2ui_core/lib/src/core/surface.dart",
                "class SurfaceModel { int y = 2; }\n",
            )
            repo.write(
                "dart/a2ui_core/lib/src/core/commented.dart",
                "class Commented { int z = 3; }\n",
            )
            repo.write(
                "dart/a2ui_core/lib/src/core/internal.dart",
                "class Internal { int w = 4; }\n",
            )
            repo.write(
                "dart/a2ui_core/test/catalog_test.dart",
                "void main() { /* edited */ }\n",
            )
            head = repo.commit("changes")

            result = apis.diff_package_surface(dart_spec, base, head, repo.root)
            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["reason"], "ecosystem_not_supported")
            self.assertEqual(result["removed"], [])
            self.assertEqual(result["changed"], [])
            self.assertEqual(result["added"], [])
            self.assertEqual(
                result["public_files_changed_approx"],
                [
                    "dart/a2ui_core/lib/src/core/catalog.dart",
                    "dart/a2ui_core/lib/src/core/surface.dart",
                ],
            )

    def test_swift_lists_sources_swift_files_only(self):
        swift_spec = _spec(
            id="swift",
            ecosystem="swiftpm",
            name="a2ui",
            paths=("swift/core/", "swift/swiftui/", "Package.swift"),
            exclude=("swift/sample/", "**/Tests/**", "**/*.md"),
            changelog="swift/CHANGELOG.md",
            tag="v{version}+swift",
            auto_tag=False,
        )
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(
                "swift/core/Sources/A2UICore/Surface.swift",
                "public struct Surface {}\n",
            )
            repo.write("swift/core/Tests/A2UICoreTests/SurfaceTests.swift", "// test\n")
            repo.write("swift/sample/App.swift", "// sample\n")
            base = repo.commit("base")

            repo.write(
                "swift/core/Sources/A2UICore/Surface.swift",
                "public struct Surface { public var id: String }\n",
            )
            repo.write(
                "swift/core/Tests/A2UICoreTests/SurfaceTests.swift", "// updated test\n"
            )
            repo.write("swift/sample/App.swift", "// updated sample\n")
            head = repo.commit("changes")

            result = apis.diff_package_surface(swift_spec, base, head, repo.root)
            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["reason"], "ecosystem_not_supported")
            self.assertEqual(
                result["public_files_changed_approx"],
                ["swift/core/Sources/A2UICore/Surface.swift"],
            )


class PrModeCliTest(unittest.TestCase):

    def test_pr_mode_detects_changed_packages_and_renders_json_and_markdown(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            manifest = {
                "packages": [
                    {
                        "id": "a2ui-core",
                        "ecosystem": "python",
                        "name": "a2ui-core",
                        "paths": ["python/a2ui_core/"],
                        "exclude": ["python/a2ui_core/tests/", "**/*.md"],
                        "changelog": "python/a2ui_core/CHANGELOG.md",
                        "tag": "python/a2ui-core/v{version}",
                    },
                    {
                        "id": "dart-a2ui_core",
                        "ecosystem": "pub",
                        "name": "a2ui_core",
                        "paths": ["dart/a2ui_core/"],
                        "exclude": ["dart/a2ui_core/test/", "**/*.md"],
                        "changelog": "dart/a2ui_core/CHANGELOG.md",
                        "tag": "dart/a2ui_core/v{version}",
                    },
                ]
            }
            repo.write(".github/release_packages.json", json.dumps(manifest))
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                "def greet(name: str) -> str:\n    return name\n\n__all__ ="
                ' ["greet"]\n',
            )
            base = repo.commit("base")

            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                "def greet(name: str, excited: bool) -> str:\n    return"
                ' name\n\n__all__ = ["greet"]\n',
            )
            head = repo.commit("breaking greet")

            out_json = repo.root / "out.json"
            exit_code = apis.main([
                "--repo-root",
                str(repo.root),
                "--pr-base",
                base,
                "--until",
                head,
                "--ecosystems",
                "npm,python",
                "--format",
                "json",
                "--output",
                str(out_json),
            ])
            self.assertEqual(exit_code, 0)
            payload = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(payload["schema_version"], 1)
            self.assertEqual(len(payload["packages"]), 1)
            pkg = payload["packages"][0]
            self.assertEqual(pkg["package"], "a2ui-core")
            self.assertEqual(pkg["status"], "ok")
            self.assertIs(pkg["changed"][0]["breaking"], True)

            md = apis.render_markdown(payload)
            self.assertIn("### `a2ui-core`", md)
            self.assertIn("**Breaking change** `greet`", md)

            # Verify --changed-files mode and compatibility with release_notes.check_notes.
            changed_list = repo.root / "changed.txt"
            changed_list.write_text(
                "python/a2ui_core/src/a2ui/core/__init__.py\n", encoding="utf-8"
            )
            out_cf = repo.root / "out_cf.json"
            exit_cf = apis.main([
                "--repo-root",
                str(repo.root),
                "--since",
                base,
                "--until",
                head,
                "--changed-files",
                str(changed_list),
                "--output",
                str(out_cf),
            ])
            self.assertEqual(exit_cf, 0)
            cf_payload = json.loads(out_cf.read_text(encoding="utf-8"))
            self.assertEqual(len(cf_payload["packages"]), 1)

            py_spec = rn.load_manifest(
                str(repo.root / ".github/release_packages.json")
            )[0]
            passed, violations = rn.check_notes(
                py_spec,
                cf_payload["packages"][0],
                {
                    "recommended_bump": "MINOR",
                    "bullets": [
                        "- **BREAKING CHANGE**: `greet` now requires `excited`."
                    ],
                    "human_review_flags": [],
                },
                {"package": "a2ui-core", "current_version": "0.5.0"},
            )
            self.assertTrue(passed, violations)

    def test_pr_mode_uses_merge_base_ignoring_main_only_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            manifest = {
                "packages": [
                    {
                        "id": "a2ui-core",
                        "ecosystem": "python",
                        "name": "a2ui-core",
                        "paths": ["python/a2ui_core/"],
                        "exclude": ["python/a2ui_core/tests/", "**/*.md"],
                        "changelog": "python/a2ui_core/CHANGELOG.md",
                        "tag": "python/a2ui-core/v{version}",
                    },
                    {
                        "id": "a2ui-agent-sdk",
                        "ecosystem": "python",
                        "name": "a2ui-agent-sdk",
                        "paths": ["python/a2ui_agent/"],
                        "exclude": ["python/a2ui_agent/tests/", "**/*.md"],
                        "changelog": "python/a2ui_agent/CHANGELOG.md",
                        "tag": "python/a2ui-agent-sdk/v{version}",
                    },
                ]
            }
            repo.write(".github/release_packages.json", json.dumps(manifest))
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                "def greet(name: str) -> str:\n    return name\n\n__all__ ="
                ' ["greet"]\n',
            )
            repo.write(
                "python/a2ui_agent/src/a2ui/agent/__init__.py",
                'def run() -> None:\n    pass\n\n__all__ = ["run"]\n',
            )
            merge_base = repo.commit("common ancestor")

            # Create PR branch off merge_base and add a non-breaking symbol.
            _run_git(repo.root, "checkout", "-b", "feature")
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                "def greet(name: str) -> str:\n    return name\n\n"
                "def helper() -> int:\n    return 1\n\n"
                '__all__ = ["greet", "helper"]\n',
            )
            pr_head = repo.commit("feat: add helper")

            # Advance main with main-only symbols in both packages.
            _run_git(repo.root, "checkout", "main")
            repo.write(
                "python/a2ui_core/src/a2ui/core/__init__.py",
                "def greet(name: str) -> str:\n    return name\n\n"
                "def main_only() -> None:\n    pass\n\n"
                '__all__ = ["greet", "main_only"]\n',
            )
            repo.write(
                "python/a2ui_agent/src/a2ui/agent/__init__.py",
                "def run() -> None:\n    pass\n\n"
                "def agent_main_only() -> None:\n    pass\n\n"
                '__all__ = ["run", "agent_main_only"]\n',
            )
            main_tip = repo.commit("main advances")

            out_json = repo.root / "pr_out.json"
            exit_code = apis.main([
                "--repo-root",
                str(repo.root),
                "--pr-base",
                main_tip,
                "--until",
                pr_head,
                "--ecosystems",
                "npm,python",
                "--format",
                "json",
                "--output",
                str(out_json),
            ])
            self.assertEqual(exit_code, 0)
            payload = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(payload["base"], merge_base)
            # Only a2ui-core changed on the PR branch; a2ui-agent-sdk is main-only.
            self.assertEqual([p["package"] for p in payload["packages"]], ["a2ui-core"])
            pkg = payload["packages"][0]
            # main_only must NOT appear as removed.
            self.assertEqual(pkg["removed"], [])
            self.assertEqual(pkg["changed"], [])
            self.assertEqual([a["symbol"] for a in pkg["added"]], ["helper"])


if __name__ == "__main__":
    unittest.main()
