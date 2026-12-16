# Subskill: Dart language version, analysis, formatting and verification

## Activation criteria

Activate this subskill when:

1. Writing, refactoring or reviewing Dart code in any package of this repository: under `dart/`, `samples/` or `tools/internal/triage/`.
2. About to report that a line of Dart is invalid syntax or does not compile.
3. Changing `environment: sdk:` in a `pubspec.yaml`.

---

## Language version

The lower bound of `environment: sdk:` in a package's `pubspec.yaml` is the Dart language version of that package. Every language feature released up to that version is valid in the package. Every later feature is a compile error, whatever SDK is installed.

Every Dart package under `dart/` and `samples/` requires `>=3.13.0`, and so does the workspace in the root [`pubspec.yaml`](../../../../../pubspec.yaml). The triage packages under `tools/internal/triage/pkgs/` require `>=3.10.0`. The bound rises over time, so read the `pubspec.yaml` of the package you are changing instead of relying on this number.

Features that assistants often misjudge, with the version that added each:

1. 3.0: records, patterns (`if (json case {'id': final String id})`, switch expressions, destructuring), and the class modifiers `sealed`, `final`, `base`, `interface` and `mixin class`.
2. 3.3: extension types.
3. 3.6: digit separators, such as `1_000_000`.
4. 3.7: wildcard variables. A parameter or local named `_` declares nothing, so several parameters of one function can each be named `_`.
5. 3.8: null-aware elements. `{'key': ?value}` and `[?item]` leave the entry out when the value is null.
6. 3.10: dot shorthands. Where the context type is known, `.center` stands for `Alignment.center` and `.new(...)` for a constructor call.
7. 3.12: private named parameters, such as `A({required this._x})`.
8. 3.13: primary constructors, such as `class Point(final int x, final int y);`.

The full list is in Dart's [language evolution](https://dart.dev/resources/language/evolution) page.

When you write code:

1. Use the features the package's language version allows, as the code around yours does. Do not rewrite valid code into an older form. Some lints ask for the newer form: `use_null_aware_elements`, from the `package:lints/recommended.yaml` set that the root `analysis_options.yaml` includes, flags `if (value != null) 'key': value` and asks for `'key': ?value`.
2. Do not use a feature newer than the package's language version, even when your SDK supports it.
3. Raising the lower bound of `environment: sdk:` drops users of older SDKs, so do it in a pull request of its own and give the reason in the description. [`scripts/fix_format.sh`](../../../../../scripts/fix_format.sh) formats the Dart code under `dart/` and `samples/` with one `--language-version`, so these packages share one bound. Change the bound in all of their `pubspec.yaml` files, the root one included, and the `--language-version` in that script, in the same pull request. Search the repository for the old bound to find the remaining places, such as the `pubspec.yaml` content that some workflows under `.github/workflows/` generate.

When you review code, or before you say that a line does not compile:

1. Find the language version that the feature needs. Your training data may predate the feature, so check the [language evolution](https://dart.dev/resources/language/evolution) page instead of relying on memory.
2. Compare it with the lower bound of `environment: sdk:` in the `pubspec.yaml` of the package that holds the file.
3. If you can run commands, run `flutter analyze` in the package. When the feature is newer than the package allows, the error names the version that the feature needs.

Report a syntax error only when the feature is newer than the package's language version or the analyzer reports one.

## Analysis

The root [`analysis_options.yaml`](../../../../../analysis_options.yaml) applies to every package. A package's own `analysis_options.yaml`, where there is one, includes the root file and adjusts it: `dart/a2ui_agent` excludes its generated parser, and `dart/a2ui_cli` turns off `lines_longer_than_80_chars`. The settings that most often fail a change:

1. `strict-casts`, `strict-inference` and `strict-raw-types`: a value read from JSON is `Object?` or `dynamic`, so cast it or match it with a pattern before using it as a narrower type.
2. `lines_longer_than_80_chars`.
3. `specify_nonobvious_local_variable_types` and `omit_obvious_local_variable_types`: write the type of a local variable when its initializer does not make the type obvious, and leave it off when it does. A literal, such as `3` or `<int>[]`, a constructor call with type arguments, such as `List<int>.of(xs)`, and a local variable or parameter make the type obvious. A getter or method call, such as `map.entries` or `xs.first`, does not, and neither does `List.of(xs)`. The variable of a `for (... in ...)` loop follows the same rule, with the iterable in place of the initializer.
4. `prefer_relative_imports` for imports within a package's `lib/`.
5. `comment_references`: a name in `[brackets]` in a doc comment must resolve.
6. `unawaited_futures`: await a future, or pass it to `unawaited`.

## Formatting

`dart format` picks its style from the language version, so Dart code copied from a project on an older language version can be laid out differently from what this repository expects. Format with the tool instead of by hand: run `dart format .` in the package, or `./scripts/fix_format.sh` at the repository root. The [presubmit lint workflow](../../../../../.github/workflows/presubmit-lint.yml) runs `./scripts/fix_format.sh --check` on every pull request.

## Verification

Run these in the directory of each package you changed, as the [Flutter packages workflow](../../../../../.github/workflows/flutter_packages_test.yml) does:

```bash
dart pub get
dart format --output=none --set-exit-if-changed .
flutter analyze --fatal-infos
flutter test --test-randomize-ordering-seed=random
```

`--fatal-infos` fails on lints too, so a change that leaves any analyzer info fails CI.

In `dart/a2ui_agent`, CI also runs `dart run tool/generate_express_parser.dart --check`, which fails when the generated Express parser is out of date with the grammar. After editing the grammar, run the tool without `--check` and commit its output.

The `e2e_test` packages are `dart/a2ui_agent/e2e_test`, `dart/a2ui_flutter/e2e_test`, `dart/a2ui_flutter/e2e_test_v0_9` and `samples/client/flutter/restaurant_finder/e2e_test`. Their tests call a live Gemini model and fail without `GEMINI_API_KEY`, so in these packages the workflow runs only the first three commands, and the tests run nightly in the [e2e test workflow](../../../../../.github/workflows/e2e_test.yml). To run them yourself, set `GEMINI_API_KEY` and run [`./scripts/e2e_test.sh`](../../../../../scripts/e2e_test.sh).
