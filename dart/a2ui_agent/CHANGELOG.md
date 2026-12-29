# [a2ui_agent](https://pub.dev/packages/a2ui_agent) Changelog

## 0.8.0

<!-- release-notes: dart-a2ui_agent 0.8.0 range dart/a2ui_agent/v0.7.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Breaking: Requires `a2ui_core` `^0.12.0` for compatibility with the breaking `a2ui_core` `0.12.0` release (see `dart-a2ui_core` `0.12.0` in upstream release notes). Migration: update your `a2ui_core` dependency constraint to `^0.12.0` and adapt to `a2ui_core` `0.12.0`'s breaking changes (`MessageProcessor.addCatalog` now propagates newly registered catalogs to existing protocol-compatible surfaces, and `ExpressionParser` now parses `null` as `null` instead of `''`).
- Fix `CatalogSchemaHelper` in A2UI Express to search `$ref` and `allOf`/`oneOf`/`anyOf` combinators before falling back to `additionalProperties`, so properties declared inside combinators alongside `additionalProperties` (such as `action` on list items) resolve properly ([#4600](https://github.com/a2ui-project/a2ui/pull/4600)).

## 0.7.0

<!-- release-notes: dart-a2ui_agent 0.7.0 range dart/a2ui_agent/v0.6.0..f247affbfb1aaa5e2adb3f57c8fa5102fbfa8701 -->

- Breaking: Requires `a2ui_core` `^0.11.0` (`a2ui_agent` exposes `a2ui_core` types in its public API). Migration: update `a2ui_core: ^0.10.0` -> `a2ui_core: ^0.11.0` in `pubspec.yaml` and apply the `a2ui_core` `0.11.0` breaking changes.
- Breaking: (v1_0) `RendererState.checkTopology` and `validatePayload` on created surfaces (and therefore `Parser.parseResponse` and `ResponseStream`) now reject v1.0 `{"@call": "@index"}` calls on components reachable from the surface root without crossing a `{componentId, path}` list template, throwing `A2uiValidationError`. Migration: move `{"@call": "@index"}` calls onto components rendered inside a `{componentId, path}` list template (`root -> Component(@index)` -> `root -> List(template: {componentId, path}) -> Component(@index)`). ([#4358](https://github.com/a2ui-project/a2ui/pull/4358))
- Add `assumeUnknownSurfaces` and `surfaceCatalogIds` parameters to `RendererState` so an agent can validate updates targeting surfaces created by another agent. ([#4331](https://github.com/a2ui-project/a2ui/pull/4331))
- Add `RendererState.commit`, `RendererState.surfaceCatalogs`, optional `{String? surfaceId}` on `ExpressCompiler.compile`, and `package:a2ui_agent/experimental.dart` exporting `CatalogSchemaInspector`, `PropertyInfo`, `PropertyKind`, `PropertyValueType`, and `resolveDefaultCatalogId`. ([#4679](https://github.com/a2ui-project/a2ui/pull/4679))
- Write multi-line strings as raw triple-quoted strings (`r"""..."""`) in the Express decompiler (falling back to escaped `"""..."""` when a value contains `"""` or ends with `"`), update Express prompt guidance to match, and preserve `r`/`R` raw-string prefixes across chunk boundaries in `ExpressResponseStream` so trailing backslashes do not swallow closing `</a2ui>` tags. ([#4480](https://github.com/a2ui-project/a2ui/pull/4480))
- Deduplicate component property details shared by a strict majority of components into a `Common Component Properties` section in `ExpressPromptGenerator` prompts for catalogs with two or more components. ([#4421](https://github.com/a2ui-project/a2ui/pull/4421))
- Update `DirectJsonPromptGenerator.generateBaseRules` for v1.0+ catalogs to state the UAX #31 component-ID rule. ([#4615](https://github.com/a2ui-project/a2ui/pull/4615))
- Clarify A2UI Express prompt rules for plain-text responses without `<a2ui>` blocks, `_` placeholders instead of `null` for optional positional arguments, and `surface(surfaceId, update=true)` for updating existing surfaces. ([#4692](https://github.com/a2ui-project/a2ui/pull/4692))
- Fix `RendererState.of` held function call delivery to use `MessageProcessor.processMessagesWithErrors` under the processor's own config so a call whose target surface is deleted in the same frame does not throw after commit or drop subsequent held calls. ([#4689](https://github.com/a2ui-project/a2ui/pull/4689))

## 0.6.0

- **Breaking:** Requires `a2ui_core` `^0.10.0`, whose types this library
  re-exports.

- **Breaking:** (v1_0) With the updated `a2ui_core`, `validatePayload`, `RendererState.apply`, and the inference format parsers check function calls nested in `callRendererFunction.callFunction.args` under the agent's caller boundary instead of the renderer's, rejecting `rendererOnly` functions while accepting `agentOnly` and `rendererOrAgent` functions. Set `allowedCallers` to `rendererOrAgent` or `agentOnly` on functions nested inside `callRendererFunction` arguments ([#3774](https://github.com/a2ui-project/a2ui/issues/3774), [#4336](https://github.com/a2ui-project/a2ui/pull/4336)).
- **Breaking:** `resolveCatalogs` and `readRendererCapabilities` reject inline catalogs whose local `#...` `$ref` pointers do not resolve against the inline catalog document or the protocol version's `common_types.json`, throwing `A2uiCatalogError` naming the inline `catalogId` and `$ref` even when `acceptsInlineCatalogs` is `false`. `resolveCatalogs` also emits a `dart:developer` warning log when an accepted inline catalog is dropped because its `catalogId` is already active. Recommended migration: point each local `$ref` in an inline catalog to a definition declared in that inline catalog or in the target protocol version's `common_types.json` ([#3165](https://github.com/a2ui-project/a2ui/issues/3165), [#4367](https://github.com/a2ui-project/a2ui/pull/4367)).
- **Breaking:** `PromptGenerator` declares `catalogs` and renders its snippet
  from three sections, `generateBaseRules()`,
  `generateCatalogInstructions({catalog})` and `generateExamples({catalog})`,
  which `generate()` joins with the new `assembleInstructions`. `generate()`
  is `@nonVirtual`, so a custom format implements `catalogs` and the sections
  instead of overriding it. The Express prompt now introduces its examples
  with `### Examples:`, like the direct JSON prompt, instead of `## Examples`
  ([#4217](https://github.com/a2ui-project/a2ui/pull/4217)).
- `ExpressPromptGenerator` (`promptSnippet`) now documents component property
  descriptions shared by a strict majority of a catalog's components once in a
  `Common Component Properties` section while keeping full positional component
  signatures and preserving per-component description overrides
  ([#3403](https://github.com/a2ui-project/a2ui/issues/3403), [#4421](https://github.com/a2ui-project/a2ui/pull/4421)).
- `ExpressPromptGenerator` (`promptSnippet`) now traverses `oneOf`, `anyOf`,
  `allOf`, and locally flattened `DataBinding`, `FunctionCall`, `ChildList`, and
  `Action` wire envelopes when generating property map-key instructions and
  `(static)` / `(component ID)` / `(action)` annotations, and aligns
  post-description indented headings to `Map keys:` and `List of maps keys:`
  ([#3400](https://github.com/a2ui-project/a2ui/issues/3400),
  [#4184](https://github.com/a2ui-project/a2ui/pull/4184)).
- (v0_9_1) `DirectJsonPromptGenerator` gives the v0.9.1 agent-to-renderer schema the `$id` `https://a2ui.org/specification/v0_9_1/server_to_client.json`, which `specification/v0_9_1/json/server_to_client.json` declares. It gave it v0.9's `$id` ([#3974](https://github.com/a2ui-project/a2ui/issues/3974), [#3975](https://github.com/a2ui-project/a2ui/pull/3975)).
- Add `Skill`, `SkillSet` and `SkillGenerator`, which build `SKILL.md` skill
  packages from an inference format and its catalogs: one monolithic skill, a
  core skill with the format's rules, a skill per catalog, or a `SkillSet` of
  all of them that `exportToDirectory` writes to disk
  ([#4217](https://github.com/a2ui-project/a2ui/pull/4217)).
- Express format rejects binding multiple catalogs targeting a protocol version
  before v1.0 with an `A2uiCatalogError`, matching the v1.0 multi-catalog
  specification ([#3341](https://github.com/a2ui-project/a2ui/issues/3341),
  [#4277](https://github.com/a2ui-project/a2ui/pull/4277)).

## 0.5.0

- **Breaking:** Requires `a2ui_core` `^0.9.0`, whose types this library
  re-exports.

- **Breaking:** Raises the minimum Dart SDK bound from `sdk: ">=3.10.0 <4.0.0"` to `sdk: ">=3.13.0 <4.0.0"`. Upgrade to Dart 3.13.0+ before updating to this release ([#4305](https://github.com/a2ui-project/a2ui/pull/4305)).

## 0.4.0

- **Breaking:** Requires `a2ui_core` `^0.8.0`, whose types this library
  re-exports.

- **Breaking:** (v1_0) Emit `@catalogId`, `@metadata`, `@accessibility`, and
  `@checks` on v1.0 components in `ExpressCompiler`, `DirectJsonResponseStream`,
  `MessageReader`, and `RendererState`, while keeping v0.9 component output
  bare. `ExpressDecompiler` reads both `@`-prefixed and legacy bare component
  envelope keys on v1.0 payloads when the component schema does not declare a
  custom property with the same bare name
  ([#1376](https://github.com/a2ui-project/a2ui/issues/1376),
  [#3403](https://github.com/a2ui-project/a2ui/issues/3403),
  [#3466](https://github.com/a2ui-project/a2ui/issues/3466),
  [#4012](https://github.com/a2ui-project/a2ui/issues/4012),
  [#4044](https://github.com/a2ui-project/a2ui/pull/4044)).
- Add explicit type annotations to internal local and pattern variables to satisfy the `specify_nonobvious_local_variable_types` analyzer lint on Dart 3.15+ ([#4233](https://github.com/a2ui-project/a2ui/pull/4233)).

## 0.3.0

- **Breaking:** Requires `a2ui_core` `^0.7.0`, whose types this library
  re-exports.

- Add `readRendererCapabilities(metadata, version)`, `a2uiClientCapabilitiesKey`,
  and `a2uiRendererCapabilitiesKey` to extract and validate
  `A2uiRendererCapabilities` from transport metadata.
  [#4013](https://github.com/a2ui-project/a2ui/pull/4013)
- (v1_0) Express compiles, decompiles and prompts the protocol's system
  functions, which no catalog defines: `@index()` and `@index(offset=1)`
  compile to `{"@call": "@index", ...}` without a `catalogId`, the decompiler
  writes such calls back as `@index(...)`, and the v1.0 Express prompt lists
  `@index(offset?)`. Before v1.0, `@index()` is a validation error
  ([#3725](https://github.com/a2ui-project/a2ui/issues/3725), [#4025](https://github.com/a2ui-project/a2ui/pull/4025)).

## 0.2.0

- **Breaking:** Requires `a2ui_core` `^0.6.0`, whose types this library
  re-exports.

- (v1_0) `validatePayload` accepts a `callRendererFunction` on a surface the
  payload never named, as it does an update to one, since an earlier payload
  may have created it. A surface the payload deleted earlier, or creates only
  later, is still rejected. With `a2ui_core`'s checks, `validatePayload`,
  `RendererState.apply` and the parsers also reject an `agentOnly` function
  bound into a component, and one nested in the arguments of a
  `callRendererFunction`, a nested `@index` call there, and a data binding
  there that holds a non-string `@path` or a field other than `@path`. A call
  nested there that names no `catalogId` is checked against the default
  catalog of the surface the message names; on a surface the payload only
  assumes, whose default catalog is unknown, it passes if some active catalog
  declares the function and the renderer may
  make the call
  ([#3534](https://github.com/a2ui-project/a2ui/issues/3534),
  [#4008](https://github.com/a2ui-project/a2ui/pull/4008)).
- Export `agentCallableFunctions` from `package:a2ui_agent/a2ui_agent.dart` to return the names of functions across active catalogs that the agent may invoke via `callRendererFunction` ([#3864](https://github.com/a2ui-project/a2ui/pull/3864), [#3880](https://github.com/a2ui-project/a2ui/pull/3880)).
- `DirectJsonPromptGenerator.generate()` follows the prompt layout
  the other SDKs use: the rules without the `## Workflow Description:` heading,
  then a schema block with the protocol schemas, then one schema block per
  catalog, then the examples under `### Examples:` followed by a blank line.
  Add your own heading around the snippet if you want one.
  [#3567](https://github.com/a2ui-project/a2ui/pull/3567)
- (v1_0) Added `RendererToAgentMessageProcessor`, whose `processMessage` takes
  one v1.0 message a renderer sent and returns a `ProcessResult` (`handled`,
  `replies`). It answers `callAgentFunction` with the catalogs' agent
  functions, and passes `action`, `error` and `rendererFunctionResponse` to the
  `onAction`, `onError` and `onRendererFunctionResponse` callbacks, which may
  return `false` to decline a message. The library re-exports the agent
  function and renderer-to-agent message types from `a2ui_core`
  ([#3536](https://github.com/a2ui-project/a2ui/issues/3536), [#3861](https://github.com/a2ui-project/a2ui/pull/3861)).
- (v1_0) Added `RendererFunctionCalls`, which calls renderer functions from
  the agent: `call` builds the `callRendererFunction` message with a `Future`
  for the result, and `resolve`, passed to `RendererToAgentMessageProcessor`
  as `onRendererFunctionResponse`, settles the call and declines responses to
  calls it doesn't track. The library also re-exports
  `CallRendererFunctionMessage`
  ([#3535](https://github.com/a2ui-project/a2ui/issues/3535)).
  Given the renderer's `catalogs`, `call` refuses a call to a function that
  isn't one of their renderer functions (`UNKNOWN_FUNCTION`), or to one that is
  `rendererOnly` or requires a user activation (`INVALID_FUNCTION_CALL`).
  `call` checks its arguments in the same order as the Python and TypeScript
  SDKs; `args` must have identifier keys and JSON values, and nested function
  calls in it are left for the renderer to check.
  `resolve` holds a response to the v1.0 `FunctionResponse` schema: version
  `'1.0'` and exactly one of `value` (`null` for a function that returns
  nothing) and `error`. A response that breaks it fails its pending call with
  `UNKNOWN_ERROR`.

## 0.1.0

- Remove `(Agent to UI)` from the embedded v0.9 `server_to_client.json` and v1.0
  `agent_to_renderer.json` schema descriptions in `DirectJsonPromptGenerator`
  ([#1605](https://github.com/a2ui-project/a2ui/pull/1605)).
- Add incremental streaming support for the Express inference format via
  `ExpressResponseStream` (`ExpressFormat.supportsStreaming` and
  `ExpressParser.supportsStreaming` now return `true`). `ExpressFormatFactory`,
  `ExpressFormat`, and `ExpressParser` accept `progressiveKeys` (defaulting to
  `defaultExpressProgressiveKeys = {'text'}`) to heal unclosed string literals
  in matching component properties and data path assignments as chunks arrive,
  while gating initial `createSurface` emission on `root = ...` for new
  surfaces, emitting delta `updateComponents` and per-path `updateDataModel`
  messages on subsequent chunks, and holding statements with unresolved value
  variables until defined ([#2896](https://github.com/a2ui-project/a2ui/issues/2896)).
  `surface(...)` also accepts `update=` and `sendDataModel=` keyword arguments
  to update an existing surface without emitting `createSurface` or to request
  client data model echoing on surface creation.
- Breaking: Use `'1.0'` (without a `'v'` prefix) as the `version` field on
  v1.0 protocol messages and capabilities in `ExpressCompiler`,
  `ExpressDecompiler`, `DirectJsonParser`, `RendererState`, `resolveCatalogs`,
  and prompt examples ([#3097](https://github.com/a2ui-project/a2ui/issues/3097),
  [#3726](https://github.com/a2ui-project/a2ui/pull/3726)).
- Support the reserved `extensions=` keyword argument on `surface(...)` and component calls in v1.0 A2UI Express (`ExpressCompiler` and `ExpressDecompiler`), compiling to and decompiling from `metadata.extensions` with UAX 31 extension key validation ([#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)).

- Requires `a2ui_core` `^0.5.0`.

- Breaking: In `ExpressCompiler`, data path assignments (`$/... = ...`) in
  scopes that update a surface (scopes without a `root` assignment) now emit one
  targeted `updateDataModel` message per assigned path at its JSON Pointer
  `path` instead of folding all assignments into a single root `updateDataModel`
  with `path: "/"` (which replaced the entire surface data model on the
  renderer). Surface-creating scopes continue to fold data path assignments into
  a single root data model and now support list element traversal, canonical
  numeric-segment list auto-vivification, and full root replacement via
  `$/ = {...}`. `ExpressDecompiler` now writes standalone `updateDataModel`
  messages as `{path} = {value}` (`$/ = {...}` at root) so map replacements
  round-trip without merging into sibling keys, accepts numeric path segments in
  `updateDataModel` (such as `/items/0`), and sorts map keys when flattening
  surface-creation data models into leaf assignments.
- Breaking: when `ResponseStream.feed` or `close` throws an `A2uiError`, the
  error's `partialResults` holds the parts the call made ready before the
  failure, and they stay applied to the stream's `RendererState`. Before, a
  chunk that finished a block and then failed in the next one threw without
  those parts and rolled them back. Show `error.partialResults` before ending
  the stream ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- An `A2uiError` that `Parser.parseResponse` throws carries `partialResults`
  too: the parts before the failing block, or only the text when a tree
  check fails, since that check spans every block. None of them is applied
  to the state ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Breaking: `ResponseStream` is now `ResponseReader<ResponsePart>`, and a
  class that implements it adds `isInBlock`. `ResponsePart` extends the new
  sealed `StreamPart`. Code that names `ResponseStream` or
  `DirectJsonResponseStream` compiles unchanged ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `Parser.openContinuingStream` and
  `A2uiRequestProcessor.openContinuingStream`, which open a
  `ContinuingResponseStream` (`ResponseReader<StreamPart>`;
  `DirectJsonContinuingResponseStream` for direct JSON and
  `ExpressContinuingResponseStream` for Express) that reads past a
  rejected block. It returns an `ErrorPart` in place of the block, skips the
  rest of it, and reads the text and blocks after it; the messages the block
  emitted before it was rejected stay in the state. A block still open when
  the response ends is returned as an `ErrorPart` too ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `ResponseReader.isInBlock`, which tells whether the response read so
  far ends inside a block, so a client that joins the chunks of a paused and
  resumed response can tell whether a space between them could break a block
  ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `RendererState.of`, a state that checks messages by its own rules and
  applies them to the `MessageProcessor` an app renders from, for an app that
  is both agent and renderer. A rollback takes a message back out of the
  processor's model, a `callRendererFunction` reaches the processor only once
  the outermost `apply` or transaction it was applied in succeeds, and
  `dispose` leaves the processor's surfaces to its owner ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Added `StreamedAnswer`, which reads one streamed answer into a renderer's
  `MessageProcessor` through `RendererState.of`, reading past rejected blocks,
  and keeps its `parts` in the order the model wrote them: text
  (`AnswerTextPart`), one part per surface it creates (`AnswerSurfacePart`),
  and an `AnswerErrorPart` per rejected block ([#3597](https://github.com/a2ui-project/a2ui/issues/3597)).
- Breaking: `Event(...)` in Express no longer accepts the event name as a
  `name=` keyword argument; pass it positionally, as the TypeScript and Python
  compilers require. A keyword `Event` does not define now throws
  `A2uiValidationError`.
- `ExpressCompiler` accepts `userMessage=` and `context=` keyword arguments on
  `Event(...)`, compiling `userMessage` to the v1.0 `event.userMessage` field,
  and throws `A2uiValidationError` for `userMessage` before v1.0 and for any
  keyword `Event` does not define, where it used to drop them. A function call
  in an action slot nested inside a list item or object property (such as
  `items: [{label, action: openUrl(...)}]`) is now compiled as a
  `functionCall` action. `ExpressDecompiler` writes `userMessage=` back, and
  `ExpressPromptGenerator` teaches `Event(name, context?, userMessage=...)` in
  rule 8 for v1.0+ catalogs
  ([#3598](https://github.com/a2ui-project/a2ui/issues/3598),
  [#3690](https://github.com/a2ui-project/a2ui/issues/3690),
  [#3867](https://github.com/a2ui-project/a2ui/pull/3867)).
- `DirectJsonParser.unwrap`, `DirectJsonResponseStream`, and
  `ExpressParser.unwrap` remove the backticks left at the edges of a block when
  a model writes the tags as inline code (`` `<a2ui>` ... `</a2ui>` `` or
  `` `<a2ui-json>` ... `</a2ui-json>` ``) and drop text made of nothing but
  backticks. In one-shot unwrapping (`unwrap` and `parseResponse`), they also
  recover at most one block closed with a closing tag when the model opened the
  block with a Markdown code fence or omitted the opening tag;
  `DirectJsonParser.hasFormatContent` and `ExpressParser.hasFormatContent`
  delegate to `unwrap` and count recovered blocks as complete format blocks.
- The Direct JSON and Express compilers strip stray unescaped line breaks inside
  JSON object keys and identifier/reference properties (`id`, `component`,
  `child`, `children` items, `surfaceId`, `catalogId`, and `componentId`,
  leaving user data under `updateDataModel` values and `createSurface.dataModel` untouched), at the edges of
  single-line Express strings, and inside Express data paths and line-wrapped
  identifiers (outside strings and comments, when the joined name resolves to
  a declared variable), accept SQL/Lua-style `--` comments in Express, and map
  a trailing numeric positional argument across optional enum properties when a
  component schema declares a single later numeric property.
- Express `IDENTIFIER` and `CHECK` tokens now follow UAX 31
  (`[\p{XID_Start}_] [\p{XID_Continue}]*`) rather than ASCII-only letters,
  digits, and underscores. In `ExpressDecompiler`, non-identifier component ids
  before protocol v1.0 (such as `title-heading`) and reserved-word component
  ids in any version (`true`, `false`, `null`, `_`) are written with a derived
  variable name and `id="..."` so they round-trip through `ExpressCompiler`;
  from v1.0 onward, component ids that are not valid UAX 31 identifiers throw
  `A2uiValidationError`.
- Express number literals follow the grammar of the core `${...}` expression
  parsers: an optional sign, digits with an optional fraction (`.5`, `1.`) and
  an optional exponent (`1e6`, `2.5E-7`). A literal outside the double range
  (`1e999`) throws `A2uiParseError`. `ExpressDecompiler` now writes doubles
  that need exponent notation (`1e-7`, `1e+21`) instead of throwing, and
  throws `A2uiValidationError` only for non-finite values
  ([#3019](https://github.com/a2ui-project/a2ui/issues/3019)).
- Breaking: `A2uiGenerator.inferenceFormatFactory` and
  `A2uiRequestProcessor.formatFactory` default to `ExpressFormatFactory`
  instead of `DirectJsonFormatFactory`.
- The Express compiler throws `A2uiValidationError` for a check on a
  component whose schema declares no `checks`, such as
  `Text("hi", ?required($/name))`, rather than writing `checks` onto it.
- Add `RendererState`, the agent's mirror of the surfaces a renderer holds.
  It wraps one `MessageProcessor` for its whole life and checks each message
  against everything applied before it, so an agent that keeps one state for
  a conversation catches a reference to a component no turn sent, a cycle
  with components from an earlier turn, or a new component that nothing
  reaches.
  - `apply` checks messages and applies them. The call is atomic: if a
    message is rejected, the state is left as it was. An update to a surface
    the state never saw created is rejected, as a renderer would reject it.
  - `transaction` makes several calls atomic. Transactions nest: a failed
    inner transaction undoes only what it applied, and the outer one goes
    on.
  - Being atomic costs what the messages change, not the size of the
    surfaces they touch: the state keeps an undo log of what each message
    replaced instead of copying a surface, so the time to apply n messages
    to one surface grows with n. A deleted surface is kept aside until the
    outermost call ends, so a rollback puts the same surface back. A rollback
    keeps the order of a surface's components and of the keys of its data
    model, restores the fields its references are read through, and undoes
    the whole log even if one step of it fails, rethrowing the error that
    caused the rollback.
  - `checkTopology` checks the trees of the given surfaces: the root exists,
    every reference resolves, and every component added or replaced since
    the last check is reachable from the root. A component that an update
    detached, by rewriting its parent's children, is accepted, since the
    protocol has no message that removes one component.
  - `markChecked` stops holding the components each surface changed against
    later `checkTopology` calls. A stream that fails after emitting messages,
    and a block cut off at the end of a response, mark their surfaces
    checked: the renderer holds those components and no message removes one,
    so later turns aren't required to make them reachable. Dangling
    references and a missing root are still reported.
  - `dispose` releases the surfaces the state holds.
- Add `validatePayload`, which checks one payload with no record of earlier
  ones, such as the argument of a tool call. It runs on a short-lived
  `RendererState` that assumes a surface the payload only updates exists, and
  replaces the processor that payload checks built for every call.
- Breaking: `Parser.parseResponse` and `A2uiRequestProcessor.parseResponse`
  take an optional `state` and check every message they compile against it.
  Without one, a call checks the response against a new, empty state, as a
  chat turn that shows new UI, so an update to a surface the response does
  not create is rejected; `Parser.parseResponse` accepted it before. A
  canvas agent keeps one state for the conversation and passes it on every
  turn. The response is applied to the state all or nothing, and the trees of
  every surface it touches, including surfaces it only updates, are checked
  once every block is applied, unless a block is cut off by the end of the
  response; the components of a cut-off block are marked checked. Express
  output is checked the same way, which rejects inline child ids that collide
  with assigned variables and check lists on components that declare none.
- Breaking: a parser holds no state, so one parser reads every response of a
  request. `Parser.parseChunk` is removed: open a stream for each response
  with `parser.openStream(wrapped: ...)`, call `feed(chunk)` for each chunk,
  and `close()` after the last one. `Parser.openStream` and
  `A2uiRequestProcessor.openStream` return a `ResponseStream`, and the direct
  JSON parser a `DirectJsonResponseStream`:
  - Each message the stream emits is checked against the stream's state and
    applied to it as it is emitted, so the state mirrors what the renderer
    received even when the response fails part way.
  - When a block closes, the trees of the surfaces it touched are checked,
    which a streamed response skipped before: a component nothing reaches, a
    dangling reference or a cycle now throws.
  - Only `updateComponents` and `updateDataModel` are emitted while they grow;
    any other message, such as `createSurface`, `deleteSurface` or
    `callRendererFunction`, is held until its object closes, so it is emitted
    once. A message for a surface that does not exist yet is held back, as a
    renderer would reject it, and the block throws when it closes.
  - `close` emits the text held back as a possible tag, throws
    `A2uiParseError` if a block is still open, and checks the tree of an
    unwrapped stream.
  - A stream that throws has ended: `feed` then throws `StateError`, and
    `close` returns nothing. The messages it emitted stay in its state, and
    their components are marked checked.
- Breaking: `Parser.compile` only translates a block into messages. It
  reports what the notation gets wrong, but `DirectJsonParser.compile` no
  longer checks components, function calls, themes or catalog ids against the
  catalogs; `parseResponse(block, wrapped: false)` compiles and checks one
  block. A `Parser` subclass implements the new `catalogs` getter.
- The v1.0 schema in the direct JSON prompt no longer says that `createSurface`
  needs later messages for its components and data. They can be sent inline in
  `createSurface` or in later `updateComponents` and `updateDataModel` messages.
  [#3678](https://github.com/a2ui-project/a2ui/pull/3678)
- `A2uiRequestProcessor` reuses one parser, which its `parser` getter
  returns. `createState` creates an empty `RendererState` for the active
  catalogs. A processor can be bound to a state, through its `state`
  constructor parameter or `A2uiGenerator.createProcessor(..., state: ...)`,
  so that `parseResponse` and `openStream` use it when a call passes none.
  A state for other catalogs throws `A2uiCatalogError`.
  `A2uiRequestProcessor.acceptsState` tells whether a state holds the
  processor's catalogs, so an agent that keeps a state per conversation can
  tell when to make a new one.
  `A2uiRequestProcessor.parseResponse` also takes `wrapped`.
- `CatalogConfig.transformedCatalog` is computed on first access and then
  reused, so every request sees the same transformed catalog
  ([#3575](https://github.com/a2ui-project/a2ui/pull/3575)).
- Implemented protocol v1.0. The SDK reads and writes the protocol version
  that the active catalogs target, rather than always v0.9:
  - `FileSystemCatalogProvider` and `InMemoryCatalogProvider` load documents
    that declare `protocolVersion` `1.0`, and take
    `A2uiProtocolVersion.v1_0`.
  - `resolveCatalogs`, and so `A2uiGenerator.createProcessor`, negotiate a
    protocol version with the renderer. The registered catalogs may target
    several versions; the latest one the renderer declares capabilities for
    is used, or the next earlier one when the two have no catalog in common
    there. `createProcessor` gives each processor the example turns written
    in its version, and throws `A2uiValidationError` for a turn written in a
    version no registered catalog targets.
  - Without capabilities, `resolveCatalogs` throws `A2uiCatalogError` for
    registered catalogs of different versions, since nothing says which one
    the renderer reads. Given capabilities, it throws it when no catalog is
    registered.
  - Both formats compile and decompile v1.0 messages, in which a component
    or function call may name its own catalog.
  - In Express, a `catalogId` argument names a catalog, and a function call
    written as a statement of its own compiles to `callRendererFunction`.
  - The Express prompt explains how to name a catalog, lists the functions
    the agent may call, and carries each catalog's `instructions`.
  - A `callRendererFunction` may call only a function whose `allowedCallers`
    lets the agent call it and that needs no user activation. `RendererState`,
    `openStream`, `parseResponse` and `ExpressCompiler.compile` all check it
    through `a2ui_core`'s `MessageProcessor.forAgent`, so a streamed call the
    renderer would reject is never emitted.
  - The direct JSON parser holds a streamed v1.0 component back until it
    closes; `bufferIncompleteComponents` applies only before v1.0.
- Exported `ExpressFormat`, `ExpressPromptGenerator`, `ExpressParser`,
  `ExpressCompiler` and `ExpressDecompiler`, which the agent SDK blueprint
  lists, as the direct JSON classes are. `ExpressFormat` has a public
  constructor, as `DirectJsonFormat` does.
- `DirectJsonFormat` and `ExpressFormatFactory.createFormat` throw
  `A2uiCatalogError` for two catalogs with the same id, since a `catalogId`
  could not say which of the two it names.
- Express prompts, compilers and decompilers, and direct JSON parsers, throw
  `A2uiCatalogError` for catalogs that target different protocol versions.
  Catalogs of v0.9 and v0.9.1, which share message shapes, mix as v0.9, there
  and in `resolveCatalogs`.
- Payload checks run through `a2ui_core`'s `MessageProcessor.forAgent`.
- `DirectJsonResponseStream` reads and checks only what each chunk adds,
  rather than the whole block so far: a message once it closes, after which
  it is not read again, a growing `updateComponents` for its new components,
  and a growing `updateDataModel` for the lists and maps its value gains,
  with the value applied once it closes. The time to stream a payload grows
  with its size rather than with its square: streaming 6.4 KB in 16-byte
  chunks takes about 0.1 s rather than 1.4 s, and 105 KB about 0.3 s. A
  message that grows is emitted again with the components it emitted
  before, as the same objects.
- The Express decompiler rejects a check condition with extra fields rather
  than dropping them.
- The Express prompt gives each function's description.
- A streamed string cut inside an escaped surrogate pair is cut before the
  pair rather than healed with U+FFFD.
- The Express compiler rejects an inline component whose id another
  component has, rather than renaming it.
- The Express decompiler writes a single check without brackets, a multiline
  string with backslashes as a raw triple-quoted string, and an
  `updateDataModel` below the root as assignments at its path.
- A check's default message has no trailing period, as in the other SDKs.
- The Direct JSON prompt lists `description` after `type` in the
  agent-to-renderer and `common_types` schemas it embeds, following the
  reordered specification files.
- Align `MessageProcessor.model` and `PayloadValidator` usage with `a2ui_core`.
- `DirectJsonPromptGenerator` embeds the agent-to-renderer schema, the pruned
  `common_types` schema, and each active catalog's `Catalog.toJson()` document
  instead of the deprecated `catalogSchema`, avoiding duplicate inlined common
  type definitions when multiple catalogs are active.
- `allowedMessages` of the Direct JSON format accepts only messages: the
  definitions the agent-to-renderer schema lists in `oneOf` and their envelope
  keys. Other definitions, such as v1.0's `Component` and `ComponentsList`,
  throw `ArgumentError`.
- Payload validation builds its `MessageProcessor` with `defaultVersion`.
- Payload validation gives `MessageProcessor` the catalog through
  `Catalog.withFunctions`, so a catalog read by `Catalog.fromJson` keeps its
  protocol version, its authored `$defs` (a recursive `#/$defs/node` no
  longer fails as an unresolvable reference) and each function's
  `description` and declared `allowedCallers` and `requiresUserActivation`.
- The Express format reads component signatures from
  `Catalog.resolvedComponentSchema`, since `ComponentApi.schema` now keeps a
  component's schema as the catalog document wrote it.
- `FileSystemCatalogProvider` and `InMemoryCatalogProvider` pass the
  provider's id and protocol version to `Catalog.fromJson` instead of
  writing the id into the document, so `load().toJson()` writes back a
  document that omits its `catalogId` without one, and the catalog reports
  the provider's protocol version when the document declares none.
- Include common mixin properties (`accessibility`, `weight`) at the end of
  Express component signatures (after component-specific properties) so
  positional arguments map to component properties while supporting common
  properties via keyword arguments; previously they were omitted.
- `A2uiRequestProcessor` checks each example with `validatePayload`, as one
  render: a surface the example creates may arrive across several
  `updateComponents` messages, and must have a root, resolved references and
  every component reachable from the root once the whole example is applied.
  An example may also update a surface it does not create, which is assumed
  to exist; such an example was rejected before. Undeclared component types,
  duplicate ids, cycles and malformed data-model paths are still rejected per
  message.
- `DirectJsonParser`, `DirectJsonFormat` and `DirectJsonFormatFactory` take
  `bufferIncompleteComponents`. When it is true, a streamed component is
  emitted only once its JSON object closes, as v1.0 requires, and progressive
  keys heal only values outside components. It is false by default, which keeps
  the v0.9 behavior of healing a component while it streams.
- `DirectJsonParser` rejects a number out of the range of a double, such as
  `1e400`, with `A2uiParseError`. A streamed response used to throw a
  `JsonUnsupportedObjectError` for it.
- The Direct JSON message reader and the Express decompiler continue to
  reject a `createSurface` message without a `catalogId` with
  `A2uiValidationError`. The check moved into the agent SDK now that
  `a2ui_core` makes the field optional for v1.0; previously `a2ui_core`
  rejected the message during parsing.
- pub.dev now recognizes the license. The package `LICENSE` linked
  `https://` where the Apache text has `http://`, which pana does not match,
  and carried the root's notice for `eval/bin/transcrypt`, a file outside
  this package. Also a longer `description`.
- The Express lexer and parser are generated from `Express.g4` with ANTLR
  instead of written by hand, so the package depends on `antlr4`. Where the
  handwritten parser differed from the grammar, Express now follows the
  grammar: a comment ends at a lone `\r`, `r"""` without a closing `"""` is
  read as `r""` followed by a string, and `r"` followed by a line break is
  read as the name `r` followed by a string. Syntax errors carry ANTLR's
  messages, and their columns count Unicode code points.
- `ExpressParser.unwrap` and `hasFormatContent` read strings and comments as
  `Express.g4` does when finding the `</a2ui>` that ends a block, so a close
  tag after one of the constructs above ends the block instead of being read
  as part of a string or comment.
- An Express integer too large for `int` compiles to a double instead of
  throwing `FormatException`.
- The Direct JSON prompt rule says the JSON part is a JSON array of A2UI
  messages, each following the schema, instead of "a single, raw JSON object
  (usually a list of A2UI messages)" that "MUST validate" against it
  ([#3721](https://github.com/a2ui-project/a2ui/pull/3721)).
- Catalogs are typed `CatalogApi`, the new name of `a2ui_core`'s
  `SchemaCatalog`.
- `ComponentPruningTransformer` and `FunctionPruningTransformer` now accept an optional or null allowlist, treating it as empty.
- Implemented the rest of the agent SDK blueprint API for protocol v0.9:
  - `CatalogProvider`, `FileSystemCatalogProvider`, `InMemoryCatalogProvider`
    and `CatalogConfig.fromPath`. A document's id and version are settled with
    the provider's; on the web, `FileSystemCatalogProvider` cannot read files.
  - The direct JSON format: `DirectJsonFormatFactory`, `DirectJsonFormat`,
    `DirectJsonPromptGenerator` and `DirectJsonParser`. The prompt carries the
    v0.9 message schema pruned to `allowedMessages`, the common types and the
    catalogs. `parseChunk` emits each message once it reads and satisfies the
    catalogs, healing `progressiveKeys` while their values stream.
  - Express decompilation, through `Parser.decompile`, and prompt examples
    in the Express prompt.
  - Inline catalogs in `resolveCatalogs`, when `acceptsInlineCatalogs` is
    true. An inline catalog whose id is already active is dropped.
- Added `CatalogTransformer`, `ComponentPruningTransformer`,
  `FunctionPruningTransformer` and `CatalogConfig.transformers`.
- Added `resolveCatalogs`, which `A2uiGenerator.createProcessor` now uses. The
  active catalogs are the transformed ones. Renderer capabilities of null,
  for a request that carries none, activate every registered catalog.
- Added `allowedMessages` to `ExpressFormatFactory`. The Express prompt
  describes only the statements that compile to the allowed message types.
- Added `examples` to `A2uiGenerator`, `A2uiRequestProcessor`,
  `ExpressPromptGenerator` and `InferenceFormatFactory.createFormat`. A
  processor checks each example against its active catalogs when it is
  created, and renders its prompt then, so an example the format cannot
  write fails there.
- `A2uiGenerator.createProcessor` takes an `inferenceFormatFactory` that
  overrides the generator's.
- `Parser` has new members: `hasFormatContent`, `wrap`, `decompile`,
  `supportsStreaming` and `parseChunk`. Only the direct JSON parser
  implements `parseChunk`.
- The Express compiler reads a block that assigns components but no `root`
  as an update of a surface created earlier, and compiles it to
  `updateComponents` alone.
- A payload whose `createSurface` names an inactive catalog is an
  `A2uiValidationError` rather than an `A2uiCatalogError`.
- The Express syntax rules no longer show `Card(...)`, so a pruned `Card`
  never reaches the prompt.
- Breaking: the Express parser reads a direct JSON block (`<a2ui-json>`) as
  text instead of throwing `A2uiParseError`. A parser reads only its own
  format's tags.
- Breaking: `A2uiGenerator.inferenceFormatFactory` and
  `A2uiRequestProcessor.formatFactory` default to `DirectJsonFormatFactory`
  instead of being required, as in the blueprint.
- Breaking: custom `Parser` subclasses must implement the new abstract
  members.

## 0.0.1-wip004

- Implement full Express format compiler, parser, syntax lexer, and prompt generator for protocol v0.9:
  - `ExpressCompiler`: Compiles Express blocks (`components`, `updateComponents`, `dataModel`, `updateDataModel`, `deleteSurface`) into canonical A2UI v0.9 message payloads.
  - `ExpressParser`: Parses streaming LLM output into structured `ResponsePart` chunks (`TextBlock`, `ExpressBlock`), validating message boundaries and syntax.
  - `ExpressPromptGenerator` / `A2uiRequestProcessor.promptSnippet`: Dynamically generates system prompt instructions describing Express syntax, active catalog components, functions, and positional signatures.
  - `ExpressSyntax`: Grammar, token definitions, keywords, and AST representation for Express blocks.
- Add shared conformance test harness integration running cross-language `conformance/agent/express` test suites (`express_conformance_test.dart`).
- Add end-to-end integration test runner in `e2e_test/` targeting Gemini models (`gemini-3.6-flash`).
- Bump dependency on `a2ui_core` to `^0.2.2`.

## 0.0.1-wip003

- Added the initial API scaffolding for one agent turn in the Express format, limited
  to protocol v0.9: `A2uiGenerator`, `A2uiRequestProcessor`, `CatalogConfig`,
  `InferenceFormatFactory`, `ExpressFormatFactory` and the `ResponsePart`
  types.
- `InferenceFormatFactory.createFormat` binds a format to the active catalogs
  as an `InferenceFormat`, which provides a `PromptGenerator` and a `Parser`.
- Removed the placeholder `Awesome` class.

## 0.0.1-wip002

- Requires `a2ui_core` `^0.2.0`, which takes two type parameters on `Catalog`.
- Dropped an unnecessary `library;` directive.

## 0.0.1-wip001

- Initial version.
