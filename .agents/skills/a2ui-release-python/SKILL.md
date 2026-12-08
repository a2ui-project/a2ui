---
name: a2ui-release-python
description: >-
  Releases the Python SDKs (a2ui-core, a2ui-agent-sdk, a2ui-a2a, a2ui-adk,
  a2ui-agent-experimental) to PyPI by preparing and merging the release pull
  request first, running preflight checks, dispatching the release workflow as a
  dry run, confirming with the maintainer, and publishing. Use when asked to
  cut, publish, or release a Python SDK version.
metadata:
  internal: true
---

# Releasing the A2UI Python SDKs

This skill turns a request such as _"release a2ui-core patch"_ or _"release the
Python SDKs"_ into the full release sequence.

Releases follow release-PR-first order. First, a release pull request updates
each released package's `CHANGELOG.md` (adding its new `## X.Y.Z` section) and
any required dependency pins, and merges to `main`. Then the
[Release Python SDKs](../../../.github/workflows/release-pypi.yml) workflow
reads the target versions and release notes from those merged `## X.Y.Z`
sections, verifies the changelogs, builds and stages distributions, pushes tags,
and triggers publishing.

Background for anything not covered here:
[docs/contributing/release/release.md](../../../docs/contributing/release/release.md).

> [!CAUTION]
> **Publishing to PyPI is irreversible.** A version can be yanked but never
> reused or deleted. Step 5 is a mandatory stop. Never dispatch a run with
> `dry_run: false` without an explicit go-ahead from the maintainer in the
> current conversation.

### What runs where

**The workflow performs the publish. Nothing local does.** Building, tagging,
pushing tags, staging in the Artifact Registry, and triggering the Exit Gate all
happen inside `release-pypi.yml`, and only there. The Exit Gate authenticates by
matching the OIDC claim `.../release-pypi.yml@refs/heads/main`, so a local
upload has no credentials to use.

| Run locally (release PR and preview)                               | Run by the workflow                               |
| :----------------------------------------------------------------- | :------------------------------------------------ |
| `release_notes.py context` and `release_notes.py write-section`    | `release_version.py plan` (authoritative)         |
| `release_version.py plan` and `release_version.py check` (preview) | `release_version.py check`                        |
| `release_notes.py verify-release` (preview)                        | `release_notes.py verify-release`                 |
| `gh pr create`, `gh workflow run`, `gh run view`                   | `release_artifacts.py`, `confirm_pypi.py`         |
|                                                                    | `uv build`, `twine upload`, `git tag`, `git push` |

The local preview calls (`current`, `next`, `tag`, `plan`, `check`, and
`verify-release`) answer two questions before spending a CI run: which versions
the merged changelogs declare, and whether preflight will pass.

> [!IMPORTANT]
> A local `plan` is a **prediction**, not the release. It reads tags and
> changelogs from the local checkout, so it is only as current as the last
> fetch. Step 2 and Step 3 fetch `${REMOTE} main --tags` first. The plan the
> workflow computes on `main` is the one that counts, and Step 4 reads it back
> out of the run before anyone approves it.

Never run `git tag`, `git push --tags`, `uv build`, or `twine` by hand to
perform a release. If the workflow cannot do it, fix the workflow.

## Step 1: Check environment prerequisites

Check that your local environment meets these prerequisites before proceeding.
The preflight check in Step 3 (`release_version.py check`) also validates these
automatically and stops with an `Action needed:` message for each one that
fails. They are skipped in GitHub Actions, where they do not apply.

1. **An a2ui checkout.** Run from your clone of `a2ui-project/a2ui`. The script
   finds the repository root itself, so a subdirectory works (it warns), but the
   commands below use paths relative to the root.
2. **Python 3.11+.** The script reads `pyproject.toml` with the standard library
   `tomllib`. If your system `python3` is older, run it through the project
   toolchain instead: `uv run python .github/scripts/release_version.py ...`.
3. **GitHub CLI (`gh`)**, installed, authenticated with `github.com`, and with
   write access to `a2ui-project/a2ui`. It opens release pull requests and
   dispatches and watches the workflow.
4. **Git identity.** `git config user.name` and `git config user.email` must be
   set so release pull request commits pass CLA verification.
5. **A remote that points at `a2ui-project/a2ui`.** It may be called `origin` in
   a direct clone or `upstream` beside a fork; the script finds it by URL. The
   commands below call it `${REMOTE}`:

   ```bash
   REMOTE=$(git remote -v | awk '/a2ui-project\/a2ui(\.git)?\/? \(fetch\)/ {print $1; exit}')
   ```

---

## Step 2: Prepare and merge the release pull request

If a release pull request with the new `## X.Y.Z` changelog sections is already
merged on `main`, skip directly to Step 3.

Fetch first so local tags and `main` are current, then start a release branch
from `${REMOTE}/main` before drafting context so `--until` resolves to a commit
on `main`:

```bash
git fetch "${REMOTE}" main --tags
git checkout -B release-python-changelogs "${REMOTE}/main"
```

Inspect pending changes for each candidate Python package (`a2ui-core`,
`a2ui-agent-sdk`, `a2ui-a2a`, `a2ui-adk`, `a2ui-agent-experimental`, listed in
dependency order):

```bash
for package in a2ui-core a2ui-agent-sdk a2ui-a2a a2ui-adk a2ui-agent-experimental; do
  echo "== ${package}"
  python3 .github/scripts/release_notes.py context \
    --package "${package}" --until "${REMOTE}/main" --carry-unreleased
done
```

For each package, inspect `current_version`, `diff_stat`, `commits`,
`internal_dep_notes`, and `carried_unreleased` in the JSON output:

1. **Choose the packages.** Select only packages with consumer-facing changes
   since their latest tag (or a dependency constraint update required by an
   upstream release). A plural request such as _"release the Python SDKs"_ does
   not mean `all`. If no package has releasable changes, stop and report that.
2. **Choose each package's version.** Fixes only take a patch bump; new
   non-breaking features take a minor bump; breaking changes take a minor bump
   below `1.0.0` and a major bump from `1.0.0` onward. Because each package's
   target version lives in its own `## X.Y.Z` heading, a single release run can
   publish packages with different bump levels (for example, a patch for
   `a2ui-core` and a minor for `a2ui-agent-sdk`).
3. **Draft the release notes and write the section.**
   On the release branch created from `${REMOTE}/main`, for each selected package
   (in dependency order: `a2ui-core`, `a2ui-agent-sdk`, `a2ui-a2a`, `a2ui-adk`,
   `a2ui-agent-experimental`), use [`a2ui-release-notes`](../a2ui-release-notes/SKILL.md)
   to generate `context.json`, `api_surface.json`, and `gen.json`, validate with
   `check-notes`, and write the undated `## X.Y.Z` section with `write-section`
   (or pass a curated Markdown bullets file directly to `write-section` when
   skipping the full skill loop):

   ```bash
   python3 .github/scripts/release_notes.py write-section \
     --package "${package}" \
     --version "${VERSION}" \
     --since "${SINCE}" \
     --until "${UNTIL}" \
     --bullets-file "/tmp/${package}-bullets.md" \
     --carry-unreleased
   ```

   Use `since` and `until` from the `context` JSON output. `write-section`
   removes `## Unreleased`, writes the `## ${VERSION}` heading and range
   comment, and carries any prior `## Unreleased` lines under a review marker.
   If `<!-- carried from the Unreleased section; review and merge -->` appears,
   fold those entries into the bullet list and delete the marker comment so
   `verify-release` reports no warnings. Remove the temporary bullets file when
   done and format the updated `CHANGELOG.md` files with Prettier.

4. **Update dependency pins if needed.** A minor or major bump to an upstream
   package may fall outside a dependent's `pyproject.toml` pin:
   - `a2ui-agent-sdk` pins `a2ui-core` in
     [a2ui_agent/pyproject.toml](../../../python/a2ui_agent/pyproject.toml).
   - `a2ui-a2a`, `a2ui-adk`, and `a2ui-agent-experimental` pin `a2ui-agent-sdk`
     in their `pyproject.toml`.
   - `a2ui-agent-experimental` also pins `a2ui-core`.
   - `a2ui-adk` pins `a2ui-a2a` in its `a2a` extra.

   If a proposed version falls outside a dependent's pin, widen the pin in this
   same release pull request and update `tool.hatch.version.fallback-version` in
   the upstream package's `pyproject.toml` so tagless checkouts and shallow CI
   clones (`fetch-depth: 1`) satisfy the new constraint.

5. **Open and merge the release pull request.** Put the proposed versions and
   changelog entries to the maintainer before opening the PR. Use a
   `release(python):` PR title, for example:

   ```bash
   gh pr create --repo a2ui-project/a2ui --base main \
     --title "release(python): a2ui-core 0.8.0, a2ui-agent-sdk 0.13.0" \
     --body "Prepares the changelog sections and dependency pins for the next Python SDK release."
   ```

   Wait until the release pull request is reviewed, passes CI, and merges to
   `main`.

> [!IMPORTANT]
> **A dependent needs its dependencies on PyPI.** Releasing `a2ui-a2a`,
> `a2ui-adk`, or `a2ui-agent-experimental` on its own requires the released
> `a2ui-agent-sdk` (and, for `a2ui-adk`, `a2ui-a2a`; for
> `a2ui-agent-experimental`, `a2ui-core`) to satisfy its pins already. If it does
> not, release the dependency first, or list it in the same run. Step 3 reports
> this as "has not been released yet" or "requires ..., but the latest release
> ... is ...".
>
> **First release of a brand-new package.** A package with no tag yet starts
> from `0.0.0`, so its first release PR adds `## 0.1.0` (matching a `minor`
> bump). Before its first release, add the package name to the OSS Exit Gate
> allowlist for `a2ui/pypi` and register it as a **Pending Publisher** on
> `https://pypi.org/manage/account/publishing/` under the **Google** tab with
> email `a2ui-py@oss-exit-gate-prod.iam.gserviceaccount.com` and an empty
> subject (see `go/a2ui-release#pypi`). PyPI indexes Google Cloud Pending
> Publishers uniquely by `(email, sub)`, so **only one Pending Publisher can be
> registered at a time**. Do not release two brand-new packages in the same
> manifest: register and publish them one at a time so the first upload promotes
> its Pending Publisher to a project-scoped Trusted Publisher before registering
> the second.

---

## Step 3: Preflight locally

Sync your checkout to `${REMOTE}/main` after the release pull request merges:

```bash
git checkout main
git pull "${REMOTE}" main --tags
```

Set `PACKAGE` to the comma-separated list of packages being released (for
example `a2ui-core,a2ui-agent-sdk`, or `all`). The workflow publishes them in
dependency order (`a2ui-core`, `a2ui-agent-sdk`, `a2ui-a2a`, `a2ui-adk`,
`a2ui-agent-experimental`), whatever order they are listed in.

Preview the plan computed from the merged `## X.Y.Z` headings:

```bash
python3 .github/scripts/release_version.py plan --package "${PACKAGE}"
```

If every package in `${PACKAGE}` uses the same bump level (`patch`, `minor`, or
`major`), you can also pass `--bump "${BUMP}"` as an optional cross-check; `plan`
fails if any package's heading disagrees with that bump.

Run the preflight checks locally. They check both the local environment (git
identity, `gh` access, and sync between `python/` packages and
`${REMOTE}/main`) and the same package checks the workflow runs:

```bash
# Check heading-derived versions (comma-separated package names, or 'all'):
python3 .github/scripts/release_version.py check --package "${PACKAGE}"

# Optional: cross-check a uniform bump level across all selected packages:
python3 .github/scripts/release_version.py check --package "${PACKAGE}" --bump "${BUMP}"

# Or check a specific version directly (single package only):
python3 .github/scripts/release_version.py check --package "${PACKAGE}" --version "${VERSION}"
```

You can also run the changelog verifier directly for each package:

```bash
python3 .github/scripts/release_notes.py verify-release \
  --package "${package}" --version "${VERSION}"
```

Preflight rejects a missing or empty `## X.Y.Z` section, multiple headings newer
than the latest tag, a leftover `## Unreleased` heading, a `--bump` mismatch, a
version that already has a tag, a version outside a dependent's pin, and an
unreleased dependency that is not in the same run. If a feature or bugfix PR
merges after the release PR and adds post-range commits (or a leftover
`## Unreleased` section), fold those entries into the pending `## X.Y.Z` section,
update its `<!-- release-notes: ... -->` range `until` SHA to `${REMOTE}/main`,
remove any `## Unreleased` heading, and merge a `release(python):` PR (or a PR
with the `changelog-edit` label so `pr_lint.yml` accepts the `CHANGELOG.md` edit)
before dispatching.

---

## Step 4: Dry run

A dry run builds and stages the artifacts in the Exit Gate Artifact Registry,
removes them again, and pushes nothing.

```bash
gh workflow run release-pypi.yml --repo a2ui-project/a2ui --ref main \
  -f package="${PACKAGE}" -f dry_run=true
```

To cross-check a uniform bump level across all selected packages, add
`-f bump="${BUMP}"`. Leave `bump` omitted when releasing packages with
different bump levels.

Wait a few seconds, then find the run and watch it:

```bash
gh run list --repo a2ui-project/a2ui --workflow=release-pypi.yml --limit 1 \
  --json databaseId,status,url
gh run watch "${RUN_ID}" --repo a2ui-project/a2ui --exit-status
```

> [!TIP]
> Use the full `databaseId`. A truncated run ID returns 404.

If it fails, read the failing step's log and consult Troubleshooting below
before retrying.

When it passes, read back the plan the run computed. The dry run does not upload
the plan artifact, and step summaries are not available over the API, but the
plan step prints the JSON into the log:

```bash
gh run view "${RUN_ID}" --repo a2ui-project/a2ui --log \
  | grep -A 20 'Build the release plan'
```

Compare it against the local `plan` output from Step 3. They are computed the
same way and should agree. If they differ, a commit or tag landed in between;
stop and investigate before going further.

---

## Step 5: Confirm with the maintainer

**Stop here.** Show the maintainer:

1. The exact versions and tags from the dry run's plan.
2. The changelog entries that will become the GitHub release notes.
3. That the dry run passed.

Quote the version numbers in full, for example `a2ui-agent-sdk 0.13.0`. Do not
describe the release only as "a minor bump": the version is the irreversible
consequence, and it is the version the maintainer needs to approve.

Ask for explicit confirmation to publish, and proceed only on a clear yes.

---

## Step 6: Publish

```bash
gh workflow run release-pypi.yml --repo a2ui-project/a2ui --ref main \
  -f package="${PACKAGE}" -f dry_run=false
```

Add `-f bump="${BUMP}"` only if you want the optional uniform bump cross-check.

Watch it as in Step 4. The run verifies the merged changelogs, pushes the tags,
stages the artifacts, uploads the manifest that triggers the Exit Gate, and
creates the GitHub releases.

Three jobs run:

| Job       | What it does                                | If it fails                                                                                                                                      |
| :-------- | :------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| `build`   | Verifies changelogs, tests, builds dists    | Preflight, test, or distribution failure. See Troubleshooting.                                                                                   |
| `release` | Verifies changelogs, stages, tags, triggers | Real failure. See Troubleshooting.                                                                                                               |
| `confirm` | Polls PyPI, then links the GitHub releases  | A timeout is not a failure. The hourly [Confirm PyPI publication](../../../.github/workflows/release-verify-pypi.yml) workflow finishes the job. |

> [!IMPORTANT]
> **The run stays active for several minutes after `release` goes green, and
> that is normal.** Triggering the Exit Gate is not publishing. The Exit Gate
> works asynchronously and reports only by email, so the `confirm` job polls
> PyPI every 30 seconds for up to 20 minutes waiting for the version to appear.
>
> `gh run watch` blocks until all three jobs finish, so let it run. Do not poll
> PyPI in a loop alongside it, and do not report the release as finished or
> failed while `confirm` is still in progress.

---

## Step 7: Follow through

A release is not done when the workflow goes green.

1. **Confirm the version is live.** The waiting happened on the runner, so read
   the `confirm` job's outcome rather than starting a fresh wait:
   - **`confirm` succeeded**: the version is on PyPI and the GitHub releases
     have been updated with links. Verify once and move on:

     ```bash
     curl -s -o /dev/null -w '%{http_code}\n' "https://pypi.org/pypi/${PYPI_NAME}/${VERSION}/json"
     ```

     `200` confirms it. A `404` right after `confirm` reported success is a
     short CDN lag; wait briefly and check again.

   - **`confirm` timed out**: publishing took longer than 20 minutes. **This is
     not a failed release.** The artifacts are staged and the Exit Gate still
     has them. Do not re-run the release, and do not try to publish the version
     again, because that would burn a version number. Tell the maintainer it is
     outstanding and leave it to the hourly
     [Confirm PyPI publication](../../../.github/workflows/release-verify-pypi.yml)
     workflow, which finds the release by its pending marker and links it once
     PyPI catches up. The Exit Gate also emails
     `a2ui-core-working-group@google.com` with the outcome either way.

   - **`confirm` failed for another reason**: read the log. The publish itself
     may still have succeeded, so check PyPI before concluding anything.

2. **Report** the published versions and GitHub release links (the changelog
   pull request already merged in Step 2).

---

## Troubleshooting

**`could not find any workflows named release-pypi.yml`**: the workflow is only
dispatchable once it is on `main`. Check it has merged.

**`no '## X.Y.Z' heading newer than ...`**: the release pull request has not
merged to `main` yet (or the local checkout is behind `${REMOTE}/main`). Merge
the `release(python):` PR first and sync `main`.

**`does not match --bump ...`**: the optional `--bump` input disagrees with the
merged `## X.Y.Z` heading in `CHANGELOG.md`. Omit `bump` (or fix the heading in
a new PR if the version number itself is wrong).

**HTTP 403 from Artifact Registry**: the Exit Gate allowlists `a2ui-project/a2ui`
only. This is the expected result on a fork, and not a bug. On the real
repository it means the builder identity no longer matches; see
`go/oss-exit-gate-builders`.

**`Permission denied` or a failed OIDC exchange**: the Exit Gate matches the
workflow path and branch exactly:

```text
github_workflow:a2ui-project/a2ui/.github/workflows/release-pypi.yml@refs/heads/main
```

Renaming or moving the workflow file breaks releases until the internal config
is updated. It also cannot be triggered from a branch or a tag, only `main`.

**`... is already on PyPI`**: the version was published previously. It cannot be
republished. Work out why the tag series and PyPI disagree before retrying.

**`One or more packages are not in the project's allowlist` or `400 Non-user identities cannot create new projects` in Exit Gate logs**:
a brand-new package name must be added to the OSS Exit Gate allowlist and
registered as a Pending Publisher on
`https://pypi.org/manage/account/publishing/` before its first release. Because
PyPI allows only one Pending Publisher at a time for
`a2ui-py@oss-exit-gate-prod.iam.gserviceaccount.com`, publish brand-new packages
one at a time. See
[docs/contributing/release/release.md](../../../docs/contributing/release/release.md#releasing-a-new-package-for-the-first-time)
and `go/a2ui-release#pypi`.

**A dry run or failed staging left artifacts behind**: the cleanup step runs
even on partial failure, but if it was itself skipped, remove the staged version
by hand:

```bash
gcloud artifacts versions delete "${VERSION}" --package="${PYPI_NAME}" \
  --repository=a2ui--pypi --location=us --project=oss-exit-gate-prod --quiet
```

---

## Rules

- Never hand-edit a version in package source code. Versions come from git tags
  via `hatch-vcs`, and the workflow verifies the built artifacts against the
  version it planned from the merged `CHANGELOG.md`.
- Never push tags or run build/upload commands locally to publish. The scripts
  under `.github/scripts/` are for preparing the release PR (`context`,
  `write-section`) and local read-only previews (`current`, `next`, `tag`,
  `plan`, `check`, `verify-release`). Everything else belongs to the workflow.
- Never dispatch `dry_run: false` without the Step 5 confirmation.
- If the maintainer asks to skip the dry run, push back once: it is the only
  rehearsal before an irreversible publish. Defer if they insist.
