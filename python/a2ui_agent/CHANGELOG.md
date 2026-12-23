## 0.15.0

<!-- release-notes: a2ui-agent-sdk 0.15.0 range python/a2ui-agent-sdk/v0.14.1..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- **BREAKING CHANGE**: Requires `a2ui-core>=0.10.0,<0.11.0` for compatibility with the co-released breaking `a2ui-core` `0.10.0` release (dependency pin widened in this release PR). Migration: upgrade `a2ui-core` to `0.10.x` and adapt to `a2ui-core` `0.10.0`'s breaking changes (`MessageProcessor.add_catalog` now propagates newly registered catalogs to existing protocol-compatible surfaces, and `ExpressionParser` parses `null` as `None` instead of `""`).
- **BREAKING CHANGE**: Prevent duplicate component IDs during builder flattening and tighten generated builder schema parity across `v0_9` and `v1_0` catalogs: `core.flatten_component_tree` and `IdAllocator.allocate` now raise `A2uiValidationError` on duplicate explicit or reserved/external IDs, `core.IdAllocator.__init__` adds `preserve_ids` and `external_ids` parameters (and widens `existing_ids` to `Optional[Iterable[str]]`), anonymous multi-root lists allocate `root_0`/`root_1`, `ComponentTree.flatten()` preserves explicit IDs verbatim, `core.ComponentTree.__init__` accepts `root=None`, `dangling_components`, and `catalog_id`, and `BuilderBaseModel` serializes required nullable fields as `null` instead of dropping them. Generated builders reject `FunctionCall` on `v0_9.Icon.name` / `v1_0.Icon.name`, require `int` on `v1_0.Slider.steps` and `v0_9.Length.__init__` / `v1_0.Length.__init__` (`min`/`max`), require `DynamicString` on `v0_9.DateTimeInput.min` / `v0_9.DateTimeInput.max` / `v1_0.DateTimeInput.min` / `v1_0.DateTimeInput.max`, and require non-empty `v0_9.Tabs.tabs` / `v1_0.Tabs.tabs`. Migration: give sibling nodes distinct explicit IDs, pass `preserve_ids=True` to `flatten_component_tree` if verbatim IDs are wanted on subtrees, guard `tree.root is not None`, pass `int` for `Slider.steps` and `Length` `min`/`max`, pass `DynamicString` for `DateTimeInput.min`/`max`, pass at least one `TabItem` in `Tabs.tabs`, and remove `FunctionCall` values from `Icon.name` ([#4564](https://github.com/a2ui-project/a2ui/pull/4564)).
- **BREAKING CHANGE**: Enforce static and runtime `FunctionCall` return types across `a2ui.builder.v0_9` and `a2ui.builder.v1_0`: add return-typed `FunctionCall` subclasses (`v0_9.StringFunctionCall`, `v0_9.NumberFunctionCall`, `v0_9.BooleanFunctionCall`, `v0_9.ArrayFunctionCall`, `v0_9.ObjectFunctionCall`, `v0_9.VoidFunctionCall`, `v0_9.AnyFunctionCall`, `v0_9.NonVoidFunctionCall`, `v1_0.StringFunctionCall`, `v1_0.NumberFunctionCall`, `v1_0.BooleanFunctionCall`, `v1_0.ArrayFunctionCall`, `v1_0.ObjectFunctionCall`, `v1_0.VoidFunctionCall`, `v1_0.ValidationResultFunctionCall`, `v1_0.AnyFunctionCall`, `v1_0.NonVoidFunctionCall`) and `v0_9.DynamicArray` / `v1_0.DynamicArray`; tighten `v0_9.DynamicString`, `v0_9.DynamicNumber`, `v0_9.DynamicBoolean`, `v0_9.DynamicStringList`, `v0_9.DynamicValue`, `v1_0.DynamicString`, `v1_0.DynamicNumber`, `v1_0.DynamicBoolean`, `v1_0.DynamicStringList`, `v1_0.DynamicValue`, `v0_9.Action.function_call`, `v1_0.Action.function_call`, `v0_9.FormatDate.__init__`, `v1_0.FormatDate.__init__`, `v1_0.Required.__init__`, and builder-owned `v0_9.AccessibilityAttributes` (`v0_9.AccessibilityAttributes.label`, `v0_9.AccessibilityAttributes.description`), `v0_9.ActionEvent` (`v0_9.ActionEvent.context`), `v0_9.CheckRule` (`v0_9.CheckRule.condition`), `v1_0.AccessibilityAttributes` (`v1_0.AccessibilityAttributes.label`, `v1_0.AccessibilityAttributes.description`, `v1_0.AccessibilityAttributes.hidden`, `v1_0.AccessibilityAttributes.model_config`), `v1_0.ActionEvent` (`v1_0.ActionEvent.context`, `v1_0.ActionEvent.user_message`, `v1_0.ActionEvent.model_config`), and `v1_0.CheckRule` (`v1_0.CheckRule.condition`, `v1_0.CheckRule.model_config`); and update generated basic catalog function and component builders (`v0_9.And`, `v0_9.And.__init__`, `v0_9.AudioPlayer.description`, `v0_9.AudioPlayer.url`, `v0_9.CheckBox.label`, `v0_9.CheckBox.value`, `v0_9.ChoicePicker.label`, `v0_9.ChoicePicker.value`, `v0_9.ChoicePickerOption.label`, `v0_9.DateTimeInput.label`, `v0_9.DateTimeInput.value`, `v0_9.Email`, `v0_9.Email.__init__`, `v0_9.FormatCurrency`, `v0_9.FormatCurrency.__init__`, `v0_9.FormatDate`, `v0_9.FormatNumber`, `v0_9.FormatNumber.__init__`, `v0_9.FormatString`, `v0_9.FormatString.__init__`, `v0_9.Image.description`, `v0_9.Image.url`, `v0_9.Length`, `v0_9.Not`, `v0_9.Not.__init__`, `v0_9.Numeric`, `v0_9.Numeric.__init__`, `v0_9.OpenUrl`, `v0_9.Or`, `v0_9.Or.__init__`, `v0_9.Pluralize`, `v0_9.Pluralize.__init__`, `v0_9.Regex`, `v0_9.Regex.__init__`, `v0_9.Required`, `v0_9.Slider.label`, `v0_9.Slider.value`, `v0_9.TabItem.title`, `v0_9.Text.text`, `v0_9.TextField.label`, `v0_9.TextField.value`, `v0_9.Video.url`, `v1_0.And`, `v1_0.And.__init__`, `v1_0.AudioPlayer.description`, `v1_0.AudioPlayer.url`, `v1_0.CheckBox.label`, `v1_0.CheckBox.value`, `v1_0.ChoicePicker.label`, `v1_0.ChoicePicker.value`, `v1_0.ChoicePickerOption.label`, `v1_0.DateTimeInput.label`, `v1_0.DateTimeInput.value`, `v1_0.Email`, `v1_0.Email.__init__`, `v1_0.FormatCurrency`, `v1_0.FormatCurrency.__init__`, `v1_0.FormatDate`, `v1_0.FormatNumber`, `v1_0.FormatNumber.__init__`, `v1_0.FormatString`, `v1_0.FormatString.__init__`, `v1_0.IconNameSvgPath.svg_path`, `v1_0.Image.description`, `v1_0.Image.url`, `v1_0.Length`, `v1_0.Not`, `v1_0.Not.__init__`, `v1_0.Numeric`, `v1_0.Numeric.__init__`, `v1_0.OpenUrl`, `v1_0.OpenUrl.__init__`, `v1_0.Or`, `v1_0.Or.__init__`, `v1_0.Pluralize`, `v1_0.Pluralize.__init__`, `v1_0.Regex`, `v1_0.Regex.__init__`, `v1_0.Required`, `v1_0.Slider.label`, `v1_0.Slider.value`, `v1_0.TabItem.title`, `v1_0.Text.text`, `v1_0.TextField.label`, `v1_0.TextField.placeholder`, `v1_0.TextField.value`, `v1_0.Video.poster_url`, `v1_0.Video.url`). Migration: pass function calls whose return type matches the target `Dynamic*` slot (`StringFunctionCall` for `DynamicString`, `VoidFunctionCall`/`AnyFunctionCall` for `Action.function_call`, `ValidationResultFunctionCall` for v1.0 `CheckRule.condition`), import `CheckRule`/`AccessibilityAttributes`/`ActionEvent` from `a2ui.builder.{v0_9,v1_0}` rather than assuming identity with `a2ui.core.schema.*`, and pass `user_message=` instead of `userMessage=` on `v1_0.ActionEvent` ([#4565](https://github.com/a2ui-project/a2ui/pull/4565)).
- **BREAKING CHANGE**: Omit unset schema defaults on optional generated component builder properties (defaulting them to `None` instead of emitting schema default values during serialization). Migration: pass optional properties explicitly when callers expect default keys to appear in Python attributes or serialized wire JSON (`Text(text="Hi")` -> `Text(text="Hi", variant="body")`) ([#4566](https://github.com/a2ui-project/a2ui/pull/4566)).
- **BREAKING CHANGE**: Generated `v1_0` component and function builders now self-stamp their catalog ID (`@catalogId` / `catalogId`) by default instead of omitting it (`v1_0.FunctionCall` now subclasses `a2ui.core.schema.v1_0.FunctionCall`), with per-instance `catalog_id=None` opt-out (rejecting empty `""`) and `v1_0.ComponentBuilderNode.model_copy` preserving catalog-ID provenance. Migration: pass `catalog_id=None` instead of `""` (`catalog_id=""` -> `catalog_id=None`) on v1.0 builders if callers expect `@catalogId` / `catalogId` to be omitted on surfaces with a default catalog ([#4567](https://github.com/a2ui-project/a2ui/pull/4567)).
- Add bidirectional wire-to-AST deserialization for typesafe builders: `core.deserialize_component_tree`, `v0_9.deserialize`, `v1_0.deserialize`, `core.UnknownComponent`, and `core.CatalogRegistryInput`, updating `core.BuilderBaseModel`, `core.Child`, and `core.OPEN_ENUM` to preserve unknown forward-compatible wire properties and open-enum values losslessly across round-trips, and raising the minimum `pydantic` dependency floor to `>=2.12.0` ([#4819](https://github.com/a2ui-project/a2ui/pull/4819)).
- (v0_9) Add `v0_9.List.list_style` and `v0_9.ListListStyle` to restore parity between the v0.9 and v0.9.1 basic catalogs ([#4662](https://github.com/a2ui-project/a2ui/pull/4662)).
- (v1_0) Widen `v1_0.Length.__init__` to accept `DynamicString | DynamicArray` and update generated v1.0 basic catalog docstrings (`FormatString`, `Pluralize`, `OpenUrl`) ([#4743](https://github.com/a2ui-project/a2ui/pull/4743), [#4798](https://github.com/a2ui-project/a2ui/pull/4798)).
- Fix `SkillGenerator` catalog-ID version segment detection to recognize pre-release version segments such as `v1alpha` and `v1.0-rc.1` ([#4829](https://github.com/a2ui-project/a2ui/pull/4829)).
- Fix `CatalogSchemaHelper._resolve_at` in A2UI Express to search `$ref` and `allOf`/`oneOf`/`anyOf` combinators before falling back to `additionalProperties`, so properties declared inside combinators alongside `additionalProperties` resolve properly ([#4600](https://github.com/a2ui-project/a2ui/pull/4600)).

## 0.14.1

<!-- release-notes: a2ui-agent-sdk 0.14.1 range python/a2ui-agent-sdk/v0.14.0..ac188cda530814754cd65fe45de01e31933431a7 -->

- Fix the `ExpressPromptGenerator` prompt so that models reply in plain text when no user interface is needed, instead of being told to always output A2UI Express ([#4675](https://github.com/a2ui-project/a2ui/issues/4675), [#4692](https://github.com/a2ui-project/a2ui/pull/4692)).
- Fix the `ExpressPromptGenerator` surface targeting rule, which never described `surface(surfaceId, update=true)`. The rule now follows `allowed_messages`: it documents creating a surface when `createSurface` is allowed, `update=true` when `updateComponents` is allowed, and both when both are allowed or when `allowed_messages` is not set ([#4621](https://github.com/a2ui-project/a2ui/issues/4621), [#4692](https://github.com/a2ui-project/a2ui/pull/4692)).
- Fix the `ExpressPromptGenerator` grammar rules to tell models to skip optional positional arguments with `_` and never with `null`, including before a validation message in `?` check rules ([#4675](https://github.com/a2ui-project/a2ui/issues/4675), [#4692](https://github.com/a2ui-project/a2ui/pull/4692)).

## 0.14.0

<!-- release-notes: a2ui-agent-sdk 0.14.0 range python/a2ui-agent-sdk/v0.13.0..e832da6f4c03324164b0ce31fb73533c7ebb428d -->

- Added the unified `a2ui.agent` public facade package
  ([#4549](https://github.com/a2ui-project/a2ui/pull/4549)).
- `ExpressPromptGenerator` now documents component property descriptions shared
  by a strict majority of a catalog's components once in a
  `Common Component Properties` section while keeping full positional component
  signatures and preserving per-component description overrides
  ([#3403](https://github.com/a2ui-project/a2ui/issues/3403), [#4421](https://github.com/a2ui-project/a2ui/pull/4421)).
- **BREAKING CHANGE**: (v1_0) `RendererState.check_topology` and
  `validate_payload` on created surfaces (and therefore `Parser.parse_response`
  and `ResponseStream`) reject v1.0 `{"@call": "@index"}` function calls on
  components reachable from the surface root without crossing a list template,
  raising `A2uiValidationError`; string arguments evaluated at render time by
  catalog functions such as `formatString` are not parsed. Recommended
  migration: call `@index` only on components rendered inside a
  `{componentId, path}` list template
  ([#4357](https://github.com/a2ui-project/a2ui/issues/4357),
  [#4358](https://github.com/a2ui-project/a2ui/pull/4358)).
- (v1_0) `DirectJsonPromptGenerator.generate_base_rules` adds a workflow rule
  telling the model that component IDs must be UAX 31 identifiers (letters,
  digits and underscores, not starting with a digit), which v1.0 validators
  require but the `ComponentId` schema does not state. Prompts for earlier
  protocol versions are unchanged
  ([#4609](https://github.com/a2ui-project/a2ui/issues/4609), [#4615](https://github.com/a2ui-project/a2ui/pull/4615)).
- Added `RendererState.commit(payload)` for atomic apply + topology validation
  and `RendererState.surface_catalogs` for reading tracked surface default
  catalogs, and updated `validate_payload` to preserve
  `surface_catalog_ids={surface_id: None}` as defaultless v1.0 surfaces
  ([#4471](https://github.com/a2ui-project/a2ui/pull/4471)).
- Added the `@experimental` catalog inspection module `a2ui.utils.experimental`
  (`CatalogSchemaInspector`, `PropertyInfo`, `PropertyKind`,
  `PropertyValueType`, and `resolve_default_catalog_id`)
  ([#4471](https://github.com/a2ui-project/a2ui/pull/4471)).
- Added advisory v1.0 placement hints (`allowed_parents`, `allowed_children`)
  to `@macro` and a read-only `MacroExpander.surface_catalogs` snapshot
  ([#4471](https://github.com/a2ui-project/a2ui/pull/4471)).
- The Express decompiler writes every multi-line string as a raw
  triple-quoted string (`r"""..."""`), falling back to an escaped triple-quoted
  string when a value contains `"""` or ends in `"`, and the Express prompt
  tells the model to write code and long multi-line text the same way.
  `ExpressParser` now recognizes `r`/`R` raw string prefixes (via an optional
  `raw_string_prefixes` argument on `BlockLexer`) so a raw string ending in `\`
  does not swallow the closing `</a2ui>` tag
  ([#4480](https://github.com/a2ui-project/a2ui/pull/4480)).
- `Skill.to_markdown()` writes every string value in the YAML frontmatter, and
  every key below the top level, in double quotes and on one line, so a string
  such as `1e3` or `0o17` reads back as a string under YAML 1.2 as well as
  YAML 1.1. For any other value, the parsed frontmatter is unchanged
  ([#4559](https://github.com/a2ui-project/a2ui/issues/4559),
  [#4560](https://github.com/a2ui-project/a2ui/pull/4560)).
- `RendererState(catalogs, assume_unknown_surfaces=True)` accepts an update to
  a surface it never saw created, such as one a sub-agent sends to a surface
  another agent created. `surface_catalog_ids` gives the catalog of each of
  those surfaces
  ([#3318](https://github.com/a2ui-project/a2ui/issues/3318),
  [#4331](https://github.com/a2ui-project/a2ui/pull/4331)).
- Package dependency updated to require `a2ui-core>=0.9.0,<0.10.0`.

## 0.13.0 (2026-12-02)

- `resolve_catalogs` reads the capabilities of v0.9 and v0.9.1 catalogs from
  the `v0.9.1` entry, falling back to `v0.9` when `v0.9.1` is absent or
  activates no catalog. When a renderer sends both entries, both are validated,
  and each inline catalog targets the protocol version of its declaring entry.
  `read_renderer_capabilities` returns each of the two entries present.
  [#3135](https://github.com/a2ui-project/a2ui/pull/3135)
- `DirectJsonFormat`, `DirectJsonParser` and `schema_to_prompt` accept v0.9 and
  v0.9.1 catalogs together, as `RendererState` does.
  [#3135](https://github.com/a2ui-project/a2ui/pull/3135)
- **BREAKING CHANGE**: (v1_0) `validate_payload`, `RendererState.apply`, and inference format parsers check function calls nested in `callRendererFunction.callFunction.args` under the agent's caller boundary instead of the renderer's, rejecting `rendererOnly` functions while accepting `agentOnly` and `rendererOrAgent` functions. Recommended migration: set `allowedCallers` to `"rendererOrAgent"` or `"agentOnly"` on functions nested inside `callRendererFunction` arguments ([#3774](https://github.com/a2ui-project/a2ui/issues/3774), [#4336](https://github.com/a2ui-project/a2ui/pull/4336)).
- **BREAKING CHANGE**: `resolve_catalogs` and `read_renderer_capabilities`
  reject inline catalogs whose local `#...` `$ref` pointers do not resolve
  against the inline catalog document or the protocol version's
  `common_types.json`, raising `A2uiCatalogError` naming the inline `catalogId`
  and `$ref` even when `accepts_inline_catalogs` is `False`. `resolve_catalogs`
  also logs a warning when an accepted inline catalog is dropped because its
  `catalogId` is already active. Recommended migration: point each local `$ref`
  in an inline catalog to a definition declared in that inline catalog or in the
  target protocol version's `common_types.json`
  ([#3165](https://github.com/a2ui-project/a2ui/issues/3165),
  [#4367](https://github.com/a2ui-project/a2ui/pull/4367)).
- `ExpressPromptGenerator` now traverses `oneOf`, `anyOf`, `allOf`, and locally
  flattened wire envelopes when extracting structured map-key instructions and
  enum constraints, and `ExpressCompiler` now coerces literal string arrays into
  `{label, value}` option objects on union properties that also admit data
  bindings
  ([#3400](https://github.com/a2ui-project/a2ui/issues/3400),
  [#4184](https://github.com/a2ui-project/a2ui/pull/4184)).
- `SkillGenerator` names a catalog skill after the last segment of the catalog
  id even when that segment starts with `v`, such as `vegachart`, and skips
  only a version segment such as `v1` or `v0_9`. The vegachart catalog's skill
  was named `a2ui-catalogs` and is now `a2ui-vegachart`
  ([#4217](https://github.com/a2ui-project/a2ui/pull/4217)).
- Package dependency updated to require `a2ui-core>=0.8.0,<0.9.0`.

## 0.12.1 (2026-11-23)

- `DirectJsonParser` rejects a number out of the range of a double, such as
  `1e400`, with `A2uiParseError`, as the Dart SDK does. It used to read it as
  `inf`, which `json.dumps` writes as `Infinity`, a token JSON does not have
  ([#3847](https://github.com/a2ui-project/a2ui/pull/3847)).

## 0.12.0 (2026-11-17)

- **BREAKING CHANGE**: (v1_0) Emit `@catalogId`, `@metadata`, `@accessibility`,
  and `@checks` on v1.0 components across `ExpressCompiler`,
  `AtomCompiler`, `ElementalCompiler`, `MacroExpander`, `RendererState`, and the
  v1.0 Pydantic builder models (`a2ui.builder.v1_0`), while keeping Python
  builder keyword arguments (`catalog_id=`, `accessibility=`, `extensions=`,
  `checks=`) and v0.9 wire keys unchanged. `ExpressDecompiler`,
  `AtomDecompiler`, and `ElementalDecompiler` read both `@`-prefixed and legacy
  bare component envelope keys on v1.0 payloads when the component schema does
  not declare a custom property with the same bare name
  ([#1376](https://github.com/a2ui-project/a2ui/issues/1376),
  [#3403](https://github.com/a2ui-project/a2ui/issues/3403),
  [#3466](https://github.com/a2ui-project/a2ui/issues/3466),
  [#3626](https://github.com/a2ui-project/a2ui/issues/3626),
  [#4012](https://github.com/a2ui-project/a2ui/issues/4012),
  [#4044](https://github.com/a2ui-project/a2ui/pull/4044)).
- Add `read_renderer_capabilities(metadata, version)` in `a2ui.utils` to extract
  and validate version-keyed renderer capability dictionaries from transport
  metadata (`a2uiRendererCapabilities` in v1.0 and `a2uiClientCapabilities` in
  v0.8, v0.9, and v0.9.1).
  [#4013](https://github.com/a2ui-project/a2ui/pull/4013)
- Package dependency updated to require `a2ui-core>=0.7.0,<0.8.0`.
  [#4258](https://github.com/a2ui-project/a2ui/pull/4258)

## 0.11.0 (2026-11-10)

- **BREAKING CHANGE**: (v1_0) `validate_payload` and `RendererState.apply`
  check each `callRendererFunction` against the catalogs instead of running
  it, and reject one the renderer would refuse: a surface that doesn't exist
  when the call arrives, a catalog that isn't active, a function the catalog
  doesn't declare, a `rendererOnly` function (the default) or one that
  requires user activation, arguments that don't match the function's schema,
  and a nested call the renderer can't make (to an `agentOnly` function or one
  that requires user activation, malformed, or naming no catalog on a surface
  without a default one), a nested `@index` call (the arguments are resolved
  outside any list template), and a malformed data binding (an `@path` that
  isn't a string, or a field other than `@path`). Each refusal has the code
  `INVALID_FUNCTION_CALL`. A nested call that names no catalog is checked
  against the default catalog of the surface the call names. They also reject
  an `agentOnly` function bound into a component. Recommended migration:
  declare the functions an agent calls with `allowedCallers` set to
  `agentOnly` or `rendererOrAgent` in the catalog the call names
  ([#3534](https://github.com/a2ui-project/a2ui/issues/3534),
  [#4008](https://github.com/a2ui-project/a2ui/pull/4008)).
- **BREAKING CHANGE**: `PromptGenerator.generate()` is now final and returns
  `assemble_instructions(self)`, which `SkillGenerator.generate_skill()` also
  uses, so a monolithic skill for a format's own catalogs holds its prompt
  snippet. A `PromptGenerator` subclass now implements the abstract `catalogs`
  property and the three hooks (`generate_base_rules`,
  `generate_catalog_instructions`, `generate_examples`) instead of overriding
  `generate()`; built-in snippets are unchanged.
  [#3568](https://github.com/a2ui-project/a2ui/pull/3568)
- **BREAKING CHANGE**: `ExpressPromptGenerator`, `DirectJsonPromptGenerator`,
  `ElementalPromptGenerator` and `AtomPromptGenerator` are no longer exported
  from `a2ui.inference_formats` or their format packages. Reach a format's
  generator through `InferenceFormat.prompt_generator`, and subclass
  `PromptGenerator` to write a format of your own.
  [#3568](https://github.com/a2ui-project/a2ui/pull/3568)
- **BREAKING CHANGE**: (v1_0) The `TextField` builder in
  `a2ui.builder.v1_0.catalogs.basic` requires `value`, following the basic
  catalog. Recommended migration: pass `value`, such as
  `value=DataBinding(path="/form/email")`. The path does not have to exist yet
  ([#3830](https://github.com/a2ui-project/a2ui/issues/3830),
  [#3868](https://github.com/a2ui-project/a2ui/pull/3868)).
- (v1_0) Express compiles, decompiles and prompts the protocol's system
  functions, which no catalog defines: `@index()` and `@index(offset=1)`
  compile to `{"@call": "@index", ...}` without a `catalogId`, the decompiler
  writes such calls back as `@index(...)`, and the v1.0 Express prompt lists
  `@index(offset?)`. Before v1.0, `@index()` is a validation error
  ([#3725](https://github.com/a2ui-project/a2ui/issues/3725), [#4025](https://github.com/a2ui-project/a2ui/pull/4025)).
- `RendererFunctionCalls.call` checks its arguments in a fixed order shared
  with the TypeScript and Dart SDKs. An empty `function_call_id` is now
  refused with `INVALID_FUNCTION_CALL` instead of replaced by a generated
  one, and so are a `name` that isn't a UAX #31 identifier or starts with
  `@`, and `args` that aren't a mapping with identifier keys and JSON values
  (no NaN or infinity). `timeout` and `default_timeout` must be finite
  positive numbers (not bools); only `default_timeout=None` turns the limit
  off. ([#3939](https://github.com/a2ui-project/a2ui/pull/3939))
- `RendererFunctionCalls` takes optional `catalogs`. With them, `call` raises
  `UNKNOWN_FUNCTION` for a catalog they lack or a name that isn't one of its
  renderer functions (agent functions included), and
  `INVALID_FUNCTION_CALL` for a `rendererOnly` function or one that requires
  user activation, before anything is registered. Two catalogs with one ID
  raise `A2uiCatalogError`.
  ([#3939](https://github.com/a2ui-project/a2ui/pull/3939))
- Add `RendererFunctionCalls` to `a2ui.rpc`, which sends v1.0
  `callRendererFunction` messages for one conversation and settles each call's
  future from the renderer's `rendererFunctionResponse`, with timeouts (30
  seconds by default), `max_pending` and `dispose()`. Its `resolve` method is
  the `on_renderer_function_response` callback of
  `RendererToAgentMessageProcessor`: it returns `True` when it settles (or, for
  a malformed response, fails) a pending call and `False` otherwise, so the
  processor declines responses to calls it didn't make. `is_pending` tells
  whether a response answers one of its calls. `agent_development.md` describes it
  ([#3535](https://github.com/a2ui-project/a2ui/issues/3535)).
- Export `read_json` from `a2ui.inference_formats.direct_json`, which reads a
  complete JSON document the way the Direct JSON parser does: it accepts
  trailing commas and raw line breaks in strings, and straightens curly quotes.
  Export `JSON_PAYLOAD_START_RE` from `a2ui.parser`, the pattern a
  `BlockLexer` for JSON blocks passes as `payload_start_pattern` to recover a
  block whose open tag is missing.
  [#3790](https://github.com/a2ui-project/a2ui/pull/3790)
- Add `agent_callable_functions` to `a2ui.utils` to return the functions on v1.0+ catalogs that an agent may invoke via `callRendererFunction` ([#3864](https://github.com/a2ui-project/a2ui/pull/3864), [#3880](https://github.com/a2ui-project/a2ui/pull/3880)).
- `ExpressCompiler` and `ExpressResponseStream` now raise `ExpressValidationError` for a check list passed to a component whose catalog schema declares no `checks` property, and emit an `updateComponents` message for a component scope that defines no `root` instead of raising `ExpressUndefinedRootError` ([#3099](https://github.com/a2ui-project/a2ui/issues/3099), [#3880](https://github.com/a2ui-project/a2ui/pull/3880)). A statement holding an out-of-range number literal such as `1e999` now raises `ExpressParseError` instead of being dropped from the compiled block.
- Add `buffer_incomplete_components` to `DirectJsonParser`, `DirectJsonFormat`, and `DirectJsonFormatFactory` so callers can hold streaming `updateComponents` entries until each component object closes ([#3880](https://github.com/a2ui-project/a2ui/pull/3880)).
- The Express prompt generator (`ExpressFormat.prompt_generator.generate_base_rules()`) now includes the standalone renderer function call rule in v1.0 when `callRendererFunction` is allowed and the active catalogs define at least one agent-callable function, listing only `agent_callable_functions(catalogs)` and numbering multi-catalog rules sequentially ([#3864](https://github.com/a2ui-project/a2ui/pull/3864), [#3880](https://github.com/a2ui-project/a2ui/pull/3880)).
- Prompt snippets (`PromptGenerator.generate()` and
  `prompt_snippet`) follow one layout across formats and SDKs: the base rules,
  then the catalog instructions, then the examples under `### Examples:`
  followed by a blank line. The `## Workflow Description:` heading before the
  base rules (and Atom's `## Instructions:`) is gone; add your own heading
  around the snippet if you want one. A Direct JSON snippet puts the protocol
  schemas in one schema block after the rules and each catalog schema in a
  schema block of its own, and `generate_catalog_instructions()` with no
  catalog returns one block per catalog. `a2ui.constants.EXAMPLES_HEADING` holds
  the examples heading. [#3567](https://github.com/a2ui-project/a2ui/pull/3567)
- Add A2UI Protocol v1.0 support to `@macro` and `MacroExpander`:
  - Synthesize v1.0 schemas (`component` const discriminators, `Child` and `Extensions` `$ref`s, `Annotated` field descriptions, `oneOf` unions, typed `dict[str, V]` `additionalProperties`, and nested Pydantic sub-models such as `TabItem`, `ChoicePickerOption`, `IconNameSvgPath`, and `ActionEvent`) and coerce v1.0 wire directives (`@path`, `@call`, `Action` with `userMessage`, `CheckRule`, `DynamicChildList`, `AccessibilityAttributes`, typed `dict[str, V]` maps, and nested sub-models).
  - Add `MacroExpander.transform_catalogs(catalogs)`, `protocol_version`, and `on_error="passthrough" | "raise"`, enforce single-version invariants and UAX #31 / reserved `'Surface'` macro name checks, and close `transform_to_transport` over registered `base_catalogs` by rewriting pure macro-sidecar `createSurface.catalogId` defaults and stamping unique owning `catalogId`s onto unannotated lowered primitives.
  - Export `Extensions` from `a2ui.builder.v1_0` and support `class MyCatalogNode(ComponentBuilderNode, catalog_id=...)` alongside field-default `catalog_id` overrides while preserving wire aliases ([#3776](https://github.com/a2ui-project/a2ui/issues/3776), [#3778](https://github.com/a2ui-project/a2ui/pull/3778)).
- The Direct JSON prompt rule says the JSON part is a JSON array of A2UI messages, each following the schema, instead of "a single, raw JSON object (usually a list of A2UI messages)" that "MUST validate" against it. [#3721](https://github.com/a2ui-project/a2ui/pull/3721)
- `MacroExpander.transform_to_transport` no longer passes component envelope
  fields (`accessibility`, `catalogId`, `metadata`) to macro functions unless
  declared as parameters, and merges undeclared `accessibility` and v1.0
  `metadata` onto the expanded root component without copying the macro
  invocation's `catalogId` onto emitted primitives
  ([#3626](https://github.com/a2ui-project/a2ui/issues/3626),
  [#3777](https://github.com/a2ui-project/a2ui/pull/3777)).
- `MacroExpander` accepts optional `catalog_id` and `base_catalogs` parameters
  (plus `register_catalog`) and tracks surface default catalogs across
  `createSurface`/`deleteSurface` (or a per-call `surface_catalogs` mapping on
  `transform_to_transport`) to scope macro expansion across mixed-catalog
  surfaces ([#3777](https://github.com/a2ui-project/a2ui/pull/3777)).
- `ExpressPromptGenerator` teaches `Event(name, context?, userMessage=...)` in rule 8 for v1.0+ catalogs ([#3690](https://github.com/a2ui-project/a2ui/issues/3690), [#3867](https://github.com/a2ui-project/a2ui/pull/3867)).
- Add `a2ui.rpc` with `RendererToAgentMessageProcessor`, which processes the
  v1.0 messages a renderer sends to the agent. `process_message` returns a
  `ProcessResult` (`handled`, `replies`). A
  `callAgentFunction` is always handled: the processor runs the handler of the
  catalogs' agent function (`Catalog.copy_with(agent_functions=...)` in
  `a2ui-core`), validates the arguments against the function's schema, and
  replies with one `agentFunctionResponse`, carrying the value or
  `UNKNOWN_FUNCTION`, `INVALID_FUNCTION_CALL` or `EXECUTION_ERROR`. Sync
  handlers run on a worker thread, and `agent_function_timeout` bounds a call.
  `action`, `error` and `rendererFunctionResponse` go to the `on_action`,
  `on_error` and `on_renderer_function_response` callbacks, which may return
  `False` to decline; without one, the message is left unhandled for the
  agent's turn. `a2ui.rpc` re-exports the v1.0 message classes.
  `agent_development.md` describes it and what strict renderers need
  ([#3536](https://github.com/a2ui-project/a2ui/issues/3536),
  [#3793](https://github.com/a2ui-project/a2ui/pull/3793)).
- Package dependency updated to require `a2ui-core>=0.6.0,<0.7.0`.

## 0.10.0 (2026-11-02)

- Add incremental streaming support for the Express inference format via `ExpressResponseStream` (`ExpressFormat.supports_streaming` and `ExpressParser.supports_streaming` now return `True`). `ExpressFormatFactory`, `ExpressFormat`, and `ExpressParser` accept `progressive_keys` (defaulting to `DEFAULT_EXPRESS_PROGRESSIVE_KEYS = frozenset({"text"})`) to heal unclosed string literals in matching component properties and data path assignments as chunks arrive, while gating initial `createSurface` emission on `root = ...` for new surfaces, emitting delta `updateComponents` and per-path `updateDataModel` messages on subsequent chunks, and holding statements with unresolved value variables until defined ([#2896](https://github.com/a2ui-project/a2ui/issues/2896)).
- **BREAKING CHANGE**: Use `'1.0'` (without a `'v'` prefix) as the `version`
  field on v1.0 protocol messages and capabilities in inference format
  compilers, parsers, decompilers, builders (`a2ui.builder.v1_0`),
  `RendererState`, `resolve_catalogs`, and prompt examples.
  [#3097](https://github.com/a2ui-project/a2ui/issues/3097),
  [#3726](https://github.com/a2ui-project/a2ui/pull/3726)
- **BREAKING CHANGE**: The `a2ui.extensions.file_resolve` module
  (`FileResolver`, `FileResolverSecurityError` and `ResolvedFileConverter`) is
  removed, and the package no longer depends on `httpx`. File pointers are not
  part of the A2UI protocol, so resolving them is left to the agent.
  [#3731](https://github.com/a2ui-project/a2ui/pull/3731)
- Add `ComponentBuilderNode.metadata`, `ComponentBuilderNode.with_extension(namespace, value)`, and `set_surface_extensions(messages, *, surface_id=..., extensions=...)` in `a2ui.builder.v1_0` with UAX 31 extension key validation, and support the reserved `extensions=` keyword argument on `surface(...)` and component calls in v1.0 A2UI Express (`ExpressCompiler` and `ExpressParser.decompile`) ([#3708](https://github.com/a2ui-project/a2ui/issues/3708), [#3757](https://github.com/a2ui-project/a2ui/pull/3757)).
- **BREAKING**: In Express (`ExpressCompiler`), data path assignments (`$/... = ...`) in surface-updating scopes (scopes that do not create a surface with `root` or carry `update=true`) now emit one targeted `updateDataModel` message per assigned path at its JSON Pointer `path` instead of folding all assignments into a single root `updateDataModel` with `path: "/"` (which overwrote the entire surface data model on the renderer). Surface-creating scopes continue to fold data path assignments into a single root data model and now support list element traversal, canonical numeric-segment list auto-vivification, and full root replacement via `$/ = {...}` ([#3677](https://github.com/a2ui-project/a2ui/pull/3677)).
- **BREAKING CHANGE**: When `ResponseStream.feed` or `close` raises an
  `A2uiError`, its `partial_results` holds the parts the call made ready before
  the failure, as for `parse_response`, and they stay applied to the stream's
  `RendererState`. Before, a chunk that finished a block and then failed in the
  next one raised without those parts and rolled them back. Recommended
  migration: show `error.partial_results` before ending the stream. [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- **BREAKING CHANGE**: `ResponseStream` is generic in the parts it returns
  (`ResponseStream[ResponsePart]` by default, `ResponseStream[StreamPart]` for
  a stream that reads past rejected blocks) and has an abstract `is_in_block`
  property, so a subclass must implement it and an annotation must name the
  part type. [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- **BREAKING CHANGE**: `DirectJsonPromptGenerator.generate_base_rules()` now
  returns the workflow rules followed by the protocol schemas (agent-to-renderer
  and pruned common types) and accepts `allowed_messages`, while
  `generate_catalog_instructions()` returns only the catalog schemas and drops
  `allowed_messages` ([#3526](https://github.com/a2ui-project/a2ui/issues/3526)).
  Direct JSON catalog skills generated by `SkillGenerator` now require
  `a2ui-core` to be loaded alongside them, and callers combining
  `generate_base_rules()` with `schema_to_prompt()` (such as
  `SendA2uiToClientToolset` users) should use `DEFAULT_WORKFLOW_RULES` instead.
  [#3559](https://github.com/a2ui-project/a2ui/pull/3559)
- `open_stream` takes `after_rejected_block="continue"` to read past a
  rejected block. The stream then returns an `ErrorPart` in its place, skips
  the rest of the block, and reads the text and blocks after it; the messages
  the block emitted before it was rejected stay in the state. A block still
  open when the response ends is returned as an `ErrorPart` too. By default the
  first rejected block still ends the stream. [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- Add `ResponseStream.is_in_block`, which tells whether the response read so
  far ends inside a block, so a client that joins the chunks of a paused and
  resumed response can tell whether a space between them could break a block.
  [#3597](https://github.com/a2ui-project/a2ui/issues/3597)
- Introduce typesafe fluent builder package for A2UI Protocol v1.0 (`a2ui.builder.v1_0`),
  re-exporting v1.0 common types (`DataBinding`, `FunctionCall`,
  `AccessibilityAttributes`, `ActionEvent`, and `CheckRule`) from
  `a2ui.core.schema.v1_0`, defining builder models (`ComponentBuilderNode` with
  `catalog_id`, `accessibility`, and `extensions`, `Action`, and
  `DynamicChildList`), and generating the v1.0 basic catalog components (`Button`
  with child slot, `TextField` with `placeholder`, `Slider` with `steps`, and
  `Video` with `posterUrl`)
  ([#3070](https://github.com/a2ui-project/a2ui/pull/3070)).
- **BREAKING**: `Skill` and `SkillSet` raise `A2uiValidationError` (a `ValueError`) for a `filename` that is absolute or has an empty, `.` or `..` segment, which they used to accept; the check runs on construction, on assignment, and in `SkillSet.add`. `SkillSet.export_to_directory` now removes only the directory that holds each skill file (for example `src/skills/nested` for `src/skills/nested/SKILL.md`) instead of the first path segment (`src`), removes a symlink or file at that path instead of following it, and raises before touching anything when a skill directory's parent is a symlink out of the output directory.
- **BREAKING CHANGE**: `parse_and_fix` and the `a2ui.parser.payload_fixer`
  module are removed. Nothing in the SDK used them any more: each inference
  format's parser repairs the model's output, and the Direct JSON parser's
  reader accepts trailing commas, unescaped control characters, smart quotes
  used as JSON delimiters and a single message outside an array. Unlike
  `parse_and_fix`, it keeps typographic quotes inside string values, so valid
  JSON such as `"Willkommen im „Café Central“"` is no longer rejected
  ([#2934](https://github.com/a2ui-project/a2ui/issues/2934)). To read a Direct
  JSON block, use `DirectJsonParser(catalogs).compile(text)` or
  `A2uiRequestProcessor.parse_response`.
  [#3632](https://github.com/a2ui-project/a2ui/pull/3632)
- **BREAKING CHANGE**: Cross-catalog `$ref` resolution across peer catalogs is
  removed. `resolve_catalogs`, `validate_payload`, `RendererState`, and the
  Direct JSON and Express formats no longer link the catalogs they are given,
  so a catalog's `$ref`s resolve only against its own document and the
  protocol's `common_types.json`. Loading a v1.0 catalog with a `$ref` to any
  other document raises `A2uiCatalogError`. Recommended migration: bundle
  referenced components, properties and functions into each catalog so it is
  standalone.
  [#3232](https://github.com/a2ui-project/a2ui/issues/3232),
  [#3575](https://github.com/a2ui-project/a2ui/pull/3575)
- The Express compiler accepts `userMessage=` and `context=` keyword arguments on `Event(...)`, compiling `userMessage` to the v1.0 `event.userMessage` field, and raises `ExpressValidationError` for `userMessage` before v1.0 and for any keyword `Event` does not define, where it used to drop them. A function call in an action slot nested inside a list item or object property (such as `items: [{label, action: openUrl(...)}]`) is now compiled as a `functionCall` action. `ExpressDecompiler` writes `userMessage=` back ([#3598](https://github.com/a2ui-project/a2ui/issues/3598)).
- The Express compiler keeps a map literal as written, quoted keys or not, when
  one of its keys shares a name with an Express construct (`variable`, `path`,
  `call`, `check`, `skipped`); before, such a map was read as a variable
  reference, data binding, function call or check, and lost its data
  ([#3410](https://github.com/a2ui-project/a2ui/issues/3410)). In v1.0 and
  later, only `@path` marks a data binding when the compiler checks a property
  that does not admit one, so a plain `path` key is data. A `_` anywhere but in
  place of an argument now raises `ExpressValidationError`.
- The Express compiler finds a data binding inside a map literal given to a
  property that does not admit one even when the map has keys named `event`,
  `functionCall` or `@call`, and raises `ExpressForbiddenDatabindingError`.
- A map literal with a `catalogId` key among the arguments of an Express check
  holds the check's options: any other key in it, or two such maps naming
  different catalogs, raises `ExpressValidationError`. Before, only a map with
  a single `catalogId` string was read as options, and any other was passed to
  the check as an argument. A null `catalogId` in such a map raises
  `ExpressValidationError` rather than being ignored.
- Only a `$path` given to an Express component's `value`, directly or through
  variables, is passed to the component's checks. A map literal shaped like a
  data binding is data and is not.
- An Express variable whose value refers back to it, directly or through other
  variables, raises `ExpressValidationError` rather than `RecursionError`.
- The Express decompiler reads only the binding and function call keys of the
  catalogs' version, so in v1.0 an object with a plain `path` or `call` key is
  written as a map literal rather than as a data binding or function call. An
  object with the binding key beside other keys, or an `event` or
  `functionCall` key whose value is not an object, is also data.
- The Express, Elemental and Atom prompts and compilers read a component
  property's enum from the component's own definition when it also inherits
  the property through `allOf`, and list `checks` once, last, for a checkable
  component that also declares `checks` itself
  ([#3575](https://github.com/a2ui-project/a2ui/pull/3575)).
- Add `A2UI_RENDERER_CAPABILITIES_KEY` (`"a2uiRendererCapabilities"`) to
  `a2ui.constants`, the message metadata key under which the v1.0 A2A
  extension sends the renderer capabilities. v0.8 and v0.9 use
  `A2UI_CLIENT_CAPABILITIES_KEY`.
- Package dependency updated to require `a2ui-core>=0.4.1,<0.5.0`.
- The response parsers for Direct JSON, Express, Elemental and Atom remove the
  backticks left at the edges of a block when a model writes the tags as inline
  code (`` `<a2ui>` ... `</a2ui>` `` or `` `<a2ui-json>` ... `</a2ui-json>` ``),
  drop text made of nothing but backticks, and in one-shot unwrapping (`unwrap`
  and `parse_response`) recover at most one block closed with a closing tag when
  the model opened the block with a Markdown code fence (such as ` ```a2ui `) or
  omitted the opening tag; `has_format_content` counts recovered blocks as
  complete format blocks.
- The Direct JSON and Express compilers strip stray unescaped line breaks inside
  JSON object keys and identifier/reference properties (`id`, `component`,
  `child`, `children` items, `surfaceId`, `catalogId`, and `componentId`,
  leaving user data under `updateDataModel` values and `createSurface.dataModel` untouched), at the edges of
  single-line Express strings, and inside Express data paths and line-wrapped
  identifiers (outside strings and comments, when the joined name resolves to
  a declared variable), accept SQL/Lua-style `--` comments in Express, and map
  a trailing numeric positional argument across optional enum properties when a
  component schema declares a single later numeric property.
- **BREAKING**: `A2uiGenerator` and `A2uiRequestProcessor` now default to
  `ExpressFormatFactory` (`ExpressFormat`) instead of `DirectJsonFormatFactory`
  (`DirectJsonFormat`).
- Express variable and check identifiers now follow Unicode UAX 31 in the
  grammar and decompiler ([#3390](https://github.com/a2ui-project/a2ui/issues/3390)).
  From protocol v1.0 onward, `ExpressDecompiler` rejects component IDs that are
  not valid UAX 31 identifiers with `A2uiValidationError` (`invalid_identifier`);
  for pre-v1.0 catalogs (and for reserved-word IDs in any version), it derives
  a valid variable name and emits `id="..."`.
- Express number literals follow the JSON number grammar plus an optional
  leading `+` (`.5`, `1.`, `+3`, `1e2`, `2.5E-7`), the same grammar the core
  `${...}` expression parsers use
  ([#3019](https://github.com/a2ui-project/a2ui/issues/3019)). Integer text
  compiles to an exact `int`; a literal outside the double range (`1e999`)
  raises `ExpressParseError`. `ExpressDecompiler` writes doubles the way
  ECMAScript `Number.prototype.toString` does (`1e-7`, `0.000015`, `1e+21`,
  with `.0` kept on integral doubles) so the same text comes out of every SDK,
  and raises `ExpressValidationError` for infinite or NaN values instead of
  writing `inf`/`nan`.
- Add `RendererState` to `a2ui.utils`, the agent's mirror of the surfaces a
  renderer holds (#3268). It wraps a `MessageProcessor` and checks each
  outbound message against the state applied before it: `apply` and nested
  `transaction` blocks roll back through an undo log on failure, and
  `check_topology` checks the trees of the touched surfaces. It needs
  `SurfaceComponentsModel.insert_component` from the next `a2ui-core`
  release, so that release must also raise the `a2ui-core` floor in
  `pyproject.toml` to its version.
- `validate_payload` runs the payload through a short-lived `RendererState`
  instead of building a new `MessageProcessor` for each surface and
  candidate catalog. Its results are unchanged, except that a v0.8 update
  that follows a `deleteSurface` of its surface is now buffered, as a v0.8
  renderer does, instead of rejected. A payload may now be any iterable of
  messages, such as a generator.
- The `a2ui.utils.validation` module is removed. `validate_payload` moved to
  `a2ui.utils.renderer_state` and is still exported from `a2ui.utils`.
- `Parser.parse_response` and `Parser.open_stream` take an optional
  `RendererState`. Without one, a call checks the response against an empty
  state, as a chat turn that shows new UI: **BREAKING**, an update to a
  surface the response does not create is now rejected, by
  `A2uiRequestProcessor.parse_response` too. `validate_payload`, which checks
  one payload with no record of earlier ones, still assumes such a surface
  exists.
- `parse_response` applies a response to the state all or nothing, and checks
  the trees of the surfaces it touches once every block is applied, so a
  component may name a child that a later block of the response adds. When
  that check fails, the error's `partial_results` holds only the text, since
  the check spans every block.
- Add `RendererState.mark_checked(surface_ids)`, which stops holding the
  components each surface changed against later `check_topology` calls. A
  stream that fails after emitting messages, and a block cut off at the end
  of a response, mark their surfaces checked: the renderer holds those
  components and no message removes one, so later turns aren't required to
  make them reachable.
- Add `Parser.open_stream`, which returns a `ResponseStream` for one
  response, with `feed` and `close`. Messages the stream emits are applied to
  its state as they are emitted, and the stream checks each message against
  the state instead of building a new `MessageProcessor` for every message on
  every chunk. Only `updateComponents` and `updateDataModel` (v0.8's
  `surfaceUpdate` and `dataModelUpdate`) are emitted while they grow; any
  other message, such as `createSurface`, `deleteSurface` or
  `callRendererFunction`, is held until its object closes. `close` emits text
  still held back as a possible tag, raises `A2uiParseError` if a block is
  still open, and checks the tree of an unwrapped stream. `ResponseStream` is
  exported from `a2ui.parser` and `DirectJsonResponseStream` from
  `a2ui.inference_formats.direct_json`.
- `DirectJsonResponseStream` reads each chunk once. The scan for the close tag
  and the read of the open block go on from where the previous chunk left
  them, a message that has closed is not read or checked again, and a message
  that grows is checked for what it gains: an `updateComponents` applies only
  the components it added, and an `updateDataModel` is applied again once it
  closes. Streaming a response of n components or n messages in small chunks
  now takes time in proportion to n rather than its square.
- **BREAKING**: `DirectJsonParser.compile` returns `AgentToRendererMessage`
  models, as the other formats' `compile` does, rather than the decoded JSON
  mappings. A message that matches no protocol version's message schema
  raises `A2uiValidationError` there. Use `to_message_dicts` for the wire
  form.
- `A2uiRequestProcessor.parse_response` and the new
  `A2uiRequestProcessor.open_stream` take an optional `state`.
  `A2uiRequestProcessor.create_state` creates an empty one, and
  `A2uiRequestProcessor(state=...)` and
  `A2uiGenerator.create_processor(..., state=...)` bind one so that calls
  need not pass it. A state that holds other catalogs than the processor is
  rejected with `A2uiCatalogError`. `A2uiRequestProcessor.accepts_state`
  tells whether a state holds the processor's catalogs, so an agent that
  keeps a state per conversation can tell when to make a new one.
- **BREAKING**: A parser holds no state, and the APIs that assumed one parser
  per response are removed. To migrate:
  - `Parser.parse_chunk(chunk, wrapped)`: open a stream with
    `parser.open_stream(wrapped=...)` and call `feed(chunk)`, then `close()`.
  - `A2uiRequestProcessor.create_parser()`: use the `processor.parser`
    property, which returns the one parser the processor reuses, or
    `processor.parse_response` and `processor.open_stream`.
  - The `parser` property of `DirectJsonFormat`, `ExpressFormat`,
    `ElementalFormat` and `AtomFormat`: use `create_parser()`.
  - `validate_payload(..., surface_catalog_ids=...)`: check the payload
    against a `RendererState` that saw the surfaces created.
- **BREAKING**: `Parser.compile` only translates a block into messages: it
  reports what the notation gets wrong, but does not check the messages
  against the catalogs or a renderer state. `parse_response` and
  `open_stream` compile and check, and `parse_response(block, wrapped=False)`
  compiles and checks one block, which is what `compile` did before. A
  `Parser` subclass also implements the `catalogs` property.
  `_compile_raw_part` is removed.
- **BREAKING**: Express, Elemental and Atom output is checked against the
  catalogs and the surface trees like Direct JSON output. This rejects inline
  child ids that collide with assigned variables, check lists on components
  that declare none, and a function call given to a property with a static
  type. Elemental output whose top-level element has no `id="root"` is
  rejected, as its prompt requires.
- The Express response parser treats only `"` as a string delimiter, as
  Express does, so an apostrophe in a comment (`/* Chef's pick */`) no longer
  swallows the closing `</a2ui>` tag
  ([#3479](https://github.com/a2ui-project/a2ui/issues/3479)).
  [#3670](https://github.com/a2ui-project/a2ui/pull/3670)
- The Express response parser skips `/* */` block comments when it looks for
  the closing `</a2ui>` tag, as Express does, so a `"` or a `</a2ui>` inside
  one no longer swallows or ends the block early. `BlockLexer` takes an
  optional `block_comments` argument for this
  ([#3479](https://github.com/a2ui-project/a2ui/issues/3479)).
  [#3709](https://github.com/a2ui-project/a2ui/pull/3709)

## 0.9.0 (2026-10-17)

- **BREAKING**: Package dependency updated to require `a2ui-core>=0.4.0,<0.5.0`.
- `resolve_catalogs`, `validate_payload`, and the Direct JSON and Express
  formats resolve cross-catalog `$ref`s between the catalogs they are given.
  `resolve_catalogs` also resolves references into registered catalogs that
  the renderer doesn't support and into the unpruned catalogs that
  transformers start from. It links per-request copies, so the registered
  catalogs are never modified, and an inline catalog is only linked when the
  agent accepts it.
- **BREAKING**: Remove the `a2ui.schema` package.
  - The constants move to `a2ui.constants`. For example,
    `from a2ui.schema import A2UI_OPEN_TAG` becomes
    `from a2ui.constants import A2UI_OPEN_TAG`.
  - `load_examples`, `resolve_examples_path`, `load_agent_to_renderer_schema`
    and `load_common_types_schema` move to `a2ui.utils`.
  - `find_repo_root`, `get_spec_dir`, `get_basic_catalog_path`,
    `get_basic_examples_dir`, `wrap_as_json_array` and `deep_update` are
    removed. The path helpers only worked in a repository checkout.
  - The `VERSION_0_8`, `VERSION_0_9`, `VERSION_0_9_1` and `VERSION_1_0`
    constants are removed. Use the `ProtocolVersion` members from
    `a2ui.core.schema` instead, such as `ProtocolVersion.V0_9`. Their values
    carry a leading "v" (`"v0.9"`); `a2ui.utils.to_version_number` returns the
    bare form (`"0.9"`) for paths and URIs.
  - The `SPECIFICATION_DIR` constant is removed.
- `resolve_catalogs` and `A2uiGenerator.create_processor` read v0.8
  capabilities in the shape the v0.8 specification defines, the entry itself
  (`{"supportedCatalogIds": [...]}`), as well as keyed by `"v0.8"`. From v0.9
  the capabilities must be keyed by protocol version.
- **BREAKING**: Move `a2ui.inference_formats.experimental.express` to
  `a2ui.inference_formats.express`.
- `ExpressCompiler`: a variable holding a function call that names its
  `catalogId` (`total = formatString("...", catalogId="...")`) is inlined
  wherever it is used, like any other variable holding a function call.
  Previously it was compiled as a component and failed with "Unknown component".
- **BREAKING**: The agent SDK no longer depends on an agent framework. `a2ui.a2a`
  moves to the new `a2ui-a2a` package and `a2ui.adk` to the new `a2ui-adk`
  package, and `a2a-sdk`, `google-adk`, `google-genai` and `nest-asyncio` are no
  longer dependencies. Import paths are unchanged. To migrate, install the
  packages you use: `pip install a2ui-a2a` and `pip install "a2ui-adk[a2a]"`.
- **BREAKING**: `FileResolver` no longer creates `google.genai` parts.
  `to_genai_part` and `resolve_all_to_genai_parts` move to
  `a2ui.adk.GenAIFileResolver`. `FileResolver.resolve_all` resolves a list of
  file pointers, and `resolve_all` and `as_tool_decorator` take a `convert`
  callback `(bytes, mime_type) -> Any`. Without one they return
  `(bytes, mime_type)` tuples, and `as_tool_decorator` injects them into
  `resolved_files` instead of `genai_parts`. To keep the old behavior, use
  `GenAIFileResolver` from `a2ui-adk`.
- The experimental Elemental and Atom formats warn through an A2UI decorator
  instead of ADK's. Set `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS`
  instead of `ADK_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` to silence the
  warnings.
- `DirectJsonParser.parse_chunk` raises `A2uiValidationError` on the chunk that
  closes an invalid v1.0 component. Previously the error was swallowed until the
  block ended, and every component after it was held back.
- **BREAKING**: `DirectJsonStreamParser`, `DirectJsonStreamParserModern`,
  `DirectJsonStreamParserV08Legacy` and `DirectJsonFormat.create_stream_parser`
  are removed (#3074). To migrate, call `parse_chunk` on the parser that
  `DirectJsonFormat.create_parser()` returns. It streams v0.8, v0.9 and v1.0,
  and behaves differently from the removed parsers:
  - It adds no placeholder components. A parent is emitted with the child ids
    it names before those children arrive.
  - A message that is still arriving is emitted whole each time it changes,
    rather than pruned to the parts that parse.
  - A block whose messages never become valid, for example with an orphan or a
    cycle, raises when it closes instead of dropping the bad parts.
  - Paths are emitted as written. The v0.8 parser added a leading slash.
- `DirectJsonParser.parse_chunk` emits a `createSurface` or `beginRendering`
  once, after its object closes, instead of again each time it grows. A string
  that starts with `http://`, `https://` or `data:` is never healed, even under
  a progressive key, since a cut URL is a broken one.
- `InferenceFormat.supports_streaming` tells whether a format's parser
  implements `parse_chunk`. `DirectJsonFormat` returns `True`.
- `validate_payload` accepts a payload that creates a surface whose
  components name children that a later message in the payload adds, and a
  v0.8 payload that deletes a surface and starts it over.
- **BREAKING**: Implement `A2uiGenerator`, `A2uiRequestProcessor`, `CatalogConfig`,
  `CatalogProvider` (`FileSystemCatalogProvider`, `InMemoryCatalogProvider`),
  `InferenceFormatFactory` (`DirectJsonFormatFactory`, `ExpressFormatFactory`,
  `ElementalFormatFactory`, `AtomFormatFactory`), `PromptGenerator`, and unified
  `Parser` (`ResponsePart`, `TextPart`, `A2uiPart`, `RawResponsePart`,
  `RawA2uiPart`) per `a2ui_agent.blueprint.md`. `InferenceFormat.parser` is
  replaced by `InferenceFormat.create_parser()`, `CatalogConfig` moves from
  `a2ui.schema` to `a2ui.processor` with
  `CatalogConfig(catalog, transformers=None)` and `transformed_catalog`, and
  `A2uiCatalogProvider` is replaced by `CatalogProvider`.
- `ComponentPruningTransformer` and `FunctionPruningTransformer` keep a
  catalog's metadata and authored document, so a pruned catalog loaded from a
  file serializes with `to_json()` as that file minus the pruned entries, with
  the unions rebuilt. The macro expander builds the expanded catalog from
  `to_json()`, keeping common type references and metadata (#3053).
- `DirectJsonPromptGenerator` (`schema_to_prompt`) embeds each active catalog's
  `Catalog.to_json()` document alongside the pruned `common_types` schema,
  avoiding duplicate inlined common type definitions across multiple catalogs.
- The SDK reads `Catalog.validation_schema` instead of the deprecated
  `catalog_schema` (#3053).
- A generated skill no longer falls back to the catalog's `description` when
  none is given, since catalogs loaded with `Catalog.from_json` now carry the
  file's description (#3053).

## 0.8.0 (2026-10-08)

- **BREAKING**: Package dependency updated to require `a2ui-core>=0.3.0,<0.4.0`.
- **BREAKING**: `Parser.compile` and inference format parsers/compilers now
  return `list[AgentToRendererMessage]` models, and `Parser.decompile` and
  format decompilers accept `Sequence[AgentToRendererMessage]` (#3064). Use
  `a2ui.inference_formats.to_message_models` and `to_message_dicts` to convert
  between dicts and models.
- **BREAKING**: Renamed `_DirectJsonDecompiler` to `DirectJsonDecompiler` and
  exported it from `a2ui.inference_formats` (#3064).
- **BREAKING**: `DirectJsonFormat`, `DirectJsonParser` and
  `DirectJsonStreamParser` now reject duplicate catalog IDs, and their
  `catalogs` property returns a list copy instead of a tuple (#3064).
- **BREAKING**: `remove_strict_validation` and the `schema_modifiers`
  parameter of `CatalogConfig.to_catalog` are removed. Catalog schemas are
  parsed as published, with `additionalProperties` and `unevaluatedProperties`
  kept, and `CatalogConfig` `transformers` are the way to shape a catalog. To
  migrate, drop `schema_modifiers=[remove_strict_validation]` from
  `to_catalog` calls, and make examples and generated payloads match the
  catalog schema.
- From v1.0, `DirectJsonStreamParser` yields a component only once its JSON
  object closes, instead of healing and yielding it while it streams. A v1.0
  component may name its own `catalogId` after its type and properties, and a
  component yielded early was checked against its surface's catalog. Progressive
  keys still heal data model values. v0.8 and v0.9 streaming is unchanged.
- **BREAKING**: `DirectJsonParser`, `DirectJsonStreamParser` and
  `A2uiPartConverter` take a sequence of catalogs instead of one catalog, and
  expose them as `catalogs`. A parser holds every catalog the renderer supports
  and checks each surface against the catalog that its start message names, or
  a component against the catalog its `catalogId` names. `DirectJsonFormat`
  passes all of its catalogs to its parsers, and `create_stream_parser()` uses
  the format's catalogs without taking a `catalog` parameter (#2967). To
  migrate, wrap a single catalog in a list: `DirectJsonParser([catalog])`.
- A `DirectJsonStreamParser` surface can be created again after
  `deleteSurface`. Before, the parser kept the surface ID as deleted and
  dropped every later message for it. v0.9 and later clear it on
  `createSurface`; v0.8, which has no `createSurface`, clears it on the next
  message for the surface that isn't `deleteSurface` (#2967).
- `validate_payload` takes `surface_catalog_ids`, the catalogs that earlier
  payloads created surfaces with, and checks updates to those surfaces against
  them, and types `payload` as `AgentToRendererMessagePayload` (#2967).
- Rename `DirectJsonStreamParserV08` to `DirectJsonStreamParserV08Legacy`
  (`streaming_v08_legacy.py`) and `DirectJsonStreamParserV09` to
  `DirectJsonStreamParserModern` (`streaming_modern.py`), fix the v0.9.1 and
  v1.0 streaming parsers applying the v0.8 path heuristic to data bindings, and
  pass `callRendererFunction` and `agentFunctionResponse` messages through for
  v1.0 (#2967).
- **BREAKING**: `A2uiCatalog` is removed. Inference formats, prompt
  generators, parsers, skills, macros and the ADK toolset take and return the
  `a2ui.core` catalog itself, typed `CatalogApi`. The protocol schemas that
  `A2uiCatalog` carried come from the inference format or from `a2ui.core`
  (#2966). To migrate:
  - `A2uiCatalog.from_config(config, version)` becomes
    `config.to_catalog(protocol_version=version)`, and
    `A2uiCatalog.from_json_file(path)` becomes
    `CatalogConfig.from_path(name, path).to_catalog()`.
  - `core_catalog` is the catalog itself, `version` becomes
    `protocol_version`, and `name` stays on `CatalogConfig`.
  - `catalog_schema` is the schema that the core catalog generates. Unlike
    the file, it refers to common types locally, has the catalog's own
    definitions inlined, and has no `$id`, `title` or `description`.
  - `s2c_schema` and `common_types_schema` are no longer on the catalog or
    the format. The SDK uses the published schemas for the catalog's
    protocol version, which `get_agent_to_renderer_schema_map` and
    `get_common_types_schema_map` in `a2ui.core` return.
  - `with_pruning(allowed_components, allowed_messages)` becomes
    `ComponentPruningTransformer(allowed_components)`, applied with
    `transform` or passed to `CatalogConfig` as `transformers`, and
    `schema_to_prompt([catalog], allowed_messages=...)`.
  - `render_as_llm_instructions()` becomes `schema_to_prompt([catalog])` from
    `a2ui.inference_formats.direct_json`.
  - `load_examples(path, validate)` becomes
    `load_examples([catalog], path, validate)` from `a2ui.schema`.
  - `validate_components(payload)`, which returned a list of errors, becomes
    `validate_payload([catalog], payload)` from `a2ui.utils`, which raises
    `A2uiValidationError`.
  - `validator` becomes `PayloadValidator(catalog)` from `a2ui.core`.
- Add `a2ui.catalog_transformers` with `CatalogTransformer`,
  `ComponentPruningTransformer` and `FunctionPruningTransformer`.
  `CatalogConfig` takes `transformers`, which `to_catalog` applies to the
  loaded catalog (#2966).
- Add `a2ui.utils`. `resolve_catalogs` returns the catalogs that are active
  for the capabilities a renderer sent. `prune_messages_schema` and
  `prune_common_types_schema` reduce the protocol schemas. `validate_payload`
  checks a payload the way a renderer holding the catalogs would, including
  the `version` that each message states, and raises `A2uiValidationError`
  (#2966).
- Add `schema_to_prompt` to `a2ui.inference_formats.direct_json`, which
  returns the prompt text for a sequence of catalogs of one protocol version,
  together with the agent-to-renderer schema and the common types
  they reference, shown once, and
  `DirectJsonFormat.create_stream_parser`, which builds a stream parser with
  the format's progressive keys (#2966).
- The Direct JSON stream parser checks each message with `validate_payload`,
  which runs it through a `MessageProcessor` holding the catalog, instead of
  against the JSON agent-to-renderer schema. It no longer takes or loads the
  protocol schemas, and its errors are the core's, prefixed with
  `Validation failed:` (#2966).
- **BREAKING**: `DirectJsonFormat(catalogs, *, examples_path, progressive_keys)`
  takes the catalogs that are already resolved for a renderer and no longer
  selects or changes them (#2966). To migrate:
  - The protocol version comes from the catalogs, which must share one. Pass
    the version to `CatalogConfig.to_catalog` instead of `version`.
    `schema_modifiers` is removed; the catalog, agent-to-renderer and common
    types schemas are used as published.
  - `get_selected_catalog(client_ui_capabilities)` is removed. Call
    `resolve_catalogs(configs, capabilities, accepts_inline_catalogs)` from
    `a2ui.utils` and build the format from the result, once per renderer.
    Inline catalogs become catalogs of their own instead of being merged into
    the selected one, and ones the agent doesn't accept are dropped instead
    of raising.
  - `resolve_catalogs` reads capabilities keyed by protocol version, such as
    `{"v0.9": {"supportedCatalogIds": [...]}}`. A flat capabilities object, a
    bare `V09Capabilities` model or an empty mapping raises
    `A2uiValidationError` instead of falling back to the default catalog. No
    capabilities at all activates every registered catalog instead of the
    first one, and an empty `supportedCatalogIds` without inline catalogs
    raises `A2uiCatalogError`.
  - `accepts_inline_catalogs` and `experiments` are removed from the format.
    The agent card still takes `accepts_inline_catalogs`.
  - The prompt describes every catalog of the format, and
    `prompt_generator.generate` raises `A2uiCatalogError` if given
    `client_ui_capabilities`. Its `allowed_components` and
    `allowed_messages` are deprecated and ignored. Prune components before
    building the format with `ComponentPruningTransformer`, for example passed
    to `CatalogConfig` as `transformers`, and restrict messages with
    `schema_to_prompt(catalogs, allowed_messages=...)`.
  - `examples_path` replaces `CatalogConfig.examples_path` for the prompt's
    examples, which are validated against every catalog of the format.
  - `_supported_catalogs` and `supported_catalog_ids` become the `catalogs`
    property, and the `load_examples` method becomes
    `load_examples(catalogs, path, validate)` from `a2ui.schema`.
- **BREAKING**: The deprecated `a2ui.schema.manager.A2uiSchemaManager` is
  removed. Use `DirectJsonFormat` (#2966).
- **BREAKING**: `DirectJsonParser.compile`, and so `parse_response`, checks a
  final payload with `validate_payload` against the parser's catalog, and
  raises `A2uiValidationError` for one that fails. Before, it checked nothing
  by default. `DirectJsonParser` no longer takes a `validator`. `A2uiPartConverter` uses this parser, so it
  now falls back for invalid A2UI (#2966).
- **BREAKING**: `CatalogConfig.custom_cuttable_keys` is removed. The string
  keys that the Direct JSON stream parser heals are now a format option,
  `DirectJsonFormat(progressive_keys=...)`, which replaces the defaults. The
  defaults are exported as `DEFAULT_PROGRESSIVE_KEYS` from
  `a2ui.inference_formats.direct_json`, and an empty set turns healing off
  (#2966).
- **BREAKING**: Allowlists are read literally. An empty `allowed_components`
  now keeps no components and an empty `allowed_messages` keeps no messages;
  before, an empty list kept everything. `None` still keeps everything
  (#2966).
- `SendA2uiToClientToolset` now returns a tool error, with the validation
  message, for a payload that fails validation. Before, it ignored the errors
  that `validate_components` returned (#2966).
- The schema helpers of the Express, Elemental and Atom formats inline a
  catalog's local references with `inline_local_refs` from `a2ui.core`, as
  `Catalog.from_json` does, so a catalog built from models, such as
  `BasicCatalog("0.9")`, keeps properties that it defines in its own `$defs`,
  such as `weight` (#2966).
- **BREAKING**: The SDK no longer bundles specification JSON files.
  `load_from_bundled_resource` and `A2UI_ASSET_PACKAGE` are removed; get the
  agent-to-renderer schema from `get_agent_to_renderer_schema_map` in
  `a2ui.core` instead. `PROTOCOL_VERSION_MAP`, its alias `SPEC_VERSION_MAP`,
  `SERVER_TO_CLIENT_SCHEMA_KEY` and `COMMON_TYPES_SCHEMA_KEY`, which described
  the specification files, are removed too. The `VERSION_*` constants still
  name the supported versions (#2964).
- Building or installing the SDK from source no longer regenerates the Express
  parser, so it no longer needs Java. The generated parser stays committed; after
  changing `Express.g4`, run `scripts/generate_express_parser.py` (#2964).
- Catalogs that inference formats take or return are typed `CatalogApi` from `a2ui.core` instead of `Catalog[Any, Any]`.
- Add A2UI Macros API under `a2ui.transformers.macros` (`@macro` decorator and `MacroExpander`), enabling authoring of reusable, high-level composite components using fluent Python builder classes that lower into primitive A2UI component subtrees (`transform_to_transport`) and synthesize inference catalog schemas (`transform_to_inference_catalog`, `to_catalog`) (#2519).
- **BREAKING**: The common types schema is no longer bundled as an asset.
  `DirectJsonFormat` takes it from a2ui-core's generated schema
  (`a2ui.schema.utils.load_common_types_schema`), the same definitions that
  payload validation uses.
- Streaming validation errors quote the schema's own pattern (for example
  `\p{XID_Start}`) instead of its expansion for Python's `re` module.
- **BREAKING**: `a2ui.basic_catalog` (`BasicCatalog`, `BundledCatalogProvider`,
  and `BASIC_CATALOG_NAME`) is removed, and the basic catalog JSON files are no
  longer bundled. Use `BasicCatalog` from `a2ui.core.basic_catalog` instead:
  `BasicCatalog.get_config(version)` becomes
  `CatalogConfig.from_catalog("basic", BasicCatalog(version))`.
- Add `CatalogConfig.from_catalog` and `InMemoryCatalogProvider` (exported from
  `a2ui.schema`) to configure a catalog from an `a2ui.core` catalog instance.

## 0.7.0 (2026-09-28)

- **BREAKING**: Validation modules `a2ui.validation.*` and `a2ui.schema.validator` are removed. Use `A2uiCatalog.validate_components` for component tree validation.
- **BREAKING**: `A2uiCatalog.validator` now returns a single-catalog `PayloadValidator` instance (from `a2ui.core.validation`) instead of `A2uiValidator`. `PayloadValidator` does not provide an envelope-walking `.validate()` method; call `A2uiCatalog.validate_components` or `PayloadValidator.validate_component()` / `PayloadValidator.validate_function()`.
- **BREAKING**: `A2uiTemplateManager` is removed.
- **BREAKING**: Package dependency updated to require `a2ui-core>=0.2.0,<0.3.0`.
- Add type-safe Python Builder API under `a2ui.builder` for constructing A2UI component trees as nested objects and serializing them into protocol messages (#2425).
- `A2uiCatalog.core_catalog` now passes its `common_types_schema` through to
  `Catalog.from_json`, so a catalog that references the shared types across
  documents resolves them from that document instead of leaving the references
  unresolvable.
- Add `SkillGenerator` API and `Skill` / `SkillSet` domain models to compile inference format rules and component catalog definitions into standardized agent skill packages (`SKILL.md`) (#2516).
- Use `is_at_least_version` and `ProtocolVersion.V1_0` in `ExpressCompiler` for protocol version comparisons.
- Update `A2uiCompilationError` to forward error `details` to `A2uiError.details` and inherit directly from `A2uiError`.

## 0.6.0

- Add support for keyword arguments (`param=value`) and mixed positional/keyword argument syntax in A2UI Express DSL component constructors and catalog function calls (#2131).
- Add multi-version output support (`v0.9`, `v0.9.1`, `v1.0`) to `ExpressCompiler`, emitting standard `v0.9.1` message sequences or `v1.0` unified surface envelopes based on target configuration (#2131).
- Add top-level `surface()` and `deleteSurface()` directive support in Express DSL to target or delete UI surfaces (#2163).
- Invoke ANTLR from the grammar's directory when regenerating the Express parser, so generated file headers no longer embed the absolute path of the machine that built them (#2371).
- Stop rewriting the non-package fallback import in the generated Express visitor to a relative import, which pointed at a module name the rename step had already replaced. A from-source build now leaves the working tree clean (#2371).

## 0.5.0

- Rename inference format `Transport` / `transport` terminology to `Direct JSON` / `direct_json` (`DirectJsonFormat`, `DirectJsonParser`, `DirectJsonStreamParser`). Deprecate `a2ui.inference_formats.transport` module alias.
- Cache `A2uiValidator` on `A2uiCatalog.validator` using `functools.cached_property` to avoid redundant construction on every access (#1972).

## 0.4.0

- Standardize Python namespace packages to PEP 420 (#1815). Note: Breaking change removing `a2ui.__version__` from the root `a2ui` namespace level; use `from a2ui.version import __version__`.
- Update required `a2ui-core` dependency to `>=0.1.1,<0.2.0`.

## 0.3.0

- Split `a2ui_core` and `a2ui_agent` into separate packages.

## 0.2.4

## 0.2.3

## 0.2.2

## 0.2.1

## 0.2.0

## 0.1.2

## 0.1.1
