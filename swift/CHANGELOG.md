# Changelog

## 0.14.0

<!-- release-notes: swift 0.14.0 range v0.13.0+swift..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- **BREAKING CHANGE**: `MessageProcessor.addCatalog(_:)` now propagates newly registered catalogs to existing protocol-compatible surfaces (updating `SurfaceViewModel.catalogs` and `NodeResolver.catalogs`, now `public private(set) var`), and `ExpressionParser` now parses the `null` keyword literal as `.null` (so function-call arguments such as `${f(x: null)}` pass `.null` instead of `""`). Migration: handle `.null` in custom functions invoked with `null` arguments (`val == .string("")` -> `val == .null`), and do not rely on active surfaces ignoring compatible catalogs added later via `addCatalog(_:)` ([#4801](https://github.com/a2ui-project/a2ui/pull/4801)).
- **BREAKING CHANGE**: `ExpressionParser` now validates non-empty, non-`@`-prefixed function names and named-argument identifiers as UAX #31 identifiers (`XID_Start` or `_`, followed by `XID_Continue`), throwing `FunctionError.executionFailed` for path characters (`/`, `.`, `-`), digits or non-`XID_Start` starts, and empty argument names before `:`. Migration: rename custom expression function and argument names to start with `XID_Start` or `_` and drop `/`, `.`, and `-` from function names (`my-fn(1a: x)` -> `my_fn(_1a: x)`) ([#2838](https://github.com/a2ui-project/a2ui/issues/2838), [#4448](https://github.com/a2ui-project/a2ui/pull/4448)).
- **BREAKING CHANGE**: `NodeResolver` now creates an independent `Node` (with its own `Node.identity`) for each mounted position rather than sharing one instance across parents, escapes delimiter characters (`~`, `#`, `[`, `]`, `>`, `@`) in `Node.id`, and suffixes repeated sibling `Node.id` values with `#2`, `#3`, etc., so dropping one parent disposes only its own child nodes. Migration: do not rely on shared `Node.identity` across multiple parents or match raw component IDs directly against `Node.id` when IDs contain delimiter characters or when a parent mounts the same component more than once ([#3842](https://github.com/a2ui-project/a2ui/issues/3842), [#4468](https://github.com/a2ui-project/a2ui/pull/4468)).
- Add a `validationConfig` parameter to `MessageProcessor.processMessages`, `process(payload:)`, `process(message:)`, and `process(messages:)` in `A2UICore` to override the processor's own `validationConfig` for a single call, and expose `MessageProcessor.catalogs` in priority order ([#4585](https://github.com/a2ui-project/a2ui/pull/4585)).
- Add `SurfaceViewModel.dispatchAction(_:sourceComponentID:scope:index:metadata:userActivation:)` in `A2UICore` to resolve and execute `event` or `functionCall` action payloads directly on a surface, report `INVALID_ACTION` for malformed or nameless event payloads, and enforce `userActivation` gating ([#3842](https://github.com/a2ui-project/a2ui/issues/3842), [#4467](https://github.com/a2ui-project/a2ui/pull/4467)).
- Add optional `catalogID` (`catalogId`) to `RendererAction` and emit it on outbound event actions when the originating component's catalog differs from the surface's default catalog (or on defaultless v1.0 surfaces) ([#4802](https://github.com/a2ui-project/a2ui/pull/4802)).
- Add `metadata` to `CatalogProtocol` and `Catalog`, validate v1.0 catalog-root `metadata` (throwing `A2UICatalogError` on invalid metadata), and omit `theme` from v1.0+ catalogs ([#4803](https://github.com/a2ui-project/a2ui/pull/4803)).
- Add `GraphTopologyValidator.maxExpandedNodes` (`10_000`), `ValidationConfig.maxExpandedNodes`, optional `maxNodes` on `SurfaceViewModel` and `NodeResolver`, and `NodeResolver.activeNodeCount` to cap expanded component node counts during topology validation and node resolution, using iterative post-order traversal, insertion-ordered truncated-parent recovery, and deferred `MAX_NODES_EXCEEDED` dispatch ([#4881](https://github.com/a2ui-project/a2ui/pull/4881), [#4885](https://github.com/a2ui-project/a2ui/pull/4885)).
- (v0_9) Add `x-a2ui-url-context` metadata annotation to `V09BasicCatalog`'s `theme.iconUrl` schema ([#4102](https://github.com/a2ui-project/a2ui/pull/4102)).
- Allow `numeric`, `formatNumber`, `formatCurrency`, and `pluralize` in `BasicCatalog` to accept resolved numeric `string` values (such as values bound from `TextField(variant: "number")`) during runtime evaluation without widening static wire validation, trimming whitespace and rejecting blank or non-finite strings ([#4460](https://github.com/a2ui-project/a2ui/issues/4460), [#4577](https://github.com/a2ui-project/a2ui/pull/4577)).
- (v1_0) Widen `LengthFunction` (`length()`) in `BasicCatalog` to accept arrays in addition to strings ([#4743](https://github.com/a2ui-project/a2ui/pull/4743)).
- Harden `RegexSubset` safety checks to align with the hardened v1.0 specification by rejecting nested lookaheads, repeated nullable consuming groups, unbounded or excessive (`> 16`) zero-width repeats, bounded overlapping alternations exceeding 4,096 choices, grouped or large-bounded adjacent overlaps, and patterns exceeding the worst-case backtracking work budget ([#4901](https://github.com/a2ui-project/a2ui/pull/4901)).
- Fix `formatString`, strings bound to numbers, and `Node.string(for:)` to format numbers using JavaScript's `String(number)` rules (`0.00001`, `1e-7`, `100000000000000000000`, `9223372036854776000`) ([#4362](https://github.com/a2ui-project/a2ui/pull/4362)).
- Fix `A2UIRow` in SwiftUI `BasicCatalog` to allocate horizontal child widths proportionally by numeric `weight` using CSS flex rules instead of giving all weighted children equal widths ([#4730](https://github.com/a2ui-project/a2ui/pull/4730)).
- Fix `PayloadValidator` to enforce `accessibility` constraints inherited from external `$ref` schemas on pre-1.0 components ([#4487](https://github.com/a2ui-project/a2ui/pull/4487)).
- Fix `Node` to scope bare `accessibility` fallback to pre-1.0 surfaces and infer implicit accessibility labels from non-hidden child nodes ([#4712](https://github.com/a2ui-project/a2ui/pull/4712), [#4800](https://github.com/a2ui-project/a2ui/pull/4800)).
- (v1_0) Fix `MessageProcessor` to validate v1.0 component IDs against the UAX #31 identifier pattern ([#4840](https://github.com/a2ui-project/a2ui/pull/4840)).

## 0.13.0

- **BREAKING CHANGE**: (v1_0) `RPCHandler` evaluates nested `@call` objects and `${...}` template
  expressions inside `callRendererFunction.callFunction.args` under the agent's caller boundary
  instead of the renderer's, rejecting `rendererOnly` functions and unactivated
  `requiresUserActivation` functions with `INVALID_FUNCTION_CALL` while permitting `agentOnly` and
  `rendererOrAgent` functions, and checking nested `@call` objects before any sibling argument runs.
  Recommended migration: set `allowedCallers` to `.rendererOrAgent` or `.agentOnly` on functions
  nested inside `callRendererFunction` arguments.
  [#3774](https://github.com/a2ui-project/a2ui/issues/3774),
  [#4336](https://github.com/a2ui-project/a2ui/pull/4336)
- **BREAKING CHANGE**: Remove the limit of 5 on nested function calls from message validation in
  `A2UICore`. Function call nesting is bounded only by the global depth limit of 50, so payloads
  that failed with `functionCall depth > 5` are now accepted
  ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- Add `A2UITextFieldStyle` (`.automatic`), `A2UITextFieldStyleConfiguration`, and
  `View.a2uiTextFieldStyle(_:)` in `BasicCatalogSwiftUI` to restyle the Basic Catalog `TextField`. A
  style lays out the whole field. The configuration has the label, the input control, the check
  message view, the variant, the first failing error check message, and whether the field is
  disabled. The input keeps its data binding and accessibility properties under any style.
  [#3257](https://github.com/a2ui-project/a2ui/issues/3257),
  [#4361](https://github.com/a2ui-project/a2ui/pull/4361)
- Report `INCOMPATIBLE_CATALOG_VERSION` (`A2UICatalogError`) when a component or function call
  names a catalog registered on `MessageProcessor` whose protocol version is incompatible with
  the surface, rather than reporting `CATALOG_NOT_FOUND`.
  [#3842](https://github.com/a2ui-project/a2ui/issues/3842),
  [#4470](https://github.com/a2ui-project/a2ui/pull/4470)
- Add `View.a2uiCatalog(_:)` and `View.a2uiCatalogs(_:)` modifiers in `A2UISwiftUI` so ancestor
  views can provide shared component catalogs to descendant `Surface` views through the SwiftUI
  environment while keeping initializer catalogs highest-precedence and `EnvironmentValues`
  read-only, and resolve `Surface.init(viewModel:catalogs:defaultCatalogID:)` via
  `viewModel.defaultCatalogID` before falling back to local catalog IDs.
  [#4195](https://github.com/a2ui-project/a2ui/issues/4195),
  [#4293](https://github.com/a2ui-project/a2ui/pull/4293)

## 0.12.0

- **BREAKING CHANGE**: Make `EnvironmentValues.a2uiCatalogs`,
  `EnvironmentValues.a2uiDefaultCatalogID`, and `EnvironmentValues.a2uiSurfaceMetadata` read-only
  (`public internal(set)`) in `A2UISwiftUI`, and remove `A2UICatalogsKey` and
  `A2UIDefaultCatalogIDKey` so catalogs and surface metadata are injected only by `Surface`.
  Recommended migration: pass catalogs to `Surface.init(viewModel:catalogs:defaultCatalogID:)` or
  `Surface.makeWithBasicCatalogs(viewModel:)`, update surface metadata through `SurfaceViewModel`
  (`metadata`, `setMetadata(_:)`, `setExtension(_:value:)`, `removeExtension(_:)`), and read
  `\.a2uiCatalogs`, `\.a2uiDefaultCatalogID`, and `\.a2uiSurfaceMetadata` from `@Environment`.
  [#4195](https://github.com/a2ui-project/a2ui/issues/4195),
  [#4275](https://github.com/a2ui-project/a2ui/pull/4275)
- **BREAKING CHANGE**: `RegexSubset.analyze`, `RegexSubset.compileGuarded`, and the `regex`
  function in `BasicCatalog` reject a repetition of a group that can match the empty string in
  more than one way, such as `(a?){1000}a{1000}` or `(a{0,2})+b`, with `NESTED_QUANTIFIER`. Such a
  pattern made `NSRegularExpression` run for seconds or longer on a value only a few characters
  long. Recommended migration: rewrite the group so each repetition consumes at least one
  character, for example `(?:ab?){3}` instead of `(?:a?b?){3}`.
  [#4236](https://github.com/a2ui-project/a2ui/issues/4236),
  [#4310](https://github.com/a2ui-project/a2ui/pull/4310)
- Add optional `instructions` (Markdown design guidelines for agents) to `CatalogProtocol` and
  `Catalog`, with an `instructions:` parameter on `Catalog.init` and `Catalog.derive`. `derive`
  does not keep the source catalog's instructions, and `MessageProcessor.getRendererCapabilities`
  writes them into v1.0 inline catalogs when set.
  [#3842](https://github.com/a2ui-project/a2ui/issues/3842),
  [#4312](https://github.com/a2ui-project/a2ui/pull/4312)
- Add an `isUserActivated` parameter (default `false`) to `MessageProcessor.processMessages(_:)`,
  `process(payload:)`, `process(message:)`, and `process(messages:)`. Pass `true` when the payload
  is handled within a user gesture so a v1.0 `callRendererFunction` may run functions that set
  `requiresUserActivation`, such as a nested call in its arguments.
  [#4311](https://github.com/a2ui-project/a2ui/pull/4311)
- Add `MessageProcessor.addCatalog(_:)` to register a catalog after initialization.
  `createSurface` messages, renderer function calls, and `getRendererCapabilities(options:)` see
  the added catalog, while existing surfaces keep their original catalogs; duplicate catalog IDs
  throw `A2UICatalogError`. [#3303](https://github.com/a2ui-project/a2ui/issues/3303),
  [#3304](https://github.com/a2ui-project/a2ui/pull/3304)
- Generalize direct `DataBinding` properties to `DataBinding<JSONValue>`, resolve direct
  `FunctionCall` properties, and preserve typed resolution for inline dynamic unions in
  `NodeResolver`. [#3809](https://github.com/a2ui-project/a2ui/issues/3809)
- Report a two-way binding write that the data model rejects, such as writing `/name/first` while
  `/name` is a string, as a `DATA_ERROR` to the surface's `ActionHandling` and the
  `MessageProcessor` outbound listener instead of dropping it silently. The data model stays
  unchanged. [#4257](https://github.com/a2ui-project/a2ui/pull/4257)
- Draw SVG elliptical arc commands (`A` and `a`) in `SVGPathParser`, so `Icon` `svgPath` values
  with arcs render circles and rounded shapes instead of dropping those segments. Arc flags written
  without separators (for example `a1 1 0 011 1`) are also accepted.
  [#4260](https://github.com/a2ui-project/a2ui/pull/4260)

## 0.11.0

- **BREAKING CHANGE**: Enforce object-level (`anyOf`, `additionalProperties: false`) and
  array-level (`minItems`, `maxItems`, `prefixItems`) JSON Schema constraints on function arguments
  containing dynamic bindings in `PayloadValidator`, validate declared `returnType` values on nested
  function calls against the catalog function definition on pre-1.0 surfaces, disallow undeclared
  arguments across all `BasicCatalog` functions, and enforce RFC 3986 scheme-prefixed URI syntax on
  `openUrl.args.url`. Recommended migration: remove undeclared function arguments, supply at least
  one bound on `length` and `numeric`, pass a scheme-prefixed URI to `openUrl.url`, and match or
  omit `returnType` on nested function calls.
  [#4173](https://github.com/a2ui-project/a2ui/issues/4173),
  [#4187](https://github.com/a2ui-project/a2ui/pull/4187)
- **BREAKING CHANGE**: Gate component `metadata` and `catalogId` envelope handling in
  `MessageProcessor` and `PayloadValidator` to v1.0 and later surfaces so pre-1.0 surfaces treat
  `metadata` and `catalogId` as ordinary component properties in `ComponentModel.properties` (with
  `ComponentModel.metadata` remaining `nil` and `ComponentModel.catalogID` set to the surface
  default catalog). On v1.0 surfaces, `MessageProcessor`, `PayloadValidator`,
  `GraphTopologyValidator`, `NodeResolver`, and `Node.explicitAccessibilityAttributes` accept
  `@catalogId`, `@metadata`, `@accessibility`, and `@checks` (`ComponentModel.properties` stores
  the accessibility and checks mixins under `@accessibility` and `@checks`), dual-read legacy bare
  keys when undeclared by the component schema, validate `@metadata.extensions` keys as UAX #31
  identifiers, and reject components that specify both `@`-prefixed and bare forms of the same
  mixin. Recommended migration: read `metadata` and `catalogId` from `ComponentModel.properties` on
  pre-1.0 surfaces, and emit `@catalogId`, `@metadata`, `@accessibility`, and `@checks` on v1.0
  components. [#4140](https://github.com/a2ui-project/a2ui/pull/4140),
  [#4037](https://github.com/a2ui-project/a2ui/pull/4037),
  [#4044](https://github.com/a2ui-project/a2ui/pull/4044)
- **BREAKING CHANGE**: Migrate `A2UIAudioPlayerModel` and `A2UIVideoPlayerModel` in
  `BasicCatalogSwiftUI` from `ObservableObject` to `@Observable`, update
  `A2UIAudioPlayer.init(node:model:)` and `A2UIVideo.init(node:model:)` to take a direct model
  instance, skip redundant `AVPlayer` seeks during `A2UIAudioPlayer` playback, and adopt
  `ContentUnavailableView` and an accessibility label on the poster play button in `A2UIVideo`.
  Recommended migration: hold custom `A2UIAudioPlayerModel` or `A2UIVideoPlayerModel` instances
  with `@State` instead of `@StateObject` or `@ObservedObject`.
  [#4022](https://github.com/a2ui-project/a2ui/pull/4022)
- **BREAKING CHANGE**: Remove the default `= []` argument on
  `Surface.init(viewModel:catalogs:defaultCatalogID:)` so callers explicitly choose a catalog list
  (or pass `catalogs: []`). Recommended migration: pass `BasicCatalogImplementation.allCatalogs`,
  use `Surface.makeWithBasicCatalogs(viewModel:)`, or pass `catalogs: []` explicitly.
  [#4024](https://github.com/a2ui-project/a2ui/pull/4024)
- Add `A2UICardStyle` (`.automatic`, `.elevated`, `.outlined`), `A2UIButtonStyle` (`.automatic`),
  `View.a2uiCardStyle(_:)`, `View.a2uiButtonStyle(_:)`, and
  `Surface.makeWithBasicCatalogs(viewModel:)` in `BasicCatalogSwiftUI`.
  [#4024](https://github.com/a2ui-project/a2ui/pull/4024)
- Report the component definition ID rather than the synthesized `:index` instance ID as
  `sourceComponentID` on actions dispatched from template-expanded components.
  [#4043](https://github.com/a2ui-project/a2ui/pull/4043)
- (v1.0) Inherit the enclosing function's resolved `catalogId` for catalogless calls inside
  `FormatStringFunction` `${...}` template expressions (keeping `@`-prefixed system calls such as
  `${@index()}` catalogless), add `DataContext.activeFunctionCatalogID` and
  `FunctionHandler.resolvedFunctionCatalogID(forCallCatalogID:)`, and scope `RPCHandler`
  `callRendererFunction` argument and function evaluation to the target catalog.
  [#4030](https://github.com/a2ui-project/a2ui/pull/4030)
- (v1.0) Include `$defs.anyComponent` and `$defs.anyFunction` unions in inline catalog schemas
  emitted by `MessageProcessor.getRendererCapabilities(options:)` so v1.0 or later inline catalogs
  conform to `catalog_definition.json`. [#4092](https://github.com/a2ui-project/a2ui/pull/4092)
- (v1.0) Include Checkable components' own properties and required fields in inline catalogs
  emitted by `MessageProcessor.getRendererCapabilities(options:)`, while retaining their
  Checkable trait regardless of its position. Keep standard references relative in v1.0 inline
  component fields. [#4255](https://github.com/a2ui-project/a2ui/pull/4255)
- Deprecate `A2UICatalogsKey`, `A2UIDefaultCatalogIDKey`, and `A2UIThemeKey` in `A2UISwiftUI` in
  favor of `EnvironmentValues.a2uiCatalogs`, `EnvironmentValues.a2uiDefaultCatalogID`, and
  `EnvironmentValues.a2uiTheme`, and update `BasicCatalogSwiftUI` components (`A2UIIcon` and
  `A2UIChoicePicker` Dynamic Type scaling, multi-line `TextField(axis: .vertical)` for `longText`
  `A2UITextField`, and SVG path parsing improvements in `SVGPathParser` / `SVGPathShape`).
  [#4023](https://github.com/a2ui-project/a2ui/pull/4023)
- Map `A2UIImage` `fit` values (`contain`, `cover`, `fill`, `none`, `scaleDown`) to CSS
  `object-fit` semantics in `BasicCatalogSwiftUI`: `fill` stretches to the frame, `none` renders at
  intrinsic size without scaling, `scaleDown` avoids upscaling small images, feature variants size
  their frame from the image's aspect ratio without upscaling, and `avatar` and `header` variants
  honor an explicit `fit` while defaulting to `cover`.
  [#4097](https://github.com/a2ui-project/a2ui/pull/4097)
- (v1.0) Drop `theme` from `createSurface` payloads in `V10VersionAdapter` and `MessageProcessor`
  when `ValidationConfig.allowUnknownElements` is `true` instead of rejecting the message, and add
  `allowUnknownElements` overloads to
  `VersionAdapter.extractOperations(from:allowUnknownElements:)`,
  `VersionAdapter.adaptMessage(_:allowUnknownElements:)`, and
  `BaseVersionAdapter.preparePayloadForValidation(_:action:allowUnknownElements:)`.
  [#4099](https://github.com/a2ui-project/a2ui/pull/4099)
- Send the message of an error thrown by a renderer function in the `rendererFunctionResponse`
  error, falling back to the generic execution-error text only when that message is empty.
  [#4105](https://github.com/a2ui-project/a2ui/pull/4105)
- Announce visible text changes in `live` regions: a live component or container now announces its
  explicit `label` followed by the text its subtree reports with the new `.a2uiAccessibleText(_:)`
  modifier (collected through `A2UIAccessibleTextKey`). `A2UIText` reports its text without
  Markdown syntax, and custom components that render text can call the modifier too.
  [#4021](https://github.com/a2ui-project/a2ui/pull/4021)

## 0.10.0

- Initial release of the A2UI Swift SDK for iOS 17+ and macOS 14+, supporting protocol versions
  v0.9, v0.9.1, and v1.0:
  - `A2UISwiftCore` (`A2UICore`, `A2UIJSON`): stateful message processor, surface and data models,
    JSON pointer bindings, schema validation, and bidirectional function calls.
  - `BasicCatalog`: component schemas and standard functions for the A2UI Basic Catalog.
  - `A2UISwiftUI` and `BasicCatalogSwiftUI`: declarative SwiftUI `Surface` rendering adapter and
    Basic Catalog component views.
