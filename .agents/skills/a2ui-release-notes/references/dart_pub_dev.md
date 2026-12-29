# Dart (`pub.dev`) Package Release Reference

The Dart packages under `dart/` (`a2ui_core`, `a2ui_agent`, `a2ui_flutter`, and `a2ui_cli`) are published to `pub.dev` by a maintainer, as described in [`docs/contributing/release/release.md`](../../../../docs/contributing/release/release.md).

## Release PR Requirements

A release is a dedicated pull request (`release(dart): ...`) generated using [`a2ui-release-notes`](../SKILL.md). For each package with releasable changes since its latest tag, the release PR:

- Writes the new undated `## X.Y.Z` section to `CHANGELOG.md` (folding any legacy `## Unreleased` entries with `release_notes.py write-section --carry-unreleased` without re-adding `## Unreleased`).
- Sets `version:` in `pubspec.yaml` to the same version.
- Updates `_defaultPackageVersion` in `dart/a2ui_cli/lib/src/cli.dart` and the expected version in `dart/a2ui_cli/test/cli_test.dart` when releasing `a2ui_cli`.

After the PR merges, the maintainer runs `flutter pub publish` from the merge commit. Once `pub.dev` serves the new version, [`tag_releases.yml`](../../../../.github/workflows/tag_releases.yml) automatically pushes `dart/<pkg>/v<version>` tags for library packages, while for `a2ui_cli` (`"auto_tag": false`) the maintainer pushes `cli-v<version>` manually to trigger binary release publishing.

## Coordinating `a2ui_core` Dependents

When `a2ui_core` is released, handle the packages that depend on it as follows:

- If `a2ui_core` has a breaking change, release every dependent too, even if it has no other changes since its last tag. Raise its `a2ui_core` constraint to `^<new a2ui_core version>`, note the raised constraint in its generated `CHANGELOG.md`, and give it a breaking version bump because its API exposes `a2ui_core` types. Otherwise the dependent on `pub.dev` still requires the old `a2ui_core`, and an app cannot install both.
- If `a2ui_core` has no breaking change, leave the dependents alone unless they have changes of their own or require the new `a2ui_core` API.
- If a dependent requires newly released `a2ui_core` APIs, raise its constraint in the same release PR as well.

Publish `a2ui_core` first, and wait until `pub.dev` lists the new version before publishing the dependents.

## Version Numbering

The new version follows [`docs/contributing/release/pub-dev.md`](../../../../docs/contributing/release/pub-dev.md):

- A `-wipNNN` version is followed by the next number, zero-padded to three digits: `0.0.1-wip004` becomes `0.0.1-wip005`.
- Before `1.0.0`, a breaking change increments the minor number and any other change increments the patch number: `0.2.2` becomes `0.3.0` or `0.2.3`.
- Never reuse a version that was already published. Check the list on `pub.dev`, which the link in the heading of `CHANGELOG.md` leads to.
