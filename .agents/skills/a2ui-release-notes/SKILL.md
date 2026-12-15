---
name: a2ui-release-notes
description: >-
  Generates, audits, and writes per-package CHANGELOG.md sections at release
  time from net git diffs and static API diffs using a Generator, deterministic
  check-notes gate, and fresh-context Critic loop before opening a release pull
  request. Use when preparing a release, drafting release notes, computing
  SemVer bumps, or opening a release PR for any published A2UI package.
metadata:
  internal: true
---

# Generating A2UI release notes

This skill prepares release pull requests for the packages registered in
[.github/release_packages.json](../../../.github/release_packages.json). It
replaces manual changelog edits with a grounded release-time pipeline:

1. Build deterministic range context (`release_notes.py context`) and a static
   public API diff (`api_surface.py`).
2. Run a Generator pass to produce risk-ordered bullets and a SemVer bump
   recommendation.
3. Run the deterministic check (`release_notes.py check-notes`) to verify static
   API diff completeness (Gate 1) and SemVer consistency (Gate 3).
4. Run a fresh-context Critic pass to audit net-diff grounding (Gate 2),
   migration actionability (Gate 4), and noise exclusion (Gate 5).
5. Retry up to 2 times (3 attempts total). Then write the section with
   `release_notes.py write-section`, update version files where required, check
   with `release_notes.py verify-release`, and open the release pull request
   (or fall back to a draft PR after 3 attempts).

Store intermediate JSON artifacts outside the repository via `mktemp -d` so
`git status` stays clean across worktrees and packages without modifying
`.gitignore`. Remove the temporary directory after Step 9 creates the PR.

The bash snippets in each step are templates that the assistant adapts and executes
for the active branch and package using explicit variable assignments.

## Step 1: Check prerequisites and sync git state

Run all commands from the repository root. You need Python 3.11+, `git`, `node`,
`yarn` (for Prettier formatting and TypeScript builds), and the GitHub CLI
(`gh`) authenticated against `a2ui-project/a2ui`.

Fetch `main` and all tags before starting. Anchor resolution and
`verify-release` read tags from the local checkout, so missing tags cause stale
ranges or false failures:

```bash
REMOTE=$(git remote -v | awk '/a2ui-project\/a2ui(\.git)?\/? \(fetch\)/ {print $1; exit}')
git fetch "${REMOTE}" main --tags
```

Create a clean branch off `${REMOTE}/main` for the release pull request (choosing
a `<scope>` and `<date>` for this release) and a temporary directory for
intermediate files:

```bash
git checkout -b "release/<scope>-<date>" "${REMOTE}/main"
WORK_DIR=$(mktemp -d)
```

## Step 2: Select packages and sort in topological order

Query [.github/scripts/release_notes.py](../../../.github/scripts/release_notes.py)
and [.github/release_packages.json](../../../.github/release_packages.json)
directly so the target list, `internal_deps` topological order, `pre_1_0_feature_bump`,
and `breaking_prefix` never drift from the manifest:

```bash
python3 -c '
import sys
sys.path.insert(0, ".github/scripts")
import release_notes as rn
for s in rn.topological_order(rn.load_manifest(rn.MANIFEST_PATH)):
    print(f"{s.ecosystem}\t{s.id}\tdeps={list(s.internal_deps)}\tbump={s.pre_1_0_feature_bump}\tchangelog={s.changelog}")
'
```

Process the selected packages in that dependency-first order. When co-releasing
an upstream dependency and downstream dependents in one pull request, finish
Step 8 (`write-section`) for each upstream package first. Then run Step 3 for
each dependent with `--dep-changelog <dep_id>=<path>`. That populates
`internal_dep_notes` from the newly written upstream section before it is
committed or tagged.

## Step 3: Build context and static API diff

For each selected package, bind `PKG_ID` to its manifest `id` (for example
`PKG_ID=a2ui-core`) and bind `CHANGELOG_PATH` to its `changelog` path, then
generate `context.json` from
[release_notes.py](../../../.github/scripts/release_notes.py):

```bash
PKG_ID="<manifest-package-id>"
CHANGELOG_PATH=$(python3 -c '
import sys
sys.path.insert(0, ".github/scripts")
import release_notes as rn
print(rn.find_package(rn.load_manifest(rn.MANIFEST_PATH), sys.argv[1]).changelog)
' "${PKG_ID}")

python3 .github/scripts/release_notes.py context \
  --package "${PKG_ID}" \
  --until HEAD \
  --format json \
  > "${WORK_DIR}/${PKG_ID}.context.json"
```

Pass these optional flags when applicable:

1. Repeat `--dep-changelog <dep_id>=<path>` for every upstream package in
   `internal_deps` that was drafted earlier in this same release branch (point
   `<path>` to its updated `CHANGELOG.md`).
2. Pass `--carry-unreleased` if the package's `CHANGELOG.md` still contains an
   existing `## Unreleased` section whose items must be reviewed and folded into
   this release.

Check the exit status before continuing:

| Exit code | Meaning                                                    | Action                                                                                                                                                                                                                                                                      |
| :-------- | :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`       | Context built                                              | Continue to `api_surface.py`.                                                                                                                                                                                                                                               |
| `6`       | Newest `## X.Y.Z` heading in `CHANGELOG.md` has no git tag | Stop for this package and inform the maintainer. Do not override with `--since` unless the maintainer confirms the prior release was abandoned; normally run `release_notes.py tag --package <id> --version <ver>` after publication or wait for the scheduled tagging run. |
| `2`       | No release tag and no `bootstrap_since` in the manifest    | Ask the maintainer for the starting commit and re-run with `--since <commit>`.                                                                                                                                                                                              |

Read `since` and `until` from `context.json`, then run
[api_surface.py](../../../.github/scripts/api_surface.py) over the exact same
range:

```bash
SINCE=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["since"])' "${WORK_DIR}/${PKG_ID}.context.json")
UNTIL=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["until"])' "${WORK_DIR}/${PKG_ID}.context.json")
python3 .github/scripts/api_surface.py \
  --package "${PKG_ID}" \
  --since "${SINCE}" \
  --until "${UNTIL}" \
  --format json \
  > "${WORK_DIR}/${PKG_ID}.api_surface.json"
```

Inspect two metadata fields before drafting:

1. If `diff_truncated` is `true` in `context.json`, review the relevant files
   listed in `omitted_files` (prioritizing public exports and any files in
   `public_files_changed_approx`) by running
   `git diff "${SINCE}..${UNTIL}" -- <path>`. Record every inspected path in
   `sources_read` during Step 4 so the Critic can verify them.
2. If `body_fetch_errors` is greater than `0`, some PR descriptions fell back
   to squash commit messages. Treat `net_diff` and `api_surface.json` as the
   authoritative source of truth.

## Step 4: Generator pass

Read these inputs for the current package:

1. `${WORK_DIR}/${PKG_ID}.context.json`
2. `${WORK_DIR}/${PKG_ID}.api_surface.json`
3. The last 2 released sections of `${CHANGELOG_PATH}` (for local phrasing,
   symbol naming, and protocol tags such as `(v0_9)` or `(v1_0)`).
4. On retries (attempts 2 and 3), the previous `gen.json` along with all
   `hard_violations` and `quality_suggestions` from Step 5 or Step 6.

Write bullets-only JSON to `${WORK_DIR}/${PKG_ID}.gen.json`:

```json
{
  "recommended_bump": "MAJOR | MINOR | PATCH | NONE",
  "bump_rationale": "1-2 sentences explaining the bump from the highest-impact change and current version.",
  "bullets": [
    "- **BREAKING CHANGE**: `SurfaceModel.catalog` removed in favor of `SurfaceModel.defaultCatalog`. Migration: `surface.catalog` -> `surface.defaultCatalog`. ([#4078](https://github.com/a2ui-project/a2ui/pull/4078))"
  ],
  "sources_read": [],
  "human_review_flags": []
}
```

Follow these drafting rules:

1. Emit bullets only. Never include `## X.Y.Z` headings, `## Unreleased`,
   subsection headings (`### Added`), or `<!-- release-notes: ... -->` comments.
   `release_notes.py write-section` owns headings and range comments.
2. Use A2UI's flat risk-ordered bullet layout. Put all breaking changes first,
   then non-breaking additions, then behavioral changes, then bug fixes.
3. Match the package's exact `breaking_prefix` from
   [.github/release_packages.json](../../../.github/release_packages.json):
   `**BREAKING CHANGE**: ` for Python, TypeScript, and Swift, and `Breaking: `
   for Dart (`dart-a2ui_core`, `dart-a2ui_agent`, `dart-a2ui_flutter`,
   `a2ui_cli`). `check-notes` checks for this exact substring.
4. Cover every static API symbol when `api_surface.json` has `status: "ok"`.
   Name every `removed`, `changed`, and `added` symbol as a distinct identifier
   token in `bullets`. Prefix every `removed` symbol and every `breaking: true`
   change with `breaking_prefix`, and list every `breaking: "unknown"` symbol in
   `human_review_flags`.
5. Handle degraded API diff mode. When `api_surface.json` has
   `status: "unavailable"` (Dart, Swift, or a TypeScript `anchor_build_failed`
   fallback), inspect `net_diff` and `public_files_changed_approx` carefully for
   breaking changes and include `no_static_api_diff` in `human_review_flags`.
6. Account for active breaking commit hints. When a commit has
   `breaking_hint: true` and `net_zero: false`, document it with
   `breaking_prefix`. If it is not actually breaking, add its `#<pr>` (or
   12-character `<sha>`) and reason to `human_review_flags`.
7. Make breaking bullets actionable. Name exact public symbols and include a
   concise `Before -> After` migration hint. If the right migration path is
   ambiguous from the diff, add an explicit entry to `human_review_flags`.
8. Write symptom-first, consumer-focused prose. State what changed for callers
   or what user-visible bug was fixed rather than narrating internal helpers.
   Coalesce multiple commits touching the same feature into one net-change
   bullet carrying every relevant PR link
   (`[#<number>](https://github.com/a2ui-project/a2ui/pull/<number>)`).
9. Ground every bullet in net changes and exclude noise. Ignore `net_zero: true`
   reverted commits, as well as test-only, CI, lint, formatting, docs-only,
   sample, and no-op refactor changes. Include an `internal_dep_notes` entry
   only when the upstream change affects consumers of this package, such as
   re-exported types or raised version constraints.
10. Fold `carried_unreleased` when present. If `--carry-unreleased` returned
    legacy items in `context.json`, merge any still-valid net changes into
    `bullets` without duplicating entries already covered by `net_diff`.
11. Apply version-aware SemVer bump rules matching `check-notes` Gate 3:

    | Current version | Condition                                                      | `recommended_bump`                                                      |
    | :-------------- | :------------------------------------------------------------- | :---------------------------------------------------------------------- |
    | Any             | `bullets` is empty                                             | `NONE`                                                                  |
    | `< 1.0.0`       | Breaking change present                                        | `MINOR` (never `MAJOR`)                                                 |
    | `< 1.0.0`       | Non-breaking addition (`api_surface.added` or addition bullet) | `pre_1_0_feature_bump` (`MINOR` for Python, `PATCH` for npm/Dart/Swift) |
    | `< 1.0.0`       | Fixes only                                                     | `PATCH`                                                                 |
    | `>= 1.0.0`      | Breaking change present                                        | `MAJOR`                                                                 |
    | `>= 1.0.0`      | Non-breaking addition or deprecation                           | `MINOR`                                                                 |
    | `>= 1.0.0`      | Fixes only                                                     | `PATCH`                                                                 |

    Note that `check-notes` recognizes addition bullets by leading verbs `Add`,
    `Adds`, `Introduce`, `Introduces`, `Support`, `Supports`, `Expose`,
    `Exposes`, or `New`. Start feature bullets with `Add` or `Support`, and
    start fix bullets with `Fix` or the affected symbol so fix-only releases
    stay `PATCH`.

12. Record every path inspected from `omitted_files` in `sources_read`.

### Skipping packages with no consumer-facing changes (`NoRelease`)

If `bullets` is empty and `recommended_bump` is `"NONE"`, still run Step 5
(`check-notes`) to verify no static API changes or active breaking hints were
missed. When `check-notes` passes with `recommended_bump: "NONE"`, mark the
package as `NoRelease`, leave `${CHANGELOG_PATH}` and version files untouched,
and move to the next package.

## Step 5: Deterministic gate (`check-notes`)

Run `release_notes.py check-notes` before launching the Critic. It enforces
Gate 1 (`api_diff_completeness`) and Gate 3 (`semver_consistency`) in Python:

```bash
python3 .github/scripts/release_notes.py check-notes \
  --api "${WORK_DIR}/${PKG_ID}.api_surface.json" \
  --notes "${WORK_DIR}/${PKG_ID}.gen.json" \
  --context "${WORK_DIR}/${PKG_ID}.context.json" \
  > "${WORK_DIR}/${PKG_ID}.check.json"
```

Interpret the exit code:

1. Exit `0` (`verdict: "PASS"`): proceed to Step 6 (Critic pass).
2. Exit `7` (`verdict: "FAIL"`): read `hard_violations` from
   `${WORK_DIR}/${PKG_ID}.check.json` and follow Step 7 (retry or fall back to
   a draft PR after 3 attempts). Do not invoke the Critic until `check-notes`
   passes (or attempt 3 exhausts retries).

## Step 6: Critic pass (fresh context)

Start a fresh context (such as a newly spawned subagent with no shared
generation history) to audit the draft independently. Provide the Critic only:

1. `${WORK_DIR}/${PKG_ID}.context.json`
2. `${WORK_DIR}/${PKG_ID}.api_surface.json`
3. `${WORK_DIR}/${PKG_ID}.gen.json`
4. The `git diff "${SINCE}..${UNTIL}" -- <path>` output for each path listed in
   `gen.json.sources_read` (when `diff_truncated` is `true`).

The Critic audits the three semantic gates:

1. Gate 2 (`net_diff_grounding`): every bullet traces directly to `net_diff`,
   `sources_read`, or `internal_dep_notes`, and cites commits whose `files`
   intersect the described hunks. Fail on any `net_zero: true` reverted commit,
   unsupported behavior, cross-package bleed, or uninspected `omitted_files`
   path absent from `sources_read`.
2. Gate 4 (`migration_actionability`): every breaking bullet names exact public
   symbols and includes a concise `Before -> After` hint. When migration needs
   maintainer input, require an explicit `human_review_flags` entry instead.
3. Gate 5 (`noise_exclusion`): zero bullets describe test-only, CI, lint,
   formatting, sample/explorer, or no-op internal refactors.

Require the Critic to emit JSON matching this schema (save to
`${WORK_DIR}/${PKG_ID}.critic.json`):

```json
{
  "verdict": "PASS | FAIL",
  "hard_violations": [
    {
      "rule": "net_diff_grounding | migration_actionability | noise_exclusion",
      "issue": "Specific defect with bullet reference.",
      "fix": "Concrete edit required to resolve the violation."
    }
  ],
  "quality_suggestions": [
    {
      "rule": "coalescing | wording",
      "issue": "Optional clarity improvement.",
      "fix": "Suggested rewrite."
    }
  ],
  "suggested_human_flags": []
}
```

Set `verdict` to `"FAIL"` if and only if `hard_violations` is non-empty.
Non-blocking `quality_suggestions` do not fail the gate on their own. Merge any
`suggested_human_flags` into the package's `human_review_flags` list for the
release PR description.

## Step 7: Retry loop and draft fallback

Allow at most 2 retries per package (3 total attempts):

1. On `check-notes` exit `7` or Critic `verdict: "FAIL"` during attempt 1 or 2,
   return to Step 4 with `hard_violations` (and any `quality_suggestions`) as
   corrective feedback.
2. If attempt 3 still returns `FAIL` from either `check-notes` or the Critic,
   stop retrying and mark the package as `draft_fallback`. Write the best draft
   section in Step 8, then open the release PR as a **draft** in Step 9. Paste
   all remaining `hard_violations` and `human_review_flags` at the top of the PR
   description for maintainer resolution. Never loop past 3 attempts or block a
   release indefinitely on Critic disagreement.

## Step 8: Write section, format, bump version, and verify

Compute `TARGET_VERSION` from `context.json.current_version` and
`gen.json.recommended_bump` (a brand-new `0.0.0` package with a `MINOR` bump
becomes `0.1.0`):

```bash
TARGET_VERSION="<computed-target-version>"
```

Check whether `${CHANGELOG_PATH}` still has a non-empty `## Unreleased` block
(even if you already folded `carried_unreleased` into `gen.json.bullets`).
`release_notes.py write-section` raises `EXIT_USAGE` whenever `## Unreleased` is
non-empty and `--carry-unreleased` is omitted, so pass `--carry-unreleased` when
needed:

```bash
CARRY_FLAG=""
if python3 -c '
import sys
sys.path.insert(0, ".github/scripts")
import release_notes as rn
print("1" if rn.read_unreleased(open(sys.argv[1], encoding="utf-8").read()) else "")
' "${CHANGELOG_PATH}" | grep -q 1; then
  CARRY_FLAG="--carry-unreleased"
fi

python3 .github/scripts/release_notes.py write-section \
  --package "${PKG_ID}" \
  --version "${TARGET_VERSION}" \
  --since "${SINCE}" \
  --until "${UNTIL}" \
  --bullets-file "${WORK_DIR}/${PKG_ID}.gen.json" \
  ${CARRY_FLAG}
```

If `--carry-unreleased` carried an old block, review it and delete any
duplicated items along with the
`<!-- carried from the Unreleased section; review and merge -->` marker before
verifying the release.

Format the updated changelog with Prettier:

```bash
yarn prettier --write "${CHANGELOG_PATH}"
```

Update version files where the package keeps checked-in versions:

1. TypeScript (`npm`): run
   `./typescript/scripts/increment_version.mjs "${PKG_ID}" "${TARGET_VERSION}"`
   (see [docs/contributing/release/npm.md](../../../docs/contributing/release/npm.md)).
2. Dart (`pub`): set `version:` in `pubspec.yaml` to `${TARGET_VERSION}` and
   raise the `a2ui_core` constraint if needed. For `a2ui_cli`, also update
   `_defaultPackageVersion` in `dart/a2ui_cli/lib/src/cli.dart` and the expected
   version in `dart/a2ui_cli/test/cli_test.dart` (see
   [references/dart_pub_dev.md](references/dart_pub_dev.md) and
   [docs/contributing/release/release.md](../../../docs/contributing/release/release.md#pubdev-publishing-steps)).
3. Python (`python`): versions come from git tags via `hatch-vcs`; do not edit
   version files by hand. Only widen dependency pins and `fallback-version` in
   `pyproject.toml` if a bump exceeds a downstream pin (see
   [a2ui-release-python](../a2ui-release-python/SKILL.md), which runs in
   release-PR-first order).
4. Swift (`swiftpm`): versions come from `v<X.Y.Z>+swift` git tags; no version
   file edit is needed (see
   [docs/contributing/release/release.md](../../../docs/contributing/release/release.md#swift-package-manager)).

Check the written changelog before moving on:

```bash
python3 .github/scripts/release_notes.py verify-release \
  --package "${PKG_ID}" \
  --version "${TARGET_VERSION}"
```

Fix any errors or warnings reported by `verify-release`. When co-releasing
multiple packages in topological order, return to Step 3 for the next package
and pass `--dep-changelog "${PKG_ID}=${CHANGELOG_PATH}"`.

## Step 9: Open the release pull request

Review `git status` and `git diff` to check that only intended `CHANGELOG.md`
and version-bump files changed, commit the release changes on the release
branch, and write the PR description to `PR_BODY_FILE="${WORK_DIR}/pr_body.md"`
using a conventional release title (`release(<scope>): <summary>`):

```bash
PR_BODY_FILE="${WORK_DIR}/pr_body.md"

# Ready PR (all packages passed check-notes and Critic):
gh pr create --repo a2ui-project/a2ui --base main \
  --title "release(<scope>): <summary>" \
  --body-file "${PR_BODY_FILE}"

# Draft PR (fall back to a draft PR after 3 attempts if any package still fails):
gh pr create --repo a2ui-project/a2ui --base main --draft \
  --title "release(<scope>): <summary>" \
  --body-file "${PR_BODY_FILE}"

rm -rf "${WORK_DIR}"
```

Include in `${PR_BODY_FILE}`:

1. A summary table listing each released package, its previous version, target
   version, bump level, and bump rationale (plus any packages skipped as
   `NoRelease`).
2. All `human_review_flags` collected across packages (such as
   `no_static_api_diff`, uncertain `breaking: "unknown"` symbols, or explained
   `breaking_hint` overrides).
3. For any `draft_fallback` package, a top section pasting every unresolved
   `hard_violations` entry and `human_review_flags` item for maintainer review.

Merging the release pull request does not publish packages automatically. After
merge, publish using the corresponding release guide:
[docs/contributing/release/release.md](../../../docs/contributing/release/release.md),
[docs/contributing/release/npm.md](../../../docs/contributing/release/npm.md), or
[a2ui-release-python](../a2ui-release-python/SKILL.md).

## Rules

1. Keep this workflow independent of any specific assistant vendor, model name,
   or host-only tool.
2. Never edit `CHANGELOG.md` headings or range comments by hand; always use
   `release_notes.py write-section`.
3. Never push git tags or publish packages from this skill.
4. Never bump a pre-1.0 package to `1.0.0` unless the maintainer explicitly
   requests a `1.0.0` release.
5. Never suppress exit `6` (`EXIT_UNTAGGED`) without explicit maintainer
   approval.
