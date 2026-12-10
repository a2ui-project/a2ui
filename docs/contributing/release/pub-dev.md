# Maintenance information for publishing to pub.dev

This page contains maintenance information for publishing to pub.dev.
It is needed when main steps stop working or something needs to be changed.

For main publishing steps, see [release.md](release.md#pubdev-publishing-steps).

## Versioning

We use [Semver] for package versioning, although before 1.0.0, we will be
incrementing only the minor number for breaking changes and the patch number for
non-breaking changes.

<!-- references -->

[Semver]: https://semver.org/

Depending on the package category, the process of publishing to pub.dev follows different rules:

### The package is not published, and is not planned to be published

`pubspec.yaml` has `publish_to: none`.

### The package is planned to be published as production-ready (but wasn't published as such before)

The package should be published to pub.dev with a `-wip<three digit number>` suffix to reserve the name and maybe to try the package for development purposes.

### The package is published as production-ready

1. The package's `version:` in `pubspec.yaml` doesn't contain any suffix.
2. It is recommended to publish the changes after every pull requests.
3. If your feature is partially implemented, hide the feature's code behind a false-by-default flag, and make sure the version at `main` is still ready for production.

## Post-registry tagging

Published Dart library packages (`a2ui_core`, `a2ui_agent`, and `a2ui_flutter`)
are tagged as `dart/<pkg>/vX.Y.Z` (for example, `dart/a2ui_core/v0.8.0`). Package
tags use a prefix instead of bare `vX.Y.Z` because Swift Package Manager treats
bare version tags as Swift package versions.

The scheduled [tag_releases.yml](../../../.github/workflows/tag_releases.yml)
workflow runs `python3 .github/scripts/release_notes.py tag --pending` every 30
minutes. For each package whose newest `## X.Y.Z` heading in `CHANGELOG.md` has
no tag yet, the script checks pub.dev. Once pub.dev serves version `X.Y.Z`, the
workflow tags the commit that added that heading as `dart/<pkg>/vX.Y.Z` and
pushes the tag. You can also dispatch
[tag_releases.yml](../../../.github/workflows/tag_releases.yml) manually from
the Actions tab (with an optional `dry_run` input) or run
[release_notes.py](../../../.github/scripts/release_notes.py) locally (the
manifest id for `a2ui_core` in
[release_packages.json](../../../.github/release_packages.json) is
`dart-a2ui_core` to distinguish it from Python's `a2ui-core`):

```sh
python3 .github/scripts/release_notes.py tag --package dart-a2ui_core --version X.Y.Z
```

Until that tag exists, `release_notes.py context` exits with code 6 and refuses
to build a context bundle for the next release. This prevents repeating entries
from the untagged release.

`a2ui_cli` sets `"auto_tag": false` in
[release_packages.json](../../../.github/release_packages.json), so
[tag_releases.yml](../../../.github/workflows/tag_releases.yml) skips it. GitHub
Actions does not trigger workflows from tags pushed with `GITHUB_TOKEN`, so an
automated tag would not start
[release-cli-binaries.yml](../../../.github/workflows/release-cli-binaries.yml).
After publishing `a2ui_cli` to pub.dev, push `cli-vX.Y.Z` manually on the
release commit so
[release-cli-binaries.yml](../../../.github/workflows/release-cli-binaries.yml)
builds and attaches the release binaries.

## CI

The following CI workflows support publishing and post-release tagging:

In this repo:

- [pr_lint.yml](../../../.github/workflows/pr_lint.yml)
- [tag_releases.yml](../../../.github/workflows/tag_releases.yml)
- [release-cli-binaries.yml](../../../.github/workflows/release-cli-binaries.yml)

In genui repo:

- [pub_health.yaml](https://github.com/flutter/genui/blob/main/.github/workflows/pub_health.yaml)
- [pub_post_summaries.yaml](https://github.com/flutter/genui/blob/main/.github/workflows/pub_post_summaries.yaml)

## How to enable the workflows

For these workflows to function, the GitHub org needs to be configured.

This section instructs how to do that, in case some future reorg will require re-enabling them
(The permissions cover more than needed, because we may want to do more automation in future).

In https://github.com/organizations/a2ui-project/settings/actions:

1. Find the section "General actions permissions"
2. Either select "Allow all actions and reusable workflows" or choose "Allow enterprise, and select non-enterprise, actions and reusable workflows" and add these values (if they are already here, they will be de-dupped automatically):

    In this repo (`a2ui`), the workflows use standard `actions/*` actions plus:

    ```
    dart-lang/setup-dart@*,
    ```

    For the sibling `flutter/genui` workflows (`pub_health.yaml`, `pub_post_summaries.yaml`), configure the `flutter` organization Actions allowlist with:

    ```
    peter-evans/create-or-update-comment@*,
    peter-evans/create-pull-request@*,
    peter-evans/repository-dispatch@*,
    dart-lang/ecosystem/.github/workflows/health.yaml@*,
    dart-lang/ecosystem/.github/workflows/post_summaries.yaml@*,
    dart-lang/ecosystem/.github/workflows/publish.yaml@*,
    ```
