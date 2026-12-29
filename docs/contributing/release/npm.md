# Publishing Guide for A2UI NPM Packages

This guide outlines the workflow for project maintainers publishing web packages
(`@a2ui/*`) to npm through Google's internal Artifact Registry.

## Prerequisites: Authentication

Publishing requires access to Google's internal Artifact Registry. Google Cloud
CLI must be authenticated before starting:

```sh
gcloud auth login
```

The release scripts retrieve this authentication token using
`gcloud auth print-access-token` when needed.

The `--trust-ci` option of `publish_npm.mjs` also needs the
[GitHub CLI](https://cli.github.com/), authenticated with an account that can
read the workflow runs of `a2ui-project/a2ui`:

```sh
gh auth login
```

---

## Release Workflow

All scripts should be executed from the repository root. The workflow consists
of a `release(npm):` PR (so [pr_lint.yml](../../../.github/workflows/pr_lint.yml)
rule L6 accepts the `CHANGELOG.md` edits) that generates the `## X.Y.Z`
`CHANGELOG.md` sections and bumps the versions of the packages to release,
followed by publishing from the `main` branch.

### 1. Generate release notes and increment versions (in a Pull Request)

Use the [`a2ui-release-notes`](../../../.agents/skills/a2ui-release-notes/SKILL.md)
skill in dependency order to generate each released package's `## X.Y.Z`
`CHANGELOG.md` section, verify its SemVer bump, and open a `release(npm):` PR.
Step 8 of the skill invokes `increment_version.mjs` with the target version;
when bumping package versions manually instead, run:

```sh
# Increment patch version automatically (e.g., 0.9.5 -> 0.9.6)
./typescript/scripts/increment_version.mjs web_core

# Set an explicit version
./typescript/scripts/increment_version.mjs lit 0.10.0-beta.1
```

Merge this branch into `main` through a `release(npm):` PR.

**CLI parameters for `increment_version.mjs`:**

- `<package-name>`: The name of the package to update (e.g., `web_core` or `@a2ui/web_core`).
- `[new-version]`: The specific new version to set (e.g., `1.0.1`). If omitted, increments the patch version automatically.
- `--skip-sync`: Skip synchronizing dependent packages (running `yarn install` in dependents). **Not recommended.**

### 2. Publish to Staging (from `main`)

Once the new versions land in `main` and it is checked out locally,
`publish_npm.mjs` can be used to build, test, and upload the packages to
Google's internal Artifact Registry:

```sh
./typescript/scripts/publish_npm.mjs --package=lit --package=web_core
```

This script publishes requested packages in the correct dependency order (e.g.,
ensuring `web_core` is published before `lit`), runs unit tests, and verifies
that required core packages exist on the registry. Packages whose version the
public npm registry already serves are skipped, even if the staging registry
does not list them yet; only versions that are new to npm are built and staged.
The script stops if a local version is older than the latest version on npm or
on the staging registry. If it cannot reach the public npm registry, it prints a
warning and compares with the staging registry alone.

By default, the script runs in dry-run mode to prevent accidental uploads; the
`--no-dry-run` flag can be passed to actually upload the packages:

```sh
./typescript/scripts/publish_npm.mjs --package=lit --package=web_core --no-dry-run
```

Artifacts are uploaded to: [go/a2ui-oss-exit-gate-artifacts](https://go/a2ui-oss-exit-gate-artifacts).
This URL points to a web app that allows verifying that the packages have been uploaded correctly.

For each package it should be checked:

- That it has been uploaded at the expected version
- That its size is non-zero in the "Files" tab of the details of the version.

**CLI parameters for `publish_npm.mjs`:**

- `-p, --package=<name>`: Package(s) to publish. Can be specified multiple times. Accepts short names (e.g., `web_core`) or scoped names (e.g., `@a2ui/web_core`).
- `--no-dry-run`: Actually publish the packages. By default, the script runs in dry-run mode.
- `--trust-ci`: Instead of running tests locally, require a successful
  [Web and Node.js CI](../../../.github/workflows/web_ci.yml) run in
  `a2ui-project/a2ui` for the exact commit being published (looked up with the
  GitHub CLI, `gh`). The working tree must be clean. Use this when the local
  machine cannot run the browser tests, for example when headless Chrome cannot
  start and `@a2ui/angular`'s Karma tests time out; publishing a merge commit
  from `main` that CI already tested is the normal flow anyway.

    A run counts only when both of these hold:
    1. A push to `main`, the nightly schedule or a manual dispatch started it. A
       run for a pull request tests the merge commit of the pull request, not the
       commit it reports.
    2. Its `ci-renderers` job passed. That job builds and tests every workspace
       under `typescript/`. A push that changes no file the job depends on, such
       as a documentation change, succeeds with the job skipped.

    When the tip of `main` is such a commit, start a full run, wait for it to
    pass, and run the script again. Manual runs ignore the path filters:

    ```sh
    gh workflow run web_ci.yml --repo a2ui-project/a2ui --ref main
    ```

- `--skip-tests`: Skip testing packages before publishing without any verification. **Not recommended**; prefer `--trust-ci`. The two options cannot be combined.

### 3. Trigger Public Release (from `main`)

Once packages are verified in staging, a release manifest must be uploaded to
trigger the internal Exit Gate pipeline, which publishes them to npm:

```sh
./typescript/scripts/upload_manifest.mjs --package=web_core --package=lit
```

Similarly to `publish_npm.mjs`, this script runs in dry-run by default, so the
`--no-dry-run` flag must be passed to actually trigger the release:

```sh
./typescript/scripts/upload_manifest.mjs --package=web_core --package=lit --no-dry-run
```

Confirmation emails from Exit Gate and npm reporting on the progress of the
actual publishing will be sent automatically. Publishing normally takes around
5 minutes.

**CLI parameters for `upload_manifest.mjs`:**

- `-p, --package=<name>`: Package(s) to trigger release for (e.g., `--package=lit`). Can be specified multiple times.
- `--no-dry-run`: Actually trigger the public release via Exit Gate. By default, the script runs in dry-run mode.

### 4. Post-registry tagging

Each published npm package gets a git tag of the form `npm/<pkg>/vX.Y.Z` (for
example, `npm/web_core/v0.15.0`), where `<pkg>` is the package `id` in
[release_packages.json](../../../.github/release_packages.json).

The scheduled [tag_releases.yml](../../../.github/workflows/tag_releases.yml)
workflow runs `python3 .github/scripts/release_notes.py tag --pending` every 30
minutes. For each package whose newest `## X.Y.Z` heading in `CHANGELOG.md` has
no tag yet, the script queries the npm registry. Once npm serves version `X.Y.Z`,
the workflow creates `npm/<pkg>/vX.Y.Z` on the commit that added that heading
and pushes the tag.

To tag a release right away, dispatch
[tag_releases.yml](../../../.github/workflows/tag_releases.yml) from the Actions
tab (pass `dry_run: true` to inspect pending tags first). You can also run
[release_notes.py](../../../.github/scripts/release_notes.py) locally:

```sh
python3 .github/scripts/release_notes.py tag --package <pkg> --version X.Y.Z
```

Until the tag exists, `release_notes.py context` refuses to build a context
bundle for the next release and exits with code 6. This guard prevents the next
release from re-including commits that were already written into the untagged
`## X.Y.Z` section. Wait for the scheduled tagging run (or push the tag once
npm serves the version), or resolve an unpublished release before starting the
next one.

---

## What is the `publish:package` yarn script doing?

A2UI web packages depend on each other via `workspace:*` links during development. When `publish_npm.mjs` invokes a package's `publish:package` target, the following preparation steps occur:

1. **Build & Metadata Transformation**: `prepare-publish.mjs` copies build output into `dist/`, replaces internal `workspace:` protocols with absolute semantic version ranges (e.g., `^0.10.3`), and strips development scripts/dependencies.
2. **Boundary Isolation**: Because the root workspace config excludes `dist/` (`!**/dist`), an empty `yarn.lock` is initialized inside `dist/` to establish it as an independent package boundary.
3. **Clean Upload**: `yarn npm publish --access public` executes strictly inside `dist/`, ensuring only clean production assets are uploaded.

---

## What are valid values for the `--package` argument?

The `increment_version.mjs`, `publish_npm.mjs` and `upload_manifest.mjs` scripts
work with all publishable web packages in the `typescript` directory of the monorepo:

- `web_core`
- `agent`
- `sandbox`
- `catalog-foundation`
- `catalog-mcp`
- `catalog-vegachart`
- `markdown-it`
- `angular`
- `lit`
- `react`

The scripts also support the full package names, e.g. `@a2ui/web_core`, but the
`@a2ui/` prefix is not required.

---

## Troubleshooting

- **Dirty Working Tree Warnings**: If build artifacts or temporary files
  persist, `yarn clean:all` can be run from the monorepo root before trying again.
