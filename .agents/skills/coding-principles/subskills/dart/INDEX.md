# Dart & Flutter Progressive Discovery Router

Use this router whenever a pull request or local change modifies Dart or Flutter files across `dart/`, `samples/client/flutter/`, or `pubspec.yaml`.

---

## Evaluate Dart & Flutter Subskill Triggers

Inspect the Dart and Flutter files in `git diff main --stat` and apply the rules and subskills below:

### 1. Dart & Flutter Analyzer Standards

- **Configuration**: [`analysis_options.yaml`](../../../../../analysis_options.yaml)
- **Activate if**:
  - Any `*.dart` file is added or modified under `dart/` or `samples/client/flutter/`.
  - Public package barrels (`lib/*.dart`) are modified (expose public API through package-level `lib/<package>.dart` facades and prohibit deep `src/` imports by consumers).

### 2. Documenting Dart Package API & Breaking Changes

- **Document**: [`documenting-changes.md`](documenting-changes.md)
- **Activate if**:
  - Adding, modifying, or removing public APIs or consumer-observable behavior under `dart/`.
  - Any `CHANGELOG.md` or `pubspec.yaml` under `dart/` is modified (feature PRs must not edit `CHANGELOG.md` or `version:` in `pubspec.yaml`).

### 3. Dart Language Version, Analysis, Formatting & Verification

- **Document**: [`language-version-and-verification.md`](language-version-and-verification.md)
- **Activate if**:
  - Any `*.dart` file is added, modified, or reviewed under `dart/`, `samples/`, or `tools/internal/triage/`.
  - A review is about to report that a line of Dart is invalid syntax or does not compile.
  - `environment: sdk:` in any `pubspec.yaml` is modified.
