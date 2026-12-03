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

"""Version arithmetic and release preflight checks for the Python SDKs.

Package paths, changelogs, dependency order, and tag patterns are loaded from
`.github/release_packages.json` via `release_notes.load_manifest()`.

Releases follow release-PR-first order: a release pull request adds the new
`## X.Y.Z` section to each released package's `CHANGELOG.md` and merges to
`main` before `.github/workflows/release-pypi.yml` runs. `plan` derives each
target version from the newest `## X.Y.Z` heading above the latest release tag
(with `--bump` as an optional cross-check) and reads release notes through
`release_notes.read_section()`. `check` validates the merged changelog through
`release_notes.verify_release()` alongside cross-package dependency pins.

Used by .github/workflows/release-pypi.yml. Runs on the standard library only,
so it can be invoked with a bare `python3` before any dependency sync.
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import operator
import os
import re
import shutil
import subprocess
import sys

if sys.version_info < (3, 11):
    sys.exit(
        "error: release_version.py requires Python 3.11+ for tomllib (found Python"
        f" {sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro})."
        " Action needed: run it with a Python 3.11+ interpreter, for example"
        " 'uv run python .github/scripts/release_version.py ...'."
    )

import tomllib
from typing import Callable, Iterable, Sequence

_SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

import release_notes  # noqa: E402

BumpLevel = str
VALID_BUMPS = ("major", "minor", "patch")

# Only X.Y.Z tags participate in version arithmetic. Anything else (a release
# candidate, a typo, a tag from another language's packages) is ignored when
# working out the latest release, so a stray tag cannot derail a release.
_VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")

# Matches the comparator clauses of a PEP 508 version specifier, for example the
# ">=0.1.1" and "<0.2.0" in "a2ui-core>=0.1.1,<0.2.0".
_CLAUSE_RE = re.compile(r"(?P<op>[<>=!~]=?)\s*(?P<version>[0-9][^,\s]*)")

_OPERATORS: dict[str, Callable[[tuple[int, int, int], tuple[int, int, int]], bool]] = {
    ">=": operator.ge,
    ">": operator.gt,
    "<=": operator.le,
    "<": operator.lt,
    "==": operator.eq,
    "!=": operator.ne,
}

_DEFAULT_MANIFEST = os.path.normpath(
    os.path.join(_SCRIPTS_DIR, "..", "release_packages.json")
)


@dataclasses.dataclass(frozen=True)
class Package:
    """A releasable Python package loaded from `.github/release_packages.json`."""

    spec: release_notes.PackageSpec

    @property
    def pypi_name(self) -> str:
        return self.spec.name

    @property
    def directory(self) -> str:
        return self.spec.paths[0].rstrip("/")

    @property
    def tag_prefix(self) -> str:
        return self.spec.tag_prefix

    @property
    def changelog_path(self) -> str:
        return self.spec.changelog

    @property
    def pyproject_path(self) -> str:
        return os.path.join(self.directory, "pyproject.toml")

    def tag_for(self, version: str) -> str:
        return self.spec.tag_for(version)


def load_packages(manifest_path: str | None = None) -> tuple[Package, ...]:
    """Loads Python packages from the manifest in dependency order."""
    specs = release_notes.load_manifest(manifest_path or _DEFAULT_MANIFEST)
    python_specs = [spec for spec in specs if spec.ecosystem == "python"]
    return tuple(
        Package(spec) for spec in release_notes.topological_order(python_specs)
    )


# Dependency order: every package depends only on packages that come before it,
# so releasing in this order puts each dependency on PyPI before its dependents.
RELEASE_ORDER: tuple[Package, ...] = load_packages()

PACKAGES: dict[str, Package] = {p.pypi_name: p for p in RELEASE_ORDER}

# Selects every package. Any other selection is a comma-separated list of
# package names, such as "a2ui-core,a2ui-agent-sdk".
ALL = "all"


def parse_selection(selection: str) -> list[Package]:
    """Returns the packages a selection names, in `RELEASE_ORDER`.

    Args:
      selection: `all`, or a comma-separated list of package names, for example
        "a2ui-a2a" or "a2ui-a2a,a2ui-adk". Whitespace around names is ignored.

    Raises:
      ValueError: If the selection is empty or names an unknown package.
    """
    if selection.strip() == ALL:
        return list(RELEASE_ORDER)
    names = [name.strip() for name in selection.split(",") if name.strip()]
    if not names:
        raise ValueError("no package selected")
    unknown = [name for name in names if name not in PACKAGES]
    if unknown:
        raise ValueError(
            f"unknown package(s) {', '.join(unknown)}. Choose from"
            f" {', '.join(PACKAGES)}, or {ALL}."
        )
    return [package for package in RELEASE_ORDER if package.pypi_name in names]


def _selection(value: str) -> str:
    """argparse type that validates a selection and returns it unchanged."""
    try:
        parse_selection(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError(str(error)) from None
    return value


def parse_version(version: str) -> tuple[int, int, int]:
    """Parses an X.Y.Z version into a comparable tuple."""
    match = _VERSION_RE.match(version)
    if not match:
        raise ValueError(f"not an X.Y.Z version: {version!r}")
    return (int(match[1]), int(match[2]), int(match[3]))


def format_version(parts: tuple[int, int, int]) -> str:
    return ".".join(str(p) for p in parts)


def bump_version(version: str, level: BumpLevel) -> str:
    """Applies a semver bump, resetting the less significant components."""
    if level not in VALID_BUMPS:
        raise ValueError(f"bump must be one of {VALID_BUMPS}, got {level!r}")
    major, minor, patch = parse_version(version)
    if level == "major":
        return format_version((major + 1, 0, 0))
    if level == "minor":
        return format_version((major, minor + 1, 0))
    return format_version((major, minor, patch + 1))


def _git(args: Sequence[str], repo_root: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=repo_root,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout


def list_tags(package: Package, repo_root: str) -> list[str]:
    """Returns the tag names for a package, newest version first."""
    output = _git(["tag", "--list", f"{package.tag_prefix}*"], repo_root)
    valid_tags = []
    for line in output.splitlines():
        tag = line.strip()
        if not tag:
            continue
        candidate = tag[len(package.tag_prefix) :]
        if _VERSION_RE.match(candidate):
            valid_tags.append(tag)
    return sorted(
        valid_tags,
        key=lambda tag: parse_version(tag[len(package.tag_prefix) :]),
        reverse=True,
    )


def versions_from_tags(package: Package, tags: Iterable[str]) -> list[str]:
    """Extracts well-formed X.Y.Z versions from a package's tag names."""
    versions = []
    for tag in tags:
        if not tag.startswith(package.tag_prefix):
            continue
        candidate = tag[len(package.tag_prefix) :]
        if _VERSION_RE.match(candidate):
            versions.append(candidate)
    return versions


def released_version(package: Package, repo_root: str) -> str | None:
    """Returns the latest released version, or None if there is no tag yet."""
    output = _git(["tag", "--list", f"{package.tag_prefix}*"], repo_root)
    versions = versions_from_tags(package, output.splitlines())
    if not versions:
        return None
    return format_version(max(parse_version(v) for v in versions))


def _read_changelog(package: Package, repo_root: str) -> str:
    path = os.path.join(repo_root, package.changelog_path)
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def current_version(package: Package, repo_root: str) -> str:
    """Returns the current version from git tags, newest heading, or '0.0.0'."""
    released = released_version(package, repo_root)
    if released is not None:
        return released
    changelog_path = os.path.join(repo_root, package.changelog_path)
    if os.path.isfile(changelog_path):
        newest = release_notes.newest_heading(_read_changelog(package, repo_root))
        if newest:
            return newest
    return "0.0.0"


def _prior_version(changelog: str, target: str) -> str:
    """Returns the `## X.Y.Z` heading immediately below `target`, or '0.0.0'."""
    seen_target = False
    for line in changelog.splitlines():
        match = release_notes.HEADING_RE.match(line.rstrip())
        if not match:
            continue
        heading = match.group("version")
        if seen_target:
            return heading
        if heading == target:
            seen_target = True
    return "0.0.0"


def _pending_headings(changelog: str, released: str | None) -> list[str]:
    """Returns all `## X.Y.Z` headings strictly newer than `released`, in order."""
    released_tuple = parse_version(released) if released is not None else None
    pending: list[str] = []
    for line in changelog.splitlines():
        match = release_notes.HEADING_RE.match(line.rstrip())
        if not match:
            continue
        version = match.group("version")
        if released_tuple is not None and parse_version(version) <= released_tuple:
            break
        pending.append(version)
    return pending


def _ensure_single_pending_heading(
    package: Package, changelog: str, released: str | None
) -> None:
    pending = _pending_headings(changelog, released)
    if len(pending) > 1:
        anchor = released or "the first release"
        raise ValueError(
            f"{package.pypi_name} ({package.changelog_path}): multiple"
            f" headings newer than {anchor} ({', '.join(pending)}); consolidate"
            " into one release section above the latest tag"
        )


def target_version(
    package: Package, repo_root: str, bump: BumpLevel | None = None
) -> str:
    """Derives the release version from the changelog heading above the latest tag.

    When `bump` is given, cross-checks that the heading matches applying `bump`
    to the latest released version (or the prior heading / '0.0.0' when no tag
    exists yet) and raises ValueError on mismatch.
    """
    changelog = _read_changelog(package, repo_root)
    released = released_version(package, repo_root)
    try:
        version = release_notes.heading_version(changelog, released)
    except release_notes.ReleaseNotesError as error:
        raise ValueError(
            f"{package.pypi_name} ({package.changelog_path}): {error}"
        ) from error
    _ensure_single_pending_heading(package, changelog, released)
    if bump is not None:
        base = released if released is not None else _prior_version(changelog, version)
        expected = bump_version(base, bump)
        if version != expected:
            raise ValueError(
                f"{package.pypi_name}: {package.changelog_path} heading"
                f" {version} does not match --bump {bump} from {base}"
                f" (expected {expected})"
            )
    return version


def dependency_specifiers(pyproject: str, dependency: str) -> list[str]:
    """Returns every version specifier a pyproject declares for a dependency.

    Both `project.dependencies` and every `project.optional-dependencies` extra
    are searched. Extras and environment markers are dropped, so
    "a2ui-a2a[x]>=0.1.0; python_version>='3.10'" yields ">=0.1.0". A dependency
    without a version yields an empty string.
    """
    project = tomllib.loads(pyproject).get("project", {})
    requirements = list(project.get("dependencies", []))
    for extra in project.get("optional-dependencies", {}).values():
        requirements.extend(extra)

    specifiers = []
    for requirement in requirements:
        requirement = requirement.split(";", 1)[0]
        match = re.match(
            r"^\s*([A-Za-z0-9._-]+)\s*(?:\[[^\]]*\])?\s*(.*)$", requirement
        )
        if not match:
            continue
        name = match[1].lower().replace("_", "-")
        if name == dependency:
            specifiers.append(match[2].strip())
    return specifiers


def satisfies(version: str, specifier: str) -> bool:
    """Reports whether an X.Y.Z version satisfies a simple PEP 508 specifier.

    Only the comparison operators used by this repository's pins are supported.
    An unrecognised operator raises rather than silently passing.
    """
    target = parse_version(version)
    if not specifier.strip():
        # A dependency without a version accepts any version.
        return True
    clauses = _CLAUSE_RE.findall(specifier)
    if not clauses:
        raise ValueError(f"could not parse version specifier: {specifier!r}")

    for op, bound_text in clauses:
        comparator = _OPERATORS.get(op)
        if comparator is None:
            raise ValueError(f"unsupported operator {op!r} in {specifier!r}")
        if not comparator(target, parse_version(bound_text)):
            return False
    return True


def check_dependent_constraint(
    package: Package,
    proposed_version: str,
    dependent: Package,
    dependent_pyproject: str,
) -> str | None:
    """Returns an error message if a dependent does not accept a new version.

    A dependent pins this package to a range. Publishing a version outside that
    range would leave the latest dependent unable to resolve against the latest
    release of this package, so the release is stopped instead.
    """
    for specifier in dependency_specifiers(dependent_pyproject, package.pypi_name):
        if satisfies(proposed_version, specifier):
            continue
        return (
            f"{package.pypi_name} {proposed_version} falls outside the"
            f" {package.pypi_name}{specifier} range that {dependent.pypi_name}"
            f" declares in {dependent.pyproject_path}. Action needed: update the"
            f" pin in {dependent.pyproject_path} (e.g. to"
            f" '{package.pypi_name}>={proposed_version},<...') and merge a PR to"
            " main before dispatching the release."
        )
    return None


def check_dependencies_released(
    package: Package,
    pyproject: str,
    co_released: Iterable[str],
    released: Callable[[Package], str | None],
) -> list[str]:
    """Returns problems with the in-repo dependencies a release would need.

    Each dependency of `package` on another package of this repository must be
    satisfiable from PyPI once the release is out. A dependency released in the
    same run is skipped here, because the dependent checks of that dependency
    already compare its new version against this package's pins. Any other
    dependency must already have a released version inside the pinned range.

    Args:
      package: The package being released.
      pyproject: The contents of the package's pyproject.toml.
      co_released: PyPI names of the packages released in the same run.
      released: Returns a package's latest released version, or None.
    """
    co_released = set(co_released)
    problems = []
    for dependency in RELEASE_ORDER:
        if dependency is package or dependency.pypi_name in co_released:
            continue
        for specifier in dependency_specifiers(pyproject, dependency.pypi_name):
            version = released(dependency)
            if version is None:
                problems.append(
                    f"{package.pypi_name} depends on {dependency.pypi_name}, which has"
                    " not been released yet. Action needed: release"
                    f" {dependency.pypi_name} first, or in the same run (add it to the"
                    " package list, or use all)."
                )
            elif not satisfies(version, specifier):
                problems.append(
                    f"{package.pypi_name} requires"
                    f" {dependency.pypi_name}{specifier}, but the latest release of"
                    f" {dependency.pypi_name} is {version}. Action needed: release"
                    f" a matching {dependency.pypi_name} first, or in the same run"
                    " (add it to the package list, or use all)."
                )
    return problems


def check_package(
    package: Package,
    version: str,
    repo_root: str,
    co_released: Iterable[str] = (),
) -> list[str]:
    """Returns the dependency problems found for releasing one package version.

    Args:
      package: The package being released.
      version: The version it would be released as.
      repo_root: Root of the a2ui checkout.
      co_released: PyPI names of the other packages released in the same run.
    """

    def read(path: str) -> str:
        with open(os.path.join(repo_root, path), encoding="utf-8") as handle:
            return handle.read()

    problems = []
    for dependent in RELEASE_ORDER:
        if dependent is package:
            continue
        error = check_dependent_constraint(
            package, version, dependent, read(dependent.pyproject_path)
        )
        if error:
            problems.append(error)

    problems.extend(
        check_dependencies_released(
            package,
            read(package.pyproject_path),
            co_released,
            lambda dependency: released_version(dependency, repo_root),
        )
    )
    return problems


CANONICAL_REPO = "a2ui-project/a2ui"
RELEASE_BRANCH = "main"
RELEASE_PATHS = tuple(p.directory for p in RELEASE_ORDER)

# Matches the owner/repo at the end of a remote URL in any of its usual forms:
# git@github.com:a2ui-project/a2ui.git, https://github.com/a2ui-project/a2ui,
# or a local path ending in a2ui-project/a2ui.git.
_CANONICAL_REMOTE_RE = re.compile(
    r"[:/]" + re.escape(CANONICAL_REPO) + r"(?:\.git)?/?$", re.IGNORECASE
)

Runner = Callable[..., "subprocess.CompletedProcess[str]"]


class NotInRepositoryError(Exception):
    """Raised when the script is not run from inside an a2ui checkout."""


@dataclasses.dataclass
class EnvironmentReport:
    """Outcome of the local environment checks.

    `errors` block the release, `warnings` are printed but do not, and `fatal`
    means the checkout is not an a2ui repository at all, so the package checks
    that read its files must not run.
    """

    errors: list[str] = dataclasses.field(default_factory=list)
    warnings: list[str] = dataclasses.field(default_factory=list)
    fatal: bool = False
    remote: str | None = None


def _run(
    run: Runner, args: Sequence[str], cwd: str
) -> "subprocess.CompletedProcess[str]":
    return run(list(args), cwd=cwd, capture_output=True, text=True)


def find_canonical_remote(repo_root: str, run: Runner = subprocess.run) -> str | None:
    """Returns the name of the remote that points at a2ui-project/a2ui.

    Contributors name it differently (`origin` in a direct clone, `upstream`
    beside a fork), so it is found by URL rather than by name.
    """
    proc = _run(run, ["git", "remote", "-v"], repo_root)
    if proc.returncode != 0:
        return None
    for line in proc.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 2 and _CANONICAL_REMOTE_RE.search(parts[1]):
            return parts[0]
    return None


def _check_repo_checkout(
    repo_root: str, run: Runner, report: EnvironmentReport
) -> bool:
    """Validates that `repo_root` is an a2ui git checkout; returns False if fatal."""
    inside_git = _run(run, ["git", "rev-parse", "--is-inside-work-tree"], repo_root)
    if inside_git.returncode != 0:
        report.errors.append(
            f"{repo_root} is not inside a git checkout. Action needed: cd into"
            f" your clone of {CANONICAL_REPO} and run the command again."
        )
        report.fatal = True
        return False

    missing = [
        pkg.pyproject_path
        for pkg in RELEASE_ORDER
        if not os.path.isfile(os.path.join(repo_root, pkg.pyproject_path))
    ]
    if missing:
        report.errors.append(
            f"{repo_root} is not an a2ui checkout (missing {', '.join(missing)})."
            f" Action needed: cd into your clone of {CANONICAL_REPO} and run the"
            " command again."
        )
        report.fatal = True
        return False
    return True


def _check_git_identity(repo_root: str, run: Runner, report: EnvironmentReport) -> None:
    for key, placeholder in (
        ("user.name", "Your Name"),
        ("user.email", "you@example.com"),
    ):
        proc = _run(run, ["git", "config", key], repo_root)
        if proc.returncode != 0 or not proc.stdout.strip():
            report.errors.append(
                f"git config {key} is unset. Action needed: run"
                f" 'git config {key} \"{placeholder}\"' so release commits"
                " pass CLA verification."
            )


def _check_gh_cli(
    repo_root: str,
    run: Runner,
    which: Callable[[str], str | None],
    report: EnvironmentReport,
) -> None:
    if not which("gh"):
        report.errors.append(
            "'gh' (GitHub CLI) is not installed or not on PATH. Action needed:"
            " install it from https://cli.github.com and run 'gh auth login'."
        )
        return
    auth = _run(run, ["gh", "auth", "status", "--hostname", "github.com"], repo_root)
    if auth.returncode != 0:
        report.errors.append(
            "'gh' is not authenticated with github.com. Action needed: run"
            " 'gh auth login --hostname github.com'."
        )
        return
    perm = _run(
        run,
        ["gh", "api", f"repos/{CANONICAL_REPO}", "--jq", ".permissions.push"],
        repo_root,
    )
    if perm.returncode != 0:
        report.warnings.append(
            f"could not read your permissions on {CANONICAL_REPO} with 'gh"
            " api'. Dispatching the workflow needs write access."
        )
    elif perm.stdout.strip() != "true":
        report.errors.append(
            f"your GitHub account has no write access to {CANONICAL_REPO}."
            " Action needed: ask a maintainer to dispatch the release, or"
            " to grant you access."
        )


def _check_remote_sync(repo_root: str, run: Runner, report: EnvironmentReport) -> None:
    remote = find_canonical_remote(repo_root, run)
    report.remote = remote
    if remote is None:
        report.errors.append(
            f"no git remote points at {CANONICAL_REPO}. Action needed: run 'git"
            f" remote add upstream https://github.com/{CANONICAL_REPO}.git'."
        )
        return

    fetch = _run(
        run, ["git", "fetch", "--quiet", "--tags", remote, RELEASE_BRANCH], repo_root
    )
    if fetch.returncode != 0:
        report.errors.append(
            f"could not fetch {remote}/{RELEASE_BRANCH}: {fetch.stderr.strip()}."
            " Action needed: check your network and access to the remote, then"
            " run the command again."
        )
        return

    diff = _run(
        run,
        [
            "git",
            "diff",
            "--quiet",
            f"{remote}/{RELEASE_BRANCH}",
            "HEAD",
            "--",
            *RELEASE_PATHS,
        ],
        repo_root,
    )
    if diff.returncode == 1:
        report.errors.append(
            f"{' and '.join(RELEASE_PATHS)} differ from {remote}/{RELEASE_BRANCH},"
            " which is what the workflow releases. Action needed: if your checkout"
            f" is behind, run 'git checkout {RELEASE_BRANCH} && git pull {remote}"
            f" {RELEASE_BRANCH}'; if it has local commits, merge them to"
            f" {RELEASE_BRANCH} through a pull request first."
        )
    elif diff.returncode != 0:
        report.errors.append(
            f"could not compare against {remote}/{RELEASE_BRANCH}:"
            f" {diff.stderr.strip()}. Action needed: run 'git fetch {remote}"
            f" {RELEASE_BRANCH} --tags'."
        )


def check_environment(
    repo_root: str,
    *,
    cwd: str | None = None,
    run: Runner = subprocess.run,
    which: Callable[[str], str | None] = shutil.which,
) -> EnvironmentReport:
    """Validates the local prerequisites for dispatching a release.

    The release itself runs in GitHub Actions against the canonical `main`, so
    these checks verify that the local preview describes that same tree and that
    the tools the release steps need are ready.
    """
    report = EnvironmentReport()
    if not _check_repo_checkout(repo_root, run, report):
        return report

    if cwd is not None and os.path.realpath(cwd) != os.path.realpath(repo_root):
        report.warnings.append(
            f"running from {cwd}, not the repository root {repo_root}. The checks"
            " use the repository root, but the release skill's commands expect to"
            f" run from it: cd {repo_root}"
        )

    _check_git_identity(repo_root, run, report)
    _check_gh_cli(repo_root, run, which, report)

    status = _run(
        run,
        ["git", "status", "--porcelain", "--untracked-files=no", "--", *RELEASE_PATHS],
        repo_root,
    )
    if status.returncode == 0 and status.stdout.strip():
        report.errors.append(
            f"uncommitted changes in {' or '.join(RELEASE_PATHS)}. Action needed:"
            " commit or stash them ('git stash'). The workflow releases the"
            f" canonical {RELEASE_BRANCH}, not your working tree."
        )

    _check_remote_sync(repo_root, run, report)
    return report


def target_versions(
    selection: str, repo_root: str, bump: BumpLevel | None = None
) -> list[tuple[Package, str]]:
    """Returns each selected package with its changelog-derived target version.

    Packages are always in `RELEASE_ORDER` (a2ui-core, a2ui-agent-sdk,
    a2ui-a2a, a2ui-adk). When several are released together a later one may
    depend on the version of an earlier one going out in the same run, so the
    earlier artifact has to be staged and published first.
    """
    selected = parse_selection(selection)
    return [(package, target_version(package, repo_root, bump)) for package in selected]


def build_plan(
    selection: str, repo_root: str, bump: BumpLevel | None = None
) -> list[dict[str, str]]:
    """Returns the packages to release, with heading-derived versions and notes."""
    plan = []
    for package, version in target_versions(selection, repo_root, bump):
        changelog = _read_changelog(package, repo_root)
        notes = release_notes.read_section(changelog, version)
        plan.append({
            "pypi_name": package.pypi_name,
            "directory": package.directory,
            "version": version,
            "tag": package.tag_for(version),
            "notes": notes,
        })
    return plan


def _repo_root(path: str | None = None) -> str:
    target = path or os.getcwd()
    try:
        return _git(["rev-parse", "--show-toplevel"], target).strip()
    except (subprocess.CalledProcessError, FileNotFoundError, OSError) as error:
        raise NotInRepositoryError(
            f"{target} is not inside a git checkout. Action needed: cd into"
            f" your clone of {CANONICAL_REPO} and run the command again."
        ) from error


def _emit(name: str, value: str) -> None:
    """Prints a value, and appends it to GITHUB_OUTPUT when running in CI."""
    print(value)
    output_file = os.environ.get("GITHUB_OUTPUT")
    if output_file:
        with open(output_file, "a", encoding="utf-8") as handle:
            handle.write(f"{name}={value}\n")


def _build_parser() -> argparse.ArgumentParser:
    # --repo-root is attached to both the top level and every subcommand, so it
    # works on either side of the subcommand name. SUPPRESS keeps the
    # subcommand's copy from overwriting a value given before it.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--repo-root", default=argparse.SUPPRESS)

    parser = argparse.ArgumentParser(description=__doc__, parents=[common])
    subparsers = parser.add_subparsers(dest="command", required=True)

    current = subparsers.add_parser(
        "current", help="Print the latest released version", parents=[common]
    )
    current.add_argument("--package", required=True, choices=sorted(PACKAGES))

    nxt = subparsers.add_parser(
        "next", help="Print the next version for a bump level", parents=[common]
    )
    nxt.add_argument("--package", required=True, choices=sorted(PACKAGES))
    nxt.add_argument("--bump", required=True, choices=VALID_BUMPS)

    tag = subparsers.add_parser(
        "tag", help="Print the tag name for a version", parents=[common]
    )
    tag.add_argument("--package", required=True, choices=sorted(PACKAGES))
    tag.add_argument("--version", required=True)

    check = subparsers.add_parser(
        "check", help="Run release preflight checks", parents=[common]
    )
    check.add_argument(
        "--package",
        required=True,
        type=_selection,
        help=f"Package name, comma-separated package names, or {ALL}",
    )
    check.add_argument("--version", default=None, help="Explicit version to check")
    check.add_argument(
        "--plan",
        default=None,
        help=(
            "Release plan JSON (from the `plan` command). The other packages in"
            " it count as released in the same run when checking dependencies."
        ),
    )
    check.add_argument(
        "--bump",
        default=None,
        choices=VALID_BUMPS,
        help="Optional bump level cross-check against the changelog heading",
    )
    check.add_argument(
        "--skip-env-checks",
        action="store_true",
        help=(
            "Skip the local environment checks (a2ui checkout, git identity, gh"
            " auth and write access, sync with the canonical main). They are"
            " always skipped in GitHub Actions."
        ),
    )

    plan = subparsers.add_parser(
        "plan", help="Emit the release plan as JSON", parents=[common]
    )
    plan.add_argument(
        "--package",
        required=True,
        type=_selection,
        help=f"Package name, comma-separated package names, or {ALL}",
    )
    plan.add_argument(
        "--bump",
        default=None,
        choices=VALID_BUMPS,
        help="Optional bump level cross-check against the changelog heading",
    )
    plan.add_argument("--output", default=None)
    return parser


def _cmd_plan(args: argparse.Namespace, repo_root: str) -> int:
    try:
        entries = build_plan(args.package, repo_root, bump=args.bump)
    except (ValueError, OSError, release_notes.ReleaseNotesError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    rendered = json.dumps(entries, indent=2)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(rendered + "\n")
    print(rendered)
    return 0


def _resolve_check_version(
    pkg: Package,
    explicit_version: str | None,
    bump: BumpLevel | None,
    repo_root: str,
) -> tuple[str | None, list[str]]:
    if explicit_version is None:
        try:
            return target_version(pkg, repo_root, bump=bump), []
        except (ValueError, OSError, release_notes.ReleaseNotesError) as error:
            msg = str(error)
            return None, [
                msg if pkg.changelog_path in msg else f"{pkg.changelog_path}: {msg}"
            ]
    if not explicit_version:
        return None, ["version is empty or None"]
    try:
        parse_version(explicit_version)
    except ValueError as error:
        return None, [f"invalid version {explicit_version!r}: {error}"]
    return explicit_version, []


def _check_single_package(
    pkg: Package,
    explicit_version: str | None,
    bump: BumpLevel | None,
    repo_root: str,
    co_released: set[str],
    git: release_notes.Git,
) -> list[str]:
    """Validates one package's changelog, tags, and dependency pins."""
    ver, resolution_errors = _resolve_check_version(
        pkg, explicit_version, bump, repo_root
    )
    if ver is None:
        return resolution_errors

    problems: list[str] = []
    try:
        changelog = _read_changelog(pkg, repo_root)
    except OSError as error:
        return [f"{pkg.changelog_path}: {error}"]

    if explicit_version is not None:
        try:
            _ensure_single_pending_heading(
                pkg, changelog, released_version(pkg, repo_root)
            )
        except ValueError as error:
            problems.append(str(error))

    errors, warnings = release_notes.verify_release(pkg.spec, ver, changelog, git)
    for warning in warnings:
        print(f"warning: {pkg.changelog_path}: {warning}", file=sys.stderr)
    problems.extend(f"{pkg.changelog_path}: {error}" for error in errors)
    problems.extend(check_package(pkg, ver, repo_root, co_released - {pkg.pypi_name}))

    if not problems:
        print(f"Preflight checks passed for {pkg.pypi_name} {ver}")
    return problems


def _run_env_checks(repo_root: str, custom_root: str | None) -> tuple[bool, list[str]]:
    """Runs local environment checks; returns (fatal, errors)."""
    report = check_environment(repo_root, cwd=None if custom_root else os.getcwd())
    for warning in report.warnings:
        print(f"warning: {warning}", file=sys.stderr)
    for problem in report.errors:
        print(f"error: {problem}", file=sys.stderr)
    return report.fatal, report.errors


def _co_released_names(selected: Sequence[Package], plan_path: str | None) -> set[str]:
    names = {pkg.pypi_name for pkg in selected}
    if plan_path:
        with open(plan_path, encoding="utf-8") as handle:
            names.update(entry["pypi_name"] for entry in json.load(handle))
    return names


def _cmd_check(
    args: argparse.Namespace, repo_root: str, custom_root: str | None
) -> int:
    selected = parse_selection(args.package)
    if len(selected) > 1 and args.version is not None:
        print(
            "error: --version cannot be used with more than one package,"
            " because each package has its own version.",
            file=sys.stderr,
        )
        return 2
    if args.version is not None and args.bump is not None:
        print("error: specify either --version or --bump, not both", file=sys.stderr)
        return 2

    all_problems: list[str] = []
    if not os.environ.get("GITHUB_ACTIONS") and not args.skip_env_checks:
        fatal, env_errors = _run_env_checks(repo_root, custom_root)
        if fatal:
            return 1
        all_problems.extend(env_errors)

    co_released = _co_released_names(selected, args.plan)
    git = release_notes.Git(repo_root)
    for pkg in selected:
        problems = _check_single_package(
            pkg, args.version, args.bump, repo_root, co_released, git
        )
        for problem in problems:
            print(f"error: {problem}", file=sys.stderr)
        all_problems.extend(problems)

    if all_problems:
        print(
            f"error: {len(all_problems)} problem(s) found, see above.",
            file=sys.stderr,
        )
        return 1
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    if args.command == "tag":
        _emit("tag", PACKAGES[args.package].tag_for(args.version))
        return 0

    custom_root = getattr(args, "repo_root", None)
    try:
        repo_root = _repo_root(custom_root)
    except NotInRepositoryError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    if args.command == "plan":
        return _cmd_plan(args, repo_root)
    if args.command == "check":
        return _cmd_check(args, repo_root, custom_root)

    package = PACKAGES[args.package]
    if args.command == "current":
        _emit("current_version", current_version(package, repo_root))
        return 0
    if args.command == "next":
        version = bump_version(current_version(package, repo_root), args.bump)
        _emit("next_version", version)
        _emit("next_tag", package.tag_for(version))
        return 0

    raise AssertionError(f"unhandled command {args.command!r}")


if __name__ == "__main__":
    sys.exit(main())
