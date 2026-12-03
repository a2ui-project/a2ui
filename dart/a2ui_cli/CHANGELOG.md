# [a2ui_cli](https://pub.dev/packages/a2ui_cli) Changelog

## Unreleased

- **Breaking:** `PythonEmitter` now self-stamps `catalog_id=CATALOG_ID` on all
  generated v1.0 Python component classes and non-system function classes so
  serialized v1.0 payloads carry `@catalogId` / `catalogId` by default (pass
  `catalog_id=None` to opt out). Migration: update tests expecting unannotated
  v1.0 wire components/functions, or pass `catalog_id=None` explicitly.
- **Breaking:** `PythonEmitter` now emits optional fields with JSON Schema
  defaults as `Field(default=None, ..., json_schema_extra={"default": ...})`
  instead of materializing unauthored schema defaults onto wire payloads.
  Migration: pass optional properties explicitly when generated builders or
  tests expect default keys in serialized payloads.
- **Breaking:** Widen `EnumType.values` from `List<String>` to `List<Object>`
  and add `FunctionCallType` to `sealed class TypeDescriptor` (consumers with
  exhaustive `switch` expressions on `TypeDescriptor` must handle
  `FunctionCallType`).
- Add `AnalysedFunctionApi.returnKind` (`A2uiReturnType`) and update
  `PythonEmitter` to inherit generated catalog function classes from
  return-typed `*FunctionCall` base classes (`StringFunctionCall`,
  `NumberFunctionCall`, `BooleanFunctionCall`, `ArrayFunctionCall`,
  `ObjectFunctionCall`, `VoidFunctionCall`, `AnyFunctionCall`, plus
  `ValidationResultFunctionCall` for v1.0)
  ([#3607](https://github.com/a2ui-project/a2ui/issues/3607)).
- Align Python codegen (`CatalogAnalyzer`, `PythonEmitter`) with catalog JSON
  Schemas: support integer, numeric, boolean, and nullable enums, `minimum`/
  `maximum` (`ge`/`le`), `minItems`/`maxItems` (`min_length`/`max_length`),
  `allOf` constraint merging, `oneOf`/`anyOf` nullability and `FunctionCall`
  `$ref` resolution, emit `CATALOG_ID`, `CATALOG_COMPONENTS`, and complete
  `__all__` exports, and keep `Icon.name` aligned with catalog schemas (no
  spurious `FunctionCall` branch).
- Emit Python `int` for JSON Schema `"type": "integer"` (previously `float`)
  and strict `DynamicString`, `DynamicNumber`, `DynamicBoolean`,
  `DynamicStringList`, and `DynamicValue` aliases for `Dynamic*` properties
  (previously loose `str | DataBinding | FunctionCall` unions), which tightens
  validation in generated builders.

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
