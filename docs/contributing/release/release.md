# Release process

> **Protocol version status** (`release-candidate` / `current` / `previous` / `deprecated`) lives in
> [`specification/versions.json`](../../../specification/versions.json). Update it when a spec version changes status;
> the docs build renders it into `llms.txt`.

## How to publish packages

Release cadence: every 1-2 weeks.

### Pub.dev publishing steps

Between releases, each Dart package in this repository collects the notes of
merged pull requests under `## Unreleased` at the top of its `CHANGELOG.md`.
`version:` in its `pubspec.yaml` stays at the last released version, and only a
release pull request changes it.

**1. Find the packages to release**

A package has something to release when its `CHANGELOG.md` has notes under
`## Unreleased`:

- [a2ui_core CHANGELOG.md](../../../dart/a2ui_core/CHANGELOG.md)
- [a2ui_agent CHANGELOG.md](../../../dart/a2ui_agent/CHANGELOG.md)
- [a2ui_flutter CHANGELOG.md](../../../dart/a2ui_flutter/CHANGELOG.md)
- [a2ui_cli CHANGELOG.md](../../../dart/a2ui_cli/CHANGELOG.md)

When `a2ui_core` has a breaking change, every package that depends on it has
something to release, even without notes. Otherwise its version on pub.dev
still requires the old `a2ui_core`, and an app cannot use the two together.

A non-breaking `a2ui_core` release leaves the other packages alone unless they
have notes of their own. Their `^` constraints already accept it.

**2. Open a release pull request**

In one pull request, for each package to release:

- Choose the next version, as described in
  [Versioning](pub-dev.md#versioning). A package whose constraint is raised for
  a breaking `a2ui_core` change takes a breaking version change too, because
  its API exposes `a2ui_core` types.
- Rename `## Unreleased` in `CHANGELOG.md` to `## <version>`. If there is no
  `## Unreleased`, add `## <version>` above the newest version. Then add an
  empty `## Unreleased` above it for the next changes.
- Set `version:` in `pubspec.yaml` to the same version.
- Set the `a2ui_core` constraint to `^<new a2ui_core version>` if `a2ui_core`
  has a breaking change or the package's notes say it needs the new
  `a2ui_core`, and note the new constraint under `## <version>`.
- For `a2ui_cli`, also set `_defaultPackageVersion` in `lib/src/cli.dart` and
  the `--version` output expected by `test/cli_test.dart` to the same version.

Change nothing else, and merge the pull request.

**3. Publish the packages**

Publish each package that the release pull request released, starting with
`a2ui_core` if it is one of them. Wait until the new `a2ui_core` version shows
on pub.dev before publishing the packages that depend on it. For each package:

- Check out the commit that merged the release pull request, not the latest
  `main`, which may already have unreleased changes.
- Run `flutter pub publish` in the package directory, making sure the console
  shows no warnings.
- Verify that the correct version was uploaded to pub.dev.

After publishing `a2ui_cli`, push the tag `cli-v<version>` on the same commit.
The [Release CLI Binaries](../../../.github/workflows/release-cli-binaries.yml)
workflow then builds the CLI binaries and attaches them to a GitHub release.

If any step fails, file a GitHub issue and inform the team.

For troubleshooting and maintenance, see [pub-dev.md](pub-dev.md).

### Packages in the genui repository

In these changelogs, find the packages whose top version is not `-wip...` and
is not published yet (follow the link in the CHANGELOG.md header to verify),
then publish them from the latest `main` of that repository:

- [genui CHANGELOG.md](https://github.com/flutter/genui/blob/main/packages/genui/CHANGELOG.md)
- [genui_a2a CHANGELOG.md](https://github.com/flutter/genui/blob/main/packages/genui_a2a/CHANGELOG.md)
- [genai_primitives CHANGELOG.md](https://github.com/flutter/genui/blob/main/packages/genai_primitives/CHANGELOG.md)
- [json_schema_builder CHANGELOG.md](https://github.com/flutter/genui/blob/main/packages/json_schema_builder/CHANGELOG.md)

### NPM

See [npm.md](npm.md).

### PyPI

The Python packages are `a2ui-core`, `a2ui-agent-sdk`, the agent framework integrations `a2ui-a2a` and `a2ui-adk`, and `a2ui-agent-experimental`. Releasing one or more of them follows release-PR-first order: first merge a `release(python):` pull request that adds each released package's new `## X.Y.Z` section to `CHANGELOG.md` (and any required dependency pin updates), then dispatch the release workflow on `main`. You can drive the process by providing a prompt to an AI assistant within the `a2ui` project directory:

```text
Release <package names, or all>
```

Name the packages to release, for example `a2ui-agent-sdk` or `a2ui-a2a and a2ui-adk`, or ask for `all` to release all five.

The assistant uses the [`a2ui-release-python`](../../../.agents/skills/a2ui-release-python/SKILL.md) skill to gather release context, write the `## X.Y.Z` changelog sections with `release_notes.py write-section`, open a `release(python):` pull request for review and merge, run local preflight checks, execute a dry run, confirm with you, and trigger publishing via the GitHub Actions workflow. Released packages appear on PyPI ([a2ui-core](https://pypi.org/project/a2ui-core/), [a2ui-agent-sdk](https://pypi.org/project/a2ui-agent-sdk/), [a2ui-a2a](https://pypi.org/project/a2ui-a2a/), [a2ui-adk](https://pypi.org/project/a2ui-adk/) and [a2ui-agent-experimental](https://pypi.org/project/a2ui-agent-experimental/)) as well as under corresponding [Git tags](https://github.com/a2ui-project/a2ui/tags) and [GitHub releases](https://github.com/a2ui-project/a2ui/releases) that link to them.

#### How it works behind the scenes

Publishing is handled by the [Release Python SDKs](../../../.github/workflows/release-pypi.yml) workflow on `main`. There is no version file to edit and no package build or upload to run locally.

Once the release pull request is merged to `main`, the workflow reads each package's target version and release notes from the merged `## X.Y.Z` heading in its `CHANGELOG.md` above its latest release tag (optionally cross-checking the version against the workflow's optional `bump` input). It verifies each changelog with `release_notes.py verify-release`, tags the release commit, builds distributions, stages the artifacts in the OSS Exit Gate Artifact Registry, and uploads the manifest that triggers publishing. The Exit Gate emails `a2ui-core-working-group@google.com` when publishing starts and again when it finishes. The GitHub release is updated with a link to the published version once it appears on PyPI, either by the release run itself or by the hourly [Confirm PyPI publication](../../../.github/workflows/release-verify-pypi.yml) workflow.

If an assistant is unavailable, maintainers can merge the `release(python):` pull request first and then dispatch the workflow manually from the Actions tab on `main`. Leave `bump` empty to release each package at the version in its merged `CHANGELOG.md` heading (including mixed bump levels in one run), or set `bump` to cross-check a uniform bump across all listed packages. Always run with `dry_run: true` first to verify the plan and artifact staging before running with `dry_run: false`.

#### The release only pushes tags

`main` is covered by a ruleset that requires a pull request and allows no bypass actors, so the workflow cannot push commits to it. Being refused mid-run would leave artifacts staged in the Artifact Registry, so the workflow pushes only tags, which no ruleset covers. Because the `release(python):` pull request updates `CHANGELOG.md` and merges to `main` before dispatch, the workflow needs no post-publish changelog branch.

Tags therefore point directly at the commit on `main` (containing the merged release pull request) when the workflow runs. That keeps linear history intact and keeps the `git describe` check in [python_ci.yml](../../../.github/workflows/python_ci.yml) working.

#### Versions come from git tags

Each package has its own tag series (`python/a2ui-core/v*`,
`python/a2ui-agent-sdk/v*`, `python/a2ui-a2a/v*`, `python/a2ui-adk/v*` and
`python/a2ui-agent-experimental/v*`), and hatch-vcs derives the package version
from it at build time. Do not hand-edit a version in package source code; the
`version.py` in each package only reads the version back out of the installed
distribution metadata.

A checkout without tags falls back to the version pinned as `fallback-version` in `pyproject.toml`, which keeps shallow CI clones working. The release workflow reads the version back out of every built artifact and fails if it does not match the version it planned from `CHANGELOG.md`, so a release cannot go out on a fallback version. When widening a dependency pin for a minor or major release (e.g. `a2ui-core>=0.5.0`), also update the `fallback-version` in that dependency's `pyproject.toml` in the same release pull request so tagless checkouts can satisfy the new constraint during builds.

#### Things that will stop a release

The preflight checks in [release_version.py](../../../.github/scripts/release_version.py) and [release_notes.py](../../../.github/scripts/release_notes.py) (`verify-release`) fail the run when a package has no non-empty `## X.Y.Z` heading newer than its latest tag, when an `## Unreleased` heading is still present, when the optional `bump` input disagrees with the changelog heading, when the target version already has a tag, when a proposed version falls outside the range that another package pins it to, and when a package depends on another package of this repository that no released version satisfies.

The pins form a chain: `a2ui-agent-sdk` pins `a2ui-core`, `a2ui-a2a`,
`a2ui-adk` and `a2ui-agent-experimental` pin `a2ui-agent-sdk`,
`a2ui-agent-experimental` also pins `a2ui-core`, and `a2ui-adk` pins
`a2ui-a2a` in its `a2a` extra. A minor `a2ui-core` bump, for example, needs the pin in
[a2ui_agent/pyproject.toml](../../../python/a2ui_agent/pyproject.toml)
widened in the release pull request merged to `main` before the release is
dispatched. The workflow releases `main` as it is and cannot change the pin
during the run.

A dependency can be released in the same run: a release of several packages
publishes them in dependency order, `a2ui-core`, `a2ui-agent-sdk`,
`a2ui-a2a`, `a2ui-adk`, `a2ui-agent-experimental`, so each package's new
dependencies are on PyPI first. Releasing `a2ui-a2a`, `a2ui-adk` or
`a2ui-agent-experimental` on its own requires a released version of
each dependency that satisfies its pins.

#### Releasing a new package for the first time

A new package with no release tags starts from `0.0.0`, so its first release pull request adds `## 0.1.0` (matching a `minor` bump). Before its first release, complete two one-time setup steps:

1. Add the package name to the OSS Exit Gate allowlist for `a2ui/pypi` (see
   `go/a2ui-release#pypi`).
2. Sign in to `https://pypi.org/manage/account/publishing/` with the shared PyPI
   publisher account (credentials in `go/a2ui-release#pypi`). Under the
   **Google** tab, register a **Pending Publisher** for the new package name
   with email `a2ui-py@oss-exit-gate-prod.iam.gserviceaccount.com` and an empty
   subject.

When signing in to PyPI, you can generate the 6-digit MFA code from the MFA
setup key on the command line:

```bash
oathtool --totp -b "YOUR_MFA_SETUP_KEY"
```

When PyPI reports an "unrecognized device", look up the verification email in
https://groups.google.com/a/google.com/g/a2ui-pypi-publish-bot.

PyPI indexes pending publishers for Google Cloud uniquely by `(email, sub)`.
Every A2UI Python package uses
`a2ui-py@oss-exit-gate-prod.iam.gserviceaccount.com` with an empty subject, so
**only one Pending Publisher can be registered at a time**. Registering a second
pending package while the first is still pending fails with:

> A pending trusted publisher matching this configuration has already been
> registered for a different project name. Please contact PyPI's admins if this
> wasn't intentional.

When releasing multiple new packages for the first time, register and publish
them one at a time. Publishing the first package promotes its Pending Publisher
to a normal project-scoped Trusted Publisher. That frees the service account so
you can register the next Pending Publisher.

#### If authentication fails

The Exit Gate authorizes this repository through Workload Identity Federation,
matching the workflow file path and branch exactly against an allowlist entry in
Google's internal project config:

```
builders: "github_workflow:a2ui-project/a2ui/.github/workflows/release-pypi.yml@refs/heads/main"
```

Two consequences worth knowing. Renaming `release-pypi.yml` breaks releases
until the internal config is updated. And the workflow cannot be triggered by
pushing a tag, because the matched claim includes the triggering ref, which is
why the release is dispatched from `main` and creates its own tag rather than
being started by one.

To test access and artifact staging without publishing anything, run the
[Release Python SDKs](../../../.github/workflows/release-pypi.yml) workflow with
`dry_run: true`. See go/oss-exit-gate-builders and go/oss-exit-gate-onduty.

### Swift Package Manager

The Swift package is defined by [Package.swift](../../../Package.swift) at the
repository root. Its four libraries, `A2UISwiftCore`, `A2UISwiftUI`,
`BasicCatalog` and `BasicCatalogSwiftUI`, are released together under one
version, following [Semver](https://semver.org/). Before 1.0.0, a breaking
change bumps the minor version. Between releases, merged pull requests record
public API and behavioral changes under `## Unreleased` at the top of
[swift/CHANGELOG.md](../../../swift/CHANGELOG.md).

Swift has no package registry. Swift Package Manager installs a package from
its git repository and takes versions from its tags, so users depend on this
repository directly:

```swift
.package(url: "https://github.com/a2ui-project/a2ui", from: "1.2.3")
```

and name it `a2ui` in their product dependencies, for example
`.product(name: "A2UISwiftUI", package: "a2ui")`.

Each Swift release commit gets a tag:

- `v<version>+swift`, which Swift Package Manager reads as `<version>`,
  because it ignores Semver build metadata after the `+`. The `+swift` suffix
  keeps it clear that the tag belongs to the Swift package and not to the whole
  repository. Users still write the plain version, without `+swift`, in
  `Package.swift`.

Swift Package Manager reads every tag of the form `v<major>.<minor>` or
`v<major>.<minor>.<patch>`, with or without build metadata, as a version of
the package. This has two consequences:

- The existing protocol tags `v0.8` and `v0.9` are read as versions 0.8.0 and
  0.9.0. Their commits have no `Package.swift`, so a user asking for
  `from: "0.1.0"` would get 0.9.0 and fail to build. Swift release versions
  must therefore be higher than 0.9.0.
- No other release process in this repository may push tags of that form.

**1. Update the changelog**

Check the notes under `## Unreleased` in
[swift/CHANGELOG.md](../../../swift/CHANGELOG.md) and choose the next version:
breaking changes are listed at the top of `## Unreleased` with a
`**BREAKING CHANGE**:` prefix. Before `1.0.0`, bump the minor version if any
`**BREAKING CHANGE**:` entry is present and the patch version otherwise; from
`1.0.0` onward, bump major for `**BREAKING CHANGE**:` entries, minor for new
non-breaking features, and patch for fixes only. Open a pull request that
replaces `## Unreleased` with an empty `## Unreleased` section above
`## <version>`, and merge it to `main`.

**2. Choose the commit**

Use the commit on `main` that merged the changelog pull request, after checking
that the latest [Swift Core (iOS)](../../../.github/workflows/swift_build_and_test.yml)
run on `main` passed (a changelog-only commit does not trigger that workflow).
Its `test` job runs `swift test`, and its `ios-build` job builds the libraries
and the sample app for the iOS Simulator.

**3. Tag the commit**

```bash
git tag v<version>+swift <commit>
git push origin v<version>+swift
```

Create a GitHub release for `v<version>+swift` using the `## <version>` notes
from [swift/CHANGELOG.md](../../../swift/CHANGELOG.md).

**4. Check the release**

In a scratch package that depends on
`.package(url: "https://github.com/a2ui-project/a2ui", exact: "<version>")`,
run `swift package resolve`. `Package.resolved` should show
`<version>+swift` at the tagged commit.

### Documentation website

[Astro and Starlight](https://starlight.astro.build/), configured in [.github/workflows/docs.yml](../../../.github/workflows/docs.yml), updates https://a2ui.org/ whenever the content of [docs/site](../../site) changes.

## Internal troubleshooting and notes

See go/a2ui-release for internal information.
