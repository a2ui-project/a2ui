# [a2ui_core](https://pub.dev/packages/a2ui_core) Changelog

## 0.12.0

<!-- release-notes: dart-a2ui_core 0.12.0 range dart/a2ui_core/v0.11.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Breaking: `MessageProcessor.addCatalog` now propagates newly registered catalogs to existing protocol-compatible surfaces. Migration: do not rely on active surfaces remaining isolated from compatible catalogs added later via `addCatalog`. ([#4801](https://github.com/a2ui-project/a2ui/pull/4801))
- Breaking: `ExpressionParser` now parses the `null` keyword literal as `null` instead of `''`, so expressions and function-call arguments such as `${f(x: null)}` pass `null`. Migration: handle `null` in custom functions invoked with `null` arguments (`val == ''` -> `val == null`). ([#4801](https://github.com/a2ui-project/a2ui/pull/4801))
- Emit optional `catalogId` on outbound event action payloads in `SurfaceModel.dispatchAction` (accepting an optional `sourceCatalogId` parameter) when the originating component's catalog differs from the surface's default catalog (or on defaultless surfaces). ([#4802](https://github.com/a2ui-project/a2ui/pull/4802))
- Add `Catalog.metadata`, validate v1.0+ catalog-root and component `metadata` (throwing `A2uiCatalogError` on invalid metadata), and omit `theme` from v1.0+ catalogs. ([#4803](https://github.com/a2ui-project/a2ui/pull/4803))
- Add `maxExpandedComponentNodes` (default `10000`), `ValidationConfig.maxExpandedNodes`, and optional `maxNodes` on `NodeResolver` to cap expanded component node counts during topology validation and node resolution, using iterative traversal, overflow-safe bounds, and deterministic truncated-parent recovery. ([#4879](https://github.com/a2ui-project/a2ui/pull/4879), [#4885](https://github.com/a2ui-project/a2ui/pull/4885))
- (v1_0) Align embedded v1.0 wire, common-types, and basic catalog schemas with the settled v1.0 specification and enforce the UAX #31 identifier pattern on v1.0 component IDs in `MessageProcessor` and `PayloadValidator`. ([#4798](https://github.com/a2ui-project/a2ui/pull/4798), [#4840](https://github.com/a2ui-project/a2ui/pull/4840))
- (v0_9, v1_0) Preserve `x-a2ui-url-context` annotations in `Catalog` and built-in basic catalog media URL fields (`Image.url`, `Video.url`, `Video.posterUrl`, `AudioPlayer.url`, and v0.9 theme URL schemas). ([#4102](https://github.com/a2ui-project/a2ui/pull/4102))
- Fix `GenericBinder` to coerce resolved primitive `bool` and `num` values (and JSON-encode `Map`/`List` values) bound to `DynamicString` component properties to strings. ([#4804](https://github.com/a2ui-project/a2ui/pull/4804))
- Fix numeric formatting helpers in `basic_catalog` to preserve digits of whole numbers outside the signed 64-bit integer range (`[-2^63, 2^63)`) on the Dart VM and Wasm instead of clamping to 64-bit integer limits. ([#4196](https://github.com/a2ui-project/a2ui/pull/4196))

## 0.11.0

<!-- release-notes: dart-a2ui_core 0.11.0 range dart/a2ui_core/v0.10.0..f247affbfb1aaa5e2adb3f57c8fa5102fbfa8701 -->

- Breaking: (v1_0) `BasicCatalog`'s `email` check now fails with code `INVALID_EMAIL`, severity `error`, and message `Please enter a valid email address (e.g. user@example.com).` instead of `Must be a valid email address.` (a check's own `message` still overrides it). Migration: update tests or UI matching the default message (`Must be a valid email address.` -> `Please enter a valid email address (e.g. user@example.com).`) or check `code == 'INVALID_EMAIL'`. ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Breaking: (v1_0) `MessageProcessor` running without a `ValidationConfig`, or with one that sets `allowUnknownElements: true` (such as `ValidationConfig.relaxed`), now drops `theme` from v1.0 `createSurface` messages and creates the surface instead of rejecting the message; strict validation (`allowUnknownElements: false`) still rejects `theme`. Migration: pass a `ValidationConfig` with `allowUnknownElements: false` if you rely on rejecting v1.0 `createSurface` messages containing `theme` (`MessageProcessor(catalogs: ...)` -> `MessageProcessor(catalogs: ..., validationConfig: ValidationConfig(allowUnknownElements: false))`). ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Breaking: `ExpressionParser` now validates non-empty, non-`@`-prefixed function names and named-argument identifiers as UAX #31 identifiers (`XID_Start` or `_`, followed by `XID_Continue`), throwing `A2uiExpressionError` for `/`, `.`, or `-` in function names, non-`XID_Start` or digit-leading starts, and empty argument names before `:`; function names containing `~` now use the unified `Invalid function name '<name>'` message. Migration: rename custom expression function and argument names to start with `XID_Start` or `_` and drop `/`, `.`, and `-` from function names (`my-fn(1a: x)` -> `my_fn(_1a: x)`). ([#4448](https://github.com/a2ui-project/a2ui/pull/4448))
- Add `AgentToRendererMessage.schemaFor`, returning a fresh copy of the published specification message schema (`server_to_client.json` for v0.9 and v0.9.1; `agent_to_renderer.json` for v1.0). ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Allow `BasicCatalog`'s `numeric`, `pluralize`, `formatNumber`, and `formatCurrency` functions to accept resolved `String` values (such as values written by `TextField(variant: "number")`) at runtime without altering `Catalog.toJson()`, treat blank strings as invalid numbers instead of `0`, and reject non-finite or non-decimal strings (such as `"Infinity"` or `"0x10"`). ([#4577](https://github.com/a2ui-project/a2ui/pull/4577))
- Preserve JSON Schema applicator and assertion keywords (`oneOf`, `anyOf`, `not`, `if`/`then`/`else`, `dependentRequired`, `dependentSchemas`, `patternProperties`, `propertyNames`, `minProperties`, `maxProperties`, `const`, `enum`) from inline `allOf` members, beside `$ref`, or in referenced local `$defs` during `Catalog.fromJson` flattening so `PayloadValidator` validates properties declared only in those branches instead of rejecting them as unknown. ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Update `CatalogInvokerExtension.invoke` schema failure errors to report `Validation failed for function '<name>' in catalog '<id>'` to match the TypeScript and Python SDKs. ([#4377](https://github.com/a2ui-project/a2ui/pull/4377))
- Fix `DataModel.set` to validate the full path before mutating data so invalid writes (out-of-bounds list indices, non-numeric list segments, or primitive intermediates) throw `A2uiDataError` without leaving partial state or notifying subscribers. ([#4703](https://github.com/a2ui-project/a2ui/pull/4703))
- Fix `MessageProcessor` to honor per-call `ValidationConfig` in fallback error wire versions, `updateDataModel` leading-slash path checks, `callRendererFunction` pre-checks, and `processMessagesAsync` payload unwrapping, and populate `version`, `surfaceId`, and `functionCallId` on apply-phase errors returned by `processMessagesWithErrors` for typed `AgentToRendererMessage` inputs. ([#4689](https://github.com/a2ui-project/a2ui/pull/4689))

## 0.10.0

- **Breaking:** `ExpressionParser` now validates non-empty, non-`@`-prefixed function names and named-argument identifiers as UAX #31 identifiers (`XID_Start` or `_`, followed by `XID_Continue`), throwing `A2uiExpressionError` for path characters (`/`, `.`, `-`), digits or non-`XID_Start` starts, and empty argument names before `:`. Function names containing `~` keep throwing `A2uiExpressionError`, now with the unified `Invalid function name` message. Rename custom expression function and argument names to start with `XID_Start` or `_` and drop `/`, `.`, and `-` from function names ([#2838](https://github.com/a2ui-project/a2ui/issues/2838), [#4448](https://github.com/a2ui-project/a2ui/pull/4448)).
- **Breaking:** (v1_0) `RpcHandler` evaluates nested `@call` objects and `${...}` template expressions inside `callRendererFunction.callFunction.args` under the agent's caller boundary instead of the renderer's, rejecting `rendererOnly` functions and unactivated `requiresUserActivation` functions with `RpcErrorCode.invalidFunctionCall` while permitting `agentOnly` and `rendererOrAgent` functions, and checking nested `@call` objects before any sibling argument runs. `MessageProcessor.forAgent` applies the same agent-boundary validation to nested `@call` objects (`A2uiValidationError`). Set `allowedCallers` to `rendererOrAgent` or `agentOnly` on functions nested inside `callRendererFunction` arguments ([#3774](https://github.com/a2ui-project/a2ui/issues/3774), [#4336](https://github.com/a2ui-project/a2ui/pull/4336)).
- **Breaking:** Remove the limit of 5 on nested function calls from `checkPathsAndRecursion` and `MessageProcessor`. Function call nesting is bounded only by the global depth limit of 50, so payloads that failed with `functionCall depth > 5` are now accepted ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- **Breaking:** (v0_9) `PayloadValidator` closes pre-v1.0 object `argumentSchema`s, of functions defined in code or read by `Catalog.fromJson`, with `unevaluatedProperties: false` in `validateFunction` and `validateFunctionArgs` to match `Catalog.validationSchema`. Set `additionalProperties: true` (or `unevaluatedProperties: true`) on schemas that accept undeclared arguments ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- Track `Future` results returned by local catalog functions in `DataContext.resolveSignal` and `DataContext.resolveSignalWithPending` so reactive bindings and check rules stay pending until the future settles, update with the resolved value, report async failures as `EXPRESSION_ERROR`, and ignore stale completions after arguments change ([#4380](https://github.com/a2ui-project/a2ui/issues/4380)).

## 0.9.0

- **Breaking:** Raises the minimum Dart SDK bound from `sdk: ">=3.5.0 <4.0.0"` to `sdk: ">=3.13.0 <4.0.0"`. Upgrade to Dart 3.13.0+ before updating to this release ([#4305](https://github.com/a2ui-project/a2ui/pull/4305)).
- Regenerate the v0.9 basic catalog bindings and update documentation paths after moving the pre-1.0 catalogs to `catalogs/` ([#4150](https://github.com/a2ui-project/a2ui/pull/4150)).
- Added `MessageProcessor.addCatalog`, which adds a catalog to a processor
  after it is built. `createSurface` messages, renderer function calls and
  `getRendererCapabilities` see the catalog from then on; surfaces created
  before the call keep the catalogs they were created with. A catalog whose id
  the processor already holds is rejected with `A2uiCatalogError`.
  `MessageProcessor.catalogs` lists the added catalog too, and still cannot
  be modified ([#3303](https://github.com/a2ui-project/a2ui/issues/3303),
  [#3304](https://github.com/a2ui-project/a2ui/pull/3304)).
- Resolve component properties that reference `FunctionCall` directly in `GenericBinder`, and (v1_0) coerce inline `oneOf` unions of `boolean`, `DataBinding`, and `FunctionCall` to a boolean as `DynamicBoolean` properties are ([#3809](https://github.com/a2ui-project/a2ui/issues/3809)).
- `MessageProcessor` reports unknown envelope keys, including misspelled message
  types, at the key's JSON Pointer instead of `/version`. Validation error
  details keep dot paths and the message index
  ([#4194](https://github.com/a2ui-project/a2ui/issues/4194)).

## 0.8.0

- **Breaking:** `PayloadValidator` enforces RFC 3986 scheme-prefixed URI syntax (`^[A-Za-z][A-Za-z0-9+.-]*:\S*$`) on string subschemas with `"format": "uri"` (such as `openUrl.args.url`) without mutating `Catalog.toJson()`, rejecting strings lacking a scheme or containing whitespace ([#4173](https://github.com/a2ui-project/a2ui/issues/4173), [#4187](https://github.com/a2ui-project/a2ui/pull/4187)).
- **Breaking:** (v1_0) Update `ComponentCommon` and `Checkable` schemas, `Catalog.toJson()`, `Catalog.validationSchema`, and `ComponentModel.toJson()` to emit `@catalogId`, `@metadata`, `@accessibility`, and `@checks` on v1.0 surfaces, while `PayloadValidator` and `MessageProcessor` gate component `metadata` and `catalogId` envelope handling to v1.0+ surfaces (so pre-1.0 surfaces treat them as ordinary component properties), dual-read legacy bare `catalogId`, `metadata`, `accessibility`, and `checks` when undeclared as custom properties by the component schema, validate `@metadata.extensions` keys as UAX #31 identifiers, reject `null` `@catalogId` / legacy `catalogId`, and reject components specifying both `@`-prefixed and bare forms of the same mixin ([#1376](https://github.com/a2ui-project/a2ui/issues/1376), [#3466](https://github.com/a2ui-project/a2ui/issues/3466), [#3511](https://github.com/a2ui-project/a2ui/issues/3511), [#4012](https://github.com/a2ui-project/a2ui/issues/4012), [#4037](https://github.com/a2ui-project/a2ui/pull/4037), [#4044](https://github.com/a2ui-project/a2ui/pull/4044)).
- Add explicit type annotations to internal local and pattern variables to satisfy the `specify_nonobvious_local_variable_types` analyzer lint on Dart 3.15+ ([#4233](https://github.com/a2ui-project/a2ui/pull/4233)).

## 0.7.0

- **Breaking:** (v0_9) `MessageProcessor` treats a component's `metadata` key
  as an ordinary property on v0.9 surfaces, since v0.9 defines no component
  metadata: it stays in `ComponentModel.properties`, is checked against the
  component's schema only, and `ComponentModel.metadata` stays null. Before,
  it was checked against the v1.0 metadata rules and moved out of the
  properties. To migrate, read `metadata` from `properties` on v0.9
  surfaces, or move to v1.0 for component metadata
  ([#4137](https://github.com/a2ui-project/a2ui/issues/4137),
  [#4140](https://github.com/a2ui-project/a2ui/pull/4140)).
- `MessageProcessor` takes `unifiedOutbound` (`false` by default). When `true`,
  `outboundListener` also receives an `ActionMessage` for each action emitted
  on `model.onAction`, carrying the surface's protocol version; `onAction` and
  `model.onAction` still fire. Setting `unifiedOutbound: true` without an
  `outboundListener` throws `ArgumentError`
  ([#4015](https://github.com/a2ui-project/a2ui/issues/4015),
  [#4079](https://github.com/a2ui-project/a2ui/pull/4079)).
- (v1_0) Function calls inside `${...}` template expressions of `formatString`
  now inherit the `catalogId` that the enclosing `formatString` call resolved
  to (preserving reserved `@`-prefixed system calls such as `${@index()}` as
  catalogless), so nested template calls resolve against `formatString`'s
  catalog on defaultless surfaces and when the surface defines a different
  default `catalogId`
  ([#3727](https://github.com/a2ui-project/a2ui/issues/3727),
  [#4029](https://github.com/a2ui-project/a2ui/pull/4029)).
- (v1_0) Ignore `$`-prefixed JSON Schema keywords (such as `$comment` and `$defs`) when checking shorthand function parameter map keys against Unicode UAX 31 in `Catalog.fromJson` ([#3831](https://github.com/a2ui-project/a2ui/pull/3831)).
- (v1_0) The common types `IndexSystemFunction` schema declares `"returnType": "number"`, like catalog functions do ([#3725](https://github.com/a2ui-project/a2ui/issues/3725), [#4025](https://github.com/a2ui-project/a2ui/pull/4025)).

## 0.6.0

- Rename `Catalog.toLegacyInlineCatalog()` to `Catalog.toV09InlineCatalog()`.
  `toLegacyInlineCatalog()` remains as a deprecated alias
  ([#4006](https://github.com/a2ui-project/a2ui/pull/4006)).
- **Breaking:** (v1_0) `PayloadValidator.validateComponent`, and
  `MessageProcessor` for calls into another catalog, reject a call to a
  function whose `allowedCallers` is `agentOnly` in a property binding, a
  check or an action, or nested in one, since only an agent's
  `callRendererFunction` may call one. `PayloadValidator.validateFunctionArgs`
  rejects one when given a `componentId`. A call nested in the arguments of a
  `callRendererFunction` is a renderer call too, so `MessageProcessor` rejects
  one there as well. The error matches the one `Catalog.invoke` reports when
  such a call is evaluated. v0.9 catalogs are not affected. To migrate, bind
  only `rendererOnly` or `rendererOrAgent` functions in components
  ([#3534](https://github.com/a2ui-project/a2ui/issues/3534),
  [#4008](https://github.com/a2ui-project/a2ui/pull/4008)).
- (v1_0) `MessageProcessor` checks a call nested in the arguments of a
  `callRendererFunction` that names no `catalogId` against the default catalog
  of the surface the message names, where the renderer runs it, rather than
  the call's own catalog, and rejects one on a surface with no default
  catalog. `checkRendererFunctionCall` looks the surface up in `model`; with
  its new `assumesSurface`, or for a surface `model` lacks, such a call passes
  if some catalog declares the function and the renderer may make the call.
  A nested call may not require a user activation unless the message is
  handled with one, nor hold a null `catalogId` or `args`, nor call `@index`,
  since the arguments are resolved outside any list template. A data binding
  in the arguments must hold only a string `@path`.
  `PayloadValidator.validateFunction` takes `catalogIsDefault`, which, when
  false, leaves such calls to the caller
  ([#3534](https://github.com/a2ui-project/a2ui/issues/3534),
  [#4008](https://github.com/a2ui-project/a2ui/pull/4008)).
- (v0_9) Restore `listStyle` property to basic catalog `List` component schema ([#3956](https://github.com/a2ui-project/a2ui/pull/3956)).
- `RpcHandler.dispose` takes an optional reason, which each cancelled call's
  error message names. `SurfaceModel` and `MessageProcessor` take
  `maxAgentCallCacheEntries` (256 by default), the number of settled agent
  call answers a surface keeps; the oldest answer is evicted first, and calls
  still in flight don't count
  ([#3861](https://github.com/a2ui-project/a2ui/pull/3861)).
- (v1_0) Added `AgentFunction` (`AgentFunction(...)`, `AgentFunction.fromApi`,
  `withHandler`), `AgentFunctionContext` and `AgentFunctionHandler`, for
  catalog functions that run on the agent, with `Catalog.agentFunctions`,
  `Catalog.rendererFunctions`, `Catalog.copyWith(agentFunctions: ...)` and
  `A2uiRpcError.custom` ([#3536](https://github.com/a2ui-project/a2ui/issues/3536), [#3861](https://github.com/a2ui-project/a2ui/pull/3861)).
  A catalog with agent functions throws `A2uiCatalogError` when an agent
  function's local `$defs` defines a name differently from the catalog's
  `$defs` or from another agent function's local `$defs`.
- (v1_0) Added `RpcErrorCode.tooManyPending` (`TOO_MANY_PENDING`), which
  `a2ui_agent`'s `RendererFunctionCalls` reports when an agent has too many
  calls to renderer functions pending
  ([#3535](https://github.com/a2ui-project/a2ui/issues/3535)).
- `GenericBinder` treats an object schema without an `Action` reference as an
  inline action only when its only property is `event` or `functionCall`, as
  in the specification's `Action`, and never treats a component's own schema
  as one. A component that declares an `event` property, or a list whose items
  declare one, now gets those values as written instead of action closures
  ([#4086](https://github.com/a2ui-project/a2ui/issues/4086),
  [#4087](https://github.com/a2ui-project/a2ui/pull/4087)).

## 0.5.0

- **Breaking:** The basic catalog `regex` function now validates patterns
  against the portable A2UI regex subset and static safety rules, compiles them
  in Unicode mode, and rejects input values longer than 4,096 code points as
  non-matching (`parseRegexSubset`, `checkRegexSafety`, `analyzeRegex`,
  `compileGuarded`, `maxRegexPatternCodePoints`, `maxRegexValueCodePoints`). To
  migrate, rewrite patterns that use lookbehind, backreferences, named groups,
  `\p{...}`, inline flags, or nested/overlapping unbounded quantifiers to the
  portable subset ([#3854](https://github.com/a2ui-project/a2ui/pull/3854)).
- **Breaking:** (v1_0) The basic catalog `TextField` requires `value`, as
  the other input components do, so a `TextField` without one fails
  validation instead of accepting input that never reaches the data model.
  To migrate, bind `value` to a data model path, such as
  `{"@path": "/form/email"}`. The path does not have to exist yet
  ([#3830](https://github.com/a2ui-project/a2ui/issues/3830), [#3868](https://github.com/a2ui-project/a2ui/pull/3868)).
- **Breaking:** `DynamicBoolean` properties and function arguments now coerce
  any resolved value to a boolean according to the protocol specification (via
  the new `coerceDynamicBoolean` helper): booleans are kept as is,
  `ValidationResult` objects coerce to `valid`, strings coerce to `true` only
  when case-insensitively equal to `'true'` (and `false` for `'false'` and all
  other strings), numbers coerce to `value != 0` (`NaN` is `false`), and
  `null`, absent values, other objects, and arrays coerce to `false`. To
  migrate, pass explicit booleans, non-zero/zero numbers, `'true'`/`'false'`
  strings, or `ValidationResult` maps rather than relying on truthiness or
  `null` pass-through ([#3850](https://github.com/a2ui-project/a2ui/pull/3850)).
- (v1_0) The basic catalog `regex` function's `pattern` description now names the A2UI regex dialect and its safety limits ([#3820](https://github.com/a2ui-project/a2ui/pull/3820)).
- (v1_0) `Catalog.fromJson` now rejects function definitions that set
  `requiresUserActivation: true` when `allowedCallers` is not `'rendererOnly'`
  (such as `'agentOnly'` or `'rendererOrAgent'`) by throwing `A2uiCatalogError`,
  matching the v1.0 catalog definition schema
  ([#3840](https://github.com/a2ui-project/a2ui/pull/3840)).
- `MessageProcessor` writes an inline `createSurface.dataModel` as one
  `DataModel.set` per top-level key (`/<escaped_key>`, escaping `~` as `~0` and
  `/` as `~1` per RFC 6901) instead of a single root `/` write
  ([#3857](https://github.com/a2ui-project/a2ui/pull/3857)).
- **Breaking:** (v1_0) An agent error or timeout (`A2uiRpcError`) in a
  dynamic value, a `checks` rule or an action is reported on
  `SurfaceModel.onError` as `EXPRESSION_ERROR` instead of `EXECUTION_ERROR`,
  as the other SDKs report it. The error still names the `functionCallId`
  and carries the agent's message. To migrate, handle agent failures under
  `EXPRESSION_ERROR` ([#3739](https://github.com/a2ui-project/a2ui/pull/3739)).
- **Breaking:** A local function that throws, or whose `Future` fails, while
  an action runs it (a `functionCall` action, or an `event` action's
  `context` or `userMessage`) is reported as `EXECUTION_ERROR` on every
  protocol version; invalid arguments and refused calls stay
  `EXPRESSION_ERROR`. A function a binding runs is unchanged. To migrate,
  handle failures of action functions under `EXECUTION_ERROR`
  ([#3739](https://github.com/a2ui-project/a2ui/pull/3739)).
- **Breaking:** An `event` action whose `context` or `userMessage` calls a
  function, on any protocol version, is dispatched once those calls settle,
  on a later microtask, through the new `DataContext.resolveActionAsync`.
  The entries are evaluated one after another, and the arguments inside an
  entry together; from v1.0, if one fails, the later ones are not evaluated
  and the action is not dispatched. An action that calls no function is
  still dispatched synchronously. A malformed value in an action is
  reported as `EXPRESSION_ERROR` instead of being thrown. To migrate, do
  not expect such an action on `onAction` within the call that triggered it
  ([#3739](https://github.com/a2ui-project/a2ui/pull/3739)).
- **Breaking:** `MessageProcessor.dispose()` disposes its surfaces before
  the RPC layer, and `deleteSurface` cancels the surface's pending agent
  calls (the new `RpcHandler.cancelSurfaceCalls`). A cancelled call is not
  reported as an error, and a surface that is deleted or disposed (the new
  `SurfaceModel.isDisposed`) sends no agent call: `SurfaceModel.callAgentFunction`
  fails each with `RpcErrorCode.cancelled`. To migrate, stop treating
  `CANCELLED` errors on teardown as failures
  ([#3739](https://github.com/a2ui-project/a2ui/pull/3739)).
- (v1_0) Agent function fallback routing follows the v1.0 specification
  ([#3415](https://github.com/a2ui-project/a2ui/issues/3415),
  [#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3739](https://github.com/a2ui-project/a2ui/pull/3739)):
  - **Breaking:** A function call whose catalog cannot be resolved (an
    unknown `catalogId`, or no default catalog on the surface) is reported as
    a `CATALOG_ERROR` and is no longer sent to the agent. Only a call to a
    function that its resolved catalog does not have is sent as
    `callAgentFunction`.
  - **Breaking:** A call is sent only where its result can wait: a
    `resolveSignal` binding, a `checks` rule, or an action. A one-shot
    `DataContext.resolveDynamicValue`, an argument of an agent-initiated
    `callRendererFunction`, and a `${...}` part of a `formatString` template
    never send one; a function no catalog implements fails there with
    `EXPRESSION_ERROR` as before routing. To migrate, read agent results
    through `resolveSignal`.
  - The outbound `callFunction` always names the `catalogId` of the catalog
    the call resolved to, also when the call relied on the surface's default
    catalog. Pending calls that differ only in whether they name the default
    catalog share one request.
  - **Breaking:** `MessageProcessor` gives a surface a
    `SurfaceModel.callAgentFunction` only when the surface is v1.0 and the
    processor has an `outboundListener`. Without one, a call to a missing
    function stays a local `EXPRESSION_ERROR` instead of failing with
    `NO_LISTENER`.
  - A function call whose argument reads an agent call that is still pending
    waits for it to settle instead of running with a null argument, in
    bindings, check rules and actions. If an argument's agent call fails,
    the enclosing call does not run, and the failure is reported once. A
    binding remembers a failed call until its arguments change or it is
    mounted again; a cancelled call is not remembered.
  - Settling an agent call re-evaluates only the bindings that read it.
  - A call whose resolved arguments have no JSON form, such as a
    non-finite number, is not sent: it fails locally with an
    `EXPRESSION_ERROR`.
  - A shared agent answer is stored as unmodifiable maps and lists, so one
    reader cannot change it for the others.
- **Breaking:** A function call naming a `catalogId` on a `DataContext`
  created without `invokerForCatalog` is now reported as a `CATALOG_ERROR`
  rather than an `EXPRESSION_ERROR`.
- (v1_0) `PayloadValidator` now validates component type names against UAX #31
  identifier syntax on v1.0+ surfaces
  ([#3856](https://github.com/a2ui-project/a2ui/pull/3856)).
- **Breaking:** Unify the v1.0 protocol version wire value on `'1.0'` (without
  a `'v'` prefix) across message envelopes, `MessageProcessor.getRendererCapabilities`,
  `RpcHandler`, and catalog documents (`A2uiProtocolVersion.v1_0.jsonValue` is
  now `'1.0'`), while accepting `'v1.0'` in `A2uiProtocolVersion.tryParseSemVer`
  and `Catalog.fromJson` ([#3097](https://github.com/a2ui-project/a2ui/issues/3097),
  [#3726](https://github.com/a2ui-project/a2ui/pull/3726)).
- Added extension metadata APIs across `SurfaceModel` (`metadata`, `extensions`, `metadataSignal`, `onMetadataChanged`, `setExtension`, `removeExtension`), `ComponentModel` (`metadata`, `extensions`, `onMetadataChanged`, `setExtension`, `removeExtension`), `ComponentNode` (`metadata: ReadonlySignal<A2uiMetadata?>`), `ComponentApi` (`metadata` parsed and serialized by `Catalog.fromJson()` / `Catalog.toJson()`), and `SurfaceModel.dispatchAction(..., {A2uiMetadata? metadata})` / `NodeAction([ActionDispatchOptions? options])` ([#3103](https://github.com/a2ui-project/a2ui/issues/3103), [#3468](https://github.com/a2ui-project/a2ui/issues/3468), [#3469](https://github.com/a2ui-project/a2ui/issues/3469), [#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)).
- (v1_0) Factored `weight` in the v1.0 basic catalog into `#/$defs/Weight`.
  Component schemas in `BasicCatalog.v1_0`, `Catalog.fromJson` (for leaf
  catalog `$defs`), and `Catalog.resolvedComponentSchemas` inline catalog-local
  `$defs` with `catalogDefRef` markers so in-memory component schemas remain
  self-contained, while `Catalog.toJson()` and `Catalog.validationSchema`
  restore `#/$defs/...` references
  ([#2724](https://github.com/a2ui-project/a2ui/pull/2724)).
- **Breaking:** `MessageProcessor.catalogs` cannot be modified: it is a copy
  of the list the processor was created with, and adding to it throws
  `UnsupportedError`. Add a catalog with `addCatalog`
  ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `MessageErrorMapper`, `SurfaceGroupModel.onError`, and
  `MessageProcessor.processMessagesWithErrors` for mapping `A2uiError`
  exceptions into structured wire-format `ErrorMessage` envelopes, and
  populated structured `A2uiErrorDetail` entries on `PayloadValidator`
  component and function validation failures.
- `GenericBinder` and `ValidationResult.fromEvaluation` (`explicitMessage`) now
  apply an explicit `CheckRule.message` on an evaluated check over the default
  message of a failing `ValidationResult` returned by a check function, while
  preserving `ValidationResult.message` on path-bound checks
  ([#3583](https://github.com/a2ui-project/a2ui/pull/3583)).
- `MessageProcessor.processMessages` and `processMessagesAsync` take a
  `validationConfig` for one call, which replaces the processor's own while
  the call checks and applies its messages. An agent that checks its messages
  against a renderer's processor passes the checks it makes, whatever config
  the renderer was created with ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `Catalog.derive`, which builds a catalog with a new id from the
  entries of an existing one that `components` and `functions` name and the
  new entries in `addComponents` and `addFunctions`. The new catalog keeps
  the source's protocol version, theme and document layout, and not its
  `$id`, title, description or instructions, which describe the source; pass
  its own `instructions`. A name the source has no entry of throws
  `A2uiCatalogError` ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Fixed: `PayloadValidator` checks the string formats `json_schema_builder`
  validates (`date`, `time`, `date-time`, `email`, `ipv4`, `ipv6`). A catalog
  property that declares one of these formats is now enforced; previously the
  format was ignored. A literal `min` or `max` on the basic catalog's
  `DateTimeInput` now validates; previously it matched all three branches of
  the `oneOf` that tells them apart and was always rejected
  ([#3123](https://github.com/a2ui-project/a2ui/issues/3123)).

## 0.4.0

- **Breaking:** Removed cross-catalog `$ref` resolution across peer
  catalogs ([#3232](https://github.com/a2ui-project/a2ui/issues/3232),
  [#3575](https://github.com/a2ui-project/a2ui/pull/3575)). A catalog's
  schemas resolve only against its own document and `common_types.json`
  again:
  - Removed `Catalog.withPeerCatalogs`, `Catalog.peerCatalogs` and
    `linkCatalogs`.
  - Removed the `peers` argument of `resolveSchemaRefs` and the fourth `peers`
    argument of `inlineLocalRefs`.
  - `MessageProcessor` no longer links copies of the catalogs passed to it;
    `MessageProcessor.catalogs` holds the catalogs as given.
  - `Catalog.fromJson` throws `A2uiCatalogError` for a v1.0 catalog holding a
    `$ref` to a document other than `common_types.json` or the catalog itself
    (`catalog.json`), such as `basic_catalog.json#/components/Text`, and never
    fetches it. Copy the referenced definitions into the catalog's own
    `$defs` instead.
- `argumentErrors`, the argument check of `Catalog.invoke` and of a
  `callRendererFunction`, checks a `ValidationResult` argument as its JSON
  object instead of throwing `StateError`, and on a catalog for v1.0 or later
  accepts one, or any object with a boolean `valid`, in a boolean position, so
  `and`, `or` and `not` over validation rules run.
- A component's `accessibility.hidden` resolves as a dynamic value, as its
  `label` and `description` do, so it reaches `node.props` as a binding to
  its value, and a `hidden` bound to a data path follows the data.
- `regex` with an invalid pattern puts the parse message in the error's
  `details` instead of the `FormatException` object, so the error encodes as
  JSON.
- **Breaking:** Error and warning listeners run after the call that found
  the problem returns, never during it, so a listener may update UI state
  directly. Delivery is a microtask later. A test that checks what a
  listener collected right after `processMessages`, `NodeResolver()`, a
  data model write or `dispatchError` must first
  `await Future<void>.delayed(Duration.zero)`, or `await tester.pump()` in a
  widget test.
- From v1.0, `Catalog.invoke` reads a `ValidationResult` (or a map carrying a
  `valid` key) that a function argument resolves to by its validity wherever
  the function's argument schema types that argument as `DynamicBoolean`, as
  the specification defines the type. This applies to every `DynamicBoolean`
  argument, in the basic catalog and in custom catalogs, so `formatNumber`'s
  `grouping` and a custom function's boolean parameters read a failing
  validation as `false`, and such an argument no longer fails the argument
  schema check. Catalogs below v1.0, whose validation functions return
  booleans, are unchanged.

- Added `SurfaceComponentsModel.insertComponent`, which adds a component at
  a given position in the model's order rather than at the end, for putting
  a component back where it was, and `insertComponents`, which adds several
  at their positions in one pass over the model.
- Added `SurfaceGroupModel.detachSurface`, which removes a surface from the
  group without disposing of it and returns it. Listeners see it as a
  deletion; `addSurface` can put the same object back, as when a deletion is
  undone.
- Added `SurfaceComponentsModel.saveReferenceFields` and
  `restoreReferenceFields`, which save and put back the fields the model
  reads child references through, which `MessageProcessor` replaces on each
  `updateComponents`, so undoing an update can restore them too.
- Extracted `ComponentGraphBound` for incremental `SurfaceComponentsModel`
  component graph checks and optimized its initial height traversal to linear
  time.
- Under a validation config that defers the graph checks, `MessageProcessor`
  checks the `allowedParents` and `allowedChildren` constraints of an
  `updateComponents` against only the edges it changes, so a container whose
  catalog declares `allowedChildren`, receiving one child per message, is no
  longer checked against all of its children each time. The errors raised are
  unchanged.
- Exported `checkPathsAndRecursion`, the check of data-model paths and
  nesting depth that `MessageProcessor` runs on each message under a
  validation config. Its new `grownFrom` argument takes an earlier form of
  the message that passed the check, and a list or map the two hold at the
  same place is not checked again, so a message that grows as it streams is
  checked for what it gained.
- Exported `checkDuplicateComponentIds`, which throws `A2uiIntegrityError`
  when a batch of components names the same id twice, or names an id of an
  earlier batch of the same message.

## 0.3.0

- `Catalog.commonTypesSchema` and the bundled `common_types` schemas list
  `description` after `type`, following the reordered specification files.
- **Breaking:** Renamed `A2uiClientAction` and `A2uiClientError` to
  `A2uiRendererAction` and `A2uiRendererError`.
- **Breaking:** Renamed `MessageProcessor.groupModel` to
  `MessageProcessor.model` and removed the `MessageProcessor.process` alias for
  `processMessages`.
- **Breaking:** Renamed `DataContext.resolveSync` and `resolveListenable` to
  `resolveDynamicValue` and `resolveSignal`, and added
  `resolveSignalWithPending`. `DataContext` adds `protocolVersion`
  (`A2uiProtocolVersion?`), `atLeastV10` (true for v1.0 and every later
  version) and `usesDirectives`.
- **Breaking:** Renamed `EventListenable<T>` to `EventSource<T>` and replaced
  `addListener` / `removeListener` with `EventSource.subscribe`, returning a
  `Subscription` with an idempotent `unsubscribe()` method. Added
  `DataModel.subscribe<T>`, returning a `DataSubscription<T>` (which implements
  `Subscription`).
- **Breaking:** `PayloadValidator` derives its rules and `common_types.json`
  document from `catalog.protocolVersion`, and gains a `config` parameter
  (`ValidationConfig`). `PayloadValidator.commonTypesFor(A2uiProtocolVersion)`
  returns the embedded `common_types.json` document of a version. Adds
  `ValidationConfig.allowUnknownElements`, `A2uiValidationError.surfaceId`,
  and `ComponentApi.allowedParents` / `allowedChildren`. Removed
  `A2uiValidationError.details` and `MinimalCatalog`.
- Adds dependencies on `package:intl` (`^0.20.0`) and `package:logging`
  (`^1.3.0`).
- **Behavior change:** Self-referential and cyclic component references now
  throw `A2uiIntegrityError` (`INTEGRITY_ERROR`) instead of
  `A2uiRecursionError` (`RECURSION_ERROR`), reserving `A2uiRecursionError` for
  exceeding the maximum component traversal depth (`maxDepth`) or
  function-call nesting depth (`maxFunctionCallDepth`).
- Export `GenericBinder`, `Behavior`, `BehaviorNode`, `resolveSchemaRefs`, and
  `inlineLocalRefs` from `package:a2ui_core/a2ui_core.dart`.
- Resolve cross-catalog `$ref` pointers across peer catalogs in
  `resolvedComponentSchemas`, `validationSchema`, `refMap`, `PayloadValidator`
  and `MessageProcessor`:
  - `Catalog.withPeerCatalogs` returns a new linked catalog whose
    `Catalog.peerCatalogs` lists the given peers (and the catalog a pruned
    peer was derived from); the receiver is not changed. The linked copy is a
    `Catalog` even when the receiver is a subclass.
  - `linkCatalogs` returns linked copies of the catalogs it is given, each
    linked with the others and with the optional `extraPeers`. A catalog whose
    document holds no `$ref` into another catalog document is returned as it
    is.
  - `MessageProcessor` links copies of the catalogs passed to it and holds
    those copies in `MessageProcessor.catalogs`; the catalogs passed in, such
    as a shared basic catalog, are not changed.
  - A `$ref` names the peer whose `catalogId` or `$id` equals its document
    part, or of which one is a path suffix of the other, and failing that the
    peer with the same file name. A bare `catalog.json`, or a path ending in
    `/catalog.json` that no peer matches exactly, names the catalog itself.
  - `resolveSchemaRefs` takes an optional `peers` argument and
    `inlineLocalRefs` an optional fourth `peers` argument: the documents
    cross-catalog references resolve against.

- `Catalog.fromJson` validates shorthand `parameters` map keys against UAX #31
  in v1.0 mode and wraps shorthand parameter maps in an object schema.
- `CallRendererFunctionMessage` and `CallRendererFunctionOp` accept an optional
  `surfaceId` (`String?`). When provided, `MessageProcessor` evaluates the
  function call against that surface's root `DataContext` (returning
  `INVALID_FUNCTION_CALL` if no such surface exists); when omitted, the call
  executes against an isolated empty root data model.
- `Catalog.fromJson` merges a component's `allOf` pieces from least to most
  specific, so a property the component defines itself overrides the same
  property from a mixin or local definition
  ([#3053](https://github.com/a2ui-project/a2ui/issues/3053)).
- `DataContext` adds `parent`, `index`, `childContext(path, {index})`, and
  `subscribeDynamicValue<T>`, which returns a `DataSubscription<T>`. `nested` now
  returns a child context linked to its parent. In v1.0 contexts, the
  `@index` system function returns the enclosing template item's index plus
  an optional `offset`, and throws `A2uiValidationError` outside a collection
  template. Dynamic values nested deeper than `maxDynamicValueDepth` (1000)
  fail with `A2uiExpressionError`. `DataModel` adds `has(path)`.
- `NodeResolver` links each node's data context to its parent node's context
  and gives template children their item index. `ComponentNode.context`
  exposes the node's `ComponentContext` (null for placeholders), which the
  package barrel now exports, and
  `NodeResolver` accepts an optional `catalog:` that must be the surface's
  default catalog. `ChildNode` adds `index` for template-expanded entries.
- **Behavior change:** A data binding to a path missing from the data model
  emits one `MISSING_DATA_BINDING` warning per path on `SurfaceModel.onWarning`.
  `NodeResolver` delivers these after the tree update commits, and
  `ComponentContext` takes an `onMissingData` reporter to override delivery.
- **Behavior change:** `GenericBinder` binds the `accessibility` envelope
  property's `label` and `description` as dynamic strings on every component,
  including components whose schema does not declare `accessibility`.
- **Behavior change:** Template `ChildList`s in v1.0 surfaces bind their
  `path` with the v1.0 `@path` key, so v1.0 templates expand.
- Added `Catalog.protocolVersion` (`A2uiProtocolVersion?`) and
  `Catalog.instructions`. `Catalog.fromJson` reads the document's value as a
  semantic version (`1.0`, `v1.0` and `1.0.0` all name v1.0; pre-release and
  build suffixes are ignored), takes an `A2uiProtocolVersion` fallback for
  documents that declare none, and throws `A2uiCatalogError` for a value it
  cannot parse or a version this SDK does not implement. `toJson` and
  `validationSchema` write the version back as the bare form the catalog
  definition schema requires (`1.0`, not `v1.0`) and, from `1.0`, name
  functions under `@call` instead of `call`. `validationSchema` requires
  `args` only for functions with required parameters. `A2uiProtocolVersion`
  adds `semverValue` and `tryParseSemVer`.
- The package now embeds both `specification/v0_9/json/common_types.json` and
  the updated `specification/v1_0/json/common_types.json`. `CommonSchemas` gains
  `dynamicNumber`, `dynamicStringList`, `dynamicValue`,
  `accessibilityAttributes`, `checkRule` and `componentCommon`, and the new
  `CommonSchemasV1` holds the v1.0 shapes keyed on `@path` and `@call`; its
  `dynamicValue` rejects literal objects with reserved single-`@` keys.
- **Behavior change:** envelope keys (`id`, `component`, `catalogId`, plus
  `accessibility` and `metadata` from v1.0) are stripped from every component,
  and from its schema's requirements, before the schema check, unless the
  component schema declares them; `Catalog` leaves `id`, `component` and
  `catalogId` out of its component schemas, so those are always stripped. A
  closed (`additionalProperties: false`) schema using `allOf` now validates,
  a component that names its catalog passes a closed schema, and v1.0
  component `metadata` is never rejected for being undeclared; from v1.0,
  `accessibility` and `metadata` the schema doesn't declare are checked
  against `ComponentCommon`. A `catalogId` must still be a string.
- **Behavior change:** composition constraints. `allowedParents` and
  `allowedChildren` in a catalog are enforced by `MessageProcessor`, with the
  surface (`Surface`) as the implicit parent of the surface's root id;
  violations throw `A2uiValidationError` with code `UNALLOWED_PARENT` or
  `UNALLOWED_CHILD`, the `surfaceId`, and a JSON Pointer `path` into the
  message when the offending parent arrived in it.
- **Behavior change:** `validateComponent` checks every nested function call
  against the catalog's schema for it, keyed on `@call` for v1.0 catalogs and
  `call` below that, and rejects calls passing more than 1000 arguments (also
  checked when `DataContext` evaluates a call). For v1.0 catalogs, a call to a
  function the catalog does not declare passes with its arguments unchecked
  when `ValidationConfig.allowUnknownElements` is true (or when targeting a foreign
  catalog with `catalogId`), because a renderer forwards it to the agent; otherwise
  an unknown function is rejected.
- **Behavior change:** v1.0 catalogs require UAX #31 identifiers for component
  ids, component and property names, function names and argument names, and
  `createSurface.metadata.extensions` keys, reject `@`-prefixed function names in
  `Catalog.fromJson` (reserving `@` for system functions such as `@index`), and
  reject objects with unrecognized single-`@` keys (code `INVALID_RESERVED_KEY`);
  `@@name` remains an escaped literal key.
- **Behavior change:** a `$ref` into a document the SDK holds that names
  nothing now throws
  `A2uiCatalogError("Unresolvable schema reference: '<ref>'")` instead of
  silently leaving the subschema unconstrained, and pointers follow array
  indices (`#/$defs/X/oneOf/0`). A local `#/$defs/<Name>` the catalog does not
  define falls back to `common_types.json`. A shared type that only the other
  protocol version's `common_types.json` defines (such as the v1.0 `Child` in
  a catalog that declares no version) resolves against that document; types
  both versions define, such as `DataBinding` and `FunctionCall`, always
  resolve against the catalog's own version, so a v0.9 catalog does not accept
  `@path` or `@call` shapes. `resolveSchemaRefs` reads only a document named
  exactly `catalog.json`, or a path ending in `/catalog.json`, as the catalog
  itself, and only `common_types.json`, or a path ending in
  `/common_types.json`, as the common types. A reference to any other document
  that no peer catalog matches, such as `other.json#/components/X` or
  `mcp_catalog.json#/...`, throws `A2uiCatalogError` as well, so
  `PayloadValidator` reports it rather than accepting any value.
- Validation errors carry JSON Pointer `path`s and per-error `errors` details;
  a dangling reference reports `/components/<index>/children/<n>`.
- Added `MessageProcessor.getRendererCapabilities(CapabilitiesOptions)`,
  which returns an `A2uiRendererCapabilities` with one entry per requested
  version and raises `A2uiValidationError` for an empty version list. Inline
  catalogs use the legacy shape below v1.0 and the catalog document from
  v1.0.
- **Breaking:** `A2uiVersionCapabilities.toJson` takes a required `version`
  and shapes inline catalogs for it; `A2uiRendererCapabilities.toJson` and
  `getRendererCapabilities` use the same code.
- **Behavior change:** Legacy inline catalogs are derived from
  `Catalog.validationSchema`, so a component's properties and required list
  match the catalog document (which merges `allOf` members). `id` and
  `component` are left to the `ComponentCommon` envelope, bundled common-type
  refs become `common_types.json#/$defs/...` refs again, other local refs are
  inlined when they resolve and dropped otherwise, and function entries carry
  `description`.
- **Breaking:** Removed `MessageProcessor.getClientCapabilities` and
  `getClientDataModel`. Use
  `getRendererCapabilities(CapabilitiesOptions(versions: [A2uiProtocolVersion.v0_9], includeInlineCatalogs: ...)).toJson()`
  and `getRendererDataModel()`.
- **Behavior change:** `getRendererDataModel` takes an optional `version`.
  With one, it returns only the surfaces compatible with that version. Without
  one, it reports the version the surfaces share, defaults to `v1.0` when none
  records a version, and raises `A2uiValidationError` when the surfaces record
  different versions. It returns `Map<String, Object?>?`.
- Added the RPC layer: `RpcHandler` sends `callAgentFunction` messages
  through an `OutboundMessageListener` and settles them from
  `agentFunctionResponse`, and answers `callRendererFunction` with a
  `rendererFunctionResponse`. `CallOptions` sets a call's `functionCallId`,
  `timeout`, envelope `version` and `CancellationSignal`; `ExecutionContext`
  says whether an inbound call runs within a user activation. `RpcErrorCode`
  lists the protocol's codes and `A2uiRpcError` carries one with the
  `functionCallId` and any agent-reported details. An inbound call is refused
  with `INVALID_FUNCTION_CALL` when its catalog or function is missing, the
  catalog's protocol version does not match the message's, the function is
  `rendererOnly`, it requires a user activation the call lacks, or its
  arguments fail the schema; a function that throws answers `EXECUTION_ERROR`.
- `MessageProcessor` owns an `RpcHandler` as `rpc`, takes an
  `outboundListener` (`OutboundMessageListener`) for the messages it sends
  and a `defaultTimeout` for outbound calls, mirrors `callAgentFunction`, and
  adds `dispose`, which cancels pending calls and disposes every surface.
  **Behavior change:** `callRendererFunction` and `agentFunctionResponse`
  messages are now executed rather than ignored. `processMessages` and
  `processMessagesAsync` take `isUserActivated`; the latter completes once
  every `callRendererFunction` in the payload has been answered.
- `FunctionApi` adds `allowedCallers` (`AllowedCallers.rendererOnly`,
  `agentOnly` or `rendererOrAgent`, default `rendererOnly`) and
  `requiresUserActivation`, read by `Catalog.fromJson` from both function
  forms. `declaredAllowedCallers` and `declaredRequiresUserActivation` hold
  what the definition states, null when it states nothing, and `toJson` and
  `validationSchema` emit a value only when it is declared, even when it is
  the default.
  `BasicFunction` carries them, so `BasicCatalog.v1_0().functions['openUrl']`
  requires a user activation.
- On a v1.0 surface, a function call that no available catalog implements
  (an unknown catalog, no default catalog, or an unknown function; never an
  argument or execution failure) is sent to the agent as `callAgentFunction`
  through the new `SurfaceModel.callAgentFunction` (`AgentFunctionCaller`)
  hook, which `MessageProcessor` wires to its `RpcHandler`. A dynamic value
  resolves to null until the response arrives and then updates; a `checks`
  rule that is waiting is left out of `isValid`, `validationErrors` and
  `validationResults`, and the resolved props gain `validationPending`, true
  while any rule waits. An action awaits the agent's result. An agent error
  or timeout (`A2uiRpcError`) is reported on `SurfaceModel.onError` as
  `EXECUTION_ERROR` with the `functionCallId`, and a non-RPC listener
  exception in a dynamic value or check as `EXPRESSION_ERROR`; the value
  stays null and a waiting rule then fails with its message. v0.9 and v0.9.1
  surfaces keep reporting `EXPRESSION_ERROR`. `A2uiCatalogResolutionError`, a
  subclass of `A2uiCatalogError`, is what `SurfaceModel.resolveCatalog` and
  `Catalog.invoke` throw for such a lookup miss.
- `DataContext` adds `isUserActivated`, `withUserActivation()`,
  `evaluateFunctionCall` (what an action runs: locally when possible,
  otherwise through the agent), `isPendingAgentCall` and
  `resolveSignalWithPending` (returning a signal of `DynamicValueState`),
  and takes `callAgentFunction` (`AgentFunctionCaller`).
  `CatalogInvokerExtension.argumentErrors` returns a function's argument
  schema failures without throwing. **Behavior change:** `Catalog.invoke`
  refuses a function that is `agentOnly`, or one with `requiresUserActivation`
  unless the context is user activated. The binder runs actions with
  `withUserActivation()`, so `openUrl` works from an action and is refused
  from a dynamic value.
- Added `MessageProcessor.forAgent`, which an agent checks its own outbound
  payloads with. It takes the negotiated `CatalogApi`s, holds each function
  as a signature that cannot be invoked, and validates under
  `ValidationConfig.strict` by default. It checks a `callRendererFunction`
  instead of running it, and throws `A2uiValidationError` where a renderer
  would answer it with an error.
- Added `MessageProcessor.checkRendererFunctionCall`, which checks a
  `callRendererFunction` as `forAgent` does without looking up its surface,
  for an agent that checks a call on its own, such as one it streams.
- Added `PayloadValidator.validateFunctionCallFields`, which rejects a field
  that `FunctionCall` does not allow on a call written on its own.
- Exported `checkDuplicateComponentIds`, the check `MessageProcessor` runs on
  each batch of components, for an agent that checks one message's
  components in several batches as they stream. Its `earlier` argument
  takes the ids of the earlier batches.
- A `MessageProcessor` whose `validationConfig` allows dangling references,
  and orphan components or a missing root, as an agent checking a payload
  that is still arriving does, checks each `updateComponents` without
  walking the whole surface. The surface's component model keeps a bound on
  its chains of references, and walks only the components the update
  reaches when the bound shows the surface has no cycle and no chain past
  the depth limit; otherwise it walks the whole surface as before, so the
  same updates fail with the same errors. A processor also skips the
  composition checks when no catalog its surface draws on declares
  `allowedParents` or `allowedChildren`.
- Added `AgentToRendererMessage.typesFor`, the message types an agent may
  send in a protocol version.
- **Breaking:** `MessageProcessor` routes each message through the
  `VersionAdapter` for the version it declares, so one processor holds v0.9,
  v0.9.1 and v1.0 surfaces side by side. The required `protocolVersion`
  parameter and field are replaced by an optional `defaultVersion`.
- **Breaking:** `processMessages` and the new
  `processMessagesAsync` take `Object?`: raw decoded JSON (a lone envelope, a
  list of envelopes or the `{messages: [...]}` wrapper) or parsed messages
  (`AgentToRendererMessagePayload`, one `AgentToRendererMessage`, or a list of
  them). Every message is parsed before any is applied.
- **Behavior change:** `createSurface` raises `A2uiCatalogError` when its
  catalog declares a `protocolVersion` incompatible with the message's
  version. A catalog that declares none is pre-v1.0: accepted by a v0.9 or
  v0.9.1 message and rejected by a v1.0 one.
- **Behavior change:** a v1.0 `createSurface` writes its inline `dataModel` as
  one root write, then applies its inline `components` (checked as one batch
  before the surface is added, so a batch that fails creates nothing).
  Without a `catalogId` it creates a surface with no default catalog; there
  is no fallback to the processor's catalogs. A v0.9 `createSurface` without
  a `catalogId` is rejected, as the v0.9 schema requires one.
- `SurfaceModel.protocolVersion` is the version of the message that created
  the surface, so `DataContext.atLeastV10` follows each surface's own version.
- New `InternalOperation` (`CreateSurfaceOp`, `UpdateComponentsOp`,
  `UpdateDataModelOp`, `DeleteSurfaceOp`, `CallRendererFunctionOp`,
  `AgentFunctionResponseOp`), `VersionAdapter`, `V0_9Adapter` (v0.9 and
  v0.9.1), `V1_0Adapter`, and `VersionAdapterRegistry`, which
  `MessageProcessor` takes as `adapterRegistry`.
- `Catalog` becomes a lossless model of a catalog document.
  `Catalog.fromJson` keeps each component's schema as written in
  `ComponentApi.schema` (with `allOf` mixins, local `#/$defs/...` and
  `common_types.json` references, descriptions and closure keywords intact;
  `allowedParents` and `allowedChildren` move to their fields) and each
  function's definition as written in the new `FunctionApi.definition`
  (`FunctionImplementation` takes and forwards it too), from which
  `argumentSchema`, `returnType` and the other fields are read, and reads
  the rest of the document into fields: `schemaDialect` (`$schema`),
  `schemaId`, `title`, `description`, `protocolVersion`, `instructions`,
  `themeSchema`, and `definitions` (the shared `$defs`). Keys it does not
  model, the form of `functions` (map or list) and where the theme lives are
  kept too.
- **Breaking:** `ComponentApi.schema` of a component read by
  `Catalog.fromJson` is now the definition as written, with its `allOf`
  mixins, references and envelope properties kept, rather than the
  flattened schema. Read `Catalog.resolvedComponentSchema(name)` or
  `Catalog.resolvedComponentSchemas` for the flattened schema renderers and
  validators used before.
- **Behavior change:** `Catalog.components` and `Catalog.functions` are
  unmodifiable, and so are the component, function and theme schemas of a
  catalog read by `Catalog.fromJson`, so the cached `toJson`,
  `validationSchema` and `resolvedComponentSchemas` cannot go stale. Use
  `copyWith` or `withFunctions` for a changed catalog.
- `Catalog` adds `toJson`, which assembles the catalog document from the
  model, so `Catalog.fromJson(document).toJson()` equals `document` up to key
  order (excluding components and functions omitted from `anyComponent.oneOf`
  and `anyFunction.oneOf`). The `anyComponent` and `anyFunction` unions are
  computed from the components and functions; references are left as written. It writes the
  `protocolVersion` as the document declared it, and `catalogId` only when
  the document declared one. A catalog built in code is written in the
  shape of its `protocolVersion`, with each component schema as defined,
  and so is a function without a `definition`.
  The document is built once per catalog and each call returns a copy.
- `Catalog` adds `resolvedComponentSchemas` and `resolvedComponentSchema`,
  each component's schema with its mixins merged, local references inlined
  and envelope properties left out: what renderers bind and validators
  check. Each is computed once per component.
- The `Catalog` constructor takes `definitions`, `schemaDialect` and
  `declaresProtocolVersion`. `copyWith` keeps the `definitions` except one
  that only removed entries referenced.
- `Catalog.fromJson` takes a `catalogId`, used as the catalog's id in place
  of the declared one, so a document that declares none, such as the
  published v0.8 basic catalog, can be loaded.
- `Catalog` adds `withFunctions`, which returns a copy with functions of
  another `FunctionApi` type, such as `FunctionImplementation`s, and keeps
  the document fields and `definitions` that `toJson` and
  `validationSchema` read.
- `Catalog` adds `validationSchema`, the self-contained schema used to
  validate messages. Its standard `$defs` follow the catalog's
  `protocolVersion`: the v1.0 common types from `1.0`, the v0.9 ones below.
- `catalogSchema` is deprecated; use `validationSchema`.
- **Behavior change:** the schema `validationSchema` (and so `catalogSchema`)
  returns now matches the other SDKs:
  - It carries `$schema`, `catalogId`, the `protocolVersion` the catalog
    declares as a bare semantic version (not a fallback passed to
    `fromJson`), `instructions`, `components`, `functions` and `$defs`. The
    catalog's `$id`, `title` and `description` are left to `toJson`.
  - Every reference is local: references to `common_types.json` in function
    arguments, and the standard `FunctionCall`'s reference to
    `catalog.json#/$defs/anyFunction`, point into its own `$defs`. A catalog
    without functions gets an `anyFunction` that matches nothing, and from
    `1.0` the union lists only the catalog's functions. A deep pointer
    into the common types, such as `DynamicString/oneOf/0`, keeps its full
    path.
  - A component property or function argument that references one of the
    catalog's own `$defs`, such as `#/$defs/PositiveInt`, keeps the
    reference, and the definitions it reaches are copied into `$defs`; a
    standard definition of the same name takes precedence. Mixins reached
    through `allOf` are still flattened into the component.
  - A reference to a standard definition, including each component's `id`
    and a reference that was already local, such as `#/$defs/DynamicString`
    in function arguments, takes that definition's description when it has
    none of its own. Flattened `ComponentCommon` and `Checkable` envelopes
    use the common types descriptions, and from `1.0` a `ComponentCommon`
    mixin also contributes the standard `metadata` property.
  - Components carry `id` in every version, and non-empty `allowedParents`
    and `allowedChildren`.
  - Below `1.0`, components and function entries are closed with
    `unevaluatedProperties` (the authored value, else `false`). From `1.0`,
    function entries take the published v1 shape (a top-level `returnType`,
    and `allowedCallers` and `requiresUserActivation` when they differ from
    the defaults or the document declares them), and neither function
    entries nor components are closed unless authored, because the
    protocol's envelopes close them. Object `args` are closed in every
    version.
  - A theme that sets neither `additionalProperties` nor
    `unevaluatedProperties` is open (`additionalProperties: true`).
- `BasicCatalog.v0_9()` reports protocol version `v0.9`.
- `Catalog` adds `toLegacyInlineCatalog`, the inline catalog shape that
  renderer capabilities send below v1.0, derived from `validationSchema` as
  described below. Function parameters and the theme are written as defined,
  without the closing keywords `validationSchema` adds.
- `BasicFunction` takes `description`, `allowedCallers` and
  `requiresUserActivation`, and the basic catalog's functions carry their
  published `description`.
- **Behavior change:** from v1.0, inline catalogs in renderer capabilities are
  the catalog documents `Catalog.toJson` returns, rather than a copy of the
  bundled validation schema. Below v1.0 they are `toLegacyInlineCatalog`.
- `SurfaceModel` adds `metadata`, from v1.0 `createSurface`.
- **Breaking:** `SurfaceModel.catalog` is replaced by a nullable
  `defaultCatalog`, and the constructor's `catalog:` argument by
  `defaultCatalog:`. `SurfaceModel` adds `availableCatalogs`, `metadata`,
  `onWarning`/`dispatchWarning` (with the new `A2uiWarning`), and
  `resolveCatalog(catalogId, {subject})`, which
  resolves an item's own `catalogId`, then the default, and otherwise throws
  `A2uiCatalogError`: `Catalog not found: <id>. ...` for a catalog the surface
  doesn't have, or `... has no default catalogId.` when the item names none.
  `subject` names the item in the message. There is no fallback to a sole
  catalog. A catalog whose `protocolVersion` is incompatible with the
  surface's throws `A2uiCatalogError` at construction. A catalog without a
  `protocolVersion` is pre-v1.0: a v0.9 or v0.9.1 surface accepts it and a
  v1.0 or later surface rejects it.
- **Behavior change:** `NodeResolver`, `GenericBinder` and `DataContext`
  resolve components and function calls through `surface.resolveCatalog`, so a
  component or function call naming another catalog's `catalogId` renders or
  runs with that catalog. A call's `catalogId` counts only from v1.0; before
  v1.0 every call runs in the default catalog. `FunctionCall` adds
  `catalogId`, and `DataContext` adds `invokerForCatalog`.
- **Behavior change:** `MessageProcessor` gives each surface the processor
  catalogs compatible with its protocol version as `availableCatalogs`, and
  `createSurface` without a `catalogId` creates a surface with no default
  catalog instead of throwing. A component that names no catalog on such a
  surface throws `A2uiCatalogError`, even when the processor supports one
  catalog. `createSurface` metadata is kept on `SurfaceModel.metadata`.
- **Behavior change:** `SurfaceGroupModel.addSurface` throws `A2uiStateError`
  for a surface id it already holds, instead of ignoring the new surface.
- **Behavior change:** `Catalog` throws `A2uiCatalogError` for two components
  or two functions with one name, for a component named `Surface`, for a
  function name starting with `@`, and for a function declaring
  `returnType: 'validationResult'` when the catalog's effective
  `protocolVersion` is below `1.0` (an omitted `protocolVersion` defaults to
  `'0.9'`).
- **Behavior change:** `Catalog.invoke` checks arguments against the
  function's argument schema and throws `A2uiExpressionError` on a mismatch
  before the function runs. Parameters that reference `common_types.json` or
  a definition the catalog bundles are checked against the referenced
  definition. Null arguments, such as bindings to missing data, are not
  checked.
- `SurfaceModel.dispatchAction` copies the action's `catalogId` onto
  `A2uiRendererAction.catalogId`.
- `Catalog.resolvedComponentSchemas` expands the standard `ComponentCommon`
  and `Checkable` mixins of a component's `allOf` envelopes into the
  properties they contribute, and `CommonSchemas` carries `commonTypesRef`
  metadata in place of `REF:` description prefixes.
- Adds `FunctionApi.description` and `FunctionImplementation.description`,
  and updates `Catalog.catalogSchema` to rebuild component envelopes, emit
  `anyComponent.discriminator` and function `description`, and restore
  `common_types.json#/$defs/...` references.
- Resolves local `#/...` pointers that are absent from the catalog document
  against `commonTypes` in `resolveSchemaRefs`.
- Support non-ASCII data model keys in templates.
- `A2uiVersionCapabilities.fromJson` throws `A2uiCatalogError` when
  `inlineCatalogs` is present but isn't an array, or contains an entry that
  isn't an object. `A2uiRendererCapabilities.fromJson` reads an inline catalog
  that states no `protocolVersion` as targeting the version of the entry it is
  declared in; `A2uiVersionCapabilities.fromJson` takes that version as
  `protocolVersion`.
- **Breaking** (v1.0): An empty `catalogId` (`""`) names a catalog like any
  other, so it never falls back to the default: `MessageProcessor` rejects it
  with `A2uiCatalogError` (`Catalog not found`).
- **Breaking** (v1.0): Every component in `updateComponents` must name its
  `component` type, as the specification requires; `MessageProcessor` no longer
  lets an update omit it and keep the previous type. An update that names no
  `catalogId` resolves to the surface's default catalog, like any other
  component, instead of keeping the catalog of the component it replaces. An
  update that changes a component's catalog, even with the same type, replaces
  its `ComponentModel` rather than updating the existing one in place.
- `PayloadValidator` (v1.0): a nested function call is fully checked against the
  validator's catalog when it runs there: when it names that catalog, or names
  no `catalogId` while the component is in the surface default catalog,
  including calls nested in the arguments of a call that runs elsewhere. Called
  directly, the validator takes a component that names no `catalogId` to be in
  the surface default. These calls are checked before the component's own
  schema, so the error names the function and argument. Any other call runs in a
  catalog the validator can't see, so it is checked only for its names: function
  and argument names must be UAX #31 identifiers (so an empty function name is
  rejected rather than skipped), and the only `@`-prefixed name allowed is
  `@index`. An empty `catalogId` names a catalog too, and a non-string
  `catalogId` is rejected. `validateFunction` judges the calls in its arguments
  as in a component that names no `catalogId`. The calls are checked even in a
  component whose type the catalog doesn't declare, when `allowUnknownElements`
  lets that component through. A call that omits `args` is read as passing `{}`,
  so it is accepted when the function requires no argument. `MessageProcessor`
  decides whether a component is in the surface default from the catalog it
  resolves to, so a component that explicitly names the default catalog has its
  catalogless calls checked like one that names none. It resolves every nested
  call's catalog and checks the calls the component's validator leaves unjudged
  against the catalog they resolve to, and rejects a component whose `catalogId`
  is not a string with `A2uiValidationError` instead of resolving it to the
  default.
- `PayloadValidator` normalizes untyped map and list literals (such as
  `{'args': {}}`) before schema validation, so they fail validation with
  `A2uiValidationError` instead of throwing a `TypeError`.
- A function call whose catalog can't be resolved (it names a catalog the
  surface doesn't have, or names none on a surface without a default) is
  reported on the surface error channel with code `CATALOG_ERROR` instead of
  `EXPRESSION_ERROR`, by `ComponentContext` and `NodeResolver` alike; a
  `DataContext` error reporter receives an `A2uiExpressionError` whose `code` is
  `CATALOG_ERROR`. Every other evaluation failure, including a function missing
  from the catalog the call resolved to and an unknown system function, keeps
  `EXPRESSION_ERROR`.
- The reserved `@index` system function (v1.0) belongs to no catalog:
  `MessageProcessor` validates it and `DataContext` evaluates it without
  resolving a catalog, and it takes only an `offset`. `@`-prefixed names other
  than `@index` are rejected by validation, and evaluating one fails with
  `A2uiExpressionError`. A system function call that names a `catalogId`,
  whatever its value, is rejected by validation, and evaluating it fails with
  code `EXPRESSION_ERROR` rather than with an `A2uiValidationError` from parsing
  the call.
- `UpdateDataModelMessage` adds `hasValue` (defaulting to `true`) so `toJson()`
  emits `'value': null` for explicit null deletions while `fromJson()`
  distinguishes an omitted `value` from an explicit `null`.
- **Breaking:** `SurfaceModel.dispatchAction` records action timestamps in UTC
  (`DateTime.now().toUtc()`) and `A2uiRendererAction.toJson()` serializes
  timestamps in UTC (`timestamp.toUtc().toIso8601String()`) so serialized
  timestamps always end with `Z` per RFC 3339.
- **Breaking:** `A2uiRendererError` validates in its constructor (not only in
  debug assertions) that a `VALIDATION_FAILED` error provides a non-empty
  `path`, throwing `A2uiValidationError`.
- `ComponentModel.toJson` writes `id` and `component` after the component's
  properties, so a property named `id` or `component` no longer replaces the
  model's own.
- **Breaking:** Removed `DataPath`. `DataModel` parses JSON Pointers itself,
  as web_core and the Python core do, and every path API (`get`, `set`,
  `delete`, `hasPath`, `watch`) takes a `String`. Parsing validates RFC 6901
  `~0`/`~1` escape sequences and rejects prototype-pollution segment names
  (`__proto__`, `constructor`, `prototype`) with `A2uiDataError`.
- **Breaking:** `DataModel` takes a modifiable deep copy of incoming data on
  initialization and `set`, normalizing string-keyed maps (including untyped
  `Map<dynamic, dynamic>`) to `Map<String, Object?>` and lists to
  `List<Object?>` so external mutations do not alias internal state and
  untyped maps are traversable.
- Add `DataModel.delete`, `DataModel.hasPath`, and `DataModel.resolvePath`.
- `EventNotifier.emit` isolates listener exceptions, logging them via
  `Logger('a2ui.EventNotifier')` and continuing delivery to remaining
  listeners.
- Validate `DataBinding`, `FunctionCall`, `Action`, and `ChildListTemplate`
  fields during JSON deserialization (`A2uiValidationError`), preserve
  `reservedKeys` (`@path`/`@call`) across `toJson`, and `catalogId` in the
  `@call` form (which omits `returnType`, as the v1.0 schema declares none; the
  v0.9 `call` form has no `catalogId`), default `FunctionCall.returnType` to
  `A2uiReturnType.any`, treat a non-list `checks` value as no rules (as web_core
  and the Python core do) and guard dynamic map casts against `TypeError`, and
  throw `A2uiStateError` from `ComponentContext.childContext` and
  `A2uiExpressionError` from `CatalogInvokerExtension.invoke` when the catalog
  has no such function.
- Add `isValidUax31Identifier` and `assertUax31Identifier` for UAX #31
  identifier validation, `A2uiErrorDetail`, `cause` chaining on `A2uiError`
  subclasses, and `code`/`path`/`errors` on `A2uiValidationError`. `A2uiError`
  now takes `code` as a named parameter, and `A2uiValidationError` aligns its
  default code to `'VALIDATION_FAILED'`.
- Add `Catalog.refMap`, a cached `ComponentRefMap` of each component type's
  child-reference properties. `MessageProcessor` graph validation and
  `NodeResolver` both read it, so a property the validator checks is one the
  resolver mounts. `ComponentRefMap`, `RefFields` and the `RefKind` types
  (`SingleRef`, `ListRef`, `NestedRef`) are now exported.
- Recognize v1.0 `common_types.json#/$defs/Child` (and `#/$defs/Child`) as a
  single child reference, for dangling-reference and orphan checks and for
  resolution.
- Add `Catalog.commonTypesSchema`, the embedded
  `common_types.json` document selected by the catalog's `protocolVersion`
  (v1.0 for 1.0 and later, v0.9 otherwise, including when undeclared),
  decoded once per catalog.
  `Catalog.refMap` and `GenericBinder` resolve `common_types.json#/$defs/...`
  pointers against it, and `ComponentRefMap` takes the same optional
  `commonTypes` document, so a v1.0 catalog's shared types (such as the
  v1.0 `CheckRule`) read the v1.0 definitions rather than the v0.9 default.
- **Behavior change:** `NodeResolver` now mounts an unmarked string `child`
  and string-array `children`, which graph validation already checked.
  Previously such a catalog validated but rendered its children as plain ids.
- **Behavior change:** a dangling id inside a child list is reported with its
  index (`children[2]` rather than `children`), and only an object with both a
  string `componentId` and a string `path` is read as a `ChildList` template.
- **Breaking:** `MessageProcessor.validationConfig` is nullable and defaults
  to `null`. Without a config the processor still rejects duplicate ids
  within an `updateComponents` batch and checks declared component types and
  themes against their catalog schemas, accepts undeclared types, and skips
  the root, dangling-reference, reachability, cycle, depth and data-model
  path checks, so a surface may arrive across several messages in any order.
  `ValidationConfig.strict` is the opt-in to those checks.
- **Behavior change:** under a `ValidationConfig`, `MessageProcessor` checks
  the component graph on every `updateComponents` message rather than once
  per payload. Each batch is applied to a copy of the surface's components
  first, and the result must pass the root, dangling-reference, cycle, depth
  and reachability checks the config's flags require before anything is
  committed. A surface streamed across several messages under a config needs
  `ValidationConfig.relaxed` or the individual `allow*` flags.
- `ValidationConfig` adds `allowUnknownElements`, `targetVersion`,
  `allowedMessages`, `rootId` and `maxDepth`. `ValidationConfig.relaxed` now
  also sets `allowUnknownElements`.
- Before v1.0, an `updateComponents` entry that omits `component` is checked
  against the existing component's type and catalog schema, and keeps its
  `catalogId` and `metadata` when it omits those too; its properties still
  replace the existing ones.
- `ComponentModel` adds `catalog` (the component's `catalogId`) and `metadata`,
  and `properties` no longer holds `catalogId` or `metadata`. A component whose
  type changes, or whose `catalogId` resolves to a different catalog, is
  recreated (`onDeleted`, then `onCreated`).
- `SurfaceModel` adds `rootId`, defaulting to `root` or to
  `ValidationConfig.rootId`, and `NodeResolver` roots the tree at it.
- `SurfaceComponentsModel` adds `getAll()`, `has()`, `size`, `entries`, `keys`,
  `values`, `getChildIds()`, `validateTopology()`, `detectCycles()`,
  `validateReferences()` and `validateComponentsUpdate()`.
- Added `ValidationResult` and `A2uiReturnType.validationResult` for structured
  client-side validation outcomes (`valid`, `message`, `code`, `severity`), and
  exposed `validationResults` alongside `isValid` and `validationErrors` on
  resolved component properties. `A2uiReturnType.validationResult` is an
  API-level value; the v0.9 `CommonSchemas.functionCall` wire schema still
  accepts only the seven v0.9 return types. `ValidationResult.validityOf`
  exposes the rule the binder uses to read a check result's validity.
- Fixed `checks` evaluation in `GenericBinder`:
  - Rules evaluate once during initial binding without a duplicate object-branch
    pass.
  - Non-map rule entries emit a `VALIDATION_FAILED` client error on the surface
    instead of throwing a `TypeError`.
  - Checkable properties are classified from schema markers or `CheckRule` item
    structure rather than matching the property name `'checks'`.
- `ReferenceSchemaReader` resolves external `common_types.json#/$defs/...`
  pointers against the `common_types.json` document the caller supplies (the
  embedded v0.9 document by default) so catalogs loaded via `Catalog.fromJson`
  classify `Checkable`, `DynamicValue`, `Action`, and `ChildList` properties
  identically to code-constructed catalogs. `extractRefFields` forwards the
  same optional `commonTypes` document.
- **Breaking:** Message constructors no longer default `version` to
  `'v0.9'`; every `AgentToRendererMessage` and `RendererToAgentMessage`
  subclass takes a required `version`. `A2uiRendererAction.fromJson` and
  `A2uiRendererError.fromJson` take a required `protocolVersion`.
- `A2uiProtocolVersion` adds `v0_9_1` and `v1_0`. `'v0.9.1'` now parses to
  `v0_9_1` instead of `v0_9`. The enum adds `parse`, `major`, `minor`,
  `compareTo` and `isAtLeast`. Payload parsers and `PayloadValidator` accept
  v0.9.1 envelopes where v0.9 is configured, and the reverse.
  `A2uiRendererCapabilities.forVersion` falls back to a compatible declared
  version in the same way.
- Added `isCatalogVersionCompatible` and `compareVersions`, matching the
  TypeScript and Python SDKs. `isCatalogVersionCompatible` accepts a null
  catalog version, which is compatible with versions below 1.0 only.
- Added the v1.0 messages `CallRendererFunctionMessage`,
  `AgentFunctionResponseMessage`, `CallAgentFunctionMessage` and
  `RendererFunctionResponseMessage`, with `A2uiFunctionResponse` and
  `A2uiFunctionResponseError` for function results. They are rejected in
  v0.9 and v0.9.1 envelopes.
- `CreateSurfaceMessage.catalogId` is optional, as v1.0 allows. The class adds
  the v1.0 `components`, `dataModel` and `metadata` fields. v1.0 rejects
  `theme`, and v0.9 rejects the v1.0 fields.
- `A2uiRendererAction` adds `catalogId` and `metadata`.
- `A2uiRendererError` follows the v1.0 rules. `UNALLOWED_PARENT` and
  `UNALLOWED_CHILD` are path errors like `VALIDATION_FAILED`, and path errors
  reject extra fields. A generic error names exactly one of `surfaceId` and
  the new `functionCallId`, and keeps its other fields in
  `additionalProperties`. `surfaceId` is now nullable.
- Envelope parsing checks each version's allowed and required keys. It
  rejects unknown envelope and body keys, an empty `components` list, and a
  v1.0 `updateDataModel` without `value`.
- Harden `ExpressionParser` to clamp scanner bounds at EOF, reject unclosed
  string literals and trailing backslashes with `A2uiExpressionError`, accept
  `@`-prefixed function names (such as `${@index()}` and
  `${@index(offset: 1)}`), and accept `~0` and `~1` JSON Pointer escapes inside
  `${}` paths while rejecting malformed `~` escapes and non-leading `@` tokens.
- Added `BasicCatalog.v0_9()` and `BasicCatalog.v1_0()`, which carry the
  basic catalog's 14 functions (`required`, `regex`, `length`, `numeric`,
  `email`, `formatString`, `formatNumber`, `formatCurrency`, `formatDate`,
  `pluralize`, `openUrl`, `and`, `or`, `not`), and its 18 components, theme
  and shared definitions. They are defined in code, and `toJson` writes the
  published document.
  - v0.9 validation rules return `bool`; v1.0 rules return a
    `ValidationResult` with a failure message.
  - In v1.0, `and`, `or`, and `not` read the validity of a `ValidationResult`
    (or a map with a `valid` key) instead of treating every object as truthy,
    so the v1.0 spec's nested `and(required, or(required, required))` check
    blocks a submit when a field is empty. v0.9 keeps plain truthiness, since
    its validators return booleans.
  - Formatting uses `package:intl` for the `locale` argument (default
    `en-US`). `formatDate` reads a timestamp without an offset as UTC, keeps
    the wall-clock time of one with an offset, and emits the UTC instant for
    the `ISO` pattern. It returns an empty string for a date that does not
    exist, such as `2026-02-30`, instead of rolling it into the next month.
  - `openUrl` accepts only absolute `http`, `https`, `mailto` and `tel` URLs
    and passes them to an `OpenUrlCallback`. Without a callback it throws,
    which a binder reports as `EXECUTION_ERROR`.
  - The embedded v1.0 document matches `catalogs/basic/v1/catalog.json`,
    whose instruction examples write bindings and calls as `@path` and
    `@call` and use full `CheckRule` objects.
- `FormatStringFunction` now delegates to the basic catalog's `formatString`:
  it coerces a non-string `value` instead of throwing, renders integral
  doubles without `.0`, and resolves template bindings and calls on a v1.0
  surface.
- Add `DataContext.isDataBinding`, `DataContext.isFunctionCall`,
  `DataContext.bindingFor`, and `DataContext.adaptExpressionPart` for
  protocol-version-aware binding and function-call detection; adapt
  `FormatStringFunction` parser AST nodes (`@path`/`@call`) in v1.0 mode,
  pre-build function argument signals outside `computed` in
  `DataContext.resolveSignal`, skip binding/call validation inside
  `updateDataModel.value` in `checkPathsAndRecursion`, and report unrecognized
  or invalid action payloads on `SurfaceModel.onError` with code
  `INVALID_ACTION`.
- Add `DataContext.resolveAction` method for resolving dynamic values inside action payloads.
- `FormatStringFunction` coerces null expression arguments to empty strings and
  encodes maps and lists as JSON.
- **Deprecated:** `SchemaCatalog` is renamed `CatalogApi`, matching
  `ComponentApi` and `FunctionApi`. `SchemaCatalog` stays as a deprecated alias
  and will be removed in a later release.
- Support reserved protocol key prefix (`@path`, `@call`) in `DataBinding` and
  `FunctionCall`, dynamic prefix doubling unescaping (`@@path` → `@path`) during
  dynamic evaluation, and `@path` in dynamic setter generation.
- Lower SDK floor constraint to `">=3.5.0 <4.0.0"` (replacing post-3.5
  null-aware collection element syntax with collection-if) to support Flutter
  3.24+ and Dart 3.5+ environments.
- Execute `functionCall` and `call` component actions locally in
  `GenericBinder`, against the component's data context. A function that
  throws, fails asynchronously or is missing from the catalog is reported
  through `SurfaceModel.onError` with code `EXECUTION_ERROR` rather than
  escaping the action callback.
- **Behavior change:** `SurfaceModel.dispatchAction` only emits agent-bound
  `event` and `name` actions. A direct caller that passes a `functionCall`
  payload previously had the function run against the root data context; the
  call is now ignored. Run local functions through the binder or
  `DataContext.resolveDynamicValue` instead.
- Action `context` values are resolved one entry at a time, so a context key
  named `path` or `call` reaches the agent as a literal key instead of being
  read as a data binding or function call.
- Added optional `userMessage` field to `A2uiRendererAction`.
- `ExpressionParser` accepts number literals with a leading decimal point
  (`.5`, `-.5`, `+.5`, `.5e2`), including as function-call arguments. A `.`
  inside a path such as `a.5` is still part of the path, and `.foo` is still a
  path. This matches the TypeScript, Python and Swift parsers.
- `ExpressionParser` rejects a number literal outside the double range, such as
  `1e999`, with `A2uiExpressionError`. It used to return `double.infinity`,
  which `jsonEncode` can't encode.
- `ExpressionParser` parses the `null` keyword as an empty string, as the
  TypeScript and Python parsers do. A template still drops it, so the change
  shows in function arguments: `${f(x: null)}` now passes `''` instead of null.
- `MessageProcessor`, `PayloadValidator`, and `Catalog` align surface lifecycle
  error reporting (`A2uiIntegrityError` and `A2uiRecursionError` extending
  `A2uiValidationError`, per-message completeness validation, safe no-op
  `deleteSurface` on unknown surfaces) and support `"v0.9.1"` in
  `A2uiProtocolVersion.tryParse`.
- `ExpressionParser` enforces recursion depth (`maxDepth = 100`), template
  length (`maxTemplateLength = 10000`), and template parts
  (`maxTemplateParts = 1000`) limits across nested interpolations and
  function arguments.
- `DataModel` and `DataContext` enforce JSON Pointer validation (`A2uiDataError`
  on non-pointer paths, forbidden prototype-pollution segments, primitive
  traversal/root mutation, and array index bounds) and support
  `DataContext.index`.
- Added: `DataContext` accepts an optional `ExpressionErrorReporter` through
  `onError`. With a reporter, a missing or failing catalog function resolves to
  null and the reporter receives the error; without one, the error propagates.
- Added: `NodeResolver(surface)` builds a reactive tree of read-only
  `ComponentNode`s with resolved child references, scoped templates, dynamic
  bindings, callable actions, and placeholder states for unresolved nodes.
  It owns node subscriptions and cleanup; consumers dispose the resolver
  before its surface. Node props and container-valued bindings are detached,
  recursively unmodifiable snapshots. `ComponentNode.props` carries dynamic
  properties as `ResolvedBinding` values, with no synthesized `set<Property>`
  setter entries. A property bound to a data path is a `WritableBinding`, even
  when the path holds no data; writes go through `WritableBinding.set`, and
  `WritableBinding.path` is the path as authored.
- Node bindings report a missing or failing catalog function as an
  `EXPRESSION_ERROR` client error on the surface, and a call whose catalog
  can't be resolved as `CATALOG_ERROR`, and resolve to null.
- Validation and node resolution recognize wire/local `$ref` pointers and
  `REF:` description markers. Resolution additionally recognizes unmarked
  structural `ChildList` schemas, which validation deliberately ignores so a
  batch is never rejected on that guess. Resolution mounts top-level child
  references and lists, including single-reference fields within arrays of
  objects.
- A `ChildList` expands to at most `maxDynamicChildListSize` (10,000) items,
  matching the TypeScript core's `MAX_DYNAMIC_CHILD_LIST_SIZE`.
- Changed: `ChildNode` descriptors compare by component id and data scope
  and serialize as plain JSON in node props. Nested `ChildList` values remain
  scoped descriptors rather than mounted nodes.
- Fixed: `DataContext.resolveSignal` resolves array and map payloads per
  entry and tracks nested bindings reactively; previously a container holding
  bindings (such as a function argument list or a nested `{path}` value) was
  passed through as a static literal.
- pub.dev now recognizes the license. The package `LICENSE` linked
  `https://` where the Apache text has `http://`, which pana does not match,
  and carried the root's notice for `eval/bin/transcrypt`, a file outside
  this package. Also a longer `description` and an example.

## 0.2.2

- `ExpressionParser` accepts signed number literals (`-42`, `+1`, `-3.5`) and
  exponent notation (`1e5`, `1E5`, `1.5e-3`, `2.5E+4`), including as
  function-call arguments. Previously `-42` parsed as the path `-42` and `1e5`
  failed with `Unexpected characters at end of expression`. A `-` inside a path
  such as `a-1` is still part of the path. This matches the TypeScript and
  Python parsers.
- Fixed `DataModel.set` with a `null` value (a delete) at a list index at or
  past the end of the list padding the list with `null` up to that index. It
  now leaves the list unchanged; only a write extends a list.
- Remove `A2uiCompileError` from `a2ui_core` (compilation is an agent SDK responsibility).
- Validate that catalog function definitions have a non-empty `name` string in `Catalog.fromJson`, throwing `A2uiCatalogError` if missing or empty.
- Validate that message object fields and `theme` maps have string keys in `AgentToRendererMessage.fromJson`, throwing `A2uiValidationError` when encountering non-string keys.
- Enhanced child reference detection in `ComponentRefs` to recognize string-typed `child` properties and string list `children` properties as component references.
- Expanded conformance test coverage for validator, expressions, and data model suites across protocol versions v0.8, v0.9, and v1.0.

## 0.2.1

- Widen `preact_signals` dependency constraint to `">=1.9.4 <8.0.0"` to support `preact_signals: ^7.0.0` and downstream modern signal-based ecosystems.

## 0.2.0

- **Breaking:** `MessageProcessor.processMessages` takes an
  `AgentToRendererMessagePayload` rather than a `List<AgentToRendererMessage>`,
  and `AgentToRendererMessage.parseAll` returns one. The processor is where
  untrusted wire data enters the SDK, so the accepted set is every shape an
  agent or a transport realistically sends — a batch of parsed messages, a lone
  message through `AgentToRendererMessagePayload.of`, or raw decoded JSON
  through `AgentToRendererMessagePayload.fromJson`, which takes a lone
  envelope, a list of envelopes or the `{messages: [...]}` wrapper. Naming that
  set lets a signature reference it rather than restate it, and keeps trivial
  normalization out of every transport. A payload holds its messages
  unmodifiably, so the list a caller passed cannot change under a processor
  part-way through applying it.
- Added `RendererToAgentMessage`, with `ActionMessage` and `ErrorMessage`, and
  the symmetric `RendererToAgentMessagePayload`. The renderer-to-agent
  direction had bodies but no envelope: `A2uiClientAction` and
  `A2uiClientError` matched `client_to_server.json`'s `action` and `error`
  objects, leaving every transport to build the `{version, action}` envelope
  and the batch around it. Each message wraps the body a surface's event source
  already emits rather than a second representation of it, and
  `A2uiClientAction.fromJson` and `A2uiClientError.fromJson` parse the bodies
  an agent receives. A malformed `timestamp` is reported as
  `A2uiValidationError` rather than escaping as the platform's
  `FormatException`.
- `A2uiClientError` carries `path`, the JSON pointer the `VALIDATION_FAILED`
  variant of `client_to_server.json` requires. No other field names the field
  that failed, so without it a validation failure lost its location on the way
  through `toJson` and `A2uiClientError.fromJson`. The variant requires it, so
  `fromJson` rejects a `VALIDATION_FAILED` body that names no `path`, and the
  constructor asserts the same.
- The `{messages: [...]}` wrapper is handled by each payload's `fromJson` and
  `toJson` rather than by a wrapper class per direction: it carries nothing but
  the list, so a type holding one field would be a second name for it.
  `toJsonList` emits the bare list the `*_list.json` schemas describe.
- **Breaking:** `MessageProcessor.processMessages` validates messages as it
  processes them, and is the single entry point for validation as well as for
  processing. A message that does not match its catalog now throws instead of
  being applied. Added the required `protocolVersion` constructor parameter
  and `commonTypesSchema`, which configure the validators it builds. It keeps
  one validator per catalog, reachable through `validatorFor`, resolves the
  catalog for each item through `catalogFor`, and checks each component
  against the catalog it resolves to rather than against every catalog the
  processor supports.
- **Breaking:** `MessageProcessor.processMessages` checks every surface the
  payload creates as one graph once the payload has been applied: a `root`
  component exists, every reference resolves, and every component is reachable
  from the root. These three cannot be checked as each message arrives,
  because a payload may declare a parent before its child, so they answer for
  the surface the payload leaves behind. A surface the payload only updates is
  an incremental update to a render it does not own, and is not checked that
  way.
- **Breaking:** Added `ValidationConfig`, with `allowOrphanComponents`,
  `allowDanglingReferences` and `allowMissingRoot`, and the `strict` and
  `relaxed` presets. `MessageProcessor` takes one, defaulting to `strict`. A
  caller whose transport delivers one surface across several payloads relaxes
  the checks that span them; a caller that receives a whole render in one
  payload leaves them on. Everything else stays unconditional: the catalog
  schema, duplicate ids, self-references, cycles, depth and data-model paths
  are not waiting on a later message.
- **Breaking:** `A2uiMessage` is renamed `AgentToRendererMessage`, the name the
  `a2ui_core` blueprint gives the type a payload parses into and
  `MessageProcessor.processMessages` accepts. It says which direction the
  message travels, which the old name left open, and leaves the other direction
  its own name: `RendererToAgentMessage`.
- **Breaking:** Envelope parsing moved to `AgentToRendererMessage.parseAll`, from
  `PayloadValidator.parseMessages`. Parsing needs no catalog, so it belongs to
  the message model rather than to a validator.
- An invalid number literal in an expression, such as `${1.2.3}`, now throws
  `A2uiExpressionError` instead of a `FormatException` from `num.parse` — an error
  outside the `A2uiError` hierarchy that `avoid_catching_errors` discourages catching.
  The accepted shape is stated in the parser rather than inherited from the platform's
  number parser, so every implementation accepts the same literals.
- The expression parser now runs the shared conformance suite at
  `conformance/core/expressions.yaml`, alongside the TypeScript client.
- The expression parser's nesting limit is now enforced. The depth guard sat in
  `parse()`, which is only entered at depth 0, so neither nested interpolations nor
  function-call arguments were ever counted: a deeply nested template recursed until
  the stack overflowed, raising `StackOverflowError` rather than the intended
  `A2uiExpressionError`. The limit is also raised from 10 to 100, matching web_core.
- **Breaking:** `MessageProcessor` checks each batch of components as a graph
  against the surface it joins, so duplicate ids, cycles and over-deep chains
  now throw. Whether a reference resolves is not checked there: a payload may
  declare a parent before its child, as the basic catalog's `00_incremental`
  example does, so references are resolved once the payload that created the
  surface has been applied in full.
- **Breaking:** `Catalog` now takes two type parameters,
  `Catalog<C extends ComponentApi, F extends FunctionApi>`.
- **Breaking:** `ComponentApi` and `FunctionApi` are concrete classes with
  generative constructors, and `FunctionImplementation` forwards to
  `FunctionApi`'s. Subclasses of all three pass `name`, `schema` or
  `argumentSchema`, and `returnType` to `super` rather than overriding
  getters.
- **Behaviour change:** `AgentToRendererMessage.fromJson` throws `A2uiValidationError`
  rather than `TypeError` for a malformed message body.
- **Behaviour change:** `DataModel` observers no longer fire when a write
  leaves their own value unchanged.
- Added `A2uiProtocolVersion`. Every entry point accepts protocol v0.9 only.
- Added `Catalog.fromJson`, `Catalog.catalogSchema` and `Catalog.copyWith`, plus
  the `SchemaCatalog` alias for `Catalog<ComponentApi, FunctionApi>`.
- `Catalog` carries the document's `$id`, `title` and `description` as
  `schemaId`, `title` and `description`, and `catalogSchema` emits them along
  with `$schema`, so a catalog document round trips with its identity intact.
- The shared `conformance/core/catalog.yaml` suite gains a `catalog_schema`
  action, exercised by `test/conformance/catalog_schema_conformance_test.dart`.
- Added `A2uiRendererCapabilities` and `A2uiVersionCapabilities`.
- Added `PayloadValidator`, which checks one component, one function call or
  one theme against one catalog, through `validateComponent`,
  `validateFunction` and `validateTheme`. It is scoped to a single `catalog`,
  since a component belongs to exactly one, and it takes a required
  `protocolVersion`.
- Deciding which catalog an item belongs to is `MessageProcessor`'s job, not
  the validator's. From v1.0 one surface may mix catalogs — a component or
  function call may carry a `catalogId` overriding the surface-level default —
  so the catalog is resolved per item, in the order: the item's own
  `catalogId`, the surface's default, then the sole supported catalog.
  `A2uiCatalogError` is thrown when none of those settles it, or when the
  resolved id is not one the processor supports.
- Added `PayloadValidator.parseMessages`, a static that checks envelopes
  without a catalog, so a payload can be parsed before each message is matched
  to a surface.
- The package now publishes the specification's `common_types.json` as
  `PayloadValidator.commonTypesFor`, and `commonTypesSchema` defaults to it, so
  the shared types are checked without the caller supplying the document.
- Added the `A2uiParseError`, `A2uiCompileError`, `A2uiCatalogError`,
  `A2uiIntegrityError` and `A2uiRecursionError` categories.
- Fixed `DataModel.set` silently dropping a write whose parent path resolves to
  a primitive; it now throws `A2uiDataError`.
- **Behaviour change:** `MessageProcessor` throws `A2uiCatalogError` rather
  than `A2uiStateError` for a `createSurface` naming a catalog it does not
  support, which is what the blueprint's validation matrix calls for.
- `MessageProcessor` and `DataModel` are exercised by the shared
  `conformance/core/validator_v0_8.yaml`, `validator_v0_9.yaml`,
  `validator_v1_0.yaml` and `conformance/core/data_model.yaml` suites.

## 0.1.1

- The source code is moved from genui repo to a2ui repo.

## 0.1.0

- Initial version.
