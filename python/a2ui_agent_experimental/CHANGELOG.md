## 0.2.1

<!-- release-notes: a2ui-agent-experimental 0.2.1 range python/a2ui-agent-experimental/v0.2.0..05a4b86bff68923fd0e6d85e4b20fc6193147422 -->

- Fix `form` in `a2ui.experimental.decision.presets.basic.blocks` to wrap non-`DataBinding` numeric values in `FormatNumber(value=...)` for compatibility with `a2ui-agent-sdk` `0.15.0`'s return-typed `FunctionCall` enforcement ([#4565](https://github.com/a2ui-project/a2ui/pull/4565)).

## 0.2.0

<!-- release-notes: a2ui-agent-experimental 0.2.0 range python/a2ui-agent-experimental/v0.1.0..ac188cda530814754cd65fe45de01e31933431a7 -->

- Add the `a2ui.experimental.decision.format` subpackage, a catalog-agnostic inference format in which the model writes a compact `DecisionBlock` and `ComposedDecisionSynthesizer` turns it into A2UI v1.0 messages: `CatalogPreset` templates first, then direct binding onto catalog components, then an Express or caller fallback. It supports v1.0 catalogs only. It exports `format.DecisionFormat`, `format.DecisionFormatFactory`, `format.DecisionParser`, `format.DecisionPromptGenerator`, `format.DecisionRenderTool`, `format.ComposedDecisionSynthesizer`, `format.DecisionFormatConfig`, `format.SynthesisResult`, `format.FallbackFn`, `format.default_cascade_config`, `format.DecisionBlock`, `format.CatalogPreset`, `format.ComponentSlotHints`, `format.CachedPlan`, `format.PlanCache`, and `format.shape_signature` ([#4602](https://github.com/a2ui-project/a2ui/pull/4602), [#4603](https://github.com/a2ui-project/a2ui/pull/4603)).
- Add the `a2ui.experimental.decision.presets` subpackage with the optional Basic catalog preset module `presets.basic`, which exports `presets.BASIC_CATALOG_PRESET`, `presets.BASIC_CATALOG_ID`, `presets.BASIC_BLOCK_MACROS`, `presets.BASIC_BLOCK_REQUIRED_PRIMITIVES`, `presets.BASIC_BLOCK_SLOT_HINTS`, and `presets.BASIC_ARCHETYPE_TEMPLATES` ([#4603](https://github.com/a2ui-project/a2ui/pull/4603)).
- Add `cascade.build_cascade_batch` and `cascade.prune_catalogs_from_answers` to `a2ui.experimental.decision.cascade` ([#4603](https://github.com/a2ui-project/a2ui/pull/4603)).
- `ToolPointerBinder` now binds components that have optional structured slots instead of skipping them. A component still needs at least one bindable slot, and a required structured slot or a child slot still excludes it ([#4602](https://github.com/a2ui-project/a2ui/pull/4602)).

## 0.1.0

<!-- release-notes: a2ui-agent-experimental 0.1.0 range 2d09ce0d03e2c1ecec4927ab5e47aa212990648f..e832da6f4c03324164b0ce31fb73533c7ebb428d -->

- Add `a2ui.experimental.vertical` (`VerticalFormat`, `VerticalFormatFactory`, `VerticalParser`, `VerticalResponseStream`, `VerticalCompiler`, `VerticalDecompiler`, `VerticalParseError`, and `VerticalValidationError`), a flat constructor-based inference format that compiles each standalone component statement into an independent surface across protocol versions v0.9, v0.9.1, and v1.0 (including multi-catalog component and function resolution, `@path`/`@call` wire keys, `Event(..., userMessage=...)`, `extensions=`, `?check(...)` rules, standalone `callRendererFunction` messages, and incremental streaming). ([#2550](https://github.com/a2ui-project/a2ui/issues/2550), [#2866](https://github.com/a2ui-project/a2ui/pull/2866))

- Add five decision-model synthesis tracks under `a2ui.experimental.decision` (`cascade`, `binder`, `rpc`, `gated`, and `prose`), plus root exports `ActionSpec`, `ExpressSurfaceSpec`, and `coerce_decision_payload`, and the `a2ui.experimental.decision.payload` facade (`DefaultSecretFilter`, `is_secret_pointer`, `inspect_pointers`, `redact_payload`, `split_pointer`). [#4474](https://github.com/a2ui-project/a2ui/pull/4474)
- Add the `a2ui-agent-experimental` package, whose `a2ui.experimental.decision` subpackage provides the framework-neutral decision kernel (`DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionAnswer.pick`, `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`, `CatalogDecisionGraph`, `inspect_pointers`, `redact_payload`, and `MockDecisionModel`) built on `a2ui-core` and `a2ui-agent-sdk`. [#4473](https://github.com/a2ui-project/a2ui/pull/4473)
