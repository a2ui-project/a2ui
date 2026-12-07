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


class TypeScriptExtractorWiringTest(unittest.TestCase):

    def test_parse_dts_tree_invokes_node_helper_and_decodes_symbols(self):
        helper_output = json.dumps([
            {
                "name": "linkCatalogs",
                "kind": "function",
                "signature": (
                    "function linkCatalogs<C extends CatalogInterface<string>>(c: C): C"
                ),
                "file": "src/index.d.ts",
                "params": [{
                    "name": "c",
                    "type_str": "C",
                    "optional": False,
                    "kind": "positional",
                }],
                "return_type": "C",
                "value_type": None,
                "readonly": False,
                "optional": False,
            },
            {
                "name": "Hooks.onStart",
                "kind": "method",
                "signature": "Hooks.onStart?(): void",
                "file": "src/index.d.ts",
                "params": [],
                "return_type": "void",
                "value_type": None,
                "readonly": False,
                "optional": True,
            },
        ])
        proc = subprocess.CompletedProcess(["node"], 0, stdout=helper_output, stderr="")
        with mock.patch.object(apis.subprocess, "run", return_value=proc) as run_mock:
            parsed = apis.parse_dts_tree(
                {"src/index.d.ts": "export {};\n", "package.json": "{}"},
                ts_root=Path("/tmp/repo"),
            )

        cmd = run_mock.call_args.args[0]
        self.assertEqual(cmd[0], "node")
        self.assertTrue(cmd[1].endswith("typescript/scripts/api_surface.mjs"))
        self.assertIn("--ts-root", cmd)
        self.assertEqual(parsed["linkCatalogs"].kind, "function")
        self.assertEqual(parsed["linkCatalogs"].params[0].name, "c")
        self.assertTrue(parsed["Hooks.onStart"].optional)

    def test_diff_typescript_surface_degrades_on_extractor_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write("typescript/core/web_core/src/a.ts", "export const a = 1;\n")
            base = repo.commit("base")
            repo.write("typescript/core/web_core/src/a.ts", "export const a = 2;\n")
            head = repo.commit("head")

            def ok_dts(_spec, _ref, _phase):
                return {"index.d.ts": "export declare const a: number;\n"}

            with mock.patch.object(
                apis, "parse_dts_tree", side_effect=apis.TsExtractorError("no ts")
            ):
                result = apis.diff_package_surface(
                    _spec(), base, head, repo.root, dts_provider=ok_dts
                )

            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["reason"], "anchor_build_failed")
            self.assertEqual(
                result["public_files_changed_approx"],
                ["typescript/core/web_core/src/a.ts"],
            )

    def test_ts_public_to_protected_constructor_is_breaking(self):
        pub = apis.SymbolInfo(
            name="Foo.constructor",
            kind="constructor",
            signature="Foo.constructor(x: number)",
            file="index.d.ts",
            params=(apis.ParamInfo("x", "number", False, "positional"),),
        )
        prot = apis.SymbolInfo(
            name="Foo.constructor",
            kind="constructor",
            signature="protected Foo.constructor(x: number)",
            file="index.d.ts",
            params=(apis.ParamInfo("x", "number", False, "positional"),),
        )
        self.assertIs(
            apis._classify_callable_change(pub, prot, check_param_names=False),
            True,
        )
        self.assertIs(
            apis._classify_callable_change(prot, pub, check_param_names=False),
            False,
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
        self.assertEqual(
            sorted(dts.keys()), ["extra.d.ts", "package.json", "src/index.d.ts"]
        )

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

            def fake_parse(dts_files, **_kwargs):
                syms = {
                    "a": apis.SymbolInfo(
                        "a", "const", "const a: number", "src/index.d.ts"
                    )
                }
                if "const b" in dts_files.get("src/index.d.ts", ""):
                    syms["b"] = apis.SymbolInfo(
                        "b", "const", "const b: number", "src/index.d.ts"
                    )
                return syms

            with (
                mock.patch.object(apis, "_run_yarn_build", return_value=True),
                mock.patch.object(apis, "parse_dts_tree", side_effect=fake_parse),
            ):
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

            def fake_parse(dts_files, **_kwargs):
                params = [apis.ParamInfo("name", "string", False)]
                sig = "function greet(name: string): string"
                if "loud" in dts_files.get("src/index.d.ts", ""):
                    params.append(apis.ParamInfo("loud", "boolean", True))
                    sig = "function greet(name: string, loud?: boolean): string"
                return {
                    "greet": apis.SymbolInfo(
                        "greet",
                        "function",
                        sig,
                        "src/index.d.ts",
                        params=tuple(params),
                        return_type="string",
                    )
                }

            with (
                mock.patch.object(
                    apis, "_build_ts_in_worktree", return_value=baseline_dts
                ) as wt_mock,
                mock.patch.object(apis, "_run_yarn_build", return_value=True),
                mock.patch.object(apis, "parse_dts_tree", side_effect=fake_parse),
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

    def test_build_session_reuses_worktree_install_and_shared_deps(self):
        core = _spec(
            id="web_core",
            name="@a2ui/web_core",
            paths=("typescript/core/web_core/",),
        )
        lit = _spec(
            id="lit",
            name="@a2ui/lit",
            paths=("typescript/renderers/lit/",),
            internal_deps=("web_core",),
        )
        react = _spec(
            id="react",
            name="@a2ui/react",
            paths=("typescript/renderers/react/",),
            internal_deps=("web_core",),
        )
        specs = (core, lit, react)

        wt_adds: list[tuple[Path, str]] = []
        wt_removes: list[Path] = []
        yarn_calls: list[tuple[Path, tuple[str, ...], bool]] = []

        def fake_subprocess_run(cmd, **kwargs):
            if cmd[:3] == ["git", "worktree", "add"]:
                wt_path = Path(cmd[4])
                wt_adds.append((wt_path, cmd[5]))
                for pkg in specs:
                    dist = wt_path / pkg.paths[0] / "dist"
                    dist.mkdir(parents=True, exist_ok=True)
                    (dist / "index.d.ts").write_text(
                        f"export declare const name: '{pkg.id}';\n",
                        encoding="utf-8",
                    )
            elif cmd[:3] == ["git", "worktree", "remove"]:
                wt_removes.append(Path(cmd[4]))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        def fake_yarn_build(work_root, targets, *, install, timeout):
            yarn_calls.append((work_root, tuple(t.name for t in targets), install))
            return True

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(apis.subprocess, "run", side_effect=fake_subprocess_run),
            mock.patch.object(apis, "_run_yarn_build", side_effect=fake_yarn_build),
        ):
            repo_root = Path(tmp)
            for pkg in specs:
                dist = repo_root / pkg.paths[0] / "dist"
                dist.mkdir(parents=True, exist_ok=True)
                (dist / "index.d.ts").write_text(
                    f"export declare const name: '{pkg.id}';\n",
                    encoding="utf-8",
                )

            with apis._TsBuildSession(repo_root, 30) as session:
                lit_before = session.build_in_worktree(lit, "base-sha", specs)
                react_before = session.build_in_worktree(react, "base-sha", specs)
                lit_after = session.build_in_root(lit, specs)
                react_after = session.build_in_root(react, specs)

        self.assertIsNotNone(lit_before)
        self.assertIsNotNone(react_before)
        self.assertIsNotNone(lit_after)
        self.assertIsNotNone(react_after)
        # Only one worktree created and cleaned up for base-sha.
        self.assertEqual(len(wt_adds), 1)
        self.assertEqual(wt_adds[0][1], "base-sha")
        self.assertEqual(wt_removes, [wt_adds[0][0]])
        wt_path = wt_adds[0][0]
        # yarn install runs once; @a2ui/web_core builds once per root.
        self.assertEqual(
            yarn_calls,
            [
                (wt_path, (), True),
                (wt_path, ("@a2ui/web_core",), False),
                (wt_path, ("@a2ui/lit",), False),
                (wt_path, ("@a2ui/react",), False),
                (repo_root, ("@a2ui/web_core",), False),
                (repo_root, ("@a2ui/lit",), False),
                (repo_root, ("@a2ui/react",), False),
            ],
        )

    def test_build_session_caches_failed_ref_and_failed_target(self):
        core = _spec(
            id="web_core",
            name="@a2ui/web_core",
            paths=("typescript/core/web_core/",),
        )
        lit = _spec(
            id="lit",
            name="@a2ui/lit",
            paths=("typescript/renderers/lit/",),
            internal_deps=("web_core",),
        )
        react = _spec(
            id="react",
            name="@a2ui/react",
            paths=("typescript/renderers/react/",),
            internal_deps=("web_core",),
        )
        specs = (core, lit, react)

        wt_add_count = 0
        wt_remove_count = 0
        install_calls = 0
        target_calls: list[str] = []

        def fake_subprocess_run(cmd, **kwargs):
            nonlocal wt_add_count, wt_remove_count
            if cmd[:3] == ["git", "worktree", "add"]:
                wt_add_count += 1
            elif cmd[:3] == ["git", "worktree", "remove"]:
                wt_remove_count += 1
            return subprocess.CompletedProcess(cmd, 0, "", "")

        def fake_yarn_build(work_root, targets, *, install, timeout):
            nonlocal install_calls
            if install:
                install_calls += 1
                return False
            for t in targets:
                target_calls.append(t.name)
            return False

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(apis.subprocess, "run", side_effect=fake_subprocess_run),
            mock.patch.object(apis, "_run_yarn_build", side_effect=fake_yarn_build),
        ):
            repo_root = Path(tmp)
            with apis._TsBuildSession(repo_root, 30) as session:
                self.assertIsNone(session.build_in_worktree(lit, "bad-ref", specs))
                self.assertIsNone(session.build_in_worktree(react, "bad-ref", specs))
                self.assertIsNone(session.build_in_root(lit, specs))
                self.assertIsNone(session.build_in_root(react, specs))

        # Failed ref is cleaned up immediately and not retried.
        self.assertEqual(wt_add_count, 1)
        self.assertEqual(wt_remove_count, 1)
        self.assertEqual(install_calls, 1)
        # Failed shared dependency is not retried for the second package.
        self.assertEqual(target_calls, ["@a2ui/web_core"])

    def test_build_session_cleanup_errors_do_not_leak_or_skip_failed_ref_cache(
        self,
    ):
        cleaned_paths: list[Path] = []
        tmp_cleanup_calls: list[str] = []

        class _FakeTempDir:

            def __init__(self, name: str, *, fail_cleanup: bool) -> None:
                self.name = name
                self._fail_cleanup = fail_cleanup

            def cleanup(self) -> None:
                tmp_cleanup_calls.append(self.name)
                if self._fail_cleanup:
                    raise OSError("locked")

        with tempfile.TemporaryDirectory() as tmp:
            repo_root = Path(tmp)
            fake_dirs = iter([
                _FakeTempDir(str(repo_root / "wt1"), fail_cleanup=True),
                _FakeTempDir(str(repo_root / "wt2"), fail_cleanup=False),
                _FakeTempDir(str(repo_root / "wt3"), fail_cleanup=True),
            ])

            def fake_subprocess_run(cmd, **kwargs):
                if cmd[:3] == ["git", "worktree", "add"] and cmd[5] == "bad-ref":
                    raise subprocess.CalledProcessError(1, cmd)
                return subprocess.CompletedProcess(cmd, 0, "", "")

            with (
                mock.patch.object(
                    apis.tempfile,
                    "TemporaryDirectory",
                    side_effect=lambda **_kw: next(fake_dirs),
                ),
                mock.patch.object(
                    apis.subprocess, "run", side_effect=fake_subprocess_run
                ),
                mock.patch.object(apis, "_run_yarn_build", return_value=True),
                mock.patch.object(
                    apis,
                    "_cleanup_worktree",
                    side_effect=lambda _root, wt: cleaned_paths.append(wt),
                ),
            ):
                with apis._TsBuildSession(repo_root, 30) as session:
                    self.assertIsNotNone(session._ensure_worktree("ref-1"))
                    self.assertIsNotNone(session._ensure_worktree("ref-2"))
                    self.assertIsNone(session._ensure_worktree("bad-ref"))
                    # Second attempt on bad-ref must hit _failed_refs cache.
                    self.assertIsNone(session._ensure_worktree("bad-ref"))

        self.assertEqual(
            cleaned_paths,
            [
                repo_root / "wt3" / "wt",
                repo_root / "wt1" / "wt",
                repo_root / "wt2" / "wt",
            ],
        )
        self.assertEqual(
            tmp_cleanup_calls,
            [
                str(repo_root / "wt3"),
                str(repo_root / "wt1"),
                str(repo_root / "wt2"),
            ],
        )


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

    def test_py_nested_subpackages_with_same_leaf_do_not_collide(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write("python/a2ui_core/src/pkg/__init__.py", "__all__ = []\n")
            repo.write(
                "python/a2ui_core/src/pkg/v0_9/catalogs/__init__.py",
                "__all__ = ['basic']\ndef basic() -> int: ...\n",
            )
            repo.write(
                "python/a2ui_core/src/pkg/v1_0/catalogs/__init__.py",
                "__all__ = ['basic']\ndef basic() -> str: ...\n",
            )
            # A nested facade must not shorten the qualifier of what is below it.
            repo.write("python/a2ui_core/src/pkg/v1_0/__init__.py", "__all__ = []\n")
            repo.write(
                "python/a2ui_core/src/pkg/v1_0/extra.py",
                "def helper() -> None: ...\n",
            )
            sha = repo.commit("init")

            surface = apis._collect_py_surface(self._py_spec(), sha, rn.Git(repo.root))

            self.assertEqual(
                {name: sym.signature for name, sym in surface.items()},
                {
                    "v0_9.catalogs.basic": "def v0_9.catalogs.basic() -> int",
                    "v1_0.catalogs.basic": "def v1_0.catalogs.basic() -> str",
                },
            )

    def test_py_property_with_setter_stays_property(self):
        src = (
            "class C:\n"
            "    @property\n"
            "    def x(self) -> int:\n"
            "        return 1\n"
            "    @x.setter\n"
            "    def x(self, v: int) -> None:\n"
            "        pass\n"
            "    @x.deleter\n"
            "    def x(self) -> None:\n"
            "        pass\n"
        )
        mod = apis._parse_py_module(
            src, "python/a2ui_core/src/p.py", "python/a2ui_core"
        )
        surface: dict[str, apis.SymbolInfo] = {}
        apis._record_py_export(surface, set(), {mod.module_name: mod}, mod, "C", "")
        self.assertEqual(surface["C.x"].kind, "property")
        self.assertFalse(surface["C.x"].readonly)

        ro_src = "class C:\n    @property\n    def x(self) -> int:\n        return 1\n"
        ro_mod = apis._parse_py_module(
            ro_src, "python/a2ui_core/src/p.py", "python/a2ui_core"
        )
        ro_surface: dict[str, apis.SymbolInfo] = {}
        apis._record_py_export(
            ro_surface, set(), {ro_mod.module_name: ro_mod}, ro_mod, "C", ""
        )
        self.assertTrue(ro_surface["C.x"].readonly)
        _, changed, _ = apis._diff_symbol_maps(
            surface, ro_surface, check_param_names=True
        )
        self.assertEqual([c["symbol"] for c in changed], ["C.x"])
        self.assertIs(changed[0]["breaking"], True)

    def test_py_enum_member_removal_detected(self):
        before = apis._parse_py_module(
            "import enum\nclass S(str, enum.Enum):\n    OK = 'ok'\n    ERR = 'err'\n",
            "p/src/s.py",
            "p",
        )
        after = apis._parse_py_module(
            "import enum\nclass S(str, enum.Enum):\n    OK = 'ok'\n",
            "p/src/s.py",
            "p",
        )
        s_before: dict[str, apis.SymbolInfo] = {}
        s_after: dict[str, apis.SymbolInfo] = {}
        apis._record_py_export(
            s_before, set(), {before.module_name: before}, before, "S", ""
        )
        apis._record_py_export(
            s_after, set(), {after.module_name: after}, after, "S", ""
        )
        self.assertIn("S.ERR", s_before)
        self.assertEqual(s_before["S.ERR"].kind, "enum_member")
        self.assertNotIn("S.ERR", s_after)
        removed, _, _ = apis._diff_symbol_maps(
            s_before, s_after, check_param_names=True
        )
        self.assertEqual([r["symbol"] for r in removed], ["S.ERR"])

    def test_py_async_and_posonly_are_breaking(self):
        b1 = apis._parse_py_module(
            "def fetch(url: str) -> str: ...\n", "p/src/m.py", "p"
        ).defs["fetch"]
        a1 = apis._parse_py_module(
            "async def fetch(url: str) -> str: ...\n", "p/src/m.py", "p"
        ).defs["fetch"]
        self.assertIs(
            apis._classify_callable_change(b1, a1, check_param_names=True), True
        )

        b2 = apis._parse_py_module(
            "def connect(host: str) -> None: ...\n", "p/src/m.py", "p"
        ).defs["connect"]
        a2 = apis._parse_py_module(
            "def connect(host: str, /) -> None: ...\n", "p/src/m.py", "p"
        ).defs["connect"]
        self.assertIs(
            apis._classify_callable_change(b2, a2, check_param_names=True), True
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

    def test_pr_mode_rejects_git_flag_injection(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = _TempGitRepo(tmp)
            repo.write(".github/release_packages.json", json.dumps({"packages": []}))
            repo.commit("init")
            for bad_argv in (
                [f"--pr-base=--output={repo.root / 'pwned_file'}", "--until=HEAD"],
                ["--pr-base=HEAD", f"--until=--output={repo.root / 'pwned_until'}"],
                ["--since=--output=pwned_since", "--changed-files=missing"],
            ):
                exit_code = apis.main(["--repo-root", str(repo.root), *bad_argv])
                self.assertNotEqual(exit_code, 0)
            self.assertEqual(list(repo.root.glob("pwned*")), [])


if __name__ == "__main__":
    unittest.main()
