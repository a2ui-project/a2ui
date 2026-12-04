# Subskill: Versioning the A2UI Dart Packages

## Activation Criteria

Activate this subskill when:

- Editing a `CHANGELOG.md` or `pubspec.yaml` under `dart/`.
- Adding, modifying, or removing public APIs or consumer-observable behavior in `dart/a2ui_core/`, `dart/a2ui_agent/`, `dart/a2ui_flutter/`, or `dart/a2ui_cli/`.
- Preparing a Dart package release pull request for `pub.dev`.

---

## Overview

The Dart packages under `dart/`, such as `a2ui_core` and `a2ui_agent`, are published to `pub.dev` by a maintainer, as described in [`docs/contributing/release/release.md`](../../../../../docs/contributing/release/release.md). Several pull requests usually land between two releases, and only a release pull request changes the version.

## Recording Changes in Feature PRs

- Do not edit `CHANGELOG.md` or `version:` in `pubspec.yaml` in feature or bugfix pull requests ([`pr_lint.yml`](../../../../../.github/workflows/pr_lint.yml) rejects `CHANGELOG.md` edits on non-release PRs). Release notes are generated from net diffs, API diffs, and PR descriptions at release time.
- Describe consumer-facing changes in the PR title and description. For breaking changes, add `!` to the conventional PR title (`<type>(<scope>)!: <subject>`) and include either the `breaking-change` label or a `BREAKING CHANGE:` footer explaining migration steps.
- Leave internal constraint bounds between workspace packages untouched in feature PRs; the workspace resolves them against each package's local `version:`, which only a release changes. If a dependent package will require newly added APIs in its next release, mention that dependency in the PR description so the release raises its constraint.

## Releasing

A release is a dedicated pull request (`release(dart): ...`) generated using [`a2ui-release-notes`](../../../a2ui-release-notes/SKILL.md). For each package with releasable changes since its latest tag, the release PR writes the new undated `## X.Y.Z` section to `CHANGELOG.md` (folding any legacy `## Unreleased` entries with `release_notes.py write-section --carry-unreleased` without re-adding `## Unreleased`), sets `version:` in `pubspec.yaml` to the same version, and updates `_defaultPackageVersion` in `lib/src/cli.dart` plus `test/cli_test.dart` for `a2ui_cli`. After the PR merges, the maintainer runs `flutter pub publish` from the merge commit. Once `pub.dev` serves the new version, [`tag_releases.yml`](../../../../../.github/workflows/tag_releases.yml) automatically pushes `dart/<pkg>/v<version>` tags for library packages, while for `a2ui_cli` (`"auto_tag": false`) the maintainer pushes `cli-v<version>` manually to trigger binary release publishing.

When `a2ui_core` is released, the packages that depend on it are handled as follows:

- If `a2ui_core` has a breaking change, every dependent is released too, even if it has no other changes since its last tag. Its `a2ui_core` constraint goes to `^<new a2ui_core version>`, its generated `CHANGELOG.md` notes the raised constraint, and it gets a breaking version change, because its API exposes `a2ui_core` types. Otherwise the dependent on `pub.dev` still requires the old `a2ui_core`, and an app cannot install both.
- If `a2ui_core` has no breaking change, the dependents are left alone unless they have changes of their own or require the new `a2ui_core` API.
- If a dependent requires newly released `a2ui_core` APIs, raise its constraint in the same release PR as well.

Publish `a2ui_core` first, and wait until `pub.dev` lists the new version before publishing the dependents.

The new version follows [`docs/contributing/release/pub-dev.md`](../../../../../docs/contributing/release/pub-dev.md):

- A `-wipNNN` version is followed by the next number, zero-padded to three digits: `0.0.1-wip004` becomes `0.0.1-wip005`.
- Before 1.0.0, a breaking change increments the minor number and any other change increments the patch number: `0.2.2` becomes `0.3.0` or `0.2.3`.
- A version that was already published is never reused. Check the list on `pub.dev`, which the link in the heading of `CHANGELOG.md` leads to.
