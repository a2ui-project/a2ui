# [a2ui_cli](https://pub.dev/packages/a2ui_cli) Changelog

## 0.8.0

<!-- release-notes: a2ui_cli 0.8.0 range cli-v0.7.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Breaking: Requires `a2ui_core` `^0.12.0` for compatibility with the breaking `a2ui_core` `0.12.0` release (see `dart-a2ui_core` `0.12.0` in upstream release notes). Migration: update your `a2ui_core` dependency constraint to `^0.12.0` and adapt to `a2ui_core` `0.12.0`'s breaking changes (`MessageProcessor.addCatalog` now propagates newly registered catalogs to existing protocol-compatible surfaces, and `ExpressionParser` now parses `null` as `null` instead of `''`).
- Breaking: Widen `EnumType.values` from `List<String>` to `List<Object>` and add `FunctionCallType` to the sealed `TypeDescriptor` hierarchy in `a2ui_cli`'s analyzer types. Migration: update exhaustive `switch` expressions on `TypeDescriptor` to handle `FunctionCallType`, and update callers expecting `List<String>` from `EnumType.values` to handle `List<Object>`. ([#4564](https://github.com/a2ui-project/a2ui/pull/4564), [#4565](https://github.com/a2ui-project/a2ui/pull/4565))
- Breaking: Tighten Python catalog code generation (`CatalogAnalyzer`, `PythonEmitter`, `typeToPython`) to match catalog JSON Schemas: JSON Schema `integer` properties now emit `int` instead of `float`, dynamic string properties map to `DynamicString`, numeric `ge`/`le` and `min_length`/`max_length` constraints are emitted, and `FunctionCall` is rejected on non-function unions such as `Icon.name`. Migration: regenerate Python catalog builders with `a2ui_cli` and update call sites passing `float` values to integer fields, empty lists to `min_length` fields, or `FunctionCall` values to non-function properties. ([#4564](https://github.com/a2ui-project/a2ui/pull/4564))
- Breaking: Emit return-typed `FunctionCall` subclasses (`StringFunctionCall`, `NumberFunctionCall`, `BooleanFunctionCall`, `ArrayFunctionCall`, `ObjectFunctionCall`, `VoidFunctionCall`, `ValidationResultFunctionCall`, `AnyFunctionCall`) and return-type-checked `Dynamic*` property annotations (`DynamicString`, `DynamicNumber`, `DynamicBoolean`, `DynamicArray`, `DynamicStringList`, `DynamicValue`) in generated Python builders. Migration: regenerate Python catalog builders and ensure function calls passed to typed builder fields match the expected return type. ([#4565](https://github.com/a2ui-project/a2ui/pull/4565))
- Breaking: Omit schema defaults on optional generated Python component properties so unset optional attributes default to `None` in Python and are omitted from serialized wire output (while preserving schema defaults in `json_schema_extra`). Migration: regenerate Python catalog builders and pass optional properties explicitly when callers expect default values in Python attributes or serialized wire output (`Text(text="Hi")` -> `Text(text="Hi", variant="body")`). ([#4566](https://github.com/a2ui-project/a2ui/pull/4566))
- Breaking: Emit module-level `CATALOG_ID` and `CATALOG_COMPONENTS` constants in generated Python catalog modules, and for v1.0 catalogs with a non-empty `catalogId`, self-stamp `catalog_id=CATALOG_ID` (`@catalogId` / `catalogId`) on generated component and non-`@` function builders by default (with `catalog_id=None` opt-out). Migration: regenerate v1.0 Python catalog builders and pass `catalog_id=None` where omitting catalog IDs on wire output is required. ([#4567](https://github.com/a2ui-project/a2ui/pull/4567))
- Export `UnknownComponent` in generated Python catalog modules (`PythonEmitter`) for bidirectional AST deserialization support. ([#4819](https://github.com/a2ui-project/a2ui/pull/4819))

## 0.7.0

<!-- release-notes: a2ui_cli 0.7.0 range cli-v0.6.0..f247affbfb1aaa5e2adb3f57c8fa5102fbfa8701 -->

- Breaking: Requires `a2ui_core` `^0.11.0` (`a2ui_cli` exposes `a2ui_core` types in its public API). Migration: update `a2ui_core: ^0.10.0` -> `a2ui_core: ^0.11.0` in `pubspec.yaml` and apply the `a2ui_core` `0.11.0` breaking changes.
- Fix `a2ui lint` to accept the v1.0 `@catalogId`, `@metadata`, `@accessibility`, and `@checks` envelope mixin keys as component property names instead of reporting `invalid_identifier`. ([#4558](https://github.com/a2ui-project/a2ui/pull/4558))

## 0.6.0

- **Breaking:** Requires `a2ui_core` `^0.10.0` (`a2ui_cli` exposes `a2ui_core`
  types in its public API).

## 0.5.0

- **Breaking:** Requires `a2ui_core` `^0.9.0` (`a2ui_cli` exposes `a2ui_core`
  types in its public API).

- Raises the minimum Dart SDK bound from `sdk: ">=3.10.0 <4.0.0"` to `sdk: ">=3.13.0 <4.0.0"` for building from source (compiled CLI binaries are unaffected) ([#4305](https://github.com/a2ui-project/a2ui/pull/4305)).

## 0.4.0

- **Breaking:** Requires `a2ui_core` `^0.8.0` (`a2ui_cli` exposes `a2ui_core`
  types in its public API).

- (v1_0) Filter `@catalogId`, `@metadata`, and `@accessibility` from component
  builder properties in `CatalogAnalyzer`, detect checkable components from
  `@checks`, and emit `serialization_alias="@checks"` and
  `validation_alias=AliasChoices("@checks", "checks")` on generated Python v1.0
  checkable component builders while preserving custom component properties
  named `metadata`, `catalogId`, `accessibility`, or `checks`
  ([#3466](https://github.com/a2ui-project/a2ui/issues/3466),
  [#4012](https://github.com/a2ui-project/a2ui/issues/4012),
  [#4044](https://github.com/a2ui-project/a2ui/pull/4044)).
- Add explicit type annotations to internal local and pattern variables to satisfy the `specify_nonobvious_local_variable_types` analyzer lint on Dart 3.15+ ([#4233](https://github.com/a2ui-project/a2ui/pull/4233)).

## 0.3.0

- **Breaking:** Requires `a2ui_core` `^0.7.0` (`a2ui_cli` exposes `a2ui_core`
  types in its public API).

- Added `a2ui lint` (`LintCommand`, `lintCatalog`, `CatalogLintFinding`, and `LintSeverity`) to validate catalog JSON schemas against deterministic protocol rules with JSON Pointer locations, including v1.0 Unicode UAX 31 identifiers, component and function discriminators, the reserved `Surface` component name, v1.0 `requiresUserActivation` caller constraints, and redundant `ComponentCommon` or `FunctionCommon` wrapping ([#3831](https://github.com/a2ui-project/a2ui/pull/3831)).

## 0.2.0

- **Breaking:** Bump `a2ui_core` dependency to `^0.5.0` (`a2ui_cli` exposes
  `CatalogApi`, `ComponentApi`, `FunctionApi`, and `A2uiReturnType` in its
  public API, and `CodegenCatalog.fromJson` inherits `a2ui_core` `0.5.0` catalog
  validation rules).
- Add standalone curl and PowerShell installer scripts (`scripts/public/install_cli.sh`, `scripts/public/install_cli.ps1`) for pre-built CLI binary releases ([#3738](https://github.com/a2ui-project/a2ui/pull/3738)).

## 0.1.0

- Initial release of the A2UI CLI developer tool and typesafe component generator.
- Support `codegen` command for generating Python client component builders from catalog schemas across protocol versions 0.9, 0.9.1, and 1.0.
- Resolve `$defs/Child` references as single child components (`Child`) and target `a2ui.builder.v1_0` when generating code from v1.0 catalogs.
- Support compile-time `CLI_VERSION` overrides for `packageVersion` ([#3700](https://github.com/a2ui-project/a2ui/pull/3700)).
- Bump `a2ui_core` dependency to `^0.4.0`.
