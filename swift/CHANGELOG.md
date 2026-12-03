# Changelog

## Unreleased

- **BREAKING CHANGE**: `ExpressionParser` now validates non-empty, non-`@`-prefixed function names
  and named-argument identifiers as UAX #31 identifiers (`XID_Start` or `_`, followed by
  `XID_Continue`), throwing `FunctionError.executionFailed` for path characters (`/`, `.`, `-`),
  digits or non-`XID_Start` starts, and empty argument names before `:`. Recommended migration:
  rename custom expression function and argument names to start with `XID_Start` or `_` and drop
  `/`, `.`, and `-` from function names
  ([#2838](https://github.com/a2ui-project/a2ui/issues/2838),
  [#4448](https://github.com/a2ui-project/a2ui/pull/4448)).
- **BREAKING CHANGE**: `NodeResolver` now creates an independent `Node` (with its own
  `Node.identity`) for each mounted position rather than sharing one instance across parents,
  escapes delimiter characters (`~`, `#`, `[`, `]`, `>`, `@`) in `Node.id`, and suffixes repeated
  sibling `Node.id` values with `#2`, `#3`, etc., so dropping one parent disposes only its own
  child nodes. Recommended migration: do not rely on shared `Node.identity` across multiple parents
  or match raw component IDs directly against `Node.id` when IDs contain delimiter characters or
  when a parent mounts the same component more than once
  ([#3842](https://github.com/a2ui-project/a2ui/issues/3842),
  [#4468](https://github.com/a2ui-project/a2ui/pull/4468)).
- Add `SurfaceViewModel.dispatchAction(_:sourceComponentID:scope:index:metadata:userActivation:)`
  in `A2UICore` to resolve and execute `event` or `functionCall` action payloads directly on a
  surface, report `INVALID_ACTION` for malformed or nameless event payloads, and expose existing
  `userActivation` gating (defaulting to `false`)
  ([#3842](https://github.com/a2ui-project/a2ui/issues/3842),
  [#4467](https://github.com/a2ui-project/a2ui/pull/4467)).
- Write numbers in `formatString`, in strings bound to a number, and in `Node.string(for:)` the way
  JavaScript's `String(number)` does, as the web renderers do: `0.00001` instead of `1e-05`, `1e-7`
  instead of `1e-07`, `100000000000000000000` instead of `1e+20`, and `9223372036854776000` instead
  of `9.223372036854776e+18`. [#4362](https://github.com/a2ui-project/a2ui/pull/4362)
- **BREAKING CHANGE**: `OpenURLFunction` in `BasicCatalog` checks its URL against the surface's
  URL security policy as `navigation` and throws `URLBlockedError` (reported with the code
  `URL_BLOCKED`) instead of `FunctionError.securityConstraintViolation` when the URL is blocked.
  The baseline rejects URLs the old scheme check let through, such as `https:host`, URLs with
  spaces or control characters, `http(s)` hosts with non-ASCII characters, and numeric hosts
  other than dotted-decimal IPv4 (`https://127.1/`). Only allowed, possibly rewritten, URLs reach
  the `OpenURLHandler`, and the user activation rule still applies. Recommended migration: catch
  `URLBlockedError` where you caught `FunctionError` for blocked URLs
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4121](https://github.com/a2ui-project/a2ui/pull/4121)).
- **BREAKING CHANGE**: `A2UIImage`, `A2UIVideo`, and `A2UIAudioPlayer` in `BasicCatalogSwiftUI`
  load the URL the resolver returns after the surface's URL security policy, possibly rewritten,
  and only run the baseline on it, so a rewritten proxy URL isn't checked against the allowlist
  again (`A2UIImage` and `A2UIVideo` pass the policy's `allowSVGDataURLs`). They no longer trim
  whitespace around a URL, load relative URLs, or call the deprecated `sanitizeMediaURL(_:)`.
  Recommended migration: send absolute `http(s)` or `data:` media URLs without surrounding
  whitespace
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4123](https://github.com/a2ui-project/a2ui/pull/4123)).
- Add a URL security policy in `A2UICore`:
  - `URLSecurityPolicy` with `sanitizeURL(_:context:info:)`, the default
    `PermissiveURLSecurityPolicy`, `URLContext`, `URLContextAnnotation`, `URLCheckInfo`,
    `URLPropertyMap`, and `URLBaseline` with `check(_:context:allowSVGDataURLs:)` and
    `redact(_:)`, which returns the form of a URL that warnings carry.
  - `AllowlistURLSecurityPolicy`: per-context host lists with `*.` subdomain wildcards, ports, and
    IPv6 addresses compared by value, `allowRelative`, `URLRewriteHook` rewrites, and
    `allowSVGDataURLs`. Its initializer throws `A2UIValidationError` for an entry that could
    never match, such as a non-ASCII host, `127.1`, or `*.[::1]`.
  - `urlProperties` on a policy marks URL properties of catalogs the host can't edit.
  - Pass a policy to `MessageProcessor(urlSecurityPolicy:)`; every surface uses it, and
    `SurfaceViewModel`, `NodeResolver`, and `RPCHandler` take or hold it too. Properties marked
    with `x-a2ui-url-context` (see `URLSchema`), at any depth and inside `allOf`, `anyOf`, or
    `oneOf`, and the basic catalog's `Image.url`, `Video.url`, `Video.posterUrl`, and
    `AudioPlayer.url` resolve to the URL the policy returns, or to `null` when it blocks the URL.
    The basic component schemas carry these marks, so they also apply in catalogs made with
    `derive`. When marks disagree, the stricter context applies (`iframe`, then `navigation`,
    then `media`), and an unknown value counts as `iframe`. A marked `additionalProperties`
    schema checks every value of the map, and a marked property whose value is a list checks
    every item, with `null` in place of a blocked one. The v0.9 theme's `iconUrl` is removed or
    rewritten.
  - Blocked URLs are published, redacted, as `URLBlockedWarning` on
    `SurfaceViewModel.urlBlockedPublisher` and `MessageProcessor.urlBlockedPublisher`. Warnings
    name the component by its ID in the agent's message, which the new `Node.componentID`
    exposes; inside a template it differs from `Node.id`.
  - Functions and components check URLs they build with `sanitizeURL(_:context:info:)` on
    `DataContext` or `SurfaceViewModel`. A view that checks a URL while SwiftUI evaluates its
    `body` can pass `reportsBlockedURL: false` and call `SurfaceViewModel.reportBlockedURL` once
    the view update is over. `FunctionHandler` gains `urlSecurityPolicy` and
    `sanitizeURL(_:context:info:)` requirements; their defaults apply
    `PermissiveURLSecurityPolicy`, so a handler written by the host gets the baseline only.
    ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
    [#4121](https://github.com/a2ui-project/a2ui/pull/4121)).
- Deprecate `BasicCatalog.sanitizeMediaURL(_:)`. It still trims surrounding whitespace, then runs
  the URL security policy baseline for `media`, which also rejects `data:image/svg+xml`, `data:`
  URLs that aren't images, audio, or video, non-ASCII hosts, and numeric hosts other than
  dotted-decimal IPv4
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4121](https://github.com/a2ui-project/a2ui/pull/4121)).
- `A2UIText` in `BasicCatalogSwiftUI` can render Markdown links whose targets the surface's policy
  allows as navigation: set `.environment(\.a2uiMarkdownURLOptions, .links)` or pass
  `markdownURLOptions: .links`. Link syntax still renders as plain text by default, and image
  syntax always does. Links without a scheme render as plain text, and links open through
  SwiftUI's `openURL` environment action, not the catalog's `OpenURLHandler`
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4123](https://github.com/a2ui-project/a2ui/pull/4123)).
- `Surface` in `A2UISwiftUI` sets `\.a2uiURLSanitizer` (`A2UIURLSanitizer`), which views use to
  check URLs they build themselves against the surface's policy. The check returns at once, and the
  surface reports a blocked URL after the current view update. `A2UIURLSanitizer.allowSVGDataURLs`
  carries the policy's SVG option
  ([#4045](https://github.com/a2ui-project/a2ui/issues/4045),
  [#4123](https://github.com/a2ui-project/a2ui/pull/4123)).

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
