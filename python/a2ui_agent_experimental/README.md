# A2UI Agent Experimental

`a2ui-agent-experimental` holds experimental agent extensions for A2UI, built on [`a2ui-core`](../a2ui_core/README.md) and [`a2ui-agent-sdk`](../a2ui_agent/README.md). Each experiment is a separate subpackage of the `a2ui.experimental` namespace. The first one is `a2ui.experimental.decision`, the framework-neutral decision-model kernel.

Everything in this package can change or be removed in any release. The entry points emit a `UserWarning` when they are used. Set the `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` environment variable to `1` to silence the warnings.

## Installation

```bash
pip install a2ui-agent-experimental
```

This package depends only on `a2ui-core`, `a2ui-agent-sdk`, and `jsonschema`, with no dependency on `google-adk`, `a2a-sdk`, `google-genai`, or `httpx`.

## Contents

Available in `a2ui.experimental.decision`:

- `a2ui.experimental.decision`: Kernel contracts and utilities (`DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionDistribution`, `DecisionModelError`, `DecisionErrorCode`, `ActionSpec`, `ActionStyle`, `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`, `CatalogDecisionGraph`, `inspect_pointers`, `redact_payload`, `MockDecisionModel`, `Calibration`, `invoke_decision_model`).
- `a2ui.experimental.decision.synthesizer`: Grammar-driven v1.0 layout synthesis, pattern expansion, and caching (`DecisionFormat`, `DecisionSynthesizer`, `DecisionRenderTool`, `DecisionBlock`, `ArchetypeGrammar`, `LayoutPlanner`, `LayoutPlan`, `PatternLibrary`, `MergedPatternLibrary`, `PatternExpander`, `PlanCache`, `TemplateRegistry`, `SynthesisConfig`, `SynthesisOutput`).
- `a2ui.experimental.decision.cascade`: Single-batch UI gate, routing tier selector, and closure-preserving catalog pruner (`DecisionCascadeRouter`, `CascadeConfig`, `CascadeTier`, `RouteDecision`, `SurfaceTemplateSpec`, `CascadeBatchFormatter`).
- `a2ui.experimental.decision.binder`: Tool output pointer binding across `SurfaceTemplate` / `ExpressSurfaceTemplate`, `@macro` components, and Client-Side Templates (`ToolPointerBinder`, `BinderConfig`, `BindResult`, `SurfaceTemplate`, `ExpressSurfaceTemplate`).
- `a2ui.experimental.decision.rpc`: Server-owned submit-time named boolean predicates with per-session sliding-window rate limiting (`NamedPredicateSpec`, `SessionRateLimiter`, `build_predicate_agent_functions`).
- `a2ui.experimental.decision.gated`: Boolean region gating and mutually exclusive variants over A2UI v1.0 templates (`GatedTemplateEvaluator`, `GatedTemplateSpec`, `extract_gates_and_variants`, `prune_components`).
- `a2ui.experimental.decision.prose`: Decision-gated prose-to-surface upgrade with flat typed field extraction (`ProseSurfaceUpgrader`, `ProseTemplateSpec`, `TypedFieldSpec`, `StructuredOutputExtractor`, `DeterministicMockExtractor`).

Public APIs consumed from `a2ui-agent-sdk` (see [Extending A2UI with the Public APIs](../extending_a2ui.md) for a walkthrough of building third-party extensions on these APIs):

- `a2ui.utils.CatalogSchemaInspector`, `a2ui.utils.PropertyInfo`, `a2ui.utils.resolve_default_catalog_id`: Read-only catalog schema inspection (`CatalogSchemaInspector` is `@experimental` and scheduled to be superseded by `CatalogModel`).
- `a2ui.transformers.macros.MacroExpander`: Builds inference catalogs from `@macro` functions with `transform_catalogs` and transforms macro components with `transform_to_transport`. Pass `on_collision="shadow_any_base"` (or `"shadow_same_catalog"`) to drop a macro whose name a base catalog already defines.
- `a2ui.utils.seed_surface_catalogs`, `a2ui.utils.commit_or_validate_messages`: Resolve each surface's catalog across turns, then commit messages atomically to a `RendererState` or validate them statelessly.

## Running tests

From the repository root in an isolated environment:

```bash
uv run --isolated --no-project --with ./python/a2ui_core --with ./python/a2ui_agent --with ./python/a2ui_agent_experimental --with pytest --with pytest-asyncio pytest python/a2ui_agent_experimental/tests
```

## Building

From `python/a2ui_agent_experimental`:

```bash
uv build
```
