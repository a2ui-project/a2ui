## 0.10.0

<!-- release-notes: a2ui-core 0.10.0 range python/a2ui-core/v0.9.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- **BREAKING CHANGE**: `MessageProcessor.add_catalog` now propagates newly registered catalogs to existing protocol-compatible surfaces via the new `SurfaceModel.add_catalog` method. Migration: do not rely on active surfaces remaining isolated from compatible catalogs added later via `add_catalog` ([#4801](https://github.com/a2ui-project/a2ui/pull/4801)).
- **BREAKING CHANGE**: `ExpressionParser` now parses the `null` keyword literal as `None` instead of `""`, so expressions and function-call arguments such as `${f(x: null)}` pass `None`. Migration: handle `None` in custom functions invoked with `null` arguments (`val == ""` -> `val is None`) ([#4801](https://github.com/a2ui-project/a2ui/pull/4801)).
- Add optional `schema.v1_0.A2uiRendererAction.catalog_id` (`catalogId`) and emit it on outbound event actions in `SurfaceModel.dispatch_action` when the originating component's catalog differs from the surface's default catalog (or on defaultless surfaces) ([#4802](https://github.com/a2ui-project/a2ui/pull/4802), [#4798](https://github.com/a2ui-project/a2ui/pull/4798)).
- Add `Catalog.metadata`, validate v1.0+ catalog-root and component `metadata` (raising `A2uiCatalogError` on invalid metadata), and omit `theme` from v1.0+ catalogs ([#4803](https://github.com/a2ui-project/a2ui/pull/4803)).
- Add `MAX_EXPANDED_NODES` (default `10_000`), `ValidationConfig.max_expanded_nodes`, and optional `max_nodes` on `NodeResolver.__init__` to cap expanded component node counts during topology validation and node resolution, with deferred `MAX_NODES_EXCEEDED` reporting after depth-0 recovery and deterministic insertion-ordered truncated-parent recovery ([#4880](https://github.com/a2ui-project/a2ui/pull/4880), [#4885](https://github.com/a2ui-project/a2ui/pull/4885)).
- (v1_0) Add `schema.v1_0.Child`, `schema.v1_0.ChildList`, `schema.v1_0.TemplateChildList`, `schema.v1_0.ComponentId` (enforcing UAX #31 identifier pattern validation inside `$defs.ComponentId`), and `schema.v1_0.FunctionDefinition.deprecated` / `schema.v1_0.FunctionDefinition.x_deprecated_reason`, and align `schema.v1_0.Component`, `schema.v1_0.FunctionCall.model_config`, and `schema.v1_0.CallAgentFunction.call_function` with the v1.0 wire specification ([#4798](https://github.com/a2ui-project/a2ui/pull/4798), [#4840](https://github.com/a2ui-project/a2ui/pull/4840), [#4886](https://github.com/a2ui-project/a2ui/pull/4886)).
- (v0_9, v1_0) Add `x-a2ui-url-context` metadata annotations to built-in basic catalog media URL fields (`Image.url`, `Video.url`, `Video.posterUrl`, `AudioPlayer.url`, and v0.9 theme URL schemas) ([#4102](https://github.com/a2ui-project/a2ui/pull/4102)).
- (v1_0) Update `basic_catalog.v1_0.LengthApi.description` and the `length()` argument schema to accept arrays in addition to strings, and update `basic_catalog.v1_0.PluralizeApi.description` to document explicit `zero`/`one`/`two` precedence ([#4743](https://github.com/a2ui-project/a2ui/pull/4743), [#4798](https://github.com/a2ui-project/a2ui/pull/4798)).
- Fix `GenericBinder` to coerce resolved primitive `bool` and numeric values (and JSON-serialize `dict`/`list` values) bound to `DynamicString` component properties to strings ([#4804](https://github.com/a2ui-project/a2ui/pull/4804)).
- Fix `DataModel.set` to validate the full path before mutating containers so failed writes leave no partial state, and guard array index parsing in `DataModel` against Python's integer string digit limit and trailing newlines ([#4633](https://github.com/a2ui-project/a2ui/pull/4633), [#4764](https://github.com/a2ui-project/a2ui/pull/4764)).

## 0.9.0

<!-- release-notes: a2ui-core 0.9.0 range python/a2ui-core/v0.8.0..cc11933abe4e2ede2c099c6f04ad415751241b29 -->

- **BREAKING CHANGE**: A check rule whose condition resolves to a dict with a non-boolean `valid` member (such as `{"valid": "yes"}` or `{"valid": 1}`) now fails in `GenericBinder` instead of coercing truthy values via Pydantic. Recommended migration: return a boolean `valid` value from check conditions ([#3175](https://github.com/a2ui-project/a2ui/issues/3175), [#4395](https://github.com/a2ui-project/a2ui/pull/4395)).
- **BREAKING CHANGE**: `MessageProcessor.catalogs` is now a read-only property that returns a copy of the processor's catalogs in priority order, so changing the list no longer changes the processor. Recommended migration: add a catalog with `add_catalog` instead of assigning to or mutating `catalogs` ([#4584](https://github.com/a2ui-project/a2ui/pull/4584)).
- **BREAKING CHANGE**: `ValidationConfig.root_id` is now `str | None = None` instead of `str = "root"` (so `STRICT_VALIDATION.root_id` and `RELAXED_VALIDATION.root_id` are `None`), and `SurfaceComponentsModel.validate_components_update` overrides `surface.root_id` whenever `config.root_id is not None`. Recommended migration: callers that read `ValidationConfig().root_id` or `STRICT_VALIDATION.root_id` as the default root component ID should use `ROOT_ID` from `a2ui.core.schema`, `"root"`, or `surface.root_id` instead ([#4507](https://github.com/a2ui-project/a2ui/issues/4507), [#4556](https://github.com/a2ui-project/a2ui/pull/4556)).
- **BREAKING CHANGE**: `ExpressionParser` now validates non-empty, non-`@`-prefixed function names and named-argument identifiers as UAX #31 identifiers (`XID_Start` or `_`, followed by `XID_Continue`), raising `A2uiExpressionError` for path characters (`/`, `.`, `-`), digits or non-`XID_Start` starts, and empty argument names before `:`. Recommended migration: rename custom expression function and argument names to start with `XID_Start` or `_` and drop `/`, `.`, and `-` from function names ([#2838](https://github.com/a2ui-project/a2ui/issues/2838), [#4448](https://github.com/a2ui-project/a2ui/pull/4448)).
- Reject non-finite values (`NaN`, `Infinity`, `-Infinity`) in the basic catalog's `numeric`, `formatNumber`, `formatCurrency`, and `pluralize` functions, and return `""` (or `other` for `pluralize`) instead of raising `ValueError` when bound strings cannot be parsed as numbers ([#4460](https://github.com/a2ui-project/a2ui/issues/4460)).
- (v0_8) Topology checks no longer read a plain string property as a child reference because it equals the id of a component on the surface. A v0.8 child is referenced only through a child property (`child`, `children`, `explicitList`, `entryPointChild`, `contentChild`, `template.componentId`, and similar) ([#3344](https://github.com/a2ui-project/a2ui/pull/3344), [#4581](https://github.com/a2ui-project/a2ui/pull/4581)).
- Add `ExecutionContext.validation_config`, the validation rules for one `process_messages`, `process_messages_with_errors`, `process_messages_async`, `process_operation`, or `process_operation_async` call in place of the processor's own. Rules it leaves out are strict, and the processor's own rules apply again to the next call that passes none ([#4584](https://github.com/a2ui-project/a2ui/pull/4584)).

## 0.8.0 (2026-12-02)

- **BREAKING CHANGE**: (v0_9_1) `get_agent_to_renderer_schema_map` and
  `get_agent_to_renderer_schema_json` give the v0.9.1 schema the `$id`
  `https://a2ui.org/specification/v0_9_1/server_to_client.json`, which
  `specification/v0_9_1/json/server_to_client.json` now declares. They gave it
  v0.9's `$id`, which names v0.9's schema, a different document that accepts
  only `"v0.9"` messages. Recommended migration: register the active catalog
  under `https://a2ui.org/specification/v0_9_1/catalog.json` alongside
  `https://a2ui.org/specification/v0_9/catalog.json` when validating v0.9.1
  messages with a JSON Schema registry
  ([#3974](https://github.com/a2ui-project/a2ui/issues/3974),
  [#3975](https://github.com/a2ui-project/a2ui/pull/3975)).
- **BREAKING CHANGE**: (v1_0) `RpcHandler` evaluates nested `@call` objects and `${...}` template expressions inside `callRendererFunction.callFunction.args` under the agent's caller boundary instead of the renderer's, rejecting `rendererOnly` functions and unactivated `requiresUserActivation` functions with `INVALID_FUNCTION_CALL` while permitting `agentOnly` and `rendererOrAgent` functions, and checking nested `@call` objects before any sibling argument executes. Recommended migration: set `allowedCallers` to `"rendererOrAgent"` or `"agentOnly"` on functions nested inside `callRendererFunction` arguments ([#3774](https://github.com/a2ui-project/a2ui/issues/3774), [#4336](https://github.com/a2ui-project/a2ui/pull/4336)).
- **BREAKING CHANGE**: Remove the limit of 5 on nested function calls from `validate_recursion_and_paths`, and remove `MAX_FUNC_CALL_DEPTH`. Function call nesting is bounded only by the global depth limit (`MAX_GLOBAL_DEPTH`), so payloads that failed with `functionCall depth > 5` are now accepted. Recommended migration: drop references to `MAX_FUNC_CALL_DEPTH` ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- **BREAKING CHANGE**: `BaseVersionAdapter.extract_operations` counts each message's depth from `0` inside batch lists and `{"messages": [...]}` wrappers, rejects containers nested deeper than `MAX_GLOBAL_DEPTH` with `A2uiRecursionError`, and checks keys beside `messages` on a wrapper for depth and `path` syntax. Recommended migration: remove invalid values beside `messages` ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- Add an optional `start_depth` parameter to `validate_recursion_and_paths`, a non-negative integer that defaults to `0`, for checking a value held by a container whose depth is already counted ([#4296](https://github.com/a2ui-project/a2ui/pull/4296)).
- Emit `ComponentNode.on_updated` when check-only validation attributes (`is_valid`, `validation_errors`, or `validation_results`) change in `NodeResolver`, including asynchronous `callAgentFunction` check settlement ([#4307](https://github.com/a2ui-project/a2ui/issues/4307), [#4308](https://github.com/a2ui-project/a2ui/pull/4308)).
- Avoid repeated `Catalog.validation_schema` deep copies during internal payload validation and component reference resolution ([#4314](https://github.com/a2ui-project/a2ui/issues/4314), [#4326](https://github.com/a2ui-project/a2ui/pull/4326)).

## 0.7.1 (2026-11-23)

- Add `MessageProcessor.add_catalog(catalog)`, which adds a catalog to a
  processor after it is built. `createSurface` messages, renderer function
  calls and `get_renderer_capabilities` see the catalog from then on; surfaces
  created before the call keep the catalogs they were created with. A catalog
  whose ID the processor already holds is rejected with `A2uiCatalogError`.
  `MessageProcessor.catalogs` is the processor's own list, which `add_catalog`
  appends to; the sequence passed to the constructor is not changed
  ([#3303](https://github.com/a2ui-project/a2ui/issues/3303),
  [#3304](https://github.com/a2ui-project/a2ui/pull/3304)).

## 0.7.0 (2026-11-17)

- **BREAKING CHANGE**: Enforce basic catalog function argument and return-type validation across `StrictBaseModel`, `SchemaValidator`, and `PayloadValidator`: reject `str` and `bool` values on pure `int`/`float` fields (such as `length.min`, `length.max`, `numeric.min`, and `numeric.max`), enforce `anyOf` required-branch constraints (`SchemaKeywords.required_any_of`), enforce RFC 3986 scheme-prefixed URI syntax (`^[A-Za-z][A-Za-z0-9+.-]*:\S*$`) on `"format": "uri"` fields (such as `openUrl.args.url`), and validate declared `returnType` values on nested function calls against the catalog function definition on pre-1.0 surfaces. Recommended migration: pass numeric values to `min` and `max`, supply at least one bound on `length` and `numeric`, pass a scheme-prefixed URI to `openUrl.url`, and match or omit `returnType` on nested function calls ([#4173](https://github.com/a2ui-project/a2ui/issues/4173), [#4187](https://github.com/a2ui-project/a2ui/pull/4187)).
- **BREAKING CHANGE**: (v1_0) Update `ComponentCommon` and `Checkable` schemas, `Catalog.validation_schema`, and `ComponentModel.component_tree` to emit `@catalogId`, `@metadata`, `@accessibility`, and `@checks` on v1.0 surfaces (`ComponentModel.component_tree` writes envelope metadata under `@metadata`), while `PayloadValidator` and `MessageProcessor` gate component `metadata` and `catalogId` envelope handling to v1.0+ surfaces (so pre-1.0 surfaces treat them as ordinary component properties), dual-read legacy bare `catalogId`, `metadata`, `accessibility`, and `checks` when undeclared as custom properties by the component schema, validate `@metadata.extensions` keys as UAX #31 identifiers, reject `null` `@catalogId` / legacy `catalogId`, and reject components specifying both `@`-prefixed and bare forms of the same mixin ([#1376](https://github.com/a2ui-project/a2ui/issues/1376), [#3466](https://github.com/a2ui-project/a2ui/issues/3466), [#3511](https://github.com/a2ui-project/a2ui/issues/3511), [#4012](https://github.com/a2ui-project/a2ui/issues/4012), [#4037](https://github.com/a2ui-project/a2ui/pull/4037), [#4044](https://github.com/a2ui-project/a2ui/pull/4044)).
- Resolve component properties that reference `FunctionCall` directly (including `allOf`-constrained branches) in `GenericBinder` and `NodeResolver` ([#3809](https://github.com/a2ui-project/a2ui/issues/3809)).
- (v1_0) Accept the `path` key of `ChildList` templates in `GenericBinder` ([#3809](https://github.com/a2ui-project/a2ui/issues/3809)).

## 0.6.0 (2026-11-10)

- **BREAKING CHANGE**: (v1_0) Component validation
  (`PayloadValidator.validate_component`, and `MessageProcessor` for calls into
  another catalog) rejects a call to a function whose `allowedCallers` is
  `agentOnly` in a property binding, a check or an action, since only an
  agent's `callRendererFunction` may call one. The error matches the one
  `DataContext` reports when such a call is evaluated. v0.9 catalogs are not
  affected. `PayloadValidator.validate_function` checks only the envelope of a
  call nested in an argument, as component validation does, since the call
  runs in the catalog it names. Recommended migration: bind only
  `rendererOnly` or `rendererOrAgent` functions in components.
  `InternalCallRendererFunctionOp` is exported from `a2ui.core.processing`, and
  `validate_reserved_directives` from `a2ui.core.resolution`
  ([#3534](https://github.com/a2ui-project/a2ui/issues/3534),
  [#4008](https://github.com/a2ui-project/a2ui/pull/4008)).
- **BREAKING CHANGE**: Basic catalog `regex` function (`v0_9` and `v1_0`) now validates patterns against the A2UI portable regex subset (ECMAScript `Pattern` in Unicode mode with no flags), enforces the 4-rule static ReDoS safety guard (`PATTERN_TOO_LONG` at 256 code points, `NESTED_QUANTIFIER`, `OVERLAPPING_ALTERNATION`, and `ADJACENT_OVERLAP`), translates patterns to Python `re` with exact ECMAScript character class and anchor semantics (`\A`, `\Z`, ASCII `\d`/`\w`/`\b`/`\B`, and `\uXXXX`/`\UXXXXXXXX` bracket classes), raises `A2uiExpressionError` with the rejection token on invalid or unsafe patterns, and returns `False` / `{"valid": False}` without raising when the input value exceeds 4,096 Unicode code points. Recommended migration: rewrite patterns that use lookbehind, backreferences, named groups, `\p{...}`, inline flags, or nested/overlapping unbounded quantifiers to the portable subset. Exports `parse_regex_subset`, `check_regex_safety`, `analyze_regex`, `translate_to_python`, `compile_guarded`, `regex_test`, `RegexNode`, `RegexRejection`, `RegexAnalysisResult`, `RegexSyntaxError`, `MAX_REGEX_PATTERN_CODE_POINTS`, and `MAX_REGEX_VALUE_CODE_POINTS` from `a2ui.core` and `a2ui.core.common` ([#3854](https://github.com/a2ui-project/a2ui/pull/3854)).
- **BREAKING CHANGE**: (v1_0) The basic catalog `TextField` requires `value`,
  as the other input components do, so a `TextField` without one fails
  validation instead of accepting input that never reaches the data model.
  Recommended migration: bind `value` to a data model path, such as
  `{"@path": "/form/email"}`. The path does not have to exist yet
  ([#3830](https://github.com/a2ui-project/a2ui/issues/3830), [#3868](https://github.com/a2ui-project/a2ui/pull/3868)).
- **BREAKING CHANGE**: `DynamicBoolean` properties and function arguments now
  coerce any resolved value to a boolean according to the protocol
  specification: booleans are kept as is, `ValidationResult` objects coerce to
  `valid`, strings coerce to `True` only when case-insensitively equal to
  `"true"` (and `False` for `"false"` and all other strings), numbers coerce to
  `value != 0` (`NaN` is `False`), and `None`, absent values, other objects,
  and arrays coerce to `False`. Recommended migration: pass explicit booleans,
  non-zero/zero numbers, `"true"`/`"false"` strings, or `ValidationResult`
  dicts rather than relying on Python truthiness or `None` pass-through
  ([#3850](https://github.com/a2ui-project/a2ui/pull/3850)).
- **BREAKING CHANGE**: On every protocol version, a function call whose
  nested argument call fails no longer runs with `None` for that argument: it
  fails too, and the argument's error is reported once. Recommended migration:
  handle a missing value inside the nested function instead of relying on the
  enclosing one to receive `None`.
  ([#3415](https://github.com/a2ui-project/a2ui/issues/3415),
  [#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3740](https://github.com/a2ui-project/a2ui/pull/3740))
- **BREAKING CHANGE**: Action errors are classified the same way in every
  kind of action. A local function that ran and raised is `EXECUTION_ERROR`,
  in an event action's `context` and `userMessage` as well as in
  `action.functionCall`; previously the event values reported
  `EXPRESSION_ERROR`. A refused call (missing user activation, `agentOnly`,
  invalid arguments) is `EXPRESSION_ERROR` everywhere; previously a
  `functionCall` action refused for user activation reported
  `EXECUTION_ERROR`. `GenericBinder` runs a function call action through
  `DataContext.resolve_action`, so these codes and `requires_user_activation`
  apply there, and its closure returns the result's current value.
  Recommended migration: treat `EXECUTION_ERROR` as a function failure and
  `EXPRESSION_ERROR` as a refused or malformed call.
  ([#3415](https://github.com/a2ui-project/a2ui/issues/3415),
  [#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3740](https://github.com/a2ui-project/a2ui/pull/3740))
- (v1_0) The common types `IndexSystemFunction` schema declares `"returnType": "number"`, like catalog functions do ([#3725](https://github.com/a2ui-project/a2ui/issues/3725), [#4025](https://github.com/a2ui-project/a2ui/pull/4025)).
- (v0_9) Restore `list_style` (`listStyle`) property to basic catalog `List` component schema ([#3956](https://github.com/a2ui-project/a2ui/pull/3956)).
- (v1_0) The basic catalog `regex` function's `pattern` description now names
  the A2UI regex dialect and its safety limits
  ([#3820](https://github.com/a2ui-project/a2ui/pull/3820)).
- (v1_0) Function calls inside `${...}` template expressions of `formatString`
  now inherit the `catalogId` that the enclosing `formatString` call resolved
  to, even when the surface defines a different default `catalogId`, while
  preserving reserved `@`-prefixed system calls such as `${@index()}` as
  catalogless. `DataContext.active_catalog_id` exposes the catalog ID of the
  currently executing function call
  ([#3727](https://github.com/a2ui-project/a2ui/issues/3727)).
- Add `RpcHandler.cancel_surface_calls` to cancel pending outbound agent
  function calls with `RpcErrorCode.CANCELLED`.
- `DataModel` now defensively copies `initial_data` and values passed to `set()`, preventing subsequent caller mutation of input dicts or lists from silently mutating internal state, and `PayloadValidator` now validates component type names against UAX 31 identifier syntax on v1.0+ surfaces.
- (v1_0) `Catalog.from_json()` now rejects function definitions that set
  `requiresUserActivation: true` when `allowedCallers` is not `'rendererOnly'`
  (such as `'agentOnly'` or `'rendererOrAgent'`) by raising `A2uiCatalogError`,
  matching the v1.0 catalog definition schema
  ([#3840](https://github.com/a2ui-project/a2ui/pull/3840)).
- `MessageProcessor` writes an inline `createSurface.dataModel` as one
  `DataModel.set` per top-level key (`/<escaped_key>`, escaping `~` as `~0` and
  `/` as `~1` per RFC 6901) before applying inline `createSurface.components`
  ([#3857](https://github.com/a2ui-project/a2ui/pull/3857)).
- (v1_0) A function call whose function the renderer does not implement
  (undeclared in the catalog the call resolves to, or declared schema-only) is
  sent to the agent with `callAgentFunction`, as the specification's fallback
  routing defines, for bindings, check rules, `action.functionCall` and
  `action.event`. `MessageProcessor` enables it on v1.0 surfaces that have an
  `outbound_listener`. The call names its resolved catalog, and a schema-only
  function's arguments are validated once they resolve and sent with the
  schema's defaults. A call is not sent, and reports `EXPRESSION_ERROR`, when
  its function is `agentOnly`, needs user activation the evaluation lacks, has
  arguments with no JSON form, or is read by a one-shot `resolve_dynamic_value` call, which never sends but may return the answer the surface already holds for the same call. `formatString` template parts and the arguments of an agent's `callRendererFunction` never use the agent: an unimplemented function there is an `EXPRESSION_ERROR` (template parts, which render empty) or an `EXECUTION_ERROR` response (`callRendererFunction`). While the answer is
  pending the value is `None` (a signal with `peek=False`), and a pending
  check rule doesn't fail. Event action values resolve in order, and the first
  failure stops the action. Identical binding calls share one request and a
  cached answer; action calls never do. Evaluate on the event loop that owns
  the surface: off the loop, a call that would have to be sent fails at once.
  Adds `SurfaceModel.agent_function_caller`, `SurfaceModel.settled_agent_answer`,
  `SurfaceModel.call_agent_function`, `SurfaceModel.disposed`,
  `DataContext.is_user_activated`, `MessageProcessor.dispose`,
  `RpcHandler.cancel_surface_calls`, `AgentFunctionCall` and
  `AgentFunctionCaller`.
  ([#3415](https://github.com/a2ui-project/a2ui/issues/3415),
  [#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3740](https://github.com/a2ui-project/a2ui/pull/3740))
- `deleteSurface` cancels the surface's pending agent calls with `CANCELLED`,
  and `MessageProcessor.dispose()` disposes every surface and cancels all
  pending calls. Cancelled calls report no error.
  ([#3415](https://github.com/a2ui-project/a2ui/issues/3415),
  [#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3740](https://github.com/a2ui-project/a2ui/pull/3740))
- (v1_0) Add `AgentFunction`, `AgentFunctionContext` and `AgentFunctionHandler`
  (exported from `a2ui.core`) for catalog functions that run on the agent:
  `AgentFunction(...)` for a `rendererOnly` function defined in code,
  `AgentFunction.from_api(...)` to bind a catalog declaration, and
  `with_handler`. `Catalog.copy_with(agent_functions=...)` adds them, and
  `Catalog.agent_functions` and `Catalog.renderer_functions` list them. An
  agent function's local `$defs` may not define a name differently from the
  catalog's root `$defs` or another agent function (`A2uiCatalogError`)
  ([#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3792](https://github.com/a2ui-project/a2ui/pull/3792)).
- (v1_0) The settled agent function call cache evicts the oldest answer first
  (reading an answer no longer keeps it), and its bound (256 by default) is
  configurable with `MessageProcessorOptions.max_agent_call_cache_entries` or
  `SurfaceModel(max_agent_call_cache_entries=...)`. `RpcHandler.dispose()`
  also removes the outbound listener
  ([#3792](https://github.com/a2ui-project/a2ui/pull/3792)).
- (v1_0) `MessageProcessor.get_renderer_capabilities` now populates `catalogId`
  and the bare `protocolVersion` (for example `'1.0'`) on each inline catalog
  even when the source catalog document omits them.
  [#3382](https://github.com/a2ui-project/a2ui/pull/3382)
- (v1_0) Add `RpcErrorCode.TOO_MANY_PENDING`, for an agent's call to a
  renderer function refused because too many are pending
  ([#3535](https://github.com/a2ui-project/a2ui/issues/3535),
  [#3939](https://github.com/a2ui-project/a2ui/pull/3939)).
- `GenericBinder` treats the value of an undeclared property as an inline
  action only when its only key is `event` or `functionCall`, as in the
  specification's `Action`. A value such as `{"label": ..., "event": ...}`, or
  a list of them, now resolves as plain values instead of action closures
  ([#4086](https://github.com/a2ui-project/a2ui/issues/4086),
  [#4087](https://github.com/a2ui-project/a2ui/pull/4087)).

## 0.5.0 (2026-11-02)

- **BREAKING CHANGE**: `DataContext` refuses a function whose `allowed_callers`
  is `agentOnly`, before running it, so a binding, check or function call
  action that calls one reports an `EXPRESSION_ERROR` instead of running it, as
  the v1.0 specification requires. `RpcHandler` still runs such a function for
  an agent's `callRendererFunction`. Recommended migration: set
  `allowed_callers` to `rendererOrAgent` on a function both the renderer and
  the agent call ([#3483](https://github.com/a2ui-project/a2ui/issues/3483),
  [#3773](https://github.com/a2ui-project/a2ui/pull/3773)).
- From v0.9, a component its catalog declares with no `ComponentId` or
  `ChildList` property has no child references. Previously any of its string
  properties that named a component on the surface, such as an `Icon` named
  `mail` inside the `Row` whose id is `mail`, was read as one, so a valid
  surface could fail topology checks as a cycle. A property declared as a plain
  string is read as text, as the protocol's catalog rules require. v0.8
  catalogs, and components a catalog does not declare, still infer references
  from property names and values.
- **BREAKING CHANGE**: Unify the v1.0 protocol version wire value on `'1.0'`
  (without a `'v'` prefix) across message envelopes, capability objects, and
  catalog documents (`ProtocolVersion.V1_0.value` is now `'1.0'`), while
  continuing to accept `'v1.0'` in `Catalog.from_json`.
  `Catalog.protocol_version` is typed as `ProtocolVersion | str`.
  [#3097](https://github.com/a2ui-project/a2ui/issues/3097),
  [#3726](https://github.com/a2ui-project/a2ui/pull/3726)
- **BREAKING CHANGE**: `validate_composition_constraints` and
  `SurfaceComponentsModel.validate_components_update` apply the `"Surface"`
  `allowedParents` rule only to the surface's root component (`root_id`,
  `"root"` by default), even when another component also references it, and
  check every parent of a component that has several, not only the last one
  in surface order. A non-root component that nothing references is no longer
  checked against `"Surface"`; the topology checks report it as an orphan, or
  allow it. This matches the specification and the TypeScript, Dart and Swift
  SDKs, and changes which payloads are accepted.
  ([#3354](https://github.com/a2ui-project/a2ui/issues/3354),
  [#3360](https://github.com/a2ui-project/a2ui/pull/3360))
- **BREAKING CHANGE**: A `MessageProcessor` without a `validation_config`, as a
  renderer has by default, checks each `updateComponents` against the
  `allowedParents` and `allowedChildren` rules of its catalogs, as the
  TypeScript and Dart SDKs do. Before, it checked nothing, so a payload
  that breaks those rules is now rejected. The check is skipped when no catalog
  of the surface's components declares such rules.
  [#3360](https://github.com/a2ui-project/a2ui/pull/3360)
- Add extension metadata APIs across `SurfaceModel` (`metadata`, `extensions`, `on_metadata_changed`, `set_extension`, `remove_extension`, and `dispatch_action(..., metadata=...)`), `ComponentModel` (`metadata`, `extensions`, `on_metadata_changed`, `set_extension`, `remove_extension`), `ComponentNode` (`metadata` and `on_metadata_changed`), `ComponentContext` and `GenericBinder` (`metadata`, `extensions`, and optional `metadata` on bound action closures), and `ComponentApi` (`metadata` parsed and serialized in `Catalog.from_json()` and `Catalog.to_json()`). Fix `MessageProcessor` to store component `metadata` on `ComponentModel.metadata` outside `ComponentModel.properties` and validate UAX 31 extension keys on component creation as well as updates, and fix Pydantic code generation to emit a distinct `ActionMetadata` wrapper model instead of colliding with `Extensions` ([#3103](https://github.com/a2ui-project/a2ui/issues/3103), [#3468](https://github.com/a2ui-project/a2ui/issues/3468), [#3560](https://github.com/a2ui-project/a2ui/issues/3560), [#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)).
- A function defined without an argument schema (`FunctionApi` or
  `FunctionImplementation` without `schema`) takes any args, as one given
  `schema={}` does: `validation_schema` and `resolved_function_schema` give
  `{}` for it rather than `None`. `Catalog.to_json` writes the `args` of either
  as `{"type": "object", "additionalProperties": true}`, so a catalog read back
  with `Catalog.from_json` accepts any args for it too. `to_json` used to write
  `{"type": "object"}` for `schema={}`, which `from_json` reads as taking no
  args. `to_json` no longer raises `TypeError` for a catalog that holds such a
  function, and neither do the paths that call it: `link_catalogs`, and so a
  `MessageProcessor` of two or more catalogs, and `get_renderer_capabilities`
  with v1.0 inline catalogs.
- (v1_0) `DataContext` reads a `ValidationResult` dict that a function argument
  resolves to by its `valid` boolean wherever the function's argument schema
  types that argument as `DynamicBoolean`, as the specification defines the
  type. This applies to every `DynamicBoolean` argument, in built-in and
  custom catalogs, so `formatNumber`'s `grouping` and a custom function's
  boolean parameters now read a failing validation as `False` rather than as
  a truthy dict; `and`, `or` and `not` already did. Catalogs below v1.0, whose
  validation functions return booleans, are unchanged.
  [#3653](https://github.com/a2ui-project/a2ui/pull/3653)
- Add `map_error_to_renderer_message`, `extract_envelope_error_context`, and `ErrorEnvelopeContext` to `a2ui.core.processing` and the `a2ui.core` public facade, along with `SurfaceGroupModel.on_error` and `MessageProcessor.process_messages_with_errors` for emitting and collecting structured wire-format renderer error messages. [#3580](https://github.com/a2ui-project/a2ui/pull/3580)
- Add `NodeResolver`, `ComponentNode`, and `NodeState` to `a2ui.core.resolution` and the `a2ui.core` public facade for reactive surface node-graph resolution, template expansion, and placeholder/cycle tracking. [#3580](https://github.com/a2ui-project/a2ui/pull/3580)
- (v1_0) Support `@`-prefixed system function calls (such as `${@index()}`) in `ExpressionParser` string interpolation templates, and preserve `ValidationResult.message` on path-bound `CheckRule` conditions in `GenericBinder` while overriding function default messages on evaluated checks. [#3583](https://github.com/a2ui-project/a2ui/pull/3583)
- **BREAKING CHANGE**: Cross-catalog `$ref` resolution across peer catalogs is
  removed. `Catalog.peer_catalogs`, `Catalog.with_peer_catalogs` and
  `link_catalogs` are gone, `inline_local_refs` no longer takes a `peers`
  argument, and `MessageProcessor` no longer links the catalogs passed to it.
  A catalog resolves `$ref`s only against its own document and the protocol's
  `common_types.json`. `Catalog.from_json` raises `A2uiCatalogError` for a
  v1.0 catalog with a `$ref` to any other document, such as
  `basic_catalog.json#/components/Text` or an absolute catalog URI, and never
  fetches it; v0.8 and v0.9 catalogs load as before. Recommended migration:
  bundle referenced components, properties and functions into each catalog so
  it is standalone.
  [#3232](https://github.com/a2ui-project/a2ui/issues/3232),
  [#3575](https://github.com/a2ui-project/a2ui/pull/3575)
- Add `Catalog.derive`, which builds a catalog with a new `catalog_id` from
  the named `components` and `functions` of an existing one and new entries,
  with the `instructions` it is given, and does not keep the source's `$id`,
  title, description or instructions.
  [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- (v1_0) Relaxed v1.0 `CatalogDefinition` schema rules to permit non-object
  catalog `$defs` (such as primitive, enum, or union design tokens), property
  `$ref`s to `#/$defs/...`, and arbitrary vendor/metadata extension keys on
  components and functions. Factored `weight` in the v1.0 basic catalog into
  `#/$defs/Weight` (annotated with `CatalogDef`), inlining leaf catalog `$defs`
  into component schemas in `Catalog.from_json` and
  `Catalog.resolved_component_schema` while restoring `#/$defs/...` references
  in `Catalog.to_json()` and `Catalog.validation_schema`
  ([#2724](https://github.com/a2ui-project/a2ui/pull/2724)).
- Schema validation never fetches a `$ref` over the network. A `$ref` to a
  document that is not available locally fails validation with an
  unresolvable-reference error instead of being downloaded
  ([#3554](https://github.com/a2ui-project/a2ui/pull/3554)).
- (v1_0) The `createSurface` description no longer says that a surface's
  components and data must come in later messages. They can be sent inline in
  `createSurface` or in later `updateComponents` and `updateDataModel` messages.
  [#3678](https://github.com/a2ui-project/a2ui/pull/3678)
- `SchemaValidator.evolve` no longer raises `TypeError` (`_registry`) for a
  subschema that declares its own `$schema`, and keeps the validator's
  registry.
- `to_protocol_version` is exported from the `a2ui.core` public facade.
- Under a `ValidationConfig` that allows dangling references, and orphans or a
  missing root, as an agent mirroring a renderer's surfaces uses,
  `MessageProcessor` checks each `updateComponents` against the components it
  changes rather than copying the surface and walking its whole graph. A
  surface that arrives in many small messages now takes time in proportion to
  its size rather than its square. The checks and the errors they raise are
  unchanged: composition constraints, the root when it is required, and
  self-references, cycles and depth. Other configs check the whole surface as
  before.
- `SurfaceComponentsModel.components_update_applied` reports that a batch
  `validate_components_update` passed has been applied, so that the next check
  can start from what that check found. `MessageProcessor` calls it.
- `SurfaceComponentsModel.insert_component(index, component)` adds a component
  at a position in the model's order, the order its components are iterated
  in. `add_component` still appends.
- `ComponentModel.get_child_references` and `is_v0_8_heuristic_child_prop_key`
  accept any container of known component ids, not only a set.
- A component property declared directly as an array of component ids
  (`{"type": "array", "items": {"$ref": ".../ComponentId"}}`) rather than as a
  `ChildList` is now read as a list of child references under every
  validation config. Previously it was only read that way when an item named
  a component the surface already held, so a strict config now reports an
  item naming a missing component as a dangling reference, and error paths
  read `name[i]` instead of `name.[i]`.

## 0.4.0 (2026-10-17)

- Catalogs can reference components, property schemas and functions in peer
  catalogs with external `$ref`s such as
  `simplified_catalog_v1_0.json#/components/Text`. `Catalog.peer_catalogs`
  lists the peers a catalog resolves them against.
  `Catalog.with_peer_catalogs(peers)` returns a new catalog linked to `peers`
  and leaves the catalog it is called on unchanged. `link_catalogs` returns
  the catalogs linked to one another, with optional `extra_peers`: a catalog
  without cross-catalog references is returned as is, and the others are
  replaced by linked copies. `inline_local_refs` takes an optional `peers`
  argument. A reference names its peer by `catalogId` or `$id`, exactly or by
  path suffix, before falling back to the file name. `common_types.json` and a
  document named exactly `catalog.json` are never peers, and a path ending in
  `/catalog.json` that names no peer refers to the catalog itself.
  `MessageProcessor` links copies of the catalogs passed to it and never
  modifies them, so shared catalogs such as the basic catalog stay unchanged.
- `is_valid_uax31_identifier` and `assert_uax31_identifier` no longer strip a
  leading `@` before checking UAX 31 syntax, and `Catalog.from_json` now rejects
  `@`-prefixed catalog function names and validates function parameter names.
  `PayloadValidator` allows the reserved `@index` system function call on v1.0+
  surfaces while validating user-defined function names against UAX 31.
- **BREAKING**: `a2ui.core.schema.AgentToRendererMessage`,
  `RendererToAgentMessage`, and their legacy aliases now expose the full
  v0.8–v1.0 union instead of being overwritten by v0.9 re-exports. The facade
  no longer re-exports `AGENT_TO_RENDERER_DEFS`, `INLINE_DEF_MARKER`,
  `SchemaKeywords`, `def_ref` or `Annotated`, which leaked through the old
  star imports; import them from their defining modules (#3064).
- **BREAKING**: `Catalog.from_json` keeps each component's and function's
  definition as the document writes it and no longer writes local references
  inline, so `ComponentApi.schema` and `FunctionApi.schema` of a loaded
  catalog may contain `$ref` and `allOf`. To migrate, read
  `Catalog.resolved_component_schema(name)`, `resolved_function_schema(name)`
  and `resolved_theme_schema`, which give the schemas with references
  resolved (#3053).
- `Catalog.from_json` deserializes a catalog document into the catalog model,
  and `Catalog.to_json()` serializes the model back into an unbundled catalog
  document, so `Catalog.from_json(document).to_json()` equals `document`
  (ignoring key order and the order of `enum` and `required`, and excluding
  components and functions omitted from `anyComponent.oneOf` and
  `anyFunction.oneOf`, which `from_json` filters out). No authored JSON is
  cached beside the model:
  - Each component's and function's `schema` is its definition as the
    document writes it, with `allOf` mixins, local `#/$defs/...` and
    `common_types.json#/$defs/...` references, descriptions, closure keywords,
    `allowedParents`/`allowedChildren` and the function's `returnType`,
    `allowedCallers` and `requiresUserActivation`. The resolved schemas are
    computed once per catalog, and `validation_schema`, `PayloadValidator`
    and the component reference map use them.
  - `FunctionApi.is_definition` says whether a function's `schema` is its
    whole catalog document entry rather than the schema of its `args`.
    `from_json` sets it on every function it loads, so `to_json()` writes
    each entry as it was loaded, whatever its shape or name; for a function
    defined in code it defaults to None, which infers it from the schema.
  - `ComponentApi.from_document` and `FunctionApi.from_document` mark entries
    loaded by `from_json`. `to_json()` writes loaded entries, defs and themes
    with their references as written, and points a local reference to a
    common type at `common_types_uri` only in those defined in code. A list
    of `functions` that repeats a `name` raises `A2uiCatalogError`.
  - The catalog keeps the document's top-level fields as attributes:
    `schema_dialect` (`$schema`), `schema_id` (`$id`), `title`,
    `description`, `declared_protocol_version`, `declares_catalog_id`,
    `instructions`, `theme_schema` with its `theme_location` (top-level
    `theme`, v0.8's `styles`, or `$defs.theme`), the shared named `defs`,
    `functions_form` (map or list), `union_defs` and the unknown top-level
    `extras`.
  - `to_json()` assembles the document from those fields. An `anyComponent`
    or `anyFunction` union that lists the entries is derived from them, so a
    transformed catalog lists its own entries; any other union is kept as
    written. A component or function defined by a model is derived from the
    model in the shape of its protocol version, and `common_types_uri` names
    the document its common types references point into. A catalog defined in
    code emits a canonical `protocolVersion` and the unions of its entries;
    an empty union is `{"not": {}}`; a union written as `null` is kept.
    `to_json()` and `validation_schema` are computed once per catalog and
    return a new copy on each call, so a catalog must be treated as immutable
    once built: later changes to its fields are not reflected, and `copy_with`
    derives a changed catalog (#3053).
- The basic catalogs (`a2ui.core.basic_catalog.v0_8`, `v0_9` and `v1_0`)
  rebuild their published catalog documents from their generated models, so
  `BasicCatalog().to_json()` equals the published file without reading it;
  `a2ui-core` ships no catalog JSON. The generated `BasicCatalog` passes the
  document's top-level fields to `Catalog` and its theme as `theme_model`.
  Their `validation_schema` is unchanged except that the v1.0 catalog emits
  the `protocolVersion: "1.0"` its document declares (#3053).
- **BREAKING**: (v0_8) The generated basic catalog models no longer share one
  model between nested objects of different shapes: `CheckBox.value` keeps
  `literalBoolean` (`ValueItem`), and `DateTimeInput.value`, `Slider.value`
  and a `Button` action's context `value` get their own models
  (`DateTimeInputValueItem`, `SliderValueItem`, `ContextValueItem`), so values
  the specification allows are no longer rejected. Nested object models carry
  their descriptions on the fields, with line breaks kept, rather than as
  docstrings. To migrate, build those values with the new models instead of
  `ValueItem` (#3053).
- `Catalog.from_json` reads a v0.8 document's top-level `styles` as the theme
  schema (#3053).
- `Catalog.validation_schema` is the self-contained schema used to validate
  messages, previously `catalog_schema`. `catalog_schema` remains as a
  deprecated alias that emits a `DeprecationWarning`; to migrate, read
  `validation_schema` instead (#3053).
- `Catalog.validation_schema` emits the `protocolVersion` that the catalog
  document declares (including the canonical version of a catalog defined in
  code), in the bare semantic version form that
  `catalog_definition.json` requires (`v0.9.1` becomes `0.9.1`; `to_json`
  keeps it as written). Before v1.0, each function call schema in it
  has the specification's shape: a `returnType` constant, `args` required when
  it has required arguments, and `unevaluatedProperties: false` on the call
  and on its `args` unless the document already decides on unlisted
  properties. v1.0 function entries stay open, since `FunctionCall` closes the
  call (#3053).
- `Catalog.validation_schema` bundles the published common types defs, with
  local references, for every catalog, including catalogs loaded with
  `Catalog.from_json`, which previously got the flat model-derived defs. It
  flattens `allOf` mixins (`ComponentCommon`, `Checkable`, and local `#/$defs/`
  mixins) into flat component `properties` and `required` lists with component
  properties overriding mixin properties, strips envelope keys (`id`,
  `component`, `catalogId`) before reconstructing the canonical component
  envelope, prunes `ComponentCommon`, `Checkable` and inlined local mixins from
  `$defs`, and propagates `$ref` target descriptions onto reference objects. A
  catalog without functions gets `anyFunction: {"not": {}}`, so the bundled
  `FunctionCall` admits no catalog function call. From v0.9, a theme
  object schema that does not decide on unlisted properties gets
  `additionalProperties: true`. A `title` keyword written in a catalog document
  is kept instead of being stripped (#3036, #3053).
- `Catalog.from_json` reads a v0.9 function's return type from its
  `returnType` constant, so `FunctionApi.return_type` is no longer `any` for
  the published v0.9 basic catalog's functions (#3053).
- `Catalog.copy_with(components=, functions=, defs=)` returns a copy that
  keeps the document fields, lists its own entries in the unions it derives,
  and drops the authored definitions that only the dropped entries
  referenced (#3053).
- `Catalog.from_json` sets a function's `description` from its definition
  (#3053).
- `Catalog.from_json` no longer raises when neither the document nor the
  `protocol_version` argument names a protocol version; the catalog defaults
  to v0.9 (#3053).
- **BREAKING**: From v1.0, `MessageProcessor.get_renderer_capabilities`
  builds `inlineCatalogs` from `Catalog.to_json()` instead of the bundled
  schema, matching the v1.0 `catalog_definition.json` shape, so an inline
  catalog keeps its external `common_types.json` references (#3053).
- **BREAKING** (v1_0): Components and function calls that name no
  `catalogId` resolve against the surface's default catalog, and fail if the
  surface has none, instead of falling back to the first registered catalog.
  An updated component no longer keeps the catalog of its previous version.
- **BREAKING** (v1_0): `MessageProcessor` checks each nested function call
  against the catalog it resolves to, and a call whose catalog can't be
  resolved raises `A2uiCatalogError`, as a component does, even without a
  validation config. Argument errors from these checks are reported together
  with the component schema errors of the same update, in one
  `A2uiValidationError`, which reports a detail found by both checks once.
- (v1_0) `PayloadValidator` fully checks a nested call when it runs in the
  validator's catalog: when it names that catalog, or names no `catalogId` in
  a component that names none either. Any other call runs in a catalog the
  validator can't see, so only its envelope is checked: function and argument
  identifiers, and `args` must be an object; `MessageProcessor` checks it against the catalog it resolves to.
  `SurfaceComponentsModel.validate_components_update` applies the same rule,
  using whether each component's catalog is the surface default. Nested calls
  are checked even in a component whose type the catalog doesn't define and
  the validation config allows (`allow_unknown_elements`).
- **BREAKING**: `DataContext.is_v10` is renamed to `DataContext.at_least_v10`, since it is true for v1.0 and every later version.
- **BREAKING**: `DataContext` reports a function call whose catalog can't be resolved on the surface error channel with code `CATALOG_ERROR` instead of `EXPRESSION_ERROR`. Other evaluation failures, including a function missing from its resolved catalog, keep `EXPRESSION_ERROR`.
- (v1_0) `MessageProcessor` rejects a component whose `catalogId` is not a string with `A2uiValidationError`, as it does for a function call, instead of failing to find the catalog.
- **BREAKING**: `ComponentModel` requires a catalog:
  `ComponentModel(component_id, component_type, catalog, properties=None)`.
  The legacy `ComponentModel(id, type, properties)` form and a `None` catalog
  are no longer accepted. `MessageProcessor` raises `A2uiCatalogError` before
  creating a model when neither the component nor the surface names a
  catalog.
- (v1_0) A component's JSON schema no longer judges the function or args of a
  nested call: the published `FunctionCall` def, which ties every call to the
  functions of the component's catalog, is replaced by its envelope (`@call`,
  `args`, `catalogId`) during component validation. So a JSON catalog built
  from the generated or published basic schema accepts a call that names
  another catalog, and the call is judged by the nested-call checks above
  instead. Nested-call errors are now reported at the call's location in the
  component (for example `components.t1.text.args.value`) rather than as
  `functions.<name>...`, without a second, vaguer schema error for the same
  call.
- (v1_0) An empty `catalogId` names a catalog, as any string does, so a
  component or function call with `catalogId: ""` fails catalog resolution
  instead of falling back to the surface default, and a direct
  `PayloadValidator` treats it as another catalog. A non-string `catalogId`
  on a nested call is a `type_mismatch` error.
- (v1_0) Reserved `@` system functions such as `@index` need no catalog: they
  are validated and run without catalog resolution, on any surface. A system
  function call that names a `catalogId` is rejected (`extra_field`), and
  `DataContext` reports it as an `EXPRESSION_ERROR` instead of running it.
- (v1_0) A nested call with an empty `@call` name is rejected as an invalid
  identifier instead of being skipped.
- (v1_0) `catalogId` and `metadata` are component envelope keys, like `id` and
  `component`: `PayloadValidator` leaves them out when a component's JSON
  schema or Pydantic model doesn't declare them, so a closed schema accepts a
  component that names its catalog. A `catalogId` left out this way must
  still be a string.
- **BREAKING** (v1_0): Every component in `updateComponents` must name its
  `component` type, as the specification requires; an update of an existing
  component that leaves it out is rejected.
- (v0_9) A function call's `catalogId` is ignored, since v0.9 function calls
  have no such field, so the call always runs in the surface catalog.
  Previously a call naming a catalog the surface lacked raised
  `A2uiCatalogError`. `PayloadValidator` likewise checks such a call against
  its catalog instead of only checking its identifiers.
- **BREAKING**: `SurfaceModel.default_catalog` and `SurfaceModel.catalog` are
  now `CatalogApi | None`, since a v1.0 surface may have no default catalog.
  New `SurfaceModel.protocol_version` holds the surface's version.
- New `SurfaceModel.resolve_catalog`, which resolves the catalog a component
  or function call runs in. New `validate_system_function`
  (`a2ui.core.validation`) and `is_system_function_name` (`a2ui.core.catalog`).

## 0.3.0 (2026-10-08)

- `inline_local_refs` is exported from `a2ui.core`. It writes a schema's local
  `#/` references inline, keeping references to common types, as
  `Catalog.from_json` does
  ([#2966](https://github.com/a2ui-project/a2ui/pull/2966)).
- (v1_0) The basic catalog's `and`, `or` and `not` read a ValidationResult
  operand by its `valid` member instead of treating every non-empty dict as
  truthy, so the v1.0 specification's nested
  `and(required, or(required, required))` check is false when a field is
  empty. The v0.9 catalog keeps plain truthiness, since its validators return
  booleans.
- **BREAKING**: `DataContext` validates a function call's arguments as
  written, before resolving the bindings and nested calls in them, and passes
  the resolved values to the function body without validating them again.
  The catalog's argument schema describes the written shape (a
  `DynamicBoolean` admits a `{"@call": ...}`), so validating the resolved
  values rejected, for example, the ValidationResult a v1.0 validator returns
  to `and`, `or` or `not`. This matches web_core. Accordingly,
  `FunctionImplementation.execute` no longer validates its arguments; callers
  that invoke it directly validate the written arguments first, with
  `PayloadValidator.validate_function` or the function's schema model.
- **BREAKING**: `ComponentModel.component_tree` names the component under
  `component`, as an `updateComponents` message does, instead of `type`. A
  property named `type` no longer replaces the component type in the tree,
  and is kept. `ComponentModel.validate` validates that same dict, so a
  property named `component` or `id` no longer replaces the model's own
  during validation ([#2930](https://github.com/a2ui-project/a2ui/pull/2930)).
- The path syntax and function call depth checks in
  `validate_recursion_and_paths` also read v1.0's `@path` and `@call`. A v1.0
  payload with a malformed `@path`, or with `@call` expressions nested deeper
  than the limit, used to pass validation
  ([#3013](https://github.com/a2ui-project/a2ui/pull/3013)).
- JSON Schema patterns are validated with `regex` (`SchemaValidator` in
  `a2ui.core.validation`), supporting Unicode property escapes such as
  `\p{XID_Start}` and `\p{XID_Continue}` natively and anchoring `$` to the end
  of the string per ECMA-262. `clean_schema_node` leaves `const`, `enum`,
  `default`, and `examples` values untouched.
- `PayloadValidator` reports invalid `Extensions` keys even with
  `allow_unknown_elements`.
- Catalog schemas reference `DynamicStringList` for string list values, as the
  basic catalog does, instead of `DynamicValue`.
- Patch and pre-release protocol versions use the common types of their release
  line (`1.0.0-rc.1` uses v1.0). Unparsable versions raise `A2uiCatalogError`
  when a catalog schema is built.
- `GenericBinder` binds `$ref`s to catalog-defined dynamic defs (for example
  `DynamicDate`).
- Add `CatalogApi`, the name for a schema-only `Catalog[ComponentApi, FunctionApi]`, exported from `a2ui.core`. `Catalog.from_json` returns it.
- Execute `functionCall` and `call` component actions locally in `GenericBinder` and prevent `SurfaceModel.dispatch_action` from emitting them as agent-facing `on_action` events.
- `ExpressionParser` accepts number literals with a leading decimal point
  (`.5`, `-.5`, `+.5`, `.5e2`), including as function-call arguments. `.foo`
  and `./x` are still paths.
- `ExpressionParser` raises `A2uiExpressionError` for a number literal outside
  the double range, such as `1e999` or a 400-digit integer. It used to return
  `inf` for float literals and an exact `int` for integer literals. Integer
  literals longer than 4,300 digits no longer raise a bare `ValueError`.
- **BREAKING**: Optional JSON Schema `default` annotations in generated v0.9
  and v1.0 Pydantic models are kept in field descriptions instead of becoming
  field values. `const` values remain fixed.
- **BREAKING**: `BasicCatalog` from `a2ui.core.basic_catalog` is a factory that
  returns the basic catalog of a protocol version, for example
  `BasicCatalog("0.9")`. The package no longer re-exports the v0.9 basic
  catalog's symbols; import them from `a2ui.core.basic_catalog.v0_9`.
- The v0.8 basic catalog's `catalog_id` is the v0.8 standard catalog ID,
  `https://a2ui.org/specification/v0_8/standard_catalog_definition.json`.
- **BREAKING**: `PayloadValidator`, `SurfaceModel`, `SurfaceGroupModel`,
  `DataContext`, and `RpcHandler` are no longer generic. They take `CatalogApi`
  catalogs, so remove type arguments such as
  `SurfaceModel[MyComponent, MyFunction]`.

## 0.2.0 (2026-09-28)

- **BREAKING**: Module paths and validation interfaces moved or changed in v0.2.0. Deprecation shims are provided for renamed public module paths; importing them emits a `DeprecationWarning` naming the new path. These shims will be removed in `v0.3.0`.

  **Shimmed Modules (Deprecated; removal in v0.3.0):**

  | Old Path (`v0.1.x`)                                                                  | New Path (`v0.2.0`)                                                                       | Notes                                                |
  | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------- |
  | `a2ui.core.basic_catalog.{components,function_apis,function_impls,styles}`           | `a2ui.core.basic_catalog.v0_9.{components,function_apis,function_impls,styles}`           | Re-exports v0.9 basic catalog symbols                |
  | `a2ui.core.basic_catalog.expression_parser`                                          | `a2ui.core.expressions.expression_parser`                                                 | Re-exports `ExpressionParser`, `Scanner`, and limits |
  | `a2ui.core.schema.{client_capabilities,client_to_server,constants,server_to_client}` | `a2ui.core.schema.v0_9.{client_capabilities,client_to_server,constants,server_to_client}` | Also aliases `A2uiClientError*` and `SPEC_VERSION*`  |

  **Unshimmed Internal Modules & Renames:**

  Internal modules were moved without shims; callers should import from the new paths directly:
  - `a2ui.core.rendering` (and `.component_context`, `.data_context`, `.generic_binder`): moved to `a2ui.core.resolution` (and matching submodules).
  - `a2ui.core.validating` (and `.integrity_checker`, `.topology_analyzer`): moved to `a2ui.core.validation` (and `a2ui.core.state.validation_helpers`).
  - `validate_component_integrity`: moved to `a2ui.core.validation` as `(components: dict[str, ComponentModel], root_id: str = ROOT_ID, config: ValidationConfig | None = None) -> None`.
  - `analyze_topology`: moved to `a2ui.core.validation` as `(components: dict[str, ComponentModel], root_id: str = ROOT_ID, config: ValidationConfig | None = None) -> set[str]`.

  **Removed Modules and APIs:**

  | Removed (`v0.1.x`)                                                                               | Replacement (`v0.2.0`)                                                             |
  | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
  | `a2ui.core.validating.validator` (`A2uiValidator`, `A2uiValidatorError`)                         | `a2ui.core.validation.PayloadValidator`                                            |
  | `a2ui.core.validating.catalog_schema_validator` (`CatalogSchemaValidator`, `extract_ref_fields`) | `a2ui.core.catalog.reference_map` (`ComponentRefSpec`, `build_component_ref_map`)  |
  | `a2ui.core.validating.integrity_checker.get_component_references`                                | `ComponentRefSpec.extract_child_references`, `ComponentModel.get_child_references` |
  | `a2ui.core.state.{node_graph,component_node}` (`NodeGraph`, `ComponentNode`)                     | Removed                                                                            |
  | `a2ui.core.basic_catalog.locale_config`                                                          | `a2ui.core.basic_catalog.locale_formatting` (Babel/CLDR)                           |
  | `a2ui.core.basic_catalog.operator_apis`                                                          | `a2ui.core.basic_catalog.v1_0.operator_apis`                                       |
  | `get_client_capabilities`, `get_client_data_model`                                               | Removed                                                                            |
  | `SPEC_VERSION`                                                                                   | `PROTOCOL_VERSION` (in `a2ui.core.schema.v0_9.constants`)                          |
  | `A2uiClientErrorMessage`                                                                         | `A2uiRendererErrorMessage`                                                         |
  | `Catalog(spec_version=)`                                                                         | `Catalog(protocol_version=)`                                                       |
  | `MessageProcessor(strict_mode=)`                                                                 | `MessageProcessor(options=)`                                                       |

- **BREAKING**: `DataModel` stores data values by reference instead of making deep copies. Callers that mutate nested objects after setting them in `DataModel` will update internal state directly.
- **BREAKING**: `A2uiRpcError` argument order is now `(message, code, ...)`.
- **BREAKING**: `DataModel.set` now raises `A2uiDataError` instead of resetting the root when attempting to traverse or set a subpath under a primitive root value.
- **BREAKING**: `SurfaceComponentsModel.add_component` now raises `A2uiStateError` if a component with the same ID already exists in the model.
- **BREAKING**: pending RPC requests on `RpcHandler.dispose()` are now rejected with error code `CANCELLED` (previously `DISPOSED`).
- `SurfaceModel` now accepts a `root_id` parameter (defaulting to `"root"`) and provides a deprecated `catalog` property aliasing `default_catalog`.
- `SurfaceComponentsModel.detect_cycles` now correctly ignores disconnected orphan components by passing `allow_orphan_components=True` to topology analysis, reporting cycle and depth limit violations exclusively.
- Bound function calls to `MAX_FUNCTION_CALL_ARGS` (1,000 arguments) across both `PayloadValidator.validate_function` and runtime `DataContext._execute_function` resolution.
- Bound expression template strings to `MAX_EXPRESSION_TEMPLATE_LENGTH` (10,000 characters) and parsed expression segments to `MAX_EXPRESSION_PARTS` (1,000 parts) in `ExpressionParser`.
- Add SemVer parsing and comparison utilities (`SemVer`, `compare_semver`, `is_at_least_version`, `normalize_version_string`, `parse_semver`, `to_canonical_version`, `to_semver`) in `a2ui.core.common.semver`.
- Add `A2uiProtocolVersion` and `ProtocolVersion` enum in `a2ui.core.schema`.
- Remove `A2uiCompileError` from `a2ui_core` exception hierarchy.
- **BREAKING**: locale formatting now comes from CLDR by way of `babel`,
  replacing the hand-rolled locale tables. Currency, number, date month and
  weekday names, and plural category selection now match what the TypeScript
  engine gets from `Intl`. That was the point: the two engines previously
  disagreed for every locale other than `en-US`, on the symbol chosen and on
  which Unicode space separates it from the amount.

  `a2ui.core.basic_catalog` no longer exports `LocaleFormattingRules`,
  `register_locale_rules`, `get_locale_rules` or `CURRENCY_SYMBOLS`, and
  `locale_config.py` is deleted. `register_locale_rules` was the extension
  point for registering a custom locale; that capability goes away rather than
  moving, because `babel` resolves locales from CLDR only.

  `babel` is added as a runtime dependency.

  `babel` reads its patterns and symbols from CLDR but does not implement
  CLDR's `currencySpacing`, which ICU does apply. The package supplies that
  rule itself, so a currency whose symbol is alphabetic is separated from the
  amount by U+00A0 as `Intl` separates it: `CHF 1,234.56`, not `CHF1,234.56`.
  This affects the assigned codes `CHF`, `SEK`, `DKK`, `CZK` and `PLN` among
  others, in `en-US` as well as elsewhere.

  One difference from `Intl` remains. For Arabic locales such as `ar-EG`,
  `Intl` shapes digits in Eastern Arabic numerals while `babel` emits Latin
  ones. `babel` offers no way to close this: requesting the locale's default
  numbering system converts the separators but not the digits, which agrees
  with neither engine.

  A locale tag the catalog cannot use falls back to `en_US` rather than
  raising. `babel` raises for a malformed tag and for a well-formed tag CLDR
  does not carry, such as `xx-YY`, either of which would otherwise abort every
  format call made by a catalog built with it. The TypeScript engine falls back
  for the same tags.

- **BREAKING**: the `Dynamic*` schema aliases no longer coerce a value of the
  wrong primitive type. Each admits one primitive type, a data binding, or a
  function call, matching the TypeScript engine and the specification. What
  changes in practice:
  - `DynamicNumber` rejects the string `"1"`, which previously validated as
    `1.0`, and rejects `True`, which previously validated as `1`.
  - `DynamicBoolean` rejects `1`, `0` and `"true"`, which previously validated
    as `True`, `False` and `True`.
  - `DynamicValue` keeps an integer as an integer. It admitted `float` but not
    `int`, so a payload carrying `1` came back as `1.0`.
  - `DynamicString` and `DynamicStringList` are now declared strict for
    consistency. This is not a behaviour change: pydantic already refused to
    coerce other primitives into a string.

  Data bindings and function calls are unaffected.

- The v0.9 and v1.0 basic catalogs no longer register `add`, `subtract`, `multiply`,
  `divide`, `equals`, `not_equals`, `greater_than`, `less_than`, `contains`,
  `starts_with` or `ends_with`. The published catalogs declare exactly 14
  functions, and none of these operators is among them, so an agent had no way to know
  they were callable. `a2ui.core.basic_catalog` no longer exports their
  API classes or implementations, aligning Python engine behavior with the
  reference typescript implementation.

- The v1.0 `formatDate` `ISO` pattern now returns the UTC instant with exactly
  three fractional digits, as `web_core` does. It previously echoed back
  whichever offset the input carried, so `2025-01-01T12:00:00+02:00` formatted
  as itself instead of `2025-01-01T10:00:00.000Z`. A timestamp without an
  offset is read as UTC, so the result no longer depends on the host time zone.

- The v1.0 `pluralize` function now falls back to the `other` form only when
  the selected category is absent, not when its value is empty. A caller that
  supplies `zero: ""` gets an empty string, matching `web_core`; previously the
  empty form was discarded and the `other` form rendered in its place.

- `ExpressionParser.MAX_DEPTH` is 100, up from 10, matching `web_core` and the
  Swift engine. An expression nested between 11 and 100 levels deep was
  rejected here and accepted there.

- A function-call argument now counts toward the expression parser's recursion
  depth, as it does in `web_core`. Only nested interpolations were counted
  before, so `${f(a: ${f(a: ...)})}` written as `${f(a: f(a: ...))}` recursed
  unchecked and raised `RecursionError` from the interpreter rather than a
  parse error.

- `Catalog.from_json` accepts a `common_types_schema` argument and rewrites
  cross-document references such as `common_types.json#/$defs/ChildList` into
  local `#/$defs/...` pointers, satisfying them from the supplied document or
  from the built-in definitions. Catalogs that reference the published shared
  types now load without the `specification/` tree on disk, and the validator
  no longer reads schema files at runtime.
- Deleting a list index past the end of the list is now a no-op. It previously
  padded the list with `None` up to that index, so deleting `/items/10` from a
  three-element list produced an eleven-element list.
- The shared type definitions used to satisfy `common_types.json` references
  are now checked against the published document by a test, with an explicit
  list of the definitions that intentionally differ. Descriptions on
  `AccessibilityAttributes`, `DynamicString`, `DynamicNumber` and
  `DynamicBoolean` were brought back into line with the specification.
- The conformance harness now fails, rather than silently skipping, when a
  suite cannot be parsed, when a case has no `name` or `action`, or when an
  action has no handler. Suites the core library cannot run are named in
  `UNRUNNABLE_SUITES` with a reason.
- Move `@index` (`IndexApi`, `IndexArgs`, `IndexImplementation`) from
  `a2ui.core.basic_catalog.v1_0` (`v1_0/operator_apis.py` removed) to
  `a2ui.core.catalog`, where `system_functions_for` supplies it to v1.0 and
  later catalogs.

## 0.1.1

- Enable type checks across `a2ui_core` (#1816).
- Fix `MessageProcessor.get_client_capabilities` exporting `None` into `inlineCatalogs` for programmatically created catalogs.
- Optimize component validation with cached Pydantic `TypeAdapter` on `ComponentImplementation`.

## 0.1.0

- Initial standalone release of `a2ui_core` (split from `a2ui_agent`).

## 0.0.4

## 0.0.3

## 0.0.1
