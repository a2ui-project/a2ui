# Subskill: Documenting Dart Package API & Breaking Changes

## Activation Criteria

Activate this subskill when:

- Adding, modifying, or removing public APIs or consumer-observable behavior in `dart/a2ui_core/`, `dart/a2ui_agent/`, `dart/a2ui_flutter/`, or `dart/a2ui_cli/`.
- Editing a `CHANGELOG.md` or `pubspec.yaml` under `dart/`.

---

## Recording Changes in Feature PRs

The Dart packages under `dart/` (`a2ui_core`, `a2ui_agent`, `a2ui_flutter`, and `a2ui_cli`) are published to `pub.dev` from dedicated release pull requests. Several feature or bugfix pull requests usually land between two releases, and only a release pull request changes package versions or changelogs.

- Do not edit `CHANGELOG.md` or `version:` in `pubspec.yaml` in feature or bugfix pull requests. Release notes are generated from net diffs, API diffs, and PR descriptions at release time.
- Describe consumer-facing changes clearly in the PR title and description.
- For breaking changes, add `!` to the conventional PR title (`<type>(<scope>)!: <subject>`) and include either the `breaking-change` label or a `BREAKING CHANGE:` footer explaining migration steps.
- Leave internal constraint bounds between workspace packages untouched in feature PRs; the workspace resolves them against each package's local `version:`, which only a release changes. If a dependent package will require newly added APIs in its next release, mention that dependency in the PR description so the release raises its constraint.
